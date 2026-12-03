import type {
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
import { formatGroupDisplayName, parseCsvRows } from '../utils/activation';
import {
  extractSpreadsheetTitleFromHtml,
  fetchPublicSheetTabCsv,
  isDeletedDriveHtml,
  probePublicSheetDeleted,
} from './googleSheetsPublic';
import { sortSongsCorrelative } from '../utils/correlativeOrder';

const DRIVE_FILES_API = 'https://www.googleapis.com/drive/v3/files';
const SHEETS_API = 'https://sheets.googleapis.com/v4/spreadsheets';

const PERSONAL_SHEET_TITLE = 'Mi Repertorio - Atril';
const DEFAULT_SNAPSHOT_CACHE_TTL_MS = 25_000;
const SHEETS_MIN_SPACING_MS = 140;
const BASE_429_BACKOFF_MS = 4_000;
const MAX_429_BACKOFF_MS = 60_000;

export interface DriveSheetSummary {
  id: string;
  name: string;
  webViewLink?: string;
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

let sheetsRequestQueue: Promise<void> = Promise.resolve();
let lastSheetsRequestAt = 0;
let sheetsCooldownUntilMs = 0;
let consecutive429Count = 0;

interface CachedSnapshotEntry {
  title: string;
  snapshot: AtrilRepertoireSnapshot;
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

export function getSheetsRateLimitState(): {
  isCoolingDown: boolean;
  remainingMs: number;
  consecutive429Count: number;
} {
  const remainingMs = Math.max(
    0,
    sheetsCooldownUntilMs - Date.now(),
    public429CooldownUntilMs - Date.now()
  );
  return {
    isCoolingDown: remainingMs > 0,
    remainingMs,
    consecutive429Count: Math.max(consecutive429Count, publicConsecutive429Count),
  };
}

export function resetSheetsRateLimitState(): void {
  sheetsCooldownUntilMs = 0;
  consecutive429Count = 0;
  public429CooldownUntilMs = 0;
  publicConsecutive429Count = 0;
}

export function invalidateSpreadsheetCache(spreadsheetId?: string): void {
  if (!spreadsheetId) {
    snapshotMemoryCache.clear();
    publicGroupMemoryCache.clear();
    configAccessMemoryCache.clear();
    return;
  }
  const cleanId = spreadsheetId.trim();
  snapshotMemoryCache.delete(cleanId);
  publicGroupMemoryCache.delete(cleanId);
  configAccessMemoryCache.delete(cleanId);
}

function enqueueSheetsRequest<T>(task: () => Promise<T>): Promise<T> {
  const run = sheetsRequestQueue.then(async () => {
    const remainingCooldown = sheetsCooldownUntilMs - Date.now();
    if (remainingCooldown > 0) {
      const secs = Math.max(1, Math.ceil(remainingCooldown / 1000));
      throw new GoogleWorkspaceError(
        `Límite temporal de consultas de Google Sheets (429). Pausando sincronización ${secs}s.`,
        429,
        remainingCooldown
      );
    }
    const elapsed = Date.now() - lastSheetsRequestAt;
    if (lastSheetsRequestAt > 0 && elapsed < SHEETS_MIN_SPACING_MS) {
      await sleepMs(SHEETS_MIN_SPACING_MS - elapsed);
    }
    lastSheetsRequestAt = Date.now();
    return task();
  });
  sheetsRequestQueue = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

async function googleFetch(
  url: string,
  accessToken: string,
  init?: RequestInit
): Promise<Response> {
  const isSheetsCall = url.startsWith(SHEETS_API);
  const execute = async (): Promise<Response> => {
    const remainingCooldown = sheetsCooldownUntilMs - Date.now();
    if (isSheetsCall && remainingCooldown > 0) {
      const secs = Math.max(1, Math.ceil(remainingCooldown / 1000));
      throw new GoogleWorkspaceError(
        `Límite temporal de consultas de Google Sheets (429). Pausando sincronización ${secs}s.`,
        429,
        remainingCooldown
      );
    }

    const res = await fetch(url, {
      ...init,
      headers: {
        Authorization: `Bearer ${accessToken}`,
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
      sheetsCooldownUntilMs = Date.now() + backoffMs;
      const secs = Math.max(1, Math.ceil(backoffMs / 1000));
      throw new GoogleWorkspaceError(
        `Google Sheets limitó las consultas temporalmente (429). Reintento automático pausado ${secs}s.`,
        429,
        backoffMs
      );
    }

    if (res.ok && isSheetsCall) {
      consecutive429Count = 0;
      sheetsCooldownUntilMs = 0;
    }

    return res;
  };

  if (isSheetsCall) {
    return enqueueSheetsRequest(execute);
  }
  return execute();
}
export async function createRepertoireSpreadsheet(
  accessToken: string,
  title: string,
  snapshot: AtrilRepertoireSnapshot
): Promise<DriveSheetSummary> {
  const createRes = await googleFetch(SHEETS_API, accessToken, {
    method: 'POST',
    body: JSON.stringify({
      properties: { title },
      sheets: [
        { properties: { title: 'CANCIONERO', index: 0 } },
        { properties: { title: 'REPERTORIOS', index: 1 } },
        { properties: { title: 'TONOS CANTANTES', index: 2 } },
        { properties: { title: 'CONFIG', index: 3 } },
        { properties: { title: 'PAPELERA_ELIMINADAS', index: 4 } },
      ],
    }),
  });

  if (!createRes.ok) {
    const errText = await createRes.text();
    throw new GoogleWorkspaceError(
      `No se pudo crear la hoja en Google Drive: ${errText}`,
      createRes.status
    );
  }

  const created = (await createRes.json()) as {
    spreadsheetId: string;
    spreadsheetUrl?: string;
  };

  await saveSpreadsheetSnapshot(accessToken, created.spreadsheetId, snapshot);

  return {
    id: created.spreadsheetId,
    name: title,
    webViewLink:
      created.spreadsheetUrl ??
      `https://docs.google.com/spreadsheets/d/${created.spreadsheetId}/edit`,
  };
}

export async function findOrCreatePersonalSpreadsheet(
  accessToken: string
): Promise<{ sheet: DriveSheetSummary; createdNew: boolean }> {
  const query = encodeURIComponent(
    `name = '${PERSONAL_SHEET_TITLE}' and mimeType = 'application/vnd.google-apps.spreadsheet' and trashed = false`
  );
  const searchRes = await googleFetch(
    `${DRIVE_FILES_API}?q=${query}&fields=files(id,name,webViewLink)&orderBy=modifiedTime desc`,
    accessToken
  );

  if (searchRes.ok) {
    const data = (await searchRes.json()) as { files?: DriveSheetSummary[] };
    if (data.files && data.files.length > 0) {
      return { sheet: data.files[0], createdNew: false };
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

  const sheet = await createRepertoireSpreadsheet(accessToken, PERSONAL_SHEET_TITLE, {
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
    `name contains 'Grupo:' and mimeType = 'application/vnd.google-apps.spreadsheet' and trashed = false`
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
    .map(({ id, name, webViewLink }) => ({ id, name, webViewLink }));
}

export async function findOrCreateGroupSpreadsheet(
  accessToken: string,
  groupName: string,
  initialSnapshot?: AtrilRepertoireSnapshot
): Promise<{ sheet: DriveSheetSummary; createdNew: boolean }> {
  const safeName = formatGroupDisplayName(groupName) || 'MI BANDA';
  const title = `Grupo: ${safeName}`;
  const existingGroups = await listUserGroupSpreadsheets(accessToken);
  const existingMatch = existingGroups.find(
    (g) => formatGroupDisplayName(g.name) === safeName
  );
  if (existingMatch) {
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
  spreadsheetId: string
): Promise<void> {
  const cleanId = spreadsheetId.trim();
  invalidateSpreadsheetCache(cleanId);
  const deletedAtIso = new Date().toISOString();

  // 1) Write explicit deleted: true / status: "DELETED" inside CONFIG before trashing
  try {
    const configReadRes = await googleFetch(
      `${SHEETS_API}/${encodeURIComponent(cleanId)}/values/CONFIG!A1:B100`,
      accessToken
    );
    if (configReadRes.status === 401) {
      throw new GoogleWorkspaceError(
        'No se pudo confirmar la conexión con Google Drive para eliminar el grupo.',
        401
      );
    }
    if (configReadRes.status === 404) {
      return;
    }

    let existingRows: string[][] = [];
    if (configReadRes.ok) {
      const configData = (await configReadRes.json()) as { values?: string[][] };
      existingRows = configData.values ?? [];
    }

    let ritmoOrderVal = '[]';
    let parsedAccess: Record<string, unknown> = {
      restrictedToMembers: false,
      members: [],
      blockedEmails: [],
      joinedDevices: [],
      blockedDevices: [],
    };
    for (let i = 1; i < existingRows.length; i++) {
      const row = existingRows[i];
      const clave = String(row?.[0] ?? '').trim().toLowerCase();
      if ((clave === 'ritmo_order' || clave === 'ritmosorder') && row?.[1]) {
        ritmoOrderVal = String(row[1]);
      } else if (clave === 'group_access' && row?.[1]) {
        parsedAccess = safeJsonParse<Record<string, unknown>>(String(row[1]), parsedAccess);
      }
    }

    const updatedAccess = {
      ...parsedAccess,
      deleted: true,
      status: 'DELETED',
      deletedAt: deletedAtIso,
    };

    await googleFetch(
      `${SHEETS_API}/${encodeURIComponent(cleanId)}/values/CONFIG!A1?valueInputOption=RAW`,
      accessToken,
      {
        method: 'PUT',
        body: JSON.stringify({
          values: [
            ['CLAVE', 'VALOR'],
            ['ritmo_order', ritmoOrderVal],
            ['group_access', JSON.stringify(updatedAccess)],
            ['group_status', 'DELETED'],
          ],
        }),
      }
    ).catch(() => {});
  } catch (err) {
    if (err instanceof GoogleWorkspaceError && err.status === 401) {
      throw err;
    }
    // Continue trashing in Drive even if sheet CONFIG write fails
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
  if (res.status === 404) {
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
  spreadsheetId: string
): Promise<{
  isPublicAnyone: boolean;
  anyonePermissionId?: string;
  users: DrivePermissionEntry[];
}> {
  const res = await googleFetch(
    `${DRIVE_FILES_API}/${spreadsheetId}/permissions?fields=permissions(id,type,role,emailAddress,displayName)`,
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

export async function enableGroupLinkSharing(
  accessToken: string,
  spreadsheetId: string
): Promise<void> {
  const existing = await listSpreadsheetPermissions(accessToken, spreadsheetId).catch(() => null);
  if (existing?.isPublicAnyone) {
    return;
  }
  const res = await googleFetch(
    `${DRIVE_FILES_API}/${spreadsheetId}/permissions`,
    accessToken,
    {
      method: 'POST',
      body: JSON.stringify({
        role: 'reader',
        type: 'anyone',
      }),
    }
  );
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`No se pudo habilitar el enlace compartido en Drive: ${errText}`);
  }
}

export async function disableAnyonePublicSharing(
  accessToken: string,
  spreadsheetId: string
): Promise<void> {
  const perms = await listSpreadsheetPermissions(accessToken, spreadsheetId);
  if (!perms.anyonePermissionId) return;
  const res = await googleFetch(
    `${DRIVE_FILES_API}/${spreadsheetId}/permissions/${encodeURIComponent(perms.anyonePermissionId)}`,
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
  spreadsheetId: string,
  email: string
): Promise<DrivePermissionEntry | null> {
  const cleanEmail = email.trim().toLowerCase();
  if (!cleanEmail) return null;
  const res = await googleFetch(
    `${DRIVE_FILES_API}/${spreadsheetId}/permissions?sendNotificationEmail=false`,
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
  spreadsheetId: string,
  permissionId?: string,
  email?: string
): Promise<void> {
  let targetId = permissionId;
  if (!targetId && email) {
    const perms = await listSpreadsheetPermissions(accessToken, spreadsheetId);
    const found = perms.users.find(
      (u) => u.emailAddress?.toLowerCase() === email.trim().toLowerCase()
    );
    targetId = found?.id;
  }
  if (!targetId) return;
  const res = await googleFetch(
    `${DRIVE_FILES_API}/${spreadsheetId}/permissions/${encodeURIComponent(targetId)}`,
    accessToken,
    { method: 'DELETE' }
  );
  if (!res.ok && res.status !== 404) {
    const errText = await res.text();
    throw new Error(`No se pudo revocar el acceso en Google Drive: ${errText}`);
  }
}

function safeJsonParse<T>(raw: string | undefined, fallback: T): T {
  if (!raw) return fallback;
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    return fallback;
  }
}

export function parseAtrilSnapshotFromRows(params: {
  cancioneroRows: string[][];
  repertorioRows: string[][];
  tonosRows: string[][];
  configRows: string[][];
  legacyListRows?: string[][];
  legacySongRows?: string[][];
}): AtrilRepertoireSnapshot {
  const songs: Song[] = [];

  if (params.cancioneroRows.length > 0) {
    const first = params.cancioneroRows[0].map((h) => String(h || '').trim().toUpperCase());
    const hasHeader =
      first.includes('ID') || first.includes('TITULO') || first.includes('ESTRUCTURA');
    const startRow = hasHeader ? 1 : 0;

    const idxId = hasHeader && first.indexOf('ID') !== -1 ? first.indexOf('ID') : 0;
    const idxOrden = hasHeader && first.indexOf('ORDEN') !== -1 ? first.indexOf('ORDEN') : 1;
    const idxTitulo = hasHeader && first.indexOf('TITULO') !== -1 ? first.indexOf('TITULO') : 2;
    const idxTono =
      hasHeader && first.indexOf('TONO_ORIGINAL') !== -1
        ? first.indexOf('TONO_ORIGINAL')
        : hasHeader && first.indexOf('TONO') !== -1
          ? first.indexOf('TONO')
          : 3;
    const idxModalidad =
      hasHeader && first.indexOf('MODALIDAD') !== -1 ? first.indexOf('MODALIDAD') : 4;
    const idxGenero = hasHeader && first.indexOf('GENERO') !== -1 ? first.indexOf('GENERO') : 5;
    const idxRitmo = hasHeader && first.indexOf('RITMO') !== -1 ? first.indexOf('RITMO') : 6;
    const idxLetra =
      hasHeader && first.indexOf('ESTRUCTURA') !== -1
        ? first.indexOf('ESTRUCTURA')
        : hasHeader && first.indexOf('LETRA') !== -1
          ? first.indexOf('LETRA')
          : 7;

    for (let i = startRow; i < params.cancioneroRows.length; i++) {
      const row = params.cancioneroRows[i];
      if (!row) continue;
      const id = String(row[idxId] ?? '').trim();
      const titulo = String(row[idxTitulo] ?? '').trim().toUpperCase();
      if (!id && !titulo) continue;
      songs.push({
        id: id || String(i),
        orden: Number(row[idxOrden]) || i,
        titulo: titulo || `TEMA ${id || i}`,
        tonoOriginal: String(row[idxTono] ?? 'C').trim().toUpperCase() || 'C',
        modalidad: String(row[idxModalidad] ?? 'MAYOR').trim().toUpperCase() || 'MAYOR',
        genero: String(row[idxGenero] ?? 'GENERAL').trim().toUpperCase() || 'GENERAL',
        ritmo: String(row[idxRitmo] ?? 'GENERAL').trim().toUpperCase() || 'GENERAL',
        letraConAcordes: String(row[idxLetra] ?? ''),
        tonosCantantes: {},
      });
    }
    const sorted = sortSongsCorrelative(songs);
    songs.splice(0, songs.length, ...sorted);
  } else if (params.legacySongRows && params.legacySongRows.length > 0) {
    for (let i = 0; i < params.legacySongRows.length; i++) {
      const row = params.legacySongRows[i];
      if (!row || row.length < 3) continue;
      if (i === 0 && row[0]?.toLowerCase() === 'id' && row[2]?.toLowerCase() === 'titulo') {
        continue;
      }
      const titulo = String(row[2] ?? '').trim().toUpperCase();
      if (!titulo) continue;
      songs.push({
        id: String(row[0] ?? i).trim(),
        orden: i,
        titulo,
        tonoOriginal: String(row[4] ?? 'C').trim().toUpperCase() || 'C',
        modalidad: 'MAYOR',
        genero: 'GENERAL',
        ritmo: 'GENERAL',
        letraConAcordes: String(row[6] ?? ''),
        tonosCantantes: {},
      });
    }
  }

  for (let i = 1; i < params.tonosRows.length; i++) {
    const row = params.tonosRows[i];
    if (!row) continue;
    const songId = String(row[0] ?? '').trim();
    const cantante = String(row[1] ?? '').trim().toUpperCase();
    const tono = String(row[2] ?? '').trim().toUpperCase();
    if (!songId || !cantante || !tono) continue;
    const targetSong = songs.find((s) => String(s.id) === songId);
    if (targetSong) {
      targetSong.tonosCantantes[cantante] = tono;
    }
  }

  let repertorios: RepertoriosMap = {};
  if (params.repertorioRows.length > 1) {
    for (let i = 1; i < params.repertorioRows.length; i++) {
      const row = params.repertorioRows[i];
      if (!row) continue;
      const idRep = String(row[0] ?? '').trim().toLowerCase();
      if (!idRep) continue;

      const rawCanciones = String(row[3] ?? '').trim();
      let cancionesArr: string[] = [];
      if (rawCanciones.startsWith('[')) {
        cancionesArr = safeJsonParse<string[]>(rawCanciones, []).map(String);
      } else if (rawCanciones) {
        cancionesArr = rawCanciones
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
      }

      const item: RepertoireItem = {
        id: idRep,
        nombre: String(row[1] || idRep.toUpperCase()).toUpperCase(),
        cantante: String(row[2] || '').toUpperCase().trim(),
        canciones: cancionesArr,
        cantantesCanciones: safeJsonParse<Record<string, string>>(row[4], {}),
        colores: safeJsonParse<Record<string, string>>(row[5], {}),
      };
      repertorios[idRep] = item;
    }
  }
  if (Object.keys(repertorios).length === 0) {
    repertorios = cloneDefaultRepertoires();
  }

  let ritmosOrder: string[] = [];
  let groupAccess: GroupAccessConfig | undefined;
  for (let i = 1; i < params.configRows.length; i++) {
    const row = params.configRows[i];
    if (!row) continue;
    const clave = String(row[0] ?? '').trim().toLowerCase();
    if (clave === 'ritmo_order' || clave === 'ritmosorder') {
      const raw = String(row[1] ?? '').trim();
      if (raw.startsWith('[')) {
        ritmosOrder = safeJsonParse<string[]>(raw, []).map((s) => String(s).trim().toUpperCase());
      } else if (raw) {
        ritmosOrder = raw
          .split(',')
          .map((s) => s.trim().toUpperCase())
          .filter(Boolean);
      }
    } else if (clave === 'group_access') {
      const raw = String(row[1] ?? '').trim();
      const parsed = safeJsonParse<Partial<GroupAccessConfig>>(raw, {});
      groupAccess = {
        ...(groupAccess ?? {}),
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
        ...(parsed.deleted || groupAccess?.deleted ? { deleted: true } : {}),
        ...(typeof parsed.status === 'string' && parsed.status.trim()
          ? { status: parsed.status.trim().toUpperCase() }
          : groupAccess?.status
            ? { status: groupAccess.status }
            : {}),
        ...(typeof parsed.deletedAt === 'string' && parsed.deletedAt.trim()
          ? { deletedAt: parsed.deletedAt.trim() }
          : {}),
      };
    } else if (clave === 'group_status') {
      const statusVal = String(row[1] ?? '').trim().toUpperCase();
      if (statusVal === 'DELETED') {
        groupAccess = {
          ...(groupAccess ?? {
            restrictedToMembers: false,
            members: [],
            blockedEmails: [],
          }),
          deleted: true,
          status: 'DELETED',
        };
      }
    }
  }

  return {
    songs,
    repertorios,
    ritmosOrder: ritmosOrder.length > 0 ? ritmosOrder : [...DEFAULT_RITMOS_ORDER],
    groupAccess,
  };
}

export async function loadSpreadsheetSnapshot(
  accessToken: string,
  spreadsheetId: string,
  options?: { forceRefresh?: boolean; maxAgeMs?: number }
): Promise<{ title: string; snapshot: AtrilRepertoireSnapshot }> {
  const cleanId = spreadsheetId.trim();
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
      `${SHEETS_API}/${encodeURIComponent(cleanId)}?fields=properties.title,sheets.properties.title`,
      accessToken
    );
    if (!metaRes.ok) {
      if (metaRes.status === 401) {
        throw new GoogleWorkspaceError(
          'No se pudo sincronizar con Google Drive en este momento.',
          401
        );
      }
      if (metaRes.status === 404) {
        throw new GroupDeletedError(
          'El administrador eliminó este grupo o ya no existe en Google Drive.'
        );
      }
      throw new GoogleWorkspaceError(
        'No se pudo leer la hoja de cálculo. Verifica los permisos del enlace.',
        metaRes.status
      );
    }

    const meta = (await metaRes.json()) as {
      properties?: { title?: string };
      sheets?: Array<{ properties?: { title?: string } }>;
    };

    const tabTitles = (meta.sheets ?? [])
      .map((s) => s.properties?.title)
      .filter((t): t is string => Boolean(t));

    const findTab = (name: string) =>
      tabTitles.find((t) => t.trim().toUpperCase() === name.toUpperCase());

    const tabSpecs: Array<{
      key: 'cancionero' | 'repertorios' | 'tonos' | 'config' | 'legacyList' | 'legacySong';
      tab: string | undefined;
      rangeSuffix: string;
    }> = [
      { key: 'cancionero', tab: findTab('CANCIONERO'), rangeSuffix: 'A1:H3000' },
      { key: 'repertorios', tab: findTab('REPERTORIOS'), rangeSuffix: 'A1:F200' },
      { key: 'tonos', tab: findTab('TONOS CANTANTES'), rangeSuffix: 'A1:C3000' },
      { key: 'config', tab: findTab('CONFIG'), rangeSuffix: 'A1:B100' },
      { key: 'legacyList', tab: findTab('Listas'), rangeSuffix: 'A1:D200' },
      { key: 'legacySong', tab: findTab('Canciones'), rangeSuffix: 'A1:H2000' },
    ];

    const activeSpecs = tabSpecs.filter((spec): spec is typeof spec & { tab: string } =>
      Boolean(spec.tab)
    );

    const rowsByKey: Record<typeof tabSpecs[number]['key'], string[][]> = {
      cancionero: [],
      repertorios: [],
      tonos: [],
      config: [],
      legacyList: [],
      legacySong: [],
    };

    if (activeSpecs.length > 0) {
      const rangeParams = activeSpecs
        .map((spec) => {
          const safeTab = `'${spec.tab.replace(/'/g, "''")}'`;
          return `ranges=${encodeURIComponent(`${safeTab}!${spec.rangeSuffix}`)}`;
        })
        .join('&');

      const batchRes = await googleFetch(
        `${SHEETS_API}/${encodeURIComponent(cleanId)}/values:batchGet?${rangeParams}`,
        accessToken
      );

      if (!batchRes.ok) {
        if (batchRes.status === 401) {
          throw new GoogleWorkspaceError(
            'No se pudo sincronizar con Google Drive en este momento.',
            401
          );
        }
        throw new GoogleWorkspaceError(
          'No se pudieron leer las pestañas de la hoja de cálculo.',
          batchRes.status
        );
      }

      const batchData = (await batchRes.json()) as {
        valueRanges?: Array<{ values?: string[][] }>;
      };

      activeSpecs.forEach((spec, idx) => {
        rowsByKey[spec.key] = batchData.valueRanges?.[idx]?.values ?? [];
      });
    }

    const snapshot = parseAtrilSnapshotFromRows({
      cancioneroRows: rowsByKey.cancionero,
      repertorioRows: rowsByKey.repertorios,
      tonosRows: rowsByKey.tonos,
      configRows: rowsByKey.config,
      legacyListRows: rowsByKey.legacyList,
      legacySongRows: rowsByKey.legacySong,
    });

    if (snapshot.groupAccess?.deleted || snapshot.groupAccess?.status === 'DELETED') {
      throw new GroupDeletedError('El administrador eliminó este grupo.');
    }

    const result = {
      title: meta.properties?.title ?? 'Atril Repertorio',
      snapshot,
    };

    snapshotMemoryCache.set(cleanId, {
      ...result,
      fetchedAt: Date.now(),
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
  spreadsheetId: string,
  snapshot: AtrilRepertoireSnapshot,
  deletedSongBackup?: Song
): Promise<void> {
  const metaRes = await googleFetch(
    `${SHEETS_API}/${spreadsheetId}?fields=sheets.properties.title`,
    accessToken
  );
  if (!metaRes.ok) {
    throw new GoogleWorkspaceError(
      metaRes.status === 401
        ? 'No se pudo guardar en Google Drive en este momento.'
        : 'No se pudo acceder a la hoja para guardar los cambios.',
      metaRes.status
    );
  }

  const meta = (await metaRes.json()) as {
    sheets?: Array<{ properties?: { title?: string } }>;
  };
  const tabTitles = new Set(
    (meta.sheets ?? [])
      .map((s) => s.properties?.title)
      .filter((t): t is string => Boolean(t))
  );

  const requiredTabs = [
    'CANCIONERO',
    'REPERTORIOS',
    'TONOS CANTANTES',
    'CONFIG',
    'PAPELERA_ELIMINADAS',
  ];
  const addRequests: Array<{ addSheet: { properties: { title: string } } }> = [];
  for (const tab of requiredTabs) {
    if (!tabTitles.has(tab)) {
      addRequests.push({ addSheet: { properties: { title: tab } } });
    }
  }
  if (addRequests.length > 0) {
    await googleFetch(`${SHEETS_API}/${spreadsheetId}:batchUpdate`, accessToken, {
      method: 'POST',
      body: JSON.stringify({ requests: addRequests }),
    });
  }

  const cancioneroValues: string[][] = [
    ['ID', 'ORDEN', 'TITULO', 'TONO_ORIGINAL', 'MODALIDAD', 'GENERO', 'RITMO', 'ESTRUCTURA'],
    ...snapshot.songs.map((s, idx) => [
      String(s.id),
      String(s.orden || idx + 1),
      s.titulo,
      s.tonoOriginal,
      s.modalidad,
      s.genero,
      s.ritmo,
      s.letraConAcordes,
    ]),
  ];

  const tonosValues: string[][] = [['ID', 'CANTANTE', 'TONO']];
  for (const song of snapshot.songs) {
    for (const [cantante, tono] of Object.entries(song.tonosCantantes || {})) {
      if (cantante && tono) {
        tonosValues.push([
          String(song.id),
          cantante.toUpperCase().trim(),
          tono.toUpperCase().trim(),
        ]);
      }
    }
  }

  const repertorioValues: string[][] = [
    ['ID_REPERTORIO', 'NOMBRE', 'CANTANTE', 'CANCIONES', 'CANTANTES_CANCIONES', 'COLORES'],
    ...Object.entries(snapshot.repertorios).map(([idRep, rep]) => [
      idRep,
      rep.nombre || idRep.toUpperCase(),
      rep.cantante || '',
      JSON.stringify(rep.canciones || []),
      JSON.stringify(rep.cantantesCanciones || {}),
      JSON.stringify(rep.colores || {}),
    ]),
  ];

  const configValues: string[][] = [
    ['CLAVE', 'VALOR'],
    ['ritmo_order', JSON.stringify(snapshot.ritmosOrder || [])],
    ...(snapshot.groupAccess
      ? [['group_access', JSON.stringify(snapshot.groupAccess)]]
      : []),
    ...(snapshot.groupAccess?.deleted || snapshot.groupAccess?.status === 'DELETED'
      ? [['group_status', 'DELETED']]
      : []),
  ];

  const batchClearRes = await googleFetch(
    `${SHEETS_API}/${encodeURIComponent(spreadsheetId)}/values:batchClear`,
    accessToken,
    {
      method: 'POST',
      body: JSON.stringify({
        ranges: [
          'CANCIONERO!A1:H3000',
          'REPERTORIOS!A1:F200',
          "'TONOS CANTANTES'!A1:C3000",
          'CONFIG!A1:B100',
        ],
      }),
    }
  );
  if (!batchClearRes.ok && batchClearRes.status === 401) {
    throw new GoogleWorkspaceError(
      'No se pudo guardar en Google Drive en este momento.',
      401
    );
  }

  const batchRes = await googleFetch(
    `${SHEETS_API}/${encodeURIComponent(spreadsheetId)}/values:batchUpdate`,
    accessToken,
    {
      method: 'POST',
      body: JSON.stringify({
        valueInputOption: 'RAW',
        data: [
          { range: 'CANCIONERO!A1', values: cancioneroValues },
          { range: 'REPERTORIOS!A1', values: repertorioValues },
          { range: "'TONOS CANTANTES'!A1", values: tonosValues },
          { range: 'CONFIG!A1', values: configValues },
        ],
      }),
    }
  );

  if (!batchRes.ok) {
    const err = await batchRes.text();
    throw new GoogleWorkspaceError(
      `Error al guardar en Google Sheets: ${err}`,
      batchRes.status
    );
  }

  const prevCached = snapshotMemoryCache.get(spreadsheetId.trim());
  snapshotMemoryCache.set(spreadsheetId.trim(), {
    title: prevCached?.title ?? 'Atril Repertorio',
    snapshot,
    fetchedAt: Date.now(),
  });
  configAccessMemoryCache.set(spreadsheetId.trim(), {
    fetchedAt: Date.now(),
    groupAccess: snapshot.groupAccess,
    ritmosOrder: snapshot.ritmosOrder || [...DEFAULT_RITMOS_ORDER],
  });

  if (deletedSongBackup) {
    const existingTrashRes = await googleFetch(
      `${SHEETS_API}/${spreadsheetId}/values/PAPELERA_ELIMINADAS!A1:A2`,
      accessToken
    );
    const existingTrash = existingTrashRes.ok
      ? ((await existingTrashRes.json()) as { values?: string[][] })
      : {};
    if (!existingTrash.values || existingTrash.values.length === 0) {
      await googleFetch(
        `${SHEETS_API}/${spreadsheetId}/values/PAPELERA_ELIMINADAS!A1:append?valueInputOption=RAW`,
        accessToken,
        {
          method: 'POST',
          body: JSON.stringify({
            values: [
              [
                'FECHA_BORRADO',
                'ID',
                'ORDEN',
                'TITULO',
                'TONO_ORIGINAL',
                'MODALIDAD',
                'GENERO',
                'RITMO',
                'ESTRUCTURA',
              ],
            ],
          }),
        }
      );
    }

    await googleFetch(
      `${SHEETS_API}/${spreadsheetId}/values/PAPELERA_ELIMINADAS!A1:append?valueInputOption=RAW`,
      accessToken,
      {
        method: 'POST',
        body: JSON.stringify({
          values: [
            [
              new Date().toISOString(),
              String(deletedSongBackup.id),
              String(deletedSongBackup.orden),
              deletedSongBackup.titulo,
              deletedSongBackup.tonoOriginal,
              deletedSongBackup.modalidad,
              deletedSongBackup.genero,
              deletedSongBackup.ritmo,
              deletedSongBackup.letraConAcordes,
            ],
          ],
        }),
      }
    );
  }
}

/**
 * Lightweight 1-call read of CONFIG!A1:B100 for real-time member/blacklist polling
 * without fetching all song tabs.
 */
export async function loadGroupAccessFromSheet(
  accessToken: string,
  spreadsheetId: string,
  options?: { forceRefresh?: boolean; minIntervalMs?: number }
): Promise<{ groupAccess?: GroupAccessConfig; ritmosOrder: string[] }> {
  const cleanId = spreadsheetId.trim();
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
      `${SHEETS_API}/${encodeURIComponent(cleanId)}/values/CONFIG!A1:B100`,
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
        'No se pudo consultar la configuración del grupo.',
        res.status
      );
    }

    const data = (await res.json()) as { values?: string[][] };
    const parsed = parseAtrilSnapshotFromRows({
      cancioneroRows: [],
      repertorioRows: [],
      tonosRows: [],
      configRows: data.values ?? [],
    });

    if (parsed.groupAccess?.deleted || parsed.groupAccess?.status === 'DELETED') {
      throw new GroupDeletedError('El administrador eliminó este grupo.');
    }

    const result = {
      groupAccess: parsed.groupAccess,
      ritmosOrder: parsed.ritmosOrder,
    };
    configAccessMemoryCache.set(cleanId, {
      fetchedAt: Date.now(),
      ...result,
    });
    const prevSnap = snapshotMemoryCache.get(cleanId);
    if (prevSnap) {
      snapshotMemoryCache.set(cleanId, {
        ...prevSnap,
        snapshot: {
          ...prevSnap.snapshot,
          groupAccess: parsed.groupAccess,
        },
        fetchedAt: Date.now(),
      });
    }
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
 * Lightweight 1-call update of CONFIG!A1:B10 so the Admin backs up newly joined devices
 * into the group's Google Sheet without overwriting songs or repertorios.
 */
export async function saveGroupAccessConfigToSheet(
  accessToken: string,
  spreadsheetId: string,
  groupAccess: GroupAccessConfig,
  ritmosOrder: string[] = [...DEFAULT_RITMOS_ORDER]
): Promise<void> {
  const cleanId = spreadsheetId.trim();
  const configValues: string[][] = [
    ['CLAVE', 'VALOR'],
    ['ritmo_order', JSON.stringify(ritmosOrder)],
    ['group_access', JSON.stringify(groupAccess)],
    ...(groupAccess.deleted || groupAccess.status === 'DELETED'
      ? [['group_status', 'DELETED']]
      : []),
  ];

  const putRes = await googleFetch(
    `${SHEETS_API}/${encodeURIComponent(cleanId)}/values/CONFIG!A1?valueInputOption=RAW`,
    accessToken,
    {
      method: 'PUT',
      body: JSON.stringify({
        range: 'CONFIG!A1',
        values: configValues,
      }),
    }
  );

  if (!putRes.ok) {
    if (putRes.status === 401) {
      throw new GoogleWorkspaceError(
        'No se pudo respaldar el acceso en Google Drive en este momento.',
        401
      );
    }
    throw new GoogleWorkspaceError(
      'No se pudo respaldar el registro de integrantes en la hoja del grupo.',
      putRes.status
    );
  }

  configAccessMemoryCache.set(cleanId, {
    fetchedAt: Date.now(),
    groupAccess,
    ritmosOrder,
  });
  const prevSnap = snapshotMemoryCache.get(cleanId);
  if (prevSnap) {
    snapshotMemoryCache.set(cleanId, {
      ...prevSnap,
      snapshot: {
        ...prevSnap.snapshot,
        groupAccess,
      },
      fetchedAt: Date.now(),
    });
  }
}

export async function loadPublicGroupSpreadsheet(
  spreadsheetId: string,
  accessToken?: string | null,
  options?: {
    forceRefresh?: boolean;
    skipTitleProbe?: boolean;
    minIntervalMs?: number;
    preferPublicFirst?: boolean;
  }
): Promise<{ title: string; snapshot: AtrilRepertoireSnapshot }> {
  const cleanId = spreadsheetId.trim();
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
      if (accessToken && !options?.preferPublicFirst) {
      try {
        const result = await loadSpreadsheetSnapshot(accessToken, cleanId, {
          forceRefresh: options?.forceRefresh,
        });
        publicGroupMemoryCache.set(cleanId, {
          ...result,
          fetchedAt: Date.now(),
        });
        return result;
      } catch (err) {
        if (err instanceof GroupDeletedError) {
          publicGroupMemoryCache.delete(cleanId);
          throw err;
        }
        if (err instanceof GoogleWorkspaceError && err.status === 429) {
          throw err;
        }
        // Fall back to public CSV reader when private token lacks access or fails non-429
      }
    }

    const remainingPublicCooldown = public429CooldownUntilMs - Date.now();
    if (remainingPublicCooldown > 0) {
      const secs = Math.max(1, Math.ceil(remainingPublicCooldown / 1000));
      throw new GoogleWorkspaceError(
        `Límite temporal de consultas públicas de Google Sheets (429). Reintentando en ${secs}s.`,
        429,
        remainingPublicCooldown
      );
    }

    let cancioneroCsv: string | null = null;
    let repertoriosCsv: string | null = null;
    let tonosCsv: string | null = null;
    let configCsv: string | null = null;
    let legacyListasCsv: string | null = null;
    let legacyCancionesCsv: string | null = null;
    let fallbackCsv: string | null = null;
    const cacheBust = Boolean(options?.forceRefresh);

    try {
      [cancioneroCsv, repertoriosCsv, tonosCsv, configCsv] = await Promise.all([
        fetchPublicSheetTabCsv(cleanId, 'CANCIONERO', cacheBust),
        fetchPublicSheetTabCsv(cleanId, 'REPERTORIOS', cacheBust),
        fetchPublicSheetTabCsv(cleanId, 'TONOS CANTANTES', cacheBust),
        fetchPublicSheetTabCsv(cleanId, 'CONFIG', cacheBust),
      ]);

      if (configCsv) {
        const configOnlySnap = parseAtrilSnapshotFromRows({
          cancioneroRows: [],
          repertorioRows: [],
          tonosRows: [],
          configRows: parseCsvRows(configCsv),
        });
        if (configOnlySnap.groupAccess?.deleted || configOnlySnap.groupAccess?.status === 'DELETED') {
          publicGroupMemoryCache.delete(cleanId);
          throw new GroupDeletedError('El administrador eliminó este grupo.');
        }
      }

      if (!cancioneroCsv) {
        [legacyListasCsv, legacyCancionesCsv] = await Promise.all([
          fetchPublicSheetTabCsv(cleanId, 'Listas', cacheBust),
          fetchPublicSheetTabCsv(cleanId, 'Canciones', cacheBust),
        ]);
      }

      if (!cancioneroCsv && !legacyCancionesCsv) {
        fallbackCsv = await fetchPublicSheetTabCsv(cleanId, undefined, cacheBust);
      }
    } catch (err) {
      if (err instanceof GroupDeletedError) {
        throw err;
      }
      if (err instanceof Error && err.message === 'RATE_LIMIT_429') {
        publicConsecutive429Count += 1;
        const backoffMs = compute429BackoffMs(publicConsecutive429Count);
        public429CooldownUntilMs = Date.now() + backoffMs;
        const secs = Math.max(1, Math.ceil(backoffMs / 1000));
        throw new GoogleWorkspaceError(
          `Google Sheets limitó temporalmente las consultas públicas (429). Pausando ${secs}s.`,
          429,
          backoffMs
        );
      }
      throw err;
    }

    if (cancioneroCsv || legacyCancionesCsv || fallbackCsv) {
      publicConsecutive429Count = 0;
      public429CooldownUntilMs = 0;

      const cachedTitle = publicGroupMemoryCache.get(cleanId)?.title;
      let resolvedTitle = cachedTitle || 'Grupo Compartido - Atril';

      if (!options?.skipTitleProbe || !cachedTitle) {
        try {
          const htmlRes = await fetch(
            `https://docs.google.com/spreadsheets/d/${encodeURIComponent(cleanId)}/htmlview`,
            { redirect: 'follow', cache: 'no-store' }
          );
          if (htmlRes.status === 404 || htmlRes.status === 410) {
            publicGroupMemoryCache.delete(cleanId);
            throw new GroupDeletedError('El administrador eliminó este grupo.');
          }
          if (htmlRes.ok) {
            const html = await htmlRes.text();
            if (isDeletedDriveHtml(html)) {
              publicGroupMemoryCache.delete(cleanId);
              throw new GroupDeletedError('El administrador eliminó este grupo.');
            }
            const extracted = extractSpreadsheetTitleFromHtml(html);
            if (extracted) resolvedTitle = extracted;
          }
        } catch (err) {
          if (err instanceof GroupDeletedError) throw err;
          // Optional title probe fallback
        }
      }

      const snapshot = parseAtrilSnapshotFromRows({
        cancioneroRows: cancioneroCsv ? parseCsvRows(cancioneroCsv) : [],
        repertorioRows: repertoriosCsv ? parseCsvRows(repertoriosCsv) : [],
        tonosRows: tonosCsv ? parseCsvRows(tonosCsv) : [],
        configRows: configCsv ? parseCsvRows(configCsv) : [],
        legacyListRows: legacyListasCsv ? parseCsvRows(legacyListasCsv) : [],
        legacySongRows:
          legacyCancionesCsv || fallbackCsv
            ? parseCsvRows(legacyCancionesCsv ?? fallbackCsv ?? '')
            : [],
      });

      if (snapshot.groupAccess?.deleted || snapshot.groupAccess?.status === 'DELETED') {
        publicGroupMemoryCache.delete(cleanId);
        throw new GroupDeletedError('El administrador eliminó este grupo.');
      }

      const result = {
        title: resolvedTitle,
        snapshot,
      };
      publicGroupMemoryCache.set(cleanId, {
        ...result,
        fetchedAt: Date.now(),
      });

      return result;
    }

    // Check if the spreadsheet was trashed or permanently removed (404/410)
    if (await probePublicSheetDeleted(cleanId)) {
      publicGroupMemoryCache.delete(cleanId);
      throw new GroupDeletedError('El administrador eliminó este grupo.');
    }

    if (accessToken && options?.preferPublicFirst) {
      try {
        const metaRes = await googleFetch(
          `${DRIVE_FILES_API}/${encodeURIComponent(cleanId)}?fields=id,trashed,appProperties`,
          accessToken
        );
        if (metaRes.status === 404 || metaRes.status === 410) {
          publicGroupMemoryCache.delete(cleanId);
          throw new GroupDeletedError('El administrador eliminó este grupo.');
        }
        if (metaRes.ok) {
          const meta = (await metaRes.json()) as {
            trashed?: boolean;
            appProperties?: Record<string, string>;
          };
          if (meta.trashed || meta.appProperties?.atrilDeleted === 'true') {
            publicGroupMemoryCache.delete(cleanId);
            throw new GroupDeletedError('El administrador eliminó este grupo.');
          }
        }

        const result = await loadSpreadsheetSnapshot(accessToken, cleanId, {
          forceRefresh: options?.forceRefresh,
        });
        publicGroupMemoryCache.set(cleanId, {
          ...result,
          fetchedAt: Date.now(),
        });
        return result;
      } catch (err) {
        if (err instanceof GroupDeletedError) {
          publicGroupMemoryCache.delete(cleanId);
          throw err;
        }
        if (err instanceof GoogleWorkspaceError && err.status === 429) {
          throw err;
        }
      }
    }

    throw new Error(
      'La hoja compartida requiere permiso de visualización ("Cualquier persona con el enlace puede ver") o iniciar sesión con Google.'
    );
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
