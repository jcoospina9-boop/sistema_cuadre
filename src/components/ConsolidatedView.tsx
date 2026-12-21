import React, { useEffect, useState } from 'react';
import { ExternalLink, FileDown, FileSpreadsheet, Sparkles } from 'lucide-react';
import { formatCOP, formatLongSpanishDate } from '../core/formatters.ts';
import {
  apiFetch,
  downloadAuthenticatedFile,
  type GeminiAnalysisResult,
} from '../lib/api.ts';

interface ConsolidatedRow {
  branchId: number;
  branchCode: string;
  branchName: string;
  erpWarehouseName: string;
  closureId: number | null;
  closureDate: string;
  status: 'open' | 'closed' | 'not_started';
  reviewStatus: 'pending_review' | 'approved' | 'returned' | 'not_started';
  responsiblePerson: string;
  cashSales: number;
  cardSales: number;
  totalSales: number;
  cashReceiptsTotal: number;
  cashCreditNotesTotal: number;
  previousPendingBalance: number;
  cashToConsign: number;
  consignedTotal: number;
  difference: number;
  differenceStatus: 'balanced' | 'pending' | 'surplus';
  hasAlert: boolean;
}

interface ConsolidatedResponse {
  date: string;
  rows: ConsolidatedRow[];
  totals: {
    cashSales: number;
    cardSales: number;
    totalSales: number;
    cashReceiptsTotal: number;
    cashCreditNotesTotal: number;
    previousPendingBalance: number;
    cashToConsign: number;
    consignedTotal: number;
    difference: number;
    closedBranches: number;
    approvedBranches: number;
    returnedBranches: number;
    branchesWithDifference: number;
    totalBranches: number;
  };
}

interface ConsolidatedViewProps {
  date: string;
  onDateChange: (date: string) => void;
  onOpenBranchClosure: (branchId: number, date: string) => void;
}

const CLOSURE_STATUS_ES: Record<string, string> = {
  closed: 'Cerrado',
  open: 'Abierto',
  not_started: 'Sin iniciar',
};

const REVIEW_STATUS_ES: Record<string, string> = {
  approved: 'Revisado',
  pending_review: 'Pendiente revisión',
  returned: 'Devuelto',
  not_started: 'Sin iniciar',
};

export function ConsolidatedView({
  date,
  onDateChange,
  onOpenBranchClosure,
}: ConsolidatedViewProps) {
  const [data, setData] = useState<ConsolidatedResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [insights, setInsights] = useState<GeminiAnalysisResult | null>(null);
  const [loadingInsights, setLoadingInsights] = useState(false);

  const loadConsolidated = async () => {
    setLoading(true);
    setError(null);
    setInsights(null);
    try {
      const res = await apiFetch<ConsolidatedResponse>(
        `/api/consolidated?date=${encodeURIComponent(date)}`,
      );
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No fue posible cargar el consolidado.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadConsolidated();
  }, [date]);

  const handleAnalyzeConsolidated = async () => {
    setLoadingInsights(true);
    try {
      const res = await apiFetch<GeminiAnalysisResult>('/api/consolidated/insights', {
        method: 'POST',
        body: JSON.stringify({ date }),
      });
      setInsights(res);
    } catch {
      setInsights({
        available: false,
        model: '',
        findings: [],
        errorMessage: 'No fue posible ejecutar el análisis de IA en este momento.',
      });
    } finally {
      setLoadingInsights(false);
    }
  };

  return (
    <div className="space-y-6 pb-10">
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Consolidado multisede</h1>
          <p className="text-sm text-slate-500 mt-1">
            {formatLongSpanishDate(date)} · Seguimiento de las 9 sedes de Copaques
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <input
            type="date"
            aria-label="Fecha del consolidado"
            value={date}
            onChange={(e) => onDateChange(e.target.value)}
            className="px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg font-mono-num"
          />

          <button
            type="button"
            disabled={loadingInsights}
            onClick={() => void handleAnalyzeConsolidated()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium bg-white border border-slate-300 text-slate-800 rounded-lg hover:bg-slate-50 whitespace-nowrap"
          >
            <Sparkles className="w-4 h-4 text-amber-600" />
            {loadingInsights ? 'Analizando...' : 'Hallazgos IA'}
          </button>

          <button
            type="button"
            onClick={() =>
              void downloadAuthenticatedFile(
                `/api/consolidated/export?date=${encodeURIComponent(date)}`,
                `Consolidado_Copaques_${date}.xlsx`,
              )
            }
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold bg-[#0E7A2A] text-white rounded-lg hover:bg-[#0A5E1F] whitespace-nowrap"
          >
            <FileSpreadsheet className="w-4 h-4" />
            Exportar Excel
          </button>
        </div>
      </div>

      {error && (
        <div className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-4 py-3">
          {error}
        </div>
      )}

      {/* Summary KPI strip */}
      {data && (
        <div className="bg-white border border-slate-200 rounded-xl grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-slate-200">
          <div className="p-5">
            <p className="text-xs font-medium text-slate-500">Efectivo a consignar (9 sedes)</p>
            <p className="font-mono-num text-2xl font-semibold text-[#0E7A2A] mt-1">
              {formatCOP(data.totals.cashToConsign)}
            </p>
            <p className="text-xs text-slate-500 mt-1">
              Ventas efectivo: <span className="font-mono-num">{formatCOP(data.totals.cashSales)}</span>
            </p>
          </div>
          <div className="p-5">
            <p className="text-xs font-medium text-slate-500">Consignado a Celta</p>
            <p className="font-mono-num text-2xl font-semibold text-slate-900 mt-1">
              {formatCOP(data.totals.consignedTotal)}
            </p>
            <p className="text-xs text-slate-500 mt-1">
              Ventas tarjeta: <span className="font-mono-num">{formatCOP(data.totals.cardSales)}</span>
            </p>
          </div>
          <div className="p-5">
            <p className="text-xs font-medium text-slate-500">Diferencia total</p>
            <p
              className={`font-mono-num text-2xl font-semibold mt-1 ${
                data.totals.difference === 0
                  ? 'text-emerald-700'
                  : data.totals.difference > 0
                    ? 'text-amber-700'
                    : 'text-red-700'
              }`}
            >
              {formatCOP(data.totals.difference)}
            </p>
            <p className="text-xs text-slate-500 mt-1">
              {data.totals.branchesWithDifference} sede(s) con diferencia
            </p>
          </div>
          <div className="p-5">
            <p className="text-xs font-medium text-slate-500">Avance de cierre y revisión</p>
            <p className="font-mono-num text-2xl font-semibold text-slate-900 mt-1">
              {data.totals.closedBranches} / {data.totals.totalBranches}
            </p>
            <p className="text-xs text-slate-500 mt-1">
              {data.totals.approvedBranches} revisadas · {data.totals.returnedBranches} devueltas
            </p>
          </div>
        </div>
      )}

      {/* Gemini Consolidated Insights */}
      {insights && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
          <h2 className="text-sm font-semibold text-slate-900">
            Hallazgos del consolidado (análisis IA sobre cifras calculadas)
          </h2>
          {insights.errorMessage && (
            <p className="text-xs text-slate-600">{insights.errorMessage}</p>
          )}
          {insights.available && insights.findings.length === 0 && (
            <p className="text-xs text-slate-600">
              No se identificaron alertas atípicas en las cifras consolidadas del día.
            </p>
          )}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {insights.findings.map((f, idx) => (
              <div
                key={idx}
                className={`p-3.5 rounded-lg border text-xs ${
                  f.severity === 'crítico'
                    ? 'bg-red-50 border-red-200'
                    : f.severity === 'alerta'
                      ? 'bg-amber-50 border-amber-200'
                      : 'bg-slate-50 border-slate-200'
                }`}
              >
                <p className="font-semibold text-slate-900">
                  <span className="uppercase mr-1.5">[{f.severity}]</span>
                  {f.title}
                </p>
                <p className="text-slate-700 mt-1">{f.explanation}</p>
                <p className="text-[11px] text-slate-500 mt-1">
                  {f.branchName} · {f.date}
                </p>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 9-Branch Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-left font-semibold text-slate-600">
                <th className="py-3 px-3.5">Sede</th>
                <th className="py-3 px-3 text-right">Efectivo</th>
                <th className="py-3 px-3 text-right">Tarjeta</th>
                <th className="py-3 px-3 text-right">Recibos Ef.</th>
                <th className="py-3 px-3 text-right">NC Ef.</th>
                <th className="py-3 px-3 text-right">Pend. Ant.</th>
                <th className="py-3 px-3 text-right">A Consignar</th>
                <th className="py-3 px-3 text-right">Consignado</th>
                <th className="py-3 px-3 text-right">Diferencia</th>
                <th className="py-3 px-3">Estado</th>
                <th className="py-3 px-3.5 text-right">Acciones</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                Array.from({ length: 9 }).map((_, i) => (
                  <tr key={i}>
                    <td colSpan={11} className="py-3 px-4">
                      <div className="h-4 bg-slate-100 rounded animate-pulse" />
                    </td>
                  </tr>
                ))
              ) : (
                data?.rows.map((row) => {
                  const rowHighlight =
                    row.reviewStatus === 'returned'
                      ? 'bg-red-50/50'
                      : row.status !== 'closed' || row.difference !== 0
                        ? 'bg-amber-50/35'
                        : '';
                  const diffClass =
                    row.difference === 0
                      ? 'text-emerald-700 font-semibold'
                      : row.difference > 0
                        ? 'text-amber-700 font-semibold'
                        : 'text-red-700 font-semibold';

                  return (
                    <tr key={row.branchId} className={`hover:bg-slate-50/80 ${rowHighlight}`}>
                      <td className="py-3 px-3.5 font-semibold text-slate-900 whitespace-nowrap">
                        {row.branchName}
                      </td>
                      <td className="py-3 px-3 text-right font-mono-num text-slate-800 whitespace-nowrap">
                        {formatCOP(row.cashSales)}
                      </td>
                      <td className="py-3 px-3 text-right font-mono-num text-slate-600 whitespace-nowrap">
                        {formatCOP(row.cardSales)}
                      </td>
                      <td className="py-3 px-3 text-right font-mono-num text-slate-700 whitespace-nowrap">
                        {formatCOP(row.cashReceiptsTotal)}
                      </td>
                      <td className="py-3 px-3 text-right font-mono-num text-slate-700 whitespace-nowrap">
                        {formatCOP(row.cashCreditNotesTotal)}
                      </td>
                      <td className="py-3 px-3 text-right font-mono-num text-slate-700 whitespace-nowrap">
                        {formatCOP(row.previousPendingBalance)}
                      </td>
                      <td className="py-3 px-3 text-right font-mono-num font-semibold text-[#0E7A2A] whitespace-nowrap">
                        {formatCOP(row.cashToConsign)}
                      </td>
                      <td className="py-3 px-3 text-right font-mono-num text-slate-800 whitespace-nowrap">
                        {formatCOP(row.consignedTotal)}
                      </td>
                      <td className={`py-3 px-3 text-right font-mono-num whitespace-nowrap ${diffClass}`}>
                        {formatCOP(row.difference)}
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <span className="font-medium text-slate-800">
                          {CLOSURE_STATUS_ES[row.status]}
                        </span>
                        <span className="mx-1 text-slate-300">·</span>
                        <span
                          className={
                            row.reviewStatus === 'approved'
                              ? 'text-emerald-700 font-semibold'
                              : row.reviewStatus === 'returned'
                                ? 'text-red-700 font-semibold'
                                : 'text-amber-700 font-medium'
                          }
                        >
                          {REVIEW_STATUS_ES[row.reviewStatus]}
                        </span>
                      </td>
                      <td className="py-3 px-3.5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-2.5">
                          <button
                            type="button"
                            onClick={() => onOpenBranchClosure(row.branchId, date)}
                            className="inline-flex items-center gap-1 font-medium text-[#0E7A2A] hover:underline"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                            Revisar
                          </button>
                          {row.closureId && (
                            <button
                              type="button"
                              onClick={() =>
                                void downloadAuthenticatedFile(
                                  `/api/closures/${row.closureId}/pdf`,
                                  `Informe_${row.branchCode}_${date}.pdf`,
                                )
                              }
                              className="inline-flex items-center gap-1 text-slate-600 hover:text-slate-900"
                              title="Descargar informe PDF"
                            >
                              <FileDown className="w-3.5 h-3.5" />
                              PDF
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}

              {data && (
                <tr className="bg-slate-100/90 font-bold text-slate-900 border-t-2 border-slate-300">
                  <td className="py-3 px-3.5">TOTAL 9 SEDES</td>
                  <td className="py-3 px-3 text-right font-mono-num">{formatCOP(data.totals.cashSales)}</td>
                  <td className="py-3 px-3 text-right font-mono-num">{formatCOP(data.totals.cardSales)}</td>
                  <td className="py-3 px-3 text-right font-mono-num">{formatCOP(data.totals.cashReceiptsTotal)}</td>
                  <td className="py-3 px-3 text-right font-mono-num">{formatCOP(data.totals.cashCreditNotesTotal)}</td>
                  <td className="py-3 px-3 text-right font-mono-num">{formatCOP(data.totals.previousPendingBalance)}</td>
                  <td className="py-3 px-3 text-right font-mono-num text-[#0E7A2A]">{formatCOP(data.totals.cashToConsign)}</td>
                  <td className="py-3 px-3 text-right font-mono-num">{formatCOP(data.totals.consignedTotal)}</td>
                  <td className="py-3 px-3 text-right font-mono-num">{formatCOP(data.totals.difference)}</td>
                  <td colSpan={2} className="py-3 px-3 text-right text-slate-600 font-normal">
                    {data.totals.closedBranches}/{data.totals.totalBranches} cerradas
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
