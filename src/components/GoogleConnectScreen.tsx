import { useEffect } from 'react';
import { Moon, ShieldCheck, Sun } from 'lucide-react';
import { AtrilBrandIcon } from './AtrilBrandIcon';
import { preloadGoogleGis } from '../services/firebaseAuth';

interface GoogleConnectScreenProps {
  isConnecting: boolean;
  errorMsg: string | null;
  lockedEmail?: string | null;
  isGuestGroupJoin?: boolean;
  pendingGroupName?: string | null;
  isDark: boolean;
  onToggleTheme: () => void;
  onSignIn: () => void;
  onOpenPrivacy?: () => void;
}

export function GoogleConnectScreen({
  isConnecting,
  errorMsg,
  lockedEmail,
  isGuestGroupJoin = false,
  pendingGroupName,
  isDark,
  onToggleTheme,
  onSignIn,
  onOpenPrivacy,
}: GoogleConnectScreenProps) {
  useEffect(() => {
    preloadGoogleGis();
  }, []);

  const cleanPendingGroup = (pendingGroupName || '').trim();
  const titleText = isGuestGroupJoin && cleanPendingGroup ? `Unirse a ${cleanPendingGroup}` : 'ATRIL';
  const descriptionText = isGuestGroupJoin
    ? lockedEmail
      ? `Inicia sesión rápido con Google (${lockedEmail}) para verificar tu acceso, registrar tu asistencia en el grupo y abrir el repertorio.`
      : 'Inicia sesión rápido con Google para registrar tu asistencia con tu nombre real y abrir el repertorio del grupo.'
    : lockedEmail
      ? `Este dispositivo está vinculado exclusivamente a la cuenta ${lockedEmail}. No se permite cambiar de cuenta de Google en este equipo.`
      : 'Inicia sesión con tu cuenta de Google para generar tu código de dispositivo (ATR-...), activar este equipo y sincronizar tus repertorios en tu Google Drive.';

  return (
    <div className="min-h-[100dvh] bg-slate-100 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex items-center justify-center p-4 sm:p-6 pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))] pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] transition-colors">
      <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 sm:p-8 shadow-xl text-center relative">
        <button
          type="button"
          onClick={onToggleTheme}
          aria-label={isDark ? 'Cambiar a tema claro' : 'Cambiar a tema oscuro'}
          className="absolute right-4 top-4 flex h-9 w-9 items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors"
        >
          {isDark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
        </button>

        <AtrilBrandIcon alt="ATRIL" className="mx-auto h-14 w-14 rounded-2xl shadow-lg" />

        <h1 className="mt-4 text-xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
          {titleText}
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-400">
          {descriptionText}
        </p>

        <div className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-blue-50 dark:bg-blue-950/60 border border-blue-200 dark:border-blue-800/60 px-3 py-1.5 text-[11px] font-bold text-blue-700 dark:text-blue-300">
          <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
          <span>
            {isGuestGroupJoin
              ? 'Acceso de Integrante · Solo Lectura'
              : '1 Activación por Equipo · 1 Cuenta Fija'}
          </span>
        </div>

        {errorMsg && (
          <div
            role="alert"
            className="mt-4 rounded-xl border border-rose-200 dark:border-rose-800/60 bg-rose-50 dark:bg-rose-950/50 px-4 py-3 text-xs font-medium text-rose-700 dark:text-rose-200 text-left"
          >
            {errorMsg}
          </div>
        )}

        <div className="mt-7 flex flex-col items-center gap-3">
          <button
            type="button"
            data-testid="google-continue-btn"
            disabled={isConnecting}
            onClick={onSignIn}
            className="gsi-material-button"
          >
            <div className="gsi-material-button-state" />
            <div className="gsi-material-button-content-wrapper">
              <div className="gsi-material-button-icon">
                <svg
                  version="1.1"
                  xmlns="http://www.w3.org/2000/svg"
                  viewBox="0 0 48 48"
                  style={{ display: 'block' }}
                >
                  <path
                    fill="#EA4335"
                    d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                  />
                  <path
                    fill="#4285F4"
                    d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                  />
                  <path
                    fill="#34A853"
                    d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
                  />
                  <path fill="none" d="M0 0h48v48H0z" />
                </svg>
              </div>
              <span className="gsi-material-button-contents">
                {isConnecting
                  ? 'Conectando...'
                  : isGuestGroupJoin
                    ? 'Continuar con Google'
                    : 'Sign in with Google'}
              </span>
            </div>
          </button>
        </div>

        <div className="mt-6 pt-4 border-t border-slate-100 dark:border-slate-800/80 flex items-center justify-center gap-2">
          <AtrilBrandIcon alt="" className="h-4 w-4 rounded" />
          <button
            type="button"
            onClick={onOpenPrivacy}
            className="text-xs font-medium text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 underline underline-offset-4 transition-colors cursor-pointer"
          >
            Política de Privacidad
          </button>
        </div>
      </div>
    </div>
  );
}
