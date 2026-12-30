'use strict';

import assert from 'node:assert/strict';
import test from 'node:test';
import createSolverClient from '../scripts/solver-client.js';
import createSolverCore from '../scripts/solver-core.js';

const payload = {
  board: Array(36).fill(-1),
  turnSeq: ['P', 'C'],
  ply: 0,
  pHand: [{ color: 0, rule: 'flat', value: 1, targetColor: 0 }],
  cHand: [{ color: 1, rule: 'flat', value: 1, targetColor: 0 }],
  pMask: 1,
  cMask: 1,
  pScore: 0,
  cScore: 0,
  wantPV: true,
  wantCandidates: false,
  timeLimitMs: 1000
};

function createMemoryStorage() {
  const entries = new Map();
  return {
    getItem: key => entries.get(key) || null,
    setItem: (key, value) => entries.set(key, value)
  };
}

test('synchronous fallback propagates solver errors to callers', async () => {
  const client = createSolverClient({
    cacheStorageKey: 'test-solver-cache',
    createCore: () => ({ solve: () => { throw new Error('test solver failure'); } }),
    workerFactory: () => { throw new Error('Worker disabled for test'); },
    storage: createMemoryStorage()
  });

  await assert.rejects(client.solvePositionAsync(payload), /test solver failure/);
});

test('exact results persist and are reused by the position cache', async () => {
  const storage = createMemoryStorage();
  const options = {
    cacheStorageKey: 'test-solver-cache',
    createCore: createSolverCore,
    workerFactory: () => { throw new Error('Worker disabled for test'); },
    storage
  };
  const firstClient = createSolverClient(options);
  const firstResult = await firstClient.solvePositionAsync(payload);

  assert.equal(firstResult.status, 'EXACT');
  assert.equal(firstResult.cacheHit, false);

  const secondClient = createSolverClient(options);
  secondClient.loadPositionSolveCache();
  const cachedResult = await secondClient.solvePositionAsync(payload);

  assert.equal(cachedResult.status, 'EXACT');
  assert.equal(cachedResult.cacheHit, true);
  assert.equal(cachedResult.nodes, 0);
});

test('worker progress events reach the caller before the final result', async () => {
  const core = createSolverCore();
  const client = createSolverClient({
    cacheStorageKey: 'test-solver-cache',
    workerFactory: () => {
      const worker = {
        onmessage: null,
        onerror: null,
        postMessage({ id, payload: request }) {
          setTimeout(() => {
            const result = core.solve(request, progress => {
              worker.onmessage?.({ data: { id, progress } });
            });
            worker.onmessage?.({ data: { id, ok: true, res: result } });
          }, 0);
        },
        terminate() {}
      };
      return worker;
    },
    storage: createMemoryStorage()
  });
  const updates = [];

  const result = await client.solvePositionAsync(
    { ...payload, wantCandidates: true },
    { onProgress: update => updates.push(update) }
  );

  assert.equal(result.status, 'EXACT');
  assert.ok(updates.length > 0);
});

test('default worker factory requests a native module worker', t => {
  const previousWorker = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
  const calls = [];
  globalThis.Worker = class {
    constructor(...args) {
      calls.push(args);
    }

    terminate() {}
  };
  t.after(() => {
    if (previousWorker) Object.defineProperty(globalThis, 'Worker', previousWorker);
    else delete globalThis.Worker;
  });

  const client = createSolverClient({ cacheStorageKey: 'module-worker-test' });

  assert.equal(client.workerAvailable, true);
  assert.deepEqual(calls, [['./scripts/solver-worker.js', { type: 'module' }]]);
});
