import { downloadArchive } from '../../common/browser-download-task.js';
import { downloadResumableToOpfs, runConcurrentPool } from '../../common/resumable-transfer.js';
import { sha256 as sha256Hash } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { createTarFile } from '../../common/tar-writer.js';

const ASSET_CONCURRENCY = 3;

function invalidChecksums(message) {
  return Object.assign(new Error(message), { retryable: false });
}

export function readChecksums(text, targets) {
  const byName = new Map();
  for (const line of text.split(/\r?\n/)) {
    const match = /^([a-f0-9]{64})\s+\*?(\S+)$/.exec(line.trim());
    if (!match) continue;
    const [, hash, name] = match;
    if (byName.has(name) && byName.get(name) !== hash) throw invalidChecksums(`Conflicting SHA-256: ${name}`);
    byName.set(name, hash);
  }
  return targets.map(path => {
    const hash = byName.get(path.split('/').pop());
    if (!hash) throw invalidChecksums(`Missing SHA-256: ${path}`);
    return [path, hash];
  });
}

async function downloadAssets(job, { assets, checksums = {} }, { signal, progress, text, retryDelays, idleTimeoutMs }) {
  const items = assets.map(([url, name], index) => ({ url, name, index, received: 0, size: null }));
  const expected = new Map();
  const requiresChecksum = new Set(Object.values(checksums).flat());
  let retryingLayers = 0;
  function report() {
    const active = items.find(item => item.active);
    progress.update({
      phase: 'download', name: active?.name, retryingLayers,
      completed: items.reduce((sum, item) => sum + item.received, 0),
      total: items.some(item => item.size === null) ? 0 : items.reduce((sum, item) => sum + item.size, 0)
    });
  }

  async function download(item, _index, taskSignal) {
    const { url, name, index } = item;
    item.active = true;
    report();
    if (requiresChecksum.has(name) && !expected.has(name)) throw invalidChecksums(`Missing SHA-256: ${name}`);
    const { file, sha256 } = await downloadResumableToOpfs({
      directory: job, name: `asset-${index}`, label: name, expectedSha256: expected.get(name),
      signal: taskSignal, retryDelays, idleTimeoutMs, errorLabel: `${text.failed}: ${name}`,
      request: ({ signal, headers, cache }) => fetch(url, { signal, headers, cache }),
      onProgress(received, size) { item.received = received; item.size = size; report(); },
      onRetryingChange(delta) { retryingLayers += delta; report(); }
    });
    item.active = false;
    item.file = file;
    item.sha256 = sha256;
    if (checksums[name]) {
      const hashes = readChecksums(await file.text(), checksums[name]);
      for (const [target, hash] of hashes) expected.set(target, hash);
    }
    report();
  }

  // Resolve official checksums before starting large binaries. Keep archive order independent of completion order.
  await runConcurrentPool(items.filter(item => !requiresChecksum.has(item.name)), ASSET_CONCURRENCY, download, signal);
  await runConcurrentPool(items.filter(item => requiresChecksum.has(item.name)), ASSET_CONCURRENCY, download, signal);
  return items;
}

export function downloadBundle(options) {
  const { filename, signal, progress, text, plan } = options;
  let bundle;
  return downloadArchive({ kind: 'install', filename, signal, progress, unsupported: text.unsupported }, async job => {
    bundle ??= await plan(signal);
    signal.throwIfAborted();
    const { files, editable = [], folder = filename.slice(0, -4), modes = {} } = bundle;
    const encoder = new TextEncoder();
    const entries = Object.entries(files).map(([name, text]) => [name, encoder.encode(text)]);
    const downloaded = await downloadAssets(job, bundle, options);
    progress.update({ phase: 'export', name: filename });
    for (const { name, file, sha256 } of downloaded) entries.push([name, file, sha256]);
    let sums = '';
    for (const [name, data, sha256] of entries) {
      if (editable.includes(name)) continue;
      const hash = sha256 ?? bytesToHex(sha256Hash(data));
      sums += `${hash}  ${name}\n`;
    }
    entries.push(['SHA256SUMS', encoder.encode(sums)]);
    const contents = entries.map(([name, data]) => [`${folder}/${name}`, data, modes[name]]);
    return createTarFile(job, filename, contents, { signal });
  });
}
