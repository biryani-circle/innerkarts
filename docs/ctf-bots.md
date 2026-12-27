# Training CTF teams

Every game uses these bots unless told otherwise. The server includes the [team policy](../sim/src/bots/policy.json) and [driver model](../sim/src/bots/tactics.json). It needs no GPU, Python, network service or training process. Set `BOT_RL=0` and restart to restore classic Hard. `BOT_LEVEL=easy` and `BOT_LEVEL=normal` put the older, weaker bots in the quick match. Easy, Normal and Randomizer always use classic play.

## Neural training pilot

For the experimental PyTorch model, training budget worksheet and 3D replay viewer, open the [CTF notebook](../training/CTF_Lab.ipynb) with its [companion package](../training/README.md). The notebook leaves training off by default. The neural checkpoints use a separate format from the embedded Hard tables.

## What the bots learn

Every three seconds each team uses the arena, flag states and whether a teammate is waiting to respawn to pick a play. The two tables hold 60 numbers in total. The first five rows cover neither flag carried, ours stolen, theirs stolen, both stolen, and either flag dropped. A drop takes priority. The last five repeat those states with a teammate down. Each row contains the expected return of three plays in this order.

| Play | Team decision | Driving |
|---|---|---|
| Rush | Send spare drivers for the flag and skip optional fights. | Prefer the shortest route, look farther through corners and limit detours for boxes. |
| Flank | Split approaches and assign up to two escorts. | Follow different lanes and offset escorts on opposite sides where there is room. |
| Cover | Guard home approaches or send more hunters after a thief. | Look closer ahead through corners and patrol firing positions near cover. |

A carrier who reaches home during a standoff has three choices. Rush keeps the kart close to the scoring ring, Flank circles the wider spawn area, and Cover uses the map survey to find a nearby position. The team still responds to flag changes between decisions. Bots use normal controls, reaction delays, shared sightings and the arena's navigation graph. The map survey finds drivable positions near cover that overlook common approaches. Moving guards rank those spots by distance, sight lines to known opponents and teammate reservations.

Each driver also scores individual maneuvers about every 1.2 seconds. A loadout change, flag status change or loss of a teammate can trigger an earlier choice. A separate set of linear weights for each of the 16 pickups, empty hands and flag carrying scores 16 inputs. They describe the target angle and distance, height, overhead cover, sightings, flag proximity, shields, health, speed and teammate availability.

The driver can continue, brake and aim, track for half an interval before firing, use a pickup or seek cover. A carrier or unarmed driver chooses between continuing and evading. A new maneuver must beat continuing by 0.25 reward units. An uninterrupted maneuver is followed by a normal driving interval. This keeps bots from stopping indefinitely.

Training chooses when to use these options. The options themselves, including steering, shot prediction, cooldowns and simulated moods, are programmed. There is no human driving dataset in this training run. A shot uses the kart's actual heading and weapon. The lob solver tests possible charge times, projects both drivers' motion and checks the best arc for terrain before attempting a throw. A turn during the charge can spoil the shot.

Taking damage or facing several enemies raises stress. Low health under threat makes a bot more cautious. A recent killer gets extra attention for up to 15 seconds after respawn. A kill, capture or active Invincibility makes a bot bolder. These reactions change pursuit distance, risk and target priorities. They grant no extra health or abilities. Callsigns reflect driving styles, including Slipstream for a Runner, Vendetta for a Hunter, Lockjaw for a Guard, Deadeye for a Camper and Wildcard for an all-rounder. Bot callouts use the game's emote channel with a 14–18 second cooldown per driver.

## Train a candidate

The [driver trainer](../sim/examples/ctf_tactics.rs) runs matched short encounters with different actions from the same starting state. It fits the difference in four-second returns across those actions. Rewards come from captures, flag possession, wrecks, remaining health, freezes, a carrier’s distance from danger and the remaining distance to the objective. The distance includes the return trip even before the steal. Drills include approaches to the flag platform, underpasses, moving targets, close encounters and shielded opponents. The model receives neither map coordinates nor scenario labels. The second command reports the change in reward over continuing normally on fresh encounters with the candidate. Omit the path after `--eval` to check the embedded model.

```sh
npm run bots:tactics -- 23040 target/driver-candidate.json
npm run bots:tactics -- 2880 --eval target/driver-candidate.json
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

Training compares up to eight checkpoints. In the 4,800-episode run it saves one every 600 episodes. Each checkpoint plays 64 validation matches per map. The trainer selects the checkpoint with the most wins minus losses on each map, breaking ties by capture difference and then recency. The evaluation, refinement and crisis drills use separate seeds. The embedded team checkpoint was trained with an earlier driver model and paired with the new driver after comparing both versions. Retraining the team with the current driver can produce a different checkpoint.

Evaluation starts from ordinary 4v4 openings with all standard weapons. Each seed runs twice per map with the trained team swapping sides. Results count the score after two minutes, including ties. They compare the whole bot upgrade with classic Hard. They do not measure performance against people or isolate the contribution of learning.

The crisis benchmark starts both teams with stolen flags (Standoff), gives one isolated driver the enemy flag (Isolated), or combines both situations (LastBack). In the latter two, the carrier has 40 HP and two teammates waiting to respawn. Each trial runs twice with the same side and seed, once with trained teammates and carrier and once with classic Hard. Opponents always use classic Hard. It checks whether the original carrier held or captured the flag at nine seconds and reports team captures at thirty seconds.

## Results with the included models

The driver trainer attempted 23,040 matched encounters. The team trainer ran 4,800 episodes, followed by 1,728 standoff trials across both arenas. The exported tables total 17,873 bytes of JSON. The training programs run locally using up to four simulation workers.

Run `npm run bots:eval -- 150` to repeat the final benchmark. These 600 two-minute games started from fresh seeds after checkpoint selection.

| Arena | Trained wins | Ties | Classic wins | Trained captures | Classic captures |
|---|---:|---:|---:|---:|---:|
| Showdown | 98 | 153 | 49 | 123 | 66 |
| Stormspire | 88 | 165 | 47 | 120 | 66 |
| Total | 186 | 318 | 96 | 243 | 132 |

The team often chose Rush. With both flags stolen and all teammates alive, Showdown chose Rush and Stormspire chose Cover. With a teammate down, those choices changed to Flank and Rush respectively.

Run `npm run bots:crises -- 25` for the 100 starts per scenario below. These fixed drills helped guide development. Each cell gives the trained result first and the classic result second.

| Start | Carrier kept or scored at 9s | Scored by 30s | Conceded by 30s |
|---|---:|---:|---:|
| Standoff | 56 / 59 | 5 / 5 | 9 / 5 |
| Isolated | 51 / 51 | 48 / 52 | 0 / 0 |
| LastBack | 50 / 50 | 2 / 1 | 40 / 43 |

Carrier survival remains a weakness. Training improved the overall match record but did not improve survival in these starts. In the separate short weapon trials, Heavy, Rocket and Orbit had lower mean returns than continuing with the normal controls. A successful staged shot shows feasibility only. For instance, the uphill cannon test starts with the shooter facing a stationary target on the flag platform.

## Measure server cost

Use the same release binary for both runs. The simulation includes a spectator and reports mean and worst time per tick. Repeat with `ARENA=stormspire` or a different seed to check other matches.

```sh
cargo build --release -j 3 -p innerkarts-server --bin simtest
SEED=11 RED=hard BLUE=hard BOT_RL=0 target/release/simtest 600
SEED=11 RED=hard BLUE=hard BOT_RL=1 target/release/simtest 600
```

On the development machine, the ten-minute 4v4 simulation above averaged 15.5 µs per tick on Showdown and 12.5 µs on Stormspire with trained bots. Classic Hard averaged 15.1 and 10.5 µs respectively. Each tick has a 16,667 µs budget at 60 Hz. These are single-seed local timings. They exclude network delivery and do not predict how many concurrent rooms a particular host can serve.
