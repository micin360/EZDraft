// Writing on right after a word somebody else has not finished, words that end alike (#800, D-248): see `typing-places.ts`.
import { end, following } from './typing-places';

following(300);
// (Without the windows' help not every run has all of it; in this one the parted word is what counts.)
following(1, true, 254);
end();
