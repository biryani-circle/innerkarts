# Showdown in Inner Karts

Run `npm start`, open [localhost on port 3000](http://localhost:3000) and select **Play**. Press **C** once for red base, twice for blue and three times for the overhead view. Press it again to drive with the chase camera. The match runs in every view.

The arena images below are offline renders of the game's static Three.js mesh. The browser adds karts, flags, pickups, clouds, lighting and the HUD.

## Drive the map

![The complete arena seen from above](overview.png)

- **Start at either base.** Drive between the front columns, across the checkered strip and onto the pointed flag platform. You can drop to the orange court from here. Use the side ramps by the rear columns to climb back up.
- **Take the middle.** Follow the yellow chevrons on either side of the divider. Use the low passages along either side for a shortcut across the courts, or climb the purple ramp and steer around the low diamond. Cut between the two tall striped walls or circle around their ends.
- **Flank.** At the circular lightning crest, turn out onto the raised bridge. The halfway junction leads toward the middle. Continuing across takes you behind the opposite triangular cover.
- **Return with the flag.** The climb back onto your deck is beside the striped pillars. Drive to your flag ring while your own flag is home.

## Compare with the recording

| Recorded view | Local geometry |
| --- | --- |
| ![Red base camera from the recording](frames/M2.jpg) | ![Red base geometry](red-base.png) |
| ![Looking down the flag apron](frames/K45.1.jpg) | ![Looking across the red flag apron](gate.png) |

The recordings establish the visible features and their relative positions. The design mirrors the two courts. Hidden corners, wall heights, bridge turns, exact pickup positions and distances are estimates. The lightning crest and items belong to Inner Karts. The [original guide](Showdown-guide.pdf) includes the camera fits and weapon reference frames.

## Measurements and gameplay

One kart width is 2.72 world units, measured across the outside of the rear tires. Coordinates in the layout file use that width. Red is on negative X and blue on positive X.

| Feature | In kart widths |
| --- | --- |
| Flag centers | X = ±55, height 1.75 |
| Flag approach | A gentle slope from absolute X 61 to 65 joins the lower platform to the deck. |
| Home deck | Absolute X from 65 to 85, height 2.35 |
| Crossing | Absolute X up to 14, height 3 |
| Outer bridges | Absolute Z from 44 to 51, height 3 |
| Yellow lane repeat | About 1.33 |

The server advances two 60 Hz movement steps per tick. The client sends sequenced controls, predicts each step and reconciles unacknowledged commands against its own snapshot. The server ignores client position reports. After 250 ms without fresh controls the kart coasts.

Run `node docs/showdown/check-scale.mjs` for the steering-free launch test and camera fit. In the local model, holding W for 1.25 seconds covers 24.18 units. Coasting for another two seconds brings the total to 54.61. The recordings do not establish the original game's exact acceleration.

## Combat and movement

The Sky Arena Showdown CTF recording shows a near-range cannon volley at 0:27.5–0:28, the flag replacing the pickup at 0:28.5, a carrier with a drop control at 3:56, and another volley while the driver turns at 10:18–10:19. Compare the camera approaching the crossing at 0:08–0:10 and 10:16–10:19. The ramps have solid sides, with low paths beneath the ends of the crossing. The deck has a checker strip above the side banks, visible at 0:20–0:23.

| Charged cannon | Both flags in play |
| --- | --- |
| ![Mounted cannon and full-power arc](cannon.png) | ![Carrier names, opponent marker and drop control](carriers.png) |

These browser previews use staged player positions and inventory to show the controls.

In Showdown, forward and reverse reach 32 units/s, about 11.8 outside tire spans per second. The motor accelerates at 40 units/s². Spiky raises those values to 40 and 50 for six seconds. Stormspire keeps its 24-unit/s cap and jump-pad tuning. The footage gives approximate travel times between landmarks. The two maps use different scales.

[CrazyGames](https://www.crazygames.com/game/smash-karts) describes the core pickup effects, including the four cannonballs, lethal spinning spikes and the three-second freeze. [NamuWiki's weapon section](https://namu.moe/w/Smash%20Karts) gives community estimates for rockets, bullets, Spiky and the Machine Gun. A [player guide](https://teletype.in/%40mcntshblog/smashkartsguide) reports 40 damage per cannonball, and [Game Attomix](https://gameattomix-vg.blogspot.com/2021/02/smashkarts-tips-and-tricks-you-need-to.html) describes steering during a volley. The [CTF guide](https://igre.games/en/smash-karts-weapons-power-ups/) describes the pickup restriction for flag carriers. The [earlier input log](fire-log.csv) shows a long grenade press starting at 97.031 s with an empty slot by 97.83 s.

The [pickup table](../../README.md#pickups) lists the values used by this server. The recording determines the selected ten-item pool. Damage, speed, range, charge curves, hit radii, knockback, drop lockout and effect durations are local tuning choices. No official physics constants were available.

| Attack | Local travel on level ground | Blast radius |
| --- | --- | --- |
| Cannonballs and Lob-Grenuke | About 10–78 units from the kart center depending on charge | 7.6 and 12 |
| Rockets | 82 units/s for up to 5 s | 4.5 |
| Nuke | 55 units/s for up to 7 s | 10 |
| Bullets | 100 units/s for up to 1.25 s | None |
| Snowball Blaster | 66 units/s for up to 0.55 s | None |
| Machine Gun | 35 units with line of sight | None |
| Mines | Drop 2.8 units behind the kart | 5 |

## Repeatable checks

Run `npm test` for the ramp sides, reversing after slipping off an edge, passage clearance, direct hits, blast cover, timed effects, flag handoffs and client prediction. Run `ARENA=stormspire npm test` for the alternate map. Use `node docs/showdown/check-scale.mjs` to measure movement and camera framing.

For manual checks, run `PRESET=showdown ITEMS=cannon npm start`, open two browser tabs and join opposite teams. Wait for spawn protection to expire. Try a stationary tap, then a long hold, then turn during release. For a bot match, run `SEED=11 npm run simtest -- 600`. The simulation uses a high capture limit so it can run the full ten minutes.
