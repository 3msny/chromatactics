import assert from 'node:assert/strict';
import test from 'node:test';
import createStrategyBook from '../scripts/strategy-book.js';

function createPayload(board, pHand = [], pMask = 0) {
  return {
    board,
    turnSeq: ['P', 'C'],
    ply: 0,
    pHand,
    cHand: [],
    pMask,
    cMask: 0
  };
}

test('strategy keys canonicalize symmetric boards and map stored moves back', () => {
  const strategyBook = createStrategyBook({
    CELLS: 36,
    levelHash: () => 'level-hash',
    getActiveLevel: () => null
  });
  const board = Array(36).fill(-1);
  board[0] = 1;
  const position = strategyBook.positionPolicyKey(createPayload(board));

  assert.equal(position.transform, 2);
  assert.deepEqual(strategyBook.mapStoredMove({ cardIdx: 0, cell: 35 }, position.transform), {
    cardIdx: 0,
    cell: 0
  });
  const symmetricBoard = Array(36).fill(-1);
  symmetricBoard[35] = 1;
  assert.equal(strategyBook.positionPolicyKey(createPayload(symmetricBoard)).key, position.key);
});

test('strategy keys preserve orientation while axis-specific cards remain', () => {
  const strategyBook = createStrategyBook({
    CELLS: 36,
    levelHash: () => 'level-hash',
    getActiveLevel: () => null
  });
  const board = Array(36).fill(-1);
  board[0] = 1;
  const payload = createPayload(board, [{ color: 'red', rule: 'row_color', value: 1 }], 1);

  assert.equal(strategyBook.positionPolicyKey(payload).transform, 0);
});
