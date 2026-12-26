import ts from 'typescript';
import { readdir, readFile } from 'node:fs/promises';
import { resolve, relative, dirname, extname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

function references(source) {
  const imports = [];
  const visit = node => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) imports.push(node.moduleSpecifier);
    if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) imports.push(node.argument.literal);
    if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference) && node.moduleReference.expression && ts.isStringLiteral(node.moduleReference.expression)) imports.push(node.moduleReference.expression);
    if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || ts.isIdentifier(node.expression) && node.expression.text === 'require') && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0])) imports.push(node.arguments[0]);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return imports;
}

function checkApiImport(path, destination, fail) {
  const owner = path.match(/^routes\/([^/]+)\//)?.[1];
  const targetOwner = destination.match(/^routes\/([^/]+)\//)?.[1];
  if (path.startsWith('common/') && targetOwner) fail('common 不能依赖业务路由');
  if (path.startsWith('platforms/') && targetOwner) fail('平台入口必须通过 app.ts 使用业务路由');
  if (path.startsWith('platforms/') && destination.startsWith('platforms/') && destination !== path) fail('平台入口不能依赖其他平台');
  if (['index.ts', 'app.ts'].includes(path) && destination.startsWith('platforms/')) fail('共用应用不能依赖平台入口');
  if (owner && targetOwner && owner !== targetOwner) fail('业务模块不能引用其他业务模块，实际共享能力放 common');
  if (['index.ts', 'app.ts'].includes(path) && destination.startsWith('routes/') && !/^routes\/[^/]+\/index\.ts$/.test(destination)) fail('应用入口只能引用业务模块 index.ts');
  if ((owner || path.startsWith('common/')) && (['index.ts', 'app.ts'].includes(destination) || destination.startsWith('platforms/'))) fail('业务模块和 common 不能反向依赖应用或平台入口');
}

function checkClientImport(path, destination, fail) {
  const owner = path.match(/^features\/([^/]+)\//)?.[1];
  const targetOwner = destination.match(/^features\/([^/]+)\//)?.[1];
  if (path.startsWith('common/') && targetOwner) fail('client/common 不能依赖功能模块');
  if (owner && targetOwner && owner !== targetOwner) fail('功能模块不能直接引用其他功能模块，实际共享能力放 client/common');
  if (path === 'features/index.js' && destination.startsWith('features/') && !/^features\/[^/]+\/index\.js$/.test(destination)) fail('features/index.js 只能引用各功能入口 index.js');
  if ((owner || path.startsWith('common/')) && ['app.js', 'bootstrap.js'].includes(destination)) fail('功能模块和 client/common 不能反向依赖页面入口');
}

function resolveLocal(target, known) {
  if (extname(target)) {
    const typed = target.replace(/\.([cm]?)js$/, '.$1ts');
    return known.has(typed) ? typed : known.has(target) ? target : undefined;
  }
  return [`${target}.ts`, `${target}.js`, resolve(target, 'index.ts'), resolve(target, 'index.js')]
    .find(candidate => known.has(candidate));
}

async function checkBoundaries(directory, layer, checkImport) {
  const root = resolve(directory);
  const local = path => relative(root, path).replaceAll('\\', '/');
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  const files = entries.filter(entry => entry.isFile() && /\.[cm]?[jt]s$/.test(entry.name))
    .map(entry => resolve(entry.parentPath, entry.name)).sort();
  const known = new Set(files);
  const errors = [];
  const modules = new Set();
  for (const file of files) {
    const path = local(file);
    if (layer === 'api') {
      const owner = path.match(/^routes\/([^/]+)\//)?.[1];
      if (/^routes\/[^/]+\.[cm]?[jt]s$/.test(path)) errors.push(`${path}: 路由必须位于业务目录中`);
      if (owner) modules.add(owner);
    }
    const source = ts.createSourceFile(file, await readFile(file, 'utf8'), ts.ScriptTarget.Latest, true);
    for (const item of references(source)) {
      if (!item.text.startsWith('.')) continue;
      const target = resolve(dirname(file), item.text);
      const line = source.getLineAndCharacterOfPosition(item.getStart()).line + 1;
      const sibling = local(target).match(/^\.\.\/(api|client)(?:\/|$)/)?.[1];
      if (sibling && sibling !== layer) {
        errors.push(`${path}:${line}: src/${layer} 不能依赖 src/${sibling} (${item.text})`);
        continue;
      }
      if (!checkImport) continue;
      const resolved = resolveLocal(target, known);
      if (!resolved) continue;
      const destination = local(resolved);
      checkImport(path, destination, message => errors.push(`${path}:${line}: ${message} (${destination})`));
    }
  }
  for (const name of modules) if (!known.has(resolve(root, 'routes', name, 'index.ts'))) errors.push(`routes/${name}: 缺少公开路由入口 index.ts`);
  return errors;
}

export const checkApiBoundaries = directory => checkBoundaries(directory, 'api', checkApiImport);
export const checkClientBoundaries = directory => checkBoundaries(directory, 'client', checkClientImport);
export const checkSharedBoundaries = directory => checkBoundaries(directory, 'common');

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const src = fileURLToPath(new URL('../src/', import.meta.url));
  const errors = (await Promise.all([
    checkApiBoundaries(resolve(src, 'api')),
    checkClientBoundaries(resolve(src, 'client')),
    checkSharedBoundaries(resolve(src, 'common'))
  ])).flat();
  if (errors.length) { for (const error of errors) console.error(error); process.exitCode = 1; }
  else console.log('API, client and shared dependency boundaries passed.');
}
