const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const {execFile} = require('child_process');
const {isAbsoluteLocalPath, isRootPath} = require('./path-guard');

// 8.0 之前写在用户主目录；有插件本地数据目录时迁过去
const LEGACY_CONFIG_FILE = path.join(os.homedir(), '.androbox', 'config.json');

let configCache = null;
let configLoadPromise = null;
let configWriteQueue = Promise.resolve();

function pluginDataDir() {
  try {
    if (typeof utools !== 'undefined' && typeof utools.getPluginLocalDataPath === 'function') {
      return utools.getPluginLocalDataPath();
    }
  } catch (error) {
    // 目录接口不可用时继续使用旧路径
  }
  return path.dirname(LEGACY_CONFIG_FILE);
}

function configFile() {
  return path.join(pluginDataDir(), 'config.json');
}

function isSamePath(left, right) {
  return path.resolve(left) === path.resolve(right);
}

async function ensureConfigDir() {
  await fsp.mkdir(path.dirname(configFile()), {recursive: true});
}

async function readConfigObject(file) {
  const text = await fsp.readFile(file, 'utf8');
  return JSON.parse(text);
}

// 从磁盘异步加载并写入内存缓存；getAdbPath 等读缓存
async function loadConfig() {
  if (configCache) return Object.assign({}, configCache);
  if (!configLoadPromise) {
    configLoadPromise = (async () => {
      try {
        const file = configFile();
        try {
          configCache = await readConfigObject(file);
        } catch (error) {
          if (!error || error.code !== 'ENOENT') throw error;
          configCache = await migrateLegacyConfig(file);
        }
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
  const loaded = await configLoadPromise;
  return Object.assign({}, loaded);
}

function getCachedConfig() {
  return configCache || {};
}

async function migrateLegacyConfig(file) {
  if (isSamePath(file, LEGACY_CONFIG_FILE)) return {};
  let legacy;
  try {
    legacy = await readConfigObject(LEGACY_CONFIG_FILE);
  } catch (error) {
    if (!error || error.code !== 'ENOENT') {
      console.error('读取旧配置文件失败:', error);
    }
    return {};
  }
  try {
    await ensureConfigDir();
    await fsp.writeFile(file, JSON.stringify(legacy, null, 2), 'utf8');
  } catch (error) {
    console.error('迁移配置文件失败:', error);
    return legacy;
  }
  await fsp.unlink(LEGACY_CONFIG_FILE).catch(() => {});
  await fsp.rmdir(path.dirname(LEGACY_CONFIG_FILE)).catch(() => {});
  return legacy;
}

function expectedAdbFileName(platform = process.platform) {
  return platform === 'win32' ? 'adb.exe' : 'adb';
}

function validateAdbPath(rawPath, platform = process.platform) {
  if (rawPath == null) return '';
  if (typeof rawPath !== 'string') {
    throw new Error(`ADB 路径无效，请指定 ${expectedAdbFileName(platform)} 可执行文件`);
  }
  const trimmed = rawPath.trim();
  if (!trimmed) return '';
  if (/[\0\r\n]/.test(trimmed)) {
    throw new Error(`ADB 路径无效，请指定 ${expectedAdbFileName(platform)} 可执行文件`);
  }
  const lower = trimmed.toLowerCase();
  if (lower === 'adb' || (platform === 'win32' && lower === 'adb.exe')) {
    return trimmed;
  }
  if (!isAbsoluteLocalPath(trimmed) || isRootPath(trimmed)) {
    throw new Error(`ADB 路径必须为 ${expectedAdbFileName(platform)} 的绝对路径`);
  }
  const base = path.basename(trimmed.replace(/\\/g, '/'));
  const validBase = platform === 'win32'
    ? (base.toLowerCase() === 'adb.exe' || base.toLowerCase() === 'adb')
    : base === 'adb';
  if (!validBase) {
    throw new Error(`仅允许指定 ${expectedAdbFileName(platform)} 可执行文件`);
  }
  return trimmed;
}

function sanitizeConfig(input, platform = process.platform) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const clean = {};
  if (Object.prototype.hasOwnProperty.call(source, 'adbPath')) {
    const validAdb = validateAdbPath(source.adbPath, platform);
    if (validAdb) clean.adbPath = validAdb;
  }
  if (source.fileHidden && typeof source.fileHidden === 'object' && !Array.isArray(source.fileHidden)) {
    const hidden = {};
    Object.keys(source.fileHidden).forEach(key => {
      if (typeof key === 'string' && key) hidden[key] = Boolean(source.fileHidden[key]);
    });
    clean.fileHidden = hidden;
  }
  if (Array.isArray(source.wirelessDevices)) {
    clean.wirelessDevices = source.wirelessDevices
      .filter(item => typeof item === 'string' && item.trim())
      .map(item => item.trim());
  }
  if (Array.isArray(source.wirelessHints)) {
    clean.wirelessHints = source.wirelessHints.filter(item => item && typeof item === 'object' && !Array.isArray(item));
  }
  return clean;
}

async function saveConfig(config) {
  configCache = sanitizeConfig(config);
  const payload = JSON.stringify(configCache, null, 2);
  configWriteQueue = configWriteQueue.then(async () => {
    await ensureConfigDir();
    await fsp.writeFile(configFile(), payload, 'utf8');
  }).catch(error => {
    console.error('保存配置文件失败:', error);
  });
  await configWriteQueue;
  return configCache;
}

// 读内存缓存。调用方须先 await loadConfig()
function getAdbPath() {
  try {
    return validateAdbPath(getCachedConfig().adbPath) || 'adb';
  } catch (error) {
    return 'adb';
  }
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

module.exports = {
  loadConfig,
  saveConfig,
  validateAdbPath,
  sanitizeConfig,
  getCachedConfig,
  getAdbPath,
  getAdbCommand,
  getAdbEnv,
  getAdbExecOptions,
  ADB_DEFAULT_TIMEOUT_MS,
  ADB_MDNS_TIMEOUT_MS,
  checkAdbInPath
};
