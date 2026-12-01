import test from 'node:test';
import assert from 'node:assert/strict';

import {
  NINEBOT_ADDR,
  NINEBOT_BMS_REG,
  NINEBOT_CMD,
  NINEBOT_ESC_REG,
  NINEBOT_NUS_RX_CHAR_UUID,
  NINEBOT_NUS_SERVICE_UUID,
  NINEBOT_NUS_TX_CHAR_UUID,
  type NinebotCryptoAdapter,
  NinebotEncryption2Session,
  NinebotStreamDecoder,
  decodeNinebotFrame,
  encodeNinebotFrame,
  encodeNinebotReadRequest,
  parseNinebotTelemetryFrame,
} from '../src/telemetry/protocols/ninebot';
import {
  XIAOMI_ADDR,
  XIAOMI_BMS_REG,
  XIAOMI_CMD,
  XIAOMI_ESC_REG,
  XIAOMI_MI_SERVICE_UUID,
  XiaomiStreamDecoder,
  decodeXiaomiFrame,
  encodeXiaomiFrame,
} from '../src/telemetry/protocols/xiaomi';
import {
  VESC_COMM_PACKET_ID,
  VESC_ETX,
  VESC_STX_LONG,
  VESC_STX_SHORT,
  VescStreamDecoder,
  buildVescGetValuesRequest,
  crc16Vesc,
  decodeVescFrame,
  encodeVescFrame,
  encodeVescGetValuesPayload,
  erpmDeltaTimeToKm,
  erpmToKmh,
  parseVescGetValuesPayload,
  tachometerDeltaToKm,
} from '../src/telemetry/protocols/vesc';
import {
  computeComplementSum16,
  fromBase64,
  toBase64,
  writeInt16LE,
  writeUint16LE,
  writeUint32LE,
} from '../src/telemetry/protocols/binary';
import { NinebotBleDriver } from '../src/telemetry/drivers/NinebotBleDriver';
import { XiaomiBleDriver } from '../src/telemetry/drivers/XiaomiBleDriver';
import { VescBleDriver } from '../src/telemetry/drivers/VescBleDriver';
import { MockNinebotDriver } from '../src/telemetry/drivers/MockNinebotDriver';
import {
  GpsFallbackDriver,
  haversineDistanceKm,
} from '../src/telemetry/drivers/GpsFallbackDriver';
import { DriverRegistry } from '../src/telemetry/DriverRegistry';
import {
  createBlePlxAdapter,
  isBlePlxAvailable,
  type BleCentralAdapter,
  type BleConnectedDevice,
  type BleScanDevice,
} from '../src/telemetry/blePlxBridge';
import {
  TelemetryManager,
  computeBackoffDelayMs,
} from '../src/telemetry/TelemetryManager';
import type { ConnectionStatus, ScooterTelemetry } from '../src/telemetry/types';

function createTestCryptoAdapter(): NinebotCryptoAdapter {
  const xorWithKeyAndCounter = (
    data: Uint8Array,
    key: Uint8Array,
    counter: number
  ): Uint8Array => {
    const out = new Uint8Array(data.length);
    for (let i = 0; i < data.length; i++) {
      const k = key[i % key.length] ?? 0;
      out[i] = (data[i] ?? 0) ^ k ^ (counter & 0xff);
    }
    return out;
  };

  return {
    deriveSessionKey({ serialOrName, deviceNonce }) {
      const key = new Uint8Array(16);
      for (let i = 0; i < 16; i++) {
        const s = serialOrName.charCodeAt(i % serialOrName.length) & 0xff;
        const n = deviceNonce[i % deviceNonce.length] ?? 0;
        key[i] = (s ^ n ^ (i * 17)) & 0xff;
      }
      return key;
    },
    buildSetPasswordPayload({ sessionKey, passwordToken }) {
      const out = new Uint8Array(passwordToken.length);
      for (let i = 0; i < passwordToken.length; i++) {
        out[i] = (passwordToken[i] ?? 0) ^ (sessionKey[i % sessionKey.length] ?? 0);
      }
      return out;
    },
    buildAuthProof({ sessionKey, deviceNonce }) {
      const proof = new Uint8Array(8);
      for (let i = 0; i < 8; i++) {
        proof[i] =
          ((sessionKey[i] ?? 0) + (deviceNonce[i % deviceNonce.length] ?? 0)) &
          0xff;
      }
      return proof;
    },
    encryptFrame(plainFrame, sessionKey, counter) {
      const cipher = xorWithKeyAndCounter(plainFrame, sessionKey, counter);
      const out = new Uint8Array(cipher.length + 2);
      out.set(cipher, 0);
      const mac = computeComplementSum16(cipher);
      writeUint16LE(out, cipher.length, mac);
      return out;
    },
    decryptFrame(encryptedFrame, sessionKey, expectedCounter) {
      if (encryptedFrame.length < 3) {
        return null;
      }
      const cipher = encryptedFrame.subarray(0, encryptedFrame.length - 2);
      const expectedMac =
        ((encryptedFrame[encryptedFrame.length - 2] ?? 0) |
          ((encryptedFrame[encryptedFrame.length - 1] ?? 0) << 8)) &
        0xffff;
      if (computeComplementSum16(cipher) !== expectedMac) {
        return null;
      }
      return xorWithKeyAndCounter(cipher, sessionKey, expectedCounter);
    },
  };
}

class MockBleConnectedDevice implements BleConnectedDevice {
  readonly id: string;
  readonly name: string | null;
  readonly writtenPackets: Array<{
    serviceUuid: string;
    characteristicUuid: string;
    payload: Uint8Array;
    withoutResponse: boolean;
  }> = [];
  private readonly notificationListeners = new Set<(chunk: Uint8Array) => void>();
  private readonly disconnectListeners = new Set<(err: Error | null) => void>();
  public disconnected = false;
  public onWrite?: (payload: Uint8Array) => void;

  constructor(id: string, name: string | null) {
    this.id = id;
    this.name = name;
  }

  async discoverAllServicesAndCharacteristics(): Promise<void> {}

  async writeCharacteristic(
    serviceUuid: string,
    characteristicUuid: string,
    payload: Uint8Array,
    withoutResponse = false
  ): Promise<void> {
    this.writtenPackets.push({
      serviceUuid,
      characteristicUuid,
      payload: payload.slice(),
      withoutResponse,
    });
    this.onWrite?.(payload.slice());
  }

  subscribeNotifications(
    _serviceUuid: string,
    _characteristicUuid: string,
    onData: (chunk: Uint8Array) => void
  ): () => void {
    this.notificationListeners.add(onData);
    return () => {
      this.notificationListeners.delete(onData);
    };
  }

  onDisconnected(listener: (error: Error | null) => void): () => void {
    this.disconnectListeners.add(listener);
    return () => {
      this.disconnectListeners.delete(listener);
    };
  }

  async disconnect(): Promise<void> {
    this.disconnected = true;
  }

  emitNotification(chunk: Uint8Array): void {
    for (const listener of this.notificationListeners) {
      listener(chunk.slice());
    }
  }

  simulateUnexpectedDrop(error: Error | null = new Error('Link supervision timeout')): void {
    this.disconnected = true;
    for (const listener of this.disconnectListeners) {
      listener(error);
    }
  }
}

class MockBleCentralAdapter implements BleCentralAdapter {
  public available = true;
  public scanning = false;
  public connectCount = 0;
  public failNextConnections = 0;
  private onScanDevice: ((d: BleScanDevice) => void) | null = null;
  private readonly devices = new Map<string, MockBleConnectedDevice>();

  registerMockDevice(device: MockBleConnectedDevice): void {
    this.devices.set(device.id, device);
  }

  isAvailable(): boolean {
    return this.available;
  }

  async startScan(
    _serviceUuids: string[] | null,
    onDevice: (device: BleScanDevice) => void
  ): Promise<void> {
    this.scanning = true;
    this.onScanDevice = onDevice;
  }

  emitScanResult(device: BleScanDevice): void {
    if (this.scanning && this.onScanDevice) {
      this.onScanDevice(device);
    }
  }

  async stopScan(): Promise<void> {
    this.scanning = false;
    this.onScanDevice = null;
  }

  async connect(deviceId: string): Promise<BleConnectedDevice> {
    this.connectCount += 1;
    if (this.failNextConnections > 0) {
      this.failNextConnections -= 1;
      throw new Error('GATT connection failed');
    }
    const dev = this.devices.get(deviceId);
    if (!dev) {
      throw new Error(`Unknown mock device ${deviceId}`);
    }
    dev.disconnected = false;
    return dev;
  }
}

test('binary Base64 helpers round-trip arbitrary byte lengths', () => {
  for (const len of [0, 1, 2, 3, 4, 19, 64]) {
    const input = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      input[i] = (i * 37 + 11) & 0xff;
    }
    const encoded = toBase64(input);
    const decoded = fromBase64(encoded);
    assert.deepEqual(decoded, input);
  }
});

test('Ninebot 0x5A 0xA5 frame encode/decode matches official reference packet and checksum', () => {
  assert.equal(
    NINEBOT_NUS_SERVICE_UUID,
    '6e400001-b5a3-f393-e0a9-e50e24dcca9e'
  );
  assert.equal(
    NINEBOT_NUS_RX_CHAR_UUID,
    '6e400002-b5a3-f393-e0a9-e50e24dcca9e'
  );
  assert.equal(
    NINEBOT_NUS_TX_CHAR_UUID,
    '6e400003-b5a3-f393-e0a9-e50e24dcca9e'
  );
  assert.equal(NINEBOT_ADDR.ESC, 0x20);
  assert.equal(NINEBOT_ADDR.DIS, 0x21);
  assert.equal(NINEBOT_ADDR.BMS, 0x22);
  assert.equal(NINEBOT_ADDR.BLE, 0x3e);
  assert.equal(NINEBOT_CMD.READ, 0x01);
  assert.equal(NINEBOT_CMD.WRITE, 0x02);

  // Reference Ninebot temperature response: 5A A5 02 20 3D 04 3E 36 01 27 FF (31.0 C)
  const referenceBytes = new Uint8Array([
    0x5a, 0xa5, 0x02, 0x20, 0x3d, 0x04, 0x3e, 0x36, 0x01, 0x27, 0xff,
  ]);
  const encoded = encodeNinebotFrame({
    src: NINEBOT_ADDR.ESC,
    dst: NINEBOT_ADDR.PC,
    cmd: NINEBOT_CMD.READ_RESPONSE,
    arg: NINEBOT_ESC_REG.TEMPERATURE,
    payload: new Uint8Array([0x36, 0x01]),
  });
  assert.deepEqual(encoded, referenceBytes);

  const decoded = decodeNinebotFrame(encoded);
  assert.ok(decoded);
  assert.equal(decoded.src, 0x20);
  assert.equal(decoded.dst, 0x3d);
  assert.equal(decoded.cmd, 0x04);
  assert.equal(decoded.arg, 0x3e);
  assert.equal(decoded.checksum, 0xff27);

  const patch = parseNinebotTelemetryFrame(decoded);
  assert.deepEqual(patch, { tempC: 31.0 });

  // Corrupted checksum must fail validation
  const corrupted = encoded.slice();
  corrupted[corrupted.length - 1] = (corrupted[corrupted.length - 1] ?? 0) ^ 0x01;
  assert.equal(decodeNinebotFrame(corrupted), null);
});

test('NinebotBleDriver reassembles chunked notifications, skips noise, and merges ESC+BMS', () => {
  const driver = new NinebotBleDriver({ now: () => 1_700_000_000_000 });
  const requests = driver.buildPollRequests();
  assert.equal(requests.length, 4);
  for (const req of requests) {
    const decodedReq = decodeNinebotFrame(req);
    assert.ok(decodedReq);
    assert.equal(decodedReq.cmd, NINEBOT_CMD.READ);
    assert.equal(decodedReq.src, NINEBOT_ADDR.BLE);
  }

  // Build ESC 0xB0 live block (24 bytes) + BMS 0x31 block (10 bytes)
  const escPayload = new Uint8Array(24);
  writeUint16LE(escPayload, 0, 0); // error = 0
  writeUint16LE(escPayload, 4, 2); // Sport mode
  writeUint16LE(escPayload, 8, 78); // 78%
  writeInt16LE(escPayload, 10, 245); // 24.5 km/h
  writeUint32LE(escPayload, 14, 123_450); // 123.45 km
  writeUint16LE(escPayload, 18, 425); // 4.25 km trip
  writeInt16LE(escPayload, 22, 294); // 29.4 C

  const escFrame = encodeNinebotFrame({
    src: NINEBOT_ADDR.ESC,
    dst: NINEBOT_ADDR.BLE,
    cmd: NINEBOT_CMD.READ_RESPONSE,
    arg: NINEBOT_ESC_REG.LIVE_BLOCK,
    payload: escPayload,
  });

  const bmsPayload = new Uint8Array(10);
  writeUint16LE(bmsPayload, 0, 11800);
  writeUint16LE(bmsPayload, 2, 77); // 77%
  writeInt16LE(bmsPayload, 4, 1425); // 14.25 A
  writeUint16LE(bmsPayload, 6, 3985); // 39.85 V
  bmsPayload[8] = 48; // 28 C
  bmsPayload[9] = 50; // 30 C -> avg 29.0 C

  const bmsFrame = encodeNinebotFrame({
    src: NINEBOT_ADDR.BMS,
    dst: NINEBOT_ADDR.BLE,
    cmd: NINEBOT_CMD.READ_RESPONSE,
    arg: NINEBOT_BMS_REG.REMAINING_CAPACITY_MAH,
    payload: bmsPayload,
  });

  // Prepend false 5A A5 noise + concatenate both frames + split into 7-byte chunks
  const noise = new Uint8Array([0x00, 0x5a, 0xa5, 0x02, 0xaa, 0xbb, 0xcc]);
  const stream = new Uint8Array(noise.length + escFrame.length + bmsFrame.length);
  stream.set(noise, 0);
  stream.set(escFrame, noise.length);
  stream.set(bmsFrame, noise.length + escFrame.length);

  let telemetry: ScooterTelemetry | null = null;
  for (let i = 0; i < stream.length; i += 7) {
    const chunk = stream.subarray(i, Math.min(stream.length, i + 7));
    const next = driver.ingestBytes(chunk, telemetry);
    if (next !== null) {
      telemetry = next;
    }
  }

  assert.ok(telemetry);
  assert.equal(telemetry.brand, 'ninebot');
  assert.equal(telemetry.speedKmh, 24.5);
  assert.equal(telemetry.odometerKm, 123.45);
  assert.equal(telemetry.tripKm, 4.25);
  assert.equal(telemetry.rideMode, 'Sport');
  assert.equal(telemetry.batteryPercent, 77);
  assert.equal(telemetry.currentA, 14.25);
  assert.equal(telemetry.packVoltageV, 39.85);
  assert.equal(telemetry.tempC, 29);
  assert.equal(telemetry.errorCode, 0);
  assert.equal(telemetry.encryptedSession, false);

  // Also test individual register decoder coverage (0x25 range)
  const decoder = new NinebotStreamDecoder();
  const rangePayload = new Uint8Array(2);
  writeUint16LE(rangePayload, 0, 3150); // 31.50 km
  const rangeFrame = encodeNinebotFrame({
    src: NINEBOT_ADDR.ESC,
    dst: NINEBOT_ADDR.BLE,
    cmd: NINEBOT_CMD.READ_RESPONSE,
    arg: NINEBOT_ESC_REG.ESTIMATED_RANGE,
    payload: rangePayload,
  });
  const parsedFrames = decoder.push(rangeFrame);
  assert.equal(parsedFrames.length, 1);
  assert.deepEqual(parseNinebotTelemetryFrame(parsedFrames[0]!), {
    estimatedRangeKm: 31.5,
  });
});

test('NinebotEncryption2Session transitions none -> PRE_COMM -> SET_PWD -> AUTH -> authenticated and encrypts frames', async () => {
  const crypto = createTestCryptoAdapter();
  const session = new NinebotEncryption2Session({
    cryptoAdapter: crypto,
    serialOrName: 'N4GSD1234',
    passwordToken: new Uint8Array([1, 2, 3, 4, 5, 6]),
  });

  assert.equal(session.phase, 'none');
  assert.equal(session.isAuthenticated, false);

  const preCommReq = decodeNinebotFrame(session.beginHandshake());
  assert.ok(preCommReq);
  assert.equal(preCommReq.cmd, NINEBOT_CMD.PRE_COMM);
  assert.equal(session.phase, 'PRE_COMM');

  const preCommAck = decodeNinebotFrame(
    encodeNinebotFrame({
      src: NINEBOT_ADDR.ESC,
      dst: NINEBOT_ADDR.BLE,
      cmd: NINEBOT_CMD.PRE_COMM,
      arg: 0x00,
      payload: new Uint8Array([0x11, 0x22, 0x33, 0x44]),
    })
  )!;
  const step2 = await session.handleHandshakeFrame(preCommAck);
  assert.equal(step2.phase, 'SET_PWD');
  assert.equal(step2.authenticated, false);
  assert.ok(step2.nextFrame);
  assert.equal(decodeNinebotFrame(step2.nextFrame)?.cmd, NINEBOT_CMD.SET_PWD);

  const setPwdAck = decodeNinebotFrame(
    encodeNinebotFrame({
      src: NINEBOT_ADDR.ESC,
      dst: NINEBOT_ADDR.BLE,
      cmd: NINEBOT_CMD.SET_PWD,
      arg: 0x00,
      payload: new Uint8Array([0x00]),
    })
  )!;
  const step3 = await session.handleHandshakeFrame(setPwdAck);
  assert.equal(step3.phase, 'AUTH');
  assert.equal(step3.authenticated, false);
  assert.ok(step3.nextFrame);
  assert.equal(decodeNinebotFrame(step3.nextFrame)?.cmd, NINEBOT_CMD.AUTH);

  const authAck = decodeNinebotFrame(
    encodeNinebotFrame({
      src: NINEBOT_ADDR.ESC,
      dst: NINEBOT_ADDR.BLE,
      cmd: NINEBOT_CMD.AUTH,
      arg: 0x00,
      payload: new Uint8Array([0x00]),
    })
  )!;
  const step4 = await session.handleHandshakeFrame(authAck);
  assert.equal(step4.phase, 'authenticated');
  assert.equal(step4.authenticated, true);
  assert.equal(step4.nextFrame, null);
  assert.equal(session.isAuthenticated, true);

  // Encrypted frame round-trip & MAC tamper rejection
  const plain = encodeNinebotReadRequest(NINEBOT_ADDR.ESC, NINEBOT_ESC_REG.SPEED, 2);
  const encrypted = await session.encryptOutgoingFrame(plain);
  assert.equal(session.txCounter, 1);

  const key = session.sessionKey!;
  const peerPlain = await crypto.decryptFrame(encrypted, key, 0);
  assert.deepEqual(peerPlain, plain);

  const peerResponse = encodeNinebotFrame({
    src: NINEBOT_ADDR.ESC,
    dst: NINEBOT_ADDR.BLE,
    cmd: NINEBOT_CMD.READ_RESPONSE,
    arg: NINEBOT_ESC_REG.SPEED,
    payload: new Uint8Array([0xfa, 0x00]), // 250 -> 25.0 km/h
  });
  const encryptedResp = await crypto.encryptFrame(peerResponse, key, 0);
  const tampered = encryptedResp.slice();
  tampered[0] = (tampered[0] ?? 0) ^ 0xff;
  assert.equal(await session.decryptIncomingFrame(tampered), null);
  assert.equal(session.rxCounter, 0);

  const decryptedResp = await session.decryptIncomingFrame(encryptedResp);
  assert.deepEqual(decryptedResp, peerResponse);
  assert.equal(session.rxCounter, 1);

  // Rejected AUTH resets state back to 'none'
  const failingSession = new NinebotEncryption2Session({
    cryptoAdapter: crypto,
    requireSetPwd: false,
  });
  failingSession.beginHandshake();
  const s2 = await failingSession.handleHandshakeFrame(preCommAck);
  assert.equal(s2.phase, 'AUTH');
  const badAuthAck = decodeNinebotFrame(
    encodeNinebotFrame({
      src: NINEBOT_ADDR.ESC,
      dst: NINEBOT_ADDR.BLE,
      cmd: NINEBOT_CMD.AUTH,
      arg: 0x00,
      payload: new Uint8Array([0x01]),
    })
  )!;
  await assert.rejects(() => failingSession.handleHandshakeFrame(badAuthAck));
  assert.equal(failingSession.phase, 'none');
});

test('Xiaomi 0x55 0xAA framing, checksum, and XiaomiBleDriver read-only parsing', () => {
  const driver = new XiaomiBleDriver({ now: () => 1_700_000_000_500 });
  const polls = driver.buildPollRequests();
  assert.equal(polls.length, 4);
  for (const poll of polls) {
    const decoded = decodeXiaomiFrame(poll);
    assert.ok(decoded);
    assert.equal(decoded.cmd, XIAOMI_CMD.READ);
  }

  // Bad checksum fails validation
  const bad = polls[0]!.slice();
  bad[bad.length - 1] = (bad[bad.length - 1] ?? 0) ^ 0x55;
  assert.equal(decodeXiaomiFrame(bad), null);

  // Build ESC 0xB0 block (speed in 0.001 km/h = 21500 => 21.5 km/h)
  const escLive = new Uint8Array(24);
  writeUint16LE(escLive, 0, 0);
  writeUint16LE(escLive, 4, 1); // Eco
  writeUint16LE(escLive, 8, 64); // 64%
  writeInt16LE(escLive, 10, 21500); // 21.5 km/h
  writeUint32LE(escLive, 14, 54_320); // 54.32 km
  writeUint16LE(escLive, 18, 310); // 3.10 km
  writeInt16LE(escLive, 22, 265); // 26.5 C

  const escResp = encodeXiaomiFrame({
    addr: XIAOMI_ADDR.ESC_RESPONSE,
    cmd: XIAOMI_CMD.READ,
    reg: XIAOMI_ESC_REG.LIVE_BLOCK,
    payload: escLive,
  });

  const bmsData = new Uint8Array(10);
  writeUint16LE(bmsData, 0, 7200);
  writeUint16LE(bmsData, 2, 65);
  writeInt16LE(bmsData, 4, 980); // 9.8 A
  writeUint16LE(bmsData, 6, 3840); // 38.4 V
  bmsData[8] = 45; // 25 C
  bmsData[9] = 47; // 27 C -> 26.0 C

  const bmsResp = encodeXiaomiFrame({
    addr: XIAOMI_ADDR.BMS_RESPONSE,
    cmd: XIAOMI_CMD.READ,
    reg: XIAOMI_BMS_REG.STATUS_BLOCK,
    payload: bmsData,
  });

  const streamDec = new XiaomiStreamDecoder();
  assert.equal(streamDec.push(escResp.subarray(0, 8)).length, 0);
  assert.equal(streamDec.push(escResp.subarray(8)).length, 1);

  let telemetry = driver.ingestBytes(escResp.subarray(0, 10), null);
  assert.equal(telemetry, null);
  telemetry = driver.ingestBytes(escResp.subarray(10), telemetry);
  assert.ok(telemetry);
  assert.equal(telemetry.brand, 'xiaomi');
  assert.equal(telemetry.speedKmh, 21.5);
  assert.equal(telemetry.odometerKm, 54.32);
  assert.equal(telemetry.tripKm, 3.1);
  assert.equal(telemetry.rideMode, 'Eco');

  telemetry = driver.ingestBytes(bmsResp, telemetry);
  assert.ok(telemetry);
  assert.equal(telemetry.batteryPercent, 65);
  assert.equal(telemetry.currentA, 9.8);
  assert.equal(telemetry.packVoltageV, 38.4);
  assert.equal(telemetry.tempC, 26);
});

test('VESC CRC16, short/long framing, COMM_GET_VALUES encode/decode, and ERPM/distance math', () => {
  // Known COMM_GET_VALUES request packet: 02 01 04 40 84 03
  assert.equal(crc16Vesc(new Uint8Array([VESC_COMM_PACKET_ID.COMM_GET_VALUES])), 0x4084);
  assert.deepEqual(
    buildVescGetValuesRequest(),
    new Uint8Array([0x02, 0x01, 0x04, 0x40, 0x84, 0x03])
  );

  // Short frame + long frame round-trip
  const valuesPayload = encodeVescGetValuesPayload({
    tempMosC: 42.3,
    tempMotorC: 51.2,
    avgMotorCurrentA: 34.56,
    avgInputCurrentA: 18.25,
    dutyNow: 0.65,
    erpm: 6000,
    inputVoltageV: 50.4,
    ampHours: 2.5,
    wattHours: 120.5,
    tachometer: 18000,
    tachometerAbs: 18000,
    faultCode: 0,
  });
  const shortFrame = encodeVescFrame(valuesPayload);
  assert.equal(shortFrame[0], VESC_STX_SHORT);
  assert.equal(shortFrame[shortFrame.length - 1], VESC_ETX);
  const decodedShort = decodeVescFrame(shortFrame);
  assert.ok(decodedShort);
  assert.equal(decodedShort.isLong, false);

  const longPayload = new Uint8Array(300);
  longPayload.set(valuesPayload, 0);
  const longFrame = encodeVescFrame(longPayload);
  assert.equal(longFrame[0], VESC_STX_LONG);
  const decodedLong = decodeVescFrame(longFrame);
  assert.ok(decodedLong);
  assert.equal(decodedLong.isLong, true);
  assert.equal(decodedLong.payload.length, 300);

  // Corrupted CRC fails
  const badFrame = shortFrame.slice();
  badFrame[badFrame.length - 2] = (badFrame[badFrame.length - 2] ?? 0) ^ 0x01;
  assert.equal(decodeVescFrame(badFrame), null);

  // Parse COMM_GET_VALUES
  const parsed = parseVescGetValuesPayload(decodedShort.payload);
  assert.ok(parsed);
  assert.equal(parsed.tempMosC, 42.3);
  assert.equal(parsed.avgInputCurrentA, 18.25);
  assert.equal(parsed.erpm, 6000);
  assert.equal(parsed.inputVoltageV, 50.4);
  assert.equal(parsed.tachometerAbs, 18000);
  assert.equal(parsed.faultCode, 0);

  // ERPM -> km/h and tachometer delta math (254mm wheel, 15 pole pairs)
  const drivetrain = { wheelDiameterMm: 254, polePairs: 15 };
  const expectedKmh = ((6000 / 15) * (Math.PI * 0.254) * 60) / 1000;
  assert.ok(Math.abs(erpmToKmh(6000, drivetrain) - expectedKmh) < 1e-9);

  // 1 wheel revolution = 6 * 15 = 90 tachometer counts -> pi * 0.254 m
  const oneRevKm = tachometerDeltaToKm(90, drivetrain);
  assert.ok(Math.abs(oneRevKm - (Math.PI * 254) / 1_000_000) < 1e-9);
  assert.ok(
    Math.abs(erpmDeltaTimeToKm(6000, 3_600_000, drivetrain) - expectedKmh) <
      1e-6
  );

  // VescBleDriver chunked ingestion + tachometer integration + 13S Li-ion %
  const vescDriver = new VescBleDriver({
    wheelDiameterMm: 254,
    polePairs: 15,
    seriesCells: 13,
    initialOdometerKm: 10,
    now: () => 1_700_000_001_000,
  });
  const stream = new VescStreamDecoder();
  assert.equal(stream.push(shortFrame.subarray(0, 12)).length, 0);
  assert.equal(stream.push(shortFrame.subarray(12)).length, 1);

  const first = vescDriver.ingestBytes(shortFrame, null);
  assert.ok(first);
  assert.equal(first.tripKm, 0);
  assert.equal(first.packVoltageV, 50.4);
  assert.equal(first.tempC, 42.3);
  assert.ok(first.batteryPercent !== null && first.batteryPercent > 50);

  // Advance 9000 tachometer counts = 100 wheel revolutions
  const secondFrame = encodeVescFrame(
    encodeVescGetValuesPayload({
      tempMosC: 43.0,
      avgInputCurrentA: 15.0,
      erpm: 6000,
      inputVoltageV: 50.1,
      tachometer: 27000,
      tachometerAbs: 27000,
      faultCode: 0,
    })
  );
  const second = vescDriver.ingestBytes(secondFrame, first);
  assert.ok(second);
  const expectedTrip = (100 * Math.PI * 254) / 1_000_000;
  assert.ok(Math.abs(second.tripKm - expectedTrip) < 1e-6);
  assert.ok(Math.abs(second.odometerKm - (10 + expectedTrip)) < 1e-6);
});

test('MockNinebotDriver encodes authentic 0x5A 0xA5 binary frames and round-trips through NinebotBleDriver', () => {
  let fakeNow = 1_700_000_000_000;
  const mock = new MockNinebotDriver({
    initialBatteryPercent: 85,
    initialOdometerKm: 500,
    targetCruiseKmh: 24,
    rideMode: 'Sport',
    now: () => fakeNow,
  });
  mock.setTargetSpeedKmh(20);

  // Verify every emitted frame decodes cleanly as a valid 0x5A 0xA5 frame
  mock.stepPhysics(1000);
  const rawFrames = mock.encodeTelemetryFrames();
  assert.equal(rawFrames.length, 3);
  for (const frameBytes of rawFrames) {
    assert.equal(frameBytes[0], 0x5a);
    assert.equal(frameBytes[1], 0xa5);
    assert.ok(decodeNinebotFrame(frameBytes));
  }

  // Exercise full MTU-chunked binary round-trip via NinebotBleDriver
  let telemetry: ScooterTelemetry | null = null;
  for (let i = 0; i < 20; i++) {
    fakeNow += 500;
    telemetry = mock.tick(500, telemetry, 17);
  }

  assert.ok(telemetry);
  assert.equal(telemetry.brand, 'ninebot');
  assert.equal(telemetry.source, 'simulator');
  assert.ok(telemetry.speedKmh > 15 && telemetry.speedKmh <= 21);
  assert.ok(telemetry.tripKm > 0.03);
  assert.ok(telemetry.odometerKm > 500);
  assert.ok(telemetry.batteryPercent !== null && telemetry.batteryPercent <= 85);
  assert.ok(telemetry.packVoltageV !== null && telemetry.packVoltageV > 35);
  assert.ok(telemetry.currentA !== null && telemetry.currentA > 0);
  assert.ok(telemetry.tempC !== null && telemetry.tempC >= 24);
  assert.ok(telemetry.estimatedRangeKm !== null && telemetry.estimatedRangeKm > 20);
  assert.equal(telemetry.rideMode, 'Sport');
});

test('GpsFallbackDriver accumulates Haversine distance, speed, and Wh-based battery/range estimates', () => {
  const gps = new GpsFallbackDriver({
    packCapacityWh: 500,
    consumptionWhPerKm: 20,
    initialBatteryPercent: 100,
    initialOdometerKm: 100,
  });

  // 1 degree of latitude is ~111.195 km -> 0.044966 deg is ~5.0 km
  const p0 = { latitude: 37.7749, longitude: -122.4194, speedMps: 0, timestampMs: 0 };
  const dLatFor5Km = 5.0 / haversineDistanceKm(p0, { latitude: 38.7749, longitude: -122.4194 });
  const p1 = {
    latitude: p0.latitude + dLatFor5Km,
    longitude: p0.longitude,
    speedMps: 5, // 18 km/h
    timestampMs: 1_000_000,
  };

  const s0 = gps.ingestLocationSample(p0);
  assert.equal(s0.tripKm, 0);
  assert.equal(s0.batteryPercent, 100);
  assert.equal(s0.estimatedRangeKm, 25);

  const s1 = gps.ingestLocationSample(p1);
  assert.equal(s1.source, 'gps-fallback');
  assert.equal(s1.speedKmh, 18);
  assert.ok(Math.abs(s1.tripKm - 5.0) < 0.02);
  assert.ok(Math.abs(s1.odometerKm - 105.0) < 0.02);
  // 5 km * 20 Wh/km = 100 Wh consumed from 500 Wh -> 80% left, 20 km range
  assert.ok(s1.batteryPercent !== null && Math.abs(s1.batteryPercent - 80) < 0.2);
  assert.ok(
    s1.estimatedRangeKm !== null && Math.abs(s1.estimatedRangeKm - 20) < 0.2
  );

  // Inaccurate GPS spike must be ignored for distance accumulation
  const noisy = gps.ingestLocationSample({
    latitude: 40.0,
    longitude: -120.0,
    accuracyMeters: 500,
    speedKmh: 0,
    timestampMs: 1_005_000,
  });
  assert.equal(noisy.tripKm, s1.tripKm);

  // Calibrate odometer directly and via updateConfig while preserving tripKm
  gps.setOdometerKm(-25);
  assert.equal(gps.getOdometerKm(), 0);
  gps.setOdometerKm(432.5);
  assert.equal(gps.getOdometerKm(), 432.5);
  assert.ok(Math.abs(gps.getTripKm() - 5.0) < 0.02);

  gps.updateConfig({
    packCapacityWh: 600,
    consumptionWhPerKm: 15,
    batteryPercent: 50,
    odometerKm: 888.8,
  });
  const afterCal = gps.getSnapshot();
  assert.equal(afterCal.odometerKm, 888.8);
  assert.ok(Math.abs(afterCal.tripKm - 5.0) < 0.02);
  assert.equal(afterCal.batteryPercent, 50);
  // 50% of 600 Wh = 300 Wh; 300 / 15 Wh/km = 20 km remaining
  assert.equal(afterCal.estimatedRangeKm, 20);
});

test('DriverRegistry fingerprints Ninebot, Xiaomi, VESC, Apollo, generic NUS, and fallback', () => {
  const registry = new DriverRegistry();

  assert.deepEqual(
    registry.fingerprintAdvertisement({ name: 'NBG301234', serviceUuids: [] }).brand,
    'ninebot'
  );
  assert.equal(
    registry.fingerprintAdvertisement({ name: 'Segway Ninebot Max', serviceUuids: [] })
      .confidence,
    'high'
  );
  assert.equal(
    registry.fingerprintAdvertisement({ name: 'MIScooter4567', serviceUuids: [] })
      .brand,
    'xiaomi'
  );
  assert.equal(
    registry.fingerprintAdvertisement({
      name: 'Unknown',
      serviceUuids: [XIAOMI_MI_SERVICE_UUID],
    }).brand,
    'xiaomi'
  );
  assert.equal(
    registry.fingerprintAdvertisement({ name: 'Metr Pro 2', serviceUuids: [] })
      .brand,
    'vesc'
  );
  assert.equal(
    registry.fingerprintAdvertisement({ name: 'Apollo City Pro', serviceUuids: [] })
      .brand,
    'apollo'
  );
  assert.equal(
    registry.fingerprintAdvertisement({
      name: 'Generic UART',
      serviceUuids: [NINEBOT_NUS_SERVICE_UUID],
    }).confidence,
    'medium'
  );
  assert.equal(
    registry.fingerprintAdvertisement({
      name: 'Headphones',
      serviceUuids: ['0000180f-0000-1000-8000-00805f9b34fb'],
    }).brand,
    'gps-fallback'
  );
});

test('blePlxBridge stays inert and safe in Node', () => {
  assert.equal(isBlePlxAvailable(), false);
  const adapter = createBlePlxAdapter();
  assert.equal(adapter.isAvailable(), false);
});

test('TelemetryManager orchestrates scan, BLE connect, Encryption2, reconnect backoff, simulator, and GPS fallback', async () => {
  assert.equal(computeBackoffDelayMs(1, 1000, 30000), 1000);
  assert.equal(computeBackoffDelayMs(2, 1000, 30000), 2000);
  assert.equal(computeBackoffDelayMs(5, 1000, 10000), 10000);

  const mockBle = new MockBleCentralAdapter();
  const mockDevice = new MockBleConnectedDevice('dev-nb-1', 'NBG3011');
  mockBle.registerMockDevice(mockDevice);

  const manager = new TelemetryManager({
    bleAdapter: mockBle,
    pollIntervalMs: 0, // disable interval polling for deterministic unit assertions
    reconnectBaseDelayMs: 25,
    reconnectMaxDelayMs: 100,
    maxReconnectAttempts: 2,
    simulatorStepMs: 0,
  });

  const statuses: ConnectionStatus[] = [];
  const receivedTelemetry: ScooterTelemetry[] = [];
  manager.subscribeStatus((status) => statuses.push(status));
  manager.subscribeTelemetry((t) => receivedTelemetry.push(t));

  // 1. Scan & fingerprint
  await manager.startScan({ timeoutMs: 0 });
  mockBle.emitScanResult({
    id: 'dev-unk',
    name: 'Speaker',
    rssi: -40,
    serviceUuids: [],
  });
  mockBle.emitScanResult({
    id: 'dev-nb-1',
    name: 'NBG3011',
    rssi: -62,
    serviceUuids: [NINEBOT_NUS_SERVICE_UUID],
  });
  await manager.stopScan();
  const scanned = manager.getState().discoveredDevices;
  assert.equal(scanned.length, 2);
  assert.equal(scanned[0]?.id, 'dev-nb-1'); // high confidence ranked before fallback

  // 2. Connect & receive chunked binary BLE telemetry
  await manager.connectToScooter('dev-nb-1');
  assert.equal(manager.getState().status, 'connected');
  assert.ok(mockDevice.writtenPackets.length >= 1);

  const speedPayload = new Uint8Array(2);
  writeInt16LE(speedPayload, 0, 275); // 27.5 km/h
  const speedFrame = encodeNinebotFrame({
    src: NINEBOT_ADDR.ESC,
    dst: NINEBOT_ADDR.BLE,
    cmd: NINEBOT_CMD.READ_RESPONSE,
    arg: NINEBOT_ESC_REG.SPEED,
    payload: speedPayload,
  });
  mockDevice.emitNotification(speedFrame.subarray(0, 5));
  mockDevice.emitNotification(speedFrame.subarray(5));
  await new Promise((r) => setTimeout(r, 15));

  assert.equal(receivedTelemetry.at(-1)?.speedKmh, 27.5);

  // 3. Unexpected drop triggers exponential backoff reconnect and recovers
  mockBle.failNextConnections = 1;
  mockDevice.simulateUnexpectedDrop();
  await new Promise((r) => setTimeout(r, 140));
  assert.equal(manager.getState().status, 'connected');
  assert.equal(manager.getState().reconnectAttempt, 0);
  assert.ok(statuses.includes('reconnecting'));

  // 4. Exhausted reconnect transitions to error
  mockBle.failNextConnections = 10;
  mockDevice.simulateUnexpectedDrop();
  await new Promise((r) => setTimeout(r, 160));
  assert.equal(manager.getState().status, 'error');

  // 5. Simulator mode runs authentic binary pipeline
  await manager.startSimulator({ initialBatteryPercent: 90, targetCruiseKmh: 22 });
  assert.equal(manager.getState().source, 'simulator');
  const simSample = manager.stepSimulator(1000);
  assert.ok(simSample);
  assert.equal(simSample.brand, 'ninebot');
  assert.equal(simSample.source, 'simulator');

  // 6. GPS fallback mode
  await manager.startGpsFallback({ packCapacityWh: 400, consumptionWhPerKm: 20 });
  assert.equal(manager.getState().source, 'gps-fallback');
  const gpsOut = manager.pushGpsSample({
    latitude: 37.7749,
    longitude: -122.4194,
    speedMps: 6,
    timestampMs: 1000,
  });
  assert.equal(gpsOut.speedKmh, 21.6);

  await manager.dispose();
  assert.equal(manager.getState().status, 'disconnected');
});

test('TelemetryManager runs Ninebot Encryption2 handshake before encrypted polling', async () => {
  const crypto = createTestCryptoAdapter();
  const mockBle = new MockBleCentralAdapter();
  const mockDevice = new MockBleConnectedDevice('dev-enc-1', 'NBF30');
  mockBle.registerMockDevice(mockDevice);

  const serverSessionKey = await crypto.deriveSessionKey({
    serialOrName: 'NBF30',
    deviceNonce: new Uint8Array([9, 8, 7, 6]),
  });

  // Wire responder for PRE_COMM -> SET_PWD -> AUTH -> encrypted READ
  mockDevice.onWrite = (payload) => {
    const plain = decodeNinebotFrame(payload);
    if (plain) {
      if (plain.cmd === NINEBOT_CMD.PRE_COMM) {
        mockDevice.emitNotification(
          encodeNinebotFrame({
            src: NINEBOT_ADDR.ESC,
            dst: NINEBOT_ADDR.BLE,
            cmd: NINEBOT_CMD.PRE_COMM,
            arg: 0,
            payload: new Uint8Array([9, 8, 7, 6]),
          })
        );
      } else if (plain.cmd === NINEBOT_CMD.SET_PWD) {
        mockDevice.emitNotification(
          encodeNinebotFrame({
            src: NINEBOT_ADDR.ESC,
            dst: NINEBOT_ADDR.BLE,
            cmd: NINEBOT_CMD.SET_PWD,
            arg: 0,
            payload: new Uint8Array([0]),
          })
        );
      } else if (plain.cmd === NINEBOT_CMD.AUTH) {
        mockDevice.emitNotification(
          encodeNinebotFrame({
            src: NINEBOT_ADDR.ESC,
            dst: NINEBOT_ADDR.BLE,
            cmd: NINEBOT_CMD.AUTH,
            arg: 0,
            payload: new Uint8Array([0]),
          })
        );
      }
      return;
    }

    // Encrypted poll packet
    void (async () => {
      const decrypted = await crypto.decryptFrame(payload, serverSessionKey, 0);
      if (decrypted) {
        const respPlain = encodeNinebotFrame({
          src: NINEBOT_ADDR.ESC,
          dst: NINEBOT_ADDR.BLE,
          cmd: NINEBOT_CMD.READ_RESPONSE,
          arg: NINEBOT_ESC_REG.SPEED,
          payload: new Uint8Array([0xc8, 0x00]), // 200 -> 20.0 km/h
        });
        const respEnc = await crypto.encryptFrame(respPlain, serverSessionKey, 0);
        mockDevice.emitNotification(respEnc);
      }
    })();
  };

  const registry = new DriverRegistry();
  registry.registerDriver(
    new NinebotBleDriver({
      encryption2: {
        cryptoAdapter: crypto,
        serialOrName: 'NBF30',
        passwordToken: new Uint8Array([1, 2, 3, 4]),
      },
    })
  );

  const manager = new TelemetryManager({
    registry,
    bleAdapter: mockBle,
    pollIntervalMs: 0,
  });

  await manager.connectToScooter('dev-enc-1', { brandOverride: 'ninebot' });
  assert.equal(manager.getState().authPhase, 'authenticated');

  await new Promise((r) => setTimeout(r, 25));
  const lastTelemetry = manager.getState().telemetry;
  assert.ok(lastTelemetry);
  assert.equal(lastTelemetry.encryptedSession, true);
  assert.equal(lastTelemetry.speedKmh, 20.0);

  await manager.dispose();
});

test('TelemetryManager GPS backup mode: updateGpsFallbackConfig, ensureGpsBackupActive, autoFallbackOnScanEmpty & backupFallbackReason', async () => {
  const mockBle = new MockBleCentralAdapter();
  const mockDevice = new MockBleConnectedDevice('dev-drop', 'NBG3099');
  mockBle.registerMockDevice(mockDevice);

  const manager = new TelemetryManager({
    bleAdapter: mockBle,
    pollIntervalMs: 0,
    reconnectBaseDelayMs: 15,
    reconnectMaxDelayMs: 30,
    maxReconnectAttempts: 1,
    simulatorStepMs: 0,
    autoFallbackOnScanEmpty: true,
    autoFallbackOnReconnectExhausted: true,
    gpsOptions: {
      packCapacityWh: 551,
      consumptionWhPerKm: 16,
      initialOdometerKm: 120,
      initialBatteryPercent: 90,
    },
  });

  const emitted: ScooterTelemetry[] = [];
  manager.subscribeTelemetry((sample) => emitted.push(sample));

  // 1. updateGpsFallbackConfig returns null when GPS fallback is not active
  assert.equal(
    manager.updateGpsFallbackConfig({ batteryPercent: 75 }),
    null
  );

  // 2. Manual stopScan with 0 devices does NOT trigger autoFallbackOnScanEmpty
  await manager.startScan({ timeoutMs: 200 });
  await manager.stopScan();
  assert.equal(manager.getState().status, 'disconnected');
  assert.equal(manager.getState().source, null);
  assert.equal(manager.getState().backupFallbackReason, null);

  // 3. Scan timeout with 0 discovered devices engages GPS backup & sets backupFallbackReason
  await manager.startScan({ timeoutMs: 25 });
  await new Promise((r) => setTimeout(r, 60));
  const afterEmptyScan = manager.getState();
  assert.equal(afterEmptyScan.status, 'connected');
  assert.equal(afterEmptyScan.source, 'gps-fallback');
  assert.ok(afterEmptyScan.backupFallbackReason);
  assert.equal(afterEmptyScan.lastError, afterEmptyScan.backupFallbackReason);
  assert.equal(afterEmptyScan.telemetry?.odometerKm, 120);

  // 4. ensureGpsBackupActive returns false while already connected
  assert.equal(await manager.ensureGpsBackupActive(), false);

  // 5. updateGpsFallbackConfig updates live GpsFallbackDriver & emits telemetry
  const updated = manager.updateGpsFallbackConfig({
    packCapacityWh: 500,
    consumptionWhPerKm: 20,
    batteryPercent: 80,
    odometerKm: 512.4,
  });
  assert.ok(updated);
  assert.equal(updated.odometerKm, 512.4);
  assert.equal(updated.batteryPercent, 80);
  assert.equal(updated.estimatedRangeKm, 20);
  assert.equal(emitted.at(-1)?.odometerKm, 512.4);

  // 6. Disconnect clears backupFallbackReason and allows ensureGpsBackupActive (default minSegmentMeters = 3)
  await manager.disconnect();
  assert.equal(manager.getState().status, 'disconnected');
  assert.equal(manager.getState().backupFallbackReason, null);

  const startedBackup = await manager.ensureGpsBackupActive({
    initialOdometerKm: 200,
  });
  assert.equal(startedBackup, true);
  assert.equal(manager.getState().status, 'connected');
  assert.equal(manager.getState().source, 'gps-fallback');
  assert.equal(manager.getState().backupFallbackReason, null);

  // Verify default minSegmentMeters = 3 ignores < 3m GPS drift while accepting larger steps
  const g0 = manager.pushGpsSample({
    latitude: 37.7749,
    longitude: -122.4194,
    speedMps: 0,
    timestampMs: 1000,
  });
  // ~1.1m step (0.00001 deg lat) should be filtered by minSegmentMeters = 3
  const gDrift = manager.pushGpsSample({
    latitude: 37.77491,
    longitude: -122.4194,
    speedMps: 0,
    timestampMs: 2000,
  });
  assert.equal(gDrift.tripKm, g0.tripKm);
  assert.equal(gDrift.odometerKm, 200);

  // ~111m step (0.001 deg lat) should accumulate normally
  const gMove = manager.pushGpsSample({
    latitude: 37.7759,
    longitude: -122.4194,
    speedMps: 5,
    timestampMs: 22_000,
  });
  assert.ok(gMove.tripKm > 0.1);
  assert.ok(gMove.odometerKm > 200.1);

  // 7. Reconnect exhaustion engages GPS backup & sets backupFallbackReason, cleared on BLE connect
  await manager.connectToScooter('dev-drop', { brandOverride: 'ninebot' });
  assert.equal(manager.getState().source, 'ble');
  assert.equal(manager.getState().backupFallbackReason, null);

  mockBle.failNextConnections = 5;
  mockDevice.simulateUnexpectedDrop(new Error('Signal lost'));
  await new Promise((r) => setTimeout(r, 80));
  const afterDropFallback = manager.getState();
  assert.equal(afterDropFallback.status, 'connected');
  assert.equal(afterDropFallback.source, 'gps-fallback');
  assert.ok(afterDropFallback.backupFallbackReason?.includes('Reconnect exhausted'));
  assert.equal(
    afterDropFallback.lastError,
    afterDropFallback.backupFallbackReason
  );

  // Reconnecting BLE clears backupFallbackReason back to null
  mockBle.failNextConnections = 0;
  await manager.connectToScooter('dev-drop', { brandOverride: 'ninebot' });
  assert.equal(manager.getState().backupFallbackReason, null);

  await manager.dispose();
});
