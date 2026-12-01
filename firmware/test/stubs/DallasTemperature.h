#pragma once
#include "OneWire.h"

typedef uint8_t DeviceAddress[8];
#define DEVICE_DISCONNECTED_C -127

namespace sim {
extern bool tempPresent;
extern float tempC;
}

/** A DS18B20 that reads sim::tempC, or is missing when sim::tempPresent is false. */
class DallasTemperature {
 public:
  explicit DallasTemperature(OneWire *) {}
  void begin() {}
  uint8_t getDeviceCount() { return sim::tempPresent ? 1 : 0; }
  bool getAddress(DeviceAddress a, uint8_t) { memset(a, 0, 8); return sim::tempPresent; }
  void setResolution(const DeviceAddress, uint8_t) {}
  void setWaitForConversion(bool) {}
  void requestTemperaturesByAddress(const DeviceAddress) {}
  float getTempC(const DeviceAddress) { return sim::tempPresent ? sim::tempC : DEVICE_DISCONNECTED_C; }
};
