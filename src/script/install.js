const { exec } = require('child_process');
const { getAdbCommand } = require('./settings.js');
const { showLoading, removeLoading, showError, showToast } = require('./utils.js');
const { getSelectedDeviceId } = require('./device.js');

// 安装 APK
function installApk(apkPath) {
  return new Promise((resolve, reject) => {
    const adbCommand = getAdbCommand();
    
    // 获取当前选中的设备ID
    const deviceId = getSelectedDeviceId();
    if (!deviceId) {
      reject('未选择设备，请在设备列表中选择一台设备');
      return;
    }
    
    // 使用 Node.js 的 child_process 执行命令，带上设备ID
    exec(`${adbCommand} -s ${deviceId} install -r "${apkPath}"`, (error, stdout, stderr) => {
      if (error) {
        reject(error.message);
        return;
      }
      if (stderr) {
        reject(stderr);
        return;
      }
      resolve(stdout);
    });
  });
}

// 处理安装 APK 的 UI 逻辑
function handleInstallApk(apkPath) {
  // 清除之前的错误信息
  const apkCard = document.querySelector('#install-apk .card');
  const previousMessages = apkCard.querySelectorAll('.alert-danger, .alert-success');
  previousMessages.forEach(message => message.remove());

  // 隐藏命令行输出
  document.getElementById('install-output').style.display = 'none';

  // 显示加载中
  showLoading(apkCard, '正在安装 APK...');

  // 安装 APK
  return installApk(apkPath)
    .then(result => {
      // 移除加载提示
      removeLoading();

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
      
      return result;
    })
    .catch(error => {
      // 移除加载提示
      removeLoading();

      // 显示错误信息（不会自动移除）
      const errorMsg = error.toString();
      showError(apkCard, errorMsg, 0); // 0 表示不自动移除
      console.error('安装 APK 出错:', error);
      
      // 如果是未选择设备的错误，添加一个按钮允许用户跳转到设备页面
      if (errorMsg.includes('未选择设备')) {
        // 添加跳转到设备页面的按钮
        const deviceBtn = document.createElement('button');
        deviceBtn.innerText = '前往设备页面选择设备';
        deviceBtn.className = 'btn btn-primary mt-3';
        deviceBtn.addEventListener('click', function() {
          // 切换到设备标签页
          document.querySelector('.tab-button[data-tab="devices"]').click();
        });
        apkCard.appendChild(deviceBtn);
      }
      
      throw error;
    });
}

// 卸载应用
function uninstallPackage(deviceId, packageName) {
  return new Promise((resolve, reject) => {
    try {
      const adbCommand = getAdbCommand();
      exec(`${adbCommand} -s ${deviceId} uninstall ${packageName}`, (error, stdout, stderr) => {
        if (error) {
          reject(error);
          return;
        }
        resolve(stdout.trim());
      });
    } catch (error) {
      reject(error);
    }
  });
}

// 清除应用数据
function clearAppData(deviceId, packageName) {
  return new Promise((resolve, reject) => {
    try {
      const adbCommand = getAdbCommand();
      exec(`${adbCommand} -s ${deviceId} shell pm clear ${packageName}`, (error, stdout, stderr) => {
        if (error) {
          reject(error);
          return;
        }
        resolve(stdout.trim());
      });
    } catch (error) {
      reject(error);
    }
  });
}

// 获取应用内存信息
function getAppMemoryInfo(deviceId, packageName) {
  return new Promise((resolve, reject) => {
    try {
      const adbCommand = getAdbCommand();
      exec(`${adbCommand} -s ${deviceId} shell dumpsys meminfo ${packageName}`, (error, stdout, stderr) => {
        if (error) {
          reject(error);
          return;
        }
        resolve(stdout);
      });
    } catch (error) {
      reject(error);
    }
  });
}

// 在设备上打开应用
function openAppOnDevice(deviceId, packageName) {
  return new Promise((resolve, reject) => {
    try {
      const adbCommand = getAdbCommand();
      exec(`${adbCommand} -s ${deviceId} shell monkey -p ${packageName} -c android.intent.category.LAUNCHER 1`, (error, stdout, stderr) => {
        if (error) {
          reject(error);
          return;
        }
        resolve(true);
      });
    } catch (error) {
      reject(error);
    }
  });
}

// 停止设备上的应用
function stopAppOnDevice(deviceId, packageName) {
  return new Promise((resolve, reject) => {
    try {
      const adbCommand = getAdbCommand();
      exec(`${adbCommand} -s ${deviceId} shell am force-stop ${packageName}`, (error, stdout, stderr) => {
        if (error) {
          reject(error);
          return;
        }
        resolve(true);
      });
    } catch (error) {
      reject(error);
    }
  });
}

// 调试应用
function debugApp(deviceId, packageName) {
  return new Promise((resolve, reject) => {
    try {
      const adbCommand = getAdbCommand();
      exec(`${adbCommand} -s ${deviceId} shell am set-debug-app -w ${packageName}`, (error, stdout, stderr) => {
        if (error) {
          reject(error);
          return;
        }
        resolve(true);
      });
    } catch (error) {
      reject(error);
    }
  });
}

// 获取设备安装的包列表
function getDevicePackages(deviceId, onlySystem = false, onlyNonSystem = false) {
  return new Promise((resolve, reject) => {
    try {
      const adbCommand = getAdbCommand();
      let cmd = `${adbCommand} -s ${deviceId} shell pm list packages`;
      
      if (onlySystem) {
        cmd += ' -s';
      } else if (onlyNonSystem) {
        cmd += ' -3';
      }
      
      exec(cmd, (error, stdout, stderr) => {
        if (error) {
          reject(error);
          return;
        }
        
        // 处理输出
        const packages = stdout.split('\n')
          .filter(line => line.startsWith('package:'))
          .map(line => line.replace('package:', '').trim());
        
        resolve(packages);
      });
    } catch (error) {
      reject(error);
    }
  });
}

// 初始化单个拖放区域
function initDropZone(dropZoneId, callback) {
  const dropZone = document.getElementById(dropZoneId);
  if (!dropZone) return;
  
  // 拖动进入区域事件
  dropZone.addEventListener('dragenter', (e) => {
    e.preventDefault();
    e.stopPropagation();
    dropZone.classList.add('drop-zone-hover');
  });
  
  // 拖动在区域上方事件
  dropZone.addEventListener('dragover', (e) => {
    e.preventDefault();
    e.stopPropagation();
    dropZone.classList.add('drop-zone-hover');
  });
  
  // 拖动离开区域事件
  dropZone.addEventListener('dragleave', (e) => {
    e.preventDefault();
    e.stopPropagation();
    dropZone.classList.remove('drop-zone-hover');
  });
  
  // 松开拖动事件（放下文件）
  dropZone.addEventListener('drop', (e) => {
    e.preventDefault();
    e.stopPropagation();
    dropZone.classList.remove('drop-zone-hover');
    
    const files = e.dataTransfer.files;
    if (files.length > 0) {
      const file = files[0];
      // 检查是否为 APK 文件
      if (file.path && file.path.toLowerCase().endsWith('.apk')) {
        callback(file.path);
      } else {
        showToast('请选择有效的 APK 文件');
      }
    }
  });
}

module.exports = {
  installApk,
  handleInstallApk,
  initDropZone,
  uninstallPackage,
  clearAppData,
  getAppMemoryInfo,
  openAppOnDevice,
  stopAppOnDevice,
  debugApp,
  getDevicePackages
}; 