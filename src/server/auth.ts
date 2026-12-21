import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { and, eq, gt, isNull, lt } from 'drizzle-orm';
import type { NextFunction, Request, Response } from 'express';
import { db } from '../db/index.ts';
import { auditLogs, sessions, users } from '../db/schema.ts';
import { ensureSeeded } from '../db/seed.ts';

export type UserRole = 'cashier' | 'reviewer' | 'developer';

export interface AuthenticatedUser {
  id: number;
  username: string;
  fullName: string;
  role: UserRole;
  branchId: number | null;
  isHidden: boolean;
}

export interface AuthRequest extends Request {
  user?: AuthenticatedUser;
  sessionTokenHash?: string;
}

export const SESSION_COOKIE_NAME = 'copaques_session';
const SESSION_TTL_MS = 1000 * 60 * 60 * 12; // 12 hours

// In-memory random fallback if SESSION_SECRET env var is unset
const EPHEMERAL_FALLBACK_SECRET = crypto.randomBytes(32).toString('hex');

function getSessionSecret(): string {
  const envSecret = process.env['SESSION_SECRET']?.trim();
  return envSecret && envSecret.length >= 16 ? envSecret : EPHEMERAL_FALLBACK_SECRET;
}

export function hashSessionToken(rawToken: string): string {
  return crypto
    .createHmac('sha256', getSessionSecret())
    .update(rawToken)
    .digest('hex');
}

export function generateSessionToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

export function isValidPin(pin: string): boolean {
  return /^\d{4}$/.test(pin);
}

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 10);
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

export function getClientIp(req: Request): string {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.length > 0) {
    return fwd.split(',')[0].trim();
  }
  return req.socket.remoteAddress ?? 'unknown';
}

// Rate limiter for login attempts: max 5 failed attempts per 15 min per (ip + username) AND per username globally
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const MAX_LOGIN_ATTEMPTS = 5;
const MAX_TRACKED_LOGIN_KEYS = 2000;
const failedLoginMap = new Map<string, number[]>();

function sweepExpiredLoginKeys(now: number): void {
  for (const [k, timestamps] of failedLoginMap.entries()) {
    const active = timestamps.filter((ts) => now - ts < LOGIN_WINDOW_MS);
    if (active.length === 0) {
      failedLoginMap.delete(k);
    } else {
      failedLoginMap.set(k, active);
    }
  }
}

function pruneBucket(key: string, now: number): number[] {
  if (failedLoginMap.size > MAX_TRACKED_LOGIN_KEYS) {
    sweepExpiredLoginKeys(now);
  }
  const attempts = (failedLoginMap.get(key) ?? []).filter(
    (ts) => now - ts < LOGIN_WINDOW_MS,
  );
  if (attempts.length > 0) {
    failedLoginMap.set(key, attempts);
  } else {
    failedLoginMap.delete(key);
  }
  return attempts;
}

export function checkLoginRateLimit(ip: string, username: string): {
  allowed: boolean;
  retryAfterMinutes: number;
} {
  const normalizedUser = username.toLowerCase();
  const ipUserKey = `${ip}::${normalizedUser}`;
  const userKey = `user::${normalizedUser}`;
  const now = Date.now();

  for (const key of [ipUserKey, userKey]) {
    const attempts = pruneBucket(key, now);
    if (attempts.length >= MAX_LOGIN_ATTEMPTS) {
      const oldest = attempts[0];
      const remainingMs = LOGIN_WINDOW_MS - (now - oldest);
      return {
        allowed: false,
        retryAfterMinutes: Math.max(1, Math.ceil(remainingMs / 60000)),
      };
    }
  }
  return { allowed: true, retryAfterMinutes: 0 };
}

export function recordFailedLoginAttempt(ip: string, username: string): void {
  const normalizedUser = username.toLowerCase();
  const now = Date.now();
  for (const key of [`${ip}::${normalizedUser}`, `user::${normalizedUser}`]) {
    const attempts = pruneBucket(key, now);
    attempts.push(now);
    failedLoginMap.set(key, attempts);
  }
}

export function clearFailedLoginAttempts(ip: string, username: string): void {
  const normalizedUser = username.toLowerCase();
  failedLoginMap.delete(`${ip}::${normalizedUser}`);
  failedLoginMap.delete(`user::${normalizedUser}`);
}

export function isSecureRequest(req: Request): boolean {
  const proto = req.headers['x-forwarded-proto'];
  if (typeof proto === 'string') {
    return proto.split(',')[0].trim() === 'https';
  }
  return req.secure || process.env['NODE_ENV'] === 'production';
}

export function setSessionCookie(req: Request, res: Response, rawToken: string): void {
  const secure = isSecureRequest(req);
  const parts = [
    `${SESSION_COOKIE_NAME}=${rawToken}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
  ];
  if (secure) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(req: Request, res: Response): void {
  const secure = isSecureRequest(req);
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'Max-Age=0',
  ];
  if (secure) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

let lastSessionCleanupAt = 0;
const SESSION_CLEANUP_INTERVAL_MS = 15 * 60 * 1000;

export async function createUserSession(
  userId: number,
  req: Request,
): Promise<string> {
  const rawToken = generateSessionToken();
  const tokenHash = hashSessionToken(rawToken);
  const now = Date.now();
  const expiresAt = new Date(now + SESSION_TTL_MS);

  await db.insert(sessions).values({
    tokenHash,
    userId,
    expiresAt,
    ipAddress: getClientIp(req),
    userAgent: String(req.headers['user-agent'] ?? '').slice(0, 250),
  });

  if (now - lastSessionCleanupAt > SESSION_CLEANUP_INTERVAL_MS) {
    lastSessionCleanupAt = now;
    db.delete(sessions)
      .where(lt(sessions.expiresAt, new Date(now)))
      .catch(() => {
        // Non-critical background cleanup
      });
  }

  return rawToken;
}

export async function destroySession(tokenHash: string): Promise<void> {
  await db.delete(sessions).where(eq(sessions.tokenHash, tokenHash));
}

export async function revokeUserSessions(userId: number): Promise<void> {
  await db.delete(sessions).where(eq(sessions.userId, userId));
}

export async function recordAuditLog(params: {
  actorUserId?: number | null;
  actorUsername: string;
  actorRole: string;
  action: string;
  entityType: string;
  entityId?: string | number | null;
  branchId?: number | null;
  details?: Record<string, unknown> | null;
  ipAddress?: string | null;
}): Promise<void> {
  try {
    await db.insert(auditLogs).values({
      actorUserId: params.actorUserId ?? null,
      actorUsername: params.actorUsername,
      actorRole: params.actorRole,
      action: params.action,
      entityType: params.entityType,
      entityId: params.entityId !== undefined && params.entityId !== null ? String(params.entityId) : null,
      branchId: params.branchId ?? null,
      detailsJson: params.details ?? null,
      ipAddress: params.ipAddress ?? null,
    });
  } catch (error) {
    console.error('Error registrando auditoría:', error);
  }
}

/**
 * Verifies CSRF protection on cookie-authenticated state-changing requests.
 */
export function verifyCsrfHeader(req: Request, res: Response, next: NextFunction): void {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    next();
    return;
  }

  const xrw = req.headers['x-requested-with'];
  if (xrw === 'XMLHttpRequest') {
    next();
    return;
  }

  const origin = req.headers['origin'];
  const host = req.headers['x-forwarded-host'] ?? req.headers['host'];
  if (origin && host) {
    try {
      const originHost = new URL(origin).host;
      if (originHost === String(host).split(',')[0].trim()) {
        next();
        return;
      }
    } catch {
      // fall through
    }
  }

  res.status(403).json({ error: 'Solicitud bloqueada por validación de origen.' });
}

/**
 * Validates session from httpOnly cookie (with optional Authorization Bearer fallback for restricted iframes).
 */
export async function requireAuth(
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    await ensureSeeded();

    let rawToken = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    if (!rawToken) {
      const authHeader = req.headers.authorization;
      if (authHeader && authHeader.startsWith('Bearer ')) {
        rawToken = authHeader.slice('Bearer '.length).trim();
      }
    }

    if (!rawToken) {
      res.status(401).json({ error: 'Sesión no iniciada. Por favor ingresa nuevamente.' });
      return;
    }

    const tokenHash = hashSessionToken(rawToken);
    const now = new Date();

    const rows = await db
      .select({
        sessionId: sessions.id,
        userId: users.id,
        username: users.username,
        fullName: users.fullName,
        role: users.role,
        branchId: users.branchId,
        isHidden: users.isHidden,
        isActive: users.isActive,
        deletedAt: users.deletedAt,
      })
      .from(sessions)
      .innerJoin(users, eq(sessions.userId, users.id))
      .where(and(eq(sessions.tokenHash, tokenHash), gt(sessions.expiresAt, now)))
      .limit(1);

    if (rows.length === 0) {
      res.status(401).json({ error: 'Tu sesión expiró. Inicia sesión de nuevo.' });
      return;
    }

    const row = rows[0];
    if (!row.isActive || row.deletedAt) {
      await destroySession(tokenHash);
      res.status(403).json({ error: 'Esta cuenta se encuentra desactivada.' });
      return;
    }

    req.user = {
      id: row.userId,
      username: row.username,
      fullName: row.fullName,
      role: row.role as UserRole,
      branchId: row.branchId,
      isHidden: row.isHidden,
    };
    req.sessionTokenHash = tokenHash;
    next();
  } catch (error) {
    console.error('Error en autenticación:', error);
    res.status(500).json({ error: 'No fue posible verificar la sesión.' });
  }
}

export function requireRole(...allowedRoles: UserRole[]) {
  return (req: AuthRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'No autenticado.' });
      return;
    }
    if (!allowedRoles.includes(req.user.role)) {
      res.status(403).json({ error: 'No tienes permisos para realizar esta acción.' });
      return;
    }
    next();
  };
}

export function canAccessBranch(user: AuthenticatedUser, branchId: number): boolean {
  if (user.role === 'developer' || user.role === 'reviewer') return true;
  return user.role === 'cashier' && user.branchId === branchId;
}

export async function hasAnyDeveloperAccount(): Promise<boolean> {
  const rows = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.role, 'developer'), isNull(users.deletedAt)))
    .limit(1);
  return rows.length > 0;
}
