#pragma once
#include "Arduino.h"

namespace sim {
/** What the SEN0712 reports, in ppm; NAN makes it stay silent (a timeout). */
extern float clPpm;
}

/** The RS485 link to the chlorine sensor: answers a Modbus read of register 0 the way the SEN0712 does. */
class SoftwareSerial {
 public:
  std::deque<uint8_t> rx;
  SoftwareSerial(uint8_t, uint8_t) {}
  void begin(long) {}
  int available() { return (int)rx.size(); }
  int read() { if (rx.empty()) return -1; uint8_t b = rx.front(); rx.pop_front(); return b; }
  size_t write(const uint8_t *f, size_t n) {
    if (n != 8 || f[1] != 0x03 || std::isnan(sim::clPpm)) return n;
    uint16_t raw = (uint16_t)std::lround(sim::clPpm * 100);
    uint8_t r[7] = {f[0], 0x03, 2, (uint8_t)(raw >> 8), (uint8_t)(raw & 0xFF), 0, 0};
    uint16_t c = crc(r, 5);
    r[5] = c & 0xFF;
    r[6] = c >> 8;
    rx.insert(rx.end(), r, r + 7);
    return n;
  }

 private:
  static uint16_t crc(const uint8_t *b, uint8_t len) {
    uint16_t c = 0xFFFF;
    for (uint8_t i = 0; i < len; i++) {
      c ^= b[i];
      for (uint8_t k = 0; k < 8; k++) c = (c & 1) ? (c >> 1) ^ 0xA001 : c >> 1;
    }
    return c;
  }
};
