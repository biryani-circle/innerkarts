// A recorded game: a private room of bots, with people who come and go. See transcript-bots.mjs.
import { record } from './transcript-bots.mjs';

export default (arena) => record(arena, 'room');
