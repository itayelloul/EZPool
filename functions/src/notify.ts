/**
 * sendAlert (Section 4.5): applies quiet hours and toggles, sends FCM push, and queues email.
 * Email goes to the `mail` collection in the format of the Firebase "Trigger Email" extension (PROPOSED service).
 * Held alerts are flagged notifyHeld and sent as one summary when quiet hours end.
 */
import type { Firestore } from 'firebase-admin/firestore';
import type { Messaging } from 'firebase-admin/messaging';
import { notifyPlan, type AlertDraft, type NotifyPrefs } from './engine/alerts';

const DEAD_TOKEN = new Set(['messaging/registration-token-not-registered', 'messaging/invalid-registration-token']);

interface Owner { uid: string; email?: string; tokens: string[]; prefs: NotifyPrefs }

export async function loadOwner(db: Firestore, deviceId: string): Promise<Owner | null> {
  const dev = await db.doc(`devices/${deviceId}`).get();
  const uid = dev.get('ownerUid') as string | undefined;
  if (!uid) return null;
  const u = (await db.doc(`users/${uid}`).get()).data() ?? {};
  const tokens: string[] = Array.isArray(u.fcmTokens) ? u.fcmTokens : [];
  return {
    uid, email: u.email, tokens,
    prefs: {
      notifyPush: u.notifyPush !== false, notifyEmail: u.notifyEmail === true,
      quietStartMin: Number(u.quietStartMin ?? 0), quietEndMin: Number(u.quietEndMin ?? 0), tz: u.tz ?? 'UTC',
      hasPushTokens: tokens.length > 0, hasEmail: !!u.email,
    },
  };
}

export async function pushTo(db: Firestore, messaging: Messaging, owner: Owner, msg: {
  title: string; body: string; data: Record<string, string>;
}) {
  if (!owner.tokens.length) return;
  const res = await messaging.sendEachForMulticast({
    tokens: owner.tokens,
    notification: { title: msg.title, body: msg.body },
    data: msg.data,
    android: { priority: 'high' },
    apns: { payload: { aps: { sound: 'default' } } },
  });
  const dead = res.responses.flatMap((r, i) => (!r.success && DEAD_TOKEN.has(r.error?.code ?? '') ? [owner.tokens[i]] : []));
  if (dead.length) {
    await db.doc(`users/${owner.uid}`).update({ fcmTokens: owner.tokens.filter(t => !dead.includes(t)) });
  }
}

export async function sendAlert(
  db: Firestore, messaging: Messaging, deviceId: string, alertId: string, draft: AlertDraft, nowMs: number,
) {
  const owner = await loadOwner(db, deviceId);
  if (!owner) return;
  const plan = notifyPlan(draft.severity, owner.prefs, nowMs);
  if (plan.push) {
    await pushTo(db, messaging, owner, {
      title: draft.title, body: draft.body, data: { deviceId, alertId, key: draft.key, severity: draft.severity },
    });
  }
  if (plan.email && owner.email) {
    await db.collection('mail').add({ to: owner.email, message: { subject: `EZ Pool: ${draft.title}`, text: draft.body } });
  }
  if (plan.held) await db.doc(`devices/${deviceId}/alerts/${alertId}`).update({ notifyHeld: true });
}
