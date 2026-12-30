import assert from 'node:assert/strict';
import test from 'node:test';
import createCampaignStore from '../scripts/campaign-store.js';

function createMemoryStorage(initial = {}) {
  const entries = new Map(Object.entries(initial));
  return {
    getItem: key => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, value)
  };
}

function createStore({ state, storage, isDevMode, fetcher }) {
  return createCampaignStore({
    state,
    keys: { campaign: 'campaign', progress: 'progress', solveCache: 'solve-cache' },
    decodeLevel: level => ({ ...level, decoded: true }),
    encodeCampaign: levels => ({ version: 1, levels }),
    defaultCampaignData: { levels: [{ id: 'built-in' }] },
    clone: value => JSON.parse(JSON.stringify(value)),
    solverClient: { loadPositionSolveCache() {} },
    isDevMode,
    storage,
    fetcher
  });
}

test('campaign store selects the source and persists campaign state', async () => {
  const storage = createMemoryStorage({
    campaign: JSON.stringify({ levels: [{ id: 'local' }] }),
    progress: JSON.stringify({ completedIds: ['local'], currentId: 'local' }),
    'solve-cache': JSON.stringify({ local: { val: 4, status: 'EXACT' } })
  });
  const state = {
    campaign: [],
    remoteCampaign: null,
    campaignSource: 'Built-in',
    progress: { completedIds: [], currentId: null },
    solveCache: {}
  };
  const store = createStore({
    state,
    storage,
    isDevMode: () => true,
    fetcher: async () => ({
      ok: true,
      json: async () => ({ levels: [{ id: 'remote' }] })
    })
  });

  await store.loadStorage();
  assert.equal(state.campaign[0].id, 'local');
  assert.equal(state.campaignSource, 'Dev Draft (local)');
  assert.equal(state.remoteCampaign[0].id, 'remote');
  assert.deepEqual(state.progress.completedIds, ['local']);
  assert.deepEqual(state.solveCache.local, { val: 4, status: 'EXACT' });

  state.campaign.push({ id: 'added' });
  store.saveCampaign();
  assert.equal(state.campaignSource, 'Dev Draft (local)');
  assert.deepEqual(JSON.parse(storage.getItem('campaign')).levels, state.campaign);
});
