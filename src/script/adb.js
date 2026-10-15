const {execFile} = require('child_process');
const {getAdbPath, getAdbExecOptions} = require('./settings.js');

function compactAdbText(text) {
  return String(text || '').replace(/\s+/g, ' ').trim();
}

// Toast 给用户看，常见 ADB 英文对照成原因；对不上的原文照留。
function formatAdbError(text, fallback) {
  const raw = compactAdbText(text);
  if (/connection refused/i.test(raw)) return '连接被拒绝';
  if (/timed?\s*out|timeout/i.test(raw)) return '连接超时';
  if (/no route to host|network is unreachable|host is unreachable/i.test(raw)) {
    return '网络不可达';
  }
  if (/failed to authenticate|unauthorized/i.test(raw)) return '设备未授权';
  if (/failed to connect to|unable to connect/i.test(raw)) return '连接失败';
  if (/\boffline\b/i.test(raw)) return '设备已离线';
  if (/failed to pair|unable to pair/i.test(raw)) return '配对失败';
  if (/protocol fault|couldn't read status/i.test(raw)) return 'ADB 通信异常';
  if (/cannot bind|address already in use/i.test(raw)) return '端口被占用';
  if (/no devices\/emulators found|no devices found/i.test(raw)) return '没有已连接的设备';
  if (/more than one device/i.test(raw)) return '当前连接了多台设备';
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
