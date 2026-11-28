import { useEffect, useRef, useState } from 'react';
import Sortable from 'sortablejs';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  FolderOpen,
  GripHorizontal,
  Maximize2,
  Mic,
  Minimize2,
  Palette,
  Trash2,
  User,
} from 'lucide-react';
import type { RepertoireItem, Song } from '../types/repertoire';
import { getDisplayKeyAndModalityText } from '../utils/chords';

export const AVAILABLE_MIX_COLORS = [
  'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-900 dark:text-white',
  'bg-blue-50 dark:bg-blue-950/70 border-blue-400 dark:border-blue-600/80 text-slate-900 dark:text-white',
  'bg-emerald-50 dark:bg-emerald-950/70 border-emerald-400 dark:border-emerald-600/80 text-slate-900 dark:text-white',
  'bg-purple-50 dark:bg-purple-950/70 border-purple-400 dark:border-purple-600/80 text-slate-900 dark:text-white',
  'bg-amber-50 dark:bg-amber-950/70 border-amber-400 dark:border-amber-600/80 text-slate-900 dark:text-white',
  'bg-rose-50 dark:bg-rose-950/70 border-rose-400 dark:border-rose-600/80 text-slate-900 dark:text-white',
  'bg-cyan-50 dark:bg-cyan-950/70 border-cyan-400 dark:border-cyan-600/80 text-slate-900 dark:text-white',
  'bg-fuchsia-50 dark:bg-fuchsia-950/70 border-fuchsia-400 dark:border-fuchsia-600/80 text-slate-900 dark:text-white',
];

export const MIX_COLOR_OPTIONS = [
  {
    value: null as string | null,
    label: 'Sin color',
    swatchClass: 'bg-slate-200 dark:bg-slate-700 border-slate-400 dark:border-slate-500',
  },
  {
    value: AVAILABLE_MIX_COLORS[1],
    label: 'Azul',
    swatchClass: 'bg-blue-500 border-blue-400',
  },
  {
    value: AVAILABLE_MIX_COLORS[2],
    label: 'Verde',
    swatchClass: 'bg-emerald-500 border-emerald-400',
  },
  {
    value: AVAILABLE_MIX_COLORS[3],
    label: 'Morado',
    swatchClass: 'bg-purple-500 border-purple-400',
  },
  {
    value: AVAILABLE_MIX_COLORS[4],
    label: 'Ámbar',
    swatchClass: 'bg-amber-400 border-amber-300',
  },
  {
    value: AVAILABLE_MIX_COLORS[5],
    label: 'Rojo',
    swatchClass: 'bg-rose-500 border-rose-400',
  },
  {
    value: AVAILABLE_MIX_COLORS[6],
    label: 'Celeste',
    swatchClass: 'bg-cyan-400 border-cyan-300',
  },
  {
    value: AVAILABLE_MIX_COLORS[7],
    label: 'Fucsia',
    swatchClass: 'bg-fuchsia-500 border-fuchsia-400',
  },
];

interface RepertorioDetailViewProps {
  repId: string;
  repertorio: RepertoireItem;
  songs: Song[];
  showHeaderInRep: boolean;
  onToggleHeaderInRep: () => void;
  isAdminActive: boolean;
  canDeleteRepertorio?: boolean;
  useSpanishNomenclature: boolean;
  onBack: () => void;
  onDeleteRepertorio?: () => void;
  onRenameRepertorio: (name: string) => void;
  onOpenGeneralSingerSelect: () => void;
  onOpenSongSingerSelect: (songId: string, currentSinger: string) => void;
  onAddSongToRep: (songId: string) => void;
  onRemoveSongFromRep: (index: number) => void;
  onSelectColor: (songId: string, colorClass: string | null) => void;
  onReorderRepSongs: (oldIndex: number, newIndex: number) => void;
  onPlaySongAtIndex: (index: number) => void;
}

export function RepertorioDetailView({
  repertorio,
  songs,
  showHeaderInRep,
  onToggleHeaderInRep,
  isAdminActive,
  canDeleteRepertorio = false,
  useSpanishNomenclature,
  onBack,
  onDeleteRepertorio,
  onRenameRepertorio,
  onOpenGeneralSingerSelect,
  onOpenSongSingerSelect,
  onAddSongToRep,
  onRemoveSongFromRep,
  onSelectColor,
  onReorderRepSongs,
  onPlaySongAtIndex,
}: RepertorioDetailViewProps) {
  const [repSearchTerm, setRepSearchTerm] = useState('');
  const [localName, setLocalName] = useState(repertorio.nombre);
  const [openColorPickerIdx, setOpenColorPickerIdx] = useState<number | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const reorderRepRef = useRef(onReorderRepSongs);
  reorderRepRef.current = onReorderRepSongs;

  useEffect(() => {
    setLocalName(repertorio.nombre);
    setOpenColorPickerIdx(null);
  }, [repertorio.nombre, repertorio.id]);

  useEffect(() => {
    if (openColorPickerIdx === null) return;
    const handleOutside = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('[data-color-picker-container="true"]')) return;
      setOpenColorPickerIdx(null);
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [openColorPickerIdx]);

  useEffect(() => {
    if (!listRef.current || !isAdminActive) return;
    const sortable = Sortable.create(listRef.current, {
      handle: '.drag-handle',
      filter: 'button, input, a, select',
      preventOnFilter: false,
      delay: 140,
      delayOnTouchOnly: true,
      touchStartThreshold: 5,
      animation: 150,
      onEnd: (evt) => {
        if (
          evt.oldIndex !== undefined &&
          evt.newIndex !== undefined &&
          evt.oldIndex !== evt.newIndex
        ) {
          reorderRepRef.current(evt.oldIndex, evt.newIndex);
        }
      },
    });
    return () => sortable.destroy();
  }, [isAdminActive, repertorio.canciones.length]);

  const availableMatches = repSearchTerm.trim()
    ? songs
        .filter((s) => {
          const q = repSearchTerm.toLowerCase();
          return (
            s.titulo.toLowerCase().includes(q) ||
            String(s.id).toLowerCase().includes(q)
          );
        })
        .slice(0, 8)
    : [];

  return (
    <div className="h-full flex flex-col space-y-2">
      <div className="flex items-center justify-between flex-shrink-0 gap-2">
        <button
          type="button"
          onClick={onBack}
          className="text-xs text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white inline-flex items-center gap-1 underline cursor-pointer touch-manipulation"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>Inicio</span>
        </button>

        <div className="flex items-center gap-2">
          {isAdminActive && canDeleteRepertorio && onDeleteRepertorio && (
            <button
              type="button"
              onClick={onDeleteRepertorio}
              aria-label={`Eliminar repertorio ${repertorio.nombre}`}
              title="Eliminar repertorio"
              className="bg-rose-50 dark:bg-rose-950/50 hover:bg-rose-100 dark:hover:bg-rose-900/70 border border-rose-200 dark:border-rose-800/60 text-rose-700 dark:text-rose-300 font-bold text-xs px-2.5 py-1.5 rounded-xl shadow-sm flex items-center gap-1 transition cursor-pointer touch-manipulation"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Eliminar</span>
            </button>
          )}

          <button
            type="button"
            onClick={onToggleHeaderInRep}
            className="bg-emerald-600 hover:bg-emerald-500 border border-emerald-500/60 text-white font-bold text-xs px-3 py-1.5 rounded-xl shadow flex items-center gap-1.5 transition cursor-pointer touch-manipulation"
          >
            {showHeaderInRep ? (
              <Minimize2 className="h-3.5 w-3.5" />
            ) : (
              <Maximize2 className="h-3.5 w-3.5" />
            )}
            <span>{showHeaderInRep ? 'Pantalla Completa' : 'Ver Controles'}</span>
          </button>
        </div>
      </div>

      {showHeaderInRep && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-2.5 sm:p-3 rounded-2xl flex flex-col gap-2 flex-shrink-0 shadow-md">
          <div className="flex items-center justify-between">
            {isAdminActive ? (
              <input
                type="text"
                value={localName}
                onChange={(e) => setLocalName(e.target.value.toUpperCase())}
                onBlur={() => {
                  const clean = localName.trim().toUpperCase();
                  if (clean && clean !== repertorio.nombre) {
                    onRenameRepertorio(clean);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.currentTarget.blur();
                  }
                }}
                aria-label="Nombre del repertorio"
                className="bg-transparent border-b border-dashed border-slate-300 dark:border-slate-700 focus:border-emerald-500 focus:outline-none text-xs sm:text-sm font-bold text-slate-900 dark:text-white px-1 py-0.5 uppercase w-full"
              />
            ) : (
              <span className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white px-1 uppercase">
                {repertorio.nombre}
              </span>
            )}
          </div>

          <div className="flex items-center justify-between gap-2 bg-slate-50 dark:bg-slate-950 p-2 rounded-xl border border-slate-200 dark:border-slate-800">
            <div className="flex items-center gap-2 w-full">
              <span className="text-[10px] font-bold text-indigo-600 dark:text-indigo-400 uppercase whitespace-nowrap inline-flex items-center gap-1">
                <Mic className="h-3 w-3" />
                <span>Cantante:</span>
              </span>
              {isAdminActive ? (
                <button
                  type="button"
                  onClick={onOpenGeneralSingerSelect}
                  className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-indigo-500/60 rounded-lg px-2.5 py-1 text-xs text-slate-800 dark:text-slate-200 flex justify-between items-center flex-1 max-w-[210px] hover:bg-slate-100 dark:hover:bg-slate-800 transition shadow-sm"
                >
                  <span className="truncate">{repertorio.cantante || '(Original)'}</span>
                  <ChevronDown className="h-3 w-3 ml-1 text-slate-400 shrink-0" />
                </button>
              ) : (
                <span className="text-xs text-slate-900 dark:text-white font-bold">
                  {repertorio.cantante || 'Ninguno'}
                </span>
              )}
            </div>
          </div>

          {isAdminActive && (
            <div className="relative z-20">
              <input
                type="text"
                value={repSearchTerm}
                onChange={(e) => setRepSearchTerm(e.target.value)}
                placeholder="Añadir por ID o Título..."
                aria-label="Buscar canción para añadir al repertorio"
                className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl py-1.5 pl-3 pr-8 text-xs text-slate-900 dark:text-slate-200 focus:outline-none focus:border-emerald-500"
              />
              {repSearchTerm && (
                <div className="absolute z-[60] left-0 right-0 mt-1 bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl max-h-48 overflow-y-auto shadow-2xl">
                  {availableMatches.length === 0 ? (
                    <div className="p-2.5 text-xs text-slate-500">
                      Sin coincidencias en el cancionero.
                    </div>
                  ) : (
                    availableMatches.map((s) => (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => {
                          onAddSongToRep(s.id);
                          setRepSearchTerm('');
                        }}
                        className="w-full text-left p-2 hover:bg-slate-100 dark:hover:bg-slate-900 border-b border-slate-100 dark:border-slate-900/50 flex justify-between items-center text-xs text-slate-900 dark:text-slate-100 transition"
                      >
                        <span className="truncate">
                          <span className="text-emerald-600 dark:text-emerald-400 font-mono mr-1.5">
                            #{s.id}
                          </span>
                          {s.titulo}
                        </span>
                        <span className="text-[10px] text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/60 px-2 py-0.5 rounded border border-emerald-200 dark:border-emerald-800/50 shrink-0 ml-2 font-bold">
                          + Añadir
                        </span>
                      </button>
                    ))
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {!repertorio.canciones || repertorio.canciones.length === 0 ? (
        <div className="flex-1 flex items-center justify-center text-slate-500 text-xs flex-col gap-2">
          <FolderOpen className="h-8 w-8 opacity-40" />
          <span>No hay canciones en este repertorio.</span>
        </div>
      ) : (
        <div ref={listRef} className="flex-1 overflow-y-auto space-y-1.5 pr-1 pb-24">
          {repertorio.canciones.map((songId, idx) => {
            const song = songs.find((s) => String(s.id) === String(songId));
            const savedColor = repertorio.colores?.[songId];
            // Support legacy dark-only mix color strings gracefully while defaulting to adaptive AVAILABLE_MIX_COLORS
            const colorClass =
              savedColor && savedColor.includes('dark:')
                ? savedColor
                : AVAILABLE_MIX_COLORS[0];
            const effectiveSinger =
              (repertorio.cantantesCanciones && repertorio.cantantesCanciones[songId]) ||
              repertorio.cantante ||
              '';
            const origDisplay = song
              ? getDisplayKeyAndModalityText(
                  song.tonoOriginal,
                  song.modalidad,
                  useSpanishNomenclature
                )
              : 'C';
            const singerKeyRaw =
              song && effectiveSinger
                ? song.tonosCantantes?.[effectiveSinger.toUpperCase()]
                : undefined;
            const singerDisplay =
              song && singerKeyRaw
                ? getDisplayKeyAndModalityText(
                    singerKeyRaw,
                    song.modalidad,
                    useSpanishNomenclature
                  )
                : null;
            const isColorPickerOpen = openColorPickerIdx === idx;
            const openUpwards =
              repertorio.canciones.length > 2 && idx >= repertorio.canciones.length - 2;

            return (
              <div
                key={`${songId}_${idx}`}
                className={`p-2 sm:p-2.5 border rounded-xl flex items-center justify-between shadow-sm gap-2 transition-all relative ${
                  isColorPickerOpen ? 'z-30' : 'z-0'
                } ${colorClass}`}
              >
                <div className="flex items-center gap-2 flex-1 min-w-0">
                  {isAdminActive && (
                    <span
                      className="text-slate-400 dark:text-slate-500 hover:text-slate-700 dark:hover:text-slate-300 cursor-grab drag-handle active:cursor-grabbing px-1 flex-shrink-0"
                      title="Arrastrar para cambiar orden"
                    >
                      <GripHorizontal className="h-4 w-4" />
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => onPlaySongAtIndex(idx)}
                    className="flex items-center gap-2 flex-1 min-w-0 text-left group cursor-pointer touch-manipulation"
                  >
                    <span className="text-[11px] font-mono font-bold text-slate-500 dark:text-slate-400 w-5 shrink-0">
                      {idx + 1}.
                    </span>
                    <span className="bg-blue-50 dark:bg-blue-950 text-blue-700 dark:text-blue-400 font-mono text-[9px] px-1.5 py-0.5 rounded border border-blue-200 dark:border-blue-800/70 shrink-0 font-bold">
                      #{songId}
                    </span>
                    <div className="min-w-0 flex-1">
                      <h4 className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white group-hover:text-emerald-700 dark:group-hover:text-emerald-300 transition truncate uppercase">
                        {song ? song.titulo : `Canción ${songId}`}
                      </h4>
                      <div className="text-[10px] text-slate-500 dark:text-slate-400 flex items-center gap-1 flex-wrap">
                        {isAdminActive ? (
                          <>
                            <span>
                              Orig: <strong className="text-blue-600 dark:text-blue-400">{origDisplay}</strong>
                            </span>
                            {singerDisplay && (
                              <span className="inline-flex items-center gap-0.5">
                                <ArrowRight className="h-2.5 w-2.5 text-slate-400" />
                                <Mic className="h-2.5 w-2.5 text-indigo-500 dark:text-indigo-400" />
                                <strong className="text-indigo-600 dark:text-indigo-300">{singerDisplay}</strong>
                              </span>
                            )}
                          </>
                        ) : (
                          <span>
                            Tono:{' '}
                            <strong className="text-amber-700 dark:text-amber-400 text-xs font-bold ml-0.5">
                              {singerDisplay || origDisplay}
                            </strong>
                          </span>
                        )}
                      </div>
                    </div>
                  </button>
                </div>

                <div className="flex items-center gap-1 flex-shrink-0">
                  {isAdminActive && (
                    <div className="relative" data-color-picker-container="true">
                      <button
                        type="button"
                        onClick={() =>
                          setOpenColorPickerIdx((cur) => (cur === idx ? null : idx))
                        }
                        aria-label={`Elegir color de mix para ${song?.titulo || songId}`}
                        aria-expanded={isColorPickerOpen}
                        title="Elegir color de mix"
                        className={`p-1.5 transition rounded-lg cursor-pointer touch-manipulation ${
                          isColorPickerOpen
                            ? 'bg-emerald-100 dark:bg-emerald-900/60 text-emerald-700 dark:text-emerald-300'
                            : 'text-slate-500 dark:text-slate-400 hover:text-emerald-600 dark:hover:text-emerald-400 hover:bg-slate-200/60 dark:hover:bg-slate-800/70'
                        }`}
                      >
                        <Palette className="h-3.5 w-3.5" />
                      </button>

                      {isColorPickerOpen && (
                        <div
                          className={`absolute right-0 ${
                            openUpwards ? 'bottom-full mb-1.5' : 'top-full mt-1.5'
                          } z-50 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 p-2 shadow-2xl w-[156px]`}
                        >
                          <div className="grid grid-cols-4 gap-1.5">
                            {MIX_COLOR_OPTIONS.map((opt) => {
                              const isSelected =
                                opt.value === null
                                  ? !savedColor || savedColor === AVAILABLE_MIX_COLORS[0]
                                  : savedColor === opt.value;
                              return (
                                <button
                                  key={opt.label}
                                  type="button"
                                  onClick={() => {
                                    onSelectColor(songId, opt.value);
                                    setOpenColorPickerIdx(null);
                                  }}
                                  aria-label={`Color ${opt.label} para ${song?.titulo || songId}`}
                                  title={opt.label}
                                  className={`w-7 h-7 rounded-full border-2 flex items-center justify-center transition-transform hover:scale-105 cursor-pointer touch-manipulation ${
                                    opt.swatchClass
                                  } ${
                                    isSelected
                                      ? 'ring-2 ring-offset-1 ring-slate-900 dark:ring-white dark:ring-offset-slate-900'
                                      : ''
                                  }`}
                                >
                                  {isSelected && (
                                    <Check
                                      className={`h-3.5 w-3.5 ${
                                        opt.value === null
                                          ? 'text-slate-700 dark:text-slate-100'
                                          : 'text-white drop-shadow'
                                      }`}
                                    />
                                  )}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  <div className="flex items-center gap-1 bg-slate-100 dark:bg-slate-950 px-1.5 py-0.5 rounded-lg border border-slate-200 dark:border-slate-800">
                    <User className="h-2.5 w-2.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
                    {isAdminActive ? (
                      <button
                        type="button"
                        onClick={() => onOpenSongSingerSelect(songId, effectiveSinger)}
                        className="bg-transparent text-[10px] font-bold text-slate-800 dark:text-slate-200 w-14 sm:w-20 flex justify-between items-center text-left hover:bg-slate-200 dark:hover:bg-slate-800 px-1 py-0.5 rounded cursor-pointer touch-manipulation"
                      >
                        <span className="truncate">{effectiveSinger || 'Gen'}</span>
                        <ChevronDown className="h-2.5 w-2.5 text-slate-400 shrink-0" />
                      </button>
                    ) : (
                      <span className="text-[10px] font-bold text-slate-700 dark:text-slate-300 w-14 sm:w-20 truncate">
                        {effectiveSinger || 'Gen'}
                      </span>
                    )}
                  </div>

                  {isAdminActive && (
                    <button
                      type="button"
                      onClick={() => onRemoveSongFromRep(idx)}
                      aria-label={`Quitar ${song?.titulo || songId} del repertorio`}
                      className="p-1.5 bg-rose-50 dark:bg-rose-900/30 hover:bg-rose-100 dark:hover:bg-rose-800 text-rose-600 dark:text-rose-300 rounded-lg text-xs transition border border-rose-200 dark:border-transparent cursor-pointer touch-manipulation"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
