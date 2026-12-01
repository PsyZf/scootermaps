import type { ScooterBrandId, ScooterTelemetry, TelemetrySourceKind } from '../types';
import {
  readInt16LE,
  readUint16LE,
  readUint32LE,
  readUint8,
} from './binary';

/** Standard Nordic UART Service (NUS) UUIDs shared by Ninebot, Xiaomi, and VESC BLE UART modules. */
export const NORDIC_UART_SERVICE_UUID =
  '6e400001-b5a3-f393-e0a9-e50e24dcca9e';
export const NORDIC_UART_RX_CHAR_UUID =
  '6e400002-b5a3-f393-e0a9-e50e24dcca9e';
export const NORDIC_UART_TX_CHAR_UUID =
  '6e400003-b5a3-f393-e0a9-e50e24dcca9e';

export interface TelemetryFieldPatch {
  speedKmh?: number;
  odometerKm?: number;
  tripKm?: number;
  batteryPercent?: number | null;
  packVoltageV?: number | null;
  currentA?: number | null;
  tempC?: number | null;
  estimatedRangeKm?: number | null;
  rideMode?: string | null;
  errorCode?: number | null;
}

export function mapRideModeCode(code: number): string {
  switch (code) {
    case 0:
      return 'Drive';
    case 1:
      return 'Eco';
    case 2:
      return 'Sport';
    case 3:
      return 'Walk';
    default:
      return `Mode ${code}`;
  }
}

export function decodeBmsCommonRegisters(
  reg: number,
  payload: Uint8Array
): TelemetryFieldPatch {
  const patch: TelemetryFieldPatch = {};

  // Bulk BMS block starting at 0x31:
  // [0..1]=remaining mAh (0x31), [2..3]=SoC % (0x32), [4..5]=current 10mA (0x33),
  // [6..7]=voltage 10mV (0x34), [8..9]=temp sensors offset +20C (0x35)
  if (reg === 0x31 && payload.length >= 8) {
    const pct = readUint16LE(payload, 2);
    if (pct <= 100) {
      patch.batteryPercent = pct;
    }
    patch.currentA = readInt16LE(payload, 4) / 100;
    patch.packVoltageV = readUint16LE(payload, 6) / 100;
    if (payload.length >= 10) {
      const t1 = readUint8(payload, 8) - 20;
      const t2 = readUint8(payload, 9) - 20;
      patch.tempC = Math.round(((t1 + t2) / 2) * 10) / 10;
    }
    return patch;
  }

  switch (reg) {
    case 0x32: {
      if (payload.length >= 2) {
        const pct = readUint16LE(payload, 0);
        if (pct <= 100) {
          patch.batteryPercent = pct;
        }
      }
      break;
    }
    case 0x33: {
      if (payload.length >= 2) {
        patch.currentA = readInt16LE(payload, 0) / 100;
      }
      break;
    }
    case 0x34: {
      if (payload.length >= 2) {
        patch.packVoltageV = readUint16LE(payload, 0) / 100;
      }
      break;
    }
    case 0x35: {
      if (payload.length >= 2) {
        const t1 = readUint8(payload, 0) - 20;
        const t2 = readUint8(payload, 1) - 20;
        patch.tempC = Math.round(((t1 + t2) / 2) * 10) / 10;
      } else if (payload.length === 1) {
        patch.tempC = readUint8(payload, 0) - 20;
      }
      break;
    }
  }

  return patch;
}

/**
 * Decodes the shared 0xB0 live ESC status block for Ninebot / Xiaomi controllers.
 * Word offsets from 0xB0:
 *  +0 (0xB0): errorCode (u16)
 *  +2 (0xB1): alarmCode (u16)
 *  +4 (0xB2): status/mode (u16)
 *  +8 (0xB4): batteryPercent (u16)
 * +10 (0xB5): speed (i16, scaled by speedScale)
 * +14 (0xB7..0xB8): odometer in meters (u32 -> /1000 km)
 * +18 (0xB9): trip distance in 10m units (u16 -> /100 km)
 * +22 (0xBB): controller temp in 0.1 C (i16 -> /10 C)
 */
export function decodeEscLiveBlock0xB0(
  payload: Uint8Array,
  speedScaleKmhPerUnit: number
): TelemetryFieldPatch {
  const patch: TelemetryFieldPatch = {};
  if (payload.length >= 2) {
    patch.errorCode = readUint16LE(payload, 0);
  }
  if (payload.length >= 6) {
    const modeWord = readUint16LE(payload, 4) & 0x0f;
    if (modeWord <= 3) {
      patch.rideMode = mapRideModeCode(modeWord);
    }
  }
  if (payload.length >= 10) {
    const pct = readUint16LE(payload, 8);
    if (pct <= 100) {
      patch.batteryPercent = pct;
    }
  }
  if (payload.length >= 12) {
    const rawSpeed = readInt16LE(payload, 10);
    patch.speedKmh = Math.max(0, Math.abs(rawSpeed * speedScaleKmhPerUnit));
  }
  if (payload.length >= 18) {
    patch.odometerKm = readUint32LE(payload, 14) / 1000;
  }
  if (payload.length >= 20) {
    patch.tripKm = readUint16LE(payload, 18) / 100;
  }
  if (payload.length >= 24) {
    patch.tempC = readInt16LE(payload, 22) / 10;
  }
  return patch;
}

export function mergeTelemetryPatch(
  previous: ScooterTelemetry | null,
  patch: TelemetryFieldPatch,
  meta: {
    brand: ScooterBrandId;
    driverName: string;
    source: TelemetrySourceKind;
    timestampMs: number;
    encryptedSession: boolean;
  }
): ScooterTelemetry {
  return {
    timestampMs: meta.timestampMs,
    brand: meta.brand,
    driverName: meta.driverName,
    source: meta.source,
    speedKmh: patch.speedKmh ?? previous?.speedKmh ?? 0,
    odometerKm: patch.odometerKm ?? previous?.odometerKm ?? 0,
    tripKm: patch.tripKm ?? previous?.tripKm ?? 0,
    batteryPercent:
      patch.batteryPercent !== undefined
        ? patch.batteryPercent
        : (previous?.batteryPercent ?? null),
    packVoltageV:
      patch.packVoltageV !== undefined
        ? patch.packVoltageV
        : (previous?.packVoltageV ?? null),
    currentA:
      patch.currentA !== undefined
        ? patch.currentA
        : (previous?.currentA ?? null),
    tempC:
      patch.tempC !== undefined ? patch.tempC : (previous?.tempC ?? null),
    estimatedRangeKm:
      patch.estimatedRangeKm !== undefined
        ? patch.estimatedRangeKm
        : (previous?.estimatedRangeKm ?? null),
    rideMode:
      patch.rideMode !== undefined
        ? patch.rideMode
        : (previous?.rideMode ?? null),
    errorCode:
      patch.errorCode !== undefined
        ? patch.errorCode
        : (previous?.errorCode ?? null),
    encryptedSession: meta.encryptedSession,
  };
}
