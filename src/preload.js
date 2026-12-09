// 导入模块
const path = require('path');
const install = require('./script/install');
const analyze = require('./script/analyze');
const device = require('./script/device');
const settings = require('./script/settings');
const yadb = require('./script/yadb');
const phoneTools = require('./script/phone-tools');
const files = require('./script/files');
const utils = require('./script/utils.js');
const pathGuard = require('./script/path-guard');

const APK_EXTENSIONS = new Set(['.apk', '.apks', '.apkm', '.xapk']);

function pickApkFile(purpose) {
  const scope = purpose === 'install'
    ? 'apk-install'
    : purpose === 'analyze'
      ? 'apk-analyze'
      : null;
  if (!scope) throw new Error('无效的文件用途');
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

async function guardedPathExists(filePath) {
  if (!pathGuard.isAuthorizedPath('saved-file', filePath, {allowPluginTempDir: true})) {
    return false;
  }
  return utils.pathExists(pathGuard.normalizeLocalPath(filePath));
}

// 在 uTools 环境中，直接将 API 附加到 window 对象
window.services = {
  // 工具函数
  initDarkMode: utils.initDarkMode,
  teardownDarkMode: utils.teardownDarkMode,
  applyDarkMode: utils.applyDarkMode,
  initTabs: utils.initTabs,
  showToast: utils.showToast,
  escapeHtml: utils.escapeHtml,
  switchToTab: utils.switchToTab,
  loadEnvPath: utils.loadEnvPath,
  getPlatform: utils.getPlatform,
  pathExists: guardedPathExists,
  setBusy: utils.setBusy,
  runBusy: utils.runBusy,
  onPluginEnter,
  pickApkFile,

  // 设置相关函数
  loadConfig: settings.loadConfig,
  saveConfig: settings.saveConfig,
  setPlaceholdersByPlatform: settings.setPlaceholdersByPlatform,
  checkAdbStatus: settings.checkAdbStatus,

  // 设备信息相关函数
  refreshDeviceList: device.refreshDeviceList,
  beginDeviceStartup: device.beginDeviceStartup,
  finishDeviceStartup: device.finishDeviceStartup,
  getSelectedDeviceId: device.getSelectedDeviceId,
  getSelectedDeviceSdk: device.getSelectedDeviceSdk,
  startDeviceMonitor: device.startDeviceMonitor,
  stopDeviceMonitor: device.stopDeviceMonitor,
  getWirelessDeviceList: device.getWirelessDeviceList,
  forgetWirelessDevice: device.forgetWirelessDevice,
  connectWirelessDevice: device.connectWirelessDevice,
  disconnectWirelessDevice: device.disconnectWirelessDevice,
  pairWirelessWithCode: device.pairWirelessWithCode,
  enableAdbWifi: device.enableAdbWifi,

  // APK 分析相关函数
  analyzeApk: analyze.analyzeApk,

  // APK 安装相关函数
  installApk: install.installApk,
  initDropZone: install.initDropZone,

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

  mountFileManager: files.mountFileManager,
  uploadToPhoneDownload: files.uploadToPhoneDownload
};

// 预热配置与 PATH。init 里仍 await loadConfig；ADB 检查挂在 pathReady 之后
Promise.all([
  settings.loadConfig(),
  utils.loadEnvPath()
]).catch(error => console.error('预热配置失败:', error));
