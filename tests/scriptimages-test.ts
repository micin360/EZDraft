// Image paragraphs in the script (#359, D-177): the reference and the pictures of a project (validation),
// the box a picture takes (width share, proportions, the tallest), the pagination (never broken across pages),
// the limits, the pictures kept with a script (and the session's copy), Zpět / Znovu next to a collaborator
// (undorebase), merges of two versions and the exports (Fountain, FDX), words and the format check.
import { cleanBlockImage, cleanScriptImages, imageBox, imageFromKey, imageKey, keptImages, limitRefusal, MAX_IMAGE_IN, MAX_SCRIPT_IMAGES, MISSING_IMAGE_LINES, rememberedImage, rememberImage, usedAddresses, type BlockImage } from '../src/scriptimages';
import { imageAddress } from '../src/cloud/doclayout';
import { blockLines, paginateLines } from '../src/paginate';
import { emptyMeta, newProject, normalizeProject, type Block, type Project } from '../src/types';
import { rebaseStep } from '../src/undorebase';
import { merge3, sameShared } from '../src/local/merge';
import { toFountain } from '../src/fountain';
import { fdxLeftOut, toFdx } from '../src/fdx';
import { scriptWords } from '../src/scenes';
import { checkScript } from '../src/scriptcheck';
import { scriptText } from '../src/scripttext';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)?.slice(0, 400)}\n     exp ${JSON.stringify(b)?.slice(0, 400)}`}`);
};

let seed = 7;
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
/** A deterministic "picture" of n base64 characters. */
const pic = (n = 4000) => {
  let s = 'data:image/jpeg;base64,';
  for (let i = 0; i < n; i++) {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    s += B64[seed & 63];
  }
  return s;
};
const P1 = pic();
const P2 = pic();
const H1 = imageAddress(P1);
const H2 = imageAddress(P2);
const ref = (src: string, w = 1600, h = 900, size?: 25 | 50 | 75): BlockImage => ({ src, w, h, ...(size ? { size } : {}) });

// ---- validation
eq('a reference: address, whole pixels, a known width', cleanBlockImage({ src: H1, w: 1600, h: 900, size: 50 }), { src: H1, w: 1600, h: 900, size: 50 });
eq('… 100 % is no size (absent)', cleanBlockImage({ src: H1, w: 10, h: 10, size: 100 }), { src: H1, w: 10, h: 10 });
eq('… broken ones are none (another address scheme, zero or fractional pixels, a string)', [cleanBlockImage({ src: '2.ab', w: 1, h: 1 }), cleanBlockImage({ src: H1, w: 0, h: 1 }), cleanBlockImage({ src: H1, w: 1.5, h: 1 }), cleanBlockImage('x')], [undefined, undefined, undefined, undefined]);
eq('the pictures of a project: known addresses with images only', cleanScriptImages({ [H1]: P1, 'x': P2, [H2]: 'text' }), { [H1]: P1 });
eq('… none = absent', cleanScriptImages({}), undefined);
eq('a reference as one key and back', imageFromKey(imageKey(ref(H1, 3, 4, 75))), ref(H1, 3, 4, 75));
eq('… none = an empty key', [imageKey(undefined), imageFromKey('')], ['', undefined]);

// ---- the box on the page
eq('landscape at full width: 6" wide, 3.375" = 21 lines (whole lines up)', imageBox(ref(H1, 1600, 900)), { width: 6, lines: 21 });
eq('… at 50 %: 3" wide, 11 lines', imageBox(ref(H1, 1600, 900, 50)), { width: 3, lines: 11 });
eq('… at 25 %: 1.5" wide, 6 lines', imageBox(ref(H1, 1600, 900, 25)), { width: 1.5, lines: 6 });
eq(`a tall picture never taller than ${MAX_IMAGE_IN}" (45 lines): narrower instead, its proportions kept`, imageBox(ref(H1, 1000, 3000)), { width: 2.5, lines: 45 });
eq('a square at full width: 6" × 6" = 36 lines', imageBox(ref(H1, 500, 500)), { width: 6, lines: 36 });
eq('an unknown picture: a placeholder of 3 lines', imageBox(undefined), { width: 6, lines: MISSING_IMAGE_LINES });

// ---- pagination
const blk = (id: string, type: Block['type'], text: string, img?: BlockImage): Block => ({ id, type, text, ...(img ? { img } : {}) });
eq('an image paragraph: its box and its caption (an empty one keeps its line)', [blockLines(blk('i', 'image', '', ref(H1))), blockLines(blk('i', 'image', 'Mapa okolí', ref(H1)))], [22, 22]);
{
  // 40 lines of action, then a picture of 21 + 1 lines: it doesn't fit on the 54 lines left – whole on page 2.
  const blocks = [blk('a', 'action', Array.from({ length: 39 }, () => 'x'.repeat(60)).join(' ')), blk('i', 'image', 'Popisek', ref(H1)), blk('b', 'action', 'Dál.')];
  const p = paginateLines(blocks, 54);
  eq('a picture that does not fit moves whole to the next page (never split)', [p.blockPage, p.splits.has(1)], [[1, 2, 2], false]);
}

// ---- normalizeProject
{
  const p = normalizeProject({
    format: 'aidraft',
    version: 1,
    blocks: [
      { id: 'i1', type: 'image', text: 'Mapa', img: ref(H1, 1600, 900, 50) },
      { id: 'i2', type: 'image', text: '', img: { src: 'junk' } },
      { id: 'a', type: 'action', text: 'Text', img: ref(H1) },
    ],
    scriptImages: { [H1]: P1, bad: P2 },
  });
  eq('a file: image paragraphs kept, a broken reference leaves a placeholder (never a lost paragraph)', p.blocks.map((b) => [b.id, b.type, b.text, !!b.img]), [['i1', 'image', 'Mapa', true], ['i2', 'image', '', false], ['a', 'action', 'Text', false]]);
  eq('… the pictures map validated', Object.keys(p.scriptImages ?? {}), [H1]);
  eq('an older file (no pictures): no section', normalizeProject({ blocks: [{ id: 'a', type: 'action', text: 'x' }] }).scriptImages, undefined);
}

// ---- kept pictures and the session's copy
{
  const blocks = [blk('i1', 'image', '', ref(H1)), blk('i2', 'image', '', ref(H1)), blk('a', 'action', 'x')];
  eq('used addresses: each once', usedAddresses(blocks), [H1]);
  eq('kept: only the pictures shown (a removed one is not saved)', Object.keys(keptImages(blocks, { [H1]: P1, [H2]: P2 }) ?? {}), [H1]);
  eq('… none shown = no section', keptImages([blk('a', 'action', 'x')], { [H1]: P1 }), undefined);
  // Zpět brought back a paragraph whose picture the project no longer holds: the session's copy has it.
  rememberImage(H2, P2);
  eq('… a picture missing in the map comes from the session’s copy', keptImages([blk('i', 'image', '', ref(H2))], {}), { [H2]: P2 });
  eq('… nowhere = left out (the paragraph keeps its reference)', keptImages([blk('i', 'image', '', ref(imageAddress(pic(10))))], {}), undefined);
  const P3 = pic(50);
  const H3 = imageAddress(P3);
  eq('a picture of the map is remembered when kept', [rememberedImage(H3) === undefined, keptImages([blk('k', 'image', '', ref(H3))], { [H3]: P3 }) !== undefined, rememberedImage(H3) === P3], [true, true, true]);
}

// ---- limits
{
  const many = Array.from({ length: MAX_SCRIPT_IMAGES }, (_, i) => pic(40 + i));
  const blocks = many.map((d, i) => blk(`i${i}`, 'image', '', ref(imageAddress(d))));
  const map = Object.fromEntries(many.map((d) => [imageAddress(d), d]));
  eq(`${MAX_SCRIPT_IMAGES} pictures: one more is refused`, limitRefusal(blocks, map, [pic(30)]), `Do scénáře jde vložit nejvýš ${MAX_SCRIPT_IMAGES} různých obrázků.`);
  eq('… one the script already shows costs nothing again', limitRefusal(blocks, map, [many[3]]), null);
  // 64 MB together: the bytes of a picture are counted decoded (3 bytes per 4 base64 characters).
  const big = 'data:image/jpeg;base64,' + 'A'.repeat(22_369_624); // a little over 16 MiB decoded
  const four = [0, 1, 2, 3].map((k) => big + B64[k].repeat(4));
  eq('64 MB of pictures together at most', [limitRefusal([], {}, four.slice(0, 3)), limitRefusal([], {}, four)], [null, 'Obrázky ve scénáři smějí mít dohromady nejvýš 64 MB.']);
}

// ---- Zpět / Znovu next to a collaborator (D-140)
{
  const base = [blk('i', 'image', 'Mapa', ref(H1)), blk('a', 'action', 'Text')];
  const mine = [blk('i', 'image', 'Mapa', ref(H1, 1600, 900, 50)), blk('a', 'action', 'Text')];
  const theirs = [blk('i', 'image', 'Mapa', ref(H1)), blk('a', 'action', 'Text kolegy')];
  eq('undo of a width change onto a collaborator’s other edit: both stay', rebaseStep(mine, base, [mine[0], theirs[1]])?.map((b) => [b.text, imageKey(b.img)]), [['Mapa', imageKey(ref(H1))], ['Text kolegy', '']]);
  const replaced = [blk('i', 'image', 'Mapa', ref(H2)), blk('a', 'action', 'Text')];
  eq('… the picture replaced meanwhile by a collaborator: the step is skipped (never half)', rebaseStep(mine, base, replaced), null);
  eq('a removed image paragraph brought back with its picture', rebaseStep([base[1]], base, [base[1]])?.map((b) => imageKey(b.img)), [imageKey(ref(H1)), '']);
}

// ---- merges of two versions
function project(blocks: Block[], images?: Record<string, string>): Project {
  const p = newProject(blocks);
  if (images) p.scriptImages = images;
  return normalizeProject(JSON.parse(JSON.stringify(p)));
}
{
  const base = project([blk('s', 'scene', 'INT. DŮM - DEN'), blk('a', 'action', 'Text')]);
  const local = project([blk('s', 'scene', 'INT. DŮM - DEN'), blk('i', 'image', 'Mapa', ref(H1)), blk('a', 'action', 'Text')], { [H1]: P1 });
  const remote = project([blk('s', 'scene', 'INT. DŮM - DEN'), blk('a', 'action', 'Text kolegy')]);
  const m = merge3(base, local, remote).project;
  eq('merge: a picture added here and a text edited there – both, the picture with its data', [m.blocks.map((b) => [b.type, b.text]), Object.keys(m.scriptImages ?? {})], [[['scene', 'INT. DŮM - DEN'], ['image', 'Mapa'], ['action', 'Text kolegy']], [H1]]);
  const m2 = merge3(base, remote, local).project;
  eq('… the other way round: the picture from the remote version', [m2.blocks.find((b) => b.id === 'i')?.img?.src, Object.keys(m2.scriptImages ?? {})], [H1, [H1]]);
}
{
  const both = { [H1]: P1, [H2]: P2 };
  const base = project([blk('i', 'image', 'Mapa', ref(H1))], { [H1]: P1 });
  const local = project([blk('i', 'image', 'Mapa', ref(H1, 1600, 900, 50))], { [H1]: P1 });
  const remote = project([blk('i', 'image', 'Mapa – nová', ref(H1))], { [H1]: P1 });
  const m = merge3(base, local, remote).project;
  eq('merge: the width changed here, the caption there – both', [m.blocks[0].text, m.blocks[0].img?.size], ['Mapa – nová', 50]);
  const r2 = project([blk('i', 'image', 'Mapa', ref(H2))], both);
  const m2 = merge3(base, local, r2).project;
  eq('… the width changed here, the picture replaced there: both (G4 C1)', [m2.blocks[0].img?.src, m2.blocks[0].img?.size, Object.keys(m2.scriptImages ?? {})], [H2, 50, [H2]]);
  const P3 = pic();
  const H3 = imageAddress(P3);
  const l3 = project([blk('i', 'image', 'Mapa', ref(H3))], { [H3]: P3 });
  const m4 = merge3(base, l3, r2).project;
  eq('… both replaced it with different pictures: the local one, the other in a paragraph right under it – none lost', [m4.blocks.map((b) => [b.type, b.img?.src]), Object.keys(m4.scriptImages ?? {}).sort()], [[['image', H3], ['image', H2]], [H2, H3].sort()]);
  eq('… the same merged again gives the same', merge3(base, l3, r2).project.blocks.map((b) => b.id), m4.blocks.map((b) => b.id));
  const wide = project([blk('i', 'image', 'Mapa', ref(H1, 1600, 900, 75))], { [H1]: P1 });
  const m5 = merge3(base, r2, wide).project;
  eq('… replaced here, the width changed there: both', [m5.blocks[0].img?.src, m5.blocks[0].img?.size], [H2, 75]);
  const m3 = merge3(base, base, r2).project;
  eq('… only the other side replaced it: theirs, with its data', [m3.blocks[0].img?.src, Object.keys(m3.scriptImages ?? {})], [H2, [H2]]);
  eq('same shared content tells another picture apart', [sameShared(local, local), sameShared(local, remote), sameShared(base, local)], [true, false, false]);
}

{
  // Deleted on one side, its picture replaced on the other (G4 C2): no record can hold a picture – it stays.
  const base = project([blk('s', 'scene', 'INT. DŮM - DEN'), blk('i', 'image', 'Mapa', ref(H1)), blk('a', 'action', 'Text')], { [H1]: P1 });
  const local = project([blk('s', 'scene', 'INT. DŮM - DEN'), blk('a', 'action', 'Text')]);
  const remote = project([blk('s', 'scene', 'INT. DŮM - DEN'), blk('i', 'image', 'Mapa', ref(H2)), blk('a', 'action', 'Text')], { [H2]: P2 });
  const m = merge3(base, local, remote).project;
  eq('merge: deleted here, replaced there – the paragraph stays in its place with the new picture', [m.blocks.map((b) => b.id), m.blocks[1].img?.src, Object.keys(m.scriptImages ?? {})], [['s', 'i', 'a'], H2, [H2]]);
  const only = project([blk('s', 'scene', 'INT. DŮM - DEN'), blk('i', 'image', 'Mapa – nová', ref(H1)), blk('a', 'action', 'Text')], { [H1]: P1 });
  eq('… deleted here, only its caption edited there: stays deleted (D-063)', merge3(base, local, only).project.blocks.map((b) => b.id), ['s', 'a']);
}
{
  // The stash (D-173): an image paragraph moved there keeps its picture (in the file and in the kept data).
  const p = normalizeProject(JSON.parse(JSON.stringify({ ...newProject([blk('a', 'action', 'Text')]), scriptImages: { [H1]: P1 }, stash: { items: [{ id: 's1', title: '', at: 1, o: 0 }], paras: [{ id: 'i', s: 's1', type: 'image', text: 'Mapa', o: 0, img: ref(H1) }] } })));
  eq('stash: the image paragraph and its reference read back', [p.stash?.paras[0].type, p.stash?.paras[0].img?.src], ['image', H1]);
  eq('… its picture kept with the project', Object.keys(keptImages([...p.blocks, ...(p.stash?.paras ?? [])], p.scriptImages) ?? {}), [H1]);
  const edited = normalizeProject(JSON.parse(JSON.stringify({ ...p, blocks: [blk('a', 'action', 'Text kolegy')] })));
  eq('… and in a merge of two versions', Object.keys(merge3(p, p, edited).project.scriptImages ?? {}), [H1]);
  const P9 = pic();
  rememberImage(imageAddress(P9).replace(/.$/, (c) => (c === '0' ? '1' : '0')), P9);
  eq('the session never keeps a picture under an address its content does not give', rememberedImage(imageAddress(P9).replace(/.$/, (c) => (c === '0' ? '1' : '0'))), undefined);
}

// ---- exports, words, the format check
{
  const blocks = [blk('s', 'scene', 'INT. DŮM - DEN'), blk('i', 'image', 'Mapa ]] okolí', ref(H1)), blk('j', 'image', '', ref(H2)), blk('a', 'action', 'Petr jde.')];
  const f = toFountain(newProject().meta, blocks);
  eq('Fountain: a note where each picture is, with its caption', f.includes('[[Obrázek: Mapa ] ] okolí]]') && f.includes('[[Obrázek]]'), true);
  const x = toFdx(newProject().meta, blocks);
  eq('FDX: a General line „[Obrázek: …]“', [/<Paragraph Type="General"[^>]*><Text>\[Obrázek: Mapa \]\] okolí\]<\/Text><\/Paragraph>/.test(x), x.includes('<Text>[Obrázek]</Text>')], [true, true]);
  eq('… and the export says the pictures are left out', /2 obrázky ve scénáři se do FDX nepřenášejí –/.test(fdxLeftOut(blocks) ?? ''), true);
  eq('no words of captions', scriptWords(blocks), 5);
  const p = project(blocks);
  const kinds = checkScript(p).findings.map((x) => x.kind);
  eq('the format check: an image paragraph with no caption is no empty element, a scene with a picture no empty scene', kinds.filter((k) => k === 'blank-line' || k === 'empty-scene'), []);
  const only = project([blk('s', 'scene', 'INT. DŮM - DEN'), blk('i', 'image', '', ref(H1))]);
  eq('… a scene of only a picture has content', checkScript(only).findings.map((x) => x.kind).filter((k) => k === 'empty-scene'), []);
}

{
  // Plain text (G4 E2): „[Obrázek]“ where the picture is, as many lines as it is tall, the caption centred under it.
  const blocks = [blk('a', 'action', 'Před.'), blk('i', 'image', 'Mapa', ref(H1, 1600, 900, 50)), blk('b', 'action', 'Po.')];
  const lines = scriptText({ meta: emptyMeta(), blocks, size: 'letter', labels: new Map() }, { titlePage: false, sceneNumbers: false, paginated: false, range: null }).split('\r\n');
  const at = lines.findIndex((l) => l.trim() === '[Obrázek]');
  const cap = lines.findIndex((l) => l.trim() === 'Mapa');
  eq('plain text: the picture said, centred, its height kept, the caption centred under it', [at > 0, lines[at].startsWith('  '), cap - at, lines[cap].startsWith('  ')], [true, true, imageBox(ref(H1, 1600, 900, 50)).lines, true]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
