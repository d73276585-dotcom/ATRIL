import { useEffect, useRef } from 'react';
import Sortable from 'sortablejs';
import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  GripHorizontal,
  Guitar,
  ListChecks,
  Mic,
  Plus,
  X,
} from 'lucide-react';
import type { AtrilView, RepertoriosMap, Song } from '../types/repertoire';
import { getDisplayKeyAndModalityText } from '../utils/chords';
import { sortRepertoireEntries } from '../utils/correlativeOrder';

interface AtrilHomeViewProps {
  currentView: Extract<AtrilView, 'generos' | 'ritmos_genero' | 'lista_genero'>;
  searchTerm: string;
  onClearSearch: () => void;
  songs: Song[];
  filteredSongs: Song[];
  repertorios: RepertoriosMap;
  globalActiveSinger: string;
  availableSingers: string[];
  onOpenGlobalSingerSelect: () => void;
  onDeleteSinger: (singerName: string) => void;
  onOpenRepertorio: (repKey: string) => void;
  onAddRepertorio: () => void;
  generosList: string[];
  activeGenero: string;
  onSelectGenero: (genero: string) => void;
  ritmosOfActiveGenero: string[];
  activeRitmo: string;
  onSelectRitmo: (ritmo: string) => void;
  songsInActiveRitmo: Song[];
  onPlayFromSearch: (song: Song) => void;
  onPlayFromGenre: (song: Song) => void;
  onBack: () => void;
  isAdminActive: boolean;
  useSpanishNomenclature: boolean;
  onReorderRitmos: (oldIndex: number, newIndex: number) => void;
  onReorderSongsSubset: (
    context: 'lista_genero' | 'busqueda',
    oldIndex: number,
    newIndex: number
  ) => void;
}

export function AtrilHomeView({
  currentView,
  searchTerm,
  onClearSearch,
  songs,
  filteredSongs,
  repertorios,
  globalActiveSinger,
  availableSingers,
  onOpenGlobalSingerSelect,
  onDeleteSinger,
  onOpenRepertorio,
  onAddRepertorio,
  generosList,
  activeGenero,
  onSelectGenero,
  ritmosOfActiveGenero,
  activeRitmo,
  onSelectRitmo,
  songsInActiveRitmo,
  onPlayFromSearch,
  onPlayFromGenre,
  onBack,
  isAdminActive,
  useSpanishNomenclature,
  onReorderRitmos,
  onReorderSongsSubset,
}: AtrilHomeViewProps) {
  const searchListRef = useRef<HTMLDivElement | null>(null);
  const ritmosGridRef = useRef<HTMLDivElement | null>(null);
  const genreSongsListRef = useRef<HTMLDivElement | null>(null);
  const reorderRitmosRef = useRef(onReorderRitmos);
  const reorderSongsRef = useRef(onReorderSongsSubset);
  reorderRitmosRef.current = onReorderRitmos;
  reorderSongsRef.current = onReorderSongsSubset;

  useEffect(() => {
    if (!searchTerm || !searchListRef.current || !isAdminActive) return;
    const sortable = Sortable.create(searchListRef.current, {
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
          reorderSongsRef.current('busqueda', evt.oldIndex, evt.newIndex);
        }
      },
    });
    return () => sortable.destroy();
  }, [searchTerm, isAdminActive]);

  useEffect(() => {
    if (searchTerm || currentView !== 'ritmos_genero' || !ritmosGridRef.current || !isAdminActive) {
      return;
    }
    const sortable = Sortable.create(ritmosGridRef.current, {
      handle: '.drag-handle-ritmo',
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
          reorderRitmosRef.current(evt.oldIndex, evt.newIndex);
        }
      },
    });
    return () => sortable.destroy();
  }, [searchTerm, currentView, isAdminActive]);

  useEffect(() => {
    if (
      searchTerm ||
      currentView !== 'lista_genero' ||
      !genreSongsListRef.current ||
      !isAdminActive
    ) {
      return;
    }
    const sortable = Sortable.create(genreSongsListRef.current, {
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
          reorderSongsRef.current('lista_genero', evt.oldIndex, evt.newIndex);
        }
      },
    });
    return () => sortable.destroy();
  }, [searchTerm, currentView, isAdminActive]);

  const getEffectiveBadgeForSong = (song: Song): { text: string; isSinger: boolean } => {
    if (globalActiveSinger && song.tonosCantantes?.[globalActiveSinger.toUpperCase()]) {
      const singerKey = song.tonosCantantes[globalActiveSinger.toUpperCase()];
      return {
        text: getDisplayKeyAndModalityText(singerKey, song.modalidad, useSpanishNomenclature),
        isSinger: true,
      };
    }
    return {
      text: getDisplayKeyAndModalityText(song.tonoOriginal, song.modalidad, useSpanishNomenclature),
      isSinger: false,
    };
  };

  if (searchTerm) {
    return (
      <div className="h-full flex flex-col space-y-3">
        <div className="flex items-center justify-between flex-shrink-0">
          <h2 className="text-xs font-semibold text-blue-600 dark:text-blue-400 uppercase tracking-wider flex items-center gap-1.5">
            <span>Resultados de búsqueda</span>
            <span className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-[10px] text-slate-700 dark:text-slate-300 px-2 py-0.5 rounded-full">
              {filteredSongs.length}
            </span>
          </h2>
          <button
            type="button"
            onClick={onClearSearch}
            className="text-xs text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white underline"
          >
            Limpiar
          </button>
        </div>

        <div
          ref={searchListRef}
          className="flex-1 overflow-y-auto space-y-2 pr-1 pb-10"
        >
          {filteredSongs.length === 0 ? (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 text-center text-xs text-slate-500 dark:text-slate-400">
              No se encontraron canciones para &ldquo;{searchTerm}&rdquo;.
            </div>
          ) : (
            filteredSongs.map((song) => {
              const badge = getEffectiveBadgeForSong(song);
              return (
                <div
                  key={song.id}
                  className="p-3 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-800 hover:border-blue-500/60 rounded-2xl transition flex items-center gap-2 shadow-md"
                >
                  {isAdminActive && (
                    <span
                      className="text-slate-400 dark:text-slate-600 hover:text-slate-700 dark:hover:text-slate-300 cursor-grab drag-handle active:cursor-grabbing px-1.5 py-1 flex-shrink-0"
                      title="Arrastrar para reordenar"
                    >
                      <GripHorizontal className="h-4 w-4" />
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => onPlayFromSearch(song)}
                    className="flex-1 text-left min-w-0 cursor-pointer touch-manipulation"
                  >
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="bg-blue-50 dark:bg-blue-950 border border-blue-200 dark:border-blue-800 text-blue-700 dark:text-blue-400 px-2 py-0.5 rounded text-[10px] font-mono font-bold">
                        #{song.id}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold inline-flex items-center gap-1 ${
                          badge.isSinger
                            ? 'bg-indigo-100 dark:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-500/30'
                            : 'bg-blue-100 dark:bg-blue-500/20 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-500/30'
                        }`}
                      >
                        {badge.isSinger && <Mic className="h-2.5 w-2.5" />}
                        {badge.text}
                      </span>
                      <span className="text-sm font-bold text-slate-900 dark:text-slate-100 uppercase truncate">
                        {song.titulo}
                      </span>
                    </div>
                    <div className="text-[10px] text-slate-500 mt-1 uppercase">
                      {song.genero} • {song.ritmo}
                    </div>
                  </button>
                </div>
              );
            })
          )}
        </div>
      </div>
    );
  }

  if (currentView === 'ritmos_genero') {
    return (
      <div className="h-full flex flex-col space-y-3">
        <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400 flex-shrink-0">
          <button
            type="button"
            onClick={onBack}
            className="hover:text-slate-900 dark:hover:text-white inline-flex items-center gap-1 underline"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Géneros</span>
          </button>
          <span>/</span>
          <span className="text-blue-600 dark:text-blue-400 font-bold uppercase">{activeGenero}</span>
        </div>

        <div
          ref={ritmosGridRef}
          className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 overflow-y-auto pb-10 pr-1 content-start"
        >
          {ritmosOfActiveGenero.map((ritmo) => {
            const count = songs.filter(
              (s) =>
                s.genero.toUpperCase() === activeGenero.toUpperCase() &&
                s.ritmo.toUpperCase() === ritmo.toUpperCase()
            ).length;
            return (
              <div
                key={ritmo}
                className="px-3 h-14 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-800 hover:border-blue-500/70 rounded-2xl transition flex items-center justify-between shadow-md"
              >
                {isAdminActive && (
                  <span
                    className="text-slate-400 dark:text-slate-600 hover:text-slate-700 dark:hover:text-slate-300 mr-2 cursor-grab drag-handle-ritmo active:cursor-grabbing px-1 flex-shrink-0"
                    title="Arrastrar para reordenar ritmo"
                  >
                    <GripHorizontal className="h-4 w-4" />
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => onSelectRitmo(ritmo)}
                  className="flex-1 flex items-center justify-between text-left min-w-0 h-full cursor-pointer touch-manipulation"
                >
                  <div className="min-w-0 pr-2">
                    <span className="text-xs font-bold text-slate-900 dark:text-slate-100 block truncate uppercase">
                      {ritmo}
                    </span>
                    <span className="text-[10px] text-slate-500 dark:text-slate-400 block">
                      {count} canciones
                    </span>
                  </div>
                  <ChevronRight className="h-4 w-4 text-slate-400 dark:text-slate-500 shrink-0" />
                </button>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  if (currentView === 'lista_genero') {
    return (
      <div className="h-full flex flex-col space-y-3">
        <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400 flex-shrink-0">
          <button
            type="button"
            onClick={onBack}
            className="hover:text-slate-900 dark:hover:text-white inline-flex items-center gap-1 underline"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Atrás</span>
          </button>
          <span>/</span>
          <span className="text-slate-700 dark:text-slate-300 uppercase">{activeGenero}</span>
          <span>/</span>
          <span className="text-blue-600 dark:text-blue-400 font-bold uppercase">{activeRitmo}</span>
        </div>

        <div
          ref={genreSongsListRef}
          className="flex-1 overflow-y-auto space-y-2 pr-1 pb-10"
        >
          {songsInActiveRitmo.map((song) => {
            const badge = getEffectiveBadgeForSong(song);
            return (
              <div
                key={song.id}
                className="p-3 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-800 hover:border-blue-500/70 rounded-2xl transition flex items-center gap-2 shadow-md"
              >
                {isAdminActive && (
                  <span
                    className="text-slate-400 dark:text-slate-600 hover:text-slate-700 dark:hover:text-slate-300 cursor-grab drag-handle active:cursor-grabbing px-1.5 py-1 flex-shrink-0"
                    title="Arrastrar para reordenar canción"
                  >
                    <GripHorizontal className="h-4 w-4" />
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => onPlayFromGenre(song)}
                  className="flex-1 text-left flex items-center gap-2 flex-wrap min-w-0 cursor-pointer touch-manipulation"
                >
                  <span className="bg-blue-50 dark:bg-blue-950 text-blue-700 dark:text-blue-400 px-2 py-0.5 rounded text-[10px] font-mono font-bold border border-blue-200 dark:border-blue-800">
                    #{song.id}
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold inline-flex items-center gap-1 ${
                      badge.isSinger
                        ? 'bg-indigo-100 dark:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-500/30'
                        : 'bg-blue-100 dark:bg-blue-500/20 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-500/30'
                    }`}
                  >
                    {badge.isSinger && <Mic className="h-2.5 w-2.5" />}
                    {badge.text}
                  </span>
                  <span className="text-sm font-bold text-slate-900 dark:text-slate-100 uppercase truncate">
                    {song.titulo}
                  </span>
                </button>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  // Main Menu: generos
  const repEntries = sortRepertoireEntries(repertorios);

  return (
    <div className="h-full flex flex-col space-y-4 overflow-y-auto pb-10 pr-1">
      {/* MODO ENSAYO */}
      <section className="space-y-2 flex-shrink-0">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-xs font-bold text-indigo-600 dark:text-indigo-400 uppercase tracking-wider flex items-center gap-1.5">
            <Mic className="h-3.5 w-3.5" />
            <span>Modo Ensayo</span>
          </h2>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-3 rounded-2xl shadow-md space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="text-xs text-slate-600 dark:text-slate-300 hidden sm:block">
              Ajustar tonos en géneros a:
            </div>
            <button
              type="button"
              onClick={onOpenGlobalSingerSelect}
              className="flex-1 sm:flex-none bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 hover:border-indigo-500/60 rounded-xl px-3.5 py-2 text-xs text-indigo-700 dark:text-indigo-300 font-bold flex justify-between items-center gap-3 w-full sm:w-auto sm:min-w-[190px] shadow-inner hover:bg-slate-100 dark:hover:bg-slate-900 transition"
            >
              <span className="truncate">
                {globalActiveSinger || '-- Tono Original --'}
              </span>
              <ChevronDown className="h-3.5 w-3.5 text-slate-400 shrink-0" />
            </button>
          </div>
          {isAdminActive && availableSingers.length > 0 && (
            <div
              data-testid="modo-ensayo-singers-list"
              className="pt-2 border-t border-slate-100 dark:border-slate-800/80 flex flex-wrap items-center gap-1.5"
            >
              {availableSingers.map((singer, idx) => (
                <div
                  key={singer}
                  className={`inline-flex items-center gap-1.5 rounded-lg border pl-2 pr-1 py-1 text-[11px] font-bold transition ${
                    globalActiveSinger === singer
                      ? 'bg-indigo-50 dark:bg-indigo-950/60 border-indigo-300 dark:border-indigo-700 text-indigo-700 dark:text-indigo-200'
                      : 'bg-slate-50 dark:bg-slate-950 border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300'
                  }`}
                >
                  <span className="font-mono text-[10px] text-indigo-600 dark:text-indigo-400">
                    {idx + 1}.
                  </span>
                  <span className="truncate max-w-[140px]">{singer}</span>
                  <button
                    type="button"
                    onClick={() => onDeleteSinger(singer)}
                    aria-label={`Eliminar cantante ${singer}`}
                    title={`Eliminar a ${singer} únicamente de este repertorio o grupo`}
                    className="p-0.5 rounded text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/60 transition cursor-pointer"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* REPERTORIOS GENERALES */}
      <section className="space-y-2 flex-shrink-0">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-xs font-bold text-emerald-700 dark:text-emerald-400 uppercase tracking-wider flex items-center gap-1.5">
            <ListChecks className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
            <span>Repertorios Generales</span>
          </h2>
          {isAdminActive && (
            <button
              type="button"
              onClick={onAddRepertorio}
              aria-label="Añadir nuevo repertorio"
              title="Añadir nuevo repertorio"
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-emerald-50 dark:bg-emerald-600/20 hover:bg-emerald-100 dark:hover:bg-emerald-600/35 border border-emerald-300 dark:border-emerald-500/50 text-emerald-700 dark:text-emerald-300 text-xs font-bold transition shadow-sm"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Repertorio</span>
            </button>
          )}
        </div>

        {repEntries.length === 0 ? (
          <div className="bg-white dark:bg-slate-900 border border-dashed border-emerald-200 dark:border-emerald-800/60 rounded-2xl p-4 text-center text-xs text-slate-500 dark:text-slate-400">
            No hay repertorios creados todavía.
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
            {repEntries.map(([key, rep], idx) => (
              <button
                key={key}
                type="button"
                onClick={() => onOpenRepertorio(key)}
                className="p-3 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 border border-emerald-200 dark:border-emerald-800/50 hover:border-emerald-500 dark:hover:border-emerald-400 rounded-2xl transition flex flex-col shadow-md text-left relative group overflow-hidden cursor-pointer touch-manipulation min-h-[78px]"
              >
                <span className="absolute right-2.5 top-2.5 text-[10px] font-bold bg-emerald-50 dark:bg-emerald-950 border border-emerald-200 dark:border-emerald-700/70 text-emerald-700 dark:text-emerald-300 px-1.5 py-0.5 rounded-md">
                  {rep.canciones ? rep.canciones.length : 0} temas
                </span>
                <span className="text-[10px] text-emerald-700 dark:text-emerald-400 font-mono font-bold tracking-widest block mb-1 uppercase">
                  #{idx + 1}
                </span>
                <span className="text-xs font-bold text-slate-900 dark:text-slate-100 truncate group-hover:text-emerald-700 dark:group-hover:text-emerald-300 transition w-full">
                  {rep.nombre}
                </span>
                {rep.cantante && (
                  <span className="text-[10px] text-indigo-600 dark:text-indigo-400 font-semibold truncate mt-1 inline-flex items-center gap-1">
                    <Mic className="h-2.5 w-2.5 shrink-0" />
                    <span className="truncate">{rep.cantante}</span>
                  </span>
                )}
              </button>
            ))}
          </div>
        )}
      </section>

      {/* EXPLORAR POR GÉNERO */}
      <section className="space-y-2 flex-shrink-0">
        <h2 className="text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider flex items-center gap-1.5">
          <Guitar className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
          <span>Explorar por Género</span>
        </h2>

        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 pb-6">
          {generosList.map((gen) => {
            const count = songs.filter(
              (s) => s.genero.toUpperCase() === gen.toUpperCase()
            ).length;
            return (
              <button
                key={gen}
                type="button"
                onClick={() => onSelectGenero(gen)}
                className="px-3.5 h-16 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-800 hover:border-blue-500/70 rounded-2xl transition duration-150 flex items-center justify-between group shadow-md cursor-pointer touch-manipulation"
              >
                <div className="text-left min-w-0 pr-2">
                  <span className="text-xs font-bold text-slate-900 dark:text-slate-100 group-hover:text-blue-600 dark:group-hover:text-blue-300 transition block truncate uppercase">
                    {gen}
                  </span>
                  <span className="text-[10px] text-slate-500 dark:text-slate-400 block mt-0.5">
                    {count} canciones
                  </span>
                </div>
                <ChevronRight className="h-4 w-4 text-slate-400 dark:text-slate-500 group-hover:text-blue-500 dark:group-hover:text-blue-400 transition-transform group-hover:translate-x-0.5 shrink-0" />
              </button>
            );
          })}
        </div>
      </section>
    </div>
  );
}
