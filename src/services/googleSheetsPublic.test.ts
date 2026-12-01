import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildGroupInviteUrl,
  buildPublicSheetCsvUrl,
  extractSpreadsheetTitleFromHtml,
  fetchPublicSheetTabCsv,
  isInvalidSheetCsvResponse,
  listGroupJoinsViaAppsScript,
  registerGroupJoinViaAppsScript,
  resetGasJoinsCacheForTests,
  syncGroupDeviceStatusViaAppsScript,
} from './googleSheetsPublic';
import { extractShareGroupPayload } from '../utils/activation';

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

test('GAS join registration and polling handle active members, blocked devices, concurrency, and non-blocking fallbacks', async () => {
  const originalFetch = globalThis.fetch;
  let listCalls = 0;

  resetGasJoinsCacheForTests();

  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
    if (body.action === 'registerGroupJoin') {
      if (body.deviceId === 'DEV-BLACKLISTED') {
        return new Response(
          JSON.stringify({
            ok: true,
            allowed: false,
            blocked: true,
            status: 'BLOCKED',
            reason: 'Bloqueado por admin.',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (body.spreadsheetId === 'sheet-old-gas') {
        return new Response(
          JSON.stringify({
            authorized: false,
            status: 'ERROR',
            reason: 'Acción no reconocida',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          ok: true,
          allowed: true,
          entry: {
            deviceId: body.deviceId,
            name: body.name,
            joinedAt: '2026-12-01T00:00:00Z',
            lastSeenAt: '2026-12-01T00:05:00Z',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (body.action === 'listGroupJoins') {
      listCalls += 1;
      return new Response(
        JSON.stringify({
          ok: true,
          joinedDevices: [
            {
              deviceId: 'DEV-MEM-1',
              name: 'Mateo',
              joinedAt: '2026-12-01T00:00:00Z',
              lastSeenAt: '2026-12-01T00:05:00Z',
            },
          ],
          blockedDevices: [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (body.action === 'setGroupDeviceStatus') {
      return new Response(JSON.stringify({ ok: true, status: body.status }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response('', { status: 404 });
  }) as typeof fetch;

  try {
    const okJoin = await registerGroupJoinViaAppsScript({
      spreadsheetId: 'sheet-ro-1',
      deviceId: 'dev-mem-1',
      name: 'Mateo',
    });
    assert.equal(okJoin.ok, true);
    assert.equal(okJoin.allowed, true);
    assert.equal(okJoin.entry?.deviceId, 'DEV-MEM-1');

    const blockedJoin = await registerGroupJoinViaAppsScript({
      spreadsheetId: 'sheet-ro-1',
      deviceId: 'DEV-BLACKLISTED',
      name: 'Ex',
    });
    assert.equal(blockedJoin.allowed, false);
    assert.equal(blockedJoin.blocked, true);

    // Graceful non-blocking fallback if GAS endpoint is older or rejects unknown action
    const fallbackJoin = await registerGroupJoinViaAppsScript({
      spreadsheetId: 'sheet-old-gas',
      deviceId: 'DEV-MEM-2',
      name: 'Lucas',
    });
    assert.equal(fallbackJoin.allowed, true);
    assert.equal(fallbackJoin.transientFailure, true);

    // Deduplicate parallel polls and honor minIntervalMs
    const [r1, r2] = await Promise.all([
      listGroupJoinsViaAppsScript('sheet-ro-1', { forceRefresh: true }),
      listGroupJoinsViaAppsScript('sheet-ro-1', { forceRefresh: true }),
    ]);
    assert.equal(listCalls, 1);
    assert.equal(r1?.joinedDevices.length, 1);
    assert.equal(r2?.joinedDevices[0].name, 'Mateo');

    const cachedPoll = await listGroupJoinsViaAppsScript('sheet-ro-1', {
      forceRefresh: true,
      minIntervalMs: 30_000,
    });
    assert.equal(listCalls, 1);
    assert.equal(cachedPoll?.joinedDevices.length, 1);

    const statusUpdated = await syncGroupDeviceStatusViaAppsScript({
      spreadsheetId: 'sheet-ro-1',
      deviceId: 'DEV-MEM-1',
      status: 'BLOCKED',
    });
    assert.equal(statusUpdated, true);
  } finally {
    globalThis.fetch = originalFetch;
    resetGasJoinsCacheForTests();
  }
});



