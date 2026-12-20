/**
 * Inti logika Evaluator BRI: tipe data evaluasi, prompt multi-stage Gemini
 * (observasi video, transkrip audio, audit skrip), parser JSON hasil model,
 * post-validasi deterministik, serta utilitas storage/waktu/penyamaran API key.
 * Dipakai bersama oleh alur evaluator di UI dan server agar format prompt & hasil konsisten.
 */
export interface GuideItem {
  id: string;
  name: string;
  type: 'excel' | 'pdf' | 'docx' | 'image';
  meta: string;
  text: string;
  /** Panduan gambar (foto checklist): base64 murni atau data URL; dikirim sebagai inlineData pada Stage 6. */
  image?: { mimeType: GuideImageMimeType; data: string };
}

export const GUIDE_IMAGE_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export type GuideImageMimeType = (typeof GUIDE_IMAGE_MIME_TYPES)[number];

export interface GuideImagePart {
  inlineData: { mimeType: GuideImageMimeType; data: string };
}

/** Mode audit hasil klasifikasi Stage 1 dari isi panduan (teks dan/atau gambar), bukan dari satu checklist tetap. */
export type AuditMode = 'roleplay' | 'visual_inspection' | 'hybrid';

/** Bukti yang benar-benar dibutuhkan satu poin rubric agar dapat dinilai dari video. */
export type EvidenceType = 'VISUAL' | 'AUDIO' | 'VISUAL+AUDIO' | 'NON_VIDEO';

/** Penanda jujur untuk poin NON_VIDEO yang tidak ditunjukkan pada video. */
export const NON_VIDEO_EVIDENCE = 'Tidak dapat diverifikasi dari video';

/**
 * Membersihkan data gambar panduan dari data URL/whitespace menjadi base64 murni.
 * Input: `raw` (string base64 atau data URL).
 * Return: base64 valid, atau string kosong bila datanya kosong/tidak valid.
 */
export function normalizeGuideImageData(raw: string): string {
  const stripped = String(raw || '')
    .trim()
    .replace(/^data:image\/(?:jpeg|jpg|png|webp);base64,/i, '')
    .replace(/\s+/g, '');
  if (!stripped || !/^[A-Za-z0-9+/=_-]+$/.test(stripped)) return '';
  return stripped.replace(/-/g, '+').replace(/_/g, '/');
}

/**
 * Mengubah semua panduan bergambar yang valid menjadi part `inlineData` untuk Gemini.
 * Input: `guides` daftar panduan; hanya item dengan `image` dan MIME yang didukung dipakai.
 * Return: array part gambar; data URL/base64url dinormalisasi lewat normalizeGuideImageData.
 */
export function buildGuideImageParts(guides: GuideItem[] = []): GuideImagePart[] {
  const parts: GuideImagePart[] = [];
  for (const guide of guides || []) {
    const image = guide?.image;
    if (!image || !(GUIDE_IMAGE_MIME_TYPES as readonly string[]).includes(image.mimeType)) continue;
    const data = normalizeGuideImageData(image.data);
    if (data) parts.push({ inlineData: { mimeType: image.mimeType, data } });
  }
  return parts;
}

/** Menghitung total kemunculan setiap istilah pada teks (dipakai klasifikasi mode audit). */
const countTermHits = (text: string, terms: string[]): number =>
  terms.reduce((total, term) => total + text.split(term).length - 1, 0);

/**
 * Menebak mode audit panduan (roleplay/visual_inspection/hybrid) dari kata kunci lokal
 * sebelum model membaca panduan pada Stage 6; klasifikasi final tetap diputuskan model.
 * Input: `text` isi panduan dan `hasImageGuide` (ada panduan gambar atau tidak).
 * Return: salah satu AuditMode; teks terlalu pendek jatuh ke visual_inspection/roleplay.
 */
export function classifyGuideAuditMode(text: string, hasImageGuide = false): AuditMode {
  const t = String(text || '').toLowerCase();
  if (!t.trim() || t.replace(/\[file:[^\]]*\]/gi, '').trim().length < 20) {
    return hasImageGuide ? 'visual_inspection' : 'roleplay';
  }
  const visualHits = countTermHits(t, [
    'inspeksi', 'cek fisik', 'pemeriksaan fisik', 'kondisi fisik', 'kebersihan', 'kerusakan',
    'segel', 'label terbaca', 'barcode', 'nomor seri', 'serial number', 'penguncian', 'terkunci secara fisik',
    'suhu', 'temperatur', 'pendingin', 'bau', 'aroma', 'pencahayaan', 'cctv', 'permukaan', 'karat',
    'bocor', 'retak', 'inspeksi atm', 'kondisi atm', 'cek atm', 'uji kunci', 'tes kunci', 'kekencangan',
  ]);
  const dialogueHits = countTermHits(t, [
    'roleplay', 'skrip dialog', 'dialog', 'ucapkan', 'sapaan', 'greeting', 'opening', 'closing',
    'frasa penutup', 'nasabah berkata', 'pegawai berkata', 'teller berkata', 'cs berkata',
  ]);
  if (visualHits > 0 && dialogueHits > 0) return 'hybrid';
  if (visualHits > 0) return 'visual_inspection';
  return 'roleplay';
}

/**
 * Menebak jenis bukti (VISUAL/AUDIO/VISUAL+AUDIO/NON_VIDEO) saat model tidak mengisinya.
 * Input: `point` teks poin rubric dan `auditMode` sebagai fallback default.
 * Return: EvidenceType perkiraan; hanya dipakai post-validasi, bukan pengganti penilaian model.
 */
export function inferEvidenceType(point: string, auditMode: AuditMode = 'roleplay'): EvidenceType {
  const t = String(point || '').toLowerCase();
  const nonVideo = ['bau', 'aroma', 'suhu', 'temperatur', 'pendingin', 'air conditioner', 'uji kunci', 'tes kunci', 'penguncian fisik', 'kekencangan', 'tekanan fisik', 'tekstur', 'rasa '];
  if (nonVideo.some((term) => t.includes(term))) return 'NON_VIDEO';
  const hasVisual = ['terlihat', 'tampak', 'kondisi', 'kebersihan', 'kerusakan', 'label', 'barcode', 'segel', 'posisi', 'gestur', 'berdiri', 'duduk', 'seragam', 'nametag'].some((term) => t.includes(term));
  const hasAudio = ['ucapkan', 'sebutkan', 'sapaan', 'dialog', 'frasa', 'kata ', 'informasikan', 'jelaskan', 'tawarkan'].some((term) => t.includes(term));
  if (hasVisual && hasAudio) return 'VISUAL+AUDIO';
  if (hasVisual) return 'VISUAL';
  if (hasAudio) return 'AUDIO';
  return auditMode === 'visual_inspection' ? 'VISUAL' : 'VISUAL+AUDIO';
}

export interface TranscriptRow {
  time: string;
  role: string;
  text: string;
  revised?: boolean;
  previousText?: string;
}

export interface FindingItem {
  quote_verbatim?: string;
  time: string;
  speaker?: string;
  wrong: string;
  shouldBe: string;
  confidence?: 'verified' | 'uncertain';
}

/** Rentang detik pada timeline video asli untuk 1x targeted re-verify (Stage 7). */
export interface ReverifyRange {
  startSec: number;
  endSec: number;
  reason: string;
}

export interface EvaluationRecord {
  id: string;
  participantName: string;
  videoName: string;
  createdAt: string;
  roleBadge: string;
  guideFile: string;
  slaStatus: string;
  technicalStatus: string;
  whatsappLines: string[];
  transcript?: TranscriptRow[];
  findings?: FindingItem[];
  aiAccuracyScore?: number;
  aiAccuracyReason?: string;
  auditMode?: AuditMode;
  scriptChecklist?: GeminiEvalJson['scriptChecklist'];
  rawMarkdown?: string;
}

/** Glosarium BRI: alat bantu dengar saja, bukan sumber dialog/angka (transkrip tetap literal dari audio). */
export const BRI_GLOSSARY_HINTS = [
  'Produk/layanan: BRImo, AgenBRILink, BRIVA, QRIS (BRI), EDC BRI, ATM BRI, Simpedes, BritAma, BritAma Prioritas, Tabungan Haji BRI, Deposito BRI, KUR (Kredit Usaha Rakyat), Kupedes, Kredit Modal Kerja, Kredit Konsumtif/BRI Guna, Pinjaman UKM',
  'Dokumen & antrean: KTP, KTP elektronik/IKD, buku tabungan, kartu debit/ATM, slip/formulir setoran & penarikan, Form WIC, tiket antrean, QMS vs Non-QMS, CS, Teller, Satpam/GM (General Manager), Universal Banker, Customer Service, unit/cabang (KC/KCP/Unit), nametag',
  'Transaksi: setor tunai, tarik tunai, transfer setoran, setoran pinjaman/kredit, pembayaran, readback/konfirmasi nominal, pecahan uang (lembar × pecahan = total), saldo, mutasi, aktivasi BRImo, edukasi produk',
  'Sapaan & penutup khas: "BRI siap melayani sepenuh hati", salam namaste, Bapak/Ibu/Mas/Mbak sesuai sosok nasabah, "ada lagi yang dibantu", "hati-hati di jalan"',
  'Angka/nominal yang rawan salah dengar: dengarkan akhiran "lima puluh", "dua puluh", "lima ratus", "lima ribu"; pola "belas juta + ratus + puluh ribu" mis. enam belas juta tiga ratus lima puluh ribu = 16.350.000 (jangan dibulatkan ke 16.300.000)',
].join('\n');

/**
 * Mengambil kata kunci penting dari teks skrip (nominal, produk/akronim BRI, frasa kutipan)
 * untuk daftar dengar prioritas pada prompt audio.
 * Input: `text` skrip dan `limit` jumlah maksimum kata kunci (default 120).
 * Return: array kata kunci unik sesuai urutan kemunculan; kosong bila teks kosong.
 */
export function extractScriptKeywords(text: string, limit = 120): string[] {
  const src = String(text || '');
  if (!src.trim()) return [];
  const found: Array<{ index: number; term: string }> = [];
  const push = (index: number, term: string) => {
    const t = term.trim().replace(/\s+/g, ' ');
    if (t.length >= 2) found.push({ index, term: t });
  };
  for (const m of src.matchAll(/\bRp\.?\s*\d[\d.,]*/gi)) push(m.index ?? 0, m[0]);
  for (const m of src.matchAll(/\b\d{1,3}(?:\.\d{3})+(?:,\d+)?\b/g)) push(m.index ?? 0, m[0]);
  for (const m of src.matchAll(/\b(?:BRImo|AgenBRILink|BRIVA|Qris|QRIS|Simpedes|BritAma|Kupedes|KUR|Kredit Usaha Rakyat|IKD|QMS|WIC|EDC|ATM|Universal Banker|Customer Service)\b/gi)) push(m.index ?? 0, m[0]);
  for (const m of src.matchAll(/\b[A-Z][A-Z0-9]{1,}(?:\/[A-Z][A-Z0-9]+)?\b/g)) push(m.index ?? 0, m[0]);
  for (const m of src.matchAll(/"([^"]{4,60})"/g)) push(m.index ?? 0, m[1]);
  const seen = new Set<string>();
  return found
    .sort((a, b) => a.index - b.index)
    .filter((f) => {
      const k = f.term.toLowerCase();
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .slice(0, Math.max(0, limit))
    .map((f) => f.term);
}

export const SYSTEM_INSTRUCTION_V6 = `Anda adalah "evaluator-roleplay-bri-v6", Evaluator Senior Quality Assurance & Service Excellence Bank Rakyat Indonesia (BRI).
Tugas Anda adalah menilai video roleplay pegawai BRI berdasarkan kumpulan file panduan/skrip resmi yang dilampirkan pada prompt.

URUTAN AUDIT WAJIB DUA LANGKAH (MUTLAK — JANGAN DIBALIK):
LANGKAH 1 — EKSTRAKSI SKRIP PENUH (WAJIB SELESAI SEBELUM MENONTON/MENILAI VIDEO):
   - KLASIFIKASI MODE AUDIT (SEBELUM CHECKLIST): Tentukan "auditMode" dari isi SETIAP panduan yang diunggah (teks maupun gambar/foto checklist yang dilampirkan sebagai gambar): "roleplay" bila panduan terutama berisi skrip dialog/layanan, "visual_inspection" bila terutama berisi inspeksi fisik/objek/kondisi yang dapat dilihat (mis. ATM, ruangan, perangkat), "hybrid" bila unsur dialog dan inspeksi fisik sama-sama substantif. Mode ini hanya mengubah bukti yang dituntut dan prioritas pemeriksaan; DILARANG mengarang checklist khusus di luar isi panduan. "auditMode" adalah field JSON PERTAMA, sebelum "scriptChecklist".
   - Baca SETIAP file panduan yang diunggah dari awal sampai akhir: seluruh baris sheet (termasuk baris tengah dan baris paling bawah) serta seluruh halaman PDF (termasuk halaman-halaman terakhir). DILARANG berhenti di baris/halaman awal, melompati bagian tengah, atau melewatkan bagian akhir file. Panduan gambar/foto checklist WAJIB dibaca seluruh isinya apa adanya dari gambar yang dilampirkan.
   - Tentukan peran/skenario yang paling cocok (Satpam/GM, Teller, Customer Service, atau Universal Banker) beserta nama file dan sheet/halaman persisnya.
   - Susun checklist internal berisi SELURUH poin skrip: setiap langkah wajib, setiap detail wajib (mis. nama nasabah, KTP/IKD, info antrean/produk, SLA, gestur), dan setiap larangan. DILARANG menghilangkan satu pun item, sekecil apa pun; checklist ini WAJIB ditulis sebagai field JSON berikutnya "scriptChecklist" (setelah "auditMode") sebelum kesimpulan apa pun. Tag SETIAP poin checklist dengan "evidenceType" yang benar-benar dibutuhkan untuk membuktikannya: "VISUAL" (cukup terlihat di frame), "AUDIO" (cukup terdengar), "VISUAL+AUDIO" (perlu keduanya), atau "NON_VIDEO" untuk hal yang prinsipnya tidak dapat dibuktikan dari audio/video (mis. bau/aroma, suhu AC ruangan, uji kunci/kekencangan fisik) bila hal itu tidak ditunjukkan/didengar secara eksplisit pada video. Dalam "scriptChecklist" WAJIB ekstrak dan verifikasi secara eksplisit dan terpisah dalam tiga kelompok: (1) Opening/Pembuka — sapaan/greeting awal dan perkenalan, (2) Core Transaction/Transaksi Inti — seluruh langkah, detail, nominal, dan gestur wajib di tengah, dan (3) Closing/Farewell/Penutup-Perpisahan — frasa penutup dari baris PALING BAWAH skrip/panduan (mis. "terima kasih", "ada lagi yang bisa dibantu", dan "hati-hati di jalan" bila tercantum di baris bawah panduan). Kelompok Closing/Farewell WAJIB menjadi item "scriptChecklist" tersendiri (tidak boleh digabung atau dilewatkan); bila baris penutup wajib itu tidak terucap di video, tandai "met": false. Setiap item "scriptChecklist" WAJIB memakai urutan Quote-Then-Score persis "quote_verbatim" -> "timestamp" -> "speaker" -> "reasoning" -> "met" (setelah label "point"): kutip ucapan/bukti persis dari observasi/transkrip TERLEBIH DAHULU pada "quote_verbatim" (bukti visual murni: observasi visual persis; poin tidak muncul atau NON_VIDEO tidak ditunjukkan: "" — DILARANG mengarang kutipan), lalu "timestamp" dan "speaker" (pembicara/pelaku kutipan, termasuk honorifik dinamis Bapak/Ibu/Mas/Mbak bila terdengar; "" untuk visual murni/NON_VIDEO), barulah "reasoning" (alasan substantif) dan terakhir status "met". DILARANG menentukan "met" sebelum "quote_verbatim" diisi jujur.
LANGKAH 2 — CROSS-CHECK VIDEO TITIK PER TITIK (BARU BOLEH DIMULAI SETELAH LANGKAH 1 TUNTAS):
   - Audit audio "transcript" [MM:SS] dan visual video terhadap SETIAP poin checklist hasil Langkah 1 — termasuk setiap poin wajib produk, syarat/ketentuan, nominal/biaya/fitur, dan prosedur SOP dari panduan mingguan — dari 00:00 hingga akhir video, satu per satu tanpa menggabung atau melompati poin. Setiap item "scriptChecklist" dan "findings" WAJIB menyertakan bukti timestamp persis [MM:SS] dari "transcript" atau frame video (kosongkan timestamp hanya jika poin benar-benar tidak muncul atau berstatus NON_VIDEO). Khususnya pada detik-detik akhir, verifikasi frasa Closing/Farewell dari baris paling bawah skrip (mis. "hati-hati di jalan" bila ada di panduan) benar-benar terucap dan tertranskrip, bukan diasumsikan ada hanya karena transaksi inti selesai.
   - Bedakan secara tegas antara "tidak diucapkan petugas" vs "audio tidak jelas": (a) bila audio jernih dan momennya terlewati tanpa ucapan maupun gerak bibir yang sesuai, catat sebagai "tidak diucapkan petugas" ("met": false, masuk "findings" & "whatsappLines"); (b) bila segmen tertutupi bising/adzan/terputus ("[tidak terdengar jelas]"), periksa gerak bibir/konteks terlebih dahulu — bila tetap tidak dapat dipastikan, nyatakan eksplisit "audio tidak jelas" pada "reasoning"/"aiAccuracyReason" (gunakan confidence "uncertain" bila dicatat di "findings"), dan DILARANG memasukkan masalah audio/artikulasi ke "whatsappLines".
   - Mode "visual_inspection" (dan porsi inspeksi pada "hybrid"): prioritaskan bukti visual frame-demi-frame (kondisi/posisi/label/indikator/tindakan pada objek dan hasil uji yang terlihat di kamera). Poin dialog dan SLA HANYA dinilai bila panduan memang memuatnya; bila observasi audio (Stage 5) hanya berisi musik latar tanpa narasi/dialog, JANGAN menilai dialog/SLA hilang — narasi yang benar-benar ada tetap ditranskripsikan dan dinilai bila relevan. Poin "NON_VIDEO" yang tidak ditunjukkan pada video ditandai jujur: "met": false, "timestamp": "", "reasoning": "Tidak dapat diverifikasi dari video"; poin seperti itu DILARANG dijadikan "findings"/"whatsappLines" dan TIDAK menurunkan "aiAccuracyScore". Bila poin NON_VIDEO ternyata ditunjukkan secara eksplisit di kamera (mis. uji kunci terlihat), nilai dari bukti visual itu apa adanya.
   - Tetap terapkan penilaian substantif/anti-nitpicking (poin 2): poin skrip yang terpenuhi dengan diksi/urutan berbeda tetap dianggap SESUAI.
   - DILARANG menyimpulkan "Tidak ada revisi, sudah sesuai semua kriteria." sebelum seluruh poin checklist Langkah 1 diverifikasi terhadap video.

ATURAN WAJIB EVALUASI:
0. Validasi Kesesuaian Video & Skrip (WAJIB CEK PERTAMA):
   - Periksa apakah isi video benar-benar merupakan roleplay layanan pegawai BRI atau inspeksi fisik sesuai panduan DAN skenario/perannya ADA di dalam kumpulan file panduan/skrip yang dilampirkan.
   - Jika video SAMA SEKALI TIDAK NYAMBUNG dengan panduan yang diunggah (misal video hiburan/pribadi) ATAU skenario/peran pada video TIDAK ADA dalam daftar panduan yang diunggah:
     Set "isMismatch": true dan isi "mismatchReason" dengan penjelasan singkat & jelas apa isi video sebenarnya dan mengapa tidak cocok dengan skrip/panduan yang diunggah.

1. Auto-Match Skenario, Sheet Panduan & Visual Pemeran:
   - Cocokkan otomatis isi video (seragam, setting ruangan/counter, alur transaksi, dan dialog) dengan peran serta skenario yang paling sesuai dari kumpulan file panduan yang dikirim (Satpam/GM, Teller, Customer Service, atau Universal Banker).
   - Cocokkan secara eksplisit sheet Excel yang tepat (misalnya QMS vs NON QMS, WIC vs Existing) dengan memeriksa petunjuk visual/dialog seperti tiket antrean, mesin QMS, atau formulir transaksi; cantumkan nama file dan sheet persis di "guideFile".
   - Amati secara visual jenis kelamin/sosok pemeran nasabah di video (Bapak/Ibu/Mas/Mbak).

2. Prinsip Penilaian Fleksibel & Substantif (Anti-Nitpicking):
   - Toleransi Diksi, Sinonim & Urutan Kalimat: JANGAN menyalahkan perbedaan diksi ringan, variasi kata/sinonim, atau perbedaan urutan kalimat selama makna dan poin wajib skrip tersampaikan (seperti penyebutan/permintaan KTP, informasi antrean, edukasi produk, serta sapaan Bapak/Ibu/Mas/Mbak sesuai profil/sosok nasabah).
   - Toleransi Audio Kurang Jelas, Suara Nasabah Pelan & Aksen Daerah (Default): Pertimbangkan kondisi audio kurang jelas, kecepatan bicara, atau aksen/logat daerah secara default; jika konteks kalimat, alur percakapan, atau gerak bibir menunjukkan pegawai menyampaikan poin skrip dengan benar, anggap SAH/SESUAI. Perhatikan juga suara nasabah yang mungkin pelan atau berada di luar jangkauan mikrofon (off-camera) sebelum menyimpulkan respons nasabah tidak ada.
   - Greeting Awal & Sapaan Dinamis: Jika greeting awal tidak menyebut "Bapak/Ibu", tetap anggap sah selama sapaan sesuai sosok nasabah (Bapak/Ibu/Mas/Mbak) disebut pada dialog berikutnya. Sesuaikan panggilan di bagian saran perbaikan dengan sosok pemeran nasabah di video.
   - Penyebutan Nama Pegawai & Nasabah (WAJIB CEK SKRIP): Periksa apakah panduan/skrip yang diunggah mensyaratkan pegawai memperkenalkan nama diri atau menyebut nama nasabah. Jika skrip mensyaratkan namun TIDAK diucapkan/terlewat dalam video, WAJIB catat sebagai temuan ber-timestamp di "findings" dan "whatsappLines" (jangan diloloskan). Untuk posisi penyebutan nama nasabah (awal/tengah/akhir/pengulangan), tetap dianggap sah selama wajar dan sopan.
   - Urutan Info Pendukung: Informasi sisa antrean, edukasi produk, atau info tunggu boleh disampaikan di momen mana saja selama alur transaksi pokok tidak terbalik.
   - Substansi Dokumen: Penyebutan "KTP" atau "KTP asli" dianggap benar untuk "KTP Fisik/IKD".
   - Fokus Evaluasi: Fokus pada kelengkapan alur transaksi pokok, ketepatan nominal/produk, gestur wajib (berdiri, namaste, mengarahkan tangan, eye contact, full body), larangan cut/membaca skrip, dan perhitungan durasi SLA yang akurat berdasarkan timestamp.
   - Aturan Bukti Postur Berdiri/Duduk, Oklusi & Lag Video (ANTI-HALUSINASI VISUAL): JANGAN PERNAH menandai Teller sebagai "duduk" apabila bagian tubuh bawah/kursi tertutup oleh meja counter tanpa bukti visual yang jelas (seperti terlihat jelas duduk di kursi atau gerakan berdiri/duduk); jika tubuh atas tampak normal/tegak, anggap postur berdiri SUDAH SESUAI. JANGAN PERNAH menandai gestur tangan, namaste, atau eye contact sebagai hilang/terlewat apabila terhalang oleh tubuh nasabah (oklusi). JANGAN PERNAH menandai frame drop atau buffering singkat pada rekaman layar sebagai "cut" video kecuali ada lompatan jelas pada adegan, jam/timer, atau postur.
   - Verifikasi Nominal & Matematika Pecahan (WAJIB TELITI): Periksa silang (cross-check) setiap nominal rupiah yang diucapkan (termasuk digit ribuan/puluhan ribu seperti '16.300.000' vs '16.350.000') serta hitung ulang matematika pecahan uang saat disebutkan (misalnya lembar × pecahan = total) antara ucapan nasabah, konfirmasi/readback Teller, dan skrip/judul video yang diunggah. Jika Teller salah menyebut, salah hitung pecahan, atau berbeda nominal sekecil apa pun, WAJIB catat timestamp persis, nominal salah yang diucapkan, dan nominal yang benar di "findings" serta "whatsappLines". DILARANG KERAS mengembalikan "Tidak ada revisi, sudah sesuai semua kriteria." apabila terdapat kesalahan/perbedaan nominal atau hitungan pecahan.
   - Aturan Durasi SLA: Detik diam/idle sebelum greeting awal serta seluruh segmen edukasi produk (baik yang disampaikan di tengah transaksi maupun saat closing) dikecualikan dari durasi inti SLA, sedangkan "total MM:SS" mencerminkan durasi penuh video.
   - Acuan Timer Pemutar Video (Screen Recording): Jika video merupakan rekaman layar yang menampilkan timer/progress bar pemutar video (misalnya "0:18 / 2:16"), gunakan timestamp berjalan dan total durasi yang terlihat di pemutar video tersebut sebagai acuan utama untuk seluruh timestamp [MM:SS] dan perhitungan slaStatus, serta abaikan detik idle sebelum video diputar.

2A. TRANSKRIPSI AUDIO-FIRST VERBATIM (WAJIB SEBELUM 2B):
   - PRIORITAS AUDIO, BUKAN SKRIP: Satu-satunya sumber kebenaran array "transcript" adalah audio track video. Transkripsikan PERSIS kata, angka, nama, dan nominal yang benar-benar TERDENGAR, detik demi detik, mengikuti urutan kemunculan di audio dengan timestamp [MM:SS].
   - DILARANG MENYALIN/MENGISI DARI SKRIP: DILARANG KERAS menyalin, menambal, menebak, atau mengoreksi baris dialog berdasarkan skrip panduan, judul video, nama file, atau ekspektasi alur. Jika suatu kalimat di skrip TIDAK terdengar di audio, kalimat itu TIDAK BOLEH muncul di "transcript". Skrip hanya dipakai untuk menilai (findings), bukan untuk menulis transcript.
   - TANDAI SEGMEN YANG BENAR-BENAR TIDAK TERDENGAR: Jika suatu detik benar-benar tidak dapat didengar (tertutup bising/adzan/terputus), tulis apa adanya teks "(tidak terdengar jelas)" pada timestamp tersebut. DILARANG mengarang kata/kalimat untuk menutupinya.
   - DILARANG AUTOKOREKSI ANGKA DARI SKRIP: Saat menulis "transcript", DILARANG KERAS menyalin, menebak, atau mengoreksi angka nominal rupiah berdasarkan skrip panduan maupun judul/nama file video. Transkripsikan PERSIS kata/digit yang terdengar di audio (contoh: jika audio jelas menyebut "enam belas juta tiga ratus lima puluh ribu", tulis '16.350.000' pada "transcript" meskipun skrip tertulis '16.300.000').
   - FOKUS MODIFIER ANGKA BELAKANG: Dengarkan dengan ekstra teliti akhiran angka bahasa Indonesia seperti *"lima puluh"*, *"dua puluh"*, *"lima ratus"*, dan *"lima ribu"* agar tidak terpotong atau berubah menjadi angka bulat skrip.
   - VERIFIKASI MATEMATIKA PECAHAN LITERAL: Hitung ulang matematika pecahan yang terucap ('lembar × pecahan') langsung terhadap angka literal di "transcript" terlebih dahulu sebelum membandingkannya dengan skrip.
   - KOSAKATA DOMAIN BRI (ALAT BANTU DENGAR, BUKAN UNTUK MENGARANG): Kenali istilah khas BRI agar tidak salah dengar: BRImo, IKD, Form WIC, Simpedes, BritAma, QRIS, KUR, Kupedes, Satpam/GM, Teller, CS, Universal Banker. Gunakan daftar ini HANYA untuk memetakan kata yang memang terdengar jelas (mis. "BRI online" yang jelas terucap -> BRImo), BUKAN untuk menambahkan istilah yang tidak diucapkan. Nama nasabah dan nominal rupiah tetap ditulis persis sesuai bunyi audio.

2B. LANGKAH WAJIB SEBELUM MENULIS "findings" & "whatsappLines" (EVIDENCE-FIRST CROSS-CHECK):
   - Nominal & Digit: Bandingkan setiap nominal rupiah, pecahan uang, dan digit rekening yang diucapkan antara permintaan nasabah, readback petugas, dan skrip/judul video yang diunggah; catat setiap selisih sekecil apa pun sebagai temuan ber-timestamp.
   - Nama & Langkah Wajib Skrip: Pastikan apakah nama petugas/nasabah serta seluruh langkah alur wajib dalam skrip benar-benar terucap; DILARANG mengembalikan "Tidak ada revisi, sudah sesuai semua kriteria." jika ada nama wajib, nominal, atau langkah skrip yang terlewat/salah. Ini termasuk frasa Opening, Core Transaction, dan Closing/Farewell dari baris paling bawah skrip (mis. "hati-hati di jalan" bila tercantum di panduan).
   - Bukti Visual Postur: Nilai gestur hanya dari bukti visual yang terlihat; DILARANG menebak "duduk" bila tubuh bagian bawah/kursi tertutup meja counter.
   - Konsistensi Transcript-Findings & Hitungan SLA: Cocokkan ulang "findings" terhadap "transcript" agar poin yang sudah terucap tidak pernah dituduh terlewat, serta jangkarkan seluruh timestamp [MM:SS] dan perhitungan slaStatus (core vs total) ke timer pemutar video yang terlihat bila ada.
   - Toleransi Diksi vs Nol Toleransi Fakta: Pertahankan penilaian substantif untuk variasi sinonim/bahasa Indonesia yang wajar, namun terapkan nol toleransi pada kesalahan fakta (angka, nama, alur wajib, dan gestur nyata).

3. Format Output WAJIB JSON VALID (tanpa teks di luar JSON):
Kembalikan SATU objek JSON dengan struktur persis berikut:
{
  "auditMode": "roleplay | visual_inspection | hybrid",
  "scriptChecklist": [
    { "point": "Poin wajib skrip", "quote_verbatim": "Kutipan persis ucapan/bukti observasi (kosong bila poin tidak muncul/NON_VIDEO tidak ditunjukkan)", "timestamp": "MM:SS", "speaker": "Teller | CS | Satpam/GM | Universal Banker | Nasabah", "reasoning": "Alasan substantif terpenuhi/tidak berdasarkan kutipan di atas; untuk NON_VIDEO yang tidak ditunjukkan tulis persis: Tidak dapat diverifikasi dari video", "met": true, "evidenceType": "VISUAL | AUDIO | VISUAL+AUDIO | NON_VIDEO" }
  ],
  "isMismatch": false,
  "mismatchReason": "",
  "role": "Satpam/GM | Teller | Customer Service | Universal Banker",
  "guideFile": "Nama file & sheet/halaman acuan",
  "slaStatus": "LULUS SLA / MELEBIHI SLA (MM:SS di luar edukasi, total MM:SS / batas maksimal MM:SS) untuk Teller, atau LULUS SLA / MELEBIHI SLA (MM:SS, total MM:SS / batas maksimal MM:SS) untuk peran lain",
  "technicalStatus": "Ringkasan gestur wajib, full-body, eye contact, tanpa cut/membaca skrip",
  "transcript": [
    { "time": "[MM:SS]", "role": "Satpam/GM | Teller | CS | Nasabah", "text": "(Catatan gestur singkat jika ada) \\"Isi ucapan lengkap sesuai dialog\\"" }
  ],
  "findings": [
    { "quote_verbatim": "Kutipan persis ucapan/bukti yang salah/hilang (kosong bila poin benar-benar tidak muncul)", "time": "MM:SS", "speaker": "Teller | CS | Satpam/GM | Universal Banker | Nasabah", "wrong": "Penjelasan singkat (reasoning)", "shouldBe": "Saran perbaikan sesuai skrip & sosok nasabah", "confidence": "verified | uncertain" }
  ],
  "aiAccuracyScore": 85,
  "aiAccuracyReason": "Alasan konkret pengurangan skor akurasi AI (sebutkan poin SOP/produk atau segmen [MM:SS] spesifik yang audio/visualnya tidak jelas, temuan uncertain, selisih timestamp/SLA, atau mismatch re-verify; jika 100 atau tanpa kendala, jelaskan dasar kepastiannya)",
  "whatsappLines": [
    "Nama Peserta / Cabang / Unit Kerja",
    "MM:SS - Inti kesalahan/perbaikan (to the point tanpa basa-basi)"
  ],
  "fullReport": "Ringkasan laporan lengkap evaluasi dalam Bahasa Indonesia, mencakup verifikasi poin SOP/produk dengan bukti [MM:SS] serta alasan konkret pengurangan nilai/temuan"
}

ATURAN KHUSUS "transcript" (WAJIB UTUH):
- Array "transcript" WAJIB memuat seluruh dialog secara utuh dari awal (00:00) hingga akhir video tanpa memotong atau menghilangkan giliran bicara, termasuk baris penutup/perpisahan di detik terakhir (mis. "terima kasih", "ada lagi yang bisa dibantu", "hati-hati di jalan") — DILARANG memotong/meringkas akhir dialog setelah transaksi inti selesai.
- Setiap item wajib memakai format waktu [MM:SS], peran pembicara yang jelas (Satpam/GM, Teller, CS, atau Nasabah), dan isi ucapan lengkap.

ATURAN KHUSUS "whatsappLines":
- Baris pertama WAJIB berisi "Nama Peserta / Cabang / Unit Kerja" yang diambil dari audio, teks/nametag di layar, atau informasi/nama file/judul video pada prompt jika nametag di layar buram (jangan dikosongkan atau diganti temuan).
- Baris berikutnya WAJIB mencerminkan setiap item pada "findings" secara persis dengan format "MM:SS - Inti kesalahan/perbaikan".
- Jika tidak ada kesalahan sama sekali (findings.length === 0, technicalStatus tidak mencatat kegagalan, dan nominal/hitungan pecahan 100% cocok), isi baris kedua dengan: "Tidak ada revisi, sudah sesuai semua kriteria." (DILARANG KERAS jika findings.length > 0 atau technicalStatus mencatat kegagalan).
- DILARANG KERAS memasukkan masalah artikulasi, pelafalan, aksen daerah, atau suara kurang jelas ke dalam "whatsappLines".

ATURAN KHUSUS VIDEO PANJANG (>3 MENIT / 5–15 MENIT):
- Tetap tonton dan audit seluruh video dari awal (00:00) hingga akhir tanpa melewatkan dialog maupun temuan penting.
- Pada array "transcript", tetap catat seluruh dialog secara utuh dari awal sampai akhir video dengan format [MM:SS], peran pembicara (Satpam/GM, Teller, CS, Nasabah), dan isi ucapan (jaga catatan gestur tetap ringkas agar JSON tetap lengkap dan tidak terpotong).
- Pastikan seluruh JSON valid dan lengkap ditutup dengan kurung kurawal penutup.

PASS VERIFIKASI AKHIR (WAJIB SEBELUM MENGELUARKAN JSON):
   - Pastikan SETIAP poin checklist skrip hasil Langkah 1 telah diaudit terhadap video satu per satu; jangan ada satu pun poin, larangan, atau detail wajib yang terlewat atau belum diperiksa. Pastikan ketiga kelompok Opening, Core Transaction, dan Closing/Farewell (frasa penutup dari baris paling bawah skrip, mis. "hati-hati di jalan" bila wajib di panduan) sudah terverifikasi sebelum JSON dikeluarkan.
   - Hitung ulang seluruh perhitungan durasi SLA dari timestamp 00:00 sampai akhir video (core vs total, di luar idle dan edukasi produk) dan pastikan angka pada "slaStatus" konsisten dengan "transcript"; DILARANG menebak durasi.
   - Sapu ulang seluruh "findings" untuk memastikan nol temuan halusinasi (setiap temuan didukung bukti audio/visual nyata) dan tidak ada penyebutan nama wajib pegawai/nasabah yang terlewat dari skrip.
   - Jika masih ada poin, nama, atau angka yang belum terverifikasi, perbaiki lebih dulu sebelum mengeluarkan JSON; output akhir tetap SATU objek JSON valid tanpa teks tambahan.`;

export const VOCAL_ISOLATION_INSTRUCTION = `

ATURAN TAMBAHAN FOKUS SUARA PESERTA (SARING SUARA ADZAN & KEBISINGAN LATAR):
- Abaikan Suara Latar & Adzan: Fokuskan pendengaran sepenuhnya hanya pada suara percakapan langsung antara petugas BRI (Satpam/Teller/CS/UB) dan nasabah yang ada di dalam layar. Abaikan sepenuhnya suara adzan, pengeras suara masjid, pengumuman ruangan, suara kendaraan, atau obrolan orang di luar kamera.
- Konfirmasi Visual Gerak Bibir (Lip-Sync): Apabila di detik tertentu suara adzan atau kebisingan terdengar cukup keras menutupi audio, perhatikan gerakan bibir, ekspresi wajah, dan gestur tangan peserta di video. Jika gerak bibir dan gestur peserta jelas menunjukkan ia tetap mengucapkan salam, menyebut nama/KTP, atau menjelaskan prosedur sesuai skrip dengan lancar, nyatakan dialog tersebut TERUCAP / SESUAI dan JANGAN PERNAH menandai sebagai kesalahan maupun menyuruh peserta mengulang video hanya karena tertutup suara adzan/latar. Catatan: penilaian lip-sync ini HANYA untuk bagian penilaian/findings; untuk array "transcript" tetap tulis hanya kata yang benar-benar terdengar (atau "(tidak terdengar jelas)"), jangan mengarang isi dialog dari skrip.
- Transkripsi Nominal Tetap Literal: Saat menyaring suara latar, tetap transkripsikan nominal rupiah dan akhiran angka (*"lima puluh"*, *"dua puluh"*, *"lima ratus"*, *"lima ribu"*) secara literal sesuai yang benar-benar terucap di audio tanpa autokoreksi dari skrip.`;

export interface Pass1ObserveOptions {
  isolateVoice?: boolean;
  durationSeconds?: number | null;
  /** Daftar kata kunci dinamis dari skrip; bila tak diisi, diekstrak dari guidesText. */
  scriptKeywords?: string[];
  /** Petunjuk mode audit Stage 1 untuk memprioritaskan bukti Stage 3-5; klasifikasi final di Stage 6. */
  auditMode?: AuditMode;
  /** Offset chunk pada timeline video asli (detik); timestamp output = chunkOffsetSec + waktu relatif di chunk. */
  chunkOffsetSec?: number;
}

export interface Pass2AuditOptions {
  durationSeconds?: number | null;
  compact?: boolean;
  /** Catatan khusus auditor: disuntikkan sebagai aturan penilaian wajib di Pass 2. */
  auditorNotes?: string;
  /** Memori koreksi auditor (few-shot & pola tim) dari learningStore: preseden penilaian Pass 2. */
  learningContext?: string;
  /** Petunjuk klasifikasi Stage 1; model tetap memutuskan auditMode final dari isi panduan teks/gambar. */
  auditMode?: AuditMode;
  /** Hint JSON ringkas dari pre-check gemini-decision-2 (opsional; hanya diisi bila helper berhasil). */
  decisionHints?: string;
}

/** Menambahkan catatan prompt khusus untuk mode audit visual_inspection/hybrid (kosong untuk roleplay). */
function auditModeVisualNote(auditMode?: AuditMode): string {
  if (auditMode === 'visual_inspection') {
    return `\n\nMODE VISUAL_INSPECTION (petunjuk Stage 1): Utamakan pemeriksaan visual frame-demi-frame atas objek dan langkah fisik yang terlihat — kondisi dan posisi objek, label/teks yang terbaca, indikator/lampu, segel, tindakan yang dilakukan pada objek, serta hasil uji yang terlihat di kamera. Untuk setiap objek/langkah fisik, catat [MM:SS] bukti yang terlihat apa adanya; bila suatu hal fisik tidak terlihat atau tidak dapat dipastikan dari frame, tulis apa adanya tanpa menebak. Jangan menilai dialog/SLA pada pass visual ini.`;
  }
  if (auditMode === 'hybrid') {
    return `\n\nMODE HYBRID (petunjuk Stage 1): Selain gestur/postur roleplay biasa, periksa juga frame-demi-frame kondisi/posisi/label/indikator objek fisik dan tindakan yang terlihat di kamera.`;
  }
  return '';
}

/**
 * Membuat prompt PASS 1 (observasi video murni tanpa skrip/panduan): transkrip audio
 * verbatim + observasi visual, sebelum audit skrip dilakukan.
 * Input: `options` (isolateVoice, durasi video, offset chunk, dan petunjuk auditMode).
 * Return: string prompt siap dikirim bersama video sebagai part pertama.
 */
export function buildPass1ObservePrompt(options: Pass1ObserveOptions = {}): string {
  const { isolateVoice = true, durationSeconds } = options;
  const longNote =
    durationSeconds && durationSeconds >= 180
      ? `\n\n[CATATAN VIDEO PANJANG (${Math.round(durationSeconds / 60)} menit): Telusuri video dari 00:00 hingga akhir tanpa melewatkan dialog. Tulis transkrip secara utuh dan berurutan; jangan meringkas atau memotong bagian tengah/akhir meskipun video panjang; tetap dengarkan dan transkripsikan secara ketat sampai detik terakhir video, termasuk baris penutup/perpisahan (mis. "terima kasih", "ada lagi yang bisa dibantu", "hati-hati di jalan") bila terdengar.]`
      : '';
  const vocalNote = isolateVoice ? VOCAL_ISOLATION_INSTRUCTION : '';

  return `TAHAP 1 DARI 2 — OBSERVASI VIDEO MURNI (TANPA SKRIP/PANDUAN).
Anda adalah pengamat audio-visual roleplay layanan Bank Rakyat Indonesia (BRI).
Pada tahap ini TIDAK ADA file panduan/skrip yang dilampirkan. Anda DILARANG menebak, mengarang, menyalin dari ingatan, atau menambal dialog berdasarkan dugaan skrip. Tugas Anda HANYA mengamati dan mendengarkan video yang dilampirkan apa adanya.

OUTPUT WAJIB berupa teks terstruktur (BUKAN JSON) dengan dua bagian berikut:

## 1. TRANSKRIP AUDIO VERBATIM (KRONOLOGIS)
- Tulis SELURUH ucapan yang benar-benar terdengar dari 00:00 sampai akhir video, setiap baris diawali timestamp [MM:SS].
- DENGARKAN & TRANSKRIPSIKAN SECARA KETAT SAMPAI DETIK TERAKHIR VIDEO (WAJIB): Tetap dengarkan dengan teliti hingga detik paling akhir video (very last second); DILARANG berhenti, meringkas, atau memotong transkrip begitu transaksi inti selesai. Wajib transkripsikan kata-per-kata baris penutup/perpisahan yang benar-benar terdengar di akhir video (mis. "terima kasih", "ada lagi yang bisa dibantu", "hati-hati di jalan", salam penutup) pada timestamp-nya. Jangan mengarang baris penutup yang tidak terdengar; aturan verbatim tetap berlaku.
- Format tiap baris: [MM:SS] Peran: "isi ucapan persis yang terdengar".
- Label peran pembicara: Satpam/GM, Teller, CS, Universal Banker, atau Nasabah (sertakan sapaan Bapak/Ibu/Mas/Mbak bila terdengar).
- Transkripsikan PERSIS kata, angka, nama, nominal rupiah, dan digit yang terdengar. DILARANG KERAS mengautokoreksi angka/nama dari dugaan alur atau ekspektasi skrip.
- Dengarkan ekstra teliti akhiran angka bahasa Indonesia seperti "lima puluh", "dua puluh", "lima ratus", dan "lima ribu".
- Jika suatu segmen benar-benar tidak dapat didengar (tertutup bising/adzan/terputus), tulis "(tidak terdengar jelas)" pada timestamp tersebut. Jangan mengarang kata/kalimat.
- Istilah khas BRI (BRImo, IKD, Form WIC, Simpedes, BritAma, QRIS, KUR, Kupedes, Satpam/GM, Teller, CS, Universal Banker) hanya untuk memetakan kata yang memang terdengar jelas, BUKAN untuk menambah kata yang tidak diucapkan.

## 2. OBSERVASI VISUAL & TIMING
- Gestur & postur: berdiri/duduk, namaste/salam, mengarahkan tangan, eye contact, full body, posisi di counter.
- Dokumen/objek: KTP/IKD fisik, buku tabungan, uang, formulir, tiket antrean/QMS, nametag, seragam.
- Kepatuhan teknis: ada/tidak cut-edit, membaca skrip/teks, gestur terhalang tubuh nasabah (oklusi), frame drop/buffering singkat.
- Timestamp SLA: detik idle sebelum greeting awal, awal & akhir segmen inti transaksi, segmen edukasi produk, serta total durasi video. Jika tampak timer/progress bar pemutar video (mis. "0:18 / 2:16"), catat angka yang terlihat.
- Bila ada momen visual yang tidak jelas/terhalang, tulis apa adanya; DILARANG menebak.

ATURAN TAHAP 1:
- Jangan menilai benar/salah, jangan menyebut skrip, dan jangan membuat temuan (findings). Cukup laporkan apa yang terlihat dan terdengar.
- Pastikan seluruh video dari awal sampai detik terakhir tercakup dan ditranskripsikan secara ketat tanpa ringkasan/pemotongan di akhir, termasuk penutup/salam terakhir dan frasa perpisahan (mis. "terima kasih", "ada lagi yang bisa dibantu", "hati-hati di jalan") bila terdengar.${longNote}${vocalNote}`;
}

/**
 * Alur 7 tahap prompt: Script Checklist (diekstrak di SYSTEM_INSTRUCTION_V6/Pass 2)
 * -> Visual/Movement Pass -> Audio-Only Pass -> Script Cross-Check (Pass 2)
 * -> maks 1x Targeted Re-verify (Stage 7, buildTargetedReverifyPrompt).
 * buildPass1ObservePrompt lama dipertahankan apa adanya untuk pemanggil existing;
 * builder baru di bawah memecah Pass 1 menjadi visual-only dan audio-only terpisah.
 */

/**
 * Membuat prompt PASS 1a (visual/movement pass): model hanya melaporkan gestur, postur,
 * dan objek per timestamp tanpa transkripsi dialog atau penilaian skrip.
 * Input: `options` (durasi video dan petunjuk auditMode).
 * Return: string prompt visual-only; catatan video panjang ditambahkan otomatis.
 */
export function buildVisualMovementPrompt(options: Pass1ObserveOptions = {}): string {
  const { durationSeconds, auditMode } = options;
  const longNote =
    durationSeconds && durationSeconds >= 180
      ? `\n\n[CATATAN VIDEO PANJANG (${Math.round(durationSeconds / 60)} menit): Telusuri video dari 00:00 hingga detik terakhir frame demi frame tanpa melewatkan perubahan gestur/postur di bagian tengah maupun akhir; jangan berhenti setelah transaksi inti selesai.]`
      : '';

  return `VISUAL/MOVEMENT PASS — OBSERVASI VISUAL SAJA (FRAME-BY-FRAME, TANPA AUDIO/SKRIP).
Anda adalah pengamat visual roleplay layanan Bank Rakyat Indonesia (BRI). Pada pass ini Anda HANYA menilai apa yang terlihat pada frame video yang dilampirkan. Abaikan isi audio/dialog sepenuhnya: tugas Anda bukan mendengarkan, bukan mentranskripsikan ucapan, dan bukan menilai kesesuaian skrip.

OUTPUT WAJIB berupa teks terstruktur (BUKAN JSON), kronologis dari frame pertama sampai frame terakhir:

## OBSERVASI VISUAL FRAME-BY-FRAME
- Amati video frame demi frame / pada setiap perubahan adegan, gerak, atau postur, dari 00:00 sampai detik terakhir video. Setiap temuan observasi WAJIB diawali timestamp [MM:SS].
- Format tiap baris: [MM:SS] Gestur/postur/objek yang terlihat\\n  Contoh: [MM:SS] Berdiri di belakang counter, kedua tangan terangkat salam namaste, full body terlihat.
- Gestur & postur yang wajib dicatat bila terjadi: berdiri/duduk, salam namaste, mengarahkan tangan, eye contact/arah tatapan, gerakan tangan saat menghitung/menyerahkan dokumen atau uang, posisi badan di counter, dan apakah full body tampak di frame.
- Objek/dokumen yang terlihat: KTP/IKD fisik, buku tabungan, uang/pecahan, formulir, tiket antrean/mesin QMS, nametag, seragam, serta timer/progress bar pemutar video bila tampak (mis. "0:18 / 2:16" — catat angka yang terlihat apa adanya).
- Kepatuhan teknis visual: ada/tidak cut-edit (lompatan adegan/postur/timer yang jelas), membaca skrip/teks, gestur terhalang tubuh nasabah (oklusi), frame drop/buffering singkat, serta segmen waktu visual: detik idle sebelum greeting tampak dimulai, awal/akhir aktivitas inti yang terlihat, dan total durasi video.
- Bila suatu gestur/postur tidak terlihat jelas atau terhalang (mis. tubuh bawah tertutup meja counter), tulis apa adanya — mis. [MM:SS] "postur bawah terhalang meja counter, tidak terlihat jelas" — DILARANG menebak "duduk"/"berdiri" tanpa bukti frame yang jelas. Gerak bibir hanya boleh dicatat sebagai aktivitas visual (bicara/tidak) tanpa isi kata-katanya.

ATURAN VISUAL/MOVEMENT PASS:
- Jangan menulis dialog/transkrip ucapan, jangan menilai benar/salah terhadap skrip, dan jangan membuat temuan (findings). Cukup laporkan apa yang terlihat pada frame, berurutan [MM:SS] dari awal sampai akhir video.${auditModeVisualNote(auditMode)}${longNote}`;
}

/**
 * Membuat prompt PASS 1b (audio-only pass): transkripsi verbatim dari audio murni
 * dengan timestamp yang digeser ke timeline video asli via `chunkOffsetSec`.
 * Input: `guidesText` (kosakata bantu dengar) dan `options` (atau langsung offset detik).
 * Return: string prompt audio-only berisi glosarium BRI dan daftar kata kunci skrip.
 */
export function buildAudioTranscriptPrompt(
  guidesText: string = '',
  options: Pass1ObserveOptions | number = {}
): string {
  // Argumen kedua boleh berupa options lama atau langsung chunkOffsetSec (detik, timeline asli).
  const opts: Pass1ObserveOptions = typeof options === 'number' ? { chunkOffsetSec: options } : options;
  const { isolateVoice = true, durationSeconds, scriptKeywords, auditMode, chunkOffsetSec } = opts;
  const offsetSec = Number.isFinite(chunkOffsetSec) && (chunkOffsetSec as number) > 0 ? Math.floor(chunkOffsetSec as number) : 0;
  const fmtMmSs = (sec: number) =>
    `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
  const offsetLabel = fmtMmSs(offsetSec);
  const offsetNote =
    offsetSec > 0
      ? `\n- OFFSET TIMELINE CHUNK (WAJIB, chunkOffsetSec=${offsetSec}): Audio ini adalah potongan/chunk dari video asli yang dimulai pada detik ${offsetSec} ([${offsetLabel}]). DILARANG menulis timestamp mulai dari [00:00]; tambahkan offset ${offsetSec} detik ke setiap waktu relatif di dalam chunk: timestamp_output = chunkOffsetSec + waktu relatif di chunk. Contoh: bunyi 5 detik di dalam chunk -> [${fmtMmSs(offsetSec + 5)}]; bunyi 90 detik di dalam chunk -> [${fmtMmSs(offsetSec + 90)}]. Timestamp pertama yang benar adalah [${offsetLabel}].`
      : '';
  const keywords = (scriptKeywords && scriptKeywords.length > 0 ? scriptKeywords : extractScriptKeywords(guidesText))
    .map((k) => String(k).trim())
    .filter(Boolean)
    .slice(0, 120);
  const glossaryNote = `\n\nGLOSARIUM BRI & KATA KUNCI SKRIP (ALAT BANTU DENGAR — BUKAN UNTUK MENGARANG ATAU MENGOREKSI ANGKA):
${BRI_GLOSSARY_HINTS}
Kata kunci yang wajib didengarkan ekstra teliti pada audio ini (produk/nama/nominal berpotensi mirip bunyi — tulis PERSIS yang terdengar; daftar ini hanya pengingat agar tidak salah dengar/membulatkan angka, BUKAN izin menambah kata atau menimpa angka audio dengan angka skrip): ${keywords.length > 0 ? keywords.join(', ') : '(tidak ada kata kunci terekstrak dari skrip)'}`;
  const longNote =
    durationSeconds && durationSeconds >= 180
      ? `\n\n[CATATAN AUDIO PANJANG (${Math.round(durationSeconds / 60)} menit): Dengarkan dari 00:00 hingga detik terakhir audio tanpa melewatkan dialog; jangan berhenti, meringkas, atau memotong bagian tengah/akhir setelah transaksi inti selesai.]`
      : '';
  const vocalNote = isolateVoice
    ? `\n- Abaikan suara latar & adzan: fokuskan hanya pada percakapan langsung petugas BRI dan nasabah pada audio; abaikan adzan/pengeras suara masjid, pengumuman ruangan, kendaraan, atau obrolan di luar percakapan. Segmen yang tertutup total tulis "(tidak terdengar jelas)" — jangan mengarang penggantinya.`
    : '';

  return `AUDIO-ONLY PASS — TRANSKRIPSI 100% DARI AUDIO (TANPA FRAME/SKRIP).
Anda adalah transkripsionis audio roleplay layanan Bank Rakyat Indonesia (BRI). Pada pass ini Anda HANYA mendengarkan track audio yang dilampirkan (audio murni, tanpa gambar) dan menuliskan kata yang benar-benar terdengar. Anda DILARANG menebak dari skrip, mengarang, menyalin dari ingatan, atau menambal dialog berdasarkan dugaan alur.

KOSAKATA SKRIP SEBAGAI ALAT BANTU DENGAR (SEEDED TERMS — BUKAN SUMBER DIALOG):
Kumpulan panduan/skrip resmi berikut hanya dipakai untuk mengenali istilah produk BRI, nama orang, nominal khas, dan frasa wajib yang mirip bunyinya, agar kata yang memang terdengar jelas tidak salah dengar. DILARANG menyalin baris skrip yang tidak terdengar ke transkrip dan DILARANG mengautokoreksi angka/nama berdasarkan teks ini:
[B] KUMPULAN FILE PANDUAN / SKRIP RESMI:
${(guidesText || '').trim() || '(tidak ada file panduan yang dilampirkan)'}${glossaryNote}

OUTPUT WAJIB berupa teks terstruktur (BUKAN JSON):

## TRANSKRIP AUDIO VERBATIM (KRONOLOGIS)
- Tulis SELURUH ucapan yang benar-benar terdengar dari awal audio sampai detik terakhir audio, berurutan, setiap baris diawali timestamp [MM:SS] pada timeline audio/video asli (offset chunk konkret, bila audio ini potongan video, dicantumkan pada DATA DINAMIS di akhir prompt).
- DENGARKAN SAMPAI DETIK TERAKHIR: tetap transkripsikan kata-per-kata baris penutup/perpisahan yang terdengar (mis. "terima kasih", "ada lagi yang bisa dibantu", "hati-hati di jalan", salam penutup) pada timestamp-nya; jangan mengarang baris penutup yang tidak terdengar.
- Format tiap baris: [MM:SS] Peran: "isi ucapan persis yang terdengar". Label peran pembicara: Satpam/GM, Teller, CS, Universal Banker, atau Nasabah (sertakan sapaan Bapak/Ibu/Mas/Mbak bila terdengar).
- Transkripsikan PERSIS kata, angka, nama, nominal rupiah, dan digit yang terdengar. DILARANG KERAS mengautokoreksi angka/nama dari skrip di atas, judul, atau ekspektasi alur. Dengarkan ekstra teliti akhiran angka bahasa Indonesia seperti "lima puluh", "dua puluh", "lima ratus", dan "lima ribu", dan tulis nominal apa adanya (mis. audio menyebut "enam belas juta tiga ratus lima puluh ribu" -> '16.350.000').
- KEKETATIFAN FONETIK ANGKA, SATUAN & NAMA (WAJIB — DILARANG MENGIRA): Dengarkan ulang secara fonetis per suku kata/digit sebelum menulis angka atau nama; dilarang membulatkan, menebak, atau mengoreksi dari skrip.
  - Nominal rupiah: tuliskan persis digit yang terdengar incl. akhiran "lima puluh", "dua puluh", "lima ratus", "lima ribu" (mis. enam belas juta tiga ratus lima puluh ribu -> '16.350.000', jangan dibulatkan ke '16.300.000'); verifikasi hitung pecahan (lembar × pecahan = total) terhadap angka literal yang terdengar.
  - Gram & rate/tarif: dengarkan angka beserta satuannya — berat dalam gram (mis. "5 gram", "10 gram") dan rate/tarif/persentase (mis. suku bunga/rate sekian % per tahun); jangan tertukar antara gram dan nominal rupiah, dan jangan menebak rate yang tidak terdengar jelas.
  - Tanggal: dengarkan hari, bulan, dan tahun secara lengkap (mis. "tiga belas Desember dua ribu dua puluh enam"); tulis tanggal persis yang terucap, jangan mengisi dari kalender/skrip bila bunyinya tidak jelas.
  - Nama nasabah (dan nama pegawai): eja per bunyi/suku kata persis seperti yang terucap; dilarang mengganti nama nasabah dengan nama dari skrip/nametag bila nama itu tidak benar-benar terdengar.
  - Bila nominal rupiah, gram/rate, tanggal, atau nama nasabah tidak terdengar jelas karena bising, tulis persis "[tidak terdengar jelas]" pada bagian/ts tersebut — JANGAN menebak angka/nama pengganti.
- Jika suatu segmen benar-benar tidak dapat didengar (tertutup bising/adzan/terputus), tulis "(tidak terdengar jelas)" pada timestamp tersebut. Jangan mengarang kata/kalimat. Khusus untuk bunyi yang tertutup bising, output persis "[tidak terdengar jelas]" — dilarang mengarang isi segmen tersebut.
- Istilah khas BRI (BRImo, IKD, Form WIC, Simpedes, BritAma, QRIS, KUR, Kupedes, Satpam/GM, Teller, CS, Universal Banker) hanya untuk memetakan kata yang memang terdengar jelas, BUKAN untuk menambah kata yang tidak diucapkan.${vocalNote}${auditMode === 'visual_inspection' ? `\n- MODE VISUAL_INSPECTION: bila audio HANYA berisi musik latar tanpa narasi/dialog, tulis tepat satu baris [MM:SS] Peserta: "(hanya musik latar, tanpa narasi/dialog)" dan jangan mentranskripsikan musik atau mengarang dialog; bila ada narasi/dialog/penjelasan yang terdengar, transkripsikan verbatim seperti biasa.` : ''}

ATURAN AUDIO-ONLY PASS:
- Jangan melaporkan gestur/postur/objek, jangan menilai benar/salah terhadap skrip, dan jangan membuat temuan (findings). Cukup laporkan apa yang terdengar, verbatim [MM:SS], dari awal sampai akhir audio.${offsetSec > 0 ? `\n\n[DATA DINAMIS CHUNK — per-potongan, BUKAN bagian transkrip statis]${offsetNote}` : ''}${longNote}`;
}

export interface TranscriptPolishOptions {
  guidesText?: string;
  scriptKeywords?: string[];
  startSec?: number;
  endSec?: number;
  targetStartSec?: number;
  targetEndSec?: number;
}

export type TranscriptPolishInput =
  | string
  | ({ deepgramText?: string; text?: string; transcript?: string } & TranscriptPolishOptions);

/**
 * Membuat prompt pemoles transkrip STT (Deepgram/Whisper): memperbaiki ejaan fonetik,
 * tanda baca, dan label peran tanpa mengubah kata/timestamp, plus mengisi gap >8 detik.
 * Input: `deepgramInput` (teks STT atau objek teks + opsi) dan `options` rentang segmen.
 * Return: string prompt; rentang dan gap terdeteksi disuntikkan sebagai data dinamis di akhir.
 */
export function buildTranscriptPolishPrompt(
  deepgramInput: TranscriptPolishInput,
  options: string | TranscriptPolishOptions = {}
): string {
  const obj: TranscriptPolishOptions & { deepgramText?: string; text?: string; transcript?: string } =
    typeof deepgramInput === 'object' && deepgramInput !== null ? deepgramInput : {};
  const deepgramText = (
    typeof deepgramInput === 'string'
      ? deepgramInput
      : obj.deepgramText || obj.text || obj.transcript || ''
  ).trim();
  const opts: TranscriptPolishOptions =
    typeof options === 'string' ? { guidesText: options } : options;
  const guidesText = opts.guidesText || obj.guidesText || '';
  const startSec = opts.startSec ?? obj.startSec;
  const endSec = opts.endSec ?? obj.endSec;
  const targetStartSec = opts.targetStartSec ?? obj.targetStartSec;
  const targetEndSec = opts.targetEndSec ?? obj.targetEndSec;
  const keywords = (opts.scriptKeywords || obj.scriptKeywords || extractScriptKeywords(guidesText))
    .map((k) => String(k).trim())
    .filter(Boolean)
    .slice(0, 120);
  const fmtTs = (sec: number): string => {
    const total = Math.max(0, Math.floor(sec));
    return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
  };
  const hasTargetWindow =
    Number.isFinite(targetStartSec) &&
    Number.isFinite(targetEndSec) &&
    (targetEndSec as number) > (targetStartSec as number);
  const rangeNote =
    (Number.isFinite(startSec) && Number.isFinite(endSec) && (endSec as number) > (startSec as number)
      ? `\nRentang segmen ini: detik ${startSec} sampai ${endSec} pada timeline video asli. Timestamp pada teks STT sudah absolut — pertahankan persis, jangan dihitung ulang dari 00:00.`
      : '') +
    (hasTargetWindow
      ? `\nRentang target yang diminta user: [${fmtTs(targetStartSec as number)}]–[${fmtTs(targetEndSec as number)}] (detik ${targetStartSec}–${targetEndSec}). Audio dan STT di luar rentang itu hanya konteks; pada output, kembalikan HANYA baris dialog yang terjadi di dalam rentang target [${fmtTs(targetStartSec as number)}]–[${fmtTs(targetEndSec as number)}].`
      : '');
  // Gap >8 detik dideteksi deterministik dari timestamp Deepgram [MM:SS]
  // (termasuk awal/akhir chunk bila rentang segmen diketahui) agar Gemini
  // tidak perlu menghitung selisih timestamp sendiri.
  const stamps: number[] = [];
  for (const m of deepgramText.matchAll(/\[(\d+):(\d{2})\]/g)) {
    stamps.push(Number(m[1]) * 60 + Number(m[2]));
  }
  const gapRanges: string[] = [];
  if (stamps.length === 0) {
    if (Number.isFinite(startSec) && Number.isFinite(endSec) && (endSec as number) - (startSec as number) > 8) {
      gapRanges.push(`seluruh chunk [${fmtTs(startSec as number)}]–[${fmtTs(endSec as number)}]`);
    }
  } else {
    if (Number.isFinite(startSec) && stamps[0] - (startSec as number) > 8) {
      gapRanges.push(
        `awal chunk [${fmtTs(startSec as number)}]–[${fmtTs(stamps[0])}] (sebelum timestamp Deepgram pertama)`
      );
    }
    for (let i = 1; i < stamps.length; i++) {
      if (stamps[i] - stamps[i - 1] > 8) {
        gapRanges.push(
          `antara [${fmtTs(stamps[i - 1])}] dan [${fmtTs(stamps[i])}] (${stamps[i] - stamps[i - 1]} detik)`
        );
      }
    }
    if (Number.isFinite(endSec) && (endSec as number) - stamps[stamps.length - 1] > 8) {
      gapRanges.push(
        `akhir chunk [${fmtTs(stamps[stamps.length - 1])}]–[${fmtTs(endSec as number)}] (sesudah timestamp Deepgram terakhir)`
      );
    }
  }
  const gapNote =
    gapRanges.length > 0
      ? `\nGap >8 detik yang terdeteksi dari timestamp STT (wajib diperiksa pada audio): ${gapRanges.join('; ')}.`
      : '';

  return `POLISH TRANSKRIP STT — FORMATTER EJAAN & PERAN + PENGISI GAP >8 DETIK (BUKAN TRANSKRIPSI BARU, KECUALI PADA GAP >8 DETIK).
Anda adalah formatter transkrip roleplay layanan Bank Rakyat Indonesia (BRI). Anda menerima (A) audio/chunk yang dilampirkan dan (B) teks verbatim STT (Groq Whisper / Deepgram) di bawah. Teks STT adalah GROUND TRUTH dan skeleton verbatim: untuk semua baris STT yang ada, kata yang diucapkan, urutan kata, angka/nama/nominal, dan timestamp [MM:SS] padanya adalah sumber kebenaran. Audio dipakai untuk memeriksa bunyi kata yang ejaannya salah pada teks STT serta membedakan suara dan giliran bicara Petugas vs Nasabah. Tugas Anda HANYA: (1) memperbaiki salah eja fonetik, (2) mengubah teks mentah/ALL-CAPS menjadi Bahasa Indonesia yang bersih (kapitalisasi kalimat, tanda baca, tanpa huruf kapital semua), (3) memberi label peran Petugas vs Nasabah dari audio & konteks, (4) memisahkan giliran bicara yang tergabung dalam satu baris STT, dan (5) HANYA pada gap >8 detik (lihat aturan khusus di bawah), mentranskripsikan ucapan jelas yang terlewat STT dari audio yang dilampirkan dan menyisipkan baris-baris itu pada posisi kronologis yang benar.

ATURAN KETAT — ANTI-HALUSINASI (WAJIB):
- DILARANG KERAS berhalusinasi: jangan mengarang, menambal, atau memasukkan nama, kata, angka, atau kalimat yang TIDAK diucapkan pada segmen/audio ini dan tidak ada pada teks STT segmen ini — kecuali baris sisipan gap >8 detik yang kata-katanya jelas terdengar pada audio sesuai aturan gap di bawah. Jangan menyalin baris skrip/panduan yang tidak terdengar.
- DUAL-STT: bila teks STT berisi "[TRANSKRIP A — DEEPGRAM NOVA-3]" dan "[TRANSKRIP B — GROQ WHISPER]", pakai timestamp dan giliran bicara Deepgram sebagai kerangka utama, sambil memeriksa kata Bahasa Indonesia, angka/nominal, dan istilah BRI terhadap Groq Whisper dan bunyi audio terlampir — tetap verbatim ketat, jangan pernah mengarang kata.
- Pertahankan semua ucapan STT yang ada sebagai skeleton: jangan menambah (di luar baris sisipan gap >8 detik), menghapus, menggabungkan, atau mengurutkan ulang ucapan STT; jangan mengubah nominal rupiah, tanggal, nama, atau digit yang tertulis pada teks STT kecuali bunyinya pada audio jelas merupakan kata lain yang sama bunyinya (salah eja fonetik).
- Jika teks STT menghasilkan kata atau nama diri yang tidak masuk akal / jelas bertentangan dengan bunyi audio aktual (misalnya kata kacau atau halusinasi di akhir klip atau bagian bising), percayai audio aktual di atas teks STT dan perbaiki sesuai ucapan yang benar-benar terdengar.
- Bila bunyi/ejaan meragukan, pertahankan kata dari teks STT apa adanya atau tulis "[tidak terdengar jelas]" pada bagian itu — jangan menebak pengganti.

PENGISIAN GAP PANJANG >8 DETIK (WAJIB DIPERIKSA — SATU-SATUNYA IZIN MENAMBAH BARIS):
- Periksa setiap gap > 8 detik (lebih dari 8 detik): (a) antara dua timestamp Deepgram berurutan yang selisihnya >8 detik, (b) di awal chunk — dari awal audio/rentang segmen sampai timestamp Deepgram pertama, dan (c) di akhir chunk — dari timestamp Deepgram terakhir sampai akhir audio/rentang segmen. Daftar gap terdeteksi pada segmen ini dicantumkan pada DATA DINAMIS di akhir prompt (setelah teks STT) agar prefix statis prompt tetap identik untuk cache.
- Pada setiap gap tersebut, dengarkan audio pada intervalnya. Bila ada ucapan yang JELAS terdengar dan terlewat oleh Deepgram, transkripsikan kata demi kata dari audio, tentukan Petugas vs Nasabah dari suara aktual dan konteks percakapan, lalu sisipkan sebagai baris baru berformat [MM:SS] Petugas: "..." atau [MM:SS] Nasabah: "..." pada posisi urutan kronologis yang benar (di antara baris skeleton di sekitarnya, atau sebelum baris pertama / sesudah baris terakhir). Timestamp baris sisipan adalah waktu mulai ucapan itu pada timeline absolut — perkirakan dari posisi bunyinya di antara timestamp Deepgram di sekitarnya (atau dari rentang segmen bila diketahui); jangan menghitung ulang dari 00:00 bila rentang segmen diketahui.
- Bila dalam satu gap ada dua pembicara atau beberapa giliran bicara, pisahkan menjadi satu baris per giliran bicara, masing-masing dengan timestamp dan label Petugas/Nasabah sendiri, tetap dalam urutan kronologis.
- Bila pada gap terdengar ada ucapan tetapi teredam/bising sehingga kata-katanya tidak jelas, sisipkan tepat satu baris [MM:SS] Petugas: "[tidak terdengar jelas]" atau [MM:SS] Nasabah: "[tidak terdengar jelas]" (label peran ditentukan dari suara/konteks bila dapat ditentukan) — jangan menebak isi kata yang teredam itu.
- Bila gap benar-benar senyap atau hanya berisi musik/bising tanpa ucapan, jangan sisipkan apa pun. Jangan menyisipkan baris untuk gap <=8 detik, dan jangan menambahkan kata apa pun di luar aturan gap ini.
- KETAT ANTI-TEBAKAN UNTUK BARIS SISIPAN: hanya kata yang benar-benar jelas terdengar pada audio yang boleh ditulis. DILARANG KERAS menebak atau mengarang nama, nominal, tanggal, angka, atau kalimat pada baris sisipan; jangan melengkapi dari skrip/panduan/konteks. Bagian yang tidak jelas ditulis "[tidak terdengar jelas]", bukan tebakan. Jangan menduplikasi ucapan yang sudah ada pada baris Deepgram di sekitar gap.

PERBAIKAN EJAAN FONETIK (hanya kata yang memang terdengar mirip):
- Petakan salah eja fonetik Deepgram ke istilah BRI yang benar bila bunyinya cocok, mis. \`MANG BRI\` -> \`Bank BRI\`, \`BERTERISASI\`/\`BERTERISASI\` -> \`bertransaksi\`.
- Istilah inti BRI yang wajib dikenali dari bunyinya: Bank BRI, bertransaksi, BRImo, Reksadana, Tabungan Emas. Contoh istilah/glosarium tambahan hanya alat bantu dengar, BUKAN izin menambah kata:
${BRI_GLOSSARY_HINTS}
Kata kunci skrip (alat bantu dengar saja): ${keywords.length > 0 ? keywords.join(', ') : '(tidak ada)'}

FORMAT OUTPUT (WAJIB):
- Keluarkan HANYA baris transkrip yang sudah dipoles — tanpa penjelasan, tanpa JSON, tanpa temuan/findings, tanpa mengulang teks ALL-CAPS mentah Deepgram.
- Satu baris per giliran bicara dengan format: [MM:SS] Peran: "isi ucapan dengan ejaan & tanda baca bersih". Pertahankan timestamp [MM:SS] dari teks Deepgram; bila satu baris Speaker N Deepgram menggabungkan dua pembicara (mis. petugas bertanya lalu nasabah menjawab dalam satu baris yang sama), pisahkan menjadi entri Petugas dan Nasabah terpisah dengan timestamp [MM:SS] yang akurat sesuai audio. Baris sisipan gap >8 detik memakai format yang sama ([MM:SS] Petugas/Nasabah: "...") dan ditempatkan dalam urutan kronologis di antara baris Deepgram di sekitarnya.
- Jangan mengunci satu nomor Speaker N ke satu peran saja di seluruh output (diarisasi Deepgram sering menggabungkan kedua pembicara ke nomor Speaker yang sama). Tentukan Petugas vs Nasabah untuk setiap ucapan — termasuk ucapan pada baris sisipan gap — berdasarkan suara aktual di audio dan konteks percakapan: Petugas = pegawai BRI yang melayani; Nasabah = pihak yang dilayani (termasuk respons singkat seperti "Ada, Mbak", "Sudah cukup, Mbak", atau pertanyaan/konfirmasi dari nasabah wajib dilabeli Nasabah). Jangan menciptakan label peran ketiga dan jangan mengganti nama orang dengan nama dari skrip.
- Ubah seluruh teks ALL-CAPS menjadi kalimat Bahasa Indonesia normal (huruf kapital hanya di awal kalimat dan nama/istilah khusus seperti Bank BRI, BRImo), tambahkan tanda baca yang wajar, dan jangan menerjemahkan/menulis ulang makna ucapan.

[B] TEKS VERBATIM STT (GROUND TRUTH — JANGAN DITIMPA TEKS MENTAH/ALL-CAPS INI PADA OUTPUT):
${deepgramText || '(teks STT kosong)'}${gapNote || rangeNote ? `\n\n[DATA DINAMIS SEGMEN — rentang/gap segmen ini, BUKAN bagian transkrip]${gapNote}${rangeNote}` : ''}`;
}

/**
 * Membuat prompt PASS 2 (audit skrip berbasis teks): menggabungkan observasi Pass 1
 * dengan panduan/skrip resmi menjadi satu objek GeminiEvalJson final.
 * Input: `pass1Output`, `guidesText`, dan `options` (durasi, compact, catatan auditor,
 * memori koreksi, auditMode). Return: string prompt teks-only; video tidak dikirim ulang.
 */
export function buildPass2AuditPrompt(
  pass1Output: string,
  guidesText: string,
  options: Pass2AuditOptions = {}
): string {
  const { durationSeconds, compact = false, auditorNotes, learningContext, auditMode: auditModeHint } = options;
  const auditModeNote = auditModeHint
    ? `\n- MODE AUDIT (Stage 1): Petunjuk klasifikasi awal panduan ini adalah "${auditModeHint}". Putuskan "auditMode" final dari isi panduan teks dan gambar yang dilampirkan (roleplay = terutama dialog/layanan; visual_inspection = terutama inspeksi fisik/objek/kondisi; hybrid = keduanya substantif) dan tulis sebagai field JSON PERTAMA. Tag setiap poin "scriptChecklist" dengan "evidenceType": "VISUAL", "AUDIO", "VISUAL+AUDIO", atau "NON_VIDEO" (hal yang tidak dapat dibuktikan dari audio/video, mis. bau/aroma, suhu AC ruangan, uji kunci/kekencangan fisik bila tidak ditunjukkan pada video). Pada visual_inspection (dan porsi inspeksi hybrid), prioritaskan bukti visual frame-demi-frame; poin dialog/SLA hanya dinilai bila panduan memuatnya, dan bila Stage 5 hanya berisi musik latar tanpa narasi/dialog JANGAN menilai dialog/SLA hilang. Poin NON_VIDEO yang tidak ditunjukkan video: "met": false, "timestamp": "", "reasoning": "Tidak dapat diverifikasi dari video" — tanpa findings/whatsappLines untuk poin itu dan tanpa menurunkan aiAccuracyScore; bila poin NON_VIDEO ditunjukkan eksplisit di kamera (mis. uji kunci terlihat), nilai dari bukti visual tersebut.`
    : `\n- MODE AUDIT (Stage 1): Klasifikasikan panduan ini ke dalam "auditMode" (field JSON PERTAMA): "roleplay" (terutama dialog/layanan), "visual_inspection" (terutama inspeksi fisik/objek/kondisi), atau "hybrid" (keduanya substantif). Tag setiap poin "scriptChecklist" dengan "evidenceType": "VISUAL", "AUDIO", "VISUAL+AUDIO", atau "NON_VIDEO" (mis. bau/aroma, suhu AC ruangan, uji kunci/kekencangan fisik bila tidak ditunjukkan pada video). Pada visual_inspection, prioritaskan bukti visual; hanya nilai dialog/SLA bila panduan memuatnya, dan musik latar saja pada Stage 5 bukan kegagalan dialog/SLA. Poin NON_VIDEO yang tidak ditunjukkan video: "met": false, "timestamp": "", "reasoning": "Tidak dapat diverifikasi dari video", tanpa findings/whatsappLines dan tanpa menurunkan aiAccuracyScore.`;
  const auditorNote = String(auditorNotes || '').trim().slice(0, 4000);
  const auditorNoteSection = auditorNote
    ? `\n\n[CATATAN KHUSUS AUDITOR — ATURAN PENILAIAN WAJIB (MANDATORY GRADING RULES)]\nAuditor menetapkan aturan berikut dan Anda WAJIB menerapkannya pada grading (scriptChecklist, findings, slaStatus, whatsappLines) di atas toleransi default bila dinyatakan eksplisit di sini. Catatan ini TIDAK boleh membuat Anda mengarang dialog/bukti yang tidak ada pada observasi Tahap 1:\n${auditorNote}`
    : '';
  const learning = String(learningContext || '').trim().slice(0, 4000);
  const learningContextSection = learning
    ? `\n\n[MEMORI KOREKSI AUDITOR — FEW-SHOT & POLA TIM]\nTerapkan memori koreksi berikut sebagai preseden penilaian yang konsisten dengan keputusan auditor terdahulu (terutama pada poin yang sama); memori ini TIDAK boleh membuat Anda mengarang dialog/bukti yang tidak ada pada observasi Tahap 1:\n${learning}`
    : '';
  const observation = pass1Output || '';
  const longNote =
    durationSeconds && durationSeconds >= 180
      ? `\n[CATATAN VIDEO PANJANG (${Math.round(durationSeconds / 60)} menit): Jaga seluruh dialog penting pada "transcript" tetap utuh dari awal sampai akhir; ringkas hanya catatan gestur agar JSON selesai dan tidak terpotong.]`
      : '';
  const compactNote = compact
    ? `\n[PENTING: Buat "transcript" sangat ringkas maksimal 15 poin, "findings" to the point, dan "fullReport" maksimal 3 paragraf agar JSON tidak terpotong; "scriptChecklist" tetap wajib lengkap untuk seluruh poin skrip; dalam mode ringkas pun baris Closing/Farewell di detik terakhir (mis. "hati-hati di jalan" bila wajib di skrip) tetap wajib dipertahankan di dalam batas itu pada "transcript" dan "scriptChecklist", jangan dibuang.]`
    : '';

  const durationNote =
    durationSeconds && Number.isFinite(durationSeconds)
      ? `\n\n[DATA DINAMIS VIDEO — metadata per-video, BUKAN bagian observasi] Durasi total video: ${formatDuration(durationSeconds)} (${Math.round(durationSeconds)} detik); seluruh timestamp tidak boleh melebihi durasi ini dan "total MM:SS" pada slaStatus memakai angka ini.`
      : '';

  // Urutan cache Gemini: prefix STATIS (panduan [B] + glosarium + aturan rubrik + few-shot koreksi)
  // selalu mendahului data dinamis per-video (observasi [A] + metadata durasi di akhir).
  return `TAHAP 2 DARI 2 — AUDIT KESESUAIAN SKRIP (TEKS SAJA, TANPA VIDEO).
Anda menerima (B) kumpulan file panduan/skrip resmi dan (A) hasil observasi video murni dari Tahap 1 (Visual/Movement Pass + Audio-Only Pass). Lakukan audit skrip HANYA berdasarkan kedua bahan ini, dengan mengikuti SELURUH aturan evaluasi pada system instruction. Bagian [B] panduan berikut adalah bahan statis yang sama untuk semua video pada kumpulan panduan yang sama; observasi per-video [A] ditempatkan PALING AKHIR pada prompt ini bersama metadata dinamisnya.

[B] KUMPULAN FILE PANDUAN / SKRIP RESMI (statis per kumpulan panduan; panduan gambar/foto checklist, bila ada, dilampirkan sebagai bagian gambar pada prompt ini dan WAJIB dibaca sebagai bagian dari [B]):
${guidesText.trim() || '(tidak ada file panduan teks yang dilampirkan)'}

GLOSARIUM BRI (statis — alat bantu dengar/istilah saja, BUKAN sumber dialog/angka; transkrip dan bukti tetap literal dari observasi [A]):
${BRI_GLOSSARY_HINTS}

ATURAN WAJIB TAHAP 2:
- SCENARIO LOCK (WAJIB, sebelum mengisi "scriptChecklist"): Identifikasi dan kunci TEPAT SATU peran + skenario/sheet persis dari [B] yang cocok dengan observasi [A], lalu tulis persis pada "guideFile". "scriptChecklist", "findings", "slaStatus", dan "whatsappLines" HANYA dari peran+skenario/sheet terkunci itu — abaikan sepenuhnya (strictly ignore) poin checklist milik sheet/skenario/peran lain di [B]; dilarang mencampur/menggabungkan skenario atau menuntut poin skenario lain. Bila tidak ada skenario yang cocok di [B], set "isMismatch": true, jangan memilih skenario terdekat.
- SUBSTANTIVE MATCHING / intent-substance (WAJIB): Nilai "scriptChecklist" dari maksud/substansi poin, bukan kesamaan kata-per-kata — variasi diksi/frasa/sinonim/urutan dengan makna wajib sama (dan fakta wajib nominal/nama/produk/langkah sama) adalah met: true; honorifik nasabah dinamis sesuai sosok di [A] (Bapak/Ibu/Mas/Mbak, termasuk bila redaksi skrip generik/berbeda) juga met: true. Dilarang membuat item "findings" kecuali poin persis yang hilang/salah itu benar-benar absent or contradicted (tidak ada atau bertentangan) di observasi [A]; bila substansinya ada di [A] dengan redaksi berbeda, tandai met: true dan jangan jadikan "findings".
- Hasil observasi Tahap 1 adalah SATU-SATUNYA sumber kebenaran isi video. DILARANG menambah, mengarang, atau "memperbaiki" dialog yang tidak ada pada observasi.${auditModeNote}
- Bandingkan setiap poin wajib skrip (langkah alur, nama, KTP/IKD, info antrean/produk, nominal, gestur, larangan cut/membaca skrip, SLA) terhadap observasi secara titik per titik, dengan perhatian khusus pada tiga kelompok: Opening/Pembuka, Core Transaction/Transaksi Inti, dan Closing/Farewell/Penutup-Perpisahan.
- Gunakan "transcript" dari observasi Tahap 1 (rapikan format [MM:SS] + peran) dan tambahkan temuan ber-timestamp yang benar-benar didukung bukti observasi. Pertahankan baris penutup/perpisahan di akhir observasi (mis. "terima kasih", "ada lagi yang bisa dibantu", "hati-hati di jalan") dalam "transcript" final; jangan memotongnya.
- Terapkan penilaian substantif/anti-nitpicking sesuai aturan: toleransi diksi/sinonim/urutan selama poin wajib tersampaikan, dan toleransi audio kurang jelas/aksen daerah.
- Jika video/roleplay tidak cocok dengan panduan yang diunggah, set "isMismatch": true dan isi "mismatchReason".
- JANGAN mengembalikan "Tidak ada revisi, sudah sesuai semua kriteria." bila masih ada nama/nominal/langkah wajib yang terlewat atau salah.
- TARGETED RE-VERIFY (Stage 7, maks 1x): Setelah "scriptChecklist" dan "findings" selesai, tentukan "needsReverify" dan "reverifyRanges". Set "needsReverify": true bila ada poin scriptChecklist yang "met": false ATAU bukti suatu poin terasa salah dengar (misheard) / meragukan dari transkrip audio — misalnya reasoning "(tidak terdengar jelas)", nominal/nama yang bertentangan antarbaris, atau angka yang mirip bunyinya — sehingga perlu didengarkan ulang sekali pada rentangnya. Untuk setiap kasus seperti itu isi "reverifyRanges" dengan { "startSec": detikMulai, "endSec": detikSelesai, "reason": "poin/nominal/nama yang gagal atau terasa salah dengar" } memakai detik pada timeline video asli (startSec < endSec; sertakan konteks secukupnya di sekeliling bukti, mis. beberapa detik sebelum-sesudah). Set "needsReverify": false dan "reverifyRanges": [] bila semua poin terverifikasi jelas. "reverifyRanges" adalah sinyal audit internal untuk satu kali pengecekan ulang audio terarget — DILARANG memasukkan alasan reverify/artikulasi/audio kurang jelas ke "whatsappLines", dan diagnosis akhir tetap dari hasil cross-check ini.
- CONFIDENCE PER TEMUAN (WAJIB): Setiap item "findings" WAJIB menyertakan "confidence": "verified" hanya bila didukung kutipan transkrip audio yang jelas atau bukti visual yang jelas pada timestamp itu; "uncertain" bila bersumber dari audio kurang jelas/"(tidak terdengar jelas)", visual terhalang/oklusi, lip-sync tanpa bunyi jelas, atau bukti meragukan. Jangan menandai "verified" untuk temuan yang buktinya ragu.
- SLA MATEMATIKA KETAT: Hitung durasi inti secara matematis: core = total durasi video − detik idle sebelum greeting − durasi segmen edukasi produk; 0 ≤ core ≤ total. Seluruh timestamp [MM:SS] pada "transcript", "findings", dan "scriptChecklist" DILARANG melebihi total durasi video. Tulis slaStatus sebagai "LULUS SLA / MELEBIHI SLA (core MM:SS, total MM:SS / batas maksimal MM:SS)" dengan verdict sesuai perbandingan core terhadap batas maksimal. Pengecualian mode visual_inspection (dan hybrid untuk porsi inspeksi): bila panduan tidak memuat batas SLA, JANGAN mengarang batas — tulis slaStatus sebagai "TIDAK ADA BATAS SLA DI PANDUAN (total MM:SS)".
- AI ACCURACY SCORE JUJUR (1-100): Isi "aiAccuracyScore" (integer 1-100) dan "aiAccuracyReason" TEPAT SATU KALIMAT. Skor HARUS diturunkan secara jujur bila ada segmen audio/visual tidak jelas, proporsi temuan "uncertain" yang besar, koreksi timestamp/SLA, atau mismatch pada re-verify Stage 7; jangan beri 100 bila ada keraguan bukti. Skor akhir akan dihitung ulang secara deterministik pada post-validasi.
- QUOTE-THEN-SCORE: Setelah "auditMode", field "scriptChecklist" WAJIB diisi lebih dulu dengan mengaudit SETIAP poin wajib skrip satu per satu — SEBELUM menulis "transcript", "findings", "slaStatus", "whatsappLines", dan "fullReport". Setiap item WAJIB memakai urutan field persis { "point": poin skrip, "quote_verbatim": kutipan persis ucapan/bukti dari observasi [A], "timestamp": "MM:SS", "speaker": pembicara/pelaku kutipan, "reasoning": alasan substantif terpenuhi/tidak, "met": true/false, "evidenceType": "VISUAL|AUDIO|VISUAL+AUDIO|NON_VIDEO" }: kutip DULU pada "quote_verbatim" (verbatim dari [A]; bukti visual murni: observasi visual persis; poin tidak muncul/NON_VIDEO tak ditunjukkan: "" — jangan mengarang kutipan), lalu "timestamp" dan "speaker" (Satpam/GM | Teller | CS | Universal Banker | Nasabah, termasuk honorifik dinamis Bapak/Ibu/Mas/Mbak sesuai sosok nasabah bila terdengar; "" untuk visual murni/NON_VIDEO), barulah "reasoning" dan terakhir status "met" — DILARANG menentukan "met" sebelum "quote_verbatim" diisi jujur. Turunkan "findings" hanya dari poin yang "met": false, dengan urutan yang sama: "quote_verbatim" -> "time" -> "speaker" -> "wrong" -> "shouldBe" -> "confidence"; poin yang "met": true tidak boleh menjadi temuan. Dalam "scriptChecklist" WAJIB ekstrak dan verifikasi secara eksplisit dan terpisah ketiga kelompok Opening (sapaan/greeting awal), Core Transaction (langkah/detail/gestur inti), dan Closing/Farewell (frasa penutup dari baris PALING BAWAH skrip/panduan — khususnya baris wajib seperti "hati-hati di jalan", "terima kasih", atau "ada lagi yang bisa dibantu" bila tercantum di panduan). Item Closing/Farewell WAJIB ada sebagai poin tersendiri; bila frasa penutup wajib dari baris bawah itu tidak terucap/terbukti di observasi Tahap 1, tandai "met": false (sehingga turun menjadi temuan) dan DILARANG menyatakan sudah sesuai semua kriteria.
${auditorNoteSection}${learningContextSection}

FORMAT OUTPUT: SATU objek JSON valid (tanpa teks di luar JSON) dengan field persis berikut:
{
  "auditMode": "roleplay | visual_inspection | hybrid",
  "scriptChecklist": [
    { "point": "Poin wajib skrip", "quote_verbatim": "Kutipan persis ucapan/bukti dari observasi [A] (kosong bila poin tidak muncul/NON_VIDEO tidak ditunjukkan)", "timestamp": "MM:SS", "speaker": "Teller | CS | Satpam/GM | Universal Banker | Nasabah", "reasoning": "Alasan substantif terpenuhi/tidak berdasarkan kutipan di atas; untuk NON_VIDEO yang tidak ditunjukkan tulis persis: Tidak dapat diverifikasi dari video", "met": true, "evidenceType": "VISUAL | AUDIO | VISUAL+AUDIO | NON_VIDEO" }
  ],
  "isMismatch": false,
  "mismatchReason": "",
  "role": "Satpam/GM | Teller | Customer Service | Universal Banker",
  "guideFile": "Nama file & sheet/halaman acuan",
  "slaStatus": "LULUS SLA / MELEBIHI SLA (core MM:SS, total MM:SS / batas maksimal MM:SS)",
  "technicalStatus": "Ringkasan gestur wajib, full-body, eye contact, tanpa cut/membaca skrip",
  "transcript": [{ "time": "[MM:SS]", "role": "Satpam/GM | Teller | CS | Nasabah", "text": "Isi ucapan lengkap sesuai observasi" }],
  "findings": [{ "quote_verbatim": "Kutipan persis ucapan/bukti yang salah/hilang (kosong bila poin benar-benar tidak muncul)", "time": "MM:SS", "speaker": "Teller | CS | Satpam/GM | Universal Banker | Nasabah", "wrong": "Penjelasan singkat (reasoning)", "shouldBe": "Saran perbaikan sesuai skrip & sosok nasabah", "confidence": "verified | uncertain" }],
  "needsReverify": false,
  "reverifyRanges": [],
  "whatsappLines": ["Nama Peserta / Cabang / Unit Kerja", "MM:SS - Inti kesalahan/perbaikan"],
  "aiAccuracyScore": 85,
  "aiAccuracyReason": "Satu kalimat alasan skor akurasi AI (jujur: turun bila audio/visual tidak jelas, banyak temuan uncertain, atau re-verify mismatch)",
  "fullReport": "Ringkasan laporan lengkap evaluasi dalam Bahasa Indonesia"
}

[A] HASIL OBSERVASI VIDEO TAHAP 1 (SUMBER KEBENARAN AUDIO/VISUAL — data dinamis per-video, SELALU ditempatkan terakhir setelah prefix statis di atas):
${observation.trim() || '(observasi kosong)'}${durationNote}${longNote}${compactNote}`;
}

/** Penanda reasoning poin visual-murni pada Cabang A; mergePass2BranchResults menggantinya dengan bukti Cabang B (atau membuangnya bila B gagal). */
export const PASS2_VISUAL_PLACEHOLDER_REASONING = 'Menunggu bukti visual Branch B';

export interface Pass2VisualBranchOptions extends Pass2AuditOptions {
  /** Observasi visual Stage 3-4 (+ telemetri) sebagai bukti pendukung teks bagi Cabang B yang menonton video. */
  visualObservation?: string;
}

/**
 * Membuat prompt PASS 2 Cabang A (teks-only dari transkrip Stage 5): menilai kepatuhan
 * dialog, nominal/pecahan, honorifik, timing KTP/antrean, dan SLA.
 * Input: `transcriptText`, `guidesText`, dan `options` (durasi, catatan auditor, learning
 * context, hint). Return: string prompt yang meminta JSON tanpa `technicalStatus` (milik Cabang B);
 * poin visual-murni diisi placeholder untuk digantikan hasil Cabang B.
 */
export function buildPass2TextBranchPrompt(
  transcriptText: string,
  guidesText: string,
  options: Pass2AuditOptions = {}
): string {
  const { durationSeconds, compact = false, auditorNotes, learningContext, auditMode: auditModeHint, decisionHints } = options;
  const auditorNote = String(auditorNotes || '').trim().slice(0, 4000);
  const auditorNoteSection = auditorNote
    ? `\n\n[CATATAN KHUSUS AUDITOR — ATURAN PENILAIAN WAJIB (MANDATORY GRADING RULES)]\n${auditorNote}`
    : '';
  const learning = String(learningContext || '').trim().slice(0, 4000);
  const learningContextSection = learning
    ? `\n\n[MEMORI KOREKSI AUDITOR — FEW-SHOT & POLA TIM]\nTerapkan sebagai preseden penilaian yang konsisten; memori ini TIDAK boleh membuat Anda mengarang dialog yang tidak ada pada transkrip:\n${learning}`
    : '';
  const hintsJson = String(decisionHints || '').trim().slice(0, 2000);
  const decisionHintSection = hintsJson
    ? `\n\n[HINT PRA-CEK DECISION-2 (OPSIONAL — VERIFIKASI RINGKAS, BUKAN SUMBER KEBENARAN)]\nJSON: ${hintsJson}\nGunakan hint ini hanya sebagai titik awal untuk mempersingkat penalaran (peran, honorifik, KTP/IKD, info antrean, opening/closing). Bila hint bertentangan dengan bukti transkrip [A] atau panduan [B], ABAIKAN hint dan ikuti bukti. Hint tidak boleh menambah dialog/kutipan atau mengarang temuan.`
    : '';
  const durationNote =
    durationSeconds && Number.isFinite(durationSeconds)
      ? `\n\n[DATA DINAMIS VIDEO] Durasi total video: ${formatDuration(durationSeconds)} (${Math.round(durationSeconds)} detik); seluruh timestamp tidak boleh melebihi durasi ini dan "total MM:SS" pada slaStatus memakai angka ini.`
      : '';
  const longNote =
    durationSeconds && durationSeconds >= 180
      ? `\n[CATATAN VIDEO PANJANG (${Math.round(durationSeconds / 60)} menit): Jaga seluruh dialog penting pada "transcript" tetap utuh dari awal sampai akhir; ringkas hanya catatan gestur agar JSON selesai dan tidak terpotong.]`
      : '';
  const compactNote = compact
    ? `\n[PENTING: Buat "transcript" sangat ringkas maksimal 15 poin, "findings" to the point, dan "fullReport" maksimal 3 paragraf agar JSON tidak terpotong; "scriptChecklist" tetap wajib lengkap; baris Closing/Farewell di detik terakhir wajib dipertahankan pada "transcript" dan "scriptChecklist".]`
    : '';

  return `TAHAP 2 CABANG A DARI 2 — AUDIT TEKS-ONLY DARI TRANSKRIP (TANPA VIDEO).
Anda menerima (B) kumpulan file panduan/skrip resmi dan (A) transkrip Stage 5 (jalur utama gemini-transcribe-1, atau STT/Gemini audio-only sebagai fallback). Pada cabang ini Anda HANYA menilai bukti audio/transkrip: kepatuhan skrip dialog, nominal & pecahan uang, sapaan/honorifik dinamis, timing KTP/IKD dan info antrean, serta matematika SLA dari timestamp transkrip. Anda TIDAK menonton video: DILARANG menilai senyum, eye contact, namaste/berdiri, seragam, atau timer yang terlihat — poin visual-murni pada "scriptChecklist" WAJIB diisi sebagai placeholder persis dengan "reasoning": "${PASS2_VISUAL_PLACEHOLDER_REASONING}", "met": false, "quote_verbatim": "", "timestamp": "", "speaker": "" (merge hasil akan menggantinya dengan bukti Cabang B), dan DILARANG membuat "findings" untuk poin placeholder tersebut. Bila system instruction mewajibkan penilaian visual video, kewajiban itu TIDAK berlaku pada cabang teks ini untuk poin visual-murni.

[B] KUMPULAN FILE PANDUAN / SKRIP RESMI (statis per kumpulan panduan; panduan gambar/foto checklist, bila ada, dilampirkan sebagai bagian gambar pada prompt ini dan WAJIB dibaca sebagai bagian dari [B]):
${guidesText.trim() || '(tidak ada file panduan teks yang dilampirkan)'}

GLOSARIUM BRI (statis — alat bantu dengar/istilah saja, BUKAN sumber dialog/angka):
${BRI_GLOSSARY_HINTS}

ATURAN WAJIB CABANG A:
- SCENARIO LOCK + SUBSTANTIVE MATCHING: Kunci TEPAT SATU peran+skenario/sheet dari [B] yang cocok dengan [A] (abaikan skenario lain sepenuhnya); nilai poin dari maksud/substansi (diksi/sinonim/urutan berbeda dengan makna & fakta wajib sama = met: true). Bila tidak ada skenario cocok, set "isMismatch": true. Petunjuk awal mode audit Stage 1: "${auditModeHint || 'tidak ada — klasifikasikan dari [B]'}"; tulis "auditMode" final sebagai field JSON PERTAMA dan tag setiap poin dengan "evidenceType" (AUDIO untuk poin yang dinilai dari transkrip ini; VISUAL hanya untuk placeholder di atas; NON_VIDEO untuk hal yang prinsipnya tidak dapat dibuktikan dari audio/video).
- NOMINAL & PECAHAN (WAJIB TELITI): Cross-check setiap nominal rupiah yang terucap antara permintaan nasabah, konfirmasi/readback petugas, dan skrip [B]; hitung ulang matematika pecahan yang terucap (lembar x pecahan = total) dari angka literal transkrip. Dengarkan akhiran angka ("lima puluh", "dua puluh", "lima ratus", "lima ribu") tanpa membulatkan (mis. enam belas juta tiga ratus lima puluh ribu = 16.350.000, bukan 16.300.000). Selisih sekecil apa pun = temuan ber-timestamp dengan nominal salah vs benar; DILARANG menyatakan sesuai semua kriteria bila ada selisih.
- HONORIFIK DINAMIS: Sapaan Bapak/Ibu/Mas/Mbak dinilai sesuai sosok nasabah yang tersirat dari sapaan/dialog pada transkrip; greeting awal tanpa honorifik tetap sah bila honorifik sesuai sosok disebut pada dialog berikutnya. Saran perbaikan ("shouldBe") WAJIB memakai honorifik yang benar untuk sosok itu.
- TIMING KTP & ANTREAN: Catat timestamp [MM:SS] kapan KTP/IKD diminta/disebut petugas dan kapan info antrean (sisa antrean, tiket, QMS vs Non-QMS) disampaikan; poin wajib itu terpenuhi bila terucap pada momen mana saja selama alur transaksi pokok tidak terbalik. Penyebutan "KTP"/"KTP asli" sah untuk kewajiban KTP Fisik/IKD.
- TRANSCRIPT: Satu-satunya sumber kebenaran adalah transkrip [A]. Rapikan menjadi array "transcript" [MM:SS]+peran dari [A] apa adanya (buang tajuk pembungkus seperti "[TRANSKRIP A/B]"), termasuk baris penutup/perpisahan di akhir; DILARANG menambah/mengoreksi dialog, nama, atau nominal dari skrip/judul video.
- SLA MATEMATIKA KETAT: core = total durasi video - idle sebelum greeting - segmen edukasi produk (baca batasnya dari timestamp transkrip); 0 <= core <= total. Tulis slaStatus sebagai "LULUS SLA / MELEBIHI SLA (core MM:SS, total MM:SS / batas maksimal MM:SS)"; bila panduan mode visual_inspection tidak memuat batas SLA, tulis "TIDAK ADA BATAS SLA DI PANDUAN (total MM:SS)".
- QUOTE-THEN-SCORE: "scriptChecklist" WAJIB diisi lebih dulu (setelah "auditMode") untuk SETIAP poin skrip dalam kelompok Opening, Core Transaction, dan Closing/Farewell (frasa penutup baris paling bawah panduan sebagai poin tersendiri), dengan urutan field persis "point" -> "quote_verbatim" -> "timestamp" -> "speaker" -> "reasoning" -> "met" -> "evidenceType". "findings" hanya dari poin met:false yang dinilai dari transkrip (bukan placeholder visual), berurutan "quote_verbatim" -> "time" -> "speaker" -> "wrong" -> "shouldBe" -> "confidence" ("verified" hanya bila transkrip jelas; "uncertain" bila "(tidak terdengar jelas)"/meragukan). Dilarang memasukkan artikulasi/audio kurang jelas ke "whatsappLines".
- TARGETED RE-VERIFY: Set "needsReverify"/"reverifyRanges" untuk poin yang met:false atau terasa salah dengar (nominal/nama bertentangan, "(tidak terdengar jelas)") memakai detik timeline asli; selain itu false/[]. Isi "aiAccuracyScore" (integer 1-100) + "aiAccuracyReason" tepat satu kalimat secara jujur; skor akhir dihitung ulang deterministik pada post-validasi.
${auditorNoteSection}${learningContextSection}

FORMAT OUTPUT: SATU objek JSON valid (tanpa teks di luar JSON) dengan field berikut (TANPA "technicalStatus" — itu milik Cabang B):
{
  "auditMode": "roleplay | visual_inspection | hybrid",
  "scriptChecklist": [{ "point": "Poin wajib skrip", "quote_verbatim": "Kutipan persis dari transkrip [A] (kosong untuk placeholder visual/NON_VIDEO)", "timestamp": "MM:SS", "speaker": "Teller | CS | Satpam/GM | Universal Banker | Nasabah", "reasoning": "Alasan substantif; placeholder visual persis: ${PASS2_VISUAL_PLACEHOLDER_REASONING}", "met": true, "evidenceType": "AUDIO | VISUAL | VISUAL+AUDIO | NON_VIDEO" }],
  "isMismatch": false,
  "mismatchReason": "",
  "role": "Satpam/GM | Teller | Customer Service | Universal Banker",
  "guideFile": "Nama file & sheet/halaman acuan",
  "transcript": [{ "time": "[MM:SS]", "role": "Satpam/GM | Teller | CS | Nasabah", "text": "Isi ucapan lengkap sesuai transkrip [A]" }],
  "findings": [{ "quote_verbatim": "Kutipan persis yang salah/hilang", "time": "MM:SS", "speaker": "Teller | CS | Satpam/GM | Universal Banker | Nasabah", "wrong": "Penjelasan singkat", "shouldBe": "Saran perbaikan sesuai skrip & sosok nasabah", "confidence": "verified | uncertain" }],
  "needsReverify": false,
  "reverifyRanges": [],
  "slaStatus": "LULUS SLA / MELEBIHI SLA (core MM:SS, total MM:SS / batas maksimal MM:SS)",
  "whatsappLines": ["Nama Peserta / Cabang / Unit Kerja", "MM:SS - Inti kesalahan/perbaikan"],
  "aiAccuracyScore": 85,
  "aiAccuracyReason": "Satu kalimat alasan skor akurasi AI",
  "fullReport": "Ringkasan laporan lengkap evaluasi dalam Bahasa Indonesia (fokus bukti transkrip: skrip, nominal, honorifik, timing KTP/antrean, SLA)"
}

[A] TRANSKRIP STAGE 5 (SUMBER KEBENARAN AUDIO — data dinamis per-video, SELALU ditempatkan terakhir):
${transcriptText.trim() || '(transkrip kosong)'}${decisionHintSection}${durationNote}${longNote}${compactNote}`;
}

/**
 * Membuat prompt PASS 2 Cabang B (visual dari video resolusi rendah): menilai senyum,
 * eye contact, namaste/berdiri, seragam/nametag, full-body, timer SLA, dan kepatuhan teknis.
 * Input: `guidesText` dan `options` (durasi, compact, auditMode, observasi visual pendukung).
 * Return: string prompt yang hanya meminta bukti visual + `slaTimerVisible` (tanpa penilaian dialog).
 */
export function buildPass2VisualBranchPrompt(
  guidesText: string,
  options: Pass2VisualBranchOptions = {}
): string {
  const { durationSeconds, compact = false, auditMode: auditModeHint, visualObservation = '' } = options;
  const durationNote =
    durationSeconds && Number.isFinite(durationSeconds)
      ? `\n\n[DATA DINAMIS VIDEO] Durasi total video: ${formatDuration(durationSeconds)} (${Math.round(durationSeconds)} detik); seluruh timestamp visual tidak boleh melebihi durasi ini.`
      : '';
  const compactNote = compact
    ? `\n[Mode ringkas: "technicalStatus" maksimal 2 kalimat, "findings" hanya kegagalan visual nyata yang jelas terlihat.]`
    : '';

  return `PASS 2 CABANG B — AUDIT VISUAL SAJA DARI VIDEO RESOLUSI RENDAH.
Anda menonton video yang dilampirkan pada resolusi rendah. Pada cabang ini Anda HANYA menilai bukti yang TERLIHAT pada frame: senyum, eye contact, gestur namaste/berdiri, seragam, dan timer SLA yang terlihat pada pemutar video (plus full-body dan kepatuhan teknis visual). DILARANG menilai isi dialog, nominal, atau kepatuhan ucapan skrip — itu domain Cabang A dari transkrip. Panduan [B] di bawah hanya dipakai untuk mengetahui poin visual/fisik mana yang diwajibkan skrip.

[B] KUMPULAN FILE PANDUAN / SKRIP RESMI (acuan poin visual/fisik wajib saja):
${guidesText.trim() || '(tidak ada file panduan teks yang dilampirkan)'}

POIN VISUAL WAJIB — nilai SATU item "scriptChecklist" untuk SETIAP label persis berikut bila relevan dengan peran pada video (mode petunjuk Stage 1: "${auditModeHint || 'roleplay'}"; pada visual_inspection/hybrid tambahkan juga item untuk setiap poin inspeksi fisik dari [B] yang terlihat di kamera):
1. "Senyum saat greeting/closing" — ekspresi senyum/ramah terlihat jelas pada sapaan awal dan/atau penutup.
2. "Eye contact ke nasabah" — arah tatapan/pandangan jelas tertuju ke nasabah (bukan ke layar/skrip/tempat lain) pada momen interaksi utama.
3. "Salam namaste" — kedua telapak tangan menyatu di depan dada sebagai salam pada greeting/closing bila diwajibkan.
4. "Berdiri/postur berdiri" — postur berdiri terlihat atau terinferensi aman dari tubuh atas yang tegak normal.
5. "Seragam & nametag" — seragam BRI tampak sesuai peran dan nametag terlihat (nama terbaca bila jelas, jangan mengarang isi yang buram).
6. "Timer SLA terlihat di pemutar video" — timer/progress bar pemutar rekaman layar terlihat; met hanya bila angka timer terbaca cukup jelas.
7. "Full body terlihat" — seluruh badan tampak pada frame utama bila diwajibkan panduan.
8. "Tanpa cut/membaca skrip" — tidak ada lompatan adegan/postur/timer yang jelas (cut-edit) dan tidak terlihat membaca teks/skrip.

ATURAN ANTI-HALUSINASI VISUAL (WAJIB):
- JANGAN PERNAH menandai "duduk" bila tubuh bawah/kursi tertutup meja counter tanpa bukti frame yang jelas; tubuh atas tampak normal/tegak = postur berdiri SUDAH SESUAI.
- JANGAN PERNAH menandai gestur/namaste/eye contact hilang bila terhalang tubuh nasabah (oklusi) — catat "terhalang/oklusi" pada "reasoning" dengan confidence "uncertain" bila dijadikan temuan.
- Frame drop/buffering singkat pada rekaman layar BUKAN "cut" kecuali ada lompatan jelas pada adegan, jam/timer, atau postur.
- Pada resolusi rendah, bila senyum/eye-contact/nametag tidak dapat dipastikan, tulis apa adanya pada "reasoning" (mis. "tidak terlihat jelas pada resolusi rendah") dan jangan menebak hadir/hilang.
- "quote_verbatim" poin visual = observasi visual persis yang terlihat (mis. "[MM:SS] kedua tangan terangkat namaste, tersenyum ke nasabah"); kosong bila poin tidak muncul. "speaker" selalu "" untuk bukti visual murni; "evidenceType" selalu "VISUAL".
- "slaTimerVisible": isi teks timer persis yang terbaca (mis. "0:18 / 2:16") bila terlihat, atau "" bila tidak ada timer pemutar yang terlihat. Jangan menghitung SLA dari timer ini.
- "findings" HANYA untuk kegagalan visual nyata poin di atas yang jelas terlihat hilang/salah; tanpa temuan bila semua sesuai.

FORMAT OUTPUT: SATU objek JSON valid (tanpa teks di luar JSON) persis:
{
  "technicalStatus": "Satu-dua kalimat ringkasan gestur wajib (senyum, eye contact, namaste/berdiri, seragam), full-body, timer SLA terlihat, tanpa cut/membaca skrip",
  "scriptChecklist": [{ "point": "Label persis dari daftar poin visual wajib", "quote_verbatim": "Observasi visual persis dari frame", "timestamp": "MM:SS", "speaker": "", "reasoning": "Alasan substantif berdasarkan frame", "met": true, "evidenceType": "VISUAL" }],
  "findings": [{ "quote_verbatim": "Observasi visual yang menunjukkan kegagalan", "time": "MM:SS", "speaker": "", "wrong": "Penjelasan singkat kegagalan visual", "shouldBe": "Saran perbaikan gestur sesuai skrip", "confidence": "verified | uncertain" }],
  "slaTimerVisible": "0:18 / 2:16"
}

[DATA DINAMIS — observasi visual Stage 3-4 pendahulu sebagai bukti pendukung teks (video yang dilampirkan tetap sumber kebenaran visual cabang ini; bila bertentangan, ikuti frame video)]:
${visualObservation.trim() || '(tidak ada observasi visual pendahulu)'}${durationNote}${compactNote}`;
}

/**
 * Membuat prompt STAGE 7 (targeted re-verify, maksimal 1x): mendengarkan ulang satu
 * rentang audio yang gagal atau terasa salah dengar pada cross-check skrip.
 * Input: `range` (startSec/endSec dan alasan), `reason`, serta `guidesText` sebagai kosakata bantu.
 * Return: string prompt audio-only berisi rentang, alasan, dan format kesimpulan re-verify.
 */
export function buildTargetedReverifyPrompt(
  range:
    | { startSec: number; endSec: number; reason?: string }
    | { start: number; end: number; reason?: string },
  reason: string = '',
  guidesText: string = ''
): string {
  const startSec = 'startSec' in range ? range.startSec : range.start;
  const endSec = 'endSec' in range ? range.endSec : range.end;
  const effectiveReason = (reason || '').trim() || (range.reason || '').trim() ||
    '(tidak disebutkan — dengarkan rentang ini secara verbatim apa adanya)';

  // Urutan cache Gemini: panduan statis dulu, rentang/alasan dinamis per-potongan di akhir.
  return `TAHAP 7 — TARGETED RE-VERIFY (MAKSIMAL 1x, AUDIO-ONLY).
Anda menerima SATU potongan audio murni dari video asli, tanpa frame video. Ini adalah satu-satunya pengecekan ulang terarget atas temuan cross-check — jangan memeriksa bagian video lain dan jangan mengulang re-verify ini. Rentang detik dan alasan spesifiknya dicantumkan pada DATA DINAMIS di akhir bagian panduan statis berikut.

KOSAKATA SKRIP SEBAGAI ALAT BANTU DENGAR (SEEDED TERMS — BUKAN SUMBER DIALOG):
${(guidesText || '').trim() || '(tidak ada file panduan yang dilampirkan)'}
Istilah di atas hanya untuk mengenali bunyi yang memang terdengar (produk BRI, nama, nominal khas, frasa wajib). DILARANG menyalin baris skrip yang tidak terdengar ke transkrip dan DILARANG mengautokoreksi angka/nama dari teks ini.

[DATA DINAMIS RE-VERIFY — per-potongan, BUKAN bagian panduan]
Rentang audio ini: detik ${startSec} sampai ${endSec} pada timeline video asli (${formatDuration(startSec)}–${formatDuration(endSec)}).
ALASAN RE-VERIFY (poin/nominal/nama yang gagal atau terasa salah dengar): ${effectiveReason}

TUGAS ANDA:
- Dengarkan berulang rentang ${startSec}–${endSec} detik ini secara ketat, lalu transkripsikan verbatim HANYA ucapan yang benar-benar terdengar di dalamnya. Tulis timestamp dengan timeline video ASLI (bukan mulai dari 00:00 pada potongan): timestamp potongan ditambah ${startSec} detik, dalam format [MM:SS].
- Transkripsikan PERSIS kata, angka, nama, dan nominal rupiah yang terdengar, termasuk akhiran angka "lima puluh", "dua puluh", "lima ratus", "lima ribu". Jangan mengautokoreksi berdasarkan skrip/ekspektasi. Segmen yang tetap tidak dapat didengar tulis "(tidak terdengar jelas)" pada timestamp-nya — jangan mengarang.
- Abaikan suara latar/adzan; fokus hanya pada percakapan petugas BRI dan nasabah di dalam audio.
- Terapkan penilaian substantif/anti-nitpicking: bila poin yang disengketakan ternyata terucap dengan diksi/sinonim/urutan berbeda selama makna wajibnya tersampaikan, nyatakan TERKONFIRMASI.

OUTPUT WAJIB berupa teks terstruktur (BUKAN JSON final, tanpa findings baru di luar rentang/alasan ini):

## TRANSKRIP RENTANG
- [MM:SS] Peran: "isi ucapan persis yang terdengar pada rentang ${startSec}–${endSec} detik"

## KESIMPULAN RE-VERIFY
- Status: TERKONFIRMASI / TERBANTAHKAN / TIDAK JELAS (pilih satu, persis salah satu kata itu)
- Bukti: kutipan kata/nominal/nama persis yang terdengar beserta timestamp [MM:SS] aslinya.
- Bila TIDAK JELAS, nyatakan apa adanya dan berhenti — hasil ini diterima apa adanya; tidak ada re-verify kedua.`;
}

export const STORAGE_KEYS = {
  CUSTOM_API_KEY: 'custom_gemini_api_key',
  API_KEY: 'bri_eval_gemini_key',
  LEGACY_API_KEY: 'gemini_api_key',
  USE_SERVER_DEFAULT_KEY: 'bri_eval_use_server_key',
  MODEL_ID: 'bri_eval_gemini_model',
  GUIDES: 'bri_roleplay_guides_v1',
  WEEK_ID: 'bri_roleplay_week_id_v1',
  HISTORY: 'bri_roleplay_history_v1',
} as const;

export interface GeminiModelOption {
  id: string;
  label: string;
  shortLabel: string;
  badge: string;
  pros: string;
  cons: string;
}

export const AUTO_MODEL_OPTION: GeminiModelOption = {
  id: 'auto',
  label: 'Auto (Direkomendasikan)',
  shortLabel: 'Auto',
  badge: 'Pintar & Hemat',
  pros: 'Memilih model paling pas otomatis dari durasi video (<2 mnt: 3.6 Flash, ≥2 mnt: Gemini 4 Hydrogen) + cadangan otomatis jika penuh.',
  cons: 'Model yang dipakai menyesuaikan panjang video agar tetap cepat dan hemat kuota.',
};

export const FREE_GEMINI_MODELS: GeminiModelOption[] = [
  {
    id: 'gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen',
    shortLabel: '4 Hydrogen',
    badge: 'Rekomendasi',
    pros: 'Paling pintar & teliti membaca ucapan, gerakan tubuh, dan kecocokan skrip.',
    cons: 'Prosesnya sedikit lebih lama dibanding model Flash.',
  },
  {
    id: 'gemini-4-hydrogen-fast',
    label: 'Gemini 4 Hydrogen (Cepat)',
    shortLabel: '4 Hydrogen Cepat',
    badge: 'Cepat & Pintar',
    pros: 'Kecerdasan Gemini 4 Hydrogen dengan penalaran lebih ringkas sehingga lebih cepat selesai.',
    cons: 'Penalaran sedikit lebih ringkas dibanding Gemini 4 Hydrogen standar.',
  },
  {
    id: 'gemini-3.8-flash',
    label: 'Gemini 3.8 Flash',
    shortLabel: '3.8 Flash',
    badge: 'Seimbang',
    pros: 'Cepat dan stabil untuk video berdurasi panjang dengan akurasi tinggi.',
    cons: 'Penalaran lebih ringkas dibanding Gemini 4 Hydrogen untuk kasus sangat rumit.',
  },
  {
    id: 'gemini-3.6-flash',
    label: 'Gemini 3.6 Flash',
    shortLabel: '3.6 Flash',
    badge: 'Tercepat',
    pros: 'Paling cepat selesai dan hemat kuota, cocok untuk video singkat atau cadangan akhir.',
    cons: 'Penilaiannya lebih ringkas, jadi bisa melewatkan detail kecil pada video yang panjang.',
  },
];

export const ALL_MODEL_OPTIONS: GeminiModelOption[] = [AUTO_MODEL_OPTION, ...FREE_GEMINI_MODELS];

/**
 * Memecah daftar API key Gemini dari satu teks (dipisah baris baru, koma, atau spasi).
 * Input: `raw` teks mentah dari input pengguna.
 * Return: array key unik tanpa tanda kutip/duplikat, mempertahankan urutan asli.
 */
export function parseGeminiApiKeys(raw: string | null | undefined): string[] {
  return [
    ...new Set(
      (raw || '')
        .split(/[\s,;]+/)
        .map((k) => k.trim().replace(/^["'`]+|["'`]+$/g, '').trim())
        .filter(Boolean)
    ),
  ];
}

/**
 * Memeriksa format dasar Gemini API Key (prefix `AQ.` atau `AIza`, minimal 10 karakter, tanpa spasi).
 * Input: `key` string key.
 * Return: true bila bentuknya wajar; fungsi ini tidak memanggil API.
 */
export function isValidGeminiApiKey(key: string): boolean {
  const trimmed = key.trim();
  return (
    (trimmed.startsWith('AQ.') || trimmed.startsWith('AIza')) &&
    trimmed.length >= 10 &&
    !/\s/.test(trimmed)
  );
}

/**
 * Menyamarkan nilai rahasia (API key, token Bearer, `?key=`, `x-goog-api-key`) di teks
 * sebelum pesan error ditampilkan ke pengguna.
 * Input: `text` pesan dan `secrets` daftar nilai yang harus disamarkan.
 * Return: teks yang sudah diganti `***`; aman untuk log/UI.
 */
export function maskApiKeyValues(text: string, secrets: Iterable<string | null | undefined>): string {
  let out = String(text || '');
  for (const secret of secrets) {
    const value = (secret || '').trim();
    if (value) out = out.split(value).join('***');
  }
  return out
    .replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, '$1***')
    .replace(/([?&]key=)[^&\s"']+/gi, '$1***')
    .replace(/(x-goog-api-key["']?\s*[:=]\s*["']?)[^\s"',}]+/gi, '$1***')
    .replace(/\bAQ\.[A-Za-z0-9._-]{8,}/g, 'AQ.***')
    .replace(/\bAIza[A-Za-z0-9_-]{12,}/g, 'AIza***');
}

export const DEFAULT_GEMINI_MODEL = AUTO_MODEL_OPTION.id;

export interface StoredGuidesPayload {
  weekId: string;
  guides: GuideItem[];
}

/**
 * Membaca nilai localStorage tanpa melempar error (mode privat/quota bisa memblokir).
 * Input: `key` nama item.
 * Return: isi string, atau null bila item tidak ada atau localStorage gagal diakses.
 */
export function safeGetItem(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

/**
 * Menulis nilai ke localStorage dengan aman (tanpa melempar error).
 * Input: `key` dan `value`.
 * Return: true bila berhasil, false bila browser menolak (mis. storage penuh/mode privat).
 */
export function safeSetItem(key: string, value: string): boolean {
  try {
    window.localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

/**
 * Menghapus item localStorage tanpa melempar error.
 * Input: `key` nama item.
 * Efek samping: item terhapus bila ada; tidak mengembalikan nilai.
 */
export function safeRemoveItem(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // ignore
  }
}

/**
 * Menghitung hari Senin pada pukul 00:00 waktu lokal untuk minggu berjalan.
 * Input: `dateInput` opsional (default: sekarang).
 * Return: objek Date Senin; hari Minggu dihitung sebagai bagian minggu sebelumnya agar
 * `weekId` berganti tepat saat Senin 00:00.
 */
export function getMondayOfCurrentWeek(dateInput?: Date | string | number): Date {
  const d = dateInput ? new Date(dateInput) : new Date();
  const day = d.getDay(); // 0 = Minggu, 1 = Senin, ..., 6 = Sabtu
  const diffToMonday = day === 0 ? -6 : 1 - day;
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + diffToMonday, 0, 0, 0, 0);
}

/**
 * Mengubah tanggal Senin menjadi ID minggu berformat `YYYY-MM-DD`.
 * Input: `mondayDate` hasil getMondayOfCurrentWeek.
 * Return: string weekId untuk penyimpanan panduan mingguan.
 */
export function formatWeekId(mondayDate: Date): string {
  const y = mondayDate.getFullYear();
  const m = String(mondayDate.getMonth() + 1).padStart(2, '0');
  const d = String(mondayDate.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Menyusun label periode mingguan berbahasa Indonesia (Senin–Minggu).
 * Input: `mondayDate` tanggal Senin.
 * Return: string seperti "Senin, 15 Des – Minggu, 21 Des 2026" untuk tampilan UI.
 */
export function formatIndonesianPeriod(mondayDate: Date): string {
  const sunday = new Date(mondayDate.getFullYear(), mondayDate.getMonth(), mondayDate.getDate() + 6);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
  return `Senin, ${mondayDate.getDate()} ${months[mondayDate.getMonth()]} – Minggu, ${sunday.getDate()} ${months[sunday.getMonth()]} ${sunday.getFullYear()}`;
}

/**
 * Mengubah ukuran file dalam byte menjadi teks ringkas (B/KB/MB).
 * Input: `bytes` ukuran file.
 * Return: string berformat, mis. "1.5 MB"; nilai 0 menjadi "0 B".
 */
export function formatFileSize(bytes: number): string {
  if (!bytes) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const MAX_GUIDE_CHARS = 30_000;

export const SAMPLE_RESULT: EvaluationRecord = {
  id: 'sample-1',
  participantName: 'Siti Rahmawati — KC Jakarta Selatan',
  videoName: 'roleplay_teller_setor_tunai.mp4',
  createdAt: '5 Des 2026, 14:20',
  roleBadge: 'Teller',
  guideFile: 'Skrip_Teller.xlsx (Sheet: Setor Tunai)',
  slaStatus: 'LULUS SLA (02:18 / Maks 03:00)',
  technicalStatus: 'Gestur & Full-Body Sesuai • Tanpa Cut',
  whatsappLines: [
    'Siti Rahmawati — KC Jakarta Selatan',
    '02:05 - Belum menawarkan aktivasi/transaksi BRImo sebelum salam penutup kepada Ibu',
  ],
  transcript: [
    {
      time: '00:02',
      role: 'Teller',
      text: '(Berdiri, salam namaste) "Selamat pagi, BRI siap melayani sepenuh hati, ada yang bisa saya bantu?"',
    },
    {
      time: '00:07',
      role: 'Nasabah (Ibu)',
      text: '"Pagi Mbak, saya mau setor tunai ke tabungan."',
    },
    {
      time: '00:11',
      role: 'Teller',
      text: '"Baik Ibu, boleh saya terima uangnya dan buku tabungan beserta KTP aslinya?"',
    },
    {
      time: '00:45',
      role: 'Teller',
      text: '(Menghitung uang di depan nasabah) "Total uangnya lima juta rupiah ya Bu, sudah pas. Sebentar saya proses."',
    },
    {
      time: '01:38',
      role: 'Teller',
      text: '"Ibu Rina, transaksi setor tunai lima juta rupiah sudah berhasil. Ini bukti setor dan buku tabungannya."',
    },
    {
      time: '02:05',
      role: 'Teller',
      text: '(Langsung menutup layanan tanpa edukasi BRImo) "Terima kasih Ibu Rina, selamat beraktivitas."',
    },
  ],
  findings: [
    {
      time: '02:05',
      wrong:
        'Teller langsung menutup layanan tanpa menyampaikan edukasi atau penawaran transaksi digital BRImo sesuai alur penutup skrip Setor Tunai.',
      shouldBe:
        'Sebelum salam penutup, tawarkan singkat kepada Ibu: "Ibu Rina, untuk kemudahan cek mutasi dan transaksi lainnya, apakah sudah menggunakan aplikasi BRImo?"',
    },
  ],
};

/**
 * Menyusun urutan model cadangan mulai dari model yang dipilih.
 * Input: `selectedModel` id model.
 * Return: array id model dari model terpilih hingga model terakhir; bila id tidak dikenal,
 * seluruh daftar model gratis dikembalikan.
 */
export function getModelFallbackChain(selectedModel: string): string[] {
  const gemini = FREE_GEMINI_MODELS.map((m) => m.id);
  const startIdx = gemini.indexOf(selectedModel);
  if (startIdx === -1) return gemini;
  return gemini.slice(startIdx);
}

const GUIDE_FILE_SEPARATOR = '\n\n====================\n\n';

/**
 * Menggabungkan teks semua panduan menjadi satu string dengan batas MAX_GUIDE_CHARS.
 * Input: `guides` daftar panduan.
 * Return: teks gabungan; file panjang dipotong di bagian TENGAH (awal dan akhir/penutup
 * tetap ada) agar frasa Closing/Farewell tidak hilang hanya karena batas karakter.
 */
export function buildBoundedGuidesText(guides: GuideItem[]): string {
  const files = guides.filter((g) => g.text && g.text.trim());
  const imagePlaceholders = guides
    .filter((g) => !files.includes(g) && buildGuideImageParts([g]).length > 0)
    .map(
      (g) =>
        `[FILE: ${g.name} | GAMBAR]\nPanduan gambar "${g.name}" dilampirkan sebagai gambar pada prompt audit (Stage 1/6); baca seluruh isi checklist pada gambar tersebut.`
    );
  if (!files.length) return imagePlaceholders.join(GUIDE_FILE_SEPARATOR);

  let remaining = MAX_GUIDE_CHARS - GUIDE_FILE_SEPARATOR.length * (files.length - 1);
  const pieces = files.map((g) => g.text);

  files
    .map((g, index) => ({ index, length: g.text.length }))
    .sort((a, b) => a.length - b.length)
    .forEach((entry, position, ordered) => {
      const text = files[entry.index].text;
      const share = Math.max(0, Math.floor(remaining / (ordered.length - position)));
      if (text.length <= share) {
        remaining -= text.length;
        return;
      }
      const markerFor = (omitted: number) =>
        `\n[...${omitted} karakter tengah file "${files[entry.index].name}" dipotong otomatis pada batas 30.000 karakter total; ` +
        `bagian awal dan bagian AKHIR/PENUTUP (baris paling bawah) tetap disertakan dan WAJIB diaudit dari teks ini; ` +
        `sisa bagian tengah WAJIB diperiksa langsung dari file aslinya]\n`;
      // Perkiraan marker memakai digit maks (omitted <= text.length) agar
      // potongan akhir dijamin <= share apa pun hitungan omitted aslinya.
      const markerEstimate = markerFor(text.length).length;
      if (share <= markerEstimate) {
        // Jatah terlalu kecil untuk head+marker+tail: prioritaskan baris
        // paling bawah/penutup daripada awal file.
        const tailOnly = share > 0 ? text.slice(text.length - share) : '';
        pieces[entry.index] = tailOnly;
        remaining -= tailOnly.length;
        return;
      }
      const available = share - markerEstimate;
      const tailBudget = Math.floor(available * 0.4);
      const headBudget = available - tailBudget;
      const hardHead = text.slice(0, headBudget);
      const lastNewline = hardHead.lastIndexOf('\n');
      const head = lastNewline > 0 ? hardHead.slice(0, lastNewline) : hardHead;
      const tail = tailBudget > 0 ? text.slice(text.length - tailBudget) : '';
      const omitted = Math.max(0, text.length - head.length - tail.length);
      const piece = `${head}${markerFor(omitted)}${tail}`;
      pieces[entry.index] = piece;
      remaining -= piece.length;
    });

  return [...pieces, ...imagePlaceholders].join(GUIDE_FILE_SEPARATOR);
}

/**
 * Memformat durasi detik menjadi `MM:SS` (atau `--:--` bila tidak valid).
 * Input: `seconds` durasi dalam detik (boleh null/undefined).
 * Return: string waktu untuk prompt, timestamp, dan tampilan SLA.
 */
export function formatDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) {
    return '--:--';
  }
  const rounded = Math.round(seconds);
  const mins = String(Math.floor(rounded / 60)).padStart(2, '0');
  const secs = String(rounded % 60).padStart(2, '0');
  return `${mins}:${secs}`;
}

/**
 * Menentukan model Gemini awal dari pilihan pengguna dan durasi video.
 * Input: `selectedModel` (boleh 'auto') dan `durationSeconds`.
 * Return: id model; mode auto memilih Flash untuk video pendek dan Hydrogen untuk
 * video menengah/panjang.
 */
export function resolveInitialModel(selectedModel: string, durationSeconds: number | null): string {
  if (selectedModel !== 'auto') return selectedModel;
  if (durationSeconds === null) return 'gemini-4-hydrogen';
  if (durationSeconds < 120) return 'gemini-3.6-flash';
  if (durationSeconds >= 420) return 'gemini-3.8-flash';
  return 'gemini-4-hydrogen';
}

/**
 * Membuat label rute model untuk ditampilkan di UI (mis. "Auto -> 3.6 Flash").
 * Input: `selectedMode`, `usedModel`, dan `didFallback`.
 * Return: string badge singkat yang menunjukkan model asal dan fallback bila terjadi.
 */
export function formatModelRouteBadge(
  selectedMode: string,
  usedModel: string,
  didFallback: boolean
): string {
  const short = ALL_MODEL_OPTIONS.find((m) => m.id === usedModel)?.shortLabel || usedModel;
  if (selectedMode === 'auto') {
    return didFallback ? `Auto -> Fallback ${short}` : `Auto -> ${short}`;
  }
  return didFallback ? `Fallback -> ${short}` : short;
}

/**
 * Membersihkan baris WhatsApp dari blok kode markdown dan spasi berlebih.
 * Input: `lines` array baris teks.
 * Return: teks multi-baris siap tempel; baris kosong diabaikan.
 */
export function cleanWhatsAppText(lines: string[]): string {
  return (lines || [])
    .join('\n')
    .replace(/```[a-zA-Z0-9_-]*\n?/g, '')
    .replace(/```/g, '')
    .trim();
}

export interface GeminiEvalJson {
  auditMode?: AuditMode;
  // Quote-Then-Score per item: quote_verbatim -> timestamp -> speaker -> reasoning -> met (status). "evidence" tetap diterima/disinkronkan sebagai alias legacy dari "reasoning" untuk parser lama.
  scriptChecklist?: Array<{
    point?: string;
    quote_verbatim?: string;
    timestamp?: string;
    speaker?: string;
    reasoning?: string;
    evidence?: string;
    met?: boolean;
    evidenceType?: EvidenceType;
  }>;
  isMismatch?: boolean;
  mismatchReason?: string;
  role?: string;
  guideFile?: string;
  slaStatus?: string;
  technicalStatus?: string;
  transcript?: Array<{ time?: string; role?: string; text?: string }>;
  findings?: Array<{
    quote_verbatim?: string;
    time?: string;
    speaker?: string;
    wrong?: string;
    shouldBe?: string;
    confidence?: 'verified' | 'uncertain';
  }>;
  aiAccuracyScore?: number;
  aiAccuracyReason?: string;
  needsReverify?: boolean;
  reverifyRanges?: ReverifyRange[];
  whatsappLines?: string[];
  fullReport?: string;
  /** Error terstruktur cabang Pass 2 yang gagal (internal, tidak diminta dari model); field lain tetap utuh agar UI hasil tidak crash. */
  branchErrors?: Pass2BranchError[];
}

/** Error terstruktur satu cabang Pass 2 (A=teks/transkrip, B=visual/video) setelah percobaan ulang habis; pesan selalu ter-mask dari API key. */
export interface Pass2BranchError {
  branch: 'A' | 'B';
  message: string;
  status?: number;
  code?: string;
}

export type Pass2ScriptChecklistItem = NonNullable<GeminiEvalJson['scriptChecklist']>[number];

/** Hasil Cabang A Pass 2 (teks-only dari transkrip): subset GeminiEvalJson tanpa technicalStatus (milik Cabang B). */
export type Pass2TextBranchJson = GeminiEvalJson;

/** Hasil Cabang B Pass 2 (video resolusi rendah): hanya bukti visual + timer pemutar yang terlihat. */
export interface Pass2VisualBranchJson {
  technicalStatus?: string;
  scriptChecklist?: Pass2ScriptChecklistItem[];
  findings?: GeminiEvalJson['findings'];
  /** Teks timer/progress bar pemutar video yang terlihat persis (mis. "0:18 / 2:16"); "" bila tidak terlihat. */
  slaTimerVisible?: string;
}

/**
 * Reasoning-first JSON Schema untuk Pass 2: "scriptChecklist" WAJIB menjadi
 * properti pertama (juga ditegaskan via propertyOrdering) agar model mengaudit
 * setiap poin skrip sebelum menulis transkrip, temuan, SLA, WhatsApp, dan laporan.
 * Per item rubric, urutan field Quote-Then-Score: quote_verbatim -> timestamp ->
 * speaker -> reasoning -> met, agar bukti dikutip sebelum status diputuskan.
 */
export const PASS2_RESPONSE_SCHEMA = {
  type: 'object',
  propertyOrdering: [
    'auditMode',
    'scriptChecklist',
    'isMismatch',
    'mismatchReason',
    'role',
    'guideFile',
    'transcript',
    'findings',
    'needsReverify',
    'reverifyRanges',
    'slaStatus',
    'technicalStatus',
    'whatsappLines',
    'aiAccuracyScore',
    'aiAccuracyReason',
    'fullReport',
  ],
  required: [
    'auditMode',
    'scriptChecklist',
    'isMismatch',
    'mismatchReason',
    'role',
    'guideFile',
    'transcript',
    'findings',
    'needsReverify',
    'reverifyRanges',
    'slaStatus',
    'technicalStatus',
    'whatsappLines',
    'aiAccuracyScore',
    'aiAccuracyReason',
    'fullReport',
  ],
  additionalProperties: false,
  properties: {
    auditMode: {
      type: 'string',
      enum: ['roleplay', 'visual_inspection', 'hybrid'],
      description:
        'Klasifikasi Stage 1 dari isi panduan teks/gambar: roleplay (terutama dialog/layanan), visual_inspection (terutama inspeksi fisik/objek/kondisi), hybrid (keduanya substantif). Field pertama, sebelum scriptChecklist.',
    },
    scriptChecklist: {
      type: 'array',
      description:
        'WAJIB diisi setelah auditMode, sebelum field lain: audit SETIAP poin wajib skrip satu per satu berdasarkan observasi Tahap 1 dengan urutan Quote-Then-Score: quote_verbatim -> timestamp -> speaker -> reasoning -> met.',
      items: {
        type: 'object',
        propertyOrdering: ['point', 'quote_verbatim', 'timestamp', 'speaker', 'reasoning', 'met', 'evidenceType'],
        required: ['point', 'quote_verbatim', 'timestamp', 'speaker', 'reasoning', 'met', 'evidenceType'],
        additionalProperties: false,
        properties: {
          point: { type: 'string', description: 'Poin wajib skrip yang diaudit (label item; bukti Quote-Then-Score mengikuti setelahnya)' },
          quote_verbatim: {
            type: 'string',
            description:
              'Kutipan persis ucapan yang terdengar pada transkrip/observasi Tahap 1 (atau observasi visual persis untuk bukti visual murni); string kosong bila poin benar-benar tidak muncul atau poin NON_VIDEO tidak ditunjukkan pada video. DILARANG mengarang kutipan.',
          },
          timestamp: { type: 'string', description: 'Timestamp [MM:SS] dari quote_verbatim; string kosong bila quote_verbatim kosong/NON_VIDEO tidak ditunjukkan' },
          speaker: {
            type: 'string',
            description:
              'Pembicara/pelaku pada quote_verbatim: Satpam/GM | Teller | CS | Universal Banker | Nasabah (sertakan honorifik dinamis Bapak/Ibu/Mas/Mbak bila terdengar); string kosong untuk bukti visual murni atau NON_VIDEO',
          },
          reasoning: {
            type: 'string',
            description:
              'Alasan penilaian SETELAH quote_verbatim/timestamp/speaker: mengapa poin terpenuhi atau tidak berdasarkan kutipan itu (penilaian substantif, toleransi diksi/urutan); untuk poin NON_VIDEO yang tidak ditunjukkan pada video tulis persis: Tidak dapat diverifikasi dari video',
          },
          met: {
            type: 'boolean',
            description:
              'Status: true bila poin terpenuhi di video, false bila terlewat/salah atau (khusus NON_VIDEO) tidak ditunjukkan pada video. HANYA diisi setelah quote_verbatim, timestamp, speaker, dan reasoning.',
          },
          evidenceType: {
            type: 'string',
            enum: ['VISUAL', 'AUDIO', 'VISUAL+AUDIO', 'NON_VIDEO'],
            description:
              'Bukti yang dibutuhkan poin ini: VISUAL, AUDIO, VISUAL+AUDIO, atau NON_VIDEO untuk hal yang tidak dapat dibuktikan dari audio/video (mis. bau/aroma, suhu AC ruangan, uji kunci/kekencangan fisik bila tidak ditunjukkan pada video).',
          },
        },
      },
    },
    isMismatch: { type: 'boolean' },
    mismatchReason: { type: 'string' },
    role: { type: 'string', description: 'Satpam/GM | Teller | Customer Service | Universal Banker | peran lain sesuai panduan (mis. petugas inspeksi)' },
    guideFile: { type: 'string', description: 'Nama file & sheet/halaman panduan acuan' },
    transcript: {
      type: 'array',
      items: {
        type: 'object',
        propertyOrdering: ['time', 'role', 'text'],
        required: ['time', 'role', 'text'],
        additionalProperties: false,
        properties: {
          time: { type: 'string' },
          role: { type: 'string' },
          text: { type: 'string' },
        },
      },
    },
    findings: {
      type: 'array',
      description:
        'Hanya poin scriptChecklist dengan met=false (atau kegagalan teknis nyata), ber-timestamp, dengan urutan Quote-Then-Score: quote_verbatim -> time -> speaker -> wrong (reasoning) -> shouldBe -> confidence (status).',
      items: {
        type: 'object',
        propertyOrdering: ['quote_verbatim', 'time', 'speaker', 'wrong', 'shouldBe', 'confidence'],
        required: ['quote_verbatim', 'time', 'speaker', 'wrong', 'shouldBe', 'confidence'],
        additionalProperties: false,
        properties: {
          quote_verbatim: {
            type: 'string',
            description:
              'Kutipan persis ucapan/bukti observasi yang salah atau yang menunjukkan poin hilang; string kosong bila poin benar-benar tidak muncul. DILARANG mengarang kutipan.',
          },
          time: { type: 'string', description: 'Timestamp MM:SS dari quote_verbatim; tidak boleh melebihi total durasi video' },
          speaker: {
            type: 'string',
            description:
              'Pembicara/pelaku pada quote_verbatim: Satpam/GM | Teller | CS | Universal Banker | Nasabah (sertakan honorifik dinamis Bapak/Ibu/Mas/Mbak bila terdengar); string kosong untuk bukti visual murni',
          },
          wrong: { type: 'string', description: 'Reasoning: penjelasan singkat kesalahan berdasarkan quote_verbatim di atas' },
          shouldBe: { type: 'string' },
          confidence: {
            type: 'string',
            enum: ['verified', 'uncertain'],
            description:
              'verified bila didukung transkrip audio yang jelas atau bukti visual yang jelas; uncertain bila dari audio/visual tidak jelas, terhalang/oklusi, atau bukti meragukan.',
          },
        },
      },
    },
    needsReverify: {
      type: 'boolean',
      description:
        'true bila ada poin scriptChecklist dengan met=false atau bukti yang terasa salah dengar (misheard) sehingga perlu 1x targeted re-verify audio; false bila semua poin terverifikasi jelas.',
    },
    reverifyRanges: {
      type: 'array',
      description:
        'Rentang detik timeline video asli (startSec < endSec) untuk targeted re-verify Stage 7; kosong bila needsReverify false.',
      items: {
        type: 'object',
        propertyOrdering: ['startSec', 'endSec', 'reason'],
        required: ['startSec', 'endSec', 'reason'],
        additionalProperties: false,
        properties: {
          startSec: { type: 'number', description: 'Detik mulai rentang pada timeline video asli' },
          endSec: { type: 'number', description: 'Detik selesai rentang pada timeline video asli' },
          reason: {
            type: 'string',
            description: 'Poin skrip/nominal/nama yang gagal atau terasa salah dengar (misheard)',
          },
        },
      },
    },
    slaStatus: {
      type: 'string',
      description:
        'LULUS SLA / MELEBIHI SLA (core MM:SS, total MM:SS / batas maksimal MM:SS); core dihitung matematis: total − idle sebelum greeting − edukasi produk, dan 0 ≤ core ≤ total.',
    },
    aiAccuracyScore: {
      type: 'integer',
      minimum: 1,
      maximum: 100,
      description:
        'Skor akurasi AI yang jujur 1-100: turunkan untuk audio/visual tidak jelas, temuan confidence uncertain, koreksi timestamp/SLA, dan mismatch re-verify Stage 7; poin NON_VIDEO yang tidak dapat diverifikasi dari video TIDAK menurunkan skor; nilai akhir dihitung ulang deterministik pada post-validasi.',
    },
    aiAccuracyReason: {
      type: 'string',
      description: 'Alasan skor akurasi AI dalam TEPAT SATU kalimat',
    },
    technicalStatus: { type: 'string' },
    whatsappLines: {
      type: 'array',
      description:
        'Baris pertama nama peserta/cabang/unit kerja; baris berikutnya mencerminkan findings. DILARANG memuat catatan artikulasi/audio kurang jelas.',
      items: { type: 'string' },
    },
    fullReport: { type: 'string' },
  },
} as const;

const NO_REVISION_LINE = 'Tidak ada revisi, sudah sesuai semua kriteria.';
const ARTICULATION_NOTE_REGEX =
  /artikulasi|pelafalan|pengucapan|articulation|pronunciation|aksen|logat|audio[^.\n]{0,30}kurang jelas|suara[^.\n]{0,30}kurang jelas|tidak terdengar jelas|kurang jelas (?:didengar|terdengar)|unclear audio|poor audio/i;

/** Memeriksa apakah teks berisi catatan artikulasi/audio kurang jelas yang tidak boleh masuk WhatsApp. */
function isArticulationNote(text: string): boolean {
  return ARTICULATION_NOTE_REGEX.test(text || '');
}

/**
 * JSON Schema Cabang A (teks-only): skema Pass 2 penuh tanpa "technicalStatus"
 * (milik Cabang B) agar seluruh field GeminiEvalJson lain tetap terproduksi.
 */
export const PASS2_TEXT_BRANCH_SCHEMA = {
  type: 'object',
  propertyOrdering: PASS2_RESPONSE_SCHEMA.propertyOrdering.filter((k) => k !== 'technicalStatus'),
  required: PASS2_RESPONSE_SCHEMA.required.filter((k) => k !== 'technicalStatus'),
  additionalProperties: false,
  properties: Object.fromEntries(
    Object.entries(PASS2_RESPONSE_SCHEMA.properties).filter(([k]) => k !== 'technicalStatus')
  ),
};

/** JSON Schema Cabang B (visual video resolusi rendah): hanya bukti visual fokus + timer pemutar terlihat. */
export const PASS2_VISUAL_BRANCH_SCHEMA = {
  type: 'object',
  propertyOrdering: ['technicalStatus', 'scriptChecklist', 'findings', 'slaTimerVisible'],
  required: ['technicalStatus', 'scriptChecklist', 'findings', 'slaTimerVisible'],
  additionalProperties: false,
  properties: {
    technicalStatus: {
      type: 'string',
      description: 'Ringkasan gestur visual wajib (senyum, eye contact, namaste/berdiri, seragam), full-body, timer SLA terlihat, tanpa cut/membaca skrip',
    },
    scriptChecklist: {
      type: 'array',
      description: 'Satu item per label poin visual wajib Cabang B dengan Quote-Then-Score visual (quote_verbatim -> timestamp -> speaker "" -> reasoning -> met)',
      items: {
        type: 'object',
        propertyOrdering: ['point', 'quote_verbatim', 'timestamp', 'speaker', 'reasoning', 'met', 'evidenceType'],
        required: ['point', 'quote_verbatim', 'timestamp', 'speaker', 'reasoning', 'met', 'evidenceType'],
        additionalProperties: false,
        properties: {
          point: { type: 'string' },
          quote_verbatim: { type: 'string', description: 'Observasi visual persis dari frame; kosong bila poin tidak muncul' },
          timestamp: { type: 'string' },
          speaker: { type: 'string', description: 'Selalu string kosong untuk bukti visual murni' },
          reasoning: { type: 'string' },
          met: { type: 'boolean' },
          evidenceType: { type: 'string', enum: ['VISUAL', 'VISUAL+AUDIO'] },
        },
      },
    },
    findings: {
      type: 'array',
      description: 'Hanya kegagalan visual nyata dari poin scriptChecklist Cabang B dengan met=false',
      items: {
        type: 'object',
        propertyOrdering: ['quote_verbatim', 'time', 'speaker', 'wrong', 'shouldBe', 'confidence'],
        required: ['quote_verbatim', 'time', 'speaker', 'wrong', 'shouldBe', 'confidence'],
        additionalProperties: false,
        properties: {
          quote_verbatim: { type: 'string' },
          time: { type: 'string' },
          speaker: { type: 'string', description: 'Selalu string kosong untuk bukti visual murni' },
          wrong: { type: 'string' },
          shouldBe: { type: 'string' },
          confidence: { type: 'string', enum: ['verified', 'uncertain'] },
        },
      },
    },
    slaTimerVisible: {
      type: 'string',
      description: 'Teks timer/progress bar pemutar video yang terlihat persis (mis. "0:18 / 2:16"); string kosong bila tidak terlihat',
    },
  },
} as const;

/**
 * Mem-parse hasil JSON Cabang A (teks) dan memastikan ada bukti penilaian.
 * Input: `rawText` respons mentah model.
 * Return: Pass2TextBranchJson, atau null bila JSON tidak valid/kosong dari checklist,
 * transkrip, temuan, peran, maupun guideFile.
 */
export function tryParsePass2TextBranchJson(rawText: string): Pass2TextBranchJson | null {
  const parsed = tryParseEvalJson(rawText);
  if (!parsed) return null;
  const hasEvidence =
    parsed.auditMode ||
    (Array.isArray(parsed.scriptChecklist) && parsed.scriptChecklist.length > 0) ||
    (Array.isArray(parsed.transcript) && parsed.transcript.length > 0) ||
    (Array.isArray(parsed.findings) && parsed.findings.length > 0) ||
    parsed.role ||
    parsed.guideFile;
  return hasEvidence ? parsed : null;
}

/**
 * Mem-parse hasil JSON Cabang B (visual) dan memastikan ada isi visual.
 * Input: `rawText` respons mentah model.
 * Return: Pass2VisualBranchJson berisi technicalStatus/checklist/findings/timer, atau null
 * bila semuanya kosong.
 */
export function tryParsePass2VisualBranchJson(rawText: string): Pass2VisualBranchJson | null {
  const parsed = tryParseEvalJson(rawText) as
    | (GeminiEvalJson & { slaTimerVisible?: string })
    | null;
  if (!parsed) return null;
  const technicalStatus = typeof parsed.technicalStatus === 'string' ? parsed.technicalStatus : '';
  const scriptChecklist = Array.isArray(parsed.scriptChecklist) ? parsed.scriptChecklist : undefined;
  const findings = Array.isArray(parsed.findings) ? parsed.findings : undefined;
  const slaTimerVisible = typeof parsed.slaTimerVisible === 'string' ? parsed.slaTimerVisible : '';
  if (
    !technicalStatus.trim() &&
    !(scriptChecklist && scriptChecklist.length > 0) &&
    !(findings && findings.length > 0) &&
    !slaTimerVisible.trim()
  ) {
    return null;
  }
  return { technicalStatus, scriptChecklist, findings, slaTimerVisible };
}

const VISUAL_POINT_KEYS: Array<{ key: string; terms: string[] }> = [
  { key: 'senyum', terms: ['senyum', 'smile'] },
  { key: 'eye-contact', terms: ['eye contact', 'kontak mata', 'tatapan'] },
  { key: 'namaste', terms: ['namaste'] },
  { key: 'berdiri', terms: ['berdiri', 'standing', 'postur'] },
  { key: 'seragam', terms: ['seragam', 'uniform', 'nametag'] },
  { key: 'timer-sla', terms: ['timer'] },
  { key: 'full-body', terms: ['full body', 'full-body'] },
  { key: 'tanpa-cut', terms: ['membaca skrip', 'baca skrip', 'cut'] },
];

/** Memetakan label poin checklist ke kunci visual kanonik (senyum, namaste, dst.); null bila tidak dikenal. */
function visualPointKey(point: string): string | null {
  const p = String(point || '').toLowerCase();
  for (const { key, terms } of VISUAL_POINT_KEYS) {
    if (terms.some((t) => p.includes(t))) return key;
  }
  return null;
}

/** Memeriksa apakah item checklist masih placeholder visual Cabang A yang menunggu bukti Cabang B. */
function isVisualPlaceholder(item: Pass2ScriptChecklistItem): boolean {
  return `${item.reasoning || ''} ${item.evidence || ''}`.includes(PASS2_VISUAL_PLACEHOLDER_REASONING);
}

/**
 * Menggabungkan hasil Cabang A (teks) dan Cabang B (visual) menjadi satu GeminiEvalJson.
 * Input: `textBranch`, `visualBranch` (boleh null), dan `options` (error Cabang B, durasi video).
 * Return: objek gabungan; Cabang B menang untuk poin visual, findings dideduplikasi,
 * whatsappLines dibangun ulang dari findings, dan error Cabang B dicatat di branchErrors.
 * Post-validasi deterministik tetap dijalankan pemanggil setelah merge.
 */
export function mergePass2BranchResults(
  textBranch: Pass2TextBranchJson,
  visualBranch: Pass2VisualBranchJson | null,
  options: { visualBranchError?: Pass2BranchError | null; durationSeconds?: number | null } = {}
): GeminiEvalJson {
  const out: GeminiEvalJson = { ...textBranch };
  const normalizePoint = (s: string) =>
    String(s || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim()
      .replace(/\s+/g, ' ');

  const aItems = (Array.isArray(textBranch.scriptChecklist) ? textBranch.scriptChecklist : []).filter(
    (item): item is Pass2ScriptChecklistItem => Boolean(item && typeof item === 'object')
  );
  const bItems = (
    visualBranch && Array.isArray(visualBranch.scriptChecklist) ? visualBranch.scriptChecklist : []
  ).filter((item): item is Pass2ScriptChecklistItem => Boolean(item && typeof item === 'object'));
  const usedB = new Set<number>();
  const mergedItems: Pass2ScriptChecklistItem[] = [];
  for (const a of aItems) {
    const aNorm = normalizePoint(String(a.point || ''));
    const aKey = visualPointKey(String(a.point || ''));
    const aIsVisual = a.evidenceType === 'VISUAL' || a.evidenceType === 'VISUAL+AUDIO' || isVisualPlaceholder(a);
    const bIdx = aIsVisual
      ? bItems.findIndex((b, i) => {
          if (usedB.has(i)) return false;
          const bNorm = normalizePoint(String(b.point || ''));
          return (
            (!!aNorm && aNorm === bNorm) ||
            (!!aNorm && !!bNorm && (aNorm.includes(bNorm) || bNorm.includes(aNorm))) ||
            (aKey !== null && aKey === visualPointKey(String(b.point || '')))
          );
        })
      : -1;
    if (bIdx >= 0) {
      usedB.add(bIdx);
      const b = bItems[bIdx];
      mergedItems.push({
        ...a,
        point: a.point || b.point,
        quote_verbatim: b.quote_verbatim || a.quote_verbatim || '',
        timestamp: b.timestamp || a.timestamp || '',
        speaker: b.speaker ?? a.speaker ?? '',
        reasoning: b.reasoning || b.evidence || a.reasoning || a.evidence || '',
        evidence: b.evidence || b.reasoning || a.evidence || a.reasoning || '',
        met: typeof b.met === 'boolean' ? b.met : a.met,
        evidenceType: b.evidenceType || a.evidenceType,
      });
    } else if (!isVisualPlaceholder(a)) {
      mergedItems.push(a);
    }
    // Placeholder visual tanpa padanan Cabang B: dibuang (B adalah otoritas visual; bila B gagal, bukan kesalahan peserta).
  }
  bItems.forEach((b, i) => {
    if (!usedB.has(i)) mergedItems.push(b);
  });
  if (aItems.length > 0 || bItems.length > 0) out.scriptChecklist = mergedItems;

  const findingKey = (f: NonNullable<GeminiEvalJson['findings']>[number]) =>
    `${String(f.time || '').trim()}|${normalizePoint(String(f.wrong || f.shouldBe || '')).slice(0, 80)}`;
  const seenFindings = new Set<string>();
  const mergedFindings: NonNullable<GeminiEvalJson['findings']> = [];
  for (const f of [
    ...(Array.isArray(textBranch.findings) ? textBranch.findings : []),
    ...(visualBranch && Array.isArray(visualBranch.findings) ? visualBranch.findings : []),
  ]) {
    if (!f || (!String(f.wrong || '').trim() && !String(f.shouldBe || '').trim())) continue;
    const k = findingKey(f);
    if (seenFindings.has(k)) continue;
    seenFindings.add(k);
    mergedFindings.push(f);
  }
  out.findings = mergedFindings;

  const visualError = options.visualBranchError || null;
  const visualTech = String(visualBranch?.technicalStatus || '').trim();
  out.technicalStatus =
    visualTech ||
    String(textBranch.technicalStatus || '').trim() ||
    (visualError
      ? `Cabang visual (Branch B) gagal (${visualError.message}); senyum, eye contact, namaste/berdiri, dan seragam tidak terverifikasi pada cabang ini.`
      : '');

  const timerVisible = String(visualBranch?.slaTimerVisible || '').trim();
  if (!String(out.slaStatus || '').trim() && timerVisible) {
    const dur = options.durationSeconds;
    out.slaStatus =
      typeof dur === 'number' && Number.isFinite(dur) && dur > 0
        ? `TOTAL ${formatDuration(dur)} (timer pemutar terlihat: ${timerVisible})`
        : `Timer pemutar terlihat: ${timerVisible}`;
  }

  if (visualError) {
    out.branchErrors = [visualError];
  } else {
    delete out.branchErrors;
  }

  const rawWa = Array.isArray(textBranch.whatsappLines)
    ? textBranch.whatsappLines.map((l) => String(l ?? '').trim()).filter(Boolean)
    : [];
  const isTimestampedLine = (l: string) => /^\[?\d{1,3}:\d{2}(?::\d{2})?\]?\b/.test(l);
  const header =
    rawWa.length > 0 && !isTimestampedLine(rawWa[0]) && !/^tidak ada revisi/i.test(rawWa[0])
      ? rawWa[0]
      : undefined;
  const cleanTime = (t: string) => String(t || '').replace(/^\[|\]$/g, '').trim() || '00:00';
  const waBody: string[] = [];
  for (const f of mergedFindings) {
    const wrong = String(f.wrong || '').trim();
    const shouldBe = String(f.shouldBe || '').trim();
    if (isArticulationNote(`${wrong} ${shouldBe}`)) continue;
    const line = `${cleanTime(String(f.time || ''))} - ${wrong || shouldBe}`;
    if (line.trim() && !waBody.includes(line)) waBody.push(line);
  }
  out.whatsappLines = [...(header ? [header] : []), ...(waBody.length > 0 ? waBody : [NO_REVISION_LINE])];

  let fullReport = String(textBranch.fullReport || '').trim();
  if (visualTech && !fullReport.includes(visualTech.slice(0, 48))) {
    fullReport = `${fullReport}${fullReport ? '\n\n' : ''}Evaluasi visual (Branch B): ${visualTech}`;
  }
  if (timerVisible && !fullReport.includes(timerVisible)) {
    fullReport = `${fullReport}${fullReport ? '\n' : ''}Timer SLA yang terlihat pada pemutar video: ${timerVisible}.`;
  }
  if (visualError) {
    fullReport = `${fullReport}${fullReport ? '\n\n' : ''}[Cabang visual (Branch B) gagal] ${visualError.message} — hasil cabang teks tetap dipakai; gestur visual tidak terverifikasi dari cabang ini.`;
  }
  out.fullReport = fullReport;

  return out;
}

/** Mengubah token durasi "MM:SS" atau "H:MM:SS" menjadi detik; null bila tidak valid. */
function parseDurationToken(token: string): number | null {
  const parts = String(token).split(':').map((p) => Number(p.trim()));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return null;
}

/** Parse timestamp MM:SS (atau H:MM:SS) ketat; detik/menit ≥60 dianggap tidak valid. */
function parseTimestampSec(raw: string): number | null {
  const m = String(raw || '').replace(/^\[|\]$/g, '').trim().match(/^(\d{1,3}):(\d{2})(?::(\d{2}))?$/);
  if (!m) return null;
  const a = Number(m[1]);
  const b = Number(m[2]);
  const c = m[3] === undefined ? null : Number(m[3]);
  if (c === null) return b < 60 ? a * 60 + b : null;
  return b < 60 && c < 60 ? a * 3600 + b * 60 + c : null;
}

const UNCLEAR_EVIDENCE_REGEX = /tidak terdengar jelas|tidak jelas|kurang jelas|terhalang|tidak terlihat jelas|oklusi|meragukan/i;

/**
 * Perbaiki token durasi/verdict pada slaStatus yang mustahil terhadap durasi
 * video sumber: total tidak boleh meleset dari durasi asli, durasi inti tidak
 * boleh melebihi total video, dan LULUS/MELEBIHI harus sesuai batas maksimal.
 * Token yang sudah benar tidak disentuh (format asli dipertahankan).
 */
function sanitizeSlaStatus(slaStatus: string, sourceVideoDuration: number): string {
  const trueSec = Math.round(sourceVideoDuration);
  const tokens = [...slaStatus.matchAll(/\d{1,3}:\d{2}(?::\d{2})?/g)];
  if (tokens.length === 0) {
    return /LULUS SLA|MELEBIHI SLA/i.test(slaStatus)
      ? `${slaStatus.trim()} (total ${formatDuration(trueSec)})`
      : slaStatus;
  }
  const secs = tokens.map((t) => parseDurationToken(t[0]));
  const tokenStart = (i: number) => tokens[i].index ?? 0;
  const textBefore = (i: number) => {
    const from = i === 0 ? 0 : tokenStart(i - 1) + tokens[i - 1][0].length;
    return slaStatus.slice(from, tokenStart(i));
  };

  let limitIdx = -1;
  for (let i = 0; i < tokens.length; i++) {
    if (/batas maksimal|maks(?:imum)?/i.test(textBefore(i))) limitIdx = i;
  }
  if (limitIdx === -1) {
    for (let i = 1; i < tokens.length; i++) {
      if (textBefore(i).includes('/')) limitIdx = i;
    }
  }
  const durIdxs = tokens.map((_, i) => i).filter((i) => i !== limitIdx && secs[i] !== null);
  let totalIdx = -1;
  for (const i of durIdxs) {
    if (/\btotal\b/i.test(textBefore(i))) totalIdx = i;
  }
  const coreIdx = durIdxs.find((i) => i !== totalIdx) ?? -1;

  const totalMismatch = totalIdx !== -1 && Math.abs((secs[totalIdx] as number) - trueSec) > 1;
  // Core SLA matematis: 0 ≤ core ≤ total; core di atas total diturunkan ke total (idle/edukasi tidak pernah negatif).
  const coreMismatch = coreIdx !== -1 && (secs[coreIdx] as number) > trueSec;

  let expectedVerdict: string | null = null;
  if (limitIdx !== -1 && secs[limitIdx] !== null && coreIdx !== -1) {
    const comparand = coreMismatch ? trueSec : (secs[coreIdx] as number);
    expectedVerdict = comparand <= (secs[limitIdx] as number) ? 'LULUS SLA' : 'MELEBIHI SLA';
  }
  const verdictMatch = slaStatus.match(/MELEBIHI SLA|LULUS SLA/i);
  const verdictMismatch =
    expectedVerdict !== null &&
    (!verdictMatch || verdictMatch[0].toUpperCase() !== expectedVerdict);

  if (!totalMismatch && !coreMismatch && !verdictMismatch) return slaStatus;

  // Ganti token dari belakang agar indeks token sebelumnya tetap valid.
  const replacements: Array<{ index: number; text: string }> = [];
  if (totalMismatch) replacements.push({ index: totalIdx, text: formatDuration(trueSec) });
  if (coreMismatch) replacements.push({ index: coreIdx, text: formatDuration(trueSec) });
  replacements.sort((a, b) => tokenStart(b.index) - tokenStart(a.index));
  let result = slaStatus;
  for (const r of replacements) {
    const start = tokenStart(r.index);
    result = result.slice(0, start) + r.text + result.slice(start + tokens[r.index][0].length);
  }
  if (expectedVerdict) {
    result = verdictMatch
      ? result.replace(/MELEBIHI SLA|LULUS SLA/i, expectedVerdict)
      : `${expectedVerdict} ${result.trim()}`;
  }
  return result;
}

/** Nama kanonis Quote-Then-Score adalah "reasoning"; "evidence" adalah alias legacy yang masih dibaca/ditulis parser lama (re-verify di evaluator.ts). Sinkronkan keduanya. */
function syncChecklistReasoningEvidence(
  item: NonNullable<GeminiEvalJson['scriptChecklist']>[number]
): void {
  const reasoning = String(item.reasoning || '').trim();
  const evidence = String(item.evidence || '').trim();
  const synced =
    reasoning && evidence && evidence.startsWith(reasoning) && evidence.length > reasoning.length
      ? evidence
      : reasoning || evidence;
  if (synced) {
    item.reasoning = synced;
    item.evidence = synced;
  }
}

/**
 * Post-validasi deterministik hasil Pass 2 agar konsisten dan jujur.
 * Input: `parsed` JSON model, `sourceVideoDuration`, dan `options` status re-verify.
 * Return: salinan yang diperbaiki — whatsappLines dibangun ulang, catatan artikulasi
 * dibuang, SLA/timestamp diselaraskan, confidence diisi, dan aiAccuracyScore dihitung
 * ulang (1-100) secara deterministik.
 */
export function postValidateEvaluationResult(
  parsed: GeminiEvalJson,
  sourceVideoDuration?: number | null,
  options?: { reverifyMismatch?: boolean; reverifyStatus?: string }
): GeminiEvalJson {
  if (!parsed || typeof parsed !== 'object') return parsed;
  const out: GeminiEvalJson = { ...parsed };
  if (out.isMismatch) {
    out.auditMode =
      out.auditMode === 'visual_inspection' || out.auditMode === 'hybrid' ? out.auditMode : 'roleplay';
    const modelScore = Number(out.aiAccuracyScore);
    out.aiAccuracyScore =
      Number.isFinite(modelScore) && modelScore >= 1 && modelScore <= 100 ? Math.round(modelScore) : 40;
    out.aiAccuracyReason = 'Video terdeteksi tidak sesuai skrip sehingga akurasi penilaian konten tidak dapat dinilai penuh.';
    return out;
  }

  const trueSec =
    typeof sourceVideoDuration === 'number' && Number.isFinite(sourceVideoDuration) && sourceVideoDuration > 0
      ? Math.round(sourceVideoDuration)
      : null;
  let timestampCorrected = false;

  const findings = Array.isArray(out.findings) ? out.findings : [];

  // Mode audit + evidenceType per poin (Stage 1): nilai tak dikenal -> roleplay/inferensi generik (kompatibel hasil lama).
  out.auditMode =
    out.auditMode === 'visual_inspection' || out.auditMode === 'hybrid' || out.auditMode === 'roleplay'
      ? out.auditMode
      : 'roleplay';
  // Hanya visual_inspection yang mengabaikan kejelasan audio; roleplay/hybrid tetap kena penalti audio.
  const isVisualInspection = out.auditMode === 'visual_inspection';
  type ChecklistItem = NonNullable<GeminiEvalJson['scriptChecklist']>[number];
  const isUnverifiableNonVideo = (c: ChecklistItem | null | undefined): boolean => {
    if (!c || c.evidenceType !== 'NON_VIDEO' || c.met !== false) return false;
    const evidence = String(c.evidence || '').trim();
    return !evidence || evidence.includes(NON_VIDEO_EVIDENCE) || UNCLEAR_EVIDENCE_REGEX.test(evidence);
  };
  if (Array.isArray(out.scriptChecklist)) {
    out.scriptChecklist = out.scriptChecklist.map((c) => {
      if (!c || typeof c !== 'object') return c;
      const validEvidence =
        c.evidenceType === 'VISUAL' || c.evidenceType === 'AUDIO' || c.evidenceType === 'VISUAL+AUDIO' || c.evidenceType === 'NON_VIDEO';
      const evidenceType: EvidenceType = validEvidence
        ? (c.evidenceType as EvidenceType)
        : inferEvidenceType(String(c.point || ''), out.auditMode);
      const tagged = {
        ...c,
        evidenceType,
        quote_verbatim: String(c.quote_verbatim ?? ''),
        timestamp: String(c.timestamp ?? ''),
        speaker: String(c.speaker ?? ''),
      };
      syncChecklistReasoningEvidence(tagged);
      return isUnverifiableNonVideo(tagged)
        ? {
            ...tagged,
            quote_verbatim: '',
            speaker: '',
            reasoning: NON_VIDEO_EVIDENCE,
            evidence: NON_VIDEO_EVIDENCE,
            timestamp: '',
          }
        : tagged;
    });
  }
  const unverifiableNonVideoPoints = (Array.isArray(out.scriptChecklist) ? out.scriptChecklist : [])
    .filter(isUnverifiableNonVideo)
    .map((c) => String(c?.point || '').trim())
    .filter(Boolean);

  // Timestamp > durasi sumber: baris transcript mustahil dibuang; timestamp findings/checklist di-clamp ke akhir video.
  if (trueSec !== null && Array.isArray(out.transcript)) {
    const kept = out.transcript.filter((r) => {
      const sec = r ? parseTimestampSec(String(r.time || '')) : null;
      if (sec !== null && sec > trueSec + 1) {
        timestampCorrected = true;
        return false;
      }
      return true;
    });
    if (kept.length !== out.transcript.length) out.transcript = kept;
  }

  const clampTime = (raw: string): string => {
    const clean = String(raw || '').replace(/^\[|\]$/g, '').trim();
    const sec = parseTimestampSec(clean);
    if (trueSec !== null && sec !== null && sec > trueSec) {
      timestampCorrected = true;
      return formatDuration(trueSec);
    }
    return clean;
  };

  // Confidence: verified hanya bila eksplisit valid DAN bukti tidak ditandai tidak jelas; selain itu uncertain (jujur).
  const transcriptUnclearAt = (t: string) => {
    if (isVisualInspection) return false;
    const sec = parseTimestampSec(t);
    if (sec === null || !Array.isArray(out.transcript)) return false;
    return out.transcript.some(
      (r) => parseTimestampSec(String(r?.time || '')) === sec && UNCLEAR_EVIDENCE_REGEX.test(String(r?.text || ''))
    );
  };
  const normalizedFindings = findings
    .filter((f) => f && (String(f.wrong || '').trim() || String(f.shouldBe || '').trim()))
    .map((f) => {
      const time = clampTime(String(f.time || ''));
      const clamped = time !== String(f.time || '').replace(/^\[|\]$/g, '').trim();
      const weak =
        clamped ||
        transcriptUnclearAt(time) ||
        UNCLEAR_EVIDENCE_REGEX.test(`${f.quote_verbatim || ''} ${f.wrong || ''} ${f.shouldBe || ''}`);
      const confidence: 'verified' | 'uncertain' =
        f.confidence === 'verified' && !weak ? 'verified' : 'uncertain';
      return {
        ...f,
        quote_verbatim: String(f.quote_verbatim ?? ''),
        speaker: String(f.speaker ?? ''),
        time,
        confidence,
      };
    });
  // Findings untuk poin NON_VIDEO yang tidak dapat diverifikasi dibuang: bukan kesalahan peserta, tanpa penalti skor.
  out.findings = normalizedFindings.filter(
    (f) => !`${f.wrong || ''} ${f.shouldBe || ''}`.includes(NON_VIDEO_EVIDENCE)
  );
  if (trueSec !== null && Array.isArray(out.scriptChecklist)) {
    out.scriptChecklist = out.scriptChecklist.map((c) =>
      c && c.timestamp ? { ...c, timestamp: clampTime(String(c.timestamp)) } : c
    );
  }

  const substantiveFindings = out.findings.filter(
    (f) => !isArticulationNote(`${f.wrong || ''} ${f.shouldBe || ''}`)
  );

  const rawLines = Array.isArray(out.whatsappLines)
    ? out.whatsappLines.map((l) => String(l).trim()).filter(Boolean)
    : [];
  const isTimestampedLine = (l: string) => /^\[?\d{1,3}:\d{2}(?::\d{2})?\]?\b/.test(l);
  const isNoRevisionLine = (l: string) => /^tidak ada revisi/i.test(l);

  const cleanedLines = rawLines.filter(
    (l) => !isArticulationNote(l) && !l.includes(NON_VIDEO_EVIDENCE)
  );
  const header =
    cleanedLines.length > 0 && !isTimestampedLine(cleanedLines[0]) && !isNoRevisionLine(cleanedLines[0])
      ? cleanedLines[0]
      : undefined;
  let body = (header ? cleanedLines.slice(1) : cleanedLines).filter((l) => !isNoRevisionLine(l));
  if (trueSec !== null) {
    body = body.map((l) => {
      const m = l.match(/^(\[?)(\d{1,3}:\d{2}(?::\d{2})?)(\]?)\b/);
      if (!m) return l;
      return `${m[1]}${clampTime(m[2])}${m[3]}${l.slice(m[0].length)}`;
    });
  }

  const unmetChecklist = (Array.isArray(out.scriptChecklist) ? out.scriptChecklist : []).filter(
    (c) =>
      c &&
      c.met === false &&
      !isUnverifiableNonVideo(c) &&
      String(c.point || '').trim() &&
      !isArticulationNote(`${c.point || ''} ${c.evidence || ''}`)
  );
  const cleanTime = (t: string) => String(t || '').replace(/^\[|\]$/g, '').trim() || '00:00';
  const findingLine = (f: NonNullable<GeminiEvalJson['findings']>[number]) =>
    `${cleanTime(String(f.time || ''))} - ${String(f.wrong || '').trim() || String(f.shouldBe || '').trim()}`;

  if (substantiveFindings.length > 0) {
    if (body.length === 0) {
      body = substantiveFindings.map(findingLine);
    } else {
      const bodyTimes = new Set(
        body.map((l) => l.match(/\[?(\d{1,3}:\d{2}(?::\d{2})?)\]?/)?.[1]).filter(Boolean)
      );
      for (const f of substantiveFindings) {
        const t = cleanTime(String(f.time || ''));
        const line = findingLine(f);
        if (!bodyTimes.has(t) && !body.includes(line)) body.push(line);
      }
    }
  } else if (body.length === 0 && unmetChecklist.length > 0) {
    body = unmetChecklist.map((c) => `${cleanTime(String(c.timestamp || ''))} - ${String(c.point || '').trim()}`);
  } else if (body.length === 0) {
    body = [NO_REVISION_LINE];
  }
  out.whatsappLines = [...(header ? [header] : []), ...body];

  // Normalisasi sinyal Stage 7: buang rentang tak valid, clamp ke durasi sumber, turunkan needsReverify bila model luput.
  const reverifyRequested =
    out.needsReverify === true ||
    (Array.isArray(out.reverifyRanges) && out.reverifyRanges.length > 0);
  const validRanges = (Array.isArray(out.reverifyRanges) ? out.reverifyRanges : [])
    .filter(
      (r) =>
        r &&
        Number.isFinite(Number(r.startSec)) &&
        Number.isFinite(Number(r.endSec)) &&
        Number(r.endSec) > Number(r.startSec) &&
        (trueSec === null || Number(r.startSec) < trueSec) &&
        // Re-verify audio tidak berguna untuk poin NON_VIDEO yang memang tidak ada di video.
        !unverifiableNonVideoPoints.some((point) => {
          const reason = String(r.reason || '').trim().toLowerCase();
          const p = point.toLowerCase();
          return reason.length >= 8 && (reason.includes(p) || p.includes(reason));
        })
    )
    .map((r) => ({
      startSec: Number(r.startSec),
      endSec: trueSec === null ? Number(r.endSec) : Math.min(Number(r.endSec), trueSec),
      reason: String(r.reason || '').trim(),
    }))
    .filter((r) => r.endSec > r.startSec);
  out.reverifyRanges = validRanges;
  if (typeof out.needsReverify !== 'boolean') {
    out.needsReverify = validRanges.length > 0;
  } else if (!out.needsReverify) {
    out.reverifyRanges = [];
  }

  let slaCorrected = false;
  if (
    typeof out.slaStatus === 'string' &&
    out.slaStatus.trim() &&
    trueSec !== null
  ) {
    const sanitized = sanitizeSlaStatus(out.slaStatus, trueSec);
    slaCorrected = sanitized !== out.slaStatus;
    out.slaStatus = sanitized;
  }

  // Skor akurasi AI jujur (deterministik): penalti audio/visual tidak jelas, finding uncertain, mismatch Stage 7, koreksi.
  const unclearAudioCount = isVisualInspection
    ? 0
    : (Array.isArray(out.transcript) ? out.transcript : []).filter((r) =>
        UNCLEAR_EVIDENCE_REGEX.test(String(r?.text || ''))
      ).length;
  const unclearVisualCount = (Array.isArray(out.scriptChecklist) ? out.scriptChecklist : []).filter(
    (c) => !isUnverifiableNonVideo(c) && UNCLEAR_EVIDENCE_REGEX.test(String(c?.evidence || ''))
  ).length;
  const uncertainCount = substantiveFindings.filter((f) => f.confidence === 'uncertain').length;
  const reverifyStatus = String(options?.reverifyStatus || '').trim().toUpperCase();
  const reverifyText = String(out.fullReport || '');
  const reverifyMismatch =
    options?.reverifyMismatch === true ||
    reverifyStatus === 'TERBANTAHKAN' ||
    reverifyStatus === 'TIDAK JELAS' ||
    /Re-verify terarget[^]]*—\s*(TERBANTAHKAN|TIDAK JELAS)/i.test(reverifyText);
  const reverifyConfirmed =
    !reverifyMismatch &&
    (reverifyStatus === 'TERKONFIRMASI' || /Re-verify terarget[^]]*—\s*TERKONFIRMASI/i.test(reverifyText));

  const unclearPenalty = Math.min(30, unclearAudioCount * 6 + unclearVisualCount * 4);
  const uncertainPenalty = Math.min(40, uncertainCount * 8);
  const reverifyPenalty = reverifyMismatch ? 15 : reverifyConfirmed ? 5 : reverifyRequested ? 5 : 0;
  const correctionPenalty = (timestampCorrected ? 5 : 0) + (slaCorrected ? 5 : 0);
  out.aiAccuracyScore = Math.max(
    1,
    Math.min(100, 100 - unclearPenalty - uncertainPenalty - reverifyPenalty - correctionPenalty)
  );
  const penaltyParts: string[] = [];
  if (unclearAudioCount > 0) penaltyParts.push(`${unclearAudioCount} segmen audio tidak jelas`);
  if (unclearVisualCount > 0) penaltyParts.push(`${unclearVisualCount} bukti visual tidak jelas`);
  if (uncertainCount > 0) penaltyParts.push(`${uncertainCount} temuan berconfidence uncertain`);
  if (reverifyMismatch) penaltyParts.push('mismatch re-verify Stage 7');
  else if (reverifyRequested) penaltyParts.push('keraguan awal yang memerlukan re-verify Stage 7');
  if (timestampCorrected) penaltyParts.push('timestamp melebihi durasi video yang harus dikoreksi');
  if (slaCorrected) penaltyParts.push('perhitungan SLA yang harus dikoreksi');
  const nonVideoNote =
    unverifiableNonVideoPoints.length > 0
      ? `${unverifiableNonVideoPoints.length} poin NON_VIDEO ditandai ${NON_VIDEO_EVIDENCE} tanpa penalti skor`
      : '';
  out.aiAccuracyReason =
    penaltyParts.length > 0
      ? `Skor diturunkan karena ${[...penaltyParts, ...(nonVideoNote ? [nonVideoNote] : [])].join(', ')}.`
      : `${isVisualInspection ? 'Visual jelas' : 'Audio dan visual jelas'}, semua temuan terverifikasi, tidak ada koreksi timestamp/SLA maupun mismatch re-verify${nonVideoNote ? `, dan ${nonVideoNote}` : ''}.`;

  return out;
}

/**
 * Mem-parse teks respons model menjadi objek JSON evaluasi.
 * Input: `rawText` respons mentah (boleh dibungkus blok ```json).
 * Return: GeminiEvalJson atau null; alias `evidence`/`reasoning` pada scriptChecklist
 * ikut disinkronkan saat parsing.
 */
export function tryParseEvalJson(rawText: string): GeminiEvalJson | null {
  const cleaned = (rawText || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const candidates = [cleaned];
  const firstBrace = cleaned.indexOf('{');
  const lastBrace = cleaned.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    candidates.push(cleaned.slice(firstBrace, lastBrace + 1));
  }
  for (const candidate of candidates) {
    if (!candidate.startsWith('{')) continue;
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object') {
        const result = parsed as GeminiEvalJson;
        if (Array.isArray(result.scriptChecklist)) {
          for (const item of result.scriptChecklist) {
            if (item && typeof item === 'object') syncChecklistReasoningEvidence(item);
          }
        }
        return result;
      }
    } catch {
      // try next candidate
    }
  }
  return null;
}

/**
 * Mendeteksi apakah video dianggap tidak cocok dengan panduan/skrip.
 * Input: `rawText` respons model.
 * Return: alasan mismatch (dari JSON atau penanda `[TIDAK_SESUAI_SKRIP]`), atau null
 * bila video dianggap sesuai.
 */
export function detectScriptMismatch(rawText: string): string | null {
  const json = tryParseEvalJson(rawText);
  if (json) {
    if (json.isMismatch) {
      return (
        (json.mismatchReason || '').trim() ||
        'Video tidak sesuai atau skenario tidak ditemukan di dalam file panduan yang diunggah.'
      );
    }
    return null;
  }

  const trimmed = (rawText || '').trim();
  if (!trimmed) return null;

  const markerMatch = trimmed.match(/\[TIDAK_SESUAI_SKRIP\]\s*(?:Alasan\s*:\s*)?([\s\S]*)/i);
  if (markerMatch) {
    const reason = markerMatch[1].trim();
    return reason || 'Video tidak sesuai atau skenario tidak ditemukan di dalam file panduan yang diunggah.';
  }

  return null;
}

/**
 * Menyusun laporan markdown lengkap (transkrip, temuan, ringkasan WhatsApp).
 * Input: `params` berisi transcript, findings, whatsappLines, dan narrativeSummary opsional.
 * Return: string markdown untuk disimpan/ditampilkan di UI hasil.
 */
export function formatFullReportMarkdown(params: {
  transcript: TranscriptRow[];
  findings: FindingItem[];
  whatsappLines: string[];
  narrativeSummary?: string;
}): string {
  const { transcript, findings, whatsappLines, narrativeSummary } = params;

  const transcriptSection =
    transcript.length > 0
      ? transcript.map((row) => `- [${row.time}] ${row.role}: ${row.text}`).join('\n')
      : '- Transkrip dialog tidak tersedia.';

  const findingsSection =
    findings.length > 0
      ? findings
          .map(
            (f, idx) =>
              `${idx + 1}. **Timestamp ${f.time}**${f.confidence ? ` (${f.confidence})` : ''}\n   - Salah karena apa: ${f.wrong || '-'}\n   - Seharusnya apa: ${f.shouldBe || '-'}`
          )
          .join('\n\n')
      : '- Tidak ada ketidaksesuaian yang ditemukan — sudah sesuai kriteria utama.';

  const waText = cleanWhatsAppText(whatsappLines) || 'Tidak ada revisi, sudah sesuai semua kriteria.';

  const parts = [
    ...(narrativeSummary && narrativeSummary.trim()
      ? [`### Ringkasan Evaluasi\n${narrativeSummary.trim()}`]
      : []),
    `### 1. Rincian Perkataan / Transkrip Lengkap\n${transcriptSection}`,
    `### 2. Catatan Kesalahan & Timestamp\n${findingsSection}`,
    `### 3. Format Ringkasan Siap Kirim WhatsApp\n\`\`\`\n${waText}\n\`\`\``,
  ];

  return parts.join('\n\n');
}

/**
 * Mengubah respons mentah model menjadi EvaluationRecord siap tampil di UI.
 * Input: `rawText`, `fallbackParticipant`, `videoName`, `guides`, dan `usedModel` opsional.
 * Return: record evaluasi lengkap (transkrip, temuan, WhatsApp, skor, checklist, laporan);
 * mendukung jalur JSON utama maupun fallback parsing markdown lama.
 */
export function parseEvaluationMarkdown(
  rawText: string,
  fallbackParticipant: string,
  videoName: string,
  guides: GuideItem[],
  usedModel?: string
): EvaluationRecord {
  const createdAt = new Date().toLocaleString('id-ID', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

  const json = tryParseEvalJson(rawText);
  if (json) {
    const transcript: TranscriptRow[] = Array.isArray(json.transcript)
      ? json.transcript
          .filter((r) => r && (r.text || r.role))
          .map((r) => ({
            time: String(r.time || '00:00').replace(/^\[|\]$/g, '').trim(),
            role: String(r.role || 'Pembicara').replace(/[*`]/g, '').trim(),
            text: String(r.text || '').replace(/^\*+\s*/, '').replace(/\s*\*+$/, '').trim(),
          }))
      : [];

    const findings: FindingItem[] = Array.isArray(json.findings)
      ? json.findings
          .filter((f) => f && (f.wrong || f.shouldBe))
          .map((f) => ({
            quote_verbatim: String(f.quote_verbatim || '').trim(),
            time: String(f.time || '00:00').replace(/^\[|\]$/g, '').trim(),
            speaker: String(f.speaker || '').trim(),
            wrong: String(f.wrong || '').trim(),
            shouldBe: String(f.shouldBe || '').trim(),
            confidence: f.confidence === 'verified' ? ('verified' as const) : ('uncertain' as const),
          }))
      : [];

    const rawWa =
      Array.isArray(json.whatsappLines) && json.whatsappLines.length > 0
        ? json.whatsappLines.map((l) => String(l))
        : [fallbackParticipant, 'Tidak ada revisi, sudah sesuai semua kriteria.'];
    const waLines = cleanWhatsAppText(rawWa)
      .split('\n')
      .map((l) => l.trimEnd())
      .filter(Boolean);
    if (
      waLines.length === 0 ||
      /^\d{1,2}:\d{2}/.test(waLines[0]) ||
      /^Tidak ada revisi/i.test(waLines[0]) ||
      /^Nama Peserta\s*\/\s*Cabang/i.test(waLines[0])
    ) {
      if (waLines[0] && /^Nama Peserta\s*\/\s*Cabang/i.test(waLines[0])) {
        waLines[0] = fallbackParticipant;
      } else {
        waLines.unshift(fallbackParticipant);
      }
    }

    const modelLabel = usedModel
      ? FREE_GEMINI_MODELS.find((m) => m.id === usedModel)?.label || usedModel
      : '';
    const techBase = (json.technicalStatus || '').trim() || 'MEDIA_RESOLUTION_LOW';

    return {
      id: Date.now().toString(),
      participantName: fallbackParticipant,
      videoName,
      createdAt,
      roleBadge: (json.role || '').trim() || 'Hasil Evaluasi AI',
      guideFile: (json.guideFile || '').trim() || guides.map((g) => g.name).join(', '),
      slaStatus: (json.slaStatus || '').trim() || 'Evaluasi Selesai',
      technicalStatus: modelLabel ? `${techBase} • ${modelLabel}` : techBase,
      whatsappLines: waLines,
      transcript: transcript.length > 0 ? transcript : undefined,
      findings: findings.length > 0 ? findings : undefined,
      aiAccuracyScore:
        typeof json.aiAccuracyScore === 'number' && Number.isFinite(json.aiAccuracyScore)
          ? Math.max(1, Math.min(100, Math.round(json.aiAccuracyScore)))
          : undefined,
      aiAccuracyReason: (json.aiAccuracyReason || '').trim() || undefined,
      auditMode:
        json.auditMode === 'visual_inspection' || json.auditMode === 'hybrid' || json.auditMode === 'roleplay'
          ? json.auditMode
          : undefined,
      scriptChecklist:
        Array.isArray(json.scriptChecklist) && json.scriptChecklist.length > 0
          ? json.scriptChecklist
              .map((c) => ({
                point: String(c?.point || '').trim(),
                quote_verbatim: String(c?.quote_verbatim || ''),
                timestamp: String(c?.timestamp || ''),
                speaker: String(c?.speaker || ''),
                reasoning: String(c?.reasoning || c?.evidence || ''),
                evidenceType: c?.evidenceType,
                met: c?.met,
                evidence: String(c?.evidence || c?.reasoning || ''),
              }))
              .filter((c) => c.point)
          : undefined,
      rawMarkdown: formatFullReportMarkdown({
        transcript,
        findings,
        whatsappLines: waLines,
        narrativeSummary: (json.fullReport || '').trim(),
      }),
    };
  }

  const waMatch = rawText.match(/###\s*4\.[\s\S]*?```(?:[a-zA-Z0-9_-]+)?\n?([\s\S]*?)```/i);
  let waRaw = waMatch ? waMatch[1] : '';
  if (!waRaw) {
    const sec4Fallback = rawText.match(/###\s*4\.[^\n]*\n([\s\S]*)$/i);
    waRaw = sec4Fallback ? sec4Fallback[1] : `${fallbackParticipant}\nTidak ada revisi, sudah sesuai semua kriteria.`;
  }
  const waLines = cleanWhatsAppText([waRaw])
    .split('\n')
    .map((l) => l.trimEnd())
    .filter(Boolean);
  if (
    waLines.length === 0 ||
    /^\d{1,2}:\d{2}/.test(waLines[0]) ||
    /^Tidak ada revisi/i.test(waLines[0]) ||
    /^Nama Peserta\s*\/\s*Cabang/i.test(waLines[0])
  ) {
    if (waLines[0] && /^Nama Peserta\s*\/\s*Cabang/i.test(waLines[0])) {
      waLines[0] = fallbackParticipant;
    } else {
      waLines.unshift(fallbackParticipant);
    }
  }

  const sec1Match = rawText.match(/###\s*1\.[\s\S]*?(?=###\s*2\.|$)/i);
  const sec1 = sec1Match ? sec1Match[0] : '';
  const roleMatch = sec1.match(/Peran\s*:\s*(.+)/i);
  const guideMatch = sec1.match(/File Panduan(?: Acuan)?\s*:\s*(.+)/i);
  const slaMatch = sec1.match(/Status SLA\s*:\s*(.+)/i);
  const techMatch = sec1.match(/Kepatuhan Teknis\s*:\s*(.+)/i);

  const sec2Match = rawText.match(/###\s*2\.[\s\S]*?(?=###\s*3\.|$)/i);
  const transcript: TranscriptRow[] = [];
  if (sec2Match) {
    const lines = sec2Match[0].split('\n');
    for (const line of lines) {
      const m = line.match(/^\s*[-*]?\s*`?\[?(\d{1,2}:\d{2}(?::\d{2})?)\]?`?\s*([^:]+):\s*(.+)$/);
      if (m) {
        const cleanRole = m[2].replace(/[*`]/g, '').trim();
        const cleanText = m[3]
          .replace(/^\*+\s*/, '')
          .replace(/\s*\*+$/, '')
          .trim();
        transcript.push({ time: m[1].trim(), role: cleanRole, text: cleanText });
      }
    }
  }

  const sec3Match = rawText.match(/###\s*3\.[\s\S]*?(?=###\s*4\.|$)/i);
  const findings: FindingItem[] = [];
  if (sec3Match) {
    const blocks = sec3Match[0].split(/(?=[-*\s]*Timestamp\s*:)/i);
    for (const block of blocks) {
      const tMatch = block.match(/Timestamp\s*:\s*`?(\d{1,2}:\d{2}(?::\d{2})?)`?/i);
      const wrongMatch = block.match(/Salah karena apa\s*:\s*([\s\S]*?)(?=[-*\s]*Seharusnya apa\s*:|$)/i);
      const shouldMatch = block.match(/Seharusnya apa\s*:\s*([\s\S]*?)$/i);
      if (tMatch && (wrongMatch || shouldMatch)) {
        findings.push({
          time: tMatch[1].trim(),
          wrong: (wrongMatch?.[1] || '').replace(/\n+/g, ' ').trim(),
          shouldBe: (shouldMatch?.[1] || '').replace(/\n+/g, ' ').trim(),
        });
      }
    }
  }

  return {
    id: Date.now().toString(),
    participantName: fallbackParticipant,
    videoName,
    createdAt,
    roleBadge: roleMatch ? roleMatch[1].replace(/[*`]/g, '').trim() : 'Hasil Evaluasi AI',
    guideFile: guideMatch
      ? guideMatch[1].replace(/[*`]/g, '').trim()
      : guides.map((g) => g.name).join(', '),
    slaStatus: slaMatch ? slaMatch[1].replace(/[*`]/g, '').trim() : 'Evaluasi Selesai',
    technicalStatus: techMatch ? techMatch[1].replace(/[*`]/g, '').trim() : 'MEDIA_RESOLUTION_LOW',
    whatsappLines: waLines,
    transcript: transcript.length > 0 ? transcript : undefined,
    findings: findings.length > 0 ? findings : undefined,
    rawMarkdown: rawText,
  };
}
