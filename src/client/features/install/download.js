import { retryDownload } from '../../common/download-retry.js';
import { writeOpfsFile, writeOpfsStream } from '../../common/opfs-file-writer.js';
import { createDownloadTask } from '../../common/browser-download-task.js';
import { Sha256 } from '../../common/sha256.js';
import { writeArchive } from '../download/archive-format.js';

export async function downloadBundle({ filename, signal, progress, text, plan }) {
  progress.start(filename);
  if (!navigator.storage?.getDirectory) throw new Error(text.unsupported);
  await retryDownload(async attempt => {
    let task;
    const responses = [], requests = [];
    const attemptController = new AbortController();
    const abortAttempt = () => attemptController.abort(signal.reason);
    signal.addEventListener('abort', abortAttempt, { once: true });
    if (signal.aborted) abortAttempt();
    const attemptSignal = attemptController.signal;
    try {
      if (attempt > 0) progress.start(filename, { preserveStartedAt: true });
      task = await createDownloadTask('install');
      attemptSignal.throwIfAborted();
      const job = task.directory;
      const { files, assets, verify, editable = [], folder = filename.slice(0, -4), modes = {} } = await plan(attemptSignal);
      const encoder = new TextEncoder();
      const entries = Object.entries(files).map(([name, text]) => [name, encoder.encode(text)]);
      let total = 0;
      const hashes = new Map();
      progress.update({ phase: 'download', completed: 0 });
      // Open all requests to obtain the combined size before reporting progress.
      requests.push(...assets.map(async ([url, name], index) => {
        const response = await fetch(url, { signal: attemptSignal });
        responses[index] = response;
        if (!response.ok) throw new Error(`${text.failed}: ${name} (${response.status})`);
      }));
      await Promise.all(requests);
      const sizes = responses.map(response => {
        const length = response.headers.get('content-length');
        const encoding = response.headers.get('content-encoding');
        const size = Number(length);
        return length !== null && (!encoding || encoding === 'identity') && Number.isSafeInteger(size) && size >= 0 ? size : null;
      });
      const expectedSize = () => sizes.every(size => size !== null) ? sizes.reduce((sum, size) => sum + size, 0) : 0;
      let expected = expectedSize();
      for (const [index, [, name]] of assets.entries()) {
        attemptSignal.throwIfAborted();
        progress.update({ phase: 'download', name, completed: total, total: expected });
        const r = responses[index];
        // OPFS file names cannot contain the directory separators used by TAR entries.
        const storageName = name.includes('/') ? `asset-${index}` : name;
        const fileHandle = await job.getFileHandle(storageName, { create: true });
        const hash = new Sha256();
        const received = await writeOpfsStream(fileHandle, r.body, {
          signal: attemptSignal,
          onChunk(value) {
            total += value.byteLength; hash.update(value);
            progress.update({ phase: 'download', name, completed: total, total: expected });
          }
        });

        // A chunked asset may have no Content-Length (for example the K3s installer).
        // Once read, its actual size contributes to the combined download total.
        sizes[index] = received;
        const updatedExpected = expectedSize();
        if (updatedExpected !== expected) {
          expected = updatedExpected;
          progress.update({ phase: 'download', name, completed: total, total: expected });
        }
        hashes.set(name, hash.hex());
        entries.push([name, await fileHandle.getFile()]);
      }
      await verify?.(entries, hashes);
      progress.update({ phase: 'export', name: filename });
      let sums = '';
      for (const [name, data] of entries) {
        if (editable.includes(name)) continue;
        const hash = hashes.get(name) || new Sha256().update(data).hex();
        sums += `${hash}  ${name}\n`;
      }
      entries.push(['SHA256SUMS', encoder.encode(sums)]);
      {
        const archiveHandle = await job.getFileHandle(filename, { create: true });
        await writeOpfsFile(archiveHandle, writable => writeArchive(writable, entries.map(([name, data]) => [`${folder}/${name}`, data, modes[name]]), { signal: attemptSignal }), { signal: attemptSignal });
        const archive = await archiveHandle.getFile();
        attemptSignal.throwIfAborted();
        progress.update({ phase: 'handoff' });
        task.save(archive, filename);
        progress.complete({ filename, size: archive.size });
      }
    } finally {
      attemptController.abort();
      await Promise.allSettled(requests);
      await Promise.all(responses.map(response => response.body?.cancel().catch(() => {})));
      await task?.finish().catch(() => {});
      signal.removeEventListener('abort', abortAttempt);
    }
  }, { signal, onRetry: (error, retry) => progress.retry(error, retry) });
}
