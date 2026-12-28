import { splitImageReference, validPlatform } from '../../common/image-syntax.js';

export const maxInputBytes = 1024 * 1024;
export const candidateKey = ({ image, platform = '' }) => JSON.stringify([image, platform]);
export const inputError = (message, zh) => Object.assign(new Error(message), { zh });

async function composeImages(text) {
  const { parseCompose } = await import('./compose/converter.js').catch(() => {
    throw inputError('Reload the page to retry loading the Compose parser.', 'Compose 解析器加载失败，请刷新重试。');
  });
  const value = parseCompose(text, 100);
  if (value && typeof value === 'object' && Object.hasOwn(value, 'include')) {
    throw inputError('include is not supported; use docker compose config first', 'include 请先用 docker compose config 展开');
  }
  if (!value?.services || typeof value.services !== 'object' || Array.isArray(value.services)) {
    throw inputError('Compose services must be a mapping', 'Compose 的 services 必须为映射');
  }
  const images = new Map(), issues = [];
  for (const [service, definition] of Object.entries(value.services)) {
    const report = (message, zh) => issues.push({ message: `${service}: ${message}`, zh: `${service}: ${zh}` });
    if (!definition || typeof definition !== 'object' || Array.isArray(definition)) {
      report('invalid service', '服务格式无效');
      continue;
    }
    const { platform = '' } = definition;
    const image = typeof definition.image === 'string' ? definition.image.trim() : '';
    if (definition.extends) report('extends requires docker compose config', 'extends 请先用 docker compose config 展开');
    else if (!image) report('missing image (build is not executed)', '未配置 image；不执行 build');
    else if (typeof platform !== 'string' || image.includes('$') || platform.includes('$')) {
      report('unresolved variable or invalid platform', '变量未展开或平台格式无效');
    } else if (!splitImageReference(image) || (platform && !validPlatform(platform))) {
      report('invalid image or platform', '镜像或平台格式无效');
    } else {
      const entry = { image, platform };
      images.set(candidateKey(entry), entry);
    }
  }
  return { images: [...images.values()], issues };
}

export async function parseBatchImages(text) {
  if (text.length > maxInputBytes || new TextEncoder().encode(text).byteLength > maxInputBytes) {
    throw inputError('Input exceeds 1 MiB', '输入不能超过 1 MiB');
  }
  // Recognize block keys and flow mappings without interpreting image tags as YAML.
  if (/^[ \t\uFEFF]*(?:["']?(?:services|include)["']?\s*:(?:\s|$)|\{|---(?:\s|$))/m.test(text)) return composeImages(text);

  const images = new Set(), issues = [];
  text.split(/\r?\n/).forEach((line, index) => {
    const image = line.trim();
    if (!image) return;
    if (splitImageReference(image)) images.add(image);
    else issues.push({ message: `Line ${index + 1}: invalid image`, zh: `第 ${index + 1} 行：镜像格式无效` });
  });
  return { images: Array.from(images, image => ({ image, platform: '' })), issues };
}
