// 全局 services 变量
let services;

// 页面加载后初始化功能
document.addEventListener('DOMContentLoaded', init);

function init() {
  // 获取 services 对象
  services = window.services;

  // 初始化深色模式
  services.initDarkMode();
  // 初始化标签页
  services.initTabs();
  // 更新标签页图标
  updateTabIcons();
  // 加载环境变量 PATH
  services.loadEnvPath();
  // 初始化检查和加载
  services.startDeviceMonitor();
  services.setPlaceholdersByPlatform();
  services.checkAdbStatus();
  services.checkAaptStatus();

  initPaths();
  initDropZones();
  initInstallOptions();
  initIconObservers();

  // 初始检查设备连接状态
  const devices = services.getConnectedDevices();
  if (devices.length === 0) {
    // 没有设备连接时，隐藏设备信息，显示警告
    document.getElementById('install-current-device').style.display = 'none';
    document.getElementById('install-no-device').style.display = 'block';
  } else {
    // 有设备连接时，显示设备信息，隐藏警告
    document.getElementById('install-current-device').style.display = 'block';
    document.getElementById('install-no-device').style.display = 'none';
  }

  // 绑定所有事件监听器
  bindEvents();
}

// 初始化图标观察器（监听暗黑模式变化和标签页切换）
function initIconObservers() {
  // 监听暗黑模式变化
  const body = document.body;
  const observer = new MutationObserver(mutations => {
    mutations.forEach(mutation => {
      if (mutation.attributeName === 'class') {
        updateTabIcons();
      }
    });
  });
  observer.observe(body, {attributes: true});

  // 监听 Tab 切换事件
  const tabContainer = document.querySelector('.tab-buttons');
  if (tabContainer) {
    tabContainer.addEventListener('click', (e) => {
      const button = e.target.closest('.tab-button');
      if (button) {
        setTimeout(updateTabIcons, 0);
      }
    });
  }
}

// 更新标签页图标
function updateTabIcons() {
  const isDarkMode = document.body.classList.contains('dark-mode');
  const tabButtons = document.querySelectorAll('.tab-button');
  tabButtons.forEach(button => {
    const icon = button.querySelector('.tab-icon');
    if (!icon) return;

    const iconName = icon.dataset.iconName;
    const isActive = button.classList.contains('active');

    // 根据当前模式和激活状态选择图标
    const iconStyle = isActive ? 'fill' : 'line';
    const themeMode = isDarkMode ? 'dark' : 'light';
    
    // 特殊处理 settings-line-dark，它是 png 格式
    if (iconName === 'settings' && iconStyle === 'line' && themeMode === 'dark') {
      icon.src = `res/img/${iconName}-${iconStyle}-${themeMode}.png`;
    } else {
      icon.src = `res/img/${iconName}-${iconStyle}-${themeMode}.svg`;
    }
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

function initPaths() {
  const config = services.loadConfig();
  if (config.adbPath) {
    document.getElementById('adb-path').value = config.adbPath;
  }
  if (config.aaptPath) {
    document.getElementById('aapt-path').value = config.aaptPath;
  }
}

// 初始化文件拖放功能
function initDropZones() {
  // 安装 APK 拖放区
  services.initDropZone('install-drop-zone', (apkPath) => {
    // 显示选择的文件
    const filename = apkPath.split(/[\\/]/).pop();
    document.getElementById('selected-install-file').textContent = '已选择: ' + filename;
    // 使"重新安装"按钮可用并显示，并记录当前文件
    const reinstallBtn = document.getElementById('reinstall-apk-btn');
    if (reinstallBtn) {
      reinstallBtn.disabled = false;
      reinstallBtn.dataset.apkPath = apkPath;
      reinstallBtn.style.display = '';
    }
    // 安装 APK
    services.installApk(apkPath);
  }, services);

  // 分析 APK 拖放区
  services.initDropZone('analyze-drop-zone', (apkPath) => {
    // 显示选择的文件
    const filename = apkPath.split(/[\\/]/).pop();
    document.getElementById('selected-analyze-file').textContent = '已选择: ' + filename;
    // 使"重新分析"按钮可用并显示，并记录当前文件
    const reanalyzeBtn = document.getElementById('reanalyze-apk-btn');
    if (reanalyzeBtn) {
      reanalyzeBtn.disabled = false;
      reanalyzeBtn.dataset.apkPath = apkPath;
      reanalyzeBtn.style.display = '';
    }
    // 分析 APK
    services.analyzeApk(apkPath);
  }, services);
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
      // 显示选择的文件
      const filename = apkPath.split(/[\\/]/).pop();
      document.getElementById('selected-install-file').textContent = '已选择: ' + filename;
      // 使"重新安装"按钮可用并显示，并记录当前文件
      const reinstallBtn = document.getElementById('reinstall-apk-btn');
      if (reinstallBtn) {
        reinstallBtn.disabled = false;
        reinstallBtn.dataset.apkPath = apkPath;
        reinstallBtn.style.display = '';
      }
      // 安装 APK
      services.installApk(apkPath);
    }
  });

  // 重新安装 APK 按钮逻辑
  document.getElementById('reinstall-apk-btn').addEventListener('click', function () {
    const apkPath = this.dataset.apkPath;
    if (!apkPath) return;
    services.installApk(apkPath);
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
      // 显示选择的文件
      const filename = apkPath.split(/[\\/]/).pop();
      document.getElementById('selected-analyze-file').textContent = '已选择: ' + filename;
      // 使"重新分析"按钮可用并显示，并记录当前文件
      const reanalyzeBtn = document.getElementById('reanalyze-apk-btn');
      if (reanalyzeBtn) {
        reanalyzeBtn.disabled = false;
        reanalyzeBtn.dataset.apkPath = apkPath;
        reanalyzeBtn.style.display = '';
      }
      // 分析 APK
      services.analyzeApk(apkPath);
    }
  });

  // 重新分析 APK 按钮逻辑
  document.getElementById('reanalyze-apk-btn').addEventListener('click', function () {
    const apkPath = this.dataset.apkPath;
    if (!apkPath) return;
    services.analyzeApk(apkPath);
  });

  // 保存设置
  document.getElementById('save-settings').addEventListener('click', function () {
    try {
      const adbPath = document.getElementById('adb-path').value.trim();
      const aaptPath = document.getElementById('aapt-path').value.trim();

      // 保存设置到本地文件
      const config = services.loadConfig();
      config.adbPath = adbPath;
      config.aaptPath = aaptPath;

      services.saveConfig(config);
      services.showToast('设置已保存');

      // 重新检查状态
      services.checkAdbStatus();
      services.checkAaptStatus();
    } catch (error) {
      console.error('保存设置出错:', error);
      services.showToast('保存设置失败');
    }
  });

  // 刷新设备按钮
  document.getElementById('refresh-devices').addEventListener('click', function () {
    services.refreshDeviceList();
    services.showToast('设备列表已刷新');
  });

  // 监听插件进入事件
  utools.onPluginEnter(({code, type, payload}) => {
    if (code === 'install_apk' && type === 'files') {
      // 切换到安装 APK 标签页
      services.switchToTab('install-apk');

      // 获取 APK 文件路径
      const apkPath = payload[0].path;

      // 显示选择的文件
      const filename = apkPath.split(/[\\/]/).pop();
      document.getElementById('selected-install-file').textContent = '已选择: ' + filename;

      // 使"重新安装"按钮可用并显示，并记录当前文件
      const reinstallBtn = document.getElementById('reinstall-apk-btn');
      if (reinstallBtn) {
        reinstallBtn.disabled = false;
        reinstallBtn.dataset.apkPath = apkPath;
        reinstallBtn.style.display = '';
      }

      // 安装 APK
      services.installApk(apkPath);
    } else if (code === 'analyze_apk' && type === 'files') {
      // 切换到分析 APK 标签页
      services.switchToTab('analyze-apk');

      // 获取 APK 文件路径
      const apkPath = payload[0].path;

      // 显示选择的文件
      const filename = apkPath.split(/[\\/]/).pop();
      document.getElementById('selected-analyze-file').textContent = '已选择: ' + filename;

      // 使"重新分析"按钮可用并显示，并记录当前文件
      const reanalyzeBtn = document.getElementById('reanalyze-apk-btn');
      if (reanalyzeBtn) {
        reanalyzeBtn.disabled = false;
        reanalyzeBtn.dataset.apkPath = apkPath;
        reanalyzeBtn.style.display = '';
      }

      // 分析 APK
      services.analyzeApk(apkPath);
    } else if (code === 'input_text' && type === 'over') {
     // 输入文本
     services.inputText(payload);
   } else if (code === 'write_to_clipboard' && type === 'over') {
     // 写入剪贴板
     services.writeToClipboard(payload);
   } else if (code === 'read_from_clipboard') {
     // 读取剪贴板
     services.readFromClipboard();
   }
  });
}