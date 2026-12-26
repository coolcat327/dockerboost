import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runExport } from '../src/client/features/download/image-export-client.js';

class WorkerStub extends EventTarget {
  postMessage(payload) { this.payload = payload; }
  send(data) { this.dispatchEvent(new MessageEvent('message', { data })); }
}

test('progress events do not fail or finish the download', async () => {
  const worker = new WorkerStub();
  const progress = [];
  let settled = false;
  const pending = runExport(worker, { repository: 'library/nginx' }, (event) => progress.push(event.phase));
  pending.then(() => { settled = true; }, () => { settled = true; });
  for (const phase of ['resolve', 'download', 'export']) worker.send({ phase });
  await Promise.resolve();
  assert.equal(settled, false);
  const archive = new Blob(['image']);
  worker.send({ ok: true, archive });
  assert.equal(await pending, archive);
  assert.deepEqual(progress, ['resolve', 'download', 'export']);
});

test('explicit worker errors retain their diagnostic message', async () => {
  const worker = new WorkerStub();
  const pending = runExport(worker, {}, () => {});
  worker.send({ phase: 'resolve' });
  worker.send({ ok: false, error: '镜像层下载不完整，请重试。' });
  await assert.rejects(pending, /镜像层下载不完整/);
});

test('non-retryable worker failures retain their retry policy', async () => {
  const worker = new WorkerStub();
  const pending = runExport(worker, {}, () => {});
  worker.send({ ok: false, error: '架构不匹配', code: 'PLATFORM_CHANGED', retryable: false });
  await assert.rejects(pending, error => error.message === '架构不匹配' && error.code === 'PLATFORM_CHANGED' && error.retryable === false);
});

test('aborting a download settles the pending export and ignores later progress', async () => {
  const worker = new WorkerStub();
  const controller = new AbortController();
  const progress = [];
  const pending = runExport(worker, {}, (event) => progress.push(event.phase), { signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  worker.send({ phase: 'download' });
  assert.deepEqual(progress, []);
});

test('a worker that rejects the initial message removes listeners before failing', async () => {
  const worker = new WorkerStub();
  const controller = new AbortController();
  let progress = 0;
  worker.postMessage = () => { throw new Error('cannot clone payload'); };
  await assert.rejects(runExport(worker, {}, () => { progress++; }, { signal: controller.signal }), /cannot clone payload/);
  worker.send({ phase: 'download' });
  controller.abort();
  assert.equal(progress, 0);
});

test('a worker startup failure asks for a refresh without retrying the same unavailable release', async () => {
  const worker = new WorkerStub();
  const pending = runExport(worker, {}, () => {});
  worker.dispatchEvent(new Event('error'));
  await assert.rejects(pending, error => /刷新页面/.test(error.message) && error.retryable === false);
});

test('runtime errors after worker startup keep their original diagnostic', async () => {
  const worker = new WorkerStub();
  const pending = runExport(worker, {}, () => {});
  worker.send({ phase: 'resolve' });
  worker.dispatchEvent(Object.assign(new Event('error'), { message: 'runtime failure' }));
  await assert.rejects(pending, /runtime failure/);
});
