import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import {
  formatCOP,
  formatLongSpanishDate,
  isValidIsoDate,
  parseColombianNumber,
  parseErpDateToBogotaIso,
} from '../src/core/formatters.ts';
import {
  classifyPaymentMethods,
  isCashCondition200,
  resolveMixedPaymentInvoice,
} from '../src/core/paymentClassifier.ts';
import { parseErpWorkbook } from '../src/core/excelParser.ts';
import { calculateDailyReconciliation } from '../src/core/reconciliation.ts';
import { sanitizeSpreadsheetCell } from '../src/server/exportService.ts';

function buildWorkbookBuffer(
  headers: string[],
  rows: unknown[][],
  bookType: 'xls' | 'xlsx' | 'csv' = 'xlsx',
): Buffer {
  const aoa = [headers, ...rows];
  const sheet = XLSX.utils.aoa_to_sheet(aoa);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, sheet, 'DocumentoVentaDia');
  const out = XLSX.write(wb, { type: 'buffer', bookType });
  return Buffer.from(out);
}

describe('Formateo y parseo colombiano', () => {
  it('formatea pesos colombianos enteros correctamente', () => {
    expect(formatCOP(386595)).toBe('$386.595');
    expect(formatCOP(0)).toBe('$0');
    expect(formatCOP(-12500)).toBe('-$12.500');
  });

  it('formatea fecha larga en español estilo informe Sika Center', () => {
    expect(formatLongSpanishDate('2026-12-17')).toBe('jueves, diciembre 17, 2026');
  });

  it('parsea números enteros y formato colombiano con punto de miles y coma decimal', () => {
    expect(parseColombianNumber(26894)).toBe(26894);
    expect(parseColombianNumber('265.158,00')).toBe(265158);
    expect(parseColombianNumber('$ 1.250.000,00')).toBe(1250000);
    expect(parseColombianNumber('137.707')).toBe(137707);
    expect(parseColombianNumber('(45.000)')).toBe(-45000);
  });

  it('parsea fechas reales de Excel y texto con hora a. m. / p. m.', () => {
    expect(parseErpDateToBogotaIso('17/12/2026 9:15:00 a. m.')).toBe('2026-12-17');
    expect(parseErpDateToBogotaIso('18/12/2026 4:30:22 p. m.')).toBe('2026-12-18');
    expect(parseErpDateToBogotaIso(46373)).toBe('2026-12-17');
  });
});

describe('Clasificación de condición y formas de pago (reglas fijas por código)', () => {
  it('acepta solo condición que empiece por código 200', () => {
    expect(isCashCondition200('200 CONTADO')).toBe(true);
    expect(isCashCondition200('200')).toBe(true);
    expect(isCashCondition200('230 30 DIAS')).toBe(false);
    expect(isCashCondition200('260 60 DIAS')).toBe(false);
    expect(isCashCondition200('401 ANTICIPADO')).toBe(false);
    expect(isCashCondition200('')).toBe(false);
  });

  it('clasifica códigos 99, 98, 97, transferencias 96-x y reporta códigos no reconocidos', () => {
    const res = classifyPaymentMethods(
      '96-2 TRANSFERENCIA BANCOLOMBIA CORRIENTE, 99 EFECTIVO, 85 CHEQUE POSFECHADO',
    );
    expect(res.methods).toHaveLength(3);
    expect(res.methods[0].category).toBe('non_cash');
    expect(res.methods[1].category).toBe('cash');
    expect(res.methods[2].category).toBe('non_cash');
    expect(res.methods[2].unrecognized).toBe(true);
    expect(res.unrecognizedCodes).toContain('85');
  });
});

describe('Casos reales de Copaques (importación, mixtos y cálculo)', () => {
  it('Caso a) Rionegro 17/12/2026 (.xls): 47 filas, 12 contado (10 efectivo = $432.234, 2 BBVA = $173.207 ignoradas), 35 ignoradas por condición', () => {
    const headers = [
      'Bodega',
      'Comprobante',
      'Numero',
      'Fecha',
      'Cliente',
      'Condicion Pago',
      'Formas De Pago En Factura Concatenadas',
      'Valor Documento',
      'Comentario',
    ];

    const rows: unknown[][] = [];
    // 10 facturas en efectivo que suman $432.234
    const cashAmounts = [40000, 50000, 35000, 62234, 45000, 30000, 55000, 25000, 48000, 42000];
    expect(cashAmounts.reduce((a, b) => a + b, 0)).toBe(432234);
    cashAmounts.forEach((amt, idx) => {
      rows.push([
        '4 BODEGA RIONEGRO',
        'FV',
        String(5001 + idx),
        '17/12/2026 10:15:00 a. m.',
        `Cliente ${idx + 1}`,
        '200 CONTADO',
        '99 EFECTIVO',
        amt,
        idx === 0 ? 'Observación\ncon salto de línea' : '',
      ]);
    });

    // 2 facturas transferencia BBVA que suman $173.207 (se ignoran en efectivo y tarjeta)
    rows.push([
      '4 BODEGA RIONEGRO',
      'FV',
      '5011',
      '17/12/2026 11:00:00 a. m.',
      'Cliente BBVA 1',
      '200 CONTADO',
      '96-4 TRANSFERENCIA BANCO BBVA TD',
      100000,
      '',
    ]);
    rows.push([
      '4 BODEGA RIONEGRO',
      'FV',
      '5012',
      '17/12/2026 11:30:00 a. m.',
      'Cliente BBVA 2',
      '200 CONTADO',
      '96-4 TRANSFERENCIA BANCO BBVA TD',
      73207,
      '',
    ]);

    // 13 facturas a 30 días (230)
    for (let i = 0; i < 13; i++) {
      rows.push([
        '4 BODEGA RIONEGRO',
        'FV',
        String(6000 + i),
        '17/12/2026',
        `Crédito 30d ${i}`,
        '230 30 DIAS',
        '',
        120000,
        '',
      ]);
    }

    // 2 facturas a 60 días (260)
    for (let i = 0; i < 2; i++) {
      rows.push([
        '4 BODEGA RIONEGRO',
        'FV',
        String(7000 + i),
        '17/12/2026',
        `Crédito 60d ${i}`,
        '260 60 DIAS',
        '',
        250000,
        '',
      ]);
    }

    // 20 facturas anticipadas (401 ANTICIPADO con forma de pago vacía)
    for (let i = 0; i < 20; i++) {
      rows.push([
        '4 BODEGA RIONEGRO',
        'FV',
        String(8000 + i),
        '17/12/2026',
        `Anticipo ${i}`,
        '401 ANTICIPADO',
        '',
        50000,
        '',
      ]);
    }

    // Fila vacía al final típica del ERP
    rows.push(['', '', '', '', '', '', '', '', '']);

    // Generar archivo binario .xls real (BIFF8)
    const xlsBuffer = buildWorkbookBuffer(headers, rows, 'xls');
    const parsed = parseErpWorkbook(xlsBuffer, {
      targetDate: '2026-12-17',
      expectedWarehouse: '4 BODEGA RIONEGRO',
    });

    expect(parsed.ok).toBe(true);
    expect(parsed.totalRowsRead).toBe(47);
    expect(parsed.importedInvoices).toHaveLength(12);
    expect(parsed.ignoredConditionCount).toBe(35);

    const totalContadoDocs = parsed.importedInvoices.reduce(
      (sum, inv) => sum + inv.documentAmount,
      0,
    );
    expect(totalContadoDocs).toBe(605441);

    const calc = calculateDailyReconciliation({
      invoices: parsed.importedInvoices,
      receipts: [],
      creditNotes: [],
      consignments: [],
      previousPendingBalance: 0,
    });

    expect(calc.cashSales).toBe(432234);
    expect(calc.cardSales).toBe(0);
    expect(calc.totalSales).toBe(432234);
    expect(calc.cashToConsign).toBe(432234);
  });

  it('Caso b) Llanogrande 18/12/2026: 4 facturas contado con tarjeta (débito y crédito) = $656.444, efectivo = $0', () => {
    const headers = [
      'Numero',
      'Valor Documento',
      'Condicion Pago',
      'Formas De Pago En Factura Concatenadas',
      'Fecha',
      'Bodega',
    ];
    const rows = [
      ['1210', '265.158,00', '200 CONTADO', '98 TARJETA DE DEBITO', '18/12/2026', '1 SIKA CENTER LLANOGRANDE'],
      ['1211', '137.707,00', '200 CONTADO', '98 TARJETA DE DEBITO', '18/12/2026', '1 SIKA CENTER LLANOGRANDE'],
      ['1212', '191.112,00', '200 CONTADO', '97 TARJETA DE CREDITO', '18/12/2026', '1 SIKA CENTER LLANOGRANDE'],
      ['1213', '62.467,00', '200 CONTADO', '97 TARJETA DE CREDITO', '18/12/2026', '1 SIKA CENTER LLANOGRANDE'],
    ];

    const buf = buildWorkbookBuffer(headers, rows, 'xlsx');
    const parsed = parseErpWorkbook(buf, {
      targetDate: '2026-12-18',
      expectedWarehouse: '1 SIKA CENTER LLANOGRANDE',
    });

    expect(parsed.ok).toBe(true);
    const calc = calculateDailyReconciliation({
      invoices: parsed.importedInvoices,
      receipts: [],
      creditNotes: [],
      consignments: [],
      previousPendingBalance: 0,
    });

    expect(calc.cardSales).toBe(656444);
    expect(calc.cashSales).toBe(0);
    expect(calc.totalSales).toBe(656444);
    expect(calc.cashToConsign).toBe(0);
  });

  it('Caso c) Factura mixta "96-2 TRANSFERENCIA BANCOLOMBIA CORRIENTE, 99 EFECTIVO" de $100.000 con $40.000 efectivo', () => {
    const { methods } = classifyPaymentMethods(
      '96-2 TRANSFERENCIA BANCOLOMBIA CORRIENTE, 99 EFECTIVO',
    );
    expect(methods).toHaveLength(2);
    expect(methods[0].category).toBe('non_cash');
    expect(methods[1].category).toBe('cash');

    // Solo pedimos el índice 1 (99 EFECTIVO = 40.000); el resto ($60.000) es no efectivo
    const resolved = resolveMixedPaymentInvoice({
      documentAmount: 100000,
      methods,
      enteredAmounts: [{ index: 1, amount: 40000 }],
    });

    expect(resolved.valid).toBe(true);
    expect(resolved.cashAmount).toBe(40000);
    expect(resolved.cardAmount).toBe(0);
    expect(resolved.nonCashAmount).toBe(60000);

    // También valida que no se supere el valor de la factura
    const invalid = resolveMixedPaymentInvoice({
      documentAmount: 100000,
      methods,
      enteredAmounts: [{ index: 1, amount: 120000 }],
    });
    expect(invalid.valid).toBe(false);
  });

  it('Factura mixta de 2 formas efectivo + tarjeta calcula la segunda por diferencia automáticamente', () => {
    const { methods } = classifyPaymentMethods('99 EFECTIVO, 98 TARJETA DE DEBITO');
    const resolved = resolveMixedPaymentInvoice({
      documentAmount: 150000,
      methods,
      enteredAmounts: [{ index: 0, amount: 60000 }],
    });
    expect(resolved.valid).toBe(true);
    expect(resolved.cashAmount).toBe(60000);
    expect(resolved.cardAmount).toBe(90000);
    expect(resolved.nonCashAmount).toBe(0);
  });

  it('Caso d) Llanogrande 17/12/2026 (.xlsx con columnas en otro orden): ventas_efectivo 102.364, ventas_tarjeta 284.231, total 386.595, diferencia 0 con consignación a Celta', () => {
    // Columnas en orden diferente al de Rionegro
    const headers = [
      'Formas De Pago En Factura Concatenadas',
      'Condicion Pago',
      'Vendedor',
      'Valor Documento',
      'Numero',
      'Fecha',
      'Bodega',
    ];
    const rows = [
      ['99 EFECTIVO', '200 CONTADO', 'Ana', '22.015,00', '1199', '17/12/2026 8:10 a. m.', '1 SIKA CENTER LLANOGRANDE'],
      ['98 TARJETA DE DEBITO', '200 CONTADO', 'Ana', '122.644,00', '1200', '17/12/2026 9:00 a. m.', '1 SIKA CENTER LLANOGRANDE'],
      ['99 EFECTIVO', '200 CONTADO', 'Ana', '53.134,00', '1201', '17/12/2026 10:05 a. m.', '1 SIKA CENTER LLANOGRANDE'],
      ['', '401 ANTICIPADO', 'Ana', '27.000,00', '1202', '17/12/2026 11:00 a. m.', '1 SIKA CENTER LLANOGRANDE'],
      ['97 TARJETA DE CREDITO', '200 CONTADO', 'Ana', '161.587,00', '1203', '17/12/2026 2:15 p. m.', '1 SIKA CENTER LLANOGRANDE'],
      ['99 EFECTIVO', '200 CONTADO', 'Ana', '22.015,00', '1204', '17/12/2026 3:40 p. m.', '1 SIKA CENTER LLANOGRANDE'],
      ['99 EFECTIVO', '200 CONTADO', 'Ana', '5.200,00', '1205', '17/12/2026 4:50 p. m.', '1 SIKA CENTER LLANOGRANDE'],
    ];

    const buf = buildWorkbookBuffer(headers, rows, 'xlsx');
    const parsed = parseErpWorkbook(buf, {
      targetDate: '2026-12-17',
      expectedWarehouse: '1 SIKA CENTER LLANOGRANDE',
    });

    expect(parsed.ok).toBe(true);
    expect(parsed.totalRowsRead).toBe(7);
    expect(parsed.importedInvoices).toHaveLength(6);
    expect(parsed.ignoredConditionCount).toBe(1);

    const calc = calculateDailyReconciliation({
      invoices: parsed.importedInvoices,
      receipts: [],
      creditNotes: [],
      consignments: [{ amount: 102364 }],
      previousPendingBalance: 0,
    });

    expect(calc.cashSales).toBe(102364);
    expect(calc.cardSales).toBe(284231);
    expect(calc.totalSales).toBe(386595);
    expect(calc.cashToConsign).toBe(102364);
    expect(calc.consignedTotal).toBe(102364);
    expect(calc.difference).toBe(0);
    expect(calc.differenceStatus).toBe('balanced');
    expect(calc.canClose).toBe(true);
  });

  it('Valida bloqueo de cierre con mixtas sin resolver, recibos tarjeta informativos, notas crédito, arrastre y sobrante', () => {
    const calcBlocked = calculateDailyReconciliation({
      invoices: [
        { cashAmount: 100000, cardAmount: 0, isMixed: false, mixedResolved: true },
        { cashAmount: 0, cardAmount: 0, isMixed: true, mixedResolved: false },
      ],
      receipts: [
        { receiptType: 'cash', amount: 50000 },
        { receiptType: 'card', amount: 80000 }, // solo informativo, no afecta efectivo a consignar
      ],
      creditNotes: [{ amount: 20000 }],
      consignments: [{ amount: 120000 }],
      previousPendingBalance: 15000,
    });

    expect(calcBlocked.canClose).toBe(false);
    expect(calcBlocked.unresolvedMixedCount).toBe(1);
    expect(calcBlocked.cashReceiptsTotal).toBe(50000);
    expect(calcBlocked.cardReceiptsTotal).toBe(80000);
    // 100.000 + 50.000 - 20.000 + 15.000 = 145.000
    expect(calcBlocked.cashToConsign).toBe(145000);
    expect(calcBlocked.difference).toBe(25000);
    expect(calcBlocked.differenceStatus).toBe('pending');
    expect(calcBlocked.carryOverToNextDay).toBe(25000);

    // Sobrante (diferencia < 0)
    const calcSurplus = calculateDailyReconciliation({
      invoices: [{ cashAmount: 100000, cardAmount: 0, isMixed: false, mixedResolved: true }],
      receipts: [],
      creditNotes: [],
      consignments: [{ amount: 110000 }],
      previousPendingBalance: 0,
    });
    expect(calcSurplus.difference).toBe(-10000);
    expect(calcSurplus.differenceStatus).toBe('surplus');
    expect(calcSurplus.carryOverToNextDay).toBe(0);
  });

  it('Solicita mapeo manual cuando falta columna obligatoria y confirmación cuando cambia la bodega', () => {
    const badHeaders = ['ColA', 'ColB', 'ColC', 'ColD'];
    const buf = buildWorkbookBuffer(badHeaders, [['1', '1000', '200 CONTADO', '99 EFECTIVO']], 'csv');
    const needMap = parseErpWorkbook(buf, { targetDate: '2026-12-17' });
    expect(needMap.ok).toBe(false);
    expect(needMap.needsColumnMapping).toBe(true);
    expect(needMap.missingRequiredFields).toHaveLength(4);

    // Con mapeo manual funciona
    const mapped = parseErpWorkbook(buf, {
      targetDate: '2026-12-17',
      manualMapping: {
        numero: 'ColA',
        valor_documento: 'ColB',
        condicion_pago: 'ColC',
        formas_pago: 'ColD',
      },
    });
    expect(mapped.ok).toBe(true);
    expect(mapped.importedInvoices).toHaveLength(1);

    // Validación de bodega diferente
    const wrongWarehouseBuf = buildWorkbookBuffer(
      ['Bodega', 'Numero', 'Valor Documento', 'Condicion Pago', 'Formas De Pago En Factura Concatenadas'],
      [['4 BODEGA RIONEGRO', '100', '50000', '200 CONTADO', '99 EFECTIVO']],
      'xlsx',
    );
    const mismatch = parseErpWorkbook(wrongWarehouseBuf, {
      targetDate: '2026-12-17',
      expectedWarehouse: '1 SIKA CENTER LLANOGRANDE',
    });
    expect(mismatch.ok).toBe(false);
    expect(mismatch.needsWarehouseConfirmation).toBe(true);

    const confirmed = parseErpWorkbook(wrongWarehouseBuf, {
      targetDate: '2026-12-17',
      expectedWarehouse: '1 SIKA CENTER LLANOGRANDE',
      confirmWarehouseMismatch: true,
    });
    expect(confirmed.ok).toBe(true);
    expect(confirmed.importedInvoices).toHaveLength(1);
  });

  it('Nunca descarta facturas 200 CONTADO por tener una fecha diferente a la del cuadre', () => {
    const headers = [
      'Numero',
      'Fecha',
      'Condicion Pago',
      'Formas De Pago En Factura Concatenadas',
      'Valor Documento',
    ];
    const rows = [
      ['9001', '15/12/2026 9:00 a. m.', '200 CONTADO', '99 EFECTIVO', 50000],
      ['9002', '17/12/2026 11:30 a. m.', '200 CONTADO', '99 EFECTIVO', 75000],
      ['9003', '19/12/2026 3:15 p. m.', '200 CONTADO', '98 TARJETA DE DEBITO', 120000],
      ['9004', '', '200 CONTADO', '99 EFECTIVO', 25000],
    ];

    const buf = buildWorkbookBuffer(headers, rows, 'xlsx');
    const parsed = parseErpWorkbook(buf, { targetDate: '2026-12-17' });

    expect(parsed.ok).toBe(true);
    expect(parsed.ignoredDateCount).toBe(0);
    expect(parsed.importedInvoices).toHaveLength(4);
    expect(parsed.importedInvoices[0].invoiceDate).toBe('2026-12-15');
    expect(parsed.importedInvoices[2].invoiceDate).toBe('2026-12-19');
    expect(parsed.importedInvoices[3].invoiceDate).toBe('2026-12-17');

    const calc = calculateDailyReconciliation({
      invoices: parsed.importedInvoices,
      receipts: [],
      creditNotes: [],
      consignments: [],
      previousPendingBalance: 0,
    });
    expect(calc.cashSales).toBe(150000);
    expect(calc.cardSales).toBe(120000);
    expect(calc.totalSales).toBe(270000);
  });

  it('Unifica facturas repetidas dentro del mismo archivo sin duplicar montos', () => {
    const headers = [
      'Comprobante',
      'Numero',
      'Condicion Pago',
      'Formas De Pago En Factura Concatenadas',
      'Valor Documento',
    ];
    const rows = [
      ['FV', '3001', '200 CONTADO', '99 EFECTIVO', 80000],
      ['FV', '3001', '200 CONTADO', '99 EFECTIVO', 80000],
      ['FV', '3002', '200 CONTADO', '99 EFECTIVO', 20000],
    ];
    const buf = buildWorkbookBuffer(headers, rows, 'xlsx');
    const parsed = parseErpWorkbook(buf, { targetDate: '2026-12-17' });

    expect(parsed.ok).toBe(true);
    expect(parsed.duplicateInFileCount).toBe(1);
    expect(parsed.importedInvoices).toHaveLength(2);
    const calc = calculateDailyReconciliation({
      invoices: parsed.importedInvoices,
      receipts: [],
      creditNotes: [],
      consignments: [],
      previousPendingBalance: 0,
    });
    expect(calc.cashSales).toBe(100000);
  });

  it('Rechaza fechas inexistentes, montos desbordados y neutraliza inyección de fórmulas en Excel/CSV', () => {
    expect(isValidIsoDate('2026-02-28')).toBe(true);
    expect(isValidIsoDate('2026-02-31')).toBe(false);
    expect(isValidIsoDate('2026-13-01')).toBe(false);
    expect(parseErpDateToBogotaIso('31/02/2026')).toBeNull();
    expect(parseColombianNumber('99999999999999999999')).toBeNull();

    expect(sanitizeSpreadsheetCell('=SUM(A1:A5)')).toBe("'=SUM(A1:A5)");
    expect(sanitizeSpreadsheetCell('+1234')).toBe("'+1234");
    expect(sanitizeSpreadsheetCell('@cmd')).toBe("'@cmd");
    expect(sanitizeSpreadsheetCell('Cliente normal')).toBe('Cliente normal');
    expect(sanitizeSpreadsheetCell(45000)).toBe(45000);
  });
});
