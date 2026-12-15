const path = require('path');
const fsp = require('fs').promises;
const AdmZip = require('adm-zip');
const {getAdbExecOptions, ADB_DEFAULT_TIMEOUT_MS} = require('./settings');
const {execAdb, withDevice} = require('./adb');
const {resolveTargetDeviceId} = require('./device');
const {openAppOnDevice, isSafePackageName} = require('./install');
const {getTempDir} = require('./utils');
const {authorizePath, assertAuthorizedPath, normalizeLocalPath} = require('./path-guard');

const INTERNAL_NOISE_FRAGMENTS = new Set([
  'ReportFragment',
  'RequestManagerFragment',
  'SupportRequestManagerFragment',
  'SupportLifecycleFragmentImpl',
  'LifecycleFragment'
]);

function debugExecOptions(extra = {}) {
  return Object.assign({}, getAdbExecOptions({
    timeout: extra.timeout != null ? extra.timeout : Math.max(ADB_DEFAULT_TIMEOUT_MS, 15000),
    maxBuffer: extra.maxBuffer != null ? extra.maxBuffer : 8 * 1024 * 1024
  }), extra);
}

function expandComponentName(packageName, activityName) {
  const pkg = String(packageName || '').trim();
  const act = String(activityName || '').trim();
  if (!pkg || !act) return {packageName: pkg, activity: act, shortActivity: act};
  const fullActivity = act.startsWith('.')
    ? `${pkg}${act}`
    : (act.includes('.') ? act : `${pkg}.${act}`);
  const shortActivity = fullActivity.startsWith(`${pkg}.`)
    ? fullActivity.slice(pkg.length)
    : fullActivity;
  return {
    packageName: pkg,
    activity: fullActivity,
    shortActivity
  };
}

function parseForegroundFromActivitiesDump(output) {
  const text = String(output || '');
  const patterns = [
    /topResumedActivity=ActivityRecord\{[^\s]+\s+u\d+\s+([a-zA-Z0-9._]+)\/([a-zA-Z0-9.$_]+)/,
    /mResumedActivity:\s*ActivityRecord\{[^\s]+\s+u\d+\s+([a-zA-Z0-9._]+)\/([a-zA-Z0-9.$_]+)/,
    /ResumedActivity:\s*ActivityRecord\{[^\s]+\s+u\d+\s+([a-zA-Z0-9._]+)\/([a-zA-Z0-9.$_]+)/
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match) return expandComponentName(match[1], match[2]);
  }
  return null;
}

function parseForegroundFromWindowDump(output) {
  const text = String(output || '');
  const patterns = [
    /mCurrentFocus=Window\{[^\s]+\s+u\d+\s+([a-zA-Z0-9._]+)\/([a-zA-Z0-9.$_]+)/,
    /mFocusedApp=ActivityRecord\{[^\s]+\s+u\d+\s+([a-zA-Z0-9._]+)\/([a-zA-Z0-9.$_]+)/
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match) return expandComponentName(match[1], match[2]);
  }
  return null;
}

function extractActivityBlock(topDump, target) {
  const lines = String(topDump || '').split(/\r?\n/);
  const blocks = [];
  let current = null;
  for (const line of lines) {
    const match = line.match(/^\s*ACTIVITY\s+([a-zA-Z0-9._]+)\/([a-zA-Z0-9.$_]+)\b/);
    if (match) {
      current = {
        ...expandComponentName(match[1], match[2]),
        lines: []
      };
      blocks.push(current);
      continue;
    }
    if (current) current.lines.push(line);
  }
  if (!blocks.length) return [];

  if (target && target.packageName) {
    const exact = blocks.find(b =>
      b.packageName === target.packageName &&
      (!target.activity || b.activity === target.activity)
    );
    if (exact) return exact.lines;
    const samePkg = blocks.find(b => b.packageName === target.packageName);
    if (samePkg) return samePkg.lines;
  }
  return blocks[blocks.length - 1].lines;
}

function parseFragmentsFromActivityLines(lines) {
  const candidates = [];
  const stack = []; // active FragmentManager scopes: {indent, inlineHeader}
  let currentFragment = null;

  const flushFragment = () => {
    if (!currentFragment) return;
    const f = currentFragment;
    currentFragment = null;
    if (INTERNAL_NOISE_FRAGMENTS.has(f.name)) return;
    if (/report_fragment_tag/i.test(f.headerLine)) return;
    if (f.hidden || f.removing || f.detached || f.userVisibleHint === false) return;
    if (f.added === false) return;
    if (f.state !== null && f.state < 5) return;
    candidates.push(f);
  };

  for (const line of lines) {
    if (!line.trim()) continue;
    const indent = line.search(/\S/);
    const trimmed = line.trim();

    if (/^View Hierarchy:/.test(trimmed)) {
      flushFragment();
      stack.length = 0;
      continue;
    }

    // 离开当前 Fragment 详情块
    if (currentFragment && indent <= currentFragment.indent) {
      flushFragment();
    }

    // 检查是否开启新的 Active Fragments 作用域（支持独立行，也支持 AndroidX 拼在 mStopped=false 后的行尾）
    const activeMatch = trimmed.match(/^(.*?)\bActive Fragments(?:\s+in\s+[0-9a-fA-F]+)?:\s*$/);
    if (activeMatch) {
      flushFragment();
      const inlineHeader = Boolean(activeMatch[1].trim());
      stack.push({indent: inlineHeader ? null : indent});
      continue;
    }

    // 仅在不在某个 Fragment 详情块内部时，按缩进结束外层 Active Fragments 作用域
    if (!currentFragment) {
      while (stack.length) {
        const top = stack[stack.length - 1];
        if (top.indent === null) {
          if (/^(?:Added Fragments|Back Stack|FragmentManager misc state|Local\s+.+\s+State):/.test(trimmed)) {
            stack.pop();
            continue;
          }
          break;
        }
        if (indent < top.indent) {
          stack.pop();
          continue;
        }
        if (indent === top.indent && /:\s*$/.test(trimmed)) {
          stack.pop();
          continue;
        }
        break;
      }
    }

    if (!stack.length) continue;

    // 匹配 Fragment 条目头：如 "HomeFragment{1a2b3c4} ..." 或 "#0: HomeFragment{1a2b3c4 ...}"
    const fragMatch = trimmed.match(/^(?:#\d+:\s*)?([A-Za-z0-9_][A-Za-z0-9_$.]*)\{[0-9a-fA-F]+/);
    if (fragMatch && !/^FragmentManager$/.test(fragMatch[1]) && !/^Child FragmentManager$/.test(fragMatch[1])) {
      flushFragment();
      const top = stack[stack.length - 1];
      if (top && top.indent === null) top.indent = indent;
      const switcherMatch = trimmed.match(/\btag=(android:switcher:\d+):/);
      currentFragment = {
        name: fragMatch[1],
        headerLine: trimmed,
        switcherGroup: switcherMatch ? switcherMatch[1] : '',
        indent,
        hidden: false,
        removing: false,
        detached: false,
        added: null,
        userVisibleHint: null,
        menuVisible: null,
        state: null
      };
      continue;
    }

    if (currentFragment) {
      if (/\bmHidden=true\b/.test(trimmed)) currentFragment.hidden = true;
      if (/\bmRemoving=true\b/.test(trimmed)) currentFragment.removing = true;
      if (/\bmDetached=true\b/.test(trimmed)) currentFragment.detached = true;
      if (/\bmAdded=false\b/.test(trimmed)) currentFragment.added = false;
      if (/\bmAdded=true\b/.test(trimmed)) currentFragment.added = true;
      if (/\bmUserVisibleHint=false\b/.test(trimmed)) currentFragment.userVisibleHint = false;
      if (/\bmMenuVisible=true\b/.test(trimmed)) currentFragment.menuVisible = true;
      if (/\bmMenuVisible=false\b/.test(trimmed)) currentFragment.menuVisible = false;
      const stateMatch = trimmed.match(/\bmState=(\d+)\b/);
      if (stateMatch) currentFragment.state = Number(stateMatch[1]);
    }
  }

  flushFragment();

  // 对同一 ViewPager switcher 组，若存在 mMenuVisible=true 的当前页，过滤掉同组 mMenuVisible=false 的未选中页
  const activeSwitcherGroups = new Set(
    candidates.filter(f => f.switcherGroup && f.menuVisible === true).map(f => f.switcherGroup)
  );
  const result = [];
  const seen = new Set();
  for (const f of candidates) {
    if (f.switcherGroup && activeSwitcherGroups.has(f.switcherGroup) && f.menuVisible === false) {
      continue;
    }
    if (!seen.has(f.name)) {
      seen.add(f.name);
      result.push(f.name);
    }
  }
  return result;
}

function parseVisibleFragments(topDump, target = null) {
  const blockLines = extractActivityBlock(topDump, target);
  if (!blockLines.length) return [];
  return parseFragmentsFromActivityLines(blockLines);
}

async function getForegroundApp(deviceId = null) {
  const targetDeviceId = await resolveTargetDeviceId(deviceId);
  let info = null;
  try {
    const activitiesDump = await execAdb(
      withDevice(targetDeviceId, ['shell', 'dumpsys', 'activity', 'activities']),
      debugExecOptions({timeout: 8000})
    );
    info = parseForegroundFromActivitiesDump(activitiesDump);
  } catch (error) {
    info = null;
  }

  if (!info) {
    const windowDump = await execAdb(
      withDevice(targetDeviceId, ['shell', 'dumpsys', 'window']),
      debugExecOptions({timeout: 8000})
    );
    info = parseForegroundFromWindowDump(windowDump);
  }

  if (!info || !info.packageName) {
    throw new Error('未识别到当前前台页面，请确认设备已解锁亮屏');
  }
  return {
    deviceId: targetDeviceId,
    packageName: info.packageName,
    activity: info.activity,
    shortActivity: info.shortActivity
  };
}

async function getForegroundFragments(deviceId = null, target = null) {
  const targetDeviceId = await resolveTargetDeviceId(deviceId);
  const pkg = target && isSafePackageName(target.packageName) ? target.packageName : '';
  const dumpArgs = pkg
    ? ['shell', 'dumpsys', 'activity', pkg]
    : ['shell', 'dumpsys', 'activity', 'top'];
  const dump = await execAdb(
    withDevice(targetDeviceId, dumpArgs),
    debugExecOptions({timeout: 10000})
  );
  return parseVisibleFragments(dump, target);
}

function assertPackageName(packageName) {
  const pkg = String(packageName || '').trim();
  if (!isSafePackageName(pkg)) {
    throw new Error('无效的应用包名');
  }
  return pkg;
}

function isSafePermissionName(name) {
  return /^[a-zA-Z0-9._]+$/.test(String(name || '').trim());
}

function parsePmPathOutput(output) {
  return String(output || '')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line.startsWith('package:'))
    .map(line => line.slice('package:'.length).trim())
    .filter(Boolean);
}

function parsePackageListOutput(output) {
  const seen = new Set();
  const list = [];
  for (const line of String(output || '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('package:')) continue;
    const pkg = trimmed.slice('package:'.length).trim();
    if (!pkg || !isSafePackageName(pkg) || seen.has(pkg)) continue;
    seen.add(pkg);
    list.push(pkg);
  }
  return list.sort((a, b) => a.localeCompare(b));
}

async function listThirdPartyPackages(deviceId = null) {
  const targetDeviceId = await resolveTargetDeviceId(deviceId);
  const out = await execAdb(
    withDevice(targetDeviceId, ['shell', 'pm', 'list', 'packages', '-3']),
    debugExecOptions({timeout: 15000})
  );
  return {
    deviceId: targetDeviceId,
    packages: parsePackageListOutput(out)
  };
}

async function listInstalledPackages(deviceId = null) {
  const targetDeviceId = await resolveTargetDeviceId(deviceId);
  const [thirdPartyOut, systemOut] = await Promise.all([
    execAdb(
      withDevice(targetDeviceId, ['shell', 'pm', 'list', 'packages', '-3']),
      debugExecOptions({timeout: 15000})
    ),
    execAdb(
      withDevice(targetDeviceId, ['shell', 'pm', 'list', 'packages', '-s']),
      debugExecOptions({timeout: 15000})
    )
  ]);
  const thirdParty = parsePackageListOutput(thirdPartyOut);
  const thirdPartySet = new Set(thirdParty);
  const system = parsePackageListOutput(systemOut).filter(pkg => !thirdPartySet.has(pkg));
  return {
    deviceId: targetDeviceId,
    thirdParty,
    system
  };
}

function parseRuntimePermissions(dumpsysPackageOutput) {
  const lines = String(dumpsysPackageOutput || '').split(/\r?\n/);
  const perms = [];
  const seen = new Set();
  let inRuntimeSection = false;
  let sectionIndent = -1;

  for (const line of lines) {
    if (!line.trim()) continue;
    const indent = line.search(/\S/);
    const trimmed = line.trim();

    if (/^runtime permissions:\s*$/i.test(trimmed)) {
      inRuntimeSection = true;
      sectionIndent = indent;
      continue;
    }

    if (!inRuntimeSection) continue;

    if (indent <= sectionIndent) {
      inRuntimeSection = false;
      continue;
    }

    const match = trimmed.match(/^([a-zA-Z0-9._]+):\s*granted=(true|false)(?:,\s*flags=\[\s*([^\]]*)\])?/);
    if (!match) continue;
    const name = match[1];
    const granted = match[2] === 'true';
    const flags = (match[3] || '')
      .split('|')
      .map(s => s.trim())
      .filter(Boolean);
    if (seen.has(name)) continue;
    seen.add(name);
    perms.push({
      name,
      granted,
      flags,
      fixed: flags.includes('SYSTEM_FIXED') || flags.includes('POLICY_FIXED')
    });
  }

  return perms;
}

async function forceStopApp(packageName, deviceId = null) {
  const pkg = assertPackageName(packageName);
  const targetDeviceId = await resolveTargetDeviceId(deviceId);
  await execAdb(
    withDevice(targetDeviceId, ['shell', 'am', 'force-stop', pkg]),
    debugExecOptions({timeout: 10000})
  );
  return {deviceId: targetDeviceId, packageName: pkg};
}

async function restartApp(packageName, deviceId = null) {
  const pkg = assertPackageName(packageName);
  const targetDeviceId = await resolveTargetDeviceId(deviceId);
  await execAdb(
    withDevice(targetDeviceId, ['shell', 'am', 'force-stop', pkg]),
    debugExecOptions({timeout: 10000})
  );
  await openAppOnDevice(targetDeviceId, pkg);
  return {deviceId: targetDeviceId, packageName: pkg};
}

async function clearAppData(packageName, deviceId = null) {
  const pkg = assertPackageName(packageName);
  const targetDeviceId = await resolveTargetDeviceId(deviceId);
  const out = await execAdb(
    withDevice(targetDeviceId, ['shell', 'pm', 'clear', pkg]),
    debugExecOptions({timeout: 15000})
  );
  if (!/Success/i.test(String(out || ''))) {
    throw new Error(String(out || '').trim() || '清除数据失败');
  }
  return {deviceId: targetDeviceId, packageName: pkg};
}

async function clearAppDataAndRestart(packageName, deviceId = null) {
  const res = await clearAppData(packageName, deviceId);
  await openAppOnDevice(res.deviceId, res.packageName);
  return res;
}

async function openAppDetails(packageName, deviceId = null) {
  const pkg = assertPackageName(packageName);
  const targetDeviceId = await resolveTargetDeviceId(deviceId);
  await execAdb(
    withDevice(targetDeviceId, [
      'shell', 'am', 'start',
      '-a', 'android.settings.APPLICATION_DETAILS_SETTINGS',
      '-d', `package:${pkg}`
    ]),
    debugExecOptions({timeout: 10000})
  );
  return {deviceId: targetDeviceId, packageName: pkg};
}

async function uninstallApp(packageName, deviceId = null) {
  const pkg = assertPackageName(packageName);
  const targetDeviceId = await resolveTargetDeviceId(deviceId);
  const out = await execAdb(
    withDevice(targetDeviceId, ['shell', 'pm', 'uninstall', pkg]),
    debugExecOptions({timeout: 30000})
  );
  if (!/Success/i.test(String(out || ''))) {
    throw new Error(String(out || '').trim() || '卸载失败（系统应用可能不支持直接卸载）');
  }
  return {deviceId: targetDeviceId, packageName: pkg};
}

async function updateAppRuntimePermissions(packageName, action, deviceId = null) {
  const pkg = assertPackageName(packageName);
  const targetDeviceId = await resolveTargetDeviceId(deviceId);
  const dump = await execAdb(
    withDevice(targetDeviceId, ['shell', 'dumpsys', 'package', pkg]),
    debugExecOptions({timeout: 15000})
  );
  const allPerms = parseRuntimePermissions(dump);
  const isGrant = action === 'grant';
  const targets = allPerms.filter(p => !p.fixed && isSafePermissionName(p.name) && (isGrant ? !p.granted : p.granted));
  let changed = 0;
  let failed = 0;

  for (const perm of targets) {
    try {
      await execAdb(
        withDevice(targetDeviceId, ['shell', 'pm', isGrant ? 'grant' : 'revoke', pkg, perm.name]),
        debugExecOptions({timeout: 8000})
      );
      changed++;
    } catch (error) {
      failed++;
    }
  }

  return {
    deviceId: targetDeviceId,
    packageName: pkg,
    total: targets.length,
    changed,
    failed
  };
}

function grantAppPermissions(packageName, deviceId = null) {
  return updateAppRuntimePermissions(packageName, 'grant', deviceId);
}

function revokeAppPermissions(packageName, deviceId = null) {
  return updateAppRuntimePermissions(packageName, 'revoke', deviceId);
}

async function inspectPackageApkPaths(packageName, deviceId = null) {
  const pkg = assertPackageName(packageName);
  const targetDeviceId = await resolveTargetDeviceId(deviceId);
  const out = await execAdb(
    withDevice(targetDeviceId, ['shell', 'pm', 'path', pkg]),
    debugExecOptions({timeout: 10000})
  );
  const remotePaths = parsePmPathOutput(out);
  if (!remotePaths.length) {
    throw new Error('未找到该应用的安装包路径');
  }
  const isSplit = remotePaths.length > 1;
  return {
    deviceId: targetDeviceId,
    packageName: pkg,
    remotePaths,
    isSplit,
    defaultFileName: `${pkg}${isSplit ? '.apks' : '.apk'}`
  };
}

function pickExportApkSavePath(defaultFileName, isSplit = false) {
  if (typeof utools === 'undefined' || typeof utools.showSaveDialog !== 'function') {
    throw new Error('当前环境无法选择保存位置');
  }
  const ext = isSplit ? 'apks' : 'apk';
  let savePath = utools.showSaveDialog({
    title: isSplit ? '导出 APKS 分包' : '导出 APK',
    defaultPath: String(defaultFileName || `app.${ext}`),
    buttonLabel: '保存',
    filters: [
      isSplit
        ? {name: 'APKS 分包', extensions: ['apks']}
        : {name: 'APK 安装包', extensions: ['apk']}
    ]
  });
  if (!savePath) return null;
  savePath = String(savePath).trim();
  if (!savePath) return null;
  savePath = normalizeLocalPath(savePath);
  if (!path.extname(savePath)) savePath += `.${ext}`;
  return authorizePath('export-apk', savePath);
}

let lastPulledAnalyzePath = '';

async function pullPackageToLocalPath(info, target) {
  await fsp.mkdir(path.dirname(target), {recursive: true});

  if (!info.isSplit) {
    await execAdb(
      withDevice(info.deviceId, ['pull', info.remotePaths[0], target]),
      debugExecOptions({timeout: 180000})
    );
    return {
      localPath: target,
      isSplit: false,
      count: 1
    };
  }

  const stageDir = await fsp.mkdtemp(path.join(getTempDir(), 'androbox-export-'));
  try {
    const zip = new AdmZip();
    const usedNames = new Set();
    for (let i = 0; i < info.remotePaths.length; i++) {
      const remotePath = info.remotePaths[i];
      let fileName = path.posix.basename(remotePath) || `split_${i}.apk`;
      if (usedNames.has(fileName)) {
        const parsed = path.posix.parse(fileName);
        fileName = `${parsed.name}_${i}${parsed.ext || '.apk'}`;
      }
      usedNames.add(fileName);
      const localPart = path.join(stageDir, fileName);
      await execAdb(
        withDevice(info.deviceId, ['pull', remotePath, localPart]),
        debugExecOptions({timeout: 180000})
      );
      zip.addLocalFile(localPart, '', fileName);
    }
    zip.writeZip(target);
    return {
      localPath: target,
      isSplit: true,
      count: info.remotePaths.length
    };
  } finally {
    await fsp.rm(stageDir, {recursive: true, force: true}).catch(() => {});
  }
}

async function exportAppApk(packageName, destPath, deviceId = null) {
  const info = await inspectPackageApkPaths(packageName, deviceId);
  const ext = info.isSplit ? '.apks' : '.apk';
  let target = String(destPath || '').trim();
  if (!target) throw new Error('没有选择保存位置');
  target = normalizeLocalPath(target);
  if (!path.extname(target)) target += ext;
  target = assertAuthorizedPath('export-apk', target, {
    consume: true,
    message: '保存路径未经用户选择'
  });
  const result = await pullPackageToLocalPath(info, target);
  authorizePath('saved-file', result.localPath);
  return result;
}

async function pullAppApkForAnalyze(packageName, deviceId = null) {
  const info = await inspectPackageApkPaths(packageName, deviceId);
  if (lastPulledAnalyzePath) {
    await fsp.unlink(lastPulledAnalyzePath).catch(() => {});
    lastPulledAnalyzePath = '';
  }
  const target = path.join(getTempDir(), info.defaultFileName);
  const result = await pullPackageToLocalPath(info, target);
  lastPulledAnalyzePath = result.localPath;
  authorizePath('apk-analyze', result.localPath);
  return {
    ...result,
    packageName: info.packageName
  };
}

module.exports = {
  expandComponentName,
  parseForegroundFromActivitiesDump,
  parseForegroundFromWindowDump,
  parseVisibleFragments,
  parsePmPathOutput,
  parsePackageListOutput,
  parseRuntimePermissions,
  getForegroundApp,
  getForegroundFragments,
  listThirdPartyPackages,
  listInstalledPackages,
  forceStopApp,
  restartApp,
  clearAppData,
  clearAppDataAndRestart,
  openAppDetails,
  uninstallApp,
  grantAppPermissions,
  revokeAppPermissions,
  inspectPackageApkPaths,
  pickExportApkSavePath,
  exportAppApk,
  pullAppApkForAnalyze
};
