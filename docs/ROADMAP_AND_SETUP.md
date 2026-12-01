# ScooterMaps — Roadmap & Setup Guide

ScooterMaps is an Expo / React Native scooter navigation and telemetry companion designed for Ninebot, Xiaomi, VESC, and Apollo electric scooters, with automatic GPS fallback and an offline/simulator workflow.

---

## 1. Google Cloud & `.env` Configuration

ScooterMaps uses three Google Cloud APIs (configured via `.env` and read in `app.config.ts`):

1. **Maps SDK for Android** — renders the native Google Map on Android.
2. **Maps SDK for iOS** — renders the native Google Map on iOS.
3. **Routes API** (modern Routes v2) — computes bicycle/two-wheeler routes and step-by-step maneuvers (not the legacy Directions API).

### Step 1: Create `.env`

Copy `.env.example` to `.env` in the repository root (`.env` is gitignored):

```bash
cp .env.example .env
```

`.env.example` defines:

```ini
EXPO_PUBLIC_GOOGLE_ROUTES_API_KEY=
GOOGLE_MAPS_ANDROID_API_KEY=
GOOGLE_MAPS_IOS_API_KEY=
# Optional Waze-style low-bandwidth community rider endpoint (demo riders used if unset)
EXPO_PUBLIC_LIVE_RIDERS_URL=
```

### Step 2: Enable APIs in Google Cloud Console

In your Google Cloud project, navigate to **APIs & Services → Library** and enable:
- **Maps SDK for Android**
- **Maps SDK for iOS**
- **Routes API**

### Step 3: Restrict Each API Key

Create separate restricted keys under **APIs & Services → Credentials**:

1. **`GOOGLE_MAPS_ANDROID_API_KEY`**
   - **Application restriction:** Android apps
   - **Package name:** `com.scootermaps.app` (matches `android.package` in `app.config.ts`)
   - **SHA-1 certificate fingerprint:** Add your debug and release keystore SHA-1 fingerprints:
     - Local Gradle signing report (after prebuild):
       ```bash
       cd android && ./gradlew signingReport
       ```
     - Or from a debug keystore via `keytool`:
       ```bash
       keytool -list -v -keystore android/app/debug.keystore -alias androiddebugkey -storepass android -keypass android
       ```
     - Or from EAS credentials (`eas credentials`) when using EAS Build.
   - **API restriction:** Restrict key → **Maps SDK for Android**.

2. **`GOOGLE_MAPS_IOS_API_KEY`**
   - **Application restriction:** iOS apps
   - **Bundle ID:** `com.scootermaps.app` (matches `ios.bundleIdentifier` in `app.config.ts`)
   - **API restriction:** Restrict key → **Maps SDK for iOS**.

3. **`EXPO_PUBLIC_GOOGLE_ROUTES_API_KEY`**
   - **API restriction:** Restrict key → **Routes API** only.
   - **Security note:** Because `EXPO_PUBLIC_*` variables are bundled into client JavaScript, apply strict API restrictions and daily quota limits on this key (or proxy Routes API requests through your own backend for production distribution).

> **Note:** `GOOGLE_MAPS_ANDROID_API_KEY` and `GOOGLE_MAPS_IOS_API_KEY` are injected into native manifests/plists by the `react-native-maps` config plugin during `npx expo prebuild` / EAS Build. Whenever you change those keys, re-run prebuild or rebuild the native binary.

---

## 2. Running Typechecks and Tests Locally

All storage, GPX export, permission checklist, foreground ride session recording, and Live Activity snapshot modules run cleanly in pure Node.js without needing a simulator or native runtime.

```bash
# Strict TypeScript verification (strict: true, noUncheckedIndexedAccess: true)
npm run typecheck

# Run all Node test suites via tsx
npm test

# Run storage & platform unit tests specifically
npx tsx --test tests/storageAndPlatform.test.ts
```

---

## 3. Generating Native Builds

Because ScooterMaps uses `react-native-ble-plx`, `react-native-maps` with native Google Maps keys, and `expo-sqlite`, **Expo Go is not sufficient for full BLE scooter telemetry or custom Maps SDK keys**. Use an Expo Development Build (`expo-dev-client` / `expo run:*`) or EAS Build.

### Option A: Local Prebuild & Native Build

1. **Generate native projects** from `app.config.ts`:
   ```bash
   npx expo prebuild --clean
   ```
   This applies the configured permissions and plugins (`react-native-maps`, `react-native-ble-plx`, `expo-location`, `expo-sqlite`), including:
   - Android permissions: `ACCESS_FINE_LOCATION`, `ACCESS_COARSE_LOCATION`, `BLUETOOTH_SCAN`, `BLUETOOTH_CONNECT`, `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_CONNECTED_DEVICE`, `FOREGROUND_SERVICE_LOCATION`, `WAKE_LOCK`.
   - iOS `Info.plist` keys: `NSBluetoothAlwaysUsageDescription`, `NSBluetoothPeripheralUsageDescription`, `NSLocationWhenInUseUsageDescription`, `UIBackgroundModes` (`bluetooth-central`, `location`).

2. **Local Android build (Windows / macOS / Linux):**
   - Requirements: **JDK 17**, **Android SDK** (Platform SDK, Build-Tools, Platform-Tools `adb`), and `ANDROID_HOME` configured in your environment.
   - Connect an Android device (USB debugging enabled) or start an emulator, then run:
     ```bash
     npx expo run:android
     ```

3. **Local iOS build (macOS only):**
   - Requirements: **Xcode**, **CocoaPods**, and an Apple Developer account for physical device BLE testing.
   - Run:
     ```bash
     npx expo run:ios --device
     ```

### Option B: Cloud Native Builds with EAS Build

If you prefer not to manage local Android SDK / Xcode toolchains:

```bash
# Install and authenticate EAS CLI
npm install -g eas-cli
eas login

# Build a development client for Android or iOS
eas build --profile development --platform android
eas build --profile development --platform ios
```

Once installed on your device, start Metro with `npx expo start --dev-client`.

---

## 4. Testing: Mock Ninebot Simulator vs. Physical Ninebot Scooters

ScooterMaps models telemetry through `ScooterTelemetry` (`source: 'simulator' | 'ble' | 'gps-fallback'`) so you can test the entire app pipeline before pairing physical hardware.

| Aspect | Mock Ninebot Simulator (`source: 'simulator'`) | Physical Ninebot Scooter (`source: 'ble'`) | GPS Fallback (`source: 'gps-fallback'`) |
| --- | --- | --- | --- |
| **Hardware required** | None (runs in Node tests, Web, Emulator, or Dev Client) | Physical Ninebot scooter (BLE UART) + native Android/iOS device | Phone GPS only (no scooter BLE required) |
| **Runtime permissions** | None required for telemetry frames | Android 12+ `BLUETOOTH_SCAN`, `BLUETOOTH_CONNECT`, `ACCESS_FINE_LOCATION`, `POST_NOTIFICATIONS` + battery optimization check; iOS Bluetooth Always + Location When In Use | Fine Location (`ACCESS_FINE_LOCATION` / Location When In Use) |
| **Auth / encryption** | Simulated session without hardware pairing | Ninebot handshake phases (`PRE_COMM` → `SET_PWD` → `AUTH` → `authenticated`) with read-only telemetry polling | Not applicable |
| **Battery & range** | Synthetic SOC / voltage / range values | Live BMS SOC %, voltage, temperature, odometer, and trip distance | Estimated from `gpsBatteryCapacityWh` & `gpsConsumptionWhPerKm` preferences |
| **Best used for** | UI HUD testing, range warnings, ride recorder, GPX export, Live Activity formatting | End-to-end BLE GATT discovery, handshake reliability, real-world ride logging | Unsupported scooters or rides when BLE disconnects mid-trip |

### Android 12+ & OEM Battery Tips for Physical Rides
- On **Android 12+ (API 31+)**, `BLUETOOTH_SCAN` and `BLUETOOTH_CONNECT` must be granted at runtime via `requestRidePermissions()`.
- On **Android 13+ (API 33+)**, `POST_NOTIFICATIONS` is required so Android can show the foreground service notification during rides.
- Many Android OEMs (Xiaomi, Samsung, OnePlus, Huawei) aggressively suspend background BLE/GPS apps. Use the checklist's **Unrestricted Battery Usage** (`battery-optimization` `manual-check`) item to guide riders to disable battery optimization for ScooterMaps.

---

## 5. GPS Backup Odometer Mode & Offline Hub

### GPS Backup Odometer Mode

When a scooter lacks BLE telemetry or disconnects mid-ride, `GpsFallbackDriver` (`source: 'gps-fallback'`) tracks speed and distance via Haversine GPS steps and persists rider-calibrated defaults in `PreferencesStore` (`src/storage/preferencesStore.ts`):

- **`autoEnableGpsBackup`** (default `true`): automatically enables GPS backup telemetry when no BLE scooter is actively connected.
- **`gpsBackupOdometerKm`** (default `0`, sanitized `>= 0`): persists cumulative GPS-recorded distance across app restarts so riders maintain an accurate odometer even without BMS/ESC BLE reporting.
- **Battery Calibration (`gpsBackupBatteryPercent`, default `100`, clamped `0–100`)**: lets riders enter their current pack charge % before riding; combined with `gpsBatteryCapacityWh` (default `551` Wh) and `gpsConsumptionWhPerKm` (default `16` Wh/km), ScooterMaps estimates remaining range and feeds `RangeAssessment` (`warnOnTightRange`, `rangeReserveMarginKm`).

### Offline Hub (`OfflineRoutesStore`)

`OfflineRoutesStore` (`src/storage/offlineRoutesStore.ts`) backs offline navigation in SQLite (`offline_routes` and `offline_waypoints` tables) with automatic in-memory fallback:

- **Cached & Favorited Routes (`OfflineSavedRoute`)**: `saveRoute(route, options)` deduplicates repeated routes matching the same destination label and coordinates, preserves all favorited routes (`toggleFavorite`), and keeps up to `maxAutoCached` (default `10`) recent non-favorite cached routes so previously fetched Google Routes v2 paths remain usable offline.
- **Offline Waypoints & Compass Bearing (`OfflineWaypoint` / `OfflineBearingInfo`)**: `saveWaypoint`, `listWaypoints`, and `deleteWaypoint` manage saved coordinate pins (`latitude`, `longitude`, `label`) for offline point-to-point guidance using bearing degrees (`bearingDegrees`), cardinal direction (`N`–`NW`), distance in meters, and estimated travel minutes (`estimatedMinutesAt18Kmh`).
- **BLE Troubleshooting Checklist**:
  1. Confirm the scooter is powered on, within Bluetooth range, and not already paired to the manufacturer's official app.
  2. Verify native build context: physical BLE requires `npx expo run:android` / `npx expo run:ios` or an EAS Dev Client (not Expo Go).
  3. Re-check runtime permissions via `checkRidePermissions()` / `requestRidePermissions()`: Android 12+ requires `BLUETOOTH_SCAN` and `BLUETOOTH_CONNECT`, Android 13+ requires `POST_NOTIFICATIONS`, and both platforms require location permission (`ACCESS_FINE_LOCATION` / `NSLocationWhenInUseUsageDescription`).
  4. On Android, complete the `battery-optimization` (`manual-check`) step so OEM Doze settings do not throttle BLE notifications or GPS logging.
  5. If pairing still fails (e.g., proprietary locked firmware), keep `autoEnableGpsBackup: true` to ride with GPS Backup Odometer Mode or switch to `MockNinebotDriver` for UI testing.

---

## 6. Companion Website (`website/`)

The `website/` directory provides a standalone, **zero-external-dependency static companion site** designed to run directly from static hosting or locally offline in any modern browser:

- **Offline Client-Side GPX Viewer**: parses GPX 1.1 files exported by `exportRideToGpx()` entirely on the client (no backend or third-party upload) to inspect track geometry, timestamps, elevation, and speed extensions (`scootermaps:speedKmh` / `scootermaps:speedMs`).
- **GPS Backup Range Calculator**: mirrors the app's Wh/km and battery calibration formula (`gpsBatteryCapacityWh`, `gpsConsumptionWhPerKm`, `gpsBackupBatteryPercent`) so riders can plan trip margins on desktop before heading out.
- **Compatibility Matrix**: documents protocol capabilities (`DriverCapabilities`) across Ninebot (encrypted handshake), Xiaomi, VESC, Apollo, and universal GPS Backup Mode.

---

## 7. Low-Bandwidth Live Riders (Waze-Style Community Layer)

`LiveRidersClient` (`src/community/liveRidersService.ts`) provides an optional, battery- and bandwidth-friendly nearby rider layer with strict privacy and rate-limiting guards:

- **Minimum `>= 30s` Polling (Default `45s`)**: `clampLiveRidersPollSeconds()` enforces `MIN_LIVE_RIDERS_POLL_SECONDS = 30` and defaults to `45s` (`DEFAULT_LIVE_RIDERS_POLL_SECONDS = 45`). Repeated `fetchNearbyRiders()` calls within the active interval return pruned cached riders (`fromCache: true`) without issuing extra network requests.
- **3-Decimal Coordinate Quantization (~110m Privacy Grid)**: `quantizeCoordinate(coord, 3)` snaps both `GET /v1/riders` lookup queries and opt-in `POST /v1/riders/heartbeat` broadcasts to 3 decimal places (~110m grid) to protect exact home/driveway coordinates and maximize backend spatial cache hits.
- **180s TTL Pruning & 20-Rider Cap**: `pruneStaleRiders()` drops rider markers older than `180_000` ms (`DEFAULT_RIDER_TTL_MS`), and `capNearbyRiders()` sorts markers nearest-first within `5` km (`DEFAULT_RADIUS_KM`) and caps results at `20` markers (`DEFAULT_MAX_VISIBLE_RIDERS`).
- **Optional Remote Backend vs. Built-In Demo Riders**: Set `EXPO_PUBLIC_LIVE_RIDERS_URL` in `.env` to connect to a compatible community backend (`/v1/riders` and `/v1/riders/heartbeat`). When unset (or when `fetch` is unavailable), `createDemoNearbyRiders()` generates 4 slow-drifting demo scooter riders around the quantized origin (`isDemo: true`) with zero network traffic.
- **User Preferences (`PreferencesStore`)**:
  - `showLiveRiders` (`boolean`, default `true`) — toggles nearby rider markers on the map.
  - `shareLiveLocation` (`boolean`, default `false`) — opt-in flag to send coarse quantized heartbeats (`sendHeartbeat()`).
  - `liveRidersPollSeconds` (integer clamped `>= 30`, default `45`) — controls fetch and heartbeat cadence.

---

## 8. Implementation Roadmap Status (Phases 1–7)

| Phase | Scope | Key Area | Status |
| --- | --- | --- | --- |
| **Phase 1** | Telemetry types, multi-brand BLE protocol drivers (Ninebot, Xiaomi, VESC, Apollo), GPS fallback, and Mock Ninebot Simulator | `src/telemetry/` | **Implemented & unit-tested** (`tests/telemetry.test.ts`) |
| **Phase 2** | Google Routes API integration, offline fallback routing, range margin assessment, and draggable HUD + app screens | `src/maps/`, `src/components/`, `src/screens/`, `App.tsx` | **Implemented & unit-tested** (`tests/mapsAndHud.test.ts`) |
| **Phase 3** | Ride persistence (`RideRepository` with SQLite + in-memory fallback), key-value `PreferencesStore` (including GPS backup & live-rider preferences), `OfflineRoutesStore` (cached routes & waypoints), and GPX 1.1 exporter (`exportRideToGpx`) | `src/storage/` | **Implemented & unit-tested** (`tests/storageAndPlatform.test.ts`) |
| **Phase 4** | Android 12+/iOS permission checklist & lazy runtime requester, `RideSessionRecorder` with throttled trackpoints & safe keep-awake wrapper, and `LiveActivitySnapshot` formatter + bridge stub | `src/services/` | **Implemented & unit-tested** (`tests/storageAndPlatform.test.ts`) |
| **Phase 5** | Native prebuild validation, iOS WidgetKit/ActivityKit Swift extension & Android `NotificationCompat` foreground service bridge (`ScooterMapsLiveActivity`), and real-scooter road testing | Native `ios/` & `android/` post-prebuild | **Ready for native prebuild / EAS Build & physical scooter testing** |
| **Phase 6 — Companion Website & Offline Web Hub (`website/`)** | Zero-dependency static companion site featuring an offline client-side GPX viewer, GPS backup range calculator, and scooter compatibility matrix | `website/` | **Implemented & unit-tested** (`website/index.html`, `tests/websiteGpx.test.ts`) |
| **Phase 7 — Low-Bandwidth Live Riders (Waze-Style Community Layer)** | `LiveRidersClient` with `>= 30s` (default `45s`) polling, 3-decimal (~110m) coordinate quantization, 180s TTL pruning, max 20 rider cap, and optional `EXPO_PUBLIC_LIVE_RIDERS_URL` backend vs. built-in slow-drifting demo riders | `src/community/liveRidersService.ts` | **Implemented & unit-tested** (`tests/community.test.ts`) |
