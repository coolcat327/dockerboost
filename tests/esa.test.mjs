import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

const { outputFiles } = await build({ entryPoints: ['src/api/platforms/esa.ts'], bundle: true, write: false, format: 'esm', platform: 'neutral' });
const { default: esa } = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`);
const request = (path, options) => new Request(`https://esa.example${path}`, options);

test('ESA Pages configuration routes every path through the edge function without navigation fallback', async () => {
  const { config, error } = ts.parseConfigFileTextToJson('esa.jsonc', await readFile('esa.jsonc', 'utf8'));
  assert.equal(error, undefined);
  assert.equal(config.entry, './src/api/platforms/esa.ts');
  assert.equal(config.assets.directory, './dist');
  assert.equal(config.assets.notFoundStrategy, undefined);
  assert.equal(config.edgeFunctionFirst, true);
});

test('ESA passes third argument bindings to API, keeps API errors out of static assets', async () => {
  const env = { IMAGE_SOURCES: JSON.stringify([{ id: 'custom', label: 'Custom', url: 'https://registry.example' }]), Assets: { fetch() { assert.fail('API must not use assets'); } } };
  const call = (path, options) => esa.fetch(request(path, options), { IMAGE_SOURCES: 'invalid' }, env);
  assert.equal((await (await call('/api/sources')).json()).sources[0].id, 'custom');
  assert.equal((await (await call('/api/health')).json()).ok, true);
  for (const path of ['/api', '/api/missing', '/api/nested/missing']) {
    const response = await call(path, { headers: { 'Sec-Fetch-Mode': 'navigate' } });
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { error: '接口不存在' });
  }
  const rejected = await call('/api/health', { method: 'HEAD' });
  assert.equal(rejected.status, 405);
  assert.equal(rejected.headers.get('allow'), 'GET');
  assert.equal((await esa.fetch(request('/api/health'), env)).status, 200);
});

test('ESA static fallback preserves response headers, page policies and missing asset status', async () => {
  const env = { Assets: { fetch: async req => new Response(req.method === 'HEAD' ? null : 'static', { status: req.url.endsWith('/missing') ? 404 : 200, headers: { etag: 'example' } }) } };
  for (const path of ['/', '/index.html']) {
    const response = await esa.fetch(request(path), {}, env);
    assert.equal(await response.text(), 'static');
    assert.equal(response.headers.get('cache-control'), 'no-cache');
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(response.headers.get('etag'), 'example');
  }
  const asset = await esa.fetch(request('/assets/version/app.js', { method: 'HEAD' }), {}, env);
  assert.equal(asset.headers.get('cache-control'), 'public, max-age=31536000, immutable');
  assert.equal(await asset.text(), '');
  assert.equal((await esa.fetch(request('/assets/missing'), {}, env)).status, 404);
});

test('ESA streams nested Registry blob range responses without buffering', async t => {
  const env = { IMAGE_SOURCES: JSON.stringify([{ id: 'custom', label: 'Custom', url: 'https://registry.example' }]), Assets: { fetch() { assert.fail('Registry must not use assets'); } } };
  let controller;
  const body = new ReadableStream({ start(value) { controller = value; } });
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(new URL(url).pathname, `/v2/group/image/blobs/sha256:${'a'.repeat(64)}`);
    assert.equal(new Headers(init.headers).get('range'), 'bytes=0-3');
    return new Response(body, { status: 206, headers: { 'content-range': 'bytes 0-3/100', 'content-length': '4' } });
  });
  const response = await esa.fetch(request(`/v2/r/custom/group/image/blobs/sha256:${'a'.repeat(64)}`, { headers: { range: 'bytes=0-3' } }), {}, env);
  assert.equal(response.status, 206);
  assert.equal(response.headers.get('content-range'), 'bytes 0-3/100');
  assert.equal(response.headers.get('content-length'), '4');
  controller.enqueue(new TextEncoder().encode('data'));
  controller.close();
  assert.equal(await response.text(), 'data');
});
