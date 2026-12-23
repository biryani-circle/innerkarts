# Showdown in Inner Karts

Run `npm start`, open [localhost on port 3000](http://localhost:3000) and select **Spectate**. Press **C** once for red base, twice for blue and three times for the overhead view. Press it again to follow a driver.

The browser views below use staged camera positions with the HUD hidden.

## Drive the map

![The complete arena seen from above](overview.png)

- **Leave the base.** Drive between the front columns, drop down the short step onto the flat flag triangle and continue off its tip to reach the court.
- **Climb the step.** From the flag, turn to face the center of the arena. Line up between the pillars and hold **S** until your rear wheels climb onto the deck. The same move works from the court onto the small side triangles. Driving forward into either step stops the kart.
- **Cross the middle.** Follow the yellow chevrons on either side of the divider. Take the tunnel under it, or climb the central ramp and steer around the diamond.
- **Go underneath.** A passage runs under each end of the crossing. A corridor joins them below the middle, so you can enter from either court and leave by any of the four openings.
- **Flank or return.** At the lightning crest, the purple bridge leads to the middle and the team-colored ramp leads to the home deck. Each base has one of each. The two routes rotate 180° between red and blue. To score, bring the opposing flag to your flag ring while your flag is home.

![The step from the blue flag triangle up to the pillars](lip.png)

![The corridor under the crossing, with two pickups and white arrows on the walls](tunnel.png)

## Compare with the recording

| Recorded view | Local geometry |
| --- | --- |
| ![Red base camera from the recording](frames/M2.jpg) | ![Red base geometry](red-base.png) |
| ![Looking down the flag apron](frames/K45.1.jpg) | ![Looking across the red flag apron](gate.png) |

The recordings establish the visible features and their relative positions. The two courts have rotational symmetry. Hidden corners, wall heights, bridge turns, exact pickup positions and distances are estimates. The lightning crest and items belong to Inner Karts. The [original guide](Showdown-guide.pdf) includes the camera fits and weapon reference frames.

## Measurements and gameplay

One kart width is 2.72 world units, measured across the outside of the rear tires. Coordinates in the layout file use that width. Red is on negative X and blue on positive X.

| Feature | In kart widths |
| --- | --- |
| Side triangles | Height 0.50 |
| Flag centers | X = ±55, height 3, level with the center crossing |
| Flag approach | Flat to absolute X 65, then a 0.45 step up at the pillars |
| Home deck | Absolute X from 65 to 85, height 3.45 |
| Crossing | Absolute X up to 14, height 3 |
| Tunnel | 2.35 high under a 0.65 roof. The corridor is 9.2 wide between absolute Z 10.5 |
| Outer bridges | Absolute Z from 44 to 51, height 3, one per base |
| Yellow lane repeat | About 1.33 |

The server advances two 60 Hz movement steps per tick. The client sends sequenced controls, predicts each step and reconciles unacknowledged commands against its own snapshot. The server ignores client position reports. After 250 ms without fresh controls the kart coasts.

Run `node docs/showdown/check-scale.mjs` for the steering-free launch test and camera fit. In the local model, holding W for 1.25 seconds covers 12.61 units. Coasting for another two seconds brings the total to 30.88. The recordings do not establish the original game's exact acceleration.

## Combat and movement

The Sky Arena Showdown CTF recording shows a near-range cannon volley at 0:27.5–0:28, the flag replacing the pickup at 0:28.5, a carrier with a drop control at 3:56, and another volley while the driver turns at 10:18–10:19. Compare the camera approaching the crossing at 0:08–0:10 and 10:16–10:19. The ramps have solid sides, with a tunnel beneath the crossing. The recording drives through it at 0:35–0:43, 9:14–9:17 and 10:36–10:44. The wall shapes, arrows, checked corners and pickups follow those shots. Exact widths are estimates. The deck has a checker strip above the side banks, visible at 0:20–0:23.

| Charged cannon | Both flags in play |
| --- | --- |
| ![Mounted cannon and full-power arc](cannon.png) | ![Carrier names, opponent marker and drop control](carriers.png) |

These browser previews use staged player positions and inventory to show the controls. The [mine preview](mines.png) shows the three equipped mines alongside a green friendly mine and a red enemy mine. The octagonal casing, metal cap and red button follow the equipped mines visible at 0:08.5.

Both arenas use a straight-line cap of 28.8 units/s in forward and reverse, and the motor accelerates at 28.8 units/s². That is 20% above the recording (24 and 20), set by `PACE` in `shared/physics.js`. Turning circles and stopping distances match the recording, so other speeds and times below are at the recorded pace: multiply speeds and divide times by `PACE`. Grip lets the wheels build speed gradually. Spiky increases both by 30% for six seconds and Invincibility by 40% for five. Those figures are for level ground: gravity along a slope adds or takes away speed. Wheels ride on springs with 0.2 units of travel each way. Open the game with `?physics` in the address to see the collision body, suspension, contact points and slip while driving. Stormspire retains its jump pads.

The pickup shadow at 0:07, 0:07.5 and 0:08 in the recording gives a rough estimate of 33 units/s using the fitted moving camera. The local game uses a slower pace to make short approaches and tight turns easier to control.

Steering slides by default. **Shift** adds a wide drift at about 20.6 units/s with the nose 42° inside the direction of travel. Hold **W+D** or **W+A** on open ground without power-ups. The wheels reach full lock in about a quarter second and grip drops as they do, so the tail swings out while short taps stay precise. Straightening the wheels brings the grip back. A sustained turn settles at 12.3 units/s and 2.79 radians/s with the nose about 45° inside the direction of travel. The center of the kart traces an 8.8-unit circle, about twice the 4.42-unit Classic body length. Frame matching on the held right turn at 11.2–14.4 seconds of the kart-scope recording gives a 2.25-second lap, which sets the turning rate. The slide angle is judged by eye from the same frames.

![Overhead view of one W+D turn on the Showdown court](turn.png)

This test view uses a fixed overhead camera and a scripted W+D input from rest. The turn tests in `tests/kart.test.js` measure both axes and both directions from rest and at full speed.

### Steering while coasting

The key log for `kart-scope-1797943326768.webm` records D down at 37.701 seconds and W up at 37.746. D stays down as the kart rolls and turns. A similar left turn starts at 44.077 seconds. At 58.051 seconds the driver releases W and waits 250 ms before pressing D.

Replaying those inputs at full speed on open ground in the local model gives about 153° of rotation on the first two turns and 112° on the delayed turn. Coasting takes about 1.45 seconds to stop. Steering fades to zero as the kart slows. The log measures screen motion, which includes camera rotation, so these are estimates. The regression tests use the key timings and measure the kart directly.

The reverse maneuver at 23.218–25.749 seconds informed the step at the blue pillars. The glancing contact near 55 seconds and the head-on contact near 65 seconds informed wall handling. A glancing hit preserves motion along the wall. A head-on hit stops forward travel.

### Weapon references

[CrazyGames](https://www.crazygames.com/game/smash-karts) describes the core pickup effects, including the four cannonballs, lethal spinning spikes and the three-second freeze. [NamuWiki's weapon section](https://namu.moe/w/Smash%20Karts) gives community estimates for rockets, bullets, Spiky and the Machine Gun. A community weapons guide supplied for the project takes priority over these where they differ, including lethal cannon hits, splash limits and speed boosts. A [player guide](https://teletype.in/%40mcntshblog/smashkartsguide) reports 40 damage per cannonball, and [Game Attomix](https://gameattomix-vg.blogspot.com/2021/02/smashkarts-tips-and-tricks-you-need-to.html) describes steering during a volley. The [CTF guide](https://igre.games/en/smash-karts-weapons-power-ups/) describes the pickup restriction for flag carriers. The [earlier input log](fire-log.csv) shows a long grenade press starting at 97.031 s with an empty slot by 97.83 s.

The [pickup table](../../README.md#pickups) lists the values used by this server. Ten items come from the Showdown recording. The [Smash Karts wiki](https://smash-karts.fandom.com/wiki/Weapons) lists the Fake Loot Box and Lob Sentry as well, though the drop tiers are our own, and so are the Airstrike and the Sonic Slash. An Arms Race recording informed how both look, the mid-air burst of a cannon volley and the snowballs' flight of about 1.4 seconds. Sentry damage, range and lifetime are estimates. Damage, speed, range, charge curves, hit radii, knockback, drop lockout and effect durations are local tuning choices. No official physics constants were available.

| Attack | Local travel on level ground | Blast radius |
| --- | --- | --- |
| Cannonballs | About 9–100 units from the kart center depending on charge, plus the kart's own speed | 6.8 from the body |
| Lob-Grenuke | Same as the cannon but up to 95, then sticks to the ground or a wall for up to 5.5 s | 9 from the body |
| Rockets | 55.5 units/s for up to 5 s | 4.5 |
| Nuke | 40.5 units/s plus the kart's forward speed, for up to 7 s | 13 from the body, twice that in height |
| Bullets | 90 units/s for up to 1.39 s | None |
| Snowball Blaster | 52 units/s for up to 1.19 s | None |
| Machine Gun | 32 units with line of sight | None |
| Lob Sentry | Thrown like the cannon, bounces off walls. 32 units with line of sight, for 10 s | None |
| Airstrike | Flare thrown like the other lobs. Rockets fall within 12.7 units of it | 4.5 from the body, per rocket |
| Sonic Slash | 17.7 units (four kart lengths) at once, or up to the next wall. Cuts karts whose body comes within 1.37 units of the line, also up or down a slope in plain sight. The kart cannot be hit for 0.14 s | None |
| Mines and Fake Loot Box | Drop 2.8 units behind the kart. A mine is 0.38 of a kart wide and goes off when a kart's body touches it | 5 |

## Repeatable checks

Run `npm test` for the ramp sides, reversing after slipping off an edge, passage clearance, direct hits, blast cover, timed effects, flag handoffs and client prediction. Run `ARENA=stormspire npm test` for the alternate map. Use `node docs/showdown/check-scale.mjs` to measure movement and camera framing.

For manual checks, run `PRESET=showdown ITEMS=cannon npm start`, open two browser tabs and join opposite teams. Wait for spawn protection to expire. Try a stationary tap, then a long hold, then turn during release. For a bot match, run `SEED=11 npm run simtest -- 600`. The simulation uses a high capture limit so it can run the full ten minutes.
