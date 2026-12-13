import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALL_MODEL_OPTIONS,
  buildBoundedGuidesText,
  cleanWhatsAppText,
  detectScriptMismatch,
  formatDuration,
  formatModelRouteBadge,
  formatGroqTranscript,
  formatWeekId,
  getModelFallbackChain,
  getMondayOfCurrentWeek,
  isOpenRouterModel,
  maskApiKeyValues,
  MAX_GUIDE_CHARS,
  parseEvaluationMarkdown,
  resolveInitialModel,
  STORAGE_KEYS,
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

test('resolveInitialModel Auto prioritizes OpenRouter+Groq keys, then Nemotron, then Gemini', () => {
  const store: Record<string, string> = { openrouter_api_key: 'sk-or-x', groq_api_key: 'gsk_x' };
  const g = globalThis as { window?: unknown };
  const hadWindow = 'window' in g;
  const prevWindow = g.window;
  g.window = { localStorage: { getItem: (key: string) => store[key] ?? null } };
  try {
    assert.equal(resolveInitialModel('auto', 90), 'meta/muse-ember-1.1:free');
    assert.equal(resolveInitialModel('auto', null), 'meta/muse-ember-1.1:free');
    // Manual selection is never overridden by stored keys.
    assert.equal(resolveInitialModel('gemini-3.8-flash', 90), 'gemini-3.8-flash');
    assert.deepEqual(getModelFallbackChain('meta/muse-ember-1.1:free'), [
      'meta/muse-ember-1.1:free',
      'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free',
      'gemini-4-hydrogen',
      'gemini-4-hydrogen-fast',
      'gemini-3.8-flash',
      'gemini-3.6-flash',
    ]);
    // Only one of the two keys -> standard Gemini Auto routing by duration.
    delete store.groq_api_key;
    assert.equal(resolveInitialModel('auto', 90), 'gemini-3.6-flash');
    assert.equal(resolveInitialModel('auto', 480), 'gemini-3.8-flash');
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

test('OpenRouter free models are selectable, routed separately, and secrets masked', () => {
  assert.ok(ALL_MODEL_OPTIONS.some((m) => m.id === 'meta/muse-ember-1.1:free' && m.label === 'Muse Ember 1.1 (Free)'));
  assert.ok(
    ALL_MODEL_OPTIONS.some(
      (m) =>
        m.id === 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free' &&
        m.label === 'Nemotron 3 Nano Omni (Free)'
    )
  );
  assert.equal(isOpenRouterModel('meta/muse-ember-1.1:free'), true);
  assert.equal(isOpenRouterModel('gemini-4-hydrogen'), false);
  // OpenRouter ids must not leak into a Gemini model's fallback chain.
  assert.equal(getModelFallbackChain('gemini-4-hydrogen').includes('meta/muse-ember-1.1:free'), false);
  assert.equal(
    getModelFallbackChain('gemini-4-hydrogen').includes('nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free'),
    false
  );
  assert.equal(
    formatModelRouteBadge('meta/muse-ember-1.1:free', 'meta/muse-ember-1.1:free', false),
    'Muse Ember Free'
  );
  const masked = maskApiKeyValues('failed Bearer sk-or-abc123 key=secret123', ['secret123']);
  assert.equal(masked.includes('sk-or-abc123'), false);
  assert.equal(masked.includes('secret123'), false);
});

test('Groq transcript is timestamped, storage key is groq_api_key, and gsk_ secrets are masked', () => {
  assert.equal(STORAGE_KEYS.GROQ_API_KEY, 'groq_api_key');
  assert.equal(
    formatGroqTranscript({
      text: 'fallback penuh',
      segments: [
        { start: 5, end: 9, text: ' Selamat pagi. ' },
        { start: 65, end: 70, text: 'Silakan duduk.' },
        { start: 70, end: 71, text: '  ' },
      ],
    }),
    '[00:05] Selamat pagi.\n[01:05] Silakan duduk.'
  );
  assert.equal(formatGroqTranscript({ text: 'hanya teks', segments: [] }), 'hanya teks');
  const masked = maskApiKeyValues('Groq failed Bearer gsk_abc123XYZ', []);
  assert.equal(masked.includes('gsk_abc123XYZ'), false);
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
