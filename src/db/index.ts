import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool, type PoolConfig } from 'pg';
import * as schema from './schema.ts';

declare global {
  var _postgresPool: Pool | undefined;
}

export function isCloudSqlEnv(): boolean {
  return Boolean(process.env['SQL_HOST']);
}

export const createPool = (): Pool => {
  if (!global._postgresPool) {
    let config: PoolConfig;

    const connectionUrl =
      process.env['DATABASE_URL']?.trim() || process.env['DATABASE_PRIVATE_URL']?.trim();

    if (process.env['SQL_HOST']) {
      config = {
        host: process.env['SQL_HOST'],
        user: process.env['SQL_USER'],
        password: process.env['SQL_PASSWORD'],
        database: process.env['SQL_DB_NAME'],
        max: 10,
        connectionTimeoutMillis: 15000,
      };
    } else if (connectionUrl) {
      const lowerUrl = connectionUrl.toLowerCase();
      const disableSsl =
        process.env['PGSSLMODE'] === 'disable' ||
        lowerUrl.includes('sslmode=disable') ||
        lowerUrl.includes('.railway.internal') ||
        lowerUrl.includes('@localhost') ||
        lowerUrl.includes('@127.0.0.1');

      const forceSsl =
        process.env['PGSSLMODE'] === 'require' ||
        lowerUrl.includes('sslmode=require') ||
        lowerUrl.includes('.proxy.rlwy.net') ||
        lowerUrl.includes('.railway.app');

      const useSsl = !disableSsl && (forceSsl || process.env['NODE_ENV'] === 'production');

      config = {
        connectionString: connectionUrl,
        ssl: useSsl ? { rejectUnauthorized: false } : false,
        max: 10,
        connectionTimeoutMillis: 15000,
      };
    } else {
      config = {
        host: 'localhost',
        user: 'postgres',
        database: 'copaques_caja',
        max: 10,
        connectionTimeoutMillis: 15000,
      };
    }

    global._postgresPool = new Pool(config);

    global._postgresPool.on('error', (err) => {
      console.error('Error inesperado en el pool de PostgreSQL:', err);
    });
  }
  return global._postgresPool;
};

export const pool = createPool();
export const db = drizzle(pool, { schema });
