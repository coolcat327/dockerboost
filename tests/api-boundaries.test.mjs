import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { checkApiBoundaries, checkClientBoundaries, checkSharedBoundaries } from '../scripts/check-api-boundaries.mjs';

async function fixture(t, contents) {
  const root = await mkdtemp(join(tmpdir(), 'dockerboost-api-boundaries-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [name, source] of Object.entries(contents)) {
    await mkdir(dirname(join(root, name)), { recursive: true }); await writeFile(join(root, name), source);
  }
  return root;
}
test('API boundaries allow module entry points and module-local/common imports', async t => {
  const root = await fixture(t, {
    'index.ts': "import {routes} from './routes/a/index';",
    'routes/a/index.ts': "export {routes} from './handlers';",
    'routes/a/handlers.ts': "import type {Env} from '../../common/types'; export const routes = {};",
    'common/types.ts': 'export type Env = {};'
  });
  assert.deepEqual(await checkApiBoundaries(root), []);
});
test('API boundaries reject common-to-route and cross-module static, type and dynamic imports', async t => {
  const root = await fixture(t, {
    'index.ts': "import './routes/a/internal';",
    'routes/a/index.ts': "export * from '../b/index'; type Hidden = import('../b/internal').Secret; void import('../b/internal');",
    'routes/a/internal.ts': '',
    'routes/b/index.ts': '',
    'routes/b/internal.ts': 'export type Secret = string;',
    'common/types.ts': "export * from '../routes/a/index';"
  });
  const errors = await checkApiBoundaries(root);
  assert.equal(errors.length, 5);
  assert.ok(errors.some(error => error.includes('common 不能依赖')));
  assert.ok(errors.some(error => error.includes('入口只能引用')));
});
test('API boundaries reject flat routes and missing module entry points', async t => {
  const root = await fixture(t, { 'routes/flat.ts': '', 'routes/module/handler.ts': '' });
  const errors = await checkApiBoundaries(root);
  assert.equal(errors.length, 2);
  assert.ok(errors.some(error => error.includes('缺少公开路由入口')));
});

test('platform adapters depend on the shared application without reversing business dependencies', async t => {
  const root = await fixture(t, {
    'app.ts': "import './routes/a/index';",
    'platforms/cloudflare.ts': "import '../app'; import type {Env} from '../common/types';",
    'platforms/edgeone.ts': "import '../app';",
    'routes/a/index.ts': '',
    'common/types.ts': 'export type Env = {};'
  });
  assert.deepEqual(await checkApiBoundaries(root), []);
});

test('architecture rejects platform coupling and bypassing the shared application', async t => {
  const root = await fixture(t, {
    'app.ts': "import './platforms/cloudflare'; import './routes/a/internal';",
    'platforms/cloudflare.ts': "import './edgeone'; import '../routes/a/index';",
    'platforms/edgeone.ts': '',
    'routes/a/index.ts': "import '../../platforms/cloudflare'; import '../../app';",
    'routes/a/internal.ts': '',
    'common/types.ts': "import '../platforms/edgeone';"
  });
  const errors = await checkApiBoundaries(root);
  assert.equal(errors.length, 7);
  assert.ok(errors.some(error => error.includes('共用应用不能依赖平台入口')));
  assert.ok(errors.some(error => error.includes('平台入口不能依赖其他平台')));
  assert.ok(errors.some(error => error.includes('平台入口必须通过 app.ts')));
});

test('client boundaries allow feature-local/common imports and reject cross-feature or reverse imports', async t => {
  const valid = await fixture(t, {
    'app.js': "import './features/index.js';",
    'features/index.js': "import './a/index.js';",
    'features/a/index.js': "import './helper.js'; import '../../common/shared.js';",
    'features/a/helper.js': '',
    'common/shared.js': ''
  });
  assert.deepEqual(await checkClientBoundaries(valid), []);

  const invalid = await fixture(t, {
    'app.js': '',
    'features/index.js': "import './a/internal.js';",
    'features/a/index.js': "import '../b/index.js'; import '../../app.js';",
    'features/a/internal.js': '',
    'features/b/index.js': '',
    'common/shared.js': "import '../features/a/index.js'; import '../app.js';"
  });
  const errors = await checkClientBoundaries(invalid);
  assert.equal(errors.length, 5);
  assert.ok(errors.some(error => error.includes('client/common 不能依赖功能模块')));
  assert.ok(errors.some(error => error.includes('功能模块不能直接引用其他功能模块')));
  assert.ok(errors.some(error => error.includes('features/index.js 只能引用各功能入口')));
  assert.ok(errors.some(error => error.includes('不能反向依赖页面入口')));
});

test('shared modules cannot import either layer and API and client cannot depend on each other', async t => {
  const root = await fixture(t, {
    'common/name.js': 'export const name = "ok";',
    'common/nested/bad.ts': "import '../../api/app.js';\nvoid import(`../../client/app.js`);",
    'client/app.js': "import '../common/name.js'; require('../api/app');",
    'api/app.ts': "import '../common/name.js'; export * from '../client/app.js';"
  });
  const shared = await checkSharedBoundaries(join(root, 'common'));
  assert.equal(shared.length, 2);
  assert.match(shared[0], /nested\/bad.ts:1: src\/common 不能依赖 src\/api/);
  assert.match(shared[1], /nested\/bad.ts:2: src\/common 不能依赖 src\/client/);
  const client = await checkClientBoundaries(join(root, 'client'));
  const api = await checkApiBoundaries(join(root, 'api'));
  assert.equal(client.length, 1);
  assert.match(client[0], /src\/client 不能依赖 src\/api/);
  assert.equal(api.length, 1);
  assert.match(api[0], /src\/api 不能依赖 src\/client/);
});

test('mixed JS and TS imports resolve local index files and typed module extensions', async t => {
  const root = await fixture(t, {
    'features/a/index.js': "import '../b'; import '../b/internal.mjs';",
    'features/b/index.ts': '',
    'features/b/internal.mts': ''
  });
  const errors = await checkClientBoundaries(root);
  assert.equal(errors.length, 2);
  assert.ok(errors.every(error => error.includes('功能模块不能直接引用其他功能模块')));
});
