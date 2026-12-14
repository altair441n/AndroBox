const {describe, it} = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const os = require('os');
const fsp = require('fs').promises;
const {
  isRootPath,
  normalizeLocalPath,
  authorizePath,
  replaceAuthorizedPaths,
  assertAuthorizedPath,
  isAuthorizedPath,
  clearAuthorizedPaths
} = require('../src/script/path-guard');
const {installApk} = require('../src/script/install');
const {analyzeApk} = require('../src/script/analyze');
const {
  uploadToPhoneDownload,
  pickFileDownloadDir,
  inspectDownloadTarget,
  downloadRemoteEntry,
  uploadLocalFilesToDir
} = require('../src/script/files');

describe('path guard', () => {
  it('rejects root paths, relative paths, and NUL bytes', () => {
    assert.equal(isRootPath('/'), true);
    assert.equal(isRootPath('///'), true);
    assert.equal(isRootPath('C:\\'), true);
    assert.equal(isRootPath('D:/'), true);
    assert.equal(isRootPath('\\\\server\\share\\'), true);
    assert.equal(isRootPath('/tmp/app.apk'), false);

    assert.throws(() => normalizeLocalPath('/'), /不允许操作根目录/);
    assert.throws(() => normalizeLocalPath('C:\\'), /不允许操作根目录/);
    assert.throws(() => normalizeLocalPath('relative/app.apk'), /绝对路径/);
    assert.throws(() => normalizeLocalPath('/tmp/a\0b.apk'), /路径无效/);
  });

  it('isolates authorized paths by scope and allows plugin temp dir only', async () => {
    clearAuthorizedPaths();
    const pluginTemp = await fsp.mkdtemp(path.join(os.tmpdir(), 'androbox-ptemp-'));
    const prevUtools = global.utools;
    try {
      const apkPath = path.join(os.tmpdir(), 'demo.apk');
      authorizePath('apk-install', apkPath);

      assert.equal(isAuthorizedPath('apk-install', apkPath), true);
      assert.equal(isAuthorizedPath('apk-analyze', apkPath), false);
      assert.throws(() => assertAuthorizedPath('apk-analyze', apkPath), /未经用户选择/);

      const tempFile = path.join(pluginTemp, 'nested', 'shot.png');
      assert.equal(isAuthorizedPath('save-screenshot', tempFile), false);

      global.utools = {
        getPluginTempPath: () => pluginTemp
      };
      assert.equal(assertAuthorizedPath('save-screenshot', tempFile), path.resolve(tempFile));
      assert.throws(() => assertAuthorizedPath('save-screenshot', pluginTemp), /未经用户选择/);
      assert.throws(() => assertAuthorizedPath('save-screenshot', path.join(pluginTemp, '..', 'outside.png')), /未经用户选择/);
    } finally {
      global.utools = prevUtools;
      clearAuthorizedPaths();
      await fsp.rm(pluginTemp, {recursive: true, force: true});
    }
  });

  it('rejects unauthorized or root paths in installApk, analyzeApk, and file transfer APIs', async () => {
    clearAuthorizedPaths();
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'androbox-guard-'));
    const arbitraryApk = path.join(dir, 'unpicked.apk');
    const arbitraryFile = path.join(dir, 'secret.txt');
    const prevUtools = global.utools;

    try {
      await assert.rejects(() => installApk(arbitraryApk), /未经用户选择/);
      await assert.rejects(() => installApk('/'), /不允许操作根目录/);
      await assert.rejects(() => analyzeApk(arbitraryApk), /未经用户选择/);
      await assert.rejects(() => analyzeApk('/'), /不允许操作根目录/);
      await assert.rejects(() => uploadToPhoneDownload([arbitraryFile]), /未经用户选择/);
      await assert.rejects(() => uploadToPhoneDownload(['/']), /不允许操作根目录/);

      await assert.rejects(() => inspectDownloadTarget(dir, {name: 'a.txt', kind: 'file'}), /未经用户选择/);
      await assert.rejects(() => downloadRemoteEntry('dev', '/sdcard/a.txt', dir, 'a.txt', 'file'), /未经用户选择/);
      await assert.rejects(() => uploadLocalFilesToDir('dev', '/sdcard', [{localPath: arbitraryFile, remoteName: 'a.txt'}]), /未经用户选择/);

      global.utools = {showOpenDialog: () => ['/']};
      assert.throws(() => pickFileDownloadDir(), /不允许保存到根目录/);

      global.utools = {showOpenDialog: () => [dir]};
      assert.equal(pickFileDownloadDir(), path.resolve(dir));
      const inspected = await inspectDownloadTarget(dir, {name: 'fresh.txt', kind: 'file'});
      assert.deepEqual(inspected, {conflict: false, localName: 'fresh.txt'});
      await assert.rejects(() => inspectDownloadTarget(dir, {name: '../escape.txt', kind: 'file'}), /非法文件名/);

      replaceAuthorizedPaths('upload-phone', ['/', arbitraryFile]);
      assert.equal(isAuthorizedPath('upload-phone', '/'), false);
      assert.equal(isAuthorizedPath('upload-phone', arbitraryFile), true);
    } finally {
      global.utools = prevUtools;
      clearAuthorizedPaths();
      await fsp.rm(dir, {recursive: true, force: true});
    }
  });

  it('validates dropped APK files in preload and rejects forged File.path', () => {
    clearAuthorizedPaths();
    const prevWindow = global.window;
    const prevUtools = global.utools;
    const preloadPath = require.resolve('../src/preload.js');
    delete require.cache[preloadPath];

    try {
      const hostPaths = new WeakMap();
      global.window = {};
      global.utools = {
        getPathForFile: (file) => hostPaths.get(file) || ''
      };
      require(preloadPath);
      const {resolveDroppedApkFile} = global.window.services;

      assert.throws(() => resolveDroppedApkFile('install', {path: '/tmp/forged.apk'}), /无效的拖放文件/);

      // 伪造的 File.path 不应绕过宿主路径解析
      const forgedFile = new File([], 'forged.apk');
      Object.defineProperty(forgedFile, 'path', {value: '/tmp/forged.apk'});
      assert.throws(() => resolveDroppedApkFile('install', forgedFile), /无法读取拖放文件路径/);
      assert.equal(isAuthorizedPath('apk-install', '/tmp/forged.apk'), false);

      // 仅信任宿主 getPathForFile 返回的真实路径
      const realFile = new File([], 'demo.apk');
      hostPaths.set(realFile, '/tmp/demo.apk');
      assert.equal(resolveDroppedApkFile('install', realFile), path.resolve('/tmp/demo.apk'));
      assert.equal(isAuthorizedPath('apk-install', '/tmp/demo.apk'), true);
      assert.equal(isAuthorizedPath('apk-analyze', '/tmp/demo.apk'), false);

      const nonApkFile = new File([], 'readme.txt');
      hostPaths.set(nonApkFile, '/tmp/readme.txt');
      assert.throws(() => resolveDroppedApkFile('install', nonApkFile), /仅支持/);
    } finally {
      delete require.cache[preloadPath];
      global.window = prevWindow;
      global.utools = prevUtools;
      clearAuthorizedPaths();
    }
  });

  it('validates adbPath and sanitizes config fields in settings', () => {
    const {validateAdbPath, sanitizeConfig} = require('../src/script/settings');

    assert.equal(validateAdbPath('', 'darwin'), '');
    assert.equal(validateAdbPath('adb', 'darwin'), 'adb');
    assert.equal(validateAdbPath('/opt/homebrew/bin/adb', 'darwin'), '/opt/homebrew/bin/adb');
    assert.equal(validateAdbPath('C:\\Android\\platform-tools\\adb.exe', 'win32'), 'C:\\Android\\platform-tools\\adb.exe');

    assert.throws(() => validateAdbPath('/bin/sh', 'darwin'), /仅允许指定 adb/);
    assert.throws(() => validateAdbPath('C:\\Windows\\System32\\cmd.exe', 'win32'), /仅允许指定 adb\.exe/);
    assert.throws(() => validateAdbPath('relative/adb', 'darwin'), /绝对路径/);
    assert.throws(() => validateAdbPath('/tmp/adb\0evil', 'darwin'), /ADB 路径无效/);

    const clean = sanitizeConfig({
      adbPath: '/usr/local/bin/adb',
      fileHidden: {dev1: 1},
      wirelessDevices: ['192.168.1.2:5555', ''],
      wirelessHints: [{ip: '192.168.1.2'}],
      unknownField: 'should-be-dropped'
    }, 'darwin');
    assert.deepEqual(clean, {
      adbPath: '/usr/local/bin/adb',
      fileHidden: {dev1: true},
      wirelessDevices: ['192.168.1.2:5555'],
      wirelessHints: [{ip: '192.168.1.2'}]
    });
  });
});
