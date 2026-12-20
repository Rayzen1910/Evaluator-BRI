/**
 * Auto-learning lokal (browser): koreksi auditor + glosarium custom.
 * DB khusus `bri_evaluator_learning_db` — terpisah dari
 * `bri_roleplay_evaluator_db` (panduan mingguan) agar reset Senin tidak menghapus memori ini.
 */

const DB_NAME = 'bri_evaluator_learning_db';
const DB_VERSION = 1;
const CORRECTIONS_STORE = 'corrections';
const GLOSSARY_STORE = 'custom_glossary';
const MAX_CORRECTIONS = 100;

/** Role tag yang dikenal untuk koreksi auditor. */
export type CorrectionRole = 'Satpam/GM' | 'Teller' | 'CS' | 'UB';

const CORRECTION_ROLES: readonly CorrectionRole[] = ['Satpam/GM', 'Teller', 'CS', 'UB'];

/** Istilah inti BRI yang selalu masuk vocabulary. */
export const CORE_BRI_TERMS: readonly string[] = [
  'BRImo',
  'Qlola',
  'IKD',
  'KUR',
  'BRILink',
  'Simpedes',
  'BritAma',
  'QRIS',
  'KYC',
  'KTP',
  'KK',
  'NPWP',
  'WIC',
  'SLA',
];

const MAX_VOCABULARY_TERMS = 1000;

export interface AuditorCorrectionInput {
  role?: string;
  /** Tag peran (opsional) — dipakai untuk retrieval koreksi per role. */
  roleTag?: CorrectionRole;
  point: string;
  aiMet: boolean;
  auditorMet: boolean;
  note?: string;
  timestamp?: number | string;
  /** Istilah audio yang salah dengar (opsional) — masuk custom vocabulary. */
  misheardAudioTerm?: string;
}

export interface AuditorCorrection {
  id?: number;
  role: string;
  roleTag?: CorrectionRole;
  point: string;
  aiMet: boolean;
  auditorMet: boolean;
  note: string;
  timestamp: number;
  misheardAudioTerm?: string;
}

export type LearningCorrection = AuditorCorrection;

/** Menormalkan teks poin menjadi kunci pencarian (huruf kecil, spasi tunggal). */
const normalizePointKey = (point: string): string =>
  point.trim().toLowerCase().replace(/\s+/g, ' ');

/** Memotong nilai apa pun menjadi string bersih dengan panjang maksimum tertentu. */
const trimSlice = (value: unknown, max: number): string =>
  String(value ?? '').trim().slice(0, max);

/**
 * Menormalkan role tag ke salah satu nilai kanonik (Satpam/GM, Teller, CS, UB).
 * Input: `value` nilai bebas.
 * Return: CorrectionRole yang cocok, atau undefined bila kosong/tidak dikenal.
 */
function normalizeRoleTag(value: unknown): CorrectionRole | undefined {
  const tag = trimSlice(value, 100).toLowerCase();
  if (!tag) return undefined;
  return CORRECTION_ROLES.find((r) => r.toLowerCase() === tag);
}

/**
 * Membuka (dan bila perlu membuat) database IndexedDB `bri_evaluator_learning_db`.
 * Return: Promise<IDBDatabase> atau null bila IndexedDB tidak tersedia/gagal dibuka;
 * saat upgrade, object store koreksi dan glosarium dibuat.
 */
function openLearningDB(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION);
    } catch {
      resolve(null);
      return;
    }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(CORRECTIONS_STORE)) {
        const store = db.createObjectStore(CORRECTIONS_STORE, {
          keyPath: 'id',
          autoIncrement: true,
        });
        store.createIndex('timestamp', 'timestamp', { unique: false });
      }
      if (!db.objectStoreNames.contains(GLOSSARY_STORE)) {
        db.createObjectStore(GLOSSARY_STORE, { keyPath: 'key' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(null);
    request.onblocked = () => resolve(null);
  });
}

/**
 * Menunggu transaksi IndexedDB selesai.
 * Input: `tx` transaksi.
 * Return: Promise<boolean> true bila complete, false bila error/abort.
 */
function transactionDone(tx: IDBTransaction): Promise<boolean> {
  return new Promise((resolve) => {
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => resolve(false);
    tx.onabort = () => resolve(false);
  });
}

/**
 * Menunggu hasil satu request IndexedDB tanpa melempar error.
 * Input: `request` request IndexedDB.
 * Return: Promise berisi hasil request, atau undefined bila gagal.
 */
function requestResult<T>(request: IDBRequest<T>): Promise<T | undefined> {
  return new Promise((resolve) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(undefined);
  });
}

/**
 * Mengambil seluruh koreksi auditor dari IndexedDB, terbaru lebih dulu.
 * Input: `db` koneksi aktif.
 * Return: array AuditorCorrection terurut berdasarkan timestamp.
 */
async function getAllCorrections(db: IDBDatabase): Promise<AuditorCorrection[]> {
  const rows = await requestResult(
    db.transaction(CORRECTIONS_STORE, 'readonly').objectStore(CORRECTIONS_STORE).getAll()
  );
  return (Array.isArray(rows) ? rows : [])
    .filter((r): r is AuditorCorrection => !!r && typeof r === 'object')
    .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
}

/**
 * Menyimpan satu koreksi auditor ke IndexedDB (best-effort, tidak menggagalkan evaluasi).
 * Input: `input` berisi poin, penilaian AI vs auditor, catatan, timestamp, dan istilah salah dengar.
 * Efek samping: record ditambahkan; bila melebihi 100 koreksi, record terlama dihapus.
 */
export async function saveAuditorCorrection(input: AuditorCorrectionInput): Promise<void> {
  const point = trimSlice(input?.point, 500);
  if (!point) return;
  const tsRaw =
    typeof input.timestamp === 'string' ? Date.parse(input.timestamp) : Number(input.timestamp);
  const roleTag = normalizeRoleTag(input.roleTag);
  const record: AuditorCorrection = {
    role: trimSlice(input.role, 100) || roleTag || '',
    point,
    aiMet: !!input.aiMet,
    auditorMet: !!input.auditorMet,
    note: trimSlice(input.note, 1000),
    timestamp: Number.isFinite(tsRaw) && tsRaw > 0 ? tsRaw : Date.now(),
  };
  // Field baru bersifat opsional agar record lama di IndexedDB tetap terbaca.
  if (roleTag) record.roleTag = roleTag;
  const misheard = trimSlice(input.misheardAudioTerm, 200);
  if (misheard) record.misheardAudioTerm = misheard;
  const db = await openLearningDB();
  if (!db) return;
  try {
    const tx = db.transaction(CORRECTIONS_STORE, 'readwrite');
    tx.objectStore(CORRECTIONS_STORE).add(record);
    if (!(await transactionDone(tx))) return;
    const all = await getAllCorrections(db);
    if (all.length <= MAX_CORRECTIONS) return;
    const stale = all.slice(MAX_CORRECTIONS).map((r) => r.id).filter((id) => typeof id === 'number');
    if (stale.length === 0) return;
    const trimTx = db.transaction(CORRECTIONS_STORE, 'readwrite');
    const store = trimTx.objectStore(CORRECTIONS_STORE);
    for (const id of stale) store.delete(id as number);
    await transactionDone(trimTx);
  } catch {
    // Penyimpanan lokal best-effort; jangan gagalkan alur evaluasi.
  } finally {
    db.close();
  }
}

/**
 * Menyusun konteks memori koreksi untuk prompt Pass 2.
 * Input: `role` opsional untuk memprioritaskan koreksi dengan peran sama.
 * Return: teks berisi 5 contoh koreksi terbaru + pola poin yang dikoreksi >=3 kali;
 * string kosong bila belum ada koreksi atau IndexedDB tidak tersedia.
 */
export async function getLearningContextForPrompt(role?: string): Promise<string> {
  const db = await openLearningDB();
  if (!db) return '';
  let all: AuditorCorrection[];
  try {
    all = await getAllCorrections(db);
  } catch {
    return '';
  } finally {
    db.close();
  }
  const corrected = all.filter((c) => !!c.point && c.aiMet !== c.auditorMet);
  if (corrected.length === 0) return '';

  const wanted = trimSlice(role, 100).toLowerCase();
  const sameRole = wanted ? corrected.filter((c) => c.role.toLowerCase() === wanted) : [];
  const others = wanted ? corrected.filter((c) => c.role.toLowerCase() !== wanted) : corrected;
  const top5 = [...sameRole, ...others].slice(0, 5);

  const fmt = (c: AuditorCorrection): string => {
    const date = Number.isFinite(c.timestamp) ? new Date(c.timestamp).toISOString().slice(0, 10) : '';
    const roleLabel = c.role || 'peran tidak diketahui';
    const note = c.note ? ` — Catatan: ${c.note}` : '';
    return `- [${roleLabel}${date ? `, ${date}` : ''}] Poin "${c.point}": AI menilai met=${c.aiMet}, auditor menilai met=${c.auditorMet}.${note}`;
  };

  const lines: string[] = ['Contoh koreksi auditor terdahulu (AI vs auditor):'];
  for (const c of top5) lines.push(fmt(c));

  const groups = new Map<string, { point: string; count: number; latest: AuditorCorrection; roles: Set<string> }>();
  for (const c of corrected) {
    const key = normalizePointKey(c.point);
    const g = groups.get(key);
    if (g) {
      g.count += 1;
      if (c.role) g.roles.add(c.role);
    } else {
      groups.set(key, { point: c.point, count: 1, latest: c, roles: new Set(c.role ? [c.role] : []) });
    }
  }
  const patterns = [...groups.values()]
    .filter((g) => g.count >= 3)
    .sort((a, b) => b.count - a.count || (b.latest.timestamp || 0) - (a.latest.timestamp || 0));
  if (patterns.length > 0) {
    lines.push('', 'Pola berulang (poin dikoreksi >= 3 kali — terapkan konsisten):');
    for (const g of patterns) {
      const roleLabel = [...g.roles].join(', ');
      const note = g.latest.note ? ` — Catatan terakhir: ${g.latest.note}` : '';
      lines.push(
        `- "${g.point}" dikoreksi ${g.count}×${roleLabel ? ` (${roleLabel})` : ''}: terakhir AI met=${g.latest.aiMet}, auditor met=${g.latest.auditorMet}.${note}`
      );
    }
  }
  return lines.join('\n');
}

/**
 * Mengambil koreksi teratas untuk satu role saja (terbaru dulu).
 * Input: `role` (tag kanonik atau nama bebas) dan `limit` (default 5).
 * Return: array koreksi; roleTag eksplisit diutamakan agar tidak ada leakage antar role.
 */
export async function getTopCorrectionsForRole(
  role: CorrectionRole | string,
  limit = 5
): Promise<AuditorCorrection[]> {
  const wanted = trimSlice(role, 100).toLowerCase();
  const max = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 5;
  if (!wanted || max === 0) return [];
  const db = await openLearningDB();
  if (!db) return [];
  try {
    const all = await getAllCorrections(db);
    return all
      .filter((c) => {
        const tag = c.roleTag ? trimSlice(c.roleTag, 100).toLowerCase() : '';
        if (tag) return tag === wanted;
        return trimSlice(c.role, 100).toLowerCase() === wanted;
      })
      .slice(0, max);
  } catch {
    return [];
  } finally {
    db.close();
  }
}

/**
 * Menggabungkan istilah inti BRI, glosarium custom, dan istilah audio yang salah dengar.
 * Input: `glossary` dan `corrections`.
 * Return: array istilah unik (case-insensitive, mempertahankan huruf pertama) maksimal
 * 1000 entri untuk custom vocabulary ASR.
 */
export function buildCustomVocabulary(
  glossary: string[],
  corrections: AuditorCorrection[]
): string[] {
  const terms: string[] = [];
  const seen = new Set<string>();
  const push = (raw: unknown): void => {
    const term = trimSlice(raw, 200);
    if (!term) return;
    const key = term.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    terms.push(term);
  };
  for (const term of CORE_BRI_TERMS) push(term);
  for (const term of glossary || []) push(term);
  for (const c of corrections || []) push(c?.misheardAudioTerm);
  return terms.slice(0, MAX_VOCABULARY_TERMS);
}

/**
 * Menghitung jumlah koreksi auditor yang tersimpan.
 * Return: Promise<number>; 0 bila IndexedDB tidak tersedia atau gagal dibaca.
 */
export async function getCorrectionCount(): Promise<number> {
  const db = await openLearningDB();
  if (!db) return 0;
  try {
    return (await getAllCorrections(db)).length;
  } catch {
    return 0;
  } finally {
    db.close();
  }
}

interface GlossaryRow {
  key: string;
  term: string;
}

/**
 * Mengambil semua istilah glosarium custom yang tersimpan di IndexedDB.
 * Return: Promise<string[]> istilah bersih; array kosong bila tidak ada/gagal dibaca.
 */
export async function getPersistentGlossary(): Promise<string[]> {
  const db = await openLearningDB();
  if (!db) return [];
  try {
    const rows = await requestResult(
      db.transaction(GLOSSARY_STORE, 'readonly').objectStore(GLOSSARY_STORE).getAll()
    );
    return (Array.isArray(rows) ? rows : [])
      .map((r) => trimSlice((r as GlossaryRow)?.term, 200))
      .filter(Boolean);
  } catch {
    return [];
  } finally {
    db.close();
  }
}

/**
 * Menambahkan istilah ke glosarium custom (idempoten berdasarkan huruf kecil).
 * Input: `terms` array istilah.
 * Efek samping: record `{ key, term }` di-put ke IndexedDB; duplikat dan istilah kosong diabaikan.
 */
export async function addGlossaryTerms(terms: string[]): Promise<void> {
  const clean: GlossaryRow[] = [];
  const seen = new Set<string>();
  for (const raw of terms || []) {
    const term = trimSlice(raw, 200);
    const key = term.toLowerCase();
    if (!term || seen.has(key)) continue;
    seen.add(key);
    clean.push({ key, term });
  }
  if (clean.length === 0) return;
  const db = await openLearningDB();
  if (!db) return;
  try {
    const tx = db.transaction(GLOSSARY_STORE, 'readwrite');
    const store = tx.objectStore(GLOSSARY_STORE);
    for (const row of clean) store.put(row);
    await transactionDone(tx);
  } catch {
    // best-effort
  } finally {
    db.close();
  }
}

/**
 * Menghapus satu istilah dari glosarium custom.
 * Input: `term` istilah yang dihapus (key = huruf kecil).
 * Efek samping: record dihapus dari IndexedDB; tidak melakukan apa pun bila istilah kosong
 * atau DB tidak tersedia.
 */
export async function removeGlossaryTerm(term: string): Promise<void> {
  const key = trimSlice(term, 200).toLowerCase();
  if (!key) return;
  const db = await openLearningDB();
  if (!db) return;
  try {
    const tx = db.transaction(GLOSSARY_STORE, 'readwrite');
    tx.objectStore(GLOSSARY_STORE).delete(key);
    await transactionDone(tx);
  } catch {
    // best-effort
  } finally {
    db.close();
  }
}

export interface LearningSnapshot {
  corrections: AuditorCorrection[];
  glossary: string[];
}

/**
 * Membersihkan satu koreksi hasil impor agar aman disimpan (trim, batas panjang, timestamp valid).
 * Input: `input` record mentah.
 * Return: AuditorCorrection bersih, atau null bila poin kosong.
 */
function sanitizeImportedCorrection(input: AuditorCorrection): AuditorCorrection | null {
  if (!input || typeof input !== "object") return null;
  const point = trimSlice(input.point, 500);
  if (!point) return null;
  const ts = Number(input.timestamp);
  const roleTag = normalizeRoleTag(input.roleTag);
  const record: AuditorCorrection = {
    role: trimSlice(input.role, 100) || roleTag || "",
    point,
    aiMet: !!input.aiMet,
    auditorMet: !!input.auditorMet,
    note: trimSlice(input.note, 1000),
    timestamp: Number.isFinite(ts) && ts > 0 ? ts : Date.now(),
  };
  if (roleTag) record.roleTag = roleTag;
  const misheard = trimSlice(input.misheardAudioTerm, 200);
  if (misheard) record.misheardAudioTerm = misheard;
  return record;
}

/**
 * Membuat kunci deduplikasi untuk satu koreksi (peran, poin, status, catatan, timestamp).
 * Input: `c` koreksi.
 * Return: string kunci untuk mencegah duplikat saat impor.
 */
function correctionDedupKey(c: AuditorCorrection): string {
  return [
    (c.role || "").trim().toLowerCase(),
    (c.roleTag || "").trim().toLowerCase(),
    normalizePointKey(c.point || ""),
    c.aiMet ? "1" : "0",
    c.auditorMet ? "1" : "0",
    (c.note || "").trim(),
    (c.misheardAudioTerm || "").trim().toLowerCase(),
    Number.isFinite(c.timestamp) ? c.timestamp : 0,
  ].join("|");
}

/**
 * Mengambil seluruh data belajar (koreksi + glosarium) untuk diekspor/di-backup.
 * Return: Promise<LearningSnapshot> berisi `corrections` dan `glossary`.
 */
export async function exportLearningSnapshot(): Promise<LearningSnapshot> {
  let corrections: AuditorCorrection[] = [];
  const db = await openLearningDB();
  if (db) {
    try {
      corrections = await getAllCorrections(db);
    } catch {
      corrections = [];
    } finally {
      db.close();
    }
  }
  const glossary = await getPersistentGlossary();
  return { corrections, glossary };
}

/**
 * Mengimpor data belajar dari backup: glosarium ditambahkan, koreksi dimasukkan bila belum ada.
 * Input: `data` berisi `corrections` dan/atau `glossary`.
 * Efek samping: data disimpan ke IndexedDB, duplikat dilewati, dan koreksi terlama dipangkas
 * agar maksimal 100.
 */
export async function importLearningSnapshot(data: {
  corrections?: AuditorCorrection[];
  glossary?: string[];
}): Promise<void> {
  const incomingCorrections = Array.isArray(data?.corrections) ? data.corrections : [];
  const incomingGlossary = Array.isArray(data?.glossary) ? data.glossary : [];

  if (incomingGlossary.length > 0) {
    await addGlossaryTerms(incomingGlossary);
  }

  const clean: AuditorCorrection[] = [];
  for (const raw of incomingCorrections) {
    const record = sanitizeImportedCorrection(raw);
    if (record) clean.push(record);
  }
  if (clean.length === 0) return;

  const db = await openLearningDB();
  if (!db) return;
  try {
    const existing = await getAllCorrections(db);
    const seen = new Set(existing.map(correctionDedupKey));
    const toAdd: AuditorCorrection[] = [];
    for (const record of clean) {
      const key = correctionDedupKey(record);
      if (seen.has(key)) continue;
      seen.add(key);
      toAdd.push(record);
    }
    if (toAdd.length === 0) return;

    const tx = db.transaction(CORRECTIONS_STORE, "readwrite");
    const store = tx.objectStore(CORRECTIONS_STORE);
    for (const record of toAdd) store.add(record);
    if (!(await transactionDone(tx))) return;

    const all = await getAllCorrections(db);
    if (all.length <= MAX_CORRECTIONS) return;
    const stale = all.slice(MAX_CORRECTIONS).map((r) => r.id).filter((id) => typeof id === "number");
    if (stale.length === 0) return;
    const trimTx = db.transaction(CORRECTIONS_STORE, "readwrite");
    const trimStore = trimTx.objectStore(CORRECTIONS_STORE);
    for (const id of stale) trimStore.delete(id as number);
    await transactionDone(trimTx);
  } catch {
    // best-effort
  } finally {
    db.close();
  }
}

/**
 * Menghapus seluruh koreksi dan glosarium dari IndexedDB (reset memori belajar).
 * Efek samping: kedua object store dikosongkan; best-effort tanpa melempar error.
 */
export async function clearLearningData(): Promise<void> {
  const db = await openLearningDB();
  if (!db) return;
  try {
    const tx = db.transaction([CORRECTIONS_STORE, GLOSSARY_STORE], 'readwrite');
    tx.objectStore(CORRECTIONS_STORE).clear();
    tx.objectStore(GLOSSARY_STORE).clear();
    await transactionDone(tx);
  } catch {
    // best-effort
  } finally {
    db.close();
  }
}
