/**
 * Home-network client for the controller's LAN API (Build Plan Section 4.4, docs/firmware-interface.md).
 * Manual doses, calibration and the weather location go ONLY here, straight to the device, never through the cloud
 * (constraints 1 and 3). The device re-checks every safety rule and is the only authority; the app shows its answer.
 */
import type { Chem, DosingState } from '../data/types';
import { signRequest } from './hmac';

export interface LocalStatus {
  fc: number | null;
  ph: number | null;
  /** pH probe voltage at the Uno ADC in mV (DFRobot_PH scale), for calibration. */
  phMv: number | null;
  tempF: number | null;
  flowOk: boolean;
  dosingState: DosingState;
  /** Active pH calibration step on the device, if any. */
  phCalStep: PhCalStep | null;
}

export type PhCalStep = 'enter' | 'buffer7' | 'buffer4' | 'save' | 'cancel';
/** buffer7/buffer4 without capture tell the device which buffer the probe is in; with capture: true it records the
 *  settled voltage. */
export type PhCalRequest = { step: PhCalStep; capture?: boolean } | { step: 'onepoint'; test: number };
export type FcCalRequest = { mode: 'onepoint'; test: number } | { mode: 'twopoint'; c0: number; c2: number };

/** Device answer. Refusal reasons use the dose reason codes where they apply (skipped_no_flow, ...). */
export interface LocalResult {
  accepted: boolean;
  reasons: string[];
  message?: string;
  /** Calibration results, when a step returns them. */
  v7?: number; v4?: number; m?: number; o?: number;
}

export interface LocalDevice {
  status(): Promise<LocalStatus>;
  dose(req: { chem: Chem; ml: number }): Promise<LocalResult>;
  calPh(req: PhCalRequest): Promise<LocalResult>;
  calFc(req: FcCalRequest): Promise<LocalResult>;
  setLocation(lat: number, lon: number): Promise<LocalResult>;
}

export class LocalUnreachable extends Error {
  constructor(message = 'The controller did not answer on the home network.') { super(message); }
}

export const STATUS_TIMEOUT_MS = 1500;
const COMMAND_TIMEOUT_MS = 8000;

/** Signed HTTP client. Headers: X-EZ-Ts (ms) and X-EZ-Sig = HMAC-SHA256(secret, canonical request). */
export function createHttpLocalDevice(opts: {
  lanIp: string; secret: () => Promise<string>; fetchImpl?: typeof fetch; now?: () => number;
}): LocalDevice {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const now = opts.now ?? Date.now;
  async function call<T>(method: 'GET' | 'POST', path: string, body?: unknown, timeoutMs = COMMAND_TIMEOUT_MS): Promise<T> {
    const text = body === undefined ? '' : JSON.stringify(body);
    const ts = now();
    const sig = signRequest(await opts.secret(), ts, method, path, text);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetchImpl(`http://${opts.lanIp}${path}`, {
        method, body: text || undefined, signal: ctrl.signal,
        headers: { 'Content-Type': 'application/json', 'X-EZ-Ts': String(ts), 'X-EZ-Sig': sig },
      });
      const json = await res.json().catch(() => ({}));
      if (res.status === 401) return { accepted: false, reasons: ['bad_signature'], message: json.message } as T;
      return json as T;
    } catch (e) {
      throw new LocalUnreachable(e instanceof Error && e.name === 'AbortError' ? undefined : String(e));
    } finally {
      clearTimeout(timer);
    }
  }
  const result = (r: Partial<LocalResult>): LocalResult => ({ accepted: r.accepted === true, reasons: r.reasons ?? [], ...r });
  return {
    status: () => call<LocalStatus>('GET', '/api/status', undefined, STATUS_TIMEOUT_MS),
    dose: async req => result(await call('POST', '/api/dose', req)),
    calPh: async req => result(await call('POST', '/api/cal/ph', req)),
    calFc: async req => result(await call('POST', '/api/cal/fc', req)),
    setLocation: async (lat, lon) => result(await call('POST', '/api/location', { lat, lon })),
  };
}

/**
 * "On the home network" (Section 4.4): phone on Wi-Fi AND the controller answers GET /api/status within 1.5 s.
 * SSIDs are not used (iOS hides them). Results are cached for 10 s.
 */
export const HOME_CHECK_CACHE_MS = 10_000;

export function createHomeNetworkChecker(now: () => number = Date.now) {
  let cache: { key: string; at: number; ok: boolean } | null = null;
  return async function check(onWifi: boolean, device: LocalDevice | null, key: string): Promise<boolean> {
    if (!onWifi || !device) return false;
    if (cache && cache.key === key && now() - cache.at < HOME_CHECK_CACHE_MS) return cache.ok;
    let ok = false;
    try { await device.status(); ok = true; } catch { ok = false; }
    cache = { key, at: now(), ok };
    return ok;
  };
}

/** Plain-language text for a device refusal reason. */
export function refusalText(reason: string): string {
  const map: Record<string, string> = {
    skipped_no_flow: 'There is no water flow, so the device will not dose.',
    no_flow: 'There is no water flow, so the device will not dose.',
    skipped_paused: 'Dosing is paused.',
    paused: 'Dosing is paused.',
    skipped_30min_gap: 'The other chemical was dosed less than 30 minutes ago.',
    within_30_min_of_acid: 'Acid was dosed less than 30 minutes ago.',
    within_30_min_of_chlorine: 'Chlorine was dosed less than 30 minutes ago.',
    no_reading: 'There is no recent chlorine reading to check this dose against.',
    invalid_volume: 'That volume is outside what the device will pump in one dose.',
    calibration_incomplete: 'Capture both buffers before saving.',
    wrong_step: 'The device was on a different calibration step. Cancel and start again.',
    skipped_would_exceed_fc_10: 'This dose would push chlorine above the 10 ppm safety limit.',
    would_exceed_10_ppm: 'This dose would push chlorine above the 10 ppm safety limit.',
    skipped_ph_out_of_band: 'This dose would move pH outside 7.2 to 7.8.',
    skipped_daily_limit: "This dose would go over today's chlorine limit.",
    daily_limit: "This dose would go over today's chlorine limit.",
    skipped_tank_empty: 'That tank is empty.',
    skipped_sensor_fault: 'A sensor reported a fault.',
    not_on_home_network: 'Manual doses only work on your home Wi-Fi.',
    bad_signature: 'The device did not recognise this phone. Pair it again.',
    buffer_mismatch: 'The reading does not match that buffer. Check the probe is in the right solution.',
    not_stable: 'The reading is still settling. Wait a few seconds and try again.',
  };
  return map[reason] ?? `The device said: ${reason}.`;
}
