import { useEffect, useMemo, useState } from 'react';
import { Check, FolderInput, Search, X } from 'lucide-react';
import type { DriveSheetSummary } from '../services/googleWorkspace';
import type { Song } from '../types/repertoire';

interface ImportFromPersonalModalProps {
  isOpen: boolean;
  direction: 'to-group' | 'to-personal';
  sourceGroups?: DriveSheetSummary[];
  onLoadSongs: (sourceGroupId?: string) => Promise<Song[]>;
  existingTargetSongs: Song[];
  onImportSongs: (songsToImport: Song[]) => void;
  onClose: () => void;
}

export function ImportFromPersonalModal({
  isOpen,
  direction,
  sourceGroups = [],
  onLoadSongs,
  existingTargetSongs,
  onImportSongs,
  onClose,
}: ImportFromPersonalModalProps) {
  const [selectedGroupId, setSelectedGroupId] = useState<string>(
    () => sourceGroups[0]?.id || ''
  );
  const [sourceSongs, setSourceSongs] = useState<Song[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (!isOpen) return;
    if (direction === 'to-personal' && sourceGroups.length > 0 && !selectedGroupId) {
      setSelectedGroupId(sourceGroups[0].id);
    }
  }, [isOpen, direction, sourceGroups, selectedGroupId]);

  useEffect(() => {
    if (!isOpen) return;
    if (direction === 'to-personal' && sourceGroups.length === 0) {
      setSourceSongs([]);
      setErrorMsg(null);
      return;
    }

    let mounted = true;
    setIsLoading(true);
    setErrorMsg(null);
    setSelectedIds(new Set());
    const targetId =
      direction === 'to-personal' ? selectedGroupId || sourceGroups[0]?.id : undefined;

    onLoadSongs(targetId)
      .then((list) => {
        if (mounted) setSourceSongs(list);
      })
      .catch((err) => {
        if (mounted) {
          setErrorMsg(
            err instanceof Error
              ? err.message
              : direction === 'to-group'
              ? 'No se pudo cargar tu repertorio personal.'
              : 'No se pudo cargar el repertorio del grupo.'
          );
        }
      })
      .finally(() => {
        if (mounted) setIsLoading(false);
      });
    return () => {
      mounted = false;
    };
  }, [isOpen, direction, selectedGroupId, sourceGroups, onLoadSongs]);

  const existingTitles = useMemo(
    () => new Set(existingTargetSongs.map((s) => s.titulo.trim().toUpperCase())),
    [existingTargetSongs]
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return sourceSongs;
    return sourceSongs.filter(
      (s) =>
        s.titulo.toLowerCase().includes(q) ||
        s.genero.toLowerCase().includes(q) ||
        s.ritmo.toLowerCase().includes(q)
    );
  }, [sourceSongs, search]);

  if (!isOpen) return null;

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleConfirmImport = () => {
    const chosen = sourceSongs.filter((s) => selectedIds.has(s.id));
    if (chosen.length === 0) return;
    onImportSongs(chosen);
    onClose();
  };

  const isToGroup = direction === 'to-group';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="import-personal-title"
    >
      <div className="w-full max-w-lg max-h-[85vh] flex flex-col rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden">
        <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <FolderInput className="h-5 w-5 text-emerald-600 dark:text-emerald-400 shrink-0" />
            <h2
              id="import-personal-title"
              className="text-sm sm:text-base font-bold text-slate-900 dark:text-slate-100 truncate"
            >
              {isToGroup
                ? 'Pasar de Mi Repertorio al Grupo'
                : 'Pasar de un Grupo a Mi Repertorio'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar importación"
            className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-3 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 space-y-2">
          {!isToGroup && sourceGroups.length > 0 && (
            <div className="flex items-center gap-2">
              <label
                htmlFor="source-group-select"
                className="text-xs font-bold text-slate-600 dark:text-slate-300 shrink-0"
              >
                Grupo:
              </label>
              <select
                id="source-group-select"
                value={selectedGroupId || sourceGroups[0]?.id || ''}
                onChange={(e) => setSelectedGroupId(e.target.value)}
                className="flex-1 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-900 dark:text-slate-100 focus:border-emerald-500 focus:outline-none"
              >
                {sourceGroups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name
                      .replace('Grupo: ', '')
                      .replace(' - Atril', '')
                      .replace(' - AcordeCloud', '')}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={
                isToGroup
                  ? 'Buscar canción en Mi Repertorio...'
                  : 'Buscar canción en el grupo...'
              }
              aria-label="Buscar canción para copiar"
              className="w-full rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 pl-9 pr-3 py-2 text-xs text-slate-900 dark:text-slate-100 focus:border-emerald-500 focus:outline-none"
            />
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-3 space-y-1.5">
          {!isToGroup && sourceGroups.length === 0 ? (
            <p className="text-center text-xs text-slate-500 dark:text-slate-400 py-8">
              Aún no tienes grupos creados para copiar canciones.
            </p>
          ) : isLoading ? (
            <p className="text-center text-xs text-slate-500 dark:text-slate-400 py-8">
              Cargando canciones...
            </p>
          ) : errorMsg ? (
            <p className="text-center text-xs text-rose-600 dark:text-rose-400 py-6">
              {errorMsg}
            </p>
          ) : filtered.length === 0 ? (
            <p className="text-center text-xs text-slate-500 dark:text-slate-400 py-8">
              No se encontraron canciones.
            </p>
          ) : (
            filtered.map((song) => {
              const isSelected = selectedIds.has(song.id);
              const alreadyExists = existingTitles.has(song.titulo.trim().toUpperCase());
              return (
                <button
                  key={song.id}
                  type="button"
                  onClick={() => toggleSelect(song.id)}
                  className={`w-full text-left p-2.5 rounded-xl border transition flex items-center justify-between gap-2 ${
                    isSelected
                      ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-500 text-slate-900 dark:text-white'
                      : 'bg-slate-50 dark:bg-slate-950 border-slate-200 dark:border-slate-800 hover:border-blue-500/60 text-slate-800 dark:text-slate-200'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-bold uppercase truncate">
                        {song.titulo}
                      </span>
                      {alreadyExists && (
                        <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-400 shrink-0">
                          {isToGroup ? 'Ya en grupo' : 'Ya en personal'}
                        </span>
                      )}
                    </div>
                    <span className="text-[10px] text-slate-500 dark:text-slate-400 uppercase block mt-0.5">
                      {song.tonoOriginal} {song.modalidad} • {song.genero} • {song.ritmo}
                    </span>
                  </div>
                  <div
                    className={`h-5 w-5 rounded-md border flex items-center justify-center shrink-0 ${
                      isSelected
                        ? 'bg-emerald-600 border-emerald-500 text-white'
                        : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900'
                    }`}
                  >
                    {isSelected && <Check className="h-3.5 w-3.5" />}
                  </div>
                </button>
              );
            })
          )}
        </div>

        <div className="p-3.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-slate-600 dark:text-slate-400">
            {selectedIds.size} seleccionada{selectedIds.size === 1 ? '' : 's'}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2 text-xs font-bold text-slate-700 dark:text-slate-200"
            >
              Cancelar
            </button>
            <button
              type="button"
              disabled={selectedIds.size === 0}
              onClick={handleConfirmImport}
              className="rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 px-4 py-2 text-xs font-bold text-white shadow"
            >
              {isToGroup ? 'Pasar al grupo' : 'Pasar a Mi Repertorio'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
