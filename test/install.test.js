const {describe, it} = require('node:test');
const assert = require('node:assert/strict');
const {
  parseInstallResult,
  toAdbInstallFlags,
  buildInstallArgs,
  filterSplitsForDevice,
  splitConfigToken,
  orderBaseFirst,
  isSafeObbPackageDir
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

  it('builds install flags, deduplicates them, and preserves them when re-normalized', () => {
    const result = toAdbInstallFlags(['-r', 'reinstall', 'launch', '-d', '-t', '-g', '-d']);
    assert.deepEqual(result.flags, ['-r', '-d', '-t', '-g']);
    assert.equal(result.launchPackageName, null);

    const prepared = toAdbInstallFlags(['-t', '-d', '-g']);
    prepared.launchPackageName = 'com.demo';
    assert.deepEqual(prepared.flags, ['-r', '-t', '-d', '-g']);
    assert.equal(prepared.launchPackageName, 'com.demo');

    // installApkPaths 再次经过 toAdbInstallFlags 时不能把 flags 丢掉
    const normalizedAgain = toAdbInstallFlags(prepared);
    assert.deepEqual(normalizedAgain.flags, ['-r', '-t', '-d', '-g']);
    assert.equal(normalizedAgain.launchPackageName, 'com.demo');

    assert.deepEqual(
      buildInstallArgs(['/tmp/app.apk'], prepared),
      ['install', '-r', '-t', '-d', '-g', '/tmp/app.apk']
    );
    assert.deepEqual(
      buildInstallArgs(['/tmp/base.apk', '/tmp/split_config.arm64_v8a.apk'], prepared),
      ['install-multiple', '-r', '-t', '-d', '-g', '/tmp/base.apk', '/tmp/split_config.arm64_v8a.apk']
    );
  });

  it('reads split config tokens', () => {
    assert.equal(splitConfigToken('/tmp/split_config.arm64_v8a.apk'), 'arm64_v8a');
    assert.equal(splitConfigToken('/tmp/config.xxhdpi.apk'), 'xxhdpi');
    assert.equal(splitConfigToken('/tmp/base.apk'), null);
  });

  it('orders base.apk first on POSIX and Windows paths', () => {
    const ordered = orderBaseFirst([
      '/a/split_config.arm64_v8a.apk',
      '/a/base.apk',
      '/a/split_config.xxhdpi.apk'
    ]);
    assert.equal(ordered[0], '/a/base.apk');

    const winOrdered = orderBaseFirst([
      'C:\\temp\\split_config.arm64_v8a.apk',
      'C:\\temp\\base.apk'
    ]);
    assert.equal(winOrdered[0], 'C:\\temp\\base.apk');
  });

  it('rejects unsafe OBB package directory names', () => {
    assert.equal(isSafeObbPackageDir('com.example.game_1'), true);
    assert.equal(isSafeObbPackageDir('..'), false);
    assert.equal(isSafeObbPackageDir('com.a;rm -rf /sdcard'), false);
    assert.equal(isSafeObbPackageDir('com.a/b'), false);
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
