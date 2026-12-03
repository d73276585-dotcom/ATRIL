export interface FullscreenElementLike {
  requestFullscreen?: (options?: FullscreenOptions) => Promise<void>;
  webkitRequestFullscreen?: () => Promise<void> | void;
  msRequestFullscreen?: () => Promise<void> | void;
}

export interface FullscreenDocumentLike {
  fullscreenElement?: Element | null;
  webkitFullscreenElement?: Element | null;
  msFullscreenElement?: Element | null;
  documentElement?: FullscreenElementLike | null;
  exitFullscreen?: () => Promise<void>;
  webkitExitFullscreen?: () => Promise<void> | void;
  msExitFullscreen?: () => Promise<void> | void;
}

export function isDocumentFullscreen(
  doc: FullscreenDocumentLike | undefined = typeof document !== 'undefined'
    ? (document as unknown as FullscreenDocumentLike)
    : undefined
): boolean {
  if (!doc) return false;
  return Boolean(
    doc.fullscreenElement || doc.webkitFullscreenElement || doc.msFullscreenElement
  );
}

export async function requestAppFullscreen(
  doc: FullscreenDocumentLike | undefined = typeof document !== 'undefined'
    ? (document as unknown as FullscreenDocumentLike)
    : undefined
): Promise<'native' | 'fallback'> {
  const root = doc?.documentElement;
  if (!root) return 'fallback';

  if (typeof root.requestFullscreen === 'function') {
    try {
      await root.requestFullscreen({ navigationUI: 'hide' });
      return 'native';
    } catch {
      try {
        await root.requestFullscreen();
        return 'native';
      } catch {
        // Fallback for restricted environments (e.g. iOS Safari or blocked gesture)
      }
    }
  }

  if (typeof root.webkitRequestFullscreen === 'function') {
    try {
      await Promise.resolve(root.webkitRequestFullscreen());
      return 'native';
    } catch {
      return 'fallback';
    }
  }

  if (typeof root.msRequestFullscreen === 'function') {
    try {
      await Promise.resolve(root.msRequestFullscreen());
      return 'native';
    } catch {
      return 'fallback';
    }
  }

  return 'fallback';
}

export async function exitAppFullscreen(
  doc: FullscreenDocumentLike | undefined = typeof document !== 'undefined'
    ? (document as unknown as FullscreenDocumentLike)
    : undefined
): Promise<boolean> {
  if (!doc) return false;

  if (typeof doc.exitFullscreen === 'function' && doc.fullscreenElement) {
    try {
      await doc.exitFullscreen();
      return true;
    } catch {
      return false;
    }
  }

  if (typeof doc.webkitExitFullscreen === 'function' && doc.webkitFullscreenElement) {
    try {
      await Promise.resolve(doc.webkitExitFullscreen());
      return true;
    } catch {
      return false;
    }
  }

  if (typeof doc.msExitFullscreen === 'function' && doc.msFullscreenElement) {
    try {
      await Promise.resolve(doc.msExitFullscreen());
      return true;
    } catch {
      return false;
    }
  }

  return false;
}
