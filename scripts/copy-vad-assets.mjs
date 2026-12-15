import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const destDir = resolve(root, 'public/vad');

// Aset runtime VAD dilayani same-origin dari /vad/ agar lolos CSP
// script-src 'self' 'wasm-unsafe-eval' (tanpa CDN eksternal).
const assets = [
  ['node_modules/@ricky0123/vad-web/dist/silero_vad_legacy.onnx', 'silero_vad_legacy.onnx'],
  ['node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.jsep.mjs', 'ort-wasm-simd-threaded.jsep.mjs'],
  ['node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.jsep.wasm', 'ort-wasm-simd-threaded.jsep.wasm'],
];

mkdirSync(destDir, { recursive: true });

for (const [srcRel, name] of assets) {
  const src = resolve(root, srcRel);
  if (!existsSync(src)) {
    console.warn(`[copy-vad-assets] Aset tidak ditemukan, dilewati: ${srcRel}`);
    continue;
  }
  copyFileSync(src, resolve(destDir, name));
}

console.log(`[copy-vad-assets] ${assets.length} aset VAD disalin ke public/vad/`);
