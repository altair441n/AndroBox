const {execFile} = require('child_process');
const {getAdbPath, getAdbExecOptions} = require('./settings.js');

function compactAdbText(text) {
  return String(text || '').replace(/\s+/g, ' ').trim();
}

// Toast 给用户看，常见 ADB 英文对照成原因；对不上的原文照留
function formatAdbError(text, fallback) {
  const raw = compactAdbText(text);
  if (/connection refused/i.test(raw)) return '连接被拒绝，手机可能已关闭无线调试，或端口已经变了';
  if (/timed?\s*out|timeout/i.test(raw)) return '连接超时，请确认手机和电脑在同一个 Wi-Fi';
  if (/no route to host|network is unreachable|host is unreachable/i.test(raw)) {
    return '网络不可达，请确认手机和电脑在同一个 Wi-Fi';
  }
  if (/failed to authenticate|unauthorized/i.test(raw)) {
    return '设备未授权。请在手机上点允许，或打开「使用配对码配对设备」重新配对';
  }
  if (/failed to connect to|unable to connect/i.test(raw)) {
    return '连接失败，可能尚未配对或端口已变。无线调试请打开「使用配对码配对设备」后再扫';
  }
  if (/\boffline\b/i.test(raw)) return '设备已离线';
  if (/failed to pair|unable to pair/i.test(raw)) return '配对失败，请检查配对地址和配对码';
  if (/protocol fault|couldn't read status/i.test(raw)) return 'ADB 通信异常，请重试';
  if (/cannot bind|address already in use/i.test(raw)) return '端口被占用';
  if (/no devices\/emulators found|no devices found/i.test(raw)) return '没有已连接的设备';
  if (/more than one device/i.test(raw)) return '当前连接了多台设备，请先选定一台';
  if (/daemon.*(not running|failed to)/i.test(raw)) return 'ADB 服务未能启动';
  return raw || fallback || '未知错误';
}

function execAdbRaw(args, options = {}) {
  return new Promise(resolve => {
    execFile(
      getAdbPath(),
      args,
      getAdbExecOptions(options),
      (error, stdout, stderr) => {
        resolve({
          error,
          stdout: String(stdout || ''),
          stderr: String(stderr || '')
        });
      }
    );
  });
}

function execAdb(args, options = {}) {
  return execAdbRaw(args, options).then(({error, stdout, stderr}) => {
    const output = (stdout || stderr || '').trim();
    if (error) {
      error.details = output || error.message;
      throw error;
    }
    return output;
  });
}

async function execAdbOrThrow(args, fallback, options = {}) {
  try {
    return await execAdb(args, options);
  } catch (error) {
    throw new Error(formatAdbError(error.details || error.message, fallback));
  }
}

function withDevice(deviceId, args) {
  return deviceId ? ['-s', deviceId, ...args] : args.slice();
}

module.exports = {
  compactAdbText,
  formatAdbError,
  execAdbRaw,
  execAdb,
  execAdbOrThrow,
  withDevice
};
