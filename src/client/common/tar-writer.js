import { createTarPacker } from 'modern-tar';
import { writeOpfsFile } from './opfs-file-writer.js';

export function createTarFile(directory, filename, entries, options) {
  return writeOpfsFile(directory, filename, writable => writeArchive(writable, entries, options), options);
}

// The library owns TAR headers, PAX records, padding and end markers.
// The caller still owns the OPFS writable's close/abort transaction.
export async function writeArchive(writable, entries, { signal } = {}) {
  signal?.throwIfAborted();
  const { readable, controller } = createTarPacker();
  const consume = readable.pipeTo(new WritableStream({
    async write(chunk) {
      signal?.throwIfAborted();
      await writable.write(chunk);
      signal?.throwIfAborted();
    }
  }), { signal });
  const produce = (async () => {
    try {
      for (const [name, data, mode = 0o644] of entries) {
        signal?.throwIfAborted();
        const body = controller.add({ name, size: data.size ?? data.byteLength, type: 'file', mode });
        if (data.stream) await data.stream().pipeTo(body, { signal });
        else {
          const writer = body.getWriter();
          try { await writer.write(data); await writer.close(); }
          finally { writer.releaseLock(); }
        }
      }
      controller.finalize();
    } catch (error) { controller.error(error); throw error; }
  })();
  // Observe both immediately and wait for production to stop before OPFS cleanup.
  const results = await Promise.allSettled([consume, produce]);
  const failure = results.find(result => result.status === 'rejected');
  if (failure) throw failure.reason;
}
