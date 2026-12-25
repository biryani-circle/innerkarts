//! The way in for WebSockets: the handshake that turns an HTTP request into a socket.
//!
//! hyper has parsed the request by the time it gets here. What is left is to check that
//! it really asks for a WebSocket, to answer with the one header that proves the server
//! understood, and to hand the connection over to [`crate::socket`]. Any path will do, as
//! with the Node server. Only `?room=CODE` matters.

use std::sync::Arc;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use hyper::body::Incoming;
use hyper::header::{self, HeaderMap, HeaderValue};
use hyper::{Method, Request, StatusCode};
use hyper_util::rt::TokioIo;
use sha1::{Digest, Sha1};

use crate::http::{App, Reply, empty, plain};
use crate::socket;

/// What RFC 6455 has every server append to the browser's key before hashing it.
const GUID: &str = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

/// Whether a request asks to become something other than HTTP: it says
/// `Connection: Upgrade` and names what to upgrade to.
pub fn wants_upgrade(request: &Request<Incoming>) -> bool {
    let headers = request.headers();
    headers.contains_key(header::UPGRADE) && has_token(headers, header::CONNECTION, "upgrade")
}

/// Answers an upgrade request: 101 and a task for the new socket, or a refusal when the
/// request is not a proper WebSocket handshake.
pub fn accept(app: &Arc<App>, request: Request<Incoming>) -> Reply {
    let accept = match handshake(request.method(), request.headers()) {
        Ok(accept) => accept,
        Err(status) => return plain(status, status.canonical_reason().unwrap_or_default()),
    };
    // ?room=CODE picks a private game. Without it, everyone shares the quick match.
    let room = request
        .uri()
        .query()
        .and_then(|query| query_value(query, "room"));
    // The `ws` package answers with the first subprotocol a client offers. Browsers that
    // offer one insist on getting one back. The game's own client offers none.
    let protocol = request
        .headers()
        .get(header::SEC_WEBSOCKET_PROTOCOL)
        .and_then(|offered| offered.to_str().ok())
        .and_then(|offered| offered.split(',').next())
        .and_then(|first| HeaderValue::from_str(first.trim()).ok());

    let engine = app.engine.clone();
    tokio::spawn(async move {
        // Resolves once hyper has sent the 101 below and let go of the connection.
        if let Ok(upgraded) = hyper::upgrade::on(request).await {
            socket::run(TokioIo::new(upgraded), room, engine).await;
        }
    });

    let mut reply = empty(StatusCode::SWITCHING_PROTOCOLS);
    let headers = reply.headers_mut();
    headers.insert(header::UPGRADE, HeaderValue::from_static("websocket"));
    headers.insert(header::CONNECTION, HeaderValue::from_static("Upgrade"));
    if let Ok(accept) = HeaderValue::from_str(&accept) {
        headers.insert(header::SEC_WEBSOCKET_ACCEPT, accept);
    }
    if let Some(protocol) = protocol {
        headers.insert(header::SEC_WEBSOCKET_PROTOCOL, protocol);
    }
    reply
}

/// Checks a handshake and returns the `Sec-WebSocket-Accept` to answer it with, or the
/// status to refuse it with. The checks and the statuses are those of the `ws` package.
fn handshake(method: &Method, headers: &HeaderMap) -> Result<String, StatusCode> {
    if method != Method::GET {
        return Err(StatusCode::METHOD_NOT_ALLOWED);
    }
    let text = |name| {
        headers
            .get(name)
            .and_then(|value: &HeaderValue| value.to_str().ok())
    };
    if !text(header::UPGRADE).is_some_and(|upgrade| upgrade.eq_ignore_ascii_case("websocket")) {
        return Err(StatusCode::BAD_REQUEST);
    }
    if !matches!(text(header::SEC_WEBSOCKET_VERSION), Some("13" | "8")) {
        return Err(StatusCode::BAD_REQUEST);
    }
    // Sixteen random bytes in base64: 22 characters and two equals signs.
    let key = text(header::SEC_WEBSOCKET_KEY).filter(|key| {
        key.len() == 24
            && key.ends_with("==")
            && key[..22]
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || c == b'+' || c == b'/')
    });
    let key = key.ok_or(StatusCode::BAD_REQUEST)?;
    Ok(STANDARD.encode(Sha1::digest(format!("{key}{GUID}"))))
}

/// Whether a header that lists tokens between commas has this one, in any case.
fn has_token(headers: &HeaderMap, name: header::HeaderName, token: &str) -> bool {
    headers
        .get_all(name)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(','))
        .any(|listed| listed.trim().eq_ignore_ascii_case(token))
}

/// `new URLSearchParams(query).get(name)`: the first value under that name, with `+` as
/// a space and percent escapes decoded. `None` when the name is not there at all, which
/// is different from being there with nothing after it.
fn query_value(query: &str, name: &str) -> Option<String> {
    query.split('&').find_map(|pair| {
        let (key, value) = pair.split_once('=').unwrap_or((pair, ""));
        (form_decode(key) == name).then(|| form_decode(value))
    })
}

/// Decodes one side of a `key=value` pair of a query. Unlike a path, a query forgives:
/// an escape that is not one stays as it is, and bytes that are not UTF-8 become �.
fn form_decode(text: &str) -> String {
    let mut bytes = Vec::with_capacity(text.len());
    let mut rest = text.as_bytes();
    while let Some((&first, tail)) = rest.split_first() {
        let escaped = (first == b'%')
            .then(|| tail.get(..2))
            .flatten()
            .filter(|pair| pair.iter().all(u8::is_ascii_hexdigit))
            .and_then(|pair| std::str::from_utf8(pair).ok())
            .and_then(|pair| u8::from_str_radix(pair, 16).ok());
        match escaped {
            Some(byte) => {
                bytes.push(byte);
                rest = &tail[2..];
            }
            None => {
                bytes.push(if first == b'+' { b' ' } else { first });
                rest = tail;
            }
        }
    }
    String::from_utf8_lossy(&bytes).into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn headers(pairs: &[(&'static str, &'static str)]) -> HeaderMap {
        pairs
            .iter()
            .map(|(name, value)| {
                (
                    header::HeaderName::from_static(name),
                    HeaderValue::from_static(value),
                )
            })
            .collect()
    }

    const GOOD: [(&str, &str); 4] = [
        ("connection", "keep-alive, Upgrade"),
        ("upgrade", "WebSocket"),
        ("sec-websocket-version", "13"),
        ("sec-websocket-key", "dGhlIHNhbXBsZSBub25jZQ=="),
    ];

    #[test]
    fn the_accept_key_is_the_one_from_the_rfc() {
        // The example of RFC 6455, section 1.3.
        let accept = handshake(&Method::GET, &headers(&GOOD)).unwrap();
        assert_eq!(accept, "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=");
        assert!(has_token(&headers(&GOOD), header::CONNECTION, "upgrade"));
    }

    #[test]
    fn a_broken_handshake_is_refused_like_ws_refuses_it() {
        assert_eq!(
            handshake(&Method::POST, &headers(&GOOD)),
            Err(StatusCode::METHOD_NOT_ALLOWED)
        );
        for (name, value) in [
            ("upgrade", "h2c"),
            ("sec-websocket-version", "12"),
            ("sec-websocket-key", "too short"),
            ("sec-websocket-key", "dGhlIHNhbXBsZSBub25jZQ__"),
        ] {
            let mut broken = headers(&GOOD);
            broken.insert(name, HeaderValue::from_static(value));
            assert_eq!(
                handshake(&Method::GET, &broken),
                Err(StatusCode::BAD_REQUEST),
                "{name}: {value}"
            );
        }
        let mut keyless = headers(&GOOD);
        keyless.remove("sec-websocket-key");
        assert_eq!(
            handshake(&Method::GET, &keyless),
            Err(StatusCode::BAD_REQUEST)
        );
    }

    #[test]
    fn the_room_is_read_from_the_query_as_a_browser_writes_it() {
        assert_eq!(query_value("room=BCDF2", "room").as_deref(), Some("BCDF2"));
        assert_eq!(
            query_value("a=1&room=X&room=Y", "room").as_deref(),
            Some("X")
        );
        assert_eq!(query_value("room=", "room").as_deref(), Some(""));
        assert_eq!(query_value("room", "room").as_deref(), Some(""));
        assert_eq!(
            query_value("r%6Fom=a+b%21%zz", "room").as_deref(),
            Some("a b!%zz")
        );
        assert_eq!(query_value("rooms=1&broom=2", "room"), None);
        assert_eq!(query_value("", "room"), None);
    }
}
