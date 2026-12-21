import type {
  BranchColumnMapping,
  MixedAllocationEntry,
  ParsedPaymentMethod,
} from '../db/schema.ts';

export type UserRole = 'cashier' | 'reviewer' | 'developer';

export interface SessionUser {
  id: number;
  username: string;
  fullName: string;
  role: UserRole;
  branchId: number | null;
}

export interface BranchSummary {
  id: number;
  code: string;
  name: string;
  erpWarehouseName: string;
}

export interface ClosureInvoiceItem {
  id: number;
  voucherType: string;
  invoiceNumber: string;
  invoiceDate: string | null;
  warehouse: string | null;
  customer: string | null;
  seller: string | null;
  paymentCondition: string;
  paymentMethodsRaw: string;
  parsedMethodsJson: ParsedPaymentMethod[];
  comment: string | null;
  documentAmount: number;
  isMixed: boolean;
  mixedResolved: boolean;
  cashAmount: number;
  cardAmount: number;
  nonCashAmount: number;
  mixedAllocationsJson: MixedAllocationEntry[] | null;
  missingInLastImport: boolean;
}

export interface CashReceiptItem {
  id: number;
  receiptType: 'cash' | 'card';
  receiptNumber: string;
  amount: number;
  note: string;
  createdAt: string;
}

export interface CreditNoteItem {
  id: number;
  noteNumber: string;
  amount: number;
  concept: string;
  createdAt: string;
}

export interface ConsignmentItem {
  id: number;
  consignmentDate: string;
  destination: string;
  amount: number;
  reference: string;
  createdAt: string;
}

export interface ClosureCommentItem {
  id: number;
  authorDisplayName: string;
  authorRole: string;
  commentType: 'general' | 'return_reason' | 'review_note' | 'reopen_note';
  body: string;
  createdAt: string;
}

export interface ImportLogItem {
  id: number;
  originalFilename: string;
  fileSizeBytes: number;
  totalRows: number;
  importedCount: number;
  ignoredConditionCount: number;
  ignoredDateCount: number;
  missingFromPreviousCount: number;
  unrecognizedPaymentCodes: string[];
  warehouseMismatchConfirmed: boolean;
  uploadedAt: string;
  uploadedByName: string;
}

export interface ClosureDetailResponse {
  closure: {
    id: number;
    branchId: number;
    closureDate: string;
    status: 'open' | 'closed';
    reviewStatus: 'pending_review' | 'approved' | 'returned';
    responsiblePerson: string;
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
    differenceStatus: 'balanced' | 'pending' | 'surplus';
    unresolvedMixedCount: number;
    canClose: boolean;
    closedAt: string | null;
    reviewedAt: string | null;
  };
  branch: {
    id: number;
    code: string;
    name: string;
    erpWarehouseName: string;
    initialPendingBalance: number;
    columnMapping: BranchColumnMapping | null;
  } | null;
  invoices: ClosureInvoiceItem[];
  nonCashExcludedCount: number;
  receipts: CashReceiptItem[];
  creditNotes: CreditNoteItem[];
  consignments: ConsignmentItem[];
  comments: ClosureCommentItem[];
  imports: ImportLogItem[];
}

export interface GeminiFinding {
  severity: 'info' | 'alerta' | 'crítico';
  title: string;
  explanation: string;
  branchName: string;
  date: string;
}

export interface GeminiAnalysisResult {
  available: boolean;
  model: string;
  findings: GeminiFinding[];
  errorMessage?: string;
}

// Held strictly in JS memory (never localStorage) as fallback if iframe blocks third-party cookies
let inMemoryToken: string | null = null;
let onUnauthorizedHandler: (() => void) | null = null;

export function setInMemoryAuthToken(token: string | null): void {
  inMemoryToken = token;
}

export function setOnUnauthorizedHandler(handler: (() => void) | null): void {
  onUnauthorizedHandler = handler;
}

function maybeNotifyUnauthorized(path: string, status: number): void {
  if (
    status === 401 &&
    onUnauthorizedHandler &&
    !path.startsWith('/api/auth/login') &&
    !path.startsWith('/api/auth/me') &&
    !path.startsWith('/api/auth/bootstrap-dev')
  ) {
    inMemoryToken = null;
    onUnauthorizedHandler();
  }
}

export class ApiError extends Error {
  status: number;
  payload: Record<string, unknown>;

  constructor(message: string, status: number, payload: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.payload = payload;
  }
}

export async function apiFetch<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const headers = new Headers(options.headers);
  headers.set('X-Requested-With', 'XMLHttpRequest');

  if (inMemoryToken && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${inMemoryToken}`);
  }

  if (
    options.body &&
    !(options.body instanceof FormData) &&
    !headers.has('Content-Type')
  ) {
    headers.set('Content-Type', 'application/json');
  }

  let response: Response;
  try {
    response = await fetch(path, {
      ...options,
      headers,
      credentials: 'include',
    });
  } catch {
    throw new ApiError(
      'No se pudo conectar con el servidor. Verifica tu conexión a internet e intenta nuevamente.',
      0,
      {},
    );
  }

  if (!response.ok) {
    maybeNotifyUnauthorized(path, response.status);
    let payload: Record<string, unknown> = {};
    try {
      payload = (await response.json()) as Record<string, unknown>;
    } catch {
      payload = { error: `Error HTTP ${response.status}` };
    }
    const msg =
      typeof payload['error'] === 'string'
        ? payload['error']
        : typeof payload['message'] === 'string'
          ? payload['message']
          : 'Ocurrió un error al procesar la solicitud.';
    throw new ApiError(msg, response.status, payload);
  }

  return (await response.json()) as T;
}

export async function downloadAuthenticatedFile(
  path: string,
  fallbackFilename: string,
): Promise<void> {
  const headers = new Headers();
  headers.set('X-Requested-With', 'XMLHttpRequest');
  if (inMemoryToken) {
    headers.set('Authorization', `Bearer ${inMemoryToken}`);
  }

  let response: Response;
  try {
    response = await fetch(path, {
      method: 'GET',
      headers,
      credentials: 'include',
    });
  } catch {
    throw new Error(
      'No se pudo conectar con el servidor para descargar el archivo. Intenta nuevamente.',
    );
  }

  if (!response.ok) {
    maybeNotifyUnauthorized(path, response.status);
    let msg = 'No fue posible descargar el archivo.';
    try {
      const json = (await response.json()) as { error?: string };
      if (json.error) msg = json.error;
    } catch {
      // ignore
    }
    throw new Error(msg);
  }

  const blob = await response.blob();
  const disposition = response.headers.get('Content-Disposition') || '';
  const filenameMatch = /filename="?([^"]+)"?/.exec(disposition);
  const filename = filenameMatch ? filenameMatch[1] : fallbackFilename;

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
