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
test('unsupported run options and orchestration have visible warnings', () => {
  assert.ok(toCompose('docker run --unknown=value nginx').warnings.includes('options'));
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
  const result = toCompose(`docker run -e "FOO=don't" --mount "type=bind,source=/tmp/my folder,target=/data" nginx`);
  const web = service(result.output);
  assert.deepEqual(web.environment, ["FOO=don't"]);
  assert.equal(web.volumes[0].source, '/tmp/my folder');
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

test('multiline ignored values remain comments in the generated YAML', () => {
  const result = toCompose("docker run --unknown='first\nservices: injected' nginx");
  assert.equal(Object.keys(parse(result.output).services).length, 1);
  assert.equal(service(result.output).image, 'nginx');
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
  const command = 'docker run -it --platform=linux/arm64 -e EMPTY= -e A=a=b --mount "type=bind,source=/my data,target=/data,readonly" nginx echo "" "${MSG}" --rm';
  const result = toCompose(command);
  const web = service(result.output);
  assert.deepEqual(web.environment, ['EMPTY=', 'A=a=b']);
  assert.deepEqual(web.command, ['echo', '', '$${MSG}', '--rm']);
  assert.ok(web.stdin_open && web.tty);
  assert.equal(web.volumes[0].read_only, true);
  assert.equal(web.platform, 'linux/arm64');
  assert.ok(!result.warnings.includes('lifecycle'));
  const tokens = shell.parse(toRun(result.output).output);
  assert.ok(tokens.includes('type=bind,source=/my data,target=/data,readonly'));
  assert.deepEqual(tokens.slice(-4), ['echo', '', '${MSG}', '--rm']);
});

test('Compose resolves merged services and validates decoded data, ignoring comments', () => {
  const result = toRun(`# $COMMENT
x-base: &base
  image: nginx
services:
  web:
    <<: *base
    ports: [{host_ip: 127.0.0.1, published: "8080", target: 80, protocol: tcp}]
    environment: {EMPTY: "", INHERIT: null, ENABLED: false}
    volumes: [{type: bind, source: /a, target: /b, read_only: true}]
`);
  const args = shell.parse(result.output);
  for (const arg of ['127.0.0.1:8080:80/tcp', 'EMPTY=', 'INHERIT', 'ENABLED=false', 'type=bind,source=/a,target=/b,readonly']) assert.ok(args.includes(arg), arg);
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
