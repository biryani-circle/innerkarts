//! Everything a browser asks for over HTTP: the page and its files, the room API, the
//! super user's login check, and the way in for WebSockets.
//!
//! This is the request handler of `server/index.js`, route for route and status for
//! status, so that a browser cannot tell which of the two servers it is talking to.

use std::convert::Infallible;
use std::fmt;
use std::sync::Arc;
use std::time::Duration;

use bytes::Bytes;
use http_body_util::{BodyExt, Full};
use hyper::body::Incoming;
use hyper::header::{self, HeaderValue};
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper::{Method, Request, Response, StatusCode};
use hyper_util::rt::{TokioIo, TokioTimer};
use innerkarts_sim::setup::is_super_name_json;
use serde::Serialize;
use serde_json::Value;
use tokio::net::TcpListener;

use crate::engine::{EngineHandle, RoomInfo};
use crate::lan::lan_address;
use crate::statics::{Found, Statics, request_path};
use crate::ws;

/// The longest settings a browser may send to create a room. Longer and the server hangs
/// up without an answer, as `req.destroy()` does.
const ROOM_BODY_LIMIT: usize = 1000;
/// The longest login the super user check reads. A real one is a few dozen bytes.
const SUPER_BODY_LIMIT: usize = 500;
/// How long a browser may take to send the head of a request, as in Node.
const HEADER_TIMEOUT: Duration = Duration::from_secs(60);
/// How long to wait before accepting again when the system has no sockets left to give.
const ACCEPT_PAUSE: Duration = Duration::from_millis(50);

/// The answer to any request.
pub type Reply = Response<Full<Bytes>>;

/// What every request handler shares.
#[derive(Debug)]
pub struct App {
    /// The way to the matches.
    pub engine: EngineHandle,
    /// The files.
    pub statics: Statics,
    /// What the super user has to enter.
    pub super_password: String,
    /// Whether there is a super user at all (`DEBUG_TOOLS`). Without, `/api/super` is
    /// not there.
    pub debug_tools: bool,
}

/// The reason a request gets no answer at all: the connection is simply closed.
#[derive(Debug)]
pub struct HangUp;

impl fmt::Display for HangUp {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("the request was dropped without an answer")
    }
}

impl std::error::Error for HangUp {}

/// Accepts connections for as long as the server runs and answers each on a task of its
/// own. A slow browser holds up only itself.
pub async fn serve(listener: TcpListener, app: Arc<App>) -> Infallible {
    let mut server = http1::Builder::new();
    server
        .timer(TokioTimer::new())
        .header_read_timeout(HEADER_TIMEOUT);
    loop {
        let stream = match listener.accept().await {
            Ok((stream, _)) => stream,
            Err(error) => {
                // Usually too many open files. It passes when connections close.
                eprintln!("[http] cannot accept a connection: {error}");
                tokio::time::sleep(ACCEPT_PAUSE).await;
                continue;
            }
        };
        // The game's messages are small and timely. Waiting to fill a packet (Nagle's
        // algorithm) would hold each snapshot back for up to 40 ms.
        let _ = stream.set_nodelay(true);
        let app = Arc::clone(&app);
        let connection = server
            .serve_connection(
                TokioIo::new(stream),
                service_fn(move |request| handle(Arc::clone(&app), request)),
            )
            .with_upgrades();
        tokio::spawn(async move {
            // An error here is a browser that went away or was hung up on. Not news.
            let _ = connection.await;
        });
    }
}

/// Answers one request.
async fn handle(app: Arc<App>, request: Request<Incoming>) -> Result<Reply, HangUp> {
    if ws::wants_upgrade(&request) {
        return Ok(ws::accept(&app, request));
    }
    let Some(path) = request_path(request.uri().path()) else {
        return Ok(plain(StatusCode::BAD_REQUEST, "Bad request"));
    };
    if path == "/health" {
        return Ok(plain(StatusCode::OK, "ok"));
    }
    if app.debug_tools && path == "/api/super" && request.method() == Method::POST {
        return super_user(&app, request).await;
    }
    if let Some(code) = room_route(&path) {
        return room_api(&app, request, code).await;
    }
    let if_none_match = header_text(&request, header::IF_NONE_MATCH).map(str::to_owned);
    let files = Arc::clone(&app);
    // Reading and hashing a large file takes milliseconds the matches do not have.
    let found =
        tokio::task::spawn_blocking(move || files.statics.find(&path, if_none_match.as_deref()))
            .await;
    Ok(match found {
        Ok(found) => file_reply(found),
        Err(_) => plain(StatusCode::INTERNAL_SERVER_ERROR, "Internal error"),
    })
}

// ---------- the room API ----------

/// Whether a path belongs to the room API, and the code it names if it names one:
/// `/api/rooms` or `/api/rooms/CODE`, where a code is letters, digits and underscores.
fn room_route(path: &str) -> Option<Option<&str>> {
    let rest = path.strip_prefix("/api/rooms")?;
    if rest.is_empty() {
        return Some(None);
    }
    let code = rest.strip_prefix('/')?;
    let word = !code.is_empty() && code.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_');
    word.then_some(Some(code))
}

/// `GET /api/rooms/CODE` looks a game up, `POST /api/rooms` creates one.
async fn room_api(
    app: &App,
    request: Request<Incoming>,
    code: Option<&str>,
) -> Result<Reply, HangUp> {
    let origin = lan_origin(header_text(&request, header::HOST));
    let describe = |room: RoomInfo| Described {
        code: room.code,
        setup: room.setup,
        origin,
    };

    if let Some(code) = code {
        let room = if request.method() == Method::GET {
            app.engine.find_room(code.to_owned()).await
        } else {
            None
        };
        return Ok(match room {
            Some(room) => json(StatusCode::OK, &describe(room)),
            None => json(
                StatusCode::NOT_FOUND,
                &Failed {
                    error: "This game has ended.",
                },
            ),
        });
    }
    if request.method() != Method::POST {
        return Ok(json(
            StatusCode::METHOD_NOT_ALLOWED,
            &Failed { error: "Use POST." },
        ));
    }
    let Body::Whole(text) = read_body(request.into_body(), ROOM_BODY_LIMIT).await? else {
        return Err(HangUp);
    };
    let Ok(raw) = serde_json::from_slice::<Value>(&text) else {
        return Ok(json(
            StatusCode::BAD_REQUEST,
            &Failed {
                error: "Invalid settings.",
            },
        ));
    };
    Ok(match app.engine.create_room(raw).await {
        Some(room) => json(StatusCode::CREATED, &describe(room)),
        None => json(
            StatusCode::SERVICE_UNAVAILABLE,
            &Failed {
                error: "The server is full. Try again later.",
            },
        ),
    })
}

/// A room as the API describes it.
#[derive(Serialize)]
struct Described {
    code: String,
    setup: innerkarts_sim::setup::GameSetup,
    /// Where other devices can reach this server, when the browser reached it as
    /// localhost and a link to that would only work on this computer.
    #[serde(skip_serializing_if = "Option::is_none")]
    origin: Option<String>,
}

/// An API error.
#[derive(Serialize)]
struct Failed {
    error: &'static str,
}

/// The address to offer in place of a `Host` that only works on this computer.
fn lan_origin(host: Option<&str>) -> Option<String> {
    let (name, port) = split_host(host.unwrap_or("localhost"));
    if !name.eq_ignore_ascii_case("localhost") && name != "127.0.0.1" {
        return None;
    }
    Some(format!("http://{}:{port}", lan_address()?))
}

/// A `Host` header as its name and port, with 80 for a port that is missing or nonsense.
fn split_host(host: &str) -> (&str, u16) {
    match host.rsplit_once(':') {
        Some((name, port)) => (
            name,
            port.parse().ok().filter(|port| *port != 0).unwrap_or(80),
        ),
        None => (host, 80),
    }
}

// ---------- the super user ----------

/// `POST /api/super`: 204 if the name and password are the super user's, 403 otherwise.
/// The browser asks before it shows the weapon menu. The game checks again on `join`.
async fn super_user(app: &App, request: Request<Incoming>) -> Result<Reply, HangUp> {
    let granted = match read_body(request.into_body(), SUPER_BODY_LIMIT).await? {
        Body::Whole(text) => serde_json::from_slice::<Value>(&text).is_ok_and(|login| {
            login.get("name").is_some_and(is_super_name_json)
                && login.get("password").and_then(Value::as_str)
                    == Some(app.super_password.as_str())
        }),
        Body::TooLong => false,
    };
    Ok(empty(if granted {
        StatusCode::NO_CONTENT
    } else {
        StatusCode::FORBIDDEN
    }))
}

// ---------- pieces ----------

/// A request body, read up to a limit.
enum Body {
    /// All of it.
    Whole(Vec<u8>),
    /// It went over the limit and the rest was not read.
    TooLong,
}

/// Reads a body of at most `limit` bytes into memory. A browser that disconnects halfway
/// gets no answer, since there is nobody to give one to.
async fn read_body(mut body: Incoming, limit: usize) -> Result<Body, HangUp> {
    let mut bytes = Vec::new();
    while let Some(frame) = body.frame().await {
        let frame = frame.map_err(|_| HangUp)?;
        if let Some(data) = frame.data_ref() {
            if bytes.len() + data.len() > limit {
                return Ok(Body::TooLong);
            }
            bytes.extend_from_slice(data);
        }
    }
    Ok(Body::Whole(bytes))
}

/// A header's value, if it was sent and is readable text.
fn header_text(request: &Request<Incoming>, name: header::HeaderName) -> Option<&str> {
    request.headers().get(name)?.to_str().ok()
}

/// A reply with a status and nothing else.
pub fn empty(status: StatusCode) -> Reply {
    plain(status, "")
}

/// A reply with a short text and no headers of its own, like `res.end('ok')`.
pub fn plain(status: StatusCode, text: &'static str) -> Reply {
    let mut reply = Response::new(Full::new(Bytes::from_static(text.as_bytes())));
    *reply.status_mut() = status;
    reply
}

/// An API reply. It is never cached: a room can end at any moment.
fn json(status: StatusCode, body: &impl Serialize) -> Reply {
    // These are the two structs above, which always encode.
    let text = serde_json::to_vec(body).unwrap_or_default();
    let mut reply = Response::new(Full::new(Bytes::from(text)));
    *reply.status_mut() = status;
    let headers = reply.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/json"),
    );
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    reply
}

/// The reply for a file, or for the lack of one.
fn file_reply(found: Found) -> Reply {
    let (status, content_type, etag, body) = match found {
        Found::Missing => return plain(StatusCode::NOT_FOUND, "Not found"),
        Found::File {
            content_type,
            etag,
            body,
        } => (StatusCode::OK, content_type, etag, body),
        Found::Unchanged { content_type, etag } => (
            StatusCode::NOT_MODIFIED,
            content_type,
            Some(etag),
            Vec::new(),
        ),
    };
    let mut reply = Response::new(Full::new(Bytes::from(body)));
    *reply.status_mut() = status;
    let headers = reply.headers_mut();
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
    // The browser may keep a copy but has to ask whether it is still good.
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    if let Some(etag) = etag.and_then(|etag| HeaderValue::from_str(&etag).ok()) {
        headers.insert(header::ETAG, etag);
    }
    reply
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_room_api_owns_exactly_its_paths() {
        assert_eq!(room_route("/api/rooms"), Some(None));
        assert_eq!(room_route("/api/rooms/BCDF2"), Some(Some("BCDF2")));
        assert_eq!(room_route("/api/rooms/a_b"), Some(Some("a_b")));
        for other in [
            "/api/rooms/",
            "/api/rooms/AB-CD",
            "/api/rooms/A/B",
            "/api/roomsX",
            "/api/room",
            "/rooms",
        ] {
            assert_eq!(room_route(other), None, "{other}");
        }
    }

    #[test]
    fn a_host_splits_into_name_and_port() {
        assert_eq!(split_host("localhost:3000"), ("localhost", 3000));
        assert_eq!(split_host("localhost"), ("localhost", 80));
        assert_eq!(split_host("example.com:x"), ("example.com", 80));
        assert_eq!(split_host("127.0.0.1:0"), ("127.0.0.1", 80));
    }

    #[test]
    fn only_a_local_host_is_offered_the_network_address() {
        assert_eq!(lan_origin(Some("example.com:3000")), None);
        assert_eq!(lan_origin(Some("192.168.1.20:3000")), None);
        // A machine without a network has no address to offer, which is fine as well.
        if let Some(address) = lan_address() {
            assert_eq!(
                lan_origin(Some("LOCALHOST:3000")),
                Some(format!("http://{address}:3000"))
            );
            assert_eq!(
                lan_origin(Some("127.0.0.1")),
                Some(format!("http://{address}:80"))
            );
            assert_eq!(lan_origin(None), Some(format!("http://{address}:80")));
        }
    }

    #[test]
    fn file_replies_carry_the_headers_of_index_js() {
        let found = Found::File {
            content_type: "text/css; charset=utf-8",
            etag: Some("W/\"abc\"".to_owned()),
            body: b"body{}".to_vec(),
        };
        let reply = file_reply(found);
        assert_eq!(reply.status(), StatusCode::OK);
        assert_eq!(
            reply.headers()[header::CONTENT_TYPE],
            "text/css; charset=utf-8"
        );
        assert_eq!(reply.headers()[header::CACHE_CONTROL], "no-cache");
        assert_eq!(reply.headers()[header::ETAG], "W/\"abc\"");

        let unchanged = file_reply(Found::Unchanged {
            content_type: "image/png",
            etag: "W/\"abc\"".to_owned(),
        });
        assert_eq!(unchanged.status(), StatusCode::NOT_MODIFIED);
        assert_eq!(unchanged.headers()[header::ETAG], "W/\"abc\"");

        let missing = file_reply(Found::Missing);
        assert_eq!(missing.status(), StatusCode::NOT_FOUND);
        assert!(missing.headers().is_empty());
    }
}
