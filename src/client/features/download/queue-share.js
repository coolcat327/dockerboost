import { queueSharePrefix, maxFragmentLength } from '../../common/share-link.js';
import { splitImageReference, validPlatform } from '../../../common/image-syntax.js';
const maxPayloadBytes = 1024 * 1024;
const maxQueueEntries = 1000;

function validateQueue(queue) {
  if (!Array.isArray(queue) || !queue.length) throw new Error('SHARE_INVALID');
  if (queue.length > maxQueueEntries) throw new Error('SHARE_TOO_LARGE');
  const entries = new Map();
  for (const item of queue) {
    if (!Array.isArray(item) || item.length !== 2) throw new Error('SHARE_INVALID');
    const [raw, platform] = item;
    const image = typeof raw === 'string' && raw.trim();
    if (!splitImageReference(image) || (platform !== '' && !validPlatform(platform))) throw new Error('SHARE_INVALID');
    const entry = [image, platform];
    entries.set(JSON.stringify(entry), entry);
  }
  return [...entries.values()];
}

function base64url(bytes) {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 8192) binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

async function decompress(value) {
  if (typeof DecompressionStream === 'undefined') throw new Error('SHARE_UNSUPPORTED');
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error('SHARE_INVALID');
  const bytes = Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), ch => ch.charCodeAt(0));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  let remaining = maxPayloadBytes;
  const bounded = stream.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      remaining -= chunk.byteLength;
      if (remaining < 0) throw new Error('SHARE_TOO_LARGE');
      controller.enqueue(chunk);
    }
  }));
  return new TextDecoder('utf-8', { fatal: true }).decode(await new Response(bounded).arrayBuffer());
}

export async function encodeQueueShare(entries) {
  if (entries.length > maxQueueEntries) throw new Error('SHARE_TOO_LARGE');
  const json = JSON.stringify(validateQueue(entries.map(({ image, platform = '' }) => [image, platform])));
  const bytes = new TextEncoder().encode(json);
  if (bytes.byteLength > maxPayloadBytes) throw new Error('SHARE_TOO_LARGE');
  let fragment = `${queueSharePrefix}v=1&queue=${encodeURIComponent(json)}`;
  if (fragment.length > 2048 && typeof CompressionStream !== 'undefined') {
    const compressed = new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
    const shorter = `${queueSharePrefix}v=1&gzip=${base64url(compressed)}`;
    if (shorter.length < fragment.length) fragment = shorter;
  }
  if (fragment.length > maxFragmentLength) throw new Error('SHARE_TOO_LARGE');
  return fragment;
}

export async function restoreQueueShare(hash) {
  if (!hash.startsWith(queueSharePrefix)) return null;
  if (hash.length > maxFragmentLength) throw new Error('SHARE_TOO_LARGE');
  const params = new URLSearchParams(hash.slice(queueSharePrefix.length));
  const payloads = [...params.keys()].filter(key => key === 'queue' || key === 'gzip');
  if (params.getAll('v').length !== 1 || params.get('v') !== '1' || payloads.length !== 1) throw new Error('SHARE_INVALID');
  const json = params.get('queue') ?? await decompress(params.get('gzip'));
  return validateQueue(JSON.parse(json)).map(([image, platform]) => ({ image, platform }));
}
