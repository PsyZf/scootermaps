import type { SqliteDatabaseAdapter } from './sqliteAdapter';

export async function openPlatformSqlite(
  dbName: string
): Promise<SqliteDatabaseAdapter | null> {
  try {
    const sqlite = await import('expo-sqlite');
    if (typeof sqlite.openDatabaseAsync !== 'function') {
      return null;
    }
    return await sqlite.openDatabaseAsync(dbName);
  } catch {
    return null;
  }
}
