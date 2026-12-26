// A build without the cloud (#668): every place that offers signing in, sharing or Google Drive says the same
// sentence, never an advice to sign in – the real CloudController, the settings and „Verze projektu“ in a DOM.
import { settle } from './dom-setup';
import 'fake-indexeddb/auto';

(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
for (const k of ['indexedDB', 'IDBKeyRange']) (globalThis as unknown as Record<string, unknown>)[k] ??= (window as unknown as Record<string, unknown>)[k];
const proto = (globalThis as unknown as { HTMLDialogElement: { prototype: HTMLDialogElement } }).HTMLDialogElement.prototype;
if (typeof proto.showModal !== 'function') proto.showModal = function (this: HTMLDialogElement) { this.setAttribute('open', ''); };
const { CloudController } = await import('../src/cloud/controller');
const { firebase } = await import('../src/cloud/firebase');
const { NO_CLOUD } = await import('../src/cloud/nocloud');
const { getSetting } = await import('../src/settings');
const { openSettings, settingsWithoutCloud } = await import('../src/settingsview');
const { VersionsDialog } = await import('../src/versionsview');
const { newProject } = await import('../src/types');
const { WorkApp } = await import('../src/workapp');
const { NotifyView } = await import('../src/notifyview');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
/** What must never be said here. */
const WRONG = /přihlaste|\.env|firebase|readme|nakonfig/i;

localStorage.clear();
document.body.innerHTML = '<div id="account"></div><div id="presence"></div><div id="cloud-status"></div><div id="paper"></div>';
const p = newProject();
const editor = new Proxy({ getBlocks: () => p.blocks, selectionInfo: () => null } as Record<string, unknown>, { get: (o, k) => (k in o ? o[k as string] : () => undefined) });
const host = { editor, paperWrap: document.getElementById('paper'), project: () => p, stateChanged() {}, setReadOnly() {}, openHub() {}, locKey: () => null };
const cloud = new CloudController(host as unknown as ConstructorParameters<typeof CloudController>[0]);
const dlg = document.querySelector<HTMLDialogElement>('dialog.cloud-dialog')!;
/** What the dialog says after `act` (closed before it). */
const said = async (act: () => unknown): Promise<[boolean, string]> => {
  dlg.close();
  dlg.replaceChildren();
  await act();
  await settle();
  return [dlg.open, dlg.querySelector('p')?.textContent ?? ''];
};

eq('the sentence never sends to a sign-in', WRONG.test(NO_CLOUD), false);
const button = document.querySelector<HTMLButtonElement>('#account button')!;
eq('the bar’s „☁ Cloud“: its title and the dialog', [button.textContent, button.title, await said(() => button.click())], ['☁ Cloud', NO_CLOUD, [true, NO_CLOUD]]);
const texts = (a: string) => (dlg.getAttribute(a) ?? '').split(' ').map((id) => document.getElementById(id)?.textContent ?? null);
eq('#694 a message: named by its heading, its text read with it', [texts('aria-labelledby'), texts('aria-describedby')], [['Verze bez cloudu'], [NO_CLOUD]]);
eq('… nothing for developers in it', WRONG.test(dlg.textContent ?? ''), false);
const items = cloud.shareMenuItems();
eq('the menu’s sharing items can be chosen', items.map((i) => [i.label, !!i.disabled]), [['Sdílet s kolegy…', false], ['Otevřít sdílený odkaz…', false]]);
for (const i of items) eq(`„${i.label}“ says why`, await said(() => i.action!()), [true, NO_CLOUD]);
eq('signing in, wherever it is asked for', await said(() => cloud.signInInteractive()), [true, NO_CLOUD]);
eq('a shared project’s link', await said(async () => void (await cloud.openCloud('pid1'))), [true, NO_CLOUD]);
eq('no account items in the command palette', [...cloud.accountMenuItems(), ...cloud.signOutItems()].length, 0);
eq('Firebase asked for anyway: the same', await firebase().then(() => '', (e: Error) => e.message), NO_CLOUD);
dlg.close();

// The records of an account signed in here before stay its own: nothing is decided for it
localStorage.setItem('aidraft.cloud.signedIn', '1');
await cloud.init();
eq('signed in here before: whose the earlier data is stays open', localStorage.getItem('aidraft.cloud.legacyUid'), null);
localStorage.removeItem('aidraft.cloud.signedIn');
await cloud.init();
eq('nobody ever: decided as before', localStorage.getItem('aidraft.cloud.legacyUid'), '');

// Settings: Drive versions can't be set, what is stored stays
settingsWithoutCloud();
const before = getSetting('driveVersions');
openSettings();
const box = document.querySelector<HTMLInputElement>('input[name="driveVersions"]')!;
eq('settings: Drive versions unavailable, says why', [box.disabled, box.checked, document.getElementById('set-drive-versions-hint')!.textContent, getSetting('driveVersions')], [true, true, NO_CLOUD, before]);

// „Verze projektu“: nothing about Drive
const note = async (noCloud: boolean) => {
  const v = new VersionsDialog({ noCloud, proj: () => 'mem:x', list: async () => [], blocks: () => [], title: () => '', driveApplies: () => false, copies: async () => new Map(), online: () => true } as unknown as ConstructorParameters<typeof VersionsDialog>[0]);
  await v.open();
  await settle();
  const all = document.querySelectorAll('.ver-note');
  return /Disk/.test(all[all.length - 1].textContent ?? '');
};
eq('versions: Google Drive only where there is one', [await note(true), await note(false)], [false, true]);

// Tasks of a shared project whose shared state can't be shown here; the notifications' button
{
  const locked = (noCloud: boolean) => WorkApp.prototype.locked.call({ host: { noCloud, readOnly: () => null, project: () => ({ share: { pid: 'x' } }) } } as unknown as InstanceType<typeof WorkApp>) ?? '';
  eq('tasks of a shared project: the sentence instead of signing in', [locked(true).endsWith(NO_CLOUD), locked(true).includes('a přihlášení)'), locked(false).endsWith('(připojení k internetu a přihlášení).')], [true, false, true]);
  const title = (noCloud: boolean) => {
    const v = new NotifyView({ noCloud, list: () => [], unread: () => false, mute: () => 'all', setMute() {}, readAll: () => null, open() {}, progress() {} });
    document.body.append(v.el);
    (v as unknown as { render(): void }).render();
    return [...v.el.querySelectorAll('button')].map((b) => b.title).join();
  };
  eq('notifications: no word of signing in', [/přihlášení/.test(title(true)), /přihlášení/.test(title(false))], [false, true]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
