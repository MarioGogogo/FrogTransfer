import { Hono } from 'hono';
import { z } from 'zod';
import { drizzle } from 'drizzle-orm/d1';
import { and, desc, eq, isNull, like } from 'drizzle-orm';
import { blobs, files, folders, users } from '../db/schema';
import type { AppEnv } from '../types';
import { requireAuth } from '../middleware/auth';
import { randomId } from '../lib/crypto';
import { permanentlyDeleteFiles } from '../services/deletion';

export const driveRoutes = new Hono<AppEnv>();

driveRoutes.use('/drive/*', requireAuth);

const createFolderSchema = z.object({
  name: z.string().min(1, '请输入文件夹名称').max(80),
  parentId: z.string().nullable().optional(),
});

const patchItemSchema = z.object({
  name: z.string().min(1).max(255).optional(),
  folderId: z.string().nullable().optional(),
});

driveRoutes.get('/drive/items', async (c) => {
  const user = c.get('user')!;
  const folderId = c.req.query('folderId') || null;
  const trash = c.req.query('trash') === '1';
  const search = c.req.query('q')?.trim();
  const category = c.req.query('category')?.trim();

  const db = drizzle(c.env.DB);

  // Refresh latest user quota info
  const latestUser = await db.select().from(users).where(eq(users.id, user.id)).get();

  // Build folder query
  const folderConditions = [
    eq(folders.userId, user.id),
    eq(folders.isDeleted, trash ? 1 : 0),
  ];
  if (!trash && !search && !category) {
    folderConditions.push(folderId ? eq(folders.parentId, folderId) : isNull(folders.parentId));
  }
  if (search) {
    folderConditions.push(like(folders.name, `%${search}%`));
  }

  const folderRows =
    category && !trash
      ? []
      : await db
          .select()
          .from(folders)
          .where(and(...folderConditions))
          .orderBy(desc(folders.createdAt))
          .all();

  // Build file query
  const fileConditions = [
    eq(files.userId, user.id),
    eq(files.scope, 'drive'),
    eq(files.isDeleted, trash ? 1 : 0),
  ];
  if (!trash && !search && !category) {
    fileConditions.push(folderId ? eq(files.folderId, folderId) : isNull(files.folderId));
  }
  if (search) {
    fileConditions.push(like(files.name, `%${search}%`));
  }

  let fileRows = await db
    .select({
      file: files,
      thumbR2Key: blobs.thumbR2Key,
    })
    .from(files)
    .innerJoin(blobs, eq(files.blobId, blobs.id))
    .where(and(...fileConditions))
    .orderBy(desc(files.createdAt))
    .all();

  if (category) {
    fileRows = fileRows.filter(({ file }) => {
      const m = file.mimeType.toLowerCase();
      if (category === 'image') return m.startsWith('image/');
      if (category === 'video') return m.startsWith('video/');
      if (category === 'audio') return m.startsWith('audio/');
      if (category === 'doc') return m.includes('pdf') || m.startsWith('text/') || /\.(doc|docx|xls|xlsx|ppt|pptx|md|txt)$/i.test(file.name);
      return true;
    });
  }

  // Breadcrumb path if inside a folder
  const breadcrumbs: { id: string; name: string }[] = [];
  let cursor = folderId;
  let guard = 0;
  while (cursor && guard < 12) {
    const f = await db
      .select({ id: folders.id, name: folders.name, parentId: folders.parentId })
      .from(folders)
      .where(and(eq(folders.id, cursor), eq(folders.userId, user.id)))
      .get();
    if (!f) break;
    breadcrumbs.unshift({ id: f.id, name: f.name });
    cursor = f.parentId;
    guard++;
  }

  return c.json({
    quotaBytes: latestUser?.quotaBytes ?? user.quotaBytes,
    usedBytes: latestUser?.usedBytes ?? user.usedBytes,
    breadcrumbs,
    folders: folderRows.map((f) => ({
      id: f.id,
      name: f.name,
      parentId: f.parentId,
      createdAt: f.createdAt,
    })),
    files: fileRows.map(({ file, thumbR2Key }) => ({
      id: file.id,
      name: file.name,
      sizeBytes: file.sizeBytes,
      mimeType: file.mimeType,
      scope: file.scope,
      folderId: file.folderId,
      hasThumb: Boolean(thumbR2Key),
      isDeleted: file.isDeleted === 1,
      deletedAt: file.deletedAt,
      createdAt: file.createdAt,
    })),
  });
});

driveRoutes.post('/drive/folders', async (c) => {
  const user = c.get('user')!;
  const body = await c.req.json().catch(() => null);
  const parsed = createFolderSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || '文件夹名无效' }, 400);
  }

  const db = drizzle(c.env.DB);
  const id = randomId();
  const now = Date.now();
  await db.insert(folders).values({
    id,
    userId: user.id,
    parentId: parsed.data.parentId ?? null,
    name: parsed.data.name.trim(),
    isDeleted: 0,
    createdAt: now,
  });

  return c.json(
    {
      folder: {
        id,
        name: parsed.data.name.trim(),
        parentId: parsed.data.parentId ?? null,
        createdAt: now,
      },
    },
    201
  );
});

driveRoutes.delete('/drive/folders/:id', async (c) => {
  const user = c.get('user')!;
  const folderId = c.req.param('id');
  const permanent = c.req.query('permanent') === '1';
  const db = drizzle(c.env.DB);

  const folder = await db
    .select()
    .from(folders)
    .where(and(eq(folders.id, folderId), eq(folders.userId, user.id)))
    .get();
  if (!folder) return c.json({ error: '文件夹不存在' }, 404);

  const childFiles = await db
    .select({ id: files.id })
    .from(files)
    .where(and(eq(files.folderId, folderId), eq(files.userId, user.id)))
    .all();

  if (permanent) {
    if (childFiles.length > 0) {
      await permanentlyDeleteFiles(
        c.env,
        childFiles.map((f) => f.id),
        { actorId: user.id, ip: c.get('clientIp'), reason: 'drive_delete_folder' }
      );
    }
    await db.delete(folders).where(eq(folders.id, folderId));
  } else {
    const now = Date.now();
    await db.update(folders).set({ isDeleted: 1, deletedAt: now }).where(eq(folders.id, folderId));
    await db
      .update(files)
      .set({ isDeleted: 1, deletedAt: now })
      .where(and(eq(files.folderId, folderId), eq(files.userId, user.id)));
  }

  return c.json({ ok: true });
});

driveRoutes.patch('/drive/files/:id', async (c) => {
  const user = c.get('user')!;
  const fileId = c.req.param('id');
  const body = await c.req.json().catch(() => null);
  const parsed = patchItemSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: '参数无效' }, 400);

  const db = drizzle(c.env.DB);
  const existing = await db
    .select()
    .from(files)
    .where(and(eq(files.id, fileId), eq(files.userId, user.id), eq(files.scope, 'drive')))
    .get();
  if (!existing) return c.json({ error: '文件不存在' }, 404);

  const update: Partial<typeof files.$inferInsert> = {};
  if (parsed.data.name) update.name = parsed.data.name.trim();
  if (parsed.data.folderId !== undefined) update.folderId = parsed.data.folderId;

  await db.update(files).set(update).where(eq(files.id, fileId));
  return c.json({ ok: true });
});

driveRoutes.delete('/drive/files/:id', async (c) => {
  const user = c.get('user')!;
  const fileId = c.req.param('id');
  const permanent = c.req.query('permanent') === '1';
  const db = drizzle(c.env.DB);

  const existing = await db
    .select()
    .from(files)
    .where(and(eq(files.id, fileId), eq(files.userId, user.id), eq(files.scope, 'drive')))
    .get();
  if (!existing) return c.json({ error: '文件不存在' }, 404);

  if (permanent) {
    const result = await permanentlyDeleteFiles(c.env, [fileId], {
      actorId: user.id,
      ip: c.get('clientIp'),
      reason: 'drive_permanent_delete',
    });
    return c.json({ ok: true, ...result });
  }

  await db
    .update(files)
    .set({ isDeleted: 1, deletedAt: Date.now() })
    .where(eq(files.id, fileId));

  return c.json({ ok: true });
});

driveRoutes.post('/drive/files/:id/restore', async (c) => {
  const user = c.get('user')!;
  const fileId = c.req.param('id');
  const db = drizzle(c.env.DB);
  await db
    .update(files)
    .set({ isDeleted: 0, deletedAt: null })
    .where(and(eq(files.id, fileId), eq(files.userId, user.id)));
  return c.json({ ok: true });
});

driveRoutes.post('/drive/trash/empty', async (c) => {
  const user = c.get('user')!;
  const db = drizzle(c.env.DB);
  const trashFiles = await db
    .select({ id: files.id })
    .from(files)
    .where(and(eq(files.userId, user.id), eq(files.scope, 'drive'), eq(files.isDeleted, 1)))
    .all();

  const result = await permanentlyDeleteFiles(
    c.env,
    trashFiles.map((f) => f.id),
    { actorId: user.id, ip: c.get('clientIp'), reason: 'drive_empty_trash' }
  );

  await db
    .delete(folders)
    .where(and(eq(folders.userId, user.id), eq(folders.isDeleted, 1)));

  return c.json({ ok: true, ...result });
});
