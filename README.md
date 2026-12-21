# Inner Karts

A multiplayer **Capture the Flag** kart game that runs in your browser. Race across floating arenas, pick up weapons, and bring the enemy flag home. Start a match solo with bots or invite friends to join the same server.

**2 arenas** · **12 pickups** · **4v4 by default** · **Three.js, Node.js and WebSockets**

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

A wrecked carrier drops the flag. Dropped flags return automatically after 20 seconds. Flags that fall into the clouds return immediately. The default match ends after **three captures** or **eight minutes**.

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

Drive through a **?** box with an empty item slot. Tap once to fire or activate an item. For the three throwable items, hold to aim and release to launch. A long hold triggers an automatic throw.

| Pickup | Item ID | Effect |
| --- | --- | --- |
| Thunderhead | `heavy` | Fires one heavy missile with a wide blast radius. |
| Hornet Salvo | `rocket` | Launches three rockets in parallel. |
| Frost Fan | `frost` | Fires three ice shots. Ram a frozen opponent within three seconds to shatter the ice for 70 damage. |
| Pepper Burst | `burst` | Fires nine volleys of three shots. Steer to redirect the remaining volleys. |
| Gatling | `minigun` | Tracks visible enemies ahead for 3.5 seconds of fire. |
| Mine Trio | `mine` | Drops three mines along your path, 0.2 seconds apart. |
| Spiky | `orbit` | Five spiked balls orbit for six seconds. Top speed and acceleration increase by 25% in both directions. |
| Sticky Bomb | `sticky` | Throw onto a wall or floor. An approaching enemy or the backup fuse triggers the blast. |
| Mortar Volley | `cannon` | Throws four shells along the aiming arc. |
| Drone Turret | `sentry` | Deploys a hovering turret that fires at visible enemies for ten seconds. |
| Boost | `boost` | Accelerates the kart for three seconds. |
| Shield | `shield` | Blocks damage and knockback for six seconds. |

## Server settings

Set environment variables before starting the server. The examples use macOS or Linux shell syntax.

```bash
# A 3v3 match, first to five captures
TEAM_SIZE=3 CAPTURE_LIMIT=5 npm start

# Practice with a friend, bots off, only ice shots and turrets
PRESET=showdown ITEMS=frost,sentry npm start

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
| `ITEMS` | All 12 | Comma-separated item IDs from the pickup table. |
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
