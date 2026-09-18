const path = require('path');
const fsp = require('fs').promises;
const os = require('os');
const crypto = require('crypto');
const {getAdbExecOptions, ADB_DEFAULT_TIMEOUT_MS} = require('./settings');
const {execAdb, withDevice} = require('./adb');
const {resolveTargetDeviceId} = require('./device');
const {showToast} = require('./utils');

const YADB_REMOTE_PATH = '/data/local/tmp/yadb';
// 版本比对用 GitHub Release 号；二进制 Manifest versionName 固定 1.0
const YADB_BUNDLED_VERSION = '1.1.2';
const YADB_LOCAL_PATH = path.join(__dirname, '..', 'res', 'bin', 'yadb');
// writeToClipboard / sendAndPaste 共用字数上限
const PHONE_TEXT_MAX_LENGTH = 2000;

let bundledYadbCache = null;
const remoteYadbHashCache = new Map();

function yadbExecOptions(extra = {}) {
  return Object.assign({}, getAdbExecOptions({
    timeout: extra.timeout != null ? extra.timeout : Math.max(ADB_DEFAULT_TIMEOUT_MS, 30000)
  }), extra);
}

function requireDevice(deviceId) {
  return resolveTargetDeviceId(deviceId);
}

function assertPhoneTextLength(text) {
  const value = String(text ?? '');
  if (value.length > PHONE_TEXT_MAX_LENGTH) {
    throw new Error(`文字不能超过 ${PHONE_TEXT_MAX_LENGTH} 字`);
  }
  return value;
}

function runYadbCommand(deviceId, args) {
  const commandArgs = Array.isArray(args) ? args : [args];
  return execAdb(withDevice(deviceId, [
    'shell',
    'app_process',
    `-Djava.class.path=${YADB_REMOTE_PATH}`,
    '/data/local/tmp',
    'com.ysbing.yadb.Main',
    ...commandArgs
  ]), yadbExecOptions({timeout: 60000}));
}

// adb shell 把后续参数交给设备 sh；多参数拼接时换行会拆成多条命令。
// 文本命令合成一条 shell：app_process … flag 'text'；内部单引号写成 '\''。
function shellSingleQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function runYadbTextCommand(deviceId, flag, text) {
  const script = [
    'app_process',
    `-Djava.class.path=${YADB_REMOTE_PATH}`,
    '/data/local/tmp',
    'com.ysbing.yadb.Main',
    flag,
    shellSingleQuote(text)
  ].join(' ');
  return execAdb(withDevice(deviceId, ['shell', script]), yadbExecOptions({timeout: 60000}));
}

async function checkYadb(deviceId = null) {
  const targetDeviceId = await requireDevice(deviceId);
  const bundled = await getBundledYadb();
  try {
    await execAdb(withDevice(targetDeviceId, ['shell', 'test', '-f', YADB_REMOTE_PATH]), yadbExecOptions({timeout: 5000}));
  } catch (error) {
    remoteYadbHashCache.delete(targetDeviceId);
    return {
      exists: false,
      outdated: false,
      path: YADB_REMOTE_PATH,
      deviceId: targetDeviceId,
      bundledVersion: bundled.version
    };
  }

  const remoteHash = await getRemoteYadbHash(targetDeviceId);
  const outdated = Boolean(bundled.hash && remoteHash && bundled.hash !== remoteHash);
  return {
    exists: true,
    outdated,
    path: YADB_REMOTE_PATH,
    deviceId: targetDeviceId,
    bundledVersion: bundled.version,
    bundledHash: bundled.hash,
    remoteHash
  };
}

function isInsideAsar(filePath) {
  return /\.asar([\\/]|$)/.test(filePath);
}

async function resolveYadbPathForAdb() {
  try {
    await fsp.access(YADB_LOCAL_PATH);
  } catch (error) {
    throw new Error(`YADB 本地文件不存在: ${YADB_LOCAL_PATH}`);
  }
  if (!isInsideAsar(YADB_LOCAL_PATH)) {
    return {filePath: YADB_LOCAL_PATH, cleanup: async () => {}};
  }
  // Electron 能读 asar，但 adb push 走系统 stat，必须先拷到真实文件
  const filePath = path.join(os.tmpdir(), `androbox-yadb-push-${process.pid}.bin`);
  await fsp.copyFile(YADB_LOCAL_PATH, filePath);
  return {
    filePath,
    cleanup: async () => {
      try { await fsp.unlink(filePath); } catch (error) {}
    }
  };
}

async function pushYadb(deviceId) {
  const targetDeviceId = await requireDevice(deviceId);
  const local = await resolveYadbPathForAdb();
  try {
    await execAdb(
      withDevice(targetDeviceId, ['push', local.filePath, YADB_REMOTE_PATH]),
      yadbExecOptions({timeout: 120000})
    );
  } finally {
    await local.cleanup();
  }
  remoteYadbHashCache.delete(targetDeviceId);
  return checkYadb(targetDeviceId);
}

async function removeYadb(deviceId = null) {
  const targetDeviceId = await requireDevice(deviceId);
  await execAdb(
    withDevice(targetDeviceId, ['shell', 'rm', '-f', YADB_REMOTE_PATH]),
    yadbExecOptions({timeout: 10000})
  );
  remoteYadbHashCache.delete(targetDeviceId);
  return checkYadb(targetDeviceId);
}

async function ensureYadb(deviceId) {
  const status = await checkYadb(deviceId);
  if (!status.exists) {
    throw new Error('当前设备未安装 YADB，请先在设置页安装 YADB');
  }
  if (status.outdated) {
    throw new Error(`当前设备的 YADB 与插件内置 ${status.bundledVersion} 不一致，请先在设置页更新`);
  }
  return status.deviceId;
}

async function getBundledYadb() {
  if (bundledYadbCache) return bundledYadbCache;
  try {
    await fsp.access(YADB_LOCAL_PATH);
  } catch (error) {
    bundledYadbCache = {version: YADB_BUNDLED_VERSION, hash: null};
    return bundledYadbCache;
  }
  const buffer = await fsp.readFile(YADB_LOCAL_PATH);
  const hash = crypto.createHash('sha256').update(buffer).digest('hex');
  bundledYadbCache = {version: YADB_BUNDLED_VERSION, hash};
  return bundledYadbCache;
}

async function getRemoteYadbHash(deviceId) {
  if (remoteYadbHashCache.has(deviceId)) {
    return remoteYadbHashCache.get(deviceId);
  }
  const tmp = path.join(os.tmpdir(), `androbox-yadb-${process.pid}.bin`);
  try {
    await execAdb(
      withDevice(deviceId, ['pull', YADB_REMOTE_PATH, tmp]),
      yadbExecOptions({timeout: 60000})
    );
    const buffer = await fsp.readFile(tmp);
    const hash = crypto.createHash('sha256').update(buffer).digest('hex');
    remoteYadbHashCache.set(deviceId, hash);
    return hash;
  } catch (error) {
    return null;
  } finally {
    try { await fsp.unlink(tmp); } catch (error) {}
  }
}

async function writeToClipboard(text) {
  try {
    const value = assertPhoneTextLength(text);
    const deviceId = await ensureYadb(await requireDevice());
    const result = await runYadbTextCommand(deviceId, '-writeClipboard', value);
    showToast('已发送到手机');
    console.log('writeToClipboard result:', result);
    return true;
  } catch (error) {
    showToast(`发送失败: ${error.details || error.message}`);
    console.error('writeToClipboard error:', error);
    return false;
  }
}

async function sendAndPaste(text) {
  try {
    const value = assertPhoneTextLength(text);
    const deviceId = await ensureYadb(await requireDevice());
    // YADB -keyboard：写入当前焦点输入框（内部走剪贴板再粘贴）
    await runYadbTextCommand(deviceId, '-keyboard', value);
    showToast('已输入到手机');
    return true;
  } catch (error) {
    showToast(`发送失败: ${error.details || error.message}`);
    console.error('sendAndPaste error:', error);
    return false;
  }
}

async function readFromClipboard() {
  try {
    const deviceId = await ensureYadb(await requireDevice());
    const content = await runYadbCommand(deviceId, ['-readClipboard']);
    // 剪贴板为空时 yadb 会原样输出字符串 null
    if (!content || content === 'null') {
      showToast('手机剪贴板为空或无法读取');
      return null;
    }
    utools.copyText(content);
    showToast('已复制手机剪贴板');
    return content;
  } catch (error) {
    showToast(`复制失败: ${error.details || error.message}`);
    console.error('readFromClipboard error:', error);
    return null;
  }
}

module.exports = {
  PHONE_TEXT_MAX_LENGTH,
  assertPhoneTextLength,
  checkYadb,
  pushYadb,
  removeYadb,
  getBundledYadb,
  ensureYadb,
  runYadbCommand,
  writeToClipboard,
  sendAndPaste,
  readFromClipboard
};
