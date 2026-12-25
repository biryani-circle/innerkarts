// Records the reference suites (REFERENCE of ../recordings.mjs) from the Node server, which
// it takes out of git: see server.mjs and README.md.
//
//   node tools/export/retired/record.mjs           write the files
//   node tools/export/retired/record.mjs --check   fail if a file on disk is out of date
import fs from 'node:fs';
import { REFERENCE } from '../recordings.mjs';
import { checkOut } from './server.mjs';

const dir = checkOut();
process.env.INNERKARTS_NODE_SERVER = dir;
try {
  // Not before the server is there: the suites are found through this module.
  const { asFiles, recordInArenas, report } = await import('../../export-golden.mjs');
  report(asFiles(await recordInArenas('retired', REFERENCE)), 'node tools/export/retired/record.mjs');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
