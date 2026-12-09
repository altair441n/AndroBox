// 统一悬停提示：图标用 data-tip；正文过长用 data-tip + data-tip-select，且仅在被截断时显示。
// 可框选提示双击全选，用系统复制快捷键复制。延迟 500ms。
(function (global) {
const TIP_DELAY = 500;
let bound = false;
let timer = 0;
let hideTimer = 0;
let target = null;
let tip = null;
let pinning = false;

function ensureTip() {
  if (tip) return tip;
  tip = document.createElement('div');
  tip.className = 'app-tip';
  tip.hidden = true;
  tip.addEventListener('mousedown', () => {
    pinning = true;
  });
  tip.addEventListener('dblclick', event => {
    if (!tip.classList.contains('is-select') || !tip.firstChild) return;
    event.preventDefault();
    const range = document.createRange();
    range.selectNodeContents(tip);
    const selected = window.getSelection();
    selected.removeAllRanges();
    selected.addRange(range);
  });
  tip.addEventListener('mouseenter', () => {
    clearTimeout(hideTimer);
  });
  tip.addEventListener('mouseleave', () => {
    if (!pinning && !selectionInTip()) hideTip();
  });
  document.body.appendChild(tip);
  document.addEventListener('mouseup', event => {
    pinning = false;
    if (!tip || tip.hidden || !tip.classList.contains('is-select')) return;
    if (selectionInTip()) return;
    if (hostAt(event.clientX, event.clientY) !== target) hideTip();
  });
  return tip;
}

function selectableTip(host) {
  return Boolean(host && host.hasAttribute('data-tip-select'));
}

function textClipped(node) {
  if (!node || node.clientWidth <= 0) return false;
  return node.scrollWidth > node.clientWidth + 1;
}

function tipNeeded(host) {
  if (!host || !host.getAttribute('data-tip')) return false;
  if (!selectableTip(host)) return true;
  if (textClipped(host)) return true;
  return [...host.querySelectorAll('*')].some(textClipped);
}

function selectionInTip() {
  if (!tip) return false;
  const selected = window.getSelection();
  return Boolean(selected && !selected.isCollapsed && tip.contains(selected.anchorNode));
}

function placeTip(host) {
  const text = host.getAttribute('data-tip') || '';
  if (!text) return;
  const node = ensureTip();
  node.textContent = text;
  node.classList.toggle('is-select', selectableTip(host));
  node.hidden = false;
  const rect = host.getBoundingClientRect();
  const tipRect = node.getBoundingClientRect();
  const left = Math.max(8, Math.min(rect.left, window.innerWidth - tipRect.width - 8));
  let top = rect.bottom + 6;
  if (top + tipRect.height > window.innerHeight - 8) top = Math.max(8, rect.top - tipRect.height - 6);
  node.style.left = `${left}px`;
  node.style.top = `${top}px`;
}

function hideTip() {
  clearTimeout(timer);
  clearTimeout(hideTimer);
  timer = 0;
  hideTimer = 0;
  target = null;
  pinning = false;
  if (tip) tip.hidden = true;
}

function hostAt(x, y) {
  if (tip && !tip.hidden && tip.classList.contains('is-select')) {
    const rect = tip.getBoundingClientRect();
    if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) return target;
  }
  const stack = document.elementsFromPoint(x, y);
  for (const node of stack) {
    if (!node.closest) continue;
    const host = node.closest('[data-tip]');
    if (host) return host;
  }
  const tools = document.querySelectorAll('.file-tool[data-tip]');
  for (const button of tools) {
    const rect = button.getBoundingClientRect();
    if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) return button;
  }
  return null;
}

function refreshTip() {
  if (target && tip && !tip.hidden) placeTip(target);
}

function bindAppTips() {
  if (bound || typeof document === 'undefined') return;
  bound = true;
  document.addEventListener('mousemove', event => {
    const host = hostAt(event.clientX, event.clientY);
    if (host === target) {
      if (host) clearTimeout(hideTimer);
      return;
    }
    if (!host && target && tip && !tip.hidden) {
      if (!tip.classList.contains('is-select')) {
        hideTip();
        return;
      }
      if (pinning || selectionInTip()) return;
      clearTimeout(hideTimer);
      hideTimer = setTimeout(() => {
        if (!pinning && !selectionInTip()) hideTip();
      }, 280);
      return;
    }
    clearTimeout(timer);
    clearTimeout(hideTimer);
    timer = 0;
    hideTimer = 0;
    if (tip) tip.hidden = true;
    target = host;
    if (!tipNeeded(host)) {
      target = null;
      return;
    }
    timer = setTimeout(() => {
      timer = 0;
      if (target === host) placeTip(host);
    }, TIP_DELAY);
  });
}

const api = {
  bindAppTips,
  refreshTip,
  hideTip
};

if (global) global.AndroBoxTip = api;
if (typeof module !== 'undefined' && module.exports) {
  module.exports = api;
}
})(typeof window !== 'undefined' ? window : null);
