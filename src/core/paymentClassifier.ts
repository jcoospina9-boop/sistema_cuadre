import { normalizeText } from './formatters.ts';
import type { MixedAllocationEntry, ParsedPaymentMethod } from '../db/schema.ts';

export type PaymentCategory = 'cash' | 'card' | 'non_cash';

export interface PaymentCatalogEntry {
  code: string;
  label: string;
  category: PaymentCategory;
  isActive?: boolean;
}

export const FALLBACK_PAYMENT_CATALOG: PaymentCatalogEntry[] = [
  { code: '99', label: 'Efectivo', category: 'cash', isActive: true },
  { code: '98', label: 'Tarjeta de Débito', category: 'card', isActive: true },
  { code: '97', label: 'Tarjeta de Crédito', category: 'card', isActive: true },
  { code: '96-2', label: 'Transferencia Bancolombia Corriente', category: 'non_cash', isActive: true },
  { code: '96-4', label: 'Transferencia Banco BBVA TD', category: 'non_cash', isActive: true },
];

/**
 * Only invoices whose "Condicion Pago" starts with code 200 (e.g. "200 CONTADO")
 * enter the daily cash reconciliation.
 * 230 (30 días), 260 (60 días), 401 (ANTICIPADO), etc. are strictly ignored.
 */
export function isCashCondition200(conditionRaw: unknown): boolean {
  const normalized = normalizeText(conditionRaw);
  if (!normalized) return false;
  return /^200(?:\b|[\s\-_:])/.test(normalized) || normalized === '200';
}

/**
 * Extracts leading ERP payment code (e.g. "99", "98", "97", "96-4", "96-2") from a payment token.
 */
export function extractPaymentCode(token: string): string {
  const trimmed = token.trim();
  const match = /^([0-9]+(?:-[0-9A-Za-z]+)?)\b/.exec(trimmed);
  if (match) {
    return match[1].toUpperCase();
  }
  return '';
}

/**
 * Classifies the "Formas De Pago En Factura Concatenadas" string strictly by ERP code using the catalog.
 * Unknown codes are treated as non_cash and flagged as unrecognized (non-blocking notice).
 */
export function classifyPaymentMethods(
  paymentMethodsRaw: unknown,
  catalog: PaymentCatalogEntry[] = FALLBACK_PAYMENT_CATALOG,
): {
  methods: ParsedPaymentMethod[];
  unrecognizedCodes: string[];
} {
  const rawStr = String(paymentMethodsRaw ?? '').trim();
  if (!rawStr) {
    return { methods: [], unrecognizedCodes: [] };
  }

  const catalogMap = new Map<string, PaymentCatalogEntry>();
  for (const item of catalog) {
    if (item.isActive === false) continue;
    catalogMap.set(item.code.trim().toUpperCase(), item);
  }

  const tokens = rawStr
    .split(',')
    .map((t) => t.trim())
    .filter((t) => t.length > 0);

  const methods: ParsedPaymentMethod[] = [];
  const unrecognizedCodes: string[] = [];

  for (const token of tokens) {
    const code = extractPaymentCode(token);
    if (!code) {
      methods.push({
        code: 'SIN-COD',
        rawLabel: token,
        category: 'non_cash',
        unrecognized: true,
      });
      if (!unrecognizedCodes.includes(token)) {
        unrecognizedCodes.push(token);
      }
      continue;
    }

    const entry = catalogMap.get(code);
    if (entry) {
      methods.push({
        code,
        rawLabel: token,
        category: entry.category,
        unrecognized: false,
      });
    } else {
      // Any code starting with 96- is a known bank transfer prefix; still notify if not explicitly in catalog
      methods.push({
        code,
        rawLabel: token,
        category: 'non_cash',
        unrecognized: true,
      });
      if (!unrecognizedCodes.includes(code)) {
        unrecognizedCodes.push(code);
      }
    }
  }

  return { methods, unrecognizedCodes };
}

export interface InitialAllocationResult {
  isMixed: boolean;
  mixedResolved: boolean;
  cashAmount: number;
  cardAmount: number;
  nonCashAmount: number;
  allocations: MixedAllocationEntry[];
}

/**
 * Computes initial deterministic allocation for an imported invoice.
 * - Single method: assigns 100% automatically.
 * - Multiple methods with zero cash/card (all non_cash): 100% non_cash automatically.
 * - Multiple methods with at least one cash or card method: requires cashier split (isMixed=true, mixedResolved=false).
 */
export function computeInitialAllocation(
  documentAmount: number,
  methods: ParsedPaymentMethod[],
): InitialAllocationResult {
  const total = Math.max(0, Math.round(documentAmount));

  if (methods.length === 0) {
    return {
      isMixed: false,
      mixedResolved: true,
      cashAmount: 0,
      cardAmount: 0,
      nonCashAmount: total,
      allocations: [],
    };
  }

  if (methods.length === 1) {
    const only = methods[0];
    return {
      isMixed: false,
      mixedResolved: true,
      cashAmount: only.category === 'cash' ? total : 0,
      cardAmount: only.category === 'card' ? total : 0,
      nonCashAmount: only.category === 'non_cash' ? total : 0,
      allocations: [
        {
          code: only.code,
          label: only.rawLabel,
          category: only.category,
          amount: total,
        },
      ],
    };
  }

  const relevantCashOrCard = methods.filter(
    (m) => m.category === 'cash' || m.category === 'card',
  );

  // If multiple methods are all non-cash (e.g., 2 bank transfers), nothing enters cash/card reconciliation
  if (relevantCashOrCard.length === 0) {
    return {
      isMixed: false,
      mixedResolved: true,
      cashAmount: 0,
      cardAmount: 0,
      nonCashAmount: total,
      allocations: methods.map((m, idx) => ({
        code: m.code,
        label: m.rawLabel,
        category: m.category,
        amount: idx === 0 ? total : 0,
      })),
    };
  }

  return {
    isMixed: true,
    mixedResolved: false,
    cashAmount: 0,
    cardAmount: 0,
    nonCashAmount: 0,
    allocations: [],
  };
}

export interface ResolveMixedInput {
  documentAmount: number;
  methods: ParsedPaymentMethod[];
  /**
   * Map from method index (0-based in `methods`) or method code to integer COP amount.
   * For 2 methods where neither is non_cash, passing only ONE entry calculates the other automatically.
   */
  enteredAmounts: Array<{ index: number; amount: number }>;
}

export interface ResolveMixedResult {
  valid: boolean;
  error?: string;
  cashAmount: number;
  cardAmount: number;
  nonCashAmount: number;
  allocations: MixedAllocationEntry[];
}

/**
 * Deterministically validates and resolves a mixed-payment invoice.
 * Rules:
 * - Only asks for cash (99) and card (97/98) methods. Remainder up to documentAmount is non-cash.
 * - If the invoice has exactly 2 methods and NEITHER is non-cash, providing 1 value computes the other by difference.
 * - Sum of entered cash + card values must be <= documentAmount (and >= 0).
 */
export function resolveMixedPaymentInvoice(input: ResolveMixedInput): ResolveMixedResult {
  const total = Math.round(input.documentAmount);
  const { methods, enteredAmounts } = input;

  if (methods.length < 2) {
    const single = computeInitialAllocation(total, methods);
    return {
      valid: true,
      cashAmount: single.cashAmount,
      cardAmount: single.cardAmount,
      nonCashAmount: single.nonCashAmount,
      allocations: single.allocations,
    };
  }

  const amountByIndex = new Map<number, number>();
  for (const item of enteredAmounts) {
    if (!Number.isFinite(item.amount) || item.amount < 0) {
      return {
        valid: false,
        error: 'Los valores ingresados deben ser números enteros mayores o iguales a cero.',
        cashAmount: 0,
        cardAmount: 0,
        nonCashAmount: 0,
        allocations: [],
      };
    }
    amountByIndex.set(item.index, Math.round(item.amount));
  }

  const hasNonCash = methods.some((m) => m.category === 'non_cash');
  const relevantIndices = methods
    .map((m, idx) => ({ m, idx }))
    .filter(({ m }) => m.category === 'cash' || m.category === 'card')
    .map(({ idx }) => idx);

  // Special rule: exactly 2 methods and neither is non_cash -> 1 value entered calculates the 2nd by difference
  if (methods.length === 2 && !hasNonCash) {
    const provided = relevantIndices.filter((idx) => amountByIndex.has(idx));
    if (provided.length === 0) {
      return {
        valid: false,
        error: 'Ingresa el valor de al menos una de las formas de pago para calcular la diferencia.',
        cashAmount: 0,
        cardAmount: 0,
        nonCashAmount: 0,
        allocations: [],
      };
    }
    if (provided.length === 1) {
      const enteredIdx = provided[0];
      const otherIdx = relevantIndices.find((idx) => idx !== enteredIdx)!;
      const enteredVal = amountByIndex.get(enteredIdx)!;
      if (enteredVal > total) {
        return {
          valid: false,
          error: `El valor ingresado no puede superar el valor de la factura (${total}).`,
          cashAmount: 0,
          cardAmount: 0,
          nonCashAmount: 0,
          allocations: [],
        };
      }
      amountByIndex.set(otherIdx, total - enteredVal);
    } else {
      const sumBoth = (amountByIndex.get(0) ?? 0) + (amountByIndex.get(1) ?? 0);
      if (sumBoth !== total) {
        return {
          valid: false,
          error: 'La suma de las dos formas de pago debe coincidir exactamente con el valor de la factura.',
          cashAmount: 0,
          cardAmount: 0,
          nonCashAmount: 0,
          allocations: [],
        };
      }
    }
  } else if (!hasNonCash) {
    // 3+ methods, all cash/card
    const missing = relevantIndices.filter((idx) => !amountByIndex.has(idx));
    if (missing.length === 1) {
      const sumProvided = relevantIndices
        .filter((idx) => amountByIndex.has(idx))
        .reduce((acc, idx) => acc + (amountByIndex.get(idx) ?? 0), 0);
      if (sumProvided > total) {
        return {
          valid: false,
          error: 'La suma de los valores supera el valor de la factura.',
          cashAmount: 0,
          cardAmount: 0,
          nonCashAmount: 0,
          allocations: [],
        };
      }
      amountByIndex.set(missing[0], total - sumProvided);
    } else if (missing.length > 1) {
      return {
        valid: false,
        error: 'Completa los valores de las formas de pago en efectivo y tarjeta.',
        cashAmount: 0,
        cardAmount: 0,
        nonCashAmount: 0,
        allocations: [],
      };
    } else {
      const sumAll = relevantIndices.reduce((acc, idx) => acc + (amountByIndex.get(idx) ?? 0), 0);
      if (sumAll !== total) {
        return {
          valid: false,
          error: 'La suma de las formas de pago debe coincidir con el valor de la factura.',
          cashAmount: 0,
          cardAmount: 0,
          nonCashAmount: 0,
          allocations: [],
        };
      }
    }
  } else {
    // Has at least one non_cash method: require all relevant cash/card methods; remainder is non_cash
    for (const idx of relevantIndices) {
      if (!amountByIndex.has(idx)) {
        return {
          valid: false,
          error: `Ingresa el valor para ${methods[idx].rawLabel}.`,
          cashAmount: 0,
          cardAmount: 0,
          nonCashAmount: 0,
          allocations: [],
        };
      }
    }
  }

  let cashAmount = 0;
  let cardAmount = 0;
  const allocations: MixedAllocationEntry[] = [];

  for (const idx of relevantIndices) {
    const m = methods[idx];
    const amt = amountByIndex.get(idx) ?? 0;
    if (m.category === 'cash') cashAmount += amt;
    if (m.category === 'card') cardAmount += amt;
    allocations.push({
      code: m.code,
      label: m.rawLabel,
      category: m.category,
      amount: amt,
    });
  }

  if (cashAmount + cardAmount > total) {
    return {
      valid: false,
      error: 'La suma de efectivo y tarjeta no puede superar el valor total de la factura.',
      cashAmount: 0,
      cardAmount: 0,
      nonCashAmount: 0,
      allocations: [],
    };
  }

  const nonCashAmount = total - (cashAmount + cardAmount);
  if (hasNonCash && nonCashAmount > 0) {
    const firstNonCash = methods.find((m) => m.category === 'non_cash')!;
    allocations.push({
      code: firstNonCash.code,
      label: firstNonCash.rawLabel,
      category: 'non_cash',
      amount: nonCashAmount,
    });
  }

  return {
    valid: true,
    cashAmount,
    cardAmount,
    nonCashAmount,
    allocations,
  };
}
