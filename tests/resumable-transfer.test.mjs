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

test('downloadResumableToOpfs resets failure budget on meaningful forward progress across many segments', async () => {
  const dir = new MemoryDirectory();
  const segments = Array.from({ length: 8 }, (_, index) => String(index).repeat(16));
  const payload = segments.join('');
  const expectedSha256 = createHash('sha256').update(payload).digest('hex');
  let calls = 0;

  const result = await downloadResumableToOpfs({
    getHandle: () => dir.getFileHandle('huge.bin', { create: true }),
    removeFile: () => dir.removeEntry('huge.bin').catch(() => {}),
    expectedSize: payload.length,
    expectedSha256,
    retryDelays: [0, 0], // Only 2 consecutive-failure retries, yet 8 forward-progress segments succeed.
    progressResetBytes: 16,
    progressResumeDelayMs: 0,
    request: async ({ attempt, offset, wantResume }) => {
      // Because every previous cut advanced >= 16 bytes, consecutive failure attempt stays 0.
      assert.equal(attempt, 0);
      const chunk = segments[calls++];
      const isLast = calls === segments.length;
      const headers = wantResume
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
      }), { status: wantResume ? 206 : 200, headers });
    }
  });

  assert.equal(calls, 8);
  assert.equal(result.size, payload.length);
  assert.equal(result.resumed, true);
  assert.equal(result.sha256, expectedSha256);
});
