import { choosePlatform, resolvePlatforms } from './image-selection.js';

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
  controls.innerHTML = '<div class="architecture-fields" role="cell"><label></label><select disabled></select></div>';
  const select = controls.querySelector('select');
  const label = controls.querySelector('label');
  const sourceInfo = document.createElement('small');
  sourceInfo.hidden = true;
  label.htmlFor = select.id = id;
  let controller, resolved, platforms = [], placeholder;
  function setLanguage() {
    label.textContent = messages().architecture;
    select.setAttribute('aria-label', `${label.textContent} ${image}`);
    if (placeholder) select.replaceChildren(new Option(locale()[placeholder], ''));
  }
  function choose(value) {
    preferred = value;
    if (!platforms.length) return;
    select.value = choosePlatform(platforms, preferred);
    changed({ image: resolved, platform: select.value, unsupported: !select.value });
  }
  async function load(refresh = false) {
    controller?.abort();
    controller = new AbortController();
    const { signal } = controller;
    platforms = [];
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
      resolved = result.image;
      if (result.fallback) {
        const source = sources.find(item => item.id === resolved.source);
        sourceInfo.textContent = '→ ' + (source?.host || source?.label || resolved.source);
        sourceInfo.hidden = false;
      }
      platforms = result.platforms;
      if (!platforms.length) {
        placeholder = 'noPlatforms';
        setLanguage();
        changed({ error: locale().noPlatforms });
        return;
      }
      placeholder = '';
      select.replaceChildren(...platforms.map(value => new Option(value.replace(/^linux\//, ''), value)));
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
  return { controls, select, sourceInfo, load, choose, setLanguage, dispose: () => controller?.abort(), get preferred() { return preferred; } };
}
