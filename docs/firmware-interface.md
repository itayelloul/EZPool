# EZ Pool firmware interface (draft for review)

What the app and Cloud Functions expect from the controller (Uno + ESP8266). Everything marked **PROPOSED** needs the
firmware owner's agreement before the Nov 16–19 integrated test. Field names match `src/data/types.ts`.

Ground rules (Build Plan Section 2):

- The device makes every dosing decision, does all the dosing math, and enforces every safety rule. Nothing from the
  cloud can make it dose.
- The device applies its own sensor calibration. The app sends the owner's raw test results and buffer steps; the
  device works out and stores the correction.
- Manual doses, calibration and the weather location reach the device only over the home LAN API (Section 3 below).
- The pool location never goes to Firestore.

## 0. Who computes what

| | Device (Arduino + ESP8266) | App and Cloud Functions |
|---|---|---|
| Pool specs | Stores them in EEPROM and doses from them | Owner enters them in Setup; sent in `settings` (2.4) |
| Dose size, mixing and pending chlorine, safety gates, bin strength | Computes all of it | Displays what the device reports |
| Manual dose | Runs every safety check and decides | Sends the request on the LAN and shows the answer |
| Sensor calibration (pH buffers, matching an owner test) | Judges the buffers, computes slope and offset, stores them | Guides the owner and sends the raw inputs (3.2) |
| Is recalibration needed? | Not involved | Decides from owner tests, calibration age, probe slope and age (`src/lib/recalibration.ts`) |
| Display metrics (days of supply, time in range, trends, alerts) | Not involved | Computes them from what the device reports |

`src/data/mock/firmwareModel.ts` is the reference implementation of the device-side math, with tests that reproduce the
report's numbers. It is the spec to port to C++; the app itself never imports it.

## 1. Identity

At pairing, the device gets its own Firebase Auth account with a custom claim `deviceId`. The security rules let that
account write `devices/{deviceId}.status` and `fwVersion`, create `readings` and `doses`, update a dose's
`fcAfter` and `phAfter`, and read `settings`. It can write nothing else.

## 2. Firestore writes

All times are Firestore Timestamps (UTC). If the Firestore SDK is too heavy for the ESP8266, use the REST API with a
batched write.

### 2.1 Reading: `devices/{id}/readings/{sampleTsMillis}`, every 15 min while flow is detected

| field | type | notes |
|---|---|---|
| `sampleTs` | Timestamp | when the sensors were read |
| `fc` | number | ppm, 2 decimals |
| `ph` | number | 2 decimals |
| `tempF` | number | °F, 1 decimal |
| `flowOk` | bool | always true for a valid reading |
| `fcRaw` | number, optional | SEN0712 value before slope/offset |
| `phV` | number, optional | probe mV at the ADC |

No other keys are allowed (the rules reject them). `onReading` adds `receivedTs`.

### 2.2 Heartbeat: `devices/{id}.status`, every 15 min, **even when the pump is off** (PROPOSED)

The app marks updates as "delayed" after 30 min without a heartbeat and the device as "offline" after 60 min. Without a
heartbeat during the normal overnight pump-off, the device would look like it's down every night.

| field | type |
|---|---|
| `lastSeen` | Timestamp |
| `flowOk` | bool |
| `rssi` | number (dBm) |
| `lanIp` | string, for the LAN API |
| `dosingState` | `running`, `paused` or `blocked` |
| `chlorineLow`, `acidLow` | bool, the low-limit switches |
| `fcSensorOk`, `phSensorOk` | bool |
| `binTempF` | number, optional |
| `lastCalibrationPh`, `lastCalibrationFc` | Timestamp, optional |
| `forecastNote` | string, optional: plain-English reason for a forecast adjustment, shown on Home |
| `settingsRevApplied` | number: the `settings.rev` last stored in EEPROM (2.4). Required |
| `binStrengthPct` | number, optional: the device's estimate of chlorine bin strength, %, shown on Supply |
| `phSlopePct` | number, optional: pH electrode slope from the last two-buffer calibration, % of ideal. The app asks for a new probe below 85% |

When a low switch trips, the server sets the supply estimate to the reserve. The device needs to do nothing extra.

### 2.3 Dose decision: `devices/{id}/doses/{auto id}`, every dose and every skipped dose

| field | type | notes |
|---|---|---|
| `ts` | Timestamp | |
| `chem` | `chlorine` or `acid` | |
| `ml` | number | volume pumped, 1 mL; 0 for a skip |
| `status` | `done` or `skipped` | |
| `reason` | reason code | list below |
| `fcBefore`, `phBefore` | number | the reading the decision used |
| `pendingPpm` | number, optional | chlorine still mixing (Section 6.4), for `below_target_pending_considered` and `skipped_pending_dose_covers` |
| `expectedFcRisePpm` | number | chlorine `done` doses: the FC rise the device expects once mixed. The overnight algae check credits it; without it, a night-time dose looks like chlorine loss |
| `gapMin` | number, optional | minutes since the other chemical, for `skipped_30min_gap` |
| `forecastNote` | string, optional | for `preemptive_*` |
| `manual` | bool | true only for a LAN manual dose |
| `fcAfter`, `phAfter` | number | written about 30 min later by updating the same document |

Reason codes: `below_target`, `below_target_pending_considered`, `preemptive_rain`, `preemptive_heat`, `preemptive_uv`,
`ph_high_correction`, `manual_owner`, `skipped_no_flow`, `skipped_30min_gap`, `skipped_would_exceed_fc_10`,
`skipped_ph_out_of_band`, `skipped_daily_limit`, `skipped_paused`, `skipped_pending_dose_covers`,
`skipped_sensor_fault`, `skipped_tank_empty`.

Please throttle repeated skips. The mock writes at most one skip row per reason every 3 h; otherwise every 15 min check
adds a row.

### 2.4 Settings: listen to `devices/{id}.settings`, store in EEPROM

These are the owner's pool specs, and everything the device needs from the owner to compute doses. Fields: `poolGal`,
`surface`, `fcTargetPpm`, `phTargetLow`, `phTargetHigh`, `dailyChlorineLimitMl`, `pausedDosing`, `pumpGpm` (optional;
the device estimates it, e.g. `poolGal / 480`, if absent), `capacityGal`, `rev`, `updatedAt`. `pausedDosing` can change
from anywhere, so the device should act on it within one check.

**Acknowledgement.** Every owner save increments `settings.rev`. After storing the new settings in EEPROM, the device
writes `status.settingsRevApplied = settings.rev`. Until the two match, Setup shows "Sent, waiting for the device" and
the device keeps dosing from its previous settings. A device with no stored settings yet should report
`dosingState: "blocked"`.

## 3. LAN API (ESP8266 HTTP server), PROPOSED

### 3.1 Request signing

Every request carries two headers:

- `X-EZ-Ts`: Unix time in ms
- `X-EZ-Sig`: lowercase hex of `HMAC-SHA256(secret, canonical)`

The canonical string is `"<X-EZ-Ts>\n<METHOD> <path>\n<raw body>"`, with an empty body for GET. The secret is
per-device and set at pairing. Including method and path stops a captured signature from being replayed against a
different endpoint; this is an addition to Section 4.4's "timestamp + body".

The device rejects a request with **401** if:

- the signature is wrong,
- `X-EZ-Ts` is more than 30 s from its NTP clock, or
- `X-EZ-Ts` is less than or equal to the last accepted timestamp (replay).

Every POST reply is JSON:
`{ "accepted": bool, "reasons": [string], "message"?: string, ...step data }`. Refusal reasons use the dose reason
codes where they fit (`skipped_no_flow`, `skipped_paused`, `skipped_30min_gap`, `skipped_would_exceed_fc_10`,
`skipped_daily_limit`, `skipped_tank_empty`, `skipped_sensor_fault`). Calibration adds `buffer_mismatch`,
`not_stable`, `wrong_step`, `calibration_incomplete`, `no_reading` (no reading near the test time) and
`test_out_of_range` (a test too far from the sensor to correct by matching; needs a real calibration).

### 3.2 Endpoints

| endpoint | body | reply |
|---|---|---|
| `GET /api/status` | none | `{ fc, ph, phMv, tempF, flowOk, dosingState, phCalStep, phCalState }`, answered within 1.5 s (the app's home-network check). `fc` and `ph` are the device's calibrated readings; during a buffer step `ph` is the pH it reads in the buffer. `phCalState` is the device's own judgement during a buffer step: `ready` (voltage in the buffer's window and stable), `buffer_mismatch` or `not_stable`; `null` otherwise |
| `POST /api/dose` | `{ chem, ml }` | Re-checks flow, pause, 30 min gap, 10 ppm limit (with pending chlorine), daily cap and pH band, then doses and writes a `doses` row with `manual: true`, `reason: manual_owner`. The app does no dose math; it shows the reply |
| `POST /api/cal/ph` | `{ step: "enter" }` | Starts calibration and pauses dosing until `save` or `cancel` |
| | `{ step: "buffer7" }`, then `{ step: "buffer7", capture: true }` | The first call says the probe is in buffer 7. The capture call returns `{ v7 }` only if `phCalState` is `ready` (1322–1678 mV, under 5 mV over 10 s); otherwise it refuses with `buffer_mismatch` or `not_stable` |
| | `{ step: "buffer4" }`, then `{ step: "buffer4", capture: true }` | Same, 1854–2210 mV, returns `{ v4 }` |
| | `{ step: "save" }` | Stores the slope and intercept (DFRobot_PH), sets `status.lastCalibrationPh` and `status.phSlopePct`, and returns `{ v7, v4, slopePct }` |
| | `{ step: "cancel" }` | Discards and resumes dosing. The app also sends this when the owner leaves the screen mid-wizard |
| `POST /api/cal/match-test` | `{ kind: "fc" \| "ph", test, testTs, sensorAtTest, method }` | Recalibrate to an owner's manual test (Add Test, "Calibrate sensor to this result"). `test` is the kit result as measured; `testTs` is when the sample was taken (Unix ms); `sensorAtTest` is the logged reading the app compared with (for the device's sanity check, may be null). The device compares `test` with its own reading nearest `testTs`, adjusts its correction so its readings match (FC: SEN0712 offset registers 1010H–1013H; pH: offset on the DFRobot_PH result), sets `status.lastCalibrationFc` or `lastCalibrationPh`, and returns `{ readingAfter }`. Refuse with `no_reading` or `test_out_of_range` |
| `POST /api/location` | `{ lat, lon }` | Stored on the device only, for its own forecast lookups. Never forwarded |

## 4. Open questions for the firmware owner

1. Confirm the 15 min heartbeat during pump-off, and the 30 min (delayed) and 60 min (offline) thresholds.
2. Can the device tell a scheduled pump stop from a failure? If it can, add `status.flowStopScheduled: bool` so the
   flow-loss alert fires only for unexpected stops. Today it's a warning that quiet hours can hold.
3. Matching an owner test is the device's job now: how it corrects the SEN0712 (offset only, or `m·raw + o`), the
   largest difference it will correct by matching (the mock refuses over 3 ppm FC or 0.5 pH), and whether the
   registers survive a power cycle (suggestion: re-write them from EEPROM at boot).
4. How the per-device secret gets onto the device and the phone at pairing. For the demo it can be a constant plus
   `EXPO_PUBLIC_DEV_DEVICE_SECRET` in a dev build.
5. Does the ESP8266 keep NTP time well enough for the 30 s signature window?
6. Forecast thresholds and adjustment sizes for `preemptive_*` (not in the report; the app shows only `forecastNote`).
7. pH temperature compensation: in or out? Report Section 3.4 and FR7 still say it exists.
8. How long after a settings write does the device acknowledge it in `status.settingsRevApplied`? The app shows
   "waiting for the device" until then.
