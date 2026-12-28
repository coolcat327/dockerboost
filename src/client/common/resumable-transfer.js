import { waitForRetry } from './download-retry.js';
import { writeOpfsFile } from './opfs-file-writer.js';
import { sha256 as sha256Hash } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';

const DEFAULT_TRANSFER_RETRY_DELAYS = [1000, 2000, 4000, 8000, 8000];
const DEFAULT_TRANSFER_IDLE_TIMEOUT_MS = 30000;
const DEFAULT_PROGRESS_RESET_BYTES = 64 * 1024;
const DEFAULT_PROGRESS_RESUME_DELAY_MS = 500;
const DEFAULT_MAX_RESUME_SEGMENTS = 200;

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

function responseContentLength(response) {
  const length = response.headers.get('content-length');
  if (!/^\d+$/.test(length)) return null;
  const size = Number(length);
  return Number.isSafeInteger(size) && size >= 0 ? size : null;
}

export async function runConcurrentPool(items, concurrency, worker, parentSignal) {
  let cursor = 0;
  const controller = new AbortController();
  const { signal } = controller;
  const stop = () => controller.abort(parentSignal.reason);
  parentSignal?.throwIfAborted();
  parentSignal?.addEventListener('abort', stop, { once: true });
  const run = async () => {
    while (!signal.aborted && cursor < items.length) {
      const next = cursor++;
      try {
        await worker(items[next], next, signal);
      } catch (error) {
        // Preserve the first error while sibling streams and backoff timers unwind.
        controller.abort(error);
      }
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, run));
    signal.throwIfAborted();
  } finally {
    parentSignal?.removeEventListener('abort', stop);
  }
}

async function readBody(body, { signal, idleTimeoutMs }, accept) {
  if (!body) throw new Error('没有返回下载数据流。');
  const reader = body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal?.addEventListener('abort', cancel, { once: true });
  let timer, timedOut = false;
  try {
    for (;;) {
      signal?.throwIfAborted();
      if (idleTimeoutMs > 0) timer = setTimeout(() => { timedOut = true; cancel(); }, idleTimeoutMs);
      const { done, value } = await reader.read();
      clearTimeout(timer);
      signal?.throwIfAborted();
      if (timedOut) throw new Error('下载连接长时间无响应，请重试。');
      if (done) return;
      if (value?.byteLength) await accept(value);
    }
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
    reader.releaseLock();
  }
}

function validContinuation(response, offset, total) {
  const range = parseContentRange(response.headers.get('content-range'));
  if (!offset || !range || range.start !== offset) return null;
  const size = total ?? range.total;
  if (size === null || range.end >= size || (range.total !== null && range.total !== size)) return null;
  const length = responseContentLength(response);
  if (length !== null && length !== range.end - offset + 1) return null;
  return { size, end: range.end };
}

// A file keeps one writable and one running digest across all its HTTP requests.
// Only a full restart discards bytes. Network retries never reopen or reread the file.
export async function downloadResumableToOpfs({
  directory, name, label = name, request, expectedSize = null, expectedSha256,
  retryDelays = DEFAULT_TRANSFER_RETRY_DELAYS, idleTimeoutMs = DEFAULT_TRANSFER_IDLE_TIMEOUT_MS,
  progressResetBytes = DEFAULT_PROGRESS_RESET_BYTES, progressResumeDelayMs = DEFAULT_PROGRESS_RESUME_DELAY_MS,
  maxResumeSegments = DEFAULT_MAX_RESUME_SEGMENTS,
  signal, onProgress, onRetryingChange, onResumed, onNonOkResponse, errorLabel = '下载文件失败'
}) {
  let offset = 0, total = expectedSize, hash = sha256Hash.create(), sha256;
  let etag, encoded;
  let resumed = false, failures = 0, segments = 0, highWater = 0;

  async function transfer(writable) {
    async function restart() {
      if (offset) await writable.truncate(0).catch(stopTransfer);
      offset = 0;
      total = expectedSize;
      hash = sha256Hash.create();
      onProgress?.(offset, total);
    }

    async function receive(response) {
      signal?.throwIfAborted();
      let limit;
      const tag = response.headers.get('etag');
      const encoding = response.headers.get('content-encoding');
      encoded = !!encoding && encoding !== 'identity';
      if (response.status === 200) {
        if (offset) await restart();
        etag = tag;
        total = expectedSize ?? (encoded ? null : responseContentLength(response));
        limit = total;
      } else if (response.status === 206) {
        const range = validContinuation(response, offset, total);
        // A byte offset into a decoded stream cannot index an encoded representation.
        if (!range || encoded || (etag && tag && tag !== etag)) {
          await restart();
          throw new Error('上游返回了无效的续传范围。');
        }
        etag ??= tag;
        total = range.size;
        limit = range.end + 1;
        if (!resumed) onResumed?.();
        resumed = true;
      } else {
        if (response.status === 416) await restart();
        onNonOkResponse?.(response.status);
        throw new Error(`${errorLabel} (${response.status})`);
      }

      onProgress?.(offset, total);
      await readBody(response.body, { signal, idleTimeoutMs }, async chunk => {
        if (limit !== null && offset + chunk.byteLength > limit) {
          await restart();
          throw new Error('文件大小不匹配，已停止下载。');
        }
        await writable.write(chunk).catch(stopTransfer);
        hash.update(chunk);
        offset += chunk.byteLength;
        onProgress?.(offset, total);
      });
      if (total !== null && offset !== total) throw new Error('文件下载不完整，请重试。');
      sha256 = bytesToHex(hash.digest());
      if (expectedSha256 && sha256 !== expectedSha256) {
        await restart();
        throw new Error(`${label} digest 校验失败，请重试。`);
      }
      onProgress?.(offset, offset);
    }

    for (;;) {
      signal?.throwIfAborted();
      try {
        const response = await request({
          attempt: failures, offset, signal,
          headers: offset ? { Range: `bytes=${offset}-` } : undefined,
          cache: offset || failures || segments ? 'no-store' : undefined
        });
        try { return await receive(response); }
        finally { await response.body?.cancel().catch(() => {}); }
      } catch (error) {
        signal?.throwIfAborted();
        if (error?.retryable === false) throw error;
        if (offset && (encoded || offset === total)) await restart();

        // Replaying the same prefix when a server ignores Range is not progress.
        const advanced = offset - highWater;
        highWater = Math.max(highWater, offset);
        let delay;
        if (advanced >= progressResetBytes && segments < maxResumeSegments) {
          segments++;
          failures = 0;
          delay = progressResumeDelayMs;
        } else {
          if (failures >= retryDelays.length) throw error;
          delay = retryDelays[failures++];
        }
        onRetryingChange?.(1);
        try { await waitForRetry(delay, signal); }
        finally { onRetryingChange?.(-1); }
      }
    }
  }

  const file = await writeOpfsFile(directory, name, transfer, { signal }).catch(error => {
    signal?.throwIfAborted();
    stopTransfer(error);
  });
  return { file, sha256, resumed };
}

// Exhausted file retries and local storage failures must not restart the whole archive.
function stopTransfer(error) {
  throw Object.assign(error instanceof Error ? error : new Error(String(error)), { retryable: false });
}
