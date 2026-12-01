/**
 * Acceptance test 4 (Build Plan Section 9): no refresh gesture, no location fields, no remote dose command path.
 * Scans the source tree and the Firestore rules as text.
 */
import fs from 'fs';
import path from 'path';

const ROOT = path.join(__dirname, '..');
const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
  const p = path.join(dir, e.name);
  return e.isDirectory() ? walk(p) : /\.(tsx?|rules)$/.test(e.name) ? [p] : [];
});
const files = [...walk(path.join(ROOT, 'src')), path.join(ROOT, 'firestore.rules')]
  .filter(f => !f.endsWith('.test.ts'));
const read = (f: string) => fs.readFileSync(f, 'utf8');

test('no pull-to-refresh or refresh controls (constraint 4)', () => {
  for (const f of files) expect([f, /RefreshControl|refreshControl|onRefresh/.test(read(f))]).toEqual([f, false]);
});

test('no location fields anywhere in the app (constraint 3)', () => {
  const pattern = /\b(latitude|longitude|lat|lon|lng|address|coords|geolocation|expo-location)\b\s*[:?'"]/;
  for (const f of files) expect([f, pattern.test(read(f))]).toEqual([f, false]);
});

test('no remote dose or calibration command path (constraint 1)', () => {
  const source = read(path.join(ROOT, 'src', 'data', 'source.ts'));
  expect(source).not.toMatch(/\b(dose|calibrat\w*|command)\w*\s*\(/i);
  expect(read(path.join(ROOT, 'firestore.rules'))).not.toMatch(/match \/(commands|requests|manualDoses)/);
});

test('the app never talks to the controller over the network: only over Bluetooth (constraint 8)', () => {
  for (const f of files) expect([f, /http:\/\/|X-EZ-Sig/.test(read(f))]).toEqual([f, false]);
});
