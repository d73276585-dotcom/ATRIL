import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addPendingTrashGroupId,
  clearActivationRecord,
  clearCachedDriveToken,
  getPendingSyncGroupIds,
  hasPendingCloudSync,
  isGroupJoinedOnDevice,
  loadCachedDriveToken,
  loadJoinedGroups,
  loadOwnedGroupsCache,
  loadPendingTrashGroupIds,
  loadSavedActivation,
  markGroupJoinedOnDevice,
  removeGroupCache,
  removeJoinedGroup,
  removePendingTrashGroupId,
  saveActivationRecord,
  saveCachedDriveToken,
  saveGroupCache,
  saveJoinedGroup,
  saveOwnedGroupsCache,
  savePersonalCache,
  syncWorkspaceCacheFromStorageKey,
  WORKSPACE_STORAGE_KEYS,
} from './deviceStorage';
import type { AtrilRepertoireSnapshot } from '../types/repertoire';

const emptySnap: AtrilRepertoireSnapshot = {
  songs: [],
  repertorios: {},
  ritmosOrder: [],
};

test('tracks pending offline sync across personal cache, owned groups, and queued group deletions', () => {
  savePersonalCache({
    title: 'Mi Repertorio',
    spreadsheetId: null,
    spreadsheetUrl: null,
    snapshot: emptySnap,
    updatedAt: '2026-11-29T08:00:00.000Z',
    pendingSync: false,
  });
  saveOwnedGroupsCache([]);
  assert.equal(hasPendingCloudSync(), false);

  // Queuing offline personal edit marks pending sync true
  savePersonalCache({
    title: 'Mi Repertorio',
    spreadsheetId: null,
    spreadsheetUrl: null,
    snapshot: emptySnap,
    updatedAt: '2026-11-29T08:01:00.000Z',
    pendingSync: true,
  });
  assert.equal(hasPendingCloudSync(), true);

  // Clearing personal pending sync restores false
  savePersonalCache({
    title: 'Mi Repertorio',
    spreadsheetId: 'sheet-personal-1',
    spreadsheetUrl: null,
    snapshot: emptySnap,
    updatedAt: '2026-11-29T08:02:00.000Z',
    pendingSync: false,
  });
  assert.equal(hasPendingCloudSync(), false);

  // Offline-created group (grp_...) or Drive-backed group with pendingSync=true triggers pending sync
  saveOwnedGroupsCache([{ id: 'sheet-group-1', name: 'Grupo: BANDA' }]);
  saveGroupCache('sheet-group-1', {
    title: 'BANDA',
    spreadsheetId: 'sheet-group-1',
    spreadsheetUrl: null,
    snapshot: emptySnap,
    updatedAt: '2026-11-29T08:03:00.000Z',
    pendingSync: true,
  });
  assert.equal(hasPendingCloudSync(), true);

  saveGroupCache('sheet-group-1', {
    title: 'BANDA',
    spreadsheetId: 'sheet-group-1',
    spreadsheetUrl: null,
    snapshot: emptySnap,
    updatedAt: '2026-11-29T08:04:00.000Z',
    pendingSync: false,
  });
  assert.equal(hasPendingCloudSync(), false);

  // Queuing offline Drive group deletion tracks trash ID until flushed
  addPendingTrashGroupId('sheet-group-1');
  assert.deepEqual(loadPendingTrashGroupIds(), ['sheet-group-1']);
  assert.equal(hasPendingCloudSync(), true);

  removePendingTrashGroupId('sheet-group-1');
  assert.deepEqual(loadPendingTrashGroupIds(), []);
  removeGroupCache('sheet-group-1');
  saveOwnedGroupsCache([]);
  assert.equal(hasPendingCloudSync(), false);
});

test('saveOwnedGroupsCache deduplicates local pending IDs against real Drive IDs', () => {
  saveOwnedGroupsCache([
    { id: 'grp_123456_abcd', name: 'Grupo: Orquesta Sur - Atril' },
    { id: '1DriveSheetIdXYZ1234567890', name: 'ORQUESTA SUR' },
  ]);

  const loaded = loadOwnedGroupsCache();
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].id, '1DriveSheetIdXYZ1234567890');
  saveOwnedGroupsCache([]);
});

test('caches Drive OAuth token scoped by account email with expiration enforcement', () => {
  clearCachedDriveToken();
  saveCachedDriveToken('ya29.test-token-123', 'Usuario@Gmail.com', 60_000);

  assert.equal(loadCachedDriveToken('usuario@gmail.com'), 'ya29.test-token-123');
  assert.equal(loadCachedDriveToken('otro@gmail.com'), null);

  clearCachedDriveToken();
  assert.equal(loadCachedDriveToken('usuario@gmail.com'), null);

  saveCachedDriveToken('ya29.expired', 'usuario@gmail.com', -1000);
  assert.equal(loadCachedDriveToken('usuario@gmail.com'), null);
});

test('syncWorkspaceCacheFromStorageKey invalidates stale memory cache across browser tabs', () => {
  saveOwnedGroupsCache([{ id: '1DriveSheetA1234567890123456', name: 'Grupo: UNO' }]);
  assert.equal(loadOwnedGroupsCache().length, 1);

  // Simulate another tab updating or deleting owned groups in localStorage
  const nextJson = JSON.stringify([
    { id: '1DriveSheetA1234567890123456', name: 'Grupo: UNO' },
    { id: '1DriveSheetB1234567890123456', name: 'Grupo: DOS' },
  ]);
  assert.equal(
    syncWorkspaceCacheFromStorageKey(WORKSPACE_STORAGE_KEYS.OWNED_GROUPS_CACHE_KEY, nextJson),
    true
  );
  assert.equal(loadOwnedGroupsCache().length, 2);

  // Simulate deletion in another tab (newValue === null)
  assert.equal(
    syncWorkspaceCacheFromStorageKey(WORKSPACE_STORAGE_KEYS.OWNED_GROUPS_CACHE_KEY, null),
    true
  );
  assert.equal(loadOwnedGroupsCache().length, 0);
  assert.equal(syncWorkspaceCacheFromStorageKey('unrelated_key', 'abc'), false);
});

test('getPendingSyncGroupIds detects dirty cached group IDs even outside ownedGroupsCache while ignoring demo and trash IDs', () => {
  saveOwnedGroupsCache([]);
  saveGroupCache('grp_offline_created_1', {
    title: 'ORQUESTA OFFLINE',
    spreadsheetId: 'grp_offline_created_1',
    spreadsheetUrl: null,
    snapshot: emptySnap,
    updatedAt: '2026-11-30T08:00:00.000Z',
    pendingSync: true,
  });
  saveGroupCache('demo-group-sheet-999', {
    title: 'DEMO',
    spreadsheetId: 'demo-group-sheet-999',
    spreadsheetUrl: null,
    snapshot: emptySnap,
    updatedAt: '2026-11-30T08:00:00.000Z',
    pendingSync: true,
  });

  assert.deepEqual(getPendingSyncGroupIds(), ['grp_offline_created_1']);
  assert.equal(hasPendingCloudSync(), true);

  addPendingTrashGroupId('grp_offline_created_1');
  assert.deepEqual(getPendingSyncGroupIds(), []);

  removePendingTrashGroupId('grp_offline_created_1');
  removeGroupCache('grp_offline_created_1');
  removeGroupCache('demo-group-sheet-999');
  assert.equal(hasPendingCloudSync(), false);
});

test('saveActivationRecord normalizes codigo in localStorage alongside activated state and clearActivationRecord removes it', () => {
  const originalStorage = (globalThis as { localStorage?: Storage }).localStorage;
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
    clearActivationRecord();
    saveActivationRecord({
      deviceId: 'DEV-TEST-0001',
      email: 'user@gmail.com',
      requestCode: '  atr-k7m2-p9x4  ',
      activated: true,
      activatedAt: '2026-12-02T10:00:00.000Z',
    });

    const rawStored = store.get(WORKSPACE_STORAGE_KEYS.ACTIVATION_RECORD_KEY);
    assert.ok(rawStored);
    const parsedStored = JSON.parse(rawStored) as {
      codigo?: string;
      activated?: boolean;
    };
    assert.equal(parsedStored.activated, true);
    assert.equal(parsedStored.codigo, 'ATR-K7M2-P9X4');

    const loaded = loadSavedActivation();
    assert.ok(loaded);
    assert.equal(loaded.activated, true);
    assert.equal(loaded.codigo, 'ATR-K7M2-P9X4');
    assert.equal(loaded.requestCode, 'ATR-K7M2-P9X4');

    clearActivationRecord();
    assert.equal(loadSavedActivation(), null);
    assert.equal(store.get(WORKSPACE_STORAGE_KEYS.ACTIVATION_RECORD_KEY), undefined);
  } finally {
    if (originalStorage === undefined) {
      delete (globalThis as { localStorage?: Storage }).localStorage;
    } else {
      (globalThis as { localStorage?: Storage }).localStorage = originalStorage;
    }
  }
});

test('isGroupJoinedOnDevice and saveJoinedGroup persist joined state and clear on removeJoinedGroup', () => {
  const sheetId = '1JoinedGroupTestId1234567890';
  removeJoinedGroup(sheetId);
  assert.equal(isGroupJoinedOnDevice(sheetId), false);

  saveJoinedGroup({
    spreadsheetId: sheetId,
    name: 'ORQUESTA UNIDA',
    inviteLink: `https://atril.local/?g=${sheetId}`,
    lastOpenedAt: '2026-12-18T10:00:00.000Z',
  });

  assert.equal(isGroupJoinedOnDevice(sheetId), true);
  const saved = loadJoinedGroups().find((g) => g.spreadsheetId === sheetId);
  assert.equal(saved?.joined, true);
  assert.equal(saved?.joinedAt, '2026-12-18T10:00:00.000Z');

  removeJoinedGroup(sheetId);
  assert.equal(isGroupJoinedOnDevice(sheetId), false);

  markGroupJoinedOnDevice(sheetId);
  assert.equal(isGroupJoinedOnDevice(sheetId), true);
  removeJoinedGroup(sheetId);
  assert.equal(isGroupJoinedOnDevice(sheetId), false);
});

