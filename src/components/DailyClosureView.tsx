import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  FileDown,
  FileSpreadsheet,
  Lock,
  MessageSquare,
  Plus,
  RotateCcw,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import { FIELD_LABELS_ES, type CanonicalFieldKey, type RequiredFieldKey } from '../core/excelParser.ts';
import { formatCOP, formatLongSpanishDate, formatShortDateCO } from '../core/formatters.ts';
import type { BranchColumnMapping } from '../db/schema.ts';
import {
  ApiError,
  apiFetch,
  downloadAuthenticatedFile,
  type BranchSummary,
  type ClosureDetailResponse,
  type ClosureInvoiceItem,
  type GeminiAnalysisResult,
  type SessionUser,
} from '../lib/api.ts';

interface DailyClosureViewProps {
  user: SessionUser;
  branches: BranchSummary[];
  branchId: number;
  date: string;
  onBranchChange: (branchId: number) => void;
  onDateChange: (date: string) => void;
}

const REVIEW_LABEL: Record<string, string> = {
  pending_review: 'Pendiente de revisión',
  approved: 'Revisado',
  returned: 'Devuelto con cambios',
};

const DIFF_LABEL: Record<string, string> = {
  balanced: 'CUADRADO',
  pending: 'PENDIENTE',
  surplus: 'SOBRANTE',
};

const ALL_MAPPING_FIELDS: CanonicalFieldKey[] = [
  'numero',
  'valor_documento',
  'condicion_pago',
  'formas_pago',
  'bodega',
  'comprobante',
  'fecha',
  'cliente',
  'vendedor',
  'usuario_creador',
  'comentario',
];

export function DailyClosureView({
  user,
  branches,
  branchId,
  date,
  onBranchChange,
  onDateChange,
}: DailyClosureViewProps) {
  const [detail, setDetail] = useState<ClosureDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Import states
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [columnMappingModal, setColumnMappingModal] = useState<{
    detectedHeaders: string[];
    missingRequired: RequiredFieldKey[];
    mapping: BranchColumnMapping;
  } | null>(null);
  const [warehouseModal, setWarehouseModal] = useState<{
    detectedWarehouses: string[];
    expectedWarehouse: string;
    message: string;
    manualMapping?: BranchColumnMapping;
  } | null>(null);

  // Mixed invoice inline inputs: { [invoiceId]: { [methodIndex]: string } }
  const [mixedInputs, setMixedInputs] = useState<Record<number, Record<number, string>>>({});
  const [savingMixedId, setSavingMixedId] = useState<number | null>(null);

  // Manual entry tabs & forms
  const [entryTab, setEntryTab] = useState<'receipts' | 'credit_notes' | 'consignments'>('consignments');
  const [receiptType, setReceiptType] = useState<'cash' | 'card'>('cash');
  const [receiptNumber, setReceiptNumber] = useState('');
  const [receiptAmount, setReceiptAmount] = useState('');
  const [receiptNote, setReceiptNote] = useState('');

  const [ncNumber, setNcNumber] = useState('');
  const [ncAmount, setNcAmount] = useState('');
  const [ncConcept, setNcConcept] = useState('');

  const [consDate, setConsDate] = useState(date);
  const [consAmount, setConsAmount] = useState('');
  const [consRef, setConsRef] = useState('');

  // Responsible & Comments & Review
  const [responsible, setResponsible] = useState('');
  const [commentBody, setCommentBody] = useState('');
  const [actionLoading, setActionLoading] = useState(false);
  const [savingManual, setSavingManual] = useState(false);
  const [returnModalOpen, setReturnModalOpen] = useState(false);
  const [returnComment, setReturnComment] = useState('');
  const [reopenModalOpen, setReopenModalOpen] = useState(false);
  const [reopenReason, setReopenReason] = useState('');

  // Gemini AI insights
  const [insights, setInsights] = useState<GeminiAnalysisResult | null>(null);
  const [loadingInsights, setLoadingInsights] = useState(false);
  const requestSeqRef = useRef(0);

  useEffect(() => {
    setConsDate(date);
  }, [date]);

  const loadClosure = async () => {
    const seq = ++requestSeqRef.current;
    setLoading(true);
    setError(null);
    setInsights(null);
    try {
      const data = await apiFetch<ClosureDetailResponse>(
        `/api/closures/daily?branchId=${branchId}&date=${encodeURIComponent(date)}`,
      );
      if (seq !== requestSeqRef.current) return;
      setDetail(data);
      setResponsible(data.closure.responsiblePerson || (user.role === 'cashier' ? user.fullName : ''));
      // Pre-fill mixed inputs from existing allocations
      const initialMixed: Record<number, Record<number, string>> = {};
      for (const inv of data.invoices) {
        if (inv.isMixed && inv.mixedAllocationsJson) {
          const map: Record<number, string> = {};
          inv.parsedMethodsJson.forEach((m, idx) => {
            const alloc = inv.mixedAllocationsJson?.find((a) => a.code === m.code && a.category === m.category);
            if (alloc && (m.category === 'cash' || m.category === 'card')) {
              map[idx] = String(alloc.amount);
            }
          });
          initialMixed[inv.id] = map;
        }
      }
      setMixedInputs(initialMixed);
    } catch (err) {
      if (seq !== requestSeqRef.current) return;
      setError(err instanceof Error ? err.message : 'No fue posible cargar el cuadre del día.');
    } finally {
      if (seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    if (branchId > 0 && date) {
      void loadClosure();
    }
  }, [branchId, date]);

  const submitErpUpload = async (
    file: File,
    options?: { manualMapping?: BranchColumnMapping; confirmWarehouseMismatch?: boolean },
  ) => {
    if (!detail) return;
    setUploading(true);
    setError(null);
    setNotice(null);
    try {
      const formData = new FormData();
      formData.append('file', file);
      if (options?.manualMapping) {
        formData.append('manualMapping', JSON.stringify(options.manualMapping));
      }
      if (options?.confirmWarehouseMismatch) {
        formData.append('confirmWarehouseMismatch', 'true');
      }

      const res = await apiFetch<{
        detail: ClosureDetailResponse;
        importSummary: {
          filename: string;
          totalRows: number;
          importedCount: number;
          ignoredConditionCount: number;
          ignoredDateCount: number;
          missingFromPreviousCount: number;
          skippedOtherDayCount?: number;
          skippedOtherDaySamples?: string[];
          duplicateInFileCount?: number;
          unrecognizedPaymentCodes: string[];
        };
      }>(`/api/closures/${detail.closure.id}/import`, {
        method: 'POST',
        body: formData,
      });

      setDetail(res.detail);
      setPendingFile(null);
      setColumnMappingModal(null);
      setWarehouseModal(null);

      const s = res.importSummary;
      const parts = [`Archivo "${s.filename}" procesado: ${s.importedCount} factura(s) 200 CONTADO.`];
      if (s.ignoredConditionCount > 0) {
        parts.push(`${s.ignoredConditionCount} ignoradas por condición (crédito/401).`);
      }
      if ((s.duplicateInFileCount ?? 0) > 0) {
        parts.push(`${s.duplicateInFileCount} fila(s) duplicadas dentro del mismo archivo unificadas.`);
      }
      if ((s.skippedOtherDayCount ?? 0) > 0) {
        const sample =
          s.skippedOtherDaySamples && s.skippedOtherDaySamples.length > 0
            ? ` (${s.skippedOtherDaySamples.join(', ')})`
            : '';
        parts.push(
          `${s.skippedOtherDayCount} factura(s) omitidas porque ya están registradas en otro día${sample}.`,
        );
      }
      if (s.missingFromPreviousCount > 0) {
        parts.push(`${s.missingFromPreviousCount} factura(s) anteriores marcadas para revisión.`);
      }
      setNotice(parts.join(' '));
    } catch (err) {
      if (err instanceof ApiError && err.status === 422 && err.payload['needsColumnMapping']) {
        setPendingFile(file);
        setColumnMappingModal({
          detectedHeaders: (err.payload['detectedHeaders'] as string[]) ?? [],
          missingRequired: (err.payload['missingRequiredFields'] as RequiredFieldKey[]) ?? [],
          mapping: (err.payload['resolvedMapping'] as BranchColumnMapping) ?? {},
        });
      } else if (
        err instanceof ApiError &&
        err.status === 409 &&
        err.payload['needsWarehouseConfirmation']
      ) {
        setPendingFile(file);
        setWarehouseModal({
          detectedWarehouses: (err.payload['detectedWarehouses'] as string[]) ?? [],
          expectedWarehouse: String(err.payload['expectedWarehouse'] ?? ''),
          message: err.message,
          manualMapping: options?.manualMapping,
        });
      } else {
        setError(err instanceof Error ? err.message : 'Error importando el archivo.');
      }
    } finally {
      setUploading(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const handleSaveMixed = async (invoice: ClosureInvoiceItem) => {
    if (!detail) return;
    setSavingMixedId(invoice.id);
    setError(null);
    try {
      const inputsForInv = mixedInputs[invoice.id] ?? {};
      const enteredAmounts: Array<{ index: number; amount: string }> = [];
      invoice.parsedMethodsJson.forEach((m, idx) => {
        if ((m.category === 'cash' || m.category === 'card') && inputsForInv[idx] !== undefined && inputsForInv[idx].trim() !== '') {
          enteredAmounts.push({ index: idx, amount: inputsForInv[idx] });
        }
      });

      const updated = await apiFetch<ClosureDetailResponse>(
        `/api/closures/${detail.closure.id}/invoices/${invoice.id}/mixed`,
        {
          method: 'PUT',
          body: JSON.stringify({ enteredAmounts }),
        },
      );
      setDetail(updated);
      setNotice(`Factura ${invoice.invoiceNumber} distribuida correctamente.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error guardando distribución mixta.');
    } finally {
      setSavingMixedId(null);
    }
  };

  const handleAddReceipt = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail || savingManual) return;
    setSavingManual(true);
    setError(null);
    try {
      const updated = await apiFetch<ClosureDetailResponse>(
        `/api/closures/${detail.closure.id}/receipts`,
        {
          method: 'POST',
          body: JSON.stringify({
            receiptType,
            receiptNumber,
            amount: receiptAmount,
            note: receiptNote,
          }),
        },
      );
      setDetail(updated);
      setReceiptNumber('');
      setReceiptAmount('');
      setReceiptNote('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error registrando recibo.');
    } finally {
      setSavingManual(false);
    }
  };

  const handleDeleteReceipt = async (receiptId: number) => {
    if (!detail || savingManual) return;
    setSavingManual(true);
    try {
      const updated = await apiFetch<ClosureDetailResponse>(
        `/api/closures/${detail.closure.id}/receipts/${receiptId}`,
        { method: 'DELETE' },
      );
      setDetail(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No fue posible quitar el recibo.');
    } finally {
      setSavingManual(false);
    }
  };

  const handleAddCreditNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail || savingManual) return;
    setSavingManual(true);
    setError(null);
    try {
      const updated = await apiFetch<ClosureDetailResponse>(
        `/api/closures/${detail.closure.id}/credit-notes`,
        {
          method: 'POST',
          body: JSON.stringify({
            noteNumber: ncNumber,
            amount: ncAmount,
            concept: ncConcept,
          }),
        },
      );
      setDetail(updated);
      setNcNumber('');
      setNcAmount('');
      setNcConcept('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error registrando nota crédito.');
    } finally {
      setSavingManual(false);
    }
  };

  const handleDeleteCreditNote = async (noteId: number) => {
    if (!detail || savingManual) return;
    setSavingManual(true);
    try {
      const updated = await apiFetch<ClosureDetailResponse>(
        `/api/closures/${detail.closure.id}/credit-notes/${noteId}`,
        { method: 'DELETE' },
      );
      setDetail(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No fue posible quitar la nota crédito.');
    } finally {
      setSavingManual(false);
    }
  };

  const handleAddConsignment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail || savingManual) return;
    setSavingManual(true);
    setError(null);
    try {
      const updated = await apiFetch<ClosureDetailResponse>(
        `/api/closures/${detail.closure.id}/consignments`,
        {
          method: 'POST',
          body: JSON.stringify({
            consignmentDate: consDate,
            amount: consAmount,
            reference: consRef,
          }),
        },
      );
      setDetail(updated);
      setConsAmount('');
      setConsRef('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error registrando consignación.');
    } finally {
      setSavingManual(false);
    }
  };

  const handleDeleteConsignment = async (consignmentId: number) => {
    if (!detail || savingManual) return;
    setSavingManual(true);
    try {
      const updated = await apiFetch<ClosureDetailResponse>(
        `/api/closures/${detail.closure.id}/consignments/${consignmentId}`,
        { method: 'DELETE' },
      );
      setDetail(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No fue posible quitar la consignación.');
    } finally {
      setSavingManual(false);
    }
  };

  const handleAddComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail || !commentBody.trim() || savingManual) return;
    setSavingManual(true);
    setError(null);
    try {
      const updated = await apiFetch<ClosureDetailResponse>(
        `/api/closures/${detail.closure.id}/comments`,
        {
          method: 'POST',
          body: JSON.stringify({ body: commentBody }),
        },
      );
      setDetail(updated);
      setCommentBody('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No fue posible publicar el comentario.');
    } finally {
      setSavingManual(false);
    }
  };

  const handleCloseDay = async () => {
    if (!detail) return;
    setActionLoading(true);
    setError(null);
    try {
      const updated = await apiFetch<ClosureDetailResponse>(
        `/api/closures/${detail.closure.id}/close`,
        {
          method: 'POST',
          body: JSON.stringify({ responsiblePerson: responsible }),
        },
      );
      setDetail(updated);
      setNotice('Día cerrado correctamente. El cuadre quedó pendiente de revisión.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No fue posible cerrar el día.');
    } finally {
      setActionLoading(false);
    }
  };

  const handleReopenDay = async () => {
    if (!detail) return;
    setActionLoading(true);
    setError(null);
    try {
      const updated = await apiFetch<ClosureDetailResponse>(
        `/api/closures/${detail.closure.id}/reopen`,
        {
          method: 'POST',
          body: JSON.stringify({ reason: reopenReason }),
        },
      );
      setDetail(updated);
      setReopenModalOpen(false);
      setReopenReason('');
      setNotice('Día reabierto para edición.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No fue posible reabrir el día.');
    } finally {
      setActionLoading(false);
    }
  };

  const handleReview = async (decision: 'approved' | 'returned', comment = '') => {
    if (!detail) return;
    setActionLoading(true);
    setError(null);
    try {
      const updated = await apiFetch<ClosureDetailResponse>(
        `/api/closures/${detail.closure.id}/review`,
        {
          method: 'POST',
          body: JSON.stringify({ decision, comment }),
        },
      );
      setDetail(updated);
      setReturnModalOpen(false);
      setReturnComment('');
      setNotice(
        decision === 'approved'
          ? 'Cuadre marcado como Revisado.'
          : 'Cuadre devuelto con cambios al cajero.',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error registrando revisión.');
    } finally {
      setActionLoading(false);
    }
  };

  const handleAnalyzeWithGemini = async () => {
    if (!detail) return;
    setLoadingInsights(true);
    try {
      const res = await apiFetch<GeminiAnalysisResult>(
        `/api/closures/${detail.closure.id}/insights`,
        { method: 'POST' },
      );
      setInsights(res);
    } catch {
      setInsights({
        available: false,
        model: '',
        findings: [],
        errorMessage: 'No fue posible consultar los hallazgos de IA en este momento.',
      });
    } finally {
      setLoadingInsights(false);
    }
  };

  if (loading && !detail) {
    return (
      <div className="space-y-4">
        <div className="h-8 w-64 bg-slate-200 rounded animate-pulse" />
        <div className="grid grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-24 bg-white border border-slate-200 rounded-xl animate-pulse" />
          ))}
        </div>
      </div>
    );
  }

  if (!detail) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-8 text-center">
        <p className="text-red-700 font-medium">{error || 'No fue posible cargar el cuadre.'}</p>
        <button
          onClick={() => void loadClosure()}
          className="mt-4 px-4 py-2 bg-[#0E7A2A] text-white text-sm font-medium rounded-lg"
        >
          Reintentar
        </button>
      </div>
    );
  }

  const c = detail.closure;
  const isClosed = c.status === 'closed';
  const canEdit = !isClosed && (user.role === 'cashier' || user.role === 'developer');
  const latestImport = detail.imports[0];
  const unresolvedMixedInvoices = detail.invoices.filter((i) => i.isMixed && !i.mixedResolved);

  const diffColor =
    c.difference === 0
      ? 'text-emerald-700'
      : c.difference > 0
        ? 'text-amber-700'
        : 'text-red-700';

  return (
    <div className="space-y-6 pb-10">
      {/* Contextual Top Bar */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">
            Cuadre diario · {detail.branch?.name}
          </h1>
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 mt-1">
            <span>{formatLongSpanishDate(c.closureDate)}</span>
            <span aria-hidden="true">·</span>
            <span className="font-medium text-slate-700">
              {isClosed ? 'Día cerrado' : 'Día abierto'}
            </span>
            <span aria-hidden="true">·</span>
            <span
              className={
                c.reviewStatus === 'approved'
                  ? 'text-emerald-700 font-semibold'
                  : c.reviewStatus === 'returned'
                    ? 'text-red-700 font-semibold'
                    : 'text-amber-700 font-semibold'
              }
            >
              {REVIEW_LABEL[c.reviewStatus] ?? c.reviewStatus}
            </span>
            {detail.branch?.erpWarehouseName && (
              <>
                <span aria-hidden="true">·</span>
                <span>Bodega ERP: {detail.branch.erpWarehouseName}</span>
              </>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {user.role !== 'cashier' && (
            <select
              aria-label="Seleccionar sede"
              value={branchId}
              onChange={(e) => onBranchChange(Number(e.target.value))}
              className="px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-800"
            >
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          )}

          <input
            type="date"
            aria-label="Fecha del cuadre"
            value={date}
            onChange={(e) => onDateChange(e.target.value)}
            className="px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-800 font-mono-num"
          />

          <button
            onClick={() =>
              void downloadAuthenticatedFile(
                `/api/closures/${c.id}/pdf`,
                `Informe_Diario_${detail.branch?.code ?? 'sede'}_${c.closureDate}.pdf`,
              ).catch((err) => {
                setError(
                  err instanceof Error ? err.message : 'No fue posible descargar el informe PDF.',
                );
              })
            }
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium bg-[#0E7A2A] text-white rounded-lg hover:bg-[#0A5E1F] transition-colors whitespace-nowrap shrink-0"
          >
            <FileDown className="w-4 h-4" />
            Descargar PDF
          </button>
        </div>
      </div>

      {/* Feedback messages */}
      {error && (
        <div className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-4 py-3 flex items-center justify-between gap-4">
          <span>{error}</span>
          <button
            onClick={() => setError(null)}
            className="text-xs font-medium text-red-800 hover:underline whitespace-nowrap"
          >
            Cerrar
          </button>
        </div>
      )}
      {notice && (
        <div className="text-sm text-slate-800 bg-slate-100 border border-slate-200 rounded-lg px-4 py-3 flex items-center justify-between gap-4">
          <span>{notice}</span>
          <button
            onClick={() => setNotice(null)}
            className="text-xs font-medium text-slate-600 hover:underline whitespace-nowrap"
          >
            Ocultar
          </button>
        </div>
      )}

      {/* Live 4-KPI Strip */}
      <div className="bg-white border border-slate-200 rounded-xl grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-slate-200">
        <div className="p-5">
          <p className="text-xs font-medium text-slate-500">Ventas en efectivo</p>
          <p className="font-mono-num text-2xl font-semibold text-slate-900 mt-1.5">
            {formatCOP(c.cashSales)}
          </p>
          <p className="text-xs text-slate-500 mt-1">
            Total ventas: <span className="font-mono-num">{formatCOP(c.totalSales)}</span>
          </p>
        </div>

        <div className="p-5">
          <p className="text-xs font-medium text-slate-500">Ventas con tarjeta</p>
          <p className="font-mono-num text-2xl font-semibold text-slate-900 mt-1.5">
            {formatCOP(c.cardSales)}
          </p>
          <p className="text-xs text-slate-500 mt-1">No entra a consignación</p>
        </div>

        <div className="p-5">
          <p className="text-xs font-medium text-slate-500">Efectivo a consignar (Celta)</p>
          <p className="font-mono-num text-2xl font-semibold text-[#0E7A2A] mt-1.5">
            {formatCOP(c.cashToConsign)}
          </p>
          <p className="text-xs text-slate-500 mt-1">
            Consignado: <span className="font-mono-num">{formatCOP(c.consignedTotal)}</span>
          </p>
        </div>

        <div className="p-5">
          <p className="text-xs font-medium text-slate-500">Diferencia</p>
          <p className={`font-mono-num text-2xl font-semibold mt-1.5 ${diffColor}`}>
            {formatCOP(c.difference)}
          </p>
          <p className={`text-xs font-semibold mt-1 ${diffColor}`}>
            {DIFF_LABEL[c.differenceStatus] ?? c.differenceStatus}
            {c.difference > 0 ? ' · Pasa al día siguiente' : c.difference < 0 ? ' · Revisar con receptor' : ''}
          </p>
        </div>
      </div>

      {/* Main 2-column operational grid */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Left 7 cols: ERP Import + Mixed Invoices + Imported 200 CONTADO table */}
        <div className="xl:col-span-7 space-y-6">
          {/* ERP Excel Upload Card */}
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  1. Importar Documento Venta Día (ERP)
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Formatos .xls, .xlsx o .csv. Puedes re-importar varias veces al día sin duplicar facturas.
                </p>
              </div>
              {canEdit && (
                <div>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".xls,.xlsx,.csv"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) {
                        void submitErpUpload(file);
                      }
                    }}
                  />
                  <button
                    type="button"
                    disabled={uploading}
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium bg-white border border-slate-300 text-slate-800 rounded-lg hover:bg-slate-50 transition-colors disabled:opacity-60 whitespace-nowrap"
                  >
                    <Upload className="w-4 h-4 text-[#0E7A2A]" />
                    {uploading ? 'Importando...' : 'Subir Excel del ERP'}
                  </button>
                </div>
              )}
            </div>

            {latestImport && (
              <div className="mt-4 pt-3 border-t border-slate-100 text-xs text-slate-600 space-y-1">
                <p>
                  Última carga: <span className="font-medium text-slate-800">{latestImport.originalFilename}</span>
                  {' · '}
                  {latestImport.importedCount} factura(s) 200 CONTADO importadas
                  {latestImport.ignoredConditionCount > 0 &&
                    ` · ${latestImport.ignoredConditionCount} fila(s) ignoradas por condición de pago (crédito/401)`}
                  {detail.nonCashExcludedCount > 0 &&
                    ` · ${detail.nonCashExcludedCount} contado no efectivo excluidas del cuadre`}
                </p>
                {latestImport.unrecognizedPaymentCodes.length > 0 && (
                  <p className="text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-1.5">
                    Aviso informativo: se encontraron códigos de forma de pago no registrados en el catálogo ({latestImport.unrecognizedPaymentCodes.join(', ')}). Se trataron como no efectivo.
                  </p>
                )}
              </div>
            )}
          </div>

          {/* Unresolved Mixed Payments Panel */}
          {unresolvedMixedInvoices.length > 0 && (
            <div className="bg-amber-50/70 border border-amber-300 rounded-xl p-5 space-y-4">
              <div className="flex items-start gap-3">
                <AlertTriangle className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
                <div>
                  <h2 className="text-base font-semibold text-amber-950">
                    Facturas de pago mixto pendientes por repartir ({unresolvedMixedInvoices.length})
                  </h2>
                  <p className="text-xs text-amber-900 mt-0.5">
                    Ingresa únicamente el valor de efectivo y/o tarjeta. Si hay una forma no efectiva (transferencia), el saldo restante se asigna automáticamente. Mientras haya facturas sin repartir, no podrás cerrar el día.
                  </p>
                </div>
              </div>

              <div className="space-y-3">
                {unresolvedMixedInvoices.map((inv) => {
                  const hasNonCash = inv.parsedMethodsJson.some((m) => m.category === 'non_cash');
                  const twoNonOther = inv.parsedMethodsJson.length === 2 && !hasNonCash;
                  const relevantMethods = inv.parsedMethodsJson
                    .map((m, idx) => ({ m, idx }))
                    .filter(({ m }) => m.category === 'cash' || m.category === 'card');
                  const currentMap = mixedInputs[inv.id] ?? {};

                  return (
                    <div
                      key={inv.id}
                      className="bg-white border border-amber-200 rounded-lg p-4 space-y-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                        <div>
                          <span className="font-mono-num font-semibold text-slate-900">
                            {inv.voucherType ? `${inv.voucherType}-` : ''}
                            {inv.invoiceNumber}
                          </span>
                          {inv.customer && (
                            <span className="text-slate-500 ml-2">{inv.customer}</span>
                          )}
                        </div>
                        <span className="font-mono-num font-semibold text-slate-900">
                          Valor documento: {formatCOP(inv.documentAmount)}
                        </span>
                      </div>
                      <p className="text-xs text-slate-500">
                        Formas en factura: {inv.paymentMethodsRaw}
                        {twoNonOther && ' — Ingresa uno de los dos valores y el otro se calcula por diferencia.'}
                      </p>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        {relevantMethods.map(({ m, idx }) => (
                          <div key={idx}>
                            <label className="block text-xs font-medium text-slate-700 mb-1">
                              {m.rawLabel} ({m.category === 'cash' ? 'Efectivo' : 'Tarjeta'})
                            </label>
                            <input
                              type="text"
                              inputMode="numeric"
                              disabled={!canEdit}
                              placeholder="0"
                              value={currentMap[idx] ?? ''}
                              onChange={(e) =>
                                setMixedInputs((prev) => ({
                                  ...prev,
                                  [inv.id]: {
                                    ...(prev[inv.id] ?? {}),
                                    [idx]: e.target.value,
                                  },
                                }))
                              }
                              className="w-full px-3 py-2 text-sm font-mono-num border border-slate-300 rounded-lg"
                            />
                          </div>
                        ))}
                      </div>

                      {canEdit && (
                        <div className="flex justify-end">
                          <button
                            type="button"
                            disabled={savingMixedId === inv.id}
                            onClick={() => void handleSaveMixed(inv)}
                            className="px-4 py-1.5 text-xs font-semibold bg-[#0E7A2A] text-white rounded-lg hover:bg-[#0A5E1F] transition-colors whitespace-nowrap"
                          >
                            {savingMixedId === inv.id ? 'Guardando...' : 'Guardar distribución'}
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Imported Invoices Table */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  Facturas de contado ({detail.invoices.length})
                </h2>
                <p className="text-xs text-slate-500">
                  Solo facturas 200 CONTADO con efectivo o tarjeta. Transferencias y 401/crédito no se muestran.
                </p>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-left text-xs font-semibold text-slate-600">
                    <th className="py-2.5 px-4">Factura</th>
                    <th className="py-2.5 px-4">Cliente / Forma de pago</th>
                    <th className="py-2.5 px-4 text-right">Efectivo</th>
                    <th className="py-2.5 px-4 text-right">Tarjeta</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {detail.invoices.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="py-10 text-center text-slate-500 text-sm">
                        <FileSpreadsheet className="w-6 h-6 mx-auto text-slate-300 mb-2" />
                        Sube el archivo Excel del ERP para cargar las facturas de contado del día.
                      </td>
                    </tr>
                  ) : (
                    detail.invoices.map((inv) => (
                      <tr
                        key={inv.id}
                        className={`hover:bg-slate-50/70 ${
                          inv.missingInLastImport ? 'bg-amber-50/50' : ''
                        }`}
                      >
                        <td className="py-2.5 px-4 font-mono-num font-medium text-slate-900 whitespace-nowrap">
                          {inv.voucherType ? `${inv.voucherType}-` : ''}
                          {inv.invoiceNumber}
                          {inv.missingInLastImport && (
                            <p className="text-[11px] font-sans text-amber-700 font-medium">
                              No está en la última carga
                            </p>
                          )}
                        </td>
                        <td className="py-2.5 px-4">
                          <p className="text-slate-800 text-xs font-medium truncate max-w-[260px]">
                            {inv.customer || 'Cliente contado'}
                          </p>
                          <p className="text-[11px] text-slate-500 truncate max-w-[280px]">
                            {inv.paymentMethodsRaw}
                            {inv.isMixed && (
                              <span className="ml-1.5 text-[#0E7A2A] font-medium">
                                · Mixta ({inv.mixedResolved ? 'repartida' : 'pendiente'})
                              </span>
                            )}
                          </p>
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono-num text-slate-900 whitespace-nowrap">
                          {formatCOP(inv.cashAmount)}
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono-num text-slate-600 whitespace-nowrap">
                          {formatCOP(inv.cardAmount)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        {/* Right 5 cols: Manual entries + Summary Equation + Comments + Close/Review + Gemini */}
        <div className="xl:col-span-5 space-y-6">
          {/* Manual Entries Tabbed Panel */}
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <h2 className="text-base font-semibold text-slate-900">
              2. Registros manuales del día
            </h2>

            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
              <button
                type="button"
                onClick={() => setEntryTab('consignments')}
                className={`flex-1 px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  entryTab === 'consignments'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Consignaciones ({detail.consignments.length})
              </button>
              <button
                type="button"
                onClick={() => setEntryTab('receipts')}
                className={`flex-1 px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  entryTab === 'receipts'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Recibos ({detail.receipts.length})
              </button>
              <button
                type="button"
                onClick={() => setEntryTab('credit_notes')}
                className={`flex-1 px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  entryTab === 'credit_notes'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Notas Crédito ({detail.creditNotes.length})
              </button>
            </div>

            {entryTab === 'consignments' && (
              <div className="space-y-4">
                {canEdit && (
                  <form onSubmit={handleAddConsignment} className="space-y-3">
                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <label className="block text-xs font-medium text-slate-600 mb-1">
                          Fecha consignación
                        </label>
                        <input
                          type="date"
                          required
                          value={consDate}
                          onChange={(e) => setConsDate(e.target.value)}
                          className="w-full px-3 py-2 text-sm font-mono-num border border-slate-300 rounded-lg"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-600 mb-1">
                          Valor a Celta (COP)
                        </label>
                        <input
                          type="text"
                          required
                          inputMode="numeric"
                          placeholder="Ej. 102.364"
                          value={consAmount}
                          onChange={(e) => setConsAmount(e.target.value)}
                          className="w-full px-3 py-2 text-sm font-mono-num border border-slate-300 rounded-lg"
                        />
                      </div>
                    </div>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        placeholder="Referencia o comprobante (opcional)"
                        value={consRef}
                        onChange={(e) => setConsRef(e.target.value)}
                        className="flex-1 px-3 py-2 text-sm border border-slate-300 rounded-lg"
                      />
                      <button
                        type="submit"
                        disabled={savingManual}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold bg-[#0E7A2A] text-white rounded-lg hover:bg-[#0A5E1F] disabled:opacity-50 whitespace-nowrap"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        Agregar
                      </button>
                    </div>
                  </form>
                )}

                <div className="divide-y divide-slate-100 border-t border-slate-100">
                  {detail.consignments.length === 0 ? (
                    <p className="py-4 text-xs text-slate-500 text-center">
                      No hay consignaciones a Celta registradas hoy.
                    </p>
                  ) : (
                    detail.consignments.map((item) => (
                      <div key={item.id} className="py-2.5 flex items-center justify-between gap-2 text-sm">
                        <div>
                          <p className="font-medium text-slate-800">
                            Celta · <span className="font-mono-num text-xs">{formatShortDateCO(item.consignmentDate)}</span>
                          </p>
                          {item.reference && (
                            <p className="text-xs text-slate-500">Ref: {item.reference}</p>
                          )}
                        </div>
                        <div className="flex items-center gap-3">
                          <span className="font-mono-num font-semibold text-slate-900">
                            {formatCOP(item.amount)}
                          </span>
                          {canEdit && (
                            <button
                              type="button"
                              onClick={() => void handleDeleteConsignment(item.id)}
                              className="text-slate-400 hover:text-red-600"
                              title="Quitar consignación"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}

            {entryTab === 'receipts' && (
              <div className="space-y-4">
                {canEdit && (
                  <form onSubmit={handleAddReceipt} className="space-y-3">
                    <div className="grid grid-cols-3 gap-2">
                      <div>
                        <label className="block text-xs font-medium text-slate-600 mb-1">Tipo</label>
                        <select
                          value={receiptType}
                          onChange={(e) =>
                            setReceiptType(e.target.value === 'card' ? 'card' : 'cash')
                          }
                          className="w-full px-2.5 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                        >
                          <option value="cash">Efectivo</option>
                          <option value="card">Tarjeta (info)</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-600 mb-1">
                          Número
                        </label>
                        <input
                          type="text"
                          required
                          placeholder="RC-001"
                          value={receiptNumber}
                          onChange={(e) => setReceiptNumber(e.target.value)}
                          className="w-full px-2.5 py-2 text-sm font-mono-num border border-slate-300 rounded-lg"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-600 mb-1">
                          Valor
                        </label>
                        <input
                          type="text"
                          required
                          inputMode="numeric"
                          placeholder="50.000"
                          value={receiptAmount}
                          onChange={(e) => setReceiptAmount(e.target.value)}
                          className="w-full px-2.5 py-2 text-sm font-mono-num border border-slate-300 rounded-lg"
                        />
                      </div>
                    </div>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        placeholder="Observación (opcional)"
                        value={receiptNote}
                        onChange={(e) => setReceiptNote(e.target.value)}
                        className="flex-1 px-3 py-2 text-sm border border-slate-300 rounded-lg"
                      />
                      <button
                        type="submit"
                        disabled={savingManual}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold bg-[#0E7A2A] text-white rounded-lg hover:bg-[#0A5E1F] disabled:opacity-50 whitespace-nowrap"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        Agregar
                      </button>
                    </div>
                  </form>
                )}

                <div className="divide-y divide-slate-100 border-t border-slate-100">
                  {detail.receipts.length === 0 ? (
                    <p className="py-4 text-xs text-slate-500 text-center">
                      No hay recibos de caja registrados hoy.
                    </p>
                  ) : (
                    detail.receipts.map((item) => (
                      <div key={item.id} className="py-2.5 flex items-center justify-between gap-2 text-sm">
                        <div>
                          <p className="font-medium text-slate-800">
                            <span className="font-mono-num">{item.receiptNumber}</span>
                            <span className="mx-1.5 text-slate-300">·</span>
                            <span className="text-xs text-slate-600">
                              {item.receiptType === 'cash' ? 'Efectivo' : 'Tarjeta (informativo)'}
                            </span>
                          </p>
                          {item.note && <p className="text-xs text-slate-500">{item.note}</p>}
                        </div>
                        <div className="flex items-center gap-3">
                          <span className="font-mono-num font-semibold text-slate-900">
                            {formatCOP(item.amount)}
                          </span>
                          {canEdit && (
                            <button
                              type="button"
                              onClick={() => void handleDeleteReceipt(item.id)}
                              className="text-slate-400 hover:text-red-600"
                              title="Quitar recibo"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}

            {entryTab === 'credit_notes' && (
              <div className="space-y-4">
                {canEdit && (
                  <form onSubmit={handleAddCreditNote} className="space-y-3">
                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <label className="block text-xs font-medium text-slate-600 mb-1">
                          Número NC
                        </label>
                        <input
                          type="text"
                          required
                          placeholder="NC-105"
                          value={ncNumber}
                          onChange={(e) => setNcNumber(e.target.value)}
                          className="w-full px-3 py-2 text-sm font-mono-num border border-slate-300 rounded-lg"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-600 mb-1">
                          Valor en efectivo
                        </label>
                        <input
                          type="text"
                          required
                          inputMode="numeric"
                          placeholder="25.000"
                          value={ncAmount}
                          onChange={(e) => setNcAmount(e.target.value)}
                          className="w-full px-3 py-2 text-sm font-mono-num border border-slate-300 rounded-lg"
                        />
                      </div>
                    </div>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        required
                        placeholder="Concepto de la devolución en efectivo"
                        value={ncConcept}
                        onChange={(e) => setNcConcept(e.target.value)}
                        className="flex-1 px-3 py-2 text-sm border border-slate-300 rounded-lg"
                      />
                      <button
                        type="submit"
                        disabled={savingManual}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold bg-[#0E7A2A] text-white rounded-lg hover:bg-[#0A5E1F] disabled:opacity-50 whitespace-nowrap"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        Agregar
                      </button>
                    </div>
                  </form>
                )}

                <div className="divide-y divide-slate-100 border-t border-slate-100">
                  {detail.creditNotes.length === 0 ? (
                    <p className="py-4 text-xs text-slate-500 text-center">
                      No hay notas crédito pagadas en efectivo hoy.
                    </p>
                  ) : (
                    detail.creditNotes.map((item) => (
                      <div key={item.id} className="py-2.5 flex items-center justify-between gap-2 text-sm">
                        <div>
                          <p className="font-mono-num font-medium text-slate-800">{item.noteNumber}</p>
                          <p className="text-xs text-slate-500">{item.concept}</p>
                        </div>
                        <div className="flex items-center gap-3">
                          <span className="font-mono-num font-semibold text-red-700">
                            -{formatCOP(item.amount)}
                          </span>
                          {canEdit && (
                            <button
                              type="button"
                              onClick={() => void handleDeleteCreditNote(item.id)}
                              className="text-slate-400 hover:text-red-600"
                              title="Quitar nota crédito"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Deterministic Breakdown Card */}
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-2.5 text-sm">
            <h2 className="text-base font-semibold text-slate-900 mb-2">
              Resumen de cuadre
            </h2>
            <div className="flex justify-between text-slate-700">
              <span>(+) Ventas en efectivo</span>
              <span className="font-mono-num">{formatCOP(c.cashSales)}</span>
            </div>
            <div className="flex justify-between text-slate-700">
              <span>(+) Recibos de caja en efectivo</span>
              <span className="font-mono-num">{formatCOP(c.cashReceiptsTotal)}</span>
            </div>
            {c.cardReceiptsTotal > 0 && (
              <div className="flex justify-between text-xs text-slate-500">
                <span>Recibos con tarjeta (solo informativo)</span>
                <span className="font-mono-num">{formatCOP(c.cardReceiptsTotal)}</span>
              </div>
            )}
            <div className="flex justify-between text-slate-700">
              <span>(−) Notas crédito en efectivo</span>
              <span className="font-mono-num">{formatCOP(c.cashCreditNotesTotal)}</span>
            </div>
            <div className="flex justify-between text-slate-700">
              <span>(+) Pendiente del día anterior</span>
              <span className="font-mono-num">{formatCOP(c.previousPendingBalance)}</span>
            </div>
            <div className="pt-2.5 border-t border-slate-200 flex justify-between font-semibold text-[#0E7A2A]">
              <span>Efectivo a consignar</span>
              <span className="font-mono-num">{formatCOP(c.cashToConsign)}</span>
            </div>
            <div className="flex justify-between text-slate-700">
              <span>(−) Total consignado a Celta</span>
              <span className="font-mono-num">{formatCOP(c.consignedTotal)}</span>
            </div>
            <div className={`pt-2.5 border-t border-slate-200 flex justify-between font-bold ${diffColor}`}>
              <span>Diferencia ({DIFF_LABEL[c.differenceStatus]})</span>
              <span className="font-mono-num">{formatCOP(c.difference)}</span>
            </div>
          </div>

          {/* Responsible + Close / Reopen / Review Actions */}
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <h2 className="text-base font-semibold text-slate-900">
              3. Cierre y revisión
            </h2>

            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                Persona responsable
              </label>
              <input
                type="text"
                disabled={!canEdit}
                placeholder="Nombre completo del cajero responsable"
                value={responsible}
                onChange={(e) => setResponsible(e.target.value)}
                onBlur={() => {
                  if (canEdit && responsible.trim() !== c.responsiblePerson) {
                    void apiFetch<ClosureDetailResponse>(`/api/closures/${c.id}/responsible`, {
                      method: 'PUT',
                      body: JSON.stringify({ responsiblePerson: responsible }),
                    })
                      .then((updated) => setDetail(updated))
                      .catch((err) => {
                        setError(
                          err instanceof Error
                            ? err.message
                            : 'No fue posible guardar la persona responsable.',
                        );
                      });
                  }
                }}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg disabled:bg-slate-50"
              />
            </div>

            <div className="flex flex-wrap gap-2.5">
              {!isClosed && (user.role === 'cashier' || user.role === 'developer') && (
                <button
                  type="button"
                  disabled={actionLoading || !c.canClose}
                  onClick={() => void handleCloseDay()}
                  className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold bg-[#0E7A2A] text-white rounded-lg hover:bg-[#0A5E1F] disabled:opacity-50 whitespace-nowrap"
                >
                  <Lock className="w-4 h-4" />
                  Cerrar día
                </button>
              )}

              {isClosed && (
                <button
                  type="button"
                  disabled={actionLoading}
                  onClick={() => setReopenModalOpen(true)}
                  className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium bg-white border border-slate-300 text-slate-800 rounded-lg hover:bg-slate-50 whitespace-nowrap"
                >
                  <RotateCcw className="w-4 h-4" />
                  Reabrir día
                </button>
              )}

              {(user.role === 'reviewer' || user.role === 'developer') && (
                <>
                  <button
                    type="button"
                    disabled={actionLoading}
                    onClick={() => void handleReview('approved')}
                    className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold bg-emerald-700 text-white rounded-lg hover:bg-emerald-800 whitespace-nowrap"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    Marcar Revisado
                  </button>
                  <button
                    type="button"
                    disabled={actionLoading}
                    onClick={() => setReturnModalOpen(true)}
                    className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium bg-white border border-red-300 text-red-700 rounded-lg hover:bg-red-50 whitespace-nowrap"
                  >
                    Devolver con cambios
                  </button>
                </>
              )}
            </div>

            {!c.canClose && (
              <p className="text-xs text-amber-800">
                Resuelve todas las facturas de pago mixto pendientes para habilitar el cierre del día.
              </p>
            )}
          </div>

          {/* Comments Thread */}
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="flex items-center gap-2">
              <MessageSquare className="w-4 h-4 text-slate-500" />
              <h2 className="text-base font-semibold text-slate-900">
                Comentarios del cuadre ({detail.comments.length})
              </h2>
            </div>

            <div className="space-y-3 max-h-60 overflow-y-auto">
              {detail.comments.length === 0 ? (
                <p className="text-xs text-slate-500">
                  Aún no hay comentarios. Los comentarios registrados aparecerán en el recuadro amarillo del PDF.
                </p>
              ) : (
                detail.comments.map((cm) => (
                  <div
                    key={cm.id}
                    className={`p-3 rounded-lg border text-xs ${
                      cm.commentType === 'return_reason'
                        ? 'bg-red-50 border-red-200'
                        : 'bg-slate-50 border-slate-200'
                    }`}
                  >
                    <div className="flex items-center justify-between text-slate-500 mb-1">
                      <span className="font-semibold text-slate-800">
                        {cm.authorDisplayName}
                        {cm.commentType === 'return_reason' && ' · Motivo de devolución'}
                        {cm.commentType === 'reopen_note' && ' · Reapertura'}
                      </span>
                      <span className="font-mono-num text-[11px]">
                        {new Date(cm.createdAt).toLocaleString('es-CO', {
                          timeZone: 'America/Bogota',
                          day: '2-digit',
                          month: '2-digit',
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                    </div>
                    <p className="text-slate-800 whitespace-pre-wrap">{cm.body}</p>
                  </div>
                ))
              )}
            </div>

            <form onSubmit={handleAddComment} className="flex gap-2">
              <input
                type="text"
                placeholder="Escribe una observación para el cuadre..."
                value={commentBody}
                onChange={(e) => setCommentBody(e.target.value)}
                className="flex-1 px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
              <button
                type="submit"
                disabled={!commentBody.trim() || savingManual}
                className="px-3.5 py-2 text-xs font-semibold bg-slate-900 text-white rounded-lg hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
              >
                Comentar
              </button>
            </form>
          </div>

          {/* On-demand Gemini Insights Panel */}
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">
                  Hallazgos operativos (análisis IA)
                </h2>
                <p className="text-xs text-slate-500">
                  Analiza tendencias sobre cifras ya calculadas. Nunca modifica ni calcula dinero.
                </p>
              </div>
              <button
                type="button"
                disabled={loadingInsights}
                onClick={() => void handleAnalyzeWithGemini()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-slate-300 text-slate-800 rounded-lg hover:bg-slate-50 whitespace-nowrap shrink-0"
              >
                <Sparkles className="w-3.5 h-3.5 text-amber-600" />
                {loadingInsights ? 'Analizando...' : 'Analizar sede'}
              </button>
            </div>

            {insights && (
              <div className="space-y-2.5 pt-2 border-t border-slate-100">
                {insights.errorMessage && (
                  <p className="text-xs text-slate-600">{insights.errorMessage}</p>
                )}
                {insights.available && insights.findings.length === 0 && (
                  <p className="text-xs text-slate-600">
                    Sin novedades o alertas relevantes en el historial reciente de esta sede.
                  </p>
                )}
                {insights.findings.map((f, i) => (
                  <div
                    key={i}
                    className={`p-3 rounded-lg border text-xs ${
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
            )}
          </div>
        </div>
      </div>

      {/* Modal: Column Mapping ("Confirma qué columna es cuál") */}
      {columnMappingModal && pendingFile && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-lg w-full p-6 space-y-4 max-h-[90vh] overflow-y-auto">
            <h3 className="text-lg font-bold text-slate-900">
              Confirma qué columna es cuál
            </h3>
            <p className="text-xs text-slate-600">
              No reconocimos automáticamente todas las columnas obligatorias del archivo. Selecciona el encabezado correspondiente y recordaremos tu elección para {detail.branch?.name}.
            </p>

            <div className="space-y-3">
              {ALL_MAPPING_FIELDS.map((field) => {
                const isReq = ['numero', 'valor_documento', 'condicion_pago', 'formas_pago'].includes(
                  field,
                );
                return (
                  <div key={field} className="grid grid-cols-2 items-center gap-3">
                    <label className="text-xs font-medium text-slate-700">
                      {FIELD_LABELS_ES[field]}
                      {isReq && <span className="text-red-600 ml-0.5">*</span>}
                    </label>
                    <select
                      value={columnMappingModal.mapping[field] ?? ''}
                      onChange={(e) =>
                        setColumnMappingModal((prev) =>
                          prev
                            ? {
                                ...prev,
                                mapping: {
                                  ...prev.mapping,
                                  [field]: e.target.value || undefined,
                                },
                              }
                            : null,
                        )
                      }
                      className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
                    >
                      <option value="">— No aplica —</option>
                      {columnMappingModal.detectedHeaders.map((h) => (
                        <option key={h} value={h}>
                          {h}
                        </option>
                      ))}
                    </select>
                  </div>
                );
              })}
            </div>

            <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
              <button
                type="button"
                onClick={() => {
                  setColumnMappingModal(null);
                  setPendingFile(null);
                }}
                className="px-4 py-2 text-xs font-medium text-slate-600 hover:text-slate-900"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() =>
                  void submitErpUpload(pendingFile, {
                    manualMapping: columnMappingModal.mapping,
                  })
                }
                className="px-4 py-2 text-xs font-semibold bg-[#0E7A2A] text-white rounded-lg hover:bg-[#0A5E1F]"
              >
                Guardar mapeo e importar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Warehouse Mismatch Confirmation */}
      {warehouseModal && pendingFile && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-6 space-y-4">
            <div className="flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  La bodega del archivo no coincide
                </h3>
                <p className="text-sm text-slate-600 mt-1">{warehouseModal.message}</p>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => {
                  setWarehouseModal(null);
                  setPendingFile(null);
                }}
                className="px-4 py-2 text-xs font-medium text-slate-600 hover:text-slate-900"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() =>
                  void submitErpUpload(pendingFile, {
                    manualMapping: warehouseModal.manualMapping,
                    confirmWarehouseMismatch: true,
                  })
                }
                className="px-4 py-2 text-xs font-semibold bg-amber-600 text-white rounded-lg hover:bg-amber-700"
              >
                Confirmar e importar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Return with changes (mandatory comment) */}
      {returnModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-6 space-y-4">
            <h3 className="text-base font-bold text-slate-900">Devolver cuadre con cambios</h3>
            <p className="text-xs text-slate-600">
              Indica claramente qué debe corregir el cajero. El día volverá a estado abierto para corrección.
            </p>
            <textarea
              rows={4}
              required
              placeholder="Describe los ajustes requeridos..."
              value={returnComment}
              onChange={(e) => setReturnComment(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setReturnModalOpen(false)}
                className="px-4 py-2 text-xs font-medium text-slate-600"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={!returnComment.trim() || actionLoading}
                onClick={() => void handleReview('returned', returnComment)}
                className="px-4 py-2 text-xs font-semibold bg-red-700 text-white rounded-lg hover:bg-red-800 disabled:opacity-50"
              >
                Confirmar devolución
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Reopen Day */}
      {reopenModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-6 space-y-4">
            <h3 className="text-base font-bold text-slate-900">Reabrir día cerrado</h3>
            <p className="text-xs text-slate-600">
              Podrás re-importar archivos o ajustar registros manuales. Los saldos pendientes de días posteriores se recalcularán automáticamente.
            </p>
            <input
              type="text"
              placeholder="Motivo de la reapertura (opcional)"
              value={reopenReason}
              onChange={(e) => setReopenReason(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setReopenModalOpen(false)}
                className="px-4 py-2 text-xs font-medium text-slate-600"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={actionLoading}
                onClick={() => void handleReopenDay()}
                className="px-4 py-2 text-xs font-semibold bg-[#0E7A2A] text-white rounded-lg hover:bg-[#0A5E1F]"
              >
                Reabrir ahora
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
