import test from 'node:test';
import assert from 'node:assert/strict';
import { createImageSelection, resolvePlatforms } from '../src/client/common/image-selection.js';
import { restoreSharedState } from '../src/client/common/share-link.js';
import { createSelectionStore } from '../src/client/common/selection-store.js';

class Control {
  constructor(value = '') {
    this.value = value;
    this.options = [];
    this.disabled = false;
    this.listeners = new Map();
  }
  replaceChildren(...options) {
    this.options = options;
    this.value = options[0]?.value || '';
  }
  addEventListener(name, listener) { this.listeners.set(name, listener); }
}

function panel() {
  const image = new Control();
  const source = new Control('auto');
  const architecture = new Control();
  const controls = new Map([
    ['.image-fields input', image],
    ['.source-fields select', source],
    ['.architecture-fields select', architecture]
  ]);
  return { image, source, architecture, querySelector: (selector) => controls.get(selector) };
}

test('pasted platform is retained and an unsupported choice is not silently changed', async t => {
  const original = { Option: globalThis.Option, fetch: globalThis.fetch, window: globalThis.window };
  t.after(() => Object.assign(globalThis, original));
  globalThis.Option = class { constructor(textContent, value) { this.textContent = textContent; this.value = value; } };
  globalThis.window = { location: { host: 'proxy.test' } };
  globalThis.fetch = async url => url === '/api/sources'
    ? { ok: true, json: async () => ({ sources: [{ host: 'mirror.gcr.io', label: 'Docker Hub' }] }) }
    : { ok: true, headers: { get: () => 'mirror.gcr.io' }, json: async () => ({ platforms: ['linux/amd64', 'linux/arm64/v8'] }) };
  const store = createSelectionStore(), controls = panel();
  const locale = () => ({ waitingPlatforms: 'Waiting', loadingPlatforms: 'Loading', noPlatforms: 'None', unsupportedPlatforms: 'Unsupported' });
  const selection = createImageSelection({ panel: controls, locale, messages: () => ({ automatic: 'Auto' }), flash() {}, store });
  selection.init(); await new Promise(setImmediate);
  const paste = command => controls.image.listeners.get('paste')({ clipboardData: { getData: () => command }, preventDefault() {} });
  paste('docker pull --platform linux/arm64 nginx');
  await new Promise(resolve => setTimeout(resolve, 1050));
  assert.equal(selection.current().platform, 'linux/arm64/v8');
  assert.equal(store.snapshot().platform, 'linux/arm64/v8');
  paste('docker pull --platform linux/arm/v7 nginx');
  await new Promise(resolve => setTimeout(resolve, 1050));
  assert.equal(selection.current().platform, '');
  assert.equal(selection.current().platformStatus, 'unsupportedPlatforms');
  assert.equal(controls.architecture.disabled, false);
  assert.equal(controls.architecture.options[0].textContent, 'Unsupported');
  controls.architecture.value = 'linux/amd64'; controls.architecture.listeners.get('change')();
  assert.equal(selection.current().platform, 'linux/amd64');
  assert.equal(selection.current().platformStatus, '');
  selection.dispose();
});

test('a same-image paste immediately invalidates the other tab when the platform is unsupported', async t => {
  const original = { Option: globalThis.Option, fetch: globalThis.fetch, window: globalThis.window };
  t.after(() => Object.assign(globalThis, original));
  globalThis.Option = class { constructor(textContent, value) { this.textContent = textContent; this.value = value; } };
  globalThis.window = { location: { host: 'proxy.test' } };
  globalThis.fetch = async url => url === '/api/sources'
    ? { ok: true, json: async () => ({ sources: [{ host: 'mirror.gcr.io', label: 'Docker Hub' }] }) }
    : { ok: true, headers: { get: () => 'mirror.gcr.io' }, json: async () => ({ platforms: ['linux/amd64'] }) };
  const store = createSelectionStore(); store.update({ image: 'nginx', source: 'auto' });
  const first = panel(), second = panel();
  const options = { locale: () => ({ waitingPlatforms: 'Waiting', loadingPlatforms: 'Loading', noPlatforms: 'None', unsupportedPlatforms: 'Unsupported' }), messages: () => ({ automatic: 'Auto' }), flash() {}, store };
  const a = createImageSelection({ panel: first, ...options }), b = createImageSelection({ panel: second, ...options });
  let notifications = 0; b.onPlatformChange(() => { notifications++; });
  a.init(); b.init(); await new Promise(setImmediate);
  assert.equal(b.current().platform, '');
  assert.equal(b.current().platformStatus, 'choosePlatform');
  assert.equal(second.architecture.disabled, false);
  first.architecture.value = 'linux/amd64';
  first.architecture.listeners.get('change')();
  assert.equal(b.current().platform, 'linux/amd64');
  notifications = 0;
  first.image.listeners.get('paste')({ clipboardData: { getData: () => 'docker pull --platform linux/arm64 nginx' }, preventDefault() {} });
  assert.equal(b.current().platform, '');
  assert.equal(b.current().platformStatus, 'unsupportedPlatforms');
  assert.equal(notifications, 1);
  second.architecture.value = 'linux/amd64'; second.architecture.listeners.get('change')();
  assert.equal(b.current().platform, 'linux/amd64');
  assert.equal(store.snapshot().platformIntent, '');
  a.dispose(); b.dispose();
});

test('an explicitly shared unsupported platform stays unselected until the user chooses', async t => {
  const original = { Option: globalThis.Option, fetch: globalThis.fetch, window: globalThis.window };
  t.after(() => Object.assign(globalThis, original));
  globalThis.Option = class { constructor(textContent, value) { this.textContent = textContent; this.value = value; } };
  globalThis.window = { location: { host: 'proxy.test' } };
  globalThis.fetch = async url => url === '/api/sources'
    ? { ok: true, json: async () => ({ sources: [{ host: 'mirror.gcr.io', label: 'Docker Hub' }] }) }
    : { ok: true, headers: { get: () => 'mirror.gcr.io' }, json: async () => ({ platforms: ['linux/amd64'] }) };
  const store = createSelectionStore();
  store.update({ image: 'nginx', platform: 'linux/arm64/v8', platformIntent: 'linux/arm64/v8' });
  const controls = panel();
  const selection = createImageSelection({ panel: controls, locale: () => ({ waitingPlatforms: 'Waiting', loadingPlatforms: 'Loading', noPlatforms: 'None', unsupportedPlatforms: 'Unsupported' }), messages: () => ({ automatic: 'Auto' }), flash() {}, store });
  selection.init(); await new Promise(setImmediate);
  assert.equal(selection.current().platform, '');
  assert.equal(selection.current().platformStatus, 'unsupportedPlatforms');
  assert.equal(store.snapshot().platform, 'linux/arm64/v8');
  controls.architecture.value = 'linux/amd64'; controls.architecture.listeners.get('change')();
  assert.equal(store.snapshot().platformIntent, '');
  assert.equal(store.snapshot().platform, 'linux/amd64');
  selection.dispose();
});

test('failed platform lookup remains distinct from no platforms when the language changes', async t => {
  const original = { Option: globalThis.Option, fetch: globalThis.fetch, window: globalThis.window };
  t.after(() => Object.assign(globalThis, original));
  globalThis.Option = class { constructor(textContent, value) { this.textContent = textContent; this.value = value; } };
  globalThis.window = { location: { host: 'proxy.test' } };
  globalThis.fetch = async url => url === '/api/sources'
    ? { ok: true, json: async () => ({ sources: [{ host: 'mirror.gcr.io', label: 'Docker Hub' }] }) }
    : { ok: false, headers: { get: () => 'mirror.gcr.io' }, json: async () => ({ error: 'unavailable' }) };
  let lang = { waitingPlatforms: 'Waiting', loadingPlatforms: 'Loading', noPlatforms: 'None', failedPlatforms: 'Failed' };
  const controls = panel();
  const selection = createImageSelection({ panel: controls, locale: () => lang, messages: () => ({ automatic: 'Auto' }), flash() {} });
  selection.init();
  await new Promise(setImmediate);
  controls.image.value = 'nginx';
  controls.source.listeners.get('change')();
  await new Promise(setImmediate);
  assert.equal(controls.architecture.options[0].textContent, 'Failed');
  lang = { waitingPlatforms: '等待', loadingPlatforms: '加载中', noPlatforms: '无架构', failedPlatforms: '查询失败' };
  selection.setLanguage();
  assert.equal(controls.architecture.options[0].textContent, '查询失败');
  assert.equal(controls.architecture.disabled, true);
  selection.dispose();
});

test('composition waits for confirmation before sharing or querying an image', async () => {
  const original = { Option: globalThis.Option, fetch: globalThis.fetch, window: globalThis.window };
  globalThis.Option = class { constructor(textContent, value) { this.textContent = textContent; this.value = value; } };
  globalThis.window = { location: { host: 'proxy.test' } };
  const requests = [];
  globalThis.fetch = async url => {
    if (url === '/api/sources') return { ok: true, json: async () => ({ sources: [{ host: 'mirror.gcr.io', label: 'Docker Hub' }] }) };
    requests.push(url);
    return { ok: true, headers: { get: () => 'mirror.gcr.io' }, json: async () => ({ platforms: ['linux/amd64'] }) };
  };
  const store = createSelectionStore();
  const options = { locale: () => ({ waitingPlatforms: 'Waiting', loadingPlatforms: 'Loading', noPlatforms: 'None' }), messages: () => ({ automatic: 'Auto' }), flash: () => {}, store };
  const first = panel(), second = panel();
  const firstSelection = createImageSelection({ panel: first, ...options });
  const secondSelection = createImageSelection({ panel: second, ...options });
  try {
    firstSelection.init(); secondSelection.init();
    await new Promise(setImmediate);
    first.image.listeners.get('compositionstart')();
    first.image.value = 'ngin';
    first.image.listeners.get('input')();
    await new Promise(resolve => setTimeout(resolve, 1050));
    assert.equal(requests.length, 0);
    assert.equal(second.image.value, '');
    first.image.value = 'nginx:latest';
    first.image.listeners.get('compositionend')();
    assert.equal(second.image.value, 'nginx:latest');
    await new Promise(resolve => setTimeout(resolve, 1050));
    assert.equal(requests.length, 1);
    assert.equal(new URL(requests[0], 'https://proxy.test').searchParams.get('image'), 'nginx:latest');
  } finally {
    firstSelection.dispose(); secondSelection.dispose();
    Object.assign(globalThis, original);
  }
});

test('shared image waits one second after typing and sends one platform request', async () => {
  const original = { Option: globalThis.Option, fetch: globalThis.fetch, window: globalThis.window };
  globalThis.Option = class { constructor(textContent, value) { this.textContent = textContent; this.value = value; } };
  globalThis.window = { location: { host: 'proxy.test' } };
  const requests = [];
  let sourcesRequests = 0;
  globalThis.fetch = async (url) => {
    if (url === '/api/sources') {
      sourcesRequests++;
      return { ok: true, json: async () => ({ sources: [{ host: 'mirror.gcr.io', label: 'Docker Hub' }] }) };
    }
    requests.push(url);
    return { ok: true, headers: { get: () => 'mirror.gcr.io' }, json: async () => ({ platforms: ['linux/amd64'] }) };
  };
  try {
    const store = createSelectionStore();
    const options = { locale: () => ({ waitingPlatforms: 'Waiting', loadingPlatforms: 'Loading', noPlatforms: 'None' }),
      messages: () => ({ automatic: 'Auto' }), flash: () => {}, store };
    const firstPanel = panel();
    const secondPanel = panel();
    createImageSelection({ panel: firstPanel, ...options }).init();
    createImageSelection({ panel: secondPanel, ...options }).init();
    await new Promise(setImmediate);
    assert.equal(sourcesRequests, 1, 'both panels share one source catalog request');
    assert.equal(firstPanel.source.options.some(option => option.value === 'mirror.gcr.io'), true);
    assert.equal(secondPanel.source.options.some(option => option.value === 'mirror.gcr.io'), true);

    firstPanel.image.value = 'golang:ti';
    firstPanel.image.listeners.get('input')();
    await new Promise((resolve) => setTimeout(resolve, 400));
    firstPanel.image.value = 'golang:tip';
    firstPanel.image.listeners.get('input')();
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.equal(requests.length, 0);
    await new Promise((resolve) => setTimeout(resolve, 600));
    assert.equal(requests.length, 1);
    assert.equal(new URL(requests[0], 'https://proxy.test').searchParams.get('image'), 'golang:tip');
  } finally { Object.assign(globalThis, original); }
});

test('image selection state and requests belong to each tab', async () => {
  const original = { Option: globalThis.Option, fetch: globalThis.fetch, window: globalThis.window };
  globalThis.Option = class { constructor(textContent, value) { this.textContent = textContent; this.value = value; } };
  globalThis.window = { location: { host: 'proxy.test' } };
  globalThis.fetch = async (url) => {
    if (url === '/api/sources') return { ok: true, json: async () => ({ sources: [
      { host: 'mirror.gcr.io', label: 'Docker Hub' }, { host: 'ghcr.io', label: 'GitHub' }
    ] }) };
    const selected = new URL(url, 'https://proxy.test').searchParams.get('source');
    return {
      ok: true,
      headers: { get: () => selected === 'auto' ? 'mirror.gcr.io' : selected },
      json: async () => ({ platforms: ['linux/amd64'] })
    };
  };
  try {
    const firstPanel = panel();
    const secondPanel = panel();
    const common = { waitingPlatforms: 'Waiting', loadingPlatforms: 'Loading', noPlatforms: 'None' };
    const options = { locale: () => common, messages: () => ({ automatic: 'Auto' }), flash: () => {} };
    let firstReady = 0;
    let secondReady = 0;
    const first = createImageSelection({ panel: firstPanel, ...options, onReady: () => { firstReady++; } });
    const second = createImageSelection({ panel: secondPanel, ...options, onReady: () => { secondReady++; } });
    first.init();
    second.init();
    await new Promise(setImmediate);

    firstPanel.image.value = 'nginx:latest';
    await firstPanel.image.listeners.get('input')();
    await new Promise((resolve) => setTimeout(resolve, 1050));
    assert.equal(first.current().platform, '');
    assert.equal(first.current().resolvedSource, 'mirror.gcr.io');
    assert.equal(firstPanel.source.options[0].textContent, 'mirror.gcr.io');
    assert.equal(firstPanel.source.value, 'auto');
    assert.equal(second.current().image, '');
    assert.equal(secondPanel.architecture.disabled, true);
    assert.equal(firstReady, 1);
    assert.equal(secondReady, 0);

    firstPanel.source.value = 'ghcr.io';
    firstPanel.image.value = 'owner/image:1';
    firstPanel.source.listeners.get('change')();
    await new Promise(setImmediate);
    assert.equal(first.current().resolvedSource, 'ghcr.io');
    assert.equal(secondPanel.source.value, 'auto');
    assert.equal(second.current().resolvedSource, undefined, 'an idle panel has no resolved registry');
    assert.equal(secondReady, 0);
  } finally {
    Object.assign(globalThis, original);
  }
});

test('a selection group shares image, source, and platform choices', async () => {
  const original = { Option: globalThis.Option, fetch: globalThis.fetch, window: globalThis.window };
  globalThis.Option = class { constructor(textContent, value) { this.textContent = textContent; this.value = value; } };
  globalThis.window = { location: { host: 'proxy.test' } };
  globalThis.fetch = async (url) => {
    if (url === '/api/sources') return { ok: true, json: async () => ({ sources: [
      { host: 'mirror.gcr.io', label: 'Docker Hub' }
    ] }) };
    const requestedImage = new URL(url, 'https://proxy.test').searchParams.get('image');
    return {
      ok: true,
      headers: { get: () => 'mirror.gcr.io' },
      json: async () => ({ platforms: requestedImage === 'alpine:3' ? ['linux/amd64'] : ['linux/amd64', 'linux/arm64'] })
    };
  };
  try {
    const group = createSelectionStore();
    const common = { waitingPlatforms: 'Waiting', loadingPlatforms: 'Loading', noPlatforms: 'None' };
    const options = { locale: () => common, messages: () => ({ automatic: 'Auto' }), flash: () => {} };
    const pullPanel = panel();
    const downloadPanel = panel();
    const separatePanel = panel();
    let pullPlatformChanges = 0;
    let downloadPlatformChanges = 0;
    const pull = createImageSelection({ panel: pullPanel, ...options, store: group });
    const download = createImageSelection({ panel: downloadPanel, ...options, store: group });
    const separate = createImageSelection({ panel: separatePanel, ...options });
    pull.init();
    download.init();
    separate.init();
    pull.onPlatformChange(() => { pullPlatformChanges++; });
    download.onPlatformChange(() => { downloadPlatformChanges++; });
    await new Promise(setImmediate);

    pullPanel.image.value = 'nginx:latest';
    pullPanel.image.listeners.get('input')();
    assert.equal(download.current().image, 'nginx:latest');
    assert.equal(separate.current().image, '');
    assert.equal(downloadPanel.architecture.disabled, true);
    await new Promise((resolve) => setTimeout(resolve, 1050));
    assert.equal(pull.current().platform, '');
    assert.equal(download.current().platform, '');

    pullPanel.source.value = 'mirror.gcr.io';
    pullPanel.source.listeners.get('change')();
    assert.equal(downloadPanel.source.value, 'mirror.gcr.io');
    assert.equal(separatePanel.source.value, 'auto');
    await new Promise((resolve) => setTimeout(resolve, 1050));
    assert.equal(download.current().platform, '');
    pullPanel.architecture.value = 'linux/arm64';
    pullPanel.architecture.listeners.get('change')();
    assert.equal(download.current().platform, 'linux/arm64');
    assert.equal(group.snapshot().platform, 'linux/arm64');
    assert.equal(pullPlatformChanges, 1);
    assert.equal(downloadPlatformChanges, 1);
    downloadPanel.architecture.value = 'linux/amd64';
    downloadPanel.architecture.listeners.get('change')();
    assert.equal(pull.current().platform, 'linux/amd64');
    assert.equal(pullPlatformChanges, 2);
    assert.equal(downloadPlatformChanges, 2);
    downloadPanel.architecture.value = 'linux/arm64';
    downloadPanel.architecture.listeners.get('change')();
    downloadPanel.image.value = 'alpine:3';
    downloadPanel.image.listeners.get('input')();
    assert.equal(pull.current().image, 'alpine:3');
    await new Promise((resolve) => setTimeout(resolve, 1050));
    assert.equal(pull.current().platform, '');
    assert.equal(download.current().platform, '');
    assert.equal(group.snapshot().platform, '');
  } finally {
    Object.assign(globalThis, original);
  }
});

test('a pending platform lookup applies the latest shared choice', async () => {
  const original = { Option: globalThis.Option, fetch: globalThis.fetch, window: globalThis.window };
  globalThis.Option = class { constructor(textContent, value) { this.textContent = textContent; this.value = value; } };
  globalThis.window = { location: { host: 'proxy.test' } };
  let resolveLookup;
  let platformRequests = 0;
  const platformResponse = () => ({
    ok: true,
    headers: { get: () => 'mirror.gcr.io' },
    json: async () => ({ platforms: ['linux/amd64', 'linux/arm64'] })
  });
  globalThis.fetch = async (url) => {
    if (url === '/api/sources') return { ok: true, json: async () => ({ sources: [{ host: 'mirror.gcr.io', label: 'Docker Hub' }] }) };
    platformRequests++;
    if (platformRequests === 1) return new Promise((resolve) => { resolveLookup = resolve; });
    return platformResponse();
  };
  try {
    const group = createSelectionStore();
    const common = { waitingPlatforms: 'Waiting', loadingPlatforms: 'Loading', noPlatforms: 'None' };
    const options = { locale: () => common, messages: () => ({ automatic: 'Auto' }), flash: () => {}, store: group };
    const pullPanel = panel();
    const downloadPanel = panel();
    const pull = createImageSelection({ panel: pullPanel, ...options });
    const download = createImageSelection({ panel: downloadPanel, ...options });
    pull.init();
    download.init();
    await new Promise(setImmediate);

    pullPanel.image.value = 'nginx:latest';
    pullPanel.image.listeners.get('input')();
    await new Promise((resolve) => setTimeout(resolve, 1050));
    assert.equal(platformRequests, 1);
    assert.equal(pullPanel.architecture.disabled, true);
    assert.equal(downloadPanel.architecture.disabled, true);
    group.update({ platform: 'linux/arm64' });
    resolveLookup(platformResponse());
    await new Promise(setImmediate);
    assert.equal(pull.current().platform, 'linux/arm64');
    assert.equal(download.current().platform, 'linux/arm64');
  } finally {
    Object.assign(globalThis, original);
  }
});

test('initial shared state restores a nondefault source and platform after async loading', async () => {
  const original = { Option: globalThis.Option, fetch: globalThis.fetch, window: globalThis.window };
  globalThis.Option = class { constructor(textContent, value) { this.textContent = textContent; this.value = value; } };
  globalThis.window = { location: { host: 'proxy.test' } };
  let requestedSource;
  globalThis.fetch = async (url) => {
    if (url === '/api/sources') return { ok: true, json: async () => ({ sources: [
      { host: 'mirror.gcr.io', label: 'Docker Hub' }, { host: 'ghcr.io', label: 'GitHub' }
    ] }) };
    requestedSource = new URL(url, 'https://proxy.test').searchParams.get('source');
    return { ok: true, headers: { get: () => 'ghcr.io' }, json: async () => ({ platforms: ['linux/amd64', 'linux/arm64/v8'] }) };
  };
  try {
    const store = createSelectionStore();
    store.update({ image: 'owner/image:latest', source: 'ghcr.io', platform: 'linux/arm64/v8' });
    const panelState = panel();
    const selection = createImageSelection({ panel: panelState,
      locale: () => ({ waitingPlatforms: 'Waiting', loadingPlatforms: 'Loading', noPlatforms: 'None' }),
      messages: () => ({ automatic: 'Auto' }), flash: () => {}, store
    });
    selection.init();
    await new Promise(setImmediate);
    await new Promise(setImmediate);
    assert.equal(requestedSource, 'ghcr.io');
    assert.equal(selection.current().image, 'owner/image:latest');
    assert.equal(selection.current().source, 'ghcr.io');
    assert.equal(selection.current().platform, 'linux/arm64/v8');
  } finally { Object.assign(globalThis, original); }
});

test('shared docker pull commands resolve the image and synchronize its normalized value', async t => {
  const original = { Option: globalThis.Option, fetch: globalThis.fetch, window: globalThis.window };
  t.after(() => Object.assign(globalThis, original));
  globalThis.Option = class { constructor(textContent, value) { this.textContent = textContent; this.value = value; } };
  globalThis.window = { location: { host: 'proxy.test' } };
  const requests = [];
  globalThis.fetch = async url => {
    if (url === '/api/sources') return { ok: true, json: async () => ({ sources: [{ host: 'mirror.gcr.io', label: 'Docker Hub' }] }) };
    requests.push(url);
    return { ok: true, headers: { get: () => 'mirror.gcr.io' }, json: async () => ({ platforms: ['linux/amd64', 'linux/arm64/v8'] }) };
  };
  const store = createSelectionStore();
  const shared = restoreSharedState('#pull?image=docker%20pull%20--platform%20linux/arm64%20nginx:latest&source=auto&platform=');
  store.update({ ...shared, platformIntent: shared.platform });
  const controls = panel();
  const selection = createImageSelection({ panel: controls, locale: () => ({ waitingPlatforms: 'Waiting', loadingPlatforms: 'Loading', noPlatforms: 'None' }), messages: () => ({ automatic: 'Auto' }), flash() {}, store });
  selection.init();
  await new Promise(setImmediate);
  assert.equal(controls.image.value, 'nginx:latest');
  assert.equal(store.snapshot().image, 'nginx:latest');
  assert.equal(new URL(requests[0], 'https://proxy.test').searchParams.get('image'), 'nginx:latest');
  assert.equal(selection.current().platform, 'linux/arm64/v8');
  selection.dispose();
});


test('source catalog shares pending and successful requests and retries after failure', async t => {
  let calls = 0, resolveResponse;
  t.mock.method(globalThis, 'fetch', () => {
    calls++;
    return new Promise(resolve => { resolveResponse = resolve; });
  });
  const store = createSelectionStore();
  const first = store.lookupSources();
  assert.equal(store.lookupSources(), first);
  assert.equal(calls, 1);
  const failure = assert.rejects(first, /无法读取镜像源/);
  resolveResponse(Response.json({ error: 'Unavailable' }, { status: 503 }));
  await failure;
  const retry = store.lookupSources();
  assert.equal(calls, 2);
  const data = { sources: [{ host: 'mirror.gcr.io', label: 'Docker Hub' }] };
  resolveResponse(Response.json(data));
  assert.deepEqual(await retry, data);
  store.update({ image: 'nginx:latest', source: 'mirror.gcr.io' });
  assert.equal(store.lookupSources(), retry, 'choice changes retain the source catalog');
  assert.equal(calls, 2);
});

test('image selection retries source loading and disposal ignores pending resolution', async () => {
  const original = { Option: globalThis.Option, fetch: globalThis.fetch, window: globalThis.window };
  globalThis.Option = class { constructor(textContent, value) { this.textContent = textContent; this.value = value; } };
  globalThis.window = { location: { host: 'proxy.test' } };
  let catalogCalls = 0, ready = 0, release, platformSignal;
  globalThis.fetch = async (url, options) => {
    if (url === '/api/sources') {
      if (++catalogCalls === 1) throw new Error('offline');
      return { ok: true, json: async () => ({ sources: [{ host: 'mirror.gcr.io', label: 'Docker Hub' }] }) };
    }
    platformSignal = options.signal;
    return new Promise(resolve => { release = () => resolve({ ok: true, headers: { get: () => 'mirror.gcr.io' }, json: async () => ({ platforms: ['linux/amd64'] }) }); });
  };
  try {
    const store = createSelectionStore(); store.update({ image: 'nginx:latest' });
    const controls = panel();
    const selection = createImageSelection({ panel: controls, store,
      locale: () => ({ waitingPlatforms: 'Waiting', loadingPlatforms: 'Loading', noPlatforms: 'None' }),
      messages: () => ({ automatic: 'Auto' }), flash: () => {}, onReady: () => ready++ });
    selection.init(); await new Promise(setImmediate);
    assert.equal(catalogCalls, 1);
    const pending = selection.recheck(); await new Promise(setImmediate);
    assert.equal(catalogCalls, 2);
    assert.equal(typeof release, 'function');
    selection.dispose();
    assert.ok(platformSignal.aborted);
    release(); await pending;
    assert.equal(ready, 0, 'removed queue jobs cannot become ready or auto-start');
  } finally { Object.assign(globalThis, original); }
});

test('reparsing refetches platforms after success or failure while preserving catalog and platform choice', async t => {
  const original = { Option: globalThis.Option, window: globalThis.window };
  t.after(() => Object.assign(globalThis, original));
  globalThis.Option = class { constructor(textContent, value) { this.textContent = textContent; this.value = value; } };
  globalThis.window = { location: { host: 'proxy.test' } };
  let catalogs = 0, ready = 0, failed = 0;
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url === '/api/sources') {
      catalogs++;
      return Response.json({ sources: [{ host: 'mirror.gcr.io', label: 'Docker Hub' }] });
    }
    requests.push({ url, options });
    if (requests.length === 2) return Response.json({ error: 'temporarily unavailable' }, { status: 503 });
    return Response.json({ platforms: requests.length === 1 ? ['linux/amd64', 'linux/arm64/v8'] : ['linux/arm64/v8', 'linux/arm64/v9'] },
      { headers: { 'x-dockerboost-source': 'mirror.gcr.io' } });
  });
  const store = createSelectionStore();
  store.update({ image: 'nginx:latest', platform: 'linux/arm64/v8' });
  const controls = panel();
  const selection = createImageSelection({ panel: controls, store,
    locale: () => ({ waitingPlatforms: 'Waiting', loadingPlatforms: 'Loading', noPlatforms: 'None' }),
    messages: () => ({ automatic: 'Auto' }), flash: () => {}, onReady: () => ready++, onError: () => failed++ });
  t.after(() => selection.dispose());
  selection.init(); await new Promise(setImmediate);
  assert.equal(ready, 1);
  assert.equal(controls.architecture.value, 'linux/arm64/v8');
  await selection.recheck(); await new Promise(setImmediate);
  assert.equal(failed, 1, 'manual refresh must not reuse the successful platform response');
  await selection.recheck(); await new Promise(setImmediate);
  assert.equal(ready, 2, 'another refresh recovers from an HTTP failure');
  assert.equal(catalogs, 1, 'all attempts retain the shared source catalog');
  assert.equal(requests.length, 3);
  assert.ok(requests.every(request => request.url === requests[0].url));
  assert.ok(requests.slice(1).every(request => request.options.cache === 'no-store'));
  assert.deepEqual(controls.architecture.options.map(option => option.value), ['linux/arm64/v8', 'linux/arm64/v9']);
  assert.equal(controls.architecture.value, 'linux/arm64/v8');
});


test('platform lookup shares in-flight requests but retries HTTP failures without evicting newer results', async t => {
  const pending = [];
  t.mock.method(globalThis, 'fetch', () => new Promise(resolve => pending.push(resolve)));
  const store = createSelectionStore();
  const first = store.lookupPlatforms('/api/platforms?image=nginx');
  assert.equal(store.lookupPlatforms('/api/platforms?image=nginx'), first);
  pending[0](Response.json({ error: 'Unavailable' }, { status: 503 }));
  assert.equal((await first).ok, false);
  const retry = store.lookupPlatforms('/api/platforms?image=nginx');
  assert.equal(pending.length, 2);
  const newer = store.lookupPlatforms('/api/platforms?image=nginx', { refresh: true });
  pending[2](Response.json({ platforms: ['linux/amd64'] }));
  assert.equal((await newer).ok, true);
  pending[1](Response.json({ error: 'Unavailable' }, { status: 503 }));
  assert.equal((await retry).ok, false);
  assert.equal(store.lookupPlatforms('/api/platforms?image=nginx'), newer);
});

test('shared lookups abort only after their last consumer leaves and can restart immediately', async t => {
  const pending = [];
  t.mock.method(globalThis, 'fetch', (_url, { signal }) => new Promise((resolve, reject) => {
    pending.push({ signal, resolve });
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  }));
  const store = createSelectionStore();
  const url = '/api/platforms?image=nginx';
  const pull = new AbortController(), download = new AbortController();
  const first = store.lookupPlatforms(url, { signal: pull.signal });
  const second = store.lookupPlatforms(url, { signal: download.signal });
  assert.equal(pending.length, 1);
  pull.abort();
  await assert.rejects(first, { name: 'AbortError' });
  assert.equal(pending[0].signal.aborted, false);
  download.abort();
  assert.equal(pending[0].signal.aborted, true);
  const retry = store.lookupPlatforms(url);
  assert.equal(pending.length, 2);
  await assert.rejects(second, { name: 'AbortError' });
  pending[1].resolve(Response.json({ platforms: ['linux/amd64'] }));
  assert.equal((await retry).ok, true);
  assert.equal(store.lookupPlatforms(url), retry);
});

test('batch rows share the source catalog but resolve images independently', async t => {
  const { resolvePlatforms } = await import('../src/client/common/image-selection.js');
  const original = globalThis.window;
  globalThis.window = { location: { host: 'proxy.test' } };
  t.after(() => { globalThis.window = original; });
  const urls = [];
  t.mock.method(globalThis, 'fetch', async url => {
    urls.push(url);
    return url === '/api/sources'
      ? Response.json({ sources: [{ host: 'mirror.gcr.io', label: 'Docker Hub', naming: 'docker-hub' }] })
      : Response.json({ platforms: [url.includes('nginx') ? 'linux/amd64' : 'linux/arm64'] },
        { headers: { 'x-dockerboost-source': 'mirror.gcr.io' } });
  });
  const catalog = createSelectionStore();
  const [first, second] = await Promise.all(['nginx', 'redis'].map(async image => {
    const { sources } = await catalog.lookupSources();
    return resolvePlatforms(image, sources, 'auto', new AbortController().signal);
  }));
  assert.equal(urls.filter(url => url === '/api/sources').length, 1);
  assert.deepEqual(first.platforms, ['linux/amd64']);
  assert.deepEqual(second.platforms, ['linux/arm64']);
  assert.equal(first.image.accelerated, 'proxy.test/r/mirror.gcr.io/library/nginx:latest');
  assert.equal(second.image.repository, 'library/redis');
  assert.equal(catalog.snapshot().image, '');
});

test('batch platform changes while loading, failed lookups and removal stay local to the row', async t => {
  const { createBatchSelection } = await import('../src/client/common/batch-selection.js');
  const original = { document: globalThis.document, Option: globalThis.Option, window: globalThis.window };
  t.after(() => Object.assign(globalThis, original));
  const select = new Control();
  select.setAttribute = () => {};
  globalThis.document = { createElement: () => ({ querySelector: key => key === 'select' ? select : {} }) };
  globalThis.Option = class { constructor(textContent, value) { Object.assign(this, { textContent, value }); } };
  globalThis.window = { location: { host: 'proxy.test' } };
  const pending = [], changes = [];
  t.mock.method(globalThis, 'fetch', (url, options) => new Promise(resolve => pending.push({ resolve, options })));
  const row = createBatchSelection({
    image: 'nginx', id: 'row', preferred: 'linux/amd64',
    catalog: { lookupSources: async () => ({ sources: [{ host: 'mirror.gcr.io' }] }) },
    locale: () => ({ loadingPlatforms: 'loading', failedPlatforms: 'failed' }),
    messages: () => ({ architecture: 'Platform' }), changed: state => changes.push(state)
  });
  const load = row.load();
  row.choose('linux/arm64');
  await new Promise(setImmediate);
  pending[0].resolve(Response.json({ platforms: ['linux/amd64', 'linux/arm64/v8'] },
    { headers: { 'x-dockerboost-source': 'mirror.gcr.io' } }));
  await load;
  assert.equal(changes.at(-1).platform, 'linux/arm64/v8');
  row.choose('');
  assert.equal(select.value, '');
  assert.equal(select.disabled, false);
  assert.equal(changes.at(-1).unsupported, false);
  row.choose('linux/arm/v7');
  assert.equal(changes.at(-1).unsupported, true);
  const retry = row.load(true);
  await new Promise(setImmediate);
  assert.equal(pending[1].options.cache, 'no-store');
  pending[1].resolve(Response.json({ error: 'offline' }, { status: 502 }));
  await retry;
  assert.equal(changes.at(-1).error, 'offline');
  const removed = row.load(true);
  await new Promise(setImmediate);
  row.dispose();
  assert.equal(pending[2].options.signal.aborted, true);
  const count = changes.length;
  pending[2].resolve(Response.json({ platforms: ['linux/arm/v7'] }));
  await removed;
  assert.equal(changes.length, count);
});

test('batch queries share pending requests, cap concurrency, skip cancelled rows and release completed results', async t => {
  const store = createSelectionStore();
  const calls = [];
  t.mock.method(globalThis, 'fetch', (url, { signal }) => new Promise(resolve => calls.push({ url, signal, resolve })));
  const start = (url, controller) => store.lookupBatchPlatforms(url, { signal: controller?.signal });
  const first = new AbortController(), skipped = new AbortController();
  const removed = start('one', first);
  const kept = start('one');
  const others = ['two', 'three', 'four', 'five'].map(url => start(url));
  const cancelled = start('cancelled', skipped);
  const next = start('six');
  assert.equal(calls.length, 5);
  first.abort(); skipped.abort();
  await Promise.all([assert.rejects(removed, { name: 'AbortError' }), assert.rejects(cancelled, { name: 'AbortError' })]);
  assert.equal(calls[0].signal.aborted, false);
  const success = () => Response.json({ platforms: ['linux/amd64'] });
  calls[0].resolve(success());
  await kept;
  assert.equal(calls[5].url, 'six');
  for (const call of calls.slice(1)) call.resolve(success());
  await Promise.all([...others, next]);
  const again = start('one');
  assert.equal(calls.length, 7);
  calls[6].resolve(success());
  await again;
});

test('qualified names override form preferences and both panels refresh the same resolved target', async t => {
  const original = { Option: globalThis.Option, window: globalThis.window };
  t.after(() => Object.assign(globalThis, original));
  globalThis.Option = class { constructor(textContent, value) { Object.assign(this, { textContent, value }); } };
  globalThis.window = { location: { host: 'proxy.test' } };
  const sources = [
    { host: 'one.example', label: 'One', naming: 'docker-hub' },
    { host: 'two.example', label: 'Two', naming: 'native' }
  ];
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url === '/api/sources') return Response.json({ sources });
    const params = new URL(url, 'https://proxy.test').searchParams;
    calls.push([params.get('image'), params.get('source'), init.cache]);
    return Response.json({ platforms: [calls.length === 1 ? 'linux/amd64' : 'linux/arm64'] },
      { headers: { 'x-dockerboost-source': 'two.example' } });
  });
  const store = createSelectionStore();
  store.update({ image: 'unlisted.example/team/app:1', source: 'one.example' });
  const make = () => {
    const controls = panel();
    const selection = createImageSelection({ panel: controls, store, locale: () => ({}), messages: () => ({ automatic: 'Auto' }), flash() {} });
    selection.init(); t.after(() => selection.dispose());
    return { controls, selection };
  };
  const a = make(), b = make();
  await new Promise(setImmediate);
  assert.deepEqual(calls, [['unlisted.example/team/app:1', 'auto', undefined]]);
  assert.equal(a.controls.source.disabled, true);
  assert.equal(a.controls.source.options[0].textContent, 'two.example');
  assert.equal(a.selection.resolve().accelerated, 'proxy.test/r/two.example/team/app:1');
  assert.equal(b.selection.resolve().original, 'unlisted.example/team/app:1');
  a.controls.architecture.value = 'linux/amd64';
  a.controls.architecture.listeners.get('change')();
  assert.match(a.controls.source.title, /two\.example\/team\/app:1/);
  const refreshing = a.selection.recheck();
  assert.equal(b.selection.resolve(), undefined);
  await refreshing;
  assert.equal(calls.length, 2);
  assert.equal(calls[1][2], 'no-store');
  for (const { selection } of [a, b]) {
    assert.equal(selection.current().platformStatus, 'unsupportedPlatforms');
    assert.equal(selection.current().platformIntent, 'linux/amd64');
    assert.equal(selection.current().platform, '');
  }
  store.update({ image: 'two.example/team/app', platformIntent: '' });
  await a.selection.recheck();
  assert.equal(calls.at(-1)[1], 'two.example');
  assert.equal(a.controls.source.value, 'two.example');
  assert.equal(b.controls.source.value, 'two.example');
});

test('bulk menu only offers discovered platforms and never selects the first one', async t => {
  const { renderBatchPlatforms } = await import('../src/client/common/batch-selection.js');
  const original = globalThis.Option;
  t.after(() => { globalThis.Option = original; });
  globalThis.Option = class { constructor(textContent, value) { Object.assign(this, { textContent, value }); } };
  const menu = new Control();
  menu.replaceChildren(new Option('Platform', ''));
  const job = { selection: { platforms: ['linux/arm/v7'] } };
  renderBatchPlatforms(menu, [job, job]);
  assert.deepEqual(menu.options.map(item => item.value), ['', 'linux/arm/v7']);
  assert.equal(menu.value, '');
  menu.value = 'linux/arm/v7';
  renderBatchPlatforms(menu, [job, { selection: { platforms: ['linux/amd64'] } }]);
  assert.equal(menu.value, 'linux/arm/v7');
  renderBatchPlatforms(menu, []);
  assert.equal(menu.value, '');
  assert.equal(menu.disabled, true);
});

test('current platform metadata expires by reference and uses a shorter fallback lifetime', async t => {
  let now = 0;
  t.mock.method(Date, 'now', () => now);
  for (const [image, fallback, ttl] of [
    ['nginx:latest', false, 60_000], ['nginx:1', false, 300_000],
    ['nginx@sha256:' + 'a'.repeat(64), false, 1_800_000], ['nginx:latest', true, 30_000]
  ]) {
    const store = createSelectionStore();
    const url = '/api/platforms?image=' + encodeURIComponent(image);
    const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ platforms: ['linux/amd64'] },
      { headers: fallback ? { 'x-dockerboost-fallback': '1' } : {} }));
    await store.lookupPlatforms(url);
    now += ttl - 1;
    await store.lookupPlatforms(url);
    assert.equal(fetch.mock.callCount(), 1);
    now++;
    await store.lookupPlatforms(url);
    assert.equal(fetch.mock.callCount(), 2);
    fetch.mock.restore();
  }
});

test('only a configured winner matching the request can produce an accelerated reference', async () => {
  const sources = [{ host: 'one.example' }, { host: 'two.example' }];
  for (const [requested, source] of [['auto', null], ['auto', 'other.example'], ['one.example', 'two.example']]) {
    const lookup = async () => ({ ok: true, source, manifest: { platforms: ['linux/amd64'] } });
    await assert.rejects(resolvePlatforms('nginx', sources, requested, new AbortController().signal, false, lookup), /镜像源/);
  }
});
