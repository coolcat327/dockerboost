import { createTarDecoder } from 'modern-tar';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { createTarFile } from '../../../common/tar-writer.js';
import { downloadArchive } from '../../../common/browser-download-task.js';
import { k3sFiles } from '../toolkit-files.js';
import { readChecksums } from '../download.js';
import { validOptions } from '../share.js';
import { bundlePlan, deploymentFiles, fields, inventoryText, resolveToken } from './bundle.js';

function check(condition) {
  if (!condition) throw Object.assign(new Error('Invalid K3s archive'), { retryable: false });
}

async function* entries(file, signal) {
  const stream = file.stream().pipeThrough(createTarDecoder({ strict: true }), { signal });
  const seen = new Set();
  for await (const { header, body } of stream) {
    const { name, type, size } = header;
    check(!seen.has(name) && seen.size < 64);
    seen.add(name);
    // macOS tar adds AppleDouble metadata. Never copy it into the deployment.
    if (type === 'file' && /^(?:\._k3s-offline|k3s-offline\/(?:[a-z]+\/)?\._[\w.+-]+)$/.test(name)) {
      await body.cancel();
      continue;
    }
    check(name.startsWith('k3s-offline/'));
    if (type === 'directory') {
      check(!size && /^k3s-offline\/(?:scripts\/|templates\/|release\/)?$/.test(name));
      await body.cancel();
      continue;
    }
    check(type === 'file' && size > 0 && size <= file.size);
    yield { name: name.slice('k3s-offline/'.length), size, body };
  }
}

function settings(cluster, nodes, version) {
  const [release, arch, extra] = version.trim().split(/\s+/);
  const options = { release, arch, nodes };
  for (const line of cluster.split(/\r?\n/)) {
    if (/^\s*(#|$)/.test(line)) continue;
    const key = line.slice(0, line.indexOf('='));
    const value = line.slice(key.length + 1);
    check(Object.hasOwn(fields, key) && !Object.hasOwn(options, fields[key]));
    options[fields[key]] = value;
  }
  check(options.token && release && !extra && Object.values(fields).every(key => Object.hasOwn(options, key)));
  check(validOptions('k3s', options));
  return options;
}

// Keep only small text files and digests in memory. Reopen the same File for export.
export async function importBundle(file, signal, report = () => {}) {
  const hashes = new Map(), texts = new Map();
  let completed = 0, buffered = 0;
  for await (const { name, size, body } of entries(file, signal)) {
    const readText = ['cluster.conf', 'nodes.conf', 'SHA256SUMS', 'release/VERSION', 'release/HELM_VERSION'].includes(name)
      || name.startsWith('release/sha256sum-') || name.endsWith('.sha256sum');
    if (readText) {
      buffered += size;
      check(buffered <= 12 * 1024 * 1024);
    }
    const data = readText ? new Uint8Array(size) : null;
    const hash = sha256.create();
    let offset = 0;
    for await (const chunk of body) {
      signal?.throwIfAborted();
      hash.update(chunk);
      data?.set(chunk, offset);
      offset += chunk.length;
      completed += chunk.length;
      report(completed, file.size);
    }
    check(offset === size);
    hashes.set(name, bytesToHex(hash.digest()));
    if (data) texts.set(name, new TextDecoder('utf-8', { fatal: true }).decode(data));
  }
  const helm = texts.get('release/HELM_VERSION')?.trim() ?? 'none';
  const nodes = inventoryText(texts.get('nodes.conf'));
  const options = settings(texts.get('cluster.conf'), nodes, texts.get('release/VERSION'));
  check(options.helm === 'none' || options.helm === helm);
  const plan = bundlePlan({ ...options, helm });
  const fixed = [...k3sFiles, 'release/VERSION', ...(helm === 'none' ? [] : ['release/HELM_VERSION']),
    ...plan.assets.map(([, name]) => name)];
  const sums = texts.get('SHA256SUMS').trimEnd().split(/\r?\n/);
  const expected = [...fixed, 'dist-info.txt', 'SHA256SUMS', ...plan.editable];
  check(hashes.size === expected.length && expected.every(name => hashes.has(name)) && sums.length === fixed.length + 1);
  for (const name of [...fixed, 'dist-info.txt']) {
    check(sums.includes(hashes.get(name) + '  ' + name));
  }
  for (const [manifest, targets] of Object.entries(plan.checksums)) {
    for (const [name, hash] of readChecksums(texts.get(manifest), targets)) check(hashes.get(name) === hash);
  }
  const filename = plan.filename.replace(/\.tar$/, '-repacked.tar');
  const keep = new Set(fixed);
  async function* contents(changes, templates, signal) {
    const token = resolveToken(changes.token);
    const updated = deploymentFiles({ ...changes, arch: options.arch, release: options.release, helm: options.helm }, templates, token);
    const encoder = new TextEncoder();
    const manifest = fixed.map(name => hashes.get(name) + '  ' + name);
    for (const [name, value] of Object.entries(updated)) {
      const bytes = encoder.encode(value);
      if (!plan.editable.includes(name)) manifest.push(bytesToHex(sha256(bytes)) + '  ' + name);
      yield [plan.folder + '/' + name, bytes, plan.modes[name]];
    }
    for await (const { name, size, body } of entries(file, signal)) {
      if (keep.has(name)) yield [plan.folder + '/' + name, { size, stream: () => body }];
      else await body.cancel();
    }
    yield [plan.folder + '/SHA256SUMS', encoder.encode(manifest.join('\n') + '\n')];
  }
  return { options, plan: { ...plan, filename }, contents };
}

export function exportBundle(bundle, options, templates, { signal, progress, text }) {
  const { filename } = bundle.plan;
  const settings = { ...options, token: resolveToken(options.token) };
  return downloadArchive({ kind: 'install', filename, signal, progress, unsupported: text.unsupported }, job => {
    progress.update({ phase: 'export', name: filename });
    return createTarFile(job, filename, bundle.contents(settings, templates, signal), { signal });
  });
}
