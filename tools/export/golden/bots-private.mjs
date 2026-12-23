// The parts of server/bots.js that it keeps to itself, for the golden suites to question.
//
// The road tables, the route finder and the aiming helpers are not exported, and the file
// is not ours to change. So this loads a copy of its text with one more line of exports.
// The copy imports the same shared/ modules as everything else in this thread, by their
// full address, and so looks at the same arena. Nothing but the recordings uses it: a match
// is always played with the real server/bots.js.
import fs from 'node:fs';

const KEPT = ['closest', 'travel', 'ROUTE', 'nearestWp', 'findPath', 'lobHold', 'clearShot', 'LANES'];
const file = new URL('../../../server/bots.js', import.meta.url);
const shared = new URL('../../../shared/', import.meta.url).href;
const text = fs.readFileSync(file, 'utf8').replaceAll("'../shared/", `'${shared}`) + `\nexport { ${KEPT.join(', ')} };\n`;

const copy = await import(`data:text/javascript;base64,${Buffer.from(text).toString('base64')}`);
for (const name of KEPT) if (copy[name] === undefined) throw new Error(`server/bots.js no longer has ${name}`);

export const { closest, travel, ROUTE, nearestWp, findPath, lobHold, clearShot, LANES, lineClear, hideouts, pickStyle, BOT_LEVELS, BOT_STYLES, TeamPlan, BotBrain } = copy;
