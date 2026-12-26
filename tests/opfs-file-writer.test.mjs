import test from 'node:test';
import assert from 'node:assert/strict';
import { writeOpfsFile } from '../src/client/common/opfs-file-writer.js';
import { downloadResumableToOpfs } from '../src/client/common/resumable-transfer.js';

function fixture({ writeError, closeError, abortError } = {}) {
  const events = [];
  const directory = { async getFileHandle() { return {
    async getFile() { events.push('getFile'); return new Blob(); },
    async createWritable(options) {
      assert.equal(options, undefined, 'never copy the existing file');
      events.push('open');
      return {
        async write(chunk) { events.push([...chunk]); if (writeError) throw writeError; },
        async close() { events.push('close'); if (closeError) throw closeError; },
        async abort() { events.push('abort'); if (abortError) throw abortError; }
      };
    }
  }; } };
  return { directory, events };
}

test('a rejected producer aborts without exposing a partial file', async () => {
  const { directory, events } = fixture();
  await assert.rejects(writeOpfsFile(directory, 'asset', async writable => {
    await writable.write(new Uint8Array([1]));
    throw new Error('Incomplete');
  }), /Incomplete/);
  assert.deepEqual(events, ['open', [1], 'abort']);
});

test('a failed commit is never repeated and the uncommitted file is not returned', async () => {
  const closeError = new Error('Disk full');
  const { directory, events } = fixture({ closeError });
  await assert.rejects(writeOpfsFile(directory, 'asset', async () => {}), error => error === closeError);
  assert.deepEqual(events, ['open', 'close', 'abort']);
});

test('storage open failure stops before any HTTP request', async () => {
  let requests = 0;
  const directory = { async getFileHandle() { throw new Error('Cannot open'); } };
  await assert.rejects(downloadResumableToOpfs({
    directory, name: 'asset', request() { requests++; }
  }), error => error.retryable === false && /Cannot open/.test(error.message));
  assert.equal(requests, 0);
});

test('stopping a pending read releases the source and aborts the file', async () => {
  const { directory, events } = fixture();
  const controller = new AbortController();
  let cancelled = 0;
  const stream = new ReadableStream({ cancel() { cancelled++; } });
  const pending = downloadResumableToOpfs({
    directory, name: 'asset', signal: controller.signal, request: () => new Response(stream)
  });
  await new Promise(setImmediate);
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(cancelled, 1);
  assert.deepEqual(events, ['open', 'abort']);
  assert.equal(stream.locked, false);
});

test('write failure cancels the source without retrying, even if abort fails', async () => {
  const error = new Error('Disk full');
  const { directory, events } = fixture({ writeError: error, abortError: new Error('Abort failed') });
  let cancelled = false, requests = 0;
  const stream = new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array([1])); }, cancel() { cancelled = true; } });
  await assert.rejects(downloadResumableToOpfs({
    directory, name: 'asset', retryDelays: [0, 0],
    request() { requests++; return new Response(stream); }
  }), thrown => thrown === error && thrown.retryable === false);
  assert.equal(cancelled, true);
  assert.equal(requests, 1);
  assert.equal(stream.locked, false);
  assert.deepEqual(events, ['open', [1], 'abort']);
});

test('idle timeout resumes the same writable and commits only once, without rereading for SHA-256', async () => {
  const { directory, events } = fixture();
  let cancelled = false;
  const stalled = new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array([97, 98])); },
    cancel() { cancelled = true; }
  });
  const progress = [];
  const expectedSha256 = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
  const result = await downloadResumableToOpfs({
    directory, name: 'asset', idleTimeoutMs: 20, retryDelays: [0], expectedSha256,
    onProgress: received => progress.push(received),
    request({ offset }) {
      if (!offset) return new Response(stalled);
      assert.equal(offset, 2);
      assert.deepEqual(events, ['open', [97, 98]]);
      return new Response('c', { status: 206, headers: { 'Content-Range': 'bytes 2-2/3' } });
    }
  });
  assert.equal(cancelled, true);
  assert.equal(result.sha256, expectedSha256);
  assert.deepEqual([...new Set(progress)], [0, 2, 3]);
  assert.deepEqual(events, ['open', [97, 98], [99], 'close', 'getFile']);
});
