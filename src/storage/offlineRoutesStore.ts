import type { ComputedRoute, RouteStep } from '../maps/types';
import {
  resolveSqliteDatabase,
  type SqliteDatabaseAdapter,
  type SqliteOpenOptions,
} from './sqliteAdapter';
import type { OfflineWaypoint, RouteCoordinate } from './types';

export interface OfflineSavedRoute {
  id: string;
  label: string;
  savedAtMs: number;
  isFavorite: boolean;
  route: ComputedRoute;
}

export interface SaveOfflineRouteOptions {
  isFavorite?: boolean;
  maxAutoCached?: number;
  savedAtMs?: number;
  id?: string;
  label?: string;
}

export type SaveOfflineWaypointInput = Omit<
  OfflineWaypoint,
  'id' | 'createdAtMs'
> & {
  id?: string;
  createdAtMs?: number;
};

export interface OfflineRoutesStoreOptions extends SqliteOpenOptions {
  now?: () => number;
  idGenerator?: (prefix: 'route' | 'waypoint', timestampMs: number) => string;
}

const DEFAULT_MAX_AUTO_CACHED = 10;

const OFFLINE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS offline_routes (
  id TEXT PRIMARY KEY NOT NULL,
  label TEXT NOT NULL,
  destination_key TEXT NOT NULL,
  saved_at_ms INTEGER NOT NULL,
  is_favorite INTEGER NOT NULL DEFAULT 0,
  route_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_offline_routes_saved_at ON offline_routes (saved_at_ms DESC);
CREATE INDEX IF NOT EXISTS idx_offline_routes_dest_key ON offline_routes (destination_key);

CREATE TABLE IF NOT EXISTS offline_waypoints (
  id TEXT PRIMARY KEY NOT NULL,
  label TEXT NOT NULL,
  latitude REAL NOT NULL,
  longitude REAL NOT NULL,
  created_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_offline_waypoints_created_at ON offline_waypoints (created_at_ms DESC);
`;

const UPSERT_OFFLINE_ROUTE_SQL = `
INSERT OR REPLACE INTO offline_routes (
  id,
  label,
  destination_key,
  saved_at_ms,
  is_favorite,
  route_json
) VALUES (?, ?, ?, ?, ?, ?);
`;

const UPSERT_OFFLINE_WAYPOINT_SQL = `
INSERT OR REPLACE INTO offline_waypoints (
  id,
  label,
  latitude,
  longitude,
  created_at_ms
) VALUES (?, ?, ?, ?, ?);
`;

interface OfflineRouteRow {
  id: string;
  label: string;
  destination_key: string;
  saved_at_ms: number;
  is_favorite: number;
  route_json: string;
}

interface OfflineWaypointRow {
  id: string;
  label: string;
  latitude: number;
  longitude: number;
  created_at_ms: number;
}

function cloneCoordinate(coord: RouteCoordinate): RouteCoordinate {
  return {
    latitude: coord.latitude,
    longitude: coord.longitude,
  };
}

function cloneStep(step: RouteStep): RouteStep {
  return {
    instruction: step.instruction,
    maneuver: step.maneuver,
    distanceMeters: step.distanceMeters,
    durationSeconds: step.durationSeconds,
    startLocation: cloneCoordinate(step.startLocation),
    endLocation: cloneCoordinate(step.endLocation),
  };
}

function cloneRoute(route: ComputedRoute): ComputedRoute {
  return {
    ...route,
    origin: cloneCoordinate(route.origin),
    destination: cloneCoordinate(route.destination),
    polyline: route.polyline.map(cloneCoordinate),
    steps: route.steps.map(cloneStep),
  };
}

function cloneSavedRoute(saved: OfflineSavedRoute): OfflineSavedRoute {
  return {
    id: saved.id,
    label: saved.label,
    savedAtMs: saved.savedAtMs,
    isFavorite: saved.isFavorite,
    route: cloneRoute(saved.route),
  };
}

function cloneWaypoint(waypoint: OfflineWaypoint): OfflineWaypoint {
  return {
    id: waypoint.id,
    label: waypoint.label,
    coordinate: cloneCoordinate(waypoint.coordinate),
    createdAtMs: waypoint.createdAtMs,
  };
}

function normalizeRouteLabel(raw: string | undefined): string {
  const trimmed = (raw ?? '').trim();
  return trimmed.length > 0 ? trimmed : 'Saved Route';
}

function buildDestinationKey(label: string, destination: RouteCoordinate): string {
  const normLabel = label.trim().toLowerCase();
  const lat = Number.isFinite(destination.latitude)
    ? destination.latitude.toFixed(4)
    : '0.0000';
  const lon = Number.isFinite(destination.longitude)
    ? destination.longitude.toFixed(4)
    : '0.0000';
  return `${normLabel}::${lat},${lon}`;
}

function sortSavedRoutes(routes: readonly OfflineSavedRoute[]): OfflineSavedRoute[] {
  return [...routes].sort((a, b) => {
    if (a.isFavorite !== b.isFavorite) {
      return a.isFavorite ? -1 : 1;
    }
    if (b.savedAtMs !== a.savedAtMs) {
      return b.savedAtMs - a.savedAtMs;
    }
    return b.id.localeCompare(a.id);
  });
}

function sortWaypoints(waypoints: readonly OfflineWaypoint[]): OfflineWaypoint[] {
  return [...waypoints].sort((a, b) => {
    if (b.createdAtMs !== a.createdAtMs) {
      return b.createdAtMs - a.createdAtMs;
    }
    return b.id.localeCompare(a.id);
  });
}

function findNonFavoriteEvictionIds(
  routes: readonly OfflineSavedRoute[],
  maxAutoCached: number
): string[] {
  const limit = Math.max(0, Math.floor(maxAutoCached));
  const nonFavorites = routes
    .filter((entry) => !entry.isFavorite)
    .sort((a, b) => {
      if (b.savedAtMs !== a.savedAtMs) {
        return b.savedAtMs - a.savedAtMs;
      }
      return b.id.localeCompare(a.id);
    });

  if (nonFavorites.length <= limit) {
    return [];
  }
  return nonFavorites.slice(limit).map((entry) => entry.id);
}

function parseComputedRouteJson(raw: string): ComputedRoute | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) {
      return null;
    }
    const candidate = parsed as Partial<ComputedRoute>;
    if (
      typeof candidate.destinationLabel !== 'string' ||
      !candidate.origin ||
      !candidate.destination ||
      !Array.isArray(candidate.polyline) ||
      !Array.isArray(candidate.steps)
    ) {
      return null;
    }
    return cloneRoute(candidate as ComputedRoute);
  } catch {
    return null;
  }
}

interface OfflineRoutesBackend {
  init(): Promise<void>;
  saveRoute(
    route: ComputedRoute,
    options?: SaveOfflineRouteOptions
  ): Promise<OfflineSavedRoute>;
  listSavedRoutes(): Promise<OfflineSavedRoute[]>;
  toggleFavorite(id: string): Promise<OfflineSavedRoute | null>;
  deleteSavedRoute(id: string): Promise<void>;
  saveWaypoint(waypoint: SaveOfflineWaypointInput): Promise<OfflineWaypoint>;
  listWaypoints(): Promise<OfflineWaypoint[]>;
  deleteWaypoint(id: string): Promise<void>;
}

class InMemoryOfflineRoutesBackend implements OfflineRoutesBackend {
  private readonly routes = new Map<
    string,
    { saved: OfflineSavedRoute; destinationKey: string }
  >();
  private readonly waypoints = new Map<string, OfflineWaypoint>();
  private readonly now: () => number;
  private readonly generateId: (
    prefix: 'route' | 'waypoint',
    timestampMs: number
  ) => string;

  constructor(
    now: () => number,
    generateId: (prefix: 'route' | 'waypoint', timestampMs: number) => string
  ) {
    this.now = now;
    this.generateId = generateId;
  }

  async init(): Promise<void> {
    // No-op for in-memory fallback
  }

  async saveRoute(
    route: ComputedRoute,
    options: SaveOfflineRouteOptions = {}
  ): Promise<OfflineSavedRoute> {
    const label = normalizeRouteLabel(options.label ?? route.destinationLabel);
    const savedAtMs =
      options.savedAtMs !== undefined && Number.isFinite(options.savedAtMs)
        ? options.savedAtMs
        : Number.isFinite(route.computedAtMs)
          ? route.computedAtMs
          : this.now();
    const destinationKey = buildDestinationKey(label, route.destination);

    let existingMatch: { saved: OfflineSavedRoute; destinationKey: string } | undefined;
    for (const entry of this.routes.values()) {
      if (entry.destinationKey === destinationKey) {
        existingMatch = entry;
        break;
      }
    }

    const id =
      options.id ??
      existingMatch?.saved.id ??
      this.generateId('route', savedAtMs);
    const isFavorite =
      options.isFavorite !== undefined
        ? options.isFavorite
        : (existingMatch?.saved.isFavorite ?? false);

    if (existingMatch && existingMatch.saved.id !== id) {
      this.routes.delete(existingMatch.saved.id);
    }

    const saved: OfflineSavedRoute = {
      id,
      label,
      savedAtMs,
      isFavorite,
      route: cloneRoute(route),
    };
    this.routes.set(id, { saved, destinationKey });

    const maxAutoCached = options.maxAutoCached ?? DEFAULT_MAX_AUTO_CACHED;
    const allSaved = Array.from(this.routes.values()).map((entry) => entry.saved);
    const evictIds = findNonFavoriteEvictionIds(allSaved, maxAutoCached);
    for (const evictId of evictIds) {
      this.routes.delete(evictId);
    }

    return cloneSavedRoute(saved);
  }

  async listSavedRoutes(): Promise<OfflineSavedRoute[]> {
    const allSaved = Array.from(this.routes.values()).map((entry) => entry.saved);
    return sortSavedRoutes(allSaved).map(cloneSavedRoute);
  }

  async toggleFavorite(id: string): Promise<OfflineSavedRoute | null> {
    const existing = this.routes.get(id);
    if (!existing) {
      return null;
    }
    const updated: OfflineSavedRoute = {
      ...existing.saved,
      isFavorite: !existing.saved.isFavorite,
    };
    this.routes.set(id, {
      saved: updated,
      destinationKey: existing.destinationKey,
    });
    return cloneSavedRoute(updated);
  }

  async deleteSavedRoute(id: string): Promise<void> {
    this.routes.delete(id);
  }

  async saveWaypoint(waypoint: SaveOfflineWaypointInput): Promise<OfflineWaypoint> {
    const createdAtMs =
      waypoint.createdAtMs !== undefined && Number.isFinite(waypoint.createdAtMs)
        ? waypoint.createdAtMs
        : this.now();
    const id = waypoint.id ?? this.generateId('waypoint', createdAtMs);
    const trimmedLabel = waypoint.label.trim();
    const record: OfflineWaypoint = {
      id,
      label: trimmedLabel.length > 0 ? trimmedLabel : 'Saved Waypoint',
      coordinate: {
        latitude: Number.isFinite(waypoint.coordinate.latitude)
          ? waypoint.coordinate.latitude
          : 0,
        longitude: Number.isFinite(waypoint.coordinate.longitude)
          ? waypoint.coordinate.longitude
          : 0,
      },
      createdAtMs,
    };
    this.waypoints.set(id, record);
    return cloneWaypoint(record);
  }

  async listWaypoints(): Promise<OfflineWaypoint[]> {
    return sortWaypoints(Array.from(this.waypoints.values())).map(cloneWaypoint);
  }

  async deleteWaypoint(id: string): Promise<void> {
    this.waypoints.delete(id);
  }
}

class SqliteOfflineRoutesBackend implements OfflineRoutesBackend {
  private db: SqliteDatabaseAdapter | null = null;
  private initPromise: Promise<SqliteDatabaseAdapter> | null = null;
  private readonly options: OfflineRoutesStoreOptions;
  private readonly now: () => number;
  private readonly generateId: (
    prefix: 'route' | 'waypoint',
    timestampMs: number
  ) => string;

  constructor(
    options: OfflineRoutesStoreOptions,
    now: () => number,
    generateId: (prefix: 'route' | 'waypoint', timestampMs: number) => string
  ) {
    this.options = options;
    this.now = now;
    this.generateId = generateId;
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
        await db.execAsync(OFFLINE_SCHEMA_SQL);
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

  async saveRoute(
    route: ComputedRoute,
    options: SaveOfflineRouteOptions = {}
  ): Promise<OfflineSavedRoute> {
    const db = await this.ensureDb();
    const label = normalizeRouteLabel(options.label ?? route.destinationLabel);
    const savedAtMs =
      options.savedAtMs !== undefined && Number.isFinite(options.savedAtMs)
        ? options.savedAtMs
        : Number.isFinite(route.computedAtMs)
          ? route.computedAtMs
          : this.now();
    const destinationKey = buildDestinationKey(label, route.destination);

    const existingRows = await db.getAllAsync<OfflineRouteRow>(
      'SELECT * FROM offline_routes WHERE destination_key = ?;',
      [destinationKey]
    );
    const primaryExisting = existingRows[0];

    const id =
      options.id ??
      primaryExisting?.id ??
      this.generateId('route', savedAtMs);
    const isFavorite =
      options.isFavorite !== undefined
        ? options.isFavorite
        : Boolean(primaryExisting && primaryExisting.is_favorite !== 0);

    for (const duplicate of existingRows) {
      if (duplicate.id !== id) {
        await db.runAsync('DELETE FROM offline_routes WHERE id = ?;', [duplicate.id]);
      }
    }

    const clonedRoute = cloneRoute(route);
    await db.runAsync(UPSERT_OFFLINE_ROUTE_SQL, [
      id,
      label,
      destinationKey,
      savedAtMs,
      isFavorite ? 1 : 0,
      JSON.stringify(clonedRoute),
    ]);

    const maxAutoCached = options.maxAutoCached ?? DEFAULT_MAX_AUTO_CACHED;
    const allSaved = await this.listSavedRoutes();
    const evictIds = findNonFavoriteEvictionIds(allSaved, maxAutoCached);
    for (const evictId of evictIds) {
      await db.runAsync('DELETE FROM offline_routes WHERE id = ?;', [evictId]);
    }

    return {
      id,
      label,
      savedAtMs,
      isFavorite,
      route: clonedRoute,
    };
  }

  async listSavedRoutes(): Promise<OfflineSavedRoute[]> {
    const db = await this.ensureDb();
    const rows = await db.getAllAsync<OfflineRouteRow>(
      'SELECT * FROM offline_routes ORDER BY is_favorite DESC, saved_at_ms DESC, id DESC;',
      []
    );
    const result: OfflineSavedRoute[] = [];
    for (const row of rows) {
      const parsedRoute = parseComputedRouteJson(row.route_json);
      if (!parsedRoute) {
        continue;
      }
      result.push({
        id: row.id,
        label: row.label,
        savedAtMs: row.saved_at_ms,
        isFavorite: row.is_favorite !== 0,
        route: parsedRoute,
      });
    }
    return sortSavedRoutes(result);
  }

  async toggleFavorite(id: string): Promise<OfflineSavedRoute | null> {
    const db = await this.ensureDb();
    const row = await db.getFirstAsync<OfflineRouteRow>(
      'SELECT * FROM offline_routes WHERE id = ? LIMIT 1;',
      [id]
    );
    if (!row) {
      return null;
    }
    const parsedRoute = parseComputedRouteJson(row.route_json);
    if (!parsedRoute) {
      return null;
    }
    const nextFavorite = row.is_favorite === 0;
    await db.runAsync('UPDATE offline_routes SET is_favorite = ? WHERE id = ?;', [
      nextFavorite ? 1 : 0,
      id,
    ]);
    return {
      id: row.id,
      label: row.label,
      savedAtMs: row.saved_at_ms,
      isFavorite: nextFavorite,
      route: parsedRoute,
    };
  }

  async deleteSavedRoute(id: string): Promise<void> {
    const db = await this.ensureDb();
    await db.runAsync('DELETE FROM offline_routes WHERE id = ?;', [id]);
  }

  async saveWaypoint(waypoint: SaveOfflineWaypointInput): Promise<OfflineWaypoint> {
    const db = await this.ensureDb();
    const createdAtMs =
      waypoint.createdAtMs !== undefined && Number.isFinite(waypoint.createdAtMs)
        ? waypoint.createdAtMs
        : this.now();
    const id = waypoint.id ?? this.generateId('waypoint', createdAtMs);
    const trimmedLabel = waypoint.label.trim();
    const label = trimmedLabel.length > 0 ? trimmedLabel : 'Saved Waypoint';
    const latitude = Number.isFinite(waypoint.coordinate.latitude)
      ? waypoint.coordinate.latitude
      : 0;
    const longitude = Number.isFinite(waypoint.coordinate.longitude)
      ? waypoint.coordinate.longitude
      : 0;

    await db.runAsync(UPSERT_OFFLINE_WAYPOINT_SQL, [
      id,
      label,
      latitude,
      longitude,
      createdAtMs,
    ]);

    return {
      id,
      label,
      coordinate: { latitude, longitude },
      createdAtMs,
    };
  }

  async listWaypoints(): Promise<OfflineWaypoint[]> {
    const db = await this.ensureDb();
    const rows = await db.getAllAsync<OfflineWaypointRow>(
      'SELECT * FROM offline_waypoints ORDER BY created_at_ms DESC, id DESC;',
      []
    );
    return sortWaypoints(
      rows.map((row) => ({
        id: row.id,
        label: row.label,
        coordinate: {
          latitude: row.latitude,
          longitude: row.longitude,
        },
        createdAtMs: row.created_at_ms,
      }))
    );
  }

  async deleteWaypoint(id: string): Promise<void> {
    const db = await this.ensureDb();
    await db.runAsync('DELETE FROM offline_waypoints WHERE id = ?;', [id]);
  }
}

/**
 * Stores cached/favorite computed routes and offline waypoints in SQLite
 * (`offline_routes` and `offline_waypoints`) with automatic in-memory fallback.
 */
export class OfflineRoutesStore implements OfflineRoutesBackend {
  private readonly options: OfflineRoutesStoreOptions;
  private readonly now: () => number;
  private counter = 0;
  private activeBackend: OfflineRoutesBackend | null = null;
  private initPromise: Promise<OfflineRoutesBackend> | null = null;

  constructor(options: OfflineRoutesStoreOptions = {}) {
    this.options = options;
    this.now = options.now ?? (() => Date.now());
  }

  private generateId = (
    prefix: 'route' | 'waypoint',
    timestampMs: number
  ): string => {
    if (this.options.idGenerator) {
      return this.options.idGenerator(prefix, timestampMs);
    }
    this.counter += 1;
    return `${prefix}-${timestampMs}-${this.counter}`;
  };

  get backendKind(): 'sqlite' | 'memory' | 'uninitialized' {
    if (!this.activeBackend) {
      return 'uninitialized';
    }
    return this.activeBackend instanceof SqliteOfflineRoutesBackend
      ? 'sqlite'
      : 'memory';
  }

  async init(): Promise<void> {
    await this.ensureReady();
  }

  private async ensureReady(): Promise<OfflineRoutesBackend> {
    if (this.activeBackend) {
      return this.activeBackend;
    }
    if (!this.initPromise) {
      this.initPromise = (async () => {
        const sqliteBackend = new SqliteOfflineRoutesBackend(
          this.options,
          this.now,
          this.generateId
        );
        try {
          await sqliteBackend.init();
          this.activeBackend = sqliteBackend;
          return sqliteBackend;
        } catch {
          const memoryBackend = new InMemoryOfflineRoutesBackend(
            this.now,
            this.generateId
          );
          await memoryBackend.init();
          this.activeBackend = memoryBackend;
          return memoryBackend;
        }
      })();
    }
    return this.initPromise;
  }

  /**
   * Saves a route and deduplicates matching destination label/coordinate entries.
   * Preserves all favorited routes and retains up to `maxAutoCached` (default 10)
   * most recent non-favorite cached routes.
   */
  async saveRoute(
    route: ComputedRoute,
    options?: SaveOfflineRouteOptions
  ): Promise<OfflineSavedRoute> {
    const backend = await this.ensureReady();
    return backend.saveRoute(route, options);
  }

  /**
   * Lists saved routes with favorites first, then most recently saved (`savedAtMs DESC`).
   */
  async listSavedRoutes(): Promise<OfflineSavedRoute[]> {
    const backend = await this.ensureReady();
    return backend.listSavedRoutes();
  }

  async toggleFavorite(id: string): Promise<OfflineSavedRoute | null> {
    const backend = await this.ensureReady();
    return backend.toggleFavorite(id);
  }

  async deleteSavedRoute(id: string): Promise<void> {
    const backend = await this.ensureReady();
    return backend.deleteSavedRoute(id);
  }

  async saveWaypoint(waypoint: SaveOfflineWaypointInput): Promise<OfflineWaypoint> {
    const backend = await this.ensureReady();
    return backend.saveWaypoint(waypoint);
  }

  async listWaypoints(): Promise<OfflineWaypoint[]> {
    const backend = await this.ensureReady();
    return backend.listWaypoints();
  }

  async deleteWaypoint(id: string): Promise<void> {
    const backend = await this.ensureReady();
    return backend.deleteWaypoint(id);
  }
}

export function createOfflineRoutesStore(
  options: OfflineRoutesStoreOptions = {}
): OfflineRoutesStore {
  return new OfflineRoutesStore(options);
}
