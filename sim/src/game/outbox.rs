//! What a game wants sent, waiting for the shell to send it.

use std::fmt;
use std::sync::Arc;

use serde::Serialize;

/// The shell's name for one socket. The game treats it as opaque: it only compares them
/// and hands them back with the frames they should receive.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct ConnId(pub u64);

impl fmt::Display for ConnId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "#{}", self.0)
    }
}

/// The text of one WebSocket message. Shared, because a roster or a spectator's snapshot
/// goes to many sockets and is encoded once.
pub type Frame = Arc<str>;

/// Frames in the order the game produced them, each with the connection it is for.
#[derive(Debug, Default)]
pub struct Outbox {
    frames: Vec<(ConnId, Frame)>,
}

impl Outbox {
    /// An empty outbox.
    pub fn new() -> Self {
        Self::default()
    }

    /// Queues text that is already encoded. Cloning a [`Frame`] to queue it for several
    /// connections copies a pointer, not the text.
    pub fn push(&mut self, to: ConnId, frame: Frame) {
        self.frames.push((to, frame));
    }

    /// Encodes a message and queues it for one connection.
    pub fn send(&mut self, to: ConnId, message: &impl Serialize) {
        self.push(to, encode(message));
    }

    /// Encodes a message once and queues it for every connection listed.
    pub fn broadcast(&mut self, to: impl IntoIterator<Item = ConnId>, message: &impl Serialize) {
        let frame = encode(message);
        for conn in to {
            self.push(conn, Arc::clone(&frame));
        }
    }

    /// Whether nothing is waiting.
    pub fn is_empty(&self) -> bool {
        self.frames.is_empty()
    }

    /// Hands over everything queued, oldest first, and leaves the outbox empty. Its memory
    /// is kept for the next tick.
    pub fn drain(&mut self) -> impl Iterator<Item = (ConnId, Frame)> + '_ {
        self.frames.drain(..)
    }
}

/// A message as JSON text.
fn encode(message: &impl Serialize) -> Frame {
    // The game only sends its own types and `serde_json::Value`s, whose keys are strings,
    // so encoding cannot fail. Should a future type break that rule, an empty object keeps
    // the server up and shows in the browser as a message without a `t`.
    serde_json::to_string(message)
        .unwrap_or_else(|_| "{}".to_owned())
        .into()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_broadcast_is_encoded_once() {
        let mut outbox = Outbox::new();
        outbox.broadcast(
            [ConnId(1), ConnId(2)],
            &serde_json::json!({ "t": "roster" }),
        );
        let frames: Vec<_> = outbox.drain().collect();
        assert_eq!(frames.len(), 2);
        assert!(Arc::ptr_eq(&frames[0].1, &frames[1].1));
        assert_eq!(&*frames[0].1, r#"{"t":"roster"}"#);
        assert!(outbox.is_empty());
    }
}
