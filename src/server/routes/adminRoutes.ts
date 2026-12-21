import { and, asc, desc, eq, gte, isNotNull, isNull, lte, ne } from 'drizzle-orm';
import { Router } from 'express';
import multer from 'multer';
import { db } from '../../db/index.ts';
import {
  appSettings,
  auditLogs,
  branches,
  cashReceipts,
  consignments,
  creditNotes,
  dailyClosures,
  importedInvoices,
  paymentMethodCatalog,
  users,
} from '../../db/schema.ts';
import { isValidIsoDate, parseColombianNumber } from '../../core/formatters.ts';
import {
  getClientIp,
  hashPassword,
  isValidPin,
  recordAuditLog,
  requireAuth,
  requireRole,
  revokeUserSessions,
  type AuthRequest,
} from '../auth.ts';
import {
  recalculateClosureAndCascade,
  recalculateSubsequentClosures,
} from '../closureService.ts';
import {
  buildBackupWorkbook,
  buildBackupZipBuffer,
  buildProjectSourceZipBuffer,
} from '../exportService.ts';

export const adminRouter = Router();

// Strictly enforce DEVELOPER-ONLY access on every route in this router
adminRouter.use(requireAuth, requireRole('developer'));

function parsePositiveInt(raw: unknown): number | null {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

const logoUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => {
    const allowed = new Set(['image/png', 'image/jpeg', 'image/jpg']);
    if (!allowed.has(file.mimetype)) {
      cb(new Error('El logo debe ser una imagen PNG o JPG (máximo 2 MB).'));
      return;
    }
    cb(null, true);
  },
});

/* ================= USERS MANAGEMENT ================= */

adminRouter.get('/users', async (_req, res) => {
  try {
    const rows = await db
      .select({
        id: users.id,
        username: users.username,
        fullName: users.fullName,
        role: users.role,
        branchId: users.branchId,
        branchName: branches.name,
        isActive: users.isActive,
        isHidden: users.isHidden,
        createdAt: users.createdAt,
      })
      .from(users)
      .leftJoin(branches, eq(users.branchId, branches.id))
      .where(and(isNull(users.deletedAt), ne(users.role, 'developer')))
      .orderBy(asc(users.role), asc(users.username));

    res.json({ users: rows });
  } catch (error) {
    console.error('Error listando usuarios:', error);
    res.status(500).json({ error: 'No fue posible listar los usuarios.' });
  }
});

adminRouter.post('/users', async (req: AuthRequest, res) => {
  try {
    const username = String(req.body?.username ?? '').trim().toLowerCase();
    const fullName = String(req.body?.fullName ?? '').trim().slice(0, 120);
    const pin = String(req.body?.pin ?? req.body?.password ?? '').trim();
    const role = req.body?.role === 'reviewer' ? 'reviewer' : 'cashier';
    const branchId = role === 'cashier' ? Number(req.body?.branchId) : null;

    if (username.length < 3 || !/^[a-z0-9._-]+$/.test(username)) {
      res.status(400).json({
        error: 'El usuario debe tener mínimo 3 caracteres (letras, números, punto o guion).',
      });
      return;
    }
    if (!isValidPin(pin)) {
      res.status(400).json({ error: 'El PIN debe tener exactamente 4 dígitos numéricos.' });
      return;
    }
    if (role === 'cashier') {
      if (!Number.isInteger(branchId) || (branchId ?? 0) <= 0) {
        res.status(400).json({ error: 'Selecciona la sede asignada al cajero.' });
        return;
      }
      const validBranch = await db
        .select({ id: branches.id })
        .from(branches)
        .where(and(eq(branches.id, branchId!), isNull(branches.deletedAt)))
        .limit(1);
      if (validBranch.length === 0) {
        res.status(400).json({ error: 'La sede seleccionada no existe.' });
        return;
      }
    }

    const existing = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.username, username))
      .limit(1);
    if (existing.length > 0) {
      res.status(409).json({ error: 'Ya existe un usuario con ese nombre de acceso.' });
      return;
    }

    const passwordHash = await hashPassword(pin);
    const [created] = await db
      .insert(users)
      .values({
        username,
        fullName,
        passwordHash,
        role,
        branchId,
        isHidden: false,
        isActive: true,
      })
      .returning();

    await recordAuditLog({
      actorUserId: req.user!.id,
      actorUsername: req.user!.username,
      actorRole: req.user!.role,
      action: 'CREATE_USER',
      entityType: 'user',
      entityId: created.id,
      branchId: created.branchId,
      details: { username: created.username, fullName: created.fullName, role: created.role },
      ipAddress: getClientIp(req),
    });

    res.status(201).json({
      user: {
        id: created.id,
        username: created.username,
        fullName: created.fullName,
        role: created.role,
        branchId: created.branchId,
        isActive: created.isActive,
      },
    });
  } catch (error) {
    console.error('Error creando usuario:', error);
    res.status(500).json({ error: 'No fue posible crear el usuario.' });
  }
});

adminRouter.patch('/users/:id', async (req: AuthRequest, res) => {
  try {
    const userId = parsePositiveInt(req.params['id']);
    if (!userId) {
      res.status(400).json({ error: 'Identificador de usuario inválido.' });
      return;
    }
    const existing = await db
      .select()
      .from(users)
      .where(and(eq(users.id, userId), ne(users.role, 'developer')))
      .limit(1);

    if (existing.length === 0) {
      res.status(404).json({ error: 'Usuario no encontrado.' });
      return;
    }

    const current = existing[0];
    const updates: Record<string, unknown> = { updatedAt: new Date() };
    const changedFields: Record<string, unknown> = {};

    if (typeof req.body?.fullName === 'string') {
      const cleaned = req.body.fullName.trim().slice(0, 120);
      updates['fullName'] = cleaned;
      changedFields['fullName'] = cleaned;
    }
    if (req.body?.role === 'cashier' || req.body?.role === 'reviewer') {
      updates['role'] = req.body.role;
      changedFields['role'] = req.body.role;
      if (req.body.role === 'reviewer') {
        updates['branchId'] = null;
      }
    }
    const effectiveRole = (updates['role'] as string | undefined) ?? current.role;
    if (effectiveRole === 'cashier' && req.body?.branchId !== undefined) {
      const bId = Number(req.body.branchId);
      if (Number.isInteger(bId) && bId > 0) {
        updates['branchId'] = bId;
        changedFields['branchId'] = bId;
      }
    }
    if (typeof req.body?.isActive === 'boolean') {
      updates['isActive'] = req.body.isActive;
      changedFields['isActive'] = req.body.isActive;
    }
    const rawNewPin =
      typeof req.body?.pin === 'string'
        ? req.body.pin.trim()
        : typeof req.body?.password === 'string'
          ? req.body.password.trim()
          : '';
    if (rawNewPin.length > 0) {
      if (!isValidPin(rawNewPin)) {
        res.status(400).json({ error: 'El nuevo PIN debe tener exactamente 4 dígitos numéricos.' });
        return;
      }
      updates['passwordHash'] = await hashPassword(rawNewPin);
      changedFields['pinChanged'] = true;
    }

    await db.update(users).set(updates).where(eq(users.id, userId));

    // Immediately revoke active sessions if user was deactivated or PIN was reset
    if (updates['isActive'] === false || changedFields['pinChanged'] === true) {
      await revokeUserSessions(userId);
    }

    await recordAuditLog({
      actorUserId: req.user!.id,
      actorUsername: req.user!.username,
      actorRole: req.user!.role,
      action: 'UPDATE_USER',
      entityType: 'user',
      entityId: userId,
      branchId: (updates['branchId'] as number | null | undefined) ?? current.branchId,
      details: changedFields,
      ipAddress: getClientIp(req),
    });

    res.json({ ok: true });
  } catch (error) {
    console.error('Error editando usuario:', error);
    res.status(500).json({ error: 'No fue posible actualizar el usuario.' });
  }
});

adminRouter.delete('/users/:id', async (req: AuthRequest, res) => {
  try {
    const userId = parsePositiveInt(req.params['id']);
    if (!userId) {
      res.status(400).json({ error: 'Identificador de usuario inválido.' });
      return;
    }
    const existing = await db
      .select()
      .from(users)
      .where(and(eq(users.id, userId), ne(users.role, 'developer')))
      .limit(1);

    if (existing.length === 0) {
      res.status(404).json({ error: 'Usuario no encontrado.' });
      return;
    }

    await db
      .update(users)
      .set({ deletedAt: new Date(), isActive: false, updatedAt: new Date() })
      .where(eq(users.id, userId));

    await revokeUserSessions(userId);

    await recordAuditLog({
      actorUserId: req.user!.id,
      actorUsername: req.user!.username,
      actorRole: req.user!.role,
      action: 'SOFT_DELETE_USER',
      entityType: 'user',
      entityId: userId,
      details: { username: existing[0].username },
      ipAddress: getClientIp(req),
    });

    res.json({ ok: true });
  } catch (error) {
    console.error('Error eliminando usuario:', error);
    res.status(500).json({ error: 'No fue posible eliminar el usuario.' });
  }
});

adminRouter.patch('/my-pin', async (req: AuthRequest, res) => {
  try {
    const pin = String(req.body?.pin ?? '').trim();
    if (!isValidPin(pin)) {
      res.status(400).json({ error: 'El PIN debe tener exactamente 4 dígitos numéricos.' });
      return;
    }

    const passwordHash = await hashPassword(pin);
    await db
      .update(users)
      .set({ passwordHash, updatedAt: new Date() })
      .where(eq(users.id, req.user!.id));

    await db
      .insert(appSettings)
      .values({ key: 'dev_bootstrap_mode', value: 'claimed', updatedAt: new Date() })
      .onConflictDoUpdate({
        target: appSettings.key,
        set: { value: 'claimed', updatedAt: new Date() },
      });

    await recordAuditLog({
      actorUserId: req.user!.id,
      actorUsername: req.user!.username,
      actorRole: req.user!.role,
      action: 'UPDATE_SELF_PIN',
      entityType: 'user',
      entityId: req.user!.id,
      ipAddress: getClientIp(req),
    });

    res.json({ ok: true });
  } catch (error) {
    console.error('Error actualizando PIN propio:', error);
    res.status(500).json({ error: 'No fue posible actualizar tu PIN.' });
  }
});

/* ================= BRANCHES (9 SEDES) & INITIAL BALANCES ================= */

adminRouter.get('/branches', async (_req, res) => {
  try {
    const rows = await db
      .select()
      .from(branches)
      .where(isNull(branches.deletedAt))
      .orderBy(asc(branches.id));
    res.json({ branches: rows });
  } catch (error) {
    console.error('Error listando sedes:', error);
    res.status(500).json({ error: 'No fue posible cargar las sedes.' });
  }
});

adminRouter.patch('/branches/:id', async (req: AuthRequest, res) => {
  try {
    const branchId = parsePositiveInt(req.params['id']);
    if (!branchId) {
      res.status(400).json({ error: 'Identificador de sede inválido.' });
      return;
    }
    const existing = await db
      .select()
      .from(branches)
      .where(eq(branches.id, branchId))
      .limit(1);

    if (existing.length === 0) {
      res.status(404).json({ error: 'Sede no encontrada.' });
      return;
    }

    const prev = existing[0];
    const name =
      typeof req.body?.name === 'string' && req.body.name.trim()
        ? req.body.name.trim()
        : prev.name;
    const erpWarehouseName =
      typeof req.body?.erpWarehouseName === 'string' && req.body.erpWarehouseName.trim()
        ? req.body.erpWarehouseName.trim()
        : prev.erpWarehouseName;

    let initialPendingBalance = Number(prev.initialPendingBalance);
    if (req.body?.initialPendingBalance !== undefined) {
      const parsed = parseColombianNumber(req.body.initialPendingBalance);
      if (parsed === null || parsed < 0) {
        res.status(400).json({ error: 'El saldo inicial debe ser un número mayor o igual a cero.' });
        return;
      }
      initialPendingBalance = parsed;
    }

    const isActive =
      typeof req.body?.isActive === 'boolean' ? req.body.isActive : prev.isActive;

    const [updated] = await db
      .update(branches)
      .set({
        name,
        erpWarehouseName,
        initialPendingBalance,
        isActive,
        updatedAt: new Date(),
      })
      .where(eq(branches.id, branchId))
      .returning();

    // If initialPendingBalance changed, cascade recalculation from the branch's earliest closure
    if (initialPendingBalance !== Number(prev.initialPendingBalance)) {
      const firstClosure = await db
        .select({ id: dailyClosures.id })
        .from(dailyClosures)
        .where(and(eq(dailyClosures.branchId, branchId), isNull(dailyClosures.deletedAt)))
        .orderBy(asc(dailyClosures.closureDate))
        .limit(1);

      if (firstClosure.length > 0) {
        await recalculateClosureAndCascade(firstClosure[0].id);
      }
    }

    await recordAuditLog({
      actorUserId: req.user!.id,
      actorUsername: req.user!.username,
      actorRole: req.user!.role,
      action: 'UPDATE_BRANCH',
      entityType: 'branch',
      entityId: branchId,
      branchId,
      details: {
        before: {
          name: prev.name,
          erpWarehouseName: prev.erpWarehouseName,
          initialPendingBalance: Number(prev.initialPendingBalance),
        },
        after: { name, erpWarehouseName, initialPendingBalance, isActive },
      },
      ipAddress: getClientIp(req),
    });

    res.json({ branch: updated });
  } catch (error) {
    console.error('Error actualizando sede:', error);
    res.status(500).json({ error: 'No fue posible actualizar la sede.' });
  }
});

/* ================= PAYMENT METHOD CATALOG ================= */

adminRouter.get('/payment-catalog', async (_req, res) => {
  try {
    const items = await db
      .select()
      .from(paymentMethodCatalog)
      .orderBy(asc(paymentMethodCatalog.code));
    res.json({ items });
  } catch (error) {
    console.error('Error cargando catálogo de pagos:', error);
    res.status(500).json({ error: 'No fue posible cargar el catálogo de formas de pago.' });
  }
});

adminRouter.post('/payment-catalog', async (req: AuthRequest, res) => {
  try {
    const code = String(req.body?.code ?? '').trim().toUpperCase();
    const label = String(req.body?.label ?? '').trim();
    const category = req.body?.category;

    if (!code || !label) {
      res.status(400).json({ error: 'Ingresa el código y nombre de la forma de pago.' });
      return;
    }
    if (category !== 'cash' && category !== 'card' && category !== 'non_cash') {
      res.status(400).json({ error: 'Categoría inválida (usa cash, card o non_cash).' });
      return;
    }

    const [created] = await db
      .insert(paymentMethodCatalog)
      .values({ code, label, category, isActive: true })
      .onConflictDoUpdate({
        target: paymentMethodCatalog.code,
        set: { label, category, isActive: true, updatedAt: new Date() },
      })
      .returning();

    await recordAuditLog({
      actorUserId: req.user!.id,
      actorUsername: req.user!.username,
      actorRole: req.user!.role,
      action: 'UPSERT_PAYMENT_CATALOG',
      entityType: 'payment_method_catalog',
      entityId: created.id,
      details: { code, label, category },
      ipAddress: getClientIp(req),
    });

    res.status(201).json({ item: created });
  } catch (error) {
    console.error('Error guardando forma de pago:', error);
    res.status(500).json({ error: 'No fue posible guardar la forma de pago.' });
  }
});

adminRouter.patch('/payment-catalog/:id', async (req: AuthRequest, res) => {
  try {
    const id = parsePositiveInt(req.params['id']);
    if (!id) {
      res.status(400).json({ error: 'Identificador de forma de pago inválido.' });
      return;
    }
    const updates: Record<string, unknown> = { updatedAt: new Date() };
    if (typeof req.body?.label === 'string' && req.body.label.trim()) {
      updates['label'] = req.body.label.trim();
    }
    if (
      req.body?.category === 'cash' ||
      req.body?.category === 'card' ||
      req.body?.category === 'non_cash'
    ) {
      updates['category'] = req.body.category;
    }
    if (typeof req.body?.isActive === 'boolean') {
      updates['isActive'] = req.body.isActive;
    }

    const [updated] = await db
      .update(paymentMethodCatalog)
      .set(updates)
      .where(eq(paymentMethodCatalog.id, id))
      .returning();

    if (!updated) {
      res.status(404).json({ error: 'Forma de pago no encontrada.' });
      return;
    }

    await recordAuditLog({
      actorUserId: req.user!.id,
      actorUsername: req.user!.username,
      actorRole: req.user!.role,
      action: 'UPDATE_PAYMENT_CATALOG',
      entityType: 'payment_method_catalog',
      entityId: id,
      details: updates,
      ipAddress: getClientIp(req),
    });

    res.json({ item: updated });
  } catch (error) {
    console.error('Error actualizando catálogo:', error);
    res.status(500).json({ error: 'No fue posible actualizar la forma de pago.' });
  }
});

/* ================= LOGO & REPORT SETTINGS ================= */

adminRouter.get('/settings', async (_req, res) => {
  try {
    const rows = await db.select().from(appSettings);
    const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    res.json({
      companyName: map['company_name'] || 'COPAQUES',
      reportTitle: map['report_title'] || 'INFORME DIARIO DE VENTAS',
      hasCustomLogo: Boolean(map['company_logo_base64']),
    });
  } catch (error) {
    console.error('Error leyendo configuración:', error);
    res.status(500).json({ error: 'No fue posible cargar la configuración.' });
  }
});

adminRouter.put('/settings', async (req: AuthRequest, res) => {
  try {
    const companyName = String(req.body?.companyName ?? '').trim().slice(0, 80);
    const reportTitle = String(req.body?.reportTitle ?? '').trim().slice(0, 100);

    if (companyName) {
      await db
        .insert(appSettings)
        .values({ key: 'company_name', value: companyName, updatedAt: new Date() })
        .onConflictDoUpdate({
          target: appSettings.key,
          set: { value: companyName, updatedAt: new Date() },
        });
    }
    if (reportTitle) {
      await db
        .insert(appSettings)
        .values({ key: 'report_title', value: reportTitle, updatedAt: new Date() })
        .onConflictDoUpdate({
          target: appSettings.key,
          set: { value: reportTitle, updatedAt: new Date() },
        });
    }

    await recordAuditLog({
      actorUserId: req.user!.id,
      actorUsername: req.user!.username,
      actorRole: req.user!.role,
      action: 'UPDATE_SETTINGS',
      entityType: 'app_settings',
      details: { companyName, reportTitle },
      ipAddress: getClientIp(req),
    });

    res.json({ ok: true });
  } catch (error) {
    console.error('Error guardando configuración:', error);
    res.status(500).json({ error: 'No fue posible guardar la configuración.' });
  }
});

adminRouter.post(
  '/logo',
  (req, res, next) => {
    logoUpload.single('logo')(req, res, (err) => {
      if (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Logo inválido.' });
        return;
      }
      next();
    });
  },
  async (req: AuthRequest, res) => {
    try {
      if (!req.file) {
        res.status(400).json({ error: 'Selecciona una imagen PNG o JPG.' });
        return;
      }

      const b64 = req.file.buffer.toString('base64');
      await db
        .insert(appSettings)
        .values({ key: 'company_logo_base64', value: b64, updatedAt: new Date() })
        .onConflictDoUpdate({
          target: appSettings.key,
          set: { value: b64, updatedAt: new Date() },
        });
      await db
        .insert(appSettings)
        .values({ key: 'company_logo_mime', value: req.file.mimetype, updatedAt: new Date() })
        .onConflictDoUpdate({
          target: appSettings.key,
          set: { value: req.file.mimetype, updatedAt: new Date() },
        });

      await recordAuditLog({
        actorUserId: req.user!.id,
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        action: 'UPDATE_LOGO',
        entityType: 'app_settings',
        details: { filename: req.file.originalname, bytes: req.file.size },
        ipAddress: getClientIp(req),
      });

      res.json({ ok: true });
    } catch (error) {
      console.error('Error subiendo logo:', error);
      res.status(500).json({ error: 'No fue posible guardar el logo.' });
    }
  },
);

/* ================= BACKUP EXPORTS (DEVELOPER ONLY) ================= */

adminRouter.get('/backup', async (req: AuthRequest, res) => {
  try {
    const rawFormat = String(req.query['format'] ?? 'xlsx').toLowerCase();
    const format: 'xlsx' | 'csv' | 'zip' =
      rawFormat === 'csv' ? 'csv' : rawFormat === 'zip' ? 'zip' : 'xlsx';
    const branchId = Number(req.query['branchId']);
    const from = String(req.query['from'] ?? '').trim();
    const to = String(req.query['to'] ?? '').trim();

    const closureConditions = [isNull(dailyClosures.deletedAt)];
    if (Number.isInteger(branchId) && branchId > 0) {
      closureConditions.push(eq(dailyClosures.branchId, branchId));
    }
    if (from && isValidIsoDate(from)) {
      closureConditions.push(gte(dailyClosures.closureDate, from));
    }
    if (to && isValidIsoDate(to)) {
      closureConditions.push(lte(dailyClosures.closureDate, to));
    }

    const closureRows = await db
      .select({
        id: dailyClosures.id,
        sede: branches.name,
        fecha: dailyClosures.closureDate,
        estado_cierre: dailyClosures.status,
        estado_revision: dailyClosures.reviewStatus,
        responsable: dailyClosures.responsiblePerson,
        ventas_efectivo: dailyClosures.cashSales,
        ventas_tarjeta: dailyClosures.cardSales,
        total_ventas: dailyClosures.totalSales,
        recibos_efectivo: dailyClosures.cashReceiptsTotal,
        recibos_tarjeta: dailyClosures.cardReceiptsTotal,
        notas_credito: dailyClosures.cashCreditNotesTotal,
        pendiente_anterior: dailyClosures.previousPendingBalance,
        efectivo_a_consignar: dailyClosures.cashToConsign,
        consignado_celta: dailyClosures.consignedTotal,
        diferencia: dailyClosures.difference,
      })
      .from(dailyClosures)
      .innerJoin(branches, eq(dailyClosures.branchId, branches.id))
      .where(and(...closureConditions))
      .orderBy(desc(dailyClosures.closureDate));

    const closureIdSet = new Set(closureRows.map((c) => c.id));

    const [allInv, allRec, allNc, allCons] = await Promise.all([
      db.select().from(importedInvoices).where(isNull(importedInvoices.deletedAt)),
      db.select().from(cashReceipts).where(isNull(cashReceipts.deletedAt)),
      db.select().from(creditNotes).where(isNull(creditNotes.deletedAt)),
      db.select().from(consignments).where(isNull(consignments.deletedAt)),
    ]);

    const filterByClosure = <T extends { closureId: number }>(arr: T[]) =>
      arr.filter((item) => closureIdSet.has(item.closureId));

    const datasets = {
      closures: closureRows as unknown as Record<string, unknown>[],
      invoices: filterByClosure(allInv).map((i) => ({
        cuadre_id: i.closureId,
        comprobante: i.voucherType,
        numero: i.invoiceNumber,
        fecha: i.invoiceDate,
        cliente: i.customer,
        condicion_pago: i.paymentCondition,
        formas_pago: i.paymentMethodsRaw,
        valor_documento: i.documentAmount,
        efectivo: i.cashAmount,
        tarjeta: i.cardAmount,
        no_efectivo: i.nonCashAmount,
      })),
      receipts: filterByClosure(allRec).map((r) => ({
        cuadre_id: r.closureId,
        tipo: r.receiptType,
        numero: r.receiptNumber,
        valor: r.amount,
        nota: r.note,
      })),
      creditNotes: filterByClosure(allNc).map((n) => ({
        cuadre_id: n.closureId,
        numero: n.noteNumber,
        valor: n.amount,
        concepto: n.concept,
      })),
      consignments: filterByClosure(allCons).map((c) => ({
        cuadre_id: c.closureId,
        fecha: c.consignmentDate,
        destino: c.destination,
        valor: c.amount,
        referencia: c.reference,
      })),
    };

    const buffer =
      format === 'zip'
        ? await buildBackupZipBuffer(datasets)
        : buildBackupWorkbook(format, datasets);

    await recordAuditLog({
      actorUserId: req.user!.id,
      actorUsername: req.user!.username,
      actorRole: req.user!.role,
      action: 'DOWNLOAD_BACKUP',
      entityType: 'backup',
      branchId: Number.isInteger(branchId) && branchId > 0 ? branchId : null,
      details: { format, from, to, closureCount: closureRows.length },
      ipAddress: getClientIp(req),
    });

    const contentType =
      format === 'zip'
        ? 'application/zip'
        : format === 'csv'
          ? 'text/csv; charset=utf-8'
          : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    res.setHeader('Content-Type', contentType);
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="Respaldo_Copaques_${new Date().toISOString().slice(0, 10)}.${format}"`,
    );
    res.send(buffer);
  } catch (error) {
    console.error('Error generando respaldo:', error);
    res.status(500).json({ error: 'No fue posible generar la copia de respaldo.' });
  }
});

adminRouter.get('/project-zip', async (req: AuthRequest, res) => {
  try {
    const buffer = await buildProjectSourceZipBuffer();

    await recordAuditLog({
      actorUserId: req.user!.id,
      actorUsername: req.user!.username,
      actorRole: req.user!.role,
      action: 'DOWNLOAD_PROJECT_ZIP',
      entityType: 'backup',
      ipAddress: getClientIp(req),
    });

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="copaques-cuadre-caja-${new Date().toISOString().slice(0, 10)}.zip"`,
    );
    res.send(buffer);
  } catch (error) {
    console.error('Error generando ZIP del proyecto:', error);
    res.status(500).json({ error: 'No fue posible generar el archivo ZIP del proyecto.' });
  }
});

/* ================= SOFT DELETE, TRASH, RESTORE & PERMANENT PURGE ================= */

adminRouter.delete('/closures/:id', async (req: AuthRequest, res) => {
  try {
    const closureId = parsePositiveInt(req.params['id']);
    if (!closureId) {
      res.status(400).json({ error: 'Identificador de cuadre inválido.' });
      return;
    }
    const rows = await db
      .select()
      .from(dailyClosures)
      .where(eq(dailyClosures.id, closureId))
      .limit(1);

    if (rows.length === 0) {
      res.status(404).json({ error: 'Cuadre no encontrado.' });
      return;
    }

    await db
      .update(dailyClosures)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(eq(dailyClosures.id, closureId));

    // Recalculate subsequent days of this branch so carried-over pending balances stay exact
    await recalculateSubsequentClosures(rows[0].branchId, rows[0].closureDate);

    await recordAuditLog({
      actorUserId: req.user!.id,
      actorUsername: req.user!.username,
      actorRole: req.user!.role,
      action: 'SOFT_DELETE_CLOSURE',
      entityType: 'daily_closure',
      entityId: closureId,
      branchId: rows[0].branchId,
      details: { closureDate: rows[0].closureDate },
      ipAddress: getClientIp(req),
    });

    res.json({ ok: true });
  } catch (error) {
    console.error('Error eliminando cuadre:', error);
    res.status(500).json({ error: 'No fue posible eliminar el cuadre.' });
  }
});

adminRouter.get('/deleted', async (_req, res) => {
  try {
    const [delClosures, delUsers, delReceipts, delNotes, delConsignments] = await Promise.all([
      db
        .select({
          id: dailyClosures.id,
          label: dailyClosures.closureDate,
          branchName: branches.name,
          amount: dailyClosures.cashToConsign,
          deletedAt: dailyClosures.deletedAt,
        })
        .from(dailyClosures)
        .innerJoin(branches, eq(dailyClosures.branchId, branches.id))
        .where(isNotNull(dailyClosures.deletedAt))
        .orderBy(desc(dailyClosures.deletedAt)),
      db
        .select({
          id: users.id,
          username: users.username,
          fullName: users.fullName,
          role: users.role,
          deletedAt: users.deletedAt,
        })
        .from(users)
        .where(and(isNotNull(users.deletedAt), ne(users.role, 'developer')))
        .orderBy(desc(users.deletedAt)),
      db
        .select({
          id: cashReceipts.id,
          closureId: cashReceipts.closureId,
          receiptNumber: cashReceipts.receiptNumber,
          receiptType: cashReceipts.receiptType,
          amount: cashReceipts.amount,
          deletedAt: cashReceipts.deletedAt,
        })
        .from(cashReceipts)
        .where(isNotNull(cashReceipts.deletedAt))
        .orderBy(desc(cashReceipts.deletedAt))
        .limit(50),
      db
        .select({
          id: creditNotes.id,
          closureId: creditNotes.closureId,
          noteNumber: creditNotes.noteNumber,
          concept: creditNotes.concept,
          amount: creditNotes.amount,
          deletedAt: creditNotes.deletedAt,
        })
        .from(creditNotes)
        .where(isNotNull(creditNotes.deletedAt))
        .orderBy(desc(creditNotes.deletedAt))
        .limit(50),
      db
        .select({
          id: consignments.id,
          closureId: consignments.closureId,
          consignmentDate: consignments.consignmentDate,
          amount: consignments.amount,
          reference: consignments.reference,
          deletedAt: consignments.deletedAt,
        })
        .from(consignments)
        .where(isNotNull(consignments.deletedAt))
        .orderBy(desc(consignments.deletedAt))
        .limit(50),
    ]);

    res.json({
      closures: delClosures,
      users: delUsers,
      receipts: delReceipts,
      creditNotes: delNotes,
      consignments: delConsignments,
    });
  } catch (error) {
    console.error('Error listando eliminados:', error);
    res.status(500).json({ error: 'No fue posible consultar la papelera.' });
  }
});

adminRouter.post('/deleted/restore', async (req: AuthRequest, res) => {
  try {
    const entityType = String(req.body?.entityType ?? '');
    const id = Number(req.body?.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'ID inválido.' });
      return;
    }

    if (entityType === 'daily_closure') {
      await db
        .update(dailyClosures)
        .set({ deletedAt: null, updatedAt: new Date() })
        .where(eq(dailyClosures.id, id));
      await recalculateClosureAndCascade(id);
    } else if (entityType === 'user') {
      await db
        .update(users)
        .set({ deletedAt: null, isActive: true, updatedAt: new Date() })
        .where(eq(users.id, id));
    } else if (entityType === 'cash_receipt') {
      const [row] = await db
        .update(cashReceipts)
        .set({ deletedAt: null, updatedAt: new Date() })
        .where(eq(cashReceipts.id, id))
        .returning();
      if (row) await recalculateClosureAndCascade(row.closureId);
    } else if (entityType === 'credit_note') {
      const [row] = await db
        .update(creditNotes)
        .set({ deletedAt: null, updatedAt: new Date() })
        .where(eq(creditNotes.id, id))
        .returning();
      if (row) await recalculateClosureAndCascade(row.closureId);
    } else if (entityType === 'consignment') {
      const [row] = await db
        .update(consignments)
        .set({ deletedAt: null, updatedAt: new Date() })
        .where(eq(consignments.id, id))
        .returning();
      if (row) await recalculateClosureAndCascade(row.closureId);
    } else {
      res.status(400).json({ error: 'Tipo de registro inválido.' });
      return;
    }

    await recordAuditLog({
      actorUserId: req.user!.id,
      actorUsername: req.user!.username,
      actorRole: req.user!.role,
      action: 'RESTORE_DELETED',
      entityType,
      entityId: id,
      ipAddress: getClientIp(req),
    });

    res.json({ ok: true });
  } catch (error) {
    console.error('Error restaurando registro:', error);
    res.status(500).json({ error: 'No fue posible recuperar el registro.' });
  }
});

adminRouter.post('/deleted/purge', async (req: AuthRequest, res) => {
  try {
    const entityType = String(req.body?.entityType ?? '');
    const id = Number(req.body?.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'ID inválido.' });
      return;
    }

    if (entityType === 'daily_closure') {
      await db
        .delete(dailyClosures)
        .where(and(eq(dailyClosures.id, id), isNotNull(dailyClosures.deletedAt)));
    } else if (entityType === 'user') {
      await db
        .delete(users)
        .where(
          and(
            eq(users.id, id),
            isNotNull(users.deletedAt),
            ne(users.role, 'developer'),
          ),
        );
    } else if (entityType === 'cash_receipt') {
      await db
        .delete(cashReceipts)
        .where(and(eq(cashReceipts.id, id), isNotNull(cashReceipts.deletedAt)));
    } else if (entityType === 'credit_note') {
      await db
        .delete(creditNotes)
        .where(and(eq(creditNotes.id, id), isNotNull(creditNotes.deletedAt)));
    } else if (entityType === 'consignment') {
      await db
        .delete(consignments)
        .where(and(eq(consignments.id, id), isNotNull(consignments.deletedAt)));
    } else {
      res.status(400).json({ error: 'Tipo de registro inválido.' });
      return;
    }

    await recordAuditLog({
      actorUserId: req.user!.id,
      actorUsername: req.user!.username,
      actorRole: req.user!.role,
      action: 'PURGE_PERMANENTLY',
      entityType,
      entityId: id,
      ipAddress: getClientIp(req),
    });

    res.json({ ok: true });
  } catch (error) {
    console.error('Error borrando definitivamente:', error);
    res.status(500).json({ error: 'No fue posible borrar definitivamente el registro.' });
  }
});

/* ================= AUDIT LOGS (DEVELOPER ONLY) ================= */

adminRouter.get('/audit-logs', async (req, res) => {
  try {
    const limit = Math.min(250, Math.max(10, Number(req.query['limit']) || 100));
    const action = String(req.query['action'] ?? '').trim();
    const branchId = Number(req.query['branchId']);

    const conditions = [];
    if (action) {
      conditions.push(eq(auditLogs.action, action));
    }
    if (Number.isInteger(branchId) && branchId > 0) {
      conditions.push(eq(auditLogs.branchId, branchId));
    }

    const rows = await db
      .select({
        id: auditLogs.id,
        actorUsername: auditLogs.actorUsername,
        actorRole: auditLogs.actorRole,
        action: auditLogs.action,
        entityType: auditLogs.entityType,
        entityId: auditLogs.entityId,
        branchId: auditLogs.branchId,
        branchName: branches.name,
        detailsJson: auditLogs.detailsJson,
        ipAddress: auditLogs.ipAddress,
        createdAt: auditLogs.createdAt,
      })
      .from(auditLogs)
      .leftJoin(branches, eq(auditLogs.branchId, branches.id))
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(desc(auditLogs.createdAt))
      .limit(limit);

    res.json({ logs: rows });
  } catch (error) {
    console.error('Error consultando auditoría:', error);
    res.status(500).json({ error: 'No fue posible cargar el registro de auditoría.' });
  }
});
