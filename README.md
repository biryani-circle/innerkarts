# Inner Karts

A multiplayer **Capture the Flag** kart game that runs in your browser. Race across floating arenas, pick up weapons, and bring the enemy flag home. Start a match solo with bots or invite friends to join the same server.

**2 arenas** · **14 pickups** · **4v4 by default** · **Three.js, Rust and WebSockets**

![A blue kart sliding past its home flag on Showdown while a red kart rams a smoking wreck](docs/showdown/gameplay.jpg)

*In-game screenshot.*

![Red and blue Inner Karts racers, shown from the front and rear](docs/showdown/racers.png)

*Offline render of the two team karts.*

[Quick start](#quick-start) · [Garage](#customize-your-kart) · [Controls](#controls) · [Arenas](#arenas) · [Pickups](#pickups) · [Server settings](#server-settings) · [Development](#development)

## Quick start

You need [Rust](https://rustup.rs) 1.85 or newer for the server, Node.js 20 or newer with npm for three.js and the tests, and a desktop browser with WebGL support. From the project root, run

```bash
npm install
npm start
```

The first start compiles the server, so it takes a while. Open [localhost:3000](http://localhost:3000), enter a name, choose **Auto**, **Red**, or **Blue**, and click **Play**. Bots fill empty team slots. Press **Ctrl+C** in the terminal to stop the server. After changing the game's code, stop it and run `npm start` again, since restarting by itself would need one more tool such as cargo-watch. Refresh the browser afterwards.

**Play with friends on the same network.** Start the server on one computer and share the address printed beside `LAN`. Everyone who opens that address joins the same match.

## Customize your kart

![A blue Pizza Night kart in the garage, with a grid of ready-made karts below it](docs/showdown/garage.png)

Karts are always painted in their team's color, so you can tell friends from enemies. Everything else is up to you. All karts handle the same way.

- **Presets** has 50 ready-made karts in three groups: **Memes** (Khel Khatam, Skibidi, Stonks, Jugaad), **Pride** and **Classics** (Rally, Pizza Night, Donut Shop).
- **Driver**, **Kart**, **Wheels** and **Flag** let you mix your own: hats, funny faces, noses, tails, side pods, hood art, trim, wheels and a small flag for the back of the kart, with countries, Pride flags and funny faces.
- **Surprise me** picks random parts.
- **Save** keeps the current kart under a name, at the top of **Presets**. You can keep 24. They are stored in this browser only.

On the **Image** tab, click **+ Add image** or drop a PNG, JPG or WebP file up to 5 MB onto the preview. **Sticker** puts it on the hood and helmet. **Wrap** blends it into the painted panels. Use **Replace** to change it or **×** to remove it.

The browser saves your choices locally. Drivers and spectators receive a 48 × 48 pixel copy when you join as a driver. The original file stays on your device. Simple, high-contrast artwork works best.

**Create a game with your own rules.** Choose **Create game** on the start screen, set the bot difficulty, number of bots, captures to win and match length, then share the invite link. Teams stay as even as possible as people join. Everyone can pick the same side and play against the bots. The link expires ten minutes after the last person leaves, or when the server restarts.

**Bots come in three levels.** Easy bots react slowly and miss traps. Normal bots lead their shots and dodge. Hard bots react fastest and aim best.

**Each bot has a personality**, shown next to its name on the scoreboard:

| Bot | What it does |
|---|---|
| Runner | Goes for the flag and avoids fights. |
| Guard | Waits near its own flag, sets traps and chases thieves. |
| Hunter | Picks one enemy and keeps after them, even if it dies trying. Kill a hunter and it comes back for you. |
| Camper | Hides beside cover where you are likely to pass, then moves to a new spot. |
| All-rounder | Mixes attacking, fighting and defending as the match needs. |

## How to score

1. Drive over the enemy flag to pick it up.
2. Take it back to your team's flag ring. Your own flag must be home to score.
3. If your flag is missing, intercept the carrier and touch the dropped flag to return it.

Carrying the flag replaces the held pickup and blocks new pickups. Active effects finish normally. Press **Space** or click to drop the flag for a teammate. The previous carrier must wait one second to pick it back up. A wrecked carrier drops the flag on the spot. Dropped flags return automatically after 20 seconds. Flags that fall into the clouds go straight home. A returning flag needs 0.8 seconds to get home, and it counts as away until then.

The bar at the top shows where both flags are, and the line below it says what to do next, including why a carrier cannot score yet.

A match starts with a three-second countdown once both teams have a driver. The default match ends after **three captures** or **eight minutes**. A tie goes to **overtime**: the next capture wins, and after two minutes it is a draw. The results rank captures and flag returns above wrecks.

After a respawn you are protected for 2.5 seconds. Firing or taking a flag ends the protection early.

## Controls

| Action | Input |
| --- | --- |
| Accelerate, brake or reverse | **W** / **S** or **↑** / **↓** |
| Steer | **A** / **D** or **←** / **→** |
| Use a pickup | **Space**, **E**, **J**, or left click |
| Aim and throw | Hold the pickup button to preview the arc, then release |
| Show scoreboard | Hold **Tab** |
| Open or close emotes | **Q** or click **Emotes** |
| Send Hi, Nice, Haha, Oops, Help or GG | **1** through **6**, respectively |
| Respawn | **R** |
| Toggle sound | **M** |
| Settings | **Esc** |

Forward and reverse reach the same speed. Hold the opposite direction to brake, then keep holding to change direction. Release **W** and hold **A** or **D** to steer as you coast to a stop. Steering slides the kart on its own. Tap a steering key for a small correction, or straighten up to get your grip back. Hold **W+D** or **W+A** on open ground for a [tight circle](docs/showdown/turn.png) a little over two kart lengths across.

Choose a reaction from the [emote menu](docs/showdown/emote.png) or use its key on the number row (**1** to **=**), from "Khel khatam!" to "GG!". It appears above your kart for 2.5 seconds. You can send another when it disappears.

For debugging, enter `super user` as your name. The start screen then asks for the password (`super user`) and a nickname, which is the only name other players see. The emote menu then hands you any weapon. A panel on the left shows live FPS, ping, jitter, late updates, prediction corrections and server load, and names the likeliest cause of uneven movement. The game's connection resends lost packets by itself, so packet loss shows up there as late updates. A shot is drawn on the shooter's screen at once. If the server refuses it, it tells the shooter and the shot disappears again. On an uneven connection the other karts are drawn up to 200 ms in the past instead of 32, so they keep moving evenly. Set `SUPER_PASSWORD` on the server to use another password.

Press **Esc** to change volume, graphics quality, frame rate, chase camera distance, camera shake and the minimap. **Frame rate** is **60** unless you choose **Max**, which draws on every refresh of your screen. **Ping and FPS** shows both numbers at the top left while you play. Choices are saved in your browser. The match keeps running while the window is open.

### Spectating

Click **Spectate** on the start screen, or switch from the settings window during a match. A bot takes your slot if bots are on. Press **←** / **→** to change driver and **C** to cycle through the driver, red base, blue base, and overhead cameras. Choose **Join match** in settings to drive again.

## Arenas

### Showdown

![Showdown from the red base with the central crossing and both bridges](docs/showdown/red-base.png)

![Overhead map of Showdown with red base on the left and blue base on the right](docs/showdown/overview.png)

Follow the yellow chevrons through the center. Each court has one outer purple bridge to the middle and one ramp up to the home deck. Look for the lightning emblem to find both. The red and blue routes sit on opposite sides of the arena.

**Watch the wrecks.** A smashed kart flies up, tumbles onto its side or roof and smokes. Drive into it to shove it around. It fades after six seconds. Wrecks never block shots or slow you down, and each player's screen moves its own copy.

**Take the tunnel.** Drive past either side of the central ramps to go under the crossing. The two passages meet in a [corridor below the middle](docs/showdown/tunnel.png), with four pickups inside. White arrows point to the nearest way out, and the minimap shows the route as a dotted line.

The big flag triangle is flat and level with the purple center podium. From the flag, point the rear of your kart at the [step between the pillars](docs/showdown/lip.png) and hold **S** or **↓** to back onto the deck. You can also back onto the small side triangles from the court. The tall sides of the flag platform stay solid.

Showdown is a fan reconstruction based on gameplay recordings. Distances, elevations, hidden geometry, and pickup locations are estimates. The [arena notes](docs/showdown/arena.md) compare the local map with the recordings and explain how to repeat the driving tests.

### Stormspire Isles

Jump pads connect floating islands, and blue chevrons give a speed boost. To switch arenas, stop the server, run the command below, and refresh each player's browser.

```bash
ARENA=stormspire npm start
```

## Pickups

Drive through a **?** box with an empty slot. The kart shows the equipped weapon, except for Mines, Spiky-Go-Round, Invincibility, the Fake Loot Box and the Airstrike. Those stay secret until used. The circular icon shows the remaining groups, rounds, mines or seconds where applicable. One press starts the entire sequence. For lobbed shots, hold to aim and release to fire.

![The twelve pickup badges: nuke, rockets, snowballs, bullets, machine gun, mine, spikes, dynamite, cannonballs, invincibility, fake loot box and sentry](docs/showdown/pickups.png)

The Airstrike's badge: ![three red rockets diving at a red target](public/icons/airstrike.png) and the Sonic Slash's: ![a katana with a round guard](public/icons/slash.png)

These are the current Inner Karts settings against a kart with **100 HP**. The figures assume direct hits without protection. Splash damage decreases with distance and walls block it. Health is always a whole number. Friendly fire is off.

| Pickup | Item ID | Effect |
| --- | --- | --- |
| Nuke | `heavy` | One direct hit kills. Has the [widest blast](#blasts). The wrecked kart explodes and takes nearby teammates with it. |
| Rockets | `rocket` | Three rockets that spread out over distance. One direct hit kills. Splash deals 10 to 25. |
| Snowball Blaster | `frost` | Three shots, 7 damage each, reaching about 60 units. Touch a frozen opponent within three seconds to shatter them. Also knocks an active Spiky-Go-Round off. |
| Bullets | `burst` | Nine groups of three, 13 damage per bullet. Three full groups kill. Steer between groups. |
| Machine Gun | `minigun` | Tracks the nearest visible enemy within 32 units. Uses 175 rounds at 50 per second, whether or not there is anyone to hit. With no enemy in range and in view, the barrels only spin. Deals about 42 damage per second. |
| Mines | `mine` | Drops three mines 0.2 seconds apart. One armed mine kills on contact. Friendly mines are green and do not blink. |
| Spiky-Go-Round | `orbit` | Five rotating spikes kill on contact for six seconds. Adds 10% speed and acceleration and reduces nonlethal base damage by 10%. |
| Lob-Grenuke | `sticky` | A proximity mine. Sticks to whatever it hits, ground or wall, and stays silent for 3 seconds. Then it ticks for 2.5 more and goes off by itself. Flies up to 95 units, 5% less than the cannon. Auto-launches after 0.88 seconds of aiming. A direct hit explodes at once and kills. An enemy who drives into it dies. One speeding away from it sets it off too, but takes less the further it got. Its [blast](#blasts) is 69% as wide as the Nuke's. |
| Cannonballs | `cannon` | Four balls fire 0.15 seconds apart and walk outward, the last landing at the aimed range. One direct hit kills. [Blasts](#blasts) from one volley do not add up: each kart takes the strongest. Tap for a close shot or hold up to 0.88 seconds for maximum range, then release. Steer through the volley to spread the impacts. |
| Invincibility | `shield` | For five seconds, adds 12% speed and acceleration, blocks damage and knockback and kills opponents on contact. Spawn protection only blocks incoming hits. |
| Fake Loot Box | `decoy` | Drops a box behind you that wrecks any enemy who drives into it. Look for the skull in place of the question mark. Your own team's boxes are green. |
| Lob Sentry | `sentry` | Throw a ball that unfolds into a hovering gun. For ten seconds it tracks the nearest visible enemy with the Machine Gun's range and damage. Friendly sentries are green, enemy ones red. |
| Airstrike | `airstrike` | Throw a flare. Its aim moves out 10% slower than other lobs. A red circle shows where it will land while you aim. After 0.35 seconds, 30 rockets rain on the area for 1.5 seconds. Red lines on the ground mark the area and each spot about to be hit. A rocket deals 37, so three kill. The area is twice as large as the marked circle around a flag. Roofs give cover. |
| Sonic Slash | `slash` | Your kart vanishes in a flash and comes out four kart lengths ahead. Kills every enemy on the straight line between, however many. The line is about one kart wide, measured to the middle of their kart, so aim well. Nothing can hit you during the 0.14 seconds you are gone, so it also works as a dodge. Follows ramps and stops at walls, and cuts up and down slopes to any kart standing in plain sight on the line. |

### Blasts

Cannonballs deal damage in three rings, measured from the kart's body:

| Blast | 100 damage | 76 damage | 44 damage |
| --- | --- | --- | --- |
| Cannonballs | up to 1.1 units | up to 3.5 | up to 6.8 |

The Lob-Grenuke kills up to 2.1 units from the body, then fades to 50 damage at 5 units, 20 at 6.4 and 5 at 9.

The Nuke has no steps. It kills up to 3 units from the body, then fades to 45 damage at 7.7 units and 10 at 13. Height counts half, and the blast climbs walls: hit the side of the flag platform from below to hurt karts near its edge, even behind a rail.

All lobs share one range. A tap lands about 1.5 kart lengths away and passes over a kart right in front of you. A full hold carries from the tip of a flag platform to the first purple diamond in the middle of Showdown. While you aim, a curved arrow follows the start of the throw. A full throw takes 1.13 seconds to land. It grows at the same pace whatever is ahead. Only the Airstrike marks its landing, and it comes down there whatever stands in between.

Karts tilt with ramps, and every straight shot leaves along the tilted kart. Lobs ignore the tilt: only the heading and the charge aim them, so ramps and edges never swing the throw. Stop with up to half the kart over an edge and it balances there, nose down, for an angled shot. Arrive too fast and its weight carries it over. The nose alone sets the direction: straight shots never bend, so one fired nose down hits the ground ahead. Shots keep the forward speed of the kart that fires them, so a moving kart never outruns its own lob. The aim preview includes this.

Pickups come in three tiers. Every item in a tier is equally likely.

| Tier | Pickups | Chance each |
| --- | --- | --- |
| Common | Rockets, Bullets, Machine Gun | 15.6% |
| Uncommon | Cannonballs, Lob-Grenuke, Lob Sentry, Nuke, Snowball Blaster, Mines, Spiky-Go-Round, Fake Loot Box, Sonic Slash | 5.2% |
| Rare | Invincibility, Airstrike | 3.2% |

See the [Showdown tuning notes](docs/showdown/arena.md#combat-and-movement) for ranges, video timings and estimates.

## Playing over a slow connection

Your browser moves your kart and launches your shots at once. The server then catches each shot up by the time the message took, at most 0.3 seconds, and judges it against the karts you saw. Impacts are drawn on contact. Health and wrecks are always decided by the server, so they can follow a moment later when you are the one being hit. A server closer to the players shortens that wait.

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
| `BOT_LEVEL` | `normal` | Bot difficulty in the quick match: `easy`, `normal` or `hard`. |
| `CAPTURE_LIMIT` | `3` | Captures needed to win. |
| `MATCH_SECONDS` | `480` | Match duration in seconds. |
| `OVERTIME_SECONDS` | `120` | Longest overtime after a tie. `0` ends a tied match as a draw. |
| `COUNTDOWN_SECONDS` | `3` | Countdown before each match. `0` also skips waiting for both teams. |
| `FLAG_RETURN_SECONDS` | `20` | How long a dropped flag lies there before it goes home. |
| `ITEMS` | All 14 | Comma-separated item IDs from the pickup table. |
| `PORT` | `3000` | Shared HTTP and WebSocket port, on every address of the machine. |
| `PRESET` | Unset | `showdown` sets a 20-capture limit, 15-minute matches, and bots off. |
| `SUPER_PASSWORD` | `super user` | Password for the `super user` debugging name. |
| `STATIC_DIR` | `.` | Directory that holds `public/`, `shared/` and `node_modules/three/build/`. The Docker image sets it. |
| `MANUAL_CLOCK` | Unset | Tests only. With `1`, time stands still until a test steps it, so nobody can play. |
| `SEED` | Unset | Tests only. With `MANUAL_CLOCK=1`, fixes the dice of every match. |

**`ARENA` selects the map. `PRESET` changes match rules.** Explicit values for `BOTS`, `CAPTURE_LIMIT`, and `MATCH_SECONDS` override the preset. A value the server cannot use falls back to the default, except a `PORT` that is no port, which stops it with a message.

## Development

The Rust server owns movement, collisions, weapons, and scoring. It runs the match 128 times per second and sends each browser 64 updates per second. The browser sends one drive command per step, predicts its own kart with the same step, and replays unacknowledged commands when an update arrives. The rates live in [shared/net.js](shared/net.js).

The rules exist twice. The JavaScript in [shared/](shared/) is what the browser predicts with, and it is where every rule is written down. [sim/](sim/) is the same game in Rust, as a library with no network and no clock. [server/](server/) puts HTTP, WebSockets and the clock around it. The Rust side does not read `shared/*.js`: it embeds an export of the arenas and rule tables ([sim/data/](sim/data/)), and its tests replay recordings of what the JavaScript answers ([sim/tests/golden/](sim/tests/golden/)).

| Command | Purpose |
| --- | --- |
| `npm test` | Build the Rust server, then run the Node tests: routes, movement prediction, combat, flag captures, and Kart Scope. |
| `npm run test:rust` | Run the Rust tests (`cargo test -j 3`), which replay the recordings. |
| `npm run test:all` | Both of the above. |
| `ARENA=stormspire npm test` | Run applicable tests on Stormspire Isles. |
| `npm run golden` | Export `sim/data` and record `sim/tests/golden` again from `shared/*.js`. |
| `SEED=11 npm run simtest -- 600` | Simulate ten minutes of 4v4 bot play and report captures, deaths, and item use. |
| `RED=hard BLUE=easy npm run simtest -- 600` | Play two bot levels against each other. |
| `npm run icons` | Redraw the pickup badges from the weapon models. Needs Chrome. |
| `node docs/showdown/check-scale.mjs` | Check camera framing and measure acceleration and coasting. |

The Node tests start the real server binary on a manual clock and drive the browser's own prediction, shot and clock code against it. A missing binary, or one older than the Rust sources, is an error and not a skipped test.

**To change a rule**, edit `shared/*.js`, make the same change in `sim/`, run `npm run golden`, then run both test suites. [tools/export-rules.mjs](tools/export-rules.mjs) writes `sim/data` and [tools/export-golden.mjs](tools/export-golden.mjs) writes the recordings. [tests/export.test.js](tests/export.test.js) fails while either is out of date.

Some recordings cannot be made again. The match transcripts and the bot recordings were taken from the Node server this one replaced, and they are kept as they are. [tools/export/frozen.mjs](tools/export/frozen.mjs) lists them and [tools/export/retired/](tools/export/retired/README.md) keeps their recorders and says which commit they ran on. The Rust tests that replay them now guard the Rust game against changing by accident.

Rendering is capped at 1.5x pixel density. If frames run slow, the game lowers its resolution in steps and halves the shadow refresh rate.

### Project layout

| Location | What lives there |
| --- | --- |
| [public/js/](public/js/) | Three.js rendering, cameras, input prediction, HUD, and audio |
| [server/](server/) | The Rust server around the game: HTTP, WebSockets, rooms, the 128-tick clock, and the `simtest` tool |
| [sim/](sim/) | The game in Rust: match phases, flags, combat, bots, and the recordings its tests replay |
| [shared/](shared/) | The rules in JavaScript: arena layouts, collision queries, kart physics, flag rules, item definitions, and network rates |
| [tools/](tools/) | Exports the rules and recordings for `sim/`, and renders the pickup badges |
| [tests/](tests/) | Node tests for the browser code, the running server, and the recording extension |
| [docs/showdown/](docs/showdown/) | Map previews, reference frames, and the [illustrated recording study](docs/showdown/Showdown-guide.pdf) |
| [extension/](extension/README.md) | Kart Scope, an optional Chrome extension for recording and reviewing Smash Karts gameplay |

### Docker deployment

```bash
docker build -t innerkarts .
docker run --rm -p 3000:3000 innerkarts
```

The [Dockerfile](Dockerfile) compiles the server in release mode and leaves a small image with the binary, `public/`, `shared/` and three.js. Node is not in it. The server listens on `PORT` and stops cleanly on `SIGTERM`. The image has no shell, so it carries no health check of its own: point your platform's check at [GET /health](http://localhost:3000/health).

One server hosts the quick match and up to 40 created games, all on the same arena. Match state lives in memory and resets when the process restarts. If you use a reverse proxy, enable WebSocket upgrades on the same port as HTTP.
