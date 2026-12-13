import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALL_MODEL_OPTIONS,
  buildAudioTranscriptPrompt,
  buildTranscriptPolishPrompt,
  buildBoundedGuidesText,
  buildGuideImageParts,
  buildPass2AuditPrompt,
  buildVisualMovementPrompt,
  classifyGuideAuditMode,
  extractScriptKeywords,
  postValidateEvaluationResult,
  cleanWhatsAppText,
  detectScriptMismatch,
  formatDuration,
  formatModelRouteBadge,
  formatWeekId,
  getModelFallbackChain,
  getMondayOfCurrentWeek,
  maskApiKeyValues,
  MAX_GUIDE_CHARS,
  parseGeminiApiKeys,
  parseEvaluationMarkdown,
  resolveInitialModel,
} from './evaluatorCore';
import {
  getWibDateParts,
  isValidPushEndpointUrl,
  isWibSundayReminderWindow,
  validatePushSubscriptionInput,
} from './pushSchedule';
import {
  buildMedianExternalOpenUrl,
  getMedianCapabilities,
  isMedianUserAgent,
} from './medianBridge';
import {
  buildFallbackChain,
  isValidEvalJsonResponse,
  signUploadToken,
  validateGeminiFileName,
  validateGeminiFileUri,
  verifyUploadToken,
} from './evaluateHandlers';

test('getMondayOfCurrentWeek aligns Sunday back to Monday 00:00 and rotates on new Monday', () => {
  const sunday = new Date(2026, 11, 6, 22, 30, 0); // Sunday Dec 6, 2026
  const monday = new Date(2026, 11, 7, 0, 5, 0); // Monday Dec 7, 2026

  assert.equal(formatWeekId(getMondayOfCurrentWeek(sunday)), '2026-11-30');
  assert.equal(formatWeekId(getMondayOfCurrentWeek(monday)), '2026-12-07');
});

test('isWibSundayReminderWindow evaluates Asia/Jakarta UTC+7 Sunday >= 21:00 accurately', () => {
  // Sunday Dec 6, 2026 13:59 UTC == 20:59 WIB (before 21:00)
  const before21Wib = new Date(Date.UTC(2026, 11, 6, 13, 59, 0));
  // Sunday Dec 6, 2026 14:00 UTC == 21:00 WIB (triggers reminder)
  const at21Wib = new Date(Date.UTC(2026, 11, 6, 14, 0, 0));
  // Sunday Dec 6, 2026 17:00 UTC == Monday 00:00 WIB (expired / Monday)
  const midnightWib = new Date(Date.UTC(2026, 11, 6, 17, 0, 0));

  assert.equal(isWibSundayReminderWindow(before21Wib), false);
  assert.equal(isWibSundayReminderWindow(at21Wib), true);
  assert.equal(getWibDateParts(at21Wib).dateKey, '2026-12-06');
  assert.equal(isWibSundayReminderWindow(midnightWib), false);
});

test('push endpoint and subscription validation blocks SSRF and malformed keys', () => {
  assert.equal(isValidPushEndpointUrl('https://fcm.googleapis.com/fcm/send/abc123'), true);
  assert.equal(isValidPushEndpointUrl('https://web.push.apple.com/Q123abc'), true);
  assert.equal(isValidPushEndpointUrl('http://fcm.googleapis.com/fcm/send/abc123'), false);
  assert.equal(isValidPushEndpointUrl('https://localhost/push'), false);
  assert.equal(isValidPushEndpointUrl('https://127.0.0.1/push'), false);
  assert.equal(isValidPushEndpointUrl('https://169.254.169.254/latest/meta-data'), false);
  assert.equal(isValidPushEndpointUrl('https://192.168.1.10/push'), false);

  const valid = validatePushSubscriptionInput({
    endpoint: 'https://fcm.googleapis.com/fcm/send/abc_123-xyz',
    keys: {
      p256dh: 'BOr7x9kExamplePublicKeyBase64UrlEncodedValue123456',
      auth: 'SecretAuthToken1234',
    },
  });
  assert.ok(valid);
  assert.equal(
    validatePushSubscriptionInput({
      endpoint: 'https://127.0.0.1/bad',
      keys: { p256dh: 'BOr7x9kExamplePublicKeyBase64UrlEncodedValue123456', auth: 'SecretAuthToken1234' },
    }),
    null
  );
  assert.equal(
    validatePushSubscriptionInput({
      endpoint: 'https://fcm.googleapis.com/fcm/send/abc_123-xyz',
      keys: { p256dh: 'short', auth: 'SecretAuthToken1234' },
    }),
    null
  );
});

test('resolveInitialModel routes Auto mode by video duration and respects manual mode', () => {
  assert.equal(resolveInitialModel('auto', 90), 'gemini-3.6-flash');
  assert.equal(resolveInitialModel('auto', 150), 'gemini-4-hydrogen');
  assert.equal(resolveInitialModel('auto', 480), 'gemini-3.8-flash');
  assert.equal(resolveInitialModel('auto', null), 'gemini-4-hydrogen');
  assert.equal(resolveInitialModel('gemini-3.8-flash', 600), 'gemini-3.8-flash');
  assert.equal(resolveInitialModel('gemini-3.6-flash', 300), 'gemini-3.6-flash');
  assert.deepEqual(getModelFallbackChain('gemini-4-hydrogen'), [
    'gemini-4-hydrogen',
    'gemini-4-hydrogen-fast',
    'gemini-3.8-flash',
    'gemini-3.6-flash',
  ]);
});

test('resolveInitialModel Auto is Gemini-only regardless of stale stored keys', () => {
  const store: Record<string, string> = { stale_provider_api_key: 'sk-stale-x', stale_transcription_key: 'stale_y' };
  const g = globalThis as { window?: unknown };
  const hadWindow = 'window' in g;
  const prevWindow = g.window;
  g.window = { localStorage: { getItem: (key: string) => store[key] ?? null } };
  try {
    assert.equal(resolveInitialModel('auto', 90), 'gemini-3.6-flash');
    assert.equal(resolveInitialModel('auto', 150), 'gemini-4-hydrogen');
    assert.equal(resolveInitialModel('auto', 480), 'gemini-3.8-flash');
    assert.equal(resolveInitialModel('auto', null), 'gemini-4-hydrogen');
    assert.equal(resolveInitialModel('gemini-3.8-flash', 90), 'gemini-3.8-flash');
  } finally {
    if (hadWindow) g.window = prevWindow;
    else delete g.window;
  }
});

test('formatModelRouteBadge and formatDuration display clean labels', () => {
  assert.equal(formatModelRouteBadge('auto', 'gemini-4-hydrogen', false), 'Auto -> 4 Hydrogen');
  assert.equal(formatModelRouteBadge('gemini-3.8-flash', 'gemini-3.8-flash', false), '3.8 Flash');
  assert.equal(formatModelRouteBadge('auto', 'gemini-3.6-flash', true), 'Auto -> Fallback 3.6 Flash');
  assert.equal(formatDuration(125), '02:05');
  assert.equal(formatDuration(null), '--:--');
});

test('detectScriptMismatch and parseEvaluationMarkdown parse structured JSON output cleanly', () => {
  const mismatchJson = JSON.stringify({
    isMismatch: true,
    mismatchReason: 'Video bukan roleplay perbankan BRI melainkan vlog musik.',
  });
  assert.equal(detectScriptMismatch(mismatchJson), 'Video bukan roleplay perbankan BRI melainkan vlog musik.');

  const validJson = JSON.stringify({
    isMismatch: false,
    role: 'Teller',
    guideFile: 'Skrip_Teller.xlsx',
    slaStatus: 'LULUS SLA (02:10 / Maks 03:00)',
    technicalStatus: 'Full-Body & Eye Contact Baik',
    transcript: [{ time: '00:05', role: 'Teller', text: '"Selamat pagi Bapak."' }],
    findings: [{ time: '01:55', wrong: 'Belum edukasi BRImo', shouldBe: 'Tawarkan BRImo sebelum penutup.' }],
    whatsappLines: ['Video 1 — Budi', '01:55 - Belum edukasi BRImo sebelum penutup'],
    fullReport: 'Laporan lengkap evaluasi.',
  });
  assert.equal(detectScriptMismatch(validJson), null);

  const parsed = parseEvaluationMarkdown(
    validJson,
    'Video 1 — Budi',
    'budi.mp4',
    [{ id: 'g1', name: 'Skrip_Teller.xlsx', type: 'excel', meta: '1 sheet', text: 'halo' }],
    'gemini-4-hydrogen'
  );
  assert.equal(parsed.roleBadge, 'Teller');
  assert.equal(parsed.findings?.length, 1);
  assert.deepEqual(parsed.whatsappLines, ['Video 1 — Budi', '01:55 - Belum edukasi BRImo sebelum penutup']);
  assert.equal(cleanWhatsAppText(['```text\nHalo BRI\n```']), 'Halo BRI');
});

test('model selector is Gemini-only and secrets are masked', () => {
  assert.deepEqual(
    ALL_MODEL_OPTIONS.map((m) => m.id),
    ['auto', 'gemini-4-hydrogen', 'gemini-4-hydrogen-fast', 'gemini-3.8-flash', 'gemini-3.6-flash']
  );
  assert.equal(formatModelRouteBadge('gemini-4-hydrogen', 'gemini-4-hydrogen', false), '4 Hydrogen');
  const masked = maskApiKeyValues('failed Bearer abc123XYZ key=secret123', ['secret123']);
  assert.equal(masked.includes('abc123XYZ'), false);
  assert.equal(masked.includes('secret123'), false);
});

test('parseGeminiApiKeys splits newline/comma lists, trims, dedups, and masking hides every key', () => {
  assert.deepEqual(parseGeminiApiKeys(' key1\nkey2, key1 ,key3 '), ['key1', 'key2', 'key3']);
  assert.deepEqual(parseGeminiApiKeys(''), []);
  assert.deepEqual(parseGeminiApiKeys(null), []);
  const masked = maskApiKeyValues('fail ?key=key3 key1 key2 Bearer abc123XYZ', ['key1', 'key2']);
  for (const leaked of ['key1', 'key2', 'key3', 'abc123XYZ']) assert.equal(masked.includes(leaked), false);
});

test('buildBoundedGuidesText truncates text beyond MAX_GUIDE_CHARS', () => {
  const big = 'A'.repeat(MAX_GUIDE_CHARS + 500);
  const out = buildBoundedGuidesText([{ id: '1', name: 'big.pdf', type: 'pdf', meta: '10 hal', text: big }]);
  assert.ok(out.includes('batas 30.000 karakter'));
});

test('medianBridge detects Median/GoNative User-Agent, bridge plugins, and external open URL', () => {
  assert.equal(isMedianUserAgent('Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 median'), true);
  assert.equal(isMedianUserAgent('Mozilla/5.0 gonative Android'), true);
  assert.equal(isMedianUserAgent('Mozilla/5.0 Chrome/126.0.0.0 Mobile Safari/537.36'), false);

  const plainMedian = getMedianCapabilities({}, 'Mozilla/5.0 Android median');
  assert.deepEqual(plainMedian, {
    isMedian: true,
    hasOneSignal: false,
    hasFcm: false,
    hasWindowOpen: false,
  });

  const bridgedMedian = getMedianCapabilities({
    median: {
      onesignal: {},
      window: { open: () => {} },
    },
  });
  assert.deepEqual(bridgedMedian, {
    isMedian: true,
    hasOneSignal: true,
    hasFcm: false,
    hasWindowOpen: true,
  });

  assert.equal(
    buildMedianExternalOpenUrl('https://eval.example.app/?tab=settings'),
    'median://window/open?url=https%3A%2F%2Feval.example.app%2F%3Ftab%3Dsettings&mode=external'
  );
});

test('parseEvaluationMarkdown extracts outer JSON even with surrounding prose', () => {
  const wrapped = [
    'Berikut hasil evaluasi roleplay 10 menit:',
    JSON.stringify({
      isMismatch: false,
      role: 'Customer Service',
      guideFile: 'Panduan_CS.pdf',
      slaStatus: 'MELEBIHI SLA (10:05 / Maks 07:00)',
      technicalStatus: 'MEDIA_RESOLUTION_LOW',
      transcript: [{ time: '00:05', role: 'CS', text: '"Selamat pagi."' }],
      findings: [{ time: '09:40', wrong: 'Belum tutup salam', shouldBe: 'Ucapkan salam penutup.' }],
      whatsappLines: ['Video 1 — Ani', '09:40 - Tambahkan salam penutup'],
      fullReport: 'Ringkasan 10 menit lengkap.',
    }),
    'Selesai.',
  ].join('\n');

  assert.equal(detectScriptMismatch(wrapped), null);
  const parsed = parseEvaluationMarkdown(wrapped, 'Video 1 — Ani', 'ani_10min.mp4', [], 'gemini-4-hydrogen');
  assert.equal(parsed.roleBadge, 'Customer Service');
  assert.equal(parsed.slaStatus, 'MELEBIHI SLA (10:05 / Maks 07:00)');
  assert.equal(parsed.findings?.length, 1);
});

test('BRI glossary + script keywords reach audio prompt; auditorNotes injected as mandatory Pass2 rules', () => {
  const guides = 'Tawarkan BRImo lalu konfirmasi Rp16.350.000 (enam belas juta tiga ratus lima puluh ribu) ke nasabah.';
  const keywords = extractScriptKeywords(guides);
  assert.ok(keywords.includes('BRImo'));
  assert.ok(keywords.some((k) => k.includes('16.350.000')));

  const audioPrompt = buildAudioTranscriptPrompt(guides, { scriptKeywords: keywords });
  assert.ok(audioPrompt.includes('GLOSARIUM BRI'));
  assert.ok(audioPrompt.includes('16.350.000'));

  const pass2 = buildPass2AuditPrompt('obs', guides, { auditorNotes: 'Wajib flag nominal salah apa pun.' });
  assert.ok(pass2.includes('CATATAN KHUSUS AUDITOR'));
  assert.ok(pass2.includes('Wajib flag nominal salah apa pun.'));
  assert.ok(pass2.includes('confidence'));
  assert.ok(pass2.includes('aiAccuracyScore'));
});

test('buildTranscriptPolishPrompt: Deepgram ground truth, Gemini formatter, anti-hallucination', () => {
  const raw = '[00:05] Speaker 0: SELAMAT PAGI MANG BRI SAYA MAU BERTERISASI';
  const prompt = buildTranscriptPolishPrompt(raw, { startSec: 0, endSec: 70 });
  assert.ok(prompt.includes(raw), 'verbatim Deepgram harus tertanam sebagai ground truth');
  assert.ok(prompt.includes('MANG BRI') && prompt.includes('Bank BRI'));
  assert.ok(prompt.includes('bertransaksi'));
  assert.ok(prompt.includes('ALL-CAPS'));
  assert.ok(prompt.includes('Petugas') && prompt.includes('Nasabah'));
  assert.match(prompt, /DILARANG KERAS berhalusinasi/);
  assert.match(prompt, /tidak diucapkan pada segmen/i);
});

test('postValidate clamps timestamps/SLA math, tags confidence, and scores accuracy honestly', () => {
  const out = postValidateEvaluationResult(
    {
      isMismatch: false,
      slaStatus: 'LULUS SLA (core 05:00, total 05:00 / batas maksimal 03:00)',
      technicalStatus: 'Baik',
      transcript: [
        { time: '00:10', role: 'Nasabah', text: '(tidak terdengar jelas)' },
        { time: '10:00', role: 'Teller', text: 'Baris mustahil di luar durasi' },
      ],
      findings: [{ time: '05:00', wrong: 'Nominal salah', shouldBe: 'Sebutkan nominal benar', confidence: 'verified' }],
      whatsappLines: ['Peserta', '05:00 - Nominal salah'],
      fullReport: 'Laporan.',
    },
    120
  );
  assert.equal(out.transcript?.length, 1);
  assert.equal(out.findings?.[0]?.time, '02:00');
  assert.equal(out.findings?.[0]?.confidence, 'uncertain');
  assert.equal(out.slaStatus, 'LULUS SLA (core 02:00, total 02:00 / batas maksimal 03:00)');
  assert.equal(out.aiAccuracyScore, 76); // -6 audio jelas, -8 uncertain, -5 timestamp, -5 SLA
  assert.equal((out.aiAccuracyReason || '').split('.').length - 1, 1);

  const clean = postValidateEvaluationResult(
    {
      isMismatch: false,
      slaStatus: 'LULUS SLA (core 02:00, total 03:00 / batas maksimal 03:00)',
      transcript: [{ time: '00:05', role: 'Teller', text: '"Selamat pagi."' }],
      findings: [{ time: '00:05', wrong: 'Kurang salam', shouldBe: 'Ucapkan salam', confidence: 'verified' }],
      whatsappLines: ['Peserta'],
    },
    180
  );
  assert.equal(clean.findings?.[0]?.confidence, 'verified');
  assert.equal(clean.aiAccuracyScore, 100);
});

test('classifyGuideAuditMode separates roleplay, visual inspection, and hybrid guides generically', () => {
  assert.equal(
    classifyGuideAuditMode('Roleplay Teller: pegawai mengucapkan sapaan pembuka, nasabah berkata selamat pagi, lalu dialog transaksi dan closing.'),
    'roleplay'
  );
  assert.equal(
    classifyGuideAuditMode('Inspeksi ATM: periksa kondisi fisik dan kebersihan mesin, segel utuh, suhu AC ruangan, bau area, pencahayaan, CCTV, dan uji kunci terkunci secara fisik.'),
    'visual_inspection'
  );
  assert.equal(
    classifyGuideAuditMode('Inspeksi ruangan: cek kondisi fisik dan kebersihan. Petugas mengucapkan sapaan pembuka dan dialog closing kepada nasabah.'),
    'hybrid'
  );
  assert.equal(classifyGuideAuditMode('', true), 'visual_inspection');
  assert.equal(classifyGuideAuditMode('', false), 'roleplay');
});

test('visual_inspection prompts prioritize frames and tolerate music-only audio; image guides become inlineData', () => {
  assert.ok(buildVisualMovementPrompt({ auditMode: 'visual_inspection' }).includes('MODE VISUAL_INSPECTION'));
  assert.ok(
    buildAudioTranscriptPrompt('panduan inspeksi', { auditMode: 'visual_inspection' }).includes('hanya musik latar')
  );
  const pass2 = buildPass2AuditPrompt('obs', 'panduan', { auditMode: 'visual_inspection' });
  assert.ok(pass2.includes('auditMode'));
  assert.ok(pass2.includes('evidenceType'));
  assert.ok(pass2.includes('Tidak dapat diverifikasi dari video'));

  const parts = buildGuideImageParts([
    { id: '1', name: 'a.jpg', type: 'image', meta: 'image/jpeg', text: '', image: { mimeType: 'image/jpeg', data: 'data:image/jpeg;base64,QUJD' } },
    { id: '2', name: 'b.png', type: 'image', meta: 'image/png', text: '', image: { mimeType: 'image/png', data: 'QUJD-_==' } },
    // @ts-expect-error mime di luar whitelist harus ditolak
    { id: '3', name: 'c.gif', type: 'image', meta: 'image/gif', text: '', image: { mimeType: 'image/gif', data: 'QUJD' } },
    { id: '4', name: 'd.pdf', type: 'pdf', meta: '1 hal', text: 'teks panduan' },
  ]);
  assert.deepEqual(parts, [
    { inlineData: { mimeType: 'image/jpeg', data: 'QUJD' } },
    { inlineData: { mimeType: 'image/png', data: 'QUJD+/==' } },
  ]);
  assert.ok(buildBoundedGuidesText([{ id: '5', name: 'foto.jpg', type: 'image', meta: 'image/jpeg', text: '', image: { mimeType: 'image/jpeg', data: 'QUJD' } }]).includes('dilampirkan sebagai gambar'));
});

test('postValidate marks unshown NON_VIDEO honestly without whatsapp line or accuracy penalty', () => {
  const out = postValidateEvaluationResult(
    {
      auditMode: 'visual_inspection',
      isMismatch: false,
      slaStatus: 'TIDAK ADA BATAS SLA DI PANDUAN (total 01:00)',
      technicalStatus: 'Baik',
      scriptChecklist: [
        { point: 'Suhu AC ruangan 22°C', evidenceType: 'NON_VIDEO', met: false, timestamp: '00:10', evidence: 'tidak terlihat jelas di video' },
        { point: 'Segel pintu ATM utuh', evidenceType: 'VISUAL', met: true, timestamp: '00:05', evidence: 'Segel terlihat utuh' },
      ],
      transcript: [{ time: '00:00', role: 'Peserta', text: '(hanya musik latar, tanpa narasi/dialog)' }],
      findings: [],
      whatsappLines: ['Peserta'],
      fullReport: 'Laporan inspeksi.',
    },
    60
  );
  assert.equal(out.auditMode, 'visual_inspection');
  assert.equal(out.scriptChecklist?.[0]?.evidence, 'Tidak dapat diverifikasi dari video');
  assert.equal(out.scriptChecklist?.[0]?.timestamp, '');
  assert.deepEqual(out.whatsappLines, ['Peserta', 'Tidak ada revisi, sudah sesuai semua kriteria.']);
  assert.equal(out.aiAccuracyScore, 100);
});

test('stateless evaluateHandlers validates upload tokens, SSRF guards, JSON validity, and fallback chain', async () => {
  const secret = 'test-secret-key-123';
  const uploadUrl = 'https://generativelanguage.googleapis.com/upload/v1beta/files?upload_id=abc123&upload_protocol=resumable';

  const token = await signUploadToken(uploadUrl, secret, 60_000);
  assert.equal(await verifyUploadToken(token, secret), uploadUrl);
  assert.equal(await verifyUploadToken(`${token}tamper`, secret), null);
  assert.equal(await verifyUploadToken(token, 'wrong-secret'), null);
  assert.equal(await verifyUploadToken(token, secret, Date.now() + 120_000), null);

  await assert.rejects(() => signUploadToken('https://evil.example.com/upload', secret));

  assert.equal(validateGeminiFileName('files/abc123_def'), true);
  assert.equal(validateGeminiFileName('files/../secret'), false);
  assert.equal(validateGeminiFileUri('https://generativelanguage.googleapis.com/v1beta/files/abc123'), true);
  assert.equal(validateGeminiFileUri('https://169.254.169.254/latest/meta-data'), false);

  assert.equal(isValidEvalJsonResponse('{"isMismatch":false,"role":"Teller"}'), true);
  assert.equal(isValidEvalJsonResponse('```json\n{"isMismatch":false}\n```'), true);
  assert.equal(isValidEvalJsonResponse('{"isMismatch":false,"transcript":[{"time":"00:01"'), false);

  assert.deepEqual(
    buildFallbackChain('gemini-3.8-flash').map((m) => m.presetId),
    ['gemini-3.8-flash', 'gemini-3.6-flash']
  );
});
