import test from 'node:test';
import assert from 'node:assert/strict';
import {
  generateDeviceRequestCode,
  validateCodeBelongsToDevice,
  parseCsvRows,
  evaluateSheetActivationRows,
  extractSpreadsheetId,
  extractShareGroupPayload,
  encodeGroupShareToken,
  decodeGroupShareToken,
  checkGroupMemberAccess,
  checkGroupJoinRequestStatus,
  partitionGroupAccessEntries,
  formatShortPersonName,
  getGlobalSingerStorageKey,
  clearWorkspaceSingersLocalStorage,
  removeSingerFromWorkspaceLocalStorage,
  formatGroupHeaderName,
  formatGroupDisplayName,
  isLocalPendingGroupId,
  dedupeGroupSummaries,
  excludeOwnedFromJoinedGroups,
  findMatchingGroupByNameOrId,
  findOwnedGroupForSharedLink,
  deriveDeviceCode,
  verifyDeviceCodeForAccountAndDevice,
  evaluateAppsScriptActivationResponse,
  evaluateVerifyLicenseResponse,
  getLockedAccountMessage,
  isUserOwnerOfGroup,
  excludeOwnerEntriesFromJoinedDevices,
  mergeJoinedDeviceLists,
  upsertJoinedDeviceEntry,
  buildCleanSameTabUrl,
  getFriendlyDeviceLabel,
  GAS_WEB_APP_URL,
} from './activation';
import {
  isPopupFallbackError,
  shouldUseRedirectFallback,
  WORKSPACE_SCOPES,
} from '../services/firebaseAuth';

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

test('derives unique ATR- device codes per (email + deviceId) so second devices generate new codes', async () => {
  const email = 'D8420421@gmail.com';
  const phoneDevice = 'DEV-AAAA1111-BBBB';
  const tabletDevice = 'DEV-CCCC2222-DDDD';

  const phoneCode1 = await deriveDeviceCode(email, phoneDevice);
  const phoneCode2 = await deriveDeviceCode('  d8420421@gmail.com ', 'dev-aaaa1111-bbbb');
  const tabletCode = await deriveDeviceCode(email, tabletDevice);

  assert.match(phoneCode1, /^ATR-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}$/);
  assert.equal(phoneCode1, phoneCode2);
  assert.notEqual(phoneCode1, tabletCode);

  const ok = await verifyDeviceCodeForAccountAndDevice({
    enteredCode: phoneCode1.toLowerCase(),
    email,
    deviceId: phoneDevice,
  });
  assert.equal(ok.valid, true);
  assert.equal(ok.deviceCode, phoneCode1);

  const wrongDevice = await verifyDeviceCodeForAccountAndDevice({
    enteredCode: phoneCode1,
    email,
    deviceId: tabletDevice,
  });
  assert.equal(wrongDevice.valid, false);

  const wrongEmail = await verifyDeviceCodeForAccountAndDevice({
    enteredCode: phoneCode1,
    email: 'otro@gmail.com',
    deviceId: phoneDevice,
  });
  assert.equal(wrongEmail.valid, false);

  const badFormat = await verifyDeviceCodeForAccountAndDevice({
    enteredCode: 'ACT-12345-67890',
    email,
    deviceId: phoneDevice,
  });
  assert.equal(badFormat.valid, false);
});

test('evaluates Google Apps Script DISPONIBLE -> USADO responses and preserves GAS_WEB_APP_URL', () => {
  assert.equal(
    GAS_WEB_APP_URL,
    'https://script.google.com/macros/s/AKfycbx1MCw82Uk2AJtR0rHsjDOKYRURXW3e4FX5i5T6nx8Lh-hN7b7HTgSxGg0BlC8x_jJ-4g/exec'
  );

  const ok = evaluateAppsScriptActivationResponse({
    authorized: true,
    status: 'USADO',
    usedAt: '2026-11-29 06:15:00',
  });
  assert.equal(ok.authorized, true);
  assert.equal(ok.status, 'USADO');
  assert.equal(ok.usedAt, '2026-11-29 06:15:00');

  const alreadyUsed = evaluateAppsScriptActivationResponse({
    authorized: false,
    status: 'USADO',
    reason: 'Este código ya fue USADO anteriormente.',
  });
  assert.equal(alreadyUsed.authorized, false);
  assert.equal(alreadyUsed.status, 'USADO');

  const notFound = evaluateAppsScriptActivationResponse({
    authorized: false,
    status: 'NOT_FOUND',
  });
  assert.equal(notFound.authorized, false);
  assert.equal(notFound.status, 'NOT_FOUND');

  assert.equal(
    getLockedAccountMessage('D8420421@gmail.com'),
    'Este dispositivo está vinculado exclusivamente a la cuenta d8420421@gmail.com. No se permite cambiar de cuenta de Google en este equipo.'
  );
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

  assert.equal(shouldUseRedirectFallback({ code: 'auth/popup-closed-by-user' }), false);
  assert.equal(shouldUseRedirectFallback({ code: 'auth/cancelled-popup-request' }), false);
  assert.equal(shouldUseRedirectFallback({ code: 'auth/popup-blocked' }), true);
});

test('clearWorkspaceSingersLocalStorage isolates singer cleanup strictly to the active workspace', () => {
  const store = new Map<string, string>([
    ['atril_global_singer_personal', 'JUAN'],
    ['atril_global_singer_personal__singers_order', '["JUAN","MARIA"]'],
    ['atril_global_singer_create-group_grp-A', 'PEDRO'],
    ['atril_global_singer_create-group_grp-A__singers_order', '["PEDRO"]'],
    ['atril_global_singer_create-group_grp-B', 'LUCIA'],
    ['atril_global_singer_create-group_grp-B__singers_order', '["LUCIA"]'],
  ]);
  const mockStorage: Pick<Storage, 'removeItem'> = {
    removeItem(key: string) {
      store.delete(key);
    },
  };

  clearWorkspaceSingersLocalStorage(
    { mode: 'create-group', spreadsheetId: 'grp-A' },
    mockStorage
  );

  assert.equal(store.has('atril_global_singer_create-group_grp-A'), false);
  assert.equal(store.has('atril_global_singer_create-group_grp-A__singers_order'), false);
  assert.equal(store.get('atril_global_singer_personal'), 'JUAN');
  assert.equal(store.get('atril_global_singer_create-group_grp-B'), 'LUCIA');
});

test('removeSingerFromWorkspaceLocalStorage removes only the targeted singer in the active workspace', () => {
  const store = new Map<string, string>([
    ['atril_global_singer_personal', 'JUAN'],
    ['atril_global_singer_personal__singers_order', '["JUAN","MARIA"]'],
    ['atril_global_singer_create-group_grp-A', 'JUAN'],
    ['atril_global_singer_create-group_grp-A__singers_order', '["JUAN","PEDRO"]'],
    ['atril_global_singer_create-group_grp-B', 'JUAN'],
    ['atril_global_singer_create-group_grp-B__singers_order', '["JUAN","LUCIA"]'],
  ]);
  const mockStorage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> = {
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
    removeItem(key: string) {
      store.delete(key);
    },
  };

  removeSingerFromWorkspaceLocalStorage(
    { mode: 'create-group', spreadsheetId: 'grp-A' },
    'JUAN',
    mockStorage
  );

  assert.equal(store.has('atril_global_singer_create-group_grp-A'), false);
  assert.equal(store.get('atril_global_singer_create-group_grp-A__singers_order'), '["PEDRO"]');
  assert.equal(store.get('atril_global_singer_personal'), 'JUAN');
  assert.equal(store.get('atril_global_singer_personal__singers_order'), '["JUAN","MARIA"]');
  assert.equal(store.get('atril_global_singer_create-group_grp-B'), 'JUAN');
  assert.equal(store.get('atril_global_singer_create-group_grp-B__singers_order'), '["JUAN","LUCIA"]');
});

test('formatGroupHeaderName, formatGroupDisplayName, and isLocalPendingGroupId normalize group labels and IDs cleanly', () => {
  assert.equal(formatGroupHeaderName('Grupo: Banda Norte - Atril'), 'Banda Norte');
  assert.equal(formatGroupHeaderName('Grupo: Mariachi Sol - AcordeCloud'), 'Mariachi Sol');
  assert.equal(formatGroupHeaderName('Grupo: Ensayo Sur – Google Drive'), 'Ensayo Sur');
  assert.equal(formatGroupHeaderName('Banda Sur - Google Drive'), 'Banda Sur');
  assert.equal(formatGroupDisplayName('Grupo: Ensayo Sur – Google Drive'), 'ENSAYO SUR');
  assert.equal(formatGroupDisplayName('Grupo: Banda Norte - Atril - Google Sheets'), 'BANDA NORTE');
  assert.equal(isLocalPendingGroupId('grp_1732800000_ab12'), true);
  assert.equal(isLocalPendingGroupId('demo-group-sheet-123'), true);
  assert.equal(isLocalPendingGroupId('1GwlDvznRkgtLQgs1MzH-sJZu08MBHHkvZPH0gl_ZCgE'), false);
});

test('dedupeGroupSummaries removes duplicates by ID or normalized name and prefers Drive IDs over local grp_ IDs', () => {
  const deduped = dedupeGroupSummaries([
    { id: 'grp_1732800000_ab12', name: 'Grupo: Banda Norte - Atril' },
    { id: '1AbCdEfGhIjKlMnOpQrStUvWxYz', name: 'BANDA NORTE – Google Drive' },
    { id: '1AbCdEfGhIjKlMnOpQrStUvWxYz', name: 'Grupo: Banda Norte' },
    { id: 'grp_1732800099_cd34', name: 'Grupo: Mariachi Sol' },
    { id: 'grp_1732800099_cd34', name: 'Mariachi Sol' },
  ]);

  assert.equal(deduped.length, 2);
  assert.deepEqual(deduped, [
    { id: '1AbCdEfGhIjKlMnOpQrStUvWxYz', name: 'BANDA NORTE – Google Drive' },
    { id: 'grp_1732800099_cd34', name: 'Grupo: Mariachi Sol' },
  ]);

  const matchByName = findMatchingGroupByNameOrId(deduped, 'banda norte');
  assert.equal(matchByName?.id, '1AbCdEfGhIjKlMnOpQrStUvWxYz');

  const matchById = findMatchingGroupByNameOrId(deduped, 'grp_1732800099_cd34');
  assert.equal(matchById?.id, 'grp_1732800099_cd34');
});

test('encodeGroupShareToken obfuscates group ID and name while extractShareGroupPayload keeps backward compatibility', () => {
  const sheetId = '1GwlDvznRkgtLQgs1MzH-sJZu08MBHHkvZPH0gl_ZCgE';
  const token = encodeGroupShareToken({
    spreadsheetId: sheetId,
    groupName: 'BANDA NORTE',
  });

  assert.ok(token.startsWith('at1_'));
  assert.equal(token.includes(sheetId), false);
  assert.equal(token.includes('BANDA'), false);

  const decoded = decodeGroupShareToken(token);
  assert.deepEqual(decoded, {
    spreadsheetId: sheetId,
    groupName: 'BANDA NORTE',
  });

  const githubPagesUrl = `https://usuario.github.io/atril/?g=${token}`;
  assert.equal(extractSpreadsheetId(githubPagesUrl), sheetId);
  assert.deepEqual(extractShareGroupPayload(githubPagesUrl), {
    spreadsheetId: sheetId,
    groupName: 'BANDA NORTE',
  });

  // Backward compatibility with legacy ?grupo= links
  const legacyUrl = `https://usuario.github.io/atril/?grupo=${sheetId}`;
  assert.equal(extractSpreadsheetId(legacyUrl), sheetId);
  assert.equal(extractSpreadsheetId(token), sheetId);
  assert.equal(decodeGroupShareToken('invalid-token'), null);
});

test('findOwnedGroupForSharedLink and excludeOwnedFromJoinedGroups prevent duplicating own groups', () => {
  const ownedSheetId = '1GwlDvznRkgtLQgs1MzH-sJZu08MBHHkvZPH0gl_ZCgE';
  const otherSheetId = '1AnotherBandSpreadsheetId1234567890ABCD';
  const ownedGroups = [
    { id: ownedSheetId, name: 'Grupo: BANDA NORTE' },
    { id: 'grp_1732800000_ab12', name: 'Grupo: BANDA SUR' },
  ];
  const promotedMap = {
    grp_1732800000_ab12: '1PromotedSouthBandSheet1234567890ABCDE',
  };

  const token = encodeGroupShareToken({
    spreadsheetId: ownedSheetId,
    groupName: 'BANDA NORTE',
  });
  const shareUrl = `https://usuario.github.io/atril/?g=${token}`;

  const directMatch = findOwnedGroupForSharedLink(ownedGroups, shareUrl, promotedMap);
  assert.equal(directMatch?.id, ownedSheetId);

  const promotedShareToken = encodeGroupShareToken({
    spreadsheetId: '1PromotedSouthBandSheet1234567890ABCDE',
    groupName: 'BANDA SUR',
  });
  const promotedMatch = findOwnedGroupForSharedLink(
    ownedGroups,
    `https://usuario.github.io/atril/?g=${promotedShareToken}`,
    promotedMap
  );
  assert.equal(promotedMatch?.id, 'grp_1732800000_ab12');

  const thirdPartyMatch = findOwnedGroupForSharedLink(
    ownedGroups,
    `https://usuario.github.io/atril/?grupo=${otherSheetId}`,
    promotedMap
  );
  assert.equal(thirdPartyMatch, undefined);

  const filteredJoined = excludeOwnedFromJoinedGroups(
    [
      { spreadsheetId: ownedSheetId, name: 'BANDA NORTE', inviteLink: shareUrl, lastOpenedAt: '' },
      {
        spreadsheetId: '1PromotedSouthBandSheet1234567890ABCDE',
        name: 'BANDA SUR',
        inviteLink: '',
        lastOpenedAt: '',
      },
      { spreadsheetId: otherSheetId, name: 'OTRA BANDA', inviteLink: '', lastOpenedAt: '' },
    ],
    ownedGroups,
    promotedMap
  );
  assert.equal(filteredJoined.length, 1);
  assert.equal(filteredJoined[0].spreadsheetId, otherSheetId);
});

test('upsertJoinedDeviceEntry and mergeJoinedDeviceLists deduplicate members, keep earliest join, and exclude blocked devices', () => {
  const first = upsertJoinedDeviceEntry(undefined, {
    deviceId: 'dev-1',
    name: 'Carlos',
    email: 'carlos@banda.com',
    joinedAt: '2026-11-30T10:00:00.000Z',
    lastSeenAt: '2026-11-30T10:00:00.000Z',
  });
  assert.equal(first.joinedDevices?.length, 1);
  assert.equal(first.joinedDevices?.[0].deviceId, 'DEV-1');

  const merged = mergeJoinedDeviceLists(
    [
      first.joinedDevices,
      [
        {
          deviceId: 'DEV-1',
          name: 'Carlos Lopez',
          joinedAt: '2026-11-30T10:30:00.000Z',
          lastSeenAt: '2026-11-30T11:00:00.000Z',
        },
        {
          deviceId: 'DEV-2',
          name: 'Blocked User',
          joinedAt: '2026-11-30T09:00:00.000Z',
          lastSeenAt: '2026-11-30T09:00:00.000Z',
        },
        {
          deviceId: 'DEV-3',
          name: 'Lucia',
          email: 'blocked@banda.com',
          joinedAt: '2026-11-30T09:30:00.000Z',
          lastSeenAt: '2026-11-30T09:30:00.000Z',
        },
      ],
    ],
    [{ deviceId: 'DEV-2', name: 'Blocked User', joinedAt: '2026-11-30T09:00:00.000Z', lastSeenAt: '2026-11-30T09:00:00.000Z' }],
    ['blocked@banda.com']
  );

  assert.equal(merged.length, 1);
  assert.equal(merged[0].deviceId, 'DEV-1');
  assert.equal(merged[0].name, 'Carlos Lopez');
  assert.equal(merged[0].joinedAt, '2026-11-30T10:00:00.000Z');
  assert.equal(merged[0].lastSeenAt, '2026-11-30T11:00:00.000Z');
});

test('buildCleanSameTabUrl strips group share params while keeping base path and unrelated params', () => {
  assert.equal(
    buildCleanSameTabUrl('https://usuario.github.io/atril/?autostart=1&g=at1_abc123&folder=1FolderId123456&grupo=xyz'),
    'https://usuario.github.io/atril/?autostart=1'
  );
  assert.equal(
    buildCleanSameTabUrl('https://usuario.github.io/atril/?sheetId=12345&d=abc&token=def'),
    'https://usuario.github.io/atril/'
  );
});

test('isUserOwnerOfGroup and excludeOwnerEntriesFromJoinedDevices prevent counting creator as guest member', () => {
  assert.equal(
    isUserOwnerOfGroup({
      spreadsheetId: 'sheet-owned-1',
      ownedGroups: [{ id: 'sheet-owned-1', name: 'Grupo: Banda Norte' }],
      userEmail: 'otro@gmail.com',
    }),
    true
  );

  assert.equal(
    isUserOwnerOfGroup({
      spreadsheetId: 'sheet-other-device',
      ownedGroups: [],
      groupAccess: {
        ownerUid: 'admin@banda.com',
        ownerEmail: 'admin@banda.com',
      },
      userEmail: 'ADMIN@banda.com',
      userUid: 'admin@banda.com',
    }),
    true
  );

  assert.equal(
    isUserOwnerOfGroup({
      spreadsheetId: 'sheet-other-device',
      ownedGroups: [],
      groupAccess: {
        ownerUid: 'admin@banda.com',
        ownerEmail: 'admin@banda.com',
      },
      userEmail: 'musico@banda.com',
      userUid: 'musico@banda.com',
    }),
    false
  );

  const filtered = excludeOwnerEntriesFromJoinedDevices(
    [
      {
        deviceId: 'DEV-ADMIN',
        name: 'Admin',
        email: 'admin@banda.com',
        joinedAt: '2026-12-01T00:00:00Z',
        lastSeenAt: '2026-12-01T00:00:00Z',
      },
      {
        deviceId: 'DEV-GUEST-1',
        name: 'Carlos',
        joinedAt: '2026-12-01T01:00:00Z',
        lastSeenAt: '2026-12-01T01:00:00Z',
      },
    ],
    {
      ownerEmail: 'admin@banda.com',
      ownerDeviceId: 'DEV-ADMIN',
    }
  );
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].deviceId, 'DEV-GUEST-1');
});

test('evaluateVerifyLicenseResponse distinguishes explicit revocation from inconclusive/network responses', () => {
  assert.deepEqual(
    evaluateVerifyLicenseResponse({ authorized: true, status: 'USADO' }),
    { outcome: 'authorized', status: 'USADO', reason: undefined }
  );

  assert.deepEqual(
    evaluateVerifyLicenseResponse({
      authorized: false,
      status: 'REVOKED',
      reason: 'El código fue eliminado de la hoja de licencias.',
    }),
    {
      outcome: 'revoked',
      status: 'REVOKED',
      reason: 'El código fue eliminado de la hoja de licencias.',
    }
  );

  const fallbackRevoked = evaluateVerifyLicenseResponse({ authorized: false });
  assert.equal(fallbackRevoked.outcome, 'revoked');
  assert.equal(fallbackRevoked.status, 'REVOKED');
  assert.ok((fallbackRevoked.reason || '').length > 10);

  // Ambiguous or malformed responses must never trigger revocation
  assert.deepEqual(evaluateVerifyLicenseResponse(null), { outcome: 'inconclusive' });
  assert.deepEqual(evaluateVerifyLicenseResponse('<html>Error</html>'), {
    outcome: 'inconclusive',
  });
  assert.deepEqual(evaluateVerifyLicenseResponse({ ok: true }), {
    outcome: 'inconclusive',
  });
});

test('OAuth scope uses drive.file exclusively without spreadsheets, and .json group filenames normalize cleanly', () => {
  assert.deepEqual([...WORKSPACE_SCOPES], ['https://www.googleapis.com/auth/drive.file']);
  assert.equal(
    WORKSPACE_SCOPES.some((s) => s.includes('spreadsheets')),
    false
  );

  assert.equal(formatGroupHeaderName('Grupo: Banda Norte.json'), 'Banda Norte');
  assert.equal(formatGroupDisplayName('Grupo: Banda Norte.json'), 'BANDA NORTE');
  assert.equal(formatGroupDisplayName('Grupo: Orquesta Live - Atril.json'), 'ORQUESTA LIVE');

  const driveId = '1AbCdEfGhIjKlMnOpQrStUvWxYz012345';
  assert.equal(
    extractSpreadsheetId(`https://drive.google.com/file/d/${driveId}/view?usp=sharing`),
    driveId
  );
});

test('checkGroupMemberAccess blocks vetoed deviceId immediately and restores access once unblocked', () => {
  const blockedConfig = {
    restrictedToMembers: false,
    blockedDevices: [
      {
        deviceId: 'dev-musician-vetoed',
        name: 'Luis Saxo',
        joinedAt: '2026-12-08T01:00:00Z',
        lastSeenAt: '2026-12-08T01:05:00Z',
      },
    ],
  };

  const vetoedCheck = checkGroupMemberAccess(blockedConfig, null, 'DEV-MUSICIAN-VETOED');
  assert.equal(vetoedCheck.allowed, false);
  assert.match(vetoedCheck.reason || '', /vetado por el director/i);

  const otherGuestCheck = checkGroupMemberAccess(blockedConfig, null, 'DEV-MUSICIAN-OK');
  assert.equal(otherGuestCheck.allowed, true);

  const unblockedCheck = checkGroupMemberAccess(
    {
      restrictedToMembers: false,
      blockedDevices: [],
    },
    null,
    'DEV-MUSICIAN-VETOED'
  );
  assert.equal(unblockedCheck.allowed, true);
});

test('getFriendlyDeviceLabel returns friendly member/device names and never exposes raw DEV- codes', () => {
  assert.equal(getFriendlyDeviceLabel('Carlos Santana', 'Mozilla/5.0 (Linux; Android 14)'), 'Carlos Santana');
  assert.equal(getFriendlyDeviceLabel('DEV-123456', 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)'), 'Equipo iPhone');
  assert.equal(getFriendlyDeviceLabel('', 'Mozilla/5.0 (Linux; Android 14; Pixel 8)'), 'Equipo Android');
  assert.equal(getFriendlyDeviceLabel('', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'), 'Equipo Windows');
  assert.equal(getFriendlyDeviceLabel('', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)'), 'Equipo Mac');
  assert.equal(getFriendlyDeviceLabel('', ''), 'Integrante');
});

test('checkGroupJoinRequestStatus distinguishes pending, approved, and blocked devices without relying on license sheets', () => {
  const accessConfig = {
    restrictedToMembers: false,
    approvedDevices: [
      {
        deviceId: 'DEV-APPROVED-1',
        name: 'Carlos Mendoza',
        email: 'carlos@banda.com',
        status: 'approved' as const,
        joinedAt: '2026-12-10T10:00:00Z',
        lastSeenAt: '2026-12-10T10:05:00Z',
      },
    ],
    blockedDevices: [
      {
        deviceId: 'DEV-BLOCKED-9',
        name: 'Pedro Sax',
        email: 'pedro@banda.com',
        joinedAt: '2026-12-10T09:00:00Z',
        lastSeenAt: '2026-12-10T09:05:00Z',
      },
    ],
    blockedEmails: ['pedro@banda.com'],
  };

  assert.equal(
    checkGroupJoinRequestStatus(accessConfig, 'nuevo@banda.com', 'DEV-NEW-1').status,
    'pending'
  );
  assert.equal(
    checkGroupJoinRequestStatus(accessConfig, 'carlos@banda.com', 'DEV-APPROVED-1').status,
    'approved'
  );
  assert.equal(
    checkGroupJoinRequestStatus(accessConfig, 'carlos@banda.com', 'DEV-OTHER-PHONE').status,
    'approved'
  );
  const blocked = checkGroupJoinRequestStatus(accessConfig, 'pedro@banda.com', 'DEV-BLOCKED-9');
  assert.equal(blocked.status, 'blocked');
});

test('partitionGroupAccessEntries separates pending requests, approved members, and excludes owner & blocked entries', () => {
  const { pending, approved } = partitionGroupAccessEntries({
    joinedDevices: [
      {
        deviceId: 'DEV-OWNER',
        name: 'Director',
        email: 'director@banda.com',
        joinedAt: '2026-12-10T08:00:00Z',
        lastSeenAt: '2026-12-10T08:05:00Z',
      },
      {
        deviceId: 'DEV-PEND-1',
        name: 'Lucia Trumpet',
        email: 'lucia@banda.com',
        status: 'pending',
        joinedAt: '2026-12-10T09:00:00Z',
        lastSeenAt: '2026-12-10T09:10:00Z',
      },
      {
        deviceId: 'DEV-APP-1',
        name: 'Carlos Trombon',
        email: 'carlos@banda.com',
        status: 'pending',
        joinedAt: '2026-12-10T09:00:00Z',
        lastSeenAt: '2026-12-10T09:20:00Z',
      },
      {
        deviceId: 'DEV-BLK-1',
        name: 'Vetado',
        email: 'vetado@banda.com',
        joinedAt: '2026-12-10T09:00:00Z',
        lastSeenAt: '2026-12-10T09:30:00Z',
      },
    ],
    approvedDevices: [
      {
        deviceId: 'DEV-APP-1',
        name: 'Carlos Trombon',
        email: 'carlos@banda.com',
        status: 'approved',
        joinedAt: '2026-12-10T09:00:00Z',
        lastSeenAt: '2026-12-10T09:25:00Z',
      },
    ],
    blockedDevices: [
      {
        deviceId: 'DEV-BLK-1',
        name: 'Vetado',
        email: 'vetado@banda.com',
        joinedAt: '2026-12-10T09:00:00Z',
        lastSeenAt: '2026-12-10T09:30:00Z',
      },
    ],
    blockedEmails: ['vetado@banda.com'],
    ownerEmail: 'director@banda.com',
    ownerDeviceId: 'DEV-OWNER',
  });

  assert.deepEqual(
    pending.map((d) => ({ id: d.deviceId, status: d.status })),
    [{ id: 'DEV-PEND-1', status: 'pending' }]
  );
  assert.deepEqual(
    approved.map((d) => ({ id: d.deviceId, status: d.status })),
    [{ id: 'DEV-APP-1', status: 'approved' }]
  );
});

test('partitionGroupAccessEntries hides rejectedDevices from pending without blocking them', () => {
  const { pending, approved } = partitionGroupAccessEntries({
    joinedDevices: [
      {
        deviceId: 'DEV-REJ1',
        name: 'Mario',
        joinedAt: '2026-12-20T10:00:00Z',
        lastSeenAt: '2026-12-20T10:00:00Z',
      },
      {
        deviceId: 'DEV-PEND2',
        name: 'Elena',
        joinedAt: '2026-12-20T10:05:00Z',
        lastSeenAt: '2026-12-20T10:05:00Z',
      },
    ],
    rejectedDevices: [
      {
        deviceId: 'DEV-REJ1',
        name: 'Mario',
        joinedAt: '2026-12-20T10:00:00Z',
        lastSeenAt: '2026-12-20T10:10:00Z',
      },
    ],
  });
  assert.deepEqual(
    pending.map((d) => d.deviceId),
    ['DEV-PEND2']
  );
  assert.deepEqual(approved, []);
});



