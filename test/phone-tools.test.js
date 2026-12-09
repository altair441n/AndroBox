const {describe, it} = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fsp = require('fs').promises;
const os = require('os');
const {
  buildScreenRecordArgs,
  explainScreenRecordError,
  didHitRecordTimeLimit,
  pickScreenshotSavePath,
  saveScreenshotPng,
  saveScreenRecord,
  SCREEN_RECORD_BIT_RATE,
  SCREEN_RECORD_TIME_LIMIT_SEC
} = require('../src/script/phone-tools');
const {clearAuthorizedPaths, isAuthorizedPath} = require('../src/script/path-guard');

describe('screen record command', () => {
  it('uses Android Studio defaults and the 180 second cap', () => {
    assert.deepEqual(buildScreenRecordArgs('/data/local/tmp/androbox_record.mp4'), [
      'screenrecord',
      '--bit-rate', SCREEN_RECORD_BIT_RATE,
      '--time-limit', String(SCREEN_RECORD_TIME_LIMIT_SEC),
      '/data/local/tmp/androbox_record.mp4'
    ]);
    assert.equal(SCREEN_RECORD_BIT_RATE, '4000000');
    assert.equal(SCREEN_RECORD_TIME_LIMIT_SEC, 180);
  });

  it('maps screenrecord failures to Chinese reasons', () => {
    assert.equal(explainScreenRecordError('screenrecord: inaccessible or not found'), '当前系统不支持录屏');
    assert.equal(explainScreenRecordError('Unable to create virtual display'), '当前页面可能开启了防截屏');
    assert.equal(explainScreenRecordError(''), '录屏失败');
  });

  it('only flags time limit when recording stopped near 3 minutes without user stop', () => {
    assert.equal(didHitRecordTimeLimit(true, 180000), false);
    assert.equal(didHitRecordTimeLimit(false, 10000), false);
    assert.equal(didHitRecordTimeLimit(false, 174999), false);
    assert.equal(didHitRecordTimeLimit(false, 175000), true);
    assert.equal(didHitRecordTimeLimit(false, 180500), true);
  });

  it('refuses to copy a file that is not the current recording', async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'androbox-record-'));
    const source = path.join(dir, 'other.mp4');
    const dest = path.join(dir, 'out.mp4');
    await fsp.writeFile(source, 'nope');
    await assert.rejects(() => saveScreenRecord(source, dest), /没有可保存的录屏/);
    await assert.equal(await fsp.access(dest).then(() => true, () => false), false);
    await fsp.rm(dir, {recursive: true, force: true});
  });

  it('only writes screenshots to paths returned by save dialog and consumes the grant', async () => {
    clearAuthorizedPaths();
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'androbox-shot-'));
    const arbitrary = path.join(dir, 'arbitrary.png');
    const pickedRaw = path.join(dir, 'picked');
    const expected = `${pickedRaw}.png`;
    const pngBase64 = Buffer.from('fake-png').toString('base64');
    const prevUtools = global.utools;

    try {
      await assert.rejects(() => saveScreenshotPng(pngBase64, arbitrary), /保存路径未经用户选择/);
      await assert.rejects(() => saveScreenshotPng(pngBase64, '/'), /不允许操作根目录/);

      global.utools = {
        showSaveDialog: () => pickedRaw
      };
      const chosen = pickScreenshotSavePath();
      assert.equal(chosen, path.resolve(expected));

      const saved = await saveScreenshotPng(pngBase64, chosen);
      assert.equal(saved, path.resolve(expected));
      assert.equal(await fsp.readFile(saved, 'utf8'), 'fake-png');
      assert.equal(isAuthorizedPath('saved-file', saved), true);

      // 一次保存后收回写入授权，防止重复写入
      await assert.rejects(() => saveScreenshotPng(pngBase64, chosen), /保存路径未经用户选择/);
    } finally {
      global.utools = prevUtools;
      clearAuthorizedPaths();
      await fsp.rm(dir, {recursive: true, force: true});
    }
  });
});
