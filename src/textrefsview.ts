/**
 * Citations in the text of cards and Bible entries in the page (#286, D-194): a text shown with its
 * citations as labels, and a plain text field (textarea) that writes them – Ctrl/⌘+Shift+K or the
 * „Citace“ button (the dialog of the script's citations), the `[@` suggestion of sources, the row of
 * labels under the field (edit, open the source, remove) and the clipboard (out as readable citations,
 * within the app as marks).
 *
 * Everything from a source (names, titles – they may come from an import) goes into the page as text,
 * never as HTML. A change of the field goes through its own `input` event, so the field's owner records
 * Zpět / Znovu and saves it as any typing.
 */
import { pickSource } from './citeview';
import { showContextMenu, type MenuItem } from './contextmenu';
import { refById, researchOf } from './research';
import { appendCited, citedEl, citeMark, citePieces, citeTip, GONE_LABEL, GONE_TIP, insertCite, openCite, removeCite, replaceCite, suggestRefs, textCites, type TextCite } from './textrefs';
import { refName } from './researchview';
import { shortcutLetter } from './keys';
import type { Project } from './types';

/** The key inserting a citation (as in the script, D-149). */
export const TEXT_CITE_KEY = 'Ctrl+Shift+K';
/** The clipboard type keeping marks when copying within the app. */
export const CITE_MIME = 'application/x-ezdraft-text';

type Research = Pick<Project, 'research'>;

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

export { appendCited, citedEl };

export interface CiteFieldHost {
  project(): Research;
  readOnly(): boolean;
  say(text: string): void;
  /** Shows a source in the Rešerše workspace. */
  openRef(id: string): void;
  /** The Rešerše workspace (no sources yet). */
  openResearch(): void;
}

export interface CiteField {
  /** The row under the field: the suggestion of sources and the labels of the field's citations. */
  row: HTMLElement;
  /** Inserts a citation at the caret (the dialog) – the „Citace“ button and the key. */
  insert(): void;
  /** Redraws the labels (the field's text or the sources changed). */
  refresh(): void;
}

let seq = 0;
/** A source whose id a mark cannot hold (a file from elsewhere): said, never silently nothing. */
const ODD_ID = 'Tento zdroj má neobvyklé označení a v textu ho citovat nejde – citujte ho ve scénáři, nebo ho v Rešerši vytvořte znovu.';

/** Makes a textarea (or input) write citations; the field's value is changed only through its `input` event. */
export function citeField(f: HTMLTextAreaElement | HTMLInputElement, host: CiteFieldHost): CiteField {
  const row = h('div', 'tcite-row');
  const sug = h('div', 'tcite-suggest');
  sug.setAttribute('role', 'listbox');
  sug.setAttribute('aria-label', 'Zdroje k citaci');
  sug.id = `tcite-sug-${++seq}`;
  sug.hidden = true;
  const chips = h('div', 'tcite-chips');
  chips.setAttribute('role', 'group');
  chips.setAttribute('aria-label', 'Citace v textu');
  f.setAttribute('aria-autocomplete', 'list');
  row.append(sug, chips);
  let active = 0;
  let offered: { id: string; name: string }[] = [];
  let lastQuery = '';

  /**
   * The field's new value, as typing: its own input event records and saves it. Only the changed part is
   * replaced as an edit of the field (the field's own Ctrl+Z still works); where the browser cannot, the value
   * is set. A field no longer in the page (redrawn after a colleague's change while a dialog was open) is
   * never written – its text is out of date and would overwrite the colleague's edit.
   */
  const write = (text: string, caret: number): boolean => {
    if (!f.isConnected) {
      host.say('Text se mezitím změnil – citaci prosím vložte znovu.');
      return false;
    }
    // The project became read-only while a dialog was open (a role changed, a lock): nothing is written.
    if (host.readOnly() || f.disabled || f.readOnly) {
      host.say('Projekt je jen pro čtení – citaci teď změnit nejde.');
      return false;
    }
    const old = f.value;
    // Entered now, the field may bring in a collaborator's text (#572): `text` was made from the old one.
    f.focus();
    if (f.value !== old) {
      host.say('Text se mezitím změnil – citaci prosím vložte znovu.');
      return false;
    }
    let a = 0;
    while (a < old.length && a < text.length && old[a] === text[a]) a++;
    let b = 0;
    while (b < old.length - a && b < text.length - a && old[old.length - 1 - b] === text[text.length - 1 - b]) b++;
    const put = text.slice(a, text.length - b);
    if (a === old.length - b && !put) return true;
    let done = false;
    if (typeof document.execCommand === 'function') {
      f.setSelectionRange(a, old.length - b);
      try {
        done = put ? document.execCommand('insertText', false, put) : document.execCommand('delete');
      } catch {
        done = false;
      }
    }
    if (!done || f.value !== text) {
      f.value = text;
      f.dispatchEvent(new Event('input', { bubbles: true }));
    }
    f.setSelectionRange(caret, caret);
    return true;
  };

  const closeSug = () => {
    sug.hidden = true;
    offered = [];
    f.removeAttribute('aria-activedescendant');
    f.removeAttribute('aria-controls');
  };

  const paintSug = () => {
    sug.replaceChildren();
    offered.forEach((o, i) => {
      const b = h('div', 'tcite-opt', o.name);
      b.id = `${sug.id}-${i}`;
      b.setAttribute('role', 'option');
      b.setAttribute('aria-selected', String(i === active));
      b.addEventListener('mousedown', (e) => {
        e.preventDefault();
        choose(i);
      });
      sug.append(b);
    });
    f.setAttribute('aria-controls', sug.id);
    f.setAttribute('aria-activedescendant', `${sug.id}-${active}`);
  };

  const updateSug = () => {
    if (host.readOnly()) return closeSug();
    const caret = f.selectionStart ?? f.value.length;
    const open = f.selectionStart === f.selectionEnd ? openCite(f.value, caret) : null;
    const refs = open ? suggestRefs(host.project(), open.query) : [];
    if (!open || !refs.length) return closeSug();
    if (open.query !== lastQuery) active = 0;
    lastQuery = open.query;
    offered = refs.map((r) => ({ id: r.id, name: refName(r) }));
    active = Math.min(active, offered.length - 1);
    sug.hidden = false;
    paintSug();
  };

  const choose = (i: number) => {
    const o = offered[i];
    const caret = f.selectionStart ?? f.value.length;
    const open = openCite(f.value, caret);
    const p = host.project();
    const r = o && refById(p, o.id);
    closeSug();
    if (!r || !open) return;
    const mark = citeMark(p, r);
    if (!mark) return;
    const got = insertCite(f.value, mark, caret, { open });
    write(got.text, got.caret);
  };

  const refresh = () => {
    chips.replaceChildren();
    const cites = textCites(f.value);
    chips.hidden = !cites.length;
    if (!cites.length) return;
    const p = host.project();
    const pieces = citePieces(p, f.value).filter((x) => 'cite' in x);
    for (const x of pieces) {
      if (!('cite' in x)) continue;
      const c = x.cite;
      const b = h('button', x.ref ? 'tcite tcite-chip' : 'tcite tcite-chip gone');
      const q = h('span', '', '❝ ');
      q.setAttribute('aria-hidden', 'true');
      b.append(q, x.ref ? x.label : GONE_LABEL);
      b.setAttribute('aria-label', `Citace: ${x.ref ? x.label : GONE_LABEL}`);
      b.type = 'button';
      b.title = x.ref ? citeTip(p, c) : GONE_TIP;
      b.setAttribute('aria-haspopup', 'menu');
      b.addEventListener('click', () => {
        const r = b.getBoundingClientRect();
        showContextMenu(r.left, r.bottom + 4, menu(c), { opener: b, label: 'Citace' });
      });
      // The right button too – the label's own menu, never the card's or the page's (#486).
      b.addEventListener('contextmenu', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        // The menu key / Shift+F10 (no pointer): under the label.
        const r = b.getBoundingClientRect();
        const atPointer = ev.clientX !== 0 || ev.clientY !== 0;
        showContextMenu(atPointer ? ev.clientX : r.left, atPointer ? ev.clientY : r.bottom + 4, menu(c), { opener: b, label: 'Citace' });
      });
      chips.append(b);
    }
  };

  /** The mark `c` as it is in the field now (the text may have changed meanwhile), or null. */
  const findNow = (c: TextCite, raw: string): TextCite | null => {
    let best: TextCite | null = null;
    for (const x of textCites(f.value)) if (f.value.slice(x.start, x.end) === raw && (!best || Math.abs(x.start - c.start) < Math.abs(best.start - c.start))) best = x;
    return best;
  };

  const menu = (c: TextCite): MenuItem[] => {
    const raw = f.value.slice(c.start, c.end);
    const ro = host.readOnly();
    const gone = !refById(host.project(), c.ref);
    return [
      { label: 'Upravit citaci…', disabled: ro, action: () => edit(c, raw) },
      { label: 'Otevřít zdroj', disabled: gone, action: () => host.openRef(c.ref) },
      { separator: true, label: '' },
      {
        label: 'Odstranit citaci',
        danger: true,
        disabled: ro,
        action: () => {
          const now = findNow(c, raw);
          if (!now) return host.say('Citace se mezitím změnila – zkuste to znovu.');
          const next = removeCite(f.value, now);
          write(next, now.end - (f.value.length - next.length));
        },
      },
    ];
  };

  const edit = (c: TextCite, raw: string) => {
    const p = host.project();
    if (!researchOf(p).refs.length) return host.say('Rešerše nemá žádné zdroje – přidejte je v pracovišti Rešerše (Alt+9).');
    pickSource(p, { edit: true, ref: c.ref, locator: c.locator }, (got) => {
      f.focus();
      if (!got) return;
      const now = findNow(c, raw);
      const r = refById(host.project(), got.ref);
      const mark = r && citeMark(host.project(), r, got.locator);
      if (r && !mark) return host.say(ODD_ID);
      if (!now || !mark) return host.say('Citace se mezitím změnila – zkuste to znovu.');
      write(replaceCite(f.value, now, mark), now.start + mark.length);
    });
  };

  const insert = () => {
    if (host.readOnly()) return host.say('Projekt je jen pro čtení – citaci teď vložit nejde.');
    const p = host.project();
    if (!researchOf(p).refs.length) {
      host.say('Rešerše zatím nemá žádné zdroje – přidejte nebo importujte je v pracovišti Rešerše (Alt+9).');
      host.openResearch();
      return;
    }
    const s = f.selectionStart ?? f.value.length;
    const e = f.selectionEnd ?? s;
    const before = f.value;
    closeSug();
    pickSource(p, { quote: before.slice(s, e) }, (got) => {
      f.focus();
      if (!got) return;
      const r = refById(host.project(), got.ref);
      const mark = r && citeMark(host.project(), r, got.locator);
      if (r && !mark) return host.say(ODD_ID);
      if (!mark) return;
      // The field changed while the dialog was open (a colleague): at the end rather than in a wrong place.
      const same = f.value === before;
      const out = same ? insertCite(f.value, mark, s, { selEnd: e }) : insertCite(f.value, mark, f.value.length);
      write(out.text, out.caret);
    });
  };

  f.addEventListener('input', () => {
    refresh();
    updateSug();
  });
  f.addEventListener('blur', () => closeSug());
  f.addEventListener('click', () => updateSug());
  // The caret moved without typing (arrows, Home / End): the suggestion follows it.
  f.addEventListener('keyup', (e) => {
    if (/^(ArrowLeft|ArrowRight|Home|End|PageUp|PageDown)$/.test((e as KeyboardEvent).key) || ((e as KeyboardEvent).key.startsWith('Arrow') && sug.hidden)) updateSug();
  });
  f.addEventListener('keydown', (e) => {
    const k = e as KeyboardEvent;
    if ((k.ctrlKey || k.metaKey) && k.shiftKey && !k.altKey && shortcutLetter(k) === 'k') {
      k.preventDefault();
      k.stopPropagation();
      insert();
      return;
    }
    if (sug.hidden || !offered.length) return;
    if (k.key === 'ArrowDown' || k.key === 'ArrowUp') {
      k.preventDefault();
      active = (active + (k.key === 'ArrowDown' ? 1 : offered.length - 1)) % offered.length;
      paintSug();
    } else if (k.key === 'Enter' || k.key === 'Tab') {
      // The caret left the `[@…` meanwhile: the key does what it always does.
      if (!openCite(f.value, f.selectionStart ?? f.value.length)) return closeSug();
      k.preventDefault();
      k.stopPropagation();
      choose(active);
    } else if (k.key === 'Escape') {
      k.preventDefault();
      k.stopPropagation();
      closeSug();
    }
  });

  // The clipboard: out as readable citations (from the sources now), within the app the marks themselves.
  const span = (): [number, number] => {
    let s = f.selectionStart ?? 0;
    let e = f.selectionEnd ?? s;
    // A selection through a mark takes the whole mark (never half of one).
    for (const c of textCites(f.value)) {
      if (c.start < s && c.end > s) s = c.start;
      if (c.start < e && c.end > e) e = c.end;
    }
    return [s, e];
  };
  const out = (ev: ClipboardEvent, cut: boolean) => {
    // Nothing selected: what the browser does (never a whole mark under the caret).
    if ((f.selectionStart ?? 0) === (f.selectionEnd ?? 0)) return;
    const [s, e] = span();
    const sel = f.value.slice(s, e);
    if (!ev.clipboardData || !textCites(sel).length) return;
    ev.preventDefault();
    // A missing source's mark goes out as it is (never silently dropped from what the user copies).
    const readable = citePieces(host.project(), sel)
      .map((x) => ('t' in x ? x.t : x.ref ? x.label : sel.slice(x.cite.start, x.cite.end)))
      .join('');
    ev.clipboardData.setData('text/plain', readable);
    ev.clipboardData.setData(CITE_MIME, sel);
    if (cut && !host.readOnly() && !f.readOnly && !f.disabled) write(f.value.slice(0, s) + f.value.slice(e), s);
  };
  f.addEventListener('copy', (ev) => out(ev as ClipboardEvent, false));
  f.addEventListener('cut', (ev) => out(ev as ClipboardEvent, true));
  f.addEventListener('paste', (ev) => {
    const d = (ev as ClipboardEvent).clipboardData;
    const raw = d?.getData(CITE_MIME);
    if (!raw || host.readOnly() || f.readOnly || f.disabled) return;
    ev.preventDefault();
    let s = f.selectionStart ?? f.value.length;
    let e = f.selectionEnd ?? s;
    // Never into the middle of a mark: a caret inside one pastes after it, a selection through one takes it whole.
    for (const c of textCites(f.value)) {
      if (s === e && s > c.start && s < c.end) s = e = c.end;
      else {
        if (c.start < s && c.end > s) s = c.start;
        if (c.start < e && c.end > e) e = c.end;
      }
    }
    const text = f instanceof HTMLTextAreaElement ? raw : raw.replace(/\s*\n\s*/g, ' ');
    write(f.value.slice(0, s) + text + f.value.slice(e), s + text.length);
  });

  refresh();
  return { row, insert, refresh };
}
