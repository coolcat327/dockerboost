import test from 'node:test';
import assert from 'node:assert/strict';
import { restoreSharedState } from '../src/client/common/share-link.js';

const hashFor = (state) => `#${state.tab}?image=${encodeURIComponent(state.image)}&source=${encodeURIComponent(state.source)}&platform=${encodeURIComponent(state.platform)}`;

test('readable shared hash restores tab, image, source, and platform', () => {
  const state = { tab: 'download', image: 'team/nginx:test', source: 'mirror.gcr.io', platform: 'linux/arm64/v8' };
  assert.deepEqual(restoreSharedState(hashFor(state)), state);
  assert.deepEqual(restoreSharedState('#download?image=nginx&source=auto&platform=linux/amd64'), {
    tab: 'download', image: 'nginx', source: 'auto', platform: 'linux/amd64'
  });
});

test('share restore state accepts encoded docker input and platform values only within API bounds', () => {
  const state = { tab: 'pull', image: 'docker pull nginx:latest', source: 'custom.example:5443', platform: 'linux/arm64/v8' };
  assert.deepEqual(restoreSharedState(hashFor(state)), { ...state, image: 'nginx:latest' });
  assert.equal(restoreSharedState(hashFor({ ...state, platform: 'x'.repeat(129) })), null);
});

test('invalid or oversized shared state is ignored', () => {
  assert.equal(restoreSharedState(''), null);
  assert.equal(restoreSharedState('#share=%7Bbad'), null);
  assert.equal(restoreSharedState(hashFor({ tab: 'setup', image: 'nginx', source: 'mirror.gcr.io', platform: '' })), null);
  assert.equal(restoreSharedState(hashFor({ tab: 'pull', image: 'x'.repeat(513), source: 'mirror.gcr.io', platform: '' })), null);
  assert.equal(restoreSharedState(hashFor({ tab: 'pull', image: 'nginx:latest', source: 'bad source', platform: '' })), null);
  assert.equal(restoreSharedState(hashFor({ tab: 'pull', image: 'nginx:latest', source: 'auto', platform: 'linux/arm64/bad/extra' })), null);
});

test('shared clipboard helper reports a successful copy to both share entry points', async t => {
  const { copyLink } = await import('../src/client/common/share-link.js');
  const descriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  let copied;
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { async writeText(value) { copied = value; } } });
  t.after(() => { if (descriptor) Object.defineProperty(navigator, 'clipboard', descriptor); else delete navigator.clipboard; });
  assert.equal(await copyLink('https://example.com/#download-batch?v=1', () => ({})), true);
  assert.equal(copied, 'https://example.com/#download-batch?v=1');
});


test('legacy link copying restores focus after removing its temporary field', async t => {
  const { copyLink } = await import('../src/client/common/share-link.js');
  const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  const previousDocument = globalThis.document;
  const operations = [];
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
  globalThis.document = {
    activeElement: { focus() { operations.push('focus'); } },
    createElement() { return { style: {}, setAttribute() {}, select() { operations.push('select'); }, remove() { operations.push('remove'); } }; },
    body: { append() {} },
    execCommand(command) { assert.equal(command, 'copy'); operations.push('copy'); return true; }
  };
  t.after(() => {
    if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard); else delete navigator.clipboard;
    if (previousDocument) globalThis.document = previousDocument; else delete globalThis.document;
  });
  assert.equal(await copyLink('https://example.com/#download', () => ({})), true);
  assert.deepEqual(operations, ['select', 'copy', 'remove', 'focus']);
});

test('single-image shares are generated locally without sending the selection or leaking page parameters', async t => {
  const { shareSelection } = await import('../src/client/common/share-link.js');
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  const copied = [], notices = [];
  globalThis.window = { location: { origin: 'https://example.com', pathname: '/tools/', search: '?private=1' } };
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { async writeText(url) { copied.push(url); } } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'window', previous); else delete globalThis.window;
    if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard); else delete navigator.clipboard;
  });
  t.mock.method(globalThis, 'fetch', () => assert.fail('sharing must not contact any API'));
  const button = {};
  const state = { image: 'ghcr.io/team/app:tag', source: 'auto', platform: 'linux/arm64/v8' };
  const share = () => shareSelection({ tab: 'download', button, selection: { current: () => state },
    messages: () => ({ shareCopied: 'copied', shareFailed: 'invalid' }), flash: text => notices.push(text) });
  await share();
  assert.equal(copied[0], 'https://example.com/tools/#download?image=ghcr.io/team/app:tag&source=auto&platform=linux/arm64/v8');
  assert.deepEqual(restoreSharedState(new URL(copied[0]).hash), { tab: 'download', ...state });
  state.platformIntent = 'linux/arm/v7';
  state.platform = '';
  await share();
  assert.equal(restoreSharedState(new URL(copied[1]).hash).platform, 'linux/arm/v7');
  state.source = 'auto/extra';
  await share();
  assert.equal(button.disabled, false);
  assert.equal(copied.length, 2);
  assert.deepEqual(notices, ['copied', 'copied', 'invalid']);
});

test('single image shares normalize valid commands and reject ambiguous input', async () => {
  const { encodeSelection } = await import('../src/client/common/share-link.js');
  const valid = { tab: 'pull', image: 'team/app:1', source: 'auto', platform: '' };
  assert.deepEqual(restoreSharedState(encodeSelection(valid)), valid);
  assert.equal(restoreSharedState(encodeSelection(valid) + '&image=other'), null);
  assert.equal(restoreSharedState(encodeSelection(valid) + '&source=other'), null);
  assert.deepEqual(restoreSharedState(hashFor({ ...valid, image: 'docker pull --platform linux/arm64 docker.io/team/app:1' })),
    { ...valid, image: 'docker.io/team/app:1', platform: 'linux/arm64' });
  assert.deepEqual(restoreSharedState(hashFor({ ...valid, image: 'docker pull --platform linux/arm64 team/app:1', platform: 'linux/amd64' })),
    { ...valid, platform: 'linux/amd64' });
  for (const patch of [{ image: 'docker pull team/app:1&more+text#fragment' }, { image: 'owner//app' }, { image: '团队/nginx:测试' }, { tab: 'setup' }, { image: ' ' }, { image: 'x'.repeat(513) }, { source: '' },
    { source: 'auto/extra' }, { platform: 'linux' }, { platform: 'linux/arm64/v8/extra' }]) {
    assert.equal(encodeSelection({ ...valid, ...patch }), null);
  }
});

test('manual source links use canonical hosts, never old IDs or URLs', async () => {
  const { encodeSelection } = await import('../src/client/common/share-link.js');
  const state = { tab: 'pull', image: 'team/app:1', source: 'registry.example:5443', platform: '' };
  assert.deepEqual(restoreSharedState(encodeSelection(state)), state);
  for (const source of ['mirror-gcr', 'a.example:65536', 'a.example:443', 'https://a.example', 'user@a.example', 'a.example/path']) {
    assert.equal(encodeSelection({ ...state, source }), null);
    assert.equal(restoreSharedState(hashFor({ ...state, source })), null);
  }
});
