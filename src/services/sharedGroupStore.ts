import firebaseConfig from '../../firebase-applet-config.json';
import type {
  AtrilRepertoireSnapshot,
  GroupDeviceEntry,
  RepertoireItem,
  RepertoriosMap,
  Song,
} from '../types/repertoire';
import { DEFAULT_RITMOS_ORDER } from '../data/seedRepertoire';
import { sortSongsCorrelative } from '../utils/correlativeOrder';
import {
  BLUEPRINT_LIMITS,
  clampStr,
  sanitizeFirestoreId,
  sanitizeRitmosOrder,
  sanitizeStringRecord,
} from './firestoreDataModel';

export interface SharedGroupMirrorActiveResult {
  status: 'ACTIVE';
  title: string;
  snapshot: AtrilRepertoireSnapshot;
}

export interface SharedGroupMirrorDeletedResult {
  status: 'DELETED';
}

export interface SharedGroupMirrorRestrictedResult {
  status: 'RESTRICTED';
}

export type SharedGroupMirrorResult =
  | SharedGroupMirrorActiveResult
  | SharedGroupMirrorDeletedResult
  | SharedGroupMirrorRestrictedResult;

interface FirestoreValue {
  stringValue?: string;
  booleanValue?: boolean;
  integerValue?: string;
  doubleValue?: number;
  timestampValue?: string;
  arrayValue?: { values?: FirestoreValue[] };
  mapValue?: { fields?: Record<string, FirestoreValue> };
}

interface FirestoreDocumentRaw {
  name?: string;
  fields?: Record<string, FirestoreValue>;
}

const VALID_DRIVE_GROUP_ID_PATTERN = /^[a-zA-Z0-9_-]{20,128}$/;
const FIRESTORE_REQUEST_TIMEOUT_MS = 5_000;
const MIRROR_CACHE_TTL_MS = 5_000;
const RATE_LIMIT_COOLDOWN_MS = 15_000;
const MAX_MIRROR_SONGS = 500;
const MAX_MIRROR_REPERTOIRES = 100;
const MAX_MIRROR_BLOCKED_DEVICES = 200;
const COMMIT_BATCH_SIZE = 350;

const mirrorMemoryCache = new Map<
  string,
  { fetchedAt: number; data: SharedGroupMirrorResult }
>();
const inFlightMirrorReads = new Map<string, Promise<SharedGroupMirrorResult | null>>();
let mirrorCooldownUntilMs = 0;

export function resetSharedGroupStoreCacheForTests(): void {
  mirrorMemoryCache.clear();
  inFlightMirrorReads.clear();
  mirrorCooldownUntilMs = 0;
}

export function isValidSharedMirrorGroupId(groupId: string): boolean {
  return VALID_DRIVE_GROUP_ID_PATTERN.test((groupId || '').trim());
}

function getDatabaseResourcePath(): string {
  const projectId = firebaseConfig.projectId;
  const databaseId = firebaseConfig.firestoreDatabaseId || '(default)';
  return `projects/${projectId}/databases/${databaseId}`;
}

function getFirestoreRestBaseUrl(): string {
  return `https://firestore.googleapis.com/v1/${getDatabaseResourcePath()}`;
}

function buildMetaDocumentName(groupId: string): string {
  return `${getDatabaseResourcePath()}/documents/shared_groups/${groupId}/meta/main`;
}

function buildSongDocumentName(groupId: string, songId: string): string {
  return `${getDatabaseResourcePath()}/documents/shared_groups/${groupId}/songs/${songId}`;
}

function buildRepertoireDocumentName(groupId: string, repId: string): string {
  return `${getDatabaseResourcePath()}/documents/shared_groups/${groupId}/repertoires/${repId}`;
}

function buildMetaUrl(groupId: string): string {
  return `${getFirestoreRestBaseUrl()}/documents/shared_groups/${encodeURIComponent(groupId)}/meta/main?key=${encodeURIComponent(firebaseConfig.apiKey)}`;
}

function buildCommitUrl(): string {
  return `${getFirestoreRestBaseUrl()}/documents:commit?key=${encodeURIComponent(firebaseConfig.apiKey)}`;
}

function buildGroupRunQueryUrl(groupId: string): string {
  return `${getFirestoreRestBaseUrl()}/documents/shared_groups/${encodeURIComponent(groupId)}:runQuery?key=${encodeURIComponent(firebaseConfig.apiKey)}`;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = FIRESTORE_REQUEST_TIMEOUT_MS
): Promise<Response> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer =
    controller && timeoutMs > 0
      ? setTimeout(() => {
          controller.abort();
        }, timeoutMs)
      : null;

  try {
    return await fetch(url, {
      ...init,
      cache: 'no-store',
      ...(controller ? { signal: controller.signal } : {}),
    });
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function toStringArrayValue(items: string[]): FirestoreValue {
  if (items.length === 0) {
    return { arrayValue: {} };
  }
  return {
    arrayValue: {
      values: items.map((item) => ({ stringValue: item })),
    },
  };
}

function toStringMapValue(record: Record<string, string>): FirestoreValue {
  const fields: Record<string, FirestoreValue> = {};
  for (const [k, v] of Object.entries(record)) {
    fields[k] = { stringValue: v };
  }
  return {
    mapValue: { fields },
  };
}

function fromStringArrayValue(val: FirestoreValue | undefined): string[] {
  const arr = val?.arrayValue?.values;
  if (!Array.isArray(arr)) return [];
  return arr
    .map((entry) => (typeof entry?.stringValue === 'string' ? entry.stringValue.trim() : ''))
    .filter(Boolean);
}

function fromStringMapValue(val: FirestoreValue | undefined): Record<string, string> {
  const fields = val?.mapValue?.fields;
  if (!fields || typeof fields !== 'object') return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(fields)) {
    if (typeof v?.stringValue === 'string') {
      out[k] = v.stringValue;
    }
  }
  return out;
}

function fromNumberValue(val: FirestoreValue | undefined, fallback: number): number {
  if (typeof val?.doubleValue === 'number' && Number.isFinite(val.doubleValue)) {
    return val.doubleValue;
  }
  if (typeof val?.integerValue === 'string' && val.integerValue.trim()) {
    const n = Number(val.integerValue);
    if (Number.isFinite(n)) return n;
  }
  return fallback;
}

async function commitBatches(writes: Array<Record<string, unknown>>): Promise<boolean> {
  if (writes.length === 0) return true;
  for (let i = 0; i < writes.length; i += COMMIT_BATCH_SIZE) {
    const chunk = writes.slice(i, i + COMMIT_BATCH_SIZE);
    const res = await fetchWithTimeout(buildCommitUrl(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ writes: chunk }),
    });
    if (res.status === 429) {
      mirrorCooldownUntilMs = Date.now() + RATE_LIMIT_COOLDOWN_MS;
      return false;
    }
    if (!res.ok) {
      return false;
    }
  }
  return true;
}

/**
 * Mirrors an active shared group's Zero-PII songs, setlists, rhythm order, and
 * device blacklist into /shared_groups/{groupId} so invited members can open
 * ?g=... immediately even without Google login or when Drive drive.file blocks 3P reads.
 */
export async function publishSharedGroupToStore(params: {
  groupId: string;
  title: string;
  snapshot: AtrilRepertoireSnapshot;
}): Promise<boolean> {
  const cleanGroupId = (params.groupId || '').trim();
  if (!isValidSharedMirrorGroupId(cleanGroupId)) return false;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
  if (Date.now() < mirrorCooldownUntilMs) return false;

  const isDeleted =
    Boolean(params.snapshot.groupAccess?.deleted) ||
    String(params.snapshot.groupAccess?.status ?? '').toUpperCase() === 'DELETED';
  if (isDeleted) {
    return markSharedGroupDeletedInStore(cleanGroupId);
  }

  const cleanTitle = clampStr(params.title, BLUEPRINT_LIMITS.TITLE_MAX_LEN, 'Grupo Compartido - Atril');
  const restrictedToMembers = Boolean(params.snapshot.groupAccess?.restrictedToMembers);
  const ritmosOrder = sanitizeRitmosOrder(
    params.snapshot.ritmosOrder && params.snapshot.ritmosOrder.length > 0
      ? params.snapshot.ritmosOrder
      : DEFAULT_RITMOS_ORDER
  );

  const songsInput = (params.snapshot.songs || []).slice(0, MAX_MIRROR_SONGS);
  const songIdMap = new Map<string, string>();
  const songIds: string[] = [];
  const songWrites: Array<Record<string, unknown>> = [];
  const seenSongIds = new Set<string>();

  for (let idx = 0; idx < songsInput.length; idx++) {
    const s = songsInput[idx];
    const origId = String(s.id || s.orden || idx + 1).trim();
    let safeId = sanitizeFirestoreId(origId, BLUEPRINT_LIMITS.SHORT_ID_MAX_LEN);
    if (seenSongIds.has(safeId)) {
      safeId = sanitizeFirestoreId(`${safeId}_${idx + 1}`, BLUEPRINT_LIMITS.SHORT_ID_MAX_LEN);
    }
    seenSongIds.add(safeId);
    songIdMap.set(origId, safeId);
    songIds.push(safeId);

    const safeOrden =
      typeof s.orden === 'number' && Number.isFinite(s.orden)
        ? Math.max(0, Math.min(100000, Math.round(s.orden)))
        : idx + 1;
    const safeTonos = sanitizeStringRecord(
      s.tonosCantantes,
      BLUEPRINT_LIMITS.TONOS_CANTANTES_MAX,
      BLUEPRINT_LIMITS.TONO_MAX_LEN,
      true
    );

    songWrites.push({
      update: {
        name: buildSongDocumentName(cleanGroupId, safeId),
        fields: {
          groupId: { stringValue: cleanGroupId },
          id: { stringValue: safeId },
          orden: { integerValue: String(safeOrden) },
          titulo: { stringValue: clampStr(s.titulo, BLUEPRINT_LIMITS.SONG_TITLE_MAX_LEN, `TEMA ${safeId}`) },
          tonoOriginal: { stringValue: clampStr(s.tonoOriginal, BLUEPRINT_LIMITS.TONO_MAX_LEN, 'C') },
          modalidad: { stringValue: clampStr(s.modalidad, BLUEPRINT_LIMITS.MODALIDAD_MAX_LEN, 'MAYOR') },
          genero: { stringValue: clampStr(s.genero, BLUEPRINT_LIMITS.GENERO_MAX_LEN, 'GENERAL') },
          ritmo: { stringValue: clampStr(s.ritmo, BLUEPRINT_LIMITS.RITMO_MAX_LEN, 'GENERAL') },
          letraConAcordes: {
            stringValue: clampStr(s.letraConAcordes, BLUEPRINT_LIMITS.LYRICS_MAX_LEN, ''),
          },
          tonosCantantes: toStringMapValue(safeTonos),
        },
      },
      updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
    });
  }

  const repEntries = Object.entries(params.snapshot.repertorios || {}).slice(
    0,
    MAX_MIRROR_REPERTOIRES
  );
  const repertoireIds: string[] = [];
  const repWrites: Array<Record<string, unknown>> = [];
  const seenRepIds = new Set<string>();

  for (const [rawKey, rep] of repEntries) {
    let safeRepId = sanitizeFirestoreId(rawKey || rep.id, BLUEPRINT_LIMITS.SHORT_ID_MAX_LEN);
    if (seenRepIds.has(safeRepId)) continue;
    seenRepIds.add(safeRepId);
    repertoireIds.push(safeRepId);

    const mappedCanciones = Array.isArray(rep.canciones)
      ? rep.canciones
          .map((cid) => songIdMap.get(String(cid).trim()) || sanitizeFirestoreId(String(cid), 64))
          .filter(Boolean)
          .slice(0, BLUEPRINT_LIMITS.REPERTOIRE_SONGS_MAX)
      : [];

    const mappedCantantes: Record<string, string> = {};
    for (const [k, v] of Object.entries(rep.cantantesCanciones || {})) {
      const mappedKey = songIdMap.get(String(k).trim()) || String(k).trim();
      if (mappedKey && v) mappedCantantes[mappedKey] = v;
    }

    const mappedColores: Record<string, string> = {};
    for (const [k, v] of Object.entries(rep.colores || {})) {
      const mappedKey = songIdMap.get(String(k).trim()) || String(k).trim();
      if (mappedKey && v) mappedColores[mappedKey] = v;
    }

    repWrites.push({
      update: {
        name: buildRepertoireDocumentName(cleanGroupId, safeRepId),
        fields: {
          groupId: { stringValue: cleanGroupId },
          id: { stringValue: safeRepId },
          nombre: {
            stringValue: clampStr(rep.nombre, BLUEPRINT_LIMITS.REPERTOIRE_NAME_MAX_LEN, safeRepId.toUpperCase()),
          },
          cantante: { stringValue: clampStr(rep.cantante, BLUEPRINT_LIMITS.GENERO_MAX_LEN, '') },
          canciones: toStringArrayValue(mappedCanciones),
          cantantesCanciones: toStringMapValue(
            sanitizeStringRecord(
              mappedCantantes,
              BLUEPRINT_LIMITS.REPERTOIRE_MAPS_MAX,
              BLUEPRINT_LIMITS.GENERO_MAX_LEN
            )
          ),
          colores: toStringMapValue(
            sanitizeStringRecord(mappedColores, BLUEPRINT_LIMITS.REPERTOIRE_MAPS_MAX, 32)
          ),
        },
      },
      updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
    });
  }

  const blockedDeviceIds = Array.from(
    new Set(
      (params.snapshot.groupAccess?.blockedDevices || [])
        .map((d) => sanitizeFirestoreId(String(d.deviceId || '').toUpperCase(), 64))
        .filter((id) => Boolean(id && id !== 'item'))
    )
  ).slice(0, MAX_MIRROR_BLOCKED_DEVICES);

  const metaWrite: Record<string, unknown> = {
    update: {
      name: buildMetaDocumentName(cleanGroupId),
      fields: {
        groupId: { stringValue: cleanGroupId },
        title: { stringValue: cleanTitle },
        status: { stringValue: 'ACTIVE' },
        restrictedToMembers: { booleanValue: restrictedToMembers },
        ritmosOrder: toStringArrayValue(ritmosOrder),
        songIds: toStringArrayValue(songIds),
        repertoireIds: toStringArrayValue(repertoireIds),
        blockedDeviceIds: toStringArrayValue(blockedDeviceIds),
      },
    },
    updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
  };

  mirrorMemoryCache.delete(cleanGroupId);

  try {
    return await commitBatches([...songWrites, ...repWrites, metaWrite]);
  } catch {
    return false;
  }
}

export async function markSharedGroupDeletedInStore(groupId: string): Promise<boolean> {
  const cleanGroupId = (groupId || '').trim();
  if (!isValidSharedMirrorGroupId(cleanGroupId)) return false;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;

  mirrorMemoryCache.delete(cleanGroupId);

  const metaWrite: Record<string, unknown> = {
    update: {
      name: buildMetaDocumentName(cleanGroupId),
      fields: {
        groupId: { stringValue: cleanGroupId },
        title: { stringValue: 'Grupo Eliminado' },
        status: { stringValue: 'DELETED' },
        restrictedToMembers: { booleanValue: false },
        ritmosOrder: toStringArrayValue([]),
        songIds: toStringArrayValue([]),
        repertoireIds: toStringArrayValue([]),
        blockedDeviceIds: toStringArrayValue([]),
      },
    },
    updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
  };

  try {
    return await commitBatches([metaWrite]);
  } catch {
    return false;
  }
}

async function querySharedSubcollection(
  groupId: string,
  collectionId: 'songs' | 'repertoires'
): Promise<FirestoreDocumentRaw[] | null> {
  const res = await fetchWithTimeout(buildGroupRunQueryUrl(groupId), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId }],
        where: {
          fieldFilter: {
            field: { fieldPath: 'groupId' },
            op: 'EQUAL',
            value: { stringValue: groupId },
          },
        },
        limit: 500,
      },
    }),
  });

  if (res.status === 429) {
    mirrorCooldownUntilMs = Date.now() + RATE_LIMIT_COOLDOWN_MS;
    return null;
  }
  if (!res.ok) {
    return null;
  }

  const rows = (await res.json().catch(() => null)) as unknown;
  if (!Array.isArray(rows)) return [];
  const docs: FirestoreDocumentRaw[] = [];
  for (const row of rows) {
    if (row && typeof row === 'object' && 'document' in row) {
      const doc = (row as { document?: FirestoreDocumentRaw }).document;
      if (doc && doc.fields) docs.push(doc);
    }
  }
  return docs;
}

export async function fetchSharedGroupFromStore(
  groupId: string,
  options?: { forceRefresh?: boolean }
): Promise<SharedGroupMirrorResult | null> {
  const cleanGroupId = (groupId || '').trim();
  if (!isValidSharedMirrorGroupId(cleanGroupId)) return null;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return null;

  if (Date.now() < mirrorCooldownUntilMs) {
    return mirrorMemoryCache.get(cleanGroupId)?.data ?? null;
  }

  const cached = mirrorMemoryCache.get(cleanGroupId);
  if (!options?.forceRefresh && cached && Date.now() - cached.fetchedAt <= MIRROR_CACHE_TTL_MS) {
    return cached.data;
  }

  const inFlight = inFlightMirrorReads.get(cleanGroupId);
  if (inFlight) {
    return inFlight;
  }

  const fetchTask = (async (): Promise<SharedGroupMirrorResult | null> => {
    try {
      const metaRes = await fetchWithTimeout(buildMetaUrl(cleanGroupId), {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });

      if (metaRes.status === 429) {
        mirrorCooldownUntilMs = Date.now() + RATE_LIMIT_COOLDOWN_MS;
        return mirrorMemoryCache.get(cleanGroupId)?.data ?? null;
      }
      if (metaRes.status === 404 || !metaRes.ok) {
        return null;
      }

      const metaDoc = (await metaRes.json().catch(() => null)) as FirestoreDocumentRaw | null;
      const metaFields = metaDoc?.fields;
      if (!metaFields) return null;

      const status = String(metaFields.status?.stringValue || 'ACTIVE').trim().toUpperCase();
      if (status === 'DELETED') {
        const deletedResult: SharedGroupMirrorResult = { status: 'DELETED' };
        mirrorMemoryCache.set(cleanGroupId, { fetchedAt: Date.now(), data: deletedResult });
        return deletedResult;
      }

      if (metaFields.restrictedToMembers?.booleanValue === true) {
        const restrictedResult: SharedGroupMirrorResult = { status: 'RESTRICTED' };
        mirrorMemoryCache.set(cleanGroupId, { fetchedAt: Date.now(), data: restrictedResult });
        return restrictedResult;
      }

      const title =
        metaFields.title?.stringValue?.trim() || 'Grupo Compartido - Atril';
      const ritmosOrder = fromStringArrayValue(metaFields.ritmosOrder);
      const activeSongIdSet = new Set(fromStringArrayValue(metaFields.songIds));
      const activeRepIdSet = new Set(fromStringArrayValue(metaFields.repertoireIds));
      const blockedDeviceIds = fromStringArrayValue(metaFields.blockedDeviceIds);

      const [songDocs, repDocs] = await Promise.all([
        querySharedSubcollection(cleanGroupId, 'songs'),
        querySharedSubcollection(cleanGroupId, 'repertoires'),
      ]);

      if (songDocs === null) {
        return null;
      }

      const parsedSongs: Song[] = [];
      for (let i = 0; i < songDocs.length; i++) {
        const fields = songDocs[i].fields;
        if (!fields) continue;
        const id = fields.id?.stringValue?.trim() || '';
        if (!id || !activeSongIdSet.has(id)) continue;
        parsedSongs.push({
          id,
          orden: fromNumberValue(fields.orden, i + 1),
          titulo: fields.titulo?.stringValue || `TEMA ${id}`,
          tonoOriginal: fields.tonoOriginal?.stringValue || 'C',
          modalidad: fields.modalidad?.stringValue || 'MAYOR',
          genero: fields.genero?.stringValue || 'GENERAL',
          ritmo: fields.ritmo?.stringValue || 'GENERAL',
          letraConAcordes: fields.letraConAcordes?.stringValue || '',
          tonosCantantes: fromStringMapValue(fields.tonosCantantes),
        });
      }

      const songs = sortSongsCorrelative(parsedSongs);

      const repertorios: RepertoriosMap = {};
      if (Array.isArray(repDocs)) {
        for (const doc of repDocs) {
          const fields = doc.fields;
          if (!fields) continue;
          const id = fields.id?.stringValue?.trim().toLowerCase() || '';
          if (!id || (activeRepIdSet.size > 0 && !activeRepIdSet.has(id))) continue;
          const repItem: RepertoireItem = {
            id,
            nombre: (fields.nombre?.stringValue || id.toUpperCase()).toUpperCase(),
            cantante: (fields.cantante?.stringValue || '').toUpperCase().trim(),
            canciones: fromStringArrayValue(fields.canciones),
            cantantesCanciones: fromStringMapValue(fields.cantantesCanciones),
            colores: fromStringMapValue(fields.colores),
          };
          repertorios[id] = repItem;
        }
      }

      const blockedDevices: GroupDeviceEntry[] = blockedDeviceIds.map((deviceId) => ({
        deviceId: deviceId.toUpperCase(),
        name: 'Bloqueado',
        joinedAt: '',
        lastSeenAt: '',
      }));

      const activeResult: SharedGroupMirrorResult = {
        status: 'ACTIVE',
        title,
        snapshot: {
          songs,
          repertorios,
          ritmosOrder: ritmosOrder.length > 0 ? ritmosOrder : [...DEFAULT_RITMOS_ORDER],
          groupAccess: {
            restrictedToMembers: false,
            members: [],
            blockedEmails: [],
            joinedDevices: [],
            blockedDevices,
          },
        },
      };

      mirrorMemoryCache.set(cleanGroupId, { fetchedAt: Date.now(), data: activeResult });
      return activeResult;
    } catch {
      return null;
    }
  })();

  inFlightMirrorReads.set(cleanGroupId, fetchTask);
  try {
    return await fetchTask;
  } finally {
    if (inFlightMirrorReads.get(cleanGroupId) === fetchTask) {
      inFlightMirrorReads.delete(cleanGroupId);
    }
  }
}
