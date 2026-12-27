# Inner Karts • CTF research kit

Open [CTF_Lab.ipynb](CTF_Lab.ipynb) in Jupyter with the complete ZIP extracted. The notebook is also the design and cost worksheet. Its default cells do planning only. It uses the game's Rust physics, the two exported arenas and the 16 standard pickups. Randomizer is excluded.

**Scope.** The code is a single-machine research prototype. It includes policy training, side-swapped evaluation, checkpoint resume and selected-match recording. The distributed collector, league, human imitation dataset, distillation and live neural inference are future work. Existing Hard bots stay installed. No new training run or replay render was performed while assembling the kit.

## Set up a pilot

Use Python 3.11 or 3.12 with a compatible PyTorch 2.x build, Jupyter, Rust 1.85+ with Cargo and Node 20+. The ZIP contains the game sources needed here and the Three.js module used for playback. A source checkout needs `npm ci` for that module. Install PyTorch for the machine using the [PyTorch installer](https://pytorch.org/get-started/locally/). A GPU is optional. Cargo needs its locked dependencies on the first build.

From the extracted project root, launch `jupyter lab training/CTF_Lab.ipynb`. The notebook uses `training/kartlab` directly. Set the run folder to persistent storage and select a fresh name for each experiment. To create another source backup from the project root, run `python3 training/pack.py`. This command leaves training outputs separate. Pass an optional new ZIP filename to preserve multiple versions.

## Replay a game

Use the notebook's recording cell for the installed Hard bots or a neural checkpoint. Download the resulting `.ik.zip` from the training machine. On your own machine, run the command below with the path to the tape. Use a trusted archive because it includes executable game JavaScript.

```sh
python3 training/watch.py path/to/match.ik.zip
```

Open the printed loopback address. Choose a kart or a wide view, select a kill or flag event for six seconds of lead-in, then pick the playback speed. Use **Record WebM** in a browser with WebGL and WebM recording support. Press Stop or pause to finish. Choose the window size before recording. The recording contains the 3D canvas only, with no sound or control panel. Playback uses the recorded simulation poses. Camera easing and cosmetic effects are reconstructed and can vary, especially after a seek. Browser recording can drop frames. For final production, drive a headless renderer one tick per frame, pre-roll effects before a cut and encode the resulting frames separately.

The replay archive is independent of later map edits. It includes its own copy of the viewer, renderer and arena assets. To view an archive without the full kit, extract just `watch.py` and invoke it with the original ZIP. Retain a copy of the exact simulator source and checkpoint for any later re-simulation. Inputs alone do not preserve the Hard opponent across code changes.

## Map changes and backups

Update the geometry, waypoints and connections in `shared/showdown.js` or `shared/stormspire.js`. Use `node tools/export-rules.mjs` then `node tools/export-rules.mjs --check`. Run the checks in the notebook. Fixed-position drills in `sim/examples/ctf_tactics.rs` and `sim/tests/ctf_rl.rs` may need new start positions. Re-export the kit and start a new experiment. The pilot rejects exact resume after simulator changes. You can still evaluate an old actor with a compatible feature schema on the new map. Full project regression recordings are maintained separately, as described in the game README.

Keep the source ZIP, experiment notebook, training checkpoints, metrics and chosen replay archives together in durable storage. For exact restart, also record the runtime versions and hardware. Checkpoints are written at batch boundaries. Restore only trusted checkpoints. The backup ZIP contains the current game policies, not a newly trained neural model.
