import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ATRIL_PWA_INSTALLED_KEY,
  checkIsPwaInstalled,
  getGlobalDeferredInstallPrompt,
  initGlobalPWAInstallListeners,
  isAppleMobileDevice,
  isMobileOrTabletDevice,
  isStandaloneDisplayMode,
  resetPWAInstallStateForTests,
} from './usePWAInstall';

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

test('detects iOS devices accurately from user agent', () => {
  assert.equal(
    isAppleMobileDevice(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15'
    ),
    true
  );
  assert.equal(
    isAppleMobileDevice(
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/123.0.0.0 Mobile Safari/537.36'
    ),
    false
  );
});

test('detects standalone PWA mode from either CSS media query or iOS navigator.standalone', () => {
  assert.equal(isStandaloneDisplayMode(true, false), true);
  assert.equal(isStandaloneDisplayMode(false, true), true);
  assert.equal(isStandaloneDisplayMode(false, false), false);
});

test('isMobileOrTabletDevice allows Android/iOS/tablets and rejects desktop PCs even with narrow windows', () => {
  assert.equal(
    isMobileOrTabletDevice({
      userAgent:
        'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/123.0.0.0 Mobile Safari/537.36',
      maxTouchPoints: 5,
      hasCoarsePointer: true,
      viewportWidth: 390,
    }),
    true
  );
  assert.equal(
    isMobileOrTabletDevice({
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15',
      maxTouchPoints: 5, // iPadOS desktop UA + touch points
      hasCoarsePointer: true,
      viewportWidth: 1024,
    }),
    true
  );
  assert.equal(
    isMobileOrTabletDevice({
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0.0.0 Safari/537.36',
      maxTouchPoints: 0,
      hasCoarsePointer: false,
      viewportWidth: 390, // Narrow desktop window must still NOT show mobile install button
    }),
    false
  );
  assert.equal(
    isMobileOrTabletDevice({
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0.0.0 Safari/537.36',
      maxTouchPoints: 10, // Touch laptop with fine pointer & wide viewport
      hasCoarsePointer: false,
      viewportWidth: 1440,
    }),
    false
  );
});

test('global PWA listeners capture early beforeinstallprompt and permanently mark atril_pwa_installed on appinstalled', () => {
  const originalWindow = globalThis.window;
  const originalLocalStorage = globalThis.localStorage;
  const listeners = new Map<string, Set<(e: Event) => void>>();

  globalThis.localStorage = createMemoryStorage();
  globalThis.window = {
    innerWidth: 390,
    navigator: {
      userAgent:
        'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/123.0.0.0 Mobile Safari/537.36',
      maxTouchPoints: 5,
    },
    matchMedia: () => ({ matches: false }),
    addEventListener: (type: string, cb: (e: Event) => void) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)?.add(cb);
    },
    removeEventListener: (type: string, cb: (e: Event) => void) => {
      listeners.get(type)?.delete(cb);
    },
  } as unknown as Window & typeof globalThis;

  try {
    resetPWAInstallStateForTests();
    initGlobalPWAInstallListeners();

    assert.equal(checkIsPwaInstalled(), false);

    let prevented = false;
    const fakePromptEvent = {
      type: 'beforeinstallprompt',
      preventDefault: () => {
        prevented = true;
      },
      prompt: async () => {},
      userChoice: Promise.resolve({ outcome: 'accepted', platform: 'web' }),
    };

    for (const cb of listeners.get('beforeinstallprompt') ?? []) {
      cb(fakePromptEvent as unknown as Event);
    }

    assert.equal(prevented, true);
    assert.ok(getGlobalDeferredInstallPrompt());

    for (const cb of listeners.get('appinstalled') ?? []) {
      cb({ type: 'appinstalled' } as Event);
    }

    assert.equal(globalThis.localStorage.getItem(ATRIL_PWA_INSTALLED_KEY), 'true');
    assert.equal(checkIsPwaInstalled(), true);
    assert.equal(getGlobalDeferredInstallPrompt(), null);
  } finally {
    resetPWAInstallStateForTests();
    globalThis.window = originalWindow;
    globalThis.localStorage = originalLocalStorage;
  }
});
