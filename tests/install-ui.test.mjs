import { MemoryDirectory } from './helpers/opfs.mjs';
import { toolkit } from './docker-kit.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { feature } from '../src/client/features/install/index.js';
import { encodeInstallShare, restoreInstallShare } from '../src/client/features/install/share.js';
import { defaults } from '../src/client/features/install/docker/bundle.js';

function installPanel(t, labels = [], globals = {}) {
  const nodes = new Map();
  const node = () => ({
    value: '', textContent: '', innerHTML: '', dataset: {}, style: {}, listeners: {}, classList: { toggle() {} },
    get selectedOptions() { return [{ textContent: this.value === 'aarch64' ? 'aarch64 / arm64' : 'x86_64 / amd64' }]; },
    addEventListener(event, fn) { this.listeners[event] = fn; },
    replaceChildren(...options) { this.options = options; this.value = options[0]?.value || ''; },
    setAttribute() {}, removeAttribute() {}, querySelector: node
  });
  const environment = {
    Option: function(label, value) { this.value = value; },
    window: { location: { origin: 'https://example.com' } },
    ...globals
  };
  for (const [key, value] of Object.entries(environment)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => original ? Object.defineProperty(globalThis, key, original) : delete globalThis[key]);
  }
  return {
    querySelector(selector) {
      if (!nodes.has(selector)) nodes.set(selector, node());
      return nodes.get(selector);
    },
    querySelectorAll() { return labels; }
  };
}

test('installation switches all labels and command hints without losing versions', async t => {
  const labels = ['online','offline','download','share','installHelp','cpu'].map(key => ({ dataset:{ installText:key } }));
  const panel = installPanel(t, labels);
  panel.querySelector('#install-arch').value='x86_64';
  t.mock.method(globalThis,'fetch',async () => Response.json({ docker:['28.1.1'], composeVersions:['5.8.1', '2.40.3'] }));
  const instance = feature.init({ panel });
  assert.equal(panel.querySelector('#install-download').disabled, true);
  assert.equal(panel.querySelector('[data-copy="install-command"]').disabled, true);
  await panel.querySelector('#install-arch').listeners.change();
  await new Promise(resolve => setImmediate(resolve));
  instance.setLanguage(feature.messages.en);
  assert.equal(labels[0].innerHTML,'Online installation');
  assert.equal(panel.querySelector('#install-status').textContent,'Versions ready.');
  assert.match(panel.querySelector('#install-package-tree').textContent,/docker-28.1.1.tgz/);
  assert.match(panel.querySelector('#install-package-tree').textContent,/readme.md/);
  assert.match(panel.querySelector('#install-package-tree').textContent, /^docker-offline-x86_64-docker-28\.1\.1-compose-5\.8\.1\/\n/);
  assert.match(panel.querySelector('#install-package-tree').textContent, /^├── scripts\/\n│   └── common\.sh$/m);
  assert.doesNotMatch(panel.querySelector('#install-package-tree').textContent, /scripts\/common\.sh/);
  assert.match(panel.querySelector('#install-package-tree').textContent, /└── SHA256SUMS$/);
  assert.equal(panel.querySelector('#install-package-name').textContent, 'docker-offline-x86_64-docker-28.1.1-compose-5.8.1.tar');
  assert.match(labels[4].innerHTML, /Download on an online Linux host/);
  assert.equal(panel.querySelector('[data-copy="install-command"]').disabled, false);
  assert.match(panel.querySelector('#install-command').textContent, /^curl /);
  assert.match(panel.querySelector('#install-command').textContent, /\/assets\/development\/download-docker\.sh/);
  assert.match(panel.querySelector('#install-command').textContent, /&& sh \.download-docker\.sh/);
  instance.setLanguage(feature.messages['zh-CN']);
  assert.match(labels[4].innerHTML, /在联网 Linux 机器下载/);
  assert.match(panel.querySelector('#install-command').textContent, /^curl /);
  assert.equal(panel.querySelector('#install-docker').value,'28.1.1');
  assert.equal(panel.querySelector('#install-compose').value,'5.8.1');
  panel.querySelector('#install-docker').value = '27.0.0';
  panel.querySelector('#install-docker').listeners.change();
  panel.querySelector('#install-compose').value = '2.40.3';
  panel.querySelector('#install-compose').listeners.change();
  assert.match(panel.querySelector('#install-package-tree').textContent, /├── docker-27\.0\.0\.tgz/);
  assert.equal(panel.querySelector('#install-package-name').textContent, 'docker-offline-x86_64-docker-27.0.0-compose-2.40.3.tar');
  assert.match(panel.querySelector('#install-command').textContent, /'27\.0\.0' '2\.40\.3'/);
  assert.doesNotMatch(panel.querySelector('#install-command').textContent, /expires=|24 小时/);
  assert.equal(labels[2].innerHTML, '下载');
  assert.equal(labels[3].innerHTML, '分享');
});

test('Docker configuration share copies a local link and restores settings and the selected version', async t => {
  const settings = { ...defaults, arch: 'aarch64', docker: '27.0.0', compose: '2.40.3', root: '/srv/docker', mirrors: 'https://mirror.example.com', size: '25m', count: '8', live: 'false' };
  const sharedInstallHash = encodeInstallShare('docker', settings);
  const copied = [], messages = [], history = [];
  const panel = installPanel(t, [], {
    window: { location: { origin: 'https://example.com', pathname: '/tools', search: '?view=compact' }, history: { replaceState(...args) { history.push(args[2]); } } },
    navigator: { clipboard: { async writeText(url) { copied.push(url); } } }
  });
  let catalogUnavailable = true;
  const requests = t.mock.method(globalThis, 'fetch', async () => catalogUnavailable
    ? Response.json({ error: 'Unavailable' }, { status: 503 })
    : Response.json({ docker: ['28.1.1', '27.0.0'], composeVersions: ['5.8.1', '2.40.3'] }));
  const instance = feature.init({ panel, sharedInstallHash, flash: message => messages.push(message) });
  instance.setLanguage(feature.messages.en);
  await new Promise(setImmediate);
  assert.equal(requests.mock.callCount(), 1);
  assert.match(requests.mock.calls[0].arguments[0], /arch=aarch64/);
  assert.deepEqual(history, ['/tools?view=compact']);
  assert.equal(panel.querySelector('#install-download').disabled, true);
  catalogUnavailable = false;
  panel.querySelector('#install-arch').value = 'aarch64';
  await panel.querySelector('#install-arch').listeners.change();
  assert.equal(requests.mock.callCount(), 2);
  assert.equal(panel.querySelector('#install-docker').value, settings.docker);
  assert.equal(panel.querySelector('#install-compose').value, settings.compose);
  assert.equal(panel.querySelector('#docker-root').value, settings.root);
  assert.equal(panel.querySelector('.docker-settings').open, true);
  assert.match(panel.querySelector('#install-command').textContent, /27\.0\.0.*srv\/docker/);
  await panel.querySelector('#install-share').listeners.click();
  assert.equal(requests.mock.callCount(), 2, 'config share does not send settings to the server');
  const url = new URL(copied[0]);
  assert.equal(url.pathname, '/tools');
  assert.deepEqual(restoreInstallShare(url.hash), { mode: 'docker', options: settings });
  assert.equal(messages.at(-1), feature.messages.en.shareCopied);
});

test('installation can stop a pending request, clean its task and download again', async t => {
  const panel = installPanel(t);
  panel.querySelector('#install-arch').value = 'x86_64';
  let removed = 0, requests = 0, pendingSignal, progressMode = false;
  const progressMessages = [];
  const job = { async getFileHandle() { return {
    async createWritable() { return {
      async write() {
        progressMessages.push(['#install-status', '#install-speed', '#install-detail'].map(selector => panel.querySelector(selector).textContent).join(' · '));
        if (progressMessages.length === 2) await panel.querySelector('#install-download').listeners.click();
      }, async close() {}, async abort() {}
    }; }, async getFile() { return new Blob(); }
  }; } }; 
  const jobs = { async *entries() {}, async getDirectoryHandle() { return job; }, async removeEntry() { removed++; } };
  const root = { async *entries() {}, async getDirectoryHandle(name) {
    if (name === 'dockerboost-downloads') return jobs;
    throw new DOMException('Missing', 'NotFoundError');
  } };
  const previousStorage = Object.getOwnPropertyDescriptor(navigator, 'storage');
  Object.defineProperty(navigator, 'storage', { configurable: true, value: { async getDirectory() { return root; } } });
  t.after(() => {
    if (previousStorage) Object.defineProperty(navigator, 'storage', previousStorage);
    else delete navigator.storage;
  });
  t.mock.method(globalThis, 'fetch', async (url, { signal } = {}) => {
    assert.notEqual(url, '/version.json', 'downloads use their embedded release version');
    if (url.includes('/catalog')) return Response.json({ docker: ['28.1.1'], composeVersions: ['2.35.1'] });
    if (progressMode) {
      if (url.endsWith('/docker-toolkit.json')) return Response.json(toolkit);
      const size = url.includes('kind=docker') ? 1048576 : 2097152;
      const body = new ReadableStream({ async start(controller) {
        // Both responses have headers, but the second body arrives after Docker completes.
        if (url.includes('kind=compose')) await new Promise(setImmediate);
        controller.enqueue(new Uint8Array(size));
        controller.close();
      } });
      return new Response(body, { headers: { 'content-length': String(size) } });
    }
    requests++; pendingSignal = signal;
    return new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
  });
  const instance = feature.init({ panel });
  await panel.querySelector('#install-arch').listeners.change();
  const tick = () => new Promise(resolve => setImmediate(resolve));
  await tick();
  const button = panel.querySelector('#install-download');
  for (let attempt = 0; attempt < 2; attempt++) {
    const running = button.listeners.click();
    await tick();
    assert.equal(button.disabled, false);
    assert.equal(button.textContent, attempt ? 'Stop download' : '停止下载');
    instance.setLanguage(feature.messages.en);
    assert.equal(button.textContent, 'Stop download');
    await button.listeners.click();
    assert.equal(pendingSignal.aborted, true);
    await running;
    assert.equal(removed, attempt + 1);
    assert.equal(button.textContent, 'Download');
    assert.equal(panel.querySelector('#install-status').textContent, 'Download stopped');
    assert.equal(panel.querySelector('#install-arch').disabled, false);
  }
  assert.equal(requests, 2);
  progressMode = true;
  await button.listeners.click();
  assert.match(progressMessages[1], /33% · 1\.0 MB \/ 3\.0 MB .*docker-compose/);
  assert.equal(removed, 3);
  assert.equal(panel.querySelector('#install-status').textContent, 'Download stopped');
});

test('catalog waits for architecture selection and refetches the same architecture without cache', async t => {
  const panel = installPanel(t);
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push({ url, options });
    return Response.json({ docker: ['28.1.1'], composeVersions: ['2.35.1'] });
  });
  const instance = feature.init({ panel });
  instance.setLanguage(feature.messages.en);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests.length, 0);
  assert.equal(panel.querySelector('#install-share').disabled, false);
  assert.equal(panel.querySelector('#install-docker').disabled, true);
  assert.equal(panel.querySelector('#install-status').textContent, 'Select CPU architecture');
  for (let attempt = 0; attempt < 2; attempt++) {
    const arch = panel.querySelector('#install-arch');
    arch.value = 'x86_64';
    await arch.listeners.change();
    assert.equal(arch.value, '', 'the display option allows selecting the same architecture again');
    assert.equal(requests.length, attempt + 1);
    assert.match(requests[attempt].url, /arch=x86_64/);
    assert.equal(requests[attempt].options.cache, 'no-store');
    assert.equal(panel.querySelector('#install-download').disabled, false);
    assert.match(panel.querySelector('#install-command').textContent, /'x86_64'/);
  }
  const arch = panel.querySelector('#install-arch');
  const late = Promise.withResolvers();
  fetch.mock.mockImplementationOnce((url, { signal }) => {
    late.signal = signal;
    return late.promise;
  });
  arch.value = 'x86_64';
  const pending = arch.listeners.change();
  arch.value = 'aarch64';
  await arch.listeners.change();
  assert.ok(late.signal.aborted);
  late.resolve(Response.json({ docker: ['27.0.0'], composeVersions: ['2.0.0'] }));
  await pending;
  assert.equal(panel.querySelector('#install-docker').value, '28.1.1');
  assert.match(panel.querySelector('#install-command').textContent, /'aarch64'/);
});

test('browser bundle keeps every file under one folder with working relative checksums', async t => {
  const { spawnSync } = await import('node:child_process');
  const { createHash } = await import('node:crypto');
  const panel = installPanel(t, [], {
    document: { body: { append() {} }, createElement() { return { click() {}, remove() {} }; } }
  });
  panel.querySelector('#install-arch').value = 'x86_64';
  const blobs = new Map();
  const job = { async getFileHandle(name) { return {
    async createWritable() {
      const chunks = [];
      return { async write(bytes) { chunks.push(bytes.slice()); }, async close() { blobs.set(name, new Blob(chunks)); }, async abort() {} };
    }, async getFile() { return blobs.get(name); }
  }; } };
  const jobs = { async *entries() {}, async getDirectoryHandle() { return job; }, async removeEntry() {} };
  const root = { async *entries() {}, async getDirectoryHandle(name) {
    if (name === 'dockerboost-downloads') return jobs;
    throw new DOMException('Missing', 'NotFoundError');
  } };
  const storageDescriptor = Object.getOwnPropertyDescriptor(navigator, 'storage');
  Object.defineProperty(navigator, 'storage', { configurable: true, value: { async getDirectory() { return root; } } });
  t.after(() => { if (storageDescriptor) Object.defineProperty(navigator, 'storage', storageDescriptor); else delete navigator.storage; });
  let saved;
  t.mock.method(URL, 'createObjectURL', blob => { saved = blob; return 'blob:test'; });
  t.mock.method(URL, 'revokeObjectURL', () => {});
  const timers = [];
  t.mock.method(globalThis, 'setTimeout', callback => { timers.push(callback); return 0; });
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.includes('/catalog')) return Response.json({ docker: ['28.1.1'], composeVersions: ['2.35.1'] });
    if (url.endsWith('/docker-toolkit.json')) return Response.json(toolkit);
    const bytes = url.includes('kind=docker') ? new Uint8Array([1, 2, 3]) : new Uint8Array([4, 5]);
    return new Response(bytes, { headers: { 'content-length': String(bytes.length) } });
  });
  feature.init({ panel });
  await panel.querySelector('#install-arch').listeners.change();
  await new Promise(resolve => setImmediate(resolve));
  panel.querySelector('#docker-root').value = '/srv/docker';
  panel.querySelector('#docker-settings').listeners.input();
  assert.match(panel.querySelector('#install-command').textContent, /srv\/docker/);
  assert.equal(JSON.parse(panel.querySelector('#docker-daemon-preview').textContent)['data-root'], '/srv/docker');
  assert.equal(panel.querySelector('[data-copy="docker-daemon-preview"]').disabled, false);
  panel.querySelector('#docker-driver').value = 'journald';
  panel.querySelector('#docker-settings').listeners.change();
  assert.equal(panel.querySelector('#docker-size').disabled, true);
  assert.equal(panel.querySelector('#docker-count').disabled, true);
  assert.equal('log-opts' in JSON.parse(panel.querySelector('#docker-daemon-preview').textContent), false);
  panel.querySelector('#docker-driver').value = 'json-file';
  panel.querySelector('#docker-settings').listeners.change();
  assert.equal(panel.querySelector('#docker-size').disabled, false);
  assert.equal(panel.querySelector('#docker-count').disabled, false);
  await panel.querySelector('#install-download').listeners.click();
  assert.ok(saved, panel.querySelector('#install-status').textContent);
  const archive = Buffer.from(await saved.arrayBuffer());
  const folder = 'docker-offline-x86_64-docker-28.1.1-compose-2.35.1';
  const listing = spawnSync('tar', ['-tf', '-'], { input: archive, encoding: 'utf8' });
  assert.equal(listing.status, 0, listing.stderr);
  assert.ok(listing.stdout.trim().split('\n').every(name => name.startsWith(`${folder}/`)));
  const extract = name => {
    const result = spawnSync('tar', ['-xOf', '-', `${folder}/${name}`], { input: archive });
    assert.equal(result.status, 0, result.stderr.toString());
    return result.stdout;
  };
  assert.equal(JSON.parse(extract('daemon.json'))['data-root'], '/srv/docker');
  assert.doesNotMatch(extract('SHA256SUMS').toString(), /daemon.json/);
  assert.match(extract('dist-info.txt').toString(), /source=web/);
  assert.equal(extract('scripts/common.sh').toString(), toolkit['scripts/common.sh']);
  for (const line of extract('SHA256SUMS').toString().trim().split('\n')) {
    const [hash, name] = line.split('  ');
    assert.equal(createHash('sha256').update(extract(name)).digest('hex'), hash);
  }
  for (const callback of timers) callback();
});

for (const failure of ['toolkit', 'asset']) test('installation retries only the failed ' + failure, async t => {
  const panel = installPanel(t);
  let created = 0, cleaned = 0, plans = 0, assets = 0, completed = 0;
  const jobs = { async *entries() {}, async getDirectoryHandle() {
    assert.equal(created, cleaned, 'previous task must finish cleanup before retry');
    created++; return new MemoryDirectory();
  }, async removeEntry() { cleaned++; } };
  const root = { async *entries() {}, async getDirectoryHandle(name) {
    if (name === 'dockerboost-downloads') return jobs;
    throw new DOMException('Missing', 'NotFoundError');
  } };
  const storageDescriptor = Object.getOwnPropertyDescriptor(navigator, 'storage');
  Object.defineProperty(navigator, 'storage', { configurable: true, value: { async getDirectory() { return root; } } });
  t.after(() => { if (storageDescriptor) Object.defineProperty(navigator, 'storage', storageDescriptor); else delete navigator.storage; });
  const delays = [];
  const schedule = setTimeout;
  t.mock.method(globalThis, 'setTimeout', (callback, delay) => {
    if (delay === 30000) return schedule(callback, delay);
    delays.push(delay); queueMicrotask(callback); return 0;
  });
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.includes('/catalog')) return Response.json({ docker: ['28.1.1'], composeVersions: ['2.35.1'] });
    if (url.endsWith('/docker-toolkit.json')) {
      plans++;
      if (failure === 'asset') return Response.json(toolkit);
    } else if (url.includes('kind=docker')) {
      completed++;
      return new Response('Docker');
    } else assets++;
    throw new Error('network error ' + created);
  });
  feature.init({ panel });
  panel.querySelector('#install-arch').value = 'x86_64';
  await panel.querySelector('#install-arch').listeners.change();
  await new Promise(setImmediate);
  await panel.querySelector('#install-download').listeners.click();
  assert.equal(plans, failure === 'asset' ? 1 : 4);
  assert.equal(assets, failure === 'asset' ? 6 : 0);
  assert.equal(completed, failure === 'asset' ? 1 : 0);
  assert.equal(created, failure === 'asset' ? 1 : 4);
  assert.equal(cleaned, created);
  assert.deepEqual(delays, failure === 'asset' ? [1000, 2000, 4000, 8000, 8000] : [1000, 2000, 4000]);
  assert.equal(panel.querySelector('#install-status').textContent, '下载失败');
  assert.equal(panel.querySelector('#install-detail').textContent, 'network error ' + created);
  assert.equal(panel.querySelector('#install-download').textContent, '下载');
});

test('refreshing the same architecture never substitutes a different Docker or Compose version', async t => {
  const panel = installPanel(t);
  const ui = feature.init({ panel });
  ui.setLanguage(feature.messages.en);
  const arch = panel.querySelector('#install-arch');
  const docker = panel.querySelector('#install-docker'), compose = panel.querySelector('#install-compose');
  const refresh = () => { arch.value = 'x86_64'; return arch.listeners.change(); };
  const catalog = { docker: ['28.0.0', '27.0.0'], composeVersions: ['2.40.0', '2.35.0'] };
  t.mock.method(globalThis, 'fetch', async () => Response.json(catalog));
  await refresh();
  docker.value = '27.0.0';
  compose.value = '2.35.0';
  await refresh();
  assert.equal(docker.value, '27.0.0');
  assert.equal(compose.value, '2.35.0');
  catalog.docker.pop();
  await refresh();
  assert.equal(docker.value, '');
  assert.match(docker.options[0].textContent, /27\.0\.0/);
  assert.equal(panel.querySelector('#install-download').disabled, true);
  assert.equal(panel.querySelector('[data-copy="install-command"]').disabled, true);
  catalog.docker.push('27.0.0');
  await refresh();
  assert.equal(docker.value, '27.0.0');
  assert.equal(panel.querySelector('#install-download').disabled, false);
});
