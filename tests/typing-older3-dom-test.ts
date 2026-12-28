// Three people in a text with an older record still open there (#782, D-248): see `typing-places.ts`.
import { end, meeting, older } from './typing-places';

older(3, 20);
for (const old of ['written anew', 'put right', 'left'] as const) meeting(12, old);
end();
