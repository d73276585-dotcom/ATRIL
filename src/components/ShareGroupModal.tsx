import { useEffect, useRef, useState } from 'react';
import {
  Check,
  Clock3,
  Copy,
  Link2,
  MessageCircle,
  RefreshCw,
  Share2,
  ShieldBan,
  ShieldCheck,
  Smartphone,
  UserCheck,
  UserPlus,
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
  pendingDevices?: GroupDeviceEntry[];
  approvedDevices?: GroupDeviceEntry[];
  joinedDevices?: GroupDeviceEntry[];
  blockedDevices: GroupDeviceEntry[];
  onRefreshAccessLists: (forceRefresh?: boolean, manualTrigger?: boolean) => Promise<void>;
  onEnablePublicSharing: () => Promise<void>;
  onSyncNow?: () => Promise<void>;
  onApproveDevice: (device: GroupDeviceEntry) => Promise<void> | void;
  onBlockDevice: (device: GroupDeviceEntry) => Promise<void> | void;
  onUnblockDevice: (device: GroupDeviceEntry) => Promise<void>;
  accessError?: string | null;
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
  pendingDevices,
  approvedDevices,
  joinedDevices = [],
  blockedDevices,
  onRefreshAccessLists,
  onEnablePublicSharing,
  onSyncNow,
  onApproveDevice,
  onBlockDevice,
  onUnblockDevice,
  accessError,
  onClose,
}: ShareGroupModalProps) {
  const [copied, setCopied] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const [approvingDeviceId, setApprovingDeviceId] = useState<string | null>(null);
  const [blockingDeviceId, setBlockingDeviceId] = useState<string | null>(null);
  const [unblockingDeviceId, setUnblockingDeviceId] = useState<string | null>(null);
  const [blockError, setBlockError] = useState<string | null>(null);
  const onRefreshAccessListsRef = useRef(onRefreshAccessLists);
  onRefreshAccessListsRef.current = onRefreshAccessLists;
  const inFlightPollRef = useRef(false);

  const resolvedPending =
    pendingDevices ?? joinedDevices.filter((d) => d.status !== 'approved');
  const resolvedApproved =
    approvedDevices ?? joinedDevices.filter((d) => d.status === 'approved');
  const totalRequestsOrMembers = resolvedPending.length + resolvedApproved.length;

  const isDemoGroup = Boolean(spreadsheetId?.startsWith('demo-group-sheet'));
  const isPendingDrive = Boolean(
    spreadsheetId && isLocalPendingGroupId(spreadsheetId) && !isDemoGroup
  );

  useEffect(() => {
    if (!isOpen) {
      setBlockError(null);
      setApprovingDeviceId(null);
      setBlockingDeviceId(null);
      setUnblockingDeviceId(null);
      return;
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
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
    }, 5_000);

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
    setBlockError(null);
    try {
      await onRefreshAccessLists(true, true);
    } finally {
      setIsRefreshing(false);
    }
  };

  const handleApproveMemberClick = async (device: GroupDeviceEntry) => {
    if (approvingDeviceId || blockingDeviceId) return;
    setBlockError(null);
    setApprovingDeviceId(device.deviceId);
    try {
      await onApproveDevice(device);
    } catch (err) {
      setBlockError(
        err instanceof Error && err.message
          ? err.message
          : 'No se pudo aceptar al integrante en Google Drive.'
      );
    } finally {
      setApprovingDeviceId(null);
    }
  };

  const handleBlockMemberClick = async (device: GroupDeviceEntry) => {
    if (blockingDeviceId || approvingDeviceId) return;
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
                Envía este enlace a tus músicos: su solicitud aparecerá abajo para que la aceptes con un clic en modo solo lectura.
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

        {/* 2. Solicitudes / Ingresos */}
        <div
          data-testid="share-requests-and-members-section"
          className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-4 space-y-4"
        >
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400 flex items-center gap-1.5">
              <Users className="h-4 w-4" />
              <span>Solicitudes / Ingresos ({totalRequestsOrMembers})</span>
            </h3>
            <button
              type="button"
              onClick={() => void handleManualRefresh()}
              aria-label="Actualizar lista de solicitudes e integrantes"
              title="Actualizar lista"
              className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
            </button>
          </div>

          {(blockError || accessError) && (
            <p
              role="alert"
              className="rounded-lg border border-rose-200 dark:border-rose-800/60 bg-rose-50 dark:bg-rose-950/50 px-3 py-2 text-[11px] font-semibold text-rose-700 dark:text-rose-200"
            >
              {blockError || accessError}
            </p>
          )}

          {/* Solicitudes pendientes */}
          <div data-testid="share-pending-requests-section" className="space-y-2">
            <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-amber-700 dark:text-amber-300">
              <Clock3 className="h-3.5 w-3.5" />
              <span>Solicitudes pendientes ({resolvedPending.length})</span>
            </div>

            {resolvedPending.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                No hay solicitudes pendientes.
              </p>
            ) : (
              <div className="space-y-2 max-h-48 overflow-y-auto pr-0.5">
                {resolvedPending.map((dev) => {
                  const isBusy =
                    approvingDeviceId === dev.deviceId || blockingDeviceId === dev.deviceId;
                  const isThisApproving = approvingDeviceId === dev.deviceId;
                  const isThisBlocking = blockingDeviceId === dev.deviceId;
                  return (
                    <div
                      key={dev.deviceId}
                      data-device-id={dev.deviceId}
                      className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 rounded-xl border border-amber-200 dark:border-amber-900/60 bg-white dark:bg-slate-900 px-3 py-2.5"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="text-xs sm:text-sm font-bold text-slate-900 dark:text-slate-100 truncate">
                            {dev.name || 'Integrante'}
                          </span>
                          <span className="inline-flex items-center rounded-md bg-amber-100 dark:bg-amber-950 px-1.5 py-0.5 text-[10px] font-bold text-amber-800 dark:text-amber-300 shrink-0">
                            Pendiente
                          </span>
                        </div>
                        {dev.email && (
                          <span className="text-xs font-medium text-indigo-700 dark:text-indigo-300 block truncate">
                            {dev.email}
                          </span>
                        )}
                        <span className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1.5 truncate">
                          <Smartphone className="h-3 w-3 shrink-0" />
                          <span className="truncate">
                            <span className="chord-font font-semibold text-slate-700 dark:text-slate-300 whitespace-nowrap">
                              {dev.deviceId}
                            </span>
                            {dev.browser && dev.browser !== dev.name ? ` • ${dev.browser}` : ''}
                            {(dev.joinedAt || dev.lastSeenAt)
                              ? ` • ${formatShortDate(dev.joinedAt || dev.lastSeenAt)}`
                              : ''}
                          </span>
                        </span>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          disabled={Boolean(approvingDeviceId || blockingDeviceId)}
                          onClick={() => void handleApproveMemberClick(dev)}
                          aria-label={`Aceptar a ${dev.name || 'integrante'}`}
                          className="inline-flex items-center gap-1 rounded-xl bg-emerald-600 hover:bg-emerald-500 px-3 py-1.5 text-xs font-bold text-white transition-colors shadow-xs disabled:opacity-50 cursor-pointer"
                        >
                          <UserPlus className="h-3.5 w-3.5" />
                          <span>{isThisApproving ? 'Aceptando...' : 'Aceptar'}</span>
                        </button>
                        <button
                          type="button"
                          disabled={isBusy || Boolean(approvingDeviceId || blockingDeviceId)}
                          onClick={() => void handleBlockMemberClick(dev)}
                          aria-label={`Rechazar a ${dev.name || 'integrante'}`}
                          className="inline-flex items-center gap-1 rounded-xl bg-rose-50 dark:bg-rose-950/60 hover:bg-rose-100 dark:hover:bg-rose-900/60 border border-rose-200 dark:border-rose-800/60 px-3 py-1.5 text-xs font-bold text-rose-700 dark:text-rose-300 transition-colors disabled:opacity-50 cursor-pointer"
                        >
                          <UserX className="h-3.5 w-3.5" />
                          <span>{isThisBlocking ? 'Rechazando...' : 'Rechazar'}</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Integrantes con acceso */}
          <div
            data-testid="share-joined-members-section"
            className="space-y-2 pt-2 border-t border-slate-200/80 dark:border-slate-800"
          >
            <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
              <UserCheck className="h-3.5 w-3.5" />
              <span>Integrantes con acceso ({resolvedApproved.length})</span>
            </div>

            {resolvedApproved.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Aún no hay integrantes aceptados en este grupo.
              </p>
            ) : (
              <div className="space-y-2 max-h-48 overflow-y-auto pr-0.5">
                {resolvedApproved.map((dev) => {
                  const isThisBlocking = blockingDeviceId === dev.deviceId;
                  return (
                    <div
                      key={dev.deviceId}
                      data-device-id={dev.deviceId}
                      className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 py-2.5"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="text-xs sm:text-sm font-bold text-slate-900 dark:text-slate-100 truncate">
                            {dev.name || 'Integrante'}
                          </span>
                          <span className="inline-flex items-center rounded-md bg-emerald-100 dark:bg-emerald-950 px-1.5 py-0.5 text-[10px] font-bold text-emerald-800 dark:text-emerald-300 shrink-0">
                            Aceptado
                          </span>
                        </div>
                        {dev.email && (
                          <span className="text-xs font-medium text-indigo-700 dark:text-indigo-300 block truncate">
                            {dev.email}
                          </span>
                        )}
                        <span className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1.5 truncate">
                          <Smartphone className="h-3 w-3 shrink-0" />
                          <span className="truncate">
                            <span className="chord-font font-semibold text-slate-700 dark:text-slate-300 whitespace-nowrap">
                              {dev.deviceId}
                            </span>
                            {dev.browser && dev.browser !== dev.name ? ` • ${dev.browser}` : ''}
                            {(dev.joinedAt || dev.lastSeenAt)
                              ? ` • ${formatShortDate(dev.joinedAt || dev.lastSeenAt)}`
                              : ''}
                          </span>
                        </span>
                      </div>
                      <button
                        type="button"
                        disabled={Boolean(blockingDeviceId || approvingDeviceId)}
                        onClick={() => void handleBlockMemberClick(dev)}
                        aria-label={`Vetar a ${dev.name || 'integrante'}`}
                        className="inline-flex items-center gap-1 rounded-xl bg-rose-50 dark:bg-rose-950/60 hover:bg-rose-100 dark:hover:bg-rose-900/60 border border-rose-200 dark:border-rose-800/60 px-3 py-1.5 text-xs font-bold text-rose-700 dark:text-rose-300 transition-colors shrink-0 disabled:opacity-50 cursor-pointer"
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

          {blockedDevices.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              No hay equipos bloqueados.
            </p>
          ) : (
            <div className="space-y-2 max-h-40 overflow-y-auto pr-0.5">
              {blockedDevices.map((dev) => {
                const isThisUnblocking = unblockingDeviceId === dev.deviceId;
                return (
                  <div
                    key={dev.deviceId}
                    data-device-id={dev.deviceId}
                    className="flex items-center justify-between gap-2 rounded-xl border border-rose-200 dark:border-rose-900/60 bg-white dark:bg-slate-900 px-3 py-2"
                  >
                    <div className="min-w-0">
                      <span className="text-xs font-bold text-slate-900 dark:text-slate-100 block truncate">
                        {dev.name || 'Equipo vetado'}
                      </span>
                      {dev.email && (
                        <span className="text-[11px] font-medium text-rose-700/90 dark:text-rose-300/90 block truncate">
                          {dev.email}
                        </span>
                      )}
                      <span className="text-[11px] text-rose-600 dark:text-rose-400 block truncate">
                        <span className="chord-font font-semibold">{dev.deviceId}</span>
                        {' • Acceso bloqueado'}
                        {dev.lastSeenAt ? ` • ${formatShortDate(dev.lastSeenAt)}` : ''}
                      </span>
                    </div>
                    <button
                      type="button"
                      disabled={Boolean(unblockingDeviceId)}
                      onClick={() => void handleUnblockMemberClick(dev)}
                      aria-label={`Quitar veto a ${dev.name || 'equipo'}`}
                      className="inline-flex items-center gap-1 rounded-xl bg-emerald-50 dark:bg-emerald-950/60 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 border border-emerald-200 dark:border-emerald-800/60 px-3 py-1.5 text-xs font-bold text-emerald-700 dark:text-emerald-300 transition-colors shrink-0 disabled:opacity-50 cursor-pointer"
                    >
                      <UserCheck className="h-3.5 w-3.5" />
                      <span>{isThisUnblocking ? 'Quitando...' : 'Quitar veto'}</span>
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
