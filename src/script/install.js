const fsp = require('fs').promises;
const path = require('path');
const {getAdbPath} = require('./settings.js');
const {execAdbRaw, withDevice} = require('./adb.js');
const {
  getTempDir,
  extractZipArchive,
  pathExists,
  collectApkFiles
} = require('./utils.js');
const {resolveTargetDeviceId} = require('./device.js');
const {parseApkPackage} = require('./apk-manifest.js');
const {assertAuthorizedPath, isInsideDir} = require('./path-guard');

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
  const source = Array.isArray(options)
    ? options
    : (options && Array.isArray(options.flags) ? options.flags : []);
  const flags = [];
  source.forEach(opt => {
    if (!opt || opt === 'reinstall' || opt === 'launch') return;
    if (typeof opt === 'string' && opt.startsWith('-') && !flags.includes(opt)) {
      flags.push(opt);
    }
  });
  if (!flags.includes('-r')) flags.unshift('-r');
  return {
    flags,
    launchPackageName: options && options.launchPackageName ? options.launchPackageName : null
  };
}

function buildInstallArgs(apkFiles, options) {
  const {flags} = toAdbInstallFlags(options);
  return apkFiles.length === 1
    ? ['install', ...flags, apkFiles[0]]
    : ['install-multiple', ...flags, ...apkFiles];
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
    const aBase = /(?:^|[\\/])base\.apk$/i.test(a) ? 0 : 1;
    const bBase = /(?:^|[\\/])base\.apk$/i.test(b) ? 0 : 1;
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
    const aBase = /(?:^|[\\/])base\.apk$/i.test(a) ? 0 : 1;
    const bBase = /(?:^|[\\/])base\.apk$/i.test(b) ? 0 : 1;
    return aBase - bBase;
  });
}

async function installApkPaths(deviceId, apkFiles, options) {
  const {launchPackageName} = toAdbInstallFlags(options);
  if (!deviceId) throw new Error('请先连接一个设备');
  if (!apkFiles.length) throw new Error('未找到可安装的 APK 文件');

  const args = buildInstallArgs(apkFiles, options);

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
    let apkFiles = orderBaseFirst(await collectApkFiles(tempDir));
    if (!apkFiles.length) throw new Error('压缩包中未找到任何 APK 文件');

    const prepared = await handleInstallOption(deviceId, apkFiles[0], options);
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

async function handleInstallOption(deviceId, baseApkPath, options = [], packageNameHint = null) {
  const working = Array.isArray(options) ? options.slice() : ['-r'];
  const reinstall = working.includes('reinstall');
  const launch = working.includes('launch');
  let packageName = packageNameHint || null;

  if ((reinstall || launch) && !packageName && baseApkPath) {
    try {
      const parsed = parseApkPackage(baseApkPath);
      packageName = parsed && parsed.packageName ? parsed.packageName : null;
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

function isSafeObbPackageDir(name) {
  const value = String(name || '');
  return Boolean(value) && value !== '.' && value !== '..' && /^[A-Za-z0-9._-]+$/.test(value);
}

function shellSingleQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

async function installXapkFile(deviceId, apkPath, options = ['-r']) {
  const tempDir = await extractArchiveToTemp(apkPath, 'androbox_xapk');
  try {
    let baseApkFile = '';
    let manifestPackageName = null;
    try {
      const manifestPath = path.join(tempDir, 'manifest.json');
      if (await pathExists(manifestPath)) {
        const manifest = JSON.parse(await fsp.readFile(manifestPath, 'utf8'));
        if (manifest.package_name) manifestPackageName = String(manifest.package_name).trim() || null;
        if (manifest.split_apks && Array.isArray(manifest.split_apks)) {
          const baseApk = manifest.split_apks.find(apk => apk.id === 'base');
          if (baseApk && baseApk.file) {
            const candidate = path.resolve(tempDir, String(baseApk.file));
            if (isInsideDir(candidate, tempDir)) {
              baseApkFile = candidate;
            }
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
    if (!apkFiles.length) throw new Error('XAPK 文件中未找到任何 APK 文件');

    // 先处理卸载重装，再推送 OBB，避免 uninstall 把刚推的 OBB 清掉
    const prepared = await handleInstallOption(deviceId, apkFiles[0], options, manifestPackageName);

    const obbDir = path.join(tempDir, 'Android', 'obb');
    if (await pathExists(obbDir)) {
      const packageDirs = await fsp.readdir(obbDir);
      for (const packageDir of packageDirs) {
        if (!isSafeObbPackageDir(packageDir)) {
          console.warn('跳过非法 OBB 目录名:', packageDir);
          continue;
        }
        const packagePath = path.join(obbDir, packageDir);
        if (!(await fsp.stat(packagePath)).isDirectory()) continue;
        const obbFiles = (await fsp.readdir(packagePath)).filter(file => file.endsWith('.obb'));
        const remoteObbDir = `/sdcard/Android/obb/${packageDir}`;
        await runAdb(deviceId, ['shell', `mkdir -p ${shellSingleQuote(remoteObbDir)}`], {timeout: 15000});
        for (const obbFile of obbFiles) {
          const obbFilePath = path.join(packagePath, obbFile);
          const push = await runAdb(
            deviceId,
            ['push', obbFilePath, `${remoteObbDir}/`],
            {timeout: 300000}
          );
          if (push.error) {
            console.error('推送 OBB 失败:', push.stderr || push.error.message);
          }
        }
      }
    }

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

// 安装 APK（仅执行校验与 ADB 安装，UI 状态由渲染层负责）
async function installApk(filePath, installOptions = ['-r']) {
  const safeFilePath = assertAuthorizedPath('apk-install', filePath, {
    message: 'APK 路径未经用户选择或不在允许范围内'
  });

  const filename = safeFilePath.split(/[\\/]/).pop();
  const extension = filename.toLowerCase().split('.').pop();
  const options = Array.isArray(installOptions) && installOptions.length ? installOptions : ['-r'];

  const deviceId = await resolveTargetDeviceId();
  switch (extension) {
    case 'apk':
      return installApkFile(deviceId, safeFilePath, options);
    case 'apks':
      return installApksFile(deviceId, safeFilePath, options);
    case 'apkm':
      return installApkmFile(deviceId, safeFilePath, options);
    case 'xapk':
      return installXapkFile(deviceId, safeFilePath, options);
    default:
      throw new Error(`不支持的文件格式: ${extension}`);
  }
}

// 在设备上打开应用
async function openAppOnDevice(deviceId, packageName) {
  const result = await runAdb(
    deviceId,
    ['shell', 'monkey', '-p', packageName, '-c', 'android.intent.category.LAUNCHER', '1'],
    {timeout: 30000}
  );
  const combined = `${result.stdout || ''}\n${result.stderr || ''}`.trim();
  if (result.error) {
    const error = result.error;
    error.details = combined || error.message;
    throw error;
  }
  if (/No activities found to run|monkey aborted/i.test(combined)) {
    throw new Error('未找到可启动的入口界面');
  }
  return true;
}

module.exports = {
  installApk,
  openAppOnDevice,
  parseInstallResult,
  toAdbInstallFlags,
  buildInstallArgs,
  filterSplitsForDevice,
  splitConfigToken,
  orderBaseFirst,
  isSafeObbPackageDir
};