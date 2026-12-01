export type ScooterBrandId =
  | 'ninebot'
  | 'xiaomi'
  | 'vesc'
  | 'apollo'
  | 'gps-fallback';

export type TelemetrySourceKind = 'ble' | 'gps-fallback' | 'simulator';

export type ConnectionStatus =
  | 'disconnected'
  | 'scanning'
  | 'connecting'
  | 'authenticating'
  | 'connected'
  | 'reconnecting'
  | 'error';

export type NinebotAuthPhase =
  | 'none'
  | 'PRE_COMM'
  | 'SET_PWD'
  | 'AUTH'
  | 'authenticated';

export interface ScooterTelemetry {
  /** Timestamp in epoch milliseconds when sample was emitted */
  timestampMs: number;
  brand: ScooterBrandId;
  driverName: string;
  source: TelemetrySourceKind;
  /** Live ground/wheel speed in km/h */
  speedKmh: number;
  /** Lifetime total odometer in km (or app cumulative km for GPS fallback) */
  odometerKm: number;
  /** Current trip distance in km */
  tripKm: number;
  /** Battery state of charge (0-100), null if unavailable */
  batteryPercent: number | null;
  /** Pack voltage in Volts, null if unavailable */
  packVoltageV: number | null;
  /** Pack or controller current in Amps, null if unavailable */
  currentA: number | null;
  /** Controller or battery temperature in Celsius, null if unavailable */
  tempC: number | null;
  /** Estimated remaining range in km, null if unavailable */
  estimatedRangeKm: number | null;
  /** Riding mode label when reported by scooter */
  rideMode: string | null;
  /** Active error code from ESC/BMS, 0 or null when nominal */
  errorCode: number | null;
  /** Whether frame was encrypted / authenticated */
  encryptedSession: boolean;
}

export interface DiscoveredScooter {
  id: string;
  name: string | null;
  rssi: number | null;
  serviceUuids: string[];
  detectedBrand: ScooterBrandId;
  confidence: 'high' | 'medium' | 'fallback';
}

export interface DriverCapabilities {
  supportsOdometer: boolean;
  supportsBatteryPercent: boolean;
  supportsPackVoltage: boolean;
  supportsTemperature: boolean;
  supportsEstimatedRange: boolean;
  readOnly: boolean;
  requiresEncryptionHandshake: boolean;
}

export interface BleWriteTransport {
  writeCharacteristic(
    serviceUuid: string,
    characteristicUuid: string,
    payload: Uint8Array,
    withoutResponse?: boolean
  ): Promise<void>;
}

export interface ScooterProtocolDriver {
  readonly brand: ScooterBrandId;
  readonly displayName: string;
  readonly capabilities: DriverCapabilities;
  /** Checks whether a BLE scan advertisement matches this brand driver */
  matchesAdvertisement(device: {
    name: string | null;
    serviceUuids: string[];
  }): 'high' | 'medium' | null;
  /** Builds poll requests to send over the BLE UART/RX characteristic */
  buildPollRequests(): Uint8Array[];
  /** Handles incoming RX/Notify notification bytes and returns updated telemetry if complete */
  ingestBytes(
    chunk: Uint8Array,
    previous: ScooterTelemetry | null
  ): ScooterTelemetry | null;
}
