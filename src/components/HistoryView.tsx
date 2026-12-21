import React, { useEffect, useState } from 'react';
import { ExternalLink, FileDown, Trash2 } from 'lucide-react';
import { formatCOP, formatShortDateCO } from '../core/formatters.ts';
import {
  apiFetch,
  downloadAuthenticatedFile,
  type BranchSummary,
  type SessionUser,
} from '../lib/api.ts';

interface HistoryItem {
  id: number;
  branchId: number;
  branchName: string;
  closureDate: string;
  status: 'open' | 'closed';
  reviewStatus: 'pending_review' | 'approved' | 'returned';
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
}

interface HistoryViewProps {
  user: SessionUser;
  branches: BranchSummary[];
  selectedBranchId: number | null;
  onOpenClosure: (branchId: number, date: string) => void;
}

const REVIEW_LABEL: Record<string, string> = {
  pending_review: 'Pendiente de revisión',
  approved: 'Revisado',
  returned: 'Devuelto con cambios',
};

export function HistoryView({
  user,
  branches,
  selectedBranchId,
  onOpenClosure,
}: HistoryViewProps) {
  const [branchFilter, setBranchFilter] = useState<string>(
    user.role === 'cashier'
      ? String(user.branchId ?? '')
      : selectedBranchId
        ? String(selectedBranchId)
        : '',
  );
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [reviewFilter, setReviewFilter] = useState('');
  const [items, setItems] = useState<HistoryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);

  const loadHistory = async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (branchFilter) qs.set('branchId', branchFilter);
      if (fromDate) qs.set('from', fromDate);
      if (toDate) qs.set('to', toDate);
      if (statusFilter) qs.set('status', statusFilter);
      if (reviewFilter) qs.set('reviewStatus', reviewFilter);

      const data = await apiFetch<{ items: HistoryItem[] }>(
        `/api/closures/history?${qs.toString()}`,
      );
      setItems(data.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error cargando historial.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadHistory();
  }, [branchFilter, fromDate, toDate, statusFilter, reviewFilter]);

  const handleSoftDelete = async (id: number) => {
    try {
      await apiFetch(`/api/admin/closures/${id}`, { method: 'DELETE' });
      setConfirmDeleteId(null);
      await loadHistory();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo eliminar el cuadre.');
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Historial de cuadres</h1>
        <p className="text-sm text-slate-500 mt-1">
          Consulta cierres anteriores por fecha y estado, reabre días o descarga el informe PDF.
        </p>
      </div>

      {/* Filters bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 grid grid-cols-1 md:grid-cols-5 gap-3">
        {user.role !== 'cashier' && (
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">Sede</label>
            <select
              value={branchFilter}
              onChange={(e) => setBranchFilter(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
            >
              <option value="">Todas las sedes</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </div>
        )}

        <div>
          <label className="block text-xs font-medium text-slate-600 mb-1">Desde</label>
          <input
            type="date"
            value={fromDate}
            onChange={(e) => setFromDate(e.target.value)}
            className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
          />
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-600 mb-1">Hasta</label>
          <input
            type="date"
            value={toDate}
            onChange={(e) => setToDate(e.target.value)}
            className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
          />
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-600 mb-1">Cierre</label>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
          >
            <option value="">Todos</option>
            <option value="open">Abierto</option>
            <option value="closed">Cerrado</option>
          </select>
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-600 mb-1">Revisión</label>
          <select
            value={reviewFilter}
            onChange={(e) => setReviewFilter(e.target.value)}
            className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
          >
            <option value="">Todos</option>
            <option value="pending_review">Pendiente de revisión</option>
            <option value="approved">Revisado</option>
            <option value="returned">Devuelto con cambios</option>
          </select>
        </div>
      </div>

      {error && (
        <div className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-4 py-3">
          {error}
        </div>
      )}

      {/* Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-left text-xs font-semibold text-slate-600">
                <th className="py-3 px-4">Fecha</th>
                {user.role !== 'cashier' && <th className="py-3 px-4">Sede</th>}
                <th className="py-3 px-4 text-right">Efectivo</th>
                <th className="py-3 px-4 text-right">Tarjeta</th>
                <th className="py-3 px-4 text-right">A consignar</th>
                <th className="py-3 px-4 text-right">Consignado</th>
                <th className="py-3 px-4 text-right">Diferencia</th>
                <th className="py-3 px-4">Estado</th>
                <th className="py-3 px-4 text-right">Acciones</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                Array.from({ length: 5 }).map((_, i) => (
                  <tr key={i}>
                    <td colSpan={9} className="py-3.5 px-4">
                      <div className="h-4 bg-slate-100 rounded w-full animate-pulse" />
                    </td>
                  </tr>
                ))
              ) : items.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-12 text-center text-slate-500">
                    No hay cuadres registrados con los filtros seleccionados.
                  </td>
                </tr>
              ) : (
                items.map((row) => {
                  const diff = Number(row.difference);
                  const diffClass =
                    diff === 0
                      ? 'text-emerald-700 font-semibold'
                      : diff > 0
                        ? 'text-amber-700 font-semibold'
                        : 'text-red-700 font-semibold';

                  return (
                    <tr
                      key={row.id}
                      className={`hover:bg-slate-50/80 transition-colors ${
                        row.reviewStatus === 'returned' ? 'bg-red-50/30' : ''
                      }`}
                    >
                      <td className="py-3 px-4 font-mono-num text-slate-900 whitespace-nowrap">
                        {formatShortDateCO(row.closureDate)}
                      </td>
                      {user.role !== 'cashier' && (
                        <td className="py-3 px-4 font-medium text-slate-900 whitespace-nowrap">
                          {row.branchName}
                        </td>
                      )}
                      <td className="py-3 px-4 text-right font-mono-num text-slate-800 whitespace-nowrap">
                        {formatCOP(Number(row.cashSales))}
                      </td>
                      <td className="py-3 px-4 text-right font-mono-num text-slate-600 whitespace-nowrap">
                        {formatCOP(Number(row.cardSales))}
                      </td>
                      <td className="py-3 px-4 text-right font-mono-num font-medium text-slate-900 whitespace-nowrap">
                        {formatCOP(Number(row.cashToConsign))}
                      </td>
                      <td className="py-3 px-4 text-right font-mono-num text-slate-800 whitespace-nowrap">
                        {formatCOP(Number(row.consignedTotal))}
                      </td>
                      <td className={`py-3 px-4 text-right font-mono-num whitespace-nowrap ${diffClass}`}>
                        {formatCOP(diff)}
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap text-xs">
                        <span className="font-medium text-slate-800">
                          {row.status === 'closed' ? 'Cerrado' : 'Abierto'}
                        </span>
                        <span className="mx-1.5 text-slate-300">·</span>
                        <span
                          className={
                            row.reviewStatus === 'approved'
                              ? 'text-emerald-700 font-medium'
                              : row.reviewStatus === 'returned'
                                ? 'text-red-700 font-medium'
                                : 'text-amber-700 font-medium'
                          }
                        >
                          {REVIEW_LABEL[row.reviewStatus] ?? row.reviewStatus}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-2">
                          <button
                            onClick={() => onOpenClosure(row.branchId, row.closureDate)}
                            className="inline-flex items-center gap-1 text-xs font-medium text-[#0E7A2A] hover:underline whitespace-nowrap"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                            Abrir
                          </button>
                          <button
                            onClick={() =>
                              void downloadAuthenticatedFile(
                                `/api/closures/${row.id}/pdf`,
                                `Informe_${row.closureDate}.pdf`,
                              )
                            }
                            className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900 whitespace-nowrap"
                            title="Descargar PDF"
                          >
                            <FileDown className="w-3.5 h-3.5" />
                            PDF
                          </button>
                          {user.role === 'developer' &&
                            (confirmDeleteId === row.id ? (
                              <button
                                onClick={() => void handleSoftDelete(row.id)}
                                className="text-xs font-semibold text-red-700 hover:underline whitespace-nowrap"
                              >
                                Confirmar
                              </button>
                            ) : (
                              <button
                                onClick={() => setConfirmDeleteId(row.id)}
                                className="text-slate-400 hover:text-red-600 transition-colors"
                                title="Mover a eliminados"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            ))}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
