const { exec } = require('child_process');
const { getAdbCommand } = require('./settings.js');

// 安装 APK
function installApk(apkPath) {
  return new Promise((resolve, reject) => {
    const adbCommand = getAdbCommand();
    // 使用 Node.js 的 child_process 执行命令
    exec(`${adbCommand} install -r "${apkPath}"`, (error, stdout, stderr) => {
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

module.exports = {
  installApk,
  uninstallPackage,
  clearAppData,
  getAppMemoryInfo,
  openAppOnDevice,
  stopAppOnDevice,
  debugApp,
  getDevicePackages
}; 