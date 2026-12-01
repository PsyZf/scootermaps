import { isNodeRuntime } from '../storage/sqliteAdapter';
import type { PermissionChecklistItem, PlatformKind } from './types';

export type PermissionChecklistId = PermissionChecklistItem['id'];
export type PermissionChecklistStatus = PermissionChecklistItem['status'];
export type PermissionStatusMap = Partial<Record<PermissionChecklistId, PermissionChecklistStatus>>;

export type AndroidRuntimePermission =
  | 'android.permission.BLUETOOTH_SCAN'
  | 'android.permission.BLUETOOTH_CONNECT'
  | 'android.permission.ACCESS_FINE_LOCATION'
  | 'android.permission.POST_NOTIFICATIONS';

export interface PermissionsAndroidAdapter {
  PERMISSIONS: {
    BLUETOOTH_SCAN: AndroidRuntimePermission;
    BLUETOOTH_CONNECT: AndroidRuntimePermission;
    ACCESS_FINE_LOCATION: AndroidRuntimePermission;
    POST_NOTIFICATIONS: AndroidRuntimePermission;
  };
  RESULTS: {
    GRANTED: string;
    DENIED: string;
    NEVER_ASK_AGAIN: string;
  };
  check(permission: AndroidRuntimePermission): Promise<boolean>;
  requestMultiple(
    permissions: AndroidRuntimePermission[]
  ): Promise<Partial<Record<AndroidRuntimePermission, string>>>;
}

export interface ExpoLocationPermissionAdapter {
  getForegroundPermissionsAsync(): Promise<{ status: string }>;
  requestForegroundPermissionsAsync(): Promise<{ status: string }>;
}

export interface BuildPermissionChecklistOptions {
  platform?: PlatformKind;
  androidApiLevel?: number;
  statuses?: PermissionStatusMap;
}

export interface RuntimePermissionOptions {
  platform?: PlatformKind;
  androidApiLevel?: number;
  permissionsAndroid?: PermissionsAndroidAdapter | null;
  expoLocation?: ExpoLocationPermissionAdapter | null;
  bluetoothStatus?: PermissionChecklistStatus;
  batteryOptimizationStatus?: PermissionChecklistStatus;
}

export interface PermissionChecklistResult {
  platform: PlatformKind;
  items: PermissionChecklistItem[];
  allRequiredGranted: boolean;
  missingRequiredIds: PermissionChecklistId[];
}

interface DetectedPlatformInfo {
  platform: PlatformKind;
  androidApiLevel?: number;
}

async function detectPlatformInfo(): Promise<DetectedPlatformInfo> {
  if (isNodeRuntime()) {
    return { platform: 'web' };
  }

  try {
    const rn = await import('react-native');
    const os = rn.Platform?.OS;
    if (os === 'android') {
      const rawVersion = rn.Platform.Version;
      const apiLevel =
        typeof rawVersion === 'number'
          ? rawVersion
          : Number.parseInt(String(rawVersion), 10);
      return {
        platform: 'android',
        androidApiLevel: Number.isFinite(apiLevel) ? apiLevel : undefined,
      };
    }
    if (os === 'ios') {
      return { platform: 'ios' };
    }
    return { platform: 'web' };
  } catch {
    return { platform: 'web' };
  }
}

async function loadPermissionsAndroid(): Promise<PermissionsAndroidAdapter | null> {
  if (isNodeRuntime()) {
    return null;
  }
  try {
    const rn = await import('react-native');
    return (rn.PermissionsAndroid as PermissionsAndroidAdapter | undefined) ?? null;
  } catch {
    return null;
  }
}

async function loadExpoLocation(): Promise<ExpoLocationPermissionAdapter | null> {
  if (isNodeRuntime()) {
    return null;
  }
  try {
    const location = await import('expo-location');
    if (
      typeof location.getForegroundPermissionsAsync === 'function' &&
      typeof location.requestForegroundPermissionsAsync === 'function'
    ) {
      return location;
    }
    return null;
  } catch {
    return null;
  }
}

function mapExpoLocationStatus(status: string | undefined): PermissionChecklistStatus {
  if (status === 'granted') {
    return 'granted';
  }
  if (status === 'denied') {
    return 'denied';
  }
  return 'undetermined';
}

function summarizeChecklist(
  platform: PlatformKind,
  items: PermissionChecklistItem[]
): PermissionChecklistResult {
  const missingRequiredIds = items
    .filter((item) => item.status === 'denied' || item.status === 'undetermined')
    .map((item) => item.id);

  return {
    platform,
    items,
    allRequiredGranted: missingRequiredIds.length === 0,
    missingRequiredIds,
  };
}

/**
 * Builds the platform-specific permission checklist for Android (12+ BLE, Fine Location,
 * Android 13+ POST_NOTIFICATIONS, and manual battery optimization check), iOS (Bluetooth
 * Always & Location When In Use), or Web.
 */
export function buildPermissionChecklist(
  platformOrOptions: PlatformKind | BuildPermissionChecklistOptions = {}
): PermissionChecklistItem[] {
  const options: BuildPermissionChecklistOptions =
    typeof platformOrOptions === 'string'
      ? { platform: platformOrOptions }
      : platformOrOptions;

  const platform: PlatformKind = options.platform ?? 'web';
  const statuses: PermissionStatusMap = options.statuses ?? {};

  if (platform === 'android') {
    const isAndroid12Plus =
      options.androidApiLevel === undefined || options.androidApiLevel >= 31;
    const isAndroid13Plus =
      options.androidApiLevel === undefined || options.androidApiLevel >= 33;

    return [
      {
        id: 'bluetooth-scan',
        label: 'Bluetooth Scan (BLUETOOTH_SCAN)',
        requiredOn: ['android'],
        status: statuses['bluetooth-scan'] ?? (isAndroid12Plus ? 'undetermined' : 'granted'),
        rationale:
          'Required on Android 12+ (API 31+) to scan for nearby Ninebot, Xiaomi, VESC, and Apollo scooters over Bluetooth Low Energy.',
      },
      {
        id: 'bluetooth-connect',
        label: 'Bluetooth Connect (BLUETOOTH_CONNECT)',
        requiredOn: ['android', 'ios'],
        status:
          statuses['bluetooth-connect'] ?? (isAndroid12Plus ? 'undetermined' : 'granted'),
        rationale:
          'Required on Android 12+ (API 31+) to connect to your scooter GATT service and sustain connected-device foreground telemetry.',
      },
      {
        id: 'fine-location',
        label: 'Precise Location (ACCESS_FINE_LOCATION)',
        requiredOn: ['android', 'ios'],
        status: statuses['fine-location'] ?? 'undetermined',
        rationale:
          'Required for turn-by-turn navigation, ride track recording, GPS fallback speed/distance tracking, and BLE discovery on Android 11 and below.',
      },
      {
        id: 'notifications',
        label: 'Ride Notifications (POST_NOTIFICATIONS)',
        requiredOn: ['android'],
        status: statuses.notifications ?? (isAndroid13Plus ? 'undetermined' : 'granted'),
        rationale:
          'Required on Android 13+ (API 33+) to keep the active ride foreground service notification visible.',
      },
      {
        id: 'battery-optimization',
        label: 'Unrestricted Battery Usage',
        requiredOn: ['android'],
        status: statuses['battery-optimization'] ?? 'manual-check',
        rationale:
          'Recommended manual check: exclude ScooterMaps from Android battery optimization so OEM Doze policies do not pause BLE telemetry or GPS logging.',
      },
    ];
  }

  if (platform === 'ios') {
    return [
      {
        id: 'bluetooth-connect',
        label: 'Bluetooth Always',
        requiredOn: ['android', 'ios'],
        status: statuses['bluetooth-connect'] ?? 'undetermined',
        rationale:
          'Uses NSBluetoothAlwaysUsageDescription so ScooterMaps can read live scooter telemetry in the foreground and during background navigation.',
      },
      {
        id: 'fine-location',
        label: 'Location When In Use',
        requiredOn: ['android', 'ios'],
        status: statuses['fine-location'] ?? 'undetermined',
        rationale:
          'Uses NSLocationWhenInUseUsageDescription for live map position, turn-by-turn route guidance, and GPS fallback speed/distance tracking.',
      },
    ];
  }

  return [
    {
      id: 'fine-location',
      label: 'Browser Location',
      requiredOn: ['web'],
      status: statuses['fine-location'] ?? 'undetermined',
      rationale:
        'Used on web for map centering and GPS fallback distance tracking when Bluetooth hardware is unavailable.',
    },
  ];
}

async function evaluateRidePermissions(
  mode: 'check' | 'request',
  options: RuntimePermissionOptions = {}
): Promise<PermissionChecklistResult> {
  const detected =
    options.platform !== undefined
      ? { platform: options.platform, androidApiLevel: options.androidApiLevel }
      : await detectPlatformInfo();

  const platform = detected.platform;
  const androidApiLevel = options.androidApiLevel ?? detected.androidApiLevel ?? 33;
  const statuses: PermissionStatusMap = {};

  if (options.bluetoothStatus !== undefined) {
    statuses['bluetooth-connect'] = options.bluetoothStatus;
    if (platform === 'android') {
      statuses['bluetooth-scan'] = options.bluetoothStatus;
    }
  }
  if (options.batteryOptimizationStatus !== undefined) {
    statuses['battery-optimization'] = options.batteryOptimizationStatus;
  }

  const expoLocation =
    options.expoLocation !== undefined ? options.expoLocation : await loadExpoLocation();

  if (platform === 'android') {
    const permissionsAndroid =
      options.permissionsAndroid !== undefined
        ? options.permissionsAndroid
        : await loadPermissionsAndroid();

    const shouldUseExpoForLocation = options.expoLocation !== undefined || !permissionsAndroid;

    if (permissionsAndroid) {
      const requestedPairs: Array<{
        id: PermissionChecklistId;
        permission: AndroidRuntimePermission;
      }> = [];

      if (androidApiLevel >= 31) {
        requestedPairs.push(
          { id: 'bluetooth-scan', permission: permissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN },
          {
            id: 'bluetooth-connect',
            permission: permissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT,
          }
        );
      }
      if (!shouldUseExpoForLocation) {
        requestedPairs.push({
          id: 'fine-location',
          permission: permissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION,
        });
      }
      if (androidApiLevel >= 33) {
        requestedPairs.push({
          id: 'notifications',
          permission: permissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS,
        });
      }

      try {
        if (mode === 'check') {
          for (const pair of requestedPairs) {
            const granted = await permissionsAndroid.check(pair.permission);
            statuses[pair.id] = granted ? 'granted' : 'undetermined';
          }
        } else if (requestedPairs.length > 0) {
          const results = await permissionsAndroid.requestMultiple(
            requestedPairs.map((pair) => pair.permission)
          );
          for (const pair of requestedPairs) {
            const rawResult = results[pair.permission];
            statuses[pair.id] =
              rawResult === permissionsAndroid.RESULTS.GRANTED ? 'granted' : 'denied';
          }
        }
      } catch {
        // Leave undetermined on native failure so callers can surface manual fallback
      }
    }

    if (shouldUseExpoForLocation && expoLocation) {
      try {
        const response =
          mode === 'check'
            ? await expoLocation.getForegroundPermissionsAsync()
            : await expoLocation.requestForegroundPermissionsAsync();
        statuses['fine-location'] = mapExpoLocationStatus(response.status);
      } catch {
        // Keep default undetermined status
      }
    }
  } else if (expoLocation) {
    try {
      const response =
        mode === 'check'
          ? await expoLocation.getForegroundPermissionsAsync()
          : await expoLocation.requestForegroundPermissionsAsync();
      statuses['fine-location'] = mapExpoLocationStatus(response.status);
    } catch {
      // Keep default undetermined status
    }
  }

  const items = buildPermissionChecklist({
    platform,
    androidApiLevel,
    statuses,
  });
  return summarizeChecklist(platform, items);
}

/**
 * Checks current ride permission status lazily without triggering native crashes in Node/web.
 */
export async function checkRidePermissions(
  options: RuntimePermissionOptions = {}
): Promise<PermissionChecklistResult> {
  return evaluateRidePermissions('check', options);
}

/**
 * Requests required runtime permissions for BLE scooter telemetry, fine location, and
 * notifications using React Native PermissionsAndroid and expo-location lazily.
 */
export async function requestRidePermissions(
  options: RuntimePermissionOptions = {}
): Promise<PermissionChecklistResult> {
  return evaluateRidePermissions('request', options);
}
