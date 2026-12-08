import { useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Link2,
  MessageCircle,
  RefreshCw,
  Share2,
  ShieldBan,
  ShieldCheck,
  Smartphone,
  UserCheck,
  UserX,
  Users,
  X,
} from 'lucide-react';
import type { GroupDeviceEntry } from '../types/repertoire';
import { buildGroupInviteUrl } from '../services/googleSheetsPublic';
import { formatGroupDisplayName, isLocalPendingGroupId } from '../utils/activation';

interface ShareGroupModalProps {
  isOpen: boolean;
  groupName: string;
  spreadsheetId: string | null;
  spreadsheetUrl?: string | null;
  isPublicReadOnly: boolean;
  isEnablingShare: boolean;
  isOnline?: boolean;
  isSyncing?: boolean;
  hasLiveToken?: boolean;
  currentDeviceId?: string;
  joinedDevices: GroupDeviceEntry[];
  blockedDevices: GroupDeviceEntry[];
  onRefreshAccessLists: (forceRefresh?: boolean) => Promise<void>;
  onEnablePublicSharing: () => Promise<void>;
  onSyncNow?: () => Promise<void>;
  onAddBlockedDevice?: (deviceId: string, name?: string) => Promise<void> | void;
  onBlockDevice: (device: GroupDeviceEntry) => Promise<void> | void;
  onUnblockDevice: (device: GroupDeviceEntry) => Promise<void>;
  onClose: () => void;
}

function formatShortDate(iso?: string): string {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleDateString('es-BO', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

export function ShareGroupModal({
  isOpen,
  groupName,
  spreadsheetId,
  isPublicReadOnly,
  isEnablingShare,
  isOnline = true,
  isSyncing = false,
  hasLiveToken = false,
  currentDeviceId,
  joinedDevices,
  blockedDevices,
  onRefreshAccessLists,
  onEnablePublicSharing,
  onSyncNow,
  onAddBlockedDevice,
  onBlockDevice,
  onUnblockDevice,
  onClose,
}: ShareGroupModalProps) {
  const [copied, setCopied] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [blockInputId, setBlockInputId] = useState('');
  const [blockInputName, setBlockInputName] = useState('');
  const [isAddingBlock, setIsAddingBlock] = useState(false);
  const [blockingDeviceId, setBlockingDeviceId] = useState<string | null>(null);
  const [unblockingDeviceId, setUnblockingDeviceId] = useState<string | null>(null);
  const [blockError, setBlockError] = useState<string | null>(null);
  const onRefreshAccessListsRef = useRef(onRefreshAccessLists);
  onRefreshAccessListsRef.current = onRefreshAccessLists;
  const inFlightPollRef = useRef(false);

  const isDemoGroup = Boolean(spreadsheetId?.startsWith('demo-group-sheet'));
  const isPendingDrive = Boolean(
    spreadsheetId && isLocalPendingGroupId(spreadsheetId) && !isDemoGroup
  );

  useEffect(() => {
    if (!isOpen) {
      setBlockError(null);
      setBlockingDeviceId(null);
      setUnblockingDeviceId(null);
      return;
    }
    if (!spreadsheetId) return;

    let active = true;
    const runPoll = async (force: boolean, showSpin: boolean) => {
      if (!active || inFlightPollRef.current) return;
      if (!force && typeof navigator !== 'undefined' && navigator.onLine === false) return;
      inFlightPollRef.current = true;
      if (showSpin) setIsRefreshing(true);
      try {
        await onRefreshAccessListsRef.current(force);
      } catch {
        // ignore transient refresh failures
      } finally {
        inFlightPollRef.current = false;
        if (active && showSpin) setIsRefreshing(false);
      }
    };

    void runPoll(Boolean(isOnline), true);

    if (isDemoGroup || isPendingDrive) {
      return () => {
        active = false;
      };
    }

    const handleFocus = () => {
      void runPoll(false, false);
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        void runPoll(false, false);
      }
    };
    const handleOnline = () => {
      void runPoll(true, false);
    };

    window.addEventListener('focus', handleFocus);
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('online', handleOnline);

    const intervalId = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      void runPoll(false, false);
    }, 4_000);

    return () => {
      active = false;
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('online', handleOnline);
      window.clearInterval(intervalId);
    };
  }, [isOpen, isOnline, spreadsheetId, isDemoGroup, isPendingDrive]);

  if (!isOpen || !spreadsheetId) return null;

  const cleanName = formatGroupDisplayName(groupName) || 'GRUPO';
  const inviteUrl = buildGroupInviteUrl(spreadsheetId, cleanName);

  const copyInviteUrl = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore
    }
  };

  const whatsappShareUrl = `https://wa.me/?text=${encodeURIComponent(
    `Únete al grupo "${cleanName}" en Atril:\n${inviteUrl}`
  )}`;

  const handleManualRefresh = async () => {
    setIsRefreshing(true);
    try {
      await onRefreshAccessLists(true);
    } finally {
      setIsRefreshing(false);
    }
  };

  const handleBlockMemberClick = async (device: GroupDeviceEntry) => {
    if (blockingDeviceId) return;
    setBlockError(null);
    setBlockingDeviceId(device.deviceId);
    try {
      await onBlockDevice(device);
    } catch (err) {
      setBlockError(
        err instanceof Error && err.message
          ? err.message
          : 'No se pudo vetar al dispositivo en Google Drive.'
      );
    } finally {
      setBlockingDeviceId(null);
    }
  };

  const handleUnblockMemberClick = async (device: GroupDeviceEntry) => {
    if (unblockingDeviceId) return;
    setBlockError(null);
    setUnblockingDeviceId(device.deviceId);
    try {
      await onUnblockDevice(device);
    } catch (err) {
      setBlockError(
        err instanceof Error && err.message
          ? err.message
          : 'No se pudo quitar el dispositivo de la lista negra.'
      );
    } finally {
      setUnblockingDeviceId(null);
    }
  };

  const handleSubmitBlockDeviceId = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onAddBlockedDevice || isAddingBlock) return;
    const cleanId = blockInputId.trim().toUpperCase();
    if (!cleanId) {
      setBlockError('Ingresa el código de dispositivo (ej. DEV-XXXXXX).');
      return;
    }
    if (currentDeviceId && cleanId === currentDeviceId.trim().toUpperCase()) {
      setBlockError('No puedes vetar tu propio dispositivo administrador.');
      return;
    }
    setBlockError(null);
    setIsAddingBlock(true);
    try {
      await onAddBlockedDevice(cleanId, blockInputName.trim() || undefined);
      setBlockInputId('');
      setBlockInputName('');
    } catch (err) {
      setBlockError(
        err instanceof Error && err.message
          ? err.message
          : 'No se pudo guardar el bloqueo en Drive.'
      );
    } finally {
      setIsAddingBlock(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="share-group-title"
    >
      <div className="w-full max-w-lg max-h-[90vh] overflow-x-hidden overflow-y-auto rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 sm:p-6 shadow-2xl space-y-5">
        {/* Header */}
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <Share2 className="h-5 w-5 text-blue-600 dark:text-blue-400 shrink-0" />
            <h2
              id="share-group-title"
              className="text-base font-bold text-slate-900 dark:text-slate-100 truncate"
            >
              Compartir ({cleanName})
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar ventana de compartir"
            className="flex h-9 w-9 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 1. Simple Link Sharing */}
        <div className="min-w-0 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3.5 sm:p-4 space-y-3">
          {isPendingDrive ? (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-1.5 text-xs font-bold text-amber-700 dark:text-amber-300">
                  <Link2 className="h-4 w-4 shrink-0" />
                  <span>
                    {!isOnline
                      ? 'Guardado sin conexión (pendiente de internet)'
                      : isSyncing || hasLiveToken
                        ? 'Creando archivo y enlace en Google Drive...'
                        : 'Enlace pendiente de sesión con Google Drive'}
                  </span>
                </div>
                {isOnline && !hasLiveToken && onSyncNow && (
                  <button
                    type="button"
                    disabled={isSyncing}
                    onClick={() => void onSyncNow()}
                    className="rounded-xl bg-blue-600 hover:bg-blue-500 px-3 py-1.5 text-xs font-bold text-white transition-colors shadow disabled:opacity-60"
                  >
                    {isSyncing ? 'Sincronizando...' : 'Conectar con Drive'}
                  </button>
                )}
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-400">
                {!isOnline
                  ? 'Este grupo y sus cambios están guardados en este dispositivo. Cuando vuelva la conexión a internet, se subirá automáticamente a Google Drive en segundo plano.'
                  : hasLiveToken || isSyncing
                    ? 'Estamos creando y enlazando automáticamente el archivo del grupo en tu Google Drive en segundo plano.'
                    : 'Este grupo está guardado localmente. Conecta tu sesión de Google Drive una vez para generar el enlace compartido.'}
              </p>
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="text-xs font-bold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                  {isPublicReadOnly ? (
                    <>
                      <ShieldCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                      <span>Enlace listo para compartir</span>
                    </>
                  ) : (
                    <>
                      <Link2 className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                      <span>Paso 1: Activa el enlace del grupo</span>
                    </>
                  )}
                </span>

                {!isPublicReadOnly && (
                  <button
                    type="button"
                    disabled={isEnablingShare}
                    onClick={() => void onEnablePublicSharing()}
                    className="rounded-xl bg-blue-600 hover:bg-blue-500 px-3.5 py-1.5 text-xs font-bold text-white transition-colors shadow disabled:opacity-60"
                  >
                    {isEnablingShare ? 'Activando...' : 'Activar enlace'}
                  </button>
                )}
              </div>

              <p className="text-xs text-slate-600 dark:text-slate-400">
                Envía este enlace a tus músicos: podrán entrar directo en modo solo lectura la primera vez sin configuraciones complicadas.
              </p>

              <div className="flex items-center gap-2 min-w-0 w-full">
                <input
                  type="text"
                  readOnly
                  value={inviteUrl}
                  aria-label="Enlace de invitación al grupo"
                  className="flex-1 min-w-0 w-full min-h-[38px] rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs chord-font text-slate-800 dark:text-slate-200 truncate"
                />
                <button
                  type="button"
                  onClick={() => void copyInviteUrl(inviteUrl)}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 px-3 sm:px-3.5 py-1.5 text-xs font-bold hover:opacity-90 whitespace-nowrap shrink-0"
                >
                  {copied ? (
                    <>
                      <Check className="h-3.5 w-3.5" />
                      Copiado
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      Copiar
                    </>
                  )}
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <a
                  href={whatsappShareUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 px-4 py-1.5 text-xs font-bold text-white transition-colors shadow"
                >
                  <MessageCircle className="h-4 w-4" />
                  Enviar enlace por WhatsApp
                </a>
              </div>
            </>
          )}
        </div>

        {/* 2. Members who joined (1-click Veto to Lista Negra) */}
        <div
          data-testid="share-joined-members-section"
          className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-4 space-y-3"
        >
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400 flex items-center gap-1.5">
              <Users className="h-4 w-4" />
              <span>Integrantes que ingresaron ({joinedDevices.length})</span>
            </h3>
            <button
              type="button"
              onClick={() => void handleManualRefresh()}
              aria-label="Actualizar lista de integrantes"
              title="Actualizar lista"
              className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
            </button>
          </div>

          {joinedDevices.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              No hay dispositivos externos registrados automáticamente en Drive todavía (el enlace público es de solo lectura sin servidor de escritura). Si necesitas vetar un equipo, ingresa su código <span className="font-mono">DEV-...</span> abajo.
            </p>
          ) : (
            <div className="space-y-2 max-h-48 overflow-y-auto pr-0.5">
              {joinedDevices.map((dev) => {
                const isThisBlocking = blockingDeviceId === dev.deviceId;
                return (
                  <div
                    key={dev.deviceId}
                    className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 py-2.5"
                  >
                    <div className="min-w-0">
                      <span className="text-xs sm:text-sm font-bold text-slate-900 dark:text-slate-100 block truncate">
                        {dev.name || 'Integrante'}
                      </span>
                      <span className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1.5 truncate">
                        <Smartphone className="h-3 w-3 shrink-0" />
                        <span className="font-mono">{dev.deviceId}</span>
                        {dev.lastSeenAt && (
                          <span>• {formatShortDate(dev.lastSeenAt)}</span>
                        )}
                      </span>
                    </div>
                    <button
                      type="button"
                      disabled={Boolean(blockingDeviceId)}
                      onClick={() => void handleBlockMemberClick(dev)}
                      aria-label={`Vetar a ${dev.name || dev.deviceId}`}
                      className="inline-flex items-center gap-1 rounded-xl bg-rose-50 dark:bg-rose-950/60 hover:bg-rose-100 dark:hover:bg-rose-900/60 border border-rose-200 dark:border-rose-800/60 px-3 py-1.5 text-xs font-bold text-rose-700 dark:text-rose-300 transition-colors shrink-0 disabled:opacity-50"
                    >
                      <UserX className="h-3.5 w-3.5" />
                      <span>{isThisBlocking ? 'Vetando...' : 'Vetar'}</span>
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* 3. Autonomous Device Blacklist stored in Grupo: [Nombre].json */}
        <div
          data-testid="share-blacklist-section"
          className="rounded-xl border border-rose-200/80 dark:border-rose-900/50 bg-rose-50/40 dark:bg-rose-950/20 p-4 space-y-3"
        >
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-bold uppercase tracking-wider text-rose-700 dark:text-rose-400 flex items-center gap-1.5">
              <ShieldBan className="h-4 w-4" />
              <span>Lista Negra — Dispositivos bloqueados ({blockedDevices.length})</span>
            </h3>
          </div>

          {onAddBlockedDevice && (
            <form onSubmit={(e) => void handleSubmitBlockDeviceId(e)} className="space-y-2">
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  value={blockInputId}
                  onChange={(e) => {
                    setBlockInputId(e.target.value.toUpperCase());
                    if (blockError) setBlockError(null);
                  }}
                  placeholder="Código de dispositivo (ej. DEV-A1B2C3)"
                  aria-label="Código de dispositivo a vetar"
                  spellCheck={false}
                  autoComplete="off"
                  className="flex-1 min-w-0 min-h-[38px] rounded-xl border border-rose-200 dark:border-rose-900/60 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-mono text-slate-900 dark:text-slate-100 placeholder-slate-400 focus:border-rose-500 focus:outline-none focus:ring-2 focus:ring-rose-500/20"
                />
                <input
                  type="text"
                  value={blockInputName}
                  onChange={(e) => setBlockInputName(e.target.value)}
                  placeholder="Nombre (opcional)"
                  aria-label="Nombre opcional del integrante vetado"
                  autoComplete="off"
                  className="sm:w-36 min-w-0 min-h-[38px] rounded-xl border border-rose-200 dark:border-rose-900/60 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs text-slate-900 dark:text-slate-100 placeholder-slate-400 focus:border-rose-500 focus:outline-none focus:ring-2 focus:ring-rose-500/20"
                />
                <button
                  type="submit"
                  disabled={isAddingBlock || !blockInputId.trim()}
                  className="inline-flex min-h-[38px] items-center justify-center gap-1 rounded-xl bg-rose-600 hover:bg-rose-500 px-3.5 py-1.5 text-xs font-bold text-white transition-colors shadow disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  <UserX className="h-3.5 w-3.5" />
                  <span>{isAddingBlock ? 'Vetando...' : 'Vetar ID'}</span>
                </button>
              </div>
              {blockError && (
                <p className="text-[11px] font-semibold text-rose-600 dark:text-rose-400">
                  {blockError}
                </p>
              )}
            </form>
          )}

          {blockedDevices.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              No hay dispositivos bloqueados. Pega el código <span className="font-mono">DEV-...</span> de un integrante para vetar su acceso en el archivo del grupo.
            </p>
          ) : (
            <div className="space-y-2 max-h-40 overflow-y-auto pr-0.5">
              {blockedDevices.map((dev) => {
                const isThisUnblocking = unblockingDeviceId === dev.deviceId;
                return (
                  <div
                    key={dev.deviceId}
                    className="flex items-center justify-between gap-2 rounded-xl border border-rose-200 dark:border-rose-900/60 bg-white dark:bg-slate-900 px-3 py-2"
                  >
                    <div className="min-w-0">
                      <span className="text-xs font-bold text-slate-900 dark:text-slate-100 block truncate">
                        {dev.name || 'Dispositivo vetado'}
                      </span>
                      <span className="text-[11px] font-mono text-rose-600 dark:text-rose-400 block truncate">
                        {dev.deviceId}
                      </span>
                    </div>
                    <button
                      type="button"
                      disabled={Boolean(unblockingDeviceId)}
                      onClick={() => void handleUnblockMemberClick(dev)}
                      aria-label={`Desbloquear a ${dev.name || dev.deviceId}`}
                      className="inline-flex items-center gap-1 rounded-xl bg-emerald-50 dark:bg-emerald-950/60 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 border border-emerald-200 dark:border-emerald-800/60 px-3 py-1.5 text-xs font-bold text-emerald-700 dark:text-emerald-300 transition-colors shrink-0 disabled:opacity-50"
                    >
                      <UserCheck className="h-3.5 w-3.5" />
                      <span>{isThisUnblocking ? 'Quitando...' : 'Desbloquear'}</span>
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
