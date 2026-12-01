// Runs ez_pool_final.ino on this computer against simulated sensors, pumps, EEPROM and Bluetooth.
// Build and run: npm run test:firmware
//
// Each test runs in its own forked process so the sketch's globals start fresh, like a power-up. EEPROM lives in
// shared memory, so a test can "reboot" by finishing one part and starting the next with the same EEPROM.
#include "Arduino.h"
#include "EEPROM.h"
#include <cstdio>
#include <functional>
#include <sys/mman.h>
#include <sys/wait.h>
#include <unistd.h>
#include <vector>

namespace sim {
unsigned long nowMs = 0;
int pinLevel[32];
int analogIn[32];
bool tempPresent = true;
float tempC = 25.0;
float clPpm = 2.0;
}
FakeSerial Serial;
FakeEEPROM EEPROM;

#include "../ez_pool_final/ez_pool_final.ino"

// ---------------------------------------------------------------- helpers
static int failures = 0;
#define CHECK(cond) do { if (!(cond)) { failures++; std::printf("    FAIL %s:%d  %s\n", __FILE__, __LINE__, #cond); } } while (0)
#define CHECK_HAS(text, want) do { std::string t_ = (text); if (t_.find(want) == std::string::npos) { failures++; \
  std::printf("    FAIL %s:%d  expected \"%s\" in:\n%s\n", __FILE__, __LINE__, want, t_.c_str()); } } while (0)
#define CHECK_LACKS(text, bad) do { std::string t_ = (text); if (t_.find(bad) != std::string::npos) { failures++; \
  std::printf("    FAIL %s:%d  did not expect \"%s\" in:\n%s\n", __FILE__, __LINE__, bad, t_.c_str()); } } while (0)

/** pH probe voltage for a pH with the default calibration, as the Uno's ADC reads it. */
static void setPh(float ph) {
  float mv = PH_V7_DEFAULT + (ph - 7.0f) * (PH_V7_DEFAULT - PH_V4_DEFAULT) / 3.0f;
  sim::analogIn[PIN_PH] = (int)std::lround(mv * 1024.0f / ADC_REF_MV);
}
static void run(unsigned long ms) {
  for (unsigned long end = sim::nowMs + ms; sim::nowMs < end; sim::nowMs += 5) loop();
}
static std::string take() { std::string s = Serial.out; Serial.out.clear(); return s; }
/** Sends one line the way the app does and returns what the sketch answered. */
static std::string cmd(const char *line) {
  for (const char *p = line; *p; p++) Serial.in.push_back(*p);
  Serial.in.push_back('\n');
  run(50);
  return take();
}
static void powerOn() { setup(); run(1000); }           // READY plus the first reading
static bool pumpRunning(uint8_t chem) { return sim::pinLevel[PUMPS[chem].en] > 0; }
static std::string nextReading() { take(); run(READ_INTERVAL_MS); return take(); }

static const char *DEMO_SET = "SET,10,8.25,5,1.5,2.5,7.2,7.8";

// ---------------------------------------------------------------- runner
static uint8_t *sharedEeprom;
struct Test { const char *name; std::function<void()> fn; bool keepEeprom; };
static std::vector<Test> tests;
static void test(const char *name, std::function<void()> fn) { tests.push_back({name, fn, false}); }
/** Runs after the previous test with the same EEPROM, like a reboot. */
static void thenAfterReboot(const char *name, std::function<void()> fn) { tests.push_back({name, fn, true}); }

int main() {
  sharedEeprom = (uint8_t *)mmap(NULL, sizeof EEPROM.bytes, PROT_READ | PROT_WRITE, MAP_SHARED | MAP_ANONYMOUS, -1, 0);

  // ------------------------------------------------------------ existing behaviour
  test("boot without settings asks for them and does not dose", [] {
    setPh(8.5); sim::clPpm = 0.2;
    powerOn();
    std::string out = take();
    CHECK_HAS(out, "READY\r\n");
    CHECK_HAS(out, "ALERT,NO_SETTINGS\r\n");
    CHECK_HAS(out, "DATA,0.20,8.49,77.0\r\n");          // pH 8.50 after the Uno's 10-bit ADC
    run(3 * READ_INTERVAL_MS);
    CHECK_LACKS(take(), "DOSE");
  });

  test("automatic dosing still corrects pH first and reports DOSE", [] {
    setPh(8.0); sim::clPpm = 0.5;
    powerOn();
    CHECK_HAS(cmd(DEMO_SET), "OK,SET,10.0,8.25,5.00,1.50,2.50,7.20,7.80\r\n");
    std::string out = nextReading() + nextReading();
    CHECK_HAS(out, "DOSE,ACID,");
    CHECK_LACKS(out, "DOSE,CL,");
    CHECK(dosesInRow[ACID] == 1);
  });

  // ------------------------------------------------------------ MDOSE
  test("MDOSE needs settings and a valid command", [] {
    powerOn(); take();
    CHECK_HAS(cmd("MDOSE,CL,10"), "ERR,MDOSE,NO_SETTINGS");
    cmd(DEMO_SET);
    CHECK_HAS(cmd("MDOSE,CL"), "ERR,MDOSE,USE_MDOSE_CHEM_ML");
    CHECK_HAS(cmd("MDOSE,BASE,1"), "ERR,MDOSE,CHEM_MUST_BE_ACID_OR_CL");
    CHECK_HAS(cmd("MDOSE,CL,0"), "ERR,MDOSE,ML_RANGE");
    CHECK_HAS(cmd("MDOSE,CL,300"), "ERR,MDOSE,ML_RANGE");
    CHECK(!pumpRunning(CL) && !pumpRunning(ACID));
  });

  test("MDOSE runs a safe dose, is case-insensitive and does not count toward the lockout", [] {
    setPh(7.5); sim::clPpm = 2.0;
    powerOn(); cmd(DEMO_SET);
    // 1 mL of 8.25% into 10 gal raises chlorine about 2.2 ppm: 2.0 -> 4.2, under the 10 ppm cap.
    std::string out = cmd("mdose,cl,1");
    CHECK_HAS(out, "MDOSE,CL,1.0,0.3\r\n");
    CHECK(pumpRunning(CL));
    CHECK(dosesInRow[CL] == 0);
    CHECK_HAS(cmd("MDOSE,ACID,1"), "ERR,MDOSE,PUMP_BUSY");
    run(400);
    CHECK(!pumpRunning(CL));
  });

  test("MDOSE waits for the water to mix after any pump run, including a prime", [] {
    setPh(7.5); sim::clPpm = 2.0;
    powerOn(); cmd(DEMO_SET);
    CHECK_HAS(cmd("PRIME,CL,1"), "PRIME,CL,3.3,1.0");
    run(1100);
    CHECK_HAS(cmd("MDOSE,CL,1"), "ERR,MDOSE,MIXING");
    run(MIX_WAIT_MS);
    CHECK_HAS(cmd("MDOSE,CL,1"), "MDOSE,CL,1.0,0.3");
  });

  test("MDOSE refuses chlorine that would pass 10 ppm and acid that would drop pH below range", [] {
    setPh(7.5); sim::clPpm = 2.0;
    powerOn(); cmd(DEMO_SET);
    CHECK_HAS(cmd("MDOSE,CL,4"), "ERR,MDOSE,CL_TOO_HIGH");      // +8.7 ppm -> 10.7
    // 5% vinegar in 10 gal: about 0.083 pH per mL, so 7.5 can take 3.6 mL before 7.2.
    CHECK_HAS(cmd("MDOSE,ACID,5"), "ERR,MDOSE,PH_TOO_LOW");
    CHECK_HAS(cmd("MDOSE,ACID,3"), "MDOSE,ACID,3.0,0.9");
  });

  test("MDOSE respects pause and sensor faults", [] {
    setPh(7.5); sim::clPpm = 2.0;
    powerOn(); cmd(DEMO_SET);
    cmd("STOP");
    CHECK_HAS(cmd("MDOSE,CL,1"), "ERR,MDOSE,PAUSED");
    cmd("START");
    sim::clPpm = NAN;                                  // sensor stops answering
    sim::analogIn[PIN_PH] = 0;                         // probe unplugged reads as pH 15
    nextReading();
    CHECK_HAS(cmd("MDOSE,CL,1"), "ERR,MDOSE,CL_SENSOR");
    CHECK_HAS(cmd("MDOSE,ACID,1"), "ERR,MDOSE,PH_SENSOR");
  });

  test("MDOSE is refused for a locked-out pump until START", [] {
    setPh(7.5); sim::clPpm = 0.5;                       // chlorine stays low whatever is pumped
    powerOn(); cmd(DEMO_SET);
    std::string out;
    for (int i = 0; i < 40 && !locked[CL]; i++) out += nextReading();
    CHECK(locked[CL]);
    CHECK_HAS(out, "ALERT,CL_LOCKOUT");
    run(MIX_WAIT_MS);
    sim::clPpm = 2.0;
    nextReading();
    CHECK_HAS(cmd("MDOSE,CL,1"), "ERR,MDOSE,LOCKED_OUT");
    CHECK_HAS(cmd("START"), "CLEAR,CL_LOCKOUT");
    CHECK_HAS(cmd("MDOSE,CL,1"), "MDOSE,CL,1.0,0.3");
  });

  // ------------------------------------------------------------ CALCL
  test("CALCL needs a chlorine reading and a sensible test result", [] {
    setPh(7.5); sim::clPpm = 1.5;
    setup();                                           // before the first reading arrives
    take();
    CHECK_HAS(cmd("CALCL,2"), "ERR,CALCL,CL_SENSOR");
    run(1000);
    CHECK_HAS(cmd("CALCL"), "ERR,CALCL,USE_CALCL_PPM");
    CHECK_HAS(cmd("CALCL,11"), "ERR,CALCL,TEST_RANGE");
    CHECK_HAS(cmd("CALCL,-1"), "ERR,CALCL,TEST_RANGE");
    CHECK_HAS(cmd("CALCL,4"), "ERR,CALCL,TOO_FAR");     // 2.5 ppm off: clean or replace the sensor
  });

  test("CALCL shifts every reading to the test result and is safe to resend", [] {
    setPh(7.5); sim::clPpm = 1.5;
    powerOn();
    CHECK_HAS(cmd("CALCL,2.0"), "CALCL,OK,0.50\r\n");
    CHECK_HAS(cmd("CALCL,2.0"), "CALCL,OK,0.50\r\n");  // a resent command gives the same offset
    CHECK_HAS(nextReading(), "DATA,2.00,");
    sim::clPpm = 1.0;
    CHECK_HAS(nextReading(), "DATA,1.50,");
  });

  thenAfterReboot("the chlorine offset survives a power cut", [] {
    setPh(7.5); sim::clPpm = 1.5;
    powerOn();
    CHECK(std::fabs(cfg.clOffset - 0.5f) < 0.001f);
    CHECK_HAS(take(), "DATA,2.00,");
    CHECK_HAS(cmd("CLRESET"), "CALCL,RESET\r\n");
    CHECK_HAS(nextReading(), "DATA,1.50,");
  });

  thenAfterReboot("CLRESET is saved too", [] {
    sim::clPpm = 1.5;
    powerOn();
    CHECK(cfg.clOffset == 0);
    CHECK_HAS(take(), "DATA,1.50,");
  });

  test("a negative offset never reports below zero", [] {
    setPh(7.5); sim::clPpm = 1.0;
    powerOn();
    CHECK_HAS(cmd("CALCL,0.2"), "CALCL,OK,-0.80");
    sim::clPpm = 0.3;
    CHECK_HAS(nextReading(), "DATA,0.00,");
  });

  test("the corrected reading is what dosing uses", [] {
    setPh(7.5); sim::clPpm = 1.0;                       // raw 1.0 is below the 1.5 minimum...
    powerOn(); cmd(DEMO_SET);
    cmd("CALCL,2.0");                                   // ...but the test kit says 2.0
    std::string out = nextReading() + nextReading() + nextReading();
    CHECK_LACKS(out, "DOSE,CL");
  });

  // ------------------------------------------------------------ EEPROM upgrade
  test("upgrading keeps the settings and pH calibration saved by the previous version", [] {
    ConfigV1 v1;
    v1.magic = CFG_V1_MAGIC; v1.v7 = 1490; v1.v4 = 2010; v1.calT = 22; v1.atc = 0;
    v1.haveSettings = 1; v1.poolGal = 20000; v1.clPct = 12.5; v1.acidPct = 31.45;
    v1.clMin = 1.5; v1.clMax = 2.5; v1.phMin = 7.2; v1.phMax = 7.8;
    EEPROM.put(0, v1);
    powerOn();
    std::string out = take();
    CHECK_HAS(out, "CFG,20000.0,12.50,31.45,1.50,2.50,7.20,7.80\r\n");
    CHECK_LACKS(out, "NO_SETTINGS");
    CHECK(cfg.magic == CFG_MAGIC && cfg.v7 == 1490 && cfg.v4 == 2010 && cfg.atc == 0 && cfg.clOffset == 0);
  });

  thenAfterReboot("and the upgraded layout loads as itself next time", [] {
    powerOn();
    CHECK_HAS(take(), "CFG,20000.0,");
    CHECK(cfg.v7 == 1490);
  });

  int failed = 0;
  for (const Test &t : tests) {
    if (!t.keepEeprom) memset(sharedEeprom, 0xFF, sizeof EEPROM.bytes);   // a blank Uno
    std::printf("%s\n", t.name);
    std::fflush(stdout);
    pid_t pid = fork();
    if (pid == 0) {
      memcpy(EEPROM.bytes, sharedEeprom, sizeof EEPROM.bytes);
      t.fn();
      memcpy(sharedEeprom, EEPROM.bytes, sizeof EEPROM.bytes);
      std::fflush(stdout);
      _exit(failures ? 1 : 0);
    }
    int status = 0;
    waitpid(pid, &status, 0);
    if (!WIFEXITED(status) || WEXITSTATUS(status) != 0) { failed++; std::printf("  ✗ failed\n"); }
  }
  std::printf("\n%zu tests, %d failed\n", tests.size(), failed);
  return failed ? 1 : 0;
}
