import { sqliteTable, text, integer, index, uniqueIndex } from 'drizzle-orm/sqlite-core';

export const users = sqliteTable('users', {
  id: text('id').primaryKey(),
  email: text('email').notNull().unique(),
  nickname: text('nickname').notNull(),
  passwordHash: text('password_hash'),
  role: text('role', { enum: ['user', 'admin'] }).notNull().default('user'),
  quotaBytes: integer('quota_bytes').notNull().default(10 * 1024 * 1024 * 1024), // 10GB
  usedBytes: integer('used_bytes').notNull().default(0),
  status: text('status', { enum: ['active', 'banned'] }).notNull().default('active'),
  createdAt: integer('created_at').notNull(),
});

export const blobs = sqliteTable(
  'blobs',
  {
    id: text('id').primaryKey(),
    sha256: text('sha256'),
    r2Key: text('r2_key').notNull().unique(),
    thumbR2Key: text('thumb_r2_key'),
    sizeBytes: integer('size_bytes').notNull(),
    mimeType: text('mime_type').notNull(),
    refCount: integer('ref_count').notNull().default(1),
    status: text('status', { enum: ['active', 'pending_delete'] }).notNull().default('active'),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    index('idx_blobs_sha256').on(table.sha256),
    index('idx_blobs_status').on(table.status),
  ]
);

export const folders = sqliteTable(
  'folders',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    parentId: text('parent_id'),
    name: text('name').notNull(),
    isDeleted: integer('is_deleted').notNull().default(0),
    deletedAt: integer('deleted_at'),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [index('idx_folders_user_parent').on(table.userId, table.parentId)]
);

export const files = sqliteTable(
  'files',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').references(() => users.id, { onDelete: 'set null' }),
    folderId: text('folder_id').references(() => folders.id, { onDelete: 'set null' }),
    blobId: text('blob_id').notNull().references(() => blobs.id),
    name: text('name').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    mimeType: text('mime_type').notNull(),
    scope: text('scope', { enum: ['drive', 'temp_transfer'] }).notNull().default('temp_transfer'),
    isDeleted: integer('is_deleted').notNull().default(0),
    deletedAt: integer('deleted_at'),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    index('idx_files_user_scope').on(table.userId, table.scope, table.isDeleted),
    index('idx_files_blob').on(table.blobId),
  ]
);

export const transfers = sqliteTable(
  'transfers',
  {
    id: text('id').primaryKey(),
    code: text('code').notNull().unique(),
    userId: text('user_id').references(() => users.id, { onDelete: 'set null' }),
    title: text('title').notNull().default(''),
    passwordHash: text('password_hash'),
    maxDownloads: integer('max_downloads'),
    downloadCount: integer('download_count').notNull().default(0),
    totalSizeBytes: integer('total_size_bytes').notNull().default(0),
    status: text('status', { enum: ['active', 'expired', 'banned'] }).notNull().default('active'),
    creatorIp: text('creator_ip'),
    expiresAt: integer('expires_at'),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('idx_transfers_code').on(table.code),
    index('idx_transfers_status_expires').on(table.status, table.expiresAt),
  ]
);

export const transferItems = sqliteTable(
  'transfer_items',
  {
    id: text('id').primaryKey(),
    transferId: text('transfer_id').notNull().references(() => transfers.id, { onDelete: 'cascade' }),
    fileId: text('file_id').notNull().references(() => files.id, { onDelete: 'cascade' }),
    sortOrder: integer('sort_order').notNull().default(0),
  },
  (table) => [
    index('idx_transfer_items_transfer').on(table.transferId),
    index('idx_transfer_items_file').on(table.fileId),
  ]
);

export const uploadSessions = sqliteTable(
  'upload_sessions',
  {
    id: text('id').primaryKey(),
    userId: text('user_id'),
    r2Key: text('r2_key').notNull(),
    r2UploadId: text('r2_upload_id'),
    fileName: text('file_name').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    mimeType: text('mime_type').notNull(),
    sha256: text('sha256'),
    scope: text('scope', { enum: ['drive', 'temp_transfer'] }).notNull().default('temp_transfer'),
    folderId: text('folder_id'),
    mode: text('mode', { enum: ['single', 'multipart'] }).notNull().default('single'),
    transport: text('transport', { enum: ['presigned', 'proxy'] }).notNull().default('proxy'),
    partSize: integer('part_size').notNull().default(10 * 1024 * 1024),
    status: text('status', { enum: ['pending', 'completed', 'aborted'] }).notNull().default('pending'),
    creatorIp: text('creator_ip'),
    expiresAt: integer('expires_at').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [index('idx_upload_sessions_status_expires').on(table.status, table.expiresAt)]
);

export const systemSettings = sqliteTable('system_settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

export const auditLogs = sqliteTable(
  'audit_logs',
  {
    id: text('id').primaryKey(),
    actorId: text('actor_id'),
    action: text('action').notNull(),
    targetType: text('target_type').notNull(),
    targetId: text('target_id'),
    detail: text('detail'),
    ip: text('ip'),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [index('idx_audit_logs_created').on(table.createdAt)]
);
