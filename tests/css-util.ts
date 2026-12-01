// Small helpers for the tests that read the stylesheets (issue #81). Not a suite (no -test suffix).
// The bundled suites run from a temp folder, so files are found from the working directory (npm test
// runs in the project root); a missing file is a failure, never a skip.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const ROOT = process.cwd();
export const STYLES = join(ROOT, 'src', 'styles');

export function readProjectFile(rel: string): string {
  const p = join(ROOT, rel);
  if (!existsSync(p)) throw new Error(`Missing file ${rel} (run the tests from the project root)`);
  return readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
}

export function styleFiles(): string[] {
  return readdirSync(STYLES)
    .filter((f) => f.endsWith('.css'))
    .sort();
}

export const readStyle = (name: string) => readProjectFile(`src/styles/${name}`);

/** Removes comments, keeping the line structure. */
export function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
}

export interface Rule {
  /** Selectors / at-rules from the outermost block to this one, e.g. ['@media print', '#app']. */
  path: string[];
  body: string;
  /** 1-based line of the opening brace. */
  line: number;
}

/** Flat list of blocks with their declaration text (nested blocks excluded from `body`). */
export function rules(css: string): Rule[] {
  const src = stripComments(css);
  const out: Rule[] = [];
  const stack: { sel: string; body: string; line: number }[] = [];
  let buf = '';
  let line = 1;
  for (const ch of src) {
    if (ch === '\n') line++;
    if (ch === '{') {
      stack.push({ sel: buf.trim(), body: '', line });
      buf = '';
    } else if (ch === '}') {
      const top = stack.pop();
      if (!top) continue;
      top.body += buf;
      buf = '';
      out.push({ path: [...stack.map((s) => s.sel), top.sel], body: top.body, line: top.line });
    } else if (ch === ';' && stack.length) {
      stack[stack.length - 1].body += buf + ';';
      buf = '';
    } else buf += ch;
  }
  return out;
}

/** The declarations of a block body as [property, value] pairs. */
export function decls(body: string): [string, string][] {
  return body
    .split(';')
    .map((d) => d.trim())
    .filter((d) => d.includes(':'))
    .map((d) => {
      const i = d.indexOf(':');
      return [d.slice(0, i).trim(), d.slice(i + 1).trim()] as [string, string];
    });
}

export const declMap = (body: string) => new Map(decls(body));

/** Text between two marker comments (exclusive), e.g. the DARK blocks of tokens.css. */
export function between(css: string, begin: string, end: string): string {
  // The markers sit inside comments: take the text after the begin comment and before the end one.
  const a = css.indexOf(begin);
  const b = css.indexOf(end, a + begin.length);
  if (a < 0 || b < 0) throw new Error(`Markers not found: ${begin} … ${end}`);
  const from = css.indexOf('*/', a) + 2;
  const to = css.lastIndexOf('/*', b);
  return css.slice(from, to);
}

// ------------------------------------------------------------------ colours

export function hexToRgb(hex: string): [number, number, number] | null {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  let h = m[1];
  if (h.length === 3) h = [...h].map((c) => c + c).join('');
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number];
}

function lum([r, g, b]: [number, number, number]): number {
  const f = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

/** WCAG 2.x contrast ratio of two #hex colours. */
export function contrast(a: string, b: string): number {
  const x = hexToRgb(a);
  const y = hexToRgb(b);
  if (!x || !y) throw new Error(`Not a hex colour: ${a} / ${b}`);
  const [l1, l2] = [lum(x), lum(y)].sort((p, q) => q - p);
  return (l1 + 0.05) / (l2 + 0.05);
}

/** Resolves var(--x) chains in a token map; returns the final value (or the unresolved text). */
export function resolve(tokens: Map<string, string>, name: string, depth = 0): string {
  const v = tokens.get(name);
  if (v === undefined) throw new Error(`Unknown token ${name}`);
  const m = /^var\((--[\w-]+)\)$/.exec(v);
  if (m && depth < 20) return resolve(tokens, m[1], depth + 1);
  return v;
}
