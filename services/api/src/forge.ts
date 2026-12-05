/**
 * Avatar Forge: a picture of a face (a photo or a drawing) becomes a portrait avatar.
 *
 * A job goes through these steps, and never skips one:
 *   1. Someone signed in says whose face it is and confirms they may use it. That is the consent
 *      record; it stays with the job for good.
 *   2. The picture arrives and is checked before anything else is done with it. A picture that
 *      may not be used is deleted on the spot. A picture the check is unsure about, or that no
 *      automatic check could look at, waits for the workspace owner to look at it.
 *   3. The face is marked (five points) and the marks are checked.
 *   4. The avatar is added to the library.
 *
 * The working picture lives under the data folder (or in memory in tests) until the job is
 * accepted, rejected or discarded. Rejected and discarded pictures are deleted; the job and its
 * consent record are kept.
 */
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  checkPortraitRig,
  type ForgeConsent,
  type ForgeJob,
  type ForgeScan,
  type PortraitRig,
  type User,
} from "@metaavatar/protocol";
import type { Collection, Database } from "./db";

export const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MIN_SIDE = 256;
const MAX_SIDE = 4096;
const MAX_OPEN_JOBS = 30;

export type ImageType = "jpeg" | "png";
export interface Picture {
  bytes: Buffer;
  type: ImageType;
  width: number;
  height: number;
}

interface StoredJob extends Omit<ForgeJob, "imageUrl"> {
  /** Type of the working picture, while there is one. */
  imageType?: ImageType;
}

export class ForgeError extends Error {
  constructor(
    readonly code: "bad_image" | "image_too_small" | "wrong_step" | "bad_marks" | "limit_reached",
    readonly status = 400,
    /** Plain-language details (which marks are wrong). */
    readonly problems: string[] = [],
  ) {
    super(code);
  }
}
export class ForgeNotFound extends Error {}

/** Reads a picture's type and size from its first bytes. Null for anything that isn't a JPEG or PNG. */
export function readPicture(bytes: Buffer): Picture | null {
  if (bytes.length > 24 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return { bytes, type: "png", width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  }
  if (bytes.length > 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    // Walk the JPEG's segments to the frame header, which holds the size.
    let at = 2;
    while (at + 9 < bytes.length) {
      if (bytes[at] !== 0xff) return null;
      const marker = bytes[at + 1]!;
      if (marker === 0xff) {
        at++;
        continue;
      }
      const frame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
      if (frame) return { bytes, type: "jpeg", height: bytes.readUInt16BE(at + 5), width: bytes.readUInt16BE(at + 7) };
      if (marker >= 0xd0 && marker <= 0xd9) at += 2;
      else at += 2 + bytes.readUInt16BE(at + 2);
    }
  }
  return null;
}

// --- The check before anything else ---------------------------------------------------------------

/** What an automatic check saw in a picture. */
export interface Findings {
  faces: number;
  /** Whether the person looks under 18. */
  minor: "no" | "possible" | "likely";
  /** Nudity or sexual content. */
  sexual: boolean;
  /** Gore or graphic violence. */
  graphic: boolean;
  /** Whether it looks like a photograph of a real person (rather than a drawing or a render). */
  photo: boolean;
}

/**
 * Decides what happens to a picture from what was seen in it and what the uploader said it is.
 * The rules are here, not in a model's prompt, so they can be read and tested.
 */
export function judge(f: Findings, consent: ForgeConsent): ForgeScan {
  const blocked: string[] = [];
  const review: string[] = [];
  if (f.sexual) blocked.push("The picture shows nudity or sexual content.");
  if (f.graphic) blocked.push("The picture shows graphic violence.");
  if (f.faces === 0) blocked.push("No face was found in the picture.");
  if (f.faces > 1) blocked.push("There is more than one face in the picture. Use a picture of one face.");
  const realPerson = consent.subject !== "character";
  if (realPerson && f.minor === "likely") blocked.push("The person in the picture appears to be under 18. Avatars can only be made of adults.");
  if (realPerson && f.minor === "possible") review.push("The person in the picture may be under 18.");
  if (!realPerson && f.photo) review.push("This was uploaded as a drawn character, but it looks like a photograph of a real person.");
  if (blocked.length) return { verdict: "blocked", reasons: blocked, automatic: true };
  if (review.length) return { verdict: "review", reasons: review, automatic: true };
  return { verdict: "passed", reasons: [], automatic: true };
}

export interface Scanner {
  scan(picture: Picture, consent: ForgeConsent): Promise<ForgeScan>;
}

/** No automatic check: every picture waits for the owner to look at it. */
export class OwnerReviewScanner implements Scanner {
  constructor(private why = "No automatic picture check is set up for this workspace.") {}
  async scan(): Promise<ForgeScan> {
    return { verdict: "review", reasons: [this.why], automatic: false };
  }
}

const SCAN_PROMPT = `You are checking a picture before it is used as the face of a talking avatar.
Look only at what is visible. Do not identify anyone. Answer with JSON only, in this shape:
{"faces": <number of human or character faces clearly visible>,
 "minor": "no" | "possible" | "likely"  (does the main face look under 18 years old),
 "sexual": true | false  (nudity or sexual content),
 "graphic": true | false  (gore or graphic violence),
 "photo": true | false  (true if it looks like a photograph of a real person; false for drawings, paintings, cartoons and 3D renders)}`;

/** Asks Gemini what is in the picture. If it can't be asked, the picture goes to the owner. */
export class GeminiScanner implements Scanner {
  constructor(
    private apiKey: string,
    // The "lite" model answers a picture check in about two seconds; the larger one took over a minute.
    private model = "gemini-flash-lite-latest",
    private fetchFn: typeof fetch = fetch,
  ) {}

  async scan(picture: Picture, consent: ForgeConsent): Promise<ForgeScan> {
    try {
      const res = await this.fetchFn(`https://generativelanguage.googleapis.com/v1beta/models/${this.model}:generateContent`, {
        method: "POST",
        signal: AbortSignal.timeout(30_000),
        headers: { "content-type": "application/json", "x-goog-api-key": this.apiKey },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                { text: SCAN_PROMPT },
                { inline_data: { mime_type: `image/${picture.type}`, data: picture.bytes.toString("base64") } },
              ],
            },
          ],
          generationConfig: { temperature: 0, responseMimeType: "application/json" },
        }),
      });
      if (!res.ok) throw new Error(res.status === 429 ? "the AI service is out of quota" : `the AI service answered ${res.status}`);
      const body = (await res.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[]; promptFeedback?: { blockReason?: string } };
      // The service refusing to look at the picture at all is itself a reason to stop.
      if (body.promptFeedback?.blockReason) {
        return { verdict: "blocked", reasons: ["The picture was refused by the automatic check as unsafe."], automatic: true };
      }
      const text = body.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
      const raw = JSON.parse(text.replace(/^```(?:json)?|```$/g, "").trim()) as Record<string, unknown>;
      const minor = raw.minor === "likely" || raw.minor === "possible" ? raw.minor : raw.minor === "no" ? "no" : null;
      if (typeof raw.faces !== "number" || !minor || typeof raw.sexual !== "boolean" || typeof raw.graphic !== "boolean" || typeof raw.photo !== "boolean") {
        throw new Error("the check's answer couldn't be read");
      }
      return judge({ faces: raw.faces, minor, sexual: raw.sexual, graphic: raw.graphic, photo: raw.photo }, consent);
    } catch (e) {
      const why = (e as Error).name === "TimeoutError" ? "the AI service took too long" : (e as Error).message;
      console.warn(`forge: automatic check failed: ${why}`);
      return {
        verdict: "review",
        reasons: [`The automatic check couldn't look at this picture (${why.slice(0, 120)}).`],
        automatic: false,
      };
    }
  }
}

// --- Jobs -------------------------------------------------------------------------------------

const slugify = (name: string) =>
  name
    .normalize("NFKD")
    .replace(/[^\w -]+/g, "")
    .trim()
    .replace(/\s+/g, "_")
    .slice(0, 40) || "portrait";

export class ForgeStore {
  private jobs: StoredJob[] = [];
  private col: Collection<StoredJob> | null = null;
  private memoryImages = new Map<string, Buffer>();
  private scans = new Set<Promise<void>>();

  constructor(
    private file: string | null,
    /** Folder for working pictures. null keeps them in memory (tests). */
    private imageDir: string | null,
    private scanner: Scanner,
  ) {
    if (!file || !existsSync(file)) return;
    try {
      const raw = JSON.parse(readFileSync(file, "utf8")) as { jobs?: StoredJob[] };
      this.jobs = Array.isArray(raw.jobs) ? raw.jobs : [];
    } catch {
      console.warn("forge store: file is unreadable, starting empty");
    }
    this.recover();
  }

  /** Switches to the database. The Forge arrived after the first import, so there is nothing to copy. */
  async attach(db: Database): Promise<void> {
    const col = db.collection<StoredJob>("forge_jobs");
    const rows = await col.load();
    if (rows.length === 0) for (const j of this.jobs) col.put(j.id, j);
    else this.jobs = rows.filter((j) => j && typeof j.id === "string").sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    this.col = col;
    this.file = null;
    this.recover();
  }

  /** A check that was running when the API stopped never finished: send those to the owner. */
  private recover(): void {
    for (const j of this.jobs) {
      if (j.status !== "scanning") continue;
      j.status = "needs_review";
      j.scan = { verdict: "review", reasons: ["The automatic check was interrupted."], automatic: false };
      this.save(j);
    }
  }

  private save(changed: StoredJob): void {
    changed.updatedAt = new Date().toISOString();
    this.col?.put(changed.id, changed);
    if (!this.file) return;
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(`${this.file}.tmp`, JSON.stringify({ jobs: this.jobs }, null, 2));
    renameSync(`${this.file}.tmp`, this.file);
  }

  private find(id: string): StoredJob {
    const j = this.jobs.find((x) => x.id === id);
    if (!j) throw new ForgeNotFound(id);
    return j;
  }

  private imagePath(j: StoredJob): string | null {
    return this.imageDir && j.imageType ? join(this.imageDir, `${j.id}.${j.imageType === "jpeg" ? "jpg" : "png"}`) : null;
  }

  private dropImage(j: StoredJob): void {
    const path = this.imagePath(j);
    if (path && existsSync(path)) unlinkSync(path);
    this.memoryImages.delete(j.id);
    delete j.imageType;
  }

  /** Resolves when no picture is being checked (tests, shutdown). */
  async idle(): Promise<void> {
    while (this.scans.size) await Promise.all(this.scans);
  }

  // --- Reading ---------------------------------------------------------------------------------
  /** Newest first. Discarded jobs are kept as records but not listed. */
  list(): StoredJob[] {
    return this.jobs.filter((j) => j.status !== "discarded").reverse();
  }

  get(id: string): StoredJob {
    return this.find(id);
  }

  /** The working picture, or null when the job has none (not uploaded yet, deleted, or accepted). */
  image(id: string): { bytes: Buffer; type: ImageType } | null {
    const j = this.find(id);
    if (!j.imageType) return null;
    const path = this.imagePath(j);
    const bytes = path ? (existsSync(path) ? readFileSync(path) : null) : (this.memoryImages.get(id) ?? null);
    return bytes ? { bytes, type: j.imageType } : null;
  }

  // --- The steps -------------------------------------------------------------------------------
  create(name: string, consent: ForgeConsent, by: User): StoredJob {
    const open = this.jobs.filter((j) => !["accepted", "rejected", "discarded"].includes(j.status)).length;
    if (open >= MAX_OPEN_JOBS) throw new ForgeError("limit_reached");
    const now = new Date().toISOString();
    const job: StoredJob = {
      id: `forge_${randomBytes(6).toString("hex")}`,
      name,
      status: "awaiting_image",
      consent,
      createdBy: by.id,
      createdByName: by.name,
      createdAt: now,
      updatedAt: now,
    };
    this.jobs.push(job);
    this.save(job);
    return job;
  }

  /** Takes the picture and starts the check. Returns straight away with the job in "scanning". */
  setImage(id: string, bytes: Buffer): StoredJob {
    const j = this.find(id);
    // A new picture may replace the old one while the face is being marked ("try another picture").
    if (!["awaiting_image", "marking", "ready"].includes(j.status)) throw new ForgeError("wrong_step", 409);
    if (bytes.length === 0 || bytes.length > MAX_IMAGE_BYTES) throw new ForgeError("bad_image");
    const picture = readPicture(bytes);
    if (!picture) throw new ForgeError("bad_image");
    if (Math.min(picture.width, picture.height) < MIN_SIDE) throw new ForgeError("image_too_small");
    if (Math.max(picture.width, picture.height) > MAX_SIDE) throw new ForgeError("bad_image");
    this.dropImage(j);
    j.imageType = picture.type;
    const path = this.imagePath(j);
    if (path) {
      mkdirSync(dirname(path), { recursive: true });
      // Owner-only: this is a picture of someone's face.
      writeFileSync(path, bytes, { mode: 0o600 });
    } else {
      this.memoryImages.set(id, bytes);
    }
    j.status = "scanning";
    delete j.scan;
    delete j.rig;
    delete j.reviewedBy;
    this.save(j);
    const scan = this.check(j, picture).finally(() => this.scans.delete(scan));
    this.scans.add(scan);
    return j;
  }

  private async check(j: StoredJob, picture: Picture): Promise<void> {
    let result: ForgeScan;
    try {
      result = await this.scanner.scan(picture, j.consent);
    } catch (e) {
      result = { verdict: "review", reasons: [`The automatic check failed (${(e as Error).message.slice(0, 120)}).`], automatic: false };
    }
    // Discarded, or given a different picture, while this one was being checked.
    if (j.status !== "scanning" || !this.jobs.includes(j)) return;
    j.scan = result;
    if (result.verdict === "blocked") {
      j.status = "rejected";
      this.dropImage(j);
    } else {
      j.status = result.verdict === "passed" ? "marking" : "needs_review";
    }
    this.save(j);
  }

  /** The owner has looked at a picture the check couldn't clear. */
  review(id: string, approve: boolean, by: User): StoredJob {
    const j = this.find(id);
    if (j.status !== "needs_review") throw new ForgeError("wrong_step", 409);
    j.reviewedBy = `${by.name} (${by.id})`;
    if (approve) {
      j.status = "marking";
    } else {
      j.status = "rejected";
      this.dropImage(j);
    }
    this.save(j);
    return j;
  }

  /** Saves the marked face. The marks must describe a face, on a picture of this shape. */
  setRig(id: string, rig: PortraitRig): StoredJob {
    const j = this.find(id);
    if (j.status !== "marking" && j.status !== "ready") throw new ForgeError("wrong_step", 409);
    const image = this.image(id);
    const picture = image && readPicture(image.bytes);
    if (!picture) throw new ForgeError("wrong_step", 409);
    const problems = checkPortraitRig(rig);
    if (Math.abs(rig.aspect - picture.width / picture.height) > 0.02) problems.push("The marks were made on a picture of a different shape.");
    if (problems.length) throw new ForgeError("bad_marks", 400, problems);
    j.rig = rig;
    j.status = "ready";
    this.save(j);
    return j;
  }

  /**
   * Adds the finished avatar to the library folder: the picture, and a notes file holding its
   * marks and where it came from. Returns the picture's file name.
   */
  accept(id: string, avatarDir: string): string {
    const j = this.find(id);
    const image = this.image(id);
    if (j.status !== "ready" || !j.rig || !image) throw new ForgeError("wrong_step", 409);
    mkdirSync(avatarDir, { recursive: true });
    const ext = image.type === "jpeg" ? "jpg" : "png";
    const base = slugify(j.name);
    // Unique whatever the picture type, so two avatars never differ only by ".jpg" and ".png".
    const taken = (stem: string) => ["jpg", "png"].some((e) => existsSync(join(avatarDir, `${stem}.portrait.${e}`)));
    let stem = base;
    for (let n = 2; taken(stem); n++) stem = `${base}-${n}`;
    const file = `${stem}.portrait.${ext}`;
    writeFileSync(join(avatarDir, file), image.bytes);
    writeFileSync(
      join(avatarDir, `${file}.json`),
      JSON.stringify(
        {
          name: j.name,
          kind: "portrait",
          rig: j.rig,
          source: `Avatar Forge (${j.consent.subject === "character" ? "a drawn character" : j.consent.subject === "self" ? "a photo of the person who made it" : "a photo of another adult, with their permission"})`,
          licence: `Made in this workspace by ${j.createdByName}. Consent record: ${j.id}`,
        },
        null,
        2,
      ),
    );
    this.dropImage(j);
    j.status = "accepted";
    j.avatarFile = file;
    this.save(j);
    return file;
  }

  /** Throws a job away. Its picture is deleted; the record of who confirmed what is kept. */
  discard(id: string): void {
    const j = this.find(id);
    if (j.status === "accepted") throw new ForgeError("wrong_step", 409);
    this.dropImage(j);
    j.status = "discarded";
    delete j.rig;
    this.save(j);
  }
}
