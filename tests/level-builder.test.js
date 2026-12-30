'use strict';

import assert from 'node:assert/strict';
import test from 'node:test';
import createLevelBuilder from '../scripts/level-builder.js';

function createDependencies() {
  const noop = () => {};
  return {
    geometry: { GRID_N: 6, CELLS: 36, COLORS: [], COORDS: [] },
    cards: { CARD_RULES: {}, GAME_RULES: {}, mkCard: () => ({}), renderCardHTML: noop },
    levels: {
      clone: value => value,
      decodeLevel: noop,
      encodeLevel: noop,
      levelHash: noop,
      buildSolvePayloadFromLevel: noop
    },
    solver: {
      solverClient: { workerAvailable: true },
      solvePositionAsync: noop,
      startUnboundedSolve: noop,
      rememberExactSolve: noop
    },
    host: {
      KEY_BUILDER_DRAFT: 'test-builder-draft',
      toast: noop,
      fmtSigned: noop,
      saveSolveCache: noop,
      renderCandidateRows: noop,
      clearTimers: noop,
      saveCampaign: noop,
      loadLevelByIndex: noop,
      copyText: noop
    },
    state: { getCampaign: () => [], getActiveLevel: () => null, getSolveCache: () => ({}) }
  };
}

test('extracted builder controller retains level validation behavior', t => {
  const oldDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const oldWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  globalThis.document = { getElementById: () => ({}) };
  globalThis.window = { addEventListener() {} };
  t.after(() => {
    if (oldDocument) Object.defineProperty(globalThis, 'document', oldDocument);
    else delete globalThis.document;
    if (oldWindow) Object.defineProperty(globalThis, 'window', oldWindow);
    else delete globalThis.window;
  });

  const builder = createLevelBuilder(createDependencies());
  const level = {
    turnSeq: ['P', 'C'],
    starter: Array(36).fill(-1),
    pHand: [{}],
    cHand: [{}]
  };

  assert.equal(builder.validateBuilderLevel(level), null);
  assert.equal(
    builder.validateBuilderLevel({ ...level, pHand: [] }),
    'Your moves (1) ≠ Your hand (0)'
  );
});
