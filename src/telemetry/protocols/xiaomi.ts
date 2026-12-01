import {
  ChecksumFrameStreamDecoder,
  computeComplementSum16,
  readInt16LE,
  readUint16LE,
  readUint32LE,
  readUint8,
  writeUint16LE,
} from './binary';
import {
  NORDIC_UART_RX_CHAR_UUID,
  NORDIC_UART_SERVICE_UUID,
  NORDIC_UART_TX_CHAR_UUID,
  type TelemetryFieldPatch,
  decodeBmsCommonRegisters,
  decodeEscLiveBlock0xB0,
  mapRideModeCode,
} from './registerCommon';

/** Nordic UART Service UUIDs used by Xiaomi M365 / 1S / Pro 2 BLE dashboards. */
export const XIAOMI_NUS_SERVICE_UUID = NORDIC_UART_SERVICE_UUID;
export const XIAOMI_NUS_RX_CHAR_UUID = NORDIC_UART_RX_CHAR_UUID;
export const XIAOMI_NUS_TX_CHAR_UUID = NORDIC_UART_TX_CHAR_UUID;
export const XIAOMI_MI_SERVICE_UUID = '0000fe95-0000-1000-8000-00805f9b34fb';

export const XIAOMI_HEADER = [0x55, 0xaa] as const;

/** Xiaomi M365 single-wire / BLE bus routing direction bytes. */
export const XIAOMI_ADDR = {
  ESC_REQUEST: 0x20,
  ESC_ALT_RESPONSE: 0x21,
  BMS_REQUEST: 0x22,
  ESC_RESPONSE: 0x23,
  BMS_RESPONSE: 0x25,
} as const;

export const XIAOMI_CMD = {
  READ: 0x01,
  WRITE: 0x03,
  STATUS: 0x61,
} as const;

/** Documented Xiaomi M365 / 1S / Pro 2 read-only ESC registers. */
export const XIAOMI_ESC_REG = {
  ESTIMATED_RANGE: 0x25,
  RIDING_MODE: 0x75,
  LIVE_BLOCK: 0xb0,
  ERROR_CODE: 0xb0,
  BATTERY_PERCENT: 0xb4,
  SPEED: 0xb5,
  ODOMETER: 0xb7,
  TRIP_DISTANCE: 0xb9,
  TEMPERATURE: 0xbb,
} as const;

/** Documented Xiaomi M365 / 1S / Pro 2 read-only BMS registers. */
export const XIAOMI_BMS_REG = {
  STATUS_BLOCK: 0x31,
  BATTERY_PERCENT: 0x32,
  CURRENT: 0x33,
  VOLTAGE: 0x34,
  TEMPERATURE: 0x35,
} as const;

/** Xiaomi M365 ESC speed register scale: 0.001 km/h (1 m/h) per LSB. */
export const XIAOMI_SPEED_SCALE_KMH = 0.001;

export interface XiaomiFrame {
  /** Length byte: counts cmd + reg + payload bytes (2 + payload.length). */
  len: number;
  addr: number;
  cmd: number;
  reg: number;
  payload: Uint8Array;
  checksum: number;
}

export interface EncodeXiaomiFrameInput {
  addr: number;
  cmd: number;
  reg: number;
  payload?: Uint8Array;
}

/**
 * Encodes a Xiaomi M365 0x55 0xAA frame:
 * [0x55, 0xAA, len, addr, cmd, reg, ...payload, csumLo, csumHi]
 * where len = 2 + payload.length and checksum = (0xFFFF - sum(len..payload)) & 0xFFFF.
 */
export function encodeXiaomiFrame(input: EncodeXiaomiFrameInput): Uint8Array {
  const payload = input.payload ?? new Uint8Array(0);
  const lenField = 2 + payload.length;
  if (lenField > 255) {
    throw new RangeError(
      `Xiaomi payload too large (${payload.length} bytes, max 253)`
    );
  }

  const totalLen = 6 + lenField;
  const frame = new Uint8Array(totalLen);
  frame[0] = XIAOMI_HEADER[0];
  frame[1] = XIAOMI_HEADER[1];
  frame[2] = lenField;
  frame[3] = input.addr & 0xff;
  frame[4] = input.cmd & 0xff;
  frame[5] = input.reg & 0xff;
  if (payload.length > 0) {
    frame.set(payload, 6);
  }

  const checksum = computeComplementSum16(frame.subarray(2, totalLen - 2));
  writeUint16LE(frame, totalLen - 2, checksum);
  return frame;
}

/** Builds a strictly read-only Xiaomi ESC or BMS register read query. */
export function encodeXiaomiReadRequest(
  targetAddr: number,
  reg: number,
  readByteCount = 2
): Uint8Array {
  return encodeXiaomiFrame({
    addr: targetAddr,
    cmd: XIAOMI_CMD.READ,
    reg,
    payload: new Uint8Array([readByteCount & 0xff]),
  });
}

function parseXiaomiFrameSlice(frameBytes: Uint8Array): XiaomiFrame | null {
  if (frameBytes.length < 8) {
    return null;
  }
  const len = readUint8(frameBytes, 2);
  if (len < 2 || frameBytes.length !== 6 + len) {
    return null;
  }
  return {
    len,
    addr: readUint8(frameBytes, 3),
    cmd: readUint8(frameBytes, 4),
    reg: readUint8(frameBytes, 5),
    payload: frameBytes.slice(6, 6 + len - 2),
    checksum: readUint16LE(frameBytes, frameBytes.length - 2),
  };
}

/** Validates and decodes a single complete Xiaomi 0x55 0xAA frame. */
export function decodeXiaomiFrame(frameBytes: Uint8Array): XiaomiFrame | null {
  if (frameBytes.length < 8) {
    return null;
  }
  if (
    readUint8(frameBytes, 0) !== XIAOMI_HEADER[0] ||
    readUint8(frameBytes, 1) !== XIAOMI_HEADER[1]
  ) {
    return null;
  }
  const len = readUint8(frameBytes, 2);
  if (len < 2 || frameBytes.length !== 6 + len) {
    return null;
  }
  const expected = readUint16LE(frameBytes, frameBytes.length - 2);
  const computed = computeComplementSum16(
    frameBytes.subarray(2, frameBytes.length - 2)
  );
  if (expected !== computed) {
    return null;
  }
  return parseXiaomiFrameSlice(frameBytes);
}

/**
 * Streaming decoder for Xiaomi 0x55 0xAA packets arriving across BLE notification chunks.
 */
export class XiaomiStreamDecoder extends ChecksumFrameStreamDecoder<XiaomiFrame> {
  constructor(maxBufferBytes = 4096) {
    super(
      {
        header0: XIAOMI_HEADER[0],
        header1: XIAOMI_HEADER[1],
        minLen: 2,
        totalFrameLength: (lenByte) => 6 + lenByte,
        parseFrame: parseXiaomiFrameSlice,
      },
      maxBufferBytes
    );
  }
}

/**
 * Decodes read-only ESC and BMS telemetry fields from a Xiaomi 0x55 0xAA frame.
 */
export function parseXiaomiTelemetryFrame(
  frame: XiaomiFrame
): TelemetryFieldPatch | null {
  if (frame.cmd !== XIAOMI_CMD.READ && frame.cmd !== XIAOMI_CMD.STATUS) {
    return null;
  }

  if (
    frame.addr === XIAOMI_ADDR.BMS_RESPONSE ||
    frame.addr === XIAOMI_ADDR.BMS_REQUEST
  ) {
    const patch = decodeBmsCommonRegisters(frame.reg, frame.payload);
    return Object.keys(patch).length > 0 ? patch : null;
  }

  if (
    frame.addr !== XIAOMI_ADDR.ESC_RESPONSE &&
    frame.addr !== XIAOMI_ADDR.ESC_ALT_RESPONSE &&
    frame.addr !== XIAOMI_ADDR.ESC_REQUEST
  ) {
    return null;
  }

  const { reg, payload } = frame;
  const patch: TelemetryFieldPatch = {};

  if (reg === XIAOMI_ESC_REG.LIVE_BLOCK && payload.length >= 12) {
    return decodeEscLiveBlock0xB0(payload, XIAOMI_SPEED_SCALE_KMH);
  }

  switch (reg) {
    case XIAOMI_ESC_REG.ERROR_CODE: {
      if (payload.length >= 2) {
        patch.errorCode = readUint16LE(payload, 0);
      }
      break;
    }
    case XIAOMI_ESC_REG.BATTERY_PERCENT: {
      if (payload.length >= 2) {
        const pct = readUint16LE(payload, 0);
        if (pct <= 100) {
          patch.batteryPercent = pct;
        }
      }
      break;
    }
    case XIAOMI_ESC_REG.SPEED: {
      if (payload.length >= 2) {
        patch.speedKmh = Math.max(
          0,
          Math.abs(readInt16LE(payload, 0) * XIAOMI_SPEED_SCALE_KMH)
        );
      }
      break;
    }
    case XIAOMI_ESC_REG.ODOMETER: {
      if (payload.length >= 4) {
        patch.odometerKm = readUint32LE(payload, 0) / 1000;
      } else if (payload.length >= 2) {
        patch.odometerKm = readUint16LE(payload, 0) / 1000;
      }
      break;
    }
    case XIAOMI_ESC_REG.TRIP_DISTANCE: {
      if (payload.length >= 2) {
        patch.tripKm = readUint16LE(payload, 0) / 100;
      }
      break;
    }
    case XIAOMI_ESC_REG.TEMPERATURE: {
      if (payload.length >= 2) {
        patch.tempC = readInt16LE(payload, 0) / 10;
      }
      break;
    }
    case XIAOMI_ESC_REG.RIDING_MODE: {
      if (payload.length >= 2) {
        patch.rideMode = mapRideModeCode(readUint16LE(payload, 0));
      }
      break;
    }
    case XIAOMI_ESC_REG.ESTIMATED_RANGE: {
      if (payload.length >= 2) {
        patch.estimatedRangeKm = readUint16LE(payload, 0) / 100;
      }
      break;
    }
  }

  return Object.keys(patch).length > 0 ? patch : null;
}
