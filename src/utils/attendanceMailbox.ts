import type { AttendanceEntryIds, GroupDeviceEntry } from '../types/repertoire';
import { getFriendlyDeviceLabel } from './activation';

export interface ParsedAttendanceFormInput {
  formUrl: string;
  entryIds: AttendanceEntryIds;
  detectedFromPrefill: boolean;
  error?: string;
}

export function normalizeAttendanceEntryId(raw: string | undefined | null): string | undefined {
  const clean = (raw || '').trim();
  if (!clean) return undefined;
  const match = clean.match(/^(?:entry\.)?(\d{4,20})$/i);
  if (!match) return undefined;
  return `entry.${match[1]}`;
}

export function normalizeAttendanceEntryIds(
  raw?: Partial<AttendanceEntryIds> | null
): AttendanceEntryIds | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const deviceId = normalizeAttendanceEntryId(raw.deviceId);
  const name = normalizeAttendanceEntryId(raw.name);
  const groupId = normalizeAttendanceEntryId(raw.groupId);
  if (!deviceId && !name && !groupId) return undefined;
  return {
    ...(deviceId ? { deviceId } : {}),
    ...(name ? { name } : {}),
    ...(groupId ? { groupId } : {}),
  };
}

export function extractGoogleSheetId(rawInput: string | undefined | null): string | undefined {
  const trimmed = (rawInput || '').trim();
  if (!trimmed) return undefined;

  const urlMatch = trimmed.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]{20,100})/);
  if (urlMatch) {
    return urlMatch[1];
  }

  if (/^[a-zA-Z0-9_-]{20,100}$/.test(trimmed)) {
    return trimmed;
  }

  return undefined;
}

function classifyPrefillEntryRole(
  value: string,
  index: number,
  assigned: { deviceId?: string; name?: string; groupId?: string }
): 'deviceId' | 'name' | 'groupId' {
  const lower = value.trim().toLowerCase();
  if (
    !assigned.deviceId &&
    (lower.includes('dev') ||
      lower.includes('device') ||
      lower.includes('dispositivo') ||
      lower.includes('equipo_id') ||
      lower.includes('id_equipo') ||
      lower === 'id')
  ) {
    return 'deviceId';
  }
  if (
    !assigned.groupId &&
    (lower.includes('group') || lower.includes('grupo') || lower.includes('fileid'))
  ) {
    return 'groupId';
  }
  if (
    !assigned.name &&
    (lower.includes('name') ||
      lower.includes('nombre') ||
      lower.includes('modelo') ||
      lower.includes('equipo') ||
      lower.includes('usuario') ||
      lower.includes('musico') ||
      lower.includes('músico'))
  ) {
    return 'name';
  }

  if (!assigned.deviceId && index === 0) return 'deviceId';
  if (!assigned.name) return 'name';
  if (!assigned.groupId) return 'groupId';
  return 'deviceId';
}

export function parseAttendanceFormInput(
  rawUrl: string,
  manualEntryIds?: Partial<AttendanceEntryIds>
): ParsedAttendanceFormInput {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) {
    return {
      formUrl: '',
      entryIds: normalizeAttendanceEntryIds(manualEntryIds) || {},
      detectedFromPrefill: false,
      error: 'Ingresa el enlace de tu Google Form.',
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      formUrl: '',
      entryIds: normalizeAttendanceEntryIds(manualEntryIds) || {},
      detectedFromPrefill: false,
      error: 'El enlace del Google Form no es una URL válida.',
    };
  }

  if (parsed.hostname.toLowerCase() === 'forms.gle') {
    return {
      formUrl: '',
      entryIds: normalizeAttendanceEntryIds(manualEntryIds) || {},
      detectedFromPrefill: false,
      error:
        'Usa el enlace completo de Google Forms (/viewform o /formResponse, o un enlace prellenado), no el enlace corto forms.gle.',
    };
  }

  if (!parsed.hostname.toLowerCase().includes('docs.google.com') || !parsed.pathname.includes('/forms/')) {
    return {
      formUrl: '',
      entryIds: normalizeAttendanceEntryIds(manualEntryIds) || {},
      detectedFromPrefill: false,
      error: 'El enlace debe pertenecer a Google Forms (docs.google.com/forms/...).',
    };
  }

  // Convert /viewform or /edit or /prefill into /formResponse
  let pathname = parsed.pathname.replace(/\/+$/, '');
  if (pathname.endsWith('/viewform')) {
    pathname = `${pathname.slice(0, -'/viewform'.length)}/formResponse`;
  } else if (pathname.endsWith('/edit')) {
    pathname = `${pathname.slice(0, -'/edit'.length)}/formResponse`;
  } else if (!pathname.endsWith('/formResponse')) {
    pathname = `${pathname}/formResponse`;
  }

  const normalizedFormUrl = `${parsed.origin}${pathname}`;

  const prefillEntries: Array<{ key: string; value: string }> = [];
  parsed.searchParams.forEach((value, key) => {
    const cleanKey = normalizeAttendanceEntryId(key);
    if (cleanKey) {
      prefillEntries.push({ key: cleanKey, value });
    }
  });

  const detected: AttendanceEntryIds = {};
  prefillEntries.forEach((item, idx) => {
    const role = classifyPrefillEntryRole(item.value, idx, detected);
    detected[role] = item.key;
  });

  const manual = normalizeAttendanceEntryIds(manualEntryIds);
  const mergedEntries: AttendanceEntryIds = {
    deviceId: manual?.deviceId || detected.deviceId,
    name: manual?.name || detected.name,
    groupId: manual?.groupId || detected.groupId,
  };

  return {
    formUrl: normalizedFormUrl,
    entryIds: mergedEntries,
    detectedFromPrefill: prefillEntries.length > 0,
  };
}

function parseSheetTimestampToIso(raw: string): string {
  const clean = raw.trim();
  if (!clean) return '';

  // ISO timestamp or RFC date
  const direct = Date.parse(clean);
  if (!Number.isNaN(direct) && direct > 0) {
    return new Date(direct).toISOString();
  }

  // Google Forms locale format: DD/MM/YYYY HH:mm:ss (or D/M/YYYY H:mm[:ss])
  const dmy = clean.match(
    /^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/
  );
  if (dmy) {
    const day = Number(dmy[1]);
    const month = Number(dmy[2]) - 1;
    const yearRaw = Number(dmy[3]);
    const year = yearRaw < 100 ? 2000 + yearRaw : yearRaw;
    const hour = Number(dmy[4] || 0);
    const minute = Number(dmy[5] || 0);
    const second = Number(dmy[6] || 0);
    const dt = new Date(year, month, day, hour, minute, second);
    if (!Number.isNaN(dt.getTime())) {
      return dt.toISOString();
    }
  }

  return '';
}

function normalizeHeaderText(raw: unknown): string {
  return String(raw ?? '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

export function parseAttendanceSheetRows(
  values: unknown[][],
  targetGroupId?: string | null
): GroupDeviceEntry[] {
  if (!Array.isArray(values) || values.length === 0) return [];

  const cleanTargetGroupId = (targetGroupId || '').trim();
  const firstRow = Array.isArray(values[0]) ? values[0] : [];
  const firstRowNorm = firstRow.map(normalizeHeaderText);

  const looksLikeHeader = firstRowNorm.some(
    (h) =>
      h.includes('marca temporal') ||
      h.includes('timestamp') ||
      h.includes('device') ||
      h.includes('dispositivo') ||
      h.includes('nombre') ||
      h.includes('name') ||
      h.includes('grupo') ||
      h.includes('group')
  );

  let timestampCol = -1;
  let deviceCol = -1;
  let nameCol = -1;
  let groupCol = -1;

  if (looksLikeHeader) {
    firstRowNorm.forEach((h, idx) => {
      if (timestampCol === -1 && (h.includes('marca temporal') || h.includes('timestamp') || h.includes('fecha'))) {
        timestampCol = idx;
      } else if (
        deviceCol === -1 &&
        (h.includes('device') || h.includes('dispositivo') || h.includes('equipo id') || h === 'id')
      ) {
        deviceCol = idx;
      } else if (
        groupCol === -1 &&
        (h.includes('group') || h.includes('grupo') || h.includes('fileid') || h.includes('archivo'))
      ) {
        groupCol = idx;
      } else if (
        nameCol === -1 &&
        (h.includes('nombre') ||
          h.includes('name') ||
          h.includes('usuario') ||
          h.includes('modelo') ||
          h.includes('equipo') ||
          h.includes('musico'))
      ) {
        nameCol = idx;
      }
    });
  }

  const dataRows = looksLikeHeader ? values.slice(1) : values;
  const byDevice = new Map<string, GroupDeviceEntry>();
  const nowFallbackIso = new Date().toISOString();

  for (const rawRow of dataRows) {
    if (!Array.isArray(rawRow) || rawRow.length === 0) continue;
    const cells = rawRow.map((c) => String(c ?? '').trim());
    if (cells.every((c) => !c)) continue;

    let rowDeviceId = deviceCol >= 0 ? cells[deviceCol] || '' : '';
    let rowGroupId = groupCol >= 0 ? cells[groupCol] || '' : '';
    let rowName = nameCol >= 0 ? cells[nameCol] || '' : '';
    let rowTimestampRaw = timestampCol >= 0 ? cells[timestampCol] || '' : '';

    // Heuristic fallbacks when column headers are missing or custom-named
    if (!rowDeviceId) {
      const devCell = cells.find((c) => /^DEV-[A-Z0-9_-]{4,}$/i.test(c));
      if (devCell) rowDeviceId = devCell;
    }
    if (!rowDeviceId) continue;

    if (!rowGroupId && cleanTargetGroupId) {
      const grpCell = cells.find(
        (c, idx) => idx !== timestampCol && idx !== deviceCol && c === cleanTargetGroupId
      );
      if (grpCell) rowGroupId = grpCell;
    }

    if (cleanTargetGroupId && groupCol >= 0 && rowGroupId && rowGroupId !== cleanTargetGroupId) {
      continue;
    }
    if (
      cleanTargetGroupId &&
      groupCol === -1 &&
      rowGroupId &&
      rowGroupId !== cleanTargetGroupId
    ) {
      continue;
    }

    if (!rowTimestampRaw) {
      const tsCandidate = cells.find(
        (c) => c !== rowDeviceId && c !== rowGroupId && Boolean(parseSheetTimestampToIso(c))
      );
      if (tsCandidate) rowTimestampRaw = tsCandidate;
    }

    if (!rowName) {
      const nameCandidate = cells.find(
        (c, idx) =>
          c &&
          idx !== timestampCol &&
          idx !== groupCol &&
          c !== rowDeviceId &&
          c !== rowGroupId &&
          c !== rowTimestampRaw &&
          !/^DEV-/i.test(c)
      );
      if (nameCandidate) rowName = nameCandidate;
    }

    const normDeviceId = rowDeviceId.trim().toUpperCase();
    const friendlyName = getFriendlyDeviceLabel(rowName, '');
    const parsedIso = parseSheetTimestampToIso(rowTimestampRaw) || nowFallbackIso;

    const existing = byDevice.get(normDeviceId);
    if (!existing) {
      byDevice.set(normDeviceId, {
        deviceId: normDeviceId,
        name: friendlyName,
        joinedAt: parsedIso,
        lastSeenAt: parsedIso,
      });
    } else {
      const earliestJoined =
        existing.joinedAt && existing.joinedAt < parsedIso ? existing.joinedAt : parsedIso;
      const latestSeen =
        existing.lastSeenAt && existing.lastSeenAt > parsedIso ? existing.lastSeenAt : parsedIso;
      byDevice.set(normDeviceId, {
        ...existing,
        name:
          latestSeen === parsedIso && friendlyName && friendlyName !== 'Integrante'
            ? friendlyName
            : existing.name !== 'Integrante'
              ? existing.name
              : friendlyName,
        joinedAt: earliestJoined,
        lastSeenAt: latestSeen,
      });
    }
  }

  return Array.from(byDevice.values()).sort((a, b) =>
    (b.lastSeenAt || '').localeCompare(a.lastSeenAt || '')
  );
}
