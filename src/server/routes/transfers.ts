import { Hono } from 'hono';
import { z } from 'zod';
import { drizzle } from 'drizzle-orm/d1';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { blobs, files, transferItems, transfers, users } from '../db/schema';
import type { AppEnv } from '../types';
import {
  hashPassword,
  randomId,
  randomNumericCode,
  signJwt,
  verifyJwt,
  verifyPassword,
} from '../lib/crypto';
import { getAppSettings } from '../services/settings';
import { checkRateLimit, requireAuth } from '../middleware/auth';
import {
  createPresignedGetUrl,
  isPresignedR2Enabled,
  streamR2Object,
} from '../services/r2';
import { permanentlyDeleteFiles } from '../services/deletion';
import type { FileItemDTO, TransferSummaryDTO } from '../../shared/types';

export const transferRoutes = new Hono<AppEnv>();

const createTransferSchema = z.object({
  fileIds: z.array(z.string().min(1)).min(1).max(100),
  title: z.string().max(120).optional().default(''),
  password: z.string().max(32).optional(),
  expireHours: z.number().int().min(1).max(24 * 365).nullable().optional(),
  maxDownloads: z.number().int().min(1).max(10000).nullable().optional(),
});

const unlockSchema = z.object({
  password: z.string().min(1),
});

async function generateUniqueCode(db: ReturnType<typeof drizzle>): Promise<string> {
  for (let i = 0; i < 10; i++) {
    const code = randomNumericCode(6);
    const exists = await db
      .select({ id: transfers.id })
      .from(transfers)
      .where(eq(transfers.code, code))
      .get();
    if (!exists) return code;
  }
  return randomNumericCode(8);
}

transferRoutes.post('/transfers', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = createTransferSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || '创建分享参数无效' }, 400);
  }

  const user = c.get('user');
  const settings = await getAppSettings(c.env);
  const db = drizzle(c.env.DB);

  const fileRows = await db
    .select()
    .from(files)
    .where(and(inArray(files.id, parsed.data.fileIds), eq(files.isDeleted, 0)))
    .all();

  if (fileRows.length === 0) {
    return c.json({ error: '未找到有效的上传文件' }, 400);
  }

  // Ensure users can't attach someone else's private drive files
  for (const f of fileRows) {
    if (f.scope === 'drive' && f.userId !== user?.id && user?.role !== 'admin') {
      return c.json({ error: '无权分享他人云盘文件' }, 403);
    }
  }

  const maxGuestHours = settings.guestMaxExpireDays * 24;
  let expiresAt: number | null;
  if (!user) {
    const hours = Math.min(parsed.data.expireHours ?? 72, maxGuestHours);
    expiresAt = Date.now() + hours * 60 * 60 * 1000;
  } else {
    expiresAt =
      parsed.data.expireHours === null
        ? null
        : Date.now() + (parsed.data.expireHours ?? 72) * 60 * 60 * 1000;
  }

  const transferId = randomId();
  const code = await generateUniqueCode(db);
  const now = Date.now();
  const totalSizeBytes = fileRows.reduce((acc, f) => acc + f.sizeBytes, 0);
  const passwordHash = parsed.data.password?.trim()
    ? await hashPassword(parsed.data.password.trim())
    : null;

  await db.insert(transfers).values({
    id: transferId,
    code,
    userId: user?.id ?? null,
    title: parsed.data.title.trim() || fileRows[0].name,
    passwordHash,
    maxDownloads: parsed.data.maxDownloads ?? null,
    downloadCount: 0,
    totalSizeBytes,
    status: 'active',
    creatorIp: c.get('clientIp'),
    expiresAt,
    createdAt: now,
  });

  for (let i = 0; i < fileRows.length; i++) {
    await db.insert(transferItems).values({
      id: randomId(),
      transferId,
      fileId: fileRows[i].id,
      sortOrder: i,
    });
  }

  return c.json(
    {
      transfer: {
        id: transferId,
        code,
        title: parsed.data.title.trim() || fileRows[0].name,
        hasPassword: Boolean(passwordHash),
        locked: false,
        maxDownloads: parsed.data.maxDownloads ?? null,
        downloadCount: 0,
        totalSizeBytes,
        status: 'active',
        expiresAt,
        createdAt: now,
      },
    },
    201
  );
});

transferRoutes.get('/transfers/mine', requireAuth, async (c) => {
  const user = c.get('user')!;
  const db = drizzle(c.env.DB);
  const rows = await db
    .select()
    .from(transfers)
    .where(eq(transfers.userId, user.id))
    .orderBy(desc(transfers.createdAt))
    .limit(50)
    .all();

  return c.json({
    transfers: rows.map((t) => ({
      id: t.id,
      code: t.code,
      title: t.title,
      hasPassword: Boolean(t.passwordHash),
      maxDownloads: t.maxDownloads,
      downloadCount: t.downloadCount,
      totalSizeBytes: t.totalSizeBytes,
      status: t.expiresAt && t.expiresAt < Date.now() && t.status === 'active' ? 'expired' : t.status,
      expiresAt: t.expiresAt,
      createdAt: t.createdAt,
    })),
  });
});

async function loadTransferFiles(db: ReturnType<typeof drizzle>, transferId: string): Promise<FileItemDTO[]> {
  const rows = await db
    .select({
      id: files.id,
      name: files.name,
      sizeBytes: files.sizeBytes,
      mimeType: files.mimeType,
      scope: files.scope,
      folderId: files.folderId,
      isDeleted: files.isDeleted,
      deletedAt: files.deletedAt,
      createdAt: files.createdAt,
      thumbR2Key: blobs.thumbR2Key,
    })
    .from(transferItems)
    .innerJoin(files, eq(transferItems.fileId, files.id))
    .innerJoin(blobs, eq(files.blobId, blobs.id))
    .where(and(eq(transferItems.transferId, transferId), eq(files.isDeleted, 0)))
    .orderBy(transferItems.sortOrder)
    .all();

  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    sizeBytes: r.sizeBytes,
    mimeType: r.mimeType,
    scope: r.scope,
    folderId: r.folderId,
    hasThumb: Boolean(r.thumbR2Key),
    isDeleted: r.isDeleted === 1,
    deletedAt: r.deletedAt,
    createdAt: r.createdAt,
  }));
}

transferRoutes.get('/transfers/:code', async (c) => {
  const code = c.req.param('code').replace(/\s+/g, '');
  const unlockToken = c.req.header('x-unlock-token') || c.req.query('unlockToken');
  const user = c.get('user');

  const db = drizzle(c.env.DB);
  const transfer = await db.select().from(transfers).where(eq(transfers.code, code)).get();
  if (!transfer) {
    return c.json({ error: '取件码无效或分享不存在' }, 404);
  }

  const now = Date.now();
  if (transfer.status === 'banned') {
    return c.json({ error: '该分享已被管理员下架' }, 410);
  }
  if (transfer.status === 'expired' || (transfer.expiresAt && transfer.expiresAt < now)) {
    return c.json({ error: '该分享已过期失效' }, 410);
  }
  if (transfer.maxDownloads && transfer.downloadCount >= transfer.maxDownloads) {
    return c.json({ error: '该分享已达到最大下载次数上限' }, 410);
  }

  let unlocked = !transfer.passwordHash || user?.role === 'admin' || (user && transfer.userId === user.id);
  if (!unlocked && unlockToken) {
    const payload = await verifyJwt<{ transferId: string }>(unlockToken, c.env.JWT_SECRET);
    if (payload?.transferId === transfer.id) {
      unlocked = true;
    }
  }

  const fileList = unlocked ? await loadTransferFiles(db, transfer.id) : [];

  const summary: TransferSummaryDTO = {
    id: transfer.id,
    code: transfer.code,
    title: transfer.title,
    hasPassword: Boolean(transfer.passwordHash),
    locked: !unlocked,
    maxDownloads: transfer.maxDownloads,
    downloadCount: transfer.downloadCount,
    totalSizeBytes: transfer.totalSizeBytes,
    status: transfer.status,
    expiresAt: transfer.expiresAt,
    createdAt: transfer.createdAt,
    files: fileList,
  };

  return c.json({ transfer: summary });
});

transferRoutes.post('/transfers/:code/unlock', async (c) => {
  const code = c.req.param('code').replace(/\s+/g, '');
  const rl = await checkRateLimit(c.env, `unlock:${c.get('clientIp')}:${code}`, 20);
  if (!rl.allowed) {
    return c.json({ error: '密码尝试次数过多，请稍后再试' }, 429);
  }

  const body = await c.req.json().catch(() => null);
  const parsed = unlockSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: '请输入提取密码' }, 400);
  }

  const db = drizzle(c.env.DB);
  const transfer = await db.select().from(transfers).where(eq(transfers.code, code)).get();
  if (!transfer || transfer.status !== 'active') {
    return c.json({ error: '分享不存在或已失效' }, 404);
  }
  if (!transfer.passwordHash) {
    const token = await signJwt({ transferId: transfer.id }, c.env.JWT_SECRET, '2h');
    return c.json({ unlockToken: token });
  }

  const ok = await verifyPassword(parsed.data.password.trim(), transfer.passwordHash);
  if (!ok) {
    return c.json({ error: '提取密码错误' }, 403);
  }

  const unlockToken = await signJwt({ transferId: transfer.id }, c.env.JWT_SECRET, '2h');
  return c.json({ unlockToken });
});

transferRoutes.post('/transfers/:code/save-to-drive', requireAuth, async (c) => {
  const user = c.get('user')!;
  const code = c.req.param('code').replace(/\s+/g, '');
  const unlockToken = c.req.header('x-unlock-token');
  const body = (await c.req.json().catch(() => ({}))) as { folderId?: string | null };

  const db = drizzle(c.env.DB);
  const transfer = await db.select().from(transfers).where(eq(transfers.code, code)).get();
  if (!transfer || transfer.status !== 'active' || (transfer.expiresAt && transfer.expiresAt < Date.now())) {
    return c.json({ error: '分享不存在或已过期' }, 404);
  }

  if (transfer.passwordHash && user.role !== 'admin' && transfer.userId !== user.id) {
    const payload = unlockToken ? await verifyJwt<{ transferId: string }>(unlockToken, c.env.JWT_SECRET) : null;
    if (payload?.transferId !== transfer.id) {
      return c.json({ error: '请先输入提取密码解锁该分享' }, 403);
    }
  }

  const items = await db
    .select({
      fileId: files.id,
      blobId: files.blobId,
      name: files.name,
      sizeBytes: files.sizeBytes,
      mimeType: files.mimeType,
    })
    .from(transferItems)
    .innerJoin(files, eq(transferItems.fileId, files.id))
    .where(and(eq(transferItems.transferId, transfer.id), eq(files.isDeleted, 0)))
    .all();

  if (items.length === 0) {
    return c.json({ error: '该分享下没有可转存的文件' }, 400);
  }

  const totalNeed = items.reduce((sum, i) => sum + i.sizeBytes, 0);
  if (user.usedBytes + totalNeed > user.quotaBytes) {
    return c.json({ error: '您的 10GB 云盘剩余空间不足，无法转存' }, 413);
  }

  const now = Date.now();
  for (const item of items) {
    await db
      .update(blobs)
      .set({ refCount: sql`${blobs.refCount} + 1` })
      .where(eq(blobs.id, item.blobId));

    await db.insert(files).values({
      id: randomId(),
      userId: user.id,
      folderId: body.folderId ?? null,
      blobId: item.blobId,
      name: item.name,
      sizeBytes: item.sizeBytes,
      mimeType: item.mimeType,
      scope: 'drive',
      isDeleted: 0,
      createdAt: now,
    });
  }

  await db
    .update(users)
    .set({ usedBytes: sql`${users.usedBytes} + ${totalNeed}` })
    .where(eq(users.id, user.id));

  return c.json({ ok: true, savedCount: items.length, savedBytes: totalNeed });
});

transferRoutes.delete('/transfers/:id', requireAuth, async (c) => {
  const user = c.get('user')!;
  const id = c.req.param('id');
  const db = drizzle(c.env.DB);
  const transfer = await db.select().from(transfers).where(eq(transfers.id, id)).get();
  if (!transfer) return c.json({ error: '分享不存在' }, 404);
  if (transfer.userId !== user.id && user.role !== 'admin') {
    return c.json({ error: '无权删除该分享' }, 403);
  }

  const items = await db
    .select({ fileId: files.id, scope: files.scope })
    .from(transferItems)
    .innerJoin(files, eq(transferItems.fileId, files.id))
    .where(eq(transferItems.transferId, id))
    .all();

  await db.delete(transfers).where(eq(transfers.id, id));
  const tempIds = items.filter((i) => i.scope === 'temp_transfer').map((i) => i.fileId);
  if (tempIds.length > 0) {
    await permanentlyDeleteFiles(c.env, tempIds, {
      actorId: user.id,
      ip: c.get('clientIp'),
      reason: 'owner_delete_transfer',
    });
  }

  return c.json({ ok: true });
});

/**
 * Generates an authorized download / preview URL (direct R2 Presigned URL or signed Worker Range-streaming URL).
 */
transferRoutes.get('/files/:id/url', async (c) => {
  const fileId = c.req.param('id');
  const mode = c.req.query('mode') === 'preview' ? 'preview' : 'download';
  const transferCode = c.req.query('code')?.replace(/\s+/g, '');
  const unlockToken = c.req.header('x-unlock-token') || c.req.query('unlockToken');
  const user = c.get('user');

  const db = drizzle(c.env.DB);
  const row = await db
    .select({
      file: files,
      blob: blobs,
    })
    .from(files)
    .innerJoin(blobs, eq(files.blobId, blobs.id))
    .where(eq(files.id, fileId))
    .get();

  if (!row) {
    return c.json({ error: '文件不存在或已被删除' }, 404);
  }

  let authorized = false;
  let activeTransferId: string | null = null;

  if (user?.role === 'admin' || (user && row.file.userId === user.id)) {
    authorized = true;
  } else if (transferCode) {
    const transfer = await db.select().from(transfers).where(eq(transfers.code, transferCode)).get();
    if (
      transfer &&
      transfer.status === 'active' &&
      (!transfer.expiresAt || transfer.expiresAt >= Date.now()) &&
      (!transfer.maxDownloads || transfer.downloadCount < transfer.maxDownloads)
    ) {
      const link = await db
        .select({ id: transferItems.id })
        .from(transferItems)
        .where(and(eq(transferItems.transferId, transfer.id), eq(transferItems.fileId, fileId)))
        .get();
      if (link) {
        if (!transfer.passwordHash) {
          authorized = true;
          activeTransferId = transfer.id;
        } else if (unlockToken) {
          const payload = await verifyJwt<{ transferId: string }>(unlockToken, c.env.JWT_SECRET);
          if (payload?.transferId === transfer.id) {
            authorized = true;
            activeTransferId = transfer.id;
          }
        }
      }
    }
  }

  if (!authorized) {
    return c.json({ error: '无权访问该文件' }, 403);
  }

  if (mode === 'download' && activeTransferId) {
    await db
      .update(transfers)
      .set({ downloadCount: sql`${transfers.downloadCount} + 1` })
      .where(eq(transfers.id, activeTransferId));
  }

  let url: string;
  if (isPresignedR2Enabled(c.env)) {
    url = await createPresignedGetUrl(
      c.env,
      row.blob.r2Key,
      row.file.name,
      mode,
      row.file.mimeType,
      3600
    );
  } else {
    const streamToken = await signJwt(
      { fileId: row.file.id, mode, thumb: false },
      c.env.JWT_SECRET,
      '1h'
    );
    url = `/api/files/${row.file.id}/stream?token=${encodeURIComponent(streamToken)}`;
  }

  let thumbUrl: string | null = null;
  if (row.blob.thumbR2Key) {
    const thumbToken = await signJwt(
      { fileId: row.file.id, mode: 'preview', thumb: true },
      c.env.JWT_SECRET,
      '1h'
    );
    thumbUrl = `/api/files/${row.file.id}/stream?token=${encodeURIComponent(thumbToken)}`;
  }

  return c.json({
    url,
    thumbUrl,
    fileName: row.file.name,
    mimeType: row.file.mimeType,
    sizeBytes: row.file.sizeBytes,
  });
});

transferRoutes.get('/files/:id/stream', async (c) => {
  const fileId = c.req.param('id');
  const token = c.req.query('token');
  if (!token) return c.json({ error: '缺少访问令牌' }, 401);

  const payload = await verifyJwt<{ fileId: string; mode: 'preview' | 'download'; thumb?: boolean }>(
    token,
    c.env.JWT_SECRET
  );
  if (!payload || payload.fileId !== fileId) {
    return c.json({ error: '访问令牌无效或已过期' }, 403);
  }

  const db = drizzle(c.env.DB);
  const row = await db
    .select({ file: files, blob: blobs })
    .from(files)
    .innerJoin(blobs, eq(files.blobId, blobs.id))
    .where(eq(files.id, fileId))
    .get();

  if (!row) return c.json({ error: '文件不存在' }, 404);

  const key = payload.thumb && row.blob.thumbR2Key ? row.blob.thumbR2Key : row.blob.r2Key;
  const mime = payload.thumb ? 'image/webp' : row.file.mimeType;

  return streamR2Object(c.env, c.req.raw, key, row.file.name, payload.mode, mime);
});

/**
 * Clean public direct-download endpoints:
 *   GET /d/:code
 *   GET /d/:code/:fileId
 *   GET /d/:code/:fileId/:fileName
 * Supports browser downloads, curl, wget, IDM multi-thread Range requests, and optional ?inline=1.
 */
export const directRoutes = new Hono<AppEnv>();

async function handleDirectDownload(
  c: import('hono').Context<AppEnv>,
  codeParam: string,
  fileIdParam?: string
) {
  const code = codeParam.replace(/\s+/g, '');
  const unlockToken = c.req.query('token') || c.req.header('x-unlock-token');
  const pwdParam = c.req.query('pwd');
  const mode: 'preview' | 'download' = c.req.query('inline') === '1' ? 'preview' : 'download';
  const user = c.get('user');

  const db = drizzle(c.env.DB);
  const transfer = await db.select().from(transfers).where(eq(transfers.code, code)).get();
  if (!transfer) {
    return c.text('Not Found: invalid transfer code', 404);
  }

  const now = Date.now();
  if (transfer.status === 'banned') {
    return c.text('Gone: transfer removed by admin', 410);
  }
  if (transfer.status === 'expired' || (transfer.expiresAt && transfer.expiresAt < now)) {
    return c.text('Gone: transfer expired', 410);
  }
  if (transfer.maxDownloads && transfer.downloadCount >= transfer.maxDownloads) {
    return c.text('Gone: download limit reached', 410);
  }

  // Verify password if transfer is locked
  if (transfer.passwordHash && user?.role !== 'admin' && !(user && transfer.userId === user.id)) {
    let unlocked = false;
    if (unlockToken) {
      const payload = await verifyJwt<{ transferId: string }>(unlockToken, c.env.JWT_SECRET);
      if (payload?.transferId === transfer.id) unlocked = true;
    }
    if (!unlocked && pwdParam) {
      unlocked = await verifyPassword(pwdParam, transfer.passwordHash);
    }
    if (!unlocked) {
      return c.text('Forbidden: password required (open /s/' + code + ' to unlock)', 403);
    }
  }

  // Locate requested file (or first file if fileId omitted)
  const items = await db
    .select({
      file: files,
      blob: blobs,
    })
    .from(transferItems)
    .innerJoin(files, eq(transferItems.fileId, files.id))
    .innerJoin(blobs, eq(files.blobId, blobs.id))
    .where(and(eq(transferItems.transferId, transfer.id), eq(files.isDeleted, 0)))
    .orderBy(transferItems.sortOrder)
    .all();

  if (items.length === 0) {
    return c.text('Not Found: no files in transfer', 404);
  }

  const target = fileIdParam
    ? items.find((i) => i.file.id === fileIdParam) ??
      items.find((i) => i.file.name === fileIdParam)
    : items[0];

  if (!target) {
    return c.text('Not Found: file not in transfer', 404);
  }

  // Count non-range or initial-byte GET downloads
  const rangeHeader = c.req.header('range');
  if (c.req.method === 'GET' && (!rangeHeader || rangeHeader.startsWith('bytes=0-'))) {
    await db
      .update(transfers)
      .set({ downloadCount: sql`${transfers.downloadCount} + 1` })
      .where(eq(transfers.id, transfer.id));
  }

  if (isPresignedR2Enabled(c.env)) {
    const presigned = await createPresignedGetUrl(
      c.env,
      target.blob.r2Key,
      target.file.name,
      mode,
      target.file.mimeType,
      3600
    );
    return c.redirect(presigned, 302);
  }

  return streamR2Object(
    c.env,
    c.req.raw,
    target.blob.r2Key,
    target.file.name,
    mode,
    target.file.mimeType
  );
}

directRoutes.on(['GET', 'HEAD'], '/:code', (c) => handleDirectDownload(c, c.req.param('code')));
directRoutes.on(['GET', 'HEAD'], '/:code/:fileId', (c) =>
  handleDirectDownload(c, c.req.param('code'), c.req.param('fileId'))
);
directRoutes.on(['GET', 'HEAD'], '/:code/:fileId/:fileName', (c) =>
  handleDirectDownload(c, c.req.param('code'), c.req.param('fileId'))
);
