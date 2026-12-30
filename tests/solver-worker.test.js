import assert from 'node:assert/strict';
import test from 'node:test';

test('module worker returns solver responses through its message handler', async t => {
  const previousSelf = Object.getOwnPropertyDescriptor(globalThis, 'self');
  const responses = [];
  const workerScope = {
    postMessage: response => responses.push(response)
  };
  globalThis.self = workerScope;
  t.after(() => {
    if (previousSelf) Object.defineProperty(globalThis, 'self', previousSelf);
    else delete globalThis.self;
  });

  await import(`../scripts/solver-worker.js?test=${Date.now()}`);
  workerScope.onmessage({
    data: {
      id: 17,
      payload: {
        board: Array(36).fill(-1),
        turnSeq: ['P', 'C'],
        ply: 0,
        pHand: [{ color: 0, rule: 'flat', value: 1, targetColor: 0 }],
        cHand: [{ color: 1, rule: 'flat', value: 1, targetColor: 0 }],
        pMask: 1,
        cMask: 1,
        pScore: 0,
        cScore: 0,
        wantPV: false,
        wantCandidates: false,
        noTimeout: true
      }
    }
  });

  const result = responses.find(response => response.ok);
  assert.equal(result.id, 17);
  assert.equal(result.res.status, 'EXACT');
});
