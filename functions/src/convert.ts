/** Firestore <-> engine conversion. Firestore stores Timestamps; the engine and app logic use UTC milliseconds. */
import { Timestamp } from 'firebase-admin/firestore';
import { SPEC } from './shared/formulas';
import type { DeviceSettings, DeviceStatus, Dose, FullReading } from './shared/types';

export function toMs(v: unknown): number {
  if (typeof v === 'number') return v;
  if (v instanceof Timestamp) return v.toMillis();
  if (v instanceof Date) return v.getTime();
  if (v && typeof (v as { toMillis?: unknown }).toMillis === 'function') return (v as Timestamp).toMillis();
  return NaN;
}

export const ts = (ms: number) => Timestamp.fromMillis(ms);

type Data = Record<string, unknown>;

/** The Wi-Fi firmware writes every value on every reading (docs/cloud-interface.md 2.1). */
export const toReading = (id: string, d: Data): FullReading => ({
  id, sampleTs: toMs(d.sampleTs), fc: Number(d.fc), ph: Number(d.ph), tempF: Number(d.tempF), flowOk: d.flowOk !== false,
});

export const toDose = (id: string, d: Data): Dose => ({ ...(d as unknown as Dose), id, ts: toMs(d.ts) });

/** Settings with report defaults for anything the owner has not set. */
export function toSettings(d: Data | undefined): DeviceSettings {
  return {
    poolGal: 20000, surface: 'plaster', fcTargetPpm: 2, phTargetLow: SPEC.phTarget[0], phTargetHigh: SPEC.phTarget[1],
    dailyChlorineLimitMl: 4000, pausedDosing: false, ...(d as Partial<DeviceSettings> | undefined), updatedAt: toMs(d?.updatedAt),
  };
}

export function toStatus(d: Data): DeviceStatus {
  return {
    lastSeen: toMs(d.lastSeen), flowOk: d.flowOk !== false, rssi: Number(d.rssi ?? 0), lanIp: String(d.lanIp ?? ''),
    dosingState: (d.dosingState as DeviceStatus['dosingState']) ?? 'running',
    chlorineLow: d.chlorineLow === true, acidLow: d.acidLow === true,
    fcSensorOk: d.fcSensorOk !== false, phSensorOk: d.phSensorOk !== false,
  };
}
