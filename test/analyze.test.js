const {describe, it} = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const path = require('path');
const os = require('os');
const fsp = require('fs').promises;
const AdmZip = require('adm-zip');
const {
  getApkInfo,
  getApkSignature,
  findCertificateDer,
  findSigningBlockCertificateDer,
  detectImageMime
} = require('../src/script/analyze');
const {findZipEocd} = require('../src/script/utils');

const TINY_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52
]);
const TINY_WEBP = Buffer.from([
  0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00,
  0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20
]);
const TINY_GIF = Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00\x00;', 'latin1');
const TINY_BMP = Buffer.concat([Buffer.from('BM'), Buffer.alloc(16)]);
const TINY_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);

function derWrap(tag, content) {
  const len = content.length;
  let lenBuf;
  if (len < 0x80) {
    lenBuf = Buffer.from([len]);
  } else if (len < 0x100) {
    lenBuf = Buffer.from([0x81, len]);
  } else {
    lenBuf = Buffer.from([0x82, (len >> 8) & 0xff, len & 0xff]);
  }
  return Buffer.concat([Buffer.from([tag]), lenBuf, content]);
}

function buildFakeX509Der(label) {
  const tbs = derWrap(0x30, Buffer.from(`TBS:${label}`, 'utf8'));
  const alg = derWrap(0x30, Buffer.from([0x06, 0x03, 0x55, 0x04, 0x03]));
  const sig = derWrap(0x03, Buffer.from([0x00, 0xde, 0xad, 0xbe, 0xef]));
  return derWrap(0x30, Buffer.concat([tbs, alg, sig]));
}

function lenPrefixed(buf) {
  const out = Buffer.alloc(4 + buf.length);
  out.writeUInt32LE(buf.length, 0);
  buf.copy(out, 4);
  return out;
}

function buildSignerSchemeValue(certDer) {
  const digests = lenPrefixed(Buffer.alloc(0));
  const certificates = lenPrefixed(lenPrefixed(certDer));
  const signedData = lenPrefixed(Buffer.concat([digests, certificates]));
  const signer = lenPrefixed(signedData);
  return lenPrefixed(signer);
}

// 在合法 ZIP 的中央目录前插入 APK Signing Block，并修正 EOCD 的 centralDirOffset
function injectSigningBlock(zipBuffer, schemePairs, comment = '') {
  const eocd = findZipEocd(zipBuffer);
  assert.ok(eocd, 'input must be a valid zip');
  const cdOffset = eocd.centralDirOffset;

  const pairBufs = schemePairs.map(({id, value}) => {
    const pairSize = BigInt(4 + value.length);
    const header = Buffer.alloc(12);
    header.writeBigUInt64LE(pairSize, 0);
    header.writeUInt32LE(id >>> 0, 8);
    return Buffer.concat([header, value]);
  });
  const pairsPayload = Buffer.concat(pairBufs);
  const blockSize = BigInt(pairsPayload.length + 8 + 16);

  const leadSize = Buffer.alloc(8);
  leadSize.writeBigUInt64LE(blockSize, 0);
  const tailSize = Buffer.alloc(8);
  tailSize.writeBigUInt64LE(blockSize, 0);
  const magic = Buffer.from('APK Sig Block 42');
  const signingBlock = Buffer.concat([leadSize, pairsPayload, tailSize, magic]);

  const beforeCd = zipBuffer.subarray(0, cdOffset);
  const cdAndEocd = Buffer.from(zipBuffer.subarray(cdOffset));
  const newEocd = findZipEocd(cdAndEocd);
  cdAndEocd.writeUInt32LE(cdOffset + signingBlock.length, newEocd.offsetInBuffer + 16);

  if (comment) {
    const commentBuf = Buffer.from(comment, 'latin1');
    const eocdHead = cdAndEocd.subarray(0, newEocd.offsetInBuffer + 20);
    const lenBuf = Buffer.alloc(2);
    lenBuf.writeUInt16LE(commentBuf.length, 0);
    return Buffer.concat([beforeCd, signingBlock, eocdHead, lenBuf, commentBuf]);
  }
  return Buffer.concat([beforeCd, signingBlock, cdAndEocd]);
}

function buildMinimalManifest(packageName, appName, iconRefPath = '') {
  // 简化二进制 XML 构造器，仅用于测试
  const strings = ['manifest', 'application', 'package', packageName, 'label', appName];
  if (iconRefPath) strings.push('icon', iconRefPath);

  const offsets = [];
  const parts = [];
  let cursor = 0;
  for (const s of strings) {
    offsets.push(cursor);
    const u = Buffer.from(s, 'utf8');
    const e = Buffer.concat([Buffer.from([s.length, u.length]), u, Buffer.from([0])]);
    parts.push(e);
    cursor += e.length;
  }
  const offTable = Buffer.alloc(strings.length * 4);
  offsets.forEach((o, i) => offTable.writeUInt32LE(o, i * 4));
  let dataBuf = Buffer.concat(parts);
  if (dataBuf.length % 4) dataBuf = Buffer.concat([dataBuf, Buffer.alloc(4 - (dataBuf.length % 4))]);
  const poolHdr = Buffer.alloc(28);
  poolHdr.writeUInt16LE(0x0001, 0);
  poolHdr.writeUInt16LE(28, 2);
  poolHdr.writeUInt32LE(28 + offTable.length + dataBuf.length, 4);
  poolHdr.writeUInt32LE(strings.length, 8);
  poolHdr.writeUInt32LE(1 << 8, 16);
  poolHdr.writeUInt32LE(28 + offTable.length, 20);
  const pool = Buffer.concat([poolHdr, offTable, dataBuf]);

  const makeEl = (nameIdx, attrs) => {
    const size = 16 + 20 + attrs.length * 20;
    const buf = Buffer.alloc(size);
    buf.writeUInt16LE(0x0102, 0);
    buf.writeUInt16LE(16, 2);
    buf.writeUInt32LE(size, 4);
    buf.writeUInt32LE(0xffffffff, 12);
    buf.writeUInt32LE(0xffffffff, 16);
    buf.writeUInt32LE(nameIdx, 20);
    buf.writeUInt16LE(20, 24);
    buf.writeUInt16LE(20, 26);
    buf.writeUInt16LE(attrs.length, 28);
    attrs.forEach((a, idx) => {
      const p = 36 + idx * 20;
      buf.writeUInt32LE(0xffffffff, p);
      buf.writeUInt32LE(a.nameIdx, p + 4);
      buf.writeUInt32LE(a.strIdx, p + 8);
      buf.writeUInt16LE(8, p + 12);
      buf.writeUInt8(0x03, p + 15);
      buf.writeUInt32LE(a.strIdx, p + 16);
    });
    return buf;
  };

  const appAttrs = [{nameIdx: 4, strIdx: 5}];
  if (iconRefPath) appAttrs.push({nameIdx: 6, strIdx: 7});
  const body = Buffer.concat([
    pool,
    makeEl(0, [{nameIdx: 2, strIdx: 3}]),
    makeEl(1, appAttrs)
  ]);
  const root = Buffer.alloc(8);
  root.writeUInt16LE(0x0003, 0);
  root.writeUInt16LE(8, 2);
  root.writeUInt32LE(8 + body.length, 4);
  return Buffer.concat([root, body]);
}

describe('analyze helpers', () => {
  it('detects image MIME types by magic bytes (PNG, JPEG, WebP, GIF, BMP)', () => {
    assert.equal(detectImageMime(TINY_PNG), 'image/png');
    assert.equal(detectImageMime(TINY_JPEG), 'image/jpeg');
    assert.equal(detectImageMime(TINY_WEBP), 'image/webp');
    assert.equal(detectImageMime(TINY_GIF), 'image/gif');
    assert.equal(detectImageMime(TINY_BMP), 'image/bmp');
    assert.equal(detectImageMime(Buffer.from('not an image')), null);
  });

  it('extracts v1 certificates from both DER and BER indefinite-length PKCS#7 blocks', () => {
    const cert = buildFakeX509Der('v1-ber');
    // 外层 ContentInfo / [0] / SignedData / [0] certificates 全部用 BER 不定长 (0x80 ... 0x00 0x00)
    const oidSignedData = Buffer.from([0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x07, 0x02]);
    const certsTag = Buffer.concat([Buffer.from([0xa0, 0x80]), cert, Buffer.from([0x00, 0x00])]);
    const signedData = Buffer.concat([Buffer.from([0x30, 0x80]), Buffer.from([0x02, 0x01, 0x01]), certsTag, Buffer.from([0x00, 0x00])]);
    const contentInfo = Buffer.concat([Buffer.from([0x30, 0x80]), oidSignedData, Buffer.from([0xa0, 0x80]), signedData, Buffer.from([0x00, 0x00, 0x00, 0x00])]);

    const found = findCertificateDer(contentInfo);
    assert.ok(found);
    assert.deepEqual(found, cert);
  });

  it('prefers v3.1 > v3 > v2 > v1 for APK signatures and handles EOCD comments with bogus signatures', async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'androbox-sig-'));
    try {
      const certV1 = buildFakeX509Der('old-v1');
      const certV2 = buildFakeX509Der('sig-v2');
      const certV3 = buildFakeX509Der('rotated-v3');
      const certV31 = buildFakeX509Der('rotated-v31');

      const pkcs7V1 = derWrap(0x30, derWrap(0xa0, certV1));
      const zip = new AdmZip();
      zip.addFile('AndroidManifest.xml', buildMinimalManifest('com.sig.demo', 'Sig Demo'));
      zip.addFile('META-INF/CERT.RSA', pkcs7V1);

      // 故意把 v2 排在 v3 和 v3.1 前面，验证按协议优先级而非文件顺序取值
      const signedBuf = injectSigningBlock(
        zip.toBuffer(),
        [
          {id: 0x7109871a, value: buildSignerSchemeValue(certV2)},
          {id: 0xf05368c0, value: buildSignerSchemeValue(certV3)},
          {id: 0x1b93ad61, value: buildSignerSchemeValue(certV31)}
        ],
        'Comment with fake EOCD \x50\x4b\x05\x06 trailing'
      );
      const apkPath = path.join(dir, 'rotated.apk');
      await fsp.writeFile(apkPath, signedBuf);

      const der = await findSigningBlockCertificateDer(apkPath);
      assert.deepEqual(der, certV31);

      const sig = await getApkSignature(apkPath);
      const expectedSha256 = crypto.createHash('sha256').update(certV31).digest('hex');
      assert.equal(sig.signatureSha256, expectedSha256);
    } finally {
      await fsp.rm(dir, {recursive: true, force: true});
    }
  });

  it('analyzes bundletool .apks: reads splits/base-master.apk, extracts icon from density split, and sorts merged ABIs while ignoring standalones/', async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'androbox-apks-'));
    try {
      const baseApk = new AdmZip();
      baseApk.addFile(
        'AndroidManifest.xml',
        buildMinimalManifest('com.bt.demo', 'Bundletool App', 'res/mipmap-xxhdpi/ic_launcher.png')
      );
      const cert = buildFakeX509Der('bt-cert');
      baseApk.addFile('META-INF/CERT.RSA', derWrap(0x30, cert));

      const arm64Apk = new AdmZip();
      arm64Apk.addFile('lib/arm64-v8a/libnative.so', Buffer.from('elf'));

      const armv7Apk = new AdmZip();
      armv7Apk.addFile('lib/armeabi-v7a/libnative.so', Buffer.from('elf'));

      const xxhdpiApk = new AdmZip();
      xxhdpiApk.addFile('res/mipmap-xxhdpi/ic_launcher.png', TINY_PNG);

      const standaloneX86 = new AdmZip();
      standaloneX86.addFile('lib/x86/libnative.so', Buffer.from('elf'));

      const bundleZip = new AdmZip();
      // 故意让 armv7 与 arm64 排在 base-master 前面
      bundleZip.addFile('splits/base-armeabi_v7a.apk', armv7Apk.toBuffer());
      bundleZip.addFile('splits/base-arm64_v8a.apk', arm64Apk.toBuffer());
      bundleZip.addFile('splits/base-xxhdpi.apk', xxhdpiApk.toBuffer());
      bundleZip.addFile('splits/base-master.apk', baseApk.toBuffer());
      bundleZip.addFile('standalones/standalone-x86_hdpi.apk', standaloneX86.toBuffer());

      const apksPath = path.join(dir, 'demo.apks');
      bundleZip.writeZip(apksPath);

      const info = await getApkInfo(apksPath);
      assert.equal(info.packageType, 'APKS');
      assert.equal(info.splitCount, 4);
      assert.equal(info.obbCount, 0);
      assert.equal(info.packageName, 'com.bt.demo');
      assert.equal(info.appName, 'Bundletool App');
      // 必须按 ABI_ORDER 排（arm64-v8a 在前），且不包含 standalones 里的 x86
      assert.deepEqual(info.abis, ['arm64-v8a', 'armeabi-v7a']);
      assert.equal(info.iconBase64, `data:image/png;base64,${TINY_PNG.toString('base64')}`);
      assert.equal(info.signatureSha256, crypto.createHash('sha256').update(cert).digest('hex'));
    } finally {
      await fsp.rm(dir, {recursive: true, force: true});
    }
  });

  it('analyzes XAPK with long ZIP comment, WebP content in icon.png, and skips OBB extraction', async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'androbox-xapk-'));
    try {
      const baseApk = new AdmZip();
      baseApk.addFile('AndroidManifest.xml', buildMinimalManifest('com.xapk.game', 'XAPK Game'));

      const xapk = new AdmZip();
      xapk.addFile('manifest.json', Buffer.from(JSON.stringify({
        package_name: 'com.xapk.game',
        split_apks: [{id: 'base', file: 'com.xapk.game.apk'}]
      })));
      xapk.addFile('com.xapk.game.apk', baseApk.toBuffer());
      // icon.png 实际内容是 WebP，应按魔数生成 image/webp
      xapk.addFile('icon.png', TINY_WEBP);
      xapk.addFile('Android/obb/com.xapk.game/main.1.com.xapk.game.obb', Buffer.alloc(1024, 0xaa));
      xapk.addZipComment('Long APKPure comment '.repeat(20));

      const xapkPath = path.join(dir, 'game.xapk');
      xapk.writeZip(xapkPath);

      const info = await getApkInfo(xapkPath);
      assert.equal(info.packageType, 'XAPK');
      assert.equal(info.splitCount, 1);
      assert.equal(info.obbCount, 1);
      assert.equal(info.packageName, 'com.xapk.game');
      assert.equal(info.appName, 'XAPK Game');
      assert.equal(info.iconBase64, `data:image/webp;base64,${TINY_WEBP.toString('base64')}`);
    } finally {
      await fsp.rm(dir, {recursive: true, force: true});
    }
  });

  it('fails early with a friendly Chinese error when analyzing a missing file', async () => {
    const missingPath = path.join(os.tmpdir(), `androbox-missing-analyze-${Date.now()}.apk`);
    await assert.rejects(() => getApkInfo(missingPath), /文件不存在/);
  });
});
