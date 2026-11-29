#include <unity.h>

#include <math.h>
#include <stdlib.h>
#include <string.h>

#include <functional>
#include <string>
#include <vector>

#include "../fakes/FakeHardware.h"
#include "../support/Loop.h"
#include "EventLog.h"
#include "Explorer.h"
#include "Kinematics.h"
#include "Timing.h"

// Autonomy, tested against a scripted world. FakeScanner holds a distance for
// every servo angle; with the scanner as mounted, bearing +70 (left) is servo
// 20, the front is 90, and bearing -70 (right) is 160.
//
// The world does not move by itself unless a test asks it to close in while
// the rover drives forward (Harness::closing()); tests that need other
// changes mutate it from `onMotion`.

void setUp(void) {}
void tearDown(void) {}

namespace {

const int LEFT_DEG = 20;
const int FRONT_LEFT_DEG = 55;
const int FRONT_DEG = 90;
const int FRONT_RIGHT_DEG = 125;
const int RIGHT_DEG = 160;
// Exploring's corner looks, +-80 degrees, beside the front corners.
const int LEFT_CORNER_DEG = 10;
const int RIGHT_CORNER_DEG = 170;

bool isRotation(MoveCode move) { return move == ROTATE_CLOCKWISE || move == ROTATE_COUNTERCLOCKWISE; }

bool pingedAt(const std::vector<int>& angles, int servo) {
  for (int angle : angles) {
    if (angle == servo) return true;
  }
  return false;
}

// Steps the explorer the way Rover does: every 5 ms, applying each requested
// motion as a deadline, so `motorsIdle` goes true when the motion ends.
struct Harness {
  FakeScanner scanner;
  EventLog log;
  Explorer explorer;
  uint32_t now = 0;
  bool moving = false;
  uint32_t busyUntil = 0;
  std::vector<Explorer::Motion> motions;
  std::vector<uint32_t> motionTimes;
  std::function<void(const Explorer::Motion&)> onMotion;

  // Optional motion model (closing()): while the rover drives forward, what
  // the sonar sees between closeFromDeg and closeToDeg (servo degrees; the
  // path ahead unless the test says otherwise) closes in at closingCmPerS --
  // for the first closeForMs of each forward run only, after which it stops
  // changing, as if the wheels were held.
  float closingCmPerS = 0;
  uint32_t closeForMs = 0xFFFFFFFFu;
  int closeFromDeg = 60;
  int closeToDeg = 120;
  uint32_t forwardRunMs = 0;  // how long the current forward run has lasted
  MoveCode lastMove = STOP;

  explicit Harness(const ExploreParams& params = ExploreParams()) : explorer(scanner, log, params) {
    scanner.clock = &now;
    explorer.reset(now);
  }

  void run(uint32_t ms) {
    advance(now, ms, 5, [this](uint32_t) { step(); });
  }

  // As run(), stopping once done() holds; says whether it did.
  template <typename Done>
  bool runUntil(uint32_t ms, Done done) {
    return advanceUntil(now, ms, 5, [this](uint32_t) { step(); }, done);
  }

  // One pass of the loop, at `now`.
  void step() {
    if (moving && timing::reached(now, busyUntil)) moving = false;
    if (moving && lastMove == MOVE_FORWARD) {
      if (forwardRunMs < closeForMs) closeIn(closingCmPerS * 0.005f);
      forwardRunMs += 5;
    }
    const Explorer::Motion motion = explorer.update(now, !moving);
    if (motion.requested) {
      motions.push_back(motion);
      motionTimes.push_back(now);
      moving = motion.move != STOP && motion.durationMs > 0;
      busyUntil = now + static_cast<uint32_t>(motion.durationMs);
      if (motion.move != MOVE_FORWARD) forwardRunMs = 0;
      lastMove = motion.move;
      if (onMotion) onMotion(motion);
    }
  }

  // The world closes in at `cmPerS` while the rover drives forward: the rover
  // is really getting somewhere. From fromDeg to toDeg, when they are given.
  void closing(float cmPerS) { closingCmPerS = cmPerS; }
  void closing(float cmPerS, int fromDeg, int toDeg) {
    closing(cmPerS);
    closeFromDeg = fromDeg;
    closeToDeg = toDeg;
  }

  void closeIn(float cm) {
    for (int deg = closeFromDeg; deg <= closeToDeg; deg++) {
      if (scanner.range[deg] > 1.0f) scanner.range[deg] -= cm;
    }
  }

  // ...and opens out again as reversing motion `m` carries it back.
  void recede(const Explorer::Motion& m) { closeIn(-closingCmPerS * m.durationMs / 1000.0f); }

  // Index of the first motion at or after `from` whose move satisfies
  // `is(move)`, or -1.
  template <typename Is>
  int indexWhere(Is is, size_t from = 0) const {
    for (size_t i = from; i < motions.size(); i++) {
      if (is(motions[i].move)) return static_cast<int>(i);
    }
    return -1;
  }

  // Index of the first requested `move` at or after `from`, or -1.
  int indexOf(MoveCode move, size_t from = 0) const {
    return indexWhere([move](MoveCode m) { return m == move; }, from);
  }

  int count(MoveCode move) const {
    int n = 0;
    for (const Explorer::Motion& m : motions) {
      if (m.move == move) n++;
    }
    return n;
  }

  int rotations() const { return count(ROTATE_CLOCKWISE) + count(ROTATE_COUNTERCLOCKWISE); }

  // The first motion that is not a STOP, or STOP if there is none.
  MoveCode firstMotion() const {
    const int i = indexWhere([](MoveCode m) { return m != STOP; });
    return i < 0 ? STOP : motions[i].move;
  }

  // How many times `move` was requested before the first MOVE_FORWARD.
  int countBeforeFirstForward(MoveCode move) const {
    int n = 0;
    for (const Explorer::Motion& m : motions) {
      if (m.move == MOVE_FORWARD) break;
      if (m.move == move) n++;
    }
    return n;
  }

  // Rotation steps from the end of the first cruise to the start of the
  // next, or -1 if the rover never drove on.
  int rotationsBetweenCruises() const {
    const int firstForward = indexOf(MOVE_FORWARD);
    if (firstForward < 0) return -1;
    size_t i = firstForward;
    while (i < motions.size() && motions[i].move == MOVE_FORWARD) i++;  // the first cruise
    int rotations = 0;
    for (; i < motions.size() && motions[i].move != MOVE_FORWARD; i++) {
      if (isRotation(motions[i].move)) rotations++;
    }
    return i < motions.size() ? rotations : -1;
  }

  // The strafes, in order.
  std::vector<MoveCode> strafes() const {
    std::vector<MoveCode> result;
    for (const Explorer::Motion& m : motions) {
      if (m.move == MOVE_LEFT || m.move == MOVE_RIGHT) result.push_back(m.move);
    }
    return result;
  }
};

// Nothing reverses from motion `from` until the rover next drives forward.
void assertNoReverseUntilForward(const Harness& h, size_t from) {
  for (size_t i = from; i < h.motions.size() && h.motions[i].move != MOVE_FORWARD; i++) {
    TEST_ASSERT_NOT_EQUAL(MOVE_BACKWARD, h.motions[i].move);
  }
}

// Out of a dead end: from the end of the first cruise to the first rotation,
// which comes after motion `notBefore` too, the rover never drives forward
// and reverses for exactly as long as that cruise drove in.
void assertReversedAllItDrove(const Harness& h, int notBefore = -1) {
  const int firstForward = h.indexOf(MOVE_FORWARD);
  TEST_ASSERT_TRUE(firstForward >= 0);
  const int cruiseEnd = h.indexOf(STOP, firstForward);
  TEST_ASSERT_TRUE(cruiseEnd > firstForward);
  const uint32_t drove = h.motionTimes[cruiseEnd] - h.motionTimes[firstForward];

  const int firstRotation = h.indexWhere(isRotation);
  TEST_ASSERT_TRUE(firstRotation > cruiseEnd);
  TEST_ASSERT_TRUE(firstRotation > notBefore);
  uint32_t reversed = 0;
  for (int i = cruiseEnd; i < firstRotation; i++) {
    TEST_ASSERT_NOT_EQUAL(MOVE_FORWARD, h.motions[i].move);
    if (h.motions[i].move == MOVE_BACKWARD) reversed += static_cast<uint32_t>(h.motions[i].durationMs);
  }
  TEST_ASSERT_EQUAL_UINT32(drove, reversed);
}

// Every backoff, strafe and rotation step runs its whole course: nothing else
// is asked for until its time is up. A backoff cut short no longer makes the
// room the turn after it needs. Forward is left out: a cruise renews its
// lease early on purpose.
void assertMovesRunTheirCourse(const Harness& h) {
  for (size_t i = 0; i + 1 < h.motions.size(); i++) {
    const Explorer::Motion& m = h.motions[i];
    if (m.move == MOVE_FORWARD || m.move == STOP) continue;
    TEST_ASSERT_TRUE_MESSAGE(h.motionTimes[i + 1] - h.motionTimes[i] >= static_cast<uint32_t>(m.durationMs),
                             moveName(m.move));
  }
}

// Blocked ahead at `frontCm`, with a wall ~11 cm to the left, too close to
// rotate beside (so it sidesteps right), and the right side open but echoing.
void blockedBesideLeftWall(FakeScanner& scanner, float frontCm = 30.0f) {
  scanner.setArc(60, 120, frontCm);
  scanner.setArc(0, 30, 12.0f);
  scanner.setArc(150, 180, 80.0f);
}

// A corridor 26 cm wide: walls 13 cm to each side, seen at 13 / sin(angle)
// from every angle more than 20 degrees off straight ahead (22.7 cm at 35
// degrees, 13.8 at 70). Outside the 12 cm path, so the rover drives along
// it, but inside the 16 cm the corners need to rotate. The far end, servo 70
// to 110, is left for the test to set.
void narrowCorridor(FakeScanner& scanner) {
  for (int servo = 0; servo <= hardware::SERVO_MAX_DEG; servo++) {
    const int offAhead = abs(servo - hardware::SERVO_CENTRE_DEG);
    if (offAhead > 20) scanner.range[servo] = 13.0f / sinf(offAhead * kinematics::PI_F / 180.0f);
  }
}

// Every line the log still holds, oldest first.
std::vector<std::string> lines(const EventLog& log, EventLog::Level* only = nullptr) {
  std::vector<std::string> out;
  for (uint32_t seq = log.oldestSeq(); seq != log.nextSeq(); seq++) {
    const EventLog::Entry* entry = log.from(seq);
    if (only == nullptr || entry->level == *only) out.push_back(entry->text);
  }
  return out;
}

bool logged(const EventLog& log, const char* text) {
  for (const std::string& line : lines(log)) {
    if (line.find(text) != std::string::npos) return true;
  }
  return false;
}

// What the sonar reads at each point of the nine-point sweep, left to right
// (+70 to -70 degrees), each over the servo angles nearer it than either
// neighbour.
void setPoints(FakeScanner& scanner, const float (&cm)[9]) {
  static const int nextFrom[] = {29, 47, 64, 82, 99, 117, 134, 152};  // servo degrees
  int from = 0;
  for (int point = 0; point < 9; point++) {
    const int to = point < 8 ? nextFrom[point] - 1 : hardware::SERVO_MAX_DEG;
    scanner.setArc(from, to, cm[point]);
    from = to + 1;
  }
}

// The rover's first motion in this world is `turn`, and in the same world
// turned about straight ahead (left becomes right) the other rotation.
void assertFirstTurnBothWays(const float (&cm)[9], MoveCode turn, const char* why) {
  float mirrored[9];
  for (int point = 0; point < 9; point++) mirrored[point] = cm[8 - point];
  Harness h;
  setPoints(h.scanner, cm);
  h.run(3000);
  TEST_ASSERT_EQUAL_INT_MESSAGE(turn, h.firstMotion(), why);
  Harness turned;
  setPoints(turned.scanner, mirrored);
  turned.run(3000);
  TEST_ASSERT_EQUAL_INT_MESSAGE(turn == ROTATE_CLOCKWISE ? ROTATE_COUNTERCLOCKWISE : ROTATE_CLOCKWISE,
                                turned.firstMotion(), why);
}

}  // namespace

// --- sweeping ----------------------------------------------------------------

// Exploring sweeps a point every 17.5 degrees: the five bearings and one
// between each two, at +-18 and +-53 degrees (servo 72, 108, 37, 143), and
// at each end a corner look at +-80 (servo 10 and 170).
void test_first_sweep_measures_every_point_before_moving(void) {
  Harness h;
  h.run(3000);
  const int expected[11] = {LEFT_CORNER_DEG, LEFT_DEG, 37, FRONT_LEFT_DEG, 72, FRONT_DEG,
                            108, FRONT_RIGHT_DEG, 143, RIGHT_DEG, RIGHT_CORNER_DEG};
  TEST_ASSERT_TRUE(h.scanner.pingAngles.size() >= 11);
  for (int i = 0; i < 11; i++) TEST_ASSERT_EQUAL_INT(expected[i], h.scanner.pingAngles[i]);
  TEST_ASSERT_TRUE(h.explorer.hasScan());

  // Nothing but STOP is requested before the eleventh reading.
  const uint32_t lastPing = h.scanner.pingTimes[10];
  for (size_t i = 0; i < h.motions.size(); i++) {
    if (h.motionTimes[i] < lastPing) TEST_ASSERT_EQUAL_INT(STOP, h.motions[i].move);
  }
}

// Sweeping back and forth means the servo never swings the whole arc between
// the end of one sweep and the start of the next.
void test_consecutive_sweeps_alternate_direction(void) {
  Harness h;
  advance(h.now, 2000, 5, [&h](uint32_t now) { h.explorer.survey(now, Explorer::SONAR_SWEEP, 0); });
  TEST_ASSERT_TRUE(h.scanner.pingAngles.size() >= 10);
  const int expected[10] = {LEFT_DEG, FRONT_LEFT_DEG, FRONT_DEG, FRONT_RIGHT_DEG, RIGHT_DEG,
                            RIGHT_DEG, FRONT_RIGHT_DEG, FRONT_DEG, FRONT_LEFT_DEG, LEFT_DEG};
  for (int i = 0; i < 10; i++) TEST_ASSERT_EQUAL_INT(expected[i], h.scanner.pingAngles[i]);
}

// A fixed 250 ms settle was too short for a 140-degree swing, so the first
// reading after one was taken mid-swing.
void test_servo_settles_in_proportion_to_its_travel(void) {
  Harness h;
  h.run(5000);
  const ExploreParams params;
  size_t aim = 0;
  for (size_t ping = 0; ping < h.scanner.pingTimes.size(); ping++) {
    // Within one step the explorer pings, then aims for the next reading, so
    // an aim stamped with the same millisecond as a ping came after it.
    while (aim + 1 < h.scanner.aimTimes.size() && h.scanner.aimTimes[aim + 1] < h.scanner.pingTimes[ping]) aim++;
    const int from = aim == 0 ? -1 : h.scanner.aims[aim - 1];
    const int travel = from < 0 ? hardware::SERVO_MAX_DEG : abs(h.scanner.aims[aim] - from);
    const uint32_t settle = params.servoBaseMs + static_cast<uint32_t>(params.servoMsPerDeg * travel);
    TEST_ASSERT_TRUE(h.scanner.pingTimes[ping] - h.scanner.aimTimes[aim] >= settle);
  }
}

void test_pings_are_spaced_for_the_echo_to_die_away(void) {
  const ExploreParams params;
  TEST_ASSERT_TRUE(params.pingIntervalMs >= 60);  // the HC-SR04's own floor
  Harness h;
  h.run(8000);
  for (size_t i = 1; i < h.scanner.pingTimes.size(); i++) {
    TEST_ASSERT_TRUE(h.scanner.pingTimes[i] - h.scanner.pingTimes[i - 1] >= static_cast<uint32_t>(params.pingIntervalMs));
  }
}

// Rays 35 degrees apart cost 150 ms each (a 35-degree swing); 17.5 apart,
// about 105 (mostly servoBaseMs), so nine points take under half as long
// again as five, each with its two corner looks. And however fine
// sweepStepDeg asks, MAX_SWEEP_PARTS holds a sweep to fifteen points and
// under 1.4 s.
void test_finer_sweep_stays_short(void) {
  struct Sweep {
    int stepDeg;
    size_t points;
    uint32_t ms;  // from its first ping to its last
  };
  Sweep sweeps[3] = {{35, 7, 0}, {ExploreParams().sweepStepDeg, 11, 0}, {1, Explorer::MAX_SWEEP_POINTS, 0}};
  for (Sweep& sweep : sweeps) {
    ExploreParams params;
    params.sweepStepDeg = sweep.stepDeg;
    Harness h(params);
    TEST_ASSERT_TRUE(h.runUntil(3000, [&h] { return h.firstMotion() != STOP; }));
    TEST_ASSERT_EQUAL_UINT(sweep.points, h.scanner.pingAngles.size());
    TEST_ASSERT_EQUAL_INT(RIGHT_CORNER_DEG, h.scanner.pingAngles.back());
    sweep.ms = h.scanner.pingTimes.back() - h.scanner.pingTimes.front();
  }
  TEST_ASSERT_TRUE(sweeps[1].ms * 2 < sweeps[0].ms * 3);
  TEST_ASSERT_TRUE(sweeps[2].ms < 1400);
}

// Manual mode's sweep keeps to the five bearings, the only readings
// telemetry reports: no corner looks. Taking over a sweep exploring left
// aimed between two of them, it starts a sweep of its own, from the end.
void test_manual_sweep_keeps_to_the_bearings(void) {
  Harness h;
  h.runUntil(1000, [&h] { return h.scanner.pings == 2; });  // exploring pinged +80 and +70, aimed at +53
  advance(h.now, 2000, 5, [&h](uint32_t now) { h.explorer.survey(now, Explorer::SONAR_SWEEP, 0); });
  const int expected[8] = {LEFT_CORNER_DEG, LEFT_DEG, RIGHT_DEG, FRONT_RIGHT_DEG, FRONT_DEG, FRONT_LEFT_DEG, LEFT_DEG, LEFT_DEG};
  TEST_ASSERT_TRUE(h.scanner.pingAngles.size() >= 8);
  for (int i = 0; i < 8; i++) TEST_ASSERT_EQUAL_INT(expected[i], h.scanner.pingAngles[i]);
}

// Taking over an exploring sweep that has only aimed at its first corner,
// manual mode goes on from the flank bearing beside it, the same way, and
// still waits out the first aim's settle: nothing was known of where the
// servo pointed, so a mid-swing reading would have reported a wrong
// distanceLeft.
void test_manual_sweep_skips_the_corner_it_was_aimed_at(void) {
  Harness h;
  advance(h.now, 2000, 5, [&h](uint32_t now) { h.explorer.survey(now, Explorer::SONAR_SWEEP, 0); });
  for (int angle : h.scanner.pingAngles) {
    TEST_ASSERT_NOT_EQUAL(LEFT_CORNER_DEG, angle);
    TEST_ASSERT_NOT_EQUAL(RIGHT_CORNER_DEG, angle);
  }
  const int expected[5] = {LEFT_DEG, FRONT_LEFT_DEG, FRONT_DEG, FRONT_RIGHT_DEG, RIGHT_DEG};
  TEST_ASSERT_TRUE(h.scanner.pingAngles.size() >= 5);
  for (int i = 0; i < 5; i++) TEST_ASSERT_EQUAL_INT(expected[i], h.scanner.pingAngles[i]);
  const ExploreParams params;
  const uint32_t worstSettle = params.servoBaseMs + static_cast<uint32_t>(params.servoMsPerDeg * hardware::SERVO_MAX_DEG);
  TEST_ASSERT_TRUE(h.scanner.pingTimes[0] >= worstSettle);
}

// --- the corner looks ---------------------------------------------------------

// Something `lateralCm` out to the side of the sensor, seen from the servo
// angle `servoDeg`: what the sonar reads there.
void atLateral(FakeScanner& scanner, int servoDeg, float lateralCm) {
  scanner.range[servoDeg] = lateralCm / sinf(abs(servoDeg - FRONT_DEG) * kinematics::PI_F / 180.0f);
}

// The pings from just after `fromMs` to `toMs`, both on the harness's clock.
std::vector<int> pingsBetween(const Harness& h, uint32_t fromMs, uint32_t toMs) {
  std::vector<int> angles;
  for (size_t i = 0; i < h.scanner.pingTimes.size(); i++) {
    if (h.scanner.pingTimes[i] > fromMs && h.scanner.pingTimes[i] <= toMs) angles.push_back(h.scanner.pingAngles[i]);
  }
  return angles;
}

// Driving straight on, what reaches a front corner was ahead, where the
// sweep before and the weave looked, so the sweep after a cruise measures the nine
// points alone, and its log line has no corner readings. After any other
// motion (here the wander a capped cruise ends with) the corners are looked
// at again.
void test_the_sweep_after_a_cruise_leaves_out_the_corners(void) {
  Harness h;
  h.closing(10.0f);
  TEST_ASSERT_TRUE(h.runUntil(8000, [&h] { return h.rotationsBetweenCruises() >= 0; }));
  const int cruiseEnd = h.indexOf(STOP, h.indexOf(MOVE_FORWARD));
  const int wander = h.indexWhere(isRotation, cruiseEnd);
  const int nextCruise = h.indexOf(MOVE_FORWARD, wander);
  TEST_ASSERT_TRUE(cruiseEnd > 0 && wander > cruiseEnd && nextCruise > wander);

  const std::vector<int> afterCruise = pingsBetween(h, h.motionTimes[cruiseEnd], h.motionTimes[wander]);
  TEST_ASSERT_EQUAL_UINT(9, afterCruise.size());
  TEST_ASSERT_FALSE(pingedAt(afterCruise, LEFT_CORNER_DEG) || pingedAt(afterCruise, RIGHT_CORNER_DEG));
  TEST_ASSERT_TRUE(logged(h.log, "Sweep (cm): L "));

  const std::vector<int> afterTurn = pingsBetween(h, h.motionTimes[wander], h.motionTimes[nextCruise]);
  TEST_ASSERT_TRUE(pingedAt(afterTurn, LEFT_CORNER_DEG) && pingedAt(afterTurn, RIGHT_CORNER_DEG));
}

// cornerDeg is clamped to the servo's safe reach, and no more than
// sweepOuterDeg turns the corner looks off: the bench's way out if the
// sensor hears its own chassis there.
void test_corner_looks_stay_in_the_servos_reach_and_can_be_turned_off(void) {
  ExploreParams far;
  far.cornerDeg = 95;
  Harness wide(far);
  wide.run(1500);
  TEST_ASSERT_EQUAL_INT(LEFT_CORNER_DEG, wide.scanner.pingAngles.front());
  for (int angle : wide.scanner.pingAngles) {
    TEST_ASSERT_TRUE(angle >= LEFT_CORNER_DEG && angle <= RIGHT_CORNER_DEG);
  }

  ExploreParams off;
  off.cornerDeg = off.sweepOuterDeg;
  Harness h(off);
  TEST_ASSERT_TRUE(h.runUntil(3000, [&h] { return h.firstMotion() != STOP; }));
  TEST_ASSERT_EQUAL_UINT(9, h.scanner.pingAngles.size());
  TEST_ASSERT_EQUAL_INT(LEFT_DEG, h.scanner.pingAngles.front());
  TEST_ASSERT_EQUAL_INT(RIGHT_DEG, h.scanner.pingAngles.back());
}

// A chair leg beside a front corner, more than 78 degrees off the sensor, is
// out of the flank's cone, and driving on put the corner into it. Within
// cornerMarginCm of the side the corner look now blocks the path. The post
// makes its side tight and the other flank, 14 cm out, is tight too, so
// with no room to strafe the rover turns, and says where it was blocked.
void test_a_post_by_a_front_corner_blocks_the_path(void) {
  for (int side = +1; side >= -1; side -= 2) {
    Harness h;
    atLateral(h.scanner, side > 0 ? LEFT_CORNER_DEG : RIGHT_CORNER_DEG, 9.0f);
    atLateral(h.scanner, side > 0 ? RIGHT_DEG : LEFT_DEG, 14.0f);
    h.run(3000);
    TEST_ASSERT_TRUE(isRotation(h.firstMotion()));
    TEST_ASSERT_TRUE(logged(h.log, side > 0 ? "the path is blocked at +80 deg" : "the path is blocked at -80 deg"));
  }
}

// ...but one further out, which driving straight on passes, does not.
void test_a_post_further_out_from_the_corner_does_not_block(void) {
  Harness h;
  atLateral(h.scanner, LEFT_CORNER_DEG, 11.0f);
  atLateral(h.scanner, RIGHT_DEG, 14.0f);
  h.run(3000);
  TEST_ASSERT_EQUAL_INT(MOVE_FORWARD, h.firstMotion());
}

// A wall beside the rover reads as near sideways at the flank bearing as at
// the corner: it runs along the rover's side, so the rover drives along it.
// Only a post, nearer the side than what the flank sees, blocks.
void test_a_wall_by_a_front_corner_is_driven_along(void) {
  Harness h;
  atLateral(h.scanner, LEFT_CORNER_DEG, 9.0f);
  atLateral(h.scanner, LEFT_DEG, 9.0f);
  atLateral(h.scanner, RIGHT_DEG, 18.0f);
  h.run(3000);
  TEST_ASSERT_EQUAL_INT(MOVE_FORWARD, h.firstMotion());
}

// A corner look says where the rover is only until it drives on: after a
// cruise, a post the corner saw is beside the chassis or behind it. So the
// sweep after the cruise, which leaves the corners out, never reads the old
// one: here it would have made the wander a sidestep.
void test_a_corner_look_from_before_a_cruise_is_never_read_again(void) {
  Harness h;
  atLateral(h.scanner, LEFT_CORNER_DEG, 14.0f);  // tight to rotate beside, not to drive past
  h.closing(10.0f);
  h.run(8000);
  TEST_ASSERT_TRUE(h.rotationsBetweenCruises() > 0);
  TEST_ASSERT_EQUAL_UINT(0, h.strafes().size());
}

// What the corner looks see is beside the rover, no opening a turn could
// face, so they never weigh in the sides' averages: blocked ahead and the
// same on both sides but one corner, further out, the rover turns the same
// way as with that corner on the other side.
void test_the_corner_looks_never_weigh_in_the_turn(void) {
  MoveCode first[2];
  for (int i = 0; i < 2; i++) {
    Harness h;
    h.scanner.setArc(64, 116, 30.0f);
    h.scanner.range[i == 0 ? RIGHT_CORNER_DEG : LEFT_CORNER_DEG] = 100.0f;  // past every heading's path
    h.run(3000);
    first[i] = h.firstMotion();
  }
  TEST_ASSERT_TRUE(isRotation(first[0]));
  TEST_ASSERT_EQUAL_INT(first[0], first[1]);
}

// But a post by a front corner is ahead of the rover turned toward it, so it
// closes the headings on its side it would be in the path of. Here a post
// by the left corner, 18 cm out (no room to strafe toward it), closes the
// left, and the right opens at -53, so the rover turns right. A post by the
// right corner closes the right too; with no opening either side the more
// open side on average wins, and the rover turns left, away from it.
void test_a_post_by_a_front_corner_closes_the_headings_on_its_side(void) {
  MoveCode first[2];
  for (int post = 0; post < 2; post++) {
    Harness h;
    setPoints(h.scanner, {400, 400, 25, 30, 30, 30, 100, 100, 100});
    if (post) atLateral(h.scanner, RIGHT_CORNER_DEG, 9.0f);
    atLateral(h.scanner, LEFT_CORNER_DEG, 18.0f);
    h.run(3000);
    first[post] = h.firstMotion();
  }
  TEST_ASSERT_EQUAL_INT(ROTATE_CLOCKWISE, first[0]);
  TEST_ASSERT_EQUAL_INT(ROTATE_COUNTERCLOCKWISE, first[1]);
}

// Inside the chassis's line nothing runs along the side: a leg there is a
// post whatever the flank hears just beyond it, here the walls of a passage
// 10.5 cm out each side.
void test_a_post_inside_the_chassis_line_blocks_beside_a_wall(void) {
  Harness h;
  atLateral(h.scanner, LEFT_DEG, 10.5f);
  atLateral(h.scanner, RIGHT_DEG, 10.5f);
  atLateral(h.scanner, RIGHT_CORNER_DEG, 10.5f);
  atLateral(h.scanner, LEFT_CORNER_DEG, 7.0f);
  h.run(3000);
  TEST_ASSERT_TRUE(isRotation(h.firstMotion()));
  TEST_ASSERT_TRUE(logged(h.log, "the path is blocked at +80 deg"));
}

// --- cruising ----------------------------------------------------------------

void test_open_space_cruises_forward_on_a_short_lease(void) {
  Harness h;
  h.run(3000);
  TEST_ASSERT_EQUAL_INT(MOVE_FORWARD, h.firstMotion());
  for (const Explorer::Motion& m : h.motions) {
    if (m.move == MOVE_FORWARD) TEST_ASSERT_EQUAL_INT(ExploreParams().cruiseLeaseMs, m.durationMs);
  }
}

// The old code drove a blind 750 ms hop after every scan. Now anything that
// appears in the rover's path ends the cruise at the next look.
void test_obstacle_appearing_mid_cruise_stops_the_rover(void) {
  Harness h;
  uint32_t appearedAt = 0;
  h.onMotion = [&](const Explorer::Motion& m) {
    if (m.move == MOVE_FORWARD && appearedAt == 0) {
      appearedAt = h.now;
      h.scanner.setArc(60, 120, 20.0f);
    }
  };
  h.run(4000);
  TEST_ASSERT_TRUE(appearedAt > 0);
  bool stopped = false;
  for (size_t i = 0; i < h.motions.size(); i++) {
    if (h.motionTimes[i] > appearedAt && h.motions[i].move == STOP) {
      TEST_ASSERT_TRUE(h.motionTimes[i] - appearedAt <= 600);
      stopped = true;
      break;
    }
  }
  TEST_ASSERT_TRUE(stopped);
}

// Hysteresis: a cruise continues through readings between STOP and GO.
void test_cruise_continues_between_the_stop_and_go_thresholds(void) {
  const ExploreParams params;
  Harness h;
  bool closed = false;
  h.onMotion = [&](const Explorer::Motion& m) {
    if (m.move == MOVE_FORWARD && !closed) {
      closed = true;
      h.scanner.setArc(60, 120, (params.stopCm + params.goCm) / 2);
    }
  };
  h.run(2000);
  TEST_ASSERT_EQUAL_INT(Explorer::CRUISE, h.explorer.phase());
}

// A 40 cm corridor: walls 20 cm to each side read ~21 cm at the +-70 degree
// bearings. Testing the ray instead of the path made the old code reverse out
// of every passage narrower than ~56 cm, forever.
void test_corridor_is_entered_not_backed_out_of(void) {
  Harness h;
  h.scanner.setArc(0, 40, 21.3f);     // left wall
  h.scanner.setArc(41, 69, 34.9f);    // left wall seen at 35 degrees
  h.scanner.setArc(111, 139, 34.9f);  // right wall seen at 35 degrees
  h.scanner.setArc(140, 180, 21.3f);  // right wall
  h.run(3000);
  TEST_ASSERT_EQUAL_INT(MOVE_FORWARD, h.firstMotion());
  TEST_ASSERT_EQUAL_INT(0, h.countBeforeFirstForward(MOVE_BACKWARD));
}

// ...and the converse: the path is the chassis width plus a margin, wherever
// a bearing sees into it, not just the front ray. Something at the 35-degree
// bearings that is inside it blocks a cruise as surely as a wall ahead, and
// the rover turns away from it.
void test_obstacle_in_the_path_at_a_diagonal_blocks_the_cruise(void) {
  // 18 cm at 35 degrees is 10 cm to the side: inside the margin. 12 cm is
  // 7 cm to the side: inside the chassis itself.
  const float distances[2] = {18.0f, 12.0f};
  for (float cm : distances) {
    Harness left;
    left.scanner.setArc(50, 60, cm);  // front-left
    left.run(3000);
    TEST_ASSERT_EQUAL_INT(ROTATE_CLOCKWISE, left.firstMotion());

    Harness right;
    right.scanner.setArc(120, 130, cm);  // front-right
    right.run(3000);
    TEST_ASSERT_EQUAL_INT(ROTATE_COUNTERCLOCKWISE, right.firstMotion());
  }
}

// A thin leg between two bearings: at 18 degrees, 30 cm off, it is 9 cm to
// the side, in the path; at 53 degrees, 14 cm off, 11 cm to the side and
// 8 cm ahead, by a front corner. The five bearings alone hear past both and
// drive into them.
void test_obstacle_between_the_bearings_blocks_the_cruise(void) {
  struct Leg {
    int fromServo, toServo;
    float cm;
  };
  const Leg legs[2] = {{68, 76, 30.0f}, {34, 40, 14.0f}};
  for (const Leg& leg : legs) {
    Harness fine;
    fine.scanner.setArc(leg.fromServo, leg.toServo, leg.cm);
    fine.run(3000);
    TEST_ASSERT_EQUAL_INT(ROTATE_CLOCKWISE, fine.firstMotion());

    ExploreParams bearingsOnly;
    bearingsOnly.sweepStepDeg = 35;
    Harness coarse(bearingsOnly);
    coarse.scanner.setArc(leg.fromServo, leg.toServo, leg.cm);
    coarse.run(3000);
    TEST_ASSERT_EQUAL_INT(MOVE_FORWARD, coarse.firstMotion());
  }
}

// An obstacle does not vanish as the rover closes on it: a near echo turning
// into silence is a deflection off an angled surface, not open space.
void test_vanishing_near_echo_ends_the_cruise(void) {
  Harness h;
  h.scanner.setArc(60, 120, 50.0f);
  bool vanished = false;
  h.onMotion = [&](const Explorer::Motion& m) {
    if (m.move == MOVE_FORWARD && !vanished) {
      vanished = true;
      h.scanner.setArc(60, 120, -1.0f);
    }
  };
  h.run(3000);
  TEST_ASSERT_TRUE(vanished);
  // The motion after the first forward is the STOP that ends the cruise, not
  // a lease renewal, and it comes well before the cruise cap could.
  const int first = h.indexOf(MOVE_FORWARD);
  TEST_ASSERT_TRUE(first >= 0);
  TEST_ASSERT_EQUAL_INT(STOP, h.motions[first + 1].move);
  TEST_ASSERT_TRUE(h.motionTimes[first + 1] - h.motionTimes[first] < static_cast<uint32_t>(ExploreParams().suspectWindowMs));
}

// A front reading that stops shrinking while driving forward: wheels held by
// something below the beam. The old code pushed against it indefinitely.
void test_stuck_below_the_beam_backs_off_and_turns_away(void) {
  Harness h;
  h.scanner.setArc(60, 120, 150.0f);  // a far wall...
  h.closing(25.0f);                   // ...that gets closer for a while,
  h.closeForMs = 600;                 // until the wheels are held
  h.run(6000);
  const int firstBackward = h.indexOf(MOVE_BACKWARD);
  TEST_ASSERT_TRUE(firstBackward > 0);
  TEST_ASSERT_TRUE(h.motions[firstBackward].durationMs <= ExploreParams().backoffMaxMs);

  int turnSteps = 0;
  for (size_t i = firstBackward + 1; i < h.motions.size() && h.motions[i].move != MOVE_FORWARD; i++) {
    if (isRotation(h.motions[i].move)) turnSteps++;
  }
  TEST_ASSERT_TRUE(turnSteps >= ExploreParams().stuckTurnSteps);
}

// A chair leg leaving the cone makes the front reading jump to the wall behind
// it. That is progress, not a stuck rover: counting any reading that failed to
// shrink as "stuck" sent the rover into false escapes all over a furnished room.
void test_front_reading_that_grows_is_not_stuck(void) {
  Harness h;
  h.scanner.setArc(60, 120, 80.0f);  // a leg ahead
  h.closing(25.0f);
  bool passed = false;
  h.onMotion = [&](const Explorer::Motion& m) {
    if (m.move == MOVE_FORWARD && !passed && h.forwardRunMs >= 600) {
      passed = true;
      h.scanner.setArc(60, 120, 250.0f);  // the leg leaves the cone: the wall behind
    }
  };
  // Up to the cruise cap and before the wander that follows it, nothing but
  // cruising: no escape backoff, no escape turn.
  h.run(3400);
  TEST_ASSERT_TRUE(passed);
  TEST_ASSERT_EQUAL_INT(0, h.count(MOVE_BACKWARD));
  TEST_ASSERT_EQUAL_INT(0, h.rotations());
}

// A sensor that dies mid-cruise hears nothing at every look. It must not keep
// renewing the lease until the cruise cap: silentCruiseLooks silent looks in
// a row end the cruise, so only the ones before the last renew it. Counted,
// not timed: a time limit loose enough for the weave's servo moves let the
// rover drive blind for twice as many looks.
void test_sensor_dying_mid_cruise_stops_within_a_weave(void) {
  Harness h;
  int renewals = -1;  // the forward that starts the cruise renews nothing
  h.onMotion = [&](const Explorer::Motion& m) {
    if (m.move != MOVE_FORWARD) return;
    if (renewals < 0) h.scanner.setAll(-1.0f);  // dies as the cruise starts
    renewals++;
  };
  TEST_ASSERT_TRUE(h.runUntil(30000, [&h] { return h.explorer.phase() == Explorer::HALTED; }));
  TEST_ASSERT_EQUAL_INT(ExploreParams().silentCruiseLooks - 1, renewals);
  TEST_ASSERT_EQUAL_STRING("sensor silent", h.explorer.haltReason());
}

// --- turning -----------------------------------------------------------------

// Answering a wall ahead with reverse, then forward once past the threshold,
// livelocked: zero degrees turned, for ever. Now it turns until the way is
// clear, then drives on.
void test_wall_ahead_turns_until_clear_then_drives_on(void) {
  Harness h;
  h.scanner.setArc(60, 120, 30.0f);
  int turns = 0;
  h.onMotion = [&](const Explorer::Motion& m) {
    if (isRotation(m.move) && ++turns == 3) h.scanner.setAll(200.0f);  // turned away from the wall
  };
  h.run(15000);
  TEST_ASSERT_TRUE(isRotation(h.firstMotion()));
  // Nothing driven yet, so nothing to reverse over.
  TEST_ASSERT_EQUAL_INT(0, h.countBeforeFirstForward(MOVE_BACKWARD));
  TEST_ASSERT_TRUE(h.count(MOVE_FORWARD) > 0);
  assertMovesRunTheirCourse(h);
}

// "Clear" ends a turn only twice in a row, and only beyond goCm: one stray long
// reading (a beam slipping past an edge) or a wall still between stopCm and
// goCm is no way out, and the sweep it started would only find the wall again.
void test_turn_needs_the_front_clear_beyond_go_twice_in_a_row(void) {
  Harness h;
  h.scanner.setArc(60, 120, 30.0f);  // ahead, between stopCm and goCm
  bool turning = false;
  h.onMotion = [&](const Explorer::Motion& m) {
    if (isRotation(m.move)) turning = true;
  };
  TEST_ASSERT_TRUE(advanceUntil(h.now, 3000, 5, [&h](uint32_t) { h.step(); }, [&] { return turning; }));

  // One look reads clear and the next the wall, twice over: two clear looks,
  // but never two in a row. Every look after them reads the wall.
  const size_t aims = h.scanner.aims.size();
  for (int clear = 0; clear < 2; clear++) {
    for (float cm : {200.0f, 30.0f}) {
      h.scanner.setArc(60, 120, cm);
      const int pings = h.scanner.pings;
      TEST_ASSERT_TRUE(advanceUntil(h.now, 1000, 5, [&h](uint32_t) { h.step(); }, [&] { return h.scanner.pings > pings; }));
    }
  }

  // No sweep starts: it would aim at the outer bearings first.
  h.run(1500);
  for (size_t i = aims; i < h.scanner.aims.size(); i++) {
    const int aim = h.scanner.aims[i];
    TEST_ASSERT_TRUE_MESSAGE(aim != LEFT_DEG && aim != RIGHT_DEG, "the turn ended: a sweep started");
  }
}

void test_turns_toward_the_more_open_side(void) {
  Harness left;
  left.scanner.setArc(60, 120, 30.0f);
  left.scanner.setArc(121, 180, 25.0f);  // right side close
  left.run(3000);
  TEST_ASSERT_EQUAL_INT(ROTATE_COUNTERCLOCKWISE, left.firstMotion());

  Harness right;
  right.scanner.setArc(60, 120, 30.0f);
  right.scanner.setArc(0, 59, 25.0f);  // left side close
  right.run(3000);
  TEST_ASSERT_EQUAL_INT(ROTATE_CLOCKWISE, right.firstMotion());
}

// The turn goes toward where the rover fits soonest: its review found this
// wrong twice, first choosing by the mean of each side's readings, then by
// the first far reading. Each world below is blocked ahead, and is run both
// ways round, so each side has its turn as the right answer.
//
// - A gap one reading wide (100 cm between readings of 20) is no opening at
//   any of the four places each side, against a side that opens at 53
//   degrees: the rover would not fit through it.
// - A side that opens at 53 degrees wins against one that opens only at 70,
//   however far the 70 reads (400 cm at 53 and 70): by the mean of their
//   readings, that side would win.
// - A post 10 cm off the nose on the right (at -18) does not close the left,
//   which opens at 53: facing there, the post is more than 70 degrees round,
//   beside the rover, not in its way. The right, more open on average past
//   the post, never opens.
void test_turns_toward_the_nearer_way_the_rover_fits(void) {
  for (int gap = 1; gap <= 4; gap++) {
    float narrowLeft[9] = {20, 20, 20, 20, 30, 30, 150, 150, 150};
    narrowLeft[4 - gap] = 100;
    assertFirstTurnBothWays(narrowLeft, ROTATE_CLOCKWISE, "away from the gap too narrow to pass");
  }
  assertFirstTurnBothWays({400, 400, 25, 30, 30, 30, 100, 100, 100}, ROTATE_CLOCKWISE, "toward the nearer opening");
  assertFirstTurnBothWays({100, 100, 100, 30, 30, 10, 150, 150, 150}, ROTATE_COUNTERCLOCKWISE,
                          "a post beside a heading is not in its way");
}

// Where both sides open as near (at 53 degrees, here), the side more open on
// average wins, each reading counting for at most turnCompareCapCm. Uncapped,
// one far echo on the left (400 cm at 70) would outweigh a right side open
// for 130 cm at every point.
void test_one_far_reading_cannot_outvote_a_more_open_side(void) {
  Harness h;
  setPoints(h.scanner, {400, 100, 100, 30, 30, 30, 130, 130, 130});
  h.run(3000);
  TEST_ASSERT_EQUAL_INT(ROTATE_CLOCKWISE, h.firstMotion());
}

// Choosing a side reads every point each side of straight ahead. Here the
// bearings alone open both sides at 35 degrees and favour the left (120 cm
// at 35 and 70, against 100), but the points between them close the left (a
// box at +53, 20 cm off, and the near readings at +-18 in the way at 35)
// and open the right at -53, so the rover turns right.
void test_turn_choice_reads_the_points_between_the_bearings(void) {
  struct World {
    static void set(FakeScanner& scanner) {
      scanner.setArc(60, 120, 30.0f);    // blocked ahead, +-18 degrees too
      scanner.setArc(0, 28, 120.0f);     // +70
      scanner.setArc(29, 40, 20.0f);     // +53: a box
      scanner.setArc(41, 59, 120.0f);    // +35
      scanner.setArc(121, 139, 100.0f);  // -35
      scanner.setArc(140, 151, 150.0f);  // -53
      scanner.setArc(152, 180, 100.0f);  // -70
    }
  };
  Harness fine;
  World::set(fine.scanner);
  fine.run(3000);
  TEST_ASSERT_EQUAL_INT(ROTATE_CLOCKWISE, fine.firstMotion());

  ExploreParams bearingsOnly;
  bearingsOnly.sweepStepDeg = 35;
  Harness coarse(bearingsOnly);
  World::set(coarse.scanner);
  coarse.run(3000);
  TEST_ASSERT_EQUAL_INT(ROTATE_COUNTERCLOCKWISE, coarse.firstMotion());
}

// Re-choosing the direction on every look makes a rover dither in a corner:
// left looks better, then right, then left. It keeps the direction it chose.
void test_turn_direction_is_kept_until_the_way_is_clear(void) {
  Harness h;
  h.scanner.setArc(60, 120, 30.0f);
  h.scanner.setArc(121, 180, 25.0f);  // right close: commits to turning left
  int turns = 0;
  h.onMotion = [&](const Explorer::Motion& m) {
    if (!isRotation(m.move)) return;
    turns++;
    if (turns == 1) {
      // The front clears, so the turn ends and a fresh sweep decides again,
      // with the path still blocked at front-right and the left now looking
      // worse than the right.
      h.scanner.setAll(200.0f);
      h.scanner.setArc(0, 69, 25.0f);
      h.scanner.setArc(111, 139, 18.0f);
    }
    if (turns == 4) h.scanner.setAll(200.0f);
  };
  h.run(15000);
  TEST_ASSERT_TRUE(h.count(MOVE_FORWARD) > 0);
  TEST_ASSERT_EQUAL_INT(0, h.countBeforeFirstForward(ROTATE_CLOCKWISE));
}

// A long enough cruise forgets the committed direction: the corner it was
// turning out of is behind the rover.
void test_long_cruise_forgets_the_turn_direction(void) {
  const ExploreParams params;
  Harness h;
  h.scanner.setArc(60, 120, 30.0f);
  h.scanner.setArc(121, 180, 25.0f);  // right close: commits to the left
  h.closing(10.0f);
  int stage = 0;
  h.onMotion = [&](const Explorer::Motion& m) {
    if (stage == 0 && isRotation(m.move)) {
      stage = 1;
      h.scanner.setAll(200.0f);  // clear: cruise
    } else if (stage == 1 && m.move == MOVE_FORWARD &&
               h.forwardRunMs >= static_cast<uint32_t>(params.commitReleaseMs + 200)) {
      stage = 2;  // after a long cruise, blocked with the left side closer
      h.scanner.setArc(60, 120, 30.0f);
      h.scanner.setArc(0, 59, 25.0f);
    }
  };
  h.run(10000);
  TEST_ASSERT_EQUAL_INT(2, stage);
  const int turnAfter = h.indexWhere(isRotation, h.indexOf(MOVE_FORWARD));
  TEST_ASSERT_TRUE(turnAfter > 0);
  TEST_ASSERT_EQUAL_INT(ROTATE_CLOCKWISE, h.motions[turnAfter].move);
}

// Getting stuck repeatedly at the same wide, low obstacle must turn further
// each time, in the same direction. Resetting on every stuck made the rover
// ping-pong in front of it.
void test_repeated_stucks_turn_further_the_same_way(void) {
  // The longest escape alone must fit inside a full circle of turning, or
  // every escape at the cap would end halted "boxed in".
  const ExploreParams params;
  TEST_ASSERT_TRUE(params.stuckTurnSteps * params.maxStuckMultiplier <= params.maxTurnSteps);

  Harness h;
  h.scanner.setArc(60, 120, 150.0f);  // held after a short drive, every cruise
  h.closing(25.0f);
  h.closeForMs = 600;
  // Three escapes, of one, two and three times stuckTurnSteps, fit inside the
  // maxTurnSteps circle together; a fourth would pass it and halt the rover,
  // after which a retry may start afresh in either direction.
  h.run(20000);
  std::vector<int> escapeTurns;
  MoveCode direction = STOP;
  int turnSteps = 0;
  bool afterBackoff = false;
  for (const Explorer::Motion& m : h.motions) {
    if (m.move == MOVE_BACKWARD) {
      afterBackoff = true;
      turnSteps = 0;
    } else if (afterBackoff && isRotation(m.move)) {
      if (direction == STOP) direction = m.move;
      TEST_ASSERT_EQUAL_INT(direction, m.move);
      turnSteps++;
    } else if (afterBackoff && m.move == MOVE_FORWARD) {
      escapeTurns.push_back(turnSteps);
      afterBackoff = false;
    }
  }
  TEST_ASSERT_TRUE(escapeTurns.size() >= 2);
  TEST_ASSERT_TRUE(escapeTurns[1] > escapeTurns[0]);
}

// The weave looks at +-25 degrees, which a sweep does not measure. When it is
// what stopped the cruise, the rover turns one step away before driving on,
// instead of hopping straight back into it.
void test_side_stop_turns_one_step_away(void) {
  struct Case {
    int fromDeg, toDeg;  // in the path at one weave angle only
    MoveCode away;
  };
  const Case cases[2] = {
      {62, 68, ROTATE_CLOCKWISE},          // +25: on the left
      {112, 118, ROTATE_COUNTERCLOCKWISE}, // -25: on the right
  };
  for (const Case& c : cases) {
    Harness h;
    h.scanner.setArc(c.fromDeg, c.toDeg, 20.0f);
    h.run(6000);
    const int firstForward = h.indexOf(MOVE_FORWARD);
    TEST_ASSERT_TRUE(firstForward >= 0);
    // The weave look ended the cruise, not the stuck check: the front never
    // changes in this world, and the escape that follows a stuck turns
    // whichever way the tie-breaker says, which can match by chance.
    const int stop = h.indexOf(STOP, firstForward);
    TEST_ASSERT_TRUE(stop > firstForward);
    TEST_ASSERT_TRUE(h.motionTimes[stop] - h.motionTimes[firstForward] < static_cast<uint32_t>(ExploreParams().stuckWindowMs));
    const int next = h.indexWhere([](MoveCode m) { return m != MOVE_FORWARD && m != STOP; }, firstForward);
    TEST_ASSERT_TRUE(next > 0);
    TEST_ASSERT_EQUAL_INT(c.away, h.motions[next].move);
  }
}

// How a cruise ended speaks for the decision right after it, and no later
// one. A side stop kept past the wander that a silent sweep makes turned the
// rover one step more, away from where the obstacle had been before the
// wander changed the heading.
void test_how_a_cruise_ended_counts_for_one_decision_only(void) {
  Harness h;
  h.scanner.setArc(62, 68, 20.0f);  // ends the cruise at the +25 look
  int stage = 0;
  h.onMotion = [&](const Explorer::Motion& m) {
    if (stage == 0 && m.move == MOVE_FORWARD) {
      stage = 1;
    } else if (stage == 1 && m.move == STOP) {
      stage = 2;
      h.scanner.setAll(-1.0f);  // the sweep after the cruise hears nothing
    } else if (stage == 2 && isRotation(m.move)) {
      stage = 3;
      h.scanner.setAll(200.0f);  // and after that the way is open
    }
  };
  h.run(8000);
  TEST_ASSERT_EQUAL_INT(3, stage);
  // From the first cruise to the next: the wander's steps and no more.
  const int rotations = h.rotationsBetweenCruises();
  TEST_ASSERT_TRUE_MESSAGE(rotations >= 0, "never drove on");
  TEST_ASSERT_EQUAL_INT(ExploreParams().wanderSteps, rotations);
}

// A cruise that nothing stopped ends at the cap, and the rover then turns a
// couple of steps before driving on: coverage, and a bound on pushing against
// something the sonar cannot see.
void test_capped_cruise_is_followed_by_a_short_wander(void) {
  Harness h;
  h.closing(10.0f);
  h.run(8000);
  const int rotations = h.rotationsBetweenCruises();
  TEST_ASSERT_TRUE_MESSAGE(rotations >= 0, "never drove on");
  TEST_ASSERT_EQUAL_INT(ExploreParams().wanderSteps, rotations);
}

// In a corridor too narrow to rotate in, the optional turns (the wander after
// a long cruise) are skipped: rotating would swing a corner into a wall.
void test_no_optional_rotation_where_there_is_no_room(void) {
  Harness h;
  narrowCorridor(h.scanner);
  h.closing(10.0f, 70, 110);  // a far end that slowly gets closer
  h.run(8000);
  TEST_ASSERT_TRUE(h.count(MOVE_FORWARD) > 0);
  TEST_ASSERT_EQUAL_INT(0, h.rotations());
}

// --- sidestepping ------------------------------------------------------------

// Rotating in place swings the corners out; with a wall too close on one side
// the mecanum wheels strafe away from it first.
void test_flank_too_close_to_rotate_strafes_away_first(void) {
  Harness h;
  h.scanner.setArc(60, 120, 30.0f);
  h.scanner.setArc(0, 30, 12.0f);  // left wall ~11 cm to the side
  h.run(3000);
  TEST_ASSERT_EQUAL_INT(MOVE_RIGHT, h.firstMotion());
}

// ...but only toward a flank with room to spare. One that clears the corners'
// swing by less than sidestepRoomMarginCm leaves the rover no room to rotate
// once it has strafed there: a wasted strafe toward a wall.
void test_no_sidestep_toward_a_flank_without_room_to_spare(void) {
  Harness h;
  h.scanner.setArc(60, 120, 30.0f);
  h.scanner.setArc(0, 30, 12.0f);     // left wall ~11 cm to the side
  h.scanner.setArc(150, 180, 19.0f);  // right ~18 cm: past 16, inside 16 + 5
  h.run(3000);
  TEST_ASSERT_EQUAL_INT(0, static_cast<int>(h.strafes().size()));
}

// Converging on a wall with the way ahead clear: step away from it.
void test_converging_on_a_wall_steps_away_from_it(void) {
  Harness h;
  h.scanner.setArc(0, 30, 12.0f);  // left wall ~11 cm to the side, front clear
  h.run(3000);
  TEST_ASSERT_EQUAL_INT(MOVE_RIGHT, h.firstMotion());
}

// A post by a front corner makes that side as tight as a wall would, though
// the flank hears nothing there: blocked ahead, the rover strafes away from
// it, as from a near wall, rather than turn beside it.
void test_a_post_by_a_front_corner_is_strafed_away_from(void) {
  Harness h;
  h.scanner.setArc(60, 120, 30.0f);
  atLateral(h.scanner, RIGHT_CORNER_DEG, 12.0f);
  h.run(3000);
  TEST_ASSERT_EQUAL_INT(MOVE_LEFT, h.firstMotion());
}

// ...and the rover never strafes toward one that would leave it too little
// room to rotate there.
void test_no_sidestep_toward_a_post_by_a_front_corner(void) {
  Harness h;
  h.scanner.setArc(60, 120, 30.0f);
  h.scanner.setArc(0, 30, 12.0f);                 // left wall ~11 cm to the side
  atLateral(h.scanner, RIGHT_CORNER_DEG, 18.0f);  // the right flank open, a post by its corner
  h.run(3000);
  TEST_ASSERT_EQUAL_UINT(0, h.strafes().size());
}

// With the way ahead clear, a post near the side by a front corner is
// stepped away from, as a converging wall is.
void test_a_post_near_the_side_by_a_front_corner_is_stepped_away_from(void) {
  Harness h;
  atLateral(h.scanner, LEFT_CORNER_DEG, 11.0f);
  h.run(3000);
  TEST_ASSERT_EQUAL_INT(MOVE_RIGHT, h.firstMotion());
}

// Whether MOVE_LEFT carries the rover toward what the scanner calls left is
// unverified wiring. If a sidestep brings the flank it left closer, the next
// sidestep goes the other way instead of pinning the rover to the wall.
void test_sidestep_that_went_the_wrong_way_flips_direction(void) {
  Harness h;
  blockedBesideLeftWall(h.scanner);
  int sidesteps = 0;
  h.onMotion = [&](const Explorer::Motion& m) {
    if (m.move != MOVE_LEFT && m.move != MOVE_RIGHT) return;
    if (++sidesteps == 1) {
      // The "right" strafe actually carried it left: closer to the left
      // wall, further from the right.
      h.scanner.setArc(0, 30, 9.0f);
      h.scanner.setArc(150, 180, 84.0f);
    }
  };
  h.run(6000);
  const std::vector<MoveCode> strafes = h.strafes();
  TEST_ASSERT_TRUE(strafes.size() >= 2);
  TEST_ASSERT_EQUAL_INT(MOVE_RIGHT, strafes[0]);
  TEST_ASSERT_EQUAL_INT(MOVE_LEFT, strafes[1]);
  assertMovesRunTheirCourse(h);
}

// ...and so when a post by a front corner chose the strafe, its flank
// hearing nothing: the post coming nearer is the wrong way too.
void test_sidestep_from_a_corner_post_that_went_the_wrong_way_flips_direction(void) {
  Harness h;
  h.scanner.setArc(60, 120, 30.0f);
  h.scanner.range[RIGHT_DEG] = -1.0f;
  atLateral(h.scanner, RIGHT_CORNER_DEG, 13.0f);
  atLateral(h.scanner, LEFT_DEG, 30.0f);
  int sidesteps = 0;
  h.onMotion = [&](const Explorer::Motion& m) {
    if (m.move != MOVE_LEFT && m.move != MOVE_RIGHT) return;
    if (++sidesteps == 1) {
      atLateral(h.scanner, RIGHT_CORNER_DEG, 9.0f);  // the "left" strafe went right
      atLateral(h.scanner, LEFT_DEG, 35.0f);
    }
  };
  h.run(6000);
  const std::vector<MoveCode> strafes = h.strafes();
  TEST_ASSERT_TRUE(strafes.size() >= 2);
  TEST_ASSERT_EQUAL_INT(MOVE_LEFT, strafes[0]);
  TEST_ASSERT_EQUAL_INT(MOVE_RIGHT, strafes[1]);
  TEST_ASSERT_TRUE(logged(h.log, "The sidestep went the wrong way"));
}

// A strafe that went the right way from a corner post is no contradiction:
// the post moving away counts, as it was read when the strafe was chosen.
void test_sidestep_from_a_corner_post_that_went_the_right_way_keeps_direction(void) {
  Harness h;
  h.scanner.setArc(60, 120, 30.0f);
  atLateral(h.scanner, RIGHT_DEG, 30.0f);
  atLateral(h.scanner, RIGHT_CORNER_DEG, 13.0f);
  atLateral(h.scanner, LEFT_DEG, 30.0f);
  int sidesteps = 0;
  h.onMotion = [&](const Explorer::Motion& m) {
    if (m.move != MOVE_LEFT && m.move != MOVE_RIGHT) return;
    if (++sidesteps == 1) {
      atLateral(h.scanner, RIGHT_CORNER_DEG, 18.0f);  // away from the post
      atLateral(h.scanner, RIGHT_DEG, 35.0f);
      atLateral(h.scanner, LEFT_DEG, 32.0f);  // the far flank reads a little wider
    }
  };
  h.run(6000);
  TEST_ASSERT_EQUAL_INT(MOVE_LEFT, h.strafes().front());
  TEST_ASSERT_FALSE(logged(h.log, "The sidestep went the wrong way"));
}

// A sidestep chosen on the sweep after a cruise, which has no corner looks,
// is checked without them too: a post the next sweep hears for the first
// time is no sign the strafe went the wrong way.
void test_sidestep_after_a_cruise_is_checked_without_the_corners(void) {
  Harness h;
  h.closing(10.0f);
  atLateral(h.scanner, RIGHT_DEG, 50.0f);
  bool cruised = false;
  h.onMotion = [&](const Explorer::Motion& m) {
    if (m.move == MOVE_FORWARD && !cruised) {
      cruised = true;
      atLateral(h.scanner, LEFT_DEG, 11.0f);  // a wall comes up beside the rover
    }
    if (m.move == MOVE_RIGHT || m.move == MOVE_LEFT) {
      atLateral(h.scanner, LEFT_DEG, 16.0f);         // the strafe went right, away from it
      atLateral(h.scanner, LEFT_CORNER_DEG, 9.0f);   // where a leg is heard for the first time
      atLateral(h.scanner, RIGHT_DEG, 52.0f);        // and the far flank reads a little wider
    }
  };
  h.run(8000);
  TEST_ASSERT_TRUE(h.strafes().size() >= 1);
  TEST_ASSERT_EQUAL_INT(MOVE_RIGHT, h.strafes().front());
  TEST_ASSERT_FALSE(logged(h.log, "The sidestep went the wrong way"));
}

// A pinned rover moves neither flank. That must not look like a mirrored mapping.
void test_pinned_sidestep_does_not_flip_direction(void) {
  Harness h;
  blockedBesideLeftWall(h.scanner);
  h.run(6000);
  for (const Explorer::Motion& m : h.motions) {
    if (m.move == MOVE_LEFT) TEST_FAIL_MESSAGE("flipped without evidence");
  }
  // Capped, and at least two, so a flip would have shown; then turning takes over.
  TEST_ASSERT_EQUAL_INT(ExploreParams().maxSidesteps, h.count(MOVE_RIGHT));
  TEST_ASSERT_TRUE(h.rotations() > 0);
}

// Nor is one flank on its own evidence: a strafe that barely moved, plus a
// little noise on the near wall, would otherwise send a correctly wired
// rover's next sidestep into that wall. It takes both flanks moving the
// wrong way.
void test_one_flank_moving_does_not_flip_direction(void) {
  Harness h;
  blockedBesideLeftWall(h.scanner);
  int sidesteps = 0;
  h.onMotion = [&](const Explorer::Motion& m) {
    if ((m.move == MOVE_LEFT || m.move == MOVE_RIGHT) && ++sidesteps == 1) {
      h.scanner.setArc(0, 30, 10.5f);  // the near wall 1.4 cm closer, the far one unmoved
    }
  };
  h.run(6000);
  const std::vector<MoveCode> strafes = h.strafes();
  TEST_ASSERT_EQUAL_INT(ExploreParams().maxSidesteps, static_cast<int>(strafes.size()));
  for (size_t i = 0; i < strafes.size(); i++) TEST_ASSERT_EQUAL_INT(MOVE_RIGHT, strafes[i]);
}

// Two sidesteps, each the wrong way, whichever way round: wiring that cannot
// be trusted to strafe at all. Sidestepping stays off, even after a cruise,
// which otherwise allows two more.
void test_second_contradiction_switches_sidestepping_off(void) {
  Harness h;
  blockedBesideLeftWall(h.scanner);
  int sidesteps = 0;
  int stage = 0;
  h.onMotion = [&](const Explorer::Motion& m) {
    if (m.move == MOVE_LEFT || m.move == MOVE_RIGHT) {
      // Each strafe carries the rover toward the wall it meant to leave.
      if (++sidesteps == 1) {
        h.scanner.setArc(0, 30, 9.0f);
        h.scanner.setArc(150, 180, 84.0f);
      } else if (sidesteps == 2) {
        h.scanner.setArc(0, 30, 6.0f);
        h.scanner.setArc(150, 180, 88.0f);
      }
    } else if (stage == 0 && sidesteps == 2 && isRotation(m.move)) {
      stage = 1;
      h.scanner.setAll(200.0f);  // turned clear: a cruise follows
    } else if (stage == 1 && m.move == MOVE_FORWARD) {
      stage = 2;  // and ends blocked beside a wall again
      blockedBesideLeftWall(h.scanner, 20.0f);
    }
  };
  h.run(15000);
  TEST_ASSERT_EQUAL_INT(2, stage);
  TEST_ASSERT_EQUAL_INT(2, sidesteps);
}

// --- reversing ---------------------------------------------------------------

// Nothing watches behind the rover. It reverses only over ground it has just
// driven forward across, and only a little.
void test_reverses_only_over_ground_just_driven(void) {
  Harness fresh;
  fresh.scanner.setArc(60, 120, 5.0f);
  fresh.run(3000);
  TEST_ASSERT_EQUAL_INT(0, fresh.count(MOVE_BACKWARD));

  Harness driven;
  driven.closing(25.0f);  // really driving: the far wall gets closer
  uint32_t forwardAt = 0;
  driven.onMotion = [&](const Explorer::Motion& m) {
    if (m.move == MOVE_FORWARD && forwardAt == 0) forwardAt = driven.now;
  };
  driven.run(3000);
  TEST_ASSERT_TRUE(forwardAt > 0);
  driven.scanner.setArc(60, 120, 5.0f);  // something right in front
  driven.run(3000);
  TEST_ASSERT_TRUE(driven.count(MOVE_BACKWARD) > 0);
  for (const Explorer::Motion& m : driven.motions) {
    if (m.move == MOVE_BACKWARD) TEST_ASSERT_TRUE(m.durationMs <= ExploreParams().backoffMaxMs);
  }
}

// Too close to rotate is read at every point ahead, not the front alone: a
// leg that comes within 5 cm at 18 degrees, where the weave does not look, is
// backed away from before the rover turns.
void test_too_close_to_turn_is_read_at_every_point_ahead(void) {
  Harness h;
  h.closing(25.0f);  // really driving: the reverse has ground to go over
  bool appeared = false;
  h.onMotion = [&](const Explorer::Motion& m) {
    if (m.move == MOVE_FORWARD && !appeared) {
      appeared = true;
      h.scanner.setArc(68, 76, 5.0f);
    }
  };
  h.run(6000);
  TEST_ASSERT_TRUE(appeared);
  const int firstReverse = h.indexOf(MOVE_BACKWARD);
  const int firstRotation = h.indexWhere(isRotation);
  TEST_ASSERT_TRUE(firstReverse > 0);
  TEST_ASSERT_TRUE(firstRotation < 0 || firstReverse < firstRotation);
  TEST_ASSERT_TRUE(logged(h.log, "too close to turn at +18 deg"));
}

// Reversing is only ever over ground just driven. A turn changes the heading,
// so the ground behind is no longer that ground.
void test_no_reverse_after_a_turn(void) {
  Harness h;
  h.closing(25.0f);
  int stage = 0;
  size_t sweepIndex = 0;
  h.onMotion = [&](const Explorer::Motion& m) {
    if (stage == 0 && m.move == MOVE_FORWARD && h.forwardRunMs >= 500) {
      stage = 1;
      h.scanner.setArc(60, 120, 30.0f);  // blocked: turn
    } else if (stage == 1 && isRotation(m.move)) {
      stage = 2;
      h.scanner.setAll(200.0f);  // one step clears it, so the turn ends...
    } else if (stage == 2 && m.move == STOP) {
      stage = 3;  // ...and the sweep that follows finds something right in front
      sweepIndex = h.motions.size();
      h.scanner.setArc(60, 120, 5.0f);
    }
  };
  h.run(12000);
  TEST_ASSERT_EQUAL_INT(3, stage);
  assertNoReverseUntilForward(h, sweepIndex);
}

// ...and so does a sidestep.
void test_no_reverse_after_a_sidestep(void) {
  Harness h;
  h.closing(25.0f);
  int stage = 0;
  size_t stepIndex = 0;
  h.onMotion = [&](const Explorer::Motion& m) {
    if (stage == 0 && m.move == MOVE_FORWARD && h.forwardRunMs >= 500) {
      stage = 1;
      h.scanner.setArc(60, 120, 30.0f);  // blocked...
      h.scanner.setArc(0, 30, 12.0f);    // ...with a wall too close to rotate beside
    } else if (stage == 1 && (m.move == MOVE_LEFT || m.move == MOVE_RIGHT)) {
      stage = 2;
      stepIndex = h.motions.size();
      h.scanner.setArc(60, 120, 5.0f);
    }
  };
  h.run(12000);
  TEST_ASSERT_EQUAL_INT(2, stage);
  assertNoReverseUntilForward(h, stepIndex);
}

// Held from the first moment of a cruise, the rover drove no ground at all,
// so there is nothing it may reverse over: it only turns away.
void test_held_from_the_start_does_not_reverse(void) {
  Harness h;
  h.scanner.setArc(60, 120, 150.0f);  // a far wall that never gets closer
  h.run(8000);
  TEST_ASSERT_TRUE(h.rotations() >= ExploreParams().stuckTurnSteps);  // it did get stuck
  TEST_ASSERT_EQUAL_INT(0, h.count(MOVE_BACKWARD));
}

// A fresh stretch of exploring -- after manual driving, a stand-down or a
// resume -- knows nothing of the ground behind it: the rover may have been
// driven anywhere since. reset() forgets the ground the last stretch drove.
void test_reset_forgets_the_ground_behind(void) {
  Harness h;
  h.closing(25.0f);  // really driving: the far wall gets closer
  size_t resetIndex = 0;
  h.onMotion = [&](const Explorer::Motion& m) {
    if (resetIndex == 0 && m.move == STOP && h.indexOf(MOVE_FORWARD) >= 0) {
      // A cruise has just ended, with ground behind it to reverse over.
      // Exploring starts over, facing something right in front.
      resetIndex = h.motions.size();
      h.explorer.reset(h.now);
      h.scanner.setArc(60, 120, 5.0f);
    }
  };
  h.run(6000);
  TEST_ASSERT_TRUE(resetIndex > 0);
  for (size_t i = resetIndex; i < h.motions.size(); i++) {
    TEST_ASSERT_NOT_EQUAL(MOVE_BACKWARD, h.motions[i].move);
  }
}

// A dead end in a passage too narrow to rotate in. Turning there swung the
// corners into the walls and ended halted "boxed in", where the rover could
// have reversed out. It backs out the way it came, sweeping after each step,
// and turns only once the flanks have room -- and as soon as they do, since
// nothing watches behind it. It does not drive back in when the way ahead
// starts to look clear again. An end found right in front, closer than the
// rover may rotate at, is the same dead end: one short backoff and a turn
// would still swing the corners into the walls.
void test_dead_end_too_narrow_to_rotate_in_is_backed_out_of(void) {
  const bool foundRightInFront[2] = {false, true};
  for (bool rightInFront : foundRightInFront) {
    Harness h;
    narrowCorridor(h.scanner);
    h.scanner.setArc(70, 110, rightInFront ? 200.0f : 60.0f);  // the far end
    h.closing(25.0f, 70, 110);  // getting closer while driving forward
    bool appeared = false;
    int backoffs = 0;
    bool roomy = false;
    int rotationsWithoutRoom = 0;
    int backoffsWithRoom = 0;
    h.onMotion = [&](const Explorer::Motion& m) {
      if (m.move == MOVE_FORWARD && rightInFront && !appeared && h.forwardRunMs >= 1000) {
        appeared = true;
        h.scanner.setArc(70, 110, 5.0f);  // under minTurnClearCm
      } else if (m.move == MOVE_BACKWARD) {
        if (roomy) backoffsWithRoom++;
        h.recede(m);  // and farther while reversing
        if (++backoffs == 3) {
          roomy = true;  // out of the passage: room on both sides
          h.scanner.setArc(0, 69, 200.0f);
          h.scanner.setArc(111, 180, 200.0f);
        }
      } else if (isRotation(m.move)) {
        if (!roomy) rotationsWithoutRoom++;
        h.scanner.setAll(200.0f);  // turned away from the passage
      }
    };
    h.run(15000);
    if (rightInFront) TEST_ASSERT_TRUE(appeared);
    // The first move after the cruise into the dead end is a reverse.
    const int firstBackward = h.indexOf(MOVE_BACKWARD);
    TEST_ASSERT_TRUE(firstBackward > 0);
    int lastForward = -1;
    for (int i = 0; i < firstBackward; i++) {
      if (h.motions[i].move == MOVE_FORWARD) lastForward = i;
    }
    TEST_ASSERT_TRUE(lastForward >= 0);
    for (int i = lastForward + 1; i < firstBackward; i++) TEST_ASSERT_EQUAL_INT(STOP, h.motions[i].move);

    TEST_ASSERT_EQUAL_INT(0, rotationsWithoutRoom);
    TEST_ASSERT_TRUE(roomy);
    TEST_ASSERT_EQUAL_INT(0, backoffsWithRoom);  // reversing stopped once there was room
    // Then it turns, without having driven back in first.
    const int firstRotation = h.indexWhere(isRotation, firstBackward);
    TEST_ASSERT_TRUE(firstRotation > firstBackward);
    for (int i = firstBackward; i < firstRotation; i++) TEST_ASSERT_NOT_EQUAL(MOVE_FORWARD, h.motions[i].move);
  }
}

// With no room anywhere on the way back, it reverses over all the ground it
// drove into the dead end, and no further, before turning anyway.
void test_backing_out_of_a_dead_end_stops_where_the_drive_began(void) {
  Harness h;
  narrowCorridor(h.scanner);
  h.scanner.setArc(70, 110, 60.0f);  // the dead end
  h.closing(25.0f, 70, 110);
  h.onMotion = [&](const Explorer::Motion& m) {
    if (m.move == MOVE_BACKWARD) h.recede(m);
  };
  h.run(14000);  // a sweep after every step back, each with its corner looks
  assertReversedAllItDrove(h);
  assertMovesRunTheirCourse(h);
}

// A sweep that hears nothing while the rover backs out of a dead end says
// nothing about the way out. It used to set off the silent sweep's wander
// turn, in the passage just measured too narrow to rotate in, and that turn
// threw away the ground left to reverse over, so the rover went on turning
// there. Reversing on it would be motion justified by silence alone. So the
// rover stands and looks again: one bad sweep only pauses the backing out,
// and a sensor that has died for good halts it where it stands.
void test_silent_sweep_while_backing_out_looks_again_in_place(void) {
  const bool sensorDiesForGood[2] = {false, true};
  for (bool diesForGood : sensorDiesForGood) {
    Harness h;
    narrowCorridor(h.scanner);
    h.scanner.setArc(70, 110, 60.0f);  // the dead end
    h.closing(25.0f, 70, 110);
    int backoffs = 0;
    int silentFrom = -1;  // the motion that started the silent sweep
    bool restored = false;
    FakeScanner::World world;
    h.onMotion = [&](const Explorer::Motion& m) {
      if (silentFrom >= 0 && !diesForGood && !restored) {
        restored = true;  // the sweep after the silent one hears the passage again
        h.scanner.range = world;
      }
      if (m.move == MOVE_BACKWARD) {
        backoffs++;
        h.recede(m);
      } else if (m.move == STOP && backoffs == 1 && silentFrom < 0) {
        // The sweep after the first step back hears nothing at any bearing.
        silentFrom = static_cast<int>(h.motions.size()) - 1;
        world = h.scanner.range;
        h.scanner.setAll(-1.0f);
      }
    };
    h.run(15000);
    TEST_ASSERT_TRUE(silentFrom > 0);

    if (diesForGood) {
      // Not a turn, a reverse or a step forward on silence: it halts where it is.
      for (size_t i = silentFrom; i < h.motions.size(); i++) TEST_ASSERT_EQUAL_INT(STOP, h.motions[i].move);
      TEST_ASSERT_EQUAL_INT(Explorer::HALTED, h.explorer.phase());
      TEST_ASSERT_EQUAL_STRING("sensor silent", h.explorer.haltReason());
      continue;
    }

    // The silent sweep cost nothing: it still reverses over all the ground it
    // drove in by, and only then turns, as with no silence at all.
    TEST_ASSERT_TRUE(restored);
    assertReversedAllItDrove(h, silentFrom);
  }
}

// --- halting -----------------------------------------------------------------

void test_boxed_in_halts_and_never_drives_blind(void) {
  Harness h;
  h.scanner.setAll(10.0f);
  h.run(60000);
  TEST_ASSERT_EQUAL_INT(Explorer::HALTED, h.explorer.phase());
  TEST_ASSERT_EQUAL_STRING("boxed in", h.explorer.haltReason());
  TEST_ASSERT_EQUAL_INT(0, h.count(MOVE_FORWARD));
  TEST_ASSERT_EQUAL_INT(0, h.count(MOVE_BACKWARD));
  // One full circle of turning, then it waits for the way to open rather
  // than spinning again every retry.
  TEST_ASSERT_EQUAL_INT(ExploreParams().maxTurnSteps, h.rotations());
}

void test_halted_rover_resumes_when_the_way_opens(void) {
  Harness h;
  h.scanner.setAll(10.0f);
  h.run(30000);
  TEST_ASSERT_EQUAL_INT(Explorer::HALTED, h.explorer.phase());
  h.scanner.setAll(200.0f);
  h.run(10000);
  TEST_ASSERT_TRUE(h.count(MOVE_FORWARD) > 0);
}

// Every drive means the last avoidance turn found a way out. Counting turn
// steps across short cruises added up to a false "boxed in" in a busy room.
void test_short_cruises_never_add_up_to_boxed_in(void) {
  Harness h;
  h.closing(25.0f);
  int turnsSinceBlock = 0;
  bool blocked = false;
  bool everHalted = false;
  h.onMotion = [&](const Explorer::Motion& m) {
    if (h.explorer.phase() == Explorer::HALTED) everHalted = true;
    if (m.move == MOVE_FORWARD && !blocked && h.forwardRunMs >= 900) {
      blocked = true;  // something appears ~0.9 s into every cruise
      turnsSinceBlock = 0;
      h.scanner.setArc(60, 120, 20.0f);
    } else if (isRotation(m.move) && blocked && ++turnsSinceBlock == 3) {
      blocked = false;  // three steps of turning clear it
      h.scanner.setAll(200.0f);
    }
  };
  h.run(60000);
  TEST_ASSERT_FALSE(everHalted);
  TEST_ASSERT_TRUE(h.count(MOVE_FORWARD) > 30);
}

// A dead or unplugged sensor returns -1 everywhere, which reads as open space.
// The old code drove forward into the first wall; now it never drives forward
// on silence, only turns in place to look again, and then halts.
void test_silent_sensor_halts_without_ever_driving_forward(void) {
  Harness h;
  h.scanner.setAll(-1.0f);
  h.run(40000);
  TEST_ASSERT_EQUAL_INT(Explorer::HALTED, h.explorer.phase());
  TEST_ASSERT_EQUAL_STRING("sensor silent", h.explorer.haltReason());
  TEST_ASSERT_EQUAL_INT(0, h.count(MOVE_FORWARD));
  TEST_ASSERT_EQUAL_INT(0, h.count(MOVE_BACKWARD));
  TEST_ASSERT_EQUAL_INT(0, h.count(MOVE_LEFT) + h.count(MOVE_RIGHT));
}

// ...and so does one that hears only the corner looks, as a sensor hearing
// the rover's own chassis or wheels there would: what is beside the rover
// says nothing about the way ahead, so it never lets silence there drive.
void test_a_sensor_that_hears_only_the_corners_halts_as_silent(void) {
  Harness h;
  h.scanner.setAll(-1.0f);
  atLateral(h.scanner, LEFT_CORNER_DEG, 20.0f);
  atLateral(h.scanner, RIGHT_CORNER_DEG, 20.0f);
  h.run(40000);
  TEST_ASSERT_EQUAL_INT(Explorer::HALTED, h.explorer.phase());
  TEST_ASSERT_EQUAL_STRING("sensor silent", h.explorer.haltReason());
  TEST_ASSERT_EQUAL_INT(0, h.count(MOVE_FORWARD));
}

// One silent sweep is not a fault -- a big room can be out of range -- but it
// is not a reason to drive either. Once an echo comes back, exploring resumes.
void test_echo_after_silence_resumes_exploring(void) {
  Harness h;
  h.scanner.setAll(-1.0f);
  bool heard = false;
  h.onMotion = [&](const Explorer::Motion& m) {
    if (isRotation(m.move) && !heard) {
      heard = true;
      h.scanner.setAll(200.0f);  // turned toward a wall in range
    }
  };
  h.run(10000);
  TEST_ASSERT_TRUE(heard);
  TEST_ASSERT_TRUE(h.count(MOVE_FORWARD) > 0);
  TEST_ASSERT_NOT_EQUAL(Explorer::HALTED, h.explorer.phase());
}

// Only silent sweeps in a row add up to "sensor silent". In a big room every
// other sweep may hear nothing; counting those across the sweeps between that
// did hear something would halt a working rover.
void test_a_sweep_that_hears_an_echo_resets_the_silent_count(void) {
  Harness h;
  h.scanner.setAll(-1.0f);
  h.closing(25.0f, 0, hardware::SERVO_MAX_DEG);  // really driving, so no cruise reads as stuck
  bool silent = true;
  int flips = 0;
  bool everHalted = false;
  h.onMotion = [&](const Explorer::Motion& m) {
    if (h.explorer.phase() == Explorer::HALTED) everHalted = true;
    if (m.move != STOP) return;
    // Every sweep starts with a STOP: each hears the opposite of the last.
    silent = !silent;
    flips++;
    h.scanner.setAll(silent ? -1.0f : 200.0f);
  };
  h.run(60000);
  TEST_ASSERT_TRUE(flips >= 2 * ExploreParams().silentSweepsToHalt);
  TEST_ASSERT_FALSE(everHalted);
}

// --- manual mode's sonar -----------------------------------------------------

// The servo angle the fake sees for a rover-frame angle (positive left).
int servoFor(int deg) { return FRONT_DEG - deg; }

void survey(Harness& h, uint32_t ms, Explorer::SonarMode mode, int aimDeg) {
  advance(h.now, ms, 5, [&h, mode, aimDeg](uint32_t now) { h.explorer.survey(now, mode, aimDeg); });
}

// The angles pinged from the `from`th ping on.
std::vector<int> pingsFrom(const Harness& h, size_t from) {
  return std::vector<int>(h.scanner.pingAngles.begin() + static_cast<long>(from), h.scanner.pingAngles.end());
}

// The one sweep every mode starts with, done; returns the pings so far.
size_t sweptOnce(Harness& h) {
  survey(h, 2000, Explorer::SONAR_SWEEP, 0);
  TEST_ASSERT_TRUE(h.explorer.hasScan());
  return h.scanner.pingAngles.size();
}

// A rover at rest does not swing its servo back and forth: whatever the
// mode, one sweep so every bearing has a reading, then the held look.
void test_every_mode_sweeps_once_before_it_holds(void) {
  const Explorer::SonarMode modes[] = {Explorer::SONAR_FRONT, Explorer::SONAR_AIM};
  for (Explorer::SonarMode mode : modes) {
    Harness h;
    survey(h, 3000, mode, 30);
    TEST_ASSERT_TRUE(h.explorer.hasScan());
    const std::vector<int> first = pingsFrom(h, 0);
    TEST_ASSERT_TRUE(first.size() > 10);
    const std::vector<int> sweep(first.begin(), first.begin() + Explorer::BEARING_COUNT);
    const int bearings[] = {LEFT_DEG, FRONT_LEFT_DEG, FRONT_DEG, FRONT_RIGHT_DEG, RIGHT_DEG};
    for (int servo : bearings) TEST_ASSERT_TRUE(pingedAt(sweep, servo));
    const int held = mode == Explorer::SONAR_FRONT ? FRONT_DEG : servoFor(30);
    for (size_t i = Explorer::BEARING_COUNT; i < first.size(); i++) TEST_ASSERT_EQUAL_INT(held, first[i]);
  }
}

// FRONT ignores the aim it is handed: it is always straight ahead.
void test_front_holds_the_sonar_straight_ahead(void) {
  Harness h;
  const size_t before = sweptOnce(h);
  survey(h, 2000, Explorer::SONAR_FRONT, 45);
  TEST_ASSERT_TRUE(h.scanner.pingAngles.size() - before >= 10);
  for (int angle : pingsFrom(h, before)) TEST_ASSERT_EQUAL_INT(FRONT_DEG, angle);
  // Spaced as a sweep's pings are, for the echo to die away.
  for (size_t i = before + 1; i < h.scanner.pingTimes.size(); i++) {
    TEST_ASSERT_TRUE(h.scanner.pingTimes[i] - h.scanner.pingTimes[i - 1] >=
                     static_cast<uint32_t>(ExploreParams().pingIntervalMs));
  }
}

void test_aim_points_the_sonar_where_asked(void) {
  Harness h;
  const size_t before = sweptOnce(h);
  h.scanner.setArc(servoFor(30), servoFor(30), 42.0f);
  survey(h, 1000, Explorer::SONAR_AIM, 30);
  TEST_ASSERT_TRUE(h.scanner.pingAngles.size() - before >= 5);
  for (int angle : pingsFrom(h, before)) TEST_ASSERT_EQUAL_INT(servoFor(30), angle);
  const Explorer::Look& look = h.explorer.lastLook();
  TEST_ASSERT_TRUE(look.valid);
  TEST_ASSERT_EQUAL_INT(30, look.angleDeg);
  TEST_ASSERT_EQUAL_FLOAT(42.0f, look.cm);
}

// A look held for weeks leaves its settle's stamp far behind: past 24.8
// days a signed comparison read it as the future, and a new aim then left
// the sonar deaf for as long again.
void test_a_look_held_for_weeks_still_pings_after_a_new_aim(void) {
  Harness h;
  survey(h, 2000, Explorer::SONAR_FRONT, 0);
  h.now += 0x80000000u + 1000u;
  const int before = h.scanner.pings;
  survey(h, 5000, Explorer::SONAR_AIM, 30);
  TEST_ASSERT_TRUE(h.scanner.pings > before);
  TEST_ASSERT_EQUAL_INT(servoFor(30), h.scanner.pingAngles.back());
}

// A new aim turns the servo at once and waits for it to settle: no ping at
// the old angle after the change, and none before the servo could get there.
void test_a_new_aim_moves_the_sonar_before_its_next_ping(void) {
  Harness h;
  sweptOnce(h);
  survey(h, 600, Explorer::SONAR_AIM, 30);
  const size_t before = h.scanner.pingAngles.size();
  const uint32_t changedAt = h.now;
  survey(h, 600, Explorer::SONAR_AIM, -30);
  const std::vector<int> after = pingsFrom(h, before);
  TEST_ASSERT_TRUE(after.size() >= 2);
  for (int angle : after) TEST_ASSERT_EQUAL_INT(servoFor(-30), angle);
  TEST_ASSERT_EQUAL_INT(servoFor(-30), h.scanner.aims.back());
  TEST_ASSERT_TRUE(h.scanner.pingTimes[before] - changedAt >= 60);
}

// The scan's bearings stay as last measured, but a look along one of them
// keeps that one live: FRONT keeps the front's reading, as a sweep would.
void test_a_look_along_a_bearing_keeps_its_reading_live(void) {
  Harness h;
  survey(h, 2000, Explorer::SONAR_SWEEP, 0);
  TEST_ASSERT_TRUE(h.explorer.hasScan());
  h.scanner.setArc(FRONT_DEG, FRONT_DEG, 33.0f);
  h.scanner.setArc(servoFor(20), servoFor(20), 12.0f);
  survey(h, 500, Explorer::SONAR_FRONT, 0);
  TEST_ASSERT_EQUAL_FLOAT(33.0f, h.explorer.distanceCm(Explorer::FRONT));
  // A look between bearings is no bearing's reading.
  survey(h, 500, Explorer::SONAR_AIM, 20);
  TEST_ASSERT_EQUAL_FLOAT(12.0f, h.explorer.lastLook().cm);
  TEST_ASSERT_EQUAL_FLOAT(200.0f, h.explorer.distanceCm(Explorer::FRONT_LEFT));
  TEST_ASSERT_EQUAL_FLOAT(33.0f, h.explorer.distanceCm(Explorer::FRONT));
  // A look along the front-left bearing is its reading.
  h.scanner.setArc(FRONT_LEFT_DEG, FRONT_LEFT_DEG, 21.0f);
  survey(h, 500, Explorer::SONAR_AIM, h.explorer.angleOf(Explorer::FRONT_LEFT));
  TEST_ASSERT_EQUAL_FLOAT(21.0f, h.explorer.distanceCm(Explorer::FRONT_LEFT));
}

void test_sweep_after_a_look_measures_every_bearing_again(void) {
  Harness h;
  sweptOnce(h);
  survey(h, 500, Explorer::SONAR_FRONT, 0);
  const size_t before = h.scanner.pingAngles.size();
  survey(h, 2000, Explorer::SONAR_SWEEP, 0);
  const std::vector<int> after = pingsFrom(h, before);
  const int bearings[] = {LEFT_DEG, FRONT_LEFT_DEG, FRONT_DEG, FRONT_RIGHT_DEG, RIGHT_DEG};
  for (int servo : bearings) TEST_ASSERT_TRUE(pingedAt(after, servo));
  TEST_ASSERT_TRUE(h.explorer.hasScan());
}

// update() after a held look starts with a whole sweep: a decision must
// never rest on bearings measured before the look.
void test_exploring_after_a_look_sweeps_before_it_moves(void) {
  Harness h;
  survey(h, 2000, Explorer::SONAR_SWEEP, 0);
  survey(h, 500, Explorer::SONAR_FRONT, 0);
  const size_t before = h.scanner.pingAngles.size();
  h.run(3000);
  size_t firstMove = h.motions.size();
  for (size_t i = 0; i < h.motions.size(); i++) {
    if (h.motions[i].move != STOP) {
      firstMove = i;
      break;
    }
  }
  TEST_ASSERT_TRUE(firstMove < h.motions.size());
  std::vector<int> beforeMoving;
  for (size_t i = before; i < h.scanner.pingAngles.size(); i++) {
    if (h.scanner.pingTimes[i] <= h.motionTimes[firstMove]) beforeMoving.push_back(h.scanner.pingAngles[i]);
  }
  const int bearings[] = {LEFT_DEG, FRONT_LEFT_DEG, FRONT_DEG, FRONT_RIGHT_DEG, RIGHT_DEG};
  for (int servo : bearings) TEST_ASSERT_TRUE(pingedAt(beforeMoving, servo));
}

void test_pings_and_silent_pings_are_counted(void) {
  Harness h;
  h.scanner.setAll(-1.0f);
  survey(h, 3000, Explorer::SONAR_FRONT, 0);
  TEST_ASSERT_TRUE(h.scanner.pings > Explorer::BEARING_COUNT);
  TEST_ASSERT_EQUAL_UINT32(h.scanner.pings, h.explorer.pingCount());
  TEST_ASSERT_EQUAL_UINT32(h.scanner.pings, h.explorer.silentPingCount());
  const uint32_t silent = h.explorer.silentPingCount();
  h.scanner.setAll(200.0f);
  survey(h, 1000, Explorer::SONAR_FRONT, 0);
  TEST_ASSERT_EQUAL_UINT32(h.scanner.pings, h.explorer.pingCount());
  TEST_ASSERT_EQUAL_UINT32(silent, h.explorer.silentPingCount());
}

// --- the log -----------------------------------------------------------------

void test_each_decision_is_logged_with_what_it_rests_on(void) {
  Harness h;
  h.scanner.setArc(LEFT_DEG, LEFT_DEG, -1.0f);
  h.run(2000);  // the first sweep, its corner looks and all
  TEST_ASSERT_TRUE(logged(h.log, "Sweep (cm): 200 L - 200 FL 200 200 F 200 200 FR 200 200 R 200 200"));
  TEST_ASSERT_TRUE(logged(h.log, "Cruise: the path is clear"));
}

// The finest sweep (a step of 0 asks for it), every reading three digits,
// with its corner looks is longer than a log line: it ends at its last
// whole reading, never cut inside one, which would log a reading that never
// happened. The default sweep's line is whole (above).
void test_finest_sweep_logs_whole_readings_only(void) {
  ExploreParams finest;
  finest.sweepStepDeg = 0;
  Harness h(finest);
  h.scanner.setAll(123.0f);
  h.scanner.range[LEFT_CORNER_DEG] = 12.0f;  // so that the line's end falls inside a reading
  h.run(2000);
  const std::string whole = "Sweep (cm): 12 L 123 123 123 FL 123 123 123 F 123 123 123 FR 123 123 123 R 123 123";
  std::string line;
  for (const std::string& l : lines(h.log)) {
    if (l.compare(0, 6, "Sweep ") == 0) line = l;
  }
  TEST_ASSERT_TRUE(line.size() < EventLog::TEXT_MAX && line.size() + 20 > EventLog::TEXT_MAX);
  TEST_ASSERT_EQUAL_STRING(whole.substr(0, line.size()).c_str(), line.c_str());
  TEST_ASSERT_EQUAL_INT(' ', whole[line.size()]);
}

void test_a_blocked_path_logs_the_turn_and_why(void) {
  Harness h;
  h.scanner.setArc(60, 120, 20.0f);
  h.scanner.setArc(0, 59, 150.0f);
  h.scanner.setArc(121, 180, 100.0f);
  h.run(3000);
  TEST_ASSERT_TRUE(logged(h.log, "Turn left"));
  TEST_ASSERT_TRUE(logged(h.log, "the path is blocked"));
  TEST_ASSERT_FALSE(logged(h.log, "Cruise: the path is clear"));
}

// A point between the bearings never shows on the clients' scan, so the
// line that says why the rover turned names the point that blocked it: the
// nearest, where two do.
void test_a_turn_names_the_point_that_blocked_it(void) {
  Harness h;
  h.scanner.setArc(64, 81, 35.0f);    // a post at +18 degrees
  h.scanner.setArc(100, 116, 30.0f);  // and a nearer one at -18
  h.run(3000);
  TEST_ASSERT_TRUE(logged(h.log, "the path is blocked at -18 deg"));
}

void test_a_silent_sensor_halts_with_a_warning(void) {
  Harness h;
  h.scanner.setAll(-1.0f);
  h.run(20000);
  EventLog::Level warn = EventLog::WARN;
  bool halted = false;
  for (const std::string& line : lines(h.log, &warn)) {
    if (line.find("Halted: sensor silent") == 0) halted = true;
  }
  TEST_ASSERT_TRUE(halted);
  TEST_ASSERT_TRUE(logged(h.log, "No echo at any bearing"));
}

// Manual mode's sonar decides nothing, so it says nothing: a sweep a second
// would push every line worth reading out of the ring.
void test_surveying_logs_nothing(void) {
  Harness h;
  survey(h, 5000, Explorer::SONAR_SWEEP, 0);
  survey(h, 1000, Explorer::SONAR_FRONT, 0);
  survey(h, 1000, Explorer::SONAR_AIM, -40);
  TEST_ASSERT_EQUAL_UINT32(h.log.oldestSeq(), h.log.nextSeq());
}

// --- telemetry ---------------------------------------------------------------

void test_phase_names(void) {
  Harness h;
  TEST_ASSERT_EQUAL_STRING("SWEEP", h.explorer.phaseName());
  TEST_ASSERT_NULL(h.explorer.haltReason());
  const char* phaseWhenDriving = nullptr;
  h.onMotion = [&](const Explorer::Motion& m) {
    if (m.move == MOVE_FORWARD && phaseWhenDriving == nullptr) phaseWhenDriving = h.explorer.phaseName();
  };
  h.run(3000);
  TEST_ASSERT_EQUAL_STRING("CRUISE", phaseWhenDriving);
}

int main(int, char**) {
  UNITY_BEGIN();
  // sweeping
  RUN_TEST(test_first_sweep_measures_every_point_before_moving);
  RUN_TEST(test_consecutive_sweeps_alternate_direction);
  RUN_TEST(test_servo_settles_in_proportion_to_its_travel);
  RUN_TEST(test_pings_are_spaced_for_the_echo_to_die_away);
  RUN_TEST(test_finer_sweep_stays_short);
  RUN_TEST(test_manual_sweep_keeps_to_the_bearings);
  RUN_TEST(test_manual_sweep_skips_the_corner_it_was_aimed_at);
  // the corner looks
  RUN_TEST(test_the_sweep_after_a_cruise_leaves_out_the_corners);
  RUN_TEST(test_corner_looks_stay_in_the_servos_reach_and_can_be_turned_off);
  RUN_TEST(test_a_post_by_a_front_corner_blocks_the_path);
  RUN_TEST(test_a_post_further_out_from_the_corner_does_not_block);
  RUN_TEST(test_a_wall_by_a_front_corner_is_driven_along);
  RUN_TEST(test_a_corner_look_from_before_a_cruise_is_never_read_again);
  RUN_TEST(test_the_corner_looks_never_weigh_in_the_turn);
  RUN_TEST(test_a_post_by_a_front_corner_closes_the_headings_on_its_side);
  RUN_TEST(test_a_post_inside_the_chassis_line_blocks_beside_a_wall);
  // cruising
  RUN_TEST(test_open_space_cruises_forward_on_a_short_lease);
  RUN_TEST(test_obstacle_appearing_mid_cruise_stops_the_rover);
  RUN_TEST(test_cruise_continues_between_the_stop_and_go_thresholds);
  RUN_TEST(test_corridor_is_entered_not_backed_out_of);
  RUN_TEST(test_obstacle_in_the_path_at_a_diagonal_blocks_the_cruise);
  RUN_TEST(test_obstacle_between_the_bearings_blocks_the_cruise);
  RUN_TEST(test_vanishing_near_echo_ends_the_cruise);
  RUN_TEST(test_stuck_below_the_beam_backs_off_and_turns_away);
  RUN_TEST(test_front_reading_that_grows_is_not_stuck);
  RUN_TEST(test_sensor_dying_mid_cruise_stops_within_a_weave);
  // turning
  RUN_TEST(test_wall_ahead_turns_until_clear_then_drives_on);
  RUN_TEST(test_turn_needs_the_front_clear_beyond_go_twice_in_a_row);
  RUN_TEST(test_turns_toward_the_more_open_side);
  RUN_TEST(test_turns_toward_the_nearer_way_the_rover_fits);
  RUN_TEST(test_one_far_reading_cannot_outvote_a_more_open_side);
  RUN_TEST(test_turn_choice_reads_the_points_between_the_bearings);
  RUN_TEST(test_turn_direction_is_kept_until_the_way_is_clear);
  RUN_TEST(test_long_cruise_forgets_the_turn_direction);
  RUN_TEST(test_repeated_stucks_turn_further_the_same_way);
  RUN_TEST(test_side_stop_turns_one_step_away);
  RUN_TEST(test_how_a_cruise_ended_counts_for_one_decision_only);
  RUN_TEST(test_capped_cruise_is_followed_by_a_short_wander);
  RUN_TEST(test_no_optional_rotation_where_there_is_no_room);
  // sidestepping
  RUN_TEST(test_flank_too_close_to_rotate_strafes_away_first);
  RUN_TEST(test_no_sidestep_toward_a_flank_without_room_to_spare);
  RUN_TEST(test_converging_on_a_wall_steps_away_from_it);
  RUN_TEST(test_a_post_by_a_front_corner_is_strafed_away_from);
  RUN_TEST(test_no_sidestep_toward_a_post_by_a_front_corner);
  RUN_TEST(test_a_post_near_the_side_by_a_front_corner_is_stepped_away_from);
  RUN_TEST(test_sidestep_that_went_the_wrong_way_flips_direction);
  RUN_TEST(test_sidestep_from_a_corner_post_that_went_the_wrong_way_flips_direction);
  RUN_TEST(test_sidestep_from_a_corner_post_that_went_the_right_way_keeps_direction);
  RUN_TEST(test_sidestep_after_a_cruise_is_checked_without_the_corners);
  RUN_TEST(test_pinned_sidestep_does_not_flip_direction);
  RUN_TEST(test_one_flank_moving_does_not_flip_direction);
  RUN_TEST(test_second_contradiction_switches_sidestepping_off);
  // reversing
  RUN_TEST(test_reverses_only_over_ground_just_driven);
  RUN_TEST(test_too_close_to_turn_is_read_at_every_point_ahead);
  RUN_TEST(test_no_reverse_after_a_turn);
  RUN_TEST(test_no_reverse_after_a_sidestep);
  RUN_TEST(test_held_from_the_start_does_not_reverse);
  RUN_TEST(test_reset_forgets_the_ground_behind);
  RUN_TEST(test_dead_end_too_narrow_to_rotate_in_is_backed_out_of);
  RUN_TEST(test_backing_out_of_a_dead_end_stops_where_the_drive_began);
  RUN_TEST(test_silent_sweep_while_backing_out_looks_again_in_place);
  // halting
  RUN_TEST(test_boxed_in_halts_and_never_drives_blind);
  RUN_TEST(test_halted_rover_resumes_when_the_way_opens);
  RUN_TEST(test_short_cruises_never_add_up_to_boxed_in);
  RUN_TEST(test_silent_sensor_halts_without_ever_driving_forward);
  RUN_TEST(test_a_sensor_that_hears_only_the_corners_halts_as_silent);
  RUN_TEST(test_echo_after_silence_resumes_exploring);
  RUN_TEST(test_a_sweep_that_hears_an_echo_resets_the_silent_count);
  // manual mode's sonar
  RUN_TEST(test_every_mode_sweeps_once_before_it_holds);
  RUN_TEST(test_front_holds_the_sonar_straight_ahead);
  RUN_TEST(test_aim_points_the_sonar_where_asked);
  RUN_TEST(test_a_look_held_for_weeks_still_pings_after_a_new_aim);
  RUN_TEST(test_a_new_aim_moves_the_sonar_before_its_next_ping);
  RUN_TEST(test_a_look_along_a_bearing_keeps_its_reading_live);
  RUN_TEST(test_sweep_after_a_look_measures_every_bearing_again);
  RUN_TEST(test_exploring_after_a_look_sweeps_before_it_moves);
  RUN_TEST(test_pings_and_silent_pings_are_counted);
  // the log
  RUN_TEST(test_each_decision_is_logged_with_what_it_rests_on);
  RUN_TEST(test_finest_sweep_logs_whole_readings_only);
  RUN_TEST(test_a_blocked_path_logs_the_turn_and_why);
  RUN_TEST(test_a_turn_names_the_point_that_blocked_it);
  RUN_TEST(test_a_silent_sensor_halts_with_a_warning);
  RUN_TEST(test_surveying_logs_nothing);
  // telemetry
  RUN_TEST(test_phase_names);
  return UNITY_END();
}
