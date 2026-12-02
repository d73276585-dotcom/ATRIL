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

export interface AtrilGoogleUser {
  uid: string;
  email: string | null;
  displayName: string | null;
}

export type User = AtrilGoogleUser;

const GIS_USER_STORAGE_KEY = 'atril_gis_auth_user_v1';
const DRIVE_TOKEN_STORAGE_KEY = 'atril_drive_session_token_v1';
const GOOGLE_CLIENT_ID = (
  import.meta.env?.VITE_GOOGLE_CLIENT_ID ||
  firebaseConfig.oAuthClientId ||
  ''
).trim();

interface GisTokenResponse {
  access_token?: string;
  expires_in?: number;
  scope?: string;
  error?: string;
  error_description?: string;
}

interface GisErrorResponse {
  type?: string;
  message?: string;
}

interface GisTokenClient {
  requestAccessToken: (overrideConfig?: {
    prompt?: string;
    hint?: string;
  }) => void;
}

interface GoogleAccountsWindow {
  google?: {
    accounts?: {
      oauth2?: {
        initTokenClient: (config: {
          client_id: string;
          scope: string;
          hint?: string;
          prompt?: string;
          callback: (resp: GisTokenResponse) => void;
          error_callback?: (err: GisErrorResponse) => void;
        }) => GisTokenClient;
        revoke?: (token: string, done?: () => void) => void;
      };
    };
  };
}

let inFlightSignInPromise: Promise<GoogleSignInOutcome | null> | null = null;
let gisScriptLoadPromise: Promise<void> | null = null;

function loadStoredAuthUser(): AtrilGoogleUser | null {
  if (typeof window === 'undefined') return null;
  for (const storage of [window.sessionStorage, window.localStorage]) {
    try {
      const raw = storage.getItem(GIS_USER_STORAGE_KEY);
      if (!raw) continue;
      const parsed = JSON.parse(raw) as Partial<AtrilGoogleUser>;
      if (parsed && typeof parsed.email === 'string' && parsed.email.trim()) {
        return {
          uid: parsed.uid || parsed.email.trim().toLowerCase(),
          email: parsed.email.trim().toLowerCase(),
          displayName: parsed.displayName ?? null,
        };
      }
    } catch {
      // ignore storage errors
    }
  }
  const bound = getBoundGoogleAccount();
  if (bound?.email) {
    return {
      uid: bound.email.trim().toLowerCase(),
      email: bound.email.trim().toLowerCase(),
      displayName: bound.displayName ?? null,
    };
  }
  return null;
}

function saveStoredAuthUser(user: AtrilGoogleUser | null): void {
  if (typeof window === 'undefined') return;
  for (const storage of [window.sessionStorage, window.localStorage]) {
    try {
      if (user) {
        storage.setItem(GIS_USER_STORAGE_KEY, JSON.stringify(user));
      } else {
        storage.removeItem(GIS_USER_STORAGE_KEY);
      }
    } catch {
      // ignore storage restrictions
    }
  }
}

// Short-lived Drive token restored from sessionStorage / IndexedDB while unexpired (~50m TTL)
let cachedAccessToken: string | null = loadCachedDriveToken();
let currentAuthUser: AtrilGoogleUser | null = loadStoredAuthUser();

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

export const getCurrentAuthUser = (): User | null => {
  if (!currentAuthUser) {
    currentAuthUser = loadStoredAuthUser();
  }
  return currentAuthUser;
};

/**
 * Restores persisted local Drive OAuth token & bound Google identity asynchronously
 * without relying on Firebase Auth IndexedDB polling (prevents DB_TIMEOUT).
 */
export const waitForAuthReady = async (_timeoutMs = 1500): Promise<User | null> => {
  const user = getCurrentAuthUser();
  const effectiveEmail = user?.email ?? getBoundGoogleAccount()?.email ?? null;
  if (!cachedAccessToken && effectiveEmail) {
    cachedAccessToken = await loadCachedDriveTokenAsync(effectiveEmail);
  }
  return getCurrentAuthUser();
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
    code === 'auth/web-storage-unsupported' ||
    code === 'popup_failed_to_open' ||
    code === 'popup_closed'
  ) {
    return true;
  }

  return (
    msg.includes('cross-origin-opener-policy') ||
    msg.includes('window.closed') ||
    msg.includes('popup-closed-by-user') ||
    msg.includes('popup-blocked') ||
    msg.includes('popup_failed_to_open') ||
    msg.includes('popup_closed')
  );
}

export function shouldUseRedirectFallback(err: unknown): boolean {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: string }).code).toLowerCase()
      : '';
  if (
    code === 'auth/popup-closed-by-user' ||
    code === 'auth/cancelled-popup-request' ||
    code === 'popup_closed'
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
  let active = true;

  const hydrate = async () => {
    try {
      const boundEmail = getBoundGoogleAccount()?.email ?? null;
      const user = getCurrentAuthUser();
      const token =
        cachedAccessToken ||
        loadCachedDriveToken(user?.email ?? boundEmail) ||
        (await loadCachedDriveTokenAsync(user?.email ?? boundEmail));
      if (!active) return;

      if (token) {
        cachedAccessToken = token;
        const effectiveUser =
          user ??
          (boundEmail
            ? {
                uid: boundEmail.trim().toLowerCase(),
                email: boundEmail.trim().toLowerCase(),
                displayName: getBoundGoogleAccount()?.displayName ?? boundEmail,
              }
            : null);
        if (effectiveUser) {
          currentAuthUser = effectiveUser;
          if (onAuthSuccess) onAuthSuccess(effectiveUser, token);
        }
      } else if (onAuthFailure) {
        cachedAccessToken = null;
        onAuthFailure();
      }
    } catch {
      if (active && onAuthFailure) {
        cachedAccessToken = null;
        onAuthFailure();
      }
    }
  };

  void hydrate().catch(() => {});

  const onStorage = (event: StorageEvent) => {
    if (
      event.key !== null &&
      event.key !== DRIVE_TOKEN_STORAGE_KEY &&
      event.key !== GIS_USER_STORAGE_KEY
    ) {
      return;
    }
    const nextUser = loadStoredAuthUser();
    const nextToken = loadCachedDriveToken(nextUser?.email ?? getBoundGoogleAccount()?.email);
    currentAuthUser = nextUser;
    cachedAccessToken = nextToken;
    if (nextToken && nextUser) {
      if (onAuthSuccess) onAuthSuccess(nextUser, nextToken);
    } else if (!nextToken && onAuthFailure) {
      onAuthFailure();
    }
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('storage', onStorage);
  }

  return () => {
    active = false;
    if (typeof window !== 'undefined') {
      window.removeEventListener('storage', onStorage);
    }
  };
};

export interface GoogleSignInOutcome {
  status: 'success' | 'redirecting';
  user?: User;
  accessToken?: string;
}

/**
 * Redirect auth handler is disabled: ATRIL uses in-page Google Identity Services (GIS)
 * OAuth tokens directly and never navigates to firebaseapp.com/__/auth/handler.
 */
export const consumeRedirectAuthResult = async (): Promise<{
  user: User;
  accessToken: string | null;
} | null> => {
  return null;
};

async function ensureGisLoaded(): Promise<NonNullable<GoogleAccountsWindow['google']>> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    throw new Error('Google Sign-In solo está disponible en el navegador.');
  }

  const win = window as unknown as GoogleAccountsWindow;
  if (win.google?.accounts?.oauth2?.initTokenClient) {
    return win.google;
  }

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new Error('Necesitas conexión a internet para conectar tu cuenta de Google.');
  }

  if (!gisScriptLoadPromise) {
    gisScriptLoadPromise = new Promise<void>((resolve, reject) => {
      const existingScript = document.querySelector<HTMLScriptElement>(
        'script[src*="accounts.google.com/gsi/client"]'
      );

      const waitUntilReady = () => {
        const startedAt = Date.now();
        const poll = () => {
          const g = (window as unknown as GoogleAccountsWindow).google;
          if (g?.accounts?.oauth2?.initTokenClient) {
            resolve();
            return;
          }
          if (Date.now() - startedAt > 8000) {
            reject(new Error('No se pudo inicializar Google Identity Services.'));
            return;
          }
          setTimeout(poll, 80);
        };
        poll();
      };

      if (existingScript) {
        if ((window as unknown as GoogleAccountsWindow).google?.accounts?.oauth2?.initTokenClient) {
          resolve();
          return;
        }
        existingScript.addEventListener('load', waitUntilReady, { once: true });
        existingScript.addEventListener(
          'error',
          () => reject(new Error('No se pudo cargar el servicio de autenticación de Google.')),
          { once: true }
        );
        waitUntilReady();
        return;
      }

      const script = document.createElement('script');
      script.src = 'https://accounts.google.com/gsi/client';
      script.async = true;
      script.defer = true;
      script.onload = waitUntilReady;
      script.onerror = () =>
        reject(new Error('No se pudo cargar el servicio de autenticación de Google.'));
      document.head.appendChild(script);
    }).finally(() => {
      gisScriptLoadPromise = null;
    });
  }

  await gisScriptLoadPromise;
  const loaded = (window as unknown as GoogleAccountsWindow).google;
  if (!loaded?.accounts?.oauth2?.initTokenClient) {
    throw new Error('Google Identity Services no está disponible en este momento.');
  }
  return loaded;
}

async function fetchGoogleUserProfile(
  accessToken: string,
  fallbackHint?: string
): Promise<AtrilGoogleUser> {
  try {
    const res = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (res.ok) {
      const data = (await res.json()) as {
        sub?: string;
        email?: string;
        name?: string;
      };
      if (data.email?.trim()) {
        const cleanEmail = data.email.trim().toLowerCase();
        return {
          uid: (data.sub || cleanEmail).trim(),
          email: cleanEmail,
          displayName: data.name?.trim() || cleanEmail,
        };
      }
    }
  } catch {
    // Fallback to Drive about user endpoint
  }

  try {
    const driveRes = await fetch(
      'https://www.googleapis.com/drive/v3/about?fields=user(emailAddress,displayName,permissionId)',
      { headers: { Authorization: `Bearer ${accessToken}` } }
    );
    if (driveRes.ok) {
      const data = (await driveRes.json()) as {
        user?: { emailAddress?: string; displayName?: string; permissionId?: string };
      };
      if (data.user?.emailAddress?.trim()) {
        const cleanEmail = data.user.emailAddress.trim().toLowerCase();
        return {
          uid: (data.user.permissionId || cleanEmail).trim(),
          email: cleanEmail,
          displayName: data.user.displayName?.trim() || cleanEmail,
        };
      }
    }
  } catch {
    // Fallback to bound email hint
  }

  const bound = getBoundGoogleAccount();
  const fallbackEmail = (fallbackHint || bound?.email || '').trim().toLowerCase() || null;
  return {
    uid: fallbackEmail || 'google-user',
    email: fallbackEmail,
    displayName: bound?.displayName || fallbackEmail,
  };
}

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
  const forcePrompt =
    typeof hintOrOptions === 'object' && hintOrOptions !== null
      ? Boolean(hintOrOptions.forcePrompt)
      : false;

  // Reuse active unexpired token + stored Google account without triggering OAuth UI
  if (!forcePrompt) {
    const currentUser = getCurrentAuthUser();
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

  inFlightSignInPromise = (async (): Promise<GoogleSignInOutcome | null> => {
    try {
      if (!GOOGLE_CLIENT_ID) {
        throw new Error('Falta configurar el ID de cliente OAuth de Google.');
      }

      const g = await ensureGisLoaded();
      const oauth2 = g.accounts?.oauth2;
      if (!oauth2?.initTokenClient) {
        throw new Error('El cliente OAuth de Google no está disponible.');
      }

      const tokenResponse = await new Promise<GisTokenResponse>((resolve, reject) => {
        let settled = false;
        const finishError = (err: Error) => {
          if (settled) return;
          settled = true;
          reject(err);
        };

        const client = oauth2.initTokenClient({
          client_id: GOOGLE_CLIENT_ID,
          scope: [...WORKSPACE_SCOPES, 'openid', 'email', 'profile'].join(' '),
          ...(loginHint?.trim() ? { hint: loginHint.trim() } : {}),
          callback: (resp) => {
            if (settled) return;
            settled = true;
            if (resp.error || !resp.access_token) {
              finishError(
                new Error(
                  resp.error_description ||
                    'No se pudo obtener el token de acceso de Google Drive.'
                )
              );
              return;
            }
            resolve(resp);
          },
          error_callback: (err) => {
            const type = String(err?.type || '').toLowerCase();
            if (type === 'popup_closed') {
              finishError(
                new Error('Se cerró la ventana de acceso de Google antes de completar la conexión.')
              );
              return;
            }
            if (type === 'popup_failed_to_open') {
              finishError(
                new Error(
                  'El navegador bloqueó la ventana de inicio de sesión de Google. Permite las ventanas emergentes e intenta de nuevo.'
                )
              );
              return;
            }
            finishError(
              new Error(err?.message || 'No se pudo completar la conexión con Google.')
            );
          },
        });

        client.requestAccessToken({
          prompt: forcePrompt ? 'select_account' : loginHint?.trim() ? '' : 'select_account',
          ...(loginHint?.trim() ? { hint: loginHint.trim() } : {}),
        });
      });

      const token = tokenResponse.access_token;
      if (!token) {
        throw new Error('No se recibió el token de Google Drive.');
      }

      const user = await fetchGoogleUserProfile(token, loginHint);
      currentAuthUser = user;
      saveStoredAuthUser(user);
      setCachedAccessToken(token, user.email);

      return {
        status: 'success',
        user,
        accessToken: token,
      };
    } finally {
      inFlightSignInPromise = null;
    }
  })();

  return inFlightSignInPromise;
};

export const getAccessToken = async (expectedEmail?: string | null): Promise<string | null> => {
  if (cachedAccessToken) return cachedAccessToken;
  const boundEmail = getBoundGoogleAccount()?.email ?? null;
  const restored = await loadCachedDriveTokenAsync(
    expectedEmail ?? currentAuthUser?.email ?? boundEmail
  );
  if (restored) {
    cachedAccessToken = restored;
  }
  return restored;
};

export const logoutGoogle = async (): Promise<void> => {
  const tokenToRevoke = cachedAccessToken;
  currentAuthUser = null;
  saveStoredAuthUser(null);
  setCachedAccessToken(null);

  if (tokenToRevoke && typeof window !== 'undefined') {
    try {
      const g = (window as unknown as GoogleAccountsWindow).google;
      g?.accounts?.oauth2?.revoke?.(tokenToRevoke);
    } catch {
      // ignore revoke errors offline
    }
  }
};
