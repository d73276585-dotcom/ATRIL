import type {
  AtrilDeletedSongBackup,
  AtrilRepertoireSnapshot,
  GroupAccessConfig,
  GroupAccessLogFile,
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
  getFriendlyDeviceLabel,
} from '../utils/activation';
import { sortSongsCorrelative } from '../utils/correlativeOrder';

const DRIVE_FILES_API = 'https://www.googleapis.com/drive/v3/files';
const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3/files';
const DRIVE_FOLDER_MIME = 'application/vnd.google-apps.folder';

const PERSONAL_FILE_TITLE = 'Mi Repertorio - Atril.json';
const PERSONAL_LEGACY_TITLE = 'Mi Repertorio - Atril';
const DEFAULT_SNAPSHOT_CACHE_TTL_MS = 25_000;
const DRIVE_MIN_SPACING_MS = 120;
const BASE_429_BACKOFF_MS = 4_000;
const MAX_429_BACKOFF_MS = 60_000;
const MAX_DELETED_SONGS_BACKUP = 200;
const MAX_ACCESS_LOG_JOINS = 500;
const ATTENDANCE_SENT_STORAGE_PREFIX = 'atril_attendance_sent_v1:';

export function buildDriveFileViewUrl(fileId: string): string {
  return `https://drive.google.com/file/d/${encodeURIComponent(fileId.trim())}/view`;
}

export interface DriveSheetSummary {
  id: string;
  name: string;
  webViewLink?: string;
  attendanceFolderId?: string;
  accessLogFileId?: string;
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
  attendanceFolderId?: string;
  accessLogFileId?: string;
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
const sentAttendanceMemory = new Map<string, string>();

export function resetAttendanceRegistrationCacheForTests(): void {
  sentAttendanceMemory.clear();
}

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
  sentAttendanceMemory.clear();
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
    const cleanName =
      typeof rec.name === 'string' && rec.name.trim()
        ? formatShortPersonName(rec.name.trim()) || rec.name.trim()
        : 'Integrante';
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
    const prev = map.get(cleanId);
    if (!prev) {
      map.set(cleanId, {
        deviceId: cleanId,
        name: cleanName,
        ...(cleanEmail ? { email: cleanEmail } : {}),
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
      map.set(cleanId, {
        deviceId: cleanId,
        name: resolvedName,
        ...((cleanEmail || prev.email) ? { email: cleanEmail || prev.email } : {}),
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
  const topBlocked = normalizeDeviceEntryList(topLevel?.blockedDevices);

  if (!raw || typeof raw !== 'object') {
    if (
      !hasTopDeleted &&
      !topAttendanceFolderId &&
      !topAccessLogId &&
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
  const topBlockedDevices = normalizeDeviceEntryList(obj.blockedDevices);

  const groupAccess = normalizeGroupAccess(obj.groupAccess, {
    deleted: topDeleted,
    status: topStatus,
    deletedAt: topDeletedAt,
    attendanceFolderId: topAttendanceFolderId,
    accessLogFileId: topAccessLogFileId,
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

export function buildGroupAttendanceFolderName(groupTitle: string): string {
  const cleanName = formatGroupDisplayName(groupTitle) || 'MI BANDA';
  return `Asistencia: ${cleanName}`;
}

export function buildGroupAccessLogFileName(groupTitle: string): string {
  const cleanName = formatGroupDisplayName(groupTitle) || 'MI BANDA';
  return `Accesos: ${cleanName}.json`;
}

export function parseGroupAccessLogJson(rawJson: unknown): GroupAccessLogFile {
  if (!rawJson || typeof rawJson !== 'object') {
    return { joins: [] };
  }
  const obj = rawJson as { joins?: unknown; joinedDevices?: unknown };
  const rawList = Array.isArray(obj.joins)
    ? obj.joins
    : Array.isArray(obj.joinedDevices)
      ? obj.joinedDevices
      : [];
  const joins = normalizeDeviceEntryList(rawList)
    .sort((a, b) => (b.lastSeenAt || '').localeCompare(a.lastSeenAt || ''))
    .slice(0, MAX_ACCESS_LOG_JOINS);
  return { joins };
}

export function upsertGroupAccessLogJoin(
  existingJoins: ReadonlyArray<GroupDeviceEntry>,
  incoming: GroupDeviceEntry
): GroupDeviceEntry[] {
  const normId = incoming.deviceId.trim().toUpperCase();
  if (!normId) return [...existingJoins];
  const nowIso = new Date().toISOString();
  const cleanName =
    formatShortPersonName(incoming.name || '') || incoming.name?.trim() || 'Integrante';
  const cleanEmail = incoming.email?.trim().toLowerCase() || undefined;
  const incomingJoinedAt = incoming.joinedAt?.trim() || nowIso;
  const incomingLastSeenAt = incoming.lastSeenAt?.trim() || nowIso;

  const map = new Map<string, GroupDeviceEntry>();
  for (const item of normalizeDeviceEntryList(existingJoins)) {
    map.set(item.deviceId, item);
  }
  const prev = map.get(normId);
  if (!prev) {
    map.set(normId, {
      deviceId: normId,
      name: cleanName,
      ...(cleanEmail ? { email: cleanEmail } : {}),
      joinedAt: incomingJoinedAt,
      lastSeenAt: incomingLastSeenAt,
    });
  } else {
    map.set(normId, {
      deviceId: normId,
      name: cleanName !== 'Integrante' ? cleanName : prev.name,
      ...((cleanEmail || prev.email) ? { email: cleanEmail || prev.email } : {}),
      joinedAt: prev.joinedAt && prev.joinedAt <= incomingJoinedAt ? prev.joinedAt : incomingJoinedAt,
      lastSeenAt:
        prev.lastSeenAt && prev.lastSeenAt >= incomingLastSeenAt
          ? prev.lastSeenAt
          : incomingLastSeenAt,
    });
  }

  return Array.from(map.values())
    .sort((a, b) => (b.lastSeenAt || '').localeCompare(a.lastSeenAt || ''))
    .slice(0, MAX_ACCESS_LOG_JOINS);
}

async function grantAnyoneWriterPermission(
  accessToken: string,
  fileId: string
): Promise<void> {
  const cleanId = encodeURIComponent(fileId.trim());
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await googleFetch(`${DRIVE_FILES_API}/${cleanId}/permissions`, accessToken, {
        method: 'POST',
        body: JSON.stringify({
          role: 'writer',
          type: 'anyone',
        }),
      });
      if (res.ok) return;
      if (res.status === 401 || res.status === 403 || res.status === 429) {
        break;
      }
    } catch (err) {
      if (err instanceof GoogleWorkspaceError && (err.status === 401 || err.status === 429)) {
        throw err;
      }
    }
    if (attempt === 0) {
      await sleepMs(250);
    }
  }
}

export async function createGroupAttendanceFolder(
  accessToken: string,
  groupTitle: string
): Promise<string> {
  const folderName = buildGroupAttendanceFolderName(groupTitle);
  const createRes = await googleFetch(`${DRIVE_FILES_API}?fields=id,name`, accessToken, {
    method: 'POST',
    body: JSON.stringify({
      name: folderName,
      mimeType: DRIVE_FOLDER_MIME,
      appProperties: {
        atrilFormat: 'attendance-folder-v1',
        atrilType: 'group-attendance-folder',
      },
    }),
  });

  if (!createRes.ok) {
    const errText = await createRes.text().catch(() => '');
    throw new GoogleWorkspaceError(
      `No se pudo crear la carpeta ${folderName} en Google Drive: ${errText}`,
      createRes.status
    );
  }

  const created = (await createRes.json()) as { id?: string };
  const folderId = typeof created?.id === 'string' ? created.id.trim() : '';
  if (!folderId) {
    throw new GoogleWorkspaceError(
      `Google Drive no devolvió un ID válido para ${folderName}.`,
      500
    );
  }

  await grantAnyoneWriterPermission(accessToken, folderId).catch((err) => {
    if (err instanceof GoogleWorkspaceError && (err.status === 401 || err.status === 429)) {
      throw err;
    }
    console.error('[ATRIL Drive] No se pudo asignar permiso público anyone/writer a Asistencia:', {
      attendanceFolderId: folderId,
      name: folderName,
      error: err,
    });
  });

  return folderId;
}

export async function ensureGroupAttendanceFolder(
  accessToken: string,
  groupFileId: string,
  groupTitle: string,
  currentGroupAccess?: GroupAccessConfig,
  ritmosOrder: string[] = [...DEFAULT_RITMOS_ORDER]
): Promise<string> {
  const existingId = currentGroupAccess?.attendanceFolderId?.trim();
  if (existingId) {
    return existingId;
  }
  const newFolderId = await createGroupAttendanceFolder(accessToken, groupTitle);
  const nextAccess: GroupAccessConfig = {
    ...(currentGroupAccess ?? {
      restrictedToMembers: false,
      members: [],
      blockedEmails: [],
      joinedDevices: [],
      blockedDevices: [],
    }),
    attendanceFolderId: newFolderId,
    blockedDevices: currentGroupAccess?.blockedDevices ?? [],
  };
  await saveGroupAccessConfigToSheet(accessToken, groupFileId, nextAccess, ritmosOrder);
  return newFolderId;
}

export async function createGroupAccessLogFile(
  accessToken: string,
  groupTitle: string
): Promise<string> {
  const accessLogFileName = buildGroupAccessLogFileName(groupTitle);
  const initialLog: GroupAccessLogFile = { joins: [] };
  const { boundary, body } = buildMultipartBody(
    {
      name: accessLogFileName,
      mimeType: 'application/json',
      appProperties: {
        atrilFormat: 'access-log-v1',
        atrilType: 'group-access-log',
      },
    },
    JSON.stringify(initialLog)
  );

  const createRes = await googleFetch(
    `${DRIVE_UPLOAD_API}?uploadType=multipart&fields=id,name`,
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
    const errText = await createRes.text().catch(() => '');
    throw new GoogleWorkspaceError(
      `No se pudo crear el archivo ${accessLogFileName} en Google Drive: ${errText}`,
      createRes.status
    );
  }

  const created = (await createRes.json()) as { id?: string };
  const logFileId = typeof created?.id === 'string' ? created.id.trim() : '';
  if (!logFileId) {
    throw new GoogleWorkspaceError(
      `Google Drive no devolvió un ID válido para ${accessLogFileName}.`,
      500
    );
  }

  await grantAnyoneWriterPermission(accessToken, logFileId).catch((err) => {
    if (err instanceof GoogleWorkspaceError && (err.status === 401 || err.status === 429)) {
      throw err;
    }
    console.error('[ATRIL Drive] No se pudo asignar permiso público anyone/writer a Accesos:', {
      accessLogFileId: logFileId,
      name: accessLogFileName,
      error: err,
    });
  });

  return logFileId;
}

export async function ensureGroupAccessLogFile(
  accessToken: string,
  groupFileId: string,
  groupTitle: string,
  currentGroupAccess?: GroupAccessConfig,
  ritmosOrder: string[] = [...DEFAULT_RITMOS_ORDER]
): Promise<string> {
  return ensureGroupAttendanceFolder(
    accessToken,
    groupFileId,
    groupTitle,
    currentGroupAccess,
    ritmosOrder
  );
}

interface DriveAttendanceFileItem {
  id?: string;
  name?: string;
  description?: string;
  appProperties?: Record<string, string>;
  createdTime?: string;
  modifiedTime?: string;
}

function parseAttendanceEntryFromDriveFile(
  file: DriveAttendanceFileItem
): GroupDeviceEntry | null {
  const props = file.appProperties ?? {};
  const descParts =
    typeof file.description === 'string' && file.description.includes('|')
      ? file.description.split('|')
      : [];
  const rawNameDevice =
    typeof file.name === 'string' && /^DEV-/i.test(file.name.trim())
      ? file.name.trim().replace(/\.json$/i, '')
      : '';

  const rawDeviceId =
    (typeof props.atrilDeviceId === 'string' && props.atrilDeviceId.trim()) ||
    (descParts[0]?.trim() || '') ||
    rawNameDevice;
  const cleanDeviceId = rawDeviceId.trim().toUpperCase();
  if (!cleanDeviceId) return null;

  const rawDisplayName =
    (typeof props.atrilDeviceName === 'string' && props.atrilDeviceName.trim()) ||
    (descParts.slice(1).join('|').trim() || '');
  const cleanName = getFriendlyDeviceLabel(rawDisplayName, '');
  const joinedAt =
    (typeof props.atrilJoinedAt === 'string' && props.atrilJoinedAt.trim()) ||
    (typeof file.createdTime === 'string' && file.createdTime.trim()) ||
    new Date().toISOString();
  const lastSeenAt =
    (typeof file.modifiedTime === 'string' && file.modifiedTime.trim()) || joinedAt;

  return {
    deviceId: cleanDeviceId,
    name: cleanName,
    ...(typeof props.atrilDeviceEmail === 'string' && props.atrilDeviceEmail.trim()
      ? { email: props.atrilDeviceEmail.trim().toLowerCase() }
      : {}),
    joinedAt,
    lastSeenAt,
  };
}

export async function listGroupAttendanceFolderEntries(
  attendanceFolderId: string,
  options?: { accessToken?: string | null; maxMediaFallbacks?: number }
): Promise<GroupDeviceEntry[]> {
  const cleanFolderId = (attendanceFolderId || '').trim();
  if (!cleanFolderId) return [];
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return [];

  const query = encodeURIComponent(`'${cleanFolderId}' in parents and trashed = false`);
  const fields = encodeURIComponent(
    'files(id,name,description,appProperties,createdTime,modifiedTime)'
  );
  const orderBy = encodeURIComponent('modifiedTime desc');

  try {
    let res: Response | null = null;
    if (isUsableBearerToken(options?.accessToken)) {
      res = await googleFetch(
        `${DRIVE_FILES_API}?q=${query}&fields=${fields}&orderBy=${orderBy}&pageSize=200`,
        options.accessToken
      );
    }

    if (!res || res.status === 403 || res.status === 404) {
      const apiKey = getPublicDriveApiKey();
      if (apiKey) {
        res = await fetch(
          `${DRIVE_FILES_API}?q=${query}&fields=${fields}&orderBy=${orderBy}&pageSize=200&key=${encodeURIComponent(apiKey)}`,
          {
            method: 'GET',
            mode: 'cors',
            redirect: 'follow',
            cache: 'no-store',
          }
        );
      } else if (!res) {
        return [];
      }
    }

    if (!res.ok) return [];
    const data = (await res.json().catch(() => null)) as {
      files?: DriveAttendanceFileItem[];
    } | null;
    const files = Array.isArray(data?.files) ? data.files : [];
    const entries: GroupDeviceEntry[] = [];
    let mediaReadsRemaining = options?.maxMediaFallbacks ?? 15;

    for (const file of files) {
      const parsedFromMeta = parseAttendanceEntryFromDriveFile(file);
      if (parsedFromMeta && parsedFromMeta.name !== 'Integrante') {
        entries.push(parsedFromMeta);
        continue;
      }

      if (file.id && mediaReadsRemaining > 0) {
        mediaReadsRemaining -= 1;
        try {
          let mediaRes: Response | null = null;
          if (isUsableBearerToken(options?.accessToken)) {
            mediaRes = await googleFetch(
              `${DRIVE_FILES_API}/${encodeURIComponent(file.id)}?alt=media`,
              options.accessToken
            );
          } else {
            const apiKey = getPublicDriveApiKey();
            if (apiKey) {
              mediaRes = await fetch(
                `${DRIVE_FILES_API}/${encodeURIComponent(file.id)}?alt=media&key=${encodeURIComponent(apiKey)}`,
                { method: 'GET', mode: 'cors', redirect: 'follow', cache: 'no-store' }
              );
            }
          }
          if (mediaRes?.ok) {
            const rawJson = (await mediaRes.json().catch(() => null)) as Partial<GroupDeviceEntry> | null;
            const jsonId =
              typeof rawJson?.deviceId === 'string' && rawJson.deviceId.trim()
                ? rawJson.deviceId.trim().toUpperCase()
                : parsedFromMeta?.deviceId || '';
            if (jsonId) {
              entries.push({
                deviceId: jsonId,
                name: getFriendlyDeviceLabel(rawJson?.name || parsedFromMeta?.name, ''),
                ...(typeof rawJson?.email === 'string' && rawJson.email.trim()
                  ? { email: rawJson.email.trim().toLowerCase() }
                  : parsedFromMeta?.email
                    ? { email: parsedFromMeta.email }
                    : {}),
                joinedAt:
                  (typeof rawJson?.joinedAt === 'string' && rawJson.joinedAt.trim()) ||
                  parsedFromMeta?.joinedAt ||
                  file.createdTime ||
                  new Date().toISOString(),
                lastSeenAt:
                  (typeof rawJson?.lastSeenAt === 'string' && rawJson.lastSeenAt.trim()) ||
                  parsedFromMeta?.lastSeenAt ||
                  file.modifiedTime ||
                  new Date().toISOString(),
              });
              continue;
            }
          }
        } catch {
          // ignore transient per-entry read errors
        }
      }

      if (parsedFromMeta) {
        entries.push(parsedFromMeta);
      }
    }

    return normalizeDeviceEntryList(entries).sort((a, b) =>
      (b.lastSeenAt || '').localeCompare(a.lastSeenAt || '')
    );
  } catch (err) {
    if (err instanceof GoogleWorkspaceError && (err.status === 401 || err.status === 429)) {
      throw err;
    }
    return [];
  }
}

export async function trashAttendanceFolderDeviceEntries(
  accessToken: string,
  attendanceFolderId: string,
  deviceId: string
): Promise<void> {
  const cleanFolderId = (attendanceFolderId || '').trim();
  const cleanDeviceId = (deviceId || '').trim().toUpperCase();
  if (!cleanFolderId || !cleanDeviceId || !isUsableBearerToken(accessToken)) return;

  try {
    const query = encodeURIComponent(`'${cleanFolderId}' in parents and trashed = false`);
    const fields = encodeURIComponent('files(id,name,description,appProperties)');
    const res = await googleFetch(
      `${DRIVE_FILES_API}?q=${query}&fields=${fields}&pageSize=200`,
      accessToken
    );
    if (!res.ok) return;
    const data = (await res.json().catch(() => null)) as {
      files?: DriveAttendanceFileItem[];
    } | null;
    for (const file of data?.files ?? []) {
      if (!file.id) continue;
      const parsed = parseAttendanceEntryFromDriveFile(file);
      if (parsed?.deviceId === cleanDeviceId) {
        await googleFetch(
          `${DRIVE_FILES_API}/${encodeURIComponent(file.id)}`,
          accessToken,
          {
            method: 'PATCH',
            body: JSON.stringify({ trashed: true }),
          }
        ).catch(() => {});
      }
    }
  } catch {
    // ignore cleanup failures; blockedDevices in Grupo JSON already blocks the device
  }
}

export async function readGroupAccessLog(
  accessLogFileId: string,
  options?: { accessToken?: string | null; forceRefresh?: boolean }
): Promise<{ ok: boolean; joins: GroupDeviceEntry[]; status?: number }> {
  const cleanId = accessLogFileId.trim();
  if (!cleanId) return { ok: false, joins: [] };

  try {
    let res: Response | null = null;
    if (isUsableBearerToken(options?.accessToken)) {
      res = await googleFetch(
        `${DRIVE_FILES_API}/${encodeURIComponent(cleanId)}?alt=media`,
        options.accessToken
      );
    }

    if (!res || res.status === 403 || res.status === 404) {
      const apiKey = getPublicDriveApiKey();
      if (apiKey) {
        res = await fetch(
          `${DRIVE_FILES_API}/${encodeURIComponent(cleanId)}?alt=media&key=${encodeURIComponent(apiKey)}`,
          {
            method: 'GET',
            mode: 'cors',
            redirect: 'follow',
            cache: 'no-store',
          }
        );
      } else if (!res) {
        return { ok: false, joins: [] };
      }
    }

    if (!res.ok) {
      return { ok: false, joins: [], status: res.status };
    }

    const rawText = (await res.text().catch(() => '')).trim();
    if (!rawText) {
      return { ok: true, joins: [] };
    }
    const parsedJson = JSON.parse(rawText) as unknown;
    return {
      ok: true,
      joins: parseGroupAccessLogJson(parsedJson).joins,
    };
  } catch (err) {
    if (err instanceof GoogleWorkspaceError && (err.status === 401 || err.status === 429)) {
      throw err;
    }
    return { ok: false, joins: [] };
  }
}

function getAttendanceSentRecord(folderId: string, deviceId: string): string | null {
  const key = `${folderId}:${deviceId}`;
  const mem = sentAttendanceMemory.get(key);
  if (mem) return mem;
  try {
    if (typeof localStorage !== 'undefined') {
      return localStorage.getItem(`${ATTENDANCE_SENT_STORAGE_PREFIX}${key}`);
    }
  } catch {
    // ignore
  }
  return null;
}

function setAttendanceSentRecord(folderId: string, deviceId: string, label: string): void {
  const key = `${folderId}:${deviceId}`;
  sentAttendanceMemory.set(key, label);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(`${ATTENDANCE_SENT_STORAGE_PREFIX}${key}`, label);
    }
  } catch {
    // ignore
  }
}

export async function registerGuestAccessLogJoin(params: {
  groupId?: string | null;
  attendanceFolderId?: string | null;
  accessLogFileId?: string | null;
  deviceId: string;
  name?: string;
  email?: string;
  accessToken?: string | null;
}): Promise<{ updated: boolean; entry: GroupDeviceEntry; joins?: GroupDeviceEntry[] }> {
  const nowIso = new Date().toISOString();
  const normDeviceId = (params.deviceId || '').trim().toUpperCase() || 'DEV-LOCAL';
  const cleanName = getFriendlyDeviceLabel(params.name, '');
  const cleanEmail = (params.email || '').trim().toLowerCase() || undefined;
  const entry: GroupDeviceEntry = {
    deviceId: normDeviceId,
    name: cleanName,
    ...(cleanEmail ? { email: cleanEmail } : {}),
    joinedAt: nowIso,
    lastSeenAt: nowIso,
  };

  const cleanGroupId = (params.groupId || '').trim();
  const cleanFolderId =
    (params.attendanceFolderId || '').trim() ||
    (cleanGroupId
      ? publicGroupMemoryCache.get(cleanGroupId)?.snapshot.groupAccess?.attendanceFolderId?.trim() ||
        snapshotMemoryCache.get(cleanGroupId)?.snapshot.groupAccess?.attendanceFolderId?.trim() ||
        ''
      : '');

  if (!cleanGroupId || !cleanFolderId) {
    return { updated: false, entry };
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { updated: false, entry };
  }

  const prevSentName = getAttendanceSentRecord(cleanFolderId, normDeviceId);
  if (prevSentName && (prevSentName === cleanName || cleanName === 'Integrante')) {
    return { updated: true, entry };
  }

  const attendancePayload = {
    format: 'atril-attendance-v1',
    groupId: cleanGroupId,
    deviceId: normDeviceId,
    name: cleanName,
    ...(cleanEmail ? { email: cleanEmail } : {}),
    joinedAt: nowIso,
    lastSeenAt: nowIso,
  };

  const { boundary, body } = buildMultipartBody(
    {
      name: `${normDeviceId}.json`,
      mimeType: 'application/json',
      parents: [cleanFolderId],
      description: `${normDeviceId}|${cleanName}`,
      appProperties: {
        atrilType: 'group-attendance-entry',
        atrilGroupId: cleanGroupId,
        atrilDeviceId: normDeviceId,
        atrilDeviceName: cleanName,
        atrilJoinedAt: nowIso,
        ...(cleanEmail ? { atrilDeviceEmail: cleanEmail } : {}),
      },
    },
    JSON.stringify(attendancePayload)
  );

  const apiKey = getPublicDriveApiKey();
  const hasToken = isUsableBearerToken(params.accessToken);
  if (!hasToken && !apiKey) {
    return { updated: false, entry };
  }

  try {
    let res: Response | null = null;
    if (hasToken) {
      res = await fetch(`${DRIVE_UPLOAD_API}?uploadType=multipart&fields=id,name`, {
        method: 'POST',
        mode: 'cors',
        redirect: 'follow',
        cache: 'no-store',
        headers: {
          Authorization: `Bearer ${params.accessToken!.trim()}`,
          'Content-Type': `multipart/related; boundary=${boundary}`,
        },
        body,
      });
    }

    if ((!res || res.status === 401 || res.status === 403) && apiKey) {
      res = await fetch(
        `${DRIVE_UPLOAD_API}?uploadType=multipart&fields=id,name&key=${encodeURIComponent(apiKey)}`,
        {
          method: 'POST',
          mode: 'cors',
          redirect: 'follow',
          cache: 'no-store',
          headers: {
            'Content-Type': `multipart/related; boundary=${boundary}`,
          },
          body,
        }
      );
    }

    if (!res?.ok) {
      return { updated: false, entry };
    }
    setAttendanceSentRecord(cleanFolderId, normDeviceId, cleanName);
    return { updated: true, entry };
  } catch {
    return { updated: false, entry };
  }
}

export async function createRepertoireSpreadsheet(
  accessToken: string,
  title: string,
  snapshot: AtrilRepertoireSnapshot
): Promise<DriveSheetSummary> {
  const driveFileName = normalizeDriveJsonFileName(title);
  const fileType = inferWorkspaceType(driveFileName, snapshot);

  let effectiveSnapshot = snapshot;
  let resolvedAttendanceFolderId =
    snapshot.groupAccess?.attendanceFolderId?.trim() || undefined;
  const resolvedAccessLogFileId = snapshot.groupAccess?.accessLogFileId?.trim() || undefined;

  if (fileType === 'group') {
    if (!resolvedAttendanceFolderId) {
      resolvedAttendanceFolderId = await createGroupAttendanceFolder(
        accessToken,
        driveFileName
      );
    }
    effectiveSnapshot = {
      ...snapshot,
      groupAccess: {
        ...(snapshot.groupAccess ?? {
          restrictedToMembers: false,
          members: [],
          blockedEmails: [],
          joinedDevices: [],
        }),
        ...(resolvedAttendanceFolderId ? { attendanceFolderId: resolvedAttendanceFolderId } : {}),
        ...(resolvedAccessLogFileId ? { accessLogFileId: resolvedAccessLogFileId } : {}),
        blockedDevices: snapshot.groupAccess?.blockedDevices ?? [],
      },
    };
  }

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
        ...(resolvedAttendanceFolderId
          ? { atrilAttendanceFolderId: resolvedAttendanceFolderId }
          : {}),
        ...(resolvedAccessLogFileId ? { atrilAccessLogFileId: resolvedAccessLogFileId } : {}),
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

  if (fileType === 'group' && !effectiveSnapshot.groupAccess?.restrictedToMembers) {
    await grantAnyoneReaderPermission(accessToken, realFileId, {
      skipExistingCheck: true,
    }).catch((err) => {
      console.error('[ATRIL Drive] No se pudo asignar permiso público anyone/reader al crear grupo:', {
        fileId: realFileId,
        title: driveFileName,
        error: err,
      });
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
    ...(resolvedAttendanceFolderId ? { attendanceFolderId: resolvedAttendanceFolderId } : {}),
    ...(resolvedAccessLogFileId ? { accessLogFileId: resolvedAccessLogFileId } : {}),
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

export async function trashDriveSpreadsheet(
  accessToken: string,
  fileId: string,
  options?: { attendanceFolderId?: string; accessLogFileId?: string }
): Promise<void> {
  const cleanId = fileId.trim();
  const cachedAttendanceFolderId =
    options?.attendanceFolderId?.trim() ||
    snapshotMemoryCache.get(cleanId)?.snapshot.groupAccess?.attendanceFolderId?.trim() ||
    configAccessMemoryCache.get(cleanId)?.groupAccess?.attendanceFolderId?.trim();
  const cachedAccessLogId =
    options?.accessLogFileId?.trim() ||
    snapshotMemoryCache.get(cleanId)?.snapshot.groupAccess?.accessLogFileId?.trim() ||
    configAccessMemoryCache.get(cleanId)?.groupAccess?.accessLogFileId?.trim();
  invalidateSpreadsheetCache(cleanId);
  verifiedPublicAnyoneGroupIds.delete(cleanId);

  // Single direct Drive PATCH to mark as deleted and move to Drive Trash (no slow GET/PATCH pre-steps)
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
  if (cachedAttendanceFolderId && cachedAttendanceFolderId !== cleanId) {
    void googleFetch(
      `${DRIVE_FILES_API}/${encodeURIComponent(cachedAttendanceFolderId)}`,
      accessToken,
      {
        method: 'PATCH',
        body: JSON.stringify({ trashed: true }),
      }
    ).catch(() => {});
  }
  if (cachedAccessLogId && cachedAccessLogId !== cleanId && cachedAccessLogId !== cachedAttendanceFolderId) {
    void googleFetch(
      `${DRIVE_FILES_API}/${encodeURIComponent(cachedAccessLogId)}`,
      accessToken,
      {
        method: 'PATCH',
        body: JSON.stringify({ trashed: true }),
      }
    ).catch(() => {});
  }
  if (res.status === 404 || res.status === 410) {
    return;
  }
  if (!res.ok) {
    if (res.status === 401) {
      throw new GoogleWorkspaceError(
        'No se pudo confirmar la conexión con Google Drive para eliminar el grupo.',
        401
      );
    }
    const errText = await res.text();
    throw new GoogleWorkspaceError(
      `No se pudo eliminar el grupo en Google Drive: ${errText}`,
      res.status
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
      if (res.ok) {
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

export async function regenerateGroupDriveFile(params: {
  accessToken: string;
  oldFileId: string;
  groupName: string;
  snapshot: AtrilRepertoireSnapshot;
}): Promise<DriveSheetSummary> {
  const safeName = formatGroupDisplayName(params.groupName) || 'MI BANDA';
  const title = `Grupo: ${safeName}.json`;
  const cleanOldId = params.oldFileId.trim();
  const oldAttendanceFolderId = params.snapshot.groupAccess?.attendanceFolderId;
  const oldAccessLogFileId = params.snapshot.groupAccess?.accessLogFileId;

  const {
    attendanceFolderId: _discardOldFolderId,
    accessLogFileId: _discardOldLogId,
    ...restGroupAccess
  } = params.snapshot.groupAccess ?? {
    restrictedToMembers: false,
    members: [],
    blockedEmails: [],
    joinedDevices: [],
    blockedDevices: [],
  };

  const nextSnapshot: AtrilRepertoireSnapshot = {
    ...params.snapshot,
    groupAccess: {
      ...restGroupAccess,
      restrictedToMembers: false,
      deleted: false,
      status: 'ACTIVE',
      deletedAt: undefined,
    },
  };

  const created = await createRepertoireSpreadsheet(
    params.accessToken,
    title,
    nextSnapshot
  );

  if (cleanOldId && cleanOldId !== created.id) {
    await trashDriveSpreadsheet(params.accessToken, cleanOldId, {
      attendanceFolderId: oldAttendanceFolderId,
      accessLogFileId: oldAccessLogFileId,
    }).catch(() => {});
  }

  return created;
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
    if (patchRes.status === 401) {
      throw new GoogleWorkspaceError(
        'No se pudo guardar en Google Drive en este momento.',
        401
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
    if (patchRes.status === 401) {
      throw new GoogleWorkspaceError(
        'No se pudo respaldar el acceso en Google Drive en este momento.',
        401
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

export async function loadPublicGroupSpreadsheet(
  fileId: string,
  _accessToken?: string | null,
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

    // Read the director's public Drive JSON file directly by fileId without calling Apps Script
    // and without sending non-owner OAuth drive.file tokens (which trigger 404).
    const directRes = await fetchPublicDriveGroupJson(cleanId, cacheBust);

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
