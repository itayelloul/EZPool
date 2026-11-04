/**
 * Applies engine results to Firestore. One active alert per key, tracked in devices/{id}.alertsActive
 * ({ key: alertId }), so raising is idempotent and resolving closes the right document.
 */
import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import type { AlertActions, AlertDraft } from './engine/alerts';
import { ts } from './convert';

export interface RaisedAlert { id: string; draft: AlertDraft }

export async function applyActions(db: Firestore, deviceId: string, actions: AlertActions, nowMs: number): Promise<RaisedAlert[]> {
  if (!actions.raise.length && !actions.resolve.length) return [];
  const deviceRef = db.doc(`devices/${deviceId}`);
  const alerts = deviceRef.collection('alerts');
  return db.runTransaction(async tx => {
    const dev = await tx.get(deviceRef);
    if (!dev.exists) return [];
    const active: Record<string, string> = { ...(dev.get('alertsActive') ?? {}) };
    const existing = new Map<string, FirebaseFirestore.DocumentSnapshot>();
    for (const d of actions.raise) {
      if (active[d.key]) existing.set(d.key, await tx.get(alerts.doc(active[d.key])));
    }
    const updates: Record<string, unknown> = {};
    const raised: RaisedAlert[] = [];

    for (const draft of actions.raise) {
      const prior = existing.get(draft.key);
      if (prior?.exists) {
        // Escalation (e.g. drift "retest" -> "recalibrate"): update in place and notify again.
        if (prior.get('title') !== draft.title || prior.get('severity') !== draft.severity) {
          tx.update(prior.ref, { title: draft.title, body: draft.body, severity: draft.severity, seen: false });
          raised.push({ id: prior.id, draft });
        }
        continue;
      }
      const ref = alerts.doc();
      tx.set(ref, { ts: ts(nowMs), key: draft.key, severity: draft.severity, title: draft.title, body: draft.body, seen: false });
      updates[`alertsActive.${draft.key}`] = ref.id;
      active[draft.key] = ref.id;
      raised.push({ id: ref.id, draft });
    }
    for (const key of actions.resolve) {
      if (!active[key] || actions.raise.some(r => r.key === key)) continue;
      tx.update(alerts.doc(active[key]), { resolvedTs: ts(nowMs) });
      updates[`alertsActive.${key}`] = FieldValue.delete();
    }
    if (Object.keys(updates).length) tx.update(deviceRef, updates);
    return raised;
  });
}
