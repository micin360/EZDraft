/** Discussion thread (used on beats and ScriptNotes). Comments are signed with the writer's name. */
import { Comment, uid } from './types';
import { formatDate, getAuthor, giveAuthor, nowIso } from './identity';
import { stripInvisible } from './shorttext';

export interface ThreadOptions {
  comments: Comment[];
  onChange(): void;
  placeholder?: string;
}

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
  let nameInput: HTMLInputElement | null = null;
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

  const submit = () => {
    const text = stripInvisible(ta.value).trim(); // D-120: line breaks kept
    if (!text) return ta.focus();
    if (nameInput) {
      if (!nameInput.value.trim() && !getAuthor()) return nameInput.focus();
      giveAuthor(nameInput.value);
    } else if (!getAuthor()) {
      // Another account signed in since it was drawn, without a name: asked now, the text stays.
      renderThread(host, opts);
      host.querySelector<HTMLTextAreaElement>('.thread-input')!.value = ta.value;
      return host.querySelector<HTMLInputElement>('.thread-name')?.focus();
    }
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
