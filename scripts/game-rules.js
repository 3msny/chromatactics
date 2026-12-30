'use strict';

const definitions = [
  { key: 'blank', id: 0, token: 'blank', spatial: false },
  { key: 'flat', id: 1, token: 'flat', spatial: false },
  { key: 'board_color', id: 2, token: 'board', spatial: false },
  { key: 'adj8_color', id: 3, token: 'adj8', spatial: true },
  { key: 'adj4_color', id: 4, token: 'adj4', spatial: true },
  { key: 'row_col_color', id: 5, token: 'rc', spatial: true },
  { key: 'board_unique_colors', id: 6, token: 'uniq', spatial: false },
  { key: 'adj8_empty', id: 7, token: 'empty8', spatial: true },
  { key: 'pair_bonus', id: 8, token: 'pair', spatial: true },
  { key: 'board_anti_color', id: 9, token: 'anti', spatial: false },
  { key: 'row_color', id: 10, token: 'row', spatial: true },
  { key: 'column_color', id: 11, token: 'col', spatial: true }
];

const byKey = Object.create(null);
const idByKey = Object.create(null);
const tokenToKey = Object.create(null);
const spatialById = [];

for (const rule of definitions) {
  if (byKey[rule.key] || tokenToKey[rule.token] !== undefined || spatialById[rule.id] !== undefined) {
    throw new Error(`Duplicate game rule metadata: ${rule.key}`);
  }
  const definition = Object.freeze({ ...rule });
  byKey[rule.key] = definition;
  idByKey[rule.key] = rule.id;
  tokenToKey[rule.token] = rule.key;
  spatialById[rule.id] = rule.spatial;
}

export const GAME_RULES = Object.freeze({
  definitions: Object.freeze(definitions.map(rule => byKey[rule.key])),
  byKey: Object.freeze(byKey),
  idByKey: Object.freeze(idByKey),
  tokenToKey: Object.freeze(tokenToKey),
  spatialById: Object.freeze(spatialById)
});
