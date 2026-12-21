import { defineConfig } from 'drizzle-kit';
import * as dotenv from 'dotenv';

dotenv.config();

const sqlHost = process.env['SQL_HOST'];
const sqlDbName = process.env['SQL_DB_NAME'];
const adminUser = process.env['SQL_ADMIN_USER'];
const adminPassword = process.env['SQL_ADMIN_PASSWORD'];
const databaseUrl = process.env['DATABASE_URL'];

const dbCredentials = sqlHost
  ? {
      host: sqlHost,
      user: adminUser ?? '',
      password: adminPassword ?? '',
      database: sqlDbName ?? '',
      ssl: false as const,
    }
  : {
      url: databaseUrl ?? '',
    };

export default defineConfig({
  schema: './src/db/schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
  schemaFilter: ['public'],
  dbCredentials,
  verbose: true,
});
