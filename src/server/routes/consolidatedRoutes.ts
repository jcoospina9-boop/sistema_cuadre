import { and, asc, desc, eq, isNull, lte } from 'drizzle-orm';
import { Router } from 'express';
import { db } from '../../db/index.ts';
import { branches, dailyClosures } from '../../db/schema.ts';
import { getTodayBogota, isValidIsoDate } from '../../core/formatters.ts';
import { requireAuth, requireRole, type AuthRequest } from '../auth.ts';
import { computePreviousPendingForBranchDate } from '../closureService.ts';
import { buildConsolidatedExcelBuffer } from '../exportService.ts';
import { analyzeClosuresWithGemini } from '../geminiService.ts';

export const consolidatedRouter = Router();

const STATUS_LABELS: Record<string, string> = {
  open: 'Abierto',
  closed: 'Cerrado',
  not_started: 'Sin iniciar',
};

const REVIEW_LABELS: Record<string, string> = {
  pending_review: 'Pendiente de revisión',
  approved: 'Revisado',
  returned: 'Devuelto con cambios',
  not_started: 'Sin iniciar',
};

async function buildConsolidatedData(date: string) {
  const allBranches = await db
    .select()
    .from(branches)
    .where(and(eq(branches.isActive, true), isNull(branches.deletedAt)))
    .orderBy(asc(branches.id));

  const dayClosures = await db
    .select()
    .from(dailyClosures)
    .where(and(eq(dailyClosures.closureDate, date), isNull(dailyClosures.deletedAt)));

  const closureByBranch = new Map(dayClosures.map((c) => [c.branchId, c]));

  const rows = [];
  for (const b of allBranches) {
    const c = closureByBranch.get(b.id);
    if (c) {
      rows.push({
        branchId: b.id,
        branchCode: b.code,
        branchName: b.name,
        erpWarehouseName: b.erpWarehouseName,
        closureId: c.id,
        closureDate: date,
        status: c.status,
        reviewStatus: c.reviewStatus,
        responsiblePerson: c.responsiblePerson,
        cashSales: Number(c.cashSales),
        cardSales: Number(c.cardSales),
        totalSales: Number(c.totalSales),
        cashReceiptsTotal: Number(c.cashReceiptsTotal),
        cardReceiptsTotal: Number(c.cardReceiptsTotal),
        cashCreditNotesTotal: Number(c.cashCreditNotesTotal),
        previousPendingBalance: Number(c.previousPendingBalance),
        cashToConsign: Number(c.cashToConsign),
        consignedTotal: Number(c.consignedTotal),
        difference: Number(c.difference),
        differenceStatus: c.differenceStatus,
        hasAlert:
          c.status !== 'closed' ||
          Number(c.difference) !== 0 ||
          c.reviewStatus === 'returned',
      });
    } else {
      const prevPending = await computePreviousPendingForBranchDate(b.id, date);
      rows.push({
        branchId: b.id,
        branchCode: b.code,
        branchName: b.name,
        erpWarehouseName: b.erpWarehouseName,
        closureId: null,
        closureDate: date,
        status: 'not_started',
        reviewStatus: 'not_started',
        responsiblePerson: '',
        cashSales: 0,
        cardSales: 0,
        totalSales: 0,
        cashReceiptsTotal: 0,
        cardReceiptsTotal: 0,
        cashCreditNotesTotal: 0,
        previousPendingBalance: prevPending,
        cashToConsign: prevPending,
        consignedTotal: 0,
        difference: prevPending,
        differenceStatus: prevPending > 0 ? 'pending' : 'balanced',
        hasAlert: true,
      });
    }
  }

  const totals = {
    cashSales: rows.reduce((s, r) => s + r.cashSales, 0),
    cardSales: rows.reduce((s, r) => s + r.cardSales, 0),
    totalSales: rows.reduce((s, r) => s + r.totalSales, 0),
    cashReceiptsTotal: rows.reduce((s, r) => s + r.cashReceiptsTotal, 0),
    cashCreditNotesTotal: rows.reduce((s, r) => s + r.cashCreditNotesTotal, 0),
    previousPendingBalance: rows.reduce((s, r) => s + r.previousPendingBalance, 0),
    cashToConsign: rows.reduce((s, r) => s + r.cashToConsign, 0),
    consignedTotal: rows.reduce((s, r) => s + r.consignedTotal, 0),
    difference: rows.reduce((s, r) => s + r.difference, 0),
    closedBranches: rows.filter((r) => r.status === 'closed').length,
    approvedBranches: rows.filter((r) => r.reviewStatus === 'approved').length,
    returnedBranches: rows.filter((r) => r.reviewStatus === 'returned').length,
    branchesWithDifference: rows.filter((r) => r.difference !== 0).length,
    totalBranches: rows.length,
  };

  return { date, rows, totals };
}

consolidatedRouter.get(
  '/',
  requireAuth,
  requireRole('reviewer', 'developer'),
  async (req: AuthRequest, res) => {
    try {
      const date = String(req.query['date'] ?? '').trim() || getTodayBogota();
      if (!isValidIsoDate(date)) {
        res.status(400).json({ error: 'Fecha inválida.' });
        return;
      }
      const data = await buildConsolidatedData(date);
      res.json(data);
    } catch (error) {
      console.error('Error cargando consolidado:', error);
      res.status(500).json({ error: 'No fue posible cargar el consolidado.' });
    }
  },
);

consolidatedRouter.get(
  '/export',
  requireAuth,
  requireRole('reviewer', 'developer'),
  async (req: AuthRequest, res) => {
    try {
      const date = String(req.query['date'] ?? '').trim() || getTodayBogota();
      if (!isValidIsoDate(date)) {
        res.status(400).json({ error: 'Fecha inválida.' });
        return;
      }

      const data = await buildConsolidatedData(date);
      const buffer = buildConsolidatedExcelBuffer(
        date,
        data.rows.map((r) => ({
          branchName: r.branchName,
          erpWarehouseName: r.erpWarehouseName,
          closureDate: r.closureDate,
          cashSales: r.cashSales,
          cardSales: r.cardSales,
          totalSales: r.totalSales,
          cashReceiptsTotal: r.cashReceiptsTotal,
          cashCreditNotesTotal: r.cashCreditNotesTotal,
          previousPendingBalance: r.previousPendingBalance,
          cashToConsign: r.cashToConsign,
          consignedTotal: r.consignedTotal,
          difference: r.difference,
          statusLabel: STATUS_LABELS[r.status] ?? r.status,
          reviewStatusLabel: REVIEW_LABELS[r.reviewStatus] ?? r.reviewStatus,
          responsiblePerson: r.responsiblePerson,
        })),
      );

      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      );
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="Consolidado_Copaques_${date}.xlsx"`,
      );
      res.send(buffer);
    } catch (error) {
      console.error('Error exportando consolidado:', error);
      res.status(500).json({ error: 'No fue posible exportar el consolidado a Excel.' });
    }
  },
);

consolidatedRouter.post(
  '/insights',
  requireAuth,
  requireRole('reviewer', 'developer'),
  async (req: AuthRequest, res) => {
    try {
      const date = String(req.body?.date ?? '').trim() || getTodayBogota();
      if (!isValidIsoDate(date)) {
        res.status(400).json({ error: 'Fecha inválida.' });
        return;
      }

      const consolidated = await buildConsolidatedData(date);

      // Also include recent 30 records across all branches for trend/accumulation detection
      const recentHistory = await db
        .select({
          branchName: branches.name,
          date: dailyClosures.closureDate,
          status: dailyClosures.status,
          reviewStatus: dailyClosures.reviewStatus,
          cashSales: dailyClosures.cashSales,
          cardSales: dailyClosures.cardSales,
          cashCreditNotesTotal: dailyClosures.cashCreditNotesTotal,
          previousPendingBalance: dailyClosures.previousPendingBalance,
          difference: dailyClosures.difference,
        })
        .from(dailyClosures)
        .innerJoin(branches, eq(dailyClosures.branchId, branches.id))
        .where(and(lte(dailyClosures.closureDate, date), isNull(dailyClosures.deletedAt)))
        .orderBy(desc(dailyClosures.closureDate))
        .limit(45);

      const result = await analyzeClosuresWithGemini({
        scope: 'consolidated',
        referenceDate: date,
        dataPayload: {
          selectedDateSummary: consolidated.rows,
          totals: consolidated.totals,
          recentMultiBranchTrend: recentHistory,
        },
      });

      res.json(result);
    } catch (error) {
      console.error('Error en análisis Gemini consolidado:', error);
      res.json({
        available: false,
        model: process.env['GEMINI_MODEL'] || 'gemini-helium',
        findings: [],
        errorMessage: 'No fue posible ejecutar el análisis de IA en el consolidado.',
      });
    }
  },
);
