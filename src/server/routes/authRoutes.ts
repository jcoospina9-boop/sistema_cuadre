import { and, asc, eq, isNull } from 'drizzle-orm';
import { Router } from 'express';
import { db } from '../../db/index.ts';
import { appSettings, branches, users } from '../../db/schema.ts';
import { ensureSeeded, syncEnvDeveloperAccount } from '../../db/seed.ts';
import {
  checkLoginRateLimit,
  clearFailedLoginAttempts,
  clearSessionCookie,
  createUserSession,
  destroySession,
  getClientIp,
  hasAnyDeveloperAccount,
  hashPassword,
  isValidPin,
  recordAuditLog,
  recordFailedLoginAttempt,
  requireAuth,
  setSessionCookie,
  verifyPassword,
  type AuthRequest,
} from '../auth.ts';

export const authRouter = Router();

authRouter.get('/status', async (_req, res) => {
  try {
    await ensureSeeded();
    const settingsRows = await db.select().from(appSettings);
    const settingsMap = new Map(settingsRows.map((s) => [s.key, s.value]));

    const envDevConfigured = Boolean(
      process.env['DEV_USERNAME']?.trim() && process.env['DEV_PASSWORD'],
    );
    const hasDev = await hasAnyDeveloperAccount();
    const bootstrapMode = settingsMap.get('dev_bootstrap_mode');
    const canSetupDev = !hasDev && (!envDevConfigured || bootstrapMode === 'pending');

    res.json({
      canSetupDev,
      companyName: settingsMap.get('company_name') || 'COPAQUES',
      hasCustomLogo: Boolean(settingsMap.get('company_logo_base64')),
    });
  } catch (error) {
    console.error('Error verificando estado inicial:', error);
    res.status(500).json({ error: 'No fue posible consultar el estado del sistema.' });
  }
});

/**
 * Hidden one-time bootstrap route for creating the developer account (username + 4-digit PIN).
 * Only allowed when zero developer accounts exist in PostgreSQL (and either env vars are unset
 * or an explicit reset marked dev_bootstrap_mode = 'pending'). Automatically locks once created.
 */
authRouter.post('/bootstrap-dev', async (req, res) => {
  try {
    await ensureSeeded();
    const modeRows = await db
      .select({ value: appSettings.value })
      .from(appSettings)
      .where(eq(appSettings.key, 'dev_bootstrap_mode'))
      .limit(1);
    const bootstrapMode = modeRows[0]?.value;

    const envDevConfigured = Boolean(
      process.env['DEV_USERNAME']?.trim() && process.env['DEV_PASSWORD'],
    );
    const hasDev = await hasAnyDeveloperAccount();
    const allowed = !hasDev && (!envDevConfigured || bootstrapMode === 'pending');

    if (!allowed) {
      res.status(403).json({
        error: 'El acceso principal ya se encuentra configurado.',
      });
      return;
    }

    const username = String(req.body?.username ?? '').trim().toLowerCase();
    const pin = String(req.body?.pin ?? req.body?.password ?? '').trim();
    const fullName = String(req.body?.fullName ?? '').trim().slice(0, 120);

    if (username.length < 3 || username.length > 40 || !/^[a-z0-9._-]+$/.test(username)) {
      res.status(400).json({
        error: 'El usuario debe tener entre 3 y 40 caracteres (letras, números, punto o guion).',
      });
      return;
    }

    if (!isValidPin(pin)) {
      res.status(400).json({
        error: 'El PIN debe tener exactamente 4 dígitos numéricos.',
      });
      return;
    }

    const passwordHash = await hashPassword(pin);
    const [created] = await db
      .insert(users)
      .values({
        username,
        fullName,
        passwordHash,
        role: 'developer',
        branchId: null,
        isHidden: true,
        isActive: true,
      })
      .returning();

    await db
      .insert(appSettings)
      .values({ key: 'dev_bootstrap_mode', value: 'claimed', updatedAt: new Date() })
      .onConflictDoUpdate({
        target: appSettings.key,
        set: { value: 'claimed', updatedAt: new Date() },
      });

    const rawToken = await createUserSession(created.id, req);
    setSessionCookie(req, res, rawToken);

    await recordAuditLog({
      actorUserId: created.id,
      actorUsername: created.username,
      actorRole: created.role,
      action: 'BOOTSTRAP_DEVELOPER',
      entityType: 'user',
      entityId: created.id,
      ipAddress: getClientIp(req),
    });

    res.status(201).json({
      user: {
        id: created.id,
        username: created.username,
        fullName: created.fullName,
        role: created.role,
        branchId: null,
      },
      token: rawToken,
    });
  } catch (error) {
    console.error('Error en bootstrap inicial:', error);
    res.status(500).json({ error: 'No fue posible completar la configuración inicial.' });
  }
});

authRouter.post('/login', async (req, res) => {
  try {
    await ensureSeeded();
    await syncEnvDeveloperAccount();

    const username = String(req.body?.username ?? '').trim().toLowerCase();
    const secret = String(req.body?.pin ?? req.body?.password ?? '').trim();
    const ip = getClientIp(req);

    if (!username || !secret) {
      res.status(400).json({ error: 'Ingresa tu usuario y PIN.' });
      return;
    }

    const rate = checkLoginRateLimit(ip, username);
    if (!rate.allowed) {
      res.status(429).json({
        error: `Demasiados intentos fallidos. Intenta de nuevo en ${rate.retryAfterMinutes} minuto(s).`,
      });
      return;
    }

    const rows = await db
      .select()
      .from(users)
      .where(and(eq(users.username, username), isNull(users.deletedAt)))
      .limit(1);

    if (rows.length === 0) {
      recordFailedLoginAttempt(ip, username);
      res.status(401).json({ error: 'Usuario o PIN incorrectos.' });
      return;
    }

    const user = rows[0];
    if (!user.isActive) {
      res.status(403).json({ error: 'Tu usuario está desactivado. Contacta al administrador.' });
      return;
    }

    const valid = await verifyPassword(secret, user.passwordHash);
    if (!valid) {
      recordFailedLoginAttempt(ip, username);
      res.status(401).json({ error: 'Usuario o PIN incorrectos.' });
      return;
    }

    clearFailedLoginAttempts(ip, username);

    const rawToken = await createUserSession(user.id, req);
    setSessionCookie(req, res, rawToken);

    await recordAuditLog({
      actorUserId: user.id,
      actorUsername: user.username,
      actorRole: user.role,
      action: 'LOGIN',
      entityType: 'session',
      branchId: user.branchId,
      ipAddress: ip,
    });

    res.json({
      user: {
        id: user.id,
        username: user.username,
        fullName: user.fullName,
        role: user.role,
        branchId: user.branchId,
      },
      token: rawToken,
    });
  } catch (error) {
    console.error('Error al iniciar sesión:', error);
    const hasDbEnv = Boolean(
      process.env['SQL_HOST'] ||
        process.env['DATABASE_URL']?.trim() ||
        process.env['DATABASE_PRIVATE_URL']?.trim(),
    );
    if (!hasDbEnv) {
      res.status(503).json({
        error:
          'Falta conectar PostgreSQL: agrega la variable DATABASE_URL en Railway apuntando a tu base de datos.',
      });
      return;
    }
    res.status(500).json({ error: 'Error interno al iniciar sesión.' });
  }
});

authRouter.post('/logout', requireAuth, async (req: AuthRequest, res) => {
  try {
    if (req.sessionTokenHash) {
      await destroySession(req.sessionTokenHash);
    }
    clearSessionCookie(req, res);

    if (req.user) {
      await recordAuditLog({
        actorUserId: req.user.id,
        actorUsername: req.user.username,
        actorRole: req.user.role,
        action: 'LOGOUT',
        entityType: 'session',
        branchId: req.user.branchId,
        ipAddress: getClientIp(req),
      });
    }

    res.json({ ok: true });
  } catch (error) {
    console.error('Error al cerrar sesión:', error);
    res.status(500).json({ error: 'No fue posible cerrar la sesión.' });
  }
});

authRouter.get('/me', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = req.user!;
    let accessibleBranches;

    if (user.role === 'cashier') {
      accessibleBranches = user.branchId
        ? await db
            .select({
              id: branches.id,
              code: branches.code,
              name: branches.name,
              erpWarehouseName: branches.erpWarehouseName,
            })
            .from(branches)
            .where(and(eq(branches.id, user.branchId), isNull(branches.deletedAt)))
        : [];
    } else {
      accessibleBranches = await db
        .select({
          id: branches.id,
          code: branches.code,
          name: branches.name,
          erpWarehouseName: branches.erpWarehouseName,
        })
        .from(branches)
        .where(and(eq(branches.isActive, true), isNull(branches.deletedAt)))
        .orderBy(asc(branches.id));
    }

    res.json({
      user: {
        id: user.id,
        username: user.username,
        fullName: user.fullName,
        role: user.role,
        branchId: user.branchId,
      },
      branches: accessibleBranches,
    });
  } catch (error) {
    console.error('Error obteniendo perfil:', error);
    res.status(500).json({ error: 'No fue posible cargar la información del usuario.' });
  }
});
