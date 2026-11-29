// The panel's looks (css/looks.css): every colour the page paints is a token,
// declared once in each look's block, and the chosen look is data-look on
// <html>. This checks that the stylesheet holds the six looks the options
// offer, in their order, each declaring the same tokens; that every token a
// stylesheet or a script reads is declared; the values no look may change;
// and that every look holds the contrast its text and marks need, pair by
// pair, as audited below.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "vitest";
import { PANEL_ROOT } from "./harness.ts";
import { stylesheet, cssRules, defaultLook, lookBlocks, tokensOf, type LookBlock } from "./css.ts";
import { RoverBlocks } from "../src/blocks.ts";
import { LookPicker } from "../src/look.ts";

// The looks the options offer, in their order (src/look.ts). The first is
// the default, and its block is also :root's, so the page paints in it
// before anything has set data-look.
const LOOKS = LookPicker.LOOKS.map((look) => look.id);
const DEFAULT_SELECTOR = `:root,\n[data-look="${LOOKS[0]}"]`;

/* --- the audit ----------------------------------------------------------- */

const TEXT = 4.5; // WCAG 1.4.3
const MARK = 3; // WCAG 1.4.11: a mark, or a control's edge, that carries meaning
// A quiet mark carries no meaning of its own (a rule, a notch, the room's
// grid): it need only stay in sight. How well is a matter for the eye.
const QUIET = 1.1;
// Field is the look for glare or a bright room, and holds more wherever these
// are drawn: its ink at 7:1 (WCAG 1.4.6) and its rules strong.
const FIELD: Record<string, number> = { "--readout": 7, "--dim": 7, "--rule": 3 };

// Where the panel paints text or a meaningful mark in a token, and on what:
// [foreground, backgrounds, minimum contrast, where]. "--a over --b" is the
// tint --a composited over --b; "--x at 0.95" is --x drawn at that opacity;
// "--a toward --b by 0.4" is a gradient between them, that far along.
// A disabled control's faded text is exempt (WCAG 1.4.3), and is left out.
// A rule that paints a token on a surface not listed here adds its pair.
//
// The surfaces: the page, around the top's cells, the Program tab, Blockly's
// workspace and the log (--case); the top's two cells, the cards, menus,
// the dock and the bars (--panel), with the glow behind the scan and the
// wide dock; buttons, a switch's track, the link chip, the flyout and the
// room's floor (--raised); a hovered, pressed or open one, and the Autonomous switch's
// track (--raised-hi); the chosen segment (--chosen). A tinted chip, badge
// or button replaces its fill with the tint.
const AUDIT: [string, string[], number, string][] = [
  ["--readout", ["--case", "--panel", "--raised", "--raised-hi", "--faint", "--glow over --panel", "--warn-soft over --case", "--warn-soft over --panel"], TEXT,
    "the page's text, the readouts, the chosen block category's ring, buttons, menus, the keys' caps, the open tab and the link chip while all is well, the Autonomous switch's word, Blockly's toolbox and flyout, a hovered flyout button, the fault in the scan's card, the rover's alert in the link's popover"],
  ["--dim", ["--case", "--panel", "--raised", "--raised-hi", "--glow over --panel", "--warn-soft over --panel"], TEXT,
    "captions, the note, a scheme wish's note (in the link's popover and on the connect card), the keys' note, the firmware's status line, unchosen segments, the tabs not open, the link chip with no link, its caret and its address (on its amber tint too, lost, stale or saying the rover's alert), the Autonomous switch's knob while off, the log, the scan's ticks, its rings' legend and the readouts with no live link, the room's walls, labels and metre, the simulator's settings and its bar's how fast, a menu item's key"],
  ["--on-chosen", ["--chosen"], TEXT, "the chosen segment's word: the target, the scheme, the stick's family, Dark | Light; a chosen scheme also asked for, its dashed frame"],
  ["--live", ["--case", "--raised"], TEXT, "a pending segment, the log's say"],
  ["--live", ["--panel", "--glow over --panel"], TEXT, "the move a held stick asks for, in its caption on the dock and in the pivot stick's lit corner"],
  ["--on-live", ["--live"], TEXT, "Connect, in the popover, on the view's connect card and in the Program console's line, Run, Yes, Update, a held rotate button"],
  ["--ok", ["--case", "--panel", "--ok-soft over --panel", "--ok-soft over --case"], TEXT,
    "the log's done, a firmware update's, the Autonomous switch's knob on its tinted track while on"],
  ["--warn", ["--case", "--panel", "--glow over --panel", "--warn-soft over --case", "--warn-soft over --panel"], TEXT,
    "the note gone bad, the phase, the stick's caption and the pivot stick's line saying why a press cannot drive, the link chip lost or stale or saying the rover's alert, on its tint in a cell, the fault's headline in the scan's card, the log, a Stop that sent nothing on the connect card (on the scan's glow in its compact row)"],
  ["--stop-ink", ["--panel", "--glow over --panel", "--stop-soft over --case"], TEXT,
    "a stall or a bump in the simulator, the scan legend's stop dashes"],
  ["--on-stop", ["--stop", "--stop-hi"], TEXT, "Stop"],

  // A fresh sonar ray is drawn at 0.95.
  ["--live", ["--case", "--panel", "--glow over --panel", "--raised", "--raised-hi"], MARK,
    "the focus ring, the slider's thumb, the stick's knob and icons, a pressed tool's bar and the View toggle's while shown, the rover's aim, the dashed ring before a scheme wish's note, the Autonomous switch's dashed edge while a press waits for the rover"],
  ["--edge", ["--case", "--panel"], MARK, "a control's edge: buttons, tracks outside the top's cells, the address, the room list, the theme tiles"],
  ["--ok", ["--case", "--panel", "--raised", "--raised-hi", "--glow over --panel", "--sim-plate"], MARK,
    "the link chip's lamp while up, open or not, the Autonomous switch's edge while on, a program's dots (the running tab's on the cell, and a preview's ring there), the running block, the scan's clear wedge, a forward wheel, a firmware update's bar on its track"],
  ["--chosen", ["--panel"], MARK, "the open tab's underline, in the top's second cell"],
  ["--dim", ["--raised-hi"], MARK, "the Autonomous switch's knob while off, on its track"],
  ["--ok", ["--ok-soft over --panel"], MARK, "the Autonomous switch's knob while on, on its tinted track"],
  ["--ok", ["--warn-soft over --panel"], MARK, "the link chip's lamp, or the rover's glyph in its place, while up, on the chip's amber tint while it says the rover's alert"],
  ["--warn at 0.95", ["--glow over --panel", "--raised", "--raised-hi"], MARK, "the caveat's dot, a sonar ray closing in, Pause held"],
  ["--stop at 0.95", ["--case", "--raised"], MARK, "a sonar ray inside STOP, a bump, a stalled rover's outline"],
  ["--warn", ["--glow over --panel"], MARK, "the scan's wedge, closing in, and the legend's go dashes"],
  ["--stop", ["--glow over --panel", "--panel"], MARK, "the scan's wedge inside STOP, and the simulator key's ray"],
  ["--readout", ["--glow over --panel"], MARK, "the scan's rover"],
  ["--case", ["--ok", "--sim-back"], MARK, "the arrow on a turning wheel"],
  // The knob shades from --live 5 px from its centre toward --stick-rim
  // 200 px out (Driver.KNOB, src/drive.ts), inside a 2 px rim, its radius a
  // quarter of the stick less 5 px (css/panel.css); the well under it shades
  // from --raised toward --case out to the box's corner. Either side of the
  // knob's rim at rest, on the smallest stick (112 px) the knob is about
  // 0.08 along and the well 0.29, and on the largest (280 px) the knob 0.30
  // and the well 0.33.
  ["--live toward --stick-rim by 0.08", ["--raised toward --case by 0.29"], MARK, "the smallest stick's knob, at its edge"],
  ["--live toward --stick-rim by 0.30", ["--raised toward --case by 0.33"], MARK, "the largest stick's knob, at its edge"],
  ["--readout", ["--sim-plate"], MARK, "the simulated rover's outline and nose"],
  ["--sim-back", ["--raised", "--panel", "--sim-plate"], MARK, "a backward wheel, in the room, its inset and its key"],

  ["--rule", ["--case", "--panel"], QUIET, "the rules between parts, a card's edge"],
  ["--raised", ["--panel"], QUIET, "the link chip and a switch's track in the top's cells, told from the cell by their fill alone: one outline per cell, the cell's"],
  ["--warn at 0.55", ["--glow over --panel"], QUIET, "the scan's GO ring, faded: the legend names it, the wedges' colour shows it"],
  ["--stop-ink at 0.65", ["--glow over --panel"], QUIET, "the scan's STOP ring, likewise"],
  ["--faint", ["--case", "--raised"], QUIET, "the stick's notches, a free wheel's and a box's edge"],
  ["--stick-ring", ["--case", "--raised"], QUIET, "the stick's ring"],
  ["--raised-hi", ["--raised"], QUIET, "a box on the room's floor"],
  ["--raised-hi", ["--case"], QUIET, "Blockly's grid"],
  ["--raised-hi", ["--panel"], QUIET, "a firmware update's bar, in the Options popover"],
  ["--sim-grid", ["--raised"], QUIET, "the room's grid"],
  ["--sim-grid-major", ["--raised"], QUIET, "the room's grid, every metre"],
];

// [r, g, b, alpha]; a function that reads only the channels takes one with more.
type Rgba = [number, number, number, number];
type Colour = readonly [number, number, number, ...number[]];

/* --- reading the looks --------------------------------------------------- */

// [r, g, b, alpha], from the forms looks.css writes: #rgb, #rrggbb and
// rgb(r g b / alpha). Anything else fails by name rather than be guessed at.
function rgba(value: string, what: string): Rgba {
  const hex = value.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (hex) {
    const hexDigits = hex[1]!;
    const digits = hexDigits.length === 3 ? [...hexDigits].map((c) => c + c).join("") : hexDigits;
    return [0, 2, 4].map((i) => parseInt(digits.slice(i, i + 2), 16)).concat(1) as Rgba;
  }
  const rgb = value.match(/^rgb\(\s*(\d+)\s+(\d+)\s+(\d+)\s*(?:\/\s*([\d.]+))?\s*\)$/);
  if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3]), rgb[4] === undefined ? 1 : Number(rgb[4])];
  throw new Error(`${what} is ${value}, which this test cannot read as a colour`);
}

// A token's colour in a look, through any var() it is an alias for.
function colour(look: LookBlock, token: string): Rgba {
  const value = look.declared.get(token);
  assert.ok(value !== undefined, `${look.id} declares no ${token}`);
  const alias = value.match(/^var\((--[\w-]+)\)$/);
  return alias ? colour(look, alias[1]!) : rgba(value, `${look.id}'s ${token}`);
}

// top drawn on an opaque under, at its own alpha times opacity.
function over(top: Rgba, under: Rgba, opacity = 1): Rgba {
  const alpha = top[3] * opacity;
  return [0, 1, 2].map((i) => top[i]! * alpha + under[i]! * (1 - alpha)).concat(1) as Rgba;
}

// "--a toward --b by t": two opaque colours mixed, as a gradient between
// them is drawn t of the way along. Anything else is a token's colour.
function paint(look: LookBlock, spec: string): Rgba {
  const mix = spec.match(/^(--[\w-]+) toward (--[\w-]+) by ([\d.]+)$/);
  if (!mix) return colour(look, spec);
  const [from, to] = [colour(look, mix[1]!), colour(look, mix[2]!)];
  assert.ok(from[3] === 1 && to[3] === 1, `${look.id}: ${spec} mixes a tint`);
  return [0, 1, 2].map((i) => from[i]! + (to[i]! - from[i]!) * Number(mix[3])).concat(1) as Rgba;
}

// "--a over --b": each tint laid on the opaque surface under it.
function surface(look: LookBlock, spec: string): Rgba {
  const layers = spec.split(" over ").map((layer) => paint(look, layer));
  const ground = layers.pop()!;
  assert.equal(ground[3], 1, `${look.id}: ${spec} does not end on an opaque surface`);
  return layers.reduceRight((under, top) => over(top, under), ground);
}

// WCAG 2.x relative luminance, and the contrast ratio of two colours.
function luminance([r, g, b]: Colour): number {
  const linear = (c: number) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4);
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

function contrast(a: Colour, b: Colour): number {
  const [hi = 0, lo = 0] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/* --- the tests ----------------------------------------------------------- */

test("looks.css holds the six looks, in the options' order, the default first and on :root", () => {
  const looks = lookBlocks();
  assert.deepEqual(looks.map((look) => look.id), LOOKS);
  assert.equal(looks[0].selector, DEFAULT_SELECTOR);
  for (const look of looks.slice(1)) assert.equal(look.selector, `[data-look="${look.id}"]`);
  // One place for a look's colours: a block anywhere else would win or lose
  // by the order the stylesheets load in.
  for (const file of fs.readdirSync(path.join(PANEL_ROOT, "css")).filter((name) => name.endsWith(".css") && name !== "looks.css")) {
    const keyed = cssRules(stylesheet(file)).filter((rule) => /\[data-look\b/.test(rule.selector));
    assert.deepEqual(keyed.map((rule) => rule.selector), [], `${file} keys on a look`);
  }
});

test("every look declares exactly the default look's tokens", () => {
  const [first, ...rest] = lookBlocks();
  const expected = tokensOf(first);
  for (const look of rest) {
    const tokens = tokensOf(look);
    const missing = expected.filter((name) => !tokens.includes(name));
    const extra = tokens.filter((name) => !expected.includes(name));
    assert.ok(missing.length === 0 && extra.length === 0, `${look.id}: missing ${missing}; not in ${first.id}: ${extra}`);
  }
});

// A token read but declared nowhere reads as nothing: a var() drops its
// whole declaration, and lookToken() hands Blockly or the browser's bar an
// empty colour.
// The look's tokens and panel.css's :root are everywhere; a stylesheet's own
// (sim.css's .sim aliases, program.css's --dot) only in that stylesheet; a
// script sets some on the element it styles (simview.ts's --room-aspect);
// and blocks.ts gives the editor --block-<category> from its PALETTE.
test("every token the stylesheets and scripts read is declared", () => {
  const everywhere = new Set(lookBlocks().flatMap(tokensOf));
  const sheets = fs.readdirSync(path.join(PANEL_ROOT, "css")).filter((name) => name.endsWith(".css"));
  const own = new Map(); // stylesheet -> the tokens it declares in other rules
  for (const file of sheets) {
    own.set(file, new Set());
    if (file === "looks.css") continue;
    for (const { selector, body } of cssRules(stylesheet(file))) {
      const into = selector === ":root" ? everywhere : own.get(file);
      for (const [, name] of body.matchAll(/(--[\w-]+)\s*:/g)) into.add(name);
    }
  }
  const blocks = fs.readFileSync(path.join(PANEL_ROOT, "src", "blocks.ts"), "utf8");
  assert.match(blocks, /setProperty\(`--block-\$\{key\}`/, "blocks.ts sets --block-<category> on the editor");
  const editor = new Set(Object.keys(RoverBlocks.PALETTE).map((key) => `--block-${key}`));
  const scripts = path.join(PANEL_ROOT, "src");
  const scriptFiles = fs.readdirSync(scripts).filter((name) => name.endsWith(".ts"));
  const scripted = new Set(scriptFiles.flatMap((file) =>
    [...fs.readFileSync(path.join(scripts, file), "utf8").matchAll(/setProperty\(\s*["'`](--[\w-]+)["'`]/g)].map(([, name]) => name)));

  const undeclared = [];
  for (const file of sheets) {
    for (const [, name] of stylesheet(file).matchAll(/var\(\s*(--[\w-]+)/g)) {
      if (!everywhere.has(name) && !own.get(file).has(name) && !editor.has(name) && !scripted.has(name)) undeclared.push(`${name} in css/${file}`);
    }
  }
  for (const file of scriptFiles) {
    const text = fs.readFileSync(path.join(scripts, file), "utf8");
    for (const [, name] of [...text.matchAll(/var\(\s*(--[\w-]+)/g), ...text.matchAll(/["'](--[\w-]+)["']/g)]) {
      if (!everywhere.has(name) && !scripted.has(name)) undeclared.push(`${name} in src/${file}`);
    }
  }
  assert.ok(everywhere.has("--case") && everywhere.has("--sans"), "read the looks and panel.css's :root");
  assert.deepEqual([...new Set(undeclared)], []);
});

// A colour written into any other stylesheet is the same in every look: on
// a light look's case, a dark look's white text vanishes. The one set of
// colours that is the same in every look on purpose is the blocks' PALETTE
// (blocks.ts), which Blockly takes as plain values.
test("no stylesheet but looks.css writes a colour of its own", () => {
  const literal = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(|(?<![\w-])(?:white|black|red|green|blue|gr[ae]y)(?![\w-])/gi;
  const found: string[] = [];
  for (const file of fs.readdirSync(path.join(PANEL_ROOT, "css")).filter((name) => name.endsWith(".css") && name !== "looks.css")) {
    for (const { selector, body } of cssRules(stylesheet(file))) {
      for (const [colour] of body.matchAll(literal)) found.push(`${colour} in css/${file}'s ${selector}`);
    }
  }
  assert.deepEqual(found, []);
});

// A look's token declared again in another stylesheet wins over every look,
// or loses to it, by selector and load order, and the audit below never sees
// the value painted.
test("no other stylesheet declares a look's token", () => {
  const tokens = new Set(tokensOf(defaultLook()));
  const again = [];
  for (const file of fs.readdirSync(path.join(PANEL_ROOT, "css")).filter((name) => name.endsWith(".css") && name !== "looks.css")) {
    for (const { selector, body } of cssRules(stylesheet(file))) {
      for (const [, name] of body.matchAll(/(--[\w-]+)\s*:/g)) if (tokens.has(name)) again.push(`${name} in css/${file}'s ${selector}`);
    }
  }
  assert.deepEqual(again, []);
});

// Blockly's zoom and trash icons are drawn for a light ground.
test("a dark look turns light art light, a light look leaves it, and Blockly's icons take it", () => {
  for (const look of lookBlocks()) {
    const art = look.declared.get("--light-art");
    assert.ok(look.id.endsWith("-light") ? art === "none" : /^invert\(1\)/.test(art ?? ""), `${look.id}'s --light-art is ${art}`);
  }
  const icons = cssRules(stylesheet("program.css")).filter((rule) => /\.blockly(Zoom|Trash) > image$/m.test(rule.selector));
  assert.ok(icons.length > 0 && icons.every((rule) => /filter:\s*var\(--light-art\)/.test(rule.body)), "program.css filters the icons by --light-art");
});

// The red that means Stop is the same in every look, and so is the white on
// it: a look whose Stop were another red would teach the eye two. Blockly
// takes the stop block's red as a plain value (blocks.ts's PALETTE), so that
// copy is the same red too.
test("every look's Stop is #d23c37 with its word in #ffffff, and so is the stop block", () => {
  for (const look of lookBlocks()) {
    assert.equal(look.declared.get("--stop"), "#d23c37", `${look.id}'s --stop`);
    assert.equal(look.declared.get("--on-stop"), "#ffffff", `${look.id}'s --on-stop`);
  }
  assert.equal(RoverBlocks.PALETTE.stop.toLowerCase(), "#d23c37", "blocks.ts's stop block");
});

// index.html's script first in <body> paints the browser's bar from the
// look before the first paint; until it runs, and where it cannot read the
// look, index.html's theme-color is the default look's case, so the bar and
// the page agree.
test("index.html's theme-color is the default look's --case", () => {
  const html = fs.readFileSync(path.join(PANEL_ROOT, "index.html"), "utf8");
  const meta = html.match(/<meta name="theme-color" content="([^"]+)">/);
  assert.ok(meta, "index.html has a theme-color");
  assert.equal(meta[1]!.toLowerCase(), defaultLook().declared.get("--case")!.toLowerCase());
});

// The browser draws its own parts (a select's list, scrollbars, the
// caret) dark or light by color-scheme.
test("every look's color-scheme is its flavour", () => {
  for (const look of lookBlocks()) {
    assert.equal(look.declared.get("color-scheme"), look.id.split("-").pop(), `${look.id}'s color-scheme`);
  }
});

// The owner turned the teal look down (docs/features.md, F7). A hue from
// 155 to 200 degrees reads as teal, or the mint beside it (the old accent,
// #4db8a8, was 171), and a faint green over a blue ground mixes to one, so
// each green is checked as it is drawn, on what it is drawn on. A grey has
// no hue to speak of.
function hueOf([r, g, b]: Colour): number | null {
  const max = Math.max(r, g, b);
  const chroma = max - Math.min(r, g, b);
  if (chroma < 12) return null;
  const h = max === r ? ((g - b) / chroma) % 6 : max === g ? (b - r) / chroma + 2 : (r - g) / chroma + 4;
  return (h * 60 + 360) % 360;
}
const teal = (rgb: Colour) => {
  const h = hueOf(rgb);
  return h !== null && h >= 155 && h <= 200;
};

test("no look draws a teal: its green, its tints and a clear way's body, as drawn", () => {
  const found: string[] = [];
  for (const look of lookBlocks()) {
    const drawn = {
      "--ok on --panel": surface(look, "--ok"),
      "--live on --panel": surface(look, "--live"),
      "--ok-soft over --panel": surface(look, "--ok-soft over --panel"),
      "--ok-soft over --case": surface(look, "--ok-soft over --case"),
      "--ok-soft over --raised": surface(look, "--ok-soft over --raised"),
      "--ok-body at 0.3 over --glow over --panel": over(paint(look, "--ok-body"), surface(look, "--glow over --panel"), 0.3),
      // A clear sonar ray in the simulator, fresh and aged (simview.ts),
      // and its dot, on the room's floor (--raised).
      ...Object.fromEntries([0.95, 0.4].map((alpha) => [`--ok-body at ${alpha} over --raised`, over(paint(look, "--ok-body"), surface(look, "--raised"), alpha)])),
      "--ok-body at 0.5 over --raised": over(paint(look, "--ok-body"), surface(look, "--raised"), 0.5),
    };
    for (const [what, rgb] of Object.entries(drawn)) {
      if (teal(rgb)) found.push(`${look.id}: ${what} at ${Math.round(hueOf(rgb)!)} degrees`);
    }
  }
  for (const [category, value] of Object.entries(RoverBlocks.PALETTE)) {
    if (teal(rgba(value, category))) found.push(`the ${category} blocks, ${value}`);
  }
  assert.deepEqual(found, []);
});

// What the test above cannot see: a green the page itself fades out over
// whatever is under it (a mix toward transparent, a blur, an animation to
// transparent). Over Blueprint's navy or pale blue the fade passes through
// teal, so no stylesheet does it: a halo breathes in its own tint, the
// running block is edged and not blurred, the chosen toolbox pill is edged
// and not tinted, and a link that goes greys the scan's clear ways
// (panel.test.ts).
test("no stylesheet fades a colour out over a ground it cannot know", () => {
  const found: string[] = [];
  for (const file of fs.readdirSync(path.join(PANEL_ROOT, "css")).filter((name) => name.endsWith(".css") && name !== "looks.css")) {
    const css = stylesheet(file);
    for (const { selector, body } of cssRules(css)) {
      if (/color-mix\(/.test(body)) found.push(`a colour mixed in css/${file}'s ${selector}`);
      if (/drop-shadow\([^)]*var\(--(ok|live|warn|stop)/.test(body)) found.push(`a signal blurred in css/${file}'s ${selector}`);
    }
    for (const [, name, frames] of css.matchAll(/@keyframes\s+([\w-]+)\s*\{([\s\S]*?\})\s*\}/g)) {
      if (/shadow:[^;}]*transparent/.test(frames)) found.push(`a shadow faded to transparent in css/${file}'s @keyframes ${name}`);
    }
  }
  assert.deepEqual(found, []);
});

// Colour difference as the eye sees it: sRGB to CIELAB (D65), then
// CIEDE2000, and Machado, Oliveira and Fernandes's (2009) simulation of
// protanopia and deuteranopia at full severity, in linear RGB.
const CVD: Record<string, number[][] | null> = {
  normal: null,
  protanopia: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  deuteranopia: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.01182, 0.04294, 0.968881]],
};
function labSeen([r, g, b]: Colour, matrix: number[][] | null): number[] {
  const toLinear = (c: number) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4);
  let rgb = [r, g, b].map(toLinear);
  if (matrix) rgb = matrix.map((row) => Math.min(1, Math.max(0, row[0]! * rgb[0]! + row[1]! * rgb[1]! + row[2]! * rgb[2]!)));
  const [lr, lg, lb] = rgb;
  const xyz = [(0.4124 * lr + 0.3576 * lg + 0.1805 * lb) / 0.95047, 0.2126 * lr + 0.7152 * lg + 0.0722 * lb, (0.0193 * lr + 0.1192 * lg + 0.9505 * lb) / 1.08883];
  const [fx, fy, fz] = xyz.map((t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116));
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}
function ciede2000([L1, a1, b1]: number[], [L2, a2, b2]: number[]): number {
  const rad = Math.PI / 180;
  const meanC = (Math.hypot(a1, b1) + Math.hypot(a2, b2)) / 2;
  const G = 0.5 * (1 - Math.sqrt(meanC ** 7 / (meanC ** 7 + 25 ** 7)));
  const [a1p, a2p] = [(1 + G) * a1, (1 + G) * a2];
  const [C1, C2] = [Math.hypot(a1p, b1), Math.hypot(a2p, b2)];
  const hue = (b: number, a: number) => ((Math.atan2(b, a) / rad) % 360 + 360) % 360;
  const [h1, h2] = [hue(b1, a1p), hue(b2, a2p)];
  let dh = h2 - h1;
  if (C1 * C2 === 0) dh = 0;
  else if (dh > 180) dh -= 360;
  else if (dh < -180) dh += 360;
  const dL = L2 - L1;
  const dC = C2 - C1;
  const dH = 2 * Math.sqrt(C1 * C2) * Math.sin((dh / 2) * rad);
  const mL = (L1 + L2) / 2;
  const mC = (C1 + C2) / 2;
  let mh = h1 + h2;
  if (C1 * C2 !== 0) mh = Math.abs(h1 - h2) <= 180 ? mh / 2 : mh < 360 ? (mh + 360) / 2 : (mh - 360) / 2;
  const T = 1 - 0.17 * Math.cos((mh - 30) * rad) + 0.24 * Math.cos(2 * mh * rad) + 0.32 * Math.cos((3 * mh + 6) * rad) - 0.2 * Math.cos((4 * mh - 63) * rad);
  const SL = 1 + (0.015 * (mL - 50) ** 2) / Math.sqrt(20 + (mL - 50) ** 2);
  const SC = 1 + 0.045 * mC;
  const SH = 1 + 0.015 * mC * T;
  const RT = -Math.sin(2 * 30 * Math.exp(-(((mh - 275) / 25) ** 2)) * rad) * 2 * Math.sqrt(mC ** 7 / (mC ** 7 + 25 ** 7));
  return Math.sqrt((dL / SL) ** 2 + (dC / SC) ** 2 + (dH / SH) ** 2 + RT * (dC / SC) * (dH / SH));
}

// The blocks' colours are the same in every look, and a block's colour
// says its category as its words do. Motion's, the blocks a program is
// made of and the stop block's own category, keeps apart from every other
// category's for a red-green colour-blind eye too: an olive tried in F7's
// review was control's brown and the stop block's red to one, and the teal
// before it came close to variables. Some other pairs were close before F7
// (control and stop, sensors and logic, under deuteranopia) and are left.
test("the motion blocks keep apart from every other category, for a red-green colour-blind eye too", () => {
  const { motion, ...others } = RoverBlocks.PALETTE;
  const near: string[] = [];
  for (const [vision, matrix] of Object.entries(CVD)) {
    const seen = labSeen(rgba(motion, "motion"), matrix);
    for (const [category, value] of Object.entries(others)) {
      const difference = ciede2000(seen, labSeen(rgba(value, category), matrix));
      if (difference < 10) near.push(`${category} (${value}) in ${vision}: ${difference.toFixed(1)}`);
    }
  }
  assert.deepEqual(near, [], `motion (${motion}) under 10 from`);
  assert.ok(contrast(rgba(motion, "motion"), [255, 255, 255]) >= TEXT, "the blocks' white text holds on it");
});

for (const id of LOOKS) {
  test(`${id}: every audited pair holds its contrast`, () => {
    const look = lookBlocks().find((each) => each.id === id);
    assert.ok(look, `looks.css has no ${id}`);
    const field = id.startsWith("field-");
    const short: string[] = [];
    for (const [ink, grounds, min, where] of AUDIT) {
      const [token = "", opacity = "1"] = ink.split(" at ");
      const floor = FIELD[token];
      const need = field && floor ? Math.max(min, floor) : min;
      for (const ground of grounds) {
        const under = surface(look, ground);
        const ratio = contrast(over(paint(look, token), under, Number(opacity)), under);
        if (ratio < need) short.push(`${ink} on ${ground}: ${ratio.toFixed(2)}, under ${need} (${where})`);
      }
    }
    assert.deepEqual(short, []);
  });
}
