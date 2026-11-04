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
```

Builds (needs an Expo account: `npx eas-cli@latest login`): `npx eas-cli@latest build --profile development` for a dev
client, `--profile preview` for TestFlight / Android internal testing. Both use mock data until Firebase is wired up.

End-to-end flows for the usability tasks live in `.maestro/` (run `maestro test .maestro` against a dev build).

Data comes from a deterministic mock device by default (`EXPO_PUBLIC_DATA_SOURCE=mock`). The Firestore source is wired up
in Phase 5 once the Firebase project exists.

## Layout

- `src/lib/` pure logic: `formulas.ts` (all report formulas), `format.ts` (units, dose-log text), `display.ts`
- `src/data/` types, the `DataSource` interface, mock simulator and store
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

No remote dose commands, no pull-to-refresh, no pool location in Firestore or the app. `src/constraints.test.ts` fails the
build if any of these appear.
