const path = require('path');
const fsp = require('fs').promises;
const {getAdbExecOptions, ADB_DEFAULT_TIMEOUT_MS} = require('./settings');
const {execAdb, withDevice} = require('./adb');
const {resolveTargetDeviceId} = require('./device');
const {getTempDir} = require('./utils');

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

function screenshotStamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate())
  ].join('-') + '_' + [
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds())
  ].join('-');
}

function defaultScreenshotFileName() {
  return `AndroBox-${screenshotStamp()}.png`;
}

async function readCaptureFile(localPath) {
  let bytes = Buffer.alloc(0);
  try {
    bytes = await fsp.readFile(localPath);
  } catch (error) {
    bytes = Buffer.alloc(0);
  }
  if (!bytes.length) {
    throw new Error('截图文件为空，当前页面可能开启了防截屏');
  }
  return bytes.toString('base64');
}

// 拉到插件临时目录读进内存，随即删掉。用户点保存并选好位置后才落盘。
async function pullScreenshotBase64(deviceId, remotePath) {
  const localPath = path.join(getTempDir(), `androbox-shot-${process.pid}-${Date.now()}.png`);
  try {
    await execAdb(
      withDevice(deviceId, ['pull', remotePath, localPath]),
      mediaExecOptions({timeout: 60000})
    );
    return await readCaptureFile(localPath);
  } finally {
    await fsp.unlink(localPath).catch(() => {});
    await execAdb(
      withDevice(deviceId, ['shell', 'rm', '-f', remotePath]),
      mediaExecOptions({timeout: 5000})
    ).catch(() => {});
  }
}

// ADB screencap（手机工具；与 YADB 无关）。返回 PNG 的 base64，不落盘。
async function captureAdbScreenshot(deviceId = null) {
  const targetDeviceId = await requireDevice(deviceId);
  await execAdb(
    withDevice(targetDeviceId, ['shell', 'screencap', '-p', ADB_SCREENSHOT_REMOTE]),
    mediaExecOptions({timeout: 30000})
  );
  return pullScreenshotBase64(targetDeviceId, ADB_SCREENSHOT_REMOTE);
}

// 依赖设备上的 YADB；入口放在手机工具，实现走 yadb 命令。返回 PNG 的 base64，不落盘。
async function captureYadbScreenshot(deviceId = null) {
  const yadb = require('./yadb');
  const targetDeviceId = await yadb.ensureYadb(await requireDevice(deviceId));
  await yadb.runYadbCommand(targetDeviceId, ['-screenshot', YADB_SCREENSHOT_REMOTE]);
  return pullScreenshotBase64(targetDeviceId, YADB_SCREENSHOT_REMOTE);
}

async function saveScreenshotPng(base64, localPath) {
  const bytes = Buffer.from(String(base64 || ''), 'base64');
  if (!bytes.length) throw new Error('没有可保存的截图');
  let target = String(localPath || '').trim();
  if (!target) throw new Error('没有选择保存位置');
  if (!path.extname(target)) target += '.png';
  await fsp.mkdir(path.dirname(target), {recursive: true});
  await fsp.writeFile(target, bytes);
  return target;
}

// 预留：手机录屏可落在同模块（ADB screenrecord / 拉取）
// async function recordScreenToConfiguredDir(...) { ... }

module.exports = {
  defaultScreenshotFileName,
  captureAdbScreenshot,
  captureYadbScreenshot,
  saveScreenshotPng
};
