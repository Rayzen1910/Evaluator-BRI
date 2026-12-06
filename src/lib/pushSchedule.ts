export interface WibDateParts {
  year: number;
  month: number;
  day: number;
  dayOfWeek: number; // 0 = Minggu, 1 = Senin, ...
  hour: number;
  minute: number;
  dateKey: string;
}

const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;

export function getWibDateParts(date = new Date()): WibDateParts {
  const shifted = new Date(date.getTime() + WIB_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth() + 1;
  const day = shifted.getUTCDate();
  const dayOfWeek = shifted.getUTCDay();
  const hour = shifted.getUTCHours();
  const minute = shifted.getUTCMinutes();
  const dateKey = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return { year, month, day, dayOfWeek, hour, minute, dateKey };
}

export function isWibSundayReminderWindow(date = new Date()): boolean {
  const wib = getWibDateParts(date);
  return wib.dayOfWeek === 0 && wib.hour >= 21;
}

export function isValidPushEndpointUrl(rawEndpoint: unknown): rawEndpoint is string {
  if (typeof rawEndpoint !== 'string') return false;
  const trimmed = rawEndpoint.trim();
  if (!trimmed || trimmed.length > 2048) return false;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }

  if (parsed.protocol !== 'https:') return false;
  if (parsed.port && parsed.port !== '443') return false;

  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === '::1' ||
    host.startsWith('[::1]')
  ) {
    return false;
  }

  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const [a, b] = [Number(ipv4Match[1]), Number(ipv4Match[2])];
    if (
      a === 10 ||
      a === 127 ||
      a === 0 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    ) {
      return false;
    }
  }

  return true;
}

export interface ValidatedPushSubscription {
  endpoint: string;
  expirationTime?: number | null;
  keys: {
    p256dh: string;
    auth: string;
  };
}

const BASE64URL_REGEX = /^[A-Za-z0-9_-]{12,512}$/;

export function validatePushSubscriptionInput(input: unknown): ValidatedPushSubscription | null {
  if (!input || typeof input !== 'object') return null;
  const record = input as Record<string, unknown>;
  if (!isValidPushEndpointUrl(record.endpoint)) return null;

  const keys = record.keys;
  if (!keys || typeof keys !== 'object') return null;
  const keyObj = keys as Record<string, unknown>;

  if (typeof keyObj.p256dh !== 'string' || !BASE64URL_REGEX.test(keyObj.p256dh)) return null;
  if (typeof keyObj.auth !== 'string' || !BASE64URL_REGEX.test(keyObj.auth)) return null;

  return {
    endpoint: record.endpoint.trim(),
    expirationTime: typeof record.expirationTime === 'number' ? record.expirationTime : null,
    keys: {
      p256dh: keyObj.p256dh,
      auth: keyObj.auth,
    },
  };
}

export const PUSH_REMINDER_PAYLOAD = {
  title: '⚠️ Pengingat Analisis Roleplay BRI',
  body: 'File panduan akan kedaluwarsa dalam 3 jam lagi (pukul 00.00 WIB)! Segera lakukan analisis video roleplay sekarang sebelum file terhapus.',
  url: '/?from=push',
  tag: 'bri-weekly-roleplay-reminder',
  badgeCount: 1,
} as const;
