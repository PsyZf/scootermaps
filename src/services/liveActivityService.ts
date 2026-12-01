import { isNodeRuntime } from '../storage/sqliteAdapter';
import type { UserPreferences } from '../storage/types';
import type { ScooterBrandId, ScooterTelemetry } from '../telemetry/types';
import type { LiveActivitySnapshot } from './types';

const KM_TO_MI = 1 / 1.609344;

export interface BuildLiveActivitySnapshotInput {
  isActive: boolean;
  telemetry: Pick<
    ScooterTelemetry,
    'brand' | 'speedKmh' | 'odometerKm' | 'batteryPercent' | 'timestampMs'
  > | null;
  distanceUnit: UserPreferences['distanceUnit'];
  brand?: ScooterBrandId;
  nextTurnText?: string | null;
  etaSeconds?: number | null;
  etaText?: string | null;
  updatedAtMs?: number;
}

export interface LiveActivityBridge {
  start(snapshot: LiveActivitySnapshot): Promise<void>;
  update(snapshot: LiveActivitySnapshot): Promise<void>;
  stop(): Promise<void>;
}

interface NativeLiveActivityModule {
  startActivity?: (snapshot: LiveActivitySnapshot) => Promise<void>;
  updateActivity?: (snapshot: LiveActivitySnapshot) => Promise<void>;
  endActivity?: () => Promise<void>;
  startOngoingNotification?: (snapshot: LiveActivitySnapshot) => Promise<void>;
  updateOngoingNotification?: (snapshot: LiveActivitySnapshot) => Promise<void>;
  stopOngoingNotification?: () => Promise<void>;
}

function formatDistanceValue(kmValue: number, unit: UserPreferences['distanceUnit']): number {
  const safeKm = Number.isFinite(kmValue) ? Math.max(0, kmValue) : 0;
  return unit === 'mi' ? safeKm * KM_TO_MI : safeKm;
}

export function formatEtaText(etaSeconds: number | null | undefined): string | null {
  if (etaSeconds === null || etaSeconds === undefined || !Number.isFinite(etaSeconds)) {
    return null;
  }
  const safeSeconds = Math.max(0, Math.round(etaSeconds));
  if (safeSeconds === 0) {
    return 'Arriving';
  }
  if (safeSeconds < 60) {
    return '< 1 min';
  }
  const totalMinutes = Math.round(safeSeconds / 60);
  if (totalMinutes < 60) {
    return `${totalMinutes} min`;
  }
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes === 0 ? `${hours}h` : `${hours}h ${minutes}m`;
}

function normalizeText(value: string | null | undefined): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Formats live telemetry and navigation metadata into a platform-agnostic
 * LiveActivitySnapshot consumed by iOS ActivityKit or Android ongoing notifications.
 */
export function buildLiveActivitySnapshot(
  input: BuildLiveActivitySnapshotInput
): LiveActivitySnapshot {
  const speedKmh = input.telemetry ? input.telemetry.speedKmh : 0;
  const odometerKm = input.telemetry ? input.telemetry.odometerKm : 0;

  const convertedSpeed = formatDistanceValue(speedKmh, input.distanceUnit);
  const convertedOdometer = formatDistanceValue(odometerKm, input.distanceUnit);

  const speedUnitLabel = input.distanceUnit === 'mi' ? 'mph' : 'km/h';
  const odometerUnitLabel = input.distanceUnit === 'mi' ? 'mi' : 'km';

  const rawBattery = input.telemetry?.batteryPercent;
  const batteryPercent =
    rawBattery !== null && rawBattery !== undefined && Number.isFinite(rawBattery)
      ? Math.max(0, Math.min(100, Math.round(rawBattery)))
      : null;

  const etaText = normalizeText(input.etaText) ?? formatEtaText(input.etaSeconds);

  return {
    isActive: input.isActive,
    brand: input.telemetry?.brand ?? input.brand ?? 'gps-fallback',
    speedDisplay: `${convertedSpeed.toFixed(1)} ${speedUnitLabel}`,
    batteryPercent,
    odometerDisplay: `${convertedOdometer.toFixed(1)} ${odometerUnitLabel}`,
    nextTurnText: normalizeText(input.nextTurnText),
    etaText,
    updatedAtMs: input.updatedAtMs ?? input.telemetry?.timestampMs ?? Date.now(),
  };
}

/**
 * In-memory/no-op bridge used in Node tests, web, and Expo Go before custom native
 * ActivityKit / Android ongoing notification modules are linked.
 */
export class NoopLiveActivityBridge implements LiveActivityBridge {
  private lastSnapshot: LiveActivitySnapshot | null = null;
  private active = false;

  getLastSnapshot(): LiveActivitySnapshot | null {
    return this.lastSnapshot ? { ...this.lastSnapshot } : null;
  }

  isRunning(): boolean {
    return this.active;
  }

  async start(snapshot: LiveActivitySnapshot): Promise<void> {
    this.active = true;
    this.lastSnapshot = { ...snapshot };
  }

  async update(snapshot: LiveActivitySnapshot): Promise<void> {
    this.lastSnapshot = { ...snapshot };
  }

  async stop(): Promise<void> {
    this.active = false;
    if (this.lastSnapshot) {
      this.lastSnapshot = {
        ...this.lastSnapshot,
        isActive: false,
      };
    }
  }
}

/**
 * Lazy native bridge targeting a future custom Expo/RN native module (`ScooterMapsLiveActivity`)
 * for iOS ActivityKit Live Activities and Android foreground service ongoing notifications,
 * gracefully falling back to no-op behavior when unlinked.
 */
export class NativeLiveActivityBridge implements LiveActivityBridge {
  private readonly fallback = new NoopLiveActivityBridge();

  private async resolveNativeModule(): Promise<{
    platform: 'ios' | 'android' | 'other';
    nativeMod: NativeLiveActivityModule | null;
  }> {
    if (isNodeRuntime()) {
      return { platform: 'other', nativeMod: null };
    }
    try {
      const rn = await import('react-native');
      const os = rn.Platform?.OS;
      const platform = os === 'ios' ? 'ios' : os === 'android' ? 'android' : 'other';
      const modules = rn.NativeModules as
        | Record<string, NativeLiveActivityModule | undefined>
        | undefined;
      return {
        platform,
        nativeMod: modules?.ScooterMapsLiveActivity ?? null,
      };
    } catch {
      return { platform: 'other', nativeMod: null };
    }
  }

  async start(snapshot: LiveActivitySnapshot): Promise<void> {
    await this.fallback.start(snapshot);
    const { platform, nativeMod } = await this.resolveNativeModule();
    if (!nativeMod) {
      return;
    }
    try {
      if (platform === 'ios' && nativeMod.startActivity) {
        await nativeMod.startActivity(snapshot);
      } else if (platform === 'android' && nativeMod.startOngoingNotification) {
        await nativeMod.startOngoingNotification(snapshot);
      }
    } catch {
      // Native bridge failures should never interrupt ride navigation
    }
  }

  async update(snapshot: LiveActivitySnapshot): Promise<void> {
    await this.fallback.update(snapshot);
    const { platform, nativeMod } = await this.resolveNativeModule();
    if (!nativeMod) {
      return;
    }
    try {
      if (platform === 'ios' && nativeMod.updateActivity) {
        await nativeMod.updateActivity(snapshot);
      } else if (platform === 'android' && nativeMod.updateOngoingNotification) {
        await nativeMod.updateOngoingNotification(snapshot);
      }
    } catch {
      // Ignore bridge errors to keep telemetry updates resilient
    }
  }

  async stop(): Promise<void> {
    await this.fallback.stop();
    const { platform, nativeMod } = await this.resolveNativeModule();
    if (!nativeMod) {
      return;
    }
    try {
      if (platform === 'ios' && nativeMod.endActivity) {
        await nativeMod.endActivity();
      } else if (platform === 'android' && nativeMod.stopOngoingNotification) {
        await nativeMod.stopOngoingNotification();
      }
    } catch {
      // Ignore bridge errors on cleanup
    }
  }

  getLastSnapshot(): LiveActivitySnapshot | null {
    return this.fallback.getLastSnapshot();
  }
}

export class LiveActivityController {
  private readonly bridge: LiveActivityBridge;
  private started = false;
  private lastSnapshot: LiveActivitySnapshot | null = null;

  constructor(bridge: LiveActivityBridge = createLiveActivityBridge()) {
    this.bridge = bridge;
  }

  async publish(input: BuildLiveActivitySnapshotInput): Promise<LiveActivitySnapshot> {
    const snapshot = buildLiveActivitySnapshot(input);
    this.lastSnapshot = snapshot;

    if (!snapshot.isActive) {
      if (this.started) {
        this.started = false;
        await this.bridge.stop();
      }
      return snapshot;
    }

    if (!this.started) {
      this.started = true;
      await this.bridge.start(snapshot);
    } else {
      await this.bridge.update(snapshot);
    }

    return snapshot;
  }

  async stop(): Promise<void> {
    this.started = false;
    if (this.lastSnapshot) {
      this.lastSnapshot = { ...this.lastSnapshot, isActive: false };
    }
    await this.bridge.stop();
  }

  getLastSnapshot(): LiveActivitySnapshot | null {
    return this.lastSnapshot ? { ...this.lastSnapshot } : null;
  }
}

export function createLiveActivityBridge(): LiveActivityBridge {
  return isNodeRuntime() ? new NoopLiveActivityBridge() : new NativeLiveActivityBridge();
}
