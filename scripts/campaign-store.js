export default function createCampaignStore({
  state,
  keys,
  decodeLevel,
  encodeCampaign,
  defaultCampaignData,
  clone,
  solverClient,
  isDevMode,
  storage,
  fetcher = globalThis.fetch
}) {
  async function fetchRemoteLevels() {
    try {
      const response = await fetcher(`./levels.json?t=${Date.now()}`, { cache: 'no-store' });
      if (!response.ok) return null;
      const parsed = await response.json();
      const list = Array.isArray(parsed)
        ? parsed
        : (parsed && Array.isArray(parsed.levels) ? parsed.levels : null);
      if (list && list.length > 0) return list.map((level, index) => decodeLevel(level, index));
    } catch (_) {}
    return null;
  }

  async function loadStorage() {
    try {
      const rawProgress = storage.getItem(keys.progress);
      if (rawProgress) {
        const savedProgress = JSON.parse(rawProgress);
        if (savedProgress && Array.isArray(savedProgress.completedIds)) {
          state.progress = savedProgress;
        }
      }
    } catch (_) {}

    try {
      const rawCache = storage.getItem(keys.solveCache);
      if (rawCache) state.solveCache = JSON.parse(rawCache) || {};
    } catch (_) {}
    solverClient.loadPositionSolveCache();

    let localDraft = null;
    try {
      const rawCampaign = storage.getItem(keys.campaign);
      if (rawCampaign) {
        const parsed = JSON.parse(rawCampaign);
        if (parsed && Array.isArray(parsed.levels) && parsed.levels.length > 0) {
          localDraft = parsed.levels.map((level, index) => decodeLevel(level, index));
        }
      }
    } catch (_) {}

    state.remoteCampaign = await fetchRemoteLevels();

    if (state.remoteCampaign) {
      if (isDevMode() && localDraft) {
        state.campaign = localDraft;
        state.campaignSource = 'Dev Draft (local)';
      } else {
        state.campaign = clone(state.remoteCampaign);
        state.campaignSource = 'levels.json';
      }
    } else if (localDraft) {
      state.campaign = localDraft;
      state.campaignSource = 'Local Draft';
    } else {
      state.campaign = defaultCampaignData.levels.map((level, index) =>
        decodeLevel(level, index)
      );
      state.campaignSource = 'Built-in';
    }
  }

  function saveCampaign() {
    state.campaignSource = 'Dev Draft (local)';
    try {
      storage.setItem(keys.campaign, JSON.stringify(encodeCampaign(state.campaign)));
    } catch (_) {}
  }

  function saveProgress() {
    try {
      storage.setItem(keys.progress, JSON.stringify(state.progress));
    } catch (_) {}
  }

  function saveSolveCache() {
    try {
      storage.setItem(keys.solveCache, JSON.stringify(state.solveCache));
    } catch (_) {}
  }

  return { fetchRemoteLevels, loadStorage, saveCampaign, saveProgress, saveSolveCache };
}
