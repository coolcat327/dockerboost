import test from 'node:test';
import assert from 'node:assert/strict';
import { parseBatchImages } from '../src/client/common/batch-images.js';
import { batchCommands } from '../src/client/features/download/terminal-commands.js';
import { spawnSync } from 'node:child_process';

test('Compose groups services by image and platform, supports YAML aliases', async () => {
  const result = await parseBatchImages('services:\n  web: &web\n    image: nginx:1.27\n  proxy: *web\n  arm:\n    image: nginx:1.27\n    platform: linux/arm64');
  assert.equal(result.images.length, 2);
  assert.deepEqual(result.images[0], { image: 'nginx:1.27', platform: '' });
  assert.equal(result.images[1].platform, 'linux/arm64');
});
test('Compose reports unresolved, build-only and extended services without losing valid ones', async () => {
  const result = await parseBatchImages('services:\n  a:\n    image: redis:7\n  b:\n    image: ${IMAGE}\n  c:\n    build: .\n  d:\n    extends: other');
  assert.equal(result.images.length, 1);
  assert.equal(result.issues.length, 3);
});
test('Compose rejects malformed input, duplicate keys, include and invalid services', async () => {
  for (const value of ['services: [a]', 'services: hello', 'services: {}\ninclude: other.yml', 'services:\n  a: {}\n  a: {}', 'services: [', 'x'.repeat(1024 * 1024 + 1)]) await assert.rejects(parseBatchImages(value));
  assert.equal((await parseBatchImages('services:\n  a:\n    image: "nginx; touch bad"')).issues.length, 1);
});
test('Compose preserves digest references and reports malformed platforms', async () => {
  const digest = 'sha256:' + 'a'.repeat(64);
  assert.equal((await parseBatchImages(`services:\n  a:\n    image: redis@${digest}`)).images[0].image, `redis@${digest}`);
  assert.equal((await parseBatchImages('services:\n  a:\n    image: nginx\n    platform: 42')).issues.length, 1);
});
test('batch terminal command fetches one helper and lists deduplicated image parameters', () => {
  const entry = { image: 'nginx:latest', platform: 'linux/amd64' };
  const command = batchCommands([entry, { ...entry, source: 'auto' }, { ...entry, image: 'redis:7', platform: 'linux/arm64/v8' }], 'https://example.com');
  assert.equal((command.match(/curl -fsSL/g) || []).length, 1);
  assert.match(command, /https:\/\/example.com\/assets\/development\/download-images\.sh/);
  assert.match(command, /'nginx:latest' 'linux\/amd64' 'auto'/);
  assert.match(command, /'redis:7' 'linux\/arm64\/v8' 'auto'/);
  assert.equal((command.match(/'nginx:latest'/g) || []).length, 1);
  assert.equal(spawnSync('sh', ['-n'], { input: command }).status, 0);
  assert.equal(batchCommands([], 'https://example.com'), '');
});


test('batch input accepts Compose and deduplicated image lists', async () => {
  assert.equal((await parseBatchImages('services:\n  web:\n    image: nginx:latest')).images[0].image, 'nginx:latest');
  const result = await parseBatchImages(' nginx:latest \r\nredis:7\n\nnginx:latest\nbad image');
  assert.deepEqual(result.images.map(item => item.image), ['nginx:latest', 'redis:7']);
  assert.deepEqual(result.issues.map(issue => issue.message), ['Line 5: invalid image']);
  await assert.rejects(parseBatchImages('x'.repeat(1024 * 1024 + 1)));
});

test('batch input reports incomplete image references instead of adding them', async () => {
  const list = await parseBatchImages('nginx:latest\nnginx:\nowner//image\nredis@sha256:abc\nowner/../image');
  assert.deepEqual(list.images.map(item => item.image), ['nginx:latest', 'redis@sha256:abc']);
  assert.deepEqual(list.issues.map(issue => issue.message), ['Line 2: invalid image', 'Line 3: invalid image', 'Line 5: invalid image']);
  const compose = await parseBatchImages('services:\n  good:\n    image: nginx:latest\n  bad:\n    image: "nginx:"');
  assert.deepEqual(compose.images.map(item => item.image), ['nginx:latest']);
  assert.deepEqual(compose.issues.map(issue => issue.message), ['bad: invalid image or platform']);
});

test('batch input enforces the 1 MiB limit in UTF-8 bytes', async () => {
  const multibyte = '界'.repeat(350000);
  await assert.rejects(parseBatchImages(multibyte), /exceeds 1 MiB/);
  assert.equal((await parseBatchImages('界'.repeat(300000))).issues.length, 1);
});


test('malformed Compose does not turn YAML keys into candidate images', async () => {
  for (const text of [
    'services:\n  web:\n    image: [',
    'services: [nginx]',
    'services: {}\ninclude: other.yml',
    "'services': [nginx]",
    'include: other.yml'
  ]) await assert.rejects(parseBatchImages(text));
  assert.deepEqual((await parseBatchImages('services:latest\ninclude:stable')).images.map(item => item.image), ['services:latest', 'include:stable']);
});


test('include-only configurations report the include limitation', async () => {
  for (const input of ['include: other.yml', 'include: []\nservices: {}', 'include: null\nservices: {}']) {
    await assert.rejects(parseBatchImages(input), /include is not supported/);
  }
});

test('flow mappings and JSON are parsed as Compose and localized errors preserve service names', async () => {
  for (const text of ['{services: {web: {image: nginx}}}', '{"services":{"web":{"image":"nginx"}}}']) {
    assert.deepEqual((await parseBatchImages(text)).images, [{ image: 'nginx', platform: '' }]);
  }
  const { issues } = await parseBatchImages('services:\n  "invalid service": {}');
  assert.equal(issues[0].zh, 'invalid service: 未配置 image；不执行 build');
  assert.equal((await parseBatchImages('bad image')).issues[0].zh, '第 1 行：镜像格式无效');
});

test('Compose merge keys inherit image and platform and allow service-level overrides', async () => {
  const result = await parseBatchImages(`x-defaults: &base
  image: docker.io/redis:7
  platform: linux/arm64/v8
services:
  main:
    <<: *base
  copy:
    <<: *base
  alt:
    <<: *base
    image: alternate.example:5443/team/redis:7
    platform: linux/amd64
  invalid:
    <<: *base
    platform: linux/..
`);
  assert.deepEqual(result.images, [
    { image: 'docker.io/redis:7', platform: 'linux/arm64/v8' },
    { image: 'alternate.example:5443/team/redis:7', platform: 'linux/amd64' }
  ]);
  assert.equal(result.issues.length, 1);
  assert.match(result.issues[0].message, /^invalid:/);
});

test('malformed tags, paths and ambiguous digests are not queued', async () => {
  const malformed = ['-bad', 'app:-tag', 'app:one:two', 'app@sha256:abc@sha256:def', 'app@latest', 'host:port/team/app', 'repo/.../app'];
  const { images, issues } = await parseBatchImages(malformed.join('\n'));
  assert.equal(images.length, 0);
  assert.equal(issues.length, malformed.length);
});
