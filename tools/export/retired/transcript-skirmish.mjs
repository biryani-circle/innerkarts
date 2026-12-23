// A recorded game: four bots a side and one spectator, to the end. See transcript-bots.mjs.
import { record } from './transcript-bots.mjs';

export default (arena) => record(arena, 'skirmish');
