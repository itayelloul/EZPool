#!/usr/bin/env node
/**
 * Starts the web app talking to the real controller over Chrome / Edge Web Bluetooth (src/net/bleLink.web.ts).
 * Sets EXPO_PUBLIC_DATA_SOURCE=ble in a way that works on macOS, Windows and Linux, then runs `expo start --web`.
 * Extra arguments are passed on, e.g. `npm run web:ble -- --port 8082`.
 */
const { spawn } = require('child_process');

const child = spawn('npx', ['expo', 'start', '--web', ...process.argv.slice(2)], {
  stdio: 'inherit',
  shell: process.platform === 'win32', // npx is npx.cmd on Windows
  env: { ...process.env, EXPO_PUBLIC_DATA_SOURCE: 'ble' },
});
child.on('exit', code => process.exit(code ?? 0));
