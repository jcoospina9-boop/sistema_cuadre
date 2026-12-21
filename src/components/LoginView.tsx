import React, { useEffect, useRef, useState } from 'react';
import { ArrowRight, Lock, ShieldCheck, User, X } from 'lucide-react';
import { ApiError, apiFetch, setInMemoryAuthToken, type SessionUser } from '../lib/api.ts';

interface LoginViewProps {
  canSetupDev: boolean;
  companyName: string;
  logoVersion: number;
  onAuthenticated: (user: SessionUser) => void;
}

const DEFAULT_LOGO_FALLBACK = '/assets/aistudio/image_f6a82f85.png';
const SECRET_CLICK_TARGET = 5;

export function LoginView({
  canSetupDev,
  companyName,
  logoVersion,
  onAuthenticated,
}: LoginViewProps) {
  // Normal login state
  const [username, setUsername] = useState('');
  const [pin, setPin] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [logoFailed, setLogoFailed] = useState(false);

  // Secret developer setup modal state (never shown unless triggered secretly & allowed by server)
  const [secretModalOpen, setSecretModalOpen] = useState(false);
  const [devUsername, setDevUsername] = useState('');
  const [devPin, setDevPin] = useState('');
  const [devConfirmPin, setDevConfirmPin] = useState('');
  const [devFullName, setDevFullName] = useState('');
  const [devSubmitting, setDevSubmitting] = useState(false);
  const [devError, setDevError] = useState<string | null>(null);

  const clickCountRef = useRef(0);
  const clickTimerRef = useRef<number | null>(null);

  // Secret keyboard shortcut: Ctrl + Shift + D (only opens when canSetupDev is true)
  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.ctrlKey && ev.shiftKey && (ev.key === 'D' || ev.key === 'd')) {
        if (canSetupDev) {
          ev.preventDefault();
          setDevError(null);
          setSecretModalOpen(true);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [canSetupDev]);

  const handleSecretLogoClick = () => {
    if (!canSetupDev) return;
    clickCountRef.current += 1;
    if (clickTimerRef.current) {
      window.clearTimeout(clickTimerRef.current);
    }
    if (clickCountRef.current >= SECRET_CLICK_TARGET) {
      clickCountRef.current = 0;
      setDevError(null);
      setSecretModalOpen(true);
      return;
    }
    clickTimerRef.current = window.setTimeout(() => {
      clickCountRef.current = 0;
    }, 2000);
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const data = await apiFetch<{ user: SessionUser; token?: string }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username: username.trim(), pin }),
      });
      if (data.token) {
        setInMemoryAuthToken(data.token);
      }
      onAuthenticated(data.user);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No fue posible iniciar sesión.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSecretBootstrap = async (e: React.FormEvent) => {
    e.preventDefault();
    setDevError(null);
    if (!/^\d{4}$/.test(devPin)) {
      setDevError('El PIN debe tener exactamente 4 dígitos numéricos.');
      return;
    }
    if (devPin !== devConfirmPin) {
      setDevError('Los PIN ingresados no coinciden.');
      return;
    }
    setDevSubmitting(true);
    try {
      const data = await apiFetch<{ user: SessionUser; token?: string }>(
        '/api/auth/bootstrap-dev',
        {
          method: 'POST',
          body: JSON.stringify({
            username: devUsername.trim(),
            fullName: devFullName.trim(),
            pin: devPin,
          }),
        },
      );
      if (data.token) {
        setInMemoryAuthToken(data.token);
      }
      setSecretModalOpen(false);
      onAuthenticated(data.user);
    } catch (err) {
      setDevError(err instanceof ApiError ? err.message : 'Error creando el acceso.');
    } finally {
      setDevSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F6F8F6] flex flex-col items-center justify-center px-4 py-10">
      <div className="w-full max-w-sm bg-white border border-slate-200 rounded-xl overflow-hidden shadow-xs">
        <div className="h-1.5 bg-gradient-to-r from-[#0E7A2A] via-[#48A829] to-[#D4DE1F]" />

        <div className="p-8">
          <div className="flex flex-col items-center text-center mb-7">
            <div
              onClick={handleSecretLogoClick}
              className="w-full max-w-[230px] select-none mb-4"
            >
              {!logoFailed ? (
                <img
                  src={`/api/logo?v=${logoVersion}`}
                  alt={`Logo ${companyName}`}
                  referrerPolicy="no-referrer"
                  onError={(ev) => {
                    const target = ev.currentTarget;
                    if (!target.src.includes(DEFAULT_LOGO_FALLBACK)) {
                      target.src = DEFAULT_LOGO_FALLBACK;
                    } else {
                      setLogoFailed(true);
                    }
                  }}
                  className="w-full h-auto object-contain block pointer-events-none"
                />
              ) : (
                <div className="py-2 text-[#181A18] font-bold text-xl">{companyName}</div>
              )}
            </div>

            <h1 className="text-lg font-bold tracking-tight text-[#181A18]">
              Sistema de cuadre
            </h1>
          </div>

          <form onSubmit={handleLogin} className="space-y-4">
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1.5">
                Usuario
              </label>
              <div className="relative">
                <User className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  required
                  autoComplete="username"
                  placeholder="Nombre de usuario"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  className="w-full pl-10 pr-3.5 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0E7A2A]/20 focus:border-[#0E7A2A]"
                />
              </div>
            </div>

            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1.5">
                PIN (4 dígitos)
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="password"
                  inputMode="numeric"
                  required
                  autoComplete="current-password"
                  placeholder="••••"
                  value={pin}
                  onChange={(e) => setPin(e.target.value)}
                  className="w-full pl-10 pr-3.5 py-2.5 text-sm font-mono-num tracking-[0.25em] border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0E7A2A]/20 focus:border-[#0E7A2A]"
                />
              </div>
            </div>

            {error && (
              <p className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3.5 py-2.5">
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full flex items-center justify-center gap-2 py-2.5 px-4 bg-[#0E7A2A] text-white text-sm font-semibold rounded-lg hover:bg-[#0A5E1F] transition-colors disabled:opacity-60 whitespace-nowrap"
            >
              <span>{submitting ? 'Verificando...' : 'Ingresar'}</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </form>
        </div>
      </div>

      {/* Hidden modal triggered ONLY by secret gesture (5 clicks on logo or Ctrl+Shift+D) when setup is open */}
      {secretModalOpen && canSetupDev && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl w-full max-w-md p-6 relative shadow-xl">
            <button
              type="button"
              onClick={() => setSecretModalOpen(false)}
              className="absolute top-4 right-4 p-1.5 text-slate-400 hover:text-slate-700 rounded-lg"
              aria-label="Cerrar"
            >
              <X className="w-4 h-4" />
            </button>

            <div className="flex items-center gap-2 text-[#0E7A2A] mb-1">
              <ShieldCheck className="w-5 h-5" />
              <h3 className="text-lg font-bold text-[#181A18]">
                Acceso reservado
              </h3>
            </div>
            <p className="text-xs text-slate-500 mb-5">
              Define el usuario y PIN numérico de 4 dígitos para la cuenta oculta. Una vez creado, este formulario se bloquea automáticamente.
            </p>

            <form onSubmit={handleSecretBootstrap} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Usuario
                </label>
                <input
                  type="text"
                  required
                  autoComplete="username"
                  placeholder="ej. dev.copaques"
                  value={devUsername}
                  onChange={(e) => setDevUsername(e.target.value)}
                  className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0E7A2A]/20 focus:border-[#0E7A2A]"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    PIN (4 dígitos)
                  </label>
                  <input
                    type="password"
                    inputMode="numeric"
                    required
                    maxLength={4}
                    pattern="[0-9]{4}"
                    placeholder="••••"
                    autoComplete="new-password"
                    value={devPin}
                    onChange={(e) => setDevPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                    className="w-full px-3 py-2 text-sm font-mono-num tracking-[0.3em] border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0E7A2A]/20 focus:border-[#0E7A2A]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Confirmar PIN
                  </label>
                  <input
                    type="password"
                    inputMode="numeric"
                    required
                    maxLength={4}
                    pattern="[0-9]{4}"
                    placeholder="••••"
                    autoComplete="new-password"
                    value={devConfirmPin}
                    onChange={(e) =>
                      setDevConfirmPin(e.target.value.replace(/\D/g, '').slice(0, 4))
                    }
                    className="w-full px-3 py-2 text-sm font-mono-num tracking-[0.3em] border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0E7A2A]/20 focus:border-[#0E7A2A]"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Nombre <span className="text-slate-400 font-normal">(opcional, solo informativo)</span>
                </label>
                <input
                  type="text"
                  placeholder="Opcional"
                  value={devFullName}
                  onChange={(e) => setDevFullName(e.target.value)}
                  className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0E7A2A]/20 focus:border-[#0E7A2A]"
                />
              </div>

              {devError && (
                <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                  {devError}
                </p>
              )}

              <button
                type="submit"
                disabled={devSubmitting}
                className="w-full flex items-center justify-center gap-2 py-2.5 px-4 bg-[#0E7A2A] text-white text-sm font-semibold rounded-lg hover:bg-[#0A5E1F] transition-colors disabled:opacity-60"
              >
                <span>{devSubmitting ? 'Guardando...' : 'Crear acceso y entrar'}</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
