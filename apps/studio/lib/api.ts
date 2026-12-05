/** Typed client for the platform API. */
import type {
  ActivityItem,
  ApiKeyInfo,
  ForgeConsent,
  ForgeJob,
  PortraitRig,
  AuthStatus,
  Connector,
  ConnectorInput,
  ToolDef,
  ToolInput,
  WebhookSettings,
  EmbedInfo,
  EmbedKey,
  User,
  AgentConfig,
  AgentDetail,
  AgentDraft,
  AgentSummary,
  AgentTemplate,
  CreateSessionResponse,
  KnowledgeDoc,
  KnowledgeSearchResponse,
  MemoryItem,
} from "@metaavatar/protocol";

/**
 * A random id for this browser, so an agent with memory can recognise a returning visitor. It is
 * not tied to a person: clearing site data gives a new one.
 */
export function visitorId(): string | undefined {
  try {
    const key = "studio:visitor";
    let id = window.localStorage.getItem(key);
    if (!id) {
      id = `visitor_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;
      window.localStorage.setItem(key, id);
    }
    return id;
  } catch {
    return undefined; // storage blocked: the conversation works, without memory
  }
}

export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8787";

export interface AvatarFile {
  file: string;
  /** A 3D model, or a talking portrait made by the Forge. */
  kind: "vrm" | "portrait";
  /** For a portrait: where the face is in the picture. */
  rig?: PortraitRig;
  name: string;
  url: string;
  /** Where the file is on disk, relative to the project folder. */
  path: string;
  source?: string;
  licence?: string;
  /** Portrait image of the model, once one has been captured. */
  thumbnail?: string;
  bytes: number;
  addedAt: string;
}

export interface Workspace {
  model: string;
  apiVersion: string;
  thinkingLevel: string;
  turnSilenceMs: number;
  geminiKeyConfigured: boolean;
  livekitUrl: string;
  dataDir: string | null;
  /** Folder of .vrm avatar models. */
  avatarDir: string | null;
  /** Embedding model used for document search, or null when no Gemini key is set. */
  embedModel: string | null;
  /** Where accounts, agents, documents and memory are kept. */
  storage: "postgres" | "files" | "memory";
}

/** Fired on `window` when the API says the person is no longer signed in. */
export const SIGNED_OUT_EVENT = "studio:signed-out";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    /** Plain-language details some errors carry (for example, which marks on a face are wrong). */
    readonly problems: string[] = [],
  ) {
    super(describe(status, code));
  }
}

function describe(status: number, code: string): string {
  if (status === 0) return `Can't reach the API at ${API_URL}. Start everything with: make start`;
  if (code === "unauthorized") return "You're signed out. Sign in to continue.";
  if (code === "wrong_login") return "That email and password don't match an account.";
  if (code === "wrong_password") return "The current password isn't right.";
  if (code === "weak_password") return "Choose a password that isn't your email address.";
  if (code === "email_taken") return "Someone with that email already has an account.";
  if (code === "setup_done") return "This workspace already has an owner. Ask them to add you, then sign in.";
  if (code === "owner_only") return "Only the workspace owner can do that.";
  if (code === "last_owner") return "The owner's account can't be removed.";
  if (code === "limit_reached") return "You've reached the limit for this list. Remove one you no longer need first.";
  if (code === "bad_origin") return "This page isn't allowed to make changes. Open Studio at its usual address.";
  if (code === "site_not_allowed") return "This agent isn't allowed to appear on this website.";
  if (code === "bad_image") return "That isn't a picture this can use. Choose a JPEG or PNG photo or drawing, up to 4 MB.";
  if (code === "image_too_small") return "That picture is too small. Use one at least 256 pixels on its shorter side.";
  if (code === "bad_marks") return "The marks don't look like a face yet. Check each one against the picture.";
  if (code === "wrong_step") return "That can't be done at this step. Reload the page to see where this avatar is up to.";
  if (code === "uploads_disabled") return "This workspace has no avatars folder set up, so new avatars can't be saved.";
  if (code === "name_taken") return "Another tool already has that name. Choose a different one.";
  if (code === "no_webhook") return "Save a webhook address first.";
  if (code === "bad_visitor_token") return "This visitor link has expired. Reload the page.";
  if (code === "storage_unavailable") return "The change couldn't be saved: the database isn't answering. Try again in a moment.";
  if (code === "forbidden" || code === "needs_sign_in") return "You're not allowed to do that.";
  if (code === "not_published") return "This agent has no published version yet. Publish it first, or test the draft.";
  if (code === "conflict")
    return "This agent was changed somewhere else (another tab or a tool). Reload the page to get the latest version; your last edit here wasn't saved.";
  if (code === "too_many_requests") return "Too many tries in a short time. Wait a few minutes and try again.";
  if (code === "not_found") return "That item no longer exists. It may have been deleted.";
  if (code === "invalid_request") return "Some fields aren't valid. Check what you entered and try again.";
  if (code === "not_vrm") return "That file isn't a VRM model. Export your character as .vrm and try again.";
  if (code === "bad_size") return "That file is empty or larger than 80 MB.";
  if (code === "unsupported_file") return "That file type isn't supported. Use PDF, Word (.docx), text, Markdown or HTML.";
  if (code === "too_large") return "That file is empty or larger than 20 MB.";
  if (code === "bad_url")
    return "That doesn't look like a public web address. Use a full address starting with https:// (addresses on this computer or a private network aren't allowed).";
  return `The API returned an error (${status}${code ? `, ${code}` : ""}).`;
}

async function request<T>(method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      method,
      // Deletes still go out if the page is closing (they may be sent a few seconds late, see Undo).
      keepalive: method === "DELETE",
      // Sends the sign-in cookie to the API (a different port, so the browser needs to be told).
      credentials: "include",
      headers: body instanceof Blob ? headers : { "content-type": "application/json", ...headers },
      body: body === undefined ? undefined : body instanceof Blob ? body : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, "unreachable");
  }
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string; problems?: string[] };
    // Signed out (or the session ended): let the shell send the person to the sign-in page.
    if (res.status === 401 && err.error === "unauthorized" && typeof window !== "undefined") {
      window.dispatchEvent(new Event(SIGNED_OUT_EVENT));
    }
    throw new ApiError(res.status, err.error ?? "", Array.isArray(err.problems) ? err.problems : []);
  }
  return (res.status === 204 ? undefined : await res.json()) as T;
}

export const api = {
  authStatus: () => request<AuthStatus>("GET", "/auth/status"),
  /** First run only: creates the owner's account and signs in. */
  signUp: (email: string, name: string, password: string) =>
    request<{ user: User }>("POST", "/auth/signup", { email, name, password }),
  signIn: (email: string, password: string) => request<{ user: User }>("POST", "/auth/login", { email, password }),
  signOut: () => request<void>("POST", "/auth/logout"),
  changePassword: (current: string, next: string) => request<void>("POST", "/auth/password", { current, next }),
  users: () => request<User[]>("GET", "/auth/users"),
  addUser: (email: string, name: string, password: string) => request<User>("POST", "/auth/users", { email, name, password }),
  removeUser: (id: string) => request<void>("DELETE", `/auth/users/${id}`),
  apiKeys: () => request<ApiKeyInfo[]>("GET", "/auth/keys"),
  /** The secret is only ever returned here, once. */
  createApiKey: (name: string) => request<{ key: ApiKeyInfo; secret: string }>("POST", "/auth/keys", { name }),
  revokeApiKey: (id: string) => request<void>("DELETE", `/auth/keys/${id}`),
  embedKeys: (agentId?: string) =>
    request<EmbedKey[]>("GET", agentId ? `/embed-keys?agentId=${encodeURIComponent(agentId)}` : "/embed-keys"),
  createEmbedKey: (agentId: string, origins: string[]) => request<EmbedKey>("POST", "/embed-keys", { agentId, origins }),
  removeEmbedKey: (id: string) => request<void>("DELETE", `/embed-keys/${id}`),
  /** For the public embed page: what a visitor may see before talking. */
  embedInfo: (key: string, origin?: string) =>
    request<EmbedInfo>("GET", `/embed/info?key=${encodeURIComponent(key)}${origin ? `&origin=${encodeURIComponent(origin)}` : ""}`),
  embedSession: (agentId: string, embedKey: string, embedOrigin?: string, endUserToken?: string) =>
    request<CreateSessionResponse>("POST", "/sessions", {
      agentId,
      version: "published",
      embedKey,
      embedOrigin,
      endUserToken,
      endUserRef: visitorId(),
    }),
  forgeJobs: () => request<ForgeJob[]>("GET", "/forge"),
  forgeJob: (id: string) => request<ForgeJob>("GET", `/forge/${id}`),
  /** Starts an avatar: who is in the picture, and what the person uploading confirms. */
  createForgeJob: (name: string, consent: ForgeConsent) => request<ForgeJob>("POST", "/forge", { name, consent }),
  uploadForgeImage: (id: string, picture: Blob) => request<ForgeJob>("PUT", `/forge/${id}/image`, picture),
  reviewForgeJob: (id: string, approve: boolean) => request<ForgeJob>("POST", `/forge/${id}/review`, { approve }),
  saveForgeRig: (id: string, rig: PortraitRig) => request<ForgeJob>("PUT", `/forge/${id}/rig`, { rig }),
  acceptForgeJob: (id: string) => request<{ job: ForgeJob; avatar: AvatarFile }>("POST", `/forge/${id}/accept`),
  discardForgeJob: (id: string) => request<void>("DELETE", `/forge/${id}`),
  tools: () => request<ToolDef[]>("GET", "/tools"),
  saveTool: (input: ToolInput, id?: string) => request<ToolDef>(id ? "PUT" : "POST", id ? `/tools/${id}` : "/tools", input),
  deleteTool: (id: string) => request<void>("DELETE", `/tools/${id}`),
  /** Makes the same signed call an agent would, with the given values. */
  tryTool: (id: string, args: Record<string, unknown>) =>
    request<{ ok: boolean; text: string }>("POST", `/tools/${id}/test`, { arguments: args }),
  connectors: () => request<Connector[]>("GET", "/connectors"),
  saveConnector: (input: ConnectorInput, id?: string) =>
    request<Connector>(id ? "PUT" : "POST", id ? `/connectors/${id}` : "/connectors", input),
  deleteConnector: (id: string) => request<void>("DELETE", `/connectors/${id}`),
  webhooks: () => request<WebhookSettings>("GET", "/webhooks"),
  setWebhook: (url: string) => request<WebhookSettings>("PUT", "/webhooks", { url }),
  rotateSigningSecret: () => request<WebhookSettings>("POST", "/webhooks/rotate"),
  testWebhook: () => request<{ delivered: boolean }>("POST", "/webhooks/test"),
  activity: () => request<ActivityItem[]>("GET", "/activity"),
  workspace: () => request<Workspace>("GET", "/workspace"),
  templates: () => request<AgentTemplate[]>("GET", "/templates"),
  agents: () => request<AgentSummary[]>("GET", "/agents"),
  agent: (id: string) => request<AgentDetail>("GET", `/agents/${id}`),
  createAgent: (template: string, name?: string) => request<AgentDetail>("POST", "/agents", { template, name }),
  /** `basedOn` is the agent's `updatedAt` as last seen; the save is refused if it changed since. */
  saveDraft: (id: string, draft: AgentDraft, basedOn?: string) =>
    request<AgentDetail>("PUT", `/agents/${id}/draft`, draft, basedOn ? { "x-based-on": basedOn } : undefined),
  publish: (id: string, note: string) => request<AgentDetail>("POST", `/agents/${id}/publish`, { note }),
  /** Saves the draft as a version without making it live. */
  saveVersion: (id: string, note: string) => request<AgentDetail>("POST", `/agents/${id}/versions`, { note }),
  version: (id: string, version: number) => request<AgentConfig>("GET", `/agents/${id}/versions/${version}`),
  makeLive: (id: string, version: number) => request<AgentDetail>("POST", `/agents/${id}/live/${version}`),
  restore: (id: string, version: number) => request<AgentDetail>("POST", `/agents/${id}/restore/${version}`),
  duplicate: (id: string) => request<AgentDetail>("POST", `/agents/${id}/duplicate`),
  deleteAgent: (id: string) => request<void>("DELETE", `/agents/${id}`),
  avatars: () => request<AvatarFile[]>("GET", "/avatars"),
  uploadAvatar: (file: File) =>
    request<AvatarFile>("POST", "/avatars", file, { "x-filename": encodeURIComponent(file.name) }),
  deleteAvatar: (file: string) => request<void>("DELETE", `/avatars/${encodeURIComponent(file)}`),
  knowledge: () => request<KnowledgeDoc[]>("GET", "/knowledge"),
  uploadDocument: (file: File) =>
    request<KnowledgeDoc>("POST", "/knowledge", file, { "x-filename": encodeURIComponent(file.name) }),
  addDocumentText: (title: string, text: string) => request<KnowledgeDoc>("POST", "/knowledge/text", { title, text }),
  addDocumentUrl: (url: string) => request<KnowledgeDoc>("POST", "/knowledge/url", { url }),
  embedDocument: (id: string) => request<KnowledgeDoc>("POST", `/knowledge/${id}/embed`),
  deleteDocument: (id: string) => request<void>("DELETE", `/knowledge/${id}`),
  searchKnowledge: (query: string, documentIds?: string[]) =>
    request<KnowledgeSearchResponse>("POST", "/knowledge/search", { query, documentIds, limit: 4 }),
  memories: (agentId: string, endUser: string) =>
    request<MemoryItem[]>("GET", `/memory?agentId=${encodeURIComponent(agentId)}&endUser=${encodeURIComponent(endUser)}`),
  allMemories: (agentId?: string) =>
    request<MemoryItem[]>("GET", agentId ? `/memory?agentId=${encodeURIComponent(agentId)}` : "/memory"),
  restoreMemory: (m: MemoryItem) => request<MemoryItem>("POST", "/memory/restore", m),
  setAvatarThumbnail: (file: string, png: Blob) =>
    request<AvatarFile>("PUT", `/avatars/${encodeURIComponent(file)}/thumbnail`, png),
  deleteMemory: (id: string) => request<void>("DELETE", `/memory/${id}`),
  forgetMe: (agentId: string, endUser: string) =>
    request<{ removed: number }>(
      "DELETE",
      `/memory?agentId=${encodeURIComponent(agentId)}&endUser=${encodeURIComponent(endUser)}`,
    ),
  session: (agentId: string, version: "draft" | "published") =>
    request<CreateSessionResponse>("POST", "/sessions", { agentId, version, endUserRef: visitorId() }),
};

/** "3 minutes ago"-style relative time, in plain words. */
export function timeAgo(iso: string): string {
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  if (d < 30) return `${d} d ago`;
  return new Date(iso).toLocaleDateString();
}
