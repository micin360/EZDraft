/** Discussion thread (used on beats and ScriptNotes). Comments are signed with the writer's name. */
import { Comment, uid } from './types';
import { authorSlot, formatDate, getAuthor, giveAuthor, nowIso } from './identity';
import { typingTarget } from './focusreturn';
import { stripInvisible } from './shorttext';
import { draftChanged } from './draftsignal';

export interface ThreadOptions {
  comments: Comment[];
  onChange(): void;
  placeholder?: string;
  /**
   * What the thread belongs to (a note, a card): a comment being written is kept under it, so a redraw of the
   * list around it (a collaborator's change – #572) never takes the text away.
   */
  draftKey?: string;
}

/**
 * The comments being written whose item (`draftKey`) is gone and that nobody writes in now: taken out, to be offered
 * to the user (#572, unsent.ts).
 */
export function goneDrafts(there: (key: string) => boolean): { key: string; text: string }[] {
  const at = typingTarget()?.closest<HTMLElement>('.thread-form')?.dataset.draft;
  const out: { key: string; text: string }[] = [];
  for (const [key, d] of [...drafts]) {
    if (key === at || there(key)) continue;
    drafts.delete(key);
    // Its form may stay on the screen (a deleted card's inspector): handed over once, never sent again.
    for (const ta of fieldsOf(key)) ta.value = '';
    if (d.text.trim()) out.push({ key, text: d.text });
  }
  return out;
}

/** Comments being written and not sent yet, by `draftKey` (this window only); `who` = whose the name is (#606). */
const drafts = new Map<string, { text: string; name: string; who: string }>();

/** The fields on the screen a comment is written in; without a key all of them. */
const fieldsOf = (key?: string) => [...document.querySelectorAll<HTMLElement>('.thread-form')].filter((f) => f.dataset.draft && (key === undefined || f.dataset.draft === key)).map((f) => f.querySelector('textarea')!);

/** Another project: its notes and cards may have the same ids (a copy) – nothing written in the previous one. Or another account. */
export function clearDrafts() {
  drafts.clear();
  for (const f of document.querySelectorAll<HTMLElement>('.thread-form')) if (f.dataset.draft) for (const x of f.querySelectorAll<HTMLTextAreaElement | HTMLInputElement>('textarea, input')) x.value = '';
  draftChanged();
}

/** The comments written and not sent, by what they are written to; `there` as in `unsentDraft`. */
export const draftTexts = (there: (key: string) => boolean): [string, string][] => [...drafts].flatMap(([key, d]) => (d.text.trim() && there(key) ? [[key, d.text]] : []));

/** A comment kept in the device is back in its field (#827). False = another one is being written there. */
export function putDraft(key: string, text: string): boolean {
  const d = drafts.get(key);
  if (d?.text.trim()) return d.text === text;
  drafts.set(key, { name: '', who: authorSlot(), ...d, text });
  for (const ta of fieldsOf(key)) ta.value = text;
  return true;
}

/** Whether a comment is written and not sent: it is no part of the project. `there`: what it is written to still is. */
export const unsentDraft = (there: (key: string) => boolean = () => true): boolean => [...drafts].some(([key, d]) => !!d.text.trim() && there(key));

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

export function renderThread(host: HTMLElement, opts: ThreadOptions) {
  host.classList.add('thread');
  const list = el('div', 'thread-list');
  if (!opts.comments.length) list.append(el('p', 'thread-empty', 'Zatím žádná diskuse.'));
  for (const c of opts.comments) {
    const item = el('div', 'thread-item');
    const meta = el('div', 'thread-meta');
    meta.append(el('strong', '', c.author || 'Anonym'), el('span', '', formatDate(c.created)));
    const del = el('button', 'thread-del', '×');
    del.type = 'button';
    del.setAttribute('aria-label', 'Smazat komentář');
    del.addEventListener('click', () => {
      const i = opts.comments.indexOf(c);
      if (i >= 0) opts.comments.splice(i, 1);
      opts.onChange();
      renderThread(host, opts);
    });
    meta.append(del);
    item.append(meta, el('div', 'thread-text', c.text));
    list.append(item);
  }

  const form = el('form', 'thread-form');
  form.dataset.together = form.dataset.key = 'thread-form'; // the name, the text and the button (livefield.ts)
  let nameInput: HTMLInputElement | null = null;
  const who = authorSlot(); // whose name is asked for
  if (!getAuthor()) {
    nameInput = el('input', 'thread-name');
    nameInput.placeholder = 'Vaše jméno (uvidí ho tým)';
    nameInput.title = 'Jméno uvidí tým u poznámek, komentářů i v seznamu konfliktů sloučení.';
    nameInput.setAttribute('aria-label', 'Vaše jméno');
    form.append(nameInput);
  }
  const ta = el('textarea', 'thread-input');
  ta.rows = 2;
  ta.placeholder = opts.placeholder ?? 'Napište komentář… (Ctrl+Enter odešle)';
  const send = el('button', 'btn primary thread-send', 'Přidat komentář');
  send.type = 'submit';
  form.append(ta, send);

  const key = opts.draftKey;
  if (key) {
    form.dataset.draft = key;
    const d = drafts.get(key);
    if (d) {
      ta.value = d.text;
      if (nameInput && d.who === who) nameInput.value = d.name;
    }
    const keep = () => {
      const now = { text: ta.value, name: nameInput?.value ?? '', who };
      if (now.text || now.name) drafts.set(key, now);
      else drafts.delete(key);
      draftChanged();
    };
    ta.addEventListener('input', keep);
    nameInput?.addEventListener('input', keep);
  }

  const submit = () => {
    const text = stripInvisible(ta.value).trim(); // D-120: line breaks kept
    if (!text) return ta.focus();
    if (!getAuthor() && (!nameInput || who !== authorSlot())) {
      // Another account signed in since it was drawn, without a name: asked now, the text stays.
      renderThread(host, opts);
      host.querySelector<HTMLTextAreaElement>('.thread-input')!.value = ta.value;
      return host.querySelector<HTMLInputElement>('.thread-name')?.focus();
    }
    if (nameInput) {
      if (!nameInput.value.trim() && !getAuthor()) return nameInput.focus();
      giveAuthor(nameInput.value);
    }
    if (key) drafts.delete(key);
    draftChanged();
    opts.comments.push({ id: uid(), author: getAuthor(), text, created: nowIso() });
    opts.onChange();
    renderThread(host, opts);
    host.querySelector<HTMLTextAreaElement>('.thread-input')?.focus();
  };
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    submit();
  });
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      submit();
    }
  });

  host.replaceChildren(list, form);
}
