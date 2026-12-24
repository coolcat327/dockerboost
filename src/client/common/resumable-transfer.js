import { hashOpfsFile, writeOpfsStream } from './opfs-file-writer.js';
import { Sha256 } from './sha256.js';

export const DEFAULT_TRANSFER_RETRY_DELAYS = [1000, 2000, 4000, 8000, 8000];
export const DEFAULT_TRANSFER_IDLE_TIMEOUT_MS = 30000;
export const DEFAULT_PROGRESS_RESET_BYTES = 64 * 1024;
export const DEFAULT_PROGRESS_RESUME_DELAY_MS = 500;
export const DEFAULT_MAX_RESUME_SEGMENTS = 200;

export function parseContentRange(header) {
  const match = typeof header === 'string' && /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(header.trim());
  if (!match) return null;
  const start = Number(match[1]);
  const end = Number(match[2]);
  const total = match[3] === '*' ? null : Number(match[3]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start) return null;
  if (total !== null && (!Number.isSafeInteger(total) || end >= total)) return null;
  return { start, end, total };
}

function waitWithSignal(delay, signal) {
  signal?.throwIfAborted();
  if (!delay || delay <= 0) return Promise.resolve();
  let abort;
  return new Promise((resolve, reject) => {
    abort = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(resolve, delay);
    signal?.addEventListener('abort', abort, { once: true });
  }).finally(() => signal?.removeEventListener('abort', abort));
}

function responseContentLength(response) {
  const length = response.headers.get('content-length');
  const encoding = response.headers.get('content-encoding');
  if (length === null || (encoding && encoding !== 'identity')) return null;
  const size = Number(length);
  return Number.isSafeInteger(size) && size >= 0 ? size : null;
}

export async function runConcurrentPool(items, concurrency, worker) {
  let cursor = 0;
  let failed = false;
  let firstError;
  const run = async () => {
    while (!failed) {
      const next = cursor++;
      if (next >= items.length) return;
      try {
        await worker(items[next], next);
      } catch (error) {
        if (!failed) {
          failed = true;
          firstError = error;
        }
        throw error;
      }
    }
  };
  const slots = Array.from({ length: Math.min(concurrency, items.length) }, run);
  const settled = await Promise.allSettled(slots);
  if (failed) throw firstError;
  const rejected = settled.find(item => item.status === 'rejected');
  if (rejected) throw rejected.reason;
}

/**
 * Shared single-file resumable OPFS downloader for both image layers and offline installation assets.
 */
export async function downloadResumableToOpfs({
  getHandle,
  removeFile,
  request,
  initialResponse = null,
  expectedSize = null,
  expectedSha256 = null,
  retryDelays = DEFAULT_TRANSFER_RETRY_DELAYS,
  idleTimeoutMs = DEFAULT_TRANSFER_IDLE_TIMEOUT_MS,
  progressResetBytes = DEFAULT_PROGRESS_RESET_BYTES,
  progressResumeDelayMs = DEFAULT_PROGRESS_RESUME_DELAY_MS,
  maxResumeSegments = DEFAULT_MAX_RESUME_SEGMENTS,
  signal,
  onProgress,
  onRetryingChange,
  onResumed,
  onNonOkResponse,
  errorLabel = '下载文件失败'
}) {
  let offset = 0;
  let targetSize = Number.isSafeInteger(expectedSize) && expectedSize >= 0 ? expectedSize : null;
  let resumed = false;
  let pendingInitial = initialResponse;
  let consecutiveFailures = 0;
  let totalSegments = 0;

  for (;;) {
    signal?.throwIfAborted();
    const wantResume = !pendingInitial && offset > 0 && (targetSize === null || offset < targetSize);
    try {
      let response;
      if (pendingInitial) {
        response = pendingInitial;
        pendingInitial = null;
      } else {
        response = await request({ attempt: consecutiveFailures, offset, wantResume, signal });
      }
      signal?.throwIfAborted();

      if (wantResume && response.status === 416) {
        await response.body?.cancel().catch(() => {});
        await removeFile?.();
        offset = 0;
        onProgress?.(0);
        throw new Error('续传偏移无效，正在重新下载。');
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        onNonOkResponse?.(response.status, { attempt: consecutiveFailures, wantResume });
        throw new Error(`${errorLabel} (${response.status})`);
      }

      let writeOffset = 0;
      if (wantResume) {
        if (response.status === 206) {
          const range = parseContentRange(response.headers.get('content-range'));
          if (!range || range.start !== offset || (targetSize !== null && range.total !== null && range.total !== targetSize)) {
            await response.body?.cancel().catch(() => {});
            await removeFile?.();
            offset = 0;
            onProgress?.(0);
            throw new Error('上游返回了无效的续传范围，正在重新下载。');
          }
          if (targetSize === null && range.total !== null) targetSize = range.total;
          writeOffset = offset;
          if (!resumed) {
            resumed = true;
            onResumed?.();
          }
        } else {
          // Upstream does not support Range and returned the full body (200); restart cleanly from 0.
          offset = 0;
          onProgress?.(0);
        }
      } else if (targetSize === null && response.status === 200) {
        const length = responseContentLength(response);
        if (length !== null) targetSize = length;
      }

      const handle = await getHandle();
      const incrementalHash = writeOffset === 0 ? new Sha256() : null;
      const received = await writeOpfsStream(handle, response.body, {
        signal,
        offset: writeOffset,
        preservePartial: true,
        idleTimeoutMs,
        onChunk: (chunk, totalReceived) => {
          if (targetSize !== null && totalReceived > targetSize) {
            throw Object.assign(new Error('文件大小不匹配，已停止下载。'), { preservePartial: false });
          }
          incrementalHash?.update(chunk);
          onProgress?.(totalReceived);
        },
        onComplete: totalReceived => {
          if (targetSize !== null && totalReceived !== targetSize) {
            throw Object.assign(new Error('文件下载不完整，请重试。'), { code: 'INCOMPLETE_STREAM' });
          }
        }
      });

      let actualSha256;
      if (incrementalHash) {
        actualSha256 = incrementalHash.hex();
        if (expectedSha256 && actualSha256 !== expectedSha256) {
          await removeFile?.();
          offset = 0;
          onProgress?.(0);
          throw Object.assign(new Error('blob digest 校验失败，请重试。'), { fatalDigest: !resumed });
        }
      } else {
        const verified = await hashOpfsFile(handle, { signal });
        if ((targetSize !== null && verified.size !== targetSize) || (expectedSha256 && verified.hex !== expectedSha256)) {
          await removeFile?.();
          offset = 0;
          resumed = false;
          onProgress?.(0);
          throw new Error('续传后的文件校验失败，正在重新下载。');
        }
        actualSha256 = verified.hex;
      }

      onProgress?.(received);
      return { size: received, sha256: actualSha256, resumed };
    } catch (error) {
      if (signal?.aborted) {
        await removeFile?.();
        throw error;
      }
      const advanced = Number.isSafeInteger(error?.received) && error.received > offset && (targetSize === null || error.received < targetSize)
        ? error.received - offset
        : 0;
      if (advanced > 0) {
        offset = error.received;
        onProgress?.(offset);
      } else if (offset === 0) {
        await removeFile?.();
        onProgress?.(0);
      }
      if (error?.fatalDigest) throw error;

      // Long-lived edge connections can be recycled after several minutes even while transferring
      // gigabytes smoothly. Meaningful forward progress resets consecutive failure counts.
      let delay;
      if (advanced >= progressResetBytes && totalSegments < maxResumeSegments) {
        totalSegments++;
        consecutiveFailures = 0;
        delay = progressResumeDelayMs;
      } else {
        if (consecutiveFailures >= retryDelays.length) {
          await removeFile?.();
          throw Object.assign(error instanceof Error ? error : new Error(String(error)), { retryable: false });
        }
        delay = retryDelays[consecutiveFailures];
        consecutiveFailures++;
      }

      onRetryingChange?.(1);
      try {
        await waitWithSignal(delay, signal);
      } finally {
        onRetryingChange?.(-1);
      }
    }
  }
}
