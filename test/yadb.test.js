const {describe, it} = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const {
  buildYadbShellLine,
  yadbDownloadUrls,
  requestBuffer,
  downloadVerifiedYadb,
  YADB_DOWNLOAD_URL,
  YADB_RELEASES,
  YADB_SHA256,
  YADB_VERSION,
  knownRelease,
  versionFromDownloadUrl
} = require('../src/script/yadb');

function httpFetchForTest(url, options = {}) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`HTTP ${res.statusCode}`));
        return;
      }
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    });
    if (options.signal) {
      options.signal.addEventListener('abort', () => {
        req.destroy(new Error('下载已取消'));
        reject(new Error('下载已取消'));
      }, {once: true});
    }
    req.on('error', reject);
  });
}

function startTestServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const {port} = server.address();
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise(done => {
          server.closeAllConnections();
          server.close(done);
        })
      });
    });
  });
}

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

  it('rejects non-HTTPS download URLs', async () => {
    await assert.rejects(
      () => requestBuffer('http://github.com/ysbing/YADB/releases/download/v1.1.3/yadb'),
      /仅支持 HTTPS/
    );
  });

  it('races download sources and picks the first valid SHA-256 payload', async () => {
    const payload = Buffer.from('valid-yadb-binary');
    const sha256 = crypto.createHash('sha256').update(payload).digest('hex');
    const server = await startTestServer((req, res) => {
      if (req.url === '/slow') {
        // Stalls until aborted by race winner
        return;
      }
      if (req.url === '/tampered') {
        res.writeHead(200);
        res.end('tampered-bytes');
        return;
      }
      if (req.url === '/fast') {
        setTimeout(() => {
          res.writeHead(200);
          res.end(payload);
        }, 30);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    try {
      const start = Date.now();
      const buf = await downloadVerifiedYadb(
        {version: '1.1.3', sha256},
        [`${server.url}/slow`, `${server.url}/tampered`, `${server.url}/fast`],
        httpFetchForTest
      );
      assert.deepEqual(buf, payload);
      assert.ok(Date.now() - start < 2000, 'should not wait for stalled source');

      await assert.rejects(
        () => downloadVerifiedYadb({version: '1.1.3', sha256}, [`${server.url}/tampered`], httpFetchForTest),
        /SHA-256/
      );
    } finally {
      await server.close();
    }
  });
});
