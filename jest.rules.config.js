/** Rules tests run in Node against the Firestore emulator: `npm run test:rules`. */
const expoPreset = require.resolve('babel-preset-expo', { paths: [require.resolve('expo/package.json')] });

module.exports = {
  testEnvironment: 'node',
  testMatch: ['<rootDir>/test/rules/**/*.test.ts'],
  transform: { '^.+\\.tsx?$': ['babel-jest', { presets: [expoPreset] }] },
};
