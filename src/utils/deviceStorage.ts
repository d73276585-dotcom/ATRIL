import type {
  ActivationRecord,
  BoundGoogleAccount,
  CachedWorkspaceRecord,
  SavedJoinedGroup,
} from '../types/repertoire';
import type { DriveSheetSummary } from '../services/googleWorkspace';
import { dedupeGroupSummaries, normalizeActivationCode } from './activation';

const DEVICE_ID_KEY = 'acordecloud_device_id_v1';
const REQUEST_CODE_KEY = 'acordecloud_request_code_v1';
const ACTIVATION_RECORD_KEY = 'acordecloud_activation_v1';
const JOINED_GROUPS_KEY = 'atril_joined_groups_v1';
const JOINED_GROUP_FLAGS_KEY = 'atril_joined_group_flags_v1';
const BOUND_ACCOUNT_KEY = 'atril_bound_account_v1';
const PERSONAL_CACHE_KEY = 'atril_personal_cache_v1';
const OWNED_GROUPS_CACHE_KEY = 'atril_owned_groups_cache_v1';
const GROUP_CACHE_PREFIX = 'atril_group_cache_v1_';
const PENDING_TRASH_GROUPS_KEY = 'atril_pending_trash_groups_v1';
const MEMBER_NAME_KEY = 'atril_member_name_v1';
const DRIVE_TOKEN_KEY = 'atril_drive_session_token_v1';
const DRIVE_LINKED_KEY = 'atril_drive_linked';
const DRIVE_USER_EMAIL_KEY = 'atril_drive_user_email';
const SESSION_PULSE_KEY = 'atril_session_pulse_v1';
const PENDING_GROUP_JOINS_KEY = 'atril_pending_group_joins_v1';
const DEFAULT_DRIVE_TOKEN_TTL_MS = 50 * 60 * 1000;
export const DRIVE_TOKEN_RENEWAL_MARGIN_MS = 5 * 60 * 1000;

export const WORKSPACE_STORAGE_KEYS = {
  ACTIVATION_RECORD_KEY,
  BOUND_ACCOUNT_KEY,
  PERSONAL_CACHE_KEY,
  OWNED_GROUPS_CACHE_KEY,
  JOINED_GROUPS_KEY,
  JOINED_GROUP_FLAGS_KEY,
  GROUP_CACHE_PREFIX,
  PENDING_TRASH_GROUPS_KEY,
  PENDING_GROUP_JOINS_KEY,
  SESSION_PULSE_KEY,
  DRIVE_TOKEN_KEY,
  DRIVE_LINKED_KEY,
  DRIVE_USER_EMAIL_KEY,
} as const;

const DB_NAME = 'acordecloud_device_db';
const DB_VERSION = 2;
const META_STORE_NAME = 'device_meta';
const WORKSPACE_STORE_NAME = 'workspace_cache';

const memoryWorkspaceCache = new Map<string, string>();
const pendingIdbTimers = new Map<string, ReturnType<typeof setTimeout>>();

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDeviceDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    let settled = false;
    const finish = (db: IDBDatabase | null) => {
      if (settled) return;
      settled = true;
      resolve(db);
    };
    const timer = setTimeout(() => finish(null), 1500);
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(META_STORE_NAME)) {
          db.createObjectStore(META_STORE_NAME);
        }
        if (!db.objectStoreNames.contains(WORKSPACE_STORE_NAME)) {
          db.createObjectStore(WORKSPACE_STORE_NAME);
        }
      };
      req.onsuccess = () => {
        clearTimeout(timer);
        finish(req.result);
      };
      req.onerror = () => {
        clearTimeout(timer);
        finish(null);
      };
      req.onblocked = () => {
        clearTimeout(timer);
        finish(null);
      };
    } catch {
      clearTimeout(timer);
      finish(null);
    }
  });
  return dbPromise;
}

async function readIdbStore(storeName: string, key: string): Promise<string | null> {
  const db = await openDeviceDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readonly');
      const req = tx.objectStore(storeName).get(key);
      req.onsuccess = () => resolve(typeof req.result === 'string' ? req.result : null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function writeIdbStore(storeName: string, key: string, value: string): Promise<void> {
  const db = await openDeviceDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function deleteIdbStore(storeName: string, key: string): Promise<void> {
  const db = await openDeviceDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function readAllWorkspaceCacheFromIdb(): Promise<void> {
  const db = await openDeviceDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(WORKSPACE_STORE_NAME, 'readonly');
      const store = tx.objectStore(WORKSPACE_STORE_NAME);
      const req = store.openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (cursor) {
          if (typeof cursor.key === 'string' && typeof cursor.value === 'string') {
            memoryWorkspaceCache.set(cursor.key, cursor.value);
          }
          cursor.continue();
        } else {
          resolve();
        }
      };
      req.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

/**
 * Hydrates in-memory workspace cache asynchronously from IndexedDB without blocking the UI thread,
 * migrating any legacy localStorage snapshots into IndexedDB cleanly.
 */
export async function hydrateStorageFromIdb(): Promise<void> {
  await readAllWorkspaceCacheFromIdb();

  if (typeof localStorage === 'undefined') return;
  const legacyKeys: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (
      k &&
      (k === PERSONAL_CACHE_KEY ||
        k === OWNED_GROUPS_CACHE_KEY ||
        k === JOINED_GROUPS_KEY ||
        k === JOINED_GROUP_FLAGS_KEY ||
        k === PENDING_TRASH_GROUPS_KEY ||
        k.startsWith(GROUP_CACHE_PREFIX))
    ) {
      legacyKeys.push(k);
    }
  }

  for (const key of legacyKeys) {
    if (!memoryWorkspaceCache.has(key)) {
      const raw = localStorage.getItem(key);
      if (raw) {
        memoryWorkspaceCache.set(key, raw);
        await writeIdbStore(WORKSPACE_STORE_NAME, key, raw);
      }
    }
  }
}

function readCachedJson<T>(key: string): T | null {
  let raw = memoryWorkspaceCache.get(key) ?? null;
  if (!raw && typeof localStorage !== 'undefined') {
    try {
      raw = localStorage.getItem(key);
      if (raw) {
        memoryWorkspaceCache.set(key, raw);
      }
    } catch {
      raw = null;
    }
  }
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function scheduleCoalescedIdbWrite(key: string, serialized: string): void {
  memoryWorkspaceCache.set(key, serialized);
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(key, serialized);
    } catch {
      // ignore storage quota errors
    }
  }
  const prevTimer = pendingIdbTimers.get(key);
  if (prevTimer) {
    clearTimeout(prevTimer);
  }
  const timer = setTimeout(() => {
    pendingIdbTimers.delete(key);
    void writeIdbStore(WORKSPACE_STORE_NAME, key, serialized);
  }, 120);
  pendingIdbTimers.set(key, timer);
}

function writeWorkspaceCacheImmediate(key: string, serialized: string): void {
  const prevTimer = pendingIdbTimers.get(key);
  if (prevTimer) {
    clearTimeout(prevTimer);
    pendingIdbTimers.delete(key);
  }
  memoryWorkspaceCache.set(key, serialized);
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(key, serialized);
    } catch {
      // ignore storage quota errors
    }
  }
  void writeIdbStore(WORKSPACE_STORE_NAME, key, serialized);
}

function isWorkspaceCacheKey(key: string): boolean {
  return (
    key === PERSONAL_CACHE_KEY ||
    key === OWNED_GROUPS_CACHE_KEY ||
    key === JOINED_GROUPS_KEY ||
    key === JOINED_GROUP_FLAGS_KEY ||
    key === PENDING_TRASH_GROUPS_KEY ||
    key === PENDING_GROUP_JOINS_KEY ||
    key.startsWith(GROUP_CACHE_PREFIX)
  );
}

export function syncWorkspaceCacheFromStorageKey(
  key: string | null,
  newValue?: string | null
): boolean {
  if (key === null) {
    for (const timer of pendingIdbTimers.values()) {
      clearTimeout(timer);
    }
    pendingIdbTimers.clear();
    memoryWorkspaceCache.clear();
    return true;
  }
  if (!isWorkspaceCacheKey(key)) {
    return false;
  }

  const prevTimer = pendingIdbTimers.get(key);
  if (prevTimer) {
    clearTimeout(prevTimer);
    pendingIdbTimers.delete(key);
  }

  let resolvedValue = newValue;
  if (resolvedValue === undefined && typeof localStorage !== 'undefined') {
    try {
      resolvedValue = localStorage.getItem(key);
    } catch {
      resolvedValue = null;
    }
  }

  if (typeof resolvedValue === 'string' && resolvedValue.length > 0) {
    memoryWorkspaceCache.set(key, resolvedValue);
  } else {
    memoryWorkspaceCache.delete(key);
  }
  return true;
}

export function refreshWorkspaceCacheFromLocalStorage(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const keysToCheck = new Set<string>([
      PERSONAL_CACHE_KEY,
      OWNED_GROUPS_CACHE_KEY,
      JOINED_GROUPS_KEY,
      JOINED_GROUP_FLAGS_KEY,
      PENDING_TRASH_GROUPS_KEY,
    ]);
    for (const existingKey of memoryWorkspaceCache.keys()) {
      if (isWorkspaceCacheKey(existingKey)) {
        keysToCheck.add(existingKey);
      }
    }
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && isWorkspaceCacheKey(k)) {
        keysToCheck.add(k);
      }
    }
    for (const key of keysToCheck) {
      const val = localStorage.getItem(key);
      if (typeof val === 'string' && val.length > 0) {
        memoryWorkspaceCache.set(key, val);
      } else {
        memoryWorkspaceCache.delete(key);
      }
    }
  } catch {
    // ignore storage access errors
  }
}

function createDeviceId(): string {
  const randomPart =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase()
      : Math.random().toString(36).slice(2, 14).toUpperCase();
  return `DEV-${randomPart}`;
}

/**
 * Retrieves or generates the persistent deviceId stored in BOTH localStorage and IndexedDB.
 */
export async function getOrCreateDeviceIdentity(): Promise<{
  deviceId: string;
}> {
  let deviceId: string | null = null;
  try {
    deviceId = localStorage.getItem(DEVICE_ID_KEY);
  } catch {
    deviceId = null;
  }
  if (!deviceId) {
    deviceId = await readIdbStore(META_STORE_NAME, DEVICE_ID_KEY);
  }
  if (!deviceId) {
    deviceId = createDeviceId();
  }
  try {
    localStorage.setItem(DEVICE_ID_KEY, deviceId);
  } catch {
    // ignore storage quota errors
  }
  await writeIdbStore(META_STORE_NAME, DEVICE_ID_KEY, deviceId);
  return { deviceId };
}

export function saveLastRequestCode(requestCode: string): void {
  try {
    localStorage.setItem(REQUEST_CODE_KEY, requestCode);
  } catch {
    // ignore
  }
  void writeIdbStore(META_STORE_NAME, REQUEST_CODE_KEY, requestCode);
}

function normalizeActivationRecord(record: ActivationRecord): ActivationRecord {
  const normalizedCodigo = normalizeActivationCode(
    record.codigo || record.requestCode || ''
  );
  return {
    ...record,
    requestCode: normalizedCodigo,
    codigo: normalizedCodigo,
  };
}

export function loadSavedActivation(): ActivationRecord | null {
  try {
    const raw = localStorage.getItem(ACTIVATION_RECORD_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ActivationRecord;
    const rawCode = parsed?.codigo || parsed?.requestCode;
    if (parsed && parsed.activated && parsed.deviceId && rawCode) {
      return normalizeActivationRecord(parsed);
    }
    return null;
  } catch {
    return null;
  }
}

export async function loadSavedActivationAsync(): Promise<ActivationRecord | null> {
  const local = loadSavedActivation();
  if (local) {
    await writeIdbStore(META_STORE_NAME, ACTIVATION_RECORD_KEY, JSON.stringify(local));
    return local;
  }
  try {
    const rawIdb = await readIdbStore(META_STORE_NAME, ACTIVATION_RECORD_KEY);
    if (!rawIdb) return null;
    const parsed = JSON.parse(rawIdb) as ActivationRecord;
    const rawCode = parsed?.codigo || parsed?.requestCode;
    if (parsed && parsed.activated && parsed.deviceId && rawCode) {
      const normalized = normalizeActivationRecord(parsed);
      const serialized = JSON.stringify(normalized);
      try {
        localStorage.setItem(ACTIVATION_RECORD_KEY, serialized);
      } catch {
        // ignore
      }
      return normalized;
    }
    return null;
  } catch {
    return null;
  }
}

export function saveActivationRecord(record: ActivationRecord): void {
  const serialized = JSON.stringify(normalizeActivationRecord(record));
  try {
    localStorage.setItem(ACTIVATION_RECORD_KEY, serialized);
  } catch {
    // ignore
  }
  void writeIdbStore(META_STORE_NAME, ACTIVATION_RECORD_KEY, serialized);
}

export function clearActivationRecord(): void {
  try {
    localStorage.removeItem(ACTIVATION_RECORD_KEY);
  } catch {
    // ignore
  }
  void deleteIdbStore(META_STORE_NAME, ACTIVATION_RECORD_KEY);
}

export function getBoundGoogleAccount(): BoundGoogleAccount | null {
  try {
    const raw = localStorage.getItem(BOUND_ACCOUNT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as BoundGoogleAccount;
    if (parsed && typeof parsed.email === 'string' && parsed.email.trim()) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

export async function loadBoundGoogleAccount(): Promise<BoundGoogleAccount | null> {
  const local = getBoundGoogleAccount();
  if (local) {
    await writeIdbStore(META_STORE_NAME, BOUND_ACCOUNT_KEY, JSON.stringify(local));
    return local;
  }
  try {
    const rawIdb = await readIdbStore(META_STORE_NAME, BOUND_ACCOUNT_KEY);
    if (!rawIdb) return null;
    const parsed = JSON.parse(rawIdb) as BoundGoogleAccount;
    if (parsed && typeof parsed.email === 'string' && parsed.email.trim()) {
      try {
        localStorage.setItem(BOUND_ACCOUNT_KEY, rawIdb);
      } catch {
        // ignore
      }
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

export async function saveBoundGoogleAccount(account: BoundGoogleAccount): Promise<void> {
  const normalized: BoundGoogleAccount = {
    email: account.email.trim().toLowerCase(),
    displayName: account.displayName.trim() || account.email.trim(),
    boundAt: account.boundAt || new Date().toISOString(),
  };
  const serialized = JSON.stringify(normalized);
  try {
    localStorage.setItem(BOUND_ACCOUNT_KEY, serialized);
  } catch {
    // ignore storage quota errors
  }
  await writeIdbStore(META_STORE_NAME, BOUND_ACCOUNT_KEY, serialized);
}

export async function clearBoundGoogleAccount(): Promise<void> {
  try {
    localStorage.removeItem(BOUND_ACCOUNT_KEY);
  } catch {
    // ignore
  }
  await deleteIdbStore(META_STORE_NAME, BOUND_ACCOUNT_KEY);
}

export function loadPersonalCache(): CachedWorkspaceRecord | null {
  const parsed = readCachedJson<CachedWorkspaceRecord>(PERSONAL_CACHE_KEY);
  if (parsed && parsed.snapshot && Array.isArray(parsed.snapshot.songs)) {
    return parsed;
  }
  return null;
}

export function savePersonalCache(record: CachedWorkspaceRecord): void {
  const serialized = JSON.stringify(record);
  scheduleCoalescedIdbWrite(PERSONAL_CACHE_KEY, serialized);
}

export function loadOwnedGroupsCache(): DriveSheetSummary[] {
  const parsed = readCachedJson<unknown>(OWNED_GROUPS_CACHE_KEY);
  if (!Array.isArray(parsed)) return [];
  const valid = parsed.filter(
    (g): g is DriveSheetSummary =>
      Boolean(g && typeof g.id === 'string' && typeof g.name === 'string')
  );
  return dedupeGroupSummaries(valid);
}

export function saveOwnedGroupsCache(groups: DriveSheetSummary[]): void {
  const deduped = dedupeGroupSummaries(groups);
  writeWorkspaceCacheImmediate(OWNED_GROUPS_CACHE_KEY, JSON.stringify(deduped));
}

export function loadGroupCache(spreadsheetId: string): CachedWorkspaceRecord | null {
  if (!spreadsheetId) return null;
  const parsed = readCachedJson<CachedWorkspaceRecord>(`${GROUP_CACHE_PREFIX}${spreadsheetId}`);
  if (parsed && parsed.snapshot && Array.isArray(parsed.snapshot.songs)) {
    return parsed;
  }
  return null;
}

export function saveGroupCache(spreadsheetId: string, record: CachedWorkspaceRecord): void {
  if (!spreadsheetId) return;
  scheduleCoalescedIdbWrite(`${GROUP_CACHE_PREFIX}${spreadsheetId}`, JSON.stringify(record));
}

export function removeGroupCache(spreadsheetId: string): void {
  if (!spreadsheetId) return;
  const key = `${GROUP_CACHE_PREFIX}${spreadsheetId}`;
  memoryWorkspaceCache.delete(key);
  const prevTimer = pendingIdbTimers.get(key);
  if (prevTimer) {
    clearTimeout(prevTimer);
    pendingIdbTimers.delete(key);
  }
  try {
    localStorage.removeItem(key);
  } catch {
    // ignore
  }
  void deleteIdbStore(WORKSPACE_STORE_NAME, key);
}

function readJoinedGroupFlagsMap(): Record<string, boolean> {
  const parsed = readCachedJson<Record<string, unknown>>(JOINED_GROUP_FLAGS_KEY);
  if (!parsed || typeof parsed !== 'object') return {};
  const result: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(parsed)) {
    const cleanId = k.trim();
    if (cleanId && v === true) {
      result[cleanId] = true;
    }
  }
  return result;
}

export function isGroupJoinedOnDevice(spreadsheetId: string): boolean {
  const cleanId = (spreadsheetId || '').trim();
  if (!cleanId) return false;
  const flags = readJoinedGroupFlagsMap();
  if (flags[cleanId] === true) return true;
  return loadJoinedGroups().some(
    (g) => g.spreadsheetId === cleanId && g.joined !== false
  );
}

export function markGroupJoinedOnDevice(spreadsheetId: string): void {
  const cleanId = (spreadsheetId || '').trim();
  if (!cleanId) return;
  const flags = readJoinedGroupFlagsMap();
  if (flags[cleanId] === true) return;
  flags[cleanId] = true;
  writeWorkspaceCacheImmediate(JOINED_GROUP_FLAGS_KEY, JSON.stringify(flags));
}

export function clearGroupJoinedOnDevice(spreadsheetId: string): void {
  const cleanId = (spreadsheetId || '').trim();
  if (!cleanId) return;
  const flags = readJoinedGroupFlagsMap();
  if (!(cleanId in flags)) return;
  delete flags[cleanId];
  writeWorkspaceCacheImmediate(JOINED_GROUP_FLAGS_KEY, JSON.stringify(flags));
}

export function loadJoinedGroups(): SavedJoinedGroup[] {
  const parsed = readCachedJson<unknown>(JOINED_GROUPS_KEY);
  if (!Array.isArray(parsed)) return [];
  return parsed.filter(
    (g): g is SavedJoinedGroup =>
      Boolean(g && typeof g.spreadsheetId === 'string' && typeof g.name === 'string')
  );
}

export function saveJoinedGroup(group: SavedJoinedGroup): SavedJoinedGroup[] {
  const all = loadJoinedGroups();
  const existing = all.find((g) => g.spreadsheetId === group.spreadsheetId);
  const current = all.filter((g) => g.spreadsheetId !== group.spreadsheetId);
  const normalizedGroup: SavedJoinedGroup = {
    ...group,
    joined: group.joined ?? true,
    joinedAt:
      group.joinedAt ||
      existing?.joinedAt ||
      group.lastOpenedAt ||
      new Date().toISOString(),
  };
  markGroupJoinedOnDevice(group.spreadsheetId);
  const next = [normalizedGroup, ...current].slice(0, 20);
  writeWorkspaceCacheImmediate(JOINED_GROUPS_KEY, JSON.stringify(next));
  return next;
}

export function removeJoinedGroup(spreadsheetId: string): SavedJoinedGroup[] {
  clearGroupJoinedOnDevice(spreadsheetId);
  const next = loadJoinedGroups().filter((g) => g.spreadsheetId !== spreadsheetId);
  writeWorkspaceCacheImmediate(JOINED_GROUPS_KEY, JSON.stringify(next));
  return next;
}

export function loadMemberDisplayName(): string {
  try {
    return localStorage.getItem(MEMBER_NAME_KEY) || '';
  } catch {
    return '';
  }
}

export function saveMemberDisplayName(name: string): void {
  try {
    const clean = name.trim();
    if (clean) {
      localStorage.setItem(MEMBER_NAME_KEY, clean);
    }
  } catch {
    // ignore
  }
}

const PENDING_TRASH_META_KEY = 'atril_pending_trash_meta_v1';

export interface PendingTrashGroupMeta {
  attendanceFolderId?: string;
  groupName?: string;
}

export function loadPendingTrashGroupIds(): string[] {
  const parsed = readCachedJson<unknown>(PENDING_TRASH_GROUPS_KEY);
  if (!Array.isArray(parsed)) return [];
  return parsed.map((id) => String(id).trim()).filter(Boolean);
}

export function loadPendingTrashGroupMeta(spreadsheetId: string): PendingTrashGroupMeta | null {
  const cleanId = spreadsheetId.trim();
  if (!cleanId) return null;
  const parsed = readCachedJson<Record<string, PendingTrashGroupMeta>>(PENDING_TRASH_META_KEY);
  if (!parsed || typeof parsed !== 'object') return null;
  const entry = parsed[cleanId];
  return entry && typeof entry === 'object' ? entry : null;
}

export function addPendingTrashGroupId(
  spreadsheetId: string,
  meta?: PendingTrashGroupMeta
): void {
  const cleanId = spreadsheetId.trim();
  if (!cleanId) return;
  const current = loadPendingTrashGroupIds();
  if (!current.includes(cleanId)) {
    writeWorkspaceCacheImmediate(PENDING_TRASH_GROUPS_KEY, JSON.stringify([...current, cleanId]));
  }
  if (meta && (meta.attendanceFolderId?.trim() || meta.groupName?.trim())) {
    const existingMeta =
      readCachedJson<Record<string, PendingTrashGroupMeta>>(PENDING_TRASH_META_KEY) ?? {};
    existingMeta[cleanId] = {
      ...(meta.attendanceFolderId?.trim()
        ? { attendanceFolderId: meta.attendanceFolderId.trim() }
        : {}),
      ...(meta.groupName?.trim() ? { groupName: meta.groupName.trim() } : {}),
    };
    writeWorkspaceCacheImmediate(PENDING_TRASH_META_KEY, JSON.stringify(existingMeta));
  }
}

export function removePendingTrashGroupId(spreadsheetId: string): void {
  const cleanId = spreadsheetId.trim();
  const next = loadPendingTrashGroupIds().filter((id) => id !== cleanId);
  writeWorkspaceCacheImmediate(PENDING_TRASH_GROUPS_KEY, JSON.stringify(next));
  const existingMeta = readCachedJson<Record<string, PendingTrashGroupMeta>>(PENDING_TRASH_META_KEY);
  if (existingMeta && cleanId in existingMeta) {
    delete existingMeta[cleanId];
    writeWorkspaceCacheImmediate(PENDING_TRASH_META_KEY, JSON.stringify(existingMeta));
  }
}

export interface PendingGroupJoinRecord {
  spreadsheetId: string;
  deviceId: string;
  name: string;
  email?: string;
  joinedAt: string;
  lastSeenAt: string;
}

export function loadPendingGroupJoins(): PendingGroupJoinRecord[] {
  const parsed = readCachedJson<unknown>(PENDING_GROUP_JOINS_KEY);
  if (!Array.isArray(parsed)) return [];
  return parsed.filter(
    (item): item is PendingGroupJoinRecord =>
      Boolean(
        item &&
          typeof item.spreadsheetId === 'string' &&
          item.spreadsheetId.trim() &&
          typeof item.deviceId === 'string' &&
          item.deviceId.trim()
      )
  );
}

export function enqueuePendingGroupJoin(record: PendingGroupJoinRecord): void {
  const cleanSheetId = record.spreadsheetId.trim();
  const cleanDevId = record.deviceId.trim().toUpperCase();
  if (!cleanSheetId || !cleanDevId) return;

  const current = loadPendingGroupJoins();
  const existing = current.find(
    (item) =>
      item.spreadsheetId.trim() === cleanSheetId &&
      item.deviceId.trim().toUpperCase() === cleanDevId
  );
  const filtered = current.filter(
    (item) =>
      !(
        item.spreadsheetId.trim() === cleanSheetId &&
        item.deviceId.trim().toUpperCase() === cleanDevId
      )
  );
  const nextRecord: PendingGroupJoinRecord = {
    spreadsheetId: cleanSheetId,
    deviceId: cleanDevId,
    name: record.name.trim() || existing?.name || 'Integrante',
    ...(record.email || existing?.email
      ? { email: (record.email || existing?.email || '').trim().toLowerCase() }
      : {}),
    joinedAt:
      existing?.joinedAt && existing.joinedAt < record.joinedAt
        ? existing.joinedAt
        : record.joinedAt,
    lastSeenAt:
      existing?.lastSeenAt && existing.lastSeenAt > record.lastSeenAt
        ? existing.lastSeenAt
        : record.lastSeenAt,
  };
  scheduleCoalescedIdbWrite(
    PENDING_GROUP_JOINS_KEY,
    JSON.stringify([nextRecord, ...filtered].slice(0, 40))
  );
}

export function removePendingGroupJoin(spreadsheetId: string, deviceId: string): void {
  const cleanSheetId = spreadsheetId.trim();
  const cleanDevId = deviceId.trim().toUpperCase();
  const current = loadPendingGroupJoins();
  const next = current.filter(
    (item) =>
      !(
        item.spreadsheetId.trim() === cleanSheetId &&
        item.deviceId.trim().toUpperCase() === cleanDevId
      )
  );
  if (next.length !== current.length) {
    scheduleCoalescedIdbWrite(PENDING_GROUP_JOINS_KEY, JSON.stringify(next));
  }
}

export function getPendingSyncGroupIds(): string[] {
  const trashSet = new Set(loadPendingTrashGroupIds());
  const pendingIds = new Set<string>();

  for (const g of loadOwnedGroupsCache()) {
    if (!g?.id || trashSet.has(g.id) || g.id.startsWith('demo-group')) continue;
    if (g.id.startsWith('grp_') || loadGroupCache(g.id)?.pendingSync) {
      pendingIds.add(g.id);
    }
  }

  const checkGroupKey = (key: string) => {
    if (!key.startsWith(GROUP_CACHE_PREFIX)) return;
    const id = key.slice(GROUP_CACHE_PREFIX.length);
    if (!id || trashSet.has(id) || id.startsWith('demo-group')) return;
    const cached = loadGroupCache(id);
    if (cached && (cached.pendingSync || id.startsWith('grp_'))) {
      pendingIds.add(id);
    }
  };

  for (const key of memoryWorkspaceCache.keys()) {
    checkGroupKey(key);
  }

  if (typeof localStorage !== 'undefined') {
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key) checkGroupKey(key);
      }
    } catch {
      // ignore storage errors
    }
  }

  return Array.from(pendingIds);
}

export function hasPendingCloudSync(): boolean {
  if (loadPersonalCache()?.pendingSync) return true;
  if (loadPendingTrashGroupIds().length > 0) return true;
  return getPendingSyncGroupIds().length > 0;
}

export interface StoredDriveTokenPayload {
  token: string;
  email: string;
  expiresAt: number;
}

function parseStoredDriveToken(
  raw: string | null,
  expectedEmail?: string | null
): StoredDriveTokenPayload | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<StoredDriveTokenPayload>;
    if (
      !parsed ||
      typeof parsed.token !== 'string' ||
      !parsed.token.trim() ||
      typeof parsed.expiresAt !== 'number' ||
      parsed.expiresAt <= Date.now()
    ) {
      return null;
    }
    const storedEmail = typeof parsed.email === 'string' ? parsed.email.trim().toLowerCase() : '';
    const normExpected = (expectedEmail || '').trim().toLowerCase();
    if (normExpected && storedEmail && storedEmail !== normExpected) {
      return null;
    }
    return {
      token: parsed.token,
      email: storedEmail,
      expiresAt: parsed.expiresAt,
    };
  } catch {
    return null;
  }
}

let memoryDriveTokenSerialized: string | null = null;
let memoryDriveLinked = false;
let memoryDriveUserEmail: string | null = null;

function emitCrossTabSessionPulse(action: 'signed-in' | 'signed-out'): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(
      SESSION_PULSE_KEY,
      JSON.stringify({ action, at: Date.now() })
    );
  } catch {
    // ignore storage quota errors
  }
}

export function setDriveLinkedFlag(linked: boolean, email?: string | null): void {
  memoryDriveLinked = linked;
  const cleanEmail = (email || '').trim().toLowerCase();
  if (linked && cleanEmail) {
    memoryDriveUserEmail = cleanEmail;
  } else if (!linked) {
    memoryDriveUserEmail = null;
  }
  if (typeof localStorage === 'undefined') return;
  try {
    if (linked) {
      localStorage.setItem(DRIVE_LINKED_KEY, 'true');
      if (cleanEmail) {
        localStorage.setItem(DRIVE_USER_EMAIL_KEY, cleanEmail);
      }
    } else {
      localStorage.removeItem(DRIVE_LINKED_KEY);
      localStorage.removeItem(DRIVE_USER_EMAIL_KEY);
    }
  } catch {
    // ignore storage quota errors
  }
}

export function clearDriveLinkFlags(): void {
  setDriveLinkedFlag(false);
}

export function isDriveLinkedFlag(): boolean {
  if (typeof localStorage !== 'undefined') {
    try {
      const raw = localStorage.getItem(DRIVE_LINKED_KEY);
      if (raw === 'true') return true;
      if (raw === 'false') return false;
    } catch {
      // ignore
    }
  }
  return memoryDriveLinked;
}

export function getStoredDriveUserEmail(): string | null {
  if (typeof localStorage !== 'undefined') {
    try {
      const raw = localStorage.getItem(DRIVE_USER_EMAIL_KEY);
      if (raw && raw.trim()) return raw.trim().toLowerCase();
    } catch {
      // ignore
    }
  }
  return memoryDriveUserEmail || getBoundGoogleAccount()?.email || null;
}

export function isDriveTokenExpiringSoon(
  expiresAt: number | null | undefined,
  marginMs = DRIVE_TOKEN_RENEWAL_MARGIN_MS
): boolean {
  if (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt)) return true;
  return expiresAt - Date.now() <= marginMs;
}

export function saveCachedDriveToken(
  token: string,
  email?: string | null,
  ttlMs = DEFAULT_DRIVE_TOKEN_TTL_MS
): void {
  const cleanToken = token.trim();
  if (!cleanToken) return;
  const cleanEmail = (email || '').trim().toLowerCase();
  const payload: StoredDriveTokenPayload = {
    token: cleanToken,
    email: cleanEmail,
    expiresAt: Date.now() + ttlMs,
  };
  const serialized = JSON.stringify(payload);
  memoryDriveTokenSerialized = serialized;
  if (payload.expiresAt > Date.now()) {
    setDriveLinkedFlag(true, cleanEmail || undefined);
  }
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.setItem(DRIVE_TOKEN_KEY, serialized);
    }
  } catch {
    // ignore storage quota errors
  }
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(DRIVE_TOKEN_KEY, serialized);
    }
  } catch {
    // ignore storage quota errors
  }
  void writeIdbStore(META_STORE_NAME, DRIVE_TOKEN_KEY, serialized);
  emitCrossTabSessionPulse('signed-in');
}

export function getCachedDriveTokenInfo(
  expectedEmail?: string | null
): StoredDriveTokenPayload | null {
  try {
    if (typeof sessionStorage !== 'undefined') {
      const parsed = parseStoredDriveToken(
        sessionStorage.getItem(DRIVE_TOKEN_KEY),
        expectedEmail
      );
      if (parsed) return parsed;
    }
  } catch {
    // ignore
  }
  try {
    if (typeof localStorage !== 'undefined') {
      const rawLocal = localStorage.getItem(DRIVE_TOKEN_KEY);
      const parsed = parseStoredDriveToken(rawLocal, expectedEmail);
      if (parsed) {
        memoryDriveTokenSerialized = rawLocal;
        try {
          if (typeof sessionStorage !== 'undefined' && rawLocal) {
            sessionStorage.setItem(DRIVE_TOKEN_KEY, rawLocal);
          }
        } catch {
          // ignore
        }
        return parsed;
      }
    }
  } catch {
    // ignore
  }
  return parseStoredDriveToken(memoryDriveTokenSerialized, expectedEmail);
}

export function loadCachedDriveToken(expectedEmail?: string | null): string | null {
  return getCachedDriveTokenInfo(expectedEmail)?.token ?? null;
}

export async function loadCachedDriveTokenInfoAsync(
  expectedEmail?: string | null,
  options?: { preferIdb?: boolean }
): Promise<StoredDriveTokenPayload | null> {
  if (!options?.preferIdb) {
    const syncInfo = getCachedDriveTokenInfo(expectedEmail);
    if (syncInfo) return syncInfo;
  }
  try {
    const rawIdb = await readIdbStore(META_STORE_NAME, DRIVE_TOKEN_KEY);
    const parsed = parseStoredDriveToken(rawIdb, expectedEmail);
    if (!parsed) {
      if (rawIdb) {
        await deleteIdbStore(META_STORE_NAME, DRIVE_TOKEN_KEY);
      }
      if (options?.preferIdb) {
        clearLocalTabDriveTokenCache();
      }
      return getCachedDriveTokenInfo(expectedEmail);
    }
    const serialized = JSON.stringify(parsed);
    memoryDriveTokenSerialized = serialized;
    try {
      if (typeof sessionStorage !== 'undefined') {
        sessionStorage.setItem(DRIVE_TOKEN_KEY, serialized);
      }
    } catch {
      // ignore
    }
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(DRIVE_TOKEN_KEY, serialized);
      }
    } catch {
      // ignore
    }
    return parsed;
  } catch {
    return options?.preferIdb ? null : getCachedDriveTokenInfo(expectedEmail);
  }
}

export async function loadCachedDriveTokenAsync(
  expectedEmail?: string | null,
  options?: { preferIdb?: boolean }
): Promise<string | null> {
  const info = await loadCachedDriveTokenInfoAsync(expectedEmail, options);
  return info ? info.token : null;
}

export function clearLocalTabDriveTokenCache(): void {
  memoryDriveTokenSerialized = null;
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.removeItem(DRIVE_TOKEN_KEY);
    }
  } catch {
    // ignore
  }
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(DRIVE_TOKEN_KEY);
    }
  } catch {
    // ignore
  }
}

export function clearCachedDriveToken(): void {
  clearLocalTabDriveTokenCache();
  void deleteIdbStore(META_STORE_NAME, DRIVE_TOKEN_KEY);
  emitCrossTabSessionPulse('signed-out');
}

