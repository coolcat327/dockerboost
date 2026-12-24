import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { MemoryDirectory } from './helpers/opfs.mjs';

test('worker downloads repeated blobs once and preserves manifest layer references', async t => {
  const root = new MemoryDirectory();
  const jobs = await root.getDirectoryHandle('dockerboost-downloads', { create: true });
  await jobs.getDirectoryHandle('image-test', { create: true });
  const storage = Object.getOwnPropertyDescriptor(navigator, 'storage');
  Object.defineProperty(navigator, 'storage', { configurable: true, value: { getDirectory: async () => root } });
  const oldSelf = globalThis.self;
  let handler, finish;
  const result = new Promise(resolve => { finish = resolve; });
  const events = [];
  globalThis.self = { addEventListener(_type, callback) { handler = callback; }, postMessage(message) { events.push(message); if ('ok' in message) finish(message); } };
  t.after(() => { if (storage) Object.defineProperty(navigator, 'storage', storage); else delete navigator.storage; if (oldSelf === undefined) delete globalThis.self; else globalThis.self = oldSelf; });
  const digest = text => `sha256:${createHash('sha256').update(text).digest('hex')}`;
  let configText = JSON.stringify({ os: 'linux', architecture: 'amd64' });
  const config = { digest: digest(configText), size: Buffer.byteLength(configText) };
  const layer = { digest: digest('abc'), size: 3 };
  const manifest = { schemaVersion: 2, mediaType: 'application/vnd.oci.image.manifest.v1+json', config, layers: [layer, layer] };
  const requests = [];
  let indexMode = false, exact, variant, variantText, tamper = false;
  t.mock.method(globalThis, 'fetch', async url => {
    requests.push(url);
    if (indexMode && url.includes('/manifests/latest')) return Response.json({ manifests: [
      { digest: variant, platform: { os: 'linux', architecture: 'amd64', variant: 'v2' } },
      { digest: exact, platform: { os: 'linux', architecture: 'amd64' } }
    ] });
    const body = tamper ? JSON.stringify({ ...manifest, annotations: { modified: 'true' } }) : indexMode && url.includes(`/manifests/${variant}`) ? variantText : JSON.stringify(manifest, null, 2);
    return url.includes('/manifests/') ? new Response(body, { headers: { 'Content-Type': 'application/json' } }) : new Response(url.includes(config.digest) ? configText : 'abc');
  });
  await import('../src/client/features/download/image-export-worker.js');
  handler({ data: { repository: 'library/nginx', reference: 'latest', repoTag: 'nginx:latest', source: 'auto', platform: 'linux/amd64', filename: 'image.tar', version: 'test', sessionId: 'image-test' } });
  const completed = await result;
  assert.equal(completed.ok, true, completed.error);
  assert.equal(requests.filter(url => url.includes('/blobs/')).length, 2);
  assert.ok(events.filter(event => event.phase === 'download').every(event => event.total === config.size + 3 && event.completed <= config.size + 3));
  const archive = Buffer.from(await completed.result.archive.arrayBuffer());
  const list = spawnSync('tar', ['-tf', '-'], { input: archive });
  assert.equal(list.status, 0);
  assert.equal(list.stdout.toString().split('\n').filter(name => name === `blobs/sha256/${layer.digest.slice(7)}`).length, 1);
  const output = spawnSync('tar', ['-xOf', '-', 'manifest.json'], { input: archive });
  assert.deepEqual(JSON.parse(output.stdout)[0].Layers, [`blobs/sha256/${layer.digest.slice(7)}`, `blobs/sha256/${layer.digest.slice(7)}`]);
  const rawManifest = JSON.stringify(manifest, null, 2);
  const preserved = spawnSync('tar', ['-xOf', '-', `blobs/sha256/${digest(rawManifest).slice(7)}`], { input: archive });
  assert.equal(preserved.stdout.toString(), rawManifest);
  const failure = new Promise(resolve => { finish = resolve; });
  manifest.layers = [layer, { ...layer, size: 4 }];
  requests.length = 0;
  handler({ data: { repository: 'library/nginx', reference: 'latest', repoTag: 'nginx:latest', source: 'auto', platform: 'linux/amd64', filename: 'image.tar', version: 'test', sessionId: 'image-test' } });
  const rejected = await failure;
  assert.equal(rejected.ok, false);
  assert.match(rejected.error, /相同 digest.*大小不一致/);
  assert.equal(requests.filter(url => url.includes('/blobs/')).length, 0);
  const corrupt = new Promise(resolve => { finish = resolve; });
  manifest.layers = [{ ...layer, digest: digest('bad') }]; requests.length = 0;
  handler({ data: { repository: 'library/nginx', reference: 'latest', repoTag: 'nginx:latest', source: 'auto', platform: 'linux/amd64', filename: 'image.tar', version: 'test', sessionId: 'image-test' } });
  const mismatch = await corrupt;
  assert.equal(mismatch.ok, false);
  assert.match(mismatch.error, /digest 校验失败/);
  for (const invalid of [{ ...layer, digest: 'sha512:abc' }, { ...layer, size: -1 }, { ...layer, size: 1.5 }]) {
    const next = new Promise(resolve => { finish = resolve; });
    manifest.layers = [invalid]; requests.length = 0;
    handler({ data: { repository: 'library/nginx', reference: 'latest', repoTag: 'nginx:latest', source: 'auto', platform: 'linux/amd64', filename: 'image.tar', version: 'test', sessionId: 'image-test' } });
    const error = await next;
    assert.equal(error.ok, false);
    assert.match(error.error, /digest|大小无效/);
    assert.equal(requests.filter(url => url.includes('/blobs/')).length, 0);
  }
  const selected = new Promise(resolve => { finish = resolve; });
  manifest.layers = [layer]; indexMode = true; requests.length = 0;
  exact = digest(JSON.stringify(manifest, null, 2));
  variantText = JSON.stringify({ ...manifest, annotations: { fixture: 'variant' } }, null, 2);
  variant = digest(variantText);
  handler({ data: { repository: 'library/nginx', reference: 'latest', repoTag: 'nginx:latest', source: 'auto', platform: 'linux/amd64', filename: 'image.tar', version: 'test', sessionId: 'image-test' } });
  assert.equal((await selected).ok, true);
  assert.ok(requests.some(url => url.includes(`/manifests/${exact}`)));
  assert.ok(!requests.some(url => url.includes(`/manifests/${variant}`)));
  const indexedVariant = new Promise(resolve => { finish = resolve; });
  handler({ data: { repository: 'library/nginx', reference: 'latest', repoTag: 'nginx:latest', source: 'auto', platform: 'linux/amd64/v2', filename: 'image.tar', version: 'test', sessionId: 'image-test' } });
  assert.equal((await indexedVariant).ok, true, 'index variant may be absent from the config');
  tamper = true;
  const changedManifest = new Promise(resolve => { finish = resolve; });
  requests.length = 0;
  handler({ data: { repository: 'library/nginx', reference: 'latest', repoTag: 'nginx:latest', source: 'auto', platform: 'linux/amd64', filename: 'image.tar', version: 'test', sessionId: 'image-test' } });
  assert.match((await changedManifest).error, /清单 digest 校验失败/);
  assert.equal(requests.filter(url => url.includes('/blobs/')).length, 0);
  tamper = false;
  indexMode = false;
  const directDigest = digest(JSON.stringify(manifest, null, 2));
  const direct = new Promise(resolve => { finish = resolve; });
  handler({ data: { repository: 'library/nginx', reference: directDigest, repoTag: `nginx@${directDigest}`, source: 'auto', platform: 'linux/amd64', filename: 'image.tar', version: 'test', sessionId: 'image-test' } });
  assert.equal((await direct).ok, true);
  const sha512 = `sha512:${createHash('sha512').update(JSON.stringify(manifest, null, 2)).digest('hex')}`;
  const sha384 = `sha384:${createHash('sha384').update(JSON.stringify(manifest, null, 2)).digest('hex')}`;
  const direct384 = new Promise(resolve => { finish = resolve; });
  handler({ data: { repository: 'library/nginx', reference: sha384, repoTag: `nginx@${sha384}`, source: 'auto', platform: 'linux/amd64', filename: 'image.tar', version: 'test', sessionId: 'image-test' } });
  assert.equal((await direct384).ok, true);
  const direct512 = new Promise(resolve => { finish = resolve; });
  handler({ data: { repository: 'library/nginx', reference: sha512, repoTag: `nginx@${sha512}`, source: 'auto', platform: 'linux/amd64', filename: 'image.tar', version: 'test', sessionId: 'image-test' } });
  assert.equal((await direct512).ok, true);
  tamper = true;
  const changed512 = new Promise(resolve => { finish = resolve; });
  requests.length = 0;
  handler({ data: { repository: 'library/nginx', reference: sha512, repoTag: `nginx@${sha512}`, source: 'auto', platform: 'linux/amd64', filename: 'image.tar', version: 'test', sessionId: 'image-test' } });
  assert.match((await changed512).error, /清单 digest 校验失败/);
  assert.equal(requests.filter(url => url.includes('/blobs/')).length, 0);
  tamper = false;
  const unsupported = new Promise(resolve => { finish = resolve; });
  handler({ data: { repository: 'library/nginx', reference: 'other:1234', repoTag: 'nginx@other:1234', source: 'auto', platform: 'linux/amd64', filename: 'image.tar', version: 'test', sessionId: 'image-test' } });
  assert.match((await unsupported).error, /不支持或无效的镜像清单 digest/);
  tamper = true;
  const changedDirect = new Promise(resolve => { finish = resolve; });
  requests.length = 0;
  handler({ data: { repository: 'library/nginx', reference: directDigest, repoTag: `nginx@${directDigest}`, source: 'auto', platform: 'linux/amd64', filename: 'image.tar', version: 'test', sessionId: 'image-test' } });
  assert.match((await changedDirect).error, /清单 digest 校验失败/);
  assert.equal(requests.filter(url => url.includes('/blobs/')).length, 0);
  tamper = false;
  const missingVariant = new Promise(resolve => { finish = resolve; });
  handler({ data: { repository: 'library/nginx', reference: 'latest', repoTag: 'nginx:latest', source: 'auto', platform: 'linux/amd64/v2', filename: 'image.tar', version: 'test', sessionId: 'image-test' } });
  assert.match((await missingVariant).error, /镜像架构.*不匹配/);
  configText = JSON.stringify({ os: 'linux', architecture: 'arm64' });
  config.digest = digest(configText); config.size = Buffer.byteLength(configText);
  const changed = new Promise(resolve => { finish = resolve; });
  requests.length = 0;
  handler({ data: { repository: 'library/nginx', reference: 'latest', repoTag: 'nginx:latest', source: 'auto', platform: 'linux/amd64', filename: 'image.tar', version: 'test', sessionId: 'image-test' } });
  const changedResult = await changed;
  assert.equal(changedResult.ok, false);
  assert.match(changedResult.error, /镜像架构.*不匹配/);
  assert.equal(changedResult.retryable, false);
  assert.equal(changedResult.code, 'PLATFORM_CHANGED');
  assert.equal(requests.filter(url => url.includes('/blobs/')).length, 1, 'mismatch stops before downloading layers');
});

test('worker resumes interrupted layers via HTTP 206 without redownloading completed layers', async t => {
  const root = new MemoryDirectory();
  const jobs = await root.getDirectoryHandle('dockerboost-downloads', { create: true });
  await jobs.getDirectoryHandle('image-resume', { create: true });
  const storage = Object.getOwnPropertyDescriptor(navigator, 'storage');
  Object.defineProperty(navigator, 'storage', { configurable: true, value: { getDirectory: async () => root } });
  const oldSelf = globalThis.self;
  let handler, finish;
  const events = [];
  globalThis.self = { addEventListener(_type, callback) { handler = callback; }, postMessage(message) { events.push(message); if ('ok' in message) finish(message); } };
  t.after(() => { if (storage) Object.defineProperty(navigator, 'storage', storage); else delete navigator.storage; if (oldSelf === undefined) delete globalThis.self; else globalThis.self = oldSelf; });
  const digest = text => `sha256:${createHash('sha256').update(text).digest('hex')}`;
  const configText = JSON.stringify({ os: 'linux', architecture: 'amd64' });
  const stableText = 'stable-layer-content';
  const flakyText = '0123456789abcdefghij';
  const config = { digest: digest(configText), size: Buffer.byteLength(configText) };
  const stable = { digest: digest(stableText), size: Buffer.byteLength(stableText) };
  const flaky = { digest: digest(flakyText), size: Buffer.byteLength(flakyText) };
  const manifest = { schemaVersion: 2, mediaType: 'application/vnd.oci.image.manifest.v1+json', config, layers: [stable, flaky] };

  const blobCalls = new Map();
  const rangeHeaders = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.includes('/manifests/')) return new Response(JSON.stringify(manifest), { headers: { 'Content-Type': 'application/json' } });
    if (url.includes(config.digest)) return new Response(configText);
    if (url.includes(stable.digest)) {
      blobCalls.set('stable', (blobCalls.get('stable') || 0) + 1);
      return new Response(stableText);
    }
    if (url.includes(flaky.digest)) {
      const attempt = (blobCalls.get('flaky') || 0) + 1;
      blobCalls.set('flaky', attempt);
      const range = init?.headers?.Range || init?.headers?.range || null;
      rangeHeaders.push(range);
      if (attempt === 1) {
        let step = 0;
        return new Response(new ReadableStream({
          pull(controller) {
            if (step++ === 0) controller.enqueue(new TextEncoder().encode(flakyText.slice(0, 8)));
            else controller.error(new Error('network cut'));
          }
        }));
      }
      assert.equal(range, 'bytes=8-');
      assert.equal(init?.cache, 'no-store');
      const tail = flakyText.slice(8);
      return new Response(tail, {
        status: 206,
        headers: { 'Content-Range': `bytes 8-${flakyText.length - 1}/${flakyText.length}` }
      });
    }
    throw new Error(`unexpected url ${url}`);
  });

  await import(`../src/client/features/download/image-export-worker.js?resume=${Date.now()}`);
  const done = new Promise(resolve => { finish = resolve; });
  handler({ data: { repository: 'library/app', reference: 'latest', repoTag: 'app:latest', source: 'mirror-gcr', platform: 'linux/amd64', filename: 'app.tar', version: 'test', sessionId: 'image-resume', retryDelays: [0, 0, 0] } });
  const outcome = await done;
  assert.equal(outcome.ok, true, outcome.error);
  assert.equal(blobCalls.get('stable'), 1, 'completed layer must not be redownloaded');
  assert.equal(blobCalls.get('flaky'), 2);
  assert.deepEqual(rangeHeaders, [null, 'bytes=8-']);
  assert.ok(events.some(event => event.phase === 'download' && event.retryingLayers > 0));
  assert.ok(events.some(event => event.phase === 'download' && event.resumedLayers === 1));
  const archive = Buffer.from(await outcome.result.archive.arrayBuffer());
  const extracted = spawnSync('tar', ['-xOf', '-', `blobs/sha256/${flaky.digest.slice(7)}`], { input: archive });
  assert.equal(extracted.status, 0);
  assert.equal(extracted.stdout.toString(), flakyText);
});

test('worker falls back cleanly on HTTP 200 without Range, corrupted resume digest, idle timeout, and fixed source failures', async t => {
  const root = new MemoryDirectory();
  const jobs = await root.getDirectoryHandle('dockerboost-downloads', { create: true });
  await jobs.getDirectoryHandle('image-fallback', { create: true });
  const storage = Object.getOwnPropertyDescriptor(navigator, 'storage');
  Object.defineProperty(navigator, 'storage', { configurable: true, value: { getDirectory: async () => root } });
  const oldSelf = globalThis.self;
  let handler, finish;
  globalThis.self = { addEventListener(_type, callback) { handler = callback; }, postMessage(message) { if ('ok' in message) finish(message); } };
  t.after(() => { if (storage) Object.defineProperty(navigator, 'storage', storage); else delete navigator.storage; if (oldSelf === undefined) delete globalThis.self; else globalThis.self = oldSelf; });
  const digest = text => `sha256:${createHash('sha256').update(text).digest('hex')}`;
  const configText = JSON.stringify({ os: 'linux', architecture: 'amd64' });
  const layerText = 'abcdefghijklmnopqrst';
  const config = { digest: digest(configText), size: Buffer.byteLength(configText) };
  const layer = { digest: digest(layerText), size: Buffer.byteLength(layerText) };
  const manifest = { schemaVersion: 2, mediaType: 'application/vnd.oci.image.manifest.v1+json', config, layers: [layer] };

  await import(`../src/client/features/download/image-export-worker.js?fallback=${Date.now()}`);

  // Case 1: upstream ignores Range and returns 200 full body after an idle stall.
  let attempts = 0;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.includes('/manifests/')) return new Response(JSON.stringify(manifest));
    if (url.includes(config.digest)) return new Response(configText);
    attempts++;
    if (attempts === 1) {
      let sent = false;
      return new Response(new ReadableStream({
        pull(controller) {
          if (!sent) { sent = true; controller.enqueue(new TextEncoder().encode(layerText.slice(0, 5))); }
          // Stall intentionally to trigger idleTimeoutMs.
        }
      }));
    }
    assert.equal(init?.headers?.Range, 'bytes=5-');
    return new Response(layerText, { status: 200 });
  });
  let done = new Promise(resolve => { finish = resolve; });
  handler({ data: { repository: 'library/app', reference: 'latest', repoTag: 'app:latest', source: 'auto', platform: 'linux/amd64', filename: 'app.tar', version: 'test', sessionId: 'image-fallback', retryDelays: [0, 0, 0], idleTimeoutMs: 30 } });
  let outcome = await done;
  assert.equal(outcome.ok, true, outcome.error);
  assert.equal(attempts, 2);

  // Case 2: corrupted resumed bytes trigger full clean retry, and fixed source falls back to auto after 2 failures.
  const seenSources = [];
  attempts = 0;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.includes('/manifests/')) return new Response(JSON.stringify(manifest));
    if (url.includes(config.digest)) return new Response(configText);
    attempts++;
    seenSources.push(new URL(url, 'https://example.com').searchParams.get('source'));
    if (attempts === 1) {
      return new Response(layerText.slice(0, 6)); // truncated stream (6 < 20)
    }
    if (attempts === 2) {
      assert.equal(init?.headers?.Range, 'bytes=6-');
      // Return wrong bytes for the resumed tail so SHA-256 fails after resume.
      const badTail = 'X'.repeat(layerText.length - 6);
      return new Response(badTail, { status: 206, headers: { 'Content-Range': `bytes 6-${layerText.length - 1}/${layerText.length}` } });
    }
    assert.equal(init?.headers?.Range, undefined, 'after digest mismatch, retry restarts from byte 0');
    return new Response(layerText, { status: 200 });
  });
  done = new Promise(resolve => { finish = resolve; });
  handler({ data: { repository: 'library/app', reference: 'latest', repoTag: 'app:latest', source: 'mirror-gcr', platform: 'linux/amd64', filename: 'app.tar', version: 'test', sessionId: 'image-fallback', retryDelays: [0, 0, 0, 0] } });
  outcome = await done;
  assert.equal(outcome.ok, true, outcome.error);
  assert.deepEqual(seenSources, ['mirror-gcr', 'mirror-gcr', 'auto']);
});
