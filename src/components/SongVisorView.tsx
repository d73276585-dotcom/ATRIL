import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Maximize2,
  Mic,
  Minimize2,
  Moon,
  PenSquare,
  RotateCcw,
  SlidersHorizontal,
  Sun,
} from 'lucide-react';
import type { Song } from '../types/repertoire';
import {
  buildRenderedChordChartLines,
  calcularSemitonos,
  getThemeAdaptiveTextColor,
  measureMaxFitFontSize,
  normalizeKey,
  translateChord,
} from '../utils/chords';
import {
  loadStageControlsPref,
  saveStageControlsPref,
} from '../utils/userPreferences';

interface SongVisorViewProps {
  song: Song;
  currentSongKey: string;
  showChords: boolean;
  useSpanishNomenclature: boolean;
  isAdminActive: boolean;
  isContentProtected?: boolean;
  isDark: boolean;
  isFullscreen: boolean;
  prevSong: Song | null;
  nextSong: Song | null;
  prevSongKeyLabel: string;
  nextSongKeyLabel: string;
  hasContextNavigation: boolean;
  onBack: () => void;
  onToggleChords: () => void;
  onOpenSingerModal: () => void;
  onOpenEditSong: () => void;
  onToggleTheme: () => void;
  onToggleFullscreen: () => void;
  onTranspose: (steps: number) => void;
  onResetKey: () => void;
  onNavigateContext: (direction: -1 | 1) => void;
}

export function SongVisorView({
  song,
  currentSongKey,
  showChords,
  useSpanishNomenclature,
  isAdminActive,
  isContentProtected = false,
  isDark,
  isFullscreen,
  prevSong,
  nextSong,
  prevSongKeyLabel,
  nextSongKeyLabel,
  hasContextNavigation,
  onBack,
  onToggleChords,
  onOpenSingerModal,
  onOpenEditSong,
  onToggleTheme,
  onToggleFullscreen,
  onTranspose,
  onResetKey,
  onNavigateContext,
}: SongVisorViewProps) {
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const preRef = useRef<HTMLPreElement | null>(null);

  // On PC (>= 640px), transpose + font row is enabled by default for quick editing/comfort;
  // on mobile (< 640px), collapsed by default to maximize vertical lyrics space.
  const [showStageControls, setShowStageControls] = useState<boolean>(() =>
    loadStageControlsPref(typeof window !== 'undefined' ? window.innerWidth >= 640 : false)
  );

  const [songFontSizes, setSongFontSizes] = useState<Record<string, number>>(() => {
    try {
      const raw = localStorage.getItem('atril_song_fonts');
      return raw ? (JSON.parse(raw) as Record<string, number>) : {};
    } catch {
      return {};
    }
  });
  const [globalFontSize, setGlobalFontSize] = useState<number>(() => {
    const raw = Number(localStorage.getItem('atril_global_font_size'));
    return Number.isFinite(raw) && raw >= 7 ? raw : 14;
  });
  const [isMobileViewport, setIsMobileViewport] = useState<boolean>(
    typeof window !== 'undefined' ? window.innerWidth < 640 : false
  );

  const semitones = useMemo(
    () => calcularSemitonos(song.tonoOriginal, currentSongKey),
    [song.tonoOriginal, currentSongKey]
  );

  const renderedLines = useMemo(
    () =>
      buildRenderedChordChartLines(
        song.letraConAcordes,
        semitones,
        useSpanishNomenclature,
        showChords
      ),
    [song.letraConAcordes, semitones, useSpanishNomenclature, showChords]
  );

  const plainLines = useMemo(
    () => renderedLines.map((segs) => segs.map((s) => s.text).join('')),
    [renderedLines]
  );

  const getDynamicMaxFontSize = useCallback(() => {
    const container = scrollContainerRef.current;
    if (!container) return 35;

    const containerStyles = window.getComputedStyle(container);
    const padX =
      (parseFloat(containerStyles.paddingLeft) || 0) +
      (parseFloat(containerStyles.paddingRight) || 0);
    const innerWidth = Math.max(60, container.clientWidth - padX);
    const preStyles = preRef.current
      ? window.getComputedStyle(preRef.current)
      : containerStyles;

    return measureMaxFitFontSize(innerWidth, plainLines, {
      minPx: 7,
      maxPx: 35,
      fontFamily: preStyles.fontFamily,
      isBoldLine: (_line, idx) => Boolean(renderedLines[idx]?.some((s) => s.bold || s.isChord)),
    });
  }, [plainLines, renderedLines]);

  const [dynamicMaxFont, setDynamicMaxFont] = useState(35);

  useEffect(() => {
    const updateMax = () => {
      setIsMobileViewport(window.innerWidth < 640);
      setDynamicMaxFont(getDynamicMaxFontSize());
    };
    updateMax();
    window.addEventListener('resize', updateMax);
    return () => window.removeEventListener('resize', updateMax);
  }, [getDynamicMaxFontSize]);

  const effectiveFontSize = useMemo(() => {
    let val = isMobileViewport ? globalFontSize : 14;
    if (song.id && songFontSizes[song.id] !== undefined) {
      val = Number(songFontSizes[song.id]);
    } else if (isMobileViewport && !localStorage.getItem('atril_global_font_size')) {
      val = showChords ? 11 : 13;
    }
    const maxAllowed = Math.max(8, dynamicMaxFont);
    return Math.round(Math.max(7, Math.min(maxAllowed, val)) * 100) / 100;
  }, [song.id, songFontSizes, globalFontSize, isMobileViewport, showChords, dynamicMaxFont]);

  const effectiveFontSizeRef = useRef(effectiveFontSize);
  effectiveFontSizeRef.current = effectiveFontSize;

  const setFontSizeForCurrentSong = useCallback(
    (newSize: number) => {
      const maxAllowed = getDynamicMaxFontSize();
      const clamped = Math.round(Math.max(7, Math.min(maxAllowed, newSize)) * 100) / 100;
      if (song.id) {
        setSongFontSizes((prev) => {
          const next = { ...prev, [song.id]: clamped };
          try {
            localStorage.setItem('atril_song_fonts', JSON.stringify(next));
          } catch {
            // ignore
          }
          return next;
        });
      } else {
        setGlobalFontSize(clamped);
        try {
          localStorage.setItem('atril_global_font_size', String(clamped));
        } catch {
          // ignore
        }
      }
    },
    [song.id, getDynamicMaxFontSize]
  );

  const resetAutoZoom = () => {
    if (!isMobileViewport) {
      setFontSizeForCurrentSong(Math.min(14, getDynamicMaxFontSize()));
      return;
    }
    const maxFit = getDynamicMaxFontSize();
    setFontSizeForCurrentSong(maxFit);
  };

  // Two-finger pinch-to-zoom clamped strictly to longest stanza line container border
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;

    let initialDist = 0;
    let initialSize = 14;

    const handleTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        initialDist = Math.hypot(
          e.touches[0].clientX - e.touches[1].clientX,
          e.touches[0].clientY - e.touches[1].clientY
        );
        initialSize = effectiveFontSizeRef.current;
      } else {
        initialDist = 0;
      }
    };

    const handleTouchMove = (e: TouchEvent) => {
      if (e.touches.length !== 2 || initialDist <= 0) return;
      if (e.cancelable) e.preventDefault();
      const currentDist = Math.hypot(
        e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY
      );
      const scale = currentDist / initialDist;
      setFontSizeForCurrentSong(initialSize * scale);
    };

    const handleTouchEnd = (e: TouchEvent) => {
      if (e.touches.length < 2) initialDist = 0;
    };

    el.addEventListener('touchstart', handleTouchStart, { passive: true });
    el.addEventListener('touchmove', handleTouchMove, { passive: false });
    el.addEventListener('touchend', handleTouchEnd, { passive: true });
    el.addEventListener('touchcancel', handleTouchEnd, { passive: true });

    return () => {
      el.removeEventListener('touchstart', handleTouchStart);
      el.removeEventListener('touchmove', handleTouchMove);
      el.removeEventListener('touchend', handleTouchEnd);
      el.removeEventListener('touchcancel', handleTouchEnd);
    };
  }, [setFontSizeForCurrentSong]);

  const isMinor = song.modalidad?.toUpperCase() === 'MENOR';
  const formattedKey = translateChord(normalizeKey(currentSongKey), useSpanishNomenclature);
  const fontStep = isMobileViewport ? 0.5 : 2;

  return (
    <div
      className={`h-full flex flex-col bg-white dark:bg-slate-950 relative flex-1 w-full mx-auto rounded-2xl overflow-hidden border border-slate-200 dark:border-slate-800 shadow-2xl ${
        isContentProtected ? 'protected-print-hide select-none' : ''
      }`}
    >
      {/* Top Action Bar (PC includes song title & key badge directly for balanced desktop ergonomics) */}
      <div className="flex items-center justify-between bg-slate-50/95 dark:bg-slate-900/95 backdrop-blur border-b border-slate-200 dark:border-slate-800 px-1.5 py-1.5 sm:px-3 sm:py-2 flex-shrink-0 z-10 w-full gap-1 sm:gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={onBack}
            aria-label="Volver atrás"
            className="bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 rounded-xl text-slate-700 dark:text-slate-200 transition text-xs font-semibold flex items-center justify-center min-w-[28px] sm:min-w-[34px] min-h-[30px] sm:min-h-[34px] shadow-sm shrink-0"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>

          {/* Desktop inline song identity (eliminates empty middle space on PC) */}
          <div className="hidden sm:flex items-center gap-2 min-w-0">
            <span className="bg-blue-50 dark:bg-blue-950 text-blue-700 dark:text-blue-300 text-[10px] font-mono font-bold px-1.5 py-0.5 rounded border border-blue-200 dark:border-blue-800 flex-shrink-0">
              #{song.id}
            </span>
            <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white uppercase tracking-wide truncate max-w-[280px] lg:max-w-[420px]">
              {song.titulo}
            </h2>
            <span className="text-sky-800 dark:text-amber-300 text-xs sm:text-sm font-black bg-sky-100 dark:bg-amber-500/20 border border-sky-300 dark:border-amber-400/50 px-2 py-0.5 rounded-lg shrink-0 select-none">
              {formattedKey}
              {isMinor && <span className="font-bold text-[11px] ml-0.5">m</span>}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-1 sm:gap-1.5 flex-shrink-0 justify-end">
          <button
            type="button"
            onClick={resetAutoZoom}
            className="bg-indigo-50 dark:bg-indigo-600/20 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-500/40 hover:bg-indigo-100 dark:hover:bg-indigo-600/40 px-1.5 sm:px-2.5 py-1 min-h-[30px] sm:min-h-[34px] rounded-xl text-[10px] sm:text-xs font-bold transition shadow-sm shrink-0"
            title={
              isMobileViewport
                ? 'Ajustar tamaño automáticamente al ancho de pantalla'
                : 'Restablecer tamaño cómodo (14px)'
            }
          >
            AUTO
          </button>

          <button
            type="button"
            onClick={onToggleChords}
            className={`px-1.5 sm:px-2.5 py-1 min-h-[30px] sm:min-h-[34px] rounded-xl text-[10px] sm:text-xs transition font-bold whitespace-nowrap shadow-sm border shrink-0 ${
              showChords
                ? 'bg-sky-100 dark:bg-amber-500/20 border-sky-300 dark:border-amber-400/50 text-sky-800 dark:text-amber-300'
                : 'bg-sky-50 dark:bg-amber-500/10 hover:bg-sky-100 dark:hover:bg-amber-500/20 border-sky-200 dark:border-amber-500/30 text-sky-700 dark:text-amber-200'
            }`}
          >
            <span className="sm:hidden">{showChords ? 'Ocultar' : 'Acordes'}</span>
            <span className="hidden sm:inline">
              {showChords ? 'Ocultar Acordes' : 'Mostrar Acordes'}
            </span>
          </button>

          <button
            type="button"
            onClick={() =>
              setShowStageControls((s) => {
                const next = !s;
                saveStageControlsPref(next);
                return next;
              })
            }
            aria-label="Ajustar tono y fuente"
            aria-expanded={showStageControls}
            title="Mostrar u ocultar controles de tono y fuente"
            className={`flex items-center justify-center min-w-[28px] sm:min-w-[34px] min-h-[30px] sm:min-h-[34px] rounded-xl text-xs transition shadow-sm border shrink-0 ${
              showStageControls
                ? 'bg-blue-600 border-blue-500 text-white'
                : 'bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
            }`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={onOpenSingerModal}
            aria-label="Tonos por Cantante"
            title="Tonos por Cantante"
            className="bg-indigo-50 dark:bg-indigo-600/20 hover:bg-indigo-100 dark:hover:bg-indigo-600/40 border border-indigo-200 dark:border-indigo-500/40 text-indigo-700 dark:text-indigo-300 flex items-center justify-center min-w-[28px] sm:min-w-[34px] min-h-[30px] sm:min-h-[34px] rounded-xl text-xs transition shadow-sm shrink-0"
          >
            <Mic className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
          </button>

          {isAdminActive && (
            <button
              type="button"
              onClick={onOpenEditSong}
              aria-label="Editar canción"
              title="Editar canción"
              className="bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 flex items-center justify-center min-w-[28px] sm:min-w-[34px] min-h-[30px] sm:min-h-[34px] rounded-xl text-xs transition shadow-sm shrink-0"
            >
              <PenSquare className="h-3.5 w-3.5" />
            </button>
          )}

          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={isDark ? 'Cambiar a tema claro' : 'Cambiar a tema oscuro'}
            title={isDark ? 'Modo Día' : 'Modo Nocturno'}
            className="bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 flex items-center justify-center min-w-[28px] sm:min-w-[34px] min-h-[30px] sm:min-h-[34px] rounded-xl text-xs transition shadow-sm shrink-0"
          >
            {isDark ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
          </button>

          <button
            type="button"
            onClick={onToggleFullscreen}
            aria-label={isFullscreen ? 'Salir de pantalla completa' : 'Pantalla completa'}
            title={isFullscreen ? 'Salir de pantalla completa' : 'Pantalla completa'}
            className="bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 flex items-center justify-center min-w-[28px] sm:min-w-[34px] min-h-[30px] sm:min-h-[34px] rounded-xl text-xs transition shadow-sm shrink-0"
          >
            {isFullscreen ? (
              <Minimize2 className="h-3.5 w-3.5" />
            ) : (
              <Maximize2 className="h-3.5 w-3.5" />
            )}
          </button>
        </div>
      </div>

      {/* Mobile-only Slim Title + Key Badge Row */}
      <div className="sm:hidden bg-slate-50/90 dark:bg-slate-900/90 border-b border-slate-200 dark:border-slate-800 px-2.5 py-1.5 flex items-center justify-between gap-2 flex-shrink-0 z-10 w-full">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <span className="bg-blue-50 dark:bg-blue-950 text-blue-700 dark:text-blue-300 text-[10px] font-mono font-bold px-1.5 py-0.5 rounded border border-blue-200 dark:border-blue-800 flex-shrink-0">
            #{song.id}
          </span>
          <h2 className="text-sm font-bold text-slate-900 dark:text-white uppercase tracking-wide truncate">
            {song.titulo}
          </h2>
          <span className="text-sky-800 dark:text-amber-300 text-xs font-black bg-sky-100 dark:bg-amber-500/20 border border-sky-300 dark:border-amber-400/50 px-2 py-0.5 rounded-lg shrink-0 select-none">
            {formattedKey}
            {isMinor && <span className="font-bold text-[11px] ml-0.5">m</span>}
          </span>
        </div>
      </div>

      {/* Transpose + Font Controls (open by default on PC, collapsible on mobile) */}
      {showStageControls && (
        <div className="bg-slate-100/90 dark:bg-slate-900/95 border-b border-slate-200 dark:border-slate-800 px-2.5 sm:px-4 py-1.5 flex items-center justify-between gap-2 flex-wrap flex-shrink-0 z-10">
          <div className="flex items-center bg-white dark:bg-slate-950 px-1.5 py-1 rounded-xl border border-blue-200 dark:border-blue-900/50 shadow-inner">
            <span className="text-[11px] text-slate-600 dark:text-slate-300 font-bold px-1 whitespace-nowrap">
              Tono:
            </span>
            <div className="flex items-center gap-1 ml-1">
              <button
                type="button"
                onClick={onResetKey}
                aria-label="Restaurar tono original"
                title="Restaurar Tono Original"
                className="w-7 h-7 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-lg text-slate-700 dark:text-slate-300 flex items-center justify-center shadow-sm"
              >
                <RotateCcw className="h-3 w-3" />
              </button>
              <button
                type="button"
                onClick={() => onTranspose(-1)}
                aria-label="Bajar medio tono"
                className="w-7 h-7 bg-slate-100 dark:bg-slate-800 hover:bg-blue-600 hover:text-white rounded-lg text-sm font-bold text-slate-800 dark:text-white shadow-sm flex items-center justify-center transition-colors"
              >
                -
              </button>
              <button
                type="button"
                onClick={() => onTranspose(1)}
                aria-label="Subir medio tono"
                className="w-7 h-7 bg-slate-100 dark:bg-slate-800 hover:bg-blue-600 hover:text-white rounded-lg text-sm font-bold text-slate-800 dark:text-white shadow-sm flex items-center justify-center transition-colors"
              >
                +
              </button>
            </div>
          </div>

          <div className="flex items-center gap-1 bg-white dark:bg-slate-950 p-1 rounded-xl border border-slate-200 dark:border-slate-800 shadow-inner">
            <button
              type="button"
              onClick={() => setFontSizeForCurrentSong(effectiveFontSize - fontStep)}
              aria-label="Reducir tamaño de letra"
              className="w-7 h-7 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-lg font-bold text-xs text-slate-800 dark:text-white shadow-sm flex items-center justify-center"
            >
              A-
            </button>
            <span className="font-mono text-[11px] text-blue-600 dark:text-blue-400 w-11 text-center font-bold">
              {isMobileViewport ? effectiveFontSize.toFixed(1) : `${Math.round(effectiveFontSize)}px`}
            </span>
            <button
              type="button"
              onClick={() => setFontSizeForCurrentSong(effectiveFontSize + fontStep)}
              aria-label="Aumentar tamaño de letra"
              className="w-7 h-7 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-lg font-bold text-xs text-slate-800 dark:text-white shadow-sm flex items-center justify-center"
            >
              A+
            </button>
          </div>
        </div>
      )}

      {/* Lyrics & Chords Viewport (strict horizontal border protection for pinch-to-zoom) */}
      <div
        ref={scrollContainerRef}
        onContextMenu={isContentProtected ? (e) => e.preventDefault() : undefined}
        onCopy={isContentProtected ? (e) => e.preventDefault() : undefined}
        onCut={isContentProtected ? (e) => e.preventDefault() : undefined}
        onDragStart={isContentProtected ? (e) => e.preventDefault() : undefined}
        className={`flex-1 overflow-y-auto overflow-x-hidden px-2.5 sm:px-8 pt-2 pb-6 sm:pt-3 bg-white dark:bg-slate-950 w-full ${
          isContentProtected ? 'select-none protected-lyrics-surface' : 'select-text'
        }`}
        style={{ touchAction: 'pan-y' }}
      >
        <pre
          ref={preRef}
          draggable={isContentProtected ? false : undefined}
          className={`chord-font text-slate-900 dark:text-white font-medium m-0 whitespace-pre ${
            isContentProtected ? 'select-none protected-lyrics-surface' : ''
          }`}
          style={{
            fontSize: `${effectiveFontSize}px`,
            lineHeight: showChords ? 1.32 : 1.24,
          }}
        >
          {renderedLines.map((segments, lineIdx) => (
            <span key={lineIdx} className="block min-h-[1em]">
              {segments.length === 0 ? (
                '\u00A0'
              ) : (
                segments.map((seg, segIdx) => (
                  <span
                    key={segIdx}
                    className={seg.isChord ? 'chord-token' : undefined}
                    style={{
                      fontWeight: seg.bold || seg.isChord ? 700 : undefined,
                      color: seg.isChord
                        ? undefined
                        : getThemeAdaptiveTextColor(seg.color, isDark),
                    }}
                  >
                    {seg.text}
                  </span>
                ))
              )}
            </span>
          ))}
        </pre>
      </div>

      {/* Bottom Next / Previous Song Bar */}
      {hasContextNavigation && (
        <div className="bg-slate-50 dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 p-2 flex justify-between items-center z-20 w-full flex-shrink-0 shadow-lg gap-2">
          <button
            type="button"
            disabled={!prevSong}
            onClick={() => onNavigateContext(-1)}
            className={`flex-1 px-3 py-1.5 sm:py-2 rounded-xl transition flex items-center gap-2 text-xs overflow-hidden border ${
              prevSong
                ? 'bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-900 dark:text-white hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer'
                : 'opacity-40 cursor-not-allowed bg-slate-100 dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-400 dark:text-slate-500'
            }`}
          >
            <ChevronLeft className="h-4 w-4 text-slate-400 shrink-0" />
            <div className="flex flex-col min-w-0 text-left flex-1">
              <span className="font-bold text-emerald-700 dark:text-emerald-400 truncate text-xs sm:text-sm leading-tight uppercase">
                {prevSong ? prevSong.titulo : 'Inicio'}
              </span>
              {prevSong && (
                <span className="text-[10px] text-emerald-600 dark:text-emerald-300 font-mono font-bold mt-0.5">
                  {prevSongKeyLabel}
                </span>
              )}
            </div>
          </button>

          <button
            type="button"
            disabled={!nextSong}
            onClick={() => onNavigateContext(1)}
            className={`flex-1 px-3 py-1.5 sm:py-2 rounded-xl transition flex items-center justify-between text-xs overflow-hidden border ${
              nextSong
                ? 'bg-blue-50 dark:bg-blue-900/30 border-blue-200 dark:border-blue-500/40 text-slate-900 dark:text-white hover:bg-blue-100 dark:hover:bg-blue-800/40 cursor-pointer'
                : 'opacity-40 cursor-not-allowed bg-slate-100 dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-400 dark:text-slate-500'
            }`}
          >
            <div className="flex flex-col min-w-0 text-right flex-1">
              <span className="font-bold text-blue-800 dark:text-blue-100 truncate text-xs sm:text-sm leading-tight uppercase">
                {nextSong ? nextSong.titulo : 'Fin'}
              </span>
              {nextSong && (
                <span className="text-[10px] text-blue-600 dark:text-blue-300 font-mono font-bold mt-0.5">
                  {nextSongKeyLabel}
                </span>
              )}
            </div>
            <ChevronRight className="h-4 w-4 text-blue-600 dark:text-blue-300 shrink-0 ml-2" />
          </button>
        </div>
      )}
    </div>
  );
}
