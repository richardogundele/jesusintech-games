#!/usr/bin/env node
// Every third-party file the repo carries has to be in the licence register (tools/asset-licences.json).
//   1. each tracked file under public/ matches exactly one entry
//   2. each entry names a source, a licence and whether it ships, and was checked against its source
//   3. a file that must not ship (ships: false) is not in dist/, when a build is there to look at
//   4. a licence that requires a credit has one where a player can read it: the About panel in src/launcher.js
//   5. no entry is left matching nothing (a file was removed or renamed and its entry forgotten)
//   node tools/licence-check.mjs        exits 1 on any failure
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const register = JSON.parse(fs.readFileSync(path.join(REPO, 'tools/asset-licences.json'), 'utf8'));
const tracked = execFileSync('git', ['ls-files', 'public'], { cwd: REPO, encoding: 'utf8' }).split('\n').filter(Boolean);
const about = fs.readFileSync(path.join(REPO, 'src/launcher.js'), 'utf8');
const hasDist = fs.existsSync(path.join(REPO, 'dist/index.html'));

let fails = 0;
const fail = (msg) => { console.log(`FAIL ${msg}`); fails++; };

const entries = register.files.map((e) => ({ ...e, re: new RegExp(e.match), hits: 0 }));
for (const [i, e] of entries.entries()) {
  for (const k of ['what', 'source', 'licence', 'checked']) if (!e[k]) fail(`entry ${i} (${e.match}) has no "${k}"`);
  if (e.ships === undefined) fail(`entry ${i} (${e.match}) does not say whether it ships`);
  if (/^CC-BY/.test(e.licence) && e.ships !== false && !(e.credit || []).length) {
    fail(`${e.match}: ${e.licence} ships but names no credit to look for in the About panel`);
  }
  if (e.licence === 'UNCONFIRMED' && e.ships !== false) fail(`${e.match}: an unconfirmed licence must not ship`);
}
for (const e of register.runtime) {
  for (const k of ['what', 'source', 'licence', 'checked']) if (!e[k]) fail(`runtime entry "${e.what || '?'}" has no "${k}"`);
}

for (const file of tracked) {
  const found = entries.filter((e) => e.re.test(file));
  if (!found.length) { fail(`${file} is not in the licence register`); continue; }
  if (found.length > 1) fail(`${file} matches ${found.length} register entries`);
  const e = found[0];
  e.hits++;
  // a file that must not ship is not in the build
  if (hasDist && e.ships === false && fs.existsSync(path.join(REPO, 'dist', file.replace(/^public\//, '')))) {
    fail(`${file} must not ship (${e.licence}) but is in dist/`);
  }
}
for (const e of entries) if (!e.hits) fail(`register entry ${e.match} matches no tracked file`);

// A file whose licence does not clearly allow redistribution is kept out of the build, but tracking it
// in git publishes it too if the repository is public. This script cannot see the repository's
// visibility, so it warns and leaves the exit code alone.
for (const e of entries) {
  if (e.publicRepo === false && e.hits) console.log(`WARN ${e.hits} tracked file(s) under ${e.match} (${e.licence}) should not be in a public repository`);
}

// credits a player can read
for (const e of [...entries, ...register.runtime]) {
  if (e.ships === false) continue;
  for (const name of e.credit || []) {
    if (!about.includes(name)) fail(`"${name}" (${e.licence}: ${e.what}) is not credited in the About panel (src/launcher.js)`);
  }
}

const shipped = entries.filter((e) => e.ships !== false).length;
console.log(fails
  ? `\n${fails} licence problem(s)`
  : `ok   ${tracked.length} files under public/ covered by ${entries.length} register entries (${shipped} ship), ${register.runtime.length} run-time entries` +
    (hasDist ? ', dist/ carries nothing it must not' : ' (no dist/ to check: run npm run build first for that part)'));
process.exit(fails ? 1 : 0);
