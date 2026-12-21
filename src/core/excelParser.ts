import * as XLSX from 'xlsx';
import type { BranchColumnMapping, MixedAllocationEntry, ParsedPaymentMethod } from '../db/schema.ts';
import {
  normalizeText,
  parseColombianNumber,
  parseErpDateToBogotaIso,
} from './formatters.ts';
import {
  classifyPaymentMethods,
  computeInitialAllocation,
  FALLBACK_PAYMENT_CATALOG,
  isCashCondition200,
  type PaymentCatalogEntry,
} from './paymentClassifier.ts';

export type RequiredFieldKey =
  | 'numero'
  | 'valor_documento'
  | 'condicion_pago'
  | 'formas_pago';

export type OptionalFieldKey =
  | 'bodega'
  | 'comprobante'
  | 'fecha'
  | 'cliente'
  | 'vendedor'
  | 'usuario_creador'
  | 'comentario';

export type CanonicalFieldKey = RequiredFieldKey | OptionalFieldKey;

export const REQUIRED_FIELDS: RequiredFieldKey[] = [
  'numero',
  'valor_documento',
  'condicion_pago',
  'formas_pago',
];

export const FIELD_LABELS_ES: Record<CanonicalFieldKey, string> = {
  numero: 'Número de factura',
  valor_documento: 'Valor documento',
  condicion_pago: 'Condición de pago',
  formas_pago: 'Formas de pago en factura',
  bodega: 'Bodega',
  comprobante: 'Comprobante',
  fecha: 'Fecha',
  cliente: 'Cliente',
  vendedor: 'Vendedor',
  usuario_creador: 'Usuario creador',
  comentario: 'Comentario',
};

const HEADER_SYNONYMS: Record<CanonicalFieldKey, string[]> = {
  numero: [
    'numero',
    'nro',
    'no',
    'num',
    'numero documento',
    'numero factura',
    'nro documento',
    'nro factura',
    'factura',
    'documento',
    'consecutivo',
  ],
  valor_documento: [
    'valor documento',
    'valor',
    'total',
    'total documento',
    'valor factura',
    'total factura',
    'valor neto',
    'importe',
    'valor total',
    'vr documento',
    'vr total',
  ],
  condicion_pago: [
    'condicion pago',
    'condicion de pago',
    'condicion',
    'plazo',
    'forma de venta',
    'tipo venta',
    'cond pago',
  ],
  formas_pago: [
    'formas de pago en factura concatenadas',
    'formas de pago concatenadas',
    'formas de pago',
    'forma de pago',
    'medios de pago',
    'medio de pago',
    'metodo de pago',
    'metodos de pago',
    'pago concatenado',
  ],
  bodega: ['bodega', 'almacen', 'sede', 'sucursal', 'punto de venta'],
  comprobante: ['comprobante', 'tipo comprobante', 'tipo documento', 'prefijo', 'tipo'],
  fecha: ['fecha', 'fecha documento', 'fecha factura', 'fecha emision', 'fecha venta'],
  cliente: ['cliente', 'tercero', 'razon social', 'nombre cliente'],
  vendedor: ['vendedor', 'asesor', 'comercial'],
  usuario_creador: ['usuario creador', 'usuario', 'creado por', 'cajero'],
  comentario: ['comentario', 'comentarios', 'observacion', 'observaciones', 'notas', 'nota'],
};

export interface ParsedInvoiceRow {
  voucherType: string;
  invoiceNumber: string;
  invoiceDate: string | null;
  warehouse: string | null;
  customer: string | null;
  seller: string | null;
  creatorUser: string | null;
  paymentCondition: string;
  paymentMethodsRaw: string;
  parsedMethods: ParsedPaymentMethod[];
  comment: string | null;
  documentAmount: number;
  isMixed: boolean;
  mixedResolved: boolean;
  cashAmount: number;
  cardAmount: number;
  nonCashAmount: number;
  allocations: MixedAllocationEntry[];
}

export interface ErpImportParseResult {
  ok: boolean;
  needsColumnMapping?: boolean;
  missingRequiredFields?: RequiredFieldKey[];
  detectedHeaders: string[];
  resolvedMapping: BranchColumnMapping;
  needsWarehouseConfirmation?: boolean;
  detectedWarehouses?: string[];
  expectedWarehouse?: string;
  totalRowsRead: number;
  importedInvoices: ParsedInvoiceRow[];
  ignoredConditionCount: number;
  ignoredDateCount: number;
  ignoredEmptyCount: number;
  duplicateInFileCount?: number;
  unrecognizedPaymentCodes: string[];
}

export interface ParseErpOptions {
  targetDate: string; // YYYY-MM-DD
  expectedWarehouse?: string;
  confirmWarehouseMismatch?: boolean;
  savedMapping?: BranchColumnMapping | null;
  manualMapping?: BranchColumnMapping | null;
  catalog?: PaymentCatalogEntry[];
}

function matchHeaderToField(
  rawHeader: string,
  normalizedHeader: string,
): CanonicalFieldKey | null {
  if (!normalizedHeader) return null;

  // Exact match first
  for (const [field, synonyms] of Object.entries(HEADER_SYNONYMS) as [
    CanonicalFieldKey,
    string[],
  ][]) {
    if (synonyms.includes(normalizedHeader)) {
      return field;
    }
  }

  // Partial contains match for long ERP headers like "Formas De Pago En Factura Concatenadas"
  if (normalizedHeader.includes('formas de pago') || normalizedHeader.includes('forma de pago')) {
    return 'formas_pago';
  }
  if (normalizedHeader.includes('condicion') && normalizedHeader.includes('pago')) {
    return 'condicion_pago';
  }
  if (normalizedHeader.includes('valor') && normalizedHeader.includes('doc')) {
    return 'valor_documento';
  }
  if (normalizedHeader.includes('usuario') && normalizedHeader.includes('creador')) {
    return 'usuario_creador';
  }
  if (rawHeader.trim().toLowerCase() === 'no.' || rawHeader.trim().toLowerCase() === 'n°') {
    return 'numero';
  }

  return null;
}

/**
 * Finds the header row index within the first 12 rows of the worksheet.
 */
function findHeaderRowIndex(
  rows: unknown[][],
  extraHeaders: string[] = [],
): number {
  let bestRowIdx = 0;
  let bestScore = -1;
  const extraSet = new Set(extraHeaders.map((h) => normalizeText(h)).filter(Boolean));

  const limit = Math.min(rows.length, 12);
  for (let i = 0; i < limit; i++) {
    const row = rows[i];
    if (!Array.isArray(row)) continue;
    let score = 0;
    for (const cell of row) {
      const norm = normalizeText(cell);
      if (!norm) continue;
      if (matchHeaderToField(String(cell), norm)) {
        score += 2;
      } else if (extraSet.has(norm)) {
        score += 2;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      bestRowIdx = i;
    }
  }

  return bestRowIdx;
}

function isBinarySpreadsheetBuffer(buf: Buffer): boolean {
  if (buf.length < 4) return false;
  // ZIP (.xlsx): PK\x03\x04
  if (buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04) return true;
  // OLE2 Compound Document (.xls): D0 CF 11 E0
  if (buf[0] === 0xd0 && buf[1] === 0xcf && buf[2] === 0x11 && buf[3] === 0xe0) return true;
  return false;
}

function resolveColumns(
  headers: string[],
  savedMapping?: BranchColumnMapping | null,
  manualMapping?: BranchColumnMapping | null,
): {
  mapping: BranchColumnMapping;
  colIndexByField: Partial<Record<CanonicalFieldKey, number>>;
} {
  const headerIndexByNorm = new Map<string, number>();
  const headerExactByRaw = new Map<string, number>();

  headers.forEach((h, idx) => {
    const trimmed = h.trim();
    if (!trimmed) return;
    if (!headerExactByRaw.has(trimmed)) {
      headerExactByRaw.set(trimmed, idx);
    }
    const norm = normalizeText(trimmed);
    if (norm && !headerIndexByNorm.has(norm)) {
      headerIndexByNorm.set(norm, idx);
    }
  });

  const mapping: BranchColumnMapping = {};
  const colIndexByField: Partial<Record<CanonicalFieldKey, number>> = {};

  const applyOverride = (source?: BranchColumnMapping | null) => {
    if (!source) return;
    for (const [key, headerName] of Object.entries(source) as [
      CanonicalFieldKey,
      string | undefined,
    ][]) {
      if (!headerName) continue;
      const idx =
        headerExactByRaw.get(headerName.trim()) ??
        headerIndexByNorm.get(normalizeText(headerName));
      if (idx !== undefined) {
        mapping[key] = headers[idx];
        colIndexByField[key] = idx;
      }
    }
  };

  // Auto-detect first
  headers.forEach((h, idx) => {
    const norm = normalizeText(h);
    const matched = matchHeaderToField(h, norm);
    if (matched && colIndexByField[matched] === undefined) {
      mapping[matched] = h;
      colIndexByField[matched] = idx;
    }
  });

  // Apply saved per-branch mapping (only fills or overrides if header exists in this file)
  applyOverride(savedMapping);
  // Manual mapping from user confirmation takes highest precedence
  applyOverride(manualMapping);

  return { mapping, colIndexByField };
}

/**
 * Parses an ERP export file (.xls, .xlsx, or .csv) strictly by column header names.
 */
export function parseErpWorkbook(
  fileBuffer: Buffer,
  options: ParseErpOptions,
): ErpImportParseResult {
  let workbook: XLSX.WorkBook;
  try {
    if (isBinarySpreadsheetBuffer(fileBuffer)) {
      workbook = XLSX.read(fileBuffer, {
        type: 'buffer',
        cellDates: false,
        raw: true,
      });
    } else {
      // Strip UTF-8 BOM cleanly for CSV / text exports (avoids SheetJS double-BOM slicing bug)
      const text = fileBuffer.toString('utf8').replace(/^\uFEFF/, '');
      workbook = XLSX.read(text, {
        type: 'string',
        cellDates: false,
        raw: true,
      });
    }
  } catch {
    throw new Error(
      'El archivo está dañado o no tiene un formato Excel/CSV válido. Exporta nuevamente el archivo desde el ERP.',
    );
  }

  const firstSheetName = workbook.SheetNames[0];
  if (!firstSheetName) {
    return {
      ok: false,
      needsColumnMapping: true,
      missingRequiredFields: [...REQUIRED_FIELDS],
      detectedHeaders: [],
      resolvedMapping: {},
      totalRowsRead: 0,
      importedInvoices: [],
      ignoredConditionCount: 0,
      ignoredDateCount: 0,
      ignoredEmptyCount: 0,
      unrecognizedPaymentCodes: [],
    };
  }

  const sheet = workbook.Sheets[firstSheetName];
  const rawRows = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
    header: 1,
    defval: '',
    blankrows: false,
  });

  if (rawRows.length === 0) {
    return {
      ok: true,
      detectedHeaders: [],
      resolvedMapping: {},
      totalRowsRead: 0,
      importedInvoices: [],
      ignoredConditionCount: 0,
      ignoredDateCount: 0,
      ignoredEmptyCount: 0,
      unrecognizedPaymentCodes: [],
    };
  }

  const extraHeaders = [
    ...Object.values(options.savedMapping ?? {}),
    ...Object.values(options.manualMapping ?? {}),
  ].filter((v): v is string => typeof v === 'string' && v.trim().length > 0);
  const headerRowIdx = findHeaderRowIndex(rawRows, extraHeaders);
  const headerRow = rawRows[headerRowIdx] ?? [];
  const detectedHeaders = headerRow.map((h) => String(h ?? '').trim());

  const { mapping, colIndexByField } = resolveColumns(
    detectedHeaders,
    options.savedMapping,
    options.manualMapping,
  );

  const missingRequired = REQUIRED_FIELDS.filter(
    (field) => colIndexByField[field] === undefined,
  );

  if (missingRequired.length > 0) {
    return {
      ok: false,
      needsColumnMapping: true,
      missingRequiredFields: missingRequired,
      detectedHeaders: detectedHeaders.filter((h) => h.length > 0),
      resolvedMapping: mapping,
      totalRowsRead: Math.max(0, rawRows.length - headerRowIdx - 1),
      importedInvoices: [],
      ignoredConditionCount: 0,
      ignoredDateCount: 0,
      ignoredEmptyCount: 0,
      unrecognizedPaymentCodes: [],
    };
  }

  const catalog = options.catalog ?? FALLBACK_PAYMENT_CATALOG;
  const dataRows = rawRows.slice(headerRowIdx + 1);

  const detectedWarehousesSet = new Set<string>();
  const unrecognizedSet = new Set<string>();
  const importedByKey = new Map<string, ParsedInvoiceRow>();

  let totalRowsRead = 0;
  let ignoredEmptyCount = 0;
  let ignoredConditionCount = 0;
  const ignoredDateCount = 0;
  let duplicateInFileCount = 0;

  const getCell = (row: unknown[], field: CanonicalFieldKey): unknown => {
    const idx = colIndexByField[field];
    if (idx === undefined) return '';
    return row[idx];
  };

  for (const row of dataRows) {
    if (!Array.isArray(row)) {
      ignoredEmptyCount++;
      continue;
    }

    const numeroRaw = getCell(row, 'numero');
    const invoiceNumber = String(numeroRaw ?? '').trim();

    // Ignore empty rows or trailing summary/blank rows without Numero
    if (!invoiceNumber) {
      ignoredEmptyCount++;
      continue;
    }

    totalRowsRead++;

    // Track warehouse if column exists
    const warehouseRaw = String(getCell(row, 'bodega') ?? '').trim();
    if (warehouseRaw) {
      detectedWarehousesSet.add(warehouseRaw);
    }

    // Parse Fecha column if present (informational only; never discard invoices by date)
    const hasFechaCol = colIndexByField.fecha !== undefined;
    const parsedDate: string | null = hasFechaCol
      ? parseErpDateToBogotaIso(getCell(row, 'fecha'))
      : null;

    // Filter by payment condition: ONLY code 200 ("200 CONTADO")
    const paymentCondition = String(getCell(row, 'condicion_pago') ?? '').trim();
    if (!isCashCondition200(paymentCondition)) {
      ignoredConditionCount++;
      continue;
    }

    const documentAmount = parseColombianNumber(getCell(row, 'valor_documento'));
    if (documentAmount === null) {
      ignoredEmptyCount++;
      continue;
    }

    const paymentMethodsRaw = String(getCell(row, 'formas_pago') ?? '').trim();
    const { methods, unrecognizedCodes } = classifyPaymentMethods(
      paymentMethodsRaw,
      catalog,
    );
    for (const c of unrecognizedCodes) {
      unrecognizedSet.add(c);
    }

    const initialAlloc = computeInitialAllocation(documentAmount, methods);

    const voucherType = String(getCell(row, 'comprobante') ?? '').trim();
    const customer = String(getCell(row, 'cliente') ?? '').trim() || null;
    const seller = String(getCell(row, 'vendedor') ?? '').trim() || null;
    const creatorUser = String(getCell(row, 'usuario_creador') ?? '').trim() || null;
    const comment = String(getCell(row, 'comentario') ?? '').trim() || null;

    const dedupKey = `${voucherType}::${invoiceNumber}`;
    if (importedByKey.has(dedupKey)) {
      duplicateInFileCount++;
    }
    importedByKey.set(dedupKey, {
      voucherType,
      invoiceNumber,
      invoiceDate: parsedDate ?? options.targetDate,
      warehouse: warehouseRaw || null,
      customer,
      seller,
      creatorUser,
      paymentCondition,
      paymentMethodsRaw,
      parsedMethods: methods,
      comment,
      documentAmount,
      isMixed: initialAlloc.isMixed,
      mixedResolved: initialAlloc.mixedResolved,
      cashAmount: initialAlloc.cashAmount,
      cardAmount: initialAlloc.cardAmount,
      nonCashAmount: initialAlloc.nonCashAmount,
      allocations: initialAlloc.allocations,
    });
  }

  const importedInvoices = Array.from(importedByKey.values());

  // Check warehouse mismatch if Bodega column is present and branch has expectedWarehouse
  const detectedWarehouses = Array.from(detectedWarehousesSet);
  if (
    detectedWarehouses.length > 0 &&
    options.expectedWarehouse &&
    !options.confirmWarehouseMismatch
  ) {
    const expectedNorm = normalizeText(options.expectedWarehouse);
    const hasMismatch = detectedWarehouses.some(
      (w) => normalizeText(w) !== expectedNorm,
    );
    if (hasMismatch) {
      return {
        ok: false,
        needsWarehouseConfirmation: true,
        detectedWarehouses,
        expectedWarehouse: options.expectedWarehouse,
        detectedHeaders: detectedHeaders.filter((h) => h.length > 0),
        resolvedMapping: mapping,
        totalRowsRead,
        importedInvoices: [],
        ignoredConditionCount,
        ignoredDateCount,
        ignoredEmptyCount,
        duplicateInFileCount,
        unrecognizedPaymentCodes: Array.from(unrecognizedSet),
      };
    }
  }

  return {
    ok: true,
    detectedHeaders: detectedHeaders.filter((h) => h.length > 0),
    resolvedMapping: mapping,
    detectedWarehouses,
    expectedWarehouse: options.expectedWarehouse,
    totalRowsRead,
    importedInvoices,
    ignoredConditionCount,
    ignoredDateCount,
    ignoredEmptyCount,
    duplicateInFileCount,
    unrecognizedPaymentCodes: Array.from(unrecognizedSet),
  };
}
