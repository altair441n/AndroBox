// 全局 services 变量
let services;

document.addEventListener('DOMContentLoaded', () => {
  // 获取 services 对象
  services = window.services;

  // 初始化深色模式
  services.initDarkMode();

  // 初始化标签页
  services.initTabs();

  // 加载环境变量 PATH
  services.loadEnvPath();

  // 初始化检查和加载
  services.setPlaceholdersByPlatform();
  services.checkAdbStatus();
  services.checkAaptStatus();
  services.refreshDeviceList();

  // 加载保存的设置
  const config = services.loadConfig();
  if (config.adbPath) {
    document.getElementById('adb-path').value = config.adbPath;
  }
  if (config.aaptPath) {
    document.getElementById('aapt-path').value = config.aaptPath;
  }

  // 绑定所有事件监听器
  bindEvents();
});

// 安装 APK 文件
function installApk(apkPath) {
  // 清除之前的错误信息
  const apkCard = document.querySelector('#install-apk .card');
  const previousMessages = apkCard.querySelectorAll('.alert-danger, .alert-success');
  previousMessages.forEach(message => message.remove());

  // 隐藏命令行输出
  document.getElementById('install-output').style.display = 'none';

  // 显示加载中
  services.showLoading(apkCard, '正在安装 APK...');

  // 安装 APK
  services.installApk(apkPath)
    .then(result => {
      // 移除加载提示
      services.removeLoading();

      // 根据结果显示提示或错误
      if (result.includes('Success') || result.includes('成功')) {
        // 显示成功提示
        const successDiv = document.createElement('div');
        successDiv.innerHTML = `<strong>成功:</strong> APK 安装成功`;
        successDiv.className = 'alert alert-success';
        apkCard.appendChild(successDiv);
      } else {
        // 显示警告信息
        services.showError(apkCard, '安装可能失败，请检查设备连接状态', 0); // 0 表示不自动移除
      }
    })
    .catch(error => {
      // 移除加载提示
      services.removeLoading();

      // 显示错误信息（不会自动移除）
      services.showError(apkCard, '安装失败: ' + error, 0); // 0 表示不自动移除
      console.error('安装 APK 出错:', error);
    });
}

// 绑定所有事件监听器
function bindEvents() {
  // 处理安装 APK 文件选择
  document.getElementById('select-install-apk').addEventListener('click', function () {
    const result = utools.showOpenDialog({
      title: '选择 APK 文件',
      filters: [{name: 'APK 文件', extensions: ['apk']}],
      properties: ['openFile']
    });

    if (result && result.length > 0) {
      const apkPath = result[0];
      // 显示选择的文件
      const filename = apkPath.split(/[\\/]/).pop();
      document.getElementById('selected-install-file').textContent = '已选择: ' + filename;
      // 安装 APK
      installApk(apkPath);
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

  // 刷新设备列表按钮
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
      installApk(apkPath);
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