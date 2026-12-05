/**
 * Runs against a real Postgres, only when TEST_DATABASE_URL is set, for example:
 *   TEST_DATABASE_URL=postgres://metaavatar:metaavatar@localhost:5433/metaavatar pnpm --filter @metaavatar/api test
 * It only touches rows whose id starts with "test_" in the "meta" table.
 */
import { describe, expect, it } from "vitest";
import { PostgresDatabase } from "./db";

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("Postgres", () => {
  it("saves, replaces, reads back and deletes rows, in order, including awkward text", async () => {
    const db = await PostgresDatabase.open(url!, 3);
    const meta = db.collection<{ id: string; text: string; n?: number }>("meta");
    const id = `test_${Date.now()}`;
    meta.put(id, { id, text: "first" });
    meta.put(id, { id, text: "nul\u0000 inside, quotes \" and ünïcödé 日本語", n: 2 });
    meta.put(`${id}_b`, { id: `${id}_b`, text: "second row" });
    meta.remove(`${id}_b`);
    await db.settled();
    const rows = (await meta.load()).filter((r) => r.id.startsWith(id));
    expect(rows).toEqual([{ id, text: "nul inside, quotes \" and ünïcödé 日本語", n: 2 }]);
    meta.remove(id);
    await db.settled();
    expect((await meta.load()).some((r) => r.id.startsWith(id))).toBe(false);
    await db.close();
  });

  it("says so clearly when the database can't be reached", async () => {
    await expect(PostgresDatabase.open("postgres://nobody:x@127.0.0.1:1/none", 1)).rejects.toThrow(/Can't connect to the database/);
  });
});
