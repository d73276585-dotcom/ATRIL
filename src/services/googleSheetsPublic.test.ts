import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildGroupInviteUrl,
  buildPublicSheetCsvUrl,
  extractSpreadsheetTitleFromHtml,
  fetchPublicSheetTabCsv,
  isInvalidSheetCsvResponse,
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



