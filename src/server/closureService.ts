import { and, asc, desc, eq, gt, isNull, lt } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  branches,
  cashReceipts,
  closureComments,
  consignments,
  creditNotes,
  dailyClosures,
  erpImportFiles,
  importedInvoices,
  users,
} from '../db/schema.ts';
import { calculateDailyReconciliation } from '../core/reconciliation.ts';
import type { UserRole } from './auth.ts';

export class ClosureDeletedError extends Error {
  status = 409;
  constructor(message = 'Este cuadre fue eliminado y solo puede ser recuperado desde la papelera.') {
    super(message);
    this.name = 'ClosureDeletedError';
  }
}

/**
 * Computes the automatic carry-over pending balance for a branch on a given date:
 * - Looks up the most recent non-deleted closure strictly before targetDate.
 * - If found: carries forward max(0, previous.difference).
 * - If none found (first day of operation): uses branch.initialPendingBalance (set by developer).
 */
export async function computePreviousPendingForBranchDate(
  branchId: number,
  targetDate: string,
): Promise<number> {
  const prevRows = await db
    .select({
      difference: dailyClosures.difference,
    })
    .from(dailyClosures)
    .where(
      and(
        eq(dailyClosures.branchId, branchId),
        lt(dailyClosures.closureDate, targetDate),
        isNull(dailyClosures.deletedAt),
      ),
    )
    .orderBy(desc(dailyClosures.closureDate))
    .limit(1);

  if (prevRows.length > 0) {
    const prevDiff = Number(prevRows[0].difference ?? 0);
    return prevDiff > 0 ? prevDiff : 0;
  }

  const branchRows = await db
    .select({ initialPendingBalance: branches.initialPendingBalance })
    .from(branches)
    .where(eq(branches.id, branchId))
    .limit(1);

  return Math.max(0, Number(branchRows[0]?.initialPendingBalance ?? 0));
}

/**
 * Finds or creates a daily closure record for (branchId, closureDate).
 */
export async function getOrCreateDailyClosure(
  branchId: number,
  closureDate: string,
) {
  const existing = await db
    .select()
    .from(dailyClosures)
    .where(
      and(
        eq(dailyClosures.branchId, branchId),
        eq(dailyClosures.closureDate, closureDate),
      ),
    )
    .limit(1);

  if (existing.length > 0) {
    const row = existing[0];
    if (row.deletedAt) {
      throw new ClosureDeletedError();
    }
    return recalculateClosure(row.id);
  }

  const previousPendingBalance = await computePreviousPendingForBranchDate(
    branchId,
    closureDate,
  );

  const inserted = await db
    .insert(dailyClosures)
    .values({
      branchId,
      closureDate,
      status: 'open',
      reviewStatus: 'pending_review',
      previousPendingBalance,
      cashToConsign: previousPendingBalance,
      difference: previousPendingBalance,
      differenceStatus: previousPendingBalance > 0 ? 'pending' : 'balanced',
    })
    .onConflictDoNothing({
      target: [dailyClosures.branchId, dailyClosures.closureDate],
    })
    .returning();

  if (inserted.length > 0) {
    return inserted[0];
  }

  // Handle race condition
  const refetched = await db
    .select()
    .from(dailyClosures)
    .where(
      and(
        eq(dailyClosures.branchId, branchId),
        eq(dailyClosures.closureDate, closureDate),
      ),
    )
    .limit(1);

  return recalculateClosure(refetched[0].id);
}

/**
 * Recomputes deterministic totals for a closure from its active invoices, receipts,
 * credit notes, consignments, and prior pending balance.
 */
export async function recalculateClosure(closureId: number) {
  const closureRows = await db
    .select()
    .from(dailyClosures)
    .where(eq(dailyClosures.id, closureId))
    .limit(1);

  if (closureRows.length === 0) {
    throw new Error('Cuadre diario no encontrado.');
  }

  const closure = closureRows[0];

  const [invRows, recRows, ncRows, consRows, prevPending] = await Promise.all([
    db
      .select()
      .from(importedInvoices)
      .where(and(eq(importedInvoices.closureId, closureId), isNull(importedInvoices.deletedAt))),
    db
      .select()
      .from(cashReceipts)
      .where(and(eq(cashReceipts.closureId, closureId), isNull(cashReceipts.deletedAt))),
    db
      .select()
      .from(creditNotes)
      .where(and(eq(creditNotes.closureId, closureId), isNull(creditNotes.deletedAt))),
    db
      .select()
      .from(consignments)
      .where(and(eq(consignments.closureId, closureId), isNull(consignments.deletedAt))),
    computePreviousPendingForBranchDate(closure.branchId, closure.closureDate),
  ]);

  const calc = calculateDailyReconciliation({
    invoices: invRows.map((i) => ({
      cashAmount: Number(i.cashAmount),
      cardAmount: Number(i.cardAmount),
      nonCashAmount: Number(i.nonCashAmount),
      isMixed: i.isMixed,
      mixedResolved: i.mixedResolved,
      deletedAt: i.deletedAt,
    })),
    receipts: recRows.map((r) => ({
      receiptType: r.receiptType,
      amount: Number(r.amount),
      deletedAt: r.deletedAt,
    })),
    creditNotes: ncRows.map((n) => ({
      amount: Number(n.amount),
      deletedAt: n.deletedAt,
    })),
    consignments: consRows.map((c) => ({
      amount: Number(c.amount),
      deletedAt: c.deletedAt,
    })),
    previousPendingBalance: prevPending,
  });

  const [updated] = await db
    .update(dailyClosures)
    .set({
      cashSales: calc.cashSales,
      cardSales: calc.cardSales,
      totalSales: calc.totalSales,
      cashReceiptsTotal: calc.cashReceiptsTotal,
      cardReceiptsTotal: calc.cardReceiptsTotal,
      cashCreditNotesTotal: calc.cashCreditNotesTotal,
      previousPendingBalance: calc.previousPendingBalance,
      cashToConsign: calc.cashToConsign,
      consignedTotal: calc.consignedTotal,
      difference: calc.difference,
      differenceStatus: calc.differenceStatus,
      updatedAt: new Date(),
    })
    .where(eq(dailyClosures.id, closureId))
    .returning();

  return updated;
}

/**
 * Recalculates a closure AND cascades previousPendingBalance forward to any subsequent dates of the same branch.
 */
export async function recalculateClosureAndCascade(closureId: number) {
  const updated = await recalculateClosure(closureId);

  const subsequent = await db
    .select({ id: dailyClosures.id })
    .from(dailyClosures)
    .where(
      and(
        eq(dailyClosures.branchId, updated.branchId),
        gt(dailyClosures.closureDate, updated.closureDate),
        isNull(dailyClosures.deletedAt),
      ),
    )
    .orderBy(asc(dailyClosures.closureDate));

  for (const nextRow of subsequent) {
    await recalculateClosure(nextRow.id);
  }

  return updated;
}

/**
 * Recalculates all active closures strictly after `afterDate` for a branch (used after soft-deleting a closure).
 */
export async function recalculateSubsequentClosures(
  branchId: number,
  afterDate: string,
): Promise<void> {
  const subsequent = await db
    .select({ id: dailyClosures.id })
    .from(dailyClosures)
    .where(
      and(
        eq(dailyClosures.branchId, branchId),
        gt(dailyClosures.closureDate, afterDate),
        isNull(dailyClosures.deletedAt),
      ),
    )
    .orderBy(asc(dailyClosures.closureDate));

  for (const nextRow of subsequent) {
    await recalculateClosure(nextRow.id);
  }
}

/**
 * Returns full hydrated detail of a daily closure for UI or PDF generation.
 * Enforces developer anonymity for non-developer viewers.
 */
export async function getClosureFullDetail(closureId: number, viewerRole: UserRole) {
  const closure = await recalculateClosure(closureId);

  const [branchRows, invRows, recRows, ncRows, consRows, commentRows, importRows] =
    await Promise.all([
      db.select().from(branches).where(eq(branches.id, closure.branchId)).limit(1),
      db
        .select()
        .from(importedInvoices)
        .where(and(eq(importedInvoices.closureId, closureId), isNull(importedInvoices.deletedAt)))
        .orderBy(asc(importedInvoices.invoiceNumber)),
      db
        .select()
        .from(cashReceipts)
        .where(and(eq(cashReceipts.closureId, closureId), isNull(cashReceipts.deletedAt)))
        .orderBy(asc(cashReceipts.createdAt)),
      db
        .select()
        .from(creditNotes)
        .where(and(eq(creditNotes.closureId, closureId), isNull(creditNotes.deletedAt)))
        .orderBy(asc(creditNotes.createdAt)),
      db
        .select()
        .from(consignments)
        .where(and(eq(consignments.closureId, closureId), isNull(consignments.deletedAt)))
        .orderBy(asc(consignments.consignmentDate), asc(consignments.createdAt)),
      db
        .select()
        .from(closureComments)
        .where(and(eq(closureComments.closureId, closureId), isNull(closureComments.deletedAt)))
        .orderBy(asc(closureComments.createdAt)),
      db
        .select({
          id: erpImportFiles.id,
          originalFilename: erpImportFiles.originalFilename,
          fileSizeBytes: erpImportFiles.fileSizeBytes,
          totalRows: erpImportFiles.totalRows,
          importedCount: erpImportFiles.importedCount,
          ignoredConditionCount: erpImportFiles.ignoredConditionCount,
          ignoredDateCount: erpImportFiles.ignoredDateCount,
          missingFromPreviousCount: erpImportFiles.missingFromPreviousCount,
          unrecognizedPaymentCodesJson: erpImportFiles.unrecognizedPaymentCodesJson,
          warehouseMismatchConfirmed: erpImportFiles.warehouseMismatchConfirmed,
          uploadedAt: erpImportFiles.uploadedAt,
          uploadedByName: users.fullName,
          uploadedByUsername: users.username,
          uploadedByHidden: users.isHidden,
        })
        .from(erpImportFiles)
        .leftJoin(users, eq(erpImportFiles.uploadedById, users.id))
        .where(eq(erpImportFiles.closureId, closureId))
        .orderBy(desc(erpImportFiles.uploadedAt))
        .limit(10),
    ]);

  const branch = branchRows[0];

  // Show only invoices that have cash, card, or unresolved mixed payment (pure non-cash transfers are NOT shown in reconciliation!)
  const visibleInvoices = invRows.filter(
    (inv) => inv.isMixed || Number(inv.cashAmount) > 0 || Number(inv.cardAmount) > 0,
  );
  const nonCashExcludedCount = invRows.length - visibleInvoices.length;
  const unresolvedMixedCount = visibleInvoices.filter(
    (inv) => inv.isMixed && !inv.mixedResolved,
  ).length;

  // Hide developer identity from non-developers
  const safeComments = commentRows
    .filter((c) => viewerRole === 'developer' || c.authorRole !== 'developer')
    .map((c) => ({
      id: c.id,
      closureId: c.closureId,
      authorDisplayName: c.authorDisplayName,
      authorRole: c.authorRole,
      commentType: c.commentType,
      body: c.body,
      createdAt: c.createdAt,
    }));

  const safeImports = importRows.map((imp) => ({
    id: imp.id,
    originalFilename: imp.originalFilename,
    fileSizeBytes: imp.fileSizeBytes,
    totalRows: imp.totalRows,
    importedCount: imp.importedCount,
    ignoredConditionCount: imp.ignoredConditionCount,
    ignoredDateCount: imp.ignoredDateCount,
    missingFromPreviousCount: imp.missingFromPreviousCount,
    unrecognizedPaymentCodes: imp.unrecognizedPaymentCodesJson ?? [],
    warehouseMismatchConfirmed: imp.warehouseMismatchConfirmed,
    uploadedAt: imp.uploadedAt,
    uploadedByName:
      imp.uploadedByHidden && viewerRole !== 'developer'
        ? 'Sistema'
        : imp.uploadedByName || imp.uploadedByUsername || 'Usuario',
  }));

  return {
    closure: {
      ...closure,
      cashSales: Number(closure.cashSales),
      cardSales: Number(closure.cardSales),
      totalSales: Number(closure.totalSales),
      cashReceiptsTotal: Number(closure.cashReceiptsTotal),
      cardReceiptsTotal: Number(closure.cardReceiptsTotal),
      cashCreditNotesTotal: Number(closure.cashCreditNotesTotal),
      previousPendingBalance: Number(closure.previousPendingBalance),
      cashToConsign: Number(closure.cashToConsign),
      consignedTotal: Number(closure.consignedTotal),
      difference: Number(closure.difference),
      unresolvedMixedCount,
      canClose: unresolvedMixedCount === 0,
    },
    branch: branch
      ? {
          id: branch.id,
          code: branch.code,
          name: branch.name,
          erpWarehouseName: branch.erpWarehouseName,
          initialPendingBalance: Number(branch.initialPendingBalance),
          columnMapping: branch.columnMappingJson ?? null,
        }
      : null,
    invoices: visibleInvoices.map((inv) => ({
      ...inv,
      documentAmount: Number(inv.documentAmount),
      cashAmount: Number(inv.cashAmount),
      cardAmount: Number(inv.cardAmount),
      nonCashAmount: Number(inv.nonCashAmount),
    })),
    nonCashExcludedCount,
    receipts: recRows.map((r) => ({ ...r, amount: Number(r.amount) })),
    creditNotes: ncRows.map((n) => ({ ...n, amount: Number(n.amount) })),
    consignments: consRows.map((c) => ({ ...c, amount: Number(c.amount) })),
    comments: safeComments,
    imports: safeImports,
  };
}
