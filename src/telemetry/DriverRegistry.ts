import type {
  DiscoveredScooter,
  ScooterBrandId,
  ScooterProtocolDriver,
} from './types';
import {
  NORDIC_UART_RX_CHAR_UUID,
  NORDIC_UART_SERVICE_UUID,
  NORDIC_UART_TX_CHAR_UUID,
} from './protocols/registerCommon';
import { NinebotBleDriver } from './drivers/NinebotBleDriver';
import { XiaomiBleDriver } from './drivers/XiaomiBleDriver';
import { VescBleDriver } from './drivers/VescBleDriver';

const APOLLO_NAME_REGEX = /^(apollo|apl[-_\s]?)/i;

export interface AdvertisementInput {
  name: string | null;
  serviceUuids: string[];
}

export interface RawBleDeviceInput {
  id: string;
  name: string | null;
  rssi?: number | null;
  serviceUuids?: string[];
}

export interface DriverGattProfile {
  serviceUuid: string;
  rxCharacteristicUuid: string;
  txCharacteristicUuid: string;
  writeWithoutResponse: boolean;
}

export interface AdvertisementMatchResult {
  brand: ScooterBrandId;
  confidence: 'high' | 'medium' | 'fallback';
  driver: ScooterProtocolDriver | null;
}

export interface DriverRegistryOptions {
  registerDefaults?: boolean;
}

export function getDriverGattProfile(
  driver: ScooterProtocolDriver
): DriverGattProfile {
  const candidate = driver as ScooterProtocolDriver & {
    gattProfile?: Partial<DriverGattProfile>;
  };
  return {
    serviceUuid:
      candidate.gattProfile?.serviceUuid ?? NORDIC_UART_SERVICE_UUID,
    rxCharacteristicUuid:
      candidate.gattProfile?.rxCharacteristicUuid ?? NORDIC_UART_RX_CHAR_UUID,
    txCharacteristicUuid:
      candidate.gattProfile?.txCharacteristicUuid ?? NORDIC_UART_TX_CHAR_UUID,
    writeWithoutResponse: candidate.gattProfile?.writeWithoutResponse ?? false,
  };
}

/**
 * Registry of scooter BLE protocol drivers and advertisement fingerprinters
 * supporting Ninebot/Segway/NB, Xiaomi/MIScooter, VESC/Metr, Apollo, and GPS fallback.
 */
export class DriverRegistry {
  private readonly drivers = new Map<ScooterBrandId, ScooterProtocolDriver>();
  private readonly orderedBrands: ScooterBrandId[] = [];

  constructor(options: DriverRegistryOptions = {}) {
    if (options.registerDefaults !== false) {
      this.registerDriver(new NinebotBleDriver());
      this.registerDriver(new XiaomiBleDriver());
      this.registerDriver(new VescBleDriver());
    }
  }

  registerDriver(driver: ScooterProtocolDriver): void {
    if (!this.drivers.has(driver.brand)) {
      this.orderedBrands.push(driver.brand);
    }
    this.drivers.set(driver.brand, driver);
  }

  getDriver(brand: ScooterBrandId): ScooterProtocolDriver | null {
    return this.drivers.get(brand) ?? null;
  }

  getAllDrivers(): ScooterProtocolDriver[] {
    const list: ScooterProtocolDriver[] = [];
    for (const brand of this.orderedBrands) {
      const driver = this.drivers.get(brand);
      if (driver) {
        list.push(driver);
      }
    }
    return list;
  }

  /**
   * Fingerprints a BLE advertisement across all registered drivers plus Apollo
   * hardware naming patterns, falling back to 'gps-fallback' when unrecognized.
   */
  fingerprintAdvertisement(
    device: AdvertisementInput
  ): AdvertisementMatchResult {
    const normalized: AdvertisementInput = {
      name: device.name,
      serviceUuids: device.serviceUuids.map((u) => u.toLowerCase()),
    };

    // 1. High-confidence matches from registered BLE drivers
    for (const driver of this.getAllDrivers()) {
      if (driver.matchesAdvertisement(normalized) === 'high') {
        return {
          brand: driver.brand,
          confidence: 'high',
          driver,
        };
      }
    }

    // 2. Apollo BLE fingerprint (Air / City / Phantom / Pro)
    const name = normalized.name?.trim() ?? '';
    if (
      name.length > 0 &&
      (APOLLO_NAME_REGEX.test(name) || /apollo/i.test(name))
    ) {
      return {
        brand: 'apollo',
        confidence: 'high',
        driver: this.getDriver('apollo'),
      };
    }

    // 3. Medium-confidence matches (e.g., generic Nordic UART Service UUID)
    for (const driver of this.getAllDrivers()) {
      if (driver.matchesAdvertisement(normalized) === 'medium') {
        return {
          brand: driver.brand,
          confidence: 'medium',
          driver,
        };
      }
    }

    // 4. Unrecognized device falls back to GPS-only telemetry mode
    return {
      brand: 'gps-fallback',
      confidence: 'fallback',
      driver: this.getDriver('gps-fallback'),
    };
  }

  toDiscoveredScooter(device: RawBleDeviceInput): DiscoveredScooter {
    const serviceUuids = (device.serviceUuids ?? []).map((u) => u.toLowerCase());
    const match = this.fingerprintAdvertisement({
      name: device.name,
      serviceUuids,
    });
    return {
      id: device.id,
      name: device.name,
      rssi: device.rssi ?? null,
      serviceUuids,
      detectedBrand: match.brand,
      confidence: match.confidence,
    };
  }
}
