import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractGoogleSheetId,
  normalizeAttendanceEntryId,
  normalizeAttendanceEntryIds,
  parseAttendanceFormInput,
  parseAttendanceSheetRows,
} from './attendanceMailbox';

test('normalizeAttendanceEntryId and normalizeAttendanceEntryIds normalize entry prefixes cleanly', () => {
  assert.equal(normalizeAttendanceEntryId('111222333'), 'entry.111222333');
  assert.equal(normalizeAttendanceEntryId(' entry.987654 '), 'entry.987654');
  assert.equal(normalizeAttendanceEntryId('not-an-entry'), undefined);

  assert.deepEqual(
    normalizeAttendanceEntryIds({
      deviceId: '111111',
      name: 'entry.222222',
      groupId: '333333',
    }),
    {
      deviceId: 'entry.111111',
      name: 'entry.222222',
      groupId: 'entry.333333',
    }
  );
  assert.equal(normalizeAttendanceEntryIds({}), undefined);
});

test('extractGoogleSheetId parses full Google Sheets URLs and raw IDs', () => {
  const id = '1AbCdEfGhIjKlMnOpQrStUvWxYz_1234567890';
  assert.equal(
    extractGoogleSheetId(`https://docs.google.com/spreadsheets/d/${id}/edit?usp=sharing`),
    id
  );
  assert.equal(extractGoogleSheetId(id), id);
  assert.equal(extractGoogleSheetId('short'), undefined);
});

test('parseAttendanceFormInput converts /viewform prefill links to /formResponse and auto-maps entry IDs, rejecting forms.gle', () => {
  const shortRes = parseAttendanceFormInput('https://forms.gle/abc123');
  assert.ok(shortRes.error);
  assert.equal(shortRes.formUrl, '');

  const prefillUrl =
    'https://docs.google.com/forms/d/e/1FAIpQLSdTestForm123/viewform?usp=pp_url&entry.111111=DEV-EJEMPLO&entry.222222=Nombre&entry.333333=GrupoID';
  const parsed = parseAttendanceFormInput(prefillUrl);
  assert.equal(parsed.error, undefined);
  assert.equal(parsed.detectedFromPrefill, true);
  assert.equal(
    parsed.formUrl,
    'https://docs.google.com/forms/d/e/1FAIpQLSdTestForm123/formResponse'
  );
  assert.deepEqual(parsed.entryIds, {
    deviceId: 'entry.111111',
    name: 'entry.222222',
    groupId: 'entry.333333',
  });

  // Manual entry IDs override detected prefill entries if supplied
  const manualOverride = parseAttendanceFormInput(
    'https://docs.google.com/forms/d/e/1FAIpQLSdPlainForm/edit',
    { deviceId: '444444', name: 'entry.555555' }
  );
  assert.equal(manualOverride.error, undefined);
  assert.equal(
    manualOverride.formUrl,
    'https://docs.google.com/forms/d/e/1FAIpQLSdPlainForm/formResponse'
  );
  assert.deepEqual(manualOverride.entryIds, {
    deviceId: 'entry.444444',
    name: 'entry.555555',
    groupId: undefined,
  });
});

test('parseAttendanceSheetRows extracts deduplicated members, filters by targetGroupId, works without headers, and hides raw DEV codes from names', () => {
  const valuesWithHeaders = [
    ['Marca temporal', 'Dispositivo', 'Nombre', 'Grupo'],
    ['08/12/2026 09:00:00', 'dev-a111', 'Carlos Perez', 'grp-banda-1'],
    ['08/12/2026 09:05:00', 'DEV-B222', 'Maria Lopez', 'otro-grupo'],
    ['08/12/2026 09:10:00', 'DEV-A111', 'Carlos P.', 'grp-banda-1'],
    ['08/12/2026 09:15:00', 'DEV-C333', 'DEV-C333', 'grp-banda-1'],
  ];

  const rows = parseAttendanceSheetRows(valuesWithHeaders, 'grp-banda-1');
  assert.equal(rows.length, 2);
  assert.equal(rows[0].deviceId, 'DEV-C333');
  assert.equal(rows[0].name, 'Integrante');
  assert.equal(rows[1].deviceId, 'DEV-A111');
  assert.equal(rows[1].name, 'Carlos P.');

  // Heuristic row parsing without header row
  const headerlessRows = parseAttendanceSheetRows(
    [['2026-12-08T10:00:00Z', 'DEV-HEUR-9', 'Equipo Galaxy', 'grp-banda-1']],
    'grp-banda-1'
  );
  assert.equal(headerlessRows.length, 1);
  assert.equal(headerlessRows[0].deviceId, 'DEV-HEUR-9');
  assert.equal(headerlessRows[0].name, 'Equipo Galaxy');
});
