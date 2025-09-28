const {exec} = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const AdmZip = require('adm-zip');
const {getAdbCommand} = require('./settings.js');
const {showLoading, removeLoading, showError, showToast, getTempDir} = require('./utils.js');
const {getSelectedDeviceId} = require('./device.js');
const {getInfo} = require('./analyze');

// 安装 APK
function installApkFile(deviceId, apkPath, options = ['-r']) {
  return new Promise(async (resolve, reject) => {
    const adbCommand = getAdbCommand();

    // 处理安装选项
    options = await handleInstallOption(deviceId, apkPath, options);

    const optionsStr = options.join(' ');
    const command = `${adbCommand} -s ${deviceId} install ${optionsStr} "${apkPath}"`;
    console.log('执行安装命令:', command);

    exec(command, (error, stdout, stderr) => {
      if (error) {
        reject(error.message);
        return;
      }
      if (stderr) {
        reject(stderr);
        return;
      }
      
      // 使用辅助函数来处理安装后启动
      launchAppAfterInstall(deviceId, options, stdout, resolve);
    });
  });
}

// 处理安装选项，返回处理后的选项数组
async function handleInstallOption(deviceId, apkPath, options = []) {
  const reinstall = options.indexOf('reinstall') !== -1
  const launch = options.indexOf('launch') !== -1;
  // 如果需要包名，则获取一次
  let packageName = null;
  if (reinstall || launch) {
    try {
      const info = await getInfo(apkPath);
      packageName = info.packageName;
      if (!packageName || packageName === '无法解析') {
        console.error('无法获取有效的包名');
        packageName = null;
      }
    } catch (e) {
      console.error('解析包名失败', e);
      packageName = null;
    }
  }

  // 处理卸载重装选项
  if (reinstall && packageName) {
    // 先卸载
    await new Promise((res) => {
      const adbCommand = getAdbCommand();
      exec(`${adbCommand} -s ${deviceId} uninstall ${packageName}`, (error, stdout, stderr) => {
        // 忽略卸载失败（比如未安装）
        res();
      });
    });
    // 移除'reinstall'参数，避免传递给adb
    options = options.filter(opt => opt !== 'reinstall');
  }

  // 处理安装后启动选项
  if (launch) {
    // 移除'launch'参数，避免传递给adb（这不是adb install的有效参数）
    options = options.filter(opt => opt !== 'launch');
    
    // 如果安装成功，获取包名，存储包名，供后续使用
    if (packageName) {
      options.launchPackageName = packageName;
    }
  }

  return options;
}

// 安装 APKS
function installApksFile(deviceId, apkPath, options = ['-r']) {
  return new Promise(async (resolve, reject) => {
    try {
      // 处理安装选项
      options = await handleInstallOption(deviceId, apkPath, options);

      // 创建临时目录
      const baseDir = getTempDir();
      const tempDir = path.join(baseDir, `androbox_apks_${Date.now()}`);
      fs.mkdirSync(tempDir, {recursive: true});

      // 解压 APKS 文件
      const zip = new AdmZip(apkPath);
      zip.extractAllTo(tempDir, true);

      // 查找 base.apk 主 APK 文件
      let baseApkFile = '';
      const baseApkPath = path.join(tempDir, 'base.apk');
      if (fs.existsSync(baseApkPath)) {
        baseApkFile = baseApkPath;
        console.log('找到主 APK: base.apk');
      }

      // 查找所有 APK 文件
      const apkFiles = fs.readdirSync(tempDir)
        .filter(file => file.toLowerCase().endsWith('.apk'))
        .map(file => path.join(tempDir, file));

      if (apkFiles.length === 0) {
        fs.rmdirSync(tempDir, {recursive: true});
        reject(new Error('APKS 文件中未找到任何 APK 文件'));
        return;
      }

      // 如果找到主 APK，确保它在列表的最前面
      if (baseApkFile && fs.existsSync(baseApkFile)) {
        // 先从列表中移除主 APK（如果已存在）
        const baseApkIndex = apkFiles.indexOf(baseApkFile);
        if (baseApkIndex !== -1) {
          apkFiles.splice(baseApkIndex, 1);
        }
        // 将主 APK 添加到列表开头
        apkFiles.unshift(baseApkFile);
        console.log('已将主 APK 放置在安装列表最前面');
      }

      // 使用 adb install-multiple 命令安装多个 APK
      const adbCommand = getAdbCommand();
      const apkPathsStr = apkFiles.map(file => `"${file}"`).join(' ');
      const optionsStr = options.join(' ');
      const command = `${adbCommand} -s ${deviceId} install-multiple ${optionsStr} ${apkPathsStr}`;
      console.log('执行安装命令:', command);

      exec(command, (error, stdout, stderr) => {
        // 安装完成后删除临时目录
        try {
          fs.rmdirSync(tempDir, {recursive: true});
        } catch (cleanupError) {
          console.error('清理临时文件失败:', cleanupError);
        }

        if (error) {
          reject(error.message);
          return;
        }
        if (stderr) {
          reject(stderr);
          return;
        }
        
        launchAppAfterInstall(deviceId, options, stdout, resolve);
      });
    } catch (error) {
      reject(error.message || error);
    }
  });
}

// 安装 APKM
function installApkmFile(deviceId, apkPath, options = ['-r']) {
  return new Promise(async (resolve, reject) => {
    try {
      // 处理安装选项
      options = await handleInstallOption(deviceId, apkPath, options);

      // 创建临时目录
      const baseDir = getTempDir();
      const tempDir = path.join(baseDir, `androbox_apkm_${Date.now()}`);
      fs.mkdirSync(tempDir, {recursive: true});

      // 解压 APKM 文件
      const zip = new AdmZip(apkPath);
      zip.extractAllTo(tempDir, true);

      // 查找 base.apk 主 APK 文件
      let baseApkFile = '';
      const baseApkPath = path.join(tempDir, 'base.apk');
      if (fs.existsSync(baseApkPath)) {
        baseApkFile = baseApkPath;
        console.log('找到主 APK: base.apk');
      }

      // 查找所有 APK 文件
      const apkFiles = fs.readdirSync(tempDir)
        .filter(file => file.toLowerCase().endsWith('.apk'))
        .map(file => path.join(tempDir, file));

      if (apkFiles.length === 0) {
        fs.rmdirSync(tempDir, {recursive: true});
        reject(new Error('APKM 文件中未找到任何 APK 文件'));
        return;
      }

      // 如果找到主 APK，确保它在列表的最前面
      if (baseApkFile && fs.existsSync(baseApkFile)) {
        // 先从列表中移除主 APK（如果已存在）
        const baseApkIndex = apkFiles.indexOf(baseApkFile);
        if (baseApkIndex !== -1) {
          apkFiles.splice(baseApkIndex, 1);
        }
        // 将主 APK 添加到列表开头
        apkFiles.unshift(baseApkFile);
        console.log('已将主 APK 放置在安装列表最前面');
      }

      // 使用 adb install-multiple 命令安装多个 APK
      const adbCommand = getAdbCommand();
      const apkPathsStr = apkFiles.map(file => `"${file}"`).join(' ');
      const optionsStr = options.join(' ');
      const command = `${adbCommand} -s ${deviceId} install-multiple ${optionsStr} ${apkPathsStr}`;
      console.log('执行安装命令:', command);

      exec(command, (error, stdout, stderr) => {
        // 安装完成后删除临时目录
        try {
          fs.rmdirSync(tempDir, {recursive: true});
        } catch (cleanupError) {
          console.error('清理临时文件失败:', cleanupError);
        }

        if (error) {
          reject(error.message);
          return;
        }
        if (stderr) {
          reject(stderr);
          return;
        }
        
        launchAppAfterInstall(deviceId, options, stdout, resolve);
      });
    } catch (error) {
      reject(error.message || error);
    }
  });
}

// 安装 XAPK
function installXapkFile(deviceId, apkPath, options = ['-r']) {
  return new Promise(async (resolve, reject) => {
    try {
      // 处理安装选项
      options = await handleInstallOption(deviceId, apkPath, options);

      // 创建临时目录
      const baseDir = getTempDir();
      const tempDir = path.join(baseDir, `androbox_xapk_${Date.now()}`);
      fs.mkdirSync(tempDir, {recursive: true});

      // 解压 XAPK 文件
      const zip = new AdmZip(apkPath);
      zip.extractAllTo(tempDir, true);

      // 先查找主 APK 文件（通常在根目录下或者有特定名称）
      let baseApkFile = '';
      try {
        // 尝试读取 manifest.json 查找主 APK
        const manifestPath = path.join(tempDir, 'manifest.json');
        if (fs.existsSync(manifestPath)) {
          const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

          // 优先检查 split_apks 数组，查找 id 为 base 的主 APK
          if (manifest.split_apks && Array.isArray(manifest.split_apks)) {
            const baseApk = manifest.split_apks.find(apk => apk.id === 'base');
            if (baseApk && baseApk.file) {
              baseApkFile = path.join(tempDir, baseApk.file);
              console.log('从 split_apks 找到主 APK:', baseApk.file);
            }
          }
        }
      } catch (manifestError) {
        console.error('读取 XAPK 清单文件失败:', manifestError);
      }

      // 如果未找到主 APK，则查找所有 APK
      const apkFiles = fs.readdirSync(tempDir)
        .filter(file => file.toLowerCase().endsWith('.apk'))
        .map(file => path.join(tempDir, file));

      // 也检查 Android/obb 目录下的 APK 文件
      const obbDir = path.join(tempDir, 'Android', 'obb');
      if (fs.existsSync(obbDir)) {
        // 处理 obb 文件...
        const packageDirs = fs.readdirSync(obbDir);
        for (const packageDir of packageDirs) {
          const packagePath = path.join(obbDir, packageDir);
          if (fs.statSync(packagePath).isDirectory()) {
            const obbFiles = fs.readdirSync(packagePath)
              .filter(file => file.endsWith('.obb'));

            // 复制 OBB 文件到设备
            for (const obbFile of obbFiles) {
              const obbFilePath = path.join(packagePath, obbFile);
              const adbCommand = getAdbCommand();
              // 确保目标目录存在
              const mkdirCmd = `${adbCommand} -s ${deviceId} shell mkdir -p /sdcard/Android/obb/${packageDir}`;
              console.log('创建OBB目录:', mkdirCmd);
              exec(mkdirCmd);

              // 复制文件
              const pushCmd = `${adbCommand} -s ${deviceId} push "${obbFilePath}" /sdcard/Android/obb/${packageDir}/`;
              console.log('复制OBB文件:', pushCmd);
              exec(pushCmd);
            }
          }
        }
      }

      // 添加主 APK 到列表前面（如果找到）
      if (baseApkFile && fs.existsSync(baseApkFile)) {
        // 移除可能已存在的主 APK 引用
        const baseApkIndex = apkFiles.indexOf(baseApkFile);
        if (baseApkIndex !== -1) {
          apkFiles.splice(baseApkIndex, 1);
        }
        // 将主 APK 添加到列表开头
        apkFiles.unshift(baseApkFile);
      }

      if (apkFiles.length === 0) {
        fs.rmdirSync(tempDir, {recursive: true});
        reject(new Error('XAPK 文件中未找到任何 APK 文件'));
        return;
      }

      // 使用 adb install-multiple 命令安装多个 APK
      const adbCommand = getAdbCommand();
      const apkPathsStr = apkFiles.map(file => `"${file}"`).join(' ');
      const optionsStr = options.join(' ');
      const command = `${adbCommand} -s ${deviceId} install-multiple ${optionsStr} ${apkPathsStr}`;
      console.log('执行安装命令:', command);

      exec(command, (error, stdout, stderr) => {
        // 安装完成后删除临时目录
        try {
          fs.rmdirSync(tempDir, {recursive: true});
        } catch (cleanupError) {
          console.error('清理临时文件失败:', cleanupError);
        }

        if (error) {
          reject(error.message);
          return;
        }
        if (stderr) {
          reject(stderr);
          return;
        }
        
        launchAppAfterInstall(deviceId, options, stdout, resolve);
      });
    } catch (error) {
      reject(error.message || error);
    }
  });
}

// 获取当前选择的安装选项
function getSelectedInstallOptions() {
  const options = ['-r']; // 始终添加 -r 参数（替换现有应用）
  const optionCheckboxes = document.querySelectorAll('#install-apk .install-options input[type="checkbox"]:checked');
  optionCheckboxes.forEach(checkbox => {
    options.push(checkbox.value);
  });

  return options;
}

// 处理安装 APK 的 UI 逻辑
function installApk(filePath) {
  // 清除之前的错误信息
  const apkCard = document.querySelector('#install-apk .card');
  const previousMessages = apkCard.querySelectorAll('.alert-danger, .alert-success');
  previousMessages.forEach(message => message.remove());

  // 隐藏命令行输出
  document.getElementById('install-output').style.display = 'none';
  
  // 禁用选择文件和重新安装按钮
  const selectBtn = document.getElementById('select-install-apk');
  const reinstallBtn = document.getElementById('reinstall-apk-btn');
  if (selectBtn) selectBtn.disabled = true;
  if (reinstallBtn) reinstallBtn.disabled = true;

  // 显示加载中
  showLoading(apkCard, '正在安装 APK...');

  const deviceId = getSelectedDeviceId();
  // 提取文件扩展名
  const filename = filePath.split(/[\\/]/).pop();
  const extension = filename.toLowerCase().split('.').pop();

  // 获取安装选项
  const installOptions = getSelectedInstallOptions();

  // 根据文件类型选择安装方法
  let installPromise;
  switch (extension) {
    case 'apk':
      installPromise = installApkFile(deviceId, filePath, installOptions);
      break;
    case 'apks':
      installPromise = installApksFile(deviceId, filePath, installOptions);
      break;
    case 'apkm':
      installPromise = installApkmFile(deviceId, filePath, installOptions);
      break;
    case 'xapk':
      installPromise = installXapkFile(deviceId, filePath, installOptions);
      break;
    default:
      removeLoading();
      // 启用选择文件和重新安装按钮
      if (selectBtn) selectBtn.disabled = false;
      if (reinstallBtn) reinstallBtn.disabled = false;
      showError(apkCard, `不支持的文件格式: ${extension}`, 0);
      return Promise.reject(new Error(`不支持的文件格式: ${extension}`));
  }

  // 处理安装结果
  return installPromise
    .then(result => {
      // 移除加载提示
      removeLoading();
      
      // 启用选择文件和重新安装按钮
      if (selectBtn) selectBtn.disabled = false;
      if (reinstallBtn) {
        reinstallBtn.disabled = false;
        reinstallBtn.dataset.apkPath = filePath;
      }

      // 根据结果显示提示或错误
      if (result.includes('Success') || result.includes('成功')) {
        // 显示成功提示
        const successDiv = document.createElement('div');
        successDiv.innerHTML = `<strong>成功: </strong>APK 安装成功`;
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
      
      // 启用选择文件和重新安装按钮
      if (selectBtn) selectBtn.disabled = false;
      if (reinstallBtn) reinstallBtn.disabled = false;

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
        deviceBtn.addEventListener('click', function () {
          // 切换到设备标签页
          document.querySelector('.tab-button[data-tab="devices"]').click();
        });
        apkCard.appendChild(deviceBtn);
      }

      throw error;
    });
}

// 卸载应用
function uninstallApp(deviceId, packageName) {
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
      // 检查是否为支持的文件类型
      const filePath = file.path;
      const fileExt = path.extname(filePath).toLowerCase();

      // 检查是否为支持的文件类型
      if (['.apk', '.apks', '.apkm', '.xapk'].includes(fileExt)) {
        // 传递文件路径和类型（不带点的扩展名）
        const extType = fileExt.substring(1); // 移除开头的点
        callback(filePath, extType);
      } else {
        showToast('仅支持 .apk, .apks, .apkm 和 .xapk 文件类型');
      }
    }
  });
}

function launchAppAfterInstall(deviceId, options, stdout, resolve) {
  // 如果设置了启动应用标记（launch选项），并且安装成功，则启动应用
  if (options.launchPackageName && (stdout.includes('Success') || stdout.includes('成功'))) {
    console.log(`安装成功，正在启动应用: ${options.launchPackageName}`);
    return openAppOnDevice(deviceId, options.launchPackageName)
      .then(() => {
        resolve(stdout + '\n应用已自动启动');
      })
      .catch((launchError) => {
        console.error('启动应用失败:', launchError);
        resolve(stdout + '\n应用启动失败');
      });
  } else {
    resolve(stdout);
    return Promise.resolve();
  }
}

module.exports = {
  installApk,
  initDropZone,
  uninstallApp,
  clearAppData,
  getAppMemoryInfo,
  openAppOnDevice,
  stopAppOnDevice,
  debugApp,
  getDevicePackages
};