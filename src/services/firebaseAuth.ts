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
// Access token is strictly kept in JS memory only (never localStorage or sessionStorage).
let cachedAccessToken: string | null = null;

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

function isEmbeddedIframe(): boolean {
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
      if (cachedAccessToken) {
        if (onAuthSuccess) onAuthSuccess(user, cachedAccessToken);
      } else if (!isSigningIn) {
        cachedAccessToken = null;
        if (onAuthFailure) onAuthFailure();
      }
    } else {
      cachedAccessToken = null;
      if (onAuthFailure) onAuthFailure();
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
      cachedAccessToken = token;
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

  const provider = buildGoogleProvider(loginHint);
  try {
    isSigningIn = true;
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
    cachedAccessToken = credential.accessToken;
    return {
      status: 'success',
      user: result.user,
      accessToken: cachedAccessToken,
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
          return { status: 'redirecting' };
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
  }
};

export const getAccessToken = async (): Promise<string | null> => {
  return cachedAccessToken;
};

export const logoutGoogle = async (): Promise<void> => {
  await auth.signOut();
  cachedAccessToken = null;
};
