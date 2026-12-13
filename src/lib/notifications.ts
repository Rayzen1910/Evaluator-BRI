import { registerSW } from 'virtual:pwa-register';
import { safeGetItem, safeSetItem } from './evaluatorCore';

export const REMINDER_STORAGE_KEYS = {
  ENABLED: 'weekly_reminder_enabled',
  LAST_NOTIFIED_SUNDAY: 'last_notified_sunday',
} as const;

export const REMINDER_NOTIFICATION = {
  title: '⚠️ Pengingat Analisis Roleplay BRI',
  body: 'File panduan akan kedaluwarsa dalam 3 jam lagi (pukul 00.00)! Segera lakukan analisis video roleplay sekarang sebelum file terhapus.',
} as const;

export type BrowserNotifPermission = 'granted' | 'denied' | 'default' | 'unsupported';

let swInitialized = false;

export function getBrowserNotifPermission(): BrowserNotifPermission {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  return Notification.permission;
}

export function isPushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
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
    if (!swInitialized) {
      swInitialized = true;
      registerSW({ immediate: true });
    }
    const existing = await navigator.serviceWorker.getRegistration();
    if (existing) return existing;

    return await Promise.race<ServiceWorkerRegistration | null>([
      navigator.serviceWorker.ready,
      new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 4000)),
    ]);
  } catch {
    return null;
  }
}

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export async function getCurrentPushSubscription(): Promise<PushSubscription | null> {
  if (!isPushSupported()) return null;
  try {
    const reg = await registerReminderServiceWorker();
    if (!reg) return null;
    return await reg.pushManager.getSubscription();
  } catch {
    return null;
  }
}

export async function subscribeDeviceToWebPush(): Promise<{
  ok: boolean;
  subscription?: PushSubscription;
  error?: string;
}> {
  if (!isPushSupported()) {
    return { ok: false, error: 'Browser tidak mendukung Web Push.' };
  }
  if (Notification.permission !== 'granted') {
    return { ok: false, error: 'Izin notifikasi belum diberikan.' };
  }

  try {
    const reg = await registerReminderServiceWorker();
    if (!reg) {
      return { ok: false, error: 'Service Worker belum siap.' };
    }

    const keyRes = await fetch('/api/push/vapid-public-key');
    const keyData = (await keyRes.json().catch(() => ({}))) as { publicKey?: string; error?: string };
    if (!keyRes.ok || !keyData.publicKey) {
      return { ok: false, error: keyData.error || 'Gagal mengambil kunci server push.' };
    }

    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      const keyBytes = urlBase64ToUint8Array(keyData.publicKey);
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: keyBytes.buffer as ArrayBuffer,
      });
    }

    const saveRes = await fetch('/api/push/subscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        subscription: sub.toJSON(),
        reminderEnabled: true,
      }),
    });

    if (!saveRes.ok) {
      const saveErr = (await saveRes.json().catch(() => ({}))) as { error?: string };
      return { ok: false, error: saveErr.error || 'Gagal menyimpan langganan notifikasi.' };
    }

    return { ok: true, subscription: sub };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Gagal mendaftarkan Web Push perangkat.',
    };
  }
}

export async function unsubscribeDeviceFromWebPush(): Promise<void> {
  try {
    const sub = await getCurrentPushSubscription();
    if (!sub) return;
    await fetch('/api/push/unsubscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ endpoint: sub.endpoint }),
    }).catch(() => {});
  } catch {
    // ignore
  }
}

export async function syncWebPushOnStartup(enabled: boolean): Promise<boolean> {
  if (!isPushSupported() || Notification.permission !== 'granted') {
    return false;
  }
  if (!enabled) {
    return Boolean(await getCurrentPushSubscription());
  }
  const result = await subscribeDeviceToWebPush();
  return result.ok;
}

export async function sendServerPushTest(delaySeconds = 0): Promise<{
  ok: boolean;
  scheduled?: boolean;
  error?: string;
}> {
  const subResult = await subscribeDeviceToWebPush();
  if (!subResult.ok || !subResult.subscription) {
    return { ok: false, error: subResult.error || 'Perangkat belum terdaftar untuk push.' };
  }

  try {
    const res = await fetch('/api/push/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        subscription: subResult.subscription.toJSON(),
        delaySeconds,
      }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      scheduled?: boolean;
      error?: string;
    };

    if (res.status === 410) {
      await subResult.subscription.unsubscribe().catch(() => {});
      const retrySub = await subscribeDeviceToWebPush();
      if (retrySub.ok && retrySub.subscription) {
        const retryRes = await fetch('/api/push/test', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            subscription: retrySub.subscription.toJSON(),
            delaySeconds,
          }),
        });
        const retryData = (await retryRes.json().catch(() => ({}))) as {
          ok?: boolean;
          scheduled?: boolean;
          error?: string;
        };
        return {
          ok: retryRes.ok && Boolean(retryData.ok),
          scheduled: retryData.scheduled,
          error: retryData.error,
        };
      }
    }

    return {
      ok: res.ok && Boolean(data.ok),
      scheduled: data.scheduled,
      error: data.error,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Gagal menghubungi server push.',
    };
  }
}

export async function triggerWeeklyNotification(): Promise<boolean> {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return false;
  }
  if (Notification.permission !== 'granted') {
    return false;
  }

  const options = {
    body: REMINDER_NOTIFICATION.body,
    icon: '/pwa-192x192.png',
    badge: '/pwa-badge-96x96.png',
    tag: 'bri-weekly-roleplay-reminder',
    renotify: true,
    requireInteraction: true,
    vibrate: [300, 120, 300, 120, 400],
    data: { url: '/' },
  } as NotificationOptions;

  try {
    const reg = await registerReminderServiceWorker();
    if (reg && typeof reg.showNotification === 'function') {
      await reg.showNotification(REMINDER_NOTIFICATION.title, options);
      return true;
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
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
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
      void ctx.close().catch(() => {});
    }, 900);
  } catch {
    // Abaikan jika autoplay audio diblokir WebView
  }
}

export function triggerInAppReminderFeedback(): void {
  triggerReminderVibration();
  playGentleReminderChime();
}
