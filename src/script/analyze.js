const fsp = require('fs').promises;
const path = require('path');
const crypto = require('crypto');
const AdmZip = require('adm-zip');
const {
  parseApkPackage,
  collectApkAbis,
  sortAbis,
  readIconBytesFromZips
} = require('./apk-manifest.js');
const {assertAuthorizedPath, isInsideDir} = require('./path-guard');
const {
  createTempDir,
  readExact,
  findZipEocd,
  openZipArchive,
  extractZipArchive,
  pathExists,
  collectApkFiles
} = require('./utils.js');

function formatFileSize(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(2) + ' KB';
  if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
  return (bytes / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
}

// 取不到指纹时直接把原因写在值上，比笼统的“未知”有用
const SIGNATURE_UNSIGNED = 'APK 未签名';

const DENSITY_SPLIT_PRIORITY = ['xxxhdpi', 'xxhdpi', 'xhdpi', 'hdpi', 'mdpi', 'ldpi', 'tvdpi', 'anydpi', 'nodpi'];

async function getApkFileInfo(apkPath, options = {}) {
  try {
    const fileSizeInfo = await readFileSizeInfo(apkPath);
    const baseZip = new AdmZip(apkPath);
    const extraZips = Array.isArray(options.extraZips) ? options.extraZips : [];

    let signatureInfo = {};
    try {
      signatureInfo = await getApkSignature(apkPath, baseZip);
    } catch (signError) {
      console.error('获取签名信息失败: ', signError);
      const reason = `读取签名出错：${signError.message || signError}`;
      signatureInfo = {
        signatureMd5: reason,
        signatureSha1: reason,
        signatureSha256: reason
      };
    }

    const parsed = parseApkPackage(baseZip, {extraZips});
    const iconBase64 = getApkIcon([baseZip, ...extraZips], parsed.iconPath);

    if (!parsed.packageName) {
      return {
        packageName: '无法解析',
        versionName: '无法解析',
        versionCode: '无法解析',
        sdkVersion: '无法解析',
        targetSdkVersion: '无法解析',
        appName: path.basename(apkPath),
        permissions: parsed.permissions || [],
        abis: parsed.abis || [],
        ...fileSizeInfo,
        ...signatureInfo,
        iconBase64
      };
    }

    return {...parsed, ...fileSizeInfo, ...signatureInfo, iconBase64};
  } catch (error) {
    console.error('获取 APK 信息过程中出错: ', error);
    throw error;
  }
}

async function readFileSizeInfo(filePath) {
  try {
    const fileSizeInBytes = (await fsp.stat(filePath)).size;
    return {
      fileSize: formatFileSize(fileSizeInBytes),
      fileSizeBytes: fileSizeInBytes
    };
  } catch (error) {
    console.error('读取文件大小时出错: ', error);
    return {
      fileSize: '未知',
      fileSizeBytes: 0
    };
  }
}

// 获取 APK 签名信息。三个指纹都是对同一份 DER 证书做哈希，拿到证书就能自己算。
// 优先读 APK Signing Block（v3.1 > v3 > v2，仅读尾部且支持 v3 密钥轮换），无结果再回退 v1（META-INF PKCS#7）。
async function getApkSignature(apkPath, zipInstance = null) {
  const der = await findSigningBlockCertificateDer(apkPath) || findV1CertificateDer(zipInstance || apkPath);
  if (der) {
    return hashesFromDer(der);
  }
  return {
    signatureMd5: SIGNATURE_UNSIGNED,
    signatureSha1: SIGNATURE_UNSIGNED,
    signatureSha256: SIGNATURE_UNSIGNED
  };
}

// v1 签名的证书打包在 META-INF 下的 PKCS#7 块里
function findV1CertificateDer(apkPathOrZip) {
  try {
    const zip = typeof apkPathOrZip === 'string' ? new AdmZip(apkPathOrZip) : apkPathOrZip;
    const entries = zip.getEntries();
    const block = entries.find(entry => /^META-INF\/[^/]+\.(RSA|DSA|EC)$/i.test(entry.entryName.replace(/\\/g, '/')));
    return block ? findCertificateDer(block.getData()) : null;
  } catch (error) {
    return null;
  }
}

function readDerTlv(buffer, offset, limit = buffer.length) {
  if (offset + 2 > limit) return null;
  const tag = buffer[offset];
  const constructed = (tag & 0x20) !== 0;
  let cursor = offset + 1;
  const firstLen = buffer[cursor++];
  if (firstLen === 0x80) {
    // BER 不定长编码（仅允许用于构造类型，以 0x00 0x00 结束）
    if (!constructed) return null;
    return {tag, contentStart: cursor, end: null, constructed: true, indefinite: true};
  }
  let length = firstLen;
  if (firstLen & 0x80) {
    const byteCount = firstLen & 0x7f;
    if (byteCount === 0 || byteCount > 4 || cursor + byteCount > limit) return null;
    length = 0;
    for (let i = 0; i < byteCount; i++) length = length * 256 + buffer[cursor++];
  }
  const end = cursor + length;
  if (end > limit) return null;
  return {tag, contentStart: cursor, end, constructed, indefinite: false};
}

// Certificate ::= SEQUENCE { tbsCertificate SEQUENCE, signatureAlgorithm SEQUENCE, signatureValue BIT STRING }
function isCertificate(buffer, tlv) {
  if (tlv.indefinite || tlv.end == null) return false;
  const tbs = readDerTlv(buffer, tlv.contentStart, tlv.end);
  if (!tbs || tbs.indefinite || tbs.tag !== 0x30 || tbs.end >= tlv.end) return false;
  const algorithm = readDerTlv(buffer, tbs.end, tlv.end);
  if (!algorithm || algorithm.indefinite || algorithm.tag !== 0x30) return false;
  const signature = readDerTlv(buffer, algorithm.end, tlv.end);
  return Boolean(signature && !signature.indefinite && signature.tag === 0x03 && signature.end === tlv.end);
}

function scanAsn1ForCertificate(buffer, start, end, indefinite) {
  let offset = start;
  while (offset < end) {
    if (indefinite && offset + 2 <= end && buffer[offset] === 0x00 && buffer[offset + 1] === 0x00) {
      return {cert: null, nextOffset: offset + 2};
    }
    const tlv = readDerTlv(buffer, offset, end);
    if (!tlv) return {cert: null, nextOffset: end};

    if (!tlv.indefinite && tlv.tag === 0x30 && isCertificate(buffer, tlv)) {
      return {cert: buffer.subarray(offset, tlv.end), nextOffset: tlv.end};
    }
    if (tlv.constructed) {
      const inner = tlv.indefinite
        ? scanAsn1ForCertificate(buffer, tlv.contentStart, end, true)
        : scanAsn1ForCertificate(buffer, tlv.contentStart, tlv.end, false);
      if (inner.cert) return inner;
      const next = tlv.indefinite ? inner.nextOffset : tlv.end;
      if (next <= offset) return {cert: null, nextOffset: end};
      offset = next;
    } else {
      if (tlv.end <= offset) return {cert: null, nextOffset: end};
      offset = tlv.end;
    }
  }
  return {cert: null, nextOffset: end};
}

// 签名块是 PKCS#7（DER 或 BER 不定长），按 ASN.1 结构逐层找出第一张证书
function findCertificateDer(buffer, start = 0, end = buffer.length) {
  if (!buffer || start >= end) return null;
  return scanAsn1ForCertificate(buffer, start, end, false).cert;
}

function hashesFromDer(der) {
  if (!der || der.length === 0) return null;
  return {
    signatureMd5: crypto.createHash('md5').update(der).digest('hex'),
    signatureSha1: crypto.createHash('sha1').update(der).digest('hex'),
    signatureSha256: crypto.createHash('sha256').update(der).digest('hex')
  };
}

// v2/v3 的签名信息存在中央目录之前的 APK Signing Block 里，
// 结构是 [8 字节长度][若干 ID-value 对][8 字节长度][16 字节魔数]
const APK_SIG_BLOCK_MAGIC = Buffer.from('APK Sig Block 42');
// 优先级：v3.1 > v3 > v2（支持 v3 密钥轮换）
const SIGNATURE_SCHEME_PRIORITY = [0x1b93ad61, 0xf05368c0, 0x7109871a];
const MAX_SIGNING_BLOCK_BYTES = 16 * 1024 * 1024;

async function findSigningBlockCertificateDer(apkPath) {
  let handle;
  try {
    handle = await fsp.open(apkPath, 'r');
    const {size} = await handle.stat();
    if (size < 24) return null;

    // EOCD 注释最长 65535；只读尾部定位中央目录
    const tailLen = Math.min(size, 22 + 65535);
    const tail = Buffer.alloc(tailLen);
    const tailRead = await readExact(handle, tail, size - tailLen);
    const eocd = findZipEocd(tailRead === tailLen ? tail : tail.subarray(0, tailRead));
    if (!eocd) return null;
    const centralDir = eocd.centralDirOffset;
    if (centralDir < 24 || centralDir > size) return null;

    const footer = Buffer.alloc(24);
    if (await readExact(handle, footer, centralDir - 24) !== 24) return null;
    if (!footer.subarray(8, 24).equals(APK_SIG_BLOCK_MAGIC)) return null;

    const blockSizeBig = footer.readBigUInt64LE(0);
    if (blockSizeBig <= 24n || blockSizeBig > BigInt(MAX_SIGNING_BLOCK_BYTES)) return null;
    const blockSize = Number(blockSizeBig);
    const blockStart = centralDir - blockSize - 8;
    if (blockStart < 0) return null;

    const block = Buffer.alloc(blockSize + 8);
    if (await readExact(handle, block, blockStart) !== block.length) return null;
    // 规范要求头部 8 字节大小与尾部 8 字节大小一致
    if (block.readBigUInt64LE(0) !== blockSizeBig) return null;

    const foundByScheme = new Map();
    let offset = 8;
    const limit = block.length - 24;
    while (offset + 8 <= limit) {
      const pairSizeBig = block.readBigUInt64LE(offset);
      if (pairSizeBig < 4n || pairSizeBig > BigInt(limit - offset - 8)) break;
      const pairSize = Number(pairSizeBig);
      const schemeId = block.readUInt32LE(offset + 8);
      if (SIGNATURE_SCHEME_PRIORITY.includes(schemeId) && !foundByScheme.has(schemeId)) {
        const der = firstCertificateOfSigner(block.subarray(offset + 12, offset + 8 + pairSize));
        if (der) foundByScheme.set(schemeId, der);
      }
      offset += 8 + pairSize;
    }

    for (const schemeId of SIGNATURE_SCHEME_PRIORITY) {
      if (foundByScheme.has(schemeId)) return foundByScheme.get(schemeId);
    }
    return null;
  } catch (error) {
    return null;
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
}

// 读一段 uint32 长度前缀的数据
function readLengthPrefixed(buffer, offset) {
  if (offset + 4 > buffer.length) return null;
  const start = offset + 4;
  const end = start + buffer.readUInt32LE(offset);
  if (end > buffer.length) return null;
  return {data: buffer.subarray(start, end), next: end};
}

// signers → signer → signed data → [digests][certificates]，v2 和 v3/v3.1 的前两段布局一致
function firstCertificateOfSigner(value) {
  const signers = readLengthPrefixed(value, 0);
  const signer = signers && readLengthPrefixed(signers.data, 0);
  const signedData = signer && readLengthPrefixed(signer.data, 0);
  const digests = signedData && readLengthPrefixed(signedData.data, 0);
  const certificates = digests && readLengthPrefixed(signedData.data, digests.next);
  const first = certificates && readLengthPrefixed(certificates.data, 0);
  return first ? first.data : null;
}

function detectImageMime(data) {
  if (!data || data.length < 4) return null;
  if (data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4E && data[3] === 0x47) return 'image/png';
  if (data[0] === 0xFF && data[1] === 0xD8 && data[2] === 0xFF) return 'image/jpeg';
  if (
    data.length >= 12
    && data[0] === 0x52 && data[1] === 0x49 && data[2] === 0x46 && data[3] === 0x46
    && data[8] === 0x57 && data[9] === 0x45 && data[10] === 0x42 && data[11] === 0x50
  ) {
    return 'image/webp';
  }
  if (
    data.length >= 6
    && data[0] === 0x47 && data[1] === 0x49 && data[2] === 0x46 && data[3] === 0x38
    && (data[4] === 0x37 || data[4] === 0x39) && data[5] === 0x61
  ) {
    return 'image/gif';
  }
  if (data[0] === 0x42 && data[1] === 0x4D && data.length >= 14) return 'image/bmp';
  return null;
}

function getApkIcon(zipsOrPath, iconPath) {
  if (!iconPath) return null;
  const zips = Array.isArray(zipsOrPath)
    ? zipsOrPath.filter(Boolean)
    : [typeof zipsOrPath === 'string' ? new AdmZip(zipsOrPath) : zipsOrPath];
  const extracted = readIconBytesFromZips(zips, iconPath);
  if (!extracted) return null;
  const mimeType = detectImageMime(extracted.data);
  if (!mimeType) return null;
  return `data:${mimeType};base64,${extracted.data.toString('base64')}`;
}

async function collectAbisFromApkCentralDir(apkPath) {
  try {
    const dir = await openZipArchive(apkPath);
    const found = new Set();
    for (const entry of dir.files || []) {
      const entryName = String(entry && entry.path || '').replace(/\\/g, '/');
      const match = /^lib\/([^/]+)\/.+/.exec(entryName);
      if (match) found.add(match[1]);
    }
    return sortAbis(found);
  } catch (error) {
    return collectApkAbis(apkPath);
  }
}

// 分包格式的原生库不在 base.apk 里，而是拆在 split_config.<abi>.apk / base-<abi>.apk 中，需要合并所有子包并保持排序
async function mergeSplitAbis(apkFiles, baseApkFile, apkInfo) {
  const merged = new Set(apkInfo.abis || []);
  try {
    for (const apkFile of apkFiles) {
      if (baseApkFile && path.resolve(apkFile) === path.resolve(baseApkFile)) continue;
      const abis = await collectAbisFromApkCentralDir(apkFile);
      abis.forEach(abi => merged.add(abi));
    }
  } catch (error) {
    console.error('合并分包 ABI 失败:', error);
  }
  apkInfo.abis = sortAbis(merged);
}

// 分析 APK（仅执行路径校验与包解析，UI 渲染由渲染层负责）
async function analyzeApk(apkPath) {
  const safeApkPath = assertAuthorizedPath('apk-analyze', apkPath, {
    message: 'APK 路径未经用户选择或不在允许范围内'
  });
  return getApkInfo(safeApkPath);
}

async function cleanup(tempDir) {
  try {
    if (tempDir) {
      await fsp.rm(tempDir, {recursive: true, force: true});
    }
  } catch (error) {
    console.error('清理临时目录失败: ', error);
  }
}

// 检查是否存在独立的 icon.png 等图标文件并优先使用（按魔数识别实际 MIME）
async function checkAndUseIconPng(tempDir, apkInfo) {
  const candidates = ['icon.png', 'icon.webp', 'icon.jpg', 'icon.jpeg'];
  for (const name of candidates) {
    const iconPath = path.join(tempDir, name);
    try {
      await fsp.access(iconPath);
      const iconData = await fsp.readFile(iconPath);
      const mimeType = detectImageMime(iconData);
      if (mimeType) {
        console.log(`找到独立的 ${name}，使用它作为应用图标: ${iconPath}`);
        apkInfo.iconBase64 = `data:${mimeType};base64,${iconData.toString('base64')}`;
        return true;
      }
    } catch (iconError) {
      if (iconError && iconError.code !== 'ENOENT') {
        console.error(`读取 ${name} 出错:`, iconError);
      }
    }
  }
  return false;
}

function selectPrimaryApkPool(tempDir, apkFiles) {
  const splits = apkFiles.filter(file => {
    const rel = path.relative(tempDir, file).replace(/\\/g, '/').toLowerCase();
    return rel.startsWith('splits/');
  });
  return splits.length ? splits : apkFiles;
}

function isLikelyConfigSplitName(filePath) {
  const name = path.basename(filePath).toLowerCase();
  return /(?:^|[._-])config\.[a-z0-9_-]+\.apk$/i.test(name)
    || /^base-(?!master\.apk$)[a-z0-9_-]+\.apk$/i.test(name);
}

async function resolveBaseApkInDir(tempDir, packageType, allApkFiles = null) {
  if (packageType === 'XAPK') {
    try {
      const manifestPath = path.join(tempDir, 'manifest.json');
      if (await pathExists(manifestPath)) {
        const manifest = JSON.parse(await fsp.readFile(manifestPath, 'utf8'));
        if (manifest.split_apks && Array.isArray(manifest.split_apks)) {
          const baseApk = manifest.split_apks.find(apk => apk.id === 'base');
          if (baseApk && baseApk.file) {
            const candidate = path.resolve(tempDir, String(baseApk.file));
            if (isInsideDir(candidate, tempDir) && await pathExists(candidate)) return candidate;
          }
        }
      }
    } catch (manifestError) {
      console.error('读取 XAPK 清单文件失败:', manifestError);
    }
  }

  const apkFiles = allApkFiles || await collectApkFiles(tempDir);
  if (!apkFiles.length) return '';

  const pool = selectPrimaryApkPool(tempDir, apkFiles);
  const exactBase = pool.find(file => /^base(?:-master)?\.apk$/i.test(path.basename(file)));
  if (exactBase) return exactBase;

  const nonSplit = pool.find(file => !isLikelyConfigSplitName(file));
  if (nonSplit) return nonSplit;

  return pool[0] || '';
}

function densityRankOfSplitFile(filePath) {
  const name = path.basename(filePath).toLowerCase();
  for (let i = 0; i < DENSITY_SPLIT_PRIORITY.length; i++) {
    const token = DENSITY_SPLIT_PRIORITY[i];
    if (new RegExp(`(?:[._-]config\\.|^base-)${token}\\.apk$`, 'i').test(name)) {
      return i;
    }
  }
  return -1;
}

function pickDensitySplitCandidates(apkFiles, baseApkFile) {
  const baseResolved = baseApkFile ? path.resolve(baseApkFile) : '';
  return apkFiles
    .filter(file => path.resolve(file) !== baseResolved)
    .map(file => ({file, rank: densityRankOfSplitFile(file)}))
    .filter(item => item.rank !== -1)
    .sort((a, b) => a.rank - b.rank)
    .map(item => item.file);
}

// 分析压缩包只需提取 APK 与清单/图标元数据，跳过体积庞大的 OBB 等扩展文件
function isArchiveEntryNeededForAnalysis(entryPath) {
  const normalized = String(entryPath || '').replace(/\\/g, '/');
  if (/\.apk$/i.test(normalized)) return true;
  if (/^(?:manifest|info)\.json$/i.test(normalized)) return true;
  if (/^icon\.(png|jpe?g|webp|gif|bmp)$/i.test(normalized)) return true;
  return false;
}

async function getArchivePackageInfo(packagePath, packageType) {
  let tempDir = '';
  try {
    tempDir = await createTempDir(`androbox_${packageType.toLowerCase()}`);
    console.log(`正在解压 ${packageType} 文件到临时目录...`);
    let obbCount = 0;
    await extractZipArchive(packagePath, tempDir, {
      filter: (entryPath, entry) => {
        if (entry && entry.type !== 'Directory' && /\.obb$/i.test(entryPath)) {
          obbCount++;
        }
        return isArchiveEntryNeededForAnalysis(entryPath);
      }
    });

    const allApkFiles = await collectApkFiles(tempDir);
    const primaryPool = selectPrimaryApkPool(tempDir, allApkFiles);
    const baseApkFile = await resolveBaseApkInDir(tempDir, packageType, allApkFiles);
    if (!baseApkFile || !(await pathExists(baseApkFile))) {
      throw new Error(`${packageType} 文件中未找到有效的 APK 文件`);
    }

    console.log(`开始分析从 ${packageType} 中提取的 APK:`, baseApkFile);
    const apkInfo = await getApkFileInfo(baseApkFile);
    const usedStandaloneIcon = await checkAndUseIconPng(tempDir, apkInfo);

    // 若 base.apk 与根目录均未取到图标，尝试从密度分包中提取（如 split_config.xxhdpi.apk / base-xxhdpi.apk）
    if (!usedStandaloneIcon && !apkInfo.iconBase64) {
      const densitySplits = pickDensitySplitCandidates(primaryPool, baseApkFile);
      const extraZips = [];
      for (const splitFile of densitySplits) {
        try {
          extraZips.push(new AdmZip(splitFile));
        } catch (error) {
          // 忽略损坏的分包
        }
      }
      if (extraZips.length) {
        const baseZip = new AdmZip(baseApkFile);
        const reparsed = parseApkPackage(baseZip, {extraZips});
        if (reparsed.iconPath) {
          apkInfo.iconPath = reparsed.iconPath;
          apkInfo.iconBase64 = getApkIcon([baseZip, ...extraZips], reparsed.iconPath);
        }
      }
    }

    await mergeSplitAbis(primaryPool, baseApkFile, apkInfo);

    const originalPackageSize = (await fsp.stat(packagePath)).size;
    const formattedOriginalSize = formatFileSize(originalPackageSize);
    apkInfo.fileSize = formattedOriginalSize;
    apkInfo.fileSizeBytes = originalPackageSize;
    apkInfo.originalPackageSize = formattedOriginalSize;
    apkInfo.originalPackagePath = packagePath;
    apkInfo.packageType = packageType;
    apkInfo.splitCount = primaryPool.length;
    apkInfo.obbCount = obbCount;
    return apkInfo;
  } finally {
    await cleanup(tempDir);
  }
}

function getApksFileInfo(packagePath) {
  return getArchivePackageInfo(packagePath, 'APKS');
}

function getApkmFileInfo(packagePath) {
  return getArchivePackageInfo(packagePath, 'APKM');
}

function getXapkFileInfo(packagePath) {
  return getArchivePackageInfo(packagePath, 'XAPK');
}

async function getApkInfo(apkPath) {
  let stat;
  try {
    stat = await fsp.stat(apkPath);
  } catch (error) {
    throw new Error('文件不存在，可能已被移动或删除');
  }
  if (!stat.isFile()) {
    throw new Error('所选路径不是有效文件');
  }

  const ext = path.extname(apkPath).toLowerCase();

  switch (ext) {
    case '.apk':
      return getApkFileInfo(apkPath);
    case '.apks':
      return getApksFileInfo(apkPath);
    case '.apkm':
      return getApkmFileInfo(apkPath);
    case '.xapk':
      return getXapkFileInfo(apkPath);
    default:
      throw new Error(`不支持的文件格式: ${ext ? ext.slice(1) : '未知'}`);
  }
}

module.exports = {
  analyzeApk,
  getApkInfo,
  getApkSignature,
  findCertificateDer,
  findSigningBlockCertificateDer,
  detectImageMime,
  resolveBaseApkInDir
};
