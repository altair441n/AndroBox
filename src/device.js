const { exec, execSync } = require('child_process');
const { getAdbCommand } = require('./settings.js');
const { showLoading, removeLoading, showError, formatHash } = require('./utils');
const { getApkInfo } = require('./analyze');

// 获取设备属性
function getDeviceProperty(deviceId, property) {
  try {
    const adbCommand = getAdbCommand();
    // 使用 Node.js 的 child_process 执行命令
    const result = execSync(`${adbCommand} -s ${deviceId} shell getprop ${property}`, { encoding: 'utf8' });
    return result.trim();
  } catch (error) {
    return null;
  }
}

// 获取设备电池电量
function getDeviceBatteryLevel(deviceId) {
  try {
    const adbCommand = getAdbCommand();
    const result = execSync(`${adbCommand} -s ${deviceId} shell dumpsys battery | grep level`, { encoding: 'utf8' });
    const match = result.match(/level: (\d+)/);
    return match ? match[1] : null;
  } catch (error) {
    return null;
  }
}

// 获取设备屏幕分辨率
function getDeviceScreenResolution(deviceId) {
  try {
    const adbCommand = getAdbCommand();
    const result = execSync(`${adbCommand} -s ${deviceId} shell wm size`, { encoding: 'utf8' });
    const match = result.match(/Physical size: (\d+x\d+)/);
    return match ? match[1] : null;
  } catch (error) {
    return null;
  }
}

// 获取设备蓝牙名称
function getDeviceBluetoothName(deviceId) {
  try {
    const adbCommand = getAdbCommand();
    const result = execSync(`${adbCommand} -s ${deviceId} shell settings get secure bluetooth_name`, { encoding: 'utf8' });
    return result.trim() || null;
  } catch (error) {
    return null;
  }
}

// 获取连接的设备列表
function getConnectedDevices() {
  try {
    const adbCommand = getAdbCommand();
    // 使用 Node.js 的 child_process 执行命令
    const result = execSync(`${adbCommand} devices`, { encoding: 'utf8' });
    const lines = result.split('\n').filter(line => line.trim() !== '' && !line.includes('List of devices attached'));
    return lines.map(line => {
      const [id, status] = line.split('\t');
      // 获取设备详细信息
      const device = {
        id,
        status,
        androidVersion: getDeviceProperty(id, 'ro.build.version.release'),
        sdkVersion: getDeviceProperty(id, 'ro.build.version.sdk'),
        model: getDeviceProperty(id, 'ro.product.model'),
        manufacturer: getDeviceProperty(id, 'ro.product.manufacturer'),
        deviceName: getDeviceBluetoothName(id),
        // 添加更多设备信息
        cpuAbi: getDeviceProperty(id, 'ro.product.cpu.abi'),
        screenResolution: getDeviceScreenResolution(id),
        screenDensity: getDeviceProperty(id, 'ro.sf.lcd_density'),
        batteryLevel: getDeviceBatteryLevel(id)
      };
      return device;
    });
  } catch (error) {
    console.error('获取设备列表失败: ', error);
    return [];
  }
}

// 获取 ADB 版本信息
function getAdbVersion() {
  try {
    const adbCommand = getAdbCommand();
    const result = execSync(`${adbCommand} version`, { encoding: 'utf8' });
    return result.trim();
  } catch (error) {
    return '获取失败';
  }
}

// 获取 Java 版本信息
function getJavaVersion() {
  try {
    const result = execSync('java -version 2>&1', { encoding: 'utf8' });
    return result.trim();
  } catch (error) {
    return '获取失败';
  }
}

// 发送按键到设备
function sendToDevice(deviceId, keyCode) {
  return new Promise((resolve, reject) => {
    try {
      const adbCommand = getAdbCommand();
      exec(`${adbCommand} -s ${deviceId} shell input keyevent ${keyCode}`, (error, stdout, stderr) => {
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

// 截图设备屏幕
function screenshotDevice(deviceId, destPath) {
  return new Promise((resolve, reject) => {
    try {
      const adbCommand = getAdbCommand();
      const tempPath = '/sdcard/screenshot.png';
      
      // 先截图到设备
      exec(`${adbCommand} -s ${deviceId} shell screencap -p ${tempPath}`, (error, stdout, stderr) => {
        if (error) {
          reject(error);
          return;
        }
        
        // 从设备拉取到本地
        exec(`${adbCommand} -s ${deviceId} pull ${tempPath} "${destPath}"`, (error2, stdout2, stderr2) => {
          if (error2) {
            reject(error2);
            return;
          }
          
          // 删除设备上的临时文件
          exec(`${adbCommand} -s ${deviceId} shell rm ${tempPath}`);
          resolve(destPath);
        });
      });
    } catch (error) {
      reject(error);
    }
  });
}

// 录制设备屏幕
function recordDeviceScreen(deviceId, destPath, timeLimit = 180) {
  return new Promise((resolve, reject) => {
    try {
      const adbCommand = getAdbCommand();
      const tempPath = '/sdcard/screenrecord.mp4';
      
      // 录制屏幕
      const process = exec(`${adbCommand} -s ${deviceId} shell screenrecord --time-limit ${timeLimit} ${tempPath}`);
      
      // 返回进程，以便外部能够结束录制
      resolve({
        process,
        stopAndSave: () => {
          return new Promise((innerResolve, innerReject) => {
            // 杀死录制进程
            process.kill();
            
            // 等待一下确保文件写入完成
            setTimeout(() => {
              // 从设备拉取到本地
              exec(`${adbCommand} -s ${deviceId} pull ${tempPath} "${destPath}"`, (error, stdout, stderr) => {
                if (error) {
                  innerReject(error);
                  return;
                }
                
                // 删除设备上的临时文件
                exec(`${adbCommand} -s ${deviceId} shell rm ${tempPath}`);
                innerResolve(destPath);
              });
            }, 1000);
          });
        }
      });
    } catch (error) {
      reject(error);
    }
  });
}

// 获取设备 WiFi 信息
function getDeviceWifiInfo(deviceId) {
  return new Promise((resolve, reject) => {
    try {
      const adbCommand = getAdbCommand();
      exec(`${adbCommand} -s ${deviceId} shell dumpsys wifi`, (error, stdout, stderr) => {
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

// 获取设备电话信息
function getDevicePhoneInfo(deviceId) {
  return new Promise((resolve, reject) => {
    try {
      const adbCommand = getAdbCommand();
      exec(`${adbCommand} -s ${deviceId} shell dumpsys telephony.registry`, (error, stdout, stderr) => {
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

// 刷新设备列表
function refreshDeviceList() {
  const deviceList = document.getElementById('device-list');
  showLoading(deviceList, '正在加载设备列表...');

  try {
    // 直接调用模块内部的函数
    const devices = getConnectedDevices();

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

module.exports = {
  getDeviceProperty,
  getDeviceBatteryLevel,
  getDeviceScreenResolution,
  getDeviceBluetoothName,
  getConnectedDevices,
  getAdbVersion,
  getJavaVersion,
  sendToDevice,
  screenshotDevice,
  recordDeviceScreen,
  getDeviceWifiInfo,
  getDevicePhoneInfo,
  refreshDeviceList
}; 