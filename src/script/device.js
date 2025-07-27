const {exec, execSync} = require('child_process');
const {getAdbCommand} = require('./settings.js');
const {showLoading, removeLoading, showError, formatHash} = require('./utils');

// 获取设备属性
function getDeviceProperty(deviceId, property) {
  try {
    const adbCommand = getAdbCommand();
    // 使用 Node.js 的 child_process 执行命令
    const result = execSync(`${adbCommand} -s ${deviceId} shell getprop ${property}`, {encoding: 'utf8'});
    return result.trim();
  } catch (error) {
    return null;
  }
}

// 获取设备电池电量
function getDeviceBatteryLevel(deviceId) {
  try {
    const adbCommand = getAdbCommand();
    const result = execSync(`${adbCommand} -s ${deviceId} shell dumpsys battery | grep level`, {encoding: 'utf8'});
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
    const result = execSync(`${adbCommand} -s ${deviceId} shell wm size`, {encoding: 'utf8'});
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
    const result = execSync(`${adbCommand} -s ${deviceId} shell settings get secure bluetooth_name`, {encoding: 'utf8'});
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
    const result = execSync(`${adbCommand} devices`, {encoding: 'utf8'});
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
    const result = execSync(`${adbCommand} version`, {encoding: 'utf8'});
    return result.trim();
  } catch (error) {
    return '获取失败';
  }
}

// 获取 Java 版本信息
function getJavaVersion() {
  try {
    const result = execSync('java -version 2>&1', {encoding: 'utf8'});
    return result.trim();
  } catch (error) {
    return '获取失败';
  }
}

// 发送按键到设备
function sendToDevice(keyCode, deviceId = null) {
  return new Promise((resolve, reject) => {
    try {
      // 如果没有指定设备ID，则使用当前选中的设备
      if (!deviceId) {
        deviceId = getSelectedDeviceId();
        if (!deviceId) {
          reject(new Error('未选择设备'));
          return;
        }
      }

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
function screenshotDevice(destPath, deviceId = null) {
  return new Promise((resolve, reject) => {
    try {
      // 如果没有指定设备ID，则使用当前选中的设备
      if (!deviceId) {
        deviceId = getSelectedDeviceId();
        if (!deviceId) {
          reject(new Error('未选择设备'));
          return;
        }
      }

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
function recordDeviceScreen(destPath, timeLimit = 180, deviceId = null) {
  return new Promise((resolve, reject) => {
    try {
      // 如果没有指定设备ID，则使用当前选中的设备
      if (!deviceId) {
        deviceId = getSelectedDeviceId();
        if (!deviceId) {
          reject(new Error('未选择设备'));
          return;
        }
      }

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
function getDeviceWifiInfo(deviceId = null) {
  return new Promise((resolve, reject) => {
    try {
      // 如果没有指定设备ID，则使用当前选中的设备
      if (!deviceId) {
        deviceId = getSelectedDeviceId();
        if (!deviceId) {
          reject(new Error('未选择设备'));
          return;
        }
      }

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
function getDevicePhoneInfo(deviceId = null) {
  return new Promise((resolve, reject) => {
    try {
      // 如果没有指定设备ID，则使用当前选中的设备
      if (!deviceId) {
        deviceId = getSelectedDeviceId();
        if (!deviceId) {
          reject(new Error('未选择设备'));
          return;
        }
      }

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
    // 获取当前选中的设备ID（在刷新前保存）
    const previousSelectedDeviceId = getSelectedDeviceId();

    // 直接调用模块内部的函数
    const devices = getConnectedDevices();

    if (devices.length === 0) {
      deviceList.innerHTML = '<div class="alert alert-warning">没有找到已连接的设备。</div>';
      document.getElementById('install-current-device').style.display = 'none';
      document.getElementById('install-no-device').style.display = 'block';
      return;
    }

    document.getElementById('install-current-device').style.display = 'block';
    document.getElementById('install-no-device').style.display = 'none';

    // 检查之前选中的设备是否仍然存在
    const previousDeviceExists = previousSelectedDeviceId && devices.some(device => device.id === previousSelectedDeviceId);

    let html = '';
    devices.forEach((device, index) => {
      // 如果之前选中的设备存在，就选中它；否则选中第一个设备
      const isSelected = previousDeviceExists
        ? device.id === previousSelectedDeviceId
        : index === 0;

      html += `
          <div class="device-item ${isSelected ? 'selected' : ''}" data-device-id="${device.id}" data-device-name="${device.deviceName || device.model || '未知设备'}">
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
            <div class="device-select" data-selected="${isSelected}">
              <img src="res/img/${isSelected ? 'ic_selected' : 'ic_unselected'}.png" alt="选择设备" />
            </div>
          </div>
        `;
    });

    deviceList.innerHTML = html;

    // 添加设备选择事件监听
    document.querySelectorAll('.device-select').forEach(selectBtn => {
      selectBtn.addEventListener('click', function () {
        const selected = this.getAttribute('data-selected') === 'true';
        if (!selected) {
          // 先取消所有选中状态
          document.querySelectorAll('.device-select').forEach(btn => {
            btn.setAttribute('data-selected', 'false');
            btn.classList.remove('selected');
            btn.querySelector('img').src = "res/img/ic_unselected.png";
            // 移除所有设备项的选中样式
            document.querySelectorAll('.device-item').forEach(item => {
              item.classList.remove('selected');
            });
          });

          // 设置当前为选中状态
          this.setAttribute('data-selected', 'true');
          this.classList.add('selected');
          this.querySelector('img').src = "res/img/ic_selected.png";
          // 为当前设备项添加选中样式
          this.closest('.device-item').classList.add('selected');
          
          // 更新安装页面的设备信息
          const deviceItem = this.closest('.device-item');
          const deviceId = deviceItem.getAttribute('data-device-id');
          const deviceName = deviceItem.getAttribute('data-device-name');
          document.getElementById('install-device-id').textContent = deviceId;
          document.getElementById('install-device-name').textContent = deviceName;
        }
      });
    });
  } catch (error) {
    console.error('刷新设备列表出错: ', error);
    deviceList.innerHTML = '<div class="alert alert-danger">获取设备列表失败，请检查 ADB 连接。</div>';
  }
  
  // 初始化安装页面的设备信息
  const selectedDevice = document.querySelector('.device-item.selected');
  if (selectedDevice) {
    const deviceId = selectedDevice.getAttribute('data-device-id');
    const deviceName = selectedDevice.getAttribute('data-device-name');
    document.getElementById('install-device-id').textContent = deviceId;
    document.getElementById('install-device-name').textContent = deviceName;
  } else {
    document.getElementById('install-device-id').textContent = '未选择设备';
    document.getElementById('install-device-name').textContent = '未选择设备';
  }
}

// 获取当前选中的设备ID
function getSelectedDeviceId() {
  const selectedDevice = document.querySelector('.device-item.selected');
  if (selectedDevice) {
    return selectedDevice.getAttribute('data-device-id');
  }
  return null;
}

// 执行带有设备参数的 ADB 命令
function executeAdbCommand(command, callback) {
  const deviceId = getSelectedDeviceId();

  if (!deviceId) {
    showError('请先选择一个设备');
    if (callback) callback(new Error('未选择设备'), null);
    return;
  }

  const adbCommand = getAdbCommand();
  const fullCommand = `${adbCommand} -s ${deviceId} ${command}`;

  exec(fullCommand, (error, stdout, stderr) => {
    if (error) {
      console.error(`执行命令出错: ${error}`);
      if (callback) callback(error, null);
      return;
    }
    if (callback) callback(null, stdout);
  });
}

// 监听设备连接状态变化
let deviceMonitorProcess = null;
// 记录连续重试次数
let retryCount = 0;
// 最大连续重试次数
const MAX_RETRY_COUNT = 3;

function startDeviceMonitor() {
  if (deviceMonitorProcess) {
    console.log('设备监听已在运行中，无需重复启动');
    return;
  }

  // 如果超过最大重试次数，暂停一段时间后再重试
  if (retryCount >= MAX_RETRY_COUNT) {
    console.log(`已连续重试 ${retryCount} 次，不再重试`);
    return;
  }

  try {
    const adbCommand = getAdbCommand();
    console.log('启动设备监听...');

    // 先执行一次 devices 命令，确保服务正常
    try {
      execSync(`${adbCommand} devices`, {encoding: 'utf8'});
      console.log('ADB 连接测试成功');
    } catch (error) {
      console.error('ADB 连接测试失败: ', error);
      throw new Error(`无法执行 ADB 命令: ${error.message}`);
    }

    // 使用 track-devices 命令监听设备状态变化
    deviceMonitorProcess = exec(`${adbCommand} track-devices`, {encoding: 'utf8'});

    // 监听输出数据
    deviceMonitorProcess.stdout.on('data', (data) => {
      // 收到数据表示监听确实成功，重置重试计数
      if (retryCount > 0) {
        console.log('监听成功接收数据，重置重试计数');
        retryCount = 0;
      }

      console.log('设备状态变化: ', data);
      // 更新设备列表
      refreshDeviceList();
    });

    // 监听错误
    deviceMonitorProcess.stderr.on('data', (data) => {
      console.error('设备监听错误: ', data);
    });

    // 监听进程结束
    deviceMonitorProcess.on('close', (code) => {
      console.log(`设备监听进程已结束，退出码 ${code}`);
      deviceMonitorProcess = null;

      // 无论退出码如何，立即重启监听
      retryCount++;  // 增加重试计数
      console.log(`正在重试第 ${retryCount} 次...`);
      startDeviceMonitor();
    });

    return deviceMonitorProcess;
  } catch (error) {
    console.error('启动设备监听失败: ', error);
    deviceMonitorProcess = null;
    retryCount++;  // 增加重试计数
    console.log(`启动失败，正在重试第 ${retryCount} 次...`);
    startDeviceMonitor();
    return null;
  }
}

// 停止设备监听
function stopDeviceMonitor() {
  if (deviceMonitorProcess) {
    console.log('停止设备监听...');
    deviceMonitorProcess.kill();
    deviceMonitorProcess = null;
    retryCount = 0;  // 重置重试计数
    return true;
  }
  return false;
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
  refreshDeviceList,
  getSelectedDeviceId,
  executeAdbCommand,
  startDeviceMonitor,
  stopDeviceMonitor
}; 