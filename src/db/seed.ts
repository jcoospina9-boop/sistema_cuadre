import bcrypt from 'bcryptjs';
import { eq } from 'drizzle-orm';
import { runRailwayAutoMigrations } from './autoMigrate.ts';
import { db } from './index.ts';
import { appSettings, branches, paymentMethodCatalog, users } from './schema.ts';

export const DEFAULT_BRANCHES = [
  { code: 'sede-1', name: 'Sika Center Llanogrande', erpWarehouseName: '1 SIKA CENTER LLANOGRANDE' },
  { code: 'sede-2', name: 'Rionegro', erpWarehouseName: '4 BODEGA RIONEGRO' },
  { code: 'sede-3', name: 'Sede 3', erpWarehouseName: '3 BODEGA SEDE 3' },
  { code: 'sede-4', name: 'Sede 4', erpWarehouseName: '4 BODEGA SEDE 4' },
  { code: 'sede-5', name: 'Sede 5', erpWarehouseName: '5 BODEGA SEDE 5' },
  { code: 'sede-6', name: 'Sede 6', erpWarehouseName: '6 BODEGA SEDE 6' },
  { code: 'sede-7', name: 'Sede 7', erpWarehouseName: '7 BODEGA SEDE 7' },
  { code: 'sede-8', name: 'Sede 8', erpWarehouseName: '8 BODEGA SEDE 8' },
  { code: 'sede-9', name: 'Sede 9', erpWarehouseName: '9 BODEGA SEDE 9' },
] as const;

export const DEFAULT_PAYMENT_CATALOG = [
  { code: '99', label: 'Efectivo', category: 'cash' },
  { code: '98', label: 'Tarjeta de Débito', category: 'card' },
  { code: '97', label: 'Tarjeta de Crédito', category: 'card' },
  { code: '96-2', label: 'Transferencia Bancolombia Corriente', category: 'non_cash' },
  { code: '96-4', label: 'Transferencia Banco BBVA TD', category: 'non_cash' },
] as const;

let seededPromise: Promise<void> | null = null;

/**
 * Lazily seeds the 9 branches, default payment method catalog, default settings,
 * and syncs the hidden developer user from DEV_USERNAME / DEV_PASSWORD env vars.
 * Safe to call multiple times (executes once per server lifecycle unless reset).
 */
export function ensureSeeded(): Promise<void> {
  if (!seededPromise) {
    seededPromise = runSeed().catch((err) => {
      seededPromise = null;
      throw err;
    });
  }
  return seededPromise;
}

export async function runSeed(): Promise<void> {
  await runRailwayAutoMigrations();

  for (const b of DEFAULT_BRANCHES) {
    await db
      .insert(branches)
      .values({
        code: b.code,
        name: b.name,
        erpWarehouseName: b.erpWarehouseName,
        initialPendingBalance: 0,
        isActive: true,
      })
      .onConflictDoNothing({ target: branches.code });
  }

  for (const pm of DEFAULT_PAYMENT_CATALOG) {
    await db
      .insert(paymentMethodCatalog)
      .values({
        code: pm.code,
        label: pm.label,
        category: pm.category,
        isActive: true,
      })
      .onConflictDoNothing({ target: paymentMethodCatalog.code });
  }

  const defaultSettings = [
    { key: 'company_name', value: 'COPAQUES' },
    { key: 'consignment_destination', value: 'Celta' },
    { key: 'report_title', value: 'INFORME DIARIO DE VENTAS' },
  ];

  for (const s of defaultSettings) {
    await db
      .insert(appSettings)
      .values({ key: s.key, value: s.value })
      .onConflictDoNothing({ target: appSettings.key });
  }

  await syncEnvDeveloperAccount();
}

export async function syncEnvDeveloperAccount(): Promise<void> {
  const devUsername = process.env['DEV_USERNAME']?.trim().toLowerCase();
  const devPassword = process.env['DEV_PASSWORD'];

  if (!devUsername || !devPassword) {
    return;
  }

  // Respect explicit secret-setup / custom-PIN state so initial env vars do not overwrite a reset or claimed developer account
  const modeRows = await db
    .select({ value: appSettings.value })
    .from(appSettings)
    .where(eq(appSettings.key, 'dev_bootstrap_mode'))
    .limit(1);
  const mode = modeRows[0]?.value;
  if (mode === 'pending' || mode === 'claimed') {
    return;
  }

  const existing = await db
    .select()
    .from(users)
    .where(eq(users.username, devUsername))
    .limit(1);

  const hash = await bcrypt.hash(devPassword, 10);

  if (existing.length === 0) {
    await db.insert(users).values({
      username: devUsername,
      fullName: 'Desarrollador',
      passwordHash: hash,
      role: 'developer',
      branchId: null,
      isHidden: true,
      isActive: true,
    });
  } else {
    const dev = existing[0];
    const matches = await bcrypt.compare(devPassword, dev.passwordHash);
    if (!matches || !dev.isHidden || dev.role !== 'developer' || !dev.isActive || dev.deletedAt) {
      await db
        .update(users)
        .set({
          passwordHash: matches ? dev.passwordHash : hash,
          role: 'developer',
          isHidden: true,
          isActive: true,
          deletedAt: null,
          updatedAt: new Date(),
        })
        .where(eq(users.id, dev.id));
    }
  }
}
