# Inner Karts

A multiplayer **Capture the Flag** kart game that runs in your browser. Race across floating arenas, pick up weapons, and bring the enemy flag home. Start a match solo with bots or invite friends to join the same server.

**2 arenas** · **10 pickups** · **4v4 by default** · **Three.js, Node.js and WebSockets**

![A blue kart at its home flag on Showdown, with a teammate and pickup boxes nearby](docs/showdown/gameplay.jpg)

*In-game screenshot.*

![Red and blue Inner Karts racers, shown from the front and rear](docs/showdown/racers.png)

*Offline render of the two team karts.*

[Quick start](#quick-start) · [Controls](#controls) · [Arenas](#arenas) · [Pickups](#pickups) · [Server settings](#server-settings) · [Development](#development)

## Quick start

Use Node.js 18 or newer, npm, and a desktop browser with WebGL support. From the project root, run

```bash
npm ci
npm start
```

Open [localhost:3000](http://localhost:3000), enter a name, choose **Auto**, **Red**, or **Blue**, and click **Play**. Bots fill empty team slots. Press **Ctrl+C** in the terminal to stop the server.

**Play with friends on the same network.** Start the server on one computer and share the address printed beside `LAN`. Everyone who opens that address joins the same match.

## How to score

1. Drive over the enemy flag to pick it up.
2. Take it back to your team's flag ring. Your own flag must be home to score.
3. If your flag is missing, intercept the carrier and touch the dropped flag to return it.

Carrying the flag replaces the held pickup and blocks new pickups. Active effects finish normally. Press **Space** or click to drop the flag for a teammate. The previous carrier must wait one second to pick it back up. A wrecked carrier drops the flag. Dropped flags return automatically after 20 seconds. Flags that fall into the clouds return immediately. The default match ends after **three captures** or **eight minutes**.

## Controls

| Action | Input |
| --- | --- |
| Accelerate, brake or reverse | **W** / **S** or **↑** / **↓** |
| Steer | **A** / **D** or **←** / **→** |
| Drift | Hold **Shift** while steering |
| Use a pickup | **Space**, **E**, **J**, or left click |
| Aim and throw | Hold the pickup button to preview the arc, then release |
| Change camera | **C** cycles through red base, blue base, overhead, and chase views |
| Show scoreboard | Hold **Tab** |
| Respawn | **R** |
| Toggle sound | **M** |

Forward and reverse reach the same speed. Hold the opposite direction to brake, then keep holding to change direction.

The match stays live while you switch views. For a closer chase camera, open [the classic camera view](http://localhost:3000/?camera=classic).

## Arenas

### Showdown

![Showdown from the red base with the central crossing and both bridges](docs/showdown/red-base.png)

![Overhead map of Showdown with red base on the left and blue base on the right](docs/showdown/overview.png)

Follow the yellow chevrons for the direct route through the center. The striped walls break sight lines, so watch for opponents coming around the far side. For a flank, turn at the lightning emblem and take an outer bridge. **Use the side ramps to climb onto the home deck.** Drive between the pillars and down the short slope to the lower flag platform.

Showdown is a fan reconstruction based on gameplay recordings. Distances, elevations, hidden geometry, and pickup locations are estimates. The [arena notes](docs/showdown/arena.md) compare the local map with the recordings and explain how to repeat the driving tests.

### Stormspire Isles

Jump pads connect floating islands, and blue chevrons give a speed boost. To switch arenas, stop the server, run the command below, and refresh each player's browser.

```bash
ARENA=stormspire npm start
```

## Pickups

Drive through a **?** box with an empty slot. The kart shows the equipped weapon. The circular icon shows the remaining groups, rounds, mines or seconds where applicable. One press starts the entire sequence. For lobbed shots, hold to aim and release to fire.

These are the current Inner Karts settings against a kart with **100 HP**. The figures assume direct hits without protection. Splash damage decreases with distance and walls block it. Friendly fire is off.

| Pickup | Item ID | Effect |
| --- | --- | --- |
| Nuke | `heavy` | One direct hit kills. Splash deals up to 50 damage. |
| Rockets | `rocket` | Three parallel rockets. Two direct hits at 50 each kill. |
| Snowball Blaster | `frost` | Three short-range shots, 10 damage each. Touch a frozen opponent within three seconds to shatter them. |
| Bullets | `burst` | Nine groups of three, 7 damage per bullet. Fifteen hits kill. Steer between groups. |
| Machine Gun | `minigun` | Tracks the nearest visible enemy within 35 units. Fires 175 rounds at 50 per second. 100 hits kill. |
| Mines | `mine` | Drops three mines 0.2 seconds apart. One armed mine kills on contact. Friendly mines are green. |
| Spiky-Go-Round | `orbit` | Five rotating spikes kill on contact for six seconds. Adds 25% speed and acceleration and reduces nonlethal base damage by 10%. |
| Lob-Grenuke | `sticky` | Sticks to walls or floors. Auto-launches after 0.8 seconds of aiming. Direct hits kill. A nearby enemy or the three-second fuse detonates it. |
| Cannonballs | `cannon` | Four balls fire 0.15 seconds apart. Three direct hits at 40 each kill. Tap for a close shot or hold up to 1.2 seconds for maximum range, then release. Steer through the volley to spread the impacts. |
| Invincibility | `shield` | For five seconds, blocks damage and knockback and kills opponents on contact. Spawn protection only blocks incoming hits. |

See the [Showdown tuning notes](docs/showdown/arena.md#combat-and-movement) for ranges, video timings and estimates.

## Server settings

Set environment variables before starting the server. The examples use macOS or Linux shell syntax.

```bash
# A 3v3 match, first to five captures
TEAM_SIZE=3 CAPTURE_LIMIT=5 npm start

# Practice with a friend, bots off, only ice shots and cannonballs
PRESET=showdown ITEMS=frost,cannon npm start

# Run on a different port
PORT=8080 npm start
```

| Variable | Default | Purpose |
| --- | --- | --- |
| `ARENA` | `showdown` | Selects `showdown` or `stormspire`. |
| `TEAM_SIZE` | `4` | Sets the target number of drivers per team. |
| `BOTS` | `1` | Set to `0` to disable bots. |
| `CAPTURE_LIMIT` | `3` | Captures needed to win. |
| `MATCH_SECONDS` | `480` | Match duration in seconds. |
| `ITEMS` | All 10 | Comma-separated item IDs from the pickup table. |
| `PORT` | `3000` | Shared HTTP and WebSocket port. |
| `PRESET` | Unset | `showdown` sets a 20-capture limit, 15-minute matches, and bots off. |

**`ARENA` selects the map. `PRESET` changes match rules.** Explicit values for `BOTS`, `CAPTURE_LIMIT`, and `MATCH_SECONDS` override the preset.

## Development

The Node.js server owns movement, collisions, weapons, and scoring. It updates the match 30 times per second, with two physics steps per update. The browser predicts local movement and replays unacknowledged inputs when a server update arrives.

| Command | Purpose |
| --- | --- |
| `npm run dev` | Restart the server when watched files change. |
| `npm test` | Test routes, movement prediction, combat, flag captures, and Kart Scope. |
| `ARENA=stormspire npm test` | Run applicable tests on Stormspire Isles. |
| `SEED=11 npm run simtest -- 600` | Simulate ten minutes of 4v4 bot play and report captures, deaths, and item use. |
| `node docs/showdown/check-scale.mjs` | Check camera framing and measure acceleration and coasting. |

Rendering is capped at 1.5x pixel density. If frames run slow, the game lowers its resolution in steps and halves the shadow refresh rate.

### Project layout

| Location | What lives there |
| --- | --- |
| [public/js/](public/js/) | Three.js rendering, cameras, input prediction, HUD, and audio |
| [server/](server/) | HTTP and WebSocket server, match logic, bots, and simulation tools |
| [shared/](shared/) | Arena layouts, collision queries, kart physics, and item definitions |
| [tests/](tests/) | Automated tests for the game and recording extension |
| [docs/showdown/](docs/showdown/) | Map previews, reference frames, and the [illustrated recording study](docs/showdown/Showdown-guide.pdf) |
| [extension/](extension/README.md) | Kart Scope, an optional Chrome extension for recording and reviewing Smash Karts gameplay |

### Docker deployment

```bash
docker build -t innerkarts .
docker run --rm -p 3000:3000 innerkarts
```

Run one server instance per match. Match state lives in memory and resets when the process restarts. If you use a reverse proxy, enable WebSocket upgrades on the same port as HTTP. The health check is [GET /health](http://localhost:3000/health).
