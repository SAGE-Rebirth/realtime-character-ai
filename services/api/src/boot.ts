/**
 * Builds the app with its stores. With DATABASE_URL the stores keep their records in Postgres;
 * without it they use files under the data folder, exactly as before.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { AccountStore } from "./accounts";
import { type ApiConfig, createApp, forgeScanner, geminiEmbedder } from "./app";
import { type Database, PostgresDatabase } from "./db";
import { ForgeStore } from "./forge";
import { IntegrationsStore } from "./integrations";
import { KnowledgeStore } from "./knowledge/store";
import { MemoryStore } from "./memory";
import { AgentStore } from "./store";

export async function openApp(cfg: ApiConfig, database?: Database) {
  const db = database ?? (cfg.databaseUrl ? await PostgresDatabase.open(cfg.databaseUrl) : null);
  const embedder = cfg.geminiApiKey ? geminiEmbedder(cfg) : null;
  const dir = cfg.dataDir;

  if (!db) {
    const app = createApp(cfg, undefined, undefined, undefined, undefined, null);
    return { app, storage: "files" as const, close: async () => undefined };
  }

  // The first start with a database copies in what the data folder holds (or the demo agents), and
  // leaves the files where they are as a backup. After that the database is what counts, so
  // deleting everything in Studio doesn't bring the old files back.
  const meta = db.collection<{ id: string; at: string }>("meta");
  const firstStart = !(await meta.load()).some((m) => m.id === "imported");
  const from = (name: string) => (firstStart && dir && existsSync(join(dir, name)) ? join(dir, name) : null);

  const agents = new AgentStore(from("agents.json"), firstStart);
  const knowledge = new KnowledgeStore(from("knowledge"), embedder);
  const memory = new MemoryStore(from("memory.json"));
  const accounts = new AccountStore(from("accounts.json"));
  await agents.attach(db, firstStart);
  await knowledge.attach(db, firstStart);
  await memory.attach(db, firstStart);
  await accounts.attach(db, firstStart);
  if (firstStart) meta.put("imported", { id: "imported", at: new Date().toISOString() });
  await db.settled();

  const integrations = new IntegrationsStore(from("integrations.json"), cfg.fetchFn, cfg.allowLocalTools);
  await integrations.attach(db, firstStart);
  await db.settled();
  // Working pictures stay as files under the data folder; the jobs themselves are in the database.
  const forge = new ForgeStore(null, dir && join(dir, "forge"), forgeScanner(cfg));
  await forge.attach(db);
  await db.settled();
  const app = createApp(cfg, agents, knowledge, memory, accounts, db, integrations, forge);
  return { app, storage: "postgres" as const, close: () => db.close() };
}
