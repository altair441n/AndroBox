const path = require('path');
const fsp = require('fs').promises;
const {execAdbRaw, execAdbOrThrow, withDevice, formatAdbError} = require('./adb');
const {getCachedConfig, loadConfig, saveConfig} = require('./settings');
const {getDeviceSnapshot, resolveTargetDeviceId} = require('./device');
const {showLoading, removeLoading, showToast, runBusy} = require('./utils');
const {refreshTip, bindAppTips} = require('./tip');
const {consumeAuthorizedPaths, isRootPath} = require('./path-guard');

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

function joinRemotePath(dir, name) {
  const entry = String(name || '');
  if (!entry || entry === '.' || entry === '..' || /[/\\\0]/.test(entry)) {
    throw new Error('非法文件名');
  }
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

function fileKindIcon(kind) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const type = kind === 'dir' ? 'dir' : kind === 'link' ? 'link' : 'file';
  svg.setAttribute('class', `file-kind-icon is-${type}`);
  const pathNode = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  pathNode.setAttribute('fill', 'currentColor');
  // Remix Icon：folder-line / file-line / links-line
  if (type === 'dir') {
    pathNode.setAttribute('d', 'M4 5V19H20V7H11.5858L9.58579 5H4ZM3 3H10.4142L12.4142 5H21C21.5523 5 22 5.44772 22 6V20C22 20.5523 21.5523 21 21 21H3C2.44772 21 2 20.5523 2 20V4C2 3.44772 2.44772 3 3 3Z');
  } else if (type === 'link') {
    pathNode.setAttribute('d', 'M18.3638 15.5355L16.9496 14.1213L18.3638 12.7071C20.3164 10.7545 20.3164 7.58866 18.3638 5.63604C16.4112 3.68341 13.2453 3.68341 11.2927 5.63604L9.87849 7.05025L8.46428 5.63604L9.87849 4.22182C12.6122 1.48769 17.0437 1.48769 19.7778 4.22182C22.512 6.95596 22.512 11.3874 19.7778 14.1213L18.3638 15.5355ZM15.5353 18.364L14.1211 19.7782C11.387 22.5123 6.95556 22.5123 4.22142 19.7782C1.48729 17.0441 1.48729 12.6126 4.22142 9.87849L5.63563 8.46428L7.04984 9.87849L5.63563 11.2927C3.68301 13.2453 3.68301 16.4112 5.63563 18.3638C7.58826 20.3164 10.7541 20.3164 12.7067 18.3638L14.121 16.9496L15.5352 18.3638L15.5353 18.364ZM14.8282 7.75736L16.2425 9.17157L9.17139 16.2426L7.75717 14.8284L14.8282 7.75736Z');
  } else {
    pathNode.setAttribute('d', 'M15 4H5V20H19V8H15V4ZM3 2.9918C3 2.44405 3.44749 2 3.9985 2H16L20.9997 7L21 20.9925C21 21.5489 20.5551 22 20.0066 22H3.9934C3.44476 22 3 21.5447 3 21.0082V2.9918Z');
  }
  svg.appendChild(pathNode);
  return svg;
}

function fileTwistButton(open, remotePath) {
  const twist = document.createElement('button');
  twist.type = 'button';
  twist.className = `file-twist${open ? ' is-open' : ''}`;
  twist.dataset.path = remotePath;
  twist.setAttribute('aria-label', open ? '折叠' : '展开');
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  const pathNode = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  pathNode.setAttribute('d', 'M8.5 6.5L15.5 12L8.5 17.5');
  svg.appendChild(pathNode);
  twist.appendChild(svg);
  return twist;
}

function fileEntryName(name) {
  const span = document.createElement('span');
  span.className = 'file-entry-name';
  span.textContent = name;
  span.setAttribute('data-tip', name);
  span.setAttribute('data-tip-select', '');
  return span;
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
  const quoted = shellSingleQuote(normalizeRemotePath(remotePath));
  await execAdbOrThrow(
    withDevice(deviceId, ['shell', `mkdir -p ${quoted}`]),
    '创建目录失败',
    {timeout: 10000}
  );
  invalidateFileListCache(deviceId, remotePath, {shallow: true});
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
  if (!selected) return [DEFAULT_REMOTE_DIR, ...expanded];
  const target = selected.entry.kind === 'dir' || selected.entry.kind === 'link'
    ? selected.remotePath
    : selected.parent;
  const paths = [target];
  expanded.forEach(item => {
    if (item === target || String(item).startsWith(`${target}/`)) paths.push(item);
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

function downloadConflictMessage(item) {
  if (item.directory) {
    return `「${item.name}」已存在。将覆盖其中的同名文件，电脑上多出的文件会保留。副本将保存为「${item.copyName}」。`;
  }
  return `「${item.name}」已存在。将覆盖原内容，副本将保存为「${item.copyName}」。`;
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

function mountFileManager() {
  if (typeof document === 'undefined') return;
  bindAppTips();
  if (mountFileManager.done) return;
  if (typeof document === 'undefined' || !document.getElementById('files')) return;
  mountFileManager.done = true;

  const fileBrowser = {
    deviceId: null,
    expanded: Object.create(null),
    selection: Object.create(null),
    loadingPath: null,
    error: null,
    requestId: 0,
    renderKey: '',
    showHidden: false
  };

  function isFilesTabActive() {
    const tab = document.getElementById('files');
    return Boolean(tab && tab.classList.contains('active'));
  }

  function expandedSet() {
    const deviceId = fileBrowser.deviceId;
    if (!deviceId) return new Set();
    if (!fileBrowser.expanded[deviceId]) fileBrowser.expanded[deviceId] = new Set();
    return fileBrowser.expanded[deviceId];
  }

  function selectedEntry() {
    const remotePath = fileBrowser.selection[fileBrowser.deviceId];
    if (!remotePath) return null;
    const parent = parentRemotePath(remotePath);
    const cached = getCachedFileList(fileBrowser.deviceId, parent);
    if (!cached) return null;
    const name = remotePath.slice(parent === '/' ? 1 : parent.length + 1);
    const entry = cached.entries.find(item => item.name === name);
    if (!entry || (!fileBrowser.showHidden && entry.name.startsWith('.'))) return null;
    return {entry, parent, remotePath};
  }

  function uploadDirectory() {
    const selected = selectedEntry();
    if (!selected) return DEFAULT_REMOTE_DIR;
    if (selected.entry.kind === 'dir' || selected.entry.kind === 'link') return selected.remotePath;
    return selected.parent;
  }

  function setFilePanels(hasDevices) {
    const tabs = document.getElementById('file-device-tabs');
    const browser = document.getElementById('file-browser');
    const empty = document.getElementById('file-empty');
    if (tabs) tabs.classList.toggle('is-hidden', !hasDevices);
    if (browser) browser.classList.toggle('is-hidden', !hasDevices);
    if (empty) empty.classList.toggle('is-hidden', hasDevices);
  }

  function syncFileActionState() {
    const selected = Boolean(selectedEntry());
    const hasDevice = Boolean(fileBrowser.deviceId);
    const pull = document.getElementById('file-pull');
    const push = document.getElementById('file-push');
    const remove = document.getElementById('file-delete');
    const locate = document.getElementById('file-locate');
    if (pull) pull.disabled = !selected;
    if (push) push.disabled = !hasDevice;
    if (remove) remove.disabled = !selected;
    if (locate) locate.disabled = !selected;
  }

  function forgetExpandedUnder(remotePath) {
    const set = expandedSet();
    [...set].forEach(item => {
      if (item === remotePath || item.startsWith(`${remotePath}/`)) set.delete(item);
    });
  }

  function closeFileMkdirModal() {
    const modal = document.getElementById('file-mkdir-modal');
    if (modal) modal.hidden = true;
    const input = document.getElementById('file-mkdir-name');
    if (input) input.value = '';
  }

  function closeFileDeleteModal() {
    const modal = document.getElementById('file-delete-modal');
    if (modal) modal.hidden = true;
    fileBrowser.pendingDelete = null;
  }

  function openFileMkdirModal(kind) {
    if (!fileBrowser.deviceId) return;
    const creatingFile = kind === 'file';
    fileBrowser.createKind = creatingFile ? 'file' : 'dir';
    const modal = document.getElementById('file-mkdir-modal');
    const input = document.getElementById('file-mkdir-name');
    const confirm = document.getElementById('file-mkdir-confirm');
    const message = document.getElementById('file-mkdir-message');
    const title = document.getElementById('file-mkdir-title');
    if (!modal || !input || !confirm) return;
    if (title) title.textContent = creatingFile ? '新建文件' : '新建文件夹';
    input.placeholder = creatingFile ? '文件名称' : '文件夹名称';
    if (message) message.textContent = `将创建在 ${uploadDirectory()}`;
    input.value = '';
    confirm.disabled = true;
    modal.hidden = false;
    requestAnimationFrame(() => input.focus());
  }

  function openFileDeleteModal() {
    const selected = selectedEntry();
    const modal = document.getElementById('file-delete-modal');
    const message = document.getElementById('file-delete-message');
    if (!fileBrowser.deviceId || !selected || !modal || !message) {
      showToast('请先选择要删除的文件');
      return;
    }
    fileBrowser.pendingDelete = selected;
    message.textContent = selected.entry.kind === 'dir'
      ? `确定删除文件夹「${selected.entry.name}」吗？里面的内容会一起删除，且无法恢复。`
      : `确定删除「${selected.entry.name}」吗？删除后无法恢复。`;
    modal.hidden = false;
    requestAnimationFrame(() => {
      const cancel = document.getElementById('file-delete-cancel');
      if (cancel) cancel.focus();
    });
  }

  function renderFileMessage(message, danger) {
    const list = document.getElementById('file-list');
    if (!list) return;
    const note = document.createElement('div');
    note.className = danger ? 'alert alert-danger' : 'file-empty-note';
    note.textContent = message;
    list.appendChild(note);
    syncFileActionState();
  }

  function renderColumnHead() {
    const head = document.createElement('div');
    head.className = 'file-row file-head';
    ['名称', '权限', '日期', '大小'].forEach(label => {
      const cell = document.createElement('span');
      cell.textContent = label;
      head.appendChild(cell);
    });
    return head;
  }

  function renderStatusRow(message, depth, danger) {
    const row = document.createElement('div');
    row.className = danger ? 'file-status is-danger' : 'file-status';
    row.style.paddingLeft = `${8 + depth * 18}px`;
    row.textContent = message;
    return row;
  }

  function renderTreeRow(entry, remotePath, depth, open, selected) {
    const row = document.createElement('div');
    const isDot = String(entry.name || '').startsWith('.');
    row.className = `file-row${selected ? ' is-selected' : ''}${isDot ? ' is-dot' : ''}`;
    row.dataset.path = remotePath;
    row.dataset.kind = entry.kind;
    const nameCell = document.createElement('div');
    nameCell.className = 'file-name-cell';
    nameCell.style.paddingLeft = `${depth * 18}px`;
    if (entry.kind === 'dir' || entry.kind === 'link') {
      nameCell.appendChild(fileTwistButton(open, remotePath));
    } else {
      const spacer = document.createElement('span');
      spacer.className = 'file-twist-spacer';
      nameCell.appendChild(spacer);
    }
    nameCell.append(fileKindIcon(entry.kind), fileEntryName(entry.name));
    const mode = document.createElement('span');
    mode.className = 'file-perm';
    mode.textContent = entry.mode || '';
    const date = document.createElement('span');
    date.className = 'file-date';
    date.textContent = entry.date || '';
    const size = document.createElement('span');
    size.className = 'file-size';
    size.textContent = formatEntrySize(entry.size);
    row.append(nameCell, mode, date, size);
    return row;
  }

  function findFileRow(list, remotePath) {
    if (!list || !remotePath) return null;
    return [...list.querySelectorAll('.file-row[data-path]')].find(row => row.dataset.path === remotePath) || null;
  }

  function entryVisible(entry) {
    return fileBrowser.showHidden || !String(entry.name || '').startsWith('.');
  }

  function appendBranch(container, parentPath, depth) {
    const deviceId = fileBrowser.deviceId;
    const cached = getCachedFileList(deviceId, parentPath);
    if (!cached) return;
    const selectedPath = fileBrowser.selection[deviceId] || '';
    const expanded = expandedSet();
    const visible = cached.entries.filter(entryVisible);
    if (!visible.length) {
      if (parentPath !== DEFAULT_REMOTE_DIR) {
        const label = cached.entries.length ? '只有隐藏项' : '该目录为空';
        container.appendChild(renderStatusRow(label, depth, false));
      }
      return;
    }
    visible.forEach(entry => {
      const remotePath = joinRemotePath(parentPath, entry.name);
      let open = expanded.has(remotePath);
      const child = open ? getCachedFileList(deviceId, remotePath) : null;
      const loadingHere = fileBrowser.loadingPath === remotePath;
      const errorHere = Boolean(fileBrowser.error && fileBrowser.error.path === remotePath);
      if (open && !child && !loadingHere && !errorHere) {
        expanded.delete(remotePath);
        open = false;
      }
      container.appendChild(renderTreeRow(entry, remotePath, depth, open, remotePath === selectedPath));
      if ((entry.kind !== 'dir' && entry.kind !== 'link') || !open) return;
      if (loadingHere && !child) {
        container.appendChild(renderStatusRow('正在读取...', depth + 1, false));
      } else if (errorHere && !child) {
        container.appendChild(renderStatusRow(fileBrowser.error.message, depth + 1, true));
      } else {
        appendBranch(container, remotePath, depth + 1);
      }
    });
  }

  function renderTree(options = {}) {
    const list = document.getElementById('file-list');
    syncHiddenToggle();
    if (!list || !fileBrowser.deviceId) return;
    const deviceId = fileBrowser.deviceId;
    const root = getCachedFileList(deviceId, DEFAULT_REMOTE_DIR);
    const selectedPath = fileBrowser.selection[deviceId] || '';
    const previousScroll = list.scrollTop;
    let selectionAnchor = null;
    if (options.keepSelectionAnchor && selectedPath) {
      const selectedRow = findFileRow(list, selectedPath);
      if (selectedRow) selectionAnchor = selectedRow.offsetTop - list.scrollTop;
    }
    list.textContent = '';
    list.appendChild(renderColumnHead());
    if (!root) {
      if (fileBrowser.error && fileBrowser.error.path === DEFAULT_REMOTE_DIR) {
        renderFileMessage(fileBrowser.error.message, true);
      } else {
        showLoading(list, '正在读取目录...');
      }
      syncFileActionState();
      return;
    }
    if (!root.entries.length) {
      renderFileMessage('该目录为空', false);
      return;
    }
    if (!root.entries.some(entryVisible)) {
      renderFileMessage('只有隐藏项', false);
      return;
    }
    appendBranch(list, DEFAULT_REMOTE_DIR, 0);
    syncFileActionState();
    if (selectionAnchor != null) {
      const selectedRow = findFileRow(list, selectedPath);
      if (selectedRow) list.scrollTop = Math.max(0, selectedRow.offsetTop - selectionAnchor);
    } else {
      list.scrollTop = previousScroll;
    }
  }

  function nodeDepth(node) {
    if (node.classList.contains('file-status')) {
      return Math.round((parseFloat(node.style.paddingLeft) - 8) / 18);
    }
    const cell = node.querySelector('.file-name-cell');
    return cell ? Math.round(parseFloat(cell.style.paddingLeft) / 18) : 0;
  }

  function removeDescendants(row) {
    const depth = nodeDepth(row);
    let next = row.nextElementSibling;
    while (next && nodeDepth(next) > depth) {
      const following = next.nextElementSibling;
      next.remove();
      next = following;
    }
  }

  function setTwistOpen(row, open) {
    const twist = row.querySelector('.file-twist');
    if (!twist) return;
    twist.classList.toggle('is-open', open);
    twist.setAttribute('aria-label', open ? '折叠' : '展开');
  }

  // 展开、收起和单目录刷新只改该目录下的行。切换隐藏项或设备时重绘整棵树。
  function patchFolder(remotePath) {
    const list = document.getElementById('file-list');
    const row = findFileRow(list, remotePath);
    if (!row) return false;
    const open = expandedSet().has(remotePath);
    setTwistOpen(row, open);
    removeDescendants(row);
    if (!open) return true;
    const fragment = document.createDocumentFragment();
    const depth = nodeDepth(row);
    const cached = getCachedFileList(fileBrowser.deviceId, remotePath);
    if (fileBrowser.loadingPath === remotePath && !cached) {
      fragment.appendChild(renderStatusRow('正在读取...', depth + 1, false));
    } else if (fileBrowser.error && fileBrowser.error.path === remotePath && !cached) {
      fragment.appendChild(renderStatusRow(fileBrowser.error.message, depth + 1, true));
    } else {
      appendBranch(fragment, remotePath, depth + 1);
    }
    row.after(fragment);
    return true;
  }

  function syncHiddenToggle() {
    const button = document.getElementById('file-hidden');
    if (!button) return;
    const showing = fileBrowser.showHidden !== false;
    button.classList.toggle('is-on', showing);
    const label = showing ? '收起隐藏项' : '显示隐藏项';
    button.setAttribute('data-tip', label);
    button.setAttribute('aria-label', label);
    button.setAttribute('aria-pressed', showing ? 'true' : 'false');
    refreshTip();
  }

  function showHiddenFor(deviceId) {
    const map = getCachedConfig().fileHidden;
    return Boolean(deviceId && map && map[deviceId]);
  }

  function rememberShowHidden(deviceId, showing) {
    if (!deviceId) return;
    loadConfig().then(config => {
      const map = Object.assign({}, config.fileHidden);
      map[deviceId] = showing === true;
      config.fileHidden = map;
      return saveConfig(config);
    }).catch(error => {
      console.error('保存隐藏项设置失败:', error);
    });
  }

  function renderFileDeviceTabs(devices, activeId) {
    const root = document.getElementById('file-device-tabs');
    if (!root) return;
    root.textContent = '';
    devices.forEach(device => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'sub-tab-button';
      button.setAttribute('role', 'tab');
      button.dataset.deviceId = device.id;
      button.setAttribute('data-tip', `${device.connectionKind || '设备'} · ${device.id}`);
      button.setAttribute('data-tip-select', '');
      button.setAttribute('aria-selected', device.id === activeId ? 'true' : 'false');
      if (device.id === activeId) button.classList.add('active');
      const name = document.createElement('span');
      name.className = 'file-device-name';
      name.textContent = device.label;
      button.appendChild(name);
      root.appendChild(button);
    });
  }

  async function loadDirectory(remotePath, options = {}) {
    const deviceId = fileBrowser.deviceId;
    if (!deviceId) return;
    const listedPath = normalizeRemotePath(remotePath);
    const deferPaint = options.deferPaint === true;
    // 已有缓存时沿用当前请求编号，切回本页时进行中的刷新继续完成。
    if (!options.refresh && getCachedFileList(deviceId, listedPath)) {
      if (fileBrowser.loadingPath && fileBrowser.loadingPath !== listedPath) return 'ok';
      if (fileBrowser.error && fileBrowser.error.path === listedPath) fileBrowser.error = null;
      fileBrowser.loadingPath = null;
      if (!deferPaint) renderTree();
      return 'ok';
    }
    const token = options.token || ++fileBrowser.requestId;
    fileBrowser.loadingPath = listedPath;
    if (fileBrowser.error && fileBrowser.error.path === listedPath) fileBrowser.error = null;
    if (!deferPaint) {
      const patching = listedPath !== DEFAULT_REMOTE_DIR && patchFolder(listedPath);
      if (!patching) renderTree();
    }
    try {
      await listRemoteFiles(deviceId, listedPath, {refresh: options.refresh === true});
      if (token !== fileBrowser.requestId || fileBrowser.deviceId !== deviceId) return 'cancelled';
      fileBrowser.loadingPath = null;
      if (deferPaint) return 'ok';
      if (listedPath !== DEFAULT_REMOTE_DIR && patchFolder(listedPath)) return 'ok';
      renderTree();
      return 'ok';
    } catch (error) {
      if (token !== fileBrowser.requestId || fileBrowser.deviceId !== deviceId) return 'cancelled';
      fileBrowser.loadingPath = null;
      fileBrowser.error = {path: listedPath, message: error.message || '读取目录失败'};
      if (deferPaint) return 'error';
      if (listedPath !== DEFAULT_REMOTE_DIR && patchFolder(listedPath)) return 'error';
      renderTree();
      return 'error';
    }
  }

  function toggleExpand(remotePath) {
    const now = Date.now();
    if (fileBrowser.lastTogglePath === remotePath && now - fileBrowser.lastToggleAt < 300) return;
    fileBrowser.lastTogglePath = remotePath;
    fileBrowser.lastToggleAt = now;
    const expanded = expandedSet();
    if (expanded.has(remotePath)) {
      expanded.delete(remotePath);
      if (!patchFolder(remotePath)) renderTree();
      return;
    }
    expanded.add(remotePath);
    loadDirectory(remotePath);
  }

  function ensureFileList() {
    if (!isFilesTabActive() || !fileBrowser.deviceId) return;
    loadDirectory(DEFAULT_REMOTE_DIR);
  }

  async function refreshPaths(paths) {
    const deviceId = fileBrowser.deviceId;
    if (!deviceId) return;
    const token = ++fileBrowser.requestId;
    let failed = null;
    for (const remotePath of paths) {
      if (token !== fileBrowser.requestId || fileBrowser.deviceId !== deviceId) return;
      const result = await loadDirectory(remotePath, {refresh: true, token, deferPaint: true});
      if (result === 'cancelled') return;
      if (result === 'error' && !failed) failed = fileBrowser.error;
    }
    if (token !== fileBrowser.requestId || fileBrowser.deviceId !== deviceId) return;
    fileBrowser.loadingPath = null;
    renderTree();
    if (failed) throw new Error(failed.message || '读取目录失败');
  }

  async function refreshTree() {
    await refreshPaths(refreshTargetPaths(null, expandedSet()));
  }

  async function refreshSelection() {
    await refreshPaths(refreshTargetPaths(selectedEntry(), expandedSet()));
  }

  // 文件子标签表示当前正在浏览的设备。该设备断开后，改跟设备信息页选中的设备。
  function syncFileDevices(preferredId) {
    const snapshot = getDeviceSnapshot();
    const devices = deviceLabels(snapshot.devices || []);
    retainFileListCache(devices.map(device => device.id));
    if (!devices.length) {
      fileBrowser.deviceId = null;
      fileBrowser.renderKey = '';
      renderFileDeviceTabs([], null);
      setFilePanels(false);
      syncFileActionState();
      return;
    }

    const ids = new Set(devices.map(device => device.id));
    let deviceId = preferredId || fileBrowser.deviceId;
    if (!deviceId || !ids.has(deviceId)) {
      deviceId = ids.has(snapshot.selectedId) ? snapshot.selectedId : devices[0].id;
    }
    const deviceChanged = deviceId !== fileBrowser.deviceId;
    fileBrowser.deviceId = deviceId;

    const renderKey = devices.map(device => [
      device.id,
      device.label,
      device.id === snapshot.selectedId ? '1' : '0',
      device.id === deviceId ? '1' : '0'
    ].join('~')).join('|');
    if (renderKey !== fileBrowser.renderKey) {
      fileBrowser.renderKey = renderKey;
      renderFileDeviceTabs(devices, deviceId);
    }
    setFilePanels(true);
    if (deviceChanged) {
      fileBrowser.showHidden = showHiddenFor(deviceId);
      renderTree();
    }
    if (isFilesTabActive() && (deviceChanged || !getCachedFileList(deviceId, DEFAULT_REMOTE_DIR))) {
      ensureFileList();
    }
  }

  function runFileAction(button, task) {
    return runBusy(button, task).catch(error => {
      showToast(error.message || '操作失败', 2200);
    });
  }

  function requireUtoolsDialog() {
    if (typeof utools === 'undefined' || typeof utools.showOpenDialog !== 'function') {
      throw new Error('当前环境无法选择文件');
    }
  }

  function pickLocalDirectory() {
    requireUtoolsDialog();
    const result = utools.showOpenDialog({
      title: '选择保存到电脑的位置',
      properties: ['openDirectory', 'createDirectory']
    });
    const picked = result && result[0] ? result[0] : null;
    if (picked && isRootPath(picked)) throw new Error('不允许保存到根目录');
    return picked;
  }

  function pickLocalFiles() {
    requireUtoolsDialog();
    const result = utools.showOpenDialog({
      title: '选择要复制到手机的文件或文件夹',
      properties: ['openFile', 'openDirectory', 'multiSelections']
    });
    return (result || []).filter(item => !isRootPath(item));
  }

  function closeFileMenu() {
    const menu = document.getElementById('file-context-menu');
    if (!menu) return;
    menu.hidden = true;
    const branch = menu.querySelector('.file-menu-branch');
    if (branch) branch.classList.remove('is-open');
  }

  function openFileMenu(x, y) {
    const menu = document.getElementById('file-context-menu');
    if (!menu) return;
    const selected = selectedEntry();
    const download = menu.querySelector('[data-action="download"]');
    const upload = menu.querySelector('[data-action="upload"]');
    const remove = menu.querySelector('[data-action="delete"]');
    if (download) download.disabled = !selected;
    if (upload) upload.disabled = !fileBrowser.deviceId;
    if (remove) remove.disabled = !selected;
    const branch = menu.querySelector('.file-menu-branch');
    if (branch) branch.classList.remove('is-open');
    const submenu = menu.querySelector('.file-submenu');
    if (submenu) submenu.classList.remove('is-flip');
    menu.hidden = false;
    const left = Math.max(8, Math.min(x, window.innerWidth - menu.offsetWidth - 8));
    const top = Math.max(8, Math.min(y, window.innerHeight - menu.offsetHeight - 8));
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
  }

  function copyPlainText(text) {
    if (typeof utools !== 'undefined' && typeof utools.copyText === 'function') {
      utools.copyText(text);
      return;
    }
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.left = '-9999px';
    document.body.appendChild(area);
    area.select();
    document.execCommand('copy');
    area.remove();
  }

  async function chooseDownloadTarget(localDir, entry) {
    let names = [];
    try {
      names = await fsp.readdir(localDir);
    } catch (error) {
      if (!error || error.code !== 'ENOENT') throw error;
    }
    if (!names.includes(entry.name)) return entry.name;
    let directory = entry.kind === 'dir';
    if (entry.kind === 'link') {
      const stat = await fsp.lstat(path.join(localDir, entry.name));
      directory = stat.isDirectory();
    }
    const described = {
      name: entry.name,
      copyName: planDownloadName(entry.name, names, 'copy'),
      directory
    };
    const mode = await openUploadConflictModal(
      downloadConflictMessage(described),
      uploadConflictAction([described]),
      '下载'
    );
    if (!mode) return null;
    return planDownloadName(entry.name, names, mode);
  }

  function downloadSelected() {
    const deviceId = fileBrowser.deviceId;
    const selected = selectedEntry();
    if (!deviceId || !selected) {
      showToast('请先选择文件');
      return;
    }
    let localDir;
    try {
      localDir = pickLocalDirectory();
    } catch (error) {
      showToast(error.message || '下载失败', 2200);
      return;
    }
    if (!localDir) return;
    chooseDownloadTarget(localDir, selected.entry).then(localName => {
      if (!localName) return;
      return runFileAction(document.getElementById('file-pull'), async () => {
        await copyRemoteToLocal(
          deviceId,
          selected.remotePath,
          path.join(localDir, localName),
          selected.entry.kind
        );
        showToast('已下载到电脑');
      });
    }).catch(error => {
      showToast(error.message || '下载失败', 2200);
    });
  }

  function revealHiddenNames(names) {
    if (fileBrowser.showHidden || !fileBrowser.deviceId) return;
    if (![...names].some(name => String(name || '').startsWith('.'))) return;
    fileBrowser.showHidden = true;
    rememberShowHidden(fileBrowser.deviceId, true);
  }

  function closeUploadConflictModal(mode) {
    const modal = document.getElementById('file-upload-modal');
    if (modal) modal.hidden = true;
    const resolve = fileBrowser.uploadResolve;
    fileBrowser.uploadResolve = null;
    if (resolve) resolve(mode || null);
  }

  function openUploadConflictModal(message, actionLabel, title) {
    const modal = document.getElementById('file-upload-modal');
    const text = document.getElementById('file-upload-message');
    const replace = document.getElementById('file-upload-replace');
    const heading = document.getElementById('file-upload-title');
    if (!modal || !text) return Promise.resolve(null);
    text.textContent = message;
    if (heading) heading.textContent = title || '上传';
    if (replace) replace.textContent = actionLabel || '覆盖';
    modal.hidden = false;
    return new Promise(resolve => {
      fileBrowser.uploadResolve = resolve;
      requestAnimationFrame(() => {
        const cancel = document.getElementById('file-upload-cancel');
        if (cancel) cancel.focus();
      });
    });
  }

  async function chooseUploadPlan(deviceId, remoteDir, files) {
    const listed = await listRemoteFiles(deviceId, remoteDir, {refresh: true});
    renderTree();
    const items = await Promise.all(files.map(async localPath => {
      let directory = false;
      try {
        directory = (await fsp.stat(localPath)).isDirectory();
      } catch (error) {
        directory = false;
      }
      return {localPath, name: path.basename(localPath), directory};
    }));
    const existing = listed.entries.map(entry => entry.name);
    const existingSet = new Set(existing);
    const conflicts = items.filter(item => item.name && existingSet.has(item.name) && !skipLocalName(item.name));
    let mode = 'replace';
    if (conflicts.length) {
      const copyPlan = planUploadNames(items, existing, 'copy');
      const copyNames = new Map(copyPlan.map(item => [item.localPath, item.remoteName]));
      const described = conflicts.map(item => ({
        name: item.name,
        copyName: copyNames.get(item.localPath),
        directory: item.directory
      }));
      mode = await openUploadConflictModal(uploadConflictMessage(described), uploadConflictAction(described));
      if (!mode) return null;
    }
    return planUploadNames(items, existing, mode);
  }

  function uploadSelected() {
    const deviceId = fileBrowser.deviceId;
    if (!deviceId) {
      showToast('没有找到已连接的设备。');
      return;
    }
    const remoteDir = uploadDirectory();
    const files = pickLocalFiles();
    if (!files.length) return;
    chooseUploadPlan(deviceId, remoteDir, files).then(plan => {
      if (!plan || !plan.length) return;
      return runFileAction(document.getElementById('file-push'), async () => {
        let names = [];
        try {
          names = await copyLocalFilesToRemote(deviceId, remoteDir, plan);
        } catch (error) {
          names = error.uploadedNames || [];
          if (names.length) {
            revealHiddenNames(names);
            if (remoteDir !== DEFAULT_REMOTE_DIR) expandedSet().add(remoteDir);
            await loadDirectory(remoteDir, {refresh: true});
          }
          throw error;
        }
        revealHiddenNames(names);
        showToast('已上传到手机');
        if (remoteDir !== DEFAULT_REMOTE_DIR) expandedSet().add(remoteDir);
        await loadDirectory(remoteDir, {refresh: true});
      });
    }).catch(error => {
      showToast(error.message || '上传失败', 2200);
    });
  }

  function scrollRowIntoList(row) {
    const list = document.getElementById('file-list');
    if (!list || !row || !list.contains(row)) return;
    const head = list.querySelector('.file-head');
    const headHeight = head ? head.getBoundingClientRect().height : 0;
    const listRect = list.getBoundingClientRect();
    const rowRect = row.getBoundingClientRect();
    const room = Math.max(0, listRect.height - headHeight - rowRect.height);
    const gap = Math.min(72, Math.floor(room / 2));
    const viewTop = listRect.top + headHeight + gap;
    const viewBottom = listRect.bottom - gap;
    if (rowRect.top < viewTop) list.scrollTop -= viewTop - rowRect.top;
    else if (rowRect.bottom > viewBottom) list.scrollTop += rowRect.bottom - viewBottom;
  }

  function revealSelection() {
    const selected = selectedEntry();
    if (!selected) return;
    const list = document.getElementById('file-list');
    if (!list) return;
    let row = findFileRow(list, selected.remotePath);
    if (!row) {
      const expanded = expandedSet();
      let cursor = selected.parent;
      while (cursor && cursor !== DEFAULT_REMOTE_DIR) {
        expanded.add(cursor);
        cursor = parentRemotePath(cursor);
      }
      renderTree();
      row = findFileRow(list, selected.remotePath);
    }
    if (row) scrollRowIntoList(row);
  }

  function selectFileRow(remotePath) {
    fileBrowser.selection[fileBrowser.deviceId] = remotePath;
    paintFileSelection(remotePath);
  }

  function clearFileSelection() {
    delete fileBrowser.selection[fileBrowser.deviceId];
    paintFileSelection('');
  }

  function paintFileSelection(remotePath) {
    const rows = document.getElementById('file-list');
    if (!rows) return;
    rows.querySelectorAll('.file-row[data-path]').forEach(row => {
      row.classList.toggle('is-selected', Boolean(remotePath) && row.dataset.path === remotePath);
    });
    syncFileActionState();
  }

  let deselectTimer = 0;

  const tabs = document.getElementById('file-device-tabs');
  if (tabs) {
    tabs.addEventListener('click', event => {
      const button = event.target.closest('[data-device-id]');
      if (!button || !tabs.contains(button)) return;
      const deviceId = button.dataset.deviceId;
      if (!deviceId || deviceId === fileBrowser.deviceId) return;
      fileBrowser.renderKey = '';
      syncFileDevices(deviceId);
    });
  }

  const list = document.getElementById('file-list');
  if (list) {
    list.addEventListener('click', event => {
      const twist = event.target.closest('.file-twist');
      if (twist && list.contains(twist)) {
        toggleExpand(twist.dataset.path);
        return;
      }
      const row = event.target.closest('.file-row[data-path]');
      if (!row || !list.contains(row) || event.detail > 1) return;
      const path = row.dataset.path;
      if (fileBrowser.selection[fileBrowser.deviceId] === path) {
        const deviceId = fileBrowser.deviceId;
        clearTimeout(deselectTimer);
        deselectTimer = setTimeout(() => {
          if (fileBrowser.deviceId === deviceId && fileBrowser.selection[deviceId] === path) clearFileSelection();
        }, 280);
        return;
      }
      clearTimeout(deselectTimer);
      selectFileRow(path);
    });
    list.addEventListener('dblclick', event => {
      clearTimeout(deselectTimer);
      if (event.target.closest('.file-twist')) return;
      const row = event.target.closest('.file-row[data-path]');
      if (!row || !list.contains(row)) return;
      if (row.dataset.kind !== 'dir' && row.dataset.kind !== 'link') return;
      toggleExpand(row.dataset.path);
    });
    list.addEventListener('contextmenu', event => {
      if (!fileBrowser.deviceId || !list.contains(event.target)) return;
      event.preventDefault();
      const row = event.target.closest('.file-row[data-path]');
      if (row && list.contains(row)) selectFileRow(row.dataset.path);
      openFileMenu(event.clientX, event.clientY);
    });
    list.addEventListener('scroll', closeFileMenu);
  }

  const filesTab = document.querySelector('.tab-button[data-tab="files"]');
  if (filesTab) {
    filesTab.addEventListener('click', () => {
      setTimeout(() => {
        if (!isFilesTabActive()) return;
        ensureFileList();
      }, 0);
    });
  }

  document.getElementById('file-mkdir').addEventListener('click', () => openFileMkdirModal('dir'));
  const mkdirModal = document.getElementById('file-mkdir-modal');
  const mkdirInput = document.getElementById('file-mkdir-name');
  const mkdirConfirm = document.getElementById('file-mkdir-confirm');
  if (mkdirModal && mkdirInput && mkdirConfirm) {
    mkdirInput.addEventListener('input', () => {
      mkdirConfirm.disabled = !mkdirInput.value.trim();
    });
    mkdirInput.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !mkdirConfirm.disabled) mkdirConfirm.click();
      if (event.key === 'Escape') closeFileMkdirModal();
    });
    document.getElementById('file-mkdir-cancel').addEventListener('click', closeFileMkdirModal);
    mkdirModal.querySelector('[data-mkdir-dismiss]').addEventListener('click', closeFileMkdirModal);
    mkdirConfirm.addEventListener('click', () => {
      const deviceId = fileBrowser.deviceId;
      const parent = uploadDirectory();
      const name = mkdirInput.value.trim();
      if (!deviceId || !name) return;
      let remotePath;
      try {
        remotePath = joinRemotePath(parent, name);
      } catch (error) {
        showToast(error.message || '非法文件名');
        return;
      }
      const cached = getCachedFileList(deviceId, parent);
      if (cached && cached.entries.some(entry => entry.name === name)) {
        showToast('这个名称已经存在');
        return;
      }
      runFileAction(mkdirConfirm, async () => {
        const creatingFile = fileBrowser.createKind === 'file';
        if (creatingFile) await createRemoteFile(deviceId, remotePath);
        else await ensureRemoteDir(deviceId, remotePath);
        closeFileMkdirModal();
        revealHiddenNames([name]);
        fileBrowser.selection[deviceId] = remotePath;
        if (parent !== DEFAULT_REMOTE_DIR) expandedSet().add(parent);
        await loadDirectory(parent, {refresh: true});
        showToast(creatingFile ? '已新建文件' : '已新建文件夹');
      });
    });
  }

  const uploadModal = document.getElementById('file-upload-modal');
  if (uploadModal) {
    uploadModal.addEventListener('keydown', event => {
      if (event.key === 'Escape') closeUploadConflictModal(null);
    });
    document.getElementById('file-upload-cancel').addEventListener('click', () => closeUploadConflictModal(null));
    document.getElementById('file-upload-copy').addEventListener('click', () => closeUploadConflictModal('copy'));
    document.getElementById('file-upload-replace').addEventListener('click', () => closeUploadConflictModal('replace'));
    uploadModal.querySelector('[data-file-upload-dismiss]').addEventListener('click', () => closeUploadConflictModal(null));
  }

  document.getElementById('file-delete').addEventListener('click', openFileDeleteModal);
  const deleteModal = document.getElementById('file-delete-modal');
  if (deleteModal) {
    deleteModal.addEventListener('keydown', event => {
      if (event.key === 'Escape') closeFileDeleteModal();
    });
    document.getElementById('file-delete-cancel').addEventListener('click', closeFileDeleteModal);
    deleteModal.querySelector('[data-file-delete-dismiss]').addEventListener('click', closeFileDeleteModal);
    document.getElementById('file-delete-confirm').addEventListener('click', () => {
      const pending = fileBrowser.pendingDelete;
      const deviceId = fileBrowser.deviceId;
      if (!pending || !deviceId) return;
      runFileAction(document.getElementById('file-delete-confirm'), async () => {
        await removeRemoteEntry(deviceId, pending.remotePath);
        closeFileDeleteModal();
        const current = fileBrowser.selection[deviceId];
        if (current === pending.remotePath || (current && current.startsWith(`${pending.remotePath}/`))) {
          delete fileBrowser.selection[deviceId];
        }
        forgetExpandedUnder(pending.remotePath);
        await loadDirectory(pending.parent, {refresh: true});
        showToast('已删除');
      });
    });
  }

  document.getElementById('file-refresh').addEventListener('click', () => {
    runFileAction(document.getElementById('file-refresh'), () => refreshSelection());
  });
  document.getElementById('file-locate').addEventListener('click', revealSelection);
  const hiddenToggle = document.getElementById('file-hidden');
  if (hiddenToggle) {
    hiddenToggle.addEventListener('click', () => {
      fileBrowser.showHidden = !fileBrowser.showHidden;
      rememberShowHidden(fileBrowser.deviceId, fileBrowser.showHidden);
      renderTree({keepSelectionAnchor: true});
    });
  }
  document.getElementById('file-pull').addEventListener('click', downloadSelected);
  document.getElementById('file-push').addEventListener('click', uploadSelected);

  const fileMenu = document.getElementById('file-context-menu');
  if (fileMenu) {
    const branch = fileMenu.querySelector('.file-menu-branch');
    if (branch) {
      branch.addEventListener('mouseenter', () => {
        branch.classList.add('is-open');
        const submenu = branch.querySelector('.file-submenu');
        if (!submenu) return;
        submenu.classList.remove('is-flip');
        const rect = branch.getBoundingClientRect();
        if (rect.right + submenu.offsetWidth > window.innerWidth - 8) submenu.classList.add('is-flip');
      });
      branch.addEventListener('mouseleave', () => branch.classList.remove('is-open'));
    }
    fileMenu.addEventListener('contextmenu', event => event.preventDefault());
    fileMenu.addEventListener('click', event => {
      const item = event.target.closest('[data-action]');
      if (!item || item.disabled || item.dataset.action === 'new') return;
      const action = item.dataset.action;
      closeFileMenu();
      if (action === 'new-file') openFileMkdirModal('file');
      else if (action === 'new-dir') openFileMkdirModal('dir');
      else if (action === 'download') downloadSelected();
      else if (action === 'upload') uploadSelected();
      else if (action === 'delete') openFileDeleteModal();
      else if (action === 'refresh') runFileAction(document.getElementById('file-refresh'), () => refreshSelection());
      else if (action === 'copy-path') {
        const selected = selectedEntry();
        copyPlainText(selected ? selected.remotePath : DEFAULT_REMOTE_DIR);
        showToast('已复制路径');
      }
    });
    document.addEventListener('mousedown', event => {
      if (fileMenu.hidden || fileMenu.contains(event.target)) return;
      closeFileMenu();
    });
    document.addEventListener('keydown', event => {
      if (fileMenu.hidden || event.key !== 'Escape') return;
      closeFileMenu();
    });
  }

  if (typeof window !== 'undefined' && window.services) {
    window.services.syncFileDevices = syncFileDevices;
  }
  syncFileActionState();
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
  removeRemoteEntry,
  formatEntrySize,
  deviceLabels,
  refreshTargetPaths,
  planUploadNames,
  uploadConflictMessage,
  uploadConflictAction,
  planDownloadName,
  downloadConflictMessage,
  pullDestination,
  buildJunkCleanupScript,
  listRemoteFiles,
  ensureRemoteDir,
  copyRemoteEntriesToLocal,
  copyLocalFilesToRemote,
  uploadToPhoneDownload,
  PHONE_DOWNLOAD_DIR,
  mountFileManager
};
