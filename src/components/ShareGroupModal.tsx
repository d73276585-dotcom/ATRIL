import { useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  FileSpreadsheet,
  Link2,
  MessageCircle,
  RefreshCw,
  RotateCcw,
  Share2,
  ShieldBan,
  ShieldCheck,
  Smartphone,
  UserCheck,
  UserX,
  Users,
  X,
} from 'lucide-react';
import type { AttendanceEntryIds, GroupDeviceEntry } from '../types/repertoire';
import { buildGroupInviteUrl } from '../services/googleSheetsPublic';
import { formatGroupDisplayName, isLocalPendingGroupId } from '../utils/activation';
import {
  extractGoogleSheetId,
  normalizeAttendanceEntryIds,
  parseAttendanceFormInput,
} from '../utils/attendanceMailbox';

export interface AttendanceMailboxConfigInput {
  attendanceFormUrl?: string;
  attendanceEntryIds?: AttendanceEntryIds;
  attendanceSheetId?: string;
}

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
  joinedDevices: GroupDeviceEntry[];
  blockedDevices: GroupDeviceEntry[];
  attendanceFormUrl?: string;
  attendanceEntryIds?: AttendanceEntryIds;
  attendanceSheetId?: string;
  attendanceReadError?: string | null;
  onRefreshAccessLists: (forceRefresh?: boolean) => Promise<void>;
  onEnablePublicSharing: () => Promise<void>;
  onRegenerateInviteLink?: () => Promise<void>;
  onSaveAttendanceMailbox?: (config: AttendanceMailboxConfigInput) => Promise<void>;
  onSyncNow?: () => Promise<void>;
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
  joinedDevices,
  blockedDevices,
  attendanceFormUrl = '',
  attendanceEntryIds,
  attendanceSheetId = '',
  attendanceReadError = null,
  onRefreshAccessLists,
  onEnablePublicSharing,
  onRegenerateInviteLink,
  onSaveAttendanceMailbox,
  onSyncNow,
  onBlockDevice,
  onUnblockDevice,
  onClose,
}: ShareGroupModalProps) {
  const [copied, setCopied] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isRegenerating, setIsRegenerating] = useState(false);
  const [regeneratedBanner, setRegeneratedBanner] = useState(false);
  const [linkActionError, setLinkActionError] = useState<string | null>(null);

  const [mailboxExpanded, setMailboxExpanded] = useState(false);
  const [formUrlInput, setFormUrlInput] = useState(attendanceFormUrl);
  const [entryDeviceInput, setEntryDeviceInput] = useState(attendanceEntryIds?.deviceId || '');
  const [entryNameInput, setEntryNameInput] = useState(attendanceEntryIds?.name || '');
  const [entryGroupInput, setEntryGroupInput] = useState(attendanceEntryIds?.groupId || '');
  const [sheetInput, setSheetInput] = useState(attendanceSheetId);
  const [mailboxError, setMailboxError] = useState<string | null>(null);
  const [mailboxSavedNotice, setMailboxSavedNotice] = useState(false);
  const [isSavingMailbox, setIsSavingMailbox] = useState(false);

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
  const hasMailboxConfigured = Boolean(
    attendanceFormUrl.trim() && attendanceSheetId.trim()
  );

  useEffect(() => {
    if (!isOpen) {
      setBlockError(null);
      setLinkActionError(null);
      setMailboxError(null);
      setMailboxSavedNotice(false);
      setRegeneratedBanner(false);
      setBlockingDeviceId(null);
      setUnblockingDeviceId(null);
      setIsRegenerating(false);
      setIsSavingMailbox(false);
      return;
    }
    setFormUrlInput(attendanceFormUrl || '');
    setEntryDeviceInput(attendanceEntryIds?.deviceId || '');
    setEntryNameInput(attendanceEntryIds?.name || '');
    setEntryGroupInput(attendanceEntryIds?.groupId || '');
    setSheetInput(attendanceSheetId || '');
  }, [isOpen, attendanceFormUrl, attendanceEntryIds, attendanceSheetId]);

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
    try {
      await onRefreshAccessLists(true);
    } finally {
      setIsRefreshing(false);
    }
  };

  const handleRegenerateClick = async () => {
    if (!onRegenerateInviteLink || isRegenerating) return;
    setLinkActionError(null);
    setRegeneratedBanner(false);
    setIsRegenerating(true);
    try {
      await onRegenerateInviteLink();
      setRegeneratedBanner(true);
    } catch (err) {
      setLinkActionError(
        err instanceof Error && err.message
          ? err.message
          : 'No se pudo regenerar el enlace del grupo en Google Drive.'
      );
    } finally {
      setIsRegenerating(false);
    }
  };

  const handleFormUrlChange = (val: string) => {
    setFormUrlInput(val);
    setMailboxError(null);
    setMailboxSavedNotice(false);
    const parsed = parseAttendanceFormInput(val, {
      deviceId: entryDeviceInput,
      name: entryNameInput,
      groupId: entryGroupInput,
    });
    if (!parsed.error && parsed.detectedFromPrefill) {
      if (parsed.entryIds.deviceId) setEntryDeviceInput(parsed.entryIds.deviceId);
      if (parsed.entryIds.name) setEntryNameInput(parsed.entryIds.name);
      if (parsed.entryIds.groupId) setEntryGroupInput(parsed.entryIds.groupId);
    }
  };

  const handleSaveMailboxClick = async () => {
    if (!onSaveAttendanceMailbox || isSavingMailbox) return;
    setMailboxError(null);
    setMailboxSavedNotice(false);

    const parsedForm = parseAttendanceFormInput(formUrlInput, {
      deviceId: entryDeviceInput,
      name: entryNameInput,
      groupId: entryGroupInput,
    });
    if (parsedForm.error || !parsedForm.formUrl) {
      setMailboxError(parsedForm.error || 'Ingresa un enlace válido de Google Forms.');
      return;
    }

    const normalizedEntries = normalizeAttendanceEntryIds(parsedForm.entryIds);
    if (!normalizedEntries?.deviceId || !normalizedEntries?.name) {
      setMailboxError(
        'Ingresa los IDs entry.XXXX del formulario para equipo y nombre (o pega un enlace prellenado de Google Forms).'
      );
      return;
    }

    const extractedSheetId = extractGoogleSheetId(sheetInput);
    if (!extractedSheetId) {
      setMailboxError(
        'Pega el enlace o ID del Google Sheet público vinculado a las respuestas de tu formulario.'
      );
      return;
    }

    setIsSavingMailbox(true);
    try {
      await onSaveAttendanceMailbox({
        attendanceFormUrl: parsedForm.formUrl,
        attendanceEntryIds: normalizedEntries,
        attendanceSheetId: extractedSheetId,
      });
      setFormUrlInput(parsedForm.formUrl);
      setEntryDeviceInput(normalizedEntries.deviceId || '');
      setEntryNameInput(normalizedEntries.name || '');
      setEntryGroupInput(normalizedEntries.groupId || '');
      setSheetInput(extractedSheetId);
      setIsSavingMailbox(false);
      setMailboxSavedNotice(true);
      void onRefreshAccessLists(true).catch(() => {});
    } catch (err) {
      setMailboxError(
        err instanceof Error && err.message
          ? err.message
          : 'No se pudo guardar el buzón de asistencia en Google Drive.'
      );
      setIsSavingMailbox(false);
    }
  };

  const handleClearMailboxClick = async () => {
    if (!onSaveAttendanceMailbox || isSavingMailbox) return;
    setMailboxError(null);
    setMailboxSavedNotice(false);
    setIsSavingMailbox(true);
    try {
      await onSaveAttendanceMailbox({
        attendanceFormUrl: undefined,
        attendanceEntryIds: undefined,
        attendanceSheetId: undefined,
      });
      setFormUrlInput('');
      setEntryDeviceInput('');
      setEntryNameInput('');
      setEntryGroupInput('');
      setSheetInput('');
      setMailboxExpanded(false);
    } catch (err) {
      setMailboxError(
        err instanceof Error && err.message
          ? err.message
          : 'No se pudo desvincular el buzón de asistencia.'
      );
    } finally {
      setIsSavingMailbox(false);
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

        {/* 1. Simple Link Sharing + Regenerate Link */}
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
                {onRegenerateInviteLink && !isDemoGroup && (
                  <button
                    type="button"
                    disabled={isRegenerating || !isOnline}
                    onClick={() => void handleRegenerateClick()}
                    title="Crea un enlace nuevo e invalida inmediatamente el archivo anterior"
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-amber-300 dark:border-amber-700/70 bg-amber-50 dark:bg-amber-950/40 hover:bg-amber-100 dark:hover:bg-amber-900/50 px-3.5 py-1.5 text-xs font-bold text-amber-800 dark:text-amber-200 transition-colors disabled:opacity-50 cursor-pointer"
                  >
                    <RotateCcw className={`h-3.5 w-3.5 ${isRegenerating ? 'animate-spin' : ''}`} />
                    <span>{isRegenerating ? 'Regenerando...' : 'Regenerar enlace'}</span>
                  </button>
                )}
              </div>

              {regeneratedBanner && (
                <p className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">
                  Nuevo enlace generado. El enlace anterior fue invalidado y los accesos previos quedaron bloqueados.
                </p>
              )}
              {linkActionError && (
                <p className="text-[11px] font-semibold text-rose-600 dark:text-rose-400">
                  {linkActionError}
                </p>
              )}
            </>
          )}
        </div>

        {/* 2. Autonomous Attendance Mailbox (Google Form + Public Google Sheet) */}
        {!isDemoGroup && !isPendingDrive && onSaveAttendanceMailbox && (
          <div
            data-testid="share-attendance-mailbox-section"
            className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3.5 sm:p-4 space-y-3"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <FileSpreadsheet className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <span className="text-xs font-bold text-slate-800 dark:text-slate-200 truncate">
                  Buzón de asistencia
                </span>
                <span
                  className={`text-[10px] font-bold uppercase tracking-wider ${
                    hasMailboxConfigured
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-slate-500 dark:text-slate-400'
                  }`}
                >
                  {hasMailboxConfigured ? '• Activo' : '• Opcional'}
                </span>
              </div>
              <button
                type="button"
                aria-expanded={mailboxExpanded}
                onClick={() => setMailboxExpanded((v) => !v)}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-2.5 py-1 text-[11px] font-bold text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
              >
                <span>{hasMailboxConfigured ? 'Editar buzón' : 'Configurar buzón'}</span>
                {mailboxExpanded ? (
                  <ChevronUp className="h-3.5 w-3.5" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5" />
                )}
              </button>
            </div>

            {!mailboxExpanded && (
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                {hasMailboxConfigured
                  ? 'Cada invitado que abra el enlace quedará registrado automáticamente en tu Google Sheet de respuestas.'
                  : 'Vincula tu Google Form y hoja de respuestas pública para registrar automáticamente a cada músico que entre sin usar servidores externos.'}
              </p>
            )}

            {mailboxExpanded && (
              <div className="space-y-3 pt-1">
                <div className="space-y-1">
                  <label
                    htmlFor="attendance-form-url"
                    className="block text-[11px] font-bold text-slate-700 dark:text-slate-300"
                  >
                    Enlace de tu Google Form (prellenado o /formResponse)
                  </label>
                  <input
                    id="attendance-form-url"
                    type="url"
                    value={formUrlInput}
                    onChange={(e) => handleFormUrlChange(e.target.value)}
                    placeholder="https://docs.google.com/forms/d/e/.../viewform?usp=pp_url&entry.1=..."
                    className="w-full min-h-[36px] rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs text-slate-800 dark:text-slate-200"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <div className="space-y-1">
                    <label
                      htmlFor="attendance-entry-device"
                      className="block text-[10px] font-bold text-slate-600 dark:text-slate-400"
                    >
                      Campo ID equipo (entry.)
                    </label>
                    <input
                      id="attendance-entry-device"
                      type="text"
                      value={entryDeviceInput}
                      onChange={(e) => {
                        setEntryDeviceInput(e.target.value);
                        setMailboxError(null);
                      }}
                      placeholder="entry.111111"
                      className="w-full min-h-[34px] rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-2.5 py-1 text-xs chord-font text-slate-800 dark:text-slate-200"
                    />
                  </div>
                  <div className="space-y-1">
                    <label
                      htmlFor="attendance-entry-name"
                      className="block text-[10px] font-bold text-slate-600 dark:text-slate-400"
                    >
                      Campo Nombre (entry.)
                    </label>
                    <input
                      id="attendance-entry-name"
                      type="text"
                      value={entryNameInput}
                      onChange={(e) => {
                        setEntryNameInput(e.target.value);
                        setMailboxError(null);
                      }}
                      placeholder="entry.222222"
                      className="w-full min-h-[34px] rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-2.5 py-1 text-xs chord-font text-slate-800 dark:text-slate-200"
                    />
                  </div>
                  <div className="space-y-1">
                    <label
                      htmlFor="attendance-entry-group"
                      className="block text-[10px] font-bold text-slate-600 dark:text-slate-400"
                    >
                      Campo Grupo (opcional)
                    </label>
                    <input
                      id="attendance-entry-group"
                      type="text"
                      value={entryGroupInput}
                      onChange={(e) => {
                        setEntryGroupInput(e.target.value);
                        setMailboxError(null);
                      }}
                      placeholder="entry.333333"
                      className="w-full min-h-[34px] rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-2.5 py-1 text-xs chord-font text-slate-800 dark:text-slate-200"
                    />
                  </div>
                </div>

                <div className="space-y-1">
                  <label
                    htmlFor="attendance-sheet-id"
                    className="block text-[11px] font-bold text-slate-700 dark:text-slate-300"
                  >
                    Google Sheet público de respuestas (enlace o ID)
                  </label>
                  <input
                    id="attendance-sheet-id"
                    type="text"
                    value={sheetInput}
                    onChange={(e) => {
                      setSheetInput(e.target.value);
                      setMailboxError(null);
                      setMailboxSavedNotice(false);
                    }}
                    placeholder="https://docs.google.com/spreadsheets/d/..."
                    className="w-full min-h-[36px] rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs text-slate-800 dark:text-slate-200"
                  />
                </div>

                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Comparte esa hoja de respuestas en Google Sheets como &ldquo;Cualquier persona con el enlace (Lector)&rdquo; para ver quién ingresa.
                </p>

                {mailboxError && (
                  <p className="text-[11px] font-semibold text-rose-600 dark:text-rose-400">
                    {mailboxError}
                  </p>
                )}
                {mailboxSavedNotice && (
                  <p className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">
                    Buzón de asistencia guardado en el archivo del grupo.
                  </p>
                )}

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={isSavingMailbox}
                    onClick={() => void handleSaveMailboxClick()}
                    className="rounded-xl bg-blue-600 hover:bg-blue-500 px-3.5 py-1.5 text-xs font-bold text-white transition-colors shadow disabled:opacity-50 cursor-pointer"
                  >
                    {isSavingMailbox ? 'Guardando...' : 'Guardar buzón'}
                  </button>
                  {hasMailboxConfigured && (
                    <button
                      type="button"
                      disabled={isSavingMailbox}
                      onClick={() => void handleClearMailboxClick()}
                      className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 px-3 py-1.5 text-xs font-bold text-slate-700 dark:text-slate-300 transition-colors disabled:opacity-50 cursor-pointer"
                    >
                      Quitar buzón
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {/* 3. Members who joined (1-click Veto to Lista Negra) */}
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

          {attendanceReadError && (
            <p className="text-[11px] font-semibold text-amber-700 dark:text-amber-400">
              {attendanceReadError}
            </p>
          )}

          {joinedDevices.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {hasMailboxConfigured
                ? 'Aún no hay integrantes registrados en tu buzón para este grupo.'
                : 'Aún no hay integrantes registrados. Configura tu buzón de asistencia arriba o usa Regenerar enlace para cortar acceso al instante.'}
            </p>
          ) : (
            <div className="space-y-2 max-h-48 overflow-y-auto pr-0.5">
              {joinedDevices.map((dev) => {
                const isThisBlocking = blockingDeviceId === dev.deviceId;
                return (
                  <div
                    key={dev.deviceId}
                    data-device-id={dev.deviceId}
                    className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 py-2.5"
                  >
                    <div className="min-w-0">
                      <span className="text-xs sm:text-sm font-bold text-slate-900 dark:text-slate-100 block truncate">
                        {dev.name || 'Integrante'}
                      </span>
                      <span className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1.5 truncate">
                        <Smartphone className="h-3 w-3 shrink-0" />
                        <span>
                          {dev.lastSeenAt
                            ? `Ingresó • ${formatShortDate(dev.lastSeenAt)}`
                            : 'Integrante conectado'}
                        </span>
                      </span>
                    </div>
                    <button
                      type="button"
                      disabled={Boolean(blockingDeviceId)}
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

        {/* 4. Autonomous Device Blacklist stored in Grupo: [Nombre].json */}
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

          {blockError && (
            <p className="text-[11px] font-semibold text-rose-600 dark:text-rose-400">
              {blockError}
            </p>
          )}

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
                      <span className="text-[11px] text-rose-600 dark:text-rose-400 block truncate">
                        Acceso bloqueado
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
