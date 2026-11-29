/**
 * md5(input): the MD5 of some bytes or text, as 32 lowercase hex digits,
 * which is how the rover writes one. @noble/hashes' MD5 (RFC 1321): the
 * browser's crypto.subtle has none.
 *
 *   input  a Uint8Array, or a string, which counts as its UTF-8 bytes.
 *
 * A firmware update (firmware.ts) needs it three times over: the rover checks
 * the image it receives against the MD5 the panel sends first, it reports
 * the image it runs by that image's MD5, and its OTA password check is
 * ArduinoOTA's, built on MD5.
 */
import { md5 as digest } from "@noble/hashes/legacy.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";

export const md5 = (input: Uint8Array | string): string =>
  bytesToHex(digest(typeof input === "string" ? utf8ToBytes(input) : input));
