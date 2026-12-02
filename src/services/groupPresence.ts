import firebaseConfig from '../../firebase-applet-config.json';
import type { GroupDeviceEntry } from '../types/repertoire';

export interface SharedGroupJoinResult {
  ok: boolean;
  allowed: boolean;
  blocked?: boolean;
  reason?: string;
  entry?: GroupDeviceEntry;
  transientFailure?: boolean;
}

export interface SharedGroupJoinListResult {
  joinedDevices: GroupDeviceEntry[];
  blockedDevices: GroupDeviceEntry[];
}

export interface GroupPresenceRecord {
  groupId: string;
  deviceId: string;
  name: string;
  status: 'ACTIVE' | 'BLOCKED';
  joinedAt: string;
  lastSeenAt: string;
  updatedAt: string;
}

interface FirestoreStringValue {
  stringValue?: string;
}

interface FirestoreTimestampValue {
  timestampValue?: string;
}

interface FirestoreDocumentRaw {
  name?: string;
  fields?: {
    groupId?: FirestoreStringValue;
    deviceId?: FirestoreStringValue;
    name?: FirestoreStringValue;
    status?: FirestoreStringValue;
    joinedAt?: FirestoreTimestampValue;
    lastSeenAt?: FirestoreTimestampValue;
    updatedAt?: FirestoreTimestampValue;
  };
}

const VALID_DRIVE_GROUP_ID_PATTERN = /^[a-zA-Z0-9_-]{20,128}$/;
const VALID_DEVICE_ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;
const FIRESTORE_REQUEST_TIMEOUT_MS = 4_500;
const PRESENCE_CACHE_TTL_MS = 3_000;
const RATE_LIMIT_COOLDOWN_MS = 15_000;

const presenceMemoryCache = new Map<
  string,
  { fetchedAt: number; data: SharedGroupJoinListResult }
>();
const inFlightPresenceReads = new Map<
  string,
  Promise<SharedGroupJoinListResult | null>
>();
let presenceCooldownUntilMs = 0;

export function resetGroupPresenceCacheForTests(): void {
  presenceMemoryCache.clear();
  inFlightPresenceReads.clear();
  presenceCooldownUntilMs = 0;
}

export function isValidPresenceGroupId(groupId: string): boolean {
  return VALID_DRIVE_GROUP_ID_PATTERN.test((groupId || '').trim());
}

export function sanitizePresenceDeviceId(deviceId: string): string {
  const cleaned = (deviceId || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '_')
    .slice(0, 64);
  return cleaned;
}

export function clampPresenceName(name?: string): string {
  const cleaned = (name || '').trim().replace(/\s+/g, ' ').slice(0, 80);
  return cleaned || 'Integrante';
}

function getFirestoreDatabaseResourcePath(): string {
  const projectId = firebaseConfig.projectId;
  const databaseId = firebaseConfig.firestoreDatabaseId || '(default)';
  return `projects/${projectId}/databases/${databaseId}`;
}

function getFirestoreRestBaseUrl(): string {
  return `https://firestore.googleapis.com/v1/${getFirestoreDatabaseResourcePath()}`;
}

function buildPresenceDocumentName(groupId: string, deviceId: string): string {
  return `${getFirestoreDatabaseResourcePath()}/documents/group_presence/${groupId}/devices/${deviceId}`;
}

function buildPresenceDocumentUrl(groupId: string, deviceId: string): string {
  return `${getFirestoreRestBaseUrl()}/documents/group_presence/${encodeURIComponent(groupId)}/devices/${encodeURIComponent(deviceId)}?key=${encodeURIComponent(firebaseConfig.apiKey)}`;
}

function buildPresenceCommitUrl(): string {
  return `${getFirestoreRestBaseUrl()}/documents:commit?key=${encodeURIComponent(firebaseConfig.apiKey)}`;
}

function buildPresenceQueryUrl(groupId: string): string {
  return `${getFirestoreRestBaseUrl()}/documents/group_presence/${encodeURIComponent(groupId)}:runQuery?key=${encodeURIComponent(firebaseConfig.apiKey)}`;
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

export function parseFirestoreDeviceDoc(raw: unknown): GroupPresenceRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const doc = raw as FirestoreDocumentRaw;
  const fields = doc.fields;
  if (!fields || typeof fields !== 'object') return null;

  const groupId = typeof fields.groupId?.stringValue === 'string' ? fields.groupId.stringValue.trim() : '';
  const deviceId =
    typeof fields.deviceId?.stringValue === 'string'
      ? fields.deviceId.stringValue.trim().toUpperCase()
      : '';
  if (!groupId || !deviceId || !VALID_DEVICE_ID_PATTERN.test(deviceId)) {
    return null;
  }

  const name = clampPresenceName(fields.name?.stringValue);
  const statusRaw = fields.status?.stringValue;
  const status: 'ACTIVE' | 'BLOCKED' = statusRaw === 'BLOCKED' ? 'BLOCKED' : 'ACTIVE';
  const nowIso = new Date().toISOString();
  const joinedAt =
    typeof fields.joinedAt?.timestampValue === 'string' && fields.joinedAt.timestampValue.trim()
      ? fields.joinedAt.timestampValue.trim()
      : nowIso;
  const lastSeenAt =
    typeof fields.lastSeenAt?.timestampValue === 'string' && fields.lastSeenAt.timestampValue.trim()
      ? fields.lastSeenAt.timestampValue.trim()
      : joinedAt;
  const updatedAt =
    typeof fields.updatedAt?.timestampValue === 'string' && fields.updatedAt.timestampValue.trim()
      ? fields.updatedAt.timestampValue.trim()
      : lastSeenAt;

  return {
    groupId,
    deviceId,
    name,
    status,
    joinedAt,
    lastSeenAt,
    updatedAt,
  };
}

export function partitionGroupPresenceRecords(
  records: GroupPresenceRecord[]
): SharedGroupJoinListResult {
  const byDevice = new Map<string, GroupPresenceRecord>();
  for (const record of records) {
    const existing = byDevice.get(record.deviceId);
    if (!existing) {
      byDevice.set(record.deviceId, record);
      continue;
    }
    const existingTs = Date.parse(existing.lastSeenAt || existing.updatedAt || '');
    const nextTs = Date.parse(record.lastSeenAt || record.updatedAt || '');
    if (
      (Number.isFinite(nextTs) ? nextTs : 0) >= (Number.isFinite(existingTs) ? existingTs : 0)
    ) {
      byDevice.set(record.deviceId, record);
    }
  }

  const joinedDevices: GroupDeviceEntry[] = [];
  const blockedDevices: GroupDeviceEntry[] = [];

  for (const rec of byDevice.values()) {
    const entry: GroupDeviceEntry = {
      deviceId: rec.deviceId,
      name: rec.name,
      joinedAt: rec.joinedAt,
      lastSeenAt: rec.lastSeenAt,
    };
    if (rec.status === 'BLOCKED') {
      blockedDevices.push(entry);
    } else {
      joinedDevices.push(entry);
    }
  }

  const sortByRecent = (a: GroupDeviceEntry, b: GroupDeviceEntry) => {
    const tA = Date.parse(a.lastSeenAt || a.joinedAt || '');
    const tB = Date.parse(b.lastSeenAt || b.joinedAt || '');
    return (Number.isFinite(tB) ? tB : 0) - (Number.isFinite(tA) ? tA : 0);
  };

  joinedDevices.sort(sortByRecent);
  blockedDevices.sort(sortByRecent);

  return { joinedDevices, blockedDevices };
}

function toGroupDeviceEntry(record: GroupPresenceRecord): GroupDeviceEntry {
  return {
    deviceId: record.deviceId,
    name: record.name,
    joinedAt: record.joinedAt,
    lastSeenAt: record.lastSeenAt,
  };
}

async function getPresenceDoc(
  groupId: string,
  deviceId: string
): Promise<{ exists: boolean; record?: GroupPresenceRecord; rateLimited?: boolean; error?: boolean }> {
  try {
    // Querying via :runQuery returns 200 OK even when the device has not joined yet (avoiding 404 console noise).
    const queryRes = await fetchWithTimeout(buildPresenceQueryUrl(groupId), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId: 'devices' }],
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

    if (queryRes.status === 429) {
      presenceCooldownUntilMs = Date.now() + RATE_LIMIT_COOLDOWN_MS;
      return { exists: false, rateLimited: true, error: true };
    }
    if (queryRes.ok) {
      const rows = (await queryRes.json().catch(() => null)) as unknown;
      if (Array.isArray(rows)) {
        for (const row of rows) {
          if (!row || typeof row !== 'object') continue;
          const doc = (row as { document?: unknown }).document;
          const parsed = parseFirestoreDeviceDoc(doc);
          if (parsed && parsed.deviceId === deviceId) {
            return { exists: true, record: parsed };
          }
        }
        if (rows.length < 500) {
          return { exists: false };
        }
      }
    }

    const res = await fetchWithTimeout(buildPresenceDocumentUrl(groupId, deviceId), {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });

    if (res.status === 404) {
      return { exists: false };
    }
    if (res.status === 429) {
      presenceCooldownUntilMs = Date.now() + RATE_LIMIT_COOLDOWN_MS;
      return { exists: false, rateLimited: true, error: true };
    }
    if (!res.ok) {
      return { exists: false, error: true };
    }

    const raw = (await res.json().catch(() => null)) as unknown;
    const parsed = parseFirestoreDeviceDoc(raw);
    if (!parsed) {
      return { exists: false, error: true };
    }
    return { exists: true, record: parsed };
  } catch {
    return { exists: false, error: true };
  }
}

async function commitPresenceCreate(params: {
  groupId: string;
  deviceId: string;
  name: string;
}): Promise<{ ok: boolean; alreadyExists?: boolean; record?: GroupPresenceRecord }> {
  const docName = buildPresenceDocumentName(params.groupId, params.deviceId);
  try {
    const res = await fetchWithTimeout(buildPresenceCommitUrl(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        writes: [
          {
            update: {
              name: docName,
              fields: {
                groupId: { stringValue: params.groupId },
                deviceId: { stringValue: params.deviceId },
                name: { stringValue: params.name },
                status: { stringValue: 'ACTIVE' },
              },
            },
            updateTransforms: [
              { fieldPath: 'joinedAt', setToServerValue: 'REQUEST_TIME' },
              { fieldPath: 'lastSeenAt', setToServerValue: 'REQUEST_TIME' },
              { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
            ],
            currentDocument: { exists: false },
          },
        ],
      }),
    });

    if (res.status === 409 || res.status === 412) {
      return { ok: false, alreadyExists: true };
    }
    if (res.status === 429) {
      presenceCooldownUntilMs = Date.now() + RATE_LIMIT_COOLDOWN_MS;
      return { ok: false };
    }
    if (!res.ok) {
      return { ok: false };
    }

    const payload = (await res.json().catch(() => null)) as {
      commitTime?: string;
    } | null;
    const commitIso = payload?.commitTime || new Date().toISOString();
    return {
      ok: true,
      record: {
        groupId: params.groupId,
        deviceId: params.deviceId,
        name: params.name,
        status: 'ACTIVE',
        joinedAt: commitIso,
        lastSeenAt: commitIso,
        updatedAt: commitIso,
      },
    };
  } catch {
    return { ok: false };
  }
}

async function commitPresenceUpdate(params: {
  groupId: string;
  deviceId: string;
  name?: string;
  status?: 'ACTIVE' | 'BLOCKED';
  existing?: GroupPresenceRecord;
}): Promise<{ ok: boolean; blockedDenied?: boolean; record?: GroupPresenceRecord }> {
  const docName = buildPresenceDocumentName(params.groupId, params.deviceId);
  const fields: Record<string, FirestoreStringValue> = {};
  const fieldPaths: string[] = [];

  if (typeof params.name === 'string') {
    fields.name = { stringValue: params.name };
    fieldPaths.push('name');
  }
  if (params.status) {
    fields.status = { stringValue: params.status };
    fieldPaths.push('status');
  }

  try {
    const res = await fetchWithTimeout(buildPresenceCommitUrl(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        writes: [
          {
            update: {
              name: docName,
              fields,
            },
            ...(fieldPaths.length > 0 ? { updateMask: { fieldPaths } } : {}),
            updateTransforms: [
              { fieldPath: 'lastSeenAt', setToServerValue: 'REQUEST_TIME' },
              { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
            ],
            currentDocument: { exists: true },
          },
        ],
      }),
    });

    if (res.status === 403) {
      return { ok: false, blockedDenied: true };
    }
    if (res.status === 429) {
      presenceCooldownUntilMs = Date.now() + RATE_LIMIT_COOLDOWN_MS;
      return { ok: false };
    }
    if (!res.ok) {
      return { ok: false };
    }

    const payload = (await res.json().catch(() => null)) as {
      commitTime?: string;
    } | null;
    const commitIso = payload?.commitTime || new Date().toISOString();
    return {
      ok: true,
      record: {
        groupId: params.groupId,
        deviceId: params.deviceId,
        name: params.name ?? params.existing?.name ?? 'Integrante',
        status: params.status ?? params.existing?.status ?? 'ACTIVE',
        joinedAt: params.existing?.joinedAt || commitIso,
        lastSeenAt: commitIso,
        updatedAt: commitIso,
      },
    };
  } catch {
    return { ok: false };
  }
}

/**
 * Registra el ingreso de un integrante en Cloud Firestore (sin Apps Script ni Auth popups)
 * indexado por /group_presence/{groupId}/devices/{deviceId} para evitar duplicados y
 * actualizar el nombre si el mismo dispositivo vuelve a entrar con otra etiqueta.
 */
export async function registerGroupJoinInSharedStore(params: {
  spreadsheetId: string;
  deviceId: string;
  name?: string;
  joinedAt?: string;
  lastSeenAt?: string;
}): Promise<SharedGroupJoinResult> {
  const cleanGroupId = (params.spreadsheetId || '').trim();
  const cleanDevId = sanitizePresenceDeviceId(params.deviceId);
  const cleanName = clampPresenceName(params.name);

  if (!isValidPresenceGroupId(cleanGroupId) || !cleanDevId) {
    return { ok: false, allowed: true, transientFailure: true };
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { ok: false, allowed: true, transientFailure: true };
  }
  if (Date.now() < presenceCooldownUntilMs) {
    return { ok: false, allowed: true, transientFailure: true };
  }

  const currentDoc = await getPresenceDoc(cleanGroupId, cleanDevId);
  if (currentDoc.error) {
    return { ok: false, allowed: true, transientFailure: true };
  }

  if (currentDoc.exists && currentDoc.record) {
    if (currentDoc.record.status === 'BLOCKED') {
      return {
        ok: true,
        allowed: false,
        blocked: true,
        reason:
          'Este dispositivo está en la lista negra del grupo. El administrador retiró tu autorización.',
      };
    }

    // Preserve previously entered custom label if caller only had generic fallback
    const resolvedName =
      cleanName === 'Integrante' &&
      currentDoc.record.name &&
      currentDoc.record.name !== 'Integrante'
        ? currentDoc.record.name
        : cleanName;

    const updated = await commitPresenceUpdate({
      groupId: cleanGroupId,
      deviceId: cleanDevId,
      name: resolvedName,
      existing: currentDoc.record,
    });

    if (updated.blockedDenied) {
      return {
        ok: true,
        allowed: false,
        blocked: true,
        reason:
          'Este dispositivo está en la lista negra del grupo. El administrador retiró tu autorización.',
      };
    }
    if (updated.ok && updated.record) {
      presenceMemoryCache.delete(cleanGroupId);
      return {
        ok: true,
        allowed: true,
        entry: toGroupDeviceEntry(updated.record),
      };
    }
    return { ok: false, allowed: true, transientFailure: true };
  }

  const created = await commitPresenceCreate({
    groupId: cleanGroupId,
    deviceId: cleanDevId,
    name: cleanName,
  });

  if (created.ok && created.record) {
    presenceMemoryCache.delete(cleanGroupId);
    return {
      ok: true,
      allowed: true,
      entry: toGroupDeviceEntry(created.record),
    };
  }

  // Handle race condition where two concurrent requests tried to create the same deviceId
  if (created.alreadyExists) {
    const racedDoc = await getPresenceDoc(cleanGroupId, cleanDevId);
    if (racedDoc.exists && racedDoc.record) {
      if (racedDoc.record.status === 'BLOCKED') {
        return {
          ok: true,
          allowed: false,
          blocked: true,
          reason:
            'Este dispositivo está en la lista negra del grupo. El administrador retiró tu autorización.',
        };
      }
      const resolvedName =
        cleanName === 'Integrante' &&
        racedDoc.record.name &&
        racedDoc.record.name !== 'Integrante'
          ? racedDoc.record.name
          : cleanName;
      const updated = await commitPresenceUpdate({
        groupId: cleanGroupId,
        deviceId: cleanDevId,
        name: resolvedName,
        existing: racedDoc.record,
      });
      if (updated.ok && updated.record) {
        presenceMemoryCache.delete(cleanGroupId);
        return {
          ok: true,
          allowed: true,
          entry: toGroupDeviceEntry(updated.record),
        };
      }
    }
  }

  return { ok: false, allowed: true, transientFailure: true };
}

/**
 * Consulta la lista de integrantes y dispositivos bloqueados del grupo en Cloud Firestore
 * con deduplicación en vuelo, caché de corta duración y backoff ante HTTP 429.
 */
export async function listGroupJoinsFromSharedStore(
  spreadsheetId: string,
  options?: { forceRefresh?: boolean; minIntervalMs?: number }
): Promise<SharedGroupJoinListResult | null> {
  const cleanGroupId = (spreadsheetId || '').trim();
  if (!isValidPresenceGroupId(cleanGroupId)) return null;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return null;

  if (Date.now() < presenceCooldownUntilMs) {
    return presenceMemoryCache.get(cleanGroupId)?.data ?? null;
  }

  const cached = presenceMemoryCache.get(cleanGroupId);
  const ageMs = cached ? Date.now() - cached.fetchedAt : Infinity;
  if (cached) {
    if (!options?.forceRefresh && ageMs <= PRESENCE_CACHE_TTL_MS) {
      return cached.data;
    }
    if (options?.minIntervalMs && options.minIntervalMs > 0 && ageMs < options.minIntervalMs) {
      return cached.data;
    }
  }

  const inFlight = inFlightPresenceReads.get(cleanGroupId);
  if (inFlight) {
    return inFlight;
  }

  const fetchTask = (async (): Promise<SharedGroupJoinListResult | null> => {
    try {
      const res = await fetchWithTimeout(buildPresenceQueryUrl(cleanGroupId), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          structuredQuery: {
            from: [{ collectionId: 'devices' }],
            where: {
              fieldFilter: {
                field: { fieldPath: 'groupId' },
                op: 'EQUAL',
                value: { stringValue: cleanGroupId },
              },
            },
            limit: 200,
          },
        }),
      });

      if (res.status === 429) {
        presenceCooldownUntilMs = Date.now() + RATE_LIMIT_COOLDOWN_MS;
        return presenceMemoryCache.get(cleanGroupId)?.data ?? null;
      }
      if (!res.ok) {
        return null;
      }

      const rows = (await res.json().catch(() => null)) as unknown;
      if (!Array.isArray(rows)) return null;

      const records: GroupPresenceRecord[] = [];
      for (const row of rows) {
        if (!row || typeof row !== 'object') continue;
        const doc = (row as { document?: unknown }).document;
        const parsed = parseFirestoreDeviceDoc(doc);
        if (parsed) {
          records.push(parsed);
        }
      }

      const partitioned = partitionGroupPresenceRecords(records);
      presenceMemoryCache.set(cleanGroupId, {
        fetchedAt: Date.now(),
        data: partitioned,
      });
      return partitioned;
    } catch {
      return null;
    }
  })();

  inFlightPresenceReads.set(cleanGroupId, fetchTask);
  try {
    return await fetchTask;
  } finally {
    if (inFlightPresenceReads.get(cleanGroupId) === fetchTask) {
      inFlightPresenceReads.delete(cleanGroupId);
    }
  }
}

/**
 * Sincroniza bloqueo o re-autorización de un dispositivo en la persistencia compartida del grupo.
 */
export async function syncGroupDeviceStatusInSharedStore(params: {
  spreadsheetId: string;
  deviceId: string;
  name?: string;
  status: 'BLOCKED' | 'ACTIVE';
}): Promise<boolean> {
  const cleanGroupId = (params.spreadsheetId || '').trim();
  const cleanDevId = sanitizePresenceDeviceId(params.deviceId);
  const cleanName = clampPresenceName(params.name);

  if (!isValidPresenceGroupId(cleanGroupId) || !cleanDevId) return false;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;

  presenceMemoryCache.delete(cleanGroupId);

  const currentDoc = await getPresenceDoc(cleanGroupId, cleanDevId);
  if (currentDoc.error) return false;

  if (!currentDoc.exists) {
    const created = await commitPresenceCreate({
      groupId: cleanGroupId,
      deviceId: cleanDevId,
      name: cleanName,
    });
    if (!created.ok) return false;
    if (params.status === 'ACTIVE') {
      return true;
    }
    const blocked = await commitPresenceUpdate({
      groupId: cleanGroupId,
      deviceId: cleanDevId,
      name: cleanName,
      status: 'BLOCKED',
      existing: created.record,
    });
    return blocked.ok;
  }

  if (currentDoc.record && currentDoc.record.status === params.status) {
    return true;
  }

  const updated = await commitPresenceUpdate({
    groupId: cleanGroupId,
    deviceId: cleanDevId,
    name: params.name ? cleanName : currentDoc.record?.name,
    status: params.status,
    existing: currentDoc.record,
  });
  return updated.ok;
}
