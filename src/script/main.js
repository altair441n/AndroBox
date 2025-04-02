// 全局 services 变量
let services;

document.addEventListener('DOMContentLoaded', () => {
  // 获取 services 对象
  services = window.services;
  // 初始化
  init();
  // 绑定所有事件监听器
  bindEvents();
});

function init() {
  // 初始化深色模式
  services.initDarkMode();
  // 初始化标签页
  services.initTabs();
  // 加载环境变量 PATH
  services.loadEnvPath();
  // 初始化检查和加载
  services.startDeviceMonitor();
  services.setPlaceholdersByPlatform();
  services.checkAdbStatus();
  services.checkAaptStatus();

  initPaths();
  initDropZones();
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
    // 安装 APK
    services.handleInstallApk(apkPath);
  }, services);

  // 分析 APK 拖放区
  services.initDropZone('analyze-drop-zone', (apkPath) => {
    // 显示选择的文件
    const filename = apkPath.split(/[\\/]/).pop();
    document.getElementById('selected-analyze-file').textContent = '已选择: ' + filename;
    // 分析 APK
    services.analyzeAndDisplayApkInfo(apkPath);
  }, services);
}

// 绑定所有事件监听器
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
      // 安装 APK
      services.handleInstallApk(apkPath);
    }
  });

  // 处理分析 APK 文件选择
  document.getElementById('select-analyze-apk').addEventListener('click', function () {
    const result = utools.showOpenDialog({
      title: '选择 APK 文件',
      filters: [{name: 'APK 文件', extensions: ['apk']}],
      properties: ['openFile']
    });

    if (result && result.length > 0) {
      const apkPath = result[0];
      // 显示选择的文件
      const filename = apkPath.split(/[\\/]/).pop();
      document.getElementById('selected-analyze-file').textContent = '已选择: ' + filename;
      // 直接使用 services 分析 APK
      services.analyzeAndDisplayApkInfo(apkPath);
    }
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

      // 安装 APK
      services.handleInstallApk(apkPath);
    } else if (code === 'analyze_apk' && type === 'files') {
      // 切换到分析 APK 标签页
      services.switchToTab('analyze-apk');

      // 获取 APK 文件路径
      const apkPath = payload[0].path;

      // 显示选择的文件
      const filename = apkPath.split(/[\\/]/).pop();
      document.getElementById('selected-analyze-file').textContent = '已选择: ' + filename;

      // 直接使用 services 分析 APK
      services.analyzeAndDisplayApkInfo(apkPath);
    }
  });
}