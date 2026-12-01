import type { ExpoConfig, ConfigContext } from 'expo/config';

export default ({ config }: ConfigContext): ExpoConfig => {
  const androidMapsKey = process.env.GOOGLE_MAPS_ANDROID_API_KEY ?? '';
  const iosMapsKey = process.env.GOOGLE_MAPS_IOS_API_KEY ?? '';
  const webBasePath = process.env.EXPO_PUBLIC_WEB_BASE_PATH?.trim() || undefined;

  return {
    ...config,
    name: 'ScooterMaps',
    slug: 'scootermaps',
    version: '0.1.0',
    orientation: 'portrait',
    scheme: 'scootermaps',
    icon: './assets/icon.png',
    userInterfaceStyle: 'automatic',
    newArchEnabled: true,
    splash: {
      image: './assets/splash-icon.png',
      resizeMode: 'contain',
      backgroundColor: '#070D19',
    },
    web: {
      favicon: './assets/favicon.png',
      bundler: 'metro',
    },
    experiments: webBasePath ? { baseUrl: webBasePath } : undefined,
    android: {
      package: 'com.scootermaps.app',
      versionCode: 1,
      adaptiveIcon: {
        foregroundImage: './assets/adaptive-icon.png',
        backgroundColor: '#070D19',
      },
      config: {
        googleMaps: {
          apiKey: androidMapsKey,
        },
      },
      permissions: [
        'ACCESS_FINE_LOCATION',
        'ACCESS_COARSE_LOCATION',
        'BLUETOOTH',
        'BLUETOOTH_ADMIN',
        'BLUETOOTH_SCAN',
        'BLUETOOTH_CONNECT',
        'FOREGROUND_SERVICE',
        'FOREGROUND_SERVICE_CONNECTED_DEVICE',
        'FOREGROUND_SERVICE_LOCATION',
        'WAKE_LOCK',
      ],
    },
    ios: {
      bundleIdentifier: 'com.scootermaps.app',
      buildNumber: '1',
      supportsTablet: false,
      config: {
        googleMapsApiKey: iosMapsKey,
      },
      infoPlist: {
        NSBluetoothAlwaysUsageDescription:
          'ScooterMaps connects over Bluetooth Low Energy to read live speed, odometer, and battery telemetry from your scooter.',
        NSBluetoothPeripheralUsageDescription:
          'ScooterMaps uses Bluetooth to read telemetry from supported electric scooters.',
        NSLocationWhenInUseUsageDescription:
          'ScooterMaps uses your location for turn-by-turn route navigation and GPS fallback speed/distance tracking.',
        UIBackgroundModes: ['bluetooth-central', 'location'],
      },
    },
    plugins: [
      [
        'react-native-ble-plx',
        {
          isBackgroundEnabled: true,
          modes: ['peripheral', 'central'],
          bluetoothAlwaysPermission:
            'Allow ScooterMaps to maintain Bluetooth telemetry while navigating.',
        },
      ],
      [
        'expo-location',
        {
          locationAlwaysAndWhenInUsePermission:
            'Allow ScooterMaps to track your route and GPS speed while riding.',
        },
      ],
      'expo-sqlite',
    ],
    extra: {
      hasRoutesApiKey: Boolean(process.env.EXPO_PUBLIC_GOOGLE_ROUTES_API_KEY),
    },
  };
};
