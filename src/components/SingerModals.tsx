import { useState } from 'react';
import { Check, Mic, Trash2, X } from 'lucide-react';
import type { SingerSelectModalState, Song } from '../types/repertoire';
import { CHROMATICS_EN, normalizeKey, translateChord } from '../utils/chords';
import { orderSongSingerKeys } from '../utils/correlativeOrder';

interface SingerSelectModalProps {
  modal: SingerSelectModalState;
  availableSingers: string[];
  isAdminActive?: boolean;
  onSelect: (singer: string) => void;
  onDeleteSinger?: (singer: string) => void;
  onClose: () => void;
}

export function SingerSelectModal({
  modal,
  availableSingers,
  isAdminActive = false,
  onSelect,
  onDeleteSinger,
  onClose,
}: SingerSelectModalProps) {
  if (!modal.isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-[60] bg-black/60 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Seleccionar Cantante"
    >
      <div
        className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-t-3xl sm:rounded-2xl w-full max-w-sm overflow-hidden flex flex-col max-h-[85vh] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex justify-between items-center bg-white dark:bg-slate-900 sticky top-0 z-10">
          <h3 className="text-indigo-600 dark:text-indigo-400 font-bold text-sm">
            Seleccionar Cantante
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar selector de cantante"
            className="text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 p-1.5 rounded-lg"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="overflow-y-auto p-2 space-y-1 bg-slate-50 dark:bg-slate-950 pb-6 sm:pb-2">
          <button
            type="button"
            onClick={() => onSelect('')}
            className={`w-full text-left px-4 py-3 rounded-xl text-xs font-bold transition flex items-center justify-between border ${
              modal.currentValue === ''
                ? 'bg-indigo-50 dark:bg-indigo-600/20 text-indigo-700 dark:text-indigo-300 border-indigo-300 dark:border-indigo-500/40'
                : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 border-transparent'
            }`}
          >
            <span>
              -- {modal.type === 'global' ? 'Tono Original / Guardado' : 'Tono General'} --
            </span>
            {modal.currentValue === '' && <Check className="h-3.5 w-3.5" />}
          </button>

          {availableSingers.length === 0 ? (
            <p className="px-4 py-3 text-center text-xs text-slate-500 dark:text-slate-400">
              Aún no hay cantantes registrados. Añádelos desde una canción con el icono de micrófono.
            </p>
          ) : (
            availableSingers.map((singer, idx) => (
              <div key={singer} className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => onSelect(singer)}
                  className={`flex-1 min-w-0 text-left px-4 py-3 rounded-xl text-xs font-bold transition flex items-center justify-between border ${
                    modal.currentValue === singer
                      ? 'bg-indigo-600 text-white border-indigo-500 shadow'
                      : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 border-transparent'
                  }`}
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <span
                      className={`font-mono text-[10px] shrink-0 ${
                        modal.currentValue === singer
                          ? 'text-indigo-200'
                          : 'text-indigo-600 dark:text-indigo-400'
                      }`}
                    >
                      {idx + 1}.
                    </span>
                    <span className="truncate">{singer}</span>
                  </span>
                  {modal.currentValue === singer && <Check className="h-3.5 w-3.5 shrink-0" />}
                </button>
                {modal.type === 'global' && isAdminActive && onDeleteSinger && (
                  <button
                    type="button"
                    onClick={() => onDeleteSinger(singer)}
                    aria-label={`Eliminar cantante ${singer} de Modo Ensayo`}
                    title={`Eliminar a ${singer} de este repertorio o grupo`}
                    className="p-2.5 rounded-xl border border-rose-200 dark:border-rose-800/60 bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-400 hover:bg-rose-100 dark:hover:bg-rose-900/60 transition shrink-0 cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

interface SingerKeysModalProps {
  isOpen: boolean;
  song: Song | null;
  availableSingers: string[];
  isAdminActive: boolean;
  useSpanishNomenclature: boolean;
  onAddSingerKey: (singerName: string, tono: string) => void;
  onDeleteSingerKey: (singerName: string) => void;
  onUseKey: (tono: string) => void;
  onClose: () => void;
}

export function SingerKeysModal({
  isOpen,
  song,
  availableSingers,
  isAdminActive,
  useSpanishNomenclature,
  onAddSingerKey,
  onDeleteSingerKey,
  onUseKey,
  onClose,
}: SingerKeysModalProps) {
  const [singerInput, setSingerInput] = useState('');
  const [selectedTono, setSelectedTono] = useState('');

  if (!isOpen || !song) return null;

  const entries = orderSongSingerKeys(song.tonosCantantes, availableSingers);

  const isMinor = song.modalidad?.toUpperCase() === 'MENOR';

  const handleAdd = () => {
    const cleanName = singerInput.trim().toUpperCase();
    if (!cleanName || !selectedTono) return;
    onAddSingerKey(cleanName, normalizeKey(selectedTono));
    setSingerInput('');
    setSelectedTono('');
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Tonos por Cantante"
    >
      <div
        className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-t-3xl sm:rounded-2xl w-full max-w-md p-5 pb-8 sm:pb-5 text-sm shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex justify-between items-center border-b border-slate-200 dark:border-slate-800 pb-2.5 mb-3">
          <h3 className="font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <Mic className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
            <span>Tonos por Cantante</span>
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar tonos por cantante"
            className="text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white p-1 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {isAdminActive && (
          <div className="flex gap-2 mb-4 bg-slate-50 dark:bg-slate-950 p-2 rounded-xl border border-slate-200 dark:border-slate-800">
            <input
              type="text"
              list="singers-modal-list"
              value={singerInput}
              onChange={(e) => setSingerInput(e.target.value.toUpperCase())}
              placeholder="NOMBRE CANTANTE"
              aria-label="Nombre del cantante"
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg px-2.5 py-1.5 w-1/2 text-xs text-slate-900 dark:text-white uppercase outline-none focus:border-indigo-500"
            />
            <datalist id="singers-modal-list">
              {availableSingers.map((c) => (
                <option key={c} value={c} />
              ))}
            </datalist>

            <select
              value={selectedTono}
              onChange={(e) => setSelectedTono(e.target.value)}
              aria-label="Tono para el cantante"
              className={`bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg px-2 py-1.5 w-1/4 text-xs outline-none focus:border-indigo-500 cursor-pointer ${
                !selectedTono ? 'text-slate-400' : 'text-slate-900 dark:text-white'
              }`}
            >
              <option value="" disabled>
                TONO
              </option>
              {CHROMATICS_EN.map((t) => (
                <option key={t} value={t} className="text-slate-900 dark:text-white bg-white dark:bg-slate-900">
                  {translateChord(t, useSpanishNomenclature)}
                  {isMinor ? 'm' : ''}
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={handleAdd}
              disabled={!singerInput.trim() || !selectedTono}
              className="bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white font-bold text-xs px-3 py-1.5 rounded-lg w-1/4 shadow"
            >
              Añadir
            </button>
          </div>
        )}

        <div className="max-h-60 overflow-y-auto space-y-2">
          {entries.length === 0 ? (
            <p className="text-center text-xs text-slate-500 py-4">
              No hay tonos por cantante registrados para esta canción.
            </p>
          ) : (
            entries.map((item, idx) => (
              <div
                key={item.cantante}
                className="p-2.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl flex justify-between items-center"
              >
                <span className="text-slate-900 dark:text-white font-bold text-xs flex items-center gap-1.5 min-w-0">
                  <span className="font-mono text-[10px] text-indigo-600 dark:text-indigo-400 shrink-0">
                    {idx + 1}.
                  </span>
                  <span className="truncate">{item.cantante}</span>
                  <span className="text-indigo-600 dark:text-indigo-400 ml-1 shrink-0">
                    {translateChord(normalizeKey(item.tono), useSpanishNomenclature)}
                    {isMinor ? 'm' : ''}
                  </span>
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => onUseKey(item.tono)}
                    className="bg-indigo-600 hover:bg-indigo-500 text-white px-2.5 py-1 rounded-lg text-[10px] font-bold shadow"
                  >
                    Usar
                  </button>
                  {isAdminActive && (
                    <button
                      type="button"
                      onClick={() => onDeleteSingerKey(item.cantante)}
                      aria-label={`Eliminar tono de ${item.cantante}`}
                      className="text-rose-600 dark:text-rose-400 px-2 py-1 hover:bg-rose-100 dark:hover:bg-rose-900/30 rounded-lg"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
