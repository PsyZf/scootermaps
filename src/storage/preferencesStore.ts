import {
  resolveSqliteDatabase,
  type SqliteDatabaseAdapter,
  type SqliteOpenOptions,
} from './sqliteAdapter';
import { DEFAULT_USER_PREFERENCES, type UserPreferences } from './types';

export interface PreferencesStoreOptions extends SqliteOpenOptions {
  now?: () => number;
}

interface PreferenceRow {
  key: string;
  value_json: string;
}

const PREFERENCES_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS preferences (
  key TEXT PRIMARY KEY NOT NULL,
  value_json TEXT NOT NULL,
  updated_at_ms INTEGER NOT NULL
);
`;

const UPSERT_PREFERENCE_SQL = `
INSERT OR REPLACE INTO preferences (key, value_json, updated_at_ms)
VALUES (?, ?, ?);
`;

const PREFERENCE_KEYS = Object.keys(DEFAULT_USER_PREFERENCES) as Array<keyof UserPreferences>;

function clonePreferences(prefs: UserPreferences): UserPreferences {
  return {
    ...prefs,
    hudPosition: prefs.hudPosition
      ? { x: prefs.hudPosition.x, y: prefs.hudPosition.y }
      : null,
  };
}

function isValidHudPosition(value: unknown): value is { x: number; y: number } {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const pos = value as Record<string, unknown>;
  return (
    typeof pos.x === 'number' &&
    Number.isFinite(pos.x) &&
    typeof pos.y === 'number' &&
    Number.isFinite(pos.y)
  );
}

function sanitizePreferences(raw: Partial<Record<keyof UserPreferences, unknown>>): UserPreferences {
  const base = clonePreferences(DEFAULT_USER_PREFERENCES);

  if (raw.distanceUnit === 'km' || raw.distanceUnit === 'mi') {
    base.distanceUnit = raw.distanceUnit;
  }
  if (typeof raw.hudLocked === 'boolean') {
    base.hudLocked = raw.hudLocked;
  }
  if (typeof raw.hudCompact === 'boolean') {
    base.hudCompact = raw.hudCompact;
  }
  if (raw.hudPosition === null) {
    base.hudPosition = null;
  } else if (isValidHudPosition(raw.hudPosition)) {
    base.hudPosition = { x: raw.hudPosition.x, y: raw.hudPosition.y };
  }
  if (typeof raw.highContrastMap === 'boolean') {
    base.highContrastMap = raw.highContrastMap;
  }
  if (typeof raw.keepScreenAwake === 'boolean') {
    base.keepScreenAwake = raw.keepScreenAwake;
  }
  if (typeof raw.warnOnTightRange === 'boolean') {
    base.warnOnTightRange = raw.warnOnTightRange;
  }
  if (typeof raw.rangeReserveMarginKm === 'number' && Number.isFinite(raw.rangeReserveMarginKm)) {
    base.rangeReserveMarginKm = Math.max(0, raw.rangeReserveMarginKm);
  }
  if (
    typeof raw.gpsBatteryCapacityWh === 'number' &&
    Number.isFinite(raw.gpsBatteryCapacityWh) &&
    raw.gpsBatteryCapacityWh > 0
  ) {
    base.gpsBatteryCapacityWh = raw.gpsBatteryCapacityWh;
  }
  if (
    typeof raw.gpsConsumptionWhPerKm === 'number' &&
    Number.isFinite(raw.gpsConsumptionWhPerKm) &&
    raw.gpsConsumptionWhPerKm > 0
  ) {
    base.gpsConsumptionWhPerKm = raw.gpsConsumptionWhPerKm;
  }
  if (typeof raw.autoEnableGpsBackup === 'boolean') {
    base.autoEnableGpsBackup = raw.autoEnableGpsBackup;
  }
  if (
    typeof raw.gpsBackupOdometerKm === 'number' &&
    Number.isFinite(raw.gpsBackupOdometerKm)
  ) {
    base.gpsBackupOdometerKm = Math.max(0, raw.gpsBackupOdometerKm);
  }
  if (
    typeof raw.gpsBackupBatteryPercent === 'number' &&
    Number.isFinite(raw.gpsBackupBatteryPercent)
  ) {
    base.gpsBackupBatteryPercent = Math.min(
      100,
      Math.max(0, raw.gpsBackupBatteryPercent)
    );
  }
  if (typeof raw.showLiveRiders === 'boolean') {
    base.showLiveRiders = raw.showLiveRiders;
  }
  if (typeof raw.shareLiveLocation === 'boolean') {
    base.shareLiveLocation = raw.shareLiveLocation;
  }
  if (
    typeof raw.liveRidersPollSeconds === 'number' &&
    Number.isFinite(raw.liveRidersPollSeconds)
  ) {
    base.liveRidersPollSeconds = Math.max(
      30,
      Math.round(raw.liveRidersPollSeconds)
    );
  }

  return base;
}

function stripUndefined(partial: Partial<UserPreferences>): Partial<UserPreferences> {
  const cleaned: Partial<Record<keyof UserPreferences, unknown>> = {};
  for (const key of PREFERENCE_KEYS) {
    const value = partial[key];
    if (value !== undefined) {
      cleaned[key] = value;
    }
  }
  return cleaned as Partial<UserPreferences>;
}

/**
 * Persists UserPreferences in a SQLite key-value table with automatic in-memory fallback.
 */
export class PreferencesStore {
  private readonly options: PreferencesStoreOptions;
  private readonly memoryFallback = new Map<string, string>();
  private db: SqliteDatabaseAdapter | null = null;
  private initPromise: Promise<SqliteDatabaseAdapter | null> | null = null;

  constructor(options: PreferencesStoreOptions = {}) {
    this.options = options;
  }

  private async ensureDb(): Promise<SqliteDatabaseAdapter | null> {
    if (this.db) {
      return this.db;
    }
    if (!this.initPromise) {
      this.initPromise = (async () => {
        const db = await resolveSqliteDatabase(this.options);
        if (!db) {
          return null;
        }
        try {
          await db.execAsync(PREFERENCES_SCHEMA_SQL);
          this.db = db;
          return db;
        } catch {
          return null;
        }
      })();
    }
    return this.initPromise;
  }

  async loadPreferences(): Promise<UserPreferences> {
    const db = await this.ensureDb();
    const raw: Partial<Record<keyof UserPreferences, unknown>> = {};

    if (db) {
      try {
        const rows = await db.getAllAsync<PreferenceRow>(
          'SELECT key, value_json FROM preferences;',
          []
        );
        for (const row of rows) {
          if ((PREFERENCE_KEYS as readonly string[]).includes(row.key)) {
            try {
              raw[row.key as keyof UserPreferences] = JSON.parse(row.value_json);
            } catch {
              // Ignore malformed JSON values and keep default
            }
          }
        }
        return sanitizePreferences(raw);
      } catch {
        // Fall through to in-memory map if SQLite read fails
      }
    }

    for (const key of PREFERENCE_KEYS) {
      const json = this.memoryFallback.get(key);
      if (json !== undefined) {
        try {
          raw[key] = JSON.parse(json);
        } catch {
          // Ignore malformed entry
        }
      }
    }
    return sanitizePreferences(raw);
  }

  async savePreferences(partial: Partial<UserPreferences>): Promise<UserPreferences> {
    const current = await this.loadPreferences();
    const cleanedPartial = stripUndefined(partial);
    const merged = sanitizePreferences({
      ...DEFAULT_USER_PREFERENCES,
      ...current,
      ...cleanedPartial,
    });

    const timestampMs = this.options.now ? this.options.now() : Date.now();
    for (const key of PREFERENCE_KEYS) {
      this.memoryFallback.set(key, JSON.stringify(merged[key]));
    }

    const db = await this.ensureDb();
    if (db) {
      try {
        for (const key of PREFERENCE_KEYS) {
          await db.runAsync(UPSERT_PREFERENCE_SQL, [
            key,
            JSON.stringify(merged[key]),
            timestampMs,
          ]);
        }
      } catch {
        // In-memory store already holds the latest preferences
      }
    }

    return clonePreferences(merged);
  }

  async resetPreferences(): Promise<UserPreferences> {
    this.memoryFallback.clear();
    const db = await this.ensureDb();
    if (db) {
      try {
        await db.runAsync('DELETE FROM preferences;', []);
      } catch {
        // Ignore and return cloned defaults
      }
    }
    return clonePreferences(DEFAULT_USER_PREFERENCES);
  }
}

export function createPreferencesStore(options: PreferencesStoreOptions = {}): PreferencesStore {
  return new PreferencesStore(options);
}
