import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildGroupInviteUrl,
  buildPublicSheetCsvUrl,
  extractSpreadsheetTitleFromHtml,
  fetchPublicSheetTabCsv,
  fetchRemoteSupportConfig,
  isDeletedDriveHtml,
  isInvalidSheetCsvResponse,
  listGroupJoinsViaAppsScript,
  probePublicSheetDeleted,
  registerGroupJoinViaAppsScript,
  resetLicenseVerifyStateForTests,
  resetSupportConfigFetchStateForTests,
  setGroupDeviceStatusViaAppsScript,
  verifyLicenseViaAppsScript,
} from './googleSheetsPublic';
import { extractShareGroupPayload } from '../utils/activation';
import { getCachedSupportPhone } from '../utils/supportConfig';

test('buildPublicSheetCsvUrl formats gviz CSV URLs with and without tab names', () => {
  assert.equal(
    buildPublicSheetCsvUrl('1GwlDvznRkgtLQgs1MzH-sJZu08MBHHkvZPH0gl_ZCgE'),
    'https://docs.google.com/spreadsheets/d/1GwlDvznRkgtLQgs1MzH-sJZu08MBHHkvZPH0gl_ZCgE/gviz/tq?tqx=out:csv'
  );
  assert.equal(
    buildPublicSheetCsvUrl('sheet123', 'TONOS CANTANTES'),
    'https://docs.google.com/spreadsheets/d/sheet123/gviz/tq?tqx=out:csv&sheet=TONOS%20CANTANTES'
  );
});

test('isInvalidSheetCsvResponse rejects HTML login walls and empty responses', () => {
  assert.equal(isInvalidSheetCsvResponse('text/html; charset=utf-8', '<html>Sign in</html>'), true);
  assert.equal(isInvalidSheetCsvResponse('text/plain', '<!DOCTYPE html><html></html>'), true);
  assert.equal(isInvalidSheetCsvResponse('text/csv', '   '), true);
  assert.equal(isInvalidSheetCsvResponse('text/csv', '"ID","TITULO"\n"1","CLAVELES"'), false);
});

test('extractSpreadsheetTitleFromHtml cleans Google Sheets suffix and ignores sign-in titles', () => {
  assert.equal(
    extractSpreadsheetTitleFromHtml('<title>Grupo: Banda Norte - Atril - Google Sheets</title>'),
    'Grupo: Banda Norte - Atril'
  );
  assert.equal(
    extractSpreadsheetTitleFromHtml('<title>Mi Lista - Hojas de cálculo de Google</title>'),
    'Mi Lista'
  );
  assert.equal(
    extractSpreadsheetTitleFromHtml('<title>Grupo: Ensayo Sur – Google Drive</title>'),
    'Grupo: Ensayo Sur'
  );
  assert.equal(extractSpreadsheetTitleFromHtml('<title>Google Sheets - Sign in</title>'), null);
});

test('buildGroupInviteUrl generates obfuscated ?g= link without plaintext ID or group name', () => {
  const sheetId = '1GwlDvznRkgtLQgs1MzH-sJZu08MBHHkvZPH0gl_ZCgE';
  const inviteUrl = buildGroupInviteUrl(sheetId, 'Grupo: Banda Norte - Atril');

  assert.ok(inviteUrl.startsWith('./?g=at1_'));
  assert.equal(inviteUrl.includes('grupo='), false);
  assert.equal(inviteUrl.includes(sheetId), false);
  assert.equal(inviteUrl.toUpperCase().includes('BANDA'), false);

  assert.deepEqual(extractShareGroupPayload(inviteUrl), {
    spreadsheetId: sheetId,
    groupName: 'BANDA NORTE',
  });
});

test('fetchPublicSheetTabCsv appends _ts cache-buster only when cacheBust is true', async () => {
  const originalFetch = globalThis.fetch;
  const requestedUrls: string[] = [];

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    requestedUrls.push(String(input));
    return new Response('"ID","TITULO"\n"1","ACTUALIZADA"', {
      status: 200,
      headers: { 'Content-Type': 'text/csv' },
    });
  }) as typeof fetch;

  try {
    const csvNormal = await fetchPublicSheetTabCsv('sheet-xyz', 'CANCIONERO', false);
    const csvBust = await fetchPublicSheetTabCsv('sheet-xyz', 'CANCIONERO', true);
    assert.ok(csvNormal?.includes('ACTUALIZADA'));
    assert.ok(csvBust?.includes('ACTUALIZADA'));
    assert.equal(requestedUrls.length, 2);
    assert.equal(requestedUrls[0].includes('_ts='), false);
    assert.match(requestedUrls[1], /&_ts=\d+$/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('fetchRemoteSupportConfig fetches ?action=getConfig, caches supportPhone, and safely ignores empty or network errors', async () => {
  const originalFetch = globalThis.fetch;
  const originalStorage = (globalThis as { localStorage?: Storage }).localStorage;
  const store = new Map<string, string>();
  (globalThis as { localStorage?: Storage }).localStorage = {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (k: string) => store.get(k) ?? null,
    key: (i: number) => Array.from(store.keys())[i] ?? null,
    removeItem: (k: string) => {
      store.delete(k);
    },
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
  };

  const requestedUrls: string[] = [];
  let mode: 'valid' | 'empty' | 'error' = 'valid';

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    requestedUrls.push(String(input));
    if (mode === 'error') {
      throw new Error('Network error');
    }
    if (mode === 'empty') {
      return new Response('', { status: 200 });
    }
    return new Response(JSON.stringify({ ok: true, supportPhone: '+591 75544332' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  try {
    const res = await fetchRemoteSupportConfig();
    assert.equal(requestedUrls.length, 1);
    assert.ok(requestedUrls[0].includes('action=getConfig'));
    assert.deepEqual(res, {
      digits: '59175544332',
      display: '+591 75544332',
      isCached: true,
    });
    assert.equal(getCachedSupportPhone().digits, '59175544332');

    // Empty body & network error return null safely without throwing or clearing cached phone
    mode = 'empty';
    assert.equal(await fetchRemoteSupportConfig(), null);
    assert.equal(getCachedSupportPhone().digits, '59175544332');

    mode = 'error';
    assert.equal(await fetchRemoteSupportConfig(), null);
    assert.equal(getCachedSupportPhone().digits, '59175544332');

    // Anti-spam cooldown skips redundant network requests within minIntervalMs
    resetSupportConfigFetchStateForTests();
    requestedUrls.length = 0;
    mode = 'valid';
    const firstCall = await fetchRemoteSupportConfig({ minIntervalMs: 5_000 });
    const throttledCall = await fetchRemoteSupportConfig({ minIntervalMs: 5_000 });
    assert.equal(requestedUrls.length, 1);
    assert.equal(firstCall?.digits, '59175544332');
    assert.equal(throttledCall?.digits, '59175544332');
  } finally {
    resetSupportConfigFetchStateForTests();
    globalThis.fetch = originalFetch;
    if (originalStorage === undefined) {
      delete (globalThis as { localStorage?: Storage }).localStorage;
    } else {
      (globalThis as { localStorage?: Storage }).localStorage = originalStorage;
    }
  }
});

test('isDeletedDriveHtml and probePublicSheetDeleted detect Drive trash and missing-file responses', async () => {
  assert.equal(isDeletedDriveHtml('<p>Este archivo está en la papelera del propietario.</p>'), true);
  assert.equal(isDeletedDriveHtml('<p>Sorry, this file is in owner\'s trash.</p>'), true);
  assert.equal(isDeletedDriveHtml('<title>Grupo: Banda - Google Sheets</title>'), false);

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response('<html><body>El archivo que solicitaste está en la papelera.</body></html>', {
      status: 200,
      headers: { 'Content-Type': 'text/html' },
    })) as typeof fetch;

  try {
    assert.equal(await probePublicSheetDeleted('sheet-in-trash'), true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('verifyLicenseViaAppsScript queries ?action=verifyLicense&codigo=..., detects REVOKED, and stays inconclusive on network/HTTP failures', async () => {
  const originalFetch = globalThis.fetch;
  const requestedUrls: string[] = [];
  let mode: 'authorized' | 'revoked' | 'http500' | 'networkError' | 'invalidJson' =
    'authorized';

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    requestedUrls.push(String(input));
    if (mode === 'networkError') {
      throw new Error('Failed to fetch');
    }
    if (mode === 'http500') {
      return new Response('Server Error', { status: 500 });
    }
    if (mode === 'invalidJson') {
      return new Response('<html>Sign in</html>', { status: 200 });
    }
    if (mode === 'revoked') {
      return new Response(
        JSON.stringify({
          authorized: false,
          status: 'REVOKED',
          reason: 'Código eliminado por el administrador.',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response(JSON.stringify({ authorized: true, status: 'USADO' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  try {
    resetLicenseVerifyStateForTests();
    const okRes = await verifyLicenseViaAppsScript({ code: '  atr-abcd-efgh ' });
    assert.equal(requestedUrls.length, 1);
    const parsedUrl = new URL(requestedUrls[0]);
    assert.equal(parsedUrl.searchParams.get('action'), 'verifyLicense');
    assert.equal(parsedUrl.searchParams.get('codigo'), 'ATR-ABCD-EFGH');
    assert.equal(okRes.outcome, 'authorized');

    mode = 'networkError';
    assert.deepEqual(
      await verifyLicenseViaAppsScript({ code: 'ATR-ABCD-EFGH' }),
      { outcome: 'inconclusive' }
    );

    mode = 'http500';
    assert.deepEqual(
      await verifyLicenseViaAppsScript({ code: 'ATR-ABCD-EFGH' }),
      { outcome: 'inconclusive' }
    );

    mode = 'invalidJson';
    assert.deepEqual(
      await verifyLicenseViaAppsScript({ code: 'ATR-ABCD-EFGH' }),
      { outcome: 'inconclusive' }
    );

    mode = 'revoked';
    const revokedRes = await verifyLicenseViaAppsScript({ code: 'ATR-ABCD-EFGH' });
    assert.deepEqual(revokedRes, {
      outcome: 'revoked',
      status: 'REVOKED',
      reason: 'Código eliminado por el administrador.',
    });
  } finally {
    resetLicenseVerifyStateForTests();
    globalThis.fetch = originalFetch;
  }
});

test('registerGroupJoinViaAppsScript, listGroupJoinsViaAppsScript, and setGroupDeviceStatusViaAppsScript handle active, blocked, and legacy responses cleanly', async () => {
  const originalFetch = globalThis.fetch;
  const calledUrls: string[] = [];

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calledUrls.push(url);

    if (url.includes('action=registerGroupJoin') && url.includes('DEV-BLOCKED')) {
      return new Response(
        JSON.stringify({
          ok: true,
          allowed: false,
          blocked: true,
          status: 'BLOCKED',
          reason: 'Este dispositivo está bloqueado.',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (url.includes('action=registerGroupJoin')) {
      return new Response(
        JSON.stringify({
          ok: true,
          allowed: true,
          status: 'ACTIVE',
          entry: {
            deviceId: 'DEV-OK-1',
            name: 'Carlos',
            joinedAt: '2026-12-06T10:00:00Z',
            lastSeenAt: '2026-12-06T10:01:00Z',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (url.includes('action=listGroupJoins')) {
      return new Response(
        JSON.stringify({
          ok: true,
          joinedDevices: [
            {
              deviceId: 'dev-ok-1',
              name: 'Carlos',
              joinedAt: '2026-12-06T10:00:00Z',
              lastSeenAt: '2026-12-06T10:01:00Z',
            },
          ],
          blockedDevices: [
            {
              deviceId: 'dev-blocked',
              name: 'Ex',
              joinedAt: '2026-12-05T10:00:00Z',
              lastSeenAt: '2026-12-05T10:00:00Z',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (url.includes('action=setGroupDeviceStatus')) {
      return new Response(JSON.stringify({ ok: true, status: 'BLOCKED' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    return new Response('', { status: 404 });
  }) as typeof fetch;

  try {
    const okJoin = await registerGroupJoinViaAppsScript({
      spreadsheetId: 'group-f-id',
      deviceId: 'dev-ok-1',
      name: 'Carlos',
    });
    assert.equal(okJoin.allowed, true);
    assert.equal(okJoin.entry?.deviceId, 'DEV-OK-1');

    const blockedJoin = await registerGroupJoinViaAppsScript({
      spreadsheetId: 'group-f-id',
      deviceId: 'dev-blocked',
      name: 'Ex',
    });
    assert.equal(blockedJoin.allowed, false);
    assert.equal(blockedJoin.reason, 'Este dispositivo está bloqueado.');

    const list = await listGroupJoinsViaAppsScript('group-f-id');
    assert.ok(list);
    assert.equal(list.joinedDevices[0].deviceId, 'DEV-OK-1');
    assert.equal(list.blockedDevices[0].deviceId, 'DEV-BLOCKED');

    await setGroupDeviceStatusViaAppsScript({
      spreadsheetId: 'group-f-id',
      deviceId: 'dev-ok-1',
      status: 'BLOCKED',
      name: 'Carlos',
    });
    assert.ok(
      calledUrls.some(
        (u) =>
          u.includes('action=setGroupDeviceStatus') &&
          u.includes('deviceId=DEV-OK-1') &&
          u.includes('status=BLOCKED')
      )
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});



