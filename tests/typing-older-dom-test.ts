// Writing at different places of a text with an older record still open there (#782, D-248): see `typing-places.ts`.
import { end, older, trace } from './typing-places';

for (const o of ['written anew', 'put right', 'left'] as const) for (let k = 0; k < 3; k++) trace(2, 'write', o, k);
older(2, 20);
end();
