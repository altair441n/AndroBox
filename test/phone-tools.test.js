const {describe, it} = require('node:test');
const assert = require('node:assert/strict');
const {
  buildScreenRecordArgs,
  explainScreenRecordError,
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
});
