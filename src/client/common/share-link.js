import { copyText } from './clipboard.js';
import { parsePastedPull } from './image-input.js';
import { sourceIdPattern, splitImageReference, validPlatform } from '../../common/image-syntax.js';

export const queueSharePrefix = '#download-batch?';
export const installSharePrefix = '#install?';

export const maxFragmentLength = 64 * 1024;

function selectionParameters({ tab, image, source, platform }) {
  if (!['pull', 'download'].includes(tab) || typeof image !== 'string' || image.length > 512
    || typeof source !== 'string' || !sourceIdPattern.test(source)
    || (platform !== '' && !validPlatform(platform))) return null;
  let pasted;
  try { pasted = parsePastedPull(image); } catch { return null; }
  const name = pasted?.image ?? image.trim();
  if (!splitImageReference(name)) return null;
  return { tab, image: name, source, platform: platform || pasted?.platform || '' };
}

export function encodeSelection(state) {
  const selection = selectionParameters(state);
  if (!selection) return null;
  const { tab, image, source, platform } = selection;
  const readable = value => encodeURIComponent(value).replaceAll('%2F', '/').replaceAll('%3A', ':').replaceAll('%40', '@');
  return `#${tab}?image=${readable(image)}&source=${source}&platform=${readable(platform)}`;
}

export function restoreSharedState(hash) {
  const match = /^#?(pull|download)\?(.+)$/.exec(hash);
  if (!match || hash.length > maxFragmentLength) return null;
  const params = new URLSearchParams(match[2]);
  if (params.size !== 3) return null;
  return selectionParameters({ tab: match[1], image: params.get('image'), source: params.get('source'), platform: params.get('platform') });
}

export async function copyLink(url, messages) {
  if (await copyText(url)) return true;
  const manual = window.prompt(messages().shareCopyManually, url);
  if (manual === null) throw new Error(messages().shareCopyFailed);
  return false;
}

// Share only the current page and the intended fragment, never unrelated query parameters.
export async function shareFragment(hash, messages, flash) {
  const { origin, pathname = '/' } = window.location;
  const copied = await copyLink(origin + pathname + hash, messages);
  flash(copied ? messages().shareCopied : messages().shareGenerated);
}

export async function shareSelection({ tab, selection, button, messages, flash }) {
  const { image, source, platform, platformIntent } = selection.current();
  if (!image.trim()) { flash(messages().shareNeedsImage); return; }
  button.disabled = true;
  try {
    const hash = encodeSelection({ tab, image, source, platform: platform || platformIntent || '' });
    if (!hash) { flash(messages().shareFailed); return; }
    await shareFragment(hash, messages, flash);
  } catch (error) {
    flash(error.message || messages().shareFailed);
  } finally { button.disabled = false; }
}
