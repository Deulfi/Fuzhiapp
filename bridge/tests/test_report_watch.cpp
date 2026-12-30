// When the board restarts because its reports get lost. How to run it: bridge/docs/development.md
#include <cstdio>

#include "report_watch.h"

using esphome::zigbee_ota::ReportWatch;

// Which of these reports (ms after joining at joined_at) asks for a restart, 0 if none.
static int restarts_at(ReportWatch &watch, uint32_t joined_at, uint32_t after, bool acknowledged, int reports,
                       uint8_t &restarts) {
  for (int i = 1; i <= reports; i++)
    if (watch.restart_after(acknowledged, joined_at + after, joined_at, restarts)) return i;
  return 0;
}

int main() {
  uint8_t restarts = 0;
  bool ok = true;
  {
    ReportWatch watch;  // a router that passes nothing on
    ok = ok && restarts_at(watch, 1000, 5000, false, 50, restarts) == 0;  // just joined
    ok = ok && restarts_at(watch, 1000, 5000, true, 1, restarts) == 0;  // a late one from the router before
    ok = ok && restarts_at(watch, 1000, 60000, false, 50, restarts) == 8 && restarts == 1;
  }
  while (restarts < 3) {  // the next starts
    ReportWatch watch;
    ok = ok && restarts_at(watch, 1000, 60000, false, 50, restarts) == 8;
    if (!ok) break;
  }
  {
    ReportWatch watch;
    ok = ok && restarts_at(watch, 1000, 60000, false, 50, restarts) == 0 && restarts == 3;  // three in a row are enough
    ok = ok && restarts_at(watch, 1000, 60000, true, 1, restarts) == 0 && restarts == 0;  // one arrives
    ok = ok && restarts_at(watch, 1000, 900000, false, 50, restarts) == 0;  // then the coordinator is off
    ok = ok && restarts_at(watch, 0xFFFFF000, 60000, false, 50, restarts) == 8;  // a rejoin, millis() wraps
  }
  std::puts(ok ? "Report watch OK" : "FAIL");
  return ok ? 0 : 1;
}
