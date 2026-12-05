import type { ActivityItem, Connector, EmbedKey, ToolDef, WebhookSettings } from "@metaavatar/protocol";
import { describe, expect, it } from "vitest";
import { type ApiConfig, createApp, deriveServiceToken } from "./app";
import { openApp } from "./boot";
import { MemoryDatabase } from "./db";
import { checkArguments, sign } from "./integrations";
import { AgentStore } from "./store";
import { OWNER, cookieOf, sessionSettings, signedIn, TEST_ORIGIN } from "./testing";

const cfg: ApiConfig = {
  livekitUrl: "ws://lk",
  livekitApiKey: "k",
  livekitApiSecret: "secret-secret-secret-secret-32b",
  allowedOrigins: [TEST_ORIGIN],
  dataDir: null,
  publicUrl: "http://api",
};
const service = { authorization: `Bearer ${deriveServiceToken(cfg.livekitApiSecret)}`, "content-type": "application/json" };
const json = (body: unknown, method = "POST") => ({ method, body: JSON.stringify(body), headers: { "content-type": "application/json" } });

/** A stand-in for the outside world: records every outgoing request and answers as told. */
function outside(answer: (url: string, body: string) => Response | Promise<Response> = () => new Response("ok")) {
  const calls: { url: string; body: string; headers: Record<string, string> }[] = [];
  const fetchFn = (async (input: string | URL, init?: RequestInit) => {
    const call = { url: String(input), body: String(init?.body ?? ""), headers: init?.headers as Record<string, string> };
    calls.push(call);
    return answer(call.url, call.body);
  }) as typeof fetch;
  return { calls, fetchFn };
}

const ORDER_TOOL = {
  name: "check_order",
  description: "Looks up an order's status by its number.",
  url: "https://shop.example/hooks/order",
  parameters: [
    { name: "order_number", type: "string", description: "The order number", required: true },
    { name: "express", type: "boolean", required: false },
  ],
};

async function withTool(world = outside()) {
  const app = await signedIn(createApp({ ...cfg, fetchFn: world.fetchFn }, new AgentStore(null)));
  const tool = (await (await app.request("/tools", json(ORDER_TOOL))).json()) as ToolDef;
  const agent = (await (await app.request("/agents/demo-ava")).json()) as { draft: Record<string, unknown> };
  const { id: _id, ...draft } = agent.draft;
  const save = (over: object) => app.request("/agents/demo-ava/draft", json({ ...draft, ...over }, "PUT"));
  const start = async (body: object = {}) =>
    (await (await app.request("/sessions", json({ agentId: "demo-ava", version: "draft", ...body }))).json()) as { sessionId: string; agent: { vision: boolean } };
  const worker = (path: string, body: unknown = {}) => app.raw.request(path, { method: "POST", body: JSON.stringify(body), headers: service });
  return { app, tool, save, start, worker, world };
}

describe("tools", () => {
  it("checks the values the model gives before anything is sent", () => {
    const params = [
      { name: "n", type: "number" as const, description: "", required: true },
      { name: "flag", type: "boolean" as const, description: "", required: false },
      { name: "note", type: "string" as const, description: "", required: false },
    ];
    expect(checkArguments(params, { n: "42", flag: "true", note: 7, extra: "dropped" })).toEqual({ args: { n: 42, flag: true, note: "7" } });
    expect(checkArguments(params, {})).toMatchObject({ problem: expect.stringContaining('"n" is missing') });
    expect(checkArguments(params, { n: "many" })).toMatchObject({ problem: expect.stringContaining("number") });
    expect(checkArguments(params, { n: 1, flag: "maybe" })).toMatchObject({ problem: expect.stringContaining("true or false") });
    expect(checkArguments(params, "nonsense")).toHaveProperty("problem");
  });

  it("saves tools, refuses private addresses and duplicate names, and only signed-in people manage them", async () => {
    const { app, tool } = await withTool();
    expect(tool).toMatchObject({ name: "check_order", confirm: false });
    expect((await app.request("/tools", json(ORDER_TOOL))).status).toBe(409);
    expect((await app.request("/tools", json({ ...ORDER_TOOL, name: "Bad Name" }))).status).toBe(400);
    for (const url of ["http://localhost:9/x", "http://192.168.1.5/x", "ftp://shop.example/x", "not a url"]) {
      expect((await app.request("/tools", json({ ...ORDER_TOOL, name: "other", url }))).status, url).toBe(400);
    }
    const changed = (await (await app.request(`/tools/${tool.id}`, json({ ...ORDER_TOOL, confirm: true }, "PUT"))).json()) as ToolDef;
    expect(changed).toMatchObject({ id: tool.id, confirm: true });
    expect((await app.raw.request("/tools")).status).toBe(401);
    expect((await app.raw.request("/tools", { headers: service })).status).toBe(403);
    expect((await app.request(`/tools/${tool.id}`, { method: "DELETE" })).status).toBe(204);
    expect((await app.request(`/tools/${tool.id}`, { method: "DELETE" })).status).toBe(404);
  });

  it("lets the worker call a tool only in a conversation whose agent has it, signed, and logs it", async () => {
    const world = outside((_url, body) => new Response(`Order ${JSON.parse(body).arguments.order_number} ships tomorrow.`));
    const { app, tool, save, start, worker } = await withTool(world);

    // An agent without the tool: the conversation can't use it.
    const without = await start();
    expect((await worker(`/internal/sessions/${without.sessionId}/tools/${tool.id}`, { arguments: { order_number: "A1" } })).status).toBe(404);

    await save({ tools: [tool.id, "tool_gone"] });
    const session = await start({ endUserRef: "v1" });
    const settings = (await sessionSettings(app, cfg, session.sessionId)) as unknown as { agent: { tools: string[] }; tools: Record<string, unknown>[] };
    expect(settings.agent.tools).toEqual([tool.id]);
    // The worker learns what the tool is for, never where it lives.
    expect(settings.tools).toHaveLength(1);
    expect(settings.tools[0]).toMatchObject({ id: tool.id, name: "check_order" });
    expect(JSON.stringify(settings)).not.toContain("shop.example");

    const res = await worker(`/internal/sessions/${session.sessionId}/tools/${tool.id}`, { arguments: { order_number: "A1", express: "true", junk: 1 } });
    expect(await res.json()).toEqual({ ok: true, text: "Order A1 ships tomorrow." });
    const sent = world.calls[0]!;
    expect(sent.url).toBe("https://shop.example/hooks/order");
    expect(JSON.parse(sent.body)).toEqual({
      tool: "check_order",
      arguments: { order_number: "A1", express: true },
      agentId: "demo-ava",
      sessionId: session.sessionId,
      endUser: "v1",
    });
    const { secret } = (await (await app.request("/webhooks")).json()) as WebhookSettings;
    expect(sent.headers["x-metaavatar-signature"]).toBe(sign(secret, sent.headers["x-metaavatar-timestamp"]!, sent.body));

    // A missing value is reported to the model without calling out.
    const missing = (await (await worker(`/internal/sessions/${session.sessionId}/tools/${tool.id}`, { arguments: {} })).json()) as { ok: boolean; text: string };
    expect(missing.ok).toBe(false);
    expect(world.calls).toHaveLength(1);

    // Only the worker may ask, and not for another conversation.
    expect((await app.request(`/internal/sessions/${session.sessionId}/tools/${tool.id}`, json({}))).status).toBe(403);
    expect((await worker(`/internal/sessions/ses_other/tools/${tool.id}`, {})).status).toBe(404);

    const activity = (await (await app.request("/activity")).json()) as ActivityItem[];
    expect(activity.map((a) => [a.kind, a.name, a.ok])).toEqual([
      ["tool", "check_order", false],
      ["tool", "check_order", true],
    ]);
  });

  it("turns failures and slow answers into something the model can say", async () => {
    let mode: "error" | "throw" = "error";
    const world = outside(() => {
      if (mode === "throw") throw Object.assign(new Error("slow"), { name: "TimeoutError" });
      return new Response("boom", { status: 500 });
    });
    const { app, tool } = await withTool(world);
    const tryIt = async () => (await (await app.request(`/tools/${tool.id}/test`, json({ arguments: { order_number: "A1" } }))).json()) as { ok: boolean; text: string };
    expect(await tryIt()).toMatchObject({ ok: false, text: expect.stringContaining("error (500)") });
    mode = "throw";
    expect(await tryIt()).toMatchObject({ ok: false, text: expect.stringContaining("took too long") });
  });
});

describe("connectors", () => {
  it("keeps a connector's token to itself and the worker, and drops removed ones from conversations", async () => {
    const { app, save, start } = await withTool();
    const made = await app.request("/connectors", json({ name: "Calendar", url: "https://mcp.example/mcp", token: "tok-secret", allowedTools: ["list_events"] }));
    expect(made.status).toBe(201);
    const connector = (await made.json()) as Connector;
    expect(connector).toMatchObject({ name: "Calendar", hasToken: true, allowedTools: ["list_events"] });
    expect(await (await app.request("/connectors")).text()).not.toContain("tok-secret");
    expect((await app.request("/connectors", json({ name: "Local", url: "http://127.0.0.1:9/mcp" }))).status).toBe(400);
    // Saving again without a token keeps the one that is there.
    await app.request(`/connectors/${connector.id}`, json({ name: "Team calendar", url: "https://mcp.example/mcp" }, "PUT"));

    await save({ connectors: [connector.id, "con_gone"] });
    const session = await start();
    const settings = (await sessionSettings(app, cfg, session.sessionId)) as unknown as { connectors: unknown[]; agent: { connectors: string[] } };
    expect(settings.agent.connectors).toEqual([connector.id]);
    expect(settings.connectors).toEqual([{ name: "Team calendar", url: "https://mcp.example/mcp", token: "tok-secret", allowedTools: [] }]);

    expect((await app.request(`/connectors/${connector.id}`, { method: "DELETE" })).status).toBe(204);
    expect(((await sessionSettings(app, cfg, (await start()).sessionId)) as unknown as { connectors: unknown[] }).connectors).toEqual([]);
  });
});

describe("webhooks and hand-off", () => {
  it("tells the webhook address, signed, when a person is asked for and when a conversation ends", async () => {
    const world = outside();
    const { app, start, worker } = await withTool(world);
    expect((await app.request("/webhooks/test", json({}))).status).toBe(400);
    expect((await app.request("/webhooks", json({ url: "http://10.0.0.1/hook" }, "PUT"))).status).toBe(400);
    const set = (await (await app.request("/webhooks", json({ url: "https://crm.example/hook" }, "PUT"))).json()) as WebhookSettings;
    expect(set.secret).toMatch(/^whsec_/);
    expect(await (await app.request("/webhooks/test", json({}))).json()).toEqual({ delivered: true });

    const session = await start({ endUserRef: "v9" });
    const handoff = await worker(`/internal/sessions/${session.sessionId}/handoff`, { reason: "Wants a refund over the limit" });
    expect(await handoff.json()).toEqual({ notified: true });
    expect((await worker(`/internal/sessions/${session.sessionId}/ended`, { reason: "visitor left" })).status).toBe(204);
    // Reported once: a second "ended" for the same conversation sends nothing.
    expect((await worker(`/internal/sessions/${session.sessionId}/ended`, {})).status).toBe(204);
    await new Promise((r) => setTimeout(r, 20));

    const events = world.calls.map((c) => JSON.parse(c.body) as { type: string; data: Record<string, unknown> });
    expect(events.map((e) => e.type)).toEqual(["test", "handoff.requested", "session.ended"]);
    expect(events[1]!.data).toMatchObject({ sessionId: session.sessionId, agentId: "demo-ava", endUser: "v9", reason: "Wants a refund over the limit" });
    expect(events[2]!.data).toMatchObject({ sessionId: session.sessionId, reason: "visitor left" });
    for (const c of world.calls) {
      expect(c.url).toBe("https://crm.example/hook");
      expect(c.headers["x-metaavatar-signature"]).toBe(sign(set.secret, c.headers["x-metaavatar-timestamp"]!, c.body));
    }
    // After the conversation ended, its tools are closed too.
    expect((await worker(`/internal/sessions/${session.sessionId}/handoff`, {})).status).toBe(404);

    // A new secret replaces the old one.
    const rotated = (await (await app.request("/webhooks/rotate", json({}))).json()) as WebhookSettings;
    expect(rotated.secret).not.toBe(set.secret);
    expect(rotated.url).toBe("https://crm.example/hook");
  });

  it("says so in the log when the webhook address keeps failing, and without a webhook says nobody was told", async () => {
    const world = outside(() => new Response("no", { status: 503 }));
    const { app, start, worker } = await withTool(world);
    const session = await start();
    expect(await (await worker(`/internal/sessions/${session.sessionId}/handoff`, { reason: "x" })).json()).toEqual({ notified: false });
    await app.request("/webhooks", json({ url: "https://crm.example/hook" }, "PUT"));
    expect(await (await app.request("/webhooks/test", json({}))).json()).toEqual({ delivered: false });
    const log = (await (await app.request("/activity")).json()) as ActivityItem[];
    expect(log[0]).toMatchObject({ kind: "webhook", name: "test", ok: false });
  });
});

describe("vision and visitor tokens", () => {
  it("offers camera and screen only when the agent allows it, and never to children", async () => {
    const { save, start } = await withTool();
    expect((await start()).agent.vision).toBe(false);
    await save({ vision: true });
    expect((await start()).agent.vision).toBe(true);
    await save({ vision: true, audience: "kids" });
    expect((await start()).agent.vision).toBe(false);
  });

  it("uses the visitor a site's server vouched for, and refuses a token that was changed", async () => {
    const { app, save } = await withTool();
    await save({ memory: true });
    await app.request("/agents/demo-ava/publish", json({ note: "memory on" }));
    const key = (await (await app.request("/embed-keys", json({ agentId: "demo-ava" }))).json()) as EmbedKey;
    expect((await app.raw.request("/embed/tokens", json({ endUser: "customer-42" }))).status).toBe(401);
    const { token } = (await (await app.request("/embed/tokens", json({ endUser: "customer-42" }))).json()) as { token: string };
    expect(token).toMatch(/^eu_/);

    const visit = (body: object) => app.raw.request("/sessions", json({ agentId: "demo-ava", embedKey: key.key, ...body }));
    const ok = await visit({ endUserRef: "someone-else", endUserToken: token });
    expect(ok.status).toBe(201);
    const settings = await sessionSettings(app, cfg, ((await ok.json()) as { sessionId: string }).sessionId);
    expect(settings.endUser).toBe("customer-42");
    const forged = `${token.slice(0, -3)}abc`;
    expect((await visit({ endUserToken: forged })).status).toBe(401);
    expect((await visit({ endUserToken: "eu_bm90.anVuaw" })).status).toBe(401);
  });

  it("lets a website that an embed key lists call the embed routes itself, and nothing else", async () => {
    const { app } = await withTool();
    const key = (await (await app.request("/embed-keys", json({ agentId: "demo-ava", origins: ["https://shop.example"] }))).json()) as EmbedKey;
    const from = (origin: string, path: string, init: RequestInit = {}) =>
      app.raw.request(path, { ...init, headers: { ...(init.headers as object), origin } });
    const allowed = await from("https://shop.example", `/embed/info?key=${key.key}`);
    expect(allowed.status).toBe(200);
    expect(allowed.headers.get("access-control-allow-origin")).toBe("https://shop.example");
    // The browser names the calling site, so a made-up "origin" value in the request can't override it.
    expect((await from("https://evil.example", `/embed/info?key=${key.key}&origin=https://shop.example`)).status).toBe(403);
    expect((await from("https://evil.example", `/embed/info?key=${key.key}`)).headers.get("access-control-allow-origin")).toBeNull();
    const session = await from("https://shop.example", "/sessions", json({ agentId: "demo-ava", embedKey: key.key }));
    expect(session.status).toBe(201);
    expect((await from("https://shop.example", "/agents")).headers.get("access-control-allow-origin")).toBeNull();
  });
});

describe("integrations in the database", () => {
  it("keeps tools, connectors, the signing secret and the log across a restart", async () => {
    const db = new MemoryDatabase();
    const first = await signedIn((await openApp(cfg, db)).app);
    const tool = (await (await first.request("/tools", json(ORDER_TOOL))).json()) as ToolDef;
    await first.request("/connectors", json({ name: "Calendar", url: "https://mcp.example/mcp", token: "t" }));
    const before = (await (await first.request("/webhooks", json({ url: "https://crm.example/hook" }, "PUT"))).json()) as WebhookSettings;

    const second = (await openApp(cfg, db)).app;
    const cookie = cookieOf(await second.request("/auth/login", { ...json({ email: OWNER.email, password: OWNER.password }), headers: { "content-type": "application/json", origin: TEST_ORIGIN } }));
    const get = async <T>(path: string) => (await (await second.request(path, { headers: { cookie } })).json()) as T;
    expect((await get<ToolDef[]>("/tools")).map((t) => t.id)).toEqual([tool.id]);
    expect(await get<Connector[]>("/connectors")).toMatchObject([{ name: "Calendar", hasToken: true }]);
    expect(await get<WebhookSettings>("/webhooks")).toEqual(before);
  });
});
