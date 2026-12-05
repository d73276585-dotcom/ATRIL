import { X } from 'lucide-react';
import { AtrilBrandIcon } from './AtrilBrandIcon';

interface PrivacyPolicyModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export function PrivacyPolicyModal({ isOpen, onClose }: PrivacyPolicyModalProps) {
  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-xs p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="privacy-modal-title"
    >
      <div className="w-full max-w-lg max-h-[90vh] flex flex-col overflow-hidden rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-4 sm:px-6 py-4 border-b border-slate-200 dark:border-slate-800 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <AtrilBrandIcon alt="ATRIL" className="h-9 w-9 rounded-xl shadow shrink-0" />
            <div className="min-w-0">
              <h2
                id="privacy-modal-title"
                className="text-base font-bold text-slate-900 dark:text-slate-100 truncate"
              >
                Política de Privacidad
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                ATRIL · Resumen esencial
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar Política de Privacidad"
            className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0 transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Concise Essential Body */}
        <div className="overflow-y-auto p-4 sm:p-6 space-y-4 text-xs sm:text-sm leading-relaxed text-slate-700 dark:text-slate-300">
          <section className="space-y-1.5">
            <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
              1. Qué accede y guarda ATRIL
            </h3>
            <p>
              Si conectas tu cuenta, ATRIL usa únicamente el permiso mínimo{' '}
              <code className="font-mono text-xs text-blue-700 dark:text-blue-300">
                drive.file
              </code>{' '}
              para crear, leer y actualizar sus propios archivos{' '}
              <code className="font-mono text-xs">.json</code> de canciones y repertorios en tu
              Google Drive, sin acceder al resto de tus archivos. También guarda tu correo o nombre
              de Google, código de licencia y un identificador local de dispositivo para habilitar el
              uso sin conexión.
            </p>
          </section>

          <section className="space-y-1.5">
            <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
              2. Uso y protección de datos
            </h3>
            <p>
              La aplicación funciona directamente desde tu navegador y cumple con el{' '}
              <strong>Uso Limitado de las APIs de Google</strong>: no vende, alquila ni comparte tu
              información con terceros ni con fines publicitarios. Tus canciones se almacenan en
              caché local únicamente para trabajar sin internet.
            </p>
          </section>

          <section className="space-y-1.5">
            <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
              3. Tu control en todo momento
            </h3>
            <p>
              Puedes revocar el acceso de ATRIL desde la configuración de seguridad de tu cuenta de
              Google y eliminar directamente tus archivos{' '}
              <code className="font-mono text-xs">.json</code> en Google Drive cuando lo desees.
            </p>
          </section>

          <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex items-center gap-2.5 text-xs text-slate-500 dark:text-slate-400">
            <AtrilBrandIcon alt="" className="h-5 w-5 rounded-md shrink-0" />
            <span>ATRIL · Soporte por WhatsApp: +591 64117161</span>
          </div>
        </div>
      </div>
    </div>
  );
}
