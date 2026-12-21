# Showdown in Inner Karts

Run `npm start`, open [localhost on port 3000](http://localhost:3000) and select **Play**. Press **C** once for red base, twice for blue and three times for the overhead view. Press it again to drive with the chase camera. The match runs in every view.

The arena images below are offline renders of the game's static Three.js mesh. The browser adds karts, flags, pickups, clouds, lighting and the HUD.

## Drive the map

![The complete arena seen from above](overview.png)

- **Start at either base.** Drive between the front columns, across the checkered strip and onto the pointed flag platform. You can drop to the orange court from here. Use the side ramps by the rear columns to climb back up.
- **Take the middle.** Follow the yellow chevrons on either side of the divider. Climb the purple ramp and steer around the low diamond. Cut between the two tall striped walls or circle around their ends.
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

Run `node docs/showdown/check-scale.mjs` for the steering-free launch test and camera fit. In the local model, holding W for 1.25 seconds covers 18.13 units. Coasting for another two seconds brings the total to 40.96. The recordings do not establish the original game's exact acceleration.

## Repeatable checks

Run `npm test` for ramp crossings, pillar gaps, both directions of the bot graph, delayed input replay, combat and capture checks. The two drivers in the combat tests use scripted inputs on one server clock. Browser latency and real-player balance still need a live session.

| Local behavior | Result |
| --- | --- |
| Driving | Forward and reverse both reach 24 units/s. Spiky raises the cap to 30 units/s and acceleration from 30 to 37.5 units/s² for six seconds. The 25% multiplier is a tuning estimate. |
| Frost Fan | Three-second freeze. A full-speed ram deals 70 damage once across 40 tested contact timings. |
| Drone Turret | A continuously visible target takes 27 hits of 5 over 10 seconds, including a 600 ms startup. Cover blocks fire. |
| Shield | Blocks damage and knockback for six seconds. |
| Pickups | Tests check every interval of the weighted pool and a restricted Frost Fan / Drone Turret pool. |

Use `PRESET=showdown ITEMS=frost,sentry npm start` to repeat the combat checks with two people on opposite teams. Both players should join the same server. Wait for spawn protection to expire before firing. Damage, durations and item weights are local tuning choices.

For 10-minute bot matches, run `SEED=11 npm run simtest -- 600` and repeat with seeds 22 and 33. All three Showdown runs used all 12 pickup types. The runs produced 3, 6 and 4 captures, with zero falls. With `ARENA=stormspire` the same seeds produced 41, 45 and 48 falls. The two arenas have different rail coverage and routes, so these counts cannot isolate the effect of weapon knockback.
