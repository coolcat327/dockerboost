// A task owns its directory. Expose a file only after its entire producer has succeeded.
export async function writeOpfsFile(directory, name, produce, { signal } = {}) {
  signal?.throwIfAborted();
  const handle = await directory.getFileHandle(name, { create: true });
  signal?.throwIfAborted();
  const writable = await handle.createWritable();
  try {
    signal?.throwIfAborted();
    await produce(writable);
    signal?.throwIfAborted();
    await writable.close();
  } catch (error) {
    await writable.abort().catch(() => {});
    throw error;
  }
  return handle.getFile();
}
