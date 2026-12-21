import 'dotenv/config';
import cookieParser from 'cookie-parser';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { eq } from 'drizzle-orm';
import { db, pool } from './src/db/index.ts';
import { appSettings } from './src/db/schema.ts';
import { runRailwayAutoMigrations } from './src/db/autoMigrate.ts';
import { verifyCsrfHeader } from './src/server/auth.ts';
import { adminRouter } from './src/server/routes/adminRoutes.ts';
import { authRouter } from './src/server/routes/authRoutes.ts';
import { closureRouter } from './src/server/routes/closureRoutes.ts';
import { consolidatedRouter } from './src/server/routes/consolidatedRoutes.ts';

process.env['TZ'] = process.env['TZ'] || 'America/Bogota';

const app = express();
app.set('trust proxy', 1);

app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  next();
});

app.use(express.json({ limit: '4mb' }));
app.use(express.urlencoded({ extended: true, limit: '4mb' }));
app.use(cookieParser());

// Health check endpoint (Railway & Cloud Run)
app.get('/health', (_req, res) => {
  res.status(200).json({
    status: 'ok',
    service: 'copaques-cuadre-caja',
    timezone: process.env['TZ'] || 'America/Bogota',
  });
});

// Public logo endpoint (serves custom uploaded logo from DB or falls back to official Copaques logo)
const DEFAULT_LOGO_PUBLIC = 'public/assets/aistudio/image_f6a82f85.png';
const DEFAULT_LOGO_DIST = 'dist/assets/aistudio/image_f6a82f85.png';

app.get('/api/logo', async (_req, res) => {
  try {
    const rows = await db
      .select()
      .from(appSettings)
      .where(eq(appSettings.key, 'company_logo_base64'))
      .limit(1);

    if (rows.length > 0 && rows[0].value) {
      const mimeRows = await db
        .select()
        .from(appSettings)
        .where(eq(appSettings.key, 'company_logo_mime'))
        .limit(1);
      const mime = mimeRows[0]?.value || 'image/png';
      const buf = Buffer.from(rows[0].value, 'base64');
      res.setHeader('Content-Type', mime);
      res.setHeader('Cache-Control', 'no-cache');
      res.send(buf);
      return;
    }
  } catch {
    // Fall back to official Copaques PNG logo
  }

  const baseDir = process.cwd();
  const candidates = [
    path.resolve(baseDir, DEFAULT_LOGO_PUBLIC),
    path.resolve(baseDir, DEFAULT_LOGO_DIST),
  ];
  for (const candidate of candidates) {
    if (candidate.startsWith(baseDir + path.sep) && fs.existsSync(candidate)) {
      res.setHeader('Content-Type', 'image/png');
      res.sendFile(candidate);
      return;
    }
  }
  res.status(404).end();
});

// Apply CSRF protection to all state-changing API calls
app.use('/api', verifyCsrfHeader);

// API Routers
app.use('/api/auth', authRouter);
app.use('/api/closures', closureRouter);
app.use('/api/consolidated', consolidatedRouter);
app.use('/api/admin', adminRouter);

// API 404 handler
app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'Ruta de API no encontrada.' });
});

// Global Express error handler (handles malformed JSON, oversized payloads, and unexpected middleware errors)
app.use(
  (
    err: Error & { status?: number; type?: string },
    req: express.Request,
    res: express.Response,
    next: express.NextFunction,
  ) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    if (err?.type === 'entity.too.large' || err?.status === 413) {
      res.status(413).json({ error: 'La solicitud supera el tamaño máximo permitido.' });
      return;
    }
    if (err instanceof SyntaxError && err.status === 400) {
      res.status(400).json({ error: 'El cuerpo JSON de la solicitud es inválido.' });
      return;
    }
    console.error('Error no controlado en Express:', err);
    if (req.path.startsWith('/api')) {
      res.status(500).json({ error: 'Error interno del servidor.' });
      return;
    }
    res.status(500).send('Error interno del servidor.');
  },
);

async function startServer() {
  // Run automatic PostgreSQL migrations on startup when deployed via DATABASE_URL (Railway)
  try {
    await runRailwayAutoMigrations();
  } catch (err) {
    console.error('Error ejecutando migraciones automáticas:', err);
  }

  const isProd = process.env['NODE_ENV'] === 'production';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const port = Number(process.env['PORT'] || 3000);
  const server = app.listen(port, '0.0.0.0', () => {
    console.log(`Copaques Cuadre Diario de Caja activo en http://0.0.0.0:${port}`);
  });

  const gracefulShutdown = (signal: string) => {
    console.log(`Recibida señal ${signal}; cerrando servidor ordenadamente...`);
    server.close(() => {
      pool
        .end()
        .catch(() => {})
        .finally(() => process.exit(0));
    });
    setTimeout(() => process.exit(1), 10000).unref();
  };

  process.once('SIGTERM', () => gracefulShutdown('SIGTERM'));
  process.once('SIGINT', () => gracefulShutdown('SIGINT'));
}

startServer().catch((err) => {
  console.error('Error fatal iniciando el servidor:', err);
  process.exit(1);
});
