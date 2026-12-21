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

    if (process.env['SQL_HOST']) {
      config = {
        host: process.env['SQL_HOST'],
        user: process.env['SQL_USER'],
        password: process.env['SQL_PASSWORD'],
        database: process.env['SQL_DB_NAME'],
        max: 10,
        connectionTimeoutMillis: 15000,
      };
    } else if (process.env['DATABASE_URL']) {
      const useSsl =
        process.env['PGSSLMODE'] !== 'disable' &&
        (process.env['NODE_ENV'] === 'production' ||
          process.env['DATABASE_URL'].includes('railway.app') ||
          process.env['DATABASE_URL'].includes('sslmode=require'));

      config = {
        connectionString: process.env['DATABASE_URL'],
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
