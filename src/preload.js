// 导入模块（纯 Node / ADB / 文件与宿主桥接，不操作 DOM）
const path = require('path');
const install = require('./script/install');
const analyze = require('./script/analyze');
const device = require('./script/device');
const settings = require('./script/settings');
const yadb = require('./script/yadb');
const phoneTools = require('./script/phone-tools');
const appDebug = require('./script/app-debug');
const files = require('./script/files');
const utils = require('./script/utils.js');
const pathGuard = require('./script/path-guard');

const APK_EXTENSIONS = new Set(['.apk', '.apks', '.apkm', '.xapk']);

function apkScopeFor(purpose) {
  if (purpose === 'install') return 'apk-install';
  if (purpose === 'analyze') return 'apk-analyze';
  throw new Error('无效的文件用途');
}

function pickExecutableFile(title, defaultPath) {
  if (typeof utools === 'undefined' || typeof utools.showOpenDialog !== 'function') {
    throw new Error('当前环境无法选择文件');
  }
  const filters = utils.getPlatform() === 'win32'
    ? [{name: '可执行文件', extensions: ['exe']}, {name: '全部文件', extensions: ['*']}]
    : [{name: '全部文件', extensions: ['*']}];
  const result = utools.showOpenDialog({
    title: title || '选择可执行文件',
    defaultPath: defaultPath || undefined,
    filters,
    properties: ['openFile', 'showHiddenFiles']
  });
  return result && result[0] ? String(result[0]).trim() : null;
}

function pickApkFile(purpose) {
  const scope = apkScopeFor(purpose);
  if (typeof utools === 'undefined' || typeof utools.showOpenDialog !== 'function') {
    throw new Error('当前环境无法选择文件');
  }
  const result = utools.showOpenDialog({
    title: '选择 APK 文件',
    filters: [{name: 'APK 文件', extensions: ['apk', 'apks', 'apkm', 'xapk']}],
    properties: ['openFile']
  });
  const picked = result && result[0] ? String(result[0]).trim() : '';
  if (!picked) return null;
  if (!APK_EXTENSIONS.has(path.extname(picked).toLowerCase())) {
    throw new Error('仅支持 .apk、.apks、.apkm 和 .xapk 文件类型');
  }
  return pathGuard.authorizePath(scope, picked);
}

function extractDroppedFilePath(file) {
  if (!file || typeof file !== 'object') return '';
  if (typeof utools !== 'undefined' && typeof utools.getPathForFile === 'function') {
    try {
      const resolved = String(utools.getPathForFile(file) || '').trim();
      if (resolved) return resolved;
    } catch (error) {}
  }
  try {
    const electron = require('electron');
    if (electron && electron.webUtils && typeof electron.webUtils.getPathForFile === 'function') {
      const resolved = String(electron.webUtils.getPathForFile(file) || '').trim();
      if (resolved) return resolved;
    }
  } catch (error) {}
  return '';
}

function resolveDroppedApkFile(purpose, file) {
  const scope = apkScopeFor(purpose);
  const tag = Object.prototype.toString.call(file);
  if (tag !== '[object File]') {
    throw new Error('无效的拖放文件');
  }
  const filePath = extractDroppedFilePath(file);
  if (!filePath) throw new Error('无法读取拖放文件路径');
  if (!APK_EXTENSIONS.has(path.extname(filePath).toLowerCase())) {
    throw new Error('仅支持 .apk、.apks、.apkm 和 .xapk 文件类型');
  }
  return pathGuard.authorizePath(scope, filePath);
}

function authorizePluginEnterPayload(action) {
  if (!action || action.type !== 'files' || !Array.isArray(action.payload)) return;
  const rawPaths = action.payload.map(file => file && file.path).filter(Boolean);
  if (action.code === 'install_apk' && rawPaths[0]) {
    if (APK_EXTENSIONS.has(path.extname(rawPaths[0]).toLowerCase())) {
      try {
        pathGuard.authorizePath('apk-install', rawPaths[0]);
      } catch (error) {}
    }
  } else if (action.code === 'analyze_apk' && rawPaths[0]) {
    if (APK_EXTENSIONS.has(path.extname(rawPaths[0]).toLowerCase())) {
      try {
        pathGuard.authorizePath('apk-analyze', rawPaths[0]);
      } catch (error) {}
    }
  } else if (action.code === 'upload_to_phone') {
    pathGuard.replaceAuthorizedPaths('upload-phone', rawPaths);
  }
}

function onPluginEnter(handler) {
  if (typeof utools === 'undefined' || typeof utools.onPluginEnter !== 'function') return;
  utools.onPluginEnter(action => {
    authorizePluginEnterPayload(action);
    if (typeof handler === 'function') handler(action);
  });
}

function subInputBlur() {
  if (typeof utools !== 'undefined' && typeof utools.subInputBlur === 'function') {
    utools.subInputBlur();
    return true;
  }
  return false;
}

async function guardedPathExists(filePath) {
  if (!pathGuard.isAuthorizedPath('saved-file', filePath, {allowPluginTempDir: true})) {
    return false;
  }
  return utils.pathExists(pathGuard.normalizeLocalPath(filePath));
}

// 在 uTools 环境中，将最小必要的本机能力封装附加到 window.services
window.services = Object.freeze({
  // 环境、路径与宿主桥接
  loadEnvPath: utils.loadEnvPath,
  getPlatform: utils.getPlatform,
  pathExists: guardedPathExists,
  onPluginEnter,
  subInputBlur,
  pickApkFile,
  pickExecutableFile,
  resolveDroppedApkFile,

  // 设置与 ADB 状态
  loadConfig: settings.loadConfig,
  saveConfig: settings.saveConfig,
  checkAdbInPath: settings.checkAdbInPath,

  // 设备与无线调试
  refreshDeviceList: device.refreshDeviceList,
  selectDevice: device.selectDevice,
  onDevicesChanged: device.onDevicesChanged,
  getDeviceSnapshot: device.getDeviceSnapshot,
  beginDeviceStartup: device.beginDeviceStartup,
  finishDeviceStartup: device.finishDeviceStartup,
  getSelectedDeviceId: device.getSelectedDeviceId,
  getSelectedDeviceSdk: device.getSelectedDeviceSdk,
  resolveTargetDeviceSdk: device.resolveTargetDeviceSdk,
  startDeviceMonitor: device.startDeviceMonitor,
  stopDeviceMonitor: device.stopDeviceMonitor,
  getWirelessDeviceList: device.getWirelessDeviceList,
  forgetWirelessDevice: device.forgetWirelessDevice,
  connectWirelessDevice: device.connectWirelessDevice,
  disconnectWirelessDevice: device.disconnectWirelessDevice,
  pairWirelessWithCode: device.pairWirelessWithCode,
  enableAdbWifi: device.enableAdbWifi,

  // APK 分析与安装
  analyzeApk: analyze.analyzeApk,
  installApk: install.installApk,

  // YADB（剪贴板等）
  PHONE_TEXT_MAX_LENGTH: yadb.PHONE_TEXT_MAX_LENGTH,
  YADB_VERSION: yadb.YADB_VERSION,
  writeToClipboard: yadb.writeToClipboard,
  sendAndPaste: yadb.sendAndPaste,
  readFromClipboard: yadb.readFromClipboard,
  checkYadb: yadb.checkYadb,
  pushYadb: yadb.pushYadb,
  removeYadb: yadb.removeYadb,

  // 手机工具：截图先留在内存，保存时由用户选择位置
  captureAdbScreenshot: phoneTools.captureAdbScreenshot,
  captureYadbScreenshot: phoneTools.captureYadbScreenshot,
  defaultScreenshotFileName: phoneTools.defaultScreenshotFileName,
  pickScreenshotSavePath: phoneTools.pickScreenshotSavePath,
  saveScreenshotPng: phoneTools.saveScreenshotPng,
  defaultScreenRecordFileName: phoneTools.defaultScreenRecordFileName,
  startScreenRecord: phoneTools.startScreenRecord,
  screenRecordStatus: phoneTools.screenRecordStatus,
  finishScreenRecord: phoneTools.finishScreenRecord,
  pickScreenRecordSavePath: phoneTools.pickScreenRecordSavePath,
  readScreenRecord: phoneTools.readScreenRecord,
  saveScreenRecord: phoneTools.saveScreenRecord,

  // 应用调试（前台页面与快捷操作）
  getForegroundApp: appDebug.getForegroundApp,
  getForegroundFragments: appDebug.getForegroundFragments,
  listThirdPartyPackages: appDebug.listThirdPartyPackages,
  listInstalledPackages: appDebug.listInstalledPackages,
  forceStopApp: appDebug.forceStopApp,
  restartApp: appDebug.restartApp,
  clearAppData: appDebug.clearAppData,
  clearAppDataAndRestart: appDebug.clearAppDataAndRestart,
  openAppDetails: appDebug.openAppDetails,
  uninstallApp: appDebug.uninstallApp,
  grantAppPermissions: appDebug.grantAppPermissions,
  revokeAppPermissions: appDebug.revokeAppPermissions,
  inspectPackageApkPaths: appDebug.inspectPackageApkPaths,
  pickExportApkSavePath: appDebug.pickExportApkSavePath,
  exportAppApk: appDebug.exportAppApk,
  pullAppApkForAnalyze: appDebug.pullAppApkForAnalyze,

  // 手机文件读写与受控传输
  listRemoteFiles: files.listRemoteFiles,
  getCachedFileList: files.getCachedFileList,
  retainFileListCache: files.retainFileListCache,
  ensureRemoteDir: files.ensureRemoteDir,
  createRemoteFile: files.createRemoteFile,
  removeRemoteEntry: files.removeRemoteEntry,
  removeRemoteEntries: files.removeRemoteEntries,
  pickFileDownloadDir: files.pickFileDownloadDir,
  inspectDownloadTarget: files.inspectDownloadTarget,
  inspectDownloadTargets: files.inspectDownloadTargets,
  downloadRemoteEntry: files.downloadRemoteEntry,
  downloadRemoteEntries: files.downloadRemoteEntries,
  pickFileUploadPaths: files.pickFileUploadPaths,
  uploadLocalFilesToDir: files.uploadLocalFilesToDir,
  uploadToPhoneDownload: files.uploadToPhoneDownload
});

// 预热配置与 PATH。init 里仍 await loadConfig；ADB 检查挂在 pathReady 之后
Promise.all([
  settings.loadConfig(),
  utils.loadEnvPath()
]).catch(error => console.error('预热配置失败:', error));
