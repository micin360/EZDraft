// The static markup after the redesign (issue #81): every element main.ts and the cloud controller
// look up by id exists in index.html (a missing one stops the app at start), every data-action has a
// handler, the icons exist and every icon-only button keeps a text label.
import { ICON_NAMES, iconPath, isIconName } from '../src/icons';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readProjectFile, ROOT } from './css-util';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const html = readProjectFile('index.html');
const main = readProjectFile('src/main.ts');
const controller = readProjectFile('src/cloud/controller.ts');
const ids = new Set([...html.matchAll(/\bid="([\w-]+)"/g)].map((m) => m[1]));

// ---- ids
{
  const used = new Set([...main.matchAll(/\$(?:<[^>]+>)?\(\s*['"`]#([\w-]+)/g)].map((m) => m[1]));
  eq('main.ts looks up elements by id', used.size > 20, true);
  eq('every $("#id") of main.ts is in index.html', [...used].filter((i) => !ids.has(i)), []);
  const cloud = [...controller.matchAll(/getElementById\(\s*['"]([\w-]+)['"]/g)].map((m) => m[1]);
  eq('every id the cloud controller needs is in index.html', cloud.filter((i) => !ids.has(i)), []);
}

// ---- actions
{
  const actionsBlock = main.slice(main.indexOf('const actions: Record<string, () => void> = {'));
  const handlers = new Set([...actionsBlock.slice(0, actionsBlock.indexOf('\n};')).matchAll(/^ {2}(\w+):/gm)].map((m) => m[1]));
  const buttons = [...html.matchAll(/data-action="(\w+)"/g)].map((m) => m[1]);
  eq('every data-action of index.html has a handler', buttons.filter((a) => !handlers.has(a)), []);
}

// ---- icons
{
  eq('icon set is not empty', ICON_NAMES.length > 10, true);
  eq('icon paths are plain path data', ICON_NAMES.filter((n) => !/^[MmLlHhVvCcSsQqTtAaZz0-9.,\s-]+$/.test(iconPath(n))), []);
  const named = [...html.matchAll(/data-icon(?:-end)?="([\w-]+)"/g)].map((m) => m[1]);
  eq('index.html uses icons', named.length > 10, true);
  eq('every icon named in index.html exists', named.filter((n) => !isIconName(n)), []);
  const setIcons = [...main.matchAll(/setIcon\([^,]+,[^)]*\)/g)].flatMap((m) => [...m[0].matchAll(/'([\w-]+)'/g)].map((x) => x[1]));
  eq('every icon set by main.ts exists', setIcons.filter((n) => !isIconName(n)), []);
  const iconOnly = [...html.matchAll(/<button\b[^>]*\bicon-only\b[^>]*>/g)].map((m) => m[0]);
  eq('icon-only buttons exist', iconOnly.length > 3, true);
  eq('every icon-only button has an aria-label', iconOnly.filter((b) => !/aria-label="[^"]+"/.test(b)), []);
  const head = [html.indexOf('<header id="toolbar">'), html.indexOf('</header>')];
  eq('the toolbar header is found (the emoji check below never runs on an empty slice)', head[0] >= 0 && head[1] > head[0] + 1000, true);
  eq('no emoji left in the toolbar markup', /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(html.slice(head[0], head[1])), false);
}

// ---- the tab icon (#98): a link to a file in public/, so the browser never asks for /favicon.ico (404)
{
  const icon = /<link rel="icon"[^>]*href="\/([\w.-]+)"/.exec(html)?.[1] ?? '';
  eq('index.html links a tab icon', icon, 'favicon.png');
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  eq('the tab icon is in public/ and a PNG', readFileSync(join(ROOT, 'public', icon || '-')).subarray(0, 8).equals(png), true);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
