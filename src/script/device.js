const {spawn} = require('child_process');
const {
  getAdbPath,
  getAdbEnv
} = require('./settings.js');
const {execAdb} = require('./adb.js');

function isTcpEndpoint(value) {
  return /^[^:\s]+:\d+$/.test(String(value || '').trim());
}

function guessWirelessMode(endpoint) {
  return /:5555$/.test(String(endpoint || '')) ? 'adb-wifi' : 'wireless-debug';
}

function resolveDeviceMode(device) {
  return device && device.mode || guessWirelessMode(device && device.endpoint);
}

function parseAdbDevicesOutput(output) {
  const devices = new Map();
  String(output || '').split(/\r?\n/).forEach(line => {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 2) return;
    const [id, status] = parts;
    if (!id || /^list$/i.test(id)) return;
    if (!/^(device|unauthorized|offline)$/.test(status)) return;
    devices.set(id, status);
  });
  return devices;
}

function getUsableDeviceIds(adbMap) {
  return [...adbMap.entries()]
    .filter(([, status]) => status === 'device')
    .map(([id]) => id);
}

// adb devices（async）
async function getAdbDevices() {
  try {
    const output = await execAdb(['devices'], {timeout: 3000});
    return parseAdbDevicesOutput(output);
  } catch (error) {
    return new Map();
  }
}

async function getDeviceSerial(deviceId) {
  try {
    const serial = await execAdb(['-s', deviceId, 'shell', 'getprop', 'ro.serialno'], {timeout: 3000});
    return serial.trim() || null;
  } catch (error) {
    return null;
  }
}

async function fetchDeviceProperty(deviceId, property) {
  try {
    const result = await execAdb(['-s', deviceId, 'shell', 'getprop', property], {timeout: 3000});
    return result.trim() || null;
  } catch (error) {
    return null;
  }
}

function parseTaggedShellOutput(output) {
  const map = {};
  String(output || '').split(/\r?\n/).forEach(line => {
    const match = /^__([A-Z]+)__=(.*)$/.exec(line.trim());
    if (match) map[match[1]] = match[2];
  });
  return map;
}

// 单次 shell 拉取设备详情（getprop / wm / dumpsys）
async function fetchDeviceDetails(deviceId) {
  const script = [
    'echo __RELEASE__=$(getprop ro.build.version.release)',
    'echo __SDK__=$(getprop ro.build.version.sdk)',
    'echo __MODEL__=$(getprop ro.product.model)',
    'echo __MANU__=$(getprop ro.product.manufacturer)',
    'echo __ABI__=$(getprop ro.product.cpu.abi)',
    'echo __DENSITY__=$(getprop ro.sf.lcd_density)',
    'echo __BT__=$(settings get secure bluetooth_name)',
    'echo __SIZE__=$(wm size 2>/dev/null | tr "\\n" " ")',
    'echo __BATT__=$(dumpsys battery 2>/dev/null | grep level: | head -n 1)'
  ].join(';');

  try {
    const output = await execAdb(['-s', deviceId, 'shell', script], {timeout: 5000});
    const props = parseTaggedShellOutput(output);
    const sizeMatch = String(props.SIZE || '').match(/(\d+x\d+)/);
    const batteryMatch = String(props.BATT || '').match(/level:\s*(\d+)/);
    return {
      androidVersion: props.RELEASE || null,
      sdkVersion: props.SDK || null,
      model: props.MODEL || null,
      manufacturer: props.MANU || null,
      deviceName: props.BT && props.BT !== 'null' ? props.BT : null,
      cpuAbi: props.ABI || null,
      screenResolution: sizeMatch ? sizeMatch[1] : null,
      screenDensity: props.DENSITY || null,
      batteryLevel: batteryMatch ? batteryMatch[1] : null
    };
  } catch (error) {
    return {
      androidVersion: null,
      sdkVersion: null,
      model: null,
      manufacturer: null,
      deviceName: null,
      cpuAbi: null,
      screenResolution: null,
      screenDensity: null,
      batteryLevel: null
    };
  }
}

function getConnectionKind(deviceId) {
  if (/^emulator-/.test(deviceId)) return '模拟器';
  if (isWirelessDebugAlias(deviceId)) return '无线调试';
  if (!isTcpEndpoint(deviceId)) return 'USB';

  // :5555 → ADB Wi-Fi；其余 TCP → 无线调试
  if (guessWirelessMode(deviceId) === 'adb-wifi') return 'ADB Wi-Fi';
  const remembered = require('./wireless').getRememberedWirelessDevices().find(item => item.endpoint === deviceId);
  if (remembered && remembered.mode === 'adb-wifi') return 'ADB Wi-Fi';
  return '无线调试';
}

// 获取当前可用设备详情
async function getConnectedDevices(adbMap = null) {
  try {
    const statusMap = adbMap || await getAdbDevices();
    const ids = getUsableDeviceIds(statusMap);
    const devices = await Promise.all(ids.map(async id => {
      const details = await fetchDeviceDetails(id);
      return {id, status: 'device', ...details};
    }));
    return devices;
  } catch (error) {
    console.error('获取设备列表失败: ', error);
    return [];
  }
}

function isWirelessDebugAlias(deviceId) {
  const id = String(deviceId || '');
  return /^adbd?-/i.test(id) || /adb-tls/i.test(id);
}

function parseAdbAliasSerial(deviceId) {
  // 从 adb devices ID 解析序列号，用于匹配历史；界面设备 ID 仍用原字符串
  const stripped = String(deviceId || '')
    .replace(/\._adb-tls-.*$/i, '')
    .replace(/[._]adbd?-tls-.*$/i, '');
  const match = /^adbd?-(.+)-[A-Za-z0-9]+$/i.exec(stripped);
  return match ? match[1] : null;
}

function isUsbDeviceId(deviceId) {
  if (!deviceId || /^emulator-/.test(deviceId)) return false;
  if (isTcpEndpoint(deviceId) || isWirelessDebugAlias(deviceId)) return false;
  return true;
}

function isAdbWifiTransport(deviceId) {
  return isTcpEndpoint(deviceId) && guessWirelessMode(deviceId) === 'adb-wifi';
}

function isWirelessDebugTransport(deviceId) {
  if (isWirelessDebugAlias(deviceId)) return true;
  return isTcpEndpoint(deviceId) && !isAdbWifiTransport(deviceId);
}

function resolvePreferredDeviceId(devices, preferredId) {
  if (!preferredId || !devices.length) return null;
  const exact = devices.find(device => device.id === preferredId);
  if (exact) return exact.id;

  const remembered = require('./wireless').getRememberedWirelessDevices().find(item => item.endpoint === preferredId);
  if (remembered && remembered.mode === 'adb-wifi') {
    const wifi = devices.find(device => device.id === remembered.endpoint);
    return wifi ? wifi.id : null;
  }

  const serial = (remembered && remembered.serial) || parseAdbAliasSerial(preferredId);
  if (!serial) return null;
  const matched = devices.find(device =>
    isWirelessDebugTransport(device.id) && parseAdbAliasSerial(device.id) === serial
  );
  return matched ? matched.id : null;
}

// 刷新设备列表：并发请求合并为串行；quiet 省略 loading，传输状态保持时复用详情
let deviceListRefreshInflight = null;
let deviceListRefreshQueued = null; // {preferredId, quiet}
let deviceMonitorRefreshTimer = null;
let lastDeviceListFingerprint = '';
let lastTransportSignature = '';
// 设备选择状态独立于 DOM；DOM 只负责渲染这个状态
const deviceState = {
  devices: [],
  selectedId: null
};

function buildTransportSignature(adbMap) {
  return [...adbMap.entries()]
    .map(([id, status]) => `${id}:${status}`)
    .sort()
    .join('|');
}

function buildDeviceListFingerprint(devices, selectedId) {
  return devices
    .map(device => [
      device.id,
      device.status || '',
      device.androidVersion || '',
      device.sdkVersion || '',
      device.model || '',
      device.manufacturer || '',
      device.deviceName || '',
      device.cpuAbi || '',
      device.screenResolution || '',
      device.batteryLevel || ''
    ].join('~'))
    .concat([`sel:${selectedId || ''}`])
    .join('|');
}

function getDeviceSnapshot() {
  return {
    selectedId: deviceState.selectedId,
    devices: deviceState.devices.map(device => ({
      id: device.id,
      deviceName: device.deviceName || null,
      model: device.model || null,
      connectionKind: getConnectionKind(device.id)
    }))
  };
}

const deviceChangeListeners = new Set();

function buildDevicePayload(extra = {}) {
  return Object.assign({
    selectedId: deviceState.selectedId,
    devices: deviceState.devices.map(device => Object.assign({}, device, {
      connectionKind: getConnectionKind(device.id)
    })),
    error: null,
    loading: false,
    quiet: false,
    unchanged: false,
    selectedChanged: false
  }, extra);
}

function onDevicesChanged(listener) {
  if (typeof listener !== 'function') return () => {};
  deviceChangeListeners.add(listener);
  return () => {
    deviceChangeListeners.delete(listener);
  };
}

function notifyDevicesChanged(extra = {}) {
  const payload = buildDevicePayload(extra);
  deviceChangeListeners.forEach(listener => {
    try {
      listener(payload);
    } catch (error) {
      console.error('通知设备状态变化失败:', error);
    }
  });
}

function selectDevice(deviceId) {
  if (!deviceId) return false;
  if (!deviceState.devices.some(device => device.id === deviceId)) return false;
  if (deviceState.selectedId === deviceId) return false;
  deviceState.selectedId = deviceId;
  lastDeviceListFingerprint = '';
  notifyDevicesChanged({selectedChanged: true});
  return true;
}

async function refreshDeviceList(preferredId = null, options = {}) {
  const quiet = options.quiet === true;

  if (deviceListRefreshInflight) {
    const prev = deviceListRefreshQueued || {preferredId: null, quiet: true};
    deviceListRefreshQueued = {
      preferredId: preferredId != null ? preferredId : prev.preferredId,
      quiet: prev.quiet && quiet
    };
    // await 覆盖当前 inflight 及 finally 排队的后续刷新
    return waitForDeviceListRefreshIdle();
  }

  if (!quiet) {
    notifyDevicesChanged({loading: true, quiet: false});
  }

  deviceListRefreshInflight = (async () => {
    const previousSelectedDeviceId = getSelectedDeviceId();
    try {
      const adbMap = await getAdbDevices();
      // 传输状态保持时复用现有设备详情
      if (quiet && preferredId == null) {
        const transportSig = buildTransportSignature(adbMap);
        if (transportSig === lastTransportSignature && lastDeviceListFingerprint) {
          return buildDevicePayload({quiet: true, unchanged: true});
        }
        lastTransportSignature = transportSig;
      }

      const devices = await getConnectedDevices(adbMap);

      if (devices.length === 0) {
        lastDeviceListFingerprint = '';
        lastTransportSignature = '';
        deviceState.devices = [];
        deviceState.selectedId = null;
        const selectedChanged = Boolean(previousSelectedDeviceId);
        notifyDevicesChanged({quiet, selectedChanged});
        return buildDevicePayload({quiet, selectedChanged});
      }

      if (!quiet || preferredId != null) {
        lastTransportSignature = buildTransportSignature(
          new Map(devices.map(device => [device.id, device.status || 'device']))
        );
      }

      const selectedId = chooseDeviceId(devices, preferredId, previousSelectedDeviceId);
      deviceState.devices = devices;
      deviceState.selectedId = selectedId;

      const fingerprint = buildDeviceListFingerprint(devices, selectedId);
      const selectedChanged = selectedId !== previousSelectedDeviceId;

      if (quiet && fingerprint === lastDeviceListFingerprint) {
        notifyDevicesChanged({quiet: true, unchanged: true, selectedChanged});
        return buildDevicePayload({quiet: true, unchanged: true, selectedChanged});
      }
      lastDeviceListFingerprint = fingerprint;

      notifyDevicesChanged({quiet, unchanged: false, selectedChanged});
      return buildDevicePayload({quiet, unchanged: false, selectedChanged});
    } catch (error) {
      console.error('刷新设备列表出错: ', error);
      notifyDevicesChanged({
        quiet,
        error: (error && (error.details || error.message)) || '获取设备列表失败，请检查 ADB 连接。',
        selectedChanged: getSelectedDeviceId() !== previousSelectedDeviceId
      });
      return buildDevicePayload({quiet, error: error && error.message || '获取设备列表失败'});
    }
  })().finally(() => {
    deviceListRefreshInflight = null;
    if (deviceListRefreshQueued !== null) {
      const queued = deviceListRefreshQueued;
      deviceListRefreshQueued = null;
      refreshDeviceList(queued.preferredId, {quiet: queued.quiet});
    }
  });

  return deviceListRefreshInflight;
}

async function waitForDeviceListRefreshIdle() {
  while (deviceListRefreshInflight) {
    await deviceListRefreshInflight;
    // finally 可能立刻再开一轮 refresh
    await Promise.resolve();
  }
}

function getSelectedDeviceId() {
  return deviceState.selectedId;
}

// 冷启动时，功能指令可能早于第一次设备刷新。未完成前先挂起解析。
// finishDeviceStartup 必须保持同一个函数，preload 取出的是导出时的引用。
let deviceStartupReady = Promise.resolve();
let releaseDeviceStartup = () => {};

function beginDeviceStartup() {
  deviceStartupReady = new Promise(resolve => {
    releaseDeviceStartup = resolve;
  });
}

function finishDeviceStartup() {
  const release = releaseDeviceStartup;
  releaseDeviceStartup = () => {};
  release();
}

function chooseDeviceId(devices, preferredId = null, currentId = null) {
  const preferred = resolvePreferredDeviceId(devices, preferredId);
  if (preferred) return preferred;

  const current = resolvePreferredDeviceId(devices, currentId);
  if (current) return current;

  return devices[0] ? devices[0].id : null;
}

// 设备状态由统一选择逻辑维护，目标设备解析不依赖 DOM
async function resolveTargetDeviceId(explicitId = null) {
  if (explicitId) return explicitId;

  await deviceStartupReady;
  if (deviceListRefreshInflight) await waitForDeviceListRefreshIdle();

  const adbMap = await getAdbDevices();
  const devices = getUsableDeviceIds(adbMap)
    .map(id => ({id, status: 'device'}));
  const selectedId = chooseDeviceId(devices, null, deviceState.selectedId);

  if (selectedId) {
    const stateHasDevice = deviceState.devices.some(device => device.id === selectedId);
    const stateIds = deviceState.devices.map(device => device.id).sort().join('|');
    const currentIds = devices.map(device => device.id).sort().join('|');
    deviceState.selectedId = selectedId;
    if (!stateHasDevice || stateIds !== currentIds) {
      refreshDeviceList(selectedId, {quiet: true}).catch(error => {
        console.error('同步设备列表失败:', error);
      });
    }
    return selectedId;
  }

  if (deviceState.selectedId && deviceState.devices.some(device => device.id === deviceState.selectedId)) {
    return deviceState.selectedId;
  }

  deviceState.devices = [];
  deviceState.selectedId = null;
  refreshDeviceList(null, {quiet: true}).catch(error => {
    console.error('同步设备列表失败:', error);
  });
  throw new Error('请先连接一个设备');
}

function getSelectedDeviceSdk() {
  const selectedDevice = deviceState.devices.find(device => device.id === deviceState.selectedId);
  if (!selectedDevice) return null;
  const sdk = Number(selectedDevice.sdkVersion);
  return Number.isInteger(sdk) ? sdk : null;
}

async function resolveTargetDeviceSdk(explicitId = null) {
  const deviceId = await resolveTargetDeviceId(explicitId);
  const matched = deviceState.devices.find(device => device.id === deviceId);
  if (matched && matched.sdkVersion != null && matched.sdkVersion !== '') {
    const sdk = Number(matched.sdkVersion);
    if (Number.isInteger(sdk)) return sdk;
  }
  const raw = await fetchDeviceProperty(deviceId, 'ro.build.version.sdk');
  const sdk = Number(raw);
  return Number.isInteger(sdk) ? sdk : null;
}

// 监听设备连接状态变化
let deviceMonitorProcess = null;
let deviceMonitorStarting = false;
let deviceMonitorGeneration = 0;
let deviceMonitorRetryTimer = null;
// 记录连续重试次数
let retryCount = 0;
// 最大连续重试次数
const MAX_RETRY_COUNT = 3;

function scheduleDeviceMonitorRetry(generation) {
  if (generation !== deviceMonitorGeneration) return;
  if (retryCount >= MAX_RETRY_COUNT) {
    console.log(`已连续重试 ${retryCount} 次，不再重试`);
    return;
  }
  clearTimeout(deviceMonitorRetryTimer);
  deviceMonitorRetryTimer = setTimeout(() => {
    deviceMonitorRetryTimer = null;
    if (generation !== deviceMonitorGeneration) return;
    startDeviceMonitor();
  }, 1000);
}

function startDeviceMonitor() {
  if (deviceMonitorProcess || deviceMonitorStarting) {
    console.log('设备监听已在运行中，无需重复启动');
    return;
  }

  if (retryCount >= MAX_RETRY_COUNT) {
    console.log(`已连续重试 ${retryCount} 次，不再重试`);
    return;
  }

  clearTimeout(deviceMonitorRetryTimer);
  deviceMonitorRetryTimer = null;

  const generation = ++deviceMonitorGeneration;
  deviceMonitorStarting = true;
  console.log('启动设备监听...');

  // start-server → devices → track-devices（长连接不设 timeout，不经 shell）
  Promise.resolve()
    .then(() => execAdb(['start-server'], {timeout: 8000}))
    .then(() => execAdb(['devices'], {timeout: 3000}))
    .then(() => {
      deviceMonitorStarting = false;
      if (generation !== deviceMonitorGeneration) return;

      console.log('ADB 连接测试成功');
      const child = spawn(getAdbPath(), ['track-devices'], {
        env: getAdbEnv(),
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true
      });
      deviceMonitorProcess = child;

      child.stdout.on('data', (data) => {
        if (generation !== deviceMonitorGeneration) return;
        if (retryCount > 0) {
          console.log('监听成功接收数据，重置重试计数');
          retryCount = 0;
        }
        console.log('设备状态变化: ', data.toString());
        clearTimeout(deviceMonitorRefreshTimer);
        deviceMonitorRefreshTimer = setTimeout(() => {
          if (generation !== deviceMonitorGeneration) return;
          refreshDeviceList(null, {quiet: true});
        }, 300);
      });

      child.stderr.on('data', (data) => {
        console.error('设备监听错误: ', data.toString());
      });

      child.on('error', (error) => {
        console.error('设备监听进程异常: ', error);
      });

      child.on('close', (code) => {
        console.log(`设备监听进程已结束，退出码 ${code}`);
        if (deviceMonitorProcess === child) {
          deviceMonitorProcess = null;
        }
        // stopDeviceMonitor 主动停止时不再重启
        if (generation !== deviceMonitorGeneration) return;
        retryCount++;
        console.log(`正在重试第 ${retryCount} 次...`);
        scheduleDeviceMonitorRetry(generation);
      });
    })
    .catch(error => {
      deviceMonitorStarting = false;
      if (generation !== deviceMonitorGeneration) return;
      console.error('启动设备监听失败: ', error);
      deviceMonitorProcess = null;
      retryCount++;
      console.log(`启动失败，正在重试第 ${retryCount} 次...`);
      scheduleDeviceMonitorRetry(generation);
    });
}

// 停止设备监听
function stopDeviceMonitor() {
  deviceMonitorGeneration++;
  deviceMonitorStarting = false;
  if (deviceMonitorRefreshTimer) {
    clearTimeout(deviceMonitorRefreshTimer);
    deviceMonitorRefreshTimer = null;
  }
  if (deviceMonitorRetryTimer) {
    clearTimeout(deviceMonitorRetryTimer);
    deviceMonitorRetryTimer = null;
  }
  if (deviceMonitorProcess) {
    console.log('停止设备监听...');
    const proc = deviceMonitorProcess;
    deviceMonitorProcess = null;
    proc.kill();
    retryCount = 0;
    return true;
  }
  retryCount = 0;
  return false;
}

function wirelessApi() {
  return require('./wireless');
}

module.exports = {
  getConnectedDevices,
  refreshDeviceList,
  selectDevice,
  onDevicesChanged,
  beginDeviceStartup,
  finishDeviceStartup,
  getSelectedDeviceId,
  resolveTargetDeviceId,
  getSelectedDeviceSdk,
  resolveTargetDeviceSdk,
  startDeviceMonitor,
  stopDeviceMonitor,
  getAdbDevices,
  fetchDeviceProperty,
  getDeviceSerial,
  parseAdbDevicesOutput,
  getUsableDeviceIds,
  chooseDeviceId,
  isTcpEndpoint,
  isUsbDeviceId,
  isWirelessDebugAlias,
  isWirelessDebugTransport,
  isAdbWifiTransport,
  parseAdbAliasSerial,
  guessWirelessMode,
  resolveDeviceMode,
  getConnectionKind,
  getDeviceSnapshot,
  // 无线 API 仍从 device 转发，preload 不用改调用路径
  getRememberedWirelessDevices: (...args) => wirelessApi().getRememberedWirelessDevices(...args),
  getWirelessDeviceList: (...args) => wirelessApi().getWirelessDeviceList(...args),
  forgetWirelessDevice: (...args) => wirelessApi().forgetWirelessDevice(...args),
  connectWirelessDevice: (...args) => wirelessApi().connectWirelessDevice(...args),
  disconnectWirelessDevice: (...args) => wirelessApi().disconnectWirelessDevice(...args),
  pairWirelessWithCode: (...args) => wirelessApi().pairWirelessWithCode(...args),
  enableAdbWifi: (...args) => wirelessApi().enableAdbWifi(...args)
};
