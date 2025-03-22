document.addEventListener('DOMContentLoaded', () => {
  const services = window.services

  // 初始化深色模式
  services.initDarkMode();

  // 初始化标签页
  services.initTabs();

  // 加载环境变量 PATH
  services.loadEnvPath();

  // 分析 APK 并显示信息的公共函数
  function analyzeAndDisplayApkInfo(apkPath) {
    // 清除之前的错误信息
    const apkCard = document.querySelector('#analyze-apk .card');
    const previousMessages = apkCard.querySelectorAll('.alert-danger, .alert-success');
    previousMessages.forEach(message => message.remove());

    // 隐藏之前的结果
    document.getElementById('apk-info').style.display = 'none';

    // 显示加载中
    services.showLoading(apkCard, '正在分析 APK 文件...');

    // 获取 APK 信息
    return services.getApkInfo(apkPath)
      .then(info => {
        // 移除加载提示
        services.removeLoading();

        // 显示 APK 基本信息
        const iconImg = document.getElementById('apk-icon-img');
        const iconLoading = document.getElementById('apk-icon-loading');
        const iconPlaceholder = document.getElementById('apk-icon-placeholder');

        // 显示图标加载状态
        iconImg.style.display = 'none';
        iconLoading.style.display = 'block';
        iconPlaceholder.style.display = 'none';

        if (info.iconBase64) {
          console.log('获取到 APK 图标，准备显示...');
          // 预加载图片
          const tempImg = new Image();
          tempImg.onload = function () {
            // 图片加载成功
            console.log('图标加载成功');
            iconImg.src = info.iconBase64;
            iconImg.style.display = 'block';
            iconLoading.style.display = 'none';
            iconPlaceholder.style.display = 'none';
          };
          tempImg.onerror = function () {
            // 图片加载失败
            console.error('图标加载失败');
            iconImg.style.display = 'none';
            iconLoading.style.display = 'none';
            iconPlaceholder.style.display = 'flex';
          };
          tempImg.src = info.iconBase64;
        } else {
          // 没有图标数据
          console.log('未获取到 APK 图标数据');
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
        document.getElementById('apk-size').textContent = info.fileSize || '未知';

        // 显示签名信息
        document.getElementById('apk-signature-md5').textContent = services.formatHash(info.signatureMd5) || '未知';
        document.getElementById('apk-signature-sha1').textContent = services.formatHash(info.signatureSha1) || '未知';
        document.getElementById('apk-signature-sha256').textContent = services.formatHash(info.signatureSha256) || '未知';

        // 显示权限列表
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

        // 显示 APK 信息区域
        document.getElementById('apk-info').style.display = 'block';

        return info;
      })
      .catch(error => {
        // 移除加载提示
        services.removeLoading();

        // 显示错误信息（不会自动移除）
        showError(apkCard, '分析失败: ' + error, 0); // 0 表示不自动移除
        console.error('分析 APK 出错:', error);
        throw error; // 继续抛出错误以便调用者处理
      });
  }

  // 检查 ADB 状态
  function checkAdbStatus() {
    const adbStatus = document.getElementById('adb-status');
    services.showLoading(adbStatus, '正在检查 ADB 环境...');

    const result = services.checkAdbInPath();

    if (result.installed) {
      adbStatus.innerHTML = `<strong>ADB 已安装!</strong> 版本: ${result.version}`;
      adbStatus.className = 'alert alert-success';
    } else {
      adbStatus.innerHTML = `<strong>ADB 未安装或未添加到环境变量!</strong> 请在设置中配置 ADB 路径。`;
      adbStatus.className = 'alert alert-danger';
    }
  }

  // 检查 AAPT 状态
  function checkAaptStatus() {
    const aaptStatus = document.getElementById('aapt-status');
    services.showLoading(aaptStatus, '正在检查 AAPT 环境...');

    const result = services.checkAaptInPath();

    if (result.installed) {
      aaptStatus.innerHTML = `<strong>AAPT 已安装!</strong> 版本: ${result.version}`;
      aaptStatus.className = 'alert alert-success';
    } else {
      aaptStatus.innerHTML = `<strong>AAPT 未安装或未添加到环境变量!</strong> 请在设置中配置 AAPT 路径。`;
      aaptStatus.className = 'alert alert-danger';
    }
  }

  // 刷新设备列表
  function refreshDeviceList() {
    const deviceList = document.getElementById('device-list');
    services.showLoading(deviceList, '正在加载设备列表...');

    try {
      const devices = services.getConnectedDevices();

      if (devices.length === 0) {
        deviceList.innerHTML = '<div class="alert alert-warning">没有找到已连接的设备。</div>';
        return;
      }

      let html = '';
      devices.forEach(device => {
        html += `
            <div class="device-item">
              <div class="device-info">
                <div class="device-info-item">
                  <span class="device-info-label">设备 ID</span>
                  <span class="device-info-value">${device.id}</span>
                </div>
                <div class="device-info-item">
                  <span class="device-info-label">Android 版本</span>
                  <span class="device-info-value">${device.androidVersion || '未知'}</span>
                </div>
                <div class="device-info-item">
                  <span class="device-info-label">SDK 版本</span>
                  <span class="device-info-value">${device.sdkVersion || '未知'}</span>
                </div>
                <div class="device-info-item">
                  <span class="device-info-label">设备名称</span>
                  <span class="device-info-value">${device.deviceName || '未知'}</span>
                </div>
                <div class="device-info-item">
                  <span class="device-info-label">设备型号</span>
                  <span class="device-info-value">${device.model || '未知'}</span>
                </div>
                <div class="device-info-item">
                  <span class="device-info-label">制造商</span>
                  <span class="device-info-value">${device.manufacturer || '未知'}</span>
                </div>
                <div class="device-info-item">
                  <span class="device-info-label">CPU 架构</span>
                  <span class="device-info-value">${device.cpuAbi || '未知'}</span>
                </div>
                <div class="device-info-item">
                  <span class="device-info-label">屏幕分辨率</span>
                  <span class="device-info-value">${device.screenResolution || '未知'}</span>
                </div>
                <div class="device-info-item">
                  <span class="device-info-label">电池电量</span>
                  <span class="device-info-value">${device.batteryLevel || '未知'}</span>
                </div>
              </div>
            </div>
          `;
      });

      deviceList.innerHTML = html;
    } catch (error) {
      console.error('刷新设备列表出错:', error);
      deviceList.innerHTML = '<div class="alert alert-danger">获取设备列表失败，请检查 ADB 连接。</div>';
    }
  }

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
      const selectedFile = document.getElementById('selected-install-file');
      selectedFile.textContent = '已选择: ' + apkPath.split('/').pop().split('\\').pop();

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
            showError(apkCard, '安装可能失败，请检查设备连接状态', 0); // 0 表示不自动移除
          }
        })
        .catch(error => {
          // 移除加载提示
          services.removeLoading();

          // 显示错误信息（不会自动移除）
          services.showError(apkCard, '安装失败: ' + error, 0); // 0 表示不自动移除
        });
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
      const selectedFile = document.getElementById('selected-analyze-file');
      selectedFile.textContent = '已选择: ' + apkPath.split('/').pop().split('\\').pop();

      // 调用公共函数分析 APK
      analyzeAndDisplayApkInfo(apkPath);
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
      checkAdbStatus();
      checkAaptStatus();
    } catch (error) {
      console.error('保存设置出错:', error);
      services.showToast('保存设置失败');
    }
  });

  // 刷新设备列表按钮
  document.getElementById('refresh-devices').addEventListener('click', function () {
    refreshDeviceList();
    services.showToast('设备列表已刷新');
  });

  // 初始化检查和加载
  checkAdbStatus();
  checkAaptStatus();
  refreshDeviceList();

  // 加载保存的设置
  const config = services.loadConfig();
  if (config.adbPath) {
    document.getElementById('adb-path').value = config.adbPath;
  }

  if (config.aaptPath) {
    document.getElementById('aapt-path').value = config.aaptPath;
  }
});

// 监听插件进入事件
utools.onPluginEnter(({code, type, payload}) => {
  if (code === 'install_apk' && type === 'files') {
    // 切换到安装 APK 标签页
    services.switchToTab('install-apk');

    // 获取 APK 文件路径
    const apkPath = payload[0].path;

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
  } else if (code === 'analyze_apk' && type === 'files') {
    // 切换到分析 APK 标签页
    services.switchToTab('analyze-apk');

    // 获取 APK 文件路径
    const apkPath = payload[0].path;

    // 分析 APK
    const analyzeAndDisplayApkInfo = document.querySelector('#analyze-apk-file').analyzeAndDisplayApkInfo;
    if (typeof analyzeAndDisplayApkInfo === 'function') {
      analyzeAndDisplayApkInfo(apkPath);
    } else {
      // 如果函数未绑定到元素，则直接使用 DOMContentLoaded 中定义的函数
      // 这里会使用一个更安全的方式来调用
      const event = new Event('change');
      const fileInput = document.getElementById('analyze-apk-file');

      // 模拟文件选择
      Object.defineProperty(fileInput, 'files', {
        value: [{path: apkPath}],
        writable: true
      });

      fileInput.dispatchEvent(event);
    }
  }
}); 