import type { ScooterBrandId, TelemetrySourceKind } from '../telemetry/types';
import {
  resolveSqliteDatabase,
  type SqliteDatabaseAdapter,
  type SqliteOpenOptions,
} from './sqliteAdapter';
import type { RideRecord } from './types';

export interface RideSummaryStats {
  totalRides: number;
  totalDistanceKm: number;
  totalDurationMs: number;
  maxSpeedKmh: number;
  avgSpeedKmh: number;
}

export interface RideRepository {
  init(): Promise<void>;
  saveRide(ride: RideRecord): Promise<void>;
  listRides(): Promise<RideRecord[]>;
  getRideById(id: string): Promise<RideRecord | null>;
  deleteRide(id: string): Promise<void>;
  getSummaryStats(): Promise<RideSummaryStats>;
}

const EMPTY_STATS: RideSummaryStats = {
  totalRides: 0,
  totalDistanceKm: 0,
  totalDurationMs: 0,
  maxSpeedKmh: 0,
  avgSpeedKmh: 0,
};

const RIDES_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS rides (
  id TEXT PRIMARY KEY NOT NULL,
  started_at_ms INTEGER NOT NULL,
  ended_at_ms INTEGER NOT NULL,
  brand TEXT NOT NULL,
  source TEXT NOT NULL,
  scooter_name TEXT NOT NULL,
  odometer_start_km REAL NOT NULL,
  odometer_end_km REAL NOT NULL,
  trip_distance_km REAL NOT NULL,
  max_speed_kmh REAL NOT NULL,
  avg_speed_kmh REAL NOT NULL,
  battery_start_percent REAL,
  battery_end_percent REAL,
  destination_label TEXT,
  track_points_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rides_started_at ON rides (started_at_ms DESC);
CREATE INDEX IF NOT EXISTS idx_rides_brand ON rides (brand);
`;

const UPSERT_RIDE_SQL = `
INSERT OR REPLACE INTO rides (
  id,
  started_at_ms,
  ended_at_ms,
  brand,
  source,
  scooter_name,
  odometer_start_km,
  odometer_end_km,
  trip_distance_km,
  max_speed_kmh,
  avg_speed_kmh,
  battery_start_percent,
  battery_end_percent,
  destination_label,
  track_points_json
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
`;

const SUMMARY_STATS_SQL = `
SELECT
  COUNT(*) AS totalRides,
  COALESCE(SUM(trip_distance_km), 0) AS totalDistanceKm,
  COALESCE(SUM(CASE WHEN ended_at_ms > started_at_ms THEN ended_at_ms - started_at_ms ELSE 0 END), 0) AS totalDurationMs,
  COALESCE(MAX(max_speed_kmh), 0) AS maxSpeedKmh,
  COALESCE(AVG(avg_speed_kmh), 0) AS avgSpeedKmh
FROM rides;
`;

interface RideRow {
  id: string;
  started_at_ms: number;
  ended_at_ms: number;
  brand: string;
  source: string;
  scooter_name: string;
  odometer_start_km: number;
  odometer_end_km: number;
  trip_distance_km: number;
  max_speed_kmh: number;
  avg_speed_kmh: number;
  battery_start_percent: number | null;
  battery_end_percent: number | null;
  destination_label: string | null;
  track_points_json: string;
}

interface SummaryRow {
  totalRides: number | null;
  totalDistanceKm: number | null;
  totalDurationMs: number | null;
  maxSpeedKmh: number | null;
  avgSpeedKmh: number | null;
}

function cloneRideRecord(ride: RideRecord): RideRecord {
  return {
    ...ride,
    trackPoints: ride.trackPoints.map((point) => ({
      latitude: point.latitude,
      longitude: point.longitude,
      timestampMs: point.timestampMs,
      speedKmh: point.speedKmh,
    })),
  };
}

function parseTrackPointsJson(raw: string): RideRecord['trackPoints'] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    const result: RideRecord['trackPoints'] = [];
    for (const item of parsed) {
      if (typeof item !== 'object' || item === null) {
        continue;
      }
      const record = item as Record<string, unknown>;
      if (
        typeof record.latitude === 'number' &&
        Number.isFinite(record.latitude) &&
        typeof record.longitude === 'number' &&
        Number.isFinite(record.longitude) &&
        typeof record.timestampMs === 'number' &&
        Number.isFinite(record.timestampMs) &&
        typeof record.speedKmh === 'number' &&
        Number.isFinite(record.speedKmh)
      ) {
        result.push({
          latitude: record.latitude,
          longitude: record.longitude,
          timestampMs: record.timestampMs,
          speedKmh: record.speedKmh,
        });
      }
    }
    return result;
  } catch {
    return [];
  }
}

function rowToRideRecord(row: RideRow): RideRecord {
  return {
    id: row.id,
    startedAtMs: row.started_at_ms,
    endedAtMs: row.ended_at_ms,
    brand: row.brand as ScooterBrandId,
    source: row.source as TelemetrySourceKind,
    scooterName: row.scooter_name,
    odometerStartKm: row.odometer_start_km,
    odometerEndKm: row.odometer_end_km,
    tripDistanceKm: row.trip_distance_km,
    maxSpeedKmh: row.max_speed_kmh,
    avgSpeedKmh: row.avg_speed_kmh,
    batteryStartPercent: row.battery_start_percent,
    batteryEndPercent: row.battery_end_percent,
    destinationLabel: row.destination_label,
    trackPoints: parseTrackPointsJson(row.track_points_json),
  };
}

function computeSummaryStats(rides: readonly RideRecord[]): RideSummaryStats {
  if (rides.length === 0) {
    return { ...EMPTY_STATS };
  }

  let totalDistanceKm = 0;
  let totalDurationMs = 0;
  let maxSpeedKmh = 0;
  let avgSpeedSum = 0;

  for (const ride of rides) {
    totalDistanceKm += ride.tripDistanceKm;
    totalDurationMs += Math.max(0, ride.endedAtMs - ride.startedAtMs);
    if (ride.maxSpeedKmh > maxSpeedKmh) {
      maxSpeedKmh = ride.maxSpeedKmh;
    }
    avgSpeedSum += ride.avgSpeedKmh;
  }

  return {
    totalRides: rides.length,
    totalDistanceKm,
    totalDurationMs,
    maxSpeedKmh,
    avgSpeedKmh: avgSpeedSum / rides.length,
  };
}

/**
 * In-memory RideRepository implementation for Node tests, web fallback, and offline sessions.
 */
export class InMemoryRideRepository implements RideRepository {
  private readonly rides = new Map<string, RideRecord>();
  private initialized = false;

  async init(): Promise<void> {
    this.initialized = true;
  }

  async saveRide(ride: RideRecord): Promise<void> {
    if (!this.initialized) {
      await this.init();
    }
    this.rides.set(ride.id, cloneRideRecord(ride));
  }

  async listRides(): Promise<RideRecord[]> {
    if (!this.initialized) {
      await this.init();
    }
    return Array.from(this.rides.values())
      .sort((a, b) => {
        if (b.startedAtMs !== a.startedAtMs) {
          return b.startedAtMs - a.startedAtMs;
        }
        return b.id.localeCompare(a.id);
      })
      .map(cloneRideRecord);
  }

  async getRideById(id: string): Promise<RideRecord | null> {
    if (!this.initialized) {
      await this.init();
    }
    const found = this.rides.get(id);
    return found ? cloneRideRecord(found) : null;
  }

  async deleteRide(id: string): Promise<void> {
    if (!this.initialized) {
      await this.init();
    }
    this.rides.delete(id);
  }

  async getSummaryStats(): Promise<RideSummaryStats> {
    if (!this.initialized) {
      await this.init();
    }
    return computeSummaryStats(Array.from(this.rides.values()));
  }
}

/**
 * SQLite-backed RideRepository using expo-sqlite with indexed summary columns
 * and JSON-serialized trackpoints.
 */
export class SqliteRideRepository implements RideRepository {
  private db: SqliteDatabaseAdapter | null = null;
  private initPromise: Promise<SqliteDatabaseAdapter> | null = null;
  private readonly options: SqliteOpenOptions;

  constructor(options: SqliteOpenOptions = {}) {
    this.options = options;
  }

  async init(): Promise<void> {
    await this.ensureDb();
  }

  private async ensureDb(): Promise<SqliteDatabaseAdapter> {
    if (this.db) {
      return this.db;
    }
    if (!this.initPromise) {
      this.initPromise = (async () => {
        const db = await resolveSqliteDatabase(this.options);
        if (!db) {
          throw new Error('SQLite database is unavailable in the current runtime.');
        }
        await db.execAsync(RIDES_SCHEMA_SQL);
        this.db = db;
        return db;
      })();
    }
    try {
      return await this.initPromise;
    } catch (error) {
      this.initPromise = null;
      throw error;
    }
  }

  async saveRide(ride: RideRecord): Promise<void> {
    const db = await this.ensureDb();
    await db.runAsync(UPSERT_RIDE_SQL, [
      ride.id,
      ride.startedAtMs,
      ride.endedAtMs,
      ride.brand,
      ride.source,
      ride.scooterName,
      ride.odometerStartKm,
      ride.odometerEndKm,
      ride.tripDistanceKm,
      ride.maxSpeedKmh,
      ride.avgSpeedKmh,
      ride.batteryStartPercent,
      ride.batteryEndPercent,
      ride.destinationLabel,
      JSON.stringify(ride.trackPoints),
    ]);
  }

  async listRides(): Promise<RideRecord[]> {
    const db = await this.ensureDb();
    const rows = await db.getAllAsync<RideRow>(
      'SELECT * FROM rides ORDER BY started_at_ms DESC, id DESC;',
      []
    );
    return rows.map(rowToRideRecord);
  }

  async getRideById(id: string): Promise<RideRecord | null> {
    const db = await this.ensureDb();
    const row = await db.getFirstAsync<RideRow>(
      'SELECT * FROM rides WHERE id = ? LIMIT 1;',
      [id]
    );
    return row ? rowToRideRecord(row) : null;
  }

  async deleteRide(id: string): Promise<void> {
    const db = await this.ensureDb();
    await db.runAsync('DELETE FROM rides WHERE id = ?;', [id]);
  }

  async getSummaryStats(): Promise<RideSummaryStats> {
    const db = await this.ensureDb();
    const row = await db.getFirstAsync<SummaryRow>(SUMMARY_STATS_SQL, []);
    if (!row || !row.totalRides) {
      return { ...EMPTY_STATS };
    }
    return {
      totalRides: row.totalRides,
      totalDistanceKm: row.totalDistanceKm ?? 0,
      totalDurationMs: row.totalDurationMs ?? 0,
      maxSpeedKmh: row.maxSpeedKmh ?? 0,
      avgSpeedKmh: row.avgSpeedKmh ?? 0,
    };
  }
}

/**
 * Adaptive RideRepository wrapper that selects SQLite when available during init()
 * and falls back gracefully to InMemoryRideRepository otherwise.
 */
class FallbackRideRepository implements RideRepository {
  private activeRepo: RideRepository | null = null;
  private initPromise: Promise<RideRepository> | null = null;
  private readonly options: SqliteOpenOptions;

  constructor(options: SqliteOpenOptions = {}) {
    this.options = options;
  }

  get backendKind(): 'sqlite' | 'memory' | 'uninitialized' {
    if (!this.activeRepo) {
      return 'uninitialized';
    }
    return this.activeRepo instanceof SqliteRideRepository ? 'sqlite' : 'memory';
  }

  async init(): Promise<void> {
    await this.ensureReady();
  }

  private async ensureReady(): Promise<RideRepository> {
    if (this.activeRepo) {
      return this.activeRepo;
    }
    if (!this.initPromise) {
      this.initPromise = (async () => {
        const sqliteRepo = new SqliteRideRepository(this.options);
        try {
          await sqliteRepo.init();
          this.activeRepo = sqliteRepo;
          return sqliteRepo;
        } catch {
          const memoryRepo = new InMemoryRideRepository();
          await memoryRepo.init();
          this.activeRepo = memoryRepo;
          return memoryRepo;
        }
      })();
    }
    return this.initPromise;
  }

  async saveRide(ride: RideRecord): Promise<void> {
    const repo = await this.ensureReady();
    await repo.saveRide(ride);
  }

  async listRides(): Promise<RideRecord[]> {
    const repo = await this.ensureReady();
    return repo.listRides();
  }

  async getRideById(id: string): Promise<RideRecord | null> {
    const repo = await this.ensureReady();
    return repo.getRideById(id);
  }

  async deleteRide(id: string): Promise<void> {
    const repo = await this.ensureReady();
    await repo.deleteRide(id);
  }

  async getSummaryStats(): Promise<RideSummaryStats> {
    const repo = await this.ensureReady();
    return repo.getSummaryStats();
  }
}

/**
 * Factory creating a RideRepository backed by SQLite when available and falling back
 * gracefully to an in-memory store on Node or unsupported web environments.
 */
export function createRideRepository(options: SqliteOpenOptions = {}): RideRepository {
  return new FallbackRideRepository(options);
}
