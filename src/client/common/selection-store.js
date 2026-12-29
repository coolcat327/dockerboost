async function fetchSources() {
  const response = await fetch('/api/sources');
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    throw new Error('无法读取镜像源');
  }
  return response.json();
}

export async function fetchPlatforms(url, { refresh, signal }) {
  const response = await fetch(url, { signal, ...(refresh && { cache: 'no-store' }) });
  return {
    ok: response.ok,
    manifest: await response.json(),
    fallback: response.headers.get('x-dockerboost-fallback') === '1',
    source: response.headers.get('x-dockerboost-source')
  };
}

function lifetime(url, result) {
  if (result.fallback) return 30_000;
  const image = new URLSearchParams(url.split('?')[1]).get('image') || '';
  if (image.includes('@')) return 1_800_000;
  const name = image.slice(image.lastIndexOf('/') + 1);
  return !name.includes(':') || name.endsWith(':latest') ? 60_000 : 300_000;
}

// Single-image panels cache their current result. Batch rows only share pending
// requests, so removing a queue never leaves a catalog of manifests in memory.
function createPlatformLookup({ batch = false } = {}) {
  const requests = new Map();
  const waiting = new Set();
  const limit = batch ? 5 : Infinity;
  let active = 0;

  async function run(url, signal, refresh) {
    if (active < limit) active++;
    else await new Promise((resolve, reject) => {
      const start = () => { signal.removeEventListener('abort', cancel); resolve(); };
      const cancel = () => { waiting.delete(start); reject(signal.reason); };
      waiting.add(start);
      signal.addEventListener('abort', cancel, { once: true });
    });
    try {
      signal.throwIfAborted();
      return await fetchPlatforms(url, { signal, refresh });
    } finally {
      const next = waiting.values().next().value;
      if (next) { waiting.delete(next); next(); }
      else active--;
    }
  }

  function start(url, refresh) {
    const controller = new AbortController();
    const promise = run(url, controller.signal, refresh);
    const lookup = { controller, promise, refresh, pending: true, consumers: 0 };
    requests.set(url, lookup);
    const finish = cache => {
      lookup.pending = false;
      if ((batch || !cache) && requests.get(url) === lookup) requests.delete(url);
    };
    promise.then(value => {
      if (!batch && value.ok) lookup.expires = Date.now() + lifetime(url, value);
      finish(value.ok);
    }, () => finish(false));
    return lookup;
  }

  function get(url, { signal, refresh = false } = {}) {
    if (signal?.aborted) return Promise.reject(signal.reason);
    let lookup = requests.get(url);
    if (!lookup || lookup.expires <= Date.now() || lookup.controller.signal.aborted || (refresh && !(lookup.pending && lookup.refresh))) {
      lookup = start(url, refresh);
    }
    if (!lookup.pending) return lookup.promise;
    lookup.consumers++;
    if (!signal) return lookup.promise;
    return new Promise((resolve, reject) => {
      const leave = () => {
        reject(signal.reason);
        if (--lookup.consumers === 0 && lookup.pending) lookup.controller.abort();
      };
      signal.addEventListener('abort', leave, { once: true });
      lookup.promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', leave));
    });
  }
  return { get, clear: () => requests.clear() };
}

// Shares user choices. Each tab still resolves its own source and available platforms.
export function createSelectionStore() {
  let state = { image: '', source: 'auto', platform: '', platformIntent: '' };
  const platforms = createPlatformLookup();
  let sourcesLookup;
  const listeners = new Set();
  return {
    snapshot: () => ({ ...state }),
    lookupSources() {
      if (sourcesLookup) return sourcesLookup;
      const promise = fetchSources();
      sourcesLookup = promise;
      promise.catch(() => {
        if (sourcesLookup === promise) sourcesLookup = undefined;
      });
      return promise;
    },
    lookupPlatforms: platforms.get,
    lookupBatchPlatforms: createPlatformLookup({ batch: true }).get,
    update(patch, origin) {
      const next = { ...state, ...patch };
      if (next.image === state.image && next.source === state.source && next.platform === state.platform && next.platformIntent === state.platformIntent) return;
      if (next.image !== state.image || next.source !== state.source) platforms.clear();
      state = next;
      listeners.forEach((listener) => listener({ ...state }, origin));
    },
    refresh() {
      platforms.clear();
      if (state.platform && !state.platformIntent) state = { ...state, platformIntent: state.platform };
      return Promise.all([...listeners].map(listener => listener({ ...state }, undefined, true)));
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }
  };
}
