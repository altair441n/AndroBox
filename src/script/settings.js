const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const {execFile} = require('child_process');
const {showLoading, removeLoading, getPlatform} = require('./utils');

// 配置文件路径
const CONFIG_FILE = path.join(os.homedir(), '.androbox', 'config.json');

let configCache = null;
let configLoadPromise = null;

async function ensureConfigDir() {
  await fsp.mkdir(path.dirname(CONFIG_FILE), {recursive: true});
}

// 从磁盘异步加载并写入内存缓存；getAdbPath 等读缓存
async function loadConfig() {
  if (configCache) return configCache;
  if (!configLoadPromise) {
    configLoadPromise = (async () => {
      try {
        const text = await fsp.readFile(CONFIG_FILE, 'utf8');
        configCache = JSON.parse(text);
      } catch (error) {
        if (error && error.code !== 'ENOENT') {
          console.error('读取配置文件失败:', error);
        }
        configCache = {};
      }
      return configCache;
    })().finally(() => {
      configLoadPromise = null;
    });
  }
  return configLoadPromise;
}

function getCachedConfig() {
  return configCache || {};
}

async function saveConfig(config) {
  configCache = config || {};
  try {
    await ensureConfigDir();
    await fsp.writeFile(CONFIG_FILE, JSON.stringify(configCache, null, 2), 'utf8');
  } catch (error) {
    console.error('保存配置文件失败:', error);
  }
  return configCache;
}

// 读内存缓存。调用方须先 await loadConfig()
function getAdbPath() {
  return getCachedConfig().adbPath || 'adb';
}

function getDefaultScreenshotDir() {
  if (typeof utools !== 'undefined' && typeof utools.getPath === 'function') {
    return utools.getPath('downloads');
  }
  return path.join(os.homedir(), 'Downloads');
}

function getScreenshotDir() {
  return getCachedConfig().screenshotDir || getDefaultScreenshotDir();
}

function quoteCmdPath(cmdPath) {
  if (!cmdPath) {
    return '""';
  }
  const trimmed = String(cmdPath).trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed;
  }
  return `"${trimmed}"`;
}

function getAdbCommand() {
  return quoteCmdPath(getAdbPath());
}

function getAdbEnv() {
  return Object.assign({}, process.env, {ADB_MDNS_AUTO_CONNECT: '0'});
}

const ADB_DEFAULT_TIMEOUT_MS = 8000;
const ADB_MDNS_TIMEOUT_MS = 5000;

function getAdbExecOptions(extra) {
  return Object.assign({
    encoding: 'utf8',
    env: getAdbEnv(),
    timeout: ADB_DEFAULT_TIMEOUT_MS,
    killSignal: 'SIGKILL'
  }, extra);
}

function checkAdbInPath() {
  return new Promise(resolve => {
    execFile(getAdbPath(), ['version'], getAdbExecOptions({timeout: 3000}), (error, stdout, stderr) => {
      if (error) {
        resolve({installed: false, error: error.message});
        return;
      }
      resolve({installed: true, version: (stdout || stderr || '').trim()});
    });
  });
}

function setPlaceholdersByPlatform() {
  const platform = getPlatform();
  const adbPathInput = document.getElementById('adb-path');

  if (platform === 'win32') {
    adbPathInput.placeholder = "例如：C:\\Users\\用户名\\AppData\\Local\\Android\\Sdk\\platform-tools\\adb.exe";
  } else if (platform === 'darwin') {
    adbPathInput.placeholder = "例如：/Users/用户名/Library/Android/sdk/platform-tools/adb";
  } else {
    adbPathInput.placeholder = "例如：/home/用户名/Android/sdk/platform-tools/adb";
  }
}

async function checkAdbStatus() {
  const adbStatus = document.getElementById('adb-status');
  showLoading(adbStatus, '正在检查 ADB 环境...');

  const result = await checkAdbInPath();
  removeLoading(adbStatus);

  if (result.installed) {
    adbStatus.textContent = '';
    const strong = document.createElement('strong');
    strong.textContent = 'ADB 已安装!';
    adbStatus.appendChild(strong);
    adbStatus.appendChild(document.createTextNode(` 版本: ${result.version}`));
    adbStatus.className = 'alert alert-success';
  } else {
    adbStatus.textContent = '';
    const strong = document.createElement('strong');
    strong.textContent = 'ADB 未安装或未添加到环境变量!';
    adbStatus.appendChild(strong);
    adbStatus.appendChild(document.createTextNode(' 请在设置中配置 ADB 路径。'));
    adbStatus.className = 'alert alert-danger';
  }
}

module.exports = {
  loadConfig,
  saveConfig,
  getCachedConfig,
  getAdbPath,
  getAdbCommand,
  getAdbEnv,
  getAdbExecOptions,
  ADB_DEFAULT_TIMEOUT_MS,
  ADB_MDNS_TIMEOUT_MS,
  getDefaultScreenshotDir,
  getScreenshotDir,
  checkAdbInPath,
  setPlaceholdersByPlatform,
  checkAdbStatus
};
