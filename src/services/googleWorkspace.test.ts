import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAtrilDriveJsonPayload,
  buildDriveFileViewUrl,
  buildGroupAccessLogFileName,
  buildGroupAttendanceFolderName,
  checkOwnerDriveFileStatus,
  compute429BackoffMs,
  createGroupAttendanceFolder,
  createRepertoireSpreadsheet,
  enableGroupLinkSharing,
  ensureGroupAttendanceFolder,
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
  parseGroupAccessLogJson,
  readGroupAccessLog,
  regenerateGroupDriveFile,
  registerGuestAccessLogJoin,
  resetAttendanceRegistrationCacheForTests,
  resetSheetsRateLimitState,
  saveGroupAccessConfigToSheet,
  saveSpreadsheetSnapshot,
  trashAttendanceFolderDeviceEntries,
  trashDriveSpreadsheet,
  upsertGroupAccessLogJoin,
} from './googleWorkspace';

test('compute429BackoffMs increases progressively and honors Retry-After headers', () => {
  assert.equal(compute429BackoffMs(1), 4_000);
  assert.equal(compute429BackoffMs(2), 8_000);
  assert.equal(compute429BackoffMs(3), 16_000);
  assert.equal(compute429BackoffMs(4), 32_000);
  assert.equal(compute429BackoffMs(5), 60_000);
  assert.equal(compute429BackoffMs(1, '12'), 12_000);
});

test('createRepertoireSpreadsheet & findOrCreateGroupSpreadsheet create Grupo JSON (anyone/reader) and Asistencia folder (anyone/writer) with attendanceFolderId & blockedDevices saved inside JSON', async () => {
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
    if (url.endsWith('/drive/v3/files?fields=id,name') && method === 'POST') {
      return new Response(
        JSON.stringify({ id: 'fld-asistencia-101', name: 'Asistencia: BANDA SUR' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/drive/v3/files/fld-asistencia-101/permissions') && method === 'POST') {
      return new Response(
        JSON.stringify({ id: 'anyoneWithLinkWriter', type: 'anyone', role: 'writer' }),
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
    assert.equal(sheet.attendanceFolderId, 'fld-asistencia-101');
    assert.equal(
      requests.some((r) => r.url.includes('sheets.googleapis.com') || r.url.includes('script.google.com')),
      false
    );
    assert.equal(
      requests.some((r) => r.body?.includes('Accesos:')),
      false
    );

    const folderReq = requests.find(
      (r) => r.method === 'POST' && r.url.endsWith('/drive/v3/files?fields=id,name')
    );
    assert.ok(folderReq);
    assert.deepEqual(JSON.parse(folderReq.body || '{}'), {
      name: 'Asistencia: BANDA SUR',
      mimeType: 'application/vnd.google-apps.folder',
      appProperties: {
        atrilFormat: 'attendance-folder-v1',
        atrilType: 'group-attendance-folder',
      },
    });

    const folderPermReq = requests.find((r) => r.url.includes('/fld-asistencia-101/permissions'));
    assert.ok(folderPermReq);
    assert.deepEqual(JSON.parse(folderPermReq.body || '{}'), {
      role: 'writer',
      type: 'anyone',
    });

    const groupUploadReq = requests.find(
      (r) => r.url.includes('uploadType=multipart') && r.body?.includes('"format":"atril-json-v1"')
    );
    assert.ok(groupUploadReq?.body?.includes('"mimeType":"application/json"'));
    assert.ok(groupUploadReq?.body?.includes('"attendanceFolderId":"fld-asistencia-101"'));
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
    assert.equal(buildGroupAttendanceFolderName('Grupo: Banda Sur.json'), 'Asistencia: BANDA SUR');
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

test('findOrCreateGroupSpreadsheet with skipExistingSearch creates Asistencia folder + Grupo JSON with anyone/reader permission without files.list or GET permissions', async () => {
  const originalFetch = globalThis.fetch;
  const requests: Array<{ method: string; url: string; body?: string }> = [];

  resetSheetsRateLimitState();
  invalidateSpreadsheetCache();

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method || 'GET').toUpperCase();
    const body = typeof init?.body === 'string' ? init.body : undefined;
    requests.push({ method, url, body });

    if (url.endsWith('/drive/v3/files?fields=id,name') && method === 'POST') {
      return new Response(
        JSON.stringify({ id: 'fld-fast-999', name: 'Asistencia: FLASH' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/drive/v3/files/fld-fast-999/permissions') && method === 'POST') {
      return new Response(
        JSON.stringify({ id: 'anyoneWriter', type: 'anyone', role: 'writer' }),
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
    assert.equal(sheet.attendanceFolderId, 'fld-fast-999');
    await enableGroupLinkSharing('tok-admin', sheet.id);

    assert.equal(requests.length, 4);
    assert.ok(requests[0].url.endsWith('/drive/v3/files?fields=id,name'));
    assert.ok(requests[1].url.includes('/fld-fast-999/permissions'));
    assert.ok(requests[2].url.includes('uploadType=multipart'));
    assert.ok(requests[3].url.includes('/drv-fast-999/permissions'));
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

test('parseAtrilSnapshotFromJson extracts top-level attendanceFolderId, accessLogFileId & blockedDevices into groupAccess', () => {
  const parsed = parseAtrilSnapshotFromJson({
    format: 'atril-json-v1',
    type: 'group',
    name: 'Grupo: Vetados.json',
    attendanceFolderId: 'fld-asist-top-77',
    accessLogFileId: 'drv-log-top-77',
    blockedDevices: [
      {
        deviceId: 'dev-veto-1',
        name: 'Invitado Vetado',
        joinedAt: '2026-12-06T09:00:00Z',
        lastSeenAt: '2026-12-06T09:05:00Z',
      },
    ],
    songs: [],
    repertorios: {},
    ritmosOrder: ['CUMBIA'],
  });

  assert.equal(parsed.snapshot.groupAccess?.attendanceFolderId, 'fld-asist-top-77');
  assert.equal(parsed.snapshot.groupAccess?.accessLogFileId, 'drv-log-top-77');
  assert.equal(parsed.snapshot.groupAccess?.blockedDevices?.length, 1);
  assert.equal(parsed.snapshot.groupAccess?.blockedDevices?.[0].deviceId, 'DEV-VETO-1');
  assert.equal(buildGroupAccessLogFileName('Grupo: Banda Norte.json'), 'Accesos: BANDA NORTE.json');
  assert.equal(buildGroupAttendanceFolderName('Grupo: Banda Norte.json'), 'Asistencia: BANDA NORTE');
});

test('registerGuestAccessLogJoin creates attendance JSON inside Asistencia folder in Drive (never PATCH or Apps Script) and listGroupAttendanceFolderEntries reads members', async () => {
  const originalFetch = globalThis.fetch;
  const originalApiKey = process.env.VITE_GOOGLE_API_KEY;
  process.env.VITE_GOOGLE_API_KEY = 'TEST_DRIVE_KEY';
  resetAttendanceRegistrationCacheForTests();

  const requests: Array<{ method: string; url: string; auth?: string | null; body?: string }> = [];

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method || 'GET').toUpperCase();
    const auth = new Headers(init?.headers).get('Authorization');
    const body = typeof init?.body === 'string' ? init.body : undefined;
    requests.push({ method, url, auth, body });

    if (url.includes('/upload/drive/v3/files?uploadType=multipart') && method === 'POST') {
      return new Response(
        JSON.stringify({ id: 'att-entry-1', name: 'DEV-GUEST-2.json' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (url.includes('/drive/v3/files?q=') && method === 'GET') {
      return new Response(
        JSON.stringify({
          files: [
            {
              id: 'att-entry-1',
              name: 'DEV-GUEST-2.json',
              description: 'DEV-GUEST-2|Pedro Alvarez',
              appProperties: {
                atrilType: 'group-attendance-entry',
                atrilDeviceId: 'DEV-GUEST-2',
                atrilDeviceName: 'Pedro Alvarez',
                atrilJoinedAt: '2026-12-16T08:00:00Z',
              },
              createdTime: '2026-12-16T08:00:00Z',
              modifiedTime: '2026-12-16T08:02:00Z',
            },
            {
              id: 'att-entry-2',
              name: 'DEV-GUEST-3.json',
              createdTime: '2026-12-16T08:05:00Z',
              modifiedTime: '2026-12-16T08:05:00Z',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (url.includes('/drive/v3/files/att-entry-2?alt=media') && method === 'GET') {
      return new Response(
        JSON.stringify({
          deviceId: 'dev-guest-3',
          name: 'Lucia Mamani',
          joinedAt: '2026-12-16T08:05:00Z',
          lastSeenAt: '2026-12-16T08:05:00Z',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (url.endsWith('/drive/v3/files/att-entry-1') && method === 'PATCH') {
      return new Response(JSON.stringify({ id: 'att-entry-1', trashed: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    return new Response('', { status: 404 });
  }) as typeof fetch;

  try {
    const parsedLog = parseGroupAccessLogJson({
      joins: [{ deviceId: ' dev-1 ', name: 'Luis', joinedAt: '2026-12-01T00:00:00Z', lastSeenAt: '2026-12-01T00:00:00Z' }],
    });
    assert.equal(parsedLog.joins[0].deviceId, 'DEV-1');
    const upserted = upsertGroupAccessLogJoin(parsedLog.joins, {
      deviceId: 'dev-1',
      name: 'Luis',
      joinedAt: '2026-12-06T00:00:00Z',
      lastSeenAt: '2026-12-06T00:00:00Z',
    });
    assert.equal(upserted.length, 1);

    // Missing attendanceFolderId skips network call cleanly
    const missingFolder = await registerGuestAccessLogJoin({
      groupId: 'grp-shared-55',
      deviceId: 'dev-guest-2',
      name: 'Pedro Alvarez',
    });
    assert.equal(missingFolder.updated, false);
    assert.equal(requests.length, 0);

    // Guest without OAuth creates JSON entry inside parents:[attendanceFolderId] using API key
    const guestJoin = await registerGuestAccessLogJoin({
      groupId: 'grp-shared-55',
      attendanceFolderId: 'fld-asistencia-55',
      deviceId: 'dev-guest-2',
      name: 'Pedro Alvarez',
      email: 'pedro@mail.com',
    });
    assert.equal(guestJoin.updated, true);
    assert.equal(guestJoin.entry.deviceId, 'DEV-GUEST-2');
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, 'POST');
    assert.ok(requests[0].url.includes('/upload/drive/v3/files?uploadType=multipart'));
    assert.ok(requests[0].url.includes('key=TEST_DRIVE_KEY'));
    assert.ok(requests[0].body?.includes('"parents":["fld-asistencia-55"]'));
    assert.ok(requests[0].body?.includes('"deviceId":"DEV-GUEST-2"'));
    assert.ok(requests[0].body?.includes('"name":"Pedro Alvarez"'));
    assert.equal(
      requests.some((r) => r.method === 'PATCH' || r.url.includes('script.google.com') || r.url.includes('docs.google.com')),
      false
    );

    // Duplicate registration with same name in same folder is deduplicated cleanly
    const repeatJoin = await registerGuestAccessLogJoin({
      groupId: 'grp-shared-55',
      attendanceFolderId: 'fld-asistencia-55',
      deviceId: 'dev-guest-2',
      name: 'Pedro Alvarez',
    });
    assert.equal(repeatJoin.updated, true);
    assert.equal(requests.length, 1);

    // Director lists Asistencia folder entries (parses metadata + fallback alt=media JSON)
    const entries = await listGroupAttendanceFolderEntries('fld-asistencia-55', {
      accessToken: 'tok-dir-1',
    });
    assert.equal(entries.length, 2);
    assert.deepEqual(
      entries.map((e) => ({ deviceId: e.deviceId, name: e.name })),
      [
        { deviceId: 'DEV-GUEST-3', name: 'Lucia Mamani' },
        { deviceId: 'DEV-GUEST-2', name: 'Pedro Alvarez' },
      ]
    );

    // Director trashing entries for a vetoed device trashes matching file inside folder
    await trashAttendanceFolderDeviceEntries('tok-dir-1', 'fld-asistencia-55', 'DEV-GUEST-2');
    assert.equal(
      requests.some((r) => r.method === 'PATCH' && r.url.endsWith('/drive/v3/files/att-entry-1')),
      true
    );
  } finally {
    resetAttendanceRegistrationCacheForTests();
    globalThis.fetch = originalFetch;
    if (originalApiKey === undefined) delete process.env.VITE_GOOGLE_API_KEY;
    else process.env.VITE_GOOGLE_API_KEY = originalApiKey;
    void readGroupAccessLog;
  }
});

test('regenerateGroupDriveFile creates new public file + new Asistencia folder with blockedDevices intact and trashes old file & folder', async () => {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ method: string; url: string; body?: string }> = [];

  resetSheetsRateLimitState();
  invalidateSpreadsheetCache();

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method || 'GET').toUpperCase();
    const body = typeof init?.body === 'string' ? init.body : undefined;
    calls.push({ method, url, body });

    if (url.endsWith('/drive/v3/files?fields=id,name') && method === 'POST') {
      return new Response(
        JSON.stringify({ id: 'fld-asist-regenerated', name: 'Asistencia: BANDA NUEVA' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/drive/v3/files/fld-asist-regenerated/permissions') && method === 'POST') {
      return new Response(JSON.stringify({ id: 'anyoneWriter', type: 'anyone', role: 'writer' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/upload/drive/v3/files?uploadType=multipart') && method === 'POST') {
      return new Response(
        JSON.stringify({ id: 'grp-regenerated-new', name: 'Grupo: BANDA NUEVA.json' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/drive/v3/files/grp-regenerated-new/permissions') && method === 'POST') {
      return new Response(JSON.stringify({ id: 'anyoneWithLink', type: 'anyone', role: 'reader' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (
      (url.includes('/drive/v3/files/grp-old-123') || url.includes('/drive/v3/files/fld-asist-old')) &&
      method === 'PATCH'
    ) {
      return new Response(JSON.stringify({ trashed: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    return new Response('', { status: 404 });
  }) as typeof fetch;

  try {
    const created = await regenerateGroupDriveFile({
      accessToken: 'tok-dir-1',
      oldFileId: 'grp-old-123',
      groupName: 'BANDA NUEVA',
      snapshot: {
        songs: [],
        repertorios: {},
        ritmosOrder: ['CUMBIA'],
        groupAccess: {
          attendanceFolderId: 'fld-asist-old',
          restrictedToMembers: true,
          members: [],
          blockedEmails: [],
          joinedDevices: [],
          blockedDevices: [
            {
              deviceId: 'DEV-BAD',
              name: 'Vetado',
              joinedAt: '2026-12-08T00:00:00Z',
              lastSeenAt: '2026-12-08T00:00:00Z',
            },
          ],
        },
      },
    });
    assert.equal(created.id, 'grp-regenerated-new');
    assert.equal(created.attendanceFolderId, 'fld-asist-regenerated');
    const oldTrashCall = calls.find(
      (c) => c.method === 'PATCH' && c.url.endsWith('/drive/v3/files/grp-old-123')
    );
    assert.ok(oldTrashCall);
    assert.ok(oldTrashCall?.body?.includes('"trashed":true'));
    const deadline = Date.now() + 1500;
    while (
      Date.now() < deadline &&
      !calls.some((c) => c.method === 'PATCH' && c.url.endsWith('/drive/v3/files/fld-asist-old'))
    ) {
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(
      calls.some((c) => c.method === 'PATCH' && c.url.endsWith('/drive/v3/files/fld-asist-old')),
      true
    );
    const multipartCall = calls.find(
      (c) => c.method === 'POST' && c.url.includes('/upload/drive/v3/files?uploadType=multipart')
    );
    assert.ok(multipartCall?.body?.includes('"deviceId":"DEV-BAD"'));
    assert.ok(multipartCall?.body?.includes('"attendanceFolderId":"fld-asist-regenerated"'));
    assert.equal(multipartCall?.body?.includes('attendanceFormUrl'), false);
  } finally {
    globalThis.fetch = originalFetch;
    resetSheetsRateLimitState();
    invalidateSpreadsheetCache();
  }
});

test('ensureGroupAttendanceFolder creates Asistencia folder for legacy group, and trashDriveSpreadsheet trashes both Grupo JSON and Asistencia folder', async () => {
  const originalFetch = globalThis.fetch;
  const requests: Array<{ method: string; url: string; body?: string }> = [];

  resetSheetsRateLimitState();
  invalidateSpreadsheetCache();

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method || 'GET').toUpperCase();
    const body = typeof init?.body === 'string' ? init.body : undefined;
    requests.push({ method, url, body });

    if (url.endsWith('/drive/v3/files?fields=id,name') && method === 'POST') {
      return new Response(JSON.stringify({ id: 'fld-legacy-88', name: 'Asistencia: LEGACY' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/drive/v3/files/fld-legacy-88/permissions') && method === 'POST') {
      return new Response(JSON.stringify({ id: 'anyoneWithLink', type: 'anyone', role: 'writer' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/drive/v3/files/grp-legacy-88?alt=media') && method === 'GET') {
      return new Response(
        JSON.stringify({
          format: 'atril-json-v1',
          type: 'group',
          name: 'Grupo: LEGACY.json',
          songs: [],
          repertorios: {},
          ritmosOrder: ['CUMBIA'],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/upload/drive/v3/files/grp-legacy-88?uploadType=media') && method === 'PATCH') {
      return new Response(JSON.stringify({ id: 'grp-legacy-88' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/drive/v3/files/grp-legacy-88') && method === 'PATCH') {
      return new Response(JSON.stringify({ id: 'grp-legacy-88', trashed: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/drive/v3/files/fld-legacy-88') && method === 'PATCH') {
      return new Response(JSON.stringify({ id: 'fld-legacy-88', trashed: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response('', { status: 404 });
  }) as typeof fetch;

  try {
    const createdFolderId = await ensureGroupAttendanceFolder('tok-admin', 'grp-legacy-88', 'LEGACY');
    assert.equal(createdFolderId, 'fld-legacy-88');

    const groupPatch = requests.find(
      (r) => r.method === 'PATCH' && r.url.includes('/upload/drive/v3/files/grp-legacy-88?uploadType=media')
    );
    assert.ok(groupPatch?.body?.includes('"attendanceFolderId":"fld-legacy-88"'));

    await trashDriveSpreadsheet('tok-admin', 'grp-legacy-88', { attendanceFolderId: createdFolderId });
    const deadline = Date.now() + 1500;
    while (
      Date.now() < deadline &&
      !requests.some((r) => r.method === 'PATCH' && r.url.endsWith('/drive/v3/files/fld-legacy-88'))
    ) {
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(
      requests.some((r) => r.method === 'PATCH' && r.url.endsWith('/drive/v3/files/grp-legacy-88')),
      true
    );
    assert.equal(
      requests.some((r) => r.method === 'PATCH' && r.url.endsWith('/drive/v3/files/fld-legacy-88')),
      true
    );
    void createGroupAttendanceFolder;
    void ensureGroupAttendanceFolder;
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



