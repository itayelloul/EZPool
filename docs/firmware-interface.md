# EZ Pool firmware interface (Bluetooth)

The contract between the app and the controller: an Arduino Uno running `firmware/ez_pool_final/ez_pool_final.ino`,
talking to the phone through an HM-10 Bluetooth LE module. There is no Wi-Fi and no cloud. The full message list is
the comment at the top of the sketch; this page explains how the app uses it.

Ground rules (Build Plan Section 2):

- The controller makes every dosing decision and enforces every safety rule. The app shows what it did and why.
- Manual doses and calibration only work while the phone is connected over Bluetooth, so the owner has to be within
  about 10 m of the controller. Nothing can dose remotely.
- Dosing never depends on the app. The Uno keeps reading and dosing with the phone away.
- No location exists anywhere.

## 1. Link

- HM-10 service `FFE0`, characteristic `FFE1` (notify, and write with or without response). 9600 baud on the Uno side.
- One text message per line. The Uno ends lines with `\r\n`; the app ends commands with `\n`. The app writes in
  20-byte chunks and joins notifications into lines (`src/net/firmwareProtocol.ts`, `LineBuffer`).
- The app finds the module by name (HMSoft, BT05, DSD, HM-10, JDY, MLT, EZ Pool) or by the `FFE0` service, remembers
  it, and reconnects on its own (`src/net/bleLink.ts`, `src/net/bleController.ts`).
- Bluetooth bytes can be lost while the Uno polls the chlorine sensor, so the app ignores any malformed line and resends
  commands that are safe to repeat (table below).

## 2. Commands

| command | reply | app | resent if no reply? |
|---|---|---|---|
| `GET` | `CFG,...` or `ERR,GET,NO_SETTINGS` | on every connect | yes |
| `SET,<gal>,<cl%>,<acid%>,<clMin>,<clMax>,<phMin>,<phMax>` | `OK,SET,...` or `ERR,SET,<reason>` | Setup → Save | yes (firmware asks for it) |
| `STOP` / `START` | `OK,STOP` / `OK,START` | Pause dosing; Resume (also clears lockouts) | yes |
| `MDOSE,<CL\|ACID>,<mL>` | `MDOSE,<chem>,<mL>,<sec>` or `ERR,MDOSE,<reason>` | Setup → Manual dose | **no**: a lost reply does not mean the dose did not run |
| `PRIME,<CL\|ACID>,<sec>` | `PRIME,<chem>,<mL>,<sec>` or `ERR,PRIME,<reason>` | Setup → Prime a pump | no |
| `CAL7` / `CAL4` | `CAL,OK,<7\|4>,<mV>`, maybe after `CAL,WARN,...`, or `ERR,CAL,<reason>` | Calibration → pH | no |
| `CALCL,<ppm>` | `CALCL,OK,<offset>` or `ERR,CALCL,<reason>` | Add test → Calibrate sensor (chlorine) | yes (same answer twice) |
| `CLRESET` | `CALCL,RESET` | Calibration → Remove correction | yes |

`PHRESET`, `ATC1`/`ATC0` and `PING` exist in the firmware but the app does not use them yet.

## 3. Manual dose (MDOSE)

The Uno runs the same checks as an automatic dose and refuses with the first that fails:

| reason | meaning |
|---|---|
| `NO_SETTINGS` | the app has not sent pool settings |
| `PAUSED` | dosing is paused |
| `LOCKED_OUT` | that pump stopped after 5 doses that did not fix the reading; START clears it |
| `PUMP_BUSY` | a pump is running |
| `MIXING` | a pump (any kind, including a prime) finished less than `MIX_WAIT_MS` (60 s in the demo) ago |
| `CL_SENSOR` / `PH_SENSOR` | no valid reading for that chemical |
| `CL_TOO_HIGH` | chlorine + the dose's rise would pass 10 ppm |
| `PH_TOO_LOW` | pH − the dose's drop would fall below the bottom of the pH range |
| `ML_RANGE` | outside 0.5–250 mL |

A manual dose does not count toward the 5-dose lockout, and automatic dosing waits for two new out-of-range readings
after it. The app previews the checks it can see (`previewBleManualDose` in `src/lib/manualDose.ts`) to grey out the
button and explain why, but the Uno's answer is final.

## 4. Chlorine calibration (CALCL)

The SEN0712 is calibrated at the factory. To correct drift, the owner tests the water with a DPD kit or photometer and
adds the result in the app. The Uno stores `offset = result − raw sensor reading` in EEPROM and adds it to every
chlorine reading, including the ones it doses from. It refuses a result outside 0–10 ppm (`TEST_RANGE`), when the
sensor has no reading (`CL_SENSOR`), or when the correction would be over 2 ppm (`TOO_FAR`: clean or replace the
sensor). Corrected readings never go below 0.

The offset is kept in the Uno rather than written to the sensor's own registers (1010H–1013H), because DFRobot does not
document how those combine or whether they survive a power cut.

The app only allows a test taken "just now", because the Uno corrects against its current reading. The Uno does not
report the offset, so the app shows the last one this phone set.

## 5. pH calibration (CAL7 / CAL4)

The app pauses dosing (`STOP`), asks the owner to rinse the probe and place it in each buffer, and sends `CAL7` then
`CAL4`. Each point is saved on the Uno as soon as it is captured. Save or Cancel sends `START`, unless dosing was already
paused. Temperature compensation (`ATC`) is on by default and uses the DS18B20.

## 6. What the app keeps

The Uno sends `DATA` every 15 s and `DOSE` / `MDOSE` / `PRIME` / `ALERT` / `CLEAR` as they happen, but stores no
history. The app keeps the last 24 h it received, plus the owner's tests, refill dates and alert history, on the phone.
Time away from the controller has no data.

## 7. Testing

- `npm run test:firmware` compiles the real sketch for this computer against simulated sensors, pumps, EEPROM and
  Bluetooth (`firmware/test/`), and checks MDOSE, CALCL, the EEPROM upgrade and automatic dosing.
- `npm run build:firmware` compiles it for the Uno (needs `arduino-cli` with the `arduino:avr` core and the OneWire and
  DallasTemperature libraries).
- `npm test` covers the app side against a fake controller (`src/net/fakeFirmware.ts`).
