import { candidateKey } from '../../common/batch-images.js';
import { batchUpdate, bindBatchCandidates } from '../../common/batch-candidates.js';
import { createBatchQueue } from './batch-queue.js';
import { createDownloadProgress } from '../../common/download-progress.js';
import { batchCommands } from './terminal-commands.js';
import { renderBatchPlatforms, batchCommandStatus, createBatchSelection } from '../../common/batch-selection.js';
import { downloadImage } from './image-export-client.js';
import { shareFragment } from '../../common/share-link.js';
import { encodeQueueShare, restoreQueueShare } from './queue-share.js';
import { batchMessages as words } from './messages.js';

const stateLabels = {
  choosing: ['待选架构', 'Choose a platform'], idle: ['待下载', 'Ready'], queued: ['排队中', 'Queued'], running: ['下载中', 'Downloading'],
  done: ['已保存', 'Saved'], failed: ['失败', 'Failed'], stopped: ['已停止', 'Stopped']
};
const isActive = job => job.state === 'queued' || job.state === 'running';
const canStart = job => job.ready && (!job.state || job.state === 'stopped');

export function initBatch({ panel, locale, messages, flash, singleBusy, selectionStore, sharedBatchHash }) {
  const single = document.createElement('div');
  const heading = panel.querySelector('.panel-copy');
  while (heading.nextSibling) single.append(heading.nextSibling);
  const modes = document.createElement('div');
  modes.className = 'download-modes';
  modes.innerHTML = '<button type="button" class="generate-button button-secondary" aria-pressed="true">单个</button><button type="button" class="generate-button button-secondary" aria-pressed="false">批量</button>';
  const batch = document.createElement('div');
  batch.className = 'compose-batch';
  batch.hidden = true;
  batch.innerHTML = `<div class="batch-notices"><details class="batch-help"><summary data-text="limitations"></summary><p data-text="note"></p></details><p data-errors role="status"></p></div>

  <section class="batch-section" aria-labelledby="compose-title">
    <div class="batch-section-heading"><h3 id="compose-title"><span class="batch-step">01</span><span data-text="input"></span></h3></div>
    <div class="batch-input-toolbar"><label class="batch-input-label" for="compose-input" data-text="inputHint"></label><label class="batch-upload"><span data-text="upload"></span><input type="file" accept=".yaml,.yml,.txt" aria-label="Compose YAML"></label></div>
    <textarea id="compose-input" rows="6" wrap="off" spellcheck="false" autocorrect="off" autocapitalize="none" autocomplete="off" placeholder="支持 Compose 配置或每行一个镜像的列表"></textarea>
  </section>
  <section class="batch-section" aria-labelledby="batch-selection-title">
    <div class="batch-section-heading"><h3 id="batch-selection-title"><span class="batch-step">02</span><span data-text="selection"></span></h3></div>
    <div class="batch-selection-toolbar"><p class="batch-selection-hint" data-text="selectionHint"></p><button type="button" class="generate-button button-secondary" data-action="add-all" data-text="addAll" hidden disabled></button></div>
    <div class="batch-selection-content"><p class="batch-empty" data-selection-empty data-text="selectionEmpty"></p>
    <div data-list role="group" aria-labelledby="batch-selection-title" tabindex="0"></div></div>

  </section>
  <section class="batch-section batch-queue-section" aria-labelledby="batch-queue-title">
    <div class="batch-section-heading"><h3 id="batch-queue-title" tabindex="-1"><span class="batch-step">03</span><span data-text="queue"></span><span class="batch-queue-count" data-queue-count>0</span></h3><button type="button" class="generate-button button-secondary share-button batch-share-button" data-action="share" disabled><span data-text="share"></span></button></div>
    <p class="batch-queue-hint" data-text="queueHint"></p>
    <div class="batch-queue-table" role="table" aria-labelledby="batch-queue-title">
      <div class="batch-table-heading" role="row">
        <div role="columnheader" data-text="imageName"></div>
        <div class="architecture-fields" role="columnheader"><select id="batch-platform" data-platform><option value="" disabled selected data-text="platform"></option></select></div>
        <div role="columnheader" data-text="progress"></div>
        <div class="batch-actions" role="columnheader"><button type="button" class="generate-button" data-action="download" disabled></button><button type="button" class="generate-button button-secondary" data-action="reparse" data-text="reparse" disabled></button></div>
      </div>
      <div data-queue-list role="rowgroup"></div>
    </div>
    <p class="batch-platform-notice" data-platform-feedback role="status" aria-live="polite"></p>
    <p class="batch-empty" data-queue-empty data-text="queueEmpty"></p>
    <p class="batch-hint" data-summary role="status" aria-live="polite"></p>
    <div class="command-block batch-terminal"><div class="command-meta"><span id="batch-terminal-label" data-text="terminal"></span><button type="button" id="batch-terminal-copy" aria-labelledby="batch-terminal-copy batch-terminal-label" class="copy-all" data-action="copy" data-copy="batch-load-command" data-text="copy" disabled></button></div><code id="batch-load-command" data-command tabindex="0" role="region" aria-labelledby="batch-terminal-label"></code></div>
  </section>`;
  const header = document.createElement('div');
  header.className = 'download-header';
  heading.replaceWith(header);
  header.append(heading, modes);
  modes.setAttribute('role', 'group');
  panel.append(single, batch);
  const $ = selector => batch.querySelector(selector);

  const jobsByKey = new Map();
  let english = false, sharing = false;
  const entryFor = row => ({ image: row.image, platform: row.platform || '', source: 'auto' });
  const keyFor = entry => JSON.stringify([entry.image, entry.platform, entry.source]);
  const renderCandidates = bindBatchCandidates({
    batch, jobs: jobsByKey, add: addSelected, remove: removeJob
  });
  const update = batchUpdate(render);
  let commandEntries = [];
  function render(changed) {
    const jobs = [...jobsByKey.values()];
    renderCandidates(english, words.add[english ? 1 : 0], words.removeFromQueue[english ? 1 : 0]);
    renderBatchPlatforms($('[data-platform]'), jobs);
    const blocked = batchCommandStatus(jobs);
    const entries = blocked ? [] : jobs.map(job => job.entry);
    // Queue transitions keep the same resolved entries and do not change the command.
    if (!entries.length || entries.length !== commandEntries.length || entries.some((entry, i) => entry !== commandEntries[i])) {
      commandEntries = entries;
      const command = blocked ? locale()[blocked] : entries.length ? batchCommands(entries, location.origin) : words.commandEmpty[english ? 1 : 0];
      const output = $('[data-command]');
      if (output.textContent !== command) output.textContent = command;
      $('[data-action=copy]').disabled = !entries.length;
    }
    const downloadButton = $('[data-action=download]');
    downloadButton.textContent = words[queue.busy ? 'stop' : 'download'][english ? 1 : 0];
    downloadButton.classList.toggle('is-stoppable', queue.busy);
    downloadButton.disabled = !queue.busy && !jobs.some(canStart);
    $('[data-queue-empty]').hidden = jobs.length > 0;
    $('[data-queue-count]').textContent = jobs.length;
    let done = 0, failed = 0, running = 0, unsupported = 0;
    for (const row of jobs) {
      const state = row.state || (row.ready ? 'idle' : 'choosing');
      const active = isActive(row);
      if (state === 'done') done++;
      if (state === 'running') running++;
      if (state === 'failed' || (row.resolveError && !row.resolving)) failed++;
      if (row.resolveError?.kind === 'unsupported') unsupported++;
      if (!changed.has(row)) continue;
      row.selection.select.disabled = active || row.resolving || row.resolveError?.kind === 'resolveFailed';
      row.action.disabled = row.resolving || (!active && !row.ready && !row.resolveError);
      row.status.dataset.state = row.resolving ? 'resolving' : row.resolveError ? 'failed' : state;
      row.status.textContent = row.resolving ? words.resolving[english ? 1 : 0] : row.resolveError ? [words[row.resolveError.kind][english ? 1 : 0], row.resolveError.detail].filter(Boolean).join(' · ') : `${stateLabels[state][english ? 1 : 0]}${row.error && state === 'failed' ? ` · ${row.error}` : ''}`;
      row.status.title = row.status.textContent;
      row.action.textContent = active ? (english ? 'Stop' : '停止') : row.resolveError ? words.resolveAgain[english ? 1 : 0] : state === 'choosing' || state === 'idle' || state === 'stopped' ? (english ? 'Download' : '下载') : (english ? 'Redownload' : '重新下载');
      row.remove.disabled = active;
      row.remove.textContent = english ? 'Remove' : '移除';
      row.remove.title = row.remove.textContent;
      row.remove.setAttribute('aria-label', `${row.remove.title} ${row.image}`);
      row.action.classList.toggle('is-stoppable', active);
      row.action.setAttribute('aria-label', `${row.action.textContent} ${row.image}`);
    }
    $('[data-summary]').textContent = jobs.length ? (english ? `${running} active · ${done} saved · ${failed} failed` : `${running} 下载中 · ${done} 已保存 · ${failed} 失败`) : '';
    $('[data-action=reparse]').disabled = queue.busy || !jobs.length || jobs.some(job => job.resolving);
    $('[data-action=share]').disabled = sharing || !jobs.length;
    $('[data-platform-feedback]').textContent = unsupported ? (english ? `${unsupported} image(s) do not support the selected architecture. Choose another architecture for those tasks.` : `${unsupported} 个镜像不支持所选架构，请为对应任务选择其他架构。`) : '';
  }
  function language(en) {
    english = en;
    jobsByKey.forEach(row => { row.progress.setLanguage(en ? 'en' : 'zh-CN'); row.selection.setLanguage(); update(row); });
    modes.setAttribute('aria-label', en ? 'Download mode' : '下载模式');
    modes.children[0].textContent = en ? 'Single' : '单个';
    modes.children[1].textContent = en ? 'Batch' : '批量';
    batch.querySelectorAll('[data-text]').forEach(node => node.textContent = words[node.dataset.text][en ? 1 : 0]);
    $('#compose-input').placeholder = words.inputPlaceholder[en ? 1 : 0];
    $('input[type=file]').setAttribute('aria-label', en ? 'Upload input file' : '上传输入文件');
    $('[data-platform]').setAttribute('aria-label', words.platform[en ? 1 : 0]);
    $('[data-action=share]').title = words.share[en ? 1 : 0];
    $('[data-action=share]').setAttribute('aria-label', words.share[en ? 1 : 0]);
    update();
  }
  [...modes.children].forEach((button, index) => button.addEventListener('click', () => {
    if (queue.busy || singleBusy()) return;
    single.hidden = !!index; batch.hidden = !index;
    [...modes.children].forEach((item, i) => item.setAttribute('aria-pressed', String(i === index)));
  }));
  $('[data-platform]').addEventListener('change', () => {
    for (const job of jobsByKey.values()) {
      if (isActive(job)) continue;
      job.selection.choose($('[data-platform]').value || job.declaredPlatform);
    }
    update();
  });
  const shareError = error => words[error.message === 'SHARE_TOO_LARGE' ? 'shareLarge' : error.message === 'SHARE_UNSUPPORTED' ? 'shareUnsupported' : 'shareInvalid'][english ? 1 : 0];
  $('[data-action=share]').addEventListener('click', async () => {
    if (sharing || !jobsByKey.size) return;
    const entries = [...jobsByKey.values()].map(job => ({ image: job.image, platform: job.ready ? job.entry.platform : job.selection.preferred || job.declaredPlatform || '' }));
    sharing = true; update();
    try {
      await shareFragment(await encodeQueueShare(entries), messages, flash);
    } catch (error) { flash(error.message?.startsWith('SHARE_') ? shareError(error) : error.message || messages().shareFailed); }
    finally { sharing = false; update(); }
  });
  const queue = createBatchQueue(async (row, signal) => {
    const entry = row.entry;
    try {
      await downloadImage({
        image: row.resolvedImage, platform: entry.platform, source: entry.source,
        label: entry.image, progress: row.progress, signal
      });
    } catch (error) {
      if (!signal.aborted && error?.code === 'PLATFORM_CHANGED') { row.ready = false; row.resolveError = { kind: 'resolveFailed', detail: error.message }; }
      row.progress.fail(error, signal.aborted); throw error;
    }
  }, update);
  function enqueue(rows) {
    // Different Compose preferences may resolve to the same download.
    const submitted = new Set();
    for (const job of jobsByKey.values()) {
      if (isActive(job)) submitted.add(keyFor(job.entry));
    }
    for (const row of rows) {
      if (!row.ready || isActive(row)) continue;
      const key = keyFor(row.entry);
      if (submitted.has(key)) continue;
      submitted.add(key);
      queue.add(row);
    }
  }
  function reparse(job) {
    if (!job.resolving && !isActive(job)) void job.selection.load(true);
  }
  function removeJob(job, restoreFocus = false) {
    if (isActive(job)) return;
    const jobs = [...jobsByKey.values()];
    const index = jobs.indexOf(job);
    job.selection.dispose();
    jobsByKey.delete(job.candidateKey);
    job.card.remove();
    update();
    flash(`${words.removed[english ? 1 : 0]} · ${job.image}`);
    if (restoreFocus) {
      const next = jobs.slice(index + 1).find(item => !item.remove.disabled)
        || jobs.slice(0, index).reverse().find(item => !item.remove.disabled);
      (next?.remove || $('#batch-queue-title')).focus({ preventScroll: true });
    }
  }
  let taskSequence = 0;
  function addSelected(candidates) {
    let added = 0;
    for (const candidate of candidates) {
      const entry = entryFor(candidate);
      const key = candidateKey(candidate);
      if (jobsByKey.has(key)) continue;
      const card = document.createElement('div'); card.className = 'batch-image'; card.setAttribute('role', 'row');
      const name = document.createElement('div'); name.className = 'batch-image-name'; name.setAttribute('role', 'cell');
      const title = document.createElement('strong'); title.textContent = entry.image; title.title = entry.image;
      name.append(title);
      const status = document.createElement('span'); status.className = 'batch-status';
      const actions = document.createElement('div'); actions.className = 'batch-item-actions'; actions.setAttribute('role', 'cell');
      const action = document.createElement('button'); action.type = 'button'; action.className = 'generate-button';
      const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'generate-button button-secondary'; remove.textContent = english ? 'Remove' : '移除';
      actions.append(action, remove);
      const progressRow = single.querySelector('.download-progress-row').cloneNode(true);
      const progressStatus = progressRow.querySelector('[role="status"]');
      const track = progressRow.querySelector('.transfer-track');
      progressRow.querySelectorAll('[id]').forEach(node => node.removeAttribute('id'));
      progressRow.classList.add('transfer-compact');
      const progress = createDownloadProgress({ compact: true, row: progressRow, status: progressStatus, detail: progressRow.querySelector('.transfer-detail'), metrics: progressRow.querySelector('.transfer-metrics'), track, fill: track.querySelector('.download-progress-fill'), icon: track.querySelector('.download-progress-icon') });
      progress.clear(); progress.setLanguage(english ? 'en' : 'zh-CN');
      const progressCell = document.createElement('div'); progressCell.className = 'batch-progress-cell'; progressCell.setAttribute('role', 'cell');
      progressCell.append(status, progressRow);
      const job = { image: entry.image, entry, candidateKey: key, declaredPlatform: candidate.platform || '', status, action, remove, progress, card };
      job.selection = createBatchSelection({
        image: job.image, id: `batch-task-${++taskSequence}-platform`, preferred: $('[data-platform]').value || job.declaredPlatform,
        catalog: selectionStore, locale, messages,
        changed({ image, platform, resolving, error, unsupported }) {
          job.resolving = !!resolving;
          job.ready = !!platform;
          job.resolveError = unsupported ? { kind: 'unsupported' } : error ? { kind: 'resolveFailed', detail: error } : null;
          const next = image && { image: image.original, platform, source: image.source };
          if (resolving || (next && keyFor(next) !== keyFor(job.entry))) {
            job.state = undefined; job.error = ''; progress.clear();
          }
          if (next) { job.entry = next; job.resolvedImage = image; }
          update(job);
        }
      });
      name.append(job.selection.sourceInfo);
      card.append(name, job.selection.controls, progressCell, actions);
      $('[data-queue-list]').append(card);
      jobsByKey.set(key, job); added++;
      void job.selection.load();
      action.addEventListener('click', () => { if (isActive(job)) queue.stop(job); else if (job.resolveError) reparse(job); else enqueue([job]); });
      remove.addEventListener('click', () => removeJob(job, true));
    }
    update();
    flash(english ? `Added ${added} to the queue` : `已将 ${added} 个镜像加入下载队列`);
  }
  $('[data-action=download]').addEventListener('click', () => {
    if (queue.busy) queue.stopAll();
    else enqueue([...jobsByKey.values()].filter(canStart));
  });
  $('[data-action=reparse]').addEventListener('click', () => {
    if (queue.busy || [...jobsByKey.values()].some(job => job.resolving)) return;
    jobsByKey.forEach(reparse);
  });

  language(false);
  if (sharedBatchHash) {
    modes.children[1].click();
    restoreQueueShare(sharedBatchHash).then(entries => {
      if (!entries) return;
      addSelected(entries);
      window.history.replaceState(window.history.state, '', location.pathname + location.search);
    }).catch(error => flash(shareError(error)));
  }
  return { setLanguage: language };
}
