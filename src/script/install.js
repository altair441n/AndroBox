const fsp = require('fs').promises;
const path = require('path');
const {getAdbPath} = require('./settings.js');
const {execAdbRaw, withDevice, formatAdbError} = require('./adb.js');
const {
  createTempDir,
  extractZipArchive,
  pathExists,
  collectApkFiles
} = require('./utils.js');
const {resolveTargetDeviceId} = require('./device.js');
const {parseApkPackage} = require('./apk-manifest.js');
const {assertAuthorizedPath, isInsideDir} = require('./path-guard');

const ABI_SPLIT_TOKENS = ['arm64_v8a', 'armeabi_v7a', 'armeabi', 'x86_64', 'x86', 'riscv64', 'mips64', 'mips'];
const DENSITY_DPI = {
  ldpi: 120,
  mdpi: 160,
  tvdpi: 213,
  hdpi: 240,
  xhdpi: 320,
  xxhdpi: 480,
  xxxhdpi: 640
};
const CONCRETE_DENSITY_TOKENS = Object.keys(DENSITY_DPI);
const DENSITY_SPLIT_TOKENS = [...CONCRETE_DENSITY_TOKENS, 'anydpi', 'nodpi'];

const BUNDLETOOL_SPLIT_TOKEN_RE = /^(.+)-(arm64[_-]v8a|armeabi[_-]v7a|armeabi|x86_64|x86|riscv64|mips64|mips|ldpi|mdpi|hdpi|xhdpi|xxhdpi|xxxhdpi|tvdpi|anydpi|nodpi)\.apk$/i;

const INSTALL_ERROR_REASONS = {
  INSTALL_FAILED_UPDATE_INCOMPATIBLE: '签名与已安装版本不一致，请勾选「卸载重装」',
  INSTALL_FAILED_VERSION_DOWNGRADE: '包版本低于已安装版本，请勾选「允许降级」或「卸载重装」',
  INSTALL_FAILED_TEST_ONLY: '测试包，请勾选「允许测试包」',
  INSTALL_FAILED_USER_RESTRICTED: '手机端拒绝安装，请在手机上确认安装或开启 USB 安装权限',
  INSTALL_FAILED_NO_MATCHING_ABIS: '安装包不包含当前设备支持的 CPU 架构',
  INSTALL_FAILED_OLDER_SDK: '设备系统版本低于应用要求的最低 SDK 版本',
  INSTALL_FAILED_NEWER_SDK: '设备系统版本高于应用支持的最大 SDK 版本',
  INSTALL_FAILED_INSUFFICIENT_STORAGE: '设备存储空间不足',
  INSTALL_FAILED_ALREADY_EXISTS: '应用已存在，请勾选「卸载重装」',
  INSTALL_FAILED_INVALID_APK: '安装包无效或已损坏',
  INSTALL_FAILED_MISSING_SPLIT: '缺少必需的分包（Split APK）',
  INSTALL_FAILED_DUPLICATE_PERMISSION: '应用权限与设备上其他应用冲突',
  INSTALL_FAILED_SHARED_USER_INCOMPATIBLE: '共享用户签名不一致，请先卸载冲突应用',
  INSTALL_FAILED_CONFLICTING_PROVIDER: 'ContentProvider 名称与已安装应用冲突',
  INSTALL_FAILED_DEPRECATED_SDK_VERSION: '应用 targetSdk 过低，当前系统拒绝安装',
  INSTALL_FAILED_VERIFICATION_FAILURE: '手机端安全校验未通过，请留意手机屏幕提示',
  INSTALL_FAILED_VERIFICATION_TIMEOUT: '手机端安装校验超时，请留意手机屏幕弹窗',
  INSTALL_PARSE_FAILED_NO_CERTIFICATES: 'APK 未签名或签名损坏',
  INSTALL_PARSE_FAILED_INCONSISTENT_CERTIFICATES: '分包签名不一致，请检查压缩包完整性',
  INSTALL_PARSE_FAILED_MANIFEST_MALFORMED: '无法解析安装包清单，APK 可能已损坏',
  INSTALL_PARSE_FAILED_UNEXPECTED_EXCEPTION: '解析安装包异常，APK 可能已损坏',
  INSTALL_PARSE_FAILED_NOT_APK: '不是有效的 APK 安装包',
  INSTALL_CANCELED_BY_USER: '已在手机端取消安装'
};

function formatInstallError(rawOutput) {
  const text = String(rawOutput || '').trim();
  if (!text) return '安装失败';
  const codeMatch = /\b(INSTALL_(?:PARSE_)?FAILED_[A-Z0-9_]+|INSTALL_CANCELED_BY_USER)\b/.exec(text);
  if (codeMatch) {
    const code = codeMatch[1];
    const reason = INSTALL_ERROR_REASONS[code];
    if (reason) return `${reason}（${code}）`;
  }
  return formatAdbError(text, text);
}

const INSTALL_TIMEOUT_BASE_MS = 180000;
const INSTALL_TIMEOUT_MAX_MS = 600000;
const OBB_PUSH_TIMEOUT_BASE_MS = 300000;
const OBB_PUSH_TIMEOUT_MAX_MS = 900000;
const TIMEOUT_STEP_BYTES = 200 * 1024 * 1024;
const TIMEOUT_STEP_MS = 60000;

function computeInstallTimeoutMs(totalBytes) {
  const bytes = Number(totalBytes) || 0;
  if (bytes <= 0) return INSTALL_TIMEOUT_BASE_MS;
  const extraSteps = Math.floor(bytes / TIMEOUT_STEP_BYTES);
  return Math.min(INSTALL_TIMEOUT_MAX_MS, INSTALL_TIMEOUT_BASE_MS + extraSteps * TIMEOUT_STEP_MS);
}

function computeObbPushTimeoutMs(fileBytes) {
  const bytes = Number(fileBytes) || 0;
  if (bytes <= 0) return OBB_PUSH_TIMEOUT_BASE_MS;
  const extraSteps = Math.floor(bytes / TIMEOUT_STEP_BYTES);
  return Math.min(OBB_PUSH_TIMEOUT_MAX_MS, OBB_PUSH_TIMEOUT_BASE_MS + extraSteps * TIMEOUT_STEP_MS);
}

async function sumFileSizes(filePaths) {
  let total = 0;
  for (const filePath of filePaths || []) {
    try {
      const stat = await fsp.stat(filePath);
      total += stat.size || 0;
    } catch (error) {}
  }
  return total;
}

function reportProgress(onProgress, message) {
  if (typeof onProgress !== 'function' || !message) return;
  try {
    onProgress(message);
  } catch (error) {
    // 忽略进度回调异常，不影响主安装流程
  }
}

function runAdb(deviceId, args, options = {}) {
  return execAdbRaw(withDevice(deviceId, args), {
    timeout: options.timeout || 180000,
    maxBuffer: 16 * 1024 * 1024
  });
}

// adb install 把 Progress/Success 打到 stderr；以独立状态行 Success/Failure 判定结果，避免误命中文件路径里的 Success
function parseInstallResult({error, stdout, stderr}) {
  const text = `${stdout || ''}\n${stderr || ''}`.replace(/\r/g, '').trim();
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
  if (!error && /(?:^|\n)\s*Success\s*(?:$|\n)/i.test(text)) {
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

function normalizeAbiToken(raw) {
  return String(raw || '').trim().toLowerCase().replace(/-/g, '_');
}

function normalizeSplitModuleKey(prefix) {
  const cleaned = String(prefix || '').trim().toLowerCase().replace(/[._-]+$/, '');
  if (!cleaned || cleaned === 'split' || cleaned === 'base') return 'base';
  return cleaned;
}

// 识别 Play/APKM/XAPK（含 DFM）与 bundletool 分包名，返回所属模块名和配置 token
function parseSplitMeta(filePath) {
  const name = path.basename(filePath).toLowerCase();

  // split_config.<token>.apk / config.<token>.apk / <module>.config.<token>.apk / <module>_config.<token>.apk
  const configMatch = name.match(/^(?:(.*?)[._-])?config\.([a-z0-9_-]+)\.apk$/i);
  if (configMatch) {
    const moduleKey = normalizeSplitModuleKey(configMatch[1]);
    const rawToken = configMatch[2].toLowerCase();
    const abiCandidate = normalizeAbiToken(rawToken);
    const token = ABI_SPLIT_TOKENS.includes(abiCandidate) ? abiCandidate : rawToken;
    return {moduleKey, token};
  }

  // bundletool: base-arm64_v8a.apk / base-xxhdpi.apk / feature_foo-arm64_v8a.apk
  const btMatch = name.match(BUNDLETOOL_SPLIT_TOKEN_RE);
  if (btMatch) {
    const moduleKey = normalizeSplitModuleKey(btMatch[1]);
    const rawToken = btMatch[2].toLowerCase();
    const abiCandidate = normalizeAbiToken(rawToken);
    const token = ABI_SPLIT_TOKENS.includes(abiCandidate) ? abiCandidate : rawToken;
    return {moduleKey, token};
  }

  return null;
}

function splitConfigToken(filePath) {
  const meta = parseSplitMeta(filePath);
  return meta ? meta.token : null;
}

function dpiToDensityBucket(densityDpi) {
  if (!Number.isFinite(densityDpi) || densityDpi <= 0) return null;
  if (densityDpi >= 560) return 'xxxhdpi';
  if (densityDpi >= 400) return 'xxhdpi';
  if (densityDpi >= 280) return 'xhdpi';
  if (densityDpi >= 200) return 'hdpi';
  if (densityDpi >= 140) return 'mdpi';
  return 'ldpi';
}

async function getDeviceInstallProfile(deviceId) {
  const script = [
    'echo __ABILIST__=$(getprop ro.product.cpu.abilist)',
    'echo __ABI1__=$(getprop ro.product.cpu.abi)',
    'echo __ABI2__=$(getprop ro.product.cpu.abi2)',
    'echo __DENSITY__=$(getprop ro.sf.lcd_density)',
    'echo __QDENSITY__=$(getprop qemu.sf.lcd_density)',
    'echo __WMDENSITY__=$(wm density 2>/dev/null | tr "\\n" " ")'
  ].join(';');

  const result = await runAdb(deviceId, ['shell', script], {timeout: 5000});
  const props = {};
  String(result.stdout || '').split(/\r?\n/).forEach(line => {
    const match = /^__([A-Z0-9]+)__=(.*)$/.exec(line.trim());
    if (match) props[match[1]] = match[2].trim();
  });

  const abiRaw = props.ABILIST || [props.ABI1, props.ABI2].filter(Boolean).join(',');
  const abis = [...new Set(
    abiRaw
      .split(',')
      .map(normalizeAbiToken)
      .filter(Boolean)
  )];

  let densityDpi = Number(props.DENSITY) || Number(props.QDENSITY) || 0;
  if (!densityDpi && props.WMDENSITY) {
    const overrideMatch = /Override density:\s*(\d+)/i.exec(props.WMDENSITY);
    const physicalMatch = /Physical density:\s*(\d+)/i.exec(props.WMDENSITY);
    densityDpi = Number((overrideMatch && overrideMatch[1]) || (physicalMatch && physicalMatch[1]) || 0);
  }

  return {
    abis,
    density: dpiToDensityBucket(densityDpi),
    densityDpi
  };
}

function selectStandaloneApk(standaloneFiles, profile) {
  if (standaloneFiles.length <= 1) return standaloneFiles.slice();
  const profileAbis = (profile && Array.isArray(profile.abis) ? profile.abis : [])
    .map(normalizeAbiToken)
    .filter(Boolean);
  const targetDpi = (profile && Number(profile.densityDpi) > 0)
    ? Number(profile.densityDpi)
    : (profile && profile.density ? (DENSITY_DPI[profile.density] || 0) : 0);

  const scored = standaloneFiles.map(file => {
    const lower = path.basename(file).toLowerCase().replace(/-/g, '_');
    const matchedAbi = ABI_SPLIT_TOKENS.find(abi => new RegExp(`(?:^|_)${abi}(?:_|\\.|$)`).test(lower)) || null;
    const matchedDensity = CONCRETE_DENSITY_TOKENS.find(d => new RegExp(`(?:^|_)${d}(?:_|\\.|$)`).test(lower)) || null;

    let abiScore = 1000;
    if (matchedAbi) {
      if (profileAbis.length) {
        const idx = profileAbis.indexOf(matchedAbi);
        abiScore = idx === -1 ? 10000 : idx;
      } else {
        abiScore = ABI_SPLIT_TOKENS.indexOf(matchedAbi);
      }
    } else if (/universal/i.test(lower)) {
      abiScore = 500;
    }

    let densityDiff = 500;
    if (matchedDensity && targetDpi > 0) {
      densityDiff = Math.abs(DENSITY_DPI[matchedDensity] - targetDpi);
    } else if (matchedDensity) {
      densityDiff = 640 - DENSITY_DPI[matchedDensity];
    }

    return {file, abiScore, densityDiff};
  });

  scored.sort((a, b) => a.abiScore - b.abiScore || a.densityDiff - b.densityDiff);
  return [scored[0].file];
}

function pickBestDensityCandidate(candidates, profile) {
  if (!candidates.length) return null;
  const preferredDensity = profile && profile.density ? String(profile.density).toLowerCase() : '';
  if (preferredDensity) {
    const exact = candidates.find(item => item.token === preferredDensity);
    if (exact) return exact;
  }
  const targetDpi = (profile && Number(profile.densityDpi) > 0)
    ? Number(profile.densityDpi)
    : (DENSITY_DPI[preferredDensity] || 0);

  const sorted = candidates.slice().sort((a, b) => {
    const dpiA = DENSITY_DPI[a.token] || 0;
    const dpiB = DENSITY_DPI[b.token] || 0;
    if (targetDpi > 0) {
      const diffA = Math.abs(dpiA - targetDpi);
      const diffB = Math.abs(dpiB - targetDpi);
      if (diffA !== diffB) return diffA - diffB;
    }
    return dpiB - dpiA;
  });
  return sorted[0];
}

// APKS/APKM/XAPK 常含全部 ABI/分辨率分包及动态特性模块（DFM），按模块分组并依设备 ABI 优先级与最近 DPI 筛选
function filterSplitsForDevice(apkFiles, profile = {}) {
  if (!Array.isArray(apkFiles) || !apkFiles.length) return [];

  // bundletool APKS 可能同时含 splits/ 与 standalones/；存在 splits/ 时忽略 standalones/
  const hasSplitsDir = apkFiles.some(file => /(?:^|[\\/])splits[\\/]/i.test(file));
  const pool = hasSplitsDir
    ? apkFiles.filter(file => !/(?:^|[\\/])standalones[\\/]/i.test(file))
    : apkFiles;

  const allStandalone = pool.length > 1 && pool.every(file => /(?:^|[\\/])standalones[\\/]/i.test(file));
  if (allStandalone) {
    return selectStandaloneApk(pool, profile);
  }

  const ranked = orderBaseFirst(pool);
  const profileAbis = (profile && Array.isArray(profile.abis) ? profile.abis : [])
    .map(normalizeAbiToken)
    .filter(Boolean);
  const abiPreferenceOrder = profileAbis.length ? profileAbis : ABI_SPLIT_TOKENS;

  const abiByModule = new Map();
  const densityByModule = new Map();
  const keepSet = new Set();

  for (const file of ranked) {
    const meta = parseSplitMeta(file);
    if (!meta) {
      keepSet.add(file);
      continue;
    }
    const {moduleKey, token} = meta;
    if (ABI_SPLIT_TOKENS.includes(token)) {
      if (!abiByModule.has(moduleKey)) abiByModule.set(moduleKey, []);
      abiByModule.get(moduleKey).push({file, token});
      continue;
    }
    if (DENSITY_SPLIT_TOKENS.includes(token)) {
      if (token === 'anydpi' || token === 'nodpi') {
        keepSet.add(file);
        continue;
      }
      if (!densityByModule.has(moduleKey)) densityByModule.set(moduleKey, []);
      densityByModule.get(moduleKey).push({file, token});
      continue;
    }
    // 语言分包或其他配置分包保持安装
    keepSet.add(file);
  }

  for (const candidates of abiByModule.values()) {
    const chosenAbi = abiPreferenceOrder.find(abi => candidates.some(item => item.token === abi));
    if (chosenAbi) {
      candidates.filter(item => item.token === chosenAbi).forEach(item => keepSet.add(item.file));
    }
  }

  for (const candidates of densityByModule.values()) {
    const best = pickBestDensityCandidate(candidates, profile);
    if (best) keepSet.add(best.file);
  }

  const selected = ranked.filter(file => keepSet.has(file));
  return selected.length ? selected : ranked;
}

function orderBaseFirst(apkFiles, preferredBase = '') {
  const preferredResolved = preferredBase ? path.resolve(preferredBase) : '';
  const rankOf = (file) => {
    if (preferredResolved && path.resolve(file) === preferredResolved) return 0;
    if (/(?:^|[\\/])base(?:-master)?\.apk$/i.test(file)) return 1;
    return 2;
  };
  return apkFiles.slice().sort((a, b) => rankOf(a) - rankOf(b));
}

async function installApkPaths(deviceId, apkFiles, options, onProgress = null) {
  const {launchPackageName} = toAdbInstallFlags(options);
  if (!deviceId) throw new Error('请先连接一个设备');
  if (!apkFiles.length) throw new Error('未找到可安装的 APK 文件');

  const args = buildInstallArgs(apkFiles, options);
  const totalBytes = await sumFileSizes(apkFiles);
  const timeout = computeInstallTimeoutMs(totalBytes);

  reportProgress(onProgress, apkFiles.length === 1 ? '正在安装 APK...' : `正在安装分包（共 ${apkFiles.length} 个）...`);
  console.log('执行安装命令:', getAdbPath(), args.join(' '));
  const result = parseInstallResult(await runAdb(deviceId, args, {timeout}));
  if (!result.ok) throw new Error(formatInstallError(result.output));
  return {output: result.output, launchPackageName};
}

async function installSplitArchive(deviceId, archivePath, options, prefix, onProgress = null) {
  let tempDir = '';
  try {
    reportProgress(onProgress, '正在解压分包...');
    tempDir = await createTempDir(prefix);
    await extractZipArchive(archivePath, tempDir);

    let apkFiles = orderBaseFirst(await collectApkFiles(tempDir));
    if (!apkFiles.length) throw new Error('压缩包中未找到任何 APK 文件');

    reportProgress(onProgress, '正在匹配设备分包...');
    const profile = await getDeviceInstallProfile(deviceId);
    apkFiles = orderBaseFirst(filterSplitsForDevice(apkFiles, profile));
    const prepared = await handleInstallOption(deviceId, apkFiles[0], options, null, onProgress);
    console.log('将安装这些分包:', apkFiles.map(file => path.basename(file)).join(', '));

    const installed = await installApkPaths(deviceId, apkFiles, prepared, onProgress);
    return await finishInstallWithLaunch(deviceId, {
      ...prepared,
      launchPackageName: installed.launchPackageName || prepared.launchPackageName
    }, installed.output, onProgress);
  } finally {
    if (tempDir) {
      try {
        await fsp.rm(tempDir, {recursive: true, force: true});
      } catch (cleanupError) {
        console.error('清理临时文件失败:', cleanupError);
      }
    }
  }
}

async function installApkFile(deviceId, apkPath, options = ['-r'], onProgress = null) {
  const prepared = await handleInstallOption(deviceId, apkPath, options, null, onProgress);
  const installed = await installApkPaths(deviceId, [apkPath], prepared, onProgress);
  return finishInstallWithLaunch(deviceId, {
    ...prepared,
    launchPackageName: installed.launchPackageName || prepared.launchPackageName
  }, installed.output, onProgress);
}

function isSafePackageName(name) {
  const value = String(name || '').trim();
  return /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)+$/.test(value);
}

async function handleInstallOption(deviceId, baseApkPath, options = [], packageNameHint = null, onProgress = null) {
  const working = Array.isArray(options) ? options.slice() : ['-r'];
  const reinstall = working.includes('reinstall');
  const launch = working.includes('launch');
  let packageName = isSafePackageName(packageNameHint) ? String(packageNameHint).trim() : null;

  if ((reinstall || launch) && !packageName && baseApkPath) {
    try {
      const parsed = parseApkPackage(baseApkPath);
      const candidate = parsed && parsed.packageName ? String(parsed.packageName).trim() : '';
      packageName = isSafePackageName(candidate) ? candidate : null;
    } catch (error) {
      console.error('解析包名失败', error);
      packageName = null;
    }
  }

  if (reinstall) {
    if (packageName) {
      reportProgress(onProgress, '正在卸载旧版本...');
      await runAdb(deviceId, ['uninstall', packageName], {timeout: 60000});
    } else {
      console.warn('勾选了卸载重装，但未能解析合法包名，将直接覆盖安装');
    }
  }

  const cleaned = toAdbInstallFlags(working.filter(opt => opt !== 'reinstall' && opt !== 'launch'));
  if (launch && packageName) cleaned.launchPackageName = packageName;
  return cleaned;
}

async function finishInstallWithLaunch(deviceId, options, output, onProgress = null) {
  if (options.launchPackageName && /Success/i.test(output)) {
    reportProgress(onProgress, '正在启动应用...');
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

function installApksFile(deviceId, apkPath, options = ['-r'], onProgress = null) {
  return installSplitArchive(deviceId, apkPath, options, 'androbox_apks', onProgress);
}

function installApkmFile(deviceId, apkPath, options = ['-r'], onProgress = null) {
  return installSplitArchive(deviceId, apkPath, options, 'androbox_apkm', onProgress);
}

function isSafeObbPackageDir(name) {
  const value = String(name || '');
  return Boolean(value) && value !== '.' && value !== '..' && /^[A-Za-z0-9._-]+$/.test(value);
}

function isSafeObbFileName(name) {
  const value = String(name || '');
  return Boolean(value) && value !== '.' && value !== '..' && /^[A-Za-z0-9._-]+\.obb$/i.test(value);
}

function shellSingleQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

async function findChildDirCaseInsensitive(parentDir, expectedName) {
  if (!(await pathExists(parentDir))) return null;
  const entries = await fsp.readdir(parentDir, {withFileTypes: true});
  const lower = expectedName.toLowerCase();
  const hit = entries.find(entry => entry.isDirectory() && entry.name.toLowerCase() === lower);
  return hit ? path.join(parentDir, hit.name) : null;
}

async function collectXapkObbTasks(tempDir, manifest, fallbackPackageName = null) {
  const tasks = [];
  const seenLocal = new Set();

  const addTask = (localPath, packageDir, fileName) => {
    const resolvedLocal = path.resolve(localPath);
    if (seenLocal.has(resolvedLocal)) return;
    if (!isInsideDir(resolvedLocal, tempDir)) return;
    if (!isSafeObbPackageDir(packageDir) || !isSafeObbFileName(fileName)) return;
    seenLocal.add(resolvedLocal);
    tasks.push({
      localPath: resolvedLocal,
      remoteDir: `/sdcard/Android/obb/${packageDir}`,
      remotePath: `/sdcard/Android/obb/${packageDir}/${fileName}`
    });
  };

  // 1. 优先读取 manifest.json 的 expansions 声明
  if (manifest && Array.isArray(manifest.expansions)) {
    for (const exp of manifest.expansions) {
      if (!exp || !exp.file) continue;
      const localCandidate = path.resolve(tempDir, String(exp.file));
      if (!isInsideDir(localCandidate, tempDir) || !(await pathExists(localCandidate))) continue;

      const installPath = String(exp.install_path || exp.file).replace(/\\/g, '/').replace(/^\/+/, '');
      const obbMatch = /^android\/obb\/([^/]+)\/([^/]+)$/i.exec(installPath);
      if (obbMatch) {
        addTask(localCandidate, obbMatch[1], obbMatch[2]);
        continue;
      }
      const fileName = path.basename(installPath);
      if (fallbackPackageName && isSafeObbFileName(fileName)) {
        addTask(localCandidate, fallbackPackageName, fileName);
      }
    }
  }

  // 2. 兼容目录式存放（大小写不敏感匹配 Android/obb/<pkg>/*.obb）
  const androidDir = await findChildDirCaseInsensitive(tempDir, 'Android');
  const obbDir = androidDir ? await findChildDirCaseInsensitive(androidDir, 'obb') : null;
  if (obbDir) {
    const packageDirs = await fsp.readdir(obbDir);
    for (const packageDir of packageDirs) {
      if (!isSafeObbPackageDir(packageDir)) {
        console.warn('跳过非法 OBB 目录名:', packageDir);
        continue;
      }
      const packagePath = path.join(obbDir, packageDir);
      if (!(await fsp.stat(packagePath)).isDirectory()) continue;
      const obbFiles = (await fsp.readdir(packagePath)).filter(file => /\.obb$/i.test(file));
      for (const obbFile of obbFiles) {
        addTask(path.join(packagePath, obbFile), packageDir, obbFile);
      }
    }
  }

  return tasks;
}

async function pushXapkObbs(deviceId, tasks, onProgress = null) {
  if (!tasks.length) return;
  const createdDirs = new Set();
  for (let i = 0; i < tasks.length; i++) {
    const task = tasks[i];
    reportProgress(
      onProgress,
      tasks.length === 1
        ? '正在推送 OBB 数据...'
        : `正在推送 OBB 数据（${i + 1}/${tasks.length}）...`
    );

    if (!createdDirs.has(task.remoteDir)) {
      const mkdirResult = await runAdb(
        deviceId,
        ['shell', `mkdir -p ${shellSingleQuote(task.remoteDir)}`],
        {timeout: 15000}
      );
      if (mkdirResult.error) {
        const msg = (mkdirResult.stderr || mkdirResult.stdout || mkdirResult.error.message || '').trim();
        throw new Error(`APK 已安装，但创建 OBB 目录失败：${formatAdbError(msg, msg)}`);
      }
      createdDirs.add(task.remoteDir);
    }

    const fileBytes = await sumFileSizes([task.localPath]);
    const push = await runAdb(
      deviceId,
      ['push', task.localPath, task.remotePath],
      {timeout: computeObbPushTimeoutMs(fileBytes)}
    );
    if (push.error) {
      const msg = (push.stderr || push.stdout || push.error.message || '').trim();
      throw new Error(`APK 已安装，但推送 OBB 失败：${formatAdbError(msg, msg)}`);
    }
  }
}

async function installXapkFile(deviceId, apkPath, options = ['-r'], onProgress = null) {
  let tempDir = '';
  try {
    reportProgress(onProgress, '正在解压 XAPK...');
    tempDir = await createTempDir('androbox_xapk');
    await extractZipArchive(apkPath, tempDir);

    let manifest = null;
    let baseApkFile = '';
    let manifestPackageName = null;
    try {
      const manifestPath = path.join(tempDir, 'manifest.json');
      if (await pathExists(manifestPath)) {
        manifest = JSON.parse(await fsp.readFile(manifestPath, 'utf8'));
        if (manifest.package_name && isSafePackageName(manifest.package_name)) {
          manifestPackageName = String(manifest.package_name).trim();
        }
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

    const validBaseApk = baseApkFile && await pathExists(baseApkFile) ? baseApkFile : '';
    let apkFiles = orderBaseFirst(await collectApkFiles(tempDir), validBaseApk);
    if (!apkFiles.length) throw new Error('XAPK 文件中未找到任何 APK 文件');

    reportProgress(onProgress, '正在匹配设备分包...');
    const profile = await getDeviceInstallProfile(deviceId);
    apkFiles = orderBaseFirst(filterSplitsForDevice(apkFiles, profile), validBaseApk);

    // 顺序：卸载(可选) -> 安装 APK -> 推送 OBB -> 启动应用
    // 既避免 uninstall 清掉刚推的 OBB，也避免 APK 安装失败时在手机残留大体积 OBB
    const prepared = await handleInstallOption(deviceId, apkFiles[0], options, manifestPackageName, onProgress);
    const installed = await installApkPaths(deviceId, apkFiles, prepared, onProgress);

    const obbTasks = await collectXapkObbTasks(
      tempDir,
      manifest,
      installed.launchPackageName || prepared.launchPackageName || manifestPackageName
    );
    await pushXapkObbs(deviceId, obbTasks, onProgress);

    return finishInstallWithLaunch(deviceId, {
      ...prepared,
      launchPackageName: installed.launchPackageName || prepared.launchPackageName
    }, installed.output, onProgress);
  } finally {
    if (tempDir) {
      try {
        await fsp.rm(tempDir, {recursive: true, force: true});
      } catch (cleanupError) {
        console.error('清理临时文件失败:', cleanupError);
      }
    }
  }
}

// 安装 APK（仅执行校验与 ADB 安装，UI 状态由渲染层负责）
async function installApk(filePath, installOptions = ['-r'], onProgress = null) {
  const safeFilePath = assertAuthorizedPath('apk-install', filePath, {
    message: 'APK 路径未经用户选择或不在允许范围内'
  });

  let stat;
  try {
    stat = await fsp.stat(safeFilePath);
  } catch (error) {
    throw new Error('文件不存在，可能已被移动或删除');
  }
  if (!stat.isFile()) {
    throw new Error('所选路径不是有效文件');
  }

  const ext = path.extname(safeFilePath).toLowerCase();
  const options = Array.isArray(installOptions) && installOptions.length ? installOptions : ['-r'];

  const deviceId = await resolveTargetDeviceId();
  switch (ext) {
    case '.apk':
      return installApkFile(deviceId, safeFilePath, options, onProgress);
    case '.apks':
      return installApksFile(deviceId, safeFilePath, options, onProgress);
    case '.apkm':
      return installApkmFile(deviceId, safeFilePath, options, onProgress);
    case '.xapk':
      return installXapkFile(deviceId, safeFilePath, options, onProgress);
    default:
      throw new Error(`不支持的文件格式: ${ext ? ext.slice(1) : '未知'}`);
  }
}

function isSafeComponentName(component) {
  const value = String(component || '').trim();
  return /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)+\/[A-Za-z0-9_.$]+$/.test(value);
}

function parseResolvedComponent(output, expectedPackage = '') {
  const lines = String(output || '')
    .replace(/\r/g, '')
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!isSafeComponentName(line)) continue;
    if (expectedPackage && !line.startsWith(`${expectedPackage}/`)) continue;
    return line;
  }
  return null;
}

function isAmStartSuccessful(result) {
  if (!result || result.error) return false;
  const combined = `${result.stdout || ''}\n${result.stderr || ''}`.trim();
  if (/^\s*(?:Error:|Error type \d+|Exception|java\.lang\.|SecurityException)/im.test(combined)) {
    return false;
  }
  if (/does not exist|Activity class .* does not exist|Unable to resolve/i.test(combined)) {
    return false;
  }
  return /Starting:|Warning:\s*Activity not started/i.test(combined) || combined === '';
}

async function openAppOnDevice(deviceId, packageName) {
  if (!isSafePackageName(packageName)) {
    throw new Error('非法的包名，拒绝启动');
  }
  const safePkg = String(packageName).trim();

  // 优先通过 cmd package resolve-activity + am start 启动（Android 7+，避开部分 ROM 对 monkey 的限制）
  try {
    const resolved = await runAdb(
      deviceId,
      ['shell', `cmd package resolve-activity --brief ${shellSingleQuote(safePkg)}`],
      {timeout: 10000}
    );
    if (!resolved.error) {
      const component = parseResolvedComponent(resolved.stdout, safePkg);
      if (component) {
        const started = await runAdb(
          deviceId,
          ['shell', `am start -n ${shellSingleQuote(component)}`],
          {timeout: 15000}
        );
        if (isAmStartSuccessful(started)) return true;
      }
    }
  } catch (error) {
    // 旧系统无 cmd package 或 resolve 失败时回退 monkey
  }

  const result = await runAdb(
    deviceId,
    ['shell', `monkey -p ${shellSingleQuote(safePkg)} -c android.intent.category.LAUNCHER 1`],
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
  formatInstallError,
  computeInstallTimeoutMs,
  computeObbPushTimeoutMs,
  toAdbInstallFlags,
  buildInstallArgs,
  filterSplitsForDevice,
  parseSplitMeta,
  splitConfigToken,
  orderBaseFirst,
  isSafePackageName,
  isSafeComponentName,
  parseResolvedComponent,
  isAmStartSuccessful,
  isSafeObbPackageDir,
  collectXapkObbTasks
};
