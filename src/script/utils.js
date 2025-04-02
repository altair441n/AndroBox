const process = require('process');
const {execSync} = require('child_process');
const os = require('os');

// 检查是否为深色模式
function initDarkMode() {
  // 使用 Web 原生 API 检测深色模式
  if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
    document.body.classList.add('dark-mode');
  } else {
    document.body.classList.remove('dark-mode');
  }
  
  // 监听系统主题变化
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', e => {
    if (e.matches) {
      document.body.classList.add('dark-mode');
    } else {
      document.body.classList.remove('dark-mode');
    }
  });
}

// 标签页切换
function initTabs() {
  document.querySelectorAll('.tab-button').forEach(button => {
    button.addEventListener('click', () => {
      // 移除所有活动标签
      document.querySelectorAll('.tab-button').forEach(btn => btn.classList.remove('active'));
      document.querySelectorAll('.tab-content').forEach(content => content.classList.remove('active'));
      
      // 激活当前标签
      button.classList.add('active');
      const tabId = button.getAttribute('data-tab');
      document.getElementById(tabId).classList.add('active');
    });
  });
}

// 显示加载提示
function showLoading(container, message = '正在加载...') {
  const loadingDiv = document.createElement('div');
  loadingDiv.id = 'loading';
  loadingDiv.innerHTML = `<div class="loading"></div> ${message}`;
  loadingDiv.className = 'alert alert-warning';
  container.appendChild(loadingDiv);
  return loadingDiv;
}

// 移除加载提示
function removeLoading() {
  const loadingDiv = document.getElementById('loading');
  if (loadingDiv) {
    loadingDiv.remove();
  }
}

// 显示错误信息
function showError(container, message, duration = 3000) {
  const errorDiv = document.createElement('div');
  errorDiv.innerHTML = `<strong>错误:</strong> ${message}`;
  errorDiv.className = 'alert alert-danger';
  container.appendChild(errorDiv);
  
  // 如果 duration 大于 0，则设置自动移除
  if (duration > 0) {
    setTimeout(() => {
      errorDiv.remove();
    }, duration);
  }
  
  return errorDiv;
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
function formatHash(hash) {
  if (!hash || hash === '未知' || hash === '获取失败') return hash;
  // 移除所有冒号
  const cleanHash = hash.replace(/:/g, '');
  // 每两个字符添加一个冒号
  return cleanHash.match(/.{1,2}/g).join(':').toUpperCase();
}

// 切换签名格式
function toggleSignatureFormat(elementId) {
  const element = document.getElementById(elementId);
  const text = element.textContent;
  if (text && text !== '未知' && text !== '获取失败') {
    if (text.includes(':')) {
      // 移除冒号
      element.textContent = text.replace(/:/g, '').toLowerCase();
    } else {
      // 添加冒号
      element.textContent = text.match(/.{1,2}/g).join(':').toUpperCase();
    }
  }
}

// 切换到指定标签页
function switchToTab(tabId) {
  document.querySelectorAll('.tab-button').forEach(btn => btn.classList.remove('active'));
  document.querySelectorAll('.tab-content').forEach(content => content.classList.remove('active'));
  
  document.querySelector(`.tab-button[data-tab="${tabId}"]`).classList.add('active');
  document.getElementById(tabId).classList.add('active');
}

// 复制签名
function copySignature(elementId) {
  const element = document.getElementById(elementId);
  const text = element.textContent;
  
  if (!text || text === '未知' || text === '获取失败') {
    showToast('无效的签名内容');
    return;
  }

  utools.copyText(text);
  showToast('已复制到剪贴板');
}

// 加载环境变量的 PATH
function loadEnvPath() {
  try {
    const platform = process.platform;
    // 根据平台确定 PATH 分隔符
    const separator = platform === 'win32' ? ';' : ':';

    // 存储从各配置文件获取的 PATH
    const pathsFromConfig = [];
    const currentPath = process.env.PATH || '';

    if (platform === 'win32') {
      // Windows 系统 - 不需要额外获取 PATH
    } else {
      // UNIX-like 系统 (macOS 和 Linux)
      // 根据平台选择不同的配置文件集合
      let configFiles = [];

      if (platform === 'darwin') {
        // macOS 系统的配置文件
        configFiles = [
          { file: '~/.zshenv', shell: '/bin/zsh' },
          { file: '~/.zshrc', shell: '/bin/zsh' },
          { file: '~/.bash_profile', shell: '/bin/bash' },
          { file: '~/.bashrc', shell: '/bin/bash' },
          { file: '~/.profile', shell: '/bin/bash' }
        ];
      } else {
        // Linux 或其他 Unix-like 系统的配置文件
        configFiles = [
          { file: '~/.bashrc', shell: '/bin/bash' },
          { file: '~/.profile', shell: '/bin/bash' },
          { file: '~/.bash_profile', shell: '/bin/bash' },
          { file: '~/.zshrc', shell: '/bin/zsh' },
          { file: '~/.zshenv', shell: '/bin/zsh' }
        ];
      }

      // 尝试从所有配置文件获取 PATH (共享逻辑)
      configFiles.forEach(config => {
        try {
          const envPath = execSync(`source ${config.file} 2>/dev/null && echo $PATH`, { shell: config.shell }).toString().trim();
          if (envPath) {
            console.log(`从 ${config.file} 获取到 PATH`);
            pathsFromConfig.push(envPath);
          }
        } catch (e) {
          // 忽略错误，继续尝试下一个配置文件
        }
      });

      // 若没有从任何配置文件获取到 PATH，则给出提示
      if (pathsFromConfig.length === 0) {
        console.log('未能从任何配置文件获取 PATH，将使用当前环境变量');
      }
    }

    // 合并所有获取到的 PATH 和当前 PATH
    let combinedPath = [currentPath, ...pathsFromConfig].join(separator);

    // 去重处理
    const uniquePath = combinedPath
      .split(separator)
      .filter((value, index, self) => value && self.indexOf(value) === index)
      .join(separator);

    process.env.PATH = uniquePath;
    console.log('更新后的 PATH:', process.env.PATH);
  } catch (error) {
    console.error('更新 PATH 环境变量时出错:', error);
  }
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

// 获取临时目录
function getTempDir() {
  try {
    // 优先使用 utools 的临时目录
    return utools.getPath('temp');
  } catch (error) {
    // 如果不可用，则回退到系统临时目录
    return os.tmpdir();
  }
}

// 导出所有函数
module.exports = {
  initDarkMode,
  initTabs,
  showLoading,
  removeLoading,
  showError,
  showToast,
  formatHash,
  toggleSignatureFormat,
  switchToTab,
  copySignature,
  loadEnvPath,
  getPlatform,
  getTempDir
};