import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Pressable,
  StyleSheet,
  Text,
  View,
  type LayoutChangeEvent,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  DestinationSearchBar,
  DraggableHud,
  MapCanvas,
  NavigationBanner,
  type LiveRiderMarker,
} from '../components';
import { LiveRidersClient } from '../community';
import {
  DEFAULT_ORIGIN,
  RerouteGuard,
  assessRouteRange,
  computeRoute,
  estimateRemainingRouteMeters,
  getPresetDestinations,
  haversineDistanceMeters,
  type ComputedRoute,
  type DistanceUnit,
  type PresetDestination,
} from '../maps';
import type { LiveActivityController, RideSessionRecorder } from '../services';
import type { OfflineRoutesStore, RideRepository } from '../storage';
import type {
  RideRecord,
  RouteCoordinate,
  UserPreferences,
} from '../storage/types';
import type { RideSessionState } from '../services/types';
import type { TelemetryManager, TelemetryManagerState } from '../telemetry';

export interface RideMapScreenProps {
  telemetryManager: TelemetryManager;
  telemetryState: TelemetryManagerState;
  preferences: UserPreferences;
  onUpdatePreferences: (partial: Partial<UserPreferences>) => Promise<void>;
  riderLocation: RouteCoordinate | null;
  riderHeadingDeg: number | null;
  activeRoute: ComputedRoute | null;
  onChangeActiveRoute: (route: ComputedRoute | null) => void;
  currentStepIndex: number;
  onChangeStepIndex: (index: number) => void;
  rideRecorder: RideSessionRecorder;
  rideSessionState: RideSessionState;
  onSyncRideSession: () => void;
  rideRepository: RideRepository;
  offlineRoutesStore: OfflineRoutesStore;
  liveActivityController: LiveActivityController;
  onRideSaved: (ride: RideRecord) => void;
  onOfflineRoutesChanged: () => void;
  onRequestLocationWatch: () => Promise<void>;
  onNavigateToGarage: () => void;
  onOpenOfflineHub: () => void;
}

function hasConfiguredRoutesApiKey(): boolean {
  if (
    typeof process !== 'undefined' &&
    process.env &&
    typeof process.env.EXPO_PUBLIC_GOOGLE_ROUTES_API_KEY === 'string'
  ) {
    return process.env.EXPO_PUBLIC_GOOGLE_ROUTES_API_KEY.trim().length > 0;
  }
  return false;
}

function computeBearingDegrees(a: RouteCoordinate, b: RouteCoordinate): number {
  const lat1 = (a.latitude * Math.PI) / 180;
  const lat2 = (b.latitude * Math.PI) / 180;
  const dLon = ((b.longitude - a.longitude) * Math.PI) / 180;
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  const brng = (Math.atan2(y, x) * 180) / Math.PI;
  return (brng + 360) % 360;
}

/**
 * Primary riding cockpit screen integrating Google Maps / Web SVG fallback,
 * destination search, turn-by-turn banner, range feasibility analyzer,
 * off-route RerouteGuard, ride session recorder, and draggable odometer HUD.
 */
export const RideMapScreen: React.FC<RideMapScreenProps> = ({
  telemetryManager,
  telemetryState,
  preferences,
  onUpdatePreferences,
  riderLocation,
  riderHeadingDeg,
  activeRoute,
  onChangeActiveRoute,
  currentStepIndex,
  onChangeStepIndex,
  rideRecorder,
  rideSessionState,
  onSyncRideSession,
  rideRepository,
  offlineRoutesStore,
  liveActivityController,
  onRideSaved,
  onOfflineRoutesChanged,
  onRequestLocationWatch,
  onNavigateToGarage,
  onOpenOfflineHub,
}) => {
  const insets = useSafeAreaInsets();
  const [containerSize, setContainerSize] = useState({ width: 390, height: 760 });
  const [searchQuery, setSearchQuery] = useState('');
  const [routeLoading, setRouteLoading] = useState(false);
  const [isRerouting, setIsRerouting] = useState(false);
  const [routeError, setRouteError] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [simRouteFollow, setSimRouteFollow] = useState(false);
  const [simCoordinate, setSimCoordinate] = useState<RouteCoordinate | null>(
    null
  );
  const [simHeadingDeg, setSimHeadingDeg] = useState<number | null>(null);
  const [savedOfflineAtMs, setSavedOfflineAtMs] = useState<number | null>(null);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [searchExpanded, setSearchExpanded] = useState(false);
  const [liveRiders, setLiveRiders] = useState<LiveRiderMarker[]>([]);

  const liveRidersClientRef = useRef(
    new LiveRidersClient({ pollSeconds: preferences.liveRidersPollSeconds })
  );
  const anonymousRiderIdRef = useRef(
    `rider-${Math.random().toString(36).slice(2, 10)}`
  );
  const effectiveRiderLocationRef = useRef<RouteCoordinate>(DEFAULT_ORIGIN);
  const telemetryStateRef = useRef(telemetryState);
  telemetryStateRef.current = telemetryState;

  const rerouteGuardRef = useRef(
    new RerouteGuard({
      offRouteThresholdMeters: 35,
      cooldownMs: 20_000,
    })
  );
  const simPolylineCursorRef = useRef(0);

  const effectiveRiderLocation =
    simRouteFollow && simCoordinate
      ? simCoordinate
      : riderLocation ?? DEFAULT_ORIGIN;
  effectiveRiderLocationRef.current = effectiveRiderLocation;

  const effectiveHeading =
    simRouteFollow && simHeadingDeg !== null
      ? simHeadingDeg
      : riderHeadingDeg;

  const isOfflineDemoMode = !hasConfiguredRoutesApiKey();

  const presets = useMemo(
    () => getPresetDestinations(effectiveRiderLocation),
    [effectiveRiderLocation]
  );

  const handleContainerLayout = useCallback((event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    if (width > 0 && height > 0) {
      setContainerSize({ width, height });
    }
  }, []);

  const showNotice = useCallback((message: string) => {
    setStatusNotice(message);
  }, []);

  useEffect(() => {
    if (!statusNotice) {
      return;
    }
    const timer = setTimeout(() => {
      setStatusNotice(null);
    }, 3200);
    return () => clearTimeout(timer);
  }, [statusNotice]);

  useEffect(() => {
    liveRidersClientRef.current.setPollSeconds(
      preferences.liveRidersPollSeconds
    );
  }, [preferences.liveRidersPollSeconds]);

  useEffect(() => {
    if (!preferences.showLiveRiders) {
      setLiveRiders([]);
      return;
    }

    let cancelled = false;
    const syncLiveRiders = async () => {
      const origin = effectiveRiderLocationRef.current;
      const client = liveRidersClientRef.current;

      if (preferences.shareLiveLocation) {
        const snap = telemetryStateRef.current;
        await client.sendHeartbeat({
          anonymousId: anonymousRiderIdRef.current,
          brand: snap.activeBrand ?? 'gps-fallback',
          coordinate: origin,
          speedKmh: snap.telemetry?.speedKmh ?? 0,
          timestampMs: Date.now(),
        });
      }

      const result = await client.fetchNearbyRiders(origin);
      if (!cancelled) {
        setLiveRiders(result.riders);
      }
    };

    void syncLiveRiders();
    const intervalMs = liveRidersClientRef.current.getPollIntervalMs();
    const timer = setInterval(() => {
      void syncLiveRiders();
    }, intervalMs);

    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [
    preferences.liveRidersPollSeconds,
    preferences.shareLiveLocation,
    preferences.showLiveRiders,
  ]);

  const computeAndApplyRoute = useCallback(
    async (
      destination: RouteCoordinate | string,
      destinationLabel?: string
    ) => {
      setRouteLoading(true);
      setRouteError(null);
      try {
        const computed = await computeRoute({
          origin: effectiveRiderLocation,
          destination,
          destinationLabel,
          fallbackToOfflineOnError: true,
        });
        rerouteGuardRef.current.reset();
        simPolylineCursorRef.current = 0;
        setSimCoordinate(null);
        setSimHeadingDeg(null);
        onChangeStepIndex(0);
        onChangeActiveRoute(computed);
        setSavedOfflineAtMs(null);
        setSearchExpanded(false);
        setToolsOpen(false);
        try {
          await offlineRoutesStore.saveRoute(computed);
          onOfflineRoutesChanged();
        } catch {
          // Auto-caching failure should never block active navigation
        }
      } catch (err) {
        setRouteError(
          err instanceof Error ? err.message : 'Unable to compute route'
        );
      } finally {
        setRouteLoading(false);
      }
    },
    [
      effectiveRiderLocation,
      offlineRoutesStore,
      onChangeActiveRoute,
      onChangeStepIndex,
      onOfflineRoutesChanged,
    ]
  );

  const handleSubmitDestination = useCallback(
    (query: string) => {
      void computeAndApplyRoute(query);
    },
    [computeAndApplyRoute]
  );

  const handleSelectPreset = useCallback(
    (preset: PresetDestination) => {
      void computeAndApplyRoute(preset.coordinate, preset.label);
    },
    [computeAndApplyRoute]
  );

  const handleSelectMapCoordinate = useCallback(
    (coordinate: RouteCoordinate) => {
      const label = `Pin (${coordinate.latitude.toFixed(
        4
      )}, ${coordinate.longitude.toFixed(4)})`;
      setSearchQuery(label);
      void computeAndApplyRoute(coordinate, label);
    },
    [computeAndApplyRoute]
  );

  const handleClearRoute = useCallback(() => {
    rerouteGuardRef.current.reset();
    setSimRouteFollow(false);
    setSimCoordinate(null);
    setSimHeadingDeg(null);
    setRouteError(null);
    onChangeStepIndex(0);
    onChangeActiveRoute(null);
  }, [onChangeActiveRoute, onChangeStepIndex]);

  // Advance route step automatically as rider approaches step.endLocation
  useEffect(() => {
    if (!activeRoute || activeRoute.steps.length === 0) {
      return;
    }
    const step = activeRoute.steps[currentStepIndex];
    if (!step) {
      return;
    }
    const distToStepEnd = haversineDistanceMeters(
      effectiveRiderLocation,
      step.endLocation
    );
    if (
      distToStepEnd <= 30 &&
      currentStepIndex < activeRoute.steps.length - 1
    ) {
      onChangeStepIndex(currentStepIndex + 1);
    }
  }, [
    activeRoute,
    currentStepIndex,
    effectiveRiderLocation,
    onChangeStepIndex,
  ]);

  // Off-route RerouteGuard evaluation on live rider location changes
  useEffect(() => {
    if (
      !activeRoute ||
      routeLoading ||
      isRerouting ||
      simRouteFollow ||
      !riderLocation
    ) {
      return;
    }
    const decision = rerouteGuardRef.current.evaluate(
      riderLocation,
      activeRoute.polyline,
      Date.now()
    );
    if (!decision.shouldReroute) {
      return;
    }

    let cancelled = false;
    setIsRerouting(true);
    void (async () => {
      try {
        const rerouted = await computeRoute({
          origin: riderLocation,
          destination: activeRoute.destination,
          destinationLabel: activeRoute.destinationLabel,
          fallbackToOfflineOnError: true,
        });
        if (!cancelled) {
          onChangeStepIndex(0);
          onChangeActiveRoute(rerouted);
          showNotice('Off-route detected — route recalculated');
        }
      } catch {
        // Keep current route if reroute request fails
      } finally {
        if (!cancelled) {
          setIsRerouting(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    activeRoute,
    isRerouting,
    onChangeActiveRoute,
    onChangeStepIndex,
    riderLocation,
    routeLoading,
    showNotice,
    simRouteFollow,
  ]);

  // Desk-testing helper: when Simulator + Sim Follow Route is active, advance along polyline
  useEffect(() => {
    if (
      !simRouteFollow ||
      telemetryState.source !== 'simulator' ||
      !activeRoute ||
      activeRoute.polyline.length < 2
    ) {
      return;
    }

    const timer = setInterval(() => {
      const idx = simPolylineCursorRef.current;
      const nextIdx = Math.min(activeRoute.polyline.length - 1, idx + 1);
      const currentPt = activeRoute.polyline[idx];
      const nextPt = activeRoute.polyline[nextIdx];
      if (!nextPt) {
        return;
      }
      if (currentPt && nextIdx > idx) {
        setSimHeadingDeg(computeBearingDegrees(currentPt, nextPt));
      }
      setSimCoordinate(nextPt);
      simPolylineCursorRef.current = nextIdx;

      if (rideRecorder.getState().active) {
        rideRecorder.ingestLocation({
          latitude: nextPt.latitude,
          longitude: nextPt.longitude,
          timestampMs: Date.now(),
          speedKmh: telemetryState.telemetry?.speedKmh ?? 22,
        });
        onSyncRideSession();
      }

      if (nextIdx >= activeRoute.polyline.length - 1) {
        setSimRouteFollow(false);
        showNotice(`Arrived at ${activeRoute.destinationLabel}`);
      }
    }, 1000);

    return () => clearInterval(timer);
  }, [
    activeRoute,
    onSyncRideSession,
    rideRecorder,
    showNotice,
    simRouteFollow,
    telemetryState.source,
    telemetryState.telemetry?.speedKmh,
  ]);

  const remainingDistanceMeters = useMemo(() => {
    if (!activeRoute) {
      return 0;
    }
    if (simRouteFollow && simCoordinate) {
      return estimateRemainingRouteMeters(simCoordinate, activeRoute.polyline);
    }
    if (riderLocation) {
      const offRoute = rerouteGuardRef.current.evaluate(
        riderLocation,
        activeRoute.polyline,
        Date.now(),
        { commit: false }
      ).distanceFromRouteMeters;
      if (offRoute < 100) {
        return estimateRemainingRouteMeters(riderLocation, activeRoute.polyline);
      }
    }
    return activeRoute.distanceMeters;
  }, [activeRoute, riderLocation, simCoordinate, simRouteFollow]);

  const remainingDurationSeconds = useMemo(() => {
    if (!activeRoute || activeRoute.distanceMeters <= 0) {
      return 0;
    }
    const ratio = Math.max(
      0,
      Math.min(1, remainingDistanceMeters / activeRoute.distanceMeters)
    );
    return Math.round(activeRoute.durationSeconds * ratio);
  }, [activeRoute, remainingDistanceMeters]);

  const rangeAssessment = useMemo(() => {
    const remainingKm = remainingDistanceMeters / 1000;
    return assessRouteRange(
      remainingKm,
      telemetryState.telemetry?.estimatedRangeKm ?? null,
      preferences.rangeReserveMarginKm,
      preferences.distanceUnit
    );
  }, [
    preferences.distanceUnit,
    preferences.rangeReserveMarginKm,
    remainingDistanceMeters,
    telemetryState.telemetry?.estimatedRangeKm,
  ]);

  const handleToggleSimulator = useCallback(async () => {
    if (telemetryState.source === 'simulator') {
      setSimRouteFollow(false);
      await telemetryManager.disconnect();
      showNotice('Simulator stopped');
      return;
    }

    await telemetryManager.startSimulator({
      packCapacityWh: preferences.gpsBatteryCapacityWh,
      whPerKm: preferences.gpsConsumptionWhPerKm,
      targetCruiseKmh: 25,
      rideMode: 'Sport',
    });
    showNotice('Ninebot Simulator active');
  }, [
    preferences.gpsBatteryCapacityWh,
    preferences.gpsConsumptionWhPerKm,
    showNotice,
    telemetryManager,
    telemetryState.source,
  ]);

  const handleStartGpsFallback = useCallback(async () => {
    await onRequestLocationWatch();
    await telemetryManager.startGpsFallback({
      packCapacityWh: preferences.gpsBatteryCapacityWh,
      consumptionWhPerKm: preferences.gpsConsumptionWhPerKm,
      initialOdometerKm: preferences.gpsBackupOdometerKm,
      initialBatteryPercent: preferences.gpsBackupBatteryPercent,
      minSegmentMeters: 3,
    });
    showNotice('GPS Backup Odometer active');
  }, [
    onRequestLocationWatch,
    preferences.gpsBackupBatteryPercent,
    preferences.gpsBackupOdometerKm,
    preferences.gpsBatteryCapacityWh,
    preferences.gpsConsumptionWhPerKm,
    showNotice,
    telemetryManager,
  ]);

  const handleSaveActiveRouteOffline = useCallback(async () => {
    if (!activeRoute) {
      return;
    }
    try {
      await offlineRoutesStore.saveRoute(activeRoute, { isFavorite: true });
      setSavedOfflineAtMs(activeRoute.computedAtMs);
      onOfflineRoutesChanged();
      showNotice(`Saved "${activeRoute.destinationLabel}" offline ★`);
    } catch {
      showNotice('Unable to save offline route');
    }
  }, [
    activeRoute,
    offlineRoutesStore,
    onOfflineRoutesChanged,
    showNotice,
  ]);

  const handleRetryBle = useCallback(() => {
    void (async () => {
      try {
        await telemetryManager.startScan({ timeoutMs: 8_000 });
        onNavigateToGarage();
      } catch {
        onNavigateToGarage();
      }
    })();
  }, [onNavigateToGarage, telemetryManager]);

  const handleToggleRideRecording = useCallback(async () => {
    if (!rideSessionState.active) {
      const telemetry = telemetryState.telemetry;
      await rideRecorder.startRide({
        brand: telemetry?.brand ?? telemetryState.activeBrand ?? 'gps-fallback',
        source: telemetry?.source ?? telemetryState.source ?? 'gps-fallback',
        scooterName:
          telemetryState.activeDevice?.name ??
          telemetry?.driverName ??
          'ScooterMaps Ride',
        destinationLabel: activeRoute?.destinationLabel ?? null,
        keepScreenAwake: preferences.keepScreenAwake,
        initialTelemetry: telemetry,
      });
      rideRecorder.ingestLocation({
        latitude: effectiveRiderLocation.latitude,
        longitude: effectiveRiderLocation.longitude,
        timestampMs: Date.now(),
        speedKmh: telemetry?.speedKmh ?? 0,
      });
      onSyncRideSession();

      const nextStep = activeRoute?.steps[currentStepIndex]?.instruction ?? null;
      await liveActivityController.publish({
        isActive: true,
        telemetry,
        distanceUnit: preferences.distanceUnit,
        brand: telemetryState.activeBrand ?? 'gps-fallback',
        nextTurnText: nextStep,
        etaSeconds: activeRoute ? remainingDurationSeconds : null,
      });
      showNotice('Ride recording started');
      return;
    }

    const completed = await rideRecorder.stopRide();
    await rideRepository.saveRide(completed);
    await liveActivityController.stop();
    onSyncRideSession();
    onRideSaved(completed);
    showNotice(
      `Saved ride (${completed.tripDistanceKm.toFixed(2)} km, ${
        completed.trackPoints.length
      } pts)`
    );
  }, [
    activeRoute,
    currentStepIndex,
    effectiveRiderLocation.latitude,
    effectiveRiderLocation.longitude,
    liveActivityController,
    onRideSaved,
    onSyncRideSession,
    preferences.distanceUnit,
    preferences.keepScreenAwake,
    remainingDurationSeconds,
    rideRecorder,
    rideRepository,
    rideSessionState.active,
    showNotice,
    telemetryState.activeBrand,
    telemetryState.activeDevice?.name,
    telemetryState.source,
    telemetryState.telemetry,
  ]);

  const handleToggleUnit = useCallback(() => {
    const nextUnit: DistanceUnit =
      preferences.distanceUnit === 'km' ? 'mi' : 'km';
    void onUpdatePreferences({ distanceUnit: nextUnit });
  }, [onUpdatePreferences, preferences.distanceUnit]);

  const handleToggleCompact = useCallback(() => {
    void onUpdatePreferences({ hudCompact: !preferences.hudCompact });
  }, [onUpdatePreferences, preferences.hudCompact]);

  const handleToggleHudLock = useCallback(() => {
    void onUpdatePreferences({ hudLocked: !preferences.hudLocked });
  }, [onUpdatePreferences, preferences.hudLocked]);

  const handleHudPositionChange = useCallback(
    (pos: { x: number; y: number }) => {
      void onUpdatePreferences({ hudPosition: pos });
    },
    [onUpdatePreferences]
  );

  const breadcrumbCoords = useMemo(() => {
    if (!rideSessionState.active) {
      return undefined;
    }
    return rideRecorder.getTrackPoints().map((pt) => ({
      latitude: pt.latitude,
      longitude: pt.longitude,
    }));
  }, [rideRecorder, rideSessionState.active, rideSessionState.pointsRecorded]);

  const topOverlayInset = insets.top + 8;
  const hudTopInset = activeRoute ? topOverlayInset + 162 : topOverlayInset + 52;
  const hudBottomInset = activeRoute && !searchExpanded ? 78 : 152;

  return (
    <View style={styles.container} onLayout={handleContainerLayout}>
      <MapCanvas
        riderLocation={effectiveRiderLocation}
        riderHeadingDeg={effectiveHeading}
        route={activeRoute}
        breadcrumbCoordinates={breadcrumbCoords}
        liveRiders={preferences.showLiveRiders ? liveRiders : []}
        highContrastMap={preferences.highContrastMap}
        followRider={!activeRoute || simRouteFollow}
        onSelectCoordinate={handleSelectMapCoordinate}
      />

      <View
        pointerEvents="box-none"
        style={[styles.topStack, { paddingTop: topOverlayInset }]}
      >
        {activeRoute ? (
          <NavigationBanner
            route={activeRoute}
            currentStepIndex={currentStepIndex}
            remainingDistanceMeters={remainingDistanceMeters}
            remainingDurationSeconds={remainingDurationSeconds}
            rangeAssessment={rangeAssessment}
            distanceUnit={preferences.distanceUnit}
            isRerouting={isRerouting}
            onAdvanceStep={() =>
              onChangeStepIndex(
                Math.min(activeRoute.steps.length - 1, currentStepIndex + 1)
              )
            }
            onClearRoute={handleClearRoute}
          />
        ) : null}

        <View style={styles.quickBar}>
          <View style={styles.quickGroupLeft}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                telemetryState.source === 'gps-fallback'
                  ? 'Open Offline Hub GPS Backup settings'
                  : 'Open BLE Garage and Telemetry source'
              }
              onPress={
                telemetryState.source === 'gps-fallback'
                  ? onOpenOfflineHub
                  : onNavigateToGarage
              }
              style={[
                styles.quickPill,
                telemetryState.source === 'gps-fallback'
                  ? styles.quickPillBackup
                  : null,
              ]}
            >
              <View
                style={[
                  styles.liveDot,
                  {
                    backgroundColor:
                      telemetryState.source === 'gps-fallback'
                        ? '#F59E0B'
                        : telemetryState.status === 'connected'
                          ? '#22C55E'
                          : '#64748B',
                  },
                ]}
              />
              <Text
                style={[
                  styles.quickPillText,
                  telemetryState.source === 'gps-fallback'
                    ? styles.quickPillBackupText
                    : null,
                ]}
              >
                {telemetryState.source === 'ble'
                  ? `${(telemetryState.activeBrand ?? 'ble').toUpperCase()}`
                  : telemetryState.source === 'simulator'
                    ? 'SIM'
                    : telemetryState.source === 'gps-fallback'
                      ? 'GPS BACKUP'
                      : 'NO SCOOTER'}
              </Text>
            </Pressable>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                preferences.showLiveRiders
                  ? 'Hide nearby live riders'
                  : 'Show nearby live riders'
              }
              onPress={() => {
                void onUpdatePreferences({
                  showLiveRiders: !preferences.showLiveRiders,
                });
              }}
              style={[
                styles.quickPill,
                preferences.showLiveRiders ? styles.quickPillRidersActive : null,
              ]}
            >
              <Text style={styles.quickPillText}>
                👥 {preferences.showLiveRiders ? liveRiders.length : 'Off'}
              </Text>
            </Pressable>
          </View>

          <View style={styles.quickGroupRight}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                rideSessionState.active
                  ? 'Stop and save ride'
                  : 'Start ride recording'
              }
              onPress={() => {
                void handleToggleRideRecording();
              }}
              style={[
                styles.recordPill,
                rideSessionState.active ? styles.recordPillActive : null,
              ]}
            >
              <Text
                style={[
                  styles.recordPillText,
                  rideSessionState.active ? styles.recordPillTextActive : null,
                ]}
              >
                {rideSessionState.active
                  ? `■ Stop (${rideSessionState.pointsRecorded})`
                  : '● Rec'}
              </Text>
            </Pressable>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Toggle riding tools menu"
              onPress={() => setToolsOpen((open) => !open)}
              style={[
                styles.quickPill,
                toolsOpen ? styles.quickPillActive : null,
              ]}
            >
              <Text style={styles.quickPillText}>⋯</Text>
            </Pressable>
          </View>
        </View>

        {toolsOpen ? (
          <View style={styles.toolsDrawer}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Toggle Mock Ninebot Simulator"
              onPress={() => {
                void handleToggleSimulator();
                setToolsOpen(false);
              }}
              style={[
                styles.quickPill,
                telemetryState.source === 'simulator'
                  ? styles.quickPillActive
                  : null,
              ]}
            >
              <Text style={styles.quickPillText}>
                {telemetryState.source === 'simulator'
                  ? 'Stop Sim'
                  : 'Ninebot Sim'}
              </Text>
            </Pressable>

            {telemetryState.source !== 'gps-fallback' &&
            telemetryState.source !== 'ble' ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Start GPS fallback mode"
                onPress={() => {
                  void handleStartGpsFallback();
                  setToolsOpen(false);
                }}
                style={styles.quickPill}
              >
                <Text style={styles.quickPillText}>GPS</Text>
              </Pressable>
            ) : null}

            {activeRoute ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Save active route offline"
                onPress={() => {
                  void handleSaveActiveRouteOffline();
                  setToolsOpen(false);
                }}
                style={[
                  styles.quickPill,
                  savedOfflineAtMs === activeRoute.computedAtMs
                    ? styles.quickPillActive
                    : null,
                ]}
              >
                <Text style={styles.quickPillText}>
                  {savedOfflineAtMs === activeRoute.computedAtMs
                    ? '★ Saved Offline'
                    : '☆ Save Offline'}
                </Text>
              </Pressable>
            ) : null}

            {telemetryState.source === 'simulator' && activeRoute ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Simulate riding along route"
                onPress={() => {
                  setSimRouteFollow((v) => !v);
                  setToolsOpen(false);
                }}
                style={[
                  styles.quickPill,
                  simRouteFollow ? styles.quickPillActive : null,
                ]}
              >
                <Text style={styles.quickPillText}>
                  {simRouteFollow ? 'Pause Route' : 'Ride Route'}
                </Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}

        {preferences.warnOnTightRange &&
        activeRoute &&
        (rangeAssessment.status === 'tight' ||
          rangeAssessment.status === 'insufficient') ? (
          <View
            style={[
              styles.warningToast,
              rangeAssessment.status === 'insufficient'
                ? styles.warningToastDanger
                : styles.warningToastTight,
            ]}
          >
            <Text style={styles.warningToastText}>
              ⚠ {rangeAssessment.message}
            </Text>
          </View>
        ) : null}

        {statusNotice ? (
          <View style={styles.noticePill}>
            <Text style={styles.noticeText}>{statusNotice}</Text>
          </View>
        ) : null}
      </View>

      <DraggableHud
        telemetry={telemetryState.telemetry}
        connectionStatus={telemetryState.status}
        backupReason={telemetryState.backupFallbackReason}
        onRetryBle={handleRetryBle}
        distanceUnit={preferences.distanceUnit}
        onToggleUnit={handleToggleUnit}
        compact={preferences.hudCompact}
        onToggleCompact={handleToggleCompact}
        hudLocked={preferences.hudLocked}
        onToggleLock={handleToggleHudLock}
        position={preferences.hudPosition}
        onPositionChange={handleHudPositionChange}
        containerSize={containerSize}
        topInset={hudTopInset}
        bottomInset={hudBottomInset}
        edgePadding={12}
      />

      <View pointerEvents="box-none" style={styles.bottomDock}>
        <DestinationSearchBar
          query={searchQuery}
          onChangeQuery={setSearchQuery}
          presets={presets}
          distanceUnit={preferences.distanceUnit}
          hasActiveRoute={activeRoute !== null}
          destinationLabel={activeRoute?.destinationLabel ?? null}
          searchExpanded={searchExpanded}
          onSearchExpandedChange={setSearchExpanded}
          isLoading={routeLoading}
          isOfflineDemoMode={isOfflineDemoMode}
          errorMessage={routeError}
          onSubmitDestination={handleSubmitDestination}
          onSelectPreset={handleSelectPreset}
          onClearRoute={handleClearRoute}
        />
      </View>
    </View>
  );
};

export default RideMapScreen;

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#0A111D',
  },
  topStack: {
    position: 'absolute',
    left: 12,
    right: 12,
    top: 0,
    zIndex: 25,
    gap: 8,
  },
  quickBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  quickGroupLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  quickGroupRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  toolsDrawer: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    alignSelf: 'flex-end',
    gap: 6,
    padding: 7,
    borderRadius: 14,
    backgroundColor: 'rgba(10, 15, 28, 0.94)',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.25)',
  },
  quickPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: 'rgba(10, 15, 28, 0.9)',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.28)',
  },
  quickPillActive: {
    backgroundColor: 'rgba(14, 165, 233, 0.25)',
    borderColor: '#38BDF8',
  },
  quickPillRidersActive: {
    backgroundColor: 'rgba(20, 184, 166, 0.18)',
    borderColor: 'rgba(20, 184, 166, 0.5)',
  },
  quickPillBackup: {
    backgroundColor: 'rgba(245, 158, 11, 0.18)',
    borderColor: 'rgba(245, 158, 11, 0.5)',
  },
  quickPillText: {
    color: '#E2E8F0',
    fontSize: 11,
    fontWeight: '700',
  },
  quickPillBackupText: {
    color: '#FDE68A',
  },
  liveDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  recordPill: {
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: 'rgba(15, 23, 42, 0.92)',
    borderWidth: 1,
    borderColor: 'rgba(248, 113, 113, 0.45)',
  },
  recordPillActive: {
    backgroundColor: 'rgba(239, 68, 68, 0.28)',
    borderColor: '#EF4444',
  },
  recordPillText: {
    color: '#FCA5A5',
    fontSize: 11,
    fontWeight: '800',
  },
  recordPillTextActive: {
    color: '#FECACA',
  },
  warningToast: {
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 10,
    borderWidth: 1,
  },
  warningToastTight: {
    backgroundColor: 'rgba(245, 158, 11, 0.2)',
    borderColor: 'rgba(245, 158, 11, 0.5)',
  },
  warningToastDanger: {
    backgroundColor: 'rgba(239, 68, 68, 0.24)',
    borderColor: 'rgba(239, 68, 68, 0.6)',
  },
  warningToastText: {
    color: '#FEF3C7',
    fontSize: 11,
    fontWeight: '700',
  },
  noticePill: {
    alignSelf: 'flex-start',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: 'rgba(14, 165, 233, 0.24)',
    borderWidth: 1,
    borderColor: 'rgba(56, 189, 248, 0.45)',
  },
  noticeText: {
    color: '#E0F2FE',
    fontSize: 11,
    fontWeight: '700',
  },
  bottomDock: {
    position: 'absolute',
    left: 12,
    right: 12,
    bottom: 12,
    zIndex: 25,
  },
});
