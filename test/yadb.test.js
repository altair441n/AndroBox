const {describe, it} = require('node:test');
const assert = require('node:assert/strict');
const {buildYadbShellLine} = require('../src/script/yadb');

describe('yadb shell command', () => {
  it('keeps the app_process line when adb is already shell', () => {
    assert.equal(
      buildYadbShellLine(['-readClipboard'], false),
      'app_process -Djava.class.path=/data/local/tmp/yadb /data/local/tmp com.ysbing.yadb.Main -readClipboard'
    );
  });

  it('drops root adbd to the shell user before touching the clipboard', () => {
    const line = buildYadbShellLine(['-writeClipboard', "'a'\\''b'"], true);
    assert.equal(
      line,
      "su 2000 sh -c 'app_process -Djava.class.path=/data/local/tmp/yadb /data/local/tmp com.ysbing.yadb.Main -writeClipboard '\\''a'\\''\\'\\'''\\''b'\\'''"
    );
  });
});
