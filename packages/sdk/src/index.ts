/**
 * Browser SDK: put an agent in your own page, with your own interface around it.
 *
 *   import { mountAvatar } from "@metaavatar/sdk";
 *   const avatar = await mountAvatar({ apiUrl, embedKey: "pk_...", canvas });
 *   await avatar.start();           // asks for the microphone and joins the conversation
 *   avatar.runtime.on("caption", (c) => ...);
 *   await avatar.stop();
 *
 * The embed key is publishable. It only opens one agent's published version, from the websites
 * listed on it, so your site's address must be on the key (Studio: Embed and API).
 */
import type { CreateSessionResponse, EmbedInfo } from "@metaavatar/protocol";

export type { EmbedInfo } from "@metaavatar/protocol";

export interface ClientOptions {
  /** Address of the platform API, e.g. "https://api.example.com". */
  apiUrl: string;
  /** Publishable embed key ("pk_..."). */
  embedKey: string;
  /** Replaces fetch (tests, or a runtime without a global fetch). */
  fetch?: typeof fetch;
}

export interface StartOptions {
  /** A visitor token made by your server (see "@metaavatar/sdk/server"). */
  endUserToken?: string;
  /** An unsigned reference for the visitor, used only when there is no token. */
  endUserRef?: string;
}

/** An API call that was refused. `code` is the API's short reason, e.g. "site_not_allowed". */
export class MetaAvatarError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code ? `The platform refused the request (${status}: ${code}).` : `The platform could not be reached.`);
  }
}

export class MetaAvatarClient {
  private readonly apiUrl: string;
  private readonly embedKey: string;
  private readonly fetchFn: typeof fetch;

  constructor(options: ClientOptions) {
    if (!/^pk_/.test(options.embedKey)) throw new Error('embedKey must be a publishable key starting with "pk_".');
    this.apiUrl = options.apiUrl.replace(/\/+$/, "");
    this.embedKey = options.embedKey;
    this.fetchFn = options.fetch ?? globalThis.fetch.bind(globalThis);
  }

  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    let res: Response;
    try {
      // No cookies: the embed key in the request is all that identifies the caller.
      res = await this.fetchFn(`${this.apiUrl}${path}`, { ...init, credentials: "omit" });
    } catch {
      throw new MetaAvatarError(0, "");
    }
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      throw new MetaAvatarError(res.status, body.error ?? "error");
    }
    return (await res.json()) as T;
  }

  /** What may be shown before a conversation starts: the agent's name, avatar and framing. */
  info(): Promise<EmbedInfo> {
    return this.request<EmbedInfo>(`/embed/info?key=${encodeURIComponent(this.embedKey)}`);
  }

  /** Starts a conversation with the agent's published version. */
  async startSession(agentId: string, options: StartOptions = {}): Promise<CreateSessionResponse> {
    return this.request<CreateSessionResponse>("/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ agentId, version: "published", embedKey: this.embedKey, ...options }),
    });
  }
}

export interface MountOptions extends ClientOptions, StartOptions {
  /** Where the avatar is drawn. Size it with CSS. */
  canvas: HTMLCanvasElement;
}

/** Draws the agent's avatar on your canvas and gives you start/stop and the runtime's events. */
export async function mountAvatar(options: MountOptions) {
  const client = new MetaAvatarClient(options);
  const info = await client.info();
  // Loaded on demand: three.js and the LiveKit client are only needed once an avatar is shown.
  const { AvatarRuntime } = await import("@metaavatar/avatar-runtime");
  const runtime = await AvatarRuntime.create({ canvas: options.canvas, avatar: info.avatar, framing: info.framing });
  return {
    info,
    runtime,
    /** Joins the conversation. `mic` is false when the microphone couldn't be used (typing still works). */
    async start() {
      const session = await client.startSession(info.agentId, { endUserToken: options.endUserToken, endUserRef: options.endUserRef });
      return runtime.connect(session.livekitUrl, session.token);
    },
    stop: () => runtime.disconnect(),
    /** Stops everything and frees the canvas. */
    dispose: () => runtime.dispose(),
  };
}
