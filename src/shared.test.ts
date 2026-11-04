/** functions/src/shared must match the app's formulas and types. Fix with `node scripts/sync-shared.js`. */
import fs from 'fs';
import path from 'path';

interface Copy { to: string }
// eslint-disable-next-line @typescript-eslint/no-require-imports
const sync = require('../scripts/sync-shared.js') as { copies: Copy[]; expected(c: Copy): string; out: string };

for (const c of sync.copies) {
  test(`functions/src/shared/${c.to} is in sync`, () => {
    expect(fs.readFileSync(path.join(sync.out, c.to), 'utf8')).toBe(sync.expected(c));
  });
}
