import { retryDownload } from '../../common/download-retry.js';
import { writeOpfsFile } from '../../common/opfs-file-writer.js';
import { createDownloadTask } from '../../common/browser-download-task.js';
import { downloadResumableToOpfs } from '../../common/resumable-transfer.js';
import { Sha256 } from '../../common/sha256.js';
import { writeArchive } from '../download/archive-format.js';

export async function downloadBundle({ filename, signal, progress, text, plan, retryDelays, idleTimeoutMs }) {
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
      const completedByAsset = assets.map(() => 0);
      let retryingAssets = 0;
      const totalCompleted = () => completedByAsset.reduce((sum, value) => sum + value, 0);

      for (const [index, [url, name]] of assets.entries()) {
        attemptSignal.throwIfAborted();
        progress.update({ phase: 'download', name, completed: totalCompleted(), total: expected, retryingLayers: retryingAssets });
        // OPFS file names cannot contain the directory separators used by TAR entries.
        const storageName = name.includes('/') ? `asset-${index}` : name;
        const { size: received, sha256 } = await downloadResumableToOpfs({
          getHandle: () => job.getFileHandle(storageName, { create: true }),
          removeFile: () => job.removeEntry(storageName).catch(() => {}),
          initialResponse: responses[index],
          expectedSize: sizes[index],
          retryDelays,
          idleTimeoutMs,
          signal: attemptSignal,
          errorLabel: `${text.failed}: ${name}`,
          request: ({ offset, wantResume, signal: reqSignal }) => fetch(url, {
            signal: reqSignal,
            headers: wantResume ? { Range: `bytes=${offset}-` } : undefined,
            cache: wantResume ? 'no-store' : undefined
          }),
          onProgress: bytes => {
            completedByAsset[index] = bytes;
            progress.update({ phase: 'download', name, completed: totalCompleted(), total: expected, retryingLayers: retryingAssets });
          },
          onRetryingChange: delta => {
            retryingAssets += delta;
            progress.update({ phase: 'download', name, completed: totalCompleted(), total: expected, retryingLayers: retryingAssets });
          }
        });

        // A chunked asset may have no Content-Length (for example the K3s installer).
        // Once read, its actual size contributes to the combined download total.
        sizes[index] = received;
        completedByAsset[index] = received;
        const updatedExpected = expectedSize();
        if (updatedExpected !== expected) {
          expected = updatedExpected;
          progress.update({ phase: 'download', name, completed: totalCompleted(), total: expected, retryingLayers: retryingAssets });
        }
        hashes.set(name, sha256);
        const fileHandle = await job.getFileHandle(storageName, { create: false });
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
