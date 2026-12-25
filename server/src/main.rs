//! The game server: it hands the game to browsers and runs every match.
//!
//! This is `server/index.js` in Rust. The matches themselves are the library
//! `innerkarts-sim`. What is here is the shell around them:
//!
//! * [`config`] reads the environment.
//! * [`engine`] owns every match, keeps time ([`clock`]) and measures itself ([`stats`]).
//!   For tests it can be told when time moves ([`control`]).
//! * [`rooms`] are the private matches, and [`random`] names them.
//! * [`http`] answers browsers, with files from [`statics`], stamped with the
//!   [`fingerprint`] of the rules.
//! * [`ws`] lets WebSockets in, [`socket`] runs each one, and [`outbound`] is the queue
//!   between a match and a socket.
//! * [`lan`] finds the address to print for other devices.
//!
//! Everything runs on one thread. A match is a few microseconds of arithmetic 128 times
//! a second, and the machine this is meant for has one small core to give. One thread
//! also means no locks: whatever touches a match does so from the engine's task. Reading
//! files is the one slow thing, and it is sent to Tokio's blocking threads.

mod clock;
mod config;
mod control;
mod engine;
mod fingerprint;
mod http;
mod lan;
mod outbound;
mod random;
mod rooms;
mod socket;
mod statics;
mod stats;
#[cfg(test)]
mod testing;
mod ws;

use std::io::{self, Write as _};
use std::process::ExitCode;
use std::sync::Arc;
use std::time::Duration;

use tokio::net::TcpListener;

use crate::clock::Clock;
use crate::config::Config;
use crate::engine::{Engine, EngineHandle};
use crate::http::App;
use crate::rooms::{MAX_ROOMS, Rooms};
use crate::statics::Statics;

/// After a restart the previous copy can hold the port for a moment, so binding is tried
/// this many times, this far apart, before giving up. The numbers of `server/index.js`.
const BIND_TRIES: u32 = 20;
const BIND_PAUSE: Duration = Duration::from_millis(250);
/// Threads for reading files. Two browsers loading the page at once is a busy day.
const FILE_THREADS: usize = 4;

fn main() -> ExitCode {
    let config = match Config::from_env() {
        Ok(config) => config,
        Err(error) => return fail(&error.to_string()),
    };
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .max_blocking_threads(FILE_THREADS)
        .build();
    match runtime {
        Ok(runtime) => runtime.block_on(serve(config)),
        Err(error) => fail(&format!("Cannot start: {error}")),
    }
}

/// Starts everything, runs until a signal asks it to stop, and stops in order.
async fn serve(mut config: Config) -> ExitCode {
    let shared = config.static_dir.join("shared");
    let build = match fingerprint::read_build(&shared) {
        Ok(build) => build,
        Err(error) => {
            return fail(&format!(
                "Cannot read the game's scripts in {}: {error}. Start the server in the repository, or set STATIC_DIR to it.",
                shared.display()
            ));
        }
    };
    config.quick.build.clone_from(&build);
    config.room.build.clone_from(&build);

    let clock = if config.manual_clock {
        eprintln!(
            "\n  MANUAL CLOCK: time stands still until a WebSocket sends {{\"t\":\"step\"}}.\n  This is for tests. Nobody can play on this server. Unset MANUAL_CLOCK to run it for real.\n"
        );
        Clock::manual()
    } else {
        if std::env::var_os("SEED").is_some() {
            eprintln!("SEED is ignored without MANUAL_CLOCK=1.");
        }
        Clock::real()
    };

    let listener = match bind(config.port).await {
        Ok(listener) => listener,
        Err(error) if error.kind() == io::ErrorKind::AddrInUse => {
            return fail(&format!(
                "Port {} is in use. Stop the other server or set PORT.",
                config.port
            ));
        }
        Err(error) => return fail(&format!("Cannot listen on port {}: {error}", config.port)),
    };

    let rooms = Rooms::new(MAX_ROOMS, config.room.clone(), config.arena);
    let (engine, handle) = Engine::new(
        clock,
        config.seed,
        config.arena,
        config.quick.clone(),
        rooms,
    );
    let quick = engine.quick();
    let statics = Statics::new(
        &config.static_dir,
        build,
        &config.arena.name,
        quick.bots_enabled(),
        config.debug_tools,
    );
    print_banner(
        &config,
        quick.team_size(),
        quick.bots_enabled(),
        quick.cap_limit(),
    );

    let mut engine = tokio::spawn(engine.run());
    let app = Arc::new(App {
        engine: handle.clone(),
        statics,
        super_password: config.quick.super_password,
        debug_tools: config.debug_tools,
    });
    tokio::select! {
        never = http::serve(listener, app) => match never {},
        () = stop_signal(&handle) => {
            handle.shutdown().await;
            ExitCode::SUCCESS
        }
        // Without its engine the server would answer pages and play nothing.
        _ = &mut engine => fail("The engine stopped unexpectedly."),
    }
}

/// Listens on every address of this machine, trying again while the port is taken.
async fn bind(port: u16) -> io::Result<TcpListener> {
    let mut tries = 0;
    loop {
        match TcpListener::bind(("0.0.0.0", port)).await {
            Err(error) if error.kind() == io::ErrorKind::AddrInUse && tries < BIND_TRIES => {
                tries += 1;
                tokio::time::sleep(BIND_PAUSE).await;
            }
            result => return result,
        }
    }
}

/// Says where the game can be reached and what it plays, as `server/index.js` does.
/// Whoever started the server, a person or a test, waits for this to know it is up, so
/// it is flushed at once even when the output is a pipe.
fn print_banner(config: &Config, team_size: u32, bots: bool, cap_limit: u32) {
    let port = config.port;
    let mut banner = format!(
        "\n  Inner Karts: {} CTF\n  Local:   http://localhost:{port}\n",
        config.arena.name
    );
    if let Some(address) = lan::lan_address() {
        banner.push_str(&format!("  LAN:     http://{address}:{port}\n"));
    }
    let bots = if bots { "on" } else { "off" };
    banner.push_str(&format!(
        "  Teams of {team_size}, bots {bots}, first to {cap_limit} captures\n\n"
    ));
    let mut out = io::stdout().lock();
    // A closed stdout is no reason not to serve.
    let _ = out.write_all(banner.as_bytes()).and_then(|()| out.flush());
}

/// Returns when the server is asked to stop: SIGTERM from a platform that is deploying
/// a new version, or Ctrl-C from a person. Until then, SIGUSR1 writes the tick figures
/// to the log (`kill -USR1 <pid>`).
#[cfg(unix)]
async fn stop_signal(engine: &EngineHandle) {
    use tokio::signal::unix::{SignalKind, signal};

    let (Ok(mut terminate), Ok(mut interrupt), Ok(mut report)) = (
        signal(SignalKind::terminate()),
        signal(SignalKind::interrupt()),
        signal(SignalKind::user_defined1()),
    ) else {
        // Without signal handlers the system's defaults apply, and they stop the process.
        return std::future::pending().await;
    };
    loop {
        tokio::select! {
            _ = terminate.recv() => return,
            _ = interrupt.recv() => return,
            _ = report.recv() => engine.report().await,
        }
    }
}

/// Returns when the server is asked to stop with Ctrl-C.
#[cfg(not(unix))]
async fn stop_signal(_engine: &EngineHandle) {
    if tokio::signal::ctrl_c().await.is_err() {
        std::future::pending::<()>().await;
    }
}

/// Reports why the server cannot run and gives the exit code that says so.
fn fail(reason: &str) -> ExitCode {
    eprintln!("{reason}");
    ExitCode::FAILURE
}
