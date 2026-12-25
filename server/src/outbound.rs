//! The frames waiting to be written to one socket, and how many bytes they are.
//!
//! The engine must never wait for a socket: one phone on a bad connection would hold up
//! every match. So each connection gets a queue. The engine puts frames in without
//! waiting, and the connection's own task takes them out and writes them as fast as its
//! socket accepts them.
//!
//! The queue counts the bytes it holds, including the frame being written right now. That
//! count is what `bufferedAmount` is in the Node server, and it is used the same way. Above
//! [`CONGESTED_BYTES`] the engine tells the game, which stops sending this connection
//! snapshots until it has caught up. Above [`HOPELESS_BYTES`] the engine drops the
//! connection, so the queue is bounded although putting a frame in never waits.

use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

use innerkarts_sim::game::Frame;
use tokio::sync::mpsc;

/// More than this waiting and a connection is behind: it gets no snapshots.
/// The limit `Game.congested` has in `server/game.js`.
pub const CONGESTED_BYTES: usize = 32 * 1024;

/// More than this waiting and a connection is not coming back. Snapshots stop at
/// [`CONGESTED_BYTES`], so only rosters and events still add to the queue beyond it, and
/// a megabyte of those means the other end has not read for minutes.
pub const HOPELESS_BYTES: usize = 1024 * 1024;

/// A WebSocket close: its code and the reason shown to the other end.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Close {
    /// The close code, 1000 to 4999.
    pub code: u16,
    /// A short reason. The browser shows the player the one for a game that has ended.
    pub reason: &'static str,
}

impl Close {
    /// The room behind a link is gone, or never was. The browser knows 4404.
    pub const GAME_ENDED: Close = Close {
        code: 4404,
        reason: "This game has ended.",
    };
    /// The server is stopping.
    pub const GOING_AWAY: Close = Close {
        code: 1001,
        reason: "The server is restarting.",
    };
    /// A message was larger than the server reads.
    pub const TOO_BIG: Close = Close {
        code: 1009,
        reason: "",
    };
    /// The connection fell too far behind to be worth keeping.
    pub const TOO_SLOW: Close = Close {
        code: 1008,
        reason: "The connection is too slow.",
    };
    /// The match this connection was in broke.
    pub const BROKEN: Close = Close {
        code: 1011,
        reason: "The match stopped unexpectedly.",
    };
}

/// What the engine can ask a connection's task to do.
#[derive(Debug)]
pub enum Outgoing {
    /// Write this frame.
    Text(Frame),
    /// Say goodbye and close.
    Close(Close),
}

/// The engine's end of a connection's queue.
#[derive(Debug)]
pub struct Outbound {
    frames: mpsc::UnboundedSender<Outgoing>,
    queued: Arc<AtomicUsize>,
}

/// The connection's end: what is still to be written.
#[derive(Debug)]
pub struct Pending {
    frames: mpsc::UnboundedReceiver<Outgoing>,
    queued: Arc<AtomicUsize>,
}

/// A queue for one connection.
pub fn channel() -> (Outbound, Pending) {
    let (sender, receiver) = mpsc::unbounded_channel();
    let queued = Arc::new(AtomicUsize::new(0));
    let outbound = Outbound {
        frames: sender,
        queued: Arc::clone(&queued),
    };
    (
        outbound,
        Pending {
            frames: receiver,
            queued,
        },
    )
}

impl Outbound {
    /// Queues a frame without waiting. A frame for a connection whose task has ended is
    /// dropped: the engine hears of the ending through its own channel.
    pub fn send(&self, frame: Frame) {
        let bytes = frame.len();
        if self.frames.send(Outgoing::Text(frame)).is_ok() {
            self.queued.fetch_add(bytes, Ordering::Relaxed);
        }
    }

    /// Asks the connection to close once it has written what is queued before this.
    pub fn close(&self, close: Close) {
        let _ = self.frames.send(Outgoing::Close(close));
    }

    /// Bytes queued and not yet written to the socket.
    pub fn queued_bytes(&self) -> usize {
        self.queued.load(Ordering::Relaxed)
    }

    /// Whether the connection is behind: it should get no snapshots for now.
    pub fn congested(&self) -> bool {
        self.queued_bytes() > CONGESTED_BYTES
    }

    /// Whether the connection is so far behind that it should be dropped.
    pub fn hopeless(&self) -> bool {
        self.queued_bytes() > HOPELESS_BYTES
    }
}

impl Pending {
    /// The next thing to do, or `None` once the engine has let go of the connection.
    pub async fn next(&mut self) -> Option<Outgoing> {
        self.frames.recv().await
    }

    /// Reports that a frame of this many bytes has left for the socket.
    pub fn written(&self, bytes: usize) {
        self.queued.fetch_sub(bytes, Ordering::Relaxed);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn counts_bytes_until_they_are_written() {
        let (outbound, mut pending) = channel();
        outbound.send("x".repeat(CONGESTED_BYTES).into());
        assert!(!outbound.congested(), "exactly the limit is not over it");
        outbound.send("y".into());
        assert!(outbound.congested() && !outbound.hopeless());

        let Some(Outgoing::Text(frame)) = pending.next().await else {
            panic!("a frame was queued");
        };
        assert!(outbound.congested(), "taken out is not yet written");
        pending.written(frame.len());
        assert_eq!(outbound.queued_bytes(), 1);
    }

    #[tokio::test]
    async fn a_close_comes_after_what_was_queued_before_it() {
        let (outbound, mut pending) = channel();
        outbound.send("last words".into());
        outbound.close(Close::GAME_ENDED);
        drop(outbound);
        assert!(matches!(pending.next().await, Some(Outgoing::Text(_))));
        assert!(matches!(
            pending.next().await,
            Some(Outgoing::Close(Close { code: 4404, .. }))
        ));
        assert!(pending.next().await.is_none());
    }

    #[tokio::test]
    async fn sending_to_a_connection_that_is_gone_counts_nothing() {
        let (outbound, pending) = channel();
        drop(pending);
        outbound.send("into the void".into());
        assert_eq!(outbound.queued_bytes(), 0);
    }
}
