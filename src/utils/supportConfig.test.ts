import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildWhatsAppSupportUrl,
  DEFAULT_SUPPORT_PHONE_DIGITS,
  DEFAULT_SUPPORT_PHONE_DISPLAY,
  formatSupportPhoneDisplay,
  getCachedSupportPhone,
  normalizeSupportPhoneDigits,
  saveCachedSupportPhone,
  SUPPORT_PHONE_STORAGE_KEY,
} from './supportConfig';

function withMockLocalStorage(fn: (store: Map<string, string>) => void): void {
  const original = (globalThis as { localStorage?: Storage }).localStorage;
  const store = new Map<string, string>();
  (globalThis as { localStorage?: Storage }).localStorage = {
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
  try {
    fn(store);
  } finally {
    if (original === undefined) {
      delete (globalThis as { localStorage?: Storage }).localStorage;
    } else {
      (globalThis as { localStorage?: Storage }).localStorage = original;
    }
  }
}

test('normalizeSupportPhoneDigits validates phone strings/numbers and rejects invalid values', () => {
  assert.equal(normalizeSupportPhoneDigits('+591 777-12345'), '59177712345');
  assert.equal(normalizeSupportPhoneDigits(59164117161), '59164117161');
  assert.equal(normalizeSupportPhoneDigits('123'), null);
  assert.equal(normalizeSupportPhoneDigits('abc'), null);
  assert.equal(normalizeSupportPhoneDigits(null), null);
});

test('formatSupportPhoneDisplay formats Bolivia +591 and international numbers cleanly', () => {
  assert.equal(formatSupportPhoneDisplay('59164117161'), '+591 64117161');
  assert.equal(formatSupportPhoneDisplay('+591 70011223'), '+591 70011223');
  assert.equal(formatSupportPhoneDisplay('5491122334455'), '+5491122334455');
  assert.equal(formatSupportPhoneDisplay('invalid'), DEFAULT_SUPPORT_PHONE_DISPLAY);
});

test('getCachedSupportPhone uses default only if never cached and persists dynamic number offline', () => {
  withMockLocalStorage((store) => {
    const initial = getCachedSupportPhone();
    assert.equal(initial.digits, DEFAULT_SUPPORT_PHONE_DIGITS);
    assert.equal(initial.display, DEFAULT_SUPPORT_PHONE_DISPLAY);
    assert.equal(initial.isCached, false);

    const saved = saveCachedSupportPhone('+591 77798765');
    assert.deepEqual(saved, {
      digits: '59177798765',
      display: '+591 77798765',
      isCached: true,
    });
    assert.ok(store.has(SUPPORT_PHONE_STORAGE_KEY));

    // Invalid save must not clobber existing cached phone
    assert.equal(saveCachedSupportPhone('bad'), null);

    const cached = getCachedSupportPhone();
    assert.equal(cached.digits, '59177798765');
    assert.equal(cached.display, '+591 77798765');
    assert.equal(cached.isCached, true);

    assert.equal(
      buildWhatsAppSupportUrl('Hola'),
      'https://wa.me/59177798765?text=Hola'
    );
  });
});
