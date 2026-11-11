# EZPool
CreateX EZPool App Repo

React Native (Expo SDK 58, Expo Router) app for the EZ Pool doser. Build plan: `EZPool_App_Build_Plan.md` (Team 9 Report 2).
The device (Arduino) makes every dosing decision, does all the dosing math and applies its own sensor calibration. The app
sends it the owner's pool specs and manual test results, shows what it is doing and why, and decides when a sensor needs
recalibrating.

## Run

```sh
npm install
npm start            # press w for web, or open in a development build
npm test             # formulas, mock data, screens, constraint guards
npm run typecheck
npm run test:rules       # Firestore rules against the emulator (needs Java 21: brew install openjdk@21)
npm run test:functions   # Cloud Functions end to end in the Functions + Firestore emulators
npm run sync-shared      # after editing src/lib/formulas.ts, recalibration.ts, rollups.ts or src/data/types.ts (copies them into functions/)
```

Builds (needs an Expo account: `npx eas-cli@latest login`): `npx eas-cli@latest build --profile development` for a dev
client, `--profile preview` for TestFlight / Android internal testing. Both use mock data until Firebase is wired up.

End-to-end flows for the usability tasks live in `.maestro/` (run `maestro test .maestro` against a dev build).

Data comes from a deterministic mock device by default (`EXPO_PUBLIC_DATA_SOURCE=mock`). The Firestore source is wired up
in Phase 5 once the Firebase project exists.

## Layout

- `src/lib/` pure logic: `formulas.ts` (units, constants, display metrics), `recalibration.ts` (when a sensor needs
  recalibrating or replacing), `format.ts` (units, dose-log text), `display.ts`
- `src/data/` types, the `DataSource` interface, mock simulator and store. `src/data/mock/firmwareModel.ts` is the
  reference model of the device's dosing and calibration math, used only by the mock device and as the spec for the
  firmware port
- `src/hooks/` live-data hooks used by screens
- `src/app/` routes (Expo Router): tabs Home, Trends, Alerts, Dose log; stack Supply, Add test, Calibration, Setup
- `src/components/` Gauge, RangeBar, TankCard, DoseRow, AlertCard, Card, Pill
- `firestore.rules` and `test/rules/` security rules and their emulator tests
- `functions/` Cloud Functions: `src/engine/alerts.ts` holds every alert rule as pure, tested functions; `index.ts`
  wires them to Firestore triggers. Functions only observe and notify; none can cause a dose.

## Device interface

`docs/firmware-interface.md` is the contract with the controller firmware: Firestore payloads, the 15 minute heartbeat,
reason codes, and the signed home-network API used for manual doses, calibration and the weather location.

## Hard rules (Build Plan Section 2)

No remote dose commands, no pull-to-refresh, no pool location in Firestore or the app, and no dosing or calibration math
in the app or Cloud Functions. `src/constraints.test.ts` fails the build if any of these appear.
