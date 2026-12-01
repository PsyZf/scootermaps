import type {
  DriverCapabilities,
  ScooterProtocolDriver,
  ScooterTelemetry,
} from '../types';

export interface GpsLocationSample {
  latitude: number;
  longitude: number;
  /** Ground speed reported by GPS in meters/second */
  speedMps?: number | null;
  /** Optional explicit speed in km/h (used if speedMps is not provided) */
  speedKmh?: number | null;
  /** Horizontal accuracy radius in meters */
  accuracyMeters?: number | null;
  timestampMs: number;
}

export interface GpsFallbackOptions {
  displayName?: string;
  /** Battery pack capacity in Wh (defaults to 551 Wh) */
  packCapacityWh?: number;
  /** Average energy consumption in Wh/km (defaults to 16 Wh/km) */
  consumptionWhPerKm?: number;
  /** Starting battery state of charge in % (defaults to 100%) */
  initialBatteryPercent?: number;
  initialOdometerKm?: number;
  initialTripKm?: number;
  /** Optional minimum step distance in meters to ignore stationary GPS drift */
  minSegmentMeters?: number;
  /** Discard samples worse than this accuracy in meters when provided */
  maxAccuracyMeters?: number;
}

const EARTH_RADIUS_KM = 6371.0088;

function toRadians(deg: number): number {
  return (deg * Math.PI) / 180;
}

/**
 * Computes great-circle distance in kilometers between two WGS-84 coordinates.
 */
export function haversineDistanceKm(
  a: { latitude: number; longitude: number },
  b: { latitude: number; longitude: number }
): number {
  const dLat = toRadians(b.latitude - a.latitude);
  const dLon = toRadians(b.longitude - a.longitude);
  const lat1 = toRadians(a.latitude);
  const lat2 = toRadians(b.latitude);

  const sinLat = Math.sin(dLat / 2);
  const sinLon = Math.sin(dLon / 2);
  const h =
    sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLon * sinLon;
  const c = 2 * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
  return EARTH_RADIUS_KM * c;
}

/**
 * Universal GPS-only telemetry fallback driver for unsupported/unpaired scooters.
 * Tracks distance via Haversine steps and estimates battery % and remaining range
 * from pack Wh and consumption Wh/km.
 */
export class GpsFallbackDriver implements ScooterProtocolDriver {
  readonly brand = 'gps-fallback' as const;
  readonly displayName: string;
  readonly capabilities: DriverCapabilities = {
    supportsOdometer: true,
    supportsBatteryPercent: true,
    supportsPackVoltage: false,
    supportsTemperature: false,
    supportsEstimatedRange: true,
    readOnly: true,
    requiresEncryptionHandshake: false,
  };

  private packCapacityWh: number;
  private consumptionWhPerKm: number;
  private remainingWh: number;
  private odometerKm: number;
  private tripKm: number;
  private speedKmh = 0;
  private lastSample: GpsLocationSample | null = null;
  private lastTimestampMs: number;
  private readonly minSegmentMeters: number;
  private readonly maxAccuracyMeters: number;

  constructor(options: GpsFallbackOptions = {}) {
    this.displayName = options.displayName ?? 'Universal GPS Fallback';
    this.packCapacityWh = Math.max(1, options.packCapacityWh ?? 551);
    this.consumptionWhPerKm = Math.max(0.1, options.consumptionWhPerKm ?? 16);
    const initialPct = Math.max(
      0,
      Math.min(100, options.initialBatteryPercent ?? 100)
    );
    this.remainingWh = (initialPct / 100) * this.packCapacityWh;
    this.odometerKm = Math.max(0, options.initialOdometerKm ?? 0);
    this.tripKm = Math.max(0, options.initialTripKm ?? 0);
    this.minSegmentMeters = Math.max(0, options.minSegmentMeters ?? 0);
    this.maxAccuracyMeters = Math.max(1, options.maxAccuracyMeters ?? 150);
    this.lastTimestampMs = Date.now();
  }

  matchesAdvertisement(): null {
    return null;
  }

  buildPollRequests(): Uint8Array[] {
    return [];
  }

  /**
   * Optional byte-stream support accepting UTF-8 JSON-encoded GpsLocationSample.
   */
  ingestBytes(
    chunk: Uint8Array,
    previous: ScooterTelemetry | null
  ): ScooterTelemetry | null {
    if (chunk.length === 0) {
      return null;
    }
    try {
      const text = new TextDecoder().decode(chunk);
      const parsed = JSON.parse(text) as Partial<GpsLocationSample>;
      if (
        typeof parsed.latitude === 'number' &&
        typeof parsed.longitude === 'number' &&
        typeof parsed.timestampMs === 'number'
      ) {
        return this.ingestLocationSample(parsed as GpsLocationSample);
      }
      return previous;
    } catch {
      return previous;
    }
  }

  updateConfig(params: {
    packCapacityWh?: number;
    consumptionWhPerKm?: number;
    batteryPercent?: number;
    initialOdometerKm?: number;
    odometerKm?: number;
  }): void {
    if (params.packCapacityWh !== undefined) {
      const currentPct = this.getBatteryPercent();
      this.packCapacityWh = Math.max(1, params.packCapacityWh);
      if (params.batteryPercent === undefined) {
        this.remainingWh = (currentPct / 100) * this.packCapacityWh;
      }
    }
    if (params.consumptionWhPerKm !== undefined) {
      this.consumptionWhPerKm = Math.max(0.1, params.consumptionWhPerKm);
    }
    if (params.batteryPercent !== undefined) {
      const clamped = Math.max(0, Math.min(100, params.batteryPercent));
      this.remainingWh = (clamped / 100) * this.packCapacityWh;
    }
    if (params.odometerKm !== undefined) {
      this.setOdometerKm(params.odometerKm);
    } else if (params.initialOdometerKm !== undefined) {
      this.setOdometerKm(params.initialOdometerKm);
    }
  }

  /**
   * Calibrates the GPS backup cumulative odometer in km (clamped >= 0).
   */
  setOdometerKm(odometerKm: number): void {
    if (!Number.isFinite(odometerKm)) {
      return;
    }
    this.odometerKm = Math.max(0, odometerKm);
  }

  getOdometerKm(): number {
    return this.odometerKm;
  }

  getTripKm(): number {
    return this.tripKm;
  }

  resetTrip(): void {
    this.tripKm = 0;
    this.speedKmh = 0;
    this.lastSample = null;
  }

  getBatteryPercent(): number {
    return Math.max(
      0,
      Math.min(100, (this.remainingWh / this.packCapacityWh) * 100)
    );
  }

  getEstimatedRangeKm(): number {
    return Math.max(0, this.remainingWh / this.consumptionWhPerKm);
  }

  ingestLocationSample(sample: GpsLocationSample): ScooterTelemetry {
    const isLowAccuracy =
      sample.accuracyMeters !== undefined &&
      sample.accuracyMeters !== null &&
      sample.accuracyMeters > this.maxAccuracyMeters;

    let deltaKm = 0;
    if (!isLowAccuracy && this.lastSample !== null) {
      const rawDistanceKm = haversineDistanceKm(this.lastSample, sample);
      if (rawDistanceKm * 1000 >= this.minSegmentMeters) {
        deltaKm = rawDistanceKm;
      }
    }

    if (deltaKm > 0) {
      this.tripKm += deltaKm;
      this.odometerKm += deltaKm;
      const consumedWh = deltaKm * this.consumptionWhPerKm;
      this.remainingWh = Math.max(0, this.remainingWh - consumedWh);
    }

    if (sample.speedMps !== undefined && sample.speedMps !== null) {
      this.speedKmh = Math.max(0, sample.speedMps * 3.6);
    } else if (sample.speedKmh !== undefined && sample.speedKmh !== null) {
      this.speedKmh = Math.max(0, sample.speedKmh);
    } else if (
      this.lastSample !== null &&
      sample.timestampMs > this.lastSample.timestampMs
    ) {
      const dtHours = (sample.timestampMs - this.lastSample.timestampMs) / 3_600_000;
      this.speedKmh = dtHours > 0 ? deltaKm / dtHours : 0;
    }

    if (!isLowAccuracy) {
      this.lastSample = sample;
    }
    this.lastTimestampMs = sample.timestampMs;

    return this.getSnapshot();
  }

  getSnapshot(): ScooterTelemetry {
    return {
      timestampMs: this.lastTimestampMs,
      brand: this.brand,
      driverName: this.displayName,
      source: 'gps-fallback',
      speedKmh: this.speedKmh,
      odometerKm: this.odometerKm,
      tripKm: this.tripKm,
      batteryPercent: Math.round(this.getBatteryPercent() * 10) / 10,
      packVoltageV: null,
      currentA: null,
      tempC: null,
      estimatedRangeKm: Math.round(this.getEstimatedRangeKm() * 100) / 100,
      rideMode: 'GPS',
      errorCode: 0,
      encryptedSession: false,
    };
  }
}
