import test from 'node:test';
import assert from 'node:assert/strict';
import { archiveFilename } from '../src/common/archive-filename.js';
import { imageReference } from '../src/client/common/image-reference.js';

const context = { mirrorHost: 'docker.example', acceleratedSource: 'mirror-gcr', sources: [
  { id: 'mirror-gcr', label: 'mirror.gcr.io', host: 'mirror.gcr.io', naming: 'docker-hub', requiresNamespace: false },
  { id: 'ghcr', label: 'ghcr.io', host: 'ghcr.io', naming: 'native', requiresNamespace: true },
  { id: 'k8s', label: 'registry.k8s.io', host: 'registry.k8s.io', naming: 'native', requiresNamespace: false }
] };

test('normalizes Docker Hub shorthand and preserves tags', () => {
  const image = imageReference('redis:7-alpine', { ...context, source: 'auto' });
  assert.match(image.accelerated, /^docker\.example\/[a-z0-9]/, 'Docker repository path must start with an alphanumeric character');
  assert.deepEqual(image, {
    original: 'redis:7-alpine', repository: 'library/redis', reference: '7-alpine', source: 'auto',
    upstream: 'library/redis:7-alpine', accelerated: 'docker.example/r/mirror-gcr/library/redis:7-alpine'
  });
});

test('matches a pasted registry.k8s.io reference to the k8s source', () => {
  const image = imageReference('registry.k8s.io/kube-proxy:v1.28.4', { ...context, source: 'auto', acceleratedSource: 'k8s' });
  assert.deepEqual(image, {
    original: 'registry.k8s.io/kube-proxy:v1.28.4', repository: 'kube-proxy', reference: 'v1.28.4', source: 'k8s',
    upstream: 'kube-proxy:v1.28.4', accelerated: 'docker.example/r/k8s/kube-proxy:v1.28.4'
  });
});

test('keeps native registry repository paths and rejects missing namespaces', () => {
  const image = imageReference('owner/image@sha256:abc', { ...context, source: 'ghcr', acceleratedSource: 'ghcr' });
  assert.equal(image.repository, 'owner/image');
  assert.equal(image.accelerated, 'docker.example/r/ghcr/owner/image@sha256:abc');
  assert.throws(() => imageReference('redis', { ...context, source: 'ghcr' }), /ghcr\.io/);
});

test('uses configured repository rules for a newly added source', () => {
  const sources = [...context.sources, { id: 'custom', label: 'custom.example', host: 'custom.example', naming: 'docker-hub', requiresNamespace: false }];
  const image = imageReference('alpine:3', { ...context, sources, source: 'custom', acceleratedSource: 'custom' });
  assert.equal(image.repository, 'library/alpine');
  assert.equal(image.accelerated, 'docker.example/r/custom/library/alpine:3');
});

test('qualified registry hosts select their source and reject conflicting selectors', () => {
  const hub = imageReference('docker.io/nginx:latest', { ...context, source: 'auto' });
  assert.equal(hub.source, 'auto');
  assert.equal(hub.repository, 'library/nginx');
  const ghcr = imageReference('ghcr.io/team/app:1', { ...context, source: 'auto', acceleratedSource: 'ghcr' });
  assert.equal(ghcr.source, 'ghcr');
  assert.equal(ghcr.repository, 'team/app');
  assert.throws(() => imageReference('ghcr.io/team/app:1', { ...context, source: 'k8s' }), /不一致/);
  const manual = imageReference('docker.io/nginx', { ...context, source: 'k8s', acceleratedSource: 'k8s' });
  assert.equal(manual.source, 'k8s');
  assert.equal(manual.original, 'docker.io/nginx:latest');
  assert.equal(manual.repository, 'nginx');
  const fallback = imageReference('unknown.example/team/app:1', { ...context, source: 'auto' });
  assert.equal(fallback.source, 'auto');
  assert.equal(fallback.repository, 'team/app');
  assert.equal(fallback.original, 'unknown.example/team/app:1');
});

test('rejects incomplete references and invalid repository path segments', () => {
  for (const image of [':latest', 'nginx:', 'nginx@', 'owner//image', 'owner/../image', 'owner/./image', 'nginx@sha256:abc/extra']) {
    assert.throws(() => imageReference(image, { ...context, source: 'auto' }), /有效的镜像名/, image);
  }
  assert.equal(imageReference('owner/image@sha256:abc', { ...context, source: 'auto' }).reference, 'sha256:abc');
});

test('splits a tagged digest without putting the tag into the registry repository', () => {
  const image = imageReference('owner/image:stable@sha256:abc', { ...context, source: 'auto' });
  assert.equal(image.original, 'owner/image:stable@sha256:abc');
  assert.equal(image.repository, 'owner/image');
  assert.equal(image.reference, 'sha256:abc');
  assert.equal(image.upstream, 'owner/image@sha256:abc');
  assert.throws(() => imageReference('owner/image:@sha256:abc', { ...context, source: 'auto' }), /有效的镜像名/);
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
