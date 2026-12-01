import type {
  DriverCapabilities,
  ScooterProtocolDriver,
  ScooterTelemetry,
} from '../types';
import {
  XIAOMI_ADDR,
  XIAOMI_BMS_REG,
  XIAOMI_ESC_REG,
  XIAOMI_MI_SERVICE_UUID,
  XIAOMI_NUS_RX_CHAR_UUID,
  XIAOMI_NUS_SERVICE_UUID,
  XIAOMI_NUS_TX_CHAR_UUID,
  XiaomiStreamDecoder,
  encodeXiaomiReadRequest,
  parseXiaomiTelemetryFrame,
} from '../protocols/xiaomi';
import { mergeTelemetryPatch } from '../protocols/registerCommon';

const XIAOMI_NAME_REGEX =
  /^(miscooter|mi\s*scooter|xiaomi|m365|mi\s*electric)/i;

export interface XiaomiDriverOptions {
  displayName?: string;
  now?: () => number;
}

export class XiaomiBleDriver implements ScooterProtocolDriver {
  readonly brand = 'xiaomi' as const;
  readonly displayName: string;
  readonly capabilities: DriverCapabilities = {
    supportsOdometer: true,
    supportsBatteryPercent: true,
    supportsPackVoltage: true,
    supportsTemperature: true,
    supportsEstimatedRange: true,
    readOnly: true,
    requiresEncryptionHandshake: false,
  };
  readonly gattProfile = {
    serviceUuid: XIAOMI_NUS_SERVICE_UUID,
    rxCharacteristicUuid: XIAOMI_NUS_RX_CHAR_UUID,
    txCharacteristicUuid: XIAOMI_NUS_TX_CHAR_UUID,
    writeWithoutResponse: false,
  } as const;

  private readonly streamDecoder = new XiaomiStreamDecoder();
  private readonly now: () => number;

  constructor(options: XiaomiDriverOptions = {}) {
    this.displayName = options.displayName ?? 'Xiaomi M365 / 1S / Pro 2';
    this.now = options.now ?? (() => Date.now());
  }

  reset(): void {
    this.streamDecoder.reset();
  }

  matchesAdvertisement(device: {
    name: string | null;
    serviceUuids: string[];
  }): 'high' | 'medium' | null {
    const name = device.name?.trim() ?? '';
    if (
      name.length > 0 &&
      (XIAOMI_NAME_REGEX.test(name) || /miscooter|m365|xiaomi/i.test(name))
    ) {
      return 'high';
    }
    const lowerUuids = device.serviceUuids.map((u) => u.toLowerCase());
    if (
      lowerUuids.some(
        (u) => u === XIAOMI_MI_SERVICE_UUID || u === 'fe95'
      )
    ) {
      return 'high';
    }
    if (lowerUuids.includes(XIAOMI_NUS_SERVICE_UUID)) {
      return 'medium';
    }
    return null;
  }

  buildPollRequests(): Uint8Array[] {
    return [
      encodeXiaomiReadRequest(
        XIAOMI_ADDR.ESC_REQUEST,
        XIAOMI_ESC_REG.LIVE_BLOCK,
        24
      ),
      encodeXiaomiReadRequest(
        XIAOMI_ADDR.ESC_REQUEST,
        XIAOMI_ESC_REG.ESTIMATED_RANGE,
        2
      ),
      encodeXiaomiReadRequest(
        XIAOMI_ADDR.ESC_REQUEST,
        XIAOMI_ESC_REG.RIDING_MODE,
        2
      ),
      encodeXiaomiReadRequest(
        XIAOMI_ADDR.BMS_REQUEST,
        XIAOMI_BMS_REG.STATUS_BLOCK,
        10
      ),
    ];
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

    for (const frame of frames) {
      const patch = parseXiaomiTelemetryFrame(frame);
      if (patch === null) {
        continue;
      }
      current = mergeTelemetryPatch(current, patch, {
        brand: this.brand,
        driverName: this.displayName,
        source: 'ble',
        timestampMs: this.now(),
        encryptedSession: false,
      });
      updated = true;
    }

    return updated ? current : null;
  }
}
