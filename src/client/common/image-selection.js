import { createSelectionStore, fetchPlatforms } from './selection-store.js';
import { parsePastedPull } from './image-input.js';
import { imageTarget, validPlatform } from '../../common/image-syntax.js';
import { imageReference } from './image-reference.js';

// Keep the resolved variant in task parameters; only a generic preference may match variants.
export function matchPlatform(platforms, preferred) {
  if (platforms.includes(preferred)) return preferred;
  if (preferred?.split('/').length === 2) return platforms.find(platform => platform.startsWith(`${preferred}/`)) || '';
  return '';
}

function platformsFromManifest(manifest) {
  const descriptors = Array.isArray(manifest?.manifests) ? manifest.manifests : [];
  return [...new Set(descriptors
    .map((descriptor) => descriptor?.platform)
    .filter((platform) => platform?.os && platform?.architecture && platform.os !== 'unknown' && platform.architecture !== 'unknown')
    .map((platform) => [platform.os, platform.architecture, platform.variant].filter(Boolean).join('/'))
  )].sort((left, right) => left.localeCompare(right));
}

export async function resolvePlatforms(value, sources, source, signal, refresh, lookup = fetchPlatforms) {
  const parsed = imageTarget(value, sources, { preferred: source });
  const requested = parsed.source;
  const url = `/api/platforms?image=${encodeURIComponent(parsed.original)}&source=${encodeURIComponent(requested)}`;
  const options = { refresh, signal };
  const result = await lookup(url, options);
  signal.throwIfAborted();
  const { manifest } = result;
  if (!result.ok) throw new Error(manifest.error || '无法读取镜像架构');
  const resolvedSource = result.source || requested;
  const resolvedImage = imageReference(value, { source: resolvedSource, mirrorHost: window.location.host, sources });
  let platforms = Array.isArray(manifest.platforms) ? manifest.platforms : platformsFromManifest(manifest);
  if (!platforms.length && !Array.isArray(manifest.manifests) && manifest.config?.digest) {
    const configResponse = await fetch(`/v2/${resolvedImage.repository}/blobs/${manifest.config.digest}?source=${encodeURIComponent(resolvedSource)}`, { signal });
    if (!configResponse.ok) {
      void configResponse.body?.cancel().catch(() => {});
      throw new Error(`无法读取镜像配置 (${configResponse.status})`);
    }
    const config = await configResponse.json();
    signal.throwIfAborted();
    platforms = platformsFromManifest({ manifests: [{ platform: config }] });
  }
  const actual = sources.find(item => item.id === resolvedSource);
  const host = actual?.host || actual?.label;
  const unknownHost = parsed.host && parsed.host !== 'docker.io' && requested === 'auto';
  return { manifest, platforms: [...new Set(platforms.filter(validPlatform))], image: resolvedImage,
    requested, qualified: !!parsed.host, fallback: result.fallback || !!unknownHost,
    host, address: host ? host + '/' + resolvedImage.upstream : '' };
}

export function describeSource(result, locale) {
  if (!result?.address) return '';
  const warning = result.fallback ? ' · ' + locale.checkSource : '';
  return locale.currentImage + ' ' + result.address + warning;
}

const INPUT_IDLE_MS = 1000;

export function createImageSelection({
  panel, locale, messages, flash, store = createSelectionStore(), onLoading, onReady, onError, onReset
}) {
  const image = panel.querySelector('.image-fields input');
  const source = panel.querySelector('.source-fields select');
  const architecture = panel.querySelector('.architecture-fields select');
  architecture.required = true;
  const origin = Symbol('image-selection');
  const listeners = new Set();
  const notify = () => listeners.forEach(listener => listener());
  let sources, result, controller, timer, unsubscribe, placeholder;
  let composing = false, disposed = false;

  function renderSources() {
    const selected = result?.requested ?? store.snapshot().source;
    const resolved = selected === 'auto' ? result?.host : '';
    const automatic = resolved || messages().automatic;
    source.title = resolved ? messages().automatic + ' · ' + describeSource(result, locale()) : '';
    const options = [new Option(automatic, 'auto'), ...(sources || []).map(item => new Option(item.label, item.id))];
    if (!options.some(item => item.value === selected)) {
      const unavailable = new Option(sources ? `${selected} · ${locale().sourceUnavailable}` : selected, selected);
      unavailable.disabled = true;
      options.push(unavailable);
    }
    source.replaceChildren(...options);
    source.value = selected;
    source.disabled = !!result?.qualified;
    const example = sources?.find(item => item.id === selected)?.example;
    image.placeholder = example || (selected === 'auto' ? 'nginx:latest' : 'namespace/image:tag');
  }

  function showStatus(key) {
    placeholder = key;
    architecture.disabled = true;
    architecture.replaceChildren(new Option(locale()[key], ''));
  }

  function renderPlatform() {
    const { platform, platformIntent } = store.snapshot();
    const platforms = result.platforms;
    if (!platforms.length) { showStatus('noPlatforms'); return; }
    const requested = platformIntent || platform;
    const selected = matchPlatform(platforms, requested);
    const options = platforms.map(value => new Option(value, value));
    placeholder = selected ? '' : requested ? 'unsupportedPlatforms' : 'choosePlatform';
    if (!selected) {
      const unavailable = new Option(locale()[placeholder], '');
      unavailable.disabled = true;
      options.unshift(unavailable);
    }
    architecture.replaceChildren(...options);
    architecture.disabled = false;
    architecture.value = selected;
  }

  function reset() {
    clearTimeout(timer);
    controller?.abort();
    result = undefined;
    renderSources();
    showStatus('waitingPlatforms');
    onReset?.();
  }

  async function inspect(refresh = false) {
    if (disposed || composing) return;
    clearTimeout(timer);
    controller?.abort();
    controller = new AbortController();
    const { signal } = controller;
    result = undefined;
    if (image.value.trim()) { showStatus('loadingPlatforms'); onLoading?.(); }
    try {
      if (!sources) {
        const catalog = await store.lookupSources();
        if (signal.aborted) return;
        sources = catalog.sources;
        renderSources();
      }
      if (!image.value.trim()) { showStatus('waitingPlatforms'); return; }
      const resolved = await resolvePlatforms(image.value, sources, source.value, signal, refresh, store.lookupPlatforms);
      if (signal.aborted) return;
      result = resolved;
      renderPlatform();
      renderSources();
      if (architecture.value) store.update({ platform: architecture.value }, origin);
      onReady?.(resolved.manifest);
    } catch (error) {
      if (signal.aborted) return;
      if (!sources) flash(locale().sourceFailed);
      if (!image.value.trim()) return;
      result = undefined;
      showStatus('failedPlatforms');
      onError?.(error);
    }
  }

  function schedule() {
    if (image.value.trim()) timer = setTimeout(() => inspect(), INPUT_IDLE_MS);
    else if (!sources) void inspect();
  }

  function sync(snapshot, sender, refresh) {
    if (sender === origin) return;
    const sourceChanged = !result?.qualified && source.value !== snapshot.source;
    if (refresh || sourceChanged || image.value !== snapshot.image) {
      reset();
      image.value = snapshot.image;
      if (refresh || sourceChanged) return inspect(refresh);
      schedule();
    } else if (result) {
      const previous = architecture.value;
      const previousStatus = placeholder;
      renderPlatform();
      if (previous !== architecture.value || previousStatus !== placeholder) notify();
    }
  }

  function edit(platformIntent = '') {
    reset();
    if (composing) return;
    store.update({ image: image.value, platformIntent, platform: platformIntent }, origin);
    schedule();
  }

  function init() {
    image.value = store.snapshot().image;
    reset();
    unsubscribe = store.subscribe(sync);
    void inspect();
    source.addEventListener('change', () => {
      const selected = source.value;
      store.update({ image: image.value, source: selected }, origin);
      reset();
      void inspect();
    });
    image.addEventListener('compositionstart', () => { composing = true; reset(); });
    image.addEventListener('compositionend', () => { composing = false; edit(); });
    image.addEventListener('input', () => edit());
    image.addEventListener('paste', event => {
      try {
        const pasted = parsePastedPull(event.clipboardData?.getData('text') || '');
        if (!pasted) return;
        event.preventDefault();
        image.value = pasted.image;
        edit(pasted.platform);
      } catch (error) { event.preventDefault(); flash(error.message); }
    });
    architecture.addEventListener('change', () => {
      store.update({ platform: architecture.value, platformIntent: '' }, origin);
      renderPlatform();
      notify();
    });
  }

  return {
    init,
    recheck: store.refresh,
    dispose() { disposed = true; unsubscribe?.(); clearTimeout(timer); controller?.abort(); },
    setLanguage() {
      renderSources();
      if (placeholder) architecture.options[0].textContent = locale()[placeholder];
    },
    current: () => ({
      image: image.value, source: source.value, platform: architecture.value,
      platformStatus: placeholder, platformIntent: store.snapshot().platformIntent,
      resolvedSource: result?.image.source
    }),
    resolve: () => result?.image,
    onPlatformChange: listener => listeners.add(listener)
  };
}
