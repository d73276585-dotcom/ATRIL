import {
  ACTIVATION_SPREADSHEET_ID,
  encodeGroupShareToken,
  evaluateAppsScriptActivationResponse,
  evaluateVerifyLicenseResponse,
  formatGroupDisplayName,
  GAS_WEB_APP_URL,
  normalizeActivationCode,
  type AppsScriptActivationResult,
  type LicenseRevalidationResult,
} from '../utils/activation';
import {
  getCachedSupportPhone,
  saveCachedSupportPhone,
  type CachedSupportPhone,
} from '../utils/supportConfig';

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

export function isDeletedDriveHtml(html: string): boolean {
  const lower = (html || '').toLowerCase();
  if (!lower) return false;
  return (
    lower.includes('file you have requested does not exist') ||
    lower.includes('file you have requested has been deleted') ||
    lower.includes('archivo que solicitaste no existe') ||
    lower.includes('el archivo que has solicitado no existe') ||
    lower.includes('archivo que has solicitado ha sido eliminado') ||
    lower.includes('está en la papelera') ||
    lower.includes('esta en la papelera') ||
    lower.includes('moved to trash') ||
    lower.includes("in owner's trash") ||
    lower.includes('in the trash')
  );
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
      if (isDeletedDriveHtml(html)) {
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

let inFlightConfigPromise: Promise<CachedSupportPhone | null> | null = null;
let lastConfigFetchAttemptAtMs = 0;

export function resetSupportConfigFetchStateForTests(): void {
  inFlightConfigPromise = null;
  lastConfigFetchAttemptAtMs = 0;
}

/**
 * Consulta en segundo plano la acción pública ?action=getConfig del endpoint
 * de configuración/licencias para obtener supportPhone y respaldarlo en localStorage.
 */
export async function fetchRemoteSupportConfig(options?: {
  minIntervalMs?: number;
}): Promise<CachedSupportPhone | null> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return null;
  }
  if (inFlightConfigPromise) {
    return inFlightConfigPromise;
  }

  const minIntervalMs = options?.minIntervalMs ?? 0;
  if (
    minIntervalMs > 0 &&
    lastConfigFetchAttemptAtMs > 0 &&
    Date.now() - lastConfigFetchAttemptAtMs < minIntervalMs
  ) {
    const cached = getCachedSupportPhone();
    return cached.isCached ? cached : null;
  }

  lastConfigFetchAttemptAtMs = Date.now();
  inFlightConfigPromise = (async (): Promise<CachedSupportPhone | null> => {
    const controller =
      typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller
      ? setTimeout(() => {
          controller.abort();
        }, 5_000)
      : null;

    try {
      const configUrl = new URL(GAS_WEB_APP_URL);
      configUrl.searchParams.set('action', 'getConfig');

      const res = await fetch(configUrl.toString(), {
        method: 'GET',
        mode: 'cors',
        redirect: 'follow',
        cache: 'no-store',
        ...(controller ? { signal: controller.signal } : {}),
      });
      if (!res.ok) return null;

      const rawText = await res.text();
      if (!rawText || !rawText.trim()) return null;

      let parsed: unknown = null;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        return null;
      }

      if (!parsed || typeof parsed !== 'object') return null;
      const obj = parsed as {
        supportPhone?: unknown;
        config?: { supportPhone?: unknown };
        data?: { supportPhone?: unknown };
      };
      const rawPhone =
        obj.supportPhone ?? obj.config?.supportPhone ?? obj.data?.supportPhone;
      return saveCachedSupportPhone(rawPhone);
    } catch {
      return null;
    } finally {
      if (timer) clearTimeout(timer);
      inFlightConfigPromise = null;
    }
  })();

  return inFlightConfigPromise;
}

let inFlightVerifyLicensePromise: Promise<LicenseRevalidationResult> | null = null;
let inFlightVerifyLicenseCode: string | null = null;
let inFlightVerifyLicenseToken: symbol | null = null;
let lastVerifyLicenseAtMs = 0;
let lastVerifyLicenseCode: string | null = null;
let lastVerifyLicenseResult: LicenseRevalidationResult | null = null;

export function resetLicenseVerifyStateForTests(): void {
  inFlightVerifyLicensePromise = null;
  inFlightVerifyLicenseCode = null;
  inFlightVerifyLicenseToken = null;
  lastVerifyLicenseAtMs = 0;
  lastVerifyLicenseCode = null;
  lastVerifyLicenseResult = null;
}

/**
 * Revalida en segundo plano la licencia guardada consultando
 * ?action=verifyLicense&codigo=CODIGO_GUARDADO.
 * Nunca lanza excepciones ni revoca la licencia si falla la red o está sin conexión.
 */
export async function verifyLicenseViaAppsScript(params: {
  code: string;
  minIntervalMs?: number;
}): Promise<LicenseRevalidationResult> {
  const cleanCode = normalizeActivationCode(params.code || '');
  if (!cleanCode) {
    return { outcome: 'inconclusive' };
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { outcome: 'inconclusive' };
  }

  if (inFlightVerifyLicensePromise && inFlightVerifyLicenseCode === cleanCode) {
    return inFlightVerifyLicensePromise;
  }

  const minIntervalMs = params.minIntervalMs ?? 0;
  if (
    minIntervalMs > 0 &&
    lastVerifyLicenseCode === cleanCode &&
    lastVerifyLicenseResult &&
    lastVerifyLicenseResult.outcome !== 'inconclusive' &&
    lastVerifyLicenseAtMs > 0 &&
    Date.now() - lastVerifyLicenseAtMs < minIntervalMs
  ) {
    return lastVerifyLicenseResult;
  }

  const requestToken = Symbol('verifyLicense');
  inFlightVerifyLicenseCode = cleanCode;
  inFlightVerifyLicenseToken = requestToken;
  const runPromise = (async (): Promise<LicenseRevalidationResult> => {
    const controller =
      typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller
      ? setTimeout(() => {
          controller.abort();
        }, 6_000)
      : null;

    try {
      const verifyUrl = new URL(GAS_WEB_APP_URL);
      verifyUrl.searchParams.set('action', 'verifyLicense');
      verifyUrl.searchParams.set('codigo', cleanCode);

      const res = await fetch(verifyUrl.toString(), {
        method: 'GET',
        mode: 'cors',
        redirect: 'follow',
        cache: 'no-store',
        ...(controller ? { signal: controller.signal } : {}),
      });
      if (!res.ok) {
        return { outcome: 'inconclusive' };
      }

      const rawText = await res.text();
      if (!rawText || !rawText.trim()) {
        return { outcome: 'inconclusive' };
      }

      let parsed: unknown = null;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        return { outcome: 'inconclusive' };
      }

      const evaluated = evaluateVerifyLicenseResponse(parsed);
      if (evaluated.outcome !== 'inconclusive') {
        lastVerifyLicenseAtMs = Date.now();
        lastVerifyLicenseCode = cleanCode;
        lastVerifyLicenseResult = evaluated;
      }
      return evaluated;
    } catch {
      return { outcome: 'inconclusive' };
    } finally {
      if (timer) clearTimeout(timer);
      if (inFlightVerifyLicenseToken === requestToken) {
        inFlightVerifyLicensePromise = null;
        inFlightVerifyLicenseCode = null;
        inFlightVerifyLicenseToken = null;
      }
    }
  })();

  inFlightVerifyLicensePromise = runPromise;
  return runPromise;
}

export interface AppsScriptGroupJoinDevice {
  deviceId: string;
  name: string;
  email?: string;
  joinedAt: string;
  lastSeenAt: string;
}

export async function registerGroupJoinViaAppsScript(params: {
  spreadsheetId: string;
  deviceId: string;
  name?: string;
  email?: string;
  joinedAt?: string;
  lastSeenAt?: string;
}): Promise<{ allowed: boolean; reason?: string; entry?: AppsScriptGroupJoinDevice }> {
  const spreadsheetId = params.spreadsheetId.trim();
  const deviceId = params.deviceId.trim().toUpperCase();
  if (!spreadsheetId || !deviceId) {
    return { allowed: true };
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { allowed: true };
  }

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 4_000) : null;

  try {
    const url = new URL(GAS_WEB_APP_URL);
    url.searchParams.set('action', 'registerGroupJoin');
    url.searchParams.set('spreadsheetId', spreadsheetId);
    url.searchParams.set('deviceId', deviceId);
    if (params.name?.trim()) url.searchParams.set('name', params.name.trim());
    if (params.email?.trim()) url.searchParams.set('email', params.email.trim().toLowerCase());
    if (params.joinedAt?.trim()) url.searchParams.set('joinedAt', params.joinedAt.trim());
    if (params.lastSeenAt?.trim()) url.searchParams.set('lastSeenAt', params.lastSeenAt.trim());

    const res = await fetch(url.toString(), {
      method: 'GET',
      mode: 'cors',
      redirect: 'follow',
      cache: 'no-store',
      ...(controller ? { signal: controller.signal } : {}),
    });
    if (!res.ok) {
      return { allowed: true };
    }
    const rawText = await res.text().catch(() => '');
    const parsed = rawText ? (JSON.parse(rawText) as Record<string, unknown>) : null;
    if (!parsed || typeof parsed !== 'object') {
      return { allowed: true };
    }
    if (parsed.allowed === false) {
      return {
        allowed: false,
        reason:
          typeof parsed.reason === 'string' && parsed.reason.trim()
            ? parsed.reason.trim()
            : 'El administrador retiró la autorización de este dispositivo.',
      };
    }
    const rawEntry =
      parsed.entry && typeof parsed.entry === 'object'
        ? (parsed.entry as Record<string, unknown>)
        : null;
    if (rawEntry && typeof rawEntry.deviceId === 'string') {
      return {
        allowed: true,
        entry: {
          deviceId: rawEntry.deviceId.trim().toUpperCase(),
          name:
            typeof rawEntry.name === 'string' && rawEntry.name.trim()
              ? rawEntry.name.trim()
              : params.name?.trim() || 'Integrante',
          ...(typeof rawEntry.email === 'string' && rawEntry.email.trim()
            ? { email: rawEntry.email.trim().toLowerCase() }
            : {}),
          joinedAt:
            typeof rawEntry.joinedAt === 'string' && rawEntry.joinedAt.trim()
              ? rawEntry.joinedAt.trim()
              : params.joinedAt || new Date().toISOString(),
          lastSeenAt:
            typeof rawEntry.lastSeenAt === 'string' && rawEntry.lastSeenAt.trim()
              ? rawEntry.lastSeenAt.trim()
              : params.lastSeenAt || new Date().toISOString(),
        },
      };
    }
    return { allowed: true };
  } catch {
    return { allowed: true };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function listGroupJoinsViaAppsScript(
  spreadsheetId: string
): Promise<{
  joinedDevices: AppsScriptGroupJoinDevice[];
  blockedDevices: AppsScriptGroupJoinDevice[];
} | null> {
  const cleanId = spreadsheetId.trim();
  if (!cleanId) return null;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return null;
  }

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 4_000) : null;

  try {
    const url = new URL(GAS_WEB_APP_URL);
    url.searchParams.set('action', 'listGroupJoins');
    url.searchParams.set('spreadsheetId', cleanId);

    const res = await fetch(url.toString(), {
      method: 'GET',
      mode: 'cors',
      redirect: 'follow',
      cache: 'no-store',
      ...(controller ? { signal: controller.signal } : {}),
    });
    if (!res.ok) return null;
    const rawText = await res.text().catch(() => '');
    const parsed = rawText ? (JSON.parse(rawText) as Record<string, unknown>) : null;
    if (!parsed || typeof parsed !== 'object' || parsed.ok !== true) return null;

    const toEntries = (arr: unknown): AppsScriptGroupJoinDevice[] => {
      if (!Array.isArray(arr)) return [];
      const out: AppsScriptGroupJoinDevice[] = [];
      for (const item of arr) {
        if (!item || typeof item !== 'object') continue;
        const rec = item as Record<string, unknown>;
        if (typeof rec.deviceId !== 'string' || !rec.deviceId.trim()) continue;
        const nowIso = new Date().toISOString();
        out.push({
          deviceId: rec.deviceId.trim().toUpperCase(),
          name:
            typeof rec.name === 'string' && rec.name.trim()
              ? rec.name.trim()
              : 'Integrante',
          ...(typeof rec.email === 'string' && rec.email.trim()
            ? { email: rec.email.trim().toLowerCase() }
            : {}),
          joinedAt:
            typeof rec.joinedAt === 'string' && rec.joinedAt.trim() ? rec.joinedAt.trim() : nowIso,
          lastSeenAt:
            typeof rec.lastSeenAt === 'string' && rec.lastSeenAt.trim()
              ? rec.lastSeenAt.trim()
              : nowIso,
        });
      }
      return out;
    };

    return {
      joinedDevices: toEntries(parsed.joinedDevices),
      blockedDevices: toEntries(parsed.blockedDevices),
    };
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function setGroupDeviceStatusViaAppsScript(params: {
  spreadsheetId: string;
  deviceId: string;
  status: 'ACTIVE' | 'BLOCKED';
  name?: string;
  email?: string;
}): Promise<void> {
  const spreadsheetId = params.spreadsheetId.trim();
  const deviceId = params.deviceId.trim().toUpperCase();
  if (!spreadsheetId || !deviceId) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 4_000) : null;

  try {
    const url = new URL(GAS_WEB_APP_URL);
    url.searchParams.set('action', 'setGroupDeviceStatus');
    url.searchParams.set('spreadsheetId', spreadsheetId);
    url.searchParams.set('deviceId', deviceId);
    url.searchParams.set('status', params.status);
    if (params.name?.trim()) url.searchParams.set('name', params.name.trim());
    if (params.email?.trim()) url.searchParams.set('email', params.email.trim().toLowerCase());

    await fetch(url.toString(), {
      method: 'GET',
      mode: 'cors',
      redirect: 'follow',
      cache: 'no-store',
      ...(controller ? { signal: controller.signal } : {}),
    });
  } catch {
    // Non-blocking best effort
  } finally {
    if (timer) clearTimeout(timer);
  }
}
