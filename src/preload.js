// 导入四个模块
const install = require('./install');
const analyze = require('./analyze');
const device = require('./device');
const settings = require('./settings');

// 导入 utils 模块
const utils = require('./utils.js');

// 在 uTools 环境中，直接将 API 附加到 window 对象
window.services = {
  // 工具函数
  initDarkMode: utils.initDarkMode,
  initTabs: utils.initTabs,
  showLoading: utils.showLoading,
  removeLoading: utils.removeLoading,
  showError: utils.showError,
  showToast: utils.showToast,
  formatHash: utils.formatHash,
  toggleSignatureFormat: utils.toggleSignatureFormat,
  switchToTab: utils.switchToTab,
  copySignature: utils.copySignature,
  loadEnvPath: utils.loadEnvPath,

  // 设置相关函数
  loadConfig: settings.loadConfig,
  saveConfig: settings.saveConfig,
  checkAdbInPath: settings.checkAdbInPath,
  checkAaptInPath: settings.checkAaptInPath,
  getAaptVersion: settings.getAaptVersion,

  // 设备信息相关函数
  getDeviceProperty: device.getDeviceProperty,
  getDeviceBatteryLevel: device.getDeviceBatteryLevel,
  getDeviceScreenResolution: device.getDeviceScreenResolution,
  getDeviceBluetoothName: device.getDeviceBluetoothName,
  getConnectedDevices: device.getConnectedDevices,
  getAdbVersion: device.getAdbVersion,
  getJavaVersion: device.getJavaVersion,
  sendToDevice: device.sendToDevice,
  screenshotDevice: device.screenshotDevice,
  recordDeviceScreen: device.recordDeviceScreen,
  getDeviceWifiInfo: device.getDeviceWifiInfo,
  getDevicePhoneInfo: device.getDevicePhoneInfo,

  // APK 分析相关函数
  getApkBadgingInfo: analyze.getApkBadgingInfo,
  getApkInfo: analyze.getApkInfo,
  extractApkIcon: analyze.extractApkIcon,
  getTempDir: analyze.getTempDir,

  // APK 安装相关函数
  installApk: install.installApk,
  uninstallPackage: install.uninstallPackage,
  clearAppData: install.clearAppData,
  getAppMemoryInfo: install.getAppMemoryInfo,
  openAppOnDevice: install.openAppOnDevice,
  stopAppOnDevice: install.stopAppOnDevice,
  debugApp: install.debugApp,
  getDevicePackages: install.getDevicePackages,
};