#pragma once
#include "Arduino.h"

/** 1 KB like the Uno. Kept between simulated reboots. */
struct FakeEEPROM {
  uint8_t bytes[1024];
  template <typename T> void get(int addr, T &v) { memcpy(&v, bytes + addr, sizeof v); }
  template <typename T> void put(int addr, const T &v) { memcpy(bytes + addr, &v, sizeof v); }
};
extern FakeEEPROM EEPROM;
