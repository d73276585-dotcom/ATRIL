import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  BLUEPRINT_LIMITS,
  buildFirestoreSnapshotDiff,
  sanitizeFirestoreId,
  toFirestoreRepertoirePayload,
  toFirestoreSongPayload,
  validatePayloadAgainstBlueprint,
} from './src/services/firestoreDataModel';
import type { AtrilRepertoireSnapshot } from './src/types/repertoire';

test('Production firestore.rules enforces Eight Pillars security structure', () => {
  const rulesText = fs.readFileSync('firestore.rules', 'utf8');
  assert.match(rulesText, /rules_version\s*=\s*'2'/);
  assert.match(rulesText, /match\s+\/\{document=\*\*\}\s*\{\s*allow\s+read,\s+write:\s+if\s+false;\s*\}/);
  assert.match(rulesText, /request\.auth\.token\.email_verified\s*==\s*true/);
  assert.match(rulesText, /affectedKeys\(\)\.hasOnly\(/);
  assert.match(rulesText, /request\.time/);
  assert.match(rulesText, /isDeviceBlocked\(/);
  assert.match(rulesText, /isUidBlocked\(/);
});

test('Dirty Dozen #1-7 & #12: invalid or malicious payloads are rejected against blueprint', () => {
  // #1 Unverified email spoof
  const r1 = validatePayloadAgainstBlueprint(
    'UserProfile',
    {
      uid: 'u1',
      email: 'a@b.com',
      displayName: 'Attacker',
      deviceId: 'DEV-123',
      createdAt: 't',
      updatedAt: 't',
    },
    { uid: 'u1', emailVerified: false, targetId: 'u1' }
  );
  assert.equal(r1.allowed, false);

  // #2 Shadow / ghost field injection
  const r2 = validatePayloadAgainstBlueprint(
    'UserProfile',
    {
      uid: 'u1',
      email: 'a@b.com',
      displayName: 'User',
      deviceId: 'DEV-123',
      createdAt: 't',
      updatedAt: 't',
      isAdmin: true,
    },
    { uid: 'u1', emailVerified: true, targetId: 'u1' }
  );
  assert.equal(r2.allowed, false);

  // #4 Identity spoofing on SongDoc
  const r4 = validatePayloadAgainstBlueprint(
    'SongDoc',
    {
      id: '1',
      ownerUid: 'victim-uid',
      isPublicReadOnly: false,
      orden: 1,
      titulo: 'TEST',
      tonoOriginal: 'C',
      modalidad: 'MAYOR',
      genero: 'GENERAL',
      ritmo: 'GENERAL',
      letraConAcordes: 'C G Am F',
      tonosCantantes: {},
      createdAt: 't',
      updatedAt: 't',
    },
    { uid: 'attacker-uid', emailVerified: true }
  );
  assert.equal(r4.allowed, false);

  // #6 ID poisoning
  const r6 = validatePayloadAgainstBlueprint(
    'SongDoc',
    {
      id: 'bad/id$chars',
      ownerUid: 'u1',
      isPublicReadOnly: false,
      orden: 1,
      titulo: 'TEST',
      tonoOriginal: 'C',
      modalidad: 'MAYOR',
      genero: 'GENERAL',
      ritmo: 'GENERAL',
      letraConAcordes: 'C',
      tonosCantantes: {},
      createdAt: 't',
      updatedAt: 't',
    },
    { uid: 'u1', emailVerified: true }
  );
  assert.equal(r6.allowed, false);

  // #7 Oversized lyrics (>20,000)
  const r7 = validatePayloadAgainstBlueprint(
    'SongDoc',
    {
      id: '1',
      ownerUid: 'u1',
      isPublicReadOnly: false,
      orden: 1,
      titulo: 'HUGE',
      tonoOriginal: 'C',
      modalidad: 'MAYOR',
      genero: 'GENERAL',
      ritmo: 'GENERAL',
      letraConAcordes: 'A'.repeat(25000),
      tonosCantantes: {},
      createdAt: 't',
      updatedAt: 't',
    },
    { uid: 'u1', emailVerified: true }
  );
  assert.equal(r7.allowed, false);

  // #8 Blacklist bypass attempt
  const r8 = validatePayloadAgainstBlueprint(
    'GroupDeviceDoc',
    {
      groupId: 'grp_1',
      deviceId: 'DEV-1',
      groupOwnerUid: 'owner1',
      memberUid: 'm1',
      name: 'Blocked User',
      status: 'active',
      joinedAt: 't',
      lastSeenAt: 't',
      updatedAt: 't',
    },
    { uid: 'm1', emailVerified: true, isBlocked: true }
  );
  assert.equal(r8.allowed, false);

  // #12 Type poisoning on name
  const r12 = validatePayloadAgainstBlueprint(
    'GroupDeviceDoc',
    {
      groupId: 'grp_1',
      deviceId: 'DEV-1',
      groupOwnerUid: 'owner1',
      memberUid: 'm1',
      name: 12345,
      status: 'active',
      joinedAt: 't',
      lastSeenAt: 't',
      updatedAt: 't',
    },
    { uid: 'm1', emailVerified: true }
  );
  assert.equal(r12.allowed, false);
});

test('Sanitizers clamp outgoing payloads within blueprint boundaries and compute incremental diffs', () => {
  const sanitizedSong = toFirestoreSongPayload(
    {
      id: 'song / #1!',
      orden: 1,
      titulo: 'X'.repeat(300),
      tonoOriginal: 'C',
      modalidad: 'MAYOR',
      genero: 'BOLERO',
      ritmo: 'BOLERO',
      letraConAcordes: 'L'.repeat(25000),
      tonosCantantes: { 'juan ': 'd' },
    },
    'user_123',
    false
  );
  assert.equal(BLUEPRINT_LIMITS.ID_PATTERN.test(sanitizedSong.id), true);
  assert.equal(sanitizedSong.titulo.length, BLUEPRINT_LIMITS.SONG_TITLE_MAX_LEN);
  assert.equal(sanitizedSong.letraConAcordes.length, BLUEPRINT_LIMITS.LYRICS_MAX_LEN);
  assert.equal(sanitizedSong.tonosCantantes.JUAN, 'd');

  const sanitizedRep = toFirestoreRepertoirePayload(
    'sabado noche',
    {
      id: 'sabado',
      nombre: '',
      cantante: '',
      canciones: Array.from({ length: 450 }, (_, i) => String(i + 1)),
      cantantesCanciones: {},
      colores: {},
    },
    'user_123',
    false
  );
  assert.equal(sanitizeFirestoreId('sabado noche'), 'sabado_noche');
  assert.equal(sanitizedRep.canciones.length, BLUEPRINT_LIMITS.REPERTOIRE_SONGS_MAX);

  const prev: AtrilRepertoireSnapshot = {
    songs: [
      {
        id: '1',
        orden: 1,
        titulo: 'UNO',
        tonoOriginal: 'C',
        modalidad: 'MAYOR',
        genero: 'G',
        ritmo: 'R',
        letraConAcordes: 'C',
        tonosCantantes: {},
      },
      {
        id: '2',
        orden: 2,
        titulo: 'DOS',
        tonoOriginal: 'D',
        modalidad: 'MAYOR',
        genero: 'G',
        ritmo: 'R',
        letraConAcordes: 'D',
        tonosCantantes: {},
      },
    ],
    repertorios: {},
    ritmosOrder: ['R'],
  };
  const next: AtrilRepertoireSnapshot = {
    songs: [
      { ...prev.songs[0], titulo: 'UNO EDITADO' },
      {
        id: '3',
        orden: 3,
        titulo: 'TRES',
        tonoOriginal: 'E',
        modalidad: 'MAYOR',
        genero: 'G',
        ritmo: 'R',
        letraConAcordes: 'E',
        tonosCantantes: {},
      },
    ],
    repertorios: {},
    ritmosOrder: ['R'],
  };
  const diff = buildFirestoreSnapshotDiff({ prev, next });
  assert.deepEqual(
    diff.upsertSongs.map((s) => s.id),
    ['1', '3']
  );
  assert.deepEqual(diff.deleteSongIds, ['2']);
  assert.equal(diff.ritmosChanged, false);
});

test('Production firestore.rules and blueprint validate GroupJoinPresenceDoc securely', () => {
  const rulesText = fs.readFileSync('firestore.rules', 'utf8');
  assert.match(rulesText, /match \/group_joins\/\{joinId\}/);
  assert.match(rulesText, /isValidGroupJoinPresenceDoc/);

  const validJoin = validatePayloadAgainstBlueprint(
    'GroupJoinPresenceDoc',
    {
      joinId: 'sheet123__DEV-1',
      groupId: 'sheet123',
      deviceId: 'DEV-1',
      groupOwnerUid: 'owner-uid',
      memberUid: 'member-uid',
      name: 'Carlos',
      joinedAt: 't',
      lastSeenAt: 't',
      createdAt: 't',
      updatedAt: 't',
    },
    { uid: 'member-uid', emailVerified: true, targetId: 'sheet123__DEV-1' }
  );
  assert.equal(validJoin.allowed, true);

  const spoofedMember = validatePayloadAgainstBlueprint(
    'GroupJoinPresenceDoc',
    {
      joinId: 'sheet123__DEV-1',
      groupId: 'sheet123',
      deviceId: 'DEV-1',
      groupOwnerUid: 'owner-uid',
      memberUid: 'victim-uid',
      name: 'Attacker',
      joinedAt: 't',
      lastSeenAt: 't',
      createdAt: 't',
      updatedAt: 't',
    },
    { uid: 'attacker-uid', emailVerified: true, targetId: 'sheet123__DEV-1' }
  );
  assert.equal(spoofedMember.allowed, false);

  const shadowField = validatePayloadAgainstBlueprint(
    'GroupJoinPresenceDoc',
    {
      joinId: 'sheet123__DEV-1',
      groupId: 'sheet123',
      deviceId: 'DEV-1',
      groupOwnerUid: 'owner-uid',
      memberUid: 'member-uid',
      name: 'Carlos',
      email: 'carlos@example.com',
      joinedAt: 't',
      lastSeenAt: 't',
      createdAt: 't',
      updatedAt: 't',
    },
    { uid: 'member-uid', emailVerified: true, targetId: 'sheet123__DEV-1' }
  );
  assert.equal(shadowField.allowed, false);
});

test('Production firestore.rules and blueprint validate GroupPresenceDeviceDoc without PII', () => {
  const rulesText = fs.readFileSync('firestore.rules', 'utf8');
  assert.match(rulesText, /match \/group_presence\/\{groupId\}\/devices\/\{deviceId\}/);
  assert.match(rulesText, /isValidGroupPresenceDevice/);

  const validPresence = validatePayloadAgainstBlueprint(
    'GroupPresenceDeviceDoc',
    {
      groupId: '1GwlDvznRkgtLQgs1MzH-sJZu08MBHHkvZPH0gl_ZCgE',
      deviceId: 'DEV-123',
      name: 'Mateo',
      status: 'ACTIVE',
      joinedAt: 't',
      lastSeenAt: 't',
      updatedAt: 't',
    },
    { uid: '', emailVerified: false }
  );
  assert.equal(validPresence.allowed, true);

  const shortGroupIdRejected = validatePayloadAgainstBlueprint(
    'GroupPresenceDeviceDoc',
    {
      groupId: 'short-id',
      deviceId: 'DEV-123',
      name: 'Mateo',
      status: 'ACTIVE',
      joinedAt: 't',
      lastSeenAt: 't',
      updatedAt: 't',
    },
    { uid: '', emailVerified: false }
  );
  assert.equal(shortGroupIdRejected.allowed, false);

  const piiFieldRejected = validatePayloadAgainstBlueprint(
    'GroupPresenceDeviceDoc',
    {
      groupId: '1GwlDvznRkgtLQgs1MzH-sJZu08MBHHkvZPH0gl_ZCgE',
      deviceId: 'DEV-123',
      name: 'Mateo',
      email: 'mateo@example.com',
      status: 'ACTIVE',
      joinedAt: 't',
      lastSeenAt: 't',
      updatedAt: 't',
    },
    { uid: '', emailVerified: false }
  );
  assert.equal(piiFieldRejected.allowed, false);
});

test('Production firestore.rules and blueprint validate SharedGroupMetaDoc without PII', () => {
  const rulesText = fs.readFileSync('firestore.rules', 'utf8');
  assert.match(rulesText, /match \/shared_groups\/\{groupId\}/);
  assert.match(rulesText, /isValidSharedGroupMeta/);
  assert.match(rulesText, /isValidSharedGroupSong/);
  assert.match(rulesText, /isValidSharedGroupRepertoire/);

  const validMeta = validatePayloadAgainstBlueprint(
    'SharedGroupMetaDoc',
    {
      groupId: '1GwlDvznRkgtLQgs1MzH-sJZu08MBHHkvZPH0gl_ZCgE',
      title: 'Grupo: Banda Viva.json',
      status: 'ACTIVE',
      restrictedToMembers: false,
      ritmosOrder: ['CUMBIA'],
      songIds: ['1'],
      repertoireIds: ['rep1'],
      blockedDeviceIds: [],
      updatedAt: 't',
    },
    { uid: '', emailVerified: false }
  );
  assert.equal(validMeta.allowed, true);

  const piiRejected = validatePayloadAgainstBlueprint(
    'SharedGroupMetaDoc',
    {
      groupId: '1GwlDvznRkgtLQgs1MzH-sJZu08MBHHkvZPH0gl_ZCgE',
      title: 'Grupo: Banda Viva.json',
      ownerEmail: 'admin@banda.com',
      status: 'ACTIVE',
      restrictedToMembers: false,
      ritmosOrder: ['CUMBIA'],
      songIds: ['1'],
      repertoireIds: ['rep1'],
      blockedDeviceIds: [],
      updatedAt: 't',
    },
    { uid: '', emailVerified: false }
  );
  assert.equal(piiRejected.allowed, false);
});
