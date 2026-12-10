const {describe, it} = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fsp = require('fs').promises;
const os = require('os');
const AdmZip = require('adm-zip');
const {
  escapeHtml,
  formatHash,
  isHexDigest,
  pathExists,
  collectApkFiles,
  findZipEocd,
  extractZipArchive,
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

  it('rejects zip archives with path traversal entries', async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'androbox-zipslip-'));
    try {
      const archivePath = path.join(dir, 'evil.zip');
      const outDir = path.join(dir, 'out');
      const zip = new AdmZip();
      zip.addFile('safe.txt', Buffer.from('ok'));
      zip.addFile('xx/xx/evil.txt', Buffer.from('bad'));
      const raw = zip.toBuffer();
      const needle = Buffer.from('xx/xx/evil.txt');
      const evil = Buffer.from('../../evil.txt');
      let pos = 0;
      while ((pos = raw.indexOf(needle, pos)) !== -1) {
        evil.copy(raw, pos);
        pos += evil.length;
      }
      await fsp.writeFile(archivePath, raw);

      await assert.rejects(() => extractZipArchive(archivePath, outDir), /非法路径/);
    } finally {
      await fsp.rm(dir, {recursive: true, force: true});
    }
  });

  it('extracts zip archives with long comments (>58 bytes) and supports entry filtering', async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'androbox-comment-'));
    try {
      const archivePath = path.join(dir, 'commented.xapk');
      const outDir = path.join(dir, 'out');
      const zip = new AdmZip();
      zip.addFile('base.apk', Buffer.from('apk-bytes'));
      zip.addFile('Android/obb/com.demo/main.1.com.demo.obb', Buffer.from('obb-bytes'));
      // 注释超过 58 字节且内部夹带伪 EOCD 魔数 50 4b 05 06
      const commentBuf = Buffer.concat([
        Buffer.from('XAPK-META:'),
        Buffer.from([0x50, 0x4b, 0x05, 0x06, 0x00, 0x00]),
        Buffer.from('A'.repeat(200))
      ]);
      zip.addZipComment(commentBuf.toString('latin1'));
      zip.writeZip(archivePath);

      const raw = await fsp.readFile(archivePath);
      const eocd = findZipEocd(raw);
      assert.ok(eocd);
      assert.equal(eocd.commentLength, commentBuf.length);

      await extractZipArchive(archivePath, outDir, {
        filter: entryPath => entryPath.endsWith('.apk')
      });
      assert.equal(await pathExists(path.join(outDir, 'base.apk')), true);
      assert.equal(await pathExists(path.join(outDir, 'Android', 'obb', 'com.demo', 'main.1.com.demo.obb')), false);
    } finally {
      await fsp.rm(dir, {recursive: true, force: true});
    }
  });
});
