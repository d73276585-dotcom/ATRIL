import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAtrilDriveJsonPayload,
  buildDriveFileViewUrl,
  compute429BackoffMs,
  createRepertoireSpreadsheet,
  enableGroupLinkSharing,
  findOrCreateGroupSpreadsheet,
  findOrCreatePersonalSpreadsheet,
  getSheetsRateLimitState,
  GoogleWorkspaceError,
  GroupDeletedError,
  invalidateSpreadsheetCache,
  isGroupDeletedError,
  loadGroupAccessFromSheet,
  loadPublicGroupSpreadsheet,
  loadSpreadsheetSnapshot,
  parseAtrilSnapshotFromJson,
  resetSheetsRateLimitState,
  saveGroupAccessConfigToSheet,
  saveSpreadsheetSnapshot,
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

test('createRepertoireSpreadsheet & findOrCreateGroupSpreadsheet create JSON files via Drive v3, auto-grant anyone/reader permissions, and never call sheets.googleapis.com', async () => {
  const originalFetch = globalThis.fetch;
  const requests: Array<{ method: string; url: string; body?: string }> = [];

  resetSheetsRateLimitState();
  invalidateSpreadsheetCache();

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method || 'GET').toUpperCase();
    requests.push({ method, url, body: typeof init?.body === 'string' ? init.body : undefined });

    if (url.includes('drive/v3/files?q=') && method === 'GET') {
      return new Response(JSON.stringify({ files: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/upload/drive/v3/files?uploadType=multipart') && method === 'POST') {
      return new Response(
        JSON.stringify({
          id: 'drv-group-101',
          name: 'Grupo: BANDA SUR.json',
          webViewLink: 'https://drive.google.com/file/d/drv-group-101/view',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/drive/v3/files/drv-group-101/permissions') && method === 'POST') {
      return new Response(
        JSON.stringify({ id: 'anyoneWithLink', type: 'anyone', role: 'reader' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response('', { status: 404 });
  }) as typeof fetch;

  try {
    const { sheet, createdNew } = await findOrCreateGroupSpreadsheet('tok-admin', 'Banda Sur', {
      songs: [
        {
          id: '1',
          orden: 1,
          titulo: 'CLAVELES',
          tonoOriginal: 'Am',
          modalidad: 'MENOR',
          genero: 'FOLKLORE',
          ritmo: 'CUMBIA',
          letraConAcordes: '[Am]Claveles',
          tonosCantantes: { ANA: 'Cm' },
        },
      ],
      repertorios: {},
      ritmosOrder: ['CUMBIA'],
      groupAccess: {
        ownerEmail: 'admin@banda.com',
        restrictedToMembers: false,
        members: [],
        blockedEmails: [],
        joinedDevices: [],
        blockedDevices: [],
      },
    });

    assert.equal(createdNew, true);
    assert.equal(sheet.id, 'drv-group-101');
    assert.equal(
      requests.some((r) => r.url.includes('sheets.googleapis.com')),
      false
    );

    const uploadReq = requests.find((r) => r.url.includes('uploadType=multipart'));
    assert.ok(uploadReq?.body?.includes('"mimeType":"application/json"'));
    assert.ok(uploadReq?.body?.includes('"format":"atril-json-v1"'));
    assert.ok(uploadReq?.body?.includes('"titulo":"CLAVELES"'));

    const permReq = requests.find((r) => r.url.includes('/permissions'));
    assert.ok(permReq);
    assert.equal(permReq.method, 'POST');
    assert.deepEqual(JSON.parse(permReq.body || '{}'), {
      role: 'reader',
      type: 'anyone',
    });

    assert.equal(
      buildDriveFileViewUrl('drv-group-101'),
      'https://drive.google.com/file/d/drv-group-101/view'
    );
  } finally {
    globalThis.fetch = originalFetch;
    resetSheetsRateLimitState();
    invalidateSpreadsheetCache();
  }
});

test('findOrCreatePersonalSpreadsheet queries and creates personal JSON file in Drive without Google Sheets', async () => {
  const originalFetch = globalThis.fetch;
  const requests: Array<{ method: string; url: string; body?: string }> = [];

  resetSheetsRateLimitState();
  invalidateSpreadsheetCache();

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method || 'GET').toUpperCase();
    requests.push({ method, url, body: typeof init?.body === 'string' ? init.body : undefined });

    if (url.includes('drive/v3/files?q=') && method === 'GET') {
      return new Response(JSON.stringify({ files: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/upload/drive/v3/files?uploadType=multipart') && method === 'POST') {
      return new Response(
        JSON.stringify({
          id: 'drv-personal-1',
          name: 'Mi Repertorio - Atril.json',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response('', { status: 404 });
  }) as typeof fetch;

  try {
    const res = await findOrCreatePersonalSpreadsheet('tok-user');
    assert.equal(res.createdNew, true);
    assert.equal(res.sheet.id, 'drv-personal-1');
    assert.equal(
      requests.some((r) => r.url.includes('sheets.googleapis.com')),
      false
    );
    assert.equal(
      requests.some((r) => r.url.includes('/permissions')),
      false
    );
    const searchUrl = decodeURIComponent(requests[0].url);
    assert.ok(searchUrl.includes("mimeType = 'application/json'"));
    assert.ok(searchUrl.includes('Mi Repertorio - Atril.json'));
  } finally {
    globalThis.fetch = originalFetch;
    resetSheetsRateLimitState();
    invalidateSpreadsheetCache();
  }
});

test('loadSpreadsheetSnapshot reads JSON via Drive v3, caches by fileId, and pauses without retrying immediately on 429', async () => {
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
      assert.equal(url.includes('sheets.googleapis.com'), false);
      if (url.includes('file-rate-limited')) {
        return new Response('Rate limit exceeded', {
          status: 429,
          headers: { 'Retry-After': '10' },
        });
      }
      if (url.includes('alt=media')) {
        return new Response(
          JSON.stringify(
            buildAtrilDriveJsonPayload({
              type: 'group',
              name: 'Grupo: Banda Norte.json',
              snapshot: {
                songs: [
                  {
                    id: '1',
                    orden: 1,
                    titulo: 'CANCION UNO',
                    tonoOriginal: 'C',
                    modalidad: 'MAYOR',
                    genero: 'BALADA',
                    ritmo: 'BALADA',
                    letraConAcordes: '[C]Hola',
                    tonosCantantes: {},
                  },
                ],
                repertorios: {},
                ritmosOrder: ['BALADA'],
              },
            })
          ),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          id: 'file-cache-test',
          name: 'Grupo: Banda Norte.json',
          mimeType: 'application/json',
          trashed: false,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    } finally {
      inFlightNow -= 1;
    }
  }) as typeof fetch;

  try {
    // 1) First load uses 2 sequential Drive API calls (metadata + alt=media), never parallel burst
    const first = await loadSpreadsheetSnapshot('tok-1', 'file-cache-test');
    assert.equal(first.title, 'Grupo: Banda Norte.json');
    assert.equal(first.snapshot.songs.length, 1);
    assert.equal(fetchCount, 2);
    assert.equal(maxConcurrentFetches, 1);

    // 2) Second load within TTL reuses per-fileId cache (0 additional fetch calls)
    const second = await loadSpreadsheetSnapshot('tok-1', 'file-cache-test');
    assert.equal(second.snapshot.songs[0].titulo, 'CANCION UNO');
    assert.equal(fetchCount, 2);

    // 3) Parallel requests for different files execute sequentially through the queue
    await Promise.all([
      loadSpreadsheetSnapshot('tok-1', 'file-seq-a'),
      loadSpreadsheetSnapshot('tok-1', 'file-seq-b'),
    ]);
    assert.equal(maxConcurrentFetches, 1);
    assert.equal(fetchCount, 6);

    // 4) 429 pauses immediately instead of looping retries, and blocks subsequent calls locally during cooldown
    await assert.rejects(
      () => loadSpreadsheetSnapshot('tok-1', 'file-rate-limited'),
      (err: unknown) => err instanceof GoogleWorkspaceError && err.status === 429
    );
    const after429FetchCount = fetchCount;
    assert.equal(getSheetsRateLimitState().isCoolingDown, true);
    assert.ok(getSheetsRateLimitState().remainingMs > 1_000);

    await assert.rejects(
      () => loadSpreadsheetSnapshot('tok-1', 'file-another-id'),
      (err: unknown) => err instanceof GoogleWorkspaceError && err.status === 429
    );
    assert.equal(fetchCount, after429FetchCount);
  } finally {
    globalThis.fetch = originalFetch;
    resetSheetsRateLimitState();
    invalidateSpreadsheetCache();
  }
});

test('saveSpreadsheetSnapshot patches JSON content with songs, groupAccess, and deletedSongsBackup via uploadType=media', async () => {
  const originalFetch = globalThis.fetch;
  const requests: Array<{ method: string; url: string; body?: string }> = [];

  resetSheetsRateLimitState();
  invalidateSpreadsheetCache();

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method || 'GET').toUpperCase();
    requests.push({ method, url, body: typeof init?.body === 'string' ? init.body : undefined });

    if (url.includes('alt=media') && method === 'GET') {
      return new Response(
        JSON.stringify({
          format: 'atril-json-v1',
          type: 'group',
          name: 'Grupo: Demo.json',
          songs: [],
          repertorios: {},
          ritmosOrder: ['CUMBIA'],
          deletedSongsBackup: [
            {
              id: '9',
              orden: 9,
              titulo: 'ANTERIOR BORRADA',
              tonoOriginal: 'G',
              modalidad: 'MAYOR',
              genero: 'CUMBIA',
              ritmo: 'CUMBIA',
              letraConAcordes: '[G]Old',
              tonosCantantes: {},
              deletedAt: '2026-12-01T00:00:00Z',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (url.includes('uploadType=media') && method === 'PATCH') {
      return new Response(JSON.stringify({ id: 'drv-save-1' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    return new Response('', { status: 404 });
  }) as typeof fetch;

  try {
    await saveSpreadsheetSnapshot(
      'tok-admin',
      'drv-save-1',
      {
        songs: [
          {
            id: '1',
            orden: 1,
            titulo: 'NUEVA',
            tonoOriginal: 'C',
            modalidad: 'MAYOR',
            genero: 'CUMBIA',
            ritmo: 'CUMBIA',
            letraConAcordes: '[C]Nueva',
            tonosCantantes: {},
          },
        ],
        repertorios: {},
        ritmosOrder: ['CUMBIA'],
      },
      {
        id: '2',
        orden: 2,
        titulo: 'ELIMINADA AHORA',
        tonoOriginal: 'D',
        modalidad: 'MAYOR',
        genero: 'CUMBIA',
        ritmo: 'CUMBIA',
        letraConAcordes: '[D]Bye',
        tonosCantantes: {},
      }
    );

    const patchReq = requests.find((r) => r.method === 'PATCH');
    assert.ok(patchReq);
    assert.ok(patchReq.url.includes('/upload/drive/v3/files/drv-save-1?uploadType=media'));
    const bodyJson = JSON.parse(patchReq.body || '{}');
    assert.equal(bodyJson.songs.length, 1);
    assert.equal(bodyJson.deletedSongsBackup.length, 2);
    assert.equal(bodyJson.deletedSongsBackup[0].titulo, 'ELIMINADA AHORA');
    assert.equal(bodyJson.deletedSongsBackup[1].titulo, 'ANTERIOR BORRADA');
    assert.equal(
      requests.some((r) => r.url.includes('sheets.googleapis.com')),
      false
    );
  } finally {
    globalThis.fetch = originalFetch;
    resetSheetsRateLimitState();
    invalidateSpreadsheetCache();
  }
});

test('loadPublicGroupSpreadsheet reads public group via Google Apps Script getGroup without drive/v3/files calls, deduplicates polls, respects minIntervalMs, and backs off on 429', async () => {
  const originalFetch = globalThis.fetch;
  let gasFetchCount = 0;
  let currentSongTitle = 'CANCION INICIAL';
  const requestedUrls: string[] = [];

  resetSheetsRateLimitState();
  invalidateSpreadsheetCache();

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    requestedUrls.push(url);

    if (url.includes('script.google.com') && url.includes('action=getGroup')) {
      gasFetchCount += 1;
      if (url.includes('pub-429')) {
        return new Response('Too Many Requests', { status: 429 });
      }
      if (url.includes('fileId=pub-1')) {
        return new Response(
          JSON.stringify({
            ok: true,
            id: 'pub-1',
            title: 'Grupo: Orquesta Live.json',
            status: 'ACTIVE',
            data: {
              format: 'atril-json-v1',
              type: 'group',
              name: 'Grupo: Orquesta Live.json',
              songs: [
                {
                  id: '1',
                  orden: 1,
                  titulo: currentSongTitle,
                  tonoOriginal: 'C',
                  modalidad: 'MAYOR',
                  genero: 'CUMBIA',
                  ritmo: 'CUMBIA',
                  letraConAcordes: '[C]Letra',
                  tonosCantantes: {},
                },
              ],
              repertorios: {},
              ritmosOrder: ['CUMBIA'],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
    }
    return new Response('', { status: 404 });
  }) as typeof fetch;

  try {
    // Concurrent initial calls deduplicate to a single Apps Script getGroup fetch
    const [a, b] = await Promise.all([
      loadPublicGroupSpreadsheet('pub-1', null),
      loadPublicGroupSpreadsheet('pub-1', null),
    ]);
    assert.equal(a.title, 'Grupo: Orquesta Live.json');
    assert.equal(b.snapshot.songs[0].titulo, 'CANCION INICIAL');
    assert.equal(gasFetchCount, 1);
    assert.equal(
      requestedUrls.some((u) => u.includes('googleapis.com/drive/v3')),
      false
    );
    assert.equal(
      requestedUrls.some((u) => u.includes('docs.google.com/spreadsheets')),
      false
    );

    // Non-forced call hits cache (0 fetches)
    const cached = await loadPublicGroupSpreadsheet('pub-1', null);
    assert.equal(cached.snapshot.songs[0].titulo, 'CANCION INICIAL');
    assert.equal(gasFetchCount, 1);

    // Forced call gated by minIntervalMs reuses cache
    await loadPublicGroupSpreadsheet('pub-1', null, {
      forceRefresh: true,
      skipTitleProbe: true,
      minIntervalMs: 60_000,
    });
    assert.equal(gasFetchCount, 1);

    // Forced background poll fetches new JSON in 1 Apps Script call without touching drive/v3
    currentSongTitle = 'CANCION EDITADA ADMIN';
    const updated = await loadPublicGroupSpreadsheet('pub-1', null, {
      forceRefresh: true,
      skipTitleProbe: true,
    });
    assert.equal(updated.title, 'Grupo: Orquesta Live.json');
    assert.equal(updated.snapshot.songs[0].titulo, 'CANCION EDITADA ADMIN');
    assert.equal(gasFetchCount, 2);
    assert.equal(
      requestedUrls.some((u) => u.includes('googleapis.com/drive/v3')),
      false
    );

    // 429 enters cooldown and prevents subsequent fetch calls
    await assert.rejects(
      () => loadPublicGroupSpreadsheet('pub-429', null, { forceRefresh: true }),
      (err: unknown) => err instanceof GoogleWorkspaceError && err.status === 429
    );
    const fetchesAfter429 = requestedUrls.length;
    assert.equal(getSheetsRateLimitState().isCoolingDown, true);

    await assert.rejects(
      () => loadPublicGroupSpreadsheet('pub-other', null, { forceRefresh: true }),
      (err: unknown) => err instanceof GoogleWorkspaceError && err.status === 429
    );
    assert.equal(requestedUrls.length, fetchesAfter429);
  } finally {
    globalThis.fetch = originalFetch;
    resetSheetsRateLimitState();
    invalidateSpreadsheetCache();
  }
});

test('loadPublicGroupSpreadsheet with preferPublicFirst uses Apps Script getGroup without calling drive/v3 even when member has accessToken', async () => {
  const originalFetch = globalThis.fetch;
  const calledUrls: string[] = [];

  resetSheetsRateLimitState();
  invalidateSpreadsheetCache();

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calledUrls.push(url);

    if (url.includes('script.google.com') && url.includes('action=getGroup')) {
      return new Response(
        JSON.stringify({
          ok: true,
          id: 'pub-pref',
          title: 'Grupo: Orquesta Viva.json',
          status: 'ACTIVE',
          data: {
            format: 'atril-json-v1',
            type: 'group',
            name: 'Grupo: Orquesta Viva.json',
            songs: [
              {
                id: '1',
                orden: 1,
                titulo: 'CAMBIO ADMIN VIVO',
                tonoOriginal: 'D',
                modalidad: 'MAYOR',
                genero: 'CUMBIA',
                ritmo: 'CUMBIA',
                letraConAcordes: '[D]Vivo',
                tonosCantantes: {},
              },
            ],
            repertorios: {},
            ritmosOrder: ['CUMBIA'],
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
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
      calledUrls.some((u) => u.includes('googleapis.com/drive/v3')),
      false
    );
    assert.equal(
      calledUrls.some((u) => u.includes('script.google.com') && u.includes('action=getGroup') && u.includes('_ts=')),
      true
    );
  } finally {
    globalThis.fetch = originalFetch;
    resetSheetsRateLimitState();
    invalidateSpreadsheetCache();
  }
});

test('trashDriveSpreadsheet performs a single fast direct PATCH to trash Drive file with atrilDeleted metadata, and Apps Script / deleted reads detect GroupDeletedError', async () => {
  const originalFetch = globalThis.fetch;
  const sequence: Array<{ method: string; url: string; body?: string }> = [];

  resetSheetsRateLimitState();
  invalidateSpreadsheetCache();

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method || 'GET').toUpperCase();
    sequence.push({ method, url, body: typeof init?.body === 'string' ? init.body : undefined });

    if (url.endsWith('/drive/v3/files/drv-del-1') && method === 'PATCH') {
      return new Response(JSON.stringify({ id: 'drv-del-1', trashed: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('action=getGroup') && url.includes('drv-del-marked')) {
      return new Response(
        JSON.stringify({
          ok: true,
          id: 'drv-del-marked',
          data: {
            format: 'atril-json-v1',
            type: 'group',
            name: 'Grupo: Marked.json',
            deleted: true,
            status: 'DELETED',
            songs: [{ id: '1', orden: 1, titulo: 'TEMA', tonoOriginal: 'C', modalidad: 'MAYOR', genero: 'CUMBIA', ritmo: 'CUMBIA', letraConAcordes: '', tonosCantantes: {} }],
            repertorios: {},
            ritmosOrder: ['CUMBIA'],
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('action=getGroup') && url.includes('drv-del-trashed')) {
      return new Response(
        JSON.stringify({
          ok: false,
          deleted: true,
          status: 'DELETED',
          httpStatus: 404,
          reason: 'Archivo en papelera exacto desde Apps Script',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('drv-del-404')) {
      return new Response('Not Found', { status: 404 });
    }
    return new Response('', { status: 404 });
  }) as typeof fetch;

  try {
    await trashDriveSpreadsheet('tok-admin', 'drv-del-1');
    assert.equal(sequence.length, 1);
    assert.equal(sequence[0].method, 'PATCH');
    assert.ok(sequence[0].url.endsWith('/drive/v3/files/drv-del-1'));
    assert.ok(sequence[0].body?.includes('"trashed":true'));
    assert.ok(sequence[0].body?.includes('"atrilDeleted":"true"'));
    assert.ok(sequence[0].body?.includes('"atrilStatus":"DELETED"'));

    await assert.rejects(
      () =>
        loadPublicGroupSpreadsheet('drv-del-marked', null, {
          forceRefresh: true,
          preferPublicFirst: true,
        }),
      (err: unknown) => err instanceof GroupDeletedError && isGroupDeletedError(err)
    );

    await assert.rejects(
      () =>
        loadPublicGroupSpreadsheet('drv-del-404', null, {
          forceRefresh: true,
          preferPublicFirst: true,
        }),
      (err: unknown) => err instanceof GroupDeletedError && isGroupDeletedError(err)
    );

    await assert.rejects(
      () =>
        loadPublicGroupSpreadsheet('drv-del-trashed', null, {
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

test('loadGroupAccessFromSheet and saveGroupAccessConfigToSheet preserve songs while backing up joinedDevices & ownerEmail in Drive JSON', async () => {
  const originalFetch = globalThis.fetch;
  const requests: Array<{ method: string; url: string; body?: string }> = [];

  resetSheetsRateLimitState();
  invalidateSpreadsheetCache();

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method || 'GET').toUpperCase();
    requests.push({ method, url, body: typeof init?.body === 'string' ? init.body : undefined });

    if (url.includes('drv-cfg-1?alt=media') && method === 'GET') {
      return new Response(
        JSON.stringify({
          format: 'atril-json-v1',
          type: 'group',
          name: 'Grupo: Ensayo.json',
          songs: [
            {
              id: '10',
              orden: 1,
              titulo: 'TEMA EXISTENTE',
              tonoOriginal: 'E',
              modalidad: 'MAYOR',
              genero: 'CUMBIA',
              ritmo: 'CUMBIA',
              letraConAcordes: '[E]Preservado',
              tonosCantantes: {},
            },
          ],
          repertorios: {},
          ritmosOrder: ['CUMBIA'],
          groupAccess: {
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
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (url.includes('/upload/drive/v3/files/drv-cfg-1?uploadType=media') && method === 'PATCH') {
      return new Response(JSON.stringify({ id: 'drv-cfg-1' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    return new Response('', { status: 404 });
  }) as typeof fetch;

  try {
    const loaded = await loadGroupAccessFromSheet('tok-admin', 'drv-cfg-1', {
      forceRefresh: true,
    });
    assert.equal(requests.length, 1);
    assert.equal(loaded.groupAccess?.ownerEmail, 'admin@banda.com');
    assert.equal(loaded.groupAccess?.joinedDevices?.length, 1);

    await saveGroupAccessConfigToSheet('tok-admin', 'drv-cfg-1', {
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
      blockedDevices: [
        {
          deviceId: 'DEV-BLK-1',
          name: 'Bloqueado',
          joinedAt: '2026-12-01T00:00:00Z',
          lastSeenAt: '2026-12-01T00:00:00Z',
        },
      ],
    });
    assert.equal(requests.length, 2);
    assert.equal(requests[1].method, 'PATCH');
    const savedPayload = JSON.parse(requests[1].body || '{}');
    assert.equal(savedPayload.songs.length, 1);
    assert.equal(savedPayload.songs[0].titulo, 'TEMA EXISTENTE');
    assert.equal(savedPayload.groupAccess.joinedDevices.length, 2);
    assert.equal(savedPayload.groupAccess.blockedDevices[0].deviceId, 'DEV-BLK-1');
  } finally {
    globalThis.fetch = originalFetch;
    resetSheetsRateLimitState();
    invalidateSpreadsheetCache();
  }
});

test('parseAtrilSnapshotFromJson normalizes songs, repertoires, ritmosOrder, and groupAccess safely', () => {
  const parsed = parseAtrilSnapshotFromJson({
    format: 'atril-json-v1',
    type: 'group',
    name: 'Grupo: Prueba.json',
    songs: [
      {
        id: '2',
        orden: 2,
        titulo: 'segunda',
        tonoOriginal: 'd',
        modalidad: 'menor',
        genero: 'huayno',
        ritmo: 'huayno',
        letraConAcordes: '[Dm]Test',
        tonosCantantes: { ' carlos ': 'em' },
      },
    ],
    repertorios: {
      rep1: {
        id: 'rep1',
        nombre: 'Sabado',
        cantante: 'carlos',
        canciones: ['2'],
        cantantesCanciones: { '2': 'CARLOS' },
        colores: {},
      },
    },
    ritmosOrder: ['huayno'],
    groupAccess: {
      restrictedToMembers: false,
      members: [],
      blockedEmails: ['EX@MAIL.COM'],
    },
  });

  assert.equal(parsed.deleted, false);
  assert.equal(parsed.snapshot.songs[0].titulo, 'SEGUNDA');
  assert.equal(parsed.snapshot.songs[0].tonosCantantes.CARLOS, 'EM');
  assert.deepEqual(parsed.snapshot.ritmosOrder, ['HUAYNO']);
  assert.deepEqual(parsed.snapshot.groupAccess?.blockedEmails, ['ex@mail.com']);
  assert.equal(parsed.snapshot.repertorios.rep1.nombre, 'SABADO');
});

test('createRepertoireSpreadsheet builds valid JSON file for personal use without sensitive permissions', async () => {
  const originalFetch = globalThis.fetch;
  let capturedBody = '';

  resetSheetsRateLimitState();
  invalidateSpreadsheetCache();

  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    capturedBody = typeof init?.body === 'string' ? init.body : '';
    return new Response(JSON.stringify({ id: 'p-json-1', name: 'Mi Repertorio - Atril.json' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  try {
    const summary = await createRepertoireSpreadsheet('tok-1', 'Mi Repertorio - Atril', {
      songs: [],
      repertorios: {},
      ritmosOrder: ['CUMBIA'],
    });
    assert.equal(summary.id, 'p-json-1');
    assert.equal(summary.name, 'Mi Repertorio - Atril.json');
    assert.ok(capturedBody.includes('"atrilType":"personal"'));
  } finally {
    globalThis.fetch = originalFetch;
    resetSheetsRateLimitState();
    invalidateSpreadsheetCache();
  }
});

test('findOrCreateGroupSpreadsheet ensures anyone/reader permission on pre-existing groups and saveSpreadsheetSnapshot clears empty trash', async () => {
  const originalFetch = globalThis.fetch;
  const requests: Array<{ method: string; url: string; body?: string }> = [];

  resetSheetsRateLimitState();
  invalidateSpreadsheetCache();

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method || 'GET').toUpperCase();
    requests.push({ method, url, body: typeof init?.body === 'string' ? init.body : undefined });

    if (url.includes('drive/v3/files?q=') && method === 'GET') {
      return new Response(
        JSON.stringify({
          files: [
            {
              id: 'drv-existing-202',
              name: 'Grupo: ORQUESTA REAL.json',
              webViewLink: 'https://drive.google.com/file/d/drv-existing-202/view',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/permissions') && method === 'GET') {
      return new Response(JSON.stringify({ permissions: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/permissions') && method === 'POST') {
      return new Response(JSON.stringify({ id: 'anyoneWithLink', type: 'anyone', role: 'reader' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('uploadType=media') && method === 'PATCH') {
      return new Response(JSON.stringify({ id: 'drv-existing-202' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response('', { status: 404 });
  }) as typeof fetch;

  try {
    const res = await findOrCreateGroupSpreadsheet('tok-admin', 'ORQUESTA REAL');
    assert.equal(res.createdNew, false);
    assert.equal(res.sheet.id, 'drv-existing-202');
    assert.equal(
      requests.some((r) => r.method === 'POST' && r.url.includes('/drv-existing-202/permissions')),
      true
    );

    // First save with one item in trash, then save with explicit empty trash: []
    await saveSpreadsheetSnapshot('tok-admin', 'drv-existing-202', {
      songs: [],
      repertorios: {},
      ritmosOrder: ['CUMBIA'],
      trash: [
        {
          id: '50',
          orden: 1,
          titulo: 'BORRADA TEMPORAL',
          tonoOriginal: 'C',
          modalidad: 'MAYOR',
          genero: 'CUMBIA',
          ritmo: 'CUMBIA',
          letraConAcordes: '[C]Test',
          tonosCantantes: {},
          deletedAt: '2026-12-05T10:00:00Z',
        },
      ],
    });
    await saveSpreadsheetSnapshot('tok-admin', 'drv-existing-202', {
      songs: [],
      repertorios: {},
      ritmosOrder: ['CUMBIA'],
      trash: [],
    });

    const patches = requests.filter((r) => r.method === 'PATCH');
    assert.equal(patches.length, 2);
    const firstPayload = JSON.parse(patches[0].body || '{}');
    const secondPayload = JSON.parse(patches[1].body || '{}');
    assert.equal(firstPayload.deletedSongsBackup.length, 1);
    assert.equal(secondPayload.deletedSongsBackup, undefined);
  } finally {
    globalThis.fetch = originalFetch;
    resetSheetsRateLimitState();
    invalidateSpreadsheetCache();
  }
});

test('loadPublicGroupSpreadsheet never calls firestore.googleapis.com or drive/v3 without token and throws 503/502 (NOT GroupDeletedError) when Apps Script lacks getGroup or returns HTML/CORS errors', async () => {
  const originalFetch = globalThis.fetch;
  const originalConsoleError = console.error;
  const loggedErrors: unknown[][] = [];
  console.error = (...args: unknown[]) => {
    loggedErrors.push(args);
  };

  const legacyGroupId = '1LegacyAppsScriptId2026AbCdEfGhIjKl';
  const htmlGroupId = '1HtmlRedirectGroupId2026AbCdEfGhIj';
  const calledUrls: string[] = [];
  let mode: 'legacy' | 'html' | 'active' = 'legacy';

  resetSheetsRateLimitState();
  invalidateSpreadsheetCache();

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calledUrls.push(url);
    const headers = new Headers(init?.headers);
    if (headers.get('Authorization')) {
      // Simulate non-owner drive.file token getting 404 for another user's file
      return new Response('Not Found for non-owner token', { status: 404 });
    }

    if (url.includes('script.google.com') && url.includes('action=getGroup')) {
      if (mode === 'legacy') {
        return new Response(
          JSON.stringify({ ok: true, service: 'ATRIL Licencias', status: 'ready' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (mode === 'html') {
        return new Response('<!DOCTYPE html><html><title>Sign in</title></html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html' },
        });
      }
      return new Response(
        JSON.stringify({
          ok: true,
          id: htmlGroupId,
          title: 'Grupo: F.json',
          status: 'ACTIVE',
          data: {
            format: 'atril-json-v1',
            type: 'group',
            name: 'Grupo: F.json',
            songs: [],
            repertorios: {},
            ritmosOrder: ['CUMBIA'],
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    return new Response('', { status: 404 });
  }) as typeof fetch;

  try {
    await assert.rejects(
      () => loadPublicGroupSpreadsheet(legacyGroupId, null, { forceRefresh: true }),
      (err: unknown) =>
        err instanceof GoogleWorkspaceError &&
        err.status === 503 &&
        !isGroupDeletedError(err)
    );
    assert.equal(
      calledUrls.some((u) => u.includes('firestore.googleapis.com')),
      false
    );
    assert.equal(
      calledUrls.some((u) => u.includes('googleapis.com/drive/v3')),
      false
    );
    assert.ok(loggedErrors.length >= 1);

    // Subsequent automatic call respects brief unsupported cooldown without spamming Apps Script or Firestore
    const gasCountBefore = calledUrls.filter((u) => u.includes('script.google.com')).length;
    await assert.rejects(
      () => loadPublicGroupSpreadsheet('1AnotherGroupId2026AbCdEfGhIjKlMn', null, { forceRefresh: true }),
      (err: unknown) =>
        err instanceof GoogleWorkspaceError &&
        err.status === 503 &&
        !isGroupDeletedError(err)
    );
    const gasCountAfter = calledUrls.filter((u) => u.includes('script.google.com')).length;
    assert.equal(gasCountAfter, gasCountBefore);
    assert.equal(
      calledUrls.some((u) => u.includes('firestore.googleapis.com')),
      false
    );

    // HTML response + non-owner token 404 must throw 502 (NEVER GroupDeletedError), and clearErrorHalt recovers once Apps Script is fixed
    mode = 'html';
    await assert.rejects(
      () =>
        loadPublicGroupSpreadsheet(htmlGroupId, 'member-non-owner-token', {
          forceRefresh: true,
          clearErrorHalt: true,
        }),
      (err: unknown) =>
        err instanceof GoogleWorkspaceError &&
        err.status === 502 &&
        !isGroupDeletedError(err)
    );

    mode = 'active';
    const recovered = await loadPublicGroupSpreadsheet(htmlGroupId, null, {
      forceRefresh: true,
      clearErrorHalt: true,
    });
    assert.equal(recovered.title, 'Grupo: F.json');
  } finally {
    console.error = originalConsoleError;
    globalThis.fetch = originalFetch;
    resetSheetsRateLimitState();
    invalidateSpreadsheetCache();
  }
});

test('loadPublicGroupSpreadsheet strictly queries Apps Script getGroup without drive/v3/files calls, halts on 403, and preserves exact getGroup ok:false reason', async () => {
  const originalFetch = globalThis.fetch;
  const originalConsoleError = console.error;
  const loggedErrors: unknown[][] = [];
  console.error = (...args: unknown[]) => {
    loggedErrors.push(args);
  };
  const requestsSeen: Array<{ url: string; auth: string | null }> = [];
  let forbiddenCalls = 0;
  const groupId = '1NonOwnerSharedGroup2026AbCdEfGhIj';
  const forbiddenId = '1ForbiddenGroupId2026AbCdEfGhIjKl';

  resetSheetsRateLimitState();
  invalidateSpreadsheetCache();

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    const auth = headers.get('Authorization');
    requestsSeen.push({ url, auth });

    if (url.includes('googleapis.com/drive/v3/files')) {
      throw new Error(`Unexpected direct drive/v3/files call: ${url}`);
    }

    if (url.includes('script.google.com') && url.includes(`fileId=${forbiddenId}`)) {
      forbiddenCalls += 1;
      return new Response(
        JSON.stringify({
          ok: false,
          status: 'FORBIDDEN',
          httpStatus: 403,
          reason: 'Archivo sin permiso público (403 exacto desde GAS).',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (url.includes('script.google.com') && url.includes(`fileId=${groupId}`)) {
      return new Response(
        JSON.stringify({
          ok: true,
          id: groupId,
          title: 'Grupo: Banda Publica.json',
          status: 'ACTIVE',
          data: {
            format: 'atril-json-v1',
            type: 'group',
            name: 'Grupo: Banda Publica.json',
            songs: [
              {
                id: '1',
                orden: 1,
                titulo: 'CANCION COMPARTIDA OK',
                tonoOriginal: 'Am',
                modalidad: 'MENOR',
                genero: 'FOLKLORE',
                ritmo: 'MORENADA',
                letraConAcordes: '[Am]Listo',
                tonosCantantes: {},
              },
            ],
            repertorios: {},
            ritmosOrder: ['MORENADA'],
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    return new Response('', { status: 404 });
  }) as typeof fetch;

  try {
    // 1) Even if caller passes a token (valid or 'null'), loadPublicGroupSpreadsheet goes strictly to Apps Script getGroup
    const fromBadToken = await loadPublicGroupSpreadsheet(groupId, 'null', {
      forceRefresh: true,
    });
    assert.equal(fromBadToken.snapshot.songs[0].titulo, 'CANCION COMPARTIDA OK');
    assert.equal(
      requestsSeen.some((entry) => entry.url.includes('googleapis.com/drive/v3/files')),
      false
    );

    invalidateSpreadsheetCache(groupId);
    const fromNonOwner = await loadPublicGroupSpreadsheet(groupId, 'other-user-token', {
      forceRefresh: true,
      preferOwnerFirst: true,
      preferPublicFirst: false,
    });
    assert.equal(fromNonOwner.title, 'Grupo: Banda Publica.json');
    assert.equal(fromNonOwner.snapshot.songs[0].titulo, 'CANCION COMPARTIDA OK');
    assert.equal(
      requestsSeen.some((entry) => entry.url.includes('googleapis.com/drive/v3/files')),
      false
    );

    // 2) On ok: false (403), logs and throws exact reason from getGroup and halts repeated calls
    await assert.rejects(
      () => loadPublicGroupSpreadsheet(forbiddenId, 'other-user-token', { forceRefresh: true }),
      (err: unknown) =>
        err instanceof GoogleWorkspaceError &&
        err.status === 403 &&
        err.message === 'Archivo sin permiso público (403 exacto desde GAS).'
    );
    assert.equal(
      loggedErrors.some((args) => JSON.stringify(args).includes('Archivo sin permiso público (403 exacto desde GAS).')),
      true
    );
    const callsAfterFirst403 = forbiddenCalls;
    assert.equal(callsAfterFirst403, 1);

    await assert.rejects(
      () => loadPublicGroupSpreadsheet(forbiddenId, null, { forceRefresh: true }),
      (err: unknown) => err instanceof GoogleWorkspaceError && err.status === 403
    );
    assert.equal(forbiddenCalls, callsAfterFirst403);
  } finally {
    console.error = originalConsoleError;
    globalThis.fetch = originalFetch;
    resetSheetsRateLimitState();
    invalidateSpreadsheetCache();
  }
});

test('findOrCreateGroupSpreadsheet with skipExistingSearch creates JSON + anyone/reader in 2 calls without files.list or duplicate GET permissions', async () => {
  const originalFetch = globalThis.fetch;
  const requests: Array<{ method: string; url: string }> = [];

  resetSheetsRateLimitState();
  invalidateSpreadsheetCache();

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method || 'GET').toUpperCase();
    requests.push({ method, url });

    if (url.includes('/upload/drive/v3/files?uploadType=multipart') && method === 'POST') {
      return new Response(
        JSON.stringify({
          id: 'drv-fast-999',
          name: 'Grupo: FLASH.json',
          webViewLink: 'https://drive.google.com/file/d/drv-fast-999/view',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/drive/v3/files/drv-fast-999/permissions') && method === 'POST') {
      return new Response(
        JSON.stringify({ id: 'anyoneWithLink', type: 'anyone', role: 'reader' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response(`Unexpected call: ${method} ${url}`, { status: 500 });
  }) as typeof fetch;

  try {
    const { sheet, createdNew } = await findOrCreateGroupSpreadsheet(
      'tok-admin',
      'FLASH',
      undefined,
      { skipExistingSearch: true }
    );
    assert.equal(createdNew, true);
    assert.equal(sheet.id, 'drv-fast-999');
    await enableGroupLinkSharing('tok-admin', sheet.id);

    assert.equal(requests.length, 2);
    assert.equal(requests[0].method, 'POST');
    assert.ok(requests[0].url.includes('uploadType=multipart'));
    assert.equal(requests[1].method, 'POST');
    assert.ok(requests[1].url.includes('/drv-fast-999/permissions'));
    assert.equal(
      requests.some((r) => r.method === 'GET'),
      false
    );
  } finally {
    globalThis.fetch = originalFetch;
    resetSheetsRateLimitState();
    invalidateSpreadsheetCache();
  }
});

test('saveSpreadsheetSnapshot restores and caches anyone/reader permission for public groups on update', async () => {
  const originalFetch = globalThis.fetch;
  const requests: Array<{ method: string; url: string; body?: string }> = [];
  const groupId = 'drv-group-perm-check';

  resetSheetsRateLimitState();
  invalidateSpreadsheetCache();

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method || 'GET').toUpperCase();
    requests.push({ method, url, body: typeof init?.body === 'string' ? init.body : undefined });

    if (url.includes(`uploadType=media`) && method === 'PATCH') {
      return new Response(JSON.stringify({ id: groupId }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes(`/drive/v3/files/${groupId}/permissions`) && method === 'GET') {
      return new Response(JSON.stringify({ permissions: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes(`/drive/v3/files/${groupId}/permissions`) && method === 'POST') {
      return new Response(
        JSON.stringify({ id: 'anyoneWithLink', type: 'anyone', role: 'reader' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response('', { status: 404 });
  }) as typeof fetch;

  try {
    await saveSpreadsheetSnapshot('tok-admin', groupId, {
      songs: [],
      repertorios: {},
      ritmosOrder: ['CUMBIA'],
      groupAccess: {
        ownerEmail: 'admin@banda.com',
        restrictedToMembers: false,
        members: [],
        blockedEmails: [],
      },
    });

    const permPost = requests.find(
      (r) => r.method === 'POST' && r.url.includes(`/drive/v3/files/${groupId}/permissions`)
    );
    assert.ok(permPost);
    assert.deepEqual(JSON.parse(permPost.body || '{}'), {
      role: 'reader',
      type: 'anyone',
    });

    // Second save within the same session should NOT re-query or re-POST permissions once verified
    requests.length = 0;
    await saveSpreadsheetSnapshot('tok-admin', groupId, {
      songs: [],
      repertorios: {},
      ritmosOrder: ['CUMBIA'],
      groupAccess: {
        ownerEmail: 'admin@banda.com',
        restrictedToMembers: false,
        members: [],
        blockedEmails: [],
      },
    });
    assert.equal(
      requests.some((r) => r.url.includes('/permissions')),
      false
    );
  } finally {
    globalThis.fetch = originalFetch;
    resetSheetsRateLimitState();
    invalidateSpreadsheetCache();
  }
});

test('loadPublicGroupSpreadsheet uses direct public Drive download fallback when Apps Script getGroup returns FORBIDDEN', async () => {
  const originalFetch = globalThis.fetch;
  const originalConsoleError = console.error;
  const loggedErrors: unknown[][] = [];
  console.error = (...args: unknown[]) => {
    loggedErrors.push(args);
  };

  const crossAccountId = '1CrossAccountPublicGroup2026AbCdEf';
  const privateId = '1TrulyPrivateGroup2026AbCdEfGhIjKl';
  const calledUrls: string[] = [];

  resetSheetsRateLimitState();
  invalidateSpreadsheetCache();

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calledUrls.push(url);

    if (url.includes('script.google.com') && url.includes('action=getGroup')) {
      return new Response(
        JSON.stringify({
          ok: false,
          status: 'FORBIDDEN',
          httpStatus: 403,
          reason: 'No se puede acceder al archivo del grupo en Drive. Verifica que el enlace público esté activo.',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (
      url.includes('drive.usercontent.google.com/download') &&
      url.includes(`id=${crossAccountId}`)
    ) {
      return new Response(
        JSON.stringify({
          format: 'atril-json-v1',
          type: 'group',
          name: 'Grupo: CrossAccount.json',
          songs: [
            {
              id: '1',
              orden: 1,
              titulo: 'RESPALDO PUBLICO DIRECTO',
              tonoOriginal: 'G',
              modalidad: 'MAYOR',
              genero: 'CUMBIA',
              ritmo: 'CUMBIA',
              letraConAcordes: '[G]Funciona',
              tonosCantantes: {},
            },
          ],
          repertorios: {},
          ritmosOrder: ['CUMBIA'],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (url.includes('drive.usercontent.google.com/download') && url.includes(`id=${privateId}`)) {
      return new Response('<!DOCTYPE html><html><title>Sign in</title></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      });
    }

    return new Response('', { status: 404 });
  }) as typeof fetch;

  try {
    const recovered = await loadPublicGroupSpreadsheet(crossAccountId, null, {
      forceRefresh: true,
    });
    assert.equal(recovered.title, 'Grupo: CrossAccount.json');
    assert.equal(recovered.snapshot.songs[0].titulo, 'RESPALDO PUBLICO DIRECTO');
    assert.equal(
      calledUrls.some((u) => u.includes('googleapis.com/drive/v3/files')),
      false
    );

    await assert.rejects(
      () => loadPublicGroupSpreadsheet(privateId, null, { forceRefresh: true }),
      (err: unknown) => err instanceof GoogleWorkspaceError && err.status === 403
    );
    assert.equal(
      loggedErrors.some((args) => JSON.stringify(args).includes(`drive.google.com/file/d/${privateId}/view`)),
      true
    );
  } finally {
    console.error = originalConsoleError;
    globalThis.fetch = originalFetch;
    resetSheetsRateLimitState();
    invalidateSpreadsheetCache();
  }
});


