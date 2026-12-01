import type {
  DriverCapabilities,
  NinebotAuthPhase,
  ScooterProtocolDriver,
  ScooterTelemetry,
  TelemetrySourceKind,
} from '../types';
import {
  NINEBOT_ADDR,
  NINEBOT_BMS_REG,
  NINEBOT_ESC_REG,
  NINEBOT_NUS_RX_CHAR_UUID,
  NINEBOT_NUS_SERVICE_UUID,
  NINEBOT_NUS_TX_CHAR_UUID,
  NinebotEncryption2Options,
  NinebotEncryption2Session,
  NinebotStreamDecoder,
  decodeNinebotFrame,
  encodeNinebotReadRequest,
  parseNinebotTelemetryFrame,
} from '../protocols/ninebot';
import { mergeTelemetryPatch } from '../protocols/registerCommon';

const NINEBOT_NAME_REGEX =
  /^(nb[-_\s]?|nb[0-9a-z]{3,}|ninebot|segway|max[-_\s]?g|g30|g2|f[2-6]0|d[1-4]8|e[24]5|es[1-4])/i;

export interface NinebotDriverOptions {
  source?: TelemetrySourceKind;
  displayName?: string;
  encryption2?: NinebotEncryption2Options;
  now?: () => number;
}

export class NinebotBleDriver implements ScooterProtocolDriver {
  readonly brand = 'ninebot' as const;
  readonly displayName: string;
  readonly capabilities: DriverCapabilities;
  readonly gattProfile = {
    serviceUuid: NINEBOT_NUS_SERVICE_UUID,
    rxCharacteristicUuid: NINEBOT_NUS_RX_CHAR_UUID,
    txCharacteristicUuid: NINEBOT_NUS_TX_CHAR_UUID,
    writeWithoutResponse: false,
  } as const;

  private readonly source: TelemetrySourceKind;
  private readonly streamDecoder = new NinebotStreamDecoder();
  private readonly authSession: NinebotEncryption2Session | null;
  private readonly now: () => number;

  constructor(options: NinebotDriverOptions = {}) {
    this.source = options.source ?? 'ble';
    this.displayName = options.displayName ?? 'Segway-Ninebot';
    this.now = options.now ?? (() => Date.now());
    this.authSession = options.encryption2?.cryptoAdapter
      ? new NinebotEncryption2Session(options.encryption2)
      : null;
    this.capabilities = {
      supportsOdometer: true,
      supportsBatteryPercent: true,
      supportsPackVoltage: true,
      supportsTemperature: true,
      supportsEstimatedRange: true,
      readOnly: true,
      requiresEncryptionHandshake: this.authSession !== null,
    };
  }

  get authPhase(): NinebotAuthPhase {
    return this.authSession?.phase ?? 'none';
  }

  get encryptionSession(): NinebotEncryption2Session | null {
    return this.authSession;
  }

  reset(): void {
    this.streamDecoder.reset();
    this.authSession?.reset();
  }

  matchesAdvertisement(device: {
    name: string | null;
    serviceUuids: string[];
  }): 'high' | 'medium' | null {
    const name = device.name?.trim() ?? '';
    if (
      name.length > 0 &&
      (NINEBOT_NAME_REGEX.test(name) ||
        /ninebot|segway/i.test(name))
    ) {
      return 'high';
    }
    const hasNus = device.serviceUuids.some(
      (uuid) => uuid.toLowerCase() === NINEBOT_NUS_SERVICE_UUID
    );
    return hasNus ? 'medium' : null;
  }

  /**
   * Builds read-only ESC (0xB0 live block, 0x25 range, 0x75 riding mode)
   * and BMS (0x31..0x35 voltage/current/SoC/temp) requests.
   */
  buildPollRequests(): Uint8Array[] {
    return [
      encodeNinebotReadRequest(
        NINEBOT_ADDR.ESC,
        NINEBOT_ESC_REG.LIVE_BLOCK,
        24
      ),
      encodeNinebotReadRequest(
        NINEBOT_ADDR.ESC,
        NINEBOT_ESC_REG.ESTIMATED_RANGE,
        2
      ),
      encodeNinebotReadRequest(
        NINEBOT_ADDR.ESC,
        NINEBOT_ESC_REG.RIDING_MODE,
        2
      ),
      encodeNinebotReadRequest(
        NINEBOT_ADDR.BMS,
        NINEBOT_BMS_REG.REMAINING_CAPACITY_MAH,
        10
      ),
    ];
  }

  async buildPollRequestsAsync(): Promise<Uint8Array[]> {
    const plain = this.buildPollRequests();
    if (!this.authSession || !this.authSession.isAuthenticated) {
      return plain;
    }
    const encrypted: Uint8Array[] = [];
    for (const req of plain) {
      encrypted.push(await this.authSession.encryptOutgoingFrame(req));
    }
    return encrypted;
  }

  ingestBytes(
    chunk: Uint8Array,
    previous: ScooterTelemetry | null
  ): ScooterTelemetry | null {
    const frames = this.streamDecoder.push(chunk);
    if (frames.length === 0) {
      return null;
    }

    let current = previous;
    let updated = false;
    const encryptedSession = this.authSession?.isAuthenticated ?? false;

    for (const frame of frames) {
      const patch = parseNinebotTelemetryFrame(frame);
      if (patch === null) {
        continue;
      }
      current = mergeTelemetryPatch(current, patch, {
        brand: this.brand,
        driverName: this.displayName,
        source: this.source,
        timestampMs: this.now(),
        encryptedSession,
      });
      updated = true;
    }

    return updated ? current : null;
  }

  async ingestBytesAsync(
    chunk: Uint8Array,
    previous: ScooterTelemetry | null
  ): Promise<ScooterTelemetry | null> {
    if (!this.authSession || !this.authSession.isAuthenticated) {
      return this.ingestBytes(chunk, previous);
    }

    const decrypted = await this.authSession.decryptIncomingFrame(chunk);
    if (decrypted === null) {
      return null;
    }
    // Feed decrypted frame through the standard 0x5A 0xA5 decoder or single-frame parser.
    const single = decodeNinebotFrame(decrypted);
    if (single !== null) {
      const patch = parseNinebotTelemetryFrame(single);
      if (patch === null) {
        return null;
      }
      return mergeTelemetryPatch(previous, patch, {
        brand: this.brand,
        driverName: this.displayName,
        source: this.source,
        timestampMs: this.now(),
        encryptedSession: true,
      });
    }
    return this.ingestBytes(decrypted, previous);
  }
}
