# Training CTF teams

Every game uses these bots unless told otherwise. The server includes the [team policy](../sim/src/bots/policy.json) and [driver model](../sim/src/bots/tactics.json). It needs no GPU, Python, network service or training process. Set `BOT_RL=0` and restart to restore classic Hard. `BOT_LEVEL=easy` and `BOT_LEVEL=normal` put the older, weaker bots in the quick match. Easy and Normal always use classic play. In the Randomizer the trained bots play too, although they never trained with its weapons, and they do not trade there.

## Neural training pilot

For the experimental PyTorch model, training budget worksheet and 3D replay viewer, open the [CTF notebook](../training/CTF_Lab.ipynb) with its [companion package](../training/README.md). The notebook leaves training off by default. The neural checkpoints use a separate format from the embedded Hard tables.

## What the bots learn

Teams choose a play from the arena, flag states and whether a teammate is frozen or waiting to respawn. Training uses three-second transitions. Live teams also reconsider the play when assigning jobs between transitions. Flag and roster changes trigger a new assignment after a reaction delay. Available drivers cover missing teammates. When choosing who intercepts a thief, the allocator considers travel distance, health and the extra distance an unarmed driver would travel for a pickup. The two tables hold 60 numbers in total. The first five rows cover neither flag carried, ours stolen, theirs stolen, both stolen, and either flag dropped. A drop takes priority. The last five repeat those states with a teammate down. Each row contains the expected return of three plays in this order.

| Play | Team decision | Driving |
|---|---|---|
| Rush | Send spare drivers for the flag and skip optional fights. | Prefer the shortest route, look farther through corners and limit detours for boxes. |
| Flank | Split approaches and assign up to two escorts. | Follow different lanes and offset escorts on opposite sides where there is room. |
| Cover | Guard home approaches or send more hunters after a thief. | Look closer ahead through corners and patrol firing positions near cover. |

A carrier who reaches home during a standoff has three choices. Rush keeps the kart close to the scoring ring, Flank circles the wider spawn area, and Cover uses the map survey to find a nearby position. The team still responds to flag changes between decisions. Bots use normal controls, reaction delays, shared sightings and the arena's navigation graph. The map survey finds drivable positions near cover that overlook common approaches. Moving guards rank those spots by distance, sight lines to known opponents and teammate reservations.

Each driver also scores individual maneuvers about every 1.2 seconds. Changes in jobs, loadout, flag safety, teammates, pursuit or access to a box can trigger an earlier choice. The 16 pickups, empty hands and flag carrying each have separate linear weights. The 26 inputs include geometry, overhead cover, relative speed, pursuit from behind, health, visible armament, shields, flag pressure, teammate availability and nearby boxes.

The driver can continue, brake and aim, wait before firing, use the pickup, seek cover, dodge while following the route, engage a visible opponent or try a trade. A carrier or unarmed driver can continue, dodge or evade. The model subtracts 0.25 reward units for aiming or waiting and 0.85 for other departures from normal driving. The margins were tuned on separate full-match seeds. An uninterrupted maneuver is followed by a normal driving interval.

A trade requires an active box on the same level within 26 units, a clear route and an available alternative in the room pool. The driver commits to a particular box and only exchanges the held pickup on contact. Nobody knows what will come out. A box awards one pickup uniformly among eligible drivers and has a one-in-four chance of awarding a second to another driver on that tick. Players can arm a trade for 1.5 seconds with **F** or **⇄**. Randomizer keeps the original rules.

Training chooses when to use these options. The options themselves, including steering, shot prediction, cooldowns and simulated moods, are programmed. There is no human driving dataset in this training run. A shot uses the kart's actual heading and weapon. The lob solver tests possible charge times, projects both drivers' motion and checks the best arc for terrain before attempting a throw. A turn during the charge can spoil the shot.

All trained personalities use the same driver model. A trained driver's preference for a job and for keeping its current job has 10% of the weight it has in classic mode. Once the team has assigned recovery, interception, defense and escort work, the spare bots go for the objective. They can still take a local opportunity to fight, dodge or get a pickup. Personality no longer sets their fighting range or how far they can detour for a box.

Taking damage or facing several enemies raises stress. Low health under threat makes a bot more cautious. A recent killer gets extra attention for up to 15 seconds after respawn. A kill, capture or active Invincibility makes a bot bolder. These reactions change pursuit distance, risk and target priorities. They grant no extra health or abilities. Callsigns reflect driving styles, including Slipstream for a Runner, Vendetta for a Hunter, Lockjaw for a Guard, Deadeye for a Camper and Wildcard for an all-rounder. Bot callouts use the game's emote channel with a 14–18 second cooldown per driver.

## A practical first run

Use the CPU for this version. Start with 21,600 short comparisons across 12 drills and 18 loadouts, then 4,800 team episodes and 24 refinement seeds. A drill replays a four-second encounter under multiple actions. A team episode runs a minute of 4v4. They measure different skills. Compare both arenas, capture differential and crisis outcomes before spending more. If the short drills improve but full games regress, check the rewards and the cost of interrupting routes. More repetitions of the same situations can reinforce the wrong behavior.

After map edits, run `node tools/export-rules.mjs`, then `node tools/export-rules.mjs --check`. Check the drill starts and waypoint connections against the changed terrain before training. Keep the old weights and measure them on the new map as a baseline.

## Train a candidate

The [driver trainer](../sim/examples/ctf_tactics.rs) runs matched short encounters with different actions from the same starting state. It fits the difference in four-second returns across those actions. Rewards come from captures, flag possession, wrecks, remaining health, freezes, a carrier’s distance from danger and the remaining distance to the objective. The distance includes the return trip even before the steal. Drills include approaches to the flag platform, underpasses, moving targets, close encounters, shielded opponents, rear pursuit and box trades on both maps. The model receives neither map coordinates nor scenario labels. The second command reports the change in reward over continuing normally on fresh encounters with the candidate. Omit the path after `--eval` to check the embedded model.

```sh
npm run bots:tactics -- 21600 target/driver-candidate.json
npm run bots:tactics -- 2160 --eval target/driver-candidate.json
```

To adopt a new driver model, copy it to `sim/src/bots/tactics.json` before training teams. Cargo embeds it when building the examples and the server. The following commands train a separate team candidate and compare it with classic Hard.

```sh
npm run bots:train -- 4800 target/ctf-candidate.json
npm run bots:refine -- 24 target/ctf-candidate.json target/ctf-refined.json
npm run bots:eval -- 150 target/ctf-refined.json
npm run bots:crises -- 25 target/ctf-refined.json
```

The optional refinement pass keeps the other eight rows fixed and measures all nine pairs of plays for simultaneous steals with everyone up and with teammates down. It runs 45 seconds of play on each side in both situations, using 24 seeds per map. Each standoff row stores average returns conditional on the best choice in the other row. Run `npm run bots:refine -- 24 sim/src/bots/policy.json target/recheck.json` to repeat this pass on the current model.

Omit the file name after the seed count in either benchmark to evaluate the embedded policy. The last command checks difficult flag situations. To ship a candidate, copy it to `sim/src/bots/policy.json`, then rebuild and restart the server. Both Rust examples stay out of the server image. Run `cargo test -p innerkarts-sim --example ctf_tactics --example ctf_rl --test ctf_rl` to test the training loop and game integration.

## How the comparison works

The [trainer](../sim/examples/ctf_rl.rs) runs four seeded games at once and applies updates in seed order. Each episode lasts 60 simulated seconds. Each group of 32 covers both sides of both arenas across openers, steals with an escort, simultaneous steals, dropped flags at midfield, lob-only fights, low-health breakaways and losing two teammates with one or both flags in play. Opponents alternate between classic Hard and a frozen copy of the current policy every 32 episodes.

Tabular Q-learning uses a discount of 0.93 and decays exploration from 80% toward 15%. The reward is the change in the team's advantage over its opponent. A capture is worth 15 points, a death costs 0.25 and the position and possession of the flag contribute up to seven. Holding a flag in place gives no repeated bonus.

Training compares up to eight checkpoints. In the 4,800-episode run it saves one every 600 episodes. Each checkpoint plays 64 validation matches per map. The trainer selects the checkpoint with the most wins minus losses on each map, breaking ties by capture difference and then recency. The evaluation, refinement and crisis drills use separate seeds. The embedded team checkpoint was trained with the new driver before reducing the influence of personalities. A second training run after changing personalities had a weaker match record on the development seeds. The first checkpoint was kept with the more flexible job assignment.

Evaluation starts from ordinary 4v4 openings with all standard weapons. Each seed runs twice per map with the trained team swapping sides. Results count the score after two minutes, including ties. They compare the whole bot upgrade with classic Hard. They do not measure performance against people or isolate the contribution of learning.

The crisis benchmark starts both teams with stolen flags (Standoff), gives one isolated driver the enemy flag (Isolated), or combines both situations (LastBack). In the latter two, the carrier has 40 HP and two teammates waiting to respawn. Each trial runs twice with the same side and seed, once with trained teammates and carrier and once with classic Hard. Opponents always use classic Hard. It checks whether the original carrier held or captured the flag at nine seconds and reports team captures at thirty seconds.

## Results with the included models

The driver trainer attempted 21,600 matched encounters and kept 21,534. The selected team checkpoint comes from a run of 4,800 episodes followed by 1,728 standoff trials. The release server reads the embedded weights on CPU.

The development benchmark used 100 seeds per map. For the table below, we reserved another 250 seeds per map starting at 24,000,000. Repeat it with `cargo run --release --locked -p innerkarts-sim --example ctf_rl -- holdout 250`. Each build faced classic Hard under its own pickup rules. These are separate comparisons, so the difference includes the new box rules.

| Build and arena | Wins | Ties | Losses | Captures for | Captures against |
|---|---:|---:|---:|---:|---:|
| Earlier Hard (f8db4da), Showdown | 134 | 235 | 131 | 217 | 208 |
| Updated Hard, Showdown | 199 | 212 | 89 | 273 | 141 |
| Earlier Hard, Stormspire | 89 | 333 | 78 | 109 | 97 |
| Updated Hard, Stormspire | 83 | 352 | 65 | 99 | 78 |
| Earlier total | 223 | 568 | 209 | 326 | 305 |
| Updated total | 282 | 564 | 154 | 372 | 219 |

Most of the gain came on Showdown. Stormspire had fewer losses, fewer wins and more draws. Use `npm run bots:crises -- 16` to check the more difficult situations. These development drills used 64 starts each. Each cell gives the updated result first and classic Hard second.

| Start | Carrier kept or scored at 9s | Scored by 30s | Conceded by 30s |
|---|---:|---:|---:|
| Standoff | 35 / 35 | 2 / 1 | 1 / 1 |
| Isolated | 34 / 33 | 34 / 33 | 2 / 0 |
| LastBack | 33 / 32 | 0 / 0 | 14 / 7 |

Two missing teammates with both flags stolen remains the biggest weakness. Target those starts and Stormspire breakaways in the next curriculum. Of 2,148 held-out short encounters, the driver chose Dodge 11 times, Engage 33 times and Trade 10 times. Those are choices in drills, not successful exchanges or kills. Some loadouts, including Cannon and Heavy, averaged a lower short-term return than continuing. The uphill cannon regression test starts with a stationary target.

The separate MAPPO pilot completed eight 60-second CPU games in about eight seconds on the development machine with a batch of four and three PyTorch threads. It lost six and drew two in eight tests against Hard. A longer experiment should first demonstrate that the policy can score and win against weaker opposition. The live bots do not use these pilot checkpoints.

## Measure server cost

Use the same release binary for both runs. The simulation includes a spectator and reports mean and worst time per tick. Repeat with `ARENA=stormspire` or a different seed to check other matches.

```sh
cargo build --release -j 3 -p innerkarts-server --bin simtest
SEED=11 RED=hard BLUE=hard BOT_RL=0 target/release/simtest 600
SEED=11 RED=hard BLUE=hard BOT_RL=1 target/release/simtest 600
```

On the development machine, the ten-minute 4v4 simulation above averaged 23.4 µs per tick on Showdown and 17.3 µs on Stormspire with trained bots. Classic Hard averaged 20.9 and 15.6 µs respectively. Each tick has a 16,667 µs budget at 60 Hz. These are single-seed local timings. They exclude network delivery and do not predict how many concurrent rooms a particular host can serve.
