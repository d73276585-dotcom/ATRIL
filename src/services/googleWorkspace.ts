import type {
  AtrilRepertoireSnapshot,
  DriveLicenseConfig,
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
import {
  DEVICE_ALREADY_BOUND_ERROR,
  parseCsvRows,
  validateDriveDeviceBinding,
} from '../utils/activation';
import {
  extractSpreadsheetTitleFromHtml,
  fetchPublicSheetTabCsv,
} from './googleSheetsPublic';
import { loadGroupSnapshotFromFirestore } from './firebaseDb';
import { sortSongsCorrelative } from '../utils/correlativeOrder';

const DRIVE_FILES_API = 'https://www.googleapis.com/drive/v3/files';
const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3/files';
const SHEETS_API = 'https://sheets.googleapis.com/v4/spreadsheets';

const PERSONAL_SHEET_TITLE = 'Mi Repertorio - Atril';
const ATRIL_APP_FOLDER_NAME = 'ATRIL';
const ATRIL_LICENSE_CONFIG_FILENAME = 'atril_config_licencia.json';

export interface DriveSheetSummary {
  id: string;
  name: string;
  webViewLink?: string;
}

export class GoogleWorkspaceError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'GoogleWorkspaceError';
    this.status = status;
  }
}

export class DeviceConflictError extends Error {
  constructor(message = DEVICE_ALREADY_BOUND_ERROR) {
    super(message);
    this.name = 'DeviceConflictError';
  }
}

async function googleFetch(
  url: string,
  accessToken: string,
  init?: RequestInit
): Promise<Response> {
  return fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
}

async function findOrCreateAtrilAppFolder(accessToken: string): Promise<string> {
  const query = encodeURIComponent(
    `name = '${ATRIL_APP_FOLDER_NAME}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`
  );
  const searchRes = await googleFetch(
    `${DRIVE_FILES_API}?q=${query}&fields=files(id,name)&orderBy=modifiedTime desc`,
    accessToken
  );
  if (searchRes.ok) {
    const data = (await searchRes.json()) as { files?: Array<{ id: string; name: string }> };
    if (data.files && data.files.length > 0) {
      return data.files[0].id;
    }
  } else if (searchRes.status === 401) {
    throw new GoogleWorkspaceError('La sesión de Google Drive expiró.', 401);
  }

  const createRes = await googleFetch(DRIVE_FILES_API, accessToken, {
    method: 'POST',
    body: JSON.stringify({
      name: ATRIL_APP_FOLDER_NAME,
      mimeType: 'application/vnd.google-apps.folder',
    }),
  });
  if (!createRes.ok) {
    const errText = await createRes.text();
    throw new Error(`No se pudo crear la carpeta de ATRIL en Google Drive: ${errText}`);
  }
  const created = (await createRes.json()) as { id: string };
  return created.id;
}

export async function readDriveLicenseConfig(
  accessToken: string
): Promise<{ fileId: string; config: DriveLicenseConfig } | null> {
  const query = encodeURIComponent(
    `name = '${ATRIL_LICENSE_CONFIG_FILENAME}' and trashed = false`
  );
  const searchRes = await googleFetch(
    `${DRIVE_FILES_API}?q=${query}&fields=files(id,name,modifiedTime)&orderBy=modifiedTime desc`,
    accessToken
  );
  if (!searchRes.ok) {
    if (searchRes.status === 401) {
      throw new GoogleWorkspaceError('La sesión de Google Drive expiró.', 401);
    }
    return null;
  }

  const data = (await searchRes.json()) as { files?: Array<{ id: string }> };
  const fileId = data.files?.[0]?.id;
  if (!fileId) return null;

  const mediaRes = await fetch(`${DRIVE_FILES_API}/${encodeURIComponent(fileId)}?alt=media`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!mediaRes.ok) {
    if (mediaRes.status === 401) {
      throw new GoogleWorkspaceError('La sesión de Google Drive expiró.', 401);
    }
    return null;
  }

  try {
    const parsed = (await mediaRes.json()) as Partial<DriveLicenseConfig>;
    if (parsed && typeof parsed.authorizedDeviceId === 'string' && parsed.authorizedDeviceId.trim()) {
      return {
        fileId,
        config: {
          app: 'ATRIL',
          version: 2,
          authorizedDeviceId: parsed.authorizedDeviceId.trim().toUpperCase(),
          email: String(parsed.email || '').trim().toLowerCase(),
          deviceCode: String(parsed.deviceCode || '').trim().toUpperCase(),
          activatedAt: String(parsed.activatedAt || new Date().toISOString()),
          updatedAt: String(parsed.updatedAt || new Date().toISOString()),
        },
      };
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Verifies or writes the authorized deviceId inside the user's Google Drive ATRIL folder.
 * Throws DeviceConflictError('Esta cuenta ya está vinculada a otro dispositivo') if Drive already
 * contains a different authorizedDeviceId.
 */
export async function syncOrVerifyDriveLicenseConfig(
  accessToken: string,
  params: {
    deviceId: string;
    email: string;
    deviceCode: string;
    writeIfMissing: boolean;
  }
): Promise<{ status: 'matched' | 'written' | 'unregistered'; config?: DriveLicenseConfig }> {
  const existing = await readDriveLicenseConfig(accessToken);
  if (existing) {
    const check = validateDriveDeviceBinding(existing.config.authorizedDeviceId, params.deviceId);
    if (!check.allowed) {
      throw new DeviceConflictError(check.reason);
    }
    return { status: 'matched', config: existing.config };
  }

  if (!params.writeIfMissing) {
    return { status: 'unregistered' };
  }

  const folderId = await findOrCreateAtrilAppFolder(accessToken);
  const now = new Date().toISOString();
  const payload: DriveLicenseConfig = {
    app: 'ATRIL',
    version: 2,
    authorizedDeviceId: params.deviceId.trim().toUpperCase(),
    email: params.email.trim().toLowerCase(),
    deviceCode: params.deviceCode.trim().toUpperCase(),
    activatedAt: now,
    updatedAt: now,
  };

  const createMetaRes = await googleFetch(DRIVE_FILES_API, accessToken, {
    method: 'POST',
    body: JSON.stringify({
      name: ATRIL_LICENSE_CONFIG_FILENAME,
      parents: [folderId],
      mimeType: 'application/json',
    }),
  });
  if (!createMetaRes.ok) {
    const errText = await createMetaRes.text();
    throw new Error(`No se pudo crear el archivo de licencia en Drive: ${errText}`);
  }
  const createdFile = (await createMetaRes.json()) as { id: string };

  const uploadRes = await fetch(
    `${DRIVE_UPLOAD_API}/${encodeURIComponent(createdFile.id)}?uploadType=media`,
    {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload, null, 2),
    }
  );
  if (!uploadRes.ok) {
    const errText = await uploadRes.text();
    throw new Error(`No se pudo guardar la configuración de licencia en Drive: ${errText}`);
  }

  return { status: 'written', config: payload };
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
    throw new Error(`No se pudo crear la hoja en Google Drive: ${errText}`);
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
    `${DRIVE_FILES_API}?q=${query}&fields=files(id,name,webViewLink)&orderBy=modifiedTime desc`,
    accessToken
  );
  if (!res.ok) return [];
  const data = (await res.json()) as { files?: DriveSheetSummary[] };
  return data.files ?? [];
}

export async function createGroupSpreadsheet(
  accessToken: string,
  groupName: string
): Promise<DriveSheetSummary> {
  const safeName = groupName.trim() || 'Mi Banda';
  const title = `Grupo: ${safeName} - Atril`;
  return createRepertoireSpreadsheet(accessToken, title, {
    songs: SEED_SONGS,
    repertorios: cloneDefaultRepertoires(),
    ritmosOrder: [...DEFAULT_RITMOS_ORDER],
  });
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
        restrictedToMembers: Boolean(parsed.restrictedToMembers),
        members: Array.isArray(parsed.members) ? parsed.members : [],
        blockedEmails: Array.isArray(parsed.blockedEmails)
          ? parsed.blockedEmails.map((e) => String(e).trim().toLowerCase()).filter(Boolean)
          : [],
        joinedDevices: Array.isArray(parsed.joinedDevices) ? parsed.joinedDevices : [],
        blockedDevices: Array.isArray(parsed.blockedDevices) ? parsed.blockedDevices : [],
      };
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
  spreadsheetId: string
): Promise<{ title: string; snapshot: AtrilRepertoireSnapshot }> {
  const metaRes = await googleFetch(
    `${SHEETS_API}/${spreadsheetId}?fields=properties.title,sheets.properties.title`,
    accessToken
  );
  if (!metaRes.ok) {
    if (metaRes.status === 401) {
      throw new GoogleWorkspaceError(
        'La sesión de Google Drive expiró. Reconecta tu cuenta para sincronizar.',
        401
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

  const readTab = async (tab: string | undefined, rangeSuffix: string): Promise<string[][]> => {
    if (!tab) return [];
    const r = await googleFetch(
      `${SHEETS_API}/${spreadsheetId}/values/${encodeURIComponent(tab)}!${rangeSuffix}`,
      accessToken
    );
    if (!r.ok) return [];
    const j = (await r.json()) as { values?: string[][] };
    return j.values ?? [];
  };

  const [cancioneroRows, repertorioRows, tonosRows, configRows, legacyListRows, legacySongRows] =
    await Promise.all([
      readTab(findTab('CANCIONERO'), 'A1:H3000'),
      readTab(findTab('REPERTORIOS'), 'A1:F200'),
      readTab(findTab('TONOS CANTANTES'), 'A1:C3000'),
      readTab(findTab('CONFIG'), 'A1:B100'),
      readTab(findTab('Listas'), 'A1:D200'),
      readTab(findTab('Canciones'), 'A1:H2000'),
    ]);

  const snapshot = parseAtrilSnapshotFromRows({
    cancioneroRows,
    repertorioRows,
    tonosRows,
    configRows,
    legacyListRows,
    legacySongRows,
  });

  return {
    title: meta.properties?.title ?? 'Atril Repertorio',
    snapshot,
  };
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
    throw new Error('No se pudo acceder a la hoja para guardar los cambios.');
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
  ];

  await Promise.all([
    googleFetch(`${SHEETS_API}/${spreadsheetId}/values/CANCIONERO!A1:H3000:clear`, accessToken, {
      method: 'POST',
    }),
    googleFetch(`${SHEETS_API}/${spreadsheetId}/values/REPERTORIOS!A1:F200:clear`, accessToken, {
      method: 'POST',
    }),
    googleFetch(
      `${SHEETS_API}/${spreadsheetId}/values/'TONOS CANTANTES'!A1:C3000:clear`,
      accessToken,
      { method: 'POST' }
    ),
    googleFetch(`${SHEETS_API}/${spreadsheetId}/values/CONFIG!A1:B100:clear`, accessToken, {
      method: 'POST',
    }),
  ]);

  const batchRes = await googleFetch(
    `${SHEETS_API}/${spreadsheetId}/values:batchUpdate`,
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
    throw new Error(`Error al guardar en Google Sheets: ${err}`);
  }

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

export async function loadPublicGroupSpreadsheet(
  spreadsheetId: string,
  accessToken?: string | null
): Promise<{ title: string; snapshot: AtrilRepertoireSnapshot }> {
  if (accessToken) {
    try {
      return await loadSpreadsheetSnapshot(accessToken, spreadsheetId);
    } catch {
      // Fall back to public CSV reader or Firestore
    }
  }

  const [cancioneroCsv, repertoriosCsv, tonosCsv, configCsv] = await Promise.all([
    fetchPublicSheetTabCsv(spreadsheetId, 'CANCIONERO'),
    fetchPublicSheetTabCsv(spreadsheetId, 'REPERTORIOS'),
    fetchPublicSheetTabCsv(spreadsheetId, 'TONOS CANTANTES'),
    fetchPublicSheetTabCsv(spreadsheetId, 'CONFIG'),
  ]);

  let legacyListasCsv: string | null = null;
  let legacyCancionesCsv: string | null = null;
  if (!cancioneroCsv) {
    [legacyListasCsv, legacyCancionesCsv] = await Promise.all([
      fetchPublicSheetTabCsv(spreadsheetId, 'Listas'),
      fetchPublicSheetTabCsv(spreadsheetId, 'Canciones'),
    ]);
  }

  let fallbackCsv: string | null = null;
  if (!cancioneroCsv && !legacyCancionesCsv) {
    fallbackCsv = await fetchPublicSheetTabCsv(spreadsheetId);
  }

  if (cancioneroCsv || legacyCancionesCsv || fallbackCsv) {
    let resolvedTitle = 'Grupo Compartido - Atril';
    try {
      const htmlRes = await fetch(
        `https://docs.google.com/spreadsheets/d/${encodeURIComponent(spreadsheetId)}/htmlview`,
        { redirect: 'follow' }
      );
      if (htmlRes.ok) {
        const html = await htmlRes.text();
        const extracted = extractSpreadsheetTitleFromHtml(html);
        if (extracted) resolvedTitle = extracted;
      }
    } catch {
      // Optional title probe fallback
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

    return {
      title: resolvedTitle,
      snapshot,
    };
  }

  const firestoreGroup = await loadGroupSnapshotFromFirestore(spreadsheetId).catch(() => null);
  if (firestoreGroup) {
    return {
      title: firestoreGroup.title,
      snapshot: firestoreGroup.snapshot,
    };
  }

  throw new Error(
    'La hoja compartida requiere permiso de visualización ("Cualquier persona con el enlace puede ver") o iniciar sesión con Google.'
  );
}
