#include "Explorer.h"

#include <math.h>
#include <stdio.h>
#include <stdlib.h>

#include "Kinematics.h"
#include "Timing.h"

using timing::elapsed;
using timing::reached;
using timing::since;

namespace {

const char* const HALT_BOXED_IN = "boxed in";
const char* const HALT_SENSOR_SILENT = "sensor silent";

bool isEcho(float cm) { return cm < kinematics::DISTANCE_FAR_CM; }

float radians(int degrees) { return degrees * kinematics::PI_F / 180.0f; }

// How far to the side of the rover a reading `cm` away at `angleDeg` lies.
float lateralOf(int angleDeg, float cm) { return fabsf(cm * sinf(radians(angleDeg))); }

Explorer::Motion motion(MoveCode move, int durationMs) {
  Explorer::Motion m;
  m.requested = true;
  m.move = move;
  m.durationMs = durationMs;
  return m;
}

Explorer::Motion stopMotion() { return motion(STOP, 0); }

Explorer::Motion noMotion() { return Explorer::Motion(); }

// How many parts exploring's sweep splits each gap between two neighbouring
// bearings into, so that no two of its points are more than sweepStepDeg
// apart. A step of 0 or less asks for the finest.
int sweepPartsFor(const ExploreParams& p) {
  const int outerGap = p.sweepOuterDeg - p.sweepInnerDeg;
  const int widestGap = outerGap > p.sweepInnerDeg ? outerGap : p.sweepInnerDeg;
  const int parts = p.sweepStepDeg > 0 ? (widestGap + p.sweepStepDeg - 1) / p.sweepStepDeg : Explorer::MAX_SWEEP_PARTS;
  return kinematics::clampInt(parts, 1, Explorer::MAX_SWEEP_PARTS);
}

}  // namespace

Explorer::Explorer(RangeScanner& scanner, EventLog& log, const ExploreParams& params)
    : scanner(scanner),
      log(log),
      params(params),
      sweepParts(sweepPartsFor(params)),
      cornerAngle(params.cornerDeg < tuning::SONAR_AIM_MAX_DEG ? params.cornerDeg : tuning::SONAR_AIM_MAX_DEG),
      corners(cornerAngle > params.sweepOuterDeg ? 1 : 0) {
  for (int i = 0; i < MAX_SWEEP_POINTS; i++) {
    scan.cm[i] = kinematics::DISTANCE_FAR_CM;
    scan.measured[i] = false;
  }
}

void Explorer::reset(uint32_t now) {
  episode = Episode();
  startSweep(now);
}

Explorer::Motion Explorer::update(uint32_t now, bool motorsIdle) {
  switch (currentPhase) {
    case SWEEP:
      return stepSweep(now, true);
    case CRUISE:
      return stepCruise(now);
    case TURN:
      return stepTurn(now, motorsIdle);
    case BACKOFF: {
      if (!motionDone(now, motorsIdle)) return noMotion();
      // Backing out of a dead end: look again before every further step.
      if (episode.backingOut) return startSweep(now);
      const int steps = episode.escapeSteps;  // used up by this one turn
      episode.escapeSteps = 0;
      return startTurn(now, episode.committedDirection, steps, true, "after backing off");
    }
    case SIDESTEP:
      return motionDone(now, motorsIdle) ? startSweep(now) : noMotion();
    case HALTED:
      return reached(now, phaseUntil) ? retryAfterHalt(now) : noMotion();
    case LOOK:  // manual mode's; reset() leaves it before exploring
      return startSweep(now);
  }
  return noMotion();
}

void Explorer::survey(uint32_t now, SonarMode mode, int aimDeg) {
  if (mode != SONAR_SWEEP && hasScan()) {
    lookAt(now, mode == SONAR_FRONT ? 0 : aimDeg);
    return;
  }
  // An exploring sweep still at its first corner goes on from the flank
  // bearing beside it.
  if (currentPhase == SWEEP && isCorner(scan.point)) {
    const int next = nextSweepPoint(scan.point);
    if (next >= 0) {
      scan.point = next;
      aim(now, pointAngle(next));
    }
  }
  // From a held look too, whose ping was not at the sweep's next bearing,
  // and from a sweep exploring left between two bearings.
  if (currentPhase != SWEEP || !onBearing(scan.point)) startSweep(now, BEARINGS);
  scan.points = BEARINGS;  // an exploring sweep on a bearing goes on over the bearings
  stepSweep(now, false);
}

const char* Explorer::phaseName() const {
  switch (currentPhase) {
    case SWEEP: return "SWEEP";
    case CRUISE: return "CRUISE";
    case TURN: return "TURN";
    case BACKOFF: return "BACKOFF";
    case SIDESTEP: return "SIDESTEP";
    case HALTED: return "HALTED";
    case LOOK: return "LOOK";
  }
  return "UNKNOWN";
}

bool Explorer::hasScan() const {
  for (int i = 0; i < BEARING_COUNT; i++) {
    if (!scan.measured[pointOf(static_cast<Bearing>(i))]) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Sweeping and deciding
// ---------------------------------------------------------------------------

Explorer::Motion Explorer::startSweep(uint32_t now, SweepPoints points) {
  currentPhase = SWEEP;
  // Back and forth rather than always left to right: the servo never has to
  // swing across the whole arc before the first reading of a sweep.
  scan.leftToRight = !scan.leftToRight;
  scan.points = points;
  scan.point = scan.leftToRight ? firstSweepPoint(points) : lastSweepPoint(points);
  scan.heardEcho = false;
  aim(now, pointAngle(scan.point));
  return stopMotion();
}

Explorer::Motion Explorer::stepSweep(uint32_t now, bool exploring) {
  if (!readyToPing(now)) return noMotion();

  record(scan.point, ping(now));
  const int next = nextSweepPoint(scan.point);
  if (next >= 0) {
    scan.point = next;
    aim(now, pointAngle(next));
    return noMotion();
  }

  episode.silentSweeps = scan.heardEcho ? 0 : episode.silentSweeps + 1;
  scan.cornersFresh = corners && scan.points == WITH_CORNERS;
  if (!exploring) {
    startSweep(now, BEARINGS);
    return noMotion();
  }
  return decide(now);
}

Explorer::Motion Explorer::decide(uint32_t now) {
  if (episode.sidestep.pending) checkSidestepWentAway(now);

  // How the last cruise ended is good for this one decision, whichever way
  // it goes. Left set past a turn, it described a heading the rover no
  // longer has: a side stop kept through a silent sweep's wander turned the
  // rover one more step away from where the obstacle used to be.
  const int sideStop = episode.sideStopDeg;
  const bool cappedCruise = episode.cruiseEndedByCap;
  episode.sideStopDeg = 0;
  episode.cruiseEndedByCap = false;
  logSweep(now);

  // A working sonar hears something in a room -- a wall, a chair, the floor
  // at an angle. Hearing nothing sweep after sweep is what a disconnected or
  // dead sensor looks like, and every no-echo reads as open space.
  if (episode.silentSweeps >= params.silentSweepsToHalt) return halt(now, HALT_SENSOR_SILENT);

  // A sweep that heard nothing at all says nothing about the way ahead, so
  // it is never grounds to drive forward. Turn a little in place and look
  // again; a working sensor soon finds a wall, and a dead one halts above.
  // Backing out of a dead end, the rover is where it may not turn: that
  // wander swung the corners into the walls, and the turn dropped the ground
  // left to reverse over, so it went on turning there. Reversing on silence
  // would be motion justified by an absent echo alone. So it stands and
  // looks again, still backing out; the count above halts a dead sensor.
  if (!scan.heardEcho) {
    log.add(now, EventLog::WARN, "No echo at any bearing (%d sweeps in a row)", episode.silentSweeps);
    if (episode.backingOut) return startSweep(now);
    return startTurn(now, wanderDirection(), params.wanderSteps, false, "to look again");
  }

  // Still backing out of a dead end (the blocked path, below). This comes
  // before the path check: backed off far enough, the way back in looks
  // clear again, and driving back in would shuttle the rover in and out of
  // the dead end for ever.
  if (episode.backingOut) {
    if (!roomToRotate() && episode.reverseBudgetMs > 0) return startBackoff(now, "backing out of a dead end");
    episode.backingOut = false;
    return turnOrSidestep(now, commitTurnDirection(), 0, true, "out of the dead end");
  }

  const int blocker = pathBlocker(params.goCm, 0);
  if (blocker < 0) {
    episode.waitForClearPath = false;
    // The small turns below are optional, so they are skipped where rotating
    // would swing a corner into a wall: in a corridor the rover drives on.
    if (roomToRotate()) {
      if (sideStop != 0) {
        // The last cruise ended on something the weave saw off to one side,
        // at an angle this sweep does not measure. Turn one step away from it
        // rather than drive straight back into it.
        return turnOrSidestep(now, sideStop > 0 ? -1 : +1, 1, false, "away from what ended the cruise");
      }
      if (cappedCruise && params.wanderSteps > 0) {
        // Nothing stopped the last cruise. Turn a little anyway: it spreads
        // coverage, and bounds how long the rover can push against something
        // the sonar cannot see.
        return turnOrSidestep(now, wanderDirection(), params.wanderSteps, false, "to wander");
      }
      const int veer = veerDirection();
      if (veer != 0) return turnOrSidestep(now, veer, 1, false, "away from a near flank");
    }
    episode.sidesteps = 0;
    return startCruise(now);
  }

  // After turning a full circle without finding a way out, only a path that
  // opens by itself resumes exploring; the rover does not spin again.
  if (episode.waitForClearPath) return halt(now, HALT_BOXED_IN);
  if (!roomToRotate() && episode.reverseBudgetMs > 0) {
    // A dead end in a passage too narrow to rotate in. Turning here swung the
    // corners into the walls this sweep had just measured, and then halted
    // boxed in where the rover could have reversed out. Back out the way it
    // came instead, a step at a time with a sweep after each, until the
    // flanks have room. Only when that ground runs out does it turn anyway.
    // This comes before the too-close backoff below, which reverses only once
    // and then turns.
    episode.backingOut = true;
    return startBackoff(now, "a dead end too narrow to turn in");
  }
  // Committed before the backoff: the turn after it reads the direction.
  const int direction = commitTurnDirection();
  // Each names where, since a point between the bearings never shows on the
  // clients' scan: only this log line says what stopped the rover there.
  char why[40];
  const int nearest = nearestAheadPoint();
  if (scan.cm[nearest] < params.minTurnClearCm && episode.reverseBudgetMs > 0) {
    snprintf(why, sizeof(why), "too close to turn at %+d deg", pointAngle(nearest));
    return startBackoff(now, why);
  }
  snprintf(why, sizeof(why), "the path is blocked at %+d deg", pointAngle(blocker));
  return turnOrSidestep(now, direction, 0, true, why);
}

// ---------------------------------------------------------------------------
// Cruising
// ---------------------------------------------------------------------------

Explorer::Motion Explorer::startCruise(uint32_t now) {
  log.add(now, EventLog::INFO, "Cruise: the path is clear");
  currentPhase = CRUISE;
  cruise = Cruise();
  cruise.start = now;
  aim(now, 0);

  const float front = distanceCm(FRONT);
  if (isEcho(front)) {
    cruise.sawFront(front, now);
    cruise.restartStuckWindow(front, now);
  }
  return motion(MOVE_FORWARD, params.cruiseLeaseMs);
}

Explorer::Motion Explorer::stepCruise(uint32_t now) {
  if (elapsed(now, cruise.start, params.cruiseMaxMs)) {
    episode.cruiseEndedByCap = true;
    log.add(now, EventLog::INFO, "Cruise ended: its %d ms are up", params.cruiseMaxMs);
    return endCruise(now);
  }
  if (!readyToPing(now)) return noMotion();

  const int angle = sonar.lookDeg;
  const float cm = kinematics::normalizeDistance(ping(now));

  // Looks that hear nothing at all never renew the lease for long: a sensor
  // that dies mid-cruise stops the rover within one weave, and the silent
  // sweeps that follow halt it.
  cruise.silentLooks = isEcho(cm) ? 0 : cruise.silentLooks + 1;
  if (cruise.silentLooks >= params.silentCruiseLooks) {
    log.add(now, EventLog::WARN, "Cruise ended: %d looks in a row heard no echo", cruise.silentLooks);
    return endCruise(now);
  }

  if (angle == 0) {
    scan.cm[pointOf(FRONT)] = cm;
    // An obstacle does not vanish as the rover closes on it. A near echo
    // that turns into silence was deflected away, not left behind.
    if (!isEcho(cm) && echoVanished(now)) {
      log.add(now, EventLog::INFO, "Cruise ended: the near echo ahead vanished (deflected)");
      return endCruise(now);
    }
    if (isEcho(cm)) {
      if (notChanging(cm, now)) return escapeStuck(now);
      cruise.sawFront(cm, now);
    }
  }

  if (inPath(angle, cm, params.stopCm)) {
    episode.sideStopDeg = angle;
    log.add(now, EventLog::INFO, "Cruise ended: %.0f cm in the path at %d deg", cm, angle);
    return endCruise(now);
  }

  const int weave[4] = {0, params.weaveDeg, 0, -params.weaveDeg};
  cruise.weaveStep = (cruise.weaveStep + 1) % 4;
  aim(now, weave[cruise.weaveStep]);
  return motion(MOVE_FORWARD, params.cruiseLeaseMs);  // a clear look renews the lease
}

// The rover drove: remember how far, for reversing, then look again.
Explorer::Motion Explorer::endCruise(uint32_t now) {
  const uint32_t ran = since(now, cruise.start);
  episode.reverseBudgetMs += static_cast<int32_t>(ran);
  // Any drive means the last avoidance turn found a way out: the full-circle
  // count starts over. Only a long one forgets the turn direction too.
  episode.turnStepsCommitted = 0;
  if (ran >= static_cast<uint32_t>(params.commitReleaseMs)) {
    episode.committedDirection = 0;
    episode.consecutiveStucks = 0;
  }
  // Straight on, what reached the front corners was ahead, where the sweep
  // before and the weave looked (cornerDeg), so this sweep leaves them out.
  return startSweep(now, PATH);
}

Explorer::Motion Explorer::escapeStuck(uint32_t now) {
  // The sonar says clear but nothing ahead is changing: something below the
  // beam is holding the rover. Back off and turn well clear, further each
  // time in a row. Not endCruise(): time spent pushing against something is
  // not open floor, so it must not release the turn direction or reset the
  // counts -- that made the rover ping-pong at a wide low obstacle. Only the
  // driving before the stuck window counts as ground to reverse over.
  log.add(now, EventLog::WARN, "Stuck: the front echo has not changed by %.0f cm in %d ms",
          params.stuckProgressCm, params.stuckWindowMs);
  episode.reverseBudgetMs += static_cast<int32_t>(since(cruise.stuckReferenceAt, cruise.start));
  if (episode.consecutiveStucks < params.maxStuckMultiplier) episode.consecutiveStucks++;
  episode.escapeSteps = params.stuckTurnSteps * episode.consecutiveStucks;
  if (episode.committedDirection == 0) episode.committedDirection = alternateDirection();
  return startBackoff(now, "stuck");
}

// ---------------------------------------------------------------------------
// Turning, backing off, sidestepping, halting
// ---------------------------------------------------------------------------

Explorer::Motion Explorer::turnOrSidestep(uint32_t now, int direction, int minSteps,
                                          bool untilClear, const char* why) {
  const int away = sidestepDirection();
  if (away != 0) return startSidestep(now, away);
  return startTurn(now, direction, minSteps, untilClear, why);
}

Explorer::Motion Explorer::startTurn(uint32_t now, int direction, int minSteps, bool untilClear,
                                     const char* why) {
  const char* side = direction > 0 ? "left" : "right";
  if (untilClear) {
    log.add(now, EventLog::INFO, "Turn %s until the front is clear: %s", side, why);
  } else {
    log.add(now, EventLog::INFO, "Turn %s %d step%s: %s", side, minSteps, minSteps == 1 ? "" : "s", why);
  }
  currentPhase = TURN;
  turn = Turn();
  turn.direction = direction;
  turn.minSteps = minSteps;
  turn.untilClear = untilClear;
  episode.reverseBudgetMs = 0;  // the heading changes: the ground behind is unknown
  return rotateStep(now);
}

Explorer::Motion Explorer::rotateStep(uint32_t now) {
  if (turn.untilClear && ++episode.turnStepsCommitted > params.maxTurnSteps) {
    episode.waitForClearPath = true;
    return halt(now, HALT_BOXED_IN);
  }
  turn.steps++;
  turn.clearLooks = 0;
  turn.stage = ROTATING;
  phaseUntil = now + params.turnStepMs;
  aim(now, 0);
  return motion(turn.direction > 0 ? ROTATE_COUNTERCLOCKWISE : ROTATE_CLOCKWISE, params.turnStepMs);
}

Explorer::Motion Explorer::stepTurn(uint32_t now, bool motorsIdle) {
  if (turn.stage == ROTATING) {
    if (motionDone(now, motorsIdle)) {
      turn.stage = SETTLING;
      phaseUntil = now + params.turnSettleMs;
    }
    return noMotion();
  }
  if (turn.stage == SETTLING) {
    if (!reached(now, phaseUntil)) return noMotion();
    turn.stage = LOOKING;
  }
  if (!readyToPing(now)) return noMotion();

  const float front = kinematics::normalizeDistance(ping(now));
  scan.cm[pointOf(FRONT)] = front;

  if (turn.steps < turn.minSteps) return rotateStep(now);
  if (!turn.untilClear) return startSweep(now);
  if (front <= params.goCm) return rotateStep(now);
  // Clear ahead. Look once more to be sure, then sweep the whole way ahead
  // before moving: the front beam alone misses what is off to either side.
  if (++turn.clearLooks < 2) return noMotion();
  return startSweep(now);
}

bool Explorer::motionDone(uint32_t now, bool motorsIdle) const {
  return motorsIdle && reached(now, phaseUntil);
}

Explorer::Motion Explorer::startBackoff(uint32_t now, const char* why) {
  // Nothing watches behind the rover, so it only ever reverses over ground it
  // has just driven forward across, and never far.
  const int32_t budget = episode.reverseBudgetMs;
  const int32_t ms = budget < params.backoffMaxMs ? budget : params.backoffMaxMs;
  episode.reverseBudgetMs -= ms;
  if (ms > 0) {
    log.add(now, EventLog::INFO, "Reverse %ld ms: %s", static_cast<long>(ms), why);
  } else {
    log.add(now, EventLog::INFO, "No ground behind to reverse over: %s", why);
  }
  currentPhase = BACKOFF;
  phaseUntil = now + static_cast<uint32_t>(ms);
  return ms > 0 ? motion(MOVE_BACKWARD, static_cast<int>(ms)) : stopMotion();
}

Explorer::Motion Explorer::startSidestep(uint32_t now, int direction) {
  currentPhase = SIDESTEP;
  phaseUntil = now + params.sidestepMs;
  episode.sidesteps++;
  episode.reverseBudgetMs = 0;

  SidestepCheck& check = episode.sidestep;
  check.from = -direction;
  log.add(now, EventLog::INFO, "Sidestep away from the %s side: too close to turn beside",
          check.from > 0 ? "left" : "right");
  // Read as the strafe was chosen: a post by a front corner counts, if this
  // sweep looked there, and the check after reads the same points.
  check.withCorners = scan.cornersFresh;
  check.fromBefore = sideLateralCm(check.from, check.withCorners);
  check.otherBefore = sideLateralCm(-check.from, check.withCorners);
  check.pending = true;

  return motion(direction * strafeSign > 0 ? MOVE_LEFT : MOVE_RIGHT, params.sidestepMs);
}

void Explorer::checkSidestepWentAway(uint32_t now) {
  SidestepCheck& check = episode.sidestep;
  check.pending = false;
  const int other = -check.from;
  // Only real echoes say anything about where the rover went.
  if (!sideHeard(check.from, check.withCorners) || !sideHeard(other, check.withCorners)) return;

  const float fromChange = sideLateralCm(check.from, check.withCorners) - check.fromBefore;
  const float otherChange = sideLateralCm(other, check.withCorners) - check.otherBefore;
  // Both flanks moved the wrong way. A rover pinned against the wall moves
  // neither, so being stuck is never mistaken for a mirrored mapping.
  if (fromChange < -1.0f && otherChange > 1.0f) {
    if (++strafeContradictions == 1) {
      strafeSign = -strafeSign;
      log.add(now, EventLog::WARN, "The sidestep went the wrong way: strafing the other way from now");
    } else if (strafeContradictions == 2) {
      log.add(now, EventLog::WARN, "The sidestep went the wrong way again: no more sidesteps");
    }
  }
}

Explorer::Motion Explorer::halt(uint32_t now, const char* reason) {
  log.add(now, EventLog::WARN, "Halted: %s; trying again in %d s", reason, params.haltRetryMs / 1000);
  currentPhase = HALTED;
  episode.haltWhy = reason;
  phaseUntil = now + params.haltRetryMs;
  aim(now, 0);
  return stopMotion();
}

Explorer::Motion Explorer::retryAfterHalt(uint32_t now) {
  log.add(now, EventLog::INFO, "Trying again after the halt");
  episode.committedDirection = 0;
  episode.turnStepsCommitted = 0;
  return startSweep(now);
}

// ---------------------------------------------------------------------------
// Looking and measuring
// ---------------------------------------------------------------------------

void Explorer::aim(uint32_t now, int angleDeg) {
  const int target = kinematics::clampInt(hardware::SERVO_CENTRE_DEG + params.servoDegPerBearing * angleDeg, 0,
                                          hardware::SERVO_MAX_DEG);

  // Settle time grows with how far the servo swings; the first aim assumes
  // the worst case because nothing is known about where it points.
  const int travel = sonar.servoDeg < 0 ? hardware::SERVO_MAX_DEG : abs(target - sonar.servoDeg);
  if (target != sonar.servoDeg) {
    scanner.aim(target);
    sonar.servoDeg = target;
  }
  // Sent on before an earlier aim settled, the servo is somewhere on its
  // way there: never wait less than that aim asked (survey() moves an
  // exploring sweep's first aim, which came from anywhere, a point on).
  const uint32_t settle = params.servoBaseMs + static_cast<uint32_t>(params.servoMsPerDeg * travel);
  if (settleLeft(now) < settle) sonar.readyAt = now + settle;
  sonar.lookDeg = angleDeg;
}

// survey()'s Front and Aim: the sonar held at one angle, pinging as often as
// it may. Moved, it settles first, as for any aim.
void Explorer::lookAt(uint32_t now, int angleDeg) {
  if (currentPhase != LOOK || sonar.lookDeg != angleDeg) {
    currentPhase = LOOK;
    aim(now, angleDeg);
  }
  if (!readyToPing(now)) return;
  const float raw = ping(now);
  Bearing bearing;
  if (bearingAt(angleDeg, bearing)) record(pointOf(bearing), raw);
}

// How long the servo still needs to settle. A stamp more than one
// worst-case settle ahead is no pending settle but an old one, which a
// held look can leave for weeks: compared as signed, one over 24.8 days old
// read as the future and kept the sonar deaf as long again.
uint32_t Explorer::settleLeft(uint32_t now) const {
  const uint32_t worst = params.servoBaseMs + static_cast<uint32_t>(params.servoMsPerDeg * hardware::SERVO_MAX_DEG);
  return timing::leftOf(now, sonar.readyAt, worst);
}

bool Explorer::readyToPing(uint32_t now) const {
  if (settleLeft(now) > 0) return false;
  return !sonar.hasPinged || elapsed(now, sonar.lastPingAt, params.pingIntervalMs);
}

float Explorer::ping(uint32_t now) {
  const float raw = scanner.measureCm();
  sonar.lastPingAt = now;
  sonar.hasPinged = true;
  look.valid = true;
  look.angleDeg = sonar.lookDeg;
  look.cm = kinematics::normalizeDistance(raw);
  pings++;
  if (raw < 0.0f) silentPings++;
  return raw;
}

void Explorer::record(int point, float rawCm) {
  scan.cm[point] = kinematics::normalizeDistance(rawCm);
  scan.measured[point] = true;
  // A corner look hears what is beside the rover, the chassis itself
  // perhaps: it says nothing about the way ahead, so a sweep that hears
  // nothing else is as silent as one that hears nothing.
  if (rawCm >= 0.0f && !isCorner(point)) scan.heardEcho = true;
}

int Explorer::pointAngle(int point) const {
  if (isCorner(point)) return point == 0 ? cornerAngle : -cornerAngle;
  point -= corners;
  const int gap = point / sweepParts;
  const int part = point % sweepParts;
  const int from = angleOf(static_cast<Bearing>(gap));
  if (part == 0) return from;
  const int to = angleOf(static_cast<Bearing>(gap + 1));
  // Rounded half away from zero, so the two sides mirror each other: 17.5
  // and -17.5 degrees are 18 and -18.
  return static_cast<int>(lroundf(from + (to - from) * part / static_cast<float>(sweepParts)));
}

int Explorer::firstSweepPoint(SweepPoints points) const { return points == WITH_CORNERS ? 0 : pointOf(LEFT); }

int Explorer::lastSweepPoint(SweepPoints points) const {
  return points == WITH_CORNERS ? lastPoint() : pointOf(RIGHT);
}

int Explorer::nextSweepPoint(int point) const {
  const int stride = scan.points == BEARINGS ? sweepParts : 1;
  const int next = point + (scan.leftToRight ? stride : -stride);
  return next >= firstSweepPoint(scan.points) && next <= lastSweepPoint(scan.points) ? next : -1;
}

bool Explorer::onBearing(int point) const {
  return point >= pointOf(LEFT) && point <= pointOf(RIGHT) && (point - corners) % sweepParts == 0;
}

int Explorer::angleOf(Bearing bearing) const {
  switch (bearing) {
    case LEFT: return params.sweepOuterDeg;
    case FRONT_LEFT: return params.sweepInnerDeg;
    case FRONT: return 0;
    case FRONT_RIGHT: return -params.sweepInnerDeg;
    case RIGHT: return -params.sweepOuterDeg;
    case BEARING_COUNT: break;
  }
  return 0;
}

bool Explorer::bearingAt(int angleDeg, Bearing& bearing) const {
  for (int i = 0; i < BEARING_COUNT; i++) {
    if (angleOf(static_cast<Bearing>(i)) != angleDeg) continue;
    bearing = static_cast<Bearing>(i);
    return true;
  }
  return false;
}

// The readings a decision is made on, left to right, each bearing's after its
// name and the points between unnamed: "-" for no echo.
void Explorer::logSweep(uint32_t now) {
  static const char* const NAMES[BEARING_COUNT] = {"L", "FL", "F", "FR", "R"};
  char line[EventLog::TEXT_MAX];
  size_t used = static_cast<size_t>(snprintf(line, sizeof(line), "Sweep (cm):"));
  for (int point = 0; point <= lastPoint(); point++) {
    if (isCorner(point) && !scan.cornersFresh) continue;  // not looked at this sweep
    char word[12];  // " FR 999" at most: an echo is under DISTANCE_FAR_CM
    int n = 0;
    if (onBearing(point)) n = snprintf(word, sizeof(word), " %s", NAMES[(point - corners) / sweepParts]);
    n += isEcho(scan.cm[point]) ? snprintf(word + n, sizeof(word) - n, " %.0f", scan.cm[point])
                                : snprintf(word + n, sizeof(word) - n, " -");
    // The default sweep's line is whole; the finest one's is longer than a
    // log line, and ends at its last whole reading rather than cut one.
    if (used + n >= sizeof(line)) break;
    used += static_cast<size_t>(snprintf(line + used, sizeof(line) - used, "%s", word));
  }
  log.add(now, EventLog::INFO, "%s", line);
}

// ---------------------------------------------------------------------------
// Reading the scan
// ---------------------------------------------------------------------------

// Is a return at this angle inside the rover's forward path, and nearer than
// the limit? Testing the path rather than the ray is what lets the rover
// enter a corridor whose walls are close at the sides but not in its way.
bool Explorer::inPath(int angleDeg, float cm, float limitCm) const {
  const float forward = cm * cosf(radians(angleDeg));
  const float lateral = lateralOf(angleDeg, cm);
  return lateral <= params.halfWidthCm + params.pathMarginCm && forward <= limitCm;
}

// The point nearest the rover in its path were it facing headingDeg, nearer
// than limitCm, or -1 where that path is clear. Facing ahead it reads every
// point but the two flank bearings, which see a corridor's walls beside the
// rover: those are for veering, sidestepping and room to rotate. Facing
// elsewhere it reads the points as far round from that heading, so a
// heading a turn could end on is judged as the cruise after it would be.
// A corner look counts only where it heard a post (cornerIsPost), never a
// wall along the side.
int Explorer::pathBlocker(float limitCm, int headingDeg) const {
  const int reach = angleOf(LEFT);
  int nearest = -1;
  for (int point = 0; point <= lastPoint(); point++) {
    const int offDeg = pointAngle(point) - headingDeg;
    if (isCorner(point) && !cornerIsPost(cornerSide(point))) continue;
    if (isCorner(point) && headingDeg == 0) {
      // Beside a front corner: driving straight on, the corner passes a
      // post within cornerMarginCm of the side, with no drift to allow for.
      if (pointLateralCm(point) > params.halfWidthCm + params.cornerMarginCm) continue;
    } else if (abs(offDeg) >= reach || !inPath(offDeg, scan.cm[point], limitCm)) {
      // Turned toward its side, a post by a corner is ahead: it closes the
      // headings it would be in the path of, as any point does.
      continue;
    }
    if (nearest < 0 || scan.cm[point] < scan.cm[nearest]) nearest = point;
  }
  return nearest;
}

// The nearest of the points the path reads facing ahead: what a turn's first
// step meets.
int Explorer::nearestAheadPoint() const {
  int nearest = pointOf(LEFT) + 1;
  for (int point = nearest + 1; point < pointOf(RIGHT); point++) {
    if (scan.cm[point] < scan.cm[nearest]) nearest = point;
  }
  return nearest;
}

float Explorer::lateralCm(Bearing bearing) const {
  return lateralOf(angleOf(bearing), distanceCm(bearing));
}

float Explorer::pointLateralCm(int point) const { return lateralOf(pointAngle(point), scan.cm[point]); }

// A wall beside the rover reads at about the same distance sideways at the
// flank bearing and at the corner, both cones taking its nearest part. A
// chair leg by the corner is out of the flank's cone, which hears something
// further out, or nothing.
bool Explorer::cornerHeard(int side) const {
  return corners && scan.cornersFresh && isEcho(scan.cm[cornerPoint(side)]);
}

// Inside the chassis's line nothing runs along the side: whatever the flank
// hears, the corner drives into it.
bool Explorer::cornerIsPost(int side) const {
  if (!cornerHeard(side)) return false;
  const float corner = pointLateralCm(cornerPoint(side));
  const int flank = flankPoint(side);
  return corner < params.halfWidthCm || !isEcho(scan.cm[flank]) ||
         pointLateralCm(flank) > corner + params.pathMarginCm;
}

bool Explorer::sideHeard(int side, bool withCorner) const {
  return isEcho(scan.cm[flankPoint(side)]) || (withCorner && cornerHeard(side));
}

float Explorer::sideLateralCm(int side, bool withCorner) const {
  const float flank = pointLateralCm(flankPoint(side));
  return withCorner && cornerHeard(side) ? fminf(flank, pointLateralCm(cornerPoint(side))) : flank;
}

// Room to rotate in place: both flanks clear of the corners' swing, or one
// tight side a sidestep can clear first. The corner looks count only through
// the sidestep, which they can prompt (strafing from a post) or forbid
// (toward one): a post one hears lies outside the circle the corners swing
// through unless it reads under about 8 cm (the sensor is at the front
// edge, 12.75 cm ahead of the centre), so the flanks alone say whether the
// rover may rotate where it is.
bool Explorer::roomToRotate() const {
  const bool flanksClear = lateralCm(LEFT) >= params.rotateClearanceCm &&
                           lateralCm(RIGHT) >= params.rotateClearanceCm;
  return flanksClear || sidestepDirection() != 0;
}

// The side to turn to until the rover drives clear: chosen once and then kept,
// so the rover does not dither between sides in a corner. A long cruise or a
// halt's retry forgets it.
int Explorer::commitTurnDirection() {
  if (episode.committedDirection == 0) episode.committedDirection = chooseTurnDirection();
  return episode.committedDirection;
}

// +1 to turn left, -1 to turn right. Toward the side whose nearest opening
// is nearer straight ahead, so the turn is shorter, however open the other
// side is further round. An opening is a point the rover could cruise
// toward: facing it, nothing within goCm is in its path (opensToward()). So
// a far reading between two near ones is no opening where the rover would
// not fit between them. Where both open as near, or neither opens, toward
// the side more open on average, each reading capped so that one far echo
// cannot outvote a nearer wall.
int Explorer::chooseTurnDirection() {
  const float cap = params.turnCompareCapCm;
  // The corner looks are left out: what they see is beside the rover, no
  // opening a turn could face.
  const int front = pointOf(FRONT);
  const int side = front - corners;  // how many points lie each side
  int leftOpening = side + 1;        // points out from the front; past the sweep: none
  int rightOpening = side + 1;
  float leftMinusRight = 0;
  for (int i = 1; i <= side; i++) {
    if (leftOpening > side && opensToward(front - i)) leftOpening = i;
    if (rightOpening > side && opensToward(front + i)) rightOpening = i;
    leftMinusRight += fminf(scan.cm[front - i], cap) - fminf(scan.cm[front + i], cap);
  }
  if (leftOpening != rightOpening) return leftOpening < rightOpening ? +1 : -1;
  const float meanDifference = leftMinusRight / side;
  if (fabsf(meanDifference) < params.turnTieCm) return alternateDirection();
  return meanDifference > 0 ? +1 : -1;
}

// Front clear but converging on a wall at one side: step away from it. A flank
// this close is too close to rotate beside, so in practice this is a sidestep
// (turnOrSidestep), taken only when the other side has room for it.
int Explorer::veerDirection() const {
  const float close = params.halfWidthCm + params.sideMarginCm;
  const bool closeLeft = sideLateralCm(+1) <= close;
  const bool closeRight = sideLateralCm(-1) <= close;
  if (closeLeft == closeRight) return 0;
  return closeLeft ? -1 : +1;
}

// A flank too close to rotate beside, with room on the other side: strafe
// away first (+1 left, -1 right). Mecanum wheels can; a tank-steer rover could not.
int Explorer::sidestepDirection() const {
  if (episode.sidesteps >= params.maxSidesteps || strafeContradictions >= 2) return 0;
  const bool tightLeft = sideLateralCm(+1) < params.rotateClearanceCm;
  const bool tightRight = sideLateralCm(-1) < params.rotateClearanceCm;
  if (tightLeft == tightRight) return 0;
  const float otherSide = tightLeft ? sideLateralCm(-1) : sideLateralCm(+1);
  if (otherSide < params.rotateClearanceCm + params.sidestepRoomMarginCm) return 0;
  return tightLeft ? -1 : +1;
}

bool Explorer::echoVanished(uint32_t now) const {
  return cruise.lastFrontEchoCm >= 0.0f && cruise.lastFrontEchoCm < params.suspectNearCm &&
         !elapsed(now, cruise.lastFrontEchoAt, params.suspectWindowMs);
}

// Stuck: a front echo that has not changed, either way, over a whole window
// of driving. Closing is progress; so is a reading that grew because the beam
// moved on to something farther (a chair leg passing out of the cone). Only
// a reading that stays put means the wheels are held.
bool Explorer::notChanging(float frontCm, uint32_t now) {
  if (cruise.hasStuckReference) {
    if (!elapsed(now, cruise.stuckReferenceAt, params.stuckWindowMs)) return false;
    // Stuck: keep the reference, whose time escapeStuck() needs.
    if (fabsf(cruise.stuckReferenceCm - frontCm) < params.stuckProgressCm) return true;
  }
  cruise.restartStuckWindow(frontCm, now);
  return false;
}

int Explorer::alternateDirection() {
  preferLeft = !preferLeft;
  return preferLeft ? +1 : -1;
}

// Deterministic pseudo-random left or right, so the host tests can replay it.
int Explorer::wanderDirection() {
  wanderSeed = wanderSeed * 1103515245u + 12345u;
  return (wanderSeed >> 16) & 1 ? +1 : -1;
}
