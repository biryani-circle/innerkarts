// Everything the Rust simulation takes from shared/ as data, for the arena this thread runs in.
import * as map from '../../shared/map.js';
import * as surfaces from '../../shared/surfaces.js';
import * as physics from '../../shared/physics.js';
import * as weapons from '../../shared/weapons.js';
import * as mixes from '../../shared/mixes.js';
import * as ctf from '../../shared/ctf.js';
import * as garage from '../../shared/garage.js';
import * as setup from '../../shared/setup.js';
import * as net from '../../shared/net.js';
import { plainData } from './json.mjs';

// What a browser draws from and no rule reads: a platform's outline and a rail's crest line.
const DRAWN_ONLY = ['points', 'line'];
// These rules depend on the arena, so they are filed with it and not with the common rules.
const ARENA_RULES = { ctf: ['TAKE_RADIUS', 'CAPTURE_RADIUS'] };
// shared/map.js mixes the arena with a few rules. Only these are rules.
const MAP_RULES = ['KILL_Y', 'TEAMS'];

const pick = (from, keys) => Object.fromEntries(keys.map((k) => [k, from[k]]));
const without = (from, keys) => Object.fromEntries(Object.entries(from).filter(([k]) => !keys.includes(k)));

export default function data(arena) {
  const functions = [];
  const section = (name, values) => plainData(values, name, functions);
  const solid = (s) => without(s, DRAWN_ONLY);

  const rules = {
    net: section('net', net),
    physics: section('physics', physics),
    surfaces: section('surfaces', surfaces),
    map: section('map', pick(map, MAP_RULES)),
    weapons: section('weapons', weapons),
    mixes: section('mixes', mixes),
    ctf: section('ctf', without(ctf, ARENA_RULES.ctf)),
    garage: section('garage', garage),
    setup: section('setup', setup),
  };
  // The queries of shared/map.js are functions too, and they are what surfaces.rs ports.
  section('map', without(map, [...MAP_RULES, 'platforms', 'walls']));

  // Lists keep the order the arena built them in. The game depends on it: a kart standing
  // in two platforms is handled by the earlier one first.
  const arenaData = plainData({
    ARENA: arena,
    BOUNDS: map.BOUNDS,
    ctf: pick(ctf, ARENA_RULES.ctf),
    platforms: map.platforms.map(solid),
    walls: map.walls.map(solid),
    pads: map.pads,
    flagBases: pick(map.flagBases, map.TEAMS),
    spawns: pick(map.spawns, map.TEAMS),
    boxSpots: map.boxSpots,
    waypoints: map.waypoints,
    wpEdges: map.wpEdges,
  }, arena, functions);

  return { rules, arena: arenaData, functions };
}
