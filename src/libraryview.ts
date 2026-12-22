/**
 * Nastavení → „Knihovny projektů“ (D-164, desktop only): the libraries, „Přidat složku…“ (the system folder
 * dialog only) and „Odebrat“. The list itself is the app's (src/libraries.ts, src-tauri/src/libraries.rs).
 */
import type { FolderPickIO } from './local/access';
import { addLibrary, listLibraries, nameOf, removedNote, removeLibrary, type Library } from './libraries';
import type { SettingsSection } from './settingsview';

export interface LibraryViewHost {
  io: FolderPickIO;
  /** The list changed (the Hub reads its projects again). */
  changed(): void;
  errMsg(e: unknown): string;
}

const INTRO =
  'Složky s projekty mimo Dokumenty, Plochu a Stažené soubory (jiný disk, synchronizovaná nebo síťová složka). Projekty v nich aplikace otevírá a ukládá bez potvrzování přístupu a ukáže je v Projektech. Složku přidáte jen výběrem v dialogu.';

export function librarySection(host: LibraryViewHost): SettingsSection {
  let list: HTMLUListElement;
  let status: HTMLElement;
  let add: HTMLButtonElement;
  let shown: Library[] = [];
  const say = (text: string) => {
    status.textContent = '';
    requestAnimationFrame(() => (status.textContent = text));
  };
  const render = (libs: Library[]) => {
    shown = libs;
    list.replaceChildren(
      ...libs.map((l) => {
        const li = document.createElement('li');
        li.className = 'set-lib';
        const path = document.createElement('span');
        path.className = 'set-lib-path';
        path.textContent = l.path;
        li.append(path);
        if (!l.available) {
          const off = document.createElement('small');
          off.className = 'muted';
          off.textContent = 'teď nedostupná';
          li.append(off);
        }
        const rm = document.createElement('button');
        rm.type = 'button';
        rm.className = 'btn';
        rm.textContent = 'Odebrat';
        rm.setAttribute('aria-label', `Odebrat knihovnu ${l.path}`);
        rm.addEventListener('click', async () => {
          rm.disabled = true;
          try {
            render(await removeLibrary(l.path));
            say(removedNote(l.path));
            host.changed();
            add.focus();
          } catch (e) {
            rm.disabled = false;
            say(`Knihovnu se nepodařilo odebrat: ${host.errMsg(e)}`);
          }
        });
        li.append(rm);
        return li;
      }),
    );
    list.hidden = !libs.length;
  };
  const load = async () => {
    try {
      render(await listLibraries());
    } catch (e) {
      render([]);
      say(`Seznam knihoven se nepodařilo načíst: ${host.errMsg(e)}`);
    }
  };
  return {
    build() {
      const sec = document.createElement('section');
      sec.className = 'set-sec';
      sec.setAttribute('aria-labelledby', 'set-h-libs');
      const h = document.createElement('h3');
      h.id = 'set-h-libs';
      h.textContent = 'Knihovny projektů';
      const intro = document.createElement('p');
      intro.className = 'muted small';
      intro.textContent = INTRO;
      list = document.createElement('ul');
      list.className = 'set-libs';
      list.setAttribute('aria-label', 'Knihovny projektů');
      add = document.createElement('button');
      add.type = 'button';
      add.className = 'btn';
      add.textContent = 'Přidat složku…';
      add.addEventListener('click', async () => {
        add.disabled = true;
        try {
          const before = shown.length;
          const libs = await addLibrary(host.io);
          if (libs) {
            render(libs);
            const last = libs[libs.length - 1];
            say(libs.length > before && last ? `Knihovna „${nameOf(last.path)}“ je přidaná.` : 'Tato složka už mezi knihovnami je.');
            host.changed();
          }
        } catch (e) {
          say(`Knihovnu se nepodařilo přidat: ${host.errMsg(e)}`);
        } finally {
          add.disabled = false;
          add.focus();
        }
      });
      status = document.createElement('p');
      status.className = 'small';
      status.setAttribute('role', 'status');
      sec.append(h, intro, list, add, status);
      return sec;
    },
    refresh() {
      status.textContent = '';
      void load();
    },
  };
}
