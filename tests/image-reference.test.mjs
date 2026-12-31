import test from 'node:test';
import assert from 'node:assert/strict';
import { archiveFilename } from '../src/common/archive-filename.js';
import { imageReference } from '../src/client/common/image-reference.js';
import { imageTarget } from '../src/common/image-syntax.js';

const sources = [
  { host: 'mirror.gcr.io', label: 'mirror.gcr.io', naming: 'docker-hub', requiresNamespace: false },
  { host: 'ghcr.io', label: 'ghcr.io', naming: 'native', requiresNamespace: true },
  { host: 'registry.k8s.io', label: 'registry.k8s.io', naming: 'native', requiresNamespace: false }
];

function reference(value, source) {
  const target = imageTarget(value, sources, { source });
  return imageReference(target, target.pinned, 'docker.example');
}

test('normalizes Docker Hub shorthand and preserves tags', () => {
  const image = reference('redis:7-alpine', 'mirror.gcr.io');
  assert.match(image.accelerated, /^docker\.example\/[a-z0-9]/, 'Docker repository path must start with an alphanumeric character');
  assert.deepEqual(image, {
    original: 'redis:7-alpine', repository: 'library/redis', reference: '7-alpine', source: 'mirror.gcr.io',
    upstream: 'library/redis:7-alpine', accelerated: 'docker.example/r/mirror.gcr.io/library/redis:7-alpine'
  });
});

test('matches a pasted registry.k8s.io reference to the k8s source', () => {
  const image = reference('registry.k8s.io/kube-proxy:v1.28.4', 'auto');
  assert.deepEqual(image, {
    original: 'registry.k8s.io/kube-proxy:v1.28.4', repository: 'kube-proxy', reference: 'v1.28.4', source: 'registry.k8s.io',
    upstream: 'kube-proxy:v1.28.4', accelerated: 'docker.example/r/registry.k8s.io/kube-proxy:v1.28.4'
  });
});

test('keeps native registry repository paths and rejects missing namespaces', () => {
  const image = reference('owner/image@sha256:abc', 'ghcr.io');
  assert.equal(image.repository, 'owner/image');
  assert.equal(image.accelerated, 'docker.example/r/ghcr.io/owner/image@sha256:abc');
  assert.throws(() => reference('redis', 'ghcr.io'), /ghcr\.io/);
});

test('uses configured repository rules for a newly added source', () => {
  const custom = { host: 'custom.example', naming: 'docker-hub' };
  const image = imageReference(imageTarget('alpine:3', sources), custom, 'docker.example');
  assert.equal(image.repository, 'library/alpine');
  assert.equal(image.accelerated, 'docker.example/r/custom.example/library/alpine:3');
});

test('qualified registry hosts select their source and reject conflicting selectors', () => {
  const hub = imageTarget('docker.io/nginx:latest', sources);
  assert.equal(hub.pinned, undefined);
  assert.equal(imageReference(hub, sources[0], 'proxy.example').repository, 'library/nginx');
  const ghcr = reference('ghcr.io/team/app:1', 'auto');
  assert.equal(ghcr.source, 'ghcr.io');
  assert.equal(ghcr.repository, 'team/app');
  assert.throws(() => reference('ghcr.io/team/app:1', 'registry.k8s.io'), /不一致/);
  const manual = reference('docker.io/nginx', 'registry.k8s.io');
  assert.equal(manual.source, 'registry.k8s.io');
  assert.equal(manual.original, 'docker.io/nginx:latest');
  assert.equal(manual.repository, 'nginx');
  const fallback = imageTarget('unknown.example/team/app:1', sources);
  assert.equal(fallback.pinned, undefined);
  assert.equal(fallback.repo, 'team/app');
  assert.equal(fallback.original, 'unknown.example/team/app:1');
});

test('rejects incomplete references and invalid repository path segments', () => {
  for (const image of [':latest', 'nginx:', 'nginx@', 'owner//image', 'owner/../image', 'owner/./image', 'nginx@sha256:abc/extra']) {
    assert.throws(() => imageTarget(image, sources), /有效的镜像名/, image);
  }
  assert.equal(imageTarget('owner/image@sha256:abc', sources).reference, 'sha256:abc');
});

test('splits a tagged digest without putting the tag into the registry repository', () => {
  const image = reference('owner/image:stable@sha256:abc', 'mirror.gcr.io');
  assert.equal(image.original, 'owner/image:stable@sha256:abc');
  assert.equal(image.repository, 'owner/image');
  assert.equal(image.reference, 'sha256:abc');
  assert.equal(image.upstream, 'owner/image@sha256:abc');
  assert.throws(() => imageTarget('owner/image:@sha256:abc', sources), /有效的镜像名/);
});

test('creates safe archive filenames', () => {
  assert.equal(archiveFilename('owner/image:1.0', 'linux/arm64'), 'owner_image_1.0_linux_arm64.tar');
  assert.equal(archiveFilename('library/postgres:18', 'linux/arm64/v8'), 'postgres_18_linux_arm64_v8.tar');
  const image = `${'a'.repeat(200)}/${'b'.repeat(40)}:${'t'.repeat(40)}`;
  const long = archiveFilename(image, 'linux/amd64');
  assert.ok(Buffer.byteLength(long) <= 240);
  assert.match(long, /^[a-zA-Z0-9._-]+\.tar$/);
  assert.equal(archiveFilename(image, 'linux/amd64'), long);
  assert.notEqual(archiveFilename(`${'a'.repeat(200)}/${'b'.repeat(39)}c:${'t'.repeat(40)}`, 'linux/amd64'), long);
  assert.notEqual(archiveFilename(image, 'linux/arm64'), long);
});

test('only the port separator changes in an accelerated Docker repository path', () => {
  const host = 'registry.example:5443';
  const target = imageTarget(host + '/team/image:1', [{ host }]);
  const image = imageReference(target, target.pinned, 'proxy.example');
  assert.equal(image.source, host);
  assert.equal(image.accelerated, 'proxy.example/r/registry.example_5443/team/image:1');
});
