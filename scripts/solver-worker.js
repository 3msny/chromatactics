'use strict';

importScripts('./solver-core.js');

const core = self.createSolverCore();

self.onmessage = event => {
  const { id, payload } = event.data;
  try {
    const result = core.solve(payload, progress => self.postMessage({ id, progress }));
    self.postMessage({ id, ok: true, res: result });
  } catch (error) {
    self.postMessage({ id, ok: false, err: String(error && error.message || error) });
  }
};
