import { DAY } from '../lib/formulas';
import { recalibrationCheck, type RecalCheck, type SensorKind } from '../lib/recalibration';
import { useDevice, useTests } from './data';

/** Recalibration status for both sensors from the device's calibration history and the owner's recent tests. */
export function useRecalibration(): Record<SensorKind, RecalCheck> | null {
  const device = useDevice();
  const tests = useTests(7 * DAY);
  if (!device.data || !tests.data) return null;
  const { status, probe } = device.data;
  const nowMs = Date.now();
  const of = (kind: SensorKind) => tests.data!.filter(t => t.kind === kind);
  return {
    fc: recalibrationCheck({ kind: 'fc', nowMs, tests: of('fc'), lastCalibrationMs: status.lastCalibrationFc }),
    ph: recalibrationCheck({
      kind: 'ph', nowMs, tests: of('ph'), lastCalibrationMs: status.lastCalibrationPh,
      phSlopePct: status.phSlopePct, phInstalledMs: probe.phInstalled,
    }),
  };
}
