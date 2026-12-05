/**
 * Lets the avatar look towards the viewer while their camera is on.
 *
 * Uses the browser's built-in face detector where there is one (Chrome's Shape Detection API).
 * Everything happens on the viewer's device: a few times a second one frame is looked at for where
 * the face is, and nothing is stored or sent. Where the browser has no face detector, nothing
 * happens and the avatar keeps its usual gaze.
 */

interface DetectedFace {
  boundingBox: DOMRectReadOnly;
}
interface FaceDetectorLike {
  detect(image: HTMLVideoElement): Promise<DetectedFace[]>;
}
type FaceDetectorCtor = new (options?: { fastMode?: boolean; maxDetectedFaces?: number }) => FaceDetectorLike;

/** Where a face is in a camera picture, as a look target in [-1, 1] on each axis. */
export function lookTargetFor(box: { x: number; y: number; width: number; height: number }, frame: { width: number; height: number }) {
  if (!frame.width || !frame.height) return null;
  const cx = (box.x + box.width / 2) / frame.width;
  const cy = (box.y + box.height / 2) / frame.height;
  const clamp = (v: number) => Math.max(-1, Math.min(1, v));
  // The camera picture is not mirrored: a face on its left is on the avatar's right-hand side of
  // the screen, so x is flipped. Up in the picture is up for the avatar.
  return { x: clamp((0.5 - cx) * 2), y: clamp((0.5 - cy) * 2) };
}

export class FaceFollower {
  private timer: ReturnType<typeof setInterval> | null = null;
  private busy = false;

  private constructor(
    readonly track: MediaStreamTrack,
    private video: HTMLVideoElement,
    private detector: FaceDetectorLike,
    private onTarget: (t: { x: number; y: number } | null) => void,
  ) {}

  /** Starts following; returns null when this browser can't detect faces. */
  static start(track: MediaStreamTrack, onTarget: (t: { x: number; y: number } | null) => void): FaceFollower | null {
    const Ctor = (globalThis as { FaceDetector?: FaceDetectorCtor }).FaceDetector;
    if (!Ctor || typeof document === "undefined") return null;
    let detector: FaceDetectorLike;
    try {
      detector = new Ctor({ fastMode: true, maxDetectedFaces: 1 });
    } catch {
      return null;
    }
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.srcObject = new MediaStream([track]);
    void video.play().catch(() => undefined);
    const follower = new FaceFollower(track, video, detector, onTarget);
    follower.timer = setInterval(() => void follower.look(), 250);
    return follower;
  }

  private async look(): Promise<void> {
    if (this.busy || this.video.readyState < 2) return;
    this.busy = true;
    try {
      const [face] = await this.detector.detect(this.video);
      if (!this.timer) return; // stopped while detecting
      this.onTarget(face ? lookTargetFor(face.boundingBox, { width: this.video.videoWidth, height: this.video.videoHeight }) : null);
    } catch {
      // A frame that can't be read is skipped; the next one is tried.
    } finally {
      this.busy = false;
    }
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.video.srcObject = null;
  }
}
