import { openPlatformSqlite } from './openPlatformSqlite';

export type SqliteBindPrimitive = string | number | null | boolean | Uint8Array;

/**
 * Minimal async SQLite database contract compatible with expo-sqlite's SQLiteDatabase.
 */
export interface SqliteDatabaseAdapter {
  execAsync(source: string): Promise<void>;
  runAsync(source: string, params: SqliteBindPrimitive[]): Promise<unknown>;
  getFirstAsync<T>(source: string, params: SqliteBindPrimitive[]): Promise<T | null>;
  getAllAsync<T>(source: string, params: SqliteBindPrimitive[]): Promise<T[]>;
  closeAsync?: () => Promise<void>;
}

export interface SqliteOpenOptions {
  databaseName?: string;
  database?: SqliteDatabaseAdapter;
  openDatabase?: () => Promise<SqliteDatabaseAdapter>;
}

/**
 * Detects pure Node.js runtimes (such as unit tests) where React Native / Expo native bridges
 * are unavailable and eager native imports would fail.
 */
export function isNodeRuntime(): boolean {
  return (
    typeof process !== 'undefined' &&
    typeof process.versions?.node === 'string' &&
    typeof window === 'undefined' &&
    (typeof navigator === 'undefined' || navigator.product !== 'ReactNative')
  );
}

/**
 * Lazily opens an expo-sqlite database when running in an Expo/RN environment,
 * returning null when SQLite is unavailable (e.g., pure Node or unsupported web browser).
 */
export async function resolveSqliteDatabase(
  options?: SqliteOpenOptions
): Promise<SqliteDatabaseAdapter | null> {
  if (options?.database) {
    return options.database;
  }

  if (options?.openDatabase) {
    try {
      return await options.openDatabase();
    } catch {
      return null;
    }
  }

  if (isNodeRuntime()) {
    return null;
  }

  const dbName = options?.databaseName ?? 'scootermaps.db';
  return openPlatformSqlite(dbName);
}
