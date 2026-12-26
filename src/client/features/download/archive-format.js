import { bytesToHex } from '@noble/hashes/utils.js';
import { localImageTag, splitImageReference } from '../../../common/image-syntax.js';

const encoder = new TextEncoder();
const text = (value) => encoder.encode(typeof value === 'string' ? value : JSON.stringify(value));

const algorithms = { sha256: ['SHA-256', 64], sha384: ['SHA-384', 96], sha512: ['SHA-512', 128] };
async function hash(bytes, algorithm) {
  return bytesToHex(new Uint8Array(await crypto.subtle.digest(algorithm, bytes)));
}

// The registry digest covers the exact bytes, including whitespace and key order.
export async function readManifest(bytes, expectedDigest) {
  let verifiedSha256;
  if (expectedDigest !== undefined) {
    const match = typeof expectedDigest === 'string' && /^(sha256|sha384|sha512):([a-f0-9]+)$/.exec(expectedDigest);
    if (!match || match[2].length !== algorithms[match[1]][1]) throw new Error('不支持或无效的镜像清单 digest。');
    const actual = await hash(bytes, algorithms[match[1]][0]);
    if (actual !== match[2]) throw new Error('镜像清单 digest 校验失败，请重试。');
    if (match[1] === 'sha256') verifiedSha256 = actual;
  }
  const manifest = JSON.parse(new TextDecoder().decode(bytes));
  return { manifest, bytes, verifiedSha256 };
}

export async function archiveEntries({ manifest, bytes, verifiedSha256 }, repository, repoTag) {
  const manifestDigest = verifiedSha256 ?? await hash(bytes, 'SHA-256');
  const configHex = manifest.config.digest.slice(7);
  const configPath = `blobs/sha256/${configHex}`;
  const layerPaths = manifest.layers.map(item => `blobs/sha256/${item.digest.slice(7)}`);
  // OCI imports bypass Docker's RepoTags normalization. Match Docker Hub's
  // canonical name so containerd can resolve the image again during docker run.
  const tag = localImageTag(repoTag);
  // An index digest may resolve to a platform-specific manifest with a different digest.
  const displayName = (tag || `${repoTag.slice(0, repoTag.indexOf('@'))}@sha256:${manifestDigest}`).replace(/^docker\.io\//, '');
  const firstComponent = displayName.split('/')[0];
  const qualified = displayName.includes('/') && (/[.:]/.test(firstComponent) || firstComponent === 'localhost');
  const imageName = qualified ? displayName : `docker.io/${displayName.includes('/') ? '' : 'library/'}${displayName}`;
  const tagName = tag ? splitImageReference(tag).reference : null;
  const annotations = { 'io.containerd.image.name': imageName, ...(tagName ? { 'org.opencontainers.image.ref.name': tagName } : {}) };
  return [
    ['oci-layout', text('{"imageLayoutVersion":"1.0.0"}')],
    ['index.json', text({ schemaVersion: 2, manifests: [{ mediaType: manifest.mediaType, digest: `sha256:${manifestDigest}`, size: bytes.byteLength, annotations }] })],
    ['manifest.json', text([{ Config: configPath, RepoTags: tag ? [tag] : [], Layers: layerPaths }])],
    ['repositories', text(tagName ? { [repository]: { [tagName]: configHex } } : {})],
    [`blobs/sha256/${manifestDigest}`, bytes]
  ];
}
