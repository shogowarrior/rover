// The panel's stylesheets, read as the tests check them. Not a test itself:
// Vitest runs only *.test.ts.
import fs from "node:fs";
import path from "node:path";
import { PANEL_ROOT } from "./harness.ts";

// css/<file>, as written.
export function stylesheet(file: string): string {
  return fs.readFileSync(path.join(PANEL_ROOT, "css", file), "utf8");
}

export interface CssRule {
  selector: string;
  body: string;
}

// Every rule in a stylesheet, { selector, body }, with comments gone. A rule
// inside @media or @container is read as a rule of its own: the at-rule's
// braces are skipped over, not taken for a rule's.
export function cssRules(css: string): CssRule[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  return [...text.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector = "", body = ""]) => ({ selector: selector.trim(), body }));
}

// What the rules for one selector declare, read from a list of rules. A
// selector spread over lines (".a,\n.b") is the selector written on one
// (".a, .b"): its runs of white space count as one space, in the
// stylesheet and in the test alike.
const sameSelector = (rule: CssRule, selector: string): boolean => rule.selector.replace(/\s+/g, " ") === selector.replace(/\s+/g, " ");
// Every rule for it, in order, their bodies joined: "" where there is none.
export const bodyOf = (rules: CssRule[], selector: string): string => rules.filter((r) => sameSelector(r, selector)).map((r) => r.body).join("");
// The first rule for it alone, for a check of that one rule: "" where there
// is none.
export const firstBodyOf = (rules: CssRule[], selector: string): string => rules.find((r) => sameSelector(r, selector))?.body ?? "";
// Every rule whose selector list names it, alone or among others (a rule
// for ".a, .b" counts for ".b"), their bodies joined: "" where there is none.
export const listBodyOf = (rules: CssRule[], selector: string): string => rules.filter((r) => r.selector.split(/,\s*/).includes(selector)).map((r) => r.body).join("");

// The rules inside one @media or @container block, found by its opening as
// written, or null when there is no such block.
export function blockRules(css: string, opening: string): CssRule[] | null {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const start = text.indexOf(opening);
  if (start < 0) return null;
  let end = start + opening.length;
  for (let depth = 1; depth > 0 && end < text.length; end++) depth += text[end] === "{" ? 1 : text[end] === "}" ? -1 : 0;
  return cssRules(text.slice(start + opening.length, end - 1));
}

// The stylesheet, comments gone, without every block an at-rule of that
// name opens ("@media"), however deep: what applies outside them all.
// cssRules() and blockRules() take what it returns.
export function outside(css: string, atRule: string): string {
  let text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  for (let at = text.indexOf(atRule); at >= 0; at = text.indexOf(atRule, at)) {
    let end = text.indexOf("{", at) + 1;
    for (let depth = 1; depth > 0 && end < text.length; end++) depth += text[end] === "{" ? 1 : text[end] === "}" ? -1 : 0;
    text = text.slice(0, at) + text.slice(end);
  }
  return text;
}

export interface LookBlock {
  selector: string;
  id: string;
  declared: Map<string, string>;
}

// css/looks.css, and then extra (CSS in its shape), block by block: its
// selector, the look it is for (the default block's is its second
// selector, after :root), and what it declares, name to value. Every block
// there is a look's, so one that names none fails here.
export function lookBlocks(extra = ""): LookBlock[] {
  return cssRules(stylesheet("looks.css") + extra).map(({ selector, body }) => {
    const id = selector.match(/\[data-look="([\w-]+)"\]$/)?.[1];
    if (id === undefined) throw new Error(`a block in looks.css that names no look: ${selector}`);
    return { selector, id, declared: new Map([...body.matchAll(/([\w-]+)\s*:\s*([^;]+);/g)].map(([, name = "", value = ""]) => [name, value.trim()])) };
  });
}

// The default look, Console Dark: the block that :root takes too.
export function defaultLook(): LookBlock {
  const look = lookBlocks().find((block) => block.selector.startsWith(":root"));
  if (look === undefined) throw new Error("looks.css gives :root no look");
  return look;
}

// A look's tokens: what it declares but color-scheme.
export const tokensOf = (look: LookBlock): string[] => [...look.declared.keys()].filter((name) => name.startsWith("--"));
