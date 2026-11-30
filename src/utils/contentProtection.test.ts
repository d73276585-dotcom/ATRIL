import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isEditableEventTarget,
  shouldBlockProtectedContentShortcut,
} from './contentProtection';

test('blocks copy, cut, select-all, save, print, and PrintScreen on protected lyric views', () => {
  assert.equal(
    shouldBlockProtectedContentShortcut({ key: 'c', ctrlKey: true, isEditableTarget: false }),
    true
  );
  assert.equal(
    shouldBlockProtectedContentShortcut({ key: 'C', metaKey: true, isEditableTarget: false }),
    true
  );
  assert.equal(
    shouldBlockProtectedContentShortcut({ key: 'x', ctrlKey: true, isEditableTarget: false }),
    true
  );
  assert.equal(
    shouldBlockProtectedContentShortcut({ key: 'a', ctrlKey: true, isEditableTarget: false }),
    true
  );
  assert.equal(
    shouldBlockProtectedContentShortcut({ key: 's', ctrlKey: true, isEditableTarget: false }),
    true
  );
  assert.equal(
    shouldBlockProtectedContentShortcut({ key: 'p', ctrlKey: true, isEditableTarget: false }),
    true
  );
  assert.equal(
    shouldBlockProtectedContentShortcut({ key: 'p', metaKey: true, isEditableTarget: true }),
    true
  );
  assert.equal(
    shouldBlockProtectedContentShortcut({ key: 'PrintScreen', code: 'PrintScreen' }),
    true
  );

  // Normal navigation & search input typing/copying remains allowed
  assert.equal(
    shouldBlockProtectedContentShortcut({ key: 'ArrowRight' }),
    false
  );
  assert.equal(
    shouldBlockProtectedContentShortcut({ key: 'c', ctrlKey: true, isEditableTarget: true }),
    false
  );
  assert.equal(
    shouldBlockProtectedContentShortcut({ key: 'a', ctrlKey: true, isEditableTarget: true }),
    false
  );

  assert.equal(isEditableEventTarget({ tagName: 'INPUT', readOnly: false }), true);
  assert.equal(isEditableEventTarget({ tagName: 'INPUT', readOnly: true }), false);
  assert.equal(isEditableEventTarget({ tagName: 'PRE' }), false);
});
