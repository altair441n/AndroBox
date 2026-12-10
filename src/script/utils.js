const process = require('process');
const {execFile} = require('child_process');
const {promisify} = require('util');
const execFileAsync = promisify(execFile);
const os = require('os');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const unzipper = require('unzipper');

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

async function pathExists(filePath) {
  try {
    await fsp.access(filePath);
    return true;
  } catch (error) {
    return false;
  }
}

async function collectFiles(dir, predicate) {
  const results = [];
  const entries = await fsp.readdir(dir, {withFileTypes: true});
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...await collectFiles(fullPath, predicate));
    } else if (predicate(entry.name, fullPath)) {
      results.push(fullPath);
    }
  }
  return results;
}

function collectApkFiles(dir) {
  return collectFiles(dir, name => name.toLowerCase().endsWith('.apk'));
}

// 取不到指纹时这里放的是说明文案，只对真正的十六进制做格式化
function isHexDigest(value) {
  return typeof value === 'string' && /^[0-9a-f:]+$/i.test(value) && value.replace(/:/g, '').length % 2 === 0;
}

function formatHash(hash) {
  if (!isHexDigest(hash)) return hash;
  const cleanHash = hash.replace(/:/g, '');
  return cleanHash.match(/.{1,2}/g).join(':').toUpperCase();
}

let envPathPromise = null;
let envPathLoaded = false;

// 已指定绝对路径，或当前 PATH 里就能跑起 adb 时，不必再解析额外配置。
async function adbReadyWithoutExtraPath() {
  let adbPath = 'adb';
  try {
    const settings = require('./settings');
    await settings.loadConfig();
    adbPath = String(settings.getAdbPath() || 'adb').trim() || 'adb';
  } catch (error) {
    adbPath = 'adb';
  }
  if (path.isAbsolute(adbPath)) return true;
  try {
    await execFileAsync(adbPath, ['version'], {timeout: 3000});
    return true;
  } catch (error) {
    return false;
  }
}

function stripShellComment(line) {
  let quote = '';
  let escaped = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\' && quote !== "'") {
      escaped = true;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i);
    }
  }
  return line;
}

function unquoteShellValue(raw) {
  const trimmed = String(raw || '').trim();
  if (trimmed.length >= 2) {
    const first = trimmed[0];
    const last = trimmed[trimmed.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return {value: trimmed.slice(1, -1), singleQuoted: first === "'"};
    }
  }
  return {value: trimmed, singleQuoted: false};
}

function expandShellVars(input, vars, homeDir) {
  let text = String(input || '').trim();
  if (!text) return '';
  if (text === '~') {
    text = homeDir;
  } else if (text.startsWith('~/')) {
    text = path.join(homeDir, text.slice(2));
  }
  text = text.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (match, braced, bare) => {
    const name = braced || bare;
    if (name === 'PATH' || name === 'path') return '';
    if (name === 'HOME') return homeDir;
    if (Object.prototype.hasOwnProperty.call(vars, name)) return String(vars[name] || '');
    return match;
  });
  if (text === '~') return homeDir;
  if (text.startsWith('~/')) return path.join(homeDir, text.slice(2));
  return text;
}

function isSafeStaticPathEntry(entry) {
  if (!entry || !entry.startsWith('/')) return false;
  if (/[\0\r\n$`;&|<>()]/.test(entry)) return false;
  return true;
}

function tokenizeZshArray(raw) {
  const tokens = [];
  const regex = /'([^']*)'|"([^"]*)"|([^\s]+)/g;
  let match;
  while ((match = regex.exec(raw)) !== null) {
    if (match[1] !== undefined) tokens.push({value: match[1], singleQuoted: true});
    else if (match[2] !== undefined) tokens.push({value: match[2], singleQuoted: false});
    else tokens.push({value: match[3], singleQuoted: false});
  }
  return tokens;
}

// 仅静态解析 shell 配置文件中的 PATH / ANDROID_HOME 等赋值，绝不执行用户脚本。
function parsePathsFromShellConfig(content, options = {}) {
  const homeDir = options.homeDir || os.homedir();
  const vars = options.vars || Object.assign({HOME: homeDir}, process.env);
  const paths = [];
  const addPath = (candidate) => {
    const raw = String(candidate || '').trim();
    if (!raw) return;
    const cleaned = raw.replace(/\/+$/, '');
    if (!cleaned || !isSafeStaticPathEntry(cleaned)) return;
    if (!paths.includes(cleaned)) paths.push(cleaned);
  };

  String(content || '').split(/\r?\n/).forEach(rawLine => {
    const line = stripShellComment(rawLine).trim();
    if (!line) return;

    // zsh path=(...) / path+=(...) 数组语法
    const arrayMatch = /^(?:(?:export|typeset(?:\s+-[A-Za-z]+)*|declare(?:\s+-[A-Za-z]+)*)\s+)?path\s*\+?=\s*\((.*)\)\s*;?$/.exec(line);
    if (arrayMatch) {
      tokenizeZshArray(arrayMatch[1]).forEach(({value, singleQuoted}) => {
        const expanded = singleQuoted ? value : expandShellVars(value, vars, homeDir);
        addPath(expanded);
      });
      return;
    }

    const assignMatch = /^(?:(?:export|typeset(?:\s+-[A-Za-z]+)*|declare(?:\s+-[A-Za-z]+)*)\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*(\+?=)\s*(.+?)\s*;?$/.exec(line);
    if (!assignMatch) return;
    const [, name, , rhs] = assignMatch;
    const {value, singleQuoted} = unquoteShellValue(rhs);

    if (name === 'PATH') {
      value.split(':').forEach(part => {
        const trimmed = part.trim();
        if (!trimmed || trimmed === '$PATH' || trimmed === '${PATH}') return;
        const expanded = singleQuoted ? trimmed : expandShellVars(trimmed, vars, homeDir);
        expanded.split(':').forEach(item => addPath(item));
      });
      return;
    }

    // 跳过含命令替换的动态赋值，只记录静态路径变量供后续 PATH 展开
    if (!singleQuoted && (value.includes('$(') || value.includes('`'))) return;
    const expanded = singleQuoted ? value : expandShellVars(value, vars, homeDir);
    if (expanded && !expanded.includes('$')) {
      vars[name] = expanded;
    }
  });

  [vars.ANDROID_HOME, vars.ANDROID_SDK_ROOT].forEach(sdkRoot => {
    if (!sdkRoot) return;
    addPath(path.join(String(sdkRoot), 'platform-tools'));
  });

  return paths;
}

async function readSystemPathFiles(platform) {
  if (platform !== 'darwin') return [];
  const results = [];
  const pushLines = (text) => {
    String(text || '').split(/\r?\n/).forEach(line => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) return;
      if (isSafeStaticPathEntry(trimmed)) results.push(trimmed);
    });
  };
  try {
    pushLines(await fsp.readFile('/etc/paths', 'utf8'));
  } catch (error) {}
  try {
    const entries = await fsp.readdir('/etc/paths.d');
    const files = await Promise.all(entries.sort().map(name =>
      fsp.readFile(path.join('/etc/paths.d', name), 'utf8').catch(() => '')
    ));
    files.forEach(pushLines);
  } catch (error) {}
  return results;
}

function defaultPosixPathCandidates(platform, homeDir) {
  const envSdkDirs = [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT]
    .filter(Boolean)
    .map(root => path.join(String(root).trim(), 'platform-tools'));
  if (platform === 'darwin') {
    return [
      ...envSdkDirs,
      path.join(homeDir, 'Library', 'Android', 'sdk', 'platform-tools'),
      '/opt/homebrew/bin',
      '/usr/local/bin',
      '/opt/local/bin'
    ];
  }
  return [
    ...envSdkDirs,
    path.join(homeDir, 'Android', 'Sdk', 'platform-tools'),
    path.join(homeDir, '.local', 'bin'),
    '/usr/local/bin',
    '/snap/bin'
  ];
}

async function collectPathsFromShellConfigs(platform, homeDir = os.homedir()) {
  const configNames = platform === 'darwin'
    ? ['.zshenv', '.zprofile', '.zshrc', '.bash_profile', '.bashrc', '.profile']
    : ['.bashrc', '.profile', '.bash_profile', '.zshenv', '.zprofile', '.zshrc'];

  const vars = Object.assign({HOME: homeDir}, process.env);
  const collected = [];

  for (const name of configNames) {
    const filePath = path.join(homeDir, name);
    try {
      const content = await fsp.readFile(filePath, 'utf8');
      const parsed = parsePathsFromShellConfig(content, {homeDir, vars});
      if (parsed.length > 0) {
        console.log(`从 ~/${name} 解析到 ${parsed.length} 条 PATH`);
        collected.push(...parsed);
      }
    } catch (error) {
      // 文件不存在或不可读时跳过
    }
  }

  return collected;
}

// 加载环境变量的 PATH（进程内只跑一次，preload/main 共用；只读配置文件解析，不执行 shell）
function loadEnvPath() {
  if (envPathLoaded) return Promise.resolve();
  if (envPathPromise) return envPathPromise;

  envPathPromise = (async () => {
    try {
      const platform = process.platform;
      const separator = platform === 'win32' ? ';' : ':';
      const pathsFromConfig = [];
      const currentPath = process.env.PATH || '';

      if (platform !== 'win32' && await adbReadyWithoutExtraPath()) {
        console.log('当前已能找到 ADB，跳过配置文件 PATH 解析');
      } else if (platform !== 'win32') {
        const homeDir = os.homedir();
        const [fromConfigs, fromSystem] = await Promise.all([
          collectPathsFromShellConfigs(platform, homeDir),
          readSystemPathFiles(platform)
        ]);
        pathsFromConfig.push(
          ...fromConfigs,
          ...fromSystem,
          ...defaultPosixPathCandidates(platform, homeDir)
        );
      }

      const combinedPath = [currentPath, ...pathsFromConfig].join(separator);
      const uniquePath = combinedPath
        .split(separator)
        .filter((value, index, self) => value && self.indexOf(value) === index)
        .join(separator);

      process.env.PATH = uniquePath;
      console.log('更新后的 PATH:', process.env.PATH);
      envPathLoaded = true;
    } catch (error) {
      console.error('更新 PATH 环境变量时出错:', error);
    } finally {
      envPathPromise = null;
    }
  })();

  return envPathPromise;
}

function getPlatform() {
  return process.platform;
}

// 插件临时目录；插件结束或 uTools 退出后由宿主清理
function getTempDir() {
  try {
    if (typeof utools !== 'undefined' && typeof utools.getPluginTempPath === 'function') {
      return utools.getPluginTempPath();
    }
  } catch (error) {
    // 插件临时目录不可用时回退系统临时目录
  }
  return os.tmpdir();
}

async function createTempDir(prefix) {
  const baseDir = getTempDir();
  await fsp.mkdir(baseDir, {recursive: true});
  return fsp.mkdtemp(path.join(baseDir, `${prefix}_`));
}

async function readExact(handle, buffer, position) {
  let offset = 0;
  while (offset < buffer.length) {
    const {bytesRead} = await handle.read(buffer, offset, buffer.length - offset, position + offset);
    if (bytesRead === 0) break;
    offset += bytesRead;
  }
  return offset;
}

// 反向扫描 EOCD 并校验 commentLength，避免注释或正文中偶发的 0x06054b50 误命中
function findZipEocd(buffer) {
  if (!buffer || buffer.length < 22) return null;
  const earliest = Math.max(0, buffer.length - 22 - 65535);
  for (let i = buffer.length - 22; i >= earliest; i--) {
    if (buffer.readUInt32LE(i) !== 0x06054b50) continue;
    const commentLength = buffer.readUInt16LE(i + 20);
    if (i + 22 + commentLength === buffer.length) {
      return {
        offsetInBuffer: i,
        centralDirOffset: buffer.readUInt32LE(i + 16),
        commentLength
      };
    }
  }
  return null;
}

async function findZipEocdInFile(archivePath) {
  let handle;
  try {
    handle = await fsp.open(archivePath, 'r');
    const {size} = await handle.stat();
    if (size < 22) return null;
    const tailLen = Math.min(size, 22 + 65535);
    const tail = Buffer.alloc(tailLen);
    const readBytes = await readExact(handle, tail, size - tailLen);
    if (readBytes < 22) return null;
    const slice = readBytes === tailLen ? tail : tail.subarray(0, readBytes);
    const eocd = findZipEocd(slice);
    if (!eocd) return null;
    return {
      size,
      eocdOffset: size - tailLen + eocd.offsetInBuffer,
      centralDirOffset: eocd.centralDirOffset,
      commentLength: eocd.commentLength
    };
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
}

// unzipper 默认 tailSize 仅 80 字节，带长注释的 XAPK/APKM/APKS 会抛 FILE_ENDED；
// 先精确找到 EOCD 偏移再传 tailSize，既支持最大 65535 字节注释，也避免误命中正文。
async function openZipArchive(archivePath) {
  const eocd = await findZipEocdInFile(archivePath);
  if (!eocd) {
    throw new Error('不是有效的 ZIP 压缩包或文件已损坏');
  }
  const tailSize = Math.max(22, eocd.size - eocd.eocdOffset);
  return unzipper.Open.file(archivePath, {tailSize});
}

function resolveSafeZipEntryPath(absoluteDest, rawEntryPath) {
  const entryPath = String(rawEntryPath || '').replace(/\\/g, '/');
  if (!entryPath) return null;
  const resolved = path.resolve(absoluteDest, entryPath);
  const rel = path.relative(absoluteDest, resolved);
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new Error(`压缩包包含非法路径：${entryPath}`);
  }
  return {entryPath, resolved, rel};
}

async function extractEntryToFile(entry, targetPath) {
  await fsp.mkdir(path.dirname(targetPath), {recursive: true});
  await new Promise((resolve, reject) => {
    const reader = entry.stream();
    const writer = fs.createWriteStream(targetPath);
    let settled = false;
    const done = (error) => {
      if (settled) return;
      settled = true;
      if (error) reject(error);
      else resolve();
    };
    reader.on('error', error => {
      writer.destroy();
      done(error);
    });
    writer.on('error', done);
    writer.on('close', () => done());
    reader.pipe(writer);
  });
}

// unzipper 异步解压 APKS/APKM/XAPK；APK 内条目读取仍用 AdmZip
async function extractZipArchive(archivePath, destDir, options = {}) {
  const absoluteDest = path.resolve(destDir);
  await fsp.mkdir(absoluteDest, {recursive: true});
  const directory = await openZipArchive(archivePath);
  const files = directory.files || [];
  const selected = [];
  const filter = typeof options.filter === 'function' ? options.filter : null;

  for (const entry of files) {
    const checked = resolveSafeZipEntryPath(absoluteDest, entry && entry.path);
    if (!checked) continue;
    if (!filter || filter(checked.entryPath, entry)) {
      selected.push({entry, ...checked});
    }
  }

  if (!filter) {
    await directory.extract({path: absoluteDest, concurrency: 4});
    return absoluteDest;
  }

  const concurrency = Math.max(1, Number(options.concurrency) || 4);
  let cursor = 0;
  const worker = async () => {
    while (cursor < selected.length) {
      const item = selected[cursor++];
      if (!item.rel) continue;
      if (item.entry.type === 'Directory' || item.entryPath.endsWith('/')) {
        await fsp.mkdir(item.resolved, {recursive: true});
        continue;
      }
      await extractEntryToFile(item.entry, item.resolved);
    }
  };
  await Promise.all(Array.from({length: Math.min(concurrency, selected.length)}, worker));
  return absoluteDest;
}

module.exports = {
  escapeHtml,
  pathExists,
  collectFiles,
  collectApkFiles,
  formatHash,
  isHexDigest,
  parsePathsFromShellConfig,
  collectPathsFromShellConfigs,
  loadEnvPath,
  getPlatform,
  getTempDir,
  createTempDir,
  readExact,
  findZipEocd,
  findZipEocdInFile,
  openZipArchive,
  extractZipArchive
};