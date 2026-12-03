import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearLastNavigation,
  clearSongTransposition,
  getSavedSongTransposition,
  getWorkspacePreferenceKey,
  loadLastNavigation,
  loadMusicianViewPref,
  loadRepHeaderPref,
  loadStageControlsPref,
  saveLastNavigation,
  saveMusicianViewPref,
  saveRepHeaderPref,
  saveSongTransposition,
  saveStageControlsPref,
} from './userPreferences';

function withMockLocalStorage(fn: (store: Map<string, string>) => void): void {
  const original = (globalThis as { localStorage?: Storage }).localStorage;
  const store = new Map<string, string>();
  (globalThis as { localStorage?: Storage }).localStorage = {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (k: string) => store.get(k) ?? null,
    key: (i: number) => Array.from(store.keys())[i] ?? null,
    removeItem: (k: string) => {
      store.delete(k);
    },
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
  };
  try {
    fn(store);
  } finally {
    if (original === undefined) {
      delete (globalThis as { localStorage?: Storage }).localStorage;
    } else {
      (globalThis as { localStorage?: Storage }).localStorage = original;
    }
  }
}

test('persists musician mode, stage controls, and repertoire header preferences', () => {
  withMockLocalStorage(() => {
    assert.equal(loadMusicianViewPref(), false);
    saveMusicianViewPref(true);
    assert.equal(loadMusicianViewPref(), true);

    assert.equal(loadStageControlsPref(false), false);
    assert.equal(loadStageControlsPref(true), true);
    saveStageControlsPref(true);
    assert.equal(loadStageControlsPref(false), true);
    saveStageControlsPref(false);
    assert.equal(loadStageControlsPref(true), false);

    assert.equal(loadRepHeaderPref(), true);
    saveRepHeaderPref(false);
    assert.equal(loadRepHeaderPref(), false);
  });
});

test('saves and restores song transpositions per workspace and clears on reset', () => {
  withMockLocalStorage(() => {
    const personalKey = getWorkspacePreferenceKey({
      mode: 'personal',
      spreadsheetId: 'sheet1',
      workspaceName: 'Mi Repertorio',
    });
    const groupKey = getWorkspacePreferenceKey({
      mode: 'join-group',
      spreadsheetId: 'sheet-grp-1',
      workspaceName: 'BANDA',
    });

    saveSongTransposition(personalKey, '12', 'G');
    saveSongTransposition(groupKey, '12', 'A');

    assert.equal(getSavedSongTransposition(personalKey, '12'), 'G');
    assert.equal(getSavedSongTransposition(groupKey, '12'), 'A');

    clearSongTransposition(personalKey, '12');
    assert.equal(getSavedSongTransposition(personalKey, '12'), null);
    assert.equal(getSavedSongTransposition(groupKey, '12'), 'A');
  });
});

test('persists and sanitizes last navigation state across hub and deep workspace views', () => {
  withMockLocalStorage(() => {
    assert.equal(loadLastNavigation(), null);

    saveLastNavigation({
      stage: 'workspace',
      mode: 'create-group',
      workspaceKey: 'create-group:sheet-abc',
      spreadsheetId: 'sheet-abc',
      workspaceName: 'ENSAYO',
      view: 'visor',
      activeContextMode: 'lista_genero',
      activeGenero: 'SALSA',
      activeRitmo: 'ROMANTICA',
      activeRepertorio: 'rep1',
      activeSongId: '42',
      currentPlayingIndex: -1,
      updatedAt: '2026-12-03T10:00:00.000Z',
    });

    const loaded = loadLastNavigation();
    assert.ok(loaded);
    assert.equal(loaded.stage, 'workspace');
    assert.equal(loaded.mode, 'create-group');
    assert.equal(loaded.spreadsheetId, 'sheet-abc');
    assert.equal(loaded.view, 'visor');
    assert.equal(loaded.activeSongId, '42');
    assert.equal(loaded.activeGenero, 'SALSA');
    assert.equal(loaded.activeRitmo, 'ROMANTICA');

    // Never restore into unsaved creator screen
    saveLastNavigation({
      stage: 'workspace',
      mode: 'personal',
      workspaceKey: 'personal:main',
      spreadsheetId: null,
      workspaceName: 'Mi Repertorio',
      view: 'creador',
      updatedAt: '2026-12-03T10:05:00.000Z',
    });
    assert.equal(loadLastNavigation()?.view, 'generos');

    clearLastNavigation();
    assert.equal(loadLastNavigation(), null);
  });
});
