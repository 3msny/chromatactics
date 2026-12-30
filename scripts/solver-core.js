'use strict';

import { GAME_RULES } from './game-rules.js';

function createSolverCore() {
  const N = 6, C = 36, M18 = 0x3FFFF;
  const POP16 = new Uint8Array(65536);
  for (let i = 1; i < 65536; i++) POP16[i] = POP16[i >> 1] + (i & 1);
  const pop36 = (lo, hi) => POP16[lo & 0xFFFF] + POP16[lo >>> 16] + POP16[hi & 0xFFFF] + POP16[hi >>> 16];

  const BIT_LO = new Int32Array(C), BIT_HI = new Int32Array(C);
  const ADJ8_LO = new Int32Array(C), ADJ8_HI = new Int32Array(C);
  const ADJ4_LO = new Int32Array(C), ADJ4_HI = new Int32Array(C);
  const ROW_LO = new Int32Array(C), ROW_HI = new Int32Array(C);
  const COL_LO = new Int32Array(C), COL_HI = new Int32Array(C);
  const RC_LO = new Int32Array(C), RC_HI = new Int32Array(C);

  for (let i = 0; i < C; i++) {
    BIT_LO[i] = i < 18 ? (1 << i) : 0;
    BIT_HI[i] = i >= 18 ? (1 << (i - 18)) : 0;
  }
  for (let idx = 0; idx < C; idx++) {
    const r = Math.floor(idx / N), c = idx % N;
    let m8L = 0, m8H = 0, m4L = 0, m4H = 0;
    let rowL = 0, rowH = 0, colL = 0, colH = 0, rcL = 0, rcH = 0;
    for (let i = 0; i < C; i++) {
      const rr = Math.floor(i / N), cc = i % N;
      const dr = Math.abs(rr - r), dc = Math.abs(cc - c);
      if (dr <= 1 && dc <= 1 && i !== idx) { m8L |= BIT_LO[i]; m8H |= BIT_HI[i]; }
      if (dr + dc === 1) { m4L |= BIT_LO[i]; m4H |= BIT_HI[i]; }
      if (rr === r) { rowL |= BIT_LO[i]; rowH |= BIT_HI[i]; }
      if (cc === c) { colL |= BIT_LO[i]; colH |= BIT_HI[i]; }
      if (rr === r || cc === c) { rcL |= BIT_LO[i]; rcH |= BIT_HI[i]; }
    }
    ADJ8_LO[idx] = m8L; ADJ8_HI[idx] = m8H;
    ADJ4_LO[idx] = m4L; ADJ4_HI[idx] = m4H;
    ROW_LO[idx] = rowL; ROW_HI[idx] = rowH;
    COL_LO[idx] = colL; COL_HI[idx] = colH;
    RC_LO[idx] = rcL; RC_HI[idx] = rcH;
  }

  // D4 symmetry tables for 6x6 grid
  const SYM = Array.from({ length: 8 }, () => new Uint8Array(C));
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      const i = r * N + c;
      const coords = [
        [r, c],
        [c, N - 1 - r],
        [N - 1 - r, N - 1 - c],
        [N - 1 - c, r],
        [r, N - 1 - c],
        [N - 1 - r, c],
        [c, r],
        [N - 1 - c, N - 1 - r]
      ];
      for (let s = 0; s < 8; s++) SYM[s][i] = coords[s][0] * N + coords[s][1];
    }
  }
  // 180° rotation and the two axis flips keep rows as rows and columns as columns,
  // so they remain valid even while row_color / column_color cards are unplayed.
  const AXIS_SYMS = [2, 4, 5];

  const SYM_MASK_LO = new Uint32Array(8 * 4 * 512);
  const SYM_MASK_HI = new Uint32Array(8 * 4 * 512);
  for (let s = 0; s < 8; s++) {
    for (let chunk = 0; chunk < 4; chunk++) {
      const base = (s * 4 + chunk) * 512;
      for (let mask = 1; mask < 512; mask++) {
        const bit = mask & -mask;
        const offset = 31 - Math.clz32(bit);
        const cell = chunk * 9 + offset;
        const mapped = SYM[s][cell];
        const prev = mask ^ bit;
        SYM_MASK_LO[base + mask] = SYM_MASK_LO[base + prev] | BIT_LO[mapped];
        SYM_MASK_HI[base + mask] = SYM_MASK_HI[base + prev] | BIT_HI[mapped];
      }
    }
  }

  // Deterministic xorshift32 Zobrist keys (64-bit split into two 32-bit ints)
  let seed = 0x9e3779b9;
  const rng32 = () => {
    seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
    return seed >>> 0;
  };
  const Z_CELL_A = new Uint32Array(C * 5), Z_CELL_B = new Uint32Array(C * 5);
  for (let i = 0; i < C * 5; i++) { Z_CELL_A[i] = rng32(); Z_CELL_B[i] = rng32(); }
  // Per-card keys avoid 8-bit hand-mask aliasing on levels with 9+ cards per hand.
  // Arrays grow on demand with the core's deterministic RNG so keys stay stable
  // across reuseTT solves.
  let cardKeysLen = 0;
  let Z_PCARD_A = new Uint32Array(0), Z_PCARD_B = new Uint32Array(0);
  let Z_CCARD_A = new Uint32Array(0), Z_CCARD_B = new Uint32Array(0);
  let Z_PLY_A = new Uint32Array(0), Z_PLY_B = new Uint32Array(0);
  function ensureKeys(cardCount, plyCount) {
    if (cardCount > cardKeysLen) {
      const grownA = new Uint32Array(cardCount), grownB = new Uint32Array(cardCount);
      grownA.set(Z_PCARD_A); grownB.set(Z_PCARD_B);
      Z_PCARD_A = grownA; Z_PCARD_B = grownB;
      const ccA = new Uint32Array(cardCount), ccB = new Uint32Array(cardCount);
      ccA.set(Z_CCARD_A); ccB.set(Z_CCARD_B);
      Z_CCARD_A = ccA; Z_CCARD_B = ccB;
      for (let i = cardKeysLen; i < cardCount; i++) {
        Z_PCARD_A[i] = rng32(); Z_PCARD_B[i] = rng32();
        Z_CCARD_A[i] = rng32(); Z_CCARD_B[i] = rng32();
      }
      cardKeysLen = cardCount;
    }
    if (plyCount > Z_PLY_A.length) {
      const plyA = new Uint32Array(plyCount), plyB = new Uint32Array(plyCount);
      plyA.set(Z_PLY_A); plyB.set(Z_PLY_B);
      for (let i = Z_PLY_A.length; i < plyCount; i++) {
        plyA[i] = rng32(); plyB[i] = rng32();
      }
      Z_PLY_A = plyA; Z_PLY_B = plyB;
    }
  }
  ensureKeys(64, 40);

  // Persistent 2-way transposition table: two slots per bucket, with a
  // generation counter so a fresh solve invalidates entries in O(1).
  const TT_BITS = 19, TT_SIZE = 1 << (TT_BITS + 1), TT_MASK = (1 << TT_BITS) - 1;
  const ttKeyA = new Uint32Array(TT_SIZE);
  const ttKeyB = new Uint32Array(TT_SIZE);
  const ttVal = new Int16Array(TT_SIZE);
  const ttFlag = new Uint8Array(TT_SIZE); // 0 empty, 1 exact, 2 lower, 3 upper
  const ttMove = new Int16Array(TT_SIZE);
  const ttDepth = new Uint8Array(TT_SIZE);
  const ttGen = new Uint8Array(TT_SIZE);
  let curGen = 0;

  const RULE_ID = GAME_RULES.idByKey;
  const IS_SPATIAL = GAME_RULES.spatialById;
  let activeColorCounts = new Int32Array(5);
  let activeUniqueCount = 0;

  function evalRule(rid, col, val, tgt, cell, cmLo, cmHi, occLo, occHi) {
    switch (rid) {
      case 0: return 0;
      case 1: return val;
      case 2: {
        return val * (activeColorCounts[tgt] + (col === tgt ? 1 : 0));
      }
      case 3: return val * pop36(cmLo[tgt] & ADJ8_LO[cell], cmHi[tgt] & ADJ8_HI[cell]);
      case 4: return val * pop36(cmLo[tgt] & ADJ4_LO[cell], cmHi[tgt] & ADJ4_HI[cell]);
      case 5: {
        const aL = col === tgt ? BIT_LO[cell] : 0;
        const aH = col === tgt ? BIT_HI[cell] : 0;
        return val * pop36((cmLo[tgt] | aL) & RC_LO[cell], (cmHi[tgt] | aH) & RC_HI[cell]);
      }
      case 10: {
        const aL = col === tgt ? BIT_LO[cell] : 0;
        const aH = col === tgt ? BIT_HI[cell] : 0;
        return val * pop36((cmLo[tgt] | aL) & ROW_LO[cell], (cmHi[tgt] | aH) & ROW_HI[cell]);
      }
      case 11: {
        const aL = col === tgt ? BIT_LO[cell] : 0;
        const aH = col === tgt ? BIT_HI[cell] : 0;
        return val * pop36((cmLo[tgt] | aL) & COL_LO[cell], (cmHi[tgt] | aH) & COL_HI[cell]);
      }
      case 6: return val * (activeUniqueCount + (activeColorCounts[col] === 0 ? 1 : 0));
      case 7: return val * pop36(ADJ8_LO[cell] & ((~occLo) & M18), ADJ8_HI[cell] & ((~occHi) & M18));
      case 8: return ((cmLo[tgt] & ADJ8_LO[cell]) || (cmHi[tgt] & ADJ8_HI[cell])) ? val : 0;
      case 9: {
        return -val * (activeColorCounts[tgt] + (col === tgt ? 1 : 0));
      }
    }
    return 0;
  }

  function solve(req, onProgress = null) {
    const t0 = performance.now();
    const timeLimit = req.noTimeout ? Infinity : (req.timeLimitMs || 3500);
    const turnSeq = req.turnSeq;
    const totalPlies = turnSeq.length;
    const MAX_PLY = Math.max(38, totalPlies + 1);
    const startPly = req.ply | 0;

    function prepHand(rawHand) {
      const sigToGroup = new Map();
      let nextGroup = 0;
      return rawHand.map(c => {
        const rid = RULE_ID[c.rule] ?? 0;
        const color = c.color | 0;
        const value = c.value | 0;
        const target = c.targetColor | 0;
        const sig = `${color}|${rid}|${value}|${target}`;
        let group = sigToGroup.get(sig);
        if (group === undefined) {
          group = nextGroup++;
          sigToGroup.set(sig, group);
        }
        return { color, rid, value, target, groupBit: 1 << group, sig };
      });
    }

    const pHand = prepHand(req.pHand);
    const cHand = prepHand(req.cHand);

    let pSpatialMask = 0, cSpatialMask = 0, pAxisMask = 0, cAxisMask = 0;
    for (let i = 0; i < pHand.length; i++) {
      if (IS_SPATIAL[pHand[i].rid]) pSpatialMask |= 1 << i;
      if (pHand[i].rid === 10 || pHand[i].rid === 11) pAxisMask |= 1 << i;
    }
    for (let i = 0; i < cHand.length; i++) {
      if (IS_SPATIAL[cHand[i].rid]) cSpatialMask |= 1 << i;
      if (cHand[i].rid === 10 || cHand[i].rid === 11) cAxisMask |= 1 << i;
    }

    const cmLo = new Int32Array(5), cmHi = new Int32Array(5);
    activeColorCounts = new Int32Array(5);
    activeUniqueCount = 0;
    let occLo = 0, occHi = 0;
    let zA = 0, zB = 0;
    for (let i = 0; i < C; i++) {
      const col = req.board[i];
      if (col >= 0 && col < 5) {
        cmLo[col] |= BIT_LO[i];
        cmHi[col] |= BIT_HI[i];
        if (activeColorCounts[col] === 0) activeUniqueCount++;
        activeColorCounts[col]++;
        occLo |= BIT_LO[i];
        occHi |= BIT_HI[i];
        zA = (zA ^ Z_CELL_A[i * 5 + col]) >>> 0;
        zB = (zB ^ Z_CELL_B[i * 5 + col]) >>> 0;
      }
    }

    const startPMask = req.pMask | 0;
    const startCMask = req.cMask | 0;

    ensureKeys(Math.max(pHand.length, cHand.length), MAX_PLY + 1);

    // Seed the Zobrist key with all unplayed cards; make/unmake toggles them.
    for (let i = 0; i < pHand.length; i++) {
      if (startPMask & (1 << i)) {
        zA = (zA ^ Z_PCARD_A[i]) >>> 0;
        zB = (zB ^ Z_PCARD_B[i]) >>> 0;
      }
    }
    for (let i = 0; i < cHand.length; i++) {
      if (startCMask & (1 << i)) {
        zA = (zA ^ Z_CCARD_A[i]) >>> 0;
        zB = (zB ^ Z_CCARD_B[i]) >>> 0;
      }
    }

    if (startPly >= totalPlies) {
      return {
        valueForP: (req.pScore | 0) - (req.cScore | 0),
        remainingForMover: 0,
        bestMove: null,
        pv: [],
        candidates: [],
        nodes: 1,
        ttHits: 0,
        depthStats: [],
        elapsedMs: 0,
        status: 'EXACT'
      };
    }

    // Reuse is safe only while hands, turn sequence, and rules stay fixed.
    // A fresh solve bumps the generation instead of clearing 1M TT slots.
    if (!req.reuseTT) {
      if (curGen >= 254) {
        ttGen.fill(0);
        curGen = 1;
      } else {
        curGen++;
      }
    }

    let nodes = 0;
    let ttHits = 0;
    let timedOut = false;
    const killers = new Int32Array(MAX_PLY * 2);
    killers.fill(-1);
    // History heuristic: [side * maxCards * C + cardIdx * C + cell]
    const maxCards = Math.max(pHand.length, cHand.length, 1);
    const history = new Int32Array(2 * maxCards * C);

    function recordKiller(ply, mvCode) {
      const k1 = ply * 2, k2 = k1 + 1;
      if (killers[k1] !== mvCode) {
        killers[k2] = killers[k1];
        killers[k1] = mvCode;
      }
    }

    function recordCutoff(isP, mvCode, depthRem) {
      const ci = mvCode >> 6, cell = mvCode & 63;
      if (ci >= maxCards || cell >= C) return;
      const idx = ((isP ? 0 : 1) * maxCards + ci) * C + cell;
      history[idx] += depthRem * depthRem;
      if (history[idx] > 120000) {
        for (let i = 0; i < history.length; i++) history[i] >>= 1;
      }
    }

    function histOrder(histBase, ci, cell) {
      return Math.min(10000, history[histBase + ci * C + cell] >> 4);
    }

    // timingRisk depends only on turnSeq and ply, so compute it once per solve.
    const timingRiskByPly = Array.from({ length: MAX_PLY + 1 }, () => new Float32Array(2));
    for (let p = 0; p < totalPlies; p++) {
      const counts = [0, 0], relSums = [0, 0];
      let opponentTotal = 0;
      for (let f = p; f < totalPlies; f++) {
        const side = turnSeq[f] === 'P' ? 0 : 1;
        counts[side]++;
        relSums[side] += f - p;
        if (side === 1) opponentTotal++; // side 0's opponent is C
      }
      const opponentCount = [opponentTotal, counts[0]];
      for (let side = 0; side < 2; side++) {
        const oppChar = side === 0 ? 'C' : 'P';
        let opponentBefore = 0;
        for (let f = p; f < totalPlies; f++) {
          if (turnSeq[f] === oppChar && (f - p) < relSums[side] / counts[side]) opponentBefore++;
        }
        if (counts[side] && opponentCount[side]) {
          timingRiskByPly[p][side] = 0.2 * opponentBefore / opponentCount[side];
        }
      }
    }

    // Helper: compute canonical empty cells under D4 symmetries preserving current board colors
    const symBuf = new Int32Array(8);
    const seenCell = new Uint8Array(C);

    function getActiveSyms(pMask, cMask) {
      let count = 0;
      symBuf[count++] = 0;
      const hasAxisSpecificRule = ((pMask & pAxisMask) | (cMask & cAxisMask)) !== 0;
      // Transposing symmetries (1, 3, 6, 7) swap rows and columns, so they are
      // unsafe while row_color / column_color cards remain; axis flips stay valid.
      const first = hasAxisSpecificRule ? 0 : 1;
      const last = hasAxisSpecificRule ? AXIS_SYMS.length : 8;
      for (let i = first; i < last; i++) {
        const s = hasAxisSpecificRule ? AXIS_SYMS[i] : i;
        let ok = isSymmetricMask(s, occLo, occHi);
        for (let k = 0; k < 5 && ok; k++) {
          if (cmLo[k] || cmHi[k]) ok = isSymmetricMask(s, cmLo[k], cmHi[k]);
        }
        if (ok) symBuf[count++] = s;
      }
      return count;
    }

    function isSymmetricMask(sym, lo, hi) {
      const base = sym * 4 * 512;
      const outLo = SYM_MASK_LO[base + (lo & 511)]
        | SYM_MASK_LO[base + 512 + ((lo >>> 9) & 511)]
        | SYM_MASK_LO[base + 1024 + (hi & 511)]
        | SYM_MASK_LO[base + 1536 + ((hi >>> 9) & 511)];
      const outHi = SYM_MASK_HI[base + (lo & 511)]
        | SYM_MASK_HI[base + 512 + ((lo >>> 9) & 511)]
        | SYM_MASK_HI[base + 1024 + (hi & 511)]
        | SYM_MASK_HI[base + 1536 + ((hi >>> 9) & 511)];
      return outLo === lo && outHi === hi;
    }

    function getCanonicalEmptyCells(outArr, pMask, cMask) {
      let nOut = 0;
      const nSym = getActiveSyms(pMask, cMask);
      if (nSym === 1) {
        for (let i = 0; i < C; i++) {
          if (!(i < 18 ? (occLo & (1 << i)) : (occHi & (1 << (i - 18))))) outArr[nOut++] = i;
        }
        return nOut;
      }
      seenCell.fill(0);
      for (let i = 0; i < C; i++) {
        if (seenCell[i]) continue;
        if (i < 18 ? (occLo & (1 << i)) : (occHi & (1 << (i - 18)))) continue;
        outArr[nOut++] = i;
        for (let si = 0; si < nSym; si++) seenCell[SYM[symBuf[si]][i]] = 1;
      }
      return nOut;
    }

    function hasAnySpatialRemaining(pMask, cMask) {
      return ((pMask & pSpatialMask) | (cMask & cSpatialMask)) !== 0;
    }

    const remColorScratch = new Int32Array(5);
    const boundsScratch = { lo: 0, hi: 0 };
    function remainingExactBounds(ply, pMask, cMask) {
      const remColor = remColorScratch;
      remColor.fill(0);
      for (let i = 0; i < pHand.length; i++) {
        if (pMask & (1 << i)) remColor[pHand[i].color]++;
      }
      for (let i = 0; i < cHand.length; i++) {
        if (cMask & (1 << i)) remColor[cHand[i].color]++;
      }

      // Bounds are expressed as multipliers of card.value so negative values
      // stay admissible after the final min/max ordering.
      let maxUnique = activeUniqueCount;
      for (let k = 0; k < 5; k++) {
        if (!activeColorCounts[k] && remColor[k] > 0) maxUnique++;
      }
      const emptyCnt = C - pop36(occLo, occHi);
      let pMin = 0, pMax = 0, cMin = 0, cMax = 0;
      for (let side = 0; side < 2; side++) {
        const hand = side === 0 ? pHand : cHand;
        const mask = side === 0 ? pMask : cMask;
        let sideMin = 0, sideMax = 0;

        for (let i = 0; i < hand.length; i++) {
          if (!(mask & (1 << i))) continue;
          const card = hand[i];
          const self = card.color === card.target ? 1 : 0;
          const tgtCount = activeColorCounts[card.target];
          const tgtPotential = tgtCount + remColor[card.target];
          let lo = 0, hi = 0;

          switch (card.rid) {
            case 0: break;
            case 1: lo = hi = 1; break;
            // Board-wide rules depend on cards played before them, so their
            // board counts can still grow by up to remColor[target].
            case 2: lo = tgtCount + self; hi = tgtPotential; break;
            case 6:
              lo = activeUniqueCount + (activeColorCounts[card.color] ? 0 : 1);
              hi = maxUnique;
              break;
            case 9: lo = -tgtPotential; hi = -(tgtCount + self); break;
            // Adjacency rules exclude the placed card itself from its neighborhood.
            case 3: hi = Math.min(8, tgtPotential - self); break;
            case 4: hi = Math.min(4, tgtPotential - self); break;
            // The placed card itself occupies one empty square outside its ADJ8 ring.
            case 7: hi = Math.min(8, emptyCnt - 1); break;
            case 8: hi = tgtPotential - self > 0 ? 1 : 0; break;
            case 5: lo = self; hi = Math.min(11, tgtPotential); break;
            case 10:
            case 11:
              lo = self;
              hi = Math.min(6, tgtPotential);
              break;
          }

          const sLo = card.value * lo, sHi = card.value * hi;
          sideMin += sLo < sHi ? sLo : sHi;
          sideMax += sLo < sHi ? sHi : sLo;
        }

        if (side === 0) { pMin = sideMin; pMax = sideMax; }
        else { cMin = sideMin; cMax = sideMax; }
      }

      if (turnSeq[ply] === 'P') {
        boundsScratch.lo = pMin - cMax;
        boundsScratch.hi = pMax - cMin;
      } else {
        boundsScratch.lo = cMin - pMax;
        boundsScratch.hi = cMax - pMin;
      }
    }

    // Pre-allocated per-ply move buffers (at most 36 cells × cards in the larger hand)
    const MAX_MOVES = C * Math.max(pHand.length, cHand.length, 1);
    const totalCards = pHand.length + cHand.length;
    const cellBufs = Array.from({ length: MAX_PLY }, () => new Uint8Array(C));
    const mvCardBufs = Array.from({ length: MAX_PLY }, () => new Uint8Array(MAX_MOVES));
    const mvCellBufs = Array.from({ length: MAX_PLY }, () => new Uint8Array(MAX_MOVES));
    const mvPtsBufs = Array.from({ length: MAX_PLY }, () => new Int16Array(MAX_MOVES));
    const mvOrdBufs = Array.from({ length: MAX_PLY }, () => new Int32Array(MAX_MOVES));
    const frontierScratch = Array.from({ length: MAX_PLY }, () => ({
      cards: new Array(totalCards),
      sides: new Uint8Array(totalCards),
      values: new Int32Array(totalCards),
      best: new Int32Array(totalCards),
      second: new Int32Array(totalCards),
      bestCell: new Int8Array(totalCards),
      claims: new Uint8Array(C),
      colorCounts: new Uint8Array(5),
      timingRisk: new Float32Array(2)
    }));

    const INF = 20000;

    // Exact fast 1-ply leaf solver (no recursion needed!)
    function evalLeaf(ply, pMask, cMask, outBest) {
      const isP = turnSeq[ply] === 'P';
      const hand = isP ? pHand : cHand;
      const mask = isP ? pMask : cMask;
      let best = -INF;
      let bestMv = -1;
      let seenGroups = 0;
      for (let ci = 0; ci < hand.length; ci++) {
        if (!(mask & (1 << ci))) continue;
        const card = hand[ci];
        if (seenGroups & card.groupBit) continue;
        seenGroups |= card.groupBit;
        const isSp = IS_SPATIAL[card.rid];
        if (!isSp) {
          const eLo = (~occLo) & M18;
          const eHi = (~occHi) & M18;
          if (eLo || eHi) {
            const cell = eLo ? (31 - Math.clz32(eLo & -eLo))
              : (18 + (31 - Math.clz32(eHi & -eHi)));
            const pts = evalRule(card.rid, card.color, card.value, card.target, cell, cmLo, cmHi, occLo, occHi);
            if (pts > best) { best = pts; bestMv = (ci << 6) | cell; }
          }
          continue;
        }
        let eLo = (~occLo) & M18;
        while (eLo) {
          const lsb = eLo & -eLo;
          const cell = 31 - Math.clz32(lsb);
          eLo ^= lsb;
          const pts = evalRule(card.rid, card.color, card.value, card.target, cell, cmLo, cmHi, occLo, occHi);
          if (pts > best) { best = pts; bestMv = (ci << 6) | cell; }
        }
        let eHi = (~occHi) & M18;
        while (eHi) {
          const lsb = eHi & -eHi;
          const cell = 18 + (31 - Math.clz32(lsb));
          eHi ^= lsb;
          const pts = evalRule(card.rid, card.color, card.value, card.target, cell, cmLo, cmHi, occLo, occHi);
          if (pts > best) { best = pts; bestMv = (ci << 6) | cell; }
        }
      }
      if (outBest) outBest.mv = bestMv;
      return best === -INF ? 0 : best;
    }

    function evalFrontier(ply, pMask, cMask) {
      const scratch = frontierScratch[ply];
      const {
        cards,
        sides,
        values,
        best: bestValues,
        second: secondValues,
        bestCell: bestCells,
        claims
      } = scratch;
      const { colorCounts, timingRisk } = scratch;
      const riskRow = timingRiskByPly[ply];
      timingRisk[0] = riskRow[0];
      timingRisk[1] = riskRow[1];
      colorCounts.fill(0);
      claims.fill(0);
      let count = 0;
      let remainingColorMask = 0;
      for (let ci = 0; ci < pHand.length; ci++) {
        if (pMask & (1 << ci)) {
          const card = pHand[ci];
          cards[count] = card;
          sides[count++] = 0;
          colorCounts[card.color]++;
          remainingColorMask |= 1 << card.color;
        }
      }
      for (let ci = 0; ci < cHand.length; ci++) {
        if (cMask & (1 << ci)) {
          const card = cHand[ci];
          cards[count] = card;
          sides[count++] = 1;
          colorCounts[card.color]++;
          remainingColorMask |= 1 << card.color;
        }
      }

      let currentColorMask = 0;
      for (let color = 0; color < 5; color++) {
        if (activeColorCounts[color]) {
          currentColorMask |= 1 << color;
        }
      }

      const eLo0 = (~occLo) & M18;
      const eHi0 = (~occHi) & M18;
      const firstEmpty = eLo0 ? (31 - Math.clz32(eLo0 & -eLo0))
        : (eHi0 ? 18 + (31 - Math.clz32(eHi0 & -eHi0)) : -1);

      for (let i = 0; i < count; i++) {
        const card = cards[i];
        bestCells[i] = -1;
        values[i] = 0;
        if (!IS_SPATIAL[card.rid]) {
          let estimate;
          if (card.rid === 2 || card.rid === 9) {
            const targetCount = activeColorCounts[card.target];
            const selfMatch = card.color === card.target ? 1 : 0;
            const futureMatches = colorCounts[card.target] - selfMatch;
            const expectedCount = targetCount + selfMatch + futureMatches * 0.5;
            estimate = Math.round((card.rid === 9 ? -card.value : card.value) * expectedCount);
          } else if (card.rid === 6) {
            let expectedUnique = activeUniqueCount;
            if (!(currentColorMask & (1 << card.color))) expectedUnique++;
            for (let color = 0; color < 5; color++) {
              if (!(currentColorMask & (1 << color)) && color !== card.color && (remainingColorMask & (1 << color))) {
                expectedUnique += 0.5;
              }
            }
            estimate = Math.round(card.value * expectedUnique);
          } else {
            estimate = firstEmpty >= 0
              ? evalRule(card.rid, card.color, card.value, card.target, firstEmpty, cmLo, cmHi, occLo, occHi)
              : 0;
          }
          values[i] = estimate;
          continue;
        }

        let best = -INF, second = -INF, bestCell = -1;
        let eLo = (~occLo) & M18;
        while (eLo) {
          const lsb = eLo & -eLo;
          eLo ^= lsb;
          const cell = 31 - Math.clz32(lsb);
          const score = evalRule(card.rid, card.color, card.value, card.target, cell, cmLo, cmHi, occLo, occHi);
          if (score > best) { second = best; best = score; bestCell = cell; }
          else if (score > second) { second = score; }
        }
        let eHi = (~occHi) & M18;
        while (eHi) {
          const lsb = eHi & -eHi;
          eHi ^= lsb;
          const cell = 18 + (31 - Math.clz32(lsb));
          const score = evalRule(card.rid, card.color, card.value, card.target, cell, cmLo, cmHi, occLo, occHi);
          if (score > best) { second = best; best = score; bestCell = cell; }
          else if (score > second) { second = score; }
        }
        if (bestCell >= 0) claims[bestCell]++;
        bestCells[i] = bestCell;
        bestValues[i] = bestCell < 0 ? 0 : best;
        secondValues[i] = bestCell < 0 ? 0 : (second === -INF ? best : second);
      }

      let pPotential = 0, cPotential = 0;
      for (let i = 0; i < count; i++) {
        let value = values[i];
        if (bestCells[i] >= 0) {
          const competingClaims = claims[bestCells[i]] - 1;
          const contention = Math.min(0.3, competingClaims * 0.1);
          const blend = Math.min(0.5, 0.1 + timingRisk[sides[i]] + contention);
          value = Math.round(bestValues[i] * (1 - blend) + secondValues[i] * blend);
        }
        if (sides[i] === 0) pPotential += value;
        else cPotential += value;
      }

      return turnSeq[ply] === 'P' ? pPotential - cPotential : cPotential - pPotential;
    }

    // Locate the matching way, an unused way, or the shallowest replacement.
    function findTTSlot(hA, hB) {
      const base = ((hA ^ hB) & TT_MASK) << 1;
      const s0 = base, s1 = base + 1;
      const g0 = ttGen[s0], g1 = ttGen[s1];
      const m0 = g0 === curGen && ttKeyA[s0] === hA && ttKeyB[s0] === hB;
      const m1 = g1 === curGen && ttKeyA[s1] === hA && ttKeyB[s1] === hB;
      if (m0 && m1) return ttDepth[s0] >= ttDepth[s1] ? s0 : s1;
      if (m0) return s0;
      if (m1) return s1;
      if (g0 !== curGen) return s0;
      if (g1 !== curGen) return s1;
      return ttDepth[s0] <= ttDepth[s1] ? s0 : s1;
    }

    function storeTT(slot, hA, hB, value, flag, move, depthRem) {
      // Only prefer a deeper entry for the same position; a different colliding
      // position must be able to replace deep stale entries (notably under reuseTT).
      if (ttGen[slot] === curGen && ttKeyA[slot] === hA && ttKeyB[slot] === hB
        && depthRem < ttDepth[slot]) return;
      ttKeyA[slot] = hA;
      ttKeyB[slot] = hB;
      ttVal[slot] = value;
      ttFlag[slot] = flag;
      ttMove[slot] = move;
      ttDepth[slot] = depthRem;
      ttGen[slot] = curGen;
    }

    // Make one move at the penultimate ply and score it directly with evalLeaf.
    function evalTwoPlyChild(ply, isP, sameNext, ci, cell, pts, nextPMask, nextCMask) {
      const col = (isP ? pHand : cHand)[ci].color;
      const bLo = BIT_LO[cell], bHi = BIT_HI[cell];
      cmLo[col] |= bLo; cmHi[col] |= bHi;
      occLo |= bLo; occHi |= bHi;
      if (activeColorCounts[col] === 0) activeUniqueCount++;
      activeColorCounts[col]++;
      const cardKeyA = isP ? Z_PCARD_A[ci] : Z_CCARD_A[ci];
      const cardKeyB = isP ? Z_PCARD_B[ci] : Z_CCARD_B[ci];
      zA = (zA ^ Z_CELL_A[cell * 5 + col] ^ cardKeyA) >>> 0;
      zB = (zB ^ Z_CELL_B[cell * 5 + col] ^ cardKeyB) >>> 0;

      nodes++;
      const leaf = evalLeaf(ply + 1, nextPMask, nextCMask, null);
      const val = sameNext ? pts + leaf : pts - leaf;

      cmLo[col] &= ~bLo; cmHi[col] &= ~bHi;
      occLo &= ~bLo; occHi &= ~bHi;
      activeColorCounts[col]--;
      if (activeColorCounts[col] === 0) activeUniqueCount--;
      zA = (zA ^ Z_CELL_A[cell * 5 + col] ^ cardKeyA) >>> 0;
      zB = (zB ^ Z_CELL_B[cell * 5 + col] ^ cardKeyB) >>> 0;
      return timedOut ? null : val;
    }

    // Dedicated exact 2-ply solver: the penultimate ply is the widest layer of
    // the tree, so call evalLeaf on each child directly without recursion.
    function evalTwoPly(ply, pMask, cMask, alpha, beta) {
      nodes++;
      if ((nodes & 4095) === 0 && performance.now() - t0 > timeLimit) {
        timedOut = true;
        return 0;
      }
      const isP = turnSeq[ply] === 'P';
      const hand = isP ? pHand : cHand;
      const mask = isP ? pMask : cMask;
      const sameNext = turnSeq[ply + 1] === turnSeq[ply];
      const depthRem = 2;
      let origAlpha = alpha;

      // Cheap exact bounds often cut off an entire 2-ply subtree before move generation.
      remainingExactBounds(ply, pMask, cMask);
      const boundLo = boundsScratch.lo, boundHi = boundsScratch.hi;
      if (boundHi <= alpha) return boundHi;
      if (boundLo >= beta) return boundLo;
      if (boundLo > alpha) alpha = boundLo;
      if (boundHi < beta) beta = boundHi;
      origAlpha = alpha;

      const hA = (zA ^ Z_PLY_A[ply]) >>> 0;
      const hB = (zB ^ Z_PLY_B[ply]) >>> 0;
      const slot = findTTSlot(hA, hB);
      let ttBestMv = -1;
      if (ttGen[slot] === curGen && ttKeyA[slot] === hA && ttKeyB[slot] === hB) {
        ttHits++;
        ttBestMv = ttMove[slot];
        const fl = ttFlag[slot], tv = ttVal[slot];
        if (fl === 1 && ttDepth[slot] >= depthRem) return tv;
        if (fl === 2) { if (tv > alpha) alpha = tv; }
        else if (fl === 3) { if (tv < beta) beta = tv; }
        if (alpha >= beta) return tv;
      }

      let bestVal = -INF, bestMv = -1;
      // Try the TT move before generating any other moves.
      if (ttBestMv >= 0) {
        const tci = ttBestMv >> 6, tcell = ttBestMv & 63;
        if (tci < hand.length && tcell < C && (mask & (1 << tci))
          && !(tcell < 18 ? (occLo & BIT_LO[tcell]) : (occHi & BIT_HI[tcell]))) {
          const card = hand[tci];
          const pts = evalRule(card.rid, card.color, card.value, card.target, tcell, cmLo, cmHi, occLo, occHi);
          const val = evalTwoPlyChild(
            ply, isP, sameNext, tci, tcell, pts,
            isP ? (pMask & ~(1 << tci)) : pMask,
            isP ? cMask : (cMask & ~(1 << tci))
          );
          if (val === null) return 0;
          bestVal = val;
          bestMv = ttBestMv;
          if (bestVal > alpha) alpha = bestVal;
          if (alpha >= beta) {
            recordKiller(ply, bestMv);
            recordCutoff(isP, bestMv, depthRem);
            storeTT(findTTSlot(hA, hB), hA, hB, bestVal, 2, bestMv, depthRem);
            return bestVal;
          }
        }
      }

      const cells = cellBufs[ply];
      let nCells = 0;
      if (!hasAnySpatialRemaining(pMask, cMask)) {
        for (let i = 0; i < C; i++) {
          if (!(i < 18 ? (occLo & (1 << i)) : (occHi & (1 << (i - 18))))) { cells[0] = i; nCells = 1; break; }
        }
      } else {
        nCells = getCanonicalEmptyCells(cells, pMask, cMask);
      }

      const mvCard = mvCardBufs[ply];
      const mvCell = mvCellBufs[ply];
      const mvPts = mvPtsBufs[ply];
      const mvOrd = mvOrdBufs[ply];
      const k1 = killers[ply * 2], k2 = killers[ply * 2 + 1];
      const histBase = (isP ? 0 : 1) * maxCards * C;
      let nMoves = 0, seenGroups = 0;

      for (let ci = 0; ci < hand.length; ci++) {
        if (!(mask & (1 << ci))) continue;
        const card = hand[ci];
        if (seenGroups & card.groupBit) continue;
        seenGroups |= card.groupBit;

        const nextHasSpatial = (((isP ? (pMask & ~(1 << ci)) : pMask) & pSpatialMask)
          | ((isP ? cMask : (cMask & ~(1 << ci))) & cSpatialMask)) !== 0;

        if (!nextHasSpatial) {
          let bestCell = nCells ? cells[0] : -1;
          let bestPts = bestCell >= 0
            ? evalRule(card.rid, card.color, card.value, card.target, bestCell, cmLo, cmHi, occLo, occHi)
            : 0;
          if (bestCell >= 0 && IS_SPATIAL[card.rid]) {
            for (let k = 1; k < nCells; k++) {
              const cell = cells[k];
              const pts = evalRule(card.rid, card.color, card.value, card.target, cell, cmLo, cmHi, occLo, occHi);
              if (pts > bestPts) { bestPts = pts; bestCell = cell; }
            }
          }
          if (bestCell >= 0) {
            const mvCode = (ci << 6) | bestCell;
            if (bestMv === mvCode) continue;
            mvCard[nMoves] = ci;
            mvCell[nMoves] = bestCell;
            mvPts[nMoves] = bestPts;
            mvOrd[nMoves] = bestPts * 16 + histOrder(histBase, ci, bestCell)
              + (mvCode === k1 ? 50000 : (mvCode === k2 ? 40000 : 0));
            nMoves++;
          }
          continue;
        }

        for (let k = 0; k < nCells; k++) {
          const cell = cells[k];
          const mvCode = (ci << 6) | cell;
          if (bestMv === mvCode) continue;
          const pts = evalRule(card.rid, card.color, card.value, card.target, cell, cmLo, cmHi, occLo, occHi);
          mvCard[nMoves] = ci;
          mvCell[nMoves] = cell;
          mvPts[nMoves] = pts;
          let ord = pts * 16 + histOrder(histBase, ci, cell);
          if (mvCode === k1) ord += 50000;
          else if (mvCode === k2) ord += 40000;
          else if ((occLo & ADJ8_LO[cell]) || (occHi & ADJ8_HI[cell])) ord += 4;
          mvOrd[nMoves] = ord;
          nMoves++;
        }
      }

      if (nMoves === 0) {
        storeTT(findTTSlot(hA, hB), hA, hB, bestVal === -INF ? 0 : bestVal, 1, bestMv, depthRem);
        return bestVal === -INF ? 0 : bestVal;
      }

      for (let m = 0; m < nMoves; m++) {
        let bestIdx = m, bestOrd = mvOrd[m];
        for (let j = m + 1; j < nMoves; j++) {
          if (mvOrd[j] > bestOrd) { bestOrd = mvOrd[j]; bestIdx = j; }
        }
        if (bestIdx !== m) {
          let tmp = mvCard[m]; mvCard[m] = mvCard[bestIdx]; mvCard[bestIdx] = tmp;
          tmp = mvCell[m]; mvCell[m] = mvCell[bestIdx]; mvCell[bestIdx] = tmp;
          tmp = mvPts[m]; mvPts[m] = mvPts[bestIdx]; mvPts[bestIdx] = tmp;
          tmp = mvOrd[m]; mvOrd[m] = mvOrd[bestIdx]; mvOrd[bestIdx] = tmp;
        }
        const ci = mvCard[m], cell = mvCell[m], pts = mvPts[m];
        const val = evalTwoPlyChild(
          ply, isP, sameNext, ci, cell, pts,
          isP ? (pMask & ~(1 << ci)) : pMask,
          isP ? cMask : (cMask & ~(1 << ci))
        );
        if (val === null) return 0;
        if (val > bestVal) { bestVal = val; bestMv = (ci << 6) | cell; }
        if (bestVal > alpha) alpha = bestVal;
        if (alpha >= beta) {
          recordKiller(ply, bestMv);
          recordCutoff(isP, bestMv, depthRem);
          break;
        }
      }

      let flag = 1;
      if (bestVal <= origAlpha) flag = 3;
      else if (bestVal >= beta) flag = 2;
      storeTT(findTTSlot(hA, hB), hA, hB, bestVal, flag, bestMv, depthRem);
      return bestVal;
    }

    function negamax(ply, pMask, cMask, alpha, beta, depthRem) {
      nodes++;
      if ((nodes & 4095) === 0 && performance.now() - t0 > timeLimit) {
        timedOut = true;
        return 0;
      }
      if (ply >= totalPlies) return 0;

      // Fast exact leaf / dedicated exact 2-ply solver
      if (ply === totalPlies - 1) {
        return evalLeaf(ply, pMask, cMask, null);
      }
      if (ply === totalPlies - 2) {
        return evalTwoPly(ply, pMask, cMask, alpha, beta);
      }

      // Exact admissible bounds at full remaining depth. These bounds are deliberately
      // conservative; shallow/heuristic searches never invoke this cutoff.
      let origAlpha = alpha;
      if (depthRem >= totalPlies - ply) {
        remainingExactBounds(ply, pMask, cMask);
        const boundLo = boundsScratch.lo, boundHi = boundsScratch.hi;
        if (boundHi <= alpha) return boundHi;
        if (boundLo >= beta) return boundLo;
        // The exact value is guaranteed within [boundLo, boundHi], so tighten the window.
        if (boundLo > alpha) alpha = boundLo;
        if (boundHi < beta) beta = boundHi;
        origAlpha = alpha;
      }
      const hA = (zA ^ Z_PLY_A[ply]) >>> 0;
      const hB = (zB ^ Z_PLY_B[ply]) >>> 0;
      const slot = findTTSlot(hA, hB);
      let ttBestMv = -1;

      if (ttGen[slot] === curGen && ttKeyA[slot] === hA && ttKeyB[slot] === hB && ttDepth[slot] >= depthRem) {
        ttHits++;
        const fl = ttFlag[slot];
        const tv = ttVal[slot];
        ttBestMv = ttMove[slot];
        if (fl === 1) return tv;
        if (fl === 2) { if (tv > alpha) alpha = tv; }
        else if (fl === 3) { if (tv < beta) beta = tv; }
        if (alpha >= beta) return tv;
      } else if (ttGen[slot] === curGen && ttKeyA[slot] === hA && ttKeyB[slot] === hB) {
        ttBestMv = ttMove[slot];
      }

      if (depthRem <= 0) {
        return evalFrontier(ply, pMask, cMask);
      }

      const isP = turnSeq[ply] === 'P';
      const hand = isP ? pHand : cHand;
      const mask = isP ? pMask : cMask;
      const sameNext = (ply + 1 < totalPlies) && (turnSeq[ply + 1] === turnSeq[ply]);
      let bestVal = -INF, bestMv = -1, triedTT = false;

      if (ttBestMv >= 0) {
        const ttCi = ttBestMv >> 6, ttCell = ttBestMv & 63;
        if (ttCi < hand.length && ttCell < C && (mask & (1 << ttCi))
          && !(ttCell < 18 ? (occLo & BIT_LO[ttCell]) : (occHi & BIT_HI[ttCell]))) {
          triedTT = true;
          const card = hand[ttCi], col = card.color;
          const pts = evalRule(card.rid, col, card.value, card.target, ttCell, cmLo, cmHi, occLo, occHi);
          const bLo = BIT_LO[ttCell], bHi = BIT_HI[ttCell];
          cmLo[col] |= bLo; cmHi[col] |= bHi;
          occLo |= bLo; occHi |= bHi;
          if (activeColorCounts[col] === 0) activeUniqueCount++;
          activeColorCounts[col]++;
          const cardKeyA = isP ? Z_PCARD_A[ttCi] : Z_CCARD_A[ttCi];
          const cardKeyB = isP ? Z_PCARD_B[ttCi] : Z_CCARD_B[ttCi];
          zA = (zA ^ Z_CELL_A[ttCell * 5 + col] ^ cardKeyA) >>> 0;
          zB = (zB ^ Z_CELL_B[ttCell * 5 + col] ^ cardKeyB) >>> 0;

          const nextPMask = isP ? (pMask & ~(1 << ttCi)) : pMask;
          const nextCMask = isP ? cMask : (cMask & ~(1 << ttCi));
          const val = sameNext
            ? pts + negamax(ply + 1, nextPMask, nextCMask, alpha - pts, beta - pts, depthRem - 1)
            : pts - negamax(ply + 1, nextPMask, nextCMask, -(beta - pts), -(alpha - pts), depthRem - 1);

          cmLo[col] &= ~bLo; cmHi[col] &= ~bHi;
          occLo &= ~bLo; occHi &= ~bHi;
          activeColorCounts[col]--;
          if (activeColorCounts[col] === 0) activeUniqueCount--;
          zA = (zA ^ Z_CELL_A[ttCell * 5 + col] ^ cardKeyA) >>> 0;
          zB = (zB ^ Z_CELL_B[ttCell * 5 + col] ^ cardKeyB) >>> 0;

          if (timedOut) return 0;
          bestVal = val;
          bestMv = ttBestMv;
          if (bestVal > alpha) alpha = bestVal;
          if (alpha >= beta) {
            recordKiller(ply, bestMv);
            recordCutoff(isP, bestMv, depthRem);
            storeTT(findTTSlot(hA, hB), hA, hB, bestVal, 2, bestMv, depthRem);
            return bestVal;
          }
        }
      }

      const anySpatial = hasAnySpatialRemaining(pMask, cMask);

      const cells = cellBufs[ply];
      let nCells = 0;
      if (!anySpatial) {
        for (let i = 0; i < C; i++) {
          if (!(i < 18 ? (occLo & (1 << i)) : (occHi & (1 << (i - 18))))) { cells[0] = i; nCells = 1; break; }
        }
      } else {
        nCells = getCanonicalEmptyCells(cells, pMask, cMask);
      }

      const mvCard = mvCardBufs[ply];
      const mvCell = mvCellBufs[ply];
      const mvPts = mvPtsBufs[ply];
      const mvOrd = mvOrdBufs[ply];
      const k1 = killers[ply * 2], k2 = killers[ply * 2 + 1];
      const histBase = (isP ? 0 : 1) * maxCards * C;
      let nMoves = 0;
      let seenGroups = 0;

      for (let ci = 0; ci < hand.length; ci++) {
        if (!(mask & (1 << ci))) continue;
        const card = hand[ci];
        if (seenGroups & card.groupBit) continue;
        seenGroups |= card.groupBit;

        const nextPMask = isP ? (pMask & ~(1 << ci)) : pMask;
        const nextCMask = isP ? cMask : (cMask & ~(1 << ci));
        const nextHasSpatial = ((nextPMask & pSpatialMask) | (nextCMask & cSpatialMask)) !== 0;

        if (!nextHasSpatial) {
          let bestCell = nCells ? cells[0] : -1;
          let bestPts = bestCell >= 0
            ? evalRule(card.rid, card.color, card.value, card.target, bestCell, cmLo, cmHi, occLo, occHi)
            : 0;
          if (bestCell >= 0 && IS_SPATIAL[card.rid]) {
            for (let k = 1; k < nCells; k++) {
              const cell = cells[k];
              const pts = evalRule(card.rid, card.color, card.value, card.target, cell, cmLo, cmHi, occLo, occHi);
              if (pts > bestPts) { bestPts = pts; bestCell = cell; }
            }
          }
          if (bestCell >= 0) {
            const mvCode = (ci << 6) | bestCell;
            if (triedTT && mvCode === ttBestMv) continue;
            mvCard[nMoves] = ci;
            mvCell[nMoves] = bestCell;
            mvPts[nMoves] = bestPts;
            mvOrd[nMoves] = bestPts * 16 + histOrder(histBase, ci, bestCell) +
              (mvCode === k1 ? 50000 : (mvCode === k2 ? 40000 : 0));
            nMoves++;
          }
          continue;
        }

        for (let k = 0; k < nCells; k++) {
          const cell = cells[k];
          const pts = evalRule(card.rid, card.color, card.value, card.target, cell, cmLo, cmHi, occLo, occHi);
          const mvCode = (ci << 6) | cell;
          if (triedTT && mvCode === ttBestMv) continue;
          mvCard[nMoves] = ci;
          mvCell[nMoves] = cell;
          mvPts[nMoves] = pts;
          // Move ordering: immediate points, history, killers, proximity to occupied tiles
          let ord = pts * 16 + histOrder(histBase, ci, cell);
          if (mvCode === k1) ord += 50000;
          else if (mvCode === k2) ord += 40000;
          else if ((occLo & ADJ8_LO[cell]) || (occHi & ADJ8_HI[cell])) ord += 4;
          mvOrd[nMoves] = ord;
          nMoves++;
        }
      }

      if (nMoves === 0) return bestVal === -INF ? 0 : bestVal;

      for (let m = 0; m < nMoves; m++) {
        let bestIdx = m, bestOrd = mvOrd[m];
        for (let j = m + 1; j < nMoves; j++) {
          if (mvOrd[j] > bestOrd) { bestOrd = mvOrd[j]; bestIdx = j; }
        }
        if (bestIdx !== m) {
          let tmp = mvCard[m]; mvCard[m] = mvCard[bestIdx]; mvCard[bestIdx] = tmp;
          tmp = mvCell[m]; mvCell[m] = mvCell[bestIdx]; mvCell[bestIdx] = tmp;
          tmp = mvPts[m]; mvPts[m] = mvPts[bestIdx]; mvPts[bestIdx] = tmp;
          tmp = mvOrd[m]; mvOrd[m] = mvOrd[bestIdx]; mvOrd[bestIdx] = tmp;
        }
        const ci = mvCard[m];
        const cell = mvCell[m];
        const pts = mvPts[m];
        const col = hand[ci].color;
        const bLo = BIT_LO[cell], bHi = BIT_HI[cell];

        // Make move
        cmLo[col] |= bLo; cmHi[col] |= bHi;
        occLo |= bLo; occHi |= bHi;
        if (activeColorCounts[col] === 0) activeUniqueCount++;
        activeColorCounts[col]++;
        const cardKeyA = isP ? Z_PCARD_A[ci] : Z_CCARD_A[ci];
        const cardKeyB = isP ? Z_PCARD_B[ci] : Z_CCARD_B[ci];
        zA = (zA ^ Z_CELL_A[cell * 5 + col] ^ cardKeyA) >>> 0;
        zB = (zB ^ Z_CELL_B[cell * 5 + col] ^ cardKeyB) >>> 0;

        const nextPMask = isP ? (pMask & ~(1 << ci)) : pMask;
        const nextCMask = isP ? cMask : (cMask & ~(1 << ci));

        let val;
        if (triedTT || m > 0) {
          if (sameNext) {
            val = pts + negamax(ply + 1, nextPMask, nextCMask, alpha - pts, alpha + 1 - pts, depthRem - 1);
            if (!timedOut && val > alpha && val < beta) {
              val = pts + negamax(ply + 1, nextPMask, nextCMask, alpha - pts, beta - pts, depthRem - 1);
            }
          } else {
            val = pts - negamax(ply + 1, nextPMask, nextCMask, -(alpha + 1 - pts), -(alpha - pts), depthRem - 1);
            if (!timedOut && val > alpha && val < beta) {
              val = pts - negamax(ply + 1, nextPMask, nextCMask, -(beta - pts), -(alpha - pts), depthRem - 1);
            }
          }
        } else if (sameNext) {
          val = pts + negamax(ply + 1, nextPMask, nextCMask, alpha - pts, beta - pts, depthRem - 1);
        } else {
          val = pts - negamax(ply + 1, nextPMask, nextCMask, -(beta - pts), -(alpha - pts), depthRem - 1);
        }

        // Unmake move
        cmLo[col] &= ~bLo; cmHi[col] &= ~bHi;
        occLo &= ~bLo; occHi &= ~bHi;
        activeColorCounts[col]--;
        if (activeColorCounts[col] === 0) activeUniqueCount--;
        zA = (zA ^ Z_CELL_A[cell * 5 + col] ^ cardKeyA) >>> 0;
        zB = (zB ^ Z_CELL_B[cell * 5 + col] ^ cardKeyB) >>> 0;

        if (timedOut) return 0;

        if (val > bestVal) {
          bestVal = val;
          bestMv = (ci << 6) | cell;
        }
        if (bestVal > alpha) alpha = bestVal;
        if (alpha >= beta) {
          recordKiller(ply, bestMv);
          recordCutoff(isP, bestMv, depthRem);
          break;
        }
      }

      // Store in TT
      let flag = 1;
      if (bestVal <= origAlpha) flag = 3;
      else if (bestVal >= beta) flag = 2;
      storeTT(findTTSlot(hA, hB), hA, hB, bestVal, flag, bestMv, depthRem);

      return bestVal;
    }

    // Root search with Iterative Deepening up to full exact depth
    const maxRemDepth = totalPlies - startPly;
    const isRootP = turnSeq[startPly] === 'P';
    const rootHand = isRootP ? pHand : cHand;
    const rootMask = isRootP ? startPMask : startCMask;
    const rootSameNext = (startPly + 1 < totalPlies) && (turnSeq[startPly + 1] === turnSeq[startPly]);
    const rootAnySpatial = hasAnySpatialRemaining(startPMask, startCMask);

    const rootCells = new Uint8Array(C);
    let nRootCells = 0;
    if (!rootAnySpatial) {
      for (let i = 0; i < C; i++) {
        if (!(i < 18 ? (occLo & (1 << i)) : (occHi & (1 << (i - 18))))) { rootCells[0] = i; nRootCells = 1; break; }
      }
    } else {
      nRootCells = getCanonicalEmptyCells(rootCells, startPMask, startCMask);
    }

    const rootMoves = [];
    let seenRootGroups = 0;
    for (let ci = 0; ci < rootHand.length; ci++) {
      if (!(rootMask & (1 << ci))) continue;
      const card = rootHand[ci];
      if (seenRootGroups & card.groupBit) continue;
      seenRootGroups |= card.groupBit;

      const nextPMask = isRootP ? (startPMask & ~(1 << ci)) : startPMask;
      const nextCMask = isRootP ? startCMask : (startCMask & ~(1 << ci));
      const nextHasSpatial = ((nextPMask & pSpatialMask) | (nextCMask & cSpatialMask)) !== 0;
      if (!nextHasSpatial && !req.wantCandidates) {
        let bestCell = nRootCells ? rootCells[0] : -1;
        let bestPts = bestCell >= 0
          ? evalRule(card.rid, card.color, card.value, card.target, bestCell, cmLo, cmHi, occLo, occHi)
          : 0;
        if (bestCell >= 0 && IS_SPATIAL[card.rid]) {
          for (let k = 1; k < nRootCells; k++) {
            const cell = rootCells[k];
            const pts = evalRule(card.rid, card.color, card.value, card.target, cell, cmLo, cmHi, occLo, occHi);
            if (pts > bestPts) { bestPts = pts; bestCell = cell; }
          }
        }
        if (bestCell >= 0) {
          rootMoves.push({ cardIdx: ci, cell: bestCell, pts: bestPts, val: -INF, ord: bestPts * 16 });
        }
        continue;
      }

      for (let k = 0; k < nRootCells; k++) {
        const cell = rootCells[k];
        const pts = evalRule(card.rid, card.color, card.value, card.target, cell, cmLo, cmHi, occLo, occHi);
        rootMoves.push({ cardIdx: ci, cell, pts, val: -INF, ord: pts * 16 + (((occLo & ADJ8_LO[cell]) || (occHi & ADJ8_HI[cell])) ? 4 : 0) });
      }
    }
    rootMoves.sort((a, b) => b.ord - a.ord);

    let completedDepth = 0;
    let bestRootVal = -INF;
    let bestRootMove = rootMoves[0] || null;
    let lastCandidates = [];
    const depthStats = [];
    const curDiffP = (req.pScore | 0) - (req.cScore | 0);

    // Start iterative deepening at min(2, maxRemDepth) up to maxRemDepth
    const startDepth = maxRemDepth <= 2 ? maxRemDepth : 2;
    function searchRootPass(d, initAlpha, initBeta, wantAllCands) {
      let alpha = initAlpha, dBestVal = -INF, dBestMove = null;
      const iterResults = [];
      for (let m = 0; m < rootMoves.length; m++) {
        const rm = rootMoves[m];
        const ci = rm.cardIdx, cell = rm.cell, pts = rm.pts;
        const col = rootHand[ci].color;
        const bLo = BIT_LO[cell], bHi = BIT_HI[cell];
        cmLo[col] |= bLo; cmHi[col] |= bHi;
        occLo |= bLo; occHi |= bHi;
        if (activeColorCounts[col] === 0) activeUniqueCount++;
        activeColorCounts[col]++;
        const cardKeyA = isRootP ? Z_PCARD_A[ci] : Z_CCARD_A[ci];
        const cardKeyB = isRootP ? Z_PCARD_B[ci] : Z_CCARD_B[ci];
        zA = (zA ^ Z_CELL_A[cell * 5 + col] ^ cardKeyA) >>> 0;
        zB = (zB ^ Z_CELL_B[cell * 5 + col] ^ cardKeyB) >>> 0;

        const nextPMask = isRootP ? (startPMask & ~(1 << ci)) : startPMask;
        const nextCMask = isRootP ? startCMask : (startCMask & ~(1 << ci));
        let val = pts;
        if (startPly + 1 < totalPlies && d > 1) {
          if (wantAllCands && m < 12) {
            val = rootSameNext
              ? pts + negamax(startPly + 1, nextPMask, nextCMask, -INF - pts, INF - pts, d - 1)
              : pts - negamax(startPly + 1, nextPMask, nextCMask, -(INF - pts), -(-INF - pts), d - 1);
          } else if (m > 0) {
            if (rootSameNext) {
              val = pts + negamax(startPly + 1, nextPMask, nextCMask, alpha - pts, alpha + 1 - pts, d - 1);
              if (!timedOut && val > alpha && val < initBeta) {
                val = pts + negamax(startPly + 1, nextPMask, nextCMask, alpha - pts, initBeta - pts, d - 1);
              }
            } else {
              val = pts - negamax(startPly + 1, nextPMask, nextCMask, -(alpha + 1 - pts), -(alpha - pts), d - 1);
              if (!timedOut && val > alpha && val < initBeta) {
                val = pts - negamax(startPly + 1, nextPMask, nextCMask, -(initBeta - pts), -(alpha - pts), d - 1);
              }
            }
          } else if (rootSameNext) {
            val = pts + negamax(startPly + 1, nextPMask, nextCMask, alpha - pts, initBeta - pts, d - 1);
          } else {
            val = pts - negamax(startPly + 1, nextPMask, nextCMask, -(initBeta - pts), -(alpha - pts), d - 1);
          }
        }

        cmLo[col] &= ~bLo; cmHi[col] &= ~bHi;
        occLo &= ~bLo; occHi &= ~bHi;
        activeColorCounts[col]--;
        if (activeColorCounts[col] === 0) activeUniqueCount--;
        zA = (zA ^ Z_CELL_A[cell * 5 + col] ^ cardKeyA) >>> 0;
        zB = (zB ^ Z_CELL_B[cell * 5 + col] ^ cardKeyB) >>> 0;
        if (timedOut) return null;

        iterResults.push({ cardIdx: ci, cell, pts, val });
        if (val > dBestVal) {
          dBestVal = val;
          dBestMove = { cardIdx: ci, cell, pts, val };
        }
        if (val > alpha) alpha = val;
        if (req.wantCandidates && typeof onProgress === 'function') {
          const candidates = iterResults
            .slice()
            .sort((a, b) => b.val - a.val || b.pts - a.pts)
            .slice(0, 12)
            .map(candidate => ({
              cardIdx: candidate.cardIdx,
              cell: candidate.cell,
              pts: candidate.pts,
              finalDiffP: curDiffP + (isRootP ? candidate.val : -candidate.val)
            }));
          onProgress({
            depth: d,
            maxDepth: maxRemDepth,
            searchedMoves: m + 1,
            totalMoves: rootMoves.length,
            candidates
          });
        }
        if (!wantAllCands && alpha >= initBeta) break;
      }
      return { dBestVal, dBestMove, iterResults };
    }

    for (let d = startDepth; d <= maxRemDepth; d++) {
      timedOut = false;
      const nodesBeforeDepth = nodes;
      const wantAllCands = !!req.wantCandidates && d === maxRemDepth;
      const useAspiration = !wantAllCands && d > startDepth && maxRemDepth > 3;
      let pass;
      if (useAspiration) {
        for (const delta of [4, 12, 32]) {
          const alpha = bestRootVal - delta;
          const beta = bestRootVal + delta;
          pass = searchRootPass(d, alpha, beta, false);
          if (!pass || (pass.dBestVal > alpha && pass.dBestVal < beta)) break;
        }
        if (pass && (pass.dBestVal <= bestRootVal - 32 || pass.dBestVal >= bestRootVal + 32)) {
          timedOut = false;
          pass = searchRootPass(d, -INF, INF, false);
        }
      } else {
        pass = searchRootPass(d, -INF, INF, wantAllCands);
      }
      depthStats.push({ depth: d, nodes: nodes - nodesBeforeDepth, completed: !!pass });
      if (!pass) break;

      completedDepth = d;
      bestRootVal = pass.dBestVal;
      bestRootMove = pass.dBestMove;
      pass.iterResults.sort((a, b) => b.val - a.val || b.pts - a.pts);
      lastCandidates = pass.iterResults;
      for (let i = 0; i < pass.iterResults.length; i++) {
        rootMoves[i] = { ...pass.iterResults[i], ord: pass.iterResults[i].val };
      }
    }

    // PVS null-window probes leave fail-low root moves with bounded val, so
    // re-search every reported candidate with a full window to make the
    // inspector's finalDiffP exact (and confirm the best move).
    if (req.wantCandidates && completedDepth === maxRemDepth && lastCandidates.length) {
      timedOut = false;
      const exactCandidates = [];
      const nExact = Math.min(12, lastCandidates.length);
      for (let k = 0; k < nExact; k++) {
        const cand = lastCandidates[k];
        const ci = cand.cardIdx, cell = cand.cell, pts = cand.pts;
        const col = rootHand[ci].color;
        const bLo = BIT_LO[cell], bHi = BIT_HI[cell];
        cmLo[col] |= bLo; cmHi[col] |= bHi;
        occLo |= bLo; occHi |= bHi;
        if (activeColorCounts[col] === 0) activeUniqueCount++;
        activeColorCounts[col]++;
        const cardKeyA = isRootP ? Z_PCARD_A[ci] : Z_CCARD_A[ci];
        const cardKeyB = isRootP ? Z_PCARD_B[ci] : Z_CCARD_B[ci];
        zA = (zA ^ Z_CELL_A[cell * 5 + col] ^ cardKeyA) >>> 0;
        zB = (zB ^ Z_CELL_B[cell * 5 + col] ^ cardKeyB) >>> 0;

        const nextPMask = isRootP ? (startPMask & ~(1 << ci)) : startPMask;
        const nextCMask = isRootP ? startCMask : (startCMask & ~(1 << ci));
        let val = pts;
        if (startPly + 1 < totalPlies && maxRemDepth > 1) {
          val = rootSameNext
            ? pts + negamax(startPly + 1, nextPMask, nextCMask, -INF - pts, INF - pts, maxRemDepth - 1)
            : pts - negamax(startPly + 1, nextPMask, nextCMask, -(INF - pts), -(-INF - pts), maxRemDepth - 1);
        }

        cmLo[col] &= ~bLo; cmHi[col] &= ~bHi;
        occLo &= ~bLo; occHi &= ~bHi;
        activeColorCounts[col]--;
        if (activeColorCounts[col] === 0) activeUniqueCount--;
        zA = (zA ^ Z_CELL_A[cell * 5 + col] ^ cardKeyA) >>> 0;
        zB = (zB ^ Z_CELL_B[cell * 5 + col] ^ cardKeyB) >>> 0;
        if (timedOut) break;
        exactCandidates.push({ ...cand, val });
      }
      if (exactCandidates.length === nExact) {
        exactCandidates.sort((a, b) => b.val - a.val || b.pts - a.pts);
        lastCandidates = exactCandidates;
        for (let i = 0; i < exactCandidates.length; i++) {
          for (let j = 0; j < rootMoves.length; j++) {
            if (rootMoves[j].cardIdx === exactCandidates[i].cardIdx && rootMoves[j].cell === exactCandidates[i].cell) {
              rootMoves[j] = { ...exactCandidates[i], ord: exactCandidates[i].val };
              break;
            }
          }
        }
        if (exactCandidates[0].val > bestRootVal) {
          bestRootVal = exactCandidates[0].val;
          bestRootMove = exactCandidates[0];
        }
        if (typeof onProgress === 'function') {
          onProgress({
            depth: maxRemDepth,
            maxDepth: maxRemDepth,
            searchedMoves: rootMoves.length,
            totalMoves: rootMoves.length,
            candidates: exactCandidates.map(candidate => ({
              cardIdx: candidate.cardIdx,
              cell: candidate.cell,
              pts: candidate.pts,
              finalDiffP: curDiffP + (isRootP ? candidate.val : -candidate.val)
            }))
          });
        }
      }
    }

    // Recover the best move at a PV node. A TT hit is used when exact and legal;
    // otherwise search directly so bound flags, stale slots, or early bound
    // cutoffs (which store no TT entry) cannot silently truncate the PV.
    function recoverPVMove(ply, pMask, cMask, depthRem) {
      const isP = turnSeq[ply] === 'P';
      const hand = isP ? pHand : cHand;
      const mask = isP ? pMask : cMask;
      const sameNext = (ply + 1 < totalPlies) && (turnSeq[ply + 1] === turnSeq[ply]);

      const hA = (zA ^ Z_PLY_A[ply]) >>> 0;
      const hB = (zB ^ Z_PLY_B[ply]) >>> 0;
      const validTTMove = () => {
        const slot = findTTSlot(hA, hB);
        if (ttGen[slot] !== curGen || ttFlag[slot] !== 1 || ttKeyA[slot] !== hA || ttKeyB[slot] !== hB || ttMove[slot] < 0) {
          return null;
        }
        const tci = ttMove[slot] >> 6, tcell = ttMove[slot] & 63;
        if (tci < hand.length && (mask & (1 << tci)) && tcell < C
          && !(tcell < 18 ? (occLo & BIT_LO[tcell]) : (occHi & BIT_HI[tcell]))) {
          return { cardIdx: tci, cell: tcell };
        }
        return null;
      };
      let fromTT = validTTMove();
      if (fromTT) return fromTT;

      // Warm the TT with a full-window search; it usually supplies this node's
      // exact best move without enumerating moves again.
      negamax(ply, pMask, cMask, -INF, INF, depthRem);
      fromTT = validTTMove();
      if (fromTT) return fromTT;
      if (timedOut) return null;

      // Fallback for nodes that store no TT entry (e.g. exact bound cutoffs).
      function scoreChild(ci, cell, pts) {
        const col = hand[ci].color;
        const bLo = BIT_LO[cell], bHi = BIT_HI[cell];
        cmLo[col] |= bLo; cmHi[col] |= bHi;
        occLo |= bLo; occHi |= bHi;
        if (activeColorCounts[col] === 0) activeUniqueCount++;
        activeColorCounts[col]++;
        const cardKeyA = isP ? Z_PCARD_A[ci] : Z_CCARD_A[ci];
        const cardKeyB = isP ? Z_PCARD_B[ci] : Z_CCARD_B[ci];
        zA = (zA ^ Z_CELL_A[cell * 5 + col] ^ cardKeyA) >>> 0;
        zB = (zB ^ Z_CELL_B[cell * 5 + col] ^ cardKeyB) >>> 0;

        const nextPMask = isP ? (pMask & ~(1 << ci)) : pMask;
        const nextCMask = isP ? cMask : (cMask & ~(1 << ci));
        let val;
        if (ply + 1 === totalPlies - 1) {
          const leaf = evalLeaf(ply + 1, nextPMask, nextCMask, null);
          val = sameNext ? pts + leaf : pts - leaf;
        } else {
          val = sameNext
            ? pts + negamax(ply + 1, nextPMask, nextCMask, -INF - pts, INF - pts, depthRem - 1)
            : pts - negamax(ply + 1, nextPMask, nextCMask, -(INF - pts), INF + pts, depthRem - 1);
        }

        cmLo[col] &= ~bLo; cmHi[col] &= ~bHi;
        occLo &= ~bLo; occHi &= ~bHi;
        activeColorCounts[col]--;
        if (activeColorCounts[col] === 0) activeUniqueCount--;
        zA = (zA ^ Z_CELL_A[cell * 5 + col] ^ cardKeyA) >>> 0;
        zB = (zB ^ Z_CELL_B[cell * 5 + col] ^ cardKeyB) >>> 0;
        return timedOut ? null : val;
      }

      let bestVal = -INF, bestMv = null, seenGroups = 0;
      for (let ci = 0; ci < hand.length; ci++) {
        if (!(mask & (1 << ci))) continue;
        const card = hand[ci];
        if (seenGroups & card.groupBit) continue;
        seenGroups |= card.groupBit;
        let eLo = (~occLo) & M18;
        while (eLo) {
          const lsb = eLo & -eLo;
          const cell = 31 - Math.clz32(lsb);
          eLo ^= lsb;
          const pts = evalRule(card.rid, card.color, card.value, card.target, cell, cmLo, cmHi, occLo, occHi);
          const val = scoreChild(ci, cell, pts);
          if (val === null) return bestMv;
          if (!bestMv || val > bestVal) { bestVal = val; bestMv = { cardIdx: ci, cell }; }
        }
        let eHi = (~occHi) & M18;
        while (eHi) {
          const lsb = eHi & -eHi;
          const cell = 18 + (31 - Math.clz32(lsb));
          eHi ^= lsb;
          const pts = evalRule(card.rid, card.color, card.value, card.target, cell, cmLo, cmHi, occLo, occHi);
          const val = scoreChild(ci, cell, pts);
          if (val === null) return bestMv;
          if (!bestMv || val > bestVal) { bestVal = val; bestMv = { cardIdx: ci, cell }; }
        }
      }
      return bestMv;
    }

    // Extract complete Principal Variation
    const pv = [];
    if (bestRootMove && (req.wantPV !== false)) {
      const savedTimedOut = timedOut;
      timedOut = false;
      let curPly = startPly;
      let curPMask = startPMask;
      let curCMask = startCMask;
      const applied = [];

      while (curPly < totalPlies) {
        const isP = turnSeq[curPly] === 'P';
        const hand = isP ? pHand : cHand;
        const mask = isP ? curPMask : curCMask;
        let chosen = null;

        if (curPly === startPly) {
          chosen = { cardIdx: bestRootMove.cardIdx, cell: bestRootMove.cell };
        } else if (curPly === totalPlies - 1) {
          const out = { mv: -1 };
          evalLeaf(curPly, curPMask, curCMask, out);
          if (out.mv >= 0) chosen = { cardIdx: out.mv >> 6, cell: out.mv & 63 };
        } else {
          const rem = Math.min(totalPlies - curPly, Math.max(1, completedDepth - (curPly - startPly)));
          chosen = recoverPVMove(curPly, curPMask, curCMask, rem);
        }

        if (!chosen) break;

        const card = hand[chosen.cardIdx];
        const pts = evalRule(card.rid, card.color, card.value, card.target, chosen.cell, cmLo, cmHi, occLo, occHi);
        pv.push({
          ply: curPly,
          who: turnSeq[curPly],
          cardIdx: chosen.cardIdx,
          cell: chosen.cell,
          pts
        });

        const col = card.color;
        const bLo = BIT_LO[chosen.cell], bHi = BIT_HI[chosen.cell];
        cmLo[col] |= bLo; cmHi[col] |= bHi;
        occLo |= bLo; occHi |= bHi;
        if (activeColorCounts[col] === 0) activeUniqueCount++;
        activeColorCounts[col]++;
        const cardKeyA = isP ? Z_PCARD_A[chosen.cardIdx] : Z_CCARD_A[chosen.cardIdx];
        const cardKeyB = isP ? Z_PCARD_B[chosen.cardIdx] : Z_CCARD_B[chosen.cardIdx];
        zA = (zA ^ Z_CELL_A[chosen.cell * 5 + col] ^ cardKeyA) >>> 0;
        zB = (zB ^ Z_CELL_B[chosen.cell * 5 + col] ^ cardKeyB) >>> 0;
        applied.push({ cell: chosen.cell, col, cardKeyA, cardKeyB });

        if (isP) curPMask &= ~(1 << chosen.cardIdx);
        else curCMask &= ~(1 << chosen.cardIdx);
        curPly++;
      }

      // Unapply PV moves cleanly
      for (let i = applied.length - 1; i >= 0; i--) {
        const { cell, col, cardKeyA, cardKeyB } = applied[i];
        cmLo[col] &= ~BIT_LO[cell]; cmHi[col] &= ~BIT_HI[cell];
        occLo &= ~BIT_LO[cell]; occHi &= ~BIT_HI[cell];
        activeColorCounts[col]--;
        if (activeColorCounts[col] === 0) activeUniqueCount--;
        zA = (zA ^ Z_CELL_A[cell * 5 + col] ^ cardKeyA) >>> 0;
        zB = (zB ^ Z_CELL_B[cell * 5 + col] ^ cardKeyB) >>> 0;
      }
      timedOut = savedTimedOut;
    }

    const valueForP = curDiffP + (isRootP ? bestRootVal : -bestRootVal);
    const status = completedDepth >= maxRemDepth ? 'EXACT' : `DEPTH ${completedDepth}/${maxRemDepth}`;

    return {
      valueForP,
      remainingForMover: bestRootVal,
      bestMove: bestRootMove,
      pv,
      candidates: lastCandidates.slice(0, 12).map(c => ({
        cardIdx: c.cardIdx,
        cell: c.cell,
        pts: c.pts,
        finalDiffP: curDiffP + (isRootP ? c.val : -c.val)
      })),
      nodes,
      ttHits,
      depthStats,
      elapsedMs: Math.round(performance.now() - t0),
      status
    };
  }

  return { solve };
}

export default createSolverCore;
