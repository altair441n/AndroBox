// 导入四个模块
const install = require('./script/install');
const analyze = require('./script/analyze');
const device = require('./script/device');
const settings = require('./script/settings');

// 获取工具集合
const utils = require('./script/utils.js');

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
  getPlatform: utils.getPlatform,

  // 设置相关函数
  loadConfig: settings.loadConfig,
  saveConfig: settings.saveConfig,
  checkAdbInPath: settings.checkAdbInPath,
  checkAaptInPath: settings.checkAaptInPath,
  getAdbCommand: settings.getAdbCommand,
  getAaptCommand: settings.getAaptCommand,
  setPlaceholdersByPlatform: settings.setPlaceholdersByPlatform,
  checkAdbStatus: settings.checkAdbStatus,
  checkAaptStatus: settings.checkAaptStatus,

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
  refreshDeviceList: device.refreshDeviceList,
  getSelectedDeviceId: device.getSelectedDeviceId,
  executeAdbCommand: device.executeAdbCommand,
  startDeviceMonitor: device.startDeviceMonitor,
  stopDeviceMonitor: device.stopDeviceMonitor,

  // APK 分析相关函数
  getApkInfo: analyze.getApkInfo,
  analyzeAndDisplayApkInfo: analyze.analyzeAndDisplayApkInfo,

  // APK 安装相关函数
  installApk: install.installApk,
  handleInstallApk: install.handleInstallApk,
  initDropZone: install.initDropZone,
  uninstallPackage: install.uninstallPackage,
  clearAppData: install.clearAppData,
  getAppMemoryInfo: install.getAppMemoryInfo,
  openAppOnDevice: install.openAppOnDevice,
  stopAppOnDevice: install.stopAppOnDevice,
  debugApp: install.debugApp,
  getDevicePackages: install.getDevicePackages,
  getSelectedInstallOptions: install.getSelectedInstallOptions,
};