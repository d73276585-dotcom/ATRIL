import { getApp, getApps, initializeApp } from 'firebase/app';
import {
  getAuth,
  getRedirectResult,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signInWithRedirect,
  type User,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';
import {
  clearCachedDriveToken,
  getBoundGoogleAccount,
  loadCachedDriveToken,
  loadCachedDriveTokenAsync,
  saveCachedDriveToken,
} from '../utils/deviceStorage';

/**
 * Minimum required Google Drive scope so ATRIL accesses ONLY files/folders
 * created or opened by ATRIL itself. No broad drive or drive.readonly scopes.
 */
export const WORKSPACE_SCOPES = [
  'https://www.googleapis.com/auth/drive.file',
] as const;

export const firebaseApp = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
export const auth = getAuth(firebaseApp);

const REDIRECT_ATTEMPT_KEY = 'atril_oauth_redirect_ts';
const REDIRECT_COOLDOWN_MS = 15_000;

function buildGoogleProvider(loginHint?: string): GoogleAuthProvider {
  const provider = new GoogleAuthProvider();
  for (const scope of WORKSPACE_SCOPES) {
    provider.addScope(scope);
  }
  const params: Record<string, string> = {
    include_granted_scopes: 'true',
  };
  if (loginHint?.trim()) {
    params.login_hint = loginHint.trim();
  }
  provider.setCustomParameters(params);
  return provider;
}

let isSigningIn = false;
let inFlightSignInPromise: Promise<GoogleSignInOutcome | null> | null = null;
// Short-lived Drive token restored from sessionStorage / IndexedDB while unexpired (~50m TTL)
let cachedAccessToken: string | null = loadCachedDriveToken();

function setCachedAccessToken(token: string | null, email?: string | null): void {
  cachedAccessToken = token;
  if (token) {
    saveCachedDriveToken(token, email);
  } else {
    clearCachedDriveToken();
  }
}

export const invalidateAccessToken = (): void => {
  setCachedAccessToken(null);
};

export const getCurrentAuthUser = (): User | null => auth.currentUser;

/**
 * Waits briefly for Firebase Auth to hydrate persisted IndexedDB state without blocking offline boot.
 */
export const waitForAuthReady = async (timeoutMs = 1500): Promise<User | null> => {
  try {
    await Promise.race([
      auth.authStateReady(),
      new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
    ]);
  } catch {
    // ignore auth initialization errors offline
  }
  const effectiveEmail = auth.currentUser?.email ?? getBoundGoogleAccount()?.email ?? null;
  if (!cachedAccessToken && effectiveEmail) {
    cachedAccessToken = await loadCachedDriveTokenAsync(effectiveEmail);
  }
  return auth.currentUser;
};

export function isPopupFallbackError(err: unknown): boolean {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: string }).code).toLowerCase()
      : '';
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();

  if (
    code === 'auth/popup-blocked' ||
    code === 'auth/popup-closed-by-user' ||
    code === 'auth/cancelled-popup-request' ||
    code === 'auth/operation-not-supported-in-this-environment' ||
    code === 'auth/web-storage-unsupported'
  ) {
    return true;
  }

  return (
    msg.includes('cross-origin-opener-policy') ||
    msg.includes('window.closed') ||
    msg.includes('popup-closed-by-user') ||
    msg.includes('popup-blocked')
  );
}

export function shouldUseRedirectFallback(err: unknown): boolean {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: string }).code).toLowerCase()
      : '';
  if (
    code === 'auth/popup-closed-by-user' ||
    code === 'auth/cancelled-popup-request'
  ) {
    return false;
  }
  return isPopupFallbackError(err);
}

export function isEmbeddedIframe(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

export const initAuth = (
  onAuthSuccess?: (user: User, token: string) => void,
  onAuthFailure?: () => void
) => {
  return onAuthStateChanged(auth, async (user: User | null) => {
    if (user) {
      let token = cachedAccessToken || loadCachedDriveToken(user.email);
      if (!token) {
        token = await loadCachedDriveTokenAsync(user.email);
      }
      if (token) {
        cachedAccessToken = token;
        if (onAuthSuccess) onAuthSuccess(user, token);
      } else if (!isSigningIn) {
        cachedAccessToken = null;
        if (onAuthFailure) onAuthFailure();
      }
    } else {
      // Never wipe valid cached Drive token from IndexedDB on passive Firebase auth=null ticks;
      // only explicit logoutGoogle() or HTTP 401 invalidateAccessToken() clears it.
      const boundEmail = getBoundGoogleAccount()?.email ?? null;
      const restored = boundEmail
        ? cachedAccessToken || (await loadCachedDriveTokenAsync(boundEmail))
        : null;
      if (restored) {
        cachedAccessToken = restored;
      } else {
        cachedAccessToken = null;
        if (onAuthFailure) onAuthFailure();
      }
    }
  });
};

export interface GoogleSignInOutcome {
  status: 'success' | 'redirecting';
  user?: User;
  accessToken?: string;
}

/**
 * Captures pending OAuth redirect credentials at app boot when returning from signInWithRedirect.
 * Never blocks boot when offline or when no redirect flow was initiated.
 */
export const consumeRedirectAuthResult = async (): Promise<{
  user: User;
  accessToken: string | null;
} | null> => {
  let hasPendingRedirect = false;
  try {
    hasPendingRedirect = Boolean(sessionStorage.getItem(REDIRECT_ATTEMPT_KEY));
  } catch {
    hasPendingRedirect = false;
  }

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return null;
  }

  if (!hasPendingRedirect) {
    return null;
  }

  try {
    const result = await Promise.race([
      getRedirectResult(auth),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 8000)),
    ]);
    try {
      sessionStorage.removeItem(REDIRECT_ATTEMPT_KEY);
    } catch {
      // ignore storage restrictions
    }
    if (!result?.user) return null;
    const credential = GoogleAuthProvider.credentialFromResult(result);
    const token = credential?.accessToken ?? null;
    if (token) {
      setCachedAccessToken(token, result.user.email);
    }
    return { user: result.user, accessToken: token };
  } catch (err) {
    try {
      sessionStorage.removeItem(REDIRECT_ATTEMPT_KEY);
    } catch {
      // ignore
    }
    throw err;
  }
};

export interface GoogleSignInOptions {
  loginHint?: string;
  allowRedirect?: boolean;
  forcePrompt?: boolean;
}

export const googleSignIn = async (
  hintOrOptions?: string | GoogleSignInOptions
): Promise<GoogleSignInOutcome | null> => {
  const loginHint =
    typeof hintOrOptions === 'string' ? hintOrOptions : hintOrOptions?.loginHint;
  const allowRedirect =
    typeof hintOrOptions === 'object' && hintOrOptions !== null
      ? Boolean(hintOrOptions.allowRedirect)
      : false;
  const forcePrompt =
    typeof hintOrOptions === 'object' && hintOrOptions !== null
      ? Boolean(hintOrOptions.forcePrompt)
      : false;

  // Reuse active unexpired token + Firebase session without opening any popup window
  if (!forcePrompt) {
    const currentUser = auth.currentUser;
    const normHint = (loginHint || '').trim().toLowerCase();
    const normCurrent = (currentUser?.email || '').trim().toLowerCase();
    const emailMatches = !normHint || !normCurrent || normHint === normCurrent;
    const existingToken =
      cachedAccessToken ||
      (await loadCachedDriveTokenAsync(currentUser?.email || loginHint || null));
    if (currentUser && existingToken && emailMatches) {
      cachedAccessToken = existingToken;
      return {
        status: 'success',
        user: currentUser,
        accessToken: existingToken,
      };
    }
  }

  if (inFlightSignInPromise) {
    return inFlightSignInPromise;
  }

  const provider = buildGoogleProvider(loginHint);
  inFlightSignInPromise = (async () => {
    try {
      isSigningIn = true;

      // On top-level browsers (GitHub Pages / standalone PWA), use clean same-tab redirect
      // directly so firebaseapp.com/__/auth/handler popups and COOP window.closed errors never fire.
      if (allowRedirect && !isEmbeddedIframe()) {
        let recentlyRedirected = false;
        try {
          const lastAttempt = Number(sessionStorage.getItem(REDIRECT_ATTEMPT_KEY) || '0');
          recentlyRedirected = Date.now() - lastAttempt < REDIRECT_COOLDOWN_MS;
        } catch {
          recentlyRedirected = false;
        }

        if (!recentlyRedirected) {
          try {
            sessionStorage.setItem(REDIRECT_ATTEMPT_KEY, String(Date.now()));
          } catch {
            // ignore
          }
          await signInWithRedirect(auth, provider);
          return { status: 'redirecting' as const };
        }

        throw new Error(
          'No se completó el inicio de sesión con Google. Espera unos segundos e intenta de nuevo.'
        );
      }

      const result = await signInWithPopup(auth, provider);
      const credential = GoogleAuthProvider.credentialFromResult(result);
      if (!credential?.accessToken) {
        throw new Error('No se pudo obtener el token de acceso de Google Drive.');
      }
      try {
        sessionStorage.removeItem(REDIRECT_ATTEMPT_KEY);
      } catch {
        // ignore
      }
      setCachedAccessToken(credential.accessToken, result.user.email);
      return {
        status: 'success' as const,
        user: result.user,
        accessToken: credential.accessToken,
      };
    } catch (err) {
      if (isPopupFallbackError(err)) {
        if (allowRedirect && shouldUseRedirectFallback(err)) {
          let recentlyRedirected = false;
          try {
            const lastAttempt = Number(sessionStorage.getItem(REDIRECT_ATTEMPT_KEY) || '0');
            recentlyRedirected = Date.now() - lastAttempt < REDIRECT_COOLDOWN_MS;
          } catch {
            recentlyRedirected = false;
          }

          if (!recentlyRedirected && !isEmbeddedIframe()) {
            try {
              sessionStorage.setItem(REDIRECT_ATTEMPT_KEY, String(Date.now()));
            } catch {
              // ignore
            }
            await signInWithRedirect(auth, provider);
            return { status: 'redirecting' as const };
          }
        }

        if (isEmbeddedIframe()) {
          throw new Error(
            'El navegador bloqueó la ventana emergente de Google. Permite las ventanas emergentes o abre ATRIL en una pestaña directa del navegador.'
          );
        }

        throw new Error(
          'No se completó el inicio de sesión con Google. Permite la ventana emergente e intenta de nuevo.'
        );
      }
      throw err;
    } finally {
      isSigningIn = false;
      inFlightSignInPromise = null;
    }
  })();

  return inFlightSignInPromise;
};

export const getAccessToken = async (expectedEmail?: string | null): Promise<string | null> => {
  if (cachedAccessToken) return cachedAccessToken;
  const boundEmail = getBoundGoogleAccount()?.email ?? null;
  const restored = await loadCachedDriveTokenAsync(
    expectedEmail ?? auth.currentUser?.email ?? boundEmail
  );
  if (restored) {
    cachedAccessToken = restored;
  }
  return restored;
};

export const logoutGoogle = async (): Promise<void> => {
  await auth.signOut();
  setCachedAccessToken(null);
};

