import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildWhatsAppActivationUrl,
  clearSingersFromWorkspaceSnapshot,
  removeSingerFromWorkspaceSnapshot,
  getNextRepertoireMeta,
  getNextSongCorrelativeMeta,
  mergeCorrelativeSingersOrder,
  orderSongSingerKeys,
  sortRepertoireEntries,
  sortSongsCorrelative,
} from './correlativeOrder';
import type { RepertoriosMap, Song } from '../types/repertoire';

function makeSong(id: string, orden: number, tonosCantantes: Record<string, string> = {}): Song {
  return {
    id,
    orden,
    titulo: `CANCIÓN ${id}`,
    tonoOriginal: 'C',
    modalidad: 'MAYOR',
    genero: 'GENERAL',
    ritmo: 'MUESTRA',
    letraConAcordes: '',
    tonosCantantes,
  };
}

test('buildWhatsAppActivationUrl targets +591 64117161 by default, honors dynamic supportPhone, and omits user email', () => {
  const url = buildWhatsAppActivationUrl('ATR-ABC123-XYZ9-12');
  assert.ok(url.startsWith('https://wa.me/59164117161?text='));
  const decoded = decodeURIComponent(url.split('?text=')[1]);
  assert.ok(decoded.includes('ATR-ABC123-XYZ9-12'));
  assert.ok(decoded.includes('Atril'));
  assert.equal(decoded.includes('Correo:'), false);

  const dynamicUrl = buildWhatsAppActivationUrl(
    'ATR-ABC123-XYZ9-12',
    'user@example.com',
    '+591 77788899'
  );
  assert.ok(dynamicUrl.startsWith('https://wa.me/59177788899?text='));
  const dynamicDecoded = decodeURIComponent(dynamicUrl.split('?text=')[1]);
  assert.ok(dynamicDecoded.includes('ATR-ABC123-XYZ9-12'));
  assert.equal(dynamicDecoded.includes('user@example.com'), false);
  assert.equal(dynamicDecoded.includes('Correo:'), false);
});

test('getNextSongCorrelativeMeta assigns sequential 1, 2, 3 IDs and orden', () => {
  assert.deepEqual(getNextSongCorrelativeMeta([]), { nextId: '1', nextOrden: 1 });
  const songs = [makeSong('1', 1)];
  assert.deepEqual(getNextSongCorrelativeMeta(songs), { nextId: '2', nextOrden: 2 });
  songs.push(makeSong('2', 2));
  assert.deepEqual(getNextSongCorrelativeMeta(songs), { nextId: '3', nextOrden: 3 });

  // Deleting song 2 still produces strictly monotonic next ID/orden instead of colliding with 3
  const afterDelete = [makeSong('1', 1), makeSong('3', 3)];
  assert.deepEqual(getNextSongCorrelativeMeta(afterDelete), { nextId: '4', nextOrden: 4 });
});

test('sortSongsCorrelative keeps songs ordered 1, 2, 3... by orden then numeric id', () => {
  const unsorted = [makeSong('10', 10), makeSong('2', 2), makeSong('1', 1), makeSong('3', 3)];
  const sorted = sortSongsCorrelative(unsorted);
  assert.deepEqual(
    sorted.map((s) => s.id),
    ['1', '2', '3', '10']
  );
});

test('getNextRepertoireMeta starts at rep1 when empty and increments 1, 2, 3...', () => {
  const empty: RepertoriosMap = {};
  assert.deepEqual(getNextRepertoireMeta(empty), {
    nextNum: 1,
    nextKey: 'rep1',
    defaultName: 'REPERTORIO 1',
  });

  const reps: RepertoriosMap = {
    rep1: {
      id: 'rep1',
      nombre: 'REPERTORIO 1',
      cantante: '',
      canciones: [],
      cantantesCanciones: {},
      colores: {},
    },
    rep2: {
      id: 'rep2',
      nombre: 'REPERTORIO 2',
      cantante: '',
      canciones: [],
      cantantesCanciones: {},
      colores: {},
    },
  };
  assert.deepEqual(getNextRepertoireMeta(reps), {
    nextNum: 3,
    nextKey: 'rep3',
    defaultName: 'REPERTORIO 3',
  });
});

test('sortRepertoireEntries orders rep1, rep2, ..., rep10 numerically', () => {
  const reps: RepertoriosMap = {
    rep10: { id: 'rep10', nombre: 'DÉCIMO', cantante: '', canciones: [], cantantesCanciones: {}, colores: {} },
    rep2: { id: 'rep2', nombre: 'SEGUNDO', cantante: '', canciones: [], cantantesCanciones: {}, colores: {} },
    rep1: { id: 'rep1', nombre: 'PRIMERO', cantante: '', canciones: [], cantantesCanciones: {}, colores: {} },
  };
  assert.deepEqual(
    sortRepertoireEntries(reps).map(([k]) => k),
    ['rep1', 'rep2', 'rep10']
  );
});

test('mergeCorrelativeSingersOrder preserves insertion sequence instead of alphabetical sort', () => {
  let order: string[] = [];
  const song1 = makeSong('1', 1, { ZULEMA: 'G' });
  order = mergeCorrelativeSingersOrder(order, [song1], {}, 'ZULEMA');
  assert.deepEqual(order, ['ZULEMA']);

  song1.tonosCantantes.ALBERTO = 'A';
  order = mergeCorrelativeSingersOrder(order, [song1], {}, 'ALBERTO');
  assert.deepEqual(order, ['ZULEMA', 'ALBERTO']);

  song1.tonosCantantes.CARLOS = 'C';
  order = mergeCorrelativeSingersOrder(order, [song1], {}, 'CARLOS');
  assert.deepEqual(order, ['ZULEMA', 'ALBERTO', 'CARLOS']);

  const orderedEntries = orderSongSingerKeys(
    { CARLOS: 'C', ALBERTO: 'A', ZULEMA: 'G' },
    order
  );
  assert.deepEqual(
    orderedEntries.map((e) => e.cantante),
    ['ZULEMA', 'ALBERTO', 'CARLOS']
  );
});

test('clearSingersFromWorkspaceSnapshot clears all singer keys and repertoires only inside target snapshot', () => {
  const originalSongs: Song[] = [
    makeSong('1', 1, { JUAN: 'D', MARIA: 'F' }),
    makeSong('2', 2, { PEDRO: 'G' }),
  ];
  const originalReps: RepertoriosMap = {
    rep1: {
      id: 'rep1',
      nombre: 'ENSAYO 1',
      cantante: 'JUAN',
      canciones: ['1', '2'],
      cantantesCanciones: { '1': 'MARIA', '2': 'PEDRO' },
      colores: { '1': 'bg-blue-500' },
    },
  };

  const cleared = clearSingersFromWorkspaceSnapshot({
    songs: originalSongs,
    repertorios: originalReps,
  });

  assert.deepEqual(cleared.songs[0].tonosCantantes, {});
  assert.deepEqual(cleared.songs[1].tonosCantantes, {});
  assert.equal(cleared.songs[0].titulo, 'CANCIÓN 1');
  assert.equal(cleared.repertorios.rep1.cantante, '');
  assert.deepEqual(cleared.repertorios.rep1.cantantesCanciones, {});
  assert.deepEqual(cleared.repertorios.rep1.canciones, ['1', '2']);
  assert.deepEqual(cleared.repertorios.rep1.colores, { '1': 'bg-blue-500' });

  // Original references (e.g. from another cached group) remain untouched
  assert.deepEqual(originalSongs[0].tonosCantantes, { JUAN: 'D', MARIA: 'F' });
  assert.equal(originalReps.rep1.cantante, 'JUAN');
});

test('removeSingerFromWorkspaceSnapshot removes only the specified singer inside the target snapshot', () => {
  const originalSongs: Song[] = [
    makeSong('1', 1, { JUAN: 'D', MARIA: 'F' }),
    makeSong('2', 2, { JUAN: 'A', PEDRO: 'G' }),
  ];
  const originalReps: RepertoriosMap = {
    rep1: {
      id: 'rep1',
      nombre: 'ENSAYO 1',
      cantante: 'JUAN',
      canciones: ['1', '2'],
      cantantesCanciones: { '1': 'JUAN', '2': 'PEDRO' },
      colores: { '1': 'bg-blue-500' },
    },
    rep2: {
      id: 'rep2',
      nombre: 'ENSAYO 2',
      cantante: 'MARIA',
      canciones: ['1'],
      cantantesCanciones: { '1': 'MARIA' },
      colores: {},
    },
  };

  const updated = removeSingerFromWorkspaceSnapshot({
    songs: originalSongs,
    repertorios: originalReps,
    singerName: 'JUAN',
  });

  assert.deepEqual(updated.songs[0].tonosCantantes, { MARIA: 'F' });
  assert.deepEqual(updated.songs[1].tonosCantantes, { PEDRO: 'G' });
  assert.equal(updated.songs[0].titulo, 'CANCIÓN 1');
  assert.equal(updated.repertorios.rep1.cantante, '');
  assert.deepEqual(updated.repertorios.rep1.cantantesCanciones, { '2': 'PEDRO' });
  assert.equal(updated.repertorios.rep2.cantante, 'MARIA');
  assert.deepEqual(updated.repertorios.rep2.cantantesCanciones, { '1': 'MARIA' });

  // Original snapshot references (e.g. other tab/group) remain untouched
  assert.deepEqual(originalSongs[0].tonosCantantes, { JUAN: 'D', MARIA: 'F' });
  assert.equal(originalReps.rep1.cantante, 'JUAN');
});

