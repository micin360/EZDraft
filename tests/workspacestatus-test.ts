// The workspace part of the status bar (issue #85, D-087): Beat Board, Bible, Natáčení and Rozpočet
// summarise their own data; the script layouts show the script counters (empty text here).
import './offline-setup';
import { newProject, type Block, type BibleEntity } from '../src/types';
import { getScenes } from '../src/scenes';
import { addDay } from '../src/schedule';
import { formatMoney, newItem } from '../src/budget';
import { plural, workspaceStatus } from '../src/workspacestatus';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

eq('Czech plural', [0, 1, 2, 4, 5, 22].map((n) => plural(n, 'den', 'dny', 'dnů')), ['0 dnů', '1 den', '2 dny', '4 dny', '5 dnů', '22 dnů']);

const blocks: Block[] = [
  { id: 'h1', type: 'scene', text: 'INT. BYT – DEN' },
  { id: 'a1', type: 'action', text: 'Ticho.' },
  { id: 'h2', type: 'scene', text: 'EXT. ULICE – NOC' },
  { id: 'h3', type: 'scene', text: 'INT. BAR – NOC' },
] as Block[];
const p = newProject(blocks);
const scenes = getScenes(p.blocks, p.sceneLock);

eq('script layouts: no summary (the script counters are shown)', (['editor', 'board', 'beats+script', 'export'] as const).map((l) => workspaceStatus(l, p, scenes)), ['', '', '', '']);

const b = p.beatBoard;
eq('Beat Board', workspaceStatus('beats', p, scenes), `${plural(b.beats.length, 'beat', 'beaty', 'beatů')} · ${plural(b.acts.length, 'akt', 'akty', 'aktů')} · ${plural(b.lanes.length, 'linka', 'linky', 'linek')}`);

const ent = (kind: BibleEntity['kind'], name: string) => ({ id: name, kind, name, description: '', category: '', aliases: [], images: [], updatedAt: 0 }) as BibleEntity;
p.bible.entities.push(ent('character', 'Petr'), ent('character', 'Jana'), ent('location', 'Byt'));
eq('Bible counts its kinds', workspaceStatus('bible', p, scenes), '2 postavy · 1 lokace · 0 rekvizit');

eq('Natáčení without days', workspaceStatus('schedule', p, scenes), '0 natáčecích dnů · naplánováno 0 z 3 scén');
const d = addDay(p.schedule);
d.items.push({ id: 's1', sceneId: 'h2' } as (typeof d.items)[number]);
eq('Natáčení with a day and a planned scene', workspaceStatus('schedule', p, scenes), '1 natáčecí den · naplánováno 1 z 3 scén');

const before = workspaceStatus('budget', p, scenes);
eq('Rozpočet: items and the total in the project currency', /^\d+ polož\S* · celkem .+$/.test(before), true);
p.budget.items.push(newItem('post', { quantity: 1, rate: 1500 }));
const after = workspaceStatus('budget', p, scenes);
eq('… a new item counts, the total in the project currency', after, `1 položka · celkem ${formatMoney(1500, p.budget.currency)}`);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
