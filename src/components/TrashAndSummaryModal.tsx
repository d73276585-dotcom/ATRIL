import { useEffect, useMemo, useState } from 'react';
import {
  BarChart3,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Disc,
  FileText,
  FolderOpen,
  Music,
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
import { sortSongsCorrelative } from '../utils/correlativeOrder';

interface TrashAndSummaryModalProps {
  isOpen: boolean;
  workspaceName: string;
  isGroup: boolean;
  songs: Song[];
  repertorios: RepertoriosMap;
  trash: AtrilDeletedSongBackup[];
  joinedCount: number;
  blockedCount: number;
  onRestoreSong: (item: AtrilDeletedSongBackup) => Promise<void> | void;
  onPermanentDeleteSong: (item: AtrilDeletedSongBackup) => Promise<void> | void;
  onSelectSong?: (song: Song) => void;
  onClose: () => void;
}

function formatReadableDate(iso?: string | null): string {
  if (!iso) return '';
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
  songs,
  repertorios,
  trash,
  joinedCount,
  blockedCount,
  onRestoreSong,
  onPermanentDeleteSong,
  onSelectSong,
  onClose,
}: TrashAndSummaryModalProps) {
  const [activeTab, setActiveTab] = useState<'papelera' | 'resumen'>('papelera');
  const [showActiveSongs, setShowActiveSongs] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setActiveTab('papelera');
      setShowActiveSongs(false);
    }
  }, [isOpen]);

  useEffect(() => {
    if (activeTab !== 'resumen') {
      setShowActiveSongs(false);
    }
  }, [activeTab]);

  const orderedActiveSongs = useMemo(() => sortSongsCorrelative(songs), [songs]);

  const repertoiresBySongId = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const rep of Object.values(repertorios || {})) {
      if (!rep || !Array.isArray(rep.canciones) || rep.canciones.length === 0) continue;
      const repLabel = (rep.nombre || rep.id || '').trim();
      if (!repLabel) continue;
      for (const rawSongId of rep.canciones) {
        const sid = String(rawSongId).trim();
        if (!sid) continue;
        const list = map.get(sid) ?? [];
        if (!list.includes(repLabel)) {
          list.push(repLabel);
        }
        map.set(sid, list);
      }
    }
    return map;
  }, [repertorios]);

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
            className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0 transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Two Tabs: Papelera / Resumen */}
        <div className="px-4 sm:px-6 pt-3 pb-2 border-b border-slate-100 dark:border-slate-800/80 flex items-center gap-2 shrink-0 bg-slate-50/70 dark:bg-slate-950/40">
          <button
            type="button"
            onClick={() => setActiveTab('papelera')}
            className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 min-h-[40px] text-xs font-bold transition-colors whitespace-nowrap shrink-0 ${
              activeTab === 'papelera'
                ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 shadow-sm'
                : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span className="tabular-nums">Papelera ({trash.length})</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('resumen')}
            className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 min-h-[40px] text-xs font-bold transition-colors whitespace-nowrap shrink-0 ${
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
                        <span className="text-[11px] font-semibold text-indigo-700 dark:text-indigo-300 shrink-0">
                          {item.tonoOriginal} {item.modalidad}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span className="font-semibold">
                          {item.genero} · {item.ritmo}
                        </span>
                        {item.deletedAt && (
                          <span>· Eliminada: {formatReadableDate(item.deletedAt)}</span>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0 flex-wrap">
                      <button
                        type="button"
                        onClick={() => void onRestoreSong(item)}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 px-3 py-2 text-xs font-bold text-white transition-colors shadow-xs"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        <span>Restaurar al repertorio</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => void onPermanentDeleteSong(item)}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-rose-50 dark:bg-rose-950/60 hover:bg-rose-100 dark:hover:bg-rose-900/60 border border-rose-200 dark:border-rose-800/60 px-3 py-2 text-xs font-bold text-rose-700 dark:text-rose-300 transition-colors"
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
                <button
                  type="button"
                  onClick={() => setShowActiveSongs((prev) => !prev)}
                  aria-expanded={showActiveSongs}
                  aria-controls="active-songs-summary-list"
                  className={`text-left rounded-xl border p-3.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
                    showActiveSongs
                      ? 'border-blue-500 dark:border-blue-400 bg-blue-50/70 dark:bg-blue-950/40'
                      : 'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 hover:border-blue-400 dark:hover:border-blue-500 hover:bg-blue-50/40 dark:hover:bg-slate-900'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1.5 text-xs font-semibold text-slate-600 dark:text-slate-300">
                    <span className="inline-flex items-center gap-1.5 min-w-0">
                      <Music className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
                      <span className="truncate">Canciones activas</span>
                    </span>
                    {showActiveSongs ? (
                      <ChevronUp className="h-4 w-4 text-blue-600 dark:text-blue-400 shrink-0" />
                    ) : (
                      <ChevronDown className="h-4 w-4 text-slate-400 dark:text-slate-500 shrink-0" />
                    )}
                  </div>
                  <div className="mt-1.5 flex items-baseline justify-between gap-2">
                    <span className="text-2xl font-bold tabular-nums text-slate-900 dark:text-slate-100">
                      {stats.songsCount}
                    </span>
                    <span className="text-[11px] font-semibold text-blue-600 dark:text-blue-400 whitespace-nowrap">
                      {showActiveSongs ? 'Ocultar lista' : 'Ver lista'}
                    </span>
                  </div>
                </button>

                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3.5">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-500 dark:text-slate-400">
                    <Tags className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
                    <span>Géneros musicales</span>
                  </div>
                  <p className="mt-1.5 text-2xl font-bold tabular-nums text-slate-900 dark:text-slate-100">
                    {stats.genresCount}
                  </p>
                </div>

                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3.5">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-500 dark:text-slate-400">
                    <Disc className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                    <span>Ritmos / estilos</span>
                  </div>
                  <p className="mt-1.5 text-2xl font-bold tabular-nums text-slate-900 dark:text-slate-100">
                    {stats.rhythmsCount}
                  </p>
                </div>

                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3.5">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-500 dark:text-slate-400">
                    <FolderOpen className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                    <span>Repertorios</span>
                  </div>
                  <p className="mt-1.5 text-2xl font-bold tabular-nums text-slate-900 dark:text-slate-100">
                    {stats.repertoiresCount}
                  </p>
                </div>

                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3.5">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-500 dark:text-slate-400">
                    <Trash2 className="h-3.5 w-3.5 text-rose-600 dark:text-rose-400 shrink-0" />
                    <span>En papelera</span>
                  </div>
                  <p className="mt-1.5 text-2xl font-bold tabular-nums text-slate-900 dark:text-slate-100">
                    {stats.trashCount}
                  </p>
                </div>

                {isGroup && (
                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3.5">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-500 dark:text-slate-400">
                      <Users className="h-3.5 w-3.5 text-sky-600 dark:text-sky-400 shrink-0" />
                      <span>Integrantes</span>
                    </div>
                    <div className="mt-1.5 flex items-baseline gap-2">
                      <span className="text-2xl font-bold tabular-nums text-slate-900 dark:text-slate-100">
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

              {/* Expandable Active Songs List */}
              {showActiveSongs && (
                <section
                  id="active-songs-summary-list"
                  aria-label="Lista de canciones activas"
                  className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 overflow-hidden"
                >
                  <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-slate-200 dark:border-slate-800">
                    <h3 className="text-xs font-bold text-slate-800 dark:text-slate-200">
                      Lista de canciones activas
                    </h3>
                    <span className="text-xs font-semibold tabular-nums text-slate-500 dark:text-slate-400">
                      {orderedActiveSongs.length}{' '}
                      {orderedActiveSongs.length === 1 ? 'canción' : 'canciones'}
                    </span>
                  </div>

                  {orderedActiveSongs.length === 0 ? (
                    <p className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
                      Aún no hay canciones activas en este espacio.
                    </p>
                  ) : (
                    <div className="max-h-72 overflow-y-auto divide-y divide-slate-200/80 dark:divide-slate-800/80">
                      {orderedActiveSongs.map((song, idx) => {
                        const songRepertoires = repertoiresBySongId.get(String(song.id)) ?? [];
                        const rowContent = (
                          <>
                            <div className="min-w-0 flex-1 space-y-0.5">
                              <div className="flex items-baseline gap-2 min-w-0">
                                <span className="text-xs font-mono tabular-nums text-slate-400 dark:text-slate-500 shrink-0">
                                  {song.orden || idx + 1}.
                                </span>
                                <span className="text-sm font-bold text-slate-900 dark:text-slate-100 truncate">
                                  {song.titulo}
                                </span>
                              </div>
                              <div className="pl-5 text-xs text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                                <span className="font-semibold text-blue-700 dark:text-blue-400">
                                  {song.tonoOriginal} {song.modalidad}
                                </span>
                                <span aria-hidden="true">·</span>
                                <span>{song.genero}</span>
                                <span aria-hidden="true">·</span>
                                <span>{song.ritmo}</span>
                                {songRepertoires.length > 0 && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span className="text-slate-600 dark:text-slate-300">
                                      En: {songRepertoires.join(', ')}
                                    </span>
                                  </>
                                )}
                              </div>
                            </div>
                            {onSelectSong && (
                              <ChevronRight className="h-4 w-4 text-slate-400 dark:text-slate-500 shrink-0" />
                            )}
                          </>
                        );

                        return onSelectSong ? (
                          <button
                            key={song.id}
                            type="button"
                            onClick={() => onSelectSong(song)}
                            className="w-full text-left px-4 py-3 min-h-[52px] flex items-center justify-between gap-3 hover:bg-slate-100 dark:hover:bg-slate-900 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-500"
                          >
                            {rowContent}
                          </button>
                        ) : (
                          <div
                            key={song.id}
                            className="px-4 py-3 min-h-[52px] flex items-center justify-between gap-3"
                          >
                            {rowContent}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
