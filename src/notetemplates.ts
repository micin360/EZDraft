/**
 * Built-in templates of research notes (#352, D-176). Headings and checklists are written as line marks
 * (`# `, `- [ ] `), the way rich text of notes keeps them (D-176, Q3 a) – readable as plain text too.
 * A project's own templates are its notes marked `tpl` (research.ts).
 */
import type { NoteSeed } from './research';

export interface BuiltinTemplate extends NoteSeed {
  id: string;
  /** Name in the menu. */
  name: string;
}

export const NOTE_TEMPLATES: readonly BuiltinTemplate[] = [
  {
    id: 'character',
    name: 'Postava',
    kind: 'character',
    title: 'Nová postava',
    text: '# Vzhled\n\n# Minulost\n\n# Co chce a co potřebuje\n\n# Vztahy\n\n# Jak mluví\n',
  },
  {
    id: 'location',
    name: 'Místo',
    kind: 'location',
    title: 'Nové místo',
    text: '# Popis\n\n# Atmosféra (světlo, zvuky, vůně)\n\n# Kde natáčet\n\n# Fotky a odkazy\n',
  },
  {
    id: 'research',
    name: 'Rešerše',
    title: 'Nová rešerše',
    text: '# Otázka\n\n# Zjištění\n\n# Co z toho použít ve scénáři\n\n# Ověřit\n- [ ] \n',
  },
  {
    id: 'meeting',
    name: 'Schůzka',
    kind: 'general',
    title: 'Schůzka',
    text: '# Kdo\n\n# Probrali jsme\n\n# Úkoly\n- [ ] \n',
  },
  {
    id: 'readme',
    name: 'README projektu',
    kind: 'general',
    title: 'README',
    text: '# O projektu\n\n# Jak s námi pracovat\n\n# Kde co najdete\n\n# Kontakty\n',
  },
];
