export const DEFAULT_SUPPORT_PHONE_DIGITS = '59164117161';
export const DEFAULT_SUPPORT_PHONE_DISPLAY = '+591 64117161';
export const SUPPORT_PHONE_STORAGE_KEY = 'atril_support_phone_v1';

export interface CachedSupportPhone {
  digits: string;
  display: string;
  isCached: boolean;
}

export function normalizeSupportPhoneDigits(raw: unknown): string | null {
  if (typeof raw !== 'string' && typeof raw !== 'number') return null;
  const digits = String(raw).replace(/\D+/g, '');
  if (digits.length < 7 || digits.length > 15) return null;
  return digits;
}

export function formatSupportPhoneDisplay(raw: unknown): string {
  const digits = normalizeSupportPhoneDigits(raw);
  if (!digits) return DEFAULT_SUPPORT_PHONE_DISPLAY;

  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (/^\+[0-9\s-]{7,24}$/.test(trimmed) && trimmed.replace(/\D+/g, '') === digits) {
      return trimmed.replace(/\s+/g, ' ');
    }
  }

  if (digits.startsWith('591') && digits.length >= 10) {
    return `+591 ${digits.slice(3)}`;
  }
  return `+${digits}`;
}

export function getCachedSupportPhone(): CachedSupportPhone {
  if (typeof localStorage === 'undefined') {
    return {
      digits: DEFAULT_SUPPORT_PHONE_DIGITS,
      display: DEFAULT_SUPPORT_PHONE_DISPLAY,
      isCached: false,
    };
  }
  try {
    const raw = localStorage.getItem(SUPPORT_PHONE_STORAGE_KEY);
    if (!raw) {
      return {
        digits: DEFAULT_SUPPORT_PHONE_DIGITS,
        display: DEFAULT_SUPPORT_PHONE_DISPLAY,
        isCached: false,
      };
    }

    let candidate: unknown = raw;
    let displayCandidate: unknown = raw;
    if (raw.trim().startsWith('{')) {
      const parsed = JSON.parse(raw) as { digits?: unknown; display?: unknown };
      candidate = parsed?.digits;
      displayCandidate = parsed?.display ?? parsed?.digits;
    }

    const digits = normalizeSupportPhoneDigits(candidate);
    if (!digits) {
      return {
        digits: DEFAULT_SUPPORT_PHONE_DIGITS,
        display: DEFAULT_SUPPORT_PHONE_DISPLAY,
        isCached: false,
      };
    }

    return {
      digits,
      display: formatSupportPhoneDisplay(displayCandidate),
      isCached: true,
    };
  } catch {
    return {
      digits: DEFAULT_SUPPORT_PHONE_DIGITS,
      display: DEFAULT_SUPPORT_PHONE_DISPLAY,
      isCached: false,
    };
  }
}

export function saveCachedSupportPhone(rawPhone: unknown): CachedSupportPhone | null {
  const digits = normalizeSupportPhoneDigits(rawPhone);
  if (!digits) return null;
  const display = formatSupportPhoneDisplay(rawPhone);

  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(
        SUPPORT_PHONE_STORAGE_KEY,
        JSON.stringify({
          digits,
          display,
          updatedAt: new Date().toISOString(),
        })
      );
    } catch {
      // Ignore storage quota/privacy errors
    }
  }

  return { digits, display, isCached: true };
}

export function buildWhatsAppSupportUrl(
  message = 'Hola, necesito información sobre ATRIL.',
  supportPhone?: string | null
): string {
  const digits = normalizeSupportPhoneDigits(supportPhone) ?? getCachedSupportPhone().digits;
  return `https://wa.me/${digits}?text=${encodeURIComponent(message)}`;
}
