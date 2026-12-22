// Fingerprint of the rules and maps that the server and browser must agree on.
import crypto from 'node:crypto';
import fs from 'node:fs';

const shared = new URL('../shared/', import.meta.url);
export function readBuild() {
  const hash = crypto.createHash('sha1');
  for (const file of fs.readdirSync(shared).sort()) if (file.endsWith('.js')) hash.update(file).update(fs.readFileSync(new URL(file, shared)));
  return hash.digest('hex').slice(0, 12);
}
export const BUILD = readBuild(); // what this process is running
