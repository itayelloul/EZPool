/**
 * Timing log for the Table D-6 success metrics (Build Plan Section 7). Dev builds and test sessions only.
 * Records screen-open time to first cached and first fresh render, and per-reading delivery (displayed - sampled).
 * No personal data and no location. Exported as JSON from Setup in Phase 7.
 */
import { useEffect, useRef } from 'react';
import { percentile } from '../lib/formulas';

export const INSTRUMENT = process.env.EXPO_PUBLIC_INSTRUMENT === '1' || (typeof __DEV__ !== 'undefined' && __DEV__);

export type TimingEvent =
  | { kind: 'screen'; screen: string; phase: 'cached' | 'fresh'; ms: number; at: number }
  | { kind: 'reading'; id: string; sampleTs: number; receivedTs?: number; displayedTs: number };

const MAX_EVENTS = 2000;
const events: TimingEvent[] = [];
const seenReadings = new Set<string>();
const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

function push(e: TimingEvent) {
  if (!INSTRUMENT) return;
  events.push(e);
  if (events.length > MAX_EVENTS) events.shift();
}

/** Log a reading the first time it is shown. Delivery = displayed - sampled (Section 7). */
export function recordReadingDisplayed(r: { id: string; sampleTs: number; receivedTs?: number }, displayedTs = Date.now()) {
  if (seenReadings.has(r.id)) return;
  seenReadings.add(r.id);
  push({ kind: 'reading', id: r.id, sampleTs: r.sampleTs, receivedTs: r.receivedTs, displayedTs });
}

/**
 * Measures from the screen's first render to the first render with data, separately for cached and live data.
 * First render stands in for navigation start; the screen-recording method in the test plan is the cross-check.
 */
export function useScreenTiming(screen: string, s: { hasData: boolean; fromCache: boolean }) {
  const t0 = useRef(now());
  const done = useRef({ cached: false, fresh: false });
  useEffect(() => {
    if (!s.hasData) return;
    const phase = s.fromCache ? 'cached' : 'fresh';
    if (done.current[phase]) return;
    done.current[phase] = true;
    // A live first paint also satisfies the cached target.
    if (phase === 'fresh' && !done.current.cached) {
      done.current.cached = true;
      push({ kind: 'screen', screen, phase: 'cached', ms: now() - t0.current, at: Date.now() });
    }
    push({ kind: 'screen', screen, phase, ms: now() - t0.current, at: Date.now() });
  }, [screen, s.hasData, s.fromCache]);
}

export function timingSummary() {
  const screens = (phase: 'cached' | 'fresh') =>
    events.filter((e): e is Extract<TimingEvent, { kind: 'screen' }> => e.kind === 'screen' && e.phase === phase).map(e => e.ms);
  const delivery = events.filter((e): e is Extract<TimingEvent, { kind: 'reading' }> => e.kind === 'reading')
    .map(e => (e.displayedTs - e.sampleTs) / 1000);
  const cached = screens('cached'), fresh = screens('fresh');
  return {
    screenCached: { n: cached.length, p50Ms: percentile(cached, 50), p95Ms: percentile(cached, 95) },
    screenFresh: { n: fresh.length, p50Ms: percentile(fresh, 50), p95Ms: percentile(fresh, 95) },
    delivery: { n: delivery.length, p50S: percentile(delivery, 50), p95S: percentile(delivery, 95) },
  };
}

export const exportTimingLog = () => JSON.stringify({ summary: timingSummary(), events }, null, 2);
export const resetTimingLog = () => { events.length = 0; seenReadings.clear(); };
