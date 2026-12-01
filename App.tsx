import * as Location from 'expo-location';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, StatusBar, StyleSheet, Text, View } from 'react-native';
import {
  SafeAreaProvider,
  useSafeAreaInsets,
} from 'react-native-safe-area-context';
import type { ComputedRoute } from './src/maps';
import {
  GarageScannerScreen,
  OfflineHubScreen,
  RideHistoryScreen,
  RideMapScreen,
  SettingsScreen,
} from './src/screens';
import {
  LiveActivityController,
  createRideSessionRecorder,
} from './src/services';
import type { RideSessionState } from './src/services/types';
import {
  createOfflineRoutesStore,
  createPreferencesStore,
  createRideRepository,
} from './src/storage';
import {
  DEFAULT_USER_PREFERENCES,
  type RideRecord,
  type RouteCoordinate,
  type UserPreferences,
} from './src/storage/types';
import {
  DriverRegistry,
  TelemetryManager,
  type TelemetryManagerState,
} from './src/telemetry';

type AppTabId = 'map' | 'offline' | 'garage' | 'history' | 'settings';

const TAB_ITEMS: Array<{ id: AppTabId; label: string; glyph: string }> = [
  { id: 'map', label: 'Ride Map', glyph: '⌖' },
  { id: 'offline', label: 'Offline Hub', glyph: '🧭' },
  { id: 'garage', label: 'Garage & BLE', glyph: '⚡' },
  { id: 'history', label: 'History', glyph: '◷' },
  { id: 'settings', label: 'Settings', glyph: '⚙' },
];

const AppShell: React.FC = () => {
  const insets = useSafeAreaInsets();

  // Shared application singletons instantiated once for the app lifecycle
  const servicesRef = useRef<{
    driverRegistry: DriverRegistry;
    telemetryManager: TelemetryManager;
    rideRepository: ReturnType<typeof createRideRepository>;
    offlineRoutesStore: ReturnType<typeof createOfflineRoutesStore>;
    preferencesStore: ReturnType<typeof createPreferencesStore>;
    rideRecorder: ReturnType<typeof createRideSessionRecorder>;
    liveActivityController: LiveActivityController;
  } | null>(null);

  if (servicesRef.current === null) {
    const driverRegistry = new DriverRegistry();
    const telemetryManager = new TelemetryManager({
      registry: driverRegistry,
      pollIntervalMs: 500,
      simulatorStepMs: 500,
      autoFallbackOnScanEmpty: true,
      autoFallbackOnReconnectExhausted: true,
    });
    servicesRef.current = {
      driverRegistry,
      telemetryManager,
      rideRepository: createRideRepository(),
      offlineRoutesStore: createOfflineRoutesStore(),
      preferencesStore: createPreferencesStore(),
      rideRecorder: createRideSessionRecorder(),
      liveActivityController: new LiveActivityController(),
    };
  }

  const {
    driverRegistry,
    telemetryManager,
    rideRepository,
    offlineRoutesStore,
    preferencesStore,
    rideRecorder,
    liveActivityController,
  } = servicesRef.current;

  const [activeTab, setActiveTab] = useState<AppTabId>('map');
  const [preferences, setPreferences] = useState<UserPreferences>(
    DEFAULT_USER_PREFERENCES
  );
  const [telemetryState, setTelemetryState] = useState<TelemetryManagerState>(
    () => telemetryManager.getState()
  );
  const [rideSessionState, setRideSessionState] = useState<RideSessionState>(
    () => rideRecorder.getState()
  );
  const [riderLocation, setRiderLocation] = useState<RouteCoordinate | null>(
    null
  );
  const [riderHeadingDeg, setRiderHeadingDeg] = useState<number | null>(null);
  const [activeRoute, setActiveRoute] = useState<ComputedRoute | null>(null);
  const [currentStepIndex, setCurrentStepIndex] = useState(0);
  const [ridesVersion, setRidesVersion] = useState(0);
  const [offlineRoutesVersion, setOfflineRoutesVersion] = useState(0);

  const locationSubRef = useRef<Location.LocationSubscription | null>(null);
  const activeRouteRef = useRef<ComputedRoute | null>(null);
  const stepIndexRef = useRef(0);
  const preferencesRef = useRef(preferences);
  const lastPersistedBackupOdoRef = useRef(
    DEFAULT_USER_PREFERENCES.gpsBackupOdometerKm
  );

  activeRouteRef.current = activeRoute;
  stepIndexRef.current = currentStepIndex;
  preferencesRef.current = preferences;

  const syncRideSession = useCallback(() => {
    setRideSessionState(rideRecorder.getState());
  }, [rideRecorder]);

  const handleLocationUpdate = useCallback(
    (loc: Location.LocationObject) => {
      const coord: RouteCoordinate = {
        latitude: loc.coords.latitude,
        longitude: loc.coords.longitude,
      };
      setRiderLocation(coord);

      if (
        loc.coords.heading !== null &&
        Number.isFinite(loc.coords.heading) &&
        loc.coords.heading >= 0
      ) {
        setRiderHeadingDeg(loc.coords.heading);
      }

      if (telemetryManager.getState().source === 'gps-fallback') {
        telemetryManager.pushGpsSample({
          latitude: coord.latitude,
          longitude: coord.longitude,
          speedMps: loc.coords.speed,
          accuracyMeters: loc.coords.accuracy,
          timestampMs: loc.timestamp,
        });
      }

      if (rideRecorder.getState().active) {
        const speedKmh =
          loc.coords.speed !== null &&
          Number.isFinite(loc.coords.speed) &&
          loc.coords.speed >= 0
            ? loc.coords.speed * 3.6
            : undefined;
        rideRecorder.ingestLocation({
          latitude: coord.latitude,
          longitude: coord.longitude,
          timestampMs: loc.timestamp,
          speedKmh,
        });
        setRideSessionState(rideRecorder.getState());
      }
    },
    [rideRecorder, telemetryManager]
  );

  const startLocationWatch = useCallback(async () => {
    if (locationSubRef.current !== null) {
      return;
    }
    try {
      const lastKnown = await Location.getLastKnownPositionAsync();
      if (lastKnown) {
        handleLocationUpdate(lastKnown);
      }
      locationSubRef.current = await Location.watchPositionAsync(
        {
          accuracy: Location.Accuracy.BestForNavigation,
          timeInterval: 1000,
          distanceInterval: 5,
        },
        handleLocationUpdate
      );
    } catch {
      // Location unavailable (e.g., permission denied or web sandbox without GPS)
    }
  }, [handleLocationUpdate]);

  const requestAndStartLocationWatch = useCallback(async () => {
    try {
      const existing = await Location.getForegroundPermissionsAsync();
      if (existing.status === 'granted') {
        await startLocationWatch();
        return;
      }
      const requested = await Location.requestForegroundPermissionsAsync();
      if (requested.status === 'granted') {
        await startLocationWatch();
      }
    } catch {
      // Ignore permission failure so manual/demo routing stays usable
    }
  }, [startLocationWatch]);

  useEffect(() => {
    let mounted = true;

    const unsubState = telemetryManager.subscribeState((nextState) => {
      if (mounted) {
        setTelemetryState(nextState);
      }
    });

    const unsubTelemetry = telemetryManager.subscribeTelemetry((sample) => {
      if (!mounted) {
        return;
      }

      if (
        sample.source === 'gps-fallback' &&
        sample.odometerKm - lastPersistedBackupOdoRef.current >= 0.05
      ) {
        const roundedOdo = Math.round(sample.odometerKm * 100) / 100;
        lastPersistedBackupOdoRef.current = roundedOdo;
        void preferencesStore
          .savePreferences({ gpsBackupOdometerKm: roundedOdo })
          .then((updated) => {
            if (mounted) {
              setPreferences(updated);
            }
          });
      }

      if (rideRecorder.getState().active) {
        const nextSession = rideRecorder.ingestTelemetry(sample);
        setRideSessionState(nextSession);

        const route = activeRouteRef.current;
        const step = route?.steps[stepIndexRef.current];
        void liveActivityController.publish({
          isActive: true,
          telemetry: sample,
          distanceUnit: preferencesRef.current.distanceUnit,
          brand: sample.brand,
          nextTurnText: step?.instruction ?? null,
          etaSeconds: route?.durationSeconds ?? null,
        });
      }
    });

    void (async () => {
      try {
        await Promise.all([
          rideRepository.init(),
          offlineRoutesStore.init(),
        ]);
        const loadedPrefs = await preferencesStore.loadPreferences();
        if (mounted) {
          lastPersistedBackupOdoRef.current = loadedPrefs.gpsBackupOdometerKm;
          setPreferences(loadedPrefs);
          if (loadedPrefs.autoEnableGpsBackup) {
            await telemetryManager.ensureGpsBackupActive({
              packCapacityWh: loadedPrefs.gpsBatteryCapacityWh,
              consumptionWhPerKm: loadedPrefs.gpsConsumptionWhPerKm,
              initialOdometerKm: loadedPrefs.gpsBackupOdometerKm,
              initialBatteryPercent: loadedPrefs.gpsBackupBatteryPercent,
              minSegmentMeters: 3,
            });
          }
        }
      } catch {
        // Keep defaults if persistence initialization fails
      }

      try {
        const perm = await Location.getForegroundPermissionsAsync();
        if (mounted && perm.status === 'granted') {
          await startLocationWatch();
        }
      } catch {
        // Ignore on platforms where permissions API is unavailable
      }
    })();

    return () => {
      mounted = false;
      unsubState();
      unsubTelemetry();
      locationSubRef.current?.remove();
      locationSubRef.current = null;
      void liveActivityController.stop();
      void telemetryManager.dispose();
    };
  }, [
    liveActivityController,
    offlineRoutesStore,
    preferencesStore,
    rideRecorder,
    rideRepository,
    startLocationWatch,
    telemetryManager,
  ]);

  const handleUpdatePreferences = useCallback(
    async (partial: Partial<UserPreferences>) => {
      const updated = await preferencesStore.savePreferences(partial);
      setPreferences(updated);

      if (partial.gpsBackupOdometerKm !== undefined) {
        lastPersistedBackupOdoRef.current = updated.gpsBackupOdometerKm;
      }

      if (telemetryManager.getState().source === 'gps-fallback') {
        telemetryManager.updateGpsFallbackConfig({
          packCapacityWh: updated.gpsBatteryCapacityWh,
          consumptionWhPerKm: updated.gpsConsumptionWhPerKm,
          odometerKm: partial.gpsBackupOdometerKm,
          batteryPercent: partial.gpsBackupBatteryPercent,
        });
      } else if (partial.autoEnableGpsBackup === true) {
        await telemetryManager.ensureGpsBackupActive({
          packCapacityWh: updated.gpsBatteryCapacityWh,
          consumptionWhPerKm: updated.gpsConsumptionWhPerKm,
          initialOdometerKm: updated.gpsBackupOdometerKm,
          initialBatteryPercent: updated.gpsBackupBatteryPercent,
          minSegmentMeters: 3,
        });
      }
    },
    [preferencesStore, telemetryManager]
  );

  const handleResetPreferences = useCallback(async () => {
    const defaults = await preferencesStore.resetPreferences();
    lastPersistedBackupOdoRef.current = defaults.gpsBackupOdometerKm;
    setPreferences(defaults);
  }, [preferencesStore]);

  const handleRideSaved = useCallback(
    (ride: RideRecord) => {
      setRidesVersion((v) => v + 1);
      if (ride.source === 'gps-fallback') {
        const roundedOdo = Math.round(ride.odometerEndKm * 100) / 100;
        lastPersistedBackupOdoRef.current = roundedOdo;
        void preferencesStore
          .savePreferences({ gpsBackupOdometerKm: roundedOdo })
          .then((updated) => {
            setPreferences(updated);
          });
      }
    },
    [preferencesStore]
  );

  const handleOfflineRoutesChanged = useCallback(() => {
    setOfflineRoutesVersion((v) => v + 1);
  }, []);

  const handleLoadRouteOnMap = useCallback((route: ComputedRoute) => {
    setActiveRoute(route);
    setCurrentStepIndex(0);
    setActiveTab('map');
  }, []);

  return (
    <View style={styles.root}>
      <StatusBar barStyle="light-content" backgroundColor="#070D19" />

      <View style={styles.contentArea}>
        {activeTab === 'map' ? (
          <RideMapScreen
            telemetryManager={telemetryManager}
            telemetryState={telemetryState}
            preferences={preferences}
            onUpdatePreferences={handleUpdatePreferences}
            riderLocation={riderLocation}
            riderHeadingDeg={riderHeadingDeg}
            activeRoute={activeRoute}
            onChangeActiveRoute={setActiveRoute}
            currentStepIndex={currentStepIndex}
            onChangeStepIndex={setCurrentStepIndex}
            rideRecorder={rideRecorder}
            rideSessionState={rideSessionState}
            onSyncRideSession={syncRideSession}
            rideRepository={rideRepository}
            offlineRoutesStore={offlineRoutesStore}
            liveActivityController={liveActivityController}
            onRideSaved={handleRideSaved}
            onOfflineRoutesChanged={handleOfflineRoutesChanged}
            onRequestLocationWatch={requestAndStartLocationWatch}
            onNavigateToGarage={() => setActiveTab('garage')}
            onOpenOfflineHub={() => setActiveTab('offline')}
          />
        ) : activeTab === 'offline' ? (
          <OfflineHubScreen
            telemetryManager={telemetryManager}
            telemetryState={telemetryState}
            preferences={preferences}
            onUpdatePreferences={handleUpdatePreferences}
            offlineRoutesStore={offlineRoutesStore}
            offlineRoutesVersion={offlineRoutesVersion}
            onOfflineRoutesChanged={handleOfflineRoutesChanged}
            riderLocation={riderLocation}
            riderHeadingDeg={riderHeadingDeg}
            onLoadRouteOnMap={handleLoadRouteOnMap}
            onOpenGarage={() => setActiveTab('garage')}
            onRequestLocationWatch={requestAndStartLocationWatch}
          />
        ) : activeTab === 'garage' ? (
          <GarageScannerScreen
            telemetryManager={telemetryManager}
            telemetryState={telemetryState}
            driverRegistry={driverRegistry}
            preferences={preferences}
            onRequestLocationWatch={requestAndStartLocationWatch}
          />
        ) : activeTab === 'history' ? (
          <RideHistoryScreen
            rideRepository={rideRepository}
            preferences={preferences}
            ridesVersion={ridesVersion}
          />
        ) : (
          <SettingsScreen
            preferences={preferences}
            onUpdatePreferences={handleUpdatePreferences}
            onResetPreferences={handleResetPreferences}
            onRequestLocationWatch={requestAndStartLocationWatch}
          />
        )}
      </View>

      <View
        style={[
          styles.tabBar,
          { paddingBottom: Math.max(8, insets.bottom) },
        ]}
      >
        {TAB_ITEMS.map((tab) => {
          const isActive = activeTab === tab.id;
          return (
            <Pressable
              key={tab.id}
              accessibilityRole="tab"
              accessibilityState={{ selected: isActive }}
              accessibilityLabel={tab.label}
              onPress={() => setActiveTab(tab.id)}
              style={styles.tabItem}
            >
              <Text
                style={[
                  styles.tabGlyph,
                  isActive ? styles.tabGlyphActive : null,
                ]}
              >
                {tab.glyph}
              </Text>
              <Text
                style={[
                  styles.tabLabel,
                  isActive ? styles.tabLabelActive : null,
                ]}
              >
                {tab.label}
              </Text>
              {tab.id === 'map' && rideSessionState.active ? (
                <View style={styles.recBadgeDot} />
              ) : null}
            </Pressable>
          );
        })}
      </View>
    </View>
  );
};

export default function App() {
  return (
    <SafeAreaProvider>
      <AppShell />
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#070D19',
  },
  contentArea: {
    flex: 1,
  },
  tabBar: {
    flexDirection: 'row',
    backgroundColor: '#0A101E',
    borderTopWidth: 1,
    borderTopColor: 'rgba(148, 163, 184, 0.2)',
    paddingTop: 8,
    paddingHorizontal: 6,
  },
  tabItem: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
    paddingVertical: 2,
    position: 'relative',
  },
  tabGlyph: {
    color: '#64748B',
    fontSize: 18,
    fontWeight: '700',
  },
  tabGlyphActive: {
    color: '#38BDF8',
  },
  tabLabel: {
    color: '#64748B',
    fontSize: 10,
    fontWeight: '700',
  },
  tabLabelActive: {
    color: '#E0F2FE',
  },
  recBadgeDot: {
    position: 'absolute',
    top: 1,
    right: '26%',
    width: 7,
    height: 7,
    borderRadius: 3.5,
    backgroundColor: '#EF4444',
  },
});
