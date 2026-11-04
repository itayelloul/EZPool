/**
 * What the app tells the owner about connectivity (Build Plan Sections 4.6 and 6.8, constraint 7).
 * Distinguishes the phone being offline from the device going quiet, and never presents stale data as live.
 */
import { connectionState, type ConnectionState } from './formulas';
import { ago } from './display';
import type { Tone } from './display';

export type AppConnectionState = ConnectionState | 'phone-offline' | 'connecting';

export interface ConnectionView {
  state: AppConnectionState;
  label: string;
  tone: Tone;
  /** Message for the top of Home, or null when nothing needs saying. */
  banner: string | null;
  /** True when the numbers on screen are the device's current state, not a saved or delayed copy. */
  live: boolean;
}

const CONTINUES = 'Dosing continues on the device.';

export function describeConnection(i: {
  phoneOnline: boolean; fromCache: boolean; nowMs: number; lastSeenMs: number; flowOk: boolean;
}): ConnectionView {
  if (!i.phoneOnline) {
    return {
      state: 'phone-offline', label: "You're offline", tone: 'warn', live: false,
      banner: `Your phone is offline. Showing the last data saved on this phone. ${CONTINUES}`,
    };
  }
  if (i.fromCache) return { state: 'connecting', label: 'Connecting…', tone: 'neutral', banner: null, live: false };
  const state = connectionState(i.nowMs, i.lastSeenMs, i.flowOk);
  switch (state) {
    case 'offline':
      return {
        state, label: 'Device offline', tone: 'bad', live: false,
        banner: `We haven't heard from the device since ${ago(i.nowMs, i.lastSeenMs)}. ${CONTINUES}`,
      };
    case 'delayed':
      return {
        state, label: 'Updates delayed', tone: 'warn', live: false,
        banner: `The last update from the device was ${ago(i.nowMs, i.lastSeenMs)}. ${CONTINUES}`,
      };
    case 'paused-no-flow':
      return {
        state, label: 'Waiting for water flow', tone: 'warn', live: true,
        banner: 'No water flow. Dosing paused until the pool pump runs.',
      };
    default:
      return { state, label: 'Connected', tone: 'ok', banner: null, live: true };
  }
}
