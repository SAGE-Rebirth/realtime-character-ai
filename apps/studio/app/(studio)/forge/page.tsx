"use client";

/**
 * Avatar Forge: one picture of a face (a photo or a drawing) becomes a talking portrait avatar.
 * The steps: say whose face it is and confirm you may use it; the picture is checked; mark five
 * points on the face; try it on the stage; add it to your avatars.
 */
import type { AvatarRuntime } from "@metaavatar/avatar-runtime";
import { type AvatarRef, checkPortraitRig, type ForgeConsent, type ForgeJob, type ForgeSubject, type PortraitRig } from "@metaavatar/protocol";
import Link from "next/link";
import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "@/components/Auth";
import GesturePad from "@/components/GesturePad";
import Stage from "@/components/Stage";
import { btn, Field, Notice, PageHeader, Section, Slider, Tag, ui } from "@/components/ui";
import { useUndo } from "@/components/Undo";
import { api, ApiError, timeAgo } from "@/lib/api";
import s from "./forge.module.css";

const SUBJECTS: { id: ForgeSubject; label: string; help: string }[] = [
  { id: "self", label: "A photo of me", help: "You are the person in the picture." },
  { id: "other_adult", label: "A photo of another adult", help: "Someone else, who has agreed to this." },
  { id: "character", label: "A drawn or made-up character", help: "A drawing, a painting, a cartoon or a 3D render. Not a real person." },
];

/** What the person has to confirm, in the words that fit whose face it is. */
function confirmations(subject: ForgeSubject): [keyof Omit<ForgeConsent, "subject">, string][] {
  if (subject === "self") {
    return [
      ["rights", "I have the right to use this picture."],
      ["adultOrFictional", "I am 18 or older."],
      ["permission", "I agree to this picture being turned into an avatar that speaks with an AI voice."],
      ["notPublicFigure", "I understand the avatar will be labelled as AI wherever it appears."],
    ];
  }
  if (subject === "other_adult") {
    return [
      ["rights", "I have the right to use this picture."],
      ["adultOrFictional", "The person in the picture is 18 or older."],
      ["permission", "They have agreed to this picture being turned into an avatar that speaks with an AI voice."],
      ["notPublicFigure", "They are not a public figure, or I have their written permission."],
    ];
  }
  return [
    ["rights", "I made this picture, or I have the right to use it."],
    ["adultOrFictional", "It does not show a real person."],
    ["permission", "It is not a character someone else owns, or I have their permission to use it."],
    ["notPublicFigure", "It is not made to look like a real, recognisable person."],
  ];
}

/**
 * Redraws the chosen picture as a JPEG no larger than 1280 pixels on its longer side. That keeps
 * uploads small, and leaves out everything a camera hides in a photo file (where and when it was
 * taken, the device).
 */
async function prepare(file: File): Promise<{ blob: Blob; preview: string }> {
  let bitmap: ImageBitmap;
  try {
    // Decodes the file itself, which (unlike an <img>) also works while the tab is in the background.
    bitmap = await createImageBitmap(file);
  } catch {
    throw new ApiError(400, "bad_image");
  }
  try {
    if (Math.min(bitmap.width, bitmap.height) < 256) throw new ApiError(400, "image_too_small");
    const scale = Math.min(1, 1280 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new ApiError(400, "bad_image");
    // A see-through background would turn black in a JPEG.
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", 0.9));
    if (!blob) throw new ApiError(400, "bad_image");
    return { blob, preview: canvas.toDataURL("image/jpeg", 0.6) };
  } finally {
    bitmap.close();
  }
}

// --- Step 1: a new avatar ---------------------------------------------------------------------

function NewAvatar({ onCreated, onCancel }: { onCreated: (job: ForgeJob) => void; onCancel?: () => void }) {
  const [subject, setSubject] = useState<ForgeSubject>("self");
  const [name, setName] = useState("");
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [picture, setPicture] = useState<{ blob: Blob; preview: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const asks = confirmations(subject);
  const ready = name.trim() && picture && asks.every(([key]) => ticked.has(key));

  const choose = async (file: File | undefined) => {
    setError(null);
    setPicture(null);
    if (!file) return;
    try {
      setPicture(await prepare(file));
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready || !picture) return;
    setBusy(true);
    setError(null);
    let made: ForgeJob | null = null;
    try {
      made = await api.createForgeJob(name.trim(), { subject, rights: true, adultOrFictional: true, permission: true, notPublicFigure: true });
      onCreated(await api.uploadForgeImage(made.id, picture.blob));
    } catch (err) {
      // Don't leave an empty job behind when the picture was refused.
      if (made) await api.discardForgeJob(made.id).catch(() => undefined);
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <form className={s.form} onSubmit={submit}>
      {error && <Notice error>{error}</Notice>}
      <fieldset className={s.choices}>
        <legend className={ui.fieldLabel}>Whose face is it?</legend>
        {SUBJECTS.map((o) => (
          <label key={o.id} className={s.choice} data-on={subject === o.id}>
            <input
              type="radio"
              name="subject"
              checked={subject === o.id}
              onChange={() => {
                setSubject(o.id);
                setTicked(new Set());
              }}
            />
            <span>
              <strong>{o.label}</strong>
              <span className={ui.help}>{o.help}</span>
            </span>
          </label>
        ))}
      </fieldset>

      <Field label="Name for the avatar" htmlFor="forge-name">
        <input id="forge-name" className={ui.input} value={name} onChange={(e) => setName(e.target.value)} required maxLength={60} placeholder="For example: Priya, or Captain Fox" />
      </Field>

      <Field
        label="The picture"
        htmlFor="forge-file"
        help="One face, looking at the camera, mouth closed, well lit. JPEG or PNG. The face should fill a good part of the picture."
      >
        <input id="forge-file" type="file" accept="image/jpeg,image/png,image/webp" className={s.file} onChange={(e) => void choose(e.target.files?.[0])} />
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {picture && <img src={picture.preview} alt="The picture you chose" className={s.preview} />}
      </Field>

      <fieldset className={s.choices}>
        <legend className={ui.fieldLabel}>Please confirm</legend>
        {asks.map(([key, text]) => (
          <label key={key} className={s.check}>
            <input
              type="checkbox"
              checked={ticked.has(key)}
              onChange={(e) => setTicked((t) => {
                const next = new Set(t);
                if (e.target.checked) next.add(key);
                else next.delete(key);
                return next;
              })}
            />
            <span>{text}</span>
          </label>
        ))}
      </fieldset>

      <Notice>
        Before anything else is done with it, the picture is checked for nudity, violence and whether the person looks
        under 18. The check is made by Google's Gemini, so the picture is sent to Google for that. If the check can't run,
        the workspace owner looks at the picture instead. A picture that may not be used is deleted straight away. What you
        confirm above is kept as a record with your name.
      </Notice>

      <div className={s.actions}>
        <button type="submit" className={btn("primary")} disabled={!ready || busy}>
          {busy ? "Sending…" : "Check the picture"}
        </button>
        {onCancel && (
          <button type="button" className={btn("quiet")} onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}

// --- Step 3: marking the face -----------------------------------------------------------------

/** A mark's position: inside the picture, rounded to a hundredth of a percent. */
const place = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 1e4) / 1e4;

type MarkKey = "leftEye" | "rightEye" | "mouthLeft" | "mouthRight" | "chin";
const MARKS: { key: MarkKey; label: string; hint: string }[] = [
  { key: "leftEye", label: "1", hint: "Middle of the eye on the left of the picture" },
  { key: "rightEye", label: "2", hint: "Middle of the eye on the right of the picture" },
  { key: "mouthLeft", label: "3", hint: "Left corner of the mouth" },
  { key: "mouthRight", label: "4", hint: "Right corner of the mouth" },
  { key: "chin", label: "5", hint: "Bottom of the chin" },
];

/** A first guess, for a face in the middle of the picture. The person drags the marks into place. */
const guess = (aspect: number): PortraitRig => ({
  aspect,
  leftEye: { x: 0.4, y: 0.4 },
  rightEye: { x: 0.6, y: 0.4 },
  mouthLeft: { x: 0.43, y: 0.6 },
  mouthRight: { x: 0.57, y: 0.6 },
  chin: { x: 0.5, y: 0.72 },
  eyeSize: 1,
  mouthOpen: 1,
});

interface FoundFace {
  boundingBox: DOMRectReadOnly;
  landmarks?: { type: string; locations: { x: number; y: number }[] }[];
}

/** Uses the browser's own face finder, where it has one, to place the marks. Null when it can't. */
async function findFace(img: HTMLImageElement, aspect: number): Promise<PortraitRig | null> {
  const Detector = (window as { FaceDetector?: new (o?: object) => { detect(i: HTMLImageElement): Promise<FoundFace[]> } }).FaceDetector;
  if (!Detector) return null;
  try {
    const [face] = await new Detector({ maxDetectedFaces: 1 }).detect(img);
    if (!face) return null;
    const at = (p: { x: number; y: number }) => ({ x: p.x / img.naturalWidth, y: p.y / img.naturalHeight });
    const eyes = (face.landmarks ?? []).filter((l) => l.type === "eye").map((l) => at(l.locations[0]!)).sort((a, b) => a.x - b.x);
    const mouth = (face.landmarks ?? []).find((l) => l.type === "mouth");
    if (eyes.length < 2 || !mouth) return null;
    const m = at(mouth.locations[0]!);
    const half = (eyes[1]!.x - eyes[0]!.x) * 0.36;
    const box = face.boundingBox;
    return {
      ...guess(aspect),
      leftEye: eyes[0]!,
      rightEye: eyes[1]!,
      mouthLeft: { x: m.x - half, y: m.y },
      mouthRight: { x: m.x + half, y: m.y },
      chin: { x: m.x, y: Math.min(0.99, (box.y + box.height) / img.naturalHeight) },
    };
  } catch {
    return null;
  }
}

function Marker({ job, rig, onRig }: { job: ForgeJob; rig: PortraitRig | null; onRig: (rig: PortraitRig) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState<MarkKey | null>(null);
  const [found, setFound] = useState<"looking" | "found" | "manual">("looking");

  const loaded = async (img: HTMLImageElement) => {
    const aspect = img.naturalWidth / img.naturalHeight;
    if (rig) return setFound("manual");
    const auto = await findFace(img, aspect);
    onRig(auto ?? guess(aspect));
    setFound(auto ? "found" : "manual");
  };

  const move = (key: MarkKey, clientX: number, clientY: number) => {
    const r = box.current?.getBoundingClientRect();
    if (!r || !rig) return;
    onRig({ ...rig, [key]: { x: place((clientX - r.left) / r.width), y: place((clientY - r.top) / r.height) } });
  };
  const nudge = (key: MarkKey, dx: number, dy: number) => {
    if (!rig) return;
    onRig({ ...rig, [key]: { x: place(rig[key].x + dx), y: place(rig[key].y + dy) } });
  };

  return (
    <div className={s.marker}>
      <div
        ref={box}
        className={s.canvas}
        onPointerMove={(e) => dragging && move(dragging, e.clientX, e.clientY)}
        onPointerUp={() => setDragging(null)}
        onPointerLeave={() => setDragging(null)}
      >
        {/* The picture is on the API, which needs the sign-in cookie to hand it over. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={job.imageUrl} crossOrigin="use-credentials" alt="The picture being marked" className={s.picture} draggable={false} onLoad={(e) => void loaded(e.currentTarget)} />
        {rig &&
          MARKS.map((m) => (
            <button
              key={m.key}
              type="button"
              className={s.mark}
              data-kind={m.key.startsWith("mouth") ? "mouth" : m.key === "chin" ? "chin" : "eye"}
              style={{ left: `${rig[m.key].x * 100}%`, top: `${rig[m.key].y * 100}%` }}
              aria-label={`${m.hint}. Drag it, or use the arrow keys.`}
              title={m.hint}
              onPointerDown={(e) => {
                e.preventDefault();
                e.currentTarget.focus();
                setDragging(m.key);
              }}
              onKeyDown={(e) => {
                const step = e.shiftKey ? 0.02 : 0.004;
                const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
                if (!d) return;
                e.preventDefault();
                nudge(m.key, d[0]!, d[1]!);
              }}
            >
              {m.label}
            </button>
          ))}
      </div>
      <ol className={s.legend}>
        {MARKS.map((m) => (
          <li key={m.key}>{m.hint}</li>
        ))}
      </ol>
      <p className={ui.help}>
        {found === "found"
          ? "The marks were placed for you. Check each one and drag any that is off."
          : found === "manual"
            ? "Drag each numbered mark onto its place on the face. The preview on the right follows as you go."
            : "Loading the picture…"}
      </p>
    </div>
  );
}

// --- One avatar, at whatever step it is on ------------------------------------------------------

function Job({
  job,
  onChange,
  onClose,
  onDiscard,
}: {
  job: ForgeJob;
  onChange: (job: ForgeJob) => void;
  onClose: () => void;
  /** Throw this avatar away (the page hides it at once and offers Undo). */
  onDiscard: () => void;
}) {
  const { user } = useAuth();
  const [rig, setRig] = useState<PortraitRig | null>(job.rig ?? null);
  const [runtime, setRuntime] = useState<AvatarRuntime | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [details, setDetails] = useState<string[]>([]);
  const [check, setCheck] = useState<{ mouthOpens: boolean; restStaysStill: boolean } | null>(null);
  const [added, setAdded] = useState<string | null>(null);
  const marking = job.status === "marking" || job.status === "ready";
  const problems = useMemo(() => (rig ? checkPortraitRig(rig) : []), [rig]);
  const avatar: AvatarRef | null = marking && rig && job.imageUrl && problems.length === 0 ? { kind: "portrait", url: job.imageUrl, rig } : null;

  // A picture being checked: ask again until there is an answer.
  useEffect(() => {
    if (job.status !== "scanning") return;
    const t = setInterval(() => void api.forgeJob(job.id).then(onChange).catch(() => undefined), 1500);
    return () => clearInterval(t);
  }, [job.id, job.status, onChange]);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setDetails([]);
    try {
      await work();
    } catch (e) {
      setError((e as Error).message);
      setDetails(e instanceof ApiError ? e.problems : []);
    }
    setBusy(false);
  };

  const add = () =>
    run(async () => {
      if (!rig || !runtime) return;
      // The avatar must pass its own check on this screen before it goes in the library.
      const result = runtime.selfCheck();
      setCheck(result);
      if (!result || !result.mouthOpens || !result.restStaysStill) return;
      await api.saveForgeRig(job.id, rig);
      const done = await api.acceptForgeJob(job.id);
      setAdded(done.avatar.name);
      onChange(done.job);
    });

  const discard = onDiscard;

  const head = (
    <header className={s.jobHead}>
      <div>
        <h2 className={s.jobTitle}>{job.name}</h2>
        <p className={ui.help}>
          {SUBJECTS.find((o) => o.id === job.consent.subject)?.label} · started by {job.createdByName} {timeAgo(job.createdAt)}
        </p>
      </div>
      <button type="button" className={btn("quiet", true)} onClick={onClose}>
        Back to the list
      </button>
    </header>
  );

  if (job.status === "accepted") {
    return (
      <Section title="Added to your avatars">
        {head}
        <Notice>
          <strong>{added ?? job.name}</strong> is in your avatar library. To use it, open an agent, go to Appearance and pick it.
        </Notice>
        <div className={s.actions}>
          <Link href="/agents" className={btn("primary")}>
            Choose an agent
          </Link>
          <Link href="/avatars" className={btn()}>
            See it in Avatars
          </Link>
        </div>
      </Section>
    );
  }

  if (job.status === "scanning" || job.status === "awaiting_image") {
    return (
      <Section title="Checking the picture">
        {head}
        <p role="status">The picture is being checked. This usually takes a few seconds.</p>
        <div>
          <button type="button" className={btn("quiet")} onClick={discard}>
            Cancel and delete the picture
          </button>
        </div>
      </Section>
    );
  }

  if (job.status === "rejected") {
    return (
      <Section title="This picture can't be used">
        {head}
        <Notice error>
          {(job.scan?.reasons ?? []).join(" ") || "The picture was turned down at review."} The picture has been deleted.
        </Notice>
        <div>
          <button type="button" className={btn()} onClick={() => void run(async () => { await api.discardForgeJob(job.id); onClose(); })}>
            Remove from the list
          </button>
        </div>
      </Section>
    );
  }

  if (job.status === "needs_review") {
    const owner = user.role === "owner";
    return (
      <Section title="Waiting for a person to look">
        {head}
        {error && <Notice error>{error}</Notice>}
        <Notice>{(job.scan?.reasons ?? []).join(" ")}</Notice>
        {owner ? (
          <>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={job.imageUrl} alt={`The picture for ${job.name}`} className={s.review} />
            <p>
              Approve it only if it shows one adult's face (or a drawn character), with no nudity or violence, and you have
              no reason to doubt what {job.createdByName} confirmed. Your name is recorded with the decision.
            </p>
            <div className={s.actions}>
              <button type="button" className={btn("primary")} disabled={busy} onClick={() => void run(async () => onChange(await api.reviewForgeJob(job.id, true)))}>
                Approve this picture
              </button>
              <button type="button" className={btn("danger")} disabled={busy} onClick={() => void run(async () => onChange(await api.reviewForgeJob(job.id, false)))}>
                Reject and delete it
              </button>
            </div>
          </>
        ) : (
          <p>The workspace owner needs to look at this picture before it can be used. You'll find it here once they have.</p>
        )}
        <div>
          <button type="button" className={btn("quiet")} onClick={discard}>
            Withdraw it and delete the picture
          </button>
        </div>
      </Section>
    );
  }

  // marking / ready
  return (
    <div className={s.work}>
      <div className={s.side}>
        <Section title="Mark the face" help="Five marks tell the avatar where the eyes, the mouth and the chin are.">
          {head}
          {error && (
            <Notice error>
              {error}
              {details.map((d) => (
                <span key={d} className={s.line}>
                  {d}
                </span>
              ))}
            </Notice>
          )}
          <Marker job={job} rig={rig} onRig={setRig} />
          {problems.length > 0 && (
            <Notice error>
              {problems.map((p) => (
                <span key={p} className={s.line}>
                  {p}
                </span>
              ))}
            </Notice>
          )}
          {rig && (
            <>
              <Slider
                id="forge-eyes"
                label="Eye size (larger for big drawn eyes; watch a blink in the preview)"
                describe={(v) => `${Math.round(v * 100)}%`}
                min={0.5}
                max={2.5}
                step={0.05}
                value={rig.eyeSize}
                onChange={(eyeSize) => setRig({ ...rig, eyeSize })}
                ends={["Small", "Large"]}
              />
              <Slider
                id="forge-mouth"
                label="How far the mouth opens"
                describe={(v) => `${Math.round(v * 100)}%`}
                min={0.4}
                max={1.6}
                step={0.05}
                value={rig.mouthOpen}
                onChange={(mouthOpen) => setRig({ ...rig, mouthOpen })}
                ends={["A little", "Wide"]}
              />
            </>
          )}
        </Section>
        <Section title="Try it" help="See it talk and move before you keep it.">
          <div className={s.actions}>
            <button type="button" className={btn()} disabled={!runtime || !avatar} onClick={() => runtime?.previewSpeech(5)}>
              Make it talk
            </button>
          </div>
          <GesturePad runtime={avatar ? runtime : null} />
          <p className={ui.help}>
            A portrait has a face and no body, so gestures show as head movement: a nod nods, and a wave becomes a small tilt.
          </p>
        </Section>
        <Section title="Keep it">
          {check && (!check.mouthOpens || !check.restStaysStill) && (
            <Notice error>
              {!check.mouthOpens && "The mouth didn't open where the marks are. Check the two mouth marks. "}
              {!check.restStaysStill && "The edges of the picture moved. Check that the marks are on the face."}
            </Notice>
          )}
          <div className={s.actions}>
            <button type="button" className={btn("primary")} disabled={busy || !avatar || !runtime} onClick={() => void add()}>
              {busy ? "Adding…" : "Add to my avatars"}
            </button>
            <button type="button" className={btn("quiet")} onClick={discard}>
              Throw it away
            </button>
          </div>
        </Section>
      </div>
      <div className={s.stage}>
        {avatar ? (
          <Stage agentId={null} agentName={job.name} avatar={avatar} framing="portrait" variant="fill" onRuntime={setRuntime} />
        ) : (
          <p className={s.empty}>The preview appears here once the marks look like a face.</p>
        )}
      </div>
    </div>
  );
}

// --- The page ---------------------------------------------------------------------------------

const STATUS: Record<ForgeJob["status"], { text: string; tone: "default" | "live" | "warn" }> = {
  awaiting_image: { text: "No picture yet", tone: "default" },
  scanning: { text: "Being checked", tone: "default" },
  needs_review: { text: "Waiting for the owner", tone: "warn" },
  rejected: { text: "Can't be used", tone: "warn" },
  marking: { text: "Ready to mark", tone: "default" },
  ready: { text: "Ready to add", tone: "default" },
  accepted: { text: "In your avatars", tone: "live" },
  discarded: { text: "Thrown away", tone: "default" },
};

export default function ForgePage() {
  const [jobs, setJobs] = useState<ForgeJob[] | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const offerUndo = useUndo();

  const load = useCallback(() => {
    api
      .forgeJobs()
      .then(setJobs)
      .catch((e: Error) => setError(e.message));
  }, []);
  useEffect(() => {
    document.title = "Avatar Forge · MetaAvatar Studio";
    load();
  }, [load]);

  const update = useCallback((job: ForgeJob) => setJobs((list) => (list ?? []).map((j) => (j.id === job.id ? job : j))), []);
  const open = jobs?.find((j) => j.id === openId) ?? null;
  const shown = (jobs ?? []).filter((j) => !hidden.has(j.id));

  // Throwing an avatar away hides it at once; its picture is deleted a few seconds later unless undone.
  const discard = (job: ForgeJob) => {
    const show = () => setHidden((h) => new Set([...h].filter((id) => id !== job.id)));
    setHidden((h) => new Set(h).add(job.id));
    setOpenId(null);
    offerUndo({
      message: `"${job.name}" thrown away. Its picture will be deleted.`,
      undo: show,
      commit: async () => {
        await api.discardForgeJob(job.id);
        load();
      },
      onError: (e) => {
        show();
        setError(e.message);
      },
    });
  };

  return (
    <div className={s.page}>
      <PageHeader
        title="Avatar Forge"
        lead="Turn one picture of a face into an avatar that talks, blinks and moves its head. It takes about a minute, and works with photos and with drawn characters."
        actions={
          !open && !creating && shown.length > 0 ? (
            <button type="button" className={btn("primary")} onClick={() => setCreating(true)}>
              New avatar
            </button>
          ) : undefined
        }
      />
      {error && <Notice error>{error}</Notice>}

      {open ? (
        <Job
          key={open.id}
          job={open}
          onChange={update}
          onClose={() => {
            setOpenId(null);
            load();
          }}
          onDiscard={() => discard(open)}
        />
      ) : creating || (jobs && shown.length === 0) ? (
        <Section title="New avatar" help="Start with whose face it is. Real people's pictures need their agreement.">
          <NewAvatar
            onCreated={(job) => {
              setJobs((list) => [job, ...(list ?? [])]);
              setCreating(false);
              setOpenId(job.id);
            }}
            onCancel={shown.length > 0 ? () => setCreating(false) : undefined}
          />
        </Section>
      ) : (
        jobs && (
          <Section title="Your avatars in the making">
            <ul className={s.list}>
              {shown.map((j) => (
                <li key={j.id} className={s.item}>
                  <div className={s.itemMain}>
                    <strong>{j.name}</strong>
                    <span className={ui.help}>
                      {SUBJECTS.find((o) => o.id === j.consent.subject)?.label} · {j.createdByName} · {timeAgo(j.updatedAt)}
                    </span>
                  </div>
                  <Tag tone={STATUS[j.status].tone}>{STATUS[j.status].text}</Tag>
                  <button type="button" className={btn("default", true)} onClick={() => setOpenId(j.id)}>
                    Open
                  </button>
                </li>
              ))}
            </ul>
          </Section>
        )
      )}

      {!open && (
        <Section title="What you get, and what you don't">
          <ul className={s.notes}>
            <li>A portrait: the face in your picture, talking in time with the agent's voice, blinking, and moving its head.</li>
            <li>It runs in the visitor's browser, so it costs nothing per minute and works on phones.</li>
            <li>It is head and shoulders only. For a full body with arm gestures, use a 3D character from the Avatars page.</li>
            <li>The picture is only bent, never redrawn, so the avatar can't show a face other than the one in the picture.</li>
          </ul>
        </Section>
      )}
    </div>
  );
}
