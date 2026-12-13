const MAX_BROWSER_FILTER_BYTES = 25 * 1024 * 1024; // 25 MB batas aman RAM browser
const FILTER_TIMEOUT_MS = 10_000; // 10 detik batas aman agar tidak memblokir evaluasi

export interface VocalFilterChainNodes {
  context: AudioContext;
  source: MediaStreamAudioSourceNode;
  destination: MediaStreamAudioDestinationNode;
  cleanup: () => void;
}

/**
 * Menyambungkan rantai filter vokal manusia ke AudioContext (BaseAudioContext):
 * High-Pass 100 Hz -> Peaking EQ Boost 2.5 kHz (+4 dB) -> Low-Pass 8 kHz
 * -> DynamicsCompressor -> Makeup Gain (normalisasi suara pelan/jauh)
 */
function connectVocalFilterChain(
  ctx: BaseAudioContext,
  input: AudioNode,
  output: AudioNode
): void {
  // High-pass landai ~100 Hz: buang gemuruh AC/angin tanpa memotong nada dasar vokal.
  const highPass = ctx.createBiquadFilter();
  highPass.type = 'highpass';
  highPass.frequency.value = 100;
  highPass.Q.value = 0.707;

  // Presence boost 2.5 kHz: pertajam konsonan (s, t, k) agar kata tidak kabur.
  const vocalBoost = ctx.createBiquadFilter();
  vocalBoost.type = 'peaking';
  vocalBoost.frequency.value = 2500; // Rentang percakapan jarak dekat 1.5 kHz - 3.5 kHz
  vocalBoost.Q.value = 0.9;
  vocalBoost.gain.value = 4;

  // Low-pass 8 kHz: buang desis/bising di atas pita vokal tanpa meredam konsonan.
  const lowPass = ctx.createBiquadFilter();
  lowPass.type = 'lowpass';
  lowPass.frequency.value = 8000;
  lowPass.Q.value = 0.707;

  // Kompresor: rapatkan dinamika agar suara nasabah pelan/jauh ikut terangkat.
  const compressor = ctx.createDynamicsCompressor();
  compressor.threshold.value = -30;
  compressor.knee.value = 12;
  compressor.ratio.value = 4;
  compressor.attack.value = 0.003;
  compressor.release.value = 0.15;

  // Makeup gain: normalisasi level setelah kompresi supaya vokal lebih jelas.
  const makeupGain = ctx.createGain();
  makeupGain.gain.value = 1.4;

  input.connect(highPass);
  highPass.connect(vocalBoost);
  vocalBoost.connect(lowPass);
  lowPass.connect(compressor);
  compressor.connect(makeupGain);
  makeupGain.connect(output);
}

/**
 * Filter vokal real-time untuk fitur Rekam Layar / Tab Browser.
 * Jika gagal atau tidak ada track audio, mengembalikan stream asli.
 */
export function createFilteredRecordingStream(rawStream: MediaStream): {
  stream: MediaStream;
  cleanup: () => void;
} {
  const audioTracks = rawStream.getAudioTracks();
  const videoTracks = rawStream.getVideoTracks();

  if (audioTracks.length === 0 || typeof AudioContext === 'undefined') {
    return { stream: rawStream, cleanup: () => {} };
  }

  try {
    const audioCtx = new AudioContext();
    const audioOnlyStream = new MediaStream(audioTracks);
    const source = audioCtx.createMediaStreamSource(audioOnlyStream);
    const destination = audioCtx.createMediaStreamDestination();

    connectVocalFilterChain(audioCtx, source, destination);

    const combinedStream = new MediaStream([
      ...videoTracks,
      ...destination.stream.getAudioTracks(),
    ]);

    return {
      stream: combinedStream,
      cleanup: () => {
        try {
          source.disconnect();
          destination.disconnect();
          void audioCtx.close();
        } catch {
          // abaikan error cleanup
        }
      },
    };
  } catch {
    return { stream: rawStream, cleanup: () => {} };
  }
}

/**
 * Pre-processing audio video di browser menggunakan OfflineAudioContext + Web Audio API.
 * Jika ukuran >= 100 MB, browser tidak mendukung, gagal remux, atau memakan waktu > 10 detik,
 * otomatis mengembalikan file video asli tanpa memblokir evaluasi.
 */
export async function preprocessVideoVocalFilter(
  file: File,
  onStatus: (status: string) => void,
  signal?: AbortSignal,
  durationSeconds?: number | null
): Promise<File> {
  if (
    (durationSeconds !== null && durationSeconds !== undefined && durationSeconds > 10) ||
    file.size >= MAX_BROWSER_FILTER_BYTES ||
    typeof AudioContext === 'undefined' ||
    typeof OfflineAudioContext === 'undefined' ||
    typeof MediaRecorder === 'undefined'
  ) {
    return file;
  }

  onStatus('Menyaring suara latar & adzan...');

  const timeoutPromise = new Promise<File>((resolve) => {
    const timer = window.setTimeout(() => resolve(file), FILTER_TIMEOUT_MS);
    signal?.addEventListener(
      'abort',
      () => {
        window.clearTimeout(timer);
        resolve(file);
      },
      { once: true }
    );
  });

  const processPromise = (async (): Promise<File> => {
    let audioCtx: AudioContext | null = null;
    let objectUrl: string | null = null;
    let videoEl: HTMLVideoElement | null = null;

    try {
      const arrayBuffer = await file.arrayBuffer();
      if (signal?.aborted) return file;

      audioCtx = new AudioContext();
      const decoded = await audioCtx.decodeAudioData(arrayBuffer);
      if (signal?.aborted || decoded.length === 0) return file;

      // Jalankan OfflineAudioContext dengan rantai filter vokal manusia
      const offlineCtx = new OfflineAudioContext(
        decoded.numberOfChannels,
        decoded.length,
        decoded.sampleRate
      );
      const bufferSource = offlineCtx.createBufferSource();
      bufferSource.buffer = decoded;
      connectVocalFilterChain(offlineCtx, bufferSource, offlineCtx.destination);
      bufferSource.start(0);

      const renderedBuffer = await offlineCtx.startRendering();
      if (signal?.aborted) return file;

      // Jika durasi video > 8 detik, remux real-time akan melewati batas 10 detik:
      // langsung lewati tahap remux dan andalkan prompt AI Fokus Vokal + Lip-Sync.
      if (renderedBuffer.duration > 8) {
        return file;
      }

      // Untuk video singkat <= 8 detik, remux cepat video + audio hasil filter
      objectUrl = URL.createObjectURL(file);
      videoEl = document.createElement('video');
      videoEl.src = objectUrl;
      videoEl.muted = true;
      videoEl.playsInline = true;

      await new Promise<void>((resolve, reject) => {
        if (!videoEl) return reject(new Error('No video'));
        videoEl.onloadedmetadata = () => resolve();
        videoEl.onerror = () => reject(new Error('Video load failed'));
      });

      const captureFn =
        (videoEl as HTMLVideoElement & { captureStream?: () => MediaStream }).captureStream ||
        (videoEl as HTMLVideoElement & { mozCaptureStream?: () => MediaStream }).mozCaptureStream;
      if (!captureFn) return file;

      const videoStream = captureFn.call(videoEl);
      const videoTracks = videoStream.getVideoTracks();
      if (videoTracks.length === 0) return file;

      const playSource = audioCtx.createBufferSource();
      playSource.buffer = renderedBuffer;
      const dest = audioCtx.createMediaStreamDestination();
      playSource.connect(dest);

      const mergedStream = new MediaStream([
        ...videoTracks,
        ...dest.stream.getAudioTracks(),
      ]);

      const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp8,opus')
        ? 'video/webm;codecs=vp8,opus'
        : 'video/webm';
      const recorder = new MediaRecorder(mergedStream, {
        mimeType,
        videoBitsPerSecond: 1_000_000,
      });
      const chunks: BlobPart[] = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunks.push(ev.data);
      };

      const doneBlob = new Promise<Blob>((resolve) => {
        recorder.onstop = () => resolve(new Blob(chunks, { type: mimeType }));
      });

      recorder.start(250);
      playSource.start(0);
      await videoEl.play();

      await new Promise<void>((resolve) => {
        if (!videoEl) return resolve();
        videoEl.onended = () => resolve();
      });

      if (recorder.state !== 'inactive') recorder.stop();
      const filteredBlob = await doneBlob;
      if (filteredBlob.size === 0 || signal?.aborted) return file;

      const cleanName = file.name.replace(/\.[^.]+$/, '') + '-jernih.webm';
      return new File([filteredBlob], cleanName, { type: mimeType });
    } catch {
      return file;
    } finally {
      try {
        videoEl?.pause();
        if (objectUrl) URL.revokeObjectURL(objectUrl);
        if (audioCtx) void audioCtx.close();
      } catch {
        // abaikan error cleanup
      }
    }
  })();

  return Promise.race([processPromise, timeoutPromise]);
}

const AUDIO_EXTRACT_SAMPLE_RATE = 24000; // 24 kHz mono WAV: lebih jernih untuk konsonan/angka dibanding 16 kHz, tetap kecil untuk speech-to-text.

function encodeWav16MonoPcm(samples: Float32Array, sampleRate: number): Blob {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const writeStr = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i] || 0));
    view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

/** Dekode track audio file video sekali agar pemotongan multi-chunk tidak membaca/mendekode ulang video penuh. */
export async function decodeVideoAudioBuffer(file: File): Promise<AudioBuffer> {
  if (typeof OfflineAudioContext === 'undefined') {
    throw new Error('Web Audio API (OfflineAudioContext) tidak tersedia untuk ekstraksi audio.');
  }
  let decodeCtx: AudioContext | null = null;
  try {
    decodeCtx = typeof AudioContext !== 'undefined' ? new AudioContext() : null;
    const decoder: BaseAudioContext =
      decodeCtx ?? new OfflineAudioContext(1, 1, AUDIO_EXTRACT_SAMPLE_RATE);
    const decoded = await decoder.decodeAudioData(await file.arrayBuffer());
    if (!decoded || decoded.length === 0) {
      throw new Error('File tidak memiliki track audio yang dapat didekode.');
    }
    return decoded;
  } finally {
    try {
      void decodeCtx?.close();
    } catch {
      // abaikan error cleanup
    }
  }
}

/**
 * Ekstrak audio murni dari file video (atau AudioBuffer terdekode) sebagai WAV mono 24000 Hz
 * (OfflineAudioContext melakukan downmix + resample). Tanpa `rangeSec` seluruh audio; dengan
 * `{ start, end }` (detik, timeline video asli) hanya irisan itu untuk targeted
 * re-check. Selalu menjalankan rantai kejernihan bicara offline: High-Pass 85 Hz
 * -> Peaking EQ +4 dB @ 3000 Hz (Q 1.2) -> DynamicsCompressor -> normalisasi puncak.
 */
export async function extractAudioBlobFromVideo(
  source: File | AudioBuffer,
  rangeSec?: { start: number; end: number }
): Promise<Blob> {
  if (typeof OfflineAudioContext === 'undefined') {
    throw new Error('Web Audio API (OfflineAudioContext) tidak tersedia untuk ekstraksi audio.');
  }
  if (rangeSec && (!Number.isFinite(rangeSec.start) || !Number.isFinite(rangeSec.end))) {
    throw new Error('rangeSec tidak valid: start dan end harus angka berhingga (detik).');
  }

  const decoded = source instanceof File ? await decodeVideoAudioBuffer(source) : source;
  if (!decoded || decoded.length === 0) {
    throw new Error('File tidak memiliki track audio yang dapat didekode.');
  }

  const startSec = rangeSec ? Math.max(0, rangeSec.start) : 0;
  const endSec = rangeSec ? Math.min(decoded.duration, rangeSec.end) : decoded.duration;
  if (!(endSec > startSec)) {
    throw new Error(
      `Rentang audio tidak valid: [${startSec}, ${endSec}] di luar durasi audio ${decoded.duration} detik.`
    );
  }

  const frameCount = Math.max(1, Math.ceil((endSec - startSec) * AUDIO_EXTRACT_SAMPLE_RATE));
  const offlineCtx = new OfflineAudioContext(1, frameCount, AUDIO_EXTRACT_SAMPLE_RATE);
  const audioSource = offlineCtx.createBufferSource();
  audioSource.buffer = decoded;

  // Rantai kejernihan bicara otomatis (OfflineAudioContext, khusus ekstraksi WAV):
  // High-Pass 85 Hz buang hum AC/ruangan; Peaking +4 dB @ 3000 Hz (Q 1.2) pertajam konsonan.
  const highPass = offlineCtx.createBiquadFilter();
  highPass.type = 'highpass';
  highPass.frequency.value = 85;
  highPass.Q.value = 0.707;
  const presenceEq = offlineCtx.createBiquadFilter();
  presenceEq.type = 'peaking';
  presenceEq.frequency.value = 3000;
  presenceEq.Q.value = 1.2;
  presenceEq.gain.value = 4;
  // Kompresor: rapatkan dinamika agar pembicara pelan/jauh terangkat mendekati volume depan.
  const compressor = offlineCtx.createDynamicsCompressor();
  compressor.threshold.value = -30;
  compressor.knee.value = 12;
  compressor.ratio.value = 4;
  compressor.attack.value = 0.003;
  compressor.release.value = 0.15;
  audioSource.connect(highPass);
  highPass.connect(presenceEq);
  presenceEq.connect(compressor);
  compressor.connect(offlineCtx.destination);
  audioSource.start(0, startSec, endSec - startSec);

  const rendered = await offlineCtx.startRendering();
  const samples = rendered.getChannelData(0);
  // Peak normalization: skala puncak tertinggi ke ~0.99 agar suara pelan/jauh terdengar
  // sekeras pembicara foreground tanpa clipping (diam total dilewati).
  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    const abs = Math.abs(samples[i] || 0);
    if (abs > peak) peak = abs;
  }
  if (peak > 0) {
    const peakGain = 0.99 / peak;
    for (let i = 0; i < samples.length; i++) samples[i] = (samples[i] || 0) * peakGain;
  }
  return encodeWav16MonoPcm(samples, AUDIO_EXTRACT_SAMPLE_RATE);
}
