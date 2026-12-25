//! The game, as a library.
//!
//! Nothing in here reads a clock, opens a socket, starts a thread or rolls dice of its own.
//! Whoever runs a game passes in the time (`now_ms`) and an [`rng::Rng`], so the same
//! inputs always play the same match, in a test as on the server.
//!
//! The rules themselves are written once, in the JavaScript under `shared/`, which the
//! browser also runs to predict its own kart. Their numbers reach this crate as data
//! (`data/*.json`, written by `tools/export-rules.mjs`), and their functions are ported by
//! hand and held to the JavaScript by recordings of its results (`tests/golden/`, written
//! by `tools/export-golden.mjs`).

pub mod arena;
pub mod bots;
pub mod ctf;
pub mod game;
pub mod garage;
pub mod js;
pub mod kart;
pub mod mixes;
pub mod net;
pub mod physics;
pub mod rng;
pub mod rules;
pub mod setup;
pub mod solid;
pub mod surfaces;
pub mod table;
pub mod team;
pub mod weapons;
