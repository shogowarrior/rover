# Bench checklist

The host tests prove the firmware's logic. They cannot know how the robot is
wired: which motor is on which terminal, which way the servo turns, where the
second sonar points. This checklist finds out, safely, in an order where each
step relies only on the ones before it.

Everything here is operator work: it involves flashing, wiring and sometimes a
pin change. Record what you find (in [Readme.md](Readme.md),
[BOM.md](BOM.md) and the comments in [src/Pins.h](../src/Pins.h)) so nobody
has to repeat it.

## 0. Before you start

1. **Put the rover on a stand with all four wheels off the ground before you
   switch it on.** Every boot starts in manual, but the checks below turn the
   wheels, and firmware built with `AUTONOMOUS_AT_POWER_ON` on would start
   exploring straight away.
2. Flash over USB and watch the serial monitor:
   ```
   ~/.platformio/penv/bin/pio run -e car_wire -t upload
   ~/.platformio/penv/bin/pio device monitor -e car_wire
   ```
   The rover's log is echoed there, a line each, its time since boot and
   whose it is first. Expect
   `[0.405] ROVER Boot after a power-on or EN reset, in manual mode` and,
   once WiFi is up, `ROVER Online at <address>: the link and OTA are up`.
   If you see `ROVER WARN Motor shield: no answer on I2C at 0x60; no wheel
   will turn`, stop and reseat or power the shield: nothing below will
   work. Telemetry says the same with `"motorsReady": false`, so you can
   check it without the serial monitor.
3. Connect the keyboard client and press **space**. That takes control
   (each telemetry line starts `MANUAL`) and stops the wheels:
   ```
   python3 client/drive.py --host <address>
   ```
   It starts at speed 64, which is plenty on the stand. `-` lowers it.
4. Some steps need move codes `drive.py` has no key for. This sends one code
   for three seconds, re-sending it the way the panel does, then stops:
   ```
   python3 - <address> <code> <<'EOF'
   import asyncio, json, sys, websockets

   async def main(host, move, speed=60):
       async with websockets.connect(f"ws://{host}:81") as ws:
           for _ in range(15):  # 3 s: re-send every 200 ms, as the panel does
               await ws.send(json.dumps({"move": move, "speed": speed, "duration": 400}))
               await asyncio.sleep(0.2)
           await ws.send(json.dumps({"move": 0, "speed": 0}))

   asyncio.run(main(sys.argv[1], int(sys.argv[2])))
   EOF
   ```

[mecanum.md](mecanum.md) has the expected direction of every wheel for every
code.

## 1. Motor polarity and terminals (on the stand)

The firmware drives front-left from M2, front-right from M1, rear-right from
M4 and rear-left from M3 (`pins::MOTOR_TERMINAL = {2, 1, 4, 3}`).
[Readme.md](Readme.md)'s table says otherwise. At most one is right.

1. **Polarity.** Press `w` (code 1, `MOVE_FORWARD`). All four wheels should
   turn forward. A wheel turning backward has its two motor leads reversed:
   swap them at its shield terminal. There is no firmware setting for this.
2. **Terminals.** Send code 5 (`MOVE_DIAGONAL45`): only front-left and
   rear-right should turn, both forward. Then code 13
   (`PIVOT_SIDEWAYS_FORWARD_RIGHT`): only front-left (forward) and
   front-right (backward).
3. If other wheels turned, work out the real wiring. Code 5 energises M2 and
   M4; code 13 energises M2 and M1. So the wheel that turned both times is on
   **M2**, the other one in code 5 is on **M4**, the other one in code 13 is
   on **M1**, and the wheel that never turned is on **M3**.
4. **Fix:** either move the motor wires to match `src/Pins.h`, or set
   `MOTOR_TERMINAL` to the terminals you found, in the order front-left,
   front-right, rear-right, rear-left. That is a pin change: the operator's
   call, flashed over USB, in the same change as correcting the table in
   Readme.md. Then repeat steps 1 and 2.
5. Press `d` (code 3, strafe right) and `e` (code 17, rotate clockwise) and
   compare every wheel with mecanum.md.

## 2. Mecanum wheel placement (on the floor)

Only once section 1 passes. On a clear floor at speed 64 or lower:

- `w` drives forward, `e` rotates clockwise seen from above, and `d` strafes
  right **without turning**.
- **If `d` rotates the rover, or it hardly moves:** two wheels of the same
  type are on one side or one axle. Diagonally opposite wheels must be the
  same type: front-left matches rear-right, front-right matches rear-left.
  Swap wheels until they do.
- **If `d` strafes left** while `w` is right (and `e` rotates only weakly, or
  the wrong way): the whole pattern is mirrored. Swap front-left with
  front-right and rear-left with rear-right.
- Seen from above, the top rollers of the four wheels form an X, each
  pointing toward the middle of the chassis; the rollers touching the ground
  form a diamond.

Do not fix wheel placement in software: every client and the autonomy share
the same table.

**Pivots, before anyone switches to ADVANCED.** Once the moves above are
right, send each pivot (codes 9 to 16) with the script in section 0, step 4,
and watch which pair drives and which way the rover goes.
[mecanum.md](mecanum.md) has all eight; for example:

- Code 9 (`PIVOT_RIGHT_FORWARD`): only the left-hand wheels turn, forward,
  and the rover moves **forward** with its nose turning right, about its
  right wheels. Code 10 drives the same pair backward.
- Code 13 (`PIVOT_SIDEWAYS_FORWARD_RIGHT`): only the front axle turns, and
  the front swings right about the rear axle. Code 15 swings the rear right,
  about the front axle.

The rows follow the reference table, so with `w` and `d` right, a pivot that
travels against its name means a wrong row: fix it in
`src/MovePatterns.cpp`, with its test in `test/test_move_patterns`, and in
`RoverSim.WHEELS` in `extras/joystick/src/sim.ts`. How far a pivot swings is
for the floor to show: with rollers that never slip, as the panel's
simulator models them, no row needs a released wheel to turn, so the
released gearboxes change nothing there, and slip and grip decide the rest.
Write what you see in mecanum.md.

## 3. Scanner left and right (on the stand)

Set the sonar to Sweep first (the panel's Options, Rover): the default,
Front, holds it straight ahead after one sweep. In manual mode the rover then
holds still but keeps sweeping its five bearings, so the distances stay live.

1. Hold a book or a flat hand about 15 cm from the sensor, level with it, at
   the rover's **left**. Within two seconds the `L` reading on `drive.py`'s
   telemetry line (the leftmost wedge on the panel) should drop to about 15,
   and `R` should not.
2. **If `R` drops instead,** the servo turns the other way from what the
   firmware assumes. Set `servoDegPerBearing = +1` in `ExploreParams`
   ([src/Explorer.h](../src/Explorer.h)). Leaving it mirrored makes the rover
   turn toward the nearer wall instead of away from it.
3. Hold the book 30 cm straight ahead: `F` should drop to about 30.
4. **Exploring's finer sweep**, with the wheels clear of the stand: press
   Autonomous (the wheels will turn; Stop ends it) and watch the servo stop
   at nine points a sweep, not five. The panel's Log shows a line for each
   sweep, such as `Sweep (cm): L 120 95 FL 88 - F 45 70 FR 80 31 R 30`: each
   bearing's reading after its name, the points between unnamed. Stand a
   bottle about 30 cm away, a little left of straight ahead (about 18
   degrees, between the `F` and `FL` wedges): the number between `FL` and
   `F` should drop to about 30, and the next line should say the rover turns
   because `the path is blocked at +18 deg`, not "Cruise: the path is
   clear". A sweep
   takes about a second. If neighbouring readings of a still scene jump
   about, the servo is still moving when it pings: raise `servoBaseMs` in
   `ExploreParams` ([src/Explorer.h](../src/Explorer.h)).
5. **The corner looks,** exploring as in step 4: on every sweep but the one
   after a cruise, the servo stops once more past each end, at +-80 degrees
   (servo 10 and 170, its safe reach), and the sweep's line has a reading
   outside `L` and `R`, unnamed: `Sweep (cm): 210 L 120 95 FL ... R 30 28`.
   With nothing within half a metre at the sides, both should be far or
   `-`. **A number under about 15 at a corner with nothing there** means the
   sensor hears the rover itself (the chassis or a front wheel) at that
   angle. On the floor that rover would strafe away, then turn a full circle
   and halt `boxed in`, each sweep's decision saying `the path is blocked at
   +80 deg` (or -80): safe, but stuck. Set `cornerDeg = 70` in
   `ExploreParams` ([src/Explorer.h](../src/Explorer.h)), which turns the
   corner looks off, and say so in the project's chat. Then stand a bottle
   beside the front-left corner, about 1 cm out from the side and level with
   the front: the reading outside `L` should drop to about 9, and the next
   line should be `Sidestep away from the left side: too close to turn
   beside`, not "Cruise: the path is clear".

## 4. Echo levels and the GPIO12 hazard

1. **Level shifting.** The HC-SR04 is a 5 V part and drives ECHO to 5 V; the
   ESP32 is not 5 V tolerant. Follow each ECHO wire (the scanner's to GPIO12,
   the second sensor's to GPIO19) from sensor to board. There must be a
   divider (for example 1 kOhm in series and 2 kOhm to ground, giving 3.3 V)
   or a level shifter channel on each. If there is not, fit one before going
   further. A 3.3 V sonar such as the RCWL-1601 avoids the problem (see the
   [roadmap](ROADMAP.md)).
2. **GPIO12.** The scanner's ECHO is on GPIO12 (D8 on the silkscreen), a
   strapping pin: held high at reset, it sets the flash supply to 1.8 V and
   the board does not boot. Power-on (EN included) and RTC-watchdog resets
   sample it, and so does a supply sag deep enough to become a power-on
   reset. The reset after a crash, the loop watchdog or the brownout detector
   (a software reset in this build) does not.
   On the stand, power-cycle ten times and check it boots every time (serial
   output, or telemetry returning). An occasional dead boot is this.
3. **Fix, whenever the wiring is next open.** Each option is the operator's
   call:
   - **(a) Move the echo to GPIO34 (preferred).** Move that ECHO wire,
     through its divider, to GPIO34, labelled A3, which is input-only with no
     strapping role, and change `pins::SCAN_ECHO` to 34 in `src/Pins.h` in the
     same change. Flash over USB, then repeat section 3. Run `/pin-audit`.
   - **(b) A 10 kOhm pull-down on GPIO12** helps only while the echo line
     idles low. It cannot overpower an echo the sensor drives high mid-ping,
     and a divider's resistor to ground already does the same job.
   - **(c) Burn the flash-voltage eFuse:**
     `espefuse.py --port <port> set_flash_voltage 3.3V` fixes the flash
     supply at 3.3 V, so GPIO12 is ignored at boot. Valid only for a module
     whose flash runs at 3.3 V, as the ESP32-WROOM-32's does. It is
     permanent: an eFuse cannot be unburned.
   - **(d) Recovery, if it will not boot:** disconnect the wire from GPIO12,
     jumper GPIO0 to GND and power-cycle. The D1 R32 has no BOOT button:
     GPIO0 is the first pin of the power header, above 5V, and the shield
     may need lifting to reach it. The ROM bootloader then waits for
     esptool, and a USB flash works again. Remove the jumper afterwards, or
     every reset stops in the bootloader.

## 5. The second HC-SR04

It is wired (TRIG GPIO18, ECHO GPIO19) and powered, but the firmware never
reads it, because nobody has recorded where it points.

- Look: does it face forward, down or backward, and how high is it?
- Write that in the comment above `BOTTOM_TRIG` in `src/Pins.h` and in
  BOM.md.
- Then decide what it is for. Facing forward at bumper height it catches
  obstacles under the servo sonar's beam; facing backward it covers the
  reversing the rover now does blind. The roadmap discusses both. Nothing
  changes in the firmware until that decision.

## 6. Gamepad (only if you use it)

Build and flash `car_wire_gamepad`. `PS3_HOST_MAC` in
[src/Features.h](../src/Features.h) must be the host address stored in the
pad (set with SixaxisPairTool or sixaxispairer). Pairing changes the board's
MAC address, WiFi included, so DHCP reservations may need updating. Watch
with `python3 client/drive.py --listen`; a listener never stops the rover.

`car_ota` builds without the pad, so an OTA update removes it and gives the
board its own MAC address back. On a gamepad rover, set
`ROVER_ENABLE_GAMEPAD` to 1 in `src/Features.h` before flashing over WiFi;
every environment then has the pad.

On the stand:

- Left stick **up** drives forward (all four wheels forward, telemetry
  `MOVE_FORWARD`); stick right strafes right.
- **L2** rotates left (`ROTATE_COUNTERCLOCKWISE`), **R2** rotates right.
  Earlier firmware had them the other way round.
- Pulling a trigger further turns faster, right to the end of its travel.
  Earlier firmware reached its top rotate speed at half a pull.
- Holding the stick keeps the wheels turning; releasing it stops them.
  **START** switches to autonomous, or restarts exploration that has halted.
- **Cross** stops an exploring rover and leaves it in manual. Pressed while
  the stick is held, it stops the wheels, and the stick drives again only
  once released and pushed again.
- Switching the pad off while holding the stick stops the wheels within half
  a second.
- **SELECT** switches to ADVANCED (the LEDs show player 2). Holding **L1**
  with the stick up and to the right then shows `PIVOT_RIGHT_FORWARD` and
  turns only the left-hand wheels, forward; up and to the left shows
  `PIVOT_LEFT_FORWARD` and turns only the right-hand wheels, forward. The
  stick's quadrant picks the pivot ([mecanum.md](mecanum.md)), so a push
  straight up can show either. SELECT again goes back to NORMAL.
- **D-pad up** and **down** step the top speed by 25: the stick fully
  pushed drives faster, then slower. The log says each new top speed.
  Switch the pad off and on: it starts again from 50.
- The **right stick** pans the sonar, left and right, faster the further it
  is pushed; telemetry's `sonar` shows `AIM` and `aim` the angle, and the
  servo follows. **R3** (the right stick pressed) points it straight ahead
  (`FRONT`), **Triangle** sets it sweeping (`SWEEP`). None of them takes
  control or stops an exploring rover.
- Turn **pad control** off from the panel's Options: player LED 4 lights,
  the sticks, triggers and the other buttons do nothing, and **Cross**
  still stops the rover. A stick held as it goes off stops the wheels at
  once. On again, LED 1 or 2 shows the scheme, and the stick drives once
  it has been let go.

If the stick drives backward while `w` in `drive.py` drives forward, or L2 and
R2 are swapped, the fault is in `kinematics::translateGamepad`
([src/Kinematics.cpp](../src/Kinematics.cpp)); fix it there together with its
test in `test/test_kinematics`. The timing rules (re-sending, silence, START,
SELECT, Cross, when the player LEDs are rewritten) are in `GamepadSession`, tested in
`test/test_gamepad`.

## 7. Reset behaviour

With the rover on the stand, running and connected:

1. Flash over WiFi: `~/.platformio/penv/bin/pio run -e car_ota -t upload`
   (on a gamepad rover, read section 6 first). The wheels stop as the upload
   starts, and the rover drops to manual even if the upload then fails.
   After it reboots, telemetry must show `MANUAL` and the wheels must stay
   still. Any reset other than a power-on (OTA, crash, watchdog, brownout)
   starts in manual.
2. Press EN or power-cycle: the mode is `MANUAL` and the wheels stay still;
   the sonar sweeps once, then does what its setting says (Front, the
   default, holds it straight ahead). A USB flash resets the
   board through EN too, and comes up the same way.
   Press EN while the wheels turn: they keep turning while you hold it and
   for about half a second after, because the shield's PWM chip is not reset
   with the ESP32 and only the rebooted firmware releases them. If they never
   stop, the board did not boot: cut the motor power and see section 4.
3. If the rover explores after an OTA flash, look at `startupMode()` in
   [src/main.cpp](../src/main.cpp) and `AUTONOMOUS_AT_POWER_ON` in
   `src/Features.h`.

## 8. Motor voltage and noise

PWM duty is a fraction of the pack voltage. The 3S pack gives 11.1 to 12.6 V;
TT motors are rated about 3 to 6 V. At PWM 255 they see about twice their
rating, which overheats them and wears the brushes and gears.
`tuning::MOTOR_SPEED_LIMIT` in [src/Tuning.h](../src/Tuning.h) is still 255
until the operator decides. (The shield itself is fine: it drives motors from
4.5 to 13.5 V.)

Measure the pack at the shield's motor power terminal, then pick one:

- **Cap the duty:** set `MOTOR_SPEED_LIMIT` to about 120, roughly 5.9 V from a
  full pack, in src/Tuning.h and in its copy, the panel simulator's clamp, in
  [extras/joystick/src/protocol.ts](../extras/joystick/src/protocol.ts)
  (`tools/check_protocol.py` fails until the two match). Every source is
  clamped to it, so the panel's slider above 120 simply drives at 120.
- **Regulate the supply:** feed the motors from a 6 V buck regulator and keep
  255. The same duty then gives about half the voltage, so raise
  `EXPLORE_SPEED` (64) and `GAMEPAD_MAX_SPEED` (50) by about two times, or
  the rover will barely move.

**Motor noise.** Brushed motors spark at their commutators, and that noise
resets ESP32s and corrupts I2C. Solder a 100 nF ceramic capacitor across each
TT motor's two terminals, at the motor, and fit a bulk electrolytic (for
example 470 uF, rated 25 V or more) across the shield's motor power terminal.
Suspect noise when the board resets as motors start or reverse, when
telemetry shows `"motorsReady": false` after a reset, or when a wheel does
not do what telemetry says. The firmware rewrites a held move every 500 ms
(`tuning::MOTOR_REFRESH_MS`), and writes the stop that ends a move once more
500 ms later, to repair a lost I2C write; that is a patch, not a cure.

## 9. Failsafes, end to end

The host tests cover the logic; this checks it on the board. On the stand,
drive with `w` held down, then:

- Quit `drive.py` with `x`: the wheels stop at once.
- Turn off the laptop's WiFi (the rover gets no goodbye): the wheels stop
  within 1.5 s, the longest any one command runs.
- In autonomous mode, switch off the access point: the wheels stop within a
  few seconds, once the WiFi stack notices, and after it reconnects the
  telemetry shows `MANUAL`.

Only when every section passes should the rover go on the floor on its own.

## 10. Updating from the panel

The first time, the rover needs firmware that takes updates over the link,
and an OTA password: set one in the WiFi settings header (the template shows
how) and flash this build over USB or with `car_ota`. Then, on the stand,
running and connected from the panel, with the gear's Options open and the
password typed in:

1. **What it runs.** Firmware shows "Rover runs" and a short build id. A
   rover on older firmware shows none, and Update stays off, saying why.
2. **Choosing.** Build, then Choose file and pick
   `.pio/build/car_wire/firmware.bin` (or `car_wire_gamepad`'s, on a gamepad
   rover): its size and build show. Pick `bootloader.bin` or
   `partitions.bin` from the same folder: the panel refuses it.
3. **An update.** Press Update. The wheels stay still, the bar fills (about
   900 KB, so give it a minute or so; note how long it takes), the rover
   restarts, and the link goes. Telemetry after you connect again must show
   `MANUAL` with the wheels still, and Options must say the rover runs the
   file sent. Try it from Chrome and from Firefox.
4. **What ends one.** Start an update each time, then:
   - push the stick, press a drive key or turn Autonomous on: the update
     stops with "The rover was driven, so the update stopped.";
   - press Stop: the update carries on;
   - press Cancel: it stops with "Cancelled.";
   - close the panel's tab: the rover gives up within 5 s;
   - start one from a second tab while the first runs: the second is
     refused with "Another update is under way.".
   After each, the rover runs the firmware it had: Options shows the same
   build as before, and after EN too.
5. **The password.** Update with no password typed stops with "This rover
   has an OTA password: type it in, then press Update again.", and with a
   wrong one with "Wrong OTA password."; either way the old firmware stays.
   The right one works. A rover flashed with no OTA password set refuses
   every update from the panel: "This rover has no OTA password, and
   updates from the panel need one: see the README."
   `car_ota` with `PLATFORMIO_UPLOAD_FLAGS=--auth=...` still works too.
6. **Trial boot.** Right after an update, Update again: the rover refuses,
   saying it is still trying out new firmware, until it has run half a
   minute on WiFi. Then build a copy whose WiFi settings name a network that
   is not there, and send it from the panel. It restarts and never comes
   back on the link. Press EN (on the stand). The
   board must come back on the previous firmware, on WiFi, and Options must
   show the build it ran before. Any reset within half a minute of an
   update, a brownout as the motors start or the serial monitor opening
   among them, does the same: telemetry's build says which runs.
7. **Web pages.** From a page served on the internet (any site's console:
   `new WebSocket("ws://<rover>:81")`), the connection must be refused. The
   panel from a file, and `client/drive.py`, still connect. A page can still
   get in from a sandboxed frame, whose origin reads like a file's, which is
   why updates need the password.

## 11. Controllers, settings and the log

On the stand, running and connected from the panel, with the log open
(the Log button on the scan's readouts). A serial monitor on the USB cable is a controller too: opening it
resets the board through EN on most boards, which comes up in manual.

1. **The serial console.** Open it at 115200 baud
   (`~/.platformio/penv/bin/pio device monitor -e car_wire`): every line of
   the rover's log prints there, after whose it is. Type
   `{"move": 1, "speed": 120, "duration": 1000}` and Enter: the wheels turn
   forward for a second and stop. Type `{"move": 0}`: a stop. Type
   `{"settings": {"sonar": "SWEEP"}}`: the sonar sweeps, and the panel's
   Options shows Sweep. A line that is not JSON is logged as ignored.
2. **The priority.** With the default order (USB, the pad, WiFi), hold a
   drive on the panel's stick and send a move from the serial console: the
   console takes over at once, and the log says USB has control. Within a
   second of the console's last move, the panel's stick is refused, once,
   in the log ("Refused ...: USB has control"), and its Stop still stops the
   wheels. A second later the panel drives again. With a pad, the same
   between the pad and the panel. Change the order in Options and try again.
3. **Settings last.** Change the sonar, the aim, the order and the checks
   at boot in Options. Wait three seconds with the wheels still: the log
   says "Settings: saved". Press EN: the log says "Settings: from flash",
   and Options shows what you set. The mode is still `MANUAL`: starting
   mode is no setting.
4. **The checks.** Run checks from Options, on the stand: the panel asks
   first. The log reports the shield, each bearing's echoes, then each wheel
   alone and each move. Any drive, Stop or Autonomous ends them at once, and
   so does switching to another window mid-run: within a second no other
   wheel turns, and the log says "Checks stopped: no RUN_CHECKS". Run them
   again and, while a wheel turns, press Cross on the pad (or Space in
   `drive.py`): the checks end and do not start over, though the panel
   was still holding them. Type
   `{"move": 20}` once into the serial console: the shield and the sonar
   are checked, and the checks stop before the wheels. Turn the checks at
   boot on and press EN: the log reports the shield and the sonar, and no
   wheel turns.
5. **Keeping it.** On a computer on the same network,
   `python3 client/ws.py --db rover.db --prometheus 9101` records the
   stream and serves `http://127.0.0.1:9101/metrics`; after a minute,
   `sqlite3 rover.db "SELECT src, text FROM log ORDER BY at"` lists the
   log with whose each line is.
