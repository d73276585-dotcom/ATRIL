import type { GroupDeviceEntry } from '../types/repertoire';
import {
  ACTIVATION_SPREADSHEET_ID,
  encodeGroupShareToken,
  evaluateAppsScriptActivationResponse,
  formatGroupDisplayName,
  GAS_WEB_APP_URL,
  normalizeActivationCode,
  type AppsScriptActivationResult,
} from '../utils/activation';

export function buildPublicSheetCsvUrl(spreadsheetId: string, tabName?: string): string {
  const base = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(spreadsheetId.trim())}/gviz/tq?tqx=out:csv`;
  return tabName?.trim() ? `${base}&sheet=${encodeURIComponent(tabName.trim())}` : base;
}

export function isInvalidSheetCsvResponse(contentType: string, bodyText: string): boolean {
  const trimmed = bodyText.trim();
  if (!trimmed) return true;
  if (contentType.toLowerCase().includes('text/html')) return true;
  if (/^<(?:!doctype|html)\b/i.test(trimmed)) return true;
  return false;
}

export function extractSpreadsheetTitleFromHtml(html: string): string | null {
  const match = html.match(/<title>([^<]+)<\/title>/i);
  if (!match?.[1]) return null;
  const cleaned = match[1]
    .replace(/\s*[-–—]\s*(Google Drive|Google Sheets|Hojas de c[aá]lculo de Google)\s*$/i, '')
    .trim();
  if (!cleaned || cleaned.toLowerCase().includes('sign in')) {
    return null;
  }
  return cleaned;
}

export async function fetchPublicSheetTabCsv(
  spreadsheetId: string,
  tabName?: string,
  cacheBust = false
): Promise<string | null> {
  try {
    const baseUrl = buildPublicSheetCsvUrl(spreadsheetId, tabName);
    const url = cacheBust ? `${baseUrl}&_ts=${Date.now()}` : baseUrl;
    const res = await fetch(url, { redirect: 'follow', cache: 'no-store' });
    if (res.status === 429) {
      throw new Error('RATE_LIMIT_429');
    }
    if (!res.ok) return null;
    const ct = res.headers.get('content-type') || '';
    const text = await res.text();
    if (isInvalidSheetCsvResponse(ct, text)) {
      return null;
    }
    return text;
  } catch (err) {
    if (err instanceof Error && err.message === 'RATE_LIMIT_429') {
      throw err;
    }
    return null;
  }
}

export async function probePublicSheetDeleted(spreadsheetId: string): Promise<boolean> {
  try {
    const res = await fetch(
      `https://docs.google.com/spreadsheets/d/${encodeURIComponent(spreadsheetId.trim())}/htmlview?_ts=${Date.now()}`,
      { redirect: 'follow', cache: 'no-store' }
    );
    if (res.status === 404 || res.status === 410) {
      return true;
    }
    if (res.ok) {
      const html = await res.text().catch(() => '');
      const lower = html.toLowerCase();
      if (
        lower.includes('file you have requested does not exist') ||
        lower.includes('archivo que solicitaste no existe') ||
        lower.includes('el archivo que has solicitado no existe')
      ) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Consulta el Web App de Google Apps Script para validar el código ATR-... en Google Sheets:
 * - Si existe y su ESTADO es DISPONIBLE, lo marca como USADO + registra FECHA DE USO y autoriza el equipo.
 * - Si no existe o ya figura como USADO, rechaza la activación.
 */
export async function activateDeviceViaAppsScript(params: {
  code: string;
  email: string;
  deviceId: string;
}): Promise<AppsScriptActivationResult> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return {
      authorized: false,
      status: 'ERROR',
      reason:
        'Necesitas conexión a internet para activar este dispositivo por primera vez.',
    };
  }

  const cleanCode = normalizeActivationCode(params.code);
  const cleanEmail = params.email.trim().toLowerCase();
  const cleanDeviceId = params.deviceId.trim().toUpperCase();

  try {
    const res = await fetch(GAS_WEB_APP_URL, {
      method: 'POST',
      mode: 'cors',
      redirect: 'follow',
      headers: {
        'Content-Type': 'text/plain;charset=utf-8',
      },
      body: JSON.stringify({
        action: 'activateLicense',
        codigo: cleanCode,
        email: cleanEmail,
        deviceId: cleanDeviceId,
        spreadsheetId: ACTIVATION_SPREADSHEET_ID,
      }),
    });

    const rawText = await res.text();
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      return {
        authorized: false,
        status: 'ERROR',
        invalidServerResponse: true,
        reason:
          'No se pudo leer la respuesta de Google Apps Script. Verifica que el Web App esté publicado para "Cualquier persona".',
      };
    }

    return evaluateAppsScriptActivationResponse(parsed);
  } catch {
    return {
      authorized: false,
      status: 'ERROR',
      reason:
        'Error de red al conectar con el Web App de licencias en Google Apps Script.',
    };
  }
}

export interface GasGroupJoinResult {
  ok: boolean;
  allowed: boolean;
  blocked?: boolean;
  reason?: string;
  entry?: GroupDeviceEntry;
  transientFailure?: boolean;
}

export interface GasGroupJoinListResult {
  joinedDevices: GroupDeviceEntry[];
  blockedDevices: GroupDeviceEntry[];
}

const GAS_JOINS_CACHE_TTL_MS = 5_000;
const gasJoinsMemoryCache = new Map<
  string,
  { fetchedAt: number; data: GasGroupJoinListResult }
>();
const inFlightGasJoinsReads = new Map<
  string,
  Promise<GasGroupJoinListResult | null>
>();
let gasJoinsCooldownUntilMs = 0;

export function resetGasJoinsCacheForTests(): void {
  gasJoinsMemoryCache.clear();
  inFlightGasJoinsReads.clear();
  gasJoinsCooldownUntilMs = 0;
}

function normalizeGasDeviceEntry(raw: unknown): GroupDeviceEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const deviceId = typeof obj.deviceId === 'string' ? obj.deviceId.trim().toUpperCase() : '';
  if (!deviceId) return null;
  const name = typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : 'Integrante';
  const email =
    typeof obj.email === 'string' && obj.email.trim()
      ? obj.email.trim().toLowerCase()
      : undefined;
  const nowIso = new Date().toISOString();
  const joinedAt =
    typeof obj.joinedAt === 'string' && obj.joinedAt.trim() ? obj.joinedAt.trim() : nowIso;
  const lastSeenAt =
    typeof obj.lastSeenAt === 'string' && obj.lastSeenAt.trim()
      ? obj.lastSeenAt.trim()
      : joinedAt;
  return {
    deviceId,
    name,
    ...(email ? { email } : {}),
    joinedAt,
    lastSeenAt,
  };
}

/**
 * Registra automáticamente el ingreso de un integrante en el endpoint compartido
 * de Google Apps Script aunque la hoja del grupo sea de solo lectura.
 */
export async function registerGroupJoinViaAppsScript(params: {
  spreadsheetId: string;
  deviceId: string;
  name?: string;
  email?: string;
  joinedAt?: string;
  lastSeenAt?: string;
}): Promise<GasGroupJoinResult> {
  const cleanSheetId = params.spreadsheetId.trim();
  const cleanDevId = params.deviceId.trim().toUpperCase();
  const cleanName = (params.name || '').trim() || 'Integrante';
  const cleanEmail = (params.email || '').trim().toLowerCase() || undefined;
  const nowIso = new Date().toISOString();
  const joinedAt = params.joinedAt || nowIso;
  const lastSeenAt = params.lastSeenAt || nowIso;

  if (!cleanSheetId || !cleanDevId) {
    return { ok: false, allowed: true, transientFailure: true };
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { ok: false, allowed: true, transientFailure: true };
  }

  try {
    const res = await fetch(GAS_WEB_APP_URL, {
      method: 'POST',
      mode: 'cors',
      redirect: 'follow',
      headers: {
        'Content-Type': 'text/plain;charset=utf-8',
      },
      body: JSON.stringify({
        action: 'registerGroupJoin',
        spreadsheetId: cleanSheetId,
        groupId: cleanSheetId,
        deviceId: cleanDevId,
        name: cleanName,
        ...(cleanEmail ? { email: cleanEmail } : {}),
        joinedAt,
        lastSeenAt,
      }),
    });

    if (res.status === 429 || !res.ok) {
      return { ok: false, allowed: true, transientFailure: true };
    }

    const rawText = await res.text();
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      return { ok: false, allowed: true, transientFailure: true };
    }

    if (!parsed || typeof parsed !== 'object') {
      return { ok: false, allowed: true, transientFailure: true };
    }

    const obj = parsed as Record<string, unknown>;
    if (obj.allowed === false || obj.blocked === true || obj.status === 'BLOCKED') {
      return {
        ok: true,
        allowed: false,
        blocked: true,
        reason:
          typeof obj.reason === 'string' && obj.reason.trim()
            ? obj.reason.trim()
            : 'Este dispositivo está en la lista negra del grupo. El administrador retiró tu autorización.',
      };
    }

    if (obj.ok === true) {
      gasJoinsMemoryCache.delete(cleanSheetId);
      const parsedEntry = normalizeGasDeviceEntry(obj.entry) ?? {
        deviceId: cleanDevId,
        name: cleanName,
        ...(cleanEmail ? { email: cleanEmail } : {}),
        joinedAt,
        lastSeenAt,
      };
      return {
        ok: true,
        allowed: true,
        entry: parsedEntry,
      };
    }

    return { ok: false, allowed: true, transientFailure: true };
  } catch {
    return { ok: false, allowed: true, transientFailure: true };
  }
}

/**
 * Consulta los integrantes que ingresaron desde Google Apps Script con deduplicación
 * en vuelo y control de frecuencia para evitar errores 429.
 */
export async function listGroupJoinsViaAppsScript(
  spreadsheetId: string,
  options?: { forceRefresh?: boolean; minIntervalMs?: number }
): Promise<GasGroupJoinListResult | null> {
  const cleanSheetId = spreadsheetId.trim();
  if (!cleanSheetId) return null;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return null;

  if (Date.now() < gasJoinsCooldownUntilMs) {
    return gasJoinsMemoryCache.get(cleanSheetId)?.data ?? null;
  }

  const cached = gasJoinsMemoryCache.get(cleanSheetId);
  const ageMs = cached ? Date.now() - cached.fetchedAt : Infinity;
  if (cached) {
    if (!options?.forceRefresh && ageMs <= GAS_JOINS_CACHE_TTL_MS) {
      return cached.data;
    }
    if (options?.minIntervalMs && options.minIntervalMs > 0 && ageMs < options.minIntervalMs) {
      return cached.data;
    }
  }

  const inFlight = inFlightGasJoinsReads.get(cleanSheetId);
  if (inFlight) {
    return inFlight;
  }

  const fetchTask = (async (): Promise<GasGroupJoinListResult | null> => {
    try {
      const res = await fetch(GAS_WEB_APP_URL, {
        method: 'POST',
        mode: 'cors',
        redirect: 'follow',
        headers: {
          'Content-Type': 'text/plain;charset=utf-8',
        },
        body: JSON.stringify({
          action: 'listGroupJoins',
          spreadsheetId: cleanSheetId,
          groupId: cleanSheetId,
        }),
      });

      if (res.status === 429) {
        gasJoinsCooldownUntilMs = Date.now() + 15_000;
        return gasJoinsMemoryCache.get(cleanSheetId)?.data ?? null;
      }
      if (!res.ok) return null;

      const rawText = await res.text();
      let parsed: unknown = null;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        return null;
      }

      if (!parsed || typeof parsed !== 'object') return null;
      const obj = parsed as Record<string, unknown>;
      if (obj.ok !== true) return null;

      const joinedDevices = Array.isArray(obj.joinedDevices)
        ? obj.joinedDevices
            .map((item) => normalizeGasDeviceEntry(item))
            .filter((item): item is GroupDeviceEntry => Boolean(item))
        : [];
      const blockedDevices = Array.isArray(obj.blockedDevices)
        ? obj.blockedDevices
            .map((item) => normalizeGasDeviceEntry(item))
            .filter((item): item is GroupDeviceEntry => Boolean(item))
        : [];

      const result: GasGroupJoinListResult = { joinedDevices, blockedDevices };
      gasJoinsMemoryCache.set(cleanSheetId, {
        fetchedAt: Date.now(),
        data: result,
      });
      return result;
    } catch {
      return null;
    }
  })();

  inFlightGasJoinsReads.set(cleanSheetId, fetchTask);
  try {
    return await fetchTask;
  } finally {
    if (inFlightGasJoinsReads.get(cleanSheetId) === fetchTask) {
      inFlightGasJoinsReads.delete(cleanSheetId);
    }
  }
}

/**
 * Sincroniza bloqueo o desbloqueo de dispositivos hacia Google Apps Script
 * para mantener coherente la Lista Negra entre servidor y hoja del grupo.
 */
export async function syncGroupDeviceStatusViaAppsScript(params: {
  spreadsheetId: string;
  deviceId: string;
  name?: string;
  email?: string;
  status: 'BLOCKED' | 'ACTIVE';
}): Promise<boolean> {
  const cleanSheetId = params.spreadsheetId.trim();
  const cleanDevId = params.deviceId.trim().toUpperCase();
  if (!cleanSheetId || !cleanDevId) return false;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;

  gasJoinsMemoryCache.delete(cleanSheetId);

  try {
    const res = await fetch(GAS_WEB_APP_URL, {
      method: 'POST',
      mode: 'cors',
      redirect: 'follow',
      headers: {
        'Content-Type': 'text/plain;charset=utf-8',
      },
      body: JSON.stringify({
        action: 'setGroupDeviceStatus',
        spreadsheetId: cleanSheetId,
        groupId: cleanSheetId,
        deviceId: cleanDevId,
        name: (params.name || '').trim() || 'Integrante',
        ...(params.email ? { email: params.email.trim().toLowerCase() } : {}),
        status: params.status,
      }),
    });
    if (!res.ok) return false;
    const rawText = await res.text();
    const parsed = JSON.parse(rawText) as { ok?: boolean } | null;
    return Boolean(parsed?.ok);
  } catch {
    return false;
  }
}

export function buildGroupInviteUrl(spreadsheetId: string, groupName?: string): string {
  const cleanGroupName = groupName ? formatGroupDisplayName(groupName) || undefined : undefined;
  const encodedToken = encodeGroupShareToken({
    spreadsheetId,
    groupName: cleanGroupName,
  });

  if (typeof window === 'undefined') {
    return `./?g=${encodeURIComponent(encodedToken)}`;
  }
  const url = new URL(window.location.href);
  url.search = '';
  url.hash = '';
  url.searchParams.set('g', encodedToken);
  return url.toString();
}
