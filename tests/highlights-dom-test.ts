// Marks over the script's text (#773): their rules hold only for the paragraphs with a mark in them, so each such
// paragraph – and no other – has the class, whichever of the marks it is and as long as any of them is there.
import './dom-setup';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const g = globalThis as unknown as Record<string, unknown>;
class FakeHighlight {
  priority = 0;
  ranges: Range[];
  constructor(...ranges: Range[]) {
    this.ranges = ranges;
  }
}
const drawn = new Map<string, FakeHighlight>();
g.Highlight = FakeHighlight;
(g.CSS as { highlights?: unknown } | undefined) ??= {};
(g.CSS as { highlights: unknown }).highlights = drawn;
const { canHighlight, dropHighlight, setHighlight, HL_IN } = await import('../src/highlights');

const root = document.body.appendChild(document.createElement('div'));
root.innerHTML = '<div class="el" id="a">Jedna</div><div class="el" id="b">Dva <b><i>tučně</i></b></div><div class="el" id="c"></div>';
const at = (id: string) => document.getElementById(id)!;
const over = (node: Node) => {
  const r = document.createRange();
  r.selectNodeContents(node);
  return r;
};
const marked = () => [...document.querySelectorAll('.has-hl')].map((e) => e.id);

eq('the browser can', canHighlight(), true);
setHighlight('spell', [over(at('a').firstChild!)]);
eq('a mark in a paragraph', marked(), ['a']);
setHighlight('cite', [over(at('a').firstChild!), over(at('b').querySelector('i')!.firstChild!)], 5);
eq('… another one over it and in formatted text: the paragraph, not the inner element', marked(), ['a', 'b']);
eq('… drawn with its priority', [drawn.get('cite')!.ranges.length, drawn.get('cite')!.priority, drawn.get('spell')!.priority], [2, 5, 0]);
eq('… the rule reaches the text in it', [at('b').matches(HL_IN), at('b').querySelector('i')!.matches(HL_IN), at('c').matches(HL_IN)], [true, true, false]);
setHighlight('spell', [over(at('b').firstChild!)]);
eq('moved elsewhere: the other mark is still there', marked(), ['a', 'b']);
dropHighlight('cite');
eq('one gone: only the paragraphs of the rest', [marked(), drawn.has('cite')], [['b'], false]);
setHighlight('spell', []);
eq('none left, the mark itself stays registered (its order among the others)', [marked(), drawn.get('spell')!.ranges.length], [[], 0]);
setHighlight('find-all', [over(at('c'))]);
eq('an empty paragraph', marked(), ['c']);
at('c').remove();
dropHighlight('find-all');
dropHighlight('find-all');
eq('its paragraph gone meanwhile', marked(), []);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
