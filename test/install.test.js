const {describe, it} = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const os = require('os');
const fsp = require('fs').promises;
const {
  installApk,
  parseInstallResult,
  formatInstallError,
  computeInstallTimeoutMs,
  computeObbPushTimeoutMs,
  toAdbInstallFlags,
  buildInstallArgs,
  filterSplitsForDevice,
  parseSplitMeta,
  splitConfigToken,
  orderBaseFirst,
  isSafePackageName,
  isSafeComponentName,
  parseResolvedComponent,
  isAmStartSuccessful,
  isSafeObbPackageDir,
  collectXapkObbTasks
} = require('../src/script/install');
const {authorizePath, clearAuthorizedPaths} = require('../src/script/path-guard');

describe('install helpers', () => {
  it('parses install Success/Failure from stderr-style output without path false positives', () => {
    assert.deepEqual(
      parseInstallResult({stdout: '', stderr: 'Performing Streamed Install\nSuccess\n'}),
      {ok: true, output: 'Performing Streamed Install\nSuccess'}
    );
    assert.equal(
      parseInstallResult({stdout: '', stderr: 'Failure [INSTALL_FAILED_UPDATE_INCOMPATIBLE]'}).ok,
      false
    );
    // 文件路径包含 Success 且命令报错时不能误判为成功
    const falseSuccess = parseInstallResult({
      error: new Error('Command failed'),
      stdout: '',
      stderr: "adb: failed to stat /tmp/MySuccessApp.apk: No such file or directory"
    });
    assert.equal(falseSuccess.ok, false);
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

  it('reads split config tokens across Play, DFM, hyphenated, and bundletool conventions', () => {
    assert.equal(splitConfigToken('/tmp/split_config.arm64_v8a.apk'), 'arm64_v8a');
    assert.equal(splitConfigToken('/tmp/split_config.arm64-v8a.apk'), 'arm64_v8a');
    assert.equal(splitConfigToken('/tmp/config.xxhdpi.apk'), 'xxhdpi');
    assert.equal(splitConfigToken('/tmp/base.apk'), null);
    assert.equal(splitConfigToken('/tmp/splits/base-master.apk'), null);
    assert.equal(splitConfigToken('/tmp/splits/base-arm64_v8a.apk'), 'arm64_v8a');
    assert.equal(splitConfigToken('/tmp/splits/base-xxhdpi.apk'), 'xxhdpi');
    assert.deepEqual(parseSplitMeta('/tmp/split_feature_camera.config.arm64_v8a.apk'), {
      moduleKey: 'split_feature_camera',
      token: 'arm64_v8a'
    });
    assert.deepEqual(parseSplitMeta('/tmp/splits/feature_camera-xxhdpi.apk'), {
      moduleKey: 'feature_camera',
      token: 'xxhdpi'
    });
  });

  it('orders base.apk, base-master.apk, and explicit base first on POSIX and Windows paths', () => {
    const ordered = orderBaseFirst([
      '/a/split_config.arm64_v8a.apk',
      '/a/base.apk',
      '/a/split_config.xxhdpi.apk'
    ]);
    assert.equal(ordered[0], '/a/base.apk');

    const btOrdered = orderBaseFirst([
      '/a/splits/base-arm64_v8a.apk',
      '/a/splits/base-master.apk'
    ]);
    assert.equal(btOrdered[0], '/a/splits/base-master.apk');

    const explicitOrdered = orderBaseFirst([
      '/a/split_config.arm64_v8a.apk',
      '/a/com.demo.app.apk'
    ], '/a/com.demo.app.apk');
    assert.equal(explicitOrdered[0], '/a/com.demo.app.apk');

    const winOrdered = orderBaseFirst([
      'C:\\temp\\split_config.arm64_v8a.apk',
      'C:\\temp\\base.apk'
    ]);
    assert.equal(winOrdered[0], 'C:\\temp\\base.apk');
  });

  it('validates Android package names and rejects shell injection payloads', () => {
    assert.equal(isSafePackageName('com.example.app_1'), true);
    assert.equal(isSafePackageName('io.demo.v2'), true);
    assert.equal(isSafePackageName('singleword'), false);
    assert.equal(isSafePackageName('com.a; id > /sdcard/pwn'), false);
    assert.equal(isSafePackageName('com.a && rm -rf /'), false);
    assert.equal(isSafePackageName('com.a\nwhoami'), false);
    assert.equal(isSafePackageName(''), false);
  });

  it('rejects unsafe OBB package directory names', () => {
    assert.equal(isSafeObbPackageDir('com.example.game_1'), true);
    assert.equal(isSafeObbPackageDir('..'), false);
    assert.equal(isSafeObbPackageDir('com.a;rm -rf /sdcard'), false);
    assert.equal(isSafeObbPackageDir('com.a/b'), false);
  });

  it('filters abi/density splits for device profile including riscv64/mips exclusion', () => {
    const files = [
      '/pkg/base.apk',
      '/pkg/split_config.arm64_v8a.apk',
      '/pkg/split_config.armeabi_v7a.apk',
      '/pkg/split_config.riscv64.apk',
      '/pkg/split_config.mips64.apk',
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
    assert.ok(!selected.includes('/pkg/split_config.riscv64.apk'));
    assert.ok(!selected.includes('/pkg/split_config.mips64.apk'));
    assert.ok(selected.includes('/pkg/split_config.xxhdpi.apk'));
    assert.ok(!selected.includes('/pkg/split_config.hdpi.apk'));
    assert.ok(selected.includes('/pkg/split_config.anydpi.apk'));
  });

  it('handles bundletool splits/ + standalones/ APKS and standalone-only APKS', () => {
    const btMixed = [
      '/tmp/splits/base-arm64_v8a.apk',
      '/tmp/splits/base-armeabi_v7a.apk',
      '/tmp/splits/base-hdpi.apk',
      '/tmp/splits/base-xxhdpi.apk',
      '/tmp/splits/base-master.apk',
      '/tmp/splits/base-zh.apk',
      '/tmp/standalones/standalone-arm64_v8a_xxhdpi.apk',
      '/tmp/standalones/standalone-armeabi_v7a_hdpi.apk'
    ];
    const selected = filterSplitsForDevice(btMixed, {
      abis: ['arm64_v8a', 'armeabi_v7a'],
      density: 'xxhdpi',
      densityDpi: 480
    });
    assert.equal(selected[0], '/tmp/splits/base-master.apk');
    assert.ok(selected.includes('/tmp/splits/base-arm64_v8a.apk'));
    assert.ok(selected.includes('/tmp/splits/base-xxhdpi.apk'));
    assert.ok(selected.includes('/tmp/splits/base-zh.apk'));
    assert.ok(!selected.some(file => file.includes('/standalones/')));
    assert.ok(!selected.includes('/tmp/splits/base-armeabi_v7a.apk'));
    assert.ok(!selected.includes('/tmp/splits/base-hdpi.apk'));

    const standaloneOnly = [
      '/tmp/standalones/standalone-armeabi_v7a_hdpi.apk',
      '/tmp/standalones/standalone-arm64_v8a_xxhdpi.apk',
      '/tmp/standalones/standalone-x86_64_xhdpi.apk'
    ];
    const pickedStandalone = filterSplitsForDevice(standaloneOnly, {
      abis: ['arm64_v8a', 'armeabi_v7a'],
      density: 'xxhdpi',
      densityDpi: 480
    });
    assert.deepEqual(pickedStandalone, ['/tmp/standalones/standalone-arm64_v8a_xxhdpi.apk']);
  });

  it('preserves dynamic feature module (DFM) ABI and density splits per module', () => {
    const dfmFiles = [
      '/pkg/base.apk',
      '/pkg/split_config.arm64_v8a.apk',
      '/pkg/split_config.armeabi_v7a.apk',
      '/pkg/split_config.xxhdpi.apk',
      '/pkg/split_config.hdpi.apk',
      '/pkg/split_feature_camera.apk',
      '/pkg/split_feature_camera.config.arm64_v8a.apk',
      '/pkg/split_feature_camera.config.armeabi_v7a.apk',
      '/pkg/split_feature_camera.config.xxhdpi.apk',
      '/pkg/split_feature_camera.config.hdpi.apk'
    ];
    const selected = filterSplitsForDevice(dfmFiles, {
      abis: ['arm64_v8a', 'armeabi_v7a'],
      density: 'xxhdpi'
    });
    assert.ok(selected.includes('/pkg/base.apk'));
    assert.ok(selected.includes('/pkg/split_config.arm64_v8a.apk'));
    assert.ok(selected.includes('/pkg/split_config.xxhdpi.apk'));
    assert.ok(selected.includes('/pkg/split_feature_camera.apk'));
    assert.ok(selected.includes('/pkg/split_feature_camera.config.arm64_v8a.apk'));
    assert.ok(selected.includes('/pkg/split_feature_camera.config.xxhdpi.apk'));
    assert.ok(!selected.includes('/pkg/split_feature_camera.config.armeabi_v7a.apk'));
    assert.ok(!selected.includes('/pkg/split_feature_camera.config.hdpi.apk'));
  });

  it('falls back by device ABI preference order and closest DPI', () => {
    const files = [
      '/pkg/base.apk',
      '/pkg/split_config.armeabi.apk',
      '/pkg/split_config.armeabi_v7a.apk',
      '/pkg/split_config.hdpi.apk',
      '/pkg/split_config.xhdpi.apk',
      '/pkg/split_config.xxhdpi.apk'
    ];
    const selected = filterSplitsForDevice(files, {
      abis: ['arm64_v8a', 'armeabi_v7a', 'armeabi'],
      density: 'xxxhdpi',
      densityDpi: 640
    });
    assert.ok(selected.includes('/pkg/split_config.armeabi_v7a.apk'));
    assert.ok(!selected.includes('/pkg/split_config.armeabi.apk'));
    // xxxhdpi 缺失时选最接近的 xxhdpi，而不是字典序第一个 hdpi
    assert.ok(selected.includes('/pkg/split_config.xxhdpi.apk'));
    assert.ok(!selected.includes('/pkg/split_config.hdpi.apk'));
  });

  it('collects XAPK OBB tasks from manifest expansions and case-insensitive directories', async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'androbox-obb-'));
    try {
      const obbSub = path.join(dir, 'android', 'OBB', 'com.demo.game');
      await fsp.mkdir(obbSub, {recursive: true});
      const mainObb = path.join(obbSub, 'main.1.com.demo.game.OBB');
      const rootPatchObb = path.join(dir, 'patch.2.com.demo.game.obb');
      await fsp.writeFile(mainObb, 'main');
      await fsp.writeFile(rootPatchObb, 'patch');

      const manifest = {
        package_name: 'com.demo.game',
        expansions: [
          {
            file: 'patch.2.com.demo.game.obb',
            install_path: 'Android/obb/com.demo.game/patch.2.com.demo.game.obb'
          },
          {
            file: '../escape.obb',
            install_path: 'Android/obb/com.demo.game/escape.obb'
          }
        ]
      };

      const tasks = await collectXapkObbTasks(dir, manifest, 'com.demo.game');
      assert.equal(tasks.length, 2);
      assert.ok(tasks.some(t => t.remotePath === '/sdcard/Android/obb/com.demo.game/patch.2.com.demo.game.obb'));
      assert.ok(tasks.some(t => t.remotePath === '/sdcard/Android/obb/com.demo.game/main.1.com.demo.game.OBB'));
    } finally {
      await fsp.rm(dir, {recursive: true, force: true});
    }
  });

  it('translates common INSTALL_FAILED_* error codes to Chinese while keeping the code', () => {
    const sigErr = formatInstallError('Failure [INSTALL_FAILED_UPDATE_INCOMPATIBLE: Signatures do not match]');
    assert.ok(sigErr.includes('签名与已安装版本不一致'));
    assert.ok(sigErr.includes('INSTALL_FAILED_UPDATE_INCOMPATIBLE'));

    const testOnlyErr = formatInstallError('Failure [INSTALL_FAILED_TEST_ONLY: installPackageLI]');
    assert.ok(testOnlyErr.includes('允许测试包'));
    assert.ok(testOnlyErr.includes('INSTALL_FAILED_TEST_ONLY'));

    const downgradeErr = formatInstallError('Failure [INSTALL_FAILED_VERSION_DOWNGRADE]');
    assert.ok(downgradeErr.includes('允许降级'));

    assert.equal(formatInstallError('adb: device offline'), '设备已离线');
    assert.equal(formatInstallError('Failure [INSTALL_FAILED_CUSTOM_UNKNOWN]'), 'Failure [INSTALL_FAILED_CUSTOM_UNKNOWN]');
  });

  it('scales install and OBB push timeouts by file size within bounds', () => {
    const MB = 1024 * 1024;
    assert.equal(computeInstallTimeoutMs(50 * MB), 180000);
    assert.equal(computeInstallTimeoutMs(450 * MB), 300000);
    assert.equal(computeInstallTimeoutMs(5000 * MB), 600000);

    assert.equal(computeObbPushTimeoutMs(100 * MB), 300000);
    assert.equal(computeObbPushTimeoutMs(400 * MB), 420000);
    assert.equal(computeObbPushTimeoutMs(5000 * MB), 900000);
  });

  it('parses cmd package resolve-activity output and validates am start results', () => {
    const resolved = parseResolvedComponent(
      'priority=0 preferredOrder=0 match=0x108000 specificIndex=-1 isDefault=true\ncom.demo.app/.MainActivity\n',
      'com.demo.app'
    );
    assert.equal(resolved, 'com.demo.app/.MainActivity');
    assert.equal(parseResolvedComponent('No activity found', 'com.demo.app'), null);
    assert.equal(parseResolvedComponent('com.other.app/.MainActivity', 'com.demo.app'), null);
    assert.equal(isSafeComponentName('com.demo.app/.MainActivity; rm -rf /'), false);

    assert.equal(isAmStartSuccessful({error: null, stdout: 'Starting: Intent { cmp=com.demo.app/.MainActivity }\n', stderr: ''}), true);
    assert.equal(
      isAmStartSuccessful({error: null, stdout: 'Warning: Activity not started, its current task has been brought to the front\n', stderr: ''}),
      true
    );
    assert.equal(
      isAmStartSuccessful({error: null, stdout: 'Starting: Intent ...\nError type 3\nError: Activity class {com.demo.app/.MainActivity} does not exist.\n', stderr: ''}),
      false
    );
    assert.equal(
      isAmStartSuccessful({error: null, stdout: '', stderr: 'java.lang.SecurityException: Permission Denial'}),
      false
    );
  });

  it('fails early with a friendly Chinese error when an authorized APK file no longer exists', async () => {
    clearAuthorizedPaths();
    const missingPath = path.join(os.tmpdir(), `androbox-missing-${Date.now()}.apk`);
    try {
      authorizePath('apk-install', missingPath);
      await assert.rejects(() => installApk(missingPath), /文件不存在/);
    } finally {
      clearAuthorizedPaths();
    }
  });
});
