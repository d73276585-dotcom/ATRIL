import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAtrilDriveJsonPayload,
  buildDriveFileViewUrl,
  checkOwnerDriveFileStatus,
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
  listGroupAttendanceFolderEntries,
  listUserGroupSpreadsheets,
  loadGroupAccessFromSheet,
  loadPublicGroupSpreadsheet,
  loadSpreadsheetSnapshot,
  parseAtrilSnapshotFromJson,
  registerGuestDriveAttendance,
  resetDriveAttendanceCacheForTests,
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

test('createRepertoireSpreadsheet & findOrCreateGroupSpreadsheet create Grupo JSON (anyone/reader) and Asistencia folder (anyone/writer) with attendanceFolderId and blockedDevices', async () => {
  const originalFetch = globalThis.fetch;
  const requests: Array<{ method: string; url: string; body?: string }> = [];

  resetSheetsRateLimitState();
  invalidateSpreadsheetCache();

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method || 'GET').toUpperCase();
    const body = typeof init?.body === 'string' ? init.body : undefined;
    requests.push({ method, url, body });

    if (url.includes('drive/v3/files?q=') && method === 'GET') {
      return new Response(JSON.stringify({ files: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/drive/v3/files?fields=id,name') && method === 'POST') {
      return new Response(
        JSON.stringify({
          id: 'drv-folder-101',
          name: 'Asistencia: BANDA SUR',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/drive/v3/files/drv-folder-101/permissions') && method === 'POST') {
      return new Response(
        JSON.stringify({ id: 'anyoneWithLink', type: 'anyone', role: 'writer' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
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
    assert.equal(sheet.attendanceFolderId, 'drv-folder-101');
    assert.equal(
      requests.some((r) => r.url.includes('sheets.googleapis.com') || r.url.includes('script.google.com')),
      false
    );

    const folderReq = requests.find(
      (r) => r.method === 'POST' && r.url.includes('/drive/v3/files?fields=id,name')
    );
    assert.ok(folderReq?.body?.includes('Asistencia: BANDA SUR'));
    assert.ok(folderReq?.body?.includes('application/vnd.google-apps.folder'));

    const folderPermReq = requests.find((r) => r.url.includes('/drv-folder-101/permissions'));
    assert.ok(folderPermReq);
    assert.deepEqual(JSON.parse(folderPermReq.body || '{}'), {
      role: 'writer',
      type: 'anyone',
    });

    const groupUploadReq = requests.find(
      (r) => r.url.includes('uploadType=multipart') && r.body?.includes('"format":"atril-json-v1"')
    );
    assert.ok(groupUploadReq?.body?.includes('"mimeType":"application/json"'));
    assert.ok(groupUploadReq?.body?.includes('"attendanceFolderId":"drv-folder-101"'));
    assert.ok(groupUploadReq?.body?.includes('"blockedDevices":[]'));
    assert.ok(groupUploadReq?.body?.includes('"titulo":"CLAVELES"'));

    const groupPermReq = requests.find((r) => r.url.includes('/drv-group-101/permissions'));
    assert.ok(groupPermReq);
    assert.equal(groupPermReq.method, 'POST');
    assert.deepEqual(JSON.parse(groupPermReq.body || '{}'), {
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

test('loadPublicGroupSpreadsheet reads public group via Google Drive v3 alt=media&key without Apps Script or download redirects, deduplicates polls, respects minIntervalMs, and backs off on 429', async () => {
  const originalFetch = globalThis.fetch;
  const originalApiKey = process.env.VITE_GOOGLE_API_KEY;
  process.env.VITE_GOOGLE_API_KEY = 'TEST_DRIVE_API_KEY';
  let driveFetchCount = 0;
  let currentSongTitle = 'CANCION INICIAL';
  const requestedUrls: string[] = [];

  resetSheetsRateLimitState();
  invalidateSpreadsheetCache();

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    requestedUrls.push(url);
    const authHeader = new Headers(init?.headers).get('Authorization');
    if (authHeader) {
      throw new Error(`Unexpected Authorization header on public group read: ${authHeader}`);
    }

    if (url.includes('googleapis.com/drive/v3/files/') && url.includes('fields=id,trashed&key=TEST_DRIVE_API_KEY')) {
      if (url.includes('/pub-429?')) {
        return new Response('Too Many Requests', { status: 429 });
      }
      if (url.includes('/pub-1?')) {
        return new Response(JSON.stringify({ id: 'pub-1', trashed: false }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
    }

    if (url.includes('googleapis.com/drive/v3/files/') && url.includes('alt=media&key=TEST_DRIVE_API_KEY')) {
      driveFetchCount += 1;
      if (url.includes('/pub-429?')) {
        return new Response('Too Many Requests', { status: 429 });
      }
      if (url.includes('/pub-1?')) {
        return new Response(
          JSON.stringify({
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
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
    }
    return new Response('', { status: 404 });
  }) as typeof fetch;

  try {
    // Concurrent initial calls deduplicate to a single Drive v3 alt=media&key fetch
    const [a, b] = await Promise.all([
      loadPublicGroupSpreadsheet('pub-1', null),
      loadPublicGroupSpreadsheet('pub-1', null),
    ]);
    assert.equal(a.title, 'Grupo: Orquesta Live.json');
    assert.equal(b.snapshot.songs[0].titulo, 'CANCION INICIAL');
    assert.equal(driveFetchCount, 1);
    assert.equal(
      requestedUrls.some((u) => u.includes('drive.usercontent.google.com') || u.includes('drive.google.com/uc')),
      false
    );
    assert.equal(
      requestedUrls.some((u) => u.includes('script.google.com')),
      false
    );
    assert.equal(
      requestedUrls.some((u) => u === 'https://www.googleapis.com/drive/v3/files/pub-1?alt=media&key=TEST_DRIVE_API_KEY'),
      true
    );

    // Non-forced call hits cache (0 fetches)
    const cached = await loadPublicGroupSpreadsheet('pub-1', null);
    assert.equal(cached.snapshot.songs[0].titulo, 'CANCION INICIAL');
    assert.equal(driveFetchCount, 1);

    // Forced call gated by minIntervalMs reuses cache
    await loadPublicGroupSpreadsheet('pub-1', null, {
      forceRefresh: true,
      skipTitleProbe: true,
      minIntervalMs: 60_000,
    });
    assert.equal(driveFetchCount, 1);

    // Forced background poll fetches new JSON directly from Drive v3 alt=media&key with _ts
    currentSongTitle = 'CANCION EDITADA ADMIN';
    const updated = await loadPublicGroupSpreadsheet('pub-1', null, {
      forceRefresh: true,
      skipTitleProbe: true,
    });
    assert.equal(updated.title, 'Grupo: Orquesta Live.json');
    assert.equal(updated.snapshot.songs[0].titulo, 'CANCION EDITADA ADMIN');
    assert.equal(driveFetchCount, 2);
    assert.equal(
      requestedUrls.some((u) => u.includes('script.google.com')),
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
    if (originalApiKey === undefined) delete process.env.VITE_GOOGLE_API_KEY;
    else process.env.VITE_GOOGLE_API_KEY = originalApiKey;
    resetSheetsRateLimitState();
    invalidateSpreadsheetCache();
  }
});

test('loadPublicGroupSpreadsheet reads via Drive v3 alt=media&key without Authorization header, &_ts=, or Apps Script even when member passes an accessToken', async () => {
  const originalFetch = globalThis.fetch;
  const originalApiKey = process.env.VITE_GOOGLE_API_KEY;
  process.env.VITE_GOOGLE_API_KEY = 'TEST_DRIVE_API_KEY';
  const calledUrls: string[] = [];
  const authHeadersSeen: Array<string | null> = [];
  const cacheModesSeen: Array<RequestCache | undefined> = [];

  resetSheetsRateLimitState();
  invalidateSpreadsheetCache();

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calledUrls.push(url);
    authHeadersSeen.push(new Headers(init?.headers).get('Authorization'));
    cacheModesSeen.push(init?.cache);

    if (
      url === 'https://www.googleapis.com/drive/v3/files/pub-pref?fields=id,trashed&key=TEST_DRIVE_API_KEY'
    ) {
      return new Response(JSON.stringify({ id: 'pub-pref', trashed: false }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (
      url === 'https://www.googleapis.com/drive/v3/files/pub-pref?alt=media&key=TEST_DRIVE_API_KEY'
    ) {
      return new Response(
        JSON.stringify({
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
      calledUrls.some((u) => u.includes('script.google.com')),
      false
    );
    assert.equal(
      calledUrls.some((u) => u.includes('drive.usercontent.google.com') || u.includes('drive.google.com/uc')),
      false
    );
    assert.equal(
      calledUrls.some((u) => u.includes('&_ts=')),
      false
    );
    assert.equal(
      authHeadersSeen.some((h) => Boolean(h)),
      false
    );
    assert.equal(
      cacheModesSeen.every((c) => c === 'no-store'),
      true
    );
    assert.equal(
      calledUrls.some(
        (u) => u === 'https://www.googleapis.com/drive/v3/files/pub-pref?alt=media&key=TEST_DRIVE_API_KEY'
      ),
      true
    );
  } finally {
    globalThis.fetch = originalFetch;
    if (originalApiKey === undefined) delete process.env.VITE_GOOGLE_API_KEY;
    else process.env.VITE_GOOGLE_API_KEY = originalApiKey;
    resetSheetsRateLimitState();
    invalidateSpreadsheetCache();
  }
});

test('trashDriveSpreadsheet performs a single fast direct PATCH to trash Drive file with atrilDeleted metadata, and Drive v3 reads detect GroupDeletedError', async () => {
  const originalFetch = globalThis.fetch;
  const originalApiKey = process.env.VITE_GOOGLE_API_KEY;
  process.env.VITE_GOOGLE_API_KEY = 'TEST_DRIVE_API_KEY';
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
    if (url.includes('/drive/v3/files/drv-del-marked?fields=id,trashed&key=TEST_DRIVE_API_KEY')) {
      return new Response(JSON.stringify({ id: 'drv-del-marked', trashed: false }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/drive/v3/files/drv-del-marked?alt=media&key=TEST_DRIVE_API_KEY')) {
      return new Response(
        JSON.stringify({
          format: 'atril-json-v1',
          type: 'group',
          name: 'Grupo: Marked.json',
          deleted: true,
          status: 'DELETED',
          songs: [{ id: '1', orden: 1, titulo: 'TEMA', tonoOriginal: 'C', modalidad: 'MAYOR', genero: 'CUMBIA', ritmo: 'CUMBIA', letraConAcordes: '', tonosCantantes: {} }],
          repertorios: {},
          ritmosOrder: ['CUMBIA'],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/drive/v3/files/drv-del-trashed?fields=id,trashed&key=TEST_DRIVE_API_KEY')) {
      return new Response(JSON.stringify({ id: 'drv-del-trashed', trashed: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/drive/v3/files/drv-del-trashed?alt=media')) {
      throw new Error('Should not fetch alt=media when trashed: true!');
    }
    if (url.includes('/drive/v3/files/drv-del-404?') && url.includes('key=TEST_DRIVE_API_KEY')) {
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
        loadPublicGroupSpreadsheet('drv-del-trashed', null, {
          forceRefresh: true,
          preferPublicFirst: true,
        }),
      (err: unknown) =>
        err instanceof GroupDeletedError &&
        isGroupDeletedError(err) &&
        err.message === 'El director eliminó este grupo'
    );

    await assert.rejects(
      () =>
        loadPublicGroupSpreadsheet('drv-del-404', null, {
          forceRefresh: true,
          preferPublicFirst: true,
        }),
      (err: unknown) =>
        err instanceof GroupDeletedError &&
        isGroupDeletedError(err) &&
        err.message === 'El director eliminó este grupo'
    );
  } finally {
    globalThis.fetch = originalFetch;
    if (originalApiKey === undefined) delete process.env.VITE_GOOGLE_API_KEY;
    else process.env.VITE_GOOGLE_API_KEY = originalApiKey;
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

test('loadPublicGroupSpreadsheet never calls firestore.googleapis.com, script.google.com, usercontent, or unkeyed drive/v3, and throws 502 (NOT GroupDeletedError) on CORS/network errors', async () => {
  const originalFetch = globalThis.fetch;
  const originalApiKey = process.env.VITE_GOOGLE_API_KEY;
  process.env.VITE_GOOGLE_API_KEY = 'TEST_DRIVE_API_KEY';
  const originalConsoleError = console.error;
  const loggedErrors: unknown[][] = [];
  console.error = (...args: unknown[]) => {
    loggedErrors.push(args);
  };

  const corsGroupId = '1CorsBlockedGroupId2026AbCdEfGhIjK';
  const calledUrls: string[] = [];
  let mode: 'corsError' | 'http500' | 'active' = 'corsError';

  resetSheetsRateLimitState();
  invalidateSpreadsheetCache();

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calledUrls.push(url);
    const headers = new Headers(init?.headers);
    if (headers.get('Authorization')) {
      throw new Error(`Unexpected Authorization header: ${url}`);
    }

    if (mode === 'corsError') {
      throw new TypeError('Failed to fetch (CORS)');
    }
    if (mode === 'http500') {
      return new Response('Bad Gateway', { status: 502 });
    }
    if (url.includes(`/drive/v3/files/${corsGroupId}?fields=id,trashed&key=TEST_DRIVE_API_KEY`)) {
      return new Response(JSON.stringify({ id: corsGroupId, trashed: false }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes(`/drive/v3/files/${corsGroupId}?alt=media&key=TEST_DRIVE_API_KEY`)) {
      return new Response(
        JSON.stringify({
          format: 'atril-json-v1',
          type: 'group',
          name: 'Grupo: F.json',
          songs: [],
          repertorios: {},
          ritmosOrder: ['CUMBIA'],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    return new Response('', { status: 404 });
  }) as typeof fetch;

  try {
    await assert.rejects(
      () => loadPublicGroupSpreadsheet(corsGroupId, null, { forceRefresh: true }),
      (err: unknown) =>
        err instanceof GoogleWorkspaceError &&
        err.status === 502 &&
        !isGroupDeletedError(err)
    );
    assert.equal(
      calledUrls.some((u) => u.includes('firestore.googleapis.com')),
      false
    );
    assert.equal(
      calledUrls.some((u) => u.includes('script.google.com')),
      false
    );
    assert.equal(
      calledUrls.some((u) => u.includes('drive.usercontent.google.com') || u.includes('drive.google.com/uc')),
      false
    );
    assert.equal(
      calledUrls.some((u) => u.includes('googleapis.com/drive/v3') && !u.includes('key=TEST_DRIVE_API_KEY')),
      false
    );
    assert.ok(loggedErrors.length >= 1);

    mode = 'http500';
    await assert.rejects(
      () =>
        loadPublicGroupSpreadsheet(corsGroupId, 'member-non-owner-token', {
          forceRefresh: true,
          clearErrorHalt: true,
        }),
      (err: unknown) =>
        err instanceof GoogleWorkspaceError &&
        err.status === 502 &&
        !isGroupDeletedError(err)
    );

    mode = 'active';
    const recovered = await loadPublicGroupSpreadsheet(corsGroupId, null, {
      forceRefresh: true,
      clearErrorHalt: true,
    });
    assert.equal(recovered.title, 'Grupo: F.json');
  } finally {
    console.error = originalConsoleError;
    globalThis.fetch = originalFetch;
    if (originalApiKey === undefined) delete process.env.VITE_GOOGLE_API_KEY;
    else process.env.VITE_GOOGLE_API_KEY = originalApiKey;
    resetSheetsRateLimitState();
    invalidateSpreadsheetCache();
  }
});

test('loadPublicGroupSpreadsheet ignores guest OAuth tokens, never calls Apps Script or usercontent, and halts repeated calls on 403', async () => {
  const originalFetch = globalThis.fetch;
  const originalApiKey = process.env.VITE_GOOGLE_API_KEY;
  process.env.VITE_GOOGLE_API_KEY = 'TEST_DRIVE_API_KEY';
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

    if (url.includes('script.google.com')) {
      throw new Error(`Unexpected Apps Script call: ${url}`);
    }
    if (url.includes('drive.usercontent.google.com') || url.includes('drive.google.com/uc')) {
      throw new Error(`Unexpected legacy download endpoint call: ${url}`);
    }
    if (url.includes('googleapis.com/drive/v3/files') && !url.includes('key=TEST_DRIVE_API_KEY')) {
      throw new Error(`Unexpected unkeyed drive/v3/files call: ${url}`);
    }

    if (url.includes(`/${forbiddenId}?fields=id,trashed&key=TEST_DRIVE_API_KEY`)) {
      forbiddenCalls += 1;
      return new Response(
        JSON.stringify({ error: { code: 403, message: 'Forbidden' } }),
        { status: 403, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (url.includes(`/${groupId}?fields=id,trashed&key=TEST_DRIVE_API_KEY`)) {
      return new Response(JSON.stringify({ id: groupId, trashed: false }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (url.includes(`/${groupId}?alt=media&key=TEST_DRIVE_API_KEY`)) {
      return new Response(
        JSON.stringify({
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
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    return new Response('', { status: 404 });
  }) as typeof fetch;

  try {
    // 1) Even if caller passes a token (valid or 'null'), loadPublicGroupSpreadsheet never sends Authorization or hits Apps Script
    const fromBadToken = await loadPublicGroupSpreadsheet(groupId, 'null', {
      forceRefresh: true,
    });
    assert.equal(fromBadToken.snapshot.songs[0].titulo, 'CANCION COMPARTIDA OK');
    assert.equal(
      requestsSeen.some((entry) => Boolean(entry.auth) || entry.url.includes('script.google.com')),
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
      requestsSeen.some((entry) => Boolean(entry.auth) || entry.url.includes('script.google.com')),
      false
    );

    // 2) On HTTP 403, logs Drive file URL and halts repeated calls
    await assert.rejects(
      () => loadPublicGroupSpreadsheet(forbiddenId, 'other-user-token', { forceRefresh: true }),
      (err: unknown) =>
        err instanceof GoogleWorkspaceError &&
        err.status === 403 &&
        err.message.includes(`drive.google.com/file/d/${forbiddenId}/view`)
    );
    assert.equal(
      loggedErrors.some((args) =>
        JSON.stringify(args).includes(`drive.google.com/file/d/${forbiddenId}/view`)
      ),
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
    if (originalApiKey === undefined) delete process.env.VITE_GOOGLE_API_KEY;
    else process.env.VITE_GOOGLE_API_KEY = originalApiKey;
    resetSheetsRateLimitState();
    invalidateSpreadsheetCache();
  }
});

test('findOrCreateGroupSpreadsheet with skipExistingSearch creates or reuses Asistencia folder + Grupo JSON with public permissions without group files.list or GET permissions', async () => {
  const originalFetch = globalThis.fetch;
  const requests: Array<{ method: string; url: string; body?: string }> = [];

  resetSheetsRateLimitState();
  invalidateSpreadsheetCache();
  resetDriveAttendanceCacheForTests();

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method || 'GET').toUpperCase();
    const body = typeof init?.body === 'string' ? init.body : undefined;
    requests.push({ method, url, body });

    if (url.includes('drive/v3/files?q=') && decodeURIComponent(url).includes('Asistencia: FLASH') && method === 'GET') {
      return new Response(JSON.stringify({ files: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/drive/v3/files?fields=id,name') && method === 'POST') {
      return new Response(
        JSON.stringify({ id: 'drv-folder-flash', name: 'Asistencia: FLASH' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/drive/v3/files/drv-folder-flash/permissions') && method === 'POST') {
      return new Response(
        JSON.stringify({ id: 'anyoneWithLink', type: 'anyone', role: 'writer' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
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
    assert.equal(sheet.attendanceFolderId, 'drv-folder-flash');
    await enableGroupLinkSharing('tok-admin', sheet.id);

    const postReqs = requests.filter((r) => r.method === 'POST');
    assert.equal(postReqs.length, 4);
    assert.ok(postReqs[0].url.includes('/drive/v3/files?fields=id,name'));
    assert.ok(postReqs[1].url.includes('/drv-folder-flash/permissions'));
    assert.ok(postReqs[2].url.includes('uploadType=multipart'));
    assert.ok(postReqs[3].url.includes('/drv-fast-999/permissions'));
    assert.equal(
      requests.some((r) => r.method === 'GET' && decodeURIComponent(r.url).includes('Grupo:')),
      false
    );
    assert.equal(
      requests.some((r) => r.method === 'GET' && r.url.includes('/permissions')),
      false
    );
  } finally {
    globalThis.fetch = originalFetch;
    resetSheetsRateLimitState();
    invalidateSpreadsheetCache();
    resetDriveAttendanceCacheForTests();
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

test('loadPublicGroupSpreadsheet fails with 502 (without calling usercontent/uc or unkeyed drive/v3) when VITE_GOOGLE_API_KEY is missing, and surfaces API key 403 errors cleanly', async () => {
  const originalFetch = globalThis.fetch;
  const originalApiKey = process.env.VITE_GOOGLE_API_KEY;
  const originalConsoleError = console.error;
  console.error = () => {};

  const calledUrls: string[] = [];
  resetSheetsRateLimitState();
  invalidateSpreadsheetCache();

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calledUrls.push(url);
    return new Response(
      JSON.stringify({
        error: {
          code: 403,
          message: 'API key not valid. Please pass a valid API key.',
        },
      }),
      { status: 403, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  try {
    delete process.env.VITE_GOOGLE_API_KEY;
    await assert.rejects(
      () => loadPublicGroupSpreadsheet('group-no-key', null, { forceRefresh: true }),
      (err: unknown) =>
        err instanceof GoogleWorkspaceError &&
        err.status === 502 &&
        err.message.includes('VITE_GOOGLE_API_KEY')
    );
    assert.equal(calledUrls.length, 0);

    process.env.VITE_GOOGLE_API_KEY = 'BAD_KEY_123';
    await assert.rejects(
      () => loadPublicGroupSpreadsheet('group-bad-key', null, { forceRefresh: true }),
      (err: unknown) =>
        err instanceof GoogleWorkspaceError &&
        err.status === 403 &&
        err.message.includes('VITE_GOOGLE_API_KEY')
    );
    assert.equal(calledUrls.length, 1);
    assert.equal(
      calledUrls[0],
      'https://www.googleapis.com/drive/v3/files/group-bad-key?fields=id,trashed&key=BAD_KEY_123'
    );
  } finally {
    console.error = originalConsoleError;
    globalThis.fetch = originalFetch;
    if (originalApiKey === undefined) delete process.env.VITE_GOOGLE_API_KEY;
    else process.env.VITE_GOOGLE_API_KEY = originalApiKey;
    resetSheetsRateLimitState();
    invalidateSpreadsheetCache();
  }
});

test('parseAtrilSnapshotFromJson extracts blockedDevices safely without exposing DEV- codes in display names', () => {
  const parsed = parseAtrilSnapshotFromJson({
    format: 'atril-json-v1',
    type: 'group',
    name: 'Grupo: Vetados.json',
    blockedDevices: [
      {
        deviceId: 'dev-veto-1',
        name: 'Invitado Vetado',
        browser: 'Chrome · Android',
        joinedAt: '2026-12-06T09:00:00Z',
        lastSeenAt: '2026-12-06T09:05:00Z',
      },
      {
        deviceId: 'dev-veto-2',
        name: 'DEV-VETO-2',
        browser: 'Safari · iPhone',
        joinedAt: '2026-12-06T09:00:00Z',
        lastSeenAt: '2026-12-06T09:05:00Z',
      },
    ],
    songs: [],
    repertorios: {},
    ritmosOrder: ['CUMBIA'],
  });

  assert.equal(parsed.snapshot.groupAccess?.blockedDevices?.length, 2);
  assert.equal(parsed.snapshot.groupAccess?.blockedDevices?.[0].deviceId, 'DEV-VETO-1');
  assert.equal(parsed.snapshot.groupAccess?.blockedDevices?.[0].browser, 'Chrome · Android');
  assert.equal(parsed.snapshot.groupAccess?.blockedDevices?.[1].name, 'Safari · iPhone');
});

test('createRepertoireSpreadsheet reuses existing active Asistencia folder instead of creating duplicates', async () => {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ method: string; url: string; body?: string }> = [];

  resetSheetsRateLimitState();
  invalidateSpreadsheetCache();
  resetDriveAttendanceCacheForTests();

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method || 'GET').toUpperCase();
    const body = typeof init?.body === 'string' ? init.body : undefined;
    calls.push({ method, url, body });

    if (url.includes('/drive/v3/files?q=') && method === 'GET') {
      return new Response(
        JSON.stringify({
          files: [
            {
              id: 'drv-existing-att-folder',
              name: 'Asistencia: BANDA SUR',
              trashed: false,
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/drive/v3/files/drv-existing-att-folder/permissions') && method === 'POST') {
      return new Response(JSON.stringify({ id: 'anyoneWithLink', type: 'anyone', role: 'writer' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/upload/drive/v3/files?uploadType=multipart') && method === 'POST') {
      return new Response(
        JSON.stringify({ id: 'grp-reused-folder-1', name: 'Grupo: BANDA SUR.json' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/drive/v3/files/grp-reused-folder-1/permissions') && method === 'POST') {
      return new Response(JSON.stringify({ id: 'anyoneWithLink', type: 'anyone', role: 'reader' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(`Unexpected call: ${method} ${url}`, { status: 500 });
  }) as typeof fetch;

  try {
    const created = await createRepertoireSpreadsheet('tok-dir-1', 'Grupo: BANDA SUR.json', {
      songs: [],
      repertorios: {},
      ritmosOrder: ['CUMBIA'],
      groupAccess: {
        restrictedToMembers: false,
        members: [],
        blockedEmails: [],
        joinedDevices: [],
        blockedDevices: [],
      },
    });
    assert.equal(created.id, 'grp-reused-folder-1');
    assert.equal(created.attendanceFolderId, 'drv-existing-att-folder');
    // Must NEVER create a second folder when an active Asistencia folder already exists
    assert.equal(
      calls.some((c) => c.method === 'POST' && c.url.includes('/drive/v3/files?fields=id,name')),
      false
    );
    const multipartCall = calls.find(
      (c) => c.method === 'POST' && c.url.includes('/upload/drive/v3/files?uploadType=multipart')
    );
    assert.ok(multipartCall?.body?.includes('"attendanceFolderId":"drv-existing-att-folder"'));
  } finally {
    globalThis.fetch = originalFetch;
    resetSheetsRateLimitState();
    invalidateSpreadsheetCache();
    resetDriveAttendanceCacheForTests();
  }
});

test('trashDriveSpreadsheet also trashes attendanceFolderId and matching Asistencia folders when groupName is given', async () => {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ method: string; url: string; body?: string }> = [];

  resetSheetsRateLimitState();
  invalidateSpreadsheetCache();

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method || 'GET').toUpperCase();
    const body = typeof init?.body === 'string' ? init.body : undefined;
    calls.push({ method, url, body });

    if (url.includes('/drive/v3/files?q=') && method === 'GET') {
      return new Response(
        JSON.stringify({
          files: [
            { id: 'folder-att-1', name: 'Asistencia: BANDA SUR', trashed: false },
            { id: 'folder-att-dup', name: 'Asistencia: BANDA SUR', trashed: false },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (method === 'PATCH' && url.includes('/drive/v3/files/')) {
      return new Response(JSON.stringify({ trashed: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response('', { status: 404 });
  }) as typeof fetch;

  try {
    await trashDriveSpreadsheet('tok-dir-1', 'grp-file-1', {
      attendanceFolderId: 'folder-att-1',
      groupName: 'BANDA SUR',
    });

    const patchedUrls = calls.filter((c) => c.method === 'PATCH').map((c) => c.url);
    assert.ok(patchedUrls.some((u) => u.endsWith('/drive/v3/files/grp-file-1')));
    assert.ok(patchedUrls.some((u) => u.endsWith('/drive/v3/files/folder-att-1?supportsAllDrives=true')));
    assert.ok(!patchedUrls.some((u) => u.includes('folder-att-dup')), 'Should only trash the saved attendanceFolderId');
    assert.equal(patchedUrls.filter((u) => u.includes('folder-att-1')).length, 1);
    assert.equal(calls.filter((c) => c.method === 'GET').length, 0, 'Should not scan unrelated folders by name');
  } finally {
    globalThis.fetch = originalFetch;
    resetSheetsRateLimitState();
    invalidateSpreadsheetCache();
    resetDriveAttendanceCacheForTests();
  }
});

test('saveSpreadsheetSnapshot preserves HTTP 403 GoogleWorkspaceError when Drive rejects PATCH', async () => {
  const originalFetch = globalThis.fetch;
  resetSheetsRateLimitState();
  invalidateSpreadsheetCache();

  globalThis.fetch = (async () =>
    new Response('Forbidden', { status: 403 })) as typeof fetch;

  try {
    await assert.rejects(
      () =>
        saveSpreadsheetSnapshot('tok-expired', 'grp-403', {
          songs: [],
          repertorios: {},
          ritmosOrder: ['CUMBIA'],
        }),
      (err: unknown) => err instanceof GoogleWorkspaceError && err.status === 403
    );
  } finally {
    globalThis.fetch = originalFetch;
    resetSheetsRateLimitState();
    invalidateSpreadsheetCache();
  }
});

test('listUserGroupSpreadsheets enforces trashed = false in Drive query, filters deleted/trashed files, and throws on HTTP error', async () => {
  const originalFetch = globalThis.fetch;
  const requestedUrls: string[] = [];
  let responseMode: 'ok' | 'http500' | 'http401' = 'ok';

  resetSheetsRateLimitState();
  invalidateSpreadsheetCache();

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    requestedUrls.push(url);

    if (responseMode === 'http500') {
      return new Response('Server Error', { status: 500 });
    }
    if (responseMode === 'http401') {
      return new Response('Unauthorized', { status: 401 });
    }

    return new Response(
      JSON.stringify({
        files: [
          {
            id: 'grp-active-1',
            name: 'Grupo: ACTIVO.json',
            trashed: false,
            appProperties: { atrilType: 'group' },
          },
          {
            id: 'grp-trashed-2',
            name: 'Grupo: PAPELERA.json',
            trashed: true,
          },
          {
            id: 'grp-marked-3',
            name: 'Grupo: BORRADO.json',
            trashed: false,
            appProperties: { atrilDeleted: 'true' },
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  try {
    const listed = await listUserGroupSpreadsheets('tok-owner');
    assert.equal(listed.length, 1);
    assert.equal(listed[0].id, 'grp-active-1');
    const decodedUrl = decodeURIComponent(requestedUrls[0] || '');
    assert.ok(decodedUrl.includes("name contains 'Grupo:'"));
    assert.ok(decodedUrl.includes("mimeType = 'application/json'"));
    assert.ok(decodedUrl.includes('trashed = false'));

    responseMode = 'http500';
    await assert.rejects(
      () => listUserGroupSpreadsheets('tok-owner'),
      (err: unknown) => err instanceof GoogleWorkspaceError && err.status === 500
    );

    responseMode = 'http401';
    await assert.rejects(
      () => listUserGroupSpreadsheets('tok-owner'),
      (err: unknown) => err instanceof GoogleWorkspaceError && err.status === 401
    );
  } finally {
    globalThis.fetch = originalFetch;
    resetSheetsRateLimitState();
    invalidateSpreadsheetCache();
  }
});

test('checkOwnerDriveFileStatus detects active, trashed, atrilDeleted, 404, 410, and throws on 401', async () => {
  const originalFetch = globalThis.fetch;

  resetSheetsRateLimitState();
  invalidateSpreadsheetCache();

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/grp-ok?')) {
      return new Response(
        JSON.stringify({ id: 'grp-ok', trashed: false, appProperties: { atrilType: 'group' } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/grp-trash?')) {
      return new Response(JSON.stringify({ id: 'grp-trash', trashed: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/grp-attr?')) {
      return new Response(
        JSON.stringify({ id: 'grp-attr', trashed: false, appProperties: { atrilDeleted: 'true' } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/grp-404?')) {
      return new Response('Not Found', { status: 404 });
    }
    if (url.includes('/grp-410?')) {
      return new Response('Gone', { status: 410 });
    }
    if (url.includes('/grp-401?')) {
      return new Response('Unauthorized', { status: 401 });
    }
    return new Response('Server Error', { status: 500 });
  }) as typeof fetch;

  try {
    assert.equal(await checkOwnerDriveFileStatus('tok-owner', 'grp-ok'), 'active');
    assert.equal(await checkOwnerDriveFileStatus('tok-owner', 'grp-trash'), 'deleted');
    assert.equal(await checkOwnerDriveFileStatus('tok-owner', 'grp-attr'), 'deleted');
    assert.equal(await checkOwnerDriveFileStatus('tok-owner', 'grp-404'), 'deleted');
    assert.equal(await checkOwnerDriveFileStatus('tok-owner', 'grp-410'), 'deleted');
    assert.equal(await checkOwnerDriveFileStatus('tok-owner', 'grp-500'), 'unknown');
    await assert.rejects(
      () => checkOwnerDriveFileStatus('tok-owner', 'grp-401'),
      (err: unknown) => err instanceof GoogleWorkspaceError && err.status === 401
    );
  } finally {
    globalThis.fetch = originalFetch;
    resetSheetsRateLimitState();
    invalidateSpreadsheetCache();
  }
});

test('registerGuestDriveAttendance creates <deviceId>.json in Asistencia folder, dedupes, updates, and recreates on stale 404', async () => {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ method: string; url: string; body?: string }> = [];
  let patchStatus = 200;

  resetSheetsRateLimitState();
  resetDriveAttendanceCacheForTests();

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method || 'GET').toUpperCase();
    const body = typeof init?.body === 'string' ? init.body : undefined;
    calls.push({ method, url, body });

    if (url.includes('/drive/v3/files?q=') && method === 'GET') {
      return new Response(JSON.stringify({ files: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/upload/drive/v3/files?uploadType=multipart') && method === 'POST') {
      const nextId = calls.filter((c) => c.method === 'POST').length === 1 ? 'att-file-1' : 'att-file-2';
      return new Response(JSON.stringify({ id: nextId, name: 'DEV-CARLOS1.json' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/upload/drive/v3/files/att-file-1?uploadType=multipart') && method === 'PATCH') {
      if (patchStatus !== 200) {
        return new Response('Not Found', { status: patchStatus });
      }
      return new Response(JSON.stringify({ id: 'att-file-1', name: 'DEV-CARLOS1.json' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response('', { status: 404 });
  }) as typeof fetch;

  try {
    const first = await registerGuestDriveAttendance({
      accessToken: 'tok-guest-1',
      attendanceFolderId: 'folder-att-1',
      deviceId: 'dev-carlos1',
      name: 'Carlos Mendoza',
      email: 'carlos@banda.com',
      userAgent: 'Mozilla/5.0 (Linux; Android 14) Chrome/124.0',
    });
    assert.ok(first);
    assert.equal(first?.deviceId, 'DEV-CARLOS1');
    assert.equal(first?.name, 'Carlos Mendoza');
    assert.equal(first?.email, 'carlos@banda.com');
    const postCall = calls.find((c) => c.method === 'POST');
    assert.ok(postCall?.body?.includes('"parents":["folder-att-1"]'));
    assert.ok(postCall?.body?.includes('"name":"DEV-CARLOS1.json"'));
    assert.ok(postCall?.body?.includes('ATRIL_ATT:'));

    // Identical call without forceRefresh is deduped
    const beforeDedupeLen = calls.length;
    const deduped = await registerGuestDriveAttendance({
      accessToken: 'tok-guest-1',
      attendanceFolderId: 'folder-att-1',
      deviceId: 'dev-carlos1',
      name: 'Carlos Mendoza',
      email: 'carlos@banda.com',
      userAgent: 'Mozilla/5.0 (Linux; Android 14) Chrome/124.0',
    });
    assert.equal(deduped, null);
    assert.equal(calls.length, beforeDedupeLen);

    // forceRefresh triggers PATCH on existing att-file-1
    const updated = await registerGuestDriveAttendance({
      accessToken: 'tok-guest-1',
      attendanceFolderId: 'folder-att-1',
      deviceId: 'dev-carlos1',
      name: 'Carlos Mendoza',
      email: 'carlos@banda.com',
      userAgent: 'Mozilla/5.0 (Linux; Android 14) Chrome/124.0',
      forceRefresh: true,
    });
    assert.ok(updated);
    assert.equal(calls.filter((c) => c.method === 'PATCH').length, 1);

    // If PATCH gets 404 (stale file deleted by director), recreates via POST
    patchStatus = 404;
    const recreated = await registerGuestDriveAttendance({
      accessToken: 'tok-guest-1',
      attendanceFolderId: 'folder-att-1',
      deviceId: 'dev-carlos1',
      name: 'Carlos Mendoza',
      email: 'carlos@banda.com',
      userAgent: 'Mozilla/5.0 (Linux; Android 14) Chrome/124.0',
      forceRefresh: true,
    });
    assert.ok(recreated);
    assert.equal(calls.filter((c) => c.method === 'POST').length, 2);
  } finally {
    globalThis.fetch = originalFetch;
    resetSheetsRateLimitState();
    resetDriveAttendanceCacheForTests();
  }
});

test('listGroupAttendanceFolderEntries reads alt=media + ATRIL_ATT description fallback, strips DEV- names, and throws on 401/403', async () => {
  const originalFetch = globalThis.fetch;
  let mode: 'ok' | 'http403' = 'ok';

  resetSheetsRateLimitState();

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (mode === 'http403') {
      return new Response('Forbidden', { status: 403 });
    }
    if (url.includes('/drive/v3/files?q=')) {
      return new Response(
        JSON.stringify({
          files: [
            {
              id: 'f-1',
              name: 'DEV-MEM1.json',
              createdTime: '2026-12-09T10:00:00Z',
              modifiedTime: '2026-12-09T10:05:00Z',
              description: 'ATRIL_ATT:{"n":"Lucía Gómez","b":"Chrome · Android"}',
            },
            {
              id: 'f-2',
              name: 'DEV-MEM2.json',
              createdTime: '2026-12-09T11:00:00Z',
              modifiedTime: '2026-12-09T11:05:00Z',
              description: 'ATRIL_ATT:{"n":"DEV-MEM2","b":"Safari · iPhone","j":"2026-12-09T11:00:00Z","l":"2026-12-09T11:05:00Z"}',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/drive/v3/files/f-1?alt=media')) {
      return new Response(
        JSON.stringify({
          deviceId: 'DEV-MEM1',
          name: 'Lucía Gómez',
          browser: 'Chrome · Android',
          joinedAt: '2026-12-09T10:00:00Z',
          lastSeenAt: '2026-12-09T10:05:00Z',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/drive/v3/files/f-2?alt=media')) {
      return new Response('Forbidden', { status: 403 });
    }
    return new Response('', { status: 404 });
  }) as typeof fetch;

  try {
    const entries = await listGroupAttendanceFolderEntries('tok-dir', 'folder-att-99');
    assert.equal(entries.length, 2);
    const first = entries.find((e) => e.deviceId === 'DEV-MEM1');
    const second = entries.find((e) => e.deviceId === 'DEV-MEM2');
    assert.equal(first?.name, 'Lucía Gómez');
    assert.equal(second?.name, 'Safari · iPhone');

    mode = 'http403';
    await assert.rejects(
      () => listGroupAttendanceFolderEntries('tok-expired', 'folder-att-99'),
      (err: unknown) => err instanceof GoogleWorkspaceError && err.status === 403
    );
  } finally {
    globalThis.fetch = originalFetch;
    resetSheetsRateLimitState();
  }
});

test('listGroupAttendanceFolderEntries uses VITE_GOOGLE_API_KEY without Authorization header for list and alt=media reads, and never sends PATCH', async () => {
  const originalFetch = globalThis.fetch;
  const originalApiKey = process.env.VITE_GOOGLE_API_KEY;
  const calls: Array<{ method: string; url: string; authHeader: string | null }> = [];

  process.env.VITE_GOOGLE_API_KEY = 'test-public-drive-key-123';
  resetSheetsRateLimitState();

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method || 'GET').toUpperCase();
    const headers = new Headers(init?.headers);
    calls.push({ method, url, authHeader: headers.get('Authorization') });

    if (url.includes('/drive/v3/files?q=') && method === 'GET') {
      return new Response(
        JSON.stringify({
          files: [{ id: 'att-guest-9', name: 'DEV-GUEST9.json', mimeType: 'application/json' }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/drive/v3/files/att-guest-9?alt=media') && method === 'GET') {
      return new Response(
        JSON.stringify({
          deviceId: 'DEV-GUEST9',
          name: 'Pedro Díaz',
          email: 'pedro@banda.com',
          status: 'pending',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response('', { status: 404 });
  }) as typeof fetch;

  try {
    const entries = await listGroupAttendanceFolderEntries(null, 'folder-att-9');
    assert.equal(entries.length, 1);
    assert.equal(entries[0]?.deviceId, 'DEV-GUEST9');
    assert.equal(entries[0]?.name, 'Pedro Díaz');
    assert.equal(entries[0]?.email, 'pedro@banda.com');
    assert.equal(calls.length, 2);
    for (const c of calls) {
      assert.equal(c.method, 'GET');
      assert.equal(c.authHeader, null);
      assert.ok(c.url.includes('key=test-public-drive-key-123'));
      assert.ok(c.url.includes('supportsAllDrives=true'));
    }

    delete process.env.VITE_GOOGLE_API_KEY;
    await assert.rejects(
      () => listGroupAttendanceFolderEntries(null, 'folder-att-9'),
      (err: unknown) => err instanceof GoogleWorkspaceError && err.status === 400
    );
  } finally {
    if (originalApiKey === undefined) {
      delete process.env.VITE_GOOGLE_API_KEY;
    } else {
      process.env.VITE_GOOGLE_API_KEY = originalApiKey;
    }
    globalThis.fetch = originalFetch;
    resetSheetsRateLimitState();
  }
});

test('registerGuestDriveAttendance logs console.error and throws GoogleWorkspaceError when Drive API fails to create file', async () => {
  const originalFetch = globalThis.fetch;
  const originalConsoleError = console.error;
  const loggedErrors: unknown[][] = [];

  resetSheetsRateLimitState();
  resetDriveAttendanceCacheForTests();
  console.error = (...args: unknown[]) => {
    loggedErrors.push(args);
  };

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method || 'GET').toUpperCase();
    if (url.includes('/drive/v3/files?q=') && method === 'GET') {
      return new Response(JSON.stringify({ files: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/upload/drive/v3/files?uploadType=multipart') && method === 'POST') {
      return new Response('Internal Drive Write Error', { status: 500 });
    }
    return new Response('', { status: 404 });
  }) as typeof fetch;

  try {
    await assert.rejects(
      () =>
        registerGuestDriveAttendance({
          accessToken: 'tok-guest-fail',
          attendanceFolderId: 'folder-att-fail',
          deviceId: 'dev-fail1',
          name: 'Ana Pérez',
          email: 'ana@banda.com',
        }),
      (err: unknown) => err instanceof GoogleWorkspaceError && err.status === 500
    );
    assert.ok(
      loggedErrors.some((args) =>
        String(args[0] || '').includes('[ATRIL Asistencia Drive]')
      )
    );
  } finally {
    console.error = originalConsoleError;
    globalThis.fetch = originalFetch;
    resetSheetsRateLimitState();
    resetDriveAttendanceCacheForTests();
  }
});

test('registerGuestDriveAttendance defaults status to pending, preserves approved status, and listGroupAttendanceFolderEntries parses both', async () => {
  const originalFetch = globalThis.fetch;
  const uploadedBodies: string[] = [];

  resetSheetsRateLimitState();
  resetDriveAttendanceCacheForTests();

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method || 'GET').toUpperCase();
    const body = typeof init?.body === 'string' ? init.body : undefined;

    if (url.includes('/drive/v3/files?q=') && method === 'GET') {
      return new Response(
        JSON.stringify({
          files: [
            {
              id: 'f-pending',
              name: 'DEV-REQ1.json',
              createdTime: '2026-12-10T10:00:00Z',
              modifiedTime: '2026-12-10T10:01:00Z',
              description: 'ATRIL_ATT:{"n":"Ana","b":"Chrome","s":"pending"}',
            },
            {
              id: 'f-approved',
              name: 'DEV-OK1.json',
              createdTime: '2026-12-10T10:00:00Z',
              modifiedTime: '2026-12-10T10:02:00Z',
              description: 'ATRIL_ATT:{"n":"Luis","b":"Safari","s":"approved"}',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/upload/drive/v3/files?uploadType=multipart') && method === 'POST') {
      if (body) uploadedBodies.push(body);
      return new Response(JSON.stringify({ id: 'f-pending', name: 'DEV-REQ1.json' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/upload/drive/v3/files/f-pending?uploadType=multipart') && method === 'PATCH') {
      if (body) uploadedBodies.push(body);
      return new Response(JSON.stringify({ id: 'f-pending', name: 'DEV-REQ1.json' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/drive/v3/files/f-pending?alt=media')) {
      return new Response(
        JSON.stringify({ deviceId: 'DEV-REQ1', name: 'Ana', status: 'pending' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/drive/v3/files/f-approved?alt=media')) {
      return new Response('Forbidden', { status: 403 });
    }
    return new Response('', { status: 404 });
  }) as typeof fetch;

  try {
    const pendingEntry = await registerGuestDriveAttendance({
      accessToken: 'tok-guest',
      attendanceFolderId: 'folder-att-req',
      deviceId: 'dev-req1',
      name: 'Ana',
      email: 'ana@banda.com',
    });
    assert.equal(pendingEntry?.status, 'pending');
    assert.ok(uploadedBodies[0]?.includes('"status":"pending"'));
    assert.ok(uploadedBodies[0]?.includes('ATRIL_ATT:') && uploadedBodies[0]?.includes('\\"s\\":\\"pending\\"'));

    const approvedEntry = await registerGuestDriveAttendance({
      accessToken: 'tok-guest',
      attendanceFolderId: 'folder-att-req',
      deviceId: 'dev-req1',
      name: 'Ana',
      email: 'ana@banda.com',
      status: 'approved',
    });
    assert.equal(approvedEntry?.status, 'approved');
    assert.ok(uploadedBodies[1]?.includes('"status":"approved"'));

    const listed = await listGroupAttendanceFolderEntries('tok-dir', 'folder-att-req');
    assert.equal(listed.find((e) => e.deviceId === 'DEV-REQ1')?.status, 'pending');
    assert.equal(listed.find((e) => e.deviceId === 'DEV-OK1')?.status, 'approved');
  } finally {
    globalThis.fetch = originalFetch;
    resetSheetsRateLimitState();
    resetDriveAttendanceCacheForTests();
  }
});

test('trashDriveSpreadsheet attempts attendanceFolderId only once, logs one warning on 403/404, skips it in memory, and does not throw', async () => {
  const originalFetch = globalThis.fetch;
  const originalWarn = console.warn;
  const warnLogs: unknown[][] = [];
  let folderPatchCount = 0;

  console.warn = (...args: unknown[]) => {
    warnLogs.push(args);
  };
  resetSheetsRateLimitState();
  invalidateSpreadsheetCache();
  resetDriveAttendanceCacheForTests();

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method || 'GET').toUpperCase();
    if (method === 'PATCH' && url.endsWith('/drive/v3/files/grp-main-1')) {
      return new Response(JSON.stringify({ id: 'grp-main-1', trashed: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (method === 'PATCH' && url.includes('/drive/v3/files/folder-att-403?supportsAllDrives=true')) {
      folderPatchCount += 1;
      return new Response('Forbidden', { status: 403 });
    }
    return new Response('', { status: 404 });
  }) as typeof fetch;

  try {
    await trashDriveSpreadsheet('tok-dir', 'grp-main-1', {
      attendanceFolderId: 'folder-att-403',
    });
    await trashDriveSpreadsheet('tok-dir', 'grp-main-1', {
      attendanceFolderId: 'folder-att-403',
    });
    assert.equal(folderPatchCount, 1, 'Should never retry a folderId that returned 403');
    assert.equal(warnLogs.length, 1, 'Should log exactly one warning line');
  } finally {
    console.warn = originalWarn;
    globalThis.fetch = originalFetch;
    resetSheetsRateLimitState();
    invalidateSpreadsheetCache();
    resetDriveAttendanceCacheForTests();
  }
});

test('registerGuestDriveAttendance proceeds to multipart POST create when pre-create folder GET returns 403', async () => {
  const originalFetch = globalThis.fetch;
  const originalWarn = console.warn;
  const requests: Array<{ url: string; method: string; body?: string }> = [];

  console.warn = () => {};
  resetSheetsRateLimitState();
  resetDriveAttendanceCacheForTests();

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method || 'GET').toUpperCase();
    const body = typeof init?.body === 'string' ? init.body : undefined;
    requests.push({ url, method, body });

    if (url.includes('/drive/v3/files?q=') && method === 'GET') {
      return new Response(
        JSON.stringify({ error: { message: 'Insufficient permissions for listing folder' } }),
        { status: 403, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/upload/drive/v3/files?uploadType=multipart') && method === 'POST') {
      return new Response(
        JSON.stringify({ id: 'att-created-403-search', name: 'DEV-G403.json' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response('', { status: 404 });
  }) as typeof fetch;

  try {
    const entry = await registerGuestDriveAttendance({
      accessToken: 'tok-guest-drive-file',
      attendanceFolderId: 'folder-public-writer',
      deviceId: 'dev-g403',
      name: 'Marta Soto',
      email: 'marta@banda.com',
      status: 'pending',
    });

    assert.equal(entry?.deviceId, 'DEV-G403');
    assert.equal(entry?.name, 'Marta Soto');
    assert.equal(entry?.status, 'pending');
    const getReq = requests.find((r) => r.method === 'GET' && r.url.includes('/drive/v3/files?q='));
    assert.ok(getReq?.url.includes('supportsAllDrives=true'));
    assert.ok(getReq?.url.includes('includeItemsFromAllDrives=true'));
    const postReq = requests.find(
      (r) => r.method === 'POST' && r.url.includes('/upload/drive/v3/files?uploadType=multipart')
    );
    assert.ok(postReq, 'Should POST multipart create even when pre-create GET returns 403');
    assert.ok(postReq.url.includes('supportsAllDrives=true'));
    assert.ok(postReq.body?.includes('"parents":["folder-public-writer"]'));
  } finally {
    console.warn = originalWarn;
    globalThis.fetch = originalFetch;
    resetSheetsRateLimitState();
    resetDriveAttendanceCacheForTests();
  }
});

test('listGroupAttendanceFolderEntries queries all drives, keeps non-DEV/non-json files, skips folders, and throws on 404/500', async () => {
  const originalFetch = globalThis.fetch;
  const originalError = console.error;
  const loggedErrors: unknown[][] = [];
  let requestedUrl = '';
  let nextStatus = 200;

  console.error = (...args: unknown[]) => {
    loggedErrors.push(args);
  };
  resetSheetsRateLimitState();
  resetDriveAttendanceCacheForTests();

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/drive/v3/files?q=')) {
      requestedUrl = url;
      if (nextStatus !== 200) {
        return new Response(
          JSON.stringify({ error: { message: 'Folder unavailable' } }),
          { status: nextStatus, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          files: [
            {
              id: 'sub-folder-1',
              name: 'Subcarpeta',
              mimeType: 'application/vnd.google-apps.folder',
              createdTime: '2026-12-10T09:00:00Z',
            },
            {
              id: 'file-note-1',
              name: 'Carlos Ramirez.txt',
              mimeType: 'text/plain',
              createdTime: '2026-12-10T10:00:00Z',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/drive/v3/files/file-note-1?alt=media')) {
      return new Response('not json content', {
        status: 200,
        headers: { 'Content-Type': 'text/plain' },
      });
    }
    return new Response('', { status: 404 });
  }) as typeof fetch;

  try {
    const entries = await listGroupAttendanceFolderEntries('tok-dir', 'folder-all-drives');
    assert.ok(requestedUrl.includes('supportsAllDrives=true'));
    assert.ok(requestedUrl.includes('includeItemsFromAllDrives=true'));
    assert.ok(requestedUrl.includes('mimeType') && requestedUrl.includes('createdTime'));
    assert.equal(entries.length, 1);
    assert.equal(entries[0]?.name, 'Carlos Ramirez');
    assert.equal(entries[0]?.deviceId, 'CARLOS RAMIREZ');

    nextStatus = 404;
    await assert.rejects(
      () => listGroupAttendanceFolderEntries('tok-dir', 'folder-missing'),
      (err: unknown) => err instanceof GoogleWorkspaceError && err.status === 404
    );

    nextStatus = 500;
    await assert.rejects(
      () => listGroupAttendanceFolderEntries('tok-dir', 'folder-err500'),
      (err: unknown) => err instanceof GoogleWorkspaceError && err.status === 500
    );
    assert.ok(loggedErrors.length >= 2);
  } finally {
    console.error = originalError;
    globalThis.fetch = originalFetch;
    resetSheetsRateLimitState();
    resetDriveAttendanceCacheForTests();
  }
});

test('createRepertoireSpreadsheet aborts group public reader permission when attendance folder writer permission does not return HTTP 200', async () => {
  const originalFetch = globalThis.fetch;
  const originalError = console.error;
  const requests: Array<{ url: string; method: string }> = [];

  console.error = () => {};
  resetSheetsRateLimitState();
  resetDriveAttendanceCacheForTests();
  invalidateSpreadsheetCache();

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method || 'GET').toUpperCase();
    requests.push({ url, method });

    if (url.includes('/drive/v3/files?q=') && method === 'GET') {
      return new Response(JSON.stringify({ files: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.endsWith('/drive/v3/files?fields=id,name') && method === 'POST') {
      return new Response(
        JSON.stringify({ id: 'folder-perm-fail', name: 'Asistencia: BANDA TEST' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/drive/v3/files/folder-perm-fail/permissions') && method === 'POST') {
      return new Response(
        JSON.stringify({ error: { message: 'Sharing restricted by domain' } }),
        { status: 403, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/upload/drive/v3/files?uploadType=multipart') && method === 'POST') {
      return new Response(
        JSON.stringify({ id: 'grp-should-not-share', name: 'Grupo: BANDA TEST.json' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/drive/v3/files/grp-should-not-share/permissions') && method === 'POST') {
      return new Response(JSON.stringify({ id: 'anyone' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response('', { status: 404 });
  }) as typeof fetch;

  try {
    await assert.rejects(
      () =>
        createRepertoireSpreadsheet('tok-dir-1', 'Grupo: BANDA TEST.json', {
          songs: [],
          repertorios: {},
          ritmosOrder: [],
          groupAccess: {
            restrictedToMembers: false,
            members: [],
            blockedEmails: [],
            joinedDevices: [],
            blockedDevices: [],
          },
        }),
      (err: unknown) => err instanceof GoogleWorkspaceError && err.status === 403
    );
    assert.equal(
      requests.some((r) => r.url.includes('/grp-should-not-share/permissions')),
      false,
      'Must not grant anyone/reader on group JSON if attendance folder anyone/writer did not return 200'
    );
  } finally {
    console.error = originalError;
    globalThis.fetch = originalFetch;
    resetSheetsRateLimitState();
    resetDriveAttendanceCacheForTests();
    invalidateSpreadsheetCache();
  }
});

test('trashDriveSpreadsheet persists skipped 403 folder IDs in localStorage and respects skipAttendanceFolder', async () => {
  const originalFetch = globalThis.fetch;
  const originalWarn = console.warn;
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
  let folderPatchCalls = 0;

  console.warn = () => {};
  resetSheetsRateLimitState();
  invalidateSpreadsheetCache();
  resetDriveAttendanceCacheForTests();

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method || 'GET').toUpperCase();
    if (method === 'PATCH' && url.includes('/drive/v3/files/folder-persist-403')) {
      folderPatchCalls += 1;
      return new Response('Forbidden', { status: 403 });
    }
    if (method === 'PATCH' && url.includes('/drive/v3/files/grp-persist-1')) {
      return new Response(JSON.stringify({ trashed: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response('', { status: 404 });
  }) as typeof fetch;

  try {
    await trashDriveSpreadsheet('tok-dir', 'grp-persist-1', {
      attendanceFolderId: 'folder-persist-403',
      skipAttendanceFolder: true,
    });
    assert.equal(folderPatchCalls, 0, 'skipAttendanceFolder must not touch the folder');

    await trashDriveSpreadsheet('tok-dir', 'grp-persist-1', {
      attendanceFolderId: 'folder-persist-403',
    });
    assert.equal(folderPatchCalls, 1);
    const saved = JSON.parse(store.get('atril_skipped_attendance_trash_v1') || '[]');
    assert.ok(saved.includes('folder-persist-403'));

    // Second call skips immediately via localStorage
    await trashDriveSpreadsheet('tok-dir', 'grp-persist-1', {
      attendanceFolderId: 'folder-persist-403',
    });
    assert.equal(folderPatchCalls, 1);
  } finally {
    console.warn = originalWarn;
    globalThis.fetch = originalFetch;
    if (originalStorage === undefined) {
      delete (globalThis as { localStorage?: Storage }).localStorage;
    } else {
      (globalThis as { localStorage?: Storage }).localStorage = originalStorage;
    }
    resetSheetsRateLimitState();
    invalidateSpreadsheetCache();
    resetDriveAttendanceCacheForTests();
  }
});

test('loadPublicGroupSpreadsheet never falls back to guest OAuth drive.file token and only throws GroupDeletedError on explicit API-key 404', async () => {
  const originalFetch = globalThis.fetch;
  const originalApiKey = process.env.VITE_GOOGLE_API_KEY;
  process.env.VITE_GOOGLE_API_KEY = 'test-api-key-strict';
  resetSheetsRateLimitState();
  invalidateSpreadsheetCache();

  let oauthCalls = 0;
  let apiMode: '403' | 'cors' | '404' = '403';

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    const auth = headers.get('Authorization');

    if (auth) {
      oauthCalls += 1;
      return new Response('File not found (drive.file foreign file)', { status: 404 });
    }

    if (url.includes('key=test-api-key-strict')) {
      if (apiMode === 'cors') {
        throw new TypeError('Failed to fetch');
      }
      if (apiMode === '404') {
        return new Response(
          JSON.stringify({ error: { message: 'File not found' } }),
          { status: 404, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({ error: { message: 'Forbidden' } }),
        { status: 403, headers: { 'Content-Type': 'application/json' } }
      );
    }

    return new Response('', { status: 404 });
  }) as typeof fetch;

  try {
    apiMode = '403';
    await assert.rejects(
      () =>
        loadPublicGroupSpreadsheet('grp-no-oauth-fb', 'tok-guest-oauth', {
          forceRefresh: true,
          clearErrorHalt: true,
        }),
      (err: unknown) =>
        err instanceof GoogleWorkspaceError &&
        err.status === 403 &&
        !isGroupDeletedError(err)
    );
    assert.equal(oauthCalls, 0, 'Must never send Authorization header on 403');

    apiMode = 'cors';
    await assert.rejects(
      () =>
        loadPublicGroupSpreadsheet('grp-no-oauth-fb', 'tok-guest-oauth', {
          forceRefresh: true,
          clearErrorHalt: true,
        }),
      (err: unknown) =>
        err instanceof GoogleWorkspaceError &&
        err.status === 502 &&
        !isGroupDeletedError(err)
    );
    assert.equal(oauthCalls, 0, 'Must never send Authorization header on CORS/network error');

    apiMode = '404';
    await assert.rejects(
      () =>
        loadPublicGroupSpreadsheet('grp-no-oauth-fb', 'tok-guest-oauth', {
          forceRefresh: true,
          clearErrorHalt: true,
        }),
      (err: unknown) =>
        err instanceof GroupDeletedError &&
        err.message === 'El director eliminó este grupo'
    );
    assert.equal(oauthCalls, 0);
  } finally {
    if (originalApiKey === undefined) {
      delete process.env.VITE_GOOGLE_API_KEY;
    } else {
      process.env.VITE_GOOGLE_API_KEY = originalApiKey;
    }
    globalThis.fetch = originalFetch;
    resetSheetsRateLimitState();
    invalidateSpreadsheetCache();
  }
});

test('listGroupAttendanceFolderEntries strictly prefers VITE_GOOGLE_API_KEY without OAuth drive.file token, logs files count, and isolates per-file CORS errors', async () => {
  const originalFetch = globalThis.fetch;
  const originalInfo = console.info;
  const originalApiKey = process.env.VITE_GOOGLE_API_KEY;
  process.env.VITE_GOOGLE_API_KEY = 'test-direct-api-key';
  const order: string[] = [];
  const infoLogs: string[] = [];
  console.info = (...args: unknown[]) => {
    infoLogs.push(args.map(String).join(' '));
  };
  resetSheetsRateLimitState();

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    const auth = headers.get('Authorization');

    if (url.includes('/drive/v3/files?q=')) {
      order.push(auth ? 'list:oauth' : 'list:key');
      return new Response(
        JSON.stringify({
          files: [
            {
              id: 'f-cors',
              name: 'DEV-CORS1.json',
              mimeType: 'application/json',
              description: 'ATRIL_ATT:{"n":"Ana Cors"}',
            },
            {
              id: 'f-ok',
              name: 'DEV-OK2.json',
              mimeType: 'application/json',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/drive/v3/files/f-cors?alt=media')) {
      order.push(auth ? 'f-cors:oauth' : 'f-cors:key');
      throw new TypeError('Failed to fetch');
    }
    if (url.includes('/drive/v3/files/f-ok?alt=media')) {
      order.push(auth ? 'f-ok:oauth' : 'f-ok:key');
      return new Response(
        JSON.stringify({ deviceId: 'DEV-OK2', name: 'Carlos Paz' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response('', { status: 404 });
  }) as typeof fetch;

  try {
    const entries = await listGroupAttendanceFolderEntries('tok-dir-ignored', 'folder-att-pri');
    assert.equal(entries.length, 2);
    assert.equal(entries.find((e) => e.deviceId === 'DEV-CORS1')?.name, 'Ana Cors');
    assert.equal(entries.find((e) => e.deviceId === 'DEV-OK2')?.name, 'Carlos Paz');
    assert.deepEqual(order, ['list:key', 'f-cors:key', 'f-ok:key']);
    assert.ok(
      infoLogs.some(
        (line) => line.includes('folder-att-pri') && line.includes('files=2')
      ),
      `Expected console.info diagnostic with folderId and files=2, got: ${JSON.stringify(infoLogs)}`
    );
  } finally {
    console.info = originalInfo;
    if (originalApiKey === undefined) {
      delete process.env.VITE_GOOGLE_API_KEY;
    } else {
      process.env.VITE_GOOGLE_API_KEY = originalApiKey;
    }
    globalThis.fetch = originalFetch;
    resetSheetsRateLimitState();
  }
});
