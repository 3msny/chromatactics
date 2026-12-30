'use strict';

import assert from 'node:assert/strict';
import test from 'node:test';
import { GAME_RULES } from '../scripts/game-rules.js';

test('shared rule registry preserves solver IDs, compact tokens, and spatial flags', () => {
  const expected = [
    ['blank', 'blank', false],
    ['flat', 'flat', false],
    ['board_color', 'board', false],
    ['adj8_color', 'adj8', true],
    ['adj4_color', 'adj4', true],
    ['row_col_color', 'rc', true],
    ['board_unique_colors', 'uniq', false],
    ['adj8_empty', 'empty8', true],
    ['pair_bonus', 'pair', true],
    ['board_anti_color', 'anti', false],
    ['row_color', 'row', true],
    ['column_color', 'col', true]
  ];

  assert.deepEqual(
    GAME_RULES.definitions.map(({ key, token, spatial }, id) => [
      key, token, spatial, GAME_RULES.idByKey[key], GAME_RULES.spatialById[id]
    ]),
    expected.map(([key, token, spatial], id) => [key, token, spatial, id, spatial])
  );
  assert.deepEqual(
    Object.fromEntries(Object.entries(GAME_RULES.tokenToKey)),
    Object.fromEntries(expected.map(([key, token]) => [token, key]))
  );
});
