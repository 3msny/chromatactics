'use strict';

import createSolverCore from './solver-core.js';

function createSolverClient({
  cacheStorageKey,
  cacheLimit = 64,
  workerUrl = './scripts/solver-worker.js',
  createCore = createSolverCore,
  workerFactory = () => new Worker(workerUrl, { type: 'module' }),
  storage = null
} = {}) {
  if (typeof cacheStorageKey !== 'string' || !cacheStorageKey) {
    throw new TypeError('A solver cache storage key is required');
  }
  if (typeof createCore !== 'function') {
    throw new TypeError('A solver core factory is required');
  }

  let solverWorker = null;
  let syncSolver = null;
  let workerReqId = 0;
  const workerPending = new Map();
  const positionSolveCache = new Map();

  function positionSolveKey(payload) {
    const cardKey = hand => hand.map(card => [
      card.color,
      card.rule,
      card.value,
      card.targetColor
    ]);
    return JSON.stringify([
      'solver-v1',
      payload.board,
      payload.turnSeq,
      payload.ply,
      cardKey(payload.pHand),
      cardKey(payload.cHand),
      payload.pMask | 0,
      payload.cMask | 0,
      payload.pScore | 0,
      payload.cScore | 0
    ]);
  }

  function copySolveResult(result) {
    return {
      ...result,
      bestMove: result.bestMove ? { ...result.bestMove } : null,
      pv: result.pv.map(step => ({ ...step })),
      candidates: result.candidates.map(candidate => ({ ...candidate })),
      depthStats: (result.depthStats || []).map(stat => ({ ...stat }))
    };
  }

  function loadPositionSolveCache() {
    try {
      const cacheStorage = storage || globalThis.localStorage;
      const raw = cacheStorage.getItem(cacheStorageKey);
      if (!raw) return;
      const entries = JSON.parse(raw);
      if (!Array.isArray(entries)) throw new Error('Invalid exact-position cache format');
      for (const [key, entry] of entries) {
        if (typeof key !== 'string' || !entry || entry.result?.status !== 'EXACT'
          || !Array.isArray(entry.result.pv) || !Array.isArray(entry.result.candidates)) continue;
        positionSolveCache.set(key, {
          result: copySolveResult(entry.result),
          hasPV: !!entry.hasPV,
          hasCandidates: !!entry.hasCandidates
        });
      }
      while (positionSolveCache.size > cacheLimit) {
        positionSolveCache.delete(positionSolveCache.keys().next().value);
      }
    } catch (error) {
      console.warn('Could not load exact-position cache:', error);
    }
  }

  function persistPositionSolveCache() {
    try {
      const cacheStorage = storage || globalThis.localStorage;
      cacheStorage.setItem(cacheStorageKey, JSON.stringify([...positionSolveCache]));
    } catch (error) {
      console.warn('Could not save exact-position cache:', error);
    }
  }

  function rememberExactSolve(payload, result) {
    if (result.status !== 'EXACT') return;

    const key = positionSolveKey(payload);
    const previous = positionSolveCache.get(key);
    const savedResult = copySolveResult(result);
    const hasPV = payload.wantPV !== false || !!(previous && previous.hasPV);
    const hasCandidates = !!payload.wantCandidates || !!(previous && previous.hasCandidates);

    if (previous && previous.hasPV && payload.wantPV === false) {
      savedResult.pv = previous.result.pv.map(step => ({ ...step }));
    }
    if (previous && previous.hasCandidates && !payload.wantCandidates) {
      savedResult.candidates = previous.result.candidates.map(candidate => ({ ...candidate }));
    }

    positionSolveCache.delete(key);
    positionSolveCache.set(key, { result: savedResult, hasPV, hasCandidates });
    while (positionSolveCache.size > cacheLimit) {
      positionSolveCache.delete(positionSolveCache.keys().next().value);
    }
    persistPositionSolveCache();
  }

  function createWorker() {
    return workerFactory();
  }

  try {
    solverWorker = createWorker();
    solverWorker.onmessage = event => {
      const { id, ok, res, err, progress } = event.data;
      const pending = workerPending.get(id);
      if (!pending) return;
      if (progress) {
        if (pending.onProgress) pending.onProgress(progress);
        return;
      }
      workerPending.delete(id);
      if (ok) pending.resolve(res);
      else pending.reject(new Error(err));
    };
    solverWorker.onerror = event => {
      const error = new Error(event.message || 'Solver worker crashed');
      for (const pending of workerPending.values()) pending.reject(error);
      workerPending.clear();
      solverWorker.terminate();
      solverWorker = null;
    };
  } catch (_) {
    solverWorker = null;
  }

  async function solvePositionAsync(payload, { bypassCache = false, onProgress = null } = {}) {
    const key = positionSolveKey(payload);
    const cached = positionSolveCache.get(key);
    const needsPV = payload.wantPV !== false;
    const needsCandidates = !!payload.wantCandidates;
    if (!bypassCache && cached && cached.result.status === 'EXACT'
      && (!needsPV || cached.hasPV)
      && (!needsCandidates || cached.hasCandidates)) {
      positionSolveCache.delete(key);
      positionSolveCache.set(key, cached);
      return {
        ...copySolveResult(cached.result),
        nodes: 0,
        ttHits: 0,
        elapsedMs: 0,
        cacheHit: true,
        cachedNodes: cached.result.nodes,
        cachedElapsedMs: cached.result.elapsedMs
      };
    }

    let result;
    if (solverWorker) {
      result = await new Promise((resolve, reject) => {
        const id = ++workerReqId;
        workerPending.set(id, { resolve, reject, onProgress });
        solverWorker.postMessage({ id, payload });
      });
    } else {
      if (!syncSolver) syncSolver = createCore();
      result = await new Promise((resolve, reject) => {
        setTimeout(() => {
          try {
            resolve(syncSolver.solve(payload));
          } catch (error) {
            reject(error);
          }
        }, 0);
      });
    }
    rememberExactSolve(payload, result);
    return { ...result, cacheHit: false };
  }

  function startUnboundedSolve(payload, { onProgress = null } = {}) {
    const worker = createWorker();
    let settled = false;
    let rejectRun;
    const cleanup = () => {
      worker.onmessage = null;
      worker.onerror = null;
      worker.terminate();
    };
    const promise = new Promise((resolve, reject) => {
      rejectRun = reject;
      worker.onmessage = event => {
        if (settled) return;
        if (event.data.progress) {
          if (onProgress) onProgress(event.data.progress);
          return;
        }
        settled = true;
        cleanup();
        const { ok, res, err } = event.data;
        if (ok) resolve(res);
        else reject(new Error(err || 'Exact solver failed'));
      };
      worker.onerror = event => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error(event.message || 'Exact solver worker failed'));
      };
      try {
        worker.postMessage({ id: 1, payload: { ...payload, noTimeout: true } });
      } catch (error) {
        settled = true;
        cleanup();
        reject(error);
      }
    });
    return {
      promise,
      cancel: () => {
        if (settled) return;
        settled = true;
        cleanup();
        const error = new Error('Exact verification canceled');
        error.name = 'AbortError';
        rejectRun(error);
      }
    };
  }

  return {
    loadPositionSolveCache,
    rememberExactSolve,
    solvePositionAsync,
    startUnboundedSolve,
    get workerAvailable() {
      return solverWorker !== null;
    }
  };
}

export default createSolverClient;
