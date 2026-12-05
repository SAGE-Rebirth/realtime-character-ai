/**
 * Shared wire protocol between the agent worker (Python) and the avatar runtime (browser).
 * Source of truth: these Zod schemas. Python models are generated from the emitted JSON Schema
 * (`pnpm gen:protocol`), so never edit `protocol_models.py` by hand.
 */
import { z } from "zod";

export const PROTOCOL_VERSION = 1 as const;
/** LiveKit data-channel topic for avatar events. */
export const AVATAR_TOPIC = "avatar.v1" as const;

// ---------------------------------------------------------------------------
// Agent configuration (what Studio edits, what the worker loads at session start)
// ---------------------------------------------------------------------------

export const AudienceProfile = z.enum(["general", "teen", "kids"]).meta({ title: "AudienceProfile" });
export type AudienceProfile = z.infer<typeof AudienceProfile>;

/** A place in a picture: x from the left edge, y from the top edge, each from 0 to 1. */
export const PortraitPoint = z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) }).meta({ title: "PortraitPoint" });
export type PortraitPoint = z.infer<typeof PortraitPoint>;

/**
 * Where the face is in a portrait avatar's picture. Five marked points are enough for the runtime
 * to make the picture talk, blink and move its head (see avatar-runtime/src/avatar/portrait.ts).
 * "Left" and "right" are as they appear in the picture.
 */
export const PortraitRig = z.object({
  /** Picture width divided by height. */
  aspect: z.number().min(0.3).max(3),
  leftEye: PortraitPoint,
  rightEye: PortraitPoint,
  /** The two corners of the (closed) mouth. */
  mouthLeft: PortraitPoint,
  mouthRight: PortraitPoint,
  /** The bottom of the chin. */
  chin: PortraitPoint,
  /** How big the eyes are, relative to a typical photographed face (drawn characters are often 1.5-2). */
  eyeSize: z.number().min(0.5).max(2.5).default(1),
  /** How far the mouth opens when talking. */
  mouthOpen: z.number().min(0.4).max(1.6).default(1),
}).meta({ title: "PortraitRig" });
export type PortraitRig = z.infer<typeof PortraitRig>;

/**
 * Checks that the marked points can be a face: eyes side by side, the mouth below them, the chin
 * below the mouth, and the face large enough to animate. Returns what is wrong in plain words;
 * an empty list means the marks are usable. Used by Studio while marking and by the API on save.
 */
export function checkPortraitRig(rig: PortraitRig): string[] {
  const a = rig.aspect;
  // Distances are measured in picture heights, so a circle stays a circle in a wide picture.
  const at = (p: PortraitPoint) => ({ x: p.x * a, y: p.y });
  const [le, re, ml, mr, ch] = [rig.leftEye, rig.rightEye, rig.mouthLeft, rig.mouthRight, rig.chin].map(at) as [
    { x: number; y: number },
    { x: number; y: number },
    { x: number; y: number },
    { x: number; y: number },
    { x: number; y: number },
  ];
  const problems: string[] = [];
  const eyeDist = Math.hypot(re.x - le.x, re.y - le.y);
  if (re.x <= le.x) problems.push("The left eye mark must be to the left of the right eye mark, as you see them in the picture.");
  if (eyeDist < 0.06) problems.push("The face is too small in this picture. Use a picture where the face fills more of the frame.");
  if (problems.length) return problems;
  // "Down the face": at right angles to the line between the eyes, pointing towards the chin.
  const right = { x: (re.x - le.x) / eyeDist, y: (re.y - le.y) / eyeDist };
  const down = { x: -right.y, y: right.x };
  const eyes = { x: (le.x + re.x) / 2, y: (le.y + re.y) / 2 };
  const mouth = { x: (ml.x + mr.x) / 2, y: (ml.y + mr.y) / 2 };
  const along = (p: { x: number; y: number }, from: { x: number; y: number }, dir: { x: number; y: number }) =>
    ((p.x - from.x) * dir.x + (p.y - from.y) * dir.y) / eyeDist;
  const mouthDown = along(mouth, eyes, down);
  const mouthWidth = Math.hypot(mr.x - ml.x, mr.y - ml.y) / eyeDist;
  const chinDown = along(ch, mouth, down);
  if (along(mr, ml, right) <= 0) problems.push("The left mouth corner must be to the left of the right mouth corner.");
  if (mouthDown < 0.5) problems.push("The mouth marks are too close to the eyes. Put them on the corners of the mouth.");
  if (mouthDown > 2.2) problems.push("The mouth marks are too far below the eyes. Put them on the corners of the mouth.");
  if (mouthWidth < 0.2) problems.push("The mouth corners are too close together.");
  if (mouthWidth > 1.6) problems.push("The mouth corners are too far apart.");
  if (Math.abs(along(mouth, eyes, right)) > 0.6) problems.push("The mouth is too far to one side of the eyes. Check the eye and mouth marks.");
  if (chinDown < 0.25) problems.push("The chin mark is too close to the mouth. Put it on the bottom of the chin.");
  if (chinDown > 1.8) problems.push("The chin mark is too far below the mouth. Put it on the bottom of the chin.");
  return problems;
}

export const AvatarRef = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("vrm"),
    /** URL of a VRM 0.x / 1.0 model. */
    url: z.string(),
  }).meta({ title: "VrmAvatarRef" }),
  z.object({
    kind: z.literal("procedural"),
    /** Built-in placeholder avatar, used when no model file is available. */
    style: z.enum(["default"]).default("default"),
  }).meta({ title: "ProceduralAvatarRef" }),
  z.object({
    kind: z.literal("portrait"),
    /** URL of the picture (a photo or a drawing of a face). */
    url: z.string(),
    rig: PortraitRig,
  }).meta({ title: "PortraitAvatarRef" }),
]);
export type AvatarRef = z.infer<typeof AvatarRef>;

/**
 * Personality dials shown as sliders in Studio, each 0..1. The worker turns them into plain-language
 * guidance after the tenant's own instructions, so they shape tone without rewriting the persona.
 */
export const PersonaStyle = z.object({
  /** 0 reserved, 1 warm and encouraging. */
  warmth: z.number().min(0).max(1).default(0.6),
  /** 0 casual, 1 formal. */
  formality: z.number().min(0).max(1).default(0.4),
  /** 0 very brief, 1 detailed. */
  detail: z.number().min(0).max(1).default(0.3),
  /** 0 serious, 1 playful. */
  humor: z.number().min(0).max(1).default(0.3),
}).meta({ title: "PersonaStyle" });
export type PersonaStyle = z.infer<typeof PersonaStyle>;

export const Framing = z.enum(["portrait", "upper", "full"]).meta({ title: "Framing" });
export type Framing = z.infer<typeof Framing>;

/** Things an agent can do in a conversation besides talking, built into the platform. */
export const AgentAction = z.enum(["show_card", "handoff_to_human", "end_session"]).meta({ title: "AgentAction" });
export type AgentAction = z.infer<typeof AgentAction>;

export const AgentConfig = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(80),
  /** One line saying what this agent is for, e.g. "Maths tutor for ages 12-14". */
  role: z.string().max(140).default(""),
  /** Persona instructions written by the tenant. The platform safety preamble is added by the worker. */
  instructions: z.string().max(20_000),
  /** Optional first line the agent says when the session starts. */
  greeting: z.string().max(500).optional(),
  /** Gemini prebuilt voice name, e.g. "Kore", "Puck". */
  voice: z.string().default("Kore"),
  /** BCP-47 language code. */
  language: z.string().default("en-US"),
  audience: AudienceProfile.default("general"),
  renderer: z.enum(["3d"]).default("3d"),
  avatar: AvatarRef,
  /** Default camera framing for this agent's avatar. */
  framing: Framing.default("upper"),
  style: PersonaStyle.default({ warmth: 0.6, formality: 0.4, detail: 0.3, humor: 0.3 }),
  /** Allow Google Search grounding. */
  groundingSearch: z.boolean().default(false),
  /** Ids of knowledge-base documents this agent answers from (see KnowledgeDoc). */
  knowledge: z.array(z.string()).max(50).default([]),
  /** Remember facts about returning visitors between conversations. Never on for the kids audience. */
  memory: z.boolean().default(false),
  /** Built-in actions this agent may take: show a card, ask for a person, end the conversation. */
  actions: z.array(AgentAction).max(3).default([]),
  /** Ids of the workspace's tools (see ToolDef) this agent may call. */
  tools: z.array(z.string()).max(20).default([]),
  /** Ids of the workspace's connectors (see Connector) this agent may use. */
  connectors: z.array(z.string()).max(10).default([]),
  /** Let the visitor show their camera or their screen to the agent. Never on for the kids audience. */
  vision: z.boolean().default(false),
});
export type AgentConfig = z.infer<typeof AgentConfig>;
/** What Studio sends when editing: everything except the id, which the API owns. */
export const AgentDraft = AgentConfig.omit({ id: true });
export type AgentDraft = z.infer<typeof AgentDraft>;

// ---------------------------------------------------------------------------
// Voices: Gemini Live prebuilt voices, with the character Google describes for each
// ---------------------------------------------------------------------------

export interface VoiceInfo {
  name: string;
  /** One or two words describing how it sounds. */
  character: string;
}

export const VOICES: readonly VoiceInfo[] = [
  { name: "Zephyr", character: "Bright" },
  { name: "Puck", character: "Upbeat" },
  { name: "Charon", character: "Informative" },
  { name: "Kore", character: "Firm" },
  { name: "Fenrir", character: "Excitable" },
  { name: "Leda", character: "Youthful" },
  { name: "Orus", character: "Firm" },
  { name: "Aoede", character: "Breezy" },
  { name: "Callirrhoe", character: "Easy-going" },
  { name: "Autonoe", character: "Bright" },
  { name: "Enceladus", character: "Breathy" },
  { name: "Iapetus", character: "Clear" },
  { name: "Umbriel", character: "Easy-going" },
  { name: "Algieba", character: "Smooth" },
  { name: "Despina", character: "Smooth" },
  { name: "Erinome", character: "Clear" },
  { name: "Algenib", character: "Gravelly" },
  { name: "Rasalgethi", character: "Informative" },
  { name: "Laomedeia", character: "Upbeat" },
  { name: "Achernar", character: "Soft" },
  { name: "Alnilam", character: "Firm" },
  { name: "Schedar", character: "Even" },
  { name: "Gacrux", character: "Mature" },
  { name: "Pulcherrima", character: "Forward" },
  { name: "Achird", character: "Friendly" },
  { name: "Zubenelgenubi", character: "Casual" },
  { name: "Vindemiatrix", character: "Gentle" },
  { name: "Sadachbia", character: "Lively" },
  { name: "Sadaltager", character: "Knowledgeable" },
  { name: "Sulafat", character: "Warm" },
];

/** Languages offered in Studio (BCP-47). Gemini Live detects and speaks many more. */
export const LANGUAGES: readonly { code: string; label: string }[] = [
  { code: "en-US", label: "English (US)" },
  { code: "en-GB", label: "English (UK)" },
  { code: "en-IN", label: "English (India)" },
  { code: "hi-IN", label: "Hindi" },
  { code: "es-ES", label: "Spanish" },
  { code: "fr-FR", label: "French" },
  { code: "de-DE", label: "German" },
  { code: "it-IT", label: "Italian" },
  { code: "pt-BR", label: "Portuguese (Brazil)" },
  { code: "ja-JP", label: "Japanese" },
  { code: "ko-KR", label: "Korean" },
  { code: "ar-XA", label: "Arabic" },
  { code: "ta-IN", label: "Tamil" },
  { code: "bn-IN", label: "Bengali" },
];

// ---------------------------------------------------------------------------
// Studio API: agents with a working draft and published versions
// ---------------------------------------------------------------------------

export interface AgentVersionMeta {
  version: number;
  /** When this version was saved. */
  publishedAt: string;
  note: string;
  /** The version visitors get. Exactly one version is live once anything has been published. */
  live: boolean;
}

export interface AgentSummary {
  id: string;
  name: string;
  role: string;
  voice: string;
  avatar: AvatarRef;
  /** The live version (what visitors get), or null if nothing is live yet. */
  publishedVersion: number | null;
  /** The draft differs from the latest published version. */
  hasUnpublishedChanges: boolean;
  updatedAt: string;
}

export interface AgentDetail extends AgentSummary {
  draft: AgentConfig;
  published: AgentConfig | null;
  versions: AgentVersionMeta[];
}

export const PublishRequest = z.object({ note: z.string().max(280).default("") });

/** Starting points offered when creating an agent. */
export interface AgentTemplate {
  id: string;
  title: string;
  summary: string;
}

// ---------------------------------------------------------------------------
// Knowledge base: documents agents answer from
// ---------------------------------------------------------------------------

export interface KnowledgeDoc {
  id: string;
  title: string;
  kind: "file" | "url" | "text";
  /** File name or URL the text came from; empty for pasted text. */
  origin: string;
  status: "processing" | "ready" | "failed";
  /** Plain-language reason when status is "failed". */
  error?: string;
  chunks: number;
  chars: number;
  /** True when every chunk has an embedding; otherwise search matches on words only. */
  embedded: boolean;
  addedAt: string;
}

export const KnowledgeTextRequest = z.object({
  title: z.string().trim().min(1).max(120),
  text: z.string().trim().min(1).max(2_000_000),
});
export const KnowledgeUrlRequest = z.object({ url: z.url().max(2000) });
export const KnowledgeSearchRequest = z.object({
  query: z.string().trim().min(1).max(1000),
  /** Limit the search to these documents; omit to search the whole library. */
  documentIds: z.array(z.string()).max(50).optional(),
  limit: z.number().int().min(1).max(10).default(4),
});
export type KnowledgeSearchRequest = z.infer<typeof KnowledgeSearchRequest>;

export interface KnowledgePassage {
  documentId: string;
  title: string;
  /** Position of the passage within its document, from 0. */
  chunk: number;
  text: string;
  /** Relative strength of the match in (0, 1]; 1 is the best possible. */
  score: number;
}

export interface KnowledgeSearchResponse {
  passages: KnowledgePassage[];
  /** "meaning" used embeddings; "words" fell back to word matching only. */
  mode: "meaning" | "words";
}

// ---------------------------------------------------------------------------
// Memory: what an agent remembers about one visitor between conversations
// ---------------------------------------------------------------------------

export interface MemoryItem {
  id: string;
  agentId: string;
  /** Pseudonymous visitor reference (CreateSessionRequest.endUserRef). */
  endUser: string;
  text: string;
  createdAt: string;
}

const memoryOwner = { agentId: z.string().min(1).max(100), endUser: z.string().min(1).max(200) };
export const MemoryAddRequest = z.object({ ...memoryOwner, text: z.string().trim().min(1).max(300) });
export const MemorySearchRequest = z.object({
  ...memoryOwner,
  query: z.string().trim().max(300).default(""),
  limit: z.number().int().min(1).max(20).default(6),
});

// ---------------------------------------------------------------------------
// Accounts, API keys and embed keys
// ---------------------------------------------------------------------------

export const Role = z.enum(["owner", "member"]);
export type Role = z.infer<typeof Role>;

export interface User {
  id: string;
  email: string;
  name: string;
  /** The owner manages people and keys; members can do everything else. */
  role: Role;
  createdAt: string;
}

const email = z.string().trim().toLowerCase().min(3).max(200).regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/);
const password = z.string().min(8).max(200);
export const SignupRequest = z.object({ email, name: z.string().trim().min(1).max(80), password });
export const LoginRequest = z.object({ email, password: z.string().min(1).max(200) });
export const ChangePasswordRequest = z.object({ current: z.string().min(1).max(200), next: password });

/** What Studio needs to decide between the first-run form, the sign-in form and the app. */
export interface AuthStatus {
  /** True until the first account (the owner) exists. */
  needsSetup: boolean;
  user: User | null;
}

/** A secret key for calling the API from a server. The secret itself is shown once, at creation. */
export interface ApiKeyInfo {
  id: string;
  name: string;
  /** First characters of the key, to tell keys apart. */
  prefix: string;
  createdAt: string;
  lastUsedAt?: string;
}
export const CreateApiKeyRequest = z.object({ name: z.string().trim().min(1).max(60) });

/** A publishable key: lets visitors on the listed sites talk to one agent's published version. */
export interface EmbedKey {
  id: string;
  key: string;
  agentId: string;
  /** Sites allowed to show the embed, e.g. "https://example.com". Empty means any site. */
  origins: string[];
  createdAt: string;
}
export const CreateEmbedKeyRequest = z.object({
  agentId: z.string().min(1).max(100),
  origins: z.array(z.string().trim().max(300)).max(20).default([]),
});

/** What the embed page may know about an agent before a conversation starts. */
export interface EmbedInfo {
  agentId: string;
  name: string;
  role: string;
  avatar: AvatarRef;
  framing: Framing;
  /** Whether the visitor may show their camera or screen. */
  vision: boolean;
}

/** A visitor token request: the site's server vouches for who a visitor is. */
export const EndUserTokenRequest = z.object({
  endUser: z.string().trim().min(1).max(200),
  /** How long the token works, in minutes. */
  ttlMinutes: z.number().int().min(1).max(1440).default(60),
});

// ---------------------------------------------------------------------------
// Avatar Forge (a picture becomes an avatar)
// ---------------------------------------------------------------------------

/** Whose face is in the picture. Decides what the person uploading has to confirm. */
export const ForgeSubject = z.enum(["self", "other_adult", "character"]);
export type ForgeSubject = z.infer<typeof ForgeSubject>;

/** What the person uploading confirmed. Every job keeps this as its consent record. */
export const ForgeConsent = z.object({
  subject: ForgeSubject,
  /** "I have the right to use this picture." */
  rights: z.literal(true),
  /** A real person: "they are 18 or older". A character: "it is not a real person". */
  adultOrFictional: z.literal(true),
  /** Another person: "they agreed to this use". Always true for self and characters. */
  permission: z.literal(true),
  /** "This is not a public figure, or I have their written permission." */
  notPublicFigure: z.literal(true),
});
export type ForgeConsent = z.infer<typeof ForgeConsent>;

export const ForgeCreateRequest = z.object({
  name: z.string().trim().min(1).max(60),
  consent: ForgeConsent,
});
export const ForgeRigRequest = z.object({ rig: PortraitRig });
export const ForgeReviewRequest = z.object({ approve: z.boolean() });

/** What the automatic check saw in the picture. */
export interface ForgeScan {
  /** "passed": fine to use. "review": a person must look. "blocked": not allowed. */
  verdict: "passed" | "review" | "blocked";
  /** Plain-language reasons, shown to the person and to the reviewer. */
  reasons: string[];
  /** Whether a model looked at the picture, or only the rules that need no model. */
  automatic: boolean;
}

export type ForgeStatus =
  /** Created; the picture has not arrived yet. */
  | "awaiting_image"
  /** The picture is being checked. */
  | "scanning"
  /** The owner has to look at the picture before it can be used. */
  | "needs_review"
  /** The picture may not be used. It has been deleted. */
  | "rejected"
  /** Checked: the face can be marked. */
  | "marking"
  /** Marked and passed its checks: ready to preview and add to the library. */
  | "ready"
  /** Added to the avatar library. */
  | "accepted"
  /** Thrown away by its creator. The picture has been deleted. */
  | "discarded";

export interface ForgeJob {
  id: string;
  name: string;
  status: ForgeStatus;
  consent: ForgeConsent;
  /** Who made it (user id and name). */
  createdBy: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
  scan?: ForgeScan;
  /** Who approved or rejected it at review, when that happened. */
  reviewedBy?: string;
  rig?: PortraitRig;
  /** Address of the working picture while the job is open. */
  imageUrl?: string;
  /** File name in the avatar library, once accepted. */
  avatarFile?: string;
}

// ---------------------------------------------------------------------------
// Tools, connectors, webhooks (what agents can do beyond talking)
// ---------------------------------------------------------------------------

const toolName = z.string().regex(/^[a-z][a-z0-9_]{1,40}$/);
export const ToolParam = z.object({
  name: toolName,
  type: z.enum(["string", "number", "boolean"]).default("string"),
  description: z.string().trim().max(200).default(""),
  required: z.boolean().default(true),
});
export type ToolParam = z.infer<typeof ToolParam>;

/** A tool is a web address of yours the agent can call with a few named values. */
export const ToolInput = z.object({
  /** What the model calls it, e.g. "check_order". */
  name: toolName,
  /** Tells the model when to use it and what it returns. */
  description: z.string().trim().min(1).max(500),
  url: z.string().trim().min(1).max(500),
  parameters: z.array(ToolParam).max(12).default([]),
  /** Ask the viewer for permission on screen before every call. */
  confirm: z.boolean().default(false),
});
export type ToolInput = z.infer<typeof ToolInput>;
export interface ToolDef extends ToolInput {
  id: string;
  createdAt: string;
}

/** A connector is an MCP server whose tools agents may use. */
export const ConnectorInput = z.object({
  name: z.string().trim().min(1).max(60),
  url: z.string().trim().min(1).max(500),
  /** Sent to the server as "Authorization: Bearer ...". Leave empty when the server needs none. */
  token: z.string().trim().max(500).default(""),
  /** Names of the server's tools agents may use. Empty means all of them. */
  allowedTools: z.array(z.string().trim().max(80)).max(50).default([]),
});
export type ConnectorInput = z.infer<typeof ConnectorInput>;
export interface Connector {
  id: string;
  name: string;
  url: string;
  /** Whether a token is saved. The token itself is never sent back. */
  hasToken: boolean;
  allowedTools: string[];
  createdAt: string;
}

export const WebhookInput = z.object({ url: z.string().trim().max(500) });
export interface WebhookSettings {
  /** Where events are sent; empty when webhooks are off. */
  url: string;
  /** Signs every tool call and webhook, so your server can check they came from this workspace. */
  secret: string;
}

/** One line of the activity log: a tool call, a connector call, a webhook delivery or a hand-off. */
export interface ActivityItem {
  id: string;
  at: string;
  kind: "tool" | "connector" | "webhook" | "handoff";
  name: string;
  agentId?: string;
  sessionId?: string;
  ok: boolean;
  ms: number;
  detail: string;
}

// ---------------------------------------------------------------------------
// Data-channel events (worker -> runtime)
// ---------------------------------------------------------------------------

export const AgentState = z.enum(["initializing", "listening", "thinking", "speaking", "idle"]).meta({ title: "AgentState" });
export type AgentState = z.infer<typeof AgentState>;

export const Emotion = z.enum(["neutral", "happy", "sad", "angry", "surprised", "relaxed", "thinking"]).meta({ title: "Emotion" });
export type Emotion = z.infer<typeof Emotion>;

export const Gesture = z.enum([
  "none",
  "wave",
  "nod",
  "shake_head",
  "shrug",
  "explain",
  "point",
  "celebrate",
  "think",
]).meta({ title: "Gesture" });
export type Gesture = z.infer<typeof Gesture>;

const base = { v: z.literal(PROTOCOL_VERSION), ts: z.number().describe("Sender clock, ms since epoch") };

export const AgentStateEvent = z.object({ ...base, type: z.literal("agent.state"), state: AgentState }).meta({ title: "AgentStateEvent" });
export const EmotionEvent = z.object({
  ...base,
  type: z.literal("agent.emotion"),
  emotion: Emotion,
  intensity: z.number().min(0).max(1).default(0.7),
}).meta({ title: "EmotionEvent" });
export const GestureEvent = z.object({
  ...base,
  type: z.literal("agent.gesture"),
  gesture: Gesture,
  intensity: z.number().min(0).max(1).default(0.7),
}).meta({ title: "GestureEvent" });
/** Agent stopped talking because the user interrupted: drop queued audio, close the mouth. */
export const FlushEvent = z.object({ ...base, type: z.literal("agent.flush") }).meta({ title: "FlushEvent" });
export const TranscriptEvent = z.object({
  ...base,
  type: z.literal("transcript"),
  role: z.enum(["user", "agent"]),
  text: z.string(),
  final: z.boolean(),
}).meta({ title: "TranscriptEvent" });
export const SessionWarningEvent = z.object({
  ...base,
  type: z.literal("session.warning"),
  code: z.enum(["reconnecting", "quota", "safety", "ending"]),
  message: z.string(),
}).meta({ title: "SessionWarningEvent" });

/** Where an answer came from, shown under the captions. */
export const Source = z.object({
  id: z.string(),
  title: z.string(),
  kind: z.enum(["document", "web"]),
  url: z.string().optional(),
}).meta({ title: "Source" });
export type Source = z.infer<typeof Source>;
export const SourcesEvent = z.object({
  ...base,
  type: z.literal("agent.sources"),
  sources: z.array(Source).max(8),
}).meta({ title: "SourcesEvent" });

/** Something to show on screen next to the avatar: a note, a set of choices, or a link. */
export const CardEvent = z.object({
  ...base,
  type: z.literal("agent.card"),
  id: z.string(),
  title: z.string().max(120),
  body: z.string().max(1200).default(""),
  /** Answers the viewer can pick; picking one sends it to the agent as if they had said it. */
  options: z.array(z.string().max(80)).max(6).default([]),
  /** Address opened by the card's button, if any. */
  link: z.string().max(500).optional(),
  linkLabel: z.string().max(40).optional(),
}).meta({ title: "CardEvent" });
export type CardEvent = z.infer<typeof CardEvent>;
/** The agent wants to do something that needs the viewer's permission first. */
export const ConfirmEvent = z.object({
  ...base,
  type: z.literal("tool.confirm"),
  id: z.string(),
  title: z.string().max(160),
  detail: z.string().max(600).default(""),
}).meta({ title: "ConfirmEvent" });
export type ConfirmEvent = z.infer<typeof ConfirmEvent>;
/** The agent has ended the conversation; the viewer's side should hang up. */
export const SessionEndEvent = z.object({
  ...base,
  type: z.literal("session.end"),
  reason: z.string().max(200).default(""),
}).meta({ title: "SessionEndEvent" });

export const AvatarEvent = z.discriminatedUnion("type", [
  AgentStateEvent,
  EmotionEvent,
  GestureEvent,
  FlushEvent,
  TranscriptEvent,
  SessionWarningEvent,
  SourcesEvent,
  CardEvent,
  ConfirmEvent,
  SessionEndEvent,
]);
export type AvatarEvent = z.infer<typeof AvatarEvent>;

/** LiveKit data-channel topic for messages from the viewer's side to the worker. */
export const CLIENT_TOPIC = "avatar.v1.client" as const;
/** The viewer's answer to a ConfirmEvent. */
export const ClientEvent = z.object({
  v: z.literal(PROTOCOL_VERSION),
  type: z.literal("tool.confirm.reply"),
  id: z.string().max(100),
  ok: z.boolean(),
}).meta({ title: "ClientEvent" });
export type ClientEvent = z.infer<typeof ClientEvent>;

// ---------------------------------------------------------------------------
// Session API (studio/embed -> platform API)
// ---------------------------------------------------------------------------

export const CreateSessionRequest = z.object({
  agentId: z.string().min(1),
  /** Studio tests the draft; embeds and apps talk to the published version. */
  version: z.enum(["draft", "published"]).default("published"),
  /** Pseudonymous end-user reference supplied by the embedding site. */
  endUserRef: z.string().max(200).optional(),
  /** Publishable key of an embed. Lets a visitor who is not signed in start the published version. */
  embedKey: z.string().max(100).optional(),
  /** Address of the page that shows the embed, checked against the key's allowed sites. */
  embedOrigin: z.string().max(300).optional(),
  /** A visitor token made by the site's server (POST /embed/tokens): who this visitor is, signed. */
  endUserToken: z.string().max(600).optional(),
});
export type CreateSessionRequest = z.infer<typeof CreateSessionRequest>;

export const CreateSessionResponse = z.object({
  sessionId: z.string(),
  livekitUrl: z.string(),
  token: z.string(),
  agent: AgentConfig.pick({ id: true, name: true, renderer: true, avatar: true, vision: true }),
});
export type CreateSessionResponse = z.infer<typeof CreateSessionResponse>;

/** Encode an event for the data channel. */
export function encodeEvent(event: AvatarEvent): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(AvatarEvent.parse(event)));
}

/** Decode a data-channel payload; returns null for anything malformed or from a newer protocol. */
export function decodeEvent(payload: Uint8Array): AvatarEvent | null {
  try {
    const parsed = AvatarEvent.safeParse(JSON.parse(new TextDecoder().decode(payload)));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
