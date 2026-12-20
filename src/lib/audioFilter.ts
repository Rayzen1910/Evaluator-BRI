/**
 * Utilitas audio browser untuk Evaluator BRI: menyaring vokal, mengekstrak audio video
 * menjadi WAV 16 kHz mono, mendeteksi segmen bicara (Silero VAD), denoise RNNoise,
 * dan normalisasi loudness agar hasil transkripsi AI lebih akurat.
 */
const MAX_BROWSER_FILTER_BYTES = 25 * 1024 * 1024; // 25 MB batas aman RAM browser
const FILTER_TIMEOUT_MS = 10_000; // 10 detik batas aman agar tidak memblokir evaluasi

export interface VocalFilterChainNodes {
  context: AudioContext;
  source: MediaStreamAudioSourceNode;
  destination: MediaStreamAudioDestinationNode;
  cleanup: () => void;
}

/**
 * Menyambungkan rantai filter vokal ke AudioContext: High-Pass 90 Hz -> Vocal Boost 3.5 kHz
 * (+2.5 dB, Q 1.0) -> Low-Pass 10.5 kHz -> DynamicsCompressor -> makeup gain opsional.
 * Input: `ctx`, `input`, `output`, dan `withMakeupGain`.
 * Efek samping: node saling terhubung; tidak mengembalikan nilai dan tidak memakai hard gate.
 */
function connectVocalFilterChain(
  ctx: BaseAudioContext,
  input: AudioNode,
  output: AudioNode,
  withMakeupGain = true
): void {
  // High-pass 90 Hz: buang gemuruh AC/angin dan dengung rendah ruangan tanpa memotong fundamental suara.
  const highPass = ctx.createBiquadFilter();
  highPass.type = 'highpass';
  highPass.frequency.value = 90;
  highPass.Q.value = 0.707;

  // Vocal boost 3.5 kHz (+2.5 dB, Q 1.0): angkat kejelasan vokal bahasa Indonesia secara halus.
  const vocalBoost = ctx.createBiquadFilter();
  vocalBoost.type = 'peaking';
  vocalBoost.frequency.value = 3500;
  vocalBoost.Q.value = 1.0;
  vocalBoost.gain.value = 2.5;

  // Low-pass 10.5 kHz: batasi bising di atas pita bicara, konsonan tajam (s/f/t/k/p/c) tetap utuh.
  const lowPass = ctx.createBiquadFilter();
  lowPass.type = 'lowpass';
  lowPass.frequency.value = 10500;
  lowPass.Q.value = 0.707;

  // Kompresor lembut: jaga dinamika vokal tanpa hard gate, distorsi, atau mengangkat noise berlebih.
  const compressor = ctx.createDynamicsCompressor();
  compressor.threshold.value = -22;
  compressor.knee.value = 12;
  compressor.ratio.value = 2.5;
  compressor.attack.value = 0.005;
  compressor.release.value = 0.2;

  input.connect(highPass);
  highPass.connect(vocalBoost);
  vocalBoost.connect(lowPass);
  lowPass.connect(compressor);

  if (withMakeupGain) {
    // Makeup gain: normalisasi level setelah kompresi pada stream/render langsung.
    const makeupGain = ctx.createGain();
    makeupGain.gain.value = 1.4;
    compressor.connect(makeupGain);
    makeupGain.connect(output);
  } else {
    compressor.connect(output);
  }
}

/**
 * Membuat stream rekaman dengan filter vokal real-time untuk fitur Rekam Layar/Tab.
 * Input: `rawStream` stream media asli (audio + video).
 * Return: `{ stream, cleanup }`; bila tidak ada track audio/AudioContext tidak tersedia/gagal,
 * stream asli dikembalikan. `cleanup` memutus node dan menutup AudioContext.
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

  let audioCtx: AudioContext | null = null;
  try {
    audioCtx = new AudioContext();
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
          void audioCtx?.close().catch(() => {});
        } catch {
          // abaikan error cleanup
        }
      },
    };
  } catch {
    void audioCtx?.close().catch(() => {});
    return { stream: rawStream, cleanup: () => {} };
  }
}

/**
 * Pre-processing audio video di browser dengan OfflineAudioContext + Web Audio API.
 * Input: `file`, `onStatus` (callback status UI), `signal` (abort), dan `durationSeconds`.
 * Return: file video dengan audio tersaring, atau file asli bila video >10 detik, ukuran
 * >=25 MB, browser tidak mendukung, gagal remux, atau melewati batas waktu 10 detik.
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
        if (audioCtx) void audioCtx.close().catch(() => {});
      } catch {
        // abaikan error cleanup
      }
    }
  })();

  return Promise.race([processPromise, timeoutPromise]);
}

const AUDIO_EXTRACT_SAMPLE_RATE = 16000; // 16 kHz mono WAV: optimal untuk Deepgram Nova-3 & Whisper, chunk 33% lebih kecil.
const RNNOISE_SAMPLE_RATE = 48000;
const RNNOISE_FRAME_SIZE = 480; // 10 ms @ 48 kHz; DenoiseState.processFrame mewajibkan panjang frame = frameSize.
const RNNOISE_PCM_SCALE = 32767; // API rnnoise-wasm memproses Float32 berisi PCM 16-bit (-32768..32767), bukan rentang [-1, 1].

type RnnoiseModule = typeof import('@shiguredo/rnnoise-wasm');
type RnnoiseInstance = Awaited<ReturnType<RnnoiseModule['Rnnoise']['load']>>;
type RnnoiseDenoiseState = ReturnType<RnnoiseInstance['createDenoiseState']>;

let rnnoiseInstancePromise: Promise<RnnoiseInstance> | null = null;

/**
 * Memuat WASM RNNoise sekali saja lalu menyimpan promise instance-nya (lazy singleton).
 * Return: Promise instance RNNoise; bila gagal dimuat, cache direset agar bisa dicoba lagi.
 */
function getRnnoiseInstance(): Promise<RnnoiseInstance> {
  if (!rnnoiseInstancePromise) {
    rnnoiseInstancePromise = import('@shiguredo/rnnoise-wasm')
      .then((mod) => mod.Rnnoise.load())
      .catch((err) => {
        // Izinkan percobaan berikutnya untuk memuat ulang jika WASM gagal di-load.
        rnnoiseInstancePromise = null;
        throw err;
      });
  }
  return rnnoiseInstancePromise;
}

/**
 * Merender irisan audio `[startSec, endSec)` menjadi mono Float32 pada `sampleRate`.
 * Input: `decoded` AudioBuffer, `startSec`, `endSec`, dan `sampleRate`.
 * Return: Promise berisi sampel mono hasil render OfflineAudioContext.
 */
async function renderMonoSlice(
  decoded: AudioBuffer,
  startSec: number,
  endSec: number,
  sampleRate: number
): Promise<Float32Array> {
  const duration = Math.max(0, endSec - startSec);
  const frameCount = Math.max(1, Math.ceil(duration * sampleRate));
  const offlineCtx = new OfflineAudioContext(1, frameCount, sampleRate);
  const source = offlineCtx.createBufferSource();
  source.buffer = decoded;
  source.connect(offlineCtx.destination);
  source.start(0, startSec, duration);
  const rendered = await offlineCtx.startRendering();
  return rendered.getChannelData(0);
}

/**
 * Menghilangkan bising lokal dengan RNNoise WASM: resample ke 48 kHz mono, proses per
 * frame 480 sampel, lalu resample kembali ke 16 kHz mono.
 * Input: `decoded`, `startSec`, dan `endSec`.
 * Return: sampel mono 16 kHz yang sudah didenoise; bila WASM gagal, fallback ke audio
 * 16 kHz tanpa denoise.
 */
async function denoiseMonoWithRnnoise(
  decoded: AudioBuffer,
  startSec: number,
  endSec: number
): Promise<Float32Array> {
  let denoiseState: RnnoiseDenoiseState | null = null;
  try {
    const rnnoise = await getRnnoiseInstance();
    const frameSize = rnnoise.frameSize || RNNOISE_FRAME_SIZE;
    const input48k = await renderMonoSlice(decoded, startSec, endSec, RNNOISE_SAMPLE_RATE);
    const denoised48k = new Float32Array(input48k.length);

    denoiseState = rnnoise.createDenoiseState();
    for (let offset = 0; offset < input48k.length; offset += frameSize) {
      const frame = new Float32Array(frameSize);
      const count = Math.min(frameSize, input48k.length - offset);
      for (let i = 0; i < count; i++) {
        const s = Math.max(-1, Math.min(1, input48k[offset + i] || 0));
        frame[i] = s * RNNOISE_PCM_SCALE;
      }
      // processFrame memutasi `frame` in-place (output berada di array yang sama); return value = VAD.
      denoiseState.processFrame(frame);
      for (let i = 0; i < count; i++) {
        const s = Math.max(-1, Math.min(1, frame[i] / RNNOISE_PCM_SCALE));
        denoised48k[offset + i] = s;
      }
    }

    const backTo16kFrames = Math.max(
      1,
      Math.ceil((denoised48k.length / RNNOISE_SAMPLE_RATE) * AUDIO_EXTRACT_SAMPLE_RATE)
    );
    const resampleCtx = new OfflineAudioContext(1, backTo16kFrames, AUDIO_EXTRACT_SAMPLE_RATE);
    const buffer48k = resampleCtx.createBuffer(1, denoised48k.length, RNNOISE_SAMPLE_RATE);
    buffer48k.copyToChannel(denoised48k, 0);
    const resampleSource = resampleCtx.createBufferSource();
    resampleSource.buffer = buffer48k;
    resampleSource.connect(resampleCtx.destination);
    resampleSource.start(0);
    const resampled = await resampleCtx.startRendering();
    return resampled.getChannelData(0);
  } catch (err) {
    console.warn('RNNoise denoise gagal; fallback ke audio 16 kHz tanpa denoise.', err);
    return renderMonoSlice(decoded, startSec, endSec, AUDIO_EXTRACT_SAMPLE_RATE);
  } finally {
    try {
      denoiseState?.destroy();
    } catch {
      // abaikan error cleanup WASM
    }
  }
}

const VAD_SAMPLE_RATE = 16000;
const VAD_ASSET_BASE_PATH = '/vad/';
const VAD_MERGE_GAP_SEC = 1.5;
const VAD_PAD_SEC = 0.3;

type NonRealTimeVad = import('@ricky0123/vad-web').NonRealTimeVAD;

let nonRealTimeVadPromise: Promise<NonRealTimeVad> | null = null;

/**
 * Memuat singleton NonRealTimeVAD (Silero VAD + ONNX Runtime WASM) dari aset `/vad/`.
 * Return: Promise model VAD; bila pemuatan gagal, cache direset agar percobaan berikutnya
 * bisa mengulang. Aset dilayani same-origin agar lolos CSP.
 */
export function getNonRealTimeVad(): Promise<NonRealTimeVad> {
  if (!nonRealTimeVadPromise) {
    nonRealTimeVadPromise = import('@ricky0123/vad-web')
      .then((mod) =>
        mod.NonRealTimeVAD.new({
          modelURL: `${VAD_ASSET_BASE_PATH}silero_vad_legacy.onnx`,
          ortConfig: (ort) => {
            ort.env.wasm.wasmPaths = VAD_ASSET_BASE_PATH;
          },
        })
      )
      .catch((err) => {
        // Izinkan percobaan berikutnya memuat ulang jika WASM/model gagal.
        nonRealTimeVadPromise = null;
        throw err;
      });
  }
  return nonRealTimeVadPromise;
}

/**
 * Mendeteksi segmen bicara lokal dengan Silero VAD pada rentang `rangeSec`.
 * Input: `source` (File video atau AudioBuffer) dan `rangeSec { start, end }` dalam detik.
 * Return: array `{ startSec, endSec }` (segmen <1.5 dtk digabung, di-pad 0.3 dtk), atau
 * null bila rentang tidak valid/VAD gagal agar pemanggil fallback ke transkripsi penuh.
 */
let vadRunLock: Promise<void> = Promise.resolve();

export async function detectSpeechSegments(
  source: File | AudioBuffer,
  rangeSec: { start: number; end: number }
): Promise<Array<{ startSec: number; endSec: number }> | null> {
  // Serialisasi akses ke sesi singleton Silero VAD agar tidak terjadi
  // "Session already started" / "Session mismatch" saat Stage 5 dipanggil berdekatan.
  let releaseLock!: () => void;
  const previousLock = vadRunLock;
  vadRunLock = new Promise<void>((resolve) => {
    releaseLock = resolve;
  });
  await previousLock;
  try {
    if (!Number.isFinite(rangeSec.start) || !Number.isFinite(rangeSec.end)) {
      throw new Error('rangeSec tidak valid: start dan end harus angka berhingga (detik).');
    }
    const decoded = source instanceof File ? await decodeVideoAudioBuffer(source) : source;
    const rangeStart = Math.max(0, rangeSec.start);
    const rangeEnd = Math.min(decoded.duration, rangeSec.end);
    if (!(rangeEnd > rangeStart)) {
      throw new Error(
        `Rentang audio tidak valid: [${rangeSec.start}, ${rangeSec.end}] di luar durasi audio ${decoded.duration} detik.`
      );
    }

    const samples16k = await renderMonoSlice(decoded, rangeStart, rangeEnd, VAD_SAMPLE_RATE);
    const vad = await getNonRealTimeVad();

    const detected: Array<{ startSec: number; endSec: number }> = [];
    // `seg.start`/`seg.end` dari NonRealTimeVAD.run() dalam milidetik
    // (rumus internal: frameIndex * 1536 / 16 = ms untuk frame 96 ms @16 kHz).
    for await (const seg of vad.run(samples16k, VAD_SAMPLE_RATE)) {
      detected.push({
        startSec: rangeStart + seg.start / 1000,
        endSec: rangeStart + seg.end / 1000,
      });
    }

    const merged: Array<{ startSec: number; endSec: number }> = [];
    for (const seg of detected) {
      const prev = merged[merged.length - 1];
      if (prev && seg.startSec - prev.endSec < VAD_MERGE_GAP_SEC) {
        prev.endSec = Math.max(prev.endSec, seg.endSec);
      } else {
        merged.push({ startSec: seg.startSec, endSec: seg.endSec });
      }
    }

    return merged.map(({ startSec, endSec }) => ({
      startSec: Math.max(rangeStart, startSec - VAD_PAD_SEC),
      endSec: Math.min(rangeEnd, endSec + VAD_PAD_SEC),
    }));
  } catch (err) {
    console.warn('Silero VAD gagal; fallback ke transkripsi penuh.', err);
    return null;
  } finally {
    releaseLock();
  }
}

const YIELD_SAMPLE_INTERVAL = 65536;
const yieldToEventLoop = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * Mengubah sampel Float32 menjadi blob WAV PCM 16-bit mono.
 * Input: `samples` dan `sampleRate`.
 * Return: Promise<Blob> audio/wav; proses dilakukan bertahap (yield ke event loop) agar
 * UI tidak membeku pada audio panjang.
 */
async function encodeWav16MonoPcmAsync(samples: Float32Array, sampleRate: number): Promise<Blob> {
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
    if (i > 0 && i % YIELD_SAMPLE_INTERVAL === 0) {
      await yieldToEventLoop();
    }
    const s = Math.max(-1, Math.min(1, samples[i] || 0));
    view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

/**
 * Mendekode track audio file video sekali agar pemotongan multi-chunk tidak mendekode ulang.
 * Input: `file` video.
 * Return: AudioBuffer hasil dekode; melempar error bila Web Audio tidak tersedia atau
 * file tidak punya track audio.
 */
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
      void decodeCtx?.close().catch(() => {});
    } catch {
      // abaikan error cleanup
    }
  }
}

/**
 * Mendeteksi otomatis kebutuhan peredam bising dari statistik SNR audio.
 * Input: `decoded` AudioBuffer.
 * Return: true bila noise floor >= -48 dBFS dan jarak speech-noise < 16 dB (dihitung dari
 * RMS frame 20 ms pada maksimal 60 detik pertama).
 */
export function detectIsNoisyAudio(decoded: AudioBuffer): boolean {
  try {
    const sampleRate = decoded.sampleRate;
    if (!sampleRate || decoded.length === 0) return false;
    const frameLen = Math.max(1, Math.round(sampleRate * 0.02));
    const maxSamples = Math.min(decoded.length, Math.floor(sampleRate * 60));
    const frameCount = Math.floor(maxSamples / frameLen);
    if (frameCount === 0) return false;

    const channels: Float32Array[] = [];
    for (let c = 0; c < decoded.numberOfChannels; c++) {
      channels.push(decoded.getChannelData(c));
    }
    if (channels.length === 0) return false;

    const levelsDb: number[] = [];
    for (let f = 0; f < frameCount; f++) {
      const start = f * frameLen;
      let sumSquares = 0;
      for (let i = 0; i < frameLen; i++) {
        const idx = start + i;
        let mono = 0;
        for (let c = 0; c < channels.length; c++) {
          mono += channels[c][idx] || 0;
        }
        mono /= channels.length;
        sumSquares += mono * mono;
      }
      const rms = Math.sqrt(sumSquares / frameLen);
      const db = rms > 0 ? 20 * Math.log10(rms) : -Infinity;
      if (db >= -75) levelsDb.push(db);
    }
    if (levelsDb.length === 0) return false;

    levelsDb.sort((a, b) => a - b);
    const percentile = (p: number): number => {
      const pos = (p / 100) * (levelsDb.length - 1);
      const lo = Math.floor(pos);
      const hi = Math.ceil(pos);
      if (lo === hi) return levelsDb[lo];
      const frac = pos - lo;
      return levelsDb[lo] * (1 - frac) + levelsDb[hi] * frac;
    };
    const noiseFloorDb = percentile(15);
    const speechDb = percentile(90);
    return noiseFloorDb >= -48 && speechDb - noiseFloorDb < 16;
  } catch {
    return false;
  }
}

const SPEECH_ACTIVE_SAMPLE_THRESHOLD = 0.005; // Sampel <= 0.005 dianggap hening/noise, tidak ikut hitung RMS.
const SPEECH_RMS_TARGET = 0.1; // ~ -20 dBFS: level bicara yang konsisten untuk ASR.
const SPEECH_RMS_MAX_GAIN = 3; // Batas penguatan agar hum ruangan tidak ikut naik.
const SPEECH_LIMIT_KNEE = 0.85; // Ambang soft-limiter: hanya puncak keras (batuk/ketukan) yang disentuh.

/**
 * Menormalisasi loudness berbasis RMS hanya pada sampel aktif (`|s| > 0.005`).
 * Input: `samples` Float32Array.
 * Efek samping: sampel diubah in-place dengan gain 1x–3x dan soft-limiter tanh; pembicara
 * pelan terdengar lebih jelas tanpa mengangkat hum hening maupun clipping.
 */
export function normalizeSpeechRms(samples: Float32Array): void {
  let sumSquares = 0;
  let activeCount = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i] || 0;
    if (Math.abs(s) > SPEECH_ACTIVE_SAMPLE_THRESHOLD) {
      sumSquares += s * s;
      activeCount += 1;
    }
  }
  if (activeCount === 0) return;

  const rms = Math.sqrt(sumSquares / activeCount);
  if (!(rms > 0)) return;

  const gain = Math.min(SPEECH_RMS_MAX_GAIN, Math.max(1, SPEECH_RMS_TARGET / rms));
  for (let i = 0; i < samples.length; i++) {
    const boosted = (samples[i] || 0) * gain;
    if (Math.abs(boosted) > SPEECH_LIMIT_KNEE) {
      // Soft-limiter kontinu & monoton: tanh mulai dari 0 tepat di knee (0.85) dan menjenuh di 0.96.
      const headroom = 0.96 - SPEECH_LIMIT_KNEE;
      const sign = boosted < 0 ? -1 : 1;
      samples[i] = sign * (SPEECH_LIMIT_KNEE + headroom * Math.tanh((Math.abs(boosted) - SPEECH_LIMIT_KNEE) / headroom));
    } else {
      samples[i] = boosted;
    }
  }
}

/**
 * Varian async normalizeSpeechRms yang yield ke event loop tiap ~65536 sampel.
 * Input: `samples` Float32Array.
 * Efek samping: sampel dinormalisasi in-place; Return: Promise yang selesai setelah
 * seluruh sampel diproses agar UI tetap responsif.
 */
export async function normalizeSpeechRmsAsync(samples: Float32Array): Promise<void> {
  let sumSquares = 0;
  let activeCount = 0;
  for (let i = 0; i < samples.length; i++) {
    if (i > 0 && i % YIELD_SAMPLE_INTERVAL === 0) {
      await yieldToEventLoop();
    }
    const s = samples[i] || 0;
    if (Math.abs(s) > SPEECH_ACTIVE_SAMPLE_THRESHOLD) {
      sumSquares += s * s;
      activeCount += 1;
    }
  }
  if (activeCount === 0) return;

  const rms = Math.sqrt(sumSquares / activeCount);
  if (!(rms > 0)) return;

  const gain = Math.min(SPEECH_RMS_MAX_GAIN, Math.max(1, SPEECH_RMS_TARGET / rms));
  for (let i = 0; i < samples.length; i++) {
    if (i > 0 && i % YIELD_SAMPLE_INTERVAL === 0) {
      await yieldToEventLoop();
    }
    const boosted = (samples[i] || 0) * gain;
    if (Math.abs(boosted) > SPEECH_LIMIT_KNEE) {
      // Soft-limiter kontinu & monoton: tanh mulai dari 0 tepat di knee (0.85) dan menjenuh di 0.96.
      const headroom = 0.96 - SPEECH_LIMIT_KNEE;
      const sign = boosted < 0 ? -1 : 1;
      samples[i] = sign * (SPEECH_LIMIT_KNEE + headroom * Math.tanh((Math.abs(boosted) - SPEECH_LIMIT_KNEE) / headroom));
    } else {
      samples[i] = boosted;
    }
  }
}

/**
 * Merender irisan `[startSec, endSec)` menjadi mono Float32 16 kHz.
 * Input: `decoded`, `startSec`, `endSec`, dan `options` (filter vokal / mode ruangan bising).
 * Return: Promise berisi sampel mono; mode bising memakai RNNoise, default tanpa filter ganda.
 */
async function renderSlice16kMono(
  decoded: AudioBuffer,
  startSec: number,
  endSec: number,
  options?: { applyVocalFilter?: boolean; noisyRoomMode?: boolean }
): Promise<Float32Array> {
  if (options?.noisyRoomMode) {
    // Mode ruangan bising: denoise lokal RNNoise WASM (48k -> proses frame 480 -> 16k) tanpa filter vokal ganda.
    return denoiseMonoWithRnnoise(decoded, startSec, endSec);
  }

  const frameCount = Math.max(1, Math.ceil((endSec - startSec) * AUDIO_EXTRACT_SAMPLE_RATE));
  const offlineCtx = new OfflineAudioContext(1, frameCount, AUDIO_EXTRACT_SAMPLE_RATE);
  const audioSource = offlineCtx.createBufferSource();
  audioSource.buffer = decoded;

  if (options?.applyVocalFilter) {
    connectVocalFilterChain(offlineCtx, audioSource, offlineCtx.destination, false);
  } else {
    // Default: tanpa filter vokal ganda; ASR (Deepgram/Whisper) melakukan Denoise/AGC sendiri.
    audioSource.connect(offlineCtx.destination);
  }
  audioSource.start(0, startSec, endSec - startSec);

  const rendered = await offlineCtx.startRendering();
  return rendered.getChannelData(0);
}

/**
 * Mengekstrak audio murni dari video/AudioBuffer menjadi WAV mono 16 kHz.
 * Input: `source`, `rangeSec` opsional (untuk targeted re-check), dan `options`
 * (applyVocalFilter, noisyRoomMode 'auto'/true/false).
 * Return: Promise<Blob> WAV; RNNoise aktif otomatis untuk ruangan bising dan loudness
 * dinormalisasi dengan soft-limiter anti-clipping.
 */
export async function extractAudioBlobFromVideo(
  source: File | AudioBuffer,
  rangeSec?: { start: number; end: number },
  options?: { applyVocalFilter?: boolean; noisyRoomMode?: boolean | 'auto' }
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

  const noisyRoomMode =
    options?.noisyRoomMode === undefined || options.noisyRoomMode === 'auto'
      ? detectIsNoisyAudio(decoded)
      : options.noisyRoomMode;

  const samples = await renderSlice16kMono(decoded, startSec, endSec, {
    applyVocalFilter: options?.applyVocalFilter,
    noisyRoomMode,
  });
  await normalizeSpeechRmsAsync(samples);
  return encodeWav16MonoPcmAsync(samples, AUDIO_EXTRACT_SAMPLE_RATE);
}

/**
 * Mengekspor track audio yang sudah difilter rantai vokal sebagai WAV 16 kHz mono 16-bit.
 * Input: `source` dan `rangeSec` opsional.
 * Return: Promise<Blob> WAV siap diunggah untuk transkripsi standalone; tanpa RNNoise
 * bertumpuk, loudness tetap dinormalisasi.
 */
export async function exportFilteredAudioWav16k(
  source: File | AudioBuffer,
  rangeSec?: { start: number; end: number }
): Promise<Blob> {
  if (typeof OfflineAudioContext === 'undefined') {
    throw new Error('Web Audio API (OfflineAudioContext) tidak tersedia untuk ekspor audio.');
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

  const samples = await renderSlice16kMono(decoded, startSec, endSec, {
    applyVocalFilter: true,
    noisyRoomMode: false,
  });
  await normalizeSpeechRmsAsync(samples);
  return encodeWav16MonoPcmAsync(samples, AUDIO_EXTRACT_SAMPLE_RATE);
}

/** Pemetaan satu segmen VAD: posisi di WAV gabungan -> posisi awal di timeline video asli. */
export type ConcatSpeechMapEntry = {
  concatStartSec: number;
  concatEndSec: number;
  origStartSec: number;
};

const CONCAT_GAP_SEC = 0.35; // Jeda hening antar segmen agar ASR tidak menyambung kata.
const CONCAT_GAP_SAMPLES = Math.round(CONCAT_GAP_SEC * AUDIO_EXTRACT_SAMPLE_RATE); // 5600 sampel @16 kHz.

/**
 * Merakit seluruh segmen bicara VAD menjadi SATU WAV mono 16 kHz dengan jeda hening 0.35 dtk.
 * Input: `decoded`, `segments` `{ startSec, endSec }`, dan `options` filter/denoise.
 * Return: `{ blob, map }`; `map` memetakan posisi di WAV gabungan ke timeline video asli
 * (gunakan remapConcatTimestamp).
 */
export async function extractConcatenatedSpeechWav(
  decoded: AudioBuffer,
  segments: Array<{ startSec: number; endSec: number }>,
  options?: { applyVocalFilter?: boolean; noisyRoomMode?: boolean }
): Promise<{ blob: Blob; map: ConcatSpeechMapEntry[] }> {
  if (typeof OfflineAudioContext === 'undefined') {
    throw new Error('Web Audio API (OfflineAudioContext) tidak tersedia untuk ekstraksi audio.');
  }
  if (!decoded || decoded.length === 0) {
    throw new Error('File tidak memiliki track audio yang dapat didekode.');
  }

  const validSegments = segments
    .filter((seg) => Number.isFinite(seg.startSec) && Number.isFinite(seg.endSec))
    .map((seg) => ({
      startSec: Math.max(0, Math.min(seg.startSec, decoded.duration)),
      endSec: Math.max(0, Math.min(seg.endSec, decoded.duration)),
    }))
    .filter((seg) => seg.endSec > seg.startSec);
  if (validSegments.length === 0) {
    throw new Error('Tidak ada segmen bicara valid untuk dirakit menjadi WAV.');
  }

  const noisyRoomMode = options?.noisyRoomMode ?? detectIsNoisyAudio(decoded);

  const slices: Float32Array[] = [];
  for (const seg of validSegments) {
    slices.push(
      await renderSlice16kMono(decoded, seg.startSec, seg.endSec, {
        applyVocalFilter: options?.applyVocalFilter,
        noisyRoomMode,
      })
    );
  }

  const totalSamples =
    slices.reduce((sum, slice) => sum + slice.length, 0) +
    CONCAT_GAP_SAMPLES * (slices.length - 1);
  const concatenated = new Float32Array(totalSamples);
  const map: ConcatSpeechMapEntry[] = [];
  let cursor = 0;
  for (let i = 0; i < slices.length; i++) {
    const slice = slices[i];
    map.push({
      concatStartSec: cursor / AUDIO_EXTRACT_SAMPLE_RATE,
      concatEndSec: (cursor + slice.length) / AUDIO_EXTRACT_SAMPLE_RATE,
      origStartSec: validSegments[i].startSec,
    });
    concatenated.set(slice, cursor);
    cursor += slice.length;
    // Jeda antar segmen dibiarkan nol (Float32Array default) sepanjang CONCAT_GAP_SAMPLES.
    if (i < slices.length - 1) cursor += CONCAT_GAP_SAMPLES;
  }

  await normalizeSpeechRmsAsync(concatenated);
  return {
    blob: await encodeWav16MonoPcmAsync(concatenated, AUDIO_EXTRACT_SAMPLE_RATE),
    map,
  };
}

/**
 * Memetakan timestamp (detik) di WAV gabungan kembali ke timeline video asli.
 * Input: `concatSec` dan `map` hasil extractConcatenatedSpeechWav.
 * Return: detik asli; timestamp di jeda/tepi segmen dijepit ke segmen terdekat agar tidak
 * keluar dari rentang audio asli segmen tersebut.
 */
export function remapConcatTimestamp(concatSec: number, map: ConcatSpeechMapEntry[]): number {
  if (!Number.isFinite(concatSec) || map.length === 0) return 0;
  const sec = Math.max(0, concatSec);

  const first = map[0];
  if (sec <= first.concatStartSec) return first.origStartSec;

  for (const entry of map) {
    if (sec < entry.concatEndSec) {
      const offset = Math.max(0, sec - entry.concatStartSec);
      return entry.origStartSec + Math.min(offset, entry.concatEndSec - entry.concatStartSec);
    }
  }

  const last = map[map.length - 1];
  return last.origStartSec + Math.max(0, last.concatEndSec - last.concatStartSec);
}
