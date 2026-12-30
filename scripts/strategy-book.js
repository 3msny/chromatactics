export default function createStrategyBook({ CELLS, levelHash, getActiveLevel }) {
  const strategyLoadPromises = new Map();
  const strategyDiagnostics = new Map();
  let strategyManifestPromise = null;
  let strategyRuntimeStats = null;

  const POLICY_D4 = Array.from({ length: 8 }, (_, sym) => {
    const map = new Uint8Array(CELLS);
    for (let row = 0; row < 6; row++) {
      for (let col = 0; col < 6; col++) {
        const cell = row * 6 + col;
        const coords = [
          [row, col],
          [col, 5 - row],
          [5 - row, 5 - col],
          [5 - col, row],
          [row, 5 - col],
          [5 - row, col],
          [col, row],
          [5 - col, 5 - row]
        ];
        map[cell] = coords[sym][0] * 6 + coords[sym][1];
      }
    }
    return map;
  });
  const POLICY_D4_INVERSE = POLICY_D4.map(map => {
    const inverse = new Uint8Array(CELLS);
    map.forEach((destination, source) => { inverse[destination] = source; });
    return inverse;
  });

  function canonicalPlayerMask(hand, mask) {
    const groups = new Map();
    hand.forEach((card, idx) => {
      const signature = `${card.color}|${card.rule}|${card.value}|${card.targetColor}`;
      if (!groups.has(signature)) groups.set(signature, []);
      groups.get(signature).push(idx);
    });

    let canonical = 0;
    for (const indices of groups.values()) {
      const available = indices.reduce((count, idx) => count + ((mask & (1 << idx)) ? 1 : 0), 0);
      for (let i = 0; i < available; i++) canonical |= 1 << indices[i];
    }
    return canonical;
  }

  function positionPolicyKey(payload) {
    const cardKey = (hand) => hand.map(card => [
      card.color,
      card.rule,
      card.value,
      card.targetColor
    ]);
    const hasAxisSpecificRule = (hand, mask) => hand.some((card, idx) =>
      (mask & (1 << idx)) && (card.rule === 'row_color' || card.rule === 'column_color'));
    const axisSpecific = hasAxisSpecificRule(payload.pHand, payload.pMask | 0)
      || hasAxisSpecificRule(payload.cHand, payload.cMask | 0);
    let canonicalBoard = Array.from(payload.board);
    let transform = 0;
    for (let sym = 1; sym < (axisSpecific ? 1 : 8); sym++) {
      const transformed = Array(CELLS).fill(-1);
      for (let cell = 0; cell < CELLS; cell++) transformed[POLICY_D4[sym][cell]] = payload.board[cell];
      let isBefore = false;
      for (let cell = 0; cell < CELLS; cell++) {
        if (transformed[cell] === canonicalBoard[cell]) continue;
        isBefore = transformed[cell] < canonicalBoard[cell];
        break;
      }
      if (isBefore) {
        canonicalBoard = transformed;
        transform = sym;
      }
    }
    return {
      key: JSON.stringify([
      'strategy-v2',
      canonicalBoard,
      payload.turnSeq,
      payload.ply,
      cardKey(payload.pHand),
      cardKey(payload.cHand),
      canonicalPlayerMask(payload.pHand, payload.pMask | 0),
      payload.cMask | 0
      ]),
      transform
    };
  }

  function renderPrecomputeStatus() {
    if (!getActiveLevel()) return;
    const levelKey = levelHash(getActiveLevel());
    const diagnostic = strategyDiagnostics.get(levelKey);
    const stats = diagnostic?.stats || {};
    const runtime = strategyRuntimeStats?.levelKey === levelKey ? strategyRuntimeStats : null;
    const setValue = (id, value) => {
      document.getElementById(id).textContent = value;
    };

    setValue('strategyStatus', diagnostic?.status || 'Not checked');
    setValue('strategyLevel', getActiveLevel().id);
    setValue('strategyFile', diagnostic?.file
      ? `${diagnostic.file}${Number.isInteger(diagnostic.bytes) ? ` · ${diagnostic.bytes.toLocaleString()} B` : ''}`
      : '—');
    setValue('strategyMoves', Number.isInteger(diagnostic?.movesCount)
      ? diagnostic.movesCount.toLocaleString()
      : '—');
    setValue('strategyCutoff', Number.isInteger(diagnostic?.cutoffRemainingPlies)
      ? (diagnostic.cutoffRemainingPlies > 0 ? `${diagnostic.cutoffRemainingPlies} plies` : 'Disabled')
      : '—');
    setValue('strategyFrontier', Number.isInteger(stats.frontierCpuStates)
      ? stats.frontierCpuStates.toLocaleString()
      : '—');
    setValue('strategySample', stats.frontierSampleCount > 0
      ? `${stats.frontierSampleP95Ms} / ${stats.frontierSampleMaxMs} ms (${stats.frontierSampleCount})`
      : '—');
    setValue('strategyGeneration', Number.isFinite(stats.elapsedMs) ? `${stats.elapsedMs} ms` : '—');
    setValue('strategyRuntime', runtime
      ? `book ${runtime.precomputedMoves} · cutoff ${runtime.cutoffSolves} · fallback ${runtime.fallbackSolves} · last ${runtime.lastSource}`
      : 'No CPU moves yet');
    setValue('strategyLevelHash', levelKey);
    setValue('strategyStatusNote', diagnostic?.message
      || 'Shows the generated artifact and current-level runtime usage; offline precompute process progress is not available in the browser.');
  }

  function updateStrategyDiagnostic(levelKey, diagnostic) {
    strategyDiagnostics.set(levelKey, diagnostic);
    renderPrecomputeStatus();
  }

  async function loadPrecomputedStrategy(level, refresh = false) {
    const levelKey = levelHash(level);
    if (refresh) {
      strategyLoadPromises.delete(levelKey);
      strategyManifestPromise = null;
    }
    let strategyPromise = strategyLoadPromises.get(levelKey);
    if (!strategyPromise) {
      updateStrategyDiagnostic(levelKey, { status: 'Loading', message: 'Fetching the strategy manifest and level policy.' });
      strategyPromise = (async () => {
        try {
          if (!strategyManifestPromise) {
            strategyManifestPromise = fetch('./strategies/manifest.json', { cache: refresh ? 'no-store' : 'default' })
              .then(res => {
                if (!res.ok) throw new Error(`Manifest HTTP ${res.status}`);
                return res.json();
              });
          }
          const manifest = await strategyManifestPromise;
          const entry = manifest?.entries?.[level.id];
          if (!entry) {
            updateStrategyDiagnostic(levelKey, {
              status: 'Not generated',
              message: `No strategy entry exists for ${level.id}.`
            });
            return null;
          }
          if (entry.levelHash !== levelKey) {
            updateStrategyDiagnostic(levelKey, {
              status: 'Stale',
              file: entry.file,
              message: `The saved strategy hash does not match the current ${level.id} definition.`
            });
            return null;
          }

          const response = await fetch(`./${entry.file}`, { cache: refresh ? 'no-store' : 'default' });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const strategy = await response.json();
          if (strategy.version !== 2 || strategy.levelHash !== levelKey || !Array.isArray(strategy.moves)) {
            throw new Error('Precomputed strategy does not match the current level');
          }
          const cutoffRemainingPlies = Number.isInteger(strategy.cutoffRemainingPlies)
            ? strategy.cutoffRemainingPlies
            : 0;
          if (entry.cutoffRemainingPlies !== undefined
            && entry.cutoffRemainingPlies !== cutoffRemainingPlies) {
            throw new Error('Precomputed strategy cutoff does not match its manifest');
          }
          const moves = new Map(strategy.moves.filter(row => Array.isArray(row) && row.length === 2));
          updateStrategyDiagnostic(levelKey, {
            status: 'Loaded',
            file: entry.file,
            bytes: Number.isInteger(entry.bytes) ? entry.bytes : null,
            movesCount: moves.size,
            cutoffRemainingPlies,
            stats: strategy.stats && typeof strategy.stats === 'object' ? strategy.stats : {},
            message: `Loaded ${entry.file}; hash and manifest cutoff match the active level.`
          });
          return {
            moves,
            cutoffRemainingPlies
          };
        } catch (error) {
          updateStrategyDiagnostic(levelKey, {
            status: 'Error',
            message: `Could not load strategy: ${error.message}`
          });
          console.warn(`Could not load precomputed strategy for ${level.id}:`, error);
          return null;
        }
      })();
      strategyLoadPromises.set(levelKey, strategyPromise);
    }
    return strategyPromise;
  }


  function resetRuntime(levelKey) {
    strategyRuntimeStats = {
      levelKey,
      precomputedMoves: 0,
      cutoffSolves: 0,
      fallbackSolves: 0,
      lastSource: '—'
    };
  }

  function recordRuntimeUsage(levelKey, source) {
    if (strategyRuntimeStats?.levelKey !== levelKey) return;
    if (source === 'precomputed') strategyRuntimeStats.precomputedMoves++;
    else if (source === 'cutoff') strategyRuntimeStats.cutoffSolves++;
    else strategyRuntimeStats.fallbackSolves++;
    strategyRuntimeStats.lastSource = source;
    renderPrecomputeStatus();
  }

  function mapStoredMove(move, transform) {
    return { ...move, cell: POLICY_D4_INVERSE[transform][move.cell] };
  }

  return {
    positionPolicyKey,
    renderPrecomputeStatus,
    loadPrecomputedStrategy,
    resetRuntime,
    recordRuntimeUsage,
    mapStoredMove
  };
}
