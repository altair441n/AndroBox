const fs = require('fs');
const path = require('path');
const { exec, execSync } = require('child_process');
const os = require('os');
const crypto = require('crypto');

// 导入四个模块
const analyze = require('./analyze');
const install = require('./install');
const device = require('./device');
const settings = require('./settings');

// 导入utils模块
const utils = require('./utils.js');

// 在uTools环境中，直接将API附加到window对象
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

  // APK分析相关函数
  getApkBadgingInfo: analyze.getApkBadgingInfo,
  getApkInfo: analyze.getApkInfo,
  extractApkIcon: analyze.extractApkIcon,
  getTempDir: analyze.getTempDir,

  // APK安装相关函数
  installApk: install.installApk,
  uninstallPackage: install.uninstallPackage,
  clearAppData: install.clearAppData,
  getAppMemoryInfo: install.getAppMemoryInfo,
  openAppOnDevice: install.openAppOnDevice,
  stopAppOnDevice: install.stopAppOnDevice,
  debugApp: install.debugApp,
  getDevicePackages: install.getDevicePackages,
};

// 监听插件进入
utools.onPluginEnter(({ code, type, payload }) => {
  console.log('插件进入，功能代码:', code);
});