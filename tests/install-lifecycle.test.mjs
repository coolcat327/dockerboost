import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, mkdtemp, mkdir, writeFile, readFile, rm, access, realpath, symlink, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { installFiles } from './docker-kit.mjs';
async function fixture(t) {
  const sandbox = await realpath(await mkdtemp(join(tmpdir(), 'dockerboost-lifecycle-')));
  t.after(() => rm(sandbox, { recursive: true, force: true }));
  const temp = join(sandbox, 'kit');
  const root = join(sandbox, 'root');
  const bin = join(temp, 'tools');
  for (const dir of [bin, join(temp, 'docker'), ...['usr/bin', 'etc/systemd/system', 'var/lib', 'run'].map(p => join(root, p))]) await mkdir(dir, { recursive: true });
  const exe = (path, body) => writeFile(path, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  await exe(join(bin, 'id'), 'echo 0');
  await exe(join(bin, 'uname'), 'echo x86_64');
  await exe(join(bin, 'mountpoint'), 'exit 1');
  await exe(join(bin, 'pgrep'), '[ "${RESIDUAL_CONTAINER:-}" = yes ]');
  for (const name of ['iptables', 'ip6tables']) await exe(join(bin, name), 'exit 0');
  await exe(join(bin, 'systemctl'), `
echo "$*" >> "$TEST_ROOT/service-calls"
case "$1" in
  cat) [ "\${EXISTING_SERVICE:-}" = yes ]; exit $? ;;
  is-active) [ "$3" != containerd.service ] || exit 3; [ -f "$TEST_ROOT/service-active" ] || [ "\${SERVICE_ACTIVE:-}" = yes ]; exit $? ;;
  enable)
    mkdir -p "$TEST_ROOT/etc/systemd/system/multi-user.target.wants"
    ln -sf "$TEST_ROOT/etc/systemd/system/docker.service" "$TEST_ROOT/etc/systemd/system/multi-user.target.wants/docker.service"
    [ "\${FAIL_START:-}" != yes ] || exit 1
    touch "$TEST_ROOT/service-active" ;;
  start) touch "$TEST_ROOT/service-active" ;;
  stop) rm -f "$TEST_ROOT/service-active" ;;
  disable) rm -f "$TEST_ROOT/etc/systemd/system/multi-user.target.wants/docker.service" "$TEST_ROOT/service-active" ;;
  *) exit 0 ;;
esac`);
  for (const name of ['docker', 'dockerd', 'docker-proxy', 'containerd', 'runc']) await exe(join(temp, 'docker', name), name === 'docker' ? 'if [ "$1" = --host ]; then shift 2; fi; if [ "$1" = info ] && [ "$2" = --format ]; then echo "$TEST_ROOT/var/lib/docker"; exit 0; fi; if [ "$1" = ps ]; then [ "${DOCKER_PS_FAIL:-}" != yes ] || exit 1; [ "${RUNNING_CONTAINERS:-}" != yes ] || echo container-id; exit 0; fi; echo Docker-test' : name === 'dockerd' ? 'if [ "$1" = --validate ] && [ "${FAIL_VALIDATE:-}" = yes ]; then exit 1; fi; echo Docker-test' : 'echo Docker-test');
  await exe(join(temp, 'docker-compose'), 'echo Compose-test');
  assert.equal(spawnSync('tar', ['-czf', 'docker-29.9.0.tgz', 'docker'], { cwd: temp }).status, 0);
  const files = installFiles('x86_64', '29.9.0', '5.6.0');
  await mkdir(join(temp, 'scripts'));
  for (const [name, data] of Object.entries(files)) {
    // Exercise the packaged scripts and real filesystem operations in an isolated root.
    const script = data.replace(/\/(?:usr|etc|var|run)(?=[/\s"';]|$)/g, match => `${root}${match}`);
    await writeFile(join(temp, name), script);
  }
  const sums = spawnSync('sha256sum', [...Object.keys(files).filter(x => x !== 'daemon.json'), 'docker-compose', 'docker-29.9.0.tgz'], { cwd: temp });
  assert.equal(sums.status, 0);
  await writeFile(join(temp, 'SHA256SUMS'), sums.stdout);
  const run = (name, extra = {}, cwd = temp, args = []) => spawnSync('/bin/sh', [name, ...args], {
    cwd, input: extra.ANSWER ?? 'y\n', encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}:${root}/usr/bin:/usr/bin:/bin:/usr/sbin:/sbin`, TEST_ROOT: root, ...extra }
  });
  return { temp, root, run, install: extra => run('install_docker.sh', extra), uninstall: () => run('uninstall_docker.sh') };
}
const success = result => assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
const absent = path => assert.rejects(access(path), { code: 'ENOENT' });

test('uninstall without a record and repeated uninstall never touch an existing Docker', async t => {
  const f = await fixture(t);
  await writeFile(join(f.root, 'usr/bin/docker'), 'user Docker');
  await writeFile(join(f.root, 'etc/systemd/system/docker.service'), 'user service');
  success(f.uninstall()); success(f.uninstall());
  assert.equal(await readFile(join(f.root, 'usr/bin/docker'), 'utf8'), 'user Docker');
  await absent(join(f.root, 'service-calls'));
});

test('repeat install preserves edited configuration; uninstall backs it up and reinstall reuses it', async t => {
  const f = await fixture(t);
  success(f.install());
  const edited = '{"log-level":"debug","data-root":"/srv/custom-docker"}\n';
  await writeFile(join(f.root, 'etc/docker/daemon.json'), edited, { mode: 0o640 });
  const calls = await readFile(join(f.root, 'service-calls'), 'utf8');
  success(f.install());
  assert.equal(await readFile(join(f.root, 'service-calls'), 'utf8'), calls);
  success(f.uninstall()); success(f.uninstall());
  const backup = join(f.temp, 'daemon.json.bak');
  assert.equal(await readFile(backup, 'utf8'), edited);
  await absent(join(f.root, 'etc/docker/daemon.json'));
  for (const p of ['usr/bin/docker', 'usr/bin/docker-compose', 'usr/local/lib/docker', 'etc/systemd/system/docker.service']) await absent(join(f.root, p));
  await absent(join(f.temp, 'install-state'));
  const installed = f.install();
  success(installed);
  assert.match(installed.stdout, /直接使用备份配置/);
  assert.doesNotMatch(installed.stdout, /Docker 数据目录/);
  assert.equal(await readFile(join(f.root, 'etc/docker/daemon.json'), 'utf8'), edited);
  success(f.uninstall());
});

test('conflicting containerd, compose or vendor service prevents any managed writes', async t => {
  for (const path of ['usr/bin/containerd', 'usr/local/lib/docker/cli-plugins/docker-compose', 'usr/bin/docker-compose']) {
    const f = await fixture(t);
    await mkdir(join(f.root, path, '..'), { recursive: true });
    await writeFile(join(f.root, path), 'user program');
    assert.notEqual(f.install().status, 0);
    await absent(join(f.root, 'usr/bin/docker'));
    success(f.uninstall());
    assert.equal(await readFile(join(f.root, path), 'utf8'), 'user program');
  }
  const f = await fixture(t);
  assert.notEqual(f.install({ EXISTING_SERVICE: 'yes' }).status, 0);
  await absent(join(f.root, 'usr/bin/docker'));
});

test('modified config, config symlink and service overrides are backed up or removed without content checks', async t => {
  for (const useLink of [false, true]) {
    const f = await fixture(t);
    success(f.install());
    const config = join(f.root, 'etc/docker/daemon.json');
    const edited = '{"debug":true}';
    if (useLink) {
      await writeFile(join(f.root, 'external-config'), edited);
      await rm(config);
      await symlink(join(f.root, 'external-config'), config);
    } else await writeFile(config, edited);
    await writeFile(join(f.root, 'etc/systemd/system/docker.service'), 'custom service');
    await mkdir(join(f.root, 'etc/systemd/system/docker.service.d'));
    await writeFile(join(f.root, 'etc/systemd/system/docker.service.d/override.conf'), 'custom override');
    success(f.uninstall());
    assert.equal(await readFile(join(f.temp, 'daemon.json.bak'), 'utf8'), edited);
    await absent(join(f.root, 'etc/systemd/system/docker.service.d'));
    if (useLink) assert.equal(await readFile(join(f.root, 'external-config'), 'utf8'), edited);
  }
});

test('failed service startup retains a rollback record and uninstall recovers', async t => {
  const f = await fixture(t);
  assert.notEqual(f.install({ FAIL_START: 'yes' }).status, 0);
  assert.notEqual(f.install().status, 0);
  success(f.uninstall()); success(f.uninstall());
  await absent(join(f.root, 'usr/bin/docker'));
  success(f.install()); success(f.uninstall());
});

test('partial installation can roll back without touching files never installed', async t => {
  const f = await fixture(t);
  success(f.install());
  await writeFile(join(f.temp, 'install-state/status'), 'pending\n');
  await rm(join(f.root, 'usr/bin/runc'));
  success(f.uninstall());
  await absent(join(f.root, 'usr/bin/docker'));
});

test('running containers prevent uninstall before disable and file removal', async t => {
  const f = await fixture(t);
  success(f.install());
  const result = f.run('uninstall_docker.sh', { RUNNING_CONTAINERS: 'yes' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /运行中的容器/);
  assert.doesNotMatch(await readFile(join(f.root, 'service-calls'), 'utf8'), /disable/);
  await access(join(f.root, 'usr/bin/docker'));
  success(f.uninstall());
});

test('changed enable link is removed without following its target', async t => {
  const f = await fixture(t);
  success(f.install());
  const target = join(f.root, 'external-service');
  await writeFile(target, 'user service');
  const link = join(f.root, 'etc/systemd/system/multi-user.target.wants/docker.service');
  await rm(link);
  await symlink(target, link);
  success(f.uninstall());
  assert.equal(await readFile(target, 'utf8'), 'user service');
});

test('replacing a parent directory with a symlink prevents rollback', async t => {
  const f = await fixture(t);
  success(f.install());
  const directory = join(f.root, 'etc/docker');
  await rename(directory, `${directory}-moved`);
  await symlink(`${directory}-moved`, directory);
  assert.notEqual(f.uninstall().status, 0);
  assert.doesNotMatch(await readFile(join(f.root, 'service-calls'), 'utf8'), /disable/);
});

test('a partial uninstall keeps the latest backup and can finish on retry', async t => {
  const f = await fixture(t);
  success(f.install());
  const config = await readFile(join(f.root, 'etc/docker/daemon.json'), 'utf8');
  await writeFile(join(f.temp, 'daemon.json.bak'), config);
  await rm(join(f.root, 'etc/docker/daemon.json'));
  await rm(join(f.root, 'usr/bin/runc'));
  await writeFile(join(f.temp, 'install-state/status'), 'uninstalling\n');
  success(f.uninstall()); success(f.uninstall());
  assert.equal(await readFile(join(f.temp, 'daemon.json.bak'), 'utf8'), config);
});

test('unreachable active daemon blocks uninstall before backup, stopping services or removal', async t => {
  const f = await fixture(t);
  success(f.install());
  const result = f.run('uninstall_docker.sh', { DOCKER_PS_FAIL: 'yes' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /无法确认容器运行状态/);
  assert.doesNotMatch(await readFile(join(f.root, 'service-calls'), 'utf8'), /disable/);
  await absent(join(f.temp, 'daemon.json.bak'));
});

test('an occupied lifecycle lock blocks both scripts without touching user files', async t => {
  const f = await fixture(t);
  await mkdir(join(f.temp, '.offline-install.lock'));
  await writeFile(join(f.root, 'usr/bin/docker'), 'user Docker');
  assert.notEqual(f.install().status, 0);
  assert.notEqual(f.uninstall().status, 0);
  assert.equal(await readFile(join(f.root, 'usr/bin/docker'), 'utf8'), 'user Docker');
  await access(join(f.temp, '.offline-install.lock'));
  await absent(join(f.root, 'service-calls'));
});


test('saved configuration validation failure preserves the backup and does not start Docker', async t => {
  const f = await fixture(t);
  success(f.install()); success(f.uninstall());
  const backup = join(f.temp, 'daemon.json.bak');
  const contents = await readFile(backup, 'utf8');
  await writeFile(join(f.root, 'service-calls'), '');
  const result = f.install({ FAIL_VALIDATE: 'yes' });
  assert.notEqual(result.status, 0);
  assert.doesNotMatch(await readFile(join(f.root, 'service-calls'), 'utf8'), /enable/);
  assert.equal(await readFile(backup, 'utf8'), contents);
  success(f.uninstall());
});

test('live-restore container processes block uninstall even when the service is inactive', async t => {
  const f = await fixture(t);
  success(f.install());
  await rm(join(f.root, 'service-active'));
  const result = f.run('uninstall_docker.sh', { DOCKER_PS_FAIL: 'yes', RESIDUAL_CONTAINER: 'yes' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /仍在运行的容器进程/);
  assert.doesNotMatch(await readFile(join(f.root, 'service-calls'), 'utf8'), /disable/);
});


test('both scripts resolve local records and backups from their own folder when called elsewhere', async t => {
  const f = await fixture(t);
  success(f.run('../kit/install_docker.sh', {}, f.root));
  await access(join(f.temp, 'install-state/format'));
  await absent(join(f.root, 'install-state'));
  await absent(join(f.root, 'var/lib/dockerboost'));
  await mkdir(join(f.root, 'var/lib/docker'));
  await writeFile(join(f.root, 'var/lib/docker/user-data'), 'retain');
  success(f.run('../kit/uninstall_docker.sh', {}, f.root));
  await absent(join(f.temp, 'install-state'));
  await absent(join(f.temp, '.offline-install.lock'));
  await access(join(f.temp, 'daemon.json.bak'));
  assert.equal(await readFile(join(f.root, 'var/lib/docker/user-data'), 'utf8'), 'retain');
});

test('offline edits are installed unchanged and invalid metadata stops before installation', async t => {
  const f = await fixture(t);
  const path = join(f.temp, 'dist-info.txt');
  const info = await readFile(path, 'utf8');
  await writeFile(path, info.replace('29.9.0', '$(touch injected)'));
  assert.notEqual(f.install().status, 0);
  await absent(join(f.temp, 'injected'));
  await absent(join(f.root, 'usr/bin/docker'));
  await writeFile(path, info);
  const config = JSON.stringify({ 'data-root': '/data/docker', 'live-restore': false });
  await writeFile(join(f.temp, 'daemon.json'), config);
  success(f.install());
  assert.equal(await readFile(join(f.root, 'etc/docker/daemon.json'), 'utf8'), config);
});

test('checksum failure and simultaneous conflicts leave files intact and log inside the kit', async t => {
  const f = await fixture(t);
  for (const file of ['docker', 'containerd', 'runc']) await writeFile(join(f.root, 'usr/bin', file), 'old');
  const result = f.install({ EXISTING_SERVICE: 'yes' });
  assert.notEqual(result.status, 0);
  const logs = await readdir(join(f.temp, 'logs'));
  const log = await readFile(join(f.temp, 'logs', logs[0]), 'utf8');
  for (const item of ['/usr/bin/docker', '/usr/bin/containerd', '/usr/bin/runc', 'docker.socket', '退出码 1']) assert.ok(log.includes(item), log);
  await writeFile(join(f.temp, 'docker-compose'), 'corrupt');
  assert.match(f.run('upgrade_docker.sh').stderr, /SHA256 校验失败/);
  assert.doesNotMatch(await readFile(join(f.root, 'service-calls'), 'utf8'), /stop|enable/);
});

test('upgrade preview, inherited configuration, cold data restore and previous state', async t => {
  const f = await fixture(t);
  success(f.install());
  const root = join(f.root, 'var/lib/docker');
  for (const dir of ['volumes','containers']) await mkdir(join(root, dir), {recursive:true});
  await writeFile(join(root, 'volumes/item'), 'old');
  const config = join(f.root, 'etc/docker/daemon.json');
  await writeFile(config, '{"debug":true}');
  const state = join(f.temp, 'install-state');
  await writeFile(join(state,'package'), 'x86_64/24.0.0/2.0.0');
  success(f.run('upgrade_docker.sh', {}, f.temp, ['--dry-run']));
  assert.doesNotMatch(await readFile(join(f.root,'service-calls'),'utf8'), /stop/);
  success(f.run('upgrade_docker.sh', {}, f.temp, ['--backup-data']));
  assert.equal(await readFile(config,'utf8'), '{"debug":true}');
  await writeFile(join(root, 'volumes/item'), 'new');
  success(f.run('rollback_docker.sh'));
  assert.equal(await readFile(join(root, 'volumes/item'),'utf8'), 'old');
  assert.equal(await readFile(join(state,'package'),'utf8'), 'x86_64/24.0.0/2.0.0');
  success(f.uninstall());
});

test('interrupted upgrade recovers using only the kit directory', async t => {
  const f = await fixture(t);
  success(f.install());
  const state = join(f.temp, 'install-state');
  assert.notEqual(f.run('upgrade_docker.sh', { FAIL_START: 'yes' }).status, 0);
  const id = (await readFile(join(f.temp,'recovery'),'utf8')).trim();
  await access(join(f.temp,'backups',id,'program.tar'));
  await absent(join(f.root,'var/lib/dockerboost'));
  assert.match(f.install().stderr, /rollback_docker/);
  success(f.run('rollback_docker.sh'));
  await access(join(state, 'files'));
  success(f.uninstall());
});

test('package ownership blocks automatic upgrade and prints the package once', async t => {
  const f = await fixture(t);
  await writeFile(join(f.temp, 'tools/dpkg-query'), '#!/bin/sh\necho "docker-ce: $2"\n', {mode:0o755});
  for (const name of ['docker', 'dockerd']) await writeFile(join(f.root, 'usr/bin', name), 'old');
  const result = f.run('upgrade_docker.sh');
  assert.notEqual(result.status, 0);
  assert.equal(result.stderr.match(/sudo apt remove docker-ce/g)?.length, 1);
  assert.doesNotMatch(result.stderr, /sudo mv/);
  assert.doesNotMatch(await readFile(join(f.root,'service-calls'),'utf8'), /stop|enable/);
});

test('static takeover respects running containers and restores unmanaged files after rollback', async t => {
  const f = await fixture(t);
  success(f.install());
  await rm(join(f.temp,'install-state'), {recursive:true});
  const config = join(f.root,'etc/docker/daemon.json');
  await writeFile(config, '{"debug":true}');
  assert.match(f.run('upgrade_docker.sh', {RUNNING_CONTAINERS:'yes'}).stderr, /运行中的容器/);
  success(f.run('upgrade_docker.sh', {}, f.temp, ['--use-package-config']));
  assert.equal(await readFile(config,'utf8'), await readFile(join(f.temp,'daemon.json'),'utf8'));
  success(f.run('rollback_docker.sh'));
  await absent(join(f.temp, 'install-state'));
  assert.equal(await readFile(config,'utf8'), '{"debug":true}');
});

test('external static uninstall previews and waits for confirmation, retaining shared runtime and configuration', async t => {
  const f = await fixture(t);
  const bin = join(f.root, 'usr/local/bin');
  await mkdir(bin, {recursive:true});
  await mkdir(join(f.root, 'etc/docker'));
  const config = join(f.root, 'etc/docker/daemon.json');
  await writeFile(config, '{"debug":true}');
  for (const name of ['docker','dockerd','containerd','runc']) await writeFile(join(bin, name), '#!/bin/sh\nexit 0\n', {mode:0o755});
  const plan = f.run('uninstall_docker.sh', {}, f.temp, ['--dry-run']);
  success(plan);
  assert.match(plan.stderr, /usr\/local\/bin\/dockerd/);
  for (const ANSWER of ['', 'n\n']) assert.notEqual(f.run('uninstall_docker.sh',{ANSWER}).status,0);
  await absent(join(f.root,'service-calls'));
  await absent(join(f.temp,'daemon.json.bak'));
  await access(join(bin,'dockerd'));
  success(f.uninstall());
  await absent(join(bin,'dockerd'));
  await absent(join(bin,'docker'));
  for (const name of ['containerd','runc']) await access(join(bin,name));
  assert.equal(await readFile(join(f.temp,'daemon.json.bak'),'utf8'),await readFile(config,'utf8'));
  await absent(join(f.root,'var/lib/dockerboost'));
});

for (const pkg of ['deb','rpm']) test('external '+pkg+' uninstall delegates to package manager after confirmation', async t => {
  const f = await fixture(t);
  const tools = join(f.temp,'tools');
  const exe = (name, body) => writeFile(join(tools,name), '#!/bin/sh\n'+body+'\n', {mode:0o755});
  for (const name of ['docker','dockerd']) await writeFile(join(f.root,'usr/bin',name), '#!/bin/sh\nexit 0\n', {mode:0o755});
  await exe('dpkg-query', pkg === 'deb' ? 'echo "docker.io: $2"' : 'exit 1');
  await exe('rpm', 'if [ "$1" = -qf ]; then echo docker-ce; else echo "$*" > "$TEST_ROOT/removed"; fi');
  await exe('dpkg', 'echo "$*" > "$TEST_ROOT/removed"');
  assert.notEqual(f.run('uninstall_docker.sh',{ANSWER:'n\n'}).status,0);
  await absent(join(f.root,'removed'));
  success(f.uninstall());
  assert.equal((await readFile(join(f.root,'removed'),'utf8')).trim(),pkg==='deb'?'--remove docker.io':'-e docker-ce');
  await access(join(f.root,'usr/bin/dockerd'));
});

test('help is side-effect free and all dry runs leave the service untouched', async t => {
  const f = await fixture(t);
  for (const action of ['install','upgrade','rollback','uninstall']) {
    const result = f.run(action+'_docker.sh', {}, f.temp, ['--help']);
    success(result);
    assert.match(result.stdout, /--dry-run/);
  }
  await absent(join(f.temp,'logs'));
  success(f.run('install_docker.sh', {}, f.temp, ['--dry-run']));
  await absent(join(f.temp,'install-state'));
  await absent(join(f.root,'usr/bin/docker'));
  success(f.install());
  success(f.run('upgrade_docker.sh', {RUNNING_CONTAINERS:'yes'}, f.temp, ['--dry-run']));
  await absent(join(f.temp,'backups'));
  success(f.run('upgrade_docker.sh'));
  const calls = await readFile(join(f.root,'service-calls'),'utf8');
  for (const action of ['rollback','uninstall']) success(f.run(action+'_docker.sh', {}, f.temp, ['--dry-run']));
  assert.equal(await readFile(join(f.root,'service-calls'),'utf8'), calls);
  await absent(join(f.temp,'recovery'));
  await access(join(f.temp,'install-state/rollback'));
});
