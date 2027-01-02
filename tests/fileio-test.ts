// Downloads that work in Safari (#115) and images checked before a preview / file (#35, security).
import './offline-setup';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { iso } from '../src/shorttext';
import { ANCHOR_MS, armDownload, ask, blobFor, confirmOpenSize, downloadNow, LargeFileDeclined, LOCAL_OPEN_MAX, notify, openScript, REVOKE_MS, revokeLater, safeFileName, sizeLabel, withExtension } from '../src/fileio';
import { checkImageDataUrl, imageBlob, MAX_IMAGE_BYTES, sniffImage } from '../src/imagedata';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const b64 = (bytes: number[]) => Buffer.from(Uint8Array.from(bytes)).toString('base64');
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13];
const JPG = [0xff, 0xd8, 0xff, 0xe0, 1, 2];
const GIF = [...'GIF89a'].map((c) => c.charCodeAt(0)).concat([1, 0]);
const WEBP = [...'RIFF'].map((c) => c.charCodeAt(0)).concat([4, 0, 0, 0], [...'WEBP'].map((c) => c.charCodeAt(0)));
const SVG = [...'<svg xmlns="http://www.w3.org/2000/svg"><script>x</script></svg>'].map((c) => c.charCodeAt(0));

// ---------------------------------------------------------------- image data
eq('PNG accepted, type from bytes', checkImageDataUrl(`data:image/png;base64,${b64(PNG)}`)?.type, 'image/png');
eq('JPEG / GIF / WebP accepted', [JPG, GIF, WEBP].map((x, i) => checkImageDataUrl(`data:image/${['jpeg', 'gif', 'webp'][i]};base64,${b64(x)}`)?.ext), ['jpg', 'gif', 'webp']);
eq('a header that lies: the bytes decide (PNG bytes as jpeg)', checkImageDataUrl(`data:image/jpeg;base64,${b64(PNG)}`)?.type, 'image/png');
eq('SVG refused (header)', checkImageDataUrl(`data:image/svg+xml;base64,${b64(SVG)}`), null);
eq('SVG bytes under a png header refused', checkImageDataUrl(`data:image/png;base64,${b64(SVG)}`), null);
eq('text/html refused', checkImageDataUrl(`data:text/html;base64,${b64(PNG)}`), null);
eq('parameters refused', checkImageDataUrl(`data:image/png;charset=utf-8;base64,${b64(PNG)}`), null);
eq('not base64 refused', checkImageDataUrl(`data:image/png,${'x'.repeat(10)}`), null);
eq('bad base64 refused, no throw', checkImageDataUrl('data:image/png;base64,@@@@'), null);
eq('empty refused', checkImageDataUrl('data:image/png;base64,'), null);
eq('a URL refused', checkImageDataUrl('https://example.com/a.png'), null);
eq('not a string refused', [checkImageDataUrl(undefined), checkImageDataUrl(5)], [null, null]);
eq('too big refused before decoding', checkImageDataUrl(`data:image/png;base64,${b64(PNG)}`, 4), null);
eq('limit is 16 MiB', MAX_IMAGE_BYTES, 16 * 1024 * 1024);
eq('sniff: too short = none', sniffImage(Uint8Array.from([0x89, 0x50])), null);
{
  const r = imageBlob(`data:image/gif;base64,${b64(PNG)}`);
  eq('blob type is the sniffed one, never the header', [r?.blob.type, r?.ext, r?.blob.size], ['image/png', 'png', PNG.length]);
  eq('blob of SVG = none', imageBlob(`data:image/svg+xml;base64,${b64(SVG)}`), null);
}

// ---------------------------------------------------------------- file names
eq('direction / invisible characters removed', safeFileName('obr\u202Egnp.exe\u200B'), 'obrgnp.exe');
eq('C1 controls removed', safeFileName('a\u0085b.json'), 'ab.json');
eq('S3 more invisible characters removed (soft hyphen, Arabic mark, Hangul fillers, Mongolian separator, tags)', safeFileName('a\u00adb\u061cc\u3164d\u180ee\uFFF9f\u{E0041}g\u{E007F}.json'), 'abcdefg.json');
eq('… emoji and other astral characters kept', safeFileName('Film 🎬.json'), 'Film 🎬.json');
eq('reserved Windows names get a prefix', [safeFileName('CON'), safeFileName('nul.json'), safeFileName('Console.json')], ['_CON', '_nul.json', 'Console.json']);
eq('no path or leading dots', [safeFileName('../x/y.json'), safeFileName('...'), safeFileName('a:b')], ['-x-y.json', 'soubor', 'a-b']);
eq('diacritics kept', safeFileName('Žluťoučký kůň (konflikt 1. 12.).aidraft.json'), 'Žluťoučký kůň (konflikt 1. 12.).aidraft.json');
eq('extension appended only when missing', [withExtension('C:/a/b.PNG', 'png'), withExtension('C:/a/b', 'png'), withExtension('C:/a/b.jpg', 'png')], [
  { path: 'C:/a/b.PNG', appended: false },
  { path: 'C:/a/b.png', appended: true },
  { path: 'C:/a/b.jpg.png', appended: true },
]);
eq('size label', [sizeLabel(500), sizeLabel(2048), sizeLabel(1.25 * 1024 * 1024)], ['500 B', '2 kB', '1,3 MB']);
eq('blob types by extension', [blobFor('a.json', '{}').type, blobFor('a.csv', '').type, blobFor('a.fountain', '').type], [
  'application/json;charset=utf-8',
  'text/csv;charset=utf-8',
  'text/plain;charset=utf-8',
]);

// ---------------------------------------------------------------- object URLs
{
  const revoked: string[] = [];
  const origRevoke = URL.revokeObjectURL;
  URL.revokeObjectURL = (u: string) => void revoked.push(u);
  const timers: { f: () => void; ms: number }[] = [];
  revokeLater('blob:x', undefined, (f, ms) => timers.push({ f, ms }));
  eq('revoked only after 60 s (Safari asks first)', [REVOKE_MS, timers[0]?.ms, revoked.length], [60_000, 60_000, 0]);
  timers[0]?.f();
  eq('…then revoked', revoked, ['blob:x']);

  // downloadNow: the click happens synchronously, in the same call (no await before it).
  const clicks: string[] = [];
  const doc = globalThis as unknown as { document?: unknown };
  const had = doc.document;
  const body = { appendChild: () => undefined };
  doc.document = {
    body,
    createElement: () => ({ href: '', download: '', click(this: { download: string }) { clicks.push(this.download); }, remove() {} }),
  };
  const origCreate = URL.createObjectURL;
  URL.createObjectURL = () => 'blob:y';
  downloadNow('CON\u202E.json', '{}');
  eq('download clicked synchronously with a safe name', clicks, ['_CON.json']);
  URL.createObjectURL = origCreate;
  URL.revokeObjectURL = origRevoke;
  doc.document = had;
}

// ---------------------------------------------------------------- two-step download (G4 UI 2.7, 2.8)
{
  const doc = globalThis as unknown as { document?: unknown };
  const had = doc.document;
  let active: unknown = null;
  doc.document = {
    get activeElement() {
      return active;
    },
    body: {},
    createElement: () => {
      const a: Record<string, unknown> = { className: '', setAttribute() {}, focus() { active = a; } };
      return a;
    },
  };
  const origCreate = URL.createObjectURL;
  URL.createObjectURL = () => 'blob:z';
  const timers: { f: () => void; ms: number }[] = [];
  const origTimeout = window.setTimeout;
  (window as unknown as { setTimeout: unknown }).setTimeout = (f: () => void, ms: number) => (timers.push({ f, ms }), 1);
  let onClick: (() => Promise<void>) | null = null;
  let shown: Record<string, unknown> | null = null;
  const btn = {
    className: 'btn',
    disabled: false,
    isConnected: true,
    addEventListener: (_: string, f: () => Promise<void>) => void (onClick = f),
    replaceWith(a: Record<string, unknown>) {
      shown = a;
      btn.isConnected = false;
      a.isConnected = true;
      a.replaceWith = (b: unknown) => {
        a.isConnected = false;
        shown = b as Record<string, unknown>;
        btn.isConnected = true;
      };
    },
    focus() {
      active = btn;
    },
  };
  const said: string[] = [];
  armDownload(btn as never, async () => ({ name: 'a.aidraft.json', content: '{}' }), (m) => void said.push(m));
  await onClick!();
  eq('the prepared link looks like the button it replaced (not a second main action)', [shown!['className'], shown!['download'], active === shown], ['btn', 'a.aidraft.json', true]);
  // Both the URL's release and the link's expiry run at ANCHOR_MS: all of them.
  for (const t of timers.filter((t) => t.ms === ANCHOR_MS)) t.f();
  eq('when the link expires the button comes back, focused, and it is said', [shown === (btn as unknown), active === (btn as unknown), /vypršel/.test(said.at(-1) ?? '')], [true, true, true]);
  (window as unknown as { setTimeout: unknown }).setTimeout = origTimeout;
  URL.createObjectURL = origCreate;
  doc.document = had;
}

// ---------------------------------------------------------------- capability guard
{
  const cap = JSON.parse(readFileSync(join(process.cwd(), 'src-tauri', 'capabilities', 'default.json'), 'utf8')) as { permissions: unknown[] };
  const names = cap.permissions.filter((p): p is string => typeof p === 'string');
  eq('binary files can be written (image download, #35)', names.includes('fs:allow-write-file'), true);
  eq('no broader fs permissions than needed', names.filter((n) => /^fs:allow-(write|open|remove|truncate|copy-file|create|write-text-file-stream)$/.test(n)), []);
}

{
  // #219: a local file above 200 MB is read only when the user confirms (browser: window.confirm)
  const w = globalThis as unknown as { confirm: (m: string) => boolean };
  const confirm0 = w.confirm;
  const asked: string[] = [];
  let answer = false;
  w.confirm = (m) => (asked.push(m), answer);
  await confirmOpenSize('maly.json', LOCAL_OPEN_MAX);
  eq('#219 exactly 200 MB: not asked', asked.length, 0);
  const no = await confirmOpenSize('velky.json', 250 * 1024 * 1024).then(() => null, (e) => e);
  eq('#219 above, declined: LargeFileDeclined with the name; asked with the name and its size', [no instanceof LargeFileDeclined, (no as LargeFileDeclined | null)?.fileName, /velky\.json/.test(asked[0] ?? ''), /má 250 MB/.test(asked[0] ?? '')], [true, 'velky.json', true, true]);
  answer = true;
  eq('#219 above, confirmed: goes on', await confirmOpenSize('velky.json', LOCAL_OPEN_MAX + 1).then(() => 'ok', () => 'no'), 'ok');
  // #542: a system dialog never gets FSI / PDI (Windows draws them as boxes) – the name's direction kept otherwise.
  await ask(`Smazat „${iso('שלום 2')}“ z Bible?`);
  const said = asked[asked.length - 1];
  eq('#542 a system dialog: no isolate controls, the name embedded between marks', [/[\u2066-\u2069]/.test(said), said], [false, 'Smazat „\u200E\u202Bשלום 2\u202C\u200E“ z Bible?']);
  const told: string[] = [];
  const wa = w as unknown as { alert: (m: string) => void };
  const alertBefore = wa.alert;
  wa.alert = (m) => void told.push(m);
  await notify(`Položka „${iso('שלום')}“ smazána.`);
  wa.alert = alertBefore;
  eq('#542 a system message: no isolate controls, the name embedded between marks', told, ['Položka „\u200E\u202Bשלום\u202C\u200E“ smazána.']);
  w.confirm = () => {
    throw new Error('dialog selhal');
  };
  eq('#219 the dialog failing: not confirmed', (await confirmOpenSize('velky.json', LOCAL_OPEN_MAX + 1).then(() => null, (e) => e)) instanceof LargeFileDeclined, true);
  // The browser's file picker: the size checked before the file is read
  let reads = 0;
  const pick = async (size: number, ok: boolean) => {
    w.confirm = () => ok;
    const g = globalThis as unknown as { document?: unknown };
    const doc0 = g.document;
    // A file input that picks one file at once (no DOM here).
    g.document = {
      createElement: () => {
        let on: (() => void) | null = null;
        return {
          files: [{ name: 'obri.json', size, text: async () => (reads++, '{"blocks":[]}') }],
          addEventListener: (_: string, f: () => void) => void (on = f),
          click: () => on?.(),
        };
      },
    };
    try {
      return await openScript().then((f) => f?.content ?? null, (e) => e);
    } finally {
      g.document = doc0;
    }
  };
  reads = 0;
  const declined = await pick(LOCAL_OPEN_MAX + 1, false);
  eq('#219 picker: above 200 MB, declined -> LargeFileDeclined, never read', [declined instanceof LargeFileDeclined, reads], [true, 0]);
  eq('#219 picker: above 200 MB, confirmed -> read', [await pick(LOCAL_OPEN_MAX + 1, true), reads], ['{"blocks":[]}', 1]);
  eq('#219 picker: small -> read without asking', await pick(10, false), '{"blocks":[]}');
  w.confirm = confirm0;
}

// ---------------------------------------------------------------- the window's title (#851), a file saved through a dialog (#840)
{
  const io = (await import('../src/fileio')) as typeof import('../src/fileio');
  const wait = (ms = 5) => new Promise((r) => setTimeout(r, ms));
  const g = globalThis as unknown as { __TAURI_INTERNALS__?: unknown };
  let calls: { title: string; end(ok: boolean): void }[] = [];
  let shown = '';
  const order: string[] = [];
  let answer!: (path: string | null) => void;
  const fake = {
    metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main', windowLabel: 'main' } },
    invoke: (cmd: string, a: { value?: string }) => {
      if (cmd === 'plugin:window|set_title') return new Promise<void>((res, rej) => calls.push({ title: a.value!, end: (ok) => (ok ? ((shown = a.value!), res()) : rej(new Error('test'))) }));
      if (cmd === 'plugin:dialog|save') return new Promise((r) => (answer = r));
      if (cmd.startsWith('plugin:fs|')) return Promise.resolve(void order.push('written'));
      return Promise.reject(new Error(cmd));
    },
  };
  g.__TAURI_INTERNALS__ = fake;
  const page = globalThis as unknown as { document?: unknown };
  const doc0 = page.document;
  page.document = { title: '' };
  (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = fake;
  /** Every call there is answered, the newest first (as Windows may do it). */
  const settle = async (ok = true) => {
    for (await wait(); calls.length; await wait()) for (const c of calls.splice(0).reverse()) c.end(ok);
  };
  for (const t of ['Ukázka', 'Film', '• Film']) void io.setWindowTitle(t);
  await wait();
  const atOnce = calls.length;
  const first = calls[0]?.title;
  const all: string[] = [];
  for (; calls.length; await wait()) for (const c of calls.splice(0).reverse()) (all.push(c.title), c.end(true));
  eq('#851 titles asked for at once: one call at a time, the last one stays, the ones between are left out', [atOnce, first, all, shown], [1, 'Ukázka', ['Ukázka', '• Film'], '• Film']);
  void io.setWindowTitle('• Film');
  await wait();
  eq('#851 the same title: not written again', calls.length, 0);
  // A call that fails: the next one goes on, the same title is tried again
  void io.setWindowTitle('Spadne');
  await wait();
  void io.setWindowTitle('Další');
  calls.shift()?.end(false);
  await settle();
  const after = shown;
  void io.setWindowTitle('Potíž');
  await settle(false);
  void io.setWindowTitle('Potíž');
  await settle();
  eq('#851 a call that fails: the last title asked for stays all the same', [after, shown], ['Další', 'Potíž']);

  io.holdSaves?.(async (run) => {
    order.push('waits');
    try {
      return await run();
    } finally {
      order.push('over');
    }
  });
  for (const content of ['text', new Blob(['x'])]) {
    for (const path of ['D:/v.txt', null]) {
      order.length = 0;
      const saving = io.saveFile('v.txt', content);
      await wait();
      const over = [...order];
      answer(path);
      eq(`#840 ${typeof content === 'string' ? 'a text' : 'a binary'} file ${path ? 'saved' : 'cancelled'}: the window waits from the dialog until it is there`, [over, await saving, order], [['waits'], !!path, path ? ['waits', 'written', 'over'] : ['waits', 'over']]);
    }
  }
  io.holdSaves?.((run) => run());
  page.document = doc0;
  delete g.__TAURI_INTERNALS__;
  delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
