import type {
  FaceLandmarker,
  NormalizedLandmark,
  PoseLandmarker,
} from '@mediapipe/tasks-vision';

/**
 * Telemetri visual lokal (MediaPipe Tasks Vision, jalan di browser):
 * sampel frame video ~1 fps (maks 120 frame) memakai PoseLandmarker lite +
 * FaceLandmarker, lalu diringkas sebagai baris `[MM:SS]` per perubahan
 * postur/gestur. Semua kegagalan (WebGL tak didukung, model/WASM/CDN gagal,
 * timeout 20 dtk, abort) menghasilkan `''` agar analisis tidak pernah terblokir.
 */
const WASM_URL = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.4.0/wasm';
const POSE_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task';
const FACE_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';
const MAX_FRAMES = 120;
const TIMEOUT_MS = 20_000;
const MAX_CANVAS_WIDTH = 640;

// Indeks landmark pose BlazePose (33 titik).
const LM = {
  nose: 0,
  leftEar: 7,
  rightEar: 8,
  leftShoulder: 11,
  rightShoulder: 12,
  leftWrist: 15,
  rightWrist: 16,
  leftHip: 23,
  rightHip: 24,
  leftKnee: 25,
  rightKnee: 26,
  leftAnkle: 27,
  rightAnkle: 28,
} as const;
// Indeks landmark wajah FaceLandmarker (468+ titik).
const FACE = { noseTip: 1, forehead: 10, leftEye: 33, chin: 152, rightEye: 263 } as const;

type Pt = Pick<NormalizedLandmark, 'x' | 'y'>;

function formatTimestamp(sec: number): string {
  const total = Math.max(0, Math.floor(sec || 0));
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

function dist(a: Pt, b: Pt): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function mid(a: Pt, b: Pt): Pt {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

function visible(lm: NormalizedLandmark[], index: number, min: number): boolean {
  return (lm[index]?.visibility ?? 0) >= min;
}

interface FrameFlags {
  descriptor: string;
  hasPose: boolean;
  standing: boolean;
  sitting: boolean;
  namaste: boolean;
  fullBody: boolean;
  headDown: boolean | null;
}

/** Kepala menunduk: hidung jatuh jauh di bawah garis telinga/mata (baca skrip) vs pandangan depan. */
function isHeadDown(
  pose: NormalizedLandmark[] | undefined,
  face: NormalizedLandmark[] | undefined,
  shoulderWidth: number
): boolean | null {
  if (pose && visible(pose, LM.nose, 0.5) && visible(pose, LM.leftEar, 0.4) && visible(pose, LM.rightEar, 0.4)) {
    const earMid = mid(pose[LM.leftEar], pose[LM.rightEar]);
    if (pose[LM.nose].y - earMid.y > 0.3 * shoulderWidth) return true;
  }
  if (face && face.length > FACE.rightEye) {
    const faceHeight = face[FACE.chin].y - face[FACE.forehead].y;
    const eyeMid = mid(face[FACE.leftEye], face[FACE.rightEye]);
    if (faceHeight > 0.01 && (face[FACE.noseTip].y - eyeMid.y) / faceHeight > 0.38) return true;
    return false;
  }
  if (pose && visible(pose, LM.nose, 0.5) && visible(pose, LM.leftEar, 0.4) && visible(pose, LM.rightEar, 0.4)) {
    return false;
  }
  return null;
}

function classifyFrame(
  pose: NormalizedLandmark[] | undefined,
  face: NormalizedLandmark[] | undefined
): FrameFlags {
  const headDown = isHeadDown(pose, face, pose ? Math.max(dist(pose[LM.leftShoulder], pose[LM.rightShoulder]), 0.05) : 0.1);
  const pitchToken = headDown === null ? null : headDown ? 'kepala-menunduk' : 'pandangan-depan';
  if (!pose) {
    return {
      descriptor: ['tubuh-tidak-terdeteksi', pitchToken].filter(Boolean).join('; '),
      hasPose: false,
      standing: false,
      sitting: false,
      namaste: false,
      fullBody: false,
      headDown,
    };
  }

  const shoulderWidth = Math.max(dist(pose[LM.leftShoulder], pose[LM.rightShoulder]), 0.01);
  const shoulderMid = mid(pose[LM.leftShoulder], pose[LM.rightShoulder]);
  const hipMid = mid(pose[LM.leftHip], pose[LM.rightHip]);

  // Berdiri: paha nyaris vertical (knee jauh di bawah hip); duduk: paha nyaris horizontal.
  let standing = false;
  let sitting = false;
  for (const side of [
    { hip: LM.leftHip, knee: LM.leftKnee, ankle: LM.leftAnkle },
    { hip: LM.rightHip, knee: LM.rightKnee, ankle: LM.rightAnkle },
  ]) {
    if (![side.hip, side.knee, side.ankle].every((i) => visible(pose, i, 0.5))) continue;
    const thighLen = Math.max(dist(pose[side.hip], pose[side.knee]), 1e-6);
    const thighVerticalRatio = Math.abs(pose[side.knee].y - pose[side.hip].y) / thighLen;
    if (thighVerticalRatio > 0.65) standing = true;
    else if (thighVerticalRatio < 0.45) sitting = true;
  }
  const postureToken = standing
    ? 'berdiri'
    : sitting
      ? 'duduk'
      : 'postur-tidak-jelas';

  const fullBody = [LM.nose, LM.leftShoulder, LM.rightShoulder, LM.leftHip, LM.rightHip, LM.leftKnee, LM.rightKnee, LM.leftAnkle, LM.rightAnkle].every(
    (i) => visible(pose, i, 0.5)
  );

  // Namaste: kedua pergelangan rapat di depan dada (titik tengah bahu -> pinggul, 25%).
  let namaste = false;
  if (visible(pose, LM.leftWrist, 0.5) && visible(pose, LM.rightWrist, 0.5)) {
    const chest = { x: shoulderMid.x + (hipMid.x - shoulderMid.x) * 0.25, y: shoulderMid.y + (hipMid.y - shoulderMid.y) * 0.25 };
    const wristMid = mid(pose[LM.leftWrist], pose[LM.rightWrist]);
    namaste =
      dist(pose[LM.leftWrist], pose[LM.rightWrist]) < 0.45 * shoulderWidth &&
      dist(wristMid, chest) < 0.6 * shoulderWidth;
  }

  return {
    descriptor: [postureToken, fullBody ? 'tubuh-penuh' : 'tubuh-sebagian', namaste ? 'tangan-bersatu-di-dada' : null, pitchToken]
      .filter(Boolean)
      .join('; '),
    hasPose: true,
    standing,
    sitting,
    namaste,
    fullBody,
    headDown,
  };
}

function waitForSeek(video: HTMLVideoElement, t: number, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve(false);
      return;
    }
    let done = false;
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('error', onFail);
      signal.removeEventListener('abort', onFail);
      resolve(ok);
    };
    const onSeeked = () => finish(true);
    const onFail = () => finish(false);
    const timer = window.setTimeout(() => finish(false), 3000);
    video.addEventListener('seeked', onSeeked, { once: true });
    video.addEventListener('error', onFail, { once: true });
    signal.addEventListener('abort', onFail, { once: true });
    try {
      video.currentTime = t;
    } catch {
      finish(false);
    }
  });
}

function waitForLoadedMetadata(video: HTMLVideoElement, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve(false);
      return;
    }
    let done = false;
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      video.removeEventListener('loadedmetadata', onOk);
      video.removeEventListener('error', onFail);
      signal.removeEventListener('abort', onFail);
      resolve(ok);
    };
    const onOk = () => finish(true);
    const onFail = () => finish(false);
    const timer = window.setTimeout(() => finish(false), 10_000);
    video.addEventListener('loadedmetadata', onOk, { once: true });
    video.addEventListener('error', onFail, { once: true });
    signal.addEventListener('abort', onFail, { once: true });
  });
}

async function extractInner(file: File, durationSec: number, signal: AbortSignal): Promise<string> {
  const { FilesetResolver, PoseLandmarker, FaceLandmarker } = await import('@mediapipe/tasks-vision');
  if (signal.aborted) return '';
  const vision = await FilesetResolver.forVisionTasks(WASM_URL);
  if (signal.aborted) return '';
  const delegate = document.createElement('canvas').getContext('webgl2') ? 'GPU' : 'CPU';
  const poseLandmarker = await PoseLandmarker.createFromOptions(vision, {
    runningMode: 'IMAGE',
    numPoses: 1,
    minPoseDetectionConfidence: 0.5,
    baseOptions: { modelAssetPath: POSE_MODEL_URL, delegate },
  });

  let faceLandmarker: FaceLandmarker | undefined;
  try {
    faceLandmarker = await FaceLandmarker.createFromOptions(vision, {
      runningMode: 'IMAGE',
      numFaces: 1,
      minFaceDetectionConfidence: 0.5,
      baseOptions: { modelAssetPath: FACE_MODEL_URL, delegate },
    });
  } catch {
    faceLandmarker = undefined; // pose-only tetap berguna bila wajah gagal dimuat
  }

  const url = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  try {
    if (signal.aborted) return '';
    video.src = url;
    if (!(await waitForLoadedMetadata(video, signal))) return '';
    const mediaDuration =
      Number.isFinite(video.duration) && video.duration > 0 ? Math.min(durationSec, video.duration) : durationSec;
    if (!video.videoWidth || !video.videoHeight) return '';

    const canvas = document.createElement('canvas');
    const scale = Math.min(1, MAX_CANVAS_WIDTH / video.videoWidth);
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return '';

    const lines: string[] = [];
    let prevDescriptor = '';
    let sampled = 0;
    let poseFrames = 0;
    let standingFrames = 0;
    let sittingFrames = 0;
    let namasteFrames = 0;
    let fullBodyFrames = 0;
    let headDownMeasured = 0;
    let headDownFrames = 0;

    const step = Math.max(1, mediaDuration / MAX_FRAMES);
    for (let t = 0; t < mediaDuration && sampled < MAX_FRAMES; t += step) {
      if (signal.aborted) return '';
      sampled++;
      if (!(await waitForSeek(video, t, signal))) continue;
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      let poseLm: NormalizedLandmark[] | undefined;
      let faceLm: NormalizedLandmark[] | undefined;
      try {
        poseLm = poseLandmarker.detect(canvas).landmarks?.[0];
      } catch {
        poseLm = undefined;
      }
      try {
        faceLm = faceLandmarker?.detect(canvas).faceLandmarks?.[0];
      } catch {
        faceLm = undefined;
      }
      const flags = classifyFrame(poseLm, faceLm);
      if (flags.hasPose) {
        poseFrames++;
        if (flags.standing) standingFrames++;
        if (flags.sitting) sittingFrames++;
        if (flags.namaste) namasteFrames++;
        if (flags.fullBody) fullBodyFrames++;
      }
      if (flags.headDown !== null) {
        headDownMeasured++;
        if (flags.headDown) headDownFrames++;
      }
      if (flags.descriptor && flags.descriptor !== prevDescriptor) {
        lines.push(`[${formatTimestamp(t)}] ${flags.descriptor}`);
        prevDescriptor = flags.descriptor;
      }
    }

    if (poseFrames === 0) return '';
    const pct = (n: number) => `${Math.round((n / poseFrames) * 100)}%`;
    lines.push(
      `Ringkasan (${poseFrames}/${sampled} frame pose terdeteksi): berdiri ${standingFrames} (${pct(standingFrames)}), duduk ${sittingFrames} (${pct(sittingFrames)}), tubuh-penuh ${fullBodyFrames} (${pct(fullBodyFrames)}), tangan-bersatu-di-dada ${namasteFrames} frame` +
        (headDownMeasured > 0
          ? `, kepala-menunduk ${headDownFrames}/${headDownMeasured} frame terukur (${Math.round((headDownFrames / headDownMeasured) * 100)}%)`
          : '') +
        '.'
    );
    return lines.join('\n');
  } finally {
    poseLandmarker.close();
    faceLandmarker?.close();
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  }
}

/**
 * Ekstrak telemetri pose/wajah video secara lokal. Selalu resolve (`''` bila
 * gagal/tidak didukung/timeout/abort) — jangan pernah throw ke pemanggil.
 */
export async function extractVideoVisionTelemetry(
  file: File,
  durationSec: number,
  signal?: AbortSignal
): Promise<string> {
  if (!file || !Number.isFinite(durationSec) || durationSec <= 0) return '';
  if (typeof document === 'undefined' || signal?.aborted) return '';
  try {
    const probe = document.createElement('canvas');
    if (!probe.getContext('webgl2') && !probe.getContext('webgl')) return '';
  } catch {
    return '';
  }

  const controller = new AbortController();
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  const timer = window.setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const timedOut = new Promise<string>((resolve) => {
      if (controller.signal.aborted) resolve('');
      else controller.signal.addEventListener('abort', () => resolve(''), { once: true });
    });
    return await Promise.race([extractInner(file, durationSec, controller.signal), timedOut]);
  } catch {
    return '';
  } finally {
    window.clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}
