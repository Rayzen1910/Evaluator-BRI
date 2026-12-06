import fs from "fs";
import path from "path";
import crypto from "crypto";
import * as webpush from "web-push";
import {
  getWibDateParts,
  isWibSundayReminderWindow,
  PUSH_REMINDER_PAYLOAD,
  ValidatedPushSubscription,
} from "./pushSchedule";

interface StoredSubscriptionEntry {
  id: string;
  subscription: ValidatedPushSubscription;
  reminderEnabled: boolean;
  lastSentSundayKey?: string;
  createdAt: number;
  updatedAt: number;
}

interface VapidKeyPair {
  publicKey: string;
  privateKey: string;
  subject: string;
}

const DATA_DIR = path.resolve(process.cwd(), ".data");
const VAPID_FILE = path.join(DATA_DIR, "vapid.json");
const SUBSCRIPTIONS_FILE = path.join(DATA_DIR, "push-subscriptions.json");

function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

export function hashEndpoint(endpoint: string): string {
  return crypto.createHash("sha256").update(endpoint).digest("hex");
}

function loadOrCreateVapidKeys(): VapidKeyPair {
  const envPub = process.env.VAPID_PUBLIC_KEY?.trim();
  const envPriv = process.env.VAPID_PRIVATE_KEY?.trim();
  const subject =
    process.env.VAPID_SUBJECT?.trim() || "mailto:atar.muhasibi@gmail.com";

  if (envPub && envPriv) {
    return { publicKey: envPub, privateKey: envPriv, subject };
  }

  ensureDataDir();
  if (fs.existsSync(VAPID_FILE)) {
    try {
      const parsed = JSON.parse(
        fs.readFileSync(VAPID_FILE, "utf8")
      ) as Partial<VapidKeyPair>;
      if (parsed.publicKey && parsed.privateKey) {
        return {
          publicKey: parsed.publicKey,
          privateKey: parsed.privateKey,
          subject: parsed.subject || subject,
        };
      }
    } catch {
      // Regenerate below if corrupted
    }
  }

  const generated = webpush.generateVAPIDKeys();
  const nextKeys: VapidKeyPair = {
    publicKey: generated.publicKey,
    privateKey: generated.privateKey,
    subject,
  };
  fs.writeFileSync(VAPID_FILE, JSON.stringify(nextKeys, null, 2), {
    mode: 0o600,
  });
  return nextKeys;
}

function loadSubscriptions(): Map<string, StoredSubscriptionEntry> {
  const map = new Map<string, StoredSubscriptionEntry>();
  if (!fs.existsSync(SUBSCRIPTIONS_FILE)) return map;
  try {
    const raw = JSON.parse(
      fs.readFileSync(SUBSCRIPTIONS_FILE, "utf8")
    ) as StoredSubscriptionEntry[];
    if (Array.isArray(raw)) {
      for (const item of raw) {
        if (item && item.id && item.subscription?.endpoint) {
          map.set(item.id, item);
        }
      }
    }
  } catch {
    // ignore corrupt subscription file
  }
  return map;
}

function saveSubscriptions(map: Map<string, StoredSubscriptionEntry>): void {
  ensureDataDir();
  const list = Array.from(map.values());
  fs.writeFileSync(SUBSCRIPTIONS_FILE, JSON.stringify(list, null, 2), {
    mode: 0o600,
  });
}

let cachedVapid: VapidKeyPair | null = null;
const subscriptions = loadSubscriptions();

export function initWebPush(): string {
  if (!cachedVapid) {
    cachedVapid = loadOrCreateVapidKeys();
    webpush.setVapidDetails(
      cachedVapid.subject,
      cachedVapid.publicKey,
      cachedVapid.privateKey
    );
  }
  return cachedVapid.publicKey;
}

export function getVapidPublicKey(): string {
  return initWebPush();
}

export function upsertPushSubscription(
  subscription: ValidatedPushSubscription,
  reminderEnabled: boolean
): { id: string } {
  initWebPush();
  const id = hashEndpoint(subscription.endpoint);
  const now = Date.now();
  const existing = subscriptions.get(id);
  subscriptions.set(id, {
    id,
    subscription,
    reminderEnabled,
    lastSentSundayKey: existing?.lastSentSundayKey,
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  });
  saveSubscriptions(subscriptions);
  return { id };
}

export function removePushSubscriptionByEndpoint(endpoint: string): boolean {
  const id = hashEndpoint(endpoint);
  const removed = subscriptions.delete(id);
  if (removed) {
    saveSubscriptions(subscriptions);
  }
  return removed;
}

export function hasPushSubscription(endpoint: string): boolean {
  const id = hashEndpoint(endpoint);
  const entry = subscriptions.get(id);
  return Boolean(entry && entry.reminderEnabled);
}

export async function sendPushNotificationToSubscription(
  subscription: ValidatedPushSubscription,
  payload: Record<string, unknown>
): Promise<{ ok: boolean; statusCode?: number; error?: string }> {
  initWebPush();
  try {
    await webpush.sendNotification(subscription, JSON.stringify(payload), {
      TTL: 86_400,
      urgency: "high",
    });
    return { ok: true };
  } catch (err: unknown) {
    const statusCode =
      err && typeof err === "object" && "statusCode" in err
        ? Number((err as { statusCode?: unknown }).statusCode)
        : undefined;
    if (statusCode === 404 || statusCode === 410) {
      removePushSubscriptionByEndpoint(subscription.endpoint);
    }
    const message =
      err instanceof Error ? err.message : "Gagal mengirim Web Push.";
    return { ok: false, statusCode, error: message };
  }
}

export function startWeeklyPushScheduler(): NodeJS.Timeout {
  initWebPush();

  const runTick = async () => {
    const now = new Date();
    if (!isWibSundayReminderWindow(now)) return;
    const { dateKey } = getWibDateParts(now);

    let changed = false;
    for (const [id, entry] of subscriptions.entries()) {
      if (!entry.reminderEnabled) continue;
      if (entry.lastSentSundayKey === dateKey) continue;

      const result = await sendPushNotificationToSubscription(
        entry.subscription,
        PUSH_REMINDER_PAYLOAD
      );
      if (result.ok) {
        subscriptions.set(id, {
          ...entry,
          lastSentSundayKey: dateKey,
          updatedAt: Date.now(),
        });
        changed = true;
      }
    }

    if (changed) {
      saveSubscriptions(subscriptions);
    }
  };

  void runTick();
  const timer = setInterval(() => {
    void runTick();
  }, 30_000);
  timer.unref();
  return timer;
}
