import { ArrowLeft, Clock3, Moon, RefreshCw, Sun, UserCheck } from 'lucide-react';
import { AtrilBrandIcon } from './AtrilBrandIcon';

interface PendingGroupApprovalScreenProps {
  groupName: string;
  userName?: string | null;
  userEmail?: string | null;
  isChecking: boolean;
  isAutoSyncing?: boolean;
  errorMsg?: string | null;
  isDark: boolean;
  onToggleTheme: () => void;
  onCheckStatus: () => void;
  onBack: () => void;
}

export function PendingGroupApprovalScreen({
  groupName,
  userName,
  userEmail,
  isChecking,
  isAutoSyncing = false,
  errorMsg,
  isDark,
  onToggleTheme,
  onCheckStatus,
  onBack,
}: PendingGroupApprovalScreenProps) {
  const cleanGroup = (groupName || '').trim() || 'GRUPO COMPARTIDO';
  const cleanUser = (userName || '').trim();
  const cleanEmail = (userEmail || '').trim().toLowerCase();
  const showError = !isAutoSyncing && Boolean(errorMsg);
  const hasWriteError = Boolean(
    showError && errorMsg && !/^Aún pendiente:/i.test(errorMsg.trim())
  );

  return (
    <div
      data-testid="pending-approval-screen"
      className="min-h-[100dvh] bg-slate-100 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex items-center justify-center p-4 sm:p-6 pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))] pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] transition-colors"
    >
      <main className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 sm:p-8 shadow-xl text-center relative">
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
          {cleanGroup}
        </h1>

        <div
          className={`mt-3 inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-bold ${
            isAutoSyncing
              ? 'bg-blue-50 dark:bg-blue-950/60 border-blue-200 dark:border-blue-800/60 text-blue-700 dark:text-blue-300'
              : hasWriteError
                ? 'bg-rose-50 dark:bg-rose-950/60 border-rose-200 dark:border-rose-800/60 text-rose-700 dark:text-rose-300'
                : 'bg-amber-50 dark:bg-amber-950/60 border-amber-200 dark:border-amber-800/60 text-amber-800 dark:text-amber-300'
          }`}
        >
          {isAutoSyncing ? (
            <RefreshCw className="h-3.5 w-3.5 shrink-0 animate-spin" />
          ) : (
            <Clock3 className="h-3.5 w-3.5 shrink-0" />
          )}
          <span>
            {isAutoSyncing
              ? 'Sincronizando grupo...'
              : hasWriteError
                ? 'No se pudo enviar la solicitud'
                : 'Solicitud enviada al director'}
          </span>
        </div>

        {(cleanUser || cleanEmail) && (
          <div className="mt-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 px-4 py-3 text-left flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-100 dark:bg-indigo-950 text-indigo-600 dark:text-indigo-400 shrink-0">
              <UserCheck className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              {cleanUser && (
                <p className="text-xs font-bold text-slate-900 dark:text-slate-100 truncate">
                  {cleanUser}
                </p>
              )}
              {cleanEmail && (
                <p className="text-xs text-slate-600 dark:text-slate-400 truncate">
                  {cleanEmail}
                </p>
              )}
            </div>
          </div>
        )}

        <p className="mt-4 text-sm leading-relaxed text-slate-600 dark:text-slate-400">
          {isAutoSyncing ? (
            'Estamos preparando tu conexión con el grupo en Google Drive...'
          ) : (
            <>
              El director del grupo debe pulsar{' '}
              <strong className="text-slate-900 dark:text-slate-100">Aceptar</strong> en{' '}
              <strong className="text-slate-900 dark:text-slate-100">Compartir</strong> para
              habilitar tu acceso al repertorio.
            </>
          )}
        </p>

        {showError && errorMsg && (
          <div
            role="alert"
            className="mt-4 rounded-xl border border-rose-200 dark:border-rose-800/60 bg-rose-50 dark:bg-rose-950/50 px-4 py-3 text-xs font-medium text-rose-700 dark:text-rose-200 text-left"
          >
            {errorMsg}
          </div>
        )}

        <div className="mt-6 flex flex-col gap-2.5">
          {!isAutoSyncing && (
            <button
              type="button"
              data-testid="pending-check-status-btn"
              disabled={isChecking}
              onClick={onCheckStatus}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-blue-600 hover:bg-blue-500 active:bg-blue-700 px-5 py-3 text-sm font-bold text-white shadow-sm transition-colors disabled:opacity-60 cursor-pointer"
            >
              <RefreshCw className={`h-4 w-4 ${isChecking ? 'animate-spin' : ''}`} />
              <span>{isChecking ? 'Verificando...' : 'Verificar acceso'}</span>
            </button>
          )}

          <button
            type="button"
            data-testid="pending-back-btn"
            onClick={onBack}
            className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 px-5 py-2.5 text-xs font-bold text-slate-700 dark:text-slate-200 transition-colors cursor-pointer"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Volver</span>
          </button>
        </div>
      </main>
    </div>
  );
}
