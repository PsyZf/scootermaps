import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  DEFAULT_USER_PREFERENCES,
  InMemoryRideRepository,
  OfflineRoutesStore,
  PreferencesStore,
  SqliteRideRepository,
  createOfflineRoutesStore,
  createRideRepository,
  exportRideToGpx,
  type RideRecord,
  type SqliteBindPrimitive,
  type SqliteDatabaseAdapter,
} from '../src/storage';
import type { ComputedRoute } from '../src/maps/types';
import {
  LiveActivityController,
  NoopLiveActivityBridge,
  RideSessionRecorder,
  buildLiveActivitySnapshot,
  buildPermissionChecklist,
  checkRidePermissions,
  requestRidePermissions,
  setRideKeepAwake,
  type AndroidRuntimePermission,
  type KeepAwakeAdapter,
  type PermissionsAndroidAdapter,
} from '../src/services';
import type { ScooterTelemetry } from '../src/telemetry/types';

function makeTelemetry(overrides: Partial<ScooterTelemetry> = {}): ScooterTelemetry {
  return {
    timestampMs: 1_700_000_000_000,
    brand: 'ninebot',
    driverName: 'Ninebot Max G30',
    source: 'simulator',
    speedKmh: 22.5,
    odometerKm: 120.4,
    tripKm: 0,
    batteryPercent: 84,
    packVoltageV: 39.8,
    currentA: 7.5,
    tempC: 29,
    estimatedRangeKm: 34,
    rideMode: 'Sport',
    errorCode: 0,
    encryptedSession: true,
    ...overrides,
  };
}

function makeRide(overrides: Partial<RideRecord> = {}): RideRecord {
  return {
    id: 'ride-1',
    startedAtMs: 1_700_000_000_000,
    endedAtMs: 1_700_000_600_000,
    brand: 'ninebot',
    source: 'simulator',
    scooterName: 'Ninebot Max G30',
    odometerStartKm: 120.0,
    odometerEndKm: 125.0,
    tripDistanceKm: 5.0,
    maxSpeedKmh: 28.4,
    avgSpeedKmh: 21.2,
    batteryStartPercent: 85,
    batteryEndPercent: 72,
    destinationLabel: 'Central Park',
    trackPoints: [
      {
        latitude: 37.7749,
        longitude: -122.4194,
        timestampMs: 1_700_000_000_000,
        speedKmh: 18.5,
      },
      {
        latitude: 37.7759,
        longitude: -122.4184,
        timestampMs: 1_700_000_300_000,
        speedKmh: 24.0,
      },
    ],
    ...overrides,
  };
}

function makeComputedRoute(overrides: Partial<ComputedRoute> = {}): ComputedRoute {
  return {
    destinationLabel: 'Ferry Building',
    origin: { latitude: 37.7749, longitude: -122.4194 },
    destination: { latitude: 37.7955, longitude: -122.3937 },
    polyline: [
      { latitude: 37.7749, longitude: -122.4194 },
      { latitude: 37.7955, longitude: -122.3937 },
    ],
    distanceMeters: 3400,
    durationSeconds: 720,
    steps: [
      {
        instruction: 'Head northeast on Market St',
        maneuver: 'straight',
        distanceMeters: 3400,
        durationSeconds: 720,
        startLocation: { latitude: 37.7749, longitude: -122.4194 },
        endLocation: { latitude: 37.7955, longitude: -122.3937 },
      },
    ],
    source: 'google-routes-api',
    computedAtMs: 1_700_000_000_000,
    ...overrides,
  };
}

/**
 * Lightweight mock SQLite adapter supporting the exact tables and queries used by
 * SqliteRideRepository, PreferencesStore, and OfflineRoutesStore so SQL paths can be
 * tested in pure Node.
 */
function createMockSqliteAdapter(): SqliteDatabaseAdapter & {
  executedSchemas: string[];
} {
  const rides = new Map<string, Record<string, unknown>>();
  const preferences = new Map<string, { key: string; value_json: string; updated_at_ms: number }>();
  const offlineRoutes = new Map<string, Record<string, unknown>>();
  const offlineWaypoints = new Map<string, Record<string, unknown>>();
  const executedSchemas: string[] = [];

  return {
    executedSchemas,
    async execAsync(source: string): Promise<void> {
      executedSchemas.push(source);
    },
    async runAsync(source: string, params: SqliteBindPrimitive[]): Promise<unknown> {
      const sql = source.trim().toUpperCase();
      if (sql.startsWith('INSERT OR REPLACE INTO RIDES')) {
        const id = String(params[0]);
        rides.set(id, {
          id,
          started_at_ms: Number(params[1]),
          ended_at_ms: Number(params[2]),
          brand: String(params[3]),
          source: String(params[4]),
          scooter_name: String(params[5]),
          odometer_start_km: Number(params[6]),
          odometer_end_km: Number(params[7]),
          trip_distance_km: Number(params[8]),
          max_speed_kmh: Number(params[9]),
          avg_speed_kmh: Number(params[10]),
          battery_start_percent: params[11] === null ? null : Number(params[11]),
          battery_end_percent: params[12] === null ? null : Number(params[12]),
          destination_label: params[13] === null ? null : String(params[13]),
          track_points_json: String(params[14]),
        });
      } else if (sql.startsWith('DELETE FROM RIDES')) {
        rides.delete(String(params[0]));
      } else if (sql.startsWith('INSERT OR REPLACE INTO PREFERENCES')) {
        const key = String(params[0]);
        preferences.set(key, {
          key,
          value_json: String(params[1]),
          updated_at_ms: Number(params[2]),
        });
      } else if (sql.startsWith('DELETE FROM PREFERENCES')) {
        preferences.clear();
      } else if (sql.startsWith('INSERT OR REPLACE INTO OFFLINE_ROUTES')) {
        const id = String(params[0]);
        offlineRoutes.set(id, {
          id,
          label: String(params[1]),
          destination_key: String(params[2]),
          saved_at_ms: Number(params[3]),
          is_favorite: Number(params[4]),
          route_json: String(params[5]),
        });
      } else if (sql.startsWith('UPDATE OFFLINE_ROUTES SET IS_FAVORITE = ? WHERE ID = ?')) {
        const id = String(params[1]);
        const existing = offlineRoutes.get(id);
        if (existing) {
          existing.is_favorite = Number(params[0]);
        }
      } else if (sql.startsWith('DELETE FROM OFFLINE_ROUTES')) {
        offlineRoutes.delete(String(params[0]));
      } else if (sql.startsWith('INSERT OR REPLACE INTO OFFLINE_WAYPOINTS')) {
        const id = String(params[0]);
        offlineWaypoints.set(id, {
          id,
          label: String(params[1]),
          latitude: Number(params[2]),
          longitude: Number(params[3]),
          created_at_ms: Number(params[4]),
        });
      } else if (sql.startsWith('DELETE FROM OFFLINE_WAYPOINTS')) {
        offlineWaypoints.delete(String(params[0]));
      }
      return { changes: 1, lastInsertRowId: 1 };
    },
    async getFirstAsync<T>(source: string, params: SqliteBindPrimitive[]): Promise<T | null> {
      const sql = source.trim().toUpperCase();
      if (sql.includes('FROM RIDES WHERE ID = ?')) {
        const row = rides.get(String(params[0]));
        return (row ? { ...row } : null) as T | null;
      }
      if (sql.includes('FROM OFFLINE_ROUTES WHERE ID = ?')) {
        const row = offlineRoutes.get(String(params[0]));
        return (row ? { ...row } : null) as T | null;
      }
      if (sql.includes('COUNT(*) AS TOTALRIDES')) {
        const rows = Array.from(rides.values());
        if (rows.length === 0) {
          return {
            totalRides: 0,
            totalDistanceKm: 0,
            totalDurationMs: 0,
            maxSpeedKmh: 0,
            avgSpeedKmh: 0,
          } as T;
        }
        let totalDistanceKm = 0;
        let totalDurationMs = 0;
        let maxSpeedKmh = 0;
        let avgSum = 0;
        for (const r of rows) {
          totalDistanceKm += Number(r.trip_distance_km);
          totalDurationMs += Math.max(0, Number(r.ended_at_ms) - Number(r.started_at_ms));
          maxSpeedKmh = Math.max(maxSpeedKmh, Number(r.max_speed_kmh));
          avgSum += Number(r.avg_speed_kmh);
        }
        return {
          totalRides: rows.length,
          totalDistanceKm,
          totalDurationMs,
          maxSpeedKmh,
          avgSpeedKmh: avgSum / rows.length,
        } as T;
      }
      return null;
    },
    async getAllAsync<T>(source: string, params: SqliteBindPrimitive[] = []): Promise<T[]> {
      const sql = source.trim().toUpperCase();
      if (sql.includes('FROM RIDES')) {
        return Array.from(rides.values())
          .sort((a, b) => Number(b.started_at_ms) - Number(a.started_at_ms))
          .map((row) => ({ ...row })) as T[];
      }
      if (sql.includes('FROM PREFERENCES')) {
        return Array.from(preferences.values()).map((row) => ({ ...row })) as T[];
      }
      if (sql.includes('FROM OFFLINE_ROUTES WHERE DESTINATION_KEY = ?')) {
        const key = String(params[0]);
        return Array.from(offlineRoutes.values())
          .filter((row) => row.destination_key === key)
          .map((row) => ({ ...row })) as T[];
      }
      if (sql.includes('FROM OFFLINE_ROUTES')) {
        return Array.from(offlineRoutes.values()).map((row) => ({ ...row })) as T[];
      }
      if (sql.includes('FROM OFFLINE_WAYPOINTS')) {
        return Array.from(offlineWaypoints.values()).map((row) => ({ ...row })) as T[];
      }
      return [];
    },
  };
}

describe('RideRepository', () => {
  it('supports CRUD, sorting, defensive cloning, and summary stats in InMemoryRideRepository', async () => {
    const repo = new InMemoryRideRepository();
    await repo.init();

    const emptyStats = await repo.getSummaryStats();
    assert.deepEqual(emptyStats, {
      totalRides: 0,
      totalDistanceKm: 0,
      totalDurationMs: 0,
      maxSpeedKmh: 0,
      avgSpeedKmh: 0,
    });

    const olderRide = makeRide({
      id: 'ride-old',
      startedAtMs: 1_700_000_000_000,
      endedAtMs: 1_700_000_600_000,
      tripDistanceKm: 5.0,
      maxSpeedKmh: 26.0,
      avgSpeedKmh: 18.0,
    });
    const newerRide = makeRide({
      id: 'ride-new',
      startedAtMs: 1_700_001_000_000,
      endedAtMs: 1_700_001_900_000,
      tripDistanceKm: 10.0,
      maxSpeedKmh: 34.0,
      avgSpeedKmh: 24.0,
    });

    await repo.saveRide(olderRide);
    await repo.saveRide(newerRide);

    // Mutate caller object after saving to ensure defensive cloning
    olderRide.trackPoints.push({
      latitude: 0,
      longitude: 0,
      timestampMs: 0,
      speedKmh: 0,
    });

    const listed = await repo.listRides();
    assert.equal(listed.length, 2);
    assert.equal(listed[0]?.id, 'ride-new');
    assert.equal(listed[1]?.id, 'ride-old');
    assert.equal(listed[1]?.trackPoints.length, 2);

    const fetched = await repo.getRideById('ride-old');
    assert.ok(fetched);
    assert.equal(fetched.scooterName, 'Ninebot Max G30');

    // Upsert existing ride
    await repo.saveRide({ ...newerRide, maxSpeedKmh: 36.0 });
    const stats = await repo.getSummaryStats();
    assert.equal(stats.totalRides, 2);
    assert.equal(stats.totalDistanceKm, 15.0);
    assert.equal(stats.totalDurationMs, 600_000 + 900_000);
    assert.equal(stats.maxSpeedKmh, 36.0);
    assert.equal(stats.avgSpeedKmh, 21.0);

    await repo.deleteRide('ride-old');
    assert.equal(await repo.getRideById('ride-old'), null);
    assert.equal((await repo.listRides()).length, 1);
  });

  it('persists serialized trackpoints and summary columns via SqliteRideRepository', async () => {
    const mockDb = createMockSqliteAdapter();
    const repo = new SqliteRideRepository({ database: mockDb });
    await repo.init();

    assert.equal(mockDb.executedSchemas.length, 1);
    assert.match(mockDb.executedSchemas[0] ?? '', /CREATE TABLE IF NOT EXISTS rides/);
    assert.match(mockDb.executedSchemas[0] ?? '', /CREATE INDEX IF NOT EXISTS idx_rides_started_at/);

    const ride = makeRide({ id: 'sql-ride-1', destinationLabel: 'Ferry Building' });
    await repo.saveRide(ride);

    const fetched = await repo.getRideById('sql-ride-1');
    assert.deepEqual(fetched, ride);

    const stats = await repo.getSummaryStats();
    assert.equal(stats.totalRides, 1);
    assert.equal(stats.totalDistanceKm, 5.0);
    assert.equal(stats.maxSpeedKmh, 28.4);

    await repo.deleteRide('sql-ride-1');
    assert.equal(await repo.getRideById('sql-ride-1'), null);
  });

  it('falls back gracefully to in-memory storage in createRideRepository() when SQLite is unavailable', async () => {
    const repo = createRideRepository({
      openDatabase: async () => {
        throw new Error('SQLite unavailable in test');
      },
    });
    await repo.init();
    await repo.saveRide(makeRide({ id: 'fallback-1' }));
    const rides = await repo.listRides();
    assert.equal(rides.length, 1);
    assert.equal(rides[0]?.id, 'fallback-1');

    // Also test default Node environment factory without options
    const nodeRepo = createRideRepository();
    await nodeRepo.init();
    await nodeRepo.saveRide(makeRide({ id: 'node-1' }));
    assert.equal((await nodeRepo.getRideById('node-1'))?.id, 'node-1');
  });
});

describe('PreferencesStore', () => {
  it('loads defaults and merges partial updates in memory fallback', async () => {
    const store = new PreferencesStore();
    const initial = await store.loadPreferences();
    assert.deepEqual(initial, DEFAULT_USER_PREFERENCES);

    const updated = await store.savePreferences({
      distanceUnit: 'mi',
      hudLocked: true,
      hudPosition: { x: 24, y: 120 },
      highContrastMap: undefined,
    });

    assert.equal(updated.distanceUnit, 'mi');
    assert.equal(updated.hudLocked, true);
    assert.deepEqual(updated.hudPosition, { x: 24, y: 120 });
    assert.equal(updated.highContrastMap, DEFAULT_USER_PREFERENCES.highContrastMap);
    assert.equal(updated.keepScreenAwake, DEFAULT_USER_PREFERENCES.keepScreenAwake);

    const reloaded = await store.loadPreferences();
    assert.deepEqual(reloaded, updated);

    const reset = await store.resetPreferences();
    assert.deepEqual(reset, DEFAULT_USER_PREFERENCES);
  });

  it('persists preferences across store instances via SQLite key-value table', async () => {
    const mockDb = createMockSqliteAdapter();
    const storeA = new PreferencesStore({ database: mockDb, now: () => 12345 });
    await storeA.savePreferences({
      distanceUnit: 'mi',
      rangeReserveMarginKm: 6.5,
      hudCompact: true,
      autoEnableGpsBackup: false,
      gpsBackupOdometerKm: 184.25,
      gpsBackupBatteryPercent: 72.5,
      showLiveRiders: false,
      shareLiveLocation: true,
      liveRidersPollSeconds: 60,
    });

    const storeB = new PreferencesStore({ database: mockDb });
    const loaded = await storeB.loadPreferences();
    assert.equal(loaded.distanceUnit, 'mi');
    assert.equal(loaded.rangeReserveMarginKm, 6.5);
    assert.equal(loaded.hudCompact, true);
    assert.equal(loaded.autoEnableGpsBackup, false);
    assert.equal(loaded.gpsBackupOdometerKm, 184.25);
    assert.equal(loaded.gpsBackupBatteryPercent, 72.5);
    assert.equal(loaded.showLiveRiders, false);
    assert.equal(loaded.shareLiveLocation, true);
    assert.equal(loaded.liveRidersPollSeconds, 60);
    assert.equal(loaded.gpsBatteryCapacityWh, DEFAULT_USER_PREFERENCES.gpsBatteryCapacityWh);
  });

  it('sanitizes and resets autoEnableGpsBackup, gpsBackupOdometerKm, and gpsBackupBatteryPercent', async () => {
    const store = new PreferencesStore();

    // Negative odometer clamps to 0; out-of-range battery % clamps to [0, 100]
    const clampedHigh = await store.savePreferences({
      autoEnableGpsBackup: false,
      gpsBackupOdometerKm: -12,
      gpsBackupBatteryPercent: 145,
    });
    assert.equal(clampedHigh.autoEnableGpsBackup, false);
    assert.equal(clampedHigh.gpsBackupOdometerKm, 0);
    assert.equal(clampedHigh.gpsBackupBatteryPercent, 100);

    const clampedLow = await store.savePreferences({
      gpsBackupOdometerKm: 42.5,
      gpsBackupBatteryPercent: -8,
    });
    assert.equal(clampedLow.gpsBackupOdometerKm, 42.5);
    assert.equal(clampedLow.gpsBackupBatteryPercent, 0);

    // Non-finite values fall back to defaults cleanly
    const nonFinite = await store.savePreferences({
      gpsBackupOdometerKm: Number.NaN,
      gpsBackupBatteryPercent: Number.POSITIVE_INFINITY,
    });
    assert.equal(nonFinite.gpsBackupOdometerKm, DEFAULT_USER_PREFERENCES.gpsBackupOdometerKm);
    assert.equal(nonFinite.gpsBackupBatteryPercent, DEFAULT_USER_PREFERENCES.gpsBackupBatteryPercent);

    const reset = await store.resetPreferences();
    assert.equal(reset.autoEnableGpsBackup, DEFAULT_USER_PREFERENCES.autoEnableGpsBackup);
    assert.equal(reset.gpsBackupOdometerKm, DEFAULT_USER_PREFERENCES.gpsBackupOdometerKm);
    assert.equal(reset.gpsBackupBatteryPercent, DEFAULT_USER_PREFERENCES.gpsBackupBatteryPercent);
  });

  it('validates, clamps, persists, and resets live-rider preferences', async () => {
    const store = new PreferencesStore();
    const initial = await store.loadPreferences();
    assert.equal(initial.showLiveRiders, true);
    assert.equal(initial.shareLiveLocation, false);
    assert.equal(initial.liveRidersPollSeconds, 45);

    // Poll interval below 30s clamps up to 30
    const clampedMin = await store.savePreferences({
      showLiveRiders: false,
      shareLiveLocation: true,
      liveRidersPollSeconds: 10,
    });
    assert.equal(clampedMin.showLiveRiders, false);
    assert.equal(clampedMin.shareLiveLocation, true);
    assert.equal(clampedMin.liveRidersPollSeconds, 30);

    // Fractional poll interval rounds to nearest integer >= 30
    const rounded = await store.savePreferences({
      liveRidersPollSeconds: 59.6,
    });
    assert.equal(rounded.liveRidersPollSeconds, 60);

    // Non-finite value falls back to default 45
    const nonFinite = await store.savePreferences({
      liveRidersPollSeconds: Number.NaN,
    });
    assert.equal(
      nonFinite.liveRidersPollSeconds,
      DEFAULT_USER_PREFERENCES.liveRidersPollSeconds
    );

    const reset = await store.resetPreferences();
    assert.equal(reset.showLiveRiders, DEFAULT_USER_PREFERENCES.showLiveRiders);
    assert.equal(reset.shareLiveLocation, DEFAULT_USER_PREFERENCES.shareLiveLocation);
    assert.equal(
      reset.liveRidersPollSeconds,
      DEFAULT_USER_PREFERENCES.liveRidersPollSeconds
    );
  });
});

describe('OfflineRoutesStore', () => {
  it('deduplicates routes, keeps favorites, enforces maxAutoCached, and manages waypoints in memory fallback', async () => {
    const store = createOfflineRoutesStore();
    await store.init();
    assert.equal(store.backendKind, 'memory');

    // Favorite route saved early should never be evicted by maxAutoCached
    const fav = await store.saveRoute(
      makeComputedRoute({
        destinationLabel: 'Home Garage',
        destination: { latitude: 37.75, longitude: -122.43 },
        computedAtMs: 1_000,
      }),
      { isFavorite: true }
    );
    assert.equal(fav.isFavorite, true);

    // Re-saving the same destination label/coords deduplicates and preserves favorite status
    const favUpdated = await store.saveRoute(
      makeComputedRoute({
        destinationLabel: '  home garage  ',
        destination: { latitude: 37.75001, longitude: -122.43001 },
        distanceMeters: 4100,
        computedAtMs: 2_000,
      })
    );
    assert.equal(favUpdated.id, fav.id);
    assert.equal(favUpdated.isFavorite, true);
    assert.equal(favUpdated.route.distanceMeters, 4100);

    // Save 12 distinct non-favorite routes -> default maxAutoCached=10 retains latest 10 + 1 favorite = 11 total
    for (let i = 1; i <= 12; i++) {
      await store.saveRoute(
        makeComputedRoute({
          destinationLabel: `Stop ${i}`,
          destination: { latitude: 37.76 + i * 0.002, longitude: -122.41 },
          computedAtMs: 10_000 + i * 100,
        })
      );
    }

    const listed = await store.listSavedRoutes();
    assert.equal(listed.length, 11);
    // Favorite appears first, followed by Stop 12 down to Stop 3 (Stop 1 & 2 evicted)
    assert.equal(listed[0]?.id, fav.id);
    assert.equal(listed[1]?.label, 'Stop 12');
    assert.equal(listed[10]?.label, 'Stop 3');
    assert.equal(listed.some((r) => r.label === 'Stop 1' || r.label === 'Stop 2'), false);

    // Toggle favorite on Stop 12 -> moves to favorites, and toggle on unknown returns null
    const stop12 = listed[1];
    assert.ok(stop12);
    const toggled = await store.toggleFavorite(stop12.id);
    assert.equal(toggled?.isFavorite, true);
    assert.equal(await store.toggleFavorite('missing-id'), null);

    // Custom maxAutoCached=2 retains all favorites + 2 newest non-favorites
    await store.saveRoute(
      makeComputedRoute({
        destinationLabel: 'Newest Spot',
        destination: { latitude: 37.81, longitude: -122.45 },
        computedAtMs: 50_000,
      }),
      { maxAutoCached: 2 }
    );
    const trimmed = await store.listSavedRoutes();
    const favoritesCount = trimmed.filter((r) => r.isFavorite).length;
    const cachedCount = trimmed.filter((r) => !r.isFavorite).length;
    assert.equal(favoritesCount, 2);
    assert.equal(cachedCount, 2);

    await store.deleteSavedRoute(fav.id);
    assert.equal((await store.listSavedRoutes()).some((r) => r.id === fav.id), false);

    // Offline waypoints CRUD
    const wp1 = await store.saveWaypoint({
      label: 'Repair Station',
      coordinate: { latitude: 37.775, longitude: -122.419 },
      createdAtMs: 1000,
    });
    const wp2 = await store.saveWaypoint({
      id: 'wp-custom',
      label: 'Supercharger Outlet',
      coordinate: { latitude: 37.781, longitude: -122.405 },
      createdAtMs: 2000,
    });
    const waypoints = await store.listWaypoints();
    assert.equal(waypoints.length, 2);
    assert.equal(waypoints[0]?.id, 'wp-custom');
    assert.equal(waypoints[1]?.id, wp1.id);

    await store.deleteWaypoint(wp2.id);
    const afterDelete = await store.listWaypoints();
    assert.equal(afterDelete.length, 1);
    assert.equal(afterDelete[0]?.id, wp1.id);
  });

  it('persists routes and waypoints via SQLite offline_routes and offline_waypoints tables', async () => {
    const mockDb = createMockSqliteAdapter();
    const storeA = new OfflineRoutesStore({ database: mockDb, now: () => 5000 });
    await storeA.init();
    assert.equal(storeA.backendKind, 'sqlite');
    assert.match(mockDb.executedSchemas[0] ?? '', /CREATE TABLE IF NOT EXISTS offline_routes/);
    assert.match(mockDb.executedSchemas[0] ?? '', /CREATE TABLE IF NOT EXISTS offline_waypoints/);

    const saved = await storeA.saveRoute(
      makeComputedRoute({
        destinationLabel: 'Golden Gate Park',
        destination: { latitude: 37.7726, longitude: -122.4602 },
        computedAtMs: 8000,
      })
    );
    await storeA.toggleFavorite(saved.id);
    await storeA.saveWaypoint({
      id: 'wp-sql-1',
      label: 'Ferry Dock',
      coordinate: { latitude: 37.7955, longitude: -122.3937 },
      createdAtMs: 9000,
    });

    // Load from a second store instance sharing the same SQLite database
    const storeB = createOfflineRoutesStore({ database: mockDb });
    const routes = await storeB.listSavedRoutes();
    assert.equal(routes.length, 1);
    assert.equal(routes[0]?.id, saved.id);
    assert.equal(routes[0]?.isFavorite, true);
    assert.equal(routes[0]?.route.destinationLabel, 'Golden Gate Park');

    const waypoints = await storeB.listWaypoints();
    assert.equal(waypoints.length, 1);
    assert.equal(waypoints[0]?.id, 'wp-sql-1');
    assert.equal(waypoints[0]?.label, 'Ferry Dock');

    // Fallback gracefully when openDatabase rejects
    const fallbackStore = createOfflineRoutesStore({
      openDatabase: async () => {
        throw new Error('SQLite unavailable');
      },
    });
    await fallbackStore.init();
    assert.equal(fallbackStore.backendKind, 'memory');
    await fallbackStore.saveRoute(makeComputedRoute({ destinationLabel: 'Backup Route' }));
    assert.equal((await fallbackStore.listSavedRoutes()).length, 1);
  });
});

describe('gpxExporter', () => {
  it('exports valid GPX 1.1 XML with metadata, bounds, elevation, timestamp, speed extension, and XML escaping', () => {
    const ride = makeRide({
      scooterName: 'G30 & "Max" <Pro>',
      destinationLabel: "Bob's Cafe & Bakery",
      trackPoints: [
        {
          latitude: 37.7749,
          longitude: -122.4194,
          timestampMs: 1_700_000_000_000,
          speedKmh: 21.6,
        },
        {
          latitude: 37.7755,
          longitude: -122.418,
          timestampMs: 1_700_000_005_000,
          speedKmh: 25.2,
        },
      ],
    });

    const gpx = exportRideToGpx(ride);

    assert.match(gpx, /^<\?xml version="1\.0" encoding="UTF-8"\?>/);
    assert.match(gpx, /<gpx version="1\.1" creator="ScooterMaps" xmlns="http:\/\/www\.topografix\.com\/GPX\/1\/1"/);
    assert.match(
      gpx,
      /<name>G30 &amp; &quot;Max&quot; &lt;Pro&gt; -&gt; Bob&apos;s Cafe &amp; Bakery<\/name>/
    );
    assert.match(gpx, /<bounds minlat="37\.774900" minlon="-122\.419400" maxlat="37\.775500" maxlon="-122\.418000" \/>/);
    assert.match(gpx, /<trkpt lat="37\.774900" lon="-122\.419400">/);
    assert.match(gpx, /<ele>0\.0<\/ele>/);
    assert.match(gpx, /<time>2023-11-14T22:13:20\.000Z<\/time>/);
    assert.match(gpx, /<scootermaps:speedKmh>21\.60<\/scootermaps:speedKmh>/);
    assert.match(gpx, /<scootermaps:speedMs>6\.00<\/scootermaps:speedMs>/);
    assert.doesNotMatch(gpx, /Bob's/);
    assert.doesNotMatch(gpx, /<Pro>/);
  });

  it('handles rides with zero trackpoints gracefully', () => {
    const gpx = exportRideToGpx(makeRide({ trackPoints: [] }));
    assert.match(gpx, /<trkseg><\/trkseg>/);
    assert.doesNotMatch(gpx, /<bounds/);
  });
});

describe('permissionsService', () => {
  it('builds Android 12+ and iOS checklists accurately', () => {
    const androidItems = buildPermissionChecklist('android');
    assert.deepEqual(
      androidItems.map((i) => i.id),
      [
        'bluetooth-scan',
        'bluetooth-connect',
        'fine-location',
        'notifications',
        'battery-optimization',
      ]
    );
    const batteryItem = androidItems.find((i) => i.id === 'battery-optimization');
    assert.equal(batteryItem?.status, 'manual-check');

    const legacyAndroidItems = buildPermissionChecklist({
      platform: 'android',
      androidApiLevel: 29,
    });
    assert.equal(
      legacyAndroidItems.find((i) => i.id === 'bluetooth-scan')?.status,
      'granted'
    );
    assert.equal(
      legacyAndroidItems.find((i) => i.id === 'notifications')?.status,
      'granted'
    );

    const iosItems = buildPermissionChecklist('ios');
    assert.deepEqual(
      iosItems.map((i) => i.id),
      ['bluetooth-connect', 'fine-location']
    );
    assert.match(iosItems[0]?.label ?? '', /Bluetooth Always/);
    assert.match(iosItems[1]?.label ?? '', /Location When In Use/);
  });

  it('runs safely in pure Node and maps runtime Android/Expo permissions cleanly', async () => {
    const nodeCheck = await checkRidePermissions();
    assert.equal(nodeCheck.platform, 'web');
    assert.equal(nodeCheck.items.length, 1);

    const nodeRequest = await requestRidePermissions();
    assert.equal(nodeRequest.platform, 'web');

    const mockPermissionsAndroid: PermissionsAndroidAdapter = {
      PERMISSIONS: {
        BLUETOOTH_SCAN: 'android.permission.BLUETOOTH_SCAN',
        BLUETOOTH_CONNECT: 'android.permission.BLUETOOTH_CONNECT',
        ACCESS_FINE_LOCATION: 'android.permission.ACCESS_FINE_LOCATION',
        POST_NOTIFICATIONS: 'android.permission.POST_NOTIFICATIONS',
      },
      RESULTS: {
        GRANTED: 'granted',
        DENIED: 'denied',
        NEVER_ASK_AGAIN: 'never_ask_again',
      },
      async check(): Promise<boolean> {
        return true;
      },
      async requestMultiple(
        permissions: AndroidRuntimePermission[]
      ): Promise<Partial<Record<AndroidRuntimePermission, string>>> {
        const result: Partial<Record<AndroidRuntimePermission, string>> = {};
        for (const perm of permissions) {
          result[perm] =
            perm === 'android.permission.POST_NOTIFICATIONS' ? 'never_ask_again' : 'granted';
        }
        return result;
      },
    };

    const androidDeniedResult = await requestRidePermissions({
      platform: 'android',
      androidApiLevel: 34,
      permissionsAndroid: mockPermissionsAndroid,
      expoLocation: {
        async getForegroundPermissionsAsync() {
          return { status: 'granted' };
        },
        async requestForegroundPermissionsAsync() {
          return { status: 'granted' };
        },
      },
    });

    assert.equal(androidDeniedResult.allRequiredGranted, false);
    assert.deepEqual(androidDeniedResult.missingRequiredIds, ['notifications']);
    assert.equal(
      androidDeniedResult.items.find((i) => i.id === 'fine-location')?.status,
      'granted'
    );

    // When all runtime permissions are granted, manual-check battery optimization does not block allRequiredGranted
    const androidGrantedResult = await checkRidePermissions({
      platform: 'android',
      androidApiLevel: 34,
      permissionsAndroid: mockPermissionsAndroid,
    });
    assert.equal(androidGrantedResult.allRequiredGranted, true);
    assert.deepEqual(androidGrantedResult.missingRequiredIds, []);
  });
});

describe('rideForegroundService', () => {
  it('records ride lifecycle, computes avg/max speed, odometer, battery, throttled trackpoints, and toggles keep-awake', async () => {
    const keepAwakeEvents: string[] = [];
    const adapter: KeepAwakeAdapter = {
      async activate(tag?: string) {
        keepAwakeEvents.push(`activate:${tag ?? 'default'}`);
      },
      async deactivate(tag?: string) {
        keepAwakeEvents.push(`deactivate:${tag ?? 'default'}`);
      },
    };

    let currentNow = 1_700_000_000_000;
    const recorder = new RideSessionRecorder({
      trackPointMinIntervalMs: 2000,
      keepAwakeAdapter: adapter,
      now: () => currentNow,
    });

    const startedState = await recorder.startRide({
      id: 'ride-rec-1',
      destinationLabel: 'Downtown Plaza',
    });
    assert.equal(startedState.active, true);
    assert.equal(startedState.keepAwakeEnabled, true);
    assert.deepEqual(keepAwakeEvents, ['activate:scootermaps-active-ride']);

    // Feed telemetry frames (speeds: 10, 20, 30 -> avg = 20, max = 30)
    recorder.ingestTelemetry(
      makeTelemetry({
        timestampMs: 1_700_000_001_000,
        speedKmh: 10,
        odometerKm: 500.0,
        batteryPercent: 90,
      })
    );
    recorder.ingestLocation({
      latitude: 37.7749,
      longitude: -122.4194,
      timestampMs: 1_700_000_001_000,
    });
    // Within 2000ms throttle window -> should be skipped from trackPoints
    recorder.ingestLocation({
      latitude: 37.775,
      longitude: -122.4193,
      timestampMs: 1_700_000_002_000,
    });

    recorder.ingestTelemetry(
      makeTelemetry({
        timestampMs: 1_700_000_003_500,
        speedKmh: 20,
        odometerKm: 500.8,
        batteryPercent: 88,
      })
    );
    // Past 2000ms throttle window -> recorded with speedKmh = 20 from telemetry
    recorder.ingestLocation({
      latitude: 37.7755,
      longitude: -122.4185,
      timestampMs: 1_700_000_003_500,
    });

    recorder.ingestTelemetry(
      makeTelemetry({
        timestampMs: 1_700_000_006_000,
        speedKmh: 30,
        odometerKm: 501.5,
        batteryPercent: 85,
      })
    );

    const midState = recorder.getState();
    assert.equal(midState.pointsRecorded, 2);
    assert.equal(midState.lastTelemetry?.speedKmh, 30);

    currentNow = 1_700_000_010_000;
    const completed = await recorder.stopRide();

    assert.equal(completed.id, 'ride-rec-1');
    assert.equal(completed.startedAtMs, 1_700_000_000_000);
    assert.equal(completed.endedAtMs, 1_700_000_010_000);
    assert.equal(completed.avgSpeedKmh, 20);
    assert.equal(completed.maxSpeedKmh, 30);
    assert.equal(completed.odometerStartKm, 500.0);
    assert.equal(completed.odometerEndKm, 501.5);
    assert.equal(completed.tripDistanceKm, 1.5);
    assert.equal(completed.batteryStartPercent, 90);
    assert.equal(completed.batteryEndPercent, 85);
    assert.equal(completed.destinationLabel, 'Downtown Plaza');
    assert.equal(completed.trackPoints.length, 2);
    assert.equal(completed.trackPoints[0]?.speedKmh, 10);
    assert.equal(completed.trackPoints[1]?.speedKmh, 20);

    assert.equal(recorder.getState().active, false);
    assert.deepEqual(keepAwakeEvents, [
      'activate:scootermaps-active-ride',
      'deactivate:scootermaps-active-ride',
    ]);
  });

  it('safely handles keep-awake in pure Node and validates invalid start/stop transitions', async () => {
    const awakeResult = await setRideKeepAwake(true);
    assert.equal(awakeResult, false);

    const recorder = new RideSessionRecorder();
    await assert.rejects(() => recorder.stopRide(), /no active ride session/i);

    await recorder.startRide({ startedAtMs: 1000, keepScreenAwake: false });
    await assert.rejects(() => recorder.startRide(), /already active/i);
    await recorder.stopRide(2000);
  });

  it('computes GPS Haversine distance and location speeds when no BLE telemetry is received', async () => {
    const recorder = new RideSessionRecorder({ trackPointMinIntervalMs: 0 });
    await recorder.startRide({
      id: 'gps-only-1',
      startedAtMs: 1_700_000_000_000,
      keepScreenAwake: false,
    });

    // ~1.112 km north along meridian (0.01 deg latitude)
    recorder.ingestLocation({
      latitude: 37.77,
      longitude: -122.42,
      timestampMs: 1_700_000_000_000,
      speedKmh: 16,
    });
    recorder.ingestLocation({
      latitude: 37.78,
      longitude: -122.42,
      timestampMs: 1_700_000_180_000,
      speedKmh: 24,
    });

    const ride = await recorder.stopRide(1_700_000_180_000);
    assert.equal(ride.brand, 'gps-fallback');
    assert.equal(ride.source, 'gps-fallback');
    assert.equal(ride.batteryStartPercent, null);
    assert.equal(ride.batteryEndPercent, null);
    assert.equal(ride.avgSpeedKmh, 20);
    assert.equal(ride.maxSpeedKmh, 24);
    assert.ok(ride.tripDistanceKm > 1.1 && ride.tripDistanceKm < 1.13);
    assert.equal(ride.odometerStartKm, 0);
    assert.equal(ride.odometerEndKm, ride.tripDistanceKm);
  });
});

describe('liveActivityService', () => {
  it('formats LiveActivitySnapshot accurately in km and mi', () => {
    const telemetry = makeTelemetry({
      brand: 'ninebot',
      speedKmh: 32.18688, // exact 20.0 mph
      odometerKm: 160.9344, // exact 100.0 mi
      batteryPercent: 76.4,
      timestampMs: 1_700_000_123_000,
    });

    const kmSnapshot = buildLiveActivitySnapshot({
      isActive: true,
      telemetry,
      distanceUnit: 'km',
      nextTurnText: '  Turn right onto Market St  ',
      etaSeconds: 900,
    });

    assert.equal(kmSnapshot.isActive, true);
    assert.equal(kmSnapshot.brand, 'ninebot');
    assert.equal(kmSnapshot.speedDisplay, '32.2 km/h');
    assert.equal(kmSnapshot.odometerDisplay, '160.9 km');
    assert.equal(kmSnapshot.batteryPercent, 76);
    assert.equal(kmSnapshot.nextTurnText, 'Turn right onto Market St');
    assert.equal(kmSnapshot.etaText, '15 min');
    assert.equal(kmSnapshot.updatedAtMs, 1_700_000_123_000);

    const miSnapshot = buildLiveActivitySnapshot({
      isActive: true,
      telemetry,
      distanceUnit: 'mi',
      etaSeconds: 4500, // 75 min -> 1h 15m
      updatedAtMs: 555,
    });

    assert.equal(miSnapshot.speedDisplay, '20.0 mph');
    assert.equal(miSnapshot.odometerDisplay, '100.0 mi');
    assert.equal(miSnapshot.etaText, '1h 15m');
    assert.equal(miSnapshot.nextTurnText, null);
    assert.equal(miSnapshot.updatedAtMs, 555);

    const nullSnapshot = buildLiveActivitySnapshot({
      isActive: false,
      telemetry: null,
      distanceUnit: 'km',
      updatedAtMs: 999,
    });
    assert.equal(nullSnapshot.speedDisplay, '0.0 km/h');
    assert.equal(nullSnapshot.odometerDisplay, '0.0 km');
    assert.equal(nullSnapshot.batteryPercent, null);
    assert.equal(nullSnapshot.etaText, null);
  });

  it('publishes and stops snapshots safely through LiveActivityController in Node', async () => {
    const bridge = new NoopLiveActivityBridge();
    const controller = new LiveActivityController(bridge);

    await controller.publish({
      isActive: true,
      telemetry: makeTelemetry({ speedKmh: 25, odometerKm: 50 }),
      distanceUnit: 'km',
      etaSeconds: 45,
      updatedAtMs: 100,
    });
    assert.equal(bridge.isRunning(), true);
    assert.equal(bridge.getLastSnapshot()?.etaText, '< 1 min');

    await controller.publish({
      isActive: true,
      telemetry: makeTelemetry({ speedKmh: 28, odometerKm: 51 }),
      distanceUnit: 'km',
      etaText: 'Arriving soon',
      updatedAtMs: 200,
    });
    assert.equal(bridge.getLastSnapshot()?.speedDisplay, '28.0 km/h');
    assert.equal(bridge.getLastSnapshot()?.etaText, 'Arriving soon');

    await controller.stop();
    assert.equal(bridge.isRunning(), false);
    assert.equal(bridge.getLastSnapshot()?.isActive, false);
  });
});
