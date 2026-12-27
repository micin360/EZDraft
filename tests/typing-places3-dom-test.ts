// Three people writing in one text (#695, D-248): see `typing-places.ts`.
import { end, meeting, places } from './typing-places';

places(3, 30);
meeting(20);
end();
