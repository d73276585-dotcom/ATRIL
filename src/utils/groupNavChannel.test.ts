import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ATRIL_ACTIVE_TABS_STORAGE_KEY,
  ATRIL_GROUP_NAV_ACK_STORAGE_KEY,
  ATRIL_GROUP_NAV_CHANNEL_NAME,
  ATRIL_GROUP_NAV_STORAGE_KEY,
  handoffGroupNavigationToExistingTab,
  hasOtherActiveAtrilTab,
  isGroupNavStorageKey,
  parseGroupNavMessage,
  resetCurrentTabIdForTests,
  startGroupNavListener,
  touchActiveTabHeartbeat,
  unregisterActiveTab,
} from './groupNavChannel';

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

test('isGroupNavStorageKey identifies nav and heartbeat keys without touching workspace keys', () => {
  assert.equal(isGroupNavStorageKey(ATRIL_GROUP_NAV_STORAGE_KEY), true);
  assert.equal(isGroupNavStorageKey(ATRIL_GROUP_NAV_ACK_STORAGE_KEY), true);
  assert.equal(isGroupNavStorageKey(ATRIL_ACTIVE_TABS_STORAGE_KEY), true);
  assert.equal(isGroupNavStorageKey('atril_owned_groups_cache_v1'), false);
});

test('touchActiveTabHeartbeat, hasOtherActiveAtrilTab, and unregisterActiveTab track live tabs cleanly', () => {
  const originalLocalStorage = globalThis.localStorage;
  globalThis.localStorage = createMemoryStorage();
  try {
    const now = Date.now();
    touchActiveTabHeartbeat('tab_1', now);
    touchActiveTabHeartbeat('tab_stale', now - 25_000);
    assert.deepEqual(hasOtherActiveAtrilTab('tab_2', now), [{ tabId: 'tab_1', lastSeen: now }]);
    assert.deepEqual(hasOtherActiveAtrilTab('tab_1', now), []);

    unregisterActiveTab('tab_1');
    assert.deepEqual(hasOtherActiveAtrilTab('tab_2', now), []);
  } finally {
    globalThis.localStorage = originalLocalStorage;
  }
});

test('BroadcastChannel handoff delivers OPEN_GROUP to existing listener tab and avoids duplicate tab activation', async () => {
  const originalWindow = globalThis.window;
  const originalLocalStorage = globalThis.localStorage;
  const originalBroadcastChannel = globalThis.BroadcastChannel;

  const listenersByChannel = new Map<string, Set<(e: MessageEvent) => void>>();
  const windowListeners = new Map<string, Set<(e: unknown) => void>>();

  class MockBroadcastChannel {
    name: string;
    private handlers = new Set<(e: MessageEvent) => void>();
    constructor(name: string) {
      this.name = name;
      if (!listenersByChannel.has(name)) {
        listenersByChannel.set(name, new Set());
      }
    }
    addEventListener(type: string, cb: (e: MessageEvent) => void) {
      if (type === 'message') {
        this.handlers.add(cb);
        listenersByChannel.get(this.name)?.add(cb);
      }
    }
    removeEventListener(type: string, cb: (e: MessageEvent) => void) {
      if (type === 'message') {
        this.handlers.delete(cb);
        listenersByChannel.get(this.name)?.delete(cb);
      }
    }
    postMessage(data: unknown) {
      const channelSet = listenersByChannel.get(this.name);
      if (!channelSet) return;
      for (const cb of channelSet) {
        if (!this.handlers.has(cb)) {
          queueMicrotask(() => cb({ data } as MessageEvent));
        }
      }
    }
    close() {
      const channelSet = listenersByChannel.get(this.name);
      if (channelSet) {
        for (const cb of this.handlers) {
          channelSet.delete(cb);
        }
      }
      this.handlers.clear();
    }
  }

  let focusCount = 0;
  globalThis.localStorage = createMemoryStorage();
  globalThis.BroadcastChannel = MockBroadcastChannel as unknown as typeof BroadcastChannel;
  globalThis.window = {
    focus: () => {
      focusCount += 1;
    },
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval,
    addEventListener: (type: string, cb: (e: unknown) => void) => {
      if (!windowListeners.has(type)) windowListeners.set(type, new Set());
      windowListeners.get(type)?.add(cb);
    },
    removeEventListener: (type: string, cb: (e: unknown) => void) => {
      windowListeners.get(type)?.delete(cb);
    },
  } as unknown as Window & typeof globalThis;

  try {
    resetCurrentTabIdForTests();
    const received: Array<{ targetUrl: string; sharedParam: string }> = [];
    const stopListener = startGroupNavListener((payload) => {
      received.push({ targetUrl: payload.targetUrl, sharedParam: payload.sharedParam });
    });

    // Simulate a second tab opening the link (fresh tab ID)
    resetCurrentTabIdForTests();
    const outcome = await handoffGroupNavigationToExistingTab({
      targetUrl: 'https://atril.example/?g=at1_test',
      sharedParam: 'at1_test',
      spreadsheetId: '1GwlDvznRkgtLQgs1MzH-sJZu08MBHHkvZPH0gl_ZCgE',
      waitMs: 120,
    });

    assert.equal(ATRIL_GROUP_NAV_CHANNEL_NAME, 'atril_group_nav');
    assert.equal(outcome.handedOff, true);
    assert.equal(focusCount, 1);
    assert.deepEqual(received, [
      { targetUrl: 'https://atril.example/?g=at1_test', sharedParam: 'at1_test' },
    ]);
    assert.ok(parseGroupNavMessage(localStorage.getItem(ATRIL_GROUP_NAV_STORAGE_KEY)));

    stopListener();
  } finally {
    resetCurrentTabIdForTests();
    globalThis.window = originalWindow;
    globalThis.localStorage = originalLocalStorage;
    globalThis.BroadcastChannel = originalBroadcastChannel;
  }
});
