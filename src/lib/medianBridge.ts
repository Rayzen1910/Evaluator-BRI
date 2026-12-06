export type MedianPushProvider = 'onesignal' | 'fcm' | 'none';

export interface MedianCapabilities {
  isMedian: boolean;
  hasOneSignal: boolean;
  hasFcm: boolean;
  hasWindowOpen: boolean;
}

export interface MedianPushRegistrationResult {
  provider: MedianPushProvider;
  subscribed: boolean;
  subscriptionId?: string;
  error?: string;
}

interface MedianOneSignalBridge {
  register?: () => Promise<unknown> | void;
  login?: (arg: string | { externalId: string }) => Promise<unknown> | void;
  info?: (cb?: (data: Record<string, unknown>) => void) => Promise<Record<string, unknown>> | void;
  onesignalInfo?: (cb?: (data: Record<string, unknown>) => void) => Promise<Record<string, unknown>> | void;
  setSubscription?: (opts: { enabled: boolean }) => Promise<unknown> | void;
  tags?: {
    set?: (tag: { key: string; value: string } | Record<string, string>) => Promise<unknown> | void;
  };
}

interface MedianFcmBridge {
  register?: () => Promise<unknown> | void;
  getToken?: (cb?: (data: unknown) => void) => Promise<unknown> | void;
  subscribeToTopic?: (topic: string) => Promise<unknown> | void;
}

interface MedianWindowObject {
  onesignal?: MedianOneSignalBridge;
  fcm?: MedianFcmBridge;
  window?: {
    open?: (url: string, mode?: 'blank' | 'internal' | 'external' | 'appbrowser') => void;
  };
}

declare global {
  interface Window {
    median?: MedianWindowObject;
    gonative?: MedianWindowObject;
    median_library_ready?: () => void;
  }
}

export function isMedianUserAgent(userAgent = ''): boolean {
  const lower = userAgent.toLowerCase();
  return /\b(median|gonative)\b/.test(lower);
}

function getBridgeNamespace(win?: unknown): MedianWindowObject | null {
  const target = (win ?? (typeof window !== 'undefined' ? window : undefined)) as
    | { median?: MedianWindowObject; gonative?: MedianWindowObject }
    | undefined;
  if (!target) return null;
  return target.median ?? target.gonative ?? null;
}

export function getMedianCapabilities(
  win?: unknown,
  userAgent?: string
): MedianCapabilities {
  const targetWin = (win ?? (typeof window !== 'undefined' ? window : undefined)) as
    | { median?: MedianWindowObject; gonative?: MedianWindowObject; navigator?: { userAgent?: string } }
    | undefined;
  const ua = userAgent ?? targetWin?.navigator?.userAgent ?? '';
  const bridge = getBridgeNamespace(targetWin);
  const isMedian = isMedianUserAgent(ua) || bridge !== null;

  return {
    isMedian,
    hasOneSignal: Boolean(bridge?.onesignal),
    hasFcm: Boolean(bridge?.fcm),
    hasWindowOpen: Boolean(bridge?.window && typeof bridge.window.open === 'function'),
  };
}

export function isMedianEnvironment(): boolean {
  return getMedianCapabilities().isMedian;
}

export function buildMedianExternalOpenUrl(targetUrl: string): string {
  return `median://window/open?url=${encodeURIComponent(targetUrl)}&mode=external`;
}

export function openUrlInExternalBrowser(targetUrl?: string): boolean {
  if (typeof window === 'undefined') return false;
  const cleanUrl = (targetUrl || window.location.href).trim();
  if (!/^https?:\/\//i.test(cleanUrl)) {
    return false;
  }

  const bridge = getBridgeNamespace(window);
  if (bridge?.window && typeof bridge.window.open === 'function') {
    try {
      bridge.window.open(cleanUrl, 'external');
      return true;
    } catch {
      // Fallback below
    }
  }

  if (isMedianEnvironment()) {
    try {
      window.location.href = buildMedianExternalOpenUrl(cleanUrl);
      return true;
    } catch {
      // Fallback below
    }
  }

  try {
    const opened = window.open(cleanUrl, '_blank', 'noopener,noreferrer');
    return Boolean(opened);
  } catch {
    return false;
  }
}

export async function waitForMedianBridgeReady(timeoutMs = 1500): Promise<MedianCapabilities> {
  const initial = getMedianCapabilities();
  if (!initial.isMedian || initial.hasOneSignal || initial.hasFcm || initial.hasWindowOpen) {
    return initial;
  }
  if (typeof window === 'undefined') return initial;

  return await new Promise<MedianCapabilities>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      window.removeEventListener('median_library_ready', finish);
      resolve(getMedianCapabilities());
    };
    const timer = window.setTimeout(finish, timeoutMs);
    window.addEventListener('median_library_ready', finish, { once: true });
  });
}

async function queryOneSignalInfo(os: MedianOneSignalBridge): Promise<Record<string, unknown> | null> {
  const fn = os.info ?? os.onesignalInfo;
  if (!fn) return null;

  return await new Promise<Record<string, unknown> | null>((resolve) => {
    let done = false;
    const timer = window.setTimeout(() => {
      if (!done) {
        done = true;
        resolve(null);
      }
    }, 2000);

    try {
      const maybePromise = fn((cbData) => {
        if (!done) {
          done = true;
          window.clearTimeout(timer);
          resolve(cbData ?? null);
        }
      });
      if (maybePromise && typeof (maybePromise as Promise<Record<string, unknown>>).then === 'function') {
        void (maybePromise as Promise<Record<string, unknown>>)
          .then((res) => {
            if (!done) {
              done = true;
              window.clearTimeout(timer);
              resolve(res ?? null);
            }
          })
          .catch(() => {
            if (!done) {
              done = true;
              window.clearTimeout(timer);
              resolve(null);
            }
          });
      }
    } catch {
      if (!done) {
        done = true;
        window.clearTimeout(timer);
        resolve(null);
      }
    }
  });
}

async function queryFcmToken(fcm: MedianFcmBridge): Promise<string | undefined> {
  const getTokenFn = fcm.getToken;
  if (!getTokenFn) return undefined;
  return await new Promise<string | undefined>((resolve) => {
    let done = false;
    const timer = window.setTimeout(() => {
      if (!done) {
        done = true;
        resolve(undefined);
      }
    }, 2000);

    const extract = (data: unknown): string | undefined => {
      if (typeof data === 'string' && data.trim()) return data.trim();
      if (data && typeof data === 'object') {
        const rec = data as Record<string, unknown>;
        const candidate = rec.token ?? rec.fcmToken ?? rec.registrationToken;
        if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
      }
      return undefined;
    };

    try {
      const maybePromise = getTokenFn((cbData) => {
        if (!done) {
          done = true;
          window.clearTimeout(timer);
          resolve(extract(cbData));
        }
      });
      if (maybePromise && typeof (maybePromise as Promise<unknown>).then === 'function') {
        void (maybePromise as Promise<unknown>)
          .then((res) => {
            if (!done) {
              done = true;
              window.clearTimeout(timer);
              resolve(extract(res));
            }
          })
          .catch(() => {
            if (!done) {
              done = true;
              window.clearTimeout(timer);
              resolve(undefined);
            }
          });
      }
    } catch {
      if (!done) {
        done = true;
        window.clearTimeout(timer);
        resolve(undefined);
      }
    }
  });
}

export async function registerMedianNativePush(): Promise<MedianPushRegistrationResult> {
  const bridge = getBridgeNamespace(window);
  if (!bridge) {
    return { provider: 'none', subscribed: false };
  }

  if (bridge.onesignal) {
    try {
      if (typeof bridge.onesignal.register === 'function') {
        await Promise.resolve(bridge.onesignal.register());
      }
      if (typeof bridge.onesignal.setSubscription === 'function') {
        await Promise.resolve(bridge.onesignal.setSubscription({ enabled: true }));
      }
      if (bridge.onesignal.tags && typeof bridge.onesignal.tags.set === 'function') {
        await Promise.resolve(
          bridge.onesignal.tags.set({ key: 'weekly_reminder_sunday_21', value: 'true' })
        );
      }
      const info = await queryOneSignalInfo(bridge.onesignal);
      const subObj =
        info && typeof info.subscription === 'object' && info.subscription !== null
          ? (info.subscription as Record<string, unknown>)
          : null;
      const subId =
        (typeof subObj?.id === 'string' && subObj.id) ||
        (typeof info?.oneSignalUserId === 'string' && info.oneSignalUserId) ||
        (typeof info?.oneSignalId === 'string' && info.oneSignalId) ||
        undefined;
      const optedIn =
        subObj?.optedIn === true ||
        info?.isSubscribed === true ||
        Boolean(subId);

      return {
        provider: 'onesignal',
        subscribed: optedIn,
        subscriptionId: subId,
      };
    } catch (err) {
      return {
        provider: 'onesignal',
        subscribed: false,
        error: err instanceof Error ? err.message : 'Gagal mendaftarkan OneSignal Median.',
      };
    }
  }

  if (bridge.fcm) {
    try {
      if (typeof bridge.fcm.register === 'function') {
        await Promise.resolve(bridge.fcm.register());
      }
      if (typeof bridge.fcm.subscribeToTopic === 'function') {
        await Promise.resolve(bridge.fcm.subscribeToTopic('bri-weekly-reminder'));
      }
      const token = await queryFcmToken(bridge.fcm);
      return {
        provider: 'fcm',
        subscribed: Boolean(token),
        subscriptionId: token,
      };
    } catch (err) {
      return {
        provider: 'fcm',
        subscribed: false,
        error: err instanceof Error ? err.message : 'Gagal mendaftarkan FCM Median.',
      };
    }
  }

  return { provider: 'none', subscribed: false };
}
