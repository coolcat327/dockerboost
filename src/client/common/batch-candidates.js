import { candidateKey, parseBatchImages } from './batch-images.js';
import { bindComposeInput } from './compose-input.js';

// Bulk actions can change many tasks synchronously. Render their final state once.
export function batchUpdate(render) {
  let pending;
  return job => {
    if (!pending) {
      pending = new Set();
      queueMicrotask(() => {
        const changed = pending;
        pending = undefined;
        render(changed);
      });
    }
    if (job) pending.add(job);
  };
}

export function bindBatchCandidates({ batch, jobs, add, remove }) {
  const input = batch.querySelector('textarea');
  const list = batch.querySelector('[data-list]');
  const errors = batch.querySelector('[data-errors]');
  const empty = batch.querySelector('[data-selection-empty]');
  const addAll = batch.querySelector('[data-action=add-all]');
  let rows = [], issues = [], english = false, addLabel, removeLabel;

  function createRow(entry) {
    const key = candidateKey(entry);
    const card = document.createElement('div');
    card.className = 'batch-candidate';
    const badge = document.createElement('span');
    badge.className = 'batch-enqueued-mark';
    badge.setAttribute('aria-hidden', 'true');
    const name = document.createElement('span');
    name.className = 'batch-image-name';
    const title = document.createElement('strong');
    title.textContent = title.title = entry.image;
    const detail = document.createElement('small');
    detail.textContent = entry.platform || '';
    name.append(title, detail);
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'generate-button button-secondary batch-queue-toggle';
    const label = document.createElement('span');
    label.className = 'batch-toggle-label';
    button.append(label);
    card.append(badge, name, button);
    button.addEventListener('click', () => {
      const job = jobs.get(key);
      if (job) remove(job);
      else add([entry]);
    });
    return { entry, key, card, button, label };
  }

  function render() {
    const message = issues.map(issue => english ? issue.message : issue.zh ?? issue.message).join('\n');
    if (errors.textContent !== message) errors.textContent = message;
    empty.hidden = !!rows.length;
    addAll.hidden = !rows.length;
    let allAdded = true;
    for (const { entry, key, card, button, label } of rows) {
      const job = jobs.get(key);
      if (!job) allAdded = false;
      const disabled = job?.state === 'queued' || job?.state === 'running';
      if (button.disabled !== disabled) button.disabled = disabled;
      const action = job ? removeLabel : addLabel;
      if (label.textContent === action) continue;
      label.textContent = button.title = action;
      button.setAttribute('aria-label', `${action} ${entry.image}`);
      button.setAttribute('aria-pressed', String(!!job));
      card.classList.toggle('is-added', !!job);
    }
    addAll.disabled = allAdded;
  }

  let revision = 0;
  function clear(error) {
    revision++;
    rows = [];
    issues = error ? [error] : [];
    list.replaceChildren();
    render();
  }
  bindComposeInput({
    input, upload: batch.querySelector('input[type=file]'), onChange: clear, onError: clear,
    async onParse() {
      const current = ++revision;
      if (!input.value.trim()) return;
      try {
        const result = await parseBatchImages(input.value);
        if (current !== revision) return;
        issues = result.issues;
        rows = result.images.map(createRow);
        const fragment = document.createDocumentFragment();
        for (const row of rows) fragment.append(row.card);
        list.replaceChildren(fragment);
        render();
      } catch (error) { if (current === revision) clear(error); }
    }
  });
  addAll.addEventListener('click', () => add(rows.map(row => row.entry)));
  return (en, addText, removeText) => {
    english = en;
    addLabel = addText;
    removeLabel = removeText;
    render();
  };
}
