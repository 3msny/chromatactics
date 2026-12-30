'use strict';

import assert from 'node:assert/strict';
import test from 'node:test';
import createSolverCore from '../scripts/solver-core.js';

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

// Independent, deliberately naive scoring/reference solver used to validate
// the bitboard search engine on small positions.
function mk(color, rule, value = 0, targetColor = 0) {
  return { color, rule, value, targetColor };
}

function referenceScore(board, card, cell) {
  const r = Math.floor(cell / 6), c = cell % 6;
  const count = predicate => {
    let n = 0;
    for (let i = 0; i < 36; i++) {
      if (board[i] >= 0 && predicate(i)) n++;
    }
    return n;
  };
  const adj8 = i => i !== cell && Math.abs(Math.floor(i / 6) - r) <= 1 && Math.abs(i % 6 - c) <= 1;
  const adj4 = i => Math.abs(Math.floor(i / 6) - r) + Math.abs(i % 6 - c) === 1;
  const row = i => Math.floor(i / 6) === r;
  const col = i => i % 6 === c;
  const t = card.targetColor;
  const self = card.color === t ? 1 : 0;
  let empty = 0;
  for (let i = 0; i < 36; i++) if (board[i] === -1 && adj8(i)) empty++;

  switch (card.rule) {
    case 'blank': return 0;
    case 'flat': return card.value;
    case 'board_color': return card.value * (count(i => board[i] === t) + self);
    case 'adj8_color': return card.value * count(i => adj8(i) && board[i] === t);
    case 'adj4_color': return card.value * count(i => adj4(i) && board[i] === t);
    case 'row_col_color': return card.value * (count(i => (row(i) || col(i)) && board[i] === t) + self);
    case 'row_color': return card.value * (count(i => row(i) && board[i] === t) + self);
    case 'column_color': return card.value * (count(i => col(i) && board[i] === t) + self);
    case 'board_unique_colors': {
      const distinct = new Set(board.filter(x => x >= 0));
      distinct.add(card.color);
      return card.value * distinct.size;
    }
    case 'adj8_empty': return card.value * empty;
    case 'pair_bonus': return count(i => adj8(i) && board[i] === t) ? card.value : 0;
    case 'board_anti_color': return -card.value * (count(i => board[i] === t) + self);
    default: throw new Error(`Unknown rule: ${card.rule}`);
  }
}

function referenceSolve(payload) {
  const board = payload.board.slice();
  const turnSeq = payload.turnSeq;
  function rec(ply, pMask, cMask) {
    if (ply >= turnSeq.length) return 0;
    const isP = turnSeq[ply] === 'P';
    const hand = isP ? payload.pHand : payload.cHand;
    const mask = isP ? pMask : cMask;
    const sameNext = ply + 1 < turnSeq.length && turnSeq[ply + 1] === turnSeq[ply];
    let best = -Infinity;
    for (let ci = 0; ci < hand.length; ci++) {
      if (!(mask & (1 << ci))) continue;
      for (let cell = 0; cell < 36; cell++) {
        if (board[cell] !== -1) continue;
        const pts = referenceScore(board, hand[ci], cell);
        board[cell] = hand[ci].color;
        const nextP = isP ? pMask & ~(1 << ci) : pMask;
        const nextC = isP ? cMask : cMask & ~(1 << ci);
        const child = rec(ply + 1, nextP, nextC);
        board[cell] = -1;
        const val = sameNext ? pts + child : pts - child;
        if (val > best) best = val;
      }
    }
    return best === -Infinity ? 0 : best;
  }
  return rec(payload.ply | 0, payload.pMask | 0, payload.cMask | 0);
}

function makePayload(overrides = {}) {
  return {
    board: Array(36).fill(-1),
    turnSeq: ['P', 'C'],
    ply: 0,
    pHand: [],
    cHand: [],
    pMask: 0,
    cMask: 0,
    pScore: 0,
    cScore: 0,
    wantPV: true,
    wantCandidates: false,
    noTimeout: true,
    ...overrides
  };
}

test('hands with 9+ cards do not overflow per-ply move buffers', () => {
  const pHand = [
    mk(0, 'flat', 1), mk(1, 'flat', 2), mk(2, 'flat', 3),
    mk(3, 'adj8_color', 1, 0), mk(4, 'adj4_color', 2, 1),
    mk(0, 'blank'), mk(1, 'blank'), mk(2, 'blank'),
    mk(3, 'flat', 4)
  ];
  const payload = makePayload({
    pHand,
    cHand: [mk(1, 'adj8_color', 2, 0)],
    pMask: (1 << pHand.length) - 1,
    cMask: 1
  });
  const result = createSolverCore().solve(payload);

  assert.equal(result.status, 'EXACT');
  assert.equal(result.valueForP, referenceSolve(payload));
  assert.equal(result.pv.length, payload.turnSeq.length);
});

test('10+ card hands distinguish high-bit card masks in the transposition table', () => {
  const board = Array(36).fill(-1);
  const holes = new Set([7, 14, 29]);
  for (let i = 0; i < 36; i++) if (!holes.has(i)) board[i] = (i * 7 + 3) % 5;

  const pHand = [
    mk(0, 'blank'), mk(1, 'blank'), mk(2, 'blank'), mk(3, 'blank'),
    mk(4, 'blank'), mk(0, 'blank'), mk(1, 'blank'), mk(2, 'blank'),
    mk(0, 'flat', 1), mk(0, 'flat', 9)
  ];
  // Both cards 8 and 9 are red, so playing either at the same cell leaves an
  // identical board while differing only in bits 8/9 of pMask.
  const payload = makePayload({
    board,
    turnSeq: ['P', 'P', 'C'],
    pHand,
    cHand: [mk(1, 'flat', 3)],
    pMask: (1 << pHand.length) - 1,
    cMask: 1
  });
  const result = createSolverCore().solve(payload);

  assert.equal(result.status, 'EXACT');
  assert.equal(result.valueForP, referenceSolve(payload));
  assert.equal(result.pv.length, payload.turnSeq.length);
});

test('axis-preserving symmetries remain sound with row/column rules', () => {
  const board = Array(36).fill(-1);
  for (const cell of [0, 5, 30, 35]) board[cell] = 0; // D4-symmetric corners
  const payload = makePayload({
    board,
    pHand: [mk(0, 'row_color', 2, 0), mk(1, 'column_color', 3, 1)],
    cHand: [mk(0, 'row_color', 2, 0)],
    pMask: 3,
    cMask: 1
  });
  const result = createSolverCore().solve(payload);

  assert.equal(result.status, 'EXACT');
  assert.equal(result.valueForP, referenceSolve(payload));
  assert.equal(result.pv.length, payload.turnSeq.length);
});

test('dedicated 2-ply fast path is exact for consecutive and alternating turns', () => {
  const board = Array.from({ length: 36 }, (_, i) => (i * 5 + 2) % 5);
  [0, 7, 13, 22, 35].forEach(cell => { board[cell] = -1; });

  for (const turnSeq of [['C', 'P', 'P'], ['P', 'P', 'C'], ['P', 'C', 'P']]) {
    const payload = makePayload({
      board,
      turnSeq,
      pHand: [mk(2, 'column_color', 2, 0), mk(1, 'adj8_color', 3, 2)],
      cHand: [mk(0, 'adj8_empty', 2, 1)],
      pMask: 3,
      cMask: 1
    });
    const result = createSolverCore().solve(payload);
    const ref0 = referenceSolve(payload);
    const expected = turnSeq[0] === 'P' ? ref0 : -ref0;

    assert.equal(result.status, 'EXACT');
    assert.equal(result.valueForP, expected);
    assert.equal(result.pv.length, turnSeq.length);
  }
});

test('exact bounds stay admissible when board-wide scores depend on future cards', () => {
  const board = [
    4, 4, 2, 0, 2, -1, 0, 0, 1,
    3, 1, 1, 0, 0, 1, -1, 2, 0,
    0, 1, 1, 3, 1, 2, 1, 4, 3,
    0, 1, 2, 4, 1, -1, 3, -1, 1
  ];
  const payload = makePayload({
    board,
    turnSeq: ['P', 'C', 'P', 'C'],
    pHand: [mk(4, 'board_color', 1, 1), mk(3, 'board_color', 1, 4)],
    cHand: [mk(1, 'row_color', 1, 2), mk(3, 'board_color', 1, 4)],
    pMask: 3,
    cMask: 3
  });
  const result = createSolverCore().solve(payload);

  assert.equal(result.status, 'EXACT');
  assert.equal(result.valueForP, referenceSolve(payload));
  assert.equal(result.pv.length, payload.turnSeq.length);
});

test('reported candidates have exact finalDiffP values', () => {
  const board = Array.from({ length: 36 }, (_, i) => (i * 7 + 1) % 5);
  [0, 5, 13, 19, 28, 34].forEach(cell => { board[cell] = -1; });
  const pHand = [
    mk(0, 'adj8_color', 2, 0), mk(2, 'adj4_color', 3, 2),
    mk(1, 'flat', 2), mk(3, 'row_color', 1, 1)
  ];
  const cHand = [mk(0, 'adj8_empty', 2), mk(4, 'flat', 1), mk(2, 'board_color', 1, 3)];
  const payload = makePayload({
    board,
    turnSeq: ['P', 'C', 'P', 'C'],
    pHand,
    cHand,
    pMask: (1 << pHand.length) - 1,
    cMask: (1 << cHand.length) - 1,
    wantCandidates: true
  });
  const updates = [];
  const result = createSolverCore().solve(payload, update => updates.push(update));

  assert.equal(result.status, 'EXACT');
  assert.equal(result.valueForP, referenceSolve(payload));
  assert.equal(result.candidates.length, 12);

  const exactDiffP = (cardIdx, cell) => {
    const card = pHand[cardIdx];
    const pts = referenceScore(board, card, cell);
    const nextBoard = board.slice();
    nextBoard[cell] = card.color;
    const child = referenceSolve({
      ...payload,
      board: nextBoard,
      ply: 1,
      pMask: payload.pMask & ~(1 << cardIdx)
    });
    return payload.pScore - payload.cScore + pts - child;
  };

  for (const candidate of result.candidates) {
    assert.equal(candidate.finalDiffP, exactDiffP(candidate.cardIdx, candidate.cell));
  }
  const finalUpdate = updates.at(-1);
  assert.ok(finalUpdate);
  for (const candidate of finalUpdate.candidates) {
    assert.equal(candidate.finalDiffP, exactDiffP(candidate.cardIdx, candidate.cell));
  }
});

test('reuseTT across positions keeps exact values and full PV extraction', () => {
  const core = createSolverCore();
  const pHand = [mk(0, 'row_col_color', 2, 0), mk(1, 'adj4_color', 1, 0)];
  const cHand = [mk(2, 'adj8_color', 2, 2), mk(3, 'flat', 1)];

  for (const [offset, holes] of [[1, [3, 8, 21, 30]], [2, [1, 14, 19, 34]], [3, [5, 11, 24, 32]]]) {
    const board = Array.from({ length: 36 }, (_, i) => (i * 7 + offset) % 5);
    holes.forEach(cell => { board[cell] = -1; });
    const payload = makePayload({
      board,
      turnSeq: ['P', 'C', 'P', 'C'],
      pHand,
      cHand,
      pMask: 3,
      cMask: 3,
      reuseTT: true
    });
    const result = core.solve(payload);
    assert.equal(result.status, 'EXACT');
    assert.equal(result.valueForP, referenceSolve(payload));
    assert.equal(result.pv.length, payload.turnSeq.length);
  }
});
