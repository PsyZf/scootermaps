import type {
  ConnectionStatus,
  DiscoveredScooter,
  NinebotAuthPhase,
  ScooterBrandId,
  ScooterProtocolDriver,
  ScooterTelemetry,
  TelemetrySourceKind,
} from './types';
import {
  DriverRegistry,
  type RawBleDeviceInput,
  getDriverGattProfile,
} from './DriverRegistry';
import {
  type BleCentralAdapter,
  type BleConnectedDevice,
  createBlePlxAdapter,
} from './blePlxBridge';
import { NinebotBleDriver } from './drivers/NinebotBleDriver';
import {
  MockNinebotDriver,
  type MockNinebotOptions,
} from './drivers/MockNinebotDriver';
import {
  GpsFallbackDriver,
  type GpsFallbackOptions,
  type GpsLocationSample,
} from './drivers/GpsFallbackDriver';
import {
  NINEBOT_NUS_SERVICE_UUID,
  NinebotStreamDecoder,
} from './protocols/ninebot';

export interface TelemetryManagerState {
  status: ConnectionStatus;
  activeDevice: DiscoveredScooter | null;
  activeBrand: ScooterBrandId | null;
  source: TelemetrySourceKind | null;
  authPhase: NinebotAuthPhase;
  telemetry: ScooterTelemetry | null;
  discoveredDevices: DiscoveredScooter[];
  reconnectAttempt: number;
  lastError: string | null;
  /** Non-null when GPS backup engaged automatically after a failed scan/reconnect */
  backupFallbackReason: string | null;
}

export interface TelemetryManagerOptions {
  registry?: DriverRegistry;
  bleAdapter?: BleCentralAdapter | null;
  pollIntervalMs?: number;
  scanTimeoutMs?: number;
  reconnectBaseDelayMs?: number;
  reconnectMaxDelayMs?: number;
  maxReconnectAttempts?: number;
  simulatorStepMs?: number;
  autoFallbackOnReconnectExhausted?: boolean;
  autoFallbackOnScanEmpty?: boolean;
  gpsOptions?: GpsFallbackOptions;
}

export type TelemetryListener = (telemetry: ScooterTelemetry) => void;
export type StatusListener = (
  status: ConnectionStatus,
  state: TelemetryManagerState
) => void;
export type DiscoveredListener = (devices: DiscoveredScooter[]) => void;
export type StateListener = (state: TelemetryManagerState) => void;

/**
 * Pure exponential backoff calculator:
 *   min(maxDelayMs, baseDelayMs * 2^(attempt - 1)) with optional jitter ratio [0..1].
 */
export function computeBackoffDelayMs(
  attempt: number,
  baseDelayMs: number,
  maxDelayMs: number,
  jitterRatio = 0,
  randomFn: () => number = Math.random
): number {
  const safeAttempt = Math.max(1, Math.floor(attempt));
  const raw = baseDelayMs * 2 ** (safeAttempt - 1);
  const capped = Math.min(maxDelayMs, Math.max(0, raw));
  if (jitterRatio <= 0) {
    return Math.round(capped);
  }
  const boundedJitter = Math.min(1, Math.max(0, jitterRatio));
  const factor = 1 + (randomFn() * 2 - 1) * boundedJitter;
  return Math.max(0, Math.min(maxDelayMs, Math.round(capped * factor)));
}

const CONFIDENCE_RANK: Record<DiscoveredScooter['confidence'], number> = {
  high: 0,
  medium: 1,
  fallback: 2,
};

function sortDiscoveredScooters(list: DiscoveredScooter[]): DiscoveredScooter[] {
  return [...list].sort((a, b) => {
    const rankDiff = CONFIDENCE_RANK[a.confidence] - CONFIDENCE_RANK[b.confidence];
    if (rankDiff !== 0) {
      return rankDiff;
    }
    return (b.rssi ?? -999) - (a.rssi ?? -999);
  });
}

/**
 * Central coordinator for scooter BLE scanning, connection, Encryption2 auth,
 * polling, exponential-backoff reconnect, simulator mode, and GPS fallback.
 */
export class TelemetryManager {
  private readonly registry: DriverRegistry;
  private readonly bleAdapter: BleCentralAdapter;
  private readonly pollIntervalMs: number;
  private readonly scanTimeoutMs: number;
  private readonly reconnectBaseDelayMs: number;
  private readonly reconnectMaxDelayMs: number;
  private readonly maxReconnectAttempts: number;
  private readonly simulatorStepMs: number;
  private readonly autoFallbackOnReconnectExhausted: boolean;
  private readonly autoFallbackOnScanEmpty: boolean;
  private readonly gpsOptions: GpsFallbackOptions;

  private readonly telemetryListeners = new Set<TelemetryListener>();
  private readonly statusListeners = new Set<StatusListener>();
  private readonly discoveredListeners = new Set<DiscoveredListener>();
  private readonly stateListeners = new Set<StateListener>();

  private state: TelemetryManagerState = {
    status: 'disconnected',
    activeDevice: null,
    activeBrand: null,
    source: null,
    authPhase: 'none',
    telemetry: null,
    discoveredDevices: [],
    reconnectAttempt: 0,
    lastError: null,
    backupFallbackReason: null,
  };

  private discoveredMap = new Map<string, DiscoveredScooter>();
  private connectedBleDevice: BleConnectedDevice | null = null;
  private activeDriver: ScooterProtocolDriver | null = null;
  private mockDriver: MockNinebotDriver | null = null;
  private gpsDriver: GpsFallbackDriver | null = null;

  private scanTimer: ReturnType<typeof setTimeout> | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private simulatorTimer: ReturnType<typeof setInterval> | null = null;

  private unsubscribeNotifications: (() => void) | null = null;
  private unsubscribeDisconnect: (() => void) | null = null;

  private pollInFlight = false;
  private manualDisconnect = false;
  private lastRequestedBrandOverride: ScooterBrandId | undefined;

  constructor(options: TelemetryManagerOptions = {}) {
    this.registry = options.registry ?? new DriverRegistry();
    this.bleAdapter = options.bleAdapter ?? createBlePlxAdapter();
    this.pollIntervalMs = options.pollIntervalMs ?? 500;
    this.scanTimeoutMs = options.scanTimeoutMs ?? 10_000;
    this.reconnectBaseDelayMs = options.reconnectBaseDelayMs ?? 1000;
    this.reconnectMaxDelayMs = options.reconnectMaxDelayMs ?? 30_000;
    this.maxReconnectAttempts = options.maxReconnectAttempts ?? 5;
    this.simulatorStepMs = options.simulatorStepMs ?? 500;
    this.autoFallbackOnReconnectExhausted =
      options.autoFallbackOnReconnectExhausted ?? false;
    this.autoFallbackOnScanEmpty = options.autoFallbackOnScanEmpty ?? false;
    this.gpsOptions = options.gpsOptions ?? {};
  }

  getState(): TelemetryManagerState {
    return {
      ...this.state,
      discoveredDevices: [...this.state.discoveredDevices],
    };
  }

  subscribeTelemetry(listener: TelemetryListener): () => void {
    this.telemetryListeners.add(listener);
    return () => {
      this.telemetryListeners.delete(listener);
    };
  }

  subscribeStatus(listener: StatusListener): () => void {
    this.statusListeners.add(listener);
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  subscribeDiscovered(listener: DiscoveredListener): () => void {
    this.discoveredListeners.add(listener);
    return () => {
      this.discoveredListeners.delete(listener);
    };
  }

  subscribeState(listener: StateListener): () => void {
    this.stateListeners.add(listener);
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  private emitState(statusChanged: boolean): void {
    const snapshot = this.getState();
    if (statusChanged) {
      for (const listener of this.statusListeners) {
        listener(snapshot.status, snapshot);
      }
    }
    for (const listener of this.stateListeners) {
      listener(snapshot);
    }
  }

  private patchState(partial: Partial<TelemetryManagerState>): void {
    const prevStatus = this.state.status;
    this.state = { ...this.state, ...partial };
    this.emitState(this.state.status !== prevStatus);
  }

  private emitTelemetry(sample: ScooterTelemetry): void {
    this.state = {
      ...this.state,
      telemetry: sample,
    };
    for (const listener of this.telemetryListeners) {
      listener(sample);
    }
    this.emitState(false);
  }

  private clearScanTimer(): void {
    if (this.scanTimer !== null) {
      clearTimeout(this.scanTimer);
      this.scanTimer = null;
    }
  }

  private clearPollTimer(): void {
    if (this.pollTimer !== null) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    this.pollInFlight = false;
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private clearSimulatorTimer(): void {
    if (this.simulatorTimer !== null) {
      clearInterval(this.simulatorTimer);
      this.simulatorTimer = null;
    }
  }

  private async cleanupBleLink(): Promise<void> {
    this.clearPollTimer();
    this.unsubscribeNotifications?.();
    this.unsubscribeNotifications = null;
    this.unsubscribeDisconnect?.();
    this.unsubscribeDisconnect = null;

    if (this.connectedBleDevice) {
      const device = this.connectedBleDevice;
      this.connectedBleDevice = null;
      try {
        await device.disconnect();
      } catch {
        // Ignore disconnect errors during teardown.
      }
    }
  }

  /** Starts BLE scanning and updates discoveredDevices reactively. */
  async startScan(
    options: { timeoutMs?: number; serviceUuids?: string[] | null } = {}
  ): Promise<void> {
    if (!this.bleAdapter.isAvailable()) {
      const err = new Error('BLE adapter is unavailable on this platform');
      this.patchState({ status: 'error', lastError: err.message });
      throw err;
    }

    await this.stopScan();
    this.discoveredMap.clear();
    this.patchState({
      status: 'scanning',
      discoveredDevices: [],
      lastError: null,
    });

    const timeoutMs = options.timeoutMs ?? this.scanTimeoutMs;
    if (timeoutMs > 0) {
      this.scanTimer = setTimeout(() => {
        void this.handleScanTimeout();
      }, timeoutMs);
    }

    await this.bleAdapter.startScan(
      options.serviceUuids ?? null,
      (raw: RawBleDeviceInput) => {
        const scooter = this.registry.toDiscoveredScooter(raw);
        this.discoveredMap.set(scooter.id, scooter);
        const sorted = sortDiscoveredScooters(
          Array.from(this.discoveredMap.values())
        );
        this.state = { ...this.state, discoveredDevices: sorted };
        for (const listener of this.discoveredListeners) {
          listener(sorted);
        }
        this.emitState(false);
      },
      (err) => {
        this.patchState({ status: 'error', lastError: err.message });
      }
    );
  }

  private async handleScanTimeout(): Promise<void> {
    this.scanTimer = null;
    if (this.state.status !== 'scanning') {
      return;
    }
    if (this.bleAdapter.isAvailable()) {
      try {
        await this.bleAdapter.stopScan();
      } catch {
        // Ignore stopScan failure when already stopped.
      }
    }
    if (this.state.status !== 'scanning') {
      return;
    }
    if (this.autoFallbackOnScanEmpty && this.discoveredMap.size === 0) {
      const reason = 'No BLE scooters found during scan';
      await this.activateGpsFallback(this.gpsOptions, reason, reason);
      return;
    }
    this.patchState({ status: 'disconnected' });
  }

  async stopScan(): Promise<void> {
    this.clearScanTimer();
    if (this.bleAdapter.isAvailable()) {
      try {
        await this.bleAdapter.stopScan();
      } catch {
        // Ignore stopScan failure when already stopped.
      }
    }
    if (this.state.status === 'scanning') {
      this.patchState({ status: 'disconnected' });
    }
  }

  /** Convenience helper that scans for durationMs and returns discovered scooters. */
  async scanForScooters(durationMs = 1500): Promise<DiscoveredScooter[]> {
    await this.startScan({ timeoutMs: 0 });
    await new Promise<void>((resolve) => {
      this.scanTimer = setTimeout(() => {
        resolve();
      }, durationMs);
    });
    await this.stopScan();
    return this.getState().discoveredDevices;
  }

  /** Connects to a BLE scooter by device ID or DiscoveredScooter descriptor. */
  async connectToScooter(
    target: string | DiscoveredScooter,
    options: { brandOverride?: ScooterBrandId } = {}
  ): Promise<void> {
    if (!this.bleAdapter.isAvailable()) {
      const err = new Error('BLE adapter is unavailable on this platform');
      this.patchState({ status: 'error', lastError: err.message });
      throw err;
    }

    this.manualDisconnect = false;
    this.clearReconnectTimer();
    this.clearSimulatorTimer();
    this.mockDriver = null;
    this.gpsDriver = null;
    await this.stopScan();
    await this.cleanupBleLink();

    const scooter: DiscoveredScooter =
      typeof target === 'string'
        ? (this.discoveredMap.get(target) ?? {
            id: target,
            name: null,
            rssi: null,
            serviceUuids: [],
            detectedBrand: options.brandOverride ?? 'ninebot',
            confidence: options.brandOverride ? 'high' : 'fallback',
          })
        : target;

    const chosenBrand = options.brandOverride ?? scooter.detectedBrand;
    const driver = this.registry.getDriver(chosenBrand);
    if (!driver) {
      const err = new Error(
        `No BLE protocol driver registered for brand '${chosenBrand}'`
      );
      this.patchState({
        status: 'error',
        activeDevice: scooter,
        activeBrand: chosenBrand,
        lastError: err.message,
      });
      throw err;
    }

    this.lastRequestedBrandOverride = options.brandOverride;
    this.activeDriver = driver;
    this.patchState({
      activeDevice: scooter,
      activeBrand: driver.brand,
      source: 'ble',
      reconnectAttempt: 0,
      lastError: null,
      backupFallbackReason: null,
    });

    await this.establishBleConnection(scooter, driver);
  }

  private async establishBleConnection(
    scooter: DiscoveredScooter,
    driver: ScooterProtocolDriver
  ): Promise<void> {
    this.patchState({ status: 'connecting', authPhase: 'none' });

    const device = await this.bleAdapter.connect(scooter.id);
    this.connectedBleDevice = device;
    await device.discoverAllServicesAndCharacteristics();

    const gatt = getDriverGattProfile(driver);
    if (driver instanceof NinebotBleDriver) {
      driver.reset();
    } else if ('reset' in driver && typeof driver.reset === 'function') {
      (driver as { reset: () => void }).reset();
    }

    if (
      driver instanceof NinebotBleDriver &&
      driver.capabilities.requiresEncryptionHandshake &&
      driver.encryptionSession
    ) {
      await this.performNinebotEncryption2Handshake(device, driver, gatt);
    }

    this.unsubscribeNotifications = device.subscribeNotifications(
      gatt.serviceUuid,
      gatt.txCharacteristicUuid,
      (chunk) => {
        void this.handleIncomingBleChunk(driver, chunk);
      },
      (err) => {
        this.patchState({ lastError: err.message });
      }
    );

    this.unsubscribeDisconnect = device.onDisconnected((err) => {
      void this.handleUnexpectedDisconnect(err);
    });

    this.patchState({
      status: 'connected',
      reconnectAttempt: 0,
      authPhase:
        driver instanceof NinebotBleDriver ? driver.authPhase : 'none',
      lastError: null,
    });

    this.startPollLoop(device, driver, gatt);
  }

  private async performNinebotEncryption2Handshake(
    device: BleConnectedDevice,
    driver: NinebotBleDriver,
    gatt: ReturnType<typeof getDriverGattProfile>
  ): Promise<void> {
    const session = driver.encryptionSession;
    if (!session) {
      return;
    }

    this.patchState({ status: 'authenticating', authPhase: 'PRE_COMM' });
    const stream = new NinebotStreamDecoder();
    let settled = false;
    let handshakeChain = Promise.resolve();
    let pendingAuthResolve: (() => void) | null = null;
    let pendingAuthReject: ((err: Error) => void) | null = null;

    const authPromise = new Promise<void>((resolve, reject) => {
      pendingAuthResolve = () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };
      pendingAuthReject = (err: Error) => {
        if (!settled) {
          settled = true;
          reject(err);
        }
      };
    });

    const unsubDisconnect = device.onDisconnected((err) => {
      pendingAuthReject?.(
        err ?? new Error('Disconnected during Ninebot Encryption2 handshake')
      );
    });

    const unsub = device.subscribeNotifications(
      gatt.serviceUuid,
      gatt.txCharacteristicUuid,
      (chunk) => {
        const frames = stream.push(chunk);
        for (const frame of frames) {
          handshakeChain = handshakeChain.then(async () => {
            if (settled) {
              return;
            }
            const step = await session.handleHandshakeFrame(frame);
            this.patchState({ authPhase: step.phase });
            if (step.nextFrame) {
              await device.writeCharacteristic(
                gatt.serviceUuid,
                gatt.rxCharacteristicUuid,
                step.nextFrame,
                gatt.writeWithoutResponse
              );
            }
            if (step.authenticated) {
              pendingAuthResolve?.();
            }
          }).catch((err: unknown) => {
            pendingAuthReject?.(
              err instanceof Error ? err : new Error(String(err))
            );
          });
        }
      },
      (err) => {
        pendingAuthReject?.(err);
      }
    );

    try {
      const initialFrame = session.beginHandshake();
      this.patchState({ authPhase: session.phase });
      await device.writeCharacteristic(
        gatt.serviceUuid,
        gatt.rxCharacteristicUuid,
        initialFrame,
        gatt.writeWithoutResponse
      );
      await authPromise;
    } finally {
      unsub();
      unsubDisconnect();
    }
  }

  private async handleIncomingBleChunk(
    driver: ScooterProtocolDriver,
    chunk: Uint8Array
  ): Promise<void> {
    try {
      const updated =
        driver instanceof NinebotBleDriver &&
        driver.capabilities.requiresEncryptionHandshake
          ? await driver.ingestBytesAsync(chunk, this.state.telemetry)
          : driver.ingestBytes(chunk, this.state.telemetry);

      if (updated !== null) {
        this.emitTelemetry(updated);
      }
    } catch (err) {
      this.patchState({
        lastError: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private startPollLoop(
    device: BleConnectedDevice,
    driver: ScooterProtocolDriver,
    gatt: ReturnType<typeof getDriverGattProfile>
  ): void {
    this.clearPollTimer();

    const runPoll = async () => {
      if (
        this.pollInFlight ||
        this.connectedBleDevice !== device ||
        this.state.status !== 'connected'
      ) {
        return;
      }
      this.pollInFlight = true;
      try {
        const requests =
          driver instanceof NinebotBleDriver &&
          driver.capabilities.requiresEncryptionHandshake
            ? await driver.buildPollRequestsAsync()
            : driver.buildPollRequests();

        for (const req of requests) {
          if (this.connectedBleDevice !== device) {
            break;
          }
          await device.writeCharacteristic(
            gatt.serviceUuid,
            gatt.rxCharacteristicUuid,
            req,
            gatt.writeWithoutResponse
          );
        }
      } catch (err) {
        this.patchState({
          lastError: err instanceof Error ? err.message : String(err),
        });
      } finally {
        this.pollInFlight = false;
      }
    };

    void runPoll();
    if (this.pollIntervalMs > 0) {
      this.pollTimer = setInterval(() => {
        void runPoll();
      }, this.pollIntervalMs);
    }
  }

  private async handleUnexpectedDisconnect(err: Error | null): Promise<void> {
    await this.cleanupBleLink();

    if (this.manualDisconnect) {
      this.patchState({ status: 'disconnected' });
      return;
    }

    const scooter = this.state.activeDevice;
    const driver = this.activeDriver;
    if (!scooter || !driver) {
      this.patchState({
        status: 'disconnected',
        lastError: err?.message ?? null,
      });
      return;
    }

    this.scheduleReconnect(scooter, driver, err?.message ?? 'BLE connection lost');
  }

  private scheduleReconnect(
    scooter: DiscoveredScooter,
    driver: ScooterProtocolDriver,
    reason: string
  ): void {
    const nextAttempt = this.state.reconnectAttempt + 1;
    if (nextAttempt > this.maxReconnectAttempts) {
      const exhaustedReason = `Reconnect exhausted after ${this.maxReconnectAttempts} attempts (${reason})`;
      this.patchState({
        status: 'error',
        lastError: exhaustedReason,
      });
      if (this.autoFallbackOnReconnectExhausted) {
        void this.activateGpsFallback(
          this.gpsOptions,
          exhaustedReason,
          exhaustedReason
        );
      }
      return;
    }

    const delayMs = computeBackoffDelayMs(
      nextAttempt,
      this.reconnectBaseDelayMs,
      this.reconnectMaxDelayMs
    );

    this.patchState({
      status: 'reconnecting',
      reconnectAttempt: nextAttempt,
      lastError: reason,
    });

    this.clearReconnectTimer();
    this.reconnectTimer = setTimeout(() => {
      void (async () => {
        if (this.manualDisconnect) {
          return;
        }
        try {
          await this.establishBleConnection(scooter, driver);
        } catch (err) {
          if (this.manualDisconnect) {
            return;
          }
          const msg = err instanceof Error ? err.message : String(err);
          const resolvedDriver =
            this.lastRequestedBrandOverride
              ? (this.registry.getDriver(this.lastRequestedBrandOverride) ??
                  driver)
              : driver;
          this.scheduleReconnect(scooter, resolvedDriver, msg);
        }
      })();
    }, delayMs);
  }

  /** Starts Ninebot binary-framed physics simulator mode. */
  async startSimulator(options: MockNinebotOptions = {}): Promise<void> {
    this.manualDisconnect = true;
    this.clearReconnectTimer();
    this.clearSimulatorTimer();
    await this.stopScan();
    await this.cleanupBleLink();
    this.gpsDriver = null;

    const mock = new MockNinebotDriver(options);
    this.mockDriver = mock;
    this.activeDriver = mock;
    this.manualDisconnect = false;

    this.patchState({
      status: 'connected',
      activeDevice: {
        id: 'simulator-ninebot',
        name: mock.displayName,
        rssi: -42,
        serviceUuids: [NINEBOT_NUS_SERVICE_UUID],
        detectedBrand: 'ninebot',
        confidence: 'high',
      },
      activeBrand: 'ninebot',
      source: 'simulator',
      authPhase: 'none',
      reconnectAttempt: 0,
      lastError: null,
      backupFallbackReason: null,
    });

    this.stepSimulator(0);
    if (this.simulatorStepMs > 0) {
      this.simulatorTimer = setInterval(() => {
        this.stepSimulator(this.simulatorStepMs);
      }, this.simulatorStepMs);
    }
  }

  /** Manually steps simulator physics and emits binary-decoded telemetry. */
  stepSimulator(dtMs = this.simulatorStepMs): ScooterTelemetry | null {
    if (!this.mockDriver) {
      return null;
    }
    const sample = this.mockDriver.tick(dtMs, this.state.telemetry);
    this.emitTelemetry(sample);
    return sample;
  }

  /** Starts universal GPS-only fallback mode. */
  async startGpsFallback(options: GpsFallbackOptions = {}): Promise<void> {
    await this.activateGpsFallback(options, null, null);
  }

  /**
   * Starts GPS backup mode with minSegmentMeters >= 3 when currently disconnected
   * or in an error state (no active BLE, simulator, or GPS session).
   */
  async ensureGpsBackupActive(
    options: GpsFallbackOptions = {}
  ): Promise<boolean> {
    if (
      this.state.status !== 'disconnected' &&
      this.state.status !== 'error'
    ) {
      return false;
    }
    await this.startGpsFallback({
      ...options,
      minSegmentMeters: options.minSegmentMeters ?? 3,
    });
    return true;
  }

  /**
   * Updates calibration or pack parameters on the active GpsFallbackDriver
   * and immediately emits the recalculated ScooterTelemetry snapshot.
   */
  updateGpsFallbackConfig(params: {
    packCapacityWh?: number;
    consumptionWhPerKm?: number;
    batteryPercent?: number;
    odometerKm?: number;
  }): ScooterTelemetry | null {
    if (!this.gpsDriver) {
      return null;
    }
    this.gpsDriver.updateConfig(params);
    const snapshot = this.gpsDriver.getSnapshot();
    this.emitTelemetry(snapshot);
    return snapshot;
  }

  private async activateGpsFallback(
    options: GpsFallbackOptions,
    backupFallbackReason: string | null,
    lastError: string | null
  ): Promise<void> {
    this.manualDisconnect = true;
    this.clearScanTimer();
    this.clearReconnectTimer();
    this.clearSimulatorTimer();
    if (this.bleAdapter.isAvailable() && this.state.status === 'scanning') {
      try {
        await this.bleAdapter.stopScan();
      } catch {
        // Ignore stopScan errors during fallback switch.
      }
    }
    await this.cleanupBleLink();
    this.mockDriver = null;

    const mergedOptions: GpsFallbackOptions = {
      ...this.gpsOptions,
      ...options,
    };
    const gps = new GpsFallbackDriver(mergedOptions);
    this.gpsDriver = gps;
    this.activeDriver = gps;
    this.manualDisconnect = false;

    this.patchState({
      status: 'connected',
      activeDevice: {
        id: 'gps-fallback',
        name: gps.displayName,
        rssi: null,
        serviceUuids: [],
        detectedBrand: 'gps-fallback',
        confidence: 'fallback',
      },
      activeBrand: 'gps-fallback',
      source: 'gps-fallback',
      authPhase: 'none',
      reconnectAttempt: 0,
      lastError,
      backupFallbackReason,
    });

    this.emitTelemetry(gps.getSnapshot());
  }

  /** Feeds a GPS location/speed sample into GPS fallback mode. */
  pushGpsSample(sample: GpsLocationSample): ScooterTelemetry {
    if (!this.gpsDriver) {
      throw new Error(
        'GPS fallback mode is not active; call startGpsFallback() first'
      );
    }
    const telemetry = this.gpsDriver.ingestLocationSample(sample);
    this.emitTelemetry(telemetry);
    return telemetry;
  }

  async disconnect(): Promise<void> {
    this.manualDisconnect = true;
    this.clearReconnectTimer();
    this.clearSimulatorTimer();
    await this.stopScan();
    await this.cleanupBleLink();
    this.activeDriver = null;
    this.mockDriver = null;
    this.gpsDriver = null;

    this.patchState({
      status: 'disconnected',
      activeDevice: null,
      activeBrand: null,
      source: null,
      authPhase: 'none',
      reconnectAttempt: 0,
      lastError: null,
      backupFallbackReason: null,
    });
  }

  async dispose(): Promise<void> {
    await this.disconnect();
    this.telemetryListeners.clear();
    this.statusListeners.clear();
    this.discoveredListeners.clear();
    this.stateListeners.clear();
    this.bleAdapter.destroy?.();
  }
}
