import type {
  AtrilDeletedSongBackup,
  AtrilRepertoireSnapshot,
  GroupAccessConfig,
  RepertoireItem,
  RepertoriosMap,
  Song,
} from '../types/repertoire';
import {
  cloneDefaultRepertoires,
  DEFAULT_RITMOS_ORDER,
  SEED_SONGS,
} from '../data/seedRepertoire';
import { formatGroupDisplayName, GAS_WEB_APP_URL } from '../utils/activation';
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
let appsScriptGetGroupUnsupportedUntilMs = 0;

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
  appsScriptGetGroupUnsupportedUntilMs = 0;
}

export function invalidateSpreadsheetCache(fileId?: string): void {
  if (!fileId) {
    snapshotMemoryCache.clear();
    publicGroupMemoryCache.clear();
    configAccessMemoryCache.clear();
    haltedPublicGroupErrors.clear();
    appsScriptGetGroupUnsupportedUntilMs = 0;
    return;
  }
  const cleanId = fileId.trim();
  snapshotMemoryCache.delete(cleanId);
  publicGroupMemoryCache.delete(cleanId);
  configAccessMemoryCache.delete(cleanId);
  haltedPublicGroupErrors.delete(cleanId);
  appsScriptGetGroupUnsupportedUntilMs = 0;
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

function normalizeGroupAccess(raw: unknown, topLevelDeleted?: {
  deleted?: boolean;
  status?: string;
  deletedAt?: string;
}): GroupAccessConfig | undefined {
  const hasTopDeleted =
    Boolean(topLevelDeleted?.deleted) ||
    String(topLevelDeleted?.status ?? '').trim().toUpperCase() === 'DELETED';

  if (!raw || typeof raw !== 'object') {
    if (!hasTopDeleted) return undefined;
    return {
      restrictedToMembers: false,
      members: [],
      blockedEmails: [],
      joinedDevices: [],
      blockedDevices: [],
      deleted: true,
      status: 'DELETED',
      ...(topLevelDeleted?.deletedAt ? { deletedAt: topLevelDeleted.deletedAt } : {}),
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
      : undefined) ?? topLevelDeleted?.deletedAt;

  return {
    ...(typeof parsed.ownerUid === 'string' && parsed.ownerUid.trim()
      ? { ownerUid: parsed.ownerUid.trim() }
      : {}),
    ...(typeof parsed.ownerEmail === 'string' && parsed.ownerEmail.trim()
      ? { ownerEmail: parsed.ownerEmail.trim().toLowerCase() }
      : {}),
    restrictedToMembers: Boolean(parsed.restrictedToMembers),
    members: Array.isArray(parsed.members) ? parsed.members : [],
    blockedEmails: Array.isArray(parsed.blockedEmails)
      ? parsed.blockedEmails.map((e) => String(e).trim().toLowerCase()).filter(Boolean)
      : [],
    joinedDevices: Array.isArray(parsed.joinedDevices)
      ? parsed.joinedDevices.filter(
          (d): d is NonNullable<GroupAccessConfig['joinedDevices']>[number] =>
            Boolean(d && typeof d.deviceId === 'string' && d.deviceId.trim())
        )
      : [],
    blockedDevices: Array.isArray(parsed.blockedDevices)
      ? parsed.blockedDevices.filter(
          (d): d is NonNullable<GroupAccessConfig['blockedDevices']>[number] =>
            Boolean(d && typeof d.deviceId === 'string' && d.deviceId.trim())
        )
      : [],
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

  return {
    format: 'atril-json-v1',
    type: params.type,
    ...(params.id ? { id: params.id } : {}),
    name: normalizeDriveJsonFileName(params.name),
    updatedAt: new Date().toISOString(),
    ...(isDeleted ? { deleted: true } : {}),
    status: resolvedStatus,
    ...(resolvedDeletedAt ? { deletedAt: resolvedDeletedAt } : {}),
    songs: params.snapshot.songs || [],
    repertorios: params.snapshot.repertorios || {},
    ritmosOrder:
      params.snapshot.ritmosOrder && params.snapshot.ritmosOrder.length > 0
        ? params.snapshot.ritmosOrder
        : [...DEFAULT_RITMOS_ORDER],
    ...(params.snapshot.groupAccess
      ? {
          groupAccess: {
            ...params.snapshot.groupAccess,
            ...(isDeleted ? { deleted: true, status: 'DELETED' } : {}),
            ...(resolvedDeletedAt ? { deletedAt: resolvedDeletedAt } : {}),
          },
        }
      : {}),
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

  const groupAccess = normalizeGroupAccess(obj.groupAccess, {
    deleted: topDeleted,
    status: topStatus,
    deletedAt: topDeletedAt,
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

export async function createRepertoireSpreadsheet(
  accessToken: string,
  title: string,
  snapshot: AtrilRepertoireSnapshot
): Promise<DriveSheetSummary> {
  const driveFileName = normalizeDriveJsonFileName(title);
  const fileType = inferWorkspaceType(driveFileName, snapshot);
  const payload = buildAtrilDriveJsonPayload({
    type: fileType,
    name: driveFileName,
    snapshot,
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
    id: string;
    name?: string;
    webViewLink?: string;
  };

  if (fileType === 'group' && !snapshot.groupAccess?.restrictedToMembers) {
    await grantAnyoneReaderPermission(accessToken, created.id, {
      skipExistingCheck: true,
    }).catch((err) => {
      console.error('[ATRIL Drive] No se pudo asignar permiso público anyone/reader al crear grupo:', {
        fileId: created.id,
        title: driveFileName,
        error: err,
      });
    });
  }

  const resolvedTitle = created.name || driveFileName;
  snapshotMemoryCache.set(created.id, {
    title: resolvedTitle,
    snapshot,
    fileType,
    fetchedAt: Date.now(),
  });
  configAccessMemoryCache.set(created.id, {
    fetchedAt: Date.now(),
    groupAccess: snapshot.groupAccess,
    ritmosOrder:
      snapshot.ritmosOrder && snapshot.ritmosOrder.length > 0
        ? snapshot.ritmosOrder
        : [...DEFAULT_RITMOS_ORDER],
  });

  return {
    id: created.id,
    name: resolvedTitle,
    webViewLink: created.webViewLink ?? buildDriveFileViewUrl(created.id),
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
  if (!res.ok) return [];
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

export async function findOrCreateGroupSpreadsheet(
  accessToken: string,
  groupName: string,
  initialSnapshot?: AtrilRepertoireSnapshot
): Promise<{ sheet: DriveSheetSummary; createdNew: boolean }> {
  const safeName = formatGroupDisplayName(groupName) || 'MI BANDA';
  const title = `Grupo: ${safeName}.json`;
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
  fileId: string
): Promise<void> {
  const cleanId = fileId.trim();
  invalidateSpreadsheetCache(cleanId);
  verifiedPublicAnyoneGroupIds.delete(cleanId);
  const deletedAtIso = new Date().toISOString();

  // 1) Mark deleted: true / status: "DELETED" inside the JSON file before trashing in Drive
  try {
    const readRes = await googleFetch(
      `${DRIVE_FILES_API}/${encodeURIComponent(cleanId)}?alt=media`,
      accessToken
    );
    if (readRes.status === 401) {
      throw new GoogleWorkspaceError(
        'No se pudo confirmar la conexión con Google Drive para eliminar el grupo.',
        401
      );
    }
    if (readRes.status === 404 || readRes.status === 410) {
      return;
    }

    let nextPayload: AtrilDriveFilePayload | Record<string, unknown>;
    if (readRes.ok) {
      const raw = (await readRes.json().catch(() => null)) as Record<string, unknown> | null;
      const prevAccess = normalizeGroupAccess(raw?.groupAccess, {
        deleted: true,
        status: 'DELETED',
        deletedAt: deletedAtIso,
      });
      nextPayload = {
        ...(raw ?? {
          format: 'atril-json-v1',
          type: 'group',
          name: 'Grupo Eliminado.json',
          songs: [],
          repertorios: {},
          ritmosOrder: [...DEFAULT_RITMOS_ORDER],
        }),
        updatedAt: deletedAtIso,
        deleted: true,
        status: 'DELETED',
        deletedAt: deletedAtIso,
        groupAccess: prevAccess,
      };
    } else {
      nextPayload = {
        format: 'atril-json-v1',
        type: 'group',
        name: 'Grupo Eliminado.json',
        updatedAt: deletedAtIso,
        deleted: true,
        status: 'DELETED',
        deletedAt: deletedAtIso,
        songs: [],
        repertorios: {},
        ritmosOrder: [...DEFAULT_RITMOS_ORDER],
        groupAccess: {
          restrictedToMembers: false,
          members: [],
          blockedEmails: [],
          joinedDevices: [],
          blockedDevices: [],
          deleted: true,
          status: 'DELETED',
          deletedAt: deletedAtIso,
        },
      };
    }

    await googleFetch(
      `${DRIVE_UPLOAD_API}/${encodeURIComponent(cleanId)}?uploadType=media`,
      accessToken,
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json; charset=UTF-8',
        },
        body: JSON.stringify(nextPayload),
      }
    ).catch(() => {});
  } catch (err) {
    if (err instanceof GoogleWorkspaceError && err.status === 401) {
      throw err;
    }
    // Continue trashing in Drive even if media update fails
  }

  // 2) Mark Drive file appProperties + move file to Drive Trash (trashed: true)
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

type AppsScriptGroupFetchResult =
  | {
      kind: 'active';
      title: string;
      parsed: ReturnType<typeof parseAtrilSnapshotFromJson>;
    }
  | { kind: 'deleted'; reason: string }
  | { kind: 'forbidden'; reason: string }
  | { kind: 'rate_limited'; retryAfterMs?: number }
  | { kind: 'unsupported'; reason: string }
  | { kind: 'unavailable'; reason: string };

async function fetchGroupFromAppsScript(
  fileId: string,
  cacheBust: boolean
): Promise<AppsScriptGroupFetchResult> {
  if (Date.now() < appsScriptGetGroupUnsupportedUntilMs) {
    return {
      kind: 'unsupported',
      reason:
        'El servicio de Google Apps Script aún no tiene habilitada la lectura pública (action=getGroup). Actualiza e implementa doGet en Apps Script.',
    };
  }

  const cleanFileId = fileId.trim();
  const params = new URLSearchParams();
  params.set('action', 'getGroup');
  params.set('fileId', cleanFileId);
  if (cacheBust) {
    params.set('_ts', String(Date.now()));
  }

  const requestUrl = `${GAS_WEB_APP_URL}?${params.toString()}`;

  try {
    const res = await fetch(requestUrl, {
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
      console.error('[ATRIL getGroup] Límite temporal 429 de Apps Script:', {
        fileId: cleanFileId,
        backoffMs,
      });
      return { kind: 'rate_limited', retryAfterMs: backoffMs };
    }

    if (res.status === 403) {
      console.error('[ATRIL getGroup] Acceso denegado (403) desde Apps Script:', {
        fileId: cleanFileId,
        status: res.status,
      });
      return {
        kind: 'forbidden',
        reason: 'No tienes permiso para acceder a este grupo (403).',
      };
    }

    if (res.status === 404 || res.status === 410) {
      console.error('[ATRIL getGroup] Apps Script devolvió HTTP 404/410:', {
        fileId: cleanFileId,
        status: res.status,
      });
      return {
        kind: 'deleted',
        reason: 'El administrador eliminó este grupo.',
      };
    }

    const rawText = await res.text().catch(() => '');

    if (!res.ok) {
      console.error('[ATRIL getGroup] Error HTTP al consultar Apps Script:', {
        fileId: cleanFileId,
        status: res.status,
        bodyPreview: rawText.slice(0, 300),
      });
      return {
        kind: 'unavailable',
        reason: `No se pudo leer el grupo desde Apps Script (HTTP ${res.status}).`,
      };
    }

    let rawPayload: Record<string, unknown> | null = null;
    try {
      const parsedJson = rawText ? (JSON.parse(rawText) as unknown) : null;
      if (parsedJson && typeof parsedJson === 'object' && !Array.isArray(parsedJson)) {
        rawPayload = parsedJson as Record<string, unknown>;
      }
    } catch {
      rawPayload = null;
    }

    if (!rawPayload) {
      console.error(
        '[ATRIL getGroup] Apps Script devolvió una respuesta no JSON (posible redirección HTML o permiso de despliegue):',
        {
          fileId: cleanFileId,
          status: res.status,
          contentType: res.headers.get('content-type') || '',
          bodyPreview: rawText.slice(0, 300),
        }
      );
      return {
        kind: 'unavailable',
        reason:
          'Apps Script no devolvió un JSON válido. Verifica que el Web App esté publicado con acceso para "Cualquier persona".',
      };
    }

    const rawStatus =
      typeof rawPayload.status === 'string' ? rawPayload.status.trim().toUpperCase() : '';
    const httpStatus = typeof rawPayload.httpStatus === 'number' ? rawPayload.httpStatus : 0;
    const reason =
      typeof rawPayload.reason === 'string' && rawPayload.reason.trim()
        ? rawPayload.reason.trim()
        : '';

    if (rawPayload.deleted === true || rawStatus === 'DELETED') {
      console.error('[ATRIL getGroup] Grupo marcado como eliminado en Drive/Apps Script:', {
        fileId: cleanFileId,
        rawStatus,
        reason,
      });
      return {
        kind: 'deleted',
        reason: reason || 'El administrador eliminó este grupo.',
      };
    }

    if (rawPayload.ok === false) {
      if (httpStatus === 403 || rawStatus === 'FORBIDDEN') {
        console.error('[ATRIL getGroup] Permiso denegado en Drive al leer el grupo:', {
          fileId: cleanFileId,
          httpStatus,
          rawStatus,
          reason,
        });
        return {
          kind: 'forbidden',
          reason:
            reason ||
            'No tienes permiso para acceder a este grupo (403). Verifica que el archivo tenga acceso público de lectura.',
        };
      }
      if ((httpStatus === 404 || rawStatus === 'NOT_FOUND') && rawPayload.deleted !== false) {
        console.error('[ATRIL getGroup] Archivo no encontrado en Drive según Apps Script:', {
          fileId: cleanFileId,
          httpStatus,
          rawStatus,
          reason,
        });
        return {
          kind: 'deleted',
          reason: reason || 'El administrador eliminó este grupo o no existe.',
        };
      }
      console.error('[ATRIL getGroup] Apps Script devolvió ok=false:', {
        fileId: cleanFileId,
        httpStatus,
        rawStatus,
        reason,
      });
      return {
        kind: 'unavailable',
        reason: reason || 'No se pudo leer el archivo del grupo en Google Drive.',
      };
    }

    if (rawPayload.ok === true && rawPayload.data && typeof rawPayload.data === 'object') {
      appsScriptGetGroupUnsupportedUntilMs = 0;
      const parsed = parseAtrilSnapshotFromJson(rawPayload.data);
      if (parsed.deleted) {
        console.error('[ATRIL getGroup] Contenido JSON del grupo marcado como deleted=true:', {
          fileId: cleanFileId,
        });
        return {
          kind: 'deleted',
          reason: 'El administrador eliminó este grupo.',
        };
      }
      const rawTitle =
        typeof rawPayload.title === 'string' && rawPayload.title.trim()
          ? rawPayload.title.trim()
          : typeof rawPayload.name === 'string' && rawPayload.name.trim()
            ? rawPayload.name.trim()
            : parsed.title || 'Grupo Compartido - Atril';
      return {
        kind: 'active',
        title: rawTitle,
        parsed,
      };
    }

    // Legacy Apps Script deployment without getGroup yet returns { ok: true, service: 'ATRIL Licencias', status: 'ready' }
    if (rawPayload.service === 'ATRIL Licencias' || rawStatus === 'READY') {
      console.error(
        '[ATRIL getGroup] El Web App de Apps Script aún no soporta action=getGroup (respondió status=ready). Actualiza doGet.',
        {
          fileId: cleanFileId,
          rawPayload,
        }
      );
      appsScriptGetGroupUnsupportedUntilMs = Date.now() + 60_000;
      return {
        kind: 'unsupported',
        reason:
          'El servidor Apps Script aún no tiene habilitada la lectura pública (action=getGroup). Actualiza doGet en tu Apps Script.',
      };
    }

    console.error('[ATRIL getGroup] Respuesta JSON inesperada de Apps Script:', {
      fileId: cleanFileId,
      rawPayload,
    });
    return {
      kind: 'unavailable',
      reason: 'Respuesta inesperada al consultar el grupo en Google Apps Script.',
    };
  } catch (err) {
    console.error('[ATRIL getGroup] Error de red o CORS al consultar Google Apps Script:', {
      fileId: cleanFileId,
      url: requestUrl,
      error: err,
    });
    return {
      kind: 'unavailable',
      reason:
        err instanceof Error && err.message
          ? `Error de conexión con Google Apps Script: ${err.message}`
          : 'Error de red o CORS al leer el grupo desde Google Apps Script.',
    };
  }
}

function throwHaltedError(entry: { status: 403 | 404; message: string }): never {
  if (entry.status === 404) {
    throw new GroupDeletedError(entry.message);
  }
  throw new GoogleWorkspaceError(entry.message, 403);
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
    appsScriptGetGroupUnsupportedUntilMs = 0;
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

  const validToken = isUsableBearerToken(accessToken) ? accessToken.trim() : null;

  const fetchTask = (async (): Promise<{
    title: string;
    snapshot: AtrilRepertoireSnapshot;
  }> => {
    // 1) Use Drive API (drive/v3) ONLY when the authenticated owner explicitly requests owner-first read with their own token.
    if (validToken && options?.preferOwnerFirst && options.preferPublicFirst === false) {
      try {
        const result = await loadSpreadsheetSnapshot(validToken, cleanId, {
          forceRefresh: options?.forceRefresh,
        });
        publicGroupMemoryCache.set(cleanId, {
          ...result,
          fetchedAt: Date.now(),
        });
        haltedPublicGroupErrors.delete(cleanId);
        return result;
      } catch (err) {
        if (err instanceof GoogleWorkspaceError && err.status === 429) {
          throw err;
        }
        // Fall through to CORS-enabled Apps Script getGroup
      }
    }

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

    // 2) Guest / Read-only mode: read strictly via Google Apps Script (?action=getGroup) reading Drive JSON.
    // Never call Cloud Firestore or unauthenticated drive/v3/files (which trigger 403 Forbidden loops).
    const gasRes = await fetchGroupFromAppsScript(cleanId, cacheBust);

    if (gasRes.kind === 'rate_limited') {
      const waitMs = gasRes.retryAfterMs ?? getSheetsRateLimitState().remainingMs;
      const secs = Math.max(1, Math.ceil(waitMs / 1000));
      throw new GoogleWorkspaceError(
        `Límite temporal de consultas públicas (429). Pausando ${secs}s.`,
        429,
        waitMs
      );
    }

    if (gasRes.kind === 'deleted') {
      publicGroupMemoryCache.delete(cleanId);
      const errEntry = { status: 404 as const, message: gasRes.reason };
      haltedPublicGroupErrors.set(cleanId, errEntry);
      throwHaltedError(errEntry);
    }

    if (gasRes.kind === 'active') {
      publicConsecutive429Count = 0;
      public429CooldownUntilMs = 0;
      haltedPublicGroupErrors.delete(cleanId);
      const result = {
        title: gasRes.title,
        snapshot: gasRes.parsed.snapshot,
      };
      publicGroupMemoryCache.set(cleanId, {
        ...result,
        deletedSongsBackup: gasRes.parsed.deletedSongsBackup,
        fileType: gasRes.parsed.fileType ?? 'group',
        fetchedAt: Date.now(),
      });
      return result;
    }

    // 3) Only if guest readers didn't return an active group AND an authenticated OAuth token is present,
    // allow authenticated Drive API read (e.g., restricted group opened by its owner or authorized Drive email).
    if (validToken) {
      try {
        const result = await loadSpreadsheetSnapshot(validToken, cleanId, {
          forceRefresh: options?.forceRefresh,
        });
        publicGroupMemoryCache.set(cleanId, {
          ...result,
          fetchedAt: Date.now(),
        });
        haltedPublicGroupErrors.delete(cleanId);
        return result;
      } catch (err) {
        console.error('[ATRIL getGroup] Fallback autenticado a Drive v3 falló:', {
          fileId: cleanId,
          gasKind: gasRes.kind,
          error: err,
        });
        if (err instanceof GoogleWorkspaceError && err.status === 429) {
          throw err;
        }
        if (err instanceof GoogleWorkspaceError && err.status === 403) {
          const errEntry = {
            status: 403 as const,
            message: 'No tienes permiso (403) para leer este grupo en Google Drive.',
          };
          haltedPublicGroupErrors.set(cleanId, errEntry);
          throwHaltedError(errEntry);
        }
        // IMPORTANT: With drive.file scope, Drive API returns 404 for files created by other users.
        // Only treat Drive 404 as deleted if Apps Script didn't fail due to unsupported/unavailable transport.
        if (
          isGroupDeletedError(err) &&
          gasRes.kind !== 'unsupported' &&
          gasRes.kind !== 'unavailable'
        ) {
          const errEntry = {
            status: 404 as const,
            message: 'El administrador eliminó este grupo o no existe en Google Drive.',
          };
          haltedPublicGroupErrors.set(cleanId, errEntry);
          throwHaltedError(errEntry);
        }
      }
    }

    if (gasRes.kind === 'forbidden') {
      const msg = gasRes.reason;
      haltedPublicGroupErrors.set(cleanId, { status: 403, message: msg });
      throw new GoogleWorkspaceError(msg, 403);
    }

    if (gasRes.kind === 'unsupported') {
      console.error('[ATRIL getGroup] Lectura detenida: Apps Script aún no soporta action=getGroup.', {
        fileId: cleanId,
        reason: gasRes.reason,
      });
      throw new GoogleWorkspaceError(gasRes.reason, 503);
    }

    console.error('[ATRIL getGroup] Lectura temporalmente no disponible (sin evicción como eliminado):', {
      fileId: cleanId,
      reason: gasRes.reason,
    });
    throw new GoogleWorkspaceError(gasRes.reason, 502);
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
