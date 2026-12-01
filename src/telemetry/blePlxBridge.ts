import type {
  BleError,
  BleManager,
  Characteristic,
  Device,
  Subscription,
} from 'react-native-ble-plx';
import type { BleWriteTransport } from './types';
import { fromBase64, toBase64 } from './protocols/binary';

export interface BleScanDevice {
  id: string;
  name: string | null;
  rssi: number | null;
  serviceUuids: string[];
}

export interface BleConnectedDevice extends BleWriteTransport {
  readonly id: string;
  readonly name: string | null;
  discoverAllServicesAndCharacteristics(): Promise<void>;
  subscribeNotifications(
    serviceUuid: string,
    characteristicUuid: string,
    onData: (chunk: Uint8Array) => void,
    onError?: (err: Error) => void
  ): () => void;
  onDisconnected(listener: (error: Error | null) => void): () => void;
  disconnect(): Promise<void>;
}

export interface BleCentralAdapter {
  isAvailable(): boolean;
  startScan(
    serviceUuids: string[] | null,
    onDevice: (device: BleScanDevice) => void,
    onError?: (err: Error) => void
  ): Promise<void>;
  stopScan(): Promise<void>;
  connect(deviceId: string): Promise<BleConnectedDevice>;
  destroy?(): void;
}

/** Structural subset of react-native-ble-plx module for optional lazy loading. */
export interface BlePlxModuleShape {
  BleManager: new () => BleManager;
}

function isReactNativeRuntime(): boolean {
  return (
    typeof navigator !== 'undefined' && navigator.product === 'ReactNative'
  );
}

/**
 * Dynamically attempts to load react-native-ble-plx only inside a React Native
 * runtime (or when explicitly injected), returning null cleanly on Node/Web.
 */
export function tryLoadBlePlxModule(): BlePlxModuleShape | null {
  if (!isReactNativeRuntime()) {
    return null;
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('react-native-ble-plx') as Partial<BlePlxModuleShape>;
    if (typeof mod?.BleManager === 'function') {
      return mod as BlePlxModuleShape;
    }
    return null;
  } catch {
    return null;
  }
}

export function isBlePlxAvailable(): boolean {
  return tryLoadBlePlxModule() !== null;
}

function toError(err: BleError | Error | unknown): Error {
  if (err instanceof Error) {
    return err;
  }
  return new Error(String(err));
}

/**
 * Wraps a connected react-native-ble-plx Device into BleWriteTransport + notifications.
 */
export class BlePlxDeviceTransport implements BleConnectedDevice {
  readonly id: string;
  readonly name: string | null;

  constructor(private readonly device: Device) {
    this.id = device.id;
    this.name = device.localName ?? device.name ?? null;
  }

  async discoverAllServicesAndCharacteristics(): Promise<void> {
    await this.device.discoverAllServicesAndCharacteristics();
  }

  async writeCharacteristic(
    serviceUuid: string,
    characteristicUuid: string,
    payload: Uint8Array,
    withoutResponse = false
  ): Promise<void> {
    const base64Payload = toBase64(payload);
    if (withoutResponse) {
      await this.device.writeCharacteristicWithoutResponseForService(
        serviceUuid,
        characteristicUuid,
        base64Payload
      );
      return;
    }
    await this.device.writeCharacteristicWithResponseForService(
      serviceUuid,
      characteristicUuid,
      base64Payload
    );
  }

  subscribeNotifications(
    serviceUuid: string,
    characteristicUuid: string,
    onData: (chunk: Uint8Array) => void,
    onError?: (err: Error) => void
  ): () => void {
    const subscription: Subscription =
      this.device.monitorCharacteristicForService(
        serviceUuid,
        characteristicUuid,
        (error: BleError | null, characteristic: Characteristic | null) => {
          if (error) {
            onError?.(toError(error));
            return;
          }
          if (characteristic?.value) {
            onData(fromBase64(characteristic.value));
          }
        }
      );
    return () => {
      subscription.remove();
    };
  }

  onDisconnected(listener: (error: Error | null) => void): () => void {
    const subscription: Subscription = this.device.onDisconnected(
      (error: BleError | null) => {
        listener(error ? toError(error) : null);
      }
    );
    return () => {
      subscription.remove();
    };
  }

  async disconnect(): Promise<void> {
    await this.device.cancelConnection();
  }
}

export interface BlePlxAdapterOptions {
  manager?: BleManager;
  moduleLoader?: () => BlePlxModuleShape | null;
  requestMtu?: number;
}

/**
 * Lazy react-native-ble-plx central adapter that degrades safely when native
 * BLE is absent (e.g., Node unit tests, Expo Go without dev client, or Web).
 */
export class BlePlxCentralAdapter implements BleCentralAdapter {
  private manager: BleManager | null;
  private readonly moduleLoader: () => BlePlxModuleShape | null;
  private readonly requestMtu: number | undefined;

  constructor(options: BlePlxAdapterOptions = {}) {
    this.manager = options.manager ?? null;
    this.moduleLoader = options.moduleLoader ?? tryLoadBlePlxModule;
    this.requestMtu = options.requestMtu;
  }

  private getOrCreateManager(): BleManager | null {
    if (this.manager) {
      return this.manager;
    }
    const mod = this.moduleLoader();
    if (!mod) {
      return null;
    }
    try {
      this.manager = new mod.BleManager();
      return this.manager;
    } catch {
      return null;
    }
  }

  isAvailable(): boolean {
    return this.manager !== null || this.moduleLoader() !== null;
  }

  async startScan(
    serviceUuids: string[] | null,
    onDevice: (device: BleScanDevice) => void,
    onError?: (err: Error) => void
  ): Promise<void> {
    const manager = this.getOrCreateManager();
    if (!manager) {
      throw new Error(
        'react-native-ble-plx native module is unavailable in this environment'
      );
    }

    await manager.startDeviceScan(
      serviceUuids,
      { allowDuplicates: true },
      (error: BleError | null, scannedDevice: Device | null) => {
        if (error) {
          onError?.(toError(error));
          return;
        }
        if (!scannedDevice) {
          return;
        }
        onDevice({
          id: scannedDevice.id,
          name: scannedDevice.localName ?? scannedDevice.name ?? null,
          rssi: scannedDevice.rssi ?? null,
          serviceUuids: scannedDevice.serviceUUIDs ?? [],
        });
      }
    );
  }

  async stopScan(): Promise<void> {
    if (!this.manager) {
      return;
    }
    await this.manager.stopDeviceScan();
  }

  async connect(deviceId: string): Promise<BleConnectedDevice> {
    const manager = this.getOrCreateManager();
    if (!manager) {
      throw new Error(
        'react-native-ble-plx native module is unavailable in this environment'
      );
    }
    const device = await manager.connectToDevice(
      deviceId,
      this.requestMtu ? { requestMTU: this.requestMtu } : undefined
    );
    return new BlePlxDeviceTransport(device);
  }

  destroy(): void {
    if (this.manager) {
      void this.manager.destroy();
      this.manager = null;
    }
  }
}

export function createBlePlxAdapter(
  options: BlePlxAdapterOptions = {}
): BlePlxCentralAdapter {
  return new BlePlxCentralAdapter(options);
}
