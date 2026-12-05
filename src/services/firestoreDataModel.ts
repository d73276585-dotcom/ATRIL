import type {
  AtrilRepertoireSnapshot,
  GroupDeviceEntry,
  RepertoireItem,
  RepertoriosMap,
  Song,
} from '../types/repertoire';

/**
 * Volumetric & structural constants synchronized verbatim with firebase-blueprint.json
 */
export const BLUEPRINT_LIMITS = {
  ID_PATTERN: /^[a-zA-Z0-9_-]+$/,
  ID_MAX_LEN: 128,
  SHORT_ID_MAX_LEN: 64,
  EMAIL_MAX_LEN: 160,
  DISPLAY_NAME_MAX_LEN: 80,
  TITLE_MAX_LEN: 120,
  URL_MAX_LEN: 300,
  SONG_TITLE_MAX_LEN: 140,
  TONO_MAX_LEN: 16,
  MODALIDAD_MAX_LEN: 24,
  GENERO_MAX_LEN: 60,
  RITMO_MAX_LEN: 60,
  LYRICS_MAX_LEN: 20000,
  RITMOS_ORDER_MAX: 60,
  REPERTOIRE_NAME_MAX_LEN: 80,
  REPERTOIRE_SONGS_MAX: 400,
  REPERTOIRE_MAPS_MAX: 400,
  TONOS_CANTANTES_MAX: 100,
} as const;

export function sanitizeFirestoreId(
  raw: string,
  maxLen: number = BLUEPRINT_LIMITS.SHORT_ID_MAX_LEN
): string {
  const cleaned = (raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, maxLen);
  return cleaned || 'item';
}

export function clampStr(raw: unknown, maxLen: number, fallback = ''): string {
  const str = typeof raw === 'string' ? raw.trim() : '';
  if (!str) return fallback.slice(0, maxLen);
  return str.slice(0, maxLen);
}

export function sanitizeStringRecord(
  record: Record<string, string> | undefined,
  maxEntries: number,
  maxValLen = 60,
  uppercaseKeys = false
): Record<string, string> {
  if (!record || typeof record !== 'object') return {};
  const out: Record<string, string> = {};
  let count = 0;
  for (const [k, v] of Object.entries(record)) {
    if (count >= maxEntries) break;
    const cleanKey = (uppercaseKeys ? k.toUpperCase() : k).trim().slice(0, 64);
    const cleanVal = clampStr(v, maxValLen, '');
    if (cleanKey && cleanVal) {
      out[cleanKey] = cleanVal;
      count++;
    }
  }
  return out;
}

export interface SanitizedSongPayload {
  id: string;
  ownerUid: string;
  isPublicReadOnly: boolean;
  orden: number;
  titulo: string;
  tonoOriginal: string;
  modalidad: string;
  genero: string;
  ritmo: string;
  letraConAcordes: string;
  tonosCantantes: Record<string, string>;
}

export function toFirestoreSongPayload(
  song: Song,
  ownerUid: string,
  isPublicReadOnly: boolean
): SanitizedSongPayload {
  const safeId = sanitizeFirestoreId(String(song.id || song.orden || '1'), BLUEPRINT_LIMITS.SHORT_ID_MAX_LEN);
  const safeOrden =
    typeof song.orden === 'number' && Number.isFinite(song.orden)
      ? Math.max(0, Math.min(100000, Math.round(song.orden)))
      : 0;
  return {
    id: safeId,
    ownerUid: sanitizeFirestoreId(ownerUid, BLUEPRINT_LIMITS.ID_MAX_LEN),
    isPublicReadOnly: Boolean(isPublicReadOnly),
    orden: safeOrden,
    titulo: clampStr(song.titulo, BLUEPRINT_LIMITS.SONG_TITLE_MAX_LEN, `TEMA ${safeId}`),
    tonoOriginal: clampStr(song.tonoOriginal, BLUEPRINT_LIMITS.TONO_MAX_LEN, 'C'),
    modalidad: clampStr(song.modalidad, BLUEPRINT_LIMITS.MODALIDAD_MAX_LEN, 'MAYOR'),
    genero: clampStr(song.genero, BLUEPRINT_LIMITS.GENERO_MAX_LEN, 'GENERAL'),
    ritmo: clampStr(song.ritmo, BLUEPRINT_LIMITS.RITMO_MAX_LEN, 'GENERAL'),
    letraConAcordes: clampStr(song.letraConAcordes, BLUEPRINT_LIMITS.LYRICS_MAX_LEN, ''),
    tonosCantantes: sanitizeStringRecord(
      song.tonosCantantes,
      BLUEPRINT_LIMITS.TONOS_CANTANTES_MAX,
      BLUEPRINT_LIMITS.TONO_MAX_LEN,
      true
    ),
  };
}

export interface SanitizedRepertoirePayload {
  id: string;
  ownerUid: string;
  isPublicReadOnly: boolean;
  nombre: string;
  cantante: string;
  canciones: string[];
  cantantesCanciones: Record<string, string>;
  colores: Record<string, string>;
}

export function toFirestoreRepertoirePayload(
  repId: string,
  rep: RepertoireItem,
  ownerUid: string,
  isPublicReadOnly: boolean
): SanitizedRepertoirePayload {
  const safeId = sanitizeFirestoreId(repId || rep.id, BLUEPRINT_LIMITS.SHORT_ID_MAX_LEN);
  const canciones = Array.isArray(rep.canciones)
    ? rep.canciones
        .map((id) => String(id).trim().slice(0, BLUEPRINT_LIMITS.SHORT_ID_MAX_LEN))
        .filter(Boolean)
        .slice(0, BLUEPRINT_LIMITS.REPERTOIRE_SONGS_MAX)
    : [];

  return {
    id: safeId,
    ownerUid: sanitizeFirestoreId(ownerUid, BLUEPRINT_LIMITS.ID_MAX_LEN),
    isPublicReadOnly: Boolean(isPublicReadOnly),
    nombre: clampStr(rep.nombre, BLUEPRINT_LIMITS.REPERTOIRE_NAME_MAX_LEN, safeId.toUpperCase()),
    cantante: clampStr(rep.cantante, BLUEPRINT_LIMITS.GENERO_MAX_LEN, ''),
    canciones,
    cantantesCanciones: sanitizeStringRecord(
      rep.cantantesCanciones,
      BLUEPRINT_LIMITS.REPERTOIRE_MAPS_MAX,
      BLUEPRINT_LIMITS.GENERO_MAX_LEN
    ),
    colores: sanitizeStringRecord(
      rep.colores,
      BLUEPRINT_LIMITS.REPERTOIRE_MAPS_MAX,
      32
    ),
  };
}

export function sanitizeRitmosOrder(ritmosOrder: string[]): string[] {
  return (Array.isArray(ritmosOrder) ? ritmosOrder : [])
    .map((r) => clampStr(r, BLUEPRINT_LIMITS.RITMO_MAX_LEN, ''))
    .filter(Boolean)
    .slice(0, BLUEPRINT_LIMITS.RITMOS_ORDER_MAX);
}

export function normalizeSnapshotForFirestore(
  snapshot: AtrilRepertoireSnapshot,
  ownerUid: string,
  isPublicReadOnly: boolean
): {
  songs: SanitizedSongPayload[];
  repertoires: SanitizedRepertoirePayload[];
  ritmosOrder: string[];
} {
  const songs = (snapshot.songs || []).map((s) =>
    toFirestoreSongPayload(s, ownerUid, isPublicReadOnly)
  );
  const repertoires = Object.entries(snapshot.repertorios || {}).map(([repId, rep]) =>
    toFirestoreRepertoirePayload(repId, rep, ownerUid, isPublicReadOnly)
  );
  return {
    songs,
    repertoires,
    ritmosOrder: sanitizeRitmosOrder(snapshot.ritmosOrder || []),
  };
}

export function buildFirestoreSnapshotDiff(params: {
  prev?: AtrilRepertoireSnapshot | null;
  next: AtrilRepertoireSnapshot;
}): {
  upsertSongs: Song[];
  deleteSongIds: string[];
  upsertRepertoireIds: string[];
  deleteRepertoireIds: string[];
  ritmosChanged: boolean;
} {
  const prevSongs = new Map<string, Song>(
    (params.prev?.songs || []).map((s) => [sanitizeFirestoreId(String(s.id)), s])
  );
  const nextSongs = new Map<string, Song>(
    (params.next.songs || []).map((s) => [sanitizeFirestoreId(String(s.id)), s])
  );

  const upsertSongs: Song[] = [];
  for (const [id, song] of nextSongs.entries()) {
    const oldSong = prevSongs.get(id);
    if (!oldSong || JSON.stringify(oldSong) !== JSON.stringify(song)) {
      upsertSongs.push(song);
    }
  }

  const deleteSongIds: string[] = [];
  for (const id of prevSongs.keys()) {
    if (!nextSongs.has(id)) {
      deleteSongIds.push(id);
    }
  }

  const prevReps: RepertoriosMap = params.prev?.repertorios || {};
  const nextReps: RepertoriosMap = params.next.repertorios || {};
  const prevRepKeys = new Map(
    Object.entries(prevReps).map(([k, v]) => [sanitizeFirestoreId(k), v])
  );
  const nextRepKeys = new Map(
    Object.entries(nextReps).map(([k, v]) => [sanitizeFirestoreId(k), v])
  );

  const upsertRepertoireIds: string[] = [];
  for (const [id, rep] of nextRepKeys.entries()) {
    const oldRep = prevRepKeys.get(id);
    if (!oldRep || JSON.stringify(oldRep) !== JSON.stringify(rep)) {
      upsertRepertoireIds.push(id);
    }
  }

  const deleteRepertoireIds: string[] = [];
  for (const id of prevRepKeys.keys()) {
    if (!nextRepKeys.has(id)) {
      deleteRepertoireIds.push(id);
    }
  }

  const ritmosChanged =
    !params.prev ||
    JSON.stringify(params.prev.ritmosOrder || []) !==
      JSON.stringify(params.next.ritmosOrder || []);

  return {
    upsertSongs,
    deleteSongIds,
    upsertRepertoireIds,
    deleteRepertoireIds,
    ritmosChanged,
  };
}

export function validatePayloadAgainstBlueprint(
  entity:
    | 'UserProfile'
    | 'SongDoc'
    | 'RepertoireDoc'
    | 'GroupWorkspace'
    | 'GroupDeviceDoc'
    | 'GroupJoinPresenceDoc'
    | 'GroupPresenceDeviceDoc'
    | 'SharedGroupMetaDoc',
  payload: Record<string, unknown>,
  authContext: { uid: string; emailVerified: boolean; targetId?: string; isBlocked?: boolean }
): { allowed: boolean; reason?: string } {
  if (entity === 'SharedGroupMetaDoc') {
    const allowed = [
      'groupId',
      'title',
      'status',
      'restrictedToMembers',
      'ritmosOrder',
      'songIds',
      'repertoireIds',
      'blockedDeviceIds',
      'updatedAt',
    ];
    const keys = Object.keys(payload);
    if (!allowed.every((k) => keys.includes(k)) || keys.some((k) => !allowed.includes(k))) {
      return { allowed: false, reason: 'PERMISSION_DENIED: invalid SharedGroupMetaDoc keys' };
    }
    if (
      typeof payload.groupId !== 'string' ||
      payload.groupId.length < 20 ||
      payload.groupId.length > BLUEPRINT_LIMITS.ID_MAX_LEN ||
      !BLUEPRINT_LIMITS.ID_PATTERN.test(payload.groupId) ||
      typeof payload.title !== 'string' ||
      payload.title.length < 1 ||
      payload.title.length > BLUEPRINT_LIMITS.TITLE_MAX_LEN ||
      (payload.status !== 'ACTIVE' && payload.status !== 'DELETED') ||
      typeof payload.restrictedToMembers !== 'boolean' ||
      !Array.isArray(payload.ritmosOrder) ||
      !Array.isArray(payload.songIds) ||
      !Array.isArray(payload.repertoireIds) ||
      !Array.isArray(payload.blockedDeviceIds)
    ) {
      return { allowed: false, reason: 'PERMISSION_DENIED: invalid SharedGroupMetaDoc values' };
    }
    return { allowed: true };
  }

  if (entity === 'GroupPresenceDeviceDoc') {
    const allowed = [
      'groupId',
      'deviceId',
      'name',
      'status',
      'joinedAt',
      'lastSeenAt',
      'updatedAt',
    ];
    const keys = Object.keys(payload);
    if (!allowed.every((k) => keys.includes(k)) || keys.some((k) => !allowed.includes(k))) {
      return { allowed: false, reason: 'PERMISSION_DENIED: invalid GroupPresenceDeviceDoc keys' };
    }
    if (
      typeof payload.groupId !== 'string' ||
      payload.groupId.length < 20 ||
      payload.groupId.length > BLUEPRINT_LIMITS.ID_MAX_LEN ||
      !BLUEPRINT_LIMITS.ID_PATTERN.test(payload.groupId) ||
      typeof payload.deviceId !== 'string' ||
      payload.deviceId.length < 1 ||
      payload.deviceId.length > BLUEPRINT_LIMITS.SHORT_ID_MAX_LEN ||
      !BLUEPRINT_LIMITS.ID_PATTERN.test(payload.deviceId) ||
      typeof payload.name !== 'string' ||
      payload.name.length < 1 ||
      payload.name.length > BLUEPRINT_LIMITS.DISPLAY_NAME_MAX_LEN ||
      (payload.status !== 'ACTIVE' && payload.status !== 'BLOCKED')
    ) {
      return { allowed: false, reason: 'PERMISSION_DENIED: invalid GroupPresenceDeviceDoc values' };
    }
    if (authContext.isBlocked && payload.status === 'ACTIVE') {
      return { allowed: false, reason: 'PERMISSION_DENIED: blocked device cannot silently stay active' };
    }
    return { allowed: true };
  }

  if (!authContext.uid || !authContext.emailVerified) {
    return { allowed: false, reason: 'PERMISSION_DENIED: unverified or missing auth' };
  }

  if (entity === 'UserProfile') {
    const allowed = ['uid', 'email', 'displayName', 'deviceId', 'createdAt', 'updatedAt'];
    const keys = Object.keys(payload);
    if (!allowed.every((k) => keys.includes(k)) || keys.some((k) => !allowed.includes(k))) {
      return { allowed: false, reason: 'PERMISSION_DENIED: shadow or missing UserProfile fields' };
    }
    if (
      payload.uid !== authContext.uid ||
      (authContext.targetId && payload.uid !== authContext.targetId) ||
      typeof payload.email !== 'string' ||
      payload.email.length > BLUEPRINT_LIMITS.EMAIL_MAX_LEN ||
      typeof payload.deviceId !== 'string' ||
      !BLUEPRINT_LIMITS.ID_PATTERN.test(payload.deviceId)
    ) {
      return { allowed: false, reason: 'PERMISSION_DENIED: invalid UserProfile fields' };
    }
    return { allowed: true };
  }

  if (entity === 'SongDoc') {
    const allowed = [
      'id',
      'ownerUid',
      'isPublicReadOnly',
      'orden',
      'titulo',
      'tonoOriginal',
      'modalidad',
      'genero',
      'ritmo',
      'letraConAcordes',
      'tonosCantantes',
      'createdAt',
      'updatedAt',
    ];
    const keys = Object.keys(payload);
    if (!allowed.every((k) => keys.includes(k)) || keys.some((k) => !allowed.includes(k))) {
      return { allowed: false, reason: 'PERMISSION_DENIED: shadow or missing SongDoc fields' };
    }
    if (
      typeof payload.id !== 'string' ||
      !BLUEPRINT_LIMITS.ID_PATTERN.test(payload.id) ||
      payload.id.length > BLUEPRINT_LIMITS.SHORT_ID_MAX_LEN ||
      payload.ownerUid !== authContext.uid ||
      typeof payload.letraConAcordes !== 'string' ||
      payload.letraConAcordes.length > BLUEPRINT_LIMITS.LYRICS_MAX_LEN
    ) {
      return { allowed: false, reason: 'PERMISSION_DENIED: invalid SongDoc fields' };
    }
    return { allowed: true };
  }

  if (entity === 'GroupDeviceDoc') {
    const allowed = [
      'groupId',
      'deviceId',
      'groupOwnerUid',
      'memberUid',
      'name',
      'status',
      'joinedAt',
      'lastSeenAt',
      'updatedAt',
    ];
    const keys = Object.keys(payload);
    if (!allowed.every((k) => keys.includes(k)) || keys.some((k) => !allowed.includes(k))) {
      return { allowed: false, reason: 'PERMISSION_DENIED: invalid GroupDeviceDoc keys' };
    }
    if (authContext.isBlocked && payload.status === 'active') {
      return { allowed: false, reason: 'PERMISSION_DENIED: blocked device cannot reactivate' };
    }
    if (
      typeof payload.name !== 'string' ||
      payload.name.length < 1 ||
      payload.name.length > BLUEPRINT_LIMITS.DISPLAY_NAME_MAX_LEN ||
      (payload.status !== 'active' && payload.status !== 'blocked')
    ) {
      return { allowed: false, reason: 'PERMISSION_DENIED: invalid GroupDeviceDoc values' };
    }
    return { allowed: true };
  }

  if (entity === 'GroupJoinPresenceDoc') {
    const allowed = [
      'joinId',
      'groupId',
      'deviceId',
      'groupOwnerUid',
      'memberUid',
      'name',
      'joinedAt',
      'lastSeenAt',
      'createdAt',
      'updatedAt',
    ];
    const keys = Object.keys(payload);
    if (!allowed.every((k) => keys.includes(k)) || keys.some((k) => !allowed.includes(k))) {
      return { allowed: false, reason: 'PERMISSION_DENIED: invalid GroupJoinPresenceDoc keys' };
    }
    if (
      payload.memberUid !== authContext.uid ||
      typeof payload.joinId !== 'string' ||
      !BLUEPRINT_LIMITS.ID_PATTERN.test(payload.joinId) ||
      typeof payload.groupId !== 'string' ||
      !BLUEPRINT_LIMITS.ID_PATTERN.test(payload.groupId) ||
      typeof payload.deviceId !== 'string' ||
      !BLUEPRINT_LIMITS.ID_PATTERN.test(payload.deviceId) ||
      typeof payload.groupOwnerUid !== 'string' ||
      !BLUEPRINT_LIMITS.ID_PATTERN.test(payload.groupOwnerUid) ||
      typeof payload.name !== 'string' ||
      payload.name.length < 1 ||
      payload.name.length > BLUEPRINT_LIMITS.DISPLAY_NAME_MAX_LEN
    ) {
      return { allowed: false, reason: 'PERMISSION_DENIED: invalid GroupJoinPresenceDoc values' };
    }
    return { allowed: true };
  }

  return { allowed: true };
}

export function buildGroupDeviceSummary(
  data: Partial<GroupDeviceEntry> & { deviceId: string; status?: string }
): GroupDeviceEntry {
  return {
    deviceId: data.deviceId,
    name: data.name || 'Integrante',
    email: data.email,
    joinedAt: data.joinedAt || new Date().toISOString(),
    lastSeenAt: data.lastSeenAt || new Date().toISOString(),
  };
}
