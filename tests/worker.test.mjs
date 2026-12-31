import { config } from '../config.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const { outputFiles } = await build({ entryPoints: ['src/api/platforms/cloudflare.ts'], bundle: true, write: false, format: 'esm', platform: 'neutral' });
const { default: worker } = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`);
const env = { ASSETS: { fetch: async () => new Response('static page') } };
const request = (path, options) => worker.fetch(new Request(`https://example.com${path}`, options), env);

test('health, static fallback, method guards', async () => {
  assert.equal((await (await request('/api/health')).json()).registry, 'mirror.gcr.io');
  assert.equal(await (await request('/')).text(), 'static page');
  for (const path of ['/api/health', '/api/sources', '/api/platforms', '/api/inspect', '/api/download-plan']) {
    const response = await request(path, { method: 'POST' });
    assert.equal(response.status, 405);
    assert.equal(response.headers.get('allow'), 'GET');
  }
  assert.equal((await request('/api/missing')).status, 404);
  assert.equal((await request('/api/missing')).headers.get('content-type'), 'application/json');
});

test('metadata APIs reject incomplete image references before contacting a registry', async t => {
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async () => { requests++; throw new Error('unexpected request'); });
  for (const image of [':latest', 'nginx:', 'nginx@', 'owner//image', 'owner/../image', 'owner/./image', 'nginx@sha256:abc/extra']) {
    const response = await request(`/api/inspect?source=mirror.gcr.io&image=${encodeURIComponent(image)}`);
    assert.equal(response.status, 400, image);
  }
  assert.equal(requests, 0);
});

test('tagged digest metadata requests use the repository without the tag', async t => {
  const digest = `sha256:${'a'.repeat(64)}`;
  const paths = [];
  t.mock.method(globalThis, 'fetch', async url => {
    paths.push(new URL(url).pathname);
    return Response.json({ schemaVersion: 2, manifests: [] });
  });
  const response = await request(`/api/platforms?source=mirror.gcr.io&image=${encodeURIComponent(`nginx:stable@${digest}`)}`);
  assert.equal(response.status, 200);
  assert.deepEqual(paths, [`/v2/library/nginx/manifests/${digest}`]);
});

test('terminal plans retain qualified names and tags while resolving digest repository paths', async t => {
  const sourceEnv = { ...env, IMAGE_SOURCES: JSON.stringify([{ host: 'ghcr.io', label: 'GHCR', naming: 'native' }]) };
  const digest = `sha256:${'a'.repeat(64)}`;
  const config = { digest: `sha256:${'b'.repeat(64)}`, size: 3 };
  const image = `ghcr.io/owner/image:stable@${digest}`;
  const paths = [];
  t.mock.method(globalThis, 'fetch', async url => {
    const path = new URL(url).pathname; paths.push(path);
    return path.includes('/blobs/') ? Response.json({ os: 'linux', architecture: 'amd64' }) : Response.json({ schemaVersion: 2, config, layers: [] });
  });
  const query = `image=${encodeURIComponent(image)}&source=ghcr.io`;
  const planResponse = await worker.fetch(new Request(`https://example.com/api/download-plan?${query}`), sourceEnv);
  assert.equal(planResponse.status, 200);
  const plan = await planResponse.json();
  assert.equal(plan.image, image);
  assert.equal(plan.repository, 'owner/image');
  assert.ok(plan.filename.startsWith('ghcr.io_owner_image_stable_sha256_'));
  assert.ok(paths.includes(`/v2/owner/image/manifests/${digest}`));
});

test('source list has a short cache', async () => {
  const sources = await request('/api/sources');
  assert.equal(sources.headers.get('cache-control'), 'public, max-age=300, s-maxage=3600');
  const first = (await sources.json()).sources[0];
  assert.equal(first.naming, 'docker-hub');
  assert.equal(first.requiresNamespace, false);
  assert.equal(first.example, 'nginx:latest');
});

test('a configured source controls repository naming and the client source metadata', async (t) => {
  const sourceEnv = { ...env, IMAGE_SOURCES: JSON.stringify([
    { host: 'custom.example', label: 'Custom', naming: 'docker-hub', requiresNamespace: false, example: 'alpine:3' }
  ]) };
  const response = await worker.fetch(new Request('https://example.com/api/sources'), sourceEnv);
  assert.deepEqual((await response.json()).sources, [
    { host: 'custom.example', label: 'Custom', naming: 'docker-hub', requiresNamespace: false, example: 'alpine:3' }
  ]);
  t.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(String(url), 'https://custom.example/v2/library/alpine/manifests/3');
    return Response.json({ schemaVersion: 2, manifests: [] });
  });
  const manifest = await worker.fetch(new Request('https://example.com/api/platforms?image=alpine:3&source=custom.example'), sourceEnv);
  assert.equal(manifest.status, 200);
});

test('platform response preserves upstream bytes and headers', async (t) => {
  const raw = '{ "schemaVersion": 2, "manifests": [] }';
  t.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(String(url), 'https://mirror.gcr.io/v2/library/nginx/manifests/latest');
    return new Response(raw, { headers: { 'x-upstream': 'retained' } });
  });
  const response = await request('/api/platforms?image=nginx:latest');
  assert.equal(await response.text(), raw);
  assert.equal(response.headers.get('x-upstream'), 'retained');
});

test('single-platform responses include the platform without a second browser request', async (t) => {
  const config = { digest: `sha256:${'a'.repeat(64)}`, size: 3 };
  const paths = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    paths.push(new URL(url).pathname);
    return paths.length === 1
      ? Response.json({ schemaVersion: 2, config })
      : Response.json({ os: 'linux', architecture: 'arm64', variant: 'v8' });
  });
  const response = await request('/api/platforms?image=nginx:latest');
  assert.deepEqual((await response.json()).platforms, ['linux/arm64/v8']);
  assert.deepEqual(paths, [
    '/v2/library/nginx/manifests/latest',
    `/v2/library/nginx/blobs/${config.digest}`
  ]);
});

test('platform lookup preserves a valid manifest when its optional config request fails', async t => {
  const raw = JSON.stringify({ schemaVersion: 2, config: { digest: `sha256:${'a'.repeat(64)}`, size: 3 }, layers: [] });
  let mode = 'network';
  t.mock.method(globalThis, 'fetch', async url => {
    if (String(url).includes('/manifests/')) return new Response(raw, { headers: { 'x-upstream': 'retained' } });
    if (mode === 'network') throw new Error('connection failed');
    return new Response('unavailable', { status: 503 });
  });
  for (mode of ['network', 'http']) {
    const response = await request('/api/platforms?image=nginx:latest&source=mirror.gcr.io');
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('x-upstream'), 'retained');
    assert.equal(await response.text(), raw);
  }
});

test('platform lookup does not return a fallback manifest when config reading is cancelled', async t => {
  const config = { digest: `sha256:${'a'.repeat(64)}`, size: 3 };
  let notify;
  const started = new Promise(resolve => { notify = resolve; });
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (String(url).includes('/manifests/')) return Response.json({ schemaVersion: 2, config, layers: [] });
    return new Response(new ReadableStream({ start(controller) {
      init.signal.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError')), { once: true });
      notify();
    } }));
  });
  const controller = new AbortController();
  const pending = worker.fetch(new Request('https://example.com/api/platforms?image=nginx&source=mirror.gcr.io', { signal: controller.signal }), env);
  await started;
  controller.abort();
  assert.notEqual((await pending).status, 200);
});

test('download endpoints reject an unverified platform when single-manifest config lookup fails', async t => {
  const config = { digest: `sha256:${'a'.repeat(64)}`, size: 3 };
  let mode = 'network';
  t.mock.method(globalThis, 'fetch', async url => {
    if (String(url).includes('/manifests/')) return Response.json({ schemaVersion: 2, config, layers: [] });
    if (mode === 'network') throw new Error('connection failed');
    if (mode === 'malformed') return new Response('not json');
    return new Response('unavailable', { status: 503 });
  });
  for (mode of ['network', 'malformed', 'http']) {
    const inspect = await request('/api/inspect?image=nginx&source=mirror.gcr.io&platform=linux%2Farm64');
    assert.equal((await inspect.json()).platform, 'linux/arm64');
    const response = await request(`/api/download-plan?image=nginx&source=mirror.gcr.io&platform=linux%2Farm64`);
    assert.equal(response.status, 502, mode);
    assert.match((await response.json()).error, /无法确认镜像架构/);
  }
});

test('single-manifest metadata propagates cancellation while reading optional config', async t => {
  const config = { digest: `sha256:${'a'.repeat(64)}`, size: 3 };
  let notify;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (String(url).includes('/manifests/')) return Response.json({ schemaVersion: 2, config, layers: [] });
    return new Response(new ReadableStream({ start(controller) {
      init.signal.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError')), { once: true });
      notify();
    } }));
  });
  for (const endpoint of ['/api/inspect', '/api/download-plan']) {
    const started = new Promise(resolve => { notify = resolve; });
    const controller = new AbortController();
    const pending = worker.fetch(new Request(`https://example.com${endpoint}?image=nginx&source=mirror.gcr.io`, { signal: controller.signal }), env);
    await started;
    controller.abort();
    assert.notEqual((await pending).status, 200, endpoint);
  }
});

test('inspection reports the selected platform compressed image size', async (t) => {
  const amd64Digest = `sha256:${'a'.repeat(64)}`;
  const arm64Digest = `sha256:${'b'.repeat(64)}`;
  t.mock.method(globalThis, 'fetch', async (url) => {
    const path = new URL(url).pathname;
    if (path.endsWith('/manifests/latest')) return Response.json({ schemaVersion: 2, manifests: [
      { digest: amd64Digest, size: 999, platform: { os: 'linux', architecture: 'amd64' } },
      { digest: arm64Digest, size: 999, platform: { os: 'linux', architecture: 'arm64' } }
    ] });
    assert.ok(path.endsWith(`/manifests/${arm64Digest}`));
    return Response.json({ schemaVersion: 2, config: { digest: `sha256:${'c'.repeat(64)}`, size: 40 }, layers: [
      { digest: `sha256:${'d'.repeat(64)}`, size: 100 },
      { digest: `sha256:${'e'.repeat(64)}`, size: 200 }
    ] });
  });
  const response = await request('/api/inspect?image=nginx:latest&platform=linux/arm64&source=mirror.gcr.io');
  assert.equal(response.status, 200);
  assert.equal((await response.json()).sizeBytes, 340);
});

test('blob proxy forwards ranges without buffering the response', async (t) => {
  let source;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(new URL(url).searchParams.has('version'), false);
    assert.equal(init.headers.get('range'), 'bytes=0-2');
    source = new Response('abc', { status: 206, headers: { 'content-range': 'bytes 0-2/9' } });
    return source;
  });
  const response = await request('/v2/library/nginx/blobs/sha256:abc?version=current', { headers: { range: 'bytes=0-2' } });
  assert.equal(response.status, 206);
  assert.equal(response.body, source.body);
  assert.equal(response.headers.get('content-range'), 'bytes 0-2/9');
  assert.equal(await response.text(), 'abc');
});

test('download plan resolves platforms without fetching layers', async (t) => {
  const config = { digest: `sha256:${'a'.repeat(64)}`, size: 3 };
  const layer = { digest: `sha256:${'b'.repeat(64)}`, size: 3 };
  const paths = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    paths.push(new URL(url).pathname);
    if (paths.length === 1) return Response.json({ manifests: [{ digest: 'sha256:selected', platform: { os: 'linux', architecture: 'arm64', variant: 'v8' } }] });
    return Response.json({ schemaVersion: 2, config, layers: [layer] });
  });
  const response = await request('/api/download-plan?image=nginx:latest&platform=linux/arm64/v8');
  assert.equal(response.status, 200);
  assert.equal((await response.json()).filename, 'nginx_latest_linux_arm64_v8.tar');
  assert.equal(paths.length, 2);
  assert.ok(paths.every(path => path.includes('/manifests/')));
});

test('download plan omits Docker Hub library namespace from archive filenames', async (t) => {
  const config = { digest: `sha256:${'a'.repeat(64)}`, size: 3 };
  const layer = { digest: `sha256:${'b'.repeat(64)}`, size: 3 };
  t.mock.method(globalThis, 'fetch', async url => String(url).includes('/blobs/')
    ? Response.json({ os: 'linux', architecture: 'arm64', variant: 'v8' })
    : Response.json({ schemaVersion: 2, config, layers: [layer] }));
  const response = await request('/api/download-plan?image=library/postgres:18&platform=linux/arm64/v8');
  assert.equal(response.status, 200);
  assert.equal((await response.json()).filename, 'postgres_18_linux_arm64_v8.tar');
});

test('automatic source selection returns the first successful configured source', async (t) => {
  const sourceEnv = {
    ...env,
    IMAGE_SOURCES: JSON.stringify([
      { host: 'miss.example', label: 'Slow miss' },
      { host: 'hit.example', label: 'Fast hit' }
    ])
  };
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (new URL(url).hostname === 'miss.example') return new Response('missing', { status: 404 });
    return new Response('{"schemaVersion":2,"manifests":[]}', { headers: { 'content-type': 'application/json' } });
  });
  const response = await worker.fetch(new Request('https://example.com/api/platforms?image=nginx:latest&source=auto'), sourceEnv);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-dockerboost-source'), 'hit.example');
});

test('automatic source selection uses native repository paths outside Docker Hub mirrors', async (t) => {
  const sourceEnv = {
    ...env,
    IMAGE_SOURCES: JSON.stringify([
      { host: 'mirror.example', label: 'Mirror', naming: 'docker-hub' },
      { host: 'k8s.example', label: 'Kubernetes' }
    ])
  };
  const paths = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    const parsed = new URL(url);
    paths.push(`${parsed.hostname}${parsed.pathname}`);
    return parsed.hostname === 'k8s.example' && parsed.pathname === '/v2/kube-proxy/manifests/v1.28.4'
      ? Response.json({ schemaVersion: 2, manifests: [] })
      : new Response('missing', { status: 404 });
  });
  const response = await worker.fetch(new Request('https://example.com/api/platforms?image=kube-proxy:v1.28.4&source=auto'), sourceEnv);
  assert.equal(response.status, 200, await response.text());
  assert.deepEqual(paths, [
    'mirror.example/v2/library/kube-proxy/manifests/v1.28.4',
    'k8s.example/v2/kube-proxy/manifests/v1.28.4'
  ]);
});

test('reserved source paths select the upstream without stealing ordinary namespaces', async (t) => {
  const sourceEnv = { ...env, IMAGE_SOURCES: JSON.stringify([{ host: 'upstream.example', label: 'Hub' }]) };
  const paths = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    paths.push(String(url));
    return new Response('manifest');
  });
  const response = await worker.fetch(new Request('https://example.com/v2/r/upstream.example/library/nginx/manifests/latest'), sourceEnv);
  assert.equal(await response.text(), 'manifest');
  await worker.fetch(new Request('https://example.com/v2/hub/team/app/manifests/latest?source=upstream.example'), sourceEnv);
  await worker.fetch(new Request('https://example.com/v2/dkbst/hub/team/app/manifests/latest?source=upstream.example'), sourceEnv);
  assert.deepEqual(paths, [
    'https://upstream.example/v2/library/nginx/manifests/latest',
    'https://upstream.example/v2/hub/team/app/manifests/latest',
    'https://upstream.example/v2/dkbst/hub/team/app/manifests/latest'
  ]);
  assert.equal((await worker.fetch(new Request('https://example.com/v2/r/upstream.example/team/app/manifests/latest?source=other'), sourceEnv)).status, 400);
});

test('auto source uses the same native repository for platforms, inspection, and download plans', async (t) => {
  const sourceEnv = { ...env, IMAGE_SOURCES: JSON.stringify([
    { host: 'mirror.example', label: 'Mirror', naming: 'docker-hub' },
    { host: 'k8s.example', label: 'K8S' }
  ]) };
  const config = { digest: `sha256:${'a'.repeat(64)}`, size: 3 };
  const layer = { digest: `sha256:${'b'.repeat(64)}`, size: 3 };
  const paths = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    const parsed = new URL(url);
    paths.push(`${parsed.hostname}${parsed.pathname}`);
    if (parsed.hostname !== 'k8s.example' || parsed.pathname.includes('/library/')) return new Response('missing', { status: 404 });
    if (parsed.pathname.endsWith('/manifests/v1')) return Response.json({ schemaVersion: 2, config, layers: [layer] });
    if (parsed.pathname.endsWith(`/blobs/${config.digest}`)) return Response.json({ os: 'linux', architecture: 'amd64' });
    return new Response('missing', { status: 404 });
  });
  const base = 'https://example.com';
  const query = 'image=kube-proxy:v1&source=auto';
  const platforms = await worker.fetch(new Request(`${base}/api/platforms?${query}`), sourceEnv);
  assert.equal(platforms.status, 200);
  assert.deepEqual((await platforms.json()).platforms, ['linux/amd64']);
  const inspection = await worker.fetch(new Request(`${base}/api/inspect?${query}`), sourceEnv);
  assert.equal(inspection.status, 200);
  assert.equal((await inspection.json()).source, 'k8s.example');
  const plan = await worker.fetch(new Request(`${base}/api/download-plan?${query}`), sourceEnv);
  assert.equal(plan.status, 200);
  assert.equal((await plan.json()).repository, 'kube-proxy');
  assert.ok(paths.some((path) => path === 'k8s.example/v2/kube-proxy/manifests/v1'));
  assert.ok(!paths.some((path) => path === 'k8s.example/v2/library/kube-proxy/manifests/v1'));
});

test('qualified registry references pin their source and preserve the native repository', async (t) => {
  const paths = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    paths.push(String(url));
    return Response.json({ schemaVersion: 2, manifests: [] });
  });
  const response = await request('/api/platforms?image=ghcr.io%2Fteam%2Fapp%3A1&source=auto');
  assert.equal(response.status, 200);
  assert.deepEqual(paths, ['https://ghcr.io/v2/team/app/manifests/1']);
  const hub = await request('/api/platforms?image=docker.io%2Fnginx%3Alatest&source=auto');
  assert.equal(hub.status, 200);
  assert.equal(paths.at(-1), 'https://mirror.gcr.io/v2/library/nginx/manifests/latest');
  assert.equal((await request('/api/platforms?image=ghcr.io%2Fteam%2Fapp%3A1&source=registry.k8s.io')).status, 400);
  assert.equal((await request('/api/platforms?image=docker.io%2Fnginx%3Alatest&source=registry.k8s.io')).status, 200);
  assert.equal(paths.at(-1), 'https://registry.k8s.io/v2/nginx/manifests/latest');
  assert.equal((await request('/api/platforms?image=unknown.example%2Fteam%2Fapp%3A1')).status, 200);
  assert.equal(paths.at(-1), 'https://mirror.gcr.io/v2/team/app/manifests/1');
});

test('metadata lookups reuse one source configuration through fallback and config fetch', async t => {
  let reads = 0;
  const bindings = { get IMAGE_SOURCES() {
    reads++;
    return [
      { host: 'first.example', label: 'First', naming: 'docker-hub' },
      { host: 'second.example', label: 'Second' }
    ];
  } };
  const urls = [];
  t.mock.method(globalThis, 'fetch', async url => {
    urls.push(String(url));
    if (url.hostname === 'first.example') return new Response(null, { status: 404 });
    return Response.json(url.pathname.includes('/blobs/') ? { os: 'linux', architecture: 'amd64' }
      : { config: { digest: 'sha256:abc', size: 20 }, layers: [] });
  });
  for (const endpoint of ['platforms', 'inspect']) {
    reads = urls.length = 0;
    const response = await worker.fetch(new Request(`https://example.com/api/${endpoint}?image=nginx`), bindings);
    assert.equal(response.status, 200);
    assert.equal(reads, 1);
    assert.deepEqual(urls, [
      'https://first.example/v2/library/nginx/manifests/latest',
      'https://second.example/v2/nginx/manifests/latest',
      'https://second.example/v2/nginx/blobs/sha256:abc'
    ]);
    await response.json();
  }
});

test('discarded upstream manifest errors release their response streams', async t => {
  let cancelled = 0;
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.pathname.endsWith('/manifests/index')) {
      return Response.json({ manifests: [{ digest: 'sha256:abc', platform: { os: 'linux', architecture: 'amd64' } }] });
    }
    return new Response(new ReadableStream({ cancel() { cancelled++; } }), { status: 504 });
  });
  for (const query of ['platforms?image=nginx', 'inspect?image=nginx', 'inspect?image=nginx:index']) {
    const response = await request(`/api/${query}&source=mirror.gcr.io`);
    assert.equal(response.status, 504);
  }
  assert.equal(cancelled, 3);
});

test('API errors retain distinct client, missing, and upstream statuses', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response('missing', { status: 404 }));
  assert.equal((await request('/api/inspect?image=nginx:latest&source=mirror.gcr.io')).status, 404);
  const missingPlatform = await request('/api/platforms?image=nginx:latest&source=mirror.gcr.io');
  assert.equal(missingPlatform.status, 404);
  assert.match((await missingPlatform.json()).error, /404/);
  assert.equal((await request('/api/inspect?image=%21')).status, 400);
  assert.equal((await request('/api/inspect?image=..%2Fadmin')).status, 400);
  t.mock.restoreAll();
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('offline'); });
  assert.equal((await request('/api/inspect?image=nginx:latest&source=mirror.gcr.io')).status, 502);
});


test('digest blobs allow one-day browser caching while errors and upstream restrictions are preserved', async t => {
  const path = `/v2/library/nginx/blobs/sha256:${'a'.repeat(64)}`;
  let upstream;
  t.mock.method(globalThis, 'fetch', async () => upstream);
  upstream = new Response('blob');
  const cached = await request(path + '?source=mirror.gcr.io');
  assert.equal(cached.headers.get('cache-control'), 'private, max-age=86400');
  assert.equal(cached.body, upstream.body);
  upstream = new Response('bl', { status: 206, headers: { 'content-range': 'bytes 0-1/4' } });
  const partial = await request(path + '?source=mirror.gcr.io', { headers: { range: 'bytes=0-1' } });
  assert.equal(partial.status, 206);
  assert.equal(partial.headers.get('cache-control'), 'no-store');
  assert.equal(partial.headers.get('content-range'), 'bytes 0-1/4');
  upstream = new Response('blob', { headers:{ 'cache-control':'no-store' } });
  assert.equal((await request(path + '?source=mirror.gcr.io')).headers.get('cache-control'),'no-store');
  upstream = new Response('missing', { status:404 });
  assert.equal((await request(path + '?source=mirror.gcr.io')).headers.get('cache-control'),null);
  upstream = new Response('manifest');
  assert.equal((await request('/v2/library/nginx/manifests/latest?source=mirror.gcr.io')).headers.get('cache-control'),null);
});

test('every GET API preserves explicit 405/Allow including HEAD without contacting upstream', async t => {
  t.mock.method(globalThis, 'fetch', () => { assert.fail('method rejection must happen before upstream work'); });
  const paths = ['/api/install/k3s/catalog', '/api/install/k3s/asset', '/api/install/k3s/helm/catalog', '/api/install/k3s/helm/asset', '/api/install/catalog', '/api/install/asset', '/api/health', '/api/sources', '/api/platforms', '/api/inspect', '/api/download-plan'];
  for (const path of paths) for (const method of ['HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
    const response = await request(path, { method });
    assert.equal(response.status, 405, `${method} ${path}`);
    assert.equal(response.headers.get('allow'), 'GET');
  }
});

test('unknown API paths and trailing slashes stay JSON 404 while other paths use assets', async () => {
  for (const path of ['/api', '/api/share', '/api/save', '/api/download-script', '/api/unknown', '/api/install/unknown', '/api/install/plan', '/api/install/script', '/api/health/', '/api/install/catalog/']) {
    for (const method of ['GET', 'POST']) {
      const response = await request(path, { method });
      assert.equal(response.status, 404, `${method} ${path}`);
      assert.deepEqual(await response.json(), { error: '接口不存在' });
    }
  }
  for (const path of ['/deep/link', '/api-other', '/v20']) assert.equal(await (await request(path)).text(), 'static page');
});

test('Registry routing preserves HEAD and streaming upload bodies instead of applying API guards', async t => {
  const paths = [];
  const upload = new Request('https://example.com/v2/team/image/blobs/uploads/id', { method: 'PATCH', body: 'payload', duplex: 'half' });
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    paths.push(new URL(url).pathname);
    if (init.method === 'PATCH') {
      assert.equal(init.body, upload.body);
      assert.equal(await new Response(init.body).text(), 'payload');
      return new Response(null, { status: 202 });
    }
    assert.equal(init.method, 'HEAD');
    return new Response(null, { headers: { 'Docker-Content-Digest': 'sha256:test' } });
  });
  assert.equal((await worker.fetch(upload, env)).status, 202);
  for (const path of ['/v2', '/v2/', '/v2/team/image/manifests/latest']) {
    const response = await request(path, { method: 'HEAD' });
    assert.equal(response.status, 200); assert.equal(response.body, null);
    assert.equal(response.headers.get('Docker-Content-Digest'), 'sha256:test');
  }
  assert.deepEqual(paths, ['/v2/team/image/blobs/uploads/id', '/v2', '/v2/', '/v2/team/image/manifests/latest']);
});

test('unexpected handler failures still use the shared JSON 500 response', async () => {
  const response = await worker.fetch(new Request('https://example.com/asset'), { ASSETS: { fetch: async () => { throw new Error('asset failure'); } } });
  assert.equal(response.status, 500); assert.deepEqual(await response.json(), { error: 'asset failure' });
});


test('registry defaults come from config.js and JSON arrays or strings fully override them', async () => {
  const defaults = (await (await request('/api/sources')).json()).sources;
  assert.deepEqual(defaults, config.imageSources.map(source => ({ naming: 'native', requiresNamespace: false, ...source })));
  const custom = [{ host: 'custom.example', label: 'Custom JSON', naming: 'native', requiresNamespace: true }];
  for (const value of [custom, JSON.stringify(custom)]) {
    const response = await worker.fetch(new Request('https://example.com/api/sources'), { ...env, IMAGE_SOURCES: value });
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).sources, [{ host: 'custom.example', label: 'Custom JSON', naming: 'native', requiresNamespace: true }]);
  }
});

test('invalid JSON source overrides fail instead of silently using defaults', async () => {
  const source = { host: 'upstream.example', label: 'Custom' };
  for (const value of [
    [], {}, 'not json', 'null', [null], [source, { ...source, label: 'Duplicate' }],
    ...['auto', '-invalid.example', 'x'.repeat(64) + '.example', 'a..example', 'a.example:65536', 'a.example:0', 'a.example:443', 'a_b.example'].map(host => [{ ...source, host }]),
    ...['http://upstream.example', 'https://upstream.example/path', 'https://user@upstream.example',
      'https://upstream.example/?x=1'].map(host => [{ ...source, host }]),
    [{ ...source, label: 42 }], [{ ...source, label: '  ' }]
  ]) {
    const response = await worker.fetch(new Request('https://example.com/api/sources'), { ...env, IMAGE_SOURCES: value });
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), { error: 'IMAGE_SOURCES 配置无效' });
  }
});


test('registry proxy propagates cancellation to automatic and selected sources', async t => {
  const sourceEnv = { ...env, IMAGE_SOURCES: JSON.stringify([
    { host: 'one.example', label: 'One' },
    { host: 'two.example', label: 'Two' }
  ]) };
  let start;
  let started = new Promise(resolve => { start = resolve; });
  const signals = [];
  t.mock.method(globalThis, 'fetch', (_url, init) => new Promise((_resolve, reject) => {
    signals.push(init.signal); start();
    init.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
  }));
  for (const suffix of ['?source=one.example', '?source=auto']) {
    const controller = new AbortController();
    const pending = worker.fetch(new Request(`https://example.com/v2/library/nginx/manifests/latest${suffix}`, { signal: controller.signal }), sourceEnv);
    await started;
    controller.abort();
    await pending;
    assert.equal(signals.at(-1).aborted, true);
    started = new Promise(resolve => { start = resolve; });
  }
});

test('cancelling automatic source selection aborts every concurrent upstream attempt', async t => {
  const sourceEnv = { ...env, IMAGE_SOURCES: JSON.stringify([
    { host: 'one.example', label: 'One' },
    { host: 'two.example', label: 'Two' }
  ]) };
  const signals = [];
  let bothStarted;
  const ready = new Promise(resolve => { bothStarted = resolve; });
  t.mock.method(globalThis, 'fetch', (_url, init) => new Promise((_resolve, reject) => {
    signals.push(init.signal);
    if (signals.length === 2) bothStarted();
    init.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
  }));
  const controller = new AbortController();
  const pending = worker.fetch(new Request('https://example.com/v2/library/nginx/manifests/latest?source=auto', { signal: controller.signal }), sourceEnv);
  await ready;
  controller.abort();
  await pending;
  assert.equal(signals.length, 2);
  assert.ok(signals.every(signal => signal.aborted));
});


test('inspection counts each blob digest once and reports conflicting sizes as unknown', async t => {
  const config = { digest: `sha256:${'a'.repeat(64)}`, size: 40 };
  const layer = { digest: `sha256:${'b'.repeat(64)}`, size: 100 };
  let conflict = false;
  t.mock.method(globalThis, 'fetch', async url => {
    if (new URL(url).pathname.includes('/blobs/')) return Response.json({ os: 'linux', architecture: 'amd64' });
    return Response.json({ schemaVersion: 2, config, layers: [layer, { ...layer, size: conflict ? 101 : 100 }] });
  });
  let response = await request('/api/inspect?image=nginx:latest&source=mirror.gcr.io');
  let data = await response.json();
  assert.equal(data.layers, 2);
  assert.equal(data.sizeBytes, 140);
  conflict = true;
  response = await request('/api/inspect?image=nginx:latest&source=mirror.gcr.io');
  data = await response.json();
  assert.equal(data.sizeBytes, null);
});

test('inspection reports unknown size for malformed layer descriptors', async t => {
  const config = { digest: `sha256:${'a'.repeat(64)}`, size: 40 };
  let layer = null;
  t.mock.method(globalThis, 'fetch', async url => new URL(url).pathname.includes('/blobs/')
    ? Response.json({ os: 'linux', architecture: 'amd64' })
    : Response.json({ schemaVersion: 2, config, layers: [layer] }));
  for (layer of [null, { digest: 123, size: 10 }]) {
    const response = await request('/api/inspect?image=nginx:latest&source=mirror.gcr.io');
    assert.equal(response.status, 200);
    assert.equal((await response.json()).sizeBytes, null);
  }
});

test('download plans reject invalid blobs and preserve repeated layers in archive order', async t => {
  const config = { digest: `sha256:${'a'.repeat(64)}`, size: 3 };
  const layer = { digest: `sha256:${'b'.repeat(64)}`, size: 4 };
  let extra = layer;
  t.mock.method(globalThis, 'fetch', async url => String(url).includes('/blobs/')
    ? Response.json({ os: 'linux', architecture: 'amd64' })
    : Response.json({ schemaVersion: 2, config, layers: [layer, extra] }));
  const plan = () => request('/api/download-plan?image=nginx&source=mirror.gcr.io');
  const response = await plan();
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual((await response.json()).layers, [layer, layer]);
  const digest = `sha256:${'c'.repeat(64)}`;
  for (extra of [null, { ...layer, size: 5 }, { digest: 'bad', size: 1 }, { digest, size: -1 },
    { digest, size: 0.1 }, { digest, size: Number.MAX_SAFE_INTEGER }]) {
    assert.equal((await plan()).status, 502);
  }
});

test('cancelling metadata and download-plan requests aborts nested registry lookups', async t => {
  const digest = `sha256:${'a'.repeat(64)}`;
  let notify, mode;
  let started;
  const signals = [];
  t.mock.method(globalThis, 'fetch', (url, init) => {
    const path = new URL(url).pathname;
    const first = path.endsWith('/manifests/latest');
    if (first) {
      return Promise.resolve(Response.json(mode === 'plan'
        ? { schemaVersion: 2, manifests: [{ digest, platform: { os: 'linux', architecture: 'amd64' } }] }
        : { schemaVersion: 2, config: { digest, size: 3 }, layers: [] }));
    }
    return new Promise((_resolve, reject) => {
      signals.push(init.signal); notify();
      init.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
    });
  });
  for (const [current, path] of [
    ['platform', '/api/platforms?image=nginx&source=mirror.gcr.io'],
    ['inspect', '/api/inspect?image=nginx&source=mirror.gcr.io'],
    ['plan', '/api/download-plan?image=nginx&source=mirror.gcr.io']
  ]) {
    mode = current; started = new Promise(resolve => { notify = resolve; });
    const controller = new AbortController();
    const pending = worker.fetch(new Request(`https://example.com${path}`, { signal: controller.signal }), env);
    await started; controller.abort(); await pending;
    assert.equal(signals.at(-1).aborted, true, current);
  }
});

test('automatic source selection releases discarded failure bodies', async t => {
  const sourceEnv = { ...env, IMAGE_SOURCES: JSON.stringify([
    { host: 'miss.example', label: 'Miss' },
    { host: 'hit.example', label: 'Hit' }
  ]) };
  let cancelled = false;
  t.mock.method(globalThis, 'fetch', async url => {
    if (new URL(url).hostname === 'miss.example') return new Response(new ReadableStream({ cancel() { cancelled = true; } }), { status: 404 });
    return Response.json({ schemaVersion: 2, manifests: [] });
  });
  const response = await worker.fetch(new Request('https://example.com/api/platforms?image=nginx&source=auto'), sourceEnv);
  assert.equal(response.status, 200);
  assert.equal(cancelled, true);
});

test('successful Registry authentication releases the discarded challenge body', async t => {
  let calls = 0, cancelled = false;
  t.mock.method(globalThis, 'fetch', async url => {
    if (new URL(url).hostname === 'auth.example') return Response.json({ token: 'test-token' });
    if (calls++ === 0) return new Response(new ReadableStream({ cancel() { cancelled = true; } }), { status: 401, headers: { 'www-authenticate': 'Bearer realm="https://auth.example/token"' } });
    return Response.json({ schemaVersion: 2, manifests: [] });
  });
  const response = await request('/api/platforms?image=nginx&source=mirror.gcr.io');
  assert.equal(response.status, 200);
  assert.equal(cancelled, true);
});

test('platform resolution prefers exact matches and accepts variants only for generic requests', async t => {
  const config = { digest: `sha256:${'c'.repeat(64)}`, size: 3 };
  const layer = { digest: `sha256:${'d'.repeat(64)}`, size: 3 };
  const variantDigest = `sha256:${'a'.repeat(64)}`;
  const exactDigest = `sha256:${'b'.repeat(64)}`;
  let mode = 'direct', requested = [];
  t.mock.method(globalThis, 'fetch', async url => {
    const path = new URL(url).pathname; requested.push(path);
    if (path.includes('/blobs/')) return Response.json({ os: 'linux', architecture: 'arm64', variant: 'v8' });
    if (path.endsWith('/manifests/latest') && mode !== 'direct') return Response.json({ schemaVersion: 2, manifests: [
      { digest: variantDigest, platform: { os: 'linux', architecture: 'arm64', variant: 'v8' } },
      ...(mode === 'index' ? [{ digest: exactDigest, platform: { os: 'linux', architecture: 'arm64', variant: '' } }] : [])
    ] });
    return Response.json({ schemaVersion: 2, config, layers: [layer] });
  });
  const endpoint = platform => `/api/download-plan?image=nginx:latest&source=mirror.gcr.io&platform=${encodeURIComponent(platform)}`;
  let resolved = await request(endpoint('linux/arm64'));
  assert.equal(resolved.status, 200);
  const plan = await resolved.json();
  assert.equal(plan.platform, 'linux/arm64/v8');
  assert.equal(plan.filename, 'nginx_latest_linux_arm64_v8.tar');
  assert.equal((await request(endpoint('linux/arm64/v8'))).status, 200);
  assert.equal((await request(endpoint('linux/arm64/v9'))).status, 404);
  mode = 'index'; requested = [];
  resolved = await request(endpoint('linux/arm64'));
  assert.equal(resolved.status, 200);
  assert.equal((await resolved.json()).platform, 'linux/arm64');
  assert.ok(requested.some(path => path.endsWith(exactDigest)));
  requested = [];
  assert.equal((await request(endpoint('linux/arm64/v8'))).status, 200);
  assert.ok(requested.some(path => path.endsWith(variantDigest)));
  assert.equal((await request(endpoint('linux/arm64/v9'))).status, 404);
  mode = 'variant-only'; requested = [];
  resolved = await request(endpoint('linux/arm64'));
  assert.equal(resolved.status, 200);
  assert.equal((await resolved.json()).platform, 'linux/arm64/v8');
  assert.ok(requested.some(path => path.endsWith(variantDigest)));
});

test('K3s catalog prefers stable and excludes testing, obsolete and duplicate channels', async t => {
  const stable = 'v1.34.2+k3s1', latest = 'v1.35.1+k3s1';
  t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url, 'https://update.k3s.io/v1-release/channels');
    return Response.json({ data: [
      { id: 'testing', latest: 'v1.36.0+k3s1' }, { id: 'latest', latest },
      { id: 'stable', latest: stable }, { id: 'v1.34', latest: stable },
      { id: 'v1.16', latest: 'v1.16.2+k3s1' }
    ] });
  });
  const response = await request('/api/install/k3s/catalog');
  assert.deepEqual(await response.json(), { versions: [stable, latest] });
});

test('K3s assets validate input, pin all sources to the release and stream cancellation', async t => {
  const path = '/api/install/k3s/asset?arch=arm64&release=v1.34.1%2Bk3s1&kind=';
  const urls = [];
  let cancelled = false;
  t.mock.method(globalThis, 'fetch', async url => {
    urls.push(url);
    return new Response(new ReadableStream({ cancel() { cancelled = true; } }), { headers: { 'Content-Length': '1234' } });
  });
  for (const url of [path + 'unknown', path.replace('arm64', 'arm') + 'binary', path.replace('v1.34.1', '../x') + 'images']) {
    assert.equal((await request(url)).status, 400);
  }
  assert.equal(urls.length, 0);
  for (const kind of ['binary', 'images', 'checksums', 'installer']) {
    const response = await request(path + kind);
    assert.equal(response.headers.get('content-length'), '1234');
    await response.body.cancel();
    assert.ok(cancelled);
    cancelled = false;
  }
  const base = 'https://github.com/k3s-io/k3s/releases/download/v1.34.1%2Bk3s1/';
  assert.deepEqual(urls, [base + 'k3s-arm64', base + 'k3s-airgap-images-arm64.tar.zst', base + 'sha256sum-arm64.txt',
    'https://raw.githubusercontent.com/k3s-io/k3s/v1.34.1%2Bk3s1/install.sh']);
});

test('Helm catalog merges official latest markers with maintained history without GitHub API requests', async t => {
  const urls = [];
  t.mock.method(globalThis, 'fetch', async url => {
    urls.push(new URL(url));
    return new Response('v4.4.0\n');
  });
  const catalog = await request('/api/install/k3s/helm/catalog');
  assert.equal(catalog.status, 200);
  const { versions } = await catalog.json();
  assert.deepEqual(versions.slice(0, 2), ['v4.4.0', 'v4.3.3']);
  assert.ok(versions.includes('v4.2.4') && versions.every(version => version.startsWith('v4.')));
  assert.equal(new Set(versions).size, versions.length);
  assert.deepEqual(urls.map(url => url.origin + url.pathname), [
    'https://get.helm.sh/helm4-latest-version'
  ]);
  assert.ok(urls.every(url => /^\d+$/.test(url.searchParams.get('ts'))));
});

test('Helm marker failures and invalid versions preserve the latest known releases and history', async t => {
  let helm4 = new Response('v4.3.2');
  t.mock.method(globalThis, 'fetch', async () => helm4);
  let catalog = await request('/api/install/k3s/helm/catalog');
  assert.equal(catalog.status, 200);
  const history = (await catalog.json()).versions;
  assert.deepEqual(history.slice(0, 2), ['v4.3.3', 'v4.3.2']);
  for (const response of [new Response('v4.4.0-rc.1'), new Response('v3.23.0'), new Response('unavailable', { status: 503 })]) {
    helm4 = response;
    catalog = await request('/api/install/k3s/helm/catalog');
    assert.deepEqual((await catalog.json()).versions, history);
  }
});

test('Helm assets are pinned to the selected Linux architecture', async t => {
  const urls = [];
  t.mock.method(globalThis, 'fetch', async url => {
    urls.push(url);
    return new Response('helm', { headers: { 'Content-Length': '4' } });
  });
  const path = '/api/install/k3s/helm/asset?arch=arm64&release=v4.1.0&kind=';
  for (const kind of ['archive', 'checksums']) {
    const response = await request(path + kind);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-length'), '4');
    assert.equal(await response.text(), 'helm');
  }
  assert.deepEqual(urls, ['https://get.helm.sh/helm-v4.1.0-linux-arm64.tar.gz', 'https://get.helm.sh/helm-v4.1.0-linux-arm64.tar.gz.sha256sum']);
  assert.equal((await request(path.replace('arm64', 'invalid') + 'archive')).status, 400);
  assert.equal((await request(path.replace('v4.1.0', 'v4.1.0-rc.1') + 'archive')).status, 400);
  assert.equal((await request(path + 'invalid')).status, 400);
  assert.equal((await request(path.replace('v4.1.0', 'v3.19.0') + 'archive')).status, 400);
  assert.equal(urls.length, 2);
});

test('install asset proxies forward Range headers and keep 206/416 uncached', async t => {
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const range = init?.headers?.Range || init?.headers?.range;
    if (range === 'bytes=10-') {
      return new Response('tail', { status: 206, headers: { 'content-range': 'bytes 10-13/14', 'content-length': '4' } });
    }
    if (range === 'bytes=999-') {
      return new Response('', { status: 416, headers: { 'content-range': 'bytes */14' } });
    }
    return new Response('full', { status: 200, headers: { 'content-length': '4' } });
  });
  for (const path of [
    '/api/install/asset?arch=x86_64&docker=28.1.1&compose=2.35.1&kind=docker',
    '/api/install/k3s/asset?arch=amd64&release=v1.34.1%2Bk3s1&kind=binary',
    '/api/install/k3s/helm/asset?arch=amd64&release=v4.1.0&kind=archive'
  ]) {
    const partial = await request(path, { headers: { range: 'bytes=10-' } });
    assert.equal(partial.status, 206);
    assert.equal(partial.headers.get('cache-control'), 'no-store');
    assert.equal(partial.headers.get('content-range'), 'bytes 10-13/14');
    assert.equal(partial.headers.get('access-control-expose-headers'), 'Content-Range');
    assert.equal(await partial.text(), 'tail');

    const invalid = await request(path, { headers: { range: 'bytes=999-' } });
    assert.equal(invalid.status, 416);
    assert.equal(invalid.headers.get('cache-control'), 'no-store');
  }
});

test('automatic selection releases simultaneous successful losers and keeps the winner cancellable', async t => {
  const bindings = { ...env, IMAGE_SOURCES: ['miss', 'two', 'three'].map(id => ({
    host: `${id}.example`
  })) };
  const signals = new Map(), cancelled = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const host = url.hostname;
    if (host === 'miss.example') return new Response(null, { status: 404 });
    signals.set(host, init.signal);
    return new Response(new ReadableStream({
      start(controller) { controller.enqueue(new TextEncoder().encode(host)); },
      cancel() { cancelled.push(host); }
    }));
  });
  const controller = new AbortController();
  const response = await worker.fetch(new Request('https://example.com/v2/library/app/blobs/layer', {
    signal: controller.signal
  }), bindings);
  assert.equal(response.status, 200);
  const reader = response.body.getReader();
  const winner = new TextDecoder().decode((await reader.read()).value);
  const loser = winner === 'two.example' ? 'three.example' : 'two.example';
  assert.equal(signals.size, 2);
  assert.equal(signals.get(loser).aborted, true);
  assert.equal(signals.get(winner).aborted, false);
  assert.deepEqual(cancelled, [loser]);
  controller.abort();
  assert.equal(signals.get(winner).aborted, true);
  await reader.cancel();
});

test('a malformed authentication response releases the discarded registry challenge', async t => {
  let cancelled = false;
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.hostname === 'auth.example') return new Response('invalid JSON');
    return new Response(new ReadableStream({ cancel() { cancelled = true; } }), {
      status: 401, headers: { 'www-authenticate': 'Bearer realm="https://auth.example/token"' }
    });
  });
  const response = await request('/api/platforms?image=nginx&source=mirror.gcr.io');
  assert.equal(response.ok, false);
  assert.equal(cancelled, true);
});

test('unknown registry prefixes use only configured upstreams, in order, and keep the original tag and digest', async t => {
  const bindings = { ...env, IMAGE_SOURCES: [
    { host: 'one.example', label: 'One', naming: 'docker-hub' },
    { host: 'two.example:5443', label: 'Two' }
  ] };
  const digest = 'sha256:' + 'a'.repeat(64);
  const config = { digest: 'sha256:' + 'b'.repeat(64), size: 5 };
  const calls = [];
  t.mock.method(globalThis, 'fetch', async url => {
    const { host, pathname } = new URL(url);
    calls.push([host, pathname]);
    if (host === 'one.example') return new Response('', { status: 404 });
    if (pathname.includes('/blobs/')) return Response.json({ os: 'linux', architecture: 'amd64' });
    return Response.json({ schemaVersion: 2, config, layers: [] });
  });
  const get = path => worker.fetch(new Request('https://example.com/api/' + path), bindings);
  const image = 'other.example:5000/team/app:stable@' + digest;
  const response = await get('download-plan?image=' + encodeURIComponent(image));
  assert.equal(response.status, 200);
  const plan = await response.json();
  assert.equal(plan.image, image);
  assert.equal(plan.repository, 'team/app');
  assert.equal(plan.source, 'two.example:5443');
  const path = '/v2/team/app/manifests/' + digest;
  assert.deepEqual(calls, [['one.example', path], ['two.example:5443', path], ['two.example:5443', '/v2/team/app/blobs/' + config.digest]]);
  calls.length = 0;
  await get('inspect?image=' + encodeURIComponent(image) + '&source=two.example:5443');
  assert.deepEqual(calls[0], ['two.example:5443', path]);
  assert.equal((await (await get('sources')).json()).sources[1].host, 'two.example:5443');
  calls.length = 0;
  await get('platforms?image=two.example:5443/team/app:1');
  assert.deepEqual(calls[0], ['two.example:5443', '/v2/team/app/manifests/1']);
  calls.length = 0;
  await get('platforms?image=docker.io/redis:7');
  assert.deepEqual(calls.slice(0, 2), [['one.example', '/v2/library/redis/manifests/7'], ['two.example:5443', '/v2/redis/manifests/7']]);
});

test('configured docker.io is authoritative and a missing image never falls through to another source', async t => {
  const bindings = { ...env, IMAGE_SOURCES: [
    { host: 'one.example', label: 'First' },
    { host: 'docker.io', label: 'Hub', naming: 'docker-hub' }
  ] };
  const calls = [];
  t.mock.method(globalThis, 'fetch', async url => { calls.push(String(url)); return new Response('', { status: 404 }); });
  const response = await worker.fetch(new Request('https://proxy.test/api/platforms?image=docker.io/redis:7'), bindings);
  assert.equal(response.status, 404);
  assert.deepEqual(calls, ['https://docker.io/v2/library/redis/manifests/7']);
});

test('a faster native nginx cannot displace a pending Docker Hub index', async t => {
  const bindings = { ...env, IMAGE_SOURCES: [
    { host: 'native.example', label: 'Native' },
    { host: 'hub.example', label: 'Hub', naming: 'docker-hub' }
  ] };
  const paths = [];
  let release, nativeSignal;
  t.mock.method(globalThis, 'fetch', (url, init) => {
    paths.push(url.pathname);
    if (url.hostname === 'hub.example') return new Promise(resolve => { release = resolve; });
    nativeSignal = init.signal;
    setImmediate(() => release(Response.json({ manifests: [{ platform: { os: 'linux', architecture: 'arm64' } }] })));
    return Promise.resolve(Response.json({ platforms: ['linux/amd64'] }));
  });
  const response = await worker.fetch(new Request('https://example.com/api/platforms?image=nginx'), bindings);
  assert.deepEqual(paths, ['/v2/library/nginx/manifests/latest', '/v2/nginx/manifests/latest']);
  assert.equal(response.headers.get('x-dockerboost-source'), 'hub.example');
  assert.equal(response.headers.get('x-dockerboost-fallback'), null);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(nativeSignal.aborted, true);
  assert.equal((await response.json()).manifests[0].platform.architecture, 'arm64');
});

test('automatic manifest lookup releases standby after three seconds and times out at six', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  let available = true;
  const signals = [];
  t.mock.method(globalThis, 'fetch', (url, init) => {
    if (available && url.hostname === 'registry.k8s.io') return Promise.resolve(Response.json({ platforms: ['linux/amd64'] }));
    signals.push(init.signal);
    return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true }));
  });
  const tick = async ms => { t.mock.timers.tick(ms); await new Promise(setImmediate); };
  const first = request('/api/platforms?image=nginx');
  await tick(350);
  await tick(2650);
  const fallback = await first;
  assert.equal(fallback.headers.get('x-dockerboost-source'), 'registry.k8s.io');
  assert.equal(fallback.headers.get('x-dockerboost-fallback'), '1');
  assert.ok(signals[0].aborted);
  available = false;
  const second = request('/api/platforms?image=nginx');
  await tick(350);
  await tick(5650);
  assert.equal((await second).status, 504);
  assert.ok(signals.every(signal => signal.aborted));
});

test('only configured hosts can select a registry and old IDs are rejected before fetch', async t => {
  const upstream = t.mock.method(globalThis, 'fetch', async () => Response.json({}));
  for (const source of ['mirror-gcr', 'other.example']) {
    for (const path of [
      '/api/platforms?image=nginx&source=' + source,
      '/api/download-plan?image=nginx&source=' + source,
      '/v2/r/' + source + '/library/nginx/manifests/latest',
      '/v2/library/nginx/manifests/latest?source=' + source
    ]) assert.equal((await request(path)).status, 400, path);
  }
  assert.equal(upstream.mock.callCount(), 0);
  const catalog = await (await request('/api/sources')).json();
  assert.ok(catalog.sources.every(item => item.host && !('id' in item) && !('url' in item)));
  assert.equal((await request('/v2/r/mirror.gcr.io/library/nginx/manifests/latest')).status, 200);
  assert.equal(upstream.mock.calls[0].arguments[0].href, 'https://mirror.gcr.io/v2/library/nginx/manifests/latest');
});

test('port-qualified hosts round-trip through Docker-compatible paths and API selectors', async t => {
  const host = 'registry.example:5443';
  const bindings = { IMAGE_SOURCES: [{ host }] };
  const get = path => worker.fetch(new Request('https://proxy.example' + path), bindings);
  const upstream = t.mock.method(globalThis, 'fetch', async () => Response.json({ manifests: [] }));
  const response = await get('/api/platforms?image=team/app:1&source=registry.example%3A5443');
  assert.equal(response.headers.get('x-dockerboost-source'), host);
  const path = '/v2/r/registry.example_5443/team/app/manifests/1';
  assert.equal((await get(path + '?source=' + host)).status, 200);
  assert.equal((await get(path + '?source=registry.example')).status, 400);
  assert.equal((await get(path.replace('_5443', '_5444'))).status, 400);
  assert.deepEqual(upstream.mock.calls.map(call => call.arguments[0].href),
    Array(2).fill('https://registry.example:5443/v2/team/app/manifests/1'));
});
