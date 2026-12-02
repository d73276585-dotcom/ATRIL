import type { RepertoireItem, RepertoriosMap, Song } from '../types/repertoire';
import {
  DEFAULT_SUPPORT_PHONE_DIGITS,
  getCachedSupportPhone,
  normalizeSupportPhoneDigits,
} from './supportConfig';

export const ADMIN_WHATSAPP_NUMBER = DEFAULT_SUPPORT_PHONE_DIGITS;

export function buildWhatsAppActivationUrl(
  deviceCode: string,
  userEmail?: string | null,
  supportPhone?: string | null
): string {
  const cleanCode = deviceCode.trim();
  const cleanEmail = (userEmail || '').trim().toLowerCase();
  const targetDigits =
    normalizeSupportPhoneDigits(supportPhone) ?? getCachedSupportPhone().digits;
  const message = cleanEmail
    ? `Hola, solicito activar mi dispositivo en Atril. Correo: ${cleanEmail} | Mi código es: ${cleanCode}`
    : `Hola, solicito activar mi dispositivo en Atril. Mi código es: ${cleanCode}`;
  return `https://wa.me/${targetDigits}?text=${encodeURIComponent(message)}`;
}

export function getNextSongCorrelativeMeta(songs: Song[]): {
  nextId: string;
  nextOrden: number;
} {
  let maxId = 0;
  let maxOrden = 0;
  for (const s of songs) {
    const numId = parseInt(String(s.id), 10);
    if (!Number.isNaN(numId) && numId > maxId) {
      maxId = numId;
    }
    const ordenVal =
      typeof s.orden === 'number' && Number.isFinite(s.orden) ? s.orden : numId;
    if (!Number.isNaN(ordenVal) && ordenVal > maxOrden) {
      maxOrden = ordenVal;
    }
  }
  return {
    nextId: String(maxId + 1),
    nextOrden: maxOrden + 1,
  };
}

export function sortSongsCorrelative(songs: Song[]): Song[] {
  return [...songs].sort((a, b) => {
    const ordenA = typeof a.orden === 'number' && Number.isFinite(a.orden) ? a.orden : Number.MAX_SAFE_INTEGER;
    const ordenB = typeof b.orden === 'number' && Number.isFinite(b.orden) ? b.orden : Number.MAX_SAFE_INTEGER;
    if (ordenA !== ordenB) return ordenA - ordenB;

    const idA = parseInt(String(a.id), 10);
    const idB = parseInt(String(b.id), 10);
    if (!Number.isNaN(idA) && !Number.isNaN(idB) && idA !== idB) {
      return idA - idB;
    }
    return String(a.id).localeCompare(String(b.id));
  });
}

export function getNextRepertoireMeta(repertorios: RepertoriosMap): {
  nextNum: number;
  nextKey: string;
  defaultName: string;
} {
  const existingNums = Object.keys(repertorios).map(
    (k) => parseInt(k.replace(/\D+/g, ''), 10) || 0
  );
  const nextNum = Math.max(0, ...existingNums) + 1;
  return {
    nextNum,
    nextKey: `rep${nextNum}`,
    defaultName: `REPERTORIO ${nextNum}`,
  };
}

export function sortRepertoireEntries(
  repertorios: RepertoriosMap
): Array<[string, RepertoireItem]> {
  return Object.entries(repertorios).sort((a, b) => {
    const numA = parseInt(a[0].replace(/\D+/g, ''), 10) || Number.MAX_SAFE_INTEGER;
    const numB = parseInt(b[0].replace(/\D+/g, ''), 10) || Number.MAX_SAFE_INTEGER;
    if (numA !== numB) return numA - numB;
    return a[0].localeCompare(b[0]);
  });
}

export function collectActiveSingers(
  songs: Song[],
  repertorios: RepertoriosMap
): string[] {
  const seen = new Set<string>();
  const ordered: string[] = [];
  const push = (raw: string | undefined) => {
    const clean = (raw || '').trim().toUpperCase();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      ordered.push(clean);
    }
  };

  for (const song of sortSongsCorrelative(songs)) {
    for (const singer of Object.keys(song.tonosCantantes || {})) {
      push(singer);
    }
  }
  for (const [, rep] of sortRepertoireEntries(repertorios)) {
    push(rep.cantante);
    for (const singer of Object.values(rep.cantantesCanciones || {})) {
      push(singer);
    }
  }
  return ordered;
}

export function mergeCorrelativeSingersOrder(
  prevOrder: string[],
  songs: Song[],
  repertorios: RepertoriosMap,
  newlyAddedSinger?: string
): string[] {
  const activeOrdered = collectActiveSingers(songs, repertorios);
  const activeSet = new Set(activeOrdered);
  const next: string[] = [];
  const seen = new Set<string>();

  for (const raw of prevOrder) {
    const clean = (raw || '').trim().toUpperCase();
    if (clean && activeSet.has(clean) && !seen.has(clean)) {
      seen.add(clean);
      next.push(clean);
    }
  }

  for (const singer of activeOrdered) {
    if (!seen.has(singer)) {
      seen.add(singer);
      next.push(singer);
    }
  }

  if (newlyAddedSinger) {
    const cleanNew = newlyAddedSinger.trim().toUpperCase();
    if (cleanNew && !seen.has(cleanNew)) {
      seen.add(cleanNew);
      next.push(cleanNew);
    }
  }

  return next;
}

export function orderSongSingerKeys(
  tonosCantantes: Record<string, string> | undefined,
  singersOrder: string[]
): Array<{ cantante: string; tono: string }> {
  const map = tonosCantantes || {};
  const entries = Object.entries(map).map(([cantante, tono]) => ({
    cantante: cantante.toUpperCase(),
    tono,
  }));
  const orderMap = new Map<string, number>();
  singersOrder.forEach((s, idx) => orderMap.set(s.toUpperCase(), idx));

  return entries.sort((a, b) => {
    const idxA = orderMap.get(a.cantante);
    const idxB = orderMap.get(b.cantante);
    if (idxA !== undefined && idxB !== undefined) return idxA - idxB;
    if (idxA !== undefined) return -1;
    if (idxB !== undefined) return 1;
    return 0;
  });
}

export function clearSingersFromWorkspaceSnapshot(params: {
  songs: Song[];
  repertorios: RepertoriosMap;
}): { songs: Song[]; repertorios: RepertoriosMap } {
  const nextSongs = params.songs.map((s) => ({
    ...s,
    tonosCantantes: {},
  }));

  const nextRepertorios: RepertoriosMap = {};
  for (const [repId, rep] of Object.entries(params.repertorios)) {
    nextRepertorios[repId] = {
      ...rep,
      cantante: '',
      cantantesCanciones: {},
    };
  }

  return {
    songs: nextSongs,
    repertorios: nextRepertorios,
  };
}

export function removeSingerFromWorkspaceSnapshot(params: {
  songs: Song[];
  repertorios: RepertoriosMap;
  singerName: string;
}): { songs: Song[]; repertorios: RepertoriosMap } {
  const target = params.singerName.trim().toUpperCase();
  if (!target) {
    return { songs: params.songs, repertorios: params.repertorios };
  }

  const nextSongs = params.songs.map((song) => {
    const nextTonos: Record<string, string> = {};
    for (const [cantante, tono] of Object.entries(song.tonosCantantes || {})) {
      if (cantante.trim().toUpperCase() !== target) {
        nextTonos[cantante] = tono;
      }
    }
    return {
      ...song,
      tonosCantantes: nextTonos,
    };
  });

  const nextRepertorios: RepertoriosMap = {};
  for (const [repId, rep] of Object.entries(params.repertorios)) {
    const nextCantantesCanciones: Record<string, string> = {};
    for (const [songId, assignedSinger] of Object.entries(rep.cantantesCanciones || {})) {
      if ((assignedSinger || '').trim().toUpperCase() !== target) {
        nextCantantesCanciones[songId] = assignedSinger;
      }
    }
    const nextMainSinger =
      (rep.cantante || '').trim().toUpperCase() === target ? '' : rep.cantante;

    nextRepertorios[repId] = {
      ...rep,
      cantante: nextMainSinger,
      cantantesCanciones: nextCantantesCanciones,
    };
  }

  return {
    songs: nextSongs,
    repertorios: nextRepertorios,
  };
}
