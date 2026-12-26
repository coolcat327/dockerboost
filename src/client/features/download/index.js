import { messages } from './messages.js';
import { batchCommands } from './terminal-commands.js';
import { initBatch } from './batch.js';
import { downloadImage } from './image-export-client.js';
import { clearDownloadCaches } from '../../common/browser-download-task.js';
import { formatImageMetadata } from '../../common/transfer-progress.js';
import { createDownloadProgress } from '../../common/download-progress.js';
import { inspectBlobs } from '../../../common/image-manifest.js';
import { createImageSelection } from '../../common/image-selection.js';
import { shareSelection } from '../../common/share-link.js';

export const feature = {
  id: 'download',
  selectionGroup: 'image',
  messages,
  init({ panel, locale, messages, flash, selectionStore, sharedBatchHash }) {
  void clearDownloadCaches().catch(() => {});
  const lookupResult = panel.querySelector('#lookup-result');
  const lookupStatus = panel.querySelector('#lookup-status');
  const progressTrack = panel.querySelector('#download-progress');
  const progress = createDownloadProgress({
    row: panel.querySelector('.download-progress-row'), status: lookupStatus,
    detail: panel.querySelector('#download-detail'), metrics: panel.querySelector('#download-speed-status'),
    track: progressTrack, fill: progressTrack.querySelector('.download-progress-fill'), icon: progressTrack.querySelector('.download-progress-icon')
  });
  const browserDownload = panel.querySelector('#browser-download');
  const shareButton = panel.querySelector('#download-share');
  const loadCommand = panel.querySelector('#load-command');
  const copyCommand = panel.querySelector('[data-copy="load-command"]');
  let commandState = 'waitingPlatforms';
  const showCommandStatus = state => { commandState = state; loadCommand.textContent = locale()[state]; copyCommand.disabled = true; };
  lookupResult.classList.remove('hidden');
  let activeExport;
  let needsReparse = false;
  let selection;
  let inspection;
  let singleManifestDetails;
  const platformDetails = new Map();

  const cancelInspection = () => {
    inspection?.controller?.abort();
    inspection = undefined;
  };
  const renderInspection = () => {
    if (!inspection) return;
    const metadata = formatImageMetadata(inspection.details, messages().layerUnit, messages().sizeSeparator);
    progress.info([inspection.label, metadata].filter(Boolean).join(' · '));
  };
  const buildDownload = () => {
    cancelInspection();
    const { image: input, platform, platformUnsupported, resolvedSource } = selection.current();
    if (!input.trim() || !platform) {
      showCommandStatus(!input.trim() ? 'waitingPlatforms' : platformUnsupported ? 'unsupportedPlatforms' : 'noPlatforms');
      if (!activeExport) {
        browserDownload.setAttribute('aria-disabled', 'true');
        progress.clear();
      }
      return;
    }
    const image = selection.resolve();
    browserDownload.removeAttribute('aria-disabled');
    commandState = ''; copyCommand.disabled = false;
    loadCommand.textContent = batchCommands([{ image: image.original, platform, source: resolvedSource }], window.location.origin);
    if (activeExport) return;

    inspection = {
      label: `${resolvedSource} · ${image.original} · ${platform}`,
      details: singleManifestDetails ?? platformDetails.get(platform)
    };
    renderInspection();
    if (inspection.details) return;
    const controller = new AbortController();
    inspection.controller = controller;
    const url = `/api/inspect?image=${encodeURIComponent(image.original)}&platform=${encodeURIComponent(platform)}&source=${encodeURIComponent(resolvedSource)}`;
    fetch(url, { signal: controller.signal }).then(async response => {
      if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        return;
      }
      const details = await response.json();
      if (controller.signal.aborted) return;
      platformDetails.set(platform, details);
      inspection.details = details;
      renderInspection();
    }).catch(() => { /* Platform selection remains usable when size lookup fails. */ });
  };
  browserDownload.addEventListener('click', async (event) => {
    event.preventDefault();
    if (activeExport) {
      activeExport.abort();
      return;
    }
    if (needsReparse) { needsReparse = false; browserDownload.textContent = messages().browser; browserDownload.setAttribute('aria-disabled', 'true'); void selection.recheck(); return; }
    if (browserDownload.getAttribute('aria-disabled') === 'true') return;
    cancelInspection();
    const controller = new AbortController();
    const exportSelection = selection.current();
    activeExport = controller;
    browserDownload.classList.add('is-stoppable');
    browserDownload.textContent = messages().stop;
    try {
      const { platform, resolvedSource } = exportSelection;
      const image = selection.resolve();
      await downloadImage({ image, platform, source: resolvedSource, progress, signal: controller.signal });
    } catch (error) {
      const current = selection.current();
      if (error?.code === 'PLATFORM_CHANGED' && current.image === exportSelection.image && current.source === exportSelection.source && current.platform === exportSelection.platform) {
        needsReparse = true; showCommandStatus('failedPlatforms');
      }
      progress.fail(error, controller.signal.aborted);
      if (!controller.signal.aborted) flash(lookupStatus.textContent);
    } finally {
      activeExport = undefined;
      browserDownload.classList.remove('is-stoppable');
      browserDownload.textContent = needsReparse ? messages().reparse : messages().browser;
      if (needsReparse || selection.current().platform) browserDownload.removeAttribute('aria-disabled');
      else browserDownload.setAttribute('aria-disabled', 'true');
    }
  });
  selection = createImageSelection({
    panel, locale, messages, flash, store: selectionStore,
    onLoading: () => { needsReparse = false; cancelInspection(); showCommandStatus('loadingPlatforms'); if (!activeExport) progress.clear(); },
    onReady: manifest => {
      platformDetails.clear();
      singleManifestDetails = manifest?.config && Array.isArray(manifest.layers) && !Array.isArray(manifest.manifests)
        ? { layers: manifest.layers.length, sizeBytes: inspectBlobs(manifest).total }
        : undefined;
      buildDownload();
    },
    onError: (error) => {
      cancelInspection();
      showCommandStatus('failedPlatforms');
      if (!activeExport) {
        progress.info(error instanceof Error ? error.message : locale().waitingPlatforms);
      }
    },
    onReset: () => {
      needsReparse = false;
      if (!activeExport) browserDownload.textContent = messages().browser;
      cancelInspection();
      showCommandStatus('waitingPlatforms');
      if (!activeExport) {
        progress.clear();
        browserDownload.setAttribute('aria-disabled', 'true');
      }
    }
  });
  selection.init();
  shareButton.addEventListener('click', () => shareSelection({ tab: 'download', selection, button: shareButton, messages, flash }));
  selection.onPlatformChange(buildDownload);
  const batch = initBatch({ panel, locale, messages, flash, selectionStore, sharedBatchHash, singleBusy: () => !!activeExport });
  return { setLanguage: (message) => {
    batch.setLanguage(message === feature.messages.en);
    selection.setLanguage();
    if (commandState) showCommandStatus(commandState);
    browserDownload.textContent = activeExport ? message.stop : needsReparse ? message.reparse : message.browser;
    shareButton.textContent = message.share;
    progress.setLanguage(message === feature.messages.en ? 'en' : 'zh-CN');
    renderInspection();
  } };
  }
};
