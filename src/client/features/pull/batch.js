import { candidateKey } from '../../common/batch-images.js';
import { batchUpdate, bindBatchCandidates } from '../../common/batch-candidates.js';
import { pullCommand } from './pull-command.js';
import { batchCommandStatus, createBatchSelection } from '../../common/batch-selection.js';

export function initBatchPull({ panel, locale, messages, selectionStore }) {
  const heading = panel.querySelector('.panel-copy');
  const single = document.createElement('div');
  while (heading.nextSibling) single.append(heading.nextSibling);
  const header = document.createElement('div'); header.className = 'download-header';
  const modes = document.createElement('div'); modes.className = 'download-modes'; modes.setAttribute('role', 'group');
  modes.innerHTML = '<button type="button" class="generate-button button-secondary" aria-pressed="true"></button><button type="button" class="generate-button button-secondary" aria-pressed="false"></button>';
  heading.replaceWith(header); header.append(heading, modes);
  const batch = document.createElement('div'); batch.className = 'compose-batch pull-batch'; batch.hidden = true;
  batch.innerHTML = `<div class="batch-notices"><details class="batch-help"><summary data-text="limitations"></summary><p data-text="note"></p></details><p data-errors role="status"></p></div>
    <section class="batch-section" aria-labelledby="pull-compose-title">
      <div class="batch-section-heading"><h3 id="pull-compose-title"><span class="batch-step">01</span><span data-text="input"></span></h3></div>
      <div class="batch-input-toolbar"><label class="batch-input-label" for="pull-batch-input" data-text="inputHint"></label><label class="batch-upload"><span data-text="upload"></span><input type="file" accept=".yaml,.yml,.txt"></label></div>
      <textarea id="pull-batch-input" rows="6" wrap="off" spellcheck="false" autocorrect="off" autocapitalize="none" autocomplete="off"></textarea>
    </section>
    <section class="batch-section" aria-labelledby="pull-selection-title">
      <div class="batch-section-heading"><h3 id="pull-selection-title"><span class="batch-step">02</span><span data-text="selection"></span></h3></div>
      <div class="batch-selection-toolbar"><p class="batch-selection-hint" data-text="selectionHint"></p><button type="button" class="generate-button button-secondary" data-action="add-all" data-text="addAll" hidden></button></div>
      <div class="batch-selection-content"><p class="batch-empty" data-selection-empty data-text="selectionEmpty"></p><div data-list role="group" aria-labelledby="pull-selection-title" tabindex="0"></div></div>
    </section>
    <section class="batch-section batch-queue-section" aria-labelledby="pull-queue-title">
      <div class="batch-section-heading"><h3 id="pull-queue-title" tabindex="-1"><span class="batch-step">03</span><span data-text="queue"></span><span class="batch-queue-count" data-count>0</span></h3></div>
      <p class="batch-queue-hint" data-text="queueHint"></p>
      <div class="batch-queue-table pull-queue-table" role="table" aria-labelledby="pull-queue-title">
        <div class="batch-table-heading pull-queue-heading" role="row"><span role="columnheader" data-text="imageName"></span><div role="columnheader" class="architecture-fields"><select data-platform><option value="" disabled selected data-text="platform"></option><option value="linux/amd64">amd64</option><option value="linux/arm64">arm64</option></select></div><div class="pull-queue-heading-actions" role="columnheader"><button type="button" class="generate-button button-secondary" data-action="reparse" data-text="reparse"></button></div></div>
        <div data-queue-list role="rowgroup"></div>
      </div>
      <p class="batch-empty" data-queue-empty data-text="queueEmpty"></p>
    </section>
    <section class="batch-section pull-command-section" aria-labelledby="pull-command-title">
      <div class="batch-section-heading"><h3 id="pull-command-title"><span class="batch-step">04</span><span data-text="commandStep"></span></h3></div>
      <div class="command-block batch-terminal"><div class="command-meta"><span id="pull-batch-terminal-label" data-text="command"></span><button type="button" id="pull-batch-terminal-copy" aria-labelledby="pull-batch-terminal-copy pull-batch-terminal-label" class="copy-all" data-copy="pull-batch-command" data-text="copy" disabled></button></div><code tabindex="0" role="region" aria-labelledby="pull-batch-terminal-label" id="pull-batch-command"></code></div>
    </section>`;
  panel.append(single, batch);
  const $ = selector => batch.querySelector(selector);
  const jobsByKey = new Map();
  let english = false, sequence = 0;
  const words = {
    limitations: ['支持范围与使用提示', 'Supported configuration & tips'], note: ['仅支持公开镜像；变量与多文件配置请先使用 docker compose config 展开；不会执行 build。', 'Public images only. Expand variables and multiple files with docker compose config first; build is not executed.'],
    input: ['批量输入', 'Batch input'], inputHint: ['粘贴或拖入镜像信息', 'Paste or drop image information'], upload: ['上传文件', 'Upload file'], placeholder: ['支持 Compose 配置或每行一个镜像的列表', 'Supports Compose configuration or one image per line'],
    selection: ['选择镜像', 'Select images'], selectionHint: ['将需要的镜像加入解析队列', 'Add images to the resolution queue'], selectionEmpty: ['解析后，镜像会显示在这里。', 'Parsed images appear here.'], addAll: ['全部加入', 'Add all'], add: ['加入解析队列', 'Add to queue'], remove: ['移除解析队列', 'Remove from queue'], queue: ['解析队列', 'Resolution queue'], queueHint: ['自动解析镜像源与架构，生成拉取命令', 'Resolve sources and architectures to generate pull commands'], queueEmpty: ['从上方选择镜像并加入队列。', 'Add images from above to the queue.'], imageName: ['镜像名', 'Image name'], platform: ['选择架构', 'Architecture'], reparse: ['重新解析', 'Reparse all'], retry: ['重新解析', 'Retry'], removeJob: ['移除', 'Remove'],
    commandStep: ['拉取命令', 'Pull commands'], command: ['拉取命令', 'Pull commands'], copy: ['复制全部', 'Copy all'], empty: ['将镜像加入队列后显示拉取命令', 'Add images to the queue to show pull commands'], loading: ['正在解析镜像…', 'Resolving image…'], unsupported: ['该镜像不支持所选架构', 'Selected architecture is not supported'], error: ['解析失败', 'Resolution failed']
  };
  const text = key => words[key][english ? 1 : 0];
  const renderCandidates = bindBatchCandidates({
    batch, jobs: jobsByKey, add: entries => entries.forEach(add), remove
  });
  const update = batchUpdate(render);
  function render(changed) {
    const jobs = [...jobsByKey.values()];
    renderCandidates(english, text('add'), text('remove'));
    const blocked = batchCommandStatus(jobs);
    const commands = blocked ? [] : [...new Set(jobs.map(job => job.command))];
    const output = $('#pull-batch-command');
    const command = blocked ? locale()[blocked] : commands.join('\n\n') || text('empty');
    if (output.textContent !== command) output.textContent = command;
    $('[data-copy]').disabled = !commands.length;
    $('[data-queue-empty]').hidden = !!jobs.length;
    $('[data-count]').textContent = jobs.length;
    $('[data-action=reparse]').disabled = !jobs.length || jobs.some(job => job.resolving);
    for (const job of changed) {
      job.errorMessage.textContent = job.error === 'unsupported' ? text('unsupported') : job.error ? `${text('error')}: ${job.error}` : '';
      job.retry.textContent = text('retry'); job.retry.disabled = job.resolving;
      job.remove.textContent = text('removeJob'); job.remove.setAttribute('aria-label', `${text('removeJob')} ${job.image}`);
    }
  }
  function remove(job, focus = false) {
    const jobs = [...jobsByKey.values()];
    const index = jobs.indexOf(job);
    job.selection.dispose();
    jobsByKey.delete(job.key);
    job.card.remove();
    update();
    if (focus) (jobs[index + 1]?.remove || jobs[index - 1]?.remove || $('#pull-queue-title')).focus({ preventScroll: true });
  }
  function add(row) {
    const key = candidateKey(row);
    if (jobsByKey.has(key)) return;
    const card = document.createElement('div'); card.className = 'pull-queue-row'; card.setAttribute('role', 'row');
    const name = document.createElement('div'); name.className = 'batch-image-name pull-queue-name'; name.setAttribute('role', 'cell');
    const title = document.createElement('strong'); title.textContent = row.image; title.title = row.image;
    const errorMessage = document.createElement('span'); errorMessage.className = 'pull-queue-error'; errorMessage.setAttribute('role', 'status'); name.append(title, errorMessage);
    const actions = document.createElement('div'); actions.className = 'batch-item-actions'; actions.setAttribute('role', 'cell');
    const retry = document.createElement('button'); retry.type = 'button'; retry.className = 'generate-button button-secondary';
    const removeButton = document.createElement('button'); removeButton.type = 'button'; removeButton.className = 'generate-button button-secondary'; actions.append(retry, removeButton);
    const job = { key, image: row.image, declaredPlatform: row.platform, card, errorMessage, retry, remove: removeButton };
    job.selection = createBatchSelection({
      image: row.image, id: `pull-queue-platform-${++sequence}`, preferred: $('[data-platform]').value || row.platform,
      catalog: selectionStore, locale, messages,
      changed({ image, platform, resolving, error, unsupported }) {
        job.resolving = !!resolving;
        job.error = unsupported ? 'unsupported' : error;
        job.ready = !!platform;
        job.command = platform ? pullCommand(image, platform) : '';
        update(job);
      }
    });
    jobsByKey.set(key, job);
    name.append(job.selection.sourceInfo);
    card.append(name, job.selection.controls, actions);
    $('[data-queue-list]').append(card);
    retry.addEventListener('click', () => { void job.selection.load(true); });
    removeButton.addEventListener('click', () => remove(job, true));
    void job.selection.load();
  }
  $('[data-platform]').addEventListener('change', () => { jobsByKey.forEach(job => { job.selection.choose($('[data-platform]').value || job.declaredPlatform); }); });
  $('[data-action=reparse]').addEventListener('click', () => jobsByKey.forEach(job => { void job.selection.load(true); }));
  [...modes.children].forEach((button, index) => button.addEventListener('click', () => { single.hidden = !!index; batch.hidden = !index; [...modes.children].forEach((item, i) => item.setAttribute('aria-pressed', String(i === index))); }));
  function setLanguage(en) {
    english = en; modes.setAttribute('aria-label', en ? 'Pull mode' : '拉取模式'); modes.children[0].textContent = en ? 'Single' : '单个'; modes.children[1].textContent = en ? 'Batch' : '批量';
    batch.querySelectorAll('[data-text]').forEach(node => node.textContent = text(node.dataset.text));
    $('#pull-batch-input').placeholder = text('placeholder'); $('input[type=file]').setAttribute('aria-label', text('upload'));
    jobsByKey.forEach(job => { job.selection.setLanguage(); update(job); });
    $('[data-platform]').setAttribute('aria-label', text('platform')); update();
  }
  setLanguage(false); return { setLanguage };
}
