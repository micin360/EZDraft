// #94: size limits of inserted images – a file over 25 MB refused, the downscaled image fitted under
// 1 MB (lower JPEG quality, then smaller), a transparent one stays PNG; null when nothing fits.
import { dataUrlBytes, fitImage, fitRefusal, inputRefusal, MAX_IMAGE_BYTES, MAX_INPUT_BYTES } from '../src/imagefit';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

/** A data: URL holding `n` bytes. */
const url = (type: string, n: number) => `data:${type};base64,` + Buffer.alloc(n, 7).toString('base64');
eq('dataUrlBytes: the decoded size (with and without padding)', [dataUrlBytes(url('image/png', 10)), dataUrlBytes(url('image/png', 11)), dataUrlBytes(url('image/png', 12)), dataUrlBytes('data:image/png;base64,')], [10, 11, 12, 0]);

/** A fake encoder: bytes = full × scale² (× quality factor for JPEG); records the calls. */
const fake = (full: number) => {
  const calls: string[] = [];
  const enc = async (scale: number, type: 'image/png' | 'image/jpeg', q?: number) => {
    calls.push(`${type.slice(6)}@${scale.toFixed(3)}${q === undefined ? '' : `/${q}`}`);
    return url(type, Math.round(full * scale * scale * (q === undefined ? 1 : q / 0.85)));
  };
  return { enc, calls };
};
{
  const f = fake(200_000);
  const r = await fitImage(f.enc, false);
  eq('#94: a small photo – JPEG 0.85 as before, one try', [r?.startsWith('data:image/jpeg'), f.calls], [true, ['jpeg@1.000/0.85']]);
}
{
  const f = fake(1_200_000);
  const r = await fitImage(f.enc, false);
  eq('#94: a photo just over 1 MB – lower quality, same size', [dataUrlBytes(r!) <= MAX_IMAGE_BYTES, f.calls], [true, ['jpeg@1.000/0.85', 'jpeg@1.000/0.7']]);
}
{
  const f = fake(3_000_000);
  const r = await fitImage(f.enc, true);
  eq('#94: a large transparent PNG – stays PNG, made smaller until it fits', [r?.startsWith('data:image/png'), dataUrlBytes(r!) <= MAX_IMAGE_BYTES, f.calls], [true, true, ['png@1.000', 'png@0.750', 'png@0.563']]);
}
{
  // (A small limit: the fake builds real strings.)
  const f = fake(1_000_000);
  const r = await fitImage(f.enc, false, 1000);
  eq('#94: nothing fits even at the smallest -> null after 8 tries (2 qualities + 6 sizes)', [r, f.calls.length, f.calls[f.calls.length - 1]], [null, 8, 'jpeg@0.178/0.7']);
}
{
  const f = fake(MAX_IMAGE_BYTES);
  eq('#94: exactly at the limit fits', [!!(await fitImage(f.enc, true)), f.calls.length], [true, 1]);
}
eq('#94 G4: just over 25 MB never reads as 25 MB', inputRefusal('a.png', MAX_INPUT_BYTES + 1), 'Obrázek „a.png“ je příliš velký (25,1 MB). Vložit jde obrázek do 25 MB.');
eq('#94: a file up to 25 MB is accepted, over it refused with its name and size', [inputRefusal('a.png', MAX_INPUT_BYTES), inputRefusal('velká fotka.jpg', 30 * 1024 * 1024)], [null, 'Obrázek „velká fotka.jpg“ je příliš velký (30 MB). Vložit jde obrázek do 25 MB.']);
eq('#94: the message when it does not fit', fitRefusal('x.png'), 'Obrázek „x.png“ se nepodařilo zmenšit pod 1 MB.');

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
