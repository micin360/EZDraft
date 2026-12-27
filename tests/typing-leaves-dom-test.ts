// People writing in one text, one of them gone for good once it is sent (#748): see `typing-places.ts`.
import { end, places } from './typing-places';

places(3, 400, true);
places(2, 400, true);
end();
