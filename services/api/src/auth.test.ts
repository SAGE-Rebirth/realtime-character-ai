import type { ApiKeyInfo, AuthStatus, EmbedInfo, EmbedKey, User } from "@metaavatar/protocol";
import { describe, expect, it } from "vitest";
import { AccountStore } from "./accounts";
import { type ApiConfig, createApp, deriveServiceToken } from "./app";
import { openApp } from "./boot";
import { MemoryDatabase, toJson } from "./db";
import { KnowledgeStore } from "./knowledge/store";
import { MemoryStore } from "./memory";
import { AgentStore } from "./store";
import { cookieOf, OWNER, sessionSettings, signedIn, TEST_ORIGIN } from "./testing";

const cfg: ApiConfig = {
  livekitUrl: "ws://lk",
  livekitApiKey: "k",
  livekitApiSecret: "secret-secret-secret-secret-32b",
  allowedOrigins: [TEST_ORIGIN],
  dataDir: null,
  publicUrl: "http://api",
};
const fresh = (over: Partial<ApiConfig> = {}) => createApp({ ...cfg, ...over }, new AgentStore(null));
const json = (body: unknown, headers: Record<string, string> = {}) => ({
  method: "POST",
  body: JSON.stringify(body),
  headers: { "content-type": "application/json", origin: TEST_ORIGIN, ...headers },
});

describe("signing in", () => {
  it("refuses everything except the public routes until someone signs in", async () => {
    const app = fresh();
    expect((await app.request("/health")).status).toBe(200);
    expect(await (await app.request("/auth/status")).json()).toEqual({ needsSetup: true, user: null });
    for (const path of ["/agents", "/knowledge", "/memory", "/avatars", "/workspace", "/templates", "/auth/users", "/auth/keys", "/embed-keys"]) {
      expect((await app.request(path)).status, path).toBe(401);
    }
    expect((await app.request("/agents", json({ template: "tutor" }))).status).toBe(401);
    expect((await app.request("/sessions", json({ agentId: "demo-ava" }))).status).toBe(401);
    expect((await app.request("/internal/sessions/ses_x")).status).toBe(401);
    expect((await app.request("/agents", { headers: { authorization: "Bearer nonsense" } })).status).toBe(401);
  });

  it("creates the owner once, then signs in and out with a cookie scripts can't read", async () => {
    const app = fresh();
    expect((await app.request("/auth/signup", json({ ...OWNER, password: "short" }))).status).toBe(400);
    expect((await app.request("/auth/signup", json({ ...OWNER, password: OWNER.email }))).status).toBe(400);
    const signup = await app.request("/auth/signup", json({ ...OWNER, email: "  Owner@Example.com " }));
    expect(signup.status).toBe(201);
    expect(((await signup.json()) as { user: User }).user).toMatchObject({ email: OWNER.email, role: "owner" });
    const set = signup.headers.get("set-cookie") ?? "";
    expect(set).toMatch(/HttpOnly/i);
    expect(set).toMatch(/SameSite=Lax/i);
    // Setup is over: nobody else can make themselves an account.
    expect((await app.request("/auth/signup", json({ ...OWNER, email: "evil@example.com" }))).status).toBe(403);

    const cookie = cookieOf(signup);
    const status = (await (await app.request("/auth/status", { headers: { cookie } })).json()) as AuthStatus;
    expect(status).toMatchObject({ needsSetup: false, user: { email: OWNER.email } });
    expect(JSON.stringify(status)).not.toContain("scrypt");
    expect((await app.request("/agents", { headers: { cookie } })).status).toBe(200);

    expect((await app.request("/auth/logout", { ...json({}), headers: { cookie, origin: TEST_ORIGIN } })).status).toBe(204);
    expect((await app.request("/agents", { headers: { cookie } })).status).toBe(401);

    // Wrong password and unknown email look the same from outside.
    const wrong = await app.request("/auth/login", json({ email: OWNER.email, password: "not the password" }));
    const unknown = await app.request("/auth/login", json({ email: "nobody@example.com", password: "not the password" }));
    expect([wrong.status, unknown.status]).toEqual([401, 401]);
    expect(await wrong.json()).toEqual(await unknown.json());
    const login = await app.request("/auth/login", json({ email: OWNER.email, password: OWNER.password }));
    expect(login.status).toBe(200);
    expect((await app.request("/agents", { headers: { cookie: cookieOf(login) } })).status).toBe(200);
  });

  it("only accepts cookie changes from Studio's own pages, and slows password guessing", async () => {
    const app = await signedIn(fresh());
    const from = (origin?: string) =>
      app.raw.request("/agents", {
        method: "POST",
        body: JSON.stringify({ template: "tutor" }),
        headers: { "content-type": "application/json", cookie: app.cookie, ...(origin ? { origin } : {}) },
      });
    expect((await from("https://evil.example")).status).toBe(403);
    expect((await from()).status).toBe(403);
    expect((await from(TEST_ORIGIN)).status).toBe(201);
    expect((await app.raw.request("/auth/login", json(OWNER, { origin: "https://evil.example" }))).status).toBe(403);

    const tries: number[] = [];
    for (let i = 0; i < 12; i++) {
      tries.push((await app.raw.request("/auth/login", json({ email: OWNER.email, password: `guess number ${i}` }))).status);
    }
    expect(tries.slice(0, 9).every((s) => s === 401)).toBe(true);
    expect(tries.at(-1)).toBe(429);
  });

  it("lets the owner add and remove people, and a password change signs other devices out", async () => {
    const app = await signedIn(fresh());
    const member = { email: "mia@example.com", name: "Mia Member", password: "a long enough password" };
    const added = await app.request("/auth/users", json(member));
    expect(added.status).toBe(201);
    const mia = (await added.json()) as User;
    expect(mia.role).toBe("member");
    expect((await app.request("/auth/users", json(member))).status).toBe(409);

    const miaCookie = cookieOf(await app.raw.request("/auth/login", json(member)));
    const asMia = (path: string, init: RequestInit = {}) =>
      app.raw.request(path, { ...init, headers: { ...(init.headers as object), cookie: miaCookie, origin: TEST_ORIGIN } });
    expect((await asMia("/agents")).status).toBe(200);
    expect((await asMia("/auth/users", json({ ...member, email: "x@example.com" }))).status).toBe(403);
    const owner = ((await (await app.request("/auth/users")).json()) as User[]).find((u) => u.role === "owner")!;
    expect((await asMia(`/auth/users/${owner.id}`, { method: "DELETE" })).status).toBe(403);
    expect((await app.request(`/auth/users/${owner.id}`, { method: "DELETE" })).status).toBe(409);

    // Mia signs in on a second device, then changes her password on the first.
    const second = cookieOf(await app.raw.request("/auth/login", json(member)));
    expect((await asMia("/auth/password", json({ current: "wrong", next: "another long password" }))).status).toBe(403);
    expect((await asMia("/auth/password", json({ current: member.password, next: "another long password" }))).status).toBe(204);
    expect((await asMia("/agents")).status).toBe(200);
    expect((await app.raw.request("/agents", { headers: { cookie: second } })).status).toBe(401);

    expect((await app.request(`/auth/users/${mia.id}`, { method: "DELETE" })).status).toBe(204);
    expect((await asMia("/agents")).status).toBe(401);
  });
});

describe("API keys and the worker's token", () => {
  it("gives a key the workspace but not the accounts, shows the secret once, and revokes it", async () => {
    const app = await signedIn(fresh());
    const made = (await (await app.request("/auth/keys", json({ name: "CI" }))).json()) as { key: ApiKeyInfo; secret: string };
    expect(made.secret).toMatch(/^mak_[a-f0-9]{48}$/);
    const listed = await (await app.request("/auth/keys")).text();
    expect(listed).toContain(made.key.prefix);
    expect(listed).not.toContain(made.secret);

    const bearer = { authorization: `Bearer ${made.secret}` };
    // No cookie and no Origin: this is a server calling.
    expect((await app.raw.request("/agents", { headers: bearer })).status).toBe(200);
    const created = await app.raw.request("/agents", { method: "POST", body: "{}", headers: { ...bearer, "content-type": "application/json" } });
    expect(created.status).toBe(201);
    expect((await app.raw.request("/auth/keys", { headers: bearer })).status).toBe(403);
    expect((await app.raw.request("/auth/users", { headers: bearer })).status).toBe(403);
    expect((await app.raw.request("/internal/sessions/ses_x", { headers: bearer })).status).toBe(403);

    expect((await app.request(`/auth/keys/${made.key.id}`, { method: "DELETE" })).status).toBe(204);
    expect((await app.raw.request("/agents", { headers: bearer })).status).toBe(401);
  });

  it("lets the worker read conversation settings, search and keep notes, and nothing else", async () => {
    const app = await signedIn(fresh());
    // The worker computes this same value in Python (tests/test_worker_logic.py holds the same constant).
    expect(deriveServiceToken(cfg.livekitApiSecret)).toBe("84a4a5b1ef5cd49e013649741c20a97202f0b8c3cc56a00440bce9b7d40cbf43");
    const service = { authorization: `Bearer ${deriveServiceToken(cfg.livekitApiSecret)}`, "content-type": "application/json" };
    const post = (path: string, body: unknown) => app.raw.request(path, { method: "POST", body: JSON.stringify(body), headers: service });
    expect((await post("/knowledge/search", { query: "refund" })).status).toBe(200);
    expect((await post("/memory/search", { agentId: "demo-ava", endUser: "v1" })).status).toBe(200);
    expect((await post("/sessions", { agentId: "demo-ava" })).status).toBe(201);
    expect((await app.raw.request("/agents", { headers: service })).status).toBe(403);
    expect((await app.raw.request("/memory", { headers: service })).status).toBe(403);
    expect((await app.raw.request("/agents/demo-ava", { method: "DELETE", headers: service })).status).toBe(403);
    // A configured token replaces the derived one.
    const custom = await signedIn(fresh({ serviceToken: "a-configured-service-token" }));
    expect((await custom.raw.request("/internal/sessions/x", { headers: service })).status).toBe(401);
    expect((await custom.raw.request("/internal/sessions/x", { headers: { authorization: "Bearer a-configured-service-token" } })).status).toBe(404);
  });
});

describe("embeds", () => {
  it("lets a visitor with an embed key start only that agent's published version, from allowed sites", async () => {
    const app = await signedIn(fresh({ publicUrl: "http://api" }));
    expect((await app.request("/embed-keys", json({ agentId: "nope" }))).status).toBe(404);
    const open = (await (await app.request("/embed-keys", json({ agentId: "demo-ava" }))).json()) as EmbedKey;
    const tied = (await (
      await app.request("/embed-keys", json({ agentId: "demo-ava", origins: ["https://Shop.example/page", "shop.example"] }))
    ).json()) as EmbedKey;
    expect(open.key).toMatch(/^pk_/);
    expect(tied.origins).toEqual(["https://shop.example"]);

    const visit = (body: object) => app.raw.request("/sessions", json(body, { origin: TEST_ORIGIN }));
    expect((await visit({ agentId: "demo-ava", embedKey: "pk_wrong" })).status).toBe(401);
    expect((await visit({ agentId: "demo-ava", embedKey: open.key })).status).toBe(201);
    expect((await visit({ agentId: "demo-ava", embedKey: open.key, version: "draft" })).status).toBe(403);
    expect((await visit({ agentId: "demo-tutor", embedKey: open.key })).status).toBe(403);
    expect((await visit({ agentId: "demo-ava", embedKey: tied.key })).status).toBe(403);
    expect((await visit({ agentId: "demo-ava", embedKey: tied.key, embedOrigin: "https://evil.example" })).status).toBe(403);
    expect((await visit({ agentId: "demo-ava", embedKey: tied.key, embedOrigin: "https://shop.example/any/page" })).status).toBe(201);

    const info = await app.raw.request(`/embed/info?key=${open.key}`);
    expect(info.status).toBe(200);
    const body = (await info.json()) as EmbedInfo;
    expect(body).toMatchObject({ agentId: "demo-ava", name: "Ava" });
    expect(JSON.stringify(body)).not.toContain("instructions");
    expect((await app.raw.request(`/embed/info?key=${tied.key}`)).status).toBe(403);

    // Removing the key, or deleting the agent, closes the door.
    expect((await app.request(`/embed-keys/${open.key && open.id}`, { method: "DELETE" })).status).toBe(204);
    expect((await visit({ agentId: "demo-ava", embedKey: open.key })).status).toBe(401);
    await app.request("/agents/demo-ava", { method: "DELETE" });
    expect((await (await app.request("/embed-keys")).json()) as EmbedKey[]).toHaveLength(0);
  });

  it("serves an avatar file to a visitor only through a link it signed", async () => {
    const { mkdtempSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = mkdtempSync(join(tmpdir(), "avatars-"));
    writeFileSync(join(dir, "Mira.vrm"), Buffer.concat([Buffer.from("glTF"), Buffer.alloc(16)]));
    const app = await signedIn(fresh({ avatarDir: dir }));
    const agent = (await (await app.request("/agents/demo-ava")).json()) as { draft: Record<string, unknown> };
    const { id: _id, ...draft } = agent.draft;
    await app.request("/agents/demo-ava/draft", { ...json({ ...draft, avatar: { kind: "vrm", url: "http://api/avatars/files/Mira.vrm" } }), method: "PUT" });
    await app.request("/agents/demo-ava/publish", json({ note: "with Mira" }));
    const key = (await (await app.request("/embed-keys", json({ agentId: "demo-ava" }))).json()) as EmbedKey;

    expect((await app.raw.request("/avatars/files/Mira.vrm")).status).toBe(401);
    expect((await app.request("/avatars/files/Mira.vrm")).status).toBe(200);
    const info = (await (await app.raw.request(`/embed/info?key=${key.key}`)).json()) as EmbedInfo;
    const link = new URL((info.avatar as { url: string }).url);
    expect((await app.raw.request(link.pathname + link.search)).status).toBe(200);
    link.searchParams.set("exp", String(Number(link.searchParams.get("exp")) + 1));
    expect((await app.raw.request(link.pathname + link.search)).status).toBe(401);
    // A link is for one file: its signature doesn't open another.
    writeFileSync(join(dir, "Other.vrm"), Buffer.concat([Buffer.from("glTF"), Buffer.alloc(16)]));
    const other = new URL((info.avatar as { url: string }).url);
    expect((await app.raw.request(`/avatars/files/Other.vrm${other.search}`)).status).toBe(401);
  });
});

describe("database", () => {
  it("copies existing data in on the first start, then keeps every change, across restarts", async () => {
    const db = new MemoryDatabase();
    const first = await signedIn((await openApp(cfg, db)).app);
    // The demo agents were copied in.
    expect(db.tables.get("agents")?.size).toBe(2);
    const created = (await (await first.request("/agents", json({ template: "tutor", name: "Kai" }))).json()) as { id: string };
    await first.request("/agents/demo-tutor", { method: "DELETE" });
    await first.request("/memory", json({ agentId: "demo-ava", endUser: "v1", text: "x" })); // memory is off: refused
    const text = await first.request("/knowledge/text", json({ title: "Returns", text: "Items can be returned within thirty days with a receipt." }));
    expect(text.status).toBe(201);
    const key = (await (await first.request("/auth/keys", json({ name: "CI" }))).json()) as { secret: string };
    // Give the background document processing a moment to finish and be written.
    await new Promise((r) => setTimeout(r, 50));

    // "Restart": a new app over the same database. Same people, agents, documents and keys.
    const second = (await openApp(cfg, db)).app;
    const login = await second.request("/auth/login", json({ email: OWNER.email, password: OWNER.password }));
    expect(login.status).toBe(200);
    const cookie = cookieOf(login);
    expect((await second.request("/agents", { headers: { cookie: first.cookie } })).status).toBe(200); // old session still valid
    const agents = (await (await second.request("/agents", { headers: { cookie } })).json()) as { id: string }[];
    expect(agents.map((a) => a.id).sort()).toEqual([created.id, "demo-ava"].sort());
    const docs = (await (await second.request("/knowledge", { headers: { cookie } })).json()) as { title: string; status: string }[];
    expect(docs).toMatchObject([{ title: "Returns", status: "ready" }]);
    const found = await second.request("/knowledge/search", { ...json({ query: "returned receipt" }), headers: { "content-type": "application/json", authorization: `Bearer ${key.secret}` } });
    expect(((await found.json()) as { passages: unknown[] }).passages).toHaveLength(1);
    expect(db.tables.get("meta")?.has("imported")).toBe(true);
  });

  it("stores survive a round trip with awkward text, and accounts never reach the database in the clear", async () => {
    expect(toJson({ t: "a\u0000b" })).toBe('{"t":"ab"}');
    const db = new MemoryDatabase();
    const accounts = new AccountStore(null);
    await accounts.attach(db, true);
    const user = await accounts.createUser("a@example.com", "A", "a long enough password", "owner");
    const { token } = accounts.startSession(user.id);
    const { secret } = accounts.createApiKey("k", user.id);
    const saved = JSON.stringify([...db.tables.values()].map((t) => [...t.values()]));
    for (const clear of ["a long enough password", token, secret]) expect(saved).not.toContain(clear);

    const memory = new MemoryStore(null);
    await memory.attach(db, true);
    const note = memory.add("agent", "v1", "Likes tea.");
    memory.add("agent", "v2", "Likes coffee.");
    memory.forget("v2");
    const again = new MemoryStore(null);
    await again.attach(db, false);
    expect(again.all()).toEqual([note]);

    const knowledge = new KnowledgeStore(null, null);
    await knowledge.attach(db, true);
    const doc = knowledge.addText("Hours", "The shop opens at nine and closes at five on weekdays.");
    await knowledge.idle();
    const reopened = new KnowledgeStore(null, null);
    await reopened.attach(db, false);
    expect((await reopened.search({ query: "shop opens", limit: 2 })).passages[0]?.documentId).toBe(doc.id);
    reopened.remove(doc.id);
    const empty = new KnowledgeStore(null, null);
    await empty.attach(db, false);
    expect(empty.list()).toHaveLength(0);
  });
});
