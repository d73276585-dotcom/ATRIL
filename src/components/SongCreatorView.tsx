import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Bold,
  Check,
  ChevronDown,
  Palette,
  Redo2,
  Save,
  Trash2,
  Undo2,
} from 'lucide-react';
import type { Song } from '../types/repertoire';
import {
  CHROMATICS_EN,
  cleanHtmlForStorage,
  getThemeAdaptiveTextColor,
  isChord,
  isStructureToken,
  measureMaxFitFontSize,
  normalizeKey,
  sanitizeHtmlForEditorDisplay,
  translateChord,
} from '../utils/chords';

// 5 distinct high-contrast colors, automatically theme-adapted for Dark & Light mode
const BASE_PALETTE_COLORS = [
  '#fbbf24', // Amarillo dorado / Ámbar oscuro
  '#ef4444', // Rojo coral / Rojo oscuro
  '#10b981', // Verde esmeralda / Verde bosque
  '#3b82f6', // Azul eléctrico / Azul cobalto
  '#d946ef', // Magenta vivo / Púrpura oscuro
];

function rgbToHex(colorStr: string): string {
  if (!colorStr) return '';
  if (colorStr.startsWith('#')) return colorStr.toLowerCase();
  const m = colorStr.match(/\d+/g);
  if (m && m.length >= 3) {
    const r = Number(m[0]).toString(16).padStart(2, '0');
    const g = Number(m[1]).toString(16).padStart(2, '0');
    const b = Number(m[2]).toString(16).padStart(2, '0');
    return `#${r}${g}${b}`;
  }
  return colorStr.toLowerCase();
}

interface SongCreatorViewProps {
  initialSong: Song | null;
  generosList: string[];
  allRitmosList: string[];
  useSpanishNomenclature: boolean;
  isDark: boolean;
  syncing: boolean;
  onCancel: () => void;
  onSave: (draft: {
    id?: string;
    titulo: string;
    tonoOriginal: string;
    modalidad: string;
    genero: string;
    ritmo: string;
    letraConAcordes: string;
  }) => void;
  onDelete?: (song: Song) => void;
}

export function SongCreatorView({
  initialSong,
  generosList,
  allRitmosList,
  useSpanishNomenclature,
  isDark,
  syncing,
  onCancel,
  onSave,
  onDelete,
}: SongCreatorViewProps) {
  const [titulo, setTitulo] = useState(initialSong?.titulo ?? '');
  const [tonoOriginal, setTonoOriginal] = useState(initialSong?.tonoOriginal ?? '');
  const [modalidad, setModalidad] = useState(initialSong?.modalidad ?? '');
  const [genero, setGenero] = useState(initialSong?.genero ?? '');
  const [ritmo, setRitmo] = useState(initialSong?.ritmo ?? '');
  const [validationError, setValidationError] = useState<string | null>(null);

  const [isBoldActive, setIsBoldActive] = useState(false);
  const [selectedColor, setSelectedColor] = useState<string | null>(null);
  const [undoStack, setUndoStack] = useState<string[]>([]);
  const [redoStack, setRedoStack] = useState<string[]>([]);
  const [openPicker, setOpenPicker] = useState<'tono' | 'genero' | 'ritmo' | null>(null);
  const [editorFontSize, setEditorFontSize] = useState<number>(14);

  const editorRef = useRef<HTMLDivElement | null>(null);
  const metadataCardRef = useRef<HTMLDivElement | null>(null);
  const lastSavedHtmlRef = useRef<string>('');
  const isRestoringRef = useRef(false);
  const saveTimeoutRef = useRef<number | null>(null);

  const updateEditorFontFit = useCallback(() => {
    const el = editorRef.current;
    if (!el) return;
    const styles = window.getComputedStyle(el);
    const padX =
      (parseFloat(styles.paddingLeft) || 0) + (parseFloat(styles.paddingRight) || 0);
    const innerWidth = Math.max(60, el.clientWidth - padX);
    const rawText = el.innerText || el.textContent || '';
    const lines = rawText.replace(/\r\n/g, '\n').split('\n');
    const isMobile = typeof window !== 'undefined' && window.innerWidth < 640;
    const capPx = isMobile ? 13 : 14;
    const fit = measureMaxFitFontSize(innerWidth, lines, {
      minPx: 7,
      maxPx: capPx,
      fontFamily: styles.fontFamily,
      isBoldLine: (line) => {
        const toks = line.trim().split(/\s+/).filter(Boolean);
        return (
          toks.length > 0 &&
          toks.some((t) => isChord(t)) &&
          toks.every((t) => isChord(t) || isStructureToken(t))
        );
      },
    });
    const rounded = Math.round(fit * 100) / 100;
    setEditorFontSize((prev) => (Math.abs(prev - rounded) > 0.05 ? rounded : prev));
  }, []);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (metadataCardRef.current && !metadataCardRef.current.contains(e.target as Node)) {
        setOpenPicker(null);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, []);

  const paletteColors = BASE_PALETTE_COLORS.map(
    (c) => getThemeAdaptiveTextColor(c, isDark) || c
  );

  useEffect(() => {
    const formatted = initialSong?.letraConAcordes
      ? sanitizeHtmlForEditorDisplay(initialSong.letraConAcordes, isDark)
      : '';
    if (editorRef.current) {
      editorRef.current.innerHTML = formatted;
    }
    lastSavedHtmlRef.current = formatted;
    setUndoStack([]);
    setRedoStack([]);
    requestAnimationFrame(() => updateEditorFontFit());
  }, [initialSong, updateEditorFontFit]);

  useEffect(() => {
    updateEditorFontFit();
    window.addEventListener('resize', updateEditorFontFit);
    return () => window.removeEventListener('resize', updateEditorFontFit);
  }, [updateEditorFontFit]);

  // Re-adapt existing editor <font> colors cleanly when toggling Dark / Light mode mid-edit
  useEffect(() => {
    if (!editorRef.current) return;
    const currentClean = cleanHtmlForStorage(editorRef.current.innerHTML);
    const rethemed = sanitizeHtmlForEditorDisplay(currentClean, isDark);
    if (editorRef.current.innerHTML !== rethemed) {
      editorRef.current.innerHTML = rethemed;
      lastSavedHtmlRef.current = rethemed;
    }
  }, [isDark]);

  const executeHistorySnapshot = () => {
    if (isRestoringRef.current || !editorRef.current) return;
    const currentHtml = editorRef.current.innerHTML;
    if (currentHtml !== lastSavedHtmlRef.current) {
      const prev = lastSavedHtmlRef.current;
      setUndoStack((s) => [...s.slice(-99), prev]);
      setRedoStack([]);
      lastSavedHtmlRef.current = currentHtml;
    }
  };

  const scheduleHistorySnapshot = () => {
    updateEditorFontFit();
    if (saveTimeoutRef.current) window.clearTimeout(saveTimeoutRef.current);
    saveTimeoutRef.current = window.setTimeout(executeHistorySnapshot, 80);
  };

  const focusCaretAtEnd = () => {
    const el = editorRef.current;
    if (!el) return;
    el.focus();
    try {
      const range = document.createRange();
      range.selectNodeContents(el);
      range.collapse(false);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
    } catch {
      // ignore
    }
  };

  const undo = () => {
    if (saveTimeoutRef.current) window.clearTimeout(saveTimeoutRef.current);
    if (!editorRef.current || undoStack.length === 0) return;
    isRestoringRef.current = true;
    const prev = undoStack[undoStack.length - 1];
    setUndoStack((s) => s.slice(0, -1));
    setRedoStack((s) => [...s, lastSavedHtmlRef.current]);
    editorRef.current.innerHTML = prev;
    lastSavedHtmlRef.current = prev;
    focusCaretAtEnd();
    window.setTimeout(() => {
      isRestoringRef.current = false;
    }, 20);
  };

  const redo = () => {
    if (saveTimeoutRef.current) window.clearTimeout(saveTimeoutRef.current);
    if (!editorRef.current || redoStack.length === 0) return;
    isRestoringRef.current = true;
    const next = redoStack[redoStack.length - 1];
    setRedoStack((s) => s.slice(0, -1));
    setUndoStack((s) => [...s, lastSavedHtmlRef.current]);
    editorRef.current.innerHTML = next;
    lastSavedHtmlRef.current = next;
    focusCaretAtEnd();
    window.setTimeout(() => {
      isRestoringRef.current = false;
    }, 20);
  };

  const updateFormattingState = () => {
    if (!editorRef.current) return;
    try {
      setIsBoldActive(document.queryCommandState('bold'));
    } catch {
      // ignore
    }
    try {
      const colorVal = document.queryCommandValue('foreColor');
      if (colorVal) {
        const hex = rgbToHex(colorVal);
        const adaptedHex = getThemeAdaptiveTextColor(hex, isDark) || hex;
        setSelectedColor(paletteColors.includes(adaptedHex) ? adaptedHex : null);
      } else {
        setSelectedColor(null);
      }
    } catch {
      setSelectedColor(null);
    }
  };

  const toggleBold = () => {
    executeHistorySnapshot();
    try {
      document.execCommand('styleWithCSS', false, 'false');
      document.execCommand('bold', false);
    } catch {
      // ignore
    }
    setIsBoldActive((b) => !b);
    executeHistorySnapshot();
    editorRef.current?.focus();
  };

  const applyColor = (color: string) => {
    executeHistorySnapshot();
    const resetTextColor = document.documentElement.classList.contains('dark')
      ? '#e2e8f0'
      : '#0f172a';
    try {
      document.execCommand('styleWithCSS', false, 'false');
      if (selectedColor === color) {
        setSelectedColor(null);
        document.execCommand('foreColor', false, resetTextColor);
      } else {
        setSelectedColor(color);
        document.execCommand('foreColor', false, color);
      }
    } catch {
      // ignore
    }
    executeHistorySnapshot();
    editorRef.current?.focus();
  };

  const handleSave = () => {
    const cleanTitulo = titulo.trim().toUpperCase();
    const cleanTono = tonoOriginal.trim().toUpperCase();
    const cleanModalidad = modalidad.trim().toUpperCase();

    if (!cleanTitulo) {
      setValidationError('El título de la canción es obligatorio.');
      return;
    }
    if (!cleanTono) {
      setValidationError('Debes indicar el Tono original de la canción (ej. C, Em, SOL).');
      return;
    }
    if (!cleanModalidad) {
      setValidationError('Debes indicar la Modalidad (MAYOR o MENOR).');
      return;
    }
    setValidationError(null);

    const rawHtml = editorRef.current ? editorRef.current.innerHTML : '';
    const cleanedContent = cleanHtmlForStorage(rawHtml);

    onSave({
      id: initialSong?.id,
      titulo: cleanTitulo,
      tonoOriginal: normalizeKey(cleanTono),
      modalidad: cleanModalidad,
      genero: (genero || 'GENERAL').trim().toUpperCase(),
      ritmo: (ritmo || 'GENERAL').trim().toUpperCase(),
      letraConAcordes: cleanedContent,
    });
  };

  return (
    <div className="h-full flex flex-col bg-white dark:bg-slate-950 relative flex-1 w-full mx-auto rounded-2xl overflow-hidden border border-slate-200 dark:border-slate-800 shadow-2xl">
      {/* Top Bar */}
      <div className="flex items-center justify-between flex-shrink-0 bg-slate-50 dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 p-3 z-30 sticky top-0 w-full shadow-sm">
        <button
          type="button"
          onClick={onCancel}
          className="text-xs text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white transition flex items-center gap-1.5 font-medium"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>Cancelar</span>
        </button>

        <div className="flex gap-2">
          {initialSong && onDelete && (
            <button
              type="button"
              onClick={() => onDelete(initialSong)}
              className="bg-rose-50 dark:bg-rose-900/30 hover:bg-rose-100 dark:hover:bg-rose-800 border border-rose-200 dark:border-rose-700/40 text-rose-700 dark:text-rose-200 text-xs font-bold px-3 py-1.5 rounded-xl transition inline-flex items-center gap-1"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>Eliminar</span>
            </button>
          )}
          <button
            type="button"
            disabled={syncing}
            onClick={handleSave}
            className="bg-emerald-600 hover:bg-emerald-500 border border-emerald-500/60 text-white font-bold text-xs px-4 py-1.5 rounded-xl transition shadow flex items-center gap-1.5 disabled:opacity-50"
          >
            <Save className="h-3.5 w-3.5" />
            <span>{syncing ? 'Guardando...' : 'Guardar'}</span>
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-1.5 py-2.5 sm:p-4 space-y-3 sm:space-y-4 pb-20">
        {validationError && (
          <div
            role="alert"
            className="rounded-xl border border-rose-200 dark:border-rose-700/50 bg-rose-50 dark:bg-rose-950/60 px-3 py-2 text-xs font-medium text-rose-700 dark:text-rose-200"
          >
            {validationError}
          </div>
        )}

        {/* Formatting Toolbar — 5 high-contrast colors */}
        <div className="bg-slate-50 dark:bg-slate-900 p-2 sm:p-3 rounded-2xl flex flex-row items-center justify-between gap-3 border border-slate-200 dark:border-slate-800 shadow-sm sticky top-0 z-20 overflow-x-auto no-scrollbar">
          <div className="flex items-center gap-2 flex-shrink-0">
            <div className="flex items-center gap-1 bg-white dark:bg-slate-950 p-1 rounded-xl border border-slate-200 dark:border-slate-800">
              <button
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  undo();
                }}
                disabled={undoStack.length === 0}
                title="Deshacer (Ctrl+Z)"
                aria-label="Deshacer"
                className={`p-1.5 rounded-lg text-xs font-bold transition ${
                  undoStack.length > 0
                    ? 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                    : 'text-slate-300 dark:text-slate-600 cursor-not-allowed'
                }`}
              >
                <Undo2 className="h-3.5 w-3.5" />
              </button>
              <div className="w-px h-4 bg-slate-200 dark:bg-slate-800" />
              <button
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  redo();
                }}
                disabled={redoStack.length === 0}
                title="Rehacer (Ctrl+Y)"
                aria-label="Rehacer"
                className={`p-1.5 rounded-lg text-xs font-bold transition ${
                  redoStack.length > 0
                    ? 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                    : 'text-slate-300 dark:text-slate-600 cursor-not-allowed'
                }`}
              >
                <Redo2 className="h-3.5 w-3.5" />
              </button>
            </div>

            <button
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                toggleBold();
              }}
              className={`px-2.5 sm:px-3 py-1.5 rounded-xl text-xs font-bold transition border inline-flex items-center gap-1.5 ${
                isBoldActive
                  ? 'bg-blue-600 border-blue-500 text-white'
                  : 'bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-800 dark:text-white border-slate-200 dark:border-slate-700'
              }`}
            >
              <Bold className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Negrita</span>
            </button>
          </div>

          <div className="flex items-center gap-2 flex-shrink-0 bg-white dark:bg-slate-950 p-1.5 rounded-xl border border-slate-200 dark:border-slate-800">
            <Palette className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400 hidden sm:block mr-1" />
            {paletteColors.map((color) => (
              <button
                key={color}
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  applyColor(color);
                }}
                aria-label={`Color ${color}`}
                className="w-6 h-6 rounded-full border-2 transition-all flex items-center justify-center shadow-sm"
                style={{
                  backgroundColor: color,
                  borderColor:
                    selectedColor === color
                      ? isDark
                        ? '#f8fafc'
                        : '#0f172a'
                      : 'transparent',
                }}
              >
                {selectedColor === color && <Check className="h-3 w-3 text-white drop-shadow" />}
              </button>
            ))}
          </div>
        </div>

        {/* Metadata Card (Tono & Modalidad empty by default for new songs, sleek custom pickers) */}
        <div
          ref={metadataCardRef}
          className="bg-slate-50 dark:bg-slate-900 p-4 rounded-2xl space-y-3 border border-slate-200 dark:border-slate-800 shadow-sm relative z-10"
        >
          <div>
            <label
              htmlFor="creator-titulo"
              className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider mb-1 block"
            >
              Título de la Canción
            </label>
            <input
              id="creator-titulo"
              type="text"
              value={titulo}
              onChange={(e) => setTitulo(e.target.value.toUpperCase())}
              placeholder="TÍTULO DE LA CANCIÓN"
              className="bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl px-3 py-2 text-xs text-slate-900 dark:text-slate-100 uppercase w-full focus:outline-none focus:border-blue-500 h-[38px] shadow-inner font-bold"
            />
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            {/* TONO Picker */}
            <div className="relative">
              <label
                htmlFor="creator-tono"
                className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider mb-1 block"
              >
                Tono
              </label>
              <div className="relative">
                <input
                  id="creator-tono"
                  type="text"
                  autoComplete="off"
                  value={tonoOriginal}
                  onFocus={() => setOpenPicker('tono')}
                  onChange={(e) => setTonoOriginal(e.target.value.toUpperCase())}
                  placeholder="EJ: C / SOL"
                  className="bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl pl-3 pr-8 py-2 text-xs text-blue-700 dark:text-blue-400 font-bold uppercase w-full focus:outline-none focus:border-blue-500 h-[38px] shadow-inner"
                />
                <button
                  type="button"
                  onClick={() => setOpenPicker((p) => (p === 'tono' ? null : 'tono'))}
                  aria-label="Elegir tono"
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 p-1 rounded-lg text-slate-400 hover:text-blue-600 dark:hover:text-blue-400 transition-colors"
                >
                  <ChevronDown className="h-3.5 w-3.5" />
                </button>
              </div>
              {openPicker === 'tono' && (
                <div className="absolute left-0 right-0 sm:w-56 top-full mt-1.5 z-40 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 p-2 shadow-xl grid grid-cols-4 gap-1">
                  {CHROMATICS_EN.map((t) => {
                    const label = translateChord(t, useSpanishNomenclature);
                    const isSelected = tonoOriginal && normalizeKey(tonoOriginal) === t;
                    return (
                      <button
                        key={t}
                        type="button"
                        onClick={() => {
                          setTonoOriginal(useSpanishNomenclature ? label : t);
                          setOpenPicker(null);
                        }}
                        className={`rounded-lg py-1.5 text-[11px] font-bold transition-colors border ${
                          isSelected
                            ? 'bg-blue-600 border-blue-500 text-white shadow-sm'
                            : 'bg-slate-50 dark:bg-slate-950 border-slate-200 dark:border-slate-800 text-slate-800 dark:text-slate-200 hover:border-blue-500'
                        }`}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* MODALIDAD Segmented Toggle */}
            <div>
              <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider mb-1 block">
                Modalidad
              </span>
              <div
                role="group"
                aria-label="Modalidad"
                className="grid grid-cols-2 gap-1 bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl p-1 h-[38px] shadow-inner"
              >
                {(['MAYOR', 'MENOR'] as const).map((mod) => {
                  const active = modalidad.toUpperCase() === mod;
                  return (
                    <button
                      key={mod}
                      type="button"
                      onClick={() => setModalidad(active ? '' : mod)}
                      className={`rounded-lg text-[11px] font-bold uppercase transition-colors ${
                        active
                          ? 'bg-indigo-600 text-white shadow-sm'
                          : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      {mod}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* GÉNERO Picker */}
            <div className="relative">
              <label
                htmlFor="creator-genero"
                className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider mb-1 block"
              >
                Género
              </label>
              <div className="relative">
                <input
                  id="creator-genero"
                  type="text"
                  autoComplete="off"
                  value={genero}
                  onFocus={() => setOpenPicker('genero')}
                  onChange={(e) => {
                    setGenero(e.target.value.toUpperCase());
                    setOpenPicker('genero');
                  }}
                  placeholder="GÉNERO"
                  className="bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl pl-3 pr-8 py-2 text-xs text-slate-900 dark:text-slate-100 font-bold uppercase w-full focus:outline-none focus:border-blue-500 h-[38px] shadow-inner"
                />
                {generosList.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setOpenPicker((p) => (p === 'genero' ? null : 'genero'))}
                    aria-label="Elegir género existente"
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 p-1 rounded-lg text-slate-400 hover:text-blue-600 dark:hover:text-blue-400 transition-colors"
                  >
                    <ChevronDown className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
              {openPicker === 'genero' && generosList.length > 0 && (
                <div className="absolute left-0 right-0 top-full mt-1.5 z-40 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 p-1.5 shadow-xl max-h-44 overflow-y-auto space-y-1">
                  {generosList
                    .filter((g) => !genero || g.includes(genero.trim().toUpperCase()))
                    .map((g) => (
                      <button
                        key={g}
                        type="button"
                        onClick={() => {
                          setGenero(g);
                          setOpenPicker(null);
                        }}
                        className={`w-full text-left rounded-lg px-2.5 py-1.5 text-[11px] font-bold uppercase transition-colors ${
                          genero.toUpperCase() === g
                            ? 'bg-blue-600 text-white'
                            : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                        }`}
                      >
                        {g}
                      </button>
                    ))}
                </div>
              )}
            </div>

            {/* RITMO Picker */}
            <div className="relative">
              <label
                htmlFor="creator-ritmo"
                className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider mb-1 block"
              >
                Ritmo
              </label>
              <div className="relative">
                <input
                  id="creator-ritmo"
                  type="text"
                  autoComplete="off"
                  value={ritmo}
                  onFocus={() => setOpenPicker('ritmo')}
                  onChange={(e) => {
                    setRitmo(e.target.value.toUpperCase());
                    setOpenPicker('ritmo');
                  }}
                  placeholder="RITMO"
                  className="bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl pl-3 pr-8 py-2 text-xs text-slate-900 dark:text-slate-100 font-bold uppercase w-full focus:outline-none focus:border-blue-500 h-[38px] shadow-inner"
                />
                {allRitmosList.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setOpenPicker((p) => (p === 'ritmo' ? null : 'ritmo'))}
                    aria-label="Elegir ritmo existente"
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 p-1 rounded-lg text-slate-400 hover:text-blue-600 dark:hover:text-blue-400 transition-colors"
                  >
                    <ChevronDown className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
              {openPicker === 'ritmo' && allRitmosList.length > 0 && (
                <div className="absolute left-0 right-0 top-full mt-1.5 z-40 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 p-1.5 shadow-xl max-h-44 overflow-y-auto space-y-1">
                  {allRitmosList
                    .filter((r) => !ritmo || r.includes(ritmo.trim().toUpperCase()))
                    .map((r) => (
                      <button
                        key={r}
                        type="button"
                        onClick={() => {
                          setRitmo(r);
                          setOpenPicker(null);
                        }}
                        className={`w-full text-left rounded-lg px-2.5 py-1.5 text-[11px] font-bold uppercase transition-colors ${
                          ritmo.toUpperCase() === r
                            ? 'bg-blue-600 text-white'
                            : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                        }`}
                      >
                        {r}
                      </button>
                    ))}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Rich ContentEditable Chart Area matching SongVisorView typography & line fit */}
        <div className="w-full flex flex-col min-h-[380px]">
          <div
            ref={editorRef}
            contentEditable
            suppressContentEditableWarning
            onInput={scheduleHistorySnapshot}
            onKeyUp={() => updateFormattingState()}
            onMouseUp={() => updateFormattingState()}
            onFocus={() => updateFormattingState()}
            onKeyDown={(e) => {
              const isCtrlOrCmd = e.ctrlKey || e.metaKey;
              const key = e.key.toLowerCase();
              if (e.key === 'Enter') {
                if (isBoldActive || selectedColor) {
                  const resetTextColor = document.documentElement.classList.contains('dark')
                    ? '#e2e8f0'
                    : '#0f172a';
                  window.setTimeout(() => {
                    try {
                      document.execCommand('bold', false);
                      document.execCommand('foreColor', false, resetTextColor);
                    } catch {
                      // ignore
                    }
                    setIsBoldActive(false);
                    setSelectedColor(null);
                  }, 0);
                }
              } else if (isCtrlOrCmd && key === 'z') {
                e.preventDefault();
                if (e.shiftKey) redo();
                else undo();
              } else if (isCtrlOrCmd && key === 'y') {
                e.preventDefault();
                redo();
              } else if (isCtrlOrCmd && key === 'b') {
                e.preventDefault();
                toggleBold();
              }
            }}
            onPaste={(e) => {
              e.preventDefault();
              const text = e.clipboardData.getData('text/plain');
              const cleanedText = text ? text.replace(/\u00A0/g, ' ') : '';
              try {
                document.execCommand('insertText', false, cleanedText);
              } catch {
                // ignore
              }
              scheduleHistorySnapshot();
            }}
            data-placeholder="Escribe la letra y acordes libres (ej. Em  G  D  G  o  DO  SOL)..."
            aria-label="Letra y acordes de la canción"
            style={{
              fontSize: `${editorFontSize}px`,
              lineHeight: 1.32,
            }}
            className="flex-1 w-full min-h-[380px] h-[54vh] bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl px-2.5 py-3 sm:px-8 sm:py-4 chord-font font-medium text-slate-900 dark:text-slate-200 overflow-y-auto overflow-x-auto focus:outline-none focus:border-blue-500 transition-colors shadow-inner select-text whitespace-pre"
          />
        </div>
      </div>
    </div>
  );
}
