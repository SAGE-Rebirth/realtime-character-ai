/**
 * Database: where the stores keep their records when DATABASE_URL is set (Postgres).
 *
 * Each store holds its records in memory and writes every change through to one table here; on
 * start it reads the table back. So reads never wait on the database, and the stores work the same
 * with files (no DATABASE_URL), with Postgres, or with nothing at all (tests).
 *
 * Every table has the same shape: an id, the record as JSON, and when it last changed. That keeps
 * one small, well-tested path for all data. Columns can be pulled out of the JSON later, table by
 * table, when something needs to be queried in SQL.
 *
 * Limit: one API process per database. Two processes would not see each other's changes until a
 * restart, because each reads the tables only once.
 */
import pg from "pg";

export const COLLECTIONS = [
  "agents",
  "memories",
  "knowledge_docs",
  "knowledge_passages",
  "users",
  "auth_sessions",
  "api_keys",
  "embed_keys",
  "tools",
  "connectors",
  "settings",
  "activity",
  "forge_jobs",
  "meta",
] as const;
export type CollectionName = (typeof COLLECTIONS)[number];

/** One table of records. Writes are queued and happen in the order they were made. */
export interface Collection<T> {
  load(): Promise<T[]>;
  put(id: string, row: T): void;
  remove(id: string): void;
}

export interface Database {
  collection<T>(name: CollectionName): Collection<T>;
  /** Resolves when every queued write is saved. Throws StorageError if one could not be saved. */
  settled(): Promise<void>;
  close(): Promise<void>;
}

/** A change could not be written to the database. */
export class StorageError extends Error {}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Postgres rejects the NUL character inside JSON text; documents read from PDFs can contain it. */
export const toJson = (row: unknown) => JSON.stringify(row).replaceAll("\\u0000", "");

export class PostgresDatabase implements Database {
  private queue: Promise<void> = Promise.resolve();
  private failure: Error | null = null;

  private constructor(private pool: pg.Pool) {}

  /** Connects (waiting a little for a database that is still starting) and creates the tables. */
  static async open(url: string, attempts = 20): Promise<PostgresDatabase> {
    const pool = new pg.Pool({ connectionString: url, max: 4 });
    // A dropped idle connection must not crash the process; the next query reconnects.
    pool.on("error", (e) => console.warn(`database: idle connection lost: ${e.message}`));
    for (let i = 1; ; i++) {
      try {
        await pool.query("select 1");
        break;
      } catch (e) {
        if (i >= attempts) {
          await pool.end().catch(() => undefined);
          throw new Error(`Can't connect to the database (${(e as Error).message}). Is Postgres running? Try: make start`);
        }
        await wait(500);
      }
    }
    for (const name of COLLECTIONS) {
      await pool.query(
        `create table if not exists ${name} (
           id text primary key,
           data jsonb not null,
           updated_at timestamptz not null default now()
         )`,
      );
    }
    return new PostgresDatabase(pool);
  }

  collection<T>(name: CollectionName): Collection<T> {
    return {
      load: async () => (await this.pool.query<{ data: T }>(`select data from ${name}`)).rows.map((r) => r.data),
      put: (id, row) =>
        this.enqueue(`save ${name}/${id}`, () =>
          this.pool.query(
            `insert into ${name} (id, data) values ($1, $2::jsonb)
             on conflict (id) do update set data = excluded.data, updated_at = now()`,
            [id, toJson(row)],
          ),
        ),
      remove: (id) => this.enqueue(`delete ${name}/${id}`, () => this.pool.query(`delete from ${name} where id = $1`, [id])),
    };
  }

  /** Runs writes one after another; a write that keeps failing is reported by the next settled(). */
  private enqueue(what: string, run: () => Promise<unknown>): void {
    this.queue = this.queue.then(async () => {
      for (let attempt = 1; ; attempt++) {
        try {
          await run();
          return;
        } catch (e) {
          if (attempt >= 3) {
            console.error(`database: could not ${what}: ${(e as Error).message}`);
            this.failure = e as Error;
            return;
          }
          await wait(150 * attempt);
        }
      }
    });
  }

  async settled(): Promise<void> {
    await this.queue;
    if (this.failure) {
      const e = this.failure;
      this.failure = null;
      throw new StorageError(e.message);
    }
  }

  async close(): Promise<void> {
    await this.queue;
    await this.pool.end();
  }
}

/** Keeps everything in memory. Used by tests to exercise the same code path as Postgres. */
export class MemoryDatabase implements Database {
  readonly tables = new Map<string, Map<string, unknown>>();

  collection<T>(name: CollectionName): Collection<T> {
    const table = this.tables.get(name) ?? new Map<string, unknown>();
    this.tables.set(name, table);
    return {
      load: async () => [...table.values()].map((v) => structuredClone(v) as T),
      put: (id, row) => void table.set(id, JSON.parse(toJson(row))),
      remove: (id) => void table.delete(id),
    };
  }

  async settled(): Promise<void> {}
  async close(): Promise<void> {}
}
