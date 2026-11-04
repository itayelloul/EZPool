import { doseReasonText, fmtFc, fmtFlOz, fmtMl, fmtPh, fmtTempF } from './format';
import { REASON_CODES, type Dose } from '../data/types';

const dose = (over: Partial<Dose>): Dose =>
  ({ id: 'd', ts: 0, chem: 'chlorine', ml: 302.8, status: 'done', reason: 'below_target', manual: false, ...over });

test('number formatting follows the significant-digit rules', () => {
  expect(fmtFc(1.44)).toBe('1.4 ppm');
  expect(fmtPh(7.524)).toBe('7.5');
  expect(fmtPh(7.524, 2)).toBe('7.52');
  expect(fmtTempF(81.6)).toBe('82 °F');
  expect(fmtMl(302.8)).toBe('303 mL');
  expect(fmtFlOz(302.8)).toBe('10.2 fl oz');
});

test('below_target copy matches the plan example', () => {
  expect(doseReasonText(dose({ fcBefore: 1.4 }), 2)).toBe(
    'Added 303 mL of chlorine. Chlorine was 1.4 ppm and the target is 2.0 ppm.');
});

test('30 minute gap copy names the other chemical', () => {
  expect(doseReasonText(dose({ chem: 'acid', status: 'skipped', reason: 'skipped_30min_gap', gapMin: 12 }), 2)).toBe(
    'Skipped acid. Chlorine was dosed 12 minutes ago, and the two chemicals must be 30 minutes apart.');
});

test('every reason code has copy', () => {
  for (const reason of REASON_CODES) expect(doseReasonText(dose({ reason }), 2).length).toBeGreaterThan(10);
});
