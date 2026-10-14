const {describe, it} = require('node:test');
const assert = require('node:assert/strict');
const {
  parseMdnsSerial,
  endpointHost,
  findConnectEndpoint,
  pickPairingService
} = require('../src/script/wireless');

describe('wireless helpers', () => {
  it('parses mdns serial from instance name', () => {
    assert.equal(parseMdnsSerial('adb-SERIAL123-abcd'), 'SERIAL123');
    assert.equal(parseMdnsSerial('studio-random'), null);
  });

  it('extracts host from endpoint', () => {
    assert.equal(endpointHost('192.168.1.2:37123'), '192.168.1.2');
    assert.equal(endpointHost('hostname'), 'hostname');
  });

  it('picks connect endpoint by serial/host', () => {
    const connect = [
      {serial: 'A', endpoint: '10.0.0.1:1111'},
      {serial: 'B', endpoint: '10.0.0.2:2222'}
    ];
    assert.equal(findConnectEndpoint('A', connect), '10.0.0.1:1111');
    assert.equal(findConnectEndpoint('A', connect, '10.0.0.1:9999'), '10.0.0.1:1111');
    assert.equal(findConnectEndpoint('Z', connect), null);
  });

  it('picks pairing service and ignores connect ports', () => {
    const discovered = {
      pairing: [
        {serial: 'A', endpoint: '10.0.0.1:37000'},
        {serial: 'A', endpoint: '10.0.0.1:37123'}
      ],
      connect: [
        {serial: 'A', endpoint: '10.0.0.1:37123'}
      ]
    };
    const picked = pickPairingService(discovered, '10.0.0.1:37123', 'A');
    assert.equal(picked.endpoint, '10.0.0.1:37000');
  });

  it('treats serial/alias as weak names and prefers model', () => {
    const {isWeakDeviceName, preferDeviceName} = require('../src/script/wireless');
    assert.equal(isWeakDeviceName('9AWAY1G5V9', '9AWAY1G5V9', '10.0.0.1:37123'), true);
    assert.equal(isWeakDeviceName('Pixel 3a', '9AWAY1G5V9', '10.0.0.1:37123'), false);
    assert.equal(
      preferDeviceName(['9AWAY1G5V9', 'Pixel 3a'], '9AWAY1G5V9', 'adb-9AWAY1G5V9-xx'),
      'Pixel 3a'
    );
  });

  it('requires device status for a live wireless connection', () => {
    const {findLiveAdbId} = require('../src/script/wireless');
    const map = new Map([
      ['10.0.0.1:5555', 'unauthorized'],
      ['10.0.0.2:5555', 'offline'],
      ['10.0.0.3:5555', 'device'],
      ['adb-SERIAL-xx', 'unauthorized'],
      ['10.0.0.4:37123', 'device']
    ]);
    assert.equal(findLiveAdbId('10.0.0.1:5555', 'SERIAL', 'adb-wifi', map), null);
    assert.equal(findLiveAdbId('10.0.0.2:5555', 'SERIAL', 'adb-wifi', map), null);
    assert.equal(findLiveAdbId('10.0.0.3:5555', 'SERIAL', 'adb-wifi', map), '10.0.0.3:5555');
    assert.equal(findLiveAdbId('10.0.0.4:37123', 'SERIAL', 'wireless-debug', map), '10.0.0.4:37123');
    assert.equal(findLiveAdbId('adb-SERIAL-xx', 'SERIAL', 'wireless-debug', map), null);
  });

  it('waits out offline handshake and leaves unauthorized connected', () => {
    const {connectSettleDecision} = require('../src/script/wireless');
    assert.equal(connectSettleDecision('device'), 'ready');
    assert.equal(connectSettleDecision('offline'), 'pending');
    assert.equal(connectSettleDecision('unauthorized'), 'unauthorized');
    assert.equal(connectSettleDecision(''), 'pending');
  });
});
