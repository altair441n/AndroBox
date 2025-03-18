const fs = require('fs');
const path = require('path');
const { exec, execSync } = require('child_process');
const os = require('os');
const crypto = require('crypto');

// 获取 ADB 命令
function getAdbCommand() {
  // 如果用户设置了自定义路径，使用自定义路径
  const adbPath = utools.dbStorage.getItem('adbPath');
  return adbPath;
}

// 获取 AAPT 命令
function getAaptCommand() {
  // 如果用户设置了自定义路径，使用自定义路径
  const customAaptPath = utools.dbStorage.getItem('aaptPath');
  if (customAaptPath) {
    return customAaptPath;
  }
  // 否则直接使用 aapt 命令
  return 'aapt';
}

// 检查 adb 是否在环境变量中
function checkAdbInPath() {
  try {
    const adbCommand = getAdbCommand();
    // 使用 Node.js 的 child_process 执行命令
    const result = execSync(`${adbCommand} version`, { encoding: 'utf8' });
    return { installed: true, version: result.trim() };
  } catch (error) {
    return { installed: false, error: error.message };
  }
}

// 检查 aapt 是否在环境变量中
function checkAaptInPath() {
  try {
    const aaptCommand = getAaptCommand();
    // 使用 Node.js 的 child_process 执行命令
    const result = execSync(`${aaptCommand} version`, { encoding: 'utf8' });
    return { installed: true, version: result.trim() };
  } catch (error) {
    return { installed: false, error: error.message };
  }
}

// 获取设备属性
function getDeviceProperty(deviceId, property) {
  try {
    const adbCommand = getAdbCommand();
    // 使用 Node.js 的 child_process 执行命令
    const result = execSync(`${adbCommand} -s ${deviceId} shell getprop ${property}`, { encoding: 'utf8' });
    return result.trim();
  } catch (error) {
    return null;
  }
}

// 获取设备电池电量
function getDeviceBatteryLevel(deviceId) {
  try {
    const adbCommand = getAdbCommand();
    const result = execSync(`${adbCommand} -s ${deviceId} shell dumpsys battery | grep level`, { encoding: 'utf8' });
    const match = result.match(/level: (\d+)/);
    return match ? match[1] : null;
  } catch (error) {
    return null;
  }
}

// 获取设备屏幕分辨率
function getDeviceScreenResolution(deviceId) {
  try {
    const adbCommand = getAdbCommand();
    const result = execSync(`${adbCommand} -s ${deviceId} shell wm size`, { encoding: 'utf8' });
    const match = result.match(/Physical size: (\d+x\d+)/);
    return match ? match[1] : null;
  } catch (error) {
    return null;
  }
}

// 获取设备蓝牙名称
function getDeviceBluetoothName(deviceId) {
  try {
    const adbCommand = getAdbCommand();
    const result = execSync(`${adbCommand} -s ${deviceId} shell settings get secure bluetooth_name`, { encoding: 'utf8' });
    return result.trim() || null;
  } catch (error) {
    return null;
  }
}

// 获取连接的设备列表
function getConnectedDevices() {
  try {
    const adbCommand = getAdbCommand();
    // 使用 Node.js 的 child_process 执行命令
    const result = execSync(`${adbCommand} devices`, { encoding: 'utf8' });
    const lines = result.split('\n').filter(line => line.trim() !== '' && !line.includes('List of devices attached'));
    return lines.map(line => {
      const [id, status] = line.split('\t');
      // 获取设备详细信息
      const device = {
        id,
        status,
        androidVersion: getDeviceProperty(id, 'ro.build.version.release'),
        sdkVersion: getDeviceProperty(id, 'ro.build.version.sdk'),
        model: getDeviceProperty(id, 'ro.product.model'),
        manufacturer: getDeviceProperty(id, 'ro.product.manufacturer'),
        deviceName: getDeviceBluetoothName(id),
        // 添加更多设备信息
        cpuAbi: getDeviceProperty(id, 'ro.product.cpu.abi'),
        screenResolution: getDeviceScreenResolution(id),
        screenDensity: getDeviceProperty(id, 'ro.sf.lcd_density'),
        batteryLevel: getDeviceBatteryLevel(id)
      };
      return device;
    });
  } catch (error) {
    console.error('获取设备列表失败:', error);
    return [];
  }
}

// 安装 APK
function installApk(apkPath) {
  return new Promise((resolve, reject) => {
    const adbCommand = getAdbCommand();
    // 使用 Node.js 的 child_process 执行命令
    exec(`${adbCommand} install -r "${apkPath}"`, (error, stdout, stderr) => {
      if (error) {
        reject(error.message);
        return;
      }
      if (stderr) {
        reject(stderr);
        return;
      }
      resolve(stdout);
    });
  });
}

// 获取 APK 信息
function getApkInfo(apkPath) {
  return new Promise((resolve, reject) => {
    // 首先计算文件哈希值
    const fileHashes = calculateFileHashes(apkPath);
    
    // 提取 APK 图标
    extractApkIcon(apkPath)
      .then(iconBase64 => {
        // 获取 APK 签名信息
        getApkSignature(apkPath)
          .then(signatureInfo => {
            // 尝试使用 aapt 获取 APK 信息
            const aaptCommand = getAaptCommand();
            const adbCommand = getAdbCommand();
            
            exec(`${aaptCommand} dump badging "${apkPath}"`, (error, stdout, stderr) => {
              if (error) {
                // 如果 aapt 命令不存在，尝试使用 adb 的 aapt
                exec(`${adbCommand} shell pm dump "${apkPath}"`, (error2, stdout2, stderr2) => {
                  if (error2) {
                    // 如果两种方法都失败，尝试使用 adb 的 aapt2
                    exec(`${adbCommand} shell cmd package dump "${apkPath}"`, (error3, stdout3, stderr3) => {
                      if (error3) {
                        // 如果所有方法都失败，至少返回文件哈希值和签名信息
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
                      const info = parseApkInfo(stdout3);
                      resolve({...info, ...fileHashes, ...signatureInfo, iconBase64});
                    });
                    return;
                  }
                  const info = parseApkInfo(stdout2);
                  resolve({...info, ...fileHashes, ...signatureInfo, iconBase64});
                });
                return;
              }
              
              const info = parseApkInfo(stdout);
              resolve({...info, ...fileHashes, ...signatureInfo, iconBase64});
            });
          })
          .catch(error => {
            console.error('获取签名信息失败:', error);
            
            // 继续获取其他 APK 信息
            const aaptCommand = getAaptCommand();
            const adbCommand = getAdbCommand();
            
            exec(`${aaptCommand} dump badging "${apkPath}"`, (error, stdout, stderr) => {
              if (error) {
                // 如果 aapt 命令不存在，尝试使用 adb 的 aapt
                exec(`${adbCommand} shell pm dump "${apkPath}"`, (error2, stdout2, stderr2) => {
                  if (error2) {
                    // 如果两种方法都失败，尝试使用 adb 的 aapt2
                    exec(`${adbCommand} shell cmd package dump "${apkPath}"`, (error3, stdout3, stderr3) => {
                      if (error3) {
                        // 如果所有方法都失败，至少返回文件哈希值
                        resolve({
                          packageName: '无法解析',
                          versionName: '无法解析',
                          versionCode: '无法解析',
                          sdkVersion: '无法解析',
                          targetSdkVersion: '无法解析',
                          appName: path.basename(apkPath),
                          permissions: [],
                          ...fileHashes,
                          signatureMd5: '获取失败',
                          signatureSha1: '获取失败',
                          signatureSha256: '获取失败',
                          iconBase64
                        });
                        return;
                      }
                      const info = parseApkInfo(stdout3);
                      resolve({
                        ...info, 
                        ...fileHashes,
                        signatureMd5: '获取失败',
                        signatureSha1: '获取失败',
                        signatureSha256: '获取失败',
                        iconBase64
                      });
                    });
                    return;
                  }
                  const info = parseApkInfo(stdout2);
                  resolve({
                    ...info, 
                    ...fileHashes,
                    signatureMd5: '获取失败',
                    signatureSha1: '获取失败',
                    signatureSha256: '获取失败',
                    iconBase64
                  });
                });
                return;
              }
              
              const info = parseApkInfo(stdout);
              resolve({
                ...info, 
                ...fileHashes,
                signatureMd5: '获取失败',
                signatureSha1: '获取失败',
                signatureSha256: '获取失败',
                iconBase64
              });
            });
          });
      })
      .catch(error => {
        console.error('提取图标失败:', error);
        
        // 继续获取其他信息，但没有图标
        getApkSignature(apkPath)
          .then(signatureInfo => {
            // 尝试使用 aapt 获取 APK 信息
            const aaptCommand = getAaptCommand();
            const adbCommand = getAdbCommand();
            
            exec(`${aaptCommand} dump badging "${apkPath}"`, (error, stdout, stderr) => {
              if (error) {
                // 如果 aapt 命令不存在，尝试使用 adb 的 aapt
                exec(`${adbCommand} shell pm dump "${apkPath}"`, (error2, stdout2, stderr2) => {
                  if (error2) {
                    // 如果两种方法都失败，尝试使用 adb 的 aapt2
                    exec(`${adbCommand} shell cmd package dump "${apkPath}"`, (error3, stdout3, stderr3) => {
                      if (error3) {
                        // 如果所有方法都失败，至少返回文件哈希值和签名信息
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
                          iconBase64: null
                        });
                        return;
                      }
                      const info = parseApkInfo(stdout3);
                      resolve({...info, ...fileHashes, ...signatureInfo, iconBase64: null});
                    });
                    return;
                  }
                  const info = parseApkInfo(stdout2);
                  resolve({...info, ...fileHashes, ...signatureInfo, iconBase64: null});
                });
                return;
              }
              
              const info = parseApkInfo(stdout);
              resolve({...info, ...fileHashes, ...signatureInfo, iconBase64: null});
            });
          })
          .catch(error => {
            console.error('获取签名信息失败:', error);
            
            // 继续获取其他 APK 信息
            const aaptCommand = getAaptCommand();
            const adbCommand = getAdbCommand();
            
            exec(`${aaptCommand} dump badging "${apkPath}"`, (error, stdout, stderr) => {
              if (error) {
                // 如果 aapt 命令不存在，尝试使用 adb 的 aapt
                exec(`${adbCommand} shell pm dump "${apkPath}"`, (error2, stdout2, stderr2) => {
                  if (error2) {
                    // 如果两种方法都失败，尝试使用 adb 的 aapt2
                    exec(`${adbCommand} shell cmd package dump "${apkPath}"`, (error3, stdout3, stderr3) => {
                      if (error3) {
                        // 如果所有方法都失败，至少返回文件哈希值
                        resolve({
                          packageName: '无法解析',
                          versionName: '无法解析',
                          versionCode: '无法解析',
                          sdkVersion: '无法解析',
                          targetSdkVersion: '无法解析',
                          appName: path.basename(apkPath),
                          permissions: [],
                          ...fileHashes,
                          signatureMd5: '获取失败',
                          signatureSha1: '获取失败',
                          signatureSha256: '获取失败',
                          iconBase64: null
                        });
                        return;
                      }
                      const info = parseApkInfo(stdout3);
                      resolve({
                        ...info, 
                        ...fileHashes,
                        signatureMd5: '获取失败',
                        signatureSha1: '获取失败',
                        signatureSha256: '获取失败',
                        iconBase64: null
                      });
                    });
                    return;
                  }
                  const info = parseApkInfo(stdout2);
                  resolve({
                    ...info, 
                    ...fileHashes,
                    signatureMd5: '获取失败',
                    signatureSha1: '获取失败',
                    signatureSha256: '获取失败',
                    iconBase64: null
                  });
                });
                return;
              }
              
              const info = parseApkInfo(stdout);
              resolve({
                ...info, 
                ...fileHashes,
                signatureMd5: '获取失败',
                signatureSha1: '获取失败',
                signatureSha256: '获取失败',
                iconBase64: null
              });
            });
          });
      });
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
    console.error('计算文件哈希值时出错:', error);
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
    const adbCommand = getAdbCommand();
    const tempDir = os.tmpdir();
    const apkFileName = path.basename(apkPath);
    
    // 创建临时目录
    const tempApkDir = path.join(tempDir, `apk_signature_${Date.now()}`);
    try {
      if (!fs.existsSync(tempApkDir)) {
        fs.mkdirSync(tempApkDir, { recursive: true });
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
            exec(`unzip -q "${apkPath}" -d "${tempApkDir}"`, (error4, stdout4, stderr4) => {
              if (error4) {
                reject('无法解压 APK 文件');
                return;
              }
              
              // 2. 检查签名文件
              const rsaFiles = findSignatureFiles(tempApkDir);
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
                  fs.rmSync(tempApkDir, { recursive: true, force: true });
                } catch (e) {
                  console.error('清理临时目录失败:', e);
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

// 格式化文件大小
function formatFileSize(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(2) + ' KB';
  if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
  return (bytes / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
}

// 提取 APK 图标
function extractApkIcon(apkPath) {
  return new Promise((resolve, reject) => {
    const tempDir = os.tmpdir();
    const tempApkDir = path.join(tempDir, `apk_icon_${Date.now()}`);
    
    try {
      // 创建临时目录
      if (!fs.existsSync(tempApkDir)) {
        fs.mkdirSync(tempApkDir, { recursive: true });
      }
      
      // 尝试使用 aapt 提取图标
      const aaptCommand = getAaptCommand();
      exec(`${aaptCommand} dump badging "${apkPath}"`, (error, stdout, stderr) => {
        if (error) {
          // 如果 aapt 命令失败，尝试解压 APK 查找图标
          extractIconFromApk(apkPath, tempApkDir)
            .then(iconBase64 => resolve(iconBase64))
            .catch(error => reject(error))
            .finally(() => {
              // 清理临时目录
              try {
                fs.rmSync(tempApkDir, { recursive: true, force: true });
              } catch (e) {
                console.error('清理临时目录失败:', e);
              }
            });
          return;
        }
        
        // 从 aapt 输出中查找图标路径
        const iconPathMatch = stdout.match(/application-icon-[0-9]+:'([^']+)'/);
        if (!iconPathMatch) {
          // 如果找不到图标路径，尝试解压 APK 查找图标
          extractIconFromApk(apkPath, tempApkDir)
            .then(iconBase64 => resolve(iconBase64))
            .catch(error => reject(error))
            .finally(() => {
              // 清理临时目录
              try {
                fs.rmSync(tempApkDir, { recursive: true, force: true });
              } catch (e) {
                console.error('清理临时目录失败:', e);
              }
            });
          return;
        }
        
        // 解压 APK 并读取图标
        exec(`unzip -q "${apkPath}" "${iconPathMatch[1]}" -d "${tempApkDir}"`, (error, stdout, stderr) => {
          if (error) {
            reject('无法从 APK 中提取图标');
            return;
          }
          
          const iconPath = path.join(tempApkDir, iconPathMatch[1]);
          if (!fs.existsSync(iconPath)) {
            reject('找不到图标文件');
            return;
          }
          
          // 读取图标文件并转换为 Base64
          const iconData = fs.readFileSync(iconPath);
          const iconBase64 = `data:image/png;base64,${iconData.toString('base64')}`;
          
          resolve(iconBase64);
          
          // 清理临时目录
          try {
            fs.rmSync(tempApkDir, { recursive: true, force: true });
          } catch (e) {
            console.error('清理临时目录失败:', e);
          }
        });
      });
    } catch (error) {
      reject(error);
      
      // 清理临时目录
      try {
        fs.rmSync(tempApkDir, { recursive: true, force: true });
      } catch (e) {
        console.error('清理临时目录失败:', e);
      }
    }
  });
}

// 从解压的 APK 中查找图标
function extractIconFromApk(apkPath, tempApkDir) {
  return new Promise((resolve, reject) => {
    // 解压 APK
    exec(`unzip -q "${apkPath}" -d "${tempApkDir}"`, (error, stdout, stderr) => {
      if (error) {
        reject('无法解压 APK 文件');
        return;
      }
      
      // 查找可能的图标文件
      const iconPaths = [
        path.join(tempApkDir, 'res/drawable/icon.png'),
        path.join(tempApkDir, 'res/drawable-hdpi/icon.png'),
        path.join(tempApkDir, 'res/drawable-xhdpi/icon.png'),
        path.join(tempApkDir, 'res/drawable-xxhdpi/icon.png'),
        path.join(tempApkDir, 'res/drawable-xxxhdpi/icon.png'),
        path.join(tempApkDir, 'res/mipmap/icon.png'),
        path.join(tempApkDir, 'res/mipmap-hdpi/icon.png'),
        path.join(tempApkDir, 'res/mipmap-xhdpi/icon.png'),
        path.join(tempApkDir, 'res/mipmap-xxhdpi/icon.png'),
        path.join(tempApkDir, 'res/mipmap-xxxhdpi/icon.png'),
        path.join(tempApkDir, 'res/drawable/ic_launcher.png'),
        path.join(tempApkDir, 'res/drawable-hdpi/ic_launcher.png'),
        path.join(tempApkDir, 'res/drawable-xhdpi/ic_launcher.png'),
        path.join(tempApkDir, 'res/drawable-xxhdpi/ic_launcher.png'),
        path.join(tempApkDir, 'res/drawable-xxxhdpi/ic_launcher.png'),
        path.join(tempApkDir, 'res/mipmap/ic_launcher.png'),
        path.join(tempApkDir, 'res/mipmap-hdpi/ic_launcher.png'),
        path.join(tempApkDir, 'res/mipmap-xhdpi/ic_launcher.png'),
        path.join(tempApkDir, 'res/mipmap-xxhdpi/ic_launcher.png'),
        path.join(tempApkDir, 'res/mipmap-xxxhdpi/ic_launcher.png')
      ];
      
      // 查找第一个存在的图标文件
      for (const iconPath of iconPaths) {
        if (fs.existsSync(iconPath)) {
          // 读取图标文件并转换为 Base64
          const iconData = fs.readFileSync(iconPath);
          const iconBase64 = `data:image/png;base64,${iconData.toString('base64')}`;
          
          resolve(iconBase64);
          return;
        }
      }
      
      // 如果找不到预定义的图标，尝试查找任何可能的图标
      const findIconCommand = `find "${tempApkDir}/res" -name "*.png" | grep -i "icon\\|launcher" | head -1`;
      exec(findIconCommand, (error, stdout, stderr) => {
        if (error || !stdout.trim()) {
          reject('找不到图标文件');
          return;
        }
        
        const iconPath = stdout.trim();
        if (!fs.existsSync(iconPath)) {
          reject('找不到图标文件');
          return;
        }
        
        // 读取图标文件并转换为 Base64
        const iconData = fs.readFileSync(iconPath);
        const iconBase64 = `data:image/png;base64,${iconData.toString('base64')}`;
        
        resolve(iconBase64);
      });
    });
  });
}

// 导出功能到 window 对象
window.androbox = {
  checkAdbInPath,
  checkAaptInPath,
  getConnectedDevices,
  installApk,
  getApkInfo
}; 