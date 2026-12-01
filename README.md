# EZPool
CreateX EZPool App Repo

React Native (Expo SDK 58, Expo Router) app for the EZ Pool doser. Build plan: `EZPool_App_Build_Plan.md` (Team 9 Report 2).
The device makes every dosing decision; the app only shows what it is doing and why.

## Run

```sh
npm install
npm start            # press w for web, or open in a development build
npm test             # formulas, mock data, screens, constraint guards
npm run typecheck
npm run test:rules       # Firestore rules against the emulator (needs Java 21: brew install openjdk@21)
npm run test:functions   # Cloud Functions end to end in the Functions + Firestore emulators
npm run sync-shared      # after editing src/lib/formulas.ts or src/data/types.ts (copies them into functions/)
npm run test:firmware    # the Arduino sketch, compiled for this computer against simulated hardware
npm run build:firmware   # compile the sketch for the Uno (needs arduino-cli)
```

Builds (needs an Expo account: `npx eas-cli@latest login`): `npx eas-cli@latest build --profile development` for a dev
client, `--profile preview` for TestFlight / Android internal testing. Both use mock data until Firebase is wired up.

End-to-end flows for the usability tasks live in `.maestro/` (run `maestro test .maestro` against a dev build).

Data comes from a deterministic mock device by default (`EXPO_PUBLIC_DATA_SOURCE=mock`). The real controller is the
Bluetooth build below (`EXPO_PUBLIC_DATA_SOURCE=ble`). The Firestore source and Cloud Functions are for a cloud version
that needs a Wi-Fi controller; nothing in the Bluetooth build uses them.

## Layout

- `src/lib/` pure logic: `formulas.ts` (all report formulas), `format.ts` (units, dose-log text), `display.ts`
- `src/data/` types, the `DataSource` interface, mock simulator and store
- `src/hooks/` live-data hooks used by screens
- `src/app/` routes (Expo Router): tabs Home, Trends, Alerts, Dose log; stack Supply, Add test, Calibration, Setup
- `src/components/` Gauge, RangeBar, TankCard, DoseRow, AlertCard, Card, Pill
- `firmware/ez_pool_final/` the controller sketch (Uno + HM-10); `firmware/test/` runs it against simulated hardware
- `firestore.rules` and `test/rules/` security rules and their emulator tests
- `functions/` Cloud Functions: `src/engine/alerts.ts` holds every alert rule as pure, tested functions; `index.ts`
  wires them to Firestore triggers. Functions only observe and notify; none can cause a dose.

## Device interface

`docs/firmware-interface.md` is the contract with the controller firmware over Bluetooth: commands, the manual dose
and chlorine calibration checks, and what the app keeps. `docs/cloud-interface.md` is the Firestore contract for the
cloud version.

## Bluetooth build (Uno + HM-10, `firmware/ez_pool_final`)

`EXPO_PUBLIC_DATA_SOURCE=ble` talks to the controller directly over an HM-10 BLE module, with no Wi-Fi or cloud. The
protocol (one text line per message, 9600 baud) is in the comment at the top of the sketch and in
`docs/firmware-interface.md`.

- `src/net/firmwareProtocol.ts` parses lines and builds commands; `firmwareClient.ts` sends one command at a time and
  waits for the firmware's answer; `firmwareStore.ts` keeps the last 24 h on the phone; `bleLink.ts` is the HM-10
  transport (react-native-ble-plx, service FFE0 / characteristic FFE1); `bleController.ts` wires them together,
  saves to the phone and reconnects.
- `src/data/bleSource.ts` maps all of it onto the normal `DataSource`, so every screen works unchanged.
  `src/net/bleLocal.ts` is the `LocalDevice`: manual dose (MDOSE, checked by the Uno), pH calibration (CAL7 / CAL4),
  chlorine calibration from a test kit (CALCL) and pump priming. They only work while connected over Bluetooth.
- Needs a development build (BLE is native code): `npx eas-cli@latest build --profile development-ble --platform ios`
  (or `android`), or locally `EXPO_PUBLIC_DATA_SOURCE=ble npx expo run:ios --device`. Then run `npm run start:ble`
  (the dev build loads its JavaScript from this server, so the variable must be set here too) and open the dev build.
  It does not run in Expo Go.
- On a laptop: `npm run web:ble` runs the web app against the real controller through Chrome / Edge Web Bluetooth
  (`src/net/bleLink.web.ts`). Step by step for teammates: `docs/run-on-laptop.md`.
- Upload the sketch with the Arduino IDE (open `firmware/ez_pool_final/ez_pool_final.ino`, board Arduino Uno) or
  `arduino-cli upload -p <port> --fqbn arduino:avr:uno firmware/ez_pool_final` after `npm run build:firmware`.
  Unplug the HM-10's TXD wire first; it shares the Uno's USB serial pins. The sketch keeps the settings and pH
  calibration saved by the previous version.
- Limits of this firmware: no flow sensor and no tanks or level sensors (the app shows no supply estimates), and history only
  covers time the phone was connected.

## Hard rules (Build Plan Section 2)

No remote dose commands, no pull-to-refresh, no pool location in Firestore or the app. `src/constraints.test.ts` fails the
build if any of these appear.
