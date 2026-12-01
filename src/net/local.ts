/**
 * The controller's local commands: manual doses and calibration. They go ONLY straight to the device while the phone
 * is connected to it over Bluetooth (src/net/bleLocal.ts; src/net/mockLocal.ts in the demo), never through the cloud
 * (constraint 1). The device re-checks every safety rule and is the only authority; the app shows its answer.
 */
import type { Chem, DosingState } from '../data/types';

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
}

export class LocalUnreachable extends Error {
  constructor(message = 'The controller did not answer over Bluetooth.') { super(message); }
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
    not_connected: 'Not connected to the controller. Connect over Bluetooth and try again.',
    pump_running: 'A pump is running. Wait for it to finish and try again.',
    pump_busy: 'A pump is running. Wait for it to finish and try again.',
    too_close_to_other_point: 'That reading is almost the same as the other buffer. Check the probe is in the right solution.',
    sec_0_to_30: 'Run the pump for 1 to 30 seconds.',
    // Bluetooth firmware: MDOSE
    no_settings: 'The controller has no pool settings yet. Send them from Setup first.',
    locked_out: 'That pump is stopped after 5 doses that did not fix the reading. Check the tank and tubing, then resume dosing.',
    mixing: 'A pump ran less than a minute ago. Wait for the water to mix and try again.',
    cl_sensor: 'The chlorine sensor is not giving a reading.',
    ph_sensor: 'The pH probe is not giving a valid reading.',
    cl_too_high: 'This dose would push chlorine above the 10 ppm safety limit.',
    ph_too_low: 'This much acid would push pH below your target range.',
    ml_range: 'Enter 0.5 to 250 mL.',
    // Bluetooth firmware: CALCL
    test_range: 'Enter a chlorine result from 0 to 10 ppm.',
    too_far: 'Your result is more than 2 ppm from the sensor. Retest, then clean the sensor; a correction that large is not safe.',
    firmware_one_point_only: 'This controller corrects chlorine from one test result.',
    firmware_ph_needs_buffers: 'pH is calibrated with the two buffers on the Calibration screen.',
    no_reply: 'The controller did not answer.',
  };
  return map[reason] ?? `The device said: ${reason}.`;
}
