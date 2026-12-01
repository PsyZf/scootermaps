import {
  concatBytes,
  readInt16BE,
  readInt32BE,
  readUint16BE,
  readUint8,
  writeInt16BE,
  writeInt32BE,
  writeUint16BE,
} from './binary';
import {
  NORDIC_UART_RX_CHAR_UUID,
  NORDIC_UART_SERVICE_UUID,
  NORDIC_UART_TX_CHAR_UUID,
} from './registerCommon';

/** Nordic UART Service UUIDs used by VESC Express / Metr / Flipsky BLE modules. */
export const VESC_NUS_SERVICE_UUID = NORDIC_UART_SERVICE_UUID;
export const VESC_NUS_RX_CHAR_UUID = NORDIC_UART_RX_CHAR_UUID;
export const VESC_NUS_TX_CHAR_UUID = NORDIC_UART_TX_CHAR_UUID;

export const VESC_STX_SHORT = 0x02;
export const VESC_STX_LONG = 0x03;
export const VESC_ETX = 0x03;

export const VESC_COMM_PACKET_ID = {
  COMM_FW_VERSION: 0x00,
  COMM_GET_VALUES: 0x04,
  COMM_GET_VALUES_SELECTIVE: 0x32,
} as const;

/**
 * Computes VESC CRC16-CCITT-FALSE with polynomial 0x1021 and initial value 0x0000.
 */
export function crc16Vesc(data: Uint8Array): number {
  let crc = 0x0000;
  for (let i = 0; i < data.length; i++) {
    crc ^= readUint8(data, i) << 8;
    for (let bit = 0; bit < 8; bit++) {
      if ((crc & 0x8000) !== 0) {
        crc = ((crc << 1) ^ 0x1021) & 0xffff;
      } else {
        crc = (crc << 1) & 0xffff;
      }
    }
  }
  return crc & 0xffff;
}

export interface EncodeVescFrameOptions {
  /** Forces long 2-byte length framing (STX=0x03) even when payload <= 255 bytes. */
  forceLong?: boolean;
}

/**
 * Encodes a VESC short (STX=0x02) or long (STX=0x03) UART/BLE frame.
 */
export function encodeVescFrame(
  payload: Uint8Array,
  options: EncodeVescFrameOptions = {}
): Uint8Array {
  if (payload.length === 0) {
    throw new RangeError('VESC frame payload must contain at least 1 byte');
  }
  if (payload.length > 65535) {
    throw new RangeError(
      `VESC frame payload exceeds 65535 bytes (got ${payload.length})`
    );
  }

  const useLong = Boolean(options.forceLong) || payload.length > 255;
  const headerLen = useLong ? 3 : 2;
  const totalLen = headerLen + payload.length + 3; // payload + 2B CRC + 1B ETX
  const frame = new Uint8Array(totalLen);

  if (useLong) {
    frame[0] = VESC_STX_LONG;
    writeUint16BE(frame, 1, payload.length);
  } else {
    frame[0] = VESC_STX_SHORT;
    frame[1] = payload.length;
  }

  frame.set(payload, headerLen);
  const crc = crc16Vesc(payload);
  writeUint16BE(frame, headerLen + payload.length, crc);
  frame[totalLen - 1] = VESC_ETX;
  return frame;
}

export function buildVescGetValuesRequest(): Uint8Array {
  return encodeVescFrame(new Uint8Array([VESC_COMM_PACKET_ID.COMM_GET_VALUES]));
}

export interface VescDecodedFrame {
  isLong: boolean;
  payload: Uint8Array;
  crc: number;
}

/**
 * Decodes a single VESC short or long frame, returning null if framing or CRC fails.
 */
export function decodeVescFrame(frameBytes: Uint8Array): VescDecodedFrame | null {
  if (frameBytes.length < 6) {
    return null;
  }
  const stx = readUint8(frameBytes, 0);
  if (stx !== VESC_STX_SHORT && stx !== VESC_STX_LONG) {
    return null;
  }

  const isLong = stx === VESC_STX_LONG;
  const headerLen = isLong ? 3 : 2;
  if (frameBytes.length < headerLen + 4) {
    return null;
  }

  const payloadLen = isLong
    ? readUint16BE(frameBytes, 1)
    : readUint8(frameBytes, 1);

  if (payloadLen === 0 || frameBytes.length !== headerLen + payloadLen + 3) {
    return null;
  }

  if (readUint8(frameBytes, frameBytes.length - 1) !== VESC_ETX) {
    return null;
  }

  const payload = frameBytes.slice(headerLen, headerLen + payloadLen);
  const expectedCrc = readUint16BE(frameBytes, headerLen + payloadLen);
  if (crc16Vesc(payload) !== expectedCrc) {
    return null;
  }

  return { isLong, payload, crc: expectedCrc };
}

/**
 * Streaming decoder supporting VESC short (0x02) and long (0x03) frames across BLE chunks.
 */
export class VescStreamDecoder {
  private buffer: Uint8Array = new Uint8Array(0);
  private readonly maxBufferBytes: number;
  private readonly maxPayloadBytes: number;

  constructor(maxBufferBytes = 8192, maxPayloadBytes = 4096) {
    this.maxBufferBytes = maxBufferBytes;
    this.maxPayloadBytes = maxPayloadBytes;
  }

  get bufferedByteCount(): number {
    return this.buffer.length;
  }

  reset(): void {
    this.buffer = new Uint8Array(0);
  }

  push(chunk: Uint8Array): VescDecodedFrame[] {
    if (chunk.length === 0) {
      return [];
    }
    this.buffer =
      this.buffer.length === 0 ? chunk.slice() : concatBytes(this.buffer, chunk);

    if (this.buffer.length > this.maxBufferBytes) {
      this.buffer = this.buffer.slice(this.buffer.length - this.maxBufferBytes);
    }

    const frames: VescDecodedFrame[] = [];
    let cursor = 0;

    while (cursor + 5 <= this.buffer.length) {
      const stx = readUint8(this.buffer, cursor);
      if (stx !== VESC_STX_SHORT && stx !== VESC_STX_LONG) {
        cursor += 1;
        continue;
      }

      const isLong = stx === VESC_STX_LONG;
      const headerLen = isLong ? 3 : 2;
      if (cursor + headerLen > this.buffer.length) {
        break;
      }

      const payloadLen = isLong
        ? readUint16BE(this.buffer, cursor + 1)
        : readUint8(this.buffer, cursor + 1);

      if (payloadLen === 0 || payloadLen > this.maxPayloadBytes) {
        cursor += 1;
        continue;
      }

      const totalLen = headerLen + payloadLen + 3;
      if (cursor + totalLen > this.buffer.length) {
        break;
      }

      const candidate = this.buffer.subarray(cursor, cursor + totalLen);
      const decoded = decodeVescFrame(candidate);
      if (decoded === null) {
        cursor += 1;
        continue;
      }

      frames.push(decoded);
      cursor += totalLen;
    }

    if (cursor > 0) {
      this.buffer =
        cursor >= this.buffer.length
          ? new Uint8Array(0)
          : this.buffer.slice(cursor);
    }

    return frames;
  }
}

export interface VescValues {
  tempMosC: number;
  tempMotorC: number;
  avgMotorCurrentA: number;
  avgInputCurrentA: number;
  avgIdA: number;
  avgIqA: number;
  dutyNow: number;
  erpm: number;
  inputVoltageV: number;
  ampHours: number;
  ampHoursCharged: number;
  wattHours: number;
  wattHoursCharged: number;
  tachometer: number | null;
  tachometerAbs: number | null;
  faultCode: number;
}

/**
 * Decodes a VESC COMM_GET_VALUES (0x04) response payload.
 * Requires at least 45 bytes (core metrics); bytes 45..53 carry tachometer & faultCode.
 */
export function parseVescGetValuesPayload(
  payload: Uint8Array
): VescValues | null {
  if (
    payload.length < 45 ||
    readUint8(payload, 0) !== VESC_COMM_PACKET_ID.COMM_GET_VALUES
  ) {
    return null;
  }

  const tachometer = payload.length >= 49 ? readInt32BE(payload, 45) : null;
  const tachometerAbs = payload.length >= 53 ? readInt32BE(payload, 49) : null;
  const faultCode = payload.length >= 54 ? readUint8(payload, 53) : 0;

  return {
    tempMosC: readInt16BE(payload, 1) / 10,
    tempMotorC: readInt16BE(payload, 3) / 10,
    avgMotorCurrentA: readInt32BE(payload, 5) / 100,
    avgInputCurrentA: readInt32BE(payload, 9) / 100,
    avgIdA: readInt32BE(payload, 13) / 100,
    avgIqA: readInt32BE(payload, 17) / 100,
    dutyNow: readInt16BE(payload, 21) / 1000,
    erpm: readInt32BE(payload, 23),
    inputVoltageV: readInt16BE(payload, 27) / 10,
    ampHours: readInt32BE(payload, 29) / 10000,
    ampHoursCharged: readInt32BE(payload, 33) / 10000,
    wattHours: readInt32BE(payload, 37) / 10000,
    wattHoursCharged: readInt32BE(payload, 41) / 10000,
    tachometer,
    tachometerAbs,
    faultCode,
  };
}

/** Encodes a COMM_GET_VALUES (0x04) payload (useful for round-trip tests and simulators). */
export function encodeVescGetValuesPayload(values: Partial<VescValues>): Uint8Array {
  const payload = new Uint8Array(54);
  payload[0] = VESC_COMM_PACKET_ID.COMM_GET_VALUES;
  writeInt16BE(payload, 1, Math.round((values.tempMosC ?? 0) * 10));
  writeInt16BE(payload, 3, Math.round((values.tempMotorC ?? 0) * 10));
  writeInt32BE(payload, 5, Math.round((values.avgMotorCurrentA ?? 0) * 100));
  writeInt32BE(payload, 9, Math.round((values.avgInputCurrentA ?? 0) * 100));
  writeInt32BE(payload, 13, Math.round((values.avgIdA ?? 0) * 100));
  writeInt32BE(payload, 17, Math.round((values.avgIqA ?? 0) * 100));
  writeInt16BE(payload, 21, Math.round((values.dutyNow ?? 0) * 1000));
  writeInt32BE(payload, 23, Math.round(values.erpm ?? 0));
  writeInt16BE(payload, 27, Math.round((values.inputVoltageV ?? 0) * 10));
  writeInt32BE(payload, 29, Math.round((values.ampHours ?? 0) * 10000));
  writeInt32BE(payload, 33, Math.round((values.ampHoursCharged ?? 0) * 10000));
  writeInt32BE(payload, 37, Math.round((values.wattHours ?? 0) * 10000));
  writeInt32BE(payload, 41, Math.round((values.wattHoursCharged ?? 0) * 10000));
  writeInt32BE(payload, 45, Math.round(values.tachometer ?? 0));
  writeInt32BE(payload, 49, Math.round(values.tachometerAbs ?? 0));
  payload[53] = (values.faultCode ?? 0) & 0xff;
  return payload;
}

export interface VescDrivetrainConfig {
  /** Wheel outer diameter in millimeters (e.g., 254 for 10" tire, 216 for 8.5"). */
  wheelDiameterMm: number;
  /** Motor magnetic pole pairs (e.g., 15 for a 30-magnet scooter hub motor). */
  polePairs: number;
  /** Motor-to-wheel gear reduction ratio (1 for direct-drive hub motors). */
  gearRatio?: number;
}

function validateDrivetrainConfig(config: VescDrivetrainConfig): {
  wheelDiameterMm: number;
  polePairs: number;
  gearRatio: number;
} {
  if (!Number.isFinite(config.wheelDiameterMm) || config.wheelDiameterMm <= 0) {
    throw new RangeError(
      `wheelDiameterMm must be > 0 (got ${config.wheelDiameterMm})`
    );
  }
  if (!Number.isFinite(config.polePairs) || config.polePairs <= 0) {
    throw new RangeError(`polePairs must be > 0 (got ${config.polePairs})`);
  }
  const gearRatio = config.gearRatio ?? 1;
  if (!Number.isFinite(gearRatio) || gearRatio <= 0) {
    throw new RangeError(`gearRatio must be > 0 (got ${gearRatio})`);
  }
  return {
    wheelDiameterMm: config.wheelDiameterMm,
    polePairs: config.polePairs,
    gearRatio,
  };
}

/**
 * Converts motor electrical RPM (ERPM) to linear ground speed in km/h.
 */
export function erpmToKmh(erpm: number, config: VescDrivetrainConfig): number {
  const { wheelDiameterMm, polePairs, gearRatio } =
    validateDrivetrainConfig(config);
  const mechanicalRpm = erpm / (polePairs * gearRatio);
  const circumferenceMeters = Math.PI * (wheelDiameterMm / 1000);
  return (mechanicalRpm * circumferenceMeters * 60) / 1000;
}

/**
 * Converts a tachometer count delta to distance traveled in km.
 * VESC increments tachometer by 6 counts per electrical revolution.
 */
export function tachometerDeltaToKm(
  deltaTachometerCounts: number,
  config: VescDrivetrainConfig
): number {
  const { wheelDiameterMm, polePairs, gearRatio } =
    validateDrivetrainConfig(config);
  if (deltaTachometerCounts <= 0) {
    return 0;
  }
  const countsPerWheelRev = 6 * polePairs * gearRatio;
  const wheelRevolutions = deltaTachometerCounts / countsPerWheelRev;
  const circumferenceKm = (Math.PI * wheelDiameterMm) / 1_000_000;
  return wheelRevolutions * circumferenceKm;
}

/**
 * Integrates distance in km from ERPM over an elapsed duration in milliseconds.
 */
export function erpmDeltaTimeToKm(
  erpm: number,
  deltaMs: number,
  config: VescDrivetrainConfig
): number {
  if (deltaMs <= 0) {
    return 0;
  }
  const speedKmh = Math.abs(erpmToKmh(erpm, config));
  return speedKmh * (deltaMs / 3_600_000);
}
