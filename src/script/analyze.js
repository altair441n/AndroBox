const fs = require('fs');
const path = require('path');
const {exec, execSync} = require('child_process');
const crypto = require('crypto');
const AdmZip = require('adm-zip');
const {getAaptCommand, getAdbCommand} = require('./settings.js');
const {getTempDir} = require('./utils.js');

// 格式化文件大小
function formatFileSize(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(2) + ' KB';
  if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
  return (bytes / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
}

// 获取 APK Badging 信息（aapt dump badging 命令的结果）
function getApkBadgingInfo(apkPath) {
  return new Promise((resolve, reject) => {
    const aaptCommand = getAaptCommand();
    const adbCommand = getAdbCommand();

    // 存储 badging 信息的对象
    const badgingInfo = {
      stdout: null,      // 原始输出
      success: false,    // 是否成功
      error: null,       // 错误信息
      source: null       // 数据来源（aapt, adb.pm, adb.cmd）
    };

    // 尝试使用 aapt 命令
    console.log('尝试使用 aapt 获取 APK 信息...');
    exec(`${aaptCommand} dump badging "${apkPath}"`, (error, stdout, stderr) => {
      if (!error) {
        badgingInfo.stdout = stdout;
        badgingInfo.success = true;
        badgingInfo.source = 'aapt';
        resolve(badgingInfo);
        return;
      }

      // aapt 命令失败，尝试使用 adb 的 pm dump
      console.log('aapt 命令失败，尝试使用 adb shell pm dump...');
      exec(`${adbCommand} shell pm dump "${apkPath}"`, (error2, stdout2, stderr2) => {
        if (!error2) {
          badgingInfo.stdout = stdout2;
          badgingInfo.success = true;
          badgingInfo.source = 'adb.pm';
          resolve(badgingInfo);
          return;
        }

        // adb pm dump 也失败，最后尝试 adb cmd package dump
        console.log('adb shell pm dump 命令失败，尝试使用 adb shell cmd package dump...');
        exec(`${adbCommand} shell cmd package dump "${apkPath}"`, (error3, stdout3, stderr3) => {
          if (!error3) {
            badgingInfo.stdout = stdout3;
            badgingInfo.success = true;
            badgingInfo.source = 'adb.cmd';
            resolve(badgingInfo);
            return;
          }

          // 所有方法都失败
          badgingInfo.success = false;
          badgingInfo.error = error3 || error2 || error;
          console.error('无法获取 APK 信息，所有尝试都失败：', badgingInfo.error);
          resolve(badgingInfo);
        });
      });
    });
  });
}

// 获取 APK 信息
function getApkFileInfo(apkPath) {
  return new Promise(async (resolve, reject) => {
    try {
      // 首先计算文件哈希值
      const fileHashes = calculateFileHashes(apkPath);

      // 获取 APK 签名信息
      let signatureInfo = {};
      try {
        signatureInfo = await getApkSignature(apkPath);
      } catch (signError) {
        console.error('获取签名信息失败: ', signError);
        signatureInfo = {
          signatureMd5: '获取失败',
          signatureSha1: '获取失败',
          signatureSha256: '获取失败'
        };
      }

      // 获取 badging 信息
      const badgingInfo = await getApkBadgingInfo(apkPath);

      // 提取 APK 图标
      const iconBase64 = await getApkIcon(apkPath, badgingInfo);

      if (!badgingInfo.success) {
        // 如果获取 badging 信息失败，返回基本信息
        resolve({
          packageName: '无法解析',
          versionName: '无法解析',
          versionCode: '无法解析',
          sdkVersion: '无法解析',
          targetSdkVersion: '无法解析',
          appName: path.basename(apkPath),
          permissions: [],
          ...fileHashes,
          ...signatureInfo,
          iconBase64
        });
        return;
      }

      // 解析 APK 信息
      const info = parseApkInfo(badgingInfo.stdout);
      resolve({...info, ...fileHashes, ...signatureInfo, iconBase64});
    } catch (error) {
      console.error('获取 APK 信息过程中出错: ', error);
      reject(error);
    }
  });
}

// 计算文件哈希值
function calculateFileHashes(filePath) {
  try {
    const fileBuffer = fs.readFileSync(filePath);

    // 计算 MD5
    const md5Hash = crypto.createHash('md5').update(fileBuffer).digest('hex');

    // 计算 SHA1
    const sha1Hash = crypto.createHash('sha1').update(fileBuffer).digest('hex');

    // 计算 SHA256
    const sha256Hash = crypto.createHash('sha256').update(fileBuffer).digest('hex');

    // 获取文件大小
    const fileSizeInBytes = fs.statSync(filePath).size;
    const fileSizeFormatted = formatFileSize(fileSizeInBytes);

    return {
      md5: md5Hash,
      sha1: sha1Hash,
      sha256: sha256Hash,
      fileSize: fileSizeFormatted,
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

// 获取 APK 签名信息
function getApkSignature(apkPath) {
  return new Promise((resolve, reject) => {
    const baseDir = getTempDir();

    // 创建临时目录
    const tempDir = path.join(baseDir, `apk_signature_${Date.now()}`);
    try {
      if (!fs.existsSync(tempDir)) {
        fs.mkdirSync(tempDir, {recursive: true});
      }

      // 尝试使用 keytool 获取签名信息
      exec(`keytool -printcert -jarfile "${apkPath}"`, (error, stdout, stderr) => {
        if (!error) {
          // 解析 keytool 输出
          const signatureInfo = parseKeytoolOutput(stdout);
          resolve(signatureInfo);
          return;
        }

        // 如果 keytool 失败，尝试使用 apksigner
        exec(`apksigner verify --print-certs "${apkPath}"`, (error2, stdout2, stderr2) => {
          if (!error2) {
            // 解析 apksigner 输出
            const signatureInfo = parseApksignerOutput(stdout2);
            resolve(signatureInfo);
            return;
          }

          // 如果 apksigner 也失败，尝试使用 jarsigner
          exec(`jarsigner -verify -verbose -certs "${apkPath}"`, (error3, stdout3, stderr3) => {
            if (!error3) {
              // 解析 jarsigner 输出
              const signatureInfo = parseJarsignerOutput(stdout3);
              resolve(signatureInfo);
              return;
            }

            // 如果所有方法都失败，尝试使用 adb 的方法
            // 1. 解压 APK 到临时目录
            exec(`unzip -q "${apkPath}" -d "${tempDir}"`, (error4, stdout4, stderr4) => {
              if (error4) {
                reject('无法解压 APK 文件');
                return;
              }

              // 2. 检查签名文件
              const rsaFiles = findSignatureFiles(tempDir);
              if (rsaFiles.length === 0) {
                reject('找不到签名文件');
                return;
              }

              // 3. 读取签名文件并计算哈希值
              try {
                const signatureInfo = calculateSignatureHashes(rsaFiles[0]);
                resolve(signatureInfo);
              } catch (error) {
                reject('计算签名哈希值失败');
              } finally {
                // 清理临时目录
                try {
                  if (fs.existsSync(tempDir)) {
                    fs.rmSync(tempDir, {recursive: true, force: true});
                  }
                } catch (e) {
                  console.error('清理临时目录失败: ', e);
                }
              }
            });
          });
        });
      });
    } catch (error) {
      reject(error);
    }
  });
}

// 查找签名文件
function findSignatureFiles(dir) {
  const metaInfDir = path.join(dir, 'META-INF');
  if (!fs.existsSync(metaInfDir)) {
    return [];
  }

  const files = fs.readdirSync(metaInfDir);
  return files
    .filter(file => file.endsWith('.RSA') || file.endsWith('.DSA') || file.endsWith('.EC'))
    .map(file => path.join(metaInfDir, file));
}

// 计算签名文件的哈希值
function calculateSignatureHashes(signatureFile) {
  const fileBuffer = fs.readFileSync(signatureFile);

  // 计算 MD5
  const md5Hash = crypto.createHash('md5').update(fileBuffer).digest('hex');

  // 计算 SHA1
  const sha1Hash = crypto.createHash('sha1').update(fileBuffer).digest('hex');

  // 计算 SHA256
  const sha256Hash = crypto.createHash('sha256').update(fileBuffer).digest('hex');

  return {
    signatureMd5: md5Hash,
    signatureSha1: sha1Hash,
    signatureSha256: sha256Hash
  };
}

// 解析 keytool 输出
function parseKeytoolOutput(output) {
  let md5 = '未知';
  let sha1 = '未知';
  let sha256 = '未知';

  // 尝试提取 SHA1 指纹
  const sha1Match = output.match(/SHA1: ([0-9A-F:]+)/i);
  if (sha1Match) {
    sha1 = sha1Match[1].replace(/:/g, '').toLowerCase();
  }

  // 尝试提取 SHA256 指纹
  const sha256Match = output.match(/SHA256: ([0-9A-F:]+)/i);
  if (sha256Match) {
    sha256 = sha256Match[1].replace(/:/g, '').toLowerCase();
  }

  // 尝试提取 MD5 指纹
  const md5Match = output.match(/MD5: ([0-9A-F:]+)/i);
  if (md5Match) {
    md5 = md5Match[1].replace(/:/g, '').toLowerCase();
  }

  return {
    signatureMd5: md5,
    signatureSha1: sha1,
    signatureSha256: sha256
  };
}

// 解析 apksigner 输出
function parseApksignerOutput(output) {
  let md5 = '未知';
  let sha1 = '未知';
  let sha256 = '未知';

  // 尝试提取 SHA-1 指纹
  const sha1Match = output.match(/SHA-1: ([0-9a-f:]+)/i);
  if (sha1Match) {
    sha1 = sha1Match[1].replace(/:/g, '').toLowerCase();
  }

  // 尝试提取 SHA-256 指纹
  const sha256Match = output.match(/SHA-256: ([0-9a-f:]+)/i);
  if (sha256Match) {
    sha256 = sha256Match[1].replace(/:/g, '').toLowerCase();
  }

  // 尝试提取 MD5 指纹
  const md5Match = output.match(/MD5: ([0-9a-f:]+)/i);
  if (md5Match) {
    md5 = md5Match[1].replace(/:/g, '').toLowerCase();
  }

  return {
    signatureMd5: md5,
    signatureSha1: sha1,
    signatureSha256: sha256
  };
}

// 解析 jarsigner 输出
function parseJarsignerOutput(output) {
  // jarsigner 输出格式较复杂，这里简化处理
  return {
    signatureMd5: '未能从 jarsigner 提取',
    signatureSha1: '未能从 jarsigner 提取',
    signatureSha256: '未能从 jarsigner 提取'
  };
}

// 解析 APK 信息
function parseApkInfo(output) {
  const info = {
    packageName: '',
    versionName: '',
    versionCode: '',
    sdkVersion: '',
    targetSdkVersion: '',
    appName: '',
    permissions: []
  };

  const packageMatch = output.match(/package: name='([^']+)'/);
  if (packageMatch) info.packageName = packageMatch[1];

  const versionNameMatch = output.match(/versionName='([^']+)'/);
  if (versionNameMatch) info.versionName = versionNameMatch[1];

  const versionCodeMatch = output.match(/versionCode='([^']+)'/);
  if (versionCodeMatch) info.versionCode = versionCodeMatch[1];

  const sdkVersionMatch = output.match(/sdkVersion:'([^']+)'/);
  if (sdkVersionMatch) info.sdkVersion = sdkVersionMatch[1];

  const targetSdkMatch = output.match(/targetSdkVersion:'([^']+)'/);
  if (targetSdkMatch) info.targetSdkVersion = targetSdkMatch[1];

  const appNameMatch = output.match(/application-label:'([^']+)'/);
  if (appNameMatch) info.appName = appNameMatch[1];

  // 提取权限
  const permissionRegex = /uses-permission: name='([^']+)'/g;
  let permissionMatch;
  while ((permissionMatch = permissionRegex.exec(output)) !== null) {
    info.permissions.push(permissionMatch[1]);
  }

  return info;
}

// 提取 APK 图标
function getApkIcon(apkPath, existingBadgingInfo = null) {
  return new Promise(async (resolve, reject) => {
    const baseDir = getTempDir();
    const tempDir = path.join(baseDir, `apk_icon_${Date.now()}`);
    const aaptCommand = getAaptCommand();

    // 创建临时目录
    try {
      if (!fs.existsSync(tempDir)) {
        fs.mkdirSync(tempDir, {recursive: true});
      }

      console.log('开始提取 APK 图标: ', apkPath);

      // 获取 badging 信息（如果没有提供）
      let badgingInfo = existingBadgingInfo;
      if (!badgingInfo) {
        badgingInfo = await getApkBadgingInfo(apkPath);
      }

      if (!badgingInfo.success) {
        console.error('无法获取 APK 信息: ', badgingInfo.error);
        cleanup(tempDir);
        resolve(null);
        return;
      }

      console.log('成功获取 APK 信息，开始查找图标...');

      const stdout = badgingInfo.stdout;

      // 优先从高分辨率开始匹配
      const iconMatchPatterns = [
        // 高到低分辨率的图标
        /application-icon-640(?:dpi)?:'([^']+\.(?:png|jpg|jpeg|webp))'/i,  // xxxhdpi
        /application-icon-480(?:dpi)?:'([^']+\.(?:png|jpg|jpeg|webp))'/i,  // xxhdpi
        /application-icon-320(?:dpi)?:'([^']+\.(?:png|jpg|jpeg|webp))'/i,  // xhdpi
        /application-icon-240(?:dpi)?:'([^']+\.(?:png|jpg|jpeg|webp))'/i,  // hdpi
        /application-icon-160(?:dpi)?:'([^']+\.(?:png|jpg|jpeg|webp))'/i,  // mdpi
        /application-icon-120(?:dpi)?:'([^']+\.(?:png|jpg|jpeg|webp))'/i,  // ldpi

        // 基本图标（无分辨率标识）
        /application-icon:'([^']+\.(?:png|jpg|jpeg|webp))'/i,

        // 任意分辨率但不包括 XML
        /application-icon-[0-9]+(?:dpi)?:'([^']+\.(?:png|jpg|jpeg|webp))'/i
      ];

      // 查找有效的图标
      let iconPath = null;

      // 从匹配模式中查找图标路径
      for (const pattern of iconMatchPatterns) {
        const match = stdout.match(pattern);
        if (match && match[1] && !match[1].endsWith('.xml')) {
          iconPath = match[1];
          console.log('找到图标路径: ', iconPath);
          break;
        }
      }

      console.log('未找到直接可用的图标，正在根据 ic_launcher 或 icon 查找图标文件...');
      if (!iconPath) {
        try {
          // 分别查找 ic_launcher 和 icon，然后合并结果
          let key = '';
          let resourceOutput = '';
          try {
            // 先尝试查找 ic_launcher
            resourceOutput = execSync(`${aaptCommand} dump --values resources "${apkPath}" | grep -i "/ic_launcher:" -C1`, {encoding: 'utf8'});
            key = '/ic_launcher:';
            console.log('ic_launcher 查找结果:', resourceOutput);
          } catch (e) {
            console.log('未找到 ic_launcher 图标');
          }

          // 如果没有 ic_launcher 结果，尝试查找 icon
          if (!resourceOutput || resourceOutput.trim() === '') {
            try {
              resourceOutput = execSync(`${aaptCommand} dump --values resources "${apkPath}" | grep -i "/icon:" -C1`, {encoding: 'utf8'});
              key = '/icon:';
              console.log('icon 查找结果:', resourceOutput);
            } catch (e) {
              console.log('未找到 icon 图标');
            }
          }

          // 匹配格式：resource xxx/ic_launcher: 或 xxx/icon: 及下一行包含的图片路径
          let imgMatch = null;

          // 优先匹配高分辨率
          const dpiPriority = ['xxxhdpi', 'xxhdpi', 'xhdpi', 'hdpi', 'mdpi', 'ldpi'];

          for (const dpi of dpiPriority) {
            // 匹配特定分辨率的图标
            const dpiRegex = new RegExp(`config ${dpi}:[\\s\\S]*?${key}[^\\n]*\\n[^\\n]*"([^"]+\\.(png|jpg|jpeg|gif|webp|bmp))"`, 'i');
            imgMatch = resourceOutput.match(dpiRegex);
            if (imgMatch) {
              console.log(`找到 ${dpi} 分辨率的图标: ${imgMatch[1]}`);
              break;
            }
          }

          // 如果特定 DPI 没找到，尝试匹配任何包含图标标识的行
          if (!imgMatch) {
            const genericRegex = new RegExp(`${key}[^\\n]*\\n[^\\n]*"([^"]+\\.(png|jpg|jpeg|gif|webp|bmp))"`, 'i');
            imgMatch = resourceOutput.match(genericRegex);
          }

          if (imgMatch) {
            const imgPath = imgMatch[1];
            console.log(`找到图标: ${imgPath}`);

            // 解压图标文件
            try {
              execSync(`unzip -q "${apkPath}" "${imgPath}" -d "${tempDir}"`, {encoding: 'utf8'});
              const extractedIconPath = path.join(tempDir, imgPath);

              if (fs.existsSync(extractedIconPath)) {
                console.log(`成功提取 APK 的图标文件: ${imgPath}`);
                iconPath = extractedIconPath;
              }
            } catch (err) {
              console.error(`解压 APK 的图标文件失败 (${imgPath}):`, err);
            }
          } else {
            console.log('通过资源 ID 未找到匹配的图标文件路径');
          }
        } catch (err) {
          console.error('使用 aapt 解析资源失败:', err);
        }
      }

      // 检查是否已经找到图标，如果没有则返回 null
      if (!iconPath) {
        console.log('无法找到任何有效图标');
        cleanup(tempDir);
        resolve(null);
        return;
      }

      console.log('提取图标: ', iconPath);

      // 检查图标路径是否是绝对路径（从临时目录中解压的）
      if (iconPath.startsWith(tempDir)) {
        // 已经解压的文件，直接处理
        const result = await processImageFile(iconPath, tempDir);
        resolve(result);
      } else {
        // 需要从 APK 中解压
        exec(`unzip -q "${apkPath}" "${iconPath}" -d "${tempDir}"`, async (unzipError) => {
          if (unzipError) {
            console.error('解压图标文件失败: ', unzipError);
            cleanup(tempDir);
            resolve(null);
            return;
          }

          const extractedIconPath = path.join(tempDir, iconPath);
          if (!fs.existsSync(extractedIconPath)) {
            console.error('找不到解压后的图标: ', extractedIconPath);
            cleanup(tempDir);
            resolve(null);
            return;
          }

          const result = await processImageFile(extractedIconPath, tempDir);
          resolve(result);
        });
      }
    } catch (error) {
      console.error('提取 APK 图标过程中出错: ', error);
      // 尝试清理
      cleanup(tempDir);
      resolve(null);
    }
  });
}

// 处理图像文件并转换为 Base64
function processImageFile(filePath, tempDir) {
  return new Promise((resolve, reject) => {
    console.log('处理图像文件: ', filePath);

    try {
      // 检查文件是否存在
      if (!fs.existsSync(filePath)) {
        console.error('图标文件不存在: ', filePath);
        cleanup(tempDir);
        resolve(null);
        return;
      }

      // 跳过不支持的格式
      if (filePath.endsWith('.xml')) {
        console.log('跳过不支持的格式: ', filePath);
        cleanup(tempDir);
        resolve(null);
        return;
      }

      // 读取图标文件
      const iconData = fs.readFileSync(filePath);

      // 验证图像数据
      if (!validateImageData(iconData)) {
        console.error('无效的图像数据');
        cleanup(tempDir);
        resolve(null);
        return;
      }

      // 确定 MIME 类型
      let mimeType = 'image/png';
      const ext = path.extname(filePath).toLowerCase();
      if (ext === '.jpg' || ext === '.jpeg') {
        mimeType = 'image/jpeg';
      } else if (ext === '.webp') {
        mimeType = 'image/webp';
      }

      // 转换为 Base64
      const iconBase64 = `data:${mimeType};base64,${iconData.toString('base64')}`;
      console.log('成功提取图标，Base64 长度: ', iconBase64.length);

      // 清理并返回结果
      cleanup(tempDir);
      resolve(iconBase64);
    } catch (error) {
      console.error('处理图像文件时出错: ', error);
      cleanup(tempDir);
      resolve(null);
    }
  });
}

// 验证图像数据
function validateImageData(data) {
  if (!data || data.length < 10) {
    return false;
  }

  // 检查文件头判断图像类型
  return (
    // PNG 文件头
    (data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4E && data[3] === 0x47) ||
    // JPEG 文件头
    (data[0] === 0xFF && data[1] === 0xD8) ||
    // WEBP 文件头 (RIFF....WEBP)
    (data[0] === 0x52 && data[1] === 0x49 && data[2] === 0x46 && data[3] === 0x46 &&
      data[8] === 0x57 && data[9] === 0x45 && data[10] === 0x42 && data[11] === 0x50)
  );
}

// 清理临时目录
function cleanup(tempDir) {
  try {
    if (tempDir && fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, {recursive: true, force: true});
    }
  } catch (e) {
    console.error('清理临时目录失败: ', e);
  }
}

// 分析 APK 并显示信息的公共函数
function analyzeApk(apkPath) {
  // 清除之前的错误信息
  const apkCard = document.querySelector('#analyze-apk .card');
  const previousMessages = apkCard.querySelectorAll('.alert-danger, .alert-success');
  previousMessages.forEach(message => message.remove());

  // 隐藏之前的结果
  document.getElementById('apk-info').style.display = 'none';
  
  // 禁用选择文件和重新分析按钮
  const selectBtn = document.getElementById('select-analyze-apk');
  const reanalyzeBtn = document.getElementById('reanalyze-apk-btn');
  if (selectBtn) selectBtn.disabled = true;
  if (reanalyzeBtn) reanalyzeBtn.disabled = true;

  // 显示加载中
  const {showLoading, removeLoading, showError, formatHash} = require('./utils');
  showLoading(apkCard, '正在分析 APK 文件...');

  // 使用 getInfo 获取应用信息
  return getApkInfo(apkPath)
    .then(info => {
      // 移除加载提示
      removeLoading();
      
      // 启用选择文件和重新分析按钮
      if (selectBtn) selectBtn.disabled = false;
      if (reanalyzeBtn) {
        reanalyzeBtn.disabled = false;
        reanalyzeBtn.dataset.apkPath = apkPath;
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
      // 移除加载提示
      removeLoading();
      
      // 启用选择文件和重新分析按钮
      if (selectBtn) selectBtn.disabled = false;
      if (reanalyzeBtn) reanalyzeBtn.disabled = false;

      // 显示错误信息（不会自动移除）
      showError(apkCard, '分析失败: ' + error, 0); // 0 表示不自动移除
      console.error('分析 APK 出错:', error);
      throw error; // 继续抛出错误以便调用者处理
    });
}

// 检查是否存在独立的icon.png并优先使用它
function checkAndUseIconPng(tempDir, apkInfo) {
  // 检查是否存在icon.png，优先使用它作为图标
  const iconPath = path.join(tempDir, 'icon.png');
  if (fs.existsSync(iconPath)) {
    try {
      console.log(`找到独立的icon.png，使用它作为应用图标: ${iconPath}`);
      const iconData = fs.readFileSync(iconPath);
      if (validateImageData(iconData)) {
        apkInfo.iconBase64 = `data:image/png;base64,${iconData.toString('base64')}`;
        return true;
      }
    } catch (iconError) {
      console.error('读取icon.png出错:', iconError);
    }
  }
  return false;
}

// 提取并分析 APKS 文件
function getApksFileInfo(packagePath) {
  return new Promise(async (resolve, reject) => {
    try {
      // 创建临时目录
      const baseDir = getTempDir();
      const tempDir = path.join(baseDir, `androbox_apks_${Date.now()}`);
      fs.mkdirSync(tempDir, {recursive: true});

      console.log('正在解压 APKS 文件到临时目录...');

      // 解压文件
      const zip = new AdmZip(packagePath);
      zip.extractAllTo(tempDir, true);

      // 查找主 APK 文件
      let baseApkFile = '';

      // 查找 base.apk
      const baseApkPath = path.join(tempDir, 'base.apk');
      if (fs.existsSync(baseApkPath)) {
        baseApkFile = baseApkPath;
        console.log('找到主 APK: base.apk');
      } else {
        // 查找所有 APK 文件
        const apkFiles = findAllApksInDirectory(tempDir);

        if (apkFiles.length > 0) {
          // 使用第一个 APK 文件
          baseApkFile = apkFiles[0];
          console.log('使用发现的第一个 APK 文件:', baseApkFile);
        }
      }

      if (!baseApkFile || !fs.existsSync(baseApkFile)) {
        cleanup(tempDir);
        reject(new Error('APKS 文件中未找到有效的 APK 文件'));
        return;
      }

      // 分析找到的 APK 文件
      console.log('开始分析从 APKS 中提取的 APK:', baseApkFile);
      const apkInfo = await getApkFileInfo(baseApkFile);

      // 检查是否存在独立的icon.png
      checkAndUseIconPng(tempDir, apkInfo);

      // 添加原始包文件大小信息
      const originalPackageSize = fs.statSync(packagePath).size;
      apkInfo.originalPackageSize = formatFileSize(originalPackageSize);
      apkInfo.originalPackagePath = packagePath;
      apkInfo.packageType = 'APKS';

      // 清理临时目录
      cleanup(tempDir);

      // 返回分析结果
      resolve(apkInfo);
    } catch (error) {
      console.error('分析 APKS 文件时出错:', error);
      reject(error);
    }
  });
}

// 提取并分析 APKM 文件
function getApkmFileInfo(packagePath) {
  return new Promise(async (resolve, reject) => {
    try {
      // 创建临时目录
      const baseDir = getTempDir();
      const tempDir = path.join(baseDir, `androbox_apkm_${Date.now()}`);
      fs.mkdirSync(tempDir, {recursive: true});

      console.log('正在解压 APKM 文件到临时目录...');

      // 解压文件
      const zip = new AdmZip(packagePath);
      zip.extractAllTo(tempDir, true);

      // 查找主 APK 文件
      let baseApkFile = '';

      // 查找 base.apk
      const baseApkPath = path.join(tempDir, 'base.apk');
      if (fs.existsSync(baseApkPath)) {
        baseApkFile = baseApkPath;
        console.log('找到主 APK: base.apk');
      } else {
        // 查找所有 APK 文件
        const apkFiles = findAllApksInDirectory(tempDir);

        if (apkFiles.length > 0) {
          // 使用第一个 APK 文件
          baseApkFile = apkFiles[0];
          console.log('使用发现的第一个 APK 文件:', baseApkFile);
        }
      }

      if (!baseApkFile || !fs.existsSync(baseApkFile)) {
        cleanup(tempDir);
        reject(new Error('APKM 文件中未找到有效的 APK 文件'));
        return;
      }

      // 分析找到的 APK 文件
      console.log('开始分析从 APKM 中提取的 APK:', baseApkFile);
      const apkInfo = await getApkFileInfo(baseApkFile);

      // 检查是否存在独立的icon.png
      checkAndUseIconPng(tempDir, apkInfo);

      // 添加原始包文件大小信息
      const originalPackageSize = fs.statSync(packagePath).size;
      apkInfo.originalPackageSize = formatFileSize(originalPackageSize);
      apkInfo.originalPackagePath = packagePath;
      apkInfo.packageType = 'APKM';

      // 清理临时目录
      cleanup(tempDir);

      // 返回分析结果
      resolve(apkInfo);
    } catch (error) {
      console.error('分析 APKM 文件时出错:', error);
      reject(error);
    }
  });
}

// 提取并分析 XAPK 文件
function getXapkFileInfo(packagePath) {
  return new Promise(async (resolve, reject) => {
    try {
      // 创建临时目录
      const baseDir = getTempDir();
      const tempDir = path.join(baseDir, `androbox_xapk_${Date.now()}`);
      fs.mkdirSync(tempDir, {recursive: true});

      console.log('正在解压 XAPK 文件到临时目录...');

      // 解压文件
      const zip = new AdmZip(packagePath);
      zip.extractAllTo(tempDir, true);

      // 查找主 APK 文件
      let baseApkFile = '';

      // XAPK 可能有 manifest.json 描述主 APK
      try {
        const manifestPath = path.join(tempDir, 'manifest.json');
        if (fs.existsSync(manifestPath)) {
          const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

          // 尝试从清单中获取主 APK 路径
          if (manifest.split_apks && Array.isArray(manifest.split_apks)) {
            const baseApk = manifest.split_apks.find(apk => apk.id === 'base');
            if (baseApk && baseApk.file) {
              baseApkFile = path.join(tempDir, baseApk.file);
              console.log('从 XAPK 清单找到主 APK:', baseApk.file);
            }
          } else if (manifest.package_name && manifest.name) {
            // 清单中可能有其他格式的信息
            console.log('XAPK 清单包含包名信息:', manifest.package_name);
          }
        }
      } catch (manifestError) {
        console.error('读取 XAPK 清单文件失败:', manifestError);
      }

      // 如果没有找到主 APK，查找 base.apk 或任意其他 APK
      if (!baseApkFile || !fs.existsSync(baseApkFile)) {
        const baseApkPath = path.join(tempDir, 'base.apk');
        if (fs.existsSync(baseApkPath)) {
          baseApkFile = baseApkPath;
          console.log('找到主 APK: base.apk');
        } else {
          // 查找所有 APK 文件
          const apkFiles = findAllApksInDirectory(tempDir);

          if (apkFiles.length > 0) {
            // 使用第一个 APK 文件
            baseApkFile = apkFiles[0];
            console.log('使用发现的第一个 APK 文件:', baseApkFile);
          }
        }
      }

      if (!baseApkFile || !fs.existsSync(baseApkFile)) {
        cleanup(tempDir);
        reject(new Error('XAPK 文件中未找到有效的 APK 文件'));
        return;
      }

      // 分析找到的 APK 文件
      console.log('开始分析从 XAPK 中提取的 APK:', baseApkFile);
      const apkInfo = await getApkFileInfo(baseApkFile);

      // 检查是否存在独立的icon.png
      checkAndUseIconPng(tempDir, apkInfo);

      // 添加原始包文件大小信息
      const originalPackageSize = fs.statSync(packagePath).size;
      apkInfo.originalPackageSize = formatFileSize(originalPackageSize);
      apkInfo.originalPackagePath = packagePath;
      apkInfo.packageType = 'XAPK';

      // 清理临时目录
      cleanup(tempDir);

      // 返回分析结果
      resolve(apkInfo);
    } catch (error) {
      console.error('分析 XAPK 文件时出错:', error);
      reject(error);
    }
  });
}

// 在目录中递归查找所有 APK 文件
function findAllApksInDirectory(dir) {
  let results = [];

  const list = fs.readdirSync(dir);

  for (const file of list) {
    const filePath = path.join(dir, file);
    const stat = fs.statSync(filePath);

    if (stat.isDirectory()) {
      // 递归搜索子目录
      results = results.concat(findAllApksInDirectory(filePath));
    } else if (file.toLowerCase().endsWith('.apk')) {
      results.push(filePath);
    }
  }

  return results;
}

// 获取各种类型 APK 文件的信息的通用方法
function getApkInfo(apkPath) {
  return new Promise(async (resolve, reject) => {
    try {
      // 获取文件扩展名
      const filename = apkPath.split(/[\\/]/).pop();
      const extension = filename.toLowerCase().split('.').pop();

      // 根据文件类型选择分析方法
      let infoPromise;

      switch (extension) {
        case 'apk':
          infoPromise = getApkFileInfo(apkPath);
          break;
        case 'apks':
          infoPromise = getApksFileInfo(apkPath);
          break;
        case 'apkm':
          infoPromise = getApkmFileInfo(apkPath);
          break;
        case 'xapk':
          infoPromise = getXapkFileInfo(apkPath);
          break;
        default:
          return reject(new Error(`不支持的文件格式: ${extension}`));
      }

      // 获取分析结果
      const info = await infoPromise;
      resolve(info);
    } catch (error) {
      console.error('获取应用信息出错:', error);
      reject(error);
    }
  });
}

module.exports = {
  analyzeApk,
  getApkInfo
};