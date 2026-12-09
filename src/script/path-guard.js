const path = require('path');

const authorizedByScope = new Map();

function getPluginTempDir() {
  try {
    if (typeof utools !== 'undefined' && typeof utools.getPluginTempPath === 'function') {
      const dir = String(utools.getPluginTempPath() || '').trim();
      if (dir) return path.resolve(dir);
    }
  } catch (error) {
    // 忽略宿主临时目录读取异常
  }
  return null;
}

function isAbsoluteLocalPath(rawPath) {
  const value = String(rawPath || '').trim();
  if (!value) return false;
  return path.isAbsolute(value)
    || /^[A-Za-z]:[\\/]/.test(value)
    || /^\\\\[^\\]+\\[^\\]+/.test(value);
}

function isRootPath(rawPath) {
  const value = String(rawPath || '').trim();
  if (!value) return true;
  if (/^\/+$/.test(value)) return true;
  if (/^[A-Za-z]:[\\/]*$/.test(value)) return true;
  if (/^\\\\[^\\]+\\[^\\]+[\\/]*$/.test(value)) return true;
  const resolved = path.resolve(value);
  return path.parse(resolved).root === resolved;
}

function normalizeLocalPath(rawPath) {
  if (typeof rawPath !== 'string') {
    throw new Error('路径无效');
  }
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.includes('\0')) {
    throw new Error('路径无效');
  }
  if (!isAbsoluteLocalPath(trimmed)) {
    throw new Error('路径必须为绝对路径');
  }
  if (isRootPath(trimmed)) {
    throw new Error('不允许操作根目录');
  }
  return path.resolve(trimmed);
}

function comparablePath(targetPath) {
  const resolved = path.resolve(targetPath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isInsideDir(targetPath, baseDir) {
  if (!targetPath || !baseDir) return false;
  const target = comparablePath(targetPath);
  const base = comparablePath(baseDir);
  const rel = path.relative(base, target);
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function isInPluginTempDir(targetPath) {
  const pluginTemp = getPluginTempDir();
  if (!pluginTemp) return false;
  return isInsideDir(targetPath, pluginTemp);
}

function scopeSet(scope, create = false) {
  let set = authorizedByScope.get(scope);
  if (!set && create) {
    set = new Set();
    authorizedByScope.set(scope, set);
  }
  return set || null;
}

function authorizePath(scope, rawPath) {
  const resolved = normalizeLocalPath(rawPath);
  scopeSet(scope, true).add(comparablePath(resolved));
  return resolved;
}

function authorizePaths(scope, rawPaths) {
  const authorized = [];
  (Array.isArray(rawPaths) ? rawPaths : []).forEach(item => {
    try {
      authorized.push(authorizePath(scope, item));
    } catch (error) {
      // 跳过无效路径或根目录
    }
  });
  return authorized;
}

function replaceAuthorizedPaths(scope, rawPaths) {
  authorizedByScope.delete(scope);
  return authorizePaths(scope, rawPaths);
}

function isAuthorizedPath(scope, rawPath, options = {}) {
  let resolved;
  try {
    resolved = normalizeLocalPath(rawPath);
  } catch (error) {
    return false;
  }
  const set = scopeSet(scope, false);
  if (set && set.has(comparablePath(resolved))) return true;
  if (options.allowPluginTempDir !== false && isInPluginTempDir(resolved)) return true;
  return false;
}

function assertAuthorizedPath(scope, rawPath, options = {}) {
  const resolved = normalizeLocalPath(rawPath);
  const key = comparablePath(resolved);
  const set = scopeSet(scope, false);
  if (set && set.has(key)) {
    if (options.consume) set.delete(key);
    return resolved;
  }
  if (options.allowPluginTempDir !== false && isInPluginTempDir(resolved)) {
    return resolved;
  }
  throw new Error(options.message || '路径未经用户选择或不在允许范围内');
}

function consumeAuthorizedPaths(scope, rawPaths, options = {}) {
  const list = Array.isArray(rawPaths) ? rawPaths : [];
  const validated = list.map(item =>
    assertAuthorizedPath(scope, item, {
      allowPluginTempDir: options.allowPluginTempDir,
      message: options.message
    })
  );
  const set = scopeSet(scope, false);
  if (set) {
    validated.forEach(item => set.delete(comparablePath(item)));
  }
  return validated;
}

function clearAuthorizedPaths(scope) {
  if (scope) authorizedByScope.delete(scope);
  else authorizedByScope.clear();
}

module.exports = {
  getPluginTempDir,
  isAbsoluteLocalPath,
  isRootPath,
  normalizeLocalPath,
  isInsideDir,
  isInPluginTempDir,
  authorizePath,
  authorizePaths,
  replaceAuthorizedPaths,
  isAuthorizedPath,
  assertAuthorizedPath,
  consumeAuthorizedPaths,
  clearAuthorizedPaths
};
