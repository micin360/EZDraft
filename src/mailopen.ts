/**
 * Opens the user's mail program with a prepared e-mail – nothing is sent by the app (D-184, D-191). On the
 * desktop the app's own command builds and opens the mailto: link (it checks the recipient and encodes every
 * part; the page has no general mailto: permission – D-184 G4), elsewhere a link.
 */
import { isTauri } from './fileio';
import { mailtoOf, type MailParts } from './crashlog';

export async function openMail(m: MailParts): Promise<void> {
  if (isTauri()) {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('open_mail', { to: m.to, subject: m.subject, body: m.body });
    return;
  }
  const a = document.createElement('a');
  a.href = mailtoOf(m);
  a.rel = 'noopener';
  a.click();
}
