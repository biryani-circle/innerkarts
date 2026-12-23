//! The life of one WebSocket, from the moment it opens until it is gone.
//!
//! Each socket gets one task, and that task does two things at once: it reads what the
//! browser sends and passes it to the engine, and it writes what the engine has queued for
//! this browser. Neither waits for the other, and the engine waits for neither, so a
//! browser on a bad connection is slow only for itself.

use std::time::Duration;

use futures_util::stream::{SplitSink, SplitStream};
use futures_util::{SinkExt, StreamExt};
use innerkarts_sim::game::ConnId;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::time::timeout;
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::error::{CapacityError, Error};
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use tokio_tungstenite::tungstenite::protocol::{CloseFrame, Role, WebSocketConfig};

use crate::engine::EngineHandle;
use crate::outbound::{self, Close, Outgoing, Pending};

/// The longest message a browser may send, as `maxPayload` in `server/index.js`. A
/// frame's worth of commands is a few dozen bytes.
const MAX_MESSAGE: usize = 16 * 1024;
/// Memory set aside for reading from each socket. The library's default of 128 KiB suits
/// a few busy connections. This server has many quiet ones.
const READ_BUFFER: usize = 4 * 1024;
/// How long a closing socket may take to hear the goodbye and answer it.
const GOODBYE: Duration = Duration::from_secs(2);

/// Why the two halves of a socket's task stopped.
enum Ended {
    /// The browser left or the connection broke. There is nobody to say goodbye to.
    Gone,
    /// This side ends it, for this reason.
    Closing(Close),
}

/// Runs a freshly upgraded connection until it closes. `room` is the code from
/// `?room=`, or `None` for the quick match.
pub async fn run<S>(io: S, room: Option<String>, engine: EngineHandle)
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    // No compression is offered or accepted: the frames are small, and squeezing them
    // costs time on the one thread the matches share.
    let limits = WebSocketConfig::default()
        .max_message_size(Some(MAX_MESSAGE))
        .max_frame_size(Some(MAX_MESSAGE))
        .read_buffer_size(READ_BUFFER)
        .write_buffer_size(0);
    let socket = WebSocketStream::from_raw_socket(io, Role::Server, Some(limits)).await;
    let (mut sink, mut stream) = socket.split();

    let (outbound, mut pending) = outbound::channel();
    let Some(conn) = engine.open(room, outbound).await else {
        // The socket is accepted first and closed second, so that the browser gets to
        // read why. A refused handshake would only tell it that something failed.
        return goodbye(&mut sink, &mut stream, Close::GAME_ENDED).await;
    };

    let ended = tokio::select! {
        ended = read(&mut stream, conn, &engine) => ended,
        ended = write(&mut sink, &mut pending) => ended,
    };
    engine.closed(conn).await;
    if let Ended::Closing(close) = ended {
        goodbye(&mut sink, &mut stream, close).await;
    }
}

/// Passes every message the browser sends on to the engine, until the browser stops.
async fn read<S>(
    stream: &mut SplitStream<WebSocketStream<S>>,
    conn: ConnId,
    engine: &EngineHandle,
) -> Ended
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    while let Some(message) = stream.next().await {
        match message {
            Ok(Message::Text(text)) => engine.text(conn, text.as_str().to_owned()).await,
            // The browser sends text. Bytes that are text are read as such, which is
            // what `JSON.parse` on a buffer did, and any others mean nothing.
            Ok(Message::Binary(bytes)) => {
                if let Ok(text) = std::str::from_utf8(&bytes) {
                    engine.text(conn, text.to_owned()).await;
                }
            }
            // Pings are answered and a close is returned by the library itself.
            Ok(_) => {}
            Err(Error::Capacity(CapacityError::MessageTooLong { .. })) => {
                return Ended::Closing(Close::TOO_BIG);
            }
            Err(_) => return Ended::Gone,
        }
    }
    Ended::Gone
}

/// Writes what the engine queues for this socket, each frame as soon as the socket
/// takes it, until the engine lets go of the connection or asks for it to be closed.
async fn write<S>(sink: &mut SplitSink<WebSocketStream<S>, Message>, pending: &mut Pending) -> Ended
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    while let Some(outgoing) = pending.next().await {
        match outgoing {
            Outgoing::Text(frame) => {
                // `send` returns when the bytes have left for the operating system.
                // Until then they count as waiting, which is how the engine sees that
                // this socket is behind.
                if sink.send(Message::text(&*frame)).await.is_err() {
                    return Ended::Gone;
                }
                pending.written(frame.len());
            }
            Outgoing::Close(close) => return Ended::Closing(close),
        }
    }
    Ended::Gone
}

/// Tells the browser why the socket closes, then waits a moment for it to agree, so that
/// the reason arrives before the connection is cut.
async fn goodbye<S>(
    sink: &mut SplitSink<WebSocketStream<S>, Message>,
    stream: &mut SplitStream<WebSocketStream<S>>,
    close: Close,
) where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let frame = CloseFrame {
        code: CloseCode::from(close.code),
        reason: close.reason.into(),
    };
    let farewell = async {
        if sink.send(Message::Close(Some(frame))).await.is_ok() {
            while let Some(Ok(_)) = stream.next().await {}
        }
    };
    let _ = timeout(GOODBYE, farewell).await;
}
