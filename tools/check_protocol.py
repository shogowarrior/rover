#!/usr/bin/env python3
"""Check that every client agrees with the firmware on the wire protocol.

The firmware defines the protocol once, in src/, but the Python clients and
the browser panel each carry copies of parts of it: move codes, the port,
thresholds, sentinels, command timing and how many log lines the recorder
remembers against how many the rover resends (MIRRORS below), scan angles,
telemetry keys and command fields, the keys of every frame the rover sends
(telemetry, log lines, metrics, settings, and the keys inside the last two)
that client/recorder.py, client/ws.py and client/drive.py read, the
control-scheme names and message, the mode names and pad states telemetry
reports, the controllers' names, the settings message and the names in it
(sonar modes, the controllers), and a firmware update's names and piece
size.
Each Checker method says what it compares and why; main() runs them all.
The panel's copies this script compares are in
extras/joystick/src/protocol.ts, except the bearings (BEARINGS, in
extras/joystick/src/scan.ts); its telemetry reads, commands and bearings are
looked for in every extras/joystick/src/*.ts.

Nothing at build time notices when a copy drifts, and a drifted copy fails
quietly -- a key that sends the wrong motion, a panel that shows a clear path
where the rover sees an obstacle, a held stick that stutters, a readout that
shows a dash forever because a key was renamed. This script is that check;
CI runs it, and so does the build hook after an edit to any file it reads.

    python3 tools/check_protocol.py

It exits non-zero, naming the file and both values, on any mismatch. It also
fails when something it looks for is missing, so that renaming one cannot
quietly switch its check off: if a client renames a constant, update the
tables below to match.

Not covered: client/rover.ipynb, which imports its numbers from drive.py, as
client/ws.py does its port; where client/recorder.py keeps each key it
reads (its database's columns, its exporter's series), which
client/test_recorder.py checks against the frames in test/vectors/; a key
a Python client reads through a variable (data.get(key)), which is checked
only where the key comes from a table read here (BEARINGS, METRIC_KEYS); the
default host address, which is per-network
configuration every client lets the operator override; the panel's stick
mapping and the move names telemetry reports, in
extras/joystick/src/mecanum.ts, which extras/joystick/test/mecanum.test.ts
checks instead; and the panel's simulator's copies in
extras/joystick/src/sim.ts (the wheel table from src/MovePatterns.cpp, the
sweep timing from ExploreParams, the telemetry keys it writes and the
command duration cap from src/Tuning.h), which
extras/joystick/test/sim.test.ts checks instead. CI runs both.

Standard library only; the files are parsed with regular expressions.
"""

from __future__ import annotations

import operator
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

MOVE_CODES_H = "src/MoveCodes.h"
TUNING_H = "src/Tuning.h"
KINEMATICS_H = "src/Kinematics.h"
PROTOCOL_H = "src/Protocol.h"
PROTOCOL_CPP = "src/Protocol.cpp"
ROVER_H = "src/Rover.h"
EXPLORER_H = "src/Explorer.h"
SOURCE_H = "src/Source.h"
EVENT_LOG_H = "src/EventLog.h"
EXPLORER_CPP = "src/Explorer.cpp"
DRIVE_PY = "client/drive.py"
RECORDER_PY = "client/recorder.py"
WS_PY = "client/ws.py"
PANEL_PROTOCOL_TS = "extras/joystick/src/protocol.ts"
PANEL_SCRIPTS = "extras/joystick/src/*.ts"  # a glob: every panel module (joy.js is in src/vendor/)

NUMBER = r"([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)"

# How each language spells a named numeric constant; NAME is filled in per
# lookup. Python and TypeScript are anchored at the start of a line, so a
# commented-out definition never matches; C++ comments are stripped first.
# The panel's are exported (`export const NAME = 25;`).
CONSTANT = {
    ".h": r"\bconstexpr\s+[\w:]+(?:\s+[\w:]+)*\s+NAME\s*=\s*" + NUMBER + r"[fFuUlL]*\s*;",
    ".ts": r"^\s*(?:export\s+)?const\s+NAME\s*=\s*" + NUMBER + r"\s*;",
    ".py": r"^NAME\s*=\s*" + NUMBER + r"\s*(?:#.*)?$",
}

# The same, for any upper-case name bound to an integer: how the clients
# spell their copies of the move codes.
MOVE_CODE_COPY = {
    ".ts": re.compile(r"^\s*(?:export\s+)?const\s+([A-Z][A-Z0-9_]*)\s*=\s*(\d+)\s*;", re.M),
    ".py": re.compile(r"^([A-Z][A-Z0-9_]*)\s*=\s*(\d+)\s*(?:#.*)?$", re.M),
}
MOVE_CODE_CLIENTS = (DRIVE_PY, PANEL_PROTOCOL_TS)
# Clients that carry every move code, not only those they send: the panel
# names all eighteen motions (mecanum.ts) and sends the pivots under the
# ADVANCED scheme.
COMPLETE_MOVE_CODE_CLIENTS = (PANEL_PROTOCOL_TS,)

# How a client constant must relate to the one it follows: the test, and how
# a problem words it.
RELATIONS = {
    "==": (operator.eq, "equal"),
    "<=": (operator.le, "be at most"),
    ">=": (operator.ge, "be at least"),
    "<=half": (lambda theirs, ours: 2 * theirs <= ours, "be at most half of"),
}

DEADMAN = ("the firmware cuts every command to its cap, the deadman, so a longer one leaves the "
           "client's own arithmetic describing a different rover")

# Client constants checked against a firmware constant, or another of the
# client's own:
#   (client file, its name, relation, file, name, why it matters)
MIRRORS = [
    (PANEL_PROTOCOL_TS, "STOP_CM", "==", TUNING_H, "EXPLORE_STOP_CM",
     "the panel marks a bearing blocked at the distance exploration stops at"),
    (PANEL_PROTOCOL_TS, "GO_CM", "==", TUNING_H, "EXPLORE_GO_CM",
     "the panel marks a bearing clear at the distance exploration starts at"),
    (PANEL_PROTOCOL_TS, "FAR_CM", "==", KINEMATICS_H, "DISTANCE_FAR_CM",
     "telemetry sends this value for a bearing with no echo"),
    (DRIVE_PY, "DISTANCE_FAR_CM", "==", KINEMATICS_H, "DISTANCE_FAR_CM",
     "telemetry sends this value for a bearing with no echo"),
    (RECORDER_PY, "DISTANCE_FAR_CM", "==", KINEMATICS_H, "DISTANCE_FAR_CM",
     "telemetry sends this value for a bearing with no echo, which the exporter reports as NaN, not as a "
     "distance a graph would plot"),
    (PANEL_PROTOCOL_TS, "PORT", "==", TUNING_H, "WEBSOCKET_PORT",
     "the client would connect to a port nothing listens on"),
    (DRIVE_PY, "DEFAULT_PORT", "==", TUNING_H, "WEBSOCKET_PORT",
     "the client would connect to a port nothing listens on"),
    (PANEL_PROTOCOL_TS, "TELEMETRY_MS", "==", TUNING_H, "TELEMETRY_INTERVAL_MS",
     "the simulator publishes telemetry at the rover's pace, so a program sees readings as old as the "
     "rover's; and the scheme toggle waits three frames of it for a change it asked for"),
    (PANEL_PROTOCOL_TS, "STICK_SEND_MS", "==", TUNING_H, "GAMEPAD_SPEED_CHANGE_MS",
     "a dragged stick changes speed at most this often from the panel as from the gamepad; "
     "each change costs the rover a four-motor rewrite"),
    (PANEL_PROTOCOL_TS, "SPEED_MAX", "==", KINEMATICS_H, "MOTOR_SPEED_MAX",
     "the panel clamps a program's speed to this; the motor driver takes a byte"),
    (PANEL_PROTOCOL_TS, "MOTOR_SPEED_LIMIT", "==", TUNING_H, "MOTOR_SPEED_LIMIT",
     "the simulator clamps a preview's speed to this, as Rover::drive() clamps the rover's; "
     "otherwise a preview drives faster and farther than the rover"),
    (PANEL_PROTOCOL_TS, "MOVE_DURATION_MS", "<=", TUNING_H, "COMMAND_DURATION_MAX_MS", DEADMAN),
    (DRIVE_PY, "MOVE_DURATION_MS", "<=", TUNING_H, "COMMAND_DURATION_MAX_MS", DEADMAN),
    (PANEL_PROTOCOL_TS, "REPEAT_MS", "<=half", PANEL_PROTOCOL_TS, "MOVE_DURATION_MS",
     "a held move is re-sent before its command runs out, with room for one frame to arrive late; "
     "otherwise a held stick stutters"),
    (PANEL_PROTOCOL_TS, "REPEAT_MS", "==", TUNING_H, "GAMEPAD_REFRESH_MS",
     "the panel and the gamepad re-send a held move equally often"),
    (PANEL_PROTOCOL_TS, "OTA_CHUNK_BYTES", "<=", PROTOCOL_H, "OTA_CHUNK_MAX_BYTES",
     "the rover fails a firmware update over a bigger piece, and a bigger one can arrive split, "
     "which drops the link"),
    (PANEL_PROTOCOL_TS, "AIM_MAX_DEG", "==", TUNING_H, "SONAR_AIM_MAX_DEG",
     "the rover clamps the sonar's aim to this, so the panel would draw an aim the sonar never takes"),
    (PANEL_PROTOCOL_TS, "CONTROL_HOLD_MS", "==", TUNING_H, "CONTROL_HOLD_MS",
     "the panel says how long another controller keeps control after its last command"),
    (PANEL_PROTOCOL_TS, "CHECK_HOLD_MS", "==", TUNING_H, "CHECK_HOLD_MS",
     "the rover starts a wheel's step of its checks only with a RUN_CHECKS this recent, which the "
     "panel's re-sends must keep inside"),
    (PANEL_PROTOCOL_TS, "REPEAT_MS", "<=half", PANEL_PROTOCOL_TS, "CHECK_HOLD_MS",
     "the panel holds the checks by re-sending RUN_CHECKS, with room for one frame to arrive late; "
     "otherwise the checks stop before a wheel's step"),
    (RECORDER_PY, "LOG_LINES_REMEMBERED", ">=", EVENT_LOG_H, "CAPACITY",
     "the rover resends every log line it holds to a client each time it connects, and the exporter "
     "counts a line once only while it remembers it, so with a smaller memory every reconnect would "
     "count the oldest lines resent over again"),
]

# The names a settings message and the frames carry, which src/ returns as
# string literals from one function each and the clients copy as a list of
# strings, in any order:
#   (what they are, the file, the function, the clients' copies)
# and each copy is
#   (its file, the list's name, why it matters)
NAME_LISTS = [
    ("sonar modes", PROTOCOL_CPP, "sonarName", [
        (PANEL_PROTOCOL_TS, "SONAR_MODES",
         "the rover ignores a sonar mode it does not know, so the panel's choice would do nothing"),
    ]),
    ("pad states", PROTOCOL_CPP, "padName", [
        (PANEL_PROTOCOL_TS, "PAD_STATES", "the panel would never show the pad in that state"),
    ]),
    ("sources", SOURCE_H, "sourceName", [
        (PANEL_PROTOCOL_TS, "SOURCES",
         "the log's filter and the priority would name a controller the rover does not know: the rover "
         "ignores that priority whole"),
        (RECORDER_PY, "SOURCES",
         "the exporter would count that controller's log lines as the rover's own, and never report it "
         "holding control"),
    ]),
]
# How each client language writes such a list: a TypeScript array, read
# only (`as const`), a Python tuple.
NAME_LIST = {
    ".ts": (r'^\s*(?:export\s+)?const\s+NAME\s*=\s*\[([^\]]*)\]\s*as\s+const\s*;', 'export const {name} = ["...", ...] as const;'),
    ".py": (r'^NAME\s*=\s*\(([^)]*)\)', '{name} = ("...", ...)'),
}

# Where client/recorder.py, client/ws.py and client/drive.py read a key off
# one of the rover's frames: `name.get("key")` or `name["key"]`, once their
# comments are removed. Each file has its own names, and each name says
# which frame, or which part of one, it holds in that file, and so which keys
# src/Protocol.cpp writes there:
#   any        a whole frame of any kind (telemetry, a log line, metrics,
#              settings), so any key at the top of one
#   telemetry  a telemetry frame
#   metrics    a metrics frame's "metrics" object
#   settings   a settings frame's "settings" object
#   None       not the rover's: a line of the panel's recording, {"at", "frame"}
# A key read off a name its file does not list fails, so a new reader cannot
# slip past the check: name what it reads off as these are, or add the name
# here. A file in which no read is found at all fails too.
FRAME_NAMES = {  # recorder.py's and ws.py's: ws.py hands the recorder every frame
    "frame": "any",
    "t": "telemetry",
    "metrics": "metrics",
    "m": "metrics",
    "settings": "settings",
    "entry": None,
}
FRAME_READERS = {
    RECORDER_PY: FRAME_NAMES,
    WS_PY: FRAME_NAMES,
    # drive.py holds every frame in `data`, telemetry or not (describe_aside()
    # tells them apart by their key), and a settings frame's object in
    # `settings`.
    DRIVE_PY: {
        "data": "any",
        "settings": "settings",
    },
}
FRAME_READS = (
    re.compile(r"(?<![\w.])([A-Za-z_][\w.]*)\.get\(\s*[\"'](\w+)[\"']"),
    re.compile(r"(?<![\w.])([A-Za-z_][\w.]*)\[\s*[\"'](\w+)[\"']\s*\]"),
)
# client/recorder.py's tuples of keys, at the start of a line, that it reads
# through a variable: (the tuple's name, which keys they are, a key in it).
# "scan" is telemetry's distances, all of which BEARINGS must hold.
RECORDER_TABLES = (
    ("BEARINGS", "scan", re.compile(r"\(\s*[\"'][^\"']*[\"']\s*,\s*[\"'](\w+)[\"']\s*\)")),
    ("METRIC_KEYS", "metrics", re.compile(r"[\"'](\w+)[\"']")),
)
RECORDER_TABLE = r"^NAME\s*=\s*\(((?:[^()]|\([^()]*\))*)\)"

# The field that marks a settings message; readSettings() in
# src/Protocol.cpp reads the fields inside it.
SETTINGS_FIELD = "settings"

# Two-valued enums src/Protocol.cpp names on the wire with a ternary,
# `X == Enum::A ? "NAME" : "OTHER"`. A client's copy of each name must be the
# one the ternary gives it; the copies are string constants, named as the
# enumerators are (SCHEME_NORMAL, MODE_AUTONOMOUS):
#   (what they are, the enum's header, the enum, the function the ternary is
#    in, the ternary, the clients that copy them)
# and each client is
#   (its file, the enumerators it copies, or None for both, why a misspelt
#    copy matters there)
WIRE_NAMES = [
    ("scheme names", KINEMATICS_H, "ControlScheme", "schemeName",
     r'\breturn\s+\w+\s*==\s*(?:\w+::)*(\w+)\s*\?\s*"([^"]*)"\s*:\s*"([^"]*)"\s*;',
     [(PANEL_PROTOCOL_TS, None,
       "the rover ignores a scheme name it does not know, so the toggle would silently do nothing")]),
    ("mode names", ROVER_H, "Mode", "writeTelemetry",
     r'\bdoc\[\s*"mode"\s*\]\s*=\s*[\w.]+\s*==\s*(?:\w+::)*(\w+)\s*\?\s*"([^"]*)"\s*:\s*"([^"]*)"\s*;',
     [(PANEL_PROTOCOL_TS, None,
       "the panel would never see the rover in that mode: its readouts, a program's "
       "\"rover is exploring\" and the simulator's telemetry all go by it"),
      (DRIVE_PY, ("MODE_AUTONOMOUS",),
       "drive.py would print an exploring rover's mode in full, not as AUTO, and its rows "
       "would outgrow 80 columns and wrap")]),
]
# How each client language spells a string constant, and how a problem shows
# the line it looks for.
STRING_CONSTANT = {
    ".ts": (r'^\s*(?:export\s+)?const\s+NAME\s*=\s*"([^"\n]*)"\s*;', 'export const {name} = "{value}";'),
    ".py": (r'^NAME\s*=\s*"([^"\n]*)"\s*(?:#.*)?$', '{name} = "{value}"'),
}

# A firmware update's messages: the field that marks one, and the names of
# its actions and replies, which src/Protocol.h declares as
# `constexpr char NAME[] = "...";` and the panel copies as string constants
# of the same names.
OTA_FIELD = "ota"
OTA_NAMES = ("OTA_BEGIN", "OTA_AUTH", "OTA_CANCEL", "OTA_NEXT", "OTA_DONE", "OTA_FAILED")
OTA_NAME_H = r'\bconstexpr\s+char\s+NAME\s*\[\s*\]\s*=\s*"([^"]*)"\s*;'

# Where each client reads telemetry keys and writes command fields, once its
# comments are removed (a comment that mentions data.foo is not a read). A
# client is one file, or a glob of the files it is made of:
#   reads     patterns for a telemetry key read off the frame, which the
#             panel holds in a variable named `data` (drive.py has none
#             here: FRAME_READERS checks its reads, the settings among them);
#   bearings  the table of scan keys the client shows, and a key in it;
#   command   the object literal every command is sent as, and a field in it.
KEY_READERS = {
    PANEL_SCRIPTS: {
        "reads": [
            re.compile(r"(?<![\w.$])data\.([A-Za-z_$][\w$]*)"),
            re.compile(r"(?<![\w.$])data\[\s*[\"'](\w+)[\"']\s*\]"),
        ],
        "bearings": (re.compile(r"^\s*(?:export\s+)?const\s+BEARINGS\b[^=]*=\s*\[(.*?)\](?:\s*as\s+const)?\s*;", re.M | re.S),
                     re.compile(r"\bkey:\s*[\"'](\w+)[\"']")),
        # link.send({ move, speed, duration: MOVE_DURATION_MS }), or
        # JSON.stringify({ ... }) of the same
        "command": (re.compile(r"\b(?:send|JSON\.stringify)\(\s*\{(.*?)\}\s*\)", re.S),
                    re.compile(r"(?:^|,)\s*[\"']?([A-Za-z_$][\w$]*)[\"']?\s*(?=:|,|$)")),
    },
    DRIVE_PY: {
        "bearings": (re.compile(r"^BEARINGS\s*=\s*\((.*?)^\)", re.M | re.S),
                     re.compile(r"\(\s*[\"'][^\"']*[\"']\s*,\s*[\"'](\w+)[\"']\s*\)")),
        # json.dumps({"move": move, "speed": speed, "duration": MOVE_DURATION_MS})
        "command": (re.compile(r"\bjson\.dumps\(\s*\{(.*?)\}\s*\)", re.S),
                    re.compile(r"[\"'](\w+)[\"']\s*:")),
    },
}

# Comments in each client language: whole-line and trailing ones, the latter
# only after whitespace, so the // in "ws://" and the # in f"{x:#x}" survive.
CLIENT_COMMENTS = {
    ".ts": (re.compile(r"/\*.*?\*/", re.S), re.compile(r"(?:^|(?<=\s))//[^\n]*", re.M)),
    ".py": (re.compile(r"(?:^|(?<=\s))#[^\n]*", re.M),),
}

# What every "cannot read" problem tells the reader to do: a check whose input
# has moved must fail, not quietly stop checking.
UPDATE_ME = "if it was renamed, moved or changed shape, update tools/check_protocol.py"


def enum_body(text: str, name: str) -> str | None:
    """The enumerators of the C++ `enum name { ... }` in text, or None."""
    match = re.search(r"\benum\s+" + re.escape(name) + r"\s*\{(.*?)\}", text, re.S)
    return match.group(1) if match else None


def top_level(body: str) -> str:
    """The body of an object literal with every nested {...} in it removed,
    so that only its own fields are left, on both sides of a nested object:
    { settings: { aim }, move } holds settings and move."""
    previous = None
    while previous != body:
        previous, body = body, re.sub(r"\{[^{}]*\}", "", body)
    return body


def function_body(text: str, name: str, const: bool = False) -> str | None:
    """The body of the C++ function definition `name(...) { ... }` in text,
    which ends at the first `}` that starts a line; or None."""
    head = r"\b" + re.escape(name) + r"\s*\([^)]*\)" + (r"\s*const" if const else "")
    match = re.search(head + r"\s*\{(.*?)\n\}", text, re.S)
    return match.group(1) if match else None


class Checker:
    """Reads each file once and collects every problem, rather than stopping at
    the first: one CI run should list everything that has drifted."""

    def __init__(self, root: Path):
        self.root = root
        self.problems: list[str] = []
        self._texts: dict[str, str | None] = {}

    def problem(self, message: str) -> None:
        # A firmware constant several clients mirror is looked up once per
        # client; report it missing once.
        if message not in self.problems:
            self.problems.append(message)

    def unreadable(self, where: str, what: str) -> None:
        self.problem(f"{where}: cannot read {what}; {UPDATE_ME}")

    def text(self, relpath: str) -> str | None:
        """A file's contents, C++ comments removed; None (reported) if missing."""
        if relpath not in self._texts:
            try:
                text = (self.root / relpath).read_text(encoding="utf-8")
            except FileNotFoundError:
                self.problem(f"{relpath}: file not found")
                text = None
            if text is not None and relpath.endswith((".h", ".cpp")):
                text = re.sub(r"/\*.*?\*/", "", text, flags=re.S)
                text = re.sub(r"//[^\n]*", "", text)
            self._texts[relpath] = text
        return self._texts[relpath]

    def code(self, relpath: str) -> str | None:
        """A client's contents with its comments removed; None if missing.

        text() keeps client comments, because the constant patterns are
        anchored at the start of a line and a comment never matches them. The
        key patterns are not anchored, so they read this instead.
        """
        text = self.text(relpath)
        if text is None:
            return None
        for comment in CLIENT_COMMENTS[Path(relpath).suffix]:
            text = comment.sub("", text)
        return text

    def files(self, client: str) -> list[str]:
        """The files a client is made of: the one file named, or every file
        its glob matches, in order. A glob that matches nothing is reported."""
        if not any(c in client for c in "*?["):
            return [client]
        found = sorted(path.relative_to(self.root).as_posix() for path in self.root.glob(client))
        if not found:
            self.unreadable(client, "any file")
        return found

    def usage(self, client: str) -> dict[str, tuple[set[str], list[set[str]]]]:
        """For each file of a client: the telemetry keys it reads (none for a
        client without "reads"), and the fields of each command object it
        sends."""
        where = KEY_READERS[client]
        literal, field = where["command"]
        found = {}
        for relpath in self.files(client):
            code = self.code(relpath)
            if code is not None:
                # Only the object's own fields, on either side of a nested
                # one: {settings: {...}} sends the one field "settings", whose
                # own fields settings_wire() checks, and {settings: {...},
                # move} sends move too.
                found[relpath] = ({key for pattern in where.get("reads", ()) for key in pattern.findall(code)},
                                  [set(field.findall(top_level(body))) for body in literal.findall(code)])
        return found

    def bearing_table(self, client: str) -> tuple[str, str] | None:
        """(file, body) of the client's BEARINGS table, or None (reported)."""
        block = KEY_READERS[client]["bearings"][0]
        for relpath in self.files(client):
            code = self.code(relpath)
            table = block.search(code) if code is not None else None
            if table:
                return relpath, table.group(1)
        self.unreadable(client, "a BEARINGS table of scan keys")
        return None

    def constant(self, relpath: str, name: str) -> float | None:
        """The value of the constant `name` in the file, or None (reported)."""
        text = self.text(relpath)
        if text is None:
            return None
        match = re.search(CONSTANT[Path(relpath).suffix].replace("NAME", re.escape(name)), text, re.M)
        if match:
            return float(match.group(1))
        self.unreadable(relpath, name)
        return None

    # --- The checks ---------------------------------------------------------

    def enumerators(self, body: str) -> dict[str, int]:
        """The codes in the body of `enum MoveCode`, valued as C++ values them.

        An enumerator written without `= N` is one more than the one before
        it. Reading only the explicit ones would let a code appended as plain
        `NEW_CODE,` escape every check, including a collision with a code
        already in use. MOVE_CODE_COUNT is not a code; it marks the end of the
        range isMoveCode() accepts, so a code placed after it is refused by
        the firmware.
        """
        entries = []  # (name, its `= N` text or None), in declaration order
        for item in (part.strip() for part in body.split(",")):
            if not item:
                continue
            match = re.fullmatch(r"([A-Za-z_]\w*)\s*(?:=\s*(.*))?", item, re.S)
            if not match:
                self.problem(f"{MOVE_CODES_H}: cannot read `{item}` in enum MoveCode")
                return {}
            entries.append(match.groups())

        names = [name for name, _ in entries]
        if "MOVE_CODE_COUNT" in names:
            end = names.index("MOVE_CODE_COUNT")
            if end != len(names) - 1:
                self.problem(
                    f"{MOVE_CODES_H}: {', '.join(names[end + 1:])} comes after MOVE_CODE_COUNT, so "
                    f"isMoveCode() rejects it; append new codes above MOVE_CODE_COUNT"
                )
            entries = entries[:end]

        codes: dict[str, int] = {}
        value = -1
        for name, explicit in entries:
            if explicit is None:
                value += 1
            elif re.fullmatch(r"\d+", explicit.strip()):
                value = int(explicit)
            else:
                self.problem(
                    f"{MOVE_CODES_H}: {name} = {explicit.strip()}; give move codes plain integer "
                    f"values, so tools/check_protocol.py can check them"
                )
                return codes
            codes[name] = value
        return codes

    def move_codes(self) -> int:
        """Every client copy of a move code equals src/MoveCodes.h."""
        text = self.text(MOVE_CODES_H)
        if text is None:
            return 0
        enum = enum_body(text, "MoveCode")
        codes = self.enumerators(enum) if enum is not None else {}
        if not codes:
            self.unreadable(MOVE_CODES_H, "`enum MoveCode { NAME = N, ... }`")
            return 0

        # Two names on one value would make the firmware's own table ambiguous.
        seen: dict[int, str] = {}
        for name, value in codes.items():
            if value in seen:
                self.problem(f"{MOVE_CODES_H}: {name} and {seen[value]} are both {value}; move codes must be unique")
            seen.setdefault(value, name)

        for relpath in MOVE_CODE_CLIENTS:
            text = self.text(relpath)
            if text is None:
                continue
            copies = [(name, int(value)) for name, value in MOVE_CODE_COPY[Path(relpath).suffix].findall(text) if name in codes]
            if not copies:
                self.unreadable(relpath, f"its move-code constants (NAME = N, named as in {MOVE_CODES_H})")
            for name, value in copies:
                if value != codes[name]:
                    self.problem(f"{relpath}: {name} = {value}, but {MOVE_CODES_H} has {name} = {codes[name]}")
            if relpath in COMPLETE_MOVE_CODE_CLIENTS:
                have = {name for name, _ in copies}
                for name, value in codes.items():
                    if name not in have:
                        self.problem(f"{relpath}: no {name} (= {value}); the panel carries every move code in "
                                     f"{MOVE_CODES_H}, as `const {name} = {value};`")
        return len(codes)

    def mirrors(self) -> None:
        """Every row of MIRRORS holds."""
        for client, client_name, relation, source, source_name, why in MIRRORS:
            theirs = self.constant(client, client_name)
            ours = self.constant(source, source_name)
            holds, wording = RELATIONS[relation]
            if theirs is not None and ours is not None and not holds(theirs, ours):
                self.problem(
                    f"{client}: {client_name} = {show(theirs)}, but it must {wording} "
                    f"{source_name} = {show(ours)} in {source} -- {why}"
                )

    def firmware_keys(self) -> tuple[set[str], dict[str, str], set[str]]:
        """What src/Protocol.cpp puts on the wire and takes off it.

        Returns the keys of the frames every client is sent (writeTelemetry(),
        and the top-level keys of writeLogLine(), writeMetrics() and
        writeSettings(), which a client tells from telemetry by their key),
        the scan keys among them with the Explorer bearing each one carries,
        and the message fields the file reads. writeOtaReply() sets keys too,
        for the one client updating the rover, and does not count.
        keys() and bearings() both ask; problem() reports anything missing
        once.
        """
        text = self.text(PROTOCOL_CPP)
        if text is None:
            return set(), {}, set()
        telemetry = function_body(text, "writeTelemetry") or ""
        sent = self.telemetry_keys()
        for writer in ("writeLogLine", "writeMetrics", "writeSettings"):
            body = function_body(text, writer) or ""
            keys = set(re.findall(r'\bdoc\[\s*"(\w+)"\s*\]', body))
            if not keys:
                self.unreadable(PROTOCOL_CPP, f'the key {writer}() writes (doc["key"])')
            sent |= keys
        scan = dict(re.findall(r'\bdoc\[\s*"(\w+)"\s*\]\s*=\s*status\.scanCm\[\s*Explorer::(\w+)\s*\]', telemetry))
        read = set(re.findall(r'\bjson\[\s*"(\w+)"\s*\]', text))
        if not sent:
            self.unreadable(PROTOCOL_CPP, 'the telemetry keys writeTelemetry() sets (doc["key"] = ...)')
        if not scan:
            self.unreadable(PROTOCOL_CPP, 'the scan distances (doc["key"] = status.scanCm[Explorer::BEARING])')
        if not read:
            self.unreadable(PROTOCOL_CPP, 'the command fields readCommand() reads (json["field"])')
        return sent, scan, read

    def telemetry_keys(self) -> set[str]:
        """The keys writeTelemetry() in src/Protocol.cpp sets; firmware_keys()
        reports none."""
        text = self.text(PROTOCOL_CPP)
        if text is None:
            return set()
        return set(re.findall(r'\bdoc\[\s*"(\w+)"\s*\]\s*=', function_body(text, "writeTelemetry") or ""))

    def inner_keys(self) -> dict[str, set[str]]:
        """The keys inside the frames whose one key holds an object, by that
        key: writeMetrics()'s "metrics" and writeSettings()'s "settings",
        written as `JsonObject values = doc["key"].to<JsonObject>();` and
        then `values["inner"] = ...`. Either missing is reported."""
        text = self.text(PROTOCOL_CPP)
        if text is None:
            return {}
        found = {}
        for writer in ("writeMetrics", "writeSettings"):
            body = function_body(text, writer) or ""
            head = re.search(r'\bJsonObject\s+(\w+)\s*=\s*doc\[\s*"(\w+)"\s*\]\s*\.\s*to\s*<\s*JsonObject\s*>', body)
            keys = set(re.findall(r"\b" + re.escape(head.group(1)) + r'\[\s*"(\w+)"\s*\]', body)) if head else set()
            if keys:
                found[head.group(2)] = keys
            else:
                self.unreadable(PROTOCOL_CPP, f'the keys {writer}() writes inside its frame '
                                f'(JsonObject values = doc["key"].to<JsonObject>(); values["inner"] = ...)')
        return found

    def frame_reads(self) -> int:
        """Every key client/recorder.py, client/ws.py and client/drive.py
        read off one of the rover's frames, or inside a settings or metrics
        frame, is one src/Protocol.cpp writes there, and recorder.py's
        BEARINGS holds every scan key telemetry sends.

        A renamed key fails as quietly in these clients as in the panel: the
        recorder keeps a column of NULLs, its exporter drops a series from
        every graph, ws.py prints a dash, and so does drive.py, in a row or
        in its line of the rover's settings. Which frame a read is off goes
        by the name it is read off, in FRAME_READERS. Returns how many keys
        it checked.
        """
        sent, scan, _ = self.firmware_keys()
        inner = self.inner_keys()
        writes = {
            "any": sent,
            "telemetry": self.telemetry_keys(),
            "scan": set(scan),
            "metrics": inner.get("metrics", set()),
            "settings": inner.get("settings", set()),
        }
        if not all(writes.values()):
            return 0  # reported
        where = {
            "any": "at the top of any frame",
            "telemetry": "in telemetry",
            "scan": "as a scan distance in telemetry",
            "metrics": 'inside a metrics frame\'s "metrics"',
            "settings": 'inside a settings frame\'s "settings"',
        }
        read: dict[str, set[str]] = {kind: set() for kind in writes}

        def check(relpath: str, kind: str, key: str, how: str) -> None:
            read[kind].add(key)
            if key not in writes[kind]:
                self.problem(f'{relpath}: {how} "{key}", which {PROTOCOL_CPP} never writes {where[kind]}; '
                             f"what it keeps or shows of it would stay empty without a word")

        for relpath, names in FRAME_READERS.items():
            code = self.code(relpath)
            if code is None:
                continue
            found = 0
            for pattern in FRAME_READS:
                for name, key in pattern.findall(code):
                    if name not in names:
                        found += 1
                        self.problem(f'{relpath}: reads "{key}" off `{name}`, which is not a name FRAME_READERS in '
                                     f"tools/check_protocol.py knows a frame by in {relpath}; name it as those "
                                     f"are, or add it")
                    elif names[name] is not None:
                        found += 1
                        check(relpath, names[name], key, f"reads `{name}`'s key")
            if not found:
                self.unreadable(relpath, f'any key read off a frame (name.get("key") or name["key"], the name one '
                                f"of {', '.join(sorted(names))})")

        code = self.code(RECORDER_PY)
        for table, kind, item in RECORDER_TABLES:
            match = re.search(RECORDER_TABLE.replace("NAME", table), code or "", re.M)
            keys = item.findall(match.group(1)) if match else []
            if not keys:
                self.unreadable(RECORDER_PY, f'{table} (a tuple of the keys it reads, {table} = (..., "key", ...))')
                continue
            for key in keys:
                check(RECORDER_PY, kind, key, f"{table} holds")
        for key in sorted(writes["scan"] - read["scan"]):
            self.problem(f'{RECORDER_PY}: BEARINGS has no "{key}", which telemetry sends as a scan distance; '
                         f"neither the database nor the exporter would keep it")
        for kind in sorted(kind for kind in writes if not read[kind]):
            self.unreadable(f"{', '.join(FRAME_READERS)}", f"any key read {where[kind]}")
        return sum(len(keys) for keys in read.values())

    def keys(self) -> int:
        """Every telemetry key the panel reads, and every scan key a client's
        BEARINGS shows, is one the firmware sends, and every command field a
        client sends is one the firmware reads. drive.py's reads off a frame
        are frame_reads()'s.

        A renamed key fails quietly on both sides: the panel shows a dash
        forever, and a command field the firmware does not read falls back to
        its default (STOP, speed 0, or 750 ms).
        """
        sent, _, read = self.firmware_keys()
        if not sent or not read:
            return 0
        for client in KEY_READERS:
            usage = self.usage(client)
            if not usage:
                continue
            for relpath, (reads, commands) in usage.items():
                for name in sorted(reads - sent):
                    self.problem(f'{relpath}: reads telemetry key "{name}", which {PROTOCOL_CPP} never sends')
                for fields in commands:
                    for name in sorted(fields - read):
                        self.problem(f'{relpath}: sends command field "{name}", which {PROTOCOL_CPP} never reads')

            table = self.bearing_table(client)
            if table:
                relpath, body = table
                for name in sorted(set(KEY_READERS[client]["bearings"][1].findall(body)) - sent):
                    self.problem(f'{relpath}: BEARINGS shows telemetry key "{name}", which {PROTOCOL_CPP} never sends')
            if "reads" in KEY_READERS[client] and not any(reads for reads, _ in usage.values()):
                self.unreadable(client, 'any telemetry read (data.key or data["key"])')
            if not any(commands for _, commands in usage.values()):
                self.unreadable(client, "a command object to check")
        return len(sent)

    def bearings(self) -> None:
        """The panel draws each scan wedge at the angle its distance is
        measured at: the key's Explorer bearing (src/Protocol.cpp), that
        bearing's angle (Explorer::angleOf), and ExploreParams' sweep angles.
        Retuning a sweep angle otherwise leaves the panel drawing wedges where
        the rover no longer looks."""
        _, scan, _ = self.firmware_keys()
        params_text = self.text(EXPLORER_H)
        explorer = self.text(EXPLORER_CPP)
        table = self.bearing_table(PANEL_SCRIPTS)
        if not scan or params_text is None or explorer is None or table is None:
            return
        panel, body_of_table = table

        params = {name: int(value) for name, value in re.findall(r"\bint\s+(sweep\w*Deg)\s*=\s*(-?\d+)\s*;", params_text)}
        body = function_body(explorer, "Explorer::angleOf", const=True) or ""
        cases = re.findall(r"\bcase\s+(\w+)\s*:\s*return\s+(-?)\s*(?:params\.(\w+)|(\d+))\s*;", body)
        angles: dict[str, int] = {}
        for bearing, minus, param, literal in cases:
            if param and param not in params:
                self.problem(f"{EXPLORER_CPP}: angleOf() returns params.{param}, which is not an int in {EXPLORER_H}")
                continue
            angle = params[param] if param else int(literal)
            angles[bearing] = -angle if minus else angle
        if not angles:
            self.unreadable(EXPLORER_CPP, "Explorer::angleOf() (case BEARING: return [-]params.x;)")
            return

        drawn = dict(re.findall(r"\bkey:\s*[\"'](\w+)[\"'][^}]*?\bbearing:\s*(-?\d+)", body_of_table))
        if not drawn:
            self.unreadable(panel, 'BEARINGS ({ key: "...", ..., bearing: N })')
            return
        for name, bearing in sorted(scan.items()):
            if bearing not in angles:
                self.unreadable(EXPLORER_CPP, f"the angle of {bearing}, which {PROTOCOL_CPP} sends as {name}, in "
                                f"Explorer::angleOf() (expected `case {bearing}: return [-]params.x;`)")
            elif name not in drawn:
                self.problem(f"{panel}: BEARINGS has no wedge for {name}, which telemetry sends")
            elif int(drawn[name]) != angles[bearing]:
                self.problem(
                    f"{panel}: BEARINGS draws {name} at {drawn[name]} degrees, but the rover measures it at "
                    f"{angles[bearing]} ({bearing} in Explorer::angleOf, ExploreParams in {EXPLORER_H})"
                )

    def wire_names(self, header: str, enum: str, function: str, ternary: str,
                   clients: list[tuple[str, tuple[str, ...] | None, str]]) -> int:
        """Each client names the values of a two-valued enum it copies as
        src/Protocol.cpp puts them on the wire (a row of WIRE_NAMES).

        Reads the enum's two enumerators, then the name the ternary in
        `function` gives each: `X == Enum::A ? "NAME" : "OTHER"`. A third
        enumerator, or a ternary that names neither, cannot be read, and
        fails.
        """
        enums = self.text(header)
        protocol = self.text(PROTOCOL_CPP)
        if enums is None or protocol is None:
            return 0

        body = enum_body(enums, enum)
        values = [item.strip() for item in body.split(",") if item.strip()] if body is not None else []
        if len(values) != 2 or not all(re.fullmatch(r"[A-Za-z_]\w*", item) for item in values):
            self.unreadable(header, f"`enum {enum} {{ A, B }}`")
            return 0

        found = re.search(ternary, function_body(protocol, function) or "")
        if not found or found.group(1) not in values:
            self.unreadable(PROTOCOL_CPP, f"the name {function}() gives each of {', '.join(values)}")
            return 0
        which, yes, no = found.groups()
        names = {value: yes if value == which else no for value in values}

        for client, copied, why in clients:
            text = self.text(client)
            if text is None:
                continue
            pattern, spelling = STRING_CONSTANT[Path(client).suffix]
            for value in copied or values:
                if value not in names:
                    self.unreadable(header, f"{value} in `enum {enum}`, which {client} copies")
                    continue
                name = names[value]
                match = re.search(pattern.replace("NAME", re.escape(value)), text, re.M)
                if not match:
                    self.unreadable(client, f"{value} ({spelling.format(name=value, value=name)})")
                elif match.group(1) != name:
                    self.problem(f'{client}: {value} = "{match.group(1)}", but {function}() in {PROTOCOL_CPP} '
                                 f'names it "{name}" -- {why}')
        return len(names)

    def scheme_wire(self) -> None:
        """The panel changes the scheme as readMessage() expects, and reads it
        from telemetry under the key writeTelemetry() sends it under.

        readMessage() takes a scheme from one string field, and only from a
        message with no move. Anything else is a drive command, defaults and
        all, but a firmware update's, which ota_wire() checks: a scheme
        message under the wrong field name, or with a move beside it, arrives
        as a STOP that takes control of an exploring rover -- the one thing a
        scheme change must never do. A scheme the panel reads under the wrong
        key leaves its toggle disabled for good.
        """
        protocol = self.text(PROTOCOL_CPP)
        if protocol is None:
            return
        reader = function_body(protocol, "readMessage") or ""
        fields = set(re.findall(r'\bjson\[\s*"(\w+)"\s*\]\s*\.\s*is\s*<\s*const\s+char\s*\*\s*>\s*\(\s*\)', reader))
        absent = set(re.findall(r'\bjson\[\s*"(\w+)"\s*\]\s*\.\s*isNull\s*\(\s*\)', reader))
        writer = function_body(protocol, "writeTelemetry") or ""
        keys = set(re.findall(r'\bdoc\[\s*"(\w+)"\s*\]\s*=\s*schemeName\s*\(', writer))
        if len(fields) != 1 or not absent:
            self.unreadable(PROTOCOL_CPP, 'which field readMessage() takes a scheme from '
                            '(json["field"].is<const char*>() and json["move"].isNull())')
            return
        if len(keys) != 1:
            self.unreadable(PROTOCOL_CPP, 'the telemetry key writeTelemetry() sends the scheme under '
                            '(doc["key"] = schemeName(...))')
            return
        (field,), (key,) = fields, keys

        usage = self.usage(PANEL_SCRIPTS)
        reads = set().union(*(reads for reads, _ in usage.values()))
        messages = 0
        for relpath, (_, commands) in usage.items():
            for sent in commands:
                if OTA_FIELD in sent or SETTINGS_FIELD in sent:
                    continue  # a firmware update's or the settings'; their own checks
                if sent & absent:
                    if field in sent:
                        self.problem(
                            f'{relpath}: sends "{field}" with {", ".join(sorted(sent & absent))} in one message; '
                            f"readMessage() in {PROTOCOL_CPP} reads that as a drive command, which takes control "
                            f"and stops an exploring rover"
                        )
                    continue  # a drive command; keys() checks its fields
                messages += 1
                if field not in sent:
                    self.problem(
                        f'{relpath}: sends {{{", ".join(sorted(sent))}}} with no move, but readMessage() in '
                        f'{PROTOCOL_CPP} takes a scheme only from "{field}"; the rover reads this as a drive '
                        f"command with no move -- a STOP that takes control of an exploring rover"
                    )
                elif sent != {field}:
                    self.problem(
                        f'{relpath}: sends {", ".join(sorted(sent - {field}))} in its scheme message, which '
                        f'readMessage() in {PROTOCOL_CPP} ignores there: send "{field}" alone'
                    )
        if not messages:
            self.unreadable(PANEL_SCRIPTS, f"a scheme message (send({{ {field}: ... }}) with no move)")
        if key not in reads:
            self.problem(f'{PANEL_SCRIPTS}: never reads telemetry key "{key}", which writeTelemetry() in '
                         f"{PROTOCOL_CPP} sends the scheme under; the panel's scheme toggle would stay disabled")

    def settings_wire(self) -> None:
        """The panel sends settings as readMessage() expects: alone, never
        beside a move, and holding only fields readSettings() reads.

        readMessage() reads a message with a move as a drive command before
        it looks for "settings", so a settings message with a move beside it
        arrives as a STOP (or a move) that takes control of an exploring
        rover -- the one thing a setting must never do. Without a move, a
        message with "settings" is never a command: the rover ignores it
        whole when nothing in it reads. A field the rover does not read is
        dropped without a word, so a renamed one would leave the panel's
        control doing nothing.
        """
        protocol = self.text(PROTOCOL_CPP)
        if protocol is None:
            return
        reader = function_body(protocol, "readSettings") or ""
        fields = set(re.findall(r'\bobject\[\s*"(\w+)"\s*\]', reader))
        if not fields:
            self.unreadable(PROTOCOL_CPP, 'the fields readSettings() reads (object["field"])')
            return
        # The fields whose presence readMessage() takes for a drive command
        # before it looks for settings: if (!json["move"].isNull()) return
        message = function_body(protocol, "readMessage") or ""
        moves = set(re.findall(r'!\s*json\[\s*"(\w+)"\s*\]\s*\.\s*isNull\s*\(\s*\)\s*\)\s*return\b', message))
        if not moves:
            self.unreadable(PROTOCOL_CPP, 'the field that makes readMessage() read a message as a drive command '
                            '(if (!json["move"].isNull()) return ...)')
            return

        literal = re.compile(r"\b" + SETTINGS_FIELD + r"\s*:\s*\{([^{}]*)\}")
        _, field = KEY_READERS[PANEL_SCRIPTS]["command"]
        found = 0
        for relpath in self.files(PANEL_SCRIPTS):
            code = self.code(relpath) or ""
            for body in literal.findall(code):
                found += 1
                for name in sorted(set(field.findall(body)) - fields):
                    self.problem(f'{relpath}: sends setting "{name}", which readSettings() in {PROTOCOL_CPP} '
                                 f"never reads; the rover drops it")
        if not found:
            self.unreadable(PANEL_SCRIPTS, f"a settings message (send({{ {SETTINGS_FIELD}: {{ ... }} }}))")

        for relpath, (_, commands) in self.usage(PANEL_SCRIPTS).items():
            for sent in commands:
                if SETTINGS_FIELD in sent and sent & moves:
                    self.problem(
                        f'{relpath}: sends "{SETTINGS_FIELD}" with {", ".join(sorted(sent & moves))} in one message; '
                        f"readMessage() in {PROTOCOL_CPP} reads that as a drive command, which takes control and "
                        f"stops an exploring rover, and never reads the settings"
                    )

    def name_lists(self) -> int:
        """The clients' copies of the names in NAME_LISTS are the names src/
        uses, no more and no fewer."""
        for what, source, function, copies in NAME_LISTS:
            text = self.text(source)
            if text is None:
                continue
            ours = set(re.findall(r'\breturn\s+"([^"]*)"\s*;', function_body(text, function) or ""))
            if not ours:
                self.unreadable(source, f'the {what} {function}() returns (return "NAME";)')
                continue
            for client, constant, why in copies:
                copy = self.text(client)
                if copy is None:
                    continue
                pattern, spelling = NAME_LIST[Path(client).suffix]
                match = re.search(pattern.replace("NAME", constant), copy, re.M)
                if not match:
                    self.unreadable(client, f"{constant} ({spelling.format(name=constant)})")
                    continue
                theirs = set(re.findall(r'"([^"]*)"|\'([^\']*)\'', match.group(1)))
                theirs = {double or single for double, single in theirs}
                if theirs != ours:
                    self.problem(f"{client}: {constant} is {sorted(theirs)}, but {function}() in "
                                 f"{source} names {sorted(ours)} -- {why}")
        return len(NAME_LISTS)

    def ota_wire(self) -> int:
        """The panel names a firmware update's actions and replies as
        src/Protocol.h does.

        The rover ignores an action it does not know, and the panel a reply,
        so a misspelt copy leaves an update waiting on an answer that never
        comes. Messages carrying OTA_FIELD are a firmware update's, never a
        scheme's (scheme_wire() passes them by); keys() checks that every
        field in them is one src/Protocol.cpp reads.
        """
        header = self.text(PROTOCOL_H)
        panel = self.text(PANEL_PROTOCOL_TS)
        if header is None or panel is None:
            return 0
        pattern, spelling = STRING_CONSTANT[".ts"]
        for name in OTA_NAMES:
            ours = re.search(OTA_NAME_H.replace("NAME", name), header)
            theirs = re.search(pattern.replace("NAME", name), panel, re.M)
            if not ours:
                self.unreadable(PROTOCOL_H, f'{name} (constexpr char {name}[] = "...";)')
            elif not theirs:
                self.unreadable(PANEL_PROTOCOL_TS, f"{name} ({spelling.format(name=name, value=ours.group(1))})")
            elif theirs.group(1) != ours.group(1):
                self.problem(f'{PANEL_PROTOCOL_TS}: {name} = "{theirs.group(1)}", but {PROTOCOL_H} names it '
                             f'"{ours.group(1)}" -- the rover ignores an action it does not know, so an update '
                             f"would wait on an answer that never comes")
        return len(OTA_NAMES)


def show(value: float) -> str:
    """25.0 -> "25", 0.5 -> "0.5": numbers as the source files write them."""
    return str(int(value)) if value == int(value) else str(value)


def main() -> int:
    checker = Checker(ROOT)
    code_count = checker.move_codes()
    checker.mirrors()
    key_count = checker.keys()
    read_count = checker.frame_reads()
    checker.bearings()
    name_counts = [f"{checker.wire_names(*row)} {what}" for what, *row in WIRE_NAMES]
    checker.scheme_wire()
    checker.settings_wire()
    list_count = checker.name_lists()
    ota_count = checker.ota_wire()

    for problem in checker.problems:
        print(problem, file=sys.stderr)
    if checker.problems:
        print(f"check_protocol: FAILED, {len(checker.problems)} problem(s)", file=sys.stderr)
        return 1

    print(
        f"check_protocol: OK -- {code_count} move codes, {len(MIRRORS)} mirrored constants, the scan angles, "
        f"{', '.join(name_counts)}, the scheme and settings messages, {list_count} lists of names, "
        f"{ota_count} firmware update names, the names of "
        f"{key_count} telemetry keys and the command fields across {DRIVE_PY} and {PANEL_SCRIPTS}, and "
        f"{read_count} frame keys {', '.join(FRAME_READERS)} read agree"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
