import type { AtrilView, ContextMode } from '../types/repertoire';

export type AtrilModalName =
  | 'none'
  | 'create-group'
  | 'join-group'
  | 'share'
  | 'import'
  | 'license'
  | 'confirm'
  | 'singer-select'
  | 'singer-keys'
  | 'privacy'
  | 'trash-summary';

export interface AtrilHistoryPayload {
  stage: 'hub' | 'workspace';
  workspaceKey?: string;
  view?: AtrilView;
  contextMode?: ContextMode;
  genero?: string;
  ritmo?: string;
  repertorioId?: string;
  songId?: string;
  playingIndex?: number;
  modal: AtrilModalName;
}

export interface AtrilHistoryState extends AtrilHistoryPayload {
  __atrilNav: true;
  depth: number;
}

export function isAtrilHistoryState(value: unknown): value is AtrilHistoryState {
  if (!value || typeof value !== 'object') return false;
  const v = value as Partial<AtrilHistoryState>;
  return (
    v.__atrilNav === true &&
    typeof v.depth === 'number' &&
    (v.stage === 'hub' || v.stage === 'workspace')
  );
}

export function buildAtrilHistoryState(
  payload: AtrilHistoryPayload,
  depth: number
): AtrilHistoryState {
  return {
    __atrilNav: true,
    depth,
    stage: payload.stage,
    workspaceKey: payload.workspaceKey,
    view: payload.view,
    contextMode: payload.contextMode,
    genero: payload.genero,
    ritmo: payload.ritmo,
    repertorioId: payload.repertorioId,
    songId: payload.songId,
    playingIndex: payload.playingIndex,
    modal: payload.modal,
  };
}

export function areAtrilHistoryPayloadsEquivalent(
  a: AtrilHistoryPayload | AtrilHistoryState | null | undefined,
  b: AtrilHistoryPayload | AtrilHistoryState | null | undefined
): boolean {
  if (!a || !b) return false;
  if (a.stage !== b.stage || a.modal !== b.modal) return false;
  if (a.stage === 'hub') return true;
  return (
    (a.workspaceKey || '') === (b.workspaceKey || '') &&
    (a.view || 'generos') === (b.view || 'generos') &&
    (a.contextMode || 'generos') === (b.contextMode || 'generos') &&
    (a.genero || '') === (b.genero || '') &&
    (a.ritmo || '') === (b.ritmo || '') &&
    (a.repertorioId || '') === (b.repertorioId || '') &&
    (a.songId || '') === (b.songId || '')
  );
}

/**
 * Inside the song visor, prev/next navigation swaps the active song in place
 * (replaceState) so pressing the mobile Back button still returns straight to the list.
 * Switching away from a modal onto a different stage also replaces rather than pushing.
 */
export function shouldReplaceHistoryEntry(
  prev: AtrilHistoryState | null | undefined,
  next: AtrilHistoryPayload
): boolean {
  if (!prev) return true;
  if (areAtrilHistoryPayloadsEquivalent(prev, next)) return true;

  // Never push duplicate history entries while a modal state is already active
  if (prev.modal !== 'none' && next.modal !== 'none') {
    return true;
  }

  if (
    prev.stage === 'workspace' &&
    next.stage === 'workspace' &&
    prev.modal === 'none' &&
    next.modal === 'none' &&
    (prev.workspaceKey || '') === (next.workspaceKey || '') &&
    prev.view === 'visor' &&
    next.view === 'visor'
  ) {
    return true;
  }

  // Submitting create/join modal on Hub to enter workspace replaces the modal slot cleanly
  if (
    prev.stage === 'hub' &&
    prev.modal !== 'none' &&
    next.stage === 'workspace' &&
    next.modal === 'none'
  ) {
    return true;
  }

  // Saving newly created/edited song from creador -> visor replaces the creador slot cleanly
  if (
    prev.stage === 'workspace' &&
    next.stage === 'workspace' &&
    prev.view === 'creador' &&
    next.view === 'visor' &&
    next.modal === 'none'
  ) {
    return true;
  }

  return false;
}

/**
 * Generates step-by-step parent history breadcrumbs when launching or restoring
 * directly into a deep workspace screen (so mobile Back steps back cleanly instead
 * of jumping straight out of the app).
 */
export function buildHistorySeedTrail(
  target: AtrilHistoryPayload
): AtrilHistoryState[] {
  const trail: AtrilHistoryPayload[] = [{ stage: 'hub', modal: 'none' }];

  if (target.stage === 'workspace') {
    const wsKey = target.workspaceKey || 'personal:main';
    trail.push({
      stage: 'workspace',
      workspaceKey: wsKey,
      view: 'generos',
      contextMode: 'generos',
      modal: 'none',
    });

    const view = target.view || 'generos';
    if (view === 'ritmos_genero') {
      trail.push({
        stage: 'workspace',
        workspaceKey: wsKey,
        view: 'ritmos_genero',
        contextMode: 'generos',
        genero: target.genero || '',
        modal: 'none',
      });
    } else if (view === 'lista_genero') {
      trail.push({
        stage: 'workspace',
        workspaceKey: wsKey,
        view: 'ritmos_genero',
        contextMode: 'generos',
        genero: target.genero || '',
        modal: 'none',
      });
      trail.push({
        stage: 'workspace',
        workspaceKey: wsKey,
        view: 'lista_genero',
        contextMode: 'lista_genero',
        genero: target.genero || '',
        ritmo: target.ritmo || '',
        modal: 'none',
      });
    } else if (view === 'repertorio_detalle') {
      trail.push({
        stage: 'workspace',
        workspaceKey: wsKey,
        view: 'repertorio_detalle',
        contextMode: 'repertorio',
        repertorioId: target.repertorioId || 'rep1',
        modal: 'none',
      });
    } else if (view === 'visor') {
      if (target.contextMode === 'repertorio') {
        trail.push({
          stage: 'workspace',
          workspaceKey: wsKey,
          view: 'repertorio_detalle',
          contextMode: 'repertorio',
          repertorioId: target.repertorioId || 'rep1',
          modal: 'none',
        });
      } else if (target.contextMode === 'lista_genero') {
        trail.push({
          stage: 'workspace',
          workspaceKey: wsKey,
          view: 'ritmos_genero',
          contextMode: 'generos',
          genero: target.genero || '',
          modal: 'none',
        });
        trail.push({
          stage: 'workspace',
          workspaceKey: wsKey,
          view: 'lista_genero',
          contextMode: 'lista_genero',
          genero: target.genero || '',
          ritmo: target.ritmo || '',
          modal: 'none',
        });
      }
      trail.push({
        stage: 'workspace',
        workspaceKey: wsKey,
        view: 'visor',
        contextMode: target.contextMode || 'generos',
        genero: target.genero || '',
        ritmo: target.ritmo || '',
        repertorioId: target.repertorioId || 'rep1',
        songId: target.songId || '',
        playingIndex: target.playingIndex ?? -1,
        modal: 'none',
      });
    }
  }

  if (target.modal !== 'none') {
    trail.push({
      ...trail[trail.length - 1],
      modal: target.modal,
    });
  }

  return trail.map((item, idx) => buildAtrilHistoryState(item, idx));
}
