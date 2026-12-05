import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import {
  type ApiKeyInfo,
  type AuthStatus,
  type AvatarRef,
  ChangePasswordRequest,
  CreateApiKeyRequest,
  CreateEmbedKeyRequest,
  CreateSessionRequest,
  type CreateSessionResponse,
  ConnectorInput,
  type EmbedInfo,
  EndUserTokenRequest,
  ForgeCreateRequest,
  type ForgeJob,
  ForgeReviewRequest,
  ForgeRigRequest,
  PortraitRig,
  ToolInput,
  WebhookInput,
  KnowledgeSearchRequest,
  KnowledgeTextRequest,
  KnowledgeUrlRequest,
  LoginRequest,
  MemoryAddRequest,
  MemorySearchRequest,
  PublishRequest,
  SignupRequest,
  type User,
} from "@metaavatar/protocol";
import { type Context, Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { cors } from "hono/cors";
import { AccessToken, RoomAgentDispatch, RoomConfiguration } from "livekit-server-sdk";
import { AccountError, AccountNotFound, AccountStore, siteOrigin } from "./accounts";
import { type Database, StorageError } from "./db";
import { ForgeError, ForgeNotFound, ForgeStore, GeminiScanner, MAX_IMAGE_BYTES, OwnerReviewScanner } from "./forge";
import { IntegrationError, IntegrationNotFound, IntegrationsStore } from "./integrations";
import { GeminiEmbedder } from "./knowledge/embedder";
import { KnowledgeError, KnowledgeNotFound, KnowledgeStore, MAX_FILE_BYTES } from "./knowledge/store";
import { MemoryStore } from "./memory";
import { AgentStore, ConflictError, NotFoundError } from "./store";
import { TEMPLATES } from "./templates";

export const AGENT_NAME = "meta-avatar";
const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const MAX_AVATAR_BYTES = 80 * 1024 * 1024;
const MAX_THUMB_BYTES = 400 * 1024;
const SESSION_COOKIE = "ma_session";
/** How long a conversation is kept track of (for its tools and its "ended" event). */
const SESSION_MS = 6 * 60 * 60_000;
const MAX_SESSIONS = 2000;
/** How long a signed avatar link given to an embed visitor keeps working. */
const AVATAR_LINK_MS = 6 * 60 * 60_000;

/** Who is making a request. */
export type Principal =
  | { kind: "user"; user: User; token: string }
  | { kind: "key"; key: ApiKeyInfo }
  /** The agent worker (and the eval script), holding the service token. */
  | { kind: "service" };
type Env = { Variables: { principal: Principal | null } };

export interface ApiConfig {
  livekitUrl: string;
  livekitApiKey: string;
  livekitApiSecret: string;
  allowedOrigins: string[];
  /** Where agents.json and uploaded avatars live. null keeps everything in memory (tests). */
  dataDir: string | null;
  /** Folder of .vrm avatar models. null turns the avatar library off (tests). */
  avatarDir?: string | null;
  /** Public base URL of this API, used in links to uploaded avatar files. */
  publicUrl: string;
  /** Gemini key for knowledge-base embeddings; without it, search matches on words only. */
  geminiApiKey?: string;
  embedModel?: string;
  /** Overrides the embedder's "unrelated" level (see GeminiEmbedder.minSimilarity). */
  minSimilarity?: number;
  /** Signs avatar links for embed visitors. Random per process when not given (tests). */
  authSecret?: string;
  /** What the worker sends as its bearer token. Derived from the LiveKit secret when not given. */
  serviceToken?: string;
  /** Postgres connection string. Without it, data is kept in files under dataDir. */
  databaseUrl?: string;
  /** Lets tools, connectors and webhooks point at this machine or a private network (development). */
  allowLocalTools?: boolean;
  /** Replaces fetch for outgoing tool calls and webhooks (tests). */
  fetchFn?: typeof fetch;
  /** "off": pictures for the Avatar Forge are never sent to Gemini; the owner reviews each one. */
  forgeScan?: "gemini" | "off";
  forgeScanModel?: string;
}

/** The check a Forge picture gets: Gemini when there is a key and it isn't switched off, else the owner. */
export function forgeScanner(cfg: ApiConfig) {
  if (cfg.forgeScan === "off") return new OwnerReviewScanner("Automatic picture checks are switched off for this workspace.");
  return cfg.geminiApiKey ? new GeminiScanner(cfg.geminiApiKey, cfg.forgeScanModel) : new OwnerReviewScanner();
}

/**
 * The token the agent worker uses to call this API. Both sides can work it out from the LiveKit
 * secret they already share, so nothing extra has to be configured; SERVICE_TOKEN overrides it.
 * (The worker computes the same value in agent_worker/settings.py.)
 */
export function deriveServiceToken(livekitApiSecret: string): string {
  return createHmac("sha256", livekitApiSecret).update("metaavatar-service-token-v1").digest("hex");
}

/** AUTH_SECRET, or a random secret created once and kept in the data folder. */
function authSecret(env: NodeJS.ProcessEnv, dataDir: string | null): string | undefined {
  if (env.AUTH_SECRET?.trim()) return env.AUTH_SECRET.trim();
  if (!dataDir) return undefined;
  const file = join(dataDir, ".auth-secret");
  if (existsSync(file)) {
    const saved = readFileSync(file, "utf8").trim();
    if (saved.length >= 32) return saved;
  }
  const secret = randomBytes(32).toString("hex");
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(file, `${secret}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
  return secret;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  const port = env.API_PORT ?? "8787";
  const dataDir = env.DATA_DIR ?? join(REPO_ROOT, "data");
  const databaseUrl = env.DATABASE_URL?.trim();
  return {
    authSecret: authSecret(env, dataDir),
    allowLocalTools: env.TOOLS_ALLOW_LOCAL === "1",
    forgeScan: env.FORGE_SCAN === "off" ? "off" : "gemini",
    forgeScanModel: env.FORGE_SCAN_MODEL?.trim() || undefined,
    serviceToken: env.SERVICE_TOKEN?.trim() || undefined,
    // "off" keeps data in files even when a start script exports a default database address.
    databaseUrl: databaseUrl && databaseUrl !== "off" ? databaseUrl : undefined,
    livekitUrl: env.LIVEKIT_URL ?? "ws://localhost:7880",
    livekitApiKey: env.LIVEKIT_API_KEY ?? "devkey",
    livekitApiSecret: env.LIVEKIT_API_SECRET ?? "secret",
    allowedOrigins: (env.STUDIO_ORIGIN ?? "http://localhost:3100").split(",").map((s) => s.trim()),
    dataDir,
    avatarDir: env.AVATAR_DIR ?? join(REPO_ROOT, "assets", "avatars"),
    publicUrl: env.API_PUBLIC_URL ?? `http://localhost:${port}`,
    geminiApiKey: (env.LIVE_MODEL_API_KEY || env.GEMINI_API_KEY || "").trim() || undefined,
    embedModel: env.GEMINI_EMBED_MODEL || undefined,
    minSimilarity: env.KNOWLEDGE_MIN_SIMILARITY ? Number(env.KNOWLEDGE_MIN_SIMILARITY) : undefined,
  };
}

/** Allows `max` requests per `windowMs` per caller address (in memory; one API process). */
function rateLimit(max: number, windowMs: number): MiddlewareHandler<Env> {
  const hits = new Map<string, number[]>();
  return async (c, next) => {
    if (c.req.method === "OPTIONS") return next();
    const info = (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming;
    const who = info?.socket?.remoteAddress ?? "local";
    const now = Date.now();
    const recent = (hits.get(who) ?? []).filter((t) => now - t < windowMs);
    if (recent.length >= max) {
      c.header("retry-after", String(Math.ceil((windowMs - (now - recent[0]!)) / 1000)));
      return c.json({ error: "too_many_requests" }, 429);
    }
    recent.push(now);
    hits.set(who, recent);
    if (hits.size > 5000) hits.clear();
    return next();
  };
}

export function geminiEmbedder(cfg: ApiConfig): GeminiEmbedder {
  const e = new GeminiEmbedder(cfg.geminiApiKey!, cfg.embedModel);
  if (cfg.minSimilarity !== undefined && Number.isFinite(cfg.minSimilarity)) e.minSimilarity = cfg.minSimilarity;
  return e;
}

export function createApp(
  cfg: ApiConfig,
  store = new AgentStore(cfg.dataDir && join(cfg.dataDir, "agents.json")),
  knowledge = new KnowledgeStore(
    cfg.dataDir && join(cfg.dataDir, "knowledge"),
    cfg.geminiApiKey ? geminiEmbedder(cfg) : null,
  ),
  memory = new MemoryStore(cfg.dataDir && join(cfg.dataDir, "memory.json")),
  accounts = new AccountStore(cfg.dataDir && join(cfg.dataDir, "accounts.json")),
  db: Database | null = null,
  integrations = new IntegrationsStore(cfg.dataDir && join(cfg.dataDir, "integrations.json"), cfg.fetchFn, cfg.allowLocalTools),
  forge = new ForgeStore(cfg.dataDir && join(cfg.dataDir, "forge.json"), cfg.dataDir && join(cfg.dataDir, "forge"), forgeScanner(cfg)),
): Hono<Env> {
  const app = new Hono<Env>();
  const avatarDir = cfg.avatarDir ?? null;
  const secret = cfg.authSecret ?? randomBytes(32).toString("hex");
  const serviceToken = cfg.serviceToken ?? deriveServiceToken(cfg.livekitApiSecret);
  const secureCookies = cfg.publicUrl.startsWith("https://");
  /** Conversations in progress: what the worker collects, and what the conversation may use. */
  const sessions = new Map<
    string,
    { payload: unknown; agentId: string; endUser?: string; toolIds: string[]; startedAt: number; expires: number }
  >();
  const liveSession = (id: string) => {
    const session = sessions.get(id);
    return session && session.expires > Date.now() ? session : undefined;
  };

  app.use(
    "*",
    cors({
      // Studio's own pages may call everything. Other websites may only call the two routes an
      // embedded agent needs, and only if an embed key lists them (or is open to any website).
      origin: (origin, c) => {
        if (cfg.allowedOrigins.includes(origin)) return origin;
        const embedRoute = c.req.path === "/embed/info" || c.req.path === "/sessions" || c.req.path.startsWith("/avatars/files/");
        return embedRoute && accounts.embedKeys().some((k) => k.origins.length === 0 || k.origins.includes(origin)) ? origin : null;
      },
      allowMethods: ["GET", "POST", "PUT", "DELETE"],
      exposeHeaders: ["etag"],
      allowHeaders: ["content-type", "x-filename", "x-based-on", "authorization"],
      // Studio signs in with a cookie, which browsers only send when this is allowed.
      credentials: true,
      maxAge: 600,
    }),
  );

  // Basic hardening. Responses are data, never pages: no sniffing, no framing, no referrer.
  app.use("*", async (c, next) => {
    await next();
    c.header("x-content-type-options", "nosniff");
    c.header("x-frame-options", "DENY");
    c.header("referrer-policy", "no-referrer");
    if (!c.res.headers.has("cache-control")) c.header("cache-control", "no-store");
  });

  // --- Who is asking ---------------------------------------------------------------------------
  // Three ways in: a person's sign-in cookie (Studio), an API key (someone's server), or the service
  // token (our own worker). Everything except the short list in isPublic() needs one of them.
  const sameSecret = (a: string, b: string) =>
    timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());
  const identify = (c: Context<Env>): Principal | null | "invalid" => {
    const bearer = /^Bearer\s+(\S+)$/i.exec(c.req.header("authorization") ?? "")?.[1];
    if (bearer) {
      if (sameSecret(bearer, serviceToken)) return { kind: "service" };
      const key = bearer.startsWith("mak_") ? accounts.apiKeyFor(bearer) : null;
      return key ? { kind: "key", key } : "invalid";
    }
    const token = getCookie(c, SESSION_COOKIE);
    const user = token ? accounts.userForSession(token) : null;
    return user && token ? { kind: "user", user, token } : null;
  };
  const isPublic = (method: string, path: string) =>
    (method === "GET" && (path === "/health" || path === "/auth/status" || path === "/embed/info")) ||
    (method === "POST" && ["/auth/signup", "/auth/login", "/auth/logout"].includes(path)) ||
    // These two decide for themselves: a signed-in caller, or an embed key / a signed link.
    (method === "POST" && path === "/sessions") ||
    (method === "GET" && path.startsWith("/avatars/files/"));
  // The worker only needs to read a conversation's settings, search documents and keep notes.
  const serviceMay = (method: string, path: string) =>
    path.startsWith("/internal/") ||
    (method === "POST" && ["/sessions", "/knowledge/search", "/memory", "/memory/search"].includes(path));
  const originAllowed = (c: Context<Env>) => cfg.allowedOrigins.includes(c.req.header("origin") ?? "");

  app.use("*", async (c, next) => {
    const method = c.req.method;
    const path = c.req.path;
    const who = identify(c);
    if (who === "invalid") return c.json({ error: "invalid_token" }, 401);
    const changes = !["GET", "HEAD", "OPTIONS"].includes(method);
    // A cookie is sent by the browser on its own, so a change made with one must come from a page
    // of ours. (Bearer tokens are added by code on purpose and need no such check.)
    if (who?.kind === "user" && changes && !originAllowed(c)) return c.json({ error: "bad_origin" }, 403);
    // Signing in sets a cookie: refuse it from a page that isn't ours (no Origin means no browser).
    if (path.startsWith("/auth/") && changes && c.req.header("origin") && !originAllowed(c)) {
      return c.json({ error: "bad_origin" }, 403);
    }
    c.set("principal", who);
    if (!isPublic(method, path)) {
      if (!who) return c.json({ error: "unauthorized" }, 401);
      if (who.kind === "service" ? !serviceMay(method, path) : path.startsWith("/internal/")) {
        return c.json({ error: "forbidden" }, 403);
      }
      // People and keys are managed by a signed-in person, never by a key.
      if (path.startsWith("/auth/") && who.kind !== "user") return c.json({ error: "needs_sign_in" }, 403);
    }
    await next();
    // With a database, a change is only "done" once it is written; a failed write becomes an error.
    if (changes) await db?.settled();
  });
  const signedIn = (c: Context<Env>): { user: User; token: string } => {
    const who = c.get("principal");
    if (who?.kind !== "user") throw new Error("route reached without a signed-in user");
    return who;
  };
  const ownerOnly: MiddlewareHandler<Env> = async (c, next) => {
    const who = c.get("principal");
    if (who?.kind !== "user" || who.user.role !== "owner") return c.json({ error: "owner_only" }, 403);
    return next();
  };

  // Signed avatar links: an embed visitor has no cookie, so the model file's address carries proof
  // that this API handed it out, and until when.
  const avatarSignature = (file: string, exp: number) =>
    createHmac("sha256", secret).update(`avatar:${file}:${exp}`).digest("base64url");
  const avatarPrefix = `${cfg.publicUrl}/avatars/files/`;
  const signAvatar = (avatar: AvatarRef): AvatarRef => {
    if (avatar.kind === "procedural" || !avatar.url.startsWith(avatarPrefix)) return avatar;
    const base = avatar.url.split("?")[0]!;
    const file = decodeURIComponent(base.slice(avatarPrefix.length));
    const exp = Date.now() + AVATAR_LINK_MS;
    return { ...avatar, url: `${base}?exp=${exp}&sig=${avatarSignature(file, exp)}` };
  };
  const avatarLinkValid = (file: string, exp: string | undefined, sig: string | undefined) =>
    Boolean(exp && sig && Number(exp) > Date.now() && sameSecret(sig, avatarSignature(file, Number(exp))));
  // JSON bodies are small; file uploads (avatars, documents) check their own, larger limits.
  const smallBody = bodyLimit({ maxSize: 2 * 1024 * 1024, onError: (c) => c.json({ error: "too_large" }, 413) });
  for (const path of ["/agents/*", "/sessions", "/memory/*", "/memory", "/knowledge/text", "/knowledge/url", "/knowledge/search", "/auth/*", "/embed-keys", "/embed/tokens", "/tools", "/tools/*", "/connectors", "/connectors/*", "/webhooks", "/webhooks/*", "/internal/*", "/forge", "/forge/:id/rig", "/forge/:id/review"]) {
    app.use(path, smallBody);
  }
  // Starting a conversation costs model quota and fetching a web page makes this server call out,
  // so both are limited per caller. Generous for one person, tight for a script.
  app.use("/sessions", rateLimit(30, 60_000));
  app.use("/knowledge/url", rateLimit(20, 60_000));
  app.use("/embed/info", rateLimit(120, 60_000));
  // Each picture sent to the Forge is checked by a model, which costs quota.
  const forgeUploadLimit = rateLimit(20, 60_000);
  app.use("/forge/:id/image", async (c, next) => (c.req.method === "PUT" ? forgeUploadLimit(c, next) : next()));
  // Slows down password guessing: ten tries per address every five minutes.
  const loginLimit = rateLimit(10, 5 * 60_000);
  app.use("/auth/login", loginLimit);
  app.use("/auth/signup", loginLimit);

  app.onError((err, c) => {
    if (err instanceof NotFoundError || err instanceof KnowledgeNotFound) return c.json({ error: "not_found" }, 404);
    if (err instanceof ConflictError) return c.json({ error: "conflict" }, 409);
    if (err instanceof KnowledgeError) return c.json({ error: err.code }, 400);
    if (err instanceof AccountNotFound) return c.json({ error: "not_found" }, 404);
    if (err instanceof AccountError) return c.json({ error: err.code }, err.status as 400);
    if (err instanceof StorageError) return c.json({ error: "storage_unavailable" }, 503);
    if (err instanceof IntegrationNotFound || err instanceof ForgeNotFound) return c.json({ error: "not_found" }, 404);
    if (err instanceof ForgeError) return c.json({ error: err.code, problems: err.problems }, err.status as 400);
    if (err instanceof IntegrationError) return c.json({ error: err.code }, err.code === "name_taken" ? 409 : 400);
    if (err.name === "ZodError") return c.json({ error: "invalid_request", issues: JSON.parse(err.message) }, 400);
    console.error(err);
    return c.json({ error: "internal" }, 500);
  });

  app.get("/health", (c) => c.json({ ok: true }));

  // Non-secret workspace configuration for Studio's settings page. Never returns the key itself.
  app.get("/workspace", (c) =>
    c.json({
      model: process.env.GEMINI_LIVE_MODEL ?? "gemini-3.1-flash-live-preview",
      apiVersion: process.env.GEMINI_API_VERSION ?? "v1alpha",
      thinkingLevel: process.env.GEMINI_THINKING_LEVEL ?? "minimal",
      turnSilenceMs: Number(process.env.TURN_SILENCE_MS ?? 500),
      geminiKeyConfigured: Boolean(process.env.LIVE_MODEL_API_KEY || process.env.GEMINI_API_KEY),
      embedModel: cfg.geminiApiKey ? (cfg.embedModel ?? "gemini-embedding-001") : null,
      livekitUrl: cfg.livekitUrl,
      dataDir: cfg.dataDir,
      avatarDir,
      storage: db ? "postgres" : cfg.dataDir ? "files" : "memory",
    }),
  );

  // --- Accounts --------------------------------------------------------------------------------
  const startCookie = (c: Context<Env>, userId: string) => {
    const { token, maxAgeSec } = accounts.startSession(userId);
    // HttpOnly: page scripts can't read it. SameSite=Lax: other sites can't use it to make changes.
    setCookie(c, SESSION_COOKIE, token, { httpOnly: true, sameSite: "Lax", path: "/", maxAge: maxAgeSec, secure: secureCookies });
  };
  app.get("/auth/status", (c) => {
    const who = c.get("principal");
    const body: AuthStatus = { needsSetup: !accounts.hasUsers(), user: who?.kind === "user" ? who.user : null };
    return c.json(body);
  });
  // First run only: creates the owner. Everyone after that is added by the owner (POST /auth/users).
  app.post("/auth/signup", async (c) => {
    const { email, name, password } = SignupRequest.parse(await c.req.json().catch(() => ({})));
    const user = await accounts.createUser(email, name, password, "owner", true);
    startCookie(c, user.id);
    return c.json({ user }, 201);
  });
  app.post("/auth/login", async (c) => {
    const parsed = LoginRequest.safeParse(await c.req.json().catch(() => ({})));
    const user = parsed.success ? await accounts.verifyLogin(parsed.data.email, parsed.data.password) : null;
    // One answer for "no such account" and "wrong password", so emails can't be probed.
    if (!user) return c.json({ error: "wrong_login" }, 401);
    startCookie(c, user.id);
    return c.json({ user });
  });
  app.post("/auth/logout", (c) => {
    const token = getCookie(c, SESSION_COOKIE);
    if (token) accounts.endSession(token);
    deleteCookie(c, SESSION_COOKIE, { path: "/", secure: secureCookies });
    return c.body(null, 204);
  });
  app.post("/auth/password", async (c) => {
    const { user, token } = signedIn(c);
    const { current, next } = ChangePasswordRequest.parse(await c.req.json().catch(() => ({})));
    await accounts.changePassword(user.id, current, next, token);
    return c.body(null, 204);
  });
  app.get("/auth/users", (c) => c.json(accounts.users()));
  app.post("/auth/users", ownerOnly, async (c) => {
    const { email, name, password } = SignupRequest.parse(await c.req.json().catch(() => ({})));
    return c.json(await accounts.createUser(email, name, password, "member"), 201);
  });
  app.delete("/auth/users/:id", ownerOnly, (c) => {
    accounts.removeUser(c.req.param("id"));
    return c.body(null, 204);
  });
  app.get("/auth/keys", (c) => c.json(accounts.apiKeys()));
  app.post("/auth/keys", async (c) => {
    const { name } = CreateApiKeyRequest.parse(await c.req.json().catch(() => ({})));
    return c.json(accounts.createApiKey(name, signedIn(c).user.id), 201);
  });
  app.delete("/auth/keys/:id", (c) => {
    accounts.revokeApiKey(c.req.param("id"));
    return c.body(null, 204);
  });

  // --- Embeds ----------------------------------------------------------------------------------
  // An embed key is publishable (it sits in a web page). It can do one thing: start a conversation
  // with one agent's published version, from the sites listed on it.
  // Where the embed is shown. A website calling the API itself (the SDK) is named by the browser in
  // the Origin header; our own embed page (an iframe) reports the page that frames it.
  const embedSite = (c: Context<Env>, reported: string | undefined) => {
    const header = c.req.header("origin");
    return header && !cfg.allowedOrigins.includes(header) ? header : reported;
  };
  // Visitor tokens: a site's server vouches for who a visitor is, so memory can't be read by
  // someone who merely guesses another visitor's reference.
  const visitorSignature = (payload: string) => createHmac("sha256", secret).update(`visitor:${payload}`).digest("base64url");
  const visitorToken = (endUser: string, ttlMinutes: number) => {
    const payload = Buffer.from(JSON.stringify({ u: endUser, exp: Date.now() + ttlMinutes * 60_000 })).toString("base64url");
    return `eu_${payload}.${visitorSignature(payload)}`;
  };
  const visitorFrom = (token: string): string | null => {
    const [payload, sig] = token.replace(/^eu_/, "").split(".");
    if (!payload || !sig || !sameSecret(sig, visitorSignature(payload))) return null;
    try {
      const { u, exp } = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { u?: unknown; exp?: unknown };
      return typeof u === "string" && typeof exp === "number" && exp > Date.now() ? u : null;
    } catch {
      return null;
    }
  };
  const embedAllowed = (key: string | undefined, origin: string | undefined) => {
    const embed = key ? accounts.embedKeyFor(key) : null;
    if (!embed) return { embed: null, error: "unauthorized" as const, status: 401 as const };
    const site = origin ? siteOrigin(origin) : null;
    if (embed.origins.length && !(site && embed.origins.includes(site))) {
      return { embed: null, error: "site_not_allowed" as const, status: 403 as const };
    }
    return { embed, error: null, status: 200 as const };
  };
  app.get("/embed/info", (c) => {
    const { embed, error, status } = embedAllowed(c.req.query("key"), embedSite(c, c.req.query("origin")));
    if (!embed) return c.json({ error }, status);
    const agent = store.sessionConfig(embed.agentId, "published");
    if (!agent) return c.json({ error: "not_published" }, 409);
    const body: EmbedInfo = {
      agentId: agent.id,
      name: agent.name,
      role: agent.role,
      avatar: signAvatar(agent.avatar),
      framing: agent.framing,
      vision: agent.vision && agent.audience !== "kids",
    };
    return c.json(body);
  });
  // Called by a website's own server (with an API key) to say who a visitor is.
  app.post("/embed/tokens", async (c) => {
    const { endUser, ttlMinutes } = EndUserTokenRequest.parse(await c.req.json().catch(() => ({})));
    return c.json({ token: visitorToken(endUser, ttlMinutes), expiresAt: new Date(Date.now() + ttlMinutes * 60_000).toISOString() }, 201);
  });
  app.get("/embed-keys", (c) => c.json(accounts.embedKeys(c.req.query("agentId") || undefined)));
  app.post("/embed-keys", async (c) => {
    const { agentId, origins } = CreateEmbedKeyRequest.parse(await c.req.json().catch(() => ({})));
    store.get(agentId); // 404 for an agent that doesn't exist
    if (origins.some((o) => siteOrigin(o) === null)) return c.json({ error: "bad_url" }, 400);
    return c.json(accounts.createEmbedKey(agentId, origins), 201);
  });
  app.delete("/embed-keys/:id", (c) => {
    accounts.removeEmbedKey(c.req.param("id"));
    return c.body(null, 204);
  });

  // --- For the worker --------------------------------------------------------------------------
  // The settings of a conversation (instructions, the visitor's notes) are collected here by the
  // worker. They are not put in the visitor's LiveKit token, where the visitor could read them.
  app.get("/internal/sessions/:id", (c) => {
    const session = liveSession(c.req.param("id"));
    return session ? c.json(session.payload) : c.json({ error: "not_found" }, 404);
  });
  // The worker never sees a tool's address or the signing secret: it asks the API to make the call,
  // and the API only does so for a tool this conversation's agent is allowed to use.
  app.post("/internal/sessions/:id/tools/:toolId", async (c) => {
    const session = liveSession(c.req.param("id"));
    const tool = integrations.tool(c.req.param("toolId"));
    if (!session || !tool || !session.toolIds.includes(tool.id)) return c.json({ error: "not_found" }, 404);
    const body = (await c.req.json().catch(() => ({}))) as { arguments?: unknown };
    const context = { agentId: session.agentId, sessionId: c.req.param("id"), endUser: session.endUser };
    return c.json(await integrations.callTool(tool, body.arguments, context));
  });
  app.post("/internal/sessions/:id/handoff", async (c) => {
    const session = liveSession(c.req.param("id"));
    if (!session) return c.json({ error: "not_found" }, 404);
    const body = (await c.req.json().catch(() => ({}))) as { reason?: unknown };
    const reason = typeof body.reason === "string" ? body.reason.slice(0, 500) : "";
    const data = { sessionId: c.req.param("id"), agentId: session.agentId, endUser: session.endUser, reason };
    integrations.log({ kind: "handoff", name: "handoff_to_human", agentId: session.agentId, sessionId: data.sessionId, ok: true, ms: 0, detail: reason });
    void integrations.emit("handoff.requested", data);
    // Tells the worker whether anyone will actually hear about it, so the agent can say so honestly.
    return c.json({ notified: Boolean(integrations.webhooks().url) });
  });
  // The worker's record of a call it made itself (a connector's tool).
  app.post("/internal/sessions/:id/activity", async (c) => {
    const session = liveSession(c.req.param("id"));
    if (!session) return c.json({ error: "not_found" }, 404);
    const b = (await c.req.json().catch(() => ({}))) as { name?: unknown; ok?: unknown; ms?: unknown; detail?: unknown };
    integrations.log({
      kind: "connector",
      name: String(b.name ?? "").slice(0, 80) || "unknown",
      agentId: session.agentId,
      sessionId: c.req.param("id"),
      ok: b.ok !== false,
      ms: Number.isFinite(Number(b.ms)) ? Math.max(0, Math.round(Number(b.ms))) : 0,
      detail: String(b.detail ?? ""),
    });
    return c.body(null, 204);
  });
  app.post("/internal/sessions/:id/ended", async (c) => {
    const id = c.req.param("id");
    const session = liveSession(id);
    if (!session) return c.body(null, 204); // already reported, or long gone
    sessions.delete(id);
    const body = (await c.req.json().catch(() => ({}))) as { reason?: unknown };
    void integrations.emit("session.ended", {
      sessionId: id,
      agentId: session.agentId,
      endUser: session.endUser,
      durationSec: Math.round((Date.now() - session.startedAt) / 1000),
      reason: typeof body.reason === "string" ? body.reason.slice(0, 100) : "ended",
    });
    return c.body(null, 204);
  });

  // --- Tools, connectors, webhooks ---------------------------------------------------------------
  app.get("/tools", (c) => c.json(integrations.tools()));
  app.post("/tools", async (c) => c.json(integrations.saveTool(ToolInput.parse(await c.req.json().catch(() => ({})))), 201));
  app.put("/tools/:id", async (c) =>
    c.json(integrations.saveTool(ToolInput.parse(await c.req.json().catch(() => ({}))), c.req.param("id"))),
  );
  app.delete("/tools/:id", (c) => {
    integrations.removeTool(c.req.param("id"));
    return c.body(null, 204);
  });
  // Studio's "Try it": the same signed call an agent would make.
  app.post("/tools/:id/test", async (c) => {
    const tool = integrations.tool(c.req.param("id"));
    if (!tool) return c.json({ error: "not_found" }, 404);
    const body = (await c.req.json().catch(() => ({}))) as { arguments?: unknown };
    return c.json(await integrations.callTool(tool, body.arguments, { sessionId: "test" }));
  });
  app.get("/connectors", (c) => c.json(integrations.connectors()));
  app.post("/connectors", async (c) =>
    c.json(integrations.saveConnector(ConnectorInput.parse(await c.req.json().catch(() => ({})))), 201),
  );
  app.put("/connectors/:id", async (c) =>
    c.json(integrations.saveConnector(ConnectorInput.parse(await c.req.json().catch(() => ({}))), c.req.param("id"))),
  );
  app.delete("/connectors/:id", (c) => {
    integrations.removeConnector(c.req.param("id"));
    return c.body(null, 204);
  });
  app.get("/webhooks", (c) => c.json(integrations.webhooks()));
  app.put("/webhooks", async (c) => c.json(integrations.setWebhookUrl(WebhookInput.parse(await c.req.json().catch(() => ({}))).url)));
  app.post("/webhooks/rotate", (c) => c.json(integrations.rotateSecret()));
  app.post("/webhooks/test", async (c) => {
    if (!integrations.webhooks().url) return c.json({ error: "no_webhook" }, 400);
    return c.json({ delivered: await integrations.emit("test", { message: "A test event from your workspace." }, []) });
  });
  app.get("/activity", (c) => c.json(integrations.activity()));

  // --- Agents --------------------------------------------------------------------------------
  app.get("/templates", (c) => c.json(TEMPLATES));
  app.get("/agents", (c) => c.json(store.list()));
  app.post("/agents", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { template?: string; name?: string };
    return c.json(store.create(body.template, body.name), 201);
  });
  app.get("/agents/:id", (c) => c.json(store.get(c.req.param("id"))));
  app.put("/agents/:id/draft", async (c) =>
    c.json(store.updateDraft(c.req.param("id"), await c.req.json(), c.req.header("x-based-on") || undefined)),
  );
  app.post("/agents/:id/publish", async (c) => {
    const { note } = PublishRequest.parse(await c.req.json().catch(() => ({})));
    return c.json(store.publish(c.req.param("id"), note));
  });
  // Save the draft as a version without making it live (a checkpoint).
  app.post("/agents/:id/versions", async (c) => {
    const { note } = PublishRequest.parse(await c.req.json().catch(() => ({})));
    return c.json(store.saveVersion(c.req.param("id"), note), 201);
  });
  app.get("/agents/:id/versions/:version", (c) =>
    c.json(store.version(c.req.param("id"), Number(c.req.param("version")))),
  );
  app.post("/agents/:id/live/:version", (c) =>
    c.json(store.setLive(c.req.param("id"), Number(c.req.param("version")))),
  );
  app.post("/agents/:id/restore/:version", (c) =>
    c.json(store.restore(c.req.param("id"), Number(c.req.param("version")))),
  );
  app.post("/agents/:id/duplicate", (c) => c.json(store.duplicate(c.req.param("id")), 201));
  app.delete("/agents/:id", (c) => {
    store.remove(c.req.param("id"));
    memory.forgetAgent(c.req.param("id"));
    accounts.removeEmbedKeysOf(c.req.param("id"));
    return c.body(null, 204);
  });

  // --- Avatar files (VRM) ---------------------------------------------------------------------
  // The library is a plain folder (assets/avatars by default): every .vrm in it is listed, so a
  // model dropped there by hand shows up in Studio. An optional "<file>.json" beside a model holds
  // its display name, where it came from and its licence.
  // Two kinds of file are avatars: 3D models (.vrm) and portraits made by the Forge
  // (<name>.portrait.jpg or .png, whose notes file also holds the marks on the face).
  const isPortrait = (file: string) => /\.portrait\.(jpg|png)$/i.test(file);
  const safeName = (file: string) => !/[\\/]/.test(file) && !file.startsWith(".") && (/\.vrm$/i.test(file) || isPortrait(file));
  const avatarList = () =>
    avatarDir && existsSync(avatarDir)
      ? readdirSync(avatarDir)
          .filter(safeName)
          .flatMap((file) => {
            let meta: { name?: string; source?: string; licence?: string; rig?: unknown } = {};
            try {
              meta = JSON.parse(readFileSync(join(avatarDir, `${file}.json`), "utf8"));
            } catch {
              // no notes for this model, or unreadable ones: fall back to the file name
            }
            const st = statSync(join(avatarDir, file));
            const url = `${cfg.publicUrl}/avatars/files/${encodeURIComponent(file)}`;
            // A portrait is only usable with the marks on its face; one without them is not listed.
            const rig = isPortrait(file) ? PortraitRig.safeParse(meta.rig) : null;
            if (rig && !rig.success) return [];
            return {
              file,
              kind: rig ? ("portrait" as const) : ("vrm" as const),
              ...(rig ? { rig: rig.data } : {}),
              name: meta.name || file.replace(/\.(vrm|portrait\.(jpg|png))$/i, "").replace(/[_-]+/g, " "),
              url,
              // Shown in Studio so people can find the file on disk.
              path: relative(REPO_ROOT, join(avatarDir, file)),
              source: meta.source,
              licence: meta.licence,
              // A small portrait Studio captures the first time the model is shown on a stage.
              // For a portrait, the picture itself.
              thumbnail: rig
                ? url
                : existsSync(join(avatarDir, `${file}.png`))
                  ? `${cfg.publicUrl}/avatars/thumbs/${encodeURIComponent(file)}?v=${Math.round(statSync(join(avatarDir, `${file}.png`)).mtimeMs)}`
                  : undefined,
              bytes: st.size,
              addedAt: st.mtime.toISOString(),
            };
          })
          .sort((a, b) => b.addedAt.localeCompare(a.addedAt))
      : [];

  app.get("/avatars", (c) => c.json(avatarList()));
  app.post("/avatars", async (c) => {
    if (!avatarDir) return c.json({ error: "uploads_disabled" }, 400);
    const name = decodeURIComponent(c.req.header("x-filename") ?? "avatar.vrm");
    if (!name.toLowerCase().endsWith(".vrm")) return c.json({ error: "not_vrm" }, 400);
    // Refuse oversized uploads before reading them into memory.
    if (Number(c.req.header("content-length") ?? 0) > MAX_AVATAR_BYTES) return c.json({ error: "bad_size" }, 400);
    const buf = Buffer.from(await c.req.arrayBuffer());
    if (buf.length === 0 || buf.length > MAX_AVATAR_BYTES) return c.json({ error: "bad_size" }, 400);
    // VRM files are glTF binaries: they start with "glTF".
    if (buf.subarray(0, 4).toString("latin1") !== "glTF") return c.json({ error: "not_vrm" }, 400);
    mkdirSync(avatarDir, { recursive: true });
    // Keep the name the file came with (made safe), so it is recognisable in the folder.
    const base = basename(name).replace(/\.vrm$/i, "").replace(/[^\w .()-]+/g, "_").replace(/^\.+/, "").slice(0, 80) || "avatar";
    let file = `${base}.vrm`;
    for (let n = 2; existsSync(join(avatarDir, file)); n++) file = `${base}-${n}.vrm`;
    writeFileSync(join(avatarDir, file), buf);
    return c.json(avatarList().find((a) => a.file === file), 201);
  });
  app.get("/avatars/files/:file", (c) => {
    const file = c.req.param("file");
    // Signed-in callers, or anyone holding a link this API signed (embed visitors).
    if (!c.get("principal") && !avatarLinkValid(file, c.req.query("exp"), c.req.query("sig"))) {
      return c.json({ error: "unauthorized" }, 401);
    }
    if (!avatarDir || !safeName(file) || !existsSync(join(avatarDir, file))) {
      return c.json({ error: "not_found" }, 404);
    }
    const st = statSync(join(avatarDir, file));
    // Files can be replaced on disk under the same name, so browsers re-check with the ETag and
    // get a 304 when nothing changed. The file is streamed: models are 10-80 MB, and reading each
    // one into memory per request made the API's memory balloon under load.
    const etag = `"${st.size}-${Math.round(st.mtimeMs)}"`;
    const type = /\.png$/i.test(file) ? "image/png" : /\.jpg$/i.test(file) ? "image/jpeg" : "model/gltf-binary";
    const headers = { "content-type": type, "cache-control": "private, no-cache", etag };
    if (c.req.header("if-none-match") === etag) return c.body(null, 304, headers);
    const stream = Readable.toWeb(createReadStream(join(avatarDir, file))) as unknown as ReadableStream;
    return new Response(stream, { headers: { ...headers, "content-length": String(st.size) } });
  });
  app.put("/avatars/:file/thumbnail", async (c) => {
    const file = c.req.param("file");
    if (!avatarDir || !safeName(file) || isPortrait(file) || !existsSync(join(avatarDir, file))) return c.json({ error: "not_found" }, 404);
    if (Number(c.req.header("content-length") ?? 0) > MAX_THUMB_BYTES) return c.json({ error: "bad_size" }, 400);
    const buf = Buffer.from(await c.req.arrayBuffer());
    const png = buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    if (!png || buf.length > MAX_THUMB_BYTES) return c.json({ error: "bad_size" }, 400);
    writeFileSync(join(avatarDir, `${file}.png`), buf);
    return c.json(avatarList().find((a) => a.file === file));
  });
  app.get("/avatars/thumbs/:file", (c) => {
    const file = c.req.param("file");
    if (!avatarDir || !safeName(file) || !existsSync(join(avatarDir, `${file}.png`))) return c.json({ error: "not_found" }, 404);
    return c.body(readFileSync(join(avatarDir, `${file}.png`)), 200, {
      "content-type": "image/png",
      "cache-control": "private, max-age=31536000, immutable",
    });
  });
  app.delete("/avatars/:file", (c) => {
    const file = c.req.param("file");
    if (!avatarDir || !safeName(file) || !existsSync(join(avatarDir, file))) return c.json({ error: "not_found" }, 404);
    for (const f of [file, `${file}.json`, `${file}.png`]) if (existsSync(join(avatarDir, f))) unlinkSync(join(avatarDir, f));
    return c.body(null, 204);
  });

  // --- Avatar Forge ---------------------------------------------------------------------------
  // A picture becomes a portrait avatar. The steps and their order are in forge.ts.
  const forgeView = (id: string): ForgeJob => {
    const { imageType, ...job } = forge.get(id);
    return imageType ? { ...job, imageUrl: `${cfg.publicUrl}/forge/${job.id}/image?v=${Date.parse(job.updatedAt)}` } : job;
  };
  app.get("/forge", (c) => c.json(forge.list().map((j) => forgeView(j.id))));
  // Only a person can start a job: someone has to stand behind the confirmations.
  app.post("/forge", async (c) => {
    const who = c.get("principal");
    if (who?.kind !== "user") return c.json({ error: "needs_sign_in" }, 403);
    const { name, consent } = ForgeCreateRequest.parse(await c.req.json().catch(() => ({})));
    return c.json(forgeView(forge.create(name, consent, who.user).id), 201);
  });
  app.get("/forge/:id", (c) => c.json(forgeView(c.req.param("id"))));
  app.put("/forge/:id/image", async (c) => {
    if (Number(c.req.header("content-length") ?? 0) > MAX_IMAGE_BYTES) return c.json({ error: "bad_image", problems: [] }, 400);
    forge.setImage(c.req.param("id"), Buffer.from(await c.req.arrayBuffer()));
    return c.json(forgeView(c.req.param("id")));
  });
  app.get("/forge/:id/image", (c) => {
    const image = forge.image(c.req.param("id"));
    if (!image) return c.json({ error: "not_found" }, 404);
    return c.body(new Uint8Array(image.bytes), 200, { "content-type": `image/${image.type}`, "cache-control": "private, no-store" });
  });
  app.post("/forge/:id/review", ownerOnly, async (c) => {
    const { approve } = ForgeReviewRequest.parse(await c.req.json().catch(() => ({})));
    forge.review(c.req.param("id"), approve, signedIn(c).user);
    return c.json(forgeView(c.req.param("id")));
  });
  app.put("/forge/:id/rig", async (c) => {
    const { rig } = ForgeRigRequest.parse(await c.req.json().catch(() => ({})));
    forge.setRig(c.req.param("id"), rig);
    return c.json(forgeView(c.req.param("id")));
  });
  app.post("/forge/:id/accept", (c) => {
    if (!avatarDir) return c.json({ error: "uploads_disabled" }, 400);
    const file = forge.accept(c.req.param("id"), avatarDir);
    return c.json({ job: forgeView(c.req.param("id")), avatar: avatarList().find((a) => a.file === file) }, 201);
  });
  app.delete("/forge/:id", (c) => {
    forge.discard(c.req.param("id"));
    return c.body(null, 204);
  });

  // --- Knowledge base ------------------------------------------------------------------------
  app.get("/knowledge", (c) => c.json(knowledge.list()));
  app.post("/knowledge", async (c) => {
    const name = decodeURIComponent(c.req.header("x-filename") ?? "");
    if (!name) return c.json({ error: "invalid_request" }, 400);
    if (Number(c.req.header("content-length") ?? 0) > MAX_FILE_BYTES) return c.json({ error: "too_large" }, 400);
    return c.json(knowledge.addFile(name, new Uint8Array(await c.req.arrayBuffer())), 201);
  });
  app.post("/knowledge/text", async (c) => {
    const { title, text } = KnowledgeTextRequest.parse(await c.req.json().catch(() => ({})));
    return c.json(knowledge.addText(title, text), 201);
  });
  app.post("/knowledge/url", async (c) => {
    const parsed = KnowledgeUrlRequest.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ error: "bad_url" }, 400);
    return c.json(knowledge.addUrl(parsed.data.url), 201);
  });
  // Used by Studio's test console and by the agent worker's search_knowledge_base tool.
  app.post("/knowledge/search", async (c) =>
    c.json(await knowledge.search(KnowledgeSearchRequest.parse(await c.req.json().catch(() => ({}))))),
  );
  app.post("/knowledge/:id/embed", async (c) => c.json(await knowledge.reembed(c.req.param("id"))));
  app.delete("/knowledge/:id", (c) => {
    knowledge.remove(c.req.param("id"));
    return c.body(null, 204);
  });

  // --- Memory --------------------------------------------------------------------------------
  // What an agent remembers about one visitor. The worker's remember/recall tools and Studio's
  // Memory panel both use these routes.
  app.get("/memory", (c) => {
    const agentId = c.req.query("agentId");
    const endUser = c.req.query("endUser");
    // With a visitor: that visitor's notes for one agent. Without: everything (Studio's overview).
    if (endUser) return agentId ? c.json(memory.list(agentId, endUser)) : c.json({ error: "invalid_request" }, 400);
    return c.json(memory.all(agentId || undefined));
  });
  app.post("/memory", async (c) => {
    const { agentId, endUser, text } = MemoryAddRequest.parse(await c.req.json().catch(() => ({})));
    // Only agents with memory switched on (and never children's agents) may store anything.
    const agent = store.get(agentId);
    const allowed = [agent.draft, agent.published].some((a) => a?.memory && a.audience !== "kids");
    if (!allowed) return c.json({ error: "memory_off" }, 409);
    return c.json(memory.add(agentId, endUser, text), 201);
  });
  app.post("/memory/search", async (c) => {
    const { agentId, endUser, query, limit } = MemorySearchRequest.parse(await c.req.json().catch(() => ({})));
    return c.json(memory.search(agentId, endUser, query, limit));
  });
  // Undo for a removed note: Studio sends back the note it just deleted.
  app.post("/memory/restore", async (c) => {
    const m = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    const ok = m && ["id", "agentId", "endUser", "text", "createdAt"].every((k) => typeof m[k] === "string");
    if (!ok || !/^mem_[a-f0-9]{12}$/.test(m.id as string) || (m.text as string).length > 300) {
      return c.json({ error: "invalid_request" }, 400);
    }
    const { id, agentId, endUser, text, createdAt } = m as Record<string, string>;
    return c.json(memory.restore({ id: id!, agentId: agentId!, endUser: endUser!, text: text!, createdAt: createdAt! }), 201);
  });
  app.delete("/memory/:id", (c) =>
    memory.remove(c.req.param("id")) ? c.body(null, 204) : c.json({ error: "not_found" }, 404),
  );
  // "Forget me": everything about one visitor, for one agent or for all of them.
  app.delete("/memory", (c) => {
    const endUser = c.req.query("endUser");
    if (!endUser) return c.json({ error: "invalid_request" }, 400);
    return c.json({ removed: memory.forget(endUser, c.req.query("agentId") || undefined) });
  });

  // --- Sessions ------------------------------------------------------------------------------
  app.post("/sessions", async (c) => {
    const parsed = CreateSessionRequest.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "invalid_request", issues: parsed.error.issues }, 400);
    // Not signed in: an embed key is needed, and it only opens its own agent's published version.
    const visitor = !c.get("principal");
    if (visitor) {
      const { embed, error, status } = embedAllowed(parsed.data.embedKey, embedSite(c, parsed.data.embedOrigin));
      if (!embed) return c.json({ error }, status);
      if (embed.agentId !== parsed.data.agentId || parsed.data.version !== "published") {
        return c.json({ error: "forbidden" }, 403);
      }
    }
    const agent = store.sessionConfig(parsed.data.agentId, parsed.data.version);
    if (!agent) return c.json({ error: "not_published" }, 409);
    // Documents deleted from the library since the agent was saved are dropped here, so the worker
    // only offers the search tool when there is something to search.
    agent.knowledge = agent.knowledge.filter((id) => knowledge.has(id));
    // Tools and connectors removed from the workspace since the agent was saved are dropped too.
    const tools = agent.tools.flatMap((id) => integrations.tool(id) ?? []);
    agent.tools = tools.map((t) => t.id);
    agent.connectors = agent.connectors.filter((id) => integrations.hasConnector(id));
    // Children are never asked to show their camera or screen.
    agent.vision = agent.vision && agent.audience !== "kids";
    // Who the visitor is: what the site's server signed, else what the browser says.
    let endUser = parsed.data.endUserRef;
    if (parsed.data.endUserToken) {
      const vouched = visitorFrom(parsed.data.endUserToken);
      if (!vouched) return c.json({ error: "bad_visitor_token" }, 401);
      endUser = vouched;
    }
    // Memory needs a visitor to remember, and is never used with children.
    agent.memory = agent.memory && agent.audience !== "kids" && Boolean(endUser);
    const sessionId = `ses_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;
    const session = {
      sessionId,
      agent,
      ...(agent.memory ? { endUser, memories: memory.list(agent.id, endUser!).slice(0, 20).map((m) => m.text) } : {}),
      // What the model needs to know about each tool. Addresses and secrets stay here.
      tools: tools.map(({ id, name, description, parameters, confirm }) => ({ id, name, description, parameters, confirm })),
      connectors: integrations.connectorsForWorker(agent.connectors),
    };

    const identity = `user_${crypto.randomUUID().slice(0, 8)}`;
    const at = new AccessToken(cfg.livekitApiKey, cfg.livekitApiSecret, { identity, ttl: "15m" });
    at.addGrant({ room: sessionId, roomJoin: true, canPublish: true, canSubscribe: true, canPublishData: true });
    // Joining the room dispatches our worker. The token only names the conversation; the worker
    // collects its settings from /internal/sessions/:id, because the visitor can read this token.
    const now = Date.now();
    for (const [id, p] of sessions) if (p.expires < now) sessions.delete(id);
    // Beyond the cap the oldest go first (a Map keeps the order things were added in).
    while (sessions.size >= MAX_SESSIONS) sessions.delete(sessions.keys().next().value!);
    sessions.set(sessionId, { payload: session, agentId: agent.id, endUser, toolIds: agent.tools, startedAt: now, expires: now + SESSION_MS });
    at.roomConfig = new RoomConfiguration({
      agents: [new RoomAgentDispatch({ agentName: AGENT_NAME, metadata: JSON.stringify({ sessionId }) })],
    });

    const body: CreateSessionResponse = {
      sessionId,
      livekitUrl: cfg.livekitUrl,
      token: await at.toJwt(),
      agent: { id: agent.id, name: agent.name, renderer: agent.renderer, avatar: visitor ? signAvatar(agent.avatar) : agent.avatar, vision: agent.vision },
    };
    return c.json(body, 201);
  });

  return app;
}
