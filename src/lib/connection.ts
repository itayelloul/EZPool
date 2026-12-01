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

/** The Bluetooth firmware sends a reading every 15 s; two missed ones plus slack means the data is no longer live. */
export const BLE_STALE_MS = 40_000;

/** Bluetooth build: there is no cloud, so "live" means connected and hearing from the controller. */
export function describeBleConnection(i: {
  link: 'disconnected' | 'connecting' | 'connected'; lastSeenMs: number | null; nowMs: number; error: string | null;
}): ConnectionView {
  const last = i.lastSeenMs ? ` Last update ${ago(i.nowMs, i.lastSeenMs)}.` : '';
  if (i.link === 'connecting') {
    return { state: 'connecting', label: 'Connecting…', tone: 'neutral', live: false, banner: `Connecting to the controller over Bluetooth.${last}` };
  }
  if (i.link === 'disconnected') {
    return {
      state: 'offline', label: 'Not connected', tone: 'bad', live: false,
      banner: `${i.error ? `${i.error} ` : ''}Not connected to the controller, so this is the data saved on this phone.${last} ${CONTINUES}`,
    };
  }
  if (i.lastSeenMs == null || i.nowMs - i.lastSeenMs > BLE_STALE_MS) {
    return {
      state: 'delayed', label: 'No recent data', tone: 'warn', live: false,
      banner: `Connected, but the controller has not sent anything ${i.lastSeenMs ? `since ${ago(i.nowMs, i.lastSeenMs)}` : 'yet'}. ${CONTINUES}`,
    };
  }
  return { state: 'online', label: 'Connected', tone: 'ok', live: true, banner: null };
}
