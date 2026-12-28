import test from 'node:test';
import assert from 'node:assert/strict';
import { parse } from 'yaml';
import shell from 'shell-quote';
import { convert, inputLimit } from '../src/client/features/convert/converter.js';

const toCompose = command => convert(command, 'run-to-compose');
const toRun = document => convert(document, 'compose-to-run');
const service = output => Object.values(parse(output).services)[0];
test('run to Compose retains ports, environment, restart policy and argument boundaries', () => {
  const result = toCompose('docker run -d --name nginx -p 8080:80 -e "GREETING=hello world" --restart unless-stopped nginx sh -c "echo hello  world"');
  const doc = parse(result.output), web = service(result.output);
  assert.equal(doc.name, undefined);
  assert.equal(web.container_name, 'nginx'); assert.equal(web.image, 'nginx');
  assert.deepEqual(web.ports, ['8080:80']); assert.deepEqual(web.environment, ['GREETING=hello world']);
  assert.equal(web.restart, 'unless-stopped'); assert.deepEqual(web.command, ['sh', '-c', 'echo hello  world']);
  assert.ok(result.warnings.includes('lifecycle'));
});
test('generated Compose puts image and container name before operational settings', () => {
  const result = toCompose('docker run -d --name web -p 8080:80 -e TZ=Asia/Shanghai -v data:/data --restart unless-stopped nginx:alpine');
  const doc = parse(result.output), web = Object.values(doc.services)[0];
  assert.deepEqual(Object.keys(web).slice(0, 3), ['image', 'container_name', 'restart']);
  assert.ok(Object.keys(web).indexOf('environment') < Object.keys(web).indexOf('ports'));
  assert.equal(web.image, 'nginx:alpine');
  assert.equal(web.container_name, 'web');
  assert.deepEqual(web.ports, ['8080:80']);
  assert.deepEqual(web.environment, ['TZ=Asia/Shanghai']);
  assert.ok(web.volumes);
  assert.ok(doc.volumes);
});
test('run supports container run and backslash continuations, and retains literal dollar signs', () => {
  const result = toCompose("docker container run \\\n -e 'VALUE=$HOME' nginx");
  assert.deepEqual(service(result.output).environment, ['VALUE=$$HOME']);
  assert.ok(result.warnings.includes('variablesRun'));
});
test('Compose to run retains service fields, command arrays, and entrypoint arguments', () => {
  const result = toRun('services:\n  web:\n    image: nginx:alpine\n    ports: ["8080:80"]\n    environment: {GREETING: "hello world"}\n    entrypoint: [sh, -c]\n    command: ["echo hello world"]\n  cache:\n    image: redis:7-alpine\n');
  const commands = result.output.split('\n\n').map(command => shell.parse(command));
  assert.equal(commands.length, 2);
  assert.deepEqual(commands[0], ['docker', 'run', '-d', '-p', '8080:80', '-e', 'GREETING=hello world', '--entrypoint', 'sh', 'nginx:alpine', '-c', 'echo hello world']);
  assert.deepEqual(commands[1], ['docker', 'run', '-d', 'redis:7-alpine']);
});
test('generated shell arguments do not expand literal dollar signs or execute injected commands', () => {
  const result = toRun('services:\n  web:\n    image: nginx\n    environment: {MESSAGE: "$$HOME; $$(echo boom)"}\n');
  const tokens = shell.parse(result.output, () => { throw Error('must not expand variables'); });
  assert.ok(tokens.includes('MESSAGE=$HOME; $(echo boom)'));
  assert.ok(tokens.every(token => typeof token === 'string'));
});
test('unknown run flags stop conversion and omitted orchestration produces a warning', () => {
  assert.throws(() => toCompose('docker run --unknown=value nginx'), /option/);
  assert.throws(() => toCompose('docker run --unknown value nginx'), /option/);
  assert.throws(() => toCompose('docker run --unknown nginx echo'), /option/);
  const result = toRun('services:\n  web:\n    image: nginx\n    depends_on: [db]\n  db:\n    image: redis\n');
  assert.ok(result.warnings.includes('orchestration'));
});
test('invalid and ambiguous inputs fail instead of returning empty commands', () => {
  for (const [input, expected] of [['', 'empty'], ['docker run', 'image'], ['docker pull nginx', 'run'], ['docker run nginx; echo bad', 'shell'], ['docker run nginx | cat', 'shell'], ['docker run nginx echo "oops', 'shell'], ['docker run nginx\ndocker run redis', 'run'], ['x'.repeat(inputLimit + 1), 'size']]) assert.throws(() => toCompose(input), new RegExp(expected));
  for (const input of ['services: {}', 'services: []', 'hello', 'services:\n  web:\n    build: .', 'services:\n  web:\n    image: ${IMAGE}', 'services:\n  web:\n    image: nginx\n    environment: {FOO: $VALUE}']) assert.throws(() => toRun(input));
});
test('core container configuration survives a conversion round-trip', () => {
  const first = toCompose('docker run --name web -p 8080:80 -e TZ=Asia/Shanghai --restart always nginx:alpine');
  const second = toCompose(toRun(first.output).output);
  assert.deepEqual(service(second.output), service(first.output));
});

test('option values retain literal quotes and spaces', () => {
  const result = toCompose(`docker run -e "FOO=don't" -v "/tmp/my folder:/data" nginx`);
  const web = service(result.output);
  assert.deepEqual(web.environment, ["FOO=don't"]);
  assert.equal(web.volumes[0], '/tmp/my folder:/data');
});

test('Compose option values with both kinds of quotes and dollar commands are literal arguments', () => {
  const result = toRun(`services:
  web:
    image: nginx
    environment:
      MESSAGE: 'say "hello" and don''t expand $$(date)'
    command: [echo, "$$HOME"]
`);
  const tokens = shell.parse(result.output, () => { throw Error('must not expand'); });
  assert.ok(tokens.includes(`MESSAGE=say "hello" and don't expand $(date)`));
  assert.deepEqual(tokens.slice(-2), ['echo', '$HOME']);
});

test('multiline unknown options cannot inject YAML', () => {
  assert.throws(() => toCompose("docker run --unknown='first\nservices: injected' nginx"), /option/);
});

test('literal placeholders survive shell concatenation and YAML escape decoding', () => {
  const result = toCompose("docker run -e 'MESSAGE=DockerBoost''Literal0End DockerBoost''Literal0X0End' nginx");
  assert.deepEqual(service(result.output).environment, ['MESSAGE=DockerBoostLiteral0End DockerBoostLiteral0X0End']);
  const converted = toRun(String.raw`services:
  web:
    image: nginx
    environment:
      MESSAGE: "DockerBoost\u004citeral0End DockerBoost\u004citeral0X0End"
`);
  assert.ok(shell.parse(converted.output).includes('MESSAGE=DockerBoostLiteral0End DockerBoostLiteral0X0End'));
});

test('round-trip preserves empty arguments, equals signs, dollar syntax and read-only mounts', () => {
  const command = 'docker run -it --platform=linux/arm64 -e EMPTY= -e A=a=b -v "/my data:/data:ro" nginx echo "" "${MSG}" --rm';
  const result = toCompose(command);
  const web = service(result.output);
  assert.deepEqual(web.environment, ['EMPTY=', 'A=a=b']);
  assert.deepEqual(web.command, ['echo', '', '$${MSG}', '--rm']);
  assert.ok(web.stdin_open && web.tty);
  assert.equal(web.volumes[0], '/my data:/data:ro');
  assert.equal(web.platform, 'linux/arm64');
  assert.ok(!result.warnings.includes('lifecycle'));
  const tokens = shell.parse(toRun(result.output).output);
  assert.ok(tokens.includes('/my data:/data:ro'));
  assert.deepEqual(tokens.slice(-4), ['echo', '', '${MSG}', '--rm']);
});

test('Compose resolves merged services and validates decoded data, ignoring comments', () => {
  const result = toRun(`# $COMMENT
x-base: &base
  image: nginx
services:
  web:
    <<: *base
    ports: ["127.0.0.1:8080:80/tcp"]
    environment: {EMPTY: "", INHERIT: null, ENABLED: false}
    volumes: ["/a:/b:ro"]
`);
  const args = shell.parse(result.output);
  for (const arg of ['127.0.0.1:8080:80/tcp', 'EMPTY=', 'INHERIT', 'ENABLED=false', '/a:/b:ro']) assert.ok(args.includes(arg), arg);
  assert.throws(() => toRun(String.raw`services: {web: {image: nginx, command: ["\u0024VAR"]}}`), /variables/);
  assert.throws(() => toRun('services: {web: {image: "--privileged"}}'), /image/);
  assert.throws(() => toRun('services: {web: {image: nginx, command: &x [*x]}}'));
  assert.throws(() => toRun('services: {web: {image: nginx, ports: [{published: 80}]}}'));
});

test('only a single run command is accepted and shell continuations respect quotes', () => {
  assert.throws(() => toCompose('docker run nginx\necho bad'), /run/);
  assert.throws(() => toCompose('docker run nginx echo `date`'), /shell/);
  const result = toCompose("docker run ng\\\ninx echo 'a\\\nb'");
  assert.deepEqual(service(result.output).command, ['echo', 'a\\\nb']);
});

test('explicit volume names leave bind paths alone', () => {
  const result = toRun(`volumes:
  db: {external: true, name: production-db}
services:
  web:
    image: nginx
    volumes:
      - db:/data:ro
      - ./db:/local
`);
  assert.deepEqual(shell.parse(result.output).slice(3), [
    '-v', 'production-db:/data:ro', '-v', './db:/local',
    'nginx'
  ]);
  assert.throws(() => toRun('volumes: {db: {name: "bad:/path"}}\nservices: {web: {image: nginx, volumes: ["db:/data"]}}'), /result/);
});

test('unknown short groups are ambiguous and explicit init overrides survive conversion', () => {
  assert.throws(() => toCompose('docker run -xyz nginx'), /option/);
  const result = toCompose('docker run --init=false alpine echo ok');
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(shell.parse(toRun(result.output).output), ['docker', 'run', '-d', '--init=false', 'alpine', 'echo', 'ok']);
});

test('run input preserves adjacent quotes, escaped operators, hash and escaped dollars', () => {
  const cmd = "docker run -dit -eA=1 --entrypoint= alpine echo a''b '' x\\ y \\| a#b \\$HOME \"a\\qb\" 'a*b' '$(id)'";
  const web = service(toCompose(cmd).output);
  assert.deepEqual(web.entrypoint, []);
  assert.deepEqual(web.environment, ['A=1']);
  assert.ok(web.tty && web.stdin_open);
  assert.deepEqual(web.command, ['echo', 'ab', '', 'x y', '|', 'a#b', '$$HOME', 'a\\qb', 'a*b', '$$(id)']);
  for (const suffix of ['# comment', 'a > file', '$(id)', '"$(id)"', '*', '\\', 'a\0b']) {
    assert.throws(() => toCompose('docker run alpine echo ' + suffix), /shell/);
  }
});

test('network declarations and host port conflicts are explicit in both directions', () => {
  const custom = toCompose('docker run --net app nginx');
  assert.deepEqual(parse(custom.output).networks, { app: { external: true } });
  assert.equal(toRun(custom.output).output, 'docker run -d --network app nginx');
  const host = toCompose('docker run --network host -p 80:80 nginx');
  assert.ok(host.warnings.includes('host'));
  assert.equal(service(host.output).ports, undefined);
  const run = toRun('services: {web: {image: nginx, network_mode: host, ports: ["80:80"]}}');
  assert.ok(run.warnings.includes('host'));
  assert.equal(run.output, 'docker run -d --network host nginx');
});

test('long syntax stops conversion with short syntax guidance', () => {
  for (const separator of [' ', '=']) {
    assert.throws(() => toCompose('docker run --mount' + separator + 'type=bind,source=/a,target=/b nginx'), /short/);
  }
  for (const field of ['ports: [80, {target: 81, published: 8081}]', 'volumes: [{type: bind, source: /a, target: /b}]']) {
    assert.throws(() => toRun('services: {web: {image: nginx, ' + field + '}}'), /short/);
  }
});

test('attached values, short groups and option terminators preserve command arguments', () => {
  const result = toCompose('docker run -itp8080:80 --env=A=b=c -vdata:/data:ro -- nginx --mount --unknown');
  const web = service(result.output);
  assert.deepEqual(web.ports, ['8080:80']);
  assert.deepEqual(web.environment, ['A=b=c']);
  assert.deepEqual(web.volumes, ['data:/data:ro']);
  assert.deepEqual(web.command, ['--mount', '--unknown']);
  assert.deepEqual(service(toCompose(toRun(result.output).output).output), web);
  for (const flag of ['--init=', '--tty=no', '-itZ', '--envx=a']) {
    assert.throws(() => toCompose('docker run ' + flag + ' nginx'), /option/);
  }
});

test('Compose arrays keep boundaries and string syntax never creates a host pipeline', () => {
  const array = ['echo', '', 'a b', '|', 'cat', 'x;y', "can't", '$$HOME'];
  for (const command of [array, "echo '' 'a b' | cat x;y \"can't\" $$HOME"]) {
    const { output } = toRun(JSON.stringify({ services: { web: { image: 'nginx', command } } }));
    assert.deepEqual(shell.parse(output).slice(4), [...array.slice(0, -1), '$HOME']);
    assert.deepEqual(service(toCompose(output).output).command, array);
  }
});

test('shell-quote retains literal escapes and rejects shell syntax outside literal arguments', () => {
  const result = toCompose('docker run -e "MSG=\\$HOME" alpine echo "\\`date\\`" \\\r\n ""\n\n');
  assert.deepEqual(service(result.output).environment, ['MSG=$$HOME']);
  assert.deepEqual(service(result.output).command, ['echo', '`date`', '']);
  for (const suffix of ['"$(date)"', 'echo && date', "$'\\\\x00'", 'a > log', 'x\\\n; date']) {
    assert.throws(() => toCompose('docker run alpine echo ' + suffix), /shell/);
  }
  assert.throws(() => toCompose('docker run nginx echo ' + '界'.repeat(22000)), /size/);
});

test('whitespace-only arguments survive YAML serialization', () => {
  const args = [' \n', '\n ', '', '\t', '  '];
  const output = toRun(JSON.stringify({ services: { app: { image: 'nginx', command: args } } })).output;
  assert.deepEqual(service(toCompose(output).output).command, args);
});

test('generated Docker mappings handle booleans, repeated flags and resource limits in both directions', () => {
  const result = toCompose("docker run --domainname example.test --oom-kill-disable=false --device-cgroup-rule 'c 1:3 r' --device-cgroup-rule 'c 1:5 r' -m 128m -c 512 --read-only=false alpine");
  assert.deepEqual(service(result.output), {
    image: 'alpine', domainname: 'example.test', oom_kill_disable: false,
    device_cgroup_rules: ['c 1:3 r', 'c 1:5 r'], mem_limit: '128m', cpu_shares: '512', read_only: false
  });
  assert.deepEqual(service(toCompose(toRun(result.output).output).output), service(result.output));
  for (const flag of ['--ulimit', '--storage-opt', '--stop-timeout', '--health-cmd']) {
    assert.throws(() => toCompose('docker run ' + flag + ' value alpine'), /option/);
  }
});

test('quoted and escaped operators round-trip as arguments, bare operators stop conversion', () => {
  const args = ['echo', 'a|b', 'c;d', 'a#b', '*', '?', '#', '<', '>', '&', 'A=b', '8080:80'];
  const result = toCompose(String.raw`docker run alpine echo "a|b" c\;d a#b \* \? \# \< \> \& A=b 8080:80`);
  assert.deepEqual(service(result.output).command, args);
  assert.deepEqual(service(toCompose(toRun(result.output).output).output).command, args);
  for (const suffix of ['| cat', '&& true', '> file', '# ignored', 'a*', '?']) {
    assert.throws(() => toCompose('docker run alpine echo ' + suffix), /shell/);
  }
});
