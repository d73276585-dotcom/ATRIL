import type { RepertoriosMap, Song } from '../types/repertoire';

export const DEFAULT_RITMOS_ORDER: string[] = [];

export const DEFAULT_REPERTOIRES: RepertoriosMap = {};

export const SEED_SONGS: Song[] = [
  {
    id: '1',
    orden: 1,
    titulo: 'CANCIÓN DE MUESTRA',
    tonoOriginal: 'C',
    modalidad: 'MAYOR',
    genero: 'GENERAL',
    ritmo: 'MUESTRA',
    tonosCantantes: {},
    letraConAcordes: `<b><font color="#fbbf24">EJEMPLO</font></b>
C              G        Am       F
Esta es una canción de muestra para probar el atril`,
  },
];

export function cloneDefaultRepertoires(): RepertoriosMap {
  const out: RepertoriosMap = {};
  Object.entries(DEFAULT_REPERTOIRES).forEach(([k, v]) => {
    out[k] = {
      ...v,
      canciones: [...v.canciones],
      cantantesCanciones: { ...v.cantantesCanciones },
      colores: { ...v.colores },
    };
  });
  return out;
}
