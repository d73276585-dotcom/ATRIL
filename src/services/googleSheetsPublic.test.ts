import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPublicSheetCsvUrl,
  extractSpreadsheetTitleFromHtml,
  isInvalidSheetCsvResponse,
} from './googleSheetsPublic';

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
