(function (global) {
  function isDarkMode() {
    if (typeof utools !== 'undefined' && typeof utools.isDarkColors === 'function') {
      return utools.isDarkColors();
    }
    return !!(global.matchMedia && global.matchMedia('(prefers-color-scheme: dark)').matches);
  }

  function applyDarkMode() {
    if (isDarkMode()) {
      document.body.classList.add('dark-mode');
    } else {
      document.body.classList.remove('dark-mode');
    }
  }

  let darkModeMediaQuery = null;

  function initDarkMode() {
    teardownDarkMode();
    applyDarkMode();
    if (!global.matchMedia) return;
    darkModeMediaQuery = global.matchMedia('(prefers-color-scheme: dark)');
    darkModeMediaQuery.addEventListener('change', applyDarkMode);
  }

  function teardownDarkMode() {
    if (darkModeMediaQuery) {
      darkModeMediaQuery.removeEventListener('change', applyDarkMode);
      darkModeMediaQuery = null;
    }
  }

  // 顶层主 tab：.tab-buttons > .tab-button、.tab-container > .tab-content
  function initTabs() {
    document.querySelectorAll('.tab-buttons > .tab-button').forEach(button => {
      button.addEventListener('click', () => {
        document.querySelectorAll('.tab-buttons > .tab-button').forEach(btn => btn.classList.remove('active'));
        document.querySelectorAll('.tab-container > .tab-content').forEach(content => content.classList.remove('active'));

        button.classList.add('active');
        const tabId = button.getAttribute('data-tab');
        document.getElementById(tabId).classList.add('active');
      });
    });
  }

  // 切换到指定标签页
  function switchToTab(tabId) {
    document.querySelectorAll('.tab-buttons > .tab-button').forEach(btn => btn.classList.remove('active'));
    document.querySelectorAll('.tab-container > .tab-content').forEach(content => content.classList.remove('active'));

    document.querySelector(`.tab-buttons > .tab-button[data-tab="${tabId}"]`).classList.add('active');
    document.getElementById(tabId).classList.add('active');
  }

  // 显示加载提示（挂在传入容器上，各页面独立）
  function showLoading(container, message = '正在加载...') {
    if (!container) return null;
    removeLoading(container);
    const loadingDiv = document.createElement('div');
    loadingDiv.className = 'alert alert-warning loading-active js-loading';
    const spinner = document.createElement('div');
    spinner.className = 'loading';
    loadingDiv.appendChild(spinner);
    loadingDiv.appendChild(document.createTextNode(` ${message}`));
    container.appendChild(loadingDiv);
    return loadingDiv;
  }

  // 移除加载提示；传 container 只清该容器，否则清全部
  function removeLoading(container) {
    const root = container || document;
    root.querySelectorAll('.js-loading').forEach(el => el.remove());
    if (!container) {
      const legacy = document.getElementById('loading');
      if (legacy) legacy.remove();
    }
  }

  // 显示错误信息
  function showError(container, message, duration = 3000) {
    const errorDiv = document.createElement('div');
    errorDiv.className = 'alert alert-danger';
    const strong = document.createElement('strong');
    strong.textContent = '错误：';
    errorDiv.appendChild(strong);
    errorDiv.appendChild(document.createTextNode(String(message || '')));
    container.appendChild(errorDiv);

    if (duration > 0) {
      setTimeout(() => {
        errorDiv.remove();
      }, duration);
    }

    return errorDiv;
  }

  // 显示 Toast 消息
  function showToast(message, duration = 1500) {
    const toast = document.createElement('div');
    toast.className = 'toast';
    toast.textContent = message;
    document.body.appendChild(toast);

    setTimeout(() => toast.classList.add('show'), 10);

    setTimeout(() => {
      toast.classList.remove('show');
      setTimeout(() => toast.remove(), 300);
    }, duration);
  }

  function escapeHtml(value) {
    return String(value)
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#039;');
  }

  // 取不到指纹时这里放的是说明文案，只对真正的十六进制做格式化
  function isHexDigest(value) {
    return typeof value === 'string' && /^[0-9a-f:]+$/i.test(value) && value.replace(/:/g, '').length % 2 === 0;
  }

  function formatHash(hash) {
    if (!isHexDigest(hash)) return hash;
    const cleanHash = hash.replace(/:/g, '');
    return cleanHash.match(/.{1,2}/g).join(':').toUpperCase();
  }

  function setBusy(button, busy) {
    if (!button) return;
    button.classList.toggle('is-busy', !!busy);
    button.disabled = !!busy;
  }

  function runBusy(button, task) {
    const buttons = (Array.isArray(button) ? button : [button]).filter(Boolean);
    buttons.forEach(btn => setBusy(btn, true));
    // 等两帧再执行 task，让 is-busy 转圈先画上
    return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      .then(task)
      .finally(() => buttons.forEach(btn => setBusy(btn, false)));
  }

  global.AndroBoxUI = {
    isDarkMode,
    applyDarkMode,
    initDarkMode,
    teardownDarkMode,
    initTabs,
    switchToTab,
    showLoading,
    removeLoading,
    showError,
    showToast,
    escapeHtml,
    isHexDigest,
    formatHash,
    setBusy,
    runBusy
  };
})(window);
