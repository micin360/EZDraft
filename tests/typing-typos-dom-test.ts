// Slips put right while somebody else writes elsewhere, then a conflict within a minute (#810, D-248): see `typing-places.ts`.
import { end, typos } from './typing-places';

for (const first of [false]) for (const slips of ['one'] as const) typos(60, slips, first);
end();
