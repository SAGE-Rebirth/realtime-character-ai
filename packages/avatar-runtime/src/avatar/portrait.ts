/**
 * Portrait avatar: one still picture of a face (a photo or a drawing) that talks, blinks and moves
 * its head. Made by the Avatar Forge from five marked points (PortraitRig): the eyes, the corners
 * of the mouth and the chin.
 *
 * How it works. The picture is drawn on a flat sheet in front of the camera. For every pixel on
 * screen, a small program (the fragment shader below) works out which pixel of the picture belongs
 * there right now:
 *   - Head movement: pixels near the middle of the face slide further than pixels near its edge,
 *     which reads as the head turning; a small rotation about the neck reads as a tilt.
 *   - Talking: everything below the line between the mouth corners moves down, most in the middle
 *     and not at all at the corners. Where that leaves a gap, the inside of a mouth is painted.
 *   - Blinking: a lid comes down over each eye, painted with skin taken from just under it.
 * Nothing is learned or generated; the picture is only bent. So it needs no GPU server, starts at
 * once, and can never show a face other than the one in the picture.
 *
 * It takes the same pose and face signals as the 3D avatars, so gestures and expressions chosen for
 * a reply still play, as head movement: a nod nods; a wave has no arm to wave and shows as a tilt.
 */
import type { PortraitRig } from "@metaavatar/protocol";
import * as THREE from "three";
import type { FaceState, Pose } from "../animation/motion";
import type { Visemes } from "../audio/visemes";
import { needsCredentials } from "./credentials";
import type { AvatarModel } from "./types";

type V2 = { x: number; y: number };

/** The face's measurements, in picture heights, that the shader needs. Pure, so it is testable. */
export function portraitShape(rig: PortraitRig) {
  const at = (p: V2): V2 => ({ x: p.x * rig.aspect, y: p.y });
  const [eyeL, eyeR, mouthL, mouthR, chin] = [rig.leftEye, rig.rightEye, rig.mouthLeft, rig.mouthRight, rig.chin].map(at) as [V2, V2, V2, V2, V2];
  const s = Math.hypot(eyeR.x - eyeL.x, eyeR.y - eyeL.y) || 1e-6;
  const right: V2 = { x: (eyeR.x - eyeL.x) / s, y: (eyeR.y - eyeL.y) / s };
  // Down the face: at right angles to the eye line, towards the chin.
  const down: V2 = { x: -right.y, y: right.x };
  const eyes: V2 = { x: (eyeL.x + eyeR.x) / 2, y: (eyeL.y + eyeR.y) / 2 };
  const mouth: V2 = { x: (mouthL.x + mouthR.x) / 2, y: (mouthL.y + mouthR.y) / 2 };
  const dot = (a: V2, b: V2) => a.x * b.x + a.y * b.y;
  const halfMouth = Math.max(Math.hypot(mouthR.x - mouthL.x, mouthR.y - mouthL.y) / 2, s * 0.1);
  const jaw = Math.max(dot({ x: chin.x - mouth.x, y: chin.y - mouth.y }, down), s * 0.25);
  return {
    eyeL,
    eyeR,
    mouth,
    right,
    down,
    /** Distance between the eyes: the unit every other size is measured in. */
    s,
    halfMouth,
    /** Mouth to chin. */
    jaw,
    /** Middle of the face: between the eyes and the mouth. */
    face: { x: (eyes.x + mouth.x) / 2, y: (eyes.y + mouth.y) / 2 },
    /** Where the head tilts from: a little below the chin. */
    pivot: { x: chin.x + down.x * s * 0.5, y: chin.y + down.y * s * 0.5 },
  };
}

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/** Turns the body pose and face state the motion system produces into what a portrait can show. */
export function portraitMotion(pose: Pose, face: FaceState, visemes: Visemes) {
  const sum = (axis: 0 | 1 | 2) => pose.head[axis] + pose.neck[axis] + 0.5 * pose.chest[axis] + 0.25 * pose.spine[axis];
  const w = face.emotionWeight;
  const smile = { happy: 1, relaxed: 0.45, sad: -0.6, angry: -0.35, surprised: 0, thinking: -0.1, neutral: 0 }[face.emotion] * w;
  const brow = { happy: 0.3, relaxed: 0.1, sad: 0.35, angry: -0.9, surprised: 1, thinking: 0.5, neutral: 0 }[face.emotion] * w;
  return {
    // A portrait can only turn a little before the trick shows.
    yaw: clamp(sum(1), -0.35, 0.35),
    pitch: clamp(sum(0), -0.3, 0.3),
    roll: clamp(sum(2), -0.2, 0.2),
    // The jaw follows the open vowels; the corners spread for "ee" and pull in for "oo".
    open: clamp(Math.max(visemes.aa, visemes.oh * 0.75, visemes.ih * 0.5, visemes.ee * 0.45, visemes.ou * 0.4), 0, 1),
    wide: clamp(visemes.ee * 0.7 + visemes.ih * 0.3 - visemes.ou * 0.9 - visemes.oh * 0.45, -1, 1),
    smile,
    brow,
    blink: clamp(face.blink, 0, 1),
  };
}

const VERTEX = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const FRAGMENT = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D uMap;
uniform float uAspect;
uniform vec2 uEyeL, uEyeR, uMouth, uRight, uDown, uFace, uPivot;
uniform float uS, uA, uJ, uEyeSize;
uniform float uOpen, uWide, uSmile, uBrow, uBlink, uYaw, uPitch, uRoll, uBreath;

// Brows: the strip above an eye slides up or down.
void moveBrow(inout vec2 S, vec2 eye) {
  vec2 e = S - eye;
  float ex = dot(e, uRight) / uS;
  float ey = dot(e, uDown) / uS;
  float hw = 0.24 * (0.6 + 0.4 * uEyeSize);
  float hh = 0.11 * uEyeSize;
  float zone = exp(-pow((ey + hh * 3.2) / (hh * 1.6), 2.0)) * (1.0 - smoothstep(hw * 1.3, hw * 2.2, abs(ex)));
  S += uDown * (uBrow * 0.06 * uS * zone);
}

// A closing eyelid. The lid is painted with skin taken from just under the eye, which is skin in
// almost every picture (what is above an eye is often a fringe, a hat or glasses). It comes down
// from the top of the eye, with a lash line along its edge.
vec3 closeEye(vec3 color, vec2 S, vec2 eye) {
  vec2 e = S - eye;
  float ex = dot(e, uRight) / uS;
  float ey = dot(e, uDown) / uS;
  // Never wider than half the gap between the eyes, so the two lids can't meet.
  float hw = min(0.24 * (0.6 + 0.4 * uEyeSize), 0.46);
  float hh = 0.11 * uEyeSize;
  float r = length(vec2(ex / hw, ey / hh));
  float inside = 1.0 - smoothstep(0.85, 1.15, r);
  if (inside <= 0.0 || uBlink <= 0.0) return color;
  float lidY = -hh * 1.15 + hh * 2.3 * uBlink;
  float lid = (1.0 - smoothstep(lidY - hh * 0.12, lidY + hh * 0.04, ey)) * inside;
  vec2 under = eye + uRight * (ex * uS) + uDown * ((hh * 1.3 + (hh - ey) * 0.3) * uS);
  vec3 skin = texture2D(uMap, clamp(vec2(under.x / uAspect, 1.0 - under.y), 0.0, 1.0)).rgb;
  color = mix(color, skin, lid);
  // The lash line follows the lid's edge and curves down a little at the corners.
  // (Held inside the eye when fully shut, so a closed eye still reads as an eye.)
  float edge = min(lidY, hh * 0.45) + hh * 0.18 * (ex / hw) * (ex / hw);
  float lash = (1.0 - smoothstep(0.0, hh * 0.14, abs(ey - edge))) * inside * smoothstep(0.15, 0.5, uBlink);
  return mix(color, color * 0.3, lash * 0.8);
}

void main() {
  // Picture coordinates: x to the right, y down, measured in picture heights.
  vec2 P = vec2(vUv.x * uAspect, 1.0 - vUv.y);

  // --- Head: breathing, tilt about the neck, and a turn (the middle of the face slides furthest).
  P.y += uBreath * 0.004 * (1.0 - P.y);
  float dist = length(P - uFace) / uS;
  float head = 1.0 - smoothstep(1.7, 3.3, dist);
  float near = exp(-dist * dist / (2.0 * 0.95 * 0.95));
  float ang = uRoll * head;
  vec2 rp = P - uPivot;
  vec2 Q = uPivot + vec2(rp.x * cos(ang) - rp.y * sin(ang), rp.x * sin(ang) + rp.y * cos(ang));
  Q += uRight * (uYaw * 0.5 * uS * near);
  Q -= uDown * (uPitch * 0.42 * uS * near);

  // --- Mouth, in its own frame: mx runs -1..1 between the corners, my runs down the face.
  vec2 m = Q - uMouth;
  float mx = dot(m, uRight) / uA;
  float my = dot(m, uDown) / uS;
  float nearMouth = exp(-my * my / (2.0 * 0.3 * 0.3)) * (1.0 - smoothstep(1.3, 2.3, abs(mx)));
  float sx = mx / (1.0 + uWide * 0.14 * nearMouth);
  float corner = smoothstep(0.35, 1.0, abs(mx)) * (1.0 - smoothstep(1.2, 2.1, abs(mx)));
  float sy = my + uSmile * 0.085 * corner * exp(-my * my / (2.0 * 0.22 * 0.22));

  float J = uJ / uS;
  float lens = pow(max(0.0, 1.0 - sx * sx), 0.8);
  float broad = 0.8 * exp(-(mx * mx) / (2.0 * 1.5 * 1.5));
  float gap = uOpen * 0.34;
  float drop = gap * mix(lens, broad, smoothstep(0.0, 0.55 * J, sy)) * (1.0 - smoothstep(J, J + 0.75, sy));
  float lift = gap * 0.12 * lens * exp(-sy * sy / (2.0 * 0.2 * 0.2));
  float srcY = sy > 0.0 ? sy - drop : sy + lift;
  // Between the lips: the lower lip has moved away and nothing in the picture belongs here.
  bool between = (sy > 0.0 && srcY < 0.0) || (sy <= 0.0 && srcY > 0.0);
  float gapTop = gap * 0.12 * lens;
  float gapSize = max(gapTop + gap * lens, 1e-4);
  float gapT = clamp((sy + gapTop) / gapSize, 0.0, 1.0);
  if (between) srcY = 0.0;

  vec2 S = uMouth + uRight * (sx * uA) + uDown * (srcY * uS);

  // --- Brows, then the picture itself, then the eyelids over it.
  moveBrow(S, uEyeL);
  moveBrow(S, uEyeR);
  vec3 color = texture2D(uMap, clamp(vec2(S.x / uAspect, 1.0 - S.y), 0.0, 1.0)).rgb;
  color = closeEye(color, S, uEyeL);
  color = closeEye(color, S, uEyeR);

  if (between) {
    // The inside of the mouth: dark at the back, upper teeth under the top lip, a hint of tongue.
    vec3 inside = mix(vec3(0.30, 0.09, 0.10), vec3(0.10, 0.02, 0.03), smoothstep(0.0, 0.7, gapT));
    float teeth = (1.0 - smoothstep(0.2, 0.36, gapT)) * (1.0 - smoothstep(0.5, 0.82, abs(sx))) * smoothstep(0.1, 0.3, uOpen);
    inside = mix(inside, vec3(0.90, 0.88, 0.84) * (0.72 + 0.28 * (1.0 - gapT)), teeth * 0.92);
    float tongue = smoothstep(0.55, 0.92, gapT) * (1.0 - smoothstep(0.35, 0.8, abs(sx)));
    inside = mix(inside, vec3(0.62, 0.27, 0.29), tongue * 0.65);
    // Soft where the gap meets each lip, so the edge doesn't look cut out.
    float edge = smoothstep(0.0, 0.1, gapT) * (1.0 - smoothstep(0.9, 1.0, gapT));
    color = mix(color * 0.6, inside, edge);
  }
  gl_FragColor = vec4(color, 1.0);
}`;

export class PortraitAvatar implements AvatarModel {
  readonly root: THREE.Mesh;
  /** Portraits have no height in the scene; this keeps the camera where it is for other avatars. */
  readonly eyeHeight = 1.55;
  private material: THREE.ShaderMaterial;
  private rig: PortraitRig;
  private faceUv = { x: 0.5, y: 0.4 };
  private time = 0;

  private constructor(
    readonly url: string,
    private texture: THREE.Texture,
    rig: PortraitRig,
    private camera: THREE.PerspectiveCamera,
  ) {
    const v2 = () => ({ value: new THREE.Vector2() });
    const f = (value = 0) => ({ value });
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      // The picture is shown as it is: no scene lighting, and always in front of the stage floor.
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
      uniforms: {
        uMap: { value: texture },
        uAspect: f(1),
        uEyeL: v2(),
        uEyeR: v2(),
        uMouth: v2(),
        uRight: v2(),
        uDown: v2(),
        uFace: v2(),
        uPivot: v2(),
        uS: f(0.1),
        uA: f(0.05),
        uJ: f(0.1),
        uEyeSize: f(1),
        uOpen: f(),
        uWide: f(),
        uSmile: f(),
        uBrow: f(),
        uBlink: f(),
        uYaw: f(),
        uPitch: f(),
        uRoll: f(),
        uBreath: f(),
      },
    });
    this.root = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.material);
    this.root.renderOrder = 10;
    this.root.frustumCulled = false;
    this.rig = rig;
    this.setRig(rig);
    this.place();
  }

  static async load(url: string, rig: PortraitRig, camera: THREE.PerspectiveCamera): Promise<PortraitAvatar> {
    const loader = new THREE.TextureLoader();
    // Pictures on our API need the sign-in cookie; a signed link (embeds) or another host does not.
    loader.setCrossOrigin(needsCredentials(url) ? "use-credentials" : "anonymous");
    const texture = await loader.loadAsync(url);
    // The picture's own colours go straight to the screen; the shader does no colour conversion.
    texture.colorSpace = THREE.NoColorSpace;
    texture.generateMipmaps = false;
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.wrapS = texture.wrapT = THREE.ClampToEdgeWrapping;
    return new PortraitAvatar(url, texture, rig, camera);
  }

  /** New marks for the same picture (while someone is adjusting them in the Forge). */
  setRig(rig: PortraitRig): void {
    this.rig = rig;
    const shape = portraitShape(rig);
    const u = this.material.uniforms;
    const set = (name: string, p: V2) => (u[name]!.value as THREE.Vector2).set(p.x, p.y);
    u.uAspect!.value = rig.aspect;
    set("uEyeL", shape.eyeL);
    set("uEyeR", shape.eyeR);
    set("uMouth", shape.mouth);
    set("uRight", shape.right);
    set("uDown", shape.down);
    set("uFace", shape.face);
    set("uPivot", shape.pivot);
    u.uS!.value = shape.s;
    u.uA!.value = shape.halfMouth;
    u.uJ!.value = shape.jaw;
    u.uEyeSize!.value = rig.eyeSize;
    this.faceUv = { x: shape.face.x / rig.aspect, y: shape.face.y };
  }

  applyPose(pose: Pose): void {
    this.pose = pose;
  }

  private pose: Pose | null = null;

  applyFace(face: FaceState, visemes: Visemes): void {
    if (!this.pose) return;
    const m = portraitMotion(this.pose, face, visemes);
    const u = this.material.uniforms;
    u.uYaw!.value = m.yaw;
    u.uPitch!.value = m.pitch;
    u.uRoll!.value = m.roll;
    u.uOpen!.value = m.open * this.rig.mouthOpen;
    u.uWide!.value = m.wide;
    u.uSmile!.value = m.smile;
    u.uBrow!.value = m.brow;
    u.uBlink!.value = m.blink;
  }

  /**
   * For the self-check: holds the picture perfectly still, with the mouth shut or wide open, until
   * the next applyFace() call.
   */
  holdStill(open: boolean): void {
    const u = this.material.uniforms;
    for (const name of ["uYaw", "uPitch", "uRoll", "uWide", "uSmile", "uBrow", "uBlink", "uBreath"]) u[name]!.value = 0;
    u.uOpen!.value = open ? 1 : 0;
    this.place();
  }

  /** Where a point of the picture is on screen, from -1 to 1 on each axis (x right, y up). */
  onScreen(point: { x: number; y: number }): { x: number; y: number } {
    this.root.updateMatrixWorld();
    const p = new THREE.Vector3(point.x - 0.5, 0.5 - point.y, 0).applyMatrix4(this.root.matrixWorld).project(this.camera);
    return { x: p.x, y: p.y };
  }

  /** The middle of the mouth, in picture coordinates (0..1 each way). */
  get mouthPoint(): { x: number; y: number } {
    return { x: (this.rig.mouthLeft.x + this.rig.mouthRight.x) / 2, y: (this.rig.mouthLeft.y + this.rig.mouthRight.y) / 2 };
  }

  update(dt: number): void {
    this.time += dt;
    this.material.uniforms.uBreath!.value = Math.sin(this.time * 1.3);
    this.place();
  }

  /**
   * Keeps the sheet in front of the camera, filling the view whatever its shape, with the face a
   * little above the middle. The sides (or top and bottom) are cropped rather than leaving gaps.
   */
  private place(): void {
    const cam = this.camera;
    const distance = 2;
    const viewH = 2 * distance * Math.tan(THREE.MathUtils.degToRad(cam.fov / 2));
    const viewW = viewH * (cam.aspect || 1);
    const h = Math.max(viewH, viewW / this.rig.aspect);
    const w = h * this.rig.aspect;
    const slideX = clamp((0.5 - this.faceUv.x) * w, -(w - viewW) / 2, (w - viewW) / 2);
    const slideY = clamp(0.06 * viewH - (0.5 - this.faceUv.y) * h, -(h - viewH) / 2, (h - viewH) / 2);
    cam.updateMatrixWorld();
    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion);
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(cam.quaternion);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(cam.quaternion);
    this.root.position
      .copy(cam.position)
      .addScaledVector(forward, distance)
      .addScaledVector(right, slideX)
      .addScaledVector(up, slideY);
    this.root.quaternion.copy(cam.quaternion);
    this.root.scale.set(w, h, 1);
  }

  dispose(): void {
    this.root.geometry.dispose();
    this.material.dispose();
    this.texture.dispose();
  }
}
