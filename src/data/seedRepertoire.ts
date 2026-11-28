import type { RepertoriosMap, Song } from '../types/repertoire';

export const DEFAULT_RITMOS_ORDER: string[] = [
  'CUECA',
  'HUAYÑO',
  'MORENADA',
  'ANDINO',
  'ZAMBA',
  'ALABANZA',
  'ADORACION',
];

export const DEFAULT_REPERTOIRES: RepertoriosMap = {
  rep1: {
    id: 'rep1',
    nombre: 'SABADO',
    cantante: '',
    canciones: ['30', '31', '1', '2'],
    cantantesCanciones: { '30': 'MARIA', '1': 'GONZALO' },
    colores: { '30': 'bg-emerald-950/70 border-emerald-600/80 text-white shadow-emerald-900/20' },
  },
  rep2: {
    id: 'rep2',
    nombre: 'KOLLAS',
    cantante: 'GONZALO',
    canciones: ['1', '30'],
    cantantesCanciones: {},
    colores: {},
  },
  rep3: {
    id: 'rep3',
    nombre: 'MARIA',
    cantante: 'MARIA',
    canciones: ['2', '31'],
    cantantesCanciones: {},
    colores: {},
  },
  rep4: {
    id: 'rep4',
    nombre: 'REPERTORIO 4',
    cantante: '',
    canciones: [],
    cantantesCanciones: {},
    colores: {},
  },
  rep5: {
    id: 'rep5',
    nombre: 'REPERTORIO 5',
    cantante: '',
    canciones: [],
    cantantesCanciones: {},
    colores: {},
  },
  rep6: {
    id: 'rep6',
    nombre: 'REPERTORIO 6',
    cantante: '',
    canciones: [],
    cantantesCanciones: {},
    colores: {},
  },
};

export const SEED_SONGS: Song[] = [
  {
    id: '30',
    orden: 1,
    titulo: 'MIX PAYAS',
    tonoOriginal: 'E',
    modalidad: 'MENOR',
    genero: 'FOLCLORE',
    ritmo: 'HUAYÑO',
    tonosCantantes: {
      MARIA: 'G',
      GONZALO: 'E',
    },
    letraConAcordes: `<b><font color="#fbbf24">INTRO</font></b>
Em          G         D         G
Sauce sabes querer, sauce sabes amar
     A       G        B7        Em
Tan solo sabes querer, para des abandonar
Em         G          D         G
Dentro de mi pecho, tengo una jaulita
     A       G        B7     Em
Donde te he criado, mal agradecida
  C
Ahí porque me haces sufrir, implorando tu querer
  D                 G     B7        Em
//Si después vas a llorar, viéndome con otra//bis

<b><font color="#fbbf24">Melodía-instrumental</font></b>
Em              G              D           G
//Todos quieren hacer leña de un árbol, que esta caído//bis
      A         G             B7           Em
//Apuesto que no se atreven de un árbol, que esta florido// bis`,
  },
  {
    id: '31',
    orden: 2,
    titulo: 'PATITO',
    tonoOriginal: 'A',
    modalidad: 'MENOR',
    genero: 'FOLCLORE',
    ritmo: 'HUAYÑO',
    tonosCantantes: {
      MARIA: 'C',
      GONZALO: 'A',
    },
    letraConAcordes: `<b><font color="#fbbf24">INTRO</font></b>
Am          C         G         C
Patito de la laguna, no te vayas a olvidar
    Dm          Am          E7        Am
Que en la orilla de tus aguas yo aprendí a cantar

<b><font color="#fbbf24">CORO</font></b>
    C             G            C
//Ay patito, patito de mi querer//bis
    Dm          Am          E7        Am
//No me dejes solito al amanecer//bis`,
  },
  {
    id: '1',
    orden: 3,
    titulo: 'CONDOR KHANKI',
    tonoOriginal: 'G',
    modalidad: 'MENOR',
    genero: 'FOLCLORE',
    ritmo: 'ANDINO',
    tonosCantantes: {
      GONZALO: 'E',
    },
    letraConAcordes: `<b><font color="#fbbf24">INTRO</font></b>
Gm   Bb   F   Bb
Gm   D7   Gm

Gm               Bb        F        Bb
Cóndor que vuelas alto por la cordillera
Cm               Gm        D7       Gm
Lleva mi canto libre a mi tierra entera`,
  },
  {
    id: '8',
    orden: 4,
    titulo: 'INDIO',
    tonoOriginal: 'E',
    modalidad: 'MENOR',
    genero: 'FOLCLORE',
    ritmo: 'ANDINO',
    tonosCantantes: {
      GONZALO: 'D',
    },
    letraConAcordes: `<b><font color="#34d399">INTRO</font></b>
Em   G   D   Em
Em   B7  Em

Em             G        D          Em
Caminando en silencio por el altiplano
C               G       B7         Em
Cantan los vientos viejos de mis hermanos`,
  },
  {
    id: '22',
    orden: 5,
    titulo: 'CLAVELES ROJOS',
    tonoOriginal: 'E',
    modalidad: 'MENOR',
    genero: 'FOLCLORE',
    ritmo: 'CUECA',
    tonosCantantes: {
      BENJAMIN: 'A',
    },
    letraConAcordes: `<b><font color="#fbbf24">INTRO</font></b>
Em   B7   Em   E7   Am   Em   B7   Em

Em                     B7             Em
Claveles rojos me diste una tarde de abril
E7                 Am      B7          Em
Y entre sus pétalos suaves juraste volver a mí`,
  },
  {
    id: '2',
    orden: 6,
    titulo: 'MERCEDITAS',
    tonoOriginal: 'E',
    modalidad: 'MENOR',
    genero: 'INTERNACIONAL',
    ritmo: 'ZAMBA',
    tonosCantantes: {
      MARIA: 'G',
    },
    letraConAcordes: `<b><font color="#fbbf24">INTRO</font></b>
Em   Am   D7   G   B7   Em

Em               B7                 Em
Qué dulce encanto tienen mis recuerdos, Merceditas
E7               Am         D7        G
Aromada florecita, amor mío de una vez`,
  },
  {
    id: '6',
    orden: 7,
    titulo: 'ZAMBA DE MI ESPERANZA',
    tonoOriginal: 'B',
    modalidad: 'MAYOR',
    genero: 'INTERNACIONAL',
    ritmo: 'ZAMBA',
    tonosCantantes: {},
    letraConAcordes: `<b><font color="#fbbf24">INTRO</font></b>
B    F#7    B    E    F#7    B

B                    F#7                  B
Zamba de mi esperanza amanecida como un querer
E                  B            F#7           B
Sueño, sueño del alma que a veces muere sin florecer`,
  },
  {
    id: '101',
    orden: 8,
    titulo: 'SUBLIME GRACIA',
    tonoOriginal: 'C',
    modalidad: 'MAYOR',
    genero: 'RELIGIOSO',
    ritmo: 'ADORACION',
    tonosCantantes: {
      MARIA: 'D',
    },
    letraConAcordes: `<b><font color="#fbbf24">VERSO 1</font></b>
C                  F       C
Sublime gracia del Señor
                    G
Que a un pecador salvó
C                F     C
Fui ciego mas hoy veo yo
Am        G      C
Perdido y Él me halló`,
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
