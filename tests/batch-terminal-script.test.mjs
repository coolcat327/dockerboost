import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { batchCommands } from '../src/client/features/download/terminal-commands.js';
import { archiveFilename } from '../src/common/archive-filename.js';

const ABC_DIGEST = `sha256:${createHash('sha256').update('abc').digest('hex')}`;

test('terminal archives use a valid tag for tagged digest references', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dockerboost-digest-tag-'));
  try {
    await mkdir(join(dir, 'bin'));
    const digest = `sha256:${'b'.repeat(64)}`;
    const helper = join(dir, 'download.sh');
    await writeFile(join(dir, 'bin/curl'), `#!${process.execPath}
const fs = require('node:fs');
const a = process.argv.slice(2), out = a[a.indexOf('-o') + 1], url = a.at(-1);
if (url.endsWith('/api/download-plan')) fs.writeFileSync(out, JSON.stringify({image:process.env.IMAGE,repository:'library/nginx',source:'auto',platform:'linux/amd64',filename:'nginx_latest_linux_amd64.tar',config:{digest:'${ABC_DIGEST}',size:3},layers:[]}));
else fs.writeFileSync(out, 'abc');
`, { mode: 0o755 });
    for (const [image, expected] of [[`nginx:stable@${digest}`, ['nginx:stable']], [`nginx@${digest}`, []]]) {
      await writeFile(helper, await readFile(resolve('public/download-images.sh')));
      const result = spawnSync('sh', [helper, 'https://example.com', image, 'linux/amd64', 'auto'], { cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: `${join(dir, 'bin')}:${process.env.PATH}`, IMAGE: image } });
      assert.equal(result.status, 0, result.stderr);
      const archive = (await readdir(dir)).find(name => name.endsWith('.tar'));
      const metadata = spawnSync('tar', ['-xOf', join(dir, archive), 'manifest.json'], { encoding: 'utf8' });
      assert.deepEqual(JSON.parse(metadata.stdout)[0].RepoTags, expected);
      await rm(join(dir, archive));
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('a download plan with conflicting blob sizes fails before downloading blobs', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dockerboost-invalid-plan-'));
  try {
    await mkdir(join(dir, 'bin'));
    const helper = join(dir, 'download.sh');
    await writeFile(helper, await readFile(resolve('public/download-images.sh')));
    await writeFile(join(dir, 'bin/curl'), `#!${process.execPath}
const fs = require('node:fs');
const a = process.argv.slice(2), out = a[a.indexOf('-o') + 1], url = a.at(-1);
if (!url.endsWith('/api/download-plan')) { fs.writeFileSync(process.env.BLOB_REQUEST, 'unexpected'); process.exit(1); }
const blob = {digest:'sha256:'+'a'.repeat(64),size:3};
fs.writeFileSync(out, JSON.stringify({image:'nginx:latest',repository:'library/nginx',source:'auto',platform:'linux/amd64',filename:'nginx_latest_linux_amd64.tar',config:blob,layers:[{...blob,size:4}]}));
`, { mode: 0o755 });
    const blobRequest = join(dir, 'blob-request');
    const result = spawnSync('sh', [helper, 'https://example.com', 'nginx:latest', 'linux/amd64', 'auto'], { cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: `${join(dir, 'bin')}:${process.env.PATH}`, BLOB_REQUEST: blobRequest } });
    assert.equal(result.status, 1);
    assert.match(result.stdout, /Invalid image metadata/);
    await assert.rejects(readFile(blobRequest), { code: 'ENOENT' });
    assert.ok(!(await readdir(dir)).some(name => name.endsWith('.tar')));
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('long image names use the plan filename and unsafe or missing filenames are rejected', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dockerboost-long-name-'));
  try {
    await mkdir(join(dir, 'bin'));
    const image = `${'a'.repeat(200)}/${'b'.repeat(40)}:${'t'.repeat(40)}`;
    const filename = archiveFilename(image, 'linux/amd64');
    await writeFile(join(dir, 'bin/curl'), `#!${process.execPath}
const fs = require('node:fs');
const a = process.argv.slice(2), out = a[a.indexOf('-o') + 1], url = a.at(-1);
if (url.endsWith('/api/download-plan')) fs.writeFileSync(out, JSON.stringify({image:process.env.IMAGE,repository:'library/nginx',source:'auto',platform:'linux/amd64',...(process.env.FILENAME ? {filename:process.env.FILENAME} : {}),config:{digest:'${ABC_DIGEST}',size:3},layers:[]}));
else fs.writeFileSync(out, 'abc');
`, { mode: 0o755 });
    for (const name of [filename, '', '../outside.tar', 'bad\n.tar']) {
      const helper = join(dir, 'download.sh');
      await writeFile(helper, await readFile(resolve('public/download-images.sh')));
      const result = spawnSync('sh', [helper, 'https://example.com', image, 'linux/amd64', 'auto'], { cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: `${join(dir, 'bin')}:${process.env.PATH}`, IMAGE: image, FILENAME: name } });
      if (name !== filename) {
        assert.notEqual(result.status, 0);
        assert.match(result.stdout + result.stderr, /Invalid image metadata/);
        continue;
      }
      assert.equal(result.status, 0, result.stderr);
      const archives = (await readdir(dir)).filter(file => file.endsWith('.tar'));
      assert.equal(archives.length, 1);
      assert.ok(Buffer.byteLength(archives[0]) <= 240);
      assert.equal(archives[0], filename);
      assert.equal(spawnSync('tar', ['-tf', join(dir, archives[0])]).status, 0);
      await rm(join(dir, archives[0]));
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('static image helper downloads plans and blobs without requesting dynamic scripts', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dockerboost-batch-'));
  try {
    await mkdir(join(dir, 'bin'));
    await writeFile(join(dir, 'bin/curl'), `#!${process.execPath}
const fs = require('node:fs');
const a = process.argv.slice(2), out = a[a.indexOf('-o') + 1], url = a.at(-1);
fs.appendFileSync(process.env.LOG, JSON.stringify(a) + '\\n');
if (url.endsWith('/download-images.sh')) fs.copyFileSync(process.env.HELPER, out);
else if (url.endsWith('/api/download-plan')) fs.writeFileSync(out, JSON.stringify({image:'nginx:latest',repository:'library/nginx',source:'auto',platform:'linux/arm64/v8',filename:'nginx_latest_linux_arm64_v8.tar',config:{digest:'${ABC_DIGEST}',size:3},layers:[]}));
else fs.writeFileSync(out, 'abc');
`, { mode: 0o755 });
    const result = spawnSync('sh', ['-c', batchCommands([{ image: 'nginx:latest', platform: 'linux/arm64', source: 'auto' }], 'https://example.com')], { cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: `${join(dir, 'bin')}:${process.env.PATH}`, LOG: join(dir, 'log'), HELPER: resolve('public/download-images.sh') } });
    assert.equal(result.status, 0, result.stderr);
    const requests = (await readFile(join(dir, 'log'), 'utf8')).trim().split('\n').map(JSON.parse);
    assert.ok(requests.some(args => args.at(-1).endsWith('/api/download-plan')));
    assert.ok(requests.every(args => !args.at(-1).endsWith('/api/download-script')));
    assert.ok((await readdir(dir)).includes('nginx_latest_linux_arm64_v8.tar'));
    assert.match(result.stdout, /linux\/arm64\/v8/);
    assert.ok(!(await readdir(dir)).includes('.download-images.sh'));
    assert.equal(spawnSync('tar', ['-tf', join(dir, 'nginx_latest_linux_arm64_v8.tar')]).status, 0);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

for (const fail of [false, true]) {
  test(`image blobs run at most three at once and ${fail ? 'stop after failure' : 'complete'} `, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dockerboost-concurrency-'));
    try {
      await mkdir(join(dir, 'bin'));
      await writeFile(join(dir, 'bin/sleep'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      const helper = join(dir, 'download.sh');
      await writeFile(helper, await readFile(resolve('public/download-images.sh')));
      await writeFile(join(dir, 'bin/curl'), `#!${process.execPath}
const fs = require('node:fs');
const crypto = require('node:crypto');
const a = process.argv.slice(2), out = a[a.indexOf('-o') + 1], url = a.at(-1);
const items = Array.from({length: 12}, (_, i) => { const data = 'blob-' + String(i).padStart(2, '0'); return { digest: 'sha256:' + crypto.createHash('sha256').update(data).digest('hex'), size: data.length, data }; }).sort((x, y) => x.digest.localeCompare(y.digest));
if (url.endsWith('/api/download-plan')) {
  fs.writeFileSync(out, JSON.stringify({image:'nginx:latest',repository:'library/nginx',source:'auto',platform:'linux/amd64',filename:'nginx_latest_linux_amd64.tar',config:{digest:items[0].digest,size:items[0].size},layers:items.slice(1).map(({digest,size})=>({digest,size}))}));
} else {
  fs.appendFileSync(process.env.LOG, 'start ' + Date.now() + '\\n');
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
  fs.appendFileSync(process.env.LOG, 'end ' + Date.now() + '\\n');
  if (process.env.FAIL && url.endsWith(items[0].digest)) process.exit(22);
  const found = items.find(item => url.endsWith(item.digest));
  fs.writeFileSync(out, found.data);
}
`, { mode: 0o755 });
      const result = spawnSync('sh', [helper, 'https://example.com', 'nginx:latest', 'linux/amd64', 'auto'], {
        cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: `${join(dir, 'bin')}:${process.env.PATH}`, LOG: join(dir, 'log'), FAIL: fail ? '1' : '' },
      });
      assert.equal(result.status, fail ? 1 : 0, result.stderr);
      const events = (await readFile(join(dir, 'log'), 'utf8')).trim().split('\n').map(line => line.split(' ')).sort((a, b) => Number(a[1]) - Number(b[1]) || (a[0] === 'end' ? -1 : 1));
      let active = 0, peak = 0, starts = 0;
      for (const [event] of events) { active += event === 'start' ? 1 : -1; if (event === 'start') starts++; peak = Math.max(peak, active); }
      assert.ok(peak > 1 && peak <= 3, `peak concurrency: ${peak}`);
      assert.equal(starts, fail ? 8 : 12);
      const files = await readdir(dir);
      assert.equal(files.includes('nginx_latest_linux_amd64.tar'), !fail);
      assert.ok(!files.some(name => name.startsWith('.dockerboost-download.')));
      assert.ok(!files.includes('download.sh'));
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
}

for (const fail of [false, true]) {
test(`four image workers limit blobs and continue independent images (${fail ? 'failure' : 'success'})`, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dockerboost-image-workers-'));
  try {
    await mkdir(join(dir, 'bin'));
    await writeFile(join(dir, 'bin/sleep'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const helper = join(dir, 'download.sh');
    await writeFile(helper, await readFile(resolve('public/download-images.sh')));
    await writeFile(join(dir, 'bin/curl'), `#!${process.execPath}
const fs = require('node:fs');
const crypto = require('node:crypto');
const a = process.argv.slice(2), out = a[a.indexOf('-o') + 1], url = a.at(-1);
const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const items = Array.from({length: 5}, (_, i) => { const data = 'w-' + i; return { digest: 'sha256:' + crypto.createHash('sha256').update(data).digest('hex'), size: data.length, data }; });
if (url.endsWith('/api/download-plan')) {
  const image = a.find(x => x.startsWith('image=')).slice(6);
  fs.appendFileSync(process.env.LOG, 'plan ' + image + ' ' + Date.now() + '\\n');
  fs.writeFileSync(out, JSON.stringify({image,repository:image.split(':')[0],source:'auto',platform:'linux/amd64',filename:image.replace(':','_')+'_linux_amd64.tar',config:{digest:items[0].digest,size:items[0].size},layers:items.slice(1).map(({digest,size})=>({digest,size}))}));
} else {
  const image = url.match(/v2\\/([^/]+)\\/blobs/)[1];
  fs.appendFileSync(process.env.LOG, 'start ' + image + ' ' + Date.now() + '\\n');
  sleep(350);
  fs.appendFileSync(process.env.LOG, 'end ' + image + ' ' + Date.now() + '\\n');
  if (process.env.FAIL && image === 'image0' && url.endsWith(items[0].digest)) process.exit(22);
  const found = items.find(item => url.endsWith(item.digest));
  fs.writeFileSync(out, found.data);
}
`, { mode: 0o755 });
    const args = ['https://example.com'];
    for (let i = 0; i < 7; i++) args.push(`image${i}:latest`, 'linux/amd64', 'auto');
    const result = spawnSync('sh', [helper, ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: `${join(dir, 'bin')}:${process.env.PATH}`, LOG: join(dir, 'log'), FAIL: fail ? '1' : '' } });
    assert.equal(result.status, fail ? 1 : 0, result.stderr);
    const events = (await readFile(join(dir, 'log'), 'utf8')).trim().split('\n').map(line => { const [event, image, time] = line.split(' '); return {event, image: image.split(':')[0], time: Number(time)}; }).sort((a,b) => a.time - b.time || (a.event === 'end' ? -1 : 1));
    const active = new Map(), peakImages = new Set();
    let maxImages = 0, maxBlobs = 0;
    for (const {event, image} of events) {
      if (event === 'plan') continue;
      active.set(image, (active.get(image) || 0) + (event === 'start' ? 1 : -1));
      if (!active.get(image)) active.delete(image);
      maxImages = Math.max(maxImages, active.size);
      maxBlobs = Math.max(maxBlobs, ...active.values(), 0);
      if (event === 'start') peakImages.add(image);
    }
    assert.ok(maxImages > 1 && maxImages <= 4, `concurrent images: ${maxImages}`);
    assert.ok(maxBlobs > 1 && maxBlobs <= 3, `concurrent blobs per image: ${maxBlobs}`);
    assert.equal(peakImages.size, 7);
    assert.match(result.stdout, new RegExp(`Succeeded \\(${fail ? 6 : 7}\\)  Failed \\(${fail ? 1 : 0}\\)  Size [\\d.]+ M  Time (?:<1s|\\d+s)  Speed (?:-|[\\d.]+ M/s)\\n`));
    assert.match(result.stdout, /\| Size\s+\| Time\s+\| Speed\s+\|/);
    assert.match(result.stdout, /\| image1:latest\s+\| success\s+\| linux\/amd64\s+\|\s+[\d.]+ M\s+\|\s+(?:<1s|\d+s)\s+\|\s+(?:-|[\d.]+ M\/s)\s+\|/);
    if (fail) {
      assert.match(result.stdout, /\| image0:latest\s+\| failed\s+\| linux\/amd64\s+\|\s+[\d.]+ M\s+\|/);
      assert.match(result.stdout, /Unable to download or verify image blobs after retries/);
      assert.match(result.stdout, new RegExp(`sha256:${createHash('sha256').update('w-0').digest('hex')}`));
    }
    for (let i = 0; i < 7; i++) assert.equal((await readdir(dir)).includes(`image${i}_latest_linux_amd64.tar`), !(fail && i === 0));
  } finally { await rm(dir, { recursive: true, force: true }); }
});
}

for (const exhausted of [false, true]) {
  test(`each blob retries errors and incomplete downloads with exponential backoff (${exhausted ? 'exhausted' : 'recovered'})`, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dockerboost-retry-'));
    try {
      await mkdir(join(dir, 'bin'));
      const helper = join(dir, 'download.sh');
      await writeFile(helper, await readFile(resolve('public/download-images.sh')));
      await writeFile(join(dir, 'bin/sleep'), '#!/bin/sh\nprintf "%s\\n" "$1" >> "$DELAYS"\n', { mode: 0o755 });
      await writeFile(join(dir, 'bin/curl'), `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2), out = args[args.indexOf('-o') + 1], url = args.at(-1);
if (url.endsWith('/api/download-plan')) {
  fs.writeFileSync(out, JSON.stringify({image:'nginx:latest',repository:'library/nginx',source:'auto',platform:'linux/amd64',filename:'nginx_latest_linux_amd64.tar',config:{digest:'${ABC_DIGEST}',size:3},layers:[]}));
} else {
  if (args.includes('--retry')) process.exit(90);
  const count = fs.existsSync(process.env.COUNTER) ? Number(fs.readFileSync(process.env.COUNTER)) + 1 : 1;
  fs.writeFileSync(process.env.COUNTER, String(count));
  if (count === 1 || process.env.EXHAUSTED) process.exit(22);
  if (args.includes('-C')) fs.appendFileSync(out, count < 6 ? '' : 'c');
  else fs.writeFileSync(out, count < 6 ? 'ab' : 'abc');
}
`, { mode: 0o755 });
      const result = spawnSync('sh', [helper, 'https://example.com', 'nginx:latest', 'linux/amd64', 'auto'], { cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: `${join(dir, 'bin')}:${process.env.PATH}`, COUNTER: join(dir, 'counter'), DELAYS: join(dir, 'delays'), EXHAUSTED: exhausted ? '1' : '' } });
      assert.equal(result.status, exhausted ? 1 : 0, result.stderr);
      assert.equal(await readFile(join(dir, 'counter'), 'utf8'), '6');
      assert.equal(await readFile(join(dir, 'delays'), 'utf8'), '1\n2\n4\n8\n8\n');
      const files = await readdir(dir);
      assert.equal(files.includes('nginx_latest_linux_amd64.tar'), !exhausted);
      assert.ok(!files.some(name => name.startsWith('.dockerboost-download.')));
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
}

for (const mode of ['metadata', 'exists']) {
  test(`summary explains ${mode === 'metadata' ? 'metadata errors' : 'existing archives'}`, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dockerboost-summary-'));
    const image = mode === 'metadata' ? 'example/very-long-image-name-that-exceeds-the-summary-column:latest' : 'nginx:latest';
    try {
      await mkdir(join(dir, 'bin'));
      const helper = join(dir, 'download.sh');
      await writeFile(helper, await readFile(resolve('public/download-images.sh')));
      if (mode === 'exists') await writeFile(join(dir, 'nginx_latest_linux_amd64.tar'), 'original');
      await writeFile(join(dir, 'bin/curl'), `#!${process.execPath}
const fs = require('node:fs'); const a = process.argv.slice(2), out = a[a.indexOf('-o') + 1];
if (process.env.MODE === 'metadata') { process.stderr.write('HTTP 404\\n'); process.exit(22); }
fs.writeFileSync(out, JSON.stringify({image:'nginx:latest',repository:'library/nginx',source:'auto',platform:'linux/amd64',filename:'nginx_latest_linux_amd64.tar',config:{digest:'sha256:'+'a'.repeat(64),size:3},layers:[]}));
`, {mode:0o755});
      const result = spawnSync('sh', [helper, 'https://example.com', image, 'linux/amd64', 'auto'], {cwd:dir, encoding:'utf8', env:{...process.env, PATH:`${join(dir,'bin')}:${process.env.PATH}`, MODE:mode}});
      assert.equal(result.status, 1);
      const table = result.stdout.split('\n').filter(line => /^[+|]/.test(line));
      assert.equal(new Set(table.map(line => line.length)).size, 1, 'summary borders and rows align');
      const columns = table.find(line => line.startsWith('| Image')).split('|').slice(1, -1).map(column => column.length - 2);
      assert.deepEqual(columns, [Math.min(image.length, 40), 7, 11, 10, 6, 9]);
      if (mode === 'metadata') {
        assert.ok(table.some(line => line.includes(`${image.slice(0, 37)}...`)));
        assert.ok(!table.some(line => line.includes(image)));
        assert.ok(result.stdout.includes(`\n${image}:\n`), 'failure details preserve the full image reference');
      }
      assert.match(result.stdout, /Succeeded \(0\)  Failed \(1\)  Size -  Time -  Speed -\n/);
      assert.match(result.stdout, mode === 'metadata' ? /Could not retrieve image metadata[\s\S]*HTTP 404/ : /Output already exists:/);
      if (mode === 'exists') assert.equal(await readFile(join(dir,'nginx_latest_linux_amd64.tar'),'utf8'), 'original');
    } finally { await rm(dir,{recursive:true,force:true}); }
  });
}

test('concurrent requests resolving to one platform never overwrite the archive', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dockerboost-platform-collision-'));
  try {
    await mkdir(join(dir, 'bin'));
    const helper = join(dir, 'download.sh');
    await writeFile(helper, await readFile(resolve('public/download-images.sh')));
    await writeFile(join(dir, 'bin/curl'), `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2), out = args[args.indexOf('-o') + 1], url = args.at(-1);
if (url.endsWith('/api/download-plan')) fs.writeFileSync(out, JSON.stringify({image:'nginx:latest',repository:'library/nginx',source:'auto',platform:'linux/arm64/v8',filename:'nginx_latest_linux_arm64_v8.tar',config:{digest:'${ABC_DIGEST}',size:3},layers:[]}));
else { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300); fs.writeFileSync(out, 'abc'); }
`, { mode: 0o755 });
    const result = spawnSync('sh', [helper, 'https://example.com', 'nginx:latest', 'linux/arm64', 'auto', 'nginx:latest', 'linux/arm64/v8', 'auto'], {
      cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: `${join(dir, 'bin')}:${process.env.PATH}` }
    });
    assert.equal(result.status, 1, result.stderr);
    const archives = (await readdir(dir)).filter(name => name.endsWith('.tar'));
    assert.deepEqual(archives, ['nginx_latest_linux_arm64_v8.tar']);
    assert.equal(spawnSync('tar', ['-tf', join(dir, archives[0])]).status, 0);
    assert.match(result.stdout, /Succeeded \(1\)  Failed \(1\)/);
    assert.match(result.stdout, /Output already exists:/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('download-images.sh resumes truncated blobs with curl -C -, falls back on exit 33, verifies SHA-256, and falls back to auto source', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dockerboost-resume-sh-'));
  try {
    await mkdir(join(dir, 'bin'));
    await writeFile(join(dir, 'bin/sleep'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const fullPayload = '0123456789abcdefghij';
    const fullDigest = `sha256:${createHash('sha256').update(fullPayload).digest('hex')}`;

    // 1. Mid-stream cut -> resume with -C - -> SHA-256 passes
    const helper1 = join(dir, 'download1.sh');
    await writeFile(helper1, await readFile(resolve('public/download-images.sh')));
    await writeFile(join(dir, 'bin/curl'), `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2), out = args[args.indexOf('-o') + 1], url = args.at(-1);
if (url.endsWith('/api/download-plan')) {
  fs.writeFileSync(out, JSON.stringify({image:'app:resume',repository:'library/app',source:'mirror.gcr.io',platform:'linux/amd64',filename:'app_resume_linux_amd64.tar',config:{digest:'${fullDigest}',size:${fullPayload.length}},layers:[]}));
  process.exit(0);
}
fs.appendFileSync(process.env.LOG, JSON.stringify({ resume: args.includes('-C'), source: args.find(x => x.startsWith('source=')) }) + '\\n');
const count = fs.existsSync(process.env.COUNTER) ? Number(fs.readFileSync(process.env.COUNTER)) + 1 : 1;
fs.writeFileSync(process.env.COUNTER, String(count));
if (count === 1) {
  fs.writeFileSync(out, '${fullPayload.slice(0, 7)}');
  process.exit(18); // CURLE_PARTIAL_FILE
}
if (!args.includes('-C')) process.exit(99);
fs.appendFileSync(out, '${fullPayload.slice(7)}');
`, { mode: 0o755 });
    const res1 = spawnSync('sh', [helper1, 'https://example.com', 'app:resume', 'linux/amd64', 'mirror.gcr.io'], {
      cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: `${join(dir, 'bin')}:${process.env.PATH}`, COUNTER: join(dir, 'c1'), LOG: join(dir, 'l1') }
    });
    assert.equal(res1.status, 0, res1.stderr);
    const log1 = (await readFile(join(dir, 'l1'), 'utf8')).trim().split('\n').map(JSON.parse);
    assert.deepEqual(log1.map(x => x.resume), [false, true]);
    const extracted1 = spawnSync('tar', ['-xOf', join(dir, 'app_resume_linux_amd64.tar'), `blobs/sha256/${fullDigest.slice(7)}`], { encoding: 'utf8' });
    assert.equal(extracted1.stdout, fullPayload);

    // 2. Exit 33 (server does not support Range) disables -C - and recovers cleanly, and after 2 failures fixed source falls back to auto
    const helper2 = join(dir, 'download2.sh');
    await writeFile(helper2, await readFile(resolve('public/download-images.sh')));
    await writeFile(join(dir, 'bin/curl'), `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2), out = args[args.indexOf('-o') + 1], url = args.at(-1);
if (url.endsWith('/api/download-plan')) {
  fs.writeFileSync(out, JSON.stringify({image:'app:fallback',repository:'library/app',source:'registry.example:5443',platform:'linux/amd64',filename:'app_fallback_linux_amd64.tar',config:{digest:'${fullDigest}',size:${fullPayload.length}},layers:[]}));
  process.exit(0);
}
fs.appendFileSync(process.env.LOG, JSON.stringify({ resume: args.includes('-C'), source: args.find(x => x.startsWith('source=')) }) + '\\n');
const count = fs.existsSync(process.env.COUNTER) ? Number(fs.readFileSync(process.env.COUNTER)) + 1 : 1;
fs.writeFileSync(process.env.COUNTER, String(count));
if (count === 1) { fs.writeFileSync(out, '${fullPayload.slice(0, 5)}'); process.exit(18); }
if (count === 2) { process.exit(33); } // Range not supported
if (count === 3) { fs.writeFileSync(out, '${'X'.repeat(fullPayload.length)}'); process.exit(0); } // SHA-256 mismatch
fs.writeFileSync(out, '${fullPayload}');
`, { mode: 0o755 });
    const res2 = spawnSync('sh', [helper2, 'https://example.com', 'app:fallback', 'linux/amd64', 'registry.example:5443'], {
      cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: `${join(dir, 'bin')}:${process.env.PATH}`, COUNTER: join(dir, 'c2'), LOG: join(dir, 'l2') }
    });
    assert.equal(res2.status, 0, res2.stderr);
    const log2 = (await readFile(join(dir, 'l2'), 'utf8')).trim().split('\n').map(JSON.parse);
    assert.deepEqual(log2.map(x => x.resume), [false, true, false, false]);
    assert.deepEqual(log2.map(x => x.source), ['source=registry.example:5443', 'source=registry.example:5443', 'source=auto', 'source=auto']);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('download-images.sh completes large blobs across more than 5 forward-progress resume segments', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dockerboost-multi-segment-'));
  try {
    await mkdir(join(dir, 'bin'));
    await writeFile(join(dir, 'bin/sleep'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const chunks = Array.from({ length: 8 }, (_, index) => String(index).repeat(16));
    const fullPayload = chunks.join('');
    const fullDigest = `sha256:${createHash('sha256').update(fullPayload).digest('hex')}`;
    const helper = join(dir, 'download.sh');
    await writeFile(helper, await readFile(resolve('public/download-images.sh')));
    await writeFile(join(dir, 'bin/curl'), `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2), out = args[args.indexOf('-o') + 1], url = args.at(-1);
if (url.endsWith('/api/download-plan')) {
  fs.writeFileSync(out, JSON.stringify({image:'vllm:large',repository:'vllm/vllm-openai',source:'mirror.gcr.io',platform:'linux/amd64',filename:'vllm_large_linux_amd64.tar',config:{digest:'${fullDigest}',size:${fullPayload.length}},layers:[]}));
  process.exit(0);
}
const chunks = ${JSON.stringify(chunks)};
const count = fs.existsSync(process.env.COUNTER) ? Number(fs.readFileSync(process.env.COUNTER)) : 0;
fs.writeFileSync(process.env.COUNTER, String(count + 1));
if (count > 0 && !args.includes('-C')) process.exit(99);
fs.appendFileSync(out, chunks[count]);
if (count + 1 < chunks.length) process.exit(18);
`, { mode: 0o755 });
    const result = spawnSync('sh', [helper, 'https://example.com', 'vllm:large', 'linux/amd64', 'mirror.gcr.io'], {
      cwd: dir, encoding: 'utf8',
      env: { ...process.env, PATH: `${join(dir, 'bin')}:${process.env.PATH}`, COUNTER: join(dir, 'counter'), DOCKERBOOST_PROGRESS_RESET_BYTES: '16' }
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(await readFile(join(dir, 'counter'), 'utf8'), '8');
    const extracted = spawnSync('tar', ['-xOf', join(dir, 'vllm_large_linux_amd64.tar'), `blobs/sha256/${fullDigest.slice(7)}`], { encoding: 'utf8' });
    assert.equal(extracted.stdout, fullPayload);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
