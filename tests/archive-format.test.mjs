import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createTarFile, writeArchive } from '../src/client/common/tar-writer.js';
import { archiveEntries, readManifest } from '../src/client/features/download/archive-format.js';

const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const fromObject = manifest => readManifest(Buffer.from(JSON.stringify(manifest)));
const extract = (archive, name) => {
  const result = spawnSync('tar', ['-xOf', '-', name], { input: archive });
  assert.equal(result.status, 0, result.stderr.toString());
  return result.stdout;
};

test('browser archive opens as tar and contains consistent OCI and Docker metadata', async () => {
  const config = Buffer.from('{"architecture":"amd64","os":"linux"}');
  const layer = Buffer.from('layer contents');
  const configDigest = sha256(config);
  const layerDigest = sha256(layer);
  const manifest = {
    schemaVersion: 2,
    mediaType: 'application/vnd.oci.image.manifest.v1+json',
    config: { digest: `sha256:${configDigest}`, size: config.length },
    layers: [{ digest: `sha256:${layerDigest}`, size: layer.length }]
  };
  const entries = await archiveEntries(await fromObject(manifest), 'library/nginx', 'nginx:latest');
  entries.push([`blobs/sha256/${configDigest}`, new Blob([config])]);
  entries.push([`blobs/sha256/${layerDigest}`, new Blob([layer])]);
  const chunks = [];
  await writeArchive({ write: async (chunk) => chunks.push(Buffer.from(chunk)) }, entries);
  const archive = Buffer.concat(chunks);

  const listing = spawnSync('tar', ['-tf', '-'], { input: archive });
  assert.equal(listing.status, 0, listing.stderr.toString());
  assert.deepEqual(listing.stdout.toString().trim().split('\n'), entries.map(([name]) => name));

  const manifestBytes = Buffer.from(JSON.stringify(manifest));
  const manifestDigest = sha256(manifestBytes);
  const index = JSON.parse(extract(archive, 'index.json'));
  const dockerManifest = JSON.parse(extract(archive, 'manifest.json'));
  const repositories = JSON.parse(extract(archive, 'repositories'));
  assert.equal(index.manifests[0].digest, `sha256:${manifestDigest}`);
  assert.equal(index.manifests[0].size, manifestBytes.length);
  assert.equal(index.manifests[0].annotations['org.opencontainers.image.ref.name'], 'latest');
  assert.equal(index.manifests[0].annotations['io.containerd.image.name'], 'docker.io/library/nginx:latest');
  assert.equal(dockerManifest[0].Config, `blobs/sha256/${configDigest}`);
  assert.deepEqual(dockerManifest[0].Layers, [`blobs/sha256/${layerDigest}`]);
  assert.deepEqual(dockerManifest[0].RepoTags, ['nginx:latest']);
  assert.equal(repositories['library/nginx'].latest, configDigest);
  assert.deepEqual(extract(archive, `blobs/sha256/${manifestDigest}`), manifestBytes);
  assert.deepEqual(extract(archive, `blobs/sha256/${configDigest}`), config);
  assert.deepEqual(extract(archive, `blobs/sha256/${layerDigest}`), layer);
});

test('OCI image names normalize shorthand and preserve namespaces and explicit registries', async () => {
  const manifest = { config: { digest: `sha256:${'a'.repeat(64)}` }, layers: [] };
  for (const [repoTag, expected] of [
    ['redis:latest', 'docker.io/library/redis:latest'],
    ['owner/image:release', 'docker.io/owner/image:release'],
    ['docker.io/library/redis:latest', 'docker.io/library/redis:latest'],
    ['registry.k8s.io/pause:3.10', 'registry.k8s.io/pause:3.10']
  ]) {
    const entries = await archiveEntries(await fromObject(manifest), 'unused', repoTag);
    const index = JSON.parse(new TextDecoder().decode(entries.find(([name]) => name === 'index.json')[1]));
    assert.equal(index.manifests[0].annotations['io.containerd.image.name'], expected);
  }
});

test('digest references do not create invalid Docker tags in archive metadata', async () => {
  const manifest = { config: { digest: `sha256:${'a'.repeat(64)}` }, layers: [] };
  const digest = `sha256:${'b'.repeat(64)}`;
  for (const [image, expectedTag] of [[`nginx@${digest}`, null], [`nginx:stable@${digest}`, 'nginx:stable']]) {
    const entries = await archiveEntries(await fromObject(manifest), 'library/nginx', image);
    const get = name => JSON.parse(new TextDecoder().decode(entries.find(([key]) => key === name)[1]));
    assert.deepEqual(get('manifest.json')[0].RepoTags, expectedTag ? [expectedTag] : []);
    const annotation = get('index.json').manifests[0].annotations;
    if (expectedTag) {
      assert.equal(annotation['io.containerd.image.name'], 'docker.io/library/nginx:stable');
      assert.equal(annotation['org.opencontainers.image.ref.name'], 'stable');
      assert.ok(get('repositories')['library/nginx'].stable);
    } else {
      assert.equal(annotation['io.containerd.image.name'], `docker.io/library/nginx@${get('index.json').manifests[0].digest}`);
      assert.equal(annotation['org.opencontainers.image.ref.name'], undefined);
      assert.deepEqual(get('repositories'), {});
    }
  }
});

test('archive preserves upstream manifest bytes and their digest', async () => {
  const bytes = new TextEncoder().encode(`{ "schemaVersion": 2, "config": {"digest":"sha256:${'a'.repeat(64)}"}, "layers": [] }\n`);
  const verified = await readManifest(bytes, `sha256:${sha256(bytes)}`);
  assert.equal(verified.verifiedSha256, sha256(bytes));
  const entries = await archiveEntries(verified, 'library/nginx', 'nginx:stable');
  const index = JSON.parse(new TextDecoder().decode(entries.find(([name]) => name === 'index.json')[1]));
  const digest = index.manifests[0].digest;
  assert.equal(digest, `sha256:${sha256(bytes)}`);
  assert.deepEqual(entries.find(([name]) => name === `blobs/sha256/${digest.slice(7)}`)[1], bytes);
});

test('library TAR encoding preserves Unicode long paths, empty files and block boundaries', async () => {
  const names = ['empty', 'one', 'before-block', 'block', 'after-block', `${'目录/'.repeat(40)}镜像层.bin`];
  const sizes = [0, 1, 511, 512, 513, 3];
  const entries = names.map((name, index) => [name, new Blob([new Uint8Array(sizes[index]).fill(index)])]);
  const parts = [];
  await writeArchive({ write: async value => parts.push(Buffer.from(value)) }, entries);
  const archive = Buffer.concat(parts);
  const listing = spawnSync('tar', ['-tf', '-'], { input: archive });
  assert.equal(listing.status, 0, listing.stderr.toString());
  assert.deepEqual(listing.stdout.toString().trim().split('\n'), names);
  for (let index = 0; index < entries.length; index++) assert.deepEqual(extract(archive, names[index]), Buffer.alloc(sizes[index], index));
});

test('an archive with an incomplete source aborts the OPFS transaction', async () => {
  const { MemoryDirectory } = await import('./helpers/opfs.mjs');
  const directory = new MemoryDirectory();
  const handle = await directory.getFileHandle('archive.tar', { create: true });
  const previous = await handle.createWritable();
  await previous.write(new TextEncoder().encode('previous committed file'));
  await previous.close();
  const source = { size: 3, stream: () => new Response('ab').body };
  await assert.rejects(createTarFile(directory, 'archive.tar', [['layer', source]]));
  assert.equal(await (await handle.getFile()).text(), 'previous committed file');
});

test('disk failure cancels the active source before archive production settles', async () => {
  const failure = new Error('disk is full');
  let cancelled = false;
  const source = { size: 16 * 1024 * 1024, stream: () => new ReadableStream({
    pull(controller) { controller.enqueue(new Uint8Array(65536)); },
    cancel() { cancelled = true; }
  }) };
  await assert.rejects(writeArchive({ write: async () => { throw failure; } }, [['layer', source]]), error => error === failure);
  assert.equal(cancelled, true);
});

test('pause during archive output cancels its source and preserves caller-owned close/abort', async () => {
  const controller = new AbortController();
  let cancelled = false;
  const source = { size: 16 * 1024 * 1024, stream: () => new ReadableStream({
    pull(stream) { stream.enqueue(new Uint8Array(65536)); },
    cancel() { cancelled = true; }
  }) };
  await assert.rejects(writeArchive({ write: async () => { controller.abort(); } }, [['layer', source]], { signal: controller.signal }), { name: 'AbortError' });
  assert.equal(cancelled, true);
  const early = new AbortController(); early.abort();
  await assert.rejects(writeArchive({ write() { assert.fail('an aborted archive cannot write'); } }, [], { signal: early.signal }), { name: 'AbortError' });
});

test('SHA-384 and SHA-512 references are verified but OCI archives still use SHA-256', async () => {
  const bytes = Buffer.from(JSON.stringify({ config: { digest: 'sha256:' + 'a'.repeat(64) }, layers: [] }));
  for (const algorithm of ['sha384', 'sha512']) {
    const digest = `${algorithm}:${createHash(algorithm).update(bytes).digest('hex')}`;
    await assert.rejects(readManifest(Buffer.concat([bytes, Buffer.from(' ')]), digest), /digest 校验失败/);
    const verified = await readManifest(bytes, digest);
    const entries = await archiveEntries(verified, 'library/nginx', 'nginx:stable');
    assert.ok(entries.some(([name, value]) => name === `blobs/sha256/${sha256(bytes)}` && value === bytes));
  }
});

test('a failed archive commit aborts the transaction without exposing the file', async () => {
  const failure = new Error('Disk full');
  let aborted = false;
  const directory = { async getFileHandle() {
    return {
      async createWritable() {
        return { async write() {}, async close() { throw failure; }, async abort() { aborted = true; } };
      },
      getFile() { assert.fail('uncommitted archive'); }
    };
  } };
  await assert.rejects(createTarFile(directory, 'image.tar', [['entry', new Uint8Array([1])]]), error => error === failure);
  assert.ok(aborted);
});
