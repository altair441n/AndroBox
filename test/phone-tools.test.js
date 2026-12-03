const {describe, it} = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fsp = require('fs').promises;
const os = require('os');
const {
  buildScreenRecordArgs,
  explainScreenRecordError,
  saveScreenRecord,
  SCREEN_RECORD_BIT_RATE,
  SCREEN_RECORD_TIME_LIMIT_SEC
} = require('../src/script/phone-tools');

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

  it('refuses to copy a file that is not the current recording', async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'androbox-record-'));
    const source = path.join(dir, 'other.mp4');
    const dest = path.join(dir, 'out.mp4');
    await fsp.writeFile(source, 'nope');
    await assert.rejects(() => saveScreenRecord(source, dest), /没有可保存的录屏/);
    await assert.equal(await fsp.access(dest).then(() => true, () => false), false);
    await fsp.rm(dir, {recursive: true, force: true});
  });
});
