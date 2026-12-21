import { and, desc, eq, gte, isNull, lte } from 'drizzle-orm';
import { Router } from 'express';
import multer from 'multer';
import path from 'path';
import { db } from '../../db/index.ts';
import {
  branches,
  cashReceipts,
  closureComments,
  consignments,
  creditNotes,
  dailyClosures,
  erpImportFiles,
  importedInvoices,
  paymentMethodCatalog,
  type BranchColumnMapping,
} from '../../db/schema.ts';
import { parseErpWorkbook } from '../../core/excelParser.ts';
import { getTodayBogota, isValidIsoDate, parseColombianNumber } from '../../core/formatters.ts';
import {
  resolveMixedPaymentInvoice,
  type PaymentCatalogEntry,
} from '../../core/paymentClassifier.ts';
import {
  canAccessBranch,
  getClientIp,
  recordAuditLog,
  requireAuth,
  requireRole,
  type AuthRequest,
} from '../auth.ts';
import {
  ClosureDeletedError,
  getClosureFullDetail,
  getOrCreateDailyClosure,
  recalculateClosureAndCascade,
} from '../closureService.ts';
import { analyzeClosuresWithGemini } from '../geminiService.ts';
import { generateDailyReportPdf } from '../pdfGenerator.ts';

export const closureRouter = Router();

const ALLOWED_EXTENSIONS = new Set(['.xls', '.xlsx', '.csv']);
const MAX_UPLOAD_BYTES = 15 * 1024 * 1024; // 15 MB

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!ALLOWED_EXTENSIONS.has(ext)) {
      cb(new Error('Formato no permitido. Sube un archivo .xls, .xlsx o .csv.'));
      return;
    }
    cb(null, true);
  },
});

function parsePositiveInt(raw: unknown): number | null {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

async function loadClosureWithAuth(req: AuthRequest, closureIdRaw: unknown) {
  const closureId = parsePositiveInt(closureIdRaw);
  if (!closureId) {
    return { errorStatus: 400, errorMsg: 'Identificador de cuadre inválido.', closure: null };
  }

  const rows = await db
    .select()
    .from(dailyClosures)
    .where(and(eq(dailyClosures.id, closureId), isNull(dailyClosures.deletedAt)))
    .limit(1);

  if (rows.length === 0) {
    return { errorStatus: 404, errorMsg: 'Cuadre diario no encontrado.', closure: null };
  }

  const closure = rows[0];
  if (!canAccessBranch(req.user!, closure.branchId)) {
    return {
      errorStatus: 403,
      errorMsg: 'No tienes permiso para acceder a esta sede.',
      closure: null,
    };
  }

  return { errorStatus: 200, errorMsg: null, closure };
}

/**
 * GET /api/closures/daily?branchId=&date=YYYY-MM-DD
 */
closureRouter.get('/daily', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = req.user!;
    const dateParam = String(req.query['date'] ?? '').trim() || getTodayBogota();
    if (!isValidIsoDate(dateParam)) {
      res.status(400).json({ error: 'Formato de fecha inválido (usa AAAA-MM-DD).' });
      return;
    }

    let branchId = Number(req.query['branchId']);
    if (user.role === 'cashier') {
      if (!user.branchId) {
        res.status(403).json({ error: 'Tu usuario cajero no tiene una sede asignada.' });
        return;
      }
      branchId = user.branchId;
    } else if (!Number.isInteger(branchId) || branchId <= 0) {
      const firstBranch = await db
        .select({ id: branches.id })
        .from(branches)
        .where(and(eq(branches.isActive, true), isNull(branches.deletedAt)))
        .limit(1);
      if (firstBranch.length === 0) {
        res.status(404).json({ error: 'No hay sedes configuradas.' });
        return;
      }
      branchId = firstBranch[0].id;
    }

    if (!canAccessBranch(user, branchId)) {
      res.status(403).json({ error: 'No tienes acceso a la sede solicitada.' });
      return;
    }

    const closure = await getOrCreateDailyClosure(branchId, dateParam);
    const detail = await getClosureFullDetail(closure.id, user.role);
    res.json(detail);
  } catch (error) {
    if (error instanceof ClosureDeletedError) {
      res.status(error.status).json({ error: error.message });
      return;
    }
    console.error('Error cargando cuadre del día:', error);
    const msg = error instanceof Error ? error.message : 'No fue posible cargar el cuadre del día.';
    res.status(500).json({ error: msg });
  }
});

/**
 * GET /api/closures/history?branchId=&from=&to=&status=&reviewStatus=
 */
closureRouter.get('/history', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = req.user!;
    const from = String(req.query['from'] ?? '').trim();
    const to = String(req.query['to'] ?? '').trim();
    const status = String(req.query['status'] ?? '').trim();
    const reviewStatus = String(req.query['reviewStatus'] ?? '').trim();

    let branchId = Number(req.query['branchId']);
    if (user.role === 'cashier') {
      if (!user.branchId) {
        res.status(403).json({ error: 'Usuario sin sede asignada.' });
        return;
      }
      branchId = user.branchId;
    }

    const conditions = [isNull(dailyClosures.deletedAt)];
    if (Number.isInteger(branchId) && branchId > 0) {
      if (!canAccessBranch(user, branchId)) {
        res.status(403).json({ error: 'No tienes acceso a esta sede.' });
        return;
      }
      conditions.push(eq(dailyClosures.branchId, branchId));
    }
    if (from && isValidIsoDate(from)) {
      conditions.push(gte(dailyClosures.closureDate, from));
    }
    if (to && isValidIsoDate(to)) {
      conditions.push(lte(dailyClosures.closureDate, to));
    }
    if (status === 'open' || status === 'closed') {
      conditions.push(eq(dailyClosures.status, status));
    }
    if (
      reviewStatus === 'pending_review' ||
      reviewStatus === 'approved' ||
      reviewStatus === 'returned'
    ) {
      conditions.push(eq(dailyClosures.reviewStatus, reviewStatus));
    }

    const rows = await db
      .select({
        id: dailyClosures.id,
        branchId: dailyClosures.branchId,
        branchName: branches.name,
        closureDate: dailyClosures.closureDate,
        status: dailyClosures.status,
        reviewStatus: dailyClosures.reviewStatus,
        responsiblePerson: dailyClosures.responsiblePerson,
        cashSales: dailyClosures.cashSales,
        cardSales: dailyClosures.cardSales,
        totalSales: dailyClosures.totalSales,
        cashReceiptsTotal: dailyClosures.cashReceiptsTotal,
        cashCreditNotesTotal: dailyClosures.cashCreditNotesTotal,
        previousPendingBalance: dailyClosures.previousPendingBalance,
        cashToConsign: dailyClosures.cashToConsign,
        consignedTotal: dailyClosures.consignedTotal,
        difference: dailyClosures.difference,
        differenceStatus: dailyClosures.differenceStatus,
        closedAt: dailyClosures.closedAt,
        reviewedAt: dailyClosures.reviewedAt,
      })
      .from(dailyClosures)
      .innerJoin(branches, eq(dailyClosures.branchId, branches.id))
      .where(and(...conditions))
      .orderBy(desc(dailyClosures.closureDate), desc(dailyClosures.id))
      .limit(180);

    res.json({ items: rows });
  } catch (error) {
    console.error('Error cargando historial:', error);
    res.status(500).json({ error: 'No fue posible consultar el historial.' });
  }
});

/**
 * POST /api/closures/:id/import
 * Imports ERP Excel/CSV file, preserves existing mixed allocations on re-import,
 * flags missing invoices without deleting them, and saves original file in PostgreSQL.
 */
closureRouter.post(
  '/:id/import',
  requireAuth,
  (req, res, next) => {
    upload.single('file')(req, res, (err) => {
      if (err) {
        const message =
          err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE'
            ? 'El archivo supera el tamaño máximo permitido de 15 MB.'
            : err instanceof Error
              ? err.message
              : 'Error al subir el archivo.';
        res.status(400).json({ error: message });
        return;
      }
      next();
    });
  },
  async (req: AuthRequest, res) => {
    try {
      const { errorStatus, errorMsg, closure } = await loadClosureWithAuth(req, req.params['id']);
      if (!closure) {
        res.status(errorStatus).json({ error: errorMsg });
        return;
      }

      if (req.user!.role === 'reviewer') {
        res.status(403).json({
          error: 'El receptor solo puede revisar, comentar o devolver cuadres.',
        });
        return;
      }

      if (closure.status === 'closed') {
        res.status(400).json({
          error: 'El día está cerrado. Reábrelo primero para importar un nuevo archivo.',
        });
        return;
      }

      if (!req.file) {
        res.status(400).json({ error: 'Debes seleccionar un archivo .xls, .xlsx o .csv.' });
        return;
      }

      const [branch] = await db
        .select()
        .from(branches)
        .where(eq(branches.id, closure.branchId))
        .limit(1);

      if (!branch) {
        res.status(404).json({ error: 'Sede no encontrada.' });
        return;
      }

      let manualMapping: BranchColumnMapping | null = null;
      if (req.body?.manualMapping) {
        try {
          manualMapping = JSON.parse(String(req.body.manualMapping)) as BranchColumnMapping;
        } catch {
          res.status(400).json({ error: 'El mapeo de columnas enviado es inválido.' });
          return;
        }
      }

      const confirmWarehouseMismatch =
        req.body?.confirmWarehouseMismatch === 'true' ||
        req.body?.confirmWarehouseMismatch === true;

      const catalogRows = await db
        .select()
        .from(paymentMethodCatalog)
        .where(eq(paymentMethodCatalog.isActive, true));

      const catalog: PaymentCatalogEntry[] = catalogRows.map((c) => ({
        code: c.code,
        label: c.label,
        category: c.category as 'cash' | 'card' | 'non_cash',
        isActive: c.isActive,
      }));

      let parseResult;
      try {
        parseResult = parseErpWorkbook(req.file.buffer, {
          targetDate: closure.closureDate,
          expectedWarehouse: branch.erpWarehouseName,
          confirmWarehouseMismatch,
          savedMapping: branch.columnMappingJson ?? null,
          manualMapping,
          catalog,
        });
      } catch (parseErr) {
        res.status(400).json({
          error:
            parseErr instanceof Error
              ? parseErr.message
              : 'El archivo Excel/CSV no se pudo leer. Verifica que no esté dañado.',
        });
        return;
      }

      if (parseResult.needsColumnMapping) {
        res.status(422).json({
          needsColumnMapping: true,
          missingRequiredFields: parseResult.missingRequiredFields,
          detectedHeaders: parseResult.detectedHeaders,
          resolvedMapping: parseResult.resolvedMapping,
          message:
            'No reconocimos todas las columnas obligatorias. Confirma qué columna corresponde a cada campo.',
        });
        return;
      }

      if (parseResult.needsWarehouseConfirmation) {
        res.status(409).json({
          needsWarehouseConfirmation: true,
          detectedWarehouses: parseResult.detectedWarehouses,
          expectedWarehouse: parseResult.expectedWarehouse,
          message: `La bodega del archivo (${parseResult.detectedWarehouses?.join(', ')}) no coincide con la bodega configurada para ${branch.name} (${parseResult.expectedWarehouse}). Confirma si deseas continuar.`,
        });
        return;
      }

      // Perform the full ERP import atomically inside a transaction so partial failures never corrupt totals.
      // Never steal invoices already belonging to another active day's closure of the same branch.
      const txResult = await db.transaction(async (tx) => {
        // Save manual mapping for this branch if the cashier confirmed columns
        if (manualMapping) {
          await tx
            .update(branches)
            .set({
              columnMappingJson: parseResult.resolvedMapping,
              updatedAt: new Date(),
            })
            .where(eq(branches.id, branch.id));
        }

        // Store original ERP file inside PostgreSQL (Railway-safe, no ephemeral disk!)
        const [importRecord] = await tx
          .insert(erpImportFiles)
          .values({
            closureId: closure.id,
            branchId: branch.id,
            uploadedById: req.user!.id,
            originalFilename: req.file!.originalname.slice(0, 255),
            mimeType: req.file!.mimetype || 'application/octet-stream',
            fileSizeBytes: req.file!.size,
            fileContentBase64: req.file!.buffer.toString('base64'),
            totalRows: parseResult.totalRowsRead,
            importedCount: parseResult.importedInvoices.length,
            ignoredConditionCount: parseResult.ignoredConditionCount,
            ignoredDateCount: parseResult.ignoredDateCount,
            unrecognizedPaymentCodesJson: parseResult.unrecognizedPaymentCodes,
            warehouseMismatchConfirmed: confirmWarehouseMismatch,
          })
          .returning();

        // Load existing invoices for this closure to detect missing ones & preserve mixed splits
        const existingClosureInvoices = await tx
          .select()
          .from(importedInvoices)
          .where(and(eq(importedInvoices.closureId, closure.id), isNull(importedInvoices.deletedAt)));

        const incomingKeySet = new Set<string>();
        let importedActualCount = 0;
        let skippedOtherDayCount = 0;
        const skippedOtherDaySamples: string[] = [];

        for (const inv of parseResult.importedInvoices) {
          const dedupKey = `${inv.voucherType}::${inv.invoiceNumber}`;

          // Check existing invoice by unique branch key (branchId, voucherType, invoiceNumber)
          const existingRows = await tx
            .select({
              invoice: importedInvoices,
              parentDeletedAt: dailyClosures.deletedAt,
              parentDate: dailyClosures.closureDate,
            })
            .from(importedInvoices)
            .innerJoin(dailyClosures, eq(importedInvoices.closureId, dailyClosures.id))
            .where(
              and(
                eq(importedInvoices.branchId, branch.id),
                eq(importedInvoices.voucherType, inv.voucherType),
                eq(importedInvoices.invoiceNumber, inv.invoiceNumber),
              ),
            )
            .limit(1);

          if (existingRows.length > 0) {
            const prev = existingRows[0].invoice;
            const belongsToAnotherActiveClosure =
              prev.closureId !== closure.id &&
              prev.deletedAt === null &&
              existingRows[0].parentDeletedAt === null;

            if (belongsToAnotherActiveClosure) {
              skippedOtherDayCount++;
              if (skippedOtherDaySamples.length < 5) {
                const label = inv.voucherType
                  ? `${inv.voucherType}-${inv.invoiceNumber}`
                  : inv.invoiceNumber;
                skippedOtherDaySamples.push(`${label} (${existingRows[0].parentDate})`);
              }
              continue;
            }

            incomingKeySet.add(dedupKey);
            importedActualCount++;

            // Preserve cashier's mixed-payment split if already resolved and amount/payment string stayed the same
            const preserveMixed =
              prev.closureId === closure.id &&
              prev.isMixed &&
              prev.mixedResolved &&
              inv.isMixed &&
              Number(prev.documentAmount) === inv.documentAmount &&
              prev.paymentMethodsRaw === inv.paymentMethodsRaw;

            await tx
              .update(importedInvoices)
              .set({
                closureId: closure.id,
                invoiceDate: inv.invoiceDate,
                warehouse: inv.warehouse,
                customer: inv.customer,
                seller: inv.seller,
                creatorUser: inv.creatorUser,
                paymentCondition: inv.paymentCondition,
                paymentMethodsRaw: inv.paymentMethodsRaw,
                parsedMethodsJson: inv.parsedMethods,
                comment: inv.comment,
                documentAmount: inv.documentAmount,
                isMixed: inv.isMixed,
                mixedResolved: preserveMixed ? true : inv.mixedResolved,
                cashAmount: preserveMixed ? prev.cashAmount : inv.cashAmount,
                cardAmount: preserveMixed ? prev.cardAmount : inv.cardAmount,
                nonCashAmount: preserveMixed ? prev.nonCashAmount : inv.nonCashAmount,
                mixedAllocationsJson: preserveMixed
                  ? prev.mixedAllocationsJson
                  : inv.allocations,
                missingInLastImport: false,
                lastImportId: importRecord.id,
                deletedAt: null,
                updatedAt: new Date(),
              })
              .where(eq(importedInvoices.id, prev.id));
          } else {
            incomingKeySet.add(dedupKey);
            importedActualCount++;

            await tx.insert(importedInvoices).values({
              closureId: closure.id,
              branchId: branch.id,
              voucherType: inv.voucherType,
              invoiceNumber: inv.invoiceNumber,
              invoiceDate: inv.invoiceDate,
              warehouse: inv.warehouse,
              customer: inv.customer,
              seller: inv.seller,
              creatorUser: inv.creatorUser,
              paymentCondition: inv.paymentCondition,
              paymentMethodsRaw: inv.paymentMethodsRaw,
              parsedMethodsJson: inv.parsedMethods,
              comment: inv.comment,
              documentAmount: inv.documentAmount,
              isMixed: inv.isMixed,
              mixedResolved: inv.mixedResolved,
              cashAmount: inv.cashAmount,
              cardAmount: inv.cardAmount,
              nonCashAmount: inv.nonCashAmount,
              mixedAllocationsJson: inv.allocations,
              missingInLastImport: false,
              lastImportId: importRecord.id,
            });
          }
        }

        // Mark previously imported invoices in this closure that are absent in this upload (never delete them!)
        let missingCount = 0;
        for (const prev of existingClosureInvoices) {
          const prevKey = `${prev.voucherType}::${prev.invoiceNumber}`;
          if (!incomingKeySet.has(prevKey)) {
            missingCount++;
            await tx
              .update(importedInvoices)
              .set({ missingInLastImport: true, updatedAt: new Date() })
              .where(eq(importedInvoices.id, prev.id));
          }
        }

        if (missingCount > 0 || importedActualCount !== parseResult.importedInvoices.length) {
          await tx
            .update(erpImportFiles)
            .set({
              importedCount: importedActualCount,
              missingFromPreviousCount: missingCount,
            })
            .where(eq(erpImportFiles.id, importRecord.id));
        }

        return {
          importedActualCount,
          missingCount,
          skippedOtherDayCount,
          skippedOtherDaySamples,
        };
      });

      await recalculateClosureAndCascade(closure.id);

      await recordAuditLog({
        actorUserId: req.user!.id,
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        action: 'IMPORT_ERP_FILE',
        entityType: 'daily_closure',
        entityId: closure.id,
        branchId: branch.id,
        details: {
          filename: req.file.originalname,
          totalRows: parseResult.totalRowsRead,
          importedCount: txResult.importedActualCount,
          ignoredConditionCount: parseResult.ignoredConditionCount,
          ignoredDateCount: parseResult.ignoredDateCount,
          missingCount: txResult.missingCount,
          skippedOtherDayCount: txResult.skippedOtherDayCount,
          duplicateInFileCount: parseResult.duplicateInFileCount ?? 0,
          unrecognizedPaymentCodes: parseResult.unrecognizedPaymentCodes,
        },
        ipAddress: getClientIp(req),
      });

      const detail = await getClosureFullDetail(closure.id, req.user!.role);
      res.json({
        detail,
        importSummary: {
          filename: req.file.originalname,
          totalRows: parseResult.totalRowsRead,
          importedCount: txResult.importedActualCount,
          ignoredConditionCount: parseResult.ignoredConditionCount,
          ignoredDateCount: parseResult.ignoredDateCount,
          missingFromPreviousCount: txResult.missingCount,
          skippedOtherDayCount: txResult.skippedOtherDayCount,
          skippedOtherDaySamples: txResult.skippedOtherDaySamples,
          duplicateInFileCount: parseResult.duplicateInFileCount ?? 0,
          unrecognizedPaymentCodes: parseResult.unrecognizedPaymentCodes,
        },
      });
    } catch (error) {
      console.error('Error importando archivo del ERP:', error);
      res.status(500).json({ error: 'No fue posible procesar el archivo del ERP.' });
    }
  },
);

/**
 * PUT /api/closures/:id/invoices/:invoiceId/mixed
 * Saves mixed-payment split for a single invoice.
 */
closureRouter.put('/:id/invoices/:invoiceId/mixed', requireAuth, async (req: AuthRequest, res) => {
  try {
    const invoiceId = parsePositiveInt(req.params['invoiceId']);
    if (!invoiceId) {
      res.status(400).json({ error: 'Identificador de factura inválido.' });
      return;
    }
    const { errorStatus, errorMsg, closure } = await loadClosureWithAuth(req, req.params['id']);
    if (!closure) {
      res.status(errorStatus).json({ error: errorMsg });
      return;
    }

    if (req.user!.role === 'reviewer') {
      res.status(403).json({ error: 'El receptor no puede modificar pagos mixtos.' });
      return;
    }

    if (closure.status === 'closed') {
      res.status(400).json({ error: 'Reabre el día antes de modificar pagos mixtos.' });
      return;
    }

    const invRows = await db
      .select()
      .from(importedInvoices)
      .where(
        and(
          eq(importedInvoices.id, invoiceId),
          eq(importedInvoices.closureId, closure.id),
          isNull(importedInvoices.deletedAt),
        ),
      )
      .limit(1);

    if (invRows.length === 0) {
      res.status(404).json({ error: 'Factura no encontrada en este cuadre.' });
      return;
    }

    const invoice = invRows[0];
    const enteredRaw = Array.isArray(req.body?.enteredAmounts) ? req.body.enteredAmounts : [];
    const enteredAmounts = enteredRaw.map((item: { index: unknown; amount: unknown }) => ({
      index: Number(item.index),
      amount: parseColombianNumber(item.amount) ?? -1,
    }));

    const resolved = resolveMixedPaymentInvoice({
      documentAmount: Number(invoice.documentAmount),
      methods: invoice.parsedMethodsJson ?? [],
      enteredAmounts,
    });

    if (!resolved.valid) {
      res.status(400).json({ error: resolved.error || 'Valores inválidos para factura mixta.' });
      return;
    }

    await db
      .update(importedInvoices)
      .set({
        mixedResolved: true,
        cashAmount: resolved.cashAmount,
        cardAmount: resolved.cardAmount,
        nonCashAmount: resolved.nonCashAmount,
        mixedAllocationsJson: resolved.allocations,
        updatedAt: new Date(),
      })
      .where(eq(importedInvoices.id, invoice.id));

    await recalculateClosureAndCascade(closure.id);

    await recordAuditLog({
      actorUserId: req.user!.id,
      actorUsername: req.user!.username,
      actorRole: req.user!.role,
      action: 'RESOLVE_MIXED_INVOICE',
      entityType: 'imported_invoice',
      entityId: invoice.id,
      branchId: closure.branchId,
      details: {
        invoiceNumber: invoice.invoiceNumber,
        documentAmount: Number(invoice.documentAmount),
        cashAmount: resolved.cashAmount,
        cardAmount: resolved.cardAmount,
        nonCashAmount: resolved.nonCashAmount,
      },
      ipAddress: getClientIp(req),
    });

    const detail = await getClosureFullDetail(closure.id, req.user!.role);
    res.json(detail);
  } catch (error) {
    console.error('Error guardando pago mixto:', error);
    res.status(500).json({ error: 'No fue posible guardar la distribución del pago mixto.' });
  }
});

/**
 * Manual entries: Cash Receipts (Recibos de Caja)
 */
closureRouter.post('/:id/receipts', requireAuth, async (req: AuthRequest, res) => {
  try {
    const { errorStatus, errorMsg, closure } = await loadClosureWithAuth(req, req.params['id']);
    if (!closure) {
      res.status(errorStatus).json({ error: errorMsg });
      return;
    }
    if (req.user!.role === 'reviewer') {
      res.status(403).json({ error: 'El receptor no puede registrar recibos de caja.' });
      return;
    }
    if (closure.status === 'closed') {
      res.status(400).json({ error: 'El día está cerrado. Reábrelo para registrar recibos.' });
      return;
    }

    const receiptType = req.body?.receiptType === 'card' ? 'card' : 'cash';
    const receiptNumber = String(req.body?.receiptNumber ?? '').trim().slice(0, 60);
    const amount = parseColombianNumber(req.body?.amount);
    const note = String(req.body?.note ?? '').trim().slice(0, 200);

    if (!receiptNumber) {
      res.status(400).json({ error: 'Ingresa el número del recibo de caja.' });
      return;
    }
    if (amount === null || amount <= 0) {
      res.status(400).json({ error: 'Ingresa un valor válido mayor a cero.' });
      return;
    }

    const [created] = await db
      .insert(cashReceipts)
      .values({
        closureId: closure.id,
        branchId: closure.branchId,
        receiptType,
        receiptNumber,
        amount,
        note,
        createdById: req.user!.id,
      })
      .returning();

    await recalculateClosureAndCascade(closure.id);

    await recordAuditLog({
      actorUserId: req.user!.id,
      actorUsername: req.user!.username,
      actorRole: req.user!.role,
      action: 'ADD_CASH_RECEIPT',
      entityType: 'cash_receipt',
      entityId: created.id,
      branchId: closure.branchId,
      details: { receiptType, receiptNumber, amount },
      ipAddress: getClientIp(req),
    });

    const detail = await getClosureFullDetail(closure.id, req.user!.role);
    res.status(201).json(detail);
  } catch (error) {
    console.error('Error registrando recibo de caja:', error);
    res.status(500).json({ error: 'No fue posible registrar el recibo de caja.' });
  }
});

closureRouter.delete('/:id/receipts/:receiptId', requireAuth, async (req: AuthRequest, res) => {
  try {
    const receiptId = parsePositiveInt(req.params['receiptId']);
    if (!receiptId) {
      res.status(400).json({ error: 'Identificador de recibo inválido.' });
      return;
    }
    const { errorStatus, errorMsg, closure } = await loadClosureWithAuth(req, req.params['id']);
    if (!closure) {
      res.status(errorStatus).json({ error: errorMsg });
      return;
    }
    if (req.user!.role === 'reviewer') {
      res.status(403).json({ error: 'El receptor no puede eliminar registros.' });
      return;
    }
    if (closure.status === 'closed' && req.user!.role !== 'developer') {
      res.status(400).json({ error: 'Reabre el día para modificar recibos de caja.' });
      return;
    }

    await db
      .update(cashReceipts)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(cashReceipts.id, receiptId), eq(cashReceipts.closureId, closure.id)));

    await recalculateClosureAndCascade(closure.id);

    await recordAuditLog({
      actorUserId: req.user!.id,
      actorUsername: req.user!.username,
      actorRole: req.user!.role,
      action: 'SOFT_DELETE_CASH_RECEIPT',
      entityType: 'cash_receipt',
      entityId: receiptId,
      branchId: closure.branchId,
      ipAddress: getClientIp(req),
    });

    const detail = await getClosureFullDetail(closure.id, req.user!.role);
    res.json(detail);
  } catch (error) {
    console.error('Error eliminando recibo:', error);
    res.status(500).json({ error: 'No fue posible quitar el recibo.' });
  }
});

/**
 * Manual entries: Credit Notes paid in Cash (Notas Crédito en Efectivo)
 */
closureRouter.post('/:id/credit-notes', requireAuth, async (req: AuthRequest, res) => {
  try {
    const { errorStatus, errorMsg, closure } = await loadClosureWithAuth(req, req.params['id']);
    if (!closure) {
      res.status(errorStatus).json({ error: errorMsg });
      return;
    }
    if (req.user!.role === 'reviewer') {
      res.status(403).json({ error: 'El receptor no puede registrar notas crédito.' });
      return;
    }
    if (closure.status === 'closed') {
      res.status(400).json({ error: 'El día está cerrado. Reábrelo para registrar notas crédito.' });
      return;
    }

    const noteNumber = String(req.body?.noteNumber ?? '').trim().slice(0, 60);
    const concept = String(req.body?.concept ?? '').trim().slice(0, 250);
    const amount = parseColombianNumber(req.body?.amount);

    if (!noteNumber || !concept) {
      res.status(400).json({ error: 'Ingresa el número y concepto de la nota crédito.' });
      return;
    }
    if (amount === null || amount <= 0) {
      res.status(400).json({ error: 'Ingresa un valor válido mayor a cero.' });
      return;
    }

    const [created] = await db
      .insert(creditNotes)
      .values({
        closureId: closure.id,
        branchId: closure.branchId,
        noteNumber,
        amount,
        concept,
        createdById: req.user!.id,
      })
      .returning();

    await recalculateClosureAndCascade(closure.id);

    await recordAuditLog({
      actorUserId: req.user!.id,
      actorUsername: req.user!.username,
      actorRole: req.user!.role,
      action: 'ADD_CREDIT_NOTE',
      entityType: 'credit_note',
      entityId: created.id,
      branchId: closure.branchId,
      details: { noteNumber, amount, concept },
      ipAddress: getClientIp(req),
    });

    const detail = await getClosureFullDetail(closure.id, req.user!.role);
    res.status(201).json(detail);
  } catch (error) {
    console.error('Error registrando nota crédito:', error);
    res.status(500).json({ error: 'No fue posible registrar la nota crédito.' });
  }
});

closureRouter.delete('/:id/credit-notes/:noteId', requireAuth, async (req: AuthRequest, res) => {
  try {
    const noteId = parsePositiveInt(req.params['noteId']);
    if (!noteId) {
      res.status(400).json({ error: 'Identificador de nota crédito inválido.' });
      return;
    }
    const { errorStatus, errorMsg, closure } = await loadClosureWithAuth(req, req.params['id']);
    if (!closure) {
      res.status(errorStatus).json({ error: errorMsg });
      return;
    }
    if (req.user!.role === 'reviewer') {
      res.status(403).json({ error: 'El receptor no puede eliminar registros.' });
      return;
    }
    if (closure.status === 'closed' && req.user!.role !== 'developer') {
      res.status(400).json({ error: 'Reabre el día para modificar notas crédito.' });
      return;
    }

    await db
      .update(creditNotes)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(creditNotes.id, noteId), eq(creditNotes.closureId, closure.id)));

    await recalculateClosureAndCascade(closure.id);

    await recordAuditLog({
      actorUserId: req.user!.id,
      actorUsername: req.user!.username,
      actorRole: req.user!.role,
      action: 'SOFT_DELETE_CREDIT_NOTE',
      entityType: 'credit_note',
      entityId: noteId,
      branchId: closure.branchId,
      ipAddress: getClientIp(req),
    });

    const detail = await getClosureFullDetail(closure.id, req.user!.role);
    res.json(detail);
  } catch (error) {
    console.error('Error eliminando nota crédito:', error);
    res.status(500).json({ error: 'No fue posible quitar la nota crédito.' });
  }
});

/**
 * Manual entries: Consignments to Celta
 */
closureRouter.post('/:id/consignments', requireAuth, async (req: AuthRequest, res) => {
  try {
    const { errorStatus, errorMsg, closure } = await loadClosureWithAuth(req, req.params['id']);
    if (!closure) {
      res.status(errorStatus).json({ error: errorMsg });
      return;
    }
    if (req.user!.role === 'reviewer') {
      res.status(403).json({ error: 'El receptor no puede registrar consignaciones.' });
      return;
    }
    if (closure.status === 'closed') {
      res.status(400).json({ error: 'El día está cerrado. Reábrelo para registrar consignaciones.' });
      return;
    }

    const consignmentDate = String(req.body?.consignmentDate ?? '').trim() || closure.closureDate;
    const amount = parseColombianNumber(req.body?.amount);
    const reference = String(req.body?.reference ?? '').trim().slice(0, 120);

    if (!isValidIsoDate(consignmentDate)) {
      res.status(400).json({ error: 'La fecha de consignación es inválida.' });
      return;
    }
    if (amount === null || amount <= 0) {
      res.status(400).json({ error: 'Ingresa un valor consignado mayor a cero.' });
      return;
    }

    const [created] = await db
      .insert(consignments)
      .values({
        closureId: closure.id,
        branchId: closure.branchId,
        consignmentDate,
        destination: 'Celta',
        amount,
        reference,
        createdById: req.user!.id,
      })
      .returning();

    await recalculateClosureAndCascade(closure.id);

    await recordAuditLog({
      actorUserId: req.user!.id,
      actorUsername: req.user!.username,
      actorRole: req.user!.role,
      action: 'ADD_CONSIGNMENT',
      entityType: 'consignment',
      entityId: created.id,
      branchId: closure.branchId,
      details: { consignmentDate, destination: 'Celta', amount, reference },
      ipAddress: getClientIp(req),
    });

    const detail = await getClosureFullDetail(closure.id, req.user!.role);
    res.status(201).json(detail);
  } catch (error) {
    console.error('Error registrando consignación:', error);
    res.status(500).json({ error: 'No fue posible registrar la consignación a Celta.' });
  }
});

closureRouter.delete(
  '/:id/consignments/:consignmentId',
  requireAuth,
  async (req: AuthRequest, res) => {
    try {
      const consignmentId = parsePositiveInt(req.params['consignmentId']);
      if (!consignmentId) {
        res.status(400).json({ error: 'Identificador de consignación inválido.' });
        return;
      }
      const { errorStatus, errorMsg, closure } = await loadClosureWithAuth(req, req.params['id']);
      if (!closure) {
        res.status(errorStatus).json({ error: errorMsg });
        return;
      }
      if (req.user!.role === 'reviewer') {
        res.status(403).json({ error: 'El receptor no puede eliminar registros.' });
        return;
      }
      if (closure.status === 'closed' && req.user!.role !== 'developer') {
        res.status(400).json({ error: 'Reabre el día para modificar consignaciones.' });
        return;
      }

      await db
        .update(consignments)
        .set({ deletedAt: new Date(), updatedAt: new Date() })
        .where(
          and(eq(consignments.id, consignmentId), eq(consignments.closureId, closure.id)),
        );

      await recalculateClosureAndCascade(closure.id);

      await recordAuditLog({
        actorUserId: req.user!.id,
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        action: 'SOFT_DELETE_CONSIGNMENT',
        entityType: 'consignment',
        entityId: consignmentId,
        branchId: closure.branchId,
        ipAddress: getClientIp(req),
      });

      const detail = await getClosureFullDetail(closure.id, req.user!.role);
      res.json(detail);
    } catch (error) {
      console.error('Error eliminando consignación:', error);
      res.status(500).json({ error: 'No fue posible quitar la consignación.' });
    }
  },
);

/**
 * Update responsible person
 */
closureRouter.put('/:id/responsible', requireAuth, async (req: AuthRequest, res) => {
  try {
    const { errorStatus, errorMsg, closure } = await loadClosureWithAuth(req, req.params['id']);
    if (!closure) {
      res.status(errorStatus).json({ error: errorMsg });
      return;
    }
    if (req.user!.role === 'reviewer') {
      res.status(403).json({ error: 'El receptor no puede editar la persona responsable.' });
      return;
    }
    if (closure.status === 'closed') {
      res.status(400).json({ error: 'Reabre el día para cambiar la persona responsable.' });
      return;
    }

    const responsiblePerson = String(req.body?.responsiblePerson ?? '').trim().slice(0, 120);

    await db
      .update(dailyClosures)
      .set({ responsiblePerson, updatedAt: new Date() })
      .where(eq(dailyClosures.id, closure.id));

    const detail = await getClosureFullDetail(closure.id, req.user!.role);
    res.json(detail);
  } catch (error) {
    console.error('Error guardando persona responsable:', error);
    res.status(500).json({ error: 'No fue posible guardar la persona responsable.' });
  }
});

/**
 * Comments thread
 */
closureRouter.post('/:id/comments', requireAuth, async (req: AuthRequest, res) => {
  try {
    const closureId = Number(req.params['id']);
    const { errorStatus, errorMsg, closure } = await loadClosureWithAuth(req, closureId);
    if (!closure) {
      res.status(errorStatus).json({ error: errorMsg });
      return;
    }

    const body = String(req.body?.body ?? '').trim();
    if (!body) {
      res.status(400).json({ error: 'Escribe un comentario antes de enviarlo.' });
      return;
    }

    await db.insert(closureComments).values({
      closureId: closure.id,
      authorId: req.user!.id,
      authorDisplayName: req.user!.fullName || req.user!.username,
      authorRole: req.user!.role,
      commentType: 'general',
      body: body.slice(0, 1000),
    });

    await recordAuditLog({
      actorUserId: req.user!.id,
      actorUsername: req.user!.username,
      actorRole: req.user!.role,
      action: 'ADD_COMMENT',
      entityType: 'daily_closure',
      entityId: closure.id,
      branchId: closure.branchId,
      details: { body: body.slice(0, 200) },
      ipAddress: getClientIp(req),
    });

    const detail = await getClosureFullDetail(closure.id, req.user!.role);
    res.status(201).json(detail);
  } catch (error) {
    console.error('Error guardando comentario:', error);
    res.status(500).json({ error: 'No fue posible publicar el comentario.' });
  }
});

/**
 * Close the day (Cashier / Developer)
 */
closureRouter.post('/:id/close', requireAuth, async (req: AuthRequest, res) => {
  try {
    const { errorStatus, errorMsg, closure } = await loadClosureWithAuth(req, req.params['id']);
    if (!closure) {
      res.status(errorStatus).json({ error: errorMsg });
      return;
    }
    if (req.user!.role === 'reviewer') {
      res.status(403).json({ error: 'El receptor no puede cerrar el día; usa Marcar Revisado o Devolver.' });
      return;
    }

    const responsiblePerson =
      String(req.body?.responsiblePerson ?? closure.responsiblePerson ?? '').trim().slice(0, 120);

    if (!responsiblePerson) {
      res.status(400).json({
        error: 'Indica el nombre de la persona responsable antes de cerrar el día.',
      });
      return;
    }

    const currentDetail = await getClosureFullDetail(closure.id, req.user!.role);
    if (!currentDetail.closure.canClose) {
      res.status(400).json({
        error: `Tienes ${currentDetail.closure.unresolvedMixedCount} factura(s) de pago mixto sin repartir. Resuélvelas antes de cerrar el día.`,
      });
      return;
    }

    await db
      .update(dailyClosures)
      .set({
        status: 'closed',
        reviewStatus: 'pending_review',
        responsiblePerson,
        closedAt: new Date(),
        closedById: req.user!.id,
        updatedAt: new Date(),
      })
      .where(eq(dailyClosures.id, closure.id));

    await recalculateClosureAndCascade(closure.id);

    await recordAuditLog({
      actorUserId: req.user!.id,
      actorUsername: req.user!.username,
      actorRole: req.user!.role,
      action: 'CLOSE_DAY',
      entityType: 'daily_closure',
      entityId: closure.id,
      branchId: closure.branchId,
      details: {
        closureDate: closure.closureDate,
        responsiblePerson,
        cashToConsign: currentDetail.closure.cashToConsign,
        consignedTotal: currentDetail.closure.consignedTotal,
        difference: currentDetail.closure.difference,
      },
      ipAddress: getClientIp(req),
    });

    const updated = await getClosureFullDetail(closure.id, req.user!.role);
    res.json(updated);
  } catch (error) {
    console.error('Error cerrando día:', error);
    res.status(500).json({ error: 'No fue posible cerrar el día.' });
  }
});

/**
 * Reopen a closed day (Cashier for own branch, Reviewer, or Developer)
 */
closureRouter.post('/:id/reopen', requireAuth, async (req: AuthRequest, res) => {
  try {
    const closureId = Number(req.params['id']);
    const { errorStatus, errorMsg, closure } = await loadClosureWithAuth(req, closureId);
    if (!closure) {
      res.status(errorStatus).json({ error: errorMsg });
      return;
    }

    const reason = String(req.body?.reason ?? '').trim();

    await db
      .update(dailyClosures)
      .set({
        status: 'open',
        reviewStatus: 'pending_review',
        reopenedAt: new Date(),
        reopenedById: req.user!.id,
        updatedAt: new Date(),
      })
      .where(eq(dailyClosures.id, closure.id));

    if (reason) {
      await db.insert(closureComments).values({
        closureId: closure.id,
        authorId: req.user!.id,
        authorDisplayName: req.user!.fullName || req.user!.username,
        authorRole: req.user!.role,
        commentType: 'reopen_note',
        body: reason.slice(0, 600),
      });
    }

    await recalculateClosureAndCascade(closure.id);

    await recordAuditLog({
      actorUserId: req.user!.id,
      actorUsername: req.user!.username,
      actorRole: req.user!.role,
      action: 'REOPEN_DAY',
      entityType: 'daily_closure',
      entityId: closure.id,
      branchId: closure.branchId,
      details: { closureDate: closure.closureDate, reason },
      ipAddress: getClientIp(req),
    });

    const updated = await getClosureFullDetail(closure.id, req.user!.role);
    res.json(updated);
  } catch (error) {
    console.error('Error reabriendo día:', error);
    res.status(500).json({ error: 'No fue posible reabrir el día.' });
  }
});

/**
 * Review a closure (Reviewer or Developer ONLY): approve or return with mandatory comment.
 */
closureRouter.post(
  '/:id/review',
  requireAuth,
  requireRole('reviewer', 'developer'),
  async (req: AuthRequest, res) => {
    try {
      const closureId = Number(req.params['id']);
      const { errorStatus, errorMsg, closure } = await loadClosureWithAuth(req, closureId);
      if (!closure) {
        res.status(errorStatus).json({ error: errorMsg });
        return;
      }

      const decision = req.body?.decision === 'returned' ? 'returned' : 'approved';
      const comment = String(req.body?.comment ?? '').trim();

      if (decision === 'returned' && !comment) {
        res.status(400).json({
          error: 'Debes escribir un comentario explicando los cambios solicitados al devolver el cuadre.',
        });
        return;
      }

      await db
        .update(dailyClosures)
        .set({
          reviewStatus: decision,
          // When returned for changes, reopen so cashier can correct and close again
          status: decision === 'returned' ? 'open' : closure.status,
          reviewedAt: new Date(),
          reviewedById: req.user!.id,
          updatedAt: new Date(),
        })
        .where(eq(dailyClosures.id, closure.id));

      if (comment) {
        await db.insert(closureComments).values({
          closureId: closure.id,
          authorId: req.user!.id,
          authorDisplayName: req.user!.fullName || req.user!.username,
          authorRole: req.user!.role,
          commentType: decision === 'returned' ? 'return_reason' : 'review_note',
          body: comment.slice(0, 1000),
        });
      }

      await recordAuditLog({
        actorUserId: req.user!.id,
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        action: decision === 'approved' ? 'REVIEW_APPROVE' : 'REVIEW_RETURN',
        entityType: 'daily_closure',
        entityId: closure.id,
        branchId: closure.branchId,
        details: { closureDate: closure.closureDate, comment },
        ipAddress: getClientIp(req),
      });

      const updated = await getClosureFullDetail(closure.id, req.user!.role);
      res.json(updated);
    } catch (error) {
      console.error('Error revisando cuadre:', error);
      res.status(500).json({ error: 'No fue posible guardar la revisión.' });
    }
  },
);

/**
 * GET /api/closures/:id/pdf
 * Downloads the Sika Center / Copaques styled daily sales report PDF.
 */
closureRouter.get('/:id/pdf', requireAuth, async (req: AuthRequest, res) => {
  try {
    const closureId = Number(req.params['id']);
    const { errorStatus, errorMsg, closure } = await loadClosureWithAuth(req, closureId);
    if (!closure) {
      res.status(errorStatus).json({ error: errorMsg });
      return;
    }

    const detail = await getClosureFullDetail(closure.id, req.user!.role);
    const pdfBuffer = await generateDailyReportPdf(detail);

    const safeBranchSlug = (detail.branch?.code || 'sede').replace(/[^a-z0-9_-]/gi, '');
    const filename = `Informe_Diario_${safeBranchSlug}_${detail.closure.closureDate}.pdf`;

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Content-Length', String(pdfBuffer.length));
    res.send(pdfBuffer);
  } catch (error) {
    console.error('Error generando PDF:', error);
    res.status(500).json({ error: 'No fue posible generar el informe PDF.' });
  }
});

/**
 * POST /api/closures/:id/insights
 * Generates Gemini structured operational findings from ALREADY-CALCULATED branch metrics.
 */
closureRouter.post('/:id/insights', requireAuth, async (req: AuthRequest, res) => {
  try {
    const closureId = Number(req.params['id']);
    const { errorStatus, errorMsg, closure } = await loadClosureWithAuth(req, closureId);
    if (!closure) {
      res.status(errorStatus).json({ error: errorMsg });
      return;
    }

    const [branch] = await db
      .select({ name: branches.name })
      .from(branches)
      .where(eq(branches.id, closure.branchId))
      .limit(1);

    const recentClosures = await db
      .select({
        date: dailyClosures.closureDate,
        status: dailyClosures.status,
        reviewStatus: dailyClosures.reviewStatus,
        cashSales: dailyClosures.cashSales,
        cardSales: dailyClosures.cardSales,
        totalSales: dailyClosures.totalSales,
        cashReceiptsTotal: dailyClosures.cashReceiptsTotal,
        cashCreditNotesTotal: dailyClosures.cashCreditNotesTotal,
        previousPendingBalance: dailyClosures.previousPendingBalance,
        cashToConsign: dailyClosures.cashToConsign,
        consignedTotal: dailyClosures.consignedTotal,
        difference: dailyClosures.difference,
        differenceStatus: dailyClosures.differenceStatus,
      })
      .from(dailyClosures)
      .where(
        and(
          eq(dailyClosures.branchId, closure.branchId),
          lte(dailyClosures.closureDate, closure.closureDate),
          isNull(dailyClosures.deletedAt),
        ),
      )
      .orderBy(desc(dailyClosures.closureDate))
      .limit(14);

    const result = await analyzeClosuresWithGemini({
      scope: 'branch',
      referenceDate: closure.closureDate,
      dataPayload: {
        branchName: branch?.name ?? 'Sede',
        recentDailyClosures: recentClosures,
      },
    });

    res.json(result);
  } catch (error) {
    console.error('Error en análisis Gemini de sede:', error);
    res.json({
      available: false,
      model: process.env['GEMINI_MODEL'] || 'gemini-helium',
      findings: [],
      errorMessage: 'No fue posible ejecutar el análisis de IA.',
    });
  }
});
