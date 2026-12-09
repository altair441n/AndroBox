const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const AdmZip = require('adm-zip');
const {parseApkPackage, collectApkAbis, readIconBytes} = require('./apk-manifest.js');
const {assertAuthorizedPath} = require('./path-guard');
const {
  getTempDir,
  extractZipArchive,
  pathExists,
  collectApkFiles,
  showLoading,
  removeLoading,
  showError,
  formatHash,
  setBusy
} = require('./utils.js');

// 格式化文件大小
function formatFileSize(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(2) + ' KB';
  if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
  return (bytes / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
}

// 取不到指纹时直接把原因写在值上，比笼统的“未知”有用
const SIGNATURE_UNSIGNED = 'APK 未签名';

// 获取 APK 信息
async function getApkFileInfo(apkPath) {
  try {
    const fileHashes = await calculateFileHashes(apkPath);

    let signatureInfo = {};
    try {
      signatureInfo = await getApkSignature(apkPath);
    } catch (signError) {
      console.error('获取签名信息失败: ', signError);
      const reason = `读取签名出错：${signError.message || signError}`;
      signatureInfo = {
        signatureMd5: reason,
        signatureSha1: reason,
        signatureSha256: reason
      };
    }

    const parsed = parseApkPackage(apkPath);
    const iconBase64 = getApkIcon(apkPath, parsed.iconPath);

    if (!parsed.packageName) {
      return {
        packageName: '无法解析',
        versionName: '无法解析',
        versionCode: '无法解析',
        sdkVersion: '无法解析',
        targetSdkVersion: '无法解析',
        appName: path.basename(apkPath),
        permissions: [],
        abis: [],
        ...fileHashes,
        ...signatureInfo,
        iconBase64
      };
    }

    return {...parsed, ...fileHashes, ...signatureInfo, iconBase64};
  } catch (error) {
    console.error('获取 APK 信息过程中出错: ', error);
    throw error;
  }
}

// 流式计算文件哈希，大 APK 按块读取
async function calculateFileHashes(filePath) {
  try {
    const fileSizeInBytes = (await fsp.stat(filePath)).size;
    const md5Hash = crypto.createHash('md5');
    const sha1Hash = crypto.createHash('sha1');
    const sha256Hash = crypto.createHash('sha256');

    await new Promise((resolve, reject) => {
      const stream = fs.createReadStream(filePath);
      stream.on('data', chunk => {
        md5Hash.update(chunk);
        sha1Hash.update(chunk);
        sha256Hash.update(chunk);
      });
      stream.on('error', reject);
      stream.on('end', resolve);
    });

    return {
      md5: md5Hash.digest('hex'),
      sha1: sha1Hash.digest('hex'),
      sha256: sha256Hash.digest('hex'),
      fileSize: formatFileSize(fileSizeInBytes),
      fileSizeBytes: fileSizeInBytes
    };
  } catch (error) {
    console.error('计算文件哈希值时出错: ', error);
    return {
      md5: '计算失败',
      sha1: '计算失败',
      sha256: '计算失败',
      fileSize: '未知',
      fileSizeBytes: 0
    };
  }
}

// 获取 APK 签名信息。三个指纹都是对同一份 DER 证书做哈希，拿到证书就能自己算。
// v1 的证书在 META-INF 里，v2/v3 的证书在 APK Signing Block 里，两处都能直接解析，不依赖 JDK。
async function getApkSignature(apkPath) {
  const der = findV1CertificateDer(apkPath) || await findSigningBlockCertificateDer(apkPath);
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
function findV1CertificateDer(apkPath) {
  try {
    const entries = new AdmZip(apkPath).getEntries();
    const block = entries.find(entry => /^META-INF\/[^/]+\.(RSA|DSA|EC)$/i.test(entry.entryName));
    return block ? findCertificateDer(block.getData()) : null;
  } catch (error) {
    return null;
  }
}

function readDerTlv(buffer, offset) {
  if (offset + 2 > buffer.length) return null;
  const tag = buffer[offset];
  let cursor = offset + 1;
  let length = buffer[cursor++];
  if (length & 0x80) {
    const byteCount = length & 0x7f;
    if (byteCount === 0 || byteCount > 4 || cursor + byteCount > buffer.length) return null;
    length = 0;
    for (let i = 0; i < byteCount; i++) length = (length << 8) | buffer[cursor++];
  }
  const end = cursor + length;
  if (end > buffer.length) return null;
  return {tag, contentStart: cursor, end, constructed: (tag & 0x20) !== 0};
}

// Certificate ::= SEQUENCE { tbsCertificate SEQUENCE, signatureAlgorithm SEQUENCE, signatureValue BIT STRING }
function isCertificate(buffer, tlv) {
  const tbs = readDerTlv(buffer, tlv.contentStart);
  if (!tbs || tbs.tag !== 0x30 || tbs.end >= tlv.end) return false;
  const algorithm = readDerTlv(buffer, tbs.end);
  if (!algorithm || algorithm.tag !== 0x30) return false;
  const signature = readDerTlv(buffer, algorithm.end);
  return Boolean(signature && signature.tag === 0x03 && signature.end === tlv.end);
}

// 签名块是 PKCS#7，证书嵌在里面，按 DER 结构逐层找出第一张证书
function findCertificateDer(buffer, start = 0, end = buffer.length) {
  let offset = start;
  while (offset < end) {
    const tlv = readDerTlv(buffer, offset);
    if (!tlv) return null;
    if (tlv.tag === 0x30 && isCertificate(buffer, tlv)) {
      return buffer.subarray(offset, tlv.end);
    }
    if (tlv.constructed) {
      const found = findCertificateDer(buffer, tlv.contentStart, tlv.end);
      if (found) return found;
    }
    offset = tlv.end;
  }
  return null;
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
const SIGNATURE_SCHEME_IDS = [0x7109871a, 0xf05368c0, 0x1b93ad61]; // v2, v3, v3.1

async function findSigningBlockCertificateDer(apkPath) {
  let handle;
  try {
    handle = await fsp.open(apkPath, 'r');
    const {size} = await handle.stat();
    if (size < 24) return null;

    // EOCD 注释最长 65535；只读尾部定位中央目录
    const tailLen = Math.min(size, 22 + 65535);
    const tail = Buffer.alloc(tailLen);
    await handle.read(tail, 0, tailLen, size - tailLen);
    const centralDir = findCentralDirOffset(tail, size - tailLen);
    if (centralDir < 24) return null;

    const footer = Buffer.alloc(24);
    await handle.read(footer, 0, 24, centralDir - 24);
    if (!footer.subarray(8, 24).equals(APK_SIG_BLOCK_MAGIC)) return null;

    const blockSize = Number(footer.readBigUInt64LE(0));
    if (blockSize <= 24 || centralDir - blockSize - 8 < 0) return null;

    const blockStart = centralDir - blockSize - 8;
    const block = Buffer.alloc(blockSize + 8);
    await handle.read(block, 0, block.length, blockStart);

    let offset = 8;
    const limit = block.length - 24;
    while (offset < limit) {
      const pairSize = Number(block.readBigUInt64LE(offset));
      if (pairSize <= 4 || offset + 8 + pairSize > block.length) return null;
      if (SIGNATURE_SCHEME_IDS.includes(block.readUInt32LE(offset + 8))) {
        const der = firstCertificateOfSigner(block.subarray(offset + 12, offset + 8 + pairSize));
        if (der) return der;
      }
      offset += 8 + pairSize;
    }
    return null;
  } catch (error) {
    return null;
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
}

// EOCD 记录着中央目录的起始偏移；buffer 可为整文件或尾部切片
function findCentralDirOffset(buffer) {
  const earliest = Math.max(0, buffer.length - 22 - 65535);
  for (let i = buffer.length - 22; i >= earliest; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      return buffer.readUInt32LE(i + 16);
    }
  }
  return -1;
}

// 读一段 uint32 长度前缀的数据
function readLengthPrefixed(buffer, offset) {
  if (offset + 4 > buffer.length) return null;
  const start = offset + 4;
  const end = start + buffer.readUInt32LE(offset);
  if (end > buffer.length) return null;
  return {data: buffer.subarray(start, end), next: end};
}

// signers → signer → signed data → [digests][certificates]，v2 和 v3 的前两段布局一致
function firstCertificateOfSigner(value) {
  const signers = readLengthPrefixed(value, 0);
  const signer = signers && readLengthPrefixed(signers.data, 0);
  const signedData = signer && readLengthPrefixed(signer.data, 0);
  const digests = signedData && readLengthPrefixed(signedData.data, 0);
  const certificates = digests && readLengthPrefixed(signedData.data, digests.next);
  const first = certificates && readLengthPrefixed(certificates.data, 0);
  return first ? first.data : null;
}


function getApkIcon(apkPath, iconPath) {
  const extracted = readIconBytes(apkPath, iconPath);
  if (!extracted || !validateImageData(extracted.data)) return null;

  const ext = path.extname(extracted.iconPath).toLowerCase();
  let mimeType = 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') mimeType = 'image/jpeg';
  else if (ext === '.webp') mimeType = 'image/webp';
  else if (ext === '.gif') mimeType = 'image/gif';
  return `data:${mimeType};base64,${extracted.data.toString('base64')}`;
}

function validateImageData(data) {
  if (!data || data.length < 12) return false;
  return (
    (data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4E && data[3] === 0x47) ||
    (data[0] === 0xFF && data[1] === 0xD8) ||
    (data[0] === 0x52 && data[1] === 0x49 && data[2] === 0x46 && data[3] === 0x46 &&
      data[8] === 0x57 && data[9] === 0x45 && data[10] === 0x42 && data[11] === 0x50)
  );
}

// 分包格式的原生库不在 base.apk 里，而是拆在 split_config.<abi>.apk 中，需要合并所有子包
async function mergeSplitAbis(dir, apkInfo) {
  const merged = new Set(apkInfo.abis || []);
  try {
    const apkFiles = await collectApkFiles(dir);
    for (const apkFile of apkFiles) {
      collectApkAbis(apkFile).forEach(abi => merged.add(abi));
    }
  } catch (error) {
    console.error('合并分包 ABI 失败:', error);
  }
  apkInfo.abis = [...merged];
}

// 没有 lib/ 目录说明是纯 Java/Kotlin 实现，装到哪种 CPU 上都能跑
function formatAbis(abis) {
  if (!abis || abis.length === 0) return '无原生库，兼容所有架构';
  return abis.join('、');
}

// 分析 APK 并显示信息的公共函数
function analyzeApk(apkPath, sourceButton) {
  let safeApkPath;
  try {
    safeApkPath = assertAuthorizedPath('apk-analyze', apkPath, {
      message: 'APK 路径未经用户选择或不在允许范围内'
    });
  } catch (error) {
    return Promise.reject(error);
  }

  // 清空本页错误区
  const apkCard = document.querySelector('#analyze-apk .card');
  const previousMessages = apkCard.querySelectorAll('.alert-danger, .alert-success');
  previousMessages.forEach(message => message.remove());

  // 收起上一次分析结果
  document.getElementById('apk-info').style.display = 'none';
  
  const selectBtn = document.getElementById('select-analyze-apk');
  const reanalyzeBtn = document.getElementById('reanalyze-apk-btn');
  const busyBtn = sourceButton || reanalyzeBtn || selectBtn;
  setBusy(busyBtn, true);
  if (selectBtn && selectBtn !== busyBtn) selectBtn.disabled = true;
  if (reanalyzeBtn && reanalyzeBtn !== busyBtn) reanalyzeBtn.disabled = true;

  showLoading(apkCard, '正在分析 APK 文件...');

  // 解析含同步 AdmZip，先让出两帧让转圈画上
  return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    .then(() => getApkInfo(safeApkPath))
    .then(info => {
      removeLoading(apkCard);
      setBusy(busyBtn, false);
      if (selectBtn) selectBtn.disabled = false;
      if (reanalyzeBtn) {
        reanalyzeBtn.disabled = false;
        reanalyzeBtn.dataset.apkPath = safeApkPath;
      }

      // 显示 APK 基本信息
      const iconImg = document.getElementById('apk-icon-img');
      const iconLoading = document.getElementById('apk-icon-loading');
      const iconPlaceholder = document.getElementById('apk-icon-placeholder');

      // 显示图标加载状态
      iconImg.style.display = 'none';
      iconLoading.style.display = 'block';
      iconPlaceholder.style.display = 'none';

      if (info.iconBase64) {
        console.log('获取到 APK 图标，准备显示...');
        // 预加载图片
        const tempImg = new Image();
        tempImg.onload = function () {
          // 图片加载成功
          console.log('图标加载成功');
          iconImg.src = info.iconBase64;
          iconImg.style.display = 'block';
          iconLoading.style.display = 'none';
          iconPlaceholder.style.display = 'none';
        };
        tempImg.onerror = function () {
          // 图片加载失败
          console.error('图标加载失败');
          iconImg.style.display = 'none';
          iconLoading.style.display = 'none';
          iconPlaceholder.style.display = 'flex';
        };
        tempImg.src = info.iconBase64;
      } else {
        // 没有图标数据
        console.log('未获取到 APK 图标数据');
        iconImg.style.display = 'none';
        iconLoading.style.display = 'none';
        iconPlaceholder.style.display = 'flex';
      }

      document.getElementById('apk-name').textContent = info.appName || '未知';
      document.getElementById('apk-package').textContent = info.packageName || '未知';
      document.getElementById('apk-version').textContent = info.versionName || '未知';
      document.getElementById('apk-version-code').textContent = info.versionCode || '未知';
      document.getElementById('apk-sdk').textContent = info.sdkVersion || '未知';
      document.getElementById('apk-target-sdk').textContent = info.targetSdkVersion || '未知';
      document.getElementById('apk-abis').textContent = formatAbis(info.abis);
      document.getElementById('apk-size').textContent = info.fileSize || '未知';

      // 显示签名信息
      document.getElementById('apk-signature-md5').textContent = formatHash(info.signatureMd5) || '未知';
      document.getElementById('apk-signature-sha1').textContent = formatHash(info.signatureSha1) || '未知';
      document.getElementById('apk-signature-sha256').textContent = formatHash(info.signatureSha256) || '未知';

      // 显示权限列表
      const permissionsContainer = document.getElementById('apk-permissions');
      permissionsContainer.innerHTML = '';

      if (!info.permissions || info.permissions.length === 0) {
        permissionsContainer.innerHTML = '<div class="alert alert-warning">没有找到权限信息。</div>';
      } else {
        info.permissions.forEach(permission => {
          const permItem = document.createElement('div');
          permItem.className = 'permission-item';
          permItem.textContent = permission;
          permissionsContainer.appendChild(permItem);
        });
      }

      // 显示 APK 信息区域
      document.getElementById('apk-info').style.display = 'block';

      return info;
    })
    .catch(error => {
      removeLoading(apkCard);
      setBusy(busyBtn, false);
      if (selectBtn) selectBtn.disabled = false;
      if (reanalyzeBtn) reanalyzeBtn.disabled = false;

      showError(apkCard, '分析失败：' + error, 0);
      console.error('分析 APK 出错:', error);
      throw error;
    });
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

// 检查是否存在独立的icon.png并优先使用它
async function checkAndUseIconPng(tempDir, apkInfo) {
  const iconPath = path.join(tempDir, 'icon.png');
  try {
    await fsp.access(iconPath);
    console.log(`找到独立的icon.png，使用它作为应用图标: ${iconPath}`);
    const iconData = await fsp.readFile(iconPath);
    if (validateImageData(iconData)) {
      apkInfo.iconBase64 = `data:image/png;base64,${iconData.toString('base64')}`;
      return true;
    }
  } catch (iconError) {
    if (iconError && iconError.code !== 'ENOENT') {
      console.error('读取icon.png出错:', iconError);
    }
  }
  return false;
}

async function resolveBaseApkInDir(tempDir, packageType) {
  if (packageType === 'XAPK') {
    try {
      const manifestPath = path.join(tempDir, 'manifest.json');
      if (await pathExists(manifestPath)) {
        const manifest = JSON.parse(await fsp.readFile(manifestPath, 'utf8'));
        if (manifest.split_apks && Array.isArray(manifest.split_apks)) {
          const baseApk = manifest.split_apks.find(apk => apk.id === 'base');
          if (baseApk && baseApk.file) {
            const candidate = path.join(tempDir, baseApk.file);
            if (await pathExists(candidate)) return candidate;
          }
        }
      }
    } catch (manifestError) {
      console.error('读取 XAPK 清单文件失败:', manifestError);
    }
  }

  const baseApkPath = path.join(tempDir, 'base.apk');
  if (await pathExists(baseApkPath)) return baseApkPath;

  const apkFiles = await collectApkFiles(tempDir);
  return apkFiles[0] || '';
}

async function getArchivePackageInfo(packagePath, packageType) {
  const tempDir = path.join(getTempDir(), `androbox_${packageType.toLowerCase()}_${Date.now()}`);
  await fsp.mkdir(tempDir, {recursive: true});
  try {
    console.log(`正在解压 ${packageType} 文件到临时目录...`);
    await extractZipArchive(packagePath, tempDir);

    const baseApkFile = await resolveBaseApkInDir(tempDir, packageType);
    if (!baseApkFile || !(await pathExists(baseApkFile))) {
      throw new Error(`${packageType} 文件中未找到有效的 APK 文件`);
    }

    console.log(`开始分析从 ${packageType} 中提取的 APK:`, baseApkFile);
    const apkInfo = await getApkFileInfo(baseApkFile);
    await checkAndUseIconPng(tempDir, apkInfo);
    await mergeSplitAbis(tempDir, apkInfo);

    const originalPackageSize = (await fsp.stat(packagePath)).size;
    apkInfo.originalPackageSize = formatFileSize(originalPackageSize);
    apkInfo.originalPackagePath = packagePath;
    apkInfo.packageType = packageType;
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

// 获取各种类型 APK 文件的信息的通用方法
async function getApkInfo(apkPath) {
  const filename = apkPath.split(/[\\/]/).pop();
  const extension = filename.toLowerCase().split('.').pop();

  switch (extension) {
    case 'apk':
      return getApkFileInfo(apkPath);
    case 'apks':
      return getApksFileInfo(apkPath);
    case 'apkm':
      return getApkmFileInfo(apkPath);
    case 'xapk':
      return getXapkFileInfo(apkPath);
    default:
      throw new Error(`不支持的文件格式: ${extension}`);
  }
}

module.exports = {
  analyzeApk,
  getApkInfo
};