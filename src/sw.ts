import { cleanupOutdatedCaches, precacheAndRoute } from 'workbox-precaching';

interface ManifestEntry {
  url: string;
  revision: string | null;
}

interface SwWindowClient {
  url: string;
  focused?: boolean;
  focus?: () => Promise<SwWindowClient>;
}

interface SwNotificationAction {
  action: string;
  title: string;
}

interface SwNotificationOptions extends NotificationOptions {
  renotify?: boolean;
  vibrate?: number[];
  actions?: SwNotificationAction[];
}

interface SwPushEvent extends Event {
  data?: {
    json: () => unknown;
    text: () => string;
  } | null;
  waitUntil: (promise: Promise<unknown>) => void;
}

interface SwNotificationEvent extends Event {
  notification: Notification;
  action: string;
  waitUntil: (promise: Promise<unknown>) => void;
}

interface SwExtendableEvent extends Event {
  waitUntil: (promise: Promise<unknown>) => void;
}

interface SwScope {
  __WB_MANIFEST?: Array<ManifestEntry | string>;
  skipWaiting: () => Promise<void>;
  clients: {
    claim: () => Promise<void>;
    matchAll: (options: { type: string; includeUncontrolled: boolean }) => Promise<SwWindowClient[]>;
    openWindow?: (url: string) => Promise<SwWindowClient | null>;
  };
  registration: ServiceWorkerRegistration & {
    showNotification: (title: string, options?: SwNotificationOptions) => Promise<void>;
  };
  addEventListener: (type: string, listener: (event: any) => void) => void;
}

const sw = self as unknown as SwScope;

const computeManifestBuildId = (manifest: Array<ManifestEntry | string>): string => {
  const fingerprint = manifest
    .map((entry) => (typeof entry === 'string' ? entry : `${entry.url}@${entry.revision ?? ''}`))
    .sort()
    .join('|');
  let hash = 2166136261;
  for (let i = 0; i < fingerprint.length; i++) {
    hash ^= fingerprint.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
};

const precacheManifest = (self as unknown as SwScope).__WB_MANIFEST || [];
const swBuildId = computeManifestBuildId(precacheManifest);

cleanupOutdatedCaches();
precacheAndRoute(precacheManifest);

// The waiting SW activates when the app requests it automatically (or via
// updateServiceWorker), then claims clients and reloads once idle.
let skipWaitingRequested = false;

sw.addEventListener('message', (event) => {
  if (event.data?.type === 'GET_BUILD_ID') {
    const port = event.ports?.[0];
    port?.postMessage({ buildId: swBuildId });
    return;
  }
  if (event.data?.type === 'SKIP_WAITING') {
    skipWaitingRequested = true;
    void sw.skipWaiting();
  }
});

sw.addEventListener('activate', (event: SwExtendableEvent) => {
  if (skipWaitingRequested) {
    event.waitUntil(sw.clients.claim());
  }
});

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

sw.addEventListener('push', (event: SwPushEvent) => {
  let payload: {
    title?: string;
    body?: string;
    url?: string;
    tag?: string;
    badgeCount?: number;
  } = {};

  if (event.data) {
    try {
      const parsed = event.data.json();
      if (parsed && typeof parsed === 'object') {
        payload = parsed as typeof payload;
      }
    } catch {
      payload = { body: event.data.text() };
    }
  }

  const title = payload.title || '⚠️ Pengingat Analisis Roleplay BRI';
  const body =
    payload.body ||
    'File panduan akan kedaluwarsa dalam 3 jam lagi (pukul 00.00)! Segera lakukan analisis video roleplay sekarang sebelum file terhapus.';
  const targetUrl = payload.url || '/';
  const tag = payload.tag || 'bri-weekly-roleplay-reminder';

  const notifOptions: SwNotificationOptions = {
    body,
    icon: '/pwa-192x192.png',
    badge: '/pwa-badge-96x96.png',
    tag,
    renotify: true,
    requireInteraction: true,
    vibrate: [300, 120, 300, 120, 400],
    data: { url: targetUrl },
    actions: [{ action: 'open', title: 'Buka Evaluasi' }],
  };

  event.waitUntil(
    (async () => {
      try {
        const navWithBadge = navigator as unknown as {
          setAppBadge?: (count?: number) => Promise<void>;
        };
        if (typeof navWithBadge.setAppBadge === 'function') {
          await navWithBadge.setAppBadge(payload.badgeCount ?? 1);
        }
      } catch {
        // Ignore badge unsupported
      }
      await sw.registration.showNotification(title, notifOptions);
    })()
  );
});

sw.addEventListener('notificationclick', (event: SwNotificationEvent) => {
  event.notification.close();
  const notifData = (event.notification.data || {}) as { url?: string };
  const targetUrl =
    typeof notifData.url === 'string' &&
    notifData.url.startsWith('/') &&
    !notifData.url.startsWith('//')
      ? notifData.url
      : '/';

  event.waitUntil(
    (async () => {
      try {
        const navWithBadge = navigator as unknown as {
          clearAppBadge?: () => Promise<void>;
        };
        if (typeof navWithBadge.clearAppBadge === 'function') {
          await navWithBadge.clearAppBadge();
        }
      } catch {
        // Ignore
      }

      const clientsArr = await sw.clients.matchAll({
        type: 'window',
        includeUncontrolled: true,
      });
      for (const client of clientsArr) {
        if (client.focus) {
          return client.focus();
        }
      }
      if (sw.clients.openWindow) {
        return sw.clients.openWindow(targetUrl);
      }
      return undefined;
    })()
  );
});

sw.addEventListener('pushsubscriptionchange', (event: SwExtendableEvent) => {
  event.waitUntil(
    (async () => {
      try {
        const res = await fetch('/api/push/vapid-public-key');
        if (!res.ok) return;
        const { publicKey } = (await res.json()) as { publicKey?: string };
        if (!publicKey) return;
        const keyBytes = urlBase64ToUint8Array(publicKey);
        const sub = await sw.registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: keyBytes.buffer as ArrayBuffer,
        });
        await fetch('/api/push/subscribe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ subscription: sub.toJSON(), reminderEnabled: true }),
        });
      } catch {
        // Ignore silent push refresh failure
      }
    })()
  );
});
