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
  collectApkFiles,
  parsePathsFromShellConfig,
  collectPathsFromShellConfigs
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

  it('parses static PATH entries from shell configs without executing commands', () => {
    const config = [
      '# comment line',
      'export ANDROID_HOME=~/Library/Android/sdk',
      'export PATH="$ANDROID_HOME/platform-tools:/opt/homebrew/bin:$PATH" # trailing comment',
      'export PATH="/custom/tools:$(touch /tmp/should_not_run):$PATH"',
      'path=(/usr/local/bin "$HOME/.local/bin" $path)',
      'export PATH=""',
      'PATH=/'
    ].join('\n');

    const paths = parsePathsFromShellConfig(config, {
      homeDir: '/Users/tester',
      vars: {HOME: '/Users/tester'}
    });

    assert.deepEqual(paths, [
      '/Users/tester/Library/Android/sdk/platform-tools',
      '/opt/homebrew/bin',
      '/custom/tools',
      '/usr/local/bin',
      '/Users/tester/.local/bin'
    ]);
  });

  it('reads shell config files in startup order and shares parsed variables', async () => {
    const fakeHome = await fsp.mkdtemp(path.join(os.tmpdir(), 'androbox-home-'));
    try {
      await fsp.writeFile(path.join(fakeHome, '.zprofile'), 'export ANDROID_SDK_ROOT="$HOME/Android/sdk"\n');
      await fsp.writeFile(path.join(fakeHome, '.zshrc'), 'export PATH="$ANDROID_SDK_ROOT/cmdline-tools/latest/bin:$PATH"\n');

      const paths = await collectPathsFromShellConfigs('darwin', fakeHome);
      assert.ok(paths.includes(path.join(fakeHome, 'Android', 'sdk', 'platform-tools')));
      assert.ok(paths.includes(path.join(fakeHome, 'Android', 'sdk', 'cmdline-tools', 'latest', 'bin')));
    } finally {
      await fsp.rm(fakeHome, {recursive: true, force: true});
    }
  });
});
