import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildRenderedChordChartLines,
  calcularSemitonos,
  cleanHtmlForStorage,
  computeMaxFitFontSize,
  getThemeAdaptiveTextColor,
  isChord,
  isStructureToken,
  measureMaxFitFontSize,
  normalizeKey,
  sanitizeHtmlForEditorDisplay,
  translateChord,
  transponerAcorde,
} from './chords';

test('translates between English and Spanish nomenclature', () => {
  assert.equal(translateChord('C', true), 'DO');
  assert.equal(translateChord('F#', true), 'FA#');
  assert.equal(translateChord('SOL', false), 'G');
  assert.equal(normalizeKey('SOL'), 'G');
  assert.equal(normalizeKey('Bb'), 'A#');
  assert.equal(normalizeKey('Em'), 'E');
  assert.equal(normalizeKey('MIm'), 'E');
  assert.equal(normalizeKey('F#m'), 'F#');
  assert.equal(normalizeKey('Bm'), 'B');
});

test('transposes chords accurately across semitones, Spanish chords, and slash bass notes', () => {
  assert.equal(transponerAcorde('Em', 2, false), 'F#m');
  assert.equal(transponerAcorde('Em', 2, true), 'FA#m');
  assert.equal(transponerAcorde('SOL7', 2, false), 'A7');
  assert.equal(transponerAcorde('G/B', 1, false), 'G#/C');
});

test('calculates shortest semitone distance between keys', () => {
  assert.equal(calcularSemitonos('E', 'G'), 3);
  assert.equal(calcularSemitonos('C', 'B'), -1);
});

test('distinguishes chord tokens and structure headers from lyric words', () => {
  assert.equal(isChord('Em'), true);
  assert.equal(isChord('B7'), true);
  assert.equal(isChord('SOLm7'), true);
  assert.equal(isChord('Sauce'), false);
  assert.equal(isChord('CORO'), false);
  assert.equal(isStructureToken('INTRO'), true);
  assert.equal(isStructureToken('Sauce'), false);
});

test('detects free-form chord lines without brackets and hides them when showChords is false', () => {
  const chart = [
    '<b><font color="#fbbf24">INTRO</font></b>',
    'Em      G       D       G',
    'Sauce sabes querer, sauce sabes amar',
  ].join('\n');

  const withChords = buildRenderedChordChartLines(chart, 2, false, true);
  assert.equal(withChords.length, 3);
  assert.equal(withChords[0][0].text, 'INTRO');
  assert.equal(withChords[0][0].bold, true);
  assert.equal(withChords[0][0].color, '#fbbf24');

  const chordTexts = withChords[1].filter((s) => s.isChord).map((s) => s.text);
  assert.deepEqual(chordTexts, ['F#m', 'A', 'E', 'A']);

  const withoutChords = buildRenderedChordChartLines(chart, 2, false, false);
  assert.equal(withoutChords.length, 2);
  assert.equal(withoutChords[1].map((s) => s.text).join(''), 'Sauce sabes querer, sauce sabes amar');
});

test('strips unsafe scripts and event attributes while preserving bold and font colors', () => {
  const malicious = '<script>alert(1)</script><b><font color="#fbbf24">INTRO</font></b><img src=x onerror=alert(2)>';
  const stored = cleanHtmlForStorage(malicious);
  assert.equal(stored.includes('<script'), false);
  assert.equal(stored.includes('alert('), false);
  assert.equal(stored.includes('onerror'), false);
  assert.equal(stored, '<font color="#fbbf24"><b>INTRO</b></font>');
});

test('computes max fit font size constrained by longest stanza line inside container width', () => {
  const lines = ['INTRO', 'Esta es una linea larga de cuarenta y cinco caracteres'];
  const mobileMax = computeMaxFitFontSize(360, lines, 7, 35);
  assert.equal(mobileMax < 12, true);
  assert.equal(mobileMax >= 7, true);
  const desktopMax = computeMaxFitFontSize(1200, ['Corto'], 7, 35);
  assert.equal(desktopMax, 35);

  const editorFit = measureMaxFitFontSize(340, ['//Si después vas a llorar, viéndome con otra//bis'], {
    minPx: 7,
    maxPx: 14,
  });
  assert.equal(editorFit >= 7 && editorFit <= 12, true);
});

test('adapts yellow and light highlight colors for readable contrast in light mode', () => {
  assert.equal(getThemeAdaptiveTextColor('#fbbf24', true), '#fbbf24');
  assert.equal(getThemeAdaptiveTextColor('#fbbf24', false), '#b45309');
  assert.equal(getThemeAdaptiveTextColor('#facc15', false), '#b45309');
  assert.equal(getThemeAdaptiveTextColor('yellow', false), '#b45309');
  assert.equal(getThemeAdaptiveTextColor('#34d399', false), '#047857');
  assert.equal(getThemeAdaptiveTextColor('#047857', true), '#10b981');
  assert.equal(getThemeAdaptiveTextColor(undefined, false), undefined);
  assert.equal(
    sanitizeHtmlForEditorDisplay('<b><font color="#fbbf24">INTRO</font></b>', false),
    '<font color="#b45309"><b>INTRO</b></font>'
  );
  assert.equal(
    sanitizeHtmlForEditorDisplay('<b><font color="#b45309">INTRO</font></b>', true),
    '<font color="#fbbf24"><b>INTRO</b></font>'
  );
});


