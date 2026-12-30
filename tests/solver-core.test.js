'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const createSolverCore = require('../scripts/solver-core.js');

test('frontier evaluation handles remaining spatial cards during iterative search', () => {
  const core = createSolverCore();
  const result = core.solve({
    board: Array(36).fill(-1),
    turnSeq: ['P', 'C', 'P', 'C'],
    ply: 0,
    pHand: [
      { color: 0, rule: 'flat', value: 1, targetColor: 0 },
      { color: 1, rule: 'adj8_color', value: 2, targetColor: 0 }
    ],
    cHand: [
      { color: 2, rule: 'flat', value: 1, targetColor: 0 },
      { color: 3, rule: 'adj8_color', value: 2, targetColor: 1 }
    ],
    pMask: 3,
    cMask: 3,
    pScore: 0,
    cScore: 0,
    wantPV: true,
    wantCandidates: true,
    noTimeout: true
  });

  assert.equal(result.status, 'EXACT');
  assert.ok(Number.isFinite(result.valueForP));
  assert.ok(result.candidates.length > 0);
});
