import assert from 'node:assert/strict';
import test from 'node:test';
import createCampaignCodec from '../scripts/campaign-codec.js';
import createCardRules from '../scripts/card-rules.js';
import { GAME_RULES } from '../scripts/game-rules.js';

const COLORS = [
  { id: 0, code: 'R', name: 'Red', upper: 'RED', hex: '#c48c8c' },
  { id: 1, code: 'B', name: 'Blue', upper: 'BLUE', hex: '#89a5c4' },
  { id: 2, code: 'G', name: 'Green', upper: 'GREEN', hex: '#85b29a' },
  { id: 3, code: 'Y', name: 'Yellow', upper: 'YELLOW', hex: '#d8c287' },
  { id: 4, code: 'P', name: 'Purple', upper: 'PURPLE', hex: '#a591bd' }
];
const CHAR_TO_COLOR = Object.fromEntries(COLORS.map(color => [color.code, color.id]));
const COORDS = Array.from({ length: 36 }, (_, index) =>
  `${'ABCDEF'[index % 6]}${Math.floor(index / 6) + 1}`
);
const pop36 = (lo, hi) => {
  const count = value => {
    let remaining = value >>> 0;
    let bits = 0;
    while (remaining) {
      remaining &= remaining - 1;
      bits++;
    }
    return bits;
  };
  return count(lo) + count(hi);
};
const zeroMasks = () => new Int32Array(36);
const CARD_RULES = createCardRules({
  COLORS,
  BIT_LO: zeroMasks(),
  BIT_HI: zeroMasks(),
  ADJ8_LO: zeroMasks(),
  ADJ8_HI: zeroMasks(),
  ADJ4_LO: zeroMasks(),
  ADJ4_HI: zeroMasks(),
  ROW_LO: zeroMasks(),
  ROW_HI: zeroMasks(),
  COL_LO: zeroMasks(),
  COL_HI: zeroMasks(),
  ROW_COL_LO: zeroMasks(),
  ROW_COL_HI: zeroMasks(),
  MASK18: 0x3ffff,
  pop36
});
const createCard = (color, rule, value = 0, targetColor = 0) =>
  ({ color, rule, value, targetColor });

test('card scoring definitions match the canonical rule registry', () => {
  assert.deepEqual(
    Object.keys(CARD_RULES).sort(),
    GAME_RULES.definitions.map(rule => rule.key).sort()
  );
  assert.equal(CARD_RULES.blank.eval(0, createCard(0, 'blank')), 0);
  assert.equal(CARD_RULES.flat.eval(0, createCard(0, 'flat', 4)), 4);
});

test('campaign codec round-trips the built-in campaign compact format', () => {
  const codec = createCampaignCodec({
    GRID_N: 6,
    CELLS: 36,
    COLORS,
    CHAR_TO_COLOR,
    COORDS,
    CARD_RULES,
    GAME_RULES,
    mkCard: createCard
  });

  const levels = codec.DEFAULT_CAMPAIGN_DATA.levels.map((raw, index) =>
    codec.decodeLevel(raw, index)
  );
  const roundTripped = levels.map(level => codec.decodeLevel(codec.encodeLevel(level)));
  assert.deepEqual(roundTripped, levels);
});
