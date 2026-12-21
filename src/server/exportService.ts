import fs from 'fs';
import path from 'path';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';

export interface ConsolidatedRowForExport {
  branchName: string;
  erpWarehouseName: string;
  closureDate: string;
  cashSales: number;
  cardSales: number;
  totalSales: number;
  cashReceiptsTotal: number;
  cashCreditNotesTotal: number;
  previousPendingBalance: number;
  cashToConsign: number;
  consignedTotal: number;
  difference: number;
  statusLabel: string;
  reviewStatusLabel: string;
  responsiblePerson: string;
}

const FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;

export function sanitizeSpreadsheetCell(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const trimmedStart = value.trimStart();
  if (trimmedStart.length > 0 && FORMULA_PREFIX_RE.test(trimmedStart)) {
    return `'${value}`;
  }
  return value;
}

function sanitizeRow(row: Record<string, unknown>): Record<string, unknown> {
  const safe: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(row)) {
    safe[key] = sanitizeSpreadsheetCell(val);
  }
  return safe;
}

export function buildConsolidatedExcelBuffer(
  date: string,
  rows: ConsolidatedRowForExport[],
): Buffer {
  const header = [
    'Sede',
    'Bodega ERP',
    'Fecha',
    'Ventas Efectivo',
    'Ventas Tarjeta',
    'Total Ventas',
    'Recibos Efectivo',
    'Notas Crédito',
    'Pendiente Anterior',
    'Efectivo a Consignar',
    'Consignado Celta',
    'Diferencia',
    'Estado Cierre',
    'Estado Revisión',
    'Responsable',
  ];

  const dataRows = rows.map((r) => [
    sanitizeSpreadsheetCell(r.branchName),
    sanitizeSpreadsheetCell(r.erpWarehouseName),
    r.closureDate,
    r.cashSales,
    r.cardSales,
    r.totalSales,
    r.cashReceiptsTotal,
    r.cashCreditNotesTotal,
    r.previousPendingBalance,
    r.cashToConsign,
    r.consignedTotal,
    r.difference,
    sanitizeSpreadsheetCell(r.statusLabel),
    sanitizeSpreadsheetCell(r.reviewStatusLabel),
    sanitizeSpreadsheetCell(r.responsiblePerson),
  ]);

  const totalsRow = [
    'TOTAL GENERAL',
    '',
    date,
    rows.reduce((s, r) => s + r.cashSales, 0),
    rows.reduce((s, r) => s + r.cardSales, 0),
    rows.reduce((s, r) => s + r.totalSales, 0),
    rows.reduce((s, r) => s + r.cashReceiptsTotal, 0),
    rows.reduce((s, r) => s + r.cashCreditNotesTotal, 0),
    rows.reduce((s, r) => s + r.previousPendingBalance, 0),
    rows.reduce((s, r) => s + r.cashToConsign, 0),
    rows.reduce((s, r) => s + r.consignedTotal, 0),
    rows.reduce((s, r) => s + r.difference, 0),
    '',
    '',
    '',
  ];

  const ws = XLSX.utils.aoa_to_sheet([header, ...dataRows, totalsRow]);
  ws['!cols'] = [
    { wch: 24 },
    { wch: 26 },
    { wch: 12 },
    { wch: 15 },
    { wch: 15 },
    { wch: 15 },
    { wch: 15 },
    { wch: 15 },
    { wch: 17 },
    { wch: 18 },
    { wch: 16 },
    { wch: 15 },
    { wch: 14 },
    { wch: 22 },
    { wch: 20 },
  ];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Consolidado');
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  return Buffer.from(buf);
}

export interface BackupDatasets {
  closures: Record<string, unknown>[];
  invoices: Record<string, unknown>[];
  receipts: Record<string, unknown>[];
  creditNotes: Record<string, unknown>[];
  consignments: Record<string, unknown>[];
}

export function buildBackupWorkbook(
  format: 'xlsx' | 'csv',
  datasets: BackupDatasets,
): Buffer {
  const wb = XLSX.utils.book_new();

  if (format === 'csv') {
    const ws = XLSX.utils.json_to_sheet(
      datasets.closures.length > 0
        ? datasets.closures.map(sanitizeRow)
        : [{ mensaje: 'Sin registros en el rango' }],
    );
    const csv = XLSX.utils.sheet_to_csv(ws);
    return Buffer.from('\uFEFF' + csv, 'utf8');
  }

  const sheets: Array<[string, Record<string, unknown>[]]> = [
    ['Cuadres', datasets.closures],
    ['Facturas_Contado', datasets.invoices],
    ['Recibos_Caja', datasets.receipts],
    ['Notas_Credito', datasets.creditNotes],
    ['Consignaciones', datasets.consignments],
  ];

  for (const [name, rows] of sheets) {
    const ws = XLSX.utils.json_to_sheet(
      rows.length > 0 ? rows.map(sanitizeRow) : [{ informacion: 'Sin registros' }],
    );
    XLSX.utils.book_append_sheet(wb, ws, name);
  }

  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  return Buffer.from(buf);
}

function rowsToUtf8Csv(rows: Record<string, unknown>[]): string {
  const ws = XLSX.utils.json_to_sheet(
    rows.length > 0 ? rows.map(sanitizeRow) : [{ informacion: 'Sin registros' }],
  );
  return '\uFEFF' + XLSX.utils.sheet_to_csv(ws);
}

export async function buildBackupZipBuffer(datasets: BackupDatasets): Promise<Buffer> {
  const zip = new JSZip();
  zip.file('Respaldo_Copaques.xlsx', buildBackupWorkbook('xlsx', datasets));
  zip.file('csv/cuadres.csv', rowsToUtf8Csv(datasets.closures));
  zip.file('csv/facturas_contado.csv', rowsToUtf8Csv(datasets.invoices));
  zip.file('csv/recibos_caja.csv', rowsToUtf8Csv(datasets.receipts));
  zip.file('csv/notas_credito.csv', rowsToUtf8Csv(datasets.creditNotes));
  zip.file('csv/consignaciones.csv', rowsToUtf8Csv(datasets.consignments));
  zip.file(
    'resumen.json',
    JSON.stringify(
      {
        generadoEn: new Date().toISOString(),
        cuadres: datasets.closures.length,
        facturasContado: datasets.invoices.length,
        recibosCaja: datasets.receipts.length,
        notasCredito: datasets.creditNotes.length,
        consignaciones: datasets.consignments.length,
      },
      null,
      2,
    ),
  );
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

const EXCLUDED_DIRS = new Set([
  'node_modules',
  'dist',
  '.git',
  '.aistudio',
  '.vite',
  'coverage',
]);

const EXCLUDED_FILES = new Set([
  '.env',
  '.env.local',
  '.env.development',
  '.env.production',
  '.env.test',
  'bun.lock',
  'bun.lockb',
  'firebase-applet-config.json',
  'firebase.ts',
  'firebase-admin.ts',
  'image_4458f9a8.png',
  'image_41955b5e.png',
  'image_1a0e9826.png',
  'image_b5f4dac8.png',
  '.DS_Store',
]);

/**
 * Packages the clean Railway-ready project source code into a ZIP buffer,
 * strictly confined to process.cwd() and excluding secrets, build artifacts, and node_modules.
 */
export async function buildProjectSourceZipBuffer(): Promise<Buffer> {
  const baseDir = path.resolve(process.cwd());
  const zip = new JSZip();

  const walk = (currentDir: string, relativePrefix: string): void => {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const fullPath = path.resolve(currentDir, entry.name);
      if (!fullPath.startsWith(baseDir + path.sep)) continue;

      if (entry.isDirectory()) {
        if (EXCLUDED_DIRS.has(entry.name)) continue;
        walk(fullPath, relativePrefix ? `${relativePrefix}/${entry.name}` : entry.name);
      } else if (entry.isFile()) {
        if (EXCLUDED_FILES.has(entry.name)) continue;
        if (entry.name.startsWith('.env.') && entry.name !== '.env.example') continue;
        if (entry.name.endsWith('.log')) continue;

        const zipPath = relativePrefix ? `${relativePrefix}/${entry.name}` : entry.name;
        zip.file(zipPath, fs.readFileSync(fullPath));
      }
    }
  };

  walk(baseDir, '');
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
