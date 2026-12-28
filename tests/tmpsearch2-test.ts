import { end, following, traced } from './typing-places';
const all = traced(() => following(1, true, 545, true));
const out = all.map((x) => (x.startsWith('LEFT') ? x.replace(/\n/g, ' ## ') : x.replace(/\n\s*/g, ' ¶ ')).replaceAll('Kavárna má dva vchody. Do sálu se chodí dvorem. Vzadu stojí staré piano a u okna spí kocour', 'R'));
for (let i = 0; i < out.length; i += 12) console.log(`NOTE T ${out.slice(i, i + 12).join(' ## ')}`);
end();
