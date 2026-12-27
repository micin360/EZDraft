// The merge of formatting as it was before #756 (src/textmarks.ts at 5a2f6af9), kept only for the tests: the faster one
// must give the same result (mergetext-test.ts). Not to be changed.
import { fromRuns, STYLE_KINDS, tidy, toRuns, type FootNote, type Format, type Run, type Span } from '../src/textmarks';

const sameNote = (a: FootNote | undefined, b: FootNote | undefined) => (a?.id ?? '') === (b?.id ?? '') && (a?.text ?? '') === (b?.text ?? '');

export function mergeSpans(base: readonly Span[], local: readonly Span[], remote: readonly Span[], text: string): Span[] {
  const each = (spans: readonly Span[]): Format[] => {
    const out: Format[] = [];
    for (const r of toRuns(text, tidy(spans, text.length))) for (let i = 0; i < r.t.length; i++) out.push(r.f);
    return out;
  };
  const b = each(base);
  const l = each(local);
  const r = each(remote);
  const runs: Run[] = [];
  for (let i = 0; i < text.length; i++) {
    const f: Format = {};
    for (const k of STYLE_KINDS) if (!!l[i][k] !== !!b[i][k] ? l[i][k] : r[i][k]) f[k] = true;
    const h = (l[i].highlight ?? '') !== (b[i].highlight ?? '') ? l[i].highlight : r[i].highlight;
    if (h) f.highlight = h;
    // A footnote (#359): the side that added, removed or edited it wins (both: the local one).
    const n = !sameNote(l[i].fn, b[i].fn) ? l[i].fn : r[i].fn;
    if (n) f.fn = n;
    runs.push({ t: text[i], f });
  }
  return fromRuns(runs);
}
