//! The fingerprint of the rules and maps that the server and the browser must agree on.
//!
//! `server/build.js` in Rust. The browser's scripts carry the fingerprint the page was
//! served with, and `welcome` carries the one the server runs. When they differ the
//! browser reloads, so nobody predicts their kart with rules the server no longer plays by.

use std::fmt::Write as _;
use std::fs;
use std::io;
use std::path::Path;

use sha1::{Digest, Sha1};

/// How many hex digits of the hash make the fingerprint.
const LENGTH: usize = 12;

/// Reads the fingerprint of the scripts in `shared`, the directory of that name.
///
/// It is the start of a SHA-1 over every `*.js` file there, in the order of their names:
/// each file's name, then its bytes. That is what `readBuild()` computes, and the two must
/// agree, since a page served by this server may talk to a Node one and the other way
/// round. JavaScript sorts names by UTF-16 code unit and this sorts them by byte, which is
/// the same order for the plain names these files have.
pub fn read_build(shared: &Path) -> io::Result<String> {
    let mut names = Vec::new();
    for entry in fs::read_dir(shared)? {
        let name = entry?.file_name();
        // A name that is not Unicode could not be named by a script either.
        if let Some(name) = name.to_str().filter(|name| name.ends_with(".js")) {
            names.push(name.to_owned());
        }
    }
    names.sort_unstable();

    let mut hash = Sha1::new();
    for name in &names {
        hash.update(name.as_bytes());
        hash.update(fs::read(shared.join(name))?);
    }
    let mut hex = String::with_capacity(LENGTH);
    for byte in hash.finalize().iter().take(LENGTH / 2) {
        let _ = write!(hex, "{byte:02x}");
    }
    Ok(hex)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::{TempDir, repository};
    use std::process::Command;

    #[test]
    fn hashes_names_and_bytes_in_name_order() {
        let dir = TempDir::new("fingerprint");
        dir.write("b.js", "two");
        dir.write("a.js", "one");
        dir.write("notes.txt", "not a script");
        // sha1("a.js" + "one" + "b.js" + "two")
        let mut hash = Sha1::new();
        hash.update(b"a.jsoneb.jstwo");
        let expected: String = hash
            .finalize()
            .iter()
            .take(6)
            .map(|b| format!("{b:02x}"))
            .collect();
        assert_eq!(read_build(dir.path()).unwrap(), expected);

        dir.write("a.js", "changed");
        assert_ne!(read_build(dir.path()).unwrap(), expected);
    }

    #[test]
    fn a_missing_directory_is_an_error() {
        assert!(read_build(Path::new("/nowhere/shared")).is_err());
    }

    #[test]
    fn agrees_with_node_on_this_repository() {
        let root = repository();
        let node = Command::new("node")
            .current_dir(&root)
            .args([
                "--input-type=module",
                "-e",
                "import { readBuild } from './server/build.js'; process.stdout.write(readBuild());",
            ])
            .output()
            .expect("node has to be installed to compare fingerprints");
        assert!(
            node.status.success(),
            "{}",
            String::from_utf8_lossy(&node.stderr)
        );
        let ours = read_build(&root.join("shared")).unwrap();
        assert_eq!(ours, String::from_utf8(node.stdout).unwrap());
        assert_eq!(ours.len(), LENGTH);
    }
}
