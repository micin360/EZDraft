// #192 (D-131): a Drive project above 200 MB is refused for good ('drive-large' – changes wait on the
// device, never sent in a loop); its owner is told once from about 80 % (160 MB), before Drive refuses it.
import './offline-setup';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { DriveTooLarge, DRIVE_NEAR_MAX, DRIVE_READ_MAX, DriveError, driveLasting, utf8Bytes } = await import('../src/cloud/drive');
const { driveRefusal, DriveRefusedWrite, noteSaveSize } = await import('../src/store');
const warnNearCap = (id: string, c: string) => noteSaveSize(id, c).told;

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const told: string[] = [];
(globalThis as unknown as { alert: (m: string) => void }).alert = (m) => void told.push(m);
const tick = () => new Promise((r) => setTimeout(r, 0));

{
  const r = driveRefusal(new DriveTooLarge(true));
  eq('refusal: too large -> DriveRefusedWrite "drive-large", retried after half an hour, not every minute', [
    r instanceof DriveRefusedWrite, r?.code, (r as InstanceType<typeof DriveRefusedWrite>).why,
  ], [true, 'drive-large', 'large']);
  eq('refusal: says the changes wait on the device and the way out (Uložit jako), no Drive code', [
    r!.message.includes('zůstávají uložené v tomto zařízení'), r!.message.includes('Uložit jako'), r!.message.includes('kód Google Disku'),
  ], [true, true, false]);
  eq('refusal: a download too large is the same lasting refusal', driveRefusal(new DriveTooLarge())?.code, 'drive-large');
  eq('refusal: other Drive errors keep their code', driveRefusal(new DriveError('x', 403, 'insufficientFilePermissions'))?.message.includes('(kód Google Disku: insufficientFilePermissions)'), true);
  eq('refusal: a passing failure is not lasting', driveRefusal(new DriveError('x', 500)), null);
  eq('refusal: a server\'s reason that reads as the app\'s own never passes for "too large"', [driveLasting(new DriveError('x', 400, 'aidraftTooLarge')), driveLasting(new DriveError('x', 0, 'aidraftTooLarge'))], ['invalid', null]);
}

{
  eq('utf8Bytes: ASCII, Czech, symbols, emoji (surrogate pair), lone surrogate', [
    utf8Bytes('abc'), utf8Bytes('žluť'), utf8Bytes('€'), utf8Bytes('😀'), utf8Bytes('\ud83d'), utf8Bytes(''),
  ], [3, 6, 3, 4, 3, 0]);
  const s = 'Příliš žluťoučký kůň 😀 €';
  eq('utf8Bytes: same as TextEncoder', utf8Bytes(s), new TextEncoder().encode(s).length);
  eq('near the cap: 160 MB of 200 MB (80 %)', [DRIVE_NEAR_MAX, DRIVE_READ_MAX], [160 * 1024 * 1024, 200 * 1024 * 1024]);
}

{
  // The large contents are slices of one ASCII string (no copies) and two strings of wider characters: the suite
  // held about 1 GB of strings before, and twice did not end on a runner after all its checks had passed.
  const big = 'x'.repeat(DRIVE_READ_MAX + 1);
  big.charCodeAt(0); // flat once, so every slice shares it
  // Small: nothing said.
  eq('near cap: a small project -> not told', [warnNearCap('f1', '{"a":1}'), told.length], [false, 0]);
  const near = big.slice(0, DRIVE_NEAR_MAX);
  eq('near cap: exactly 160 MB -> told once, with its size and the ways out', warnNearCap('f1', near), true);
  await tick();
  eq('near cap: the message', [told.length, told[0]?.includes('160 MB'), told[0]?.includes('200 MB'), told[0]?.includes('Uložit jako'), told[0]?.includes('obrázky')], [1, true, true, true, true]);
  eq('near cap: saved again near the cap -> not told again', warnNearCap('f1', big.slice(0, DRIVE_NEAR_MAX + 1)), false);
  eq('near cap: another project -> told for it', warnNearCap('f2', near), true);
  eq('near cap: just under 160 MB -> not told (and forgotten)', warnNearCap('f1', near.slice(1)), false);
  eq('near cap: back above after falling below -> told again', warnNearCap('f1', near), true);
  // Counted in bytes: fewer characters than 160 MB, more bytes.
  const czech = 'ž'.repeat(DRIVE_NEAR_MAX / 2);
  eq('near cap: measured in UTF-8 bytes', [czech.length < DRIVE_NEAR_MAX, warnNearCap('f3', czech)], [true, true]);
  // Above the cap: the refusal says it, not this.
  eq('near cap: above 200 MB -> not told here (the refusal says it)', warnNearCap('f4', big), false);
  await tick();
  eq('near cap: messages shown', told.length, 4);
  // Sent again at once only when this device's own save was above the cap and is not now – a small
  // project whose file on Drive is too large is not asked about at every save.
  const over = big;
  eq('small again: never above -> no', noteSaveSize('g1', '{"a":1}').smallAgain, false);
  eq('small again: above -> no; then small -> yes, once', [noteSaveSize('g1', over).smallAgain, noteSaveSize('g1', '{"a":1}').smallAgain, noteSaveSize('g1', '{"a":2}').smallAgain], [false, true, false]);
  eq('small again: exactly 200 MB counts as small (sent)', [noteSaveSize('g2', over).smallAgain, noteSaveSize('g2', over.slice(1)).smallAgain], [false, true]);
  // Three bytes a unit: the shortcut "length × 3" is never too eager or too lax.
  const euro = '€'.repeat(Math.ceil(DRIVE_NEAR_MAX / 3));
  eq('near cap: 3-byte characters at a third of the length -> told', [euro.length * 3 >= DRIVE_NEAR_MAX, warnNearCap('g3', euro)], [true, true]);
  eq('near cap: 3-byte characters just under -> not told', warnNearCap('g4', euro.slice(0, Math.floor(DRIVE_NEAR_MAX / 3) - 1)), false);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
