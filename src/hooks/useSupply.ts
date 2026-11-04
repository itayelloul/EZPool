import { DAY, SPEC, daysOfSupplyLeft, needsRefillAlert, remainingGal, trailingDailyUseMl } from '../lib/formulas';
import type { Chem } from '../data/types';
import { useDevice, useDoses } from './data';

export interface TankView {
  chem: Chem;
  capacityGal: number;
  remainingGal: number;
  daysLeft: number;
  low: boolean;
  needsRefill: boolean;
  lastRefill: number;
  dailyUseMl: number;
}

/** Supply estimate for one tank (Section 6.7): pumped volume since refill and the 7 day mean use. */
export function useTank(chem: Chem): { tank: TankView | null; loading: boolean } {
  const device = useDevice();
  const doses = useDoses(chem, 200);
  if (!device.data || !doses.data) return { tank: null, loading: device.loading || doses.loading };
  const { settings, status, supply } = device.data;
  const used = doses.data.filter(d => d.status === 'done' && d.ts > Date.now() - 7 * DAY).map(d => ({ tMs: d.ts, ml: d.ml }));
  const state = {
    capacityGal: chem === 'chlorine' ? settings.capacityGal ?? SPEC.chlorineTankGal : SPEC.acidTankGal,
    reserveGal: chem === 'chlorine' ? SPEC.chlorineReserveGal : SPEC.acidReserveGal,
    pumpedSinceRefillMl: supply[chem].pumpedSinceRefillMl,
    dailyUseMl: trailingDailyUseMl(used, Date.now()),
    lowSwitchTripped: chem === 'chlorine' ? status.chlorineLow : status.acidLow,
  };
  return {
    loading: false,
    tank: {
      chem, capacityGal: state.capacityGal, remainingGal: remainingGal(state), daysLeft: daysOfSupplyLeft(state),
      low: state.lowSwitchTripped, needsRefill: needsRefillAlert(state), lastRefill: supply[chem].lastRefill,
      dailyUseMl: state.dailyUseMl,
    },
  };
}
