import { buildVersion, staticAssetUrl } from '../../common/download-cache-policy.js';
import { downloadArchive } from '../../common/browser-download-task.js';
import { archiveFilename } from '../../../common/archive-filename.js';

export function downloadImage({ image, platform, source, label, progress, signal }) {
  const filename = archiveFilename(image.original, platform);
  return downloadArchive({ kind: 'image', filename, label, progress, signal }, async directory => {
    const worker = new Worker(staticAssetUrl('image-export-worker.js'));
    try {
      return await runExport(worker, {
        repository: image.repository, reference: image.reference, repoTag: image.original,
        source, platform, filename, version: buildVersion, directory
      }, event => progress.update(event), { signal });
    } finally {
      worker.terminate();
    }
  });
}

export function runExport(worker, payload, onProgress, { signal } = {}) {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      worker.removeEventListener('message', onMessage);
      worker.removeEventListener('error', onError);
      worker.removeEventListener('messageerror', onMessageError);
      signal?.removeEventListener('abort', onAbort);
    };
    const finish = (callback, value) => { cleanup(); callback(value); };
    let started = false;
    const onMessage = ({ data }) => {
      started = true;
      if (data?.ok === true) finish(resolve, data.archive);
      else if (data?.ok === false) {
        const error = new Error(data.error || '浏览器下载失败。');
        if (typeof data.code === 'string') error.code = data.code;
        if (data.retryable === false) error.retryable = false;
        finish(reject, error);
      }
      else if (data?.phase) onProgress(data);
    };
    const onError = event => {
      if (started) finish(reject, new Error(event.message || '浏览器下载任务异常中止。'));
      else finish(reject, Object.assign(new Error('下载组件加载失败，请刷新页面后重试。'), { retryable: false }));
    };
    const onMessageError = () => finish(reject, new Error('无法接收下载结果。'));
    const onAbort = () => finish(reject, new DOMException('下载已停止。', 'AbortError'));
    if (signal?.aborted) { onAbort(); return; }
    worker.addEventListener('message', onMessage);
    worker.addEventListener('error', onError);
    worker.addEventListener('messageerror', onMessageError);
    signal?.addEventListener('abort', onAbort, { once: true });
    try { worker.postMessage(payload); }
    catch (error) { finish(reject, error); }
  });
}
