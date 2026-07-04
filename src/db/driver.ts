import { createRequire } from "node:module";
import * as fs from "fs";
import * as path from "path";
import { logger } from "../logger";

// esbuild emits CommonJS, so `__filename` exists at runtime even though this
// file is treated as ESM at type-check time.
declare const __filename: string;

/** A real Node `require`, used only to load Cursor's own native sqlite3 module
 * by absolute path (it is not bundled). */
const nodeRequire = createRequire(__filename);

let cachedSqlite3: any | undefined | null;

/**
 * Minimal read-only accessor over one of Cursor's SQLite files.
 *
 * Cursor's DBs are large and written with WAL, so we avoid loading them into
 * memory (sql.js). Instead we reuse Cursor's own bundled `@vscode/sqlite3`
 * native module, which is already compiled for this exact Electron ABI, and
 * issue indexed point lookups. We never write.
 */
export class CursorDb {
  private db: any | undefined;

  private constructor(private readonly dbPath: string) {}

  /** Open the database at `dbPath` read-only, or return undefined if it can't. */
  static open(dbPath: string): CursorDb | undefined {
    if (!fs.existsSync(dbPath)) {
      logger.warn(`state.vscdb not found at ${dbPath}.`);
      return undefined;
    }
    const sqlite3 = loadSqlite3();
    if (!sqlite3) {
      return undefined;
    }
    const instance = new CursorDb(dbPath);
    return instance.tryOpen(sqlite3) ? instance : undefined;
  }

  private tryOpen(sqlite3: any): boolean {
    try {
      this.db = new sqlite3.Database(this.dbPath, sqlite3.OPEN_READONLY);
      // Wait briefly instead of failing when Cursor holds a write lock.
      this.db.run("PRAGMA busy_timeout = 1000");
      logger.info(`Opened Cursor DB (read-only): ${this.dbPath}`);
      return true;
    } catch (err) {
      logger.error(`Failed to open ${this.dbPath}.`, err);
      return false;
    }
  }

  /** Run a query and resolve all rows. Rejects on error. */
  all<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
    return new Promise((resolve, reject) => {
      if (!this.db) {
        reject(new Error("Database is not open."));
        return;
      }
      this.db.all(sql, params, (err: Error | null, rows: T[]) => {
        if (err) {
          reject(err);
        } else {
          resolve(rows ?? []);
        }
      });
    });
  }

  async get<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T | undefined> {
    const rows = await this.all<T>(sql, params);
    return rows[0];
  }

  dispose(): void {
    try {
      this.db?.close();
    } catch (err) {
      logger.error("Error closing DB.", err);
    }
    this.db = undefined;
  }
}

/**
 * Load `@vscode/sqlite3` from Cursor's own install so the native binary matches
 * the running Electron ABI. Falls back to a normal resolve for plain VS Code.
 */
function loadSqlite3(): any | undefined {
  if (cachedSqlite3 !== undefined) {
    return cachedSqlite3 ?? undefined;
  }
  const resourcesPath: string | undefined = (process as unknown as { resourcesPath?: string }).resourcesPath;
  const candidates = [
    resourcesPath ? path.join(resourcesPath, "app", "node_modules", "@vscode", "sqlite3") : undefined,
    "@vscode/sqlite3",
  ].filter((c): c is string => Boolean(c));

  for (const candidate of candidates) {
    try {
      cachedSqlite3 = nodeRequire(candidate);
      return cachedSqlite3;
    } catch {
      // Try the next candidate.
    }
  }
  logger.error("Could not load @vscode/sqlite3 from the host. Cost estimation is unavailable.");
  cachedSqlite3 = null;
  return undefined;
}
