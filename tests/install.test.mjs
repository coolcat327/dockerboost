import { installFiles } from './docker-kit.mjs';
import { configuration, defaults } from '../src/client/features/install/docker/bundle.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
const { outputFiles } = await build({
  stdin: {
    contents: "export * from './src/api/routes/install/docker/handlers'; export { resetComposeVersionCache } from './src/api/routes/install/docker/releases'; export { composeHistory } from './src/api/routes/install/docker/compose-versions';",
    resolveDir: process.cwd()
  },
  bundle: true, write: false, format: 'esm', platform: 'neutral'
});
const { catalogResponse, assetResponse, resetComposeVersionCache, composeHistory } = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`);
const handlers = { catalog: catalogResponse, asset: assetResponse };
const req = async path => {
  const request = new Request(`https://example.com/api/install/${path}`);
  return handlers[new URL(request.url).pathname.split('/').at(-1)](request);
};
test('fixed Docker scripts use package metadata and common lifecycle code', async () => {
  const files = installFiles('aarch64', '28.1.1', '2.35.1');
  assert.equal(spawnSync('bash', ['-n'], { input: files['install_docker.sh'] }).status, 0);
  assert.deepEqual(JSON.parse(files['daemon.json'])['registry-mirrors'], []);
  assert.doesNotMatch(files['install_docker.sh'], /https:\/\/example\.com/);
  assert.doesNotMatch(files['readme.md'], /juejin/);
  assert.match(files['readme.md'], /手动安装 Docker/);
  assert.match(files['readme.md'], /作者：coolcat/);
  assert.match(files['install_docker.sh'], /cli-plugins\/docker-compose/);
  assert.match(files['install_docker.sh'], /--validate/);
  assert.match(files['install_docker.sh'], /install -m 755 "\$work"\/docker\/\* \/usr\/bin\//);
  assert.match(files['docker.service'], /ExecStart=\/usr\/bin\/dockerd/);
  assert.equal(spawnSync('sh', ['-n'], { input: files['uninstall_docker.sh'] }).status, 0);
  assert.match(files['dist-info.txt'], /packed_at=.+[+-]\d\d:\d\d\ntimezone=.+/);
  assert.match(files['dist-info.txt'], /arch=aarch64\ndocker_version=28\.1\.1\ncompose_version=2\.35\.1/);
  assert.equal(files['install_docker.sh'], installFiles('armhf', '27.0.1', '2.0.1')['install_docker.sh']);
  for (const file of ['scripts/common.sh', 'install_docker.sh', 'uninstall_docker.sh']) {
    assert.equal(spawnSync('sh', ['-n'], { input: files[file] }).status, 0);
  }
});
test('invalid inputs fail before fetching', async () => {
  for (const path of ['catalog?arch=nope', 'asset?docker=1;id&compose=2.0.0', 'asset?docker=28.1.1&compose=2.35.1&kind=other']) await assert.rejects(req(path));
});
test('catalog resolves Compose via a manual 302 redirect, merges history, and caches across architectures', async t => {
  resetComposeVersionCache();
  t.after(() => resetComposeVersionCache());
  let githubHits = 0;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const value = String(url);
    assert.ok(!value.includes('api.github.com'));
    assert.ok(!value.includes('/expanded_assets/'));
    if (value.endsWith('/releases/latest')) {
      githubHits += 1;
      assert.equal(init.redirect, 'manual');
      return new Response(null, { status: 302, headers: { location: 'https://github.com/docker/compose/releases/tag/v5.9.0' } });
    }
    return new Response('<a href="docker-28.1.1.tgz"></a>');
  });
  const expectedVersions = ['5.9.0', ...composeHistory];
  assert.deepEqual(await (await req('catalog?arch=armhf')).json(), { docker: ['28.1.1'], compose: '5.9.0', composeVersions: expectedVersions });
  assert.deepEqual(await (await req('catalog?arch=aarch64')).json(), { docker: ['28.1.1'], compose: '5.9.0', composeVersions: expectedVersions });
  assert.equal(githubHits, 1);
});

test('catalog falls back to Homebrew when GitHub returns 429', async t => {
  resetComposeVersionCache();
  t.after(() => resetComposeVersionCache());
  let githubHits = 0, brewHits = 0;
  t.mock.method(globalThis, 'fetch', async url => {
    const value = String(url);
    if (value.endsWith('/releases/latest')) {
      githubHits += 1;
      return new Response('rate limited', { status: 429 });
    }
    if (value.includes('formulae.brew.sh')) {
      brewHits += 1;
      return Response.json({ versions: { stable: '5.9.2' } });
    }
    return new Response('<a href="docker-28.1.1.tgz"></a>');
  });
  const expectedVersions = ['5.9.2', ...composeHistory];
  assert.deepEqual(await (await req('catalog?arch=x86_64')).json(), { docker: ['28.1.1'], compose: '5.9.2', composeVersions: expectedVersions });
  assert.deepEqual(await (await req('catalog?arch=aarch64')).json(), { docker: ['28.1.1'], compose: '5.9.2', composeVersions: expectedVersions });
  assert.equal(githubHits, 1);
  assert.equal(brewHits, 1);
});

test('catalog falls back to maintained Compose history when all upstreams fail and backs off', async t => {
  resetComposeVersionCache();
  t.after(() => resetComposeVersionCache());
  let githubHits = 0, brewHits = 0;
  t.mock.method(globalThis, 'fetch', async url => {
    const value = String(url);
    if (value.endsWith('/releases/latest')) {
      githubHits += 1;
      return new Response('rate limited', { status: 429 });
    }
    if (value.includes('formulae.brew.sh')) {
      brewHits += 1;
      return new Response('unavailable', { status: 503 });
    }
    return new Response('<a href="docker-28.1.1.tgz"></a>');
  });
  assert.deepEqual(await (await req('catalog?arch=x86_64')).json(), { docker: ['28.1.1'], compose: composeHistory[0], composeVersions: [...composeHistory] });
  assert.deepEqual(await (await req('catalog?arch=aarch64')).json(), { docker: ['28.1.1'], compose: composeHistory[0], composeVersions: [...composeHistory] });
  assert.equal(githubHits, 1);
  assert.equal(brewHits, 1);
});

test('catalog keeps the last cached Compose version when a refresh hits 429 on all sources', async t => {
  resetComposeVersionCache();
  t.after(() => resetComposeVersionCache());
  t.mock.timers.enable({ apis: ['Date'] });
  let phase = 'ok';
  t.mock.method(globalThis, 'fetch', async url => {
    const value = String(url);
    if (value.endsWith('/releases/latest')) {
      if (phase === 'ok') return new Response(null, { status: 302, headers: { location: '/docker/compose/releases/tag/v5.9.0' } });
      return new Response('rate limited', { status: 429 });
    }
    if (value.includes('formulae.brew.sh')) return new Response('unavailable', { status: 503 });
    return new Response('<a href="docker-28.1.1.tgz"></a>');
  });
  const expectedVersions = ['5.9.0', ...composeHistory];
  assert.deepEqual(await (await req('catalog?arch=x86_64')).json(), { docker: ['28.1.1'], compose: '5.9.0', composeVersions: expectedVersions });
  phase = 'rate-limit';
  t.mock.timers.tick(30 * 60 * 1000 + 1);
  assert.deepEqual(await (await req('catalog?arch=x86_64')).json(), { docker: ['28.1.1'], compose: '5.9.0', composeVersions: expectedVersions });
});
test('asset returns upstream stream without buffering', async t => {
  const upstream = new Response('binary');
  t.mock.method(globalThis,'fetch', async url => { assert.match(String(url), /docker-compose-linux-x86_64$/); return upstream; });
  assert.equal((await req('asset?docker=28.1.1&compose=2.35.1&kind=compose')).body, upstream.body);
});

test('pre-install validation resolves the bundled proxy before any system files are installed', async () => {
  const { mkdtemp, mkdir, writeFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const temp = await mkdtemp(join(tmpdir(), 'docker-proxy-validation-'));
  try {
    await mkdir(join(temp, 'docker'));
    await writeFile(join(temp, 'docker', 'docker-proxy'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    await writeFile(join(temp, 'docker-compose'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    // Reproduce dockerd's executable-path validation without running a Linux daemon on macOS.
    await writeFile(join(temp, 'docker', 'dockerd'), `#!/usr/bin/env bash
if [ "$1" = --version ]; then exit 0; fi
config="\${2#--config-file=}"
proxy=$(sed -n 's/.*"userland-proxy-path": "\\([^"]*\\)".*/\\1/p' "$config")
if [ -z "$proxy" ]; then
  proxy=$(command -v docker-proxy || true)
fi
if [ -z "$proxy" ]; then
  echo 'invalid userland-proxy-path: userland-proxy is enabled, but userland-proxy-path is not set' >&2
  exit 1
fi
[[ "$proxy" = /* && -x "$proxy" ]] || exit 2
`, { mode: 0o755 });
    assert.equal(spawnSync('tar', ['-czf', 'docker-29.9.0.tgz', 'docker'], { cwd: temp }).status, 0);
    const files = installFiles('x86_64', '29.9.0', '5.6.0');
    await writeFile(join(temp, 'daemon.json'), files['daemon.json']);
    const installer = files['install_docker.sh'];
    const start = installer.indexOf('work=$(mktemp -d)');
    const end = installer.indexOf('# Check conflicts and validate target paths');
    const result = spawnSync('bash', ['-euo', 'pipefail'], {
      cwd: temp, encoding: 'utf8',
      input: `docker=29.9.0\n${installer.slice(start, end)}\ncat "$work/daemon.json"\n`
    });
    assert.equal(result.status, 0, result.stderr);
    const config = JSON.parse(result.stdout);
    assert.equal('userland-proxy-path' in config, false);
    assert.equal(config['log-driver'], 'json-file');
    assert.deepEqual(config['registry-mirrors'], []);
    assert.deepEqual(Object.keys(JSON.parse(files['daemon.json'])), ['data-root', 'registry-mirrors', 'log-driver', 'log-opts', 'live-restore']);
  } finally { await rm(temp, { recursive: true, force: true }); }
});

test('missing firewall utilities stop the installer before unpacking or system changes', async () => {
  const { mkdtemp, mkdir, writeFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = await mkdtemp(join(tmpdir(), 'dockerboost-preflight-'));
  try {
    await mkdir(join(dir, 'bin'));
    for (const [name, body] of [['dirname', 'echo .'], ['id', 'echo 0'], ['systemctl', 'exit 0'], ['tar', 'exit 0']]) {
      await writeFile(join(dir, 'bin', name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    }
    const script = installFiles('x86_64', '29.9.0', '5.6.0')['install_docker.sh'];
    const result = spawnSync('/bin/bash', ['-c', script], { cwd: dir, env: { ...process.env, PATH: join(dir, 'bin') }, encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /缺少 iptables/);
    assert.match(result.stderr, /离线主机需提前准备/);
    assert.doesNotMatch(result.stdout, /数据目录/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('Docker settings validate before download and produce a typed daemon.json', () => {
  for (const [key, value] of [['root', '/bad path'], ['root', '/data/../etc'], ['mirrors', 'invalid'],
    ['mirrors', 'https://user:pass@mirror.example'], ['driver', 'invalid'], ['size', '0m'], ['count', '0']]) {
    assert.ok(configuration({ ...defaults, [key]: value }).error);
  }
  const { config } = configuration({ root: '/srv/docker', mirrors: 'https://one.example, http://two.example:5000',
    driver: 'local', size: '20m', count: '5', live: 'false' });
  assert.deepEqual(config['registry-mirrors'], ['https://one.example', 'http://two.example:5000']);
  assert.equal(config['log-driver'], 'local');
  assert.equal(config['live-restore'], false);
  assert.deepEqual(config['log-opts'], { 'max-size': '20m', 'max-file': '5' });
  const { config: journaldConfig } = configuration({ ...defaults, driver: 'journald', size: '0m', count: '0' });
  assert.equal(journaldConfig['log-driver'], 'journald');
  assert.equal('log-opts' in journaldConfig, false);
});

test('installation upstream aborts stalled headers after 30 seconds', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(console, 'error', () => {});
  let signal;
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    signal = init.signal;
    return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
  });
  const request = req('asset?docker=28.1.1&compose=2.35.1&kind=docker');
  t.mock.timers.tick(29999);
  assert.equal(signal.aborted, false);
  t.mock.timers.tick(1);
  await assert.rejects(request, /Docker 静态文件源连接失败或超时/);
  assert.equal(signal.aborted, true);
});

test('installation upstream clears its header timeout before streaming the binary body', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let signal, controller;
  const stream = new ReadableStream({ start(value) { controller = value; } });
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    signal = init.signal;
    assert.equal(init.redirect, 'follow');
    return new Response(stream);
  });
  const response = await req('asset?docker=28.1.1&compose=2.35.1&kind=docker');
  t.mock.timers.tick(30001);
  assert.equal(signal.aborted, false);
  controller.enqueue(new TextEncoder().encode('binary'));
  controller.close();
  assert.equal(await response.text(), 'binary');
});
