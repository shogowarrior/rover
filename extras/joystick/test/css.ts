// The panel's stylesheets, read as the tests check them. Not a test itself:
// Vitest runs only *.test.ts.
import fs from "node:fs";
import { fileURLToPath } from "node:url";

// css/<file>, as written.
export function stylesheet(file: string): string {
  return fs.readFileSync(fileURLToPath(new URL(`../css/${file}`, import.meta.url)), "utf8");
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
  id: string | undefined;
  declared: Map<string, string>;
}

// css/looks.css, and then extra (CSS in its shape), block by block: its
// selector, the look it is for (the default block's is its second
// selector, after :root), and what it declares, name to value.
export function lookBlocks(extra = ""): LookBlock[] {
  return cssRules(stylesheet("looks.css") + extra).map(({ selector, body }) => ({
    selector,
    id: (selector.match(/\[data-look="([\w-]+)"\]$/) || [])[1],
    declared: new Map([...body.matchAll(/([\w-]+)\s*:\s*([^;]+);/g)].map(([, name = "", value = ""]) => [name, value.trim()])),
  }));
}

// A look's tokens: what it declares but color-scheme.
export const tokensOf = (look: LookBlock): string[] => [...look.declared.keys()].filter((name) => name.startsWith("--"));

