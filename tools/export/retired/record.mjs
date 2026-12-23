// Records the frozen suites (../frozen.mjs) again. This plays the Node server, so it only
// runs in a checkout that still has server/*.js: see README.md.
//
//   node tools/export/retired/record.mjs           write the files
//   node tools/export/retired/record.mjs --check   fail if a file on disk is out of date
import { FROZEN } from '../frozen.mjs';
import { asFiles, recordInArenas, report } from '../../export-golden.mjs';

report(asFiles(await recordInArenas('retired', FROZEN)), 'node tools/export/retired/record.mjs');
