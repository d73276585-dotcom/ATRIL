import type {
  ActivationRecord,
  BoundGoogleAccount,
  CachedWorkspaceRecord,
  SavedJoinedGroup,
} from '../types/repertoire';
import type { DriveSheetSummary } from '../services/googleWorkspace';
import { generateDeviceRequestCode } from './activation';

const DEVICE_ID_KEY = 'acordecloud_device_id_v1';
const REQUEST_CODE_KEY = 'acordecloud_request_code_v1';
const ACTIVATION_RECORD_KEY = 'acordecloud_activation_v1';
const JOINED_GROUPS_KEY = 'atril_joined_groups_v1';
const BOUND_ACCOUNT_KEY = 'atril_bound_account_v1';
const PERSONAL_CACHE_KEY = 'atril_personal_cache_v1';
const OWNED_GROUPS_CACHE_KEY = 'atril_owned_groups_cache_v1';
const GROUP_CACHE_PREFIX = 'atril_group_cache_v1_';

const DB_NAME = 'acordecloud_device_db';
const STORE_NAME = 'device_meta';

function openDeviceDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function readIdb(key: string): Promise<string | null> {
  const db = await openDeviceDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(key);
      req.onsuccess = () => resolve(typeof req.result === 'string' ? req.result : null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function writeIdb(key: string, value: string): Promise<void> {
  const db = await openDeviceDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

function createDeviceId(): string {
  const randomPart =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase()
      : Math.random().toString(36).slice(2, 14).toUpperCase();
  return `DEV-${randomPart}`;
}

export async function getOrCreateDeviceIdentity(): Promise<{
  deviceId: string;
  requestCode: string;
}> {
  let deviceId = localStorage.getItem(DEVICE_ID_KEY);
  if (!deviceId) {
    deviceId = await readIdb(DEVICE_ID_KEY);
  }
  if (!deviceId) {
    deviceId = createDeviceId();
  }
  localStorage.setItem(DEVICE_ID_KEY, deviceId);
  await writeIdb(DEVICE_ID_KEY, deviceId);

  let requestCode = localStorage.getItem(REQUEST_CODE_KEY);
  if (!requestCode) {
    requestCode = await readIdb(REQUEST_CODE_KEY);
  }
  if (!requestCode) {
    requestCode = generateDeviceRequestCode(deviceId);
  }
  localStorage.setItem(REQUEST_CODE_KEY, requestCode);
  await writeIdb(REQUEST_CODE_KEY, requestCode);

  return { deviceId, requestCode };
}

export function loadSavedActivation(): ActivationRecord | null {
  try {
    const raw = localStorage.getItem(ACTIVATION_RECORD_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ActivationRecord;
    if (parsed && parsed.activated && parsed.deviceId && parsed.requestCode) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

export function saveActivationRecord(record: ActivationRecord): void {
  localStorage.setItem(ACTIVATION_RECORD_KEY, JSON.stringify(record));
}

export function clearActivationRecord(): void {
  localStorage.removeItem(ACTIVATION_RECORD_KEY);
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
    await writeIdb(BOUND_ACCOUNT_KEY, JSON.stringify(local));
    return local;
  }
  try {
    const rawIdb = await readIdb(BOUND_ACCOUNT_KEY);
    if (!rawIdb) return null;
    const parsed = JSON.parse(rawIdb) as BoundGoogleAccount;
    if (parsed && typeof parsed.email === 'string' && parsed.email.trim()) {
      localStorage.setItem(BOUND_ACCOUNT_KEY, rawIdb);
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
  await writeIdb(BOUND_ACCOUNT_KEY, serialized);
}

export function loadPersonalCache(): CachedWorkspaceRecord | null {
  try {
    const raw = localStorage.getItem(PERSONAL_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedWorkspaceRecord;
    if (parsed && parsed.snapshot && Array.isArray(parsed.snapshot.songs)) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

export function savePersonalCache(record: CachedWorkspaceRecord): void {
  try {
    localStorage.setItem(PERSONAL_CACHE_KEY, JSON.stringify(record));
  } catch {
    // ignore storage quota errors
  }
}

export function loadOwnedGroupsCache(): DriveSheetSummary[] {
  try {
    const raw = localStorage.getItem(OWNED_GROUPS_CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (g): g is DriveSheetSummary =>
        Boolean(g && typeof g.id === 'string' && typeof g.name === 'string')
    );
  } catch {
    return [];
  }
}

export function saveOwnedGroupsCache(groups: DriveSheetSummary[]): void {
  try {
    localStorage.setItem(OWNED_GROUPS_CACHE_KEY, JSON.stringify(groups));
  } catch {
    // ignore storage quota errors
  }
}

export function loadGroupCache(spreadsheetId: string): CachedWorkspaceRecord | null {
  if (!spreadsheetId) return null;
  try {
    const raw = localStorage.getItem(`${GROUP_CACHE_PREFIX}${spreadsheetId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedWorkspaceRecord;
    if (parsed && parsed.snapshot && Array.isArray(parsed.snapshot.songs)) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

export function saveGroupCache(spreadsheetId: string, record: CachedWorkspaceRecord): void {
  if (!spreadsheetId) return;
  try {
    localStorage.setItem(`${GROUP_CACHE_PREFIX}${spreadsheetId}`, JSON.stringify(record));
  } catch {
    // ignore storage quota errors
  }
}

export function loadJoinedGroups(): SavedJoinedGroup[] {
  try {
    const raw = localStorage.getItem(JOINED_GROUPS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (g): g is SavedJoinedGroup =>
        Boolean(g && typeof g.spreadsheetId === 'string' && typeof g.name === 'string')
    );
  } catch {
    return [];
  }
}

export function saveJoinedGroup(group: SavedJoinedGroup): SavedJoinedGroup[] {
  const current = loadJoinedGroups().filter(
    (g) => g.spreadsheetId !== group.spreadsheetId
  );
  const next = [group, ...current].slice(0, 20);
  try {
    localStorage.setItem(JOINED_GROUPS_KEY, JSON.stringify(next));
  } catch {
    // ignore storage errors
  }
  return next;
}

export function removeJoinedGroup(spreadsheetId: string): SavedJoinedGroup[] {
  const next = loadJoinedGroups().filter((g) => g.spreadsheetId !== spreadsheetId);
  try {
    localStorage.setItem(JOINED_GROUPS_KEY, JSON.stringify(next));
  } catch {
    // ignore storage errors
  }
  return next;
}

const MEMBER_NAME_KEY = 'atril_member_name_v1';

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
