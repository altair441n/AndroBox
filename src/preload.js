// 导入模块
const install = require('./script/install');
const analyze = require('./script/analyze');
const device = require('./script/device');
const settings = require('./script/settings');
const yadb = require('./script/yadb');
const phoneTools = require('./script/phone-tools');
const files = require('./script/files');
const utils = require('./script/utils.js');

// 在 uTools 环境中，直接将 API 附加到 window 对象
window.services = {
  // 工具函数
  initDarkMode: utils.initDarkMode,
  teardownDarkMode: utils.teardownDarkMode,
  applyDarkMode: utils.applyDarkMode,
  initTabs: utils.initTabs,
  showLoading: utils.showLoading,
  removeLoading: utils.removeLoading,
  showError: utils.showError,
  showToast: utils.showToast,
  escapeHtml: utils.escapeHtml,
  formatHash: utils.formatHash,
  toggleSignatureFormat: utils.toggleSignatureFormat,
  switchToTab: utils.switchToTab,
  copySignature: utils.copySignature,
  loadEnvPath: utils.loadEnvPath,
  getPlatform: utils.getPlatform,
  pathExists: utils.pathExists,
  setBusy: utils.setBusy,
  runBusy: utils.runBusy,

  // 设置相关函数
  loadConfig: settings.loadConfig,
  saveConfig: settings.saveConfig,
  checkAdbInPath: settings.checkAdbInPath,
  getAdbCommand: settings.getAdbCommand,
  setPlaceholdersByPlatform: settings.setPlaceholdersByPlatform,
  checkAdbStatus: settings.checkAdbStatus,

  // 设备信息相关函数
  getConnectedDevices: device.getConnectedDevices,
  refreshDeviceList: device.refreshDeviceList,
  beginDeviceStartup: device.beginDeviceStartup,
  finishDeviceStartup: device.finishDeviceStartup,
  getSelectedDeviceId: device.getSelectedDeviceId,
  ensureSelectedDeviceId: device.ensureSelectedDeviceId,
  resolveTargetDeviceId: device.resolveTargetDeviceId,
  getSelectedDeviceSdk: device.getSelectedDeviceSdk,
  startDeviceMonitor: device.startDeviceMonitor,
  stopDeviceMonitor: device.stopDeviceMonitor,
  getRememberedWirelessDevices: device.getRememberedWirelessDevices,
  getWirelessDeviceList: device.getWirelessDeviceList,
  forgetWirelessDevice: device.forgetWirelessDevice,
  connectWirelessDevice: device.connectWirelessDevice,
  disconnectWirelessDevice: device.disconnectWirelessDevice,
  pairWirelessWithCode: device.pairWirelessWithCode,
  enableAdbWifi: device.enableAdbWifi,

  // APK 分析相关函数
  analyzeApk: analyze.analyzeApk,
  getApkInfo: analyze.getApkInfo,

  // APK 安装相关函数
  installApk: install.installApk,
  initDropZone: install.initDropZone,

  // YADB（剪贴板等）
  PHONE_TEXT_MAX_LENGTH: yadb.PHONE_TEXT_MAX_LENGTH,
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
  saveScreenshotPng: phoneTools.saveScreenshotPng,
  defaultScreenRecordFileName: phoneTools.defaultScreenRecordFileName,
  startScreenRecord: phoneTools.startScreenRecord,
  screenRecordStatus: phoneTools.screenRecordStatus,
  finishScreenRecord: phoneTools.finishScreenRecord,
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
