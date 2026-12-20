import type { GroupAccessConfig, GroupDeviceEntry } from '../types/repertoire';

export const ACTIVATION_SPREADSHEET_ID = '1GwlDvznRkgtLQgs1MzH-sJZu08MBHHkvZPH0gl_ZCgE';
export const ACTIVATION_SPREADSHEET_URL = `https://docs.google.com/spreadsheets/d/${ACTIVATION_SPREADSHEET_ID}/edit?usp=drivesdk`;

// URL del Web App de Google Apps Script vinculado a la hoja de cálculo de licencias
export const GAS_WEB_APP_URL =
  'https://script.google.com/macros/s/AKfycbx1MCw82Uk2AJtR0rHsjDOKYRURXW3e4FX5i5T6nx8Lh-hN7b7HTgSxGg0BlC8x_jJ-4g/exec';

export function getLockedAccountMessage(boundEmail: string): string {
  const cleanEmail = boundEmail.trim().toLowerCase();
  return `Este dispositivo está vinculado exclusivamente a la cuenta ${cleanEmail}. No se permite cambiar de cuenta de Google en este equipo.`;
}

// Semilla determinista interna para vincular cada código ATR-... a (correo + deviceId)
export const ATRIL_DEVICE_CODE_SEED = 'ATRIL_APP_DEVICE_HMAC_2026_V2';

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
 * Deriva determinísticamente un código único de dispositivo (ATR-XXXX-XXXX)
 * a partir del correo de Google del usuario + deviceId persistente del equipo.
 * Si el mismo correo se abre en otro equipo, su deviceId cambia y genera un código nuevo.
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
 * Valida localmente (100 % offline) que el código ATR-... ingresado o guardado
 * corresponde exactamente al par (email + deviceId) de este equipo.
 */
export async function verifyDeviceCodeForAccountAndDevice(params: {
  enteredCode: string;
  email: string;
  deviceId: string;
}): Promise<{
  valid: boolean;
  deviceCode: string;
  reason?: string;
}> {
  const normalizedInput = normalizeActivationCode(params.enteredCode);
  const expectedCode = await deriveDeviceCode(params.email, params.deviceId);

  if (!normalizedInput) {
    return {
      valid: false,
      deviceCode: expectedCode,
      reason: 'Ingresa tu código de dispositivo (ATR-XXXX-XXXX) y presiona Activar.',
    };
  }

  if (!/^ATR-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}$/.test(normalizedInput)) {
    return {
      valid: false,
      deviceCode: expectedCode,
      reason: 'Formato inválido. El código debe tener el formato ATR-XXXX-XXXX.',
    };
  }

  if (!timingSafeStringEqual(normalizedInput, expectedCode)) {
    return {
      valid: false,
      deviceCode: expectedCode,
      reason: 'Este código no corresponde a tu cuenta de Google y dispositivo actual.',
    };
  }

  return {
    valid: true,
    deviceCode: expectedCode,
  };
}

export interface AppsScriptActivationResult {
  authorized: boolean;
  status?: 'DISPONIBLE' | 'USADO' | 'NOT_FOUND' | 'BLOCKED' | 'ERROR';
  usedAt?: string;
  reason: string;
  invalidServerResponse?: boolean;
}

/**
 * Evalúa la respuesta JSON devuelta por el Web App de Google Apps Script
 * tras consultar y marcar CODIGO / ESTADO (DISPONIBLE -> USADO) / FECHA DE USO.
 */
export function evaluateAppsScriptActivationResponse(
  payload: unknown
): AppsScriptActivationResult {
  if (!payload || typeof payload !== 'object') {
    return {
      authorized: false,
      status: 'ERROR',
      invalidServerResponse: true,
      reason:
        'Respuesta no válida del servidor de licencias (Apps Script). Verifica el despliegue de doPost/doGet.',
    };
  }

  const obj = payload as Record<string, unknown>;
  const rawStatus = typeof obj.status === 'string' ? obj.status.trim().toUpperCase() : '';
  const usedAt = typeof obj.usedAt === 'string' ? obj.usedAt.trim() : undefined;
  const reasonFromServer =
    typeof obj.reason === 'string' && obj.reason.trim()
      ? obj.reason.trim()
      : typeof obj.message === 'string' && obj.message.trim()
        ? obj.message.trim()
        : '';

  if (obj.authorized === true) {
    return {
      authorized: true,
      status: 'USADO',
      usedAt,
      reason: reasonFromServer || 'Dispositivo activado correctamente.',
    };
  }

  if (obj.authorized === false) {
    if (rawStatus === 'USADO') {
      return {
        authorized: false,
        status: 'USADO',
        usedAt,
        reason:
          reasonFromServer ||
          'Este código ya figura como USADO en la hoja de licencias. Solicita una nueva activación.',
      };
    }
    if (rawStatus === 'NOT_FOUND') {
      return {
        authorized: false,
        status: 'NOT_FOUND',
        reason:
          reasonFromServer ||
          'El código no aparece como DISPONIBLE en la hoja de licencias. Envíalo al administrador por WhatsApp.',
      };
    }
    return {
      authorized: false,
      status: rawStatus === 'BLOCKED' ? 'BLOCKED' : 'ERROR',
      reason:
        reasonFromServer ||
        'No se pudo activar este código. Verifica que figure como DISPONIBLE en la hoja.',
    };
  }

  return {
    authorized: false,
    status: 'ERROR',
    invalidServerResponse: true,
    reason:
      'El Web App de Google Apps Script aún no tiene la función de activación (CODIGO / ESTADO / FECHA DE USO). Actualiza el script publicado.',
  };
}

export interface LicenseRevalidationResult {
  outcome: 'authorized' | 'revoked' | 'inconclusive';
  status?: string;
  reason?: string;
}

/**
 * Evalúa en segundo plano la respuesta JSON de ?action=verifyLicense&codigo=...:
 * - Solo si el servidor responde explícitamente authorized: false se revoca la licencia local.
 * - Respuestas vacías, HTML o malformadas retornan inconclusive para no afectar uso offline.
 */
export function evaluateVerifyLicenseResponse(
  payload: unknown
): LicenseRevalidationResult {
  if (!payload || typeof payload !== 'object') {
    return { outcome: 'inconclusive' };
  }

  const obj = payload as Record<string, unknown>;
  const rawStatus =
    typeof obj.status === 'string' ? obj.status.trim().toUpperCase() : '';
  const reasonFromServer =
    typeof obj.reason === 'string' && obj.reason.trim()
      ? obj.reason.trim()
      : typeof obj.message === 'string' && obj.message.trim()
        ? obj.message.trim()
        : '';

  if (obj.authorized === true) {
    return {
      outcome: 'authorized',
      status: rawStatus || 'USADO',
      reason: reasonFromServer || undefined,
    };
  }

  if (obj.authorized === false) {
    return {
      outcome: 'revoked',
      status: rawStatus || 'REVOKED',
      reason:
        reasonFromServer ||
        (rawStatus === 'REVOKED'
          ? 'Tu código de activación fue eliminado o revocado por el administrador.'
          : 'Tu licencia ya no se encuentra autorizada en la hoja de cálculo. Solicita una nueva activación.'),
    };
  }

  return { outcome: 'inconclusive' };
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

const SHARE_TOKEN_PREFIX = 'at1_';
const SHARE_MASK_KEY = [
  0x41, 0x74, 0x72, 0x69, 0x6c, 0x2d, 0x47, 0x72,
  0x75, 0x70, 0x6f, 0x2d, 0x32, 0x30, 0x32, 0x36,
];

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  const base64 =
    typeof btoa === 'function'
      ? btoa(binary)
      : Buffer.from(bytes).toString('base64');
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(input: string): Uint8Array | null {
  try {
    let base64 = input.replace(/-/g, '+').replace(/_/g, '/');
    while (base64.length % 4 !== 0) {
      base64 += '=';
    }
    if (typeof atob === 'function') {
      const binary = atob(base64);
      const out = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        out[i] = binary.charCodeAt(i);
      }
      return out;
    }
    return new Uint8Array(Buffer.from(base64, 'base64'));
  } catch {
    return null;
  }
}

function isValidSheetIdCandidate(value: string): boolean {
  return (
    /^[a-zA-Z0-9_-]{20,80}$/.test(value) ||
    value.startsWith('demo-group-sheet')
  );
}

export interface GroupSharePayload {
  spreadsheetId: string;
  groupName?: string;
  attendanceFolderId?: string;
}

export function encodeGroupShareToken(payload: GroupSharePayload): string {
  const cleanId = payload.spreadsheetId.trim();
  const cleanName = payload.groupName?.trim();
  const compact: { i: string; n?: string } = cleanName
    ? { i: cleanId, n: cleanName.slice(0, 80) }
    : { i: cleanId };
  const rawBytes = new TextEncoder().encode(JSON.stringify(compact));
  const masked = new Uint8Array(rawBytes.length);
  for (let i = 0; i < rawBytes.length; i++) {
    masked[i] =
      (rawBytes[i] ^ SHARE_MASK_KEY[i % SHARE_MASK_KEY.length] ^ ((i * 31) & 0xff)) & 0xff;
  }
  return `${SHARE_TOKEN_PREFIX}${bytesToBase64Url(masked)}`;
}

export function decodeGroupShareToken(token: string): GroupSharePayload | null {
  const trimmed = token.trim();
  if (!trimmed.startsWith(SHARE_TOKEN_PREFIX)) {
    return null;
  }
  const encodedBody = trimmed.slice(SHARE_TOKEN_PREFIX.length);
  if (!encodedBody) return null;
  const masked = base64UrlToBytes(encodedBody);
  if (!masked || masked.length === 0) return null;

  const rawBytes = new Uint8Array(masked.length);
  for (let i = 0; i < masked.length; i++) {
    rawBytes[i] =
      (masked[i] ^ SHARE_MASK_KEY[i % SHARE_MASK_KEY.length] ^ ((i * 31) & 0xff)) & 0xff;
  }
  try {
    const json = new TextDecoder().decode(rawBytes);
    const parsed = JSON.parse(json) as { i?: unknown; n?: unknown };
    if (!parsed || typeof parsed.i !== 'string') return null;
    const spreadsheetId = parsed.i.trim();
    if (!isValidSheetIdCandidate(spreadsheetId)) return null;
    const groupName =
      typeof parsed.n === 'string' && parsed.n.trim() ? parsed.n.trim() : undefined;
    return { spreadsheetId, groupName };
  } catch {
    return null;
  }
}

export function extractShareGroupPayload(input: string): GroupSharePayload | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  // 1) Raw obfuscated token (at1_...)
  if (trimmed.startsWith(SHARE_TOKEN_PREFIX)) {
    return decodeGroupShareToken(trimmed);
  }

  // 2) Full or relative URL (?g=at1_... or legacy ?grupo=... / ?sheetId=...)
  try {
    const url =
      trimmed.startsWith('http://') || trimmed.startsWith('https://')
        ? new URL(trimmed)
        : trimmed.includes('?')
          ? new URL(
              trimmed.startsWith('?') ? `https://atril.local/${trimmed}` : `https://atril.local/${trimmed.replace(/^\.?\//, '')}`
            )
          : null;

    if (url) {
      const rawFolderParam = (url.searchParams.get('folder') || '').trim();
      const validFolderId =
        rawFolderParam && /^[a-zA-Z0-9_-]{10,120}$/.test(rawFolderParam)
          ? rawFolderParam
          : undefined;

      const encodedParam =
        url.searchParams.get('g') ||
        url.searchParams.get('d') ||
        url.searchParams.get('token');
      if (encodedParam) {
        const decoded = decodeGroupShareToken(encodedParam);
        if (decoded) {
          return validFolderId ? { ...decoded, attendanceFolderId: validFolderId } : decoded;
        }
        if (isValidSheetIdCandidate(encodedParam.trim())) {
          return validFolderId
            ? { spreadsheetId: encodedParam.trim(), attendanceFolderId: validFolderId }
            : { spreadsheetId: encodedParam.trim() };
        }
      }

      const legacyParam =
        url.searchParams.get('grupo') || url.searchParams.get('sheetId');
      if (legacyParam) {
        const decodedLegacy = decodeGroupShareToken(legacyParam);
        if (decodedLegacy) {
          return validFolderId
            ? { ...decodedLegacy, attendanceFolderId: validFolderId }
            : decodedLegacy;
        }
        if (isValidSheetIdCandidate(legacyParam.trim())) {
          return validFolderId
            ? { spreadsheetId: legacyParam.trim(), attendanceFolderId: validFolderId }
            : { spreadsheetId: legacyParam.trim() };
        }
      }
    }
  } catch {
    // Fallback to regex matching
  }

  const sheetsMatch = trimmed.match(/\/(?:spreadsheets|file)\/d\/([a-zA-Z0-9_-]{20,80})/);
  if (sheetsMatch) {
    return { spreadsheetId: sheetsMatch[1] };
  }

  if (/^[a-zA-Z0-9_-]{28,80}$/.test(trimmed) || trimmed.startsWith('demo-group-sheet')) {
    return { spreadsheetId: trimmed };
  }

  return null;
}

export function extractSpreadsheetId(input: string): string | null {
  return extractShareGroupPayload(input)?.spreadsheetId ?? null;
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
          'Este dispositivo fue vetado por el director del grupo y no tiene acceso al repertorio.',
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

export function checkGroupJoinRequestStatus(
  groupAccess:
    | {
        restrictedToMembers?: boolean;
        members?: Array<{ email: string }>;
        blockedEmails?: string[];
        approvedDevices?: Array<{ deviceId: string; email?: string }>;
        blockedDevices?: Array<{ deviceId: string }>;
      }
    | undefined,
  userEmail: string | null | undefined,
  deviceId?: string | null
): { status: 'approved' | 'pending' | 'blocked'; reason?: string } {
  const memberCheck = checkGroupMemberAccess(groupAccess, userEmail, deviceId);
  if (!memberCheck.allowed) {
    return { status: 'blocked', reason: memberCheck.reason };
  }

  const normDevice = (deviceId || '').trim().toUpperCase();
  const normEmail = (userEmail || '').trim().toLowerCase();

  if (groupAccess?.restrictedToMembers && normEmail) {
    const allowedSet = new Set(
      (groupAccess.members || []).map((m) => m.email.trim().toLowerCase()).filter(Boolean)
    );
    if (allowedSet.has(normEmail)) {
      return { status: 'approved' };
    }
  }

  const approvedList = groupAccess?.approvedDevices || [];
  const isApproved = approvedList.some((d) => {
    const dId = (d.deviceId || '').trim().toUpperCase();
    const dEmail = (d.email || '').trim().toLowerCase();
    if (normDevice && dId && dId === normDevice) return true;
    if (normEmail && dEmail && dEmail === normEmail) return true;
    return false;
  });

  if (isApproved) {
    return { status: 'approved' };
  }

  return {
    status: 'pending',
    reason:
      'Tu solicitud de ingreso fue enviada al director. Espera a que acepte tu acceso para ver el repertorio.',
  };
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

export function clearWorkspaceSingersLocalStorage(
  session: {
    mode: 'personal' | 'create-group' | 'join-group';
    spreadsheetId?: string | null;
    workspaceName?: string | null;
  },
  storage?: Pick<Storage, 'removeItem'>
): void {
  const targetStorage =
    storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
  if (!targetStorage) return;
  const baseKey = getGlobalSingerStorageKey(session);
  try {
    targetStorage.removeItem(baseKey);
    targetStorage.removeItem(`${baseKey}__singers_order`);
  } catch {
    // ignore storage access errors
  }
}

export function removeSingerFromWorkspaceLocalStorage(
  session: {
    mode: 'personal' | 'create-group' | 'join-group';
    spreadsheetId?: string | null;
    workspaceName?: string | null;
  },
  singerName: string,
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
): void {
  const targetStorage =
    storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
  const cleanSinger = singerName.trim().toUpperCase();
  if (!targetStorage || !cleanSinger) return;

  const baseKey = getGlobalSingerStorageKey(session);
  const orderKey = `${baseKey}__singers_order`;

  try {
    const active = targetStorage.getItem(baseKey);
    if (active && active.trim().toUpperCase() === cleanSinger) {
      targetStorage.removeItem(baseKey);
    }

    const rawOrder = targetStorage.getItem(orderKey);
    if (rawOrder) {
      const parsed = JSON.parse(rawOrder) as unknown;
      if (Array.isArray(parsed)) {
        const filtered = parsed
          .map((item) => String(item).trim().toUpperCase())
          .filter((item) => Boolean(item) && item !== cleanSinger);
        if (filtered.length === 0) {
          targetStorage.removeItem(orderKey);
        } else {
          targetStorage.setItem(orderKey, JSON.stringify(filtered));
        }
      }
    }
  } catch {
    // ignore storage access errors
  }
}

export function formatGroupHeaderName(rawName?: string | null): string {
  let current = (rawName || '').trim();
  let prev = '';
  while (current !== prev) {
    prev = current;
    current = current
      .replace(/\.json$/i, '')
      .replace(/^Grupo:\s*/i, '')
      .replace(
        /\s*[-–—]\s*(Atril|AcordeCloud|Google Drive|Google Sheets|Hojas de c[aá]lculo de Google)\s*$/i,
        ''
      )
      .trim();
  }
  return current;
}

export function formatGroupDisplayName(rawName?: string | null): string {
  return formatGroupHeaderName(rawName).toUpperCase();
}

export function isLocalPendingGroupId(id?: string | null): boolean {
  const trimmed = (id || '').trim();
  return trimmed.startsWith('grp_') || trimmed.startsWith('demo-group-sheet');
}

export function findMatchingGroupByNameOrId<T extends { id: string; name: string }>(
  groups: T[],
  nameOrId: string
): T | undefined {
  const cleanId = nameOrId.trim();
  const cleanName = formatGroupDisplayName(nameOrId);
  if (!cleanId && !cleanName) return undefined;

  const byId = groups.find((g) => g.id === cleanId);
  if (byId) return byId;

  if (!cleanName) return undefined;
  const matches = groups.filter((g) => formatGroupDisplayName(g.name) === cleanName);
  if (matches.length === 0) return undefined;
  return matches.find((g) => !isLocalPendingGroupId(g.id)) ?? matches[0];
}

export function dedupeGroupSummaries<T extends { id: string; name: string }>(
  groups: T[],
  preferredIds?: ReadonlySet<string>
): T[] {
  const byId = new Map<string, T>();
  for (const g of groups) {
    if (!g || typeof g.id !== 'string' || !g.id.trim() || typeof g.name !== 'string') {
      continue;
    }
    const existing = byId.get(g.id);
    if (!existing) {
      byId.set(g.id, g);
    }
  }

  const byName = new Map<string, T>();
  const orderedKeys: string[] = [];

  for (const g of byId.values()) {
    const normName = formatGroupDisplayName(g.name);
    const dedupeKey = normName ? `name:${normName}` : `id:${g.id}`;
    const existing = byName.get(dedupeKey);
    if (!existing) {
      byName.set(dedupeKey, g);
      orderedKeys.push(dedupeKey);
      continue;
    }

    const existingIsLocal = isLocalPendingGroupId(existing.id);
    const candidateIsLocal = isLocalPendingGroupId(g.id);

    // Always prefer real Google Drive spreadsheet ID over local grp_... placeholder
    if (existingIsLocal && !candidateIsLocal) {
      byName.set(dedupeKey, g);
      continue;
    }
    if (!existingIsLocal && candidateIsLocal) {
      continue;
    }

    if (preferredIds) {
      const existingPreferred = preferredIds.has(existing.id);
      const candidatePreferred = preferredIds.has(g.id);
      if (!existingPreferred && candidatePreferred) {
        byName.set(dedupeKey, g);
      }
    }
  }

  return orderedKeys
    .map((key) => byName.get(key))
    .filter((item): item is T => Boolean(item));
}

export function findOwnedGroupForSharedLink<T extends { id: string; name: string }>(
  ownedGroups: ReadonlyArray<T>,
  shareInput: string,
  promotedIdMap?: Record<string, string>
): T | undefined {
  const payload = extractShareGroupPayload(shareInput);
  const sheetId = payload?.spreadsheetId?.trim();
  if (!sheetId) return undefined;

  const directMatch = ownedGroups.find((g) => g.id === sheetId);
  if (directMatch) return directMatch;

  if (promotedIdMap) {
    for (const [localId, driveId] of Object.entries(promotedIdMap)) {
      if (driveId === sheetId || localId === sheetId) {
        const mappedMatch = ownedGroups.find(
          (g) => g.id === localId || g.id === driveId
        );
        if (mappedMatch) return mappedMatch;
      }
    }
  }

  return undefined;
}

export function excludeOwnedFromJoinedGroups<T extends { spreadsheetId: string }>(
  joinedGroups: T[],
  ownedGroups: ReadonlyArray<{ id: string }>,
  promotedIdMap?: Record<string, string>
): T[] {
  const ownedIds = new Set<string>();
  for (const g of ownedGroups) {
    if (g?.id) ownedIds.add(g.id);
  }
  if (promotedIdMap) {
    for (const [localId, driveId] of Object.entries(promotedIdMap)) {
      if (ownedIds.has(localId) || ownedIds.has(driveId)) {
        ownedIds.add(localId);
        ownedIds.add(driveId);
      }
    }
  }
  return joinedGroups.filter((j) => !ownedIds.has(j.spreadsheetId));
}

export function mergeJoinedDeviceLists(
  lists: ReadonlyArray<ReadonlyArray<GroupDeviceEntry> | undefined>,
  blockedDevices?: ReadonlyArray<Pick<GroupDeviceEntry, 'deviceId'> & Partial<GroupDeviceEntry>>,
  blockedEmails?: ReadonlyArray<string>
): GroupDeviceEntry[] {
  const blockedDevSet = new Set(
    (blockedDevices || [])
      .map((d) => (d.deviceId || '').trim().toUpperCase())
      .filter(Boolean)
  );
  const blockedEmailSet = new Set(
    (blockedEmails || []).map((e) => (e || '').trim().toLowerCase()).filter(Boolean)
  );

  const byDeviceId = new Map<string, GroupDeviceEntry>();

  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const raw of list) {
      if (!raw || typeof raw.deviceId !== 'string') continue;
      const normId = raw.deviceId.trim().toUpperCase();
      if (!normId || blockedDevSet.has(normId)) continue;
      const normEmail = typeof raw.email === 'string' ? raw.email.trim().toLowerCase() : '';
      if (normEmail && blockedEmailSet.has(normEmail)) continue;

      const cleanBrowser =
        typeof raw.browser === 'string' &&
        raw.browser.trim() &&
        !/^DEV-/i.test(raw.browser.trim())
          ? raw.browser.trim()
          : undefined;
      const rawName = (raw.name || '').trim();
      const emailPrefix = normEmail ? normEmail.split('@')[0] : '';
      const cleanName =
        rawName && !/^DEV-/i.test(rawName)
          ? rawName
          : emailPrefix || cleanBrowser || 'Integrante';
      const joinedAt = (raw.joinedAt || '').trim() || new Date().toISOString();
      const lastSeenAt = (raw.lastSeenAt || '').trim() || joinedAt;

      const rawStatus =
        raw.status === 'approved' || raw.status === 'pending' ? raw.status : undefined;

      const existing = byDeviceId.get(normId);
      if (!existing) {
        byDeviceId.set(normId, {
          deviceId: normId,
          name: cleanName,
          ...(cleanBrowser ? { browser: cleanBrowser } : {}),
          ...(normEmail ? { email: normEmail } : {}),
          ...(rawStatus ? { status: rawStatus } : {}),
          joinedAt,
          lastSeenAt,
        });
      } else {
        const earliestJoined =
          existing.joinedAt && joinedAt && existing.joinedAt < joinedAt
            ? existing.joinedAt
            : joinedAt || existing.joinedAt;
        const latestSeen =
          existing.lastSeenAt && lastSeenAt && existing.lastSeenAt > lastSeenAt
            ? existing.lastSeenAt
            : lastSeenAt || existing.lastSeenAt;
        const chosenName =
          latestSeen === lastSeenAt && cleanName && cleanName !== 'Integrante'
            ? cleanName
            : existing.name !== 'Integrante'
              ? existing.name
              : cleanName;
        const chosenBrowser =
          latestSeen === lastSeenAt && cleanBrowser
            ? cleanBrowser
            : existing.browser || cleanBrowser;
        const chosenStatus =
          existing.status === 'approved' || rawStatus === 'approved'
            ? 'approved'
            : rawStatus || existing.status;
        byDeviceId.set(normId, {
          deviceId: normId,
          name: chosenName,
          ...(chosenBrowser ? { browser: chosenBrowser } : {}),
          ...(normEmail || existing.email ? { email: normEmail || existing.email } : {}),
          ...(chosenStatus ? { status: chosenStatus } : {}),
          joinedAt: earliestJoined,
          lastSeenAt: latestSeen,
        });
      }
    }
  }

  return Array.from(byDeviceId.values()).sort((a, b) =>
    b.lastSeenAt.localeCompare(a.lastSeenAt)
  );
}

export function partitionGroupAccessEntries(params: {
  joinedDevices?: ReadonlyArray<GroupDeviceEntry>;
  approvedDevices?: ReadonlyArray<GroupDeviceEntry>;
  rejectedDevices?: ReadonlyArray<GroupDeviceEntry>;
  blockedDevices?: ReadonlyArray<GroupDeviceEntry>;
  blockedEmails?: ReadonlyArray<string>;
  ownerEmail?: string | null;
  ownerDeviceId?: string | null;
}): {
  pending: GroupDeviceEntry[];
  approved: GroupDeviceEntry[];
} {
  const cleanApprovedBase = excludeOwnerEntriesFromJoinedDevices(
    mergeJoinedDeviceLists(
      [params.approvedDevices],
      params.blockedDevices,
      params.blockedEmails
    ),
    {
      ownerEmail: params.ownerEmail,
      ownerDeviceId: params.ownerDeviceId,
    }
  );
  const approvedIdSet = new Set(cleanApprovedBase.map((d) => d.deviceId.toUpperCase()));
  const approvedEmailSet = new Set(
    cleanApprovedBase.map((d) => (d.email || '').trim().toLowerCase()).filter(Boolean)
  );
  const rejectedIdSet = new Set(
    (params.rejectedDevices || [])
      .map((d) => (d.deviceId || '').trim().toUpperCase())
      .filter(Boolean)
  );

  const cleanJoined = excludeOwnerEntriesFromJoinedDevices(
    mergeJoinedDeviceLists(
      [params.joinedDevices, params.approvedDevices],
      params.blockedDevices,
      params.blockedEmails
    ),
    {
      ownerEmail: params.ownerEmail,
      ownerDeviceId: params.ownerDeviceId,
    }
  );

  const approved: GroupDeviceEntry[] = [];
  const pending: GroupDeviceEntry[] = [];

  for (const entry of cleanJoined) {
    const devId = entry.deviceId.toUpperCase();
    const email = (entry.email || '').trim().toLowerCase();
    const isApproved =
      approvedIdSet.has(devId) ||
      (email ? approvedEmailSet.has(email) : false);
    if (isApproved) {
      approved.push({ ...entry, status: 'approved' });
    } else if (!rejectedIdSet.has(devId)) {
      pending.push({ ...entry, status: 'pending' });
    }
  }

  return { pending, approved };
}

export function upsertJoinedDeviceEntry(
  groupAccess: GroupAccessConfig | undefined,
  entry: GroupDeviceEntry
): GroupAccessConfig {
  const base: GroupAccessConfig = groupAccess ?? {
    restrictedToMembers: false,
    members: [],
    blockedEmails: [],
    joinedDevices: [],
    blockedDevices: [],
  };

  const mergedJoined = mergeJoinedDeviceLists(
    [base.joinedDevices, [entry]],
    base.blockedDevices,
    base.blockedEmails
  );

  return {
    ...base,
    joinedDevices: mergedJoined,
  };
}

export function isUserOwnerOfGroup(params: {
  spreadsheetId?: string | null;
  ownedGroups?: ReadonlyArray<{ id: string; name: string }>;
  promotedIdMap?: Record<string, string>;
  groupAccess?: Pick<GroupAccessConfig, 'ownerUid' | 'ownerEmail'> | null;
  userEmail?: string | null;
  userUid?: string | null;
}): boolean {
  const cleanSheetId = (params.spreadsheetId || '').trim();
  if (cleanSheetId && params.ownedGroups && params.ownedGroups.length > 0) {
    if (params.ownedGroups.some((g) => g.id === cleanSheetId)) {
      return true;
    }
    if (params.promotedIdMap) {
      for (const [localId, driveId] of Object.entries(params.promotedIdMap)) {
        if (
          (driveId === cleanSheetId || localId === cleanSheetId) &&
          params.ownedGroups.some((g) => g.id === localId || g.id === driveId)
        ) {
          return true;
        }
      }
    }
    if (findOwnedGroupForSharedLink(params.ownedGroups, cleanSheetId, params.promotedIdMap)) {
      return true;
    }
  }

  const normEmail = (params.userEmail || '').trim().toLowerCase();
  const normUid = (params.userUid || '').trim().toLowerCase();
  const ownerEmail = (params.groupAccess?.ownerEmail || '').trim().toLowerCase();
  const ownerUid = (params.groupAccess?.ownerUid || '').trim().toLowerCase();

  if (ownerEmail && normEmail && ownerEmail === normEmail) {
    return true;
  }
  if (ownerUid) {
    if (normUid && ownerUid === normUid) return true;
    if (normEmail && ownerUid === normEmail) return true;
  }

  return false;
}

export function excludeOwnerEntriesFromJoinedDevices(
  devices: ReadonlyArray<GroupDeviceEntry>,
  params: {
    ownerEmail?: string | null;
    ownerDeviceId?: string | null;
  }
): GroupDeviceEntry[] {
  const normOwnerEmail = (params.ownerEmail || '').trim().toLowerCase();
  const normOwnerDevice = (params.ownerDeviceId || '').trim().toUpperCase();

  return devices.filter((entry) => {
    const entryEmail = (entry.email || '').trim().toLowerCase();
    const entryDev = (entry.deviceId || '').trim().toUpperCase();
    if (normOwnerEmail && entryEmail && entryEmail === normOwnerEmail) {
      return false;
    }
    if (
      normOwnerDevice &&
      entryDev === normOwnerDevice &&
      (!entryEmail || (normOwnerEmail && entryEmail === normOwnerEmail))
    ) {
      return false;
    }
    return true;
  });
}

export function buildCleanSameTabUrl(currentHref: string): string {
  try {
    const url = new URL(currentHref);
    url.searchParams.delete('g');
    url.searchParams.delete('folder');
    url.searchParams.delete('grupo');
    url.searchParams.delete('sheetId');
    url.searchParams.delete('d');
    url.searchParams.delete('token');
    return url.toString();
  } catch {
    return currentHref;
  }
}

export function getFriendlyDeviceLabel(
  preferredName?: string | null,
  userAgent?: string
): string {
  const shortName = formatShortPersonName(preferredName || '');
  if (shortName && !/^DEV-/i.test(shortName)) {
    return shortName;
  }
  const ua = (
    userAgent ??
    (typeof navigator !== 'undefined' ? navigator.userAgent || '' : '')
  ).toLowerCase();
  if (ua.includes('iphone')) return 'Equipo iPhone';
  if (ua.includes('ipad')) return 'Equipo iPad';
  if (ua.includes('android')) return 'Equipo Android';
  if (ua.includes('windows')) return 'Equipo Windows';
  if (ua.includes('macintosh') || ua.includes('mac os')) return 'Equipo Mac';
  if (ua.includes('linux')) return 'Equipo Linux';
  return 'Integrante';
}

export function getFriendlyBrowserModelLabel(userAgent?: string): string {
  const ua = (
    userAgent ??
    (typeof navigator !== 'undefined' ? navigator.userAgent || '' : '')
  ).toLowerCase();

  let browser = 'Navegador';
  if (ua.includes('edg/') || ua.includes('edga/') || ua.includes('edgios/')) {
    browser = 'Edge';
  } else if (ua.includes('opr/') || ua.includes('opera')) {
    browser = 'Opera';
  } else if (ua.includes('samsungbrowser')) {
    browser = 'Samsung Internet';
  } else if (ua.includes('firefox') || ua.includes('fxios')) {
    browser = 'Firefox';
  } else if (ua.includes('crios') || (ua.includes('chrome') && !ua.includes('edg'))) {
    browser = 'Chrome';
  } else if (ua.includes('safari') && !ua.includes('chrome')) {
    browser = 'Safari';
  }

  let platform = 'Equipo';
  if (ua.includes('iphone')) {
    platform = 'iPhone';
  } else if (ua.includes('ipad')) {
    platform = 'iPad';
  } else if (ua.includes('android')) {
    platform = 'Android';
  } else if (ua.includes('windows')) {
    platform = 'Windows';
  } else if (ua.includes('macintosh') || ua.includes('mac os')) {
    platform = 'Mac';
  } else if (ua.includes('linux')) {
    platform = 'Linux';
  }

  return `${browser} · ${platform}`;
}

export function resolveGuestDisplayLabel(
  preferredName?: string | null,
  userAgent?: string
): { name: string; browser: string } {
  const browser = getFriendlyBrowserModelLabel(userAgent);
  const raw = (preferredName || '').trim();
  if (raw && !/^DEV-/i.test(raw) && !/^AT-/i.test(raw)) {
    const isFallbackDeviceLabel =
      raw.includes(' · ') || /^Equipo\s+/i.test(raw) || raw === browser;
    const clean = isFallbackDeviceLabel ? raw : formatShortPersonName(raw) || raw;
    if (clean && !/^DEV-/i.test(clean)) {
      return { name: clean, browser };
    }
  }
  return { name: browser, browser };
}
