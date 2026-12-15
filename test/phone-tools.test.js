const {describe, it} = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fsp = require('fs').promises;
const os = require('os');
const {
  buildScreenRecordArgs,
  explainScreenRecordError,
  didHitRecordTimeLimit,
  assertMp4,
  parseShowTouchesValue,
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

  it('parses settings get system show_touches output', () => {
    assert.equal(parseShowTouchesValue('1\n'), true);
    assert.equal(parseShowTouchesValue('0\n'), false);
    assert.equal(parseShowTouchesValue('null\n'), false);
    assert.equal(parseShowTouchesValue(''), false);
  });

  it('validates mp4 files with moov at the head or tail even when larger than 512KB', async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'androbox-mp4-'));
    const makeBox = (type, payloadSize) => {
      const size = 8 + payloadSize;
      const buf = Buffer.alloc(size);
      buf.writeUInt32BE(size, 0);
      buf.write(type, 4, 4, 'ascii');
      return buf;
    };
    const makeLargeBox = (type, payloadSize) => {
      const size = 16 + payloadSize;
      const buf = Buffer.alloc(size);
      buf.writeUInt32BE(1, 0);
      buf.write(type, 4, 4, 'ascii');
      buf.writeBigUInt64BE(BigInt(size), 8);
      return buf;
    };

    try {
      // Android fast-start MP4: ftyp -> moov -> free -> large mdat (> 512KB)
      const fastStartPath = path.join(dir, 'fast-start.mp4');
      await fsp.writeFile(fastStartPath, Buffer.concat([
        makeBox('ftyp', 16),
        makeBox('moov', 64),
        makeBox('free', 32),
        makeBox('mdat', 600 * 1024)
      ]));
      await assertMp4(fastStartPath);

      // Tail-moov MP4 with 64-bit largesize mdat (> 512KB)
      const tailMoovPath = path.join(dir, 'tail-moov.mp4');
      await fsp.writeFile(tailMoovPath, Buffer.concat([
        makeBox('ftyp', 16),
        makeLargeBox('mdat', 600 * 1024),
        makeBox('moov', 64)
      ]));
      await assertMp4(tailMoovPath);

      // Fast-start MP4 with truncated trailing mdat
      const truncatedMdatHeader = Buffer.alloc(8);
      truncatedMdatHeader.writeUInt32BE(2048, 0);
      truncatedMdatHeader.write('mdat', 4, 4, 'ascii');
      const truncatedMdatPath = path.join(dir, 'truncated-mdat.mp4');
      await fsp.writeFile(truncatedMdatPath, Buffer.concat([
        makeBox('ftyp', 16),
        makeBox('moov', 64),
        truncatedMdatHeader,
        Buffer.alloc(128)
      ]));
      await assert.rejects(() => assertMp4(truncatedMdatPath), /录屏文件不完整，请再录一次/);

      // Incomplete MP4: ftyp -> free -> mdat without moov
      const incompletePath = path.join(dir, 'incomplete.mp4');
      await fsp.writeFile(incompletePath, Buffer.concat([
        makeBox('ftyp', 16),
        makeBox('free', 32),
        makeBox('mdat', 64)
      ]));
      await assert.rejects(() => assertMp4(incompletePath), /录屏文件不完整，请再录一次/);

      // Non-MP4 header
      const invalidPath = path.join(dir, 'invalid.mp4');
      await fsp.writeFile(invalidPath, Buffer.alloc(64, 0x41));
      await assert.rejects(() => assertMp4(invalidPath), /录屏文件不完整/);
    } finally {
      await fsp.rm(dir, {recursive: true, force: true});
    }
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
