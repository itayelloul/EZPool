/*
  EZ Pool - Final controller firmware
  Board: Arduino Uno (DFRduino UNO R3)

  What it does
    1. Holds the pool settings sent by the EZ Pool app (pool size, chlorine %,
       acid %, chlorine target range, pH target range). They are saved in
       EEPROM, so they survive a reset or power cut until the app sends new ones.
    2. Every 15 s reads free chlorine (ppm), pH and water temperature (deg F)
       and sends them to the app.
    3. If pH is above its range, or chlorine is below its range, on
       CONFIRM_READINGS readings in a row, calculates the dose needed to bring
       the reading back to the middle of the range.
    4. Runs that chemical's pump for the matching time (200 mL/min pumps).
    5. Tells the app the chemical, volume and run time every time a pump runs.

  Safety rules
    - Only one pump runs at a time. pH (acid) is corrected before chlorine.
    - After any pump run, no new dose for MIX_WAIT_MS so the water can mix.
    - Each dose is capped at MAX_DOSE_ML.
    - If a chemical is dosed MAX_DOSES_IN_A_ROW times without the reading
      getting back into range, that pump is locked out and the app is alerted.
      START or a new SET from the app clears the lockout.
    - No dosing until the app has sent settings, and never on a bad reading.
    - The firmware can only lower pH and raise chlorine. A low pH or high
      chlorine reading is reported to the app as an alert.
    - A manual dose from the app (MDOSE) gets the same checks as an automatic
      one (settings, pause, lockout, one pump, mixing wait, size cap, a good
      reading) and is refused if it would push chlorine above
      MAX_MANUAL_CL_PPM or pH below the bottom of its range.
    - PRIME skips those checks. It is only for filling an empty tube.

  Chlorine calibration
    The SEN0712 is factory calibrated. If it drifts, CALCL,<ppm> with a fresh
    test kit result stores an offset (in EEPROM) that is added to every
    chlorine reading. CLRESET removes it.

  Wiring
    HM-10 Bluetooth    TXD -> D0 (RX), RXD -> D1 (TX), VCC -> 5V, GND -> GND
    Temperature        DS18B20 signal -> D6, VCC -> 5V, GND -> GND
    pH                 SEN0169-V2 A -> A0, + -> 5V, - -> GND
    Chlorine           SEN0712 via RS485 board: board TXD -> D12, RXD -> D11
    Chlorine pump      DROK driver ENA -> D9 (PWM), IN1 -> D8, IN2 -> D7
    Acid pump          DROK driver ENB -> D10 (PWM), IN3 -> D5, IN4 -> D4
    Status LED         onboard D13, lit while a pump runs

  Uploading
    The HM-10 shares D0/D1 with USB. Unplug the HM-10 TXD -> D0 wire (or its
    VCC) while uploading, plug it back in, then press RESET. The Serial Monitor
    can't be used while the HM-10 is connected; all messages go to the app.

  Libraries: OneWire, DallasTemperature (SoftwareSerial and EEPROM ship with the IDE)

  ---------------------------------------------------------------------------
  Bluetooth messages (9600 baud, one message per line, end each with "\n")
  Commands are not case-sensitive. "NA" means that reading is not available.

  App -> Arduino
    SET,<gal>,<cl%>,<acid%>,<clMin>,<clMax>,<phMin>,<phMax>
                          e.g. SET,10,8.25,5,1,3,7.2,7.8
    GET                   send back the saved settings
    PING                  connection check
    STOP                  stop any running pump and pause automatic dosing
    START                 resume automatic dosing and clear pump lockouts
    PRIME,<ACID|CL>,<sec> run a pump by hand to fill its tube (max 30 s)
    MDOSE,<ACID|CL>,<mL>  manual dose, checked like an automatic one
    CAL7 / CAL4           probe in pH 7.00 / 4.00 buffer: save calibration point
    PHRESET               restore the default pH calibration
    ATC1 / ATC0           pH temperature compensation on / off
    CALCL,<ppm>           chlorine test kit result: correct the sensor to it
    CLRESET               remove the chlorine correction

  Arduino -> App
    READY                                   after power-up
    DATA,<cl ppm>,<pH>,<deg F>              every 15 s
    DOSE,<ACID|CL>,<mL>,<sec>               every time a pump starts a dose
    PRIME,<ACID|CL>,<mL>,<sec>              every time a pump starts a prime
    MDOSE,<ACID|CL>,<mL>,<sec>              every time a pump starts a manual dose
    CALCL,OK,<offset ppm> / CALCL,RESET     replies to CALCL / CLRESET
    CFG,<gal>,<cl%>,<acid%>,<clMin>,<clMax>,<phMin>,<phMax>   reply to GET
    OK,SET,<same 7 values>                  settings accepted and saved
    ERR,<what>,<reason>                     command rejected
    ALERT,<name> / CLEAR,<name>             a problem starts / ends
        names: NO_SETTINGS, PH_SENSOR, CL_SENSOR, TEMP_SENSOR,
               PH_LOW, CL_HIGH, ACID_LOCKOUT, CL_LOCKOUT
    OK,STOP / OK,START / PONG / CAL,...     replies to those commands

  The app should resend SET if it gets no OK,SET or ERR,SET within 2 s.
  It must NOT resend MDOSE: a lost reply does not mean the dose did not run.
  (Bluetooth bytes can occasionally be lost while the chlorine sensor is
  being polled, because SoftwareSerial briefly blocks interrupts.)
  Note: no message the Arduino sends starts with "AT", so the HM-10 never
  mistakes one for a command when no phone is connected.
  ---------------------------------------------------------------------------
*/

#include <OneWire.h>
#include <DallasTemperature.h>
#include <SoftwareSerial.h>
#include <EEPROM.h>
#include <math.h>

// ============================ Pins ============================
const uint8_t PIN_TEMP     = 6;
const uint8_t PIN_PH       = A0;
const uint8_t PIN_RS485_RX = 12;   // RS485 board TXD
const uint8_t PIN_RS485_TX = 11;   // RS485 board RXD
const uint8_t PIN_LED      = 13;

struct PumpPins {
  uint8_t en;      // PWM speed pin
  uint8_t inA;     // HIGH for forward
  uint8_t inB;     // LOW for forward
  bool reversed;   // set true if this pump runs backward
};
const uint8_t CL = 0, ACID = 1;                 // chemical index
const PumpPins PUMPS[2] = {
  { 9, 8, 7, false },                           // CL:   ENA, IN1, IN2
  { 10, 5, 4, false }                           // ACID: ENB, IN3, IN4
};

// ============================ Settings you can edit ============================
// Pumps
const float   PUMP_ML_PER_MIN = 200.0;          // measured flow at PUMP_PWM
const uint8_t PUMP_PWM        = 255;            // full speed

// Timing
const unsigned long READ_INTERVAL_MS = 15000UL; // sensor read period
const unsigned long MIX_WAIT_MS      = 60000UL; // wait after a pump run before the next dose
                                                // (demo: 60 s; a real pool: ~3600000 = 1 h)
const uint8_t CONFIRM_READINGS = 2;             // readings in a row out of range before dosing

// Dose limits
const float   MIN_DOSE_ML        = 0.5;         // smaller doses are rounded up (~0.15 s of pumping)
const float   MAX_DOSE_ML        = 250.0;       // larger doses are cut to this; the rest follows next cycle
const uint8_t MAX_DOSES_IN_A_ROW = 5;           // lockout if still out of range after this many
const float   MAX_PRIME_SEC      = 30.0;
const float   MAX_MANUAL_CL_PPM  = 10.0;        // a manual dose may not push chlorine above this

// Chlorine calibration: a correction bigger than this means the sensor needs
// cleaning or replacing, not an offset
const float   MAX_CL_OFFSET_PPM  = 2.0;

// Acid model (simple rule of thumb)
//   moles of acid = ACID_MOL_PER_PH_PER_KGAL x (pH drop) x (gallons / 1000)
//   1.0 comes from the team's buffer model: 403 mL of 31.45% muriatic
//   (10.0 mol/L) lowers 20,000 gal from pH 7.7 to 7.5 at TA 80, CYA 40.
//   Tap water in the demo usually has less alkalinity, so if the demo
//   overshoots, lower this number; if it undershoots, raise it.
const float ACID_MOL_PER_PH_PER_KGAL = 1.0;

// Acid type. The app only sends the strength (%).
//   Vinegar: acetic acid, % is grams per 100 mL (the "5% acidity" on the label)
//   Muriatic: hydrochloric acid, % by weight, density 1.16 g/mL
const bool  ACID_IS_VINEGAR = true;
const float ACID_MOLAR_MASS = ACID_IS_VINEGAR ? 60.05 : 36.46;   // g/mol
const float ACID_DENSITY    = ACID_IS_VINEGAR ? 1.00  : 1.16;    // g/mL

const float LITERS_PER_GAL = 3.78541;

// ============================ Sensors: constants ============================
// Chlorine sensor (DFRobot SEN0712, Modbus-RTU)
const uint8_t       CL_ADDR       = 0x01;
const long          CL_BAUD       = 4800;
const unsigned long CL_TIMEOUT_MS = 500;

const unsigned long TEMP_READ_MS  = 800;        // DS18B20 12-bit conversion needs 750 ms

// pH (SEN0169-V2)
const float ADC_REF_MV    = 5000.0;
const float PH_V7_DEFAULT = 1500.0;
const float PH_V4_DEFAULT = 2032.44;
const float PH7_WIN_LO = 1322, PH7_WIN_HI = 1678;
const float PH4_WIN_LO = 1854, PH4_WIN_HI = 2210;

// Bluetooth
const long          BLE_BAUD        = 9600;
const unsigned long LINE_TIMEOUT_MS = 500;      // end a message after this pause if no newline

// ============================ Saved settings (EEPROM) ============================
struct Config {
  uint16_t magic;
  // pH calibration
  float v7, v4, calT;
  uint8_t atc;
  // settings from the app
  uint8_t haveSettings;
  float poolGal, clPct, acidPct, clMin, clMax, phMin, phMax;
  // chlorine calibration, added to every reading
  float clOffset;
};
const uint16_t CFG_MAGIC = 0xE302;
Config cfg;

// Earlier layout of this sketch (before clOffset), so its settings carry over
struct ConfigV1 {
  uint16_t magic;
  float v7, v4, calT;
  uint8_t atc;
  uint8_t haveSettings;
  float poolGal, clPct, acidPct, clMin, clMax, phMin, phMax;
};
const uint16_t CFG_V1_MAGIC = 0xE301;

// Layout used by sensor_test.ino, so its pH calibration carries over
struct OldConfig {
  uint16_t magic;
  float v7, v4, calT;
  uint8_t atc;
  float flowK;
};
const uint16_t OLD_CFG_MAGIC = 0xE201;

// ============================ State ============================
// Temperature
OneWire oneWire(PIN_TEMP);
DallasTemperature ds(&oneWire);
DeviceAddress tAddr;
bool tFound = false, tRequested = false;
uint8_t tBadRun = 0;
float tempC = NAN;

// Chlorine
SoftwareSerial rs485(PIN_RS485_RX, PIN_RS485_TX);
uint8_t clBuf[8];
uint8_t clIdx = 0;
bool clWaiting = false;
unsigned long clSentAt = 0;
float clRaw = NAN;                              // as the sensor reports it
float clValue = NAN;                            // with the calibration offset
uint8_t clStatus = 5;                           // 0 ok, 1 timeout, 2 crc, 3 exception, 4 bad frame, 5 none yet

// pH
float phMv = NAN, phValue = NAN;

// Reading cycle
uint8_t readPhase = 0;
bool firstCycle = true;
unsigned long cycleStart = 0;

// Dosing
uint8_t outCount[2]   = {0, 0};                 // readings in a row out of range
uint8_t dosesInRow[2] = {0, 0};                 // doses since last in-range reading
bool    locked[2]     = {false, false};
bool    paused        = false;
bool    hasRun        = false;
unsigned long lastRunEndMs = 0;

enum RunKind : uint8_t { RUN_AUTO, RUN_PRIME, RUN_MANUAL };   // why a pump is running
int8_t  activePump = -1;
unsigned long pumpStartMs = 0, pumpRunMs = 0;

// Alerts
enum : uint8_t { AL_NO_SETTINGS, AL_PH_SENSOR, AL_CL_SENSOR, AL_TEMP_SENSOR,
                 AL_PH_LOW, AL_CL_HIGH, AL_ACID_LOCK, AL_CL_LOCK };
uint16_t alertState = 0;

// Bluetooth input
char line[72];
uint8_t lineLen = 0;
bool lineOverflow = false;
unsigned long lastCharMs = 0;

// ============================ Output helpers ============================
void printNum(float v, uint8_t dec) {
  if (isnan(v) || isinf(v)) Serial.print(F("NA"));
  else Serial.print(v, dec);
}

const __FlashStringHelper *chemName(uint8_t chem) {
  if (chem == ACID) return F("ACID");
  return F("CL");
}

const __FlashStringHelper *alertName(uint8_t a) {
  switch (a) {
    case AL_NO_SETTINGS: return F("NO_SETTINGS");
    case AL_PH_SENSOR:   return F("PH_SENSOR");
    case AL_CL_SENSOR:   return F("CL_SENSOR");
    case AL_TEMP_SENSOR: return F("TEMP_SENSOR");
    case AL_PH_LOW:      return F("PH_LOW");
    case AL_CL_HIGH:     return F("CL_HIGH");
    case AL_ACID_LOCK:   return F("ACID_LOCKOUT");
    default:             return F("CL_LOCKOUT");
  }
}

// Sends ALERT when a problem starts and CLEAR when it ends (never repeats)
void setAlert(uint8_t a, bool on) {
  uint16_t bit = (uint16_t)1 << a;
  bool was = alertState & bit;
  if (on == was) return;
  if (on) { alertState |= bit;  Serial.print(F("ALERT,")); }
  else    { alertState &= ~bit; Serial.print(F("CLEAR,")); }
  Serial.println(alertName(a));
}

void printSettingsValues() {
  printNum(cfg.poolGal, 1); Serial.print(',');
  printNum(cfg.clPct, 2);   Serial.print(',');
  printNum(cfg.acidPct, 2); Serial.print(',');
  printNum(cfg.clMin, 2);   Serial.print(',');
  printNum(cfg.clMax, 2);   Serial.print(',');
  printNum(cfg.phMin, 2);   Serial.print(',');
  printNum(cfg.phMax, 2);
  Serial.println();
}

// ============================ EEPROM ============================
void setDefaults() {
  cfg.magic = CFG_MAGIC;
  cfg.v7 = PH_V7_DEFAULT;
  cfg.v4 = PH_V4_DEFAULT;
  cfg.calT = 25.0;
  cfg.atc = 1;
  cfg.haveSettings = 0;
  cfg.poolGal = cfg.clPct = cfg.acidPct = NAN;
  cfg.clMin = cfg.clMax = cfg.phMin = cfg.phMax = NAN;
  cfg.clOffset = 0;
}

void saveConfig() { EEPROM.put(0, cfg); }

const __FlashStringHelper *checkSettings(float gal, float clPct, float acidPct,
                                         float clMin, float clMax, float phMin, float phMax) {
  if (!(gal >= 1 && gal <= 200000))                 return F("POOL_SIZE");
  if (!(clPct >= 0.5 && clPct <= 20))               return F("CL_PERCENT");
  if (!(acidPct >= 0.5 && acidPct <= 40))           return F("ACID_PERCENT");
  if (!(clMin >= 0 && clMax <= 10 && clMin < clMax)) return F("CL_RANGE");
  if (!(phMin >= 6 && phMax <= 9 && phMin < phMax)) return F("PH_RANGE");
  return NULL;
}

bool calValid(float v7, float v4) {
  return !isnan(v7) && !isnan(v4) && fabs(v4 - v7) >= 50;
}

// Drops saved settings or a chlorine offset that fail today's checks
void checkLoadedConfig() {
  bool changed = false;
  if (cfg.haveSettings &&
      checkSettings(cfg.poolGal, cfg.clPct, cfg.acidPct,
                    cfg.clMin, cfg.clMax, cfg.phMin, cfg.phMax) != NULL) {
    cfg.haveSettings = 0;
    changed = true;
  }
  if (!(fabs(cfg.clOffset) <= MAX_CL_OFFSET_PPM)) {   // also catches NAN
    cfg.clOffset = 0;
    changed = true;
  }
  if (changed) saveConfig();
}

void loadConfig() {
  EEPROM.get(0, cfg);
  if (cfg.magic == CFG_MAGIC && calValid(cfg.v7, cfg.v4)) {
    checkLoadedConfig();
    return;
  }
  // Earlier layout of this sketch: keep the calibration and settings.
  ConfigV1 v1;
  EEPROM.get(0, v1);
  if (v1.magic == CFG_V1_MAGIC && calValid(v1.v7, v1.v4)) {
    cfg.magic = CFG_MAGIC;
    cfg.v7 = v1.v7; cfg.v4 = v1.v4; cfg.calT = v1.calT; cfg.atc = v1.atc;
    cfg.haveSettings = v1.haveSettings;
    cfg.poolGal = v1.poolGal; cfg.clPct = v1.clPct; cfg.acidPct = v1.acidPct;
    cfg.clMin = v1.clMin; cfg.clMax = v1.clMax;
    cfg.phMin = v1.phMin; cfg.phMax = v1.phMax;
    cfg.clOffset = 0;
    saveConfig();
    checkLoadedConfig();
    return;
  }
  // Not this sketch's layout. Keep a pH calibration saved by sensor_test.ino.
  OldConfig old;
  EEPROM.get(0, old);
  setDefaults();
  if (old.magic == OLD_CFG_MAGIC && calValid(old.v7, old.v4) && !isnan(old.calT)) {
    cfg.v7 = old.v7;
    cfg.v4 = old.v4;
    cfg.calT = old.calT;
    cfg.atc = old.atc ? 1 : 0;
  }
  saveConfig();
}

// ============================ Chlorine (Modbus-RTU) ============================
// Function 0x03, register 0x0000, value / 100 = mg/L (ppm)
uint16_t crc16(const uint8_t *buf, uint8_t len) {
  uint16_t crc = 0xFFFF;
  for (uint8_t i = 0; i < len; i++) {
    crc ^= buf[i];
    for (uint8_t b = 0; b < 8; b++) crc = (crc & 1) ? (crc >> 1) ^ 0xA001 : crc >> 1;
  }
  return crc;
}

void clSendRequest() {
  uint8_t f[8] = {CL_ADDR, 0x03, 0x00, 0x00, 0x00, 0x01, 0, 0};
  uint16_t c = crc16(f, 6);
  f[6] = c & 0xFF;
  f[7] = c >> 8;
  while (rs485.available()) rs485.read();
  rs485.write(f, 8);
  clIdx = 0;
  clWaiting = true;
  clSentAt = millis();
}

void clFinish(uint8_t status, float value) {
  clWaiting = false;
  clStatus = status;
  clRaw = (status == 0) ? value : NAN;
  clValue = (status == 0) ? max(0.0f, value + cfg.clOffset) : NAN;
}

void clPoll() {
  if (!clWaiting) return;
  while (rs485.available() && clWaiting) {
    uint8_t b = rs485.read();
    if (clIdx == 0 && b != CL_ADDR) continue;
    clBuf[clIdx++] = b;
    if (clIdx == 5 && clBuf[1] == 0x83) {
      clFinish(3, NAN);
    } else if (clIdx == 7) {
      if (clBuf[1] != 0x03 || clBuf[2] != 2) { clFinish(4, NAN); break; }
      uint16_t c = crc16(clBuf, 5);
      if (clBuf[5] != (c & 0xFF) || clBuf[6] != (c >> 8)) { clFinish(2, NAN); break; }
      uint16_t raw = ((uint16_t)clBuf[3] << 8) | clBuf[4];
      clFinish(0, raw / 100.0);
    }
  }
  if (clWaiting && millis() - clSentAt > CL_TIMEOUT_MS) clFinish(1, NAN);
}

// ============================ Temperature (DS18B20) ============================
bool findTemp() {
  ds.begin();
  if (ds.getDeviceCount() == 0 || !ds.getAddress(tAddr, 0)) return false;
  ds.setResolution(tAddr, 12);
  ds.setWaitForConversion(false);
  return true;
}

void startTemp() {
  if (!tFound) tFound = findTemp();           // look again every cycle until found
  if (tFound) {
    ds.requestTemperaturesByAddress(tAddr);
    tRequested = true;
  }
}

void finishTemp() {
  if (!tFound || !tRequested) { tempC = NAN; return; }
  tRequested = false;
  float c = ds.getTempC(tAddr);
  if (c == DEVICE_DISCONNECTED_C || c == 85.0 || c < -55 || c > 125) {
    tempC = NAN;
    if (++tBadRun >= 3) { tFound = false; tBadRun = 0; }
  } else {
    tempC = c;
    tBadRun = 0;
  }
}

// ============================ pH ============================
float readPhMv() {
  long sum = 0;
  for (uint8_t i = 0; i < 64; i++) sum += analogRead(PIN_PH);
  return (sum / 64.0) * ADC_REF_MV / 1024.0;
}

float phFromMv(float mv, float tC) {
  float ph = 7.0 + (mv - cfg.v7) * (3.0 / (cfg.v7 - cfg.v4));
  if (cfg.atc && !isnan(tC)) ph = 7.0 + (ph - 7.0) * (cfg.calT + 273.15) / (tC + 273.15);
  return ph;
}

void readPh() {
  phMv = readPhMv();
  phValue = phFromMv(phMv, tempC);
}

// Probe must be sitting in the buffer. Takes ~2 s.
void capturePh(uint8_t point) {
  if (activePump >= 0) { Serial.println(F("ERR,CAL,PUMP_RUNNING")); return; }

  float sum = 0, lo = 1e9, hi = -1e9;
  for (uint8_t i = 0; i < 8; i++) {
    float mv = readPhMv();
    sum += mv;
    if (mv < lo) lo = mv;
    if (mv > hi) hi = mv;
    delay(250);
  }
  float mv = sum / 8.0;
  float other = (point == 7) ? cfg.v4 : cfg.v7;
  if (fabs(mv - other) < 50) {
    Serial.println(F("ERR,CAL,TOO_CLOSE_TO_OTHER_POINT"));
    return;
  }
  if (hi - lo > 6) Serial.println(F("CAL,WARN,READING_STILL_MOVING"));
  bool inWin = (point == 7) ? (mv > PH7_WIN_LO && mv < PH7_WIN_HI)
                            : (mv > PH4_WIN_LO && mv < PH4_WIN_HI);
  if (!inWin) Serial.println(F("CAL,WARN,OUTSIDE_EXPECTED_RANGE"));

  if (point == 7) cfg.v7 = mv; else cfg.v4 = mv;
  cfg.calT = isnan(tempC) ? 25.0 : tempC;
  saveConfig();
  Serial.print(F("CAL,OK,"));
  Serial.print(point);
  Serial.print(',');
  Serial.println(mv, 1);
}

// ============================ Pumps ============================
void pumpOff(uint8_t chem) {
  const PumpPins &p = PUMPS[chem];
  analogWrite(p.en, 0);
  digitalWrite(p.inA, LOW);
  digitalWrite(p.inB, LOW);
}

void pumpOn(uint8_t chem) {
  const PumpPins &p = PUMPS[chem];
  digitalWrite(p.inA, p.reversed ? LOW : HIGH);
  digitalWrite(p.inB, p.reversed ? HIGH : LOW);
  analogWrite(p.en, PUMP_PWM);
}

void startPump(uint8_t chem, float ml, RunKind kind) {
  pumpOff(CL);                                  // only one pump at a time
  pumpOff(ACID);
  pumpRunMs = (unsigned long)(ml / PUMP_ML_PER_MIN * 60000.0 + 0.5);
  if (pumpRunMs < 1) pumpRunMs = 1;
  pumpOn(chem);
  digitalWrite(PIN_LED, HIGH);
  activePump = chem;
  pumpStartMs = millis();

  Serial.print(kind == RUN_PRIME ? F("PRIME,") : kind == RUN_MANUAL ? F("MDOSE,") : F("DOSE,"));
  Serial.print(chemName(chem));
  Serial.print(',');
  Serial.print(ml, 1);
  Serial.print(',');
  Serial.println(pumpRunMs / 1000.0, 1);
}

void stopPump() {
  if (activePump < 0) return;
  pumpOff(activePump);
  digitalWrite(PIN_LED, LOW);
  activePump = -1;
  hasRun = true;
  lastRunEndMs = millis();                      // start the mixing wait
}

void servicePump() {
  if (activePump >= 0 && millis() - pumpStartMs >= pumpRunMs) stopPump();
}

// ============================ Dose calculations ============================
// Chlorine: mL = ppm rise x liters / (10 x strength %)
//   (trade % = g per 100 mL = 10 x % mg per mL; ppm = mg per liter)
float chlorineDoseMl(float clNow) {
  float target = (cfg.clMin + cfg.clMax) / 2.0;
  float rise = target - clNow;
  if (rise <= 0) return 0;
  return rise * cfg.poolGal * LITERS_PER_GAL / (10.0 * cfg.clPct);
}

// The same formula the other way round: ppm rise from ml of chlorine
float chlorineRisePpm(float ml) {
  return ml * 10.0 * cfg.clPct / (cfg.poolGal * LITERS_PER_GAL);
}

float acidMolPerL() {
  return (cfg.acidPct / 100.0) * ACID_DENSITY * 1000.0 / ACID_MOLAR_MASS;
}

// Acid: moles from the rule of thumb, then mL from the acid's molarity
float acidDoseMl(float phNow) {
  float target = (cfg.phMin + cfg.phMax) / 2.0;
  float drop = phNow - target;
  if (drop <= 0) return 0;
  float mol = ACID_MOL_PER_PH_PER_KGAL * drop * cfg.poolGal / 1000.0;
  return mol / acidMolPerL() * 1000.0;
}

// The same rule of thumb the other way round: pH drop from ml of acid
float acidDropPh(float ml) {
  float mol = ml / 1000.0 * acidMolPerL();
  return mol / (ACID_MOL_PER_PH_PER_KGAL * cfg.poolGal / 1000.0);
}

bool phReadingOk() {
  return !isnan(phValue) && phValue > 0 && phValue < 14;
}

void tryDose(uint8_t chem) {
  if (dosesInRow[chem] >= MAX_DOSES_IN_A_ROW) {
    locked[chem] = true;
    setAlert(chem == ACID ? AL_ACID_LOCK : AL_CL_LOCK, true);
    return;
  }
  float ml = (chem == ACID) ? acidDoseMl(phValue) : chlorineDoseMl(clValue);
  if (!(ml > 0)) return;
  if (ml > MAX_DOSE_ML) ml = MAX_DOSE_ML;
  if (ml < MIN_DOSE_ML) ml = MIN_DOSE_ML;
  dosesInRow[chem]++;
  outCount[chem] = 0;
  startPump(chem, ml, RUN_AUTO);
}

// Called after every set of readings
void evaluateDosing() {
  bool phOk = phReadingOk();
  bool clOk = (clStatus == 0);
  setAlert(AL_PH_SENSOR, !phOk);
  setAlert(AL_CL_SENSOR, !clOk);
  setAlert(AL_TEMP_SENSOR, isnan(tempC));
  setAlert(AL_NO_SETTINGS, !cfg.haveSettings);

  if (!cfg.haveSettings) {
    outCount[CL] = outCount[ACID] = 0;
    return;
  }

  // pH: acid lowers it, so act only when it is too high
  if (phOk) {
    setAlert(AL_PH_LOW, phValue < cfg.phMin);
    if (phValue > cfg.phMax) { if (outCount[ACID] < 255) outCount[ACID]++; }
    else { outCount[ACID] = 0; dosesInRow[ACID] = 0; }
  } else {
    outCount[ACID] = 0;
  }

  // Chlorine: act only when it is too low
  if (clOk) {
    setAlert(AL_CL_HIGH, clValue > cfg.clMax);
    if (clValue < cfg.clMin) { if (outCount[CL] < 255) outCount[CL]++; }
    else { outCount[CL] = 0; dosesInRow[CL] = 0; }
  } else {
    outCount[CL] = 0;
  }

  if (paused || activePump >= 0) return;
  if (hasRun && millis() - lastRunEndMs < MIX_WAIT_MS) return;

  // pH first: hold chlorine while a pH correction is pending
  if (outCount[ACID] > 0 && !locked[ACID]) {
    if (outCount[ACID] >= CONFIRM_READINGS) tryDose(ACID);
    return;
  }
  if (outCount[CL] >= CONFIRM_READINGS && !locked[CL]) tryDose(CL);
}

// ============================ Readings ============================
void sendData() {
  Serial.print(F("DATA,"));
  printNum(clValue, 2);
  Serial.print(',');
  printNum(phValue, 2);
  Serial.print(',');
  printNum(isnan(tempC) ? NAN : tempC * 9.0 / 5.0 + 32.0, 1);
  Serial.println();
}

void serviceReadings() {
  unsigned long now = millis();
  if (readPhase == 0) {
    if (firstCycle || now - cycleStart >= READ_INTERVAL_MS) {
      firstCycle = false;
      cycleStart = now;
      startTemp();                              // OneWire first...
      clSendRequest();                          // ...then Modbus, so they never overlap
      readPhase = 1;
    }
  } else if (!clWaiting && now - cycleStart >= TEMP_READ_MS) {
    finishTemp();
    readPh();
    sendData();
    evaluateDosing();
    readPhase = 0;
  }
}

// ============================ Commands ============================
void clearLockouts() {
  for (uint8_t i = 0; i < 2; i++) { locked[i] = false; dosesInRow[i] = 0; outCount[i] = 0; }
  setAlert(AL_ACID_LOCK, false);
  setAlert(AL_CL_LOCK, false);
}

void cmdSet(char *args) {
  float v[7];
  uint8_t n = 0;
  char *tok = args ? strtok(args, ",") : NULL;
  while (tok) {
    if (n < 7) v[n] = atof(tok);
    n++;
    tok = strtok(NULL, ",");
  }
  if (n != 7) { Serial.println(F("ERR,SET,NEED_7_VALUES")); return; }

  const __FlashStringHelper *why = checkSettings(v[0], v[1], v[2], v[3], v[4], v[5], v[6]);
  if (why) {
    Serial.print(F("ERR,SET,"));
    Serial.println(why);
    return;
  }
  cfg.poolGal = v[0]; cfg.clPct = v[1]; cfg.acidPct = v[2];
  cfg.clMin = v[3];   cfg.clMax = v[4];
  cfg.phMin = v[5];   cfg.phMax = v[6];
  cfg.haveSettings = 1;
  saveConfig();
  clearLockouts();
  setAlert(AL_NO_SETTINGS, false);
  Serial.print(F("OK,SET,"));
  printSettingsValues();
}

void cmdGet() {
  if (!cfg.haveSettings) { Serial.println(F("ERR,GET,NO_SETTINGS")); return; }
  Serial.print(F("CFG,"));
  printSettingsValues();
}

void cmdPrime(char *args) {
  char *chemTxt = args ? strtok(args, ",") : NULL;
  char *secTxt  = chemTxt ? strtok(NULL, ",") : NULL;
  if (!chemTxt || !secTxt) { Serial.println(F("ERR,PRIME,USE_PRIME_CHEM_SEC")); return; }

  uint8_t chem;
  if (!strcmp(chemTxt, "ACID")) chem = ACID;
  else if (!strcmp(chemTxt, "CL")) chem = CL;
  else { Serial.println(F("ERR,PRIME,CHEM_MUST_BE_ACID_OR_CL")); return; }

  float sec = atof(secTxt);
  if (!(sec > 0 && sec <= MAX_PRIME_SEC)) { Serial.println(F("ERR,PRIME,SEC_0_TO_30")); return; }
  if (activePump >= 0) { Serial.println(F("ERR,PRIME,PUMP_BUSY")); return; }
  startPump(chem, sec * PUMP_ML_PER_MIN / 60.0, RUN_PRIME);
}

// Why a manual dose may not run now, or NULL if it may
const __FlashStringHelper *manualDoseBlock(uint8_t chem, float ml) {
  if (!cfg.haveSettings) return F("NO_SETTINGS");
  if (paused)            return F("PAUSED");
  if (locked[chem])      return F("LOCKED_OUT");
  if (activePump >= 0)   return F("PUMP_BUSY");
  if (hasRun && millis() - lastRunEndMs < MIX_WAIT_MS) return F("MIXING");
  if (chem == CL) {
    if (clStatus != 0) return F("CL_SENSOR");
    if (clValue + chlorineRisePpm(ml) > MAX_MANUAL_CL_PPM) return F("CL_TOO_HIGH");
  } else {
    if (!phReadingOk()) return F("PH_SENSOR");
    if (phValue - acidDropPh(ml) < cfg.phMin) return F("PH_TOO_LOW");
  }
  return NULL;
}

void cmdManualDose(char *args) {
  char *chemTxt = args ? strtok(args, ",") : NULL;
  char *mlTxt   = chemTxt ? strtok(NULL, ",") : NULL;
  if (!chemTxt || !mlTxt) { Serial.println(F("ERR,MDOSE,USE_MDOSE_CHEM_ML")); return; }

  uint8_t chem;
  if (!strcmp(chemTxt, "ACID")) chem = ACID;
  else if (!strcmp(chemTxt, "CL")) chem = CL;
  else { Serial.println(F("ERR,MDOSE,CHEM_MUST_BE_ACID_OR_CL")); return; }

  float ml = atof(mlTxt);
  if (!(ml >= MIN_DOSE_ML && ml <= MAX_DOSE_ML)) { Serial.println(F("ERR,MDOSE,ML_RANGE")); return; }

  const __FlashStringHelper *why = manualDoseBlock(chem, ml);
  if (why) {
    Serial.print(F("ERR,MDOSE,"));
    Serial.println(why);
    return;
  }
  outCount[chem] = 0;                           // automatic dosing re-confirms after it mixes
  startPump(chem, ml, RUN_MANUAL);
}

// Owner's test kit result: shift every chlorine reading so this one matches it.
// Uses the raw sensor value, so sending the same result twice gives the same offset.
void cmdCalChlorine(char *args) {
  if (!args || !*args) { Serial.println(F("ERR,CALCL,USE_CALCL_PPM")); return; }
  float test = atof(args);
  if (!(test >= 0 && test <= 10)) { Serial.println(F("ERR,CALCL,TEST_RANGE")); return; }
  if (clStatus != 0)              { Serial.println(F("ERR,CALCL,CL_SENSOR")); return; }
  float offset = test - clRaw;
  if (fabs(offset) > MAX_CL_OFFSET_PPM) { Serial.println(F("ERR,CALCL,TOO_FAR")); return; }

  cfg.clOffset = offset;
  saveConfig();
  clValue = max(0.0f, clRaw + offset);
  Serial.print(F("CALCL,OK,"));
  printNum(offset, 2);
  Serial.println();
}

void handleLine(char *s) {
  while (*s == ' ') s++;
  char *end = s + strlen(s);
  while (end > s && end[-1] == ' ') *--end = '\0';
  if (!*s) return;
  if (!strncmp(s, "OK+", 3)) return;            // HM-10 connect/disconnect notices

  for (char *p = s; *p; p++) *p = toupper(*p);
  char *args = strchr(s, ',');
  if (args) *args++ = '\0';

  if      (!strcmp(s, "SET"))   cmdSet(args);
  else if (!strcmp(s, "GET"))   cmdGet();
  else if (!strcmp(s, "PING"))  Serial.println(F("PONG"));
  else if (!strcmp(s, "PRIME")) cmdPrime(args);
  else if (!strcmp(s, "MDOSE")) cmdManualDose(args);
  else if (!strcmp(s, "CALCL")) cmdCalChlorine(args);
  else if (!strcmp(s, "CLRESET")) {
    cfg.clOffset = 0;
    saveConfig();
    if (clStatus == 0) clValue = clRaw;
    Serial.println(F("CALCL,RESET"));
  }
  else if (!strcmp(s, "STOP")) {
    stopPump();
    paused = true;
    Serial.println(F("OK,STOP"));
  }
  else if (!strcmp(s, "START")) {
    paused = false;
    clearLockouts();
    Serial.println(F("OK,START"));
  }
  else if (!strcmp(s, "CAL7")) capturePh(7);
  else if (!strcmp(s, "CAL4")) capturePh(4);
  else if (!strcmp(s, "PHRESET")) {
    cfg.v7 = PH_V7_DEFAULT; cfg.v4 = PH_V4_DEFAULT; cfg.calT = 25.0;
    saveConfig();
    Serial.println(F("CAL,RESET"));
  }
  else if (!strcmp(s, "ATC1") || !strcmp(s, "ATC0")) {
    cfg.atc = (s[3] == '1');
    saveConfig();
    Serial.println(cfg.atc ? F("CAL,ATC,ON") : F("CAL,ATC,OFF"));
  }
  else {
    Serial.print(F("ERR,UNKNOWN,"));
    Serial.println(s);
  }
}

void endLine() {
  if (lineOverflow) Serial.println(F("ERR,LINE,TOO_LONG"));
  else if (lineLen) { line[lineLen] = '\0'; handleLine(line); }
  lineLen = 0;
  lineOverflow = false;
}

void readBle() {
  while (Serial.available()) {
    char c = Serial.read();
    lastCharMs = millis();
    if (c == '\n' || c == '\r') endLine();
    else if (lineLen < sizeof(line) - 1) line[lineLen++] = c;
    else lineOverflow = true;
  }
  // Fallback for apps that send no newline
  if ((lineLen || lineOverflow) && millis() - lastCharMs > LINE_TIMEOUT_MS) endLine();
}

// ============================ Setup / loop ============================
void setup() {
  for (uint8_t i = 0; i < 2; i++) {
    pinMode(PUMPS[i].en, OUTPUT);
    pinMode(PUMPS[i].inA, OUTPUT);
    pinMode(PUMPS[i].inB, OUTPUT);
    pumpOff(i);
  }
  pinMode(PIN_LED, OUTPUT);
  digitalWrite(PIN_LED, LOW);

  Serial.begin(BLE_BAUD);
  delay(1000);                                  // let the HM-10 finish booting
  while (Serial.available()) Serial.read();

  loadConfig();
  rs485.begin(CL_BAUD);
  tFound = findTemp();

  Serial.println(F("READY"));
  if (cfg.haveSettings) { Serial.print(F("CFG,")); printSettingsValues(); }
  else setAlert(AL_NO_SETTINGS, true);
}

void loop() {
  readBle();
  clPoll();
  servicePump();
  serviceReadings();
}
