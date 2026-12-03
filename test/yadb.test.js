const {describe, it} = require('node:test');
const assert = require('node:assert/strict');
const {
  buildYadbShellLine,
  yadbDownloadUrls,
  YADB_DOWNLOAD_URL,
  YADB_RELEASES,
  YADB_SHA256,
  YADB_VERSION,
  knownRelease,
  versionFromDownloadUrl
} = require('../src/script/yadb');

describe('yadb shell command', () => {
  it('keeps the app_process line when adb is already shell', () => {
    assert.equal(
      buildYadbShellLine(['-readClipboard'], false),
      'app_process -Djava.class.path=/data/local/tmp/yadb /data/local/tmp com.ysbing.yadb.Main -readClipboard'
    );
  });

  it('takes the download version from the link, not the last map entry', () => {
    assert.equal(versionFromDownloadUrl('https://github.com/ysbing/YADB/releases/download/v1.1.2/yadb'), '1.1.2');
    assert.equal(versionFromDownloadUrl(YADB_DOWNLOAD_URL), '1.1.3');
    assert.equal(YADB_VERSION, '1.1.3');
    assert.notEqual(YADB_VERSION, YADB_RELEASES[0].version);
    assert.equal(yadbDownloadUrls(YADB_VERSION)[0], YADB_DOWNLOAD_URL);
    assert.equal(knownRelease('f1d12e49c94fd227b900b7cfcf74ca9dcff57dbf4aa3c43591ebe742306b1796').version, '1.1.2');
    assert.equal(knownRelease(YADB_SHA256).version, YADB_VERSION);
    assert.equal(knownRelease('a'.repeat(64)), null);
  });

  it('tries the GitHub release first and the same tag on jsDelivr second', () => {
    assert.deepEqual(yadbDownloadUrls('1.1.3'), [
      'https://github.com/ysbing/YADB/releases/download/v1.1.3/yadb',
      'https://cdn.jsdelivr.net/gh/ysbing/YADB@v1.1.3/yadb'
    ]);
  });

  it('drops root adbd to the shell user before touching the clipboard', () => {
    const line = buildYadbShellLine(['-writeClipboard', "'a'\\''b'"], true);
    assert.equal(
      line,
      "su 2000 sh -c 'app_process -Djava.class.path=/data/local/tmp/yadb /data/local/tmp com.ysbing.yadb.Main -writeClipboard '\\''a'\\''\\'\\'''\\''b'\\'''"
    );
  });
});
