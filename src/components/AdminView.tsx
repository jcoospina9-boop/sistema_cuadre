import React, { useEffect, useState } from 'react';
import {
  Download,
  ImagePlus,
  Plus,
  RotateCcw,
  Save,
  Trash2,
} from 'lucide-react';
import { formatCOP } from '../core/formatters.ts';
import { apiFetch, downloadAuthenticatedFile } from '../lib/api.ts';

interface AdminUserRow {
  id: number;
  username: string;
  fullName: string;
  role: 'cashier' | 'reviewer';
  branchId: number | null;
  branchName: string | null;
  isActive: boolean;
}

interface AdminBranchRow {
  id: number;
  code: string;
  name: string;
  erpWarehouseName: string;
  initialPendingBalance: number;
  isActive: boolean;
}

interface CatalogRow {
  id: number;
  code: string;
  label: string;
  category: 'cash' | 'card' | 'non_cash';
  isActive: boolean;
}

interface AuditLogRow {
  id: number;
  actorUsername: string;
  actorRole: string;
  action: string;
  entityType: string;
  entityId: string | null;
  branchName: string | null;
  detailsJson: Record<string, unknown> | null;
  ipAddress: string | null;
  createdAt: string;
}

interface DeletedPayload {
  closures: Array<{ id: number; label: string; branchName: string; amount: number; deletedAt: string }>;
  users: Array<{ id: number; username: string; fullName: string; role: string; deletedAt: string }>;
  receipts: Array<{ id: number; closureId: number; receiptNumber: string; receiptType: string; amount: number; deletedAt: string }>;
  creditNotes: Array<{ id: number; closureId: number; noteNumber: string; concept: string; amount: number; deletedAt: string }>;
  consignments: Array<{ id: number; closureId: number; consignmentDate: string; amount: number; reference: string; deletedAt: string }>;
}

interface AdminViewProps {
  onBranchesUpdated: () => void;
  onLogoUpdated: () => void;
}

type AdminTab =
  | 'users'
  | 'branches'
  | 'catalog'
  | 'settings'
  | 'backups'
  | 'deleted'
  | 'audit';

export function AdminView({ onBranchesUpdated, onLogoUpdated }: AdminViewProps) {
  const [tab, setTab] = useState<AdminTab>('users');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Data
  const [users, setUsers] = useState<AdminUserRow[]>([]);
  const [branches, setBranches] = useState<AdminBranchRow[]>([]);
  const [catalog, setCatalog] = useState<CatalogRow[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogRow[]>([]);
  const [deletedData, setDeletedData] = useState<DeletedPayload | null>(null);

  // User creation form
  const [newUsername, setNewUsername] = useState('');
  const [newFullName, setNewFullName] = useState('');
  const [newPin, setNewPin] = useState('');
  const [newRole, setNewRole] = useState<'cashier' | 'reviewer'>('cashier');
  const [newBranchId, setNewBranchId] = useState<string>('');
  const [resetPinUserId, setResetPinUserId] = useState<number | null>(null);
  const [resetPinValue, setResetPinValue] = useState('');
  const [editNameUserId, setEditNameUserId] = useState<number | null>(null);
  const [editNameValue, setEditNameValue] = useState('');
  const [myNewPin, setMyNewPin] = useState('');

  // Branch inline edits
  const [branchEdits, setBranchEdits] = useState<
    Record<number, { name: string; erpWarehouseName: string; initialPendingBalance: string }>
  >({});

  // Catalog form
  const [catCode, setCatCode] = useState('');
  const [catLabel, setCatLabel] = useState('');
  const [catCategory, setCatCategory] = useState<'cash' | 'card' | 'non_cash'>('non_cash');

  // Settings & logo
  const [companyName, setCompanyName] = useState('COPAQUES');
  const [reportTitle, setReportTitle] = useState('INFORME DIARIO DE VENTAS');
  const [logoPreviewNonce, setLogoPreviewNonce] = useState(0);

  // Backup filters
  const [backupBranchId, setBackupBranchId] = useState('');
  const [backupFrom, setBackupFrom] = useState('');
  const [backupTo, setBackupTo] = useState('');

  const loadBaseData = async () => {
    setError(null);
    try {
      const [uRes, bRes] = await Promise.all([
        apiFetch<{ users: AdminUserRow[] }>('/api/admin/users'),
        apiFetch<{ branches: AdminBranchRow[] }>('/api/admin/branches'),
      ]);
      setUsers(uRes.users);
      setBranches(bRes.branches);
      if (!newBranchId && bRes.branches.length > 0) {
        setNewBranchId(String(bRes.branches[0].id));
      }
      const edits: Record<number, { name: string; erpWarehouseName: string; initialPendingBalance: string }> = {};
      for (const b of bRes.branches) {
        edits[b.id] = {
          name: b.name,
          erpWarehouseName: b.erpWarehouseName,
          initialPendingBalance: String(b.initialPendingBalance),
        };
      }
      setBranchEdits(edits);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error cargando administración.');
    }
  };

  useEffect(() => {
    void loadBaseData();
  }, []);

  useEffect(() => {
    setError(null);
    if (tab === 'catalog') {
      void apiFetch<{ items: CatalogRow[] }>('/api/admin/payment-catalog')
        .then((r) => setCatalog(r.items))
        .catch((e) => setError(e instanceof Error ? e.message : 'Error cargando catálogo.'));
    } else if (tab === 'settings') {
      void apiFetch<{ companyName: string; reportTitle: string }>('/api/admin/settings')
        .then((r) => {
          setCompanyName(r.companyName);
          setReportTitle(r.reportTitle);
        })
        .catch((e) => setError(e instanceof Error ? e.message : 'Error cargando configuración.'));
    } else if (tab === 'deleted') {
      void apiFetch<DeletedPayload>('/api/admin/deleted')
        .then((r) => setDeletedData(r))
        .catch((e) => setError(e instanceof Error ? e.message : 'Error cargando eliminados.'));
    } else if (tab === 'audit') {
      void apiFetch<{ logs: AuditLogRow[] }>('/api/admin/audit-logs?limit=150')
        .then((r) => setAuditLogs(r.logs))
        .catch((e) => setError(e instanceof Error ? e.message : 'Error cargando auditoría.'));
    }
  }, [tab]);

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (!/^\d{4}$/.test(newPin)) {
      setError('El PIN debe tener exactamente 4 dígitos numéricos.');
      return;
    }
    try {
      await apiFetch('/api/admin/users', {
        method: 'POST',
        body: JSON.stringify({
          username: newUsername,
          fullName: newFullName,
          pin: newPin,
          role: newRole,
          branchId: newRole === 'cashier' ? Number(newBranchId) : null,
        }),
      });
      setNewUsername('');
      setNewFullName('');
      setNewPin('');
      setNotice('Usuario creado correctamente con PIN de 4 dígitos.');
      await loadBaseData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error creando usuario.');
    }
  };

  const handleToggleUserActive = async (u: AdminUserRow) => {
    try {
      await apiFetch(`/api/admin/users/${u.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: !u.isActive }),
      });
      await loadBaseData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error actualizando estado.');
    }
  };

  const handleResetPin = async (userId: number) => {
    if (!/^\d{4}$/.test(resetPinValue)) {
      setError('El nuevo PIN debe tener exactamente 4 dígitos numéricos.');
      return;
    }
    setError(null);
    setNotice(null);
    try {
      await apiFetch(`/api/admin/users/${userId}`, {
        method: 'PATCH',
        body: JSON.stringify({ pin: resetPinValue }),
      });
      setResetPinUserId(null);
      setResetPinValue('');
      setNotice('PIN actualizado correctamente.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error cambiando PIN.');
    }
  };

  const handleSaveInformationalName = async (userId: number) => {
    setError(null);
    setNotice(null);
    try {
      await apiFetch(`/api/admin/users/${userId}`, {
        method: 'PATCH',
        body: JSON.stringify({ fullName: editNameValue }),
      });
      setEditNameUserId(null);
      setEditNameValue('');
      setNotice('Nombre informativo actualizado.');
      await loadBaseData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error actualizando nombre.');
    }
  };

  const handleUpdateMyPin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (!/^\d{4}$/.test(myNewPin)) {
      setError('Tu nuevo PIN debe tener exactamente 4 dígitos numéricos.');
      return;
    }
    try {
      await apiFetch('/api/admin/my-pin', {
        method: 'PATCH',
        body: JSON.stringify({ pin: myNewPin }),
      });
      setMyNewPin('');
      setNotice('Tu PIN de acceso fue actualizado a 4 dígitos correctamente.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error actualizando tu PIN.');
    }
  };

  const handleSoftDeleteUser = async (userId: number) => {
    try {
      await apiFetch(`/api/admin/users/${userId}`, { method: 'DELETE' });
      setNotice('Usuario enviado a la papelera de eliminados.');
      await loadBaseData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error eliminando usuario.');
    }
  };

  const handleSaveBranch = async (branchId: number) => {
    const edit = branchEdits[branchId];
    if (!edit) return;
    setError(null);
    setNotice(null);
    try {
      await apiFetch(`/api/admin/branches/${branchId}`, {
        method: 'PATCH',
        body: JSON.stringify(edit),
      });
      setNotice('Sede y saldo inicial actualizados correctamente.');
      await loadBaseData();
      onBranchesUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error guardando sede.');
    }
  };

  const handleAddCatalogItem = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiFetch('/api/admin/payment-catalog', {
        method: 'POST',
        body: JSON.stringify({ code: catCode, label: catLabel, category: catCategory }),
      });
      setCatCode('');
      setCatLabel('');
      const r = await apiFetch<{ items: CatalogRow[] }>('/api/admin/payment-catalog');
      setCatalog(r.items);
      setNotice('Catálogo de formas de pago actualizado.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error guardando forma de pago.');
    }
  };

  const handleUpdateCatalogCategory = async (
    item: CatalogRow,
    category: 'cash' | 'card' | 'non_cash',
  ) => {
    try {
      await apiFetch(`/api/admin/payment-catalog/${item.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ category }),
      });
      const r = await apiFetch<{ items: CatalogRow[] }>('/api/admin/payment-catalog');
      setCatalog(r.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error actualizando categoría.');
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/api/admin/settings', {
        method: 'PUT',
        body: JSON.stringify({ companyName, reportTitle }),
      });
      setNotice('Configuración de informes guardada.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error guardando configuración.');
    }
  };

  const handleUploadLogo = async (file: File) => {
    setError(null);
    setNotice(null);
    try {
      const fd = new FormData();
      fd.append('logo', file);
      await apiFetch('/api/admin/logo', { method: 'POST', body: fd });
      setNotice('Logo institucional actualizado para interfaz e informes PDF.');
      setLogoPreviewNonce((v) => v + 1);
      onLogoUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error subiendo logo.');
    }
  };

  const handleDownloadBackup = async (format: 'xlsx' | 'csv' | 'zip') => {
    const qs = new URLSearchParams({ format });
    if (backupBranchId) qs.set('branchId', backupBranchId);
    if (backupFrom) qs.set('from', backupFrom);
    if (backupTo) qs.set('to', backupTo);
    try {
      await downloadAuthenticatedFile(
        `/api/admin/backup?${qs.toString()}`,
        `Respaldo_Copaques.${format}`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No fue posible descargar la copia.');
    }
  };

  const handleDownloadProjectZip = async () => {
    setError(null);
    try {
      await downloadAuthenticatedFile(
        '/api/admin/project-zip',
        `copaques-cuadre-caja-${new Date().toISOString().slice(0, 10)}.zip`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No fue posible descargar el ZIP del proyecto.');
    }
  };

  const handleRestoreOrPurge = async (
    mode: 'restore' | 'purge',
    entityType: string,
    id: number,
  ) => {
    setError(null);
    try {
      await apiFetch(`/api/admin/deleted/${mode}`, {
        method: 'POST',
        body: JSON.stringify({ entityType, id }),
      });
      setNotice(
        mode === 'restore'
          ? 'Registro recuperado correctamente.'
          : 'Registro borrado definitivamente.',
      );
      const r = await apiFetch<DeletedPayload>('/api/admin/deleted');
      setDeletedData(r);
      await loadBaseData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error procesando registro eliminado.');
    }
  };

  const tabs: Array<{ id: AdminTab; label: string }> = [
    { id: 'users', label: 'Usuarios' },
    { id: 'branches', label: 'Sedes y saldos' },
    { id: 'catalog', label: 'Formas de pago' },
    { id: 'settings', label: 'Logo y PDF' },
    { id: 'backups', label: 'Respaldos' },
    { id: 'deleted', label: 'Eliminados' },
    { id: 'audit', label: 'Auditoría' },
  ];

  return (
    <div className="space-y-6 pb-10">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Administración del sistema</h1>
        <p className="text-sm text-slate-500 mt-1">
          Gestión exclusiva de perfiles, sedes, catálogo ERP, copias de seguridad, eliminados y auditoría.
        </p>
      </div>

      {/* Horizontal segmented nav */}
      <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-200/70 rounded-lg w-fit">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              tab === t.id
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {error && (
        <div className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-4 py-3">
          {error}
        </div>
      )}
      {notice && (
        <div className="text-sm text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-4 py-3">
          {notice}
        </div>
      )}

      {/* TAB 1: USERS */}
      {tab === 'users' && (
        <div className="space-y-6">
          <form
            onSubmit={handleCreateUser}
            className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
          >
            <div>
              <h2 className="text-base font-semibold text-slate-900">Crear usuario operativo</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                El acceso funciona con usuario y PIN numérico de 4 dígitos. El nombre es opcional y solo informativo.
              </p>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-5 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Usuario</label>
                <input
                  type="text"
                  required
                  placeholder="cajero.rionegro"
                  value={newUsername}
                  onChange={(e) => setNewUsername(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  PIN (4 dígitos)
                </label>
                <input
                  type="password"
                  inputMode="numeric"
                  required
                  maxLength={4}
                  pattern="[0-9]{4}"
                  placeholder="0000"
                  value={newPin}
                  onChange={(e) => setNewPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                  className="w-full px-3 py-2 text-sm font-mono-num tracking-[0.3em] border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Nombre <span className="text-slate-400 font-normal">(informativo)</span>
                </label>
                <input
                  type="text"
                  placeholder="Opcional · María Gómez"
                  value={newFullName}
                  onChange={(e) => setNewFullName(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Rol</label>
                <select
                  value={newRole}
                  onChange={(e) =>
                    setNewRole(e.target.value === 'reviewer' ? 'reviewer' : 'cashier')
                  }
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="cashier">Cajero (1 sede)</option>
                  <option value="reviewer">Receptor (9 sedes)</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Sede asignada</label>
                <select
                  disabled={newRole === 'reviewer'}
                  value={newBranchId}
                  onChange={(e) => setNewBranchId(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white disabled:bg-slate-100"
                >
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="flex justify-end">
              <button
                type="submit"
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-[#0E7A2A] text-white rounded-lg hover:bg-[#0A5E1F]"
              >
                <Plus className="w-4 h-4" />
                Crear usuario
              </button>
            </div>
          </form>

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-left text-xs font-semibold text-slate-600">
                  <th className="py-3 px-4">Usuario</th>
                  <th className="py-3 px-4">Nombre (informativo)</th>
                  <th className="py-3 px-4">Rol</th>
                  <th className="py-3 px-4">Sede</th>
                  <th className="py-3 px-4">Estado</th>
                  <th className="py-3 px-4 text-right">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {users.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-slate-500 text-xs">
                      Aún no has creado cajeros ni receptor. Usa el formulario superior para crearlos.
                    </td>
                  </tr>
                ) : (
                  users.map((u) => (
                    <tr key={u.id}>
                      <td className="py-3 px-4 font-mono-num text-xs font-medium text-slate-900">
                        {u.username}
                      </td>
                      <td className="py-3 px-4 text-slate-800">
                        {editNameUserId === u.id ? (
                          <span className="inline-flex items-center gap-1.5 text-xs">
                            <input
                              type="text"
                              placeholder="Opcional"
                              value={editNameValue}
                              onChange={(e) => setEditNameValue(e.target.value)}
                              className="px-2 py-1 border border-slate-300 rounded w-44"
                            />
                            <button
                              type="button"
                              onClick={() => void handleSaveInformationalName(u.id)}
                              className="font-semibold text-[#0E7A2A] hover:underline"
                            >
                              Guardar
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditNameUserId(null)}
                              className="text-slate-500"
                            >
                              Cancelar
                            </button>
                          </span>
                        ) : (
                          <span className={u.fullName ? 'text-slate-800' : 'text-slate-400'}>
                            {u.fullName || '—'}
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-600">
                        {u.role === 'reviewer' ? 'Receptor' : 'Cajero'}
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-600">
                        {u.role === 'reviewer' ? 'Todas las sedes' : u.branchName || 'Sin sede'}
                      </td>
                      <td className="py-3 px-4 text-xs">
                        <span className={u.isActive ? 'text-emerald-700 font-medium' : 'text-slate-400'}>
                          {u.isActive ? 'Activo' : 'Desactivado'}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap space-x-3 text-xs">
                        {resetPinUserId === u.id ? (
                          <span className="inline-flex items-center gap-1.5">
                            <input
                              type="password"
                              inputMode="numeric"
                              maxLength={4}
                              placeholder="PIN 4 dígitos"
                              value={resetPinValue}
                              onChange={(e) =>
                                setResetPinValue(e.target.value.replace(/\D/g, '').slice(0, 4))
                              }
                              className="px-2 py-1 border border-slate-300 rounded w-28 font-mono-num tracking-[0.2em]"
                            />
                            <button
                              type="button"
                              onClick={() => void handleResetPin(u.id)}
                              className="font-semibold text-[#0E7A2A] hover:underline"
                            >
                              Guardar
                            </button>
                            <button
                              type="button"
                              onClick={() => setResetPinUserId(null)}
                              className="text-slate-500"
                            >
                              Cancelar
                            </button>
                          </span>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                setResetPinUserId(u.id);
                                setResetPinValue('');
                              }}
                              className="text-[#0E7A2A] hover:underline font-medium"
                            >
                              Cambiar PIN
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setEditNameUserId(u.id);
                                setEditNameValue(u.fullName);
                              }}
                              className="text-slate-600 hover:underline"
                            >
                              Nombre
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleToggleUserActive(u)}
                              className="text-slate-600 hover:underline"
                            >
                              {u.isActive ? 'Desactivar' : 'Activar'}
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleSoftDeleteUser(u.id)}
                              className="text-red-600 hover:underline"
                            >
                              Eliminar
                            </button>
                          </>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          <form
            onSubmit={handleUpdateMyPin}
            className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col sm:flex-row sm:items-end justify-between gap-4"
          >
            <div>
              <h3 className="text-sm font-semibold text-slate-900">Mi PIN de acceso (4 dígitos)</h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Cambia tu propia clave de administrador a un PIN numérico de 4 dígitos (si no está fijada por variable de entorno).
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <input
                type="password"
                inputMode="numeric"
                maxLength={4}
                pattern="[0-9]{4}"
                placeholder="Nuevo PIN"
                value={myNewPin}
                onChange={(e) => setMyNewPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                className="w-32 px-3 py-2 text-sm font-mono-num tracking-[0.25em] border border-slate-300 rounded-lg"
              />
              <button
                type="submit"
                className="px-4 py-2 text-xs font-semibold bg-[#0E7A2A] text-white rounded-lg hover:bg-[#0A5E1F] whitespace-nowrap"
              >
                Actualizar mi PIN
              </button>
            </div>
          </form>
        </div>
      )}

      {/* TAB 2: BRANCHES */}
      {tab === 'branches' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="p-4 border-b border-slate-200">
            <p className="text-xs text-slate-600">
              Configura el nombre del almacén, el nombre exacto de bodega en el ERP y el saldo pendiente inicial de arranque de cada sede.
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-left text-xs font-semibold text-slate-600">
                  <th className="py-3 px-4">Código</th>
                  <th className="py-3 px-4">Nombre del almacén</th>
                  <th className="py-3 px-4">Bodega en el ERP</th>
                  <th className="py-3 px-4 text-right">Saldo inicial (COP)</th>
                  <th className="py-3 px-4 text-right">Guardar</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {branches.map((b) => {
                  const edit = branchEdits[b.id] ?? {
                    name: b.name,
                    erpWarehouseName: b.erpWarehouseName,
                    initialPendingBalance: String(b.initialPendingBalance),
                  };
                  return (
                    <tr key={b.id}>
                      <td className="py-2.5 px-4 font-mono-num text-xs text-slate-500">{b.code}</td>
                      <td className="py-2.5 px-4">
                        <input
                          type="text"
                          value={edit.name}
                          onChange={(e) =>
                            setBranchEdits((prev) => ({
                              ...prev,
                              [b.id]: { ...edit, name: e.target.value },
                            }))
                          }
                          className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-lg"
                        />
                      </td>
                      <td className="py-2.5 px-4">
                        <input
                          type="text"
                          value={edit.erpWarehouseName}
                          onChange={(e) =>
                            setBranchEdits((prev) => ({
                              ...prev,
                              [b.id]: { ...edit, erpWarehouseName: e.target.value },
                            }))
                          }
                          className="w-full px-2.5 py-1.5 text-sm font-mono-num border border-slate-300 rounded-lg"
                        />
                      </td>
                      <td className="py-2.5 px-4">
                        <input
                          type="text"
                          inputMode="numeric"
                          value={edit.initialPendingBalance}
                          onChange={(e) =>
                            setBranchEdits((prev) => ({
                              ...prev,
                              [b.id]: { ...edit, initialPendingBalance: e.target.value },
                            }))
                          }
                          className="w-36 ml-auto block px-2.5 py-1.5 text-sm font-mono-num text-right border border-slate-300 rounded-lg"
                        />
                      </td>
                      <td className="py-2.5 px-4 text-right">
                        <button
                          type="button"
                          onClick={() => void handleSaveBranch(b.id)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold bg-[#0E7A2A] text-white rounded-lg hover:bg-[#0A5E1F]"
                        >
                          <Save className="w-3.5 h-3.5" />
                          Guardar
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 3: PAYMENT CATALOG */}
      {tab === 'catalog' && (
        <div className="space-y-6">
          <form
            onSubmit={handleAddCatalogItem}
            className="bg-white border border-slate-200 rounded-xl p-5 grid grid-cols-1 md:grid-cols-4 gap-3 items-end"
          >
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Código ERP</label>
              <input
                type="text"
                required
                placeholder="ej. 96-5"
                value={catCode}
                onChange={(e) => setCatCode(e.target.value)}
                className="w-full px-3 py-2 text-sm font-mono-num border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Descripción</label>
              <input
                type="text"
                required
                placeholder="Transferencia Davivienda"
                value={catLabel}
                onChange={(e) => setCatLabel(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Categoría</label>
              <select
                value={catCategory}
                onChange={(e) =>
                  setCatCategory(e.target.value as 'cash' | 'card' | 'non_cash')
                }
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
              >
                <option value="cash">Efectivo (entra a consignación)</option>
                <option value="card">Tarjeta (informativo, no consigna)</option>
                <option value="non_cash">No efectivo (excluido)</option>
              </select>
            </div>
            <button
              type="submit"
              className="px-4 py-2 text-xs font-semibold bg-[#0E7A2A] text-white rounded-lg hover:bg-[#0A5E1F] h-[38px]"
            >
              Guardar código
            </button>
          </form>

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-left text-xs font-semibold text-slate-600">
                  <th className="py-3 px-4">Código</th>
                  <th className="py-3 px-4">Descripción</th>
                  <th className="py-3 px-4">Categoría contable</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {catalog.map((item) => (
                  <tr key={item.id}>
                    <td className="py-2.5 px-4 font-mono-num font-semibold text-slate-900">
                      {item.code}
                    </td>
                    <td className="py-2.5 px-4 text-slate-700">{item.label}</td>
                    <td className="py-2.5 px-4">
                      <select
                        value={item.category}
                        onChange={(e) =>
                          void handleUpdateCatalogCategory(
                            item,
                            e.target.value as 'cash' | 'card' | 'non_cash',
                          )
                        }
                        className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
                      >
                        <option value="cash">Efectivo</option>
                        <option value="card">Tarjeta</option>
                        <option value="non_cash">No efectivo</option>
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 4: LOGO & PDF SETTINGS */}
      {tab === 'settings' && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <form
            onSubmit={handleSaveSettings}
            className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
          >
            <h2 className="text-base font-semibold text-slate-900">Encabezado del informe PDF</h2>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                Nombre de la empresa
              </label>
              <input
                type="text"
                value={companyName}
                onChange={(e) => setCompanyName(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                Título del informe PDF
              </label>
              <input
                type="text"
                value={reportTitle}
                onChange={(e) => setReportTitle(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <button
              type="submit"
              className="px-4 py-2 text-xs font-semibold bg-[#0E7A2A] text-white rounded-lg hover:bg-[#0A5E1F]"
            >
              Guardar configuración
            </button>
          </form>

          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <h2 className="text-base font-semibold text-slate-900">Logo de Copaques</h2>
            <p className="text-xs text-slate-500">
              Se almacena en PostgreSQL (sin disco local) y se inserta automáticamente en la interfaz y en el encabezado del PDF diario.
            </p>
            <div className="rounded-lg border border-slate-200 bg-white p-3 flex items-center justify-center">
              <img
                src={`/api/logo?v=${logoPreviewNonce}`}
                onError={(e) => {
                  (e.currentTarget as HTMLImageElement).src =
                    '/assets/aistudio/image_f6a82f85.png';
                }}
                alt="Logo activo de Copaques"
                className="max-h-20 w-auto object-contain"
              />
            </div>
            <label className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-white border border-slate-300 rounded-lg cursor-pointer hover:bg-slate-50">
              <ImagePlus className="w-4 h-4 text-[#0E7A2A]" />
              Subir nuevo logo (PNG/JPG, máx. 2 MB)
              <input
                type="file"
                accept="image/png,image/jpeg"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handleUploadLogo(f);
                }}
              />
            </label>
          </div>
        </div>
      )}

      {/* TAB 5: BACKUPS */}
      {tab === 'backups' && (
        <div className="space-y-5 max-w-2xl">
          <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Descarga de copias de registros
              </h2>
              <p className="text-xs text-slate-500 mt-1">
                Descarga un respaldo completo o filtrado por sede y rango de fechas (cuadres, facturas de contado, recibos, notas crédito y consignaciones).
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Sede</label>
                <select
                  value={backupBranchId}
                  onChange={(e) => setBackupBranchId(e.target.value)}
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
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Desde</label>
                <input
                  type="date"
                  value={backupFrom}
                  onChange={(e) => setBackupFrom(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Hasta</label>
                <input
                  type="date"
                  value={backupTo}
                  onChange={(e) => setBackupTo(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
            </div>

            <div className="flex flex-wrap gap-3">
              <button
                type="button"
                onClick={() => void handleDownloadBackup('zip')}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-[#0E7A2A] text-white rounded-lg hover:bg-[#0A5E1F]"
              >
                <Download className="w-4 h-4" />
                Descargar respaldo ZIP (.zip)
              </button>
              <button
                type="button"
                onClick={() => void handleDownloadBackup('xlsx')}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium bg-white border border-slate-300 text-slate-800 rounded-lg hover:bg-slate-50"
              >
                <Download className="w-4 h-4" />
                Excel (.xlsx)
              </button>
              <button
                type="button"
                onClick={() => void handleDownloadBackup('csv')}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium bg-white border border-slate-300 text-slate-800 rounded-lg hover:bg-slate-50"
              >
                <Download className="w-4 h-4" />
                CSV (.csv)
              </button>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Código fuente del proyecto (.zip)
              </h2>
              <p className="text-xs text-slate-500 mt-1">
                Descarga el proyecto limpio listo para desplegar en Railway (sin secretos ni dependencias compiladas).
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handleDownloadProjectZip()}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-[#0E7A2A] text-white rounded-lg hover:bg-[#0A5E1F] whitespace-nowrap shrink-0"
            >
              <Download className="w-4 h-4" />
              Descargar proyecto (.zip)
            </button>
          </div>
        </div>
      )}

      {/* TAB 6: SOFT DELETED TRASH */}
      {tab === 'deleted' && deletedData && (
        <div className="space-y-4">
          <p className="text-xs text-slate-600">
            Los elementos eliminados se conservan de forma recuperable. Solo el desarrollador puede restaurarlos o borrarlos definitivamente.
          </p>

          {[
            {
              title: 'Cuadres eliminados',
              entityType: 'daily_closure',
              rows: deletedData.closures.map((c) => ({
                id: c.id,
                summary: `${c.branchName} · ${c.label} · ${formatCOP(c.amount)}`,
                deletedAt: c.deletedAt,
              })),
            },
            {
              title: 'Usuarios eliminados',
              entityType: 'user',
              rows: deletedData.users.map((u) => ({
                id: u.id,
                summary: `${u.username}${u.fullName ? ` (${u.fullName})` : ''} · ${u.role}`,
                deletedAt: u.deletedAt,
              })),
            },
            {
              title: 'Recibos de caja eliminados',
              entityType: 'cash_receipt',
              rows: deletedData.receipts.map((r) => ({
                id: r.id,
                summary: `Recibo ${r.receiptNumber} (${r.receiptType}) · ${formatCOP(r.amount)}`,
                deletedAt: r.deletedAt,
              })),
            },
            {
              title: 'Notas crédito eliminadas',
              entityType: 'credit_note',
              rows: deletedData.creditNotes.map((n) => ({
                id: n.id,
                summary: `NC ${n.noteNumber} (${n.concept}) · ${formatCOP(n.amount)}`,
                deletedAt: n.deletedAt,
              })),
            },
            {
              title: 'Consignaciones eliminadas',
              entityType: 'consignment',
              rows: deletedData.consignments.map((c) => ({
                id: c.id,
                summary: `Celta ${c.consignmentDate} · ${formatCOP(c.amount)} ${c.reference ? `(${c.reference})` : ''}`,
                deletedAt: c.deletedAt,
              })),
            },
          ].map((section) => (
            <div
              key={section.entityType}
              className="bg-white border border-slate-200 rounded-xl overflow-hidden"
            >
              <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-700">
                {section.title} ({section.rows.length})
              </div>
              {section.rows.length === 0 ? (
                <p className="px-4 py-4 text-xs text-slate-400">Sin elementos en papelera.</p>
              ) : (
                <div className="divide-y divide-slate-100">
                  {section.rows.map((r) => (
                    <div
                      key={r.id}
                      className="px-4 py-2.5 flex items-center justify-between gap-4 text-xs"
                    >
                      <div>
                        <p className="font-medium text-slate-800">{r.summary}</p>
                        <p className="text-[11px] text-slate-400">
                          Eliminado: {new Date(r.deletedAt).toLocaleString('es-CO', { timeZone: 'America/Bogota' })}
                        </p>
                      </div>
                      <div className="flex items-center gap-3 shrink-0">
                        <button
                          type="button"
                          onClick={() => void handleRestoreOrPurge('restore', section.entityType, r.id)}
                          className="inline-flex items-center gap-1 text-emerald-700 font-semibold hover:underline"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          Recuperar
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleRestoreOrPurge('purge', section.entityType, r.id)}
                          className="inline-flex items-center gap-1 text-red-700 font-semibold hover:underline"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          Borrar definitivamente
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* TAB 7: AUDIT LOGS */}
      {tab === 'audit' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-left font-semibold text-slate-600">
                  <th className="py-3 px-3.5">Fecha/Hora</th>
                  <th className="py-3 px-3">Usuario</th>
                  <th className="py-3 px-3">Acción</th>
                  <th className="py-3 px-3">Sede</th>
                  <th className="py-3 px-3">Detalle</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {auditLogs.map((log) => (
                  <tr key={log.id} className="hover:bg-slate-50/70">
                    <td className="py-2.5 px-3.5 font-mono-num text-slate-600 whitespace-nowrap">
                      {new Date(log.createdAt).toLocaleString('es-CO', {
                        timeZone: 'America/Bogota',
                      })}
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <span className="font-medium text-slate-900">{log.actorUsername}</span>
                      <span className="text-slate-400 ml-1">({log.actorRole})</span>
                    </td>
                    <td className="py-2.5 px-3 font-mono-num font-medium text-[#0E7A2A] whitespace-nowrap">
                      {log.action}
                    </td>
                    <td className="py-2.5 px-3 text-slate-600 whitespace-nowrap">
                      {log.branchName || '—'}
                    </td>
                    <td className="py-2.5 px-3 font-mono-num text-[11px] text-slate-500 max-w-md truncate">
                      {log.detailsJson ? JSON.stringify(log.detailsJson) : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
