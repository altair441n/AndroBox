const process = require('process');
const {execFile} = require('child_process');
const {promisify} = require('util');
const execFileAsync = promisify(execFile);
const os = require('os');
const path = require('path');
const fsp = require('fs').promises;
const unzipper = require('unzipper');

function isDarkMode() {
  if (typeof utools !== 'undefined' && typeof utools.isDarkColors === 'function') {
    return utools.isDarkColors();
  }
  return !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
}

function applyDarkMode() {
  if (isDarkMode()) {
    document.body.classList.add('dark-mode');
  } else {
    document.body.classList.remove('dark-mode');
  }
}

let darkModeMediaQuery = null;

function initDarkMode() {
  teardownDarkMode();
  applyDarkMode();
  if (!window.matchMedia) return;
  darkModeMediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
  darkModeMediaQuery.addEventListener('change', applyDarkMode);
}

function teardownDarkMode() {
  if (darkModeMediaQuery) {
    darkModeMediaQuery.removeEventListener('change', applyDarkMode);
    darkModeMediaQuery = null;
  }
}

// 顶层主 tab：.tab-buttons > .tab-button、.tab-container > .tab-content
function initTabs() {
  document.querySelectorAll('.tab-buttons > .tab-button').forEach(button => {
    button.addEventListener('click', () => {
      document.querySelectorAll('.tab-buttons > .tab-button').forEach(btn => btn.classList.remove('active'));
      document.querySelectorAll('.tab-container > .tab-content').forEach(content => content.classList.remove('active'));

      button.classList.add('active');
      const tabId = button.getAttribute('data-tab');
      document.getElementById(tabId).classList.add('active');
    });
  });
}

// 显示加载提示（挂在传入容器上，各页面独立）
function showLoading(container, message = '正在加载...') {
  if (!container) return null;
  removeLoading(container);
  const loadingDiv = document.createElement('div');
  loadingDiv.className = 'alert alert-warning loading-active js-loading';
  const spinner = document.createElement('div');
  spinner.className = 'loading';
  loadingDiv.appendChild(spinner);
  loadingDiv.appendChild(document.createTextNode(` ${message}`));
  container.appendChild(loadingDiv);
  return loadingDiv;
}

// 移除加载提示；传 container 只清该容器，否则清全部
function removeLoading(container) {
  const root = container || document;
  root.querySelectorAll('.js-loading').forEach(el => el.remove());
  if (!container) {
    const legacy = document.getElementById('loading');
    if (legacy) legacy.remove();
  }
}

// 显示错误信息
function showError(container, message, duration = 3000) {
  const errorDiv = document.createElement('div');
  errorDiv.className = 'alert alert-danger';
  const strong = document.createElement('strong');
  strong.textContent = '错误：';
  errorDiv.appendChild(strong);
  errorDiv.appendChild(document.createTextNode(String(message || '')));
  container.appendChild(errorDiv);

  if (duration > 0) {
    setTimeout(() => {
      errorDiv.remove();
    }, duration);
  }

  return errorDiv;
}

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

// 显示 Toast 消息
function showToast(message, duration = 1500) {
  const toast = document.createElement('div');
  toast.className = 'toast';
  toast.textContent = message;
  document.body.appendChild(toast);

  setTimeout(() => toast.classList.add('show'), 10);

  setTimeout(() => {
    toast.classList.remove('show');
    setTimeout(() => toast.remove(), 300);
  }, duration);
}

// 格式化哈希值
// 取不到指纹时这里放的是说明文案，只对真正的十六进制做格式化
function isHexDigest(value) {
  return typeof value === 'string' && /^[0-9a-f:]+$/i.test(value) && value.replace(/:/g, '').length % 2 === 0;
}

function formatHash(hash) {
  if (!isHexDigest(hash)) return hash;
  // 移除所有冒号
  const cleanHash = hash.replace(/:/g, '');
  // 每两个字符添加一个冒号
  return cleanHash.match(/.{1,2}/g).join(':').toUpperCase();
}

// 切换到指定标签页
function switchToTab(tabId) {
  document.querySelectorAll('.tab-buttons > .tab-button').forEach(btn => btn.classList.remove('active'));
  document.querySelectorAll('.tab-container > .tab-content').forEach(content => content.classList.remove('active'));

  document.querySelector(`.tab-buttons > .tab-button[data-tab="${tabId}"]`).classList.add('active');
  document.getElementById(tabId).classList.add('active');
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

// 获取当前操作系统平台
function getPlatform() {
  // 尝试从 Node.js 的 process.platform 获取平台信息
  try {
    if (typeof process !== 'undefined' && process.platform) {
      return process.platform;
    }
  } catch (e) {
    // 忽略错误
  }

  // 如果 process 未定义，使用浏览器 API
  const userAgent = window.navigator.platform.toLowerCase();
  if (userAgent.includes('win')) return 'win32';
  if (userAgent.includes('mac')) return 'darwin';
  return 'linux';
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

function setBusy(button, busy) {
  if (!button) return;
  button.classList.toggle('is-busy', !!busy);
  button.disabled = !!busy;
}

function runBusy(button, task) {
  const buttons = (Array.isArray(button) ? button : [button]).filter(Boolean);
  buttons.forEach(btn => setBusy(btn, true));
  // 等两帧再执行 task，让 is-busy 转圈先画上
  return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    .then(task)
    .finally(() => buttons.forEach(btn => setBusy(btn, false)));
}

// unzipper 异步解压 APKS/APKM/XAPK；APK 内条目读取仍用 AdmZip
async function extractZipArchive(archivePath, destDir) {
  const absoluteDest = path.resolve(destDir);
  await fsp.mkdir(absoluteDest, {recursive: true});
  const directory = await unzipper.Open.file(archivePath);
  await directory.extract({path: absoluteDest, concurrency: 4});
  return absoluteDest;
}

// 导出所有函数
module.exports = {
  initDarkMode,
  teardownDarkMode,
  applyDarkMode,
  initTabs,
  showLoading,
  removeLoading,
  showError,
  showToast,
  escapeHtml,
  pathExists,
  collectFiles,
  collectApkFiles,
  formatHash,
  isHexDigest,
  switchToTab,
  parsePathsFromShellConfig,
  collectPathsFromShellConfigs,
  loadEnvPath,
  getPlatform,
  getTempDir,
  setBusy,
  runBusy,
  extractZipArchive
};