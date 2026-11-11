/**
 * Range status for gauges. Near-edge margins are PROPOSED (Section 5.1): 0.2 ppm FC, 0.1 pH.
 * Every status has a text label so the UI never relies on color alone.
 */
export type RangeStatus = 'low' | 'near-low' | 'in' | 'near-high' | 'high';
export type Tone = 'ok' | 'warn' | 'bad' | 'neutral';

export const NEAR_EDGE = { fc: 0.2, ph: 0.1 } as const;

export function rangeStatus(value: number, low: number, high: number, near: number): RangeStatus {
  if (value < low) return 'low';
  if (value > high) return 'high';
  if (value < low + near) return 'near-low';
  if (value > high - near) return 'near-high';
  return 'in';
}

export const STATUS_LABEL: Record<RangeStatus, string> = {
  low: 'Low', 'near-low': 'In range, near low edge', in: 'In range', 'near-high': 'In range, near high edge', high: 'High',
};

export const STATUS_TONE: Record<RangeStatus, Tone> = {
  low: 'bad', 'near-low': 'warn', in: 'ok', 'near-high': 'warn', high: 'bad',
};

/** FC target band shown on Home (Section 5.1): target +/- 0.5 ppm. */
export const fcBand = (target: number): [number, number] => [Math.max(0, target - 0.5), target + 0.5];

/** "23 min ago", "2 h ago", "3 d ago". */
export function ago(nowMs: number, tMs: number): string {
  const min = Math.max(0, Math.round((nowMs - tMs) / 60_000));
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} d ago`;
}

export const clockTime = (tMs: number) =>
  new Date(tMs).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

export const shortDate = (tMs: number) =>
  new Date(tMs).toLocaleDateString([], { month: 'short', day: 'numeric' });

/** "4:05" countdown from milliseconds. */
export function countdown(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Minutes after midnight as a clock time, e.g. 1320 -> "10:00 PM". */
export function fmtMinuteOfDay(min: number): string {
  const m = ((min % 1440) + 1440) % 1440;
  const d = new Date(2000, 0, 1, Math.floor(m / 60), m % 60);
  return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

/**
 * Whether the owner's pool specs have reached the controller. The device stores them in EEPROM and echoes
 * settings.rev in status.settingsRevApplied; it doses from what it has stored.
 */
export function settingsDelivery(a: { pendingWrites: boolean; rev?: number; applied?: number }): 'syncing' | 'waiting' | 'applied' {
  if (a.pendingWrites) return 'syncing';
  if (a.rev == null) return 'applied'; // settings written before revisions existed
  return a.applied != null && a.applied >= a.rev ? 'applied' : 'waiting';
}
