const path = require('path');
const fsp = require('fs').promises;
const crypto = require('crypto');
const http = require('http');
const https = require('https');
const {getAdbExecOptions, ADB_DEFAULT_TIMEOUT_MS} = require('./settings');
const {execAdb, withDevice} = require('./adb');
const {resolveTargetDeviceId} = require('./device');
const {getTempDir} = require('./utils');

const YADB_REMOTE_PATH = '/data/local/tmp/yadb';
const YADB_REPO = 'ysbing/YADB';
// 版本号对应官方 SHA-256。手机上文件的哈希在这里查出已安装版本。
const YADB_RELEASES = [
  {version: '1.0.0', sha256: '514787c703ed5afeaabfe326b8dac8a7d8fdba02e5a606c02d6286292e65a9a4'},
  {version: '1.1.0', sha256: '911476e3c4132b5ba020ccba90dc3c0395293d2a623fd1b3c691d3c2b1a271bd'},
  {version: '1.1.1', sha256: 'f41051ecd55b2b41f86baa93556594d4d6de0cb34ce9c77a6faa69306b9a6541'},
  {version: '1.1.2', sha256: 'f1d12e49c94fd227b900b7cfcf74ca9dcff57dbf4aa3c43591ebe742306b1796'},
  {version: '1.1.3', sha256: '5274791fd4d915f39621806382980534ddfdb2bff961037fb9ffeac0ee00d3c6'}
];
// 下载地址。版本号从路径里的 v* 解析，校验用发布表中该版本的 SHA-256。
const YADB_DOWNLOAD_URL = 'https://github.com/ysbing/YADB/releases/download/v1.1.3/yadb';
const YADB_MAX_BYTES = 2 * 1024 * 1024;
// writeToClipboard / sendAndPaste 共用字数上限
const PHONE_TEXT_MAX_LENGTH = 2000;

const remoteYadbHashCache = new Map();
const shellUidCache = new Map();
let tempFileSeq = 0;

function uniqueTempFile(prefix) {
  return path.join(getTempDir(), `${prefix}-${process.pid}-${Date.now()}-${++tempFileSeq}.bin`);
}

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

async function shellUserId(deviceId) {
  if (shellUidCache.has(deviceId)) return shellUidCache.get(deviceId);
  let uid = '';
  try {
    uid = String(await execAdb(
      withDevice(deviceId, ['shell', 'id', '-u']),
      yadbExecOptions({timeout: 5000})
    )).trim();
  } catch (error) {
    uid = '';
  }
  shellUidCache.set(deviceId, uid);
  return uid;
}

// adbd 为 uid 0 时，剪贴板服务只接受 shell 用户。先 su 2000 再执行；已经是 uid 2000 则直接执行。
function buildYadbShellLine(args, dropToShellUser) {
  const inner = [
    'app_process',
    `-Djava.class.path=${YADB_REMOTE_PATH}`,
    '/data/local/tmp',
    'com.ysbing.yadb.Main',
    ...(Array.isArray(args) ? args : [args]).map(arg => String(arg))
  ].join(' ');
  if (!dropToShellUser) return inner;
  return `su 2000 sh -c ${shellSingleQuote(inner)}`;
}

function runYadbCommand(deviceId, args) {
  return shellUserId(deviceId).then(uid => execAdb(
    withDevice(deviceId, ['shell', buildYadbShellLine(args, uid === '0')]),
    yadbExecOptions({timeout: 60000})
  ));
}

// adb shell 按换行拆成多条命令。文本参数收成一条，单引号写成 '\''。
function shellSingleQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function runYadbTextCommand(deviceId, flag, text) {
  return shellUserId(deviceId).then(uid => execAdb(
    withDevice(deviceId, ['shell', buildYadbShellLine([flag, shellSingleQuote(text)], uid === '0')]),
    yadbExecOptions({timeout: 60000})
  ));
}

function versionFromDownloadUrl(url) {
  const match = /\/download\/v([^/?#]+)\//.exec(String(url || ''));
  return match ? decodeURIComponent(match[1]) : '';
}

function releaseByVersion(version) {
  return YADB_RELEASES.find(item => item.version === version) || null;
}

function knownRelease(hash) {
  return YADB_RELEASES.find(item => item.sha256 === hash) || null;
}

const YADB_VERSION = versionFromDownloadUrl(YADB_DOWNLOAD_URL);
const downloadRelease = releaseByVersion(YADB_VERSION);
if (!downloadRelease) {
  throw new Error(`下载链接的版本要在发布表中有 SHA-256：v${YADB_VERSION || '未知'}`);
}
const YADB_SHA256 = downloadRelease.sha256;

function officialRelease() {
  return downloadRelease;
}

function yadbDownloadUrls(version) {
  const tag = `v${encodeURIComponent(String(version).replace(/^v/i, ''))}`;
  const mirror = `https://cdn.jsdelivr.net/gh/${YADB_REPO}@${tag}/yadb`;
  if (version === YADB_VERSION) return [YADB_DOWNLOAD_URL, mirror];
  return [
    `https://github.com/${YADB_REPO}/releases/download/${tag}/yadb`,
    mirror
  ];
}

function requestBuffer(url, options = {}, redirectsLeft = 5) {
  const timeout = options.timeout || 20000;
  const signal = options.signal || null;
  const headers = Object.assign({'User-Agent': 'AndroBox'}, options.headers);
  return new Promise((resolve, reject) => {
    let settled = false;
    let req = null;
    const onAbort = () => {
      if (req) req.destroy(new Error('下载已取消'));
      fail(new Error('下载已取消'));
    };
    const cleanup = () => {
      if (signal) signal.removeEventListener('abort', onAbort);
    };
    const fail = (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error instanceof Error ? error : new Error(String(error)));
    };
    const ok = (value) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };
    if (signal && signal.aborted) {
      fail(new Error('下载已取消'));
      return;
    }
    let parsed;
    try {
      parsed = new URL(url);
    } catch (error) {
      fail(new Error('下载地址无效'));
      return;
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      fail(new Error('不支持的下载地址'));
      return;
    }
    const lib = parsed.protocol === 'https:' ? https : http;
    req = lib.get(parsed, {headers}, (res) => {
      const code = res.statusCode || 0;
      if (code >= 300 && code < 400 && res.headers.location) {
        res.resume();
        if (redirectsLeft <= 0) {
          fail(new Error('下载重定向过多'));
          return;
        }
        requestBuffer(new URL(res.headers.location, url).href, options, redirectsLeft - 1).then(ok, fail);
        return;
      }
      if (code !== 200) {
        res.resume();
        fail(new Error(`下载失败 (${code})`));
        return;
      }
      const chunks = [];
      let size = 0;
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > YADB_MAX_BYTES) {
          req.destroy(new Error('下载文件过大'));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => ok(Buffer.concat(chunks)));
      res.on('error', fail);
    });
    if (signal) signal.addEventListener('abort', onAbort, {once: true});
    req.setTimeout(timeout, () => req.destroy(new Error('下载超时')));
    req.on('error', fail);
  });
}

async function downloadVerifiedYadb(release, urls = yadbDownloadUrls(release.version)) {
  const controller = new AbortController();
  let sawMismatch = false;
  const attempts = urls.map(async (url) => {
    try {
      const buffer = await requestBuffer(url, {timeout: 20000, signal: controller.signal});
      const hash = crypto.createHash('sha256').update(buffer).digest('hex');
      if (hash !== release.sha256) {
        sawMismatch = true;
        throw new Error('文件校验失败');
      }
      return buffer;
    } catch (error) {
      if (!controller.signal.aborted) {
        console.error('下载 YADB 失败:', url, error);
      }
      throw error;
    }
  });
  try {
    const buffer = await Promise.any(attempts);
    controller.abort();
    return buffer;
  } catch (error) {
    controller.abort();
    if (sawMismatch) {
      throw new Error('文件 SHA-256 与下载版本的官方值不一致，安装已停止');
    }
    throw new Error('下载 YADB 失败，请检查网络后重试');
  }
}

async function checkYadb(deviceId = null) {
  const targetDeviceId = await requireDevice(deviceId);
  const release = officialRelease();
  try {
    await execAdb(withDevice(targetDeviceId, ['shell', 'test', '-f', YADB_REMOTE_PATH]), yadbExecOptions({timeout: 5000}));
  } catch (error) {
    remoteYadbHashCache.delete(targetDeviceId);
    return {
      exists: false,
      outdated: false,
      path: YADB_REMOTE_PATH,
      deviceId: targetDeviceId,
      version: null,
      targetVersion: release.version
    };
  }

  const remoteHash = await getRemoteYadbHash(targetDeviceId);
  const known = knownRelease(remoteHash);
  const outdated = !known || known.version !== release.version;
  return {
    exists: true,
    outdated,
    path: YADB_REMOTE_PATH,
    deviceId: targetDeviceId,
    version: known ? known.version : null,
    targetVersion: release.version,
    sha256: release.sha256,
    remoteHash
  };
}

async function pushYadb(deviceId) {
  const release = officialRelease();
  const buffer = await downloadVerifiedYadb(release);
  let targetDeviceId;
  try {
    targetDeviceId = await requireDevice(deviceId);
  } catch (error) {
    if (error && error.message === '请先连接一个设备') {
      throw new Error('文件已校验，请先连接一个设备');
    }
    throw error;
  }
  const filePath = uniqueTempFile('androbox-yadb-push');
  try {
    await fsp.writeFile(filePath, buffer);
    await execAdb(
      withDevice(targetDeviceId, ['push', filePath, YADB_REMOTE_PATH]),
      yadbExecOptions({timeout: 120000})
    );
  } finally {
    try { await fsp.unlink(filePath); } catch (error) {}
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
  return status.deviceId;
}

async function getRemoteYadbHash(deviceId) {
  if (remoteYadbHashCache.has(deviceId)) {
    return remoteYadbHashCache.get(deviceId);
  }
  const tmp = uniqueTempFile('androbox-yadb');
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
  const value = assertPhoneTextLength(text);
  const deviceId = await ensureYadb(await requireDevice());
  const result = await runYadbTextCommand(deviceId, '-writeClipboard', value);
  console.log('writeToClipboard result:', result);
  return true;
}

async function sendAndPaste(text) {
  const value = assertPhoneTextLength(text);
  const deviceId = await ensureYadb(await requireDevice());
  // -keyboard 写入当前焦点输入框：先写入剪贴板，再粘贴。
  await runYadbTextCommand(deviceId, '-keyboard', value);
  return true;
}

async function readFromClipboard() {
  const deviceId = await ensureYadb(await requireDevice());
  const content = await runYadbCommand(deviceId, ['-readClipboard']);
  // 剪贴板为空时，YADB 输出字符串 null。
  if (!content || content === 'null') {
    return null;
  }
  return content;
}

module.exports = {
  PHONE_TEXT_MAX_LENGTH,
  assertPhoneTextLength,
  YADB_RELEASES,
  YADB_DOWNLOAD_URL,
  YADB_VERSION,
  YADB_SHA256,
  versionFromDownloadUrl,
  knownRelease,
  yadbDownloadUrls,
  downloadVerifiedYadb,
  checkYadb,
  pushYadb,
  removeYadb,
  ensureYadb,
  buildYadbShellLine,
  runYadbCommand,
  writeToClipboard,
  sendAndPaste,
  readFromClipboard
};
