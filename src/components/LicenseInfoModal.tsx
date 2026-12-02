import { CheckCircle2, MessageCircle, Music2, ShieldCheck, X } from 'lucide-react';
import {
  buildWhatsAppSupportUrl,
  formatSupportPhoneDisplay,
  getCachedSupportPhone,
} from '../utils/supportConfig';

interface LicenseInfoModalProps {
  isOpen: boolean;
  isActivated: boolean;
  activationCode?: string;
  supportPhone?: string;
  onClose: () => void;
}

export function LicenseInfoModal({
  isOpen,
  isActivated,
  activationCode,
  supportPhone,
  onClose,
}: LicenseInfoModalProps) {
  if (!isOpen) return null;

  const cachedSupport = getCachedSupportPhone();
  const whatsappDisplay = supportPhone
    ? formatSupportPhoneDisplay(supportPhone)
    : cachedSupport.display;
  const whatsappLink = buildWhatsAppSupportUrl(
    'Hola, necesito información sobre ATRIL.',
    supportPhone ?? cachedSupport.digits
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="license-info-title"
    >
      <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 shadow-2xl space-y-5 relative">
        <button
          type="button"
          onClick={onClose}
          aria-label="Cerrar información del producto"
          className="absolute right-4 top-4 flex h-9 w-9 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
        >
          <X className="h-4 w-4" />
        </button>

        <div className="flex flex-col items-center text-center pt-1">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-blue-600 text-white shadow-lg">
            <Music2 className="h-6 w-6" />
          </div>
          <h2
            id="license-info-title"
            className="mt-3 text-lg font-bold text-slate-900 dark:text-slate-100"
          >
            ATRIL
          </h2>

          {isActivated ? (
            <div className="mt-2 inline-flex items-center gap-1.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-700/60 px-3 py-1 text-xs font-bold text-emerald-700 dark:text-emerald-300">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span>Producto Activado</span>
            </div>
          ) : (
            <div className="mt-2 inline-flex items-center gap-1.5 rounded-xl bg-amber-50 dark:bg-amber-950/60 border border-amber-200 dark:border-amber-700/60 px-3 py-1 text-xs font-bold text-amber-700 dark:text-amber-300">
              <ShieldCheck className="h-4 w-4 shrink-0" />
              <span>Licencia en Vista Previa</span>
            </div>
          )}

          {activationCode && (
            <p className="mt-2 text-[11px] font-mono text-slate-500 dark:text-slate-400">
              Código: {activationCode}
            </p>
          )}
        </div>

        <div className="rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-4 text-center space-y-2">
          <p className="text-sm font-bold text-slate-900 dark:text-slate-100">
            ¡Gracias por tu compra!
          </p>
          <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-400">
            Tu licencia está vinculada a este dispositivo para usar tus repertorios, letras y acordes con total seguridad.
          </p>
        </div>

        <div className="rounded-xl bg-emerald-50/60 dark:bg-emerald-950/25 border border-emerald-200 dark:border-emerald-800/50 p-4 text-center space-y-3">
          <p className="text-xs font-medium text-slate-700 dark:text-slate-300">
            Para mayor información, soporte o nuevas licencias, contáctanos por WhatsApp:
          </p>
          <p className="text-base font-bold tracking-wide text-emerald-700 dark:text-emerald-400">
            {whatsappDisplay}
          </p>
          <a
            href={whatsappLink}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex w-full min-h-[40px] items-center justify-center gap-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 px-4 py-2 text-xs font-bold text-white shadow transition-colors"
          >
            <MessageCircle className="h-4 w-4" />
            <span>Escribir al WhatsApp {whatsappDisplay}</span>
          </a>
        </div>
      </div>
    </div>
  );
}
