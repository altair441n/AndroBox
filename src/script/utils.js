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
  strong.textContent = '错误: ';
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

// 切换签名格式
function toggleSignatureFormat(elementId) {
  const element = document.getElementById(elementId);
  const text = element.textContent;
  if (!isHexDigest(text)) return;
  if (text.includes(':')) {
    // 移除冒号
    element.textContent = text.replace(/:/g, '').toLowerCase();
  } else {
    // 添加冒号
    element.textContent = text.match(/.{1,2}/g).join(':').toUpperCase();
  }
}

// 切换到指定标签页
function switchToTab(tabId) {
  document.querySelectorAll('.tab-buttons > .tab-button').forEach(btn => btn.classList.remove('active'));
  document.querySelectorAll('.tab-container > .tab-content').forEach(content => content.classList.remove('active'));

  document.querySelector(`.tab-buttons > .tab-button[data-tab="${tabId}"]`).classList.add('active');
  document.getElementById(tabId).classList.add('active');
}

// 复制签名
function copySignature(elementId) {
  const element = document.getElementById(elementId);
  const text = element.textContent;

  if (!isHexDigest(text)) {
    showToast('当前没有可复制的签名指纹');
    return;
  }

  utools.copyText(text);
  showToast('已复制到剪贴板');
}

let envPathPromise = null;
let envPathLoaded = false;

// 加载环境变量的 PATH（进程内只跑一次，preload/main 共用）
function loadEnvPath() {
  if (envPathLoaded) return Promise.resolve();
  if (envPathPromise) return envPathPromise;

  envPathPromise = (async () => {
    try {
      const platform = process.platform;
      const separator = platform === 'win32' ? ';' : ':';
      const pathsFromConfig = [];
      const currentPath = process.env.PATH || '';

      if (platform !== 'win32') {
        let configFiles = [];

        if (platform === 'darwin') {
          configFiles = [
            {file: '~/.zshenv', shell: '/bin/zsh'},
            {file: '~/.zshrc', shell: '/bin/zsh'},
            {file: '~/.bash_profile', shell: '/bin/bash'},
            {file: '~/.bashrc', shell: '/bin/bash'},
            {file: '~/.profile', shell: '/bin/bash'}
          ];
        } else {
          configFiles = [
            {file: '~/.bashrc', shell: '/bin/bash'},
            {file: '~/.profile', shell: '/bin/bash'},
            {file: '~/.bash_profile', shell: '/bin/bash'},
            {file: '~/.zshrc', shell: '/bin/zsh'},
            {file: '~/.zshenv', shell: '/bin/zsh'}
          ];
        }

        // 并行 source shell 配置（单次 timeout 1500ms），合并进 process.env.PATH
        const pathResults = await Promise.all(configFiles.map(async config => {
          try {
            const {stdout} = await execFileAsync(config.shell, ['-lc', `source ${config.file} 2>/dev/null && echo $PATH`], {
              timeout: 1500,
              encoding: 'utf8'
            });
            const envPath = String(stdout || '').trim();
            if (envPath) {
              console.log(`从 ${config.file} 获取到 PATH`);
              return envPath;
            }
          } catch (e) {
            // 忽略错误，继续尝试下一个配置文件
          }
          return '';
        }));
        pathResults.filter(Boolean).forEach(envPath => pathsFromConfig.push(envPath));

        if (pathsFromConfig.length === 0) {
          console.log('未能从任何配置文件获取 PATH，将使用当前环境变量');
        }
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
  toggleSignatureFormat,
  switchToTab,
  copySignature,
  loadEnvPath,
  getPlatform,
  getTempDir,
  setBusy,
  runBusy,
  extractZipArchive
};