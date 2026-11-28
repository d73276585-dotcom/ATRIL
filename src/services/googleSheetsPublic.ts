import {
  ACTIVATION_SPREADSHEET_ID,
  evaluateSheetActivationRows,
  parseCsvRows,
  validateCodeBelongsToDevice,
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
    .replace(/\s*-\s*(Google Sheets|Hojas de c[aá]lculo de Google)\s*$/i, '')
    .trim();
  if (!cleaned || cleaned.toLowerCase().includes('sign in')) {
    return null;
  }
  return cleaned;
}

export async function fetchPublicSheetTabCsv(
  spreadsheetId: string,
  tabName?: string
): Promise<string | null> {
  try {
    const url = buildPublicSheetCsvUrl(spreadsheetId, tabName);
    const res = await fetch(url, { redirect: 'follow' });
    if (!res.ok) return null;
    const ct = res.headers.get('content-type') || '';
    const text = await res.text();
    if (isInvalidSheetCsvResponse(ct, text)) {
      return null;
    }
    return text;
  } catch {
    return null;
  }
}

export async function verifyDeviceActivationOnline(
  code: string,
  deviceId: string
): Promise<{
  authorized: boolean;
  reason: string;
  sheetAccessRestricted?: boolean;
}> {
  const deviceCheck = validateCodeBelongsToDevice(code, deviceId);
  if (!deviceCheck.valid) {
    return {
      authorized: false,
      reason: deviceCheck.reason ?? 'Código no válido para este dispositivo.',
    };
  }

  try {
    const csvText = await fetchPublicSheetTabCsv(ACTIVATION_SPREADSHEET_ID);
    if (!csvText) {
      return {
        authorized: false,
        sheetAccessRestricted: true,
        reason:
          'No se pudo validar tu código en este momento. Intenta de nuevo en unos segundos o consulta con el administrador.',
      };
    }
    const rows = parseCsvRows(csvText);
    const evaluation = evaluateSheetActivationRows(rows, code, deviceId);
    return {
      authorized: evaluation.authorized,
      reason: evaluation.reason,
    };
  } catch {
    return {
      authorized: false,
      sheetAccessRestricted: true,
      reason: 'Error de conexión al consultar la hoja de cálculo de activación.',
    };
  }
}

export function buildGroupInviteUrl(spreadsheetId: string): string {
  if (typeof window === 'undefined') {
    return `./?grupo=${encodeURIComponent(spreadsheetId)}`;
  }
  const url = new URL(window.location.href);
  url.search = '';
  url.hash = '';
  url.searchParams.set('grupo', spreadsheetId);
  return url.toString();
}
