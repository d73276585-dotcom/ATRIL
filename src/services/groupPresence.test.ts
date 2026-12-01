import test from 'node:test';
import assert from 'node:assert/strict';
import {
  listGroupJoinsFromSharedStore,
  parseFirestoreDeviceDoc,
  partitionGroupPresenceRecords,
  registerGroupJoinInSharedStore,
  resetGroupPresenceCacheForTests,
  syncGroupDeviceStatusInSharedStore,
} from './groupPresence';

const VALID_SHEET_ID = '1GwlDvznRkgtLQgs1MzH-sJZu08MBHHkvZPH0gl_ZCgE';

test('parseFirestoreDeviceDoc and partitionGroupPresenceRecords deduplicate by deviceId and separate blocked entries', () => {
  const rec1 = parseFirestoreDeviceDoc({
    fields: {
      groupId: { stringValue: VALID_SHEET_ID },
      deviceId: { stringValue: 'dev-1' },
      name: { stringValue: 'Mateo' },
      status: { stringValue: 'ACTIVE' },
      joinedAt: { timestampValue: '2026-12-01T00:00:00Z' },
      lastSeenAt: { timestampValue: '2026-12-01T00:01:00Z' },
      updatedAt: { timestampValue: '2026-12-01T00:01:00Z' },
    },
  });
  const rec1Newer = parseFirestoreDeviceDoc({
    fields: {
      groupId: { stringValue: VALID_SHEET_ID },
      deviceId: { stringValue: 'DEV-1' },
      name: { stringValue: 'Mateo Piano' },
      status: { stringValue: 'ACTIVE' },
      joinedAt: { timestampValue: '2026-12-01T00:00:00Z' },
      lastSeenAt: { timestampValue: '2026-12-01T00:05:00Z' },
      updatedAt: { timestampValue: '2026-12-01T00:05:00Z' },
    },
  });
  const recBlocked = parseFirestoreDeviceDoc({
    fields: {
      groupId: { stringValue: VALID_SHEET_ID },
      deviceId: { stringValue: 'DEV-2' },
      name: { stringValue: 'Ex Integrante' },
      status: { stringValue: 'BLOCKED' },
      joinedAt: { timestampValue: '2026-12-01T00:00:00Z' },
      lastSeenAt: { timestampValue: '2026-12-01T00:03:00Z' },
      updatedAt: { timestampValue: '2026-12-01T00:03:00Z' },
    },
  });

  assert.ok(rec1 && rec1Newer && recBlocked);
  const partitioned = partitionGroupPresenceRecords([rec1, rec1Newer, recBlocked]);
  assert.equal(partitioned.joinedDevices.length, 1);
  assert.equal(partitioned.joinedDevices[0].deviceId, 'DEV-1');
  assert.equal(partitioned.joinedDevices[0].name, 'Mateo Piano');
  assert.equal(partitioned.blockedDevices.length, 1);
  assert.equal(partitioned.blockedDevices[0].deviceId, 'DEV-2');
});

test('registerGroupJoinInSharedStore creates once, updates name on re-entry without duplicating, respects BLOCKED, and never calls script.google.com', async () => {
  const originalFetch = globalThis.fetch;
  resetGroupPresenceCacheForTests();

  const docs = new Map<
    string,
    {
      groupId: string;
      deviceId: string;
      name: string;
      status: 'ACTIVE' | 'BLOCKED';
      joinedAt: string;
      lastSeenAt: string;
      updatedAt: string;
    }
  >();
  let queryCalls = 0;
  let calledAppsScript = false;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('script.google.com')) {
      calledAppsScript = true;
      return new Response('', { status: 500 });
    }

    const method = (init?.method || 'GET').toUpperCase();
    if (method === 'GET' && url.includes('/documents/group_presence/')) {
      const match = url.match(/\/devices\/([^/?]+)/);
      const devId = decodeURIComponent(match?.[1] || '');
      const rec = docs.get(devId);
      if (!rec) {
        return new Response(JSON.stringify({ error: { code: 404 } }), { status: 404 });
      }
      return new Response(
        JSON.stringify({
          fields: {
            groupId: { stringValue: rec.groupId },
            deviceId: { stringValue: rec.deviceId },
            name: { stringValue: rec.name },
            status: { stringValue: rec.status },
            joinedAt: { timestampValue: rec.joinedAt },
            lastSeenAt: { timestampValue: rec.lastSeenAt },
            updatedAt: { timestampValue: rec.updatedAt },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (method === 'POST' && url.includes(':commit')) {
      const body = JSON.parse(String(init?.body || '{}')) as {
        writes: Array<{
          update: {
            name: string;
            fields: Record<string, { stringValue?: string }>;
          };
          currentDocument?: { exists?: boolean };
        }>;
      };
      const w = body.writes[0];
      const devId = w.update.name.split('/').pop() || '';
      const existing = docs.get(devId);
      const nowIso = new Date().toISOString();

      if (w.currentDocument?.exists === false) {
        if (existing) {
          return new Response(JSON.stringify({ error: { code: 409 } }), { status: 409 });
        }
        docs.set(devId, {
          groupId: w.update.fields.groupId?.stringValue || VALID_SHEET_ID,
          deviceId: devId,
          name: w.update.fields.name?.stringValue || 'Integrante',
          status: (w.update.fields.status?.stringValue as 'ACTIVE' | 'BLOCKED') || 'ACTIVE',
          joinedAt: '2026-12-01T00:00:00Z',
          lastSeenAt: nowIso,
          updatedAt: nowIso,
        });
      } else {
        if (!existing) {
          return new Response(JSON.stringify({ error: { code: 404 } }), { status: 404 });
        }
        if (existing.status === 'BLOCKED' && !w.update.fields.status) {
          return new Response(JSON.stringify({ error: { code: 403 } }), { status: 403 });
        }
        docs.set(devId, {
          ...existing,
          name: w.update.fields.name?.stringValue ?? existing.name,
          status:
            (w.update.fields.status?.stringValue as 'ACTIVE' | 'BLOCKED') ?? existing.status,
          lastSeenAt: nowIso,
          updatedAt: nowIso,
        });
      }
      return new Response(JSON.stringify({ commitTime: nowIso }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (method === 'POST' && url.includes(':runQuery')) {
      queryCalls += 1;
      const rows = Array.from(docs.values()).map((rec) => ({
        document: {
          fields: {
            groupId: { stringValue: rec.groupId },
            deviceId: { stringValue: rec.deviceId },
            name: { stringValue: rec.name },
            status: { stringValue: rec.status },
            joinedAt: { timestampValue: rec.joinedAt },
            lastSeenAt: { timestampValue: rec.lastSeenAt },
            updatedAt: { timestampValue: rec.updatedAt },
          },
        },
      }));
      return new Response(JSON.stringify(rows), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    return new Response('', { status: 404 });
  }) as typeof fetch;

  try {
    // 1. First join creates doc
    const first = await registerGroupJoinInSharedStore({
      spreadsheetId: VALID_SHEET_ID,
      deviceId: 'dev-mem-1',
      name: 'Carlos',
    });
    assert.equal(first.ok, true);
    assert.equal(first.allowed, true);
    assert.equal(first.entry?.deviceId, 'DEV-MEM-1');
    assert.equal(first.entry?.name, 'Carlos');
    assert.equal(docs.size, 1);

    // 2. Same deviceId re-enters with new name -> updates without duplicating and preserves joinedAt
    const second = await registerGroupJoinInSharedStore({
      spreadsheetId: VALID_SHEET_ID,
      deviceId: 'DEV-MEM-1',
      name: 'Carlos Guitarra',
    });
    assert.equal(second.ok, true);
    assert.equal(second.entry?.name, 'Carlos Guitarra');
    assert.equal(second.entry?.joinedAt, '2026-12-01T00:00:00Z');
    assert.equal(docs.size, 1);

    // 3. Creator lists members with parallel call deduplication
    queryCalls = 0;
    const [l1, l2] = await Promise.all([
      listGroupJoinsFromSharedStore(VALID_SHEET_ID, { forceRefresh: true }),
      listGroupJoinsFromSharedStore(VALID_SHEET_ID, { forceRefresh: true }),
    ]);
    assert.equal(queryCalls, 1);
    assert.equal(l1?.joinedDevices.length, 1);
    assert.equal(l2?.joinedDevices[0].name, 'Carlos Guitarra');

    // 4. Creator blocks device -> status flips to BLOCKED and re-join is denied
    const blockedOk = await syncGroupDeviceStatusInSharedStore({
      spreadsheetId: VALID_SHEET_ID,
      deviceId: 'DEV-MEM-1',
      name: 'Carlos Guitarra',
      status: 'BLOCKED',
    });
    assert.equal(blockedOk, true);

    const blockedAttempt = await registerGroupJoinInSharedStore({
      spreadsheetId: VALID_SHEET_ID,
      deviceId: 'DEV-MEM-1',
      name: 'Carlos Intento',
    });
    assert.equal(blockedAttempt.allowed, false);
    assert.equal(blockedAttempt.blocked, true);

    const afterBlockList = await listGroupJoinsFromSharedStore(VALID_SHEET_ID, {
      forceRefresh: true,
    });
    assert.equal(afterBlockList?.joinedDevices.length, 0);
    assert.equal(afterBlockList?.blockedDevices.length, 1);
    assert.equal(calledAppsScript, false);
  } finally {
    globalThis.fetch = originalFetch;
    resetGroupPresenceCacheForTests();
  }
});
