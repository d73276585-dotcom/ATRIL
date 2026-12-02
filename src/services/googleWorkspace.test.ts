import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compute429BackoffMs,
  getSheetsRateLimitState,
  GoogleWorkspaceError,
  GroupDeletedError,
  invalidateSpreadsheetCache,
  isGroupDeletedError,
  loadGroupAccessFromSheet,
  loadPublicGroupSpreadsheet,
  loadSpreadsheetSnapshot,
  resetSheetsRateLimitState,
  saveGroupAccessConfigToSheet,
  trashDriveSpreadsheet,
} from './googleWorkspace';

test('compute429BackoffMs increases progressively and honors Retry-After headers', () => {
  assert.equal(compute429BackoffMs(1), 4_000);
  assert.equal(compute429BackoffMs(2), 8_000);
  assert.equal(compute429BackoffMs(3), 16_000);
  assert.equal(compute429BackoffMs(4), 32_000);
  assert.equal(compute429BackoffMs(5), 60_000);
  assert.equal(compute429BackoffMs(1, '12'), 12_000);
});

test('loadSpreadsheetSnapshot uses batchGet, caches by spreadsheetId, and pauses without retrying immediately on 429', async () => {
  const originalFetch = globalThis.fetch;
  let fetchCount = 0;
  let inFlightNow = 0;
  let maxConcurrentFetches = 0;

  resetSheetsRateLimitState();
  invalidateSpreadsheetCache();

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    fetchCount += 1;
    inFlightNow += 1;
    maxConcurrentFetches = Math.max(maxConcurrentFetches, inFlightNow);

    const url = String(input);
    try {
      if (url.includes('sheet-rate-limited')) {
        return new Response('Rate limit exceeded', {
          status: 429,
          headers: { 'Retry-After': '10' },
        });
      }
      if (url.includes('/values:batchGet')) {
        return new Response(
          JSON.stringify({
            valueRanges: [
              {
                values: [
                  ['ID', 'ORDEN', 'TITULO', 'TONO_ORIGINAL', 'MODALIDAD', 'GENERO', 'RITMO', 'ESTRUCTURA'],
                  ['1', '1', 'CANCION UNO', 'C', 'MAYOR', 'BALADA', 'BALADA', '[C]Hola'],
                ],
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          properties: { title: 'Grupo: Banda Norte' },
          sheets: [{ properties: { title: 'CANCIONERO' } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    } finally {
      inFlightNow -= 1;
    }
  }) as typeof fetch;

  try {
    // 1) First load uses 2 sequential calls (metadata + batchGet), never parallel burst
    const first = await loadSpreadsheetSnapshot('tok-1', 'sheet-cache-test');
    assert.equal(first.title, 'Grupo: Banda Norte');
    assert.equal(first.snapshot.songs.length, 1);
    assert.equal(fetchCount, 2);
    assert.equal(maxConcurrentFetches, 1);

    // 2) Second load within TTL reuses per-spreadsheetId cache (0 additional fetch calls)
    const second = await loadSpreadsheetSnapshot('tok-1', 'sheet-cache-test');
    assert.equal(second.snapshot.songs[0].titulo, 'CANCION UNO');
    assert.equal(fetchCount, 2);

    // 3) Parallel requests for different sheets execute sequentially through the queue
    await Promise.all([
      loadSpreadsheetSnapshot('tok-1', 'sheet-seq-a'),
      loadSpreadsheetSnapshot('tok-1', 'sheet-seq-b'),
    ]);
    assert.equal(maxConcurrentFetches, 1);
    assert.equal(fetchCount, 6);

    // 4) 429 pauses immediately instead of looping retries, and blocks subsequent calls locally during cooldown
    await assert.rejects(
      () => loadSpreadsheetSnapshot('tok-1', 'sheet-rate-limited'),
      (err: unknown) => err instanceof GoogleWorkspaceError && err.status === 429
    );
    const after429FetchCount = fetchCount;
    assert.equal(getSheetsRateLimitState().isCoolingDown, true);
    assert.ok(getSheetsRateLimitState().remainingMs > 1_000);

    await assert.rejects(
      () => loadSpreadsheetSnapshot('tok-1', 'sheet-another-id'),
      (err: unknown) => err instanceof GoogleWorkspaceError && err.status === 429
    );
    // Zero network requests fired during active 429 cooldown
    assert.equal(fetchCount, after429FetchCount);
  } finally {
    globalThis.fetch = originalFetch;
    resetSheetsRateLimitState();
    invalidateSpreadsheetCache();
  }
});

test('loadPublicGroupSpreadsheet deduplicates concurrent polls, respects minIntervalMs/skipTitleProbe, and backs off on 429', async () => {
  const originalFetch = globalThis.fetch;
  let fetchCount = 0;
  let htmlTitleFetchCount = 0;
  let currentSongTitle = 'CANCION INICIAL';

  resetSheetsRateLimitState();
  invalidateSpreadsheetCache();

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    fetchCount += 1;
    const url = String(input);

    if (url.includes('pub-429')) {
      return new Response('Too Many Requests', { status: 429 });
    }
    if (url.includes('/htmlview')) {
      htmlTitleFetchCount += 1;
      return new Response('<html><head><title>Grupo: Orquesta Live - Google Drive</title></head></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      });
    }
    if (url.includes('sheet=CANCIONERO')) {
      return new Response(
        `ID,ORDEN,TITULO,TONO_ORIGINAL,MODALIDAD,GENERO,RITMO,ESTRUCTURA\n1,1,${currentSongTitle},C,MAYOR,CUMBIA,CUMBIA,[C]Letra`,
        { status: 200, headers: { 'Content-Type': 'text/csv' } }
      );
    }
    return new Response('', { status: 404 });
  }) as typeof fetch;

  try {
    // Concurrent initial calls share a single set of 4 CSV + 1 htmlview fetch (5 total)
    const [a, b] = await Promise.all([
      loadPublicGroupSpreadsheet('pub-1', null),
      loadPublicGroupSpreadsheet('pub-1', null),
    ]);
    assert.equal(a.title, 'Grupo: Orquesta Live');
    assert.equal(b.snapshot.songs[0].titulo, 'CANCION INICIAL');
    assert.equal(fetchCount, 5);
    assert.equal(htmlTitleFetchCount, 1);

    // Non-forced call hits cache (0 fetches)
    const cached = await loadPublicGroupSpreadsheet('pub-1', null);
    assert.equal(cached.snapshot.songs[0].titulo, 'CANCION INICIAL');
    assert.equal(fetchCount, 5);

    // Forced call gated by minIntervalMs reuses cache
    await loadPublicGroupSpreadsheet('pub-1', null, {
      forceRefresh: true,
      skipTitleProbe: true,
      minIntervalMs: 60_000,
    });
    assert.equal(fetchCount, 5);

    // Forced background poll with skipTitleProbe fetches new CSV without hitting /htmlview
    currentSongTitle = 'CANCION EDITADA ADMIN';
    const updated = await loadPublicGroupSpreadsheet('pub-1', null, {
      forceRefresh: true,
      skipTitleProbe: true,
    });
    assert.equal(updated.title, 'Grupo: Orquesta Live');
    assert.equal(updated.snapshot.songs[0].titulo, 'CANCION EDITADA ADMIN');
    assert.equal(htmlTitleFetchCount, 1);
    assert.equal(fetchCount, 9);

    // 429 enters cooldown and prevents subsequent fetch calls
    await assert.rejects(
      () => loadPublicGroupSpreadsheet('pub-429', null, { forceRefresh: true }),
      (err: unknown) => err instanceof GoogleWorkspaceError && err.status === 429
    );
    const fetchesAfter429 = fetchCount;
    assert.equal(getSheetsRateLimitState().isCoolingDown, true);

    await assert.rejects(
      () => loadPublicGroupSpreadsheet('pub-other', null, { forceRefresh: true }),
      (err: unknown) => err instanceof GoogleWorkspaceError && err.status === 429
    );
    assert.equal(fetchCount, fetchesAfter429);
  } finally {
    globalThis.fetch = originalFetch;
    resetSheetsRateLimitState();
    invalidateSpreadsheetCache();
  }
});

test('loadPublicGroupSpreadsheet with preferPublicFirst queries public CSV with _ts first even when member has accessToken', async () => {
  const originalFetch = globalThis.fetch;
  const calledUrls: string[] = [];

  resetSheetsRateLimitState();
  invalidateSpreadsheetCache();

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calledUrls.push(url);

    if (url.includes('docs.google.com') && url.includes('sheet=CANCIONERO')) {
      return new Response(
        'ID,ORDEN,TITULO,TONO_ORIGINAL,MODALIDAD,GENERO,RITMO,ESTRUCTURA\n1,1,CAMBIO ADMIN VIVO,D,MAYOR,CUMBIA,CUMBIA,[D]Vivo',
        { status: 200, headers: { 'Content-Type': 'text/csv' } }
      );
    }
    if (url.includes('/htmlview')) {
      return new Response('<html><head><title>Grupo: Orquesta Viva - Google Sheets</title></head></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      });
    }
    return new Response('', { status: 404 });
  }) as typeof fetch;

  try {
    const res = await loadPublicGroupSpreadsheet('pub-pref', 'member-token-123', {
      forceRefresh: true,
      preferPublicFirst: true,
    });
    assert.equal(res.snapshot.songs[0].titulo, 'CAMBIO ADMIN VIVO');
    assert.equal(
      calledUrls.some((u) => u.includes('sheets.googleapis.com')),
      false
    );
    assert.equal(
      calledUrls.some((u) => u.includes('gviz/tq') && u.includes('&_ts=')),
      true
    );
  } finally {
    globalThis.fetch = originalFetch;
    resetSheetsRateLimitState();
    invalidateSpreadsheetCache();
  }
});

test('trashDriveSpreadsheet writes deleted/DELETED CONFIG marker before trashing Drive file, and reads detect GroupDeletedError', async () => {
  const originalFetch = globalThis.fetch;
  const sequence: Array<{ method: string; url: string; body?: string }> = [];

  resetSheetsRateLimitState();
  invalidateSpreadsheetCache();

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method || 'GET').toUpperCase();
    sequence.push({ method, url, body: typeof init?.body === 'string' ? init.body : undefined });

    if (url.includes('/values/CONFIG!A1:B100') && method === 'GET') {
      return new Response(
        JSON.stringify({
          values: [
            ['CLAVE', 'VALOR'],
            ['ritmo_order', '["CUMBIA"]'],
            ['group_access', '{"restrictedToMembers":false,"members":[],"blockedEmails":[]}'],
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/values/CONFIG!A1') && method === 'PUT') {
      return new Response(JSON.stringify({ updatedRange: 'CONFIG!A1:B4' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/drive/v3/files/sheet-del-1') && method === 'PATCH') {
      return new Response(JSON.stringify({ id: 'sheet-del-1', trashed: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('sheet=CONFIG') && url.includes('sheet-del-marked')) {
      return new Response(
        'CLAVE,VALOR\ngroup_access,"{""restrictedToMembers"":false,""deleted"":true,""status"":""DELETED""}"\ngroup_status,DELETED',
        { status: 200, headers: { 'Content-Type': 'text/csv' } }
      );
    }
    if (url.includes('sheet-del-404')) {
      return new Response('Not Found', { status: 404 });
    }
    if (url.includes('docs.google.com') && url.includes('sheet-del-marked')) {
      return new Response('ID,ORDEN,TITULO\n1,1,TEMA', {
        status: 200,
        headers: { 'Content-Type': 'text/csv' },
      });
    }
    return new Response('', { status: 404 });
  }) as typeof fetch;

  try {
    await trashDriveSpreadsheet('tok-admin', 'sheet-del-1');
    assert.equal(sequence.length, 3);
    assert.equal(sequence[0].method, 'GET');
    assert.equal(sequence[1].method, 'PUT');
    assert.ok(sequence[1].body?.includes('\\"deleted\\":true'));
    assert.ok(sequence[1].body?.includes('DELETED'));
    assert.equal(sequence[2].method, 'PATCH');
    assert.ok(sequence[2].body?.includes('"trashed":true'));
    assert.ok(sequence[2].body?.includes('"atrilDeleted":"true"'));

    await assert.rejects(
      () =>
        loadPublicGroupSpreadsheet('sheet-del-marked', null, {
          forceRefresh: true,
          preferPublicFirst: true,
        }),
      (err: unknown) => err instanceof GroupDeletedError && isGroupDeletedError(err)
    );

    await assert.rejects(
      () =>
        loadPublicGroupSpreadsheet('sheet-del-404', null, {
          forceRefresh: true,
          preferPublicFirst: true,
        }),
      (err: unknown) => err instanceof GroupDeletedError && isGroupDeletedError(err)
    );

    // Even if public gviz CDN briefly serves stale CSV, trashed htmlview triggers GroupDeletedError
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/htmlview')) {
        return new Response('<html><body>Este archivo está en la papelera.</body></html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html' },
        });
      }
      if (url.includes('sheet=CANCIONERO')) {
        return new Response('ID,ORDEN,TITULO\n1,1,TEMA VIEJO', {
          status: 200,
          headers: { 'Content-Type': 'text/csv' },
        });
      }
      return new Response('', { status: 404 });
    }) as typeof fetch;

    await assert.rejects(
      () =>
        loadPublicGroupSpreadsheet('sheet-del-trash-html', null, {
          forceRefresh: true,
          preferPublicFirst: true,
          skipTitleProbe: false,
        }),
      (err: unknown) => err instanceof GroupDeletedError && isGroupDeletedError(err)
    );
  } finally {
    globalThis.fetch = originalFetch;
    resetSheetsRateLimitState();
    invalidateSpreadsheetCache();
  }
});

test('loadGroupAccessFromSheet and saveGroupAccessConfigToSheet perform single-request CONFIG sync with ownerEmail', async () => {
  const originalFetch = globalThis.fetch;
  const requests: Array<{ method: string; url: string; body?: string }> = [];

  resetSheetsRateLimitState();
  invalidateSpreadsheetCache();

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method || 'GET').toUpperCase();
    requests.push({ method, url, body: typeof init?.body === 'string' ? init.body : undefined });

    if (url.includes('sheet-cfg-1/values/CONFIG!A1:B100') && method === 'GET') {
      return new Response(
        JSON.stringify({
          values: [
            ['CLAVE', 'VALOR'],
            ['ritmo_order', '["CUMBIA"]'],
            [
              'group_access',
              JSON.stringify({
                ownerUid: 'admin@banda.com',
                ownerEmail: 'admin@banda.com',
                restrictedToMembers: false,
                members: [],
                blockedEmails: [],
                joinedDevices: [
                  {
                    deviceId: 'DEV-MEM-9',
                    name: 'Juan Perez',
                    joinedAt: '2026-12-01T00:00:00Z',
                    lastSeenAt: '2026-12-01T00:01:00Z',
                  },
                ],
              }),
            ],
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (url.includes('sheet-cfg-1/values/CONFIG!A1') && method === 'PUT') {
      return new Response(JSON.stringify({ updatedRange: 'CONFIG!A1:B3' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    return new Response('', { status: 404 });
  }) as typeof fetch;

  try {
    const loaded = await loadGroupAccessFromSheet('tok-admin', 'sheet-cfg-1', {
      forceRefresh: true,
    });
    assert.equal(requests.length, 1);
    assert.equal(loaded.groupAccess?.ownerEmail, 'admin@banda.com');
    assert.equal(loaded.groupAccess?.joinedDevices?.length, 1);

    await saveGroupAccessConfigToSheet('tok-admin', 'sheet-cfg-1', {
      ...loaded.groupAccess!,
      joinedDevices: [
        ...loaded.groupAccess!.joinedDevices!,
        {
          deviceId: 'DEV-MEM-10',
          name: 'Ana',
          joinedAt: '2026-12-01T00:02:00Z',
          lastSeenAt: '2026-12-01T00:02:00Z',
        },
      ],
    });
    assert.equal(requests.length, 2);
    assert.equal(requests[1].method, 'PUT');
    assert.ok(requests[1].body?.includes('DEV-MEM-10'));
  } finally {
    globalThis.fetch = originalFetch;
    resetSheetsRateLimitState();
    invalidateSpreadsheetCache();
  }
});



