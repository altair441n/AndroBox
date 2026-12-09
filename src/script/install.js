const fsp = require('fs').promises;
const path = require('path');
const {getAdbPath} = require('./settings.js');
const {execAdbRaw, withDevice} = require('./adb.js');
const {
  showLoading,
  removeLoading,
  showError,
  showToast,
  getTempDir,
  setBusy,
  extractZipArchive,
  pathExists,
  collectApkFiles
} = require('./utils.js');
const {resolveTargetDeviceId} = require('./device.js');
const {getApkInfo} = require('./analyze');
const {authorizePath, assertAuthorizedPath} = require('./path-guard');

const ABI_SPLIT_TOKENS = ['arm64_v8a', 'armeabi_v7a', 'armeabi', 'x86_64', 'x86'];
const DENSITY_SPLIT_TOKENS = ['ldpi', 'mdpi', 'hdpi', 'xhdpi', 'xxhdpi', 'xxxhdpi', 'tvdpi', 'anydpi', 'nodpi'];

function runAdb(deviceId, args, options = {}) {
  return execAdbRaw(withDevice(deviceId, args), {
    timeout: options.timeout || 180000,
    maxBuffer: 16 * 1024 * 1024
  });
}

// adb install 把 Progress/Success 打到 stderr；以末行 Success/Failure 判定结果
function parseInstallResult({error, stdout, stderr}) {
  const text = `${stdout}\n${stderr}`.replace(/\r/g, '').trim();
  const lines = text.split('\n').map(line => line.trim()).filter(Boolean);
  const statusLine = [...lines].reverse().find(line => /^(Success|Failure)\b/i.test(line));

  if (statusLine && /^Success\b/i.test(statusLine)) {
    return {ok: true, output: text || 'Success'};
  }
  if (statusLine && /^Failure\b/i.test(statusLine)) {
    return {ok: false, output: statusLine};
  }
  if (/Failure\s*\[/i.test(text)) {
    const match = text.match(/Failure\s*\[[^\]]+\][^\n]*/i);
    return {ok: false, output: match ? match[0] : text};
  }
  if (/Success/i.test(text)) {
    return {ok: true, output: text};
  }
  return {
    ok: false,
    output: text || (error && (error.details || error.message)) || '安装失败'
  };
}

function toAdbInstallFlags(options) {
  const flags = [];
  (Array.isArray(options) ? options : []).forEach(opt => {
    if (!opt || opt === 'reinstall' || opt === 'launch') return;
    if (typeof opt === 'string' && opt.startsWith('-')) flags.push(opt);
  });
  if (!flags.includes('-r')) flags.unshift('-r');
  return {
    flags,
    launchPackageName: options && options.launchPackageName ? options.launchPackageName : null
  };
}

function splitConfigToken(filePath) {
  const name = path.basename(filePath).toLowerCase();
  const match = name.match(/(?:^|[_-])(?:split_)?config\.([a-z0-9_]+)\.apk$/i)
    || name.match(/^split_config\.([a-z0-9_]+)\.apk$/i);
  return match ? match[1] : null;
}

async function getDeviceInstallProfile(deviceId) {
  const abiResult = await runAdb(deviceId, ['shell', 'getprop', 'ro.product.cpu.abilist'], {timeout: 5000});
  const densityResult = await runAdb(deviceId, ['shell', 'getprop', 'ro.sf.lcd_density'], {timeout: 5000});
  const abis = String(abiResult.stdout || '')
    .trim()
    .split(',')
    .map(item => item.trim().replace(/-/g, '_'))
    .filter(Boolean);
  const densityDpi = Number(String(densityResult.stdout || '').trim());
  let density = null;
  if (densityDpi >= 560) density = 'xxxhdpi';
  else if (densityDpi >= 400) density = 'xxhdpi';
  else if (densityDpi >= 280) density = 'xhdpi';
  else if (densityDpi >= 200) density = 'hdpi';
  else if (densityDpi >= 140) density = 'mdpi';
  else if (densityDpi > 0) density = 'ldpi';
  return {abis, density};
}

// APKS 常含全部 ABI/分辨率 split；install-multiple 前按设备 ABI 与密度筛选
function filterSplitsForDevice(apkFiles, profile) {
  const ranked = apkFiles.slice().sort((a, b) => {
    const aBase = /(?:^|\/)base\.apk$/i.test(a) ? 0 : 1;
    const bBase = /(?:^|\/)base\.apk$/i.test(b) ? 0 : 1;
    return aBase - bBase;
  });

  const abiSet = new Set(profile.abis && profile.abis.length ? profile.abis : ABI_SPLIT_TOKENS);
  const preferredAbi = profile.abis && profile.abis[0] ? profile.abis[0] : null;
  const selected = [];
  let pickedAbi = null;
  let pickedDensity = null;

  for (const file of ranked) {
    const token = splitConfigToken(file);
    if (!token) {
      selected.push(file);
      continue;
    }
    if (ABI_SPLIT_TOKENS.includes(token)) {
      if (!abiSet.has(token)) continue;
      if (pickedAbi && pickedAbi !== token) continue;
      if (preferredAbi && token !== preferredAbi && !pickedAbi) {
        // 先尽量等首选 ABI；若后面没有，再回退
        continue;
      }
      if (!preferredAbi || token === preferredAbi || pickedAbi === token) {
        pickedAbi = token;
        selected.push(file);
      }
      continue;
    }
    if (DENSITY_SPLIT_TOKENS.includes(token)) {
      if (token === 'anydpi' || token === 'nodpi') {
        selected.push(file);
        continue;
      }
      if (profile.density && token === profile.density) {
        if (pickedDensity && pickedDensity !== token) {
          for (let i = selected.length - 1; i >= 0; i--) {
            const prev = splitConfigToken(selected[i]);
            if (prev && DENSITY_SPLIT_TOKENS.includes(prev) && prev !== 'anydpi' && prev !== 'nodpi' && prev !== token) {
              selected.splice(i, 1);
            }
          }
        }
        pickedDensity = token;
        if (!selected.includes(file)) selected.push(file);
        continue;
      }
      if (!pickedDensity) {
        selected.push(file);
      }
      continue;
    }
    selected.push(file);
  }

  // 首选 ABI 一个都没选到时，退回设备支持的第一个命中项
  const hasAbiSplit = ranked.some(file => ABI_SPLIT_TOKENS.includes(splitConfigToken(file) || ''));
  const selectedHasAbi = selected.some(file => ABI_SPLIT_TOKENS.includes(splitConfigToken(file) || ''));
  if (hasAbiSplit && !selectedHasAbi) {
    for (const file of ranked) {
      const token = splitConfigToken(file);
      if (token && abiSet.has(token)) {
        selected.push(file);
        break;
      }
    }
  }

  const densityFiles = selected.filter(file => {
    const token = splitConfigToken(file);
    return token && DENSITY_SPLIT_TOKENS.includes(token) && token !== 'anydpi' && token !== 'nodpi';
  });
  if (densityFiles.length > 1) {
    const keep = densityFiles.find(file => splitConfigToken(file) === profile.density) || densityFiles[0];
    return selected.filter(file => {
      const token = splitConfigToken(file);
      if (token && DENSITY_SPLIT_TOKENS.includes(token) && token !== 'anydpi' && token !== 'nodpi') {
        return file === keep;
      }
      return true;
    });
  }

  return selected.length ? selected : ranked;
}

function orderBaseFirst(apkFiles) {
  return apkFiles.slice().sort((a, b) => {
    const aBase = /(?:^|\/)base\.apk$/i.test(a) ? 0 : 1;
    const bBase = /(?:^|\/)base\.apk$/i.test(b) ? 0 : 1;
    return aBase - bBase;
  });
}

async function installApkPaths(deviceId, apkFiles, options) {
  const {flags, launchPackageName} = toAdbInstallFlags(options);
  if (!deviceId) throw new Error('请先连接一个设备');
  if (!apkFiles.length) throw new Error('未找到可安装的 APK 文件');

  const args = apkFiles.length === 1
    ? ['install', ...flags, apkFiles[0]]
    : ['install-multiple', ...flags, ...apkFiles];

  console.log('执行安装命令:', getAdbPath(), args.join(' '));
  const result = parseInstallResult(await runAdb(deviceId, args));
  if (!result.ok) throw new Error(result.output);
  return {output: result.output, launchPackageName};
}

async function extractArchiveToTemp(archivePath, prefix) {
  const tempDir = path.join(getTempDir(), `${prefix}_${Date.now()}`);
  await extractZipArchive(archivePath, tempDir);
  return tempDir;
}

async function installSplitArchive(deviceId, archivePath, options, prefix) {
  const tempDir = await extractArchiveToTemp(archivePath, prefix);
  try {
    const prepared = await handleInstallOption(deviceId, archivePath, options);
    let apkFiles = orderBaseFirst(await collectApkFiles(tempDir));
    if (!apkFiles.length) throw new Error('压缩包中未找到任何 APK 文件');

    const profile = await getDeviceInstallProfile(deviceId);
    apkFiles = orderBaseFirst(filterSplitsForDevice(apkFiles, profile));
    console.log('将安装这些分包:', apkFiles.map(file => path.basename(file)).join(', '));

    const installed = await installApkPaths(deviceId, apkFiles, prepared);
    return await finishInstallWithLaunch(deviceId, {
      ...prepared,
      launchPackageName: installed.launchPackageName || prepared.launchPackageName
    }, installed.output);
  } finally {
    try {
      await fsp.rm(tempDir, {recursive: true, force: true});
    } catch (cleanupError) {
      console.error('清理临时文件失败:', cleanupError);
    }
  }
}

async function installApkFile(deviceId, apkPath, options = ['-r']) {
  const prepared = await handleInstallOption(deviceId, apkPath, options);
  const installed = await installApkPaths(deviceId, [apkPath], prepared);
  return finishInstallWithLaunch(deviceId, {
    ...prepared,
    launchPackageName: installed.launchPackageName || prepared.launchPackageName
  }, installed.output);
}

async function handleInstallOption(deviceId, apkPath, options = []) {
  const working = Array.isArray(options) ? options.slice() : ['-r'];
  const reinstall = working.includes('reinstall');
  const launch = working.includes('launch');
  let packageName = null;

  if (reinstall || launch) {
    try {
      const info = await getApkInfo(apkPath);
      packageName = info.packageName;
      if (!packageName || packageName === '无法解析') packageName = null;
    } catch (error) {
      console.error('解析包名失败', error);
      packageName = null;
    }
  }

  if (reinstall) {
    if (packageName) {
      await runAdb(deviceId, ['uninstall', packageName], {timeout: 60000});
    } else {
      console.warn('勾选了卸载重装，但未能解析包名，将直接覆盖安装');
    }
  }

  const cleaned = toAdbInstallFlags(working.filter(opt => opt !== 'reinstall' && opt !== 'launch'));
  if (launch && packageName) cleaned.launchPackageName = packageName;
  return cleaned;
}

async function finishInstallWithLaunch(deviceId, options, output) {
  if (options.launchPackageName && /Success/i.test(output)) {
    try {
      await openAppOnDevice(deviceId, options.launchPackageName);
      return `${output}\n应用已自动启动`;
    } catch (launchError) {
      console.error('启动应用失败:', launchError);
      return `${output}\n应用启动失败`;
    }
  }
  return output;
}

function installApksFile(deviceId, apkPath, options = ['-r']) {
  return installSplitArchive(deviceId, apkPath, options, 'androbox_apks');
}

function installApkmFile(deviceId, apkPath, options = ['-r']) {
  return installSplitArchive(deviceId, apkPath, options, 'androbox_apkm');
}

async function installXapkFile(deviceId, apkPath, options = ['-r']) {
  const tempDir = await extractArchiveToTemp(apkPath, 'androbox_xapk');
  try {
    const prepared = await handleInstallOption(deviceId, apkPath, options);

    let baseApkFile = '';
    try {
      const manifestPath = path.join(tempDir, 'manifest.json');
      if (await pathExists(manifestPath)) {
        const manifest = JSON.parse(await fsp.readFile(manifestPath, 'utf8'));
        if (manifest.split_apks && Array.isArray(manifest.split_apks)) {
          const baseApk = manifest.split_apks.find(apk => apk.id === 'base');
          if (baseApk && baseApk.file) {
            baseApkFile = path.join(tempDir, baseApk.file);
          }
        }
      }
    } catch (manifestError) {
      console.error('读取 XAPK 清单文件失败:', manifestError);
    }

    let apkFiles = orderBaseFirst(await collectApkFiles(tempDir));
    if (baseApkFile && await pathExists(baseApkFile)) {
      apkFiles = [baseApkFile, ...apkFiles.filter(file => file !== baseApkFile)];
    }

    const obbDir = path.join(tempDir, 'Android', 'obb');
    if (await pathExists(obbDir)) {
      const packageDirs = await fsp.readdir(obbDir);
      for (const packageDir of packageDirs) {
        const packagePath = path.join(obbDir, packageDir);
        if (!(await fsp.stat(packagePath)).isDirectory()) continue;
        const obbFiles = (await fsp.readdir(packagePath)).filter(file => file.endsWith('.obb'));
        await runAdb(deviceId, ['shell', 'mkdir', '-p', `/sdcard/Android/obb/${packageDir}`], {timeout: 15000});
        for (const obbFile of obbFiles) {
          const obbFilePath = path.join(packagePath, obbFile);
          const push = await runAdb(
            deviceId,
            ['push', obbFilePath, `/sdcard/Android/obb/${packageDir}/`],
            {timeout: 300000}
          );
          if (push.error) {
            console.error('推送 OBB 失败:', push.stderr || push.error.message);
          }
        }
      }
    }

    if (!apkFiles.length) throw new Error('XAPK 文件中未找到任何 APK 文件');
    const profile = await getDeviceInstallProfile(deviceId);
    apkFiles = orderBaseFirst(filterSplitsForDevice(apkFiles, profile));
    const installed = await installApkPaths(deviceId, apkFiles, prepared);
    return finishInstallWithLaunch(deviceId, {
      ...prepared,
      launchPackageName: installed.launchPackageName || prepared.launchPackageName
    }, installed.output);
  } finally {
    try {
      await fsp.rm(tempDir, {recursive: true, force: true});
    } catch (cleanupError) {
      console.error('清理临时文件失败:', cleanupError);
    }
  }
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
  setBusy(sourceButton, busy);
  if (otherButton && otherButton !== sourceButton) otherButton.disabled = busy;
}

// 处理安装 APK 的 UI 逻辑
function installApk(filePath, sourceButton) {
  let safeFilePath;
  try {
    safeFilePath = assertAuthorizedPath('apk-install', filePath, {
      message: 'APK 路径未经用户选择或不在允许范围内'
    });
  } catch (error) {
    return Promise.reject(error);
  }

  // 清空本页错误区
  const apkCard = document.querySelector('#install-apk .card');
  const previousMessages = apkCard.querySelectorAll('.alert-danger, .alert-success');
  previousMessages.forEach(message => message.remove());

  // 隐藏命令行输出
  document.getElementById('install-output').style.display = 'none';
  
  // 禁用选择文件和重新安装按钮，被点的那个转圈
  const selectBtn = document.getElementById('select-install-apk');
  const reinstallBtn = document.getElementById('reinstall-apk-btn');
  const busyBtn = sourceButton || reinstallBtn || selectBtn;
  markPairBusy(busyBtn, selectBtn === busyBtn ? reinstallBtn : selectBtn, true);

  // 显示加载中
  showLoading(apkCard, '正在安装 APK...');

  // 提取文件扩展名
  const filename = safeFilePath.split(/[\\/]/).pop();
  const extension = filename.toLowerCase().split('.').pop();

  // 获取安装选项
  const installOptions = getSelectedInstallOptions();

  return resolveTargetDeviceId()
    .then(deviceId => {
      switch (extension) {
        case 'apk':
          return installApkFile(deviceId, safeFilePath, installOptions);
        case 'apks':
          return installApksFile(deviceId, safeFilePath, installOptions);
        case 'apkm':
          return installApkmFile(deviceId, safeFilePath, installOptions);
        case 'xapk':
          return installXapkFile(deviceId, safeFilePath, installOptions);
        default:
          throw new Error(`不支持的文件格式: ${extension}`);
      }
    })
    .then(result => {
      // 移除加载提示
      removeLoading(apkCard);
      markPairBusy(busyBtn, selectBtn === busyBtn ? reinstallBtn : selectBtn, false);
      if (reinstallBtn) reinstallBtn.dataset.apkPath = safeFilePath;

      // 根据结果显示提示或错误
      if (result.includes('Success') || result.includes('成功')) {
        // 显示成功提示
        const successDiv = document.createElement('div');
        successDiv.className = 'alert alert-success';
        const strong = document.createElement('strong');
        strong.textContent = '成功：';
        successDiv.appendChild(strong);
        successDiv.appendChild(document.createTextNode('APK 安装成功'));
        apkCard.appendChild(successDiv);
      } else {
        // 显示警告信息
        showError(apkCard, '安装可能失败，请检查设备连接状态', 0); // 0 表示不自动移除
      }

      return result;
    })
    .catch(error => {
      // 移除加载提示
      removeLoading(apkCard);
      markPairBusy(busyBtn, selectBtn === busyBtn ? reinstallBtn : selectBtn, false);

      // 显示错误信息，保留到下次操作
      const errorMsg = error.toString();
      showError(apkCard, errorMsg, 0); // 0 表示不自动移除
      console.error('安装 APK 出错:', error);

      throw error;
    });
}

// 在设备上打开应用
async function openAppOnDevice(deviceId, packageName) {
  const result = await runAdb(
    deviceId,
    ['shell', 'monkey', '-p', packageName, '-c', 'android.intent.category.LAUNCHER', '1'],
    {timeout: 30000}
  );
  if (result.error) {
    const error = result.error;
    error.details = (result.stderr || result.stdout || error.message).trim();
    throw error;
  }
  return true;
}

// 初始化单个拖放区域
function initDropZone(dropZoneId, callback) {
  const scope = dropZoneId === 'install-drop-zone'
    ? 'apk-install'
    : dropZoneId === 'analyze-drop-zone'
      ? 'apk-analyze'
      : null;
  const dropZone = document.getElementById(dropZoneId);
  if (!dropZone || !scope) return;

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
    if (typeof Event !== 'undefined' && e instanceof Event && !e.isTrusted) return;

    const files = e.dataTransfer && e.dataTransfer.files;
    if (files && files.length > 0) {
      const file = files[0];
      // 检查是否为支持的文件类型
      const filePath = file && file.path;
      if (!filePath) return;
      const fileExt = path.extname(filePath).toLowerCase();

      // 检查是否为支持的文件类型
      if (['.apk', '.apks', '.apkm', '.xapk'].includes(fileExt)) {
        let safePath;
        try {
          safePath = authorizePath(scope, filePath);
        } catch (error) {
          showToast(error.message || '无效的文件路径');
          return;
        }
        // 传递文件路径和类型（不带点的扩展名）
        const extType = fileExt.substring(1); // 移除开头的点
        callback(safePath, extType);
      } else {
        showToast('仅支持 .apk、.apks、.apkm 和 .xapk 文件类型');
      }
    }
  });
}

module.exports = {
  installApk,
  initDropZone,
  openAppOnDevice,
  parseInstallResult,
  toAdbInstallFlags,
  filterSplitsForDevice,
  splitConfigToken,
  orderBaseFirst
};