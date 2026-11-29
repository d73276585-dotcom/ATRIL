import test from 'node:test';
import assert from 'node:assert/strict';
import {
  generateDeviceRequestCode,
  validateCodeBelongsToDevice,
  parseCsvRows,
  evaluateSheetActivationRows,
  extractSpreadsheetId,
  checkGroupMemberAccess,
  formatShortPersonName,
  getGlobalSingerStorageKey,
  deriveDeviceCode,
  deriveActivationKey,
  verifyActivationKeyForAccountAndDevice,
  validateDriveDeviceBinding,
  DEVICE_ALREADY_BOUND_ERROR,
} from './activation';
import { isPopupFallbackError, WORKSPACE_SCOPES } from '../services/firebaseAuth';

test('device activation code binds strictly to originating device', () => {
  const deviceA = 'DEV-99887766-AAAA';
  const deviceB = 'DEV-11223344-BBBB';

  const codeA = generateDeviceRequestCode(deviceA, 'K7M2');
  assert.equal(validateCodeBelongsToDevice(codeA, deviceA).valid, true);
  assert.equal(validateCodeBelongsToDevice(codeA, deviceB).valid, false);
  assert.equal(validateCodeBelongsToDevice(`${codeA.slice(0, -1)}Z`, deviceA).valid, false);
});

test('parses CSV rows with quotes and evaluates activation sheet rules', () => {
  const deviceA = 'DEV-99887766-AAAA';
  const codeA = generateDeviceRequestCode(deviceA, 'P9X4');

  const csv = [
    'Codigo,Estado,Nombre',
    `"${codeA}","ACTIVO","Juan Perez"`,
    '"REP-XXXXXX-1111-AA","BLOQUEADO","Otro"',
  ].join('\n');

  const rows = parseCsvRows(csv);
  assert.equal(rows.length, 3);

  const ok = evaluateSheetActivationRows(rows, codeA, deviceA);
  assert.equal(ok.authorized, true);

  const missing = evaluateSheetActivationRows(
    rows,
    generateDeviceRequestCode(deviceA, 'ZZZZ'),
    deviceA
  );
  assert.equal(missing.authorized, false);

  const pendingCsv = `Codigo,Estado\n${codeA},PENDIENTE`;
  const blocked = evaluateSheetActivationRows(parseCsvRows(pendingCsv), codeA, deviceA);
  assert.equal(blocked.authorized, false);
});

test('extracts spreadsheet ID from Google Sheets URLs, invite URLs, and raw IDs', () => {
  const id = '1GwlDvznRkgtLQgs1MzH-sJZu08MBHHkvZPH0gl_ZCgE';
  assert.equal(
    extractSpreadsheetId(`https://docs.google.com/spreadsheets/d/${id}/edit?usp=drivesdk`),
    id
  );
  assert.equal(
    extractSpreadsheetId(`https://app.example.com/?grupo=${id}`),
    id
  );
  assert.equal(extractSpreadsheetId(id), id);
  assert.equal(extractSpreadsheetId('not-a-valid-sheet-id'), null);
});

test('enforces blocked emails and member-restricted group access', () => {
  const config = {
    restrictedToMembers: true,
    members: [{ email: 'ana@gmail.com' }],
    blockedEmails: ['ex@gmail.com'],
  };

  assert.equal(checkGroupMemberAccess(config, 'ana@gmail.com').allowed, true);
  assert.equal(checkGroupMemberAccess(config, 'ex@gmail.com').allowed, false);
  assert.equal(checkGroupMemberAccess(config, 'desconocido@gmail.com').allowed, false);
  assert.equal(checkGroupMemberAccess(config, null).allowed, false);
  assert.equal(checkGroupMemberAccess({ restrictedToMembers: false, members: [], blockedEmails: ['ex@gmail.com'] }, 'ex@gmail.com').allowed, false);
  assert.equal(checkGroupMemberAccess({ restrictedToMembers: false, members: [], blockedEmails: ['ex@gmail.com'] }, 'ok@gmail.com').allowed, true);
  assert.equal(
    checkGroupMemberAccess(
      {
        restrictedToMembers: false,
        members: [],
        blockedEmails: [],
        blockedDevices: [{ deviceId: 'DEV-BAD-123' }],
      },
      null,
      'DEV-BAD-123'
    ).allowed,
    false
  );
  assert.equal(
    checkGroupMemberAccess(
      {
        restrictedToMembers: false,
        members: [],
        blockedEmails: [],
        blockedDevices: [{ deviceId: 'DEV-BAD-123' }],
      },
      null,
      'DEV-GOOD-999'
    ).allowed,
    true
  );
});

test('formats person name as first name and first surname only', () => {
  assert.equal(formatShortPersonName('Diego Viscarra Ramos'), 'Diego Viscarra');
  assert.equal(formatShortPersonName('  Maria   Elena   Lopez   Gomez  '), 'Maria Elena');
  assert.equal(formatShortPersonName('Carlos'), 'Carlos');
  assert.equal(formatShortPersonName(''), '');
  assert.equal(formatShortPersonName(null), '');
});

test('scopes Modo Ensayo singer storage key independently per workspace', () => {
  const personalKey = getGlobalSingerStorageKey({
    mode: 'personal',
    spreadsheetId: 'abc',
  });
  const groupAKey = getGlobalSingerStorageKey({
    mode: 'create-group',
    spreadsheetId: 'sheet-group-a',
  });
  const groupBKey = getGlobalSingerStorageKey({
    mode: 'create-group',
    spreadsheetId: 'sheet-group-b',
  });
  const joinAKey = getGlobalSingerStorageKey({
    mode: 'join-group',
    spreadsheetId: 'sheet-group-a',
  });

  assert.notEqual(personalKey, groupAKey);
  assert.notEqual(groupAKey, groupBKey);
  assert.notEqual(groupAKey, joinAKey);
});

test('derives deterministic HMAC-SHA256 device codes and offline activation keys per email + deviceId', async () => {
  const email = 'D8420421@gmail.com';
  const deviceA = 'DEV-AAAA1111-BBBB';
  const deviceB = 'DEV-CCCC2222-DDDD';

  const codeA1 = await deriveDeviceCode(email, deviceA);
  const codeA2 = await deriveDeviceCode('  d8420421@gmail.com ', 'dev-aaaa1111-bbbb');
  const codeB = await deriveDeviceCode(email, deviceB);

  assert.match(codeA1, /^ATR-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}$/);
  assert.equal(codeA1, codeA2);
  assert.notEqual(codeA1, codeB);

  const keyA = await deriveActivationKey(codeA1);
  assert.match(keyA, /^ACT-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{5}-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{5}$/);

  const ok = await verifyActivationKeyForAccountAndDevice({
    activationKey: keyA.toLowerCase(),
    email,
    deviceId: deviceA,
  });
  assert.equal(ok.valid, true);
  assert.equal(ok.normalizedKey, keyA);

  const wrongDevice = await verifyActivationKeyForAccountAndDevice({
    activationKey: keyA,
    email,
    deviceId: deviceB,
  });
  assert.equal(wrongDevice.valid, false);

  const wrongEmail = await verifyActivationKeyForAccountAndDevice({
    activationKey: keyA,
    email: 'otro@gmail.com',
    deviceId: deviceA,
  });
  assert.equal(wrongEmail.valid, false);

  const deviceCodeAsKey = await verifyActivationKeyForAccountAndDevice({
    activationKey: codeA1,
    email,
    deviceId: deviceA,
  });
  assert.equal(deviceCodeAsKey.valid, false);

  const badFormat = await verifyActivationKeyForAccountAndDevice({
    activationKey: 'INVALID-123',
    email,
    deviceId: deviceA,
  });
  assert.equal(badFormat.valid, false);
});

test('enforces strict 1-account = 1-device Google Drive license binding', () => {
  assert.equal(validateDriveDeviceBinding(null, 'DEV-1111').allowed, true);
  assert.equal(validateDriveDeviceBinding('DEV-1111', 'dev-1111').allowed, true);

  const conflict = validateDriveDeviceBinding('DEV-1111', 'DEV-2222');
  assert.equal(conflict.allowed, false);
  assert.equal(conflict.reason, DEVICE_ALREADY_BOUND_ERROR);
});

test('configures GoogleAuthProvider strictly with drive.file and detects COOP/popup fallback errors', () => {
  assert.deepEqual([...WORKSPACE_SCOPES], ['https://www.googleapis.com/auth/drive.file']);

  assert.equal(isPopupFallbackError({ code: 'auth/popup-blocked' }), true);
  assert.equal(isPopupFallbackError({ code: 'auth/popup-closed-by-user' }), true);
  assert.equal(
    isPopupFallbackError(new Error('Cross-Origin-Opener-Policy policy would block the window.closed call.')),
    true
  );
  assert.equal(isPopupFallbackError({ code: 'auth/network-request-failed' }), false);
});
