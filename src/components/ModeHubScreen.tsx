import { useEffect, useState } from 'react';
import {
  ArrowRight,
  Check,
  Copy,
  FolderPlus,
  Link2,
  Maximize2,
  Minimize2,
  Moon,
  RefreshCw,
  Smartphone,
  Sun,
  Trash2,
  User,
  Users,
  X,
} from 'lucide-react';
import type { DriveSheetSummary } from '../services/googleWorkspace';
import type { SavedJoinedGroup } from '../types/repertoire';
import { formatGroupDisplayName, formatShortPersonName } from '../utils/activation';
import { AtrilBrandIcon } from './AtrilBrandIcon';
import { PWAInstallButton } from './PWAInstallButton';

interface ModeHubScreenProps {
  userEmail: string | null;
  userName: string | null;
  isOnline: boolean;
  hasLiveToken: boolean;
  hasPendingSync?: boolean;
  defaultMemberName?: string;
  deviceId?: string;
  isDark: boolean;
  onToggleTheme: () => void;
  isFullscreen: boolean;
  onToggleFullscreen: () => void;
  existingGroups: DriveSheetSummary[];
  joinedGroups: SavedJoinedGroup[];
  isLoadingAction: boolean;
  errorMsg: string | null;
  onOpenPersonal: () => void;
  onCreateGroup: (groupName: string) => void;
  onOpenExistingGroup: (sheet: DriveSheetSummary) => void;
  onJoinGroup: (linkOrId: string, memberName?: string) => void;
  onRemoveJoinedGroup: (spreadsheetId: string) => void;
  onOpenLicenseInfo: () => void;
  onConnectGoogle: () => void;
  needsGoogleReconnect?: boolean;
  onReconnectGoogle?: () => void;
  onClearError?: () => void;
  activeModal?: 'none' | 'create' | 'join';
  onActiveModalChange?: (modal: 'none' | 'create' | 'join') => void;
  onOpenPrivacy?: () => void;
}

export function ModeHubScreen({
  userEmail,
  userName,
  isOnline,
  hasLiveToken,
  hasPendingSync = false,
  defaultMemberName,
  deviceId,
  isDark,
  onToggleTheme,
  isFullscreen,
  onToggleFullscreen,
  existingGroups,
  joinedGroups,
  isLoadingAction,
  errorMsg,
  onOpenPersonal,
  onCreateGroup,
  onOpenExistingGroup,
  onJoinGroup,
  onRemoveJoinedGroup,
  onOpenLicenseInfo,
  onConnectGoogle,
  needsGoogleReconnect = false,
  onReconnectGoogle,
  onClearError,
  activeModal: controlledModal,
  onActiveModalChange,
  onOpenPrivacy,
}: ModeHubScreenProps) {
  const shortUserName = formatShortPersonName(userName) || userEmail || '';
  const [internalModal, setInternalModal] = useState<'none' | 'create' | 'join'>('none');
  const activeModal = controlledModal ?? internalModal;
  const setActiveModal = (next: 'none' | 'create' | 'join') => {
    setInternalModal(next);
    onActiveModalChange?.(next);
  };
  const [groupName, setGroupName] = useState('');
  const [joinLink, setJoinLink] = useState('');
  const [joinName, setJoinName] = useState(defaultMemberName || shortUserName || '');
  const [copiedDeviceId, setCopiedDeviceId] = useState(false);

  const handleCopyDeviceId = async () => {
    if (!deviceId) return;
    try {
      await navigator.clipboard.writeText(deviceId);
      setCopiedDeviceId(true);
      setTimeout(() => setCopiedDeviceId(false), 1800);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    if (activeModal !== 'join') {
      setJoinLink('');
    }
  }, [activeModal]);

  const openJoinModal = () => {
    setJoinLink('');
    setJoinName(defaultMemberName || shortUserName || '');
    onClearError?.();
    setActiveModal('join');
  };

  const closeJoinModal = () => {
    setJoinLink('');
    onClearError?.();
    setActiveModal('none');
  };

  return (
    <div className="min-h-[100dvh] bg-slate-100 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] transition-colors">
      <div className="mx-auto w-full max-w-5xl p-3 sm:p-5 flex-1 flex flex-col">
        {/* Unified ATRIL Header (Lyre emblem opens License & Activation Info) */}
        <header className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-2.5 sm:p-3.5 rounded-2xl shadow-lg flex items-center justify-between gap-2 sm:gap-3">
          <div className="flex items-center gap-2 sm:gap-3 min-w-0">
            <button
              type="button"
              onClick={onOpenLicenseInfo}
              aria-label="Ver estado de activación y soporte"
              title="Estado de activación y contacto"
              className="rounded-xl shadow shrink-0 transition-transform hover:scale-105 cursor-pointer overflow-hidden"
            >
              <AtrilBrandIcon alt="" className="h-9 w-9 sm:h-10 sm:w-10 rounded-xl" />
            </button>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
                <span className="font-display text-sm sm:text-base font-bold tracking-tight text-slate-900 dark:text-slate-100 shrink-0 whitespace-nowrap">
                  ATRIL
                </span>
                <span
                  role="status"
                  aria-label={isOnline ? 'Conectado' : 'Modo Offline'}
                  title={isOnline ? 'Conectado a internet' : 'Modo Offline'}
                  className={`inline-block w-2 h-2 sm:w-2.5 sm:h-2.5 rounded-full shrink-0 ${
                    isOnline
                      ? 'bg-emerald-500 shadow-[0_0_6px_rgba(16,185,129,0.75)]'
                      : 'bg-rose-500 shadow-[0_0_6px_rgba(244,63,94,0.75)]'
                  }`}
                />
              </div>
              <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                {shortUserName && (
                  <span className="text-[11px] font-bold text-emerald-700 dark:text-emerald-400 truncate max-w-[115px] sm:max-w-[240px] uppercase">
                    {shortUserName}
                  </span>
                )}
                {deviceId && (
                  <button
                    type="button"
                    onClick={() => void handleCopyDeviceId()}
                    title="Copiar código de tu dispositivo"
                    data-testid="hub-header-device-id"
                    className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-1.5 py-0.5 text-[10px] font-mono font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors cursor-pointer shrink-0"
                  >
                    {copiedDeviceId ? (
                      <>
                        <Check className="h-2.5 w-2.5 text-emerald-600 shrink-0" />
                        <span>Copiado</span>
                      </>
                    ) : (
                      <>
                        <Smartphone className="h-2.5 w-2.5 text-indigo-500 shrink-0" />
                        <span>{deviceId}</span>
                      </>
                    )}
                  </button>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1 sm:gap-2 shrink-0">
            <PWAInstallButton compact />
            <button
              type="button"
              disabled={isLoadingAction}
              onClick={onConnectGoogle}
              aria-label="Sincronizar app y Google Drive"
              title={
                userEmail
                  ? `Sincronizar con Google Drive (${userEmail})`
                  : 'Sincronizar con Google Drive'
              }
              className={`flex h-8 w-8 sm:h-9 sm:w-9 items-center justify-center rounded-xl border transition-colors shrink-0 disabled:opacity-60 ${
                !hasLiveToken || hasPendingSync
                  ? 'border-blue-500/60 bg-blue-600 text-white hover:bg-blue-500 shadow'
                  : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sky-600 dark:text-sky-400 hover:bg-slate-100 dark:hover:bg-slate-700'
              }`}
            >
              <RefreshCw className={`h-4 w-4 ${isLoadingAction ? 'animate-spin' : ''}`} />
            </button>

            <button
              type="button"
              onClick={onToggleFullscreen}
              aria-label={isFullscreen ? 'Salir de pantalla completa' : 'Pantalla completa'}
              title={isFullscreen ? 'Salir de pantalla completa' : 'Pantalla completa'}
              className="flex h-8 w-8 sm:h-9 sm:w-9 items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors shrink-0"
            >
              {isFullscreen ? (
                <Minimize2 className="h-4 w-4" />
              ) : (
                <Maximize2 className="h-4 w-4" />
              )}
            </button>

            <button
              type="button"
              onClick={onToggleTheme}
              aria-label={isDark ? 'Cambiar a tema claro' : 'Cambiar a tema oscuro'}
              title={isDark ? 'Modo Día' : 'Modo Nocturno'}
              className="flex h-8 w-8 sm:h-9 sm:w-9 items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors shrink-0"
            >
              {isDark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
          </div>
        </header>

        <main className="flex-1 flex items-center justify-center py-6 sm:py-10">
          <div className="w-full max-w-4xl">
            <div className="text-center max-w-xl mx-auto">
              <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-slate-100 text-balance">
                Elige cómo quieres usar tu repertorio
              </h1>
              <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
                Administra tus canciones personales en Google Drive o comparte repertorios con tu banda.
              </p>
            </div>

            {errorMsg && (
              <div
                role="alert"
                className="mt-6 mx-auto max-w-2xl rounded-2xl border border-rose-200 dark:border-rose-800/60 bg-rose-50 dark:bg-rose-950/50 px-4 py-3 text-xs sm:text-sm font-medium text-rose-700 dark:text-rose-200 flex items-center justify-between gap-3 flex-wrap"
              >
                <span className="min-w-0 flex-1">{errorMsg}</span>
              </div>
            )}

            {needsGoogleReconnect && onReconnectGoogle && (
              <div
                role="status"
                className="mt-4 mx-auto max-w-xl rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-2.5 text-xs text-slate-700 dark:text-slate-300 shadow-sm flex items-center justify-between gap-3 flex-wrap"
              >
                <span className="min-w-0 flex-1 font-medium">
                  Tus cambios locales están guardados. Conecta Google Drive para sincronizar en la nube.
                </span>
                <button
                  type="button"
                  disabled={isLoadingAction}
                  onClick={onReconnectGoogle}
                  className="rounded-xl bg-blue-600 hover:bg-blue-500 px-3.5 py-1.5 text-xs font-bold text-white transition-colors shadow-sm shrink-0 disabled:opacity-60"
                >
                  Reconectar Drive
                </button>
              </div>
            )}

            {/* Three primary mode columns */}
            <div className="mt-8 grid grid-cols-1 md:grid-cols-3 gap-4 items-start">
              {/* 1. Mi Repertorio */}
              <div className="flex flex-col gap-3">
                <button
                  type="button"
                  disabled={isLoadingAction}
                  onClick={onOpenPersonal}
                  className="group text-left rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 hover:border-blue-500 dark:hover:border-blue-500 transition-all flex flex-col justify-between min-h-[185px] shadow-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:opacity-60"
                >
                  <div>
                    <AtrilBrandIcon alt="" className="h-11 w-11 rounded-xl shadow" />
                    <h2 className="mt-4 text-lg font-bold text-slate-900 dark:text-slate-100">
                      Mi Repertorio
                    </h2>
                    <p className="mt-1.5 text-xs sm:text-sm leading-relaxed text-slate-600 dark:text-slate-400">
                      Tu repertorio personal en Drive. Modo Administrador siempre activo.
                    </p>
                  </div>
                  <div className="mt-5 flex items-center gap-1.5 text-xs sm:text-sm font-bold text-blue-600 dark:text-blue-400">
                    <span>Abrir repertorio</span>
                    <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
                  </div>
                </button>
              </div>

              {/* 2. Crear Grupo + Created groups right below */}
              <div className="flex flex-col gap-3">
                <button
                  type="button"
                  disabled={isLoadingAction}
                  onClick={() => {
                    setGroupName('');
                    setActiveModal('create');
                  }}
                  className="group text-left rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-emerald-500 p-5 transition-all flex flex-col justify-between min-h-[185px] shadow-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 disabled:opacity-60"
                >
                  <div>
                    <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700 dark:bg-emerald-950/70 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-800/60">
                      <FolderPlus className="h-5 w-5" />
                    </div>
                    <h2 className="mt-4 text-lg font-bold text-slate-900 dark:text-slate-100">
                      Crear Grupo
                    </h2>
                    <p className="mt-1.5 text-xs sm:text-sm leading-relaxed text-slate-600 dark:text-slate-400">
                      Repertorio compartido para tu banda. Solo tú eres administrador.
                    </p>
                  </div>
                  <div className="mt-5 flex items-center gap-1.5 text-xs sm:text-sm font-bold text-emerald-700 dark:text-emerald-400">
                    <span>Nuevo grupo</span>
                    <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
                  </div>
                </button>

                {existingGroups.length > 0 && (
                  <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-3.5 shadow-md space-y-2">
                    <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                      Tus grupos creados
                    </p>
                    <div className="flex flex-col gap-1.5 max-h-48 overflow-y-auto pr-0.5">
                      {existingGroups.map((sheet) => (
                        <button
                          key={sheet.id}
                          type="button"
                          disabled={isLoadingAction}
                          onClick={() => onOpenExistingGroup(sheet)}
                          className="w-full text-left rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 hover:border-emerald-500 px-3 py-2 text-xs font-bold text-slate-800 dark:text-slate-100 flex items-center justify-between gap-2 transition-colors"
                        >
                          <span className="truncate uppercase">
                            {formatGroupDisplayName(sheet.name) || 'GRUPO'}
                          </span>
                          <ArrowRight className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* 3. Unirse a Grupo + Saved joined groups right below */}
              <div className="flex flex-col gap-3">
                <button
                  type="button"
                  disabled={isLoadingAction}
                  onClick={openJoinModal}
                  className="group text-left rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-indigo-500 p-5 transition-all flex flex-col justify-between min-h-[185px] shadow-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:opacity-60"
                >
                  <div>
                    <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600 dark:bg-indigo-950/70 dark:text-indigo-400 border border-indigo-200 dark:border-indigo-800/60">
                      <Users className="h-5 w-5" />
                    </div>
                    <h2 className="mt-4 text-lg font-bold text-slate-900 dark:text-slate-100">
                      Unirse a Grupo
                    </h2>
                    <p className="mt-1.5 text-xs sm:text-sm leading-relaxed text-slate-600 dark:text-slate-400">
                      Pega el enlace compartido para ver letras y acordes en lectura.
                    </p>
                  </div>
                  <div className="mt-5 flex items-center gap-1.5 text-xs sm:text-sm font-bold text-indigo-600 dark:text-indigo-400">
                    <span>Pegar enlace</span>
                    <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
                  </div>
                </button>

                {joinedGroups.length > 0 && (
                  <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-3.5 shadow-md space-y-2">
                    <p className="text-[11px] font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
                      Grupos guardados
                    </p>
                    <div className="flex flex-col gap-1.5 max-h-48 overflow-y-auto pr-0.5">
                      {joinedGroups.map((g) => {
                        const displayGroupName = formatGroupDisplayName(g.name) || 'GRUPO';
                        return (
                        <div
                          key={g.spreadsheetId}
                          className="flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5"
                        >
                          <button
                            type="button"
                            disabled={isLoadingAction}
                            onClick={() => onJoinGroup(g.inviteLink || g.spreadsheetId)}
                            className="flex-1 min-w-0 text-left text-xs font-bold text-slate-800 dark:text-slate-100 hover:text-indigo-600 dark:hover:text-indigo-400 flex items-center justify-between gap-2 transition-colors py-0.5"
                          >
                            <span className="truncate uppercase">{displayGroupName}</span>
                            <ArrowRight className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
                          </button>
                          <button
                            type="button"
                            onClick={() => onRemoveJoinedGroup(g.spreadsheetId)}
                            aria-label={`Olvidar grupo ${displayGroupName}`}
                            title="Quitar de recientes"
                            className="p-1 text-slate-400 hover:text-rose-500 rounded-lg transition-colors shrink-0"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Modal Dialog for Create Group */}
            {activeModal === 'create' && (
              <div
                className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4"
                role="dialog"
                aria-modal="true"
                aria-labelledby="create-group-modal-title"
              >
                <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 shadow-2xl">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5">
                      <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700 dark:bg-emerald-950/70 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-800/60">
                        <FolderPlus className="h-4 w-4" />
                      </div>
                      <h3
                        id="create-group-modal-title"
                        className="text-base font-bold text-slate-900 dark:text-slate-100"
                      >
                        Nuevo grupo compartido
                      </h3>
                    </div>
                    <button
                      type="button"
                      onClick={() => setActiveModal('none')}
                      aria-label="Cerrar ventana"
                      className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>

                  <p className="mt-2.5 text-xs sm:text-sm text-slate-600 dark:text-slate-400">
                    Escribe el nombre de tu grupo o banda. Se guardará en tu Google Drive con permiso de Administrador.
                  </p>

                  <form
                    className="mt-4 space-y-4"
                    autoComplete="off"
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (groupName.trim()) {
                        setActiveModal('none');
                        onCreateGroup(groupName.trim());
                      }
                    }}
                  >
                    <div>
                      <label
                        htmlFor="atril-grp-fld-9x4"
                        className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5"
                      >
                        Nombre del grupo
                      </label>
                      <input
                        id="atril-grp-fld-9x4"
                        name="atril_grp_title_nohist_9x4"
                        type="text"
                        required
                        autoFocus
                        autoComplete="off"
                        autoCorrect="off"
                        autoCapitalize="none"
                        spellCheck={false}
                        aria-autocomplete="none"
                        data-lpignore="true"
                        data-1p-ignore="true"
                        data-bwignore="true"
                        data-form-type="other"
                        value={groupName}
                        onChange={(e) => setGroupName(e.target.value)}
                        placeholder="Ej. Banda Principal, Ensayo Domingo..."
                        className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3.5 py-2 text-sm text-slate-900 dark:text-slate-100 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                      />
                    </div>
                    <div className="flex items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setActiveModal('none')}
                        className="min-h-[40px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-4 py-2 text-xs font-bold text-slate-700 dark:text-slate-200"
                      >
                        Cancelar
                      </button>
                      <button
                        type="submit"
                        disabled={isLoadingAction || !groupName.trim()}
                        className="min-h-[40px] rounded-xl bg-emerald-600 hover:bg-emerald-500 px-5 py-2 text-xs sm:text-sm font-bold text-white transition-colors whitespace-nowrap disabled:opacity-50 shadow"
                      >
                        {isLoadingAction ? 'Creando...' : 'Crear grupo en Drive'}
                      </button>
                    </div>
                  </form>
                </div>
              </div>
            )}

            {/* Modal Dialog for Join Group */}
            {activeModal === 'join' && (
              <div
                className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4"
                role="dialog"
                aria-modal="true"
                aria-labelledby="join-group-modal-title"
              >
                <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 shadow-2xl">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5">
                      <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600 dark:bg-indigo-950/70 dark:text-indigo-400 border border-indigo-200 dark:border-indigo-800/60">
                        <Users className="h-4 w-4" />
                      </div>
                      <h3
                        id="join-group-modal-title"
                        className="text-base font-bold text-slate-900 dark:text-slate-100"
                      >
                        Unirse a un grupo
                      </h3>
                    </div>
                    <button
                      type="button"
                      onClick={closeJoinModal}
                      aria-label="Cerrar ventana"
                      className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>

                  <p className="mt-2.5 text-xs sm:text-sm text-slate-600 dark:text-slate-400">
                    Pega el enlace compartido del grupo. Quedará guardado abajo para que entres con un toque.
                  </p>

                  <form
                    className="mt-4 space-y-3.5"
                    autoComplete="off"
                    onSubmit={(e) => {
                      e.preventDefault();
                      const cleanedLink = joinLink.trim();
                      const cleanedName = joinName.trim() || undefined;
                      if (cleanedLink) {
                        setJoinLink('');
                        onClearError?.();
                        setActiveModal('none');
                        onJoinGroup(cleanedLink, cleanedName);
                      }
                    }}
                  >
                    <div>
                      <label
                        htmlFor="join-member-name"
                        className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5"
                      >
                        Tu nombre (para identificarte en el grupo)
                      </label>
                      <div className="relative">
                        <User className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                        <input
                          id="join-member-name"
                          name="atril_join_member_nohist"
                          type="text"
                          autoComplete="off"
                          autoCorrect="off"
                          autoCapitalize="none"
                          spellCheck={false}
                          aria-autocomplete="none"
                          data-lpignore="true"
                          data-1p-ignore="true"
                          data-bwignore="true"
                          data-form-type="other"
                          value={joinName}
                          onChange={(e) => setJoinName(e.target.value)}
                          placeholder="Ej. Carlos (Guitarra)"
                          className="w-full min-h-[40px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 pl-9 pr-3.5 py-2 text-sm text-slate-900 dark:text-slate-100 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                        />
                      </div>
                    </div>

                    <div>
                      <label
                        htmlFor="join-group-link"
                        className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5"
                      >
                        Enlace del grupo compartido
                      </label>
                      <div className="relative">
                        <Link2 className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                        <input
                          id="join-group-link"
                          name="atril_join_link_nohist"
                          type="text"
                          required
                          autoFocus
                          autoComplete="off"
                          autoCorrect="off"
                          autoCapitalize="none"
                          spellCheck={false}
                          aria-autocomplete="none"
                          data-lpignore="true"
                          data-1p-ignore="true"
                          data-bwignore="true"
                          data-form-type="other"
                          value={joinLink}
                          onChange={(e) => setJoinLink(e.target.value)}
                          placeholder="Pega el enlace compartido o ID del grupo..."
                          className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 pl-9 pr-3.5 py-2 text-sm text-slate-900 dark:text-slate-100 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                        />
                      </div>
                    </div>

                    {deviceId && (
                      <div className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 px-3 py-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <Smartphone className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
                          <span className="text-[11px] text-slate-600 dark:text-slate-400 truncate">
                            Tu dispositivo:{' '}
                            <strong
                              data-testid="join-modal-device-id"
                              className="font-mono text-slate-900 dark:text-slate-100"
                            >
                              {deviceId}
                            </strong>
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleCopyDeviceId()}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-[11px] font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
                        >
                          {copiedDeviceId ? (
                            <>
                              <Check className="h-3 w-3 text-emerald-600" />
                              <span>Copiado</span>
                            </>
                          ) : (
                            <>
                              <Copy className="h-3 w-3" />
                              <span>Copiar</span>
                            </>
                          )}
                        </button>
                      </div>
                    )}

                    <div className="flex items-center justify-end gap-2 pt-1">
                      <button
                        type="button"
                        onClick={closeJoinModal}
                        className="min-h-[40px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-4 py-2 text-xs font-bold text-slate-700 dark:text-slate-200"
                      >
                        Cancelar
                      </button>
                      <button
                        type="submit"
                        disabled={isLoadingAction || !joinLink.trim()}
                        className="min-h-[40px] rounded-xl bg-indigo-600 hover:bg-indigo-500 px-5 py-2 text-xs sm:text-sm font-bold text-white transition-colors whitespace-nowrap disabled:opacity-50 shadow"
                      >
                        {isLoadingAction ? 'Abriendo...' : 'Entrar al grupo'}
                      </button>
                    </div>
                  </form>
                </div>
              </div>
            )}
          </div>
        </main>

        <footer className="pt-2 pb-1 flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
          <AtrilBrandIcon alt="" className="h-5 w-5 rounded-md" />
          <span className="font-semibold text-slate-600 dark:text-slate-300">ATRIL</span>
          <span aria-hidden="true">·</span>
          <button
            type="button"
            onClick={onOpenPrivacy}
            className="hover:text-slate-800 dark:hover:text-slate-200 underline underline-offset-4 transition-colors cursor-pointer"
          >
            Política de Privacidad
          </button>
          {deviceId && (
            <>
              <span aria-hidden="true">·</span>
              <button
                type="button"
                onClick={() => void handleCopyDeviceId()}
                title="Copiar código de dispositivo"
                data-testid="hub-footer-device-id"
                className="inline-flex items-center gap-1 font-mono text-[11px] hover:text-slate-800 dark:hover:text-slate-200 transition-colors cursor-pointer"
              >
                <Smartphone className="h-3 w-3" />
                <span>{copiedDeviceId ? 'Copiado' : deviceId}</span>
              </button>
            </>
          )}
        </footer>
      </div>
    </div>
  );
}
