#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { performance } = require('node:perf_hooks');

const ROOT = path.resolve(__dirname, '..');
const COLORS = { R: 0, B: 1, G: 2, Y: 3, P: 4 };
const RULES = {
  blank: 'blank',
  flat: 'flat',
  board: 'board_color',
  adj8: 'adj8_color',
  adj4: 'adj4_color',
  rc: 'row_col_color',
  row: 'row_color',
  col: 'column_color',
  uniq: 'board_unique_colors',
  empty8: 'adj8_empty',
  pair: 'pair_bonus',
  anti: 'board_anti_color'
};
const COLOR_CODES = ['R', 'B', 'G', 'Y', 'P'];
const MAX_PLY = 36;

function decodeBoard(src) {
  const board = Array(36).fill(-1);
  if (!src) return board;
  for (const token of src.split(',')) {
    const match = token.trim().match(/^([A-F])([1-6])([RBGYP])$/i);
    if (!match) throw new Error(`Invalid board token: ${token}`);
    const col = match[1].toUpperCase().charCodeAt(0) - 65;
    const row = Number(match[2]) - 1;
    const color = COLORS[match[3].toUpperCase()];
    board[row * 6 + col] = color;
  }
  return board;
}

function decodeCard(token) {
  const [colorToken, ruleToken, arg = ''] = token.split(':');
  const color = COLORS[colorToken.toUpperCase()];
  const rule = RULES[ruleToken];
  if (color === undefined || !rule) throw new Error(`Invalid card token: ${token}`);

  let value = 0;
  let targetColor = 0;
  if (['board', 'adj8', 'adj4', 'rc', 'row', 'col', 'pair', 'anti'].includes(ruleToken)) {
    const match = arg.match(/^(-?\d+)([RBGYP])$/i);
    if (!match) throw new Error(`Invalid card parameters: ${token}`);
    value = Number(match[1]);
    targetColor = COLORS[match[2].toUpperCase()];
  } else if (['flat', 'uniq', 'empty8'].includes(ruleToken)) {
    value = Number(arg);
    if (!Number.isInteger(value)) throw new Error(`Invalid card parameters: ${token}`);
  }
  return { color, rule, value, targetColor };
}

function encodeBoard(board) {
  const cells = [];
  for (let cell = 0; cell < board.length; cell++) {
    if (board[cell] >= 0) {
      cells.push(`${'ABCDEF'[cell % 6]}${Math.floor(cell / 6) + 1}${COLOR_CODES[board[cell]]}`);
    }
  }
  return cells.join(',');
}

function levelHash(level, board) {
  return `${level.seq.toUpperCase()}|${encodeBoard(board)}|${level.p.join(';')}|${level.c.join(';')}`;
}

function loadSolverFactory() {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const start = html.indexOf('  function createSolverCore() {');
  const end = html.indexOf('\n\n  // Instantiate inline Web Worker', start);
  if (start < 0 || end < 0) throw new Error('Could not locate createSolverCore in index.html');
  const source = html.slice(start, end).trim();
  return vm.runInNewContext(`(${source})`, { performance });
}

function policyKey(board, turnSeq, ply, pHandKey, cHandKey, pMask, cMask) {
  return JSON.stringify([
    'strategy-v1',
    Array.from(board),
    turnSeq,
    ply,
    pHandKey,
    cHandKey,
    pMask,
    cMask
  ]);
}

function main() {
  const campaign = JSON.parse(fs.readFileSync(path.join(ROOT, 'levels.json'), 'utf8'));
  const args = process.argv.slice(2);
  let requestedId = null;
  let cutoffRemainingPlies = 0;
  let profileFrontier = 0;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--cutoff') {
      cutoffRemainingPlies = Number(args[++i]);
    } else if (args[i] === '--profile-frontier') {
      profileFrontier = Number(args[++i]);
    } else if (args[i].startsWith('--')) {
      throw new Error(`Unknown option: ${args[i]}`);
    } else if (requestedId === null) {
      requestedId = args[i];
    } else {
      throw new Error(`Unexpected argument: ${args[i]}`);
    }
  }
  requestedId ||= campaign.levels[0]?.id;
  if (!Number.isInteger(cutoffRemainingPlies) || cutoffRemainingPlies < 0
    || !Number.isInteger(profileFrontier) || profileFrontier < 0) {
    throw new Error('--cutoff and --profile-frontier must be non-negative integers');
  }
  const level = campaign.levels.find(item => item.id === requestedId);
  if (!level) throw new Error(`Level not found: ${requestedId}`);
  if (!/^[a-zA-Z0-9_-]+$/.test(level.id)) throw new Error(`Unsafe level id: ${level.id}`);

  const turnSeq = level.seq.toUpperCase().split('');
  const pHand = level.p.map(decodeCard);
  const cHand = level.c.map(decodeCard);
  if (turnSeq.length > MAX_PLY
    || turnSeq.filter(turn => turn === 'P').length !== pHand.length
    || turnSeq.filter(turn => turn === 'C').length !== cHand.length) {
    throw new Error(`Invalid turn sequence or hands for ${level.id}`);
  }

  const core = loadSolverFactory()();
  const frontierProfileCore = profileFrontier > 0 ? loadSolverFactory()() : null;
  const board = Int8Array.from(decodeBoard(level.board));
  const lastCpuPly = turnSeq.lastIndexOf('C');
  const pHandKey = pHand.map(card => [card.color, card.rule, card.value, card.targetColor]);
  const cHandKey = cHand.map(card => [card.color, card.rule, card.value, card.targetColor]);
  const pGroups = new Map();
  pHand.forEach((card, idx) => {
    const sig = `${card.color}|${card.rule}|${card.value}|${card.targetColor}`;
    if (!pGroups.has(sig)) pGroups.set(sig, []);
    pGroups.get(sig).push(idx);
  });
  const pGroupLists = [...pGroups.values()];
  const visited = new Set();
  const solveCache = new Map();
  const moves = new Map();
  let solverCalls = 0;
  let solveCacheHits = 0;
  let solverNodes = 0;
  let frontierCpuStates = 0;
  let frontierSampleNodes = 0;
  const frontierSampleTimes = [];
  let finishedLeaves = 0;
  const startedAt = performance.now();

  function compactBoardKey() {
    let key = '';
    for (let cell = 0; cell < board.length; cell++) {
      key += board[cell] < 0 ? '.' : String(board[cell]);
    }
    return key;
  }

  function canonicalPMask(pMask) {
    let canonical = 0;
    for (const indices of pGroupLists) {
      let available = 0;
      for (const idx of indices) {
        if (pMask & (1 << idx)) available++;
      }
      for (let i = 0; i < available; i++) canonical |= 1 << indices[i];
    }
    return canonical;
  }

  function walk(ply, pMask, cMask) {
    if (ply > lastCpuPly) {
      finishedLeaves++;
      return;
    }

    const boardKey = compactBoardKey();
    const visitedKey = `${boardKey}|${pMask.toString(36)}|${cMask.toString(36)}`;
    if (visited.has(visitedKey)) return;
    visited.add(visitedKey);

    if (visited.size % 1000 === 0) {
      const elapsedMs = Math.round(performance.now() - startedAt);
      process.stderr.write(`Visited ${visited.size.toLocaleString()} states; ${moves.size.toLocaleString()} CPU decisions; ${solveCacheHits.toLocaleString()} duplicate-card cache hits; ${elapsedMs} ms\n`);
    }

    const who = turnSeq[ply];
    if (who === 'C' && cutoffRemainingPlies > 0
      && turnSeq.length - ply <= cutoffRemainingPlies) {
      frontierCpuStates++;
      if (frontierSampleTimes.length < profileFrontier) {
        const startedAt = performance.now();
        const sample = frontierProfileCore.solve({
          board: Array.from(board),
          turnSeq,
          ply,
          pHand,
          cHand,
          pMask,
          cMask,
          pScore: 0,
          cScore: 0,
          wantPV: false,
          wantCandidates: false,
          noTimeout: true
        });
        if (sample.status !== 'EXACT' || !sample.bestMove) {
          throw new Error(`Exact frontier solve failed at ply ${ply}: ${sample.status}`);
        }
        frontierSampleTimes.push(performance.now() - startedAt);
        frontierSampleNodes += sample.nodes;
      }
      return;
    }

    if (who === 'C') {
      const cacheKey = `${boardKey}|${canonicalPMask(pMask).toString(36)}|${cMask.toString(36)}`;
      let bestMove = solveCache.get(cacheKey);
      if (bestMove) {
        solveCacheHits++;
      } else {
        const result = core.solve({
          board: Array.from(board),
          turnSeq,
          ply,
          pHand,
          cHand,
          pMask,
          cMask,
          pScore: 0,
          cScore: 0,
          wantPV: false,
          wantCandidates: false,
          noTimeout: true,
          reuseTT: true
        });
        solverCalls++;
        solverNodes += result.nodes;
        if (result.status !== 'EXACT' || !result.bestMove) {
          throw new Error(`Exact CPU solve failed at ply ${ply}: ${result.status}`);
        }
        bestMove = result.bestMove;
        solveCache.set(cacheKey, bestMove);
      }

      const key = policyKey(board, turnSeq, ply, pHandKey, cHandKey, pMask, cMask);
      moves.set(key, bestMove);
      const cell = bestMove.cell;
      board[cell] = cHand[bestMove.cardIdx].color;
      walk(ply + 1, pMask, cMask & ~(1 << bestMove.cardIdx));
      board[cell] = -1;
      return;
    }

    for (let cardIdx = 0; cardIdx < pHand.length; cardIdx++) {
      if (!(pMask & (1 << cardIdx))) continue;
      for (let cell = 0; cell < board.length; cell++) {
        if (board[cell] !== -1) continue;
        board[cell] = pHand[cardIdx].color;
        walk(ply + 1, pMask & ~(1 << cardIdx), cMask);
        board[cell] = -1;
      }
    }
  }

  const initialBoard = Array.from(board);
  walk(0, (1 << pHand.length) - 1, (1 << cHand.length) - 1);
  const elapsedMs = Math.round(performance.now() - startedAt);
  const sortedFrontierTimes = frontierSampleTimes.slice().sort((a, b) => a - b);
  const frontierP95Ms = sortedFrontierTimes.length
    ? Math.round(sortedFrontierTimes[Math.ceil(sortedFrontierTimes.length * 0.95) - 1])
    : 0;
  const strategy = {
    version: 1,
    levelId: level.id,
    levelHash: levelHash(level, initialBoard),
    cutoffRemainingPlies,
    policy: cutoffRemainingPlies
      ? `Exact best CPU move; branch over every legal player card/cell choice; live exact solve at CPU turns with ${cutoffRemainingPlies} or fewer plies remaining.`
      : 'Exact best CPU move; branch over every legal player card/cell choice through the final CPU decision.',
    stats: {
      visitedStates: visited.size,
      cpuDecisions: moves.size,
      solverCalls,
      solveCacheHits,
      solverNodes,
      frontierCpuStates,
      frontierSampleCount: frontierSampleTimes.length,
      frontierSampleP95Ms,
      frontierSampleMaxMs: Math.round(frontierSampleTimes.reduce((max, ms) => Math.max(max, ms), 0)),
      frontierSampleNodes,
      finishedLeaves,
      elapsedMs
    },
    moves: [...moves.entries()].sort(([a], [b]) => a.localeCompare(b))
  };

  const strategyDir = path.join(ROOT, 'strategies');
  fs.mkdirSync(strategyDir, { recursive: true });
  const strategyFile = `${level.id}.json`;
  const strategyPath = path.join(strategyDir, strategyFile);
  fs.writeFileSync(strategyPath, `${JSON.stringify(strategy)}\n`);

  const manifestPath = path.join(strategyDir, 'manifest.json');
  let manifest = { version: 1, entries: {} };
  if (fs.existsSync(manifestPath)) {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (!manifest || manifest.version !== 1 || typeof manifest.entries !== 'object') {
      throw new Error('Invalid strategies/manifest.json');
    }
  }
  manifest.entries[level.id] = {
    levelHash: strategy.levelHash,
    file: `strategies/${strategyFile}`,
    cutoffRemainingPlies,
    ...strategy.stats
  };
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

  const bytes = fs.statSync(strategyPath).size;
  console.log(JSON.stringify({ ...strategy.stats, strategyFile: `strategies/${strategyFile}`, bytes }, null, 2));
}

main();
