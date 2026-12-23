# Inner Karts

A multiplayer **Capture the Flag** kart game that runs in your browser. Race across floating arenas, pick up weapons, and bring the enemy flag home. Start a match solo with bots or invite friends to join the same server.

**2 arenas** · **14 pickups and a portal gun** · **4v4 by default** · **Three.js, Node.js and WebSockets**

![A blue kart carrying the red flag home on Showdown, with a teammate ahead and an enemy closing in from the right](docs/showdown/gameplay.jpg)

*In-game screenshot.*

![Red and blue Inner Karts racers, shown from the front and rear](docs/showdown/racers.png)

*Offline render of the two team karts.*

[Quick start](#quick-start) · [Garage](#customize-your-kart) · [Controls](#controls) · [Arenas](#arenas) · [Pickups](#pickups) · [Server settings](#server-settings) · [Development](#development)

## Quick start

Use Node.js 18.11 or newer, npm, and a desktop browser with WebGL support. From the project root, run

```bash
npm ci
npm start
```

Open [localhost:3000](http://localhost:3000), enter a name, choose **Auto**, **Red**, or **Blue**, and click **Play**. Bots fill empty team slots. The game starts muted: click the speaker on the start screen or press **M** for sound. Press **Ctrl+C** in the terminal to stop the server. It restarts by itself when the game's code changes. Refresh the browser afterwards.

**Play with friends on the same network.** Start the server on one computer and share the address printed beside `LAN`. Everyone who opens that address joins the same match.

## Customize your kart

![The start screen with a blue kart on its podium, the garage below it and the match card on the right](docs/showdown/menu.jpg)

![Searching the garage for food, next to the settings for a new game](docs/showdown/garage.png)

Karts are always painted in their team's color, so you can tell friends from enemies. Everything else is up to you. All karts handle the same way.

- **Presets** has 50 ready-made karts in three groups: **Memes** (Khel Khatam, Skibidi, Stonks, Jugaad), **Pride** and **Classics** (Rally, Pizza Night, Donut Shop).
- **Driver**, **Kart**, **Wheels** and **Flag** let you mix your own: hats, funny faces, noses, tails, side pods, hood art, trim, wheels and a small flag for the back of the kart, with countries, Pride flags and funny faces.
- **Search** finds any kart or part by name or theme, such as "gold", "animals" or "countries". Click a section's title to fold it away. Once you have tried a few, the last five are under **Recently used** in **Presets**.
- **Surprise me** picks random parts.
- **Save** keeps the current kart under a name, at the top of **Presets**. You can keep 24. They are stored in this browser only.

On the **Image** tab, click **+ Add image** or drop a PNG, JPG or WebP file up to 5 MB onto the preview. **Sticker** puts it on the hood and helmet. **Wrap** blends it into the painted panels. Use **Replace** to change it or **×** to remove it.

The browser saves your choices locally. Drivers and spectators receive a 48 × 48 pixel copy when you join as a driver. The original file stays on your device. Simple, high-contrast artwork works best.

**Create a game with your own rules.** Choose **Create game** on the start screen, set the bot difficulty, number of bots, captures to win and match length, then share the invite link. Teams stay as even as possible as people join. Everyone can pick the same side and play against the bots. The link expires ten minutes after the last person leaves, or when the server restarts.

**Bots come in four levels.** Easy bots react slowly and miss traps. Normal bots lead their shots and dodge. Hard bots, the default, react fast and aim well. Extreme bots drive the same karts but play as a team: they share what they see, rush the flag together, escort whoever has it and meet raiders on the way in.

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

Carrying the flag replaces the held pickup and blocks new pickups. Active effects finish normally. A carrier drives 8% slower and turns slightly wider until the flag is gone. Press **Space** or click to drop the flag for a teammate. The previous carrier must wait one second to pick it back up. A wrecked carrier drops the flag on the spot. Dropped flags return automatically after 20 seconds. Flags that fall into the clouds go straight home. A returning flag needs 0.8 seconds to get home, and it counts as away until then.

![The scoreboard during a match against Extreme bots](docs/showdown/scoreboard.jpg)

The bar at the top shows where both flags are, and the line below it says what to do next, including why a carrier cannot score yet.

A match starts with a three-second countdown once both teams have a driver. The default match has no time limit and ends after **ten captures**. If you set a match length, a tie goes to **overtime**: the next capture wins, and after two minutes it is a draw. The results rank captures and flag returns above wrecks.

When you are wrecked, the camera shows the view from the kart that did it while a countdown runs to your respawn, three seconds later. After a respawn you are protected for 2.5 seconds. Firing or taking a flag ends the protection early.

## Controls

| Action | Input |
| --- | --- |
| Accelerate, brake or reverse | **W** / **S** or **↑** / **↓** |
| Steer | **A** / **D** or **←** / **→** |
| Drift | Hold **Shift** while accelerating and steering |
| Use a pickup | **Space**, **E**, **J**, or left click |
| Aim and throw | Hold the pickup button to preview the arc, then release |
| Show scoreboard | Hold **Tab** |
| Open or close emotes | **Q** or click **Emotes** |
| Send an emote | **1** through **=** on the number row |
| Respawn | **R** |
| Toggle sound | **M** |
| Settings | **Esc** |

Forward and reverse reach the same speed. Hold the opposite direction to brake, then keep holding to change direction. Release **W** and hold **A** or **D** to steer as you coast to a stop. Steering slides the kart on its own. Hold **Shift** in a turn to drift: the kart swings into a wide diagonal slide and gives up about a seventh of its speed, far less than a tight turn costs. Tap a steering key for a small correction, or straighten up to get your grip back. Hold **W+D** or **W+A** on open ground for a [tight circle](docs/showdown/turn.png) about two kart lengths across.

Choose a reaction from the [emote menu](docs/showdown/emote.png) or use its key on the number row (**1** to **=**), from "Khel khatam!" to "GG!". It appears above your kart for 2.5 seconds. You can send another when it disappears.

For debugging, enter `super user` as your name. The start screen then asks for the password (`super user`) and a nickname, which is the only name other players see. The emote menu then hands you any weapon. A panel on the left shows live FPS, ping, jitter, late updates, prediction corrections and server load, and names the likeliest cause of uneven movement. The game's connection resends lost packets by itself, so packet loss shows up there as late updates. A shot is drawn on the shooter's screen at once. If the server refuses it, it tells the shooter and the shot disappears again. On an uneven connection the other karts are drawn up to 200 ms in the past instead of 66, so they keep moving evenly. Set `SUPER_PASSWORD` on the server to use another password.

Press **Esc** to change sound, volume, graphics quality, chase camera distance, camera shake and the minimap. Choices are saved in your browser. The match keeps running while the window is open.

### Spectating

Click **Spectate** on the start screen, or switch from the settings window during a match. A bot takes your slot if bots are on. Press **←** / **→** to change driver and **C** to cycle through the driver, red base, blue base, and overhead cameras. Choose **Join match** in settings to drive again.

## Arenas

### Showdown

![Showdown from the red base with the central crossing and both bridges](docs/showdown/red-base.png)

![Overhead map of Showdown with red base on the left and blue base on the right](docs/showdown/overview.png)

Follow the yellow chevrons through the center. Each court has one outer purple bridge to the middle and one ramp up to the home deck. Look for the lightning emblem to find both. The red and blue routes sit on opposite sides of the arena.

**Watch the wrecks.** A smashed kart flies up, tumbles onto its side or roof and smokes. Drive into it to shove it around. It fades after six seconds. Wrecks never block shots or slow you down, and each player's screen moves its own copy.

**Use the slopes.** Gravity works on the ground too. Flat out a kart does 28.8 units/s. A climb slows it to about 23, a long descent carries it to about 34, and a crest taken at speed is a jump. Brakes need more room downhill.

**Grab the corner boxes.** A **?** box sits in the middle of each of the four corner triangles beside the flags. Drive off the flag platform onto one, or reverse up its edge.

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

The Airstrike's badge: ![three red rockets diving at a red target](public/icons/airstrike.png), the Sonic Slash's: ![a katana with a round guard](public/icons/slash.png) and the Portal Gun's: ![a yellow portal ring around a small ray gun](public/icons/portal.png)

These are the current Inner Karts settings against a kart with **100 HP**. The figures assume direct hits without protection. Splash damage decreases with distance and walls block it. Health is always a whole number. Friendly fire is off.

| Pickup | Item ID | Effect |
| --- | --- | --- |
| Nuke | `heavy` | One direct hit kills. Has the [widest blast](#blasts). The wrecked kart explodes and takes nearby teammates with it. |
| Rockets | `rocket` | Three rockets that spread out over distance. One direct hit kills. Splash deals 10 to 25. |
| Snowball Blaster | `frost` | Three shots, 7 damage each, reaching about 60 units. Touch a frozen opponent within three seconds to shatter them. Also knocks an active Spiky-Go-Round off. |
| Bullets | `burst` | Nine groups of three, 13 damage per bullet. Three full groups kill. Steer between groups. |
| Machine Gun | `minigun` | Tracks the nearest visible enemy within 32 units. Uses 175 rounds at 50 per second, whether or not there is anyone to hit. With no enemy in range and in view, the barrels only spin. Deals about 42 damage per second. |
| Mines | `mine` | Drops three mines 0.2 seconds apart. One armed mine kills on contact. Friendly mines are green and do not blink. |
| Spiky-Go-Round | `orbit` | Five rotating spikes kill on contact for six seconds. Adds 30% speed and acceleration and reduces nonlethal base damage by 10%. |
| Lob-Grenuke | `sticky` | A proximity mine. Sticks to whatever it hits, ground or wall, and stays silent for 3 seconds. Then it ticks for 2.5 more and goes off by itself. Flies up to 95 units, 5% less than the cannon. Auto-launches after 0.88 seconds of aiming. A direct hit explodes at once and kills. An enemy who drives into it dies. One speeding away from it sets it off too, but takes less the further it got. Its [blast](#blasts) is 69% as wide as the Nuke's. |
| Cannonballs | `cannon` | Four balls fire 0.15 seconds apart and walk outward, the last landing at the aimed range. One direct hit kills. [Blasts](#blasts) from one volley do not add up: each kart takes the strongest. Tap for a close shot or hold up to 0.88 seconds for maximum range, then release. Steer through the volley to spread the impacts. |
| Invincibility | `shield` | For five seconds, adds 40% speed and acceleration, blocks damage and knockback and kills opponents on contact. Spawn protection only blocks incoming hits. |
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

Karts tilt with ramps, and every straight shot leaves along the tilted kart. Lobs ignore the tilt: only the heading and the charge aim them, so ramps and edges never swing the throw. Stop with up to half the kart over an edge and it balances there, nose down, for an angled shot. Arrive too fast and its weight carries it over. Rockets, the Nuke, bullets and snowballs fly dead straight along the nose and never follow the ground, so a ramp in the way stops them like a wall. A Lob-Grenuke sticks to the wall it hits, and a Lob Sentry bounces off and lands on the floor below. Shots keep the forward speed of the kart that fires them, so a moving kart never outruns its own lob. The aim preview includes this.

Pickups come in three tiers. Every item in a tier is equally likely.

| Tier | Pickups | Chance each |
| --- | --- | --- |
| Common | Rockets, Bullets, Machine Gun | 15.6% |
| Uncommon | Cannonballs, Lob-Grenuke, Lob Sentry, Nuke, Snowball Blaster, Mines, Spiky-Go-Round, Fake Loot Box, Sonic Slash | 5.2% |
| Rare | Invincibility, Airstrike | 3.2% |

### Perks

Play well, or have a run of bad luck, and you earn an item. It goes straight to your kart, or waits for up to a minute until your hands are free. Use it within 40 seconds.

| Perk | How to earn it |
| --- | --- |
| Hat-trick, Rampage, Unstoppable, Legendary | Wreck 3, 5, 8 or 12 enemies without being wrecked yourself. |
| Capture | Bring the enemy flag home. |
| Comeback | Be wrecked by enemies three times in a row without a wreck or capture of your own. Lives shorter than five seconds do not count. |

The **Portal Gun** only comes from perks. It makes one jump of up to 46 units straight ahead, through walls. A marker shows where you will come out. It never puts you beside a flag, in a base or off the road, and you cannot use it while carrying a flag. With no safe exit ahead it stays unused.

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
| `BOT_LEVEL` | `hard` | Bot difficulty in the quick match: `easy`, `normal`, `hard` or `extreme`. |
| `CAPTURE_LIMIT` | `10` | Captures needed to win. |
| `MATCH_SECONDS` | `0` | Match duration in seconds. `0` is no time limit. |
| `OVERTIME_SECONDS` | `120` | Longest overtime after a tie. `0` ends a tied match as a draw. |
| `COUNTDOWN_SECONDS` | `3` | Countdown before each match. `0` also skips waiting for both teams. |
| `FLAG_RETURN_SECONDS` | `20` | How long a dropped flag lies there before it goes home. |
| `ITEMS` | All 14 | Comma-separated item IDs from the pickup table. Turns perks off. |
| `PERKS` | `1` | Set to `0` to turn perks off. |
| `PORT` | `3000` | Shared HTTP and WebSocket port. |
| `PRESET` | Unset | `showdown` sets a 20-capture limit, 15-minute matches, and bots off. |

**`ARENA` selects the map. `PRESET` changes match rules.** Explicit values for `BOTS`, `CAPTURE_LIMIT`, and `MATCH_SECONDS` override the preset.

## Development

The Node.js server owns movement, collisions, weapons, and scoring. It updates the match 30 times per second, with two physics steps per update. The browser predicts local movement and replays unacknowledged inputs when a server update arrives.

| Command | Purpose |
| --- | --- |
| `npm test` | Test routes, movement prediction, combat, flag captures, and Kart Scope. |
| `ARENA=stormspire npm test` | Run applicable tests on Stormspire Isles. |
| `SEED=11 npm run simtest -- 600` | Simulate ten minutes of 4v4 bot play and report captures, deaths, and item use. |
| `RED=hard BLUE=easy npm run simtest -- 600` | Play two bot levels against each other. |
| `npm run icons` | Redraw the pickup badges from the weapon models. Needs Chrome. |
| `node docs/showdown/check-scale.mjs` | Check camera framing and measure acceleration and coasting. |

Rendering is capped at 1.5x pixel density. If frames run slow, the game lowers its resolution in steps and halves the shadow refresh rate.

### Project layout

| Location | What lives there |
| --- | --- |
| [public/js/](public/js/) | Three.js rendering, cameras, input prediction, HUD, and audio |
| [server/](server/) | HTTP and WebSocket server, match phases ([match.js](server/match.js)), flags ([flags.js](server/flags.js)), combat, bots, and simulation tools |
| [shared/](shared/) | Arena layouts, collision queries, kart physics, flag rules, and item definitions |
| [tools/](tools/) | Renders the pickup badges |
| [tests/](tests/) | Automated tests for the game and recording extension |
| [docs/showdown/](docs/showdown/) | Map previews, reference frames, and the [illustrated recording study](docs/showdown/Showdown-guide.pdf) |
| [extension/](extension/README.md) | Kart Scope, an optional Chrome extension for recording and reviewing Smash Karts gameplay |

### Docker deployment

```bash
docker build -t innerkarts .
docker run --rm -p 3000:3000 innerkarts
```

One server hosts the quick match and up to 40 created games, all on the same arena. Match state lives in memory and resets when the process restarts. If you use a reverse proxy, enable WebSocket upgrades on the same port as HTTP. The health check is [GET /health](http://localhost:3000/health).
