import { relations } from 'drizzle-orm';
import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

export interface BranchColumnMapping {
  numero?: string;
  valor_documento?: string;
  condicion_pago?: string;
  formas_pago?: string;
  bodega?: string;
  comprobante?: string;
  fecha?: string;
  cliente?: string;
  vendedor?: string;
  usuario_creador?: string;
  comentario?: string;
}

export interface ParsedPaymentMethod {
  code: string;
  rawLabel: string;
  category: 'cash' | 'card' | 'non_cash';
  unrecognized?: boolean;
}

export interface MixedAllocationEntry {
  code: string;
  label: string;
  category: 'cash' | 'card' | 'non_cash';
  amount: number;
}

export const branches = pgTable('branches', {
  id: serial('id').primaryKey(),
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
  erpWarehouseName: text('erp_warehouse_name').notNull(),
  initialPendingBalance: bigint('initial_pending_balance', { mode: 'number' }).notNull().default(0),
  columnMappingJson: jsonb('column_mapping_json').$type<BranchColumnMapping | null>(),
  isActive: boolean('is_active').notNull().default(true),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  username: text('username').notNull().unique(),
  fullName: text('full_name').notNull(),
  passwordHash: text('password_hash').notNull(),
  role: text('role').notNull(), // 'cashier' | 'reviewer' | 'developer'
  branchId: integer('branch_id').references(() => branches.id),
  firebaseUid: text('firebase_uid').unique(),
  isHidden: boolean('is_hidden').notNull().default(false),
  isActive: boolean('is_active').notNull().default(true),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const sessions = pgTable(
  'sessions',
  {
    id: serial('id').primaryKey(),
    tokenHash: text('token_hash').notNull().unique(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('sessions_user_id_idx').on(table.userId)],
);

export const paymentMethodCatalog = pgTable('payment_method_catalog', {
  id: serial('id').primaryKey(),
  code: text('code').notNull().unique(),
  label: text('label').notNull(),
  category: text('category').notNull(), // 'cash' | 'card' | 'non_cash'
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const appSettings = pgTable('app_settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const dailyClosures = pgTable(
  'daily_closures',
  {
    id: serial('id').primaryKey(),
    branchId: integer('branch_id')
      .notNull()
      .references(() => branches.id),
    closureDate: text('closure_date').notNull(), // YYYY-MM-DD (America/Bogota)
    status: text('status').notNull().default('open'), // 'open' | 'closed'
    reviewStatus: text('review_status').notNull().default('pending_review'), // 'pending_review' | 'approved' | 'returned'
    responsiblePerson: text('responsible_person').notNull().default(''),
    cashSales: bigint('cash_sales', { mode: 'number' }).notNull().default(0),
    cardSales: bigint('card_sales', { mode: 'number' }).notNull().default(0),
    totalSales: bigint('total_sales', { mode: 'number' }).notNull().default(0),
    cashReceiptsTotal: bigint('cash_receipts_total', { mode: 'number' }).notNull().default(0),
    cardReceiptsTotal: bigint('card_receipts_total', { mode: 'number' }).notNull().default(0),
    cashCreditNotesTotal: bigint('cash_credit_notes_total', { mode: 'number' }).notNull().default(0),
    previousPendingBalance: bigint('previous_pending_balance', { mode: 'number' }).notNull().default(0),
    cashToConsign: bigint('cash_to_consign', { mode: 'number' }).notNull().default(0),
    consignedTotal: bigint('consigned_total', { mode: 'number' }).notNull().default(0),
    difference: bigint('difference', { mode: 'number' }).notNull().default(0),
    differenceStatus: text('difference_status').notNull().default('balanced'), // 'balanced' | 'pending' | 'surplus'
    closedAt: timestamp('closed_at', { withTimezone: true }),
    closedById: integer('closed_by_id').references(() => users.id),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    reviewedById: integer('reviewed_by_id').references(() => users.id),
    reopenedAt: timestamp('reopened_at', { withTimezone: true }),
    reopenedById: integer('reopened_by_id').references(() => users.id),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('daily_closures_branch_date_uidx').on(table.branchId, table.closureDate),
    index('daily_closures_date_idx').on(table.closureDate),
  ],
);

export const erpImportFiles = pgTable(
  'erp_import_files',
  {
    id: serial('id').primaryKey(),
    closureId: integer('closure_id')
      .notNull()
      .references(() => dailyClosures.id, { onDelete: 'cascade' }),
    branchId: integer('branch_id')
      .notNull()
      .references(() => branches.id),
    uploadedById: integer('uploaded_by_id')
      .notNull()
      .references(() => users.id),
    originalFilename: text('original_filename').notNull(),
    mimeType: text('mime_type').notNull(),
    fileSizeBytes: integer('file_size_bytes').notNull(),
    fileContentBase64: text('file_content_base64').notNull(),
    totalRows: integer('total_rows').notNull().default(0),
    importedCount: integer('imported_count').notNull().default(0),
    ignoredConditionCount: integer('ignored_condition_count').notNull().default(0),
    ignoredDateCount: integer('ignored_date_count').notNull().default(0),
    missingFromPreviousCount: integer('missing_from_previous_count').notNull().default(0),
    unrecognizedPaymentCodesJson: jsonb('unrecognized_payment_codes_json')
      .$type<string[]>()
      .notNull()
      .default([]),
    warehouseMismatchConfirmed: boolean('warehouse_mismatch_confirmed').notNull().default(false),
    uploadedAt: timestamp('uploaded_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('erp_import_files_closure_idx').on(table.closureId)],
);

export const importedInvoices = pgTable(
  'imported_invoices',
  {
    id: serial('id').primaryKey(),
    closureId: integer('closure_id')
      .notNull()
      .references(() => dailyClosures.id, { onDelete: 'cascade' }),
    branchId: integer('branch_id')
      .notNull()
      .references(() => branches.id),
    voucherType: text('voucher_type').notNull().default(''),
    invoiceNumber: text('invoice_number').notNull(),
    invoiceDate: text('invoice_date'),
    warehouse: text('warehouse'),
    customer: text('customer'),
    seller: text('seller'),
    creatorUser: text('creator_user'),
    paymentCondition: text('payment_condition').notNull(),
    paymentMethodsRaw: text('payment_methods_raw').notNull(),
    parsedMethodsJson: jsonb('parsed_methods_json').$type<ParsedPaymentMethod[]>().notNull().default([]),
    comment: text('comment'),
    documentAmount: bigint('document_amount', { mode: 'number' }).notNull(),
    isMixed: boolean('is_mixed').notNull().default(false),
    mixedResolved: boolean('mixed_resolved').notNull().default(true),
    cashAmount: bigint('cash_amount', { mode: 'number' }).notNull().default(0),
    cardAmount: bigint('card_amount', { mode: 'number' }).notNull().default(0),
    nonCashAmount: bigint('non_cash_amount', { mode: 'number' }).notNull().default(0),
    mixedAllocationsJson: jsonb('mixed_allocations_json').$type<MixedAllocationEntry[] | null>(),
    missingInLastImport: boolean('missing_in_last_import').notNull().default(false),
    lastImportId: integer('last_import_id').references(() => erpImportFiles.id),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('imported_invoices_dedup_uidx').on(
      table.branchId,
      table.voucherType,
      table.invoiceNumber,
    ),
    index('imported_invoices_closure_idx').on(table.closureId),
  ],
);

export const cashReceipts = pgTable(
  'cash_receipts',
  {
    id: serial('id').primaryKey(),
    closureId: integer('closure_id')
      .notNull()
      .references(() => dailyClosures.id, { onDelete: 'cascade' }),
    branchId: integer('branch_id')
      .notNull()
      .references(() => branches.id),
    receiptType: text('receipt_type').notNull(), // 'cash' | 'card'
    receiptNumber: text('receipt_number').notNull(),
    amount: bigint('amount', { mode: 'number' }).notNull(),
    note: text('note').notNull().default(''),
    createdById: integer('created_by_id')
      .notNull()
      .references(() => users.id),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('cash_receipts_closure_idx').on(table.closureId)],
);

export const creditNotes = pgTable(
  'credit_notes',
  {
    id: serial('id').primaryKey(),
    closureId: integer('closure_id')
      .notNull()
      .references(() => dailyClosures.id, { onDelete: 'cascade' }),
    branchId: integer('branch_id')
      .notNull()
      .references(() => branches.id),
    noteNumber: text('note_number').notNull(),
    amount: bigint('amount', { mode: 'number' }).notNull(),
    concept: text('concept').notNull(),
    createdById: integer('created_by_id')
      .notNull()
      .references(() => users.id),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('credit_notes_closure_idx').on(table.closureId)],
);

export const consignments = pgTable(
  'consignments',
  {
    id: serial('id').primaryKey(),
    closureId: integer('closure_id')
      .notNull()
      .references(() => dailyClosures.id, { onDelete: 'cascade' }),
    branchId: integer('branch_id')
      .notNull()
      .references(() => branches.id),
    consignmentDate: text('consignment_date').notNull(), // YYYY-MM-DD
    destination: text('destination').notNull().default('Celta'),
    amount: bigint('amount', { mode: 'number' }).notNull(),
    reference: text('reference').notNull().default(''),
    createdById: integer('created_by_id')
      .notNull()
      .references(() => users.id),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('consignments_closure_idx').on(table.closureId)],
);

export const closureComments = pgTable(
  'closure_comments',
  {
    id: serial('id').primaryKey(),
    closureId: integer('closure_id')
      .notNull()
      .references(() => dailyClosures.id, { onDelete: 'cascade' }),
    authorId: integer('author_id')
      .notNull()
      .references(() => users.id),
    authorDisplayName: text('author_display_name').notNull(),
    authorRole: text('author_role').notNull(),
    commentType: text('comment_type').notNull().default('general'), // 'general' | 'return_reason' | 'review_note' | 'reopen_note'
    body: text('body').notNull(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('closure_comments_closure_idx').on(table.closureId)],
);

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: serial('id').primaryKey(),
    actorUserId: integer('actor_user_id').references(() => users.id),
    actorUsername: text('actor_username').notNull(),
    actorRole: text('actor_role').notNull(),
    action: text('action').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id'),
    branchId: integer('branch_id').references(() => branches.id),
    detailsJson: jsonb('details_json').$type<Record<string, unknown> | null>(),
    ipAddress: text('ip_address'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('audit_logs_created_idx').on(table.createdAt)],
);

export const branchesRelations = relations(branches, ({ many }) => ({
  users: many(users),
  closures: many(dailyClosures),
}));

export const dailyClosuresRelations = relations(dailyClosures, ({ one, many }) => ({
  branch: one(branches, {
    fields: [dailyClosures.branchId],
    references: [branches.id],
  }),
  invoices: many(importedInvoices),
  receipts: many(cashReceipts),
  creditNotes: many(creditNotes),
  consignments: many(consignments),
  comments: many(closureComments),
  imports: many(erpImportFiles),
}));
