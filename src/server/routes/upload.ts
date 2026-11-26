import { Hono } from 'hono';
import { z } from 'zod';
import { drizzle } from 'drizzle-orm/d1';
import { and, eq, sql } from 'drizzle-orm';
import { blobs, files, folders, uploadSessions, users } from '../db/schema';
import type { AppEnv } from '../types';
import { randomId, timingSafeEqual } from '../lib/crypto';
import { getAppSettings, getTotalStorageBytes } from '../services/settings';
import { checkRateLimit, verifyTurnstileToken } from '../middleware/auth';
import {
  createPresignedPartUrl,
  createPresignedPutUrl,
  deleteR2KeysSafely,
  isPresignedR2Enabled,
} from '../services/r2';
import { formatBytes } from '../../shared/types';

export const uploadRoutes = new Hono<AppEnv>();

const MULTIPART_THRESHOLD = 40 * 1024 * 1024; // 40MB -> switch to multipart chunks
const DEFAULT_PART_SIZE = 10 * 1024 * 1024; // 10MB per chunk

const initSchema = z.object({
  fileName: z.string().min(1).max(255),
  sizeBytes: z.number().int().positive(),
  mimeType: z.string().max(150).optional().default('application/octet-stream'),
  sha256: z.string().regex(/^[a-f0-9]{64}$/i).optional(),
  scope: z.enum(['temp_transfer', 'drive']).optional().default('temp_transfer'),
  folderId: z.string().nullable().optional(),
  uploadPasscode: z.string().max(128).optional(),
  turnstileToken: z.string().optional(),
});

const signPartsSchema = z.object({
  sessionId: z.string().min(1),
  parts: z
    .array(
      z.object({
        partNumber: z.number().int().min(1).max(10000),
        sizeBytes: z.number().int().positive(),
      })
    )
    .min(1)
    .max(20),
});

const completeSchema = z.object({
  sessionId: z.string().min(1),
  parts: z
    .array(
      z.object({
        partNumber: z.number().int().min(1),
        etag: z.string().min(1),
      })
    )
    .optional(),
});

function getFileExtension(fileName: string): string {
  const idx = fileName.lastIndexOf('.');
  if (idx <= 0 || idx === fileName.length - 1) return '';
  return fileName.slice(idx).toLowerCase();
}

function getMaxFileBytesForUser(
  settings: Awaited<ReturnType<typeof getAppSettings>>,
  role: 'admin' | 'user' | null
): number {
  if (role === 'admin') return settings.adminMaxFileBytes;
  if (role === 'user') return settings.userMaxFileBytes;
  return settings.guestMaxFileBytes;
}

uploadRoutes.post('/upload/init', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = initSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || '上传参数无效' }, 400);
  }

  const user = c.get('user');
  const clientIp = c.get('clientIp');
  const settings = await getAppSettings(c.env);
  const isAdmin = user?.role === 'admin';

  // 1. Enforce 4-mode Upload Permission Switch
  if (settings.uploadMode === 'closed') {
    return c.json({ error: '管理员已暂时关闭全站上传功能' }, 403);
  }
  if (settings.uploadMode === 'admin_only' && !isAdmin) {
    return c.json({ error: '当前站长已设为「仅管理员可上传」模式' }, 403);
  }
  if (settings.uploadMode === 'passcode_required' && !isAdmin) {
    const provided = parsed.data.uploadPasscode?.trim() || '';
    if (!settings.uploadPasscode || !timingSafeEqual(provided, settings.uploadPasscode)) {
      return c.json({ error: '需要正确的上传口令才能上传文件', code: 'PASSCODE_REQUIRED' }, 403);
    }
  }

  // 2. Drive scope requires authentication
  if (parsed.data.scope === 'drive' && !user) {
    return c.json({ error: '上传到 10GB 云盘请先登录' }, 401);
  }

  // 3. Turnstile & Rate limiting (skip for admin)
  if (!isAdmin) {
    const turnstileOk = await verifyTurnstileToken(c.env, parsed.data.turnstileToken, clientIp);
    if (!turnstileOk) {
      return c.json({ error: '人机验证失败，请刷新重试' }, 400);
    }
    const rl = await checkRateLimit(c.env, `up:${clientIp}`, settings.rateLimitPerHour);
    if (!rl.allowed) {
      return c.json({ error: '上传频率超限，请稍后再试' }, 429);
    }
  }

  // 4. Extension blocklist check
  const ext = getFileExtension(parsed.data.fileName);
  if (ext && settings.blockedExtensions.map((e) => e.toLowerCase()).includes(ext)) {
    return c.json({ error: `系统禁止上传 ${ext} 类型文件` }, 400);
  }

  // 5. Strict Role-based File Size Limit (e.g. 10MB / 100MB configurable in Admin)
  const maxAllowed = getMaxFileBytesForUser(settings, user?.role ?? null);
  if (parsed.data.sizeBytes > maxAllowed) {
    return c.json(
      {
        error: `单个文件超过当前上限（最大允许 ${formatBytes(maxAllowed)}）`,
        maxAllowed,
      },
      413
    );
  }

  // 6. Validate drive folder & user 10GB personal quota
  const db = drizzle(c.env.DB);
  if (parsed.data.scope === 'drive' && user) {
    if (user.usedBytes + parsed.data.sizeBytes > user.quotaBytes) {
      return c.json(
        {
          error: `个人云盘空间不足（剩余 ${formatBytes(Math.max(0, user.quotaBytes - user.usedBytes))}）`,
        },
        413
      );
    }
    if (parsed.data.folderId) {
      const folder = await db
        .select({ id: folders.id })
        .from(folders)
        .where(and(eq(folders.id, parsed.data.folderId), eq(folders.userId, user.id), eq(folders.isDeleted, 0)))
        .get();
      if (!folder) {
        return c.json({ error: '目标文件夹不存在' }, 404);
      }
    }
  }

  // 7. Instant Deduplication (SHA-256 秒传)
  const sha = parsed.data.sha256?.toLowerCase();
  if (sha) {
    const existingBlob = await db
      .select()
      .from(blobs)
      .where(and(eq(blobs.sha256, sha), eq(blobs.sizeBytes, parsed.data.sizeBytes), eq(blobs.status, 'active')))
      .get();

    if (existingBlob) {
      const fileId = randomId();
      const now = Date.now();
      await db
        .update(blobs)
        .set({ refCount: sql`${blobs.refCount} + 1` })
        .where(eq(blobs.id, existingBlob.id));

      await db.insert(files).values({
        id: fileId,
        userId: user?.id ?? null,
        folderId: parsed.data.scope === 'drive' ? (parsed.data.folderId ?? null) : null,
        blobId: existingBlob.id,
        name: parsed.data.fileName,
        sizeBytes: existingBlob.sizeBytes,
        mimeType: parsed.data.mimeType || existingBlob.mimeType,
        scope: parsed.data.scope,
        isDeleted: 0,
        createdAt: now,
      });

      if (parsed.data.scope === 'drive' && user) {
        await db
          .update(users)
          .set({ usedBytes: sql`${users.usedBytes} + ${existingBlob.sizeBytes}` })
          .where(eq(users.id, user.id));
      }

      return c.json({
        instant: true,
        file: {
          id: fileId,
          name: parsed.data.fileName,
          sizeBytes: existingBlob.sizeBytes,
          mimeType: parsed.data.mimeType || existingBlob.mimeType,
          scope: parsed.data.scope,
          folderId: parsed.data.scope === 'drive' ? (parsed.data.folderId ?? null) : null,
          hasThumb: Boolean(existingBlob.thumbR2Key),
          isDeleted: false,
          deletedAt: null,
          createdAt: now,
        },
      });
    }
  }

  // 8. Global 10GB Free-Tier Circuit Breaker (e.g. 9.0GB hard cap)
  const totalStorage = await getTotalStorageBytes(c.env);
  if (totalStorage + parsed.data.sizeBytes > settings.globalStorageLimitBytes) {
    return c.json(
      {
        error: `站点总存储空间已达安全保护上限（${formatBytes(settings.globalStorageLimitBytes)}），请联系管理员清理空间`,
        code: 'STORAGE_CIRCUIT_BREAKER',
      },
      507
    );
  }

  // 9. Create Upload Session (Presigned direct R2 OR local/zero-config Worker streaming proxy)
  const sessionId = randomId();
  const datePrefix = new Date().toISOString().slice(0, 10);
  const r2Key = `objects/${datePrefix}/${sessionId}${ext}`;
  const useMultipart = parsed.data.sizeBytes > MULTIPART_THRESHOLD;
  const usePresigned = isPresignedR2Enabled(c.env);
  const now = Date.now();
  const expiresAt = now + 24 * 60 * 60 * 1000;

  let r2UploadId: string | null = null;
  let uploadUrl: string | null = null;

  if (useMultipart) {
    const mp = await c.env.BUCKET.createMultipartUpload(r2Key, {
      httpMetadata: {
        contentType: parsed.data.mimeType || 'application/octet-stream',
      },
    });
    r2UploadId = mp.uploadId;
  } else if (usePresigned) {
    uploadUrl = await createPresignedPutUrl(
      c.env,
      r2Key,
      parsed.data.sizeBytes,
      parsed.data.mimeType || 'application/octet-stream',
      900
    );
  } else {
    uploadUrl = `/api/upload/proxy/${sessionId}`;
  }

  await db.insert(uploadSessions).values({
    id: sessionId,
    userId: user?.id ?? null,
    r2Key,
    r2UploadId,
    fileName: parsed.data.fileName,
    sizeBytes: parsed.data.sizeBytes,
    mimeType: parsed.data.mimeType || 'application/octet-stream',
    sha256: sha ?? null,
    scope: parsed.data.scope,
    folderId: parsed.data.scope === 'drive' ? (parsed.data.folderId ?? null) : null,
    mode: useMultipart ? 'multipart' : 'single',
    transport: usePresigned ? 'presigned' : 'proxy',
    partSize: DEFAULT_PART_SIZE,
    status: 'pending',
    creatorIp: clientIp,
    expiresAt,
    createdAt: now,
  });

  return c.json({
    instant: false,
    sessionId,
    mode: useMultipart ? 'multipart' : 'single',
    transport: usePresigned ? 'presigned' : 'proxy',
    partSize: DEFAULT_PART_SIZE,
    uploadUrl,
  });
});

uploadRoutes.post('/upload/sign-parts', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = signPartsSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: '分片签名参数无效' }, 400);
  }

  const db = drizzle(c.env.DB);
  const session = await db
    .select()
    .from(uploadSessions)
    .where(and(eq(uploadSessions.id, parsed.data.sessionId), eq(uploadSessions.status, 'pending')))
    .get();

  if (!session || session.mode !== 'multipart' || !session.r2UploadId) {
    return c.json({ error: '上传会话不存在或已失效' }, 404);
  }

  const maxParts = Math.ceil(session.sizeBytes / session.partSize);
  const signedParts: { partNumber: number; url: string }[] = [];

  for (const part of parsed.data.parts) {
    if (part.partNumber < 1 || part.partNumber > maxParts) {
      return c.json({ error: `分片编号越界（最大 ${maxParts} 片）` }, 400);
    }
    if (part.sizeBytes > session.partSize) {
      return c.json({ error: '单分片大小超过限制' }, 400);
    }
    if (session.transport === 'presigned' && isPresignedR2Enabled(c.env)) {
      const url = await createPresignedPartUrl(
        c.env,
        session.r2Key,
        session.r2UploadId,
        part.partNumber,
        part.sizeBytes,
        900
      );
      signedParts.push({ partNumber: part.partNumber, url });
    } else {
      signedParts.push({
        partNumber: part.partNumber,
        url: `/api/upload/proxy/${session.id}/part/${part.partNumber}`,
      });
    }
  }

  return c.json({ parts: signedParts });
});

/**
 * Streaming single-object upload proxy (used in local dev or when R2 S3 keys are not configured).
 * Strictly enforces Content-Length and exact byte size against session.sizeBytes.
 */
uploadRoutes.put('/upload/proxy/:sessionId', async (c) => {
  const sessionId = c.req.param('sessionId');
  const db = drizzle(c.env.DB);
  const session = await db
    .select()
    .from(uploadSessions)
    .where(and(eq(uploadSessions.id, sessionId), eq(uploadSessions.status, 'pending')))
    .get();

  if (!session || session.mode !== 'single') {
    return c.json({ error: '上传会话不存在或已过期' }, 404);
  }

  const contentLengthHeader = c.req.header('content-length');
  if (contentLengthHeader) {
    const declaredLen = parseInt(contentLengthHeader, 10);
    if (!Number.isFinite(declaredLen) || declaredLen !== session.sizeBytes) {
      return c.json({ error: '上传文件体积与声明不符，已拒绝' }, 400);
    }
  }

  const bodyStream = c.req.raw.body;
  if (!bodyStream) {
    return c.json({ error: '请求体为空' }, 400);
  }

  const obj = await c.env.BUCKET.put(session.r2Key, bodyStream, {
    httpMetadata: {
      contentType: session.mimeType,
    },
  });

  if (!obj || obj.size !== session.sizeBytes) {
    await deleteR2KeysSafely(c.env, [session.r2Key]);
    return c.json({ error: '实际写入字节数与声明不一致，已自动销毁该文件' }, 400);
  }

  return c.json({ ok: true, etag: obj.httpEtag, size: obj.size });
});

/**
 * Streaming multipart chunk upload proxy.
 */
uploadRoutes.put('/upload/proxy/:sessionId/part/:partNumber', async (c) => {
  const sessionId = c.req.param('sessionId');
  const partNumber = parseInt(c.req.param('partNumber'), 10);
  if (!Number.isFinite(partNumber) || partNumber < 1) {
    return c.json({ error: '分片号无效' }, 400);
  }

  const db = drizzle(c.env.DB);
  const session = await db
    .select()
    .from(uploadSessions)
    .where(and(eq(uploadSessions.id, sessionId), eq(uploadSessions.status, 'pending')))
    .get();

  if (!session || session.mode !== 'multipart' || !session.r2UploadId) {
    return c.json({ error: '分片会话不存在或已失效' }, 404);
  }

  const maxParts = Math.ceil(session.sizeBytes / session.partSize);
  if (partNumber > maxParts) {
    return c.json({ error: '分片编号越界' }, 400);
  }

  const bodyStream = c.req.raw.body;
  if (!bodyStream) {
    return c.json({ error: '分片数据为空' }, 400);
  }

  const mp = c.env.BUCKET.resumeMultipartUpload(session.r2Key, session.r2UploadId);
  const uploadedPart = await mp.uploadPart(partNumber, bodyStream);

  return c.json({
    ok: true,
    partNumber: uploadedPart.partNumber,
    etag: uploadedPart.etag,
  });
});

uploadRoutes.post('/upload/complete', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = completeSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: '完成上传参数无效' }, 400);
  }

  const db = drizzle(c.env.DB);
  const session = await db
    .select()
    .from(uploadSessions)
    .where(and(eq(uploadSessions.id, parsed.data.sessionId), eq(uploadSessions.status, 'pending')))
    .get();

  if (!session) {
    return c.json({ error: '上传会话不存在或已完成' }, 404);
  }

  if (session.mode === 'multipart') {
    if (!session.r2UploadId || !parsed.data.parts?.length) {
      return c.json({ error: '缺少分片列表' }, 400);
    }
    const mp = c.env.BUCKET.resumeMultipartUpload(session.r2Key, session.r2UploadId);
    const sortedParts = [...parsed.data.parts]
      .sort((a, b) => a.partNumber - b.partNumber)
      .map((p) => ({ partNumber: p.partNumber, etag: p.etag }));
    await mp.complete(sortedParts);
  }

  // Final hard security verification: inspect actual R2 object size!
  const head = await c.env.BUCKET.head(session.r2Key);
  if (!head) {
    return c.json({ error: '未在存储中找到已上传文件' }, 400);
  }

  const settings = await getAppSettings(c.env);
  const user = c.get('user');
  const maxAllowed = getMaxFileBytesForUser(settings, user?.role ?? null);

  if (head.size > maxAllowed || head.size !== session.sizeBytes) {
    // Tampering detected -> destroy object immediately
    await deleteR2KeysSafely(c.env, [session.r2Key]);
    await db
      .update(uploadSessions)
      .set({ status: 'aborted' })
      .where(eq(uploadSessions.id, session.id));
    return c.json({ error: '文件真实大小与声明不符或超过上限，已自动销毁' }, 400);
  }

  const now = Date.now();
  const blobId = randomId();
  const fileId = randomId();

  await db.insert(blobs).values({
    id: blobId,
    sha256: session.sha256,
    r2Key: session.r2Key,
    sizeBytes: head.size,
    mimeType: session.mimeType,
    refCount: 1,
    status: 'active',
    createdAt: now,
  });

  await db.insert(files).values({
    id: fileId,
    userId: session.userId,
    folderId: session.folderId,
    blobId,
    name: session.fileName,
    sizeBytes: head.size,
    mimeType: session.mimeType,
    scope: session.scope,
    isDeleted: 0,
    createdAt: now,
  });

  if (session.scope === 'drive' && session.userId) {
    await db
      .update(users)
      .set({ usedBytes: sql`${users.usedBytes} + ${head.size}` })
      .where(eq(users.id, session.userId));
  }

  await db
    .update(uploadSessions)
    .set({ status: 'completed' })
    .where(eq(uploadSessions.id, session.id));

  return c.json({
    file: {
      id: fileId,
      name: session.fileName,
      sizeBytes: head.size,
      mimeType: session.mimeType,
      scope: session.scope,
      folderId: session.folderId,
      hasThumb: false,
      isDeleted: false,
      deletedAt: null,
      createdAt: now,
    },
  });
});

uploadRoutes.post('/upload/abort', async (c) => {
  const body = (await c.req.json().catch(() => null)) as { sessionId?: string } | null;
  if (!body?.sessionId) {
    return c.json({ error: '缺少 sessionId' }, 400);
  }

  const db = drizzle(c.env.DB);
  const session = await db
    .select()
    .from(uploadSessions)
    .where(and(eq(uploadSessions.id, body.sessionId), eq(uploadSessions.status, 'pending')))
    .get();

  if (session) {
    if (session.mode === 'multipart' && session.r2UploadId) {
      try {
        const mp = c.env.BUCKET.resumeMultipartUpload(session.r2Key, session.r2UploadId);
        await mp.abort();
      } catch {
        // Ignore if already aborted
      }
    } else {
      await deleteR2KeysSafely(c.env, [session.r2Key]);
    }
    await db
      .update(uploadSessions)
      .set({ status: 'aborted' })
      .where(eq(uploadSessions.id, session.id));
  }

  return c.json({ ok: true });
});

/**
 * Optional client-generated WebP thumbnail upload (< 200KB) for fast image gallery loading.
 */
uploadRoutes.put('/upload/thumb/:fileId', async (c) => {
  const fileId = c.req.param('fileId');
  const contentLength = parseInt(c.req.header('content-length') || '0', 10);
  if (contentLength > 256 * 1024) {
    return c.json({ error: '缩略图过大' }, 413);
  }

  const db = drizzle(c.env.DB);
  const fileRow = await db.select().from(files).where(eq(files.id, fileId)).get();
  if (!fileRow) return c.json({ error: '文件不存在' }, 404);

  const blob = await db.select().from(blobs).where(eq(blobs.id, fileRow.blobId)).get();
  if (!blob || blob.thumbR2Key) return c.json({ ok: true });

  const body = c.req.raw.body;
  if (!body) return c.json({ error: '缩略图为空' }, 400);

  const thumbKey = `thumbs/${blob.id}.webp`;
  const putRes = await c.env.BUCKET.put(thumbKey, body, {
    httpMetadata: { contentType: 'image/webp' },
  });
  if (putRes && putRes.size <= 256 * 1024) {
    await db.update(blobs).set({ thumbR2Key: thumbKey }).where(eq(blobs.id, blob.id));
  } else {
    await deleteR2KeysSafely(c.env, [thumbKey]);
  }
  return c.json({ ok: true });
});
