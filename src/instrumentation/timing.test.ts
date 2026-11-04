import { exportTimingLog, recordReadingDisplayed, resetTimingLog, timingSummary } from './timing';

beforeEach(resetTimingLog);

test('delivery percentiles from displayed minus sampled, each reading once', () => {
  for (let i = 0; i < 20; i++) recordReadingDisplayed({ id: `r${i}`, sampleTs: 0 }, (i + 1) * 1000);
  recordReadingDisplayed({ id: 'r0', sampleTs: 0 }, 999_000); // repeat render is ignored
  const s = timingSummary();
  expect(s.delivery.n).toBe(20);
  expect(s.delivery.p50S).toBeCloseTo(10.5);
  expect(s.delivery.p95S).toBeCloseTo(19.05);
  expect(JSON.parse(exportTimingLog()).events).toHaveLength(20);
});
