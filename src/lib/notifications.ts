import { safeGetItem, safeSetItem } from './evaluator';

export const REMINDER_STORAGE_KEYS = {
  ENABLED: 'weekly_reminder_enabled',
  LAST_NOTIFIED_SUNDAY: 'last_notified_sunday',
} as const;

export const REMINDER_NOTIFICATION = {
  title: '⚠️ Pengingat Analisis Roleplay BRI',
  body: 'File panduan akan kedaluwarsa dalam 3 jam lagi (pukul 00.00)! Segera lakukan analisis video roleplay sekarang sebelum file terhapus.',
} as const;

export type BrowserNotifPermission = 'granted' | 'denied' | 'default' | 'unsupported';

export function getBrowserNotifPermission(): BrowserNotifPermission {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  return Notification.permission;
}

export function loadReminderEnabled(): boolean {
  return safeGetItem(REMINDER_STORAGE_KEYS.ENABLED) === 'true';
}

export function saveReminderEnabled(enabled: boolean): void {
  safeSetItem(REMINDER_STORAGE_KEYS.ENABLED, enabled ? 'true' : 'false');
}

export function getLocalDateKey(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function isSundayReminderWindow(date = new Date()): boolean {
  return date.getDay() === 0 && date.getHours() >= 21;
}

export async function registerReminderServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return null;
  }
  try {
    return await navigator.serviceWorker.register('/sw.js');
  } catch {
    return null;
  }
}

export async function triggerWeeklyNotification(): Promise<boolean> {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return false;
  }
  if (Notification.permission !== 'granted') {
    return false;
  }

  const options: NotificationOptions = {
    body: REMINDER_NOTIFICATION.body,
    icon: '/icon.svg',
    badge: '/icon.svg',
    tag: 'bri-weekly-roleplay-reminder',
  };

  try {
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration('/sw.js')
        || (await registerReminderServiceWorker());
      if (reg && typeof reg.showNotification === 'function') {
        await reg.showNotification(REMINDER_NOTIFICATION.title, options);
        return true;
      }
    }
  } catch {
    // Fallback to Notification constructor
  }

  try {
    new Notification(REMINDER_NOTIFICATION.title, options);
    return true;
  } catch {
    return false;
  }
}

export function triggerReminderVibration(): void {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate([300, 150, 300]);
    }
  } catch {
    // Abaikan jika perangkat tidak mendukung getar
  }
}

export function playGentleReminderChime(): void {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;

    const playTone = (freq: number, startOffset: number, duration: number) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + startOffset);
      gain.gain.setValueAtTime(0.001, now + startOffset);
      gain.gain.exponentialRampToValueAtTime(0.12, now + startOffset + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.001, now + startOffset + duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + startOffset);
      osc.stop(now + startOffset + duration + 0.02);
    };

    playTone(659.25, 0, 0.22); // E5
    playTone(880.0, 0.18, 0.35); // A5

    window.setTimeout(() => {
      void ctx.close();
    }, 900);
  } catch {
    // Abaikan jika autoplay audio diblokir WebView
  }
}

export function triggerInAppReminderFeedback(): void {
  triggerReminderVibration();
  playGentleReminderChime();
}
