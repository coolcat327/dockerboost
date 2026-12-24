import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, access, realpath, symlink, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { installFiles } from './docker-kit.mjs';

async function fixture(t) {
  const temp = await realpath(await mkdtemp(join(tmpdir(), 'dockerboost-lifecycle-')));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const root = join(temp, 'root');
  const bin = join(temp, 'tools');
  for (const dir of [bin, join(temp, 'docker'), ...['usr/bin', 'usr/local/bin', 'etc/systemd/system', 'var/lib', 'run'].map(p => join(root, p))]) await mkdir(dir, { recursive: true });
  const exe = (path, body) => writeFile(path, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  await exe(join(bin, 'id'), 'echo 0');
  await exe(join(bin, 'uname'), 'echo x86_64');
  await exe(join(bin, 'pgrep'), '[ "${RESIDUAL_CONTAINER:-}" = yes ]');
  for (const name of ['iptables', 'ip6tables']) await exe(join(bin, name), 'exit 0');
  await exe(join(bin, 'systemctl'), `
echo "$*" >> "$TEST_ROOT/service-calls"
case "$1" in
  cat)
    [ "\${EXISTING_SERVICE:-}" = yes ] || [ -e "$TEST_ROOT/etc/systemd/system/$2" ] || [ -e "$TEST_ROOT/usr/lib/systemd/system/$2" ]
    exit $? ;;
  is-active)
    if [ "$2" = --quiet ]; then unit="$3"; else unit="$2"; fi
    case "$unit" in
      docker|docker.service) [ -f "$TEST_ROOT/service-active" ] || [ "\${SERVICE_ACTIVE:-}" = yes ]; exit $? ;;
      snap.docker.dockerd) [ "\${SNAP_ACTIVE:-}" = yes ]; exit $? ;;
      *) exit 3 ;;
    esac ;;
  enable)
    mkdir -p "$TEST_ROOT/etc/systemd/system/multi-user.target.wants"
    ln -sf "$TEST_ROOT/etc/systemd/system/docker.service" "$TEST_ROOT/etc/systemd/system/multi-user.target.wants/docker.service"
    [ "\${FAIL_START:-}" != yes ] || exit 1
    touch "$TEST_ROOT/service-active" ;;
  stop) rm -f "$TEST_ROOT/service-active" ;;
  disable) rm -f "$TEST_ROOT/etc/systemd/system/multi-user.target.wants/docker.service" "$TEST_ROOT/service-active" ;;
  *) exit 0 ;;
esac`);
  for (const name of ['docker', 'dockerd', 'docker-proxy', 'containerd', 'runc']) {
    await exe(join(temp, 'docker', name),
      name === 'docker'
        ? 'if [ "$1" = --host ]; then shift 2; fi; if [ "$1" = ps ]; then [ "${DOCKER_PS_FAIL:-}" != yes ] || exit 1; [ "${RUNNING_CONTAINERS:-}" != yes ] || echo container-id; exit 0; fi; echo Docker-test'
        : name === 'dockerd'
          ? 'if [ "$1" = --validate ] && [ "${FAIL_VALIDATE:-}" = yes ]; then exit 1; fi; echo Docker-test'
          : 'echo Docker-test');
  }
  await exe(join(temp, 'docker-compose'), 'echo Compose-test');
  assert.equal(spawnSync('tar', ['-czf', 'docker-29.9.0.tgz', 'docker'], { cwd: temp }).status, 0);
  const files = installFiles('x86_64', '29.9.0', '5.6.0');
  await mkdir(join(temp, 'scripts'));
  for (const [name, data] of Object.entries(files)) {
    // Exercise the packaged scripts and real filesystem operations in an isolated root.
    const script = data.replace(/\/(?:usr|etc|var|run)(?=[/\s"';]|$)/g, match => `${root}${match}`);
    await writeFile(join(temp, name), script);
  }
  const run = (name, extra = {}, cwd = temp, { args = [], input = '' } = {}) => spawnSync('/bin/sh', [name, ...args], {
    cwd, input, encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}:${root}/usr/bin:${root}/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`, TEST_ROOT: root, ...extra }
  });
  return {
    temp, root, bin, exe, run,
    install: (extra, opts) => run('install_docker.sh', extra, temp, opts),
    uninstall: (extra, opts = { args: ['-y'] }) => run('uninstall_docker.sh', extra, temp, opts)
  };
}
const success = result => assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
const absent = path => assert.rejects(access(path), { code: 'ENOENT' });

test('uninstall on a clean machine is a no-op and does not touch services', async t => {
  const f = await fixture(t);
  const result = f.uninstall();
  success(result);
  assert.match(result.stdout, /未检测到已安装的 Docker/);
  await absent(join(f.root, 'service-calls'));
});

test('universal uninstall removes external static Docker, backs up daemon.json and preserves data', async t => {
  const f = await fixture(t);
  await f.exe(join(f.root, 'usr/local/bin/docker'), 'exit 0');
  await f.exe(join(f.root, 'usr/local/bin/dockerd'), 'exit 0');
  await f.exe(join(f.root, 'usr/bin/containerd'), 'exit 0');
  await f.exe(join(f.root, 'usr/bin/runc'), 'exit 0');
  await mkdir(join(f.root, 'etc/docker'), { recursive: true });
  await writeFile(join(f.root, 'etc/docker/daemon.json'), '{"registry-mirrors":["https://mirror.example"]}\n');
  await writeFile(join(f.root, 'etc/systemd/system/docker.service'), 'external service');
  await writeFile(join(f.root, 'etc/systemd/system/containerd.service'), 'external containerd');
  await mkdir(join(f.root, 'var/lib/docker'), { recursive: true });
  await writeFile(join(f.root, 'var/lib/docker/user-data'), 'keep');

  success(f.uninstall());
  await absent(join(f.root, 'usr/local/bin/docker'));
  await absent(join(f.root, 'usr/local/bin/dockerd'));
  await absent(join(f.root, 'usr/bin/containerd'));
  await absent(join(f.root, 'usr/bin/runc'));
  await absent(join(f.root, 'etc/systemd/system/docker.service'));
  await absent(join(f.root, 'etc/systemd/system/containerd.service'));
  await absent(join(f.root, 'etc/docker/daemon.json'));
  assert.equal(await readFile(join(f.temp, 'daemon.json.bak'), 'utf8'), '{"registry-mirrors":["https://mirror.example"]}\n');
  assert.equal(await readFile(join(f.root, 'var/lib/docker/user-data'), 'utf8'), 'keep');

  // Repeated uninstall is idempotent and keeps backup intact.
  const second = f.uninstall();
  success(second);
  assert.match(second.stdout, /未检测到已安装的 Docker/);
  assert.equal(await readFile(join(f.temp, 'daemon.json.bak'), 'utf8'), '{"registry-mirrors":["https://mirror.example"]}\n');
});

test('universal uninstall removes dpkg Docker packages and leaves non-Docker packages untouched', async t => {
  const f = await fixture(t);
  await f.exe(join(f.root, 'usr/bin/docker'), 'exit 0');
  await f.exe(join(f.root, 'usr/bin/dockerd'), 'exit 0');
  await f.exe(join(f.root, 'usr/bin/containerd'), 'exit 0');
  await f.exe(join(f.bin, 'dpkg-query'), `
case "$1" in
  -S)
    case "$2" in
      */usr/bin/docker) echo "docker-ce-cli:amd64: $2" ;;
      */usr/bin/dockerd) echo "docker-ce: $2" ;;
      */usr/bin/containerd) echo "containerd.io: $2" ;;
      *) exit 1 ;;
    esac ;;
  -W)
    case "$3" in
      docker-ce|docker-ce-cli|containerd.io|docker-compose-plugin) echo "install ok installed" ;;
      *) exit 1 ;;
    esac ;;
esac`);
  await f.exe(join(f.bin, 'dpkg'), `
echo "$*" >> "$TEST_ROOT/dpkg-calls"
rm -f "$TEST_ROOT/usr/bin/docker" "$TEST_ROOT/usr/bin/dockerd" "$TEST_ROOT/usr/bin/containerd"
`);

  success(f.uninstall());
  const calls = await readFile(join(f.root, 'dpkg-calls'), 'utf8');
  assert.match(calls, /--remove/);
  assert.match(calls, /docker-ce/);
  assert.match(calls, /docker-ce-cli/);
  assert.match(calls, /containerd\.io/);
  assert.match(calls, /docker-compose-plugin/);
  await absent(join(f.root, 'usr/bin/docker'));
});

test('universal uninstall removes rpm Docker packages and snap Docker', async t => {
  const f = await fixture(t);
  await f.exe(join(f.root, 'usr/bin/dockerd'), 'exit 0');
  await f.exe(join(f.bin, 'rpm'), `
case "$1" in
  -qf)
    case "$4" in
      */usr/bin/dockerd) echo "docker-ce" ;;
      *) exit 1 ;;
    esac ;;
  -q)
    case "$2" in
      docker-ce|containerd.io) exit 0 ;;
      *) exit 1 ;;
    esac ;;
  -e)
    echo "$*" >> "$TEST_ROOT/rpm-calls"
    rm -f "$TEST_ROOT/usr/bin/dockerd" ;;
esac`);
  await f.exe(join(f.bin, 'snap'), `
case "$1" in
  list) [ "$2" = docker ] ;;
  remove) echo "$*" >> "$TEST_ROOT/snap-calls" ;;
esac`);

  success(f.uninstall());
  const rpmCalls = await readFile(join(f.root, 'rpm-calls'), 'utf8');
  assert.match(rpmCalls, /-e/);
  assert.match(rpmCalls, /docker-ce/);
  assert.match(rpmCalls, /containerd\.io/);
  assert.match(await readFile(join(f.root, 'snap-calls'), 'utf8'), /remove docker/);
});

test('universal uninstall refuses to remove files owned by non-Docker packages', async t => {
  const f = await fixture(t);
  await f.exe(join(f.root, 'usr/bin/docker'), 'exit 0');
  await f.exe(join(f.bin, 'dpkg-query'), `
case "$1" in
  -S)
    case "$2" in
      */usr/bin/docker) echo "podman-docker: $2" ;;
      *) exit 1 ;;
    esac ;;
  *) exit 1 ;;
esac`);

  const result = f.uninstall();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /属于非 Docker 软件包 podman-docker/);
  await access(join(f.root, 'usr/bin/docker'));
});

test('uninstall and conflict-install require confirmation unless -y is given', async t => {
  const f = await fixture(t);
  success(f.install());
  // Declining uninstall leaves everything untouched.
  const declinedUninstall = f.run('uninstall_docker.sh', {}, f.temp, { input: 'n\n' });
  assert.notEqual(declinedUninstall.status, 0);
  assert.match(declinedUninstall.stdout, /即将卸载以下 Docker 安装/);
  assert.match(declinedUninstall.stderr, /确认卸载以上 Docker 安装/);
  await access(join(f.root, 'usr/bin/docker'));

  // Declining conflict-install leaves existing Docker untouched.
  const declinedInstall = f.run('install_docker.sh', {}, f.temp, { input: 'n\n' });
  assert.notEqual(declinedInstall.status, 0);
  assert.match(declinedInstall.stderr, /确认先卸载现有 Docker 再继续安装/);
  await access(join(f.root, 'usr/bin/docker'));

  // Confirming conflict-install with a single 'y' uninstalls and reinstalls cleanly.
  const confirmedInstall = f.run('install_docker.sh', {}, f.temp, { input: 'y\n' });
  success(confirmedInstall);
  assert.match(confirmedInstall.stderr, /确认先卸载现有 Docker 再继续安装/);
  assert.doesNotMatch(confirmedInstall.stderr, /确认卸载以上 Docker 安装/);

  // Confirming uninstall interactively with 'y' succeeds.
  const confirmedUninstall = f.run('uninstall_docker.sh', {}, f.temp, { input: 'y\n' });
  success(confirmedUninstall);
  await absent(join(f.root, 'usr/bin/docker'));
});

test('repeat install backs up edited configuration, reinstalls cleanly and reuses backup', async t => {
  const f = await fixture(t);
  success(f.install());
  await absent(join(f.temp, 'install-state'));
  const edited = '{"log-level":"debug","data-root":"/srv/custom-docker"}\n';
  await writeFile(join(f.root, 'etc/docker/daemon.json'), edited, { mode: 0o640 });
  const repeat = f.install({}, { args: ['-y'] });
  success(repeat);
  assert.match(repeat.stdout, /需要先卸载现有 Docker 后再安装/);
  assert.equal(await readFile(join(f.root, 'etc/docker/daemon.json'), 'utf8'), edited);
  success(f.uninstall()); success(f.uninstall());
  const backup = join(f.temp, 'daemon.json.bak');
  assert.equal(await readFile(backup, 'utf8'), edited);
  await absent(join(f.root, 'etc/docker/daemon.json'));
  for (const p of ['usr/bin/docker', 'usr/bin/docker-compose', 'usr/local/lib/docker', 'etc/systemd/system/docker.service']) await absent(join(f.root, p));
  const installed = f.install();
  success(installed);
  assert.match(installed.stdout, /直接使用备份配置/);
  assert.doesNotMatch(installed.stdout, /Docker 数据目录/);
  assert.match(installed.stdout, /当前生效配置/);
  assert.match(installed.stdout, /\/srv\/custom-docker/);
  assert.match(installed.stdout, /systemctl restart docker/);
  assert.equal(await readFile(join(f.root, 'etc/docker/daemon.json'), 'utf8'), edited);
  success(f.uninstall());
});

test('install automatically uninstalls conflicting Docker binaries or packages with -y and installs cleanly', async t => {
  for (const path of ['usr/bin/containerd', 'usr/local/lib/docker/cli-plugins/docker-compose', 'usr/bin/docker-compose', 'usr/local/bin/docker']) {
    const f = await fixture(t);
    await mkdir(join(f.root, path, '..'), { recursive: true });
    await writeFile(join(f.root, path), 'old docker binary', { mode: 0o755 });
    await mkdir(join(f.root, 'etc/docker'), { recursive: true });
    const oldConfig = '{"data-root":"/srv/existing-docker"}\n';
    await writeFile(join(f.root, 'etc/docker/daemon.json'), oldConfig);
    const result = f.install({}, { args: ['-y'] });
    success(result);
    assert.match(result.stdout, /需要先卸载现有 Docker 后再安装/);
    assert.equal(await readFile(join(f.root, 'etc/docker/daemon.json'), 'utf8'), oldConfig);
    assert.equal(await readFile(join(f.temp, 'daemon.json.bak'), 'utf8'), oldConfig);
    await access(join(f.root, 'usr/bin/docker'));
    await absent(join(f.temp, 'install-state'));
  }
});

test('install with conflicting Docker stops safely when containers are still running', async t => {
  const f = await fixture(t);
  await f.exe(join(f.root, 'usr/bin/docker'), 'if [ "$1" = --host ]; then shift 2; fi; if [ "$1" = ps ]; then echo running-cid; exit 0; fi; exit 0');
  const result = f.install({}, { args: ['-y'] });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /运行中的容器/);
  await absent(join(f.temp, 'install-state'));
  await access(join(f.root, 'usr/bin/docker'));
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

test('failed service startup can recover automatically on next install or via uninstall', async t => {
  const f = await fixture(t);
  assert.notEqual(f.install({ FAIL_START: 'yes' }).status, 0);
  // Next install with -y detects existing files, uninstalls cleanly, and succeeds.
  const retry = f.install({}, { args: ['-y'] });
  success(retry);
  assert.match(retry.stdout, /需要先卸载现有 Docker 后再安装/);
  await access(join(f.root, 'usr/bin/docker'));
  success(f.uninstall());
  await absent(join(f.root, 'usr/bin/docker'));
});

test('partial installation can be cleaned up without touching files never installed', async t => {
  const f = await fixture(t);
  success(f.install());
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

test('both scripts resolve local backups from their own folder when called elsewhere', async t => {
  const f = await fixture(t);
  success(f.run('../install_docker.sh', {}, f.root));
  await absent(join(f.temp, 'install-state'));
  await absent(join(f.root, 'install-state'));
  await mkdir(join(f.root, 'var/lib/docker'));
  await writeFile(join(f.root, 'var/lib/docker/user-data'), 'retain');
  success(f.run('../uninstall_docker.sh', {}, f.root, { args: ['-y'] }));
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
