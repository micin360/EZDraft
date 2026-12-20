// Device preferences (D-067): defaults, validation, the exact stored key and format, storage failing,
// subscribers, another tab's change; the author's name keeps its key and format.
import './offline-setup';
import { getSetting, onSetting, setSetting, storageChanged } from '../src/settings';
import { getAuthor, setAuthor } from '../src/identity';
import { selectOnLeave } from '../src/canvas';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

{
  eq('missing key -> default „Zeptat se“', getSetting('canvasSelectLeave'), 'ask');
  eq('stored exactly under its own key, as plain text', [setSetting('canvasSelectLeave', 'off'), localStorage.getItem('aidraft.canvas.selectLeave'), getSetting('canvasSelectLeave')], [true, 'off', 'off']);
  for (const bad of ['xyz', '', 'OFF']) {
    localStorage.setItem('aidraft.canvas.selectLeave', bad);
    storageChanged('aidraft.canvas.selectLeave');
    eq(`an invalid stored value (${JSON.stringify(bad)}) -> default`, getSetting('canvasSelectLeave'), 'ask');
  }
}
{
  // Subscribers: called on a change only, not after unsubscribing
  const seen: string[] = [];
  const off = onSetting('canvasSelectLeave', (v) => void seen.push(v));
  setSetting('canvasSelectLeave', 'keep');
  setSetting('canvasSelectLeave', 'keep');
  off();
  setSetting('canvasSelectLeave', 'ask');
  eq('subscriber: once per real change, nothing after unsubscribing', seen, ['keep']);
  // Another tab changed it (storage event)
  const seen2: string[] = [];
  onSetting('canvasSelectLeave', (v) => void seen2.push(v));
  localStorage.setItem('aidraft.canvas.selectLeave', 'off');
  storageChanged('aidraft.some-other-key');
  eq('another key changed elsewhere -> nothing', [getSetting('canvasSelectLeave'), seen2], ['ask', []]);
  storageChanged('aidraft.canvas.selectLeave');
  eq('this key changed elsewhere -> the new value, told', [getSetting('canvasSelectLeave'), seen2], ['off', ['off']]);
  localStorage.removeItem('aidraft.canvas.selectLeave');
  storageChanged(null);
  eq('storage cleared elsewhere -> default again', getSetting('canvasSelectLeave'), 'ask');
}
{
  // Storage failing (private mode / full): the default when reading; a change applies until closing
  const ls = globalThis.localStorage;
  const broken = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('full'); }, removeItem: () => undefined };
  (globalThis as { localStorage: unknown }).localStorage = broken;
  storageChanged(null);
  eq('storage unreadable -> default', getSetting('canvasSelectLeave'), 'ask');
  eq('storage not writable -> false, but it applies now', [setSetting('canvasSelectLeave', 'keep'), getSetting('canvasSelectLeave')], [false, 'keep']);
  eq('the author\'s name not writable -> setAuthor says so', setAuthor('Eva'), false);
  (globalThis as { localStorage: unknown }).localStorage = ls;
  storageChanged(null);
}
{
  // The author's name: the same key and format as before (older versions read it)
  localStorage.setItem('aidraft.author', 'Petr');
  storageChanged('aidraft.author');
  eq('a name written by an older version is read', getAuthor(), 'Petr');
  setAuthor('  Jana Nováková  ');
  eq('setAuthor: trimmed, stored under aidraft.author as plain text', [getAuthor(), localStorage.getItem('aidraft.author')], ['Jana Nováková', 'Jana Nováková']);
  setAuthor('');
  eq('an empty name = no name', [getAuthor(), localStorage.getItem('aidraft.author')], ['', '']);
}
{
  // Leaving the canvas with „Vybrat“ (D-067)
  const base = { on: true, shown: true, asked: false, policy: 'ask' as const, reason: 'view' as const };
  eq('Vybrat off -> nothing', selectOnLeave({ ...base, on: false }), 'none');
  eq('the canvas wasn\'t shown (hide called again) -> nothing', selectOnLeave({ ...base, shown: false }), 'none');
  eq('„Zeptat se“ -> ask (another view / another Beat Board view)', [selectOnLeave(base), selectOnLeave({ ...base, reason: 'mode' })], ['ask', 'ask']);
  eq('asked already since it was turned on -> not again', selectOnLeave({ ...base, asked: true }), 'none');
  eq('„Vždy vypnout“ -> off', selectOnLeave({ ...base, policy: 'off' }), 'off');
  eq('„Nechat zapnuté“ -> nothing', selectOnLeave({ ...base, policy: 'keep' }), 'none');
  eq('another project after the canvas was left with it on -> off (never carried over)', selectOnLeave({ ...base, shown: false, reason: 'project', policy: 'keep' }), 'off');
    eq('another project -> off without a question (any setting)', [selectOnLeave({ ...base, reason: 'project' }), selectOnLeave({ ...base, reason: 'project', policy: 'keep' })], ['off', 'off']);
}

{
  // D-068: the inspector sheet's settings
  eq('sheet setting: default „remember“, last height default low', [getSetting('inspectorSheet'), getSetting('inspectorSheetLast')], ['remember', 'low']);
  setSetting('inspectorSheetLast', 'mid');
  setSetting('inspectorSheet', 'low');
  eq('sheet setting: stored under their own keys', [localStorage.getItem('aidraft.board.sheet'), localStorage.getItem('aidraft.board.sheetLast')], ['low', 'mid']);
  localStorage.setItem('aidraft.board.sheetLast', 'high');
  storageChanged('aidraft.board.sheetLast');
  eq('sheet setting: 85 % is never a remembered height (invalid -> default)', getSetting('inspectorSheetLast'), 'low');
}

{
  // D-088: the scene panel per workspace, on the device only
  eq('scene panel: open by default in each workspace', [getSetting('scenePanelEditor'), getSetting('scenePanelBoard'), getSetting('scenePanelBeats')], ['open', 'open', 'open']);
  setSetting('scenePanelBoard', 'closed');
  eq('scene panel: each workspace under its own key', [localStorage.getItem('aidraft.scenePanel.board'), localStorage.getItem('aidraft.scenePanel.editor'), getSetting('scenePanelEditor')], ['closed', null, 'open']);
  localStorage.setItem('aidraft.scenePanel.beats', 'maybe');
  storageChanged('aidraft.scenePanel.beats');
  eq('scene panel: an invalid value -> open', getSetting('scenePanelBeats'), 'open');
  for (const k of ['board', 'beats']) localStorage.removeItem(`aidraft.scenePanel.${k}`);
}

{
  // #162: the timeline layer, on the device only
  eq('timeline layer: none by default', getSetting('timelineLayer'), 'none');
  setSetting('timelineLayer', 'density');
  eq('timeline layer: stored', localStorage.getItem('aidraft.timeline.layer'), 'density');
  setSetting('timelineLayer', 'value');
  eq('timeline layer: the story value (#258) stored and read back', [localStorage.getItem('aidraft.timeline.layer'), getSetting('timelineLayer')], ['value', 'value']);
  localStorage.setItem('aidraft.timeline.layer', 'heat');
  storageChanged('aidraft.timeline.layer');
  eq('timeline layer: an invalid value -> none', getSetting('timelineLayer'), 'none');
  localStorage.removeItem('aidraft.timeline.layer');
  storageChanged('aidraft.timeline.layer');
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
