// 检查是否为深色模式
function initDarkMode() {
  // 使用 Web 原生API检测深色模式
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
  copySignature
}; 