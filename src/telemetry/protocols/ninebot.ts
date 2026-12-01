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
import type { NinebotAuthPhase } from '../types';

/** Nordic UART Service UUIDs used by Segway-Ninebot BLE dashboards. */
export const NINEBOT_NUS_SERVICE_UUID = NORDIC_UART_SERVICE_UUID;
export const NINEBOT_NUS_RX_CHAR_UUID = NORDIC_UART_RX_CHAR_UUID;
export const NINEBOT_NUS_TX_CHAR_UUID = NORDIC_UART_TX_CHAR_UUID;

export const NINEBOT_HEADER = [0x5a, 0xa5] as const;

/** Segway-Ninebot internal bus node addresses. */
export const NINEBOT_ADDR = {
  ESC: 0x20,
  DIS: 0x21,
  BMS: 0x22,
  EXT_BMS: 0x23,
  PC: 0x3d,
  BLE: 0x3e,
} as const;

export type NinebotAddress = (typeof NINEBOT_ADDR)[keyof typeof NINEBOT_ADDR];

/** Segway-Ninebot command opcodes (standard + Encryption2 handshake). */
export const NINEBOT_CMD = {
  READ: 0x01,
  WRITE: 0x02,
  READ_RESPONSE: 0x04,
  WRITE_RESPONSE: 0x05,
  PRE_COMM: 0x5b,
  SET_PWD: 0x5c,
  AUTH: 0x5d,
} as const;

export type NinebotCommand = (typeof NINEBOT_CMD)[keyof typeof NINEBOT_CMD];

/** Documented ESC register addresses for Ninebot ES / Max G30 / F-series. */
export const NINEBOT_ESC_REG = {
  SERIAL_NUMBER: 0x10,
  FIRMWARE_VERSION: 0x1a,
  ERROR_CODE: 0x1b,
  BATTERY_PERCENT: 0x22,
  AVG_SPEED: 0x24,
  ESTIMATED_RANGE: 0x25,
  SPEED: 0x26,
  ODOMETER: 0x29,
  TRIP_DISTANCE: 0x2b,
  TEMPERATURE: 0x3e,
  RIDING_MODE: 0x75,
  LIVE_BLOCK: 0xb0,
  LIVE_BATTERY_PERCENT: 0xb4,
  LIVE_SPEED: 0xb5,
  LIVE_ODOMETER: 0xb7,
  LIVE_TRIP_DISTANCE: 0xb9,
  LIVE_TEMPERATURE: 0xbb,
} as const;

/** Documented BMS register addresses (target board 0x22). */
export const NINEBOT_BMS_REG = {
  REMAINING_CAPACITY_MAH: 0x31,
  BATTERY_PERCENT: 0x32,
  CURRENT: 0x33,
  VOLTAGE: 0x34,
  TEMPERATURE: 0x35,
} as const;

/** Ninebot ESC speed register scale: 0.1 km/h per LSB (e.g., 250 = 25.0 km/h). */
export const NINEBOT_SPEED_SCALE_KMH = 0.1;

export interface NinebotFrame {
  len: number;
  src: number;
  dst: number;
  cmd: number;
  arg: number;
  payload: Uint8Array;
  checksum: number;
}

export interface EncodeNinebotFrameInput {
  src: number;
  dst: number;
  cmd: number;
  arg: number;
  payload?: Uint8Array;
}

/**
 * Encodes a Ninebot 0x5A 0xA5 frame:
 * [0x5A, 0xA5, len, src, dst, cmd, arg, ...payload(len), csumLo, csumHi]
 * where checksum = (0xFFFF - sum(len..payload)) & 0xFFFF.
 */
export function encodeNinebotFrame(input: EncodeNinebotFrameInput): Uint8Array {
  const payload = input.payload ?? new Uint8Array(0);
  if (payload.length > 255) {
    throw new RangeError(
      `Ninebot payload exceeds maximum 255 bytes (got ${payload.length})`
    );
  }

  const totalLen = 9 + payload.length;
  const frame = new Uint8Array(totalLen);
  frame[0] = NINEBOT_HEADER[0];
  frame[1] = NINEBOT_HEADER[1];
  frame[2] = payload.length;
  frame[3] = input.src & 0xff;
  frame[4] = input.dst & 0xff;
  frame[5] = input.cmd & 0xff;
  frame[6] = input.arg & 0xff;
  if (payload.length > 0) {
    frame.set(payload, 7);
  }

  const checksum = computeComplementSum16(frame.subarray(2, totalLen - 2));
  writeUint16LE(frame, totalLen - 2, checksum);
  return frame;
}

/** Builds a read-only Ninebot register query frame from BLE (0x3E). */
export function encodeNinebotReadRequest(
  dst: number,
  reg: number,
  readByteCount = 2,
  src: number = NINEBOT_ADDR.BLE
): Uint8Array {
  return encodeNinebotFrame({
    src,
    dst,
    cmd: NINEBOT_CMD.READ,
    arg: reg,
    payload: new Uint8Array([readByteCount & 0xff]),
  });
}

function parseNinebotFrameSlice(frameBytes: Uint8Array): NinebotFrame | null {
  if (frameBytes.length < 9) {
    return null;
  }
  const len = readUint8(frameBytes, 2);
  if (frameBytes.length !== 9 + len) {
    return null;
  }
  return {
    len,
    src: readUint8(frameBytes, 3),
    dst: readUint8(frameBytes, 4),
    cmd: readUint8(frameBytes, 5),
    arg: readUint8(frameBytes, 6),
    payload: frameBytes.slice(7, 7 + len),
    checksum: readUint16LE(frameBytes, frameBytes.length - 2),
  };
}

/** Validates and decodes a single complete 0x5A 0xA5 frame. */
export function decodeNinebotFrame(frameBytes: Uint8Array): NinebotFrame | null {
  if (frameBytes.length < 9) {
    return null;
  }
  if (
    readUint8(frameBytes, 0) !== NINEBOT_HEADER[0] ||
    readUint8(frameBytes, 1) !== NINEBOT_HEADER[1]
  ) {
    return null;
  }
  const len = readUint8(frameBytes, 2);
  if (frameBytes.length !== 9 + len) {
    return null;
  }
  const expected = readUint16LE(frameBytes, frameBytes.length - 2);
  const computed = computeComplementSum16(
    frameBytes.subarray(2, frameBytes.length - 2)
  );
  if (expected !== computed) {
    return null;
  }
  return parseNinebotFrameSlice(frameBytes);
}

/**
 * Streaming decoder for 0x5A 0xA5 packets split across BLE notifications.
 */
export class NinebotStreamDecoder extends ChecksumFrameStreamDecoder<NinebotFrame> {
  constructor(maxBufferBytes = 4096) {
    super(
      {
        header0: NINEBOT_HEADER[0],
        header1: NINEBOT_HEADER[1],
        minLen: 0,
        totalFrameLength: (lenByte) => 9 + lenByte,
        parseFrame: parseNinebotFrameSlice,
      },
      maxBufferBytes
    );
  }
}

/**
 * Decodes read-only telemetry registers from an incoming Ninebot frame.
 */
export function parseNinebotTelemetryFrame(
  frame: NinebotFrame
): TelemetryFieldPatch | null {
  if (
    frame.cmd !== NINEBOT_CMD.READ &&
    frame.cmd !== NINEBOT_CMD.READ_RESPONSE
  ) {
    return null;
  }

  if (frame.src === NINEBOT_ADDR.BMS || frame.src === NINEBOT_ADDR.EXT_BMS) {
    const patch = decodeBmsCommonRegisters(frame.arg, frame.payload);
    return Object.keys(patch).length > 0 ? patch : null;
  }

  if (frame.src !== NINEBOT_ADDR.ESC && frame.src !== NINEBOT_ADDR.DIS) {
    return null;
  }

  const { arg, payload } = frame;
  const patch: TelemetryFieldPatch = {};

  if (arg === NINEBOT_ESC_REG.LIVE_BLOCK && payload.length >= 12) {
    return decodeEscLiveBlock0xB0(payload, NINEBOT_SPEED_SCALE_KMH);
  }

  switch (arg) {
    case NINEBOT_ESC_REG.ERROR_CODE:
    case NINEBOT_ESC_REG.LIVE_BLOCK: {
      if (payload.length >= 2) {
        patch.errorCode = readUint16LE(payload, 0);
      }
      break;
    }
    case NINEBOT_ESC_REG.BATTERY_PERCENT:
    case NINEBOT_ESC_REG.LIVE_BATTERY_PERCENT: {
      if (payload.length >= 2) {
        const pct = readUint16LE(payload, 0);
        if (pct <= 100) {
          patch.batteryPercent = pct;
        }
      }
      break;
    }
    case NINEBOT_ESC_REG.ESTIMATED_RANGE: {
      if (payload.length >= 2) {
        patch.estimatedRangeKm = readUint16LE(payload, 0) / 100;
      }
      break;
    }
    case NINEBOT_ESC_REG.SPEED:
    case NINEBOT_ESC_REG.LIVE_SPEED: {
      if (payload.length >= 2) {
        patch.speedKmh = Math.max(
          0,
          Math.abs(readInt16LE(payload, 0) * NINEBOT_SPEED_SCALE_KMH)
        );
      }
      break;
    }
    case NINEBOT_ESC_REG.ODOMETER:
    case NINEBOT_ESC_REG.LIVE_ODOMETER: {
      if (payload.length >= 4) {
        patch.odometerKm = readUint32LE(payload, 0) / 1000;
      } else if (payload.length >= 2) {
        patch.odometerKm = readUint16LE(payload, 0) / 1000;
      }
      break;
    }
    case NINEBOT_ESC_REG.TRIP_DISTANCE:
    case NINEBOT_ESC_REG.LIVE_TRIP_DISTANCE: {
      if (payload.length >= 2) {
        patch.tripKm = readUint16LE(payload, 0) / 100;
      }
      break;
    }
    case NINEBOT_ESC_REG.TEMPERATURE:
    case NINEBOT_ESC_REG.LIVE_TEMPERATURE: {
      if (payload.length >= 2) {
        patch.tempC = readInt16LE(payload, 0) / 10;
      }
      break;
    }
    case NINEBOT_ESC_REG.RIDING_MODE: {
      if (payload.length >= 2) {
        patch.rideMode = mapRideModeCode(readUint16LE(payload, 0));
      }
      break;
    }
  }

  return Object.keys(patch).length > 0 ? patch : null;
}

/**
 * Injectable cryptographic provider for Ninebot Encryption2 (AES-128 CTR + CBC-MAC).
 * Decouples protocol state transitions from native/JS crypto implementation details.
 */
export interface NinebotCryptoAdapter {
  deriveSessionKey(params: {
    serialOrName: string;
    deviceNonce: Uint8Array;
    passwordToken?: Uint8Array;
  }): Promise<Uint8Array> | Uint8Array;
  buildSetPasswordPayload?(params: {
    sessionKey: Uint8Array;
    passwordToken: Uint8Array;
  }): Promise<Uint8Array> | Uint8Array;
  buildAuthProof(params: {
    sessionKey: Uint8Array;
    deviceNonce: Uint8Array;
    hostNonce?: Uint8Array;
  }): Promise<Uint8Array> | Uint8Array;
  encryptFrame(
    plainFrame: Uint8Array,
    sessionKey: Uint8Array,
    counter: number
  ): Promise<Uint8Array> | Uint8Array;
  decryptFrame(
    encryptedFrame: Uint8Array,
    sessionKey: Uint8Array,
    expectedCounter: number
  ): Promise<Uint8Array | null> | Uint8Array | null;
}

export interface NinebotEncryption2Options {
  cryptoAdapter?: NinebotCryptoAdapter;
  serialOrName?: string;
  passwordToken?: Uint8Array;
  hostNonce?: Uint8Array;
  /** When true (default), transitions PRE_COMM -> SET_PWD -> AUTH -> authenticated. */
  requireSetPwd?: boolean;
  srcAddress?: number;
  dstAddress?: number;
}

export interface NinebotHandshakeStepResult {
  phase: NinebotAuthPhase;
  nextFrame: Uint8Array | null;
  authenticated: boolean;
}

/**
 * Encryption2 handshake state machine:
 *   'none' -> 'PRE_COMM' -> 'SET_PWD' -> 'AUTH' -> 'authenticated'
 */
export class NinebotEncryption2Session {
  private _phase: NinebotAuthPhase = 'none';
  private _sessionKey: Uint8Array | null = null;
  private _deviceNonce: Uint8Array | null = null;
  private _txCounter = 0;
  private _rxCounter = 0;
  private readonly srcAddress: number;
  private readonly dstAddress: number;
  private readonly requireSetPwd: boolean;
  private readonly serialOrName: string;
  private readonly passwordToken: Uint8Array;
  private readonly hostNonce: Uint8Array;
  private readonly cryptoAdapter: NinebotCryptoAdapter | undefined;

  constructor(options: NinebotEncryption2Options = {}) {
    this.cryptoAdapter = options.cryptoAdapter;
    this.serialOrName = options.serialOrName ?? 'NINEBOT';
    this.passwordToken = options.passwordToken ?? new Uint8Array(6);
    this.hostNonce =
      options.hostNonce ?? new Uint8Array([0x4e, 0x42, 0x32, 0x01]);
    this.requireSetPwd = options.requireSetPwd ?? true;
    this.srcAddress = options.srcAddress ?? NINEBOT_ADDR.BLE;
    this.dstAddress = options.dstAddress ?? NINEBOT_ADDR.ESC;
  }

  get phase(): NinebotAuthPhase {
    return this._phase;
  }

  get isAuthenticated(): boolean {
    return this._phase === 'authenticated';
  }

  get sessionKey(): Uint8Array | null {
    return this._sessionKey ? this._sessionKey.slice() : null;
  }

  get txCounter(): number {
    return this._txCounter;
  }

  get rxCounter(): number {
    return this._rxCounter;
  }

  reset(): void {
    this._phase = 'none';
    this._sessionKey = null;
    this._deviceNonce = null;
    this._txCounter = 0;
    this._rxCounter = 0;
  }

  /**
   * Starts Encryption2 handshake by transitioning 'none' -> 'PRE_COMM'
   * and returning the PRE_COMM (0x5B) frame.
   */
  beginHandshake(): Uint8Array {
    if (!this.cryptoAdapter) {
      throw new Error(
        'NinebotEncryption2Session requires a NinebotCryptoAdapter to begin handshake'
      );
    }
    this.reset();
    this._phase = 'PRE_COMM';
    return encodeNinebotFrame({
      src: this.srcAddress,
      dst: this.dstAddress,
      cmd: NINEBOT_CMD.PRE_COMM,
      arg: 0x00,
      payload: this.hostNonce,
    });
  }

  /**
   * Processes an incoming handshake ack frame and advances the state machine.
   */
  async handleHandshakeFrame(
    frame: NinebotFrame
  ): Promise<NinebotHandshakeStepResult> {
    if (!this.cryptoAdapter) {
      throw new Error(
        'NinebotEncryption2Session requires a NinebotCryptoAdapter'
      );
    }

    switch (this._phase) {
      case 'PRE_COMM': {
        if (frame.cmd !== NINEBOT_CMD.PRE_COMM) {
          throw new Error(
            `Expected PRE_COMM (0x5B) response while in phase PRE_COMM, got 0x${frame.cmd.toString(16)}`
          );
        }
        if (frame.payload.length === 0) {
          this.reset();
          throw new Error('PRE_COMM response missing challenge nonce payload');
        }
        this._deviceNonce = frame.payload.slice();
        this._sessionKey = await this.cryptoAdapter.deriveSessionKey({
          serialOrName: this.serialOrName,
          deviceNonce: this._deviceNonce,
          passwordToken: this.passwordToken,
        });

        if (this.requireSetPwd) {
          this._phase = 'SET_PWD';
          const setPwdPayload = this.cryptoAdapter.buildSetPasswordPayload
            ? await this.cryptoAdapter.buildSetPasswordPayload({
                sessionKey: this._sessionKey,
                passwordToken: this.passwordToken,
              })
            : this.passwordToken;
          return {
            phase: this._phase,
            nextFrame: encodeNinebotFrame({
              src: this.srcAddress,
              dst: this.dstAddress,
              cmd: NINEBOT_CMD.SET_PWD,
              arg: 0x00,
              payload: setPwdPayload,
            }),
            authenticated: false,
          };
        }

        return this.enterAuthPhase();
      }

      case 'SET_PWD': {
        if (frame.cmd !== NINEBOT_CMD.SET_PWD) {
          throw new Error(
            `Expected SET_PWD (0x5C) response while in phase SET_PWD, got 0x${frame.cmd.toString(16)}`
          );
        }
        const rc = frame.payload.length > 0 ? readUint8(frame.payload, 0) : 0;
        if (rc !== 0) {
          this.reset();
          throw new Error(`SET_PWD rejected by scooter with status 0x${rc.toString(16)}`);
        }
        return this.enterAuthPhase();
      }

      case 'AUTH': {
        if (frame.cmd !== NINEBOT_CMD.AUTH) {
          throw new Error(
            `Expected AUTH (0x5D) response while in phase AUTH, got 0x${frame.cmd.toString(16)}`
          );
        }
        const rc = frame.payload.length > 0 ? readUint8(frame.payload, 0) : 0;
        if (rc !== 0) {
          this.reset();
          throw new Error(`AUTH rejected by scooter with status 0x${rc.toString(16)}`);
        }
        this._phase = 'authenticated';
        return {
          phase: this._phase,
          nextFrame: null,
          authenticated: true,
        };
      }

      default:
        throw new Error(
          `Cannot process handshake frame while in phase '${this._phase}'`
        );
    }
  }

  private async enterAuthPhase(): Promise<NinebotHandshakeStepResult> {
    if (!this.cryptoAdapter || !this._sessionKey || !this._deviceNonce) {
      this.reset();
      throw new Error('Cannot enter AUTH phase without derived session key');
    }
    this._phase = 'AUTH';
    const authProof = await this.cryptoAdapter.buildAuthProof({
      sessionKey: this._sessionKey,
      deviceNonce: this._deviceNonce,
      hostNonce: this.hostNonce,
    });
    return {
      phase: this._phase,
      nextFrame: encodeNinebotFrame({
        src: this.srcAddress,
        dst: this.dstAddress,
        cmd: NINEBOT_CMD.AUTH,
        arg: 0x00,
        payload: authProof,
      }),
      authenticated: false,
    };
  }

  /** Encrypts an outgoing plain frame after authentication completes. */
  async encryptOutgoingFrame(plainFrame: Uint8Array): Promise<Uint8Array> {
    if (!this.isAuthenticated || !this.cryptoAdapter || !this._sessionKey) {
      throw new Error('Encryption2 session is not authenticated');
    }
    const encrypted = await this.cryptoAdapter.encryptFrame(
      plainFrame,
      this._sessionKey,
      this._txCounter
    );
    this._txCounter += 1;
    return encrypted;
  }

  /** Decrypts and MAC-verifies an incoming frame after authentication completes. */
  async decryptIncomingFrame(
    encryptedFrame: Uint8Array
  ): Promise<Uint8Array | null> {
    if (!this.isAuthenticated || !this.cryptoAdapter || !this._sessionKey) {
      throw new Error('Encryption2 session is not authenticated');
    }
    const decrypted = await this.cryptoAdapter.decryptFrame(
      encryptedFrame,
      this._sessionKey,
      this._rxCounter
    );
    if (decrypted !== null) {
      this._rxCounter += 1;
    }
    return decrypted;
  }
}
