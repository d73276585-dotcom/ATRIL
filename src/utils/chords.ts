export const CHROMATICS_EN = [
  'C',
  'C#',
  'D',
  'D#',
  'E',
  'F',
  'F#',
  'G',
  'G#',
  'A',
  'A#',
  'B',
] as const;

export const CHORD_MAP_TO_ES: Record<string, string> = {
  'C#': 'DO#',
  'D#': 'RE#',
  'F#': 'FA#',
  'G#': 'SOL#',
  'A#': 'LA#',
  Db: 'DO#',
  Eb: 'RE#',
  Gb: 'FA#',
  Ab: 'SOL#',
  Bb: 'LA#',
  C: 'DO',
  D: 'RE',
  E: 'MI',
  F: 'FA',
  G: 'SOL',
  A: 'LA',
  B: 'SI',
};

export const CHORD_MAP_TO_EN: Record<string, string> = {
  'DO#': 'C#',
  'RE#': 'D#',
  'FA#': 'F#',
  'SOL#': 'G#',
  'LA#': 'A#',
  DO: 'C',
  RE: 'D',
  MI: 'E',
  FA: 'F',
  SOL: 'G',
  LA: 'A',
  SI: 'B',
};

const FLAT_TO_SHARP: Record<string, string> = {
  DB: 'C#',
  EB: 'D#',
  GB: 'F#',
  AB: 'G#',
  BB: 'A#',
};

const SAFE_HEX_COLOR_REGEX = /^#[0-9a-f]{3,8}$/i;

export function translateChord(chord: string, useSpanish: boolean): string {
  if (!chord) return '';
  return useSpanish ? CHORD_MAP_TO_ES[chord] || chord : CHORD_MAP_TO_EN[chord] || chord;
}

export function normalizeKey(k: string): string {
  if (!k) return 'C';
  const cleaned = k.trim().toUpperCase().replace(/♯/g, '#').replace(/♭/g, 'B');
  const match =
    cleaned.match(/^(DO|RE|MI|FA|SOL|LA|SI)(#|B)?/) ||
    cleaned.match(/^([A-G])(#|B)?/);
  if (!match) return 'C';
  const note = match[1];
  const accidental = match[2] === 'B' ? 'b' : match[2] || '';
  let key = `${note}${accidental}`;
  const upperKey = key.toUpperCase();
  if (CHORD_MAP_TO_EN[upperKey]) {
    key = CHORD_MAP_TO_EN[upperKey];
  } else if (FLAT_TO_SHARP[upperKey]) {
    key = FLAT_TO_SHARP[upperKey];
  } else if (CHORD_MAP_TO_EN[note] && accidental === 'b') {
    const enBase = CHORD_MAP_TO_EN[note];
    key = FLAT_TO_SHARP[`${enBase}B`] || enBase;
  }
  return (CHROMATICS_EN as readonly string[]).includes(key) ? key : 'C';
}

export function normalizeRootToEN(rootStr: string): string {
  if (!rootStr) return 'C';
  const upper = rootStr.toUpperCase();
  if (CHORD_MAP_TO_EN[upper]) return CHORD_MAP_TO_EN[upper];
  return FLAT_TO_SHARP[upper] || upper;
}

export function transposeSingleRoot(
  rootStr: string,
  semitones: number,
  useSpanish: boolean
): string {
  const normEN = normalizeRootToEN(rootStr);
  const idx = (CHROMATICS_EN as readonly string[]).indexOf(normEN);
  if (idx === -1) return rootStr;
  let newIdx = (idx + semitones) % 12;
  if (newIdx < 0) newIdx += 12;
  const newRootEN = CHROMATICS_EN[newIdx];
  return useSpanish ? CHORD_MAP_TO_ES[newRootEN] || newRootEN : newRootEN;
}

export function transponerAcorde(
  chord: string,
  semitones: number,
  useSpanish: boolean
): string {
  if (!chord) return '';
  const trimmed = chord.trim();
  if (trimmed.includes('/')) {
    const parts = trimmed.split('/');
    const mainChord = transponerAcorde(parts[0], semitones, useSpanish);
    const bassMatch = parts[1].match(/^(?:DO|RE|MI|FA|SOL|LA|SI|[A-G])(?:#|b|♯|♭)?/i);
    if (bassMatch) {
      const transposedBass = transposeSingleRoot(bassMatch[0], semitones, useSpanish);
      return mainChord + '/' + transposedBass + parts[1].slice(bassMatch[0].length);
    }
    return mainChord + '/' + parts[1];
  }
  const match =
    trimmed.match(/^(?:DO|RE|MI|FA|SOL|LA|SI)(?:#|b|♯|♭)?/i) ||
    trimmed.match(/^[A-G](?:#|b|♯|♭)?/i);
  if (!match) return trimmed;
  const originalRoot = match[0];
  return (
    transposeSingleRoot(originalRoot, semitones, useSpanish) +
    trimmed.slice(originalRoot.length)
  );
}

export function calcularSemitonos(origen: string, destino: string): number {
  const o = (CHROMATICS_EN as readonly string[]).indexOf(normalizeKey(origen));
  const d = (CHROMATICS_EN as readonly string[]).indexOf(normalizeKey(destino));
  if (o === -1 || d === -1) return 0;
  let diff = d - o;
  if (diff > 6) diff -= 12;
  if (diff < -6) diff += 12;
  return diff;
}

export function isStructureToken(token: string): boolean {
  if (!token) return true;
  const clean = token
    .replace(/^[^a-zA-Z0-9#b♯♭ºΔ+]+|[^a-zA-Z0-9#b♯♭ºΔ+]+$/g, '')
    .trim();
  if (!clean) return true;
  return /^(?:\||\+|%|x\d+|\d+x|\d+\.|\d+|\|{|}|INTRO|VERSO|CORO|ESTROFA|PUENTE|OUTRO|SOLO|INTERLUDIO|FINAL|CODA|PRE-CORO|PRECORO)/i.test(
    clean
  );
}

export function isChord(token: string): boolean {
  if (!token) return false;
  const clean = token
    .replace(/^[^a-zA-Z0-9#b♯♭ºΔ+]+|[^a-zA-Z0-9#b♯♭ºΔ+]+$/g, '')
    .trim();
  if (!clean) return false;
  const chordRegex =
    /^(?:DO|RE|MI|FA|SOL|LA|SI|[A-G])(?:#|b|♯|♭)?(?:m|maj|min|dim|aug|sus|add|M|[0-9]|º|Δ|\+)*\d*(?:\/(?:DO|RE|MI|FA|SOL|LA|SI|[A-G])(?:#|b|♯|♭)?)?$/i;
  return chordRegex.test(clean);
}

export interface ChartSegment {
  text: string;
  isChord?: boolean;
  bold?: boolean;
  color?: string;
}

function rgbToHexSafe(colorStr: string): string | undefined {
  const trimmed = colorStr.trim();
  if (SAFE_HEX_COLOR_REGEX.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  const rgbMatch = trimmed.match(/^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/i);
  if (rgbMatch) {
    const r = Math.min(255, Number(rgbMatch[1])).toString(16).padStart(2, '0');
    const g = Math.min(255, Number(rgbMatch[2])).toString(16).padStart(2, '0');
    const b = Math.min(255, Number(rgbMatch[3])).toString(16).padStart(2, '0');
    return `#${r}${g}${b}`;
  }
  return undefined;
}

/**
 * Parses safe inline formatting tags (<b>, <strong>, <font color="...">, <span style="...color/bold...">)
 * into safe structured text runs while stripping all other tags/scripts/handlers.
 */
function parseSafeStyledRuns(
  line: string
): Array<{ text: string; bold: boolean; color?: string }> {
  const withoutDangerousBlocks = line
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');

  const runs: Array<{ text: string; bold: boolean; color?: string }> = [];
  const tagOrTextRegex = /(<[^>]*>|[^<]+)/g;
  const stack: Array<{ bold: boolean; color?: string; tag: string }> = [];

  let boldCount = 0;
  const colorStack: Array<string | undefined> = [];

  const parts = withoutDangerousBlocks.match(tagOrTextRegex) ?? [];
  for (const part of parts) {
    if (part.startsWith('<') && part.endsWith('>')) {
      const inner = part.slice(1, -1).trim();
      if (!inner) continue;

      if (inner.startsWith('/')) {
        const closingName = inner.slice(1).trim().toLowerCase();
        for (let i = stack.length - 1; i >= 0; i--) {
          if (stack[i].tag === closingName) {
            const removed = stack.splice(i, 1)[0];
            if (removed.bold) boldCount = Math.max(0, boldCount - 1);
            if (removed.color) colorStack.pop();
            break;
          }
        }
        continue;
      }

      const tagMatch = inner.match(/^([a-zA-Z0-9]+)/);
      if (!tagMatch) continue;
      const tagName = tagMatch[1].toLowerCase();

      if (tagName === 'b' || tagName === 'strong') {
        boldCount++;
        stack.push({ tag: tagName, bold: true });
      } else if (tagName === 'font') {
        const colorAttr = inner.match(/color\s*=\s*["']([^"']+)["']/i);
        const safeColor = colorAttr ? rgbToHexSafe(colorAttr[1]) : undefined;
        if (safeColor) colorStack.push(safeColor);
        stack.push({ tag: 'font', bold: false, color: safeColor });
      } else if (tagName === 'span') {
        const styleAttr = inner.match(/style\s*=\s*["']([^"']+)["']/i);
        let safeColor: string | undefined;
        let isBold = false;
        if (styleAttr) {
          const colorMatch = styleAttr[1].match(/(?:^|;)\s*color\s*:\s*([^;]+)/i);
          if (colorMatch) safeColor = rgbToHexSafe(colorMatch[1]);
          const weightMatch = styleAttr[1].match(/font-weight\s*:\s*([^;]+)/i);
          if (
            weightMatch &&
            (/bold/i.test(weightMatch[1]) || parseInt(weightMatch[1], 10) >= 600)
          ) {
            isBold = true;
          }
        }
        if (isBold) boldCount++;
        if (safeColor) colorStack.push(safeColor);
        stack.push({ tag: 'span', bold: isBold, color: safeColor });
      }
      // All other tags (script, img, iframe, svg, etc.) are completely ignored!
      continue;
    }

    const decoded = part
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;/gi, "'");

    if (decoded) {
      runs.push({
        text: decoded,
        bold: boldCount > 0,
        color: colorStack[colorStack.length - 1],
      });
    }
  }

  return runs;
}

/**
 * Converts a song chart (free-form chords above lyrics, optional [chord] tokens, and safe HTML formatting)
 * into safe JSX-renderable lines, hiding chord-only lines when showChords is false.
 */
export function buildRenderedChordChartLines(
  htmlOrText: string,
  semitones: number,
  useSpanish: boolean,
  showChords: boolean
): ChartSegment[][] {
  if (!htmlOrText) return [];
  const normalized = htmlOrText.replace(/\r\n/g, '\n');
  const rawLines = normalized.split('\n');
  const outputLines: ChartSegment[][] = [];

  for (const rawLine of rawLines) {
    const runs = parseSafeStyledRuns(rawLine);
    const plainLine = runs
      .map((r) => r.text)
      .join('')
      .trim();

    if (!plainLine) {
      outputLines.push([]);
      continue;
    }

    const plainNoBrackets = plainLine.replace(/\[[^\]]+\]/g, ' ');
    const plainTokens = plainNoBrackets.split(/\s+/).filter(Boolean);

    let chordCount = 0;
    let wordCount = 0;
    for (const tok of plainTokens) {
      if (isChord(tok)) {
        chordCount++;
      } else if (!isStructureToken(tok)) {
        wordCount++;
      }
    }

    const isChordLine = chordCount > 0 && wordCount === 0;
    if (isChordLine && !showChords) {
      continue;
    }

    const lineSegments: ChartSegment[] = [];
    for (const run of runs) {
      const tokens = run.text.match(/(\[[^\]]+\]|\S+|\s+)/g) ?? [run.text];
      for (const tok of tokens) {
        if (tok.startsWith('[') && tok.endsWith(']')) {
          const inner = tok.slice(1, -1).trim();
          if (isChord(inner)) {
            if (showChords) {
              lineSegments.push({
                text: transponerAcorde(inner, semitones, useSpanish),
                isChord: true,
                bold: true,
                color: '#facc15',
              });
            }
            continue;
          }
          lineSegments.push({ text: tok, bold: run.bold, color: run.color });
          continue;
        }

        if (isChordLine) {
          const trimmed = tok.trim();
          if (trimmed && isChord(trimmed)) {
            const leading = tok.match(/^\s*/)?.[0] ?? '';
            const trailing = tok.match(/\s*$/)?.[0] ?? '';
            if (leading) {
              lineSegments.push({ text: leading, bold: run.bold, color: run.color });
            }
            lineSegments.push({
              text: transponerAcorde(trimmed, semitones, useSpanish),
              isChord: true,
              bold: true,
              color: '#facc15',
            });
            if (trailing) {
              lineSegments.push({ text: trailing, bold: run.bold, color: run.color });
            }
            continue;
          }
        }

        lineSegments.push({ text: tok, bold: run.bold, color: run.color });
      }
    }

    outputLines.push(lineSegments);
  }

  return outputLines;
}

/**
 * Sanitizes HTML produced by contenteditable into Atril storage format (<b>, <font color="#hex">, and \n).
 * Works safely in both browser DOM and pure JS strings.
 */
export function cleanHtmlForStorage(html: string): string {
  if (!html) return '';

  const withNewlines = html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<div[^>]*>/gi, '\n')
    .replace(/<\/div>/gi, '')
    .replace(/<p[^>]*>/gi, '\n')
    .replace(/<\/p>/gi, '');

  const lines = withNewlines.split(/\r?\n/);
  const cleanedLines = lines.map((line) => {
    const runs = parseSafeStyledRuns(line);
    return runs
      .map((r) => {
        const escaped = r.text
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;');
        if (!escaped.trim()) return escaped;
        let out = escaped;
        if (r.bold) out = `<b>${out}</b>`;
        if (
          r.color &&
          !['#e2e8f0', '#ffffff', '#f8fafc'].includes(r.color.toLowerCase())
        ) {
          out = `<font color="${r.color}">${out}</font>`;
        }
        return out;
      })
      .join('');
  });

  return cleanedLines
    .join('\n')
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^\n+/, '')
    .replace(/\n+$/, '');
}

export function sanitizeHtmlForEditorDisplay(storedText: string, isDark = true): string {
  if (!storedText) return '';
  const lines = storedText.replace(/\r\n/g, '\n').split('\n');
  return lines
    .map((line) => {
      const runs = parseSafeStyledRuns(line);
      return runs
        .map((r) => {
          const escaped = r.text
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;');
          let out = escaped;
          if (r.bold) out = `<b>${out}</b>`;
          const adaptedColor = getThemeAdaptiveTextColor(r.color, isDark);
          if (adaptedColor) out = `<font color="${adaptedColor}">${out}</font>`;
          return out;
        })
        .join('');
    })
    .join('<br>');
}

export function getDisplayKeyAndModalityText(
  key: string,
  modalidad: string,
  useSpanish: boolean
): string {
  const norm = normalizeKey(key);
  const translated = translateChord(norm, useSpanish);
  return modalidad.toUpperCase() === 'MENOR' ? `${translated}m` : translated;
}

/**
 * Calculates the maximum monospace font size (px) that keeps the longest line
 * inside containerWidthPx without horizontal overflow or mid-line wrapping.
 */
export function computeMaxFitFontSize(
  containerWidthPx: number,
  lines: string[],
  minPx = 7,
  maxPx = 35
): number {
  let maxCharCount = 0;
  for (const line of lines) {
    if (line.length > maxCharCount) {
      maxCharCount = line.length;
    }
  }
  if (maxCharCount <= 0 || containerWidthPx <= 0) {
    return maxPx;
  }
  const availableWidth = Math.max(40, containerWidthPx - 2);
  const calculatedMax = Math.floor((availableWidth / maxCharCount / 0.602) * 100) / 100;
  return Math.max(minPx, Math.min(maxPx, calculatedMax));
}

export function measureMaxFitFontSize(
  containerWidthPx: number,
  lines: string[],
  options?: {
    minPx?: number;
    maxPx?: number;
    fontFamily?: string;
    isBoldLine?: (line: string, index: number) => boolean;
  }
): number {
  const minPx = options?.minPx ?? 7;
  const maxPx = options?.maxPx ?? 35;
  if (containerWidthPx <= 0) return maxPx;

  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (ctx) {
      const fontFamily =
        options?.fontFamily ||
        '"Fira Code", "JetBrains Mono", Consolas, "Courier New", monospace';
      let maxLineWidthAt100 = 0;
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (!line) continue;
        const bold = options?.isBoldLine ? options.isBoldLine(line, i) : false;
        ctx.font = `${bold ? 700 : 500} 100px ${fontFamily}`;
        const measured = ctx.measureText(line).width;
        if (measured > maxLineWidthAt100) {
          maxLineWidthAt100 = measured;
        }
      }
      if (maxLineWidthAt100 > 0) {
        const inner = Math.max(40, containerWidthPx - 2);
        const canvasFit = Math.floor((inner / maxLineWidthAt100) * 100 * 100) / 100;
        return Math.max(minPx, Math.min(maxPx, canvasFit));
      }
    }
  }

  return computeMaxFitFontSize(containerWidthPx, lines, minPx, maxPx);
}

const LIGHT_MODE_COLOR_OVERRIDES: Record<string, string> = {
  '#fbbf24': '#b45309',
  '#facc15': '#b45309',
  '#fde047': '#a16207',
  '#fef08a': '#a16207',
  '#eab308': '#b45309',
  '#f59e0b': '#b45309',
  yellow: '#b45309',
  gold: '#b45309',
  '#10b981': '#047857',
  '#34d399': '#047857',
  '#4ade80': '#15803d',
  '#22c55e': '#15803d',
  '#38bdf8': '#0369a1',
  '#22d3ee': '#0e7490',
  '#60a5fa': '#1d4ed8',
  '#3b82f6': '#1d4ed8',
  '#d946ef': '#a21caf',
  '#e879f9': '#a21caf',
  '#f472b6': '#be185d',
  '#f87171': '#b91c1c',
  '#ef4444': '#b91c1c',
  '#ffffff': '#0f172a',
  '#f8fafc': '#0f172a',
  '#e2e8f0': '#0f172a',
  white: '#0f172a',
};

const DARK_MODE_COLOR_OVERRIDES: Record<string, string> = {
  '#b45309': '#fbbf24',
  '#a16207': '#facc15',
  '#047857': '#10b981',
  '#15803d': '#4ade80',
  '#0369a1': '#38bdf8',
  '#0e7490': '#22d3ee',
  '#1d4ed8': '#3b82f6',
  '#a21caf': '#d946ef',
  '#be185d': '#f472b6',
  '#b91c1c': '#ef4444',
  '#0f172a': '#e2e8f0',
  '#000000': '#e2e8f0',
  black: '#e2e8f0',
};

function expandHex(hex: string): [number, number, number] | null {
  const clean = hex.trim().replace(/^#/, '');
  if (clean.length === 3) {
    const r = parseInt(clean[0] + clean[0], 16);
    const g = parseInt(clean[1] + clean[1], 16);
    const b = parseInt(clean[2] + clean[2], 16);
    return Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b) ? null : [r, g, b];
  }
  if (clean.length >= 6) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    return Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b) ? null : [r, g, b];
  }
  return null;
}

/**
 * Ensures inline highlight colors (e.g., yellow text configured for dark mode)
 * remain high-contrast and clearly readable in both Light Mode and Dark Mode.
 */
export function getThemeAdaptiveTextColor(
  color: string | undefined,
  isDark: boolean
): string | undefined {
  if (!color) return undefined;
  const key = color.trim().toLowerCase();
  if (!key) return undefined;

  if (!isDark) {
    if (LIGHT_MODE_COLOR_OVERRIDES[key]) return LIGHT_MODE_COLOR_OVERRIDES[key];
    const rgb = expandHex(key);
    if (rgb) {
      const [r, g, b] = rgb;
      const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
      if (lum > 0.55) {
        const factor = 0.48;
        const dr = Math.round(r * factor).toString(16).padStart(2, '0');
        const dg = Math.round(g * factor).toString(16).padStart(2, '0');
        const db = Math.round(b * factor).toString(16).padStart(2, '0');
        return `#${dr}${dg}${db}`;
      }
    }
    return color;
  }

  if (DARK_MODE_COLOR_OVERRIDES[key]) return DARK_MODE_COLOR_OVERRIDES[key];
  const rgb = expandHex(key);
  if (rgb) {
    const [r, g, b] = rgb;
    const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    if (lum < 0.25) {
      const lr = Math.min(255, Math.round(r + (255 - r) * 0.65)).toString(16).padStart(2, '0');
      const lg = Math.min(255, Math.round(g + (255 - g) * 0.65)).toString(16).padStart(2, '0');
      const lb = Math.min(255, Math.round(b + (255 - b) * 0.65)).toString(16).padStart(2, '0');
      return `#${lr}${lg}${lb}`;
    }
  }
  return color;
}

