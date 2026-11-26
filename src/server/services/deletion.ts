import { drizzle } from 'drizzle-orm/d1';
import { and, eq, inArray, lt, lte, sql } from 'drizzle-orm';
import {
  auditLogs,
  blobs,
  files,
  folders,
  transferItems,
  transfers,
  uploadSessions,
  users,
} from '../db/schema';
import type { AppBindings } from '../types';
import { deleteR2KeysSafely } from './r2';
import { getAppSettings } from './settings';
import { randomId } from '../lib/crypto';

export interface DeletionResult {
  deletedFiles: number;
  deletedBlobs: number;
  reclaimedBytes: number;
  pendingRetryBlobs: number;
}

export async function writeAuditLog(
  env: AppBindings,
  params: {
    actorId?: string | null;
    action: string;
    targetType: string;
    targetId?: string | null;
    detail?: Record<string, unknown>;
    ip?: string | null;
  }
): Promise<void> {
  const db = drizzle(env.DB);
  await db.insert(auditLogs).values({
    id: randomId(),
    actorId: params.actorId ?? null,
    action: params.action,
    targetType: params.targetType,
    targetId: params.targetId ?? null,
    detail: params.detail ? JSON.stringify(params.detail) : null,
    ip: params.ip ?? null,
    createdAt: Date.now(),
  });
}

/**
 * Permanently deletes logical file records, updates user quota, decrements blob refCount,
 * and physically removes unreferenced objects from Cloudflare R2.
 * If forceDestroyBlobs=true (Admin "nuclear delete"), also removes every other reference to those blobs.
 */
export async function permanentlyDeleteFiles(
  env: AppBindings,
  fileIds: string[],
  options?: {
    forceDestroyBlobs?: boolean;
    actorId?: string | null;
    ip?: string | null;
    reason?: string;
  }
): Promise<DeletionResult> {
  if (fileIds.length === 0) {
    return { deletedFiles: 0, deletedBlobs: 0, reclaimedBytes: 0, pendingRetryBlobs: 0 };
  }

  const db = drizzle(env.DB);
  let targetFiles = await db.select().from(files).where(inArray(files.id, fileIds)).all();
  if (targetFiles.length === 0) {
    return { deletedFiles: 0, deletedBlobs: 0, reclaimedBytes: 0, pendingRetryBlobs: 0 };
  }

  // If Admin chooses forceDestroyBlobs, expand to all logical files referencing those blobs
  if (options?.forceDestroyBlobs) {
    const blobIds = Array.from(new Set(targetFiles.map((f) => f.blobId)));
    targetFiles = await db.select().from(files).where(inArray(files.blobId, blobIds)).all();
  }

  const allFileIds = targetFiles.map((f) => f.id);

  // Track quota refunds per user (only for 'drive' scope files)
  const quotaRefundByUser = new Map<string, number>();
  // Track refCount decrements per blob
  const blobDecrementMap = new Map<string, number>();

  for (const f of targetFiles) {
    if (f.scope === 'drive' && f.userId) {
      quotaRefundByUser.set(f.userId, (quotaRefundByUser.get(f.userId) ?? 0) + f.sizeBytes);
    }
    blobDecrementMap.set(f.blobId, (blobDecrementMap.get(f.blobId) ?? 0) + 1);
  }

  // Delete transfer_items and files rows
  await db.delete(transferItems).where(inArray(transferItems.fileId, allFileIds));
  await db.delete(files).where(inArray(files.id, allFileIds));

  // Refund user quotas safely (never below 0)
  for (const [userId, refundBytes] of quotaRefundByUser.entries()) {
    await db
      .update(users)
      .set({
        usedBytes: sql`MAX(0, ${users.usedBytes} - ${refundBytes})`,
      })
      .where(eq(users.id, userId));
  }

  // Decrement blob refCounts and physically delete unreferenced R2 objects
  let deletedBlobs = 0;
  let reclaimedBytes = 0;
  let pendingRetryBlobs = 0;

  for (const [blobId, dec] of blobDecrementMap.entries()) {
    const blob = await db.select().from(blobs).where(eq(blobs.id, blobId)).get();
    if (!blob) continue;

    const nextRef = options?.forceDestroyBlobs ? 0 : Math.max(0, blob.refCount - dec);
    if (nextRef > 0) {
      await db.update(blobs).set({ refCount: nextRef }).where(eq(blobs.id, blobId));
      continue;
    }

    // refCount reached 0 -> physically delete from R2
    const keysToDelete = [blob.r2Key, ...(blob.thumbR2Key ? [blob.thumbR2Key] : [])];
    const ok = await deleteR2KeysSafely(env, keysToDelete);
    if (ok) {
      await db.delete(blobs).where(eq(blobs.id, blobId));
      deletedBlobs += 1;
      reclaimedBytes += blob.sizeBytes;
    } else {
      await db
        .update(blobs)
        .set({ refCount: 0, status: 'pending_delete' })
        .where(eq(blobs.id, blobId));
      pendingRetryBlobs += 1;
    }
  }

  await writeAuditLog(env, {
    actorId: options?.actorId ?? null,
    action: options?.forceDestroyBlobs ? 'admin_force_destroy_files' : 'delete_files',
    targetType: 'file',
    targetId: allFileIds[0],
    detail: {
      reason: options?.reason ?? 'manual',
      deletedFiles: allFileIds.length,
      deletedBlobs,
      reclaimedBytes,
      pendingRetryBlobs,
    },
    ip: options?.ip ?? null,
  });

  return {
    deletedFiles: allFileIds.length,
    deletedBlobs,
    reclaimedBytes,
    pendingRetryBlobs,
  };
}

export interface CleanupSummary {
  expiredTransfers: number;
  deletedFiles: number;
  deletedBlobs: number;
  reclaimedBytes: number;
  retriedPendingBlobs: number;
  abortedSessions: number;
}

/**
 * Scheduled cleanup (runs hourly via Cron Trigger and on-demand via Admin dashboard).
 */
export async function runScheduledCleanup(env: AppBindings, actorId?: string | null): Promise<CleanupSummary> {
  const db = drizzle(env.DB);
  const now = Date.now();
  const settings = await getAppSettings(env);

  // 1. Mark expired active transfers and delete their temp_transfer files
  const expiredTransfers = await db
    .select()
    .from(transfers)
    .where(and(eq(transfers.status, 'active'), lt(transfers.expiresAt, now)))
    .all();

  const tempFileIdsToDelete: string[] = [];
  for (const t of expiredTransfers) {
    await db.update(transfers).set({ status: 'expired' }).where(eq(transfers.id, t.id));
    const items = await db
      .select({ fileId: transferItems.fileId })
      .from(transferItems)
      .where(eq(transferItems.transferId, t.id))
      .all();

    if (items.length > 0) {
      const fIds = items.map((i) => i.fileId);
      const linkedFiles = await db
        .select({ id: files.id, scope: files.scope })
        .from(files)
        .where(inArray(files.id, fIds))
        .all();
      for (const lf of linkedFiles) {
        if (lf.scope === 'temp_transfer') {
          tempFileIdsToDelete.push(lf.id);
        }
      }
    }
  }

  // 2. Find drive files in trash past retention period
  const trashCutoff = now - settings.trashRetentionDays * 24 * 60 * 60 * 1000;
  const expiredTrashFiles = await db
    .select({ id: files.id })
    .from(files)
    .where(and(eq(files.isDeleted, 1), lte(files.deletedAt, trashCutoff)))
    .all();

  // Delete expired trash folders too
  await db
    .delete(folders)
    .where(and(eq(folders.isDeleted, 1), lte(folders.deletedAt, trashCutoff)));

  const allFileIds = Array.from(
    new Set([...tempFileIdsToDelete, ...expiredTrashFiles.map((f) => f.id)])
  );

  const deletion = await permanentlyDeleteFiles(env, allFileIds, {
    actorId: actorId ?? 'system:cron',
    reason: 'scheduled_cleanup',
  });

  // 3. Retry pending_delete blobs
  const pendingBlobs = await db
    .select()
    .from(blobs)
    .where(eq(blobs.status, 'pending_delete'))
    .all();

  let retriedPendingBlobs = 0;
  let extraReclaimed = 0;
  for (const b of pendingBlobs) {
    const keys = [b.r2Key, ...(b.thumbR2Key ? [b.thumbR2Key] : [])];
    const ok = await deleteR2KeysSafely(env, keys);
    if (ok) {
      await db.delete(blobs).where(eq(blobs.id, b.id));
      retriedPendingBlobs += 1;
      extraReclaimed += b.sizeBytes;
    }
  }

  // 4. Abort stale upload sessions
  const staleSessions = await db
    .select()
    .from(uploadSessions)
    .where(and(eq(uploadSessions.status, 'pending'), lt(uploadSessions.expiresAt, now)))
    .all();

  let abortedSessions = 0;
  for (const s of staleSessions) {
    if (s.mode === 'multipart' && s.r2UploadId) {
      try {
        const mp = env.BUCKET.resumeMultipartUpload(s.r2Key, s.r2UploadId);
        await mp.abort();
      } catch {
        // Already aborted or cleaned by lifecycle rule
      }
    } else {
      await deleteR2KeysSafely(env, [s.r2Key]);
    }
    await db
      .update(uploadSessions)
      .set({ status: 'aborted' })
      .where(eq(uploadSessions.id, s.id));
    abortedSessions += 1;
  }

  const summary: CleanupSummary = {
    expiredTransfers: expiredTransfers.length,
    deletedFiles: deletion.deletedFiles,
    deletedBlobs: deletion.deletedBlobs + retriedPendingBlobs,
    reclaimedBytes: deletion.reclaimedBytes + extraReclaimed,
    retriedPendingBlobs,
    abortedSessions,
  };

  if (
    summary.expiredTransfers > 0 ||
    summary.deletedBlobs > 0 ||
    summary.abortedSessions > 0
  ) {
    await writeAuditLog(env, {
      actorId: actorId ?? 'system:cron',
      action: 'cleanup_run',
      targetType: 'system',
      detail: summary as unknown as Record<string, unknown>,
    });
  }

  return summary;
}

export interface OrphanScanResult {
  totalR2Objects: number;
  orphanCount: number;
  orphanBytes: number;
  deletedCount: number;
  orphans: { key: string; size: number; uploaded: string }[];
}

/**
 * Scans R2 bucket objects against D1 blobs & pending upload_sessions to find and optionally purge orphans.
 */
export async function scanAndReconcileOrphans(
  env: AppBindings,
  deleteOrphans: boolean,
  actorId?: string | null,
  ip?: string | null
): Promise<OrphanScanResult> {
  const db = drizzle(env.DB);
  const allBlobs = await db
    .select({ r2Key: blobs.r2Key, thumbR2Key: blobs.thumbR2Key })
    .from(blobs)
    .all();
  const activeSessions = await db
    .select({ r2Key: uploadSessions.r2Key })
    .from(uploadSessions)
    .where(eq(uploadSessions.status, 'pending'))
    .all();

  const knownKeys = new Set<string>();
  for (const b of allBlobs) {
    knownKeys.add(b.r2Key);
    if (b.thumbR2Key) knownKeys.add(b.thumbR2Key);
  }
  for (const s of activeSessions) {
    knownKeys.add(s.r2Key);
  }

  const orphans: { key: string; size: number; uploaded: string }[] = [];
  let totalR2Objects = 0;
  let orphanBytes = 0;
  let cursor: string | undefined;

  do {
    const listed = await env.BUCKET.list({ cursor, limit: 500 });
    for (const obj of listed.objects) {
      totalR2Objects += 1;
      if (!knownKeys.has(obj.key)) {
        orphans.push({
          key: obj.key,
          size: obj.size,
          uploaded: obj.uploaded.toISOString(),
        });
        orphanBytes += obj.size;
      }
    }
    cursor = listed.truncated ? listed.cursor : undefined;
  } while (cursor);

  let deletedCount = 0;
  if (deleteOrphans && orphans.length > 0) {
    for (let i = 0; i < orphans.length; i += 100) {
      const batch = orphans.slice(i, i + 100).map((o) => o.key);
      const ok = await deleteR2KeysSafely(env, batch);
      if (ok) deletedCount += batch.length;
    }
    await writeAuditLog(env, {
      actorId: actorId ?? null,
      action: 'admin_reconcile_orphans',
      targetType: 'storage',
      detail: { totalR2Objects, orphanCount: orphans.length, deletedCount, orphanBytes },
      ip: ip ?? null,
    });
  }

  return {
    totalR2Objects,
    orphanCount: orphans.length,
    orphanBytes,
    deletedCount,
    orphans: orphans.slice(0, 100),
  };
}
