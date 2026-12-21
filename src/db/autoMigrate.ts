import { isCloudSqlEnv, pool } from './index.ts';

/**
 * Idempotent DDL migration used automatically on startup when deployed to Railway
 * (DATABASE_URL mode). On AI Studio Cloud SQL, schema is managed via drizzle-kit push
 * (cloudsql.UpdateSchema) without eager startup probes.
 */
export async function runRailwayAutoMigrations(): Promise<void> {
  if (isCloudSqlEnv()) {
    return;
  }
  if (!process.env['DATABASE_URL'] && !process.env['DATABASE_PRIVATE_URL']) {
    return;
  }

  const ddlStatements = [
    `CREATE TABLE IF NOT EXISTS branches (
      id SERIAL PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      erp_warehouse_name TEXT NOT NULL,
      initial_pending_balance BIGINT NOT NULL DEFAULT 0,
      column_mapping_json JSONB,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      deleted_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );`,
    `CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      username TEXT NOT NULL UNIQUE,
      full_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL,
      branch_id INTEGER REFERENCES branches(id),
      firebase_uid TEXT UNIQUE,
      is_hidden BOOLEAN NOT NULL DEFAULT FALSE,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      deleted_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );`,
    `CREATE TABLE IF NOT EXISTS sessions (
      id SERIAL PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TIMESTAMPTZ NOT NULL,
      ip_address TEXT,
      user_agent TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );`,
    `CREATE INDEX IF NOT EXISTS sessions_user_id_idx ON sessions(user_id);`,
    `CREATE TABLE IF NOT EXISTS payment_method_catalog (
      id SERIAL PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      label TEXT NOT NULL,
      category TEXT NOT NULL,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );`,
    `CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );`,
    `CREATE TABLE IF NOT EXISTS daily_closures (
      id SERIAL PRIMARY KEY,
      branch_id INTEGER NOT NULL REFERENCES branches(id),
      closure_date TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open',
      review_status TEXT NOT NULL DEFAULT 'pending_review',
      responsible_person TEXT NOT NULL DEFAULT '',
      cash_sales BIGINT NOT NULL DEFAULT 0,
      card_sales BIGINT NOT NULL DEFAULT 0,
      total_sales BIGINT NOT NULL DEFAULT 0,
      cash_receipts_total BIGINT NOT NULL DEFAULT 0,
      card_receipts_total BIGINT NOT NULL DEFAULT 0,
      cash_credit_notes_total BIGINT NOT NULL DEFAULT 0,
      previous_pending_balance BIGINT NOT NULL DEFAULT 0,
      cash_to_consign BIGINT NOT NULL DEFAULT 0,
      consigned_total BIGINT NOT NULL DEFAULT 0,
      difference BIGINT NOT NULL DEFAULT 0,
      difference_status TEXT NOT NULL DEFAULT 'balanced',
      closed_at TIMESTAMPTZ,
      closed_by_id INTEGER REFERENCES users(id),
      reviewed_at TIMESTAMPTZ,
      reviewed_by_id INTEGER REFERENCES users(id),
      reopened_at TIMESTAMPTZ,
      reopened_by_id INTEGER REFERENCES users(id),
      deleted_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );`,
    `CREATE UNIQUE INDEX IF NOT EXISTS daily_closures_branch_date_uidx ON daily_closures(branch_id, closure_date);`,
    `CREATE INDEX IF NOT EXISTS daily_closures_date_idx ON daily_closures(closure_date);`,
    `CREATE TABLE IF NOT EXISTS erp_import_files (
      id SERIAL PRIMARY KEY,
      closure_id INTEGER NOT NULL REFERENCES daily_closures(id) ON DELETE CASCADE,
      branch_id INTEGER NOT NULL REFERENCES branches(id),
      uploaded_by_id INTEGER NOT NULL REFERENCES users(id),
      original_filename TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      file_size_bytes INTEGER NOT NULL,
      file_content_base64 TEXT NOT NULL,
      total_rows INTEGER NOT NULL DEFAULT 0,
      imported_count INTEGER NOT NULL DEFAULT 0,
      ignored_condition_count INTEGER NOT NULL DEFAULT 0,
      ignored_date_count INTEGER NOT NULL DEFAULT 0,
      missing_from_previous_count INTEGER NOT NULL DEFAULT 0,
      unrecognized_payment_codes_json JSONB NOT NULL DEFAULT '[]'::jsonb,
      warehouse_mismatch_confirmed BOOLEAN NOT NULL DEFAULT FALSE,
      uploaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );`,
    `CREATE INDEX IF NOT EXISTS erp_import_files_closure_idx ON erp_import_files(closure_id);`,
    `CREATE TABLE IF NOT EXISTS imported_invoices (
      id SERIAL PRIMARY KEY,
      closure_id INTEGER NOT NULL REFERENCES daily_closures(id) ON DELETE CASCADE,
      branch_id INTEGER NOT NULL REFERENCES branches(id),
      voucher_type TEXT NOT NULL DEFAULT '',
      invoice_number TEXT NOT NULL,
      invoice_date TEXT,
      warehouse TEXT,
      customer TEXT,
      seller TEXT,
      creator_user TEXT,
      payment_condition TEXT NOT NULL,
      payment_methods_raw TEXT NOT NULL,
      parsed_methods_json JSONB NOT NULL DEFAULT '[]'::jsonb,
      comment TEXT,
      document_amount BIGINT NOT NULL,
      is_mixed BOOLEAN NOT NULL DEFAULT FALSE,
      mixed_resolved BOOLEAN NOT NULL DEFAULT TRUE,
      cash_amount BIGINT NOT NULL DEFAULT 0,
      card_amount BIGINT NOT NULL DEFAULT 0,
      non_cash_amount BIGINT NOT NULL DEFAULT 0,
      mixed_allocations_json JSONB,
      missing_in_last_import BOOLEAN NOT NULL DEFAULT FALSE,
      last_import_id INTEGER REFERENCES erp_import_files(id),
      deleted_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );`,
    `CREATE UNIQUE INDEX IF NOT EXISTS imported_invoices_dedup_uidx ON imported_invoices(branch_id, voucher_type, invoice_number);`,
    `CREATE INDEX IF NOT EXISTS imported_invoices_closure_idx ON imported_invoices(closure_id);`,
    `CREATE TABLE IF NOT EXISTS cash_receipts (
      id SERIAL PRIMARY KEY,
      closure_id INTEGER NOT NULL REFERENCES daily_closures(id) ON DELETE CASCADE,
      branch_id INTEGER NOT NULL REFERENCES branches(id),
      receipt_type TEXT NOT NULL,
      receipt_number TEXT NOT NULL,
      amount BIGINT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      created_by_id INTEGER NOT NULL REFERENCES users(id),
      deleted_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );`,
    `CREATE INDEX IF NOT EXISTS cash_receipts_closure_idx ON cash_receipts(closure_id);`,
    `CREATE TABLE IF NOT EXISTS credit_notes (
      id SERIAL PRIMARY KEY,
      closure_id INTEGER NOT NULL REFERENCES daily_closures(id) ON DELETE CASCADE,
      branch_id INTEGER NOT NULL REFERENCES branches(id),
      note_number TEXT NOT NULL,
      amount BIGINT NOT NULL,
      concept TEXT NOT NULL,
      created_by_id INTEGER NOT NULL REFERENCES users(id),
      deleted_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );`,
    `CREATE INDEX IF NOT EXISTS credit_notes_closure_idx ON credit_notes(closure_id);`,
    `CREATE TABLE IF NOT EXISTS consignments (
      id SERIAL PRIMARY KEY,
      closure_id INTEGER NOT NULL REFERENCES daily_closures(id) ON DELETE CASCADE,
      branch_id INTEGER NOT NULL REFERENCES branches(id),
      consignment_date TEXT NOT NULL,
      destination TEXT NOT NULL DEFAULT 'Celta',
      amount BIGINT NOT NULL,
      reference TEXT NOT NULL DEFAULT '',
      created_by_id INTEGER NOT NULL REFERENCES users(id),
      deleted_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );`,
    `CREATE INDEX IF NOT EXISTS consignments_closure_idx ON consignments(closure_id);`,
    `CREATE TABLE IF NOT EXISTS closure_comments (
      id SERIAL PRIMARY KEY,
      closure_id INTEGER NOT NULL REFERENCES daily_closures(id) ON DELETE CASCADE,
      author_id INTEGER NOT NULL REFERENCES users(id),
      author_display_name TEXT NOT NULL,
      author_role TEXT NOT NULL,
      comment_type TEXT NOT NULL DEFAULT 'general',
      body TEXT NOT NULL,
      deleted_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );`,
    `CREATE INDEX IF NOT EXISTS closure_comments_closure_idx ON closure_comments(closure_id);`,
    `CREATE TABLE IF NOT EXISTS audit_logs (
      id SERIAL PRIMARY KEY,
      actor_user_id INTEGER REFERENCES users(id),
      actor_username TEXT NOT NULL,
      actor_role TEXT NOT NULL,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT,
      branch_id INTEGER REFERENCES branches(id),
      details_json JSONB,
      ip_address TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );`,
    `CREATE INDEX IF NOT EXISTS audit_logs_created_idx ON audit_logs(created_at);`,
  ];

  for (const statement of ddlStatements) {
    await pool.query(statement);
  }
}
