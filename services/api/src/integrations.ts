/**
 * Integrations: what agents can reach beyond the conversation.
 *
 * - Tools: web addresses of yours that an agent may call with a few named values.
 * - Connectors: MCP servers whose tools agents may use.
 * - Webhooks: one address that is told when things happen (a conversation ended, a person was
 *   asked for).
 * - Activity: a short log of every call made on an agent's behalf, so there is a record of what
 *   agents did.
 *
 * Every outgoing request is signed with the workspace's signing secret, so the receiving server
 * can check that it really came from here (see `sign`).
 */
import { createHmac, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { ActivityItem, Connector, ConnectorInput, ToolDef, ToolInput, ToolParam, WebhookSettings } from "@metaavatar/protocol";
import type { Collection, Database } from "./db";
import { assertPublicUrl } from "./knowledge/store";

const MAX_TOOLS = 50;
const MAX_CONNECTORS = 20;
const MAX_ACTIVITY = 300;
const TOOL_TIMEOUT_MS = 8000;
const WEBHOOK_TIMEOUT_MS = 5000;
const MAX_RESULT_CHARS = 4000;

interface StoredConnector extends Omit<Connector, "hasToken"> {
  token: string;
}
interface Settings {
  id: "webhooks";
  url: string;
  secret: string;
}
interface IntegrationsFile {
  tools: ToolDef[];
  connectors: StoredConnector[];
  settings: Settings;
  activity: ActivityItem[];
}

export class IntegrationError extends Error {
  constructor(readonly code: "name_taken" | "limit_reached" | "bad_url") {
    super(code);
  }
}
export class IntegrationNotFound extends Error {}

const newId = (prefix: string) => `${prefix}_${randomBytes(6).toString("hex")}`;
const newSecret = () => `whsec_${randomBytes(24).toString("hex")}`;

/** "sha256=<hex>" over "<timestamp>.<body>", the same scheme for tool calls and webhooks. */
export function sign(secret: string, timestamp: string, body: string): string {
  return `sha256=${createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")}`;
}

/**
 * Checks the values the model gave against a tool's parameters. Returns the cleaned values, or a
 * sentence for the model saying what is wrong. Values the tool doesn't declare are dropped.
 */
export function checkArguments(params: ToolParam[], given: unknown): { args: Record<string, unknown> } | { problem: string } {
  const input = given && typeof given === "object" && !Array.isArray(given) ? (given as Record<string, unknown>) : {};
  const args: Record<string, unknown> = {};
  for (const p of params) {
    let v = input[p.name];
    if (v === undefined || v === null || v === "") {
      if (p.required) return { problem: `The value "${p.name}" is missing. Ask the user for it, then try again.` };
      continue;
    }
    if (p.type === "number") {
      v = typeof v === "number" ? v : Number(v);
      if (!Number.isFinite(v)) return { problem: `The value "${p.name}" must be a number.` };
    } else if (p.type === "boolean") {
      if (typeof v !== "boolean") {
        if (v === "true" || v === "false") v = v === "true";
        else return { problem: `The value "${p.name}" must be true or false.` };
      }
    } else {
      v = String(v).slice(0, 2000);
    }
    args[p.name] = v;
  }
  return { args };
}

export class IntegrationsStore {
  private data: IntegrationsFile = { tools: [], connectors: [], settings: { id: "webhooks", url: "", secret: newSecret() }, activity: [] };
  private cols: {
    tools: Collection<ToolDef>;
    connectors: Collection<StoredConnector>;
    settings: Collection<Settings>;
    activity: Collection<ActivityItem>;
  } | null = null;

  constructor(
    private file: string | null,
    private fetchFn: typeof fetch = fetch,
    /** Lets tools and webhooks point at this machine or a private network (development only). */
    private allowLocal = false,
  ) {
    if (!file || !existsSync(file)) return;
    try {
      const raw = JSON.parse(readFileSync(file, "utf8")) as Partial<IntegrationsFile>;
      const list = <T>(v: T[] | undefined) => (Array.isArray(v) ? v : []);
      this.data = {
        tools: list(raw.tools),
        connectors: list(raw.connectors),
        settings: raw.settings?.secret ? { id: "webhooks", url: raw.settings.url ?? "", secret: raw.settings.secret } : this.data.settings,
        activity: list(raw.activity),
      };
    } catch {
      console.warn("integrations store: file is unreadable, starting empty");
    }
  }

  /** Switches to the database; with `importExisting`, what was read from the file is copied in. */
  async attach(db: Database, importExisting: boolean): Promise<void> {
    const cols = {
      tools: db.collection<ToolDef>("tools"),
      connectors: db.collection<StoredConnector>("connectors"),
      settings: db.collection<Settings>("settings"),
      activity: db.collection<ActivityItem>("activity"),
    };
    const saved = await cols.settings.load();
    // The integrations tables arrived after the first database import, so "is there anything
    // saved yet" is asked of the settings row rather than of the import flag.
    if (importExisting || saved.length === 0) {
      for (const t of this.data.tools) cols.tools.put(t.id, t);
      for (const c of this.data.connectors) cols.connectors.put(c.id, c);
      for (const a of this.data.activity) cols.activity.put(a.id, a);
      cols.settings.put("webhooks", this.data.settings);
    } else {
      const byDate = <T extends { createdAt: string }>(rows: T[]) => rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      this.data = {
        tools: byDate(await cols.tools.load()),
        connectors: byDate(await cols.connectors.load()),
        settings: saved.find((s) => s.id === "webhooks" && s.secret) ?? this.data.settings,
        activity: (await cols.activity.load()).sort((a, b) => a.at.localeCompare(b.at)),
      };
    }
    this.cols = cols;
    this.file = null;
  }

  private saveFile(): void {
    if (!this.file) return;
    mkdirSync(dirname(this.file), { recursive: true });
    // Owner-only: the file holds the signing secret and connector tokens.
    writeFileSync(`${this.file}.tmp`, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    renameSync(`${this.file}.tmp`, this.file);
  }

  private checkUrl(raw: string): string {
    if (this.allowLocal) {
      try {
        const url = new URL(raw);
        if (/^https?:$/.test(url.protocol)) return url.href;
      } catch {
        // falls through to the error below
      }
      throw new IntegrationError("bad_url");
    }
    try {
      return assertPublicUrl(raw).href;
    } catch {
      throw new IntegrationError("bad_url");
    }
  }

  // --- Tools -----------------------------------------------------------------------------------
  tools(): ToolDef[] {
    return [...this.data.tools];
  }

  tool(id: string): ToolDef | undefined {
    return this.data.tools.find((t) => t.id === id);
  }

  saveTool(input: ToolInput, id?: string): ToolDef {
    const url = this.checkUrl(input.url);
    if (this.data.tools.some((t) => t.name === input.name && t.id !== id)) throw new IntegrationError("name_taken");
    let tool: ToolDef;
    if (id) {
      const at = this.data.tools.findIndex((t) => t.id === id);
      if (at < 0) throw new IntegrationNotFound(id);
      tool = { ...this.data.tools[at]!, ...input, url };
      this.data.tools[at] = tool;
    } else {
      if (this.data.tools.length >= MAX_TOOLS) throw new IntegrationError("limit_reached");
      tool = { ...input, url, id: newId("tool"), createdAt: new Date().toISOString() };
      this.data.tools.push(tool);
    }
    this.cols?.tools.put(tool.id, tool);
    this.saveFile();
    return tool;
  }

  removeTool(id: string): void {
    if (!this.tool(id)) throw new IntegrationNotFound(id);
    this.data.tools = this.data.tools.filter((t) => t.id !== id);
    this.cols?.tools.remove(id);
    this.saveFile();
  }

  /**
   * Calls a tool's address with the given values. Always resolves: the result is a sentence the
   * model can act on, including when the call failed.
   */
  async callTool(tool: ToolDef, given: unknown, context: { agentId?: string; sessionId?: string; endUser?: string }): Promise<{ ok: boolean; text: string }> {
    const started = Date.now();
    const checked = checkArguments(tool.parameters, given);
    let ok = false;
    let text: string;
    let detail: string;
    if ("problem" in checked) {
      text = checked.problem;
      detail = checked.problem;
    } else {
      try {
        const body = JSON.stringify({ tool: tool.name, arguments: checked.args, ...context });
        const res = await this.post(tool.url, body, TOOL_TIMEOUT_MS);
        const reply = (await res.text()).slice(0, MAX_RESULT_CHARS);
        ok = res.ok;
        text = res.ok
          ? reply || "Done."
          : `The tool "${tool.name}" answered with an error (${res.status}). Tell the user it didn't work; do not make up a result.`;
        detail = res.ok ? `${res.status}: ${reply.slice(0, 200)}` : `${res.status}: ${reply.slice(0, 200)}`;
      } catch (e) {
        const timedOut = (e as Error).name === "TimeoutError" || (e as Error).name === "AbortError";
        text = `The tool "${tool.name}" ${timedOut ? "took too long to answer" : "couldn't be reached"}. Tell the user it didn't work; do not make up a result.`;
        detail = timedOut ? "timed out" : (e as Error).message.slice(0, 200);
      }
    }
    this.log({ kind: "tool", name: tool.name, agentId: context.agentId, sessionId: context.sessionId, ok, ms: Date.now() - started, detail });
    return { ok, text };
  }

  /** A signed POST that never follows redirects (a redirect could point somewhere private). */
  private post(url: string, body: string, timeoutMs: number): Promise<Response> {
    const timestamp = String(Math.floor(Date.now() / 1000));
    return this.fetchFn(this.checkUrl(url), {
      method: "POST",
      body,
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        "content-type": "application/json",
        "user-agent": "AgentPlatform/1.0",
        "x-metaavatar-timestamp": timestamp,
        "x-metaavatar-signature": sign(this.data.settings.secret, timestamp, body),
      },
    });
  }

  // --- Connectors ------------------------------------------------------------------------------
  private static publicConnector({ token, ...c }: StoredConnector): Connector {
    return { ...c, hasToken: Boolean(token) };
  }

  connectors(): Connector[] {
    return this.data.connectors.map(IntegrationsStore.publicConnector);
  }

  /** With their tokens: only for the worker, which is what connects to them. */
  connectorsForWorker(ids: string[]): { name: string; url: string; token: string; allowedTools: string[] }[] {
    return this.data.connectors.filter((c) => ids.includes(c.id)).map(({ name, url, token, allowedTools }) => ({ name, url, token, allowedTools }));
  }

  hasConnector(id: string): boolean {
    return this.data.connectors.some((c) => c.id === id);
  }

  /** On an update, an empty token keeps the saved one (Studio never gets the token back to resend). */
  saveConnector(input: ConnectorInput, id?: string): Connector {
    const url = this.checkUrl(input.url);
    let connector: StoredConnector;
    if (id) {
      const at = this.data.connectors.findIndex((c) => c.id === id);
      if (at < 0) throw new IntegrationNotFound(id);
      const old = this.data.connectors[at]!;
      connector = { ...old, name: input.name, url, allowedTools: input.allowedTools, token: input.token || old.token };
      this.data.connectors[at] = connector;
    } else {
      if (this.data.connectors.length >= MAX_CONNECTORS) throw new IntegrationError("limit_reached");
      connector = { id: newId("con"), name: input.name, url, token: input.token, allowedTools: input.allowedTools, createdAt: new Date().toISOString() };
      this.data.connectors.push(connector);
    }
    this.cols?.connectors.put(connector.id, connector);
    this.saveFile();
    return IntegrationsStore.publicConnector(connector);
  }

  removeConnector(id: string): void {
    if (!this.hasConnector(id)) throw new IntegrationNotFound(id);
    this.data.connectors = this.data.connectors.filter((c) => c.id !== id);
    this.cols?.connectors.remove(id);
    this.saveFile();
  }

  // --- Webhooks --------------------------------------------------------------------------------
  webhooks(): WebhookSettings {
    return { url: this.data.settings.url, secret: this.data.settings.secret };
  }

  setWebhookUrl(url: string): WebhookSettings {
    this.data.settings = { ...this.data.settings, url: url ? this.checkUrl(url) : "" };
    this.cols?.settings.put("webhooks", this.data.settings);
    this.saveFile();
    return this.webhooks();
  }

  /** A new signing secret. The old one stops working at once, for tools and webhooks alike. */
  rotateSecret(): WebhookSettings {
    this.data.settings = { ...this.data.settings, secret: newSecret() };
    this.cols?.settings.put("webhooks", this.data.settings);
    this.saveFile();
    return this.webhooks();
  }

  /**
   * Tells the webhook address that something happened. Tried up to three times; the outcome goes
   * in the activity log. Resolves to whether it was delivered (callers usually don't wait).
   */
  async emit(type: string, data: Record<string, unknown>, waits = [1000, 3000]): Promise<boolean> {
    const url = this.data.settings.url;
    if (!url) return false;
    const body = JSON.stringify({ id: newId("evt"), type, createdAt: new Date().toISOString(), data });
    const started = Date.now();
    let detail = "";
    for (let attempt = 0; attempt <= waits.length; attempt++) {
      try {
        const res = await this.post(url, body, WEBHOOK_TIMEOUT_MS);
        detail = `answered ${res.status}`;
        if (res.ok) {
          this.log({ kind: "webhook", name: type, ok: true, ms: Date.now() - started, detail, sessionId: data.sessionId as string | undefined, agentId: data.agentId as string | undefined });
          return true;
        }
      } catch (e) {
        detail = (e as Error).name === "TimeoutError" ? "timed out" : (e as Error).message.slice(0, 200);
      }
      if (attempt < waits.length) await new Promise((r) => setTimeout(r, waits[attempt]));
    }
    this.log({ kind: "webhook", name: type, ok: false, ms: Date.now() - started, detail: `${detail} (gave up after ${waits.length + 1} tries)`, sessionId: data.sessionId as string | undefined, agentId: data.agentId as string | undefined });
    return false;
  }

  // --- Activity --------------------------------------------------------------------------------
  /** Newest first. */
  activity(limit = 100): ActivityItem[] {
    return this.data.activity.slice(-limit).reverse();
  }

  log(entry: Omit<ActivityItem, "id" | "at">): ActivityItem {
    const item: ActivityItem = { id: newId("act"), at: new Date().toISOString(), ...entry, detail: entry.detail.slice(0, 300) };
    this.data.activity.push(item);
    this.cols?.activity.put(item.id, item);
    while (this.data.activity.length > MAX_ACTIVITY) {
      const old = this.data.activity.shift()!;
      this.cols?.activity.remove(old.id);
    }
    this.saveFile();
    return item;
  }
}
