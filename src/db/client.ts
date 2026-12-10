import { PGlite } from "@electric-sql/pglite";
import { Pool, type PoolClient } from "pg";
import fs from "node:fs";
import path from "node:path";

export interface QueryResult<T = Record<string, unknown>> {
  rows: T[];
  rowCount: number;
}

export interface DbExecutor {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<QueryResult<T>>;
}

export interface DbAdapter extends DbExecutor {
  driver: "pg" | "pglite";
  withTransaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

const MIGRATION_SQL = fs.readFileSync(
  path.join(process.cwd(), "src", "db", "migrations", "001_init.sql"),
  "utf8"
);

/**
 * Fallback inline DDL when process.cwd() differs in bundled runtimes.
 */
function getMigrationSql(): string {
  return MIGRATION_SQL;
}

function createPgAdapter(connectionString: string): DbAdapter {
  const pool = new Pool({
    connectionString,
    max: 10,
  });

  const wrapClient = (client: PoolClient): DbExecutor => ({
    async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []) {
      const res = await client.query(sql, params);
      return {
        rows: res.rows as T[],
        rowCount: res.rowCount ?? res.rows.length,
      };
    },
  });

  return {
    driver: "pg",
    async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []) {
      const res = await pool.query(sql, params);
      return {
        rows: res.rows as T[],
        rowCount: res.rowCount ?? res.rows.length,
      };
    },
    async withTransaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const result = await fn(wrapClient(client));
        await client.query("COMMIT");
        return result;
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    },
    async close() {
      await pool.end();
    },
  };
}

function createPgliteAdapter(dataDir: string): DbAdapter {
  const pg = new PGlite(dataDir);
  // Serialize transactions on a single PGlite connection to avoid interleaved BEGIN/COMMIT
  let txQueue: Promise<unknown> = Promise.resolve();

  const executor: DbExecutor = {
    async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []) {
      const res = await pg.query<T>(sql, params);
      return {
        rows: res.rows,
        rowCount: res.affectedRows ?? res.rows.length,
      };
    },
  };

  return {
    driver: "pglite",
    query: executor.query,
    async withTransaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
      const run = txQueue.then(async () => {
        await pg.query("BEGIN");
        try {
          const result = await fn(executor);
          await pg.query("COMMIT");
          return result;
        } catch (error) {
          await pg.query("ROLLBACK").catch(() => undefined);
          throw error;
        }
      });
      txQueue = run.catch(() => undefined);
      return run;
    },
    async close() {
      await pg.close();
    },
  };
}

interface GlobalDbState {
  adapter?: DbAdapter;
  initPromise?: Promise<DbAdapter>;
}

const globalForDb = globalThis as unknown as { __esahayakDb?: GlobalDbState };
if (!globalForDb.__esahayakDb) {
  globalForDb.__esahayakDb = {};
}

async function applyMigrations(adapter: DbAdapter): Promise<void> {
  const sql = getMigrationSql()
    .split(/\r?\n/)
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n");

  const statements = sql
    .split(/;\s*(?:\r?\n|$)/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  for (const stmt of statements) {
    await adapter.query(stmt);
  }
}

export async function getDb(): Promise<DbAdapter> {
  const state = globalForDb.__esahayakDb!;
  if (state.adapter) {
    return state.adapter;
  }
  if (!state.initPromise) {
    state.initPromise = (async () => {
      const databaseUrl = process.env.DATABASE_URL?.trim();
      const adapter = databaseUrl
        ? createPgAdapter(databaseUrl)
        : createPgliteAdapter(
            process.env.PGLITE_DATA_DIR?.trim() ||
              (process.env.NODE_ENV === "test" ? "memory://" : path.join(process.cwd(), ".pglite"))
          );
      await applyMigrations(adapter);
      state.adapter = adapter;
      return adapter;
    })().catch((err) => {
      state.initPromise = undefined;
      throw err;
    });
  }
  return state.initPromise;
}

/**
 * Resets the singleton database instance (used in tests for isolation).
 */
export async function resetDbForTesting(): Promise<DbAdapter> {
  const state = globalForDb.__esahayakDb!;
  if (state.adapter) {
    await state.adapter.close().catch(() => undefined);
  }
  state.adapter = undefined;
  state.initPromise = undefined;
  return getDb();
}
