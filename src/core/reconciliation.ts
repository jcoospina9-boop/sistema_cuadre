export interface ReconciliationInvoiceInput {
  cashAmount: number;
  cardAmount: number;
  nonCashAmount?: number;
  isMixed: boolean;
  mixedResolved: boolean;
  deletedAt?: Date | string | null;
}

export interface ReconciliationReceiptInput {
  receiptType: 'cash' | 'card' | string;
  amount: number;
  deletedAt?: Date | string | null;
}

export interface ReconciliationCreditNoteInput {
  amount: number;
  deletedAt?: Date | string | null;
}

export interface ReconciliationConsignmentInput {
  amount: number;
  deletedAt?: Date | string | null;
}

export interface DailyReconciliationInput {
  invoices: ReconciliationInvoiceInput[];
  receipts: ReconciliationReceiptInput[];
  creditNotes: ReconciliationCreditNoteInput[];
  consignments: ReconciliationConsignmentInput[];
  previousPendingBalance: number;
}

export type DifferenceStatus = 'balanced' | 'pending' | 'surplus';

export interface DailyReconciliationResult {
  cashSales: number;
  cardSales: number;
  totalSales: number;
  cashReceiptsTotal: number;
  cardReceiptsTotal: number;
  cashCreditNotesTotal: number;
  previousPendingBalance: number;
  cashToConsign: number;
  consignedTotal: number;
  difference: number;
  differenceStatus: DifferenceStatus;
  carryOverToNextDay: number;
  unresolvedMixedCount: number;
  canClose: boolean;
}

/**
 * Pure deterministic calculation of the daily cash reconciliation.
 * Never uses AI. Always operates on integer Colombian pesos.
 *
 * Formulas:
 * - ventas_efectivo = sum of cash from 200 CONTADO invoices
 * - ventas_tarjeta = sum of card from 200 CONTADO invoices
 * - total_ventas = ventas_efectivo + ventas_tarjeta
 * - recibos_efectivo = sum of cash receipts (card receipts are informative only)
 * - nc_efectivo = sum of cash credit notes
 * - efectivo_a_consignar = ventas_efectivo + recibos_efectivo - nc_efectivo + pendiente_anterior
 * - consignado = sum of consignments to Celta
 * - diferencia = efectivo_a_consignar - consignado
 *   - diferencia > 0 => PENDIENTE (carries over to next day)
 *   - diferencia < 0 => SOBRANTE (flagged for reviewer)
 *   - diferencia === 0 => CUADRADO
 */
export function calculateDailyReconciliation(
  input: DailyReconciliationInput,
): DailyReconciliationResult {
  const activeInvoices = input.invoices.filter((i) => !i.deletedAt);
  const activeReceipts = input.receipts.filter((r) => !r.deletedAt);
  const activeCreditNotes = input.creditNotes.filter((n) => !n.deletedAt);
  const activeConsignments = input.consignments.filter((c) => !c.deletedAt);

  let cashSales = 0;
  let cardSales = 0;
  let unresolvedMixedCount = 0;

  for (const inv of activeInvoices) {
    if (inv.isMixed && !inv.mixedResolved) {
      unresolvedMixedCount++;
    }
    cashSales += Math.round(inv.cashAmount || 0);
    cardSales += Math.round(inv.cardAmount || 0);
  }

  const totalSales = cashSales + cardSales;

  let cashReceiptsTotal = 0;
  let cardReceiptsTotal = 0;
  for (const r of activeReceipts) {
    const amt = Math.round(r.amount || 0);
    if (r.receiptType === 'cash') {
      cashReceiptsTotal += amt;
    } else if (r.receiptType === 'card') {
      cardReceiptsTotal += amt;
    }
  }

  const cashCreditNotesTotal = activeCreditNotes.reduce(
    (sum, n) => sum + Math.round(n.amount || 0),
    0,
  );

  const previousPendingBalance = Math.round(input.previousPendingBalance || 0);

  const cashToConsign =
    cashSales + cashReceiptsTotal - cashCreditNotesTotal + previousPendingBalance;

  const consignedTotal = activeConsignments.reduce(
    (sum, c) => sum + Math.round(c.amount || 0),
    0,
  );

  const difference = cashToConsign - consignedTotal;

  let differenceStatus: DifferenceStatus = 'balanced';
  if (difference > 0) {
    differenceStatus = 'pending';
  } else if (difference < 0) {
    differenceStatus = 'surplus';
  }

  const carryOverToNextDay = difference > 0 ? difference : 0;

  return {
    cashSales,
    cardSales,
    totalSales,
    cashReceiptsTotal,
    cardReceiptsTotal,
    cashCreditNotesTotal,
    previousPendingBalance,
    cashToConsign,
    consignedTotal,
    difference,
    differenceStatus,
    carryOverToNextDay,
    unresolvedMixedCount,
    canClose: unresolvedMixedCount === 0,
  };
}
