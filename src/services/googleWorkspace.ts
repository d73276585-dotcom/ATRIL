import type {
  AtrilDeletedSongBackup,
  AtrilRepertoireSnapshot,
  GroupAccessConfig,
  GroupDeviceEntry,
  RepertoireItem,
  RepertoriosMap,
  Song,
} from '../types/repertoire';
import {
  cloneDefaultRepertoires,
  DEFAULT_RITMOS_ORDER,
  SEED_SONGS,
} from '../data/seedRepertoire';
import {
  formatGroupDisplayName,
  formatShortPersonName,
  resolveGuestDisplayLabel,
} from '../utils/activation';
import { sortSongsCorrelative } from '../utils/correlativeOrder';

const DRIVE_FILES_API = 'https://www.googleapis.com/drive/v3/files';
const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3/files';

const PERSONAL_FILE_TITLE = 'Mi Repertorio - Atril.json';
const PERSONAL_LEGACY_TITLE = 'Mi Repertorio - Atril';
const DEFAULT_SNAPSHOT_CACHE_TTL_MS = 25_000;
const DRIVE_MIN_SPACING_MS = 120;
const BASE_429_BACKOFF_MS = 4_000;
const MAX_429_BACKOFF_MS = 60_000;
const MAX_DELETED_SONGS_BACKUP = 200;

export function buildDriveFileViewUrl(fileId: string): string {
  return `https://drive.google.com/file/d/${encodeURIComponent(fileId.trim())}/view`;
}

export interface DriveSheetSummary {
  id: string;
  name: string;
  webViewLink?: string;
  attendanceFolderId?: string;
}

export type { AtrilDeletedSongBackup };

export interface AtrilDriveFilePayload {
  format: 'atril-json-v1';
  type: 'personal' | 'group';
  id?: string;
  name: string;
  updatedAt: string;
  deleted?: boolean;
  status?: 'ACTIVE' | 'DELETED' | string;
  deletedAt?: string;
  blockedDevices?: GroupDeviceEntry[];
  songs: Song[];
  repertorios: RepertoriosMap;
  ritmosOrder: string[];
  groupAccess?: GroupAccessConfig;
  deletedSongsBackup?: AtrilDeletedSongBackup[];
}

export class GoogleWorkspaceError extends Error {
  status: number;
  retryAfterMs?: number;
  constructor(message: string, status: number, retryAfterMs?: number) {
    super(message);
    this.name = 'GoogleWorkspaceError';
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

export class GroupDeletedError extends Error {
  readonly isGroupDeleted = true;
  constructor(message = 'El administrador eliminó este grupo.') {
    super(message);
    this.name = 'GroupDeletedError';
  }
}

export function isGroupDeletedError(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof GroupDeletedError) return true;
  if (
    typeof err === 'object' &&
    'isGroupDeleted' in err &&
    Boolean((err as { isGroupDeleted?: boolean }).isGroupDeleted)
  ) {
    return true;
  }
  if (err instanceof GoogleWorkspaceError && (err.status === 404 || err.status === 410)) {
    return true;
  }
  return false;
}

export function compute429BackoffMs(
  consecutiveFailures: number,
  retryAfterHeader?: string | null
): number {
  const parsedSeconds = retryAfterHeader ? Number(retryAfterHeader.trim()) : NaN;
  if (Number.isFinite(parsedSeconds) && parsedSeconds > 0) {
    return Math.min(120_000, Math.max(2_000, Math.round(parsedSeconds * 1000)));
  }
  const exp = Math.max(0, consecutiveFailures - 1);
  return Math.min(MAX_429_BACKOFF_MS, BASE_429_BACKOFF_MS * Math.pow(2, exp));
}

function sleepMs(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

let driveRequestQueue: Promise<void> = Promise.resolve();
let lastDriveRequestAt = 0;
let driveCooldownUntilMs = 0;
let consecutive429Count = 0;

interface CachedSnapshotEntry {
  title: string;
  snapshot: AtrilRepertoireSnapshot;
  deletedSongsBackup?: AtrilDeletedSongBackup[];
  fileType?: 'personal' | 'group';
  fetchedAt: number;
}

let public429CooldownUntilMs = 0;
let publicConsecutive429Count = 0;

const snapshotMemoryCache = new Map<string, CachedSnapshotEntry>();
const inFlightSnapshotReads = new Map<
  string,
  Promise<{ title: string; snapshot: AtrilRepertoireSnapshot }>
>();
const publicGroupMemoryCache = new Map<string, CachedSnapshotEntry>();
const inFlightPublicGroupReads = new Map<
  string,
  Promise<{ title: string; snapshot: AtrilRepertoireSnapshot }>
>();
const configAccessMemoryCache = new Map<
  string,
  { fetchedAt: number; groupAccess?: GroupAccessConfig; ritmosOrder: string[] }
>();
const inFlightConfigAccessReads = new Map<
  string,
  Promise<{ groupAccess?: GroupAccessConfig; ritmosOrder: string[] }>
>();

const verifiedPublicAnyoneGroupIds = new Set<string>();
const haltedPublicGroupErrors = new Map<string, { status: 403 | 404; message: string }>();

export function getSheetsRateLimitState(): {
  isCoolingDown: boolean;
  remainingMs: number;
  consecutive429Count: number;
} {
  const remainingMs = Math.max(
    0,
    driveCooldownUntilMs - Date.now(),
    public429CooldownUntilMs - Date.now()
  );
  return {
    isCoolingDown: remainingMs > 0,
    remainingMs,
    consecutive429Count: Math.max(consecutive429Count, publicConsecutive429Count),
  };
}

export function resetSheetsRateLimitState(): void {
  driveCooldownUntilMs = 0;
  consecutive429Count = 0;
  public429CooldownUntilMs = 0;
  publicConsecutive429Count = 0;
  verifiedPublicAnyoneGroupIds.clear();
  haltedPublicGroupErrors.clear();
}

export function invalidateSpreadsheetCache(fileId?: string): void {
  if (!fileId) {
    snapshotMemoryCache.clear();
    publicGroupMemoryCache.clear();
    configAccessMemoryCache.clear();
    haltedPublicGroupErrors.clear();
    return;
  }
  const cleanId = fileId.trim();
  snapshotMemoryCache.delete(cleanId);
  publicGroupMemoryCache.delete(cleanId);
  configAccessMemoryCache.delete(cleanId);
  haltedPublicGroupErrors.delete(cleanId);
}

function enqueueDriveRequest<T>(task: () => Promise<T>): Promise<T> {
  const run = driveRequestQueue.then(async () => {
    const remainingCooldown = driveCooldownUntilMs - Date.now();
    if (remainingCooldown > 0) {
      const secs = Math.max(1, Math.ceil(remainingCooldown / 1000));
      throw new GoogleWorkspaceError(
        `Límite temporal de consultas de Google Drive (429). Pausando sincronización ${secs}s.`,
        429,
        remainingCooldown
      );
    }
    const elapsed = Date.now() - lastDriveRequestAt;
    if (lastDriveRequestAt > 0 && elapsed < DRIVE_MIN_SPACING_MS) {
      await sleepMs(DRIVE_MIN_SPACING_MS - elapsed);
    }
    lastDriveRequestAt = Date.now();
    return task();
  });
  driveRequestQueue = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

function isUsableBearerToken(token?: string | null): token is string {
  if (typeof token !== 'string') return false;
  const trimmed = token.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  return lower !== 'null' && lower !== 'undefined';
}

async function googleFetch(
  url: string,
  accessToken: string,
  init?: RequestInit
): Promise<Response> {
  if (!isUsableBearerToken(accessToken)) {
    throw new GoogleWorkspaceError(
      'No hay un token válido de Google Drive para realizar esta solicitud.',
      401
    );
  }
  const cleanToken = accessToken.trim();
  const isDriveCall = url.startsWith(DRIVE_FILES_API) || url.startsWith(DRIVE_UPLOAD_API);
  const execute = async (): Promise<Response> => {
    const remainingCooldown = driveCooldownUntilMs - Date.now();
    if (isDriveCall && remainingCooldown > 0) {
      const secs = Math.max(1, Math.ceil(remainingCooldown / 1000));
      throw new GoogleWorkspaceError(
        `Límite temporal de consultas de Google Drive (429). Pausando sincronización ${secs}s.`,
        429,
        remainingCooldown
      );
    }

    const res = await fetch(url, {
      ...init,
      headers: {
        Authorization: `Bearer ${cleanToken}`,
        'Content-Type': 'application/json',
        ...(init?.headers ?? {}),
      },
    });

    if (res.status === 429) {
      consecutive429Count += 1;
      const backoffMs = compute429BackoffMs(
        consecutive429Count,
        res.headers.get('Retry-After')
      );
      driveCooldownUntilMs = Date.now() + backoffMs;
      const secs = Math.max(1, Math.ceil(backoffMs / 1000));
      throw new GoogleWorkspaceError(
        `Google Drive limitó las consultas temporalmente (429). Reintento automático pausado ${secs}s.`,
        429,
        backoffMs
      );
    }

    if (res.ok && isDriveCall) {
      consecutive429Count = 0;
      driveCooldownUntilMs = 0;
    }

    return res;
  };

  if (isDriveCall) {
    return enqueueDriveRequest(execute);
  }
  return execute();
}

function normalizeDriveJsonFileName(title: string): string {
  const trimmed = title.trim() || 'Atril-Repertorio.json';
  return trimmed.toLowerCase().endsWith('.json') ? trimmed : `${trimmed}.json`;
}

function inferWorkspaceType(titleOrName: string, snapshot?: AtrilRepertoireSnapshot): 'personal' | 'group' {
  const lower = titleOrName.trim().toLowerCase();
  if (lower.startsWith('grupo:')) return 'group';
  if (snapshot?.groupAccess) return 'group';
  return 'personal';
}

function normalizeDeviceEntryList(rawList: unknown): GroupDeviceEntry[] {
  if (!Array.isArray(rawList)) return [];
  const map = new Map<string, GroupDeviceEntry>();
  const nowIso = new Date().toISOString();
  for (const raw of rawList) {
    if (!raw || typeof raw !== 'object') continue;
    const rec = raw as Partial<GroupDeviceEntry>;
    const cleanId = typeof rec.deviceId === 'string' ? rec.deviceId.trim().toUpperCase() : '';
    if (!cleanId) continue;
    const rawName = typeof rec.name === 'string' ? rec.name.trim() : '';
    const cleanBrowser =
      typeof rec.browser === 'string' && rec.browser.trim() && !/^DEV-/i.test(rec.browser.trim())
        ? rec.browser.trim()
        : undefined;
    const isDeviceFallbackLabel =
      Boolean(cleanBrowser && rawName === cleanBrowser) ||
      rawName.includes(' · ') ||
      /^Equipo\s+/i.test(rawName);
    const cleanName =
      rawName && !/^DEV-/i.test(rawName)
        ? isDeviceFallbackLabel
          ? rawName
          : formatShortPersonName(rawName) || rawName
        : cleanBrowser || 'Integrante';
    const cleanEmail =
      typeof rec.email === 'string' && rec.email.trim()
        ? rec.email.trim().toLowerCase()
        : undefined;
    const joinedAt =
      typeof rec.joinedAt === 'string' && rec.joinedAt.trim() ? rec.joinedAt.trim() : nowIso;
    const lastSeenAt =
      typeof rec.lastSeenAt === 'string' && rec.lastSeenAt.trim()
        ? rec.lastSeenAt.trim()
        : joinedAt;
    const rawStatus =
      rec.status === 'approved' || rec.status === 'pending' ? rec.status : undefined;
    const prev = map.get(cleanId);
    if (!prev) {
      map.set(cleanId, {
        deviceId: cleanId,
        name: cleanName,
        ...(cleanBrowser ? { browser: cleanBrowser } : {}),
        ...(cleanEmail ? { email: cleanEmail } : {}),
        ...(rawStatus ? { status: rawStatus } : {}),
        joinedAt,
        lastSeenAt,
      });
    } else {
      const earliestJoined = prev.joinedAt <= joinedAt ? prev.joinedAt : joinedAt;
      const latestSeen = prev.lastSeenAt >= lastSeenAt ? prev.lastSeenAt : lastSeenAt;
      const resolvedName =
        latestSeen === lastSeenAt && cleanName !== 'Integrante'
          ? cleanName
          : prev.name !== 'Integrante'
            ? prev.name
            : cleanName;
      const resolvedBrowser =
        latestSeen === lastSeenAt && cleanBrowser ? cleanBrowser : prev.browser || cleanBrowser;
      const resolvedStatus =
        prev.status === 'approved' || rawStatus === 'approved'
          ? 'approved'
          : rawStatus || prev.status;
      map.set(cleanId, {
        deviceId: cleanId,
        name: resolvedName,
        ...(resolvedBrowser ? { browser: resolvedBrowser } : {}),
        ...((cleanEmail || prev.email) ? { email: cleanEmail || prev.email } : {}),
        ...(resolvedStatus ? { status: resolvedStatus } : {}),
        joinedAt: earliestJoined,
        lastSeenAt: latestSeen,
      });
    }
  }
  return Array.from(map.values());
}

function normalizeGroupAccess(
  raw: unknown,
  topLevel?: {
    deleted?: boolean;
    status?: string;
    deletedAt?: string;
    attendanceFolderId?: string;
    accessLogFileId?: string;
    approvedDevices?: GroupDeviceEntry[];
    blockedDevices?: GroupDeviceEntry[];
  }
): GroupAccessConfig | undefined {
  const hasTopDeleted =
    Boolean(topLevel?.deleted) ||
    String(topLevel?.status ?? '').trim().toUpperCase() === 'DELETED';
  const topAttendanceFolderId =
    typeof topLevel?.attendanceFolderId === 'string' && topLevel.attendanceFolderId.trim()
      ? topLevel.attendanceFolderId.trim()
      : undefined;
  const topAccessLogId =
    typeof topLevel?.accessLogFileId === 'string' && topLevel.accessLogFileId.trim()
      ? topLevel.accessLogFileId.trim()
      : undefined;
  const topApproved = normalizeDeviceEntryList(topLevel?.approvedDevices);
  const topBlocked = normalizeDeviceEntryList(topLevel?.blockedDevices);

  if (!raw || typeof raw !== 'object') {
    if (
      !hasTopDeleted &&
      !topAttendanceFolderId &&
      !topAccessLogId &&
      topApproved.length === 0 &&
      topBlocked.length === 0
    ) {
      return undefined;
    }
    return {
      ...(topAttendanceFolderId ? { attendanceFolderId: topAttendanceFolderId } : {}),
      ...(topAccessLogId ? { accessLogFileId: topAccessLogId } : {}),
      restrictedToMembers: false,
      members: [],
      blockedEmails: [],
      ...(topApproved.length > 0 ? { approvedDevices: topApproved } : {}),
      joinedDevices: [],
      blockedDevices: topBlocked,
      ...(hasTopDeleted ? { deleted: true, status: 'DELETED' } : {}),
      ...(topLevel?.deletedAt ? { deletedAt: topLevel.deletedAt } : {}),
    };
  }

  const parsed = raw as Partial<GroupAccessConfig>;
  const isDeleted =
    hasTopDeleted ||
    Boolean(parsed.deleted) ||
    String(parsed.status ?? '').trim().toUpperCase() === 'DELETED';
  const resolvedStatus = isDeleted
    ? 'DELETED'
    : typeof parsed.status === 'string' && parsed.status.trim()
      ? parsed.status.trim().toUpperCase()
      : undefined;
  const resolvedDeletedAt =
    (typeof parsed.deletedAt === 'string' && parsed.deletedAt.trim()
      ? parsed.deletedAt.trim()
      : undefined) ?? topLevel?.deletedAt;

  const resolvedAttendanceFolderId =
    (typeof parsed.attendanceFolderId === 'string' && parsed.attendanceFolderId.trim()
      ? parsed.attendanceFolderId.trim()
      : undefined) ?? topAttendanceFolderId;

  const resolvedAccessLogFileId =
    (typeof parsed.accessLogFileId === 'string' && parsed.accessLogFileId.trim()
      ? parsed.accessLogFileId.trim()
      : undefined) ?? topAccessLogId;

  const parsedApproved = normalizeDeviceEntryList(parsed.approvedDevices);
  const resolvedApproved =
    Array.isArray(parsed.approvedDevices)
      ? parsedApproved
      : topApproved;

  const parsedBlocked = normalizeDeviceEntryList(parsed.blockedDevices);
  const resolvedBlocked =
    Array.isArray(parsed.blockedDevices)
      ? parsedBlocked
      : topBlocked;

  return {
    ...(typeof parsed.ownerUid === 'string' && parsed.ownerUid.trim()
      ? { ownerUid: parsed.ownerUid.trim() }
      : {}),
    ...(typeof parsed.ownerEmail === 'string' && parsed.ownerEmail.trim()
      ? { ownerEmail: parsed.ownerEmail.trim().toLowerCase() }
      : {}),
    ...(resolvedAttendanceFolderId ? { attendanceFolderId: resolvedAttendanceFolderId } : {}),
    ...(resolvedAccessLogFileId ? { accessLogFileId: resolvedAccessLogFileId } : {}),
    restrictedToMembers: Boolean(parsed.restrictedToMembers),
    members: Array.isArray(parsed.members) ? parsed.members : [],
    blockedEmails: Array.isArray(parsed.blockedEmails)
      ? parsed.blockedEmails.map((e) => String(e).trim().toLowerCase()).filter(Boolean)
      : [],
    ...(resolvedApproved.length > 0 ? { approvedDevices: resolvedApproved } : {}),
    joinedDevices: normalizeDeviceEntryList(parsed.joinedDevices),
    blockedDevices: resolvedBlocked,
    ...(isDeleted ? { deleted: true } : {}),
    ...(resolvedStatus ? { status: resolvedStatus } : {}),
    ...(resolvedDeletedAt ? { deletedAt: resolvedDeletedAt } : {}),
  };
}

export function buildAtrilDriveJsonPayload(params: {
  id?: string;
  type: 'personal' | 'group';
  name: string;
  snapshot: AtrilRepertoireSnapshot;
  deletedSongsBackup?: AtrilDeletedSongBackup[];
  deleted?: boolean;
  status?: 'ACTIVE' | 'DELETED' | string;
  deletedAt?: string;
}): AtrilDriveFilePayload {
  const isDeleted =
    Boolean(params.deleted) ||
    params.status === 'DELETED' ||
    Boolean(params.snapshot.groupAccess?.deleted) ||
    params.snapshot.groupAccess?.status === 'DELETED';

  const resolvedStatus = isDeleted ? 'DELETED' : (params.status || 'ACTIVE');
  const resolvedDeletedAt =
    params.deletedAt ?? params.snapshot.groupAccess?.deletedAt;

  const rawBackupList =
    params.deletedSongsBackup !== undefined
      ? params.deletedSongsBackup
      : params.snapshot.trash;
  const normalizedBackupList =
    Array.isArray(rawBackupList) && rawBackupList.length > 0
      ? rawBackupList.slice(0, MAX_DELETED_SONGS_BACKUP).map((entry) => ({
          ...entry,
          deletedAt: entry.deletedAt || new Date().toISOString(),
        }))
      : undefined;

  const resolvedAttendanceFolderId =
    typeof params.snapshot.groupAccess?.attendanceFolderId === 'string' &&
    params.snapshot.groupAccess.attendanceFolderId.trim()
      ? params.snapshot.groupAccess.attendanceFolderId.trim()
      : undefined;
  const resolvedAccessLogFileId =
    typeof params.snapshot.groupAccess?.accessLogFileId === 'string' &&
    params.snapshot.groupAccess.accessLogFileId.trim()
      ? params.snapshot.groupAccess.accessLogFileId.trim()
      : undefined;
  const resolvedApprovedDevices = normalizeDeviceEntryList(
    params.snapshot.groupAccess?.approvedDevices
  );
  const resolvedBlockedDevices = normalizeDeviceEntryList(
    params.snapshot.groupAccess?.blockedDevices
  );

  const normalizedGroupAccess: GroupAccessConfig | undefined =
    params.type === 'group' || params.snapshot.groupAccess
      ? {
          restrictedToMembers: Boolean(params.snapshot.groupAccess?.restrictedToMembers),
          members: params.snapshot.groupAccess?.members ?? [],
          blockedEmails: params.snapshot.groupAccess?.blockedEmails ?? [],
          ...(params.snapshot.groupAccess?.ownerUid
            ? { ownerUid: params.snapshot.groupAccess.ownerUid }
            : {}),
          ...(params.snapshot.groupAccess?.ownerEmail
            ? { ownerEmail: params.snapshot.groupAccess.ownerEmail }
            : {}),
          ...(resolvedAttendanceFolderId ? { attendanceFolderId: resolvedAttendanceFolderId } : {}),
          ...(resolvedAccessLogFileId ? { accessLogFileId: resolvedAccessLogFileId } : {}),
          ...(resolvedApprovedDevices.length > 0
            ? { approvedDevices: resolvedApprovedDevices }
            : {}),
          joinedDevices: params.snapshot.groupAccess?.joinedDevices ?? [],
          blockedDevices: resolvedBlockedDevices,
          ...(isDeleted ? { deleted: true, status: 'DELETED' } : {}),
          ...(resolvedDeletedAt ? { deletedAt: resolvedDeletedAt } : {}),
        }
      : undefined;

  return {
    format: 'atril-json-v1',
    type: params.type,
    ...(params.id ? { id: params.id } : {}),
    name: normalizeDriveJsonFileName(params.name),
    updatedAt: new Date().toISOString(),
    ...(isDeleted ? { deleted: true } : {}),
    status: resolvedStatus,
    ...(resolvedDeletedAt ? { deletedAt: resolvedDeletedAt } : {}),
    ...(params.type === 'group'
      ? {
          ...(resolvedAttendanceFolderId ? { attendanceFolderId: resolvedAttendanceFolderId } : {}),
          ...(resolvedAccessLogFileId ? { accessLogFileId: resolvedAccessLogFileId } : {}),
          ...(resolvedApprovedDevices.length > 0
            ? { approvedDevices: resolvedApprovedDevices }
            : {}),
          blockedDevices: resolvedBlockedDevices,
        }
      : {}),
    songs: params.snapshot.songs || [],
    repertorios: params.snapshot.repertorios || {},
    ritmosOrder:
      params.snapshot.ritmosOrder && params.snapshot.ritmosOrder.length > 0
        ? params.snapshot.ritmosOrder
        : [...DEFAULT_RITMOS_ORDER],
    ...(normalizedGroupAccess ? { groupAccess: normalizedGroupAccess } : {}),
    ...(normalizedBackupList ? { deletedSongsBackup: normalizedBackupList } : {}),
  };
}

export function parseAtrilSnapshotFromJson(rawJson: unknown): {
  title?: string;
  fileType?: 'personal' | 'group';
  deleted: boolean;
  snapshot: AtrilRepertoireSnapshot;
  deletedSongsBackup?: AtrilDeletedSongBackup[];
} {
  if (!rawJson || typeof rawJson !== 'object') {
    throw new Error('El archivo JSON del grupo no tiene una estructura válida.');
  }

  const obj = rawJson as Record<string, unknown>;
  const rawSongs = Array.isArray(obj.songs) ? obj.songs : [];
  const songs: Song[] = sortSongsCorrelative(
    rawSongs
      .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object'))
      .map((s, idx) => {
        const rawTonos =
          s.tonosCantantes && typeof s.tonosCantantes === 'object'
            ? (s.tonosCantantes as Record<string, unknown>)
            : {};
        const tonosCantantes: Record<string, string> = {};
        for (const [k, v] of Object.entries(rawTonos)) {
          const singer = k.trim().toUpperCase();
          const tone = String(v ?? '').trim().toUpperCase();
          if (singer && tone) tonosCantantes[singer] = tone;
        }
        const id = String(s.id ?? idx + 1).trim() || String(idx + 1);
        const titulo = String(s.titulo ?? '').trim().toUpperCase() || `TEMA ${id}`;
        return {
          id,
          orden: Number(s.orden) || idx + 1,
          titulo,
          tonoOriginal: String(s.tonoOriginal ?? 'C').trim().toUpperCase() || 'C',
          modalidad: String(s.modalidad ?? 'MAYOR').trim().toUpperCase() || 'MAYOR',
          genero: String(s.genero ?? 'GENERAL').trim().toUpperCase() || 'GENERAL',
          ritmo: String(s.ritmo ?? 'GENERAL').trim().toUpperCase() || 'GENERAL',
          letraConAcordes: String(s.letraConAcordes ?? ''),
          tonosCantantes,
        };
      })
  );

  let repertorios: RepertoriosMap = {};
  if (obj.repertorios && typeof obj.repertorios === 'object' && !Array.isArray(obj.repertorios)) {
    for (const [rawId, rawItem] of Object.entries(obj.repertorios as Record<string, unknown>)) {
      if (!rawItem || typeof rawItem !== 'object') continue;
      const item = rawItem as Record<string, unknown>;
      const idRep = String(item.id ?? rawId).trim().toLowerCase();
      if (!idRep) continue;
      const canciones = Array.isArray(item.canciones)
        ? item.canciones.map((c) => String(c).trim()).filter(Boolean)
        : [];
      const cantantesCanciones =
        item.cantantesCanciones && typeof item.cantantesCanciones === 'object'
          ? (item.cantantesCanciones as Record<string, string>)
          : {};
      const colores =
        item.colores && typeof item.colores === 'object'
          ? (item.colores as Record<string, string>)
          : {};

      const repEntry: RepertoireItem = {
        id: idRep,
        nombre: String(item.nombre || idRep.toUpperCase()).toUpperCase(),
        cantante: String(item.cantante || '').toUpperCase().trim(),
        canciones,
        cantantesCanciones,
        colores,
      };
      repertorios[idRep] = repEntry;
    }
  } else {
    repertorios = cloneDefaultRepertoires();
  }

  const ritmosOrder = Array.isArray(obj.ritmosOrder)
    ? obj.ritmosOrder.map((r) => String(r).trim().toUpperCase()).filter(Boolean)
    : [];

  const topDeleted = Boolean(obj.deleted);
  const topStatus = typeof obj.status === 'string' ? obj.status.trim().toUpperCase() : undefined;
  const topDeletedAt = typeof obj.deletedAt === 'string' ? obj.deletedAt.trim() : undefined;
  const topAttendanceFolderId =
    typeof obj.attendanceFolderId === 'string' && obj.attendanceFolderId.trim()
      ? obj.attendanceFolderId.trim()
      : typeof obj.folderId === 'string' && obj.folderId.trim()
        ? obj.folderId.trim()
        : undefined;
  const topAccessLogFileId =
    typeof obj.accessLogFileId === 'string' && obj.accessLogFileId.trim()
      ? obj.accessLogFileId.trim()
      : undefined;
  const topApprovedDevices = normalizeDeviceEntryList(obj.approvedDevices);
  const topBlockedDevices = normalizeDeviceEntryList(obj.blockedDevices);

  const groupAccess = normalizeGroupAccess(obj.groupAccess, {
    deleted: topDeleted,
    status: topStatus,
    deletedAt: topDeletedAt,
    attendanceFolderId: topAttendanceFolderId,
    accessLogFileId: topAccessLogFileId,
    approvedDevices: topApprovedDevices,
    blockedDevices: topBlockedDevices,
  });

  const isDeleted =
    topDeleted ||
    topStatus === 'DELETED' ||
    Boolean(groupAccess?.deleted) ||
    groupAccess?.status === 'DELETED';

  const deletedSongsBackup: AtrilDeletedSongBackup[] = Array.isArray(obj.deletedSongsBackup)
    ? obj.deletedSongsBackup
        .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object'))
        .map((s, idx) => {
          const rawTonos =
            s.tonosCantantes && typeof s.tonosCantantes === 'object'
              ? (s.tonosCantantes as Record<string, unknown>)
              : {};
          const tonosCantantes: Record<string, string> = {};
          for (const [k, v] of Object.entries(rawTonos)) {
            const singer = k.trim().toUpperCase();
            const tone = String(v ?? '').trim().toUpperCase();
            if (singer && tone) tonosCantantes[singer] = tone;
          }
          const id = String(s.id ?? idx + 1).trim() || String(idx + 1);
          const titulo = String(s.titulo ?? '').trim().toUpperCase() || `TEMA ${id}`;
          const deletedAt =
            typeof s.deletedAt === 'string' && s.deletedAt.trim()
              ? s.deletedAt.trim()
              : new Date().toISOString();
          return {
            id,
            orden: Number(s.orden) || idx + 1,
            titulo,
            tonoOriginal: String(s.tonoOriginal ?? 'C').trim().toUpperCase() || 'C',
            modalidad: String(s.modalidad ?? 'MAYOR').trim().toUpperCase() || 'MAYOR',
            genero: String(s.genero ?? 'GENERAL').trim().toUpperCase() || 'GENERAL',
            ritmo: String(s.ritmo ?? 'GENERAL').trim().toUpperCase() || 'GENERAL',
            letraConAcordes: String(s.letraConAcordes ?? ''),
            tonosCantantes,
            deletedAt,
          };
        })
    : [];

  const rawName = typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : undefined;
  const fileType = obj.type === 'group' || obj.type === 'personal' ? obj.type : undefined;

  return {
    title: rawName,
    fileType,
    deleted: isDeleted,
    ...(deletedSongsBackup.length > 0 ? { deletedSongsBackup } : {}),
    snapshot: {
      songs,
      repertorios,
      ritmosOrder: ritmosOrder.length > 0 ? ritmosOrder : [...DEFAULT_RITMOS_ORDER],
      ...(groupAccess ? { groupAccess } : {}),
      ...(deletedSongsBackup.length > 0 ? { trash: deletedSongsBackup } : {}),
    },
  };
}

function buildMultipartBody(metadata: Record<string, unknown>, jsonContent: string): {
  boundary: string;
  body: string;
} {
  const boundary = `atril_drive_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  const body = [
    `--${boundary}`,
    'Content-Type: application/json; charset=UTF-8',
    '',
    JSON.stringify(metadata),
    `--${boundary}`,
    'Content-Type: application/json; charset=UTF-8',
    '',
    jsonContent,
    `--${boundary}--`,
  ].join('\r\n');
  return { boundary, body };
}

export function buildGroupAttendanceFolderName(titleOrName: string): string {
  const cleanName = formatGroupDisplayName(titleOrName) || 'MI BANDA';
  return `Asistencia: ${cleanName}`;
}

export async function grantAnyoneWriterPermission(
  accessToken: string,
  fileId: string,
  options?: { throwOnError?: boolean }
): Promise<boolean> {
  const trimmedId = fileId.trim();
  if (!trimmedId) {
    if (options?.throwOnError) {
      throw new GoogleWorkspaceError(
        'Falta attendanceFolderId para asignar permiso público de escritura.',
        400
      );
    }
    return false;
  }
  let lastErrText = '';
  let lastStatus = 0;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await googleFetch(
        `${DRIVE_FILES_API}/${encodeURIComponent(trimmedId)}/permissions?supportsAllDrives=true`,
        accessToken,
        {
          method: 'POST',
          body: JSON.stringify({
            role: 'writer',
            type: 'anyone',
          }),
        }
      );
      if (res.status === 200) {
        return true;
      }
      lastStatus = res.status;
      lastErrText = await res.text().catch(() => '');
      console.error('[ATRIL Drive] Permiso público anyone/writer no confirmó HTTP 200:', {
        attendanceFolderId: trimmedId,
        status: res.status,
        error: lastErrText || res.statusText,
      });
      if (res.status === 401 || res.status === 403 || res.status === 404 || res.status === 429) {
        break;
      }
    } catch (err) {
      if (err instanceof GoogleWorkspaceError) {
        lastStatus = err.status;
        lastErrText = err.message;
        console.error('[ATRIL Drive] Error al asignar permiso anyone/writer a Asistencia:', {
          attendanceFolderId: trimmedId,
          status: err.status,
          error: err.message,
        });
        if (err.status === 401 || err.status === 403 || err.status === 404 || err.status === 429) {
          if (options?.throwOnError) throw err;
          return false;
        }
      } else {
        lastErrText = err instanceof Error ? err.message : String(err ?? '');
      }
    }
    if (attempt === 0) {
      await sleepMs(200);
    }
  }
  if (options?.throwOnError) {
    throw new GoogleWorkspaceError(
      `No se pudo confirmar el permiso público de escritura (anyone/writer) en la carpeta de asistencia (${lastStatus || 'sin respuesta'})${lastErrText ? `: ${lastErrText}` : '.'}`,
      lastStatus || 500
    );
  }
  return false;
}

const inFlightAttendanceFolders = new Map<string, Promise<string>>();
const resolvedAttendanceFolderMemory = new Map<string, string>();

function escapeDriveQueryLiteral(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

export async function findExistingGroupAttendanceFolders(
  accessToken: string,
  groupTitle: string
): Promise<string[]> {
  const folderName = buildGroupAttendanceFolderName(groupTitle);
  const query = encodeURIComponent(
    `name = '${escapeDriveQueryLiteral(folderName)}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`
  );
  const res = await googleFetch(
    `${DRIVE_FILES_API}?q=${query}&fields=files(id,name,trashed,appProperties)&orderBy=modifiedTime desc&supportsAllDrives=true&includeItemsFromAllDrives=true`,
    accessToken
  );
  if (res.status === 401 || res.status === 403 || res.status === 429) {
    const errText = await res.text().catch(() => '');
    throw new GoogleWorkspaceError(
      errText || `No se pudo verificar la carpeta de asistencia en Google Drive (${res.status}).`,
      res.status
    );
  }
  if (!res.ok) {
    return [];
  }
  const data = (await res.json().catch(() => null)) as {
    files?: Array<{
      id?: string;
      name?: string;
      trashed?: boolean;
      appProperties?: Record<string, string>;
    }>;
  } | null;

  return (data?.files ?? [])
    .filter((f) => typeof f.id === 'string' && f.id.trim() && !f.trashed && f.appProperties?.atrilDeleted !== 'true')
    .map((f) => f.id!.trim());
}

export async function createGroupAttendanceFolder(
  accessToken: string,
  groupTitle: string,
  options?: { requirePublicPermission?: boolean }
): Promise<string> {
  const requirePublicPermission = options?.requirePublicPermission ?? true;
  const folderName = buildGroupAttendanceFolderName(groupTitle);
  const inFlight = inFlightAttendanceFolders.get(folderName);
  if (inFlight) {
    return inFlight;
  }

  const task = (async (): Promise<string> => {
    const memorizedId = resolvedAttendanceFolderMemory.get(folderName);
    if (memorizedId) {
      const memStatus = await checkOwnerDriveFileStatus(accessToken, memorizedId).catch(
        () => 'unknown' as const
      );
      if (memStatus === 'active' || memStatus === 'unknown') {
        await grantAnyoneWriterPermission(accessToken, memorizedId, {
          throwOnError: requirePublicPermission,
        });
        return memorizedId;
      }
      resolvedAttendanceFolderMemory.delete(folderName);
    }

    const existingIds = await findExistingGroupAttendanceFolders(
      accessToken,
      groupTitle
    ).catch((err) => {
      if (err instanceof GoogleWorkspaceError && (err.status === 401 || err.status === 403 || err.status === 429)) {
        throw err;
      }
      return [] as string[];
    });

    if (existingIds.length > 0) {
      const reusedId = existingIds[0];
      resolvedAttendanceFolderMemory.set(folderName, reusedId);
      await grantAnyoneWriterPermission(accessToken, reusedId, {
        throwOnError: requirePublicPermission,
      });
      return reusedId;
    }

    const createRes = await googleFetch(
      `${DRIVE_FILES_API}?fields=id,name`,
      accessToken,
      {
        method: 'POST',
        body: JSON.stringify({
          name: folderName,
          mimeType: 'application/vnd.google-apps.folder',
          appProperties: {
            atrilFormat: 'json-v1',
            atrilType: 'group-attendance',
          },
        }),
      }
    );
    if (!createRes.ok) {
      const errText = await createRes.text().catch(() => '');
      throw new GoogleWorkspaceError(
        errText || 'No se pudo crear la carpeta de asistencia en Google Drive.',
        createRes.status
      );
    }
    const created = (await createRes.json()) as { id?: string };
    const folderId = typeof created?.id === 'string' ? created.id.trim() : '';
    if (!folderId) {
      throw new GoogleWorkspaceError(
        'Google Drive no devolvió un ID válido para la carpeta de asistencia.',
        500
      );
    }
    resolvedAttendanceFolderMemory.set(folderName, folderId);
    await grantAnyoneWriterPermission(accessToken, folderId, {
      throwOnError: requirePublicPermission,
    });
    return folderId;
  })();

  inFlightAttendanceFolders.set(folderName, task);
  try {
    return await task;
  } finally {
    if (inFlightAttendanceFolders.get(folderName) === task) {
      inFlightAttendanceFolders.delete(folderName);
    }
  }
}

export async function ensureGroupAttendanceFolder(
  accessToken: string,
  groupTitle: string,
  existingFolderId?: string | null,
  options?: { requirePublicPermission?: boolean }
): Promise<string> {
  const requirePublicPermission = options?.requirePublicPermission ?? true;
  const cleanExisting = (existingFolderId || '').trim();
  if (cleanExisting) {
    const status = await checkOwnerDriveFileStatus(accessToken, cleanExisting).catch(
      () => 'unknown' as const
    );
    if (status === 'active' || status === 'unknown') {
      await grantAnyoneWriterPermission(accessToken, cleanExisting, {
        throwOnError: requirePublicPermission,
      });
      return cleanExisting;
    }
  }
  return createGroupAttendanceFolder(accessToken, groupTitle, { requirePublicPermission });
}

export async function createRepertoireSpreadsheet(
  accessToken: string,
  title: string,
  snapshot: AtrilRepertoireSnapshot
): Promise<DriveSheetSummary> {
  const driveFileName = normalizeDriveJsonFileName(title);
  const fileType = inferWorkspaceType(driveFileName, snapshot);

  let attendanceFolderId =
    typeof snapshot.groupAccess?.attendanceFolderId === 'string' &&
    snapshot.groupAccess.attendanceFolderId.trim()
      ? snapshot.groupAccess.attendanceFolderId.trim()
      : undefined;

  let attendancePermissionConfirmed = false;
  if (fileType === 'group' && !attendanceFolderId) {
    attendanceFolderId = await createGroupAttendanceFolder(accessToken, driveFileName, {
      requirePublicPermission: true,
    });
    attendancePermissionConfirmed = true;
  } else if (fileType === 'group' && attendanceFolderId && !snapshot.groupAccess?.restrictedToMembers) {
    attendancePermissionConfirmed = await grantAnyoneWriterPermission(
      accessToken,
      attendanceFolderId,
      { throwOnError: true }
    );
  }

  const effectiveSnapshot: AtrilRepertoireSnapshot =
    fileType === 'group'
      ? {
          ...snapshot,
          groupAccess: {
            ...(snapshot.groupAccess ?? {
              restrictedToMembers: false,
              members: [],
              blockedEmails: [],
              joinedDevices: [],
            }),
            ...(attendanceFolderId ? { attendanceFolderId } : {}),
            approvedDevices: snapshot.groupAccess?.approvedDevices ?? [],
            blockedDevices: snapshot.groupAccess?.blockedDevices ?? [],
          },
        }
      : snapshot;

  const payload = buildAtrilDriveJsonPayload({
    type: fileType,
    name: driveFileName,
    snapshot: effectiveSnapshot,
  });

  const { boundary, body } = buildMultipartBody(
    {
      name: driveFileName,
      mimeType: 'application/json',
      appProperties: {
        atrilFormat: 'json-v1',
        atrilType: fileType,
      },
    },
    JSON.stringify(payload)
  );

  const createRes = await googleFetch(
    `${DRIVE_UPLOAD_API}?uploadType=multipart&fields=id,name,webViewLink`,
    accessToken,
    {
      method: 'POST',
      headers: {
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body,
    }
  );

  if (!createRes.ok) {
    const errText = await createRes.text();
    throw new GoogleWorkspaceError(
      `No se pudo crear el archivo JSON en Google Drive: ${errText}`,
      createRes.status
    );
  }

  const created = (await createRes.json()) as {
    id?: string;
    name?: string;
    webViewLink?: string;
  };
  const realFileId = typeof created?.id === 'string' ? created.id.trim() : '';
  if (!realFileId) {
    throw new GoogleWorkspaceError(
      'Google Drive no devolvió un fileId válido al crear el archivo JSON del grupo.',
      500
    );
  }

  if (
    fileType === 'group' &&
    !effectiveSnapshot.groupAccess?.restrictedToMembers &&
    attendanceFolderId &&
    attendancePermissionConfirmed
  ) {
    await grantAnyoneReaderPermission(accessToken, realFileId, {
      skipExistingCheck: true,
      throwOnError: true,
    });
  }

  const resolvedTitle = created.name || driveFileName;
  snapshotMemoryCache.set(realFileId, {
    title: resolvedTitle,
    snapshot: effectiveSnapshot,
    fileType,
    fetchedAt: Date.now(),
  });
  configAccessMemoryCache.set(realFileId, {
    fetchedAt: Date.now(),
    groupAccess: effectiveSnapshot.groupAccess,
    ritmosOrder:
      effectiveSnapshot.ritmosOrder && effectiveSnapshot.ritmosOrder.length > 0
        ? effectiveSnapshot.ritmosOrder
        : [...DEFAULT_RITMOS_ORDER],
  });

  return {
    id: realFileId,
    name: resolvedTitle,
    webViewLink: created.webViewLink ?? buildDriveFileViewUrl(realFileId),
    ...(attendanceFolderId ? { attendanceFolderId } : {}),
  };
}

export async function findOrCreatePersonalSpreadsheet(
  accessToken: string
): Promise<{ sheet: DriveSheetSummary; createdNew: boolean }> {
  const query = encodeURIComponent(
    `(name = '${PERSONAL_FILE_TITLE}' or name = '${PERSONAL_LEGACY_TITLE}') and mimeType = 'application/json' and trashed = false`
  );
  const searchRes = await googleFetch(
    `${DRIVE_FILES_API}?q=${query}&fields=files(id,name,webViewLink,trashed,appProperties)&orderBy=modifiedTime desc`,
    accessToken
  );

  if (searchRes.ok) {
    const data = (await searchRes.json()) as {
      files?: Array<
        DriveSheetSummary & {
          trashed?: boolean;
          appProperties?: Record<string, string>;
        }
      >;
    };
    const active = (data.files ?? []).filter(
      (f) => !f.trashed && f.appProperties?.atrilDeleted !== 'true'
    );
    if (active.length > 0) {
      const f = active[0];
      return {
        sheet: {
          id: f.id,
          name: f.name,
          webViewLink: f.webViewLink ?? buildDriveFileViewUrl(f.id),
        },
        createdNew: false,
      };
    }
  } else if (
    searchRes.status === 401 ||
    searchRes.status === 403 ||
    searchRes.status === 429
  ) {
    const errText = await searchRes.text().catch(() => '');
    throw new GoogleWorkspaceError(
      errText || `Error de autenticación o límite de Google Drive (${searchRes.status}).`,
      searchRes.status
    );
  }

  const sheet = await createRepertoireSpreadsheet(accessToken, PERSONAL_FILE_TITLE, {
    songs: SEED_SONGS,
    repertorios: cloneDefaultRepertoires(),
    ritmosOrder: [...DEFAULT_RITMOS_ORDER],
  });
  return { sheet, createdNew: true };
}

export async function listUserGroupSpreadsheets(
  accessToken: string
): Promise<DriveSheetSummary[]> {
  const query = encodeURIComponent(
    `name contains 'Grupo:' and mimeType = 'application/json' and trashed = false`
  );
  const res = await googleFetch(
    `${DRIVE_FILES_API}?q=${query}&fields=files(id,name,webViewLink,trashed,appProperties)&orderBy=modifiedTime desc`,
    accessToken
  );
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new GoogleWorkspaceError(
      errText || `No se pudo listar tus grupos en Google Drive (${res.status}).`,
      res.status
    );
  }
  const data = (await res.json()) as {
    files?: Array<
      DriveSheetSummary & {
        trashed?: boolean;
        appProperties?: Record<string, string>;
      }
    >;
  };
  return (data.files ?? [])
    .filter((f) => !f.trashed && f.appProperties?.atrilDeleted !== 'true')
    .map(({ id, name, webViewLink }) => ({
      id,
      name,
      webViewLink: webViewLink ?? buildDriveFileViewUrl(id),
    }));
}

export async function checkOwnerDriveFileStatus(
  accessToken: string,
  fileId: string
): Promise<'active' | 'deleted' | 'unknown'> {
  const cleanId = fileId.trim();
  if (!cleanId) return 'deleted';
  const res = await googleFetch(
    `${DRIVE_FILES_API}/${encodeURIComponent(cleanId)}?fields=id,trashed,appProperties`,
    accessToken
  );
  if (res.status === 404 || res.status === 410) {
    return 'deleted';
  }
  if (res.status === 401 || res.status === 429) {
    const errText = await res.text().catch(() => '');
    throw new GoogleWorkspaceError(
      errText || `No se pudo verificar el archivo en Google Drive (${res.status}).`,
      res.status
    );
  }
  if (!res.ok) {
    return 'unknown';
  }
  const data = (await res.json().catch(() => null)) as {
    id?: string;
    trashed?: boolean;
    appProperties?: Record<string, string>;
  } | null;
  if (!data?.id || data.trashed === true || data.appProperties?.atrilDeleted === 'true') {
    return 'deleted';
  }
  return 'active';
}

export async function findOrCreateGroupSpreadsheet(
  accessToken: string,
  groupName: string,
  initialSnapshot?: AtrilRepertoireSnapshot,
  options?: { skipExistingSearch?: boolean }
): Promise<{ sheet: DriveSheetSummary; createdNew: boolean }> {
  const safeName = formatGroupDisplayName(groupName) || 'MI BANDA';
  const title = `Grupo: ${safeName}.json`;
  if (!options?.skipExistingSearch) {
    const existingGroups = await listUserGroupSpreadsheets(accessToken);
    const existingMatch = existingGroups.find(
      (g) => formatGroupDisplayName(g.name) === safeName
    );
    if (existingMatch) {
      if (!initialSnapshot?.groupAccess?.restrictedToMembers) {
        await enableGroupLinkSharing(accessToken, existingMatch.id).catch(() => {});
      }
      return { sheet: existingMatch, createdNew: false };
    }
  }

  const sheet = await createRepertoireSpreadsheet(
    accessToken,
    title,
    initialSnapshot ?? {
      songs: SEED_SONGS,
      repertorios: cloneDefaultRepertoires(),
      ritmosOrder: [...DEFAULT_RITMOS_ORDER],
    }
  );
  return { sheet, createdNew: true };
}

export async function createGroupSpreadsheet(
  accessToken: string,
  groupName: string
): Promise<DriveSheetSummary> {
  const { sheet } = await findOrCreateGroupSpreadsheet(accessToken, groupName);
  return sheet;
}

const SKIPPED_ATTENDANCE_FOLDER_TRASH_KEY = 'atril_skipped_attendance_trash_v1';
const skippedAttendanceFolderTrashIds = new Set<string>();

function isAttendanceFolderTrashSkipped(folderId: string): boolean {
  const clean = folderId.trim();
  if (!clean) return true;
  if (skippedAttendanceFolderTrashIds.has(clean)) return true;
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(SKIPPED_ATTENDANCE_FOLDER_TRASH_KEY);
      if (raw) {
        const list = JSON.parse(raw) as unknown;
        if (Array.isArray(list)) {
          for (const item of list) {
            if (typeof item === 'string' && item.trim()) {
              skippedAttendanceFolderTrashIds.add(item.trim());
            }
          }
        }
      }
    }
  } catch {
    // ignore storage errors
  }
  return skippedAttendanceFolderTrashIds.has(clean);
}

function markAttendanceFolderTrashSkipped(folderId: string): void {
  const clean = folderId.trim();
  if (!clean) return;
  skippedAttendanceFolderTrashIds.add(clean);
  try {
    if (typeof localStorage !== 'undefined') {
      const existing = new Set<string>(skippedAttendanceFolderTrashIds);
      const raw = localStorage.getItem(SKIPPED_ATTENDANCE_FOLDER_TRASH_KEY);
      if (raw) {
        const list = JSON.parse(raw) as unknown;
        if (Array.isArray(list)) {
          for (const item of list) {
            if (typeof item === 'string' && item.trim()) {
              existing.add(item.trim());
            }
          }
        }
      }
      localStorage.setItem(
        SKIPPED_ATTENDANCE_FOLDER_TRASH_KEY,
        JSON.stringify(Array.from(existing))
      );
    }
  } catch {
    // ignore storage errors
  }
}

export async function trashDriveSpreadsheet(
  accessToken: string,
  fileId: string,
  options?: {
    attendanceFolderId?: string | null;
    groupName?: string | null;
    skipAttendanceFolder?: boolean;
  }
): Promise<void> {
  const cleanId = fileId.trim();
  invalidateSpreadsheetCache(cleanId);
  verifiedPublicAnyoneGroupIds.delete(cleanId);

  // Single direct Drive PATCH to mark as deleted and move to Drive Trash
  const res = await googleFetch(
    `${DRIVE_FILES_API}/${encodeURIComponent(cleanId)}`,
    accessToken,
    {
      method: 'PATCH',
      body: JSON.stringify({
        trashed: true,
        appProperties: {
          atrilDeleted: 'true',
          atrilStatus: 'DELETED',
        },
        description: 'ATRIL_GROUP_DELETED',
      }),
    }
  );
  if (res.status !== 404 && res.status !== 410 && !res.ok) {
    if (res.status === 401 || res.status === 403) {
      throw new GoogleWorkspaceError(
        'No se pudo confirmar la conexión con Google Drive para eliminar el grupo.',
        res.status
      );
    }
    const errText = await res.text();
    throw new GoogleWorkspaceError(
      `No se pudo eliminar el grupo en Google Drive: ${errText}`,
      res.status
    );
  }

  const cleanGroupName = (options?.groupName || '').trim();
  if (cleanGroupName) {
    resolvedAttendanceFolderMemory.delete(buildGroupAttendanceFolderName(cleanGroupName));
  }

  if (options?.skipAttendanceFolder) {
    return;
  }

  // Only attempt to trash the exact attendanceFolderId stored in this group, once ever.
  const cleanFolderId = (options?.attendanceFolderId || '').trim();
  if (!cleanFolderId || cleanFolderId === cleanId) {
    return;
  }

  for (const [k, v] of resolvedAttendanceFolderMemory.entries()) {
    if (v === cleanFolderId) {
      resolvedAttendanceFolderMemory.delete(k);
    }
  }

  if (isAttendanceFolderTrashSkipped(cleanFolderId)) {
    return;
  }

  try {
    const folderTrashRes = await googleFetch(
      `${DRIVE_FILES_API}/${encodeURIComponent(cleanFolderId)}?supportsAllDrives=true`,
      accessToken,
      {
        method: 'PATCH',
        body: JSON.stringify({
          trashed: true,
          appProperties: {
            atrilDeleted: 'true',
            atrilStatus: 'DELETED',
          },
          description: 'ATRIL_ATTENDANCE_DELETED',
        }),
      }
    );
    if (
      folderTrashRes.status === 403 ||
      folderTrashRes.status === 404 ||
      folderTrashRes.status === 410 ||
      !folderTrashRes.ok
    ) {
      markAttendanceFolderTrashSkipped(cleanFolderId);
      console.warn(
        `[ATRIL Drive] Carpeta de asistencia omitida (${folderTrashRes.status}): ${cleanFolderId}`
      );
    }
  } catch (err) {
    markAttendanceFolderTrashSkipped(cleanFolderId);
    const status = err instanceof GoogleWorkspaceError ? err.status : 'err';
    console.warn(
      `[ATRIL Drive] Carpeta de asistencia omitida (${status}): ${cleanFolderId}`
    );
  }
}

export interface DrivePermissionEntry {
  id: string;
  type: 'user' | 'group' | 'domain' | 'anyone' | string;
  role: 'owner' | 'writer' | 'commenter' | 'reader' | string;
  emailAddress?: string;
  displayName?: string;
}

export async function listSpreadsheetPermissions(
  accessToken: string,
  fileId: string
): Promise<{
  isPublicAnyone: boolean;
  anyonePermissionId?: string;
  users: DrivePermissionEntry[];
}> {
  const res = await googleFetch(
    `${DRIVE_FILES_API}/${encodeURIComponent(fileId.trim())}/permissions?fields=permissions(id,type,role,emailAddress,displayName)`,
    accessToken
  );
  if (!res.ok) {
    return { isPublicAnyone: false, users: [] };
  }
  const data = (await res.json()) as { permissions?: DrivePermissionEntry[] };
  const perms = data.permissions ?? [];
  const anyone = perms.find((p) => p.type === 'anyone');
  const users = perms.filter((p) => p.type === 'user' && p.role !== 'owner');
  return {
    isPublicAnyone: Boolean(anyone),
    anyonePermissionId: anyone?.id,
    users,
  };
}

async function grantAnyoneReaderPermission(
  accessToken: string,
  fileId: string,
  options?: { skipExistingCheck?: boolean; throwOnError?: boolean }
): Promise<void> {
  const trimmedId = fileId.trim();
  if (verifiedPublicAnyoneGroupIds.has(trimmedId)) {
    return;
  }
  const cleanId = encodeURIComponent(trimmedId);
  if (!options?.skipExistingCheck) {
    const existing = await listSpreadsheetPermissions(accessToken, fileId).catch(() => null);
    if (existing?.isPublicAnyone) {
      verifiedPublicAnyoneGroupIds.add(trimmedId);
      return;
    }
  }

  let lastErrText = '';
  let lastStatus = 0;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await googleFetch(
        `${DRIVE_FILES_API}/${cleanId}/permissions`,
        accessToken,
        {
          method: 'POST',
          body: JSON.stringify({
            role: 'reader',
            type: 'anyone',
          }),
        }
      );
      if (res.status === 200) {
        verifiedPublicAnyoneGroupIds.add(trimmedId);
        return;
      }
      lastStatus = res.status;
      lastErrText = await res.text().catch(() => '');
      if (res.status === 401 || res.status === 403 || res.status === 429) {
        break;
      }
    } catch (err) {
      if (err instanceof GoogleWorkspaceError && err.status === 429) {
        if (options?.throwOnError) throw err;
        return;
      }
      lastErrText = err instanceof Error ? err.message : String(err ?? '');
    }
    if (attempt === 0) {
      await sleepMs(250);
    }
  }

  console.error('[ATRIL Drive] Error al habilitar permiso público anyone/reader en Google Drive:', {
    fileId: trimmedId,
    status: lastStatus,
    error: lastErrText,
  });

  if (options?.throwOnError) {
    throw new Error(`No se pudo habilitar el enlace compartido en Drive: ${lastErrText}`);
  }
}

export async function enableGroupLinkSharing(
  accessToken: string,
  fileId: string
): Promise<void> {
  await grantAnyoneReaderPermission(accessToken, fileId, {
    skipExistingCheck: false,
    throwOnError: true,
  });
}

export async function disableAnyonePublicSharing(
  accessToken: string,
  fileId: string
): Promise<void> {
  const trimmedId = fileId.trim();
  verifiedPublicAnyoneGroupIds.delete(trimmedId);
  const perms = await listSpreadsheetPermissions(accessToken, fileId);
  if (!perms.anyonePermissionId) return;
  const res = await googleFetch(
    `${DRIVE_FILES_API}/${encodeURIComponent(trimmedId)}/permissions/${encodeURIComponent(perms.anyonePermissionId)}`,
    accessToken,
    { method: 'DELETE' }
  );
  if (!res.ok && res.status !== 404) {
    const errText = await res.text();
    throw new Error(`No se pudo desactivar el enlace público en Drive: ${errText}`);
  }
}

export async function addGroupMemberPermission(
  accessToken: string,
  fileId: string,
  email: string
): Promise<DrivePermissionEntry | null> {
  const cleanEmail = email.trim().toLowerCase();
  if (!cleanEmail) return null;
  const res = await googleFetch(
    `${DRIVE_FILES_API}/${encodeURIComponent(fileId.trim())}/permissions?sendNotificationEmail=false`,
    accessToken,
    {
      method: 'POST',
      body: JSON.stringify({
        role: 'reader',
        type: 'user',
        emailAddress: cleanEmail,
      }),
    }
  );
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`No se pudo autorizar a ${cleanEmail} en Drive: ${errText}`);
  }
  return (await res.json()) as DrivePermissionEntry;
}

export async function revokeGroupMemberPermission(
  accessToken: string,
  fileId: string,
  permissionId?: string,
  email?: string
): Promise<void> {
  let targetId = permissionId;
  if (!targetId && email) {
    const perms = await listSpreadsheetPermissions(accessToken, fileId);
    const found = perms.users.find(
      (u) => u.emailAddress?.toLowerCase() === email.trim().toLowerCase()
    );
    targetId = found?.id;
  }
  if (!targetId) return;
  const res = await googleFetch(
    `${DRIVE_FILES_API}/${encodeURIComponent(fileId.trim())}/permissions/${encodeURIComponent(targetId)}`,
    accessToken,
    { method: 'DELETE' }
  );
  if (!res.ok && res.status !== 404) {
    const errText = await res.text();
    throw new Error(`No se pudo revocar el acceso en Google Drive: ${errText}`);
  }
}

export async function loadSpreadsheetSnapshot(
  accessToken: string,
  fileId: string,
  options?: { forceRefresh?: boolean; maxAgeMs?: number }
): Promise<{ title: string; snapshot: AtrilRepertoireSnapshot }> {
  const cleanId = fileId.trim();
  const maxAgeMs = options?.maxAgeMs ?? DEFAULT_SNAPSHOT_CACHE_TTL_MS;

  if (!options?.forceRefresh) {
    const cached = snapshotMemoryCache.get(cleanId);
    if (cached && Date.now() - cached.fetchedAt <= maxAgeMs) {
      return {
        title: cached.title,
        snapshot: cached.snapshot,
      };
    }
    const inFlight = inFlightSnapshotReads.get(cleanId);
    if (inFlight) {
      return inFlight;
    }
  }

  const fetchTask = (async (): Promise<{ title: string; snapshot: AtrilRepertoireSnapshot }> => {
    const metaRes = await googleFetch(
      `${DRIVE_FILES_API}/${encodeURIComponent(cleanId)}?fields=id,name,mimeType,trashed,webViewLink,appProperties`,
      accessToken
    );
    if (!metaRes.ok) {
      if (metaRes.status === 401) {
        throw new GoogleWorkspaceError(
          'No se pudo sincronizar con Google Drive en este momento.',
          401
        );
      }
      if (metaRes.status === 404 || metaRes.status === 410) {
        throw new GroupDeletedError(
          'El administrador eliminó este grupo o ya no existe en Google Drive.'
        );
      }
      throw new GoogleWorkspaceError(
        'No se pudo leer el archivo JSON de Google Drive. Verifica los permisos.',
        metaRes.status
      );
    }

    const meta = (await metaRes.json()) as {
      id?: string;
      name?: string;
      mimeType?: string;
      trashed?: boolean;
      appProperties?: Record<string, string>;
    };

    if (meta.trashed || meta.appProperties?.atrilDeleted === 'true') {
      throw new GroupDeletedError('El administrador eliminó este grupo.');
    }

    const mediaRes = await googleFetch(
      `${DRIVE_FILES_API}/${encodeURIComponent(cleanId)}?alt=media`,
      accessToken
    );

    if (!mediaRes.ok) {
      if (mediaRes.status === 401) {
        throw new GoogleWorkspaceError(
          'No se pudo sincronizar con Google Drive en este momento.',
          401
        );
      }
      if (mediaRes.status === 404 || mediaRes.status === 410) {
        throw new GroupDeletedError(
          'El administrador eliminó este grupo o ya no existe en Google Drive.'
        );
      }
      throw new GoogleWorkspaceError(
        'No se pudo descargar el contenido JSON del repertorio en Google Drive.',
        mediaRes.status
      );
    }

    const rawJson = (await mediaRes.json().catch(() => null)) as unknown;
    const parsed = parseAtrilSnapshotFromJson(rawJson);

    if (parsed.deleted) {
      throw new GroupDeletedError('El administrador eliminó este grupo.');
    }

    const resolvedTitle = meta.name || parsed.title || 'Atril Repertorio';
    const result = {
      title: resolvedTitle,
      snapshot: parsed.snapshot,
    };

    snapshotMemoryCache.set(cleanId, {
      ...result,
      deletedSongsBackup: parsed.deletedSongsBackup,
      fileType: parsed.fileType ?? inferWorkspaceType(resolvedTitle, parsed.snapshot),
      fetchedAt: Date.now(),
    });
    configAccessMemoryCache.set(cleanId, {
      fetchedAt: Date.now(),
      groupAccess: parsed.snapshot.groupAccess,
      ritmosOrder: parsed.snapshot.ritmosOrder,
    });

    return result;
  })();

  inFlightSnapshotReads.set(cleanId, fetchTask);
  try {
    return await fetchTask;
  } finally {
    if (inFlightSnapshotReads.get(cleanId) === fetchTask) {
      inFlightSnapshotReads.delete(cleanId);
    }
  }
}

export async function saveSpreadsheetSnapshot(
  accessToken: string,
  fileId: string,
  snapshot: AtrilRepertoireSnapshot,
  deletedSongBackup?: Song
): Promise<void> {
  const cleanId = fileId.trim();
  const prevCached = snapshotMemoryCache.get(cleanId);
  let backups: AtrilDeletedSongBackup[] =
    snapshot.trash !== undefined
      ? [...snapshot.trash].slice(0, MAX_DELETED_SONGS_BACKUP)
      : prevCached?.deletedSongsBackup
        ? [...prevCached.deletedSongsBackup]
        : [];

  if (deletedSongBackup) {
    if (snapshot.trash === undefined && !prevCached?.deletedSongsBackup) {
      try {
        const readRes = await googleFetch(
          `${DRIVE_FILES_API}/${encodeURIComponent(cleanId)}?alt=media`,
          accessToken
        );
        if (readRes.ok) {
          const existingJson = (await readRes.json().catch(() => null)) as
            | { deletedSongsBackup?: AtrilDeletedSongBackup[] }
            | null;
          if (Array.isArray(existingJson?.deletedSongsBackup)) {
            backups = [...existingJson.deletedSongsBackup];
          }
        }
      } catch (err) {
        if (err instanceof GoogleWorkspaceError && (err.status === 401 || err.status === 429)) {
          throw err;
        }
      }
    }
    backups.unshift({
      ...deletedSongBackup,
      deletedAt: new Date().toISOString(),
    });
    if (backups.length > MAX_DELETED_SONGS_BACKUP) {
      backups = backups.slice(0, MAX_DELETED_SONGS_BACKUP);
    }
  }

  const title = prevCached?.title ?? 'Atril Repertorio.json';
  const fileType = prevCached?.fileType ?? inferWorkspaceType(title, snapshot);
  const payload = buildAtrilDriveJsonPayload({
    id: cleanId,
    type: fileType,
    name: title,
    snapshot,
    deletedSongsBackup: backups,
  });

  const patchRes = await googleFetch(
    `${DRIVE_UPLOAD_API}/${encodeURIComponent(cleanId)}?uploadType=media&fields=id,name,modifiedTime`,
    accessToken,
    {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json; charset=UTF-8',
      },
      body: JSON.stringify(payload),
    }
  );

  if (!patchRes.ok) {
    if (patchRes.status === 401 || patchRes.status === 403) {
      throw new GoogleWorkspaceError(
        patchRes.status === 403
          ? 'Tu sesión de Google Drive expiró o perdió permisos de escritura (403). Reconecta tu cuenta para guardar los cambios.'
          : 'No se pudo guardar en Google Drive en este momento (401).',
        patchRes.status
      );
    }
    if (patchRes.status === 404 || patchRes.status === 410) {
      throw new GroupDeletedError(
        'El archivo del grupo fue eliminado en Google Drive.'
      );
    }
    const errText = await patchRes.text();
    throw new GoogleWorkspaceError(
      `Error al guardar el archivo JSON en Google Drive: ${errText}`,
      patchRes.status
    );
  }

  if (
    fileType === 'group' &&
    !snapshot.groupAccess?.restrictedToMembers &&
    !snapshot.groupAccess?.deleted &&
    snapshot.groupAccess?.status !== 'DELETED' &&
    !verifiedPublicAnyoneGroupIds.has(cleanId)
  ) {
    await grantAnyoneReaderPermission(accessToken, cleanId, {
      skipExistingCheck: false,
    }).catch(() => {});
  }

  const cachedSnapshot: AtrilRepertoireSnapshot =
    backups.length > 0
      ? { ...snapshot, trash: backups }
      : snapshot.trash !== undefined
        ? (() => {
            const { trash: _unused, ...rest } = snapshot;
            return rest;
          })()
        : snapshot;

  snapshotMemoryCache.set(cleanId, {
    title,
    snapshot: cachedSnapshot,
    deletedSongsBackup: backups.length > 0 ? backups : undefined,
    fileType,
    fetchedAt: Date.now(),
  });
  configAccessMemoryCache.set(cleanId, {
    fetchedAt: Date.now(),
    groupAccess: snapshot.groupAccess,
    ritmosOrder: snapshot.ritmosOrder || [...DEFAULT_RITMOS_ORDER],
  });
}

/**
 * Single-call read of the group's Drive JSON file to extract up-to-date
 * groupAccess (joinedDevices, blockedDevices, members, blockedEmails) and ritmosOrder.
 */
export async function loadGroupAccessFromSheet(
  accessToken: string,
  fileId: string,
  options?: { forceRefresh?: boolean; minIntervalMs?: number }
): Promise<{ groupAccess?: GroupAccessConfig; ritmosOrder: string[] }> {
  const cleanId = fileId.trim();
  const cached = configAccessMemoryCache.get(cleanId);
  const ageMs = cached ? Date.now() - cached.fetchedAt : Infinity;

  if (cached) {
    if (!options?.forceRefresh && ageMs <= DEFAULT_SNAPSHOT_CACHE_TTL_MS) {
      return { groupAccess: cached.groupAccess, ritmosOrder: cached.ritmosOrder };
    }
    if (options?.minIntervalMs && options.minIntervalMs > 0 && ageMs < options.minIntervalMs) {
      return { groupAccess: cached.groupAccess, ritmosOrder: cached.ritmosOrder };
    }
  }

  const inFlight = inFlightConfigAccessReads.get(cleanId);
  if (inFlight) {
    return inFlight;
  }

  const fetchTask = (async () => {
    const res = await googleFetch(
      `${DRIVE_FILES_API}/${encodeURIComponent(cleanId)}?alt=media`,
      accessToken
    );
    if (!res.ok) {
      if (res.status === 401) {
        throw new GoogleWorkspaceError(
          'No se pudo sincronizar con Google Drive en este momento.',
          401
        );
      }
      if (res.status === 404 || res.status === 410) {
        throw new GroupDeletedError(
          'El administrador eliminó este grupo o ya no existe en Google Drive.'
        );
      }
      throw new GoogleWorkspaceError(
        'No se pudo consultar la configuración del grupo en Google Drive.',
        res.status
      );
    }

    const rawJson = (await res.json().catch(() => null)) as unknown;
    const parsed = parseAtrilSnapshotFromJson(rawJson);

    if (parsed.deleted) {
      throw new GroupDeletedError('El administrador eliminó este grupo.');
    }

    const result = {
      groupAccess: parsed.snapshot.groupAccess,
      ritmosOrder: parsed.snapshot.ritmosOrder,
    };
    configAccessMemoryCache.set(cleanId, {
      fetchedAt: Date.now(),
      ...result,
    });
    const prevSnap = snapshotMemoryCache.get(cleanId);
    snapshotMemoryCache.set(cleanId, {
      title: parsed.title || prevSnap?.title || 'Atril Repertorio.json',
      snapshot: parsed.snapshot,
      deletedSongsBackup: parsed.deletedSongsBackup ?? prevSnap?.deletedSongsBackup,
      fileType: parsed.fileType ?? prevSnap?.fileType ?? 'group',
      fetchedAt: Date.now(),
    });
    return result;
  })();

  inFlightConfigAccessReads.set(cleanId, fetchTask);
  try {
    return await fetchTask;
  } finally {
    if (inFlightConfigAccessReads.get(cleanId) === fetchTask) {
      inFlightConfigAccessReads.delete(cleanId);
    }
  }
}

/**
 * Updates groupAccess (joinedDevices, blockedDevices, members, ownerEmail) and ritmosOrder
 * inside the group's Drive JSON file while preserving all songs, repertoires, and backups.
 */
export async function saveGroupAccessConfigToSheet(
  accessToken: string,
  fileId: string,
  groupAccess: GroupAccessConfig,
  ritmosOrder: string[] = [...DEFAULT_RITMOS_ORDER]
): Promise<void> {
  const cleanId = fileId.trim();
  let cachedEntry = snapshotMemoryCache.get(cleanId);

  if (!cachedEntry) {
    const readRes = await googleFetch(
      `${DRIVE_FILES_API}/${encodeURIComponent(cleanId)}?alt=media`,
      accessToken
    );
    if (readRes.status === 401) {
      throw new GoogleWorkspaceError(
        'No se pudo respaldar el acceso en Google Drive en este momento.',
        401
      );
    }
    if (readRes.status === 404 || readRes.status === 410) {
      throw new GroupDeletedError('El administrador eliminó este grupo.');
    }
    if (readRes.ok) {
      const rawJson = (await readRes.json().catch(() => null)) as unknown;
      const parsed = parseAtrilSnapshotFromJson(rawJson);
      cachedEntry = {
        title: parsed.title || 'Atril Grupo.json',
        snapshot: parsed.snapshot,
        deletedSongsBackup: parsed.deletedSongsBackup,
        fileType: parsed.fileType ?? 'group',
        fetchedAt: Date.now(),
      };
    }
  }

  const baseSnapshot: AtrilRepertoireSnapshot = cachedEntry?.snapshot ?? {
    songs: [],
    repertorios: {},
    ritmosOrder,
  };
  const updatedSnapshot: AtrilRepertoireSnapshot = {
    ...baseSnapshot,
    ritmosOrder: ritmosOrder.length > 0 ? ritmosOrder : baseSnapshot.ritmosOrder,
    groupAccess,
  };

  const payload = buildAtrilDriveJsonPayload({
    id: cleanId,
    type: cachedEntry?.fileType ?? 'group',
    name: cachedEntry?.title ?? 'Atril Grupo.json',
    snapshot: updatedSnapshot,
    deletedSongsBackup: cachedEntry?.deletedSongsBackup,
  });

  const patchRes = await googleFetch(
    `${DRIVE_UPLOAD_API}/${encodeURIComponent(cleanId)}?uploadType=media&fields=id,name,modifiedTime`,
    accessToken,
    {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json; charset=UTF-8',
      },
      body: JSON.stringify(payload),
    }
  );

  if (!patchRes.ok) {
    if (patchRes.status === 401 || patchRes.status === 403) {
      throw new GoogleWorkspaceError(
        patchRes.status === 403
          ? 'Tu sesión de Google Drive expiró o perdió permisos de escritura (403). Reconecta tu cuenta para continuar.'
          : 'No se pudo respaldar el acceso en Google Drive en este momento (401).',
        patchRes.status
      );
    }
    if (patchRes.status === 404 || patchRes.status === 410) {
      throw new GroupDeletedError('El administrador eliminó este grupo.');
    }
    throw new GoogleWorkspaceError(
      'No se pudo respaldar el registro de integrantes en Google Drive.',
      patchRes.status
    );
  }

  configAccessMemoryCache.set(cleanId, {
    fetchedAt: Date.now(),
    groupAccess,
    ritmosOrder: updatedSnapshot.ritmosOrder,
  });
  snapshotMemoryCache.set(cleanId, {
    title: cachedEntry?.title ?? 'Atril Grupo.json',
    snapshot: updatedSnapshot,
    deletedSongsBackup: cachedEntry?.deletedSongsBackup,
    fileType: cachedEntry?.fileType ?? 'group',
    fetchedAt: Date.now(),
  });
}

type DirectPublicDriveFetchResult =
  | {
      kind: 'active';
      title: string;
      parsed: ReturnType<typeof parseAtrilSnapshotFromJson>;
    }
  | { kind: 'deleted'; reason: string }
  | { kind: 'forbidden'; reason: string }
  | { kind: 'rate_limited'; retryAfterMs?: number }
  | { kind: 'unavailable'; reason: string };

function throwHaltedError(entry: { status: 403 | 404; message: string }): never {
  if (entry.status === 404) {
    throw new GroupDeletedError(entry.message);
  }
  throw new GoogleWorkspaceError(entry.message, 403);
}

function getPublicDriveApiKey(): string {
  try {
    const viteKey = import.meta.env?.VITE_GOOGLE_API_KEY;
    if (typeof viteKey === 'string' && viteKey.trim()) {
      return viteKey.trim();
    }
  } catch {
    // ignore when import.meta.env is unavailable
  }
  try {
    const procEnv = (
      globalThis as { process?: { env?: Record<string, string | undefined> } }
    ).process?.env;
    const nodeKey = procEnv?.VITE_GOOGLE_API_KEY;
    if (typeof nodeKey === 'string' && nodeKey.trim()) {
      return nodeKey.trim();
    }
  } catch {
    // ignore
  }
  return '';
}

function extractDriveApiErrorMessage(rawBody: string): string {
  if (!rawBody) return '';
  try {
    const parsed = JSON.parse(rawBody) as {
      error?: { message?: unknown };
      message?: unknown;
    };
    if (typeof parsed?.error?.message === 'string' && parsed.error.message.trim()) {
      return parsed.error.message.trim();
    }
    if (typeof parsed?.message === 'string' && parsed.message.trim()) {
      return parsed.message.trim();
    }
  } catch {
    // non-JSON response body
  }
  return '';
}

type PublicDriveFileStatusResult =
  | { kind: 'active' }
  | { kind: 'deleted'; reason: string }
  | { kind: 'forbidden'; reason: string }
  | { kind: 'rate_limited'; retryAfterMs?: number }
  | { kind: 'unavailable'; reason: string };

export async function checkPublicDriveFileStatus(
  fileId: string,
  _cacheBust = false
): Promise<PublicDriveFileStatusResult> {
  const cleanId = fileId.trim();
  const driveViewUrl = buildDriveFileViewUrl(cleanId);
  const apiKey = getPublicDriveApiKey();

  if (!apiKey) {
    return {
      kind: 'unavailable',
      reason:
        'Falta configurar la variable de entorno VITE_GOOGLE_API_KEY para leer grupos públicos desde Google Drive.',
    };
  }

  const metadataUrl = `${DRIVE_FILES_API}/${encodeURIComponent(cleanId)}?fields=id,trashed&key=${encodeURIComponent(apiKey)}`;

  try {
    const res = await fetch(metadataUrl, {
      method: 'GET',
      mode: 'cors',
      redirect: 'follow',
      cache: 'no-store',
    });

    if (res.status === 429) {
      publicConsecutive429Count += 1;
      const backoffMs = compute429BackoffMs(
        publicConsecutive429Count,
        res.headers.get('Retry-After')
      );
      public429CooldownUntilMs = Date.now() + backoffMs;
      return { kind: 'rate_limited', retryAfterMs: backoffMs };
    }

    if (res.status === 404 || res.status === 410) {
      return {
        kind: 'deleted',
        reason: 'El director eliminó este grupo',
      };
    }

    const rawText = (await res.text().catch(() => '')).trim();

    if (res.status === 401 || res.status === 403) {
      const apiErrMsg = extractDriveApiErrorMessage(rawText);
      const isKeyConfigError =
        /api key|referer|referrer|blocked|disabled|has not been used/i.test(apiErrMsg);
      return {
        kind: 'forbidden',
        reason: isKeyConfigError
          ? `Google Drive API rechazó la clave VITE_GOOGLE_API_KEY (${apiErrMsg}).`
          : `No se puede acceder al archivo del grupo en Drive. Verifica que el permiso público ("Cualquier persona con el enlace" como Lector) esté activo: ${driveViewUrl}`,
      };
    }

    if (!res.ok) {
      return {
        kind: 'unavailable',
        reason: `No se pudo verificar el estado del grupo en Google Drive (HTTP ${res.status}).`,
      };
    }

    try {
      const meta = JSON.parse(rawText) as { id?: unknown; trashed?: unknown };
      if (meta?.trashed === true || typeof meta?.id !== 'string' || !meta.id.trim()) {
        return {
          kind: 'deleted',
          reason: 'El director eliminó este grupo',
        };
      }
      return { kind: 'active' };
    } catch {
      return {
        kind: 'unavailable',
        reason: 'La respuesta de metadatos de Google Drive no es válida.',
      };
    }
  } catch {
    return {
      kind: 'unavailable',
      reason: 'No se pudo conectar con Google Drive API para verificar el grupo.',
    };
  }
}

async function fetchPublicDriveGroupJson(
  fileId: string,
  _cacheBust: boolean
): Promise<DirectPublicDriveFetchResult> {
  const cleanId = fileId.trim();
  const driveViewUrl = buildDriveFileViewUrl(cleanId);
  const apiKey = getPublicDriveApiKey();

  if (!apiKey) {
    return {
      kind: 'unavailable',
      reason:
        'Falta configurar la variable de entorno VITE_GOOGLE_API_KEY para leer grupos públicos desde Google Drive.',
    };
  }

  // Always check id & trashed first so trashed/deleted files never load from media/cache.
  const statusCheck = await checkPublicDriveFileStatus(cleanId);
  if (statusCheck.kind !== 'active') {
    return statusCheck;
  }

  const url = `${DRIVE_FILES_API}/${encodeURIComponent(cleanId)}?alt=media&key=${encodeURIComponent(apiKey)}`;

  try {
    const res = await fetch(url, {
      method: 'GET',
      mode: 'cors',
      redirect: 'follow',
      cache: 'no-store',
    });

    if (res.status === 429) {
      publicConsecutive429Count += 1;
      const backoffMs = compute429BackoffMs(
        publicConsecutive429Count,
        res.headers.get('Retry-After')
      );
      public429CooldownUntilMs = Date.now() + backoffMs;
      return { kind: 'rate_limited', retryAfterMs: backoffMs };
    }

    const rawText = (await res.text().catch(() => '')).trim();

    if (res.status === 401 || res.status === 403) {
      const apiErrMsg = extractDriveApiErrorMessage(rawText);
      const isKeyConfigError =
        /api key|referer|referrer|blocked|disabled|has not been used/i.test(apiErrMsg);
      return {
        kind: 'forbidden',
        reason: isKeyConfigError
          ? `Google Drive API rechazó la clave VITE_GOOGLE_API_KEY (${apiErrMsg}).`
          : `No se puede acceder al archivo del grupo en Drive. Verifica que el permiso público ("Cualquier persona con el enlace" como Lector) esté activo: ${driveViewUrl}`,
      };
    }

    if (res.status === 404 || res.status === 410) {
      return {
        kind: 'deleted',
        reason: 'El director eliminó este grupo',
      };
    }

    if (!res.ok) {
      return {
        kind: 'unavailable',
        reason: `No se pudo leer el archivo JSON público del grupo en Google Drive (HTTP ${res.status}).`,
      };
    }

    if (rawText && (rawText.startsWith('{') || rawText.startsWith('['))) {
      try {
        const rawJson = JSON.parse(rawText) as unknown;
        if (rawJson && typeof rawJson === 'object' && !Array.isArray(rawJson)) {
          const parsed = parseAtrilSnapshotFromJson(rawJson);
          if (parsed.deleted) {
            return {
              kind: 'deleted',
              reason: 'El director eliminó este grupo',
            };
          }
          return {
            kind: 'active',
            title: parsed.title || 'Grupo Compartido - Atril',
            parsed,
          };
        }
      } catch {
        // Malformed or partial JSON
      }
    }

    return {
      kind: 'unavailable',
      reason: 'La respuesta de Google Drive no contiene un JSON válido del grupo.',
    };
  } catch {
    return {
      kind: 'unavailable',
      reason: 'No se pudo conectar con Google Drive API para leer el archivo público del grupo.',
    };
  }
}

async function fetchDriveGroupJsonWithOAuth(
  fileId: string,
  accessToken: string
): Promise<DirectPublicDriveFetchResult> {
  const cleanId = fileId.trim();
  try {
    const metaRes = await googleFetch(
      `${DRIVE_FILES_API}/${encodeURIComponent(cleanId)}?fields=id,trashed&supportsAllDrives=true`,
      accessToken
    );
    if (metaRes.status === 404 || metaRes.status === 410) {
      return { kind: 'deleted', reason: 'El director eliminó este grupo' };
    }
    if (metaRes.status === 401 || metaRes.status === 403) {
      return {
        kind: 'forbidden',
        reason: `Acceso denegado con token OAuth (${metaRes.status}).`,
      };
    }
    if (!metaRes.ok) {
      return {
        kind: 'unavailable',
        reason: `No se pudo verificar el grupo con OAuth (HTTP ${metaRes.status}).`,
      };
    }
    const meta = (await metaRes.json().catch(() => null)) as {
      id?: unknown;
      trashed?: unknown;
    } | null;
    if (meta?.trashed === true || typeof meta?.id !== 'string' || !meta.id.trim()) {
      return { kind: 'deleted', reason: 'El director eliminó este grupo' };
    }

    const mediaRes = await googleFetch(
      `${DRIVE_FILES_API}/${encodeURIComponent(cleanId)}?alt=media&supportsAllDrives=true`,
      accessToken
    );
    if (mediaRes.status === 404 || mediaRes.status === 410) {
      return { kind: 'deleted', reason: 'El director eliminó este grupo' };
    }
    if (mediaRes.status === 401 || mediaRes.status === 403) {
      return {
        kind: 'forbidden',
        reason: `Acceso denegado al leer contenido con OAuth (${mediaRes.status}).`,
      };
    }
    if (!mediaRes.ok) {
      return {
        kind: 'unavailable',
        reason: `No se pudo leer el contenido del grupo con OAuth (HTTP ${mediaRes.status}).`,
      };
    }
    const rawText = (await mediaRes.text().catch(() => '')).trim();
    if (rawText && (rawText.startsWith('{') || rawText.startsWith('['))) {
      const rawJson = JSON.parse(rawText) as unknown;
      if (rawJson && typeof rawJson === 'object' && !Array.isArray(rawJson)) {
        const parsed = parseAtrilSnapshotFromJson(rawJson);
        if (parsed.deleted) {
          return { kind: 'deleted', reason: 'El director eliminó este grupo' };
        }
        return {
          kind: 'active',
          title: parsed.title || 'Grupo Compartido - Atril',
          parsed,
        };
      }
    }
    return {
      kind: 'unavailable',
      reason: 'La respuesta de Google Drive no contiene un JSON válido del grupo.',
    };
  } catch (err) {
    if (err instanceof GoogleWorkspaceError && err.status === 429) {
      return { kind: 'rate_limited', retryAfterMs: err.retryAfterMs };
    }
    return {
      kind: 'unavailable',
      reason: 'No se pudo conectar con Google Drive API para leer el archivo del grupo.',
    };
  }
}

export async function loadPublicGroupSpreadsheet(
  fileId: string,
  accessToken?: string | null,
  options?: {
    forceRefresh?: boolean;
    skipTitleProbe?: boolean;
    minIntervalMs?: number;
    preferPublicFirst?: boolean;
    preferOwnerFirst?: boolean;
    clearErrorHalt?: boolean;
  }
): Promise<{ title: string; snapshot: AtrilRepertoireSnapshot }> {
  const cleanId = fileId.trim();
  if (options?.clearErrorHalt) {
    haltedPublicGroupErrors.delete(cleanId);
  }

  const halted = haltedPublicGroupErrors.get(cleanId);
  if (halted) {
    throwHaltedError(halted);
  }

  const cached = publicGroupMemoryCache.get(cleanId);
  const ageMs = cached ? Date.now() - cached.fetchedAt : Infinity;

  if (cached) {
    if (!options?.forceRefresh && ageMs <= DEFAULT_SNAPSHOT_CACHE_TTL_MS) {
      return { title: cached.title, snapshot: cached.snapshot };
    }
    if (options?.minIntervalMs && options.minIntervalMs > 0 && ageMs < options.minIntervalMs) {
      return { title: cached.title, snapshot: cached.snapshot };
    }
  }

  const existingInFlight = inFlightPublicGroupReads.get(cleanId);
  if (existingInFlight) {
    return existingInFlight;
  }

  const fetchTask = (async (): Promise<{
    title: string;
    snapshot: AtrilRepertoireSnapshot;
  }> => {
    const remainingPublicCooldown = public429CooldownUntilMs - Date.now();
    if (remainingPublicCooldown > 0) {
      const secs = Math.max(1, Math.ceil(remainingPublicCooldown / 1000));
      throw new GoogleWorkspaceError(
        `Límite temporal de consultas públicas (429). Reintentando en ${secs}s.`,
        429,
        remainingPublicCooldown
      );
    }

    const cacheBust = Boolean(options?.forceRefresh);

    let directRes = await fetchPublicDriveGroupJson(cleanId, cacheBust);

    // Fallback to guest's OAuth token when public API-key read hits 403 or CORS/network error
    if (
      (directRes.kind === 'forbidden' || directRes.kind === 'unavailable') &&
      isUsableBearerToken(accessToken)
    ) {
      const oauthRes = await fetchDriveGroupJsonWithOAuth(cleanId, accessToken!);
      if (oauthRes.kind === 'active' || oauthRes.kind === 'deleted' || oauthRes.kind === 'rate_limited') {
        directRes = oauthRes;
      }
    }

    if (directRes.kind === 'rate_limited') {
      const waitMs = directRes.retryAfterMs ?? getSheetsRateLimitState().remainingMs;
      const secs = Math.max(1, Math.ceil(waitMs / 1000));
      throw new GoogleWorkspaceError(
        `Límite temporal de consultas públicas (429). Pausando ${secs}s.`,
        429,
        waitMs
      );
    }

    if (directRes.kind === 'deleted') {
      publicGroupMemoryCache.delete(cleanId);
      const errEntry = { status: 404 as const, message: directRes.reason };
      haltedPublicGroupErrors.set(cleanId, errEntry);
      throwHaltedError(errEntry);
    }

    if (directRes.kind === 'active') {
      publicConsecutive429Count = 0;
      public429CooldownUntilMs = 0;
      haltedPublicGroupErrors.delete(cleanId);
      const result = {
        title: directRes.title,
        snapshot: directRes.parsed.snapshot,
      };
      publicGroupMemoryCache.set(cleanId, {
        ...result,
        deletedSongsBackup: directRes.parsed.deletedSongsBackup,
        fileType: directRes.parsed.fileType ?? 'group',
        fetchedAt: Date.now(),
      });
      return result;
    }

    const driveViewUrl = buildDriveFileViewUrl(cleanId);

    if (directRes.kind === 'forbidden') {
      console.error('[ATRIL Drive Público] Acceso denegado (403) al archivo del grupo:', {
        fileId: cleanId,
        driveUrl: driveViewUrl,
        reason: directRes.reason,
      });
      haltedPublicGroupErrors.set(cleanId, { status: 403, message: directRes.reason });
      throw new GoogleWorkspaceError(directRes.reason, 403);
    }

    console.error('[ATRIL Drive Público] Lectura directa temporalmente no disponible:', {
      fileId: cleanId,
      driveUrl: driveViewUrl,
      reason: directRes.reason,
    });
    throw new GoogleWorkspaceError(directRes.reason, 502);
  })();

  inFlightPublicGroupReads.set(cleanId, fetchTask);
  try {
    return await fetchTask;
  } finally {
    if (inFlightPublicGroupReads.get(cleanId) === fetchTask) {
      inFlightPublicGroupReads.delete(cleanId);
    }
  }
}

const DRIVE_ATTENDANCE_SENT_PREFIX = 'atril_drive_att_sent_v1:';
const DRIVE_ATTENDANCE_FILE_ID_PREFIX = 'atril_drive_att_file_v1:';
const sentDriveAttendanceMemory = new Map<string, string>();
const cachedDriveAttendanceFileIdMemory = new Map<string, string>();
const firstDriveAttendanceJoinedMemory = new Map<string, string>();

export function resetDriveAttendanceCacheForTests(): void {
  sentDriveAttendanceMemory.clear();
  cachedDriveAttendanceFileIdMemory.clear();
  firstDriveAttendanceJoinedMemory.clear();
  inFlightAttendanceFolders.clear();
  resolvedAttendanceFolderMemory.clear();
  skippedAttendanceFolderTrashIds.clear();
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(SKIPPED_ATTENDANCE_FOLDER_TRASH_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

export function clearLocalDriveAttendanceStateForFolder(attendanceFolderId?: string | null): void {
  const folderId = (attendanceFolderId || '').trim();
  if (!folderId) return;
  const matchToken = `${folderId}:`;
  for (const key of Array.from(sentDriveAttendanceMemory.keys())) {
    if (key.startsWith(matchToken)) sentDriveAttendanceMemory.delete(key);
  }
  for (const key of Array.from(cachedDriveAttendanceFileIdMemory.keys())) {
    if (key.startsWith(matchToken)) cachedDriveAttendanceFileIdMemory.delete(key);
  }
  for (const key of Array.from(firstDriveAttendanceJoinedMemory.keys())) {
    if (key.startsWith(matchToken)) firstDriveAttendanceJoinedMemory.delete(key);
  }
  for (const [k, v] of resolvedAttendanceFolderMemory.entries()) {
    if (v === folderId) resolvedAttendanceFolderMemory.delete(k);
  }
  try {
    if (typeof localStorage !== 'undefined') {
      const toRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith(`${DRIVE_ATTENDANCE_FILE_ID_PREFIX}${matchToken}`)) {
          toRemove.push(k);
        }
      }
      for (const k of toRemove) localStorage.removeItem(k);
    }
    if (typeof sessionStorage !== 'undefined') {
      const toRemove: string[] = [];
      for (let i = 0; i < sessionStorage.length; i++) {
        const k = sessionStorage.key(i);
        if (k && k.startsWith(`${DRIVE_ATTENDANCE_SENT_PREFIX}${matchToken}`)) {
          toRemove.push(k);
        }
      }
      for (const k of toRemove) sessionStorage.removeItem(k);
    }
  } catch {
    // ignore storage access errors
  }
}

function readAttendanceMetaFromDescription(rawDesc?: string | null): {
  name?: string;
  browser?: string;
  email?: string;
  status?: 'pending' | 'approved';
  joinedAt?: string;
  lastSeenAt?: string;
} | null {
  if (typeof rawDesc !== 'string' || !rawDesc.startsWith('ATRIL_ATT:')) {
    return null;
  }
  try {
    const parsed = JSON.parse(rawDesc.slice('ATRIL_ATT:'.length)) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return null;
    const rawStatus =
      parsed.s === 'approved' || parsed.s === 'pending' ? parsed.s : undefined;
    return {
      name: typeof parsed.n === 'string' ? parsed.n : undefined,
      browser: typeof parsed.b === 'string' ? parsed.b : undefined,
      email: typeof parsed.e === 'string' ? parsed.e : undefined,
      ...(rawStatus ? { status: rawStatus } : {}),
      joinedAt: typeof parsed.j === 'string' ? parsed.j : undefined,
      lastSeenAt: typeof parsed.l === 'string' ? parsed.l : undefined,
    };
  } catch {
    return null;
  }
}

export async function registerGuestDriveAttendance(params: {
  accessToken: string;
  attendanceFolderId: string;
  deviceId: string;
  name?: string | null;
  email?: string | null;
  status?: 'pending' | 'approved';
  userAgent?: string;
  forceRefresh?: boolean;
}): Promise<GroupDeviceEntry | null> {
  const folderId = params.attendanceFolderId.trim();
  const cleanDevId = params.deviceId.trim().toUpperCase();
  if (!folderId || !cleanDevId || !isUsableBearerToken(params.accessToken)) {
    return null;
  }

  const label = resolveGuestDisplayLabel(params.name, params.userAgent);
  const cleanEmail = (params.email || '').trim().toLowerCase() || undefined;
  const resolvedStatus = params.status === 'approved' ? 'approved' : 'pending';
  const dedupeKey = `${folderId}:${cleanDevId}`;
  const dedupeSignature = `${label.name}|${label.browser}|${cleanEmail || ''}|${resolvedStatus}`;

  if (!params.forceRefresh) {
    if (sentDriveAttendanceMemory.get(dedupeKey) === dedupeSignature) {
      return null;
    }
    try {
      if (
        typeof sessionStorage !== 'undefined' &&
        sessionStorage.getItem(`${DRIVE_ATTENDANCE_SENT_PREFIX}${dedupeKey}`) === dedupeSignature
      ) {
        sentDriveAttendanceMemory.set(dedupeKey, dedupeSignature);
        return null;
      }
    } catch {
      // ignore storage errors
    }
  }

  const nowIso = new Date().toISOString();
  const joinedAt = firstDriveAttendanceJoinedMemory.get(dedupeKey) || nowIso;
  firstDriveAttendanceJoinedMemory.set(dedupeKey, joinedAt);

  const fileName = `${cleanDevId}.json`;
  const fileCacheKey = `${DRIVE_ATTENDANCE_FILE_ID_PREFIX}${dedupeKey}`;

  let existingFileId = cachedDriveAttendanceFileIdMemory.get(dedupeKey) || '';
  if (!existingFileId) {
    try {
      if (typeof localStorage !== 'undefined') {
        existingFileId = (localStorage.getItem(fileCacheKey) || '').trim();
      }
    } catch {
      // ignore
    }
  }

  if (!existingFileId) {
    const query = encodeURIComponent(
      `'${folderId}' in parents and name = '${fileName}' and trashed = false`
    );
    const searchRes = await googleFetch(
      `${DRIVE_FILES_API}?q=${query}&fields=files(id,name,createdTime,description)&supportsAllDrives=true&includeItemsFromAllDrives=true`,
      params.accessToken
    );
    if (searchRes.status === 401) {
      const errText = await searchRes.text().catch(() => '');
      console.error('[ATRIL Asistencia Drive] Sesión expirada al buscar archivo de asistencia:', {
        status: searchRes.status,
        attendanceFolderId: folderId,
        fileName,
        error: errText,
      });
      throw new GoogleWorkspaceError(
        `Tu sesión de Google expiró (401) al registrar asistencia en la carpeta ${folderId}.`,
        401
      );
    }
    if (searchRes.status === 403) {
      // With drive.file scope, guests often cannot list files inside another user's public folder;
      // proceed directly to POST multipart create inside parents: [folderId].
      const errText = await searchRes.text().catch(() => '');
      console.warn('[ATRIL Asistencia Drive] No se pudo listar la carpeta antes de crear; se intentará crear directamente:', {
        status: searchRes.status,
        attendanceFolderId: folderId,
        fileName,
        error: errText || searchRes.statusText,
      });
    } else if (searchRes.ok) {
      const searchData = (await searchRes.json().catch(() => null)) as {
        files?: Array<{ id?: string; createdTime?: string; description?: string }>;
      } | null;
      const hit = searchData?.files?.find((f) => typeof f.id === 'string' && f.id.trim());
      if (hit?.id) {
        existingFileId = hit.id.trim();
        const descMeta = readAttendanceMetaFromDescription(hit.description);
        if (descMeta?.joinedAt) {
          firstDriveAttendanceJoinedMemory.set(dedupeKey, descMeta.joinedAt);
        } else if (hit.createdTime) {
          firstDriveAttendanceJoinedMemory.set(dedupeKey, hit.createdTime);
        }
      }
    } else {
      const errText = await searchRes.text().catch(() => '');
      console.error('[ATRIL Asistencia Drive] Error al buscar archivo de asistencia en la carpeta:', {
        status: searchRes.status,
        attendanceFolderId: folderId,
        fileName,
        error: errText || searchRes.statusText,
      });
    }
  }

  const effectiveJoinedAt = firstDriveAttendanceJoinedMemory.get(dedupeKey) || joinedAt;
  const entry: GroupDeviceEntry = {
    deviceId: cleanDevId,
    name: label.name,
    browser: label.browser,
    ...(cleanEmail ? { email: cleanEmail } : {}),
    status: resolvedStatus,
    joinedAt: effectiveJoinedAt,
    lastSeenAt: nowIso,
  };

  const compactDescription = `ATRIL_ATT:${JSON.stringify({
    n: entry.name,
    b: entry.browser,
    ...(entry.email ? { e: entry.email } : {}),
    s: resolvedStatus,
    j: entry.joinedAt,
    l: entry.lastSeenAt,
  })}`.slice(0, 900);

  const jsonContent = JSON.stringify(entry);

  const persistFileId = (fid: string) => {
    cachedDriveAttendanceFileIdMemory.set(dedupeKey, fid);
    sentDriveAttendanceMemory.set(dedupeKey, dedupeSignature);
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(fileCacheKey, fid);
      }
      if (typeof sessionStorage !== 'undefined') {
        sessionStorage.setItem(`${DRIVE_ATTENDANCE_SENT_PREFIX}${dedupeKey}`, dedupeSignature);
      }
    } catch {
      // ignore storage errors
    }
  };

  if (existingFileId) {
    const { boundary, body } = buildMultipartBody(
      {
        name: fileName,
        mimeType: 'application/json',
        description: compactDescription,
      },
      jsonContent
    );
    const patchRes = await googleFetch(
      `${DRIVE_UPLOAD_API}/${encodeURIComponent(existingFileId)}?uploadType=multipart&fields=id,name`,
      params.accessToken,
      {
        method: 'PATCH',
        headers: {
          'Content-Type': `multipart/related; boundary=${boundary}`,
        },
        body,
      }
    );
    if (patchRes.ok) {
      persistFileId(existingFileId);
      return entry;
    }
    if (patchRes.status === 401) {
      const errText = await patchRes.text().catch(() => '');
      console.error('[ATRIL Asistencia Drive] Sesión expirada al actualizar archivo de asistencia:', {
        status: patchRes.status,
        attendanceFolderId: folderId,
        fileId: existingFileId,
        fileName,
        error: errText,
      });
      throw new GoogleWorkspaceError(
        'Tu sesión de Google expiró al actualizar tu registro en el grupo.',
        401
      );
    }
    if (patchRes.status !== 404) {
      const errText = await patchRes.text().catch(() => '');
      console.error('[ATRIL Asistencia Drive] Error al actualizar archivo de asistencia; se intentará recrear:', {
        status: patchRes.status,
        attendanceFolderId: folderId,
        fileId: existingFileId,
        fileName,
        error: errText || patchRes.statusText,
      });
    }
    // File may have been deleted/unlinked by the director -> clear stale cache and recreate if permitted
    cachedDriveAttendanceFileIdMemory.delete(dedupeKey);
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem(fileCacheKey);
      }
    } catch {
      // ignore
    }
  }

  const { boundary, body } = buildMultipartBody(
    {
      name: fileName,
      mimeType: 'application/json',
      parents: [folderId],
      description: compactDescription,
      appProperties: {
        atrilFormat: 'attendance-v1',
        atrilType: 'group-attendance-entry',
      },
    },
    jsonContent
  );

  const createRes = await googleFetch(
    `${DRIVE_UPLOAD_API}?uploadType=multipart&fields=id,name&supportsAllDrives=true`,
    params.accessToken,
    {
      method: 'POST',
      headers: {
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body,
    }
  );
  if (!createRes.ok) {
    const errText = await createRes.text().catch(() => '');
    const apiErrMsg = extractDriveApiErrorMessage(errText);
    console.error('[ATRIL Asistencia Drive] Error de Drive API al crear archivo de asistencia:', {
      status: createRes.status,
      attendanceFolderId: folderId,
      fileName,
      error: apiErrMsg || errText || createRes.statusText,
    });
    throw new GoogleWorkspaceError(
      `No se pudo crear tu solicitud en la carpeta de asistencia (${createRes.status}${apiErrMsg ? `: ${apiErrMsg}` : ''}).`,
      createRes.status
    );
  }
  const created = (await createRes.json().catch(() => null)) as { id?: string } | null;
  if (created?.id) {
    persistFileId(created.id.trim());
  } else {
    console.error('[ATRIL Asistencia Drive] Drive API devolvió éxito sin ID al crear archivo de asistencia:', {
      attendanceFolderId: folderId,
      fileName,
      created,
    });
  }
  return entry;
}

export async function listGroupAttendanceFolderEntries(
  accessToken: string | null | undefined,
  attendanceFolderId: string
): Promise<GroupDeviceEntry[]> {
  const folderId = attendanceFolderId.trim();
  if (!folderId) return [];

  const apiKey = getPublicDriveApiKey();
  const hasToken = isUsableBearerToken(accessToken);

  if (!apiKey && !hasToken) {
    throw new GoogleWorkspaceError(
      'Falta iniciar sesión con Google o configurar VITE_GOOGLE_API_KEY para leer la carpeta de asistencia.',
      400
    );
  }

  const query = encodeURIComponent(`'${folderId}' in parents and trashed = false`);
  const listBaseUrl = `${DRIVE_FILES_API}?q=${query}&fields=files(id,name,mimeType,createdTime,modifiedTime,description,trashed)&supportsAllDrives=true&includeItemsFromAllDrives=true`;

  const fetchListWithApiKey = () =>
    fetch(`${listBaseUrl}&key=${encodeURIComponent(apiKey)}`, {
      method: 'GET',
      mode: 'cors',
      redirect: 'follow',
      cache: 'no-store',
    });

  let res: Response | null = null;
  let usedOAuthForList = false;

  if (hasToken) {
    try {
      const oauthRes = await googleFetch(listBaseUrl, accessToken!);
      if (oauthRes.ok) {
        res = oauthRes;
        usedOAuthForList = true;
      } else if (apiKey && (oauthRes.status === 401 || oauthRes.status === 403)) {
        res = await fetchListWithApiKey();
      } else {
        res = oauthRes;
        usedOAuthForList = true;
      }
    } catch {
      if (apiKey) {
        res = await fetchListWithApiKey();
      } else {
        return [];
      }
    }
  } else if (apiKey) {
    try {
      res = await fetchListWithApiKey();
    } catch {
      return [];
    }
  }

  if (!res) return [];

  if (res.status === 401 || res.status === 403) {
    const errText = await res.text().catch(() => '');
    const apiErrMsg = extractDriveApiErrorMessage(errText);
    console.error('[ATRIL Asistencia Drive] Acceso denegado al listar carpeta de asistencia:', {
      status: res.status,
      attendanceFolderId: folderId,
      usedApiKey: !usedOAuthForList,
      error: apiErrMsg || errText || res.statusText,
    });
    throw new GoogleWorkspaceError(
      usedOAuthForList
        ? `Permiso denegado al listar la carpeta de asistencia (${res.status}).`
        : `No se pudo leer la carpeta pública de asistencia (${res.status}${apiErrMsg ? `: ${apiErrMsg}` : ''}).`,
      res.status
    );
  }
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    const apiErrMsg = extractDriveApiErrorMessage(errText);
    console.error('[ATRIL Asistencia Drive] Error al listar carpeta de asistencia:', {
      status: res.status,
      attendanceFolderId: folderId,
      usedApiKey: !usedOAuthForList,
      error: apiErrMsg || errText || res.statusText,
    });
    throw new GoogleWorkspaceError(
      `Error ${res.status} al leer la carpeta de asistencia (${folderId})${apiErrMsg ? `: ${apiErrMsg}` : '.'}`,
      res.status
    );
  }

  const data = (await res.json().catch(() => null)) as {
    files?: Array<{
      id?: string;
      name?: string;
      mimeType?: string;
      createdTime?: string;
      modifiedTime?: string;
      description?: string;
      trashed?: boolean;
    }>;
  } | null;

  const files = (data?.files ?? []).filter(
    (f) =>
      Boolean(f.id) &&
      !f.trashed &&
      f.mimeType !== 'application/vnd.google-apps.folder'
  );
  const rawEntries: GroupDeviceEntry[] = [];

  for (const file of files) {
    const fileId = (file.id || '').trim();
    if (!fileId) continue;

    const cleanFileName = (file.name || '').trim();
    const idFromName = cleanFileName.replace(/\.(json|txt)$/i, '').trim().toUpperCase();
    const descMeta = readAttendanceMetaFromDescription(file.description);

    let mediaJson: Partial<GroupDeviceEntry> | null = null;
    const mediaBaseUrl = `${DRIVE_FILES_API}/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`;
    let mediaRes: Response | null = null;

    if (hasToken) {
      try {
        const oauthMedia = await googleFetch(mediaBaseUrl, accessToken!);
        if (oauthMedia.ok) {
          mediaRes = oauthMedia;
        }
      } catch {
        // Ignore per-file 403/CORS/network errors and fall back to API key or metadata
      }
    }

    if (!mediaRes && apiKey) {
      try {
        const keyMedia = await fetch(`${mediaBaseUrl}&key=${encodeURIComponent(apiKey)}`, {
          method: 'GET',
          mode: 'cors',
          redirect: 'follow',
          cache: 'no-store',
        });
        if (keyMedia.ok) {
          mediaRes = keyMedia;
        }
      } catch {
        // Ignore per-file 403/CORS/network errors and fall back to metadata/description
      }
    }

    if (mediaRes) {
      try {
        const rawText = (await mediaRes.text().catch(() => '')).trim();
        if (rawText.startsWith('{')) {
          const parsed = JSON.parse(rawText) as Partial<GroupDeviceEntry> | null;
          if (parsed && typeof parsed === 'object') {
            mediaJson = parsed;
          }
        }
      } catch {
        // Fallback gracefully to Drive metadata / description when JSON cannot be parsed
      }
    }

    const deviceId = (
      (typeof mediaJson?.deviceId === 'string' && mediaJson.deviceId.trim()) ||
      idFromName ||
      fileId
    )
      .trim()
      .toUpperCase();
    if (!deviceId) continue;

    const joinedAt =
      (typeof mediaJson?.joinedAt === 'string' && mediaJson.joinedAt.trim()) ||
      descMeta?.joinedAt ||
      file.createdTime ||
      file.modifiedTime ||
      new Date().toISOString();
    const lastSeenAt =
      (typeof mediaJson?.lastSeenAt === 'string' && mediaJson.lastSeenAt.trim()) ||
      descMeta?.lastSeenAt ||
      file.modifiedTime ||
      file.createdTime ||
      joinedAt;

    const rawName =
      (typeof mediaJson?.name === 'string' && mediaJson.name.trim()) ||
      descMeta?.name ||
      (cleanFileName && !/^DEV-/i.test(cleanFileName)
        ? cleanFileName.replace(/\.(json|txt)$/i, '').trim()
        : '');
    const rawBrowser =
      (typeof mediaJson?.browser === 'string' && mediaJson.browser.trim()) ||
      descMeta?.browser ||
      undefined;
    const rawEmail =
      (typeof mediaJson?.email === 'string' && mediaJson.email.trim()) ||
      descMeta?.email ||
      undefined;
    const rawStatus =
      mediaJson?.status === 'approved' || mediaJson?.status === 'pending'
        ? mediaJson.status
        : descMeta?.status;

    rawEntries.push({
      deviceId,
      name:
        rawName && !/^DEV-/i.test(rawName)
          ? rawName
          : rawBrowser || (rawEmail ? rawEmail.split('@')[0] : '') || 'Integrante',
      ...(rawBrowser ? { browser: rawBrowser } : {}),
      ...(rawEmail ? { email: rawEmail } : {}),
      ...(rawStatus ? { status: rawStatus } : {}),
      joinedAt,
      lastSeenAt,
    });
  }

  return normalizeDeviceEntryList(rawEntries);
}

