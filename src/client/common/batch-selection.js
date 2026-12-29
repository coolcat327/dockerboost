import { describeSource, matchPlatform, resolvePlatforms } from './image-selection.js';

// Derive bulk choices from the queue, keeping the translated heading in place.
export function renderBatchPlatforms(select, jobs) {
  const values = [...new Set(jobs.flatMap(job => job.selection.platforms))].sort();
  const previous = select.value;
  const [heading, ...options] = select.options;
  select.disabled = !values.length;
  if (options.length === values.length && options.every((item, i) => item.value === values[i])) return;
  select.replaceChildren(heading, ...values.map(platformOption));
  select.value = values.includes(previous) ? previous : '';
}

function platformOption(value) {
  return new Option(value.replace(/^linux\//, ''), value);
}

// A command labelled “Copy all” must cover the entire queue.
export function batchCommandStatus(jobs) {
  if (jobs.some(job => job.resolving)) return 'loadingPlatforms';
  if (jobs.some(job => !job.ready)) return 'incompleteBatch';
  return '';
}

// Batch rows have a fixed image and automatic source. Only the platform is editable.
export function createBatchSelection({ image, id, preferred, catalog, locale, messages, changed }) {
  const controls = document.createElement('div');
  controls.className = 'batch-task-selection';
  controls.innerHTML = '<div class="architecture-fields" role="cell"><label></label><select required disabled></select></div>';
  const select = controls.querySelector('select');
  const label = controls.querySelector('label');
  const sourceInfo = document.createElement('small');
  sourceInfo.hidden = true;
  label.htmlFor = select.id = id;
  let controller, resolved, platforms = [], placeholder;
  function setLanguage() {
    label.textContent = messages().architecture;
    sourceInfo.textContent = describeSource(resolved, locale());
    select.setAttribute('aria-label', `${label.textContent} ${image}`);
    if (placeholder) select.replaceChildren(new Option(locale()[placeholder], ''));
    else if (platforms.length) select.options[0].textContent = locale().choosePlatform;
  }
  function choose(value) {
    preferred = value;
    if (!platforms.length) return;
    select.value = matchPlatform(platforms, preferred);
    changed({ image: resolved.image, platform: select.value, unsupported: !!preferred && !select.value });
  }
  async function load(refresh = false) {
    controller?.abort();
    controller = new AbortController();
    const { signal } = controller;
    platforms = [];
    resolved = undefined;
    sourceInfo.hidden = true;
    placeholder = 'loadingPlatforms';
    select.disabled = true;
    setLanguage();
    changed({ resolving: true });
    try {
      const { sources } = await catalog.lookupSources();
      if (signal.aborted) return;
      const result = await resolvePlatforms(image, sources, 'auto', signal, refresh, catalog.lookupBatchPlatforms);
      if (signal.aborted) return;
      resolved = result;
      sourceInfo.textContent = describeSource(result, locale());
      sourceInfo.hidden = !result.address;
      sourceInfo.className = result.fallback ? 'source-warning' : '';
      platforms = result.platforms;
      if (!platforms.length) {
        placeholder = 'noPlatforms';
        setLanguage();
        changed({ error: locale().noPlatforms });
        return;
      }
      placeholder = '';
      const prompt = new Option(locale().choosePlatform, '');
      prompt.disabled = true;
      select.replaceChildren(prompt, ...platforms.map(platformOption));
      select.disabled = false;
      choose(preferred);
    } catch (error) {
      if (signal.aborted) return;
      placeholder = 'failedPlatforms';
      setLanguage();
      changed({ error: error.message });
    }
  }
  select.addEventListener('change', () => choose(select.value));
  return { controls, select, sourceInfo, load, choose, setLanguage, dispose: () => controller?.abort(), get platforms() { return platforms; }, get preferred() { return preferred; } };
}
