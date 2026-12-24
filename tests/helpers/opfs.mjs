const missing = () => Object.assign(new Error('missing'), { name: 'NotFoundError' });
export class MemoryDirectory {
  kind = 'directory';
  files = new Map();
  async getDirectoryHandle(name, { create = false } = {}) {
    if (!this.files.has(name) && create) this.files.set(name, new MemoryDirectory());
    const entry = this.files.get(name);
    if (!entry || entry.kind !== 'directory') throw missing();
    return entry;
  }
  async getFileHandle(name, { create = false } = {}) {
    if (!this.files.has(name) && create) this.files.set(name, { kind: 'file', blob: new Blob() });
    const entry = this.files.get(name);
    if (!entry || entry.kind !== 'file') throw missing();
    return {
      kind: 'file',
      getFile: async () => entry.blob,
      async createWritable({ keepExistingData = false } = {}) {
        let buffer = keepExistingData ? new Uint8Array(await entry.blob.arrayBuffer()) : new Uint8Array(0);
        let position = 0;
        return {
          async seek(offset) { position = offset; },
          async truncate(size) {
            const next = new Uint8Array(size);
            next.set(buffer.subarray(0, Math.min(size, buffer.length)));
            buffer = next;
            if (position > size) position = size;
          },
          async write(bytes) {
            const chunk = typeof bytes === 'string' ? new TextEncoder().encode(bytes) : new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
            const end = position + chunk.byteLength;
            if (end > buffer.length) {
              const next = new Uint8Array(end);
              next.set(buffer);
              buffer = next;
            }
            buffer.set(chunk, position);
            position = end;
          },
          async close() { entry.blob = new Blob([buffer]); },
          async abort() {}
        };
      }
    };
  }
  async removeEntry(name) { if (!this.files.delete(name)) throw missing(); }
  async *entries() { yield* this.files; }
}
