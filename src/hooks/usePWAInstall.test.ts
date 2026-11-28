import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isAppleMobileDevice,
  isStandaloneDisplayMode,
} from './usePWAInstall';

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
