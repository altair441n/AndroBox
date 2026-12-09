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
const {installApk, initDropZone} = require('../src/script/install');
const {analyzeApk} = require('../src/script/analyze');
const {uploadToPhoneDownload} = require('../src/script/files');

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

  it('rejects unauthorized or root paths in installApk, analyzeApk, and uploadToPhoneDownload', async () => {
    clearAuthorizedPaths();
    const arbitraryApk = path.join(os.tmpdir(), 'unpicked.apk');
    const arbitraryFile = path.join(os.tmpdir(), 'secret.txt');

    await assert.rejects(() => installApk(arbitraryApk), /未经用户选择/);
    await assert.rejects(() => installApk('/'), /不允许操作根目录/);
    await assert.rejects(() => analyzeApk(arbitraryApk), /未经用户选择/);
    await assert.rejects(() => analyzeApk('/'), /不允许操作根目录/);
    await assert.rejects(() => uploadToPhoneDownload([arbitraryFile]), /未经用户选择/);
    await assert.rejects(() => uploadToPhoneDownload(['/']), /不允许操作根目录/);

    replaceAuthorizedPaths('upload-phone', ['/', arbitraryFile]);
    assert.equal(isAuthorizedPath('upload-phone', '/'), false);
    assert.equal(isAuthorizedPath('upload-phone', arbitraryFile), true);
    clearAuthorizedPaths();
  });

  it('authorizes dropped APK only on trusted events and isolates drop-zone scopes', () => {
    clearAuthorizedPaths();
    const prevDocument = global.document;
    const prevEvent = global.Event;
    const listeners = new Map();
    const fakeEl = {
      classList: {add() {}, remove() {}},
      addEventListener(type, fn) {
        listeners.set(type, fn);
      }
    };
    class FakeEvent {}

    try {
      global.Event = FakeEvent;
      global.document = {
        getElementById: (id) => (id === 'install-drop-zone' ? fakeEl : null),
        createElement: () => ({className: '', textContent: '', classList: {add() {}, remove() {}}, remove() {}}),
        body: {appendChild() {}}
      };

      let received = null;
      initDropZone('install-drop-zone', filePath => {
        received = filePath;
      });
      const onDrop = listeners.get('drop');
      assert.equal(typeof onDrop, 'function');

      const untrusted = Object.assign(new FakeEvent(), {
        isTrusted: false,
        preventDefault() {},
        stopPropagation() {},
        dataTransfer: {files: [{path: '/tmp/untrusted.apk'}]}
      });
      onDrop(untrusted);
      assert.equal(received, null);
      assert.equal(isAuthorizedPath('apk-install', '/tmp/untrusted.apk'), false);

      const trusted = Object.assign(new FakeEvent(), {
        isTrusted: true,
        preventDefault() {},
        stopPropagation() {},
        dataTransfer: {files: [{path: '/tmp/trusted.apk'}]}
      });
      onDrop(trusted);
      assert.equal(received, path.resolve('/tmp/trusted.apk'));
      assert.equal(isAuthorizedPath('apk-install', '/tmp/trusted.apk'), true);
      assert.equal(isAuthorizedPath('apk-analyze', '/tmp/trusted.apk'), false);
    } finally {
      global.document = prevDocument;
      global.Event = prevEvent;
      clearAuthorizedPaths();
    }
  });
});
