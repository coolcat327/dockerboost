import { retryDownload } from './download-retry.js';

const activeJobs = new Set();

// Hold a cross-tab lock until the archive has been handed off and cleaned up.
export async function protectCacheJob(name, locks = navigator.locks) {
  activeJobs.add(name);
  let release;
  const held = new Promise(resolve => { release = resolve; });
  let acquired;
  const ready = new Promise(resolve => { acquired = resolve; });
  let task;
  try {
    task = locks ? locks.request(name, async () => { acquired(); await held; }) : null;
    if (task) await Promise.race([ready, task]);
  } catch (error) {
    activeJobs.delete(name);
    throw error;
  }
  return async () => {
    release();
    try { if (task) await task; }
    finally { activeJobs.delete(name); }
  };
}

export async function clearCacheDirectories(root, { matches = () => true, lockName = name => name, locks = navigator.locks } = {}) {
  for await (const [name] of root.entries()) {
    if (!matches(name)) continue;
    const key = lockName(name);
    if (activeJobs.has(key)) continue;
    const remove = async () => {
      try { await root.removeEntry(name, { recursive: true }); }
      catch (error) { if (error.name !== 'NotFoundError') throw error; }
    };
    if (locks) await locks.request(key, { ifAvailable: true }, async lock => { if (lock) await remove(); });
    else await remove();
  }
}

// Concurrent downloads share a sweep, never a task directory or a task lock.
const sweeps = new WeakMap();
export async function clearDownloadCaches({ storage = navigator.storage, locks = navigator.locks } = {}) {
  if (!storage?.getDirectory) return;
  const pending = sweeps.get(storage);
  if (pending && pending.locks === locks) return pending.promise;
  const promise = sweepDirectories(storage, locks);
  sweeps.set(storage, { locks, promise });
  try { return await promise; }
  finally { if (sweeps.get(storage)?.promise === promise) sweeps.delete(storage); }
}

// Old releases can leave large files behind. Only the current job directory needs a sweep per download.
const legacySwept = new WeakSet();
async function sweepDirectories(storage, locks) {
  const root = await storage.getDirectory();
  if (!legacySwept.has(storage)) {
    await clearCacheDirectories(root, { matches: name => name.startsWith('dockerboost-install-'), locks });
    try {
      const exports = await root.getDirectoryHandle('dockerboost-export');
      const sessions = await exports.getDirectoryHandle('sessions');
      await clearCacheDirectories(sessions, { lockName: name => `dockerboost-export-session-${name}`, locks });
    } catch (error) { if (error.name !== 'NotFoundError') throw error; }
    legacySwept.add(storage);
  }
  try {
    const jobs = await root.getDirectoryHandle(downloadDirectory);
    await clearCacheDirectories(jobs, { lockName: downloadLock, locks });
    return { root, jobs };
  } catch (error) {
    if (error.name !== 'NotFoundError') throw error;
    return { root };
  }
}

// Browsers provide no completion callback for anchor downloads; retain the file briefly.
export function saveArchive(archive, filename, cleanup, { urlApi = URL, doc = document, schedule = setTimeout } = {}) {
  const url = urlApi.createObjectURL(archive);
  try {
    const link = doc.createElement('a');
    link.href = url; link.download = filename;
    doc.body.append(link);
    try { link.click(); } finally { link.remove(); }
  } catch (error) { urlApi.revokeObjectURL(url); throw error; }
  schedule(() => {
    urlApi.revokeObjectURL(url);
    void cleanup().catch(() => {});
  }, 60000);
}

export const downloadDirectory = 'dockerboost-downloads';
const downloadLock = name => `${downloadDirectory}:${name}`;

// Feature code owns payload production; this object owns the complete storage lifecycle.
export async function createDownloadTask(kind, { storage = navigator.storage, locks = navigator.locks, id = crypto.randomUUID(), save = saveArchive, unsupported = '此浏览器不支持本地大文件下载，请复制终端命令下载。' } = {}) {
  if (!/^[a-z0-9-]+$/.test(kind)) throw new Error('Invalid download task kind');
  if (!storage?.getDirectory) {
    throw Object.assign(new Error(unsupported), { retryable: false });
  }
  const { root, jobs: existing } = await clearDownloadCaches({ storage, locks });
  const jobs = existing ?? await root.getDirectoryHandle(downloadDirectory, { create: true });
  const name = `${kind}-${id}`;
  const release = await protectCacheJob(downloadLock(name), locks);
  let directory;
  try { directory = await jobs.getDirectoryHandle(name, { create: true }); }
  catch (error) { await release(); throw error; }
  let handedOff = false, disposal;
  const dispose = () => disposal ||= (async () => {
    try { await jobs.removeEntry(name, { recursive: true }); }
    finally { await release(); }
  })();
  return {
    directory,
    save(archive, filename) {
      if (handedOff || disposal) throw new Error('Download task is already finished');
      save(archive, filename, dispose);
      handedOff = true;
    },
    async finish() { if (!handedOff) await dispose(); }
  };
}

// Only retry until the browser accepts the archive. UI errors after handoff must never save a second copy.
export async function downloadArchive({ kind, filename, label = filename, signal, progress, unsupported }, produce) {
  const size = await retryDownload(async attempt => {
    progress.start(label, { preserveStartedAt: attempt > 0 });
    const task = await createDownloadTask(kind, { unsupported });
    try {
      signal.throwIfAborted();
      const archive = await produce(task.directory);
      signal.throwIfAborted();
      progress.update({ phase: 'handoff', name: filename });
      task.save(archive, filename);
      return archive.size;
    } finally {
      await task.finish().catch(() => {});
    }
  }, { signal, onRetry: (error, retry) => progress.retry(error, retry) });
  progress.complete({ filename, size });
}
