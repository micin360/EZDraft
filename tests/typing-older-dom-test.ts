// Writing at different places of a text with an older record still open there (#782, D-248): see `typing-places.ts`.
import { end, older, steps } from './typing-places';

steps();
older(2, 40);
end();
