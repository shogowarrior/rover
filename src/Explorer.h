#ifndef EXPLORER_H
#define EXPLORER_H

#include <stdint.h>

#include "EventLog.h"
#include "Hardware.h"
#include "MoveCodes.h"
#include "Tuning.h"

// Autonomous exploration: where to look, when to measure, and which way to go.
// Pure core (AGENTS.md, Architecture): the sonar is reached through
// RangeScanner, and motion leaves as a request that Rover carries out.
// Host-tested in test/test_explorer. AGENTS.md "How autonomy works" describes
// each phase; ExploreParams below holds every threshold. Each reading it
// decides on, and each decision with its reason, goes in the EventLog.

struct ExploreParams {
  // Distances are measured from the sensor. Hysteresis on the rover's path:
  // a cruise stops when anything in the path is within stopCm and starts
  // only when the path is clear beyond goCm, so a reading hovering near one
  // threshold cannot flip the rover between cruising and turning. The path
  // is the chassis width plus pathMarginCm, wherever a bearing sees into it.
  float stopCm = tuning::EXPLORE_STOP_CM;
  float goCm = tuning::EXPLORE_GO_CM;
  float minTurnClearCm = 8;      // closer than this at any point ahead: back off before rotating
  float halfWidthCm = 8;         // half the 160 mm chassis
  float pathMarginCm = 4;        // clearance kept each side of the rover's path
  // Beside a front corner the rover passes a post within a few cm of
  // driving, so no drift in its heading needs room: a post there blocks the
  // path only this near the side. A corridor's mouth passes the corners too.
  float cornerMarginCm = 2;
  float sideMarginCm = 4;        // a flank within halfWidth + this: veer away
  float rotateClearanceCm = 16;  // rotating in place swings the corners ~15 cm out

  // Sweep angles are 0, +-inner and +-outer degrees from straight ahead
  // (positive is the rover's left). Cruise looks at 0, +weave, 0, -weave.
  // The panel draws its scan fan at these angles (`BEARINGS` in
  // extras/joystick/src/scan.ts); tools/check_protocol.py checks that copy.
  int sweepOuterDeg = 70;
  int sweepInnerDeg = 35;
  int weaveDeg = 25;
  // Exploring's sweep pings no two points further apart than this: the five
  // bearings, and between each two neighbours as many more as it takes, so
  // 18 gives a point every 17.5 degrees, nine in all. The HC-SR04 hears in a
  // cone about 15 degrees wide, so bearings 35 degrees apart left wedges
  // unheard between them, where a chair leg could stand in the rover's
  // path; a step much finer than the cone hears the same things twice (and
  // Explorer::MAX_SWEEP_PARTS caps it). Each point costs a servo settle, mostly
  // servoBaseMs, so nine points take about 40% longer than five. Manual
  // mode's sweep keeps to the five bearings, the ones telemetry reports.
  int sweepStepDeg = 18;
  // Exploring's sweep also looks this far round at each end, past the flank
  // bearings, beside the front corners: a chair leg there is more than 78
  // degrees off the sensor, out of the flank's cone, and the front corner
  // drives into it. A turn, a sidestep or a backoff can bring one there
  // unseen, so every sweep looks but the one after a cruise: driving straight
  // on, what reaches a front corner was ahead, where the sweep before and
  // the cruise's weave look (a post can slip between weave looks; in the
  // room simulator, looking after cruises too stopped no more of them and
  // slowed doors and corridors). Two more servo settles a sweep, each short (the corner is
  // next to the flank). At most tuning::SONAR_AIM_MAX_DEG, clear of the
  // servo's end stops; no more than sweepOuterDeg means none. Telemetry
  // never reports them: the five bearings stay the clients'.
  int cornerDeg = 80;
  // servo degrees = 90 + servoDegPerBearing x angle. -1 means servo 20
  // points left and 160 right, as the scanner is mounted today. If a hand at
  // the rover's left moves "distanceRight" on the panel, make this +1.
  int servoDegPerBearing = -1;
  // These three are copied by the panel's simulator (SimSonar.TIMING in
  // extras/joystick/src/sim.ts), so its preview's readings lag as the rover's
  // do; test/sim.test.ts checks the copy.
  int servoBaseMs = 60;          // settle after a servo move: base + perDeg x travel
  float servoMsPerDeg = 2.5f;    // an SG90 needs ~1.7 unloaded; margin for load and sag
  int pingIntervalMs = 70;       // HC-SR04: at least 60 ms between pings

  int cruiseLeaseMs = 400;       // forward runs this long unless a clear ping renews it
  int cruiseMaxMs = 2500;        // then stop and sweep anyway, and wander a little
  int silentCruiseLooks = 4;     // looks in a row with no echo (one weave) end a cruise
  int wanderSteps = 2;           // turn steps after a cruise ends that way
  int turnStepMs = 200;          // one rotation step; its angle is never assumed
  int turnSettleMs = 120;        // let the chassis stop before measuring
  int maxTurnSteps = 30;         // more than a full circle at any plausible rate
  float turnCompareCapCm = 150;  // choosing a side: farther reads as this, so one
                                 //   far echo cannot outvote a nearer wall
  float turnTieCm = 2.5f;        // sides' mean readings within this: alternate
  int commitReleaseMs = 1500;    // a cruise this long forgets the turn direction
  int backoffMaxMs = 300;
  int sidestepMs = 250;
  int maxSidesteps = 2;          // in a row, without a cruise between
  float sidestepRoomMarginCm = 5;  // the other flank must clear rotateClearanceCm by this
  int stuckWindowMs = 1000;      // a front echo that has not changed by
  float stuckProgressCm = 3;     //   this much in this long means stuck
  int stuckTurnSteps = 4;        // minimum escape turn, times consecutive stucks...
  int maxStuckMultiplier = 4;    //   counted up to this. Keep the product within
                                 //   maxTurnSteps, or one escape halts boxed in
  float suspectNearCm = 60;      // an echo this close that vanishes within
  int suspectWindowMs = 1000;    //   this long is a deflection, not open space
  int silentSweepsToHalt = 3;    // sweeps in a row with no echo at all
  int haltRetryMs = 5000;
};

class Explorer {
 public:
  // LOOK is manual mode's alone: the sonar held at one angle (survey()).
  // Telemetry names the phase only while exploring, so it is never reported.
  enum Phase { SWEEP, CRUISE, TURN, BACKOFF, SIDESTEP, HALTED, LOOK };

  // Where manual mode points the sonar (survey()). Exploring always sweeps
  // its own way. Protocol.cpp names them for the wire.
  enum SonarMode {
    SONAR_SWEEP,  // back and forth over the five bearings (exploring adds the points between)
    SONAR_FRONT,  // straight ahead, all the time
    SONAR_AIM,    // at an angle a client or the pad chose
  };

  // The five sweep bearings, left to right: the readings telemetry reports.
  enum Bearing { LEFT, FRONT_LEFT, FRONT, FRONT_RIGHT, RIGHT, BEARING_COUNT };

  // Exploring's sweep splits the gap between two neighbouring bearings into
  // at most this many parts, whatever sweepStepDeg asks: a 35-degree gap in
  // three is 12 degrees apart, finer than the beam tells apart. Here, not in
  // Tuning.h or ExploreParams, because it sizes the scan's arrays below and
  // is no setting: sweepStepDeg is the one to tune.
  static constexpr int MAX_SWEEP_PARTS = 3;
  // The points between the flank bearings, and a corner look at each end.
  static constexpr int MAX_SWEEP_POINTS = (BEARING_COUNT - 1) * MAX_SWEEP_PARTS + 1 + 2;

  // What the explorer wants the wheels to do. Nothing when !requested.
  struct Motion {
    bool requested = false;
    MoveCode move = STOP;
    int durationMs = 0;
  };

  // The latest ping: where the sonar pointed (degrees, positive left) and
  // what it heard, normalised (no echo = DISTANCE_FAR_CM).
  struct Look {
    bool valid = false;  // false until the first ping
    int angleDeg = 0;
    float cm = 0;
  };

  Explorer(RangeScanner& scanner, EventLog& log, const ExploreParams& params = ExploreParams());

  // Start over from a fresh sweep, forgetting everything this stretch of
  // exploring had learned (turn commitments, counters, a halt).
  void reset(uint32_t now);

  // One non-blocking step of exploration. `motorsIdle` is true once the last
  // requested motion has ended.
  Motion update(uint32_t now, bool motorsIdle);

  // Keep measuring without ever asking to move. Manual mode runs this so
  // the telemetry stays live while a person drives. Until every bearing has
  // been measured it sweeps, whatever `mode` says, so the scan is whole;
  // then as `mode` says: sweeping the five bearings, or holding the sonar
  // still, straight ahead or at `aimDeg` (rover frame, positive left), so
  // the servo does not swing back and forth on a rover at rest. A held look
  // at one of the sweep's bearings keeps that bearing's reading live too:
  // Front keeps the front's. update() starts from a fresh sweep after it.
  // Logs nothing: the log is for what the rover decides.
  void survey(uint32_t now, SonarMode mode, int aimDeg);

  Phase phase() const { return currentPhase; }
  const char* phaseName() const;
  const char* haltReason() const { return currentPhase == HALTED ? episode.haltWhy : nullptr; }

  // True once every bearing has been measured at least once.
  bool hasScan() const;
  // Latest distance at a bearing, normalised (no echo = DISTANCE_FAR_CM).
  float distanceCm(Bearing bearing) const { return scan.cm[pointOf(bearing)]; }

  // The rover-frame angle a sweep bearing measures: degrees, positive left.
  int angleOf(Bearing bearing) const;

  const Look& lastLook() const { return look; }
  // Every ping since boot, and those that heard no echo: a dead or
  // unplugged sensor hears none (the panel's metrics).
  uint32_t pingCount() const { return pings; }
  uint32_t silentPingCount() const { return silentPings; }

 private:
  enum TurnStage { ROTATING, SETTLING, LOOKING };

  // Which points a sweep measures: manual mode's five bearings; exploring's
  // points between the flank bearings, after a cruise; or those and the
  // corner looks, after any other motion (cornerDeg says why).
  enum SweepPoints { BEARINGS, PATH, WITH_CORNERS };

  // Where the servo points and when the sonar may next ping. Describes the
  // hardware, so it survives reset().
  struct Sonar {
    int servoDeg = -1;  // last commanded, -1 until the first aim
    int lookDeg = 0;    // rover-frame angle the next ping measures
    uint32_t readyAt = 0;
    uint32_t lastPingAt = 0;
    bool hasPinged = false;
  };

  // The latest reading at each point of exploring's sweep, left to right
  // (pointAngle()), the bearings among them (pointOf()). Survives reset(),
  // so the telemetry never goes blank on a mode change.
  struct Scan {
    float cm[MAX_SWEEP_POINTS];
    bool measured[MAX_SWEEP_POINTS];
    int point = 0;             // the one the servo is aimed at
    bool leftToRight = false;  // flipped before every sweep
    bool heardEcho = false;    // anything at all, this sweep
    SweepPoints points = WITH_CORNERS;  // what this sweep measures
    // The corner looks were measured by the last whole sweep, so they say
    // where the rover is now. A corner reading from before a cruise is
    // never read again.
    bool cornersFresh = false;
  };

  // A sidestep awaiting its check by the next sweep.
  struct SidestepCheck {
    bool pending = false;
    int from = +1;  // the tight side it stepped away from: +1 left, -1 right
    float fromBefore = 0;
    float otherBefore = 0;
    bool withCorners = false;  // the sweep that chose it looked at the corners
  };

  // What one stretch of exploring has learned. reset() replaces it whole.
  struct Episode {
    int committedDirection = 0;  // 0 none, +1 left (counter-clockwise), -1 right
    int turnStepsCommitted = 0;  // avoidance steps since the rover last drove
    int escapeSteps = 0;         // minimum turn after a stuck backoff
    int consecutiveStucks = 0;
    int sidesteps = 0;           // in a row, without a cruise between
    int silentSweeps = 0;        // in a row
    int32_t reverseBudgetMs = 0; // forward driving since the heading last changed
    bool backingOut = false;     // reversing out of a dead end too narrow to rotate in
    // How the last cruise ended. decide() reads both once and clears them.
    bool cruiseEndedByCap = false;
    int sideStopDeg = 0;         // weave angle whose echo ended the last cruise, 0 if none
    bool waitForClearPath = false;
    const char* haltWhy = nullptr;
    SidestepCheck sidestep;
  };

  // One cruise. startCruise() replaces it whole.
  struct Cruise {
    uint32_t start = 0;
    int weaveStep = 0;
    int silentLooks = 0;
    float lastFrontEchoCm = -1;  // -1: none yet
    uint32_t lastFrontEchoAt = 0;
    bool hasStuckReference = false;
    float stuckReferenceCm = 0;
    uint32_t stuckReferenceAt = 0;

    void sawFront(float cm, uint32_t now) {
      lastFrontEchoCm = cm;
      lastFrontEchoAt = now;
    }
    // The stuck window starts over from this front reading.
    void restartStuckWindow(float cm, uint32_t now) {
      hasStuckReference = true;
      stuckReferenceCm = cm;
      stuckReferenceAt = now;
    }
  };

  // One turn. startTurn() replaces it whole.
  struct Turn {
    TurnStage stage = ROTATING;
    int direction = 0;  // +1 counter-clockwise (left), -1 clockwise (right)
    int steps = 0;
    int minSteps = 0;
    bool untilClear = false;
    int clearLooks = 0;
  };

  // Phase transitions. Each returns the motion that goes with entering it.
  Motion startSweep(uint32_t now, SweepPoints points = WITH_CORNERS);
  Motion decide(uint32_t now);
  Motion startCruise(uint32_t now);
  // `direction` is +1 (left, counter-clockwise) or -1 (right), never 0.
  // `why` finishes the log's line about it.
  Motion startTurn(uint32_t now, int direction, int minSteps, bool untilClear, const char* why);
  Motion turnOrSidestep(uint32_t now, int direction, int minSteps, bool untilClear, const char* why);
  Motion startSidestep(uint32_t now, int direction);
  Motion startBackoff(uint32_t now, const char* why);
  Motion escapeStuck(uint32_t now);
  Motion halt(uint32_t now, const char* reason);
  Motion retryAfterHalt(uint32_t now);
  Motion rotateStep(uint32_t now);
  Motion endCruise(uint32_t now);

  // Per-phase steps. Exploring sweeps its points (SweepPoints) and decides at the end;
  // manual mode's survey() sweeps only the bearings, and sweeps again.
  Motion stepSweep(uint32_t now, bool exploring);
  Motion stepCruise(uint32_t now);
  Motion stepTurn(uint32_t now, bool motorsIdle);
  // A backoff, a sidestep or a rotation step is over: the wheels have stopped
  // and its time is up.
  bool motionDone(uint32_t now, bool motorsIdle) const;

  // Looking and measuring.
  void lookAt(uint32_t now, int angleDeg);
  void aim(uint32_t now, int angleDeg);
  bool readyToPing(uint32_t now) const;
  float ping(uint32_t now);
  void record(int point, float rawCm);
  uint32_t settleLeft(uint32_t now) const;
  // The sweep's points, left to right: each bearing, and sweepParts - 1 more
  // in each gap between two of them.
  // With corner looks, point 0 and lastPoint() are the corners.
  int pointOf(Bearing bearing) const { return corners + bearing * sweepParts; }
  int lastPoint() const { return pointOf(RIGHT) + corners; }
  bool isCorner(int point) const { return corners && (point == 0 || point == lastPoint()); }
  bool onBearing(int point) const;
  int pointAngle(int point) const;
  // The first and last points a sweep measures, and the point it measures
  // after `point`, or -1 once it is done.
  int firstSweepPoint(SweepPoints points) const;
  int lastSweepPoint(SweepPoints points) const;
  int nextSweepPoint(int point) const;
  // The sweep bearing at `angleDeg`, if one is: false between them.
  bool bearingAt(int angleDeg, Bearing& bearing) const;
  void logSweep(uint32_t now);

  // Reading the scan.
  bool inPath(int angleDeg, float cm, float limitCm) const;
  int pathBlocker(float limitCm, int headingDeg) const;
  bool opensToward(int point) const { return pathBlocker(params.goCm, pointAngle(point)) < 0; }
  int nearestAheadPoint() const;
  float lateralCm(Bearing bearing) const;
  // Each side's corner look (+1 left, -1 right), and how it reads: nearer
  // the rover's side than what the flank bearing sees there, it is a post
  // (a chair leg) by the corner rather than the wall the flank sees too.
  // Only a fresh corner reading counts (Scan::cornersFresh).
  int cornerPoint(int side) const { return side > 0 ? 0 : lastPoint(); }
  int cornerSide(int point) const { return point == 0 ? +1 : -1; }
  int flankPoint(int side) const { return pointOf(side > 0 ? LEFT : RIGHT); }
  bool cornerHeard(int side) const;
  // Anything heard on that side, at its flank or (fresh) its corner.
  bool sideHeard(int side, bool withCorner = true) const;
  bool cornerIsPost(int side) const;
  float pointLateralCm(int point) const;
  // The nearest thing beside the rover on that side, sideways: the flank,
  // or a fresh corner look nearer than it.
  float sideLateralCm(int side, bool withCorner = true) const;
  bool roomToRotate() const;
  int commitTurnDirection();
  int chooseTurnDirection();
  int veerDirection() const;
  int sidestepDirection() const;
  void checkSidestepWentAway(uint32_t now);
  bool echoVanished(uint32_t now) const;
  bool notChanging(float frontCm, uint32_t now);
  int alternateDirection();
  int wanderDirection();

  RangeScanner& scanner;
  EventLog& log;
  const ExploreParams params;
  const int sweepParts;  // each gap between bearings, in exploring's sweep (sweepStepDeg)
  const int cornerAngle;  // cornerDeg, clamped to the servo's safe reach
  const int corners;      // 1 with corner looks, else 0

  Phase currentPhase = SWEEP;
  uint32_t phaseUntil = 0;

  Sonar sonar;
  Look look;
  uint32_t pings = 0;
  uint32_t silentPings = 0;
  Scan scan;
  Episode episode;
  Cruise cruise;
  Turn turn;

  // Learned about the robot itself, so kept across reset(). Whether MOVE_LEFT
  // carries the rover toward what the scanner calls left depends on how the
  // servo and the wheels are wired, neither of which is verified, and
  // strafing the wrong way pins the rover against the very wall it meant to
  // leave. So each sidestep is checked by the next sweep: if the flank it
  // stepped away from came closer and the other side opened up, strafeSign
  // flips. A second contradiction switches sidestepping off.
  int strafeSign = +1;
  int strafeContradictions = 0;
  bool preferLeft = true;  // tie-breaker, alternates
  uint32_t wanderSeed = 1;
};

#endif
