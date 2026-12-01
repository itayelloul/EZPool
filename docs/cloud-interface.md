# EZ Pool cloud interface (not used by the Bluetooth build)

What the Firestore data source and Cloud Functions expect from a controller with Wi-Fi (Uno + ESP8266) that writes to
Firestore. The controller the team built talks only over Bluetooth (see `firmware-interface.md`), so none of this runs
today; it is kept for the cloud version of the app (`EXPO_PUBLIC_DATA_SOURCE=firebase`, `functions/`, `firestore.rules`).
Field names match `src/data/types.ts`.

Ground rules (Build Plan Section 2):

- The device makes every dosing decision and enforces every safety rule. Nothing from the cloud can make it dose.
- Manual doses and calibration reach the device only while the phone is connected to it over Bluetooth, never through
  Firestore.
- The pool location never goes to Firestore.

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

Fields: `poolGal`, `surface`, `fcTargetPpm`, `phTargetLow`, `phTargetHigh`, `dailyChlorineLimitMl`, `pausedDosing`,
`pumpGpm` (optional; use `poolGal / 480` if absent), `capacityGal`. `pausedDosing` can change from anywhere, so the
device should act on it within one check.

## 3. Open questions

1. Confirm the 15 min heartbeat during pump-off, and the 30 min (delayed) and 60 min (offline) thresholds.
2. Can the device tell a scheduled pump stop from a failure? If it can, add `status.flowStopScheduled: bool` so the
   flow-loss alert fires only for unexpected stops. Today it's a warning that quiet hours can hold.
3. Forecast thresholds and adjustment sizes for `preemptive_*` (not in the report; the app shows only `forecastNote`).
