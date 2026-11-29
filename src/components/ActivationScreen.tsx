import { useState } from 'react';
import {
  Check,
  Copy,
  KeyRound,
  LogOut,
  Mail,
  MessageCircle,
  Moon,
  Music2,
  Sun,
} from 'lucide-react';
import {
  DEVICE_ALREADY_BOUND_ERROR,
  normalizeActivationCode,
  verifyActivationKeyForAccountAndDevice,
} from '../utils/activation';
import {
  DeviceConflictError,
  syncOrVerifyDriveLicenseConfig,
} from '../services/googleWorkspace';
import { buildWhatsAppActivationUrl } from '../utils/correlativeOrder';
import { PWAInstallButton } from './PWAInstallButton';

interface ActivationScreenProps {
  deviceId: string;
  userEmail: string;
  generatedCode: string;
  accessToken: string | null;
  isDark: boolean;
  onToggleTheme: () => void;
  onActivated: (payload: {
    deviceCode: string;
    activationKey: string;
    driveSynced: boolean;
  }) => void;
  onDeviceConflict: (message: string) => void;
  onSwitchAccount?: () => void;
}

export function ActivationScreen({
  deviceId,
  userEmail,
  generatedCode,
  accessToken,
  isDark,
  onToggleTheme,
  onActivated,
  onDeviceConflict,
  onSwitchAccount,
}: ActivationScreenProps) {
  const [inputCode, setInputCode] = useState('');
  const [copied, setCopied] = useState(false);
  const [isVerifying, setIsVerifying] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(generatedCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setErrorMsg('No se pudo copiar automáticamente; copia el código manualmente.');
    }
  };

  const whatsappHref = buildWhatsAppActivationUrl(generatedCode, userEmail);

  const handleVerify = async () => {
    setErrorMsg(null);
    const cleanedKey = normalizeActivationCode(inputCode);

    setIsVerifying(true);
    try {
      const check = await verifyActivationKeyForAccountAndDevice({
        activationKey: cleanedKey,
        email: userEmail,
        deviceId,
      });

      if (!check.valid) {
        setErrorMsg(
          check.reason ??
            'La clave de activación no es válida para esta cuenta y dispositivo.'
        );
        return;
      }

      let driveSynced = false;
      const isOnlineNow = typeof navigator === 'undefined' || navigator.onLine !== false;
      if (accessToken && isOnlineNow) {
        try {
          await syncOrVerifyDriveLicenseConfig(accessToken, {
            deviceId,
            email: userEmail,
            deviceCode: check.deviceCode,
            writeIfMissing: true,
          });
          driveSynced = true;
        } catch (err) {
          if (err instanceof DeviceConflictError) {
            setErrorMsg(DEVICE_ALREADY_BOUND_ERROR);
            onDeviceConflict(DEVICE_ALREADY_BOUND_ERROR);
            return;
          }
          // Offline / transient Drive hiccup: local offline activation still succeeds and syncs next connection
          driveSynced = false;
        }
      }

      onActivated({
        deviceCode: check.deviceCode,
        activationKey: check.normalizedKey,
        driveSynced,
      });
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'No se pudo validar la clave de activación.'
      );
    } finally {
      setIsVerifying(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-100 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex items-center justify-center p-4 sm:p-6 transition-colors">
      <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 sm:p-8 shadow-xl">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-blue-600 text-white shadow-lg">
              <Music2 className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
                ATRIL
              </h1>
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                Activación del dispositivo
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <PWAInstallButton compact />
            <button
              type="button"
              onClick={onToggleTheme}
              aria-label={isDark ? 'Cambiar a tema claro' : 'Cambiar a tema oscuro'}
              className="flex h-9 w-9 items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors shrink-0"
            >
              {isDark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
          </div>
        </div>

        <div className="mt-5 flex items-center justify-between gap-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 px-3.5 py-2.5">
          <div className="flex items-center gap-2 min-w-0">
            <Mail className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
            <span
              data-testid="activation-bound-email"
              className="text-xs font-semibold text-slate-700 dark:text-slate-300 truncate"
            >
              {userEmail}
            </span>
          </div>
          {onSwitchAccount && (
            <button
              type="button"
              onClick={onSwitchAccount}
              className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 shrink-0"
            >
              <LogOut className="h-3 w-3" />
              <span>Cambiar</span>
            </button>
          )}
        </div>

        <div className="mt-4 space-y-5">
          <div className="rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-4">
            <p className="text-xs font-bold uppercase tracking-wider text-blue-600 dark:text-blue-400">
              Tu código de dispositivo
            </p>
            <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
              <code
                data-testid="device-request-code"
                className="chord-font text-base sm:text-lg font-bold tracking-wider text-slate-900 dark:text-slate-100 select-all"
              >
                {generatedCode}
              </code>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleCopy}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors whitespace-nowrap shrink-0"
                >
                  {copied ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                      Copiado
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      Copiar
                    </>
                  )}
                </button>
                <a
                  href={whatsappHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 px-3 py-1.5 text-xs font-bold text-white transition-colors whitespace-nowrap shrink-0 shadow"
                >
                  <MessageCircle className="h-3.5 w-3.5" />
                  Enviar
                </a>
              </div>
            </div>
            <p className="mt-3 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
              Envía este código al administrador para recibir tu clave de activación offline
              vinculada exclusivamente a tu cuenta y este dispositivo.
            </p>
          </div>

          <div>
            <label
              htmlFor="activation-code-input"
              className="block text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-400"
            >
              Clave de activación
            </label>
            <div className="mt-1.5 flex flex-col sm:flex-row gap-2.5">
              <div className="relative flex-1">
                <KeyRound className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                <input
                  id="activation-code-input"
                  type="text"
                  value={inputCode}
                  onChange={(e) => setInputCode(e.target.value)}
                  placeholder="ACT-XXXXX-XXXXX"
                  className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 pl-9 pr-3 py-2 text-sm chord-font uppercase tracking-wide text-slate-900 dark:text-slate-100 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
                />
              </div>
              <button
                type="button"
                disabled={isVerifying}
                onClick={handleVerify}
                className="min-h-[42px] rounded-xl bg-blue-600 hover:bg-blue-500 px-5 py-2 text-sm font-bold text-white transition-colors whitespace-nowrap shrink-0 disabled:opacity-60 shadow"
              >
                {isVerifying ? 'Verificando...' : 'Activar'}
              </button>
            </div>
          </div>

          {errorMsg && (
            <div
              role="alert"
              className="rounded-xl border border-rose-200 dark:border-rose-800/60 bg-rose-50 dark:bg-rose-950/50 px-4 py-3 text-xs font-medium text-rose-700 dark:text-rose-200"
            >
              {errorMsg}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
