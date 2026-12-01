import type {
  DriverCapabilities,
  ScooterProtocolDriver,
  ScooterTelemetry,
} from '../types';
import {
  NINEBOT_ADDR,
  NINEBOT_BMS_REG,
  NINEBOT_CMD,
  NINEBOT_ESC_REG,
  NINEBOT_SPEED_SCALE_KMH,
  encodeNinebotFrame,
} from '../protocols/ninebot';
import {
  writeInt16LE,
  writeUint16LE,
  writeUint32LE,
} from '../protocols/binary';
import { NinebotBleDriver } from './NinebotBleDriver';

export type MockRideMode = 'Eco' | 'Drive' | 'Sport';

export interface MockNinebotOptions {
  displayName?: string;
  packCapacityWh?: number;
  whPerKm?: number;
  initialBatteryPercent?: number;
  initialOdometerKm?: number;
  targetCruiseKmh?: number;
  rideMode?: MockRideMode;
  now?: () => number;
}

function rideModeToCode(mode: MockRideMode): number {
  switch (mode) {
    case 'Drive':
      return 0;
    case 'Eco':
      return 1;
    case 'Sport':
      return 2;
  }
}

/**
 * Physics-driven Ninebot ride simulator that encodes authentic 0x5A 0xA5
 * binary ESC & BMS frames and decodes them through NinebotBleDriver.
 */
export class MockNinebotDriver implements ScooterProtocolDriver {
  readonly brand = 'ninebot' as const;
  readonly displayName: string;
  readonly capabilities: DriverCapabilities;

  private readonly decoderDriver: NinebotBleDriver;
  private readonly packCapacityWh: number;
  private readonly whPerKm: number;
  private readonly now: () => number;

  private elapsedSec = 0;
  private speedKmh = 0;
  private odometerKm: number;
  private tripKm = 0;
  private batteryPercent: number;
  private packVoltageV: number;
  private currentA = 0.3;
  private tempC = 24.0;
  private rideMode: MockRideMode;
  private manualTargetSpeedKmh: number | null = null;
  private readonly defaultCruiseKmh: number;

  constructor(options: MockNinebotOptions = {}) {
    this.displayName = options.displayName ?? 'Ninebot Simulator (Max G30)';
    this.packCapacityWh = options.packCapacityWh ?? 551;
    this.whPerKm = options.whPerKm ?? 16;
    this.batteryPercent = Math.max(
      0,
      Math.min(100, options.initialBatteryPercent ?? 86)
    );
    this.odometerKm = options.initialOdometerKm ?? 412.5;
    this.defaultCruiseKmh = options.targetCruiseKmh ?? 25;
    this.rideMode = options.rideMode ?? 'Sport';
    this.now = options.now ?? (() => Date.now());
    this.packVoltageV = this.computeOpenCircuitVoltage();

    this.decoderDriver = new NinebotBleDriver({
      source: 'simulator',
      displayName: this.displayName,
      now: this.now,
    });
    this.capabilities = this.decoderDriver.capabilities;
  }

  matchesAdvertisement(device: {
    name: string | null;
    serviceUuids: string[];
  }): 'high' | 'medium' | null {
    return this.decoderDriver.matchesAdvertisement(device);
  }

  buildPollRequests(): Uint8Array[] {
    return this.decoderDriver.buildPollRequests();
  }

  ingestBytes(
    chunk: Uint8Array,
    previous: ScooterTelemetry | null
  ): ScooterTelemetry | null {
    return this.decoderDriver.ingestBytes(chunk, previous);
  }

  setTargetSpeedKmh(speedKmh: number | null): void {
    this.manualTargetSpeedKmh =
      speedKmh === null ? null : Math.max(0, speedKmh);
  }

  setRideMode(mode: MockRideMode): void {
    this.rideMode = mode;
  }

  private computeOpenCircuitVoltage(): number {
    // Typical 10S Li-ion pack (32.5V empty to 41.5V full)
    return 32.5 + (this.batteryPercent / 100) * 9.0;
  }

  private computeTargetSpeed(elapsedSec: number): number {
    if (this.manualTargetSpeedKmh !== null) {
      return this.manualTargetSpeedKmh;
    }
    const modeCap =
      this.rideMode === 'Eco' ? 15 : this.rideMode === 'Drive' ? 20 : this.defaultCruiseKmh;
    // 24-second cyclic urban ride profile: accelerate -> cruise -> regen slow -> cruise
    const cycle = elapsedSec % 24;
    if (cycle < 5) {
      return (cycle / 5) * modeCap;
    }
    if (cycle < 15) {
      return modeCap + Math.sin(elapsedSec * 0.8) * 1.1;
    }
    if (cycle < 19) {
      // Gentle deceleration / regen coast
      return Math.max(8, modeCap * (1 - (cycle - 15) / 6));
    }
    return modeCap * 0.75 + ((cycle - 19) / 5) * (modeCap * 0.25);
  }

  /** Advances scooter physics by dtMs without emitting frames. */
  stepPhysics(dtMs: number): void {
    if (dtMs <= 0) {
      return;
    }
    const dtSec = dtMs / 1000;
    const dtHours = dtMs / 3_600_000;
    this.elapsedSec += dtSec;

    const prevSpeed = this.speedKmh;
    const target = this.computeTargetSpeed(this.elapsedSec);
    const maxAccelKmhPerSec = 5.5;
    const maxBrakeKmhPerSec = 7.0;
    const deltaV = target - prevSpeed;
    if (deltaV > 0) {
      this.speedKmh = Math.min(target, prevSpeed + maxAccelKmhPerSec * dtSec);
    } else {
      this.speedKmh = Math.max(target, prevSpeed - maxBrakeKmhPerSec * dtSec);
    }
    this.speedKmh = Math.max(0, this.speedKmh);

    const avgSpeed = (prevSpeed + this.speedKmh) / 2;
    const deltaKm = avgSpeed * dtHours;
    this.tripKm += deltaKm;
    this.odometerKm += deltaKm;

    const accelKmhPerSec = (this.speedKmh - prevSpeed) / dtSec;
    if (accelKmhPerSec < -1.0 && this.speedKmh > 3) {
      // Regenerative braking returns negative current
      this.currentA = Math.max(-8.0, accelKmhPerSec * 1.4);
    } else {
      // Cruise + acceleration motor load (positive Amps discharge)
      const steadyA = 0.4 + (this.speedKmh / 25) * 11.5;
      const accelA = Math.max(0, accelKmhPerSec) * 2.2;
      this.currentA = Math.min(30, steadyA + accelA);
    }

    const openCircuitV = this.computeOpenCircuitVoltage();
    const internalResistanceOhm = 0.085;
    this.packVoltageV = Math.max(
      30.0,
      openCircuitV - this.currentA * internalResistanceOhm
    );

    const energyUsedWh = this.packVoltageV * this.currentA * dtHours;
    const deltaPct = (energyUsedWh / this.packCapacityWh) * 100;
    this.batteryPercent = Math.max(0, Math.min(100, this.batteryPercent - deltaPct));

    // Thermal RC model approaching ambient + I^2 load warming
    const equilibriumTempC = 24.0 + Math.min(20, Math.abs(this.currentA) * 0.55);
    const alpha = Math.min(1, dtSec / 30);
    this.tempC += (equilibriumTempC - this.tempC) * alpha;
  }

  /**
   * Encodes current simulator physics state into authentic 0x5A 0xA5 binary
   * ESC (0x20) and BMS (0x22) frames.
   */
  encodeTelemetryFrames(): Uint8Array[] {
    // 1. ESC 0xB0 24-byte live block
    const escLivePayload = new Uint8Array(24);
    writeUint16LE(escLivePayload, 0, 0); // errorCode
    writeUint16LE(escLivePayload, 2, 0); // alarmCode
    writeUint16LE(escLivePayload, 4, rideModeToCode(this.rideMode)); // mode
    writeUint16LE(escLivePayload, 8, Math.round(this.batteryPercent)); // 0xB4 %
    writeInt16LE(
      escLivePayload,
      10,
      Math.round(this.speedKmh / NINEBOT_SPEED_SCALE_KMH)
    ); // 0xB5 speed (0.1 km/h)
    writeUint32LE(escLivePayload, 14, Math.round(this.odometerKm * 1000)); // 0xB7 odometer m
    writeUint16LE(escLivePayload, 18, Math.round(this.tripKm * 100)); // 0xB9 trip 10m
    writeInt16LE(escLivePayload, 22, Math.round(this.tempC * 10)); // 0xBB temp 0.1C

    const escLiveFrame = encodeNinebotFrame({
      src: NINEBOT_ADDR.ESC,
      dst: NINEBOT_ADDR.BLE,
      cmd: NINEBOT_CMD.READ_RESPONSE,
      arg: NINEBOT_ESC_REG.LIVE_BLOCK,
      payload: escLivePayload,
    });

    // 2. ESC 0x25 estimated range (10m units)
    const estimatedRangeKm =
      ((this.batteryPercent / 100) * this.packCapacityWh) / this.whPerKm;
    const rangePayload = new Uint8Array(2);
    writeUint16LE(rangePayload, 0, Math.round(estimatedRangeKm * 100));
    const rangeFrame = encodeNinebotFrame({
      src: NINEBOT_ADDR.ESC,
      dst: NINEBOT_ADDR.BLE,
      cmd: NINEBOT_CMD.READ_RESPONSE,
      arg: NINEBOT_ESC_REG.ESTIMATED_RANGE,
      payload: rangePayload,
    });

    // 3. BMS 0x31..0x35 10-byte live battery block
    const bmsPayload = new Uint8Array(10);
    const remainingMah = Math.round((this.batteryPercent / 100) * 15300);
    writeUint16LE(bmsPayload, 0, remainingMah);
    writeUint16LE(bmsPayload, 2, Math.round(this.batteryPercent));
    writeInt16LE(bmsPayload, 4, Math.round(this.currentA * 100)); // 10mA units
    writeUint16LE(bmsPayload, 6, Math.round(this.packVoltageV * 100)); // 10mV units
    const tempByte = Math.max(0, Math.min(255, Math.round(this.tempC + 20)));
    bmsPayload[8] = tempByte;
    bmsPayload[9] = tempByte;

    const bmsFrame = encodeNinebotFrame({
      src: NINEBOT_ADDR.BMS,
      dst: NINEBOT_ADDR.BLE,
      cmd: NINEBOT_CMD.READ_RESPONSE,
      arg: NINEBOT_BMS_REG.REMAINING_CAPACITY_MAH,
      payload: bmsPayload,
    });

    return [escLiveFrame, rangeFrame, bmsFrame];
  }

  /**
   * Advances simulation by dtMs, encodes real 0x5A 0xA5 frames, optionally slices
   * them into BLE MTU chunks, and decodes through NinebotBleDriver.
   */
  tick(
    dtMs = 500,
    previous: ScooterTelemetry | null = null,
    mtuChunkSize?: number
  ): ScooterTelemetry {
    this.stepPhysics(dtMs);
    const frames = this.encodeTelemetryFrames();
    let current = previous;

    for (const frame of frames) {
      if (mtuChunkSize && mtuChunkSize > 0 && frame.length > mtuChunkSize) {
        for (let i = 0; i < frame.length; i += mtuChunkSize) {
          const slice = frame.subarray(i, Math.min(frame.length, i + mtuChunkSize));
          const updated = this.decoderDriver.ingestBytes(slice, current);
          if (updated !== null) {
            current = updated;
          }
        }
      } else {
        const updated = this.decoderDriver.ingestBytes(frame, current);
        if (updated !== null) {
          current = updated;
        }
      }
    }

    if (current === null) {
      throw new Error('MockNinebotDriver failed to decode generated binary frames');
    }
    return current;
  }
}
