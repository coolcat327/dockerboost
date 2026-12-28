import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, symlinkSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createSetupCommand, createRestoreCommand } from '../src/client/features/setup/setup-command.js';

test('pasting setup command without jq leaves the current shell open', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dockerboost-setup-'));
  try {
    const config = join(dir, 'daemon.json');
    const script = join(dir, 'setup.sh');
    writeFileSync(config, '{}\n');
    writeFileSync(script, createSetupCommand('https://mirror.example', config));
    const result = spawnSync('/bin/sh', ['-c', '. "$1"; printf "shell-alive\n"', 'sh', script], {
      encoding: 'utf8',
      env: { PATH: dir },
    });
    assert.match(result.stderr, /jq is required/);
    assert.match(result.stdout, /shell-alive/);
    assert.equal(readFileSync(config, 'utf8'), '{}\n');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('setup command backs up the original config before replacing it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dockerboost-setup-'));
  try {
    const config = join(dir, 'daemon.json');
    const script = join(dir, 'setup.sh');
    const original = '{"debug":true}\n';
    const updated = '{"debug":true,"registry-mirrors":["https://mirror.example"]}\n';
    writeFileSync(config, original);
    writeFileSync(script, createSetupCommand('https://mirror.example', config));
    writeFileSync(join(dir, 'jq'), `#!/bin/sh\nprintf '%s\\n' '${updated.trim()}'\n`);
    writeFileSync(join(dir, 'systemctl'), '#!/bin/sh\n[ "$1 $2" = "restart docker" ]\n');
    chmodSync(join(dir, 'jq'), 0o755);
    chmodSync(join(dir, 'systemctl'), 0o755);
    const result = spawnSync('/bin/sh', [script], {
      encoding: 'utf8',
      env: { PATH: `${dir}:/usr/bin:/bin` },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(config, 'utf8'), updated);
    assert.equal(readFileSync(`${config}.bak`, 'utf8'), original);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('jq failure leaves the config and backup untouched', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dockerboost-setup-'));
  try {
    const config = join(dir, 'daemon.json');
    const script = join(dir, 'setup.sh');
    writeFileSync(config, '{"debug":true}\n');
    writeFileSync(script, createSetupCommand('https://mirror.example', config));
    writeFileSync(join(dir, 'jq'), '#!/bin/sh\nexit 1\n');
    chmodSync(join(dir, 'jq'), 0o755);
    const result = spawnSync('/bin/sh', [script], {
      encoding: 'utf8',
      env: { PATH: `${dir}:/usr/bin:/bin` },
    });
    assert.equal(result.status, 1);
    assert.equal(readFileSync(config, 'utf8'), '{"debug":true}\n');
    assert.equal(existsSync(`${config}.bak`), false);
    assert.deepEqual(readdirSync(dir).sort(), ['daemon.json', 'jq', 'setup.sh']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('existing daemon.json.tmp is never overwritten', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dockerboost-setup-'));
  try {
    const config = join(dir, 'daemon.json');
    const script = join(dir, 'setup.sh');
    const temp = join(dir, 'daemon.json.tmp');
    writeFileSync(config, '{}\n');
    writeFileSync(temp, 'keep me\n');
    writeFileSync(script, createSetupCommand('https://mirror.example', config));
    writeFileSync(join(dir, 'jq'), '#!/bin/sh\nexit 0\n');
    chmodSync(join(dir, 'jq'), 0o755);
    const result = spawnSync('/bin/sh', [script], {
      encoding: 'utf8',
      env: { PATH: `${dir}:/usr/bin:/bin` },
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /daemon\.json\.tmp already exists/);
    assert.equal(readFileSync(temp, 'utf8'), 'keep me\n');
    assert.equal(readFileSync(config, 'utf8'), '{}\n');
    assert.equal(existsSync(`${config}.bak`), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});


test('setup command only adds the current site and preserves existing mirrors in order', (t) => {
  const jq = spawnSync('jq', ['--version']);
  if (jq.status !== 0) { t.skip('jq is not installed'); return; }
  const dir = mkdtempSync(join(tmpdir(), 'dockerboost-setup-'));
  try {
    const config = join(dir, 'daemon.json');
    const origin = 'https://mirror.example';
    const existing = ['https://existing.example', 'https://docker.1ms.run'];
    writeFileSync(config, JSON.stringify({ debug: true, 'registry-mirrors': existing }));
    writeFileSync(join(dir, 'systemctl'), '#!/bin/sh\nexit 0\n');
    chmodSync(join(dir, 'systemctl'), 0o755);
    const result = spawnSync('/bin/sh', ['-c', createSetupCommand(origin, config)], {
      encoding: 'utf8', env: { ...process.env, PATH: `${dir}:${process.env.PATH}` },
    });
    assert.equal(result.status, 0, result.stderr);
    const updated = JSON.parse(readFileSync(config, 'utf8'));
    assert.deepEqual(updated['registry-mirrors'], [...existing, origin]);
    assert.equal(updated.debug, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('setup command treats quotes and shell syntax in values as literal data', t => {
  if (spawnSync('jq', ['--version']).status !== 0) { t.skip('jq is not installed'); return; }
  const dir = mkdtempSync(join(tmpdir(), 'dockerboost-setup-quote-'));
  try {
    const config = join(dir, "daemon '$(touch PWNED).json");
    const origin = "https://a'b.example/$(touch PWNED)";
    writeFileSync(config, '{}\n');
    writeFileSync(join(dir, 'systemctl'), '#!/bin/sh\nexit 0\n');
    chmodSync(join(dir, 'systemctl'), 0o755);
    const result = spawnSync('/bin/sh', ['-c', createSetupCommand(origin, config)], {
      cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: `${dir}:${process.env.PATH}` }
    });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(readFileSync(config, 'utf8'))['registry-mirrors'], [origin]);
    assert.equal(existsSync(join(dir, 'PWNED')), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('unchanged and malformed configurations preserve the backup and skip restart', t => {
  if (spawnSync('jq', ['--version']).status !== 0) return t.skip('jq is not installed');
  const dir = mkdtempSync(join(tmpdir(), 'dockerboost-setup-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const config = join(dir, 'daemon.json');
  const origin = 'https://mirror.example';
  writeFileSync(join(dir, 'systemctl'), '#!/bin/sh\ntouch restarted\n', { mode: 0o755 });
  writeFileSync(config + '.bak', 'previous');
  for (const [input, status] of [
    [JSON.stringify({ 'registry-mirrors': [origin] }), 0],
    [JSON.stringify({ 'registry-mirrors': [origin + '/', 'https://second.example'] }), 0],
    ['', 1], ['{}\n{}', 1], ['null', 1], ['[]', 1],
    ['{"registry-mirrors":{}}', 1], ['{"registry-mirrors":[false]}', 1]
  ]) {
    writeFileSync(config, input);
    const result = spawnSync('/bin/sh', ['-c', createSetupCommand(origin, config)], {
      cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: `${dir}:${process.env.PATH}` }
    });
    assert.equal(result.status, status, input + result.stderr);
    assert.equal(readFileSync(config, 'utf8'), input);
    assert.equal(readFileSync(config + '.bak', 'utf8'), 'previous');
    assert.equal(existsSync(config + '.tmp'), false);
    assert.equal(existsSync(join(dir, 'restarted')), false);
  }
});

test('apply and restore roll back failed restarts, preserve the backup and skip identical writes', t => {
  if (spawnSync('jq', ['--version']).status !== 0) return t.skip('jq is not installed');
  const dir = mkdtempSync(join(tmpdir(), 'dockerboost-rollback-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const config = join(dir, 'daemon.json'), backup = config + '.bak';
  const original = '{"debug": true}\n';
  writeFileSync(config, original);
  writeFileSync(join(dir, 'systemctl'), '#!/bin/sh\necho "$@" >> calls\n[ "$FAIL" != 1 ]\n', { mode: 0o755 });
  const apply = createSetupCommand('https://mirror.example', config), restore = createRestoreCommand(config);
  function run(script, fail = false) {
    const result = spawnSync('/bin/sh', ['-c', script], {
      cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: dir + ':' + process.env.PATH, FAIL: Number(fail) }
    });
    assert.equal(result.status, Number(fail), result.stderr);
    assert.equal(existsSync(config + '.tmp'), false);
    assert.equal(readFileSync(backup, 'utf8'), original);
  }
  run(apply, true);
  assert.equal(readFileSync(config, 'utf8'), original);
  run(apply);
  const updated = readFileSync(config, 'utf8');
  assert.notEqual(updated, original);
  run(restore, true);
  assert.equal(readFileSync(config, 'utf8'), updated);
  run(restore);
  assert.equal(readFileSync(config, 'utf8'), original);
  run(restore);
  assert.equal(readFileSync(join(dir, 'calls'), 'utf8'), 'restart docker\n'.repeat(6));
});

test('restore rejects malformed backups and neither command follows a backup symlink', t => {
  if (spawnSync('jq', ['--version']).status !== 0) return t.skip('jq is not installed');
  const dir = mkdtempSync(join(tmpdir(), 'dockerboost-invalid-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const config = join(dir, 'daemon.json'), backup = config + '.bak';
  writeFileSync(config, '{}');
  writeFileSync(join(dir, 'systemctl'), '#!/bin/sh\ntouch restarted\n', { mode: 0o755 });
  const reject = command => {
    const result = spawnSync('/bin/sh', ['-c', command], {
      cwd: dir, env: { ...process.env, PATH: dir + ':' + process.env.PATH }
    });
    assert.equal(result.status, 1);
    assert.equal(readFileSync(config, 'utf8'), '{}');
    assert.equal(existsSync(join(dir, 'restarted')), false);
  };
  const restore = createRestoreCommand(config);
  reject(restore);
  for (const malformed of ['garbage', '{} {}', '[]', '{"registry-mirrors":false}']) {
    writeFileSync(backup, malformed);
    reject(restore);
  }
  rmSync(backup);
  const target = join(dir, 'other');
  writeFileSync(target, '{"debug":true}');
  symlinkSync(target, backup);
  reject(restore);
  reject(createSetupCommand('https://mirror.example', config));
  assert.equal(readFileSync(target, 'utf8'), '{"debug":true}');
});

test('a failed backup copy cannot apply the candidate or restart Docker', t => {
  if (spawnSync('jq', ['--version']).status !== 0) return t.skip('jq is not installed');
  const dir = mkdtempSync(join(tmpdir(), 'dockerboost-copy-failure-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const config = join(dir, 'daemon.json');
  writeFileSync(config, '{}');
  writeFileSync(config + '.bak', 'preserve');
  writeFileSync(join(dir, 'cp'), '#!/bin/sh\ncase "$3" in */backup) exit 1;; esac\nexec /bin/cp "$@"\n', { mode: 0o755 });
  writeFileSync(join(dir, 'systemctl'), '#!/bin/sh\ntouch restarted\n', { mode: 0o755 });
  const result = spawnSync('/bin/sh', ['-c', createSetupCommand('https://mirror.example', config)], {
    cwd: dir, env: { ...process.env, PATH: dir + ':' + process.env.PATH }
  });
  assert.equal(result.status, 1);
  assert.equal(readFileSync(config, 'utf8'), '{}');
  assert.equal(readFileSync(config + '.bak', 'utf8'), 'preserve');
  assert.equal(existsSync(config + '.tmp'), false);
  assert.equal(existsSync(join(dir, 'restarted')), false);
});
