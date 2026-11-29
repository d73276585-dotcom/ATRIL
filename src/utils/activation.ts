export const ACTIVATION_SPREADSHEET_ID = '1GwlDvznRkgtLQgs1MzH-sJZu08MBHHkvZPH0gl_ZCgE';
export const ACTIVATION_SPREADSHEET_URL = `https://docs.google.com/spreadsheets/d/${ACTIVATION_SPREADSHEET_ID}/edit?usp=drivesdk`;

export const DEVICE_ALREADY_BOUND_ERROR = 'Esta cuenta ya está vinculada a otro dispositivo';

// Internal deterministic HMAC-SHA256 domain seeds for 100% static offline licensing
export const ATRIL_DEVICE_CODE_SEED = 'ATRIL_APP_DEVICE_HMAC_2026_V2';
export const ATRIL_LICENSE_KEY_SEED = 'ATRIL_APP_LICENSE_HMAC_2026_V2';

const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

function getSubtleCrypto(): SubtleCrypto {
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.subtle) {
    return globalThis.crypto.subtle;
  }
  throw new Error('Web Crypto API no disponible en este navegador.');
}

async function computeHmacSha256Bytes(seed: string, message: string): Promise<Uint8Array> {
  const subtle = getSubtleCrypto();
  const encoder = new TextEncoder();
  const key = await subtle.importKey(
    'raw',
    encoder.encode(seed),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const signature = await subtle.sign('HMAC', key, encoder.encode(message));
  return new Uint8Array(signature);
}

function bytesToBase32Code(bytes: Uint8Array, charCount: number): string {
  let out = '';
  for (let i = 0; i < charCount; i++) {
    const b = bytes[i % bytes.length];
    out += ALPHABET[b & 31];
  }
  return out;
}

function timingSafeStringEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export function normalizeActivationCode(code: string): string {
  return code.trim().toUpperCase().replace(/\s+/g, '');
}

/**
 * Deterministically derives a short Device Code (ATR-XXXX-XXXX) from
 * the user's Google email + persistent deviceId using Web Crypto HMAC-SHA256.
 */
export async function deriveDeviceCode(email: string, deviceId: string): Promise<string> {
  const normEmail = email.trim().toLowerCase();
  const normDevice = deviceId.trim().toUpperCase();
  if (!normEmail || !normDevice) {
    throw new Error('Se requiere el correo de Google y el identificador del dispositivo.');
  }
  const digest = await computeHmacSha256Bytes(
    ATRIL_DEVICE_CODE_SEED,
    `DEV:${normEmail}|${normDevice}`
  );
  const code = bytesToBase32Code(digest, 8);
  return `ATR-${code.slice(0, 4)}-${code.slice(4, 8)}`;
}

/**
 * Deterministically derives an unlimited offline Activation Key (ACT-XXXXX-XXXXX)
 * from a user's Device Code (ATR-XXXX-XXXX) using Web Crypto HMAC-SHA256.
 */
export async function deriveActivationKey(deviceCode: string): Promise<string> {
  const normalized = normalizeActivationCode(deviceCode);
  if (!normalized) {
    throw new Error('Código de dispositivo inválido.');
  }
  const digest = await computeHmacSha256Bytes(
    ATRIL_LICENSE_KEY_SEED,
    `KEY:${normalized}`
  );
  const keyBody = bytesToBase32Code(digest, 10);
  return `ACT-${keyBody.slice(0, 5)}-${keyBody.slice(5, 10)}`;
}

/**
 * Verifies completely offline that a user-entered Activation Key matches
 * the deterministic HMAC-SHA256 key derived from (email + deviceId).
 */
export async function verifyActivationKeyForAccountAndDevice(params: {
  activationKey: string;
  email: string;
  deviceId: string;
}): Promise<{
  valid: boolean;
  deviceCode: string;
  normalizedKey: string;
  reason?: string;
}> {
  const normalizedInput = normalizeActivationCode(params.activationKey);
  const deviceCode = await deriveDeviceCode(params.email, params.deviceId);
  const expectedKey = await deriveActivationKey(deviceCode);

  if (!normalizedInput) {
    return {
      valid: false,
      deviceCode,
      normalizedKey: normalizedInput,
      reason: 'Ingresa la clave de activación entregada por el administrador.',
    };
  }

  if (normalizedInput === deviceCode) {
    return {
      valid: false,
      deviceCode,
      normalizedKey: normalizedInput,
      reason:
        'Ese es tu código de dispositivo. Envíaselo al administrador para recibir tu clave de activación (ACT-...).',
    };
  }

  if (!/^ACT-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{5}-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{5}$/.test(normalizedInput)) {
    return {
      valid: false,
      deviceCode,
      normalizedKey: normalizedInput,
      reason: 'Clave de activación inválida. Verifica que tenga el formato ACT-XXXXX-XXXXX.',
    };
  }

  if (!timingSafeStringEqual(normalizedInput, expectedKey)) {
    return {
      valid: false,
      deviceCode,
      normalizedKey: normalizedInput,
      reason:
        'Esta clave de activación no corresponde a tu cuenta y dispositivo actual.',
    };
  }

  return {
    valid: true,
    deviceCode,
    normalizedKey: expectedKey,
  };
}

/**
 * Validates whether a Google Drive license config allows the current device.
 */
export function validateDriveDeviceBinding(
  driveAuthorizedDeviceId: string | null | undefined,
  currentDeviceId: string
): { allowed: boolean; reason?: string } {
  const driveId = (driveAuthorizedDeviceId || '').trim().toUpperCase();
  const localId = currentDeviceId.trim().toUpperCase();
  if (!driveId) return { allowed: true };
  if (driveId !== localId) {
    return {
      allowed: false,
      reason: DEVICE_ALREADY_BOUND_ERROR,
    };
  }
  return { allowed: true };
}

// Legacy synchronous helpers retained for device-bound codes & CSV evaluation tests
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

  const sheetsMatch = trimmed.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]{20,80})/);
  if (sheetsMatch) {
    return sheetsMatch[1];
  }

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

export function formatShortPersonName(fullName?: string | null): string {
  const cleaned = (fullName || '').trim().replace(/\s+/g, ' ');
  if (!cleaned) return '';
  const parts = cleaned.split(' ');
  return parts.slice(0, 2).join(' ');
}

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
