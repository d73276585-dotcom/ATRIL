import { useState } from 'react';
import { Download, Share, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  compact?: boolean;
}

export function PWAInstallButton({ compact = false }: PWAInstallButtonProps) {
  const { isInstallable, isInstalled, isIOS, isMobileOrTablet, install } =
    usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  // Show only on mobile/tablet devices and hide permanently once installed
  if (isInstalled || !isMobileOrTablet) {
    return null;
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        aria-label="Instalar App Atril"
        title="Instalar Atril en este dispositivo"
        className={
          compact
            ? 'bg-blue-600 hover:bg-blue-500 border border-blue-500/60 text-white h-8 sm:h-9 px-2 sm:px-3 rounded-xl text-[11px] sm:text-xs font-bold transition shadow-sm flex items-center justify-center gap-1 sm:gap-1.5 shrink-0 cursor-pointer whitespace-nowrap'
            : 'inline-flex items-center justify-center gap-1.5 rounded-xl bg-blue-600 hover:bg-blue-500 border border-blue-500/60 px-3 py-2 text-xs font-bold text-white shadow transition-colors shrink-0 cursor-pointer whitespace-nowrap'
        }
      >
        <Download className="h-3.5 w-3.5 shrink-0" />
        <span>Instalar App</span>
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          aria-label="Instalar App Atril en iPhone o iPad"
          title="Instalar Atril en iOS"
          className={
            compact
              ? 'bg-blue-50 dark:bg-blue-600/20 hover:bg-blue-100 dark:hover:bg-blue-600/35 border border-blue-200 dark:border-blue-500/40 text-blue-700 dark:text-blue-300 h-8 sm:h-9 px-2 sm:px-3 rounded-xl text-[11px] sm:text-xs font-bold transition shadow-sm flex items-center justify-center gap-1 sm:gap-1.5 shrink-0 cursor-pointer whitespace-nowrap'
              : 'inline-flex items-center justify-center gap-1.5 rounded-xl border border-blue-200 dark:border-blue-500/40 bg-blue-50 dark:bg-blue-600/20 px-3 py-2 text-xs font-bold text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-600/35 transition-colors shrink-0 cursor-pointer whitespace-nowrap'
          }
        >
          <Download className="h-3.5 w-3.5 shrink-0" />
          <span>Instalar App</span>
        </button>

        {showIOSGuide && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="ios-install-title"
          >
            <div className="w-full max-w-sm rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 shadow-2xl text-left">
              <div className="flex items-center justify-between gap-2">
                <h3
                  id="ios-install-title"
                  className="text-base font-bold text-slate-900 dark:text-slate-100"
                >
                  Instalar Atril en iOS
                </h3>
                <button
                  type="button"
                  onClick={() => setShowIOSGuide(false)}
                  aria-label="Cerrar instrucciones"
                  className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <ol className="mt-3 space-y-2 text-xs sm:text-sm text-slate-600 dark:text-slate-300 list-decimal list-inside">
                <li>
                  Toca el botón{' '}
                  <span className="inline-flex items-center gap-1 font-bold text-slate-900 dark:text-white">
                    <Share className="h-3.5 w-3.5 inline" /> Compartir
                  </span>{' '}
                  en la barra de Safari.
                </li>
                <li>
                  Desplázate y elige <strong>Agregar a pantalla de inicio</strong>.
                </li>
                <li>
                  Toca <strong>Agregar</strong> para abrir Atril sin barra de navegador.
                </li>
              </ol>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="mt-5 w-full rounded-xl bg-blue-600 hover:bg-blue-500 py-2.5 text-xs sm:text-sm font-bold text-white transition-colors"
              >
                Entendido
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
}
