const {describe, it} = require('node:test');
const assert = require('node:assert/strict');
const {
  parseInstallResult,
  toAdbInstallFlags,
  filterSplitsForDevice,
  splitConfigToken,
  orderBaseFirst
} = require('../src/script/install');

describe('install helpers', () => {
  it('parses install Success/Failure from stderr-style output', () => {
    assert.deepEqual(
      parseInstallResult({stdout: '', stderr: 'Performing Streamed Install\nSuccess\n'}),
      {ok: true, output: 'Performing Streamed Install\nSuccess'}
    );
    assert.equal(
      parseInstallResult({stdout: '', stderr: 'Failure [INSTALL_FAILED_UPDATE_INCOMPATIBLE]'}).ok,
      false
    );
  });

  it('builds install flags and keeps launch package', () => {
    const result = toAdbInstallFlags(['reinstall', 'launch', '-d', '-g']);
    assert.deepEqual(result.flags, ['-r', '-d', '-g']);
    assert.equal(result.launchPackageName, null);

    const prepared = toAdbInstallFlags(['-t']);
    prepared.launchPackageName = 'com.demo';
    assert.deepEqual(prepared.flags, ['-r', '-t']);
    assert.equal(prepared.launchPackageName, 'com.demo');
  });

  it('reads split config tokens', () => {
    assert.equal(splitConfigToken('/tmp/split_config.arm64_v8a.apk'), 'arm64_v8a');
    assert.equal(splitConfigToken('/tmp/config.xxhdpi.apk'), 'xxhdpi');
    assert.equal(splitConfigToken('/tmp/base.apk'), null);
  });

  it('orders base.apk first', () => {
    const ordered = orderBaseFirst([
      '/a/split_config.arm64_v8a.apk',
      '/a/base.apk',
      '/a/split_config.xxhdpi.apk'
    ]);
    assert.equal(ordered[0], '/a/base.apk');
  });

  it('filters abi/density splits for device profile', () => {
    const files = [
      '/pkg/base.apk',
      '/pkg/split_config.arm64_v8a.apk',
      '/pkg/split_config.armeabi_v7a.apk',
      '/pkg/split_config.xxhdpi.apk',
      '/pkg/split_config.hdpi.apk',
      '/pkg/split_config.anydpi.apk'
    ];
    const selected = filterSplitsForDevice(files, {
      abis: ['arm64_v8a', 'armeabi_v7a'],
      density: 'xxhdpi'
    });
    assert.ok(selected.includes('/pkg/base.apk'));
    assert.ok(selected.includes('/pkg/split_config.arm64_v8a.apk'));
    assert.ok(!selected.includes('/pkg/split_config.armeabi_v7a.apk'));
    assert.ok(selected.includes('/pkg/split_config.xxhdpi.apk'));
    assert.ok(!selected.includes('/pkg/split_config.hdpi.apk'));
    assert.ok(selected.includes('/pkg/split_config.anydpi.apk'));
  });
});
