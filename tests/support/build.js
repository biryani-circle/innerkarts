// The fingerprint of the rules and maps that the server and the browser must agree on,
// worked out the way the server does it (read_build in server/src/fingerprint.rs): the
// start of a SHA-1 over every *.js file in shared/, in the order of their names, each
// file's name and then its bytes.
import crypto from 'node:crypto';
import fs from 'node:fs';

const shared = new URL('../../shared/', import.meta.url);

export function readBuild() {
  const hash = crypto.createHash('sha1');
  for (const file of fs.readdirSync(shared).sort()) if (file.endsWith('.js')) hash.update(file).update(fs.readFileSync(new URL(file, shared)));
  return hash.digest('hex').slice(0, 12);
}
