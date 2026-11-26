import { Hono } from 'hono';
import { z } from 'zod';
import { drizzle } from 'drizzle-orm/d1';
import { desc, eq, like, or, sql } from 'drizzle-orm';
import {
  auditLogs,
  blobs,
  files,
  transferItems,
  transfers,
  users,
} from '../db/schema';
import type { AppEnv } from '../types';
import { requireAdmin } from '../middleware/auth';
import { getAppSettings, getTotalStorageBytes, saveAppSettings } from '../services/settings';
import {
  permanentlyDeleteFiles,
  runScheduledCleanup,
  scanAndReconcileOrphans,
  writeAuditLog,
} from '../services/deletion';

export const adminRoutes = new Hono<AppEnv>();

adminRoutes.use('/admin/*', requireAdmin);

const updateSettingsSchema = z.object({
  siteName: z.string().min(1).max(60).optional(),
  announcement: z.string().max(300).optional(),
  uploadMode: z.enum(['closed', 'admin_only', 'passcode_required', 'public']).optional(),
  uploadPasscode: z.string().max(64).optional(),
  allowRegistration: z.boolean().optional(),
  guestMaxFileBytes: z.number().int().min(1024 * 1024).max(5 * 1024 * 1024 * 1024).optional(),
  userMaxFileBytes: z.number().int().min(1024 * 1024).max(10 * 1024 * 1024 * 1024).optional(),
  adminMaxFileBytes: z.number().int().min(1024 * 1024).max(50 * 1024 * 1024 * 1024).optional(),
  defaultUserQuotaBytes: z.number().int().min(10 * 1024 * 1024).max(100 * 1024 * 1024 * 1024).optional(),
  globalStorageLimitBytes: z.number().int().min(10 * 1024 * 1024).max(1024 * 1024 * 1024 * 1024).optional(),
  guestMaxExpireDays: z.number().int().min(1).max(90).optional(),
  trashRetentionDays: z.number().int().min(1).max(90).optional(),
  rateLimitPerHour: z.number().int().min(1).max(10000).optional(),
  blockedExtensions: z.array(z.string().max(16)).max(50).optional(),
});

const batchDeleteFilesSchema = z.object({
  fileIds: z.array(z.string().min(1)).min(1).max(200),
  forceDestroyBlobs: z.boolean().optional().default(true),
});

const patchTransferSchema = z.object({
  status: z.enum(['active', 'expired', 'banned']).optional(),
  extendHours: z.number().int().min(1).max(24 * 365).optional(),
});

const patchUserSchema = z.object({
  quotaBytes: z.number().int().min(0).max(1024 * 1024 * 1024 * 1024).optional(),
  status: z.enum(['active', 'banned']).optional(),
  role: z.enum(['user', 'admin']).optional(),
});

adminRoutes.get('/admin/stats', async (c) => {
  const db = drizzle(c.env.DB);
  const settings = await getAppSettings(c.env);
  const totalStorageBytes = await getTotalStorageBytes(c.env);

  const [blobStats, fileStats, transferStats, userStats] = await Promise.all([
    db
      .select({
        count: sql<number>`COUNT(*)`,
        pendingDeleteCount: sql<number>`SUM(CASE WHEN ${blobs.status} = 'pending_delete' THEN 1 ELSE 0 END)`,
      })
      .from(blobs)
      .get(),
    db
      .select({
        totalFiles: sql<number>`COUNT(*)`,
        logicalBytes: sql<number>`COALESCE(SUM(${files.sizeBytes}), 0)`,
      })
      .from(files)
      .get(),
    db
      .select({
        totalTransfers: sql<number>`COUNT(*)`,
        activeTransfers: sql<number>`SUM(CASE WHEN ${transfers.status} = 'active' THEN 1 ELSE 0 END)`,
        totalDownloads: sql<number>`COALESCE(SUM(${transfers.downloadCount}), 0)`,
      })
      .from(transfers)
      .get(),
    db
      .select({
        totalUsers: sql<number>`COUNT(*)`,
      })
      .from(users)
      .get(),
  ]);

  const freeTierBytes = 10 * 1024 * 1024 * 1024; // 10GB Cloudflare R2 free tier
  return c.json({
    storage: {
      physicalBytes: totalStorageBytes,
      logicalBytes: Number(fileStats?.logicalBytes ?? 0),
      dedupSavedBytes: Math.max(0, Number(fileStats?.logicalBytes ?? 0) - totalStorageBytes),
      circuitBreakerBytes: settings.globalStorageLimitBytes,
      freeTierBytes,
      usagePercentOfFreeTier: Number(((totalStorageBytes / freeTierBytes) * 100).toFixed(2)),
      blobCount: Number(blobStats?.count ?? 0),
      pendingDeleteCount: Number(blobStats?.pendingDeleteCount ?? 0),
    },
    counts: {
      totalFiles: Number(fileStats?.totalFiles ?? 0),
      totalTransfers: Number(transferStats?.totalTransfers ?? 0),
      activeTransfers: Number(transferStats?.activeTransfers ?? 0),
      totalDownloads: Number(transferStats?.totalDownloads ?? 0),
      totalUsers: Number(userStats?.totalUsers ?? 0),
    },
    uploadMode: settings.uploadMode,
    guestMaxFileBytes: settings.guestMaxFileBytes,
  });
});

adminRoutes.get('/admin/files', async (c) => {
  const q = c.req.query('q')?.trim();
  const sort = c.req.query('sort') || 'newest'; // newest | largest
  const db = drizzle(c.env.DB);

  const query = db
    .select({
      id: files.id,
      name: files.name,
      sizeBytes: files.sizeBytes,
      mimeType: files.mimeType,
      scope: files.scope,
      isDeleted: files.isDeleted,
      createdAt: files.createdAt,
      blobId: blobs.id,
      r2Key: blobs.r2Key,
      refCount: blobs.refCount,
      blobStatus: blobs.status,
      ownerEmail: users.email,
    })
    .from(files)
    .innerJoin(blobs, eq(files.blobId, blobs.id))
    .leftJoin(users, eq(files.userId, users.id));

  const rows = await (q
    ? query.where(or(like(files.name, `%${q}%`), like(users.email, `%${q}%`)))
    : query
  )
    .orderBy(sort === 'largest' ? desc(files.sizeBytes) : desc(files.createdAt))
    .limit(100)
    .all();

  return c.json({ files: rows });
});

adminRoutes.delete('/admin/files', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = batchDeleteFilesSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: '请选择要删除的文件' }, 400);
  }

  const admin = c.get('user')!;
  const result = await permanentlyDeleteFiles(c.env, parsed.data.fileIds, {
    forceDestroyBlobs: parsed.data.forceDestroyBlobs,
    actorId: admin.id,
    ip: c.get('clientIp'),
    reason: 'admin_manual_delete',
  });

  return c.json({ ok: true, ...result });
});

adminRoutes.get('/admin/transfers', async (c) => {
  const q = c.req.query('q')?.trim();
  const db = drizzle(c.env.DB);

  const query = db
    .select({
      id: transfers.id,
      code: transfers.code,
      title: transfers.title,
      totalSizeBytes: transfers.totalSizeBytes,
      downloadCount: transfers.downloadCount,
      maxDownloads: transfers.maxDownloads,
      status: transfers.status,
      creatorIp: transfers.creatorIp,
      expiresAt: transfers.expiresAt,
      createdAt: transfers.createdAt,
      ownerEmail: users.email,
    })
    .from(transfers)
    .leftJoin(users, eq(transfers.userId, users.id));

  const rows = await (q
    ? query.where(or(like(transfers.code, `%${q}%`), like(transfers.title, `%${q}%`), like(transfers.creatorIp, `%${q}%`)))
    : query
  )
    .orderBy(desc(transfers.createdAt))
    .limit(100)
    .all();

  return c.json({ transfers: rows });
});

adminRoutes.patch('/admin/transfers/:id', async (c) => {
  const id = c.req.param('id');
  const body = await c.req.json().catch(() => null);
  const parsed = patchTransferSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: '参数无效' }, 400);

  const db = drizzle(c.env.DB);
  const transfer = await db.select().from(transfers).where(eq(transfers.id, id)).get();
  if (!transfer) return c.json({ error: '分享不存在' }, 404);

  const update: Partial<typeof transfers.$inferInsert> = {};
  if (parsed.data.status) update.status = parsed.data.status;
  if (parsed.data.extendHours) {
    const base = Math.max(Date.now(), transfer.expiresAt ?? Date.now());
    update.expiresAt = base + parsed.data.extendHours * 60 * 60 * 1000;
    if (transfer.status === 'expired') update.status = 'active';
  }

  await db.update(transfers).set(update).where(eq(transfers.id, id));
  await writeAuditLog(c.env, {
    actorId: c.get('user')!.id,
    action: 'admin_patch_transfer',
    targetType: 'transfer',
    targetId: id,
    detail: parsed.data,
    ip: c.get('clientIp'),
  });

  return c.json({ ok: true });
});

adminRoutes.delete('/admin/transfers/:id', async (c) => {
  const id = c.req.param('id');
  const destroyFiles = c.req.query('destroyFiles') !== '0';
  const db = drizzle(c.env.DB);

  const linked = await db
    .select({ fileId: transferItems.fileId })
    .from(transferItems)
    .where(eq(transferItems.transferId, id))
    .all();

  await db.delete(transfers).where(eq(transfers.id, id));

  let deletion = null;
  if (destroyFiles && linked.length > 0) {
    deletion = await permanentlyDeleteFiles(
      c.env,
      linked.map((l) => l.fileId),
      {
        forceDestroyBlobs: true,
        actorId: c.get('user')!.id,
        ip: c.get('clientIp'),
        reason: 'admin_destroy_transfer',
      }
    );
  }

  return c.json({ ok: true, deletion });
});

adminRoutes.post('/admin/storage/cleanup-expired', async (c) => {
  const summary = await runScheduledCleanup(c.env, c.get('user')!.id);
  return c.json({ ok: true, summary });
});

adminRoutes.get('/admin/storage/orphans', async (c) => {
  const scan = await scanAndReconcileOrphans(c.env, false, c.get('user')!.id, c.get('clientIp'));
  return c.json(scan);
});

adminRoutes.post('/admin/storage/reconcile', async (c) => {
  const scan = await scanAndReconcileOrphans(c.env, true, c.get('user')!.id, c.get('clientIp'));
  return c.json({ ok: true, ...scan });
});

adminRoutes.get('/admin/users', async (c) => {
  const db = drizzle(c.env.DB);
  const rows = await db
    .select({
      id: users.id,
      email: users.email,
      nickname: users.nickname,
      role: users.role,
      quotaBytes: users.quotaBytes,
      usedBytes: users.usedBytes,
      status: users.status,
      createdAt: users.createdAt,
    })
    .from(users)
    .orderBy(desc(users.createdAt))
    .limit(100)
    .all();

  return c.json({ users: rows });
});

adminRoutes.patch('/admin/users/:id', async (c) => {
  const id = c.req.param('id');
  const body = await c.req.json().catch(() => null);
  const parsed = patchUserSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: '参数无效' }, 400);

  const db = drizzle(c.env.DB);
  await db.update(users).set(parsed.data).where(eq(users.id, id));
  await writeAuditLog(c.env, {
    actorId: c.get('user')!.id,
    action: 'admin_patch_user',
    targetType: 'user',
    targetId: id,
    detail: parsed.data,
    ip: c.get('clientIp'),
  });
  return c.json({ ok: true });
});

adminRoutes.get('/admin/settings', async (c) => {
  const settings = await getAppSettings(c.env);
  return c.json({ settings });
});

adminRoutes.put('/admin/settings', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = updateSettingsSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || '配置参数无效' }, 400);
  }

  const next = await saveAppSettings(c.env, parsed.data);
  await writeAuditLog(c.env, {
    actorId: c.get('user')!.id,
    action: 'admin_update_settings',
    targetType: 'settings',
    detail: {
      uploadMode: next.uploadMode,
      guestMaxFileBytes: next.guestMaxFileBytes,
      globalStorageLimitBytes: next.globalStorageLimitBytes,
    },
    ip: c.get('clientIp'),
  });

  return c.json({ ok: true, settings: next });
});

adminRoutes.get('/admin/logs', async (c) => {
  const db = drizzle(c.env.DB);
  const rows = await db
    .select()
    .from(auditLogs)
    .orderBy(desc(auditLogs.createdAt))
    .limit(80)
    .all();

  return c.json({ logs: rows });
});
