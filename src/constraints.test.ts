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
/** The only files allowed to handle a location: the home-network client and the form that feeds it. */
const LOCAL_CLIENT = path.join(ROOT, 'src', 'net', 'local.ts');
const LOCATION_FORM = path.join(ROOT, 'src', 'components', 'DeviceLocationForm.tsx');
const LOCATION_ALLOWED = [LOCAL_CLIENT, LOCATION_FORM];

test('no pull-to-refresh or refresh controls (constraint 4)', () => {
  for (const f of files) expect([f, /RefreshControl|refreshControl|onRefresh/.test(read(f))]).toEqual([f, false]);
});

test('no location fields outside the home-network client (constraint 3)', () => {
  const pattern = /\b(latitude|longitude|lat|lon|lng|address|coords|geolocation|expo-location)\b\s*[:?'"]/;
  for (const f of files.filter(x => !LOCATION_ALLOWED.includes(x))) expect([f, pattern.test(read(f))]).toEqual([f, false]);
});

test('no remote dose or calibration command path (constraint 1)', () => {
  const source = read(path.join(ROOT, 'src', 'data', 'source.ts'));
  expect(source).not.toMatch(/\b(dose|calibrat\w*|command)\w*\s*\(/i);
  expect(read(path.join(ROOT, 'firestore.rules'))).not.toMatch(/match \/(commands|requests|manualDoses)/);
});

test('the location form cannot persist or sync what it is given (constraint 3)', () => {
  const src = read(LOCATION_FORM);
  const imports = [...src.matchAll(/from '([^']+)'/g)].map(m => m[1]);
  expect(imports.filter(i => /data\/|hooks\/|storage|secure-store|firebase|instrumentation|cache/i.test(i))).toEqual([]);
  expect(read(LOCAL_CLIENT)).toMatch(/setLocation: async \(lat, lon\) => result\(await call\('POST', '\/api\/location'/);
});

test('dosing and calibration math stays on the device: only the mock device may use firmwareModel', () => {
  // The Arduino computes every dose and applies its own calibration. The reference model of that math is for the
  // mock device (which stands in for the Arduino) and the firmware port, never for app screens, hooks or functions.
  const MOCK_DEVICE = [path.join(ROOT, 'src', 'data', 'mock') + path.sep, path.join(ROOT, 'src', 'net', 'mockLocal.ts')];
  const functionsSrc = walk(path.join(ROOT, 'functions', 'src'));
  for (const f of [...files, ...functionsSrc].filter(x => !MOCK_DEVICE.some(m => x.startsWith(m)))) {
    expect([f, /from ['"][^'"]*firmwareModel['"]/.test(read(f))]).toEqual([f, false]);
  }
});
