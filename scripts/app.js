import { GAME_RULES } from './game-rules.js';
import createSolverClient from './solver-client.js';
import createLevelBuilder from './level-builder.js';
import createCardRules from './card-rules.js';
import createCampaignCodec from './campaign-codec.js';
import createCampaignStore from './campaign-store.js';
import createStrategyBook from './strategy-book.js';

(() => {
  'use strict';

  // =========================================================================
  // 1. COLORS, 6x6 GEOMETRY (36-BIT SPLIT BITBOARDS) & CARD_RULES REGISTRY
  // =========================================================================
  const GRID_N = 6;
  const CELLS = GRID_N * GRID_N; // 36
  const MASK18 = 0x3FFFF;

  const COLORS = [
    { id: 0, code: 'R', name: 'Red',    upper: 'RED',    hex: '#c48c8c' },
    { id: 1, code: 'B', name: 'Blue',   upper: 'BLUE',   hex: '#89a5c4' },
    { id: 2, code: 'G', name: 'Green',  upper: 'GREEN',  hex: '#85b29a' },
    { id: 3, code: 'Y', name: 'Yellow', upper: 'YELLOW', hex: '#d8c287' },
    { id: 4, code: 'P', name: 'Purple', upper: 'PURPLE', hex: '#a591bd' },
  ];
  const CHAR_TO_COLOR = { R: 0, B: 1, G: 2, Y: 3, P: 4 };

  const COORDS = [];
  for (let r = 0; r < GRID_N; r++) {
    for (let c = 0; c < GRID_N; c++) COORDS.push('ABCDEF'[c] + (r + 1));
  }

  const POP16 = new Uint8Array(65536);
  for (let i = 1; i < 65536; i++) POP16[i] = POP16[i >> 1] + (i & 1);
  const pop36 = (lo, hi) => POP16[lo & 0xFFFF] + POP16[lo >>> 16] + POP16[hi & 0xFFFF] + POP16[hi >>> 16];

  const BIT_LO = new Int32Array(CELLS);
  const BIT_HI = new Int32Array(CELLS);
  for (let i = 0; i < CELLS; i++) {
    BIT_LO[i] = i < 18 ? (1 << i) : 0;
    BIT_HI[i] = i >= 18 ? (1 << (i - 18)) : 0;
  }

  const ADJ8_LO = new Int32Array(CELLS), ADJ8_HI = new Int32Array(CELLS);
  const ADJ4_LO = new Int32Array(CELLS), ADJ4_HI = new Int32Array(CELLS);
  const ROW_LO = new Int32Array(CELLS), ROW_HI = new Int32Array(CELLS);
  const COL_LO = new Int32Array(CELLS), COL_HI = new Int32Array(CELLS);
  const ROW_COL_LO = new Int32Array(CELLS), ROW_COL_HI = new Int32Array(CELLS);
  for (let idx = 0; idx < CELLS; idx++) {
    const r = Math.floor(idx / GRID_N), c = idx % GRID_N;
    let m8Lo = 0, m8Hi = 0, m4Lo = 0, m4Hi = 0;
    let rowLo = 0, rowHi = 0, colLo = 0, colHi = 0, rcLo = 0, rcHi = 0;
    for (let i = 0; i < CELLS; i++) {
      const rr = Math.floor(i / GRID_N), cc = i % GRID_N;
      const dr = Math.abs(rr - r), dc = Math.abs(cc - c);
      if (dr <= 1 && dc <= 1 && i !== idx) { m8Lo |= BIT_LO[i]; m8Hi |= BIT_HI[i]; }
      if (dr + dc === 1) { m4Lo |= BIT_LO[i]; m4Hi |= BIT_HI[i]; }
      if (rr === r) { rowLo |= BIT_LO[i]; rowHi |= BIT_HI[i]; }
      if (cc === c) { colLo |= BIT_LO[i]; colHi |= BIT_HI[i]; }
      if (rr === r || cc === c) { rcLo |= BIT_LO[i]; rcHi |= BIT_HI[i]; }
    }
    ADJ8_LO[idx] = m8Lo; ADJ8_HI[idx] = m8Hi;
    ADJ4_LO[idx] = m4Lo; ADJ4_HI[idx] = m4Hi;
    ROW_LO[idx] = rowLo; ROW_HI[idx] = rowHi;
    COL_LO[idx] = colLo; COL_HI[idx] = colHi;
    ROW_COL_LO[idx] = rcLo; ROW_COL_HI[idx] = rcHi;
  }

  const CARD_RULES = createCardRules({
    COLORS, BIT_LO, BIT_HI, ADJ8_LO, ADJ8_HI, ADJ4_LO, ADJ4_HI,
    ROW_LO, ROW_HI, COL_LO, COL_HI, ROW_COL_LO, ROW_COL_HI, MASK18, pop36
  });


  const mkCard = (color, rule, value = 0, targetColor = 0) => ({ color, rule, value, targetColor });
  const cardSig = (c) => `${c.color}|${c.rule}|${c.value}|${c.targetColor ?? 0}`;
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const fmtSigned = (n) => (n > 0 ? `+${n}` : `${n}`);

  function copyText(text) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (_) {}
    document.body.removeChild(ta);
    return ok;
  }

  function boardToMasks(board) {
    const cmLo = [0, 0, 0, 0, 0];
    const cmHi = [0, 0, 0, 0, 0];
    let occLo = 0, occHi = 0;
    for (let i = 0; i < CELLS; i++) {
      const col = board[i];
      if (col >= 0 && col < 5) {
        cmLo[col] |= BIT_LO[i];
        cmHi[col] |= BIT_HI[i];
        occLo |= BIT_LO[i];
        occHi |= BIT_HI[i];
      }
    }
    return { cmLo, cmHi, occLo, occHi };
  }

  function evalCardOnBoard(cell, card, board) {
    const rule = CARD_RULES[card.rule];
    if (!rule) return 0;
    return rule.eval(cell, card, boardToMasks(board));
  }

  const {
    encodeCard, decodeCard, encodeBoard, decodeBoard, encodeLevel, decodeLevel,
    encodeCampaign, levelHash, DEFAULT_CAMPAIGN_DATA
  } = createCampaignCodec({
    GRID_N, CELLS, COLORS, CHAR_TO_COLOR, COORDS, CARD_RULES, GAME_RULES, mkCard
  });

  // =========================================================================
  // 3. STORAGE & MODE STATE
  // =========================================================================
  const KEY_CAMPAIGN = 'gridcard_campaign_v1';
  const KEY_PROGRESS = 'gridcard_progress_v1';
  const KEY_SOLVE_CACHE = 'gridcard_solve_cache_v1';
  const KEY_POSITION_SOLVE_CACHE = 'gridcard_position_solve_cache_v1';
  const KEY_BUILDER_DRAFT = 'gridcard_builder_draft_v1';

  const appState = {
    campaign: [],
    remoteCampaign: null,
    campaignSource: 'Built-in',
    progress: { completedIds: [], currentId: null },
    solveCache: {}
  };
  let currentLevelIdx = 0;
  let isDevMode = new URLSearchParams(window.location.search).get('dev') === '1';

  // Core game state
  let activeLevel = null;
  let game = null;
  let selectedCardIdx = null;
  let hoverCell = null;
  let hintMove = null;
  let cpuThinking = false;
  let lastSolverStatus = null;
  let cpuPickingIdx = null;
  let lastPlacedCell = null;
  let lastPlacedPts = null;
  let cpuTimer = null;
  let autoAdvanceTimer = null;
  let autoRetryTimer = null;

  function setDevMode(flag) {
    if (!flag && document.getElementById('builderModal').classList.contains('open')) {
      if (!builder.closeBuilderModal()) return;
    }
    isDevMode = !!flag;
    document.body.classList.toggle('dev-mode', isDevMode);
    if (!isDevMode) {
      hintMove = null;
      document.querySelectorAll('.modal-backdrop.open').forEach(m => m.classList.remove('open'));
    }
    if (game) {
      renderTopbar();
      renderHands();
      renderBoard();
    }
  }

  function clearTimers() {
    if (cpuTimer) { clearTimeout(cpuTimer); cpuTimer = null; }
    if (autoAdvanceTimer) { clearTimeout(autoAdvanceTimer); autoAdvanceTimer = null; }
    if (autoRetryTimer) { clearTimeout(autoRetryTimer); autoRetryTimer = null; }
  }

  // =========================================================================
  // 4. SOLVER WORKER INTEGRATION AND POSITION CACHE
  // =========================================================================

  // Instantiate the dedicated solver worker, with a synchronous fallback.
  const solverClient = createSolverClient({
    cacheStorageKey: KEY_POSITION_SOLVE_CACHE
  });

  const campaignStore = createCampaignStore({
    state: appState,
    keys: { campaign: KEY_CAMPAIGN, progress: KEY_PROGRESS, solveCache: KEY_SOLVE_CACHE },
    decodeLevel,
    encodeCampaign,
    defaultCampaignData: DEFAULT_CAMPAIGN_DATA,
    clone,
    solverClient,
    isDevMode: () => isDevMode,
    storage: {
      getItem: key => localStorage.getItem(key),
      setItem: (key, value) => localStorage.setItem(key, value)
    }
  });
  const { fetchRemoteLevels, loadStorage, saveCampaign, saveProgress, saveSolveCache } = campaignStore;
  const { solvePositionAsync, startUnboundedSolve, rememberExactSolve } = solverClient;
  const strategyBook = createStrategyBook({
    CELLS,
    levelHash,
    getActiveLevel: () => activeLevel
  });

  function buildSolvePayloadFromGame(g, opts = {}) {
    let pMask = 0, cMask = 0;
    g.pUsed.forEach((u, i) => { if (!u) pMask |= (1 << i); });
    g.cUsed.forEach((u, i) => { if (!u) cMask |= (1 << i); });
    return {
      board: g.board.slice(),
      turnSeq: g.turnSeq.slice(),
      ply: g.ply,
      pHand: g.pHand,
      cHand: g.cHand,
      pMask,
      cMask,
      pScore: g.pScore,
      cScore: g.cScore,
      wantPV: opts.wantPV !== false,
      wantCandidates: !!opts.wantCandidates,
      timeLimitMs: opts.timeLimitMs || 3000
    };
  }

  function buildSolvePayloadFromLevel(lv, opts = {}) {
    return {
      board: lv.starter.slice(),
      turnSeq: lv.turnSeq.slice(),
      ply: 0,
      pHand: lv.pHand,
      cHand: lv.cHand,
      pMask: (1 << lv.pHand.length) - 1,
      cMask: (1 << lv.cHand.length) - 1,
      pScore: 0,
      cScore: 0,
      wantPV: opts.wantPV !== false,
      wantCandidates: !!opts.wantCandidates,
      timeLimitMs: opts.timeLimitMs || 3500
    };
  }

  // =========================================================================
  // 5. GAME FLOW, AUTO-ADVANCE & AUTO-RETRY
  // =========================================================================
  function loadLevelByIndex(idx) {
    if (!appState.campaign.length) return;
    currentLevelIdx = Math.max(0, Math.min(appState.campaign.length - 1, idx));
    appState.progress.currentId = appState.campaign[currentLevelIdx].id;
    saveProgress();
    loadLevel(appState.campaign[currentLevelIdx]);
  }

  function loadLevel(lv) {
    clearTimers();
    activeLevel = clone(lv);
    strategyBook.resetRuntime(levelHash(activeLevel));
    void strategyBook.loadPrecomputedStrategy(activeLevel);
    cpuThinking = false;
    lastSolverStatus = null;
    cpuPickingIdx = null;
    selectedCardIdx = null;
    hoverCell = null;
    hintMove = null;
    lastPlacedCell = null;
    lastPlacedPts = null;

    game = {
      board: activeLevel.starter.slice(),
      owners: activeLevel.starter.map(c => c >= 0 ? 'S' : null),
      cellPts: Array(CELLS).fill(null),
      turnSeq: activeLevel.turnSeq.slice(),
      pHand: clone(activeLevel.pHand),
      cHand: clone(activeLevel.cHand),
      pUsed: activeLevel.pHand.map(() => false),
      cUsed: activeLevel.cHand.map(() => false),
      ply: 0,
      pScore: 0,
      cScore: 0,
      history: []
    };

    // Auto-select first available player card if it's player's turn
    if (game.turnSeq[0] === 'P' && game.pHand.length > 0) {
      selectedCardIdx = 0;
    }

    renderAll();
    maybeRunCPU();
  }

  function snapshot() {
    return {
      board: game.board.slice(),
      owners: game.owners.slice(),
      cellPts: game.cellPts.slice(),
      pUsed: game.pUsed.slice(),
      cUsed: game.cUsed.slice(),
      ply: game.ply,
      pScore: game.pScore,
      cScore: game.cScore
    };
  }

  function applyMove(who, cardIdx, cell, recordSnap = true) {
    if (!game || game.ply >= game.turnSeq.length) return;
    if (game.turnSeq[game.ply] !== who) return;
    const hand = who === 'P' ? game.pHand : game.cHand;
    const used = who === 'P' ? game.pUsed : game.cUsed;
    if (!hand[cardIdx] || used[cardIdx] || game.board[cell] !== -1) return;

    if (recordSnap) game.history.push(snapshot());

    const card = hand[cardIdx];
    const pts = evalCardOnBoard(cell, card, game.board);
    game.board[cell] = card.color;
    game.owners[cell] = who;
    game.cellPts[cell] = pts;
    used[cardIdx] = true;
    if (who === 'P') game.pScore += pts;
    else game.cScore += pts;
    game.ply++;

    lastPlacedCell = cell;
    lastPlacedPts = pts;
    hintMove = null;
    hoverCell = null;

    // Auto-select next available player card if still player's turn
    if (game.ply < game.turnSeq.length && game.turnSeq[game.ply] === 'P') {
      selectedCardIdx = game.pUsed.findIndex(u => !u);
      if (selectedCardIdx === -1) selectedCardIdx = null;
    } else {
      selectedCardIdx = null;
    }

    renderAll();
    handlePostMove();
  }

  function handlePostMove() {
    if (!game) return;
    if (game.ply >= game.turnSeq.length) {
      const diff = game.pScore - game.cScore;
      if (diff > 0) {
        // Strict Win -> mark complete & auto-advance
        if (activeLevel && !appState.progress.completedIds.includes(activeLevel.id)) {
          appState.progress.completedIds.push(activeLevel.id);
          saveProgress();
        }
        renderOutcome();
        if (currentLevelIdx + 1 < appState.campaign.length) {
          const nextIdx = currentLevelIdx + 1;
          autoAdvanceTimer = setTimeout(() => {
            autoAdvanceTimer = null;
            if (!document.querySelector('.modal-backdrop.open')) {
              loadLevelByIndex(nextIdx);
            }
          }, 1350);
        }
      } else {
        // Draw or Loss -> auto-retry after 1.6s
        renderOutcome();
        autoRetryTimer = setTimeout(() => {
          autoRetryTimer = null;
          if (!document.querySelector('.modal-backdrop.open') && activeLevel) {
            loadLevel(activeLevel);
          }
        }, 1600);
      }
      return;
    }
    maybeRunCPU();
  }

  function doUndo() {
    if (!game || !game.history.length) return;
    clearTimers();
    cpuThinking = false;
    cpuPickingIdx = null;
    hintMove = null;
    lastPlacedCell = null;
    lastPlacedPts = null;

    // Pop back to the most recent snapshot where it was the Player's turn
    let snap = game.history.pop();
    while (snap && game.turnSeq[snap.ply] !== 'P' && game.history.length > 0) {
      snap = game.history.pop();
    }
    if (!snap) return;

    game.board = snap.board;
    game.owners = snap.owners;
    game.cellPts = snap.cellPts;
    game.pUsed = snap.pUsed;
    game.cUsed = snap.cUsed;
    game.ply = snap.ply;
    game.pScore = snap.pScore;
    game.cScore = snap.cScore;

    if (game.turnSeq[game.ply] === 'P') {
      selectedCardIdx = game.pUsed.findIndex(u => !u);
      if (selectedCardIdx === -1) selectedCardIdx = null;
    } else {
      selectedCardIdx = null;
    }

    renderAll();
    maybeRunCPU();
  }

  function maybeRunCPU() {
    if (!game || game.ply >= game.turnSeq.length) return;
    if (game.turnSeq[game.ply] !== 'C' || cpuThinking) return;

    cpuThinking = true;
    const expectedPly = game.ply;
    const expectedLevelId = activeLevel.id;
    const expectedLevelKey = levelHash(activeLevel);
    const payload = buildSolvePayloadFromGame(game, { wantPV: false, wantCandidates: false, timeLimitMs: 10000 });

    const noteStrategyUse = source => strategyBook.recordRuntimeUsage(expectedLevelKey, source);

    strategyBook.loadPrecomputedStrategy(activeLevel).then(strategy => {
      const position = strategyBook.positionPolicyKey(payload);
      const storedMove = strategy?.moves.get(position.key) || null;
      const move = storedMove
        ? strategyBook.mapStoredMove(storedMove, position.transform)
        : null;
      if (move && Number.isInteger(move.cardIdx) && move.cardIdx >= 0
        && move.cardIdx < game.cHand.length && (payload.cMask & (1 << move.cardIdx))
        && Number.isInteger(move.cell) && move.cell >= 0
        && move.cell < game.board.length && game.board[move.cell] === -1) {
        noteStrategyUse('precomputed');
        return { status: 'EXACT', bestMove: move, precomputed: true };
      }
      if (move) console.warn(`Ignoring invalid precomputed CPU move for ${activeLevel.id}`);
      if (strategy && strategy.cutoffRemainingPlies > 0
        && payload.turnSeq.length - payload.ply <= strategy.cutoffRemainingPlies) {
        noteStrategyUse('cutoff');
        return solvePositionAsync({ ...payload, noTimeout: true });
      }
      noteStrategyUse('fallback');
      return solvePositionAsync(payload);
    }).then(res => {
      if (!game || activeLevel.id !== expectedLevelId || game.ply !== expectedPly) {
        cpuThinking = false;
        return;
      }
      lastSolverStatus = res.status;
      renderTopbar();
      const mv = res.bestMove;
      if (!mv) {
        cpuThinking = false;
        return;
      }
      cpuPickingIdx = mv.cardIdx;
      renderHands();

      cpuTimer = setTimeout(() => {
        cpuTimer = null;
        cpuThinking = false;
        cpuPickingIdx = null;
        if (!game || activeLevel.id !== expectedLevelId || game.ply !== expectedPly) return;
        applyMove('C', mv.cardIdx, mv.cell, true);
      }, 360);
    }).catch(() => {
      cpuThinking = false;
    });
  }

  let toastTimer = null;
  function toast(msg) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
  }

  // =========================================================================
  // 6. UI RENDERING (ARENA, HANDS, SEQUENCE BAR, 6x6 BOARD, OUTCOME)
  // =========================================================================
  function renderAll() {
    if (!game) return;
    renderTopbar();
    renderSequence();
    renderHands();
    renderBoard();
    renderOutcome();
  }

  function renderTopbar() {
    if (!game) return;
    document.getElementById('levelPill').textContent = `${currentLevelIdx + 1} / ${appState.campaign.length}`;
    document.getElementById('levelNameLbl').textContent = activeLevel ? activeLevel.name : '';
    const approxBadge = document.getElementById('solverApproxBadge');
    const approximate = lastSolverStatus && lastSolverStatus !== 'EXACT';
    approxBadge.style.display = approximate ? 'inline-block' : 'none';
    approxBadge.textContent = approximate ? `APPROX · ${lastSolverStatus}` : '';
    document.getElementById('pScoreEl').textContent = game.pScore;
    document.getElementById('cScoreEl').textContent = game.cScore;
    document.getElementById('btnUndo').disabled = game.history.length === 0 || cpuThinking;
  }

  function renderSequence() {
    if (!game) return;
    const bar = document.getElementById('seqBar');
    bar.innerHTML = '';
    game.turnSeq.forEach((who, idx) => {
      const sq = document.createElement('div');
      sq.className = 'seq-sq ' + (who === 'P' ? 'p' : 'c');
      if (idx < game.ply) sq.classList.add('done');
      else if (idx === game.ply) sq.classList.add('current');
      sq.title = `Move ${idx + 1}: ${who === 'P' ? 'You' : 'CPU'}`;
      bar.appendChild(sq);
    });
  }

  function renderCardHTML(card, played) {
    const col = COLORS[card.color] || COLORS[0];
    const r = CARD_RULES[card.rule] || CARD_RULES.blank;
    return `
      <div class="card-top">
        <span class="card-color-lbl">${col.upper}</span>
        <span class="card-badge">${played ? 'PLAYED' : r.badge(card)}</span>
      </div>
      <div class="card-text">${r.text(card)}</div>
    `;
  }

  function renderHands() {
    if (!game) return;
    const pGrid = document.getElementById('pCardsGrid');
    const cGrid = document.getElementById('cCardsGrid');
    pGrid.innerHTML = '';
    cGrid.innerHTML = '';

    const isPlayerTurn = game.ply < game.turnSeq.length && game.turnSeq[game.ply] === 'P' && !cpuThinking;

    game.pHand.forEach((card, i) => {
      const played = game.pUsed[i];
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `play-card c-${card.color}`;
      if (played) {
        btn.classList.add('played');
        btn.disabled = true;
      } else if (isPlayerTurn) {
        btn.classList.add('clickable');
        if (selectedCardIdx === i) btn.classList.add('selected');
        btn.onclick = () => {
          selectedCardIdx = (selectedCardIdx === i) ? null : i;
          renderHands();
          renderBoard();
        };
      }
      if (isDevMode && hintMove && hintMove.who === 'P' && hintMove.cardIdx === i && !played) {
        btn.classList.add('hint-ring');
      }
      btn.innerHTML = renderCardHTML(card, played);
      pGrid.appendChild(btn);
    });

    game.cHand.forEach((card, i) => {
      const played = game.cUsed[i];
      const div = document.createElement('div');
      div.className = `play-card c-${card.color}`;
      if (played) div.classList.add('played');
      if (cpuPickingIdx === i && !played) div.classList.add('cpu-picking');
      div.innerHTML = renderCardHTML(card, played);
      cGrid.appendChild(div);
    });
  }

  function renderBoard() {
    if (!game) return;
    const grid = document.getElementById('boardGrid');
    grid.innerHTML = '';

    const isPlayerTurn = game.ply < game.turnSeq.length && game.turnSeq[game.ply] === 'P' && !cpuThinking;
    const selCard = (isPlayerTurn && selectedCardIdx !== null && !game.pUsed[selectedCardIdx])
      ? game.pHand[selectedCardIdx]
      : null;

    for (let i = 0; i < CELLS; i++) {
      const col = game.board[i];
      const cell = document.createElement('div');
      cell.className = 'cell';

      if (col >= 0) {
        cell.classList.add('filled', `c-${col}`);
        if (i === lastPlacedCell) cell.classList.add('pop-in');

        const owner = game.owners[i];
        const dotCls = owner === 'P' ? 'p' : (owner === 'C' ? 'c' : 's');
        const pts = game.cellPts[i];
        const ptsHtml = pts !== null ? `<span class="cell-pts-badge">${fmtSigned(pts)}</span>` : '';
        cell.innerHTML = `
          <div class="cell-top-row">
            <span class="owner-dot ${dotCls}"></span>
            ${ptsHtml}
          </div>
          <span class="cell-coord">${COORDS[i]}</span>
        `;
        if (i === lastPlacedCell && lastPlacedPts !== null) {
          const pop = document.createElement('div');
          pop.className = 'float-pop';
          pop.textContent = fmtSigned(lastPlacedPts);
          cell.appendChild(pop);
        }
      } else {
        cell.classList.add('empty');
        let previewHtml = '';
        if (selCard) {
          cell.classList.add('playable');
          if (hoverCell === i) {
            const pPts = evalCardOnBoard(i, selCard, game.board);
            cell.classList.add('preview', `c-${selCard.color}`);
            previewHtml = `<div class="preview-pts">${fmtSigned(pPts)}</div>`;
          }
          cell.onmouseenter = () => {
            if (hoverCell !== i) { hoverCell = i; renderBoard(); }
          };
          cell.onmouseleave = () => {
            if (hoverCell === i) { hoverCell = null; renderBoard(); }
          };
          cell.onclick = () => {
            applyMove('P', selectedCardIdx, i, true);
          };
        }
        if (isDevMode && hintMove && hintMove.cell === i) {
          cell.classList.add('hint-ring');
        }
        cell.innerHTML = `${previewHtml}<span class="cell-coord">${COORDS[i]}</span>`;
      }

      grid.appendChild(cell);
    }

    // Only animate pop-in once per placement
    lastPlacedCell = null;
    lastPlacedPts = null;
  }

  function renderOutcome() {
    const strip = document.getElementById('outcomeStrip');
    strip.innerHTML = '';
    if (!game || game.ply < game.turnSeq.length) return;

    const diff = game.pScore - game.cScore;
    const isLast = currentLevelIdx + 1 >= appState.campaign.length;
    const card = document.createElement('div');

    if (diff > 0) {
      card.className = 'outcome-card win';
      if (isLast) {
        card.innerHTML = `
          <div>
            <span class="outcome-text">Campaign Complete! (+${diff})</span>
            <span class="outcome-sub">All ${appState.campaign.length} levels beaten</span>
          </div>
          <div class="outcome-actions">
            <button class="btn btn-primary" id="outReplayAll">Play Again</button>
          </div>
        `;
        strip.appendChild(card);
        document.getElementById('outReplayAll').onclick = () => loadLevelByIndex(0);
      } else {
        card.innerHTML = `
          <div>
            <span class="outcome-text">Victory (+${diff})</span>
            <span class="outcome-sub">Advancing to Level ${currentLevelIdx + 2}…</span>
          </div>
          <div class="outcome-actions">
            <button class="btn btn-primary" id="outNextNow">Next →</button>
          </div>
          <div class="advance-bar"></div>
        `;
        strip.appendChild(card);
        document.getElementById('outNextNow').onclick = () => {
          clearTimers();
          loadLevelByIndex(currentLevelIdx + 1);
        };
      }
    } else if (diff === 0) {
      card.className = 'outcome-card draw';
      card.innerHTML = `
        <div>
          <span class="outcome-text">Draw (0)</span>
          <span class="outcome-sub">Win required — retrying…</span>
        </div>
        <div class="outcome-actions">
          <button class="btn" id="outUndo">Undo</button>
          <button class="btn btn-primary" id="outRetry">Retry</button>
        </div>
        <div class="advance-bar"></div>
      `;
      strip.appendChild(card);
      document.getElementById('outUndo').onclick = () => doUndo();
      document.getElementById('outRetry').onclick = () => loadLevel(activeLevel);
    } else {
      card.className = 'outcome-card loss';
      card.innerHTML = `
        <div>
          <span class="outcome-text">CPU Wins (${diff})</span>
          <span class="outcome-sub">Retrying…</span>
        </div>
        <div class="outcome-actions">
          <button class="btn" id="outUndo">Undo</button>
          <button class="btn btn-primary" id="outRetry">Retry</button>
        </div>
        <div class="advance-bar"></div>
      `;
      strip.appendChild(card);
      document.getElementById('outUndo').onclick = () => doUndo();
      document.getElementById('outRetry').onclick = () => loadLevel(activeLevel);
    }
  }

  // =========================================================================
  // 7. DEV: ENGINE INSPECTOR & HINT
  // =========================================================================
  async function runHint() {
    if (!game || game.ply >= game.turnSeq.length || game.turnSeq[game.ply] !== 'P' || cpuThinking) return;
    toast('Solving optimal move…');
    const res = await solvePositionAsync(buildSolvePayloadFromGame(game, { wantPV: false, timeLimitMs: 3000 }));
    lastSolverStatus = res.status;
    renderTopbar();
    if (res.bestMove) {
      hintMove = { who: 'P', cardIdx: res.bestMove.cardIdx, cell: res.bestMove.cell };
      selectedCardIdx = res.bestMove.cardIdx;
      renderHands();
      renderBoard();
      const card = game.pHand[res.bestMove.cardIdx];
      const quality = res.status === 'EXACT' ? 'Optimal' : `APPROX ${res.status}`;
      toast(`${quality}: ${COLORS[card.color].name} (${CARD_RULES[card.rule].short(card)}) → ${COORDS[res.bestMove.cell]} (Final ${fmtSigned(res.valueForP)})`);
    }
  }

  async function runEngineInspector(bypassCache = false) {
    if (!game) return;
    document.getElementById('eStatus').textContent = 'SOLVING…';
    document.getElementById('eVal').textContent = '…';
    document.getElementById('eCache').textContent = '—';
    document.getElementById('eNodeProfile').textContent = 'Collecting…';
    document.getElementById('ePV').innerHTML = '';
    document.getElementById('eCands').innerHTML = '';

    const res = await solvePositionAsync(buildSolvePayloadFromGame(game, {
      wantPV: true,
      wantCandidates: true,
      timeLimitMs: 4000
    }), { bypassCache });

    const valEl = document.getElementById('eVal');
    valEl.textContent = fmtSigned(res.valueForP);
    valEl.style.color = res.valueForP > 0 ? 'var(--good)' : (res.valueForP === 0 ? 'var(--gold)' : 'var(--bad)');
    lastSolverStatus = res.status;
    renderTopbar();
    const statusEl = document.getElementById('eStatus');
    statusEl.textContent = res.status === 'EXACT' ? res.status : `APPROX · ${res.status}`;
    statusEl.style.color = res.status === 'EXACT' ? 'var(--good)' : 'var(--gold)';
    document.getElementById('eNodes').textContent = res.nodes.toLocaleString();
    document.getElementById('eTT').textContent = res.ttHits.toLocaleString();
    document.getElementById('eTime').textContent = `${res.elapsedMs} ms`;
    document.getElementById('eCache').textContent = res.cacheHit
      ? `HIT · ${res.cachedNodes.toLocaleString()} nodes / ${res.cachedElapsedMs.toLocaleString()} ms saved`
      : 'MISS';
    document.getElementById('eNodeProfile').textContent = res.depthStats.length
      ? res.depthStats.map(stat => `d${stat.depth}: ${stat.nodes.toLocaleString()}${stat.completed ? '' : ' (partial)'}`).join(' · ')
      : 'No search iterations';

    const pvEl = document.getElementById('ePV');
    pvEl.innerHTML = '';
    if (!res.pv.length) {
      pvEl.innerHTML = '<span style="font-size:12px;color:var(--text-muted);">Game complete.</span>';
    } else {
      res.pv.forEach((step, idx) => {
        const hand = step.who === 'P' ? game.pHand : game.cHand;
        const card = hand[step.cardIdx];
        const chip = document.createElement('span');
        chip.className = `pv-chip ${step.who === 'P' ? 'p' : 'c'}`;
        chip.textContent = `${idx + 1}. ${step.who === 'P' ? 'YOU' : 'CPU'} ${COLORS[card.color].code}:${CARD_RULES[card.rule].short(card)} @ ${COORDS[step.cell]} (${fmtSigned(step.pts)})`;
        pvEl.appendChild(chip);
      });
    }

    const isP = game.ply < game.turnSeq.length && game.turnSeq[game.ply] === 'P';
    const hand = isP ? game.pHand : game.cHand;
    renderCandidateRows('eCands', res.candidates, hand);
  }

  function renderCandidateRows(tbodyId, candidates, hand) {
    const tbody = document.getElementById(tbodyId);
    tbody.replaceChildren();
    candidates.forEach((candidate, idx) => {
      const card = hand[candidate.cardIdx];
      const tr = document.createElement('tr');
      const addCell = (text) => {
        const cell = document.createElement('td');
        cell.textContent = text;
        tr.appendChild(cell);
        return cell;
      };
      addCell(String(idx + 1));
      const cardCell = addCell(`${COLORS[card.color].name} ${CARD_RULES[card.rule].short(card)}`);
      cardCell.style.color = COLORS[card.color].hex;
      cardCell.style.fontWeight = '700';
      addCell(COORDS[candidate.cell]);
      addCell(fmtSigned(candidate.pts));
      const expectedCell = addCell(fmtSigned(candidate.finalDiffP));
      expectedCell.style.fontWeight = '800';
      expectedCell.style.color = candidate.finalDiffP > 0
        ? 'var(--good)'
        : (candidate.finalDiffP === 0 ? 'var(--gold)' : 'var(--bad)');
      tbody.appendChild(tr);
    });
  }

  // =========================================================================
  // 8. DEV: CAMPAIGN PROGRESSION MANAGER
  // =========================================================================
  function renderProgressionModal() {
    const list = document.getElementById('progList');
    list.innerHTML = '';
    let verifiedWin = 0, verifiedFail = 0;
    let approximateCount = 0;

    appState.campaign.forEach((lv, idx) => {
      const hash = levelHash(lv);
      const cached = appState.solveCache[hash];
      let badgeCls = '';
      let badgeTxt = 'Unverified';
      if (cached && typeof cached.val === 'number') {
        if (cached.status !== 'EXACT') {
          badgeCls = 'warn';
          badgeTxt = `APPROX ${cached.val > 0 ? '+' : ''}${cached.val} · ${cached.status || 'UNKNOWN'}`;
          approximateCount++;
        } else if (cached.val > 0) {
          badgeCls = 'ok';
          badgeTxt = `WIN +${cached.val}`;
          verifiedWin++;
        } else if (cached.val === 0) {
          badgeCls = 'draw';
          badgeTxt = 'DRAW 0';
          verifiedFail++;
        } else {
          badgeCls = 'bad';
          badgeTxt = `LOSS ${cached.val}`;
          verifiedFail++;
        }
      }

      const cleared = appState.progress.completedIds.includes(lv.id);
      const row = document.createElement('div');
      row.className = 'prog-row' + (idx === currentLevelIdx ? ' current' : '');

      const seqDots = lv.turnSeq.map(ch => `<span class="prog-dot ${ch === 'P' ? 'p' : 'c'}"></span>`).join('');
      row.innerHTML = `
        <div class="prog-num">#${idx + 1}</div>
        <div class="prog-info">
          <div class="prog-name">${lv.name} ${cleared ? '<span style="color:var(--good);font-size:11px;">✓</span>' : ''}</div>
          <div class="prog-id">${lv.id} · ${lv.pHand.length}P / ${lv.cHand.length}C</div>
        </div>
        <div class="prog-seq-mini" title="${lv.turnSeq.join('')}">${seqDots}</div>
        <span class="prog-badge ${badgeCls}">${badgeTxt}</span>
        <div class="prog-acts">
          <button class="btn" data-act="play">Play</button>
          <button class="btn" data-act="edit">Edit</button>
          <button class="btn" data-act="up" ${idx === 0 ? 'disabled' : ''}>↑</button>
          <button class="btn" data-act="down" ${idx === appState.campaign.length - 1 ? 'disabled' : ''}>↓</button>
          <button class="btn" data-act="dup">Dup</button>
          <button class="btn" data-act="del" ${appState.campaign.length <= 1 ? 'disabled' : ''} style="color:var(--bad);">×</button>
        </div>
      `;

      row.querySelector('[data-act="play"]').onclick = () => {
        document.getElementById('progModal').classList.remove('open');
        loadLevelByIndex(idx);
      };
      row.querySelector('[data-act="edit"]').onclick = () => {
        document.getElementById('progModal').classList.remove('open');
        builder.openBuilderForIndex(idx);
      };
      row.querySelector('[data-act="up"]').onclick = () => {
        if (idx === 0) return;
        const tmp = appState.campaign[idx - 1]; appState.campaign[idx - 1] = appState.campaign[idx]; appState.campaign[idx] = tmp;
        if (currentLevelIdx === idx) currentLevelIdx = idx - 1;
        else if (currentLevelIdx === idx - 1) currentLevelIdx = idx;
        saveCampaign(); renderProgressionModal(); renderTopbar();
      };
      row.querySelector('[data-act="down"]').onclick = () => {
        if (idx >= appState.campaign.length - 1) return;
        const tmp = appState.campaign[idx + 1]; appState.campaign[idx + 1] = appState.campaign[idx]; appState.campaign[idx] = tmp;
        if (currentLevelIdx === idx) currentLevelIdx = idx + 1;
        else if (currentLevelIdx === idx + 1) currentLevelIdx = idx;
        saveCampaign(); renderProgressionModal(); renderTopbar();
      };
      row.querySelector('[data-act="dup"]').onclick = () => {
        const copy = clone(lv);
        copy.id = 'lvl_' + Math.random().toString(36).slice(2, 7);
        copy.name = lv.name + ' (Copy)';
        appState.campaign.splice(idx + 1, 0, copy);
        saveCampaign(); renderProgressionModal(); renderTopbar();
      };
      row.querySelector('[data-act="del"]').onclick = () => {
        if (appState.campaign.length <= 1) return;
        appState.campaign.splice(idx, 1);
        if (currentLevelIdx >= appState.campaign.length) currentLevelIdx = appState.campaign.length - 1;
        saveCampaign(); renderProgressionModal(); loadLevelByIndex(currentLevelIdx);
      };

      list.appendChild(row);
    });

    const pill = document.getElementById('pSummaryPill');
    pill.className = 'val-pill ' + (verifiedFail > 0 || approximateCount > 0 ? 'warn' : (verifiedWin === appState.campaign.length ? 'ok' : ''));
    pill.textContent = `${appState.campaignSource} · ${appState.campaign.length} levels · ${verifiedWin} exact wins · ${verifiedFail} exact draw/loss · ${approximateCount} approximate`;

    document.getElementById('pJsonTa').value = JSON.stringify(encodeCampaign(appState.campaign), null, 2);
  }

  async function verifyAllCampaignLevels() {
    const btn = document.getElementById('pVerifyAll');
    btn.disabled = true;
    btn.textContent = 'Verifying…';
    for (let i = 0; i < appState.campaign.length; i++) {
      const lv = appState.campaign[i];
      const err = builder.validateBuilderLevel(lv);
      if (err) continue;
      btn.textContent = `Verifying ${i + 1}/${appState.campaign.length}…`;
      const res = await solvePositionAsync(buildSolvePayloadFromLevel(lv, { wantPV: false, timeLimitMs: 3500 }));
      appState.solveCache[levelHash(lv)] = { val: res.valueForP, status: res.status };
      saveSolveCache();
      renderProgressionModal();
    }
    btn.disabled = false;
    btn.textContent = 'Verify All';
    toast('Campaign checks complete; review exact/approx statuses');
  }

  const builder = createLevelBuilder({
    geometry: { GRID_N, CELLS, COLORS, COORDS },
    cards: { CARD_RULES, GAME_RULES, mkCard, renderCardHTML },
    levels: { clone, decodeLevel, encodeLevel, levelHash, buildSolvePayloadFromLevel },
    solver: { solverClient, solvePositionAsync, startUnboundedSolve, rememberExactSolve },
    host: {
      KEY_BUILDER_DRAFT, toast, fmtSigned, saveSolveCache, renderCandidateRows,
      clearTimers, saveCampaign, loadLevelByIndex, copyText
    },
    state: {
      getCampaign: () => appState.campaign,
      getActiveLevel: () => activeLevel,
      getSolveCache: () => appState.solveCache
    }
  });

  // =========================================================================
  // 10. EVENTS & BOOT
  // =========================================================================
  document.getElementById('btnUndo').onclick = () => { if (game) doUndo(); };
  document.getElementById('btnRestart').onclick = () => { if (activeLevel) loadLevel(activeLevel); };
  document.getElementById('btnHint').onclick = () => runHint();

  document.getElementById('btnEngine').onclick = () => {
    clearTimers();
    document.getElementById('engineModal').classList.add('open');
    runEngineInspector();
  };
  document.getElementById('btnReSolve').onclick = () => runEngineInspector(true);

  document.getElementById('btnStrategy').onclick = () => {
    strategyBook.renderPrecomputeStatus();
    document.getElementById('strategyModal').classList.add('open');
    if (activeLevel) void strategyBook.loadPrecomputedStrategy(activeLevel);
  };
  document.getElementById('btnRefreshStrategy').onclick = () => {
    if (activeLevel) void strategyBook.loadPrecomputedStrategy(activeLevel, true);
  };

  document.getElementById('btnProgression').onclick = () => {
    clearTimers();
    renderProgressionModal();
    document.getElementById('progModal').classList.add('open');
  };

  document.getElementById('btnBuilder').onclick = () => {
    builder.openBuilderForIndex(currentLevelIdx);
  };

  document.getElementById('btnModeToggle').onclick = () => {
    setDevMode(!isDevMode);
    toast(isDevMode ? 'Dev Mode enabled' : 'Player Mode enabled');
  };

  // Close modal buttons & backdrop clicks
  document.querySelectorAll('[data-close]').forEach(btn => {
    btn.onclick = () => {
      const modal = document.getElementById(btn.dataset.close);
      if (modal.id === 'builderModal') {
        builder.closeBuilderModal();
      } else {
        modal.classList.remove('open');
      }
    };
  });
  document.querySelectorAll('.modal-backdrop').forEach(bd => {
    bd.addEventListener('click', (e) => {
      if (e.target === bd) {
        if (bd.id === 'builderModal') {
          builder.closeBuilderModal();
        } else {
          bd.classList.remove('open');
        }
      }
    });
  });

  // Keyboard shortcuts
  document.addEventListener('keydown', (e) => {
    if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT')) return;
    if (e.shiftKey && e.key.toLowerCase() === 'd') {
      e.preventDefault();
      setDevMode(!isDevMode);
      toast(isDevMode ? 'Dev Mode enabled' : 'Player Mode enabled');
      return;
    }
    const anyModalOpen = document.querySelector('.modal-backdrop.open');
    if (anyModalOpen) {
      if (e.key === 'Escape') {
        if (anyModalOpen.id === 'builderModal') {
          builder.closeBuilderModal();
        } else {
          anyModalOpen.classList.remove('open');
        }
      }
      return;
    }
    if (!game) return;
    if (e.key.toLowerCase() === 'z') doUndo();
    else if (e.key.toLowerCase() === 'r') loadLevel(activeLevel);
  });

  // Progression Modal events
  document.getElementById('pNewLevel').onclick = () => {
    document.getElementById('progModal').classList.remove('open');
    builder.openBuilderForNew();
  };
  document.getElementById('pVerifyAll').onclick = () => verifyAllCampaignLevels();
  document.getElementById('pToggleJson').onclick = () => {
    const sec = document.getElementById('pJsonSection');
    sec.style.display = sec.style.display === 'none' ? 'flex' : 'none';
  };
  document.getElementById('pCopyJson').onclick = () => {
    copyText(document.getElementById('pJsonTa').value);
    toast('Copied Campaign JSON');
  };
  document.getElementById('pDownloadJson').onclick = () => {
    const blob = new Blob([JSON.stringify(encodeCampaign(appState.campaign), null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'levels.json';
    a.click();
    URL.revokeObjectURL(url);
    toast('Downloaded levels.json — upload to your repo to publish');
  };
  document.getElementById('pReloadRemote').onclick = async () => {
    const fetched = await fetchRemoteLevels();
    if (!fetched) {
      toast('No levels.json found next to index.html');
      return;
    }
    appState.remoteCampaign = fetched;
    appState.campaign = clone(fetched);
    appState.campaignSource = 'levels.json';
    try { localStorage.removeItem(KEY_CAMPAIGN); } catch (_) {}
    loadLevelByIndex(0);
    renderProgressionModal();
    toast(`Loaded ${appState.campaign.length} levels from levels.json`);
  };
  document.getElementById('pImportJson').onclick = () => {
    try {
      const parsed = JSON.parse(document.getElementById('pJsonTa').value);
      const list = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.levels) ? parsed.levels : null);
      if (!list || !list.length) throw new Error('Expected { version: 1, levels: [...] }');
      appState.campaign = list.map((lv, i) => decodeLevel(lv, i));
      saveCampaign();
      loadLevelByIndex(0);
      renderProgressionModal();
      toast(`Imported ${appState.campaign.length} levels`);
    } catch (err) {
      toast('Invalid Campaign JSON: ' + err.message);
    }
  };
  document.getElementById('pResetCampaign').onclick = () => {
    appState.campaign = DEFAULT_CAMPAIGN_DATA.levels.map((lv, i) => decodeLevel(lv, i));
    appState.campaignSource = 'Built-in';
    appState.progress = { completedIds: [], currentId: appState.campaign[0].id };
    try { localStorage.removeItem(KEY_CAMPAIGN); } catch (_) {}
    saveProgress();
    loadLevelByIndex(0);
    renderProgressionModal();
    toast('Reset to built-in 7-level campaign');
  };

  // Boot
  setDevMode(isDevMode);
  (async () => {
    await loadStorage();
    let startIdx = appState.campaign.findIndex(lv => !appState.progress.completedIds.includes(lv.id));
    if (startIdx === -1) startIdx = 0;
    loadLevelByIndex(startIdx);
  })();
})();
