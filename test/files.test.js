const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {describe, it} = require('node:test');
const assert = require('node:assert/strict');
const {replaceAuthorizedPaths} = require('../src/script/path-guard');
const {
  normalizeRemotePath,
  parentRemotePath,
  joinRemotePath,
  breadcrumbParts,
  buildListScript,
  parseFileList,
  formatEntrySize,
  deviceLabels,
  refreshTargetPaths,
  planUploadNames,
  uploadConflictMessage,
  uploadConflictAction,
  planDownloadName,
  planDownloadNames,
  downloadConflictMessage,
  pruneNestedEntries,
  pullDestination,
  buildJunkCleanupScript,
  rememberFileList,
  getCachedFileList,
  invalidateFileListCache,
  removeRemoteEntry,
  removeRemoteEntries,
  inspectDownloadTargets,
  downloadRemoteEntries,
  ensureRemoteDir,
  uploadToPhoneDownload,
  PHONE_DOWNLOAD_DIR
} = require('../src/script/files');

describe('remote paths', () => {
  it('normalizes, joins, and walks parents', () => {
    assert.equal(normalizeRemotePath('/sdcard/foo/../bar//'), '/sdcard/bar');
    assert.equal(normalizeRemotePath('sdcard'), '/sdcard');
    assert.equal(parentRemotePath('/sdcard/Download'), '/sdcard');
    assert.equal(parentRemotePath('/'), '/');
    assert.equal(joinRemotePath('/sdcard', 'a b.txt'), '/sdcard/a b.txt');
    assert.equal(joinRemotePath('/', 'sdcard'), '/sdcard');
    assert.throws(() => joinRemotePath('/sdcard', '..'), /非法文件名/);
    assert.throws(() => joinRemotePath('/sdcard', 'a/b'), /非法文件名/);
  });

  it('builds breadcrumb parts', () => {
    assert.deepEqual(breadcrumbParts('/sdcard/Download'), [
      {name: '/', path: '/'},
      {name: 'sdcard', path: '/sdcard'},
      {name: 'Download', path: '/sdcard/Download'}
    ]);
    assert.deepEqual(breadcrumbParts('/'), [{name: '/', path: '/'}]);
  });

  it('keeps the list script on one shell line and quotes names', () => {
    const script = buildListScript("/sdcard/a'b");
    assert.equal(script.includes('\n'), false);
    assert.equal(script.includes("/sdcard/a'b"), false);
    assert.equal(script.includes("'/sdcard/a'\\''b'"), true);
    assert.equal(script.includes('__ERR__'), true);
    assert.equal(script.includes('ls -la'), true);
    assert.equal(script.includes('stat '), false);
  });
});

describe('file list parsing', () => {
  it('parses kinds, skips junk, and sorts directories first', () => {
    const entries = parseFileList([
      'file\t10\tfile10.txt',
      'dir\t-\tDownload',
      'file\t2\tfile2.txt',
      'link\t-\ttmp',
      'dir\t-\t.',
      'dir\t-\t..',
      '__ERR__无法打开该目录',
      'not a row'
    ].join('\r\n'));
    assert.deepEqual(entries.map(entry => entry.name), ['Download', 'file2.txt', 'file10.txt', 'tmp']);
    assert.equal(entries[0].kind, 'dir');
    assert.equal(entries[0].size, null);
    assert.equal(entries[1].kind, 'file');
    assert.equal(entries[1].size, 2);
    assert.equal(entries[3].kind, 'link');
  });

  it('keeps names that contain tabs', () => {
    const entries = parseFileList('file\t8\ta\tb.txt');
    assert.equal(entries.length, 1);
    assert.equal(entries[0].name, 'a\tb.txt');
    assert.equal(entries[0].size, 8);
  });

  it('parses one ls -la listing', () => {
    const entries = parseFileList([
      'total 8',
      'drwxrwx--x 4 u0_a192 ext_data_rw 3452 2024-08-01 09:15 .',
      'drwxrwx--x 10 root root 4096 2024-08-01 09:00 ..',
      'drwxrwx--x 2 u0_a192 ext_data_rw 3452 2024-08-01 09:15 Download',
      '-rw-rw---- 1 u0_a192 ext_data_rw 18 2024-08-01 09:15 my file.txt',
      '-rw-rw---- 1 u0_a192 ext_data_rw 2 2024-08-01 09:15 file2.txt',
      '-rw-rw---- 1 u0_a192 ext_data_rw 10 2024-08-01 09:15 file10.txt',
      "lrwxrwxrwx 1 root root 21 1970-01-01 08:00 'tmp link' -> /data/local/tmp",
      'drwxr-xr-x 2 root root 4096 Jan  2  2024 Docs'
    ].join('\n'));
    assert.deepEqual(entries.map(entry => `${entry.kind}:${entry.name}`), [
      'dir:Docs',
      'dir:Download',
      'file:file2.txt',
      'file:file10.txt',
      'file:my file.txt',
      'link:tmp link'
    ]);
    assert.equal(entries.find(entry => entry.name === 'my file.txt').size, 18);
    const download = entries.find(entry => entry.name === 'Download');
    assert.equal(download.size, 3452);
    assert.equal(download.mode, 'drwxrwx--x');
    assert.equal(download.date, '2024-08-01 09:15');
  });

  it('formats sizes', () => {
    assert.equal(formatEntrySize(0), '0 B');
    assert.equal(formatEntrySize(1024), '1 KB');
    assert.equal(formatEntrySize(1536), '1.5 KB');
    assert.equal(formatEntrySize(null), '');
  });
});

describe('device tabs', () => {
  it('disambiguates devices that share a name', () => {
    const labels = deviceLabels([
      {id: 'usb-1', deviceName: 'Pixel', model: 'Pixel', connectionKind: 'USB'},
      {id: 'usb-2', deviceName: 'Pixel', model: 'Pixel', connectionKind: 'USB'},
      {id: '10.0.0.8:5555', deviceName: 'Pad', model: 'Pad', connectionKind: 'ADB Wi-Fi'}
    ]);
    assert.deepEqual(labels.map(device => device.label), [
      'Pixel · USB · usb-1',
      'Pixel · USB · usb-2',
      'Pad'
    ]);
  });

  it('reuses a directory listing until that path is invalidated', () => {
    rememberFileList('device-a', '/sdcard/Download', [{name: 'a.txt', kind: 'file', size: 1}]);
    rememberFileList('device-b', '/sdcard/Download', [{name: 'b.txt', kind: 'file', size: 2}]);
    assert.equal(getCachedFileList('device-a', '/sdcard/Download').entries[0].name, 'a.txt');
    assert.equal(getCachedFileList('device-a', '/sdcard'), null);
    rememberFileList('device-a', '/sdcard/Download/inner', [{name: 'c.txt', kind: 'file', size: 3}]);
    invalidateFileListCache('device-a', '/sdcard/Download');
    assert.equal(getCachedFileList('device-a', '/sdcard/Download'), null);
    assert.equal(getCachedFileList('device-a', '/sdcard/Download/inner'), null);
    assert.equal(getCachedFileList('device-b', '/sdcard/Download').entries[0].name, 'b.txt');
    rememberFileList('device-b', '/sdcard', [{name: 'Download', kind: 'dir', size: 0}]);
    rememberFileList('device-a', '/sdcard/Music', [{name: 'song.mp3', kind: 'file', size: 4}]);
    rememberFileList('device-a', '/sdcard/Music/Album', [{name: 'track.mp3', kind: 'file', size: 5}]);
    invalidateFileListCache('device-a', '/sdcard/Music', {shallow: true});
    assert.equal(getCachedFileList('device-a', '/sdcard/Music'), null);
    assert.equal(getCachedFileList('device-a', '/sdcard/Music/Album').entries[0].name, 'track.mp3');
    invalidateFileListCache('device-b', '/sdcard/Download', {parent: true});
    assert.equal(getCachedFileList('device-b', '/sdcard/Download'), null);
    assert.equal(getCachedFileList('device-b', '/sdcard'), null);
  });

  it('refreshes the selected branch, or the whole tree when nothing is selected', () => {
    const expanded = ['/sdcard/Download', '/sdcard/Music', '/sdcard/Download/Camera'];
    assert.deepEqual(
      refreshTargetPaths(null, expanded),
      ['/sdcard', '/sdcard/Download', '/sdcard/Music', '/sdcard/Download/Camera']
    );
    assert.deepEqual(
      refreshTargetPaths({
        entry: {kind: 'file', name: 'a.txt'},
        parent: '/sdcard/Download',
        remotePath: '/sdcard/Download/a.txt'
      }, expanded),
      ['/sdcard/Download', '/sdcard/Download/Camera']
    );
    assert.deepEqual(
      refreshTargetPaths({
        entry: {kind: 'dir', name: 'Download'},
        parent: '/sdcard',
        remotePath: '/sdcard/Download'
      }, expanded),
      ['/sdcard/Download', '/sdcard/Download/Camera']
    );
  });

  it('keeps a conflicting upload under a copy name', () => {
    const items = [
      {localPath: '/tmp/a.txt', name: 'a.txt'},
      {localPath: '/tmp/Photos', name: 'Photos'},
      {localPath: '/tmp/b.txt', name: 'b.txt'}
    ];
    assert.deepEqual(
      planUploadNames(items, ['a.txt', 'a 副本.txt', 'Photos'], 'copy').map(item => item.remoteName),
      ['a 副本 2.txt', 'Photos 副本', 'b.txt']
    );
    assert.deepEqual(
      planUploadNames(items, ['a.txt', 'Photos'], 'replace').map(item => item.remoteName),
      ['a.txt', 'Photos', 'b.txt']
    );
    assert.equal(
      uploadConflictMessage([{name: 'a.txt', copyName: 'a 副本.txt'}]),
      '「a.txt」已存在。将覆盖原内容，副本将保存为「a 副本.txt」。'
    );
    assert.equal(
      uploadConflictMessage([{name: 'Photos', copyName: 'Photos 副本', directory: true}]),
      '「Photos」已存在。将覆盖其中的同名文件，手机上多出的文件会保留。副本将保存为「Photos 副本」。'
    );
    assert.equal(uploadConflictAction(), '覆盖');
    assert.equal(uploadConflictAction([
      {name: 'a.txt'},
      {name: 'Photos', directory: true}
    ]), '覆盖');
    assert.equal(
      buildJunkCleanupScript('/sdcard/Photos'),
      `find '/sdcard/Photos' -type f \\( -name .DS_Store -o -name Thumbs.db \\) -exec rm -f {} \\;`
    );
    assert.equal(buildJunkCleanupScript('/data'), '');
    assert.equal(planDownloadName('Photos', ['Photos', 'Photos 副本'], 'copy'), 'Photos 副本 2');
    assert.equal(planDownloadName('a.txt', ['a.txt'], 'replace'), 'a.txt');
    assert.equal(planDownloadName('b.txt', ['a.txt'], 'replace'), 'b.txt');
    assert.equal(
      downloadConflictMessage({name: 'Photos', copyName: 'Photos 副本', directory: true}),
      '「Photos」已存在。将覆盖其中的同名文件，电脑上多出的文件会保留。副本将保存为「Photos 副本」。'
    );
    assert.equal(
      downloadConflictMessage({name: 'a.txt', copyName: 'a 副本.txt'}),
      '「a.txt」已存在。将覆盖原内容，副本将保存为「a 副本.txt」。'
    );
    assert.equal(pullDestination('/sdcard/Photos', '/tmp/Photos'), '/tmp');
    assert.equal(pullDestination('/sdcard/Photos', '/tmp/Photos 副本'), '/tmp/Photos 副本');
  });

  it('refuses to delete the storage root or create dirs outside /sdcard', async () => {
    await assert.rejects(() => removeRemoteEntry('device-a', '/sdcard'), /只能删除 \/sdcard 下的条目/);
    await assert.rejects(() => removeRemoteEntry('device-a', '/'), /只能删除 \/sdcard 下的条目/);
    await assert.rejects(() => removeRemoteEntries('device-a', []), /没有可删除的条目/);
    await assert.rejects(() => removeRemoteEntries('device-a', ['/sdcard/a.txt', '/sdcard']), /只能删除 \/sdcard 下的条目/);
    await assert.rejects(() => ensureRemoteDir('device-a', '/data/local/tmp'), /只能在 \/sdcard 下创建目录/);
    await assert.rejects(() => ensureRemoteDir('device-a', '/'), /只能在 \/sdcard 下创建目录/);
    await assert.rejects(() => uploadToPhoneDownload([]), /没有可上传的文件/);
    assert.equal(PHONE_DOWNLOAD_DIR, '/sdcard/Download');
  });
});

describe('multi-select helpers', () => {
  it('prunes nested paths without dropping sibling prefixes', () => {
    const entries = [
      {remotePath: '/sdcard/Download'},
      {remotePath: '/sdcard/Download/a.txt'},
      {remotePath: '/sdcard/Download/sub/b.txt'},
      {remotePath: '/sdcard/Download2/c.txt'},
      {remotePath: '/sdcard/Download'}
    ];
    assert.deepEqual(
      pruneNestedEntries(entries).map(item => item.remotePath),
      ['/sdcard/Download', '/sdcard/Download2/c.txt']
    );
  });

  it('plans batch download names and disambiguates same-name items from different folders', () => {
    const entries = [
      {remotePath: '/sdcard/A/log.txt', entry: {name: 'log.txt', kind: 'file'}},
      {remotePath: '/sdcard/B/log.txt', entry: {name: 'log.txt', kind: 'file'}},
      {remotePath: '/sdcard/Photos', entry: {name: 'Photos', kind: 'dir'}}
    ];
    assert.deepEqual(
      planDownloadNames(entries, ['log.txt', 'Photos'], 'copy').map(item => item.localName),
      ['log 副本.txt', 'log 副本 2.txt', 'Photos 副本']
    );
    assert.deepEqual(
      planDownloadNames(entries, ['log.txt', 'Photos'], 'replace').map(item => item.localName),
      ['log.txt', 'log 副本.txt', 'Photos']
    );
  });

  it('formats batch download conflict messages for files, folders, and mixed items', () => {
    assert.equal(
      downloadConflictMessage([
        {name: 'a.txt', copyName: 'a 副本.txt', directory: false},
        {name: 'b.txt', copyName: 'b 副本.txt', directory: false}
      ]),
      '有同名项目，将覆盖原内容。副本将「a.txt」保存为「a 副本.txt」，「b.txt」保存为「b 副本.txt」。'
    );
    assert.equal(
      downloadConflictMessage([
        {name: 'A', copyName: 'A 副本', directory: true},
        {name: 'B', copyName: 'B 副本', directory: true}
      ]),
      '有同名文件夹，将覆盖其中的同名文件，电脑上多出的文件会保留。副本将「A」保存为「A 副本」，「B」保存为「B 副本」。'
    );
    assert.equal(
      downloadConflictMessage([
        {name: 'a.txt', copyName: 'a 副本.txt', directory: false},
        {name: 'Photos', copyName: 'Photos 副本', directory: true}
      ]),
      '有同名项目。文件会覆盖原内容，文件夹会覆盖其中的同名文件，电脑上多出的文件会保留。副本将「a.txt」保存为「a 副本.txt」，「Photos」保存为「Photos 副本」。'
    );
  });

  it('computes refresh targets for multiple selected entries', () => {
    const expanded = ['/sdcard/Download', '/sdcard/Download/Camera', '/sdcard/Music'];
    assert.deepEqual(
      refreshTargetPaths([
        {entry: {kind: 'dir', name: 'Download'}, parent: '/sdcard', remotePath: '/sdcard/Download'},
        {entry: {kind: 'file', name: 'song.mp3'}, parent: '/sdcard/Music', remotePath: '/sdcard/Music/song.mp3'}
      ], expanded),
      ['/sdcard/Download', '/sdcard/Download/Camera', '/sdcard/Music']
    );
    assert.deepEqual(
      refreshTargetPaths([], expanded),
      ['/sdcard', '/sdcard/Download', '/sdcard/Download/Camera', '/sdcard/Music']
    );
  });

  it('inspects batch download conflicts against an authorized local directory', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'androbox-files-'));
    try {
      fs.writeFileSync(path.join(tmpDir, 'a.txt'), 'hello');
      fs.mkdirSync(path.join(tmpDir, 'Photos'));
      replaceAuthorizedPaths('file-download-dir', [tmpDir]);
      const result = await inspectDownloadTargets(tmpDir, [
        {remotePath: '/sdcard/a.txt', entry: {name: 'a.txt', kind: 'file'}},
        {remotePath: '/sdcard/b.txt', entry: {name: 'b.txt', kind: 'file'}},
        {remotePath: '/sdcard/Photos', entry: {name: 'Photos', kind: 'dir'}}
      ]);
      assert.equal(result.conflicts.length, 2);
      assert.deepEqual(result.conflicts, [
        {remotePath: '/sdcard/a.txt', name: 'a.txt', copyName: 'a 副本.txt', directory: false},
        {remotePath: '/sdcard/Photos', name: 'Photos', copyName: 'Photos 副本', directory: true}
      ]);
      await assert.rejects(() => downloadRemoteEntries('device-a', tmpDir, []), /没有可下载的文件/);
    } finally {
      fs.rmSync(tmpDir, {recursive: true, force: true});
    }
  });
});
