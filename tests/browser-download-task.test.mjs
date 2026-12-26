import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryDirectory } from './helpers/opfs.mjs';
import {
  clearCacheDirectories, clearDownloadCaches, createDownloadTask, downloadArchive,
  downloadDirectory, protectCacheJob, saveArchive
} from '../src/client/common/browser-download-task.js';
const clearInstallCache = (root, locks) => clearCacheDirectories(root, { matches: name => name.startsWith('dockerboost-install-'), locks });
test('cleanup deletes abandoned installation jobs and preserves unrelated and active jobs', async () => {
  const removed = [];
  const root = {
    async *entries() { for (const name of ['dockerboost-install-old','dockerboost-install-live','dockerboost-export','other']) yield [name, {}]; },
    async removeEntry(name, options) { assert.equal(options.recursive,true); removed.push(name); }
  };
  const release = await protectCacheJob('dockerboost-install-live', null);
  await clearInstallCache(root,null);
  assert.deepEqual(removed,['dockerboost-install-old']);
  await release(); removed.length = 0;
  await clearInstallCache(root,null);
  assert.deepEqual(removed,['dockerboost-install-old','dockerboost-install-live']);
});
test('cleanup skips jobs locked by another tab', async () => {
  let removed = false;
  const root = { async *entries() { yield ['dockerboost-install-other-tab',{}]; }, async removeEntry() { removed=true; } };
  const locks = { async request(name, options, callback) { assert.equal(options.ifAvailable,true); await callback(null); } };
  await clearInstallCache(root, locks);
  assert.equal(removed,false);
});

test('image cache cleanup retains the current session and skips active sessions', async () => {
  const removed = [];
  const root = {
    async *entries() { for (const name of ['old','current','other-tab']) yield [name,{}]; },
    async removeEntry(name) { removed.push(name); }
  };
  const release = await protectCacheJob('dockerboost-export-session-other-tab', null);
  const releaseCurrent = await protectCacheJob('dockerboost-export-session-current', null);
  await clearCacheDirectories(root, { lockName:name => `dockerboost-export-session-${name}`, locks:null });
  await releaseCurrent();
  assert.deepEqual(removed,['old']);
  await release();
});

test('archive saving starts a download and cleans up only after handoff delay', async () => {
  const events = [];
  let callback;
  saveArchive(new Blob(['archive']), 'bundle.tar', async () => { events.push('cleanup'); }, {
    urlApi:{ createObjectURL() { return 'blob:test'; }, revokeObjectURL() { events.push('revoke'); } },
    doc:{ body:{ append() {} }, createElement() { return { click() { events.push('download'); }, remove() {} }; } },
    schedule(fn, delay) { assert.equal(delay,60000); callback=fn; }
  });
  assert.deepEqual(events,['download']);
  callback(); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(events,['download','revoke','cleanup']);
});

test('download tasks own both successful handoff and failed-job cleanup', async () => {
  const removed = [], directories = new Set();
  const jobs = {
    async *entries() { for (const name of directories) yield [name,{}]; },
    async getDirectoryHandle(name) { directories.add(name); return {}; },
    async removeEntry(name) { removed.push(name); directories.delete(name); }
  };
  const root = {
    async *entries() {},
    async getDirectoryHandle(name) {
      if (name === 'dockerboost-downloads') return jobs;
      throw Object.assign(new Error('missing'), { name:'NotFoundError' });
    }
  };
  const storage = { async getDirectory() { return root; } };
  let handoffCleanup;
  const options = { storage, locks:null, id:'test', save(archive, filename, cleanup) { handoffCleanup=cleanup; } };
  const success = await createDownloadTask('install',options);
  success.save(new Blob(['bundle']),'bundle.tar');
  await success.finish();
  assert.deepEqual(removed,[]);
  await handoffCleanup();
  assert.deepEqual(removed,['install-test']);
  const failure = await createDownloadTask('image',options);
  await failure.finish(); await failure.finish();
  assert.deepEqual(removed,['install-test','image-test']);
});

test('concurrent cache sweeps tolerate an abandoned directory already removed by another sweep', async () => {
  let removed = false;
  const root = {
    async *entries() { yield ['old', {}]; },
    async removeEntry() {
      if (removed) throw Object.assign(new Error('missing'), { name: 'NotFoundError' });
      removed = true;
    }
  };
  await Promise.all([clearCacheDirectories(root, { locks:null }), clearCacheDirectories(root, { locks:null })]);
  assert.equal(removed, true);
  root.removeEntry = async () => { throw new Error('permission denied'); };
  await assert.rejects(clearCacheDirectories(root, { locks:null }), /permission denied/);
});


test('failed lock requests release the in-memory cleanup protection', async () => {
  const removed = [];
  const root = { async *entries() { yield ['failed-lock', {}]; }, async removeEntry(name) { removed.push(name); } };
  await assert.rejects(protectCacheJob('failed-lock', { request() { throw new Error('lock unavailable'); } }), /lock unavailable/);
  await clearCacheDirectories(root, { locks: null });
  assert.deepEqual(removed, ['failed-lock']);
  await assert.rejects(protectCacheJob('failed-lock', { request: async () => { throw new Error('lock rejected'); } }), /lock rejected/);
  await clearCacheDirectories(root, { locks: null });
  assert.deepEqual(removed, ['failed-lock', 'failed-lock']);

  const release = await protectCacheJob('failed-lock', { request(_name, callback) {
    return callback().then(() => { throw new Error('lock release failed'); });
  } });
  await assert.rejects(release(), /lock release failed/);
  await clearCacheDirectories(root, { locks: null });
  assert.deepEqual(removed, ['failed-lock', 'failed-lock', 'failed-lock']);
});

test('parallel downloads share one sweep but never share job directories or skip later cleanup', async () => {
  const root = new MemoryDirectory();
  const jobs = await root.getDirectoryHandle(downloadDirectory, { create: true });
  await jobs.getDirectoryHandle('abandoned', { create: true });
  let scans = 0;
  const storage = { async getDirectory() { scans++; return root; } };
  const tasks = await Promise.all(Array.from({ length: 5 }, (_, index) =>
    createDownloadTask('image', { storage, locks: null, id: String(index) })));
  assert.equal(scans, 1);
  assert.equal(new Set(tasks.map(task => task.directory)).size, 5);
  assert.equal(jobs.files.size, 5);
  await clearDownloadCaches({ storage, locks: null });
  assert.equal(scans, 2);
  assert.equal(jobs.files.size, 5);
  await Promise.all(tasks.map(task => task.finish()));
  assert.equal(jobs.files.size, 0);
});

test('a failed directory sweep is retried on the next call', async () => {
  let calls = 0;
  const storage = { async getDirectory() {
    if (!calls++) throw new Error('unavailable');
    return new MemoryDirectory();
  } };
  const sweep = () => clearDownloadCaches({ storage, locks: null });
  await assert.rejects(Promise.all([sweep(), sweep()]), /unavailable/);
  await sweep();
  assert.equal(calls, 2);
});

test('failed save handoff releases both the object URL and the temporary link', async () => {
  const events = [];
  assert.throws(() => saveArchive(new Blob(), 'test.tar', async () => {}, {
    urlApi: { createObjectURL: () => 'blob:test', revokeObjectURL: () => events.push('revoke') },
    doc: { body: { append() {} }, createElement: () => ({
      click() { throw new Error('blocked'); }, remove() { events.push('remove'); }
    }) }
  }), /blocked/);
  assert.deepEqual(events, ['remove', 'revoke']);
});

test('legacy directories are swept once per page, current jobs are checked every time', async t => {
  const root = new MemoryDirectory();
  const storage = { getDirectory: async () => root };
  const options = { storage, locks: null };
  const legacy = await root.getDirectoryHandle('dockerboost-export', { create: true });
  const sessions = await legacy.getDirectoryHandle('sessions', { create: true });
  await sessions.getDirectoryHandle('expired', { create: true });
  await root.getDirectoryHandle('dockerboost-install-expired', { create: true });
  const jobs = await root.getDirectoryHandle(downloadDirectory, { create: true });
  const open = t.mock.method(root, 'getDirectoryHandle');
  await clearDownloadCaches(options);
  assert.equal(sessions.files.size, 0);
  assert.equal(root.files.has('dockerboost-install-expired'), false);
  await jobs.getDirectoryHandle('abandoned', { create: true });
  const task = await createDownloadTask('image', options);
  assert.equal(jobs.files.has('abandoned'), false);
  assert.deepEqual(open.mock.calls.map(call => call.arguments[0]), ['dockerboost-export', downloadDirectory, downloadDirectory]);
  await task.finish();
});

test('a failed legacy sweep retries without marking old directories as clean', async t => {
  const root = new MemoryDirectory();
  const storage = { getDirectory: async () => root };
  const sweep = () => clearDownloadCaches({ storage, locks: null });
  await root.getDirectoryHandle('dockerboost-install-expired', { create: true });
  const remove = t.mock.method(root, 'removeEntry');
  remove.mock.mockImplementationOnce(async () => { throw new Error('storage busy'); });
  await assert.rejects(sweep(), /storage busy/);
  await sweep();
  assert.equal(root.files.size, 0);
});

test('missing OPFS support fails before scheduling further attempts', async () => {
  await assert.rejects(createDownloadTask('image', { storage: {}, locks: null }),
    error => error.retryable === false && /终端命令/.test(error.message));
});

test('a rendering failure after handoff cannot cause another archive download', async t => {
  const root = new MemoryDirectory();
  const events = [];
  const doc = { body: { append() {} }, createElement: () => ({ click() { events.push('save'); }, remove() {} }) };
  for (const [object, key, value] of [[globalThis, 'document', doc], [navigator, 'storage', { getDirectory: async () => root }]]) {
    const original = Object.getOwnPropertyDescriptor(object, key);
    Object.defineProperty(object, key, { configurable: true, value });
    t.after(() => original ? Object.defineProperty(object, key, original) : delete object[key]);
  }
  let cleanup;
  t.mock.method(globalThis, 'setTimeout', (fn, delay) => {
    if (delay === 60000) cleanup = fn;
    else queueMicrotask(fn);
    return 0;
  });
  const progress = {
    start() { events.push('start'); },
    update({ phase }) { events.push(phase); },
    retry() { events.push('retry'); },
    complete() { events.push('complete'); throw new Error('render failed'); }
  };
  const signal = new AbortController().signal;
  await assert.rejects(downloadArchive({ kind: 'image', filename: 'image.tar', signal, progress },
    async () => new Blob(['archive'])), /render failed/);
  cleanup();
  assert.deepEqual(events, ['start', 'handoff', 'save', 'complete']);
});
