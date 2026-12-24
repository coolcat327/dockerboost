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

test('downloadResumableToOpfs resumes an interrupted initialResponse via HTTP 206 and computes SHA-256', async () => {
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
    getHandle: () => dir.getFileHandle('asset.bin', { create: true }),
    removeFile: () => dir.removeEntry('asset.bin').catch(() => {}),
    initialResponse,
    expectedSize: payload.length,
    retryDelays: [0, 0],
    onRetryingChange: delta => retryingEvents.push(delta),
    request: async ({ offset, wantResume }) => {
      requests.push({ offset, wantResume });
      const tail = payload.slice(offset);
      return new Response(tail, {
        status: 206,
        headers: { 'Content-Range': `bytes ${offset}-${payload.length - 1}/${payload.length}` }
      });
    }
  });

  assert.equal(result.size, payload.length);
  assert.equal(result.resumed, true);
  assert.equal(result.sha256, createHash('sha256').update(payload).digest('hex'));
  assert.deepEqual(requests, [{ offset: 10, wantResume: true }]);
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
