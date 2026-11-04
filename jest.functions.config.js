/** Cloud Functions end-to-end tests in the emulators: `npm run test:functions`. */
const rules = require('./jest.rules.config.js');

module.exports = { ...rules, testMatch: ['<rootDir>/test/functions/**/*.test.ts'], testTimeout: 60_000 };
