const path = require('path');
const fsp = require('fs').promises;
const os = require('os');
const crypto = require('crypto');
const {getAdbExecOptions, ADB_DEFAULT_TIMEOUT_MS} = require('./settings');
const {execAdb, withDevice} = require('./adb');
const {showToast} = require('./utils');

const YADB_REMOTE_PATH = '/data/local/tmp/yadb';
// 版本比对用 GitHub Release 号；二进制 Manifest versionName 固定 1.0
const YADB_BUNDLED_VERSION = '1.1.2';
const YADB_LOCAL_PATH = path.join(__dirname, '..', 'res', 'bin', 'yadb');

let bundledYadbCache = null;
const remoteYadbHashCache = new Map();

function yadbExecOptions(extra = {}) {
  return Object.assign({}, getAdbExecOptions({
    timeout: extra.timeout != null ? extra.timeout : Math.max(ADB_DEFAULT_TIMEOUT_MS, 30000)
  }), extra);
}

function requireDevice(deviceId) {
  const selectedDeviceId = deviceId || window.services.getSelectedDeviceId();
  if (!selectedDeviceId) {
    throw new Error('请先连接并选择一个设备');
  }
  return selectedDeviceId;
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

async function checkYadb(deviceId = null) {
  const targetDeviceId = requireDevice(deviceId);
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

async function pushYadb(deviceId) {
  const targetDeviceId = requireDevice(deviceId);
  try {
    await fsp.access(YADB_LOCAL_PATH);
  } catch (error) {
    throw new Error(`YADB 本地文件不存在: ${YADB_LOCAL_PATH}`);
  }
  await execAdb(
    withDevice(targetDeviceId, ['push', YADB_LOCAL_PATH, YADB_REMOTE_PATH]),
    yadbExecOptions({timeout: 120000})
  );
  remoteYadbHashCache.delete(targetDeviceId);
  return checkYadb(targetDeviceId);
}

async function removeYadb(deviceId = null) {
  const targetDeviceId = requireDevice(deviceId);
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
    const deviceId = await ensureYadb(requireDevice());
    const result = await runYadbCommand(deviceId, ['-writeClipboard', String(text)]);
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
    const deviceId = await ensureYadb(requireDevice());
    await runYadbCommand(deviceId, ['-keyboard', String(text)]);
    showToast('已发送并粘贴');
    return true;
  } catch (error) {
    showToast(`发送失败: ${error.details || error.message}`);
    console.error('sendAndPaste error:', error);
    return false;
  }
}

async function readFromClipboard() {
  try {
    const deviceId = await ensureYadb(requireDevice());
    const content = await runYadbCommand(deviceId, ['-readClipboard']);
    // 剪贴板为空时 yadb 会原样输出字符串 null
    if (!content || content === 'null') {
      showToast('手机剪贴板为空或无法读取');
      return null;
    }
    utools.copyText(content);
    showToast('已从手机复制');
    return content;
  } catch (error) {
    showToast(`复制失败: ${error.details || error.message}`);
    console.error('readFromClipboard error:', error);
    return null;
  }
}

module.exports = {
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
