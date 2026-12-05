/**
 * Accounts: the people who can use Studio, their sign-in sessions, and the two kinds of keys.
 *
 * - People sign in with an email and a password. The first account created is the owner, who can
 *   add and remove the others. There is one workspace: everyone signed in sees the same agents.
 * - A sign-in session is a long random token kept in an HttpOnly cookie. Only its SHA-256 is saved,
 *   so a copy of the data can't be used to sign in, and a session can be ended from the server
 *   (sign out, password change), which a self-contained token like a JWT can't do.
 * - API keys ("mak_...") are for servers calling the API. Saved as a hash, shown once.
 * - Embed keys ("pk_...") are publishable: they only let a visitor start a conversation with one
 *   agent's published version, from the listed sites.
 *
 * Passwords are hashed with scrypt (memory-hard) and a random salt per password.
 */
import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { ApiKeyInfo, EmbedKey, Role, User } from "@metaavatar/protocol";
import type { Collection, Database } from "./db";

const SESSION_DAYS = 14;
const MAX_USERS = 50;
const MAX_KEYS = 50;
// scrypt cost: 2^16 iterations, 64 MB. About 0.1 s per check, which is slow for an attacker
// guessing passwords and unnoticeable for a person signing in.
const SCRYPT = { N: 65536, r: 8, p: 1, maxmem: 128 * 1024 * 1024 };

interface StoredUser extends User {
  passwordHash: string;
}
interface StoredSession {
  /** SHA-256 of the token; the token itself is only in the person's cookie. */
  id: string;
  userId: string;
  createdAt: string;
  expiresAt: string;
}
interface StoredKey extends ApiKeyInfo {
  hash: string;
  createdBy: string;
}
interface AccountsFile {
  users: StoredUser[];
  sessions: StoredSession[];
  apiKeys: StoredKey[];
  embedKeys: EmbedKey[];
}

export class AccountError extends Error {
  constructor(
    readonly code: "email_taken" | "wrong_password" | "last_owner" | "limit_reached" | "weak_password" | "setup_done",
    readonly status = 400,
  ) {
    super(code);
  }
}
export class AccountNotFound extends Error {}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const newId = (prefix: string) => `${prefix}_${randomBytes(8).toString("hex")}`;

function hashPassword(password: string, salt = randomBytes(16)): Promise<string> {
  return new Promise((resolve, reject) => {
    scrypt(password.normalize("NFKC"), salt, 64, SCRYPT, (err, key) =>
      err ? reject(err) : resolve(`scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString("base64")}$${key.toString("base64")}`),
    );
  });
}

function checkPassword(password: string, stored: string): Promise<boolean> {
  const [algo, N, r, p, salt, hash] = stored.split("$");
  if (algo !== "scrypt" || !salt || !hash) return Promise.resolve(false);
  const want = Buffer.from(hash, "base64");
  return new Promise((resolve) => {
    scrypt(
      password.normalize("NFKC"),
      Buffer.from(salt, "base64"),
      want.length,
      { N: Number(N), r: Number(r), p: Number(p), maxmem: SCRYPT.maxmem },
      (err, key) => resolve(!err && key.length === want.length && timingSafeEqual(key, want)),
    );
  });
}

const publicUser = ({ passwordHash: _hash, ...user }: StoredUser): User => user;
const publicKey = ({ hash: _hash, createdBy: _by, ...key }: StoredKey): ApiKeyInfo => key;

/** "https://Example.com/page" -> "https://example.com". Returns null for anything that isn't a site. */
export function siteOrigin(raw: string): string | null {
  try {
    const url = new URL(raw.includes("://") ? raw : `https://${raw}`);
    return /^https?:$/.test(url.protocol) ? url.origin : null;
  } catch {
    return null;
  }
}

export class AccountStore {
  private data: AccountsFile = { users: [], sessions: [], apiKeys: [], embedKeys: [] };
  private cols: {
    users: Collection<StoredUser>;
    sessions: Collection<StoredSession>;
    apiKeys: Collection<StoredKey>;
    embedKeys: Collection<EmbedKey>;
  } | null = null;
  /** Checked when the email is unknown, so "no such account" takes as long as "wrong password". */
  private decoy = hashPassword(randomBytes(12).toString("hex"));

  constructor(private file: string | null) {
    if (!file || !existsSync(file)) return;
    try {
      const raw = JSON.parse(readFileSync(file, "utf8")) as Partial<AccountsFile>;
      const list = <T>(v: T[] | undefined) => (Array.isArray(v) ? v : []);
      this.data = {
        users: list(raw.users),
        sessions: list(raw.sessions),
        apiKeys: list(raw.apiKeys),
        embedKeys: list(raw.embedKeys),
      };
    } catch {
      // Never start "empty" over an unreadable accounts file: that would let anyone create a new owner.
      throw new Error(`The accounts file ${file} can't be read. Fix or move it, then start again.`);
    }
    this.dropExpired();
  }

  /** Switches to the database. With `importExisting`, what was read from the file is copied in first. */
  async attach(db: Database, importExisting: boolean): Promise<void> {
    const cols = {
      users: db.collection<StoredUser>("users"),
      sessions: db.collection<StoredSession>("auth_sessions"),
      apiKeys: db.collection<StoredKey>("api_keys"),
      embedKeys: db.collection<EmbedKey>("embed_keys"),
    };
    if (importExisting) {
      for (const u of this.data.users) cols.users.put(u.id, u);
      for (const s of this.data.sessions) cols.sessions.put(s.id, s);
      for (const k of this.data.apiKeys) cols.apiKeys.put(k.id, k);
      for (const k of this.data.embedKeys) cols.embedKeys.put(k.id, k);
    } else {
      this.data = {
        users: await cols.users.load(),
        sessions: await cols.sessions.load(),
        apiKeys: await cols.apiKeys.load(),
        embedKeys: await cols.embedKeys.load(),
      };
      this.data.users.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      this.data.apiKeys.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      this.data.embedKeys.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    }
    this.cols = cols;
    this.file = null;
    this.dropExpired();
  }

  private saveFile(): void {
    if (!this.file) return;
    mkdirSync(dirname(this.file), { recursive: true });
    // Owner-only: the file holds password hashes.
    writeFileSync(`${this.file}.tmp`, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    renameSync(`${this.file}.tmp`, this.file);
  }

  private dropExpired(): void {
    const now = new Date().toISOString();
    const gone = this.data.sessions.filter((s) => s.expiresAt <= now);
    if (!gone.length) return;
    this.data.sessions = this.data.sessions.filter((s) => s.expiresAt > now);
    for (const s of gone) this.cols?.sessions.remove(s.id);
    this.saveFile();
  }

  // --- People ----------------------------------------------------------------------------------
  hasUsers(): boolean {
    return this.data.users.length > 0;
  }

  users(): User[] {
    return this.data.users.map(publicUser);
  }

  /** With `firstOnly`, the account is created only if it is the very first one (first-run setup). */
  async createUser(email: string, name: string, password: string, role: Role, firstOnly = false): Promise<User> {
    if (firstOnly && this.data.users.length > 0) throw new AccountError("setup_done", 403);
    if (password.toLowerCase() === email.toLowerCase()) throw new AccountError("weak_password");
    if (this.data.users.length >= MAX_USERS) throw new AccountError("limit_reached");
    if (this.data.users.some((u) => u.email === email)) throw new AccountError("email_taken", 409);
    const passwordHash = await hashPassword(password);
    // Checked again: another request may have created an account while the password was hashed.
    if (firstOnly && this.data.users.length > 0) throw new AccountError("setup_done", 403);
    if (this.data.users.some((u) => u.email === email)) throw new AccountError("email_taken", 409);
    // The first account is always the owner, whatever was asked for.
    const user: StoredUser = {
      id: newId("usr"),
      email,
      name,
      role: this.data.users.length === 0 ? "owner" : role,
      createdAt: new Date().toISOString(),
      passwordHash,
    };
    this.data.users.push(user);
    this.cols?.users.put(user.id, user);
    this.saveFile();
    return publicUser(user);
  }

  /** The user when the email and password match, otherwise null. Takes the same time either way. */
  async verifyLogin(email: string, password: string): Promise<User | null> {
    const user = this.data.users.find((u) => u.email === email);
    const ok = await checkPassword(password, user?.passwordHash ?? (await this.decoy));
    return user && ok ? publicUser(user) : null;
  }

  /** Changes a password and signs the person out everywhere except the session named by `keepToken`. */
  async changePassword(userId: string, current: string, next: string, keepToken?: string): Promise<void> {
    const user = this.data.users.find((u) => u.id === userId);
    if (!user) throw new AccountNotFound(userId);
    if (!(await checkPassword(current, user.passwordHash))) throw new AccountError("wrong_password", 403);
    if (next.toLowerCase() === user.email) throw new AccountError("weak_password");
    user.passwordHash = await hashPassword(next);
    this.cols?.users.put(user.id, user);
    const keep = keepToken ? sha256(keepToken) : null;
    this.endSessions((s) => s.userId === userId && s.id !== keep);
    this.saveFile();
  }

  removeUser(id: string): void {
    const user = this.data.users.find((u) => u.id === id);
    if (!user) throw new AccountNotFound(id);
    if (user.role === "owner") throw new AccountError("last_owner", 409);
    this.data.users = this.data.users.filter((u) => u.id !== id);
    this.cols?.users.remove(id);
    this.endSessions((s) => s.userId === id);
    this.saveFile();
  }

  // --- Sign-in sessions ------------------------------------------------------------------------
  startSession(userId: string): { token: string; maxAgeSec: number } {
    this.dropExpired();
    const token = randomBytes(32).toString("base64url");
    const now = Date.now();
    const session: StoredSession = {
      id: sha256(token),
      userId,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + SESSION_DAYS * 86_400_000).toISOString(),
    };
    this.data.sessions.push(session);
    this.cols?.sessions.put(session.id, session);
    this.saveFile();
    return { token, maxAgeSec: SESSION_DAYS * 86_400 };
  }

  userForSession(token: string): User | null {
    const id = sha256(token);
    const session = this.data.sessions.find((s) => s.id === id);
    if (!session || session.expiresAt <= new Date().toISOString()) return null;
    const user = this.data.users.find((u) => u.id === session.userId);
    return user ? publicUser(user) : null;
  }

  endSession(token: string): void {
    const id = sha256(token);
    this.endSessions((s) => s.id === id);
    this.saveFile();
  }

  private endSessions(match: (s: StoredSession) => boolean): void {
    for (const s of this.data.sessions.filter(match)) this.cols?.sessions.remove(s.id);
    this.data.sessions = this.data.sessions.filter((s) => !match(s));
  }

  // --- API keys --------------------------------------------------------------------------------
  apiKeys(): ApiKeyInfo[] {
    return this.data.apiKeys.map(publicKey);
  }

  /** Returns the key's details and, this once, the secret itself. */
  createApiKey(name: string, userId: string): { key: ApiKeyInfo; secret: string } {
    if (this.data.apiKeys.length >= MAX_KEYS) throw new AccountError("limit_reached");
    const secret = `mak_${randomBytes(24).toString("hex")}`;
    const key: StoredKey = {
      id: newId("key"),
      name,
      prefix: secret.slice(0, 10),
      createdAt: new Date().toISOString(),
      hash: sha256(secret),
      createdBy: userId,
    };
    this.data.apiKeys.push(key);
    this.cols?.apiKeys.put(key.id, key);
    this.saveFile();
    return { key: publicKey(key), secret };
  }

  apiKeyFor(secret: string): ApiKeyInfo | null {
    const hash = sha256(secret);
    const key = this.data.apiKeys.find((k) => k.hash === hash);
    if (!key) return null;
    // "Last used" is for people looking at the list; once a minute is precise enough.
    const now = Date.now();
    if (!key.lastUsedAt || now - new Date(key.lastUsedAt).getTime() > 60_000) {
      key.lastUsedAt = new Date(now).toISOString();
      this.cols?.apiKeys.put(key.id, key);
      this.saveFile();
    }
    return publicKey(key);
  }

  revokeApiKey(id: string): void {
    if (!this.data.apiKeys.some((k) => k.id === id)) throw new AccountNotFound(id);
    this.data.apiKeys = this.data.apiKeys.filter((k) => k.id !== id);
    this.cols?.apiKeys.remove(id);
    this.saveFile();
  }

  // --- Embed keys ------------------------------------------------------------------------------
  embedKeys(agentId?: string): EmbedKey[] {
    return this.data.embedKeys.filter((k) => !agentId || k.agentId === agentId);
  }

  createEmbedKey(agentId: string, origins: string[]): EmbedKey {
    if (this.data.embedKeys.length >= MAX_KEYS) throw new AccountError("limit_reached");
    const key: EmbedKey = {
      id: newId("emb"),
      key: `pk_${randomBytes(16).toString("hex")}`,
      agentId,
      origins: [...new Set(origins.map(siteOrigin).filter((o): o is string => o !== null))],
      createdAt: new Date().toISOString(),
    };
    this.data.embedKeys.push(key);
    this.cols?.embedKeys.put(key.id, key);
    this.saveFile();
    return key;
  }

  embedKeyFor(key: string): EmbedKey | null {
    return this.data.embedKeys.find((k) => k.key === key) ?? null;
  }

  removeEmbedKey(id: string): void {
    if (!this.data.embedKeys.some((k) => k.id === id)) throw new AccountNotFound(id);
    this.data.embedKeys = this.data.embedKeys.filter((k) => k.id !== id);
    this.cols?.embedKeys.remove(id);
    this.saveFile();
  }

  /** When an agent is deleted, its embed keys stop working. */
  removeEmbedKeysOf(agentId: string): void {
    const gone = this.data.embedKeys.filter((k) => k.agentId === agentId);
    if (!gone.length) return;
    this.data.embedKeys = this.data.embedKeys.filter((k) => k.agentId !== agentId);
    for (const k of gone) this.cols?.embedKeys.remove(k.id);
    this.saveFile();
  }
}
