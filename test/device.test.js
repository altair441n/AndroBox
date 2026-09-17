const {describe, it} = require('node:test');
const assert = require('node:assert/strict');
const {
  parseAdbDevicesOutput,
  isTcpEndpoint,
  guessWirelessMode,
  isUsbDeviceId,
  isWirelessDebugAlias,
  parseAdbAliasSerial,
  isAdbWifiTransport,
  isWirelessDebugTransport,
  getConnectionKind,
  getUsableDeviceIds,
  chooseDeviceId
} = require('../src/script/device');

describe('device id helpers', () => {
  it('parses adb devices output', () => {
    const map = parseAdbDevicesOutput([
      'List of devices attached',
      'emulator-5554\tdevice',
      '1A2B3C4D\tdevice',
      '192.168.1.8:5555\toffline',
      'bad line'
    ].join('\n'));
    assert.equal(map.get('emulator-5554'), 'device');
    assert.equal(map.get('1A2B3C4D'), 'device');
    assert.equal(map.get('192.168.1.8:5555'), 'offline');
    assert.equal(map.has('bad'), false);
    assert.deepEqual(getUsableDeviceIds(map), ['emulator-5554', '1A2B3C4D']);
  });

  it('classifies transports', () => {
    assert.equal(isTcpEndpoint('10.0.0.1:5555'), true);
    assert.equal(isTcpEndpoint('serial'), false);
    assert.equal(guessWirelessMode('10.0.0.1:5555'), 'adb-wifi');
    assert.equal(guessWirelessMode('10.0.0.1:37000'), 'wireless-debug');
    assert.equal(isUsbDeviceId('1A2B3C4D'), true);
    assert.equal(isUsbDeviceId('10.0.0.1:5555'), false);
    assert.equal(isUsbDeviceId('emulator-5554'), false);
    assert.equal(isWirelessDebugAlias('adb-ABC123-xyz'), true);
    assert.equal(parseAdbAliasSerial('adb-SERIALNO-abcd'), 'SERIALNO');
    assert.equal(isAdbWifiTransport('10.0.0.1:5555'), true);
    assert.equal(isWirelessDebugTransport('10.0.0.1:37123'), true);
    assert.equal(getConnectionKind('emulator-5554'), '模拟器');
    assert.equal(getConnectionKind('10.0.0.1:5555'), 'ADB Wi-Fi');
    assert.equal(getConnectionKind('1A2B3C4D'), 'USB');
  });

  it('selects a usable device without reading the DOM', () => {
    const devices = [
      {id: 'device-a', status: 'device'},
      {id: 'device-b', status: 'device'}
    ];
    assert.equal(chooseDeviceId(devices, null, 'device-b'), 'device-b');
    assert.equal(chooseDeviceId(devices, null, 'missing'), 'device-a');
  });
});
