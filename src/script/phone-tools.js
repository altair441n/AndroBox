const path = require('path');
const fsp = require('fs').promises;
const {getScreenshotDir, getAdbExecOptions, ADB_DEFAULT_TIMEOUT_MS} = require('./settings');
const {execAdb, withDevice} = require('./adb');
const {resolveTargetDeviceId} = require('./device');
const {showToast} = require('./utils');

const ADB_SCREENSHOT_REMOTE = '/data/local/tmp/androbox_screenshot.png';
const YADB_SCREENSHOT_REMOTE = '/data/local/tmp/yadb_screenshot.png';

function mediaExecOptions(extra = {}) {
  return Object.assign({}, getAdbExecOptions({
    timeout: extra.timeout != null ? extra.timeout : Math.max(ADB_DEFAULT_TIMEOUT_MS, 30000)
  }), extra);
}

function requireDevice(deviceId) {
  return resolveTargetDeviceId(deviceId);
}

async function prepareCapturePath(_deviceId, extension = 'png') {
  const screenshotDir = getScreenshotDir();
  await fsp.mkdir(screenshotDir, {recursive: true});
  const pad = (n) => String(n).padStart(2, '0');
  const now = new Date();
  const stamp = [
    now.getFullYear(),
    pad(now.getMonth() + 1),
    pad(now.getDate())
  ].join('-') + '_' + [
    pad(now.getHours()),
    pad(now.getMinutes()),
    pad(now.getSeconds())
  ].join('-');
  return path.join(screenshotDir, `AndroBox-${stamp}.${extension}`);
}

async function assertCaptureSaved(localPath) {
  try {
    const stat = await fsp.stat(localPath);
    if (!stat.size) throw new Error('empty');
  } catch (error) {
    throw new Error('截图文件为空，当前页面可能开启了防截屏');
  }
}

// ADB screencap（手机工具；与 YADB 无关）
async function screenshotAdbToConfiguredDir(deviceId = null) {
  const targetDeviceId = await requireDevice(deviceId);
  const localPath = await prepareCapturePath(targetDeviceId, 'png');
  await execAdb(
    withDevice(targetDeviceId, ['shell', 'screencap', '-p', ADB_SCREENSHOT_REMOTE]),
    mediaExecOptions({timeout: 30000})
  );
  await execAdb(
    withDevice(targetDeviceId, ['pull', ADB_SCREENSHOT_REMOTE, localPath]),
    mediaExecOptions({timeout: 60000})
  );
  await execAdb(
    withDevice(targetDeviceId, ['shell', 'rm', '-f', ADB_SCREENSHOT_REMOTE]),
    mediaExecOptions({timeout: 5000})
  );
  await assertCaptureSaved(localPath);
  showToast('截图已保存');
  return localPath;
}

// 依赖设备上的 YADB；入口放在手机工具，实现走 yadb 命令
async function screenshotWithYadbToConfiguredDir(deviceId = null) {
  const yadb = require('./yadb');
  const targetDeviceId = await yadb.ensureYadb(await requireDevice(deviceId));
  const localPath = await prepareCapturePath(targetDeviceId, 'png');

  await yadb.runYadbCommand(targetDeviceId, ['-screenshot', YADB_SCREENSHOT_REMOTE]);
  await execAdb(
    withDevice(targetDeviceId, ['pull', YADB_SCREENSHOT_REMOTE, localPath]),
    mediaExecOptions({timeout: 60000})
  );
  await execAdb(
    withDevice(targetDeviceId, ['shell', 'rm', '-f', YADB_SCREENSHOT_REMOTE]),
    mediaExecOptions({timeout: 5000})
  );
  await assertCaptureSaved(localPath);
  showToast('截图已保存');
  return localPath;
}

// alias：screenshotWithYadbToConfiguredDir
function screenshotToConfiguredDir(deviceId = null) {
  return screenshotWithYadbToConfiguredDir(deviceId);
}

// 预留：手机录屏可落在同模块（ADB screenrecord / 拉取）
// async function recordScreenToConfiguredDir(...) { ... }

module.exports = {
  prepareCapturePath,
  assertCaptureSaved,
  screenshotAdbToConfiguredDir,
  screenshotWithYadbToConfiguredDir,
  screenshotToConfiguredDir
};
