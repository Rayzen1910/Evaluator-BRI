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
      const decoded = await audioCtx.decodeAudioData(arrayBuffer.slice(0));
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
