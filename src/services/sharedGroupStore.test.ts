import test from 'node:test';
import assert from 'node:assert/strict';
import {
  fetchSharedGroupFromStore,
  markSharedGroupDeletedInStore,
  publishSharedGroupToStore,
  resetSharedGroupStoreCacheForTests,
} from './sharedGroupStore';
import type { AtrilRepertoireSnapshot } from '../types/repertoire';

const SAMPLE_GROUP_ID = '1GwlDvznRkgtLQgs1MzH-sJZu08MBHHkvZPH0gl_ZCgE';

test('publishSharedGroupToStore writes Zero-PII documents and fetchSharedGroupFromStore reconstructs active snapshot cleanly', async () => {
  const originalFetch = globalThis.fetch;
  const committedWrites: Array<Record<string, unknown>> = [];

  resetSharedGroupStoreCacheForTests();

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method || 'GET').toUpperCase();

    if (url.includes(':commit') && method === 'POST') {
      const body = JSON.parse(String(init?.body || '{}')) as {
        writes?: Array<Record<string, unknown>>;
      };
      committedWrites.push(...(body.writes || []));
      return new Response(JSON.stringify({ commitTime: '2026-12-05T12:00:00Z' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (url.includes(`/shared_groups/${SAMPLE_GROUP_ID}/meta/main`) && method === 'GET') {
      const metaWrite = committedWrites.find((w) =>
        String((w.update as { name?: string })?.name || '').endsWith('/meta/main')
      );
      if (!metaWrite) return new Response('', { status: 404 });
      return new Response(
        JSON.stringify({ fields: (metaWrite.update as { fields?: unknown }).fields }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (url.includes(`/shared_groups/${SAMPLE_GROUP_ID}:runQuery`) && method === 'POST') {
      const body = JSON.parse(String(init?.body || '{}')) as {
        structuredQuery?: { from?: Array<{ collectionId?: string }> };
      };
      const coll = body.structuredQuery?.from?.[0]?.collectionId;
      const matching = committedWrites
        .filter((w) =>
          String((w.update as { name?: string })?.name || '').includes(`/${coll}/`)
        )
        .map((w) => ({ document: w.update }));
      return new Response(JSON.stringify(matching), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    return new Response('', { status: 404 });
  }) as typeof fetch;

  try {
    const snap: AtrilRepertoireSnapshot = {
      songs: [
        {
          id: '1',
          orden: 1,
          titulo: 'CLAVELES',
          tonoOriginal: 'Am',
          modalidad: 'MENOR',
          genero: 'FOLCLORE',
          ritmo: 'CUECA',
          letraConAcordes: '[Am]Claveles',
          tonosCantantes: { JUAN: 'Bm' },
        },
      ],
      repertorios: {
        rep1: {
          id: 'rep1',
          nombre: 'SABADO',
          cantante: 'JUAN',
          canciones: ['1'],
          cantantesCanciones: { '1': 'JUAN' },
          colores: { '1': 'amber' },
        },
      },
      ritmosOrder: ['CUECA'],
      groupAccess: {
        ownerEmail: 'secret-admin@example.com',
        restrictedToMembers: false,
        members: [{ email: 'member@example.com', name: 'Socio' }],
        blockedEmails: ['blocked@example.com'],
        joinedDevices: [],
        blockedDevices: [
          {
            deviceId: 'DEV-BLK99',
            name: 'Bloqueado',
            joinedAt: '2026-12-01T00:00:00Z',
            lastSeenAt: '2026-12-01T00:00:00Z',
          },
        ],
      },
    };

    const ok = await publishSharedGroupToStore({
      groupId: SAMPLE_GROUP_ID,
      title: 'Grupo: Los Andes.json',
      snapshot: snap,
    });
    assert.equal(ok, true);

    const serializedAll = JSON.stringify(committedWrites);
    assert.equal(serializedAll.includes('secret-admin@example.com'), false);
    assert.equal(serializedAll.includes('member@example.com'), false);
    assert.equal(serializedAll.includes('blocked@example.com'), false);

    const fetched = await fetchSharedGroupFromStore(SAMPLE_GROUP_ID, { forceRefresh: true });
    assert.equal(fetched?.status, 'ACTIVE');
    if (fetched?.status === 'ACTIVE') {
      assert.equal(fetched.title, 'Grupo: Los Andes.json');
      assert.equal(fetched.snapshot.songs.length, 1);
      assert.equal(fetched.snapshot.songs[0].titulo, 'CLAVELES');
      assert.equal(fetched.snapshot.repertorios.rep1.nombre, 'SABADO');
      assert.equal(fetched.snapshot.groupAccess?.blockedDevices?.[0]?.deviceId, 'DEV-BLK99');
    }

    const delOk = await markSharedGroupDeletedInStore(SAMPLE_GROUP_ID);
    assert.equal(delOk, true);
    // Replace committed meta with latest DELETED write
    const lastMeta = committedWrites
      .slice()
      .reverse()
      .find((w) => String((w.update as { name?: string })?.name || '').endsWith('/meta/main'));
    committedWrites.length = 0;
    if (lastMeta) committedWrites.push(lastMeta);

    const deletedFetch = await fetchSharedGroupFromStore(SAMPLE_GROUP_ID, {
      forceRefresh: true,
    });
    assert.equal(deletedFetch?.status, 'DELETED');
  } finally {
    globalThis.fetch = originalFetch;
    resetSharedGroupStoreCacheForTests();
  }
});
