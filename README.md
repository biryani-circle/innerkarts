# Inner Karts

A multiplayer **Capture the Flag** kart game that runs in your browser. Race across floating arenas, pick up weapons, and bring the enemy flag home. Start a match solo with bots or invite friends to join the same server.

**2 arenas** · **16 pickups** · **4v4 by default** · **Three.js, Rust and WebSockets**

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

**Create a game with your own rules.** Choose **Create game** on the start screen, choose the weapons, set the number and kinds of bots, captures to win and an optional time limit, then share the invite link. **Lobs** fills the boxes with Cannonballs, Lob-Grenukes, Lob Sentries, Molotovs and Airstrikes, and **Melee** with Spiky-Go-Rounds, Invincibility, Sonic Slashes and Power Punches. **Randomizer** hands out every weapon with a different effect, see [Randomizer](#randomizer). With **Custom**, click a weapon to take it out or put it back. Teams stay as even as possible as people join. Everyone can pick the same side and play against the bots. The link expires ten minutes after the last person leaves, or when the server restarts.

**Every game has the trained CTF teams.** They split routes, escort a carrier on opposite sides, and send one hunter straight after the thief while others try to get ahead. Guards rotate through firing positions. Watch for “Cover me!” when a bot is hurt, or “Rematch!” when it comes back for a rival. Randomizer keeps the classic Hard bots.

The older bots are still in the code. `BOT_RL=0` brings back classic Hard, and `BOT_LEVEL=easy` or `BOT_LEVEL=normal` puts one of the two weaker levels in the quick match. [Train and benchmark the bots](docs/ctf-bots.md).

**Each bot has a personality**, shown next to its name on the scoreboard:

| Bot | What it does |
|---|---|
| Runner | Goes for the flag and avoids fights. |
| Guard | Waits near its own flag, sets traps and chases thieves. |
| Hunter | Picks one enemy and keeps after them, even if it dies trying. Kill a hunter and it comes back for you. |
| Camper | Hides beside cover where you are likely to pass, then moves to a new spot. |
| All-rounder | Mixes attacking, fighting and defending as the match needs. |

## Randomizer

Every loot box gives you a weapon that does something else than usual. Each weapon has one to three mixes, and each pickup draws one of them. The badge shows its name and what it does. The shots look like what they do, or carry a colored glow. A mixed nuke still kills within 5 units of where it hits. The three Lob Sentries of a Lob Sentry Grenuke last 5 seconds instead of 10.

| Weapon | Mixes |
|---|---|
| Nuke | **Airstrike Nuke**: calls five airstrikes where it hits<br>**Grenuke Burst**: throws out five Lob-Grenukes |
| Rockets | **Freeze Rockets**: freeze everyone near the hit<br>**Fire Rockets**: set the ground on fire |
| Snowball Blaster | **Fireball Blaster**: burn karts and the ground ahead of them |
| Bullets | **Flying Punches**: nine boxing gloves · steer the burst<br>**Freeze Bullets**: freeze everyone near the hit |
| Machine Gun | **Flamethrower**: auto-targets · sets karts on fire<br>**Freeze Ray**: auto-targets · frostbite, then ice |
| Mines | **Lob-Grenuke Mines**: drop behind you<br>**Loot Box Mines**: drop fake loot boxes behind you |
| Spiky-Go-Round | **Nuke-Go-Round**: five nukes · ram opponents<br>**Airstrike-Go-Round**: five airstrikes · ram opponents |
| Lob-Grenuke | **Boxing Grenuke**: punches everyone near it away<br>**Lob Sentry Grenuke**: goes off into three Lob Sentries |
| Cannonballs | **Airstrike Cannon**: carpet bombs the line you aim along<br>**Grenuke Cannon**: fires four Lob-Grenukes |
| Invincibility | **Burning Star**: leaves a trail of fire<br>**Grenuke Star**: leaves Lob-Grenukes behind |
| Fake Loot Box | **Lob Sentry Box**: cracks open when someone is near<br>**Ice Box**: cracks open when someone is near |
| Lob Sentry | **Boxing Sentry**: keeps punching karts back<br>**Snow Sentry**: fires snowballs |
| Airstrike | **Nuke Strike**: ten nukes fall from the sky<br>**Firestorm**: fire falls from the sky |
| Sonic Slash | **Triple Slash**: three slashes, one after another |
| Molotov | **Frost Molotov**: frostbite · then frozen solid<br>**Bottle of Mines**: scatters seven mines |
| Power Punch | **Mine Punch**: everyone they knock into drops your mines too<br>**Airstrike Punch**: rockets fall on everyone it sends flying |

Going into the ice of a Frost Molotov gives you frostbite: your kart turns blue and drives at about half speed until three seconds after you are out. Stay for 0.6 seconds and you are frozen solid until the ice is gone, 4.5 seconds after it landed. The Freeze Ray does the same after 0.8 seconds of hits, for two seconds. The Flamethrower deals 60% of the Machine Gun's damage and keeps its target burning, the Freeze Ray deals 40%. A fireball takes 45 health at once and lights the ground just ahead of the kart it hits, so whoever drives on goes through it.

**Effects of a mix jump over.** A kart that is burning, frozen, frostbitten or marked for rockets by a mix passes it on to every teammate it touches, and they pass it on in turn. With a mixed Power Punch, everyone the punched kart knocks away drops mines or gets rockets too, and so does whoever they knock away.

The Airstrike Cannon walks four small airstrikes out along the line you aim, 16 units apart. Airstrikes and fires from mixes are smaller than the real ones, except the Airstrike's own. The mixes are in `shared/mixes.js`.

## How to score

1. Drive over the enemy flag to pick it up.
2. Take it back to your team's flag ring. Your own flag must be home to score.
3. If your flag is missing, intercept the carrier and touch the dropped flag to return it.

Carrying the flag replaces the held pickup and blocks new pickups. Active effects finish normally. Press **Space** or click to drop the flag for a teammate. The previous carrier must wait one second to pick it back up. A wrecked carrier drops the flag on the spot. Dropped flags return automatically after 20 seconds. Flags that fall into the clouds go straight home. A returning flag needs 0.8 seconds to get home, and it counts as away until then.

The bar at the top shows where both flags are, and the line below it says what to do next, including why a carrier cannot score yet.

A match starts with a three-second countdown once both teams have a driver. The first team to **ten captures** wins, and there is no time limit. In a match with one, a tie goes to **overtime**: the next capture wins, and after two minutes it is a draw. The results rank captures and flag returns above wrecks.

When someone wrecks you, you see your wreck for two seconds and then follow the driver who did it. After three more seconds, press any button to respawn, or keep watching for as long as you like. If nobody else was involved, you can respawn after three seconds. Bots are back on the track at once.

After a respawn you are protected for 2.5 seconds. Firing or taking a flag ends the protection early.

## Controls

| Action | Input |
| --- | --- |
| Accelerate, brake or reverse | **W** / **S** or **↑** / **↓** |
| Steer | **A** / **D** or **←** / **→** |
| Use a pickup | **Space**, **E**, **J**, or left click |
| Arm a trade at the next box | **F** or **⇄** on touch screens |
| Aim and throw | Hold the pickup button to preview the arc, then release |
| Show scoreboard | Hold **Tab** |
| Open or close emotes | **Q** or click **Emotes** |
| Send Hi, Nice, Haha, Oops, Help or GG | **1** through **6**, respectively |
| Toggle sound | **M** |
| Show or hide the mini-map (off at first) | **N** |
| Game menu: change team, settings, spectate, leave | **Esc** |

**On a phone or tablet** the game shows thumb controls. Touch anywhere on the left and a stick appears there: push it to drive and steer, pull it down to reverse. The weapon circle on the right is the button: tap to use, hold to aim, release to throw. Emotes, scores and the game menu are at the top right, and after a wreck a tap puts you back. Holding the phone sideways shows the most. Android phones then fill the screen by themselves, on an iPhone add the page to the home screen for that.

Forward and reverse reach the same speed. Hold the opposite direction to brake, then keep holding to change direction. Release **W** and hold **A** or **D** to steer as you coast to a stop. Braking to change direction, either way, leaves a tenth of the steering until the kart stops, and it comes back over the next second. While it still rolls the old way it keeps steering that way, and the steering turns over as the kart does. Anything faster than normal driving, such as a boost, takes off when flat ground turns into a slope down. Steering slides the kart on its own. Tap a steering key for a small correction, or straighten up to get your grip back. Hold **W+D** or **W+A** on open ground for a [tight circle](docs/showdown/turn.png) about two kart lengths across.

Karts are heavy. They coast and slide a long way, and driving into another kart shoves it along, by how hard you hit it. Pushing off right next to one does not move it. Every hit on a wall lifts the wheels at that end, carries the kart up the wall and rolls it back, all by one formula from the speed straight into the wall. A tap only nudges it, a crash at full speed throws it up, and a glancing hit mostly slides along. That never carries it over a rail or onto a ledge. Driving into a slope throws the nose up the same way.

Choose a reaction from the [emote menu](docs/showdown/emote.png) or use its key on the number row (**1** to **=**), from "Khel khatam!" to "GG!". It appears above your kart for 2.5 seconds. You can send another when it disappears.

For debugging on your own computer, enter `super user` as your name. This login does not exist on Render. Set `DEBUG_TOOLS` to `1` or `0` to turn it on or off anywhere. The start screen then asks for the password (`super user`) and a nickname, which is the only name other players see. The emote menu (Q) then hands you any weapon. Its **Randomizer** tab has every mix, in any game. Press Q twice to get the last one again. Three kinds of enemies appear half a kart length in front of you: press E, then 1 for one that stands still, 2 for one that keeps driving straight on or 3 for one that follows you and bumps into you. Press E twice to get the last kind again. None of them shoots. K kicks every bot, and pressing it again brings the usual ones back. They stay until they are wrecked, up to eight at a time. A panel on the left shows live FPS, ping, jitter, late updates, prediction corrections and server load, and names the likeliest cause of uneven movement. The game's connection resends lost packets by itself, so packet loss shows up there as late updates. A shot is drawn on the shooter's screen at once. If the server refuses it, it tells the shooter and the shot disappears again. On an uneven connection the other karts are drawn up to 200 ms in the past instead of 32, so they keep moving evenly. Set `SUPER_PASSWORD` on the server to use another password.

Press **Esc** and choose **Switch to Blue** or **Switch to Red** to change sides in the middle of a match. You keep your numbers on the scoreboard, drop the flag if you have it, and start at your new base. Bots make up the difference. Without enough bots, you cannot join the side that already has more drivers. You can change sides once every five seconds.

The same window changes the overall volume, the sound effects and the engine sound on their own, graphics quality, chase camera distance, camera shake and the mini-map. **Ping and FPS** shows both numbers at the top left while you play. Choices are saved in your browser. The match keeps running while the window is open.

### Spectating

Click **Spectate** on the start screen, or switch from the settings window during a match. A bot takes your slot if bots are on. Press **←** / **→** to change driver and **C** to cycle through the driver, red base, blue base, and overhead cameras. Choose **Join match** in settings to drive again.

## Arenas

### Showdown

![Showdown from the red base with the central crossing and both bridges](docs/showdown/red-base.png)

![Overhead map of Showdown with red base on the left and blue base on the right](docs/showdown/overview.png)

Follow the yellow chevrons through the center. Each court has one outer purple bridge to the middle and one ramp up to the home deck. Look for the lightning emblem to find both. From that ramp, a shortcut runs around the outer side of the front pillar to the flag. It is so tight that a third of the kart hangs over the edge, so creep through. The red and blue routes sit on opposite sides of the arena.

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

Drive through a **?** box with an empty slot. The kart shows the equipped weapon, except for Mines, Spiky-Go-Round, Invincibility, the Fake Loot Box and the Airstrike. Those stay secret until used, though teammates see the field radio in the hand of a driver with an Airstrike. The circular icon shows the remaining groups, rounds, mines or seconds where applicable. One press starts the entire sequence. For lobbed shots, hold to aim and release to fire.

In standard CTF, press **F** or tap **⇄** within 1.5 seconds before reaching a box to trade a ready weapon. You keep one slot. The box draws a different weapon from the room's allowed items, so a trade can backfire. Firing cancels the request. Carriers cannot trade. If several eligible karts touch the same box on the same simulation tick, one wins at random and a second has a 25% chance to receive a pickup too. Randomizer keeps its original pickup rules.

![The twelve pickup badges: nuke, rockets, snowballs, bullets, machine gun, mine, spikes, dynamite, cannonballs, invincibility, fake loot box and sentry](docs/showdown/pickups.png)

The Airstrike's badge: ![three red rockets diving at a red target](public/icons/airstrike.png) and the Sonic Slash's: ![a katana with a round guard](public/icons/slash.png)

These are the current Inner Karts settings against a kart with **100 HP**. The figures assume direct hits without protection. Splash damage decreases with distance and walls block it. Health is always a whole number. Friendly fire is off.

| Pickup | Item ID | Effect |
| --- | --- | --- |
| Nuke | `heavy` | One direct hit kills. Has the [widest blast](#blasts). The wrecked kart explodes and takes nearby teammates with it. |
| Rockets | `rocket` | Three rockets that spread out over distance. One direct hit kills. Splash deals 10 to 25. |
| Snowball Blaster | `frost` | Three shots, 7 damage each, reaching about 61 units. Freezes for two seconds, and more hits do not make it longer. Cracks spread through the ice until it breaks open and lets the kart go. Touch a frozen opponent before that to shatter them. Also knocks an active Spiky-Go-Round off. |
| Bullets | `burst` | Nine groups of three, 13 damage per bullet. Three full groups kill. Steer between groups. |
| Machine Gun | `minigun` | Points at the nearest visible enemy within 33.6 units, even before you fire. Uses 175 rounds at 50 per second, whether or not there is anyone to hit. With no enemy in range and in view, the barrels only spin. Deals about 48 damage per second, so it kills in 2.1 seconds. |
| Mines | `mine` | Drops three mines 0.3 seconds apart. One armed mine kills on contact. Friendly mines are green and do not blink. |
| Spiky-Go-Round | `orbit` | Five rotating spikes kill on contact for five seconds. Adds 50% speed and acceleration, with bands of wind streaming off the back of the kart, and gives you up to two thirds of a second in the air off the top of ramps and onto slopes down, and reduces nonlethal base damage by 10%. |
| Lob-Grenuke | `sticky` | A proximity mine. Sticks to whatever it hits, ground or wall, and stays silent for 3 seconds. Then it ticks for 2.5 more and goes off by itself. A direct hit, or landing with a kart inside its lethal core, explodes at once and kills. An enemy who comes inside its lethal core, 2.71 units from their bodywork, sets it off and dies at once. One in the circle around that, where it still costs half their health or more, makes it beep, and it goes off 0.15 seconds later, so they usually get across hurt. Further out nobody sets it off. Both are spheres around it, measured to the nearest part of the kart, so on a wall it also catches karts above and below. It reaches around the edge of a platform, but not through walls and floors. Its [blast](#blasts) is 74% as wide as the Nuke's. |
| Cannonballs | `cannon` | Four balls fire 0.15 seconds apart and walk back in, the first landing at the aimed range and the last closest to you. They rise 20% higher than other lobs, which helps against karts on higher ground. One direct hit kills. [Blasts](#blasts) from one volley do not add up: each kart takes the strongest. Tap for a close shot or hold up to 0.7 seconds for maximum range, then release. The further you throw, the further apart they land: about 17 units at full range. Steer through the volley to spread them sideways too. |
| Invincibility | `shield` | For five seconds, adds 46% speed and acceleration, blocks damage and knockback and kills opponents on contact. Spawn protection only blocks incoming hits. |
| Fake Loot Box | `decoy` | Drops a box behind you that wrecks any enemy who drives into it. Look for the skull in place of the question mark. Your own team's boxes are green. |
| Lob Sentry | `sentry` | Throw a ball that unfolds into a hovering gun. It settles on ground and on low ledges, bounces off walls, and unfolds where the gun has room. For ten seconds it tracks the nearest visible enemy with 5% less damage and slightly less range than the Machine Gun. Friendly sentries are green, enemy ones red. |
| Airstrike | `airstrike` | Call it in by radio. A circle shows where it will land while you aim, and stays there for everyone from the call until the last rocket, even behind walls: green for your team, red for the enemy. After as long as a throw that far would take, 30 rockets rain on the area for 1.5 seconds, slanting in at 45 degrees from behind whoever called it in. Smaller circles in the same color mark each spot about to be hit. They fall more densely toward the middle, so karts driving along the edge or already speeding away usually survive. A rocket deals 37, so three kill. The area is twice as large as the marked circle around a flag. Roofs give cover. |
| Sonic Slash | `slash` | Your kart vanishes in a flash and comes out four kart lengths ahead. Kills every enemy on the straight line between, however many. The line is about one kart wide, measured to the middle of their kart, so aim well. Nothing can hit you during the 0.14 seconds you are gone, so it also works as a dodge. The blade beats a Spiky-Go-Round: one that is on the line, or whose spikes touch you within 0.3 seconds of coming out, is cut and you are not hurt. Coming out right on top of one kills you both. Follows ramps and stops at walls, and cuts up and down slopes to any kart standing in plain sight on the line. Straight shots that are already behind you when you slash lose you. |
| Molotov | `molotov` | A lob that sets the ground on fire where it breaks, 12.4 units around, for 7.9 seconds. That is 43% longer than a Lob-Grenuke lies there. The fire deals 20 at a time, and each hit comes sooner than the last. Standing still kills in 2.4 seconds, and overlapping fires add up, so two kill in half the time. Driving burns by distance, the same everywhere in the fire: a full speed pass kills from the middle out to about 85% of the way, one across the very edge leaves 14 health or more, and a kart the fire lands on burns less while it drives out, so it survives if it leaves at once. Whoever gets out keeps burning for 6 or 7 damage every half second, at a steady pace: once after just touching the fire, at most three times. Walls keep the fire out, and it never hurts your own team. A red rim marks an enemy's fire, a green one your team's. |
| Power Punch | `powerpunch` | A boxing glove on a spring that reaches 3.5 kart lengths past your nose. It is out for 0.28 seconds, turns with your kart and hits whatever it touches. The punch itself does no damage, but it throws every enemy it hits half a kart length into the air and far back, spins them on the way, by 60 degrees when the glove lands on their middle and up to 105 at an end, and they slide without grip or steering for up to 1.5 seconds. A punched kart knocks away any other enemy it slams into, with a little less force, and that one the next. On a ramp the punch goes upward and sends them about 2.5 kart lengths high, except down the ramp, where they are thrown straight back along the slope. Punched up a ramp, or into one from level ground, they are dragged along the slope instead and hop off its top. Slamming into a wall or another enemy hurts, by how hard they hit it, how far they flew and how far away you punched from. A wall that stands at an angle counts almost like one straight ahead: up to about 45 degrees it still wrecks from close by, at 60 it takes about 70, and only a glancing hit takes little. Punched right against a wall they are wrecked and thrown high into the air. After 20 units about half the damage is left, and from 40 units on hardly any. An enemy they slam into takes as much. Walls stop them, open edges do not. A wall or pillar that catches one end of the kart turns it back the other way, harder the further that end is from its middle. If they fall off, you get the wreck. Punching someone who is still flying from another punch shows as a combo in the feed: x2, x3 and so on. |

### Blasts

Damage is calculated from the distance to the kart's body, so every step further out hurts a little less.

A Cannonball kills up to 1.7 units from the body, then fades to 81 damage at 2.9 units, 55 at 5.5 and 41 at 7.

The Lob-Grenuke kills up to 2.7 units from the body. Outside that a formula sets the damage: 5 + 65 × ((9.66 − distance) / 6.95)^0.75. That is 70 right outside the core, 50 at 5.4 units, 27 at 8 and 5 at the edge, 9.7 units away. The bright ring of the explosion marks where it kills.

The Nuke kills up to 3 units from the body, then fades to 45 damage at 7.7 units and 10 at 13. Height counts half, and the blast climbs walls: hit the side of the flag platform from below to hurt karts near its edge, even behind a rail.

All lobs share one range, except that the Airstrike reaches 20% further and the Lob-Grenuke 5% less far. A tap lands just under two kart lengths away and passes over a kart right in front of you, though a Lob-Grenuke's blast still reaches it. Cannonballs start further out, so a tap needs a target at least 2.2 kart lengths away. A full hold carries from the tip of a flag platform to just past the first purple diamond in the middle of Showdown. While you aim, a curved arrow follows the start of the throw. An Airstrike has no arrow, only the circle where it lands. It is built from blocks: each quarter of the range you reach adds one and pushes the arrowhead out, while the throw goes exactly as far as you held for. The Lob-Grenuke's arrow does not rest at the quarters: it always shows the aim itself. The Airstrike's circle glides without stops, and it always lands where the circle is. A full throw takes 1.13 seconds to land, a Lob-Grenuke's 0.87, and an Airstrike at its longest 1.3. The aim starts moving out as soon as you press, moves at an even pace, and reaches full range after 0.7 seconds, whatever is ahead. That is for Cannonballs and the Lob Sentry. The others aim slower: a Molotov takes 0.82 seconds, a Lob-Grenuke 0.91, and an Airstrike, which goes further, 2.1: from 60% of its range on, its aim slows down more and more. Only the Airstrike marks its landing, and it comes down there whatever stands in between.

Karts tilt with ramps, and every straight shot leaves along the tilted kart. Lobs ignore the tilt: only the heading and the charge aim them, so ramps and edges never swing the throw. Stop with up to half the kart over an edge and it balances there, nose down, for an angled shot. Arrive too fast and its weight carries it over. The nose alone sets the direction: straight shots never bend, so one fired nose down hits the ground ahead. Shots keep the forward speed of the kart that fires them, so a moving kart never outruns its own lob. The aim preview includes this.

Your team's Airstrike circles and the rims of its fires are green, the enemy's are red. So are the Lob-Grenukes, Lob Sentries, rockets, nukes and Molotovs themselves. All blasts and impacts, cannonballs, bullets, turret fire, trails, smoke and flames look the same whoever fired them. Spectators see plain colors.

Pickups come in three tiers. Every item in a tier is equally likely, except the Power Punch, which comes up twice as often.

| Tier | Pickups | Chance each |
| --- | --- | --- |
| Common | Rockets, Bullets, Machine Gun | 13.5% |
| Uncommon | Cannonballs, Lob-Grenuke, Lob Sentry, Nuke, Snowball Blaster, Mines, Spiky-Go-Round, Fake Loot Box, Sonic Slash, Molotov, Power Punch | 4.5%, Power Punch 9% |
| Rare | Invincibility, Airstrike | 2.8% |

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
| `BOT_LEVEL` | `hard` | Bots in the quick match: `hard` for the trained teams, or the older `easy` and `normal`. |
| `BOT_RL` | `1` | Set to `0` to use classic Hard bots in both quick and private games. |
| `CAPTURE_LIMIT` | `10` | Captures needed to win. |
| `MATCH_SECONDS` | `0` | Match duration in seconds. `0` is no time limit. |
| `OVERTIME_SECONDS` | `120` | Longest overtime after a tie. `0` ends a tied match as a draw. |
| `COUNTDOWN_SECONDS` | `3` | Countdown before each match. `0` also skips waiting for both teams. |
| `FLAG_RETURN_SECONDS` | `20` | How long a dropped flag lies there before it goes home. |
| `ITEMS` | All 16 | Comma-separated item IDs from the pickup table. |
| `PORT` | `3000` | Shared HTTP and WebSocket port, on every address of the machine. |
| `PRESET` | Unset | `showdown` sets a 20-capture limit, 15-minute matches, and bots off. |
| `DEBUG_TOOLS` | `1`, on Render `0` | `1` allows the `super user` debugging login, anything else turns it off. Left out, it is on, except where `RENDER` is set, as it is on Render. |
| `SUPER_PASSWORD` | `super user` | Password for the `super user` debugging name. |
| `STATIC_DIR` | `.` | Directory that holds `public/`, `shared/` and `node_modules/three/build/`. The Docker image sets it. |
| `MANUAL_CLOCK` | Unset | Tests only. With `1`, time stands still until a test steps it, so nobody can play. |
| `SEED` | Unset | Tests only. With `MANUAL_CLOCK=1`, fixes the dice of every match. |

**`ARENA` selects the map. `PRESET` changes match rules.** Explicit values for `BOTS`, `CAPTURE_LIMIT`, and `MATCH_SECONDS` override the preset. A value the server cannot use falls back to the default, except a `PORT` that is no port, which stops it with a message.

## Development

The Rust server owns movement, collisions, weapons, and scoring. It runs the match 60 times per second and sends each browser an update after every step. The browser sends one drive command per step, predicts its own kart with the same step, and replays unacknowledged commands when an update arrives. The rates live in [shared/net.js](shared/net.js).

The rules exist twice. The JavaScript in [shared/](shared/) is what the browser predicts with, and it is where every rule is written down. [sim/](sim/) is the same game in Rust, as a library with no network and no clock. [server/](server/) puts HTTP, WebSockets and the clock around it. The Rust side does not read `shared/*.js`: it embeds an export of the arenas and rule tables ([sim/data/](sim/data/)), and its tests replay recordings of what the JavaScript answers ([sim/tests/golden/](sim/tests/golden/)).

| Command | Purpose |
| --- | --- |
| `npm test` | Build the Rust server, then run the Node tests: routes, movement prediction, combat, flag captures, and Kart Scope. |
| `npm run test:rust` | Run the Rust tests (`cargo test -j 3`), which replay the recordings. |
| `npm run test:all` | Both of the above. |
| `ARENA=stormspire npm test` | Run applicable tests on Stormspire Isles. |
| `npm run golden` | Export `sim/data` and record `sim/tests/golden` again from `shared/*.js`. |
| `npm run reference` | Record again what the retired Node server's bots answer, for the Rust bots to be held to. |
| `npm run bless` | Record the whole games again from the Rust game, after a change that was meant to change them. |
| `SEED=11 npm run simtest -- 600` | Simulate ten minutes of 4v4 bot play and report captures, deaths, and item use. |
| `RED=hard BLUE=easy npm run simtest -- 600` | Play two bot levels against each other. |
| `RANDOMIZER=1 ITEMS=rocket,molotov npm run simtest -- 600` | The same with the Randomizer on, and with only some weapons in the loot boxes. |
| `npm run icons` | Redraw the pickup badges from the weapon models. Needs Chrome. |
| `node docs/showdown/check-scale.mjs` | Check camera framing and measure acceleration and coasting. |

The Node tests start the real server binary on a manual clock and drive the browser's own prediction, shot and clock code against it. A missing binary, or one older than the Rust sources, is an error and not a skipped test.

**To change a rule**:

1. Edit `shared/*.js`, and make the same change in `sim/`.
2. `npm run golden`. [tools/export-rules.mjs](tools/export-rules.mjs) writes `sim/data`, and [tools/export-golden.mjs](tools/export-golden.mjs) records again what `shared/` answers. [tests/export.test.js](tests/export.test.js) fails while either is out of date.
3. `npm run reference` records again what the bots of the retired Node server answer on the new rules. It takes that server out of git, so it needs a full clone.
4. `npm run test:rust`. The Rust game must now agree with all of the above. What still fails are the recorded games, which is the point of them: a game recorded under the old rules is not played the same under the new ones.
5. `npm run bless` records those games again from the Rust game, and says what happened in each. Read the diff of `sim/tests/golden/transcript-*` before committing it: it should show the change you made and nothing else. If a test then says that a recording no longer shows what it is there to show (no capture, say), pick another seed as the message tells you.
6. `npm run test:all`, and once more with `ARENA=stormspire`.

There are three kinds of recording in [sim/tests/golden/](sim/tests/golden/), and [tools/export/recordings.mjs](tools/export/recordings.mjs) lists the two that `npm run golden` does not write:

| Recording | Written by | The reference is |
| --- | --- | --- |
| `js`, `rules`, `surfaces-*`, `physics-*`, `drive-*`, `weapons-*`, `lines-*` | `npm run golden` | the JavaScript in `shared/` |
| `bots-*`, `brains-*` | `npm run reference` | the bots of the Node server this one replaced, taken out of git and run on today's `shared/`. [tools/export/retired/](tools/export/retired/README.md) says from which commit, and what to do once the Rust bots are meant to differ |
| `transcript-*` | `npm run bless` | the Rust game itself. Seven whole games, message for message ([sim/tests/transcript.rs](sim/tests/transcript.rs)): they prove nothing about the rules, and guard the game against changing by accident. [tests/server-game.test.js](tests/server-game.test.js) plays one of them to the server binary |

Rendering is capped at 1.5x pixel density. If frames run slow, the game lowers its resolution in steps and halves the shadow refresh rate.

### Project layout

| Location | What lives there |
| --- | --- |
| [public/js/](public/js/) | Three.js rendering, cameras, input prediction, HUD, and audio |
| [server/](server/) | The Rust server around the game: HTTP, WebSockets, rooms, the 60-tick clock, and the `simtest` tool |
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
