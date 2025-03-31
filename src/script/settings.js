const fs = require('fs');
const path = require('path');
const os = require('os');
const {execSync } = require('child_process');
const { showLoading, getPlatform } = require('./utils');

// 配置文件路径
const CONFIG_FILE = path.join(os.homedir(), '.androbox', 'config.json');

// 确保配置目录存在
function ensureConfigDir() {
  const configDir = path.dirname(CONFIG_FILE);
  if (!fs.existsSync(configDir)) {
    fs.mkdirSync(configDir, { recursive: true });
  }
}

// 读取配置
function loadConfig() {
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    }
    return {};
  } catch (error) {
    console.error('读取配置文件失败:', error);
    return {};
  }
}

// 保存配置
function saveConfig(config) {
  try {
    ensureConfigDir();
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2));
  } catch (error) {
    console.error('保存配置文件失败:', error);
  }
}

// 获取 ADB 命令路径
function getAdbPath() {
  const config = loadConfig();
  return config.adbPath || 'adb';
}

// 获取 AAPT 命令路径
function getAaptPath() {
  const config = loadConfig();
  return config.aaptPath || 'aapt';
}

// 获取 ADB 命令
function getAdbCommand() {
  return getAdbPath();
}

// 获取 AAPT 命令
function getAaptCommand() {
  return getAaptPath();
}

// 检查 ADB 是否在环境变量中
function checkAdbInPath() {
  try {
    const adbCommand = getAdbCommand();
    // 使用 Node.js 的 child_process 执行命令
    const result = execSync(`${adbCommand} version`, { encoding: 'utf8' });
    return { installed: true, version: result.trim() };
  } catch (error) {
    return { installed: false, error: error.message };
  }
}

// 检查 AAPT 是否在环境变量中
function checkAaptInPath() {
  try {
    const aaptCommand = getAaptCommand();
    // 使用 Node.js 的 child_process 执行命令
    const result = execSync(`${aaptCommand} version`, { encoding: 'utf8' });
    return { installed: true, version: result.trim() };
  } catch (error) {
    return { installed: false, error: error.message };
  }
}

// 根据操作系统设置输入框的占位符
function setPlaceholdersByPlatform() {
  // 获取平台
  const platform = getPlatform();

  // 获取输入框元素
  const adbPathInput = document.getElementById('adb-path');
  const aaptPathInput = document.getElementById('aapt-path');

  // 根据平台直接设置对应的占位符文本
  if (platform === 'win32') {
    // Windows 平台
    adbPathInput.placeholder = "例如：C:\\Users\\用户名\\AppData\\Local\\Android\\Sdk\\platform-tools\\adb.exe";
    aaptPathInput.placeholder = "例如：C:\\Users\\用户名\\AppData\\Local\\Android\\Sdk\\build-tools\\版本号\\aapt.exe";
  } else if (platform === 'darwin') {
    // macOS 平台
    adbPathInput.placeholder = "例如：/Users/用户名/Library/Android/sdk/platform-tools/adb";
    aaptPathInput.placeholder = "例如：/Users/用户名/Library/Android/sdk/build-tools/版本号/aapt";
  } else {
    // Linux 或其他平台
    adbPathInput.placeholder = "例如：/home/用户名/Android/sdk/platform-tools/adb";
    aaptPathInput.placeholder = "例如：/home/用户名/Android/sdk/build-tools/版本号/aapt";
  }
}

// 检查 ADB 状态
function checkAdbStatus() {
  const adbStatus = document.getElementById('adb-status');
  showLoading(adbStatus, '正在检查 ADB 环境...');

  const result = checkAdbInPath();

  if (result.installed) {
    adbStatus.innerHTML = `<strong>ADB 已安装!</strong> 版本: ${result.version}`;
    adbStatus.className = 'alert alert-success';
  } else {
    adbStatus.innerHTML = `<strong>ADB 未安装或未添加到环境变量!</strong> 请在设置中配置 ADB 路径。`;
    adbStatus.className = 'alert alert-danger';
  }
}

// 检查 AAPT 状态
function checkAaptStatus() {
  const aaptStatus = document.getElementById('aapt-status');
  showLoading(aaptStatus, '正在检查 AAPT 环境...');

  const result = checkAaptInPath();

  if (result.installed) {
    aaptStatus.innerHTML = `<strong>AAPT 已安装!</strong> 版本: ${result.version}`;
    aaptStatus.className = 'alert alert-success';
  } else {
    aaptStatus.innerHTML = `<strong>AAPT 未安装或未添加到环境变量!</strong> 请在设置中配置 AAPT 路径。`;
    aaptStatus.className = 'alert alert-danger';
  }
}

module.exports = {
  loadConfig,
  saveConfig,
  getAdbCommand,
  getAaptCommand,
  checkAdbInPath,
  checkAaptInPath,
  setPlaceholdersByPlatform,
  checkAdbStatus,
  checkAaptStatus
}; 