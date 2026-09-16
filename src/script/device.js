const {exec} = require('child_process');
const {
  getAdbCommand,
  getAdbExecOptions
} = require('./settings.js');
const {execAdb} = require('./adb.js');
const {showLoading, removeLoading, escapeHtml} = require('./utils');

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

// adb devices（async）
async function listAdbDevices() {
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

// 已连接设备列表（async）
async function getConnectedDevices() {
  try {
    const adbMap = await listAdbDevices();
    const ids = [];
    adbMap.forEach((status, id) => {
      if (status === 'device' || status === 'unauthorized' || status === 'offline') ids.push(id);
    });
    const devices = await Promise.all(ids.map(async id => {
      const status = adbMap.get(id);
      if (status !== 'device') {
        return {
          id,
          status,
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
      const details = await fetchDeviceDetails(id);
      return {id, status, ...details};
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

// 刷新设备列表：并发请求合并为串行；quiet 跳过 loading，传输签名未变可提前返回
let deviceListRefreshInflight = null;
let deviceListRefreshQueued = null; // {preferredId, quiet}
let deviceMonitorRefreshTimer = null;
let lastDeviceListFingerprint = '';
let lastTransportSignature = '';
// showLoading 会替换 #device-list 内容；缓存当前选中设备 ID
let selectedDeviceIdCache = null;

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

function listOnlineDeviceIds(adbMap) {
  return [...adbMap.entries()]
    .filter(([, status]) => status === 'device')
    .map(([id]) => id);
}

function updateInstallDeviceBanner(deviceId, deviceName) {
  selectedDeviceIdCache = deviceId || null;
  const hasDevice = Boolean(deviceId);
  const currentPanel = document.getElementById('install-current-device');
  const noDevicePanel = document.getElementById('install-no-device');
  const idEl = document.getElementById('install-device-id');
  const nameEl = document.getElementById('install-device-name');

  if (currentPanel) currentPanel.style.display = hasDevice ? 'block' : 'none';
  if (noDevicePanel) noDevicePanel.style.display = hasDevice ? 'none' : 'block';

  if (idEl) {
    const nextId = deviceId || '未选择设备';
    if (idEl.textContent !== nextId) idEl.textContent = nextId;
    if (deviceId) idEl.title = deviceId;
    else idEl.removeAttribute('title');
  }
  if (nameEl) {
    const nextName = deviceName || '未选择设备';
    if (nameEl.textContent !== nextName) nameEl.textContent = nextName;
  }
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

  const deviceList = document.getElementById('device-list');
  if (!quiet) {
    showLoading(deviceList, '正在加载设备列表...');
  }

  deviceListRefreshInflight = (async () => {
    const previousSelectedDeviceId = getSelectedDeviceId();
    try {
      // quiet：adb devices 传输签名未变则返回
      if (quiet && preferredId == null) {
        const adbMap = await listAdbDevices();
        const transportSig = buildTransportSignature(adbMap);
        if (transportSig === lastTransportSignature && lastDeviceListFingerprint) {
          return;
        }
        lastTransportSignature = transportSig;
      }

      const devices = await getConnectedDevices();

      if (devices.length === 0) {
        lastDeviceListFingerprint = '';
        lastTransportSignature = '';
        selectedDeviceIdCache = null;
        if (!quiet) removeLoading(deviceList);
        deviceList.innerHTML = '<div class="alert alert-warning">没有找到已连接的设备。</div>';
        updateInstallDeviceBanner(null, null);
        if (previousSelectedDeviceId && window.services.updateYadbStatus) {
          window.services.updateYadbStatus();
        }
        return;
      }

      if (!quiet || preferredId != null) {
        lastTransportSignature = buildTransportSignature(
          new Map(devices.map(device => [device.id, device.status || 'device']))
        );
      }

      const selectedId = resolvePreferredDeviceId(devices, preferredId)
        || (previousSelectedDeviceId && devices.some(device => device.id === previousSelectedDeviceId)
          ? previousSelectedDeviceId
          : (selectedDeviceIdCache && devices.some(device => device.id === selectedDeviceIdCache)
            ? selectedDeviceIdCache
            : devices[0].id));

      const fingerprint = buildDeviceListFingerprint(devices, selectedId);
      const selectedDevice = devices.find(device => device.id === selectedId);
      const displayName = (selectedDevice && (selectedDevice.deviceName || selectedDevice.model)) || '未知设备';

      // quiet：详情指纹未变则只同步安装页横幅
      if (quiet && fingerprint === lastDeviceListFingerprint) {
        updateInstallDeviceBanner(selectedId, displayName);
        return;
      }
      lastDeviceListFingerprint = fingerprint;

      let html = '';
      devices.forEach(device => {
        const isSelected = device.id === selectedId;
        const name = device.deviceName || device.model || '未知设备';
        const safeId = escapeHtml(device.id);
        const safeName = escapeHtml(name);
        const safeSdk = escapeHtml(device.sdkVersion || '');
        const safeAndroid = escapeHtml(device.androidVersion || '未知');
        const safeSdkLabel = escapeHtml(device.sdkVersion || '未知');
        const safeDeviceName = escapeHtml(device.deviceName || '未知');
        const safeModel = escapeHtml(device.model || '未知');
        const safeManu = escapeHtml(device.manufacturer || '未知');
        const safeAbi = escapeHtml(device.cpuAbi || '未知');
        const safeRes = escapeHtml(device.screenResolution || '未知');
        const safeBatt = escapeHtml(device.batteryLevel || '未知');
        const kind = escapeHtml(getConnectionKind(device.id));

        html += `
          <div class="device-item ${isSelected ? 'selected' : ''}" data-device-id="${safeId}" data-device-name="${safeName}" data-device-sdk="${safeSdk}">
            <div class="device-info">
              <div class="device-info-item">
                <span class="device-info-label">设备 ID · ${kind}</span>
                <span class="device-info-value" title="${safeId}">${safeId}</span>
              </div>
              <div class="device-info-item">
                <span class="device-info-label">Android 版本</span>
                <span class="device-info-value">${safeAndroid}</span>
              </div>
              <div class="device-info-item">
                <span class="device-info-label">SDK 版本</span>
                <span class="device-info-value">${safeSdkLabel}</span>
              </div>
              <div class="device-info-item">
                <span class="device-info-label">设备名称</span>
                <span class="device-info-value">${safeDeviceName}</span>
              </div>
              <div class="device-info-item">
                <span class="device-info-label">设备型号</span>
                <span class="device-info-value">${safeModel}</span>
              </div>
              <div class="device-info-item">
                <span class="device-info-label">制造商</span>
                <span class="device-info-value">${safeManu}</span>
              </div>
              <div class="device-info-item">
                <span class="device-info-label">CPU 架构</span>
                <span class="device-info-value">${safeAbi}</span>
              </div>
              <div class="device-info-item">
                <span class="device-info-label">屏幕分辨率</span>
                <span class="device-info-value">${safeRes}</span>
              </div>
              <div class="device-info-item">
                <span class="device-info-label">电池电量</span>
                <span class="device-info-value">${safeBatt}</span>
              </div>
            </div>
            <div class="device-select" data-selected="${isSelected}">
              <img src="res/img/${isSelected ? 'ic_selected' : 'ic_unselected'}.png" alt="选择设备" />
            </div>
          </div>
        `;
      });

      if (!quiet) removeLoading(deviceList);
      deviceList.innerHTML = html;

      document.querySelectorAll('.device-select').forEach(selectBtn => {
        selectBtn.addEventListener('click', function () {
          const selected = this.getAttribute('data-selected') === 'true';
          if (!selected) {
            document.querySelectorAll('.device-select').forEach(btn => {
              btn.setAttribute('data-selected', 'false');
              btn.classList.remove('selected');
              btn.querySelector('img').src = 'res/img/ic_unselected.png';
              document.querySelectorAll('.device-item').forEach(item => {
                item.classList.remove('selected');
              });
            });

            this.setAttribute('data-selected', 'true');
            this.classList.add('selected');
            this.querySelector('img').src = 'res/img/ic_selected.png';
            this.closest('.device-item').classList.add('selected');

            const deviceItem = this.closest('.device-item');
            const deviceId = deviceItem.getAttribute('data-device-id');
            const deviceName = deviceItem.getAttribute('data-device-name');
            updateInstallDeviceBanner(deviceId, deviceName);
            lastDeviceListFingerprint = '';
            if (window.services.updateYadbStatus) window.services.updateYadbStatus();
          }
        });
      });

      updateInstallDeviceBanner(selectedId, displayName);
    } catch (error) {
      console.error('刷新设备列表出错: ', error);
      if (!quiet) {
        removeLoading(deviceList);
        deviceList.innerHTML = '<div class="alert alert-danger">获取设备列表失败，请检查 ADB 连接。</div>';
      }
    }

    const currentSelectedId = getSelectedDeviceId();
    if (currentSelectedId !== previousSelectedDeviceId && window.services.updateYadbStatus) {
      window.services.updateYadbStatus();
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
  const selectedDevice = document.querySelector('.device-item.selected');
  if (selectedDevice) {
    const deviceId = selectedDevice.getAttribute('data-device-id');
    selectedDeviceIdCache = deviceId;
    return deviceId;
  }
  return selectedDeviceIdCache;
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function listOnlineDeviceIdsNow() {
  return listOnlineDeviceIds(await listAdbDevices());
}

// adb devices → 在线 ID；已选中且在线优先；仅一台在线则用之并后台 refreshDeviceList；空列表 350ms 后再查一次
async function resolveTargetDeviceId(explicitId = null) {
  if (explicitId) return explicitId;

  let online = await listOnlineDeviceIdsNow();
  if (online.length === 0) {
    await sleep(350);
    online = await listOnlineDeviceIdsNow();
  }

  if (online.length === 0) {
    selectedDeviceIdCache = null;
    throw new Error('请先连接并选择一个设备');
  }

  const selected = getSelectedDeviceId();
  if (selected && online.includes(selected)) {
    return selected;
  }

  if (online.length === 1) {
    selectedDeviceIdCache = online[0];
    refreshDeviceList(online[0], {quiet: true}).catch(error => {
      console.error('同步设备列表失败:', error);
    });
    return online[0];
  }

  throw new Error('当前连接了多台设备，请先在设备信息页选定一台');
}

function ensureSelectedDeviceId(explicitId = null) {
  return resolveTargetDeviceId(explicitId);
}

function getSelectedDeviceSdk() {
  const selectedDevice = document.querySelector('.device-item.selected');
  if (!selectedDevice) return null;
  const sdk = Number(selectedDevice.getAttribute('data-device-sdk'));
  return Number.isInteger(sdk) ? sdk : null;
}

// 监听设备连接状态变化
let deviceMonitorProcess = null;
// 记录连续重试次数
let retryCount = 0;
// 最大连续重试次数
const MAX_RETRY_COUNT = 3;

function startDeviceMonitor() {
  if (deviceMonitorProcess) {
    console.log('设备监听已在运行中，无需重复启动');
    return;
  }

  if (retryCount >= MAX_RETRY_COUNT) {
    console.log(`已连续重试 ${retryCount} 次，不再重试`);
    return;
  }

  const adbCommand = getAdbCommand();
  console.log('启动设备监听...');

  // start-server → devices → track-devices；stdout 变化后 300ms 合并一次 quiet 刷新
  Promise.resolve()
    .then(() => execAdb(['start-server'], {timeout: 8000}))
    .then(() => execAdb(['devices'], {timeout: 3000}))
    .then(() => {
      console.log('ADB 连接测试成功');
      deviceMonitorProcess = exec(`${adbCommand} track-devices`, getAdbExecOptions());

      deviceMonitorProcess.stdout.on('data', (data) => {
        if (retryCount > 0) {
          console.log('监听成功接收数据，重置重试计数');
          retryCount = 0;
        }
        console.log('设备状态变化: ', data);
        clearTimeout(deviceMonitorRefreshTimer);
        deviceMonitorRefreshTimer = setTimeout(() => {
          refreshDeviceList(null, {quiet: true});
        }, 300);
      });

      deviceMonitorProcess.stderr.on('data', (data) => {
        console.error('设备监听错误: ', data);
      });

      deviceMonitorProcess.on('close', (code) => {
        console.log(`设备监听进程已结束，退出码 ${code}`);
        deviceMonitorProcess = null;
        retryCount++;
        console.log(`正在重试第 ${retryCount} 次...`);
        startDeviceMonitor();
      });
    })
    .catch(error => {
      console.error('启动设备监听失败: ', error);
      deviceMonitorProcess = null;
      retryCount++;
      console.log(`启动失败，正在重试第 ${retryCount} 次...`);
      setTimeout(() => startDeviceMonitor(), 1000);
    });
}

// 停止设备监听
function stopDeviceMonitor() {
  if (deviceMonitorRefreshTimer) {
    clearTimeout(deviceMonitorRefreshTimer);
    deviceMonitorRefreshTimer = null;
  }
  if (deviceMonitorProcess) {
    console.log('停止设备监听...');
    deviceMonitorProcess.kill();
    deviceMonitorProcess = null;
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
  getSelectedDeviceId,
  ensureSelectedDeviceId,
  resolveTargetDeviceId,
  getSelectedDeviceSdk,
  startDeviceMonitor,
  stopDeviceMonitor,
  listAdbDevices,
  fetchDeviceProperty,
  getDeviceSerial,
  parseAdbDevicesOutput,
  isTcpEndpoint,
  isUsbDeviceId,
  isWirelessDebugAlias,
  isWirelessDebugTransport,
  isAdbWifiTransport,
  parseAdbAliasSerial,
  guessWirelessMode,
  resolveDeviceMode,
  getConnectionKind,
  // 无线 API 仍从 device 转发，preload 不用改调用路径
  getRememberedWirelessDevices: (...args) => wirelessApi().getRememberedWirelessDevices(...args),
  getWirelessDeviceList: (...args) => wirelessApi().getWirelessDeviceList(...args),
  forgetWirelessDevice: (...args) => wirelessApi().forgetWirelessDevice(...args),
  connectWirelessDevice: (...args) => wirelessApi().connectWirelessDevice(...args),
  disconnectWirelessDevice: (...args) => wirelessApi().disconnectWirelessDevice(...args),
  pairWirelessWithCode: (...args) => wirelessApi().pairWirelessWithCode(...args),
  enableAdbWifi: (...args) => wirelessApi().enableAdbWifi(...args)
};
