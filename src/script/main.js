let services;
const ui = window.AndroBoxUI;

document.addEventListener('DOMContentLoaded', () => {
  init().catch(error => console.error('初始化失败:', error));
});

async function init() {
  services = window.services;

  ui.initDarkMode();
  ui.initTabs();
  updateTabIcons();

  // loadConfig 先完成；loadEnvPath 与首屏并行；checkAdbStatus / startDeviceMonitor 等 pathReady
  await services.loadConfig();
  const pathReady = services.loadEnvPath().catch(error => {
    console.error('加载 PATH 失败:', error);
  });

  setPlaceholdersByPlatform();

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
  initSettingsTabs();
  initTabKeyNavigation();
  window.AndroBoxFilesUI.mountFileManager(services);
  services.onDevicesChanged(renderDeviceState);

  // 首帧后：pathReady → 设备监听、ADB 状态、设备列表、YADB
  requestAnimationFrame(() => {
    pathReady.finally(() => {
      services.startDeviceMonitor();
      checkAdbStatus();
      Promise.resolve(services.refreshDeviceList())
        .catch(error => console.error('加载设备列表失败:', error))
        .finally(() => {
          services.finishDeviceStartup();
          updateYadbStatus();
        });
    });
  });
}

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
  if (ui && typeof ui.teardownDarkMode === 'function') {
    ui.teardownDarkMode();
  }
}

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

function initInstallOptions() {
  const optionContainers = document.querySelectorAll('#install-apk .form-check-inline');

  optionContainers.forEach(container => {
    container.addEventListener('click', function (e) {
      const checkbox = this.querySelector('input[type="checkbox"]');
      if (!checkbox) return;

      // 点击复选框本身或关联的 label 时交给原生处理，避免重复翻转抵消
      if (e.target === checkbox || (e.target && e.target.closest && e.target.closest('label'))) {
        return;
      }

      checkbox.checked = !checkbox.checked;
      checkbox.dispatchEvent(new Event('change', {bubbles: true}));
    });
  });
}

async function initPaths() {
  const config = await services.loadConfig();
  if (config.adbPath) {
    document.getElementById('adb-path').value = config.adbPath;
  }
  syncClearAdbPathButton();
}

function syncClearAdbPathButton() {
  const input = document.getElementById('adb-path');
  const button = document.getElementById('clear-adb-path');
  if (!button) return;
  button.hidden = !(input && input.value.length > 0);
}

function escapeHtml(value) {
  return ui.escapeHtml(value);
}

function setPlaceholdersByPlatform() {
  const platform = services.getPlatform();
  const adbPathInput = document.getElementById('adb-path');
  if (!adbPathInput) return;

  if (platform === 'win32') {
    adbPathInput.placeholder = "例如：C:\\Users\\用户名\\AppData\\Local\\Android\\Sdk\\platform-tools\\adb.exe";
  } else if (platform === 'darwin') {
    adbPathInput.placeholder = "例如：/Users/用户名/Library/Android/sdk/platform-tools/adb";
  } else {
    adbPathInput.placeholder = "例如：/home/用户名/Android/sdk/platform-tools/adb";
  }
}

let adbAvailable = null;

async function checkAdbStatus() {
  const adbStatus = document.getElementById('adb-status');
  if (!adbStatus) return;
  const loadingTimer = setTimeout(() => {
    adbStatus.textContent = '';
    const spinner = document.createElement('div');
    spinner.className = 'loading';
    const text = document.createElement('span');
    text.textContent = '正在检查 ADB 环境...';
    adbStatus.append(spinner, text);
    adbStatus.className = 'alert alert-warning loading-active';
  }, 120);

  const result = await services.checkAdbInPath();
  clearTimeout(loadingTimer);

  adbAvailable = Boolean(result && result.installed);
  const configuredPath = (document.getElementById('adb-path')?.value || '').trim();

  if (adbAvailable) {
    adbStatus.textContent = '';
    const strong = document.createElement('strong');
    strong.textContent = 'ADB 已安装！';
    adbStatus.appendChild(strong);
    adbStatus.appendChild(document.createTextNode(` 版本：${result.version}`));
    adbStatus.className = 'alert alert-success';
  } else {
    adbStatus.textContent = '';
    const strong = document.createElement('strong');
    strong.textContent = configuredPath ? 'ADB 路径无效！' : '未检测到 ADB！';
    adbStatus.appendChild(strong);
    adbStatus.appendChild(document.createTextNode(
      configuredPath
        ? ' 请检查上方路径，或清空以使用系统环境变量。'
        : ' 请安装并配置环境变量，或在上方选择 ADB 路径。'
    ));
    adbStatus.className = 'alert alert-danger';
  }

  updateYadbStatus();
}

function updateInstallDeviceBanner(deviceId, deviceName) {
  const hasDevice = Boolean(deviceId);
  const currentPanel = document.getElementById('install-current-device');
  const noDevicePanel = document.getElementById('install-no-device');
  const idEl = document.getElementById('install-device-id');
  const nameEl = document.getElementById('install-device-name');

  if (currentPanel) currentPanel.style.display = hasDevice ? 'block' : 'none';
  if (noDevicePanel) noDevicePanel.style.display = hasDevice ? 'none' : 'block';

  if (idEl) {
    const nextId = deviceId || '没有可用设备';
    if (idEl.textContent !== nextId) idEl.textContent = nextId;
    if (deviceId) {
      idEl.setAttribute('data-tip', deviceId);
      idEl.setAttribute('data-tip-select', '');
    } else {
      idEl.removeAttribute('data-tip');
      idEl.removeAttribute('data-tip-select');
    }
    idEl.removeAttribute('title');
  }
  if (nameEl) {
    const nextName = deviceName || '没有可用设备';
    if (nameEl.textContent !== nextName) nameEl.textContent = nextName;
  }
}

let deviceLoadingTimer = 0;

function clearDeviceLoadingTimer() {
  if (!deviceLoadingTimer) return;
  clearTimeout(deviceLoadingTimer);
  deviceLoadingTimer = 0;
}

function renderDeviceState(state) {
  const deviceList = document.getElementById('device-list');
  if (!state) return;

  if (state.loading) {
    if (!state.quiet && deviceList && !deviceList.querySelector('.device-item')) {
      clearDeviceLoadingTimer();
      deviceLoadingTimer = setTimeout(() => {
        deviceLoadingTimer = 0;
        if (!deviceList.querySelector('.device-item')) {
          deviceList.textContent = '';
          ui.showLoading(deviceList, '正在加载设备列表...');
        }
      }, 120);
    }
    return;
  }

  clearDeviceLoadingTimer();

  if (state.error) {
    if (!state.quiet && deviceList) {
      ui.removeLoading(deviceList);
      deviceList.innerHTML = '<div class="alert alert-danger">获取设备列表失败，请检查 ADB 连接。</div>';
    }
    if (state.selectedChanged) updateYadbStatus();
    return;
  }

  const devices = Array.isArray(state.devices) ? state.devices : [];
  const selectedId = state.selectedId || null;

  if (devices.length === 0) {
    if (deviceList) {
      if (!state.quiet) ui.removeLoading(deviceList);
      deviceList.innerHTML = '<div class="alert alert-warning">没有找到已连接的设备。</div>';
    }
    updateInstallDeviceBanner(null, null);
    if (state.selectedChanged) updateYadbStatus();
    window.AndroBoxFilesUI.syncFileDevices();
    return;
  }

  const selectedDevice = devices.find(device => device.id === selectedId);
  const displayName = (selectedDevice && (selectedDevice.deviceName || selectedDevice.model)) || '未知设备';

  if (state.quiet && state.unchanged) {
    updateInstallDeviceBanner(selectedId, displayName);
    if (state.selectedChanged) updateYadbStatus();
    return;
  }

  let html = '';
  devices.forEach(device => {
    const isSelected = device.id === selectedId;
    const name = device.deviceName || device.model || '未知设备';
    const safeId = escapeHtml(device.id);
    const safeName = escapeHtml(name);
    const safeSdk = escapeHtml(device.sdkVersion || '');
    const safeAndroid = escapeHtml(device.androidVersion || '未知');
    const safeSdkLabel = escapeHtml(device.sdkVersion || '未知');
    const safeDeviceName = escapeHtml(device.deviceName || '未知');
    const safeModel = escapeHtml(device.model || '未知');
    const safeManu = escapeHtml(device.manufacturer || '未知');
    const safeAbi = escapeHtml(device.cpuAbi || '未知');
    const safeRes = escapeHtml(device.screenResolution || '未知');
    const safeBatt = escapeHtml(device.batteryLevel || '未知');
    const kind = escapeHtml(device.connectionKind || 'USB');

    html += `
      <div class="device-item ${isSelected ? 'selected' : ''}" data-device-id="${safeId}" data-device-name="${safeName}" data-device-sdk="${safeSdk}">
        <div class="device-info">
          <div class="device-info-item">
            <span class="device-info-label">设备 ID · ${kind}</span>
            <span class="device-info-value" data-tip="${safeId}" data-tip-select>${safeId}</span>
          </div>
          <div class="device-info-item">
            <span class="device-info-label">Android 版本</span>
            <span class="device-info-value">${safeAndroid}</span>
          </div>
          <div class="device-info-item">
            <span class="device-info-label">SDK 版本</span>
            <span class="device-info-value">${safeSdkLabel}</span>
          </div>
          <div class="device-info-item">
            <span class="device-info-label">设备名称</span>
            <span class="device-info-value">${safeDeviceName}</span>
          </div>
          <div class="device-info-item">
            <span class="device-info-label">设备型号</span>
            <span class="device-info-value">${safeModel}</span>
          </div>
          <div class="device-info-item">
            <span class="device-info-label">制造商</span>
            <span class="device-info-value">${safeManu}</span>
          </div>
          <div class="device-info-item">
            <span class="device-info-label">CPU 架构</span>
            <span class="device-info-value">${safeAbi}</span>
          </div>
          <div class="device-info-item">
            <span class="device-info-label">屏幕分辨率</span>
            <span class="device-info-value">${safeRes}</span>
          </div>
          <div class="device-info-item">
            <span class="device-info-label">电池电量</span>
            <span class="device-info-value">${safeBatt}</span>
          </div>
        </div>
        <div class="device-select" data-selected="${isSelected}">
          <img src="res/img/${isSelected ? 'ic_selected' : 'ic_unselected'}.png" alt="选择设备" />
        </div>
      </div>
    `;
  });

  if (deviceList) {
    if (!state.quiet) ui.removeLoading(deviceList);
    deviceList.innerHTML = html;

    deviceList.querySelectorAll('.device-select').forEach(selectBtn => {
      selectBtn.addEventListener('click', function () {
        const selected = this.getAttribute('data-selected') === 'true';
        if (selected) return;
        const deviceItem = this.closest('.device-item');
        const deviceId = deviceItem && deviceItem.getAttribute('data-device-id');
        if (deviceId) services.selectDevice(deviceId);
      });
    });
  }

  updateInstallDeviceBanner(selectedId, displayName);
  window.AndroBoxFilesUI.syncFileDevices();
  if (state.selectedChanged) updateYadbStatus();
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

  if (adbAvailable === false) {
    lastYadbCheckedDeviceId = null;
    statusElement.textContent = 'ADB 未就绪，请先在上方配置有效的 ADB 路径。';
    statusElement.className = 'alert alert-warning';
    installButton.textContent = '安装';
    installButton.disabled = true;
    removeButton.disabled = true;
    updateClipboardSyncUI({ready: false, reason: 'no-adb'});
    return;
  }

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

  if (reason === 'no-adb') {
    hint.textContent = 'ADB 未就绪，请先到设置页配置有效的 ADB 路径。';
  } else if (reason === 'no-device') {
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
  ui.openModal(modal);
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
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Enter' && !confirm.disabled) confirm.click();
  });
  ui.registerEscapeHandler('wireless-pair-modal', closePairModal);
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
        ui.showToast(`已连接 ${result.endpoint}`);
        services.refreshDeviceList(result.endpoint);
        refreshWirelessPanel({discover: true});
      } catch (error) {
        ui.showToast(`配对失败：${error.details || error.message}`);
      }
    });
  });
}

function openYadbRepoLink() {
  const link = document.getElementById('yadb-repo-link');
  const url = link ? (link.getAttribute('data-repo') || link.textContent.trim()) : '';
  if (!/^https:\/\/github\.com\/ysbing\/YADB$/i.test(url)) return;
  if (window.AndroBoxTip) window.AndroBoxTip.hideTip();
  if (typeof utools !== 'undefined' && typeof utools.shellOpenExternal === 'function') {
    utools.shellOpenExternal(url);
    return;
  }
  if (typeof window.open === 'function') {
    window.open(url, '_blank', 'noopener,noreferrer');
    return;
  }
  ui.showToast('当前环境无法打开链接');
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
    let unregisterEscape = () => {};
    const finish = (ok) => {
      modal.hidden = true;
      confirm.removeEventListener('click', onConfirm);
      cancel.removeEventListener('click', onCancel);
      dismiss.removeEventListener('click', onCancel);
      unregisterEscape();
      resolve(ok);
    };
    const onConfirm = () => finish(true);
    const onCancel = () => finish(false);
    confirm.addEventListener('click', onConfirm);
    cancel.addEventListener('click', onCancel);
    dismiss.addEventListener('click', onCancel);
    unregisterEscape = ui.registerEscapeHandler('yadb-download-modal', onCancel);
    ui.openModal(modal);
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
  ui.openModal('wireless-delete-modal');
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
  ui.registerEscapeHandler('wireless-delete-modal', closeDeleteModal);
  confirm.addEventListener('click', () => {
    if (!deleteModalContext) return;
    const context = deleteModalContext;
    runBusy(confirm, async () => {
      try {
        await deleteWirelessDevice(context);
        closeDeleteModal();
        ui.showToast('已删除');
      } catch (error) {
        ui.showToast(`删除失败：${error.details || error.message}`);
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
          ui.showToast(`已连接 ${endpoint}`);
          services.refreshDeviceList(endpoint);
        } catch (error) {
          if (needsPairingDialog(error, item.dataset.mode)) {
            openPairModal(pairContextFromItem(item));
          } else {
            ui.showToast(`连接失败：${error.details || error.message}`);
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
          ui.showToast('已断开');
          services.refreshDeviceList();
        } catch (error) {
          ui.showToast(`断开失败：${error.details || error.message}`);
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
  return ui.runBusy(button, task);
}

function bindExecutablePicker(buttonId, inputId, title) {
  document.getElementById(buttonId).addEventListener('click', () => {
    const input = document.getElementById(inputId);
    let picked;
    try {
      picked = services.pickExecutableFile(title, input.value || undefined);
    } catch (error) {
      ui.showToast(error.message || '当前环境无法选择文件');
      return;
    }
    if (picked) {
      input.value = picked;
      if (inputId === 'adb-path') persistAdbPath();
    }
  });
}

function showInvalidAdbStatus(reason) {
  const adbStatus = document.getElementById('adb-status');
  if (!adbStatus) return;
  ui.removeLoading(adbStatus);
  adbStatus.textContent = '';
  const strong = document.createElement('strong');
  strong.textContent = 'ADB 路径无效！';
  adbStatus.appendChild(strong);
  adbStatus.appendChild(document.createTextNode(
    reason
      ? ` ${reason}，请修改或清空以使用系统环境变量。`
      : ' 请检查上方路径，或清空以使用系统环境变量。'
  ));
  adbStatus.className = 'alert alert-danger';
}

function persistAdbPath(options = {}) {
  const input = document.getElementById('adb-path');
  if (!input) return Promise.resolve();
  const next = input.value.trim();
  input.value = next;
  syncClearAdbPathButton();
  return services.loadConfig().then(async config => {
    const previous = String(config.adbPath || '').trim();
    const statusEl = document.getElementById('adb-status');
    const hadInvalidBanner = Boolean(statusEl && statusEl.classList.contains('alert-danger'));
    if (previous === next && !Object.prototype.hasOwnProperty.call(config, 'screenshotDir')) {
      if (hadInvalidBanner) await checkAdbStatus();
      return;
    }
    const nextConfig = Object.assign({}, config);
    if (next) nextConfig.adbPath = next;
    else delete nextConfig.adbPath;
    delete nextConfig.screenshotDir;
    try {
      await services.saveConfig(nextConfig);
    } catch (error) {
      showInvalidAdbStatus(error && error.message);
      if (!options.silentIfAlreadyInvalid || !hadInvalidBanner) {
        ui.showToast(error && error.message ? error.message : '保存 ADB 路径失败');
      }
      return;
    }
    if (typeof services.stopDeviceMonitor === 'function') services.stopDeviceMonitor();
    if (typeof services.startDeviceMonitor === 'function') services.startDeviceMonitor();
    await checkAdbStatus();
    if (typeof services.refreshDeviceList === 'function') {
      await services.refreshDeviceList();
    }
  }).catch(error => {
    console.error('保存 ADB 路径失败:', error);
    ui.showToast(error && error.message ? error.message : '保存 ADB 路径失败');
  });
}

function refreshWirelessPanel(options = {}) {
  ensureWirelessListDelegation();
  return refreshWirelessDeviceList(options).catch(error => {
    ui.showToast(`刷新失败：${error.details || error.message}`);
  });
}

const WIRELESS_POLL_MS = 5000;
let wirelessPollTimer = null;
let pluginVisible = true;
let lastWirelessListFingerprint = '';

function isWirelessTabActive() {
  const settings = document.getElementById('settings');
  const wireless = document.getElementById('wireless');
  return Boolean(
    settings && settings.classList.contains('active')
    && wireless && wireless.classList.contains('active')
  );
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
      if (isWirelessVisible()) startWirelessPolling();
      else stopWirelessPolling();
      syncAppDebugPolling();
    });
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      stopWirelessPolling();
      stopAppDebugPolling();
    } else {
      startWirelessPolling();
      syncAppDebugPolling();
    }
  });
  if (typeof utools.onPluginOut === 'function') {
    utools.onPluginOut(() => {
      pluginVisible = false;
      stopWirelessPolling();
      stopAppDebugPolling();
      teardownUiListeners();
      if (services && typeof services.stopDeviceMonitor === 'function') {
        services.stopDeviceMonitor();
      }
    });
  }
  if (isWirelessVisible()) startWirelessPolling();
  syncAppDebugPolling();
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
    ui.showToast('文件不存在');
    return;
  }
  if (typeof utools === 'undefined' || typeof utools.shellShowItemInFolder !== 'function') {
    ui.showToast('当前环境无法打开文件位置');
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

function getSelectedInstallOptions() {
  const options = ['-r'];
  const optionCheckboxes = document.querySelectorAll('#install-apk .install-options input[type="checkbox"]:checked');
  optionCheckboxes.forEach(checkbox => {
    options.push(checkbox.value);
  });
  return options;
}

function markPairBusy(sourceButton, otherButton, busy) {
  ui.setBusy(sourceButton, busy);
  if (otherButton && otherButton !== sourceButton) otherButton.disabled = busy;
}

let installApkInFlight = false;

function runInstallApk(filePath, sourceButton) {
  if (installApkInFlight) {
    ui.showToast('正在安装中，请等待当前安装完成');
    return Promise.resolve(null);
  }
  installApkInFlight = true;

  const apkCard = document.querySelector('#install-apk .card');
  const previousMessages = apkCard.querySelectorAll('.alert-danger, .alert-success');
  previousMessages.forEach(message => message.remove());

  document.getElementById('install-output').style.display = 'none';

  const selectBtn = document.getElementById('select-install-apk');
  const reinstallBtn = document.getElementById('reinstall-apk-btn');
  const busyBtn = sourceButton || reinstallBtn || selectBtn;
  markPairBusy(busyBtn, selectBtn === busyBtn ? reinstallBtn : selectBtn, true);

  ui.showLoading(apkCard, '正在安装 APK...');

  const installOptions = getSelectedInstallOptions();

  return services.installApk(filePath, installOptions, message => {
    ui.updateLoading(apkCard, message);
  })
    .then(result => {
      installApkInFlight = false;
      ui.removeLoading(apkCard);
      markPairBusy(busyBtn, selectBtn === busyBtn ? reinstallBtn : selectBtn, false);
      if (reinstallBtn) reinstallBtn.dataset.apkPath = filePath;

      const outputText = String(result || '');
      if (outputText.includes('Success') || outputText.includes('成功')) {
        const successDiv = document.createElement('div');
        successDiv.className = 'alert alert-success';
        const strong = document.createElement('strong');
        strong.textContent = '成功：';
        successDiv.appendChild(strong);
        let suffix = 'APK 安装成功';
        if (outputText.includes('应用已自动启动')) suffix = 'APK 安装成功，应用已自动启动';
        else if (outputText.includes('应用启动失败')) suffix = 'APK 安装成功，但应用启动失败';
        successDiv.appendChild(document.createTextNode(suffix));
        apkCard.appendChild(successDiv);
      } else {
        ui.showError(apkCard, '安装可能失败，请检查设备连接状态', 0);
      }

      return result;
    })
    .catch(error => {
      installApkInFlight = false;
      ui.removeLoading(apkCard);
      markPairBusy(busyBtn, selectBtn === busyBtn ? reinstallBtn : selectBtn, false);

      ui.showError(apkCard, (error && error.message) || String(error), 0);
      console.error('安装 APK 出错:', error);
      throw error;
    });
}

// 没有 lib/ 目录说明是纯 Java/Kotlin 实现，装到哪种 CPU 上都能跑
function formatAbis(abis, parseFailed = false) {
  if (!abis || abis.length === 0) return parseFailed ? '无法解析' : '无原生库，兼容所有架构';
  return abis.join('、');
}

function formatPackageType(info) {
  if (!info || !info.packageType) return '';
  const parts = [info.packageType];
  if (Number(info.splitCount) > 0) parts.push(`${info.splitCount} 个分包`);
  if (Number(info.obbCount) > 0) parts.push(`含 ${info.obbCount} 个 OBB`);
  return parts.join(' · ');
}

let analyzeApkSeq = 0;

function runAnalyzeApk(apkPath, sourceButton) {
  const seq = ++analyzeApkSeq;
  const apkCard = document.querySelector('#analyze-apk .card');
  const previousMessages = apkCard.querySelectorAll('.alert-danger, .alert-success');
  previousMessages.forEach(message => message.remove());

  document.getElementById('apk-info').style.display = 'none';

  const selectBtn = document.getElementById('select-analyze-apk');
  const reanalyzeBtn = document.getElementById('reanalyze-apk-btn');
  const busyBtn = sourceButton || reanalyzeBtn || selectBtn;
  ui.setBusy(selectBtn, false);
  ui.setBusy(reanalyzeBtn, false);
  ui.setBusy(busyBtn, true);
  if (selectBtn && selectBtn !== busyBtn) selectBtn.disabled = true;
  if (reanalyzeBtn && reanalyzeBtn !== busyBtn) reanalyzeBtn.disabled = true;

  ui.showLoading(apkCard, '正在分析 APK 文件...');

  // 解析含同步 AdmZip，先让出两帧让转圈画上
  return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    .then(() => services.analyzeApk(apkPath))
    .then(info => {
      if (seq !== analyzeApkSeq) return info;
      ui.removeLoading(apkCard);
      ui.setBusy(selectBtn, false);
      ui.setBusy(reanalyzeBtn, false);
      if (reanalyzeBtn) {
        reanalyzeBtn.dataset.apkPath = apkPath;
      }

      const iconImg = document.getElementById('apk-icon-img');
      const iconLoading = document.getElementById('apk-icon-loading');
      const iconPlaceholder = document.getElementById('apk-icon-placeholder');

      iconImg.style.display = 'none';
      iconLoading.style.display = 'block';
      iconPlaceholder.style.display = 'none';

      if (info.iconBase64) {
        const tempImg = new Image();
        tempImg.onload = function () {
          if (seq !== analyzeApkSeq) return;
          iconImg.src = info.iconBase64;
          iconImg.style.display = 'block';
          iconLoading.style.display = 'none';
          iconPlaceholder.style.display = 'none';
        };
        tempImg.onerror = function () {
          if (seq !== analyzeApkSeq) return;
          iconImg.style.display = 'none';
          iconLoading.style.display = 'none';
          iconPlaceholder.style.display = 'flex';
        };
        tempImg.src = info.iconBase64;
      } else {
        iconImg.style.display = 'none';
        iconLoading.style.display = 'none';
        iconPlaceholder.style.display = 'flex';
      }

      document.getElementById('apk-name').textContent = info.appName || '未知';
      document.getElementById('apk-package').textContent = info.packageName || '未知';
      document.getElementById('apk-version').textContent = info.versionName || '未知';
      document.getElementById('apk-version-code').textContent = info.versionCode || '未知';
      document.getElementById('apk-sdk').textContent = info.sdkVersion || '未知';
      document.getElementById('apk-target-sdk').textContent = info.targetSdkVersion || '未知';
      document.getElementById('apk-abis').textContent = formatAbis(info.abis, info.packageName === '无法解析');
      document.getElementById('apk-size').textContent = info.fileSize || '未知';
      const packageTypeRow = document.getElementById('apk-package-type-row');
      const packageTypeEl = document.getElementById('apk-package-type');
      const packageTypeText = formatPackageType(info);
      if (packageTypeRow && packageTypeEl) {
        packageTypeRow.style.display = packageTypeText ? '' : 'none';
        packageTypeEl.textContent = packageTypeText;
      }

      document.getElementById('apk-signature-md5').textContent = ui.formatHash(info.signatureMd5) || '未知';
      document.getElementById('apk-signature-sha1').textContent = ui.formatHash(info.signatureSha1) || '未知';
      document.getElementById('apk-signature-sha256').textContent = ui.formatHash(info.signatureSha256) || '未知';

      const permissionsContainer = document.getElementById('apk-permissions');
      permissionsContainer.innerHTML = '';

      if (!info.permissions || info.permissions.length === 0) {
        permissionsContainer.innerHTML = '<div class="alert alert-warning">没有找到权限信息。</div>';
      } else {
        info.permissions.forEach(permission => {
          const permItem = document.createElement('div');
          permItem.className = 'permission-item';
          permItem.textContent = permission;
          permissionsContainer.appendChild(permItem);
        });
      }

      document.getElementById('apk-info').style.display = 'block';

      return info;
    })
    .catch(error => {
      if (seq !== analyzeApkSeq) return;
      ui.removeLoading(apkCard);
      ui.setBusy(selectBtn, false);
      ui.setBusy(reanalyzeBtn, false);

      ui.showError(apkCard, '分析失败：' + ((error && error.message) || String(error)), 0);
      console.error('分析 APK 出错:', error);
      throw error;
    });
}

function bindDropZone(dropZoneId, purpose, callback) {
  const dropZone = document.getElementById(dropZoneId);
  if (!dropZone) return;

  dropZone.addEventListener('dragenter', (e) => {
    e.preventDefault();
    e.stopPropagation();
    dropZone.classList.add('drop-zone-hover');
  });

  dropZone.addEventListener('dragover', (e) => {
    e.preventDefault();
    e.stopPropagation();
    dropZone.classList.add('drop-zone-hover');
  });

  dropZone.addEventListener('dragleave', (e) => {
    e.preventDefault();
    e.stopPropagation();
    dropZone.classList.remove('drop-zone-hover');
  });

  dropZone.addEventListener('drop', (e) => {
    e.preventDefault();
    e.stopPropagation();
    dropZone.classList.remove('drop-zone-hover');
    if (!e.isTrusted) return;

    const files = e.dataTransfer && e.dataTransfer.files;
    if (!files || !files.length) return;
    try {
      const apkPath = services.resolveDroppedApkFile(purpose, files[0]);
      if (apkPath) callback(apkPath);
    } catch (error) {
      ui.showToast(error.message || '仅支持 .apk、.apks、.apkm 和 .xapk 文件类型');
    }
  });
}

function initDropZones() {
  bindDropZone('install-drop-zone', 'install', (apkPath) => {
    if (installApkInFlight) {
      ui.showToast('正在安装中，请等待当前安装完成');
      return;
    }
    prepareSelectedApk('install', apkPath);
    runInstallApk(apkPath, document.getElementById('reinstall-apk-btn') || document.getElementById('select-install-apk'));
  });

  bindDropZone('analyze-drop-zone', 'analyze', (apkPath) => {
    prepareSelectedApk('analyze', apkPath);
    runAnalyzeApk(apkPath, document.getElementById('reanalyze-apk-btn') || document.getElementById('select-analyze-apk'));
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
      syncClearPhoneClipboardResultButton();
      resetCopyButton(document.getElementById('copy-phone-clipboard'));
    });
  }
  fitClipboardField(input);
  syncClearPhoneClipboardButton();
  syncClearPhoneClipboardResultButton();
}

function syncClearPhoneClipboardButton() {
  const input = document.getElementById('phone-clipboard-text');
  const button = document.getElementById('clear-phone-clipboard');
  if (!button) return;
  button.hidden = !(input && input.value.length > 0);
}

function syncClearPhoneClipboardResultButton() {
  const result = document.getElementById('phone-clipboard-result');
  const button = document.getElementById('clear-phone-clipboard-result');
  if (!button) return;
  button.hidden = !(result && !result.hidden && result.value.length > 0);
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
  if (phoneTab === 'app-debug') {
    refreshAppDebugPage();
    startAppDebugPolling();
  } else {
    stopAppDebugPolling();
  }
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

function switchSettingsTab(settingsTab) {
  const root = document.getElementById('settings');
  if (!root || !settingsTab) return;
  const buttons = root.querySelectorAll('.sub-tab-button');
  let matched = false;
  buttons.forEach(button => {
    const active = button.getAttribute('data-settings-tab') === settingsTab;
    button.classList.toggle('active', active);
    if (active) matched = true;
  });
  if (!matched) return;
  const basic = document.getElementById('settings-basic');
  const wireless = document.getElementById('wireless');
  if (basic) basic.classList.toggle('active', settingsTab === 'basic');
  if (wireless) wireless.classList.toggle('active', settingsTab === 'wireless');
  if (isWirelessVisible()) startWirelessPolling();
  else stopWirelessPolling();
}

function initSettingsTabs() {
  const root = document.getElementById('settings');
  if (!root) return;
  root.querySelectorAll('.sub-tab-button').forEach(button => {
    button.addEventListener('click', () => {
      switchSettingsTab(button.getAttribute('data-settings-tab'));
    });
  });
}

let tabKeyNavBound = false;

function hasBlockingOverlay() {
  return Boolean(
    document.querySelector('.app-modal:not([hidden])')
    || document.querySelector('.file-menu:not([hidden])')
  );
}

function initTabKeyNavigation() {
  if (tabKeyNavBound) return;
  tabKeyNavBound = true;
  document.addEventListener('keydown', event => {
    if (event.key !== 'Tab') return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.isComposing || event.keyCode === 229) return;

    // 关闭默认 Tab 焦点乱跳；弹窗或右键菜单打开时保持当前视图不动
    event.preventDefault();
    if (hasBlockingOverlay()) return;

    const tabs = [...document.querySelectorAll('.tab-buttons > .tab-button:not([data-tab="settings"])')];
    if (tabs.length === 0) return;

    const currentIndex = tabs.findIndex(btn => btn.classList.contains('active'));
    let nextIndex;
    if (currentIndex === -1) {
      nextIndex = event.shiftKey ? tabs.length - 1 : 0;
    } else {
      nextIndex = (currentIndex + (event.shiftKey ? -1 : 1) + tabs.length) % tabs.length;
    }

    const activeEl = document.activeElement;
    if (activeEl && typeof activeEl.blur === 'function') {
      activeEl.blur();
    }
    if (window.AndroBoxTip) window.AndroBoxTip.hideTip();
    tabs[nextIndex].click();
  });
}

function enterFeature(tabId, action) {
  ui.switchToTab(tabId);
  updateTabIcons();
  return typeof action === 'function' ? action() : action;
}

function enterInstallApk(apkPath) {
  if (installApkInFlight) {
    ui.switchToTab('install-apk');
    updateTabIcons();
    ui.showToast('正在安装中，请等待当前安装完成');
    return Promise.resolve(null);
  }
  prepareSelectedApk('install', apkPath);
  return enterFeature('install-apk', () =>
    runInstallApk(apkPath, document.getElementById('select-install-apk'))
  );
}

function enterPhoneTools(action, phoneTab) {
  ui.switchToTab('phone-tools');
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
      ui.showToast(error.details || error.message || '操作失败');
      showPluginWindow();
      pluginVisible = true;
      resumeRecordingAfterEnter();
    });
}

function enterPhoneTextQuietly(action, doneMessage) {
  return enterQuietly(() => enterPhoneTools(action, 'clipboard'), doneMessage);
}

function bindEvents() {
  document.getElementById('select-install-apk').addEventListener('click', function () {
    let apkPath;
    try {
      apkPath = services.pickApkFile('install');
    } catch (error) {
      ui.showToast(error.message || '当前环境无法选择文件');
      return;
    }

    if (apkPath) {
      prepareSelectedApk('install', apkPath);
      runInstallApk(apkPath, document.getElementById('select-install-apk'));
    }
  });

  document.getElementById('reinstall-apk-btn').addEventListener('click', function () {
    const apkPath = this.dataset.apkPath;
    if (!apkPath) return;
    runInstallApk(apkPath, this);
  });

  document.getElementById('select-analyze-apk').addEventListener('click', function () {
    let apkPath;
    try {
      apkPath = services.pickApkFile('analyze');
    } catch (error) {
      ui.showToast(error.message || '当前环境无法选择文件');
      return;
    }

    if (apkPath) {
      prepareSelectedApk('analyze', apkPath);
      runAnalyzeApk(apkPath, document.getElementById('select-analyze-apk'));
    }
  });

  document.getElementById('reanalyze-apk-btn').addEventListener('click', function () {
    const apkPath = this.dataset.apkPath;
    if (!apkPath) return;
    runAnalyzeApk(apkPath, this);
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
    if (window.AndroBoxTip) window.AndroBoxTip.hideTip();
    input.focus();
  });

  document.getElementById('clear-phone-clipboard-result').addEventListener('click', function () {
    const result = document.getElementById('phone-clipboard-result');
    if (!result || !result.value) return;
    result.value = '';
    fitClipboardField(result);
    syncClearPhoneClipboardResultButton();
    resetCopyButton(document.getElementById('copy-phone-clipboard'));
    if (window.AndroBoxTip) window.AndroBoxTip.hideTip();
    result.focus();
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

  document.getElementById('screen-record-copy').addEventListener('click', function () {
    copyScreenRecordFile();
  });

  document.getElementById('screen-record-save').addEventListener('click', function () {
    if (this.getAttribute('data-path')) openSavedPath(this);
    else saveScreenRecordFile();
  });

  document.getElementById('app-debug-refresh').addEventListener('click', function () {
    refreshAppDebugPage();
  });

  document.getElementById('app-debug-package').addEventListener('click', function () {
    copyAppDebugText(this.textContent);
  });

  document.getElementById('app-debug-activity').addEventListener('click', function () {
    copyAppDebugText(this.textContent);
  });

  document.getElementById('app-debug-pick-app').addEventListener('click', function () {
    openAppPickerModal();
  });

  document.getElementById('app-debug-target-pkg').addEventListener('click', function () {
    if (selectedDebugApp && selectedDebugApp.packageName) {
      copyAppDebugText(selectedDebugApp.packageName);
    }
  });

  document.getElementById('app-debug-restart').addEventListener('click', function () {
    runAppDebugAction(this, (pkg, dev) => services.restartApp(pkg, dev), '已重启应用');
  });

  document.getElementById('app-debug-stop').addEventListener('click', function () {
    runAppDebugAction(this, (pkg, dev) => services.forceStopApp(pkg, dev), '已强行停止');
  });

  document.getElementById('app-debug-clear').addEventListener('click', function () {
    runAppDebugAction(this, (pkg, dev) => services.clearAppData(pkg, dev), '已清除数据');
  });

  document.getElementById('app-debug-clear-restart').addEventListener('click', function () {
    runAppDebugAction(this, (pkg, dev) => services.clearAppDataAndRestart(pkg, dev), '已清除数据并重启');
  });

  document.getElementById('app-debug-details').addEventListener('click', function () {
    runAppDebugAction(this, (pkg, dev) => services.openAppDetails(pkg, dev), '已打开应用详情', {
      allowSystem: true
    });
  });

  document.getElementById('app-debug-grant').addEventListener('click', function () {
    runAppDebugPermissions(this, 'grant');
  });

  document.getElementById('app-debug-revoke').addEventListener('click', function () {
    runAppDebugPermissions(this, 'revoke');
  });

  document.getElementById('app-debug-analyze').addEventListener('click', function () {
    analyzeSelectedDebugApp(this);
  });

  document.getElementById('app-debug-export').addEventListener('click', function () {
    exportCurrentAppApk(this);
  });

  document.getElementById('app-debug-uninstall').addEventListener('click', function () {
    openAppUninstallModal();
  });

  initAppPickerModal();
  initAppUninstallModal();

  const showTouchesCheckbox = document.getElementById('screen-record-show-touches');
  if (showTouchesCheckbox) {
    try {
      showTouchesCheckbox.checked = localStorage.getItem('androbox_record_show_touches') !== '0';
    } catch (e) {
      showTouchesCheckbox.checked = true;
    }
    showTouchesCheckbox.addEventListener('change', function () {
      try {
        localStorage.setItem('androbox_record_show_touches', this.checked ? '1' : '0');
      } catch (e) {}
    });
    const showTouchesPill = showTouchesCheckbox.closest('.form-check-inline');
    if (showTouchesPill) {
      showTouchesPill.addEventListener('click', function (e) {
        if (showTouchesCheckbox.disabled) return;
        if (e.target === showTouchesCheckbox || (e.target && e.target.closest && e.target.closest('label'))) {
          return;
        }
        showTouchesCheckbox.checked = !showTouchesCheckbox.checked;
        showTouchesCheckbox.dispatchEvent(new Event('change', {bubbles: true}));
      });
    }
  }

  document.getElementById('enable-adb-wifi').addEventListener('click', function () {
    runBusy(this, async () => {
      try {
        const result = await services.enableAdbWifi();
        ui.showToast(`已连接 ${result.endpoint}`);
        services.refreshDeviceList(result.endpoint);
        refreshWirelessPanel({discover: true});
      } catch (error) {
        ui.showToast(`连接失败：${error.details || error.message}`);
      }
    });
  });

  bindExecutablePicker('select-adb-path', 'adb-path', '选择 ADB 可执行文件');
  const adbPathInput = document.getElementById('adb-path');
  adbPathInput.addEventListener('input', syncClearAdbPathButton);
  adbPathInput.addEventListener('keydown', function (event) {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      persistAdbPath();
    }
  });
  adbPathInput.addEventListener('change', () => persistAdbPath({silentIfAlreadyInvalid: true}));
  document.getElementById('clear-adb-path').addEventListener('click', function () {
    if (!adbPathInput || !adbPathInput.value) return;
    adbPathInput.value = '';
    syncClearAdbPathButton();
    if (window.AndroBoxTip) window.AndroBoxTip.hideTip();
    persistAdbPath();
    adbPathInput.focus();
  });

  document.getElementById('yadb-repo-link').addEventListener('click', openYadbRepoLink);

  document.getElementById('install-yadb').addEventListener('click', function () {
    const button = this;
    const action = button.textContent.trim() || '安装';
    confirmYadbDownload().then((ok) => {
      if (!ok) return;
      return runBusy(button, async () => {
        try {
          await services.pushYadb();
          ui.showToast(`${action}成功`);
        } catch (error) {
          const message = error.details || error.message || '';
          ui.showToast(message === '文件已校验，请先连接一个设备'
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
        ui.showToast('已卸载');
      } catch (error) {
        ui.showToast(`卸载失败：${error.details || error.message}`);
      }
    }).then(() => updateYadbStatus());
  });

  document.getElementById('refresh-devices').addEventListener('click', function () {
    runBusy(this, async () => {
      await services.refreshDeviceList();
      await refreshWirelessPanel({discover: true});
      await updateYadbStatus();
      ui.showToast('设备列表已刷新');
    });
  });

  // 监听插件进入事件（经 preload 校验并登记文件指令路径）
  services.onPluginEnter(({code, type, payload}) => {
    const quietEnter = (type === 'over' && (code === 'send_to_phone' || code === 'type_to_phone'))
      || code === 'phone_clipboard'
      || (code === 'upload_to_phone' && type === 'files');
    if (quietEnter) hidePluginWindow();
    pluginVisible = !quietEnter;
    if (typeof services.startDeviceMonitor === 'function') {
      services.startDeviceMonitor();
    }
    // 重新进入时补回可能在 onPluginOut 拆掉的监听
    ui.initDarkMode();
    initIconObservers();
    if (isWirelessTabActive()) startWirelessPolling();
    ui.applyDarkMode();
    if (code === 'install_apk' && type === 'files' && payload && payload[0] && payload[0].path) {
      enterInstallApk(payload[0].path);
    } else if (code === 'analyze_apk' && type === 'files' && payload && payload[0] && payload[0].path) {
      const apkPath = payload[0].path;
      prepareSelectedApk('analyze', apkPath);
      enterFeature('analyze-apk', () =>
        runAnalyzeApk(apkPath, document.getElementById('select-analyze-apk'))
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
    } else if (code === 'app_debug') {
      enterPhoneTools(() => refreshAppDebugPage(), 'app-debug');
    }
    syncAppDebugPolling();
    if (!quietEnter) resumeRecordingAfterEnter();
  });
}

function readPhoneClipboardInput(text) {
  const input = document.getElementById('phone-clipboard-text');
  const maxLength = services.PHONE_TEXT_MAX_LENGTH || 2000;
  const value = text != null ? String(text) : (input ? input.value : '');
  if (!value.trim()) {
    ui.showToast('请输入要发送的文字');
    if (input) input.focus();
    return null;
  }
  if (value.length > maxLength) {
    ui.showToast(`文字不能超过 ${maxLength} 字`);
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
    try {
      await services.writeToClipboard(value);
      ui.showToast('已发送到手机');
      if (input) {
        input.value = '';
        fitClipboardField(input);
        syncClearPhoneClipboardButton();
      }
      return true;
    } catch (error) {
      ui.showToast(`发送失败：${error.details || error.message}`);
      console.error('writeToClipboard error:', error);
      return false;
    }
  });
}

function runSendAndPaste(text) {
  const button = document.getElementById('send-and-paste');
  const packed = readPhoneClipboardInput(text);
  if (!packed) return Promise.resolve(false);
  const {input, value} = packed;
  return runBusy(button, async () => {
    try {
      await services.sendAndPaste(value);
      ui.showToast('已输入到手机');
      if (input) {
        input.value = '';
        fitClipboardField(input);
        syncClearPhoneClipboardButton();
      }
      return true;
    } catch (error) {
      ui.showToast(`发送失败：${error.details || error.message}`);
      console.error('sendAndPaste error:', error);
      return false;
    }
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
  syncClearPhoneClipboardResultButton();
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
  syncClearPhoneClipboardResultButton();
  button.hidden = false;
  resetCopyButton(button);
}

function copyPhoneClipboardText() {
  const result = document.getElementById('phone-clipboard-result');
  const text = result ? result.value : '';
  if (!text) {
    ui.showToast('没有可复制的文字');
    return false;
  }
  if (typeof utools === 'undefined' || typeof utools.copyText !== 'function' || utools.copyText(text) === false) {
    ui.showToast('复制失败');
    return false;
  }
  markCopiedButton(document.getElementById('copy-phone-clipboard'));
  return true;
}

function runCopyFromPhone() {
  const button = document.getElementById('phone-clipboard');
  return runBusy(button, async () => {
    try {
      const content = await services.readFromClipboard();
      if (!content) {
        ui.showToast('手机剪贴板为空或无法读取');
        resetPhoneClipboardPreview();
        return false;
      }
      showPhoneClipboardContent(content);
      return true;
    } catch (error) {
      ui.showToast(`读取失败：${error.details || error.message}`);
      console.error('readFromClipboard error:', error);
      resetPhoneClipboardPreview();
      return false;
    }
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
      ui.showToast(`截图失败：${error.details || error.message}`);
    }
  });
}

function copyScreenshotImage() {
  if (!currentScreenshotBase64) return;
  const dataUrl = `data:image/png;base64,${currentScreenshotBase64}`;
  if (typeof utools === 'undefined' || typeof utools.copyImage !== 'function' || utools.copyImage(dataUrl) === false) {
    ui.showToast('复制图片失败');
    return;
  }
  markCopiedButton(document.getElementById('screenshot-copy'));
}

function saveScreenshotImage() {
  const button = document.getElementById('screenshot-save');
  if (!currentScreenshotBase64) return;
  let savePath;
  try {
    savePath = services.pickScreenshotSavePath();
  } catch (error) {
    ui.showToast(error.message || '当前环境无法选择保存位置');
    return;
  }
  if (!savePath) return;
  return runBusy(button, async () => {
    try {
      const localPath = String(await services.saveScreenshotPng(currentScreenshotBase64, savePath));
      showSavedPath(document.getElementById('screenshot-save'), localPath);
      ui.showToast('截图已保存');
    } catch (error) {
      ui.showToast(`保存失败：${error.details || error.message}`);
    }
  });
}

// Android 11 及更早且设备上已有 YADB 时，用 YADB 截取防截屏页面，其余用 screencap。
async function captureScreenshotForDevice() {
  const sdk = typeof services.resolveTargetDeviceSdk === 'function'
    ? await services.resolveTargetDeviceSdk()
    : services.getSelectedDeviceSdk();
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
let pendingRecordLimitNotice = false;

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
  if (button) {
    button.textContent = recording ? '停止录屏' : '开始录屏';
    button.classList.toggle('btn-danger', recording);
    button.classList.toggle('btn-primary', !recording);
    if (!recording) button.disabled = false;
  }
  const showTouches = document.getElementById('screen-record-show-touches');
  if (showTouches) showTouches.disabled = Boolean(recording);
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
    runBusy(button, () => completeRecording(false));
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
    ui.showToast(error.details || error.message || '无法预览录屏');
  });
}

function showRecordingReady(result) {
  recordReadyPath = result.localPath;
  setRecordButton(false);
  setRecordTime('');
  const copyButton = document.getElementById('screen-record-copy');
  if (copyButton) copyButton.hidden = false;
  resetCopyButton(copyButton);
  resetSaveOffer(document.getElementById('screen-record-save'));
  showRecordPreview(result.localPath);
  if (result.hitLimit) {
    if (pluginVisible) ui.showToast('已达到 3 分钟上限');
    else pendingRecordLimitNotice = true;
  }
}

function completeRecording(stopRequested) {
  if (!recordCompleting) {
    recordCompleting = services.finishScreenRecord(stopRequested).then(result => {
      showRecordingReady(result);
      return result;
    }).catch(error => {
      setRecordButton(false);
      setRecordTime('');
      ui.showToast(`录屏失败：${error.details || error.message}`);
      return null;
    }).finally(() => {
      recordCompleting = null;
    });
  }
  return recordCompleting;
}

function copyScreenRecordFile() {
  const saveButton = document.getElementById('screen-record-save');
  const savedPath = saveButton ? saveButton.getAttribute('data-path') : '';
  const targetPath = savedPath || recordReadyPath;
  if (!targetPath) return;
  if (typeof utools === 'undefined' || typeof utools.copyFile !== 'function' || utools.copyFile(targetPath) === false) {
    ui.showToast('复制文件失败');
    return;
  }
  markCopiedButton(document.getElementById('screen-record-copy'));
}

function flushRecordLimitNotice() {
  if (!pendingRecordLimitNotice || !pluginVisible) return;
  pendingRecordLimitNotice = false;
  ui.showToast('已达到 3 分钟上限');
}

function resumeRecordingAfterEnter() {
  if (!services || typeof services.screenRecordStatus !== 'function') {
    flushRecordLimitNotice();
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
    runBusy(button, () => completeRecording(false));
    return;
  }
  flushRecordLimitNotice();
}

function saveScreenRecordFile() {
  if (!recordReadyPath) return;
  let savePath;
  try {
    savePath = services.pickScreenRecordSavePath();
  } catch (error) {
    ui.showToast(error.message || '当前环境无法选择保存位置');
    return;
  }
  if (!savePath) return;
  const button = document.getElementById('screen-record-save');
  return runBusy(button, async () => {
    try {
      const localPath = String(await services.saveScreenRecord(recordReadyPath, savePath));
      showSavedPath(document.getElementById('screen-record-save'), localPath);
      ui.showToast('录屏已保存');
    } catch (error) {
      ui.showToast(`保存失败：${error.details || error.message}`);
    }
  });
}

function toggleScreenRecord() {
  const button = document.getElementById('screen-record');
  if (button && button.classList.contains('btn-danger')) {
    stopRecordPoll();
    return runBusy(button, () => completeRecording(true));
  }
  pendingRecordLimitNotice = false;
  const showTouchesCheckbox = document.getElementById('screen-record-show-touches');
  const showTouches = Boolean(showTouchesCheckbox && showTouchesCheckbox.checked);
  return runBusy(button, async () => {
    try {
      await services.startScreenRecord(null, {showTouches});
      recordReadyPath = '';
      clearRecordPreview();
      const copyButton = document.getElementById('screen-record-copy');
      if (copyButton) {
        resetCopyButton(copyButton);
        copyButton.hidden = true;
      }
      const saveButton = document.getElementById('screen-record-save');
      resetSaveOffer(saveButton);
      if (saveButton) saveButton.hidden = true;
      setRecordTime('00:00');
      setRecordButton(true);
      startRecordPoll();
      return true;
    } catch (error) {
      setRecordButton(false);
      ui.showToast(`录屏失败：${error.details || error.message}`);
      return false;
    }
  }).then(started => {
    if (started) updateRecordStopLock(services.screenRecordStatus().elapsedMs);
  });
}

let currentForegroundPage = null;
let currentForegroundFragments = [];
let selectedDebugApp = null;
let cachedInstalledPackages = {deviceId: '', thirdParty: [], system: []};
let appPickerScope = 'thirdParty';
let appDebugRefreshToken = 0;
let appDebugPollTimer = null;
let appDebugPollInFlight = false;
const APP_DEBUG_POLL_MS = 1500;

function isAppDebugTabActive() {
  const phoneTools = document.getElementById('phone-tools');
  const appDebug = document.getElementById('phone-tool-app-debug');
  return Boolean(
    phoneTools && phoneTools.classList.contains('active')
    && appDebug && appDebug.classList.contains('active')
  );
}

function isAppDebugVisible() {
  return pluginVisible && !document.hidden && isAppDebugTabActive();
}

function isAppDebugModalOpen() {
  const picker = document.getElementById('app-picker-modal');
  const uninstall = document.getElementById('app-uninstall-modal');
  return Boolean((picker && !picker.hidden) || (uninstall && !uninstall.hidden));
}

function stopAppDebugPolling() {
  if (!appDebugPollTimer) return;
  clearInterval(appDebugPollTimer);
  appDebugPollTimer = null;
}

function startAppDebugPolling() {
  stopAppDebugPolling();
  if (!isAppDebugVisible()) return;
  appDebugPollTimer = setInterval(() => {
    if (!isAppDebugVisible()) {
      stopAppDebugPolling();
      return;
    }
    if (appDebugPollInFlight || isAppDebugModalOpen()) return;
    pollAppDebugForeground();
  }, APP_DEBUG_POLL_MS);
}

function syncAppDebugPolling() {
  if (isAppDebugVisible()) startAppDebugPolling();
  else stopAppDebugPolling();
}

function copyAppDebugText(text) {
  const value = String(text || '').trim();
  if (!value) return;
  if (typeof utools === 'undefined' || typeof utools.copyText !== 'function' || utools.copyText(value) === false) {
    ui.showToast('复制失败');
    return;
  }
  ui.showToast('已复制');
}

function setSelectedDebugApp(target) {
  selectedDebugApp = target && target.packageName
    ? {
      deviceId: target.deviceId || null,
      packageName: target.packageName,
      isSystem: Boolean(target.isSystem)
    }
    : null;
  const pkgEl = document.getElementById('app-debug-target-pkg');
  const badgeEl = document.getElementById('app-debug-target-badge');
  const systemHint = document.getElementById('app-debug-system-hint');
  if (pkgEl) {
    if (selectedDebugApp) {
      pkgEl.textContent = selectedDebugApp.packageName;
      pkgEl.classList.remove('is-empty');
      pkgEl.setAttribute('data-tip', '点击复制');
    } else {
      pkgEl.textContent = '未选择应用';
      pkgEl.classList.add('is-empty');
      pkgEl.removeAttribute('data-tip');
    }
  }
  if (badgeEl) badgeEl.hidden = !(selectedDebugApp && selectedDebugApp.isSystem);
  if (systemHint) systemHint.hidden = !(selectedDebugApp && selectedDebugApp.isSystem);

  const actionsBox = document.getElementById('app-debug-actions');
  if (actionsBox) {
    actionsBox.querySelectorAll('button').forEach(btn => {
      if (!selectedDebugApp) {
        btn.disabled = true;
      } else if (selectedDebugApp.isSystem) {
        btn.disabled = btn.getAttribute('data-allow-system') !== '1';
      } else {
        btn.disabled = false;
      }
    });
  }
}

function renderAppDebugFragments(fragments) {
  const row = document.getElementById('app-debug-fragment-row');
  const container = document.getElementById('app-debug-fragments');
  if (!row || !container) return;
  const list = Array.isArray(fragments) ? fragments.filter(Boolean) : [];
  currentForegroundFragments = list;
  container.textContent = '';
  if (!list.length) {
    row.hidden = true;
    return;
  }
  list.forEach(name => {
    const item = document.createElement('code');
    item.className = 'app-debug-fragment-item copyable';
    item.setAttribute('data-tip', '点击复制');
    item.textContent = name;
    item.addEventListener('click', () => copyAppDebugText(name));
    container.appendChild(item);
  });
  row.hidden = false;
}

function showAppDebugEmpty(message) {
  currentForegroundPage = null;
  const empty = document.getElementById('app-debug-empty');
  const info = document.getElementById('app-debug-info');
  if (empty) {
    empty.textContent = message || '没有找到已连接的设备。';
    empty.hidden = false;
  }
  if (info) info.hidden = true;
  renderAppDebugFragments([]);
}

function applyForegroundPageInfo(info, token) {
  currentForegroundPage = info;
  const empty = document.getElementById('app-debug-empty');
  const panel = document.getElementById('app-debug-info');
  const pkgEl = document.getElementById('app-debug-package');
  const actEl = document.getElementById('app-debug-activity');
  if (empty) empty.hidden = true;
  if (pkgEl) pkgEl.textContent = info.packageName;
  if (actEl) actEl.textContent = info.activity;
  if (panel) panel.hidden = false;
  renderAppDebugFragments([]);

  // 切换设备时清空旧设备的选中包与已缓存应用列表
  if (selectedDebugApp && selectedDebugApp.deviceId && selectedDebugApp.deviceId !== info.deviceId) {
    setSelectedDebugApp(null);
  }
  if (cachedInstalledPackages.deviceId && cachedInstalledPackages.deviceId !== info.deviceId) {
    cachedInstalledPackages = {deviceId: '', thirdParty: [], system: []};
  }

  // 异步补充可见 Fragment，不阻塞包名与 Activity 展示；无 Fragment 时保持隐藏
  if (typeof services.getForegroundFragments === 'function') {
    services.getForegroundFragments(info.deviceId, info)
      .then(fragments => {
        if (token !== appDebugRefreshToken) return;
        renderAppDebugFragments(fragments);
      })
      .catch(() => {});
  }

  // 若尚未手动选择目标应用，且当前前台恰好是第三方应用，自动默认选中它
  if (!selectedDebugApp && typeof services.listInstalledPackages === 'function') {
    services.listInstalledPackages(info.deviceId)
      .then(res => {
        if (token !== appDebugRefreshToken) return;
        cachedInstalledPackages = res;
        if (!selectedDebugApp && res.thirdParty.includes(info.packageName)) {
          setSelectedDebugApp({
            deviceId: info.deviceId,
            packageName: info.packageName,
            isSystem: false
          });
        }
      })
      .catch(() => {});
  }
}

async function pollAppDebugForeground() {
  if (!services || typeof services.getForegroundApp !== 'function') return;
  appDebugPollInFlight = true;
  try {
    const info = await services.getForegroundApp();
    if (!isAppDebugVisible()) return;
    const unchanged = currentForegroundPage
      && currentForegroundPage.deviceId === info.deviceId
      && currentForegroundPage.packageName === info.packageName
      && currentForegroundPage.activity === info.activity;
    if (!unchanged) {
      const token = ++appDebugRefreshToken;
      applyForegroundPageInfo(info, token);
      return;
    }
    if (typeof services.getForegroundFragments === 'function') {
      const fragments = await services.getForegroundFragments(info.deviceId, info).catch(() => null);
      if (!isAppDebugVisible() || !Array.isArray(fragments)) return;
      if (fragments.join('\n') !== currentForegroundFragments.join('\n')) {
        renderAppDebugFragments(fragments);
      }
    }
  } catch (error) {
    if (!isAppDebugVisible()) return;
    if (currentForegroundPage) {
      showAppDebugEmpty(error.details || error.message || '未识别到当前前台页面');
    }
  } finally {
    appDebugPollInFlight = false;
  }
}

function refreshAppDebugPage() {
  if (!services || typeof services.getForegroundApp !== 'function') return Promise.resolve();
  const button = document.getElementById('app-debug-refresh');
  const token = ++appDebugRefreshToken;
  return runBusy(button, async () => {
    try {
      const info = await services.getForegroundApp();
      if (token !== appDebugRefreshToken) return;
      applyForegroundPageInfo(info, token);
    } catch (error) {
      if (token !== appDebugRefreshToken) return;
      showAppDebugEmpty(error.details || error.message || '未识别到当前前台页面');
    }
  });
}

function setAppPickerScope(scope) {
  appPickerScope = scope === 'system' ? 'system' : 'thirdParty';
  const modal = document.getElementById('app-picker-modal');
  if (modal) {
    modal.querySelectorAll('[data-app-scope]').forEach(btn => {
      btn.classList.toggle('active', btn.getAttribute('data-app-scope') === appPickerScope);
    });
  }
  const desc = document.getElementById('app-picker-desc');
  if (desc) {
    desc.textContent = appPickerScope === 'system'
      ? '系统应用仅支持应用详情、分析 APK 与导出 APK，危险操作会自动禁用。'
      : '第三方应用支持全部调试操作。';
  }
  const search = document.getElementById('app-picker-search');
  renderAppPickerList(search ? search.value : '');
}

function renderAppPickerList(keyword = '') {
  const listEl = document.getElementById('app-picker-list');
  if (!listEl) return;
  const query = String(keyword || '').trim().toLowerCase();
  const isSystemScope = appPickerScope === 'system';
  const fgPkg = currentForegroundPage && currentForegroundPage.deviceId === cachedInstalledPackages.deviceId
    ? currentForegroundPage.packageName
    : '';
  let packages = (isSystemScope ? cachedInstalledPackages.system : cachedInstalledPackages.thirdParty).slice();
  if (query) {
    packages = packages.filter(pkg => pkg.toLowerCase().includes(query));
  }
  if (fgPkg && packages.includes(fgPkg)) {
    packages = [fgPkg, ...packages.filter(pkg => pkg !== fgPkg)];
  }

  listEl.textContent = '';
  if (!packages.length) {
    const empty = document.createElement('div');
    empty.className = 'app-picker-empty';
    empty.textContent = query
      ? (isSystemScope ? '没有匹配的系统应用' : '没有匹配的第三方应用')
      : (isSystemScope ? '未找到系统应用' : '未找到已安装的第三方应用');
    listEl.appendChild(empty);
    return;
  }

  packages.forEach(pkg => {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'app-picker-item';
    if (selectedDebugApp && selectedDebugApp.packageName === pkg) {
      item.classList.add('is-selected');
    }
    const name = document.createElement('span');
    name.className = 'app-picker-item-name';
    name.textContent = pkg;
    item.appendChild(name);
    if (pkg === fgPkg) {
      const badge = document.createElement('span');
      badge.className = 'app-picker-badge';
      badge.textContent = '前台';
      item.appendChild(badge);
    } else if (isSystemScope) {
      const badge = document.createElement('span');
      badge.className = 'app-picker-badge is-system';
      badge.textContent = '系统';
      item.appendChild(badge);
    }
    item.addEventListener('click', () => {
      setSelectedDebugApp({
        deviceId: cachedInstalledPackages.deviceId,
        packageName: pkg,
        isSystem: isSystemScope
      });
      closeAppPickerModal();
    });
    listEl.appendChild(item);
  });
}

async function loadAppPickerPackages(button) {
  const listEl = document.getElementById('app-picker-list');
  const search = document.getElementById('app-picker-search');
  const hasCached = cachedInstalledPackages.thirdParty.length > 0 || cachedInstalledPackages.system.length > 0;
  if (!hasCached && listEl) {
    listEl.textContent = '';
    const loading = document.createElement('div');
    loading.className = 'app-picker-empty';
    loading.textContent = '正在读取应用列表...';
    listEl.appendChild(loading);
  }
  const run = async () => {
    try {
      const res = await services.listInstalledPackages();
      cachedInstalledPackages = res;
      renderAppPickerList(search ? search.value : '');
    } catch (error) {
      const message = error.details || error.message || '读取应用列表失败';
      if (hasCached) {
        ui.showToast(message);
      } else if (listEl) {
        listEl.textContent = '';
        const errEl = document.createElement('div');
        errEl.className = 'app-picker-empty';
        errEl.textContent = message;
        listEl.appendChild(errEl);
      }
    }
  };
  return button ? runBusy(button, run) : run();
}

function openAppPickerModal() {
  const search = document.getElementById('app-picker-search');
  if (search) search.value = '';
  const activeDeviceId = typeof services.getSelectedDeviceId === 'function'
    ? services.getSelectedDeviceId()
    : '';
  if (activeDeviceId && cachedInstalledPackages.deviceId && cachedInstalledPackages.deviceId !== activeDeviceId) {
    cachedInstalledPackages = {deviceId: '', thirdParty: [], system: []};
  }
  setAppPickerScope(selectedDebugApp && selectedDebugApp.isSystem ? 'system' : 'thirdParty');
  ui.openModal('app-picker-modal');
  requestAnimationFrame(() => {
    if (search) search.focus();
  });
  loadAppPickerPackages(document.getElementById('app-picker-refresh'));
}

function closeAppPickerModal() {
  const modal = document.getElementById('app-picker-modal');
  if (modal) modal.hidden = true;
}

function initAppPickerModal() {
  const modal = document.getElementById('app-picker-modal');
  if (!modal) return;
  const search = document.getElementById('app-picker-search');
  const refreshBtn = document.getElementById('app-picker-refresh');
  document.getElementById('app-picker-cancel').addEventListener('click', closeAppPickerModal);
  modal.querySelector('[data-app-picker-dismiss]').addEventListener('click', closeAppPickerModal);
  ui.registerEscapeHandler('app-picker-modal', closeAppPickerModal);
  modal.querySelectorAll('[data-app-scope]').forEach(btn => {
    btn.addEventListener('click', () => setAppPickerScope(btn.getAttribute('data-app-scope')));
  });
  if (search) {
    search.addEventListener('input', () => renderAppPickerList(search.value));
  }
  if (refreshBtn) {
    refreshBtn.addEventListener('click', () => loadAppPickerPackages(refreshBtn));
  }
}

function runAppDebugAction(button, task, successMessage, options = {}) {
  if (!selectedDebugApp || !selectedDebugApp.packageName) {
    ui.showToast('请先选择要调试的应用');
    return;
  }
  if (selectedDebugApp.isSystem && !options.allowSystem) {
    ui.showToast('系统应用不支持此操作');
    return;
  }
  const {packageName, deviceId} = selectedDebugApp;
  return runBusy(button, async () => {
    try {
      await task(packageName, deviceId);
      ui.showToast(successMessage);
    } catch (error) {
      ui.showToast(`操作失败：${error.details || error.message}`);
    }
  });
}

function runAppDebugPermissions(button, action) {
  if (!selectedDebugApp || !selectedDebugApp.packageName) {
    ui.showToast('请先选择要调试的应用');
    return;
  }
  if (selectedDebugApp.isSystem) {
    ui.showToast('系统应用不支持修改权限');
    return;
  }
  const {packageName, deviceId} = selectedDebugApp;
  const isGrant = action === 'grant';
  const fn = isGrant ? services.grantAppPermissions : services.revokeAppPermissions;
  return runBusy(button, async () => {
    try {
      const res = await fn(packageName, deviceId);
      if (!res.total) {
        ui.showToast(isGrant ? '所有运行时权限均已授予' : '没有可撤销的运行时权限');
        return;
      }
      if (!res.changed) {
        ui.showToast(isGrant ? '未能授予权限（可能为受限权限）' : '未能撤销权限（可能为系统固定权限）');
        return;
      }
      ui.showToast(isGrant ? `已授予 ${res.changed} 项运行时权限` : `已撤销 ${res.changed} 项运行时权限`);
    } catch (error) {
      ui.showToast(`权限操作失败：${error.details || error.message}`);
    }
  });
}

function analyzeSelectedDebugApp(button) {
  if (!selectedDebugApp || !selectedDebugApp.packageName) {
    ui.showToast('请先选择要分析的应用');
    return;
  }
  const {packageName, deviceId} = selectedDebugApp;
  return runBusy(button, async () => {
    try {
      const result = await services.pullAppApkForAnalyze(packageName, deviceId);
      prepareSelectedApk('analyze', result.localPath);
      await enterFeature('analyze-apk', () =>
        runAnalyzeApk(result.localPath, document.getElementById('select-analyze-apk'))
      );
    } catch (error) {
      ui.showToast(`分析失败：${error.details || error.message}`);
    }
  });
}

function exportCurrentAppApk(button) {
  if (!selectedDebugApp || !selectedDebugApp.packageName) {
    ui.showToast('请先选择要导出的应用');
    return;
  }
  const {packageName, deviceId} = selectedDebugApp;
  return runBusy(button, async () => {
    try {
      const info = await services.inspectPackageApkPaths(packageName, deviceId);
      const savePath = services.pickExportApkSavePath(info.defaultFileName, info.isSplit);
      if (!savePath) return;
      const result = await services.exportAppApk(packageName, savePath, deviceId);
      if (result.isSplit) {
        ui.showToast(`已导出 ${result.count} 个分包为 APKS`);
      } else {
        ui.showToast('APK 已导出');
      }
      if (typeof utools !== 'undefined' && typeof utools.shellShowItemInFolder === 'function') {
        utools.shellShowItemInFolder(result.localPath);
      }
    } catch (error) {
      ui.showToast(`导出失败：${error.details || error.message}`);
    }
  });
}

let appUninstallContext = null;

function openAppUninstallModal() {
  if (!selectedDebugApp || !selectedDebugApp.packageName) {
    ui.showToast('请先选择要卸载的应用');
    return;
  }
  if (selectedDebugApp.isSystem) {
    ui.showToast('系统应用不支持卸载');
    return;
  }
  appUninstallContext = {
    packageName: selectedDebugApp.packageName,
    deviceId: selectedDebugApp.deviceId
  };
  const msg = document.getElementById('app-uninstall-message');
  if (msg) {
    msg.textContent = `确认卸载 ${appUninstallContext.packageName} 吗？卸载后应用及其数据将被移除。`;
  }
  ui.openModal('app-uninstall-modal');
  requestAnimationFrame(() => {
    const cancelBtn = document.getElementById('app-uninstall-cancel');
    if (cancelBtn) cancelBtn.focus();
  });
}

function closeAppUninstallModal() {
  const modal = document.getElementById('app-uninstall-modal');
  if (modal) modal.hidden = true;
  appUninstallContext = null;
}

function initAppUninstallModal() {
  const modal = document.getElementById('app-uninstall-modal');
  if (!modal) return;
  const confirm = document.getElementById('app-uninstall-confirm');
  document.getElementById('app-uninstall-cancel').addEventListener('click', closeAppUninstallModal);
  modal.querySelector('[data-app-uninstall-dismiss]').addEventListener('click', closeAppUninstallModal);
  ui.registerEscapeHandler('app-uninstall-modal', closeAppUninstallModal);
  confirm.addEventListener('click', () => {
    if (!appUninstallContext) return;
    const {packageName, deviceId} = appUninstallContext;
    runBusy(confirm, async () => {
      try {
        await services.uninstallApp(packageName, deviceId);
        closeAppUninstallModal();
        if (selectedDebugApp && selectedDebugApp.packageName === packageName) {
          setSelectedDebugApp(null);
        }
        cachedInstalledPackages.thirdParty = cachedInstalledPackages.thirdParty.filter(p => p !== packageName);
        ui.showToast('已卸载应用');
      } catch (error) {
        ui.showToast(`卸载失败：${error.details || error.message}`);
      }
    });
  });
}
