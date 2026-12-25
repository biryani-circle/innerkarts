//! The files a browser needs: the page, its scripts, and the rules it shares with the server.
//!
//! This is the static half of the request handler in `server/index.js`, and it answers
//! with the same bytes and the same headers. Everything here reads the disk and blocks, so
//! the HTTP side runs it off the thread the matches tick on.

use std::fs;
use std::path::{Component, Path, PathBuf};

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use sha1::{Digest, Sha1};

use crate::fingerprint::read_build;

/// The page itself. It is the one file that is changed on its way out.
const INDEX: &str = "/index.html";

/// What to answer for a file.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Found {
    /// Nothing there, or nothing the browser may have.
    Missing,
    /// The file.
    File {
        /// Its `Content-Type`.
        content_type: &'static str,
        /// Its weak `ETag`. The page has none: it is different for every build.
        etag: Option<String>,
        /// Its bytes.
        body: Vec<u8>,
    },
    /// The browser already has this version: answer 304 with these headers and no body.
    Unchanged {
        /// The `Content-Type` the file would have had.
        content_type: &'static str,
        /// The `ETag` that matched.
        etag: String,
    },
}

/// The directories the server hands files out of, and what it writes into the page.
#[derive(Clone, Debug)]
pub struct Statics {
    /// URL prefix and directory, tried in this order. The first prefix that fits decides.
    mounts: [(&'static str, PathBuf); 3],
    /// Where the shared scripts are, for the page's fingerprint.
    shared: PathBuf,
    /// The fingerprint read at startup, for when the scripts cannot be read later.
    build: String,
    /// The name of the arena this server plays.
    arena: String,
    /// Whether bots play in the quick match.
    bots_enabled: bool,
    /// Whether the super user's tools are on. The page is told with `data-debug`.
    debug_tools: bool,
}

impl Statics {
    /// Serves from the directory that holds `public/`, `shared/` and
    /// `node_modules/three/build/`.
    ///
    /// `debug_tools` marks the page for the super user's tools, as the `data-debug`
    /// attribute of its `<html>`.
    pub fn new(
        root: &Path,
        build: String,
        arena: &str,
        bots_enabled: bool,
        debug_tools: bool,
    ) -> Self {
        Statics {
            mounts: [
                ("/shared/", root.join("shared")),
                ("/vendor/", root.join("node_modules/three/build")),
                ("/", root.join("public")),
            ],
            shared: root.join("shared"),
            build,
            arena: arena.to_owned(),
            bots_enabled,
            debug_tools,
        }
    }

    /// Finds the file for a request path, already decoded by [`request_path`].
    /// `if_none_match` is that header as the browser sent it.
    pub fn find(&self, url_path: &str, if_none_match: Option<&str>) -> Found {
        let url_path = if url_path == "/" { INDEX } else { url_path };
        let Some(file) = self.locate(url_path) else {
            return Found::Missing;
        };
        let Ok(data) = fs::read(&file) else {
            return Found::Missing;
        };
        let content_type = content_type(&file);
        if url_path == INDEX {
            let html = self.rewrite_index(&String::from_utf8_lossy(&data));
            return Found::File {
                content_type,
                etag: None,
                body: html.into_bytes(),
            };
        }
        // The browser asks each time but only downloads what changed.
        let etag = etag(&data);
        if if_none_match.is_some_and(|theirs| matches(theirs, &etag)) {
            Found::Unchanged { content_type, etag }
        } else {
            Found::File {
                content_type,
                etag: Some(etag),
                body: data,
            }
        }
    }

    /// The file a path names, if it lies inside the directory its prefix is mounted on.
    fn locate(&self, url_path: &str) -> Option<PathBuf> {
        let (prefix, dir) = self
            .mounts
            .iter()
            .find(|(prefix, _)| url_path.starts_with(prefix))?;
        let rest = &url_path[prefix.len()..];
        // "a.js/" names a directory, and no file, even where "a.js" exists.
        if rest.ends_with('/') || rest.contains('\0') {
            return None;
        }
        let file = join(dir, rest);
        // A path can climb out with "..", which arrives here when its slashes were
        // written as %2F. Whatever does not end up inside the directory is not served.
        file.starts_with(dir).then_some(file)
    }

    /// Fills in what the page learns from the server: the fingerprint of the scripts on
    /// disk right now, which can be newer than this process, the arena, and whether there
    /// are bots.
    fn rewrite_index(&self, html: &str) -> String {
        let build = read_build(&self.shared).unwrap_or_else(|_| self.build.clone());
        let mut html = html.replacen("data-build=\"\"", &format!("data-build=\"{build}\""), 1);
        if self.debug_tools {
            html = html.replacen("<html ", "<html data-debug ", 1);
        }
        if self.arena == "stormspire" {
            html = html
                .replacen("data-arena=\"showdown\"", "data-arena=\"stormspire\"", 1)
                .replacen("Showdown arena", "Stormspire Isles arena", 1);
        }
        if !self.bots_enabled {
            html = html.replacen("Bots fill empty slots.", "Bots are off.", 1);
        }
        html
    }
}

/// The path a request asks for: `decodeURIComponent(new URL(target, 'http://x').pathname)`.
///
/// `path` is the request target without its query. First the dot segments are resolved
/// the way a URL parser does it, where `..` cannot climb above the root. Then the percent
/// escapes are decoded. The order matters: `%2F` only becomes a slash after the dots were
/// resolved, so a path can still hold `..` afterwards, and [`Statics::find`] deals with it.
///
/// `None` for escapes that are not valid UTF-8. Node throws there and the request takes
/// the whole server down. Here it is a bad request.
pub fn request_path(path: &str) -> Option<String> {
    let mut segments: Vec<&str> = Vec::new();
    let mut parts = path.split(['/', '\\']).skip(1).peekable();
    while let Some(part) = parts.next() {
        let last = parts.peek().is_none();
        match part.to_ascii_lowercase().as_str() {
            ".." | ".%2e" | "%2e." | "%2e%2e" => {
                segments.pop();
                if last {
                    segments.push("");
                }
            }
            "." | "%2e" => {
                if last {
                    segments.push("");
                }
            }
            _ => segments.push(part),
        }
    }
    percent_decode(&format!("/{}", segments.join("/")))
}

/// `decodeURIComponent`: every `%XX` becomes its byte, and the bytes have to be UTF-8.
fn percent_decode(text: &str) -> Option<String> {
    let mut bytes = Vec::with_capacity(text.len());
    let mut rest = text.as_bytes();
    while let Some((&first, tail)) = rest.split_first() {
        if first == b'%' {
            let digits = tail
                .get(..2)
                .and_then(|pair| std::str::from_utf8(pair).ok())?;
            // `from_str_radix` alone would also take a sign.
            if !digits.bytes().all(|digit| digit.is_ascii_hexdigit()) {
                return None;
            }
            bytes.push(u8::from_str_radix(digits, 16).ok()?);
            rest = &tail[2..];
        } else {
            bytes.push(first);
            rest = tail;
        }
    }
    String::from_utf8(bytes).ok()
}

/// `path.join(dir, rest)`: the two put together, with `.` dropped and `..` stepping back,
/// worked out on the names alone without asking the disk.
fn join(dir: &Path, rest: &str) -> PathBuf {
    let mut file = dir.to_path_buf();
    for part in Path::new(rest).components() {
        match part {
            Component::Normal(name) => file.push(name),
            Component::ParentDir => {
                file.pop();
            }
            Component::CurDir | Component::RootDir | Component::Prefix(_) => {}
        }
    }
    file
}

/// The `Content-Type` for a file, by the end of its name. The table of `server/index.js`.
fn content_type(file: &Path) -> &'static str {
    // As `path.extname` has it: a name that only starts with a dot has no extension.
    let name = file
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or_default();
    let extension = match name.rfind('.') {
        Some(dot) if dot > 0 => &name[dot..],
        _ => "",
    };
    match extension {
        ".html" => "text/html; charset=utf-8",
        ".js" => "text/javascript; charset=utf-8",
        ".css" => "text/css; charset=utf-8",
        ".png" => "image/png",
        ".svg" => "image/svg+xml",
        ".ico" => "image/x-icon",
        _ => "application/octet-stream",
    }
}

/// A weak ETag: the SHA-1 of the bytes in URL-safe base64, as `W/"…"`.
fn etag(data: &[u8]) -> String {
    format!("W/\"{}\"", URL_SAFE_NO_PAD.encode(Sha1::digest(data)))
}

/// Whether an `If-None-Match` header names this ETag. Browsers send it back as they got
/// it, and some proxies strip the weakness mark, so both spellings count and nothing else.
fn matches(if_none_match: &str, etag: &str) -> bool {
    fn strong(tag: &str) -> &str {
        tag.strip_prefix("W/").unwrap_or(tag)
    }
    strong(if_none_match) == strong(etag)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::TempDir;

    const PAGE: &str = r#"<html data-build="" data-arena="showdown"><p>Showdown arena</p><p>Bots fill empty slots.</p> data-build="""#;

    fn site() -> (TempDir, Statics) {
        let dir = TempDir::new("statics");
        dir.write("public/index.html", PAGE);
        dir.write("public/js/main.js", "main();");
        dir.write("public/style.css", "body{}");
        dir.write("public/icon.png", [0x89, b'P', b'N', b'G']);
        dir.write("public/.env", "hidden");
        dir.write("public/notes", "plain");
        dir.write("shared/net.js", "export const TICK_HZ = 128;");
        dir.write("node_modules/three/build/three.module.js", "three");
        dir.write("secret.txt", "outside every mount");
        dir.write("public-old/main.js", "next to public");
        let statics = Statics::new(
            dir.path(),
            "startup00000".to_owned(),
            "showdown",
            true,
            false,
        );
        (dir, statics)
    }

    fn body(found: Found) -> String {
        match found {
            Found::File { body, .. } => String::from_utf8(body).unwrap(),
            other => panic!("expected a file, got {other:?}"),
        }
    }

    #[test]
    fn each_mount_serves_its_own_directory() {
        let (_dir, statics) = site();
        assert_eq!(body(statics.find("/js/main.js", None)), "main();");
        assert_eq!(
            body(statics.find("/shared/net.js", None)),
            "export const TICK_HZ = 128;"
        );
        assert_eq!(body(statics.find("/vendor/three.module.js", None)), "three");
        for missing in [
            "/nope.js",
            "/shared/",
            "/shared",
            "/js",
            "/js/main.js/",
            "/vendor/x",
        ] {
            assert_eq!(statics.find(missing, None), Found::Missing, "{missing}");
        }
    }

    #[test]
    fn content_types_follow_the_table() {
        let (_dir, statics) = site();
        let kind = |path: &str| match statics.find(path, None) {
            Found::File { content_type, .. } => content_type,
            other => panic!("{path}: {other:?}"),
        };
        assert_eq!(kind("/"), "text/html; charset=utf-8");
        assert_eq!(kind("/js/main.js"), "text/javascript; charset=utf-8");
        assert_eq!(kind("/style.css"), "text/css; charset=utf-8");
        assert_eq!(kind("/icon.png"), "image/png");
        assert_eq!(kind("/notes"), "application/octet-stream");
        assert_eq!(
            kind("/.env"),
            "application/octet-stream",
            "a leading dot is no extension"
        );
    }

    #[test]
    fn a_path_cannot_climb_out_of_its_mount() {
        let (_dir, statics) = site();
        // What is left after `request_path` when the slashes were sent as %2F.
        for escape in [
            "/../secret.txt",
            "/js/../../secret.txt",
            "/shared/../secret.txt",
            "/shared/../public/index.html",
            "/../public-old/main.js",
            "/vendor/../../../secret.txt",
            "/js/main.js\0.png",
        ] {
            assert_eq!(statics.find(escape, None), Found::Missing, "{escape}");
        }
        // Stepping back inside the mount is only a longer way to the same file.
        assert_eq!(body(statics.find("/js/../js/main.js", None)), "main();");
        assert_eq!(
            body(statics.find("/shared/../shared/net.js", None)),
            "export const TICK_HZ = 128;"
        );
    }

    #[test]
    fn request_paths_resolve_dots_before_they_decode() {
        for (target, path) in [
            ("/", "/"),
            ("/js/main.js", "/js/main.js"),
            ("/js/../style.css", "/style.css"),
            ("/../../etc/passwd", "/etc/passwd"),
            ("/a/%2e%2E/b", "/b"),
            ("/a/./b/.", "/a/b/"),
            ("/a/b/..", "/a/"),
            ("/%69ndex.html", "/index.html"),
            ("/caf%C3%A9.js", "/café.js"),
            ("/..%2f..%2fsecret.txt", "/../../secret.txt"),
            ("/js\\main.js", "/js/main.js"),
        ] {
            assert_eq!(request_path(target).as_deref(), Some(path), "{target}");
        }
        for broken in ["/%", "/%zz", "/%+1", "/%ff", "/%c3"] {
            assert_eq!(request_path(broken), None, "{broken}");
        }
    }

    #[test]
    fn an_etag_is_the_sha1_of_the_file_and_a_match_is_not_sent_again() {
        let (_dir, statics) = site();
        let Found::File {
            etag: Some(etag), ..
        } = statics.find("/js/main.js", None)
        else {
            panic!("a script has an ETag");
        };
        // crypto.createHash('sha1').update('main();').digest('base64url')
        assert_eq!(etag, "W/\"8P6ngmclm5jkTechV196wDzaEXs\"");

        let unchanged = Found::Unchanged {
            content_type: "text/javascript; charset=utf-8",
            etag: etag.clone(),
        };
        assert_eq!(statics.find("/js/main.js", Some(&etag)), unchanged);
        assert_eq!(
            statics.find("/js/main.js", Some(&etag[2..])),
            unchanged,
            "without W/"
        );
        for other in ["W/\"something-else\"", "*", "", &format!("{etag}, W/\"x\"")] {
            assert!(
                matches!(statics.find("/js/main.js", Some(other)), Found::File { .. }),
                "{other}"
            );
        }
    }

    #[test]
    fn the_page_gets_the_fingerprint_of_the_scripts_on_disk() {
        let (dir, statics) = site();
        let build = read_build(&dir.path().join("shared")).unwrap();
        let expected = PAGE.replacen("data-build=\"\"", &format!("data-build=\"{build}\""), 1);
        assert_eq!(body(statics.find("/", None)), expected);
        assert_eq!(body(statics.find("/index.html", None)), expected);
        assert!(
            expected.ends_with("data-build=\"\""),
            "only the first is filled in"
        );
        assert!(
            matches!(
                statics.find("/", Some("anything")),
                Found::File { etag: None, .. }
            ),
            "the page is always sent, and without an ETag"
        );

        dir.write("shared/net.js", "export const TICK_HZ = 256;");
        assert_ne!(
            body(statics.find("/", None)),
            expected,
            "newer scripts, newer fingerprint"
        );
    }

    #[test]
    fn the_page_names_the_arena_and_says_when_bots_are_off() {
        let (dir, _) = site();
        let page = body(
            Statics::new(dir.path(), String::new(), "stormspire", false, true).find("/", None),
        );
        assert!(
            page.starts_with("<html data-debug data-build="),
            "marked for the super user's tools"
        );
        assert!(page.contains("data-arena=\"stormspire\""));
        assert!(page.contains("<p>Stormspire Isles arena</p><p>Bots are off.</p>"));

        fs::remove_dir_all(dir.path().join("shared")).unwrap();
        let page = body(
            Statics::new(
                dir.path(),
                "startup00000".to_owned(),
                "showdown",
                true,
                false,
            )
            .find("/", None),
        );
        assert!(
            !page.contains("data-debug"),
            "no tools where everyone plays"
        );
        assert!(
            page.contains("data-build=\"startup00000\""),
            "falls back to the startup fingerprint"
        );
        assert!(page.contains("Showdown arena") && page.contains("Bots fill empty slots."));
    }
}
