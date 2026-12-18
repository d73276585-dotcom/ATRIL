import test from 'node:test';
import assert from 'node:assert/strict';
import { areSnapshotsEqual, reconcileAtrilSnapshots } from './syncReconcile';
import type { AtrilRepertoireSnapshot, Song } from '../types/repertoire';

function makeSong(id: string, overrides: Partial<Song> = {}): Song {
  return {
    id,
    orden: Number(id) || 1,
    titulo: `CANCION ${id}`,
    tonoOriginal: 'C',
    modalidad: 'MAYOR',
    genero: 'FOLCLORE',
    ritmo: 'CUECA',
    letraConAcordes: 'C   G   C\nLetra de prueba',
    tonosCantantes: {},
    ...overrides,
  };
}

function makeSnapshot(songs: Song[]): AtrilRepertoireSnapshot {
  return {
    songs,
    repertorios: {
      rep1: {
        id: 'rep1',
        nombre: 'SABADO',
        cantante: '',
        canciones: songs.map((s) => s.id),
        cantantesCanciones: {},
        colores: {},
      },
    },
    ritmosOrder: ['CUECA', 'HUAYÑO'],
  };
}

test('pull from Google Sheets wins cleanly when no local pending edits exist', () => {
  const local = makeSnapshot([makeSong('1', { titulo: 'OLD TITLE' })]);
  const cloud = makeSnapshot([
    makeSong('1', { titulo: 'EDITED IN SHEETS' }),
    makeSong('2', { titulo: 'ADDED IN SHEETS' }),
  ]);

  const res = reconcileAtrilSnapshots({
    base: local,
    local,
    cloud,
    hasLocalPendingChanges: false,
  });

  assert.equal(res.needsCloudPush, false);
  assert.equal(res.merged.songs.length, 2);
  assert.equal(res.merged.songs[0].titulo, 'EDITED IN SHEETS');
  assert.equal(res.merged.songs[1].titulo, 'ADDED IN SHEETS');
});

test('3-way sync preserves both offline app edits and concurrent Google Sheet edits and flags cloud push', () => {
  const baseSong1 = makeSong('1', { titulo: 'TEMA 1' });
  const baseSong2 = makeSong('2', { titulo: 'TEMA 2' });
  const base = makeSnapshot([baseSong1, baseSong2]);

  const local = makeSnapshot([
    makeSong('1', { titulo: 'EDITADO EN APP', tonosCantantes: { MARIA: 'D' } }),
    baseSong2,
    makeSong('3', { titulo: 'CREADO EN APP' }),
  ]);
  const cloud = makeSnapshot([
    baseSong1,
    makeSong('2', { titulo: 'EDITADO EN EXCEL' }),
    makeSong('4', { titulo: 'CREADO EN EXCEL' }),
  ]);

  const res = reconcileAtrilSnapshots({
    base,
    local,
    cloud,
    hasLocalPendingChanges: true,
  });

  assert.equal(res.needsCloudPush, true);
  assert.deepEqual(
    res.merged.songs.map((s) => s.id),
    ['1', '2', '3', '4']
  );
  assert.equal(res.merged.songs.find((s) => s.id === '1')?.titulo, 'EDITADO EN APP');
  assert.equal(res.merged.songs.find((s) => s.id === '2')?.titulo, 'EDITADO EN EXCEL');
  assert.equal(res.merged.songs.find((s) => s.id === '3')?.titulo, 'CREADO EN APP');
  assert.equal(res.merged.songs.find((s) => s.id === '4')?.titulo, 'CREADO EN EXCEL');
});

test('3-way sync honors deletions made in either Google Sheets or App relative to base', () => {
  const s1 = makeSong('1');
  const s2 = makeSong('2');
  const s3 = makeSong('3');
  const base = makeSnapshot([s1, s2, s3]);

  // Deleted song 2 locally, deleted song 3 in Google Sheets
  const local = makeSnapshot([s1, s3]);
  const cloud = makeSnapshot([s1, s2]);

  const res = reconcileAtrilSnapshots({
    base,
    local,
    cloud,
    hasLocalPendingChanges: true,
  });

  assert.equal(res.needsCloudPush, true);
  assert.deepEqual(
    res.merged.songs.map((s) => s.id),
    ['1']
  );
});

test('reconcileAtrilSnapshots preserves locally merged joinedDevices, ownerUid, ownerEmail, and accessLogFileId when pulling cloud updates', () => {
  const local: AtrilRepertoireSnapshot = {
    ...makeSnapshot([makeSong('1', { titulo: 'OLD' })]),
    groupAccess: {
      ownerUid: 'admin-uid-1',
      ownerEmail: 'admin@banda.com',
      attendanceFolderId: 'fld-asist-local-1',
      accessLogFileId: 'drv-log-local-1',
      restrictedToMembers: false,
      members: [],
      blockedEmails: [],
      joinedDevices: [
        {
          deviceId: 'DEV-MEMBER-1',
          name: 'Ana',
          joinedAt: '2026-11-30T08:00:00.000Z',
          lastSeenAt: '2026-11-30T09:00:00.000Z',
        },
      ],
      blockedDevices: [],
    },
  };
  const cloud: AtrilRepertoireSnapshot = {
    ...makeSnapshot([makeSong('1', { titulo: 'NEW FROM CLOUD' })]),
    groupAccess: {
      restrictedToMembers: false,
      members: [],
      blockedEmails: [],
      joinedDevices: [
        {
          deviceId: 'DEV-MEMBER-2',
          name: 'Luis',
          joinedAt: '2026-11-30T08:15:00.000Z',
          lastSeenAt: '2026-11-30T08:15:00.000Z',
        },
      ],
      blockedDevices: [],
    },
  };

  const res = reconcileAtrilSnapshots({
    base: makeSnapshot([makeSong('1', { titulo: 'OLD' })]),
    local,
    cloud,
    hasLocalPendingChanges: false,
  });

  assert.equal(res.merged.songs[0].titulo, 'NEW FROM CLOUD');
  assert.equal(res.merged.groupAccess?.ownerUid, 'admin-uid-1');
  assert.equal(res.merged.groupAccess?.ownerEmail, 'admin@banda.com');
  assert.equal(res.merged.groupAccess?.attendanceFolderId, 'fld-asist-local-1');
  assert.equal(res.merged.groupAccess?.accessLogFileId, 'drv-log-local-1');
  assert.deepEqual(
    (res.merged.groupAccess?.joinedDevices || []).map((d) => d.deviceId).sort(),
    ['DEV-MEMBER-1', 'DEV-MEMBER-2']
  );
});

test('3-way sync reconciles trash additions, restores, and empty-trash equality', () => {
  const trash1 = { ...makeSong('10'), deletedAt: '2026-12-01T10:00:00.000Z' };
  const trash2 = { ...makeSong('11'), deletedAt: '2026-12-01T11:00:00.000Z' };
  const trash3 = { ...makeSong('12'), deletedAt: '2026-12-01T12:00:00.000Z' };

  const base: AtrilRepertoireSnapshot = {
    ...makeSnapshot([makeSong('1')]),
    trash: [trash1],
  };
  // Local permanently deleted/restored trash1 and added trash2; cloud still had trash1 and added trash3
  const local: AtrilRepertoireSnapshot = {
    ...makeSnapshot([makeSong('1')]),
    trash: [trash2],
  };
  const cloud: AtrilRepertoireSnapshot = {
    ...makeSnapshot([makeSong('1')]),
    trash: [trash1, trash3],
  };

  const res = reconcileAtrilSnapshots({
    base,
    local,
    cloud,
    hasLocalPendingChanges: true,
  });

  assert.equal(res.needsCloudPush, true);
  assert.deepEqual(
    (res.merged.trash || []).map((t) => t.id),
    ['11', '12']
  );

  // Undefined trash equals empty array trash
  const snapA = makeSnapshot([makeSong('1')]);
  const snapB = { ...makeSnapshot([makeSong('1')]), trash: [] };
  assert.equal(areSnapshotsEqual(snapA, snapB), true);
});

test('reconcileAtrilSnapshots keeps blockedDevices while reconciling concurrent song updates', () => {
  const base: AtrilRepertoireSnapshot = {
    ...makeSnapshot([makeSong('1')]),
    groupAccess: {
      restrictedToMembers: false,
      members: [],
      blockedEmails: [],
      joinedDevices: [],
      blockedDevices: [],
    },
  };
  const localBlocked: AtrilRepertoireSnapshot = {
    ...makeSnapshot([makeSong('1')]),
    groupAccess: {
      restrictedToMembers: false,
      members: [],
      blockedEmails: [],
      joinedDevices: [],
      blockedDevices: [
        {
          deviceId: 'DEV-VETO-9',
          name: 'Carlos Perez',
          joinedAt: '2026-12-16T08:00:00Z',
          lastSeenAt: '2026-12-16T08:05:00Z',
        },
      ],
    },
  };
  const cloudUpdatedSong: AtrilRepertoireSnapshot = {
    ...makeSnapshot([makeSong('1', { titulo: 'UPDATED REMOTE' })]),
    groupAccess: {
      restrictedToMembers: false,
      members: [],
      blockedEmails: [],
      joinedDevices: [],
      blockedDevices: [],
    },
  };

  const mergedSave = reconcileAtrilSnapshots({
    base,
    local: localBlocked,
    cloud: cloudUpdatedSong,
    hasLocalPendingChanges: true,
  });

  assert.equal(mergedSave.merged.songs[0].titulo, 'UPDATED REMOTE');
  assert.equal(mergedSave.merged.groupAccess?.blockedDevices?.[0].deviceId, 'DEV-VETO-9');
  assert.equal(mergedSave.needsCloudPush, true);
});

test('reconcileAtrilSnapshots 3-way merges approvedDevices and removes locally blocked members', () => {
  const approved1 = {
    deviceId: 'DEV-M1',
    name: 'Mario',
    email: 'mario@banda.com',
    status: 'approved' as const,
    joinedAt: '2026-12-10T08:00:00Z',
    lastSeenAt: '2026-12-10T08:05:00Z',
  };
  const approved2 = {
    deviceId: 'DEV-M2',
    name: 'Elena',
    email: 'elena@banda.com',
    status: 'approved' as const,
    joinedAt: '2026-12-10T08:10:00Z',
    lastSeenAt: '2026-12-10T08:15:00Z',
  };
  const base: AtrilRepertoireSnapshot = {
    ...makeSnapshot([makeSong('1')]),
    groupAccess: {
      restrictedToMembers: false,
      members: [],
      blockedEmails: [],
      joinedDevices: [approved1],
      approvedDevices: [approved1],
      blockedDevices: [],
    },
  };
  // Local blocks DEV-M1 while approving DEV-M2
  const local: AtrilRepertoireSnapshot = {
    ...makeSnapshot([makeSong('1')]),
    groupAccess: {
      restrictedToMembers: false,
      members: [],
      blockedEmails: ['mario@banda.com'],
      joinedDevices: [approved2],
      approvedDevices: [approved2],
      blockedDevices: [{ ...approved1 }],
    },
  };
  const cloud: AtrilRepertoireSnapshot = {
    ...makeSnapshot([makeSong('1')]),
    groupAccess: {
      restrictedToMembers: false,
      members: [],
      blockedEmails: [],
      joinedDevices: [approved1],
      approvedDevices: [approved1],
      blockedDevices: [],
    },
  };

  const res = reconcileAtrilSnapshots({
    base,
    local,
    cloud,
    hasLocalPendingChanges: true,
  });

  assert.deepEqual(
    (res.merged.groupAccess?.approvedDevices || []).map((d) => d.deviceId),
    ['DEV-M2']
  );
  assert.deepEqual(
    (res.merged.groupAccess?.blockedDevices || []).map((d) => d.deviceId),
    ['DEV-M1']
  );
});



