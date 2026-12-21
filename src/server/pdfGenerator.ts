import fs from 'fs';
import path from 'path';
import PDFDocument from 'pdfkit';
import { eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { appSettings } from '../db/schema.ts';
import { formatCOP, formatLongSpanishDate, formatShortDateCO } from '../core/formatters.ts';
import type { getClosureFullDetail } from './closureService.ts';

type ClosureDetail = Awaited<ReturnType<typeof getClosureFullDetail>>;

const DEFAULT_LOGO_PUBLIC = 'public/assets/aistudio/image_f6a82f85.png';
const DEFAULT_LOGO_DIST = 'dist/assets/aistudio/image_f6a82f85.png';

const REVIEW_STATUS_LABELS: Record<string, string> = {
  pending_review: 'Pendiente de revisión',
  approved: 'Revisado',
  returned: 'Devuelto con cambios',
};

const DIFF_STATUS_LABELS: Record<string, string> = {
  balanced: 'CUADRADO',
  pending: 'PENDIENTE (pasa al día siguiente)',
  surplus: 'SOBRANTE (para revisión)',
};

async function loadLogoBuffer(): Promise<Buffer | null> {
  try {
    const rows = await db
      .select()
      .from(appSettings)
      .where(eq(appSettings.key, 'company_logo_base64'))
      .limit(1);

    if (rows.length > 0 && rows[0].value) {
      return Buffer.from(rows[0].value, 'base64');
    }
  } catch (err) {
    console.error('Error cargando logo configurado:', err);
  }

  // Fallback to official Copaques logo
  try {
    const baseDir = process.cwd();
    const candidates = [
      path.resolve(baseDir, DEFAULT_LOGO_PUBLIC),
      path.resolve(baseDir, DEFAULT_LOGO_DIST),
    ];
    for (const candidate of candidates) {
      if (candidate.startsWith(baseDir + path.sep) && fs.existsSync(candidate)) {
        return fs.readFileSync(candidate);
      }
    }
  } catch (err) {
    console.error('Error leyendo logo por defecto:', err);
  }

  return null;
}

/**
 * Generates the daily cash reconciliation PDF in memory using pdfkit
 * following the Sika Center / Copaques "INFORME DIARIO DE VENTAS" visual format.
 */
export async function generateDailyReportPdf(detail: ClosureDetail): Promise<Buffer> {
  const logoBuffer = await loadLogoBuffer();
  const settingsRows = await db.select().from(appSettings);
  const settingsMap = new Map(settingsRows.map((s) => [s.key, s.value]));

  const reportTitle = settingsMap.get('report_title') || 'INFORME DIARIO DE VENTAS';
  const companyName = settingsMap.get('company_name') || 'COPAQUES';

  return new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'LETTER',
      margin: 42,
      info: {
        Title: `${reportTitle} - ${detail.branch?.name ?? 'Sede'} - ${detail.closure.closureDate}`,
        Author: companyName,
      },
    });

    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const pageWidth = doc.page.width - 84; // 612 - 84 = 528
    const leftX = 42;
    const HEADER_BLUE = '#D9EAF7';
    const NAVY = '#0E7A2A';
    const BRAND_LIME = '#C8DB1F';
    const BORDER = '#94A3B8';
    const TEXT_DARK = '#181A18';
    const TEXT_MUTED = '#475569';
    const YELLOW_BG = '#FEF9C3';
    const YELLOW_BORDER = '#CA8A04';

    let y = 36;

    // Header block: Official horizontal Copaques logo left + Title right
    if (logoBuffer) {
      try {
        doc.image(logoBuffer, leftX, y, { fit: [152, 66] });
      } catch {
        // Ignore corrupt logo image
      }
    }

    const titleX = logoBuffer ? leftX + 166 : leftX;
    const titleW = logoBuffer ? pageWidth - 166 : pageWidth;

    doc
      .font('Helvetica-Bold')
      .fontSize(14.5)
      .fillColor(TEXT_DARK)
      .text(reportTitle, titleX, y + 2, { width: titleW, align: 'left' });

    doc
      .font('Helvetica-Bold')
      .fontSize(11)
      .fillColor(NAVY)
      .text(`${companyName} — ${detail.branch?.name ?? 'Sede'}`, titleX, y + 22, {
        width: titleW,
      });

    doc
      .font('Helvetica')
      .fontSize(9.5)
      .fillColor(TEXT_MUTED)
      .text(formatLongSpanishDate(detail.closure.closureDate), titleX, y + 38, {
        width: titleW,
      });

    const reviewLabel =
      REVIEW_STATUS_LABELS[detail.closure.reviewStatus] ?? detail.closure.reviewStatus;
    const closureLabel = detail.closure.status === 'closed' ? 'Día cerrado' : 'Día abierto';
    doc
      .font('Helvetica-Bold')
      .fontSize(8.5)
      .fillColor(TEXT_DARK)
      .text(`Estado: ${closureLabel} · Revisión: ${reviewLabel}`, titleX, y + 53, {
        width: titleW,
      });

    y += 76;

    // Brand two-tone divider line (Copaques green + lime)
    doc
      .strokeColor(NAVY)
      .lineWidth(2)
      .moveTo(leftX, y)
      .lineTo(leftX + pageWidth * 0.72, y)
      .stroke();
    doc
      .strokeColor(BRAND_LIME)
      .lineWidth(2)
      .moveTo(leftX + pageWidth * 0.72, y)
      .lineTo(leftX + pageWidth, y)
      .stroke();
    y += 12;

    const ensureSpace = (neededHeight: number) => {
      if (y + neededHeight > doc.page.height - 54) {
        doc.addPage();
        y = 42;
      }
    };

    const drawSectionHeader = (title: string) => {
      ensureSpace(46);
      doc
        .rect(leftX, y, pageWidth, 20)
        .fillAndStroke(HEADER_BLUE, BORDER);
      doc
        .font('Helvetica-Bold')
        .fontSize(9.5)
        .fillColor(NAVY)
        .text(title, leftX + 8, y + 5, { width: pageWidth - 16, lineBreak: false, ellipsis: true });
      y += 20;
    };

    const drawKeyValueRow = (
      label: string,
      value: string,
      options?: { bold?: boolean; bg?: string; valueColor?: string },
    ) => {
      ensureSpace(20);
      const rowH = 20;
      if (options?.bg) {
        doc.rect(leftX, y, pageWidth, rowH).fillAndStroke(options.bg, BORDER);
      } else {
        doc.rect(leftX, y, pageWidth, rowH).strokeColor(BORDER).lineWidth(0.6).stroke();
      }
      doc
        .font(options?.bold ? 'Helvetica-Bold' : 'Helvetica')
        .fontSize(9.5)
        .fillColor(TEXT_DARK)
        .text(label, leftX + 8, y + 5, { width: pageWidth - 150, lineBreak: false, ellipsis: true });
      doc
        .font(options?.bold ? 'Helvetica-Bold' : 'Helvetica')
        .fontSize(9.5)
        .fillColor(options?.valueColor ?? TEXT_DARK)
        .text(value, leftX + pageWidth - 142, y + 5, {
          width: 134,
          align: 'right',
          lineBreak: false,
        });
      y += rowH;
    };

    // 1. NOTAS CRÉDITO EN EFECTIVO
    drawSectionHeader('NOTAS CRÉDITO PAGADAS EN EFECTIVO');
    if (detail.creditNotes.length === 0) {
      drawKeyValueRow('Sin notas crédito registradas en esta fecha', formatCOP(0));
    } else {
      // Sub-header
      ensureSpace(38);
      doc.rect(leftX, y, pageWidth, 18).fillAndStroke('#F1F5F9', BORDER);
      doc.font('Helvetica-Bold').fontSize(8.5).fillColor(TEXT_MUTED);
      doc.text('N° Nota Crédito', leftX + 8, y + 5, { width: 95, lineBreak: false });
      doc.text('Concepto', leftX + 108, y + 5, { width: 300, lineBreak: false });
      doc.text('Valor', leftX + pageWidth - 110, y + 5, { width: 102, align: 'right', lineBreak: false });
      y += 18;

      for (const nc of detail.creditNotes) {
        ensureSpace(19);
        doc.rect(leftX, y, pageWidth, 19).strokeColor(BORDER).lineWidth(0.5).stroke();
        doc.font('Helvetica').fontSize(9).fillColor(TEXT_DARK);
        doc.text(nc.noteNumber, leftX + 8, y + 5, { width: 95, lineBreak: false, ellipsis: true });
        doc.text(nc.concept, leftX + 108, y + 5, { width: 300, lineBreak: false, ellipsis: true });
        doc.text(formatCOP(Number(nc.amount)), leftX + pageWidth - 110, y + 5, {
          width: 102,
          align: 'right',
          lineBreak: false,
        });
        y += 19;
      }
      drawKeyValueRow('Total Notas Crédito en Efectivo', formatCOP(Number(detail.closure.cashCreditNotesTotal)), {
        bold: true,
        bg: '#F8FAFC',
      });
    }

    y += 12;

    // 2. RESUMEN DE VENTAS Y EFECTIVO A CONSIGNAR
    drawSectionHeader('RESUMEN DE VENTAS Y EFECTIVO A CONSIGNAR');
    drawKeyValueRow('Ventas en Efectivo (Contado 200)', formatCOP(Number(detail.closure.cashSales)));
    drawKeyValueRow('Ventas con Tarjeta (Débito / Crédito)', formatCOP(Number(detail.closure.cardSales)));
    drawKeyValueRow('TOTAL VENTAS', formatCOP(Number(detail.closure.totalSales)), {
      bold: true,
      bg: '#F8FAFC',
    });
    drawKeyValueRow(
      'Recibos de Caja en Efectivo',
      formatCOP(Number(detail.closure.cashReceiptsTotal)),
    );
    if (Number(detail.closure.cardReceiptsTotal) > 0) {
      drawKeyValueRow(
        'Recibos de Caja con Tarjeta (informativo, no suma al efectivo)',
        formatCOP(Number(detail.closure.cardReceiptsTotal)),
        { valueColor: TEXT_MUTED },
      );
    }
    drawKeyValueRow(
      '(-) Notas Crédito en Efectivo',
      formatCOP(Number(detail.closure.cashCreditNotesTotal)),
    );
    drawKeyValueRow(
      '(+) Pendiente Anterior',
      formatCOP(Number(detail.closure.previousPendingBalance)),
    );
    drawKeyValueRow(
      'EFECTIVO A CONSIGNAR',
      formatCOP(Number(detail.closure.cashToConsign)),
      { bold: true, bg: HEADER_BLUE, valueColor: NAVY },
    );

    y += 12;

    // 3. CONSIGNADO EN (CELTA)
    drawSectionHeader('CONSIGNADO EN');
    ensureSpace(38);
    doc.rect(leftX, y, pageWidth, 18).fillAndStroke('#F1F5F9', BORDER);
    doc.font('Helvetica-Bold').fontSize(8.5).fillColor(TEXT_MUTED);
    doc.text('Fecha', leftX + 8, y + 5, { width: 90, lineBreak: false });
    doc.text('Destino', leftX + 102, y + 5, { width: 110, lineBreak: false });
    doc.text('Referencia', leftX + 216, y + 5, { width: 195, lineBreak: false });
    doc.text('Valor', leftX + pageWidth - 110, y + 5, { width: 102, align: 'right', lineBreak: false });
    y += 18;

    if (detail.consignments.length === 0) {
      ensureSpace(20);
      doc.rect(leftX, y, pageWidth, 20).strokeColor(BORDER).lineWidth(0.5).stroke();
      doc
        .font('Helvetica')
        .fontSize(9)
        .fillColor(TEXT_MUTED)
        .text('Sin consignaciones registradas a Celta', leftX + 8, y + 5, {
          width: pageWidth - 16,
          lineBreak: false,
        });
      y += 20;
    } else {
      for (const c of detail.consignments) {
        ensureSpace(19);
        doc.rect(leftX, y, pageWidth, 19).strokeColor(BORDER).lineWidth(0.5).stroke();
        doc.font('Helvetica').fontSize(9).fillColor(TEXT_DARK);
        doc.text(formatShortDateCO(c.consignmentDate), leftX + 8, y + 5, { width: 90, lineBreak: false });
        doc.text(c.destination || 'Celta', leftX + 102, y + 5, { width: 110, lineBreak: false, ellipsis: true });
        doc.text(c.reference || '—', leftX + 216, y + 5, { width: 195, lineBreak: false, ellipsis: true });
        doc.text(formatCOP(Number(c.amount)), leftX + pageWidth - 110, y + 5, {
          width: 102,
          align: 'right',
          lineBreak: false,
        });
        y += 19;
      }
    }

    drawKeyValueRow('TOTAL CONSIGNADO', formatCOP(Number(detail.closure.consignedTotal)), {
      bold: true,
      bg: '#F8FAFC',
    });

    const diffVal = Number(detail.closure.difference);
    const diffStatusLabel =
      DIFF_STATUS_LABELS[detail.closure.differenceStatus] ?? detail.closure.differenceStatus;
    const diffColor =
      diffVal === 0 ? '#16A34A' : diffVal > 0 ? '#B45309' : '#DC2626';

    drawKeyValueRow(
      `DIFERENCIA (${diffStatusLabel})`,
      formatCOP(diffVal),
      { bold: true, bg: '#F8FAFC', valueColor: diffColor },
    );

    y += 14;

    // 4. NOTAS ADICIONALES (yellow box — paginates safely when comments are long)
    const commentLines =
      detail.comments.length > 0
        ? detail.comments.map((c) => {
            const prefix =
              c.commentType === 'return_reason'
                ? '[Devolución] '
                : c.commentType === 'reopen_note'
                  ? '[Reapertura] '
                  : '';
            const cleanBody = String(c.body ?? '').replace(/\s+/g, ' ').trim();
            return `• ${prefix}${c.authorDisplayName}: ${cleanBody}`;
          })
        : ['Sin observaciones adicionales registradas para este día.'];

    doc.font('Helvetica').fontSize(9);
    const maxBoxBodyHeight = doc.page.height - 150;
    const chunksOfLines: string[][] = [];
    let currentChunk: string[] = [];
    let currentHeight = 0;

    for (const line of commentLines) {
      const safeLine = line.length > 900 ? `${line.slice(0, 897)}...` : line;
      const h = doc.heightOfString(safeLine, { width: pageWidth - 20 }) + 3;
      if (currentChunk.length > 0 && currentHeight + h > maxBoxBodyHeight) {
        chunksOfLines.push(currentChunk);
        currentChunk = [safeLine];
        currentHeight = h;
      } else {
        currentChunk.push(safeLine);
        currentHeight += h;
      }
    }
    if (currentChunk.length > 0) {
      chunksOfLines.push(currentChunk);
    }

    chunksOfLines.forEach((chunk, chunkIdx) => {
      const chunkText = chunk.join('\n');
      doc.font('Helvetica').fontSize(9);
      const textH = doc.heightOfString(chunkText, { width: pageWidth - 20 });
      const boxHeight = Math.max(54, textH + 30);

      ensureSpace(boxHeight + 16);

      doc
        .rect(leftX, y, pageWidth, boxHeight)
        .fillAndStroke(YELLOW_BG, YELLOW_BORDER);
      doc
        .font('Helvetica-Bold')
        .fontSize(9)
        .fillColor('#854D0E')
        .text(
          chunkIdx === 0 ? 'NOTAS ADICIONALES' : 'NOTAS ADICIONALES (continuación)',
          leftX + 10,
          y + 7,
          { width: pageWidth - 20, lineBreak: false },
        );
      doc
        .font('Helvetica')
        .fontSize(9)
        .fillColor(TEXT_DARK)
        .text(chunkText, leftX + 10, y + 22, { width: pageWidth - 20 });

      y += boxHeight + 12;
    });

    y += 4;

    // 5. PERSONA RESPONSABLE Y ESTADO DE REVISIÓN
    ensureSpace(58);
    const halfW = (pageWidth - 12) / 2;

    doc.rect(leftX, y, halfW, 46).strokeColor(BORDER).lineWidth(0.7).stroke();
    doc
      .font('Helvetica-Bold')
      .fontSize(8)
      .fillColor(TEXT_MUTED)
      .text('PERSONA RESPONSABLE', leftX + 8, y + 6, { width: halfW - 16, lineBreak: false });
    doc
      .font('Helvetica-Bold')
      .fontSize(10.5)
      .fillColor(TEXT_DARK)
      .text(detail.closure.responsiblePerson || 'Sin especificar', leftX + 8, y + 22, {
        width: halfW - 16,
        lineBreak: false,
        ellipsis: true,
      });

    const rightBoxX = leftX + halfW + 12;
    doc.rect(rightBoxX, y, halfW, 46).strokeColor(BORDER).lineWidth(0.7).stroke();
    doc
      .font('Helvetica-Bold')
      .fontSize(8)
      .fillColor(TEXT_MUTED)
      .text('ESTADO DE REVISIÓN', rightBoxX + 8, y + 6, { width: halfW - 16, lineBreak: false });
    doc
      .font('Helvetica-Bold')
      .fontSize(10.5)
      .fillColor(NAVY)
      .text(`${closureLabel} — ${reviewLabel}`, rightBoxX + 8, y + 22, {
        width: halfW - 16,
        lineBreak: false,
        ellipsis: true,
      });

    doc.end();
  });
}
