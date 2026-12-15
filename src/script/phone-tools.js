const path = require('path');
const fsp = require('fs').promises;
const {spawn} = require('child_process');
const {getAdbPath, getAdbExecOptions, ADB_DEFAULT_TIMEOUT_MS} = require('./settings');
const {execAdb, withDevice, formatAdbError} = require('./adb');
const {resolveTargetDeviceId} = require('./device');
const {getTempDir} = require('./utils');
const {authorizePath, assertAuthorizedPath, isInsideDir, normalizeLocalPath} = require('./path-guard');

const ADB_SCREENSHOT_REMOTE = '/data/local/tmp/androbox_screenshot.png';
const YADB_SCREENSHOT_REMOTE = '/data/local/tmp/yadb_screenshot.png';
const SCREEN_RECORD_REMOTE = '/data/local/tmp/androbox_record.mp4';
// Android Studio 录屏选项的默认码率。screenrecord 自身把时长钳在 180 秒。
const SCREEN_RECORD_BIT_RATE = '4000000';
const SCREEN_RECORD_TIME_LIMIT_SEC = 180;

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

// screencap 的 PNG 以 base64 留在内存，保存时再写入用户选择的位置。
async function captureAdbScreenshot(deviceId = null) {
  const targetDeviceId = await requireDevice(deviceId);
  await execAdb(
    withDevice(targetDeviceId, ['shell', 'screencap', '-p', ADB_SCREENSHOT_REMOTE]),
    mediaExecOptions({timeout: 30000})
  );
  return pullScreenshotBase64(targetDeviceId, ADB_SCREENSHOT_REMOTE);
}

// YADB -screenshot 的 PNG 以 base64 留在内存，保存时再写入用户选择的位置。
async function captureYadbScreenshot(deviceId = null) {
  const yadb = require('./yadb');
  const targetDeviceId = await yadb.ensureYadb(await requireDevice(deviceId));
  await yadb.runYadbCommand(targetDeviceId, ['-screenshot', YADB_SCREENSHOT_REMOTE]);
  return pullScreenshotBase64(targetDeviceId, YADB_SCREENSHOT_REMOTE);
}

function pickScreenshotSavePath() {
  if (typeof utools === 'undefined' || typeof utools.showSaveDialog !== 'function') {
    throw new Error('当前环境无法选择保存位置');
  }
  let savePath = utools.showSaveDialog({
    title: '保存截图',
    defaultPath: defaultScreenshotFileName(),
    buttonLabel: '保存',
    filters: [{name: 'PNG 图片', extensions: ['png']}]
  });
  if (!savePath) return null;
  savePath = String(savePath).trim();
  if (!savePath) return null;
  savePath = normalizeLocalPath(savePath);
  if (!path.extname(savePath)) savePath += '.png';
  return authorizePath('save-screenshot', savePath);
}

async function saveScreenshotPng(base64, localPath) {
  const bytes = Buffer.from(String(base64 || ''), 'base64');
  if (!bytes.length) throw new Error('没有可保存的截图');
  let target = String(localPath || '').trim();
  if (!target) throw new Error('没有选择保存位置');
  target = normalizeLocalPath(target);
  if (!path.extname(target)) target += '.png';
  target = assertAuthorizedPath('save-screenshot', target, {
    consume: true,
    message: '保存路径未经用户选择'
  });
  await fsp.mkdir(path.dirname(target), {recursive: true});
  await fsp.writeFile(target, bytes);
  authorizePath('saved-file', target);
  return target;
}

function buildScreenRecordArgs(remotePath) {
  return [
    'screenrecord',
    '--bit-rate', SCREEN_RECORD_BIT_RATE,
    '--time-limit', String(SCREEN_RECORD_TIME_LIMIT_SEC),
    remotePath
  ];
}

function explainScreenRecordError(text) {
  const raw = String(text || '');
  if (/not found|inaccessible or not found/i.test(raw)) return '当前系统不支持录屏';
  if (/secure|virtual display|permission denied/i.test(raw)) return '当前页面可能开启了防截屏';
  return formatAdbError(raw, '录屏失败');
}

function defaultScreenRecordFileName() {
  return `AndroBox-${screenshotStamp()}.mp4`;
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function spawnAdb(args) {
  const options = getAdbExecOptions();
  return spawn(getAdbPath(), args, {
    env: options.env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  });
}

function waitChild(child, timeoutMs) {
  if (child.exitCode != null || child.signalCode != null) return Promise.resolve(child.exitCode);
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve(null), timeoutMs);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve(child.exitCode);
    });
  });
}

// 停止时向设备上的 screenrecord 发 SIGINT，让它写完 mp4。这是 Android Studio 取消录屏的做法。
async function interruptScreenRecord(deviceId, child) {
  try {
    await execAdb(
      withDevice(deviceId, [
        'shell',
        'pids=$(pidof screenrecord 2>/dev/null); if [ -n "$pids" ]; then kill -INT $pids; else pkill -INT screenrecord 2>/dev/null || true; fi'
      ]),
      mediaExecOptions({timeout: 5000})
    );
  } catch (error) {
    if (child.exitCode == null) child.kill('SIGINT');
  }
}

async function assertMp4(localPath) {
  const stat = await fsp.stat(localPath).catch(() => null);
  if (!stat || stat.size < 32) throw new Error('录屏文件为空，请稍后再停止');
  const fh = await fsp.open(localPath, 'r');
  try {
    const header = Buffer.alloc(16);
    let offset = 0;
    let firstBox = true;
    let hasMoov = false;
    let truncated = false;

    for (let i = 0; i < 1024 && offset + 8 <= stat.size; i++) {
      const toRead = Math.min(16, stat.size - offset);
      const {bytesRead} = await fh.read(header, 0, toRead, offset);
      if (bytesRead < 8) {
        truncated = true;
        break;
      }

      const rawSize = header.readUInt32BE(0);
      const type = header.toString('ascii', 4, 8);
      if (firstBox) {
        if (type !== 'ftyp') throw new Error('录屏文件不完整');
        firstBox = false;
      }

      let boxSize = rawSize;
      if (rawSize === 1) {
        if (bytesRead < 16) {
          truncated = true;
          break;
        }
        const bigSize = header.readBigUInt64BE(8);
        if (bigSize < 16n || bigSize > BigInt(Number.MAX_SAFE_INTEGER)) {
          truncated = true;
          break;
        }
        boxSize = Number(bigSize);
      } else if (rawSize === 0) {
        boxSize = stat.size - offset;
      } else if (rawSize < 8) {
        truncated = true;
        break;
      }

      if (offset + boxSize > stat.size) {
        truncated = true;
        break;
      }
      if (type === 'moov') hasMoov = true;
      offset += boxSize;
    }

    if (!hasMoov || truncated) throw new Error('录屏文件不完整，请再录一次');
  } finally {
    await fh.close();
  }
}

function parseShowTouchesValue(text) {
  return String(text || '').trim() === '1';
}

async function getShowTouches(deviceId) {
  try {
    const out = await execAdb(
      withDevice(deviceId, ['shell', 'settings', 'get', 'system', 'show_touches']),
      mediaExecOptions({timeout: 5000})
    );
    return parseShowTouchesValue(out);
  } catch (error) {
    return false;
  }
}

async function setShowTouches(deviceId, enabled) {
  await execAdb(
    withDevice(deviceId, ['shell', 'settings', 'put', 'system', 'show_touches', enabled ? '1' : '0']),
    mediaExecOptions({timeout: 5000})
  );
}

let activeRecording = null;
let lastRecordingPath = '';

async function startScreenRecord(deviceId = null, options = {}) {
  if (activeRecording) throw new Error('正在录屏');
  const opts = options && typeof options === 'object' ? options : {};
  const targetDeviceId = await requireDevice(deviceId);
  if (lastRecordingPath) {
    await fsp.unlink(lastRecordingPath).catch(() => {});
    lastRecordingPath = '';
  }
  await execAdb(
    withDevice(targetDeviceId, ['shell', 'rm', '-f', SCREEN_RECORD_REMOTE]),
    mediaExecOptions({timeout: 5000})
  ).catch(() => {});

  let restoreShowTouches = false;
  if (opts.showTouches) {
    const prevShowTouches = await getShowTouches(targetDeviceId);
    if (!prevShowTouches) {
      await setShowTouches(targetDeviceId, true).catch(() => {});
      restoreShowTouches = true;
    }
  }

  const child = spawnAdb(withDevice(targetDeviceId, ['shell', ...buildScreenRecordArgs(SCREEN_RECORD_REMOTE)]));
  const session = {
    child,
    deviceId: targetDeviceId,
    startedAt: Date.now(),
    stopRequested: false,
    restoreShowTouches,
    stderr: '',
    finishPromise: null
  };
  const appendOutput = chunk => {
    if (session.stderr.length < 8192) session.stderr += chunk.toString();
  };
  child.stdout.on('data', appendOutput);
  child.stderr.on('data', appendOutput);
  child.on('error', error => {
    session.spawnError = error;
  });
  activeRecording = session;
  await delay(700);
  if (session.spawnError || child.exitCode != null) {
    if (child.exitCode == null) child.kill('SIGKILL');
    if (session.restoreShowTouches) {
      await setShowTouches(targetDeviceId, false).catch(() => {});
    }
    if (activeRecording === session) activeRecording = null;
    throw new Error(explainScreenRecordError(session.stderr || (session.spawnError && session.spawnError.message)));
  }
  return {timeLimitSec: SCREEN_RECORD_TIME_LIMIT_SEC};
}

function screenRecordStatus() {
  if (!activeRecording) return {recording: false, elapsedMs: 0};
  const running = activeRecording.child.exitCode == null && activeRecording.child.signalCode == null && !activeRecording.finishPromise;
  return {recording: running, elapsedMs: Date.now() - activeRecording.startedAt};
}

function didHitRecordTimeLimit(stopRequested, elapsedMs) {
  if (stopRequested) return false;
  return Number(elapsedMs) >= (SCREEN_RECORD_TIME_LIMIT_SEC - 5) * 1000;
}

async function finalizeRecording(session) {
  try {
    if (session.child.exitCode == null && session.child.signalCode == null) {
      await interruptScreenRecord(session.deviceId, session.child);
      let code = await waitChild(session.child, 8000);
      if (code == null) {
        session.child.kill('SIGINT');
        code = await waitChild(session.child, 2000);
      }
      if (code == null) {
        session.child.kill('SIGKILL');
        await waitChild(session.child, 2000);
      }
    }
    const localPath = path.join(getTempDir(), defaultScreenRecordFileName());
    try {
      await execAdb(
        withDevice(session.deviceId, ['pull', SCREEN_RECORD_REMOTE, localPath]),
        mediaExecOptions({timeout: 120000})
      );
      await assertMp4(localPath);
    } catch (error) {
      await fsp.unlink(localPath).catch(() => {});
      throw error;
    }
    lastRecordingPath = localPath;
    const elapsedMs = Date.now() - session.startedAt;
    return {
      localPath,
      hitLimit: didHitRecordTimeLimit(session.stopRequested, elapsedMs),
      elapsedMs
    };
  } catch (error) {
    const stderr = String(session.stderr || '').trim();
    if (stderr && (session.child.exitCode && session.child.exitCode !== 0 || /secure|virtual display|permission denied|not found/i.test(stderr))) {
      throw new Error(explainScreenRecordError(stderr));
    }
    if (!error.message || error.message === '未知错误') {
      throw new Error(explainScreenRecordError(stderr));
    }
    throw error;
  } finally {
    if (session.restoreShowTouches) {
      await setShowTouches(session.deviceId, false).catch(() => {});
    }
    await execAdb(
      withDevice(session.deviceId, ['shell', 'rm', '-f', SCREEN_RECORD_REMOTE]),
      mediaExecOptions({timeout: 5000})
    ).catch(() => {});
    if (activeRecording === session) activeRecording = null;
  }
}

function finishScreenRecord(stopRequested = false) {
  if (!activeRecording) throw new Error('没有正在进行的录屏');
  if (stopRequested) activeRecording.stopRequested = true;
  if (!activeRecording.finishPromise) {
    activeRecording.finishPromise = finalizeRecording(activeRecording);
  }
  return activeRecording.finishPromise;
}

function pickScreenRecordSavePath() {
  if (typeof utools === 'undefined' || typeof utools.showSaveDialog !== 'function') {
    throw new Error('当前环境无法选择保存位置');
  }
  let savePath = utools.showSaveDialog({
    title: '保存录屏',
    defaultPath: defaultScreenRecordFileName(),
    buttonLabel: '保存',
    filters: [{name: 'MP4 视频', extensions: ['mp4']}]
  });
  if (!savePath) return null;
  savePath = String(savePath).trim();
  if (!savePath) return null;
  savePath = normalizeLocalPath(savePath);
  if (!path.extname(savePath)) savePath += '.mp4';
  return authorizePath('save-record', savePath);
}

async function readScreenRecord(localPath) {
  const target = String(localPath || '');
  if (!target || target !== lastRecordingPath || !isInsideDir(target, getTempDir())) {
    throw new Error('没有可播放的录屏');
  }
  return fsp.readFile(target);
}

async function saveScreenRecord(sourcePath, destPath) {
  const source = String(sourcePath || '').trim();
  let target = String(destPath || '').trim();
  if (!source || source !== lastRecordingPath || !isInsideDir(source, getTempDir())) {
    throw new Error('没有可保存的录屏');
  }
  if (!target) throw new Error('没有选择保存位置');
  target = normalizeLocalPath(target);
  if (!path.extname(target)) target += '.mp4';
  target = assertAuthorizedPath('save-record', target, {
    consume: true,
    message: '保存路径未经用户选择'
  });
  await fsp.mkdir(path.dirname(target), {recursive: true});
  await fsp.copyFile(source, target);
  authorizePath('saved-file', target);
  return target;
}

module.exports = {
  defaultScreenshotFileName,
  captureAdbScreenshot,
  captureYadbScreenshot,
  pickScreenshotSavePath,
  saveScreenshotPng,
  buildScreenRecordArgs,
  explainScreenRecordError,
  didHitRecordTimeLimit,
  assertMp4,
  parseShowTouchesValue,
  SCREEN_RECORD_BIT_RATE,
  SCREEN_RECORD_TIME_LIMIT_SEC,
  defaultScreenRecordFileName,
  startScreenRecord,
  screenRecordStatus,
  finishScreenRecord,
  pickScreenRecordSavePath,
  readScreenRecord,
  saveScreenRecord
};
