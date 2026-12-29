const common = {
  'zh-CN': {
    heroTitle: '镜像拉取，更快一点',
    skipTools: '跳转到工具',
    pageTitle: 'DockerBoost · Docker 镜像加速站',
    home: 'DockerBoost 首页',
    switchLanguage: '切换语言，当前为简体中文',
    tools: 'Docker 操作',
    incompleteBatch: '请先为所有镜像选择可用架构，再复制全部命令。',
    sourceUnavailable: '镜像源不可用，请重新选择',
    sourceFailed: '镜像源列表加载失败，请重试',
    loadingPlatforms: '正在读取镜像架构…',
    failedPlatforms: '镜像架构查询失败',
    unsupportedPlatforms: '所选架构不可用，请重新选择',
    currentImage: '当前镜像',
    checkSource: '已匹配其他仓库的同名镜像，请核对来源',
    choosePlatform: '请选择目标架构',
    noPlatforms: '未找到可用架构',
    waitingPlatforms: '待获取'
  },
  en: {
    heroTitle: 'Pull images. Move faster.',
    skipTools: 'Skip to tools',
    pageTitle: 'DockerBoost · Docker toolkit',
    home: 'DockerBoost home',
    switchLanguage: 'Change language, currently English',
    tools: 'Docker tools',
    incompleteBatch: 'Choose an available platform for each image before copying all commands.',
    sourceUnavailable: 'Source unavailable, choose another',
    sourceFailed: 'Unable to load image sources. Try again.',
    loadingPlatforms: 'Loading image architectures…',
    failedPlatforms: 'Image architecture lookup failed',
    unsupportedPlatforms: 'Selected architecture unavailable; choose another',
    currentImage: 'Resolved image',
    checkSource: 'Matched the same name in another registry. Check the source.',
    choosePlatform: 'Choose a platform',
    noPlatforms: 'No architecture available',
    waitingPlatforms: 'Awaiting lookup'
  }
};

function setText(root, selector, value, html = false) {
  const node = root.querySelector(selector);
  if (node && value !== undefined) node[html ? 'innerHTML' : 'textContent'] = value;
}

function renderPanel(panel, message) {
  setText(panel, '.panel-kicker', message.kicker);
  setText(panel, '.panel-copy h2', message.title, true);
  setText(panel, '.panel-copy p', message.description, true);
  setText(panel, '.command-meta span', message.meta);
  panel.querySelectorAll('.copy-all').forEach((button) => {
    button.textContent = message.copy;
  });
  if (message.label) {
    setText(panel, '.image-fields label', `<span>${message.label}</span><span class="image-label-detail">${message.labelDetail || ''}</span>`, true);
  }
  setText(panel, '.source-fields label', message.source);
  setText(panel, '.architecture-fields label', message.architecture);
  setText(panel, '[data-action-button]', message.action);
  setText(panel, '.command-note', message.note, true);
}

export function createLanguage() {
  let saved;
  try { saved = localStorage.getItem('dockerboost-language') || localStorage.getItem('dockwave-language'); } catch { /* Language still works without persistent storage. */ }
  const detected = saved || (navigator.language.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en');
  let language = common[detected] ? detected : 'zh-CN';
  const picker = document.querySelector('.language-switch');
  const trigger = document.querySelector('.language-trigger');
  const options = document.querySelector('#language-options');
  const setOpen = (open) => {
    options.hidden = !open;
    trigger.setAttribute('aria-expanded', String(open));
  };
  const buttons = [...document.querySelectorAll('.language')];
  let registrations = [];
  const locale = () => common[language];
  const messages = (feature) => feature.messages[language];
  const applyLanguage = (nextLanguage) => {
    language = common[nextLanguage] ? nextLanguage : 'zh-CN';
    document.documentElement.lang = language;
    trigger.title = locale().switchLanguage;
    trigger.setAttribute('aria-label', trigger.title);
    document.title = locale().pageTitle;
    setText(document, '[data-i18n="heroTitle"]', locale().heroTitle);
    setText(document, '[data-i18n="skipTools"]', locale().skipTools);
    document.querySelector('[data-home-link]')?.setAttribute('aria-label', locale().home);
    document.querySelector('[role="tablist"]')?.setAttribute('aria-label', locale().tools);
    registrations.forEach(({ feature, tab, panel, instance }) => {
      const message = messages(feature);
      tab.lastChild.textContent = message.tab;
      renderPanel(panel, message);
      instance?.setLanguage?.(message);
    });
    buttons.forEach((button) => {
      const active = button.dataset.language === language;
      button.setAttribute('aria-pressed', String(active));
    });
    try { localStorage.setItem('dockerboost-language', language); } catch { /* Keep the current language for this page. */ }
  };
  const bind = (items) => {
    registrations = items;
    applyLanguage(language);
    trigger.addEventListener('click', () => setOpen(options.hidden));
    const dismissOutside = (event) => {
      if (!options.hidden && !picker.contains(event.target)) setOpen(false);
    };
    document.addEventListener('click', dismissOutside);
    document.addEventListener('focusin', dismissOutside);
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !options.hidden) {
        setOpen(false);
        trigger.focus();
      }
    });
    buttons.forEach((button) => button.addEventListener('click', () => {
      applyLanguage(button.dataset.language);
      setOpen(false);
      trigger.focus();
    }));
  };
  return { locale, messages, bind };
}
