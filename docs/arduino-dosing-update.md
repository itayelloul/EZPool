# Update: dosing math moves to the Arduino

Branch: `itay`. Contract details: `docs/firmware-interface.md`.

## What changed in the design

The Arduino now does all the dosing calculations and applies its own sensor calibration. The app has three jobs:

1. **Send the owner's pool specs to the Arduino** so it can calculate doses.
2. **Send manual test results to the Arduino** when the owner recalibrates. The Arduino adjusts its readings to
   match the test.
3. **Receive dosing and sensor data from the Arduino** and show it in graphs and metrics.

The only calculation the app makes, other than display metrics, is **deciding when recalibration is needed**.

| | Arduino | App and Cloud Functions |
|---|---|---|
| Pool specs | Stores them in EEPROM and doses from them | Owner enters them in Setup and the app sends them |
| Dose size, mixing, pending chlorine, safety checks, bin strength | Computes all of it | Shows what the device reports |
| Manual dose | Runs every safety check and decides | Sends the request on the home network and shows the answer |
| Sensor calibration (pH buffers, matching an owner test) | Judges the buffers, computes slope and offset, stores them | Guides the owner and sends the raw inputs |
| Is recalibration needed? | Not involved | Decides from owner tests, calibration age, probe slope and probe age |
| Display metrics (days of supply, time in range, trends, alerts) | Not involved | Computes them from what the device reports |

## 1. Pool specs: app to Arduino

- Setup collects the same inputs as before, with no new fields: pool volume, surface, pump flow (optional), FC
  target, pH band, daily chlorine limit, chlorine tank size and pause dosing. They go to the device through
  `devices/{id}.settings` in Firestore.
- **New: delivery confirmation.** Every save increments `settings.rev`. After the Arduino stores the settings in
  EEPROM, it writes `status.settingsRevApplied = settings.rev`. Setup shows "Sent, waiting for the device" until the two
  match, then "Applied on the device". Until then the device keeps dosing from its previous settings.
- A device with no stored settings yet should report `dosingState: "blocked"`.
- The Setup pump-flow hint no longer calculates a default. It says the device will estimate it.
- The Firestore rules accept `settings.rev` (an integer ≥ 0). Only the device can write `status`.

## 2. Recalibration from a manual test: app to Arduino

- On Add Test, the owner enters a test-kit result. The app compares it with the logged sensor reading and runs the
  recalibration check (section 4).
- If the owner turns on "Calibrate sensor to this result" (it turns on by itself when recalibration is needed), the
  app sends the raw test over the home network:

  `POST /api/cal/match-test { kind: "fc" | "ph", test, testTs, sensorAtTest, method }`

- The Arduino compares `test` with its own reading nearest `testTs`, adjusts its correction to match, and sets
  `status.lastCalibrationFc` or `lastCalibrationPh`. It replies `{ accepted, readingAfter }` or refuses with
  `no_reading` or `test_out_of_range`.
- This replaces the old `/api/cal/fc` endpoint and the pH `onepoint` step. The app no longer computes offsets.
- When the owner calibrates to a test, the Cloud Function closes any open drift alert for that sensor.

## 3. Dosing and sensor data: Arduino to app

Readings, doses and status still come up through Firestore. New fields, so the app can show values it used to
calculate itself:

| Field | Where | Meaning |
|---|---|---|
| `expectedFcRisePpm` | each chlorine `done` dose | FC rise the device expects once the dose mixes. The overnight algae alert credits it instead of calculating it |
| `binStrengthPct` | `status` | Device's estimate of chlorine bin strength, shown on Supply |
| `phSlopePct` | `status` and the pH `save` reply | pH electrode slope from the last two-buffer calibration, % of ideal |
| `settingsRevApplied` | `status` | Settings confirmation (section 1) |
| `phCalState` | `GET /api/status` | During a buffer step, the device's own judgement: `ready`, `buffer_mismatch` or `not_stable` |

Calibration screen changes:

- The live pH comes from the device. The app no longer converts millivolts to pH.
- The "Capture" button follows `phCalState`.
- After saving, the app shows probe health from the `slopePct` the device returns.

Manual dose is now a plain request:

- The owner types a whole number of mL and taps Dose. The device runs every safety check and replies.
- The app no longer previews the ppm rise or blocks doses with its own math.
- It still shows a heads-up when there is no flow or dosing is paused.

## 4. The one app calculation: is recalibration needed?

The new module `src/lib/recalibration.ts` returns `ok`, `retest`, `recalibrate` or `replace`, with the reasons:

| Trigger | Result | Source |
|---|---|---|
| Owner test differs from the sensor by > 0.5 ppm FC or > 0.1 pH | Retest | Table B-3 |
| A second miss within 7 days | Recalibrate | Section 6.10 (escalation PROPOSED) |
| pH never calibrated, or last calibrated > 30 days ago | Recalibrate | SEN0169-V2 datasheet |
| pH slope < 85% of ideal | Replace probe | Section 6.11 (threshold PROPOSED) |
| pH probe older than 6 months | Replace probe | Table B-3 |

- Tests taken before the sensor's last calibration don't count, and a newest test that agrees with the sensor
  clears earlier misses.
- The chlorine sensor is factory calibrated, so only drift applies to it.
- Used by Home (a card appears only when a sensor needs calibrating or replacing), Add Test and Calibration.
- The drift alert Cloud Function uses a synced copy of the same module, so alerts and the app never disagree.

## 5. Where the dosing math went

- All dose and calibration formulas moved from `src/lib/formulas.ts` to `src/data/mock/firmwareModel.ts`, along with
  the tests that reproduce the report's numbers (303 mL, the Figure D-5 simulation, pH library defaults, and so on).
- Only the mock device uses it. It is also the tested reference for porting the math to the Arduino.
- `src/constraints.test.ts` now fails the build if app screens, hooks or Cloud Functions import it.
- The mock device (`src/data/mock/`, `src/net/mockLocal.ts`) now behaves like the Arduino in the new design. It
  confirms settings after 1.5 s, reports bin strength and slope, judges the pH buffers and matches owner tests.
- Removed: `src/lib/manualDose.ts` (dose preview) and `src/lib/calibration.ts` (folded into `recalibration.ts`).

## Open questions for the firmware owner

1. **Matching a test:** how does the device correct the SEN0712 (offset only, or `m·raw + o`)? What is the largest
   difference it will correct this way? The mock refuses over 3 ppm FC or 0.5 pH.
2. **Settings confirmation:** how soon after a settings write does the device update `status.settingsRevApplied`?
3. Do the SEN0712 registers survive a power cycle? Suggestion: re-write them from EEPROM at boot.
4. The rest are unchanged in `docs/firmware-interface.md` section 4: heartbeat, scheduled pump stops, pairing secret,
   NTP accuracy, forecast thresholds, pH temperature compensation.

## Tests

- 144 app tests pass, including new tests for the recalibration rules, settings confirmation, matching a test, and the
  Home calibration card.
- 8 Firestore rules tests pass, including a new one for `settings.rev`.
- 5 Cloud Functions emulator tests pass.
- Typecheck is clean.
