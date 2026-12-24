import { Sha256 } from './sha256.js';

function readChunkWithTimeout(reader, idleTimeoutMs) {
  if (!idleTimeoutMs || idleTimeoutMs <= 0) return reader.read();
  let timer;
  return new Promise((resolve, reject) => {
    timer = setTimeout(() => {
      void reader.cancel().catch(() => {});
      reject(Object.assign(new Error('下载连接长时间无响应，请重试。'), { code: 'IDLE_TIMEOUT' }));
    }, idleTimeoutMs);
    reader.read().then(resolve, reject);
  }).finally(() => clearTimeout(timer));
}

// Own the writable lifecycle so failed or stopped writes never commit partial files unless explicitly requested.
export async function writeOpfsFile(handle, produce, { signal, keepExistingData = false, offset = 0 } = {}) {
  signal?.throwIfAborted();
  const writable = keepExistingData ? await handle.createWritable({ keepExistingData: true }) : await handle.createWritable();
  try {
    signal?.throwIfAborted();
    if (offset > 0) await writable.seek(offset);
    const result = await produce({
      async write(chunk) {
        signal?.throwIfAborted();
        await writable.write(chunk);
        signal?.throwIfAborted();
      }
    });
    signal?.throwIfAborted();
    await writable.close();
    return result;
  } catch (error) {
    await writable.abort().catch(() => {});
    throw error;
  }
}

// Keep hashing, byte validation and progress reporting in each feature's callbacks.
// When preservePartial is enabled, committed chunks are flushed on mid-stream network/timeout/truncation
// failures so callers can resume from the last persisted byte offset via HTTP Range requests.
export async function writeOpfsStream(handle, stream, { signal, offset = 0, preservePartial = false, idleTimeoutMs = 0, onChunk, onComplete } = {}) {
  if (!stream) throw new Error('没有返回下载数据流。');
  const reader = stream.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal?.addEventListener('abort', cancel, { once: true });
  let writable;
  try {
    signal?.throwIfAborted();
    writable = offset > 0 ? await handle.createWritable({ keepExistingData: true }) : await handle.createWritable();
    let received = offset;
    let wroteAny = false;
    let writeFailed = false;
    try {
      signal?.throwIfAborted();
      if (offset > 0) await writable.seek(offset);
      for (;;) {
        signal?.throwIfAborted();
        const { value, done } = await readChunkWithTimeout(reader, idleTimeoutMs);
        signal?.throwIfAborted();
        if (done) break;
        if (!value?.byteLength) continue;
        try {
          await writable.write(value);
        } catch (error) {
          writeFailed = true;
          throw error;
        }
        wroteAny = true;
        received += value.byteLength;
        try {
          await onChunk?.(value, received);
        } catch (error) {
          writeFailed = true;
          throw error;
        }
      }
      await onComplete?.(received);
      signal?.throwIfAborted();
      await writable.close();
      return received;
    } catch (error) {
      const canPreserve = preservePartial && wroteAny && !writeFailed && !signal?.aborted && error?.preservePartial !== false;
      if (canPreserve) {
        try {
          await writable.close();
          if (error && typeof error === 'object') error.received = received;
        } catch {
          await writable.abort().catch(() => {});
        }
      } else {
        await writable.abort().catch(() => {});
      }
      throw error;
    }
  } finally {
    signal?.removeEventListener('abort', cancel);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function hashOpfsFile(handle, { signal } = {}) {
  signal?.throwIfAborted();
  const file = await handle.getFile();
  const hash = new Sha256();
  let size = 0;
  const reader = file.stream().getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    for (;;) {
      signal?.throwIfAborted();
      const { value, done } = await reader.read();
      signal?.throwIfAborted();
      if (done) break;
      if (!value?.byteLength) continue;
      hash.update(value);
      size += value.byteLength;
    }
    return { hex: hash.hex(), size };
  } finally {
    signal?.removeEventListener('abort', cancel);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
