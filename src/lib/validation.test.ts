import { parseNumber, validateSettings, validateTest } from './validation';

test('parse numbers including comma decimals', () => {
  expect(parseNumber(' 2,5 ')).toBe(2.5);
  expect(parseNumber('7.')).toBeNull();
  expect(parseNumber('abc')).toBeNull();
});

test('test ranges (Section 5.6)', () => {
  expect(validateTest('fc', '2.1')).toEqual({ value: 2.1, error: null });
  expect(validateTest('fc', '11').error).toMatch(/between 0 and 10/);
  expect(validateTest('ph', '6.4').error).toMatch(/between 6.5 and 8.5/);
  expect(validateTest('temp', '82').value).toBe(82);
  expect(validateTest('temp', '').error).toBe('Enter a number.');
});

test('settings: errors block, out-of-design volume only warns', () => {
  expect(validateSettings({ poolGal: 25000 })).toEqual({ errors: {}, warnings: { poolGal: expect.stringMatching(/5,000 to 20,000/) } });
  expect(validateSettings({ poolGal: 15000, fcTargetPpm: 2 })).toEqual({ errors: {}, warnings: {} });
  expect(validateSettings({ fcTargetPpm: 4 }).errors.fcTargetPpm).toMatch(/1 to 3/);
  expect(validateSettings({ phTargetLow: 7.6, phTargetHigh: 7.4 }).errors.phTargetLow).toMatch(/below/);
  expect(validateSettings({ phTargetLow: 7.0, phTargetHigh: 7.8 }).errors.phTargetLow).toMatch(/7.2 to 7.8/);
  expect(validateSettings({ dailyChlorineLimitMl: 0 }).errors.dailyChlorineLimitMl).toBeTruthy();
});
