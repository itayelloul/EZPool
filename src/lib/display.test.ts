import { ago, countdown, fcBand, rangeStatus } from './display';

test('range status with near-edge margins', () => {
  const [lo, hi] = fcBand(2);
  expect(rangeStatus(1.4, lo, hi, 0.2)).toBe('low');
  expect(rangeStatus(1.6, lo, hi, 0.2)).toBe('near-low');
  expect(rangeStatus(2.0, lo, hi, 0.2)).toBe('in');
  expect(rangeStatus(2.4, lo, hi, 0.2)).toBe('near-high');
  expect(rangeStatus(7.85, 7.2, 7.8, 0.1)).toBe('high');
});

test('relative time and countdown', () => {
  expect(ago(23 * 60_000, 0)).toBe('23 min ago');
  expect(ago(3 * 3_600_000, 0)).toBe('3 h ago');
  expect(countdown(4 * 60_000 + 5_000)).toBe('4:05');
});
