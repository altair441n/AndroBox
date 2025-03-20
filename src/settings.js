const fs = require('fs');
const path = require('path');
const os = require('os');
const { exec, execSync } = require('child_process');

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

// 检查 adb 是否在环境变量中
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

// 检查 aapt 是否在环境变量中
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

// 获取 AAPT 版本信息
function getAaptVersion() {
  try {
    const aaptCommand = getAaptCommand();
    const result = execSync(`${aaptCommand} version`, { encoding: 'utf8' });
    return result.trim();
  } catch (error) {
    return '获取失败';
  }
}

module.exports = {
  ensureConfigDir,
  loadConfig,
  saveConfig,
  getAdbPath,
  getAaptPath,
  getAdbCommand,
  getAaptCommand,
  checkAdbInPath,
  checkAaptInPath,
  getAaptVersion
}; 