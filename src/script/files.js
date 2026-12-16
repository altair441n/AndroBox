const path = require('path');
const fsp = require('fs').promises;
const {execAdbRaw, execAdbOrThrow, withDevice, formatAdbError} = require('./adb');
const {resolveTargetDeviceId} = require('./device');
const {
  replaceAuthorizedPaths,
  assertAuthorizedPath,
  consumeAuthorizedPaths,
  isRootPath
} = require('./path-guard');

const DEFAULT_REMOTE_DIR = '/sdcard';
const PHONE_DOWNLOAD_DIR = '/sdcard/Download';
// 快捷方式绕回上级时停住。不是 Android 或 Android Studio 的限制。
const COPY_DEPTH_LIMIT = 16;

// adb shell 按换行拆成多条命令，列目录脚本写成一行。
function shellSingleQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function normalizeRemotePath(input) {
  const parts = [];
  String(input || '/').replace(/\\/g, '/').trim().split('/').forEach(part => {
    if (!part || part === '.') return;
    if (part === '..') {
      parts.pop();
      return;
    }
    parts.push(part);
  });
  return `/${parts.join('/')}`;
}

function parentRemotePath(remotePath) {
  const normalized = normalizeRemotePath(remotePath);
  if (normalized === '/') return '/';
  return normalized.slice(0, normalized.lastIndexOf('/')) || '/';
}

function assertSafeEntryName(name) {
  const entry = String(name || '');
  if (!entry || entry === '.' || entry === '..' || /[/\\\0]/.test(entry)) {
    throw new Error('非法文件名');
  }
  return entry;
}

function joinRemotePath(dir, name) {
  const entry = assertSafeEntryName(name);
  const base = normalizeRemotePath(dir);
  return base === '/' ? `/${entry}` : `${base}/${entry}`;
}

function breadcrumbParts(remotePath) {
  const normalized = normalizeRemotePath(remotePath);
  const items = [{name: '/', path: '/'}];
  if (normalized === '/') return items;
  let current = '';
  normalized.split('/').filter(Boolean).forEach(part => {
    current += `/${part}`;
    items.push({name: part, path: current});
  });
  return items;
}

function buildListScript(remotePath) {
  const quoted = shellSingleQuote(normalizeRemotePath(remotePath));
  // 一次 ls -la 取回类型和大小。
  return `cd ${quoted} 2>/dev/null || { echo __ERR__无法打开该目录; exit 1; }; ls -la`;
}

function unquoteLsName(name) {
  const value = String(name || '');
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) {
    return value.slice(1, -1).replace(/'\\''/g, "'");
  }
  return value;
}

function parseLsLongLine(line) {
  const match = /^(([dlcbps-])[-rwxsStT.]{9}[+@.]?)\s+(?:\d+\s+)?\S+\s+\S+\s+(\d+)\s+(\d{4}-\d{2}-\d{2}\s+\d{1,2}:\d{2}(?::\d{2})?|[A-Za-z]{3}\s+\d{1,2}\s+(?:\d{1,2}:\d{2}|\d{4}))\s+(.+)$/.exec(line.trim());
  if (!match) return null;
  const type = match[2];
  const kind = type === 'd' ? 'dir' : type === 'l' ? 'link' : 'file';
  let name = match[5];
  if (kind === 'link') {
    const arrow = name.indexOf(' -> ');
    if (arrow >= 0) name = name.slice(0, arrow);
  }
  name = unquoteLsName(name.trim());
  if (!name || name === '.' || name === '..' || /[/\\\0]/.test(name)) return null;
  const size = Number(match[3]);
  return {
    name,
    kind,
    size: Number.isFinite(size) ? size : null,
    mode: match[1],
    date: match[4]
  };
}

function compareEntries(a, b) {
  const rank = kind => (kind === 'dir' ? 0 : 1);
  const byKind = rank(a.kind) - rank(b.kind);
  if (byKind) return byKind;
  return a.name.localeCompare(b.name, 'zh-CN', {numeric: true, sensitivity: 'base'});
}

function parseFileList(output) {
  const entries = [];
  String(output || '').split(/\r?\n/).forEach(line => {
    const clean = line.replace(/\u001b\[[0-9;]*m/g, '').replace(/\r$/, '');
    if (!clean.trim() || clean.startsWith('__ERR__') || /^\s*total\s+\d+/.test(clean)) return;
    const fromLs = parseLsLongLine(clean);
    if (fromLs) {
      entries.push(fromLs);
      return;
    }
    const first = clean.indexOf('\t');
    const second = clean.indexOf('\t', first + 1);
    if (first <= 0 || second < 0) return;
    const kindRaw = clean.slice(0, first).trim();
    const sizeRaw = clean.slice(first + 1, second).trim();
    const name = clean.slice(second + 1);
    if (!name || name === '.' || name === '..' || /[/\\\0]/.test(name)) return;
    let kind = null;
    if (kindRaw === 'dir' || kindRaw === 'directory') kind = 'dir';
    else if (kindRaw === 'link' || kindRaw === 'symbolic link') kind = 'link';
    else if (kindRaw === 'file' || kindRaw === 'regular file') kind = 'file';
    if (!kind) return;
    const size = sizeRaw === '-' || sizeRaw === '' ? null : Number(sizeRaw);
    entries.push({name, kind, size: Number.isFinite(size) ? size : null});
  });
  entries.sort(compareEntries);
  return entries;
}

function formatEntrySize(bytes) {
  if (bytes == null || !Number.isFinite(bytes)) return '';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 'B';
  units.some(next => {
    if (value < 1024) return true;
    value /= 1024;
    unit = next;
    return false;
  });
  const rounded = value >= 100 || Number.isInteger(value) ? String(Math.round(value)) : value.toFixed(1);
  return `${rounded} ${unit}`;
}

function formatListError(text) {
  const raw = String(text || '');
  if (/permission denied/i.test(raw)) return '没有权限打开这个目录';
  if (/no such file|not a directory/i.test(raw)) return '目录不存在';
  return formatAdbError(raw, '读取目录失败');
}

// 目录传输时 adb 每个文件打一行。不设输出上限，避免上万个小文件被截断。
function transferOptions() {
  return {timeout: 0, maxBuffer: Infinity};
}

// 读过的目录留在内存里，再次展开直接用。点刷新才重新向手机读取。
const fileListCache = new Map();

function fileListCacheKey(deviceId, remotePath) {
  return `${deviceId}\n${normalizeRemotePath(remotePath)}`;
}

function getCachedFileList(deviceId, remotePath) {
  const listedPath = normalizeRemotePath(remotePath);
  const entries = fileListCache.get(fileListCacheKey(deviceId, listedPath));
  return entries ? {path: listedPath, entries} : null;
}

function rememberFileList(deviceId, remotePath, entries) {
  fileListCache.set(fileListCacheKey(deviceId, remotePath), entries);
}

function invalidateFileListCache(deviceId, remotePath, options = {}) {
  if (!deviceId) {
    fileListCache.clear();
    return;
  }
  if (!remotePath) {
    const prefix = `${deviceId}\n`;
    [...fileListCache.keys()].forEach(key => {
      if (key.startsWith(prefix)) fileListCache.delete(key);
    });
    return;
  }
  const listedPath = normalizeRemotePath(remotePath);
  const exact = fileListCacheKey(deviceId, listedPath);
  if (options.shallow) {
    fileListCache.delete(exact);
  } else {
    [...fileListCache.keys()].forEach(key => {
      if (key === exact || key.startsWith(`${exact}/`)) fileListCache.delete(key);
    });
  }
  if (options.parent) fileListCache.delete(fileListCacheKey(deviceId, parentRemotePath(listedPath)));
}

async function removeRemoteEntry(deviceId, remotePath) {
  const listedPath = normalizeRemotePath(remotePath);
  if (!listedPath.startsWith(`${DEFAULT_REMOTE_DIR}/`)) throw new Error('只能删除 /sdcard 下的条目');
  const quoted = shellSingleQuote(listedPath);
  await execAdbOrThrow(
    withDevice(deviceId, ['shell', `rm -rf ${quoted}`]),
    '删除失败',
    {timeout: 30000}
  );
  invalidateFileListCache(deviceId, listedPath, {parent: true});
}

function pruneNestedEntries(entries) {
  const list = Array.isArray(entries) ? entries.filter(Boolean) : [];
  const pathOf = item => normalizeRemotePath(typeof item === 'string' ? item : item.remotePath);
  const selectedPaths = new Set(list.map(pathOf));
  const seen = new Set();
  return list.filter(item => {
    const current = pathOf(item);
    if (seen.has(current)) return false;
    let cursor = parentRemotePath(current);
    while (cursor && cursor !== '/') {
      if (selectedPaths.has(cursor)) return false;
      cursor = parentRemotePath(cursor);
    }
    seen.add(current);
    return true;
  });
}

async function removeRemoteEntries(deviceId, remotePaths) {
  const targets = pruneNestedEntries(Array.isArray(remotePaths) ? remotePaths : [])
    .map(item => normalizeRemotePath(item));
  if (!targets.length) throw new Error('没有可删除的条目');
  targets.forEach(listedPath => {
    if (!listedPath.startsWith(`${DEFAULT_REMOTE_DIR}/`)) throw new Error('只能删除 /sdcard 下的条目');
  });
  const removedPaths = [];
  for (const listedPath of targets) {
    try {
      await removeRemoteEntry(deviceId, listedPath);
      removedPaths.push(listedPath);
    } catch (error) {
      error.removedPaths = removedPaths;
      throw error;
    }
  }
  return removedPaths;
}

function retainFileListCache(deviceIds) {
  const keep = new Set(deviceIds);
  [...fileListCache.keys()].forEach(key => {
    const id = key.slice(0, key.indexOf('\n'));
    if (!keep.has(id)) fileListCache.delete(key);
  });
}

async function listRemoteFiles(deviceId, remotePath, options = {}) {
  const listedPath = normalizeRemotePath(remotePath);
  if (!options.refresh) {
    const cached = getCachedFileList(deviceId, listedPath);
    if (cached) return cached;
  }
  const result = await execAdbRaw(withDevice(deviceId, ['shell', buildListScript(listedPath)]), {
    timeout: 20000,
    maxBuffer: 8 * 1024 * 1024
  });
  const stdout = String(result.stdout || '');
  const stderr = String(result.stderr || '');
  const errLine = stdout.split(/\r?\n/).map(line => line.trim()).find(line => line.startsWith('__ERR__'));
  if (errLine) throw new Error(errLine.slice('__ERR__'.length) || '无法打开该目录');
  // ls 经管道时失败也可能以退出码 0 结束。stdout 为空，且 stderr 或 error 含权限、选项或路径错误时，按读取失败处理。
  if (!stdout.trim() && (result.error || /permission denied|invalid option|unknown option|not a directory|no such file/i.test(stderr))) {
    throw new Error(formatListError((stderr || (result.error && result.error.message) || '').trim()));
  }
  const entries = parseFileList(stdout);
  rememberFileList(deviceId, listedPath, entries);
  return {path: listedPath, entries};
}

async function ensureRemoteDir(deviceId, remotePath) {
  const listedPath = normalizeRemotePath(remotePath);
  if (listedPath !== DEFAULT_REMOTE_DIR && !listedPath.startsWith(`${DEFAULT_REMOTE_DIR}/`)) {
    throw new Error('只能在 /sdcard 下创建目录');
  }
  const quoted = shellSingleQuote(listedPath);
  await execAdbOrThrow(
    withDevice(deviceId, ['shell', `mkdir -p ${quoted}`]),
    '创建目录失败',
    {timeout: 10000}
  );
  invalidateFileListCache(deviceId, listedPath, {shallow: true, parent: true});
}

async function createRemoteFile(deviceId, remotePath) {
  const listedPath = normalizeRemotePath(remotePath);
  if (!listedPath.startsWith(`${DEFAULT_REMOTE_DIR}/`)) throw new Error('只能在 /sdcard 下创建文件');
  const quoted = shellSingleQuote(listedPath);
  await execAdbOrThrow(
    withDevice(deviceId, ['shell', `touch ${quoted}`]),
    '创建文件失败',
    {timeout: 10000}
  );
  invalidateFileListCache(deviceId, parentRemotePath(listedPath), {shallow: true});
}

function refreshTargetPaths(selected, expandedPaths) {
  const expanded = expandedPaths || [];
  const items = Array.isArray(selected) ? selected.filter(Boolean) : (selected ? [selected] : []);
  if (!items.length) return [DEFAULT_REMOTE_DIR, ...expanded];
  const paths = [];
  items.forEach(item => {
    const target = item.entry.kind === 'dir' || item.entry.kind === 'link'
      ? item.remotePath
      : item.parent;
    paths.push(target);
    expanded.forEach(exp => {
      if (exp === target || String(exp).startsWith(`${target}/`)) paths.push(exp);
    });
  });
  return [...new Set(paths.map(item => normalizeRemotePath(item)))];
}

// 本地名与远端名相同时，拉到父目录，adb 按远端文件夹名放入。副本名不同时，拉到这个新路径。
function pullDestination(remotePath, localPath) {
  const normalized = String(remotePath || '').replace(/\\/g, '/');
  const remoteName = normalized.slice(normalized.lastIndexOf('/') + 1);
  return remoteName === path.basename(localPath) ? path.dirname(localPath) : localPath;
}

async function pullRemoteDirectory(deviceId, remotePath, localPath) {
  await fsp.mkdir(path.dirname(localPath), {recursive: true});
  await execAdbOrThrow(
    withDevice(deviceId, ['pull', remotePath, pullDestination(remotePath, localPath)]),
    '复制到电脑失败',
    transferOptions()
  );
}

async function copyListedDirectory(deviceId, remotePath, localPath, entries, seen, depth) {
  await fsp.mkdir(localPath, {recursive: true});
  for (const entry of entries) {
    try {
      await copyRemoteToLocal(
        deviceId,
        joinRemotePath(remotePath, entry.name),
        path.join(localPath, entry.name),
        entry.kind,
        seen,
        depth + 1
      );
    } catch (error) {
      throw new Error(`${entry.name}: ${error.message}`);
    }
  }
}

async function copyRemoteToLocal(deviceId, remotePath, localPath, kind, seen = new Set(), depth = 0) {
  if (depth > COPY_DEPTH_LIMIT) throw new Error('目录层级过深');
  const normalized = normalizeRemotePath(remotePath);
  if (seen.has(normalized)) return;
  seen.add(normalized);

  if (kind === 'link') {
    try {
      const listed = await listRemoteFiles(deviceId, normalized, {refresh: true});
      await copyListedDirectory(deviceId, normalized, localPath, listed.entries, seen, depth);
      return;
    } catch (error) {
      kind = 'file';
    }
  }

  if (kind === 'dir') {
    try {
      await pullRemoteDirectory(deviceId, normalized, localPath);
      return;
    } catch (error) {
      const listed = await listRemoteFiles(deviceId, normalized, {refresh: true});
      await copyListedDirectory(deviceId, normalized, localPath, listed.entries, seen, depth);
      return;
    }
  }

  await fsp.mkdir(path.dirname(localPath), {recursive: true});
  await execAdbOrThrow(
    withDevice(deviceId, ['pull', normalized, localPath]),
    '复制到电脑失败',
    transferOptions()
  );
}

async function copyRemoteEntriesToLocal(deviceId, remoteDir, entries, localDir) {
  await fsp.mkdir(localDir, {recursive: true});
  for (const entry of entries) {
    try {
      await copyRemoteToLocal(
        deviceId,
        joinRemotePath(remoteDir, entry.name),
        path.join(localDir, entry.name),
        entry.kind
      );
    } catch (error) {
      const message = error.message || '复制失败';
      if (message.startsWith(`${entry.name}:`)) throw error;
      throw new Error(`${entry.name}: ${message}`);
    }
  }
  return entries.length;
}

function skipLocalName(name) {
  return name === '.DS_Store' || name === 'Thumbs.db';
}

function buildJunkCleanupScript(remotePath) {
  const listed = normalizeRemotePath(remotePath);
  if (listed !== DEFAULT_REMOTE_DIR && !listed.startsWith(`${DEFAULT_REMOTE_DIR}/`)) return '';
  const quoted = shellSingleQuote(listed);
  return `find ${quoted} -type f \\( -name .DS_Store -o -name Thumbs.db \\) -exec rm -f {} \\;`;
}

async function removePushedJunk(deviceId, remotePath) {
  const script = buildJunkCleanupScript(remotePath);
  if (!script) return;
  await execAdbRaw(withDevice(deviceId, ['shell', script]), {timeout: 30000});
}

async function copyLocalToRemote(deviceId, localPath, remotePath) {
  const base = path.basename(localPath);
  if (skipLocalName(base)) return;
  const stat = await fsp.stat(localPath);
  if (!stat.isDirectory() && !stat.isFile()) return;
  const parent = parentRemotePath(remotePath);
  const remoteName = remotePath.slice(remotePath.lastIndexOf('/') + 1);
  const destination = remoteName === base ? parent : remotePath;
  await execAdbOrThrow(
    withDevice(deviceId, ['push', localPath, destination]),
    '复制到手机失败',
    transferOptions()
  );
  if (stat.isDirectory()) await removePushedJunk(deviceId, remotePath);
  invalidateFileListCache(deviceId, remotePath);
}

function uploadCopyName(name, taken) {
  const dot = String(name).lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  const first = `${stem} 副本${ext}`;
  if (!taken.has(first)) return first;
  let index = 2;
  let candidate = `${stem} 副本 ${index}${ext}`;
  while (taken.has(candidate)) {
    index += 1;
    candidate = `${stem} 副本 ${index}${ext}`;
  }
  return candidate;
}

function planUploadNames(items, existingNames, mode) {
  const taken = new Set(existingNames || []);
  const plan = [];
  items.forEach(item => {
    if (!item || !item.name || skipLocalName(item.name)) return;
    let remoteName = item.name;
    if (taken.has(remoteName)) {
      remoteName = mode === 'copy' ? uploadCopyName(item.name, taken) : item.name;
    }
    if (mode === 'copy') taken.add(remoteName);
    plan.push({localPath: item.localPath, remoteName});
  });
  return plan;
}

function uploadConflictMessage(conflicts) {
  const folders = conflicts.filter(item => item.directory);
  const replacingFiles = conflicts.length - folders.length;
  if (conflicts.length === 1) {
    const item = conflicts[0];
    if (item.directory) {
      return `「${item.name}」已存在。将覆盖其中的同名文件，手机上多出的文件会保留。副本将保存为「${item.copyName}」。`;
    }
    return `「${item.name}」已存在。将覆盖原内容，副本将保存为「${item.copyName}」。`;
  }
  const preview = conflicts.slice(0, 3).map(item => `「${item.name}」保存为「${item.copyName}」`).join('，');
  const rest = conflicts.length > 3 ? `，等 ${conflicts.length} 项` : '';
  if (folders.length && !replacingFiles) {
    return `有同名文件夹，将覆盖其中的同名文件，手机上多出的文件会保留。副本将${preview}${rest}。`;
  }
  if (folders.length && replacingFiles) {
    return `有同名项目。文件会覆盖原内容，文件夹会覆盖其中的同名文件，手机上多出的文件会保留。副本将${preview}${rest}。`;
  }
  return `有同名项目，将覆盖原内容。副本将${preview}${rest}。`;
}

function uploadConflictAction() {
  return '覆盖';
}

function planDownloadName(name, existingNames, mode) {
  const taken = new Set(existingNames || []);
  if (mode === 'copy' && taken.has(name)) return uploadCopyName(name, taken);
  return name;
}

function planDownloadNames(entries, existingNames, mode) {
  const taken = new Set(existingNames || []);
  const batchUsed = new Set();
  const plan = [];
  (Array.isArray(entries) ? entries : []).forEach(item => {
    if (!item) return;
    const entry = item.entry || item;
    const name = assertSafeEntryName(entry.name);
    let localName = name;
    if (batchUsed.has(localName)) {
      localName = uploadCopyName(name, taken);
    } else if (taken.has(localName) && mode === 'copy') {
      localName = uploadCopyName(name, taken);
    }
    taken.add(localName);
    batchUsed.add(localName);
    plan.push({
      remotePath: item.remotePath,
      name,
      kind: entry.kind,
      localName
    });
  });
  return plan;
}

function downloadConflictMessage(conflicts) {
  const list = Array.isArray(conflicts) ? conflicts : (conflicts ? [conflicts] : []);
  if (list.length === 1) {
    const item = list[0];
    if (item.directory) {
      return `「${item.name}」已存在。将覆盖其中的同名文件，电脑上多出的文件会保留。副本将保存为「${item.copyName}」。`;
    }
    return `「${item.name}」已存在。将覆盖原内容，副本将保存为「${item.copyName}」。`;
  }
  const folders = list.filter(item => item.directory);
  const replacingFiles = list.length - folders.length;
  const preview = list.slice(0, 3).map(item => `「${item.name}」保存为「${item.copyName}」`).join('，');
  const rest = list.length > 3 ? `，等 ${list.length} 项` : '';
  if (folders.length && !replacingFiles) {
    return `有同名文件夹，将覆盖其中的同名文件，电脑上多出的文件会保留。副本将${preview}${rest}。`;
  }
  if (folders.length && replacingFiles) {
    return `有同名项目。文件会覆盖原内容，文件夹会覆盖其中的同名文件，电脑上多出的文件会保留。副本将${preview}${rest}。`;
  }
  return `有同名项目，将覆盖原内容。副本将${preview}${rest}。`;
}

async function uploadToPhoneDownload(localPaths) {
  const paths = (Array.isArray(localPaths) ? localPaths : [])
    .map(item => (item && typeof item === 'object' ? item.path : item))
    .map(item => String(item || '').trim())
    .filter(Boolean);
  if (!paths.length) throw new Error('没有可上传的文件');
  const safePaths = consumeAuthorizedPaths('upload-phone', paths, {
    message: '上传路径未经用户选择或不在允许范围内'
  });

  const deviceId = await resolveTargetDeviceId();
  await ensureRemoteDir(deviceId, PHONE_DOWNLOAD_DIR);
  const listed = await listRemoteFiles(deviceId, PHONE_DOWNLOAD_DIR, {refresh: true});
  const existing = (listed.entries || []).map(entry => entry.name);
  const items = [];
  for (const localPath of safePaths) {
    let directory = false;
    try {
      directory = (await fsp.stat(localPath)).isDirectory();
    } catch (error) {
      throw new Error(`无法读取 ${path.basename(localPath)}`);
    }
    items.push({localPath, name: path.basename(localPath), directory});
  }
  const plan = planUploadNames(items, existing, 'copy');
  if (!plan.length) throw new Error('没有可上传的文件');
  await copyLocalFilesToRemote(deviceId, PHONE_DOWNLOAD_DIR, plan);
  return true;
}

async function copyLocalFilesToRemote(deviceId, remoteDir, plan) {
  await ensureRemoteDir(deviceId, remoteDir);
  const names = [];
  try {
    for (const item of plan) {
      if (!item || !item.remoteName || skipLocalName(path.basename(item.localPath || ''))) continue;
      await copyLocalToRemote(deviceId, item.localPath, joinRemotePath(remoteDir, item.remoteName));
      names.push(item.remoteName);
    }
    return names;
  } catch (error) {
    error.uploadedNames = names;
    throw error;
  } finally {
    invalidateFileListCache(deviceId, remoteDir, {shallow: true});
  }
}

function deviceLabels(devices) {
  const baseOf = device => device.deviceName || device.model || device.id;
  const baseCounts = new Map();
  devices.forEach(device => {
    const base = baseOf(device);
    baseCounts.set(base, (baseCounts.get(base) || 0) + 1);
  });
  const labeled = devices.map(device => {
    const base = baseOf(device);
    const label = baseCounts.get(base) > 1 ? `${base} · ${device.connectionKind || '设备'}` : base;
    return Object.assign({}, device, {label});
  });
  const labelCounts = new Map();
  labeled.forEach(device => {
    labelCounts.set(device.label, (labelCounts.get(device.label) || 0) + 1);
  });
  return labeled.map(device => {
    if ((labelCounts.get(device.label) || 0) < 2) return device;
    return Object.assign({}, device, {label: `${device.label} · ${device.id}`});
  });
}

function requireUtoolsDialog() {
  if (typeof utools === 'undefined' || typeof utools.showOpenDialog !== 'function') {
    throw new Error('当前环境无法选择文件');
  }
}

function pickFileDownloadDir() {
  requireUtoolsDialog();
  const result = utools.showOpenDialog({
    title: '选择保存到电脑的位置',
    properties: ['openDirectory', 'createDirectory']
  });
  const picked = result && result[0] ? String(result[0]).trim() : '';
  if (!picked) return null;
  if (isRootPath(picked)) throw new Error('不允许保存到根目录');
  return replaceAuthorizedPaths('file-download-dir', [picked])[0] || null;
}

async function inspectDownloadTarget(localDir, entry) {
  const safeDir = assertAuthorizedPath('file-download-dir', localDir, {
    message: '保存目录未经用户选择或不在允许范围内'
  });
  const entryName = assertSafeEntryName(entry && entry.name);
  let names = [];
  try {
    names = await fsp.readdir(safeDir);
  } catch (error) {
    if (!error || error.code !== 'ENOENT') throw error;
  }
  if (!names.includes(entryName)) {
    return {conflict: false, localName: entryName};
  }
  let directory = entry.kind === 'dir';
  if (entry.kind === 'link') {
    const stat = await fsp.lstat(path.join(safeDir, entryName));
    directory = stat.isDirectory();
  }
  return {
    conflict: true,
    name: entryName,
    copyName: planDownloadName(entryName, names, 'copy'),
    directory,
    existingNames: names
  };
}

async function downloadRemoteEntry(deviceId, remotePath, localDir, localName, kind) {
  const safeDir = assertAuthorizedPath('file-download-dir', localDir, {
    consume: true,
    message: '保存目录未经用户选择或不在允许范围内'
  });
  const safeName = assertSafeEntryName(localName);
  await copyRemoteToLocal(deviceId, remotePath, path.join(safeDir, safeName), kind);
}

async function inspectDownloadTargets(localDir, entries) {
  const safeDir = assertAuthorizedPath('file-download-dir', localDir, {
    message: '保存目录未经用户选择或不在允许范围内'
  });
  const list = Array.isArray(entries) ? entries : [];
  let names = [];
  try {
    names = await fsp.readdir(safeDir);
  } catch (error) {
    if (!error || error.code !== 'ENOENT') throw error;
  }
  const existingSet = new Set(names);
  const copyPlan = planDownloadNames(list, names, 'copy');
  const conflicts = [];
  for (let i = 0; i < list.length; i += 1) {
    const item = list[i];
    const entry = item && (item.entry || item);
    const entryName = assertSafeEntryName(entry && entry.name);
    if (!existingSet.has(entryName)) continue;
    let directory = entry.kind === 'dir';
    if (entry.kind === 'link') {
      try {
        const stat = await fsp.lstat(path.join(safeDir, entryName));
        directory = stat.isDirectory();
      } catch (error) {
        directory = false;
      }
    }
    conflicts.push({
      remotePath: item.remotePath,
      name: entryName,
      copyName: copyPlan[i].localName,
      directory
    });
  }
  return {existingNames: names, conflicts};
}

async function downloadRemoteEntries(deviceId, localDir, plan) {
  const list = Array.isArray(plan) ? plan : [];
  if (!list.length) throw new Error('没有可下载的文件');
  const safeDir = assertAuthorizedPath('file-download-dir', localDir, {
    consume: true,
    message: '保存目录未经用户选择或不在允许范围内'
  });
  let downloaded = 0;
  for (const item of list) {
    const safeName = assertSafeEntryName(item && item.localName);
    try {
      await copyRemoteToLocal(deviceId, item.remotePath, path.join(safeDir, safeName), item.kind);
      downloaded += 1;
    } catch (error) {
      const message = error.message || '复制到电脑失败';
      const wrapped = new Error(list.length > 1 && !message.startsWith(`${safeName}:`) ? `${safeName}: ${message}` : message);
      wrapped.downloadedCount = downloaded;
      throw wrapped;
    }
  }
  return downloaded;
}

async function pickFileUploadPaths() {
  requireUtoolsDialog();
  const result = utools.showOpenDialog({
    title: '选择要复制到手机的文件或文件夹',
    properties: ['openFile', 'openDirectory', 'multiSelections']
  });
  const authorized = replaceAuthorizedPaths(
    'file-upload',
    (result || []).filter(item => !isRootPath(item))
  );
  return Promise.all(authorized.map(async localPath => {
    let directory = false;
    try {
      directory = (await fsp.stat(localPath)).isDirectory();
    } catch (error) {
      directory = false;
    }
    return {localPath, name: path.basename(localPath), directory};
  }));
}

async function uploadLocalFilesToDir(deviceId, remoteDir, plan) {
  const list = Array.isArray(plan) ? plan : [];
  if (!list.length) throw new Error('没有可上传的文件');
  const safePaths = consumeAuthorizedPaths(
    'file-upload',
    list.map(item => item && item.localPath),
    {message: '上传路径未经用户选择或不在允许范围内'}
  );
  const safePlan = list.map((item, index) => ({
    localPath: safePaths[index],
    remoteName: assertSafeEntryName(item && item.remoteName)
  }));
  return copyLocalFilesToRemote(deviceId, remoteDir, safePlan);
}

module.exports = {
  DEFAULT_REMOTE_DIR,
  shellSingleQuote,
  normalizeRemotePath,
  parentRemotePath,
  joinRemotePath,
  breadcrumbParts,
  buildListScript,
  parseFileList,
  getCachedFileList,
  rememberFileList,
  invalidateFileListCache,
  retainFileListCache,
  removeRemoteEntry,
  removeRemoteEntries,
  pruneNestedEntries,
  formatEntrySize,
  deviceLabels,
  refreshTargetPaths,
  planUploadNames,
  uploadConflictMessage,
  uploadConflictAction,
  planDownloadName,
  planDownloadNames,
  downloadConflictMessage,
  pullDestination,
  buildJunkCleanupScript,
  listRemoteFiles,
  ensureRemoteDir,
  createRemoteFile,
  copyRemoteEntriesToLocal,
  copyLocalFilesToRemote,
  uploadToPhoneDownload,
  pickFileDownloadDir,
  inspectDownloadTarget,
  inspectDownloadTargets,
  downloadRemoteEntry,
  downloadRemoteEntries,
  pickFileUploadPaths,
  uploadLocalFilesToDir,
  PHONE_DOWNLOAD_DIR
};
