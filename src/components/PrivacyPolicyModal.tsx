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
      <div className="w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-4 sm:px-6 py-4 border-b border-slate-200 dark:border-slate-800 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <AtrilBrandIcon alt="ATRIL" className="h-10 w-10 rounded-xl shadow shrink-0" />
            <div className="min-w-0">
              <h2
                id="privacy-modal-title"
                className="text-base sm:text-lg font-bold text-slate-900 dark:text-slate-100 truncate"
              >
                Política de Privacidad — ATRIL
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Última actualización: noviembre de 2026
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar Política de Privacidad"
            className="flex h-9 w-9 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0 transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="overflow-y-auto p-4 sm:p-6 space-y-5 text-xs sm:text-sm leading-relaxed text-slate-700 dark:text-slate-300">
          <p>
            En <strong>ATRIL</strong> respetamos tu privacidad y aplicamos el principio de mínimo
            privilegio en el acceso a tu cuenta de Google. La aplicación funciona de manera estática
            en tu navegador y no vende, alquila ni comparte tu información con terceros.
          </p>

          <section className="space-y-2">
            <h3 className="text-sm sm:text-base font-bold text-blue-600 dark:text-blue-400">
              1. Uso exclusivo del permiso mínimo de Google Drive (<code>drive.file</code>)
            </h3>
            <div className="rounded-xl border border-blue-200 dark:border-blue-900/70 bg-blue-50/70 dark:bg-slate-950 px-3.5 py-2.5">
              <p className="text-xs font-bold text-slate-800 dark:text-slate-200 mb-1">
                Permiso solicitado:
              </p>
              <code className="text-xs font-mono text-blue-700 dark:text-blue-300 break-all">
                https://www.googleapis.com/auth/drive.file
              </code>
            </div>
            <p>
              ATRIL solicita únicamente el alcance mínimo <strong>drive.file</strong> para acceder de
              forma exclusiva a los archivos y carpetas creados o abiertos por la propia aplicación
              dentro de tu Google Drive. Específicamente, se utiliza para:
            </p>
            <ul className="list-disc pl-5 space-y-1">
              <li>
                Guardar y leer las canciones, letras, acordes y repertorios personales o grupales
                creados por ti en tu propio Google Drive.
              </li>
            </ul>
            <p>
              <strong>ATRIL nunca lee, explora, modifica ni elimina</strong> otros archivos, fotos
              o documentos existentes en tu Google Drive que no hayan sido creados por la
              aplicación.
            </p>
          </section>

          <section className="space-y-2">
            <h3 className="text-sm sm:text-base font-bold text-blue-600 dark:text-blue-400">
              2. Información de cuenta y dispositivo
            </h3>
            <ul className="list-disc pl-5 space-y-1.5">
              <li>
                <strong>Correo y nombre de Google:</strong> se utilizan únicamente para identificar
                tu sesión dentro de ATRIL, vincular tu dispositivo autorizado y mostrar el nombre de
                usuario o integrante en tus repertorios.
              </li>
              <li>
                <strong>Identificador de dispositivo (<code>deviceId</code>):</strong> se genera y
                almacena localmente en tu navegador (<code>localStorage</code> e{' '}
                <code>IndexedDB</code>) para permitir el funcionamiento sin conexión y validar la
                licencia del dispositivo.
              </li>
              <li>
                <strong>Tokens de acceso:</strong> el token de sesión de Google se mantiene
                únicamente en memoria temporal mientras usas la aplicación y nunca se transmite a
                servidores propios ni a terceros publicitarios.
              </li>
            </ul>
          </section>

          <section className="space-y-2">
            <h3 className="text-sm sm:text-base font-bold text-blue-600 dark:text-blue-400">
              3. Sin recopilación ni compartición con terceros
            </h3>
            <p>
              ATRIL no recopila datos con fines publicitarios, de perfilado ni de análisis
              comercial, y no comparte información de tu cuenta ni el contenido de tu Google Drive
              con terceros. El uso que ATRIL hace de la información recibida de las APIs de Google
              cumple con la{' '}
              <em>Política de Datos de Usuario de los Servicios API de Google</em>, incluidos los
              requisitos de Uso Limitado (Limited Use).
            </p>
          </section>

          <section className="space-y-2">
            <h3 className="text-sm sm:text-base font-bold text-blue-600 dark:text-blue-400">
              4. Almacenamiento offline y control del usuario
            </h3>
            <p>
              Tus canciones y repertorios se almacenan en caché local en tu navegador para funcionar
              sin conexión y se sincronizan directamente con los archivos de ATRIL en tu Google
              Drive. Puedes revocar el acceso de ATRIL en cualquier momento desde la configuración
              de seguridad de tu cuenta de Google y eliminar los archivos creados por la aplicación
              directamente en tu Google Drive.
            </p>
          </section>

          <section className="space-y-2">
            <h3 className="text-sm sm:text-base font-bold text-blue-600 dark:text-blue-400">
              5. Contacto y soporte
            </h3>
            <p>
              Si tienes preguntas sobre esta Política de Privacidad o sobre el uso de tus datos en
              ATRIL, puedes escribirnos por WhatsApp al <strong>+591 64117161</strong> o a través
              del correo de soporte del administrador de tu licencia.
            </p>
          </section>

          <div className="pt-4 border-t border-slate-200 dark:border-slate-800 flex items-center gap-2.5 text-xs text-slate-500 dark:text-slate-400">
            <AtrilBrandIcon alt="" className="h-6 w-6 rounded-md shrink-0" />
            <span>
              ATRIL — Cancionero y gestión de repertorios musicales. Acceso público sin
              requerimiento de inicio de sesión.
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
