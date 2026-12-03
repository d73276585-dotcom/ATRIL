import test from 'node:test';
import assert from 'node:assert/strict';
import {
  exitAppFullscreen,
  isDocumentFullscreen,
  requestAppFullscreen,
  type FullscreenDocumentLike,
} from './fullscreen';

test('requests fullscreen with navigationUI: "hide" and falls back gracefully when options throw', async () => {
  let receivedOpts: unknown = null;
  const docSuccess: FullscreenDocumentLike = {
    documentElement: {
      requestFullscreen: async (opts) => {
        receivedOpts = opts;
      },
    },
  };
  const mode1 = await requestAppFullscreen(docSuccess);
  assert.equal(mode1, 'native');
  assert.deepEqual(receivedOpts, { navigationUI: 'hide' });

  let calls = 0;
  const docFallbackNoOpts: FullscreenDocumentLike = {
    documentElement: {
      requestFullscreen: async (opts) => {
        calls += 1;
        if (opts) throw new TypeError('Options unsupported');
      },
    },
  };
  const mode2 = await requestAppFullscreen(docFallbackNoOpts);
  assert.equal(mode2, 'native');
  assert.equal(calls, 2);

  // Restricted browser (iOS Safari without requestFullscreen) returns UI fallback cleanly
  const mode3 = await requestAppFullscreen({ documentElement: {} });
  assert.equal(mode3, 'fallback');
});

test('detects and exits native or webkit fullscreen cleanly', async () => {
  let exited = false;
  const doc: FullscreenDocumentLike = {
    fullscreenElement: {} as Element,
    exitFullscreen: async () => {
      exited = true;
    },
  };
  assert.equal(isDocumentFullscreen(doc), true);
  assert.equal(await exitAppFullscreen(doc), true);
  assert.equal(exited, true);

  let webkitExited = false;
  const webkitDoc: FullscreenDocumentLike = {
    webkitFullscreenElement: {} as Element,
    webkitExitFullscreen: () => {
      webkitExited = true;
    },
  };
  assert.equal(isDocumentFullscreen(webkitDoc), true);
  assert.equal(await exitAppFullscreen(webkitDoc), true);
  assert.equal(webkitExited, true);
  assert.equal(isDocumentFullscreen({}), false);
});
