const {
  ADB_MDNS_TIMEOUT_MS,
  loadConfig,
  saveConfig,
  getCachedConfig
} = require('./settings.js');
const {execAdb, execAdbOrThrow, formatAdbError, compactAdbText} = require('./adb.js');

// 延迟取 device，避免与 device.js 转发无线 API 时形成加载环
function deviceApi() {
  return require('./device.js');
}

function getAdbDevices(...args) {
  return deviceApi().getAdbDevices(...args);
}
function getUsableDeviceIds(...args) {
  return deviceApi().getUsableDeviceIds(...args);
}
function fetchDeviceProperty(...args) {
  return deviceApi().fetchDeviceProperty(...args);
}
function getDeviceSerial(...args) {
  return deviceApi().getDeviceSerial(...args);
}
function getSelectedDeviceId(...args) {
  return deviceApi().getSelectedDeviceId(...args);
}
function resolveTargetDeviceId(...args) {
  return deviceApi().resolveTargetDeviceId(...args);
}
function isTcpEndpoint(...args) {
  return deviceApi().isTcpEndpoint(...args);
}
function isUsbDeviceId(...args) {
  return deviceApi().isUsbDeviceId(...args);
}
function isWirelessDebugAlias(...args) {
  return deviceApi().isWirelessDebugAlias(...args);
}
function isWirelessDebugTransport(...args) {
  return deviceApi().isWirelessDebugTransport(...args);
}
function isAdbWifiTransport(...args) {
  return deviceApi().isAdbWifiTransport(...args);
}
function parseAdbAliasSerial(...args) {
  return deviceApi().parseAdbAliasSerial(...args);
}
function guessWirelessMode(...args) {
  return deviceApi().guessWirelessMode(...args);
}
function resolveDeviceMode(...args) {
  return deviceApi().resolveDeviceMode(...args);
}
function normalizeEndpoint(value, defaultPort = null) {
  const endpoint = String(value || '').trim();
  if (!endpoint) throw new Error('请输入设备地址');
  if (/^[^:\s]+:\d+$/.test(endpoint)) return endpoint;
  if (defaultPort && /^[^:\s]+$/.test(endpoint)) return `${endpoint}:${defaultPort}`;
  throw new Error('设备地址格式应为 IP:端口');
}

function getRememberedWirelessDevices() {
  const config = getCachedConfig();
  return Array.isArray(config.wirelessDevices) ? config.wirelessDevices : [];
}

async function rememberWirelessDevice(device) {
  const config = await loadConfig();
  const devices = Array.isArray(config.wirelessDevices) ? config.wirelessDevices : [];
  const mode = resolveDeviceMode(device);
  // 无线调试与 ADB Wi-Fi 分条存储；同 mode 下按 serial/endpoint 覆盖（端口变化时更新 endpoint）
  const existing = devices.find(item =>
    (device.serial && item.serial === device.serial && resolveDeviceMode(item) === mode)
    || (item.endpoint === device.endpoint && resolveDeviceMode(item) === mode)
  );
  if (existing) {
    const next = {...existing, ...device, mode};
    const unchanged = existing.endpoint === next.endpoint
      && existing.adbId === next.adbId
      && existing.name === next.name
      && existing.serial === next.serial
      && resolveDeviceMode(existing) === mode;
    if (unchanged) {
      await dropWirelessHint(device.endpoint, device.serial, mode);
      return devices;
    }
    Object.assign(existing, device, {mode});
  } else {
    devices.push({...device, mode});
  }
  config.wirelessDevices = devices;
  await saveConfig(config);
  await dropWirelessHint(device.endpoint, device.serial, mode);
  return devices;
}

function getWirelessHints() {
  const config = getCachedConfig();
  return Array.isArray(config.wirelessHints) ? config.wirelessHints : [];
}

async function saveWirelessHints(hints) {
  const config = await loadConfig();
  config.wirelessHints = hints.slice(0, 8);
  await saveConfig(config);
}

async function dropWirelessHint(endpoint, serial, mode) {
  const next = getWirelessHints().filter(item => {
    if (endpoint && item.endpoint === endpoint) return false;
    if (serial && item.serial === serial && (item.mode || 'wireless-debug') === (mode || 'wireless-debug')) {
      return false;
    }
    return true;
  });
  await saveWirelessHints(next);
}

async function forgetWirelessDevice(keyOrEndpoint) {
  const config = await loadConfig();
  const devices = Array.isArray(config.wirelessDevices) ? config.wirelessDevices : [];
  const removed = devices.find(item =>
    item.endpoint === keyOrEndpoint || item.key === keyOrEndpoint
  );
  if (!removed) {
    return devices;
  }
  config.wirelessDevices = devices.filter(item => item !== removed);
  const hints = Array.isArray(config.wirelessHints) ? config.wirelessHints : [];
  const removedMode = resolveDeviceMode(removed);
  config.wirelessHints = hints.filter(item => {
    if (item.endpoint === removed.endpoint) return false;
    if (removed.serial && item.serial === removed.serial
        && (item.mode || 'wireless-debug') === removedMode) {
      return false;
    }
    return true;
  });
  await saveConfig(config);
  return config.wirelessDevices;
}



// adb 自带的 mDNS 服务发现，用来找出局域网里已打开无线调试的设备
const MDNS_PAIRING_TYPE = '_adb-tls-pairing._tcp';
const MDNS_CONNECT_TYPE = '_adb-tls-connect._tcp';

// mDNS 实例名形如 adb-<序列号>-<随机后缀>，二维码配对时则是 studio-<随机后缀>
function parseMdnsSerial(instanceName) {
  const match = /^adb-(.+)-[^-]+$/.exec(instanceName);
  return match ? match[1] : null;
}

async function discoverMdnsServices() {
  let output;
  try {
    output = await execAdb(['mdns', 'services'], {timeout: ADB_MDNS_TIMEOUT_MS});
  } catch (error) {
    const text = `${error.details || ''} ${error.message || ''}`;
    // adb 低于 30 没有这个子命令
    if (/unknown command|not found|unrecognized/i.test(text)) {
      return {pairing: [], connect: [], available: false};
    }
    // 超时或临时失败：仍视为支持扫描，只是这次没扫到
    return {pairing: [], connect: [], available: true};
  }

  const pairing = [];
  const connect = [];
  output.split(/\r?\n/).forEach(line => {
    const match = line.trim().match(/^(\S+)\s+(\S+)\s+(\S+:\d+)\s*$/);
    if (!match) return;
    const [, instance, type, endpoint] = match;
    const entry = {instance, endpoint, serial: parseMdnsSerial(instance)};
    if (type.includes(MDNS_PAIRING_TYPE)) pairing.push(entry);
    else if (type.includes(MDNS_CONNECT_TYPE)) connect.push(entry);
  });
  return {pairing, connect, available: true};
}

async function dropUnsolicitedWirelessConnections(before) {
  const after = await getAdbDevices();
  for (const [id, status] of after) {
    if (before.has(id)) continue;
    if (status !== 'device' && status !== 'offline') continue;
    if (isUsbDeviceId(id) || /^emulator-/.test(id)) continue;
    if (guessWirelessMode(id) === 'adb-wifi') continue;
    // 扫描路径：adb disconnect 目标 ID
    try {
      await execAdb(['disconnect', id], {timeout: 3000});
    } catch (error) {}
  }
}



function isWeakDeviceName(name, serial = '', endpoint = '') {
  const value = String(name || '').trim();
  if (!value) return true;
  if (serial && value === serial) return true;
  if (endpoint && value === endpoint) return true;
  if (/^adbd?-/i.test(value) || /adb-tls/i.test(value)) return true;
  if (/^[^:\s]+:\d+$/.test(value)) return true;
  return false;
}

function preferDeviceName(candidates, serial = '', endpoint = '') {
  for (const candidate of candidates) {
    const value = String(candidate || '').trim();
    if (!isWeakDeviceName(value, serial, endpoint)) return value;
  }
  return String(serial || endpoint || '').trim();
}

// 没连上无线调试时，mDNS 只有序列号。同一台手机如果 USB 连着，或历史里记过型号，就能显示名字。
async function findKnownDeviceName(serial, remembered, connectedIds) {
  if (!serial) return '';
  const saved = remembered.find(item =>
    item.serial === serial && !isWeakDeviceName(item.name, item.serial, item.endpoint)
  );
  if (saved) return saved.name;
  if (connectedIds.has(serial)) {
    return (await fetchDeviceProperty(serial, 'ro.product.model')) || '';
  }
  return '';
}

let wirelessListInflight = null;
let wirelessListInflightKey = '';

// 把 mDNS、当前 ADB 连接和历史记录合成一个列表
// options.discover=false 时跳过 mDNS（轮询用）；手动扫描默认 discover=true
async function getWirelessDeviceList(options = {}) {
  const discover = options.discover !== false;
  const inflightKey = discover ? 'discover' : 'poll';
  if (wirelessListInflight && wirelessListInflightKey === inflightKey) {
    return wirelessListInflight;
  }
  wirelessListInflightKey = inflightKey;
  wirelessListInflight = (async () => {
    if (!discover) {
      return buildWirelessDeviceList({pairing: [], connect: [], available: true});
    }
    const before = await getAdbDevices();
    const discovered = await discoverMdnsServices();
    // 部分 ADB 扫到无线调试会自动 connect；此处 disconnect 扫描带来的新连接
    await dropUnsolicitedWirelessConnections(before);
    return buildWirelessDeviceList(discovered);
  })().finally(() => {
    wirelessListInflight = null;
    wirelessListInflightKey = '';
  });
  return wirelessListInflight;
}

async function buildWirelessDeviceList({pairing, connect, available}) {
  const adbMap = await getAdbDevices();
  const usableIds = new Set(getUsableDeviceIds(adbMap));
  const connectedIds = new Set();
  adbMap.forEach((status, id) => {
    if (status === 'device') connectedIds.add(id);
  });
  const remembered = getRememberedWirelessDevices();
  const hints = getWirelessHints();
  const namedDevices = remembered.concat(hints);

  const connectBySerial = new Map();
  connect.forEach(entry => {
    if (entry.serial) connectBySerial.set(entry.serial, entry);
  });

  const items = [];
  const claimedEndpoints = new Set();

  const rememberedItems = await Promise.all(remembered.map(async device => {
    const mode = resolveDeviceMode(device);
    // ADB Wi-Fi 用固定 tcpip 端口；mDNS 地址只更新无线调试条目
    const discovered = mode === 'wireless-debug' && device.serial
      ? connectBySerial.get(device.serial)
      : null;
    let endpoint = discovered ? discovered.endpoint : device.endpoint;
    if (discovered && discovered.endpoint !== device.endpoint) {
      await rememberWirelessDevice({...device, endpoint: discovered.endpoint});
      endpoint = discovered.endpoint;
    }

    const liveId = findLiveAdbId(endpoint, device.serial, mode, adbMap);
    const adbId = liveId || device.adbId || '';
    let title = preferDeviceName([device.name], device.serial, endpoint);
    if (isWeakDeviceName(title, device.serial, endpoint)) {
      const known = await findKnownDeviceName(device.serial, namedDevices, connectedIds);
      const model = liveId ? await fetchDeviceProperty(liveId, 'ro.product.model') : '';
      title = preferDeviceName([known, model, device.serial, endpoint], device.serial, endpoint);
      if (!isWeakDeviceName(title, device.serial, endpoint) && title !== device.name) {
        await rememberWirelessDevice({
          ...device,
          endpoint,
          adbId,
          name: title
        });
      }
    }
    return {
      key: endpoint,
      title,
      endpoint,
      adbId,
      serial: device.serial || '',
      mode,
      state: liveId ? 'connected' : 'disconnected',
      remembered: true
    };
  }));

  rememberedItems.forEach(item => {
    items.push(item);
    claimedEndpoints.add(item.endpoint);
  });

  const connectItems = await Promise.all(connect.map(async entry => {
    if (claimedEndpoints.has(entry.endpoint)) return null;
    const adbId = findLiveAdbId(entry.endpoint, entry.serial, 'wireless-debug', adbMap);
    const title = preferDeviceName([
      await findKnownDeviceName(entry.serial, namedDevices, connectedIds),
      adbId ? await fetchDeviceProperty(adbId, 'ro.product.model') : '',
      entry.serial,
      entry.instance,
      entry.endpoint
    ], entry.serial, entry.endpoint);
    return {
      key: entry.endpoint,
      title,
      endpoint: entry.endpoint,
      adbId: adbId || '',
      serial: entry.serial || '',
      mode: 'wireless-debug',
      state: adbId ? 'connected' : 'disconnected',
      remembered: false
    };
  }));
  connectItems.filter(Boolean).forEach(item => {
    items.push(item);
    claimedEndpoints.add(item.endpoint);
  });

  // 连上后手机常停掉 mDNS；历史被删时，从 adb devices 把 status=device 的无线会话补回列表。
  const extraItems = await Promise.all([...adbMap].map(async ([id]) => {
    // 列表只展示可用设备；完整 adbMap 留给断开等底层逻辑。
    if (!usableIds.has(id)) return null;
    if (isWirelessDebugAlias(id)) {
      const serial = parseAdbAliasSerial(id) || '';
      if (serial && items.some(item => item.serial === serial && (item.mode || 'wireless-debug') === 'wireless-debug')) {
        return null;
      }
      if (claimedEndpoints.has(id)) return null;
      const title = preferDeviceName([
        await findKnownDeviceName(serial, namedDevices, connectedIds),
        await fetchDeviceProperty(id, 'ro.product.model'),
        serial,
        id
      ], serial, id);
      return {
        key: id,
        title,
        endpoint: id,
        adbId: id,
        serial,
        mode: 'wireless-debug',
        state: 'connected',
        remembered: false
      };
    }
    if (!isTcpEndpoint(id) || claimedEndpoints.has(id)) return null;
    const mode = guessWirelessMode(id);
    let title = id;
    let serial = '';
    serial = (await getDeviceSerial(id)) || '';
    if (serial && items.some(item => item.serial === serial && (item.mode || 'wireless-debug') === mode)) {
      return null;
    }
    title = preferDeviceName([
      await findKnownDeviceName(serial, namedDevices, connectedIds),
      await fetchDeviceProperty(id, 'ro.product.model'),
      serial,
      id
    ], serial, id);
    return {
      key: id,
      title,
      endpoint: id,
      adbId: id,
      serial,
      mode,
      state: 'connected',
      remembered: false
    };
  }));
  extraItems.filter(Boolean).forEach(item => {
    items.push(item);
    claimedEndpoints.add(item.endpoint);
  });

  const sessions = await collectConnectedWirelessSessions(adbMap);
  await syncConnectedWirelessItems(items, sessions, namedDevices, connectedIds);
  const uniqueItems = dedupeConnectedWirelessItems(items);
  uniqueItems.forEach(item => {
    item.displayId = item.adbId || item.endpoint;
  });

  const order = {connected: 0, disconnected: 1};
  uniqueItems.sort((a, b) => (order[a.state] ?? 9) - (order[b.state] ?? 9));
  return {available, items: uniqueItems};
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// adb connect 返回后，握手完成前 adb devices 常是 offline。这段时间拆连接会让第一次失败。
const CONNECT_SETTLE_TIMEOUT_MS = 5000;
const CONNECT_SETTLE_INTERVAL_MS = 400;

function connectSettleDecision(status) {
  if (status === 'device') return 'ready';
  if (status === 'unauthorized') return 'unauthorized';
  return 'pending';
}

function wirelessTransportStatus(endpoint, serial, mode, adbMap) {
  if (!adbMap) return '';
  if (endpoint && adbMap.has(endpoint)) return adbMap.get(endpoint);
  if (mode === 'adb-wifi' || !serial) return '';
  for (const [id, status] of adbMap) {
    if (!isWirelessDebugTransport(id)) continue;
    if (parseAdbAliasSerial(id) === serial) return status;
  }
  return '';
}

async function waitForLiveAdbId(target, serialHint, mode) {
  const deadline = Date.now() + CONNECT_SETTLE_TIMEOUT_MS;
  let unauthorized = false;
  while (true) {
    const adbMap = await getAdbDevices();
    const liveId = findLiveAdbId(target, serialHint, mode, adbMap);
    if (liveId) return liveId;
    if (connectSettleDecision(wirelessTransportStatus(target, serialHint, mode, adbMap)) === 'unauthorized') {
      unauthorized = true;
    }
    if (Date.now() >= deadline) {
      if (unauthorized) {
        throw new Error(formatAdbError('unauthorized'));
      }
      try { await disconnectAdbTarget(target); } catch (error) {}
      throw new Error(`无法连接 ${target}`);
    }
    await sleep(CONNECT_SETTLE_INTERVAL_MS);
  }
}

// 以 adb devices 的 device 状态判定连接成功，成功后再写入历史。
// adb connect 的 connected / already connected 文案不足以证明已授权可用。
async function connectWirelessDevice(endpoint, metadata = null) {
  const target = normalizeEndpoint(endpoint);
  const output = await execAdbOrThrow(['connect', target], `无法连接 ${target}`);
  if (!/connected to|already connected to/i.test(output)) {
    throw new Error(formatAdbError(output, `无法连接 ${target}`));
  }
  const mode = (metadata && metadata.mode) || guessWirelessMode(target);
  const serialHint = (metadata && metadata.serial) || '';
  const liveId = await waitForLiveAdbId(target, serialHint, mode);
  if (metadata) {
    const serial = serialHint || (await getDeviceSerial(liveId)) || '';
    const model = await fetchDeviceProperty(liveId, 'ro.product.model');
    await rememberWirelessDevice({
      endpoint: target,
      adbId: liveId,
      name: preferDeviceName([model, metadata.name, serial, target], serial, target),
      serial,
      mode
    });
  }
  return output;
}

async function disconnectWirelessDevice(target, metadata = {}) {
  const adbMap = await getAdbDevices();
  const endpoint = metadata.endpoint || (isTcpEndpoint(target) ? target : '');
  const serial = metadata.serial || parseAdbAliasSerial(target) || parseAdbAliasSerial(metadata.adbId) || '';
  const adbId = metadata.adbId || target;
  const mode = metadata.mode || (isTcpEndpoint(endpoint || target) ? guessWirelessMode(endpoint || target) : 'wireless-debug');
  const query = {adbId, endpoint, serial, mode};
  const liveIds = getLiveWirelessIds(adbMap, query);

  // 列表可能还显示已连接，但 ADB 会话已经没了
  if (liveIds.length === 0) return 'already disconnected';

  let lastError = null;
  const tryOne = async id => {
    try {
      await disconnectAdbTarget(id);
    } catch (error) {
      lastError = error;
    }
  };

  for (const id of liveIds) {
    await tryOne(id);
  }

  // 无线调试连上后 devices 里常是别名，adb disconnect 别名可能无效，再试这一行的连接口
  if (mode !== 'adb-wifi' && isTcpEndpoint(endpoint) && guessWirelessMode(endpoint) !== 'adb-wifi') {
    await tryOne(endpoint);
  }

  const remaining = getLiveWirelessIds(await getAdbDevices(), query);
  if (remaining.length) {
    throw lastError || new Error(`无法断开 ${remaining[0]}`);
  }
}

async function disconnectAdbTarget(value) {
  if (!value) return;
  try {
    const output = await execAdb(['disconnect', value]);
    if (/error:/i.test(output) && !/no such device/i.test(output)) {
      throw new Error(formatAdbError(output, `无法断开 ${value}`));
    }
    return output;
  } catch (error) {
    const details = error.details || error.message || '';
    if (/no such device/i.test(details)) return details;
    throw new Error(formatAdbError(details, `无法断开 ${value}`));
  }
}

function endpointHost(endpoint) {
  const value = String(endpoint || '');
  const index = value.lastIndexOf(':');
  return index > 0 ? value.slice(0, index) : value;
}

function findConnectEndpoint(serial, connectList, preferredEndpoint = null) {
  const host = preferredEndpoint ? endpointHost(preferredEndpoint) : '';
  const pool = serial ? connectList.filter(item => item.serial === serial) : connectList.slice();
  if (host) {
    const sameHost = pool.find(item => endpointHost(item.endpoint) === host);
    if (sameHost) return sameHost.endpoint;
  }
  if (pool.length === 1) return pool[0].endpoint;
  return connectList.length === 1 ? connectList[0].endpoint : null;
}

function pickPairingService(discovered, hintEndpoint, serial) {
  const connectEndpoints = new Set(discovered.connect.map(item => item.endpoint));
  // adb pair 用配对口；对连接口 pair 会 protocol fault
  const pairingOnly = discovered.pairing.filter(item => !connectEndpoints.has(item.endpoint));
  const bySerial = serial
    ? pairingOnly.filter(item => !item.serial || item.serial === serial)
    : pairingOnly;
  const pool = bySerial.length ? bySerial : pairingOnly;
  const host = hintEndpoint ? endpointHost(hintEndpoint) : '';
  if (host) {
    const sameHost = pool.find(item => endpointHost(item.endpoint) === host);
    if (sameHost) return sameHost;
  }
  if (pool.length === 1) return pool[0];
  return null;
}

function formatPairError(text, endpoint) {
  const raw = compactAdbText(text);
  if (/wrong password|incorrect|failed to pair|unable to pair/i.test(raw)) {
    return '配对失败，请检查六位码是否正确';
  }
  if (/protocol fault|couldn't read status|connection reset/i.test(raw)) {
    return '配对中断。请保持手机配对码页面开着，确认用的是页面上的端口后再试';
  }
  return formatAdbError(raw, endpoint ? `无法配对 ${endpoint}` : '无线调试配对失败');
}

async function runAdbPair(endpoint, code) {
  try {
    return await execAdb(['pair', endpoint, code]);
  } catch (error) {
    throw new Error(formatPairError(error.details || error.message, endpoint));
  }
}

async function pairWirelessWithCode(pairingCode, hintEndpoint = null, serial = null) {
  const code = String(pairingCode || '').trim();
  if (!/^\d{6}$/.test(code)) throw new Error('配对码应为 6 位数字');

  let discovered = await discoverMdnsServices();
  if (!discovered.available) throw new Error('当前 ADB 不支持自动发现，请升级到 30 及以上版本');
  if (discovered.pairing.length === 0) {
    await new Promise(resolve => setTimeout(resolve, 600));
    discovered = await discoverMdnsServices();
  }
  if (discovered.pairing.length === 0) {
    throw new Error('没有发现待配对设备。请在手机上打开「使用配对码配对设备」，再点配对');
  }

  const pairing = pickPairingService(discovered, hintEndpoint, serial);
  if (!pairing) throw new Error('发现多台待配对设备，请只打开一台手机的配对码页面');

  let pairOutput;
  try {
    pairOutput = await runAdbPair(pairing.endpoint, code);
  } catch (error) {
    if (!/配对中断|protocol fault|couldn't read status/i.test(error.message || '')) throw error;
    await new Promise(resolve => setTimeout(resolve, 500));
    discovered = await discoverMdnsServices();
    const again = pickPairingService(discovered, hintEndpoint, serial);
    if (!again) throw error;
    pairOutput = await runAdbPair(again.endpoint, code);
  }
  if (!/successfully paired/i.test(pairOutput)) {
    throw new Error(formatPairError(pairOutput, pairing.endpoint));
  }

  let connectEndpoint = findConnectEndpoint(pairing.serial, discovered.connect, hintEndpoint || pairing.endpoint);
  if (!connectEndpoint) {
    await new Promise(resolve => setTimeout(resolve, 800));
    const again = await discoverMdnsServices();
    connectEndpoint = findConnectEndpoint(pairing.serial, again.connect, hintEndpoint || pairing.endpoint);
  }
  if (!connectEndpoint) throw new Error('配对成功，但还没发现连接地址，请稍后再点扫描并连接');

  await connectWirelessDevice(connectEndpoint, {mode: 'wireless-debug', serial: pairing.serial});
  return {endpoint: connectEndpoint};
}

async function getDeviceWifiAddress(deviceId) {
  let output = '';
  try {
    output = await execAdb(['-s', deviceId, 'shell', 'ip', '-f', 'inet', 'addr', 'show', 'wlan0']);
  } catch (error) {}
  let match = output.match(/\binet\s+(\d{1,3}(?:\.\d{1,3}){3})\//);
  if (!match) {
    const routeOutput = await execAdb(['-s', deviceId, 'shell', 'ip', 'route']);
    match = routeOutput.match(/\bsrc\s+(\d{1,3}(?:\.\d{1,3}){3})\b/);
  }
  if (!match) throw new Error('未获取到手机 WLAN 地址，请确认手机已连接 Wi-Fi');
  return match[1];
}

async function enableAdbWifi(deviceId = null) {
  const targetDeviceId = await resolveTargetDeviceId(deviceId);
  if (!targetDeviceId) throw new Error('请先连接一个 USB 设备');
  if (!isUsbDeviceId(targetDeviceId)) throw new Error('请选择 USB 连接的设备');

  const ip = await getDeviceWifiAddress(targetDeviceId);
  const serial = (await getDeviceSerial(targetDeviceId)) || '';
  const name = (await fetchDeviceProperty(targetDeviceId, 'ro.product.model')) || targetDeviceId;
  const tcpipOutput = await execAdbOrThrow(['-s', targetDeviceId, 'tcpip', '5555'], '无法开启 ADB Wi-Fi');
  await sleep(1000);
  const endpoint = `${ip}:5555`;
  const connectOutput = await connectWirelessDevice(endpoint, {name, serial, mode: 'adb-wifi'});
  return {endpoint, output: `${tcpipOutput}\n${connectOutput}`};
}



function findLiveAdbId(endpoint, serial, mode, adbMap) {
  if (!adbMap) return null;
  if (mode === 'adb-wifi') {
    return endpoint && adbMap.get(endpoint) === 'device' ? endpoint : null;
  }
  if (endpoint && isWirelessDebugTransport(endpoint) && adbMap.get(endpoint) === 'device') {
    return endpoint;
  }
  if (!serial) return null;
  for (const [id, status] of adbMap) {
    if (status !== 'device') continue;
    // 只认无线调试 transport；同机 USB 序列号不算无线已连接
    if (!isWirelessDebugTransport(id)) continue;
    if (id === endpoint || parseAdbAliasSerial(id) === serial) return id;
  }
  return null;
}

function getLiveWirelessIds(adbMap, {adbId, endpoint, serial, mode}) {
  const ids = [];
  const add = id => {
    if (id && adbMap.has(id) && !ids.includes(id)) ids.push(id);
  };

  if (mode === 'adb-wifi') {
    add(endpoint);
    if (isAdbWifiTransport(adbId)) add(adbId);
    return ids;
  }

  if (isWirelessDebugTransport(adbId)) add(adbId);
  if (isWirelessDebugTransport(endpoint)) add(endpoint);
  if (serial) {
    adbMap.forEach((status, id) => {
      if (status !== 'device' && status !== 'offline') return;
      if (!isWirelessDebugTransport(id)) return;
      if (parseAdbAliasSerial(id) === serial || id === endpoint) add(id);
    });
  }
  return ids;
}

function findMatchingWirelessItem(items, session) {
  return items.find(item => {
    if ((item.mode || 'wireless-debug') !== session.mode) return false;
    if (item.endpoint === session.id || item.adbId === session.id) return true;
    return !!(session.serial && item.serial && item.serial === session.serial);
  });
}

async function collectConnectedWirelessSessions(adbMap) {
  const sessions = [];
  for (const [id, status] of adbMap) {
    if (status !== 'device' || isUsbDeviceId(id) || /^emulator-/.test(id)) continue;
    const mode = isTcpEndpoint(id) ? guessWirelessMode(id) : 'wireless-debug';
    let serial = parseAdbAliasSerial(id) || '';
    if (!serial && isTcpEndpoint(id)) serial = (await getDeviceSerial(id)) || '';
    if (!serial && isWirelessDebugAlias(id)) serial = (await getDeviceSerial(id)) || '';
    sessions.push({id, mode, serial});
  }
  return sessions;
}

async function syncConnectedWirelessItems(items, sessions, namedDevices, connectedIds) {
  for (const session of sessions) {
    const existing = findMatchingWirelessItem(items, session);
    if (existing) {
      existing.state = 'connected';
      existing.adbId = session.id;
      if (session.serial && !existing.serial) existing.serial = session.serial;
      if (isWeakDeviceName(existing.title, existing.serial || session.serial, existing.endpoint)) {
        const known = await findKnownDeviceName(existing.serial || session.serial, namedDevices, connectedIds);
        const model = await fetchDeviceProperty(session.id, 'ro.product.model');
        existing.title = preferDeviceName(
          [known, model, existing.title, existing.serial || session.serial, existing.endpoint],
          existing.serial || session.serial,
          existing.endpoint
        );
      }
      if (existing.remembered) {
        await rememberWirelessDevice({
          endpoint: existing.endpoint,
          adbId: session.id,
          name: existing.title,
          serial: existing.serial || session.serial,
          mode: existing.mode || session.mode
        });
      }
      continue;
    }
    const title = preferDeviceName([
      await findKnownDeviceName(session.serial, namedDevices, connectedIds),
      await fetchDeviceProperty(session.id, 'ro.product.model'),
      session.serial,
      session.id
    ], session.serial, session.id);
    items.push({
      key: session.id,
      title,
      endpoint: session.id,
      adbId: session.id,
      serial: session.serial || '',
      mode: session.mode,
      state: 'connected',
      remembered: false
    });
  }
}

function preferConnectedWirelessItem(current, next) {
  if (next.remembered && !current.remembered) return next;
  if (isTcpEndpoint(next.endpoint) && !isTcpEndpoint(current.endpoint)) return next;
  return current;
}

function dedupeConnectedWirelessItems(items) {
  const kept = [];
  const indexByKey = new Map();
  items.forEach(item => {
    if (item.state !== 'connected' || !item.serial) {
      kept.push(item);
      return;
    }
    const key = `${item.mode || 'wireless-debug'}:${item.serial}`;
    const existingIndex = indexByKey.get(key);
    if (existingIndex == null) {
      indexByKey.set(key, kept.length);
      kept.push(item);
      return;
    }
    kept[existingIndex] = preferConnectedWirelessItem(kept[existingIndex], item);
  });
  return kept;
}

module.exports = {
  getRememberedWirelessDevices,
  forgetWirelessDevice,
  getWirelessDeviceList,
  connectWirelessDevice,
  disconnectWirelessDevice,
  pairWirelessWithCode,
  enableAdbWifi,
  findLiveAdbId,
  connectSettleDecision,
  parseMdnsSerial,
  endpointHost,
  findConnectEndpoint,
  pickPairingService,
  isWeakDeviceName,
  preferDeviceName
};
