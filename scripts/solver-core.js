'use strict';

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
  const Z_PMASK_A = new Uint32Array(256), Z_PMASK_B = new Uint32Array(256);
  const Z_CMASK_A = new Uint32Array(256), Z_CMASK_B = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    Z_PMASK_A[i] = rng32(); Z_PMASK_B[i] = rng32();
    Z_CMASK_A[i] = rng32(); Z_CMASK_B[i] = rng32();
  }
  const Z_PLY_A = new Uint32Array(40), Z_PLY_B = new Uint32Array(40);
  for (let i = 0; i < 40; i++) { Z_PLY_A[i] = rng32(); Z_PLY_B[i] = rng32(); }

  // Persistent transposition table: reused between solves, cleared per solve.
  const TT_BITS = 20, TT_SIZE = 1 << TT_BITS, TT_MASK = TT_SIZE - 1;
  const ttKeyA = new Uint32Array(TT_SIZE);
  const ttKeyB = new Uint32Array(TT_SIZE);
  const ttVal = new Int16Array(TT_SIZE);
  const ttFlag = new Uint8Array(TT_SIZE); // 0 empty, 1 exact, 2 lower, 3 upper
  const ttMove = new Int16Array(TT_SIZE);
  const ttDepth = new Uint8Array(TT_SIZE);

  const RULE_ID = {
    blank: 0, flat: 1, board_color: 2, adj8_color: 3, adj4_color: 4,
    row_col_color: 5, board_unique_colors: 6, adj8_empty: 7, pair_bonus: 8, board_anti_color: 9,
    row_color: 10, column_color: 11
  };
  const IS_SPATIAL = [0, 0, 0, 1, 1, 1, 0, 1, 1, 0, 1, 1];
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
    if (!req.reuseTT) {
      ttFlag.fill(0);
      ttDepth.fill(0);
      ttMove.fill(-1);
    }

    let nodes = 0;
    let ttHits = 0;
    let timedOut = false;
    const killers = new Int32Array(76);
    killers.fill(-1);

    // Helper: compute canonical empty cells under D4 symmetries preserving current board colors
    const symBuf = new Int32Array(8);
    const seenCell = new Uint8Array(C);

    function getActiveSyms(pMask, cMask) {
      let count = 0;
      symBuf[count++] = 0;
      const hasAxisSpecificRule = pHand.some((card, i) => (pMask & (1 << i)) && (card.rid === 10 || card.rid === 11))
        || cHand.some((card, i) => (cMask & (1 << i)) && (card.rid === 10 || card.rid === 11));
      // Row/column rules depend on absolute coordinates, so D4 symmetry is unsafe for them.
      if (hasAxisSpecificRule) return count;
      for (let s = 1; s < 8; s++) {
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

      let maxUnique = activeUniqueCount;
      for (let k = 0; k < 5; k++) {
        if (!activeColorCounts[k] && remColor[k] > 0) maxUnique++;
      }

      let pMin = 0, pMax = 0, cMin = 0, cMax = 0;
      for (let side = 0; side < 2; side++) {
        const hand = side === 0 ? pHand : cHand;
        const mask = side === 0 ? pMask : cMask;
        let sideMin = 0, sideMax = 0;

        for (let i = 0; i < hand.length; i++) {
          if (!(mask & (1 << i))) continue;
          const card = hand[i];
          let lo = 0, hi = 0;

          switch (card.rid) {
            case 0: break;
            case 1: lo = hi = card.value; break;
            case 2:
              lo = card.value * (activeColorCounts[card.target] + (card.color === card.target ? 1 : 0));
              hi = card.value * (activeColorCounts[card.target] + remColor[card.target]);
              break;
            case 3:
              hi = card.value * Math.min(8, activeColorCounts[card.target] + remColor[card.target]);
              break;
            case 4:
              hi = card.value * Math.min(4, activeColorCounts[card.target] + remColor[card.target]);
              break;
            case 5:
              lo = card.value * (card.color === card.target ? 1 : 0);
              hi = card.value * Math.min(11, activeColorCounts[card.target] + remColor[card.target]);
              break;
            case 6: {
              lo = card.value * (activeUniqueCount + (activeColorCounts[card.color] ? 0 : 1));
              hi = card.value * maxUnique;
              break;
            }
            case 7: hi = card.value * 8; break;
            case 8:
              hi = (activeColorCounts[card.target] + remColor[card.target] - (card.color === card.target ? 1 : 0)) > 0
                ? card.value : 0;
              break;
            case 9:
              lo = -card.value * (activeColorCounts[card.target] + remColor[card.target]);
              hi = -card.value * (activeColorCounts[card.target] + (card.color === card.target ? 1 : 0));
              break;
            case 10:
            case 11:
              lo = card.value * (card.color === card.target ? 1 : 0);
              hi = card.value * Math.min(6, activeColorCounts[card.target] + remColor[card.target]);
              break;
          }

          if (lo > hi) { const tmp = lo; lo = hi; hi = tmp; }
          sideMin += lo;
          sideMax += hi;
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

    function hashState(ply, pMask, cMask) {
      const a = (zA ^ Z_PLY_A[ply] ^ Z_PMASK_A[pMask & 255] ^ Z_CMASK_A[cMask & 255]) >>> 0;
      const b = (zB ^ Z_PLY_B[ply] ^ Z_PMASK_B[pMask & 255] ^ Z_CMASK_B[cMask & 255]) >>> 0;
      return [a, b];
    }

    // Pre-allocated per-ply move buffers (max 36*8 = 288 moves per ply)
    const MAX_PLY = 38;
    const cellBufs = Array.from({ length: MAX_PLY }, () => new Uint8Array(C));
    const mvCardBufs = Array.from({ length: MAX_PLY }, () => new Uint8Array(288));
    const mvCellBufs = Array.from({ length: MAX_PLY }, () => new Uint8Array(288));
    const mvPtsBufs = Array.from({ length: MAX_PLY }, () => new Int16Array(288));
    const mvOrdBufs = Array.from({ length: MAX_PLY }, () => new Int32Array(288));
    const frontierScratch = Array.from({ length: MAX_PLY }, () => ({
      cards: new Array(16),
      sides: new Uint8Array(16),
      values: new Int32Array(16),
      best: new Int32Array(16),
      second: new Int32Array(16),
      bestCell: new Int8Array(16),
      claims: new Uint8Array(C),
      colorCounts: new Uint8Array(5),
      turnCounts: new Uint8Array(2),
      turnSums: new Uint8Array(2),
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
      const { colorCounts, turnCounts, turnSums, timingRisk } = scratch;
      colorCounts.fill(0);
      turnCounts.fill(0);
      turnSums.fill(0);
      timingRisk.fill(0);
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

      let firstEmpty = -1;
      for (let cell = 0; cell < C; cell++) {
        if (!(cell < 18 ? (occLo & (1 << cell)) : (occHi & (1 << (cell - 18))))) {
          firstEmpty = cell;
          break;
        }
      }

      for (let futurePly = ply; futurePly < totalPlies; futurePly++) {
        const side = turnSeq[futurePly] === 'P' ? 0 : 1;
        turnCounts[side]++;
        turnSums[side] += futurePly - ply;
      }
      for (let side = 0; side < 2; side++) {
        if (!turnCounts[side] || !turnCounts[1 - side]) continue;
        const averagePosition = turnSums[side] / turnCounts[side];
        let opponentBefore = 0, opponentTotal = 0;
        for (let futurePly = ply; futurePly < totalPlies; futurePly++) {
          if (turnSeq[futurePly] === (side === 0 ? 'C' : 'P')) {
            opponentTotal++;
            if (futurePly - ply < averagePosition) opponentBefore++;
          }
        }
        timingRisk[side] = 0.2 * opponentBefore / opponentTotal;
      }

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
        for (let cell = 0; cell < C; cell++) {
          if (cell < 18 ? (occLo & (1 << cell)) : (occHi & (1 << (cell - 18)))) continue;
          const score = evalRule(card.rid, card.color, card.value, card.target, cell, cmLo, cmHi, occLo, occHi);
          if (score > best) {
            second = best;
            best = score;
            bestCell = cell;
          } else if (score > second) {
            second = score;
          }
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

    function storeTT(slot, hA, hB, value, flag, move, depthRem) {
      if (ttFlag[slot] !== 0 && depthRem < ttDepth[slot]) return;
      ttKeyA[slot] = hA;
      ttKeyB[slot] = hB;
      ttVal[slot] = value;
      ttFlag[slot] = flag;
      ttMove[slot] = move;
      ttDepth[slot] = depthRem;
    }

    function negamax(ply, pMask, cMask, alpha, beta, depthRem) {
      nodes++;
      if ((nodes & 4095) === 0 && performance.now() - t0 > timeLimit) {
        timedOut = true;
        return 0;
      }
      if (ply >= totalPlies) return 0;

      // Fast exact leaf
      if (ply === totalPlies - 1) {
        return evalLeaf(ply, pMask, cMask, null);
      }

      // Exact admissible bounds at full remaining depth. These bounds are deliberately
      // conservative; shallow/heuristic searches never invoke this cutoff.
      if (depthRem >= totalPlies - ply) {
        remainingExactBounds(ply, pMask, cMask);
        const boundLo = boundsScratch.lo, boundHi = boundsScratch.hi;
        if (boundHi <= alpha) return boundHi;
        if (boundLo >= beta) return boundLo;
      }

      const origAlpha = alpha;
      const hA = (zA ^ Z_PLY_A[ply] ^ Z_PMASK_A[pMask & 255] ^ Z_CMASK_A[cMask & 255]) >>> 0;
      const hB = (zB ^ Z_PLY_B[ply] ^ Z_PMASK_B[pMask & 255] ^ Z_CMASK_B[cMask & 255]) >>> 0;
      const slot = (hA ^ hB) & TT_MASK;
      let ttBestMv = -1;

      if (ttFlag[slot] !== 0 && ttKeyA[slot] === hA && ttKeyB[slot] === hB && ttDepth[slot] >= depthRem) {
        ttHits++;
        const fl = ttFlag[slot];
        const tv = ttVal[slot];
        ttBestMv = ttMove[slot];
        if (fl === 1) return tv;
        if (fl === 2) { if (tv > alpha) alpha = tv; }
        else if (fl === 3) { if (tv < beta) beta = tv; }
        if (alpha >= beta) return tv;
      } else if (ttFlag[slot] !== 0 && ttKeyA[slot] === hA && ttKeyB[slot] === hB) {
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
          zA = (zA ^ Z_CELL_A[ttCell * 5 + col]) >>> 0;
          zB = (zB ^ Z_CELL_B[ttCell * 5 + col]) >>> 0;

          const nextPMask = isP ? (pMask & ~(1 << ttCi)) : pMask;
          const nextCMask = isP ? cMask : (cMask & ~(1 << ttCi));
          const val = sameNext
            ? pts + negamax(ply + 1, nextPMask, nextCMask, alpha - pts, beta - pts, depthRem - 1)
            : pts - negamax(ply + 1, nextPMask, nextCMask, -(beta - pts), -(alpha - pts), depthRem - 1);

          cmLo[col] &= ~bLo; cmHi[col] &= ~bHi;
          occLo &= ~bLo; occHi &= ~bHi;
          activeColorCounts[col]--;
          if (activeColorCounts[col] === 0) activeUniqueCount--;
          zA = (zA ^ Z_CELL_A[ttCell * 5 + col]) >>> 0;
          zB = (zB ^ Z_CELL_B[ttCell * 5 + col]) >>> 0;

          if (timedOut) return 0;
          bestVal = val;
          bestMv = ttBestMv;
          if (bestVal > alpha) alpha = bestVal;
          if (alpha >= beta) {
            const k1 = ply * 2, k2 = k1 + 1;
            if (killers[k1] !== bestMv) {
              killers[k2] = killers[k1];
              killers[k1] = bestMv;
            }
            storeTT(slot, hA, hB, bestVal, 2, bestMv, depthRem);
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
            const k1 = killers[ply * 2], k2 = killers[ply * 2 + 1];
            mvOrd[nMoves] = bestPts * 16 +
              (mvCode === ttBestMv ? 100000 : (mvCode === k1 ? 50000 : (mvCode === k2 ? 40000 : 0)));
            nMoves++;
          }
          continue;
        }

        for (let k = 0; k < nCells; k++) {
          const cell = cells[k];
          const pts = evalRule(card.rid, card.color, card.value, card.target, cell, cmLo, cmHi, occLo, occHi);
          const mvCode = (ci << 6) | cell;
          if (triedTT && mvCode === ttBestMv) continue;
          const k1 = killers[ply * 2], k2 = killers[ply * 2 + 1];
          mvCard[nMoves] = ci;
          mvCell[nMoves] = cell;
          mvPts[nMoves] = pts;
          // Move ordering: TT best move first, then immediate points + proximity to occupied tiles
          let ord = pts * 16;
          if (mvCode === ttBestMv) ord += 100000;
          else if (mvCode === k1) ord += 50000;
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
        zA = (zA ^ Z_CELL_A[cell * 5 + col]) >>> 0;
        zB = (zB ^ Z_CELL_B[cell * 5 + col]) >>> 0;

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
        zA = (zA ^ Z_CELL_A[cell * 5 + col]) >>> 0;
        zB = (zB ^ Z_CELL_B[cell * 5 + col]) >>> 0;

        if (timedOut) return 0;

        if (val > bestVal) {
          bestVal = val;
          bestMv = (ci << 6) | cell;
        }
        if (bestVal > alpha) alpha = bestVal;
        if (alpha >= beta) {
          const k1 = ply * 2, k2 = ply * 2 + 1;
          if (killers[k1] !== bestMv) {
            killers[k2] = killers[k1];
            killers[k1] = bestMv;
          }
          break;
        }
      }

      // Store in TT
      let flag = 1;
      if (bestVal <= origAlpha) flag = 3;
      else if (bestVal >= beta) flag = 2;
      storeTT(slot, hA, hB, bestVal, flag, bestMv, depthRem);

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
        zA = (zA ^ Z_CELL_A[cell * 5 + col]) >>> 0;
        zB = (zB ^ Z_CELL_B[cell * 5 + col]) >>> 0;

        const nextPMask = isRootP ? (startPMask & ~(1 << ci)) : startPMask;
        const nextCMask = isRootP ? startCMask : (startCMask & ~(1 << ci));
        let val = pts;
        if (startPly + 1 < totalPlies && d > 1) {
          if (wantAllCands && m < 10) {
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
        zA = (zA ^ Z_CELL_A[cell * 5 + col]) >>> 0;
        zB = (zB ^ Z_CELL_B[cell * 5 + col]) >>> 0;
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
      let alpha = useAspiration ? bestRootVal - 4 : -INF;
      let beta = useAspiration ? bestRootVal + 4 : INF;
      let pass = searchRootPass(d, alpha, beta, wantAllCands);
      if (pass && useAspiration && (pass.dBestVal <= alpha || pass.dBestVal >= beta)) {
        alpha = -INF;
        beta = INF;
        pass = searchRootPass(d, alpha, beta, wantAllCands);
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

    // Extract complete Principal Variation (with warm-TT fallback search if any node missed TT)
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
          const hA = (zA ^ Z_PLY_A[curPly] ^ Z_PMASK_A[curPMask & 255] ^ Z_CMASK_A[curCMask & 255]) >>> 0;
          const hB = (zB ^ Z_PLY_B[curPly] ^ Z_PMASK_B[curPMask & 255] ^ Z_CMASK_B[curCMask & 255]) >>> 0;
          const slot = (hA ^ hB) & TT_MASK;
          let mvCode = -1;
          if (ttFlag[slot] === 1 && ttKeyA[slot] === hA && ttKeyB[slot] === hB && ttMove[slot] >= 0) {
            mvCode = ttMove[slot];
          } else {
            // Warm-TT exact re-search at this PV node (fast because TT is populated)
            const rem = Math.min(totalPlies - curPly, Math.max(1, completedDepth - (curPly - startPly)));
            negamax(curPly, curPMask, curCMask, -INF, INF, rem);
            if (ttFlag[slot] === 1 && ttKeyA[slot] === hA && ttKeyB[slot] === hB && ttMove[slot] >= 0) {
              mvCode = ttMove[slot];
            }
          }
          if (mvCode >= 0) {
            const ci = mvCode >> 6, cell = mvCode & 63;
            const empty = !(cell < 18 ? (occLo & (1 << cell)) : (occHi & (1 << (cell - 18))));
            if ((mask & (1 << ci)) && empty) chosen = { cardIdx: ci, cell };
          }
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
        zA = (zA ^ Z_CELL_A[chosen.cell * 5 + col]) >>> 0;
        zB = (zB ^ Z_CELL_B[chosen.cell * 5 + col]) >>> 0;
        applied.push({ cell: chosen.cell, col });

        if (isP) curPMask &= ~(1 << chosen.cardIdx);
        else curCMask &= ~(1 << chosen.cardIdx);
        curPly++;
      }

      // Unapply PV moves cleanly
      for (let i = applied.length - 1; i >= 0; i--) {
        const { cell, col } = applied[i];
        cmLo[col] &= ~BIT_LO[cell]; cmHi[col] &= ~BIT_HI[cell];
        occLo &= ~BIT_LO[cell]; occHi &= ~BIT_HI[cell];
        activeColorCounts[col]--;
        if (activeColorCounts[col] === 0) activeUniqueCount--;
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

globalThis.createSolverCore = createSolverCore;
if (typeof module !== 'undefined' && module.exports) {
  module.exports = createSolverCore;
}
