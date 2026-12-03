// 全局 services 变量
let services;

// 页面加载后初始化功能
document.addEventListener('DOMContentLoaded', () => {
  init().catch(error => console.error('初始化失败:', error));
});

async function init() {
  // 获取 services 对象
  services = window.services;

  // 初始化深色模式
  services.initDarkMode();
  // 初始化标签页
  services.initTabs();
  // 更新标签页图标
  updateTabIcons();

  // loadConfig 先完成；loadEnvPath 与首屏并行；checkAdbStatus / startDeviceMonitor 等 pathReady
  await services.loadConfig();
  const pathReady = services.loadEnvPath().catch(error => {
    console.error('加载 PATH 失败:', error);
  });

  services.setPlaceholdersByPlatform();
  services.updateYadbStatus = updateYadbStatus;
  services.refreshWirelessPanel = refreshWirelessPanel;

  await initPaths();
  initDropZones();
  initInstallOptions();
  initIconObservers();
  initButtonBlur();
  initPairModal();
  initDeleteModal();
  ensureWirelessListDelegation();
  // 必须在注册 onPluginEnter 之前挂起，否则冷启动的安装指令会先于设备列表执行
  services.beginDeviceStartup();
  bindEvents();
  watchWirelessTab();
  initPhoneClipboardField();
  initPhoneToolTabs();
  services.mountFileManager();

  // 首帧后：pathReady → 设备监听、ADB 状态、设备列表、YADB
  requestAnimationFrame(() => {
    pathReady.finally(() => {
      services.startDeviceMonitor();
      services.checkAdbStatus();
      Promise.resolve(services.refreshDeviceList())
        .catch(error => console.error('加载设备列表失败:', error))
        .finally(() => {
          services.finishDeviceStartup();
          updateYadbStatus();
        });
    });
  });
}

// 初始化图标观察器（监听暗黑模式变化和标签页切换）
let tabIconObserver = null;
let tabIconClickHandler = null;

function initIconObservers() {
  teardownIconObservers();

  const body = document.body;
  tabIconObserver = new MutationObserver(mutations => {
    mutations.forEach(mutation => {
      if (mutation.attributeName === 'class') {
        updateTabIcons();
      }
    });
  });
  tabIconObserver.observe(body, {attributes: true});

  const tabContainer = document.querySelector('.tab-buttons');
  if (tabContainer) {
    tabIconClickHandler = (e) => {
      const button = e.target.closest('.tab-button');
      if (button) {
        setTimeout(updateTabIcons, 0);
      }
    };
    tabContainer.addEventListener('click', tabIconClickHandler);
  }
}

function teardownIconObservers() {
  if (tabIconObserver) {
    tabIconObserver.disconnect();
    tabIconObserver = null;
  }
  const tabContainer = document.querySelector('.tab-buttons');
  if (tabContainer && tabIconClickHandler) {
    tabContainer.removeEventListener('click', tabIconClickHandler);
    tabIconClickHandler = null;
  }
}

function teardownUiListeners() {
  teardownIconObservers();
  if (services && typeof services.teardownDarkMode === 'function') {
    services.teardownDarkMode();
  }
}

// 更新标签页图标
function updateTabIcons() {
  const blank = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  document.querySelectorAll('.tab-button').forEach(button => {
    const icon = button.querySelector('.tab-icon');
    if (!icon) return;
    const iconStyle = button.classList.contains('active') ? 'fill' : 'line';
    const url = `../res/img/${icon.dataset.iconName}-${iconStyle}-light.svg`;
    icon.style.setProperty('--tab-icon', `url("${url}")`);
    if (icon.getAttribute('src') !== blank) icon.setAttribute('src', blank);
  });
}

// 初始化安装选项点击区域
function initInstallOptions() {
  // 获取所有安装选项容器
  const optionContainers = document.querySelectorAll('#install-apk .form-check-inline');

  // 为每个容器添加点击事件
  optionContainers.forEach(container => {
    container.addEventListener('click', function (e) {
      // 获取容器内的复选框
      const checkbox = this.querySelector('input[type="checkbox"]');

      // 如果点击的是复选框本身，不需要额外处理（交给原生处理）
      if (e.target === checkbox) {
        return;
      }

      // 切换复选框的选中状态
      checkbox.checked = !checkbox.checked;

      // 触发原生的change事件（如果需要）
      const event = new Event('change', {bubbles: true});
      checkbox.dispatchEvent(event);
    });
  });
}

async function initPaths() {
  const config = await services.loadConfig();
  if (config.adbPath) {
    document.getElementById('adb-path').value = config.adbPath;
  }
}

function escapeHtml(value) {
  return services.escapeHtml(value);
}

let yadbStatusSeq = 0;
let lastYadbCheckedDeviceId = null;

function formatYadbVersion(version) {
  if (!version) return '';
  return String(version).startsWith('v') ? String(version) : `v${version}`;
}

function renderYadbInstalledStatus(statusElement, status) {
  statusElement.textContent = '';
  const strong = document.createElement('strong');
  strong.textContent = 'YADB 已安装！';
  statusElement.appendChild(strong);
  const parts = [];
  if (status.version) parts.push(`版本：${formatYadbVersion(status.version)}`);
  parts.push(`路径：${status.path}`);
  if (status.outdated && status.targetVersion) parts.push(`可更新到 ${formatYadbVersion(status.targetVersion)}`);
  statusElement.appendChild(document.createTextNode(` ${parts.join('；')}`));
  statusElement.className = 'alert alert-success';
}

async function updateYadbStatus() {
  const statusElement = document.getElementById('yadb-status');
  const installButton = document.getElementById('install-yadb');
  const removeButton = document.getElementById('remove-yadb');
  const deviceId = services.getSelectedDeviceId();
  const seq = ++yadbStatusSeq;

  if (!deviceId) {
    lastYadbCheckedDeviceId = null;
    statusElement.textContent = '没有找到已连接的设备。';
    statusElement.className = 'alert alert-warning';
    installButton.textContent = '安装';
    installButton.disabled = false;
    removeButton.disabled = true;
    updateClipboardSyncUI({ready: false, reason: 'no-device'});
    return;
  }

  // 换设备时才进入「正在检测」；同设备复检保持当前文案直到结果返回
  const deviceChanged = deviceId !== lastYadbCheckedDeviceId;
  if (deviceChanged) {
    statusElement.textContent = '正在检测 YADB...';
    statusElement.className = 'alert alert-warning';
    updateClipboardSyncUI({ready: false, reason: 'checking'});
  }

  try {
    const status = await services.checkYadb(deviceId);
    if (seq !== yadbStatusSeq) return;
    lastYadbCheckedDeviceId = deviceId;
    if (!status.exists) {
      statusElement.textContent = '当前设备未安装 YADB。';
      statusElement.className = 'alert alert-warning';
      installButton.textContent = '安装';
      removeButton.disabled = true;
      updateClipboardSyncUI({ready: false, reason: 'missing'});
    } else {
      renderYadbInstalledStatus(statusElement, status);
      installButton.textContent = status.outdated ? '更新' : '重装';
      removeButton.disabled = false;
      updateClipboardSyncUI({ready: true});
    }
    installButton.disabled = false;
  } catch (error) {
    if (seq !== yadbStatusSeq) return;
    lastYadbCheckedDeviceId = deviceId;
    statusElement.textContent = `YADB 检测失败：${error.details || error.message}`;
    statusElement.className = 'alert alert-danger';
    installButton.textContent = '安装';
    installButton.disabled = false;
    removeButton.disabled = true;
    updateClipboardSyncUI({ready: false, reason: 'missing'});
  }
}

function updateClipboardSyncUI({ready, reason} = {}) {
  const controls = document.getElementById('clipboard-sync-controls');
  const hint = document.getElementById('clipboard-sync-hint');
  if (!controls || !hint) return;

  controls.hidden = !ready;
  hint.hidden = ready;

  if (ready) {
    fitClipboardField(document.getElementById('phone-clipboard-text'));
    const result = document.getElementById('phone-clipboard-result');
    if (result && !result.hidden) fitClipboardField(result);
    return;
  }

  resetPhoneClipboardPreview();

  if (reason === 'no-device') {
    hint.textContent = '没有找到已连接的设备。';
  } else if (reason === 'checking') {
    hint.textContent = '正在检测 YADB...';
  } else {
    hint.textContent = '当前设备未安装 YADB，请先到设置页安装。';
  }
}

let pairModalContext = null;
let deleteModalContext = null;

function isPairModalOpen() {
  const modal = document.getElementById('wireless-pair-modal');
  return modal && !modal.hidden;
}

function isDeleteModalOpen() {
  const modal = document.getElementById('wireless-delete-modal');
  return modal && !modal.hidden;
}

function isWirelessModalOpen() {
  return isPairModalOpen() || isDeleteModalOpen();
}

function openPairModal(context) {
  pairModalContext = context || {};
  const modal = document.getElementById('wireless-pair-modal');
  const input = document.getElementById('wireless-pair-code');
  const confirm = document.getElementById('wireless-pair-confirm');
  input.value = '';
  confirm.disabled = true;
  modal.hidden = false;
  requestAnimationFrame(() => input.focus());
}

function closePairModal() {
  const modal = document.getElementById('wireless-pair-modal');
  if (modal) modal.hidden = true;
  pairModalContext = null;
  const input = document.getElementById('wireless-pair-code');
  if (input) input.value = '';
}

function needsPairingDialog(error, mode) {
  if (mode === 'adb-wifi') return false;
  const text = `${error && error.details || ''} ${error && error.message || ''}`;
  // 与 formatAdbError 短文案对齐；连接被拒绝/网络类不弹配对窗
  return /连接失败|设备未授权|未授权|failed to connect|unable to connect|failed to authenticate|unauthorized/i.test(text);
}

function pairContextFromItem(item) {
  return {
    endpoint: item.dataset.endpoint,
    serial: item.dataset.serial || null,
    name: item.querySelector('strong') && item.querySelector('strong').textContent
  };
}

function initPairModal() {
  const modal = document.getElementById('wireless-pair-modal');
  if (!modal) return;
  const input = document.getElementById('wireless-pair-code');
  const confirm = document.getElementById('wireless-pair-confirm');
  input.addEventListener('input', () => {
    input.value = input.value.replace(/\D/g, '').slice(0, 6);
    confirm.disabled = !/^\d{6}$/.test(input.value);
  });
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !confirm.disabled) confirm.click();
    if (event.key === 'Escape') closePairModal();
  });
  document.getElementById('wireless-pair-cancel').addEventListener('click', closePairModal);
  modal.querySelector('[data-pair-dismiss]').addEventListener('click', closePairModal);
  confirm.addEventListener('click', () => {
    if (!pairModalContext || !/^\d{6}$/.test(input.value)) return;
    runBusy(confirm, async () => {
      try {
        const result = await services.pairWirelessWithCode(
          input.value,
          pairModalContext.endpoint,
          pairModalContext.serial
        );
        closePairModal();
        services.showToast(`已连接 ${result.endpoint}`);
        services.refreshDeviceList(result.endpoint);
        refreshWirelessPanel({discover: true});
      } catch (error) {
        services.showToast(`配对失败：${error.details || error.message}`);
      }
    });
  });
}

function copyYadbRepoLink() {
  const link = document.getElementById('yadb-repo-link');
  const text = link ? (link.getAttribute('data-repo') || link.textContent.trim()) : '';
  if (!text) return;
  let copied = false;
  if (typeof utools !== 'undefined' && typeof utools.copyText === 'function') {
    copied = utools.copyText(text) !== false;
  }
  if (!copied) {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.left = '-9999px';
    document.body.appendChild(area);
    area.select();
    try {
      copied = document.execCommand('copy');
    } catch (error) {
      copied = false;
    }
    area.remove();
  }
  services.showToast(copied ? '已复制' : '复制失败');
}

function fillYadbDownloadVersion() {
  const version = services.YADB_VERSION;
  document.querySelectorAll('[data-yadb-version]').forEach(node => {
    node.textContent = version;
  });
}

function confirmYadbDownload() {
  fillYadbDownloadVersion();
  const modal = document.getElementById('yadb-download-modal');
  const confirm = document.getElementById('yadb-download-confirm');
  const cancel = document.getElementById('yadb-download-cancel');
  const dismiss = modal.querySelector('[data-yadb-dismiss]');
  return new Promise((resolve) => {
    const finish = (ok) => {
      modal.hidden = true;
      confirm.removeEventListener('click', onConfirm);
      cancel.removeEventListener('click', onCancel);
      dismiss.removeEventListener('click', onCancel);
      document.removeEventListener('keydown', onKey);
      resolve(ok);
    };
    const onConfirm = () => finish(true);
    const onCancel = () => finish(false);
    const onKey = (event) => {
      if (event.key === 'Escape') onCancel();
    };
    confirm.addEventListener('click', onConfirm);
    cancel.addEventListener('click', onCancel);
    dismiss.addEventListener('click', onCancel);
    document.addEventListener('keydown', onKey);
    modal.hidden = false;
  });
}

function deleteModalCopy(item) {
  const name = (item.querySelector('strong') && item.querySelector('strong').textContent) || item.dataset.endpoint;
  const kind = item.dataset.mode === 'adb-wifi' ? 'ADB Wi-Fi' : '无线调试';
  const connected = item.classList.contains('wireless-state-connected');
  const disconnectHint = connected ? '将先断开这一路连接，再从列表中移除。' : '将从列表中移除。';
  const extra = item.dataset.mode === 'adb-wifi'
    ? '之后需要 USB 连上再点启用。'
    : '手机上的配对仍然有效，之后扫描到可再连。';
  return {
    title: `删除${kind}`,
    message: `${disconnectHint}${extra}设备：${name}`
  };
}

function openDeleteModal(item) {
  if (!item) return;
  deleteModalContext = {
    key: item.dataset.key,
    adbId: item.dataset.adbId || '',
    endpoint: item.dataset.endpoint || '',
    serial: item.dataset.serial || '',
    mode: item.dataset.mode || ''
  };
  const copy = deleteModalCopy(item);
  document.getElementById('wireless-delete-title').textContent = copy.title;
  document.getElementById('wireless-delete-message').textContent = copy.message;
  document.getElementById('wireless-delete-modal').hidden = false;
  requestAnimationFrame(() => {
    const cancelBtn = document.getElementById('wireless-delete-cancel');
    if (cancelBtn) cancelBtn.focus();
  });
}

function closeDeleteModal() {
  const modal = document.getElementById('wireless-delete-modal');
  if (modal) modal.hidden = true;
  deleteModalContext = null;
}

async function deleteWirelessDevice(context) {
  await services.disconnectWirelessDevice(context.adbId || context.endpoint, {
    adbId: context.adbId || '',
    endpoint: context.endpoint || '',
    serial: context.serial || '',
    mode: context.mode || ''
  });
  await services.forgetWirelessDevice(context.key);
  await services.refreshDeviceList();
}

function initDeleteModal() {
  const modal = document.getElementById('wireless-delete-modal');
  if (!modal) return;
  const confirm = document.getElementById('wireless-delete-confirm');
  document.getElementById('wireless-delete-cancel').addEventListener('click', closeDeleteModal);
  modal.querySelector('[data-delete-dismiss]').addEventListener('click', closeDeleteModal);
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && isDeleteModalOpen()) closeDeleteModal();
  });
  confirm.addEventListener('click', () => {
    if (!deleteModalContext) return;
    const context = deleteModalContext;
    runBusy(confirm, async () => {
      try {
        await deleteWirelessDevice(context);
        closeDeleteModal();
        services.showToast('已删除');
      } catch (error) {
        services.showToast(`删除失败：${error.details || error.message}`);
      } finally {
        await refreshWirelessPanel({discover: true});
      }
    });
  });
}

function renderWirelessDevice(device) {
  const tags = [];
  tags.push(device.remembered ? '历史设备' : '扫描发现');
  tags.push(device.mode === 'adb-wifi' ? 'ADB Wi-Fi' : '无线调试');

  const actions = [];
  if (device.state === 'connected') {
    actions.push('<button class="btn btn-primary wireless-item-disconnect">断开</button>');
  } else {
    actions.push('<button class="btn btn-primary wireless-item-connect">连接</button>');
  }
  if (device.remembered) {
    actions.push('<button class="btn btn-danger wireless-item-delete">删除</button>');
  }

  const endpointText = escapeHtml(device.displayId || device.endpoint);

  return `
    <div class="remembered-device wireless-state-${device.state}"
         data-key="${escapeHtml(device.key)}"
         data-endpoint="${escapeHtml(device.endpoint)}"
         data-adb-id="${escapeHtml(device.adbId || device.endpoint)}"
         data-serial="${escapeHtml(device.serial || '')}"
         data-mode="${escapeHtml(device.mode || 'wireless-debug')}">
      <div class="remembered-device-meta">
        <div class="wireless-device-header">
          <strong>${escapeHtml(device.title)}</strong>
          <span class="wireless-device-tag">${escapeHtml(tags.join(' · '))}</span>
        </div>
        <small data-tip="${endpointText}" data-tip-select>${endpointText}</small>
      </div>
      <div class="remembered-device-actions">${actions.join('')}</div>
    </div>
  `;
}

async function refreshWirelessDeviceList(options = {}) {
  const container = document.getElementById('wireless-device-list');
  const discover = options.discover !== false;
  const {available, items} = await services.getWirelessDeviceList({discover});
  const fingerprint = buildWirelessListFingerprint(items, available);

  if (!discover && fingerprint === lastWirelessListFingerprint && container.dataset.bound === '1') {
    return;
  }
  lastWirelessListFingerprint = fingerprint;

  if (items.length === 0) {
    container.innerHTML = available
      ? '<div class="alert alert-warning">未发现无线调试设备。Android 11 及以上请打开无线调试；更早的系统请用下方 ADB Wi-Fi。</div>'
      : '<div class="alert alert-warning">当前 ADB 版本不支持扫描，请用下方 ADB Wi-Fi。</div>';
    container.dataset.bound = '1';
    return;
  }

  container.innerHTML = items.map(renderWirelessDevice).join('');
  container.dataset.bound = '1';
}

function buildWirelessListFingerprint(items, available) {
  return `${available ? 1 : 0}|` + items.map(item => [
    item.key,
    item.endpoint,
    item.adbId || '',
    item.serial || '',
    item.mode || '',
    item.state,
    item.remembered ? 1 : 0,
    item.title || '',
    item.displayId || ''
  ].join('~')).join('|');
}

function ensureWirelessListDelegation() {
  const container = document.getElementById('wireless-device-list');
  if (!container || container.dataset.delegated === '1') return;
  container.dataset.delegated = '1';

  container.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button) return;
    const item = button.closest('.remembered-device');
    if (!item) return;

    if (button.classList.contains('wireless-item-connect')) {
      const endpoint = item.dataset.endpoint;
      runBusy(button, async () => {
        try {
          await services.connectWirelessDevice(endpoint, {
            mode: item.dataset.mode,
            serial: item.dataset.serial || null,
            name: item.querySelector('strong') && item.querySelector('strong').textContent
          });
          services.showToast(`已连接 ${endpoint}`);
          services.refreshDeviceList(endpoint);
        } catch (error) {
          if (needsPairingDialog(error, item.dataset.mode)) {
            openPairModal(pairContextFromItem(item));
          } else {
            services.showToast(`连接失败：${error.details || error.message}`);
          }
        } finally {
          refreshWirelessPanel({discover: true});
        }
      });
      return;
    }

    if (button.classList.contains('wireless-item-disconnect')) {
      runBusy(button, async () => {
        try {
          await services.disconnectWirelessDevice(item.dataset.adbId || item.dataset.endpoint, {
            adbId: item.dataset.adbId || '',
            endpoint: item.dataset.endpoint || '',
            serial: item.dataset.serial || '',
            mode: item.dataset.mode || ''
          });
          services.showToast('已断开');
          services.refreshDeviceList();
        } catch (error) {
          services.showToast(`断开失败：${error.details || error.message}`);
        } finally {
          refreshWirelessPanel({discover: true});
        }
      });
      return;
    }

    if (button.classList.contains('wireless-item-delete')) {
      openDeleteModal(item);
    }
  });
}

// Bootstrap :focus 光晕会留在点过的按钮上；click/mouseup 时 blur
function initButtonBlur() {
  document.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (button) button.blur();
  });
  document.addEventListener('mouseup', () => {
    const activeEl = document.activeElement;
    if (activeEl && activeEl.tagName === 'BUTTON') {
      activeEl.blur();
    }
  });
}

function runBusy(button, task) {
  return services.runBusy(button, task);
}

function bindExecutablePicker(buttonId, inputId, title) {
  document.getElementById(buttonId).addEventListener('click', () => {
    const input = document.getElementById(inputId);
    // Windows 上可执行文件带 .exe，其余平台没有后缀，只能放开全部类型
    const filters = services.getPlatform() === 'win32'
      ? [{name: '可执行文件', extensions: ['exe']}, {name: '全部文件', extensions: ['*']}]
      : [{name: '全部文件', extensions: ['*']}];
    const result = utools.showOpenDialog({
      title,
      defaultPath: input.value || undefined,
      filters,
      properties: ['openFile', 'showHiddenFiles']
    });
    if (result && result[0]) {
      input.value = result[0];
      if (inputId === 'adb-path') persistAdbPath();
    }
  });
}

function persistAdbPath() {
  const input = document.getElementById('adb-path');
  if (!input) return Promise.resolve();
  const next = input.value.trim();
  input.value = next;
  return services.loadConfig().then(async config => {
    const previous = String(config.adbPath || '').trim();
    if (previous === next && !Object.prototype.hasOwnProperty.call(config, 'screenshotDir')) return;
    if (next) config.adbPath = next;
    else delete config.adbPath;
    delete config.screenshotDir;
    await services.saveConfig(config);
    if (typeof services.stopDeviceMonitor === 'function') services.stopDeviceMonitor();
    if (typeof services.startDeviceMonitor === 'function') services.startDeviceMonitor();
    await services.checkAdbStatus();
    if (typeof services.refreshDeviceList === 'function') {
      await services.refreshDeviceList();
    }
  }).catch(error => {
    console.error('保存 ADB 路径失败:', error);
    services.showToast('保存 ADB 路径失败');
  });
}

function refreshWirelessPanel(options = {}) {
  ensureWirelessListDelegation();
  return refreshWirelessDeviceList(options).catch(error => {
    services.showToast(`刷新失败：${error.details || error.message}`);
  });
}

const WIRELESS_POLL_MS = 5000;
let wirelessPollTimer = null;
let pluginVisible = true;
let lastWirelessListFingerprint = '';

function isWirelessTabActive() {
  const settings = document.getElementById('settings');
  return Boolean(settings && settings.classList.contains('active'));
}

function isWirelessVisible() {
  return pluginVisible && !document.hidden && isWirelessTabActive();
}

function startWirelessPolling() {
  stopWirelessPolling();
  if (!isWirelessVisible()) return;
  // 进入 Tab 先扫一次；之后轮询只跟 ADB 会话，降低 mdns 频率
  refreshWirelessPanel({discover: true});
  wirelessPollTimer = setInterval(() => {
    if (!isWirelessVisible()) {
      stopWirelessPolling();
      return;
    }
    if (document.querySelector('#wireless .is-busy')) return;
    if (isWirelessModalOpen()) return;
    refreshWirelessPanel({discover: false});
  }, WIRELESS_POLL_MS);
}

function stopWirelessPolling() {
  if (!wirelessPollTimer) return;
  clearInterval(wirelessPollTimer);
  wirelessPollTimer = null;
}

function watchWirelessTab() {
  document.querySelectorAll('.tab-button').forEach(button => {
    button.addEventListener('click', () => {
      if (button.getAttribute('data-tab') === 'settings') startWirelessPolling();
      else stopWirelessPolling();
    });
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopWirelessPolling();
    else startWirelessPolling();
  });
  if (typeof utools.onPluginOut === 'function') {
    utools.onPluginOut(() => {
      pluginVisible = false;
      stopWirelessPolling();
      teardownUiListeners();
      if (services && typeof services.stopDeviceMonitor === 'function') {
        services.stopDeviceMonitor();
      }
    });
  }
  if (isWirelessVisible()) startWirelessPolling();
}

function clearTip(element) {
  if (!element) return;
  element.textContent = '';
  element.removeAttribute('data-tip');
  element.removeAttribute('data-tip-select');
  element.removeAttribute('data-path');
  element.removeAttribute('title');
}

const SHOW_IN_FOLDER_LABEL = '打开位置';

function resetSaveOffer(saveButton) {
  if (!saveButton) return;
  saveButton.hidden = false;
  saveButton.textContent = '保存';
  saveButton.removeAttribute('data-path');
}

function showSavedPath(saveButton, localPath) {
  if (!saveButton) return;
  saveButton.hidden = false;
  saveButton.textContent = SHOW_IN_FOLDER_LABEL;
  saveButton.setAttribute('data-path', localPath);
}

async function openSavedPath(pathButton) {
  const filePath = pathButton && pathButton.getAttribute('data-path');
  if (!filePath) return;
  let exists = true;
  try {
    if (typeof services.pathExists === 'function') exists = await services.pathExists(filePath);
  } catch (error) {
    exists = false;
  }
  if (!exists) {
    resetSaveOffer(pathButton);
    services.showToast('文件不存在');
    return;
  }
  if (typeof utools === 'undefined' || typeof utools.shellShowItemInFolder !== 'function') {
    services.showToast('当前环境无法打开文件位置');
    return;
  }
  utools.shellShowItemInFolder(filePath);
}

function resetCopyButton(button) {
  if (!button) return;
  button.textContent = '复制';
  button.classList.remove('btn-success');
  button.classList.add('btn-primary');
}

function markCopiedButton(button) {
  if (!button) return;
  button.textContent = '已复制';
  button.classList.remove('btn-primary');
  button.classList.add('btn-success');
}

// 初始化文件拖放功能
function initDropZones() {
  services.initDropZone('install-drop-zone', (apkPath) => {
    prepareSelectedApk('install', apkPath);
    services.installApk(apkPath, document.getElementById('reinstall-apk-btn') || document.getElementById('select-install-apk'));
  });

  services.initDropZone('analyze-drop-zone', (apkPath) => {
    prepareSelectedApk('analyze', apkPath);
    services.analyzeApk(apkPath, document.getElementById('reanalyze-apk-btn') || document.getElementById('select-analyze-apk'));
  });
}

function prepareSelectedApk(kind, apkPath) {
  const filename = apkPath.split(/[\\/]/).pop();
  if (kind === 'install') {
    document.getElementById('selected-install-file').textContent = '已选择：' + filename;
    const reinstallBtn = document.getElementById('reinstall-apk-btn');
    if (reinstallBtn) {
      reinstallBtn.disabled = false;
      reinstallBtn.dataset.apkPath = apkPath;
      reinstallBtn.style.display = '';
    }
    return;
  }
  document.getElementById('selected-analyze-file').textContent = '已选择：' + filename;
  const reanalyzeBtn = document.getElementById('reanalyze-apk-btn');
  if (reanalyzeBtn) {
    reanalyzeBtn.disabled = false;
    reanalyzeBtn.dataset.apkPath = apkPath;
    reanalyzeBtn.style.display = '';
  }
}

function fitClipboardField(field) {
  if (!field || field.getClientRects().length === 0) return;
  field.style.overflowY = 'hidden';
  field.style.height = 'auto';
  const max = parseFloat(getComputedStyle(field).maxHeight);
  const border = field.offsetHeight - field.clientHeight;
  const next = field.scrollHeight + border;
  if (Number.isFinite(max) && next > max) {
    field.style.height = `${max}px`;
    field.style.overflowY = 'auto';
    return;
  }
  field.style.height = `${next}px`;
  field.style.overflowY = 'hidden';
}

function initPhoneClipboardField() {
  const input = document.getElementById('phone-clipboard-text');
  if (!input) return;
  const maxLength = services.PHONE_TEXT_MAX_LENGTH || 2000;
  input.maxLength = maxLength;
  input.placeholder = `最多 ${maxLength} 字`;
  input.addEventListener('input', () => {
    fitClipboardField(input);
    syncClearPhoneClipboardButton();
  });
  const result = document.getElementById('phone-clipboard-result');
  if (result) {
    result.addEventListener('input', () => {
      fitClipboardField(result);
      resetCopyButton(document.getElementById('copy-phone-clipboard'));
    });
  }
  fitClipboardField(input);
  syncClearPhoneClipboardButton();
}

function syncClearPhoneClipboardButton() {
  const input = document.getElementById('phone-clipboard-text');
  const button = document.getElementById('clear-phone-clipboard');
  if (!button) return;
  button.disabled = !(input && input.value.length > 0);
}

function switchPhoneToolTab(phoneTab) {
  const root = document.getElementById('phone-tools');
  if (!root || !phoneTab) return;
  const buttons = root.querySelectorAll('.sub-tab-button');
  const panels = root.querySelectorAll('.sub-tab-content');
  let matched = false;
  buttons.forEach(button => {
    const active = button.getAttribute('data-phone-tab') === phoneTab;
    button.classList.toggle('active', active);
    if (active) matched = true;
  });
  if (!matched) return;
  panels.forEach(panel => {
    panel.classList.toggle('active', panel.id === `phone-tool-${phoneTab}`);
  });
}

function initPhoneToolTabs() {
  const root = document.getElementById('phone-tools');
  if (!root) return;
  root.querySelectorAll('.sub-tab-button').forEach(button => {
    button.addEventListener('click', () => {
      switchPhoneToolTab(button.getAttribute('data-phone-tab'));
    });
  });
}

function enterFeature(tabId, action) {
  services.switchToTab(tabId);
  updateTabIcons();
  return typeof action === 'function' ? action() : action;
}

function enterInstallApk(apkPath) {
  prepareSelectedApk('install', apkPath);
  return enterFeature('install-apk', () =>
    services.installApk(apkPath, document.getElementById('select-install-apk'))
  );
}

function enterPhoneTools(action, phoneTab) {
  services.switchToTab('phone-tools');
  if (phoneTab) switchPhoneToolTab(phoneTab);
  updateTabIcons();
  return typeof action === 'function' ? action() : action;
}

function hidePluginWindow() {
  if (typeof utools !== 'undefined' && typeof utools.hideMainWindow === 'function') {
    utools.hideMainWindow(true);
  }
}

function showPluginWindow() {
  if (typeof utools !== 'undefined' && typeof utools.showMainWindow === 'function') {
    utools.showMainWindow();
  }
}

function closePluginWindow() {
  if (typeof utools !== 'undefined' && typeof utools.outPlugin === 'function') {
    utools.outPlugin();
    return;
  }
  hidePluginWindow();
}

// 这些指令已设 mainHide。这里再藏一次，避免偶发闪一下。
// 成功发一条短通知后退出；失败再打开窗口，让失败提示看得见。
function enterQuietly(action, doneMessage) {
  hidePluginWindow();
  return Promise.resolve()
    .then(action)
    .then(ok => {
      if (!ok) {
        showPluginWindow();
        pluginVisible = true;
        resumeRecordingAfterEnter();
        return;
      }
      if (typeof utools !== 'undefined' && typeof utools.showNotification === 'function') {
        utools.showNotification(doneMessage);
      }
      closePluginWindow();
    })
    .catch(error => {
      services.showToast(error.details || error.message || '操作失败');
      showPluginWindow();
      pluginVisible = true;
      resumeRecordingAfterEnter();
    });
}

function enterPhoneTextQuietly(action, doneMessage) {
  return enterQuietly(() => enterPhoneTools(action, 'clipboard'), doneMessage);
}

function bindEvents() {
  // 处理安装 APK 文件选择
  document.getElementById('select-install-apk').addEventListener('click', function () {
    const result = utools.showOpenDialog({
      title: '选择 APK 文件',
      filters: [{name: 'APK 文件', extensions: ['apk', 'apks', 'apkm', 'xapk']}],
      properties: ['openFile']
    });

    if (result && result.length > 0) {
      const apkPath = result[0];
      prepareSelectedApk('install', apkPath);
      services.installApk(apkPath, document.getElementById('select-install-apk'));
    }
  });

  // 重新安装 APK 按钮逻辑
  document.getElementById('reinstall-apk-btn').addEventListener('click', function () {
    const apkPath = this.dataset.apkPath;
    if (!apkPath) return;
    services.installApk(apkPath, this);
  });

  // 处理分析 APK 文件选择
  document.getElementById('select-analyze-apk').addEventListener('click', function () {
    const result = utools.showOpenDialog({
      title: '选择 APK 文件',
      filters: [{name: 'APK 文件', extensions: ['apk', 'apks', 'apkm', 'xapk']}],
      properties: ['openFile']
    });

    if (result && result.length > 0) {
      const apkPath = result[0];
      prepareSelectedApk('analyze', apkPath);
      services.analyzeApk(apkPath, document.getElementById('select-analyze-apk'));
    }
  });

  // 重新分析 APK 按钮逻辑
  document.getElementById('reanalyze-apk-btn').addEventListener('click', function () {
    const apkPath = this.dataset.apkPath;
    if (!apkPath) return;
    services.analyzeApk(apkPath, this);
  });

  document.getElementById('send-to-phone').addEventListener('click', function () {
    runSendToPhone();
  });

  document.getElementById('send-and-paste').addEventListener('click', function () {
    runSendAndPaste();
  });

  document.getElementById('clear-phone-clipboard').addEventListener('click', function () {
    const input = document.getElementById('phone-clipboard-text');
    if (!input || !input.value) return;
    input.value = '';
    fitClipboardField(input);
    syncClearPhoneClipboardButton();
    input.focus();
  });

  document.getElementById('phone-clipboard').addEventListener('click', function () {
    runCopyFromPhone();
  });

  document.getElementById('copy-phone-clipboard').addEventListener('click', function () {
    copyPhoneClipboardText();
  });

  document.getElementById('scan-wireless-devices').addEventListener('click', function () {
    runBusy(this, () => refreshWirelessPanel({discover: true}));
  });

  document.getElementById('adb-screenshot').addEventListener('click', function () {
    runAdbScreenshot();
  });

  document.getElementById('screenshot-copy').addEventListener('click', function () {
    copyScreenshotImage();
  });

  document.getElementById('screenshot-save').addEventListener('click', function () {
    if (this.getAttribute('data-path')) openSavedPath(this);
    else saveScreenshotImage();
  });

  document.getElementById('screen-record').addEventListener('click', function () {
    toggleScreenRecord();
  });

  document.getElementById('screen-record-save').addEventListener('click', function () {
    if (this.getAttribute('data-path')) openSavedPath(this);
    else saveScreenRecordFile();
  });

  document.getElementById('enable-adb-wifi').addEventListener('click', function () {
    runBusy(this, async () => {
      try {
        const result = await services.enableAdbWifi();
        services.showToast(`已连接 ${result.endpoint}`);
        services.refreshDeviceList(result.endpoint);
        refreshWirelessPanel({discover: true});
      } catch (error) {
        services.showToast(`连接失败：${error.details || error.message}`);
      }
    });
  });

  bindExecutablePicker('select-adb-path', 'adb-path', '选择 ADB 可执行文件');
  document.getElementById('adb-path').addEventListener('change', persistAdbPath);

  document.getElementById('yadb-repo-link').addEventListener('click', copyYadbRepoLink);

  document.getElementById('install-yadb').addEventListener('click', function () {
    const button = this;
    const action = button.textContent.trim() || '安装';
    confirmYadbDownload().then((ok) => {
      if (!ok) return;
      return runBusy(button, async () => {
        try {
          await services.pushYadb();
          services.showToast(`${action}成功`);
        } catch (error) {
          const message = error.details || error.message || '';
          services.showToast(message === '文件已校验，请先连接一个设备'
            ? message
            : `${action}失败：${message}`);
        }
      }).then(() => updateYadbStatus());
    });
  });

  document.getElementById('remove-yadb').addEventListener('click', function () {
    runBusy(this, async () => {
      try {
        await services.removeYadb();
        services.showToast('已卸载');
      } catch (error) {
        services.showToast(`卸载失败：${error.details || error.message}`);
      }
    }).then(() => updateYadbStatus());
  });

  // 刷新设备按钮
  document.getElementById('refresh-devices').addEventListener('click', function () {
    runBusy(this, async () => {
      await services.refreshDeviceList();
      await refreshWirelessPanel({discover: true});
      await updateYadbStatus();
      services.showToast('设备列表已刷新');
    });
  });

  // 监听插件进入事件
  utools.onPluginEnter(({code, type, payload}) => {
    const quietEnter = (type === 'over' && (code === 'send_to_phone' || code === 'type_to_phone'))
      || code === 'phone_clipboard'
      || (code === 'upload_to_phone' && type === 'files');
    if (quietEnter) hidePluginWindow();
    pluginVisible = !quietEnter;
    if (typeof services.startDeviceMonitor === 'function') {
      services.startDeviceMonitor();
    }
    // 重新进入时补回可能在 onPluginOut 拆掉的监听
    services.initDarkMode();
    initIconObservers();
    if (isWirelessTabActive()) startWirelessPolling();
    services.applyDarkMode();
    if (code === 'install_apk' && type === 'files') {
      enterInstallApk(payload[0].path);
    } else if (code === 'analyze_apk' && type === 'files') {
      const apkPath = payload[0].path;
      prepareSelectedApk('analyze', apkPath);
      enterFeature('analyze-apk', () =>
        services.analyzeApk(apkPath, document.getElementById('select-analyze-apk'))
      );
    } else if (code === 'send_to_phone' && type === 'over') {
      enterPhoneTextQuietly(() => runSendToPhone(payload), '已发送');
    } else if (code === 'type_to_phone' && type === 'over') {
      enterPhoneTextQuietly(() => runSendAndPaste(payload), '已输入');
    } else if (code === 'phone_clipboard') {
      enterQuietly(async () => {
        const copied = await enterPhoneTools(() => runCopyFromPhone(), 'clipboard');
        if (!copied) return false;
        return copyPhoneClipboardText();
      }, '已复制');
    } else if (code === 'upload_to_phone' && type === 'files') {
      const paths = (Array.isArray(payload) ? payload : []).map(file => file && file.path).filter(Boolean);
      enterQuietly(() => services.uploadToPhoneDownload(paths), '已上传');
    } else if (code === 'phone_screenshot') {
      enterPhoneTools(() => runAdbScreenshot(), 'screenshot');
    } else if (code === 'phone_record') {
      enterPhoneTools(null, 'record');
    }
    if (!quietEnter) resumeRecordingAfterEnter();
  });
}

function readPhoneClipboardInput(text) {
  const input = document.getElementById('phone-clipboard-text');
  const maxLength = services.PHONE_TEXT_MAX_LENGTH || 2000;
  const value = text != null ? String(text) : (input ? input.value : '');
  if (!value.trim()) {
    services.showToast('请输入要发送的文字');
    if (input) input.focus();
    return null;
  }
  if (value.length > maxLength) {
    services.showToast(`文字不能超过 ${maxLength} 字`);
    if (input) input.focus();
    return null;
  }
  if (input) {
    input.value = value;
    fitClipboardField(input);
    syncClearPhoneClipboardButton();
  }
  return {input, value};
}

function runSendToPhone(text) {
  const button = document.getElementById('send-to-phone');
  const packed = readPhoneClipboardInput(text);
  if (!packed) return Promise.resolve(false);
  const {input, value} = packed;
  return runBusy(button, async () => {
    const ok = await services.writeToClipboard(value);
    if (ok && input) {
      input.value = '';
      fitClipboardField(input);
      syncClearPhoneClipboardButton();
    }
    return ok;
  });
}

function runSendAndPaste(text) {
  const button = document.getElementById('send-and-paste');
  const packed = readPhoneClipboardInput(text);
  if (!packed) return Promise.resolve(false);
  const {input, value} = packed;
  return runBusy(button, async () => {
    const ok = await services.sendAndPaste(value);
    if (ok && input) {
      input.value = '';
      fitClipboardField(input);
      syncClearPhoneClipboardButton();
    }
    return ok;
  });
}

let currentScreenshotBase64 = '';

function resetPhoneClipboardPreview() {
  const result = document.getElementById('phone-clipboard-result');
  const button = document.getElementById('copy-phone-clipboard');
  if (result) {
    result.value = '';
    result.hidden = true;
  }
  if (button) {
    button.hidden = true;
    resetCopyButton(button);
  }
}

function showPhoneClipboardContent(content) {
  const result = document.getElementById('phone-clipboard-result');
  const button = document.getElementById('copy-phone-clipboard');
  if (!result || !button) return;
  result.value = content;
  result.hidden = false;
  fitClipboardField(result);
  button.hidden = false;
  resetCopyButton(button);
}

function copyPhoneClipboardText() {
  const result = document.getElementById('phone-clipboard-result');
  const text = result ? result.value : '';
  if (!text) {
    services.showToast('没有可复制的文字');
    return false;
  }
  if (typeof utools === 'undefined' || typeof utools.copyText !== 'function' || utools.copyText(text) === false) {
    services.showToast('复制失败');
    return false;
  }
  markCopiedButton(document.getElementById('copy-phone-clipboard'));
  return true;
}

function runCopyFromPhone() {
  const button = document.getElementById('phone-clipboard');
  return runBusy(button, async () => {
    const content = await services.readFromClipboard();
    if (!content) {
      resetPhoneClipboardPreview();
      return false;
    }
    showPhoneClipboardContent(content);
    return true;
  });
}

function applyScreenshotLayout(img) {
  const layout = document.getElementById('screenshot-layout');
  if (!layout || !img.naturalWidth) return;
  layout.classList.toggle('is-portrait', img.naturalHeight > img.naturalWidth);
}

function showScreenshotPreview(base64) {
  currentScreenshotBase64 = base64;
  const box = document.getElementById('screenshot-preview');
  const img = document.getElementById('screenshot-preview-image');
  if (!box || !img) return;
  let revealed = false;
  const reveal = () => {
    if (revealed || !img.naturalWidth) return;
    revealed = true;
    applyScreenshotLayout(img);
    box.hidden = false;
    const copyButton = document.getElementById('screenshot-copy');
    if (copyButton) copyButton.hidden = false;
    resetSaveOffer(document.getElementById('screenshot-save'));
    resetCopyButton(copyButton);
    box.scrollIntoView({block: 'nearest', behavior: 'smooth'});
  };
  img.onload = reveal;
  img.src = `data:image/png;base64,${base64}`;
  if (img.complete) reveal();
}

function captureScreenshot(button, task) {
  return runBusy(button, async () => {
    try {
      showScreenshotPreview(await task());
    } catch (error) {
      services.showToast(`截图失败：${error.details || error.message}`);
    }
  });
}

function copyScreenshotImage() {
  if (!currentScreenshotBase64) return;
  const dataUrl = `data:image/png;base64,${currentScreenshotBase64}`;
  if (typeof utools === 'undefined' || typeof utools.copyImage !== 'function' || utools.copyImage(dataUrl) === false) {
    services.showToast('复制图片失败');
    return;
  }
  markCopiedButton(document.getElementById('screenshot-copy'));
}

function saveScreenshotImage() {
  const button = document.getElementById('screenshot-save');
  if (!currentScreenshotBase64) return;
  if (typeof utools === 'undefined' || typeof utools.showSaveDialog !== 'function') {
    services.showToast('当前环境无法选择保存位置');
    return;
  }
  const savePath = utools.showSaveDialog({
    title: '保存截图',
    defaultPath: services.defaultScreenshotFileName(),
    buttonLabel: '保存',
    filters: [{name: 'PNG 图片', extensions: ['png']}]
  });
  if (!savePath) return;
  return runBusy(button, async () => {
    try {
      const localPath = String(await services.saveScreenshotPng(currentScreenshotBase64, savePath));
      showSavedPath(document.getElementById('screenshot-save'), localPath);
      services.showToast('截图已保存');
    } catch (error) {
      services.showToast(`保存失败：${error.details || error.message}`);
    }
  });
}

// Android 11 及更早且设备上已有 YADB 时，用 YADB 截取防截屏页面，其余用 screencap。
async function captureScreenshotForDevice() {
  const sdk = services.getSelectedDeviceSdk();
  if (sdk !== null && sdk <= 30) {
    try {
      const status = await services.checkYadb();
      if (status && status.exists) {
        return services.captureYadbScreenshot();
      }
    } catch (error) {
      console.error('YADB 截图未完成，改走 screencap:', error);
    }
  }
  return services.captureAdbScreenshot();
}

function runAdbScreenshot() {
  return captureScreenshot(
    document.getElementById('adb-screenshot'),
    () => captureScreenshotForDevice()
  );
}

let recordPoll = null;
let recordReadyPath = '';
let recordCompleting = null;
let recordPreviewUrl = '';
let recordOffered = false;
let pendingRecordResult = null;

function setRecordTime(text) {
  const time = document.getElementById('screen-record-time');
  if (!time) return;
  if (!text) {
    time.textContent = '';
    time.hidden = true;
    return;
  }
  time.hidden = false;
  time.textContent = text;
}

function formatRecordTime(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const minutes = String(Math.floor(total / 60)).padStart(2, '0');
  const seconds = String(total % 60).padStart(2, '0');
  return `${minutes}:${seconds}`;
}

const RECORD_STOP_MIN_MS = 2000;

function setRecordButton(recording) {
  const button = document.getElementById('screen-record');
  if (!button) return;
  button.textContent = recording ? '停止录屏' : '开始录屏';
  button.classList.toggle('btn-danger', recording);
  button.classList.toggle('btn-primary', !recording);
  if (!recording) button.disabled = false;
}

function updateRecordStopLock(elapsedMs) {
  const button = document.getElementById('screen-record');
  if (!button || !button.classList.contains('btn-danger')) return;
  button.disabled = elapsedMs < RECORD_STOP_MIN_MS;
}

function stopRecordPoll() {
  if (!recordPoll) return;
  clearInterval(recordPoll);
  recordPoll = null;
}

function startRecordPoll() {
  stopRecordPoll();
  recordPoll = setInterval(() => {
    const status = services.screenRecordStatus();
    if (status.recording) {
      setRecordTime(formatRecordTime(status.elapsedMs));
      updateRecordStopLock(status.elapsedMs);
      return;
    }
    stopRecordPoll();
    const button = document.getElementById('screen-record');
    runBusy(button, () => completeRecording(false)).then(result => offerScreenRecordSave(result));
  }, 500);
}

function clearRecordPreview() {
  const video = document.getElementById('screen-record-video');
  const box = document.getElementById('screen-record-preview');
  const layout = document.getElementById('record-layout');
  if (video) {
    video.pause();
    video.removeAttribute('src');
    video.load();
  }
  if (box) box.hidden = true;
  if (layout) layout.classList.remove('is-portrait');
  if (recordPreviewUrl) {
    URL.revokeObjectURL(recordPreviewUrl);
    recordPreviewUrl = '';
  }
}

function showRecordPreview(localPath) {
  const box = document.getElementById('screen-record-preview');
  const video = document.getElementById('screen-record-video');
  const layout = document.getElementById('record-layout');
  if (!box || !video) return Promise.resolve();
  clearRecordPreview();
  return services.readScreenRecord(localPath).then(bytes => {
    if (recordReadyPath !== localPath) return;
    const blob = new Blob([bytes], {type: 'video/mp4'});
    recordPreviewUrl = URL.createObjectURL(blob);
    video.onloadedmetadata = () => {
      if (layout) layout.classList.toggle('is-portrait', video.videoHeight > video.videoWidth);
      box.hidden = false;
      box.scrollIntoView({block: 'nearest', behavior: 'smooth'});
    };
    video.src = recordPreviewUrl;
  }).catch(error => {
    services.showToast(error.details || error.message || '无法预览录屏');
  });
}

function showRecordingReady(result) {
  recordReadyPath = result.localPath;
  setRecordButton(false);
  setRecordTime('');
  resetSaveOffer(document.getElementById('screen-record-save'));
  showRecordPreview(result.localPath);
  if (result.hitLimit && pluginVisible) services.showToast('已达到 3 分钟上限');
}

function completeRecording(stopRequested) {
  if (!recordCompleting) {
    recordCompleting = services.finishScreenRecord(stopRequested).then(result => {
      showRecordingReady(result);
      return result;
    }).catch(error => {
      setRecordButton(false);
      setRecordTime('');
      services.showToast(`录屏失败：${error.details || error.message}`);
      return null;
    }).finally(() => {
      recordCompleting = null;
    });
  }
  return recordCompleting;
}

function offerScreenRecordSave(result) {
  if (recordOffered || !result || !result.localPath) return;
  if (!pluginVisible) {
    pendingRecordResult = result;
    return;
  }
  const deferred = pendingRecordResult != null;
  pendingRecordResult = null;
  recordOffered = true;
  if (deferred && result.hitLimit) services.showToast('已达到 3 分钟上限');
  saveScreenRecordFile();
}

function resumeRecordingAfterEnter() {
  if (!services || typeof services.screenRecordStatus !== 'function') {
    offerScreenRecordSave(pendingRecordResult);
    return;
  }
  const status = services.screenRecordStatus();
  if (status.recording) {
    if (!recordPoll) startRecordPoll();
    setRecordButton(true);
    setRecordTime(formatRecordTime(status.elapsedMs));
    updateRecordStopLock(status.elapsedMs);
    return;
  }
  if (status.elapsedMs > 0) {
    stopRecordPoll();
    const button = document.getElementById('screen-record');
    runBusy(button, () => completeRecording(false)).then(result => offerScreenRecordSave(result));
    return;
  }
  offerScreenRecordSave(pendingRecordResult);
}

function saveScreenRecordFile() {
  if (!recordReadyPath) return;
  if (typeof utools === 'undefined' || typeof utools.showSaveDialog !== 'function') {
    services.showToast('当前环境无法选择保存位置');
    return;
  }
  const savePath = utools.showSaveDialog({
    title: '保存录屏',
    defaultPath: services.defaultScreenRecordFileName(),
    buttonLabel: '保存',
    filters: [{name: 'MP4 视频', extensions: ['mp4']}]
  });
  if (!savePath) return;
  const button = document.getElementById('screen-record-save');
  return runBusy(button, async () => {
    try {
      const localPath = String(await services.saveScreenRecord(recordReadyPath, savePath));
      showSavedPath(document.getElementById('screen-record-save'), localPath);
      services.showToast('录屏已保存');
    } catch (error) {
      services.showToast(`保存失败：${error.details || error.message}`);
    }
  });
}

function toggleScreenRecord() {
  const button = document.getElementById('screen-record');
  if (button && button.classList.contains('btn-danger')) {
    stopRecordPoll();
    return runBusy(button, () => completeRecording(true)).then(result => offerScreenRecordSave(result));
  }
  pendingRecordResult = null;
  recordOffered = false;
  return runBusy(button, async () => {
    try {
      await services.startScreenRecord();
      recordReadyPath = '';
      clearRecordPreview();
      const saveButton = document.getElementById('screen-record-save');
      resetSaveOffer(saveButton);
      if (saveButton) saveButton.hidden = true;
      setRecordTime('00:00');
      setRecordButton(true);
      startRecordPoll();
      return true;
    } catch (error) {
      setRecordButton(false);
      services.showToast(`录屏失败：${error.details || error.message}`);
      return false;
    }
  }).then(started => {
    if (started) updateRecordStopLock(services.screenRecordStatus().elapsedMs);
  });
}
