import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import type {
  AtrilView,
  ContextMode,
  RepertoriosMap,
  SingerSelectModalState,
  Song,
  WorkspaceSession,
} from '../types/repertoire';
import {
  CHROMATICS_EN,
  getDisplayKeyAndModalityText,
  normalizeKey,
} from '../utils/chords';
import { getGlobalSingerStorageKey } from '../utils/activation';
import {
  isEditableEventTarget,
  shouldBlockProtectedContentShortcut,
} from '../utils/contentProtection';
import {
  getNextRepertoireMeta,
  mergeCorrelativeSingersOrder,
  sortSongsCorrelative,
} from '../utils/correlativeOrder';
import {
  clearSongTransposition,
  getSavedSongTransposition,
  getWorkspacePreferenceKey,
  loadMusicianViewPref,
  loadRepHeaderPref,
  saveMusicianViewPref,
  saveRepHeaderPref,
  saveSongTransposition,
} from '../utils/userPreferences';
import { AtrilHeader } from './AtrilHeader';
import { AtrilHomeView } from './AtrilHomeView';
import { RepertorioDetailView } from './RepertorioDetailView';
import { SongVisorView } from './SongVisorView';
import { SongCreatorView } from './SongCreatorView';
import { SingerKeysModal, SingerSelectModal } from './SingerModals';

export interface WorkspaceNavigationState {
  view: AtrilView;
  activeContextMode: ContextMode;
  activeGenero: string;
  activeRitmo: string;
  activeRepertorio: string;
  activeSongId: string;
  currentPlayingIndex: number;
  modal: 'none' | 'singer-select' | 'singer-keys';
}

export interface ExternalWorkspaceNavCommand extends WorkspaceNavigationState {
  seq: number;
}

interface AtrilWorkspaceProps {
  session: WorkspaceSession;
  deviceId?: string;
  isOnline: boolean;
  songs: Song[];
  repertorios: RepertoriosMap;
  ritmosOrder: string[];
  isSyncing: boolean;
  isDark: boolean;
  onToggleTheme: () => void;
  isFullscreen: boolean;
  onToggleFullscreen: () => void;
  onReloadFromCloud: () => void;
  onBackToHub: () => void;
  onOpenShareModal: () => void;
  onDeleteGroup?: () => void;
  trashCount?: number;
  onOpenTrashSummary?: () => void;
  onOpenImportModal?: () => void;
  importButtonLabel?: string;
  onSaveSong: (draft: {
    id?: string;
    titulo: string;
    tonoOriginal: string;
    modalidad: string;
    genero: string;
    ritmo: string;
    letraConAcordes: string;
  }) => Promise<Song | null> | Song | null;
  onDeleteSong: (song: Song) => void;
  onUpdateSingerKey: (songId: string, singerName: string, tono: string | null) => void;
  onSaveRepertorios: (nextReps: RepertoriosMap) => void;
  onDeleteRepertorio: (repId: string, onDeleted?: () => void) => void;
  onSaveSongsOrder: (nextSongs: Song[]) => void;
  onSaveRitmosOrder: (nextOrder: string[]) => void;
  onDeleteContextSinger: (singerName: string, onDeleted?: () => void) => void;
  syncNotice?: { message: string; needsReconnect?: boolean } | null;
  onDismissSyncNotice?: () => void;
  onReconnectGoogle?: () => void;
  initialNavigation?: Partial<WorkspaceNavigationState> | null;
  externalNavCommand?: ExternalWorkspaceNavCommand | null;
  onNavigationChange?: (nav: WorkspaceNavigationState) => void;
  onRequestBack?: () => boolean;
}

export function AtrilWorkspace({
  session,
  deviceId,
  isOnline,
  songs,
  repertorios,
  ritmosOrder,
  isSyncing,
  isDark,
  onToggleTheme,
  isFullscreen,
  onToggleFullscreen,
  onReloadFromCloud,
  onBackToHub,
  onOpenShareModal,
  onDeleteGroup,
  trashCount = 0,
  onOpenTrashSummary,
  onOpenImportModal,
  importButtonLabel,
  onSaveSong,
  onDeleteSong,
  onUpdateSingerKey,
  onSaveRepertorios,
  onDeleteRepertorio,
  onSaveSongsOrder,
  onSaveRitmosOrder,
  onDeleteContextSinger,
  syncNotice,
  onDismissSyncNotice,
  onReconnectGoogle,
  initialNavigation,
  externalNavCommand,
  onNavigationChange,
  onRequestBack,
}: AtrilWorkspaceProps) {
  const [currentView, setCurrentView] = useState<AtrilView>(() =>
    initialNavigation?.view && initialNavigation.view !== 'creador'
      ? initialNavigation.view
      : 'generos'
  );
  const [activeContextMode, setActiveContextMode] = useState<ContextMode>(
    () => initialNavigation?.activeContextMode || 'generos'
  );
  const [activeGenero, setActiveGenero] = useState(() => initialNavigation?.activeGenero || '');
  const [activeRitmo, setActiveRitmo] = useState(() => initialNavigation?.activeRitmo || '');
  const [activeRepertorio, setActiveRepertorio] = useState(
    () => initialNavigation?.activeRepertorio || 'rep1'
  );
  const [currentPlayingIndex, setCurrentPlayingIndex] = useState(
    () => initialNavigation?.currentPlayingIndex ?? -1
  );

  const [musicianViewMode, setMusicianViewMode] = useState<boolean>(() => loadMusicianViewPref());
  const canAdmin = session.isAdmin;
  const isAdminActive = canAdmin && !musicianViewMode;
  const isContentProtected = !session.isAdmin;

  const workspacePrefKey = useMemo(
    () => getWorkspacePreferenceKey(session),
    [session.mode, session.spreadsheetId, session.clientKey, session.workspaceName]
  );

  const [searchTerm, setSearchTerm] = useState('');
  const [showHeaderInRep, setShowHeaderInRep] = useState<boolean>(() => loadRepHeaderPref());
  const [useSpanishNomenclature, setUseSpanishNomenclature] = useState<boolean>(() => {
    return localStorage.getItem('atril_nomenclatura') === 'es';
  });
  const singerStorageKey = useMemo(
    () => getGlobalSingerStorageKey(session),
    [session.mode, session.spreadsheetId, session.workspaceName]
  );

  const [globalActiveSinger, setGlobalActiveSinger] = useState<string>(() => {
    return localStorage.getItem(getGlobalSingerStorageKey(session)) || '';
  });

  useEffect(() => {
    const syncSingerFromStorage = () => {
      setGlobalActiveSinger(localStorage.getItem(singerStorageKey) || '');
    };
    syncSingerFromStorage();

    const handleStorage = (e: StorageEvent) => {
      if (e.key === null || e.key === singerStorageKey) {
        syncSingerFromStorage();
      }
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        syncSingerFromStorage();
      }
    };
    window.addEventListener('storage', handleStorage);
    window.addEventListener('focus', syncSingerFromStorage);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener('focus', syncSingerFromStorage);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [singerStorageKey]);

  const [showChords, setShowChords] = useState<boolean>(() => {
    return localStorage.getItem('atril_show_chords') === 'true';
  });

  const [activeSongId, setActiveSongId] = useState<string>(
    () => initialNavigation?.activeSongId || ''
  );
  const [currentSongKey, setCurrentSongKey] = useState<string>('C');
  const [editingSong, setEditingSong] = useState<Song | null>(null);

  const [singerSelectModal, setSingerSelectModal] = useState<SingerSelectModalState>({
    isOpen: false,
    type: 'global',
    songId: null,
    currentValue: '',
  });
  const [showSingerKeysModal, setShowSingerKeysModal] = useState(false);

  const lastAppliedCommandSeqRef = useRef<number>(0);
  const skipNextNavEmitRef = useRef<boolean>(false);
  const didInitRestoredSongKeyRef = useRef<boolean>(false);

  const orderedSongs = useMemo(() => sortSongsCorrelative(songs), [songs]);

  const activeSong = useMemo(
    () => orderedSongs.find((s) => String(s.id) === String(activeSongId)) || null,
    [orderedSongs, activeSongId]
  );

  // If an admin deletes the active song during a live background refresh, return to genres list cleanly
  useEffect(() => {
    if (currentView === 'visor' && activeSongId && !activeSong) {
      setActiveSongId('');
      setCurrentView('generos');
    }
  }, [currentView, activeSongId, activeSong]);

  const resolveKeyForSong = useCallback(
    (song: Song, mode: ContextMode, repId: string): string => {
      const savedTransposition = getSavedSongTransposition(workspacePrefKey, song.id);
      if (savedTransposition) {
        return normalizeKey(savedTransposition);
      }
      let singer = globalActiveSinger;
      if (mode === 'repertorio') {
        const rep = repertorios[repId];
        singer = rep?.cantantesCanciones?.[song.id] || rep?.cantante || '';
      }
      const singerKey = singer ? song.tonosCantantes?.[singer.toUpperCase()] : undefined;
      return normalizeKey(singerKey || song.tonoOriginal);
    },
    [workspacePrefKey, globalActiveSinger, repertorios]
  );

  useEffect(() => {
    if (didInitRestoredSongKeyRef.current) return;
    if (currentView === 'visor' && activeSong) {
      didInitRestoredSongKeyRef.current = true;
      setCurrentSongKey(resolveKeyForSong(activeSong, activeContextMode, activeRepertorio));
    }
  }, [currentView, activeSong, activeContextMode, activeRepertorio, resolveKeyForSong]);

  // Apply popstate / external navigation commands from App.tsx
  useEffect(() => {
    if (!externalNavCommand || externalNavCommand.seq === lastAppliedCommandSeqRef.current) {
      return;
    }
    lastAppliedCommandSeqRef.current = externalNavCommand.seq;
    skipNextNavEmitRef.current = true;

    const targetView =
      externalNavCommand.view === 'creador' && !editingSong
        ? 'generos'
        : externalNavCommand.view;

    setCurrentView(targetView);
    setActiveContextMode(externalNavCommand.activeContextMode);
    setActiveGenero(externalNavCommand.activeGenero);
    setActiveRitmo(externalNavCommand.activeRitmo);
    setActiveRepertorio(externalNavCommand.activeRepertorio || 'rep1');
    setActiveSongId(externalNavCommand.activeSongId || '');
    setCurrentPlayingIndex(externalNavCommand.currentPlayingIndex ?? -1);

    if (externalNavCommand.modal === 'singer-keys') {
      setShowSingerKeysModal(true);
      setSingerSelectModal((s) => ({ ...s, isOpen: false }));
    } else if (externalNavCommand.modal === 'singer-select') {
      setShowSingerKeysModal(false);
    } else {
      setShowSingerKeysModal(false);
      setSingerSelectModal((s) => (s.isOpen ? { ...s, isOpen: false } : s));
    }

    if (targetView === 'visor' && externalNavCommand.activeSongId) {
      const targetSong = orderedSongs.find(
        (s) => String(s.id) === String(externalNavCommand.activeSongId)
      );
      if (targetSong) {
        setCurrentSongKey(
          resolveKeyForSong(
            targetSong,
            externalNavCommand.activeContextMode,
            externalNavCommand.activeRepertorio || 'rep1'
          )
        );
      }
    }
  }, [externalNavCommand, editingSong, orderedSongs, resolveKeyForSong]);

  const activeWorkspaceModal: WorkspaceNavigationState['modal'] = showSingerKeysModal
    ? 'singer-keys'
    : singerSelectModal.isOpen
      ? 'singer-select'
      : 'none';

  useEffect(() => {
    if (!onNavigationChange) return;
    if (skipNextNavEmitRef.current) {
      skipNextNavEmitRef.current = false;
      return;
    }
    onNavigationChange({
      view: currentView,
      activeContextMode,
      activeGenero,
      activeRitmo,
      activeRepertorio,
      activeSongId,
      currentPlayingIndex,
      modal: activeWorkspaceModal,
    });
  }, [
    onNavigationChange,
    currentView,
    activeContextMode,
    activeGenero,
    activeRitmo,
    activeRepertorio,
    activeSongId,
    currentPlayingIndex,
    activeWorkspaceModal,
  ]);

  // Strict read-only content protection for members (join-group / !session.isAdmin)
  useEffect(() => {
    if (typeof document === 'undefined') return;
    if (!isContentProtected) {
      document.body.classList.remove('atril-print-protected');
      return;
    }

    document.body.classList.add('atril-print-protected');

    const blockCopyOrCut = (e: ClipboardEvent) => {
      if (isEditableEventTarget(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
      try {
        e.clipboardData?.setData('text/plain', '');
      } catch {
        // ignore clipboard write restriction
      }
    };

    const blockPointerOrSelection = (e: Event) => {
      if (isEditableEventTarget(e.target)) return;
      e.preventDefault();
    };

    const blockShortcuts = (e: KeyboardEvent) => {
      if (
        shouldBlockProtectedContentShortcut({
          key: e.key,
          code: e.code,
          ctrlKey: e.ctrlKey,
          metaKey: e.metaKey,
          shiftKey: e.shiftKey,
          altKey: e.altKey,
          isEditableTarget: isEditableEventTarget(e.target),
        })
      ) {
        e.preventDefault();
        e.stopPropagation();
      }
    };

    const blockPrint = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
    };

    document.addEventListener('copy', blockCopyOrCut, { capture: true });
    document.addEventListener('cut', blockCopyOrCut, { capture: true });
    document.addEventListener('contextmenu', blockPointerOrSelection, { capture: true });
    document.addEventListener('selectstart', blockPointerOrSelection, { capture: true });
    document.addEventListener('dragstart', blockPointerOrSelection, { capture: true });
    window.addEventListener('keydown', blockShortcuts, { capture: true });
    window.addEventListener('beforeprint', blockPrint, { capture: true });

    return () => {
      document.body.classList.remove('atril-print-protected');
      document.removeEventListener('copy', blockCopyOrCut, { capture: true });
      document.removeEventListener('cut', blockCopyOrCut, { capture: true });
      document.removeEventListener('contextmenu', blockPointerOrSelection, { capture: true });
      document.removeEventListener('selectstart', blockPointerOrSelection, { capture: true });
      document.removeEventListener('dragstart', blockPointerOrSelection, { capture: true });
      window.removeEventListener('keydown', blockShortcuts, { capture: true });
      window.removeEventListener('beforeprint', blockPrint, { capture: true });
    };
  }, [isContentProtected]);

  const singersOrderStorageKey = `${singerStorageKey}__singers_order`;
  const [singersOrder, setSingersOrder] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem(`${getGlobalSingerStorageKey(session)}__singers_order`);
      const parsed = raw ? (JSON.parse(raw) as unknown) : [];
      return Array.isArray(parsed) ? parsed.map(String) : [];
    } catch {
      return [];
    }
  });

  useEffect(() => {
    try {
      const raw = localStorage.getItem(singersOrderStorageKey);
      const parsed = raw ? (JSON.parse(raw) as unknown) : [];
      const base = Array.isArray(parsed) ? parsed.map(String) : [];
      const merged = mergeCorrelativeSingersOrder(base, orderedSongs, repertorios);
      setSingersOrder(merged);
      localStorage.setItem(singersOrderStorageKey, JSON.stringify(merged));
    } catch {
      setSingersOrder(mergeCorrelativeSingersOrder([], orderedSongs, repertorios));
    }
  }, [singersOrderStorageKey, orderedSongs, repertorios]);

  const availableSingers = useMemo(
    () => mergeCorrelativeSingersOrder(singersOrder, orderedSongs, repertorios),
    [singersOrder, orderedSongs, repertorios]
  );

  useEffect(() => {
    if (globalActiveSinger && !availableSingers.includes(globalActiveSinger)) {
      setGlobalActiveSinger('');
      try {
        localStorage.removeItem(singerStorageKey);
      } catch {
        // ignore
      }
    }
  }, [availableSingers, globalActiveSinger, singerStorageKey]);

  const generosList = useMemo(() => {
    const set = new Set<string>();
    orderedSongs.forEach((s) => {
      if (s.genero) set.add(s.genero.toUpperCase());
    });
    return Array.from(set).sort();
  }, [orderedSongs]);

  const allRitmosList = useMemo(() => {
    const set = new Set<string>();
    orderedSongs.forEach((s) => {
      if (s.ritmo) set.add(s.ritmo.toUpperCase());
    });
    return Array.from(set).sort();
  }, [orderedSongs]);

  const ritmosOfActiveGenero = useMemo(() => {
    const set = new Set<string>();
    orderedSongs
      .filter((s) => s.genero.toUpperCase() === activeGenero.toUpperCase())
      .forEach((s) => {
        if (s.ritmo) set.add(s.ritmo.toUpperCase());
      });
    const arr = Array.from(set);
    if (!ritmosOrder || ritmosOrder.length === 0) return arr.sort();
    return arr.sort((a, b) => {
      const idxA = ritmosOrder.indexOf(a);
      const idxB = ritmosOrder.indexOf(b);
      if (idxA === -1 && idxB === -1) return a.localeCompare(b);
      if (idxA === -1) return 1;
      if (idxB === -1) return -1;
      return idxA - idxB;
    });
  }, [orderedSongs, activeGenero, ritmosOrder]);

  const songsInActiveRitmo = useMemo(
    () =>
      orderedSongs.filter(
        (s) =>
          s.genero.toUpperCase() === activeGenero.toUpperCase() &&
          s.ritmo.toUpperCase() === activeRitmo.toUpperCase()
      ),
    [orderedSongs, activeGenero, activeRitmo]
  );

  const filteredSongs = useMemo(() => {
    if (!searchTerm.trim()) return orderedSongs;
    const q = searchTerm.toLowerCase();
    return orderedSongs.filter(
      (s) =>
        s.titulo.toLowerCase().includes(q) ||
        s.genero.toLowerCase().includes(q) ||
        s.ritmo.toLowerCase().includes(q) ||
        String(s.id).toLowerCase().includes(q)
    );
  }, [orderedSongs, searchTerm]);

  const getEffectiveSingerForSong = useCallback(
    (songId: string, forceRep = false): string => {
      if (forceRep || activeContextMode === 'repertorio') {
        const rep = repertorios[activeRepertorio];
        if (rep?.cantantesCanciones?.[songId]) {
          return rep.cantantesCanciones[songId];
        }
        if (rep?.cantante) return rep.cantante;
        return '';
      }
      return globalActiveSinger;
    },
    [activeContextMode, repertorios, activeRepertorio, globalActiveSinger]
  );

  const getContextKeyLabel = useCallback(
    (song: Song): string => {
      const singer = getEffectiveSingerForSong(song.id);
      const singerKey = singer ? song.tonosCantantes?.[singer.toUpperCase()] : undefined;
      const targetKey = singerKey || song.tonoOriginal;
      return getDisplayKeyAndModalityText(targetKey, song.modalidad, useSpanishNomenclature);
    },
    [getEffectiveSingerForSong, useSpanishNomenclature]
  );

  const playSong = useCallback(
    (song: Song, mode: ContextMode, repIndex = -1) => {
      setActiveSongId(song.id);
      setActiveContextMode(mode);
      if (mode === 'repertorio') {
        setCurrentPlayingIndex(repIndex);
      }
      didInitRestoredSongKeyRef.current = true;
      setCurrentSongKey(resolveKeyForSong(song, mode, activeRepertorio));
      setCurrentView('visor');
    },
    [resolveKeyForSong, activeRepertorio]
  );

  const contextListIds = useMemo(() => {
    if (activeContextMode === 'busqueda' || searchTerm) {
      return filteredSongs.map((s) => s.id);
    }
    if (activeContextMode === 'lista_genero') {
      return songsInActiveRitmo.map((s) => s.id);
    }
    if (activeContextMode === 'repertorio') {
      return repertorios[activeRepertorio]?.canciones || [];
    }
    return [];
  }, [activeContextMode, searchTerm, filteredSongs, songsInActiveRitmo, repertorios, activeRepertorio]);

  const activeIndexInContext = useMemo(() => {
    if (activeContextMode === 'repertorio') return currentPlayingIndex;
    return contextListIds.findIndex((id) => String(id) === String(activeSongId));
  }, [activeContextMode, currentPlayingIndex, contextListIds, activeSongId]);

  const prevSong = useMemo(() => {
    if (activeIndexInContext <= 0) return null;
    const prevId = contextListIds[activeIndexInContext - 1];
    return songs.find((s) => String(s.id) === String(prevId)) || null;
  }, [activeIndexInContext, contextListIds, songs]);

  const nextSong = useMemo(() => {
    if (activeIndexInContext < 0 || activeIndexInContext >= contextListIds.length - 1) return null;
    const nextId = contextListIds[activeIndexInContext + 1];
    return songs.find((s) => String(s.id) === String(nextId)) || null;
  }, [activeIndexInContext, contextListIds, songs]);

  const handleNavigateContext = (direction: -1 | 1) => {
    const targetIdx = activeIndexInContext + direction;
    if (targetIdx < 0 || targetIdx >= contextListIds.length) return;
    const targetId = contextListIds[targetIdx];
    const targetSong = songs.find((s) => String(s.id) === String(targetId));
    if (targetSong) {
      playSong(targetSong, activeContextMode, targetIdx);
    }
  };

  const handleBackNavigation = () => {
    if (currentView === 'visor') {
      if (activeContextMode === 'repertorio') {
        setCurrentView('repertorio_detalle');
      } else if (activeContextMode === 'lista_genero') {
        setCurrentView('lista_genero');
      } else {
        setCurrentView('generos');
      }
      return;
    }
    if (currentView === 'creador') {
      setCurrentView(editingSong ? 'visor' : 'generos');
      return;
    }
    if (currentView === 'lista_genero') {
      setCurrentView('ritmos_genero');
      return;
    }
    if (currentView === 'ritmos_genero' || currentView === 'repertorio_detalle') {
      setCurrentView('generos');
      return;
    }
    onBackToHub();
  };

  const triggerBack = () => {
    if (onRequestBack && onRequestBack()) {
      return;
    }
    handleBackNavigation();
  };

  const closeWorkspaceModal = (fallbackClose: () => void) => {
    fallbackClose();
  };

  const handleAddRepertorio = () => {
    if (!isAdminActive) return;
    const { nextKey, defaultName } = getNextRepertoireMeta(repertorios);
    const nextReps: RepertoriosMap = {
      ...repertorios,
      [nextKey]: {
        id: nextKey,
        nombre: defaultName,
        cantante: '',
        canciones: [],
        cantantesCanciones: {},
        colores: {},
      },
    };
    onSaveRepertorios(nextReps);
    setActiveRepertorio(nextKey);
    setCurrentView('repertorio_detalle');
  };

  const handleSelectSingerOption = (singerName: string) => {
    const { type, songId } = singerSelectModal;
    if (type === 'global') {
      setGlobalActiveSinger(singerName);
      localStorage.setItem(singerStorageKey, singerName);
    } else if (type === 'repertorio_general') {
      const rep = repertorios[activeRepertorio];
      if (rep) {
        onSaveRepertorios({
          ...repertorios,
          [activeRepertorio]: { ...rep, cantante: singerName },
        });
      }
    } else if (type === 'repertorio_cancion' && songId) {
      const rep = repertorios[activeRepertorio];
      if (rep) {
        onSaveRepertorios({
          ...repertorios,
          [activeRepertorio]: {
            ...rep,
            cantantesCanciones: {
              ...(rep.cantantesCanciones || {}),
              [songId]: singerName,
            },
          },
        });
      }
    }
    closeWorkspaceModal(() => setSingerSelectModal((s) => ({ ...s, isOpen: false })));
  };

  const handleReorderRitmos = useCallback(
    (oldIndex: number, newIndex: number) => {
      const arr = [...ritmosOfActiveGenero];
      const [moved] = arr.splice(oldIndex, 1);
      if (!moved) return;
      arr.splice(newIndex, 0, moved);
      const rest = (ritmosOrder || []).filter((r) => !arr.includes(r));
      onSaveRitmosOrder([...rest, ...arr]);
    },
    [ritmosOfActiveGenero, ritmosOrder, onSaveRitmosOrder]
  );

  const handleReorderSongsSubset = useCallback(
    (context: 'lista_genero' | 'busqueda', oldIndex: number, newIndex: number) => {
      const sublist = context === 'lista_genero' ? songsInActiveRitmo : filteredSongs;
      const movedItem = sublist[oldIndex];
      const targetItem = sublist[newIndex];
      if (!movedItem || !targetItem) return;
      const oldGlobal = songs.findIndex((s) => String(s.id) === String(movedItem.id));
      const newGlobal = songs.findIndex((s) => String(s.id) === String(targetItem.id));
      if (oldGlobal === -1 || newGlobal === -1) return;
      const copy = [...songs];
      const [moved] = copy.splice(oldGlobal, 1);
      copy.splice(newGlobal, 0, moved);
      const reindexed = copy.map((s, i) => ({ ...s, orden: i + 1 }));
      onSaveSongsOrder(reindexed);
    },
    [songsInActiveRitmo, filteredSongs, songs, onSaveSongsOrder]
  );

  const repKeysCount = Object.keys(repertorios).length;
  const activeRepObj = repertorios[activeRepertorio];
  const hideMainHeader =
    currentView === 'visor' ||
    currentView === 'creador' ||
    (currentView === 'repertorio_detalle' && !showHeaderInRep);

  return (
    <div
      onContextMenu={
        isContentProtected
          ? (e) => {
              if (!isEditableEventTarget(e.target)) e.preventDefault();
            }
          : undefined
      }
      onCopy={
        isContentProtected
          ? (e) => {
              if (!isEditableEventTarget(e.target)) e.preventDefault();
            }
          : undefined
      }
      onCut={
        isContentProtected
          ? (e) => {
              if (!isEditableEventTarget(e.target)) e.preventDefault();
            }
          : undefined
      }
      onDragStart={
        isContentProtected
          ? (e) => {
              if (!isEditableEventTarget(e.target)) e.preventDefault();
            }
          : undefined
      }
      className={`h-[100dvh] w-full bg-slate-100 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col overflow-hidden pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] transition-colors ${
        isContentProtected ? 'protected-print-hide select-none' : ''
      }`}
    >
      <div
        className={`flex-1 flex flex-col h-full mx-auto w-full overflow-hidden ${
          isFullscreen ? 'max-w-none p-1 sm:p-2' : 'max-w-5xl p-2 sm:p-4'
        }`}
      >
        {!hideMainHeader && (
          <AtrilHeader
            session={session}
            deviceId={deviceId}
            isOnline={isOnline}
            canAdmin={canAdmin}
            isAdminActive={isAdminActive}
            musicianViewMode={musicianViewMode}
            onToggleMusicianView={() =>
              setMusicianViewMode((v) => {
                const next = !v;
                saveMusicianViewPref(next);
                return next;
              })
            }
            isDark={isDark}
            onToggleTheme={onToggleTheme}
            searchTerm={searchTerm}
            onSearchChange={(val) => setSearchTerm(val)}
            syncing={isSyncing}
            onReload={onReloadFromCloud}
            useSpanishNomenclature={useSpanishNomenclature}
            onToggleNomenclature={() => {
              const next = !useSpanishNomenclature;
              setUseSpanishNomenclature(next);
              localStorage.setItem('atril_nomenclatura', next ? 'es' : 'en');
            }}
            isFullscreen={isFullscreen}
            onToggleFullscreen={onToggleFullscreen}
            onOpenCreator={() => {
              setEditingSong(null);
              setCurrentView('creador');
            }}
            onOpenImportModal={onOpenImportModal}
            importButtonLabel={importButtonLabel}
            onOpenShareModal={onOpenShareModal}
            onDeleteGroup={
              session.mode === 'create-group' && isAdminActive ? onDeleteGroup : undefined
            }
            trashCount={trashCount}
            onOpenTrashSummary={onOpenTrashSummary}
            onResetNavigation={() => {
              setSearchTerm('');
              setCurrentView('generos');
            }}
            onBackToHub={onBackToHub}
          />
        )}

        {syncNotice && !hideMainHeader && (
          <div
            role="status"
            className={`mb-2.5 flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs flex-shrink-0 ${
              syncNotice.needsReconnect
                ? 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 shadow-sm'
                : 'border-sky-200 dark:border-sky-800/60 bg-sky-50 dark:bg-sky-950/60 text-sky-900 dark:text-sky-200'
            }`}
          >
            <span className="min-w-0 flex-1 font-medium">{syncNotice.message}</span>
            <div className="flex items-center gap-1.5 shrink-0">
              {syncNotice.needsReconnect && onReconnectGoogle && (
                <button
                  type="button"
                  onClick={onReconnectGoogle}
                  className="rounded-lg bg-blue-600 hover:bg-blue-500 px-2.5 py-1 text-[11px] font-bold text-white transition-colors shadow-sm"
                >
                  Reconectar Drive
                </button>
              )}
              {onDismissSyncNotice && (
                <button
                  type="button"
                  onClick={onDismissSyncNotice}
                  aria-label="Cerrar aviso"
                  className="p-1 rounded-lg hover:bg-slate-200/60 dark:hover:bg-slate-800 text-slate-500 dark:text-slate-400"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>
        )}

        <main className="flex-1 overflow-hidden relative flex flex-col">
          {currentView === 'visor' && activeSong ? (
            <SongVisorView
              song={activeSong}
              currentSongKey={currentSongKey}
              showChords={showChords}
              useSpanishNomenclature={useSpanishNomenclature}
              isAdminActive={isAdminActive}
              isContentProtected={isContentProtected}
              isDark={isDark}
              isFullscreen={isFullscreen}
              prevSong={prevSong}
              nextSong={nextSong}
              prevSongKeyLabel={prevSong ? getContextKeyLabel(prevSong) : ''}
              nextSongKeyLabel={nextSong ? getContextKeyLabel(nextSong) : ''}
              hasContextNavigation={contextListIds.length > 1}
              onBack={triggerBack}
              onToggleChords={() => {
                const next = !showChords;
                setShowChords(next);
                localStorage.setItem('atril_show_chords', String(next));
              }}
              onOpenSingerModal={() => setShowSingerKeysModal(true)}
              onOpenEditSong={() => {
                setEditingSong(activeSong);
                setCurrentView('creador');
              }}
              onToggleTheme={onToggleTheme}
              onToggleFullscreen={onToggleFullscreen}
              onTranspose={(steps) => {
                const norm = normalizeKey(currentSongKey);
                const idx = (CHROMATICS_EN as readonly string[]).indexOf(norm);
                if (idx !== -1) {
                  let nextIdx = (idx + steps) % 12;
                  if (nextIdx < 0) nextIdx += 12;
                  const nextKey = CHROMATICS_EN[nextIdx];
                  setCurrentSongKey(nextKey);
                  saveSongTransposition(workspacePrefKey, activeSong.id, nextKey);
                }
              }}
              onResetKey={() => {
                clearSongTransposition(workspacePrefKey, activeSong.id);
                setCurrentSongKey(normalizeKey(activeSong.tonoOriginal));
              }}
              onNavigateContext={handleNavigateContext}
            />
          ) : currentView === 'creador' ? (
            <SongCreatorView
              initialSong={editingSong}
              generosList={generosList}
              allRitmosList={allRitmosList}
              useSpanishNomenclature={useSpanishNomenclature}
              isDark={isDark}
              syncing={isSyncing}
              onCancel={triggerBack}
              onDelete={(song) => {
                clearSongTransposition(workspacePrefKey, song.id);
                onDeleteSong(song);
                setCurrentView('generos');
              }}
              onSave={async (draft) => {
                const saved = await onSaveSong(draft);
                if (saved) {
                  clearSongTransposition(workspacePrefKey, saved.id);
                  setActiveSongId(saved.id);
                  setCurrentSongKey(normalizeKey(saved.tonoOriginal));
                  setEditingSong(saved);
                  setCurrentView('visor');
                }
              }}
            />
          ) : currentView === 'repertorio_detalle' && activeRepObj ? (
            <RepertorioDetailView
              repId={activeRepertorio}
              repertorio={activeRepObj}
              songs={orderedSongs}
              showHeaderInRep={showHeaderInRep}
              onToggleHeaderInRep={() =>
                setShowHeaderInRep((s) => {
                  const next = !s;
                  saveRepHeaderPref(next);
                  return next;
                })
              }
              isAdminActive={isAdminActive}
              canDeleteRepertorio={repKeysCount > 0}
              useSpanishNomenclature={useSpanishNomenclature}
              onBack={triggerBack}
              onDeleteRepertorio={() =>
                onDeleteRepertorio(activeRepertorio, () => setCurrentView('generos'))
              }
              onRenameRepertorio={(name) => {
                onSaveRepertorios({
                  ...repertorios,
                  [activeRepertorio]: { ...activeRepObj, nombre: name },
                });
              }}
              onOpenGeneralSingerSelect={() =>
                setSingerSelectModal({
                  isOpen: true,
                  type: 'repertorio_general',
                  songId: null,
                  currentValue: activeRepObj.cantante || '',
                })
              }
              onOpenSongSingerSelect={(songId, currentSinger) =>
                setSingerSelectModal({
                  isOpen: true,
                  type: 'repertorio_cancion',
                  songId,
                  currentValue: currentSinger,
                })
              }
              onAddSongToRep={(songId) => {
                onSaveRepertorios({
                  ...repertorios,
                  [activeRepertorio]: {
                    ...activeRepObj,
                    canciones: [...(activeRepObj.canciones || []), songId],
                  },
                });
              }}
              onRemoveSongFromRep={(idx) => {
                const nextSongs = [...(activeRepObj.canciones || [])];
                const removedId = nextSongs[idx];
                nextSongs.splice(idx, 1);
                const stillPresent = nextSongs.includes(removedId);
                const nextColors = { ...(activeRepObj.colores || {}) };
                const nextOverrides = { ...(activeRepObj.cantantesCanciones || {}) };
                if (!stillPresent && removedId) {
                  delete nextColors[removedId];
                  delete nextOverrides[removedId];
                }
                onSaveRepertorios({
                  ...repertorios,
                  [activeRepertorio]: {
                    ...activeRepObj,
                    canciones: nextSongs,
                    colores: nextColors,
                    cantantesCanciones: nextOverrides,
                  },
                });
              }}
              onSelectColor={(songId, colorClass) => {
                const nextColors = { ...(activeRepObj.colores || {}) };
                if (!colorClass) delete nextColors[songId];
                else nextColors[songId] = colorClass;
                onSaveRepertorios({
                  ...repertorios,
                  [activeRepertorio]: { ...activeRepObj, colores: nextColors },
                });
              }}
              onReorderRepSongs={(oldIdx, newIdx) => {
                const nextList = [...(activeRepObj.canciones || [])];
                const [moved] = nextList.splice(oldIdx, 1);
                if (!moved) return;
                nextList.splice(newIdx, 0, moved);
                onSaveRepertorios({
                  ...repertorios,
                  [activeRepertorio]: { ...activeRepObj, canciones: nextList },
                });
              }}
              onPlaySongAtIndex={(idx) => {
                const songId = activeRepObj.canciones[idx];
                const song = songs.find((s) => String(s.id) === String(songId));
                if (song) playSong(song, 'repertorio', idx);
              }}
            />
          ) : (
            <AtrilHomeView
              currentView={
                currentView === 'ritmos_genero' || currentView === 'lista_genero'
                  ? currentView
                  : 'generos'
              }
              searchTerm={searchTerm}
              onClearSearch={() => setSearchTerm('')}
              songs={orderedSongs}
              filteredSongs={filteredSongs}
              repertorios={repertorios}
              globalActiveSinger={globalActiveSinger}
              onOpenGlobalSingerSelect={() =>
                setSingerSelectModal({
                  isOpen: true,
                  type: 'global',
                  songId: null,
                  currentValue: globalActiveSinger,
                })
              }
              onOpenRepertorio={(repKey) => {
                setActiveRepertorio(repKey);
                setCurrentView('repertorio_detalle');
              }}
              onAddRepertorio={handleAddRepertorio}
              generosList={generosList}
              activeGenero={activeGenero}
              onSelectGenero={(gen) => {
                setActiveGenero(gen);
                setCurrentView('ritmos_genero');
              }}
              ritmosOfActiveGenero={ritmosOfActiveGenero}
              activeRitmo={activeRitmo}
              onSelectRitmo={(ritmo) => {
                setActiveRitmo(ritmo);
                setCurrentView('lista_genero');
              }}
              songsInActiveRitmo={songsInActiveRitmo}
              onPlayFromSearch={(song) => playSong(song, 'busqueda')}
              onPlayFromGenre={(song) => playSong(song, 'lista_genero')}
              onBack={triggerBack}
              isAdminActive={isAdminActive}
              useSpanishNomenclature={useSpanishNomenclature}
              onReorderRitmos={handleReorderRitmos}
              onReorderSongsSubset={handleReorderSongsSubset}
            />
          )}
        </main>
      </div>

      <SingerSelectModal
        modal={singerSelectModal}
        availableSingers={availableSingers}
        isAdminActive={isAdminActive}
        onSelect={handleSelectSingerOption}
        onDeleteSinger={(singerName) =>
          onDeleteContextSinger(singerName, () => {
            const normTarget = singerName.trim().toUpperCase();
            if (globalActiveSinger.trim().toUpperCase() === normTarget) {
              setGlobalActiveSinger('');
            }
            setSingersOrder((prev) =>
              prev.filter((s) => s.trim().toUpperCase() !== normTarget)
            );
            setSingerSelectModal((s) => ({
              ...s,
              currentValue:
                s.currentValue.trim().toUpperCase() === normTarget ? '' : s.currentValue,
            }));
          })
        }
        onClose={() =>
          closeWorkspaceModal(() =>
            setSingerSelectModal((s) => ({ ...s, isOpen: false }))
          )
        }
      />

      <SingerKeysModal
        isOpen={showSingerKeysModal}
        song={activeSong}
        availableSingers={availableSingers}
        isAdminActive={isAdminActive}
        useSpanishNomenclature={useSpanishNomenclature}
        onAddSingerKey={(singerName, tono) => {
          if (activeSong) {
            const nextOrder = mergeCorrelativeSingersOrder(
              singersOrder,
              orderedSongs,
              repertorios,
              singerName
            );
            setSingersOrder(nextOrder);
            try {
              localStorage.setItem(singersOrderStorageKey, JSON.stringify(nextOrder));
            } catch {
              // ignore
            }
            onUpdateSingerKey(activeSong.id, singerName, tono);
          }
        }}
        onDeleteSingerKey={(singerName) => {
          if (activeSong) onUpdateSingerKey(activeSong.id, singerName, null);
        }}
        onUseKey={(tono) => {
          const nextKey = normalizeKey(tono);
          setCurrentSongKey(nextKey);
          if (activeSong) {
            saveSongTransposition(workspacePrefKey, activeSong.id, nextKey);
          }
          closeWorkspaceModal(() => setShowSingerKeysModal(false));
        }}
        onClose={() => closeWorkspaceModal(() => setShowSingerKeysModal(false))}
      />
    </div>
  );
}
