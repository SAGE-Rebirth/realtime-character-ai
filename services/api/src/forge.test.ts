import type { ForgeConsent, ForgeJob, ForgeScan, PortraitRig } from "@metaavatar/protocol";
import { describe, expect, it } from "vitest";
import { type ApiConfig, createApp } from "./app";
import { openApp } from "./boot";
import { MemoryDatabase } from "./db";
import { type Findings, ForgeStore, GeminiScanner, judge, OwnerReviewScanner, readPicture, type Scanner } from "./forge";
import { AgentStore } from "./store";
import { cookieOf, signedIn, TEST_ORIGIN } from "./testing";

const cfg: ApiConfig = {
  livekitUrl: "ws://lk",
  livekitApiKey: "k",
  livekitApiSecret: "secret-secret-secret-secret-32b",
  allowedOrigins: [TEST_ORIGIN],
  dataDir: null,
  publicUrl: "http://api",
};
const json = (body: unknown, method = "POST") => ({ method, body: JSON.stringify(body), headers: { "content-type": "application/json" } });

/** The first bytes of a PNG of the given size: enough for the API to read its type and size. */
function png(width: number, height: number): Buffer {
  const b = Buffer.alloc(64);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b);
  b.writeUInt32BE(13, 8);
  b.write("IHDR", 12);
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  return b;
}
/** The start of a JPEG: an application segment, then the frame header with the size. */
function jpeg(width: number, height: number): Buffer {
  const app0 = Buffer.concat([Buffer.from([0xff, 0xe0, 0x00, 0x10]), Buffer.alloc(14)]);
  const sof = Buffer.from([0xff, 0xc2, 0x00, 0x11, 0x08, height >> 8, height & 255, width >> 8, width & 255, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, sof, Buffer.alloc(8)]);
}

const SELF: ForgeConsent = { subject: "self", rights: true, adultOrFictional: true, permission: true, notPublicFigure: true };
const CHARACTER: ForgeConsent = { ...SELF, subject: "character" };
const CLEAN: Findings = { faces: 1, minor: "no", sexual: false, graphic: false, photo: true };
const RIG: PortraitRig = {
  aspect: 0.8,
  leftEye: { x: 0.38, y: 0.4 },
  rightEye: { x: 0.62, y: 0.4 },
  mouthLeft: { x: 0.42, y: 0.62 },
  mouthRight: { x: 0.58, y: 0.62 },
  chin: { x: 0.5, y: 0.76 },
  eyeSize: 1,
  mouthOpen: 1,
};

/** A check that answers as told, and remembers what it was shown. */
function scannerThat(answer: ForgeScan | (() => Promise<ForgeScan>)) {
  const seen: { type: string; width: number; subject: string }[] = [];
  const scanner: Scanner = {
    async scan(picture, consent) {
      seen.push({ type: picture.type, width: picture.width, subject: consent.subject });
      return typeof answer === "function" ? answer() : answer;
    },
  };
  return { scanner, seen };
}
const PASSED: ForgeScan = { verdict: "passed", reasons: [], automatic: true };

async function setup(scanner: Scanner, avatarDir?: string) {
  const forge = new ForgeStore(null, null, scanner);
  const app = await signedIn(createApp({ ...cfg, avatarDir }, new AgentStore(null), undefined, undefined, undefined, null, undefined, forge));
  const create = async (consent: ForgeConsent = SELF, name = "Mia Portrait") => (await (await app.request("/forge", json({ name, consent }))).json()) as ForgeJob;
  const upload = (id: string, bytes: Buffer) => app.request(`/forge/${id}/image`, { method: "PUT", body: new Uint8Array(bytes) });
  const job = async (id: string) => (await (await app.request(`/forge/${id}`)).json()) as ForgeJob;
  return { app, forge, create, upload, job };
}

describe("reading pictures", () => {
  it("reads type and size from a PNG or a JPEG and refuses anything else", () => {
    expect(readPicture(png(800, 1000))).toMatchObject({ type: "png", width: 800, height: 1000 });
    expect(readPicture(jpeg(640, 480))).toMatchObject({ type: "jpeg", width: 640, height: 480 });
    expect(readPicture(Buffer.from("GIF89a, not allowed"))).toBeNull();
    expect(readPicture(Buffer.from("<svg onload=alert(1)>"))).toBeNull();
    expect(readPicture(Buffer.from([0xff, 0xd8, 0xff]))).toBeNull();
    expect(readPicture(Buffer.alloc(0))).toBeNull();
  });
});

describe("the rules for a picture", () => {
  it("passes a clean adult face and blocks nudity, gore, no face, several faces and children", () => {
    expect(judge(CLEAN, SELF)).toEqual({ verdict: "passed", reasons: [], automatic: true });
    for (const bad of [{ sexual: true }, { graphic: true }, { faces: 0 }, { faces: 3 }, { minor: "likely" as const }]) {
      expect(judge({ ...CLEAN, ...bad }, SELF).verdict, JSON.stringify(bad)).toBe("blocked");
    }
    expect(judge({ ...CLEAN, minor: "likely" }, SELF).reasons[0]).toMatch(/under 18/);
  });

  it("sends doubtful cases to a person instead of deciding", () => {
    expect(judge({ ...CLEAN, minor: "possible" }, SELF).verdict).toBe("review");
    // Uploaded as a drawing, but it looks like a photo of someone.
    expect(judge(CLEAN, CHARACTER).verdict).toBe("review");
  });

  it("allows a drawn character that looks young, but never a sexual picture of anyone", () => {
    expect(judge({ ...CLEAN, photo: false, minor: "likely" }, CHARACTER).verdict).toBe("passed");
    expect(judge({ ...CLEAN, photo: false, minor: "likely", sexual: true }, CHARACTER).verdict).toBe("blocked");
  });
});

describe("the automatic check", () => {
  const answer = (body: unknown, status = 200) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
  const says = (findings: unknown) => ({ candidates: [{ content: { parts: [{ text: typeof findings === "string" ? findings : JSON.stringify(findings) }] } }] });
  const picture = readPicture(png(800, 1000))!;

  it("applies the rules to what the model saw, and sends the picture with the key in a header", async () => {
    let sent: { url: string; init?: RequestInit } | undefined;
    const fetchFn = (async (url: string, init?: RequestInit) => {
      sent = { url, init };
      return new Response(JSON.stringify(says(CLEAN)));
    }) as unknown as typeof fetch;
    expect(await new GeminiScanner("key-123", "some-model", fetchFn).scan(picture, SELF)).toEqual(PASSED);
    expect(sent!.url).toContain("/models/some-model:generateContent");
    expect(sent!.url).not.toContain("key-123");
    expect((sent!.init!.headers as Record<string, string>)["x-goog-api-key"]).toBe("key-123");
    expect(JSON.parse(String(sent!.init!.body)).contents[0].parts[1].inline_data.mime_type).toBe("image/png");
    expect((await new GeminiScanner("k", "m", answer(says({ ...CLEAN, sexual: true }))).scan(picture, SELF)).verdict).toBe("blocked");
    expect((await new GeminiScanner("k", "m", answer(says("```json\n" + JSON.stringify(CLEAN) + "\n```"))).scan(picture, SELF)).verdict).toBe("passed");
  });

  it("never passes a picture it couldn't check: out of quota, an unreadable answer or a refusal", async () => {
    const quota = await new GeminiScanner("k", "m", answer({ error: "quota" }, 429)).scan(picture, SELF);
    expect(quota).toMatchObject({ verdict: "review", automatic: false });
    expect(quota.reasons[0]).toMatch(/out of quota/);
    expect((await new GeminiScanner("k", "m", answer(says("I think it's fine"))).scan(picture, SELF)).verdict).toBe("review");
    expect((await new GeminiScanner("k", "m", answer(says({ faces: "one" }))).scan(picture, SELF)).verdict).toBe("review");
    expect((await new GeminiScanner("k", "m", answer({ promptFeedback: { blockReason: "SAFETY" } })).scan(picture, SELF)).verdict).toBe("blocked");
    const down = (async () => {
      throw new Error("network");
    }) as unknown as typeof fetch;
    expect((await new GeminiScanner("k", "m", down).scan(picture, SELF)).verdict).toBe("review");
    expect(await new OwnerReviewScanner().scan()).toMatchObject({ verdict: "review", automatic: false });
  });
});

describe("making an avatar", () => {
  it("needs a signed-in person and every confirmation before a job exists", async () => {
    const { app } = await setup(scannerThat(PASSED).scanner);
    expect((await app.raw.request("/forge")).status).toBe(401);
    expect((await app.raw.request("/forge", json({ name: "x", consent: SELF }))).status).toBe(401);
    for (const missing of ["rights", "adultOrFictional", "permission", "notPublicFigure"] as const) {
      expect((await app.request("/forge", json({ name: "x", consent: { ...SELF, [missing]: false } }))).status, missing).toBe(400);
    }
    expect((await app.request("/forge", json({ name: "", consent: SELF }))).status).toBe(400);
    // A key is not a person: it can look, but it can't stand behind the confirmations.
    const { secret } = (await (await app.request("/auth/keys", json({ name: "CI" }))).json()) as { secret: string };
    const bearer = { authorization: `Bearer ${secret}`, "content-type": "application/json" };
    expect((await app.raw.request("/forge", { headers: bearer })).status).toBe(200);
    expect((await app.raw.request("/forge", { method: "POST", body: JSON.stringify({ name: "x", consent: SELF }), headers: bearer })).status).toBe(403);
  });

  it("goes from picture to library: checked, marked, checked again, added", async () => {
    const { mkdtempSync, readFileSync, existsSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = mkdtempSync(join(tmpdir(), "avatars-"));
    const { scanner, seen } = scannerThat(PASSED);
    const { app, forge, create, upload, job } = await setup(scanner, dir);

    const made = await create();
    expect(made).toMatchObject({ status: "awaiting_image", name: "Mia Portrait", consent: SELF, createdByName: "Olive Owner" });
    expect(made.imageUrl).toBeUndefined();
    // Not a picture, too small, too big: refused before any check runs.
    expect((await upload(made.id, Buffer.from("not a picture"))).status).toBe(400);
    expect(await (await upload(made.id, png(100, 100))).json()).toMatchObject({ error: "image_too_small" });
    expect((await upload(made.id, png(9000, 9000))).status).toBe(400);
    expect(seen).toHaveLength(0);
    // Marking before there is a checked picture is refused.
    expect((await app.request(`/forge/${made.id}/rig`, json({ rig: RIG }, "PUT"))).status).toBe(409);

    const scanning = (await (await upload(made.id, png(800, 1000))).json()) as ForgeJob;
    expect(scanning.status).toBe("scanning");
    await forge.idle();
    expect(seen).toEqual([{ type: "png", width: 800, subject: "self" }]);
    const marking = await job(made.id);
    expect(marking).toMatchObject({ status: "marking", scan: PASSED });
    const image = await app.request(new URL(marking.imageUrl!).pathname);
    expect(image.headers.get("content-type")).toBe("image/png");
    expect((await app.raw.request(new URL(marking.imageUrl!).pathname)).status).toBe(401);

    // Marks that can't be a face, or that were made on a different picture, are explained.
    const swapped = await app.request(`/forge/${made.id}/rig`, json({ rig: { ...RIG, leftEye: RIG.rightEye, rightEye: RIG.leftEye } }, "PUT"));
    expect(swapped.status).toBe(400);
    expect(((await swapped.json()) as { problems: string[] }).problems[0]).toMatch(/left eye/);
    const wrongShape = await app.request(`/forge/${made.id}/rig`, json({ rig: { ...RIG, aspect: 1.5 } }, "PUT"));
    expect(((await wrongShape.json()) as { problems: string[] }).problems.join(" ")).toMatch(/different shape/);
    expect((await app.request(`/forge/${made.id}/accept`, json({}))).status).toBe(409);

    expect(((await (await app.request(`/forge/${made.id}/rig`, json({ rig: RIG }, "PUT"))).json()) as ForgeJob).status).toBe("ready");
    const accepted = await app.request(`/forge/${made.id}/accept`, json({}));
    expect(accepted.status).toBe(201);
    const { avatar } = (await accepted.json()) as { avatar: { file: string; kind: string; rig: PortraitRig; url: string; thumbnail: string; source: string } };
    expect(avatar).toMatchObject({ file: "Mia_Portrait.portrait.png", kind: "portrait", rig: RIG });
    expect(avatar.thumbnail).toBe(avatar.url);
    expect(avatar.source).toMatch(/Avatar Forge/);
    // In the library, served as a picture, with its consent record named in the notes.
    const listed = (await (await app.request("/avatars")).json()) as { file: string; kind: string }[];
    expect(listed).toMatchObject([{ file: "Mia_Portrait.portrait.png", kind: "portrait" }]);
    expect((await app.request(new URL(avatar.url).pathname)).headers.get("content-type")).toBe("image/png");
    expect(readFileSync(join(dir, "Mia_Portrait.portrait.png.json"), "utf8")).toContain(made.id);
    // The working copy is gone and the job is closed.
    expect((await app.request(`/forge/${made.id}/image`)).status).toBe(404);
    expect(await job(made.id)).toMatchObject({ status: "accepted", avatarFile: "Mia_Portrait.portrait.png" });
    expect((await app.request(`/forge/${made.id}`, { method: "DELETE" })).status).toBe(409);
    // A second avatar with the same name gets its own file.
    const again = await create();
    await upload(again.id, jpeg(800, 1000));
    await forge.idle();
    await app.request(`/forge/${again.id}/rig`, json({ rig: RIG }, "PUT"));
    const second = (await (await app.request(`/forge/${again.id}/accept`, json({}))).json()) as { avatar: { file: string } };
    expect(second.avatar.file).toBe("Mia_Portrait-2.portrait.jpg");
    expect(existsSync(join(dir, "Mia_Portrait.portrait.png"))).toBe(true);
  });

  it("deletes a picture that may not be used, and keeps the record of who confirmed what", async () => {
    const blocked: ForgeScan = { verdict: "blocked", reasons: ["The person in the picture appears to be under 18. Avatars can only be made of adults."], automatic: true };
    const { app, forge, create, upload, job } = await setup(scannerThat(blocked).scanner);
    const made = await create();
    await upload(made.id, png(800, 1000));
    await forge.idle();
    const after = await job(made.id);
    expect(after).toMatchObject({ status: "rejected", scan: blocked, consent: SELF });
    expect(after.imageUrl).toBeUndefined();
    expect((await app.request(`/forge/${made.id}/image`)).status).toBe(404);
    expect((await app.request(`/forge/${made.id}/rig`, json({ rig: RIG }, "PUT"))).status).toBe(409);
    expect((await upload(made.id, png(800, 1000))).status).toBe(409);
  });

  it("holds a doubtful picture until the owner, and only the owner, has looked at it", async () => {
    const doubtful: ForgeScan = { verdict: "review", reasons: ["The person in the picture may be under 18."], automatic: true };
    const { app, forge, create, upload, job } = await setup(scannerThat(doubtful).scanner);
    const member = { email: "mia@example.com", name: "Mia Member", password: "a long enough password" };
    await app.request("/auth/users", json(member));
    const miaCookie = cookieOf(await app.raw.request("/auth/login", { ...json(member), headers: { "content-type": "application/json", origin: TEST_ORIGIN } }));
    const asMia = (path: string, init: RequestInit = {}) =>
      app.raw.request(path, { ...init, headers: { ...(init.headers as object), cookie: miaCookie, origin: TEST_ORIGIN } });

    const one = ((await (await asMia("/forge", json({ name: "A friend", consent: { ...SELF, subject: "other_adult" } }))).json()) as ForgeJob).id;
    await asMia(`/forge/${one}/image`, { method: "PUT", body: new Uint8Array(png(800, 1000)) });
    await forge.idle();
    expect(await job(one)).toMatchObject({ status: "needs_review", createdByName: "Mia Member" });
    expect((await asMia(`/forge/${one}/rig`, json({ rig: RIG }, "PUT"))).status).toBe(409);
    expect((await asMia(`/forge/${one}/review`, json({ approve: true }))).status).toBe(403);
    const approved = (await (await app.request(`/forge/${one}/review`, json({ approve: true }))).json()) as ForgeJob;
    expect(approved.status).toBe("marking");
    expect(approved.reviewedBy).toMatch(/Olive Owner/);
    expect((await app.request(`/forge/${one}/review`, json({ approve: true }))).status).toBe(409);

    const two = (await create()).id;
    await upload(two, png(800, 1000));
    await forge.idle();
    expect(((await (await app.request(`/forge/${two}/review`, json({ approve: false }))).json()) as ForgeJob).status).toBe("rejected");
    expect((await app.request(`/forge/${two}/image`)).status).toBe(404);
  });

  it("lets its maker throw a job away at any step, even while the picture is being checked", async () => {
    let release: (s: ForgeScan) => void = () => undefined;
    const slow = scannerThat(() => new Promise<ForgeScan>((r) => (release = r)));
    const { app, forge, create, upload, job } = await setup(slow.scanner);
    const made = await create();
    await upload(made.id, png(800, 1000));
    expect((await app.request(`/forge/${made.id}`, { method: "DELETE" })).status).toBe(204);
    release(PASSED);
    await forge.idle();
    // The late answer doesn't bring it back, the picture is gone, and it is no longer listed.
    expect(await job(made.id)).toMatchObject({ status: "discarded", consent: SELF });
    expect((await app.request(`/forge/${made.id}/image`)).status).toBe(404);
    expect((await (await app.request("/forge")).json()) as ForgeJob[]).toHaveLength(0);
    expect((await app.request("/forge/forge_nope")).status).toBe(404);
  });

  it("gives an embed visitor a signed link to a portrait, with its marks", async () => {
    const { mkdtempSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = mkdtempSync(join(tmpdir(), "avatars-"));
    const { app, forge, create, upload } = await setup(scannerThat(PASSED).scanner, dir);
    const made = await create();
    await upload(made.id, png(800, 1000));
    await forge.idle();
    await app.request(`/forge/${made.id}/rig`, json({ rig: RIG }, "PUT"));
    const { avatar } = (await (await app.request(`/forge/${made.id}/accept`, json({}))).json()) as { avatar: { url: string; rig: PortraitRig } };

    const agent = (await (await app.request("/agents/demo-ava")).json()) as { draft: Record<string, unknown> };
    const { id: _id, ...draft } = agent.draft;
    const saved = await app.request("/agents/demo-ava/draft", json({ ...draft, avatar: { kind: "portrait", url: avatar.url, rig: avatar.rig } }, "PUT"));
    expect(saved.status).toBe(200);
    await app.request("/agents/demo-ava/publish", json({ note: "portrait" }));
    const key = (await (await app.request("/embed-keys", json({ agentId: "demo-ava" }))).json()) as { key: string };
    const info = (await (await app.raw.request(`/embed/info?key=${key.key}`)).json()) as { avatar: { kind: string; url: string; rig: PortraitRig } };
    expect(info.avatar).toMatchObject({ kind: "portrait", rig: RIG });
    const link = new URL(info.avatar.url);
    expect(link.searchParams.get("sig")).toBeTruthy();
    expect((await app.raw.request(link.pathname + link.search)).status).toBe(200);
    expect((await app.raw.request(link.pathname)).status).toBe(401);
  });
});

describe("forge jobs in the database", () => {
  it("keeps jobs across a restart, and sends an interrupted check to the owner", async () => {
    const db = new MemoryDatabase();
    const first = await signedIn((await openApp({ ...cfg, forgeScan: "off" }, db)).app);
    const made = (await (await first.request("/forge", json({ name: "Kept", consent: CHARACTER }))).json()) as ForgeJob;
    // With automatic checks off, every picture waits for the owner.
    await first.request(`/forge/${made.id}/image`, { method: "PUT", body: new Uint8Array(png(800, 1000)) });
    await new Promise((r) => setTimeout(r, 20));
    expect(((await (await first.request(`/forge/${made.id}`)).json()) as ForgeJob).status).toBe("needs_review");
    // A job caught mid-check by a restart.
    db.collection<Record<string, unknown>>("forge_jobs").put("forge_stuck", { ...made, id: "forge_stuck", status: "scanning" });

    const second = (await openApp({ ...cfg, forgeScan: "off" }, db)).app;
    const jobs = (await (await second.request("/forge", { headers: { cookie: first.cookie } })).json()) as ForgeJob[];
    expect(jobs.map((j) => [j.id, j.status]).sort()).toEqual([[made.id, "needs_review"], ["forge_stuck", "needs_review"]].sort());
    expect(jobs.find((j) => j.id === "forge_stuck")!.scan!.reasons[0]).toMatch(/interrupted/);
  });
});
