export default function createCardRules({
  COLORS, BIT_LO, BIT_HI, ADJ8_LO, ADJ8_HI, ADJ4_LO, ADJ4_HI,
  ROW_LO, ROW_HI, COL_LO, COL_HI, ROW_COL_LO, ROW_COL_HI, MASK18, pop36
}) {
  const CARD_RULES = {
    blank: {
      group: 'Basic',
      label: 'Blank (No Score)',
      needsVal: false,
      needsTarget: false,
      valLabel: '',
      diagram: 'none',
      selfNote: 'Never scores points; still adds its color to the board for future cards.',
      explain: () => 'Scores 0 points on placement. Useful as a color-setter or blocker.',
      example: () => 'Example: Placed anywhere on the 6×6 grid → 0 pts.',
      badge: () => 'BLANK',
      short: () => 'Blank (0)',
      text: () => 'Blank card. Scores 0 on placement.',
      eval: () => 0
    },
    flat: {
      group: 'Basic',
      label: 'Fixed Points',
      needsVal: true,
      needsTarget: false,
      valLabel: 'Points (+V)',
      diagram: 'none',
      selfNote: 'Position-independent — scores the same on every empty square.',
      explain: (c) => `Always scores a flat +${c.value} points immediately on placement.`,
      example: (c) => `Example: Placed on any empty square → +${c.value} pts.`,
      badge: (c) => `+${c.value}`,
      short: (c) => `Flat +${c.value}`,
      text: (c) => `Scores +${c.value} points on placement.`,
      eval: (cell, c) => c.value
    },
    board_color: {
      group: 'Board-Wide',
      label: 'Entire Board — Count Color',
      needsVal: true,
      needsTarget: true,
      valLabel: 'Points per Card (+V)',
      diagram: 'board',
      selfNote: 'Counts all matching cards on the 6×6 board after placement (includes itself if its color matches).',
      explain: (c) => `Counts every ${COLORS[c.targetColor].name} card on the entire 6×6 board and multiplies by ${c.value}.`,
      example: (c) => `Example: 4 ${COLORS[c.targetColor].name} cards on board after placement → 4 × ${c.value} = +${4 * c.value} pts.`,
      badge: (c) => `×${c.value} BOARD`,
      short: (c) => `${c.value}× ${COLORS[c.targetColor].name} board`,
      text: (c) => `Scores ${c.value}× the number of ${COLORS[c.targetColor].name} cards on the entire board.`,
      eval: (cell, c, m) => {
        const t = c.targetColor | 0;
        const addLo = c.color === t ? BIT_LO[cell] : 0;
        const addHi = c.color === t ? BIT_HI[cell] : 0;
        return c.value * pop36(m.cmLo[t] | addLo, m.cmHi[t] | addHi);
      }
    },
    adj8_color: {
      group: 'Spatial / Neighbors',
      label: 'Surrounding 8 (3×3 Ring) — Count Color',
      needsVal: true,
      needsTarget: true,
      valLabel: 'Points per Neighbor (+V)',
      diagram: 'adj8',
      selfNote: 'Checks only the up to 8 surrounding squares (orthogonal + diagonal). Never counts itself.',
      explain: (c) => `Counts ${COLORS[c.targetColor].name} cards in the 8 surrounding squares and multiplies by ${c.value}.`,
      example: (c) => `Example: Placed with 3 ${COLORS[c.targetColor].name} cards in the 8 surrounding squares → 3 × ${c.value} = +${3 * c.value} pts.`,
      badge: (c) => `×${c.value} ADJ8`,
      short: (c) => `${c.value}× ${COLORS[c.targetColor].name} adj-8`,
      text: (c) => `Scores ${c.value}× the number of ${COLORS[c.targetColor].name} cards in the 8 surrounding squares.`,
      eval: (cell, c, m) => {
        const t = c.targetColor | 0;
        return c.value * pop36(m.cmLo[t] & ADJ8_LO[cell], m.cmHi[t] & ADJ8_HI[cell]);
      }
    },
    adj4_color: {
      group: 'Spatial / Neighbors',
      label: 'Orthogonal 4 (Cross) — Count Color',
      needsVal: true,
      needsTarget: true,
      valLabel: 'Points per Neighbor (+V)',
      diagram: 'adj4',
      selfNote: 'Checks only Up, Down, Left, Right (no diagonals). Never counts itself.',
      explain: (c) => `Counts orthogonally adjacent ${COLORS[c.targetColor].name} cards (cross) and multiplies by ${c.value}.`,
      example: (c) => `Example: Placed next to 2 orthogonal ${COLORS[c.targetColor].name} cards → 2 × ${c.value} = +${2 * c.value} pts.`,
      badge: (c) => `×${c.value} ADJ4`,
      short: (c) => `${c.value}× ${COLORS[c.targetColor].name} adj-4`,
      text: (c) => `Scores ${c.value}× the number of ${COLORS[c.targetColor].name} cards orthogonally adjacent.`,
      eval: (cell, c, m) => {
        const t = c.targetColor | 0;
        return c.value * pop36(m.cmLo[t] & ADJ4_LO[cell], m.cmHi[t] & ADJ4_HI[cell]);
      }
    },
    row_col_color: {
      group: 'Spatial / Neighbors',
      label: 'Same Row & Column — Count Color',
      needsVal: true,
      needsTarget: true,
      valLabel: 'Points per Card (+V)',
      diagram: 'rowcol',
      selfNote: 'Checks the entire row and column of the placed square (includes itself if its color matches).',
      explain: (c) => `Counts ${COLORS[c.targetColor].name} cards in the same row and column and multiplies by ${c.value}.`,
      example: (c) => `Example: 3 ${COLORS[c.targetColor].name} cards in same row & column → 3 × ${c.value} = +${3 * c.value} pts.`,
      badge: (c) => `×${c.value} R+C`,
      short: (c) => `${c.value}× ${COLORS[c.targetColor].name} row+col`,
      text: (c) => `Scores ${c.value}× the number of ${COLORS[c.targetColor].name} cards in the same row and column.`,
      eval: (cell, c, m) => {
        const t = c.targetColor | 0;
        const addLo = c.color === t ? BIT_LO[cell] : 0;
        const addHi = c.color === t ? BIT_HI[cell] : 0;
        return c.value * pop36((m.cmLo[t] | addLo) & ROW_COL_LO[cell], (m.cmHi[t] | addHi) & ROW_COL_HI[cell]);
      }
    },
    row_color: {
      group: 'Spatial / Neighbors',
      label: 'Same Row — Count Color',
      needsVal: true,
      needsTarget: true,
      valLabel: 'Points per Card (+V)',
      diagram: 'row',
      selfNote: 'Checks the entire row of the placed square (includes itself if its color matches).',
      explain: (c) => `Counts ${COLORS[c.targetColor].name} cards in the same row and multiplies by ${c.value}.`,
      example: (c) => `Example: 3 ${COLORS[c.targetColor].name} cards in the same row → 3 × ${c.value} = +${3 * c.value} pts.`,
      badge: (c) => `×${c.value} ROW`,
      short: (c) => `${c.value}× ${COLORS[c.targetColor].name} row`,
      text: (c) => `Scores ${c.value}× the number of ${COLORS[c.targetColor].name} cards in the same row.`,
      eval: (cell, c, m) => {
        const t = c.targetColor | 0;
        const addLo = c.color === t ? BIT_LO[cell] : 0;
        const addHi = c.color === t ? BIT_HI[cell] : 0;
        return c.value * pop36((m.cmLo[t] | addLo) & ROW_LO[cell], (m.cmHi[t] | addHi) & ROW_HI[cell]);
      }
    },
    column_color: {
      group: 'Spatial / Neighbors',
      label: 'Same Column — Count Color',
      needsVal: true,
      needsTarget: true,
      valLabel: 'Points per Card (+V)',
      diagram: 'column',
      selfNote: 'Checks the entire column of the placed square (includes itself if its color matches).',
      explain: (c) => `Counts ${COLORS[c.targetColor].name} cards in the same column and multiplies by ${c.value}.`,
      example: (c) => `Example: 3 ${COLORS[c.targetColor].name} cards in the same column → 3 × ${c.value} = +${3 * c.value} pts.`,
      badge: (c) => `×${c.value} COL`,
      short: (c) => `${c.value}× ${COLORS[c.targetColor].name} column`,
      text: (c) => `Scores ${c.value}× the number of ${COLORS[c.targetColor].name} cards in the same column.`,
      eval: (cell, c, m) => {
        const t = c.targetColor | 0;
        const addLo = c.color === t ? BIT_LO[cell] : 0;
        const addHi = c.color === t ? BIT_HI[cell] : 0;
        return c.value * pop36((m.cmLo[t] | addLo) & COL_LO[cell], (m.cmHi[t] | addHi) & COL_HI[cell]);
      }
    },
    board_unique_colors: {
      group: 'Board-Wide',
      label: 'Entire Board — Unique Colors',
      needsVal: true,
      needsTarget: false,
      valLabel: 'Points per Unique Color (+V)',
      diagram: 'board',
      selfNote: 'Counts distinct colors on the board after placement (includes this card\'s own color).',
      explain: (c) => `Counts how many distinct colors exist on the 6×6 board and multiplies by ${c.value}.`,
      example: (c) => `Example: 4 distinct colors on the board after placement → 4 × ${c.value} = +${4 * c.value} pts.`,
      badge: (c) => `×${c.value} DIFF`,
      short: (c) => `${c.value}× distinct colors`,
      text: (c) => `Scores ${c.value}× the number of distinct colors on the board.`,
      eval: (cell, c, m) => {
        let u = 0;
        for (let k = 0; k < 5; k++) {
          const lo = m.cmLo[k] | (c.color === k ? BIT_LO[cell] : 0);
          const hi = m.cmHi[k] | (c.color === k ? BIT_HI[cell] : 0);
          if (lo || hi) u++;
        }
        return c.value * u;
      }
    },
    adj8_empty: {
      group: 'Spatial / Neighbors',
      label: 'Surrounding 8 — Empty Squares',
      needsVal: true,
      needsTarget: false,
      valLabel: 'Points per Empty Neighbor (+V)',
      diagram: 'empty8',
      selfNote: 'Checks only the up to 8 surrounding squares for empty tiles. Never counts itself.',
      explain: (c) => `Scores +${c.value} for each empty square among the 8 surrounding squares.`,
      example: (c) => `Example: Placed in an open center with 6 empty neighbors → 6 × ${c.value} = +${6 * c.value} pts.`,
      badge: (c) => `×${c.value} EMPTY`,
      short: (c) => `+${c.value} per empty adj-8`,
      text: (c) => `Scores +${c.value} for each empty square in the 8 surrounding squares.`,
      eval: (cell, c, m) => c.value * pop36(ADJ8_LO[cell] & ((~m.occLo) & MASK18), ADJ8_HI[cell] & ((~m.occHi) & MASK18))
    },
    pair_bonus: {
      group: 'Spatial / Neighbors',
      label: 'Surrounding 8 — Neighbor Pair Bonus',
      needsVal: true,
      needsTarget: true,
      valLabel: 'Bonus Points (+V)',
      diagram: 'adj8',
      selfNote: 'Binary bonus: triggers once if at least 1 matching neighbor is in the 8 surrounding squares (never counts itself).',
      explain: (c) => `Scores a flat +${c.value} bonus if adjacent (8-way) to at least one ${COLORS[c.targetColor].name} card.`,
      example: (c) => `Example: Touching ≥1 ${COLORS[c.targetColor].name} neighbor → +${c.value} pts (otherwise 0).`,
      badge: (c) => `+${c.value} PAIR`,
      short: (c) => `+${c.value} if adj-8 ${COLORS[c.targetColor].name}`,
      text: (c) => `Scores +${c.value} if adjacent (8-way) to at least one ${COLORS[c.targetColor].name} card.`,
      eval: (cell, c, m) => {
        const t = c.targetColor | 0;
        return ((m.cmLo[t] & ADJ8_LO[cell]) || (m.cmHi[t] & ADJ8_HI[cell])) ? c.value : 0;
      }
    },
    board_anti_color: {
      group: 'Board-Wide',
      label: 'Entire Board — Color Penalty (Anti-Color)',
      needsVal: true,
      needsTarget: true,
      valLabel: 'Penalty per Card (-V)',
      diagram: 'anti',
      selfNote: 'Counts all matching cards on the board after placement (includes itself if its color matches) and subtracts V per card.',
      explain: (c) => `Loses -${c.value} points for each ${COLORS[c.targetColor].name} card on the entire 6×6 board.`,
      example: (c) => `Example: 3 ${COLORS[c.targetColor].name} cards on board after placement → 3 × (-${c.value}) = -${3 * c.value} pts.`,
      badge: (c) => `-${c.value} ANTI`,
      short: (c) => `-${c.value}× ${COLORS[c.targetColor].name} board`,
      text: (c) => `Scores -${c.value}× the number of ${COLORS[c.targetColor].name} cards on the entire board.`,
      eval: (cell, c, m) => {
        const t = c.targetColor | 0;
        const addLo = c.color === t ? BIT_LO[cell] : 0;
        const addHi = c.color === t ? BIT_HI[cell] : 0;
        return -c.value * pop36(m.cmLo[t] | addLo, m.cmHi[t] | addHi);
      }
    }
  };
  return CARD_RULES;
}
