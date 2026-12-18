import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ensureDriveTokenSilently,
  getAccessToken,
  getSilentDriveRenewalState,
  googleSignIn,
  isDriveTokenRequestInFlight,
  logoutGoogle,
  resetDriveTokenRequestGuardForTests,
  resetSilentDriveRenewalState,
  validateAndRefreshDriveToken,
} from './firebaseAuth';
import {
  clearCachedDriveToken,
  clearDriveLinkFlags,
  getCachedDriveTokenInfo,
  getStoredDriveUserEmail,
  isDriveLinkedFlag,
  isDriveTokenExpiringSoon,
  saveCachedDriveToken,
  setDriveLinkedFlag,
  WORKSPACE_STORAGE_KEYS,
} from '../utils/deviceStorage';

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (k: string) => store.get(k) ?? null,
    key: (i: number) => Array.from(store.keys())[i] ?? null,
    removeItem: (k: string) => {
      store.delete(k);
    },
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
  };
}

test('ensureDriveTokenSilently NEVER calls requestAccessToken automatically and renews only when userInitiated: true', async () => {
  const origLocal = (globalThis as { localStorage?: Storage }).localStorage;
  const origSession = (globalThis as { sessionStorage?: Storage }).sessionStorage;
  const origWindow = (globalThis as { window?: unknown }).window;

  const localStore = createMemoryStorage();
  const sessionStore = createMemoryStorage();
  const requests: Array<{ prompt?: string; hint?: string }> = [];

  (globalThis as { localStorage?: Storage }).localStorage = localStore;
  (globalThis as { sessionStorage?: Storage }).sessionStorage = sessionStore;
  (globalThis as { window?: unknown }).window = {
    google: {
      accounts: {
        oauth2: {
          initTokenClient: (config: {
            hint?: string;
            callback: (resp: { access_token?: string; expires_in?: number; error?: string }) => void;
          }) => ({
            requestAccessToken: (override?: { prompt?: string; hint?: string }) => {
              requests.push({
                prompt: override?.prompt,
                hint: override?.hint ?? config.hint,
              });
              config.callback({
                access_token: 'ya29.silent_renewed_token',
                expires_in: 3600,
              });
            },
          }),
        },
      },
    },
  };

  try {
    clearDriveLinkFlags();
    clearCachedDriveToken();
    resetSilentDriveRenewalState();
    resetDriveTokenRequestGuardForTests();

    // 1) Token with 20 minutes left -> reused with 0 GIS requests
    saveCachedDriveToken('ya29.fresh_token', 'musico@gmail.com', 20 * 60 * 1000);
    assert.equal(localStore.getItem(WORKSPACE_STORAGE_KEYS.DRIVE_LINKED_KEY), 'true');
    assert.equal(getStoredDriveUserEmail(), 'musico@gmail.com');

    const reused = await ensureDriveTokenSilently();
    assert.equal(reused, 'ya29.fresh_token');
    assert.equal(requests.length, 0);

    // 2) Expiring token WITHOUT userInitiated -> NEVER calls requestAccessToken (prevents blocked popup warning)
    saveCachedDriveToken('ya29.expiring_soon', 'musico@gmail.com', 3 * 60 * 1000);
    assert.equal(
      isDriveTokenExpiringSoon(getCachedDriveTokenInfo('musico@gmail.com')?.expiresAt),
      true
    );
    const autoNoPopup = await ensureDriveTokenSilently();
    assert.equal(autoNoPopup, 'ya29.expiring_soon');
    assert.equal(requests.length, 0);

    const autoCachedOnly = await getAccessToken('musico@gmail.com');
    assert.equal(autoCachedOnly, 'ya29.expiring_soon');
    assert.equal(requests.length, 0);

    // 3) Token expiring in 3 minutes WITH userInitiated: true -> renews with prompt: '' and hint
    const renewed = await ensureDriveTokenSilently({ userInitiated: true });
    assert.equal(renewed, 'ya29.silent_renewed_token');
    assert.equal(requests.length, 1);
    assert.equal(requests[0].prompt, '');
    assert.equal(requests[0].hint, 'musico@gmail.com');
    assert.equal(getSilentDriveRenewalState().requiresInteraction, false);

    // 4) Immediate force retry within cooldown window -> blocked safely with 0 extra GIS calls
    saveCachedDriveToken('ya29.expiring_again', 'musico@gmail.com', 3 * 60 * 1000);
    const blockedByCooldown = await ensureDriveTokenSilently({
      force: true,
      userInitiated: true,
    });
    assert.equal(blockedByCooldown, null);
    assert.equal(requests.length, 1);

    // 5) Preserves atril_drive_linked on token invalidation/expiry, clears ONLY on logoutGoogle()
    clearCachedDriveToken();
    assert.equal(isDriveLinkedFlag(), true);

    await logoutGoogle();
    assert.equal(isDriveLinkedFlag(), false);
    assert.equal(localStore.getItem(WORKSPACE_STORAGE_KEYS.DRIVE_LINKED_KEY), null);
  } finally {
    resetDriveTokenRequestGuardForTests();
    (globalThis as { localStorage?: Storage }).localStorage = origLocal;
    (globalThis as { sessionStorage?: Storage }).sessionStorage = origSession;
    (globalThis as { window?: unknown }).window = origWindow;
  }
});

test('ensureDriveTokenSilently sets isRequestingDriveToken lock while in flight and marks requiresInteraction safely', async () => {
  const origLocal = (globalThis as { localStorage?: Storage }).localStorage;
  const origSession = (globalThis as { sessionStorage?: Storage }).sessionStorage;
  const origWindow = (globalThis as { window?: unknown }).window;

  const localStore = createMemoryStorage();
  const sessionStore = createMemoryStorage();
  let calls = 0;
  const holder: {
    cb: ((resp: { error?: string; error_description?: string }) => void) | null;
  } = { cb: null };

  (globalThis as { localStorage?: Storage }).localStorage = localStore;
  (globalThis as { sessionStorage?: Storage }).sessionStorage = sessionStore;
  (globalThis as { window?: unknown }).window = {
    google: {
      accounts: {
        oauth2: {
          initTokenClient: (config: {
            callback: (resp: { error?: string; error_description?: string }) => void;
          }) => ({
            requestAccessToken: () => {
              calls += 1;
              holder.cb = config.callback;
            },
          }),
        },
      },
    },
  };

  try {
    clearCachedDriveToken();
    resetSilentDriveRenewalState();
    resetDriveTokenRequestGuardForTests();
    setDriveLinkedFlag(true, 'banda@gmail.com');

    const p1 = ensureDriveTokenSilently({ force: true, userInitiated: true });
    // Yield microtasks so initTokenClient/requestAccessToken executes
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(isDriveTokenRequestInFlight(), true);

    // Second concurrent call shares in-flight lock and never fires a duplicate requestAccessToken
    const p2 = ensureDriveTokenSilently({ force: true, userInitiated: true });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(calls, 1);

    holder.cb?.({
      error: 'interaction_required',
      error_description: 'User interaction is required',
    });

    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(r1, null);
    assert.equal(r2, null);
    assert.equal(isDriveTokenRequestInFlight(), false);
    assert.equal(getSilentDriveRenewalState().requiresInteraction, true);
    assert.equal(getSilentDriveRenewalState().errorCode, 'interaction_required');
    assert.equal(isDriveLinkedFlag(), true);
  } finally {
    await logoutGoogle();
    resetDriveTokenRequestGuardForTests();
    (globalThis as { localStorage?: Storage }).localStorage = origLocal;
    (globalThis as { sessionStorage?: Storage }).sessionStorage = origSession;
    (globalThis as { window?: unknown }).window = origWindow;
  }
});

test('googleSignIn wraps popup/COOP errors cleanly without polling window.closed', async () => {
  const origLocal = (globalThis as { localStorage?: Storage }).localStorage;
  const origSession = (globalThis as { sessionStorage?: Storage }).sessionStorage;
  const origWindow = (globalThis as { window?: unknown }).window;

  const localStore = createMemoryStorage();
  const sessionStore = createMemoryStorage();

  (globalThis as { localStorage?: Storage }).localStorage = localStore;
  (globalThis as { sessionStorage?: Storage }).sessionStorage = sessionStore;
  (globalThis as { window?: unknown }).window = {
    google: {
      accounts: {
        oauth2: {
          initTokenClient: () => ({
            requestAccessToken: () => {
              throw new Error('Cross-Origin-Opener-Policy policy would block the window.closed call.');
            },
          }),
        },
      },
    },
  };

  try {
    clearCachedDriveToken();
    resetSilentDriveRenewalState();
    resetDriveTokenRequestGuardForTests();

    await assert.rejects(
      () => googleSignIn({ forcePrompt: true }),
      /restringió la ventana emergente de Google/i
    );
    assert.equal(isDriveTokenRequestInFlight(), false);
  } finally {
    await logoutGoogle();
    resetDriveTokenRequestGuardForTests();
    (globalThis as { localStorage?: Storage }).localStorage = origLocal;
    (globalThis as { sessionStorage?: Storage }).sessionStorage = origSession;
    (globalThis as { window?: unknown }).window = origWindow;
  }
});

test('validateAndRefreshDriveToken detects 403 on live check, invalidates stale token, and refreshes via GIS', async () => {
  const origLocal = (globalThis as { localStorage?: Storage }).localStorage;
  const origSession = (globalThis as { sessionStorage?: Storage }).sessionStorage;
  const origWindow = (globalThis as { window?: unknown }).window;
  const origFetch = globalThis.fetch;

  const localStore = createMemoryStorage();
  const sessionStore = createMemoryStorage();
  const aboutCalls: string[] = [];
  let gisCalls = 0;

  (globalThis as { localStorage?: Storage }).localStorage = localStore;
  (globalThis as { sessionStorage?: Storage }).sessionStorage = sessionStore;
  (globalThis as { window?: unknown }).window = {
    google: {
      accounts: {
        oauth2: {
          initTokenClient: (config: {
            callback: (resp: { access_token?: string; expires_in?: number }) => void;
          }) => ({
            requestAccessToken: () => {
              gisCalls += 1;
              config.callback({ access_token: 'ya29.refreshed_after_403', expires_in: 3600 });
            },
          }),
        },
      },
    },
  };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    aboutCalls.push(`${url}|${String((init?.headers as Record<string, string>)?.Authorization || '')}`);
    return new Response(JSON.stringify({ error: { code: 403 } }), { status: 403 });
  }) as typeof fetch;

  try {
    clearCachedDriveToken();
    resetSilentDriveRenewalState();
    resetDriveTokenRequestGuardForTests();
    saveCachedDriveToken('ya29.stale_403_token', 'director@gmail.com', 20 * 60 * 1000);

    const token = await validateAndRefreshDriveToken({
      expectedEmail: 'director@gmail.com',
      userInitiated: true,
      verifyLive: true,
    });

    assert.equal(token, 'ya29.refreshed_after_403');
    assert.equal(gisCalls, 1);
    assert.equal(aboutCalls.length, 1);
    assert.ok(aboutCalls[0].includes('drive/v3/about'));
    assert.ok(aboutCalls[0].includes('ya29.stale_403_token'));
  } finally {
    await logoutGoogle();
    resetDriveTokenRequestGuardForTests();
    globalThis.fetch = origFetch;
    (globalThis as { localStorage?: Storage }).localStorage = origLocal;
    (globalThis as { sessionStorage?: Storage }).sessionStorage = origSession;
    (globalThis as { window?: unknown }).window = origWindow;
  }
});

test('googleSignIn uses prompt: "" by default and retries/reports popup blocked notice on Failed to open popup window', async () => {
  const origLocal = (globalThis as { localStorage?: Storage }).localStorage;
  const origSession = (globalThis as { sessionStorage?: Storage }).sessionStorage;
  const origWindow = (globalThis as { window?: unknown }).window;
  const origFetch = globalThis.fetch;

  const localStore = createMemoryStorage();
  const sessionStore = createMemoryStorage();
  const promptsUsed: Array<string | undefined> = [];
  let mode: 'ok' | 'retry_then_ok' | 'always_blocked' = 'ok';

  (globalThis as { localStorage?: Storage }).localStorage = localStore;
  (globalThis as { sessionStorage?: Storage }).sessionStorage = sessionStore;
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({ sub: 'sub-1', email: 'invitado@gmail.com', name: 'Carlos Invitado' }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    )) as typeof fetch;

  (globalThis as { window?: unknown }).window = {
    google: {
      accounts: {
        oauth2: {
          initTokenClient: (config: {
            callback: (resp: { access_token?: string; expires_in?: number }) => void;
            error_callback?: (err: { type?: string; message?: string }) => void;
          }) => ({
            requestAccessToken: (override?: { prompt?: string }) => {
              promptsUsed.push(override?.prompt);
              if (mode === 'always_blocked') {
                config.error_callback?.({
                  type: 'popup_failed_to_open',
                  message: 'Failed to open popup window',
                });
                return;
              }
              if (mode === 'retry_then_ok' && override?.prompt === 'select_account') {
                config.error_callback?.({
                  type: 'popup_failed_to_open',
                  message: 'Failed to open popup window',
                });
                return;
              }
              config.callback({ access_token: 'ya29.guest_ok', expires_in: 3600 });
            },
          }),
        },
      },
    },
  };

  try {
    await logoutGoogle();
    resetSilentDriveRenewalState();
    resetDriveTokenRequestGuardForTests();

    // 1) Normal guest click uses prompt: '' even without loginHint
    const res1 = await googleSignIn();
    assert.equal(res1?.accessToken, 'ya29.guest_ok');
    assert.deepEqual(promptsUsed, ['']);

    // 2) If select_account fails with popup_failed_to_open, falls back automatically to prompt: ''
    await logoutGoogle();
    resetDriveTokenRequestGuardForTests();
    promptsUsed.length = 0;
    mode = 'retry_then_ok';
    const res2 = await googleSignIn({ forcePrompt: true });
    assert.equal(res2?.accessToken, 'ya29.guest_ok');
    assert.deepEqual(promptsUsed, ['select_account', '']);

    // 3) If popup remains blocked, reports concise Spanish notice asking to enable popups
    await logoutGoogle();
    resetDriveTokenRequestGuardForTests();
    promptsUsed.length = 0;
    mode = 'always_blocked';
    await assert.rejects(
      () => googleSignIn(),
      /Habilita las ventanas emergentes/i
    );

    // 4) Immediate user retry right after enabling popups MUST NOT be swallowed by 3s cooldown
    mode = 'ok';
    const immediateRetry = await googleSignIn();
    assert.equal(immediateRetry?.accessToken, 'ya29.guest_ok');
  } finally {
    await logoutGoogle();
    resetDriveTokenRequestGuardForTests();
    globalThis.fetch = origFetch;
    (globalThis as { localStorage?: Storage }).localStorage = origLocal;
    (globalThis as { sessionStorage?: Storage }).sessionStorage = origSession;
    (globalThis as { window?: unknown }).window = origWindow;
  }
});
