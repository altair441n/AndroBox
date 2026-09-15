const {describe, it} = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fsp = require('fs').promises;
const os = require('os');
const {
  escapeHtml,
  formatHash,
  isHexDigest,
  pathExists,
  collectApkFiles
} = require('../src/script/utils');

describe('utils helpers', () => {
  it('escapes html entities', () => {
    assert.equal(escapeHtml(`<a "b" c'>`), '&lt;a &quot;b&quot; c&#039;&gt;');
  });

  it('detects and formats hex digests', () => {
    assert.equal(isHexDigest('APK 未签名'), false);
    assert.equal(isHexDigest('aabbcc'), true);
    assert.equal(formatHash('aa:bb:cc'), 'AA:BB:CC');
    assert.equal(formatHash('aabbcc'), 'AA:BB:CC');
    assert.equal(formatHash('APK 未签名'), 'APK 未签名');
  });

  it('pathExists and collectApkFiles work on temp dirs', async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'androbox-test-'));
    const nested = path.join(dir, 'sub');
    await fsp.mkdir(nested);
    const apk = path.join(nested, 'base.apk');
    const txt = path.join(dir, 'note.txt');
    await fsp.writeFile(apk, 'apk');
    await fsp.writeFile(txt, 'txt');

    assert.equal(await pathExists(apk), true);
    assert.equal(await pathExists(path.join(dir, 'missing')), false);
    const files = await collectApkFiles(dir);
    assert.deepEqual(files, [apk]);

    await fsp.rm(dir, {recursive: true, force: true});
  });
});
