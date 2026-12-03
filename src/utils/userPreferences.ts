import type {
  AtrilView,
  ContextMode,
  WorkspaceMode,
  WorkspaceSession,
} from '../types/repertoire';

export const PREFERENCE_STORAGE_KEYS = {
  MUSICIAN_MODE: 'atril_pref_musician_mode',
  STAGE_CONTROLS: 'atril_pref_stage_controls',
  REP_HEADER: 'atril_pref_rep_header',
  SONG_TRANSPOSITIONS: 'atril_song_transpositions_v1',
  LAST_NAVIGATION: 'atril_last_navigation_v1',
  SHOW_CHORDS: 'atril_show_chords',
  NOMENCLATURE: 'atril_nomenclatura',
  THEME: 'acordecloud_theme',
} as const;

export interface PersistedLastNavigation {
  stage: 'hub' | 'workspace';
  mode?: WorkspaceMode;
  workspaceKey?: string;
  spreadsheetId?: string | null;
  workspaceName?: string;
  view?: AtrilView;
  activeContextMode?: ContextMode;
  activeGenero?: string;
  activeRitmo?: string;
  activeRepertorio?: string;
  activeSongId?: string;
  currentPlayingIndex?: number;
  updatedAt: string;
}

const VALID_VIEWS = new Set<AtrilView>([
  'generos',
  'ritmos_genero',
  'lista_genero',
  'repertorio_detalle',
  'visor',
  'creador',
]);

const VALID_CONTEXT_MODES = new Set<ContextMode>([
  'generos',
  'busqueda',
  'lista_genero',
  'repertorio',
]);

function getSafeStorage(): Storage | null {
  try {
    if (typeof localStorage !== 'undefined') return localStorage;
  } catch {
    // ignore storage access errors
  }
  return null;
}

export function getWorkspacePreferenceKey(
  session: Pick<WorkspaceSession, 'mode' | 'spreadsheetId' | 'clientKey' | 'workspaceName'> | null | undefined
): string {
  if (!session) return 'personal:main';
  if (session.mode === 'personal') return 'personal:main';
  const idPart = (session.clientKey || session.spreadsheetId || session.workspaceName || 'default').trim();
  return `${session.mode}:${idPart}`;
}

export function loadMusicianViewPref(): boolean {
  const storage = getSafeStorage();
  if (!storage) return false;
  try {
    return storage.getItem(PREFERENCE_STORAGE_KEYS.MUSICIAN_MODE) === 'true';
  } catch {
    return false;
  }
}

export function saveMusicianViewPref(enabled: boolean): void {
  const storage = getSafeStorage();
  if (!storage) return;
  try {
    storage.setItem(PREFERENCE_STORAGE_KEYS.MUSICIAN_MODE, enabled ? 'true' : 'false');
  } catch {
    // ignore quota/private mode errors
  }
}

export function loadStageControlsPref(defaultDesktopValue: boolean): boolean {
  const storage = getSafeStorage();
  if (!storage) return defaultDesktopValue;
  try {
    const raw = storage.getItem(PREFERENCE_STORAGE_KEYS.STAGE_CONTROLS);
    if (raw === 'true') return true;
    if (raw === 'false') return false;
    return defaultDesktopValue;
  } catch {
    return defaultDesktopValue;
  }
}

export function saveStageControlsPref(visible: boolean): void {
  const storage = getSafeStorage();
  if (!storage) return;
  try {
    storage.setItem(PREFERENCE_STORAGE_KEYS.STAGE_CONTROLS, visible ? 'true' : 'false');
  } catch {
    // ignore
  }
}

export function loadRepHeaderPref(): boolean {
  const storage = getSafeStorage();
  if (!storage) return true;
  try {
    const raw = storage.getItem(PREFERENCE_STORAGE_KEYS.REP_HEADER);
    if (raw === 'false') return false;
    return true;
  } catch {
    return true;
  }
}

export function saveRepHeaderPref(visible: boolean): void {
  const storage = getSafeStorage();
  if (!storage) return;
  try {
    storage.setItem(PREFERENCE_STORAGE_KEYS.REP_HEADER, visible ? 'true' : 'false');
  } catch {
    // ignore
  }
}

type TranspositionMap = Record<string, { key: string; updatedAt: number }>;

function buildTranspositionEntryKey(workspaceKey: string, songId: string): string {
  return `${workspaceKey.trim() || 'personal:main'}::${String(songId).trim()}`;
}

export function loadSavedSongTranspositions(): TranspositionMap {
  const storage = getSafeStorage();
  if (!storage) return {};
  try {
    const raw = storage.getItem(PREFERENCE_STORAGE_KEYS.SONG_TRANSPOSITIONS);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return {};
    const result: TranspositionMap = {};
    for (const [k, val] of Object.entries(parsed)) {
      if (
        val &&
        typeof val === 'object' &&
        typeof (val as { key?: unknown }).key === 'string' &&
        (val as { key: string }).key.trim()
      ) {
        result[k] = {
          key: (val as { key: string }).key.trim(),
          updatedAt:
            typeof (val as { updatedAt?: unknown }).updatedAt === 'number'
              ? (val as { updatedAt: number }).updatedAt
              : 0,
        };
      }
    }
    return result;
  } catch {
    return {};
  }
}

export function getSavedSongTransposition(
  workspaceKey: string,
  songId: string
): string | null {
  if (!songId) return null;
  const map = loadSavedSongTranspositions();
  const entry = map[buildTranspositionEntryKey(workspaceKey, songId)];
  return entry?.key || null;
}

export function saveSongTransposition(
  workspaceKey: string,
  songId: string,
  normalizedKey: string
): void {
  const cleanKey = normalizedKey.trim();
  if (!songId || !cleanKey) return;
  const storage = getSafeStorage();
  if (!storage) return;
  try {
    const map = loadSavedSongTranspositions();
    map[buildTranspositionEntryKey(workspaceKey, songId)] = {
      key: cleanKey,
      updatedAt: Date.now(),
    };
    const entries = Object.entries(map);
    if (entries.length > 400) {
      entries.sort((a, b) => b[1].updatedAt - a[1].updatedAt);
      const trimmed = Object.fromEntries(entries.slice(0, 400));
      storage.setItem(PREFERENCE_STORAGE_KEYS.SONG_TRANSPOSITIONS, JSON.stringify(trimmed));
      return;
    }
    storage.setItem(PREFERENCE_STORAGE_KEYS.SONG_TRANSPOSITIONS, JSON.stringify(map));
  } catch {
    // ignore
  }
}

export function clearSongTransposition(workspaceKey: string, songId: string): void {
  if (!songId) return;
  const storage = getSafeStorage();
  if (!storage) return;
  try {
    const map = loadSavedSongTranspositions();
    const entryKey = buildTranspositionEntryKey(workspaceKey, songId);
    if (!(entryKey in map)) return;
    delete map[entryKey];
    storage.setItem(PREFERENCE_STORAGE_KEYS.SONG_TRANSPOSITIONS, JSON.stringify(map));
  } catch {
    // ignore
  }
}

export function loadLastNavigation(): PersistedLastNavigation | null {
  const storage = getSafeStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(PREFERENCE_STORAGE_KEYS.LAST_NAVIGATION);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedLastNavigation>;
    if (!parsed || (parsed.stage !== 'hub' && parsed.stage !== 'workspace')) {
      return null;
    }
    const rawView = parsed.view && VALID_VIEWS.has(parsed.view) ? parsed.view : 'generos';
    // Never restore directly into unsaved editor view
    const safeView: AtrilView = rawView === 'creador' ? 'generos' : rawView;
    const safeContextMode: ContextMode =
      parsed.activeContextMode && VALID_CONTEXT_MODES.has(parsed.activeContextMode)
        ? parsed.activeContextMode
        : 'generos';

    return {
      stage: parsed.stage,
      mode: parsed.mode,
      workspaceKey: parsed.workspaceKey,
      spreadsheetId: parsed.spreadsheetId ?? null,
      workspaceName: parsed.workspaceName,
      view: safeView,
      activeContextMode: safeContextMode,
      activeGenero: typeof parsed.activeGenero === 'string' ? parsed.activeGenero : '',
      activeRitmo: typeof parsed.activeRitmo === 'string' ? parsed.activeRitmo : '',
      activeRepertorio:
        typeof parsed.activeRepertorio === 'string' && parsed.activeRepertorio
          ? parsed.activeRepertorio
          : 'rep1',
      activeSongId: typeof parsed.activeSongId === 'string' ? parsed.activeSongId : '',
      currentPlayingIndex:
        typeof parsed.currentPlayingIndex === 'number' ? parsed.currentPlayingIndex : -1,
      updatedAt:
        typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

export function saveLastNavigation(nav: PersistedLastNavigation): void {
  const storage = getSafeStorage();
  if (!storage) return;
  try {
    const safeView: AtrilView =
      nav.view && nav.view !== 'creador' ? nav.view : 'generos';
    storage.setItem(
      PREFERENCE_STORAGE_KEYS.LAST_NAVIGATION,
      JSON.stringify({
        ...nav,
        view: safeView,
      })
    );
  } catch {
    // ignore
  }
}

export function clearLastNavigation(): void {
  const storage = getSafeStorage();
  if (!storage) return;
  try {
    storage.removeItem(PREFERENCE_STORAGE_KEYS.LAST_NAVIGATION);
  } catch {
    // ignore
  }
}
