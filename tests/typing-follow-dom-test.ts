// Writing on right after a word somebody else has not finished, words that end alike (#800, D-248): see `typing-places.ts`.
import { end, following } from './typing-places';

following(300);
following(600, true);
end();
