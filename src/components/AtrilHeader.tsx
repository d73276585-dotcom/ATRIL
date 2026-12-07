import { useState } from 'react';
import {
  Check,
  Eye,
  EyeOff,
  FileText,
  FolderInput,
  LogOut,
  Maximize2,
  Minimize2,
  Moon,
  RefreshCw,
  Search,
  Share2,
  Smartphone,
  Sun,
  Trash2,
  User,
  Users,
} from 'lucide-react';
import type { WorkspaceSession } from '../types/repertoire';
import { formatGroupDisplayName, formatShortPersonName } from '../utils/activation';
import { AtrilBrandIcon } from './AtrilBrandIcon';

interface AtrilHeaderProps {
  session: WorkspaceSession;
  deviceId?: string;
  isOnline: boolean;
  canAdmin: boolean;
  isAdminActive: boolean;
  musicianViewMode: boolean;
  onToggleMusicianView: () => void;
  isDark: boolean;
  onToggleTheme: () => void;
  searchTerm: string;
  onSearchChange: (val: string) => void;
  syncing: boolean;
  onReload: () => void;
  useSpanishNomenclature: boolean;
  onToggleNomenclature: () => void;
  isFullscreen: boolean;
  onToggleFullscreen: () => void;
  onOpenCreator: () => void;
  onOpenImportModal?: () => void;
  importButtonLabel?: string;
  onOpenShareModal: () => void;
  onDeleteGroup?: () => void;
  trashCount?: number;
  onOpenTrashSummary?: () => void;
  onResetNavigation: () => void;
  onBackToHub: () => void;
}

export function AtrilHeader({
  session,
  deviceId,
  isOnline,
  canAdmin,
  isAdminActive,
  musicianViewMode,
  onToggleMusicianView,
  isDark,
  onToggleTheme,
  searchTerm,
  onSearchChange,
  syncing,
  onReload,
  useSpanishNomenclature,
  onToggleNomenclature,
  isFullscreen,
  onToggleFullscreen,
  onOpenCreator,
  onOpenImportModal,
  importButtonLabel = 'De Mi Repertorio',
  onOpenShareModal,
  onDeleteGroup,
  trashCount = 0,
  onOpenTrashSummary,
  onResetNavigation,
  onBackToHub,
}: AtrilHeaderProps) {
  const [copiedDevice, setCopiedDevice] = useState(false);
  const handleCopyDeviceId = async () => {
    if (!deviceId) return;
    try {
      await navigator.clipboard.writeText(deviceId);
      setCopiedDevice(true);
      setTimeout(() => setCopiedDevice(false), 1800);
    } catch {
      // ignore
    }
  };
  const showShareButton = session.mode === 'create-group' && canAdmin;
  const showImportButton = Boolean(isAdminActive && onOpenImportModal);
  const isGroupSession = session.mode === 'create-group' || session.mode === 'join-group';
  const groupDisplayName = isGroupSession
    ? formatGroupDisplayName(session.workspaceName) || 'GRUPO'
    : '';
  const displayShortName =
    formatShortPersonName(session.userName) || session.workspaceName;
  const compactImportLabel = showShareButton
    ? 'Imp'
    : importButtonLabel === 'De un Grupo'
      ? 'Grupos'
      : importButtonLabel === 'De Mi Repertorio'
        ? 'Mi Rep.'
        : importButtonLabel;

  return (
    <header className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-2.5 sm:p-3 rounded-2xl mb-3 shadow-lg flex flex-col gap-2 sm:gap-2.5 flex-shrink-0 z-20 sticky top-0 transition-colors">
      {/* Row 1: Brand + Active Group Name + Status Dot + Search & Sync + [Fullscreen, Theme, Exit] Utility Cluster */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 sm:gap-2.5">
        <div className="flex items-center justify-between gap-2 min-w-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={onResetNavigation}
              aria-label="Volver al menú principal de repertorios y géneros"
              title="Volver al menú principal del repertorio"
              className="rounded-xl shadow cursor-pointer transition-transform hover:scale-105 flex-shrink-0 touch-manipulation overflow-hidden"
            >
              <AtrilBrandIcon alt="" className="h-9 w-9 sm:h-10 sm:w-10 rounded-xl" />
            </button>
            <button
              type="button"
              onClick={onResetNavigation}
              className="min-w-0 text-left cursor-pointer touch-manipulation"
              title="Volver al menú principal del repertorio"
            >
              <div className="flex items-center gap-1.5 min-w-0">
                <h1 className="text-base font-bold text-slate-900 dark:text-slate-100 leading-tight shrink-0">
                  ATRIL
                </h1>
                <span
                  role="status"
                  aria-label={isOnline ? 'Conectado' : 'Modo Offline'}
                  title={isOnline ? 'Conectado a internet' : 'Modo Offline'}
                  className={`inline-block w-2.5 h-2.5 rounded-full shrink-0 ${
                    isOnline
                      ? 'bg-emerald-500 shadow-[0_0_6px_rgba(16,185,129,0.75)]'
                      : 'bg-rose-500 shadow-[0_0_6px_rgba(244,63,94,0.75)]'
                  }`}
                />
                {isGroupSession && groupDisplayName && (
                  <span
                    data-testid="active-group-header-name"
                    title={`Grupo activo: ${groupDisplayName}`}
                    className={`inline-flex items-center gap-1 text-[11px] sm:text-xs font-bold px-2 py-0.5 rounded-lg border truncate max-w-[125px] sm:max-w-[260px] ${
                      session.mode === 'create-group'
                        ? 'bg-emerald-50 dark:bg-emerald-950/70 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/70'
                        : 'bg-indigo-50 dark:bg-indigo-950/70 text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800/70'
                    }`}
                  >
                    <Users className="h-3 w-3 shrink-0" />
                    <span className="truncate">{groupDisplayName}</span>
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                <User className="h-3 w-3 shrink-0" />
                <span className="truncate max-w-[130px] sm:max-w-[190px]">
                  {displayShortName}
                </span>
                {isAdminActive ? (
                  <span className="text-[9px] bg-blue-600/15 dark:bg-blue-600/30 text-blue-700 dark:text-blue-300 px-1.5 py-0.5 rounded border border-blue-500/30 ml-0.5 shrink-0 font-bold">
                    <span className="sm:hidden">ADMIN</span>
                    <span className="hidden sm:inline">ADMINISTRADOR</span>
                  </span>
                ) : (
                  <span className="text-[9px] bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 px-1.5 py-0.5 rounded border border-slate-300 dark:border-slate-700 ml-0.5 shrink-0 font-bold">
                    LECTURA
                  </span>
                )}
              </div>
            </button>
          </div>

          {/* Mobile Top-Right Utility Cluster: Fullscreen + Theme + Exit */}
          <div className="flex sm:hidden items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={onToggleFullscreen}
              aria-label={isFullscreen ? 'Salir de pantalla completa' : 'Pantalla completa'}
              title={isFullscreen ? 'Salir de pantalla completa' : 'Pantalla completa'}
              className="bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 w-8 h-8 rounded-xl text-xs transition shadow-sm flex items-center justify-center shrink-0 touch-manipulation"
            >
              {isFullscreen ? (
                <Minimize2 className="h-3.5 w-3.5" />
              ) : (
                <Maximize2 className="h-3.5 w-3.5" />
              )}
            </button>

            <button
              type="button"
              onClick={onToggleTheme}
              aria-label={isDark ? 'Cambiar a tema claro' : 'Cambiar a tema oscuro'}
              title={isDark ? 'Modo Día' : 'Modo Nocturno'}
              className="bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 w-8 h-8 rounded-xl text-xs transition shadow-sm flex items-center justify-center shrink-0 touch-manipulation"
            >
              {isDark ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
            </button>

            <button
              type="button"
              onClick={onBackToHub}
              aria-label="Salir al menú de inicio"
              title="Volver al inicio"
              className="bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 w-8 h-8 rounded-xl text-xs transition shadow-sm flex items-center justify-center shrink-0 touch-manipulation"
            >
              <LogOut className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Search input + Sync Button beside it + Desktop Top-Right Utility Cluster */}
        <div className="flex items-center gap-1.5 sm:gap-2 flex-1 sm:justify-end min-w-0">
          <div className="relative flex-1 w-full min-w-0 sm:max-w-sm">
            <span className="absolute inset-y-0 left-0 flex items-center pl-3 pointer-events-none">
              <Search className="h-3.5 w-3.5 text-slate-400 dark:text-slate-500" />
            </span>
            <input
              id="atril-global-search"
              type="text"
              value={searchTerm}
              onChange={(e) => onSearchChange(e.target.value)}
              autoComplete="off"
              spellCheck={false}
              placeholder="Buscar..."
              aria-label="Buscar canciones por título, ID, género o ritmo"
              className="w-full min-w-0 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl py-1.5 pl-9 pr-4 text-slate-900 dark:text-slate-100 placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-blue-500 transition-all text-xs min-h-[34px] sm:min-h-[36px]"
            />
          </div>

          <button
            type="button"
            onClick={onReload}
            aria-label="Sincronizar con Google Drive"
            title={
              session.mode === 'join-group'
                ? 'Descargar últimos cambios del grupo'
                : 'Sincronizar app y Google Drive'
            }
            className="bg-sky-50 dark:bg-sky-600/20 hover:bg-sky-100 dark:hover:bg-sky-600/40 border border-sky-200 dark:border-sky-500/40 text-sky-700 dark:text-sky-300 w-[34px] h-[34px] sm:w-[36px] sm:h-[36px] rounded-xl text-xs transition shadow-sm font-bold flex items-center justify-center shrink-0 touch-manipulation"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
          </button>

          {isAdminActive && onOpenTrashSummary && (
            <button
              type="button"
              onClick={onOpenTrashSummary}
              aria-label="Papelera y resumen del repertorio"
              title="Papelera y Resumen"
              className="relative bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 w-[34px] h-[34px] sm:w-[36px] sm:h-[36px] rounded-xl text-xs transition shadow-sm flex items-center justify-center shrink-0 touch-manipulation"
            >
              <FileText className="h-3.5 w-3.5" />
              {trashCount > 0 && (
                <span
                  data-testid="trash-badge-count"
                  className="absolute -top-1 -right-1 min-w-[16px] h-[16px] px-1 rounded-full bg-rose-600 text-white text-[9px] font-bold leading-none flex items-center justify-center shadow"
                >
                  {trashCount > 99 ? '99+' : trashCount}
                </span>
              )}
            </button>
          )}

          <div className="hidden sm:flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={onToggleFullscreen}
              aria-label={isFullscreen ? 'Salir de pantalla completa' : 'Pantalla completa'}
              title={isFullscreen ? 'Salir de pantalla completa' : 'Pantalla completa'}
              className="bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 px-2.5 py-1.5 rounded-xl text-xs transition shadow-sm min-h-[36px] flex items-center justify-center shrink-0 touch-manipulation"
            >
              {isFullscreen ? (
                <Minimize2 className="h-3.5 w-3.5" />
              ) : (
                <Maximize2 className="h-3.5 w-3.5" />
              )}
            </button>

            <button
              type="button"
              onClick={onToggleTheme}
              aria-label={isDark ? 'Cambiar a tema claro' : 'Cambiar a tema oscuro'}
              title={isDark ? 'Modo Día' : 'Modo Nocturno'}
              className="bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 px-2.5 py-1.5 rounded-xl text-xs transition shadow-sm min-h-[36px] flex items-center justify-center shrink-0 touch-manipulation"
            >
              {isDark ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
            </button>

            <button
              type="button"
              onClick={onBackToHub}
              aria-label="Salir al menú de inicio"
              title="Volver al inicio"
              className="bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 px-2.5 py-1.5 rounded-xl text-xs transition shadow-sm min-h-[36px] flex items-center justify-center shrink-0 touch-manipulation"
            >
              <LogOut className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Single Compact Action Row across BOTH mobile and desktop */}
      <div className="pt-2 border-t border-slate-100 dark:border-slate-800/80 flex items-center justify-between gap-1 sm:gap-1.5 flex-nowrap">
        <div className="flex items-center gap-1 sm:gap-1.5 flex-nowrap min-w-0 overflow-x-auto no-scrollbar">
          <button
            type="button"
            onClick={onToggleNomenclature}
            className="bg-indigo-50 dark:bg-indigo-600/20 hover:bg-indigo-100 dark:hover:bg-indigo-600/40 border border-indigo-200 dark:border-indigo-500/40 text-indigo-700 dark:text-indigo-300 px-1.5 sm:px-2.5 h-[28px] sm:h-[32px] rounded-xl text-[10.5px] sm:text-xs transition shadow-sm font-bold flex items-center justify-center whitespace-nowrap shrink-0 touch-manipulation"
            title="Cambiar Nomenclatura"
          >
            {useSpanishNomenclature ? 'DO➔C' : 'C➔DO'}
          </button>

          {canAdmin && (
            <button
              type="button"
              onClick={onToggleMusicianView}
              className={`px-1.5 sm:px-2.5 h-[28px] sm:h-[32px] rounded-xl text-[10.5px] sm:text-xs transition shadow-sm font-bold flex items-center gap-1 border whitespace-nowrap shrink-0 ${
                musicianViewMode
                  ? 'bg-amber-100 dark:bg-amber-600/30 border-amber-300 dark:border-amber-500/50 text-amber-800 dark:text-amber-300'
                  : 'bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700'
              }`}
              title="Alternar entre Modo Administrador y Vista Músico sin edición"
            >
              {musicianViewMode ? (
                <EyeOff className="h-3 w-3 sm:h-3.5 sm:w-3.5 shrink-0" />
              ) : (
                <Eye className="h-3 w-3 sm:h-3.5 sm:w-3.5 shrink-0" />
              )}
              <span className="sm:hidden">{musicianViewMode ? 'Músico' : 'Admin'}</span>
              <span className="hidden sm:inline">
                {musicianViewMode ? 'Vista Músico' : 'Modo Administrador'}
              </span>
            </button>
          )}

          {showShareButton && (
            <button
              type="button"
              onClick={onOpenShareModal}
              title="Compartir grupo"
              className="bg-blue-50 dark:bg-blue-600/25 hover:bg-blue-100 dark:hover:bg-blue-600/40 border border-blue-200 dark:border-blue-500/40 text-blue-700 dark:text-blue-200 font-bold text-[10.5px] sm:text-xs px-1.5 sm:px-3 h-[28px] sm:h-[32px] rounded-xl transition shadow-sm flex items-center gap-1 whitespace-nowrap shrink-0"
            >
              <Share2 className="h-3 w-3 sm:h-3.5 sm:w-3.5 shrink-0" />
              <span>Compartir</span>
            </button>
          )}

          {showImportButton && onOpenImportModal && (
            <button
              type="button"
              onClick={onOpenImportModal}
              aria-label={importButtonLabel}
              title="Copiar canciones entre Mi Repertorio y Grupos"
              className="bg-indigo-50 dark:bg-indigo-600/25 hover:bg-indigo-100 dark:hover:bg-indigo-600/40 border border-indigo-200 dark:border-indigo-500/40 text-indigo-700 dark:text-indigo-200 font-bold text-[10.5px] sm:text-xs px-1.5 sm:px-3 h-[28px] sm:h-[32px] rounded-xl transition shadow-sm flex items-center justify-center gap-1 whitespace-nowrap shrink-0"
            >
              <FolderInput className="h-3 w-3 sm:h-3.5 sm:w-3.5 shrink-0" />
              <span className="sm:hidden">{compactImportLabel}</span>
              <span className="hidden sm:inline">{importButtonLabel}</span>
            </button>
          )}

          {showShareButton && onDeleteGroup && (
            <button
              type="button"
              onClick={onDeleteGroup}
              aria-label="Eliminar grupo"
              title="Eliminar este grupo"
              className="bg-rose-50 dark:bg-rose-950/50 hover:bg-rose-100 dark:hover:bg-rose-900/60 border border-rose-200 dark:border-rose-800/60 text-rose-700 dark:text-rose-300 font-bold text-[10.5px] sm:text-xs px-1.5 sm:px-2.5 h-[28px] sm:h-[32px] rounded-xl transition shadow-sm flex items-center justify-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Trash2 className="h-3 w-3 sm:h-3.5 sm:w-3.5 shrink-0" />
              <span className="hidden sm:inline">Eliminar grupo</span>
            </button>
          )}
        </div>

        {session.mode === 'join-group' && deviceId && (
          <button
            type="button"
            onClick={() => void handleCopyDeviceId()}
            title="Copiar código de dispositivo"
            data-testid="guest-device-id-badge"
            className="bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 font-mono text-[10px] sm:text-[11px] font-bold px-2 h-[28px] sm:h-[32px] rounded-xl transition shadow-sm flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
          >
            {copiedDevice ? (
              <>
                <Check className="h-3 w-3 text-emerald-600 shrink-0" />
                <span>Copiado</span>
              </>
            ) : (
              <>
                <Smartphone className="h-3 w-3 shrink-0" />
                <span>{deviceId}</span>
              </>
            )}
          </button>
        )}

        {isAdminActive && (
          <button
            type="button"
            onClick={onOpenCreator}
            className="bg-emerald-600 hover:bg-emerald-500 border border-emerald-500/60 text-white font-bold text-[10.5px] sm:text-xs px-2.5 sm:px-3 h-[28px] sm:h-[32px] rounded-xl transition shadow flex items-center justify-center whitespace-nowrap shrink-0"
          >
            <span>Añadir</span>
          </button>
        )}
      </div>
    </header>
  );
}
