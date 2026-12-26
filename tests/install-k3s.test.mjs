import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { parse } from 'yaml';
import { createPlan, configuration, templateDefaults, terminalConfiguration } from '../src/client/features/install/k3s/bundle.js';

import { encodeInstallShare, restoreInstallShare } from '../src/client/features/install/share.js';
import { writeArchive } from '../src/client/common/tar-writer.js';
import { MemoryDirectory } from './helpers/opfs.mjs';
import { downloadBundle, readChecksums } from '../src/client/features/install/download.js';
import { expandNodes, network, nextSerial } from '../src/client/features/install/k3s/nodes.js';

const dir = 'src/client/features/install/k3s/offline';
const toolkit = Object.fromEntries(readdirSync(dir, { recursive: true }).filter(file => statSync(join(dir, file)).isFile()).map(file => [file, readFileSync(join(dir, file), 'utf8')]));
const defaults = templateDefaults(toolkit);
const options = { ...defaults, arch: 'arm64', release: 'v1.34.1+k3s1', traefik: 'false', service: '10.50.0.0/16' };
const digest = data => createHash('sha256').update(data).digest('hex');

async function fixture(t, overrides = {}) {
  const cwd = mkdtempSync(join(tmpdir(), 'k3s-test-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const plan = createPlan({ ...options, ...overrides }, toolkit);
  mkdirSync(join(cwd, 'templates'));
  mkdirSync(join(cwd, 'scripts'));
  mkdirSync(join(cwd, 'release'));
  const files = { ...plan.files };
  for (const [, name] of plan.assets) files[name] = 'mock-' + name;
  const arch = overrides.arch || options.arch;
  const binaries = [arch === 'arm64' ? 'k3s-arm64' : 'k3s', `k3s-airgap-images-${arch}.tar.zst`];
  files[`release/sha256sum-${arch}.txt`] = binaries
    .map(name => digest(files['release/' + name]) + '  ' + name + '\n').join('');
  if (overrides.helm && overrides.helm !== 'none') {
    const name = `helm-${overrides.helm}-linux-${arch}.tar.gz`;
    files[`release/${name}.sha256sum`] = `${digest(files[`release/${name}`])}  ${name}\n`;
  }
  const lines = [];
  for (const [name, data] of Object.entries(files)) {
    writeFileSync(join(cwd, name), data, { mode: plan.modes[name] || 0o644 });
    if (!plan.editable.includes(name)) lines.push(`${digest(data)}  ${name}`);
  }
  writeFileSync(join(cwd, 'SHA256SUMS'), lines.join('\n') + '\n');
  const run = (script, input = '') => spawnSync('bash', ['-c', script], { cwd, input, encoding: 'utf8' });
  return { cwd, run, plan, files };
}

test('offline examples supply form defaults, comments and unchanged blank-token templates', () => {
  const custom = {
    ...toolkit,
    'templates/cluster.conf.example': toolkit['templates/cluster.conf.example'].replace('TRAEFIK=true', '# custom\nTRAEFIK=false'),
    'templates/nodes.conf.example': toolkit['templates/nodes.conf.example'].replace('k3s-server-001', 'first')
  };
  const values = templateDefaults(custom);
  assert.equal(values.traefik, 'false');
  for (const name of ['templates/cluster.conf.example', 'templates/nodes.conf.example']) {
    assert.match(toolkit[name], /^    # /);
    assert.doesNotMatch(toolkit[name], /^#/m);
  }
  assert.match(values.nodes, /^first\|/);
  const rendered = configuration(custom, values, '');
  for (const name of ['cluster.conf', 'nodes.conf']) assert.equal(rendered[name], custom['templates/' + name + '.example']);
  const { files } = createPlan(options, toolkit);
  assert.equal(files['templates/cluster.conf.example'], toolkit['templates/cluster.conf.example']);
  assert.equal(files['templates/nodes.conf.example'], toolkit['templates/nodes.conf.example']);
  assert.match(files['templates/cluster.conf.example'], /^K3S_TOKEN=$/m);
  assert.match(files['cluster.conf'], /^SERVICE_CIDR=10\.50\.0\.0\/16$/m);
});

test('one local cluster token per download, both upstream digests checked', async t => {
  const { plan } = await fixture(t);
  assert.equal(plan.folder, 'k3s-offline');
  assert.equal(plan.filename, 'k3s-offline-v1.34.1+k3s1-arm64.tar');
  assert.deepEqual(plan.editable, ['cluster.conf', 'nodes.conf']);
  const conf = plan.files['cluster.conf'];
  assert.match(conf, /^K3S_TOKEN=[0-9a-f]{64}$/m);
  assert.notEqual(createPlan(options, toolkit).files['cluster.conf'], conf);
  for (const [url] of plan.assets) {
    assert.match(url, /release=v1.34.1%2Bk3s1/);
    assert.doesNotMatch(url, /192\.168|10\.50|[a-f0-9]{64}/);
  }
  const binary = 'release/k3s-arm64', images = 'release/k3s-airgap-images-arm64.tar.zst';
  const targets = plan.checksums['release/sha256sum-arm64.txt'];
  assert.deepEqual(targets, [binary, images]);
  const lines = [digest('binary') + '  k3s-arm64', digest('images') + ' *k3s-airgap-images-arm64.tar.zst'];
  assert.deepEqual(readChecksums(lines.join('\r\n'), targets), [[binary, digest('binary')], [images, digest('images')]]);
  assert.throws(() => readChecksums(lines[0], targets), /Missing SHA-256/);
  assert.throws(() => readChecksums(lines.join('\n') + '\n' + digest('bad') + '  k3s-arm64', targets), /Conflicting SHA-256/);
});

for (const helm of ['none', 'v4.1.0']) test(`terminal K3s helper downloads, verifies and packages the selected configuration (Helm: ${helm})`, async t => {
  const settings = { ...options, helm };
  if (helm !== 'none') settings.nodes += '\nk3s-agent-002|192.168.10.15|agent';
  const { cwd, plan, files } = await fixture(t, settings);
  mkdirSync(join(cwd, 'bin'));
  const assets = Object.fromEntries(plan.assets.map(([url, name]) => {
    const parsed = new URL(url, 'https://example.com');
    return [parsed.pathname + ':' + parsed.searchParams.get('kind'), files[name]];
  }));
  writeFileSync(join(cwd, 'bin/curl'), `#!${process.execPath}
const fs = require('node:fs'); const args=process.argv.slice(2), url=new URL(args.at(-1)), output=args[args.indexOf('-o')+1];
const kind=args.find(value=>value.startsWith('kind='))?.slice(5);
const assets=${JSON.stringify(assets)};
fs.writeFileSync(output, url.pathname.endsWith('/k3s-toolkit.json') ? JSON.stringify(${JSON.stringify(toolkit)}) : process.env.CORRUPT && kind==='binary' ? 'wrong' : assets[url.pathname+':'+kind]);
`, { mode: 0o755 });
  const helper = join(cwd, '.download-k3s.sh');
  const config = terminalConfiguration(toolkit, settings);
  assert.doesNotMatch(config['cluster.conf'], /^\s*#/m);
  assert.doesNotMatch(config['nodes.conf'], /^\s*#/m);
  const run = corrupt => {
    writeFileSync(helper, readFileSync(join(dir, '../download.sh')));
    return spawnSync('bash', [helper, 'https://example.com', settings.arch, settings.release, settings.helm, 'build'], {
      cwd, input: JSON.stringify(config), encoding: 'utf8', env: { ...process.env, CORRUPT: corrupt ? '1' : '', PATH: `${join(cwd, 'bin')}:${process.env.PATH}` }
    });
  };
  const failed = run(true);
  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /官方 SHA-256 不匹配/);
  assert.ok(!readdirSync(cwd).includes(plan.filename));
  assert.ok(!readdirSync(cwd).some(name => name.startsWith('.dockerboost-install.')));
  const result = run(false);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(spawnSync('tar', ['-xf', plan.filename], { cwd }).status, 0);
  const root = join(cwd, 'k3s-offline');
  assert.equal(spawnSync('sha256sum', ['-c', 'SHA256SUMS'], { cwd: root }).status, 0);
  assert.match(readFileSync(join(root, 'cluster.conf'), 'utf8'), /^K3S_TOKEN=[a-f0-9]{64}$/m);
  assert.equal(readFileSync(join(root, 'cluster.conf'), 'utf8').replace(/^K3S_TOKEN=.*$/m, 'K3S_TOKEN='), configuration(toolkit, settings, '')['cluster.conf']);
  assert.ok(readFileSync(join(root, 'cluster.conf'), 'utf8').split('\n').includes(`HELM_VERSION=${helm}`));
  assert.equal(readdirSync(join(root, 'release')).includes('HELM_VERSION'), helm !== 'none');
  assert.equal(readFileSync(join(root, 'nodes.conf'), 'utf8'), files['nodes.conf']);
  assert.match(readFileSync(join(root, 'dist-info.txt'), 'utf8'), /^source=terminal$/m);
  assert.ok(!readdirSync(cwd).includes('.download-k3s.sh'));
});

test('optional Helm archive is pinned, verified and preserved through offline repacking', async t => {
  const helm = 'v4.1.0';
  const { cwd, run, plan, files } = await fixture(t, { helm });
  const archive = `release/helm-${helm}-linux-arm64.tar.gz`;
  assert.ok(createPlan({ ...options, arch: 'amd64', helm }, toolkit).assets.some(([, name]) => name === `release/helm-${helm}-linux-amd64.tar.gz`));
  assert.match(plan.filename, /-helm-v4\.1\.0\.tar$/);
  assert.equal(files['release/HELM_VERSION'], `${helm}\n`);
  assert.match(files['cluster.conf'], /^HELM_VERSION=v4\.1\.0$/m);
  assert.match(plan.assets.find(([, name]) => name === archive)[0], /\/helm\/asset\?arch=arm64&release=v4\.1\.0&kind=archive/);
  const targets = plan.checksums[archive + '.sha256sum'];
  assert.deepEqual(targets, [archive]);
  assert.deepEqual(readChecksums(files[archive + '.sha256sum'], targets), [[archive, digest(files[archive])]]);
  assert.throws(() => readChecksums(digest('bad') + '  different.tar.gz', targets), /Missing SHA-256/);
  const result = run('bash package.sh repack . helm.tar && mkdir expanded && tar -xf helm.tar -C expanded && cd expanded/k3s-offline && sha256sum -c SHA256SUMS');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(join(cwd, 'expanded/k3s-offline', archive), 'utf8'), files[archive]);
  assert.match(readFileSync(join(cwd, 'expanded/k3s-offline/dist-info.txt'), 'utf8'), /^helm=v4\.1\.0$/m);
  writeFileSync(join(cwd, 'cluster.conf'), files['cluster.conf'].replace(helm, 'v3.19.0'));
  assert.match(run('bash package.sh repack --check .').stderr, /HELM_VERSION 无效/);
  writeFileSync(join(cwd, 'cluster.conf'), files['cluster.conf'].replace(helm, 'none'));
  assert.equal(run('bash package.sh repack --check .').status, 0);
  writeFileSync(join(cwd, archive), 'corrupt');
  assert.match(run('bash package.sh repack --check .').stderr, /Helm 官方 SHA-256 不匹配/);
});

test('Helm CLI installs locally, skips identical binaries and honors disabled or legacy configs', async t => {
  const helm = 'v4.1.0';
  const { cwd, run, files } = await fixture(t, { helm });
  const archive = `release/helm-${helm}-linux-arm64.tar.gz`;
  mkdirSync(join(cwd, 'linux-arm64'));
  mkdirSync(join(cwd, 'bin'));
  const binary = '#!/bin/sh\necho v4.1.0\n';
  writeFileSync(join(cwd, 'linux-arm64/helm'), binary);
  assert.equal(run(`tar -czf ${archive} linux-arm64/helm`).status, 0);
  writeFileSync(join(cwd, archive + '.sha256sum'), `${digest(readFileSync(join(cwd, archive)))}  ${archive.split('/').pop()}\n`);
  const install = () => run(`source scripts/common.sh; load_config .; bundle_layout
command() { if [[ $* == '-v helm' ]]; then return 1; fi; builtin command "$@"; }
${process.platform === 'darwin' ? 'ln() { shift; command ln "$@"; }' : ''}
install_helm "$PWD/bin/helm"`);
  const first = install();
  assert.equal(first.status, 0, first.stderr);
  assert.equal(readFileSync(join(cwd, 'bin/helm'), 'utf8'), binary);
  assert.equal(statSync(join(cwd, 'bin/helm')).mode & 0o777, 0o755);
  const second = install();
  assert.equal(second.status, 0, second.stderr);
  assert.deepEqual(readdirSync(join(cwd, 'bin')), ['helm']);
  writeFileSync(join(cwd, 'bin/helm'), 'existing');
  assert.match(install().stderr, /已有不同的 Helm/);
  assert.equal(readFileSync(join(cwd, 'bin/helm'), 'utf8'), 'existing');
  writeFileSync(join(cwd, 'cluster.conf'), files['cluster.conf'].replace(/^HELM_VERSION=.*\n/m, ''));
  assert.equal(install().status, 0);
  assert.equal(readFileSync(join(cwd, 'bin/helm'), 'utf8'), 'existing');
});

for (const corrupt of ['binary', 'images', 'archive', 'checksums']) test(`K3s browser download isolates a corrupt ${corrupt}`, async t => {
  const { plan, files } = await fixture(t, { helm: 'v4.1.0' });
  const bodies = new Map(plan.assets.map(([url, name]) => [url, Buffer.from(files[name])]));
  const expected = [...bodies.values()].reduce((size, bytes) => size + bytes.length, 0);
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, { cache }) => {
    const kind = new URL(url, 'https://example.com').searchParams.get('kind');
    let bytes = bodies.get(url);
    if (kind === corrupt && !calls.includes(url)) bytes = Buffer.from('corrupt');
    if (calls.includes(url)) assert.equal(cache, 'no-store');
    calls.push(url);
    const headers = kind === 'installer' ? {} : { 'Content-Length': String(bytes.length) };
    return new Response(bytes, { headers });
  });
  const job = new MemoryDirectory();
  const jobs = { async *entries() {}, async getDirectoryHandle() { return job; }, async removeEntry() {} };
  const root = { async *entries() {}, async getDirectoryHandle(name) {
    if (name === 'dockerboost-downloads') return jobs;
    throw new DOMException('Missing', 'NotFoundError');
  } };
  const storage = Object.getOwnPropertyDescriptor(navigator, 'storage');
  Object.defineProperty(navigator, 'storage', { configurable: true, value: { async getDirectory() { return root; } } });
  t.after(() => storage ? Object.defineProperty(navigator, 'storage', storage) : delete navigator.storage);
  const document = Object.getOwnPropertyDescriptor(globalThis, 'document');
  globalThis.document = { body: { append() {} }, createElement() { return { click() {}, remove() {} }; } };
  t.after(() => document ? Object.defineProperty(globalThis, 'document', document) : delete globalThis.document);
  const timers = [];
  t.mock.method(globalThis, 'setTimeout', callback => { timers.push(callback); return 0; });

  const updates = [];
  let completed = false;
  const progress = { start() {}, update(event) { updates.push(event); }, complete() { completed = true; }, retry() { assert.fail('unexpected retry'); } };
  try {
    const download = downloadBundle({ filename: plan.filename, signal: new AbortController().signal,
      progress, text: {}, plan: () => plan, retryDelays: [0] });
    if (corrupt === 'checksums') {
      await assert.rejects(download, /Missing SHA-256/);
      assert.ok(!completed);
      assert.ok(!calls.some(url => /kind=(binary|images|archive)/.test(url)));
      return;
    }
    await download;
    assert.ok(completed);
    for (const [index, [url, name]] of plan.assets.entries()) {
      assert.equal(calls.filter(call => call === url).length, url.includes('kind=' + corrupt) ? 2 : 1);
      assert.equal(await job.files.get('asset-' + index).blob.text(), files[name]);
    }
    const downloads = updates.filter(event => event.phase === 'download');
    assert.ok(downloads.some(event => !event.total && event.completed > 0));
    assert.ok(downloads.some(event => event.retryingLayers > 0));
    assert.ok(downloads.every(event => !event.total || event.completed <= event.total));
    assert.equal(downloads.at(-1).total, expected);
    assert.equal(downloads.at(-1).completed, expected);
  } finally {
    for (const callback of timers) callback();
  }
});

test('all three entry points select only local nodes, confirm and produce correct role YAML', async t => {
  const { run, cwd, files } = await fixture(t);
  // Substitute only OS boundaries. The real entry point, selection and YAML writers run unchanged.
  writeFileSync(join(cwd, 'scripts/common.sh'), toolkit['scripts/common.sh'] + `
preflight() { RELEASE=test; ARCH=arm64; }
ip() { for addr in $LOCAL; do echo "2: eth0 inet $addr/24"; done; }
install_node() { echo "mode=$1"; write_config > result.yaml; }
`);
  writeFileSync(join(cwd, 'scripts/set-hostname.sh'), 'echo hostname-prompt\n');
  const select = (ips, command, input) => {
    const result = run(`LOCAL="${ips}" bash ./${command}`, input);
    assert.ok(!(result.stdout + result.stderr).includes(files['cluster.conf'].match(/^K3S_TOKEN=(.*)$/m)[1]));
    return result;
  };
  const yaml = () => parse(readFileSync(join(cwd, 'result.yaml'), 'utf8'));
  const first = '192.168.10.11', second = '192.168.10.12', agent = '192.168.10.14';
  const result = select(first, 'install.sh', '\ny\n');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /mode=server[\s\S]*hostname-prompt/);
  assert.equal(yaml()['cluster-init'], true);
  assert.equal(yaml()['cluster-dns'], '10.50.0.10');
  assert.deepEqual(yaml().disable, ['traefik']);
  assert.equal(yaml()['etcd-snapshot-schedule-cron'], '0 */12 * * *');
  assert.equal(yaml().server, undefined);
  assert.equal(select(second, 'scripts/server-install.sh --yes').status, 0);
  assert.equal(yaml().server, 'https://192.168.10.11:6443');
  assert.equal(yaml()['cluster-init'], undefined);
  assert.equal(select(agent, 'scripts/agent-install.sh --yes').status, 0);
  assert.equal(yaml()['cluster-cidr'], undefined);
  const unattended = select(agent, 'install.sh --yes');
  assert.match(unattended.stdout, /mode=agent/);
  assert.doesNotMatch(unattended.stdout, /hostname-prompt/);
  assert.equal(yaml()['node-name'], 'k3s-agent-001');
  assert.notEqual(select(agent, 'scripts/server-install.sh --yes').status, 0);
  assert.notEqual(select(first, 'scripts/agent-install.sh --yes').status, 0);
  assert.notEqual(select(first, 'install.sh', '4\ny\n').status, 0);
  assert.notEqual(select(first, 'install.sh', '\nn\n').status, 0);
  for (const ips of ['127.0.0.1', first + ' ' + second]) {
    assert.notEqual(select(ips, 'install.sh --yes').status, 0);
    assert.notEqual(select(ips, 'install.sh', '\ny\n').status, 0);
  }
  assert.equal(select(first + ' ' + second, 'install.sh', '2\ny\n').status, 0);
  assert.equal(yaml()['node-name'], 'k3s-server-002');
});

test('offline config generation and repack preserve edited settings and keep unrelated files out', async t => {
  const { run, cwd, files } = await fixture(t, { endpoint: '192.168.10.100' });
  for (const file of Object.keys(toolkit).filter(name => name.endsWith('.sh'))) {
    assert.equal(run('bash -n ' + file).status, 0);
  }
  const result = run('bash package.sh generate-config fresh && bash package.sh repack fresh new.tar');
  assert.equal(result.status, 0, result.stderr);
  assert.notEqual(run('bash package.sh generate-config fresh').status, 0);
  assert.notEqual(run('bash package.sh repack . new.tar').status, 0);
  const fresh = readFileSync(join(cwd, 'fresh/cluster.conf'), 'utf8');
  assert.notEqual(fresh.match(/^K3S_TOKEN=.+$/m)[0], files['cluster.conf'].match(/^K3S_TOKEN=.+$/m)[0]);
  writeFileSync(join(cwd, 'nodes.conf'), files['nodes.conf'] + 'k3s-agent-002|192.168.10.15|agent\n');
  mkdirSync(join(cwd, 'extract'));
  const archive = run('TZ=Asia/Kathmandu bash package.sh repack . expanded.tar && tar -xf expanded.tar -C extract && cd extract/k3s-offline && sha256sum -c SHA256SUMS');
  assert.equal(archive.status, 0, archive.stderr);
  const path = join(cwd, 'extract/k3s-offline');
  const webInfo = files['dist-info.txt'];
  assert.match(webInfo, /^package=k3s-offline\nsource=web\npacked_at=\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d\d:\d\d\ntimezone=.+\nrelease=v1\.34\.1\+k3s1\narch=arm64\nhelm=none\nnodes=4\nservers=3\nagents=1\n$/);
  assert.equal(readFileSync(join(cwd, 'dist-info.txt'), 'utf8'), webInfo);
  const info = readFileSync(join(path, 'dist-info.txt'), 'utf8');
  assert.match(info, /^packed_at=.+\+05:45\ntimezone=.+$/m);
  const withoutTime = data => data.replace(/^packed_at=.*\ntimezone=.*$/m, '');
  assert.equal(withoutTime(info), withoutTime(webInfo)
    .replace('source=web', 'source=repack').replace('nodes=4', 'nodes=5').replace('agents=1', 'agents=2'));
  assert.ok(readFileSync(join(path, 'SHA256SUMS'), 'utf8').includes(digest(info) + '  dist-info.txt\n'));
  assert.equal(statSync(join(path, 'cluster.conf')).mode & 0o777, 0o600);
  assert.equal(readFileSync(join(path, 'cluster.conf'), 'utf8'), files['cluster.conf']);
  assert.match(readFileSync(join(path, 'nodes.conf'), 'utf8'), /k3s-agent-002/);
  const archiveFiles = readdirSync(path, { recursive: true }).filter(file => statSync(join(path, file)).isFile()).sort();
  assert.deepEqual(archiveFiles, [...Object.keys(files), 'SHA256SUMS'].sort());
  for (const file of Object.keys(files).filter(name => name.startsWith('scripts/') || name.startsWith('release/'))) {
    assert.equal(readFileSync(join(path, file), 'utf8'), files[file]);
  }
  const nested = run('cd extract && bash k3s-offline/package.sh generate-config fresh && bash k3s-offline/package.sh repack fresh nested.tar');
  assert.equal(nested.status, 0, nested.stderr);
  assert.ok(statSync(join(path, 'nested.tar')).isFile());
  assert.equal(readFileSync(join(path, 'scripts/set-hostname.sh'), 'utf8'), toolkit['scripts/set-hostname.sh']);
  assert.equal(readFileSync(join(path, 'uninstall.sh'), 'utf8'), toolkit['uninstall.sh']);
  assert.ok(!readdirSync(path).includes('new.tar'));
  writeFileSync(join(cwd, 'release/k3s-arm64'), 'corrupt');
  assert.notEqual(run('bash package.sh repack . bad.tar').status, 0);
});

for (const arch of ['amd64', 'arm64']) {
  test(`web and offline TAR layouts and checksum paths agree for ${arch}`, async t => {
    const { cwd, run, plan, files } = await fixture(t, { arch });
    const binary = arch === 'amd64' ? 'k3s' : 'k3s-arm64';
    const expected = [
      'README.md', 'install.sh', 'uninstall.sh', 'package.sh', 'cluster.conf', 'nodes.conf', 'SHA256SUMS', 'dist-info.txt',
      'scripts/common.sh', 'scripts/server-install.sh', 'scripts/agent-install.sh', 'scripts/nodes.sh', 'scripts/set-hostname.sh',
      'templates/cluster.conf.example', 'templates/nodes.conf.example',
      'release/VERSION', 'release/install-official.sh', `release/${binary}`,
      `release/k3s-airgap-images-${arch}.tar.zst`, `release/sha256sum-${arch}.txt`
    ].sort();
    const entries = Object.entries(files).map(([name, data]) => [name, new Blob([data])]);
    for (const [manifest, targets] of Object.entries(plan.checksums)) {
      for (const [name, expected] of readChecksums(files[manifest], targets)) assert.equal(digest(files[name]), expected);
    }
    const chunks = [];
    entries.push(['SHA256SUMS', new Blob([readFileSync(join(cwd, 'SHA256SUMS'))])]);
    await writeArchive({ async write(chunk) { chunks.push(Buffer.from(chunk)); } },
      entries.map(([name, data]) => [`${plan.folder}/${name}`, data, plan.modes[name]]));
    writeFileSync(join(cwd, 'web.tar'), Buffer.concat(chunks));
    const result = run('mkdir web repacked && tar -xf web.tar -C web && cd web/k3s-offline && sha256sum -c SHA256SUMS && bash package.sh repack . ../../offline.tar && cd ../.. && tar -xf offline.tar -C repacked && cd repacked/k3s-offline && sha256sum -c SHA256SUMS');
    assert.equal(result.status, 0, result.stderr);
    for (const directory of ['web', 'repacked']) {
      const root = join(cwd, directory, plan.folder);
      assert.deepEqual(readdirSync(root, { recursive: true }).filter(name => statSync(join(root, name)).isFile()).sort(), expected);
      assert.equal(statSync(join(root, 'cluster.conf')).mode & 0o777, 0o600);
      const manifest = readFileSync(join(root, 'SHA256SUMS'), 'utf8').trim().split('\n').map(line => line.split('  ')[1]).sort();
      assert.deepEqual(manifest, expected.filter(name => !['cluster.conf', 'nodes.conf', 'SHA256SUMS'].includes(name)));
    }
  });
}

test('reject ambiguous inventory, shell expressions and overlapping networks', async t => {
  const { run, cwd, files } = await fixture(t);
  assert.equal(expandNodes(defaults.nodes).error, undefined);
  assert.equal(network('10.0.1.1/16'), undefined);
  const check = () => run('source scripts/common.sh; load_config .');
  for (const nodes of [defaults.nodes.replace('server-init', 'server'), defaults.nodes.replace('.12', '.11'), defaults.nodes.replace('.14', '.999')]) {
    assert.ok(expandNodes(nodes).error);
    writeFileSync(join(cwd, 'nodes.conf'), nodes);
    assert.notEqual(check().status, 0);
  }
  writeFileSync(join(cwd, 'nodes.conf'), defaults.nodes);
  for (const value of ['$(echo bad)', options.pod]) {
    writeFileSync(join(cwd, 'cluster.conf'), files['cluster.conf'].replace(options.service, value));
    assert.notEqual(check().status, 0);
  }
});

test('first start uses offline flags, private config and persistent certificate settings on both roles', async t => {
  const { cwd, run } = await fixture(t, { days: '3000', snapshots: 'false', endpoint: '192.168.10.100' });
  // Redirect absolute destinations to the fixture, never invoke systemd or write host settings.
  const common = toolkit['scripts/common.sh'].replaceAll('/etc/', './root/etc/').replaceAll('/usr/local/bin/k3s', './root/bin/k3s');
  writeFileSync(join(cwd, 'scripts/common.sh'), common);
  writeFileSync(join(cwd, 'release/install-official.sh'), `set -eu
test "$INSTALL_K3S_SKIP_DOWNLOAD" = true
test "$INSTALL_K3S_SKIP_SELINUX_RPM" = true
test "$CATTLE_NEW_SIGNED_CERT_EXPIRATION_DAYS" = 3000
service=k3s
if [ "$1" = agent ]; then service=k3s-agent; fi
grep -qx CATTLE_NEW_SIGNED_CERT_EXPIRATION_DAYS=3000 "./root/etc/default/$service"
test -s ./root/etc/rancher/k3s/config.yaml
test -s ./root/data/agent/images/k3s-airgap-images-arm64.tar.zst
`);
  for (const role of ['agent', 'server']) {
    const result = run(`
source scripts/common.sh
load_config .
source ./scripts/${role}-install.sh
NODE=node IP=192.168.10.15 ROLE=${role} SERVICE=${role === 'agent' ? 'k3s-agent' : 'k3s'}
K3S_DATA_DIR=./root/data IMAGES=release/k3s-airgap-images-arm64.tar.zst BINARY=release/k3s-arm64
mkdir -p root/bin
stat() { echo 1:42; }
install() {
  if [[ $1 == -D ]]; then shift; fi
  command install "$@"
}
verify_install() { echo verified; }
run_role
`);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /verified/);
    const path = join(cwd, 'root/etc/rancher/k3s/config.yaml');
    assert.equal(statSync(path).mode & 0o777, 0o600);
    assert.match(readFileSync(join(cwd, 'root/etc/rancher/k3s/dockerboost-install'), 'utf8'),
      new RegExp('^node[|]192.168.10.15[|]' + (role === 'agent' ? 'k3s-agent' : 'k3s') + '[|].+/data[|]1:42[|]3000'));
    const yaml = parse(readFileSync(path, 'utf8'));
    assert.equal(yaml.server, 'https://192.168.10.100:6443');
    assert.equal(yaml['etcd-disable-snapshots'], role === 'server' ? true : undefined);
    rmSync(join(cwd, 'root'), { recursive: true });
  }
  const warning = run(`
source scripts/common.sh
load_config .
openssl() { printf 'notBefore=start\\nnotAfter=end\\n'; }
date() { case "$*" in *start*) echo 100 ;; *end*) echo 31536100 ;; *) echo 123 ;; esac; }
check_certificate leaf.crt`);
  assert.equal(warning.status, 0, warning.stderr);
  assert.match(warning.stderr, /不足 3000 天/);
});

test('uninstall uses recorded node and data directory, checks confirmation and isolates both roles', async t => {
  const { cwd, run } = await fixture(t);
  // Run a fake official uninstaller entirely inside the disposable workspace.
  const script = toolkit['uninstall.sh']
    .replace('(( EUID == 0 ))', 'true')
    .replaceAll('/etc/', './etc/')
    .replaceAll('/usr/local/bin/', './bin/')
    .replace('require stat', 'stat() { echo "$IDENTITY"; }\nreadlink() { echo "$3"; }\nrequire stat')
    .replaceAll('$data/agent', './data/agent').replaceAll('$data/server', './data/server');
  writeFileSync(join(cwd, 'uninstall.sh'), script);
  const exec = (args = '', input = 'node\n', identity = '1:42') =>
    run(`IDENTITY=${identity} bash uninstall.sh ${args}`, input);
  assert.notEqual(exec().status, 0);
  for (const service of ['k3s', 'k3s-agent']) {
    for (const path of ['bin', 'etc/default', 'etc/rancher/k3s', 'data/agent']) mkdirSync(join(cwd, path), { recursive: true });
    const write = (name, value) => writeFileSync(join(cwd, name), value);
    write('etc/rancher/k3s/dockerboost-install', `node|10.0.0.1|${service}|/custom/k3s|1:42|3650\n`);
    write('etc/rancher/k3s/config.yaml', 'node-name: "node"\nnode-ip: "10.0.0.1"\ndata-dir: "/custom/k3s"\ntoken: "hidden-test-token"\n');
    write(`bin/${service}-uninstall.sh`, `set -eu
test "$K3S_DATA_DIR" = /custom/k3s
rmdir ./data/agent
rm ./etc/rancher/k3s/config.yaml ./etc/rancher/k3s/dockerboost-install "$0"
echo called
`);
    write('cluster.conf', 'K3S_DATA_DIR=/changed');
    const dry = exec('--dry-run');
    assert.equal(dry.status, 0, dry.stderr);
    assert.match(dry.stderr, /custom\/k3s/);
    assert.doesNotMatch(dry.stdout + dry.stderr, /called|hidden-test-token/);
    assert.notEqual(exec('', '\n').status, 0);
    assert.notEqual(exec('', 'other\n').status, 0);
    assert.notEqual(exec('', 'node\n', '2:99').status, 0);
    assert.notEqual(exec('--yes').status, 0);
    write(`etc/default/${service}`, 'custom\n');
    assert.notEqual(exec().status, 0);
    write(`etc/default/${service}`, 'CATTLE_NEW_SIGNED_CERT_EXPIRATION_DAYS=3650\n');
    const result = exec();
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /called/);
    assert.deepEqual(readdirSync(join(cwd, 'etc/default')), []);
    assert.notEqual(exec().status, 0);
  }
});

test('hostname changes require confirmation and use the installed node, independent of current inventory', async t => {
  const { cwd, run } = await fixture(t);
  const script = toolkit['scripts/set-hostname.sh'].replace('(( EUID == 0 ))', 'true')
    .replaceAll('/etc/rancher/k3s/', './');
  writeFileSync(join(cwd, 'scripts/set-hostname.sh'), script);
  writeFileSync(join(cwd, 'scripts/common.sh'), toolkit['scripts/common.sh'] + `
uname() { cat current; }
hostnamectl() {
  if [[ $# == 1 && $1 == --static ]]; then cat static; return; fi
  [[ "$*" == '--static --transient set-hostname k3s-server-002' ]] || return 1
  echo "$4" > current
  echo "$4" > static
  echo changed
}
`);
  const set = input => run('bash scripts/set-hostname.sh', input);
  assert.notEqual(set('y\n').status, 0);
  writeFileSync(join(cwd, 'dockerboost-install'), 'k3s-server-002|192.168.10.12|k3s|/data/k3s|1:1|3650\n');
  writeFileSync(join(cwd, 'config.yaml'), 'node-name: "other"\nnode-ip: "192.168.10.12"\n');
  assert.notEqual(set('y\n').status, 0);
  writeFileSync(join(cwd, 'config.yaml'), 'node-name: "k3s-server-002"\nnode-ip: "192.168.10.12"\n');
  writeFileSync(join(cwd, 'nodes.conf'), 'unrelated');
  for (const file of ['current', 'static']) writeFileSync(join(cwd, file), 'original\n');
  for (const input of ['', '\n', 'n\n']) assert.match(set(input).stdout, /保留原主机名/);
  const result = set('y\n');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /changed/);
  assert.match(set('y\n').stdout, /无需修改/);
});

test('browser and offline expansion agree on mixed ranges, decimal padding, groups and cross-subnet addresses', async t => {
  const nodes = [
    defaults.nodes,
    'k3s-gpu-{008}|192.168.20.21-23,192.168.20.30,192.168.20.40-192.168.20.41|agent',
    'k3s-gpu-{014}|192.168.21.21-22|agent',
    'k3s-worker-{999}|192.168.30.255-192.168.31.1|agent',
    'legacy-node|192.168.31.2|agent'
  ].join('\n');
  const { run, files } = await fixture(t, { nodes });
  const { rows, servers, agents } = expandNodes(nodes);
  assert.equal(servers, 3);
  assert.equal(agents, 13);
  assert.match(files['dist-info.txt'], /nodes=16\nservers=3\nagents=13\n$/);
  assert.equal(nextSerial(rows, 'gpu'), '016');
  assert.equal(nextSerial(rows, 'server'), '004');
  assert.equal(nextSerial(rows, 'storage'), '001');
  assert.equal(nextSerial(rows, 'worker'), '1002');
  assert.equal(rows[6].name, 'k3s-gpu-010');
  assert.match(files['nodes.conf'], /k3s-gpu-\{008\}/);
  const expanded = run('bash scripts/nodes.sh expand');
  assert.equal(expanded.status, 0, expanded.stderr);
  assert.equal(expanded.stdout.trim(), rows.map(({ name, ip, role }) => [name, ip, role].join('|')).join('\n'));
  assert.match(run('bash scripts/nodes.sh summary').stdout, /Server 3 · Agent 13/);
  assert.match(run('bash scripts/nodes.sh list').stdout, /legacy-node/);
});

test('range errors are rejected before download and by offline check without partial expansion', async t => {
  const { run, cwd } = await fixture(t);
  for (const [entry, error] of [
    ['gpu|192.168.20.1-5|agent', 'template'],
    ['gpu-{001}|192.168.20.10-5|agent', 'range'],
    ['gpu-{001}|192.168.20.10-256|agent', 'range'],
    ['gpu-{001}|192.168.20.10,|agent', 'range'],
    ['gpu-{001}|192.168.10.10-15|agent', 'duplicate'],
    ['k3s-agent-{001}|192.168.20.1-5|agent', 'duplicate'],
    ['gpu-{001}|10.42.0.15|agent', 'conflict'],
    ['gpu-{001}|10.50.0.14-15|agent', 'conflict'],
    ['gpu-{001}|10.0.0.1-10.255.255.255|agent', 'limit'],
    ['gpu-{000}|192.168.20.1|agent', 'invalid']
  ]) {
    const nodes = defaults.nodes + '\n' + entry;
    assert.equal(expandNodes(nodes, [network(options.pod), network(options.service)]).error, error);
    writeFileSync(join(cwd, 'nodes.conf'), nodes);
    const result = run('bash scripts/nodes.sh expand');
    assert.notEqual(result.status, 0, entry);
    assert.equal(result.stdout, '');
  }
  const invalid = defaults.nodes.replace('192.168.10.11', '192.168.10.11-11');
  assert.equal(expandNodes(invalid).error, 'init');
  writeFileSync(join(cwd, 'nodes.conf'), invalid);
  assert.notEqual(run('bash scripts/nodes.sh check').status, 0);
});

test('large inventories show only local matches by default, search retains global indices', async t => {
  const nodes = defaults.nodes.replace('192.168.10.14', '192.168.10.21-120');
  const { run } = await fixture(t, { nodes });
  const select = `source scripts/common.sh
ip() { echo '2: eth0 inet 192.168.10.56/24'; }
load_config .
select_node auto false
echo "$NODE"`;
  const result = run(select, '\n');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /103 .*Server 3 · Agent 100/);
  assert.match(result.stdout, /k3s-agent-036/);
  assert.doesNotMatch(result.stdout, /k3s-agent-099/);
  const search = run(select, 'S\nagent-099\n39\n');
  assert.equal(search.status, 0, search.stderr);
  assert.match(search.stdout, /102 .*k3s-agent-099/);
  assert.match(search.stdout, /k3s-agent-036\n$/);
});

test('package menu isolates clusters, rotates copied tokens by default, and bundles only the selection', async t => {
  const { run, cwd, files } = await fixture(t);
  const menu = input => run('bash package.sh', input + '0\n');
  const read = file => readFileSync(join(cwd, file), 'utf8');
  const token = conf => conf.match(/^K3S_TOKEN=(.+)$/m)[1];
  const result = menu('2\nproduction\n3\n2\ntesting\n\n3\n2\nexpansion\nKEEP\n4\n6\n2\n7\n2\n');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /配置和发行资源校验通过/);
  assert.match(result.stdout, /k3s-server-001/);
  const production = read('configs/production/cluster.conf');
  const testing = read('configs/testing/cluster.conf');
  assert.notEqual(token(production), token(testing));
  assert.equal(token(production), token(read('configs/expansion/cluster.conf')));
  for (const conf of [production, testing, files['cluster.conf']]) {
    assert.ok(!(result.stdout + result.stderr).includes(token(conf)));
  }
  assert.equal(statSync(join(cwd, 'configs/production/cluster.conf')).mode & 0o777, 0o600);
  const pack = menu('1\ny\n5\n3\ny\n');
  assert.equal(pack.status, 0, pack.stderr);
  const outputs = readdirSync(join(cwd, 'output'));
  assert.equal(outputs.length, 2, pack.stdout + pack.stderr);
  for (const [name, config] of [['current', files['cluster.conf']], ['production', production]]) {
    const tar = outputs.find(file => file.startsWith('k3s-' + name + '-v1.34.1+k3s1-arm64-'));
    assert.ok(tar);
    const extract = run(`mkdir ${name} && tar -xf output/${tar} -C ${name} && cd ${name}/k3s-offline && sha256sum -c SHA256SUMS`);
    assert.equal(extract.status, 0, extract.stderr);
    assert.equal(read(name + '/k3s-offline/cluster.conf'), config);
    assert.deepEqual(readdirSync(join(cwd, name, 'k3s-offline')).sort(), [...new Set(Object.keys(files).map(file => file.split('/')[0]).concat('SHA256SUMS'))].sort());
  }
  assert.equal(read('cluster.conf'), files['cluster.conf']);
  assert.equal(read('configs/production/cluster.conf'), production);
});

test('package management recovers from invalid selections, refuses overwrites and validates local changes', async t => {
  const { run, cwd, files } = await fixture(t);
  const menu = run('bash package.sh', '2\n../outside\n2\nprod\n2\nprod\n5\n1\nn\n4\n0\n');
  assert.equal(menu.status, 0);
  assert.match(menu.stderr, /名称无效/);
  assert.match(menu.stderr, /避免覆盖已有配置/);
  assert.match(menu.stdout, /配置有效/);
  assert.ok(!readdirSync(cwd).includes('output'));
  writeFileSync(join(cwd, 'README.md'), files['README.md'] + '\nlocal changes\n');
  assert.match(run('bash package.sh repack --check .').stderr, /本地文件有改动/);
  assert.notEqual(run('bash package.sh repack . local.tar', 'n\n').status, 0);
  const local = run('bash package.sh repack . local.tar && mkdir check && tar -xf local.tar -C check && cd check/k3s-offline && sha256sum -c SHA256SUMS', 'y\n');
  assert.equal(local.status, 0, local.stderr);
  writeFileSync(join(cwd, 'release/install-official.sh'), 'changed');
  assert.notEqual(run('bash package.sh repack --check .').status, 0);
  writeFileSync(join(cwd, 'release/install-official.sh'), files['release/install-official.sh']);
  writeFileSync(join(cwd, 'release/k3s-arm64'), 'changed');
  const check = run('bash package.sh repack --check .');
  assert.notEqual(check.status, 0);
  assert.match(check.stderr, /官方 SHA-256/);
});

test('installation share accepts only valid configuration fields, round trips K3s inventory and excludes secrets', () => {
  const settings = { ...options, endpoint: '192.168.10.100', dir: '/srv/k3s', snapshots: 'false', hours: '6', retention: '9',
    nodes: defaults.nodes + '\nk3s-gpu-{001}|192.168.20.1-10|agent' };
  const hash = encodeInstallShare('k3s', { ...settings, K3S_TOKEN: 'secret-token' });
  assert.deepEqual(restoreInstallShare(hash), { mode: 'k3s', options: settings });
  assert.deepEqual(restoreInstallShare(hash.replace('&helm=none', '')), { mode: 'k3s', options: settings });
  assert.equal(restoreInstallShare(hash.replace('helm=none', 'helm=v2.1.0')), null);
  assert.equal(restoreInstallShare(hash.replace('helm=none', 'helm=v3.19.0')), null);
  assert.throws(() => encodeInstallShare('k3s', { ...settings, helm: 'v3.19.0' }), /SHARE_INVALID/);
  assert.throws(() => createPlan({ ...settings, helm: 'v3.19.0' }, toolkit), /Invalid Helm release/);
  assert.doesNotMatch(hash, /token/i);
  assert.equal(restoreInstallShare(hash + '&K3S_TOKEN=secret-token'), null);
  assert.equal(restoreInstallShare(hash + '&arch=amd64'), null);
  assert.equal(restoreInstallShare(hash.replace('arch=arm64', 'arch=unknown')), null);
  assert.throws(() => encodeInstallShare('k3s', { ...settings, pod: settings.service }), /SHARE_INVALID/);
  assert.throws(() => encodeInstallShare('k3s', { ...settings, nodes: settings.nodes + '\n#' + 'x'.repeat(65536) }), /SHARE_TOO_LARGE/);
  assert.equal(restoreInstallShare('#install?v=1&mode=unknown'), null);
});

for (const restore of [false, true, 'missing-helm', 'missing-release']) test(`K3s editor is usable before catalog, after errors and across retries (shared: ${restore})`, async t => {
  const { initK3s } = await import('../src/client/features/install/k3s/index.js');
  const elements = new Map();
  function get(selector) {
    if (!elements.has(selector)) elements.set(selector, {
      dataset: {}, style: {}, classList: { toggle() {} }, listeners: {}, children: [],
      addEventListener(type, fn) { this.listeners[type] = fn; },
      querySelector: get, querySelectorAll: () => [],
      setAttribute() {}, removeAttribute() {}, setCustomValidity() {},
      replaceChildren(...items) { this.children = this.options = items; this.value = items[0]?.value || ''; },
      append(item) { this.children.push(item); }
    });
    return elements.get(selector);
  }
  const fields = Object.fromEntries(Object.entries(options).map(([name, value]) =>
    [name, { ...get(name), name, value: name === 'arch' ? value : '' }]));
  get('form').elements = fields;
  get('form').reportValidity = () => true;
  get('form').checkValidity = () => true;
  get('form').querySelectorAll = () => Object.values(fields);
  const copied = [];
  const shared = restore ? { ...options, arch: 'amd64', release: restore === 'missing-release' ? 'v1.35.0+k3s1' : 'v1.36.4+k3s2', helm: restore === 'missing-helm' ? 'v4.0.0' : 'v4.1.0', endpoint: '192.168.10.100', dir: '/srv/k3s', snapshots: 'false' } : undefined;
  const globals = {
    window: { location: { origin: 'https://example.com', pathname: '/', search: '' } },
    navigator: { clipboard: { async writeText(url) { copied.push(url); } } },
    __K3S_EDITOR__: { templates: toolkit, files: Object.keys(toolkit) },
    Option: class { constructor(text, value) { this.textContent = text; this.value = value; } },
    document: { createElement() {
      const inputs = ['role', 'group', 'start', 'addresses'].map(key =>
        ({ ...get(key), dataset: { key }, previousElementSibling: {} }));
      return { querySelectorAll: () => inputs, querySelector: get };
    } }
  };
  for (const [key, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    t.after(() => original ? Object.defineProperty(globalThis, key, original) : delete globalThis[key]);
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  const pending = Promise.withResolvers();
  const requests = t.mock.method(globalThis, 'fetch', () => pending.promise);
  const ui = initK3s(get('panel'), { shared });
  ui.setLanguage(false);
  assert.equal(requests.mock.callCount(), 2);
  assert.match(requests.mock.calls[0].arguments[0], /k3s\/catalog/);
  assert.match(requests.mock.calls[1].arguments[0], /k3s\/helm\/catalog/);
  assert.equal(get('.k3s-group-list').children.length, 3);
  assert.equal(fields.nodes.value, defaults.nodes);
  if (shared) {
    assert.equal(fields.arch.value, shared.arch);
    assert.equal(fields.endpoint.value, shared.endpoint);
    assert.equal(fields.dir.value, shared.dir);
  }
  assert.match(get('[data-node-preview]').value, /k3s-agent-001/);
  assert.ok(!get('fieldset').disabled);
  assert.ok(get('[type=submit]').disabled);
  fields.dir.value = '/data/edited';
  get('form').listeners.input();
  assert.equal(get('#k3s-copy-command').disabled, true);
  pending.resolve(new Response(null, { status: 503 }));
  await new Promise(resolve => setImmediate(resolve));
  const reload = get('[data-label=retry]');
  assert.ok(!reload.disabled && !reload.hidden && !get('fieldset').disabled);
  assert.ok(fields.release.disabled);
  ui.setLanguage(true);
  assert.match(fields.release.options[0].textContent, /Try again/);
  let versions = ['bad'];
  requests.mock.mockImplementation(async url => Response.json({ versions: url.includes('/helm/') ? ['v4.2.0', 'v4.1.0'] : versions }));
  await reload.listeners.click();
  assert.ok(get('[type=submit]').disabled);
  versions = ['v1.37.3+k3s1', 'v1.36.4+k3s2'];
  await reload.listeners.click();
  if (restore === 'missing-release') {
    assert.equal(fields.release.value, '');
    assert.ok(get('[type=submit]').disabled);
    assert.ok(fields.release.options[0].textContent.includes(shared.release));
    await get('[data-label=share]').listeners.click();
    assert.equal(restoreInstallShare(new URL(copied.pop()).hash).options.release, shared.release);
  } else assert.equal(fields.release.value, shared?.release || versions[0]);
  assert.ok(fields.helm.options.every(option => !option.value.startsWith('v3.')));
  if (restore === 'missing-helm') {
    assert.equal(fields.helm.value, '');
    assert.ok(get('[type=submit]').disabled);
  } else {
    assert.equal(fields.helm.value, shared?.helm || 'none');
  }
  fields.helm.value = 'v4.1.0';
  get('form').listeners.change();
  fields.release.value = versions[1];
  get('form').listeners.change();
  await reload.listeners.click();
  assert.equal(fields.release.value, versions[1]);
  assert.equal(fields.helm.value, 'v4.1.0');
  assert.equal(fields.dir.value, '/data/edited');
  assert.match(get('#k3s-command').textContent, /download-k3s\.sh.*v4\.1\.0/);
  assert.match(get('#k3s-command').textContent, /K3S_DATA_DIR=\/data\/edited/);
  assert.doesNotMatch(get('#k3s-command').textContent, /K3S_TOKEN=[a-f0-9]{64}/);
  assert.ok(!get('[type=submit]').disabled);
  const packageTree = () => get('[aria-labelledby=k3s-package]').textContent;
  assert.match(packageTree(), /^k3s-offline\/\n/);
  assert.match(packageTree(), /^├── scripts\/$/m);
  assert.match(packageTree(), /^│   [├└]── common\.sh$/m);
  assert.match(packageTree(), /^├── templates\/$/m);
  assert.match(packageTree(), /^│   [├└]── cluster\.conf\.example$/m);
  assert.match(packageTree(), /^├── release\/$/m);
  assert.match(packageTree(), /^│   [├└]── HELM_VERSION$/m);
  assert.match(packageTree(), /^│   [├└]── helm-v4\.1\.0-linux-(arm64|amd64)\.tar\.gz$/m);
  assert.match(packageTree(), /└── SHA256SUMS$/);
  fields.helm.value = 'none';
  get('form').listeners.change();
  assert.doesNotMatch(packageTree(), /HELM_VERSION|helm-v4\.1\.0-linux/);
  fields.helm.value = 'v4.1.0';
  get('form').listeners.change();
  if (!restore) {
    fields.nodes.value = '# custom note\n' + defaults.nodes + '\n\n # extra note\nk3s-agent-002|192.168.10.15|agent';
    get('form').listeners.input();
    const command = get('#k3s-command').textContent;
    const payload = JSON.parse(command.split('\n')[1]);
    assert.equal(payload['nodes.conf'], defaults.nodes + '\nk3s-agent-002|192.168.10.15|agent\n');
    assert.doesNotMatch(payload['cluster.conf'], /^\s*#/m);
    assert.doesNotMatch(command, /custom note|extra note|--config-gzip|--config-file/);
    fields.nodes.value = defaults.nodes;
    get('form').listeners.input();
  }
  const calls = requests.mock.callCount();
  await get('[data-label=share]').listeners.click();
  assert.equal(requests.mock.callCount(), calls);
  const restored = restoreInstallShare(new URL(copied[0]).hash);
  assert.equal(restored.mode, 'k3s');
  assert.equal(restored.options.dir, '/data/edited');
  assert.equal(restored.options.release, versions[1]);
  assert.equal(restored.options.helm, 'v4.1.0');
  assert.equal(restored.options.endpoint, shared?.endpoint || '');
});
