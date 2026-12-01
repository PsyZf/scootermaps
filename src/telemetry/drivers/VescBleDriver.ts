import type {
  DriverCapabilities,
  ScooterProtocolDriver,
  ScooterTelemetry,
} from '../types';
import {
  VESC_NUS_RX_CHAR_UUID,
  VESC_NUS_SERVICE_UUID,
  VESC_NUS_TX_CHAR_UUID,
  type VescDrivetrainConfig,
  VescStreamDecoder,
  buildVescGetValuesRequest,
  erpmDeltaTimeToKm,
  erpmToKmh,
  parseVescGetValuesPayload,
  tachometerDeltaToKm,
} from '../protocols/vesc';

const VESC_NAME_REGEX =
  /^(vesc|metr|flipsky|spintend|trampa|makerx|ubox)/i;

export interface VescDriverOptions {
  displayName?: string;
  wheelDiameterMm?: number;
  polePairs?: number;
  gearRatio?: number;
  /** Optional Li-ion cell series count (e.g. 13 for 48V) to estimate battery %. */
  seriesCells?: number | null;
  initialOdometerKm?: number;
  now?: () => number;
}

function estimateLiIonPercent(voltageV: number, seriesCells: number): number {
  const cellV = voltageV / seriesCells;
  const pct = ((cellV - 3.0) / (4.2 - 3.0)) * 100;
  return Math.max(0, Math.min(100, Math.round(pct)));
}

export class VescBleDriver implements ScooterProtocolDriver {
  readonly brand = 'vesc' as const;
  readonly displayName: string;
  readonly capabilities: DriverCapabilities;
  readonly gattProfile = {
    serviceUuid: VESC_NUS_SERVICE_UUID,
    rxCharacteristicUuid: VESC_NUS_RX_CHAR_UUID,
    txCharacteristicUuid: VESC_NUS_TX_CHAR_UUID,
    writeWithoutResponse: true,
  } as const;

  private readonly drivetrain: VescDrivetrainConfig;
  private readonly seriesCells: number | null;
  private readonly streamDecoder = new VescStreamDecoder();
  private readonly now: () => number;
  private lastTachometerAbs: number | null = null;
  private lastTimestampMs: number | null = null;
  private tripKm = 0;
  private odometerKm: number;

  constructor(options: VescDriverOptions = {}) {
    this.displayName = options.displayName ?? 'VESC / Metr';
    this.drivetrain = {
      wheelDiameterMm: options.wheelDiameterMm ?? 254,
      polePairs: options.polePairs ?? 15,
      gearRatio: options.gearRatio ?? 1,
    };
    this.seriesCells = options.seriesCells ?? null;
    this.odometerKm = options.initialOdometerKm ?? 0;
    this.now = options.now ?? (() => Date.now());
    this.capabilities = {
      supportsOdometer: false,
      supportsBatteryPercent: this.seriesCells !== null,
      supportsPackVoltage: true,
      supportsTemperature: true,
      supportsEstimatedRange: false,
      readOnly: true,
      requiresEncryptionHandshake: false,
    };
  }

  reset(): void {
    this.streamDecoder.reset();
    this.lastTachometerAbs = null;
    this.lastTimestampMs = null;
    this.tripKm = 0;
  }

  matchesAdvertisement(device: {
    name: string | null;
    serviceUuids: string[];
  }): 'high' | 'medium' | null {
    const name = device.name?.trim() ?? '';
    if (
      name.length > 0 &&
      (VESC_NAME_REGEX.test(name) || /vesc|metr/i.test(name))
    ) {
      return 'high';
    }
    const hasNus = device.serviceUuids.some(
      (uuid) => uuid.toLowerCase() === VESC_NUS_SERVICE_UUID
    );
    return hasNus ? 'medium' : null;
  }

  buildPollRequests(): Uint8Array[] {
    return [buildVescGetValuesRequest()];
  }

  ingestBytes(
    chunk: Uint8Array,
    previous: ScooterTelemetry | null
  ): ScooterTelemetry | null {
    const frames = this.streamDecoder.push(chunk);
    if (frames.length === 0) {
      return null;
    }

    let latest: ScooterTelemetry | null = null;

    for (const frame of frames) {
      const values = parseVescGetValuesPayload(frame.payload);
      if (values === null) {
        continue;
      }

      const ts = this.now();
      let deltaKm = 0;

      if (values.tachometerAbs !== null) {
        if (
          this.lastTachometerAbs !== null &&
          values.tachometerAbs >= this.lastTachometerAbs
        ) {
          deltaKm = tachometerDeltaToKm(
            values.tachometerAbs - this.lastTachometerAbs,
            this.drivetrain
          );
        }
        this.lastTachometerAbs = values.tachometerAbs;
      } else if (this.lastTimestampMs !== null && ts > this.lastTimestampMs) {
        deltaKm = erpmDeltaTimeToKm(
          values.erpm,
          ts - this.lastTimestampMs,
          this.drivetrain
        );
      }
      this.lastTimestampMs = ts;

      this.tripKm += deltaKm;
      this.odometerKm += deltaKm;

      const speedKmh = Math.abs(erpmToKmh(values.erpm, this.drivetrain));
      const batteryPercent =
        this.seriesCells !== null
          ? estimateLiIonPercent(values.inputVoltageV, this.seriesCells)
          : (previous?.batteryPercent ?? null);

      latest = {
        timestampMs: ts,
        brand: this.brand,
        driverName: this.displayName,
        source: 'ble',
        speedKmh,
        odometerKm: this.odometerKm,
        tripKm: this.tripKm,
        batteryPercent,
        packVoltageV: values.inputVoltageV,
        currentA: values.avgInputCurrentA,
        tempC: values.tempMosC,
        estimatedRangeKm: previous?.estimatedRangeKm ?? null,
        rideMode: 'FOC',
        errorCode: values.faultCode,
        encryptedSession: false,
      };
    }

    return latest;
  }
}
