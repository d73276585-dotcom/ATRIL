export const ACTIVATION_SPREADSHEET_ID = '1GwlDvznRkgtLQgs1MzH-sJZu08MBHHkvZPH0gl_ZCgE';
export const ACTIVATION_SPREADSHEET_URL = `https://docs.google.com/spreadsheets/d/${ACTIVATION_SPREADSHEET_ID}/edit?usp=drivesdk`;

const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

function fnv1aHash(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function encodeBase32(num: number, length: number): string {
  let out = '';
  let value = num >>> 0;
  for (let i = 0; i < length; i++) {
    out = ALPHABET[value % ALPHABET.length] + out;
    value = (Math.floor(value / ALPHABET.length) ^ (value << 3)) >>> 0;
  }
  return out;
}

export function buildDeviceSignature(deviceId: string): string {
  const h1 = fnv1aHash(`acordecloud:dev:v1:${deviceId.trim()}`);
  const h2 = fnv1aHash(`acordecloud:salt:v1:${deviceId.trim()}`);
  return `${encodeBase32(h1, 3)}${encodeBase32(h2, 3)}`;
}

function computeChecksum(payload: string): string {
  const hash = fnv1aHash(`acordecloud:chk:${payload}`);
  return encodeBase32(hash, 2);
}

export function generateDeviceRequestCode(deviceId: string, nonce?: string): string {
  const sig = buildDeviceSignature(deviceId);
  const rawNonce = (nonce ?? encodeBase32(fnv1aHash(`${deviceId}:${Date.now()}:${Math.random()}`), 4))
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 4)
    .padEnd(4, 'A');
  const chk = computeChecksum(`${sig}${rawNonce}`);
  return `ATR-${sig}-${rawNonce}-${chk}`;
}

export function normalizeActivationCode(code: string): string {
  return code.trim().toUpperCase().replace(/\s+/g, '');
}

export function validateCodeBelongsToDevice(
  code: string,
  deviceId: string
): { valid: boolean; reason?: string } {
  const normalized = normalizeActivationCode(code);
  const match = normalized.match(/^(?:ATR|REP)-([A-Z0-9]{6})-([A-Z0-9]{4})-([A-Z0-9]{2})$/);
  if (!match) {
    return {
      valid: false,
      reason: 'Código inválido. Verifica que esté completo.',
    };
  }

  const [, codeSig, nonce, chk] = match;
  const expectedChk = computeChecksum(`${codeSig}${nonce}`);
  if (chk !== expectedChk) {
    return {
      valid: false,
      reason: 'El código de activación está alterado o incompleto.',
    };
  }

  const thisDeviceSig = buildDeviceSignature(deviceId);
  if (codeSig !== thisDeviceSig) {
    return {
      valid: false,
      reason:
        'Este código está vinculado a otro dispositivo y no puede usarse en este equipo.',
    };
  }

  return { valid: true };
}

export function parseCsvRows(csvText: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  const normalized = csvText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i];
    if (inQuotes) {
      if (ch === '"') {
        if (normalized[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\n') {
      row.push(cell.trim());
      if (row.some((c) => c.length > 0)) {
        rows.push(row);
      }
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell.trim());
    if (row.some((c) => c.length > 0)) {
      rows.push(row);
    }
  }

  return rows;
}

const ACTIVE_WORDS = new Set([
  'ACTIVO',
  'ACTIVA',
  'ACTIVE',
  'SI',
  'SÍ',
  'YES',
  'OK',
  'TRUE',
  '1',
  'APROBADO',
  'HABILITADO',
  'AUTORIZADO',
]);

const BLOCKED_WORDS = new Set([
  'INACTIVO',
  'INACTIVA',
  'BLOQUEADO',
  'BLOQUEADA',
  'PENDIENTE',
  'REVOCADO',
  'NO',
  'FALSE',
  '0',
  'DENEGADO',
]);

export interface SheetActivationEvaluation {
  authorized: boolean;
  reason: string;
  matchedRow?: string[];
}

export function evaluateSheetActivationRows(
  rows: string[][],
  code: string,
  deviceId: string
): SheetActivationEvaluation {
  const deviceCheck = validateCodeBelongsToDevice(code, deviceId);
  if (!deviceCheck.valid) {
    return {
      authorized: false,
      reason: deviceCheck.reason ?? 'Código no válido para este dispositivo.',
    };
  }

  const targetCode = normalizeActivationCode(code);

  for (const row of rows) {
    const normalizedCells = row.map((c) => normalizeActivationCode(c));
    const codeCellIndex = normalizedCells.findIndex((c) => c === targetCode);
    if (codeCellIndex === -1) continue;

    // Found the code in this row! Check other cells for blocked/active status or conflicting device ID.
    const otherCells = row
      .filter((_, idx) => idx !== codeCellIndex)
      .map((c) => c.trim())
      .filter(Boolean);

    const upperCells = otherCells.map((c) => c.toUpperCase());

    if (upperCells.some((c) => BLOCKED_WORDS.has(c))) {
      return {
        authorized: false,
        reason: 'Tu código figura en la lista como pendiente o bloqueado por el administrador.',
        matchedRow: row,
      };
    }

    // If any cell looks like an explicit deviceId (e.g., DEV-... or UUID) and doesn't match this deviceId
    const explicitDeviceCell = otherCells.find(
      (c) => /^(DEV-[A-Z0-9-]+|[0-9a-f]{8}-[0-9a-f]{4}-)/i.test(c)
    );
    if (explicitDeviceCell && explicitDeviceCell.toUpperCase() !== deviceId.toUpperCase()) {
      return {
        authorized: false,
        reason: 'Este código ya fue reclamado por otro dispositivo en la hoja de control.',
        matchedRow: row,
      };
    }

    // Either status explicitly active, or single-column whitelist where code is present without blocked flags
    const hasExplicitStatus = upperCells.some((c) => ACTIVE_WORDS.has(c));
    const onlyMetadataOrEmpty = otherCells.length === 0 || !upperCells.some((c) => BLOCKED_WORDS.has(c));

    if (hasExplicitStatus || onlyMetadataOrEmpty) {
      return {
        authorized: true,
        reason: 'Producto activado correctamente para este dispositivo.',
        matchedRow: row,
      };
    }
  }

  return {
    authorized: false,
    reason:
      'Tu código aún no está habilitado. Envíalo al administrador y vuelve a verificar.',
  };
}

export function extractSpreadsheetId(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  // Try URL query params like ?grupo=ID or ?sheetId=ID
  try {
    if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
      const url = new URL(trimmed);
      const grupoParam = url.searchParams.get('grupo') || url.searchParams.get('sheetId');
      if (grupoParam && /^[a-zA-Z0-9_-]{20,80}$/.test(grupoParam)) {
        return grupoParam;
      }
    }
  } catch {
    // Fallback to regex matching
  }

  // Standard Google Sheets URL: /spreadsheets/d/<ID>/...
  const sheetsMatch = trimmed.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]{20,80})/);
  if (sheetsMatch) {
    return sheetsMatch[1];
  }

  // Raw spreadsheet ID (Google Sheets IDs are typically ~44 chars)
  if (/^[a-zA-Z0-9_-]{28,80}$/.test(trimmed)) {
    return trimmed;
  }

  return null;
}

export function checkGroupMemberAccess(
  groupAccess:
    | {
        restrictedToMembers?: boolean;
        members?: Array<{ email: string }>;
        blockedEmails?: string[];
        blockedDevices?: Array<{ deviceId: string }>;
      }
    | undefined,
  userEmail: string | null | undefined,
  deviceId?: string | null
): { allowed: boolean; reason?: string } {
  if (!groupAccess) return { allowed: true };

  const normDevice = (deviceId || '').trim().toUpperCase();
  if (normDevice) {
    const blockedDevs = new Set(
      (groupAccess.blockedDevices || [])
        .map((d) => d.deviceId.trim().toUpperCase())
        .filter(Boolean)
    );
    if (blockedDevs.has(normDevice)) {
      return {
        allowed: false,
        reason:
          'Este dispositivo está en la lista negra del grupo. El administrador retiró tu autorización.',
      };
    }
  }

  const normEmail = (userEmail || '').trim().toLowerCase();
  const blocked = new Set(
    (groupAccess.blockedEmails || []).map((e) => e.trim().toLowerCase()).filter(Boolean)
  );

  if (normEmail && blocked.has(normEmail)) {
    return {
      allowed: false,
      reason: 'El administrador del grupo restringió tu acceso a este repertorio.',
    };
  }

  if (groupAccess.restrictedToMembers) {
    if (!normEmail) {
      return {
        allowed: false,
        reason:
          'Este grupo es privado por correo. Conecta tu cuenta de Google para verificar si eres integrante.',
      };
    }
    const allowedSet = new Set(
      (groupAccess.members || []).map((m) => m.email.trim().toLowerCase()).filter(Boolean)
    );
    if (!allowedSet.has(normEmail)) {
      return {
        allowed: false,
        reason: `Tu correo (${normEmail}) no está autorizado en este grupo. Pide acceso al administrador.`,
      };
    }
  }

  return { allowed: true };
}

/**
 * Formats a full display name to First Name + 1st Last Name (at most 2 words).
 */
export function formatShortPersonName(fullName?: string | null): string {
  const cleaned = (fullName || '').trim().replace(/\s+/g, ' ');
  if (!cleaned) return '';
  const parts = cleaned.split(' ');
  return parts.slice(0, 2).join(' ');
}

/**
 * Returns an isolated localStorage key for Modo Ensayo singer selection
 * so Mi Repertorio, each Created Group, and each Joined Group stay independent.
 */
export function getGlobalSingerStorageKey(session: {
  mode: 'personal' | 'create-group' | 'join-group';
  spreadsheetId?: string | null;
  workspaceName?: string | null;
}): string {
  if (session.mode === 'personal') {
    return 'atril_global_singer_personal';
  }
  const scopeId = (session.spreadsheetId || session.workspaceName || 'default').trim();
  return `atril_global_singer_${session.mode}_${scopeId}`;
}
