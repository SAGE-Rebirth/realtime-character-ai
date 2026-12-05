import type { PortraitRig } from "@metaavatar/protocol";
import { checkPortraitRig } from "@metaavatar/protocol";
import { describe, expect, it } from "vitest";
import type { FaceState, Pose } from "../animation/motion";
import { BONES } from "../animation/motion";
import { practiceVisemes } from "../runtime";
import { portraitMotion, portraitShape } from "./portrait";

const rig: PortraitRig = {
  aspect: 0.8,
  leftEye: { x: 0.38, y: 0.4 },
  rightEye: { x: 0.62, y: 0.4 },
  mouthLeft: { x: 0.42, y: 0.62 },
  mouthRight: { x: 0.58, y: 0.62 },
  chin: { x: 0.5, y: 0.76 },
  eyeSize: 1,
  mouthOpen: 1,
};
const still = Object.fromEntries(BONES.map((b) => [b, [0, 0, 0]])) as unknown as Pose;
const face: FaceState = { blink: 0, emotion: "neutral", emotionWeight: 0, eyeYaw: 0, eyePitch: 0 };
const silent = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };

describe("portrait avatar", () => {
  it("measures the face from the five marks, in picture heights", () => {
    const s = portraitShape(rig);
    expect(s.s).toBeCloseTo(0.24 * 0.8);
    expect(s.right).toEqual({ x: 1, y: 0 });
    expect(s.down.x).toBeCloseTo(0);
    expect(s.down.y).toBeCloseTo(1);
    expect(s.mouth).toEqual({ x: 0.4, y: 0.62 });
    expect(s.halfMouth).toBeCloseTo(0.064);
    expect(s.jaw).toBeCloseTo(0.14);
    // The head tilts from below the chin, and the face's middle is between eyes and mouth.
    expect(s.pivot.y).toBeGreaterThan(0.76);
    expect(s.face.y).toBeCloseTo(0.51);
  });

  it("follows a tilted head: 'down the face' stays at right angles to the eye line", () => {
    const tilted = portraitShape({ ...rig, leftEye: { x: 0.38, y: 0.36 }, rightEye: { x: 0.62, y: 0.44 } });
    expect(tilted.right.x * tilted.down.x + tilted.right.y * tilted.down.y).toBeCloseTo(0);
    expect(tilted.down.y).toBeGreaterThan(0);
    expect(tilted.down.x).toBeLessThan(0);
  });

  it("opens the jaw for open vowels, spreads for 'ee', pulls in for 'oo', and stays shut in silence", () => {
    const m = (v: Partial<typeof silent>) => portraitMotion(still, face, { ...silent, ...v });
    expect(m({})).toMatchObject({ open: 0, wide: 0, yaw: 0, pitch: 0, roll: 0, blink: 0, smile: 0 });
    expect(m({ aa: 1 }).open).toBe(1);
    expect(m({ ou: 1 }).open).toBeLessThan(m({ aa: 1 }).open);
    expect(m({ ee: 1 }).wide).toBeGreaterThan(0.5);
    expect(m({ ou: 1 }).wide).toBeLessThan(-0.5);
  });

  it("shows gestures as head movement, within what a flat picture can take", () => {
    const nod = portraitMotion({ ...still, head: [0.2, 0, 0], neck: [0.05, 0, 0] }, face, silent);
    expect(nod.pitch).toBeCloseTo(0.25);
    const wild = portraitMotion({ ...still, head: [2, -2, 2] }, face, silent);
    expect([wild.pitch, wild.yaw, wild.roll]).toEqual([0.3, -0.35, 0.2]);
    // An arm gesture has nothing to move: the picture stays still rather than breaking.
    const wave = portraitMotion({ ...still, rightUpperArm: [0, 0, -1.5] }, face, silent);
    expect(wave).toMatchObject({ yaw: 0, pitch: 0, roll: 0 });
  });

  it("turns expressions into mouth corners and brows, scaled by how strong they are", () => {
    const feel = (emotion: FaceState["emotion"], emotionWeight = 1) => portraitMotion(still, { ...face, emotion, emotionWeight }, silent);
    expect(feel("happy").smile).toBe(1);
    expect(feel("happy", 0.5).smile).toBe(0.5);
    expect(feel("sad").smile).toBeLessThan(0);
    expect(feel("surprised").brow).toBe(1);
    expect(feel("angry").brow).toBeLessThan(0);
    expect(portraitMotion(still, { ...face, blink: 1 }, silent).blink).toBe(1);
  });

  it("practice speech opens and closes the mouth and never leaves the 0..1 range", () => {
    let opened = 0;
    let closed = 0;
    for (let t = 0; t < 4; t += 1 / 60) {
      const v = practiceVisemes(t);
      const all = [v.aa, v.ih, v.ou, v.ee, v.oh];
      expect(all.every((x) => x >= 0 && x <= 1)).toBe(true);
      if (Math.max(...all) > 0.8) opened++;
      if (Math.max(...all) < 0.05) closed++;
    }
    expect(opened).toBeGreaterThan(20);
    expect(closed).toBeGreaterThan(20);
  });
});

describe("checking the marks", () => {
  it("accepts a normal face and explains what is wrong with marks that can't be one", () => {
    expect(checkPortraitRig(rig)).toEqual([]);
    expect(checkPortraitRig({ ...rig, leftEye: rig.rightEye, rightEye: rig.leftEye })[0]).toMatch(/left eye/);
    expect(checkPortraitRig({ ...rig, leftEye: { x: 0.49, y: 0.4 }, rightEye: { x: 0.51, y: 0.4 } })[0]).toMatch(/too small/);
    expect(checkPortraitRig({ ...rig, mouthLeft: { x: 0.42, y: 0.42 }, mouthRight: { x: 0.58, y: 0.42 } }).join(" ")).toMatch(/too close to the eyes/);
    expect(checkPortraitRig({ ...rig, chin: { x: 0.5, y: 0.63 } }).join(" ")).toMatch(/chin mark is too close/);
    expect(checkPortraitRig({ ...rig, mouthLeft: rig.mouthRight, mouthRight: rig.mouthLeft }).join(" ")).toMatch(/left mouth corner/);
    expect(checkPortraitRig({ ...rig, mouthLeft: { x: 0.8, y: 0.62 }, mouthRight: { x: 0.95, y: 0.62 } }).join(" ")).toMatch(/one side/);
    // A head tilted in the picture is still a face.
    expect(checkPortraitRig({ ...rig, leftEye: { x: 0.38, y: 0.37 }, rightEye: { x: 0.62, y: 0.43 } })).toEqual([]);
  });
});
