// Just enough of the Arduino core to run ez_pool_final.ino on a computer. Time only moves when the test moves it.
#pragma once
#include <cctype>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <string>

using std::isnan;
using std::isinf;

class __FlashStringHelper;
#define F(s) (reinterpret_cast<const __FlashStringHelper *>(s))

#define HIGH 1
#define LOW 0
#define OUTPUT 1
#define A0 14
#define DEC 10

template <typename A, typename B> auto max(A a, B b) -> decltype(a + b) { return a > b ? a : b; }
template <typename A, typename B> auto min(A a, B b) -> decltype(a + b) { return a < b ? a : b; }

namespace sim {
extern unsigned long nowMs;
extern int pinLevel[32];    // digitalWrite / analogWrite
extern int analogIn[32];    // analogRead
}

inline unsigned long millis() { return sim::nowMs; }
inline void delay(unsigned long ms) { sim::nowMs += ms; }
inline void pinMode(uint8_t, uint8_t) {}
inline void digitalWrite(uint8_t pin, int v) { sim::pinLevel[pin] = v; }
inline void analogWrite(uint8_t pin, int v) { sim::pinLevel[pin] = v; }
inline int analogRead(uint8_t pin) { return sim::analogIn[pin]; }

/** Serial is the HM-10: what the sketch prints goes to `out`, what the phone sends waits in `in`. */
class FakeSerial {
 public:
  std::string out;
  std::deque<char> in;
  void begin(long) {}
  int available() { return (int)in.size(); }
  int read() { if (in.empty()) return -1; char c = in.front(); in.pop_front(); return (unsigned char)c; }
  void print(const __FlashStringHelper *s) { out += reinterpret_cast<const char *>(s); }
  void print(const char *s) { out += s; }
  void print(char c) { out += c; }
  void print(int v) { out += std::to_string(v); }
  void print(unsigned v) { out += std::to_string(v); }
  void print(long v) { out += std::to_string(v); }
  void print(unsigned long v) { out += std::to_string(v); }
  void print(uint8_t v) { out += std::to_string(v); }
  void print(double v, int dec = 2) {
    char buf[48];
    snprintf(buf, sizeof buf, "%.*f", dec, v);
    out += buf;
  }
  template <typename T> void println(T v) { print(v); println(); }
  void println(double v, int dec) { print(v, dec); println(); }
  void println() { out += "\r\n"; }
};
extern FakeSerial Serial;
