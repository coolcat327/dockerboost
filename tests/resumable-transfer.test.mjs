import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { downloadResumableToOpfs, parseContentRange, runConcurrentPool } from '../src/client/common/resumable-transfer.js';
import { MemoryDirectory } from './helpers/opfs.mjs';

test('parseContentRange validates byte range syntax and bounds', () => {
  assert.deepEqual(parseContentRange('bytes 0-9/10'), { start: 0, end: 9, total: 10 });
  assert.deepEqual(parseContentRange('bytes 100-199/*'), { start: 100, end: 199, total: null });
  assert.equal(parseContentRange('bytes 10-5/20'), null);
  assert.equal(parseContentRange('bytes 0-10/10'), null);
  assert.equal(parseContentRange('items 0-5/10'), null);
  assert.equal(parseContentRange(null), null);
});

test('downloadResumableToOpfs resumes an interrupted response via HTTP 206 and computes SHA-256', async () => {
  const dir = new MemoryDirectory();
  const payload = 'install-binary-payload-content';
  let step = 0;
  const initialResponse = new Response(new ReadableStream({
    pull(controller) {
      if (step++ === 0) controller.enqueue(new TextEncoder().encode(payload.slice(0, 10)));
      else controller.error(new Error('socket hang up'));
    }
  }), { headers: { 'Content-Length': String(payload.length) } });

  const requests = [];
  const retryingEvents = [];
  const result = await downloadResumableToOpfs({
    directory: dir, name: 'asset.bin',
    expectedSize: payload.length,
    retryDelays: [0, 0],
    onRetryingChange: delta => retryingEvents.push(delta),
    request: async ({ offset, headers, cache }) => {
      requests.push([offset, headers?.Range, cache]);
      if (!offset) return initialResponse;
      const tail = payload.slice(offset);
      return new Response(tail, {
        status: 206,
        headers: { 'Content-Range': `bytes ${offset}-${payload.length - 1}/${payload.length}` }
      });
    }
  });

  assert.equal(result.file.size, payload.length);
  assert.equal(result.resumed, true);
  assert.equal(result.sha256, createHash('sha256').update(payload).digest('hex'));
  assert.deepEqual(requests, [[0, undefined, undefined], [10, 'bytes=10-', 'no-store']]);
  assert.deepEqual(retryingEvents, [1, -1]);
  assert.equal(await (await (await dir.getFileHandle('asset.bin')).getFile()).text(), payload);
});

test('runConcurrentPool respects concurrency limit and processes all items', async () => {
  let active = 0;
  let peak = 0;
  const completed = [];
  await runConcurrentPool([1, 2, 3, 4, 5, 6], 2, async item => {
    active++;
    peak = Math.max(peak, active);
    await new Promise(resolve => setTimeout(resolve, 10));
    completed.push(item);
    active--;
  });
  assert.equal(peak, 2);
  assert.deepEqual(completed.sort((a, b) => a - b), [1, 2, 3, 4, 5, 6]);
});

test('downloadResumableToOpfs resets failure budget on meaningful forward progress across many segments', async () => {
  const dir = new MemoryDirectory();
  const segments = Array.from({ length: 8 }, (_, index) => String(index).repeat(16));
  const payload = segments.join('');
  const expectedSha256 = createHash('sha256').update(payload).digest('hex');
  let calls = 0;

  const result = await downloadResumableToOpfs({
    directory: dir, name: 'huge.bin',
    expectedSize: payload.length,
    expectedSha256,
    retryDelays: [0, 0], // Only 2 consecutive-failure retries, yet 8 forward-progress segments succeed.
    progressResetBytes: 16,
    progressResumeDelayMs: 0,
    request: async ({ attempt, offset }) => {
      // Because every previous cut advanced >= 16 bytes, consecutive failure attempt stays 0.
      assert.equal(attempt, 0);
      const chunk = segments[calls++];
      const isLast = calls === segments.length;
      const headers = offset
        ? { 'Content-Range': `bytes ${offset}-${payload.length - 1}/${payload.length}` }
        : { 'Content-Length': String(payload.length) };
      let sent = false;
      return new Response(new ReadableStream({
        pull(controller) {
          if (!sent) {
            sent = true;
            controller.enqueue(new TextEncoder().encode(chunk));
            if (isLast) controller.close();
          } else {
            controller.error(new Error('net::ERR_CONTENT_LENGTH_MISMATCH'));
          }
        }
      }), { status: offset ? 206 : 200, headers });
    }
  });

  assert.equal(calls, 8);
  assert.equal(result.file.size, payload.length);
  assert.equal(result.resumed, true);
  assert.equal(result.sha256, expectedSha256);
});

test('a terminal layer failure cancels active siblings, waits for cleanup and keeps the original error', async () => {
  const failure = new Error('layer failed');
  const started = [];
  let cleaned = false;
  await assert.rejects(runConcurrentPool([1, 2, 3], 2, async (item, index, signal) => {
    started.push(item);
    if (index === 0) throw failure;
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
    await new Promise(setImmediate);
    cleaned = true;
    throw new Error('secondary cancellation');
  }), error => error === failure);
  assert.deepEqual(started, [1, 2]);
  assert.equal(cleaned, true);
});

test('unverifiable partial responses restart cleanly instead of committing a truncated file', async () => {
  const dir = new MemoryDirectory();
  const offsets = [];
  const result = await downloadResumableToOpfs({
    directory: dir, name: 'asset',
    retryDelays: [0, 0],
    request: async ({ offset }) => {
      offsets.push(offset);
      if (offsets.length === 1) {
        let sent = false;
        return new Response(new ReadableStream({ pull(controller) {
          if (sent) controller.error(new Error('disconnected'));
          else { sent = true; controller.enqueue(new TextEncoder().encode('abc')); }
        } }));
      }
      if (offset) return new Response('de', { status: 206, headers: { 'Content-Range': 'bytes 3-4/*' } });
      return new Response('abcdef');
    }
  });
  assert.deepEqual(offsets, [0, 3, 0]);
  assert.equal(result.file.size, 6);
  assert.equal(await (await (await dir.getFileHandle('asset')).getFile()).text(), 'abcdef');
});

test('replayed bytes when the server ignores Range do not reset the retry budget', async () => {
  const directory = new MemoryDirectory();
  const offsets = [];
  await assert.rejects(downloadResumableToOpfs({
    directory, name: 'asset', expectedSize: 6, retryDelays: [0, 0],
    progressResetBytes: 3, progressResumeDelayMs: 0,
    request({ offset }) { offsets.push(offset); return new Response('abc'); }
  }), error => error.retryable === false && /不完整/.test(error.message));
  assert.deepEqual(offsets, [0, 3, 3, 3]);
  assert.equal(directory.files.get('asset').blob.size, 0);
});

test('unsolicited partial content cannot silently become the entire installer', async () => {
  const directory = new MemoryDirectory();
  let cancelled = 0;
  await assert.rejects(downloadResumableToOpfs({
    directory, name: 'asset', retryDelays: [],
    request: () => new Response(new ReadableStream({ cancel() { cancelled++; } }),
      { status: 206, headers: { 'Content-Range': 'bytes 2-4/5' } })
  }), /无效的续传范围/);
  assert.equal(cancelled, 1);
  assert.equal(directory.files.get('asset').blob.size, 0);
});

for (const [status, headers] of [
  [416, {}],
  [206, { 'Content-Range': 'bytes 2-5/6' }],
  [206, { 'Content-Range': 'bytes 3-5/7' }],
  [206, { 'Content-Range': 'bytes 3-5/6', 'Content-Length': '2' }]
]) test(`invalid continuation forces a clean request (${status} ${JSON.stringify(headers)})`, async () => {
  const directory = new MemoryDirectory();
  const offsets = [];
  const { file } = await downloadResumableToOpfs({
    directory, name: 'asset', expectedSize: 6, retryDelays: [0, 0],
    request({ offset }) {
      offsets.push(offset);
      if (offsets.length === 1) return new Response('abc');
      if (offset) return new Response('def', { status, headers });
      return new Response('uvwxyz');
    }
  });
  assert.deepEqual(offsets, [0, 3, 0]);
  assert.equal(await file.text(), 'uvwxyz');
});

test('cancelling a pool during backoff aborts its writer and skips remaining files', async () => {
  const controller = new AbortController();
  const directory = new MemoryDirectory();
  const events = [];
  const pending = runConcurrentPool(['first', 'second'], 1, (name, index, signal) => downloadResumableToOpfs({
    directory, name, signal, expectedSize: 5, request: () => new Response('a'),
    onRetryingChange(delta) {
      events.push(delta);
      if (delta === 1) queueMicrotask(() => controller.abort());
    }
  }), controller.signal);
  await assert.rejects(pending, { name: 'AbortError' });
  assert.deepEqual(events, [1, -1]);
  assert.equal(directory.files.get('first').blob.size, 0);
  assert.ok(!directory.files.has('second'));
});

for (const headers of [{ ETag: '"changed"' }, { 'Content-Encoding': 'gzip' }]) {
  test(`continuation with ${JSON.stringify(headers)} cannot be spliced onto a previous release`, async () => {
    const offsets = [];
    const { file } = await downloadResumableToOpfs({
      directory: new MemoryDirectory(), name: 'asset', retryDelays: [0, 0],
      request({ offset }) {
        offsets.push(offset);
        if (offsets.length === 1) return new Response('abc', { headers: { 'Content-Length': '6', ETag: '"original"' } });
        if (offset) return new Response('def', { status: 206, headers: { ...headers, 'Content-Range': 'bytes 3-5/6' } });
        return new Response('new content', { headers: { 'Content-Length': '11' } });
      }
    });
    assert.deepEqual(offsets, [0, 3, 0]);
    assert.equal(await file.text(), 'new content');
  });
}
