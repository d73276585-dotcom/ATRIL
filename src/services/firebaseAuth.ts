import {
  clearCachedDriveToken,
  clearDriveLinkFlags,
  DRIVE_TOKEN_RENEWAL_MARGIN_MS,
  getBoundGoogleAccount,
  getCachedDriveTokenInfo,
  getStoredDriveUserEmail,
  isDriveLinkedFlag,
  isDriveTokenExpiringSoon,
  loadCachedDriveToken,
  loadCachedDriveTokenAsync,
  loadCachedDriveTokenInfoAsync,
  saveCachedDriveToken,
  setDriveLinkedFlag,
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
const DEFAULT_GOOGLE_OAUTH_CLIENT_ID =
  '969153540084-n2d0icr933jc4ivkrm8b064evp2rdk4g.apps.googleusercontent.com';
const GOOGLE_CLIENT_ID = (
  import.meta.env?.VITE_GOOGLE_CLIENT_ID ||
  DEFAULT_GOOGLE_OAUTH_CLIENT_ID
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

const DRIVE_TOKEN_REQUEST_COOLDOWN_MS = 3_000;

let inFlightSignInPromise: Promise<GoogleSignInOutcome | null> | null = null;
let inFlightSilentRenewalPromise: Promise<string | null> | null = null;
let gisScriptLoadPromise: Promise<void> | null = null;
let isRequestingDriveToken = false;
let lastDriveTokenRequestAt = 0;
let lastInteractiveSignInAt = 0;

export function isDriveTokenRequestInFlight(): boolean {
  return isRequestingDriveToken;
}

export function resetDriveTokenRequestGuardForTests(): void {
  isRequestingDriveToken = false;
  lastDriveTokenRequestAt = 0;
  lastInteractiveSignInAt = 0;
  inFlightSignInPromise = null;
  inFlightSilentRenewalPromise = null;
}

export interface SilentDriveRenewalState {
  requiresInteraction: boolean;
  errorCode: string | null;
  errorMessage: string | null;
}

let silentRenewalState: SilentDriveRenewalState = {
  requiresInteraction: false,
  errorCode: null,
  errorMessage: null,
};

export function getSilentDriveRenewalState(): SilentDriveRenewalState {
  return { ...silentRenewalState };
}

export function resetSilentDriveRenewalState(): void {
  silentRenewalState = {
    requiresInteraction: false,
    errorCode: null,
    errorMessage: null,
  };
}

export function isInteractiveAuthRequiredCode(code: string | null | undefined): boolean {
  const norm = (code || '').trim().toLowerCase();
  return (
    norm === 'interaction_required' ||
    norm === 'login_required' ||
    norm === 'consent_required' ||
    norm === 'access_denied' ||
    norm === 'popup_failed_to_open' ||
    norm === 'popup_closed' ||
    norm === 'auth/popup-blocked' ||
    norm === 'auth/popup-closed-by-user'
  );
}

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

function setCachedAccessToken(
  token: string | null,
  email?: string | null,
  ttlMs?: number
): void {
  cachedAccessToken = token;
  if (token) {
    saveCachedDriveToken(token, email, ttlMs);
    resetSilentDriveRenewalState();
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
    msg.includes('popup_blocked') ||
    msg.includes('failed to open popup window') ||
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

export const preloadGoogleGis = (): void => {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const win = window as unknown as GoogleAccountsWindow;
  if (win.google?.accounts?.oauth2?.initTokenClient) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  void ensureGisLoaded().catch(() => {});
};

export const initAuth = (
  onAuthSuccess?: (user: User, token: string) => void,
  onAuthFailure?: () => void
) => {
  let active = true;
  preloadGoogleGis();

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
  if (typeof window === 'undefined') {
    throw new Error('Google Sign-In solo está disponible en el navegador.');
  }

  const win = window as unknown as GoogleAccountsWindow;
  if (win.google?.accounts?.oauth2?.initTokenClient) {
    return win.google;
  }

  if (typeof document === 'undefined') {
    throw new Error('Google Sign-In solo está disponible en el navegador.');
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
      loadCachedDriveToken(currentUser?.email || loginHint || null);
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

  if (isRequestingDriveToken) {
    if (inFlightSilentRenewalPromise) {
      await inFlightSilentRenewalPromise.catch(() => null);
    }
    if (isRequestingDriveToken) {
      return null;
    }
  }

  if (Date.now() - lastInteractiveSignInAt < DRIVE_TOKEN_REQUEST_COOLDOWN_MS) {
    return null;
  }

  inFlightSignInPromise = (async (): Promise<GoogleSignInOutcome | null> => {
    isRequestingDriveToken = true;
    lastInteractiveSignInAt = Date.now();
    let signInSucceeded = false;
    try {
      if (!GOOGLE_CLIENT_ID) {
        throw new Error('Falta configurar el ID de cliente OAuth de Google.');
      }

      const syncGis =
        typeof window !== 'undefined'
          ? (window as unknown as GoogleAccountsWindow).google
          : undefined;
      const g = syncGis?.accounts?.oauth2?.initTokenClient
        ? syncGis
        : await ensureGisLoaded();
      const oauth2 = g.accounts?.oauth2;
      if (!oauth2?.initTokenClient) {
        throw new Error('El cliente OAuth de Google no está disponible.');
      }

      const tokenResponse = await new Promise<GisTokenResponse>((resolve, reject) => {
        let settled = false;
        const safetyTimer = setTimeout(() => {
          finishError(
            new Error(
              'No se recibió respuesta de Google a tiempo. Intenta conectar nuevamente.'
            )
          );
        }, 60_000);

        const finishSuccess = (resp: GisTokenResponse) => {
          if (settled) return;
          settled = true;
          clearTimeout(safetyTimer);
          resolve(resp);
        };

        const finishError = (err: Error) => {
          if (settled) return;
          settled = true;
          clearTimeout(safetyTimer);
          reject(err);
        };

        let retriedEmptyPrompt = false;
        let activePrompt =
          forcePrompt || silentRenewalState.requiresInteraction ? 'select_account' : '';

        try {
          const client = oauth2.initTokenClient({
            client_id: GOOGLE_CLIENT_ID,
            scope: [...WORKSPACE_SCOPES, 'openid', 'email', 'profile'].join(' '),
            ...(loginHint?.trim() ? { hint: loginHint.trim() } : {}),
            callback: (resp) => {
              try {
                if (resp?.error || !resp?.access_token) {
                  finishError(
                    new Error(
                      resp?.error_description ||
                        'No se pudo obtener el token de acceso de Google Drive.'
                    )
                  );
                  return;
                }
                finishSuccess(resp);
              } catch {
                finishError(new Error('No se pudo obtener el token de acceso de Google Drive.'));
              }
            },
            error_callback: (err) => {
              try {
                const type = String(err?.type || '').toLowerCase();
                const rawMsg = String(err?.message || '').toLowerCase();
                const isPopupBlocked =
                  type === 'popup_failed_to_open' ||
                  rawMsg.includes('failed to open popup window') ||
                  rawMsg.includes('popup_failed_to_open') ||
                  rawMsg.includes('popup_blocked') ||
                  rawMsg.includes('popup-blocked');

                if (isPopupBlocked && activePrompt !== '' && !retriedEmptyPrompt) {
                  retriedEmptyPrompt = true;
                  activePrompt = '';
                  client.requestAccessToken({
                    prompt: '',
                    ...(loginHint?.trim() ? { hint: loginHint.trim() } : {}),
                  });
                  return;
                }

                if (type === 'popup_closed') {
                  finishError(
                    new Error(
                      'Se cerró la ventana de acceso de Google antes de completar la conexión.'
                    )
                  );
                  return;
                }
                if (
                  isPopupBlocked ||
                  rawMsg.includes('window.closed') ||
                  rawMsg.includes('cross-origin-opener-policy')
                ) {
                  finishError(
                    new Error(
                      'El navegador bloqueó la ventana emergente de Google. Habilita las ventanas emergentes en tu navegador e intenta de nuevo.'
                    )
                  );
                  return;
                }
                finishError(
                  new Error(err?.message || 'No se pudo completar la conexión con Google.')
                );
              } catch {
                finishError(new Error('No se pudo completar la conexión con Google.'));
              }
            },
          });

          client.requestAccessToken({
            prompt: activePrompt,
            ...(loginHint?.trim() ? { hint: loginHint.trim() } : {}),
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message.toLowerCase() : '';
          const isPopupBlocked =
            msg.includes('failed to open popup window') ||
            msg.includes('popup_failed_to_open') ||
            msg.includes('popup_blocked') ||
            msg.includes('popup-blocked');

          if (isPopupBlocked) {
            if (activePrompt !== '' && !retriedEmptyPrompt) {
              try {
                retriedEmptyPrompt = true;
                activePrompt = '';
                const retryClient = oauth2.initTokenClient({
                  client_id: GOOGLE_CLIENT_ID,
                  scope: [...WORKSPACE_SCOPES, 'openid', 'email', 'profile'].join(' '),
                  ...(loginHint?.trim() ? { hint: loginHint.trim() } : {}),
                  callback: (resp) => {
                    if (resp?.error || !resp?.access_token) {
                      finishError(
                        new Error(
                          resp?.error_description ||
                            'No se pudo obtener el token de acceso de Google Drive.'
                        )
                      );
                      return;
                    }
                    finishSuccess(resp);
                  },
                  error_callback: () => {
                    finishError(
                      new Error(
                        'El navegador bloqueó la ventana emergente de Google. Habilita las ventanas emergentes en tu navegador e intenta de nuevo.'
                      )
                    );
                  },
                });
                retryClient.requestAccessToken({
                  prompt: '',
                  ...(loginHint?.trim() ? { hint: loginHint.trim() } : {}),
                });
                return;
              } catch {
                finishError(
                  new Error(
                    'El navegador bloqueó la ventana emergente de Google. Habilita las ventanas emergentes en tu navegador e intenta de nuevo.'
                  )
                );
                return;
              }
            }
            finishError(
              new Error(
                'El navegador bloqueó la ventana emergente de Google. Habilita las ventanas emergentes en tu navegador e intenta de nuevo.'
              )
            );
          } else if (msg.includes('window.closed') || msg.includes('cross-origin-opener-policy')) {
            finishError(
              new Error(
                'El navegador restringió la ventana emergente de Google. Habilita las ventanas emergentes e intenta de nuevo.'
              )
            );
          } else {
            finishError(
              err instanceof Error
                ? err
                : new Error('No se pudo abrir la ventana de acceso de Google.')
            );
          }
        }
      });

      const token = tokenResponse.access_token;
      if (!token) {
        throw new Error('No se recibió el token de Google Drive.');
      }

      const ttlMs =
        typeof tokenResponse.expires_in === 'number' && tokenResponse.expires_in > 0
          ? tokenResponse.expires_in * 1000
          : undefined;

      const user = await fetchGoogleUserProfile(token, loginHint);
      currentAuthUser = user;
      saveStoredAuthUser(user);
      setDriveLinkedFlag(true, user.email || loginHint);
      setCachedAccessToken(token, user.email || loginHint, ttlMs);
      resetSilentDriveRenewalState();
      signInSucceeded = true;

      return {
        status: 'success',
        user,
        accessToken: token,
      };
    } finally {
      isRequestingDriveToken = false;
      lastInteractiveSignInAt = signInSucceeded ? Date.now() : 0;
      inFlightSignInPromise = null;
    }
  })();

  return inFlightSignInPromise;
};

export interface EnsureSilentTokenOptions {
  force?: boolean;
  expectedEmail?: string | null;
  marginMs?: number;
  /** Must be true (direct user button click) to allow GIS requestAccessToken */
  userInitiated?: boolean;
  /** Internal escape hatch for immediate 401/403 retry inside validateAndRefreshDriveToken */
  bypassCooldown?: boolean;
}

/**
 * Returns an unexpired cached Google Drive token safely, and ONLY invokes GIS
 * `requestAccessToken` when `userInitiated: true` (explicit user click on sync/connect),
 * guarded by `isRequestingDriveToken` and a minimum cooldown to avoid blocked popups or loops.
 */
export const ensureDriveTokenSilently = async (
  options?: EnsureSilentTokenOptions
): Promise<string | null> => {
  const marginMs = options?.marginMs ?? DRIVE_TOKEN_RENEWAL_MARGIN_MS;
  const force = Boolean(options?.force);
  const userInitiated = Boolean(options?.userInitiated);
  const effectiveEmail = (
    options?.expectedEmail ??
    getStoredDriveUserEmail() ??
    currentAuthUser?.email ??
    getBoundGoogleAccount()?.email ??
    ''
  )
    .trim()
    .toLowerCase();

  let tokenInfo = getCachedDriveTokenInfo(effectiveEmail || null);
  if (!tokenInfo && !force) {
    tokenInfo = await loadCachedDriveTokenInfoAsync(effectiveEmail || null);
  }

  if (!force && tokenInfo && !isDriveTokenExpiringSoon(tokenInfo.expiresAt, marginMs)) {
    cachedAccessToken = tokenInfo.token;
    resetSilentDriveRenewalState();
    return tokenInfo.token;
  }

  const fallbackValidToken =
    !force && tokenInfo && tokenInfo.expiresAt > Date.now() ? tokenInfo.token : null;

  // Never call tokenClient.requestAccessToken automatically outside explicit user clicks
  if (!userInitiated) {
    return fallbackValidToken;
  }

  if (!isDriveLinkedFlag()) {
    return fallbackValidToken;
  }

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return fallbackValidToken;
  }

  if (!GOOGLE_CLIENT_ID || typeof window === 'undefined') {
    return fallbackValidToken;
  }

  if (inFlightSignInPromise) {
    try {
      const outcome = await inFlightSignInPromise;
      if (outcome?.accessToken) {
        return outcome.accessToken;
      }
    } catch {
      // Fall through to check cache/silent state
    }
  }

  if (inFlightSilentRenewalPromise) {
    return inFlightSilentRenewalPromise;
  }

  if (isRequestingDriveToken) {
    return fallbackValidToken;
  }

  if (!options?.bypassCooldown && Date.now() - lastDriveTokenRequestAt < DRIVE_TOKEN_REQUEST_COOLDOWN_MS) {
    return fallbackValidToken;
  }

  inFlightSilentRenewalPromise = (async (): Promise<string | null> => {
    isRequestingDriveToken = true;
    lastDriveTokenRequestAt = Date.now();
    try {
      const g = await ensureGisLoaded();
      const oauth2 = g.accounts?.oauth2;
      if (!oauth2?.initTokenClient) {
        return fallbackValidToken;
      }

      const hintEmail = effectiveEmail || getStoredDriveUserEmail() || '';

      const resp = await new Promise<GisTokenResponse | null>((resolve) => {
        let settled = false;
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          resolve(null);
        }, 12_000);

        const finish = (value: GisTokenResponse | null) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(value);
        };

        try {
          const client = oauth2.initTokenClient({
            client_id: GOOGLE_CLIENT_ID,
            scope: [...WORKSPACE_SCOPES, 'openid', 'email', 'profile'].join(' '),
            ...(hintEmail ? { hint: hintEmail } : {}),
            callback: (tokenResp) => {
              try {
                if (tokenResp?.error || !tokenResp?.access_token) {
                  const errCode = (tokenResp?.error || '').trim().toLowerCase();
                  if (isInteractiveAuthRequiredCode(errCode)) {
                    silentRenewalState = {
                      requiresInteraction: true,
                      errorCode: errCode,
                      errorMessage:
                        tokenResp?.error_description ||
                        'Se requiere autorizar nuevamente tu cuenta de Google.',
                    };
                  }
                  finish(null);
                  return;
                }
                finish(tokenResp);
              } catch {
                finish(null);
              }
            },
            error_callback: (err) => {
              try {
                const errType = String(err?.type || '').trim().toLowerCase();
                if (isInteractiveAuthRequiredCode(errType)) {
                  silentRenewalState = {
                    requiresInteraction: true,
                    errorCode: errType,
                    errorMessage:
                      err?.message ||
                      'Se requiere confirmar el acceso con Google para sincronizar.',
                  };
                }
              } catch {
                // ignore unexpected COOP/window property read error
              }
              finish(null);
            },
          });

          client.requestAccessToken({
            prompt: '',
            ...(hintEmail ? { hint: hintEmail } : {}),
          });
        } catch {
          finish(null);
        }
      });

      if (!resp?.access_token) {
        return fallbackValidToken;
      }

      const ttlMs =
        typeof resp.expires_in === 'number' && resp.expires_in > 0
          ? resp.expires_in * 1000
          : undefined;
      const emailToSave = hintEmail || currentAuthUser?.email || '';
      setCachedAccessToken(resp.access_token, emailToSave || null, ttlMs);
      if (emailToSave) {
        setDriveLinkedFlag(true, emailToSave);
      }

      if (!currentAuthUser && emailToSave) {
        currentAuthUser = {
          uid: emailToSave,
          email: emailToSave,
          displayName: getBoundGoogleAccount()?.displayName ?? emailToSave,
        };
        saveStoredAuthUser(currentAuthUser);
      }

      resetSilentDriveRenewalState();
      return resp.access_token;
    } catch {
      // Never propagate uncaught network/script-loading errors during renewal
      return fallbackValidToken;
    } finally {
      isRequestingDriveToken = false;
      lastDriveTokenRequestAt = Date.now();
      inFlightSilentRenewalPromise = null;
    }
  })();

  return inFlightSilentRenewalPromise;
};

export const getAccessToken = async (expectedEmail?: string | null): Promise<string | null> => {
  const emailHint = expectedEmail ?? currentAuthUser?.email ?? getBoundGoogleAccount()?.email ?? null;
  const info =
    getCachedDriveTokenInfo(emailHint) ||
    (await loadCachedDriveTokenInfoAsync(emailHint));
  if (info && info.expiresAt > Date.now()) {
    cachedAccessToken = info.token;
    return info.token;
  }
  const restored = await loadCachedDriveTokenAsync(emailHint);
  if (restored) {
    cachedAccessToken = restored;
  }
  return restored;
};

export interface ValidateDriveTokenOptions {
  expectedEmail?: string | null;
  userInitiated?: boolean;
  forceRefresh?: boolean;
  verifyLive?: boolean;
  allowInteractiveFallback?: boolean;
}

async function verifyDriveTokenLive(
  token: string,
  expectedEmail?: string | null
): Promise<'valid' | 'invalid' | 'network_error'> {
  try {
    const res = await fetch(
      'https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)',
      {
        method: 'GET',
        mode: 'cors',
        cache: 'no-store',
        headers: {
          Authorization: `Bearer ${token}`,
        },
      }
    );
    if (res.status === 401 || res.status === 403) {
      return 'invalid';
    }
    if (!res.ok) {
      return 'valid';
    }
    const data = (await res.json().catch(() => null)) as {
      user?: { emailAddress?: string };
    } | null;
    const tokenEmail = (data?.user?.emailAddress || '').trim().toLowerCase();
    const normExpected = (expectedEmail || '').trim().toLowerCase();
    if (normExpected && tokenEmail && tokenEmail !== normExpected) {
      return 'invalid';
    }
    return 'valid';
  } catch {
    return 'network_error';
  }
}

export const validateAndRefreshDriveToken = async (
  options?: ValidateDriveTokenOptions
): Promise<string | null> => {
  const effectiveEmail =
    options?.expectedEmail ??
    getStoredDriveUserEmail() ??
    currentAuthUser?.email ??
    getBoundGoogleAccount()?.email ??
    null;
  const userInitiated = Boolean(options?.userInitiated);

  if (!options?.forceRefresh) {
    const candidate = await ensureDriveTokenSilently({
      force: false,
      expectedEmail: effectiveEmail,
      userInitiated,
    });
    if (candidate) {
      if (!options?.verifyLive) {
        return candidate;
      }
      const status = await verifyDriveTokenLive(candidate, effectiveEmail);
      if (status !== 'invalid') {
        return candidate;
      }
      invalidateAccessToken();
    }
  } else {
    invalidateAccessToken();
  }

  const refreshed = await ensureDriveTokenSilently({
    force: true,
    expectedEmail: effectiveEmail,
    userInitiated,
    bypassCooldown: true,
  });
  if (refreshed) {
    return refreshed;
  }

  if (userInitiated && options?.allowInteractiveFallback) {
    try {
      const outcome = await googleSignIn({
        loginHint: effectiveEmail || undefined,
        forcePrompt: false,
      });
      if (outcome?.accessToken) {
        return outcome.accessToken;
      }
    } catch {
      return null;
    }
  }

  return null;
};

export const logoutGoogle = async (): Promise<void> => {
  const tokenToRevoke = cachedAccessToken;
  currentAuthUser = null;
  saveStoredAuthUser(null);
  clearDriveLinkFlags();
  resetSilentDriveRenewalState();
  isRequestingDriveToken = false;
  lastDriveTokenRequestAt = 0;
  lastInteractiveSignInAt = 0;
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
