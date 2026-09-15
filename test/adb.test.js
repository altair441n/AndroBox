const {describe, it} = require('node:test');
const assert = require('node:assert/strict');
const {formatAdbError, compactAdbText, withDevice} = require('../src/script/adb');

describe('adb helpers', () => {
  it('compacts whitespace', () => {
    assert.equal(compactAdbText(' a\n b\t '), 'a b');
  });

  it('maps common adb errors to Chinese reasons', () => {
    assert.match(formatAdbError('connection refused'), /连接被拒绝/);
    assert.match(formatAdbError('failed to authenticate'), /未授权/);
    assert.match(formatAdbError('no devices/emulators found'), /没有已连接的设备/);
    assert.match(formatAdbError('more than one device'), /多台设备/);
  });

  it('falls back to raw text or default message', () => {
    assert.equal(formatAdbError('weird failure xyz'), 'weird failure xyz');
    assert.equal(formatAdbError('', '自定义失败'), '自定义失败');
  });

  it('prefixes device id in withDevice', () => {
    assert.deepEqual(withDevice('ABC', ['shell', 'ls']), ['-s', 'ABC', 'shell', 'ls']);
    assert.deepEqual(withDevice(null, ['devices']), ['devices']);
  });
});
