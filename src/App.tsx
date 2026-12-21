import React, { useEffect, useState } from 'react';
import {
  Building2,
  Calculator,
  History,
  LogOut,
  Menu,
  Settings,
  X,
} from 'lucide-react';
import { getTodayBogota } from './core/formatters.ts';
import {
  apiFetch,
  setInMemoryAuthToken,
  setOnUnauthorizedHandler,
  type BranchSummary,
  type SessionUser,
} from './lib/api.ts';
import { AdminView } from './components/AdminView.tsx';
import { ConsolidatedView } from './components/ConsolidatedView.tsx';
import { DailyClosureView } from './components/DailyClosureView.tsx';
import { HistoryView } from './components/HistoryView.tsx';
import { LoginView } from './components/LoginView.tsx';

type NavPage = 'daily' | 'history' | 'consolidated' | 'admin';

const DEFAULT_LOGO_FALLBACK = '/assets/aistudio/image_f6a82f85.png';

const ROLE_LABELS_ES: Record<string, string> = {
  cashier: 'Cajero',
  reviewer: 'Receptor',
  developer: 'Administración',
};

export default function App() {
  const [booting, setBooting] = useState(true);
  const [canSetupDev, setCanSetupDev] = useState(false);
  const [companyName, setCompanyName] = useState('COPAQUES');
  const [logoVersion, setLogoVersion] = useState(1);

  const [user, setUser] = useState<SessionUser | null>(null);
  const [branches, setBranches] = useState<BranchSummary[]>([]);
  const [activePage, setActivePage] = useState<NavPage>('daily');
  const [selectedBranchId, setSelectedBranchId] = useState<number>(1);
  const [selectedDate, setSelectedDate] = useState<string>(() => getTodayBogota());
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const hydrateSession = async () => {
    try {
      const status = await apiFetch<{
        canSetupDev?: boolean;
        companyName: string;
      }>('/api/auth/status');
      setCanSetupDev(Boolean(status.canSetupDev));
      setCompanyName(status.companyName || 'COPAQUES');

      try {
        const me = await apiFetch<{ user: SessionUser; branches: BranchSummary[] }>(
          '/api/auth/me',
        );
        setUser(me.user);
        setBranches(me.branches);
        if (me.user.branchId) {
          setSelectedBranchId(me.user.branchId);
        } else if (me.branches.length > 0) {
          setSelectedBranchId(me.branches[0].id);
        }
        setActivePage(me.user.role === 'reviewer' ? 'consolidated' : 'daily');
      } catch {
        setUser(null);
      }
    } catch {
      // Ignore boot errors
    } finally {
      setBooting(false);
    }
  };

  useEffect(() => {
    setOnUnauthorizedHandler(() => {
      setUser(null);
      setBranches([]);
    });
    void hydrateSession();
    return () => setOnUnauthorizedHandler(null);
  }, []);

  const handleAuthenticated = async (loggedUser: SessionUser) => {
    setUser(loggedUser);
    setCanSetupDev(false);
    try {
      const me = await apiFetch<{ user: SessionUser; branches: BranchSummary[] }>(
        '/api/auth/me',
      );
      setBranches(me.branches);
      if (me.user.branchId) {
        setSelectedBranchId(me.user.branchId);
      } else if (me.branches.length > 0) {
        setSelectedBranchId(me.branches[0].id);
      }
      setActivePage(me.user.role === 'reviewer' ? 'consolidated' : 'daily');
    } catch {
      // fallback
    }
  };

  const handleLogout = async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore
    }
    setInMemoryAuthToken(null);
    setUser(null);
    setBranches([]);
  };

  const refreshBranches = async () => {
    try {
      const me = await apiFetch<{ user: SessionUser; branches: BranchSummary[] }>('/api/auth/me');
      setBranches(me.branches);
    } catch {
      // ignore
    }
  };

  if (booting) {
    return (
      <div className="min-h-screen bg-[#F6F8F6] flex items-center justify-center">
        <p className="text-sm text-slate-500">Cargando sistema de cuadre de caja...</p>
      </div>
    );
  }

  if (!user) {
    return (
      <LoginView
        canSetupDev={canSetupDev}
        companyName={companyName}
        logoVersion={logoVersion}
        onAuthenticated={(u) => void handleAuthenticated(u)}
      />
    );
  }

  const navItems: Array<{ id: NavPage; label: string; icon: React.ReactNode }> = [
    ...(user.role !== 'cashier'
      ? [
          {
            id: 'consolidated' as NavPage,
            label: 'Consolidado 9 sedes',
            icon: <Building2 className="w-4 h-4" />,
          },
        ]
      : []),
    {
      id: 'daily',
      label: 'Cuadre del día',
      icon: <Calculator className="w-4 h-4" />,
    },
    {
      id: 'history',
      label: 'Historial',
      icon: <History className="w-4 h-4" />,
    },
    ...(user.role === 'developer'
      ? [
          {
            id: 'admin' as NavPage,
            label: 'Administración',
            icon: <Settings className="w-4 h-4" />,
          },
        ]
      : []),
  ];

  const currentBranchName =
    branches.find((b) => b.id === selectedBranchId)?.name || 'Sede';

  return (
    <div className="min-h-screen bg-[#F6F8F6] flex">
      {/* Desktop Left Sidebar (256px) */}
      <aside className="hidden lg:flex lg:flex-col lg:w-64 bg-white border-r border-slate-200 shrink-0">
        <div className="border-b border-slate-200 bg-white">
          <div className="h-1 bg-gradient-to-r from-[#0E7A2A] via-[#48A829] to-[#D4DE1F]" />
          <div className="px-4 py-3.5 flex items-center justify-center">
            <img
              src={`/api/logo?v=${logoVersion}`}
              alt={companyName}
              referrerPolicy="no-referrer"
              onError={(e) => {
                if (!e.currentTarget.src.includes(DEFAULT_LOGO_FALLBACK)) {
                  e.currentTarget.src = DEFAULT_LOGO_FALLBACK;
                }
              }}
              className="w-full max-h-14 object-contain"
            />
          </div>
        </div>

        <nav className="flex-1 p-3 space-y-1">
          {navItems.map((item) => {
            const active = activePage === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActivePage(item.id)}
                className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-[#0E7A2A] text-white'
                    : 'text-slate-600 hover:bg-emerald-50/70 hover:text-[#181A18]'
                }`}
              >
                {item.icon}
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-200 space-y-3">
          <div className="text-xs">
            <p className="font-semibold text-[#181A18] truncate">
              {user.fullName || user.username}
            </p>
            <p className="text-slate-500 mt-0.5 truncate">
              {user.fullName ? `${user.username} · ` : ''}
              {ROLE_LABELS_ES[user.role] ?? user.role}
              {user.role === 'cashier' && ` · ${currentBranchName}`}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void handleLogout()}
            className="w-full flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium text-slate-600 border border-slate-200 rounded-lg hover:bg-slate-50 hover:text-[#181A18] transition-colors"
          >
            <LogOut className="w-3.5 h-3.5" />
            Cerrar sesión
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Mobile Top Bar */}
        <header className="lg:hidden bg-white border-b border-slate-200">
          <div className="h-1 bg-gradient-to-r from-[#0E7A2A] via-[#48A829] to-[#D4DE1F]" />
          <div className="h-14 px-4 flex items-center justify-between">
            <img
              src={`/api/logo?v=${logoVersion}`}
              alt={companyName}
              referrerPolicy="no-referrer"
              onError={(e) => {
                if (!e.currentTarget.src.includes(DEFAULT_LOGO_FALLBACK)) {
                  e.currentTarget.src = DEFAULT_LOGO_FALLBACK;
                }
              }}
              className="h-9 w-auto object-contain"
            />
            <button
              type="button"
              onClick={() => setMobileMenuOpen((v) => !v)}
              className="p-2 text-slate-700"
              aria-label="Abrir menú"
            >
              {mobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
            </button>
          </div>
        </header>

        {mobileMenuOpen && (
          <div className="lg:hidden bg-white border-b border-slate-200 p-3 space-y-1">
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setActivePage(item.id);
                  setMobileMenuOpen(false);
                }}
                className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm font-medium ${
                  activePage === item.id
                    ? 'bg-[#0E7A2A] text-white'
                    : 'text-slate-700 hover:bg-emerald-50/70'
                }`}
              >
                {item.icon}
                <span>{item.label}</span>
              </button>
            ))}
            <button
              type="button"
              onClick={() => void handleLogout()}
              className="w-full flex items-center gap-2 px-3 py-2 text-sm text-red-700"
            >
              <LogOut className="w-4 h-4" />
              Cerrar sesión
            </button>
          </div>
        )}

        {/* Main Viewport */}
        <main className="flex-1 p-5 lg:p-8 max-w-[1400px] w-full mx-auto">
          {activePage === 'daily' && (
            <DailyClosureView
              user={user}
              branches={branches}
              branchId={selectedBranchId}
              date={selectedDate}
              onBranchChange={setSelectedBranchId}
              onDateChange={setSelectedDate}
            />
          )}

          {activePage === 'history' && (
            <HistoryView
              user={user}
              branches={branches}
              selectedBranchId={selectedBranchId}
              onOpenClosure={(bId, dt) => {
                setSelectedBranchId(bId);
                setSelectedDate(dt);
                setActivePage('daily');
              }}
            />
          )}

          {activePage === 'consolidated' && user.role !== 'cashier' && (
            <ConsolidatedView
              date={selectedDate}
              onDateChange={setSelectedDate}
              onOpenBranchClosure={(bId, dt) => {
                setSelectedBranchId(bId);
                setSelectedDate(dt);
                setActivePage('daily');
              }}
            />
          )}

          {activePage === 'admin' && user.role === 'developer' && (
            <AdminView
              onBranchesUpdated={() => void refreshBranches()}
              onLogoUpdated={() => setLogoVersion((v) => v + 1)}
            />
          )}
        </main>
      </div>
    </div>
  );
}
