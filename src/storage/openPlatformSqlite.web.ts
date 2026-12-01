import type { SqliteDatabaseAdapter } from './sqliteAdapter';

export async function openPlatformSqlite(
  _dbName: string
): Promise<SqliteDatabaseAdapter | null> {
  return null;
}
