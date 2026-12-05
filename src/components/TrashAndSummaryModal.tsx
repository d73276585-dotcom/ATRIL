import { useEffect, useMemo, useState } from 'react';
import {
  BarChart3,
  Clock,
  Disc,
  FileText,
  FolderOpen,
  Music,
  RefreshCw,
  RotateCcw,
  ShieldBan,
  Tags,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import type {
  AtrilDeletedSongBackup,
  RepertoriosMap,
  Song,
} from '../types/repertoire';
import { formatGroupDisplayName } from '../utils/activation';

interface TrashAndSummaryModalProps {
  isOpen: boolean;
  workspaceName: string;
  isGroup: boolean;
  isSyncing: boolean;
  isOnline: boolean;
  lastSyncedAt?: string | null;
  songs: Song[];
  repertorios: RepertoriosMap;
  trash: AtrilDeletedSongBackup[];
  joinedCount: number;
  blockedCount: number;
  onRestoreSong: (item: AtrilDeletedSongBackup) => Promise<void> | void;
  onPermanentDeleteSong: (item: AtrilDeletedSongBackup) => Promise<void> | void;
  onSyncNow: () => void;
  onClose: () => void;
}

function formatReadableDate(iso?: string | null): string {
  if (!iso) return 'Aún no sincronizado con Google Drive';
  try {
    return new Date(iso).toLocaleDateString('es-BO', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

export function TrashAndSummaryModal({
  isOpen,
  workspaceName,
  isGroup,
  isSyncing,
  isOnline,
  lastSyncedAt,
  songs,
  repertorios,
  trash,
  joinedCount,
  blockedCount,
  onRestoreSong,
  onPermanentDeleteSong,
  onSyncNow,
  onClose,
}: TrashAndSummaryModalProps) {
  const [activeTab, setActiveTab] = useState<'papelera' | 'resumen'>('papelera');

  useEffect(() => {
    if (isOpen) {
      setActiveTab('papelera');
    }
  }, [isOpen]);

  const stats = useMemo(() => {
    const genreSet = new Set<string>();
    const rhythmSet = new Set<string>();
    for (const s of songs) {
      if (s.genero?.trim()) genreSet.add(s.genero.trim().toUpperCase());
      if (s.ritmo?.trim()) rhythmSet.add(s.ritmo.trim().toUpperCase());
    }
    return {
      songsCount: songs.length,
      genresCount: genreSet.size,
      rhythmsCount: rhythmSet.size,
      repertoiresCount: Object.keys(repertorios || {}).length,
      trashCount: trash.length,
    };
  }, [songs, repertorios, trash]);

  if (!isOpen) return null;

  const displayWorkspaceTitle = isGroup
    ? formatGroupDisplayName(workspaceName) || 'GRUPO'
    : workspaceName || 'Mi Repertorio';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="trash-summary-modal-title"
    >
      <div className="w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-4 sm:px-6 py-4 border-b border-slate-200 dark:border-slate-800 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 shrink-0">
              <FileText className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h2
                id="trash-summary-modal-title"
                className="text-base font-bold text-slate-900 dark:text-slate-100 truncate"
              >
                Papelera y Resumen
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 truncate uppercase font-medium">
                {displayWorkspaceTitle}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar Papelera y Resumen"
            className="flex h-9 w-9 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0 transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Two Tabs: Papelera / Resumen */}
        <div className="px-4 sm:px-6 pt-3 pb-2 border-b border-slate-100 dark:border-slate-800/80 flex items-center gap-2 shrink-0 bg-slate-50/70 dark:bg-slate-950/40">
          <button
            type="button"
            onClick={() => setActiveTab('papelera')}
            className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold transition-colors ${
              activeTab === 'papelera'
                ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 shadow-sm'
                : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>Papelera ({trash.length})</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('resumen')}
            className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold transition-colors ${
              activeTab === 'resumen'
                ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 shadow-sm'
                : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <BarChart3 className="h-3.5 w-3.5" />
            <span>Resumen</span>
          </button>
        </div>

        {/* Tab Body */}
        <div className="overflow-y-auto p-4 sm:p-6 flex-1">
          {activeTab === 'papelera' ? (
            trash.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-8 text-center space-y-2">
                <Trash2 className="h-8 w-8 mx-auto text-slate-400" />
                <p className="text-sm font-bold text-slate-800 dark:text-slate-200">
                  La papelera está vacía
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400 max-w-sm mx-auto">
                  Cuando elimines una canción de este repertorio, se guardará aquí para que puedas
                  restaurarla o borrarla definitivamente.
                </p>
              </div>
            ) : (
              <div className="space-y-2.5">
                {trash.map((item, idx) => (
                  <div
                    key={`${item.id}-${item.deletedAt || ''}-${idx}`}
                    className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="text-sm font-bold text-slate-900 dark:text-slate-100 truncate">
                          {item.titulo}
                        </span>
                        <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-indigo-50 dark:bg-indigo-950/70 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800/60 shrink-0">
                          {item.tonoOriginal} {item.modalidad}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span className="font-semibold">
                          {item.genero} • {item.ritmo}
                        </span>
                        {item.deletedAt && (
                          <span>• Eliminada: {formatReadableDate(item.deletedAt)}</span>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0 flex-wrap">
                      <button
                        type="button"
                        onClick={() => void onRestoreSong(item)}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 px-3 py-1.5 text-xs font-bold text-white transition-colors shadow-xs"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        <span>Restaurar al repertorio</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => void onPermanentDeleteSong(item)}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-rose-50 dark:bg-rose-950/60 hover:bg-rose-100 dark:hover:bg-rose-900/60 border border-rose-200 dark:border-rose-800/60 px-3 py-1.5 text-xs font-bold text-rose-700 dark:text-rose-300 transition-colors"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        <span>Eliminar definitivamente</span>
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )
          ) : (
            <div className="space-y-4">
              {/* Summary Metric Grid */}
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3.5">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-500 dark:text-slate-400">
                    <Music className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                    <span>Canciones activas</span>
                  </div>
                  <p className="mt-1.5 text-2xl font-bold text-slate-900 dark:text-slate-100">
                    {stats.songsCount}
                  </p>
                </div>

                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3.5">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-500 dark:text-slate-400">
                    <Tags className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />
                    <span>Géneros musicales</span>
                  </div>
                  <p className="mt-1.5 text-2xl font-bold text-slate-900 dark:text-slate-100">
                    {stats.genresCount}
                  </p>
                </div>

                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3.5">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-500 dark:text-slate-400">
                    <Disc className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                    <span>Ritmos / estilos</span>
                  </div>
                  <p className="mt-1.5 text-2xl font-bold text-slate-900 dark:text-slate-100">
                    {stats.rhythmsCount}
                  </p>
                </div>

                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3.5">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-500 dark:text-slate-400">
                    <FolderOpen className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
                    <span>Repertorios</span>
                  </div>
                  <p className="mt-1.5 text-2xl font-bold text-slate-900 dark:text-slate-100">
                    {stats.repertoiresCount}
                  </p>
                </div>

                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3.5">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-500 dark:text-slate-400">
                    <Trash2 className="h-3.5 w-3.5 text-rose-600 dark:text-rose-400" />
                    <span>En papelera</span>
                  </div>
                  <p className="mt-1.5 text-2xl font-bold text-slate-900 dark:text-slate-100">
                    {stats.trashCount}
                  </p>
                </div>

                {isGroup && (
                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3.5">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-500 dark:text-slate-400">
                      <Users className="h-3.5 w-3.5 text-sky-600 dark:text-sky-400" />
                      <span>Integrantes</span>
                    </div>
                    <div className="mt-1.5 flex items-baseline gap-2">
                      <span className="text-2xl font-bold text-slate-900 dark:text-slate-100">
                        {joinedCount}
                      </span>
                      {blockedCount > 0 && (
                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-rose-600 dark:text-rose-400">
                          <ShieldBan className="h-3 w-3" />
                          {blockedCount} bloqueados
                        </span>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* Google Drive Sync Card */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800 dark:text-slate-200">
                    <Clock className="h-4 w-4 text-sky-600 dark:text-sky-400 shrink-0" />
                    <span>Última sincronización con Google Drive</span>
                  </div>
                  <p className="text-xs text-slate-600 dark:text-slate-400">
                    {formatReadableDate(lastSyncedAt)}
                  </p>
                  <span
                    className={`inline-block text-[11px] font-semibold ${
                      isOnline
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-amber-600 dark:text-amber-400'
                    }`}
                  >
                    {isOnline ? 'Conexión disponible' : 'Modo sin conexión (guardado en el equipo)'}
                  </span>
                </div>

                <button
                  type="button"
                  disabled={isSyncing}
                  onClick={onSyncNow}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-sky-600 hover:bg-sky-500 px-4 py-2 text-xs font-bold text-white transition-colors shadow shrink-0 disabled:opacity-60"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
                  <span>{isSyncing ? 'Sincronizando...' : 'Sincronizar ahora'}</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
