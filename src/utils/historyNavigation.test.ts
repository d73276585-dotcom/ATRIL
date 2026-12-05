import test from 'node:test';
import assert from 'node:assert/strict';
import {
  areAtrilHistoryPayloadsEquivalent,
  buildAtrilHistoryState,
  buildHistorySeedTrail,
  isAtrilHistoryState,
  shouldReplaceHistoryEntry,
} from './historyNavigation';

test('buildHistorySeedTrail builds step-by-step mobile Back stack for deep visor views', () => {
  const trail = buildHistorySeedTrail({
    stage: 'workspace',
    workspaceKey: 'personal:main',
    view: 'visor',
    contextMode: 'lista_genero',
    genero: 'SALSA',
    ritmo: 'CLASICA',
    songId: '7',
    modal: 'none',
  });

  assert.equal(trail.length, 5);
  assert.deepEqual(
    trail.map((s) => `${s.stage}:${s.view || 'hub'}:${s.depth}`),
    [
      'hub:hub:0',
      'workspace:generos:1',
      'workspace:ritmos_genero:2',
      'workspace:lista_genero:3',
      'workspace:visor:4',
    ]
  );
  assert.equal(isAtrilHistoryState(trail[4]), true);
  assert.equal(trail[4].songId, '7');
});

test('shouldReplaceHistoryEntry replaces prev/next visor hops and modal submissions while pushing drill-downs', () => {
  const listState = buildAtrilHistoryState(
    {
      stage: 'workspace',
      workspaceKey: 'personal:main',
      view: 'lista_genero',
      contextMode: 'lista_genero',
      genero: 'SALSA',
      ritmo: 'CLASICA',
      modal: 'none',
    },
    3
  );
  const song1State = buildAtrilHistoryState(
    {
      stage: 'workspace',
      workspaceKey: 'personal:main',
      view: 'visor',
      contextMode: 'lista_genero',
      genero: 'SALSA',
      ritmo: 'CLASICA',
      songId: '1',
      modal: 'none',
    },
    4
  );

  // Entering visor from list pushes
  assert.equal(shouldReplaceHistoryEntry(listState, song1State), false);

  // Moving to next song inside visor replaces instead of pushing
  assert.equal(
    shouldReplaceHistoryEntry(song1State, {
      ...song1State,
      songId: '2',
    }),
    true
  );

  // Opening a modal pushes
  assert.equal(
    shouldReplaceHistoryEntry(song1State, {
      ...song1State,
      modal: 'singer-keys',
    }),
    false
  );

  // Updating workspace state while Share modal stays open replaces instead of pushing duplicate modal entries
  const shareOpenState = buildAtrilHistoryState(
    {
      stage: 'workspace',
      workspaceKey: 'create-group:grp_123',
      view: 'generos',
      modal: 'share',
    },
    2
  );
  assert.equal(
    shouldReplaceHistoryEntry(shareOpenState, {
      stage: 'workspace',
      workspaceKey: 'create-group:drive_real_id',
      view: 'generos',
      modal: 'share',
    }),
    true
  );

  // Submitting hub join modal directly into workspace replaces the modal entry
  const joinModal = buildAtrilHistoryState(
    { stage: 'hub', modal: 'join-group' },
    1
  );
  assert.equal(
    shouldReplaceHistoryEntry(joinModal, {
      stage: 'workspace',
      workspaceKey: 'join-group:sheet123',
      view: 'generos',
      modal: 'none',
    }),
    true
  );
});

test('areAtrilHistoryPayloadsEquivalent compares stage, view, and modal state accurately', () => {
  const a = buildAtrilHistoryState(
    { stage: 'hub', modal: 'create-group' },
    1
  );
  const b = buildAtrilHistoryState(
    { stage: 'hub', modal: 'none' },
    0
  );
  assert.equal(areAtrilHistoryPayloadsEquivalent(a, b), false);
  assert.equal(areAtrilHistoryPayloadsEquivalent(a, { stage: 'hub', modal: 'create-group' }), true);
});

test('privacy and trash-summary modals push from clean state and do not duplicate active modal entries', () => {
  const hubClean = buildAtrilHistoryState({ stage: 'hub', modal: 'none' }, 0);
  const hubPrivacy = { stage: 'hub' as const, modal: 'privacy' as const };
  assert.equal(shouldReplaceHistoryEntry(hubClean, hubPrivacy), false);

  const wsClean = buildAtrilHistoryState(
    { stage: 'workspace', workspaceKey: 'personal:main', view: 'generos', modal: 'none' },
    1
  );
  const wsTrash = {
    stage: 'workspace' as const,
    workspaceKey: 'personal:main',
    view: 'generos' as const,
    modal: 'trash-summary' as const,
  };
  assert.equal(shouldReplaceHistoryEntry(wsClean, wsTrash), false);
  assert.equal(
    shouldReplaceHistoryEntry(buildAtrilHistoryState(wsTrash, 2), wsTrash),
    true
  );
});
