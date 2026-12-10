import { sqliteTable, text, integer, index, primaryKey } from 'drizzle-orm/sqlite-core';

// Separate from the existing Supabase grade database. Only the Worker can access these records.
export const downloads = sqliteTable('downloads', {
  id: text('id').primaryKey(),
  objectKey: text('object_key').notNull().unique(),
  filename: text('filename').notNull(),
  contentType: text('content_type').notNull(),
  size: integer('size').notNull(),
  sha256: text('sha256').notNull(),
  adminId: text('admin_id').notNull(),
  state: text('state').notNull(),
  createdAt: integer('created_at').notNull(),
  uploadedAt: integer('uploaded_at'),
  expiresAt: integer('expires_at'),
  removalReason: text('removal_reason'),
  multipartId: text('multipart_id'),
  touchedAt: integer('touched_at'),
  uploadLease: text('upload_lease'),
  leaseUntil: integer('lease_until'),
  partSize: integer('part_size'),
}, (t) => [index('downloads_expiry').on(t.state, t.expiresAt)]);

export const downloadParts = sqliteTable('download_parts', {
  fileId: text('file_id').notNull(),
  partNumber: integer('part_number').notNull(),
  etag: text('etag').notNull(),
  size: integer('size').notNull(),
}, (t) => [primaryKey({ columns: [t.fileId, t.partNumber] })]);

export const downloadMaintenance = sqliteTable('download_maintenance', {
  key: text('key').primaryKey(),
  value: text('value'),
});

// Short-lived receipts let administrators see removal outcomes without retaining object identifiers.
export const downloadEvents = sqliteTable('download_events', {
  id: text('id').primaryKey(), filename: text('filename').notNull(),
  reason: text('reason').notNull(), removedAt: integer('removed_at').notNull(),
});
export const downloadLimits = sqliteTable('download_limits', {
  key: text('key').primaryKey(), count: integer('count').notNull(), expiresAt: integer('expires_at').notNull(),
});
