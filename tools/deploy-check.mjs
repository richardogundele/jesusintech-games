#!/usr/bin/env node
// Checks the live deployment, not the repo: what a visitor's browser is actually sent.
//   1. the security headers netlify.toml sets are the ones served, value for value
//   2. the Content-Security-Policy allows no inline or eval script and no origin the game does not use
//   3. http and the old host redirect to the https game
//   4. nothing private is served: the unlicensed model, source maps, the repo, the town source maps
//   5. the game's own files are served: the page, its script and style, the packed city map
//   node tools/deploy-check.mjs [https://driveuk.jesusintech.com]        exits 1 on any failure
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = (process.argv[2] || 'https://driveuk.jesusintech.com').replace(/\/$/, '');
const HOST = new URL(BASE).host;

let fails = 0, passes = 0;
const ok = (cond, msg) => { if (cond) passes++; else { console.log(`FAIL ${msg}`); fails++; } };
const get = (url, opts = {}) => fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(30000), ...opts });

// the headers netlify.toml promises for every path
const toml = fs.readFileSync(path.join(REPO, 'netlify.toml'), 'utf8');
const block = toml.split('[[headers]]').find((b) => /for\s*=\s*"\/\*"/.test(b)) || '';
const want = Object.fromEntries([...block.matchAll(/^\s*([A-Za-z-]+)\s*=\s*"([^"]*)"\s*$/gm)].map((m) => [m[1].toLowerCase(), m[2]]));
delete want.for;
ok(Object.keys(want).length >= 8, `netlify.toml: expected the security headers under for = "/*", found ${Object.keys(want).length}`);

const page = await get(`${BASE}/`);
ok(page.status === 200, `${BASE}/ answered ${page.status}`);
for (const [name, value] of Object.entries(want)) {
  ok(page.headers.get(name) === value, `${name}: served "${page.headers.get(name)}", netlify.toml says "${value}"`);
}

// the policy itself, whatever netlify.toml says
const csp = Object.fromEntries((page.headers.get('content-security-policy') || '').split(';').map((d) => d.trim().split(/\s+/)).filter((d) => d[0]).map(([k, ...v]) => [k, v]));
const script = csp['script-src'] || csp['default-src'] || [];
ok(script.length > 0, 'no script-src in the Content-Security-Policy');
for (const bad of ["'unsafe-inline'", "'unsafe-eval'", '*', 'data:', 'http:', 'https:']) ok(!script.includes(bad), `script-src allows ${bad}`);
ok((csp['object-src'] || []).join() === "'none'", "object-src is not 'none'");
ok((csp['frame-ancestors'] || []).join() === "'none'", "frame-ancestors is not 'none'");
ok((csp['base-uri'] || []).join() === "'self'", "base-uri is not 'self'");
const ALLOWED = new Set(['https://fonts.googleapis.com', 'https://fonts.gstatic.com', 'https://admin.jesusintech.com']);
for (const [dir, values] of Object.entries(csp)) {
  for (const v of values) if (/^https?:\/\//.test(v)) ok(ALLOWED.has(v), `${dir} allows ${v}, which the game is not known to use`);
}
const hsts = page.headers.get('strict-transport-security') || '';
ok(Number(/max-age=(\d+)/.exec(hsts)?.[1] || 0) >= 31536000, `Strict-Transport-Security max-age under a year: "${hsts}"`);
ok(!page.headers.get('set-cookie'), 'the page sets a cookie');

// redirects
const plain = await get(`http://${HOST}/`);
ok([301, 308].includes(plain.status) && (plain.headers.get('location') || '').startsWith(`https://${HOST}`), `http://${HOST}/ answered ${plain.status} to "${plain.headers.get('location')}"`);
if (HOST === 'driveuk.jesusintech.com') {
  const old = await get('https://games.jesusintech.com/');
  ok(old.status === 301 && (old.headers.get('location') || '').startsWith(BASE), `games.jesusintech.com answered ${old.status} to "${old.headers.get('location')}"`);
}

// the page's own script and style, and nothing loaded from anywhere unexpected
const html = await page.text();
const refs = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
const js = refs.find((r) => /^\/assets\/main-[\w-]+\.js$/.test(r));
const css = refs.find((r) => /^\/assets\/main-[\w-]+\.css$/.test(r));
ok(js, 'index.html names no /assets/main-*.js');
ok(css, 'index.html names no /assets/main-*.css');
ok(!/<script(?![^>]*\bsrc=)[^>]*>\s*[^<\s]/.test(html), 'index.html carries an inline script');
for (const r of refs) {
  if (/^https?:\/\//.test(r)) ok(new URL(r).host === HOST || ALLOWED.has(new URL(r).origin) || /^(www\.)?openstreetmap\.org$/.test(new URL(r).host), `index.html points at ${r}`);
}

const served = [js, css, '/assets/city/region.bin', '/manifest.webmanifest', '/sw.js', '/assets/character/ROCKETBOX-LICENSE.md', '/assets/models/cars/CREDITS.json', '/assets/kent/ATTRIBUTION.txt'].filter(Boolean);
for (const p of served) {
  const r = await get(`${BASE}${p}`, { method: 'HEAD' });
  ok(r.status === 200, `${p} answered ${r.status}`);
  ok(r.headers.get('x-content-type-options') === 'nosniff', `${p} is served without X-Content-Type-Options: nosniff`);
}
const sw = await get(`${BASE}/sw.js`, { method: 'HEAD' });
ok(/no-cache/.test(sw.headers.get('cache-control') || ''), `sw.js Cache-Control is "${sw.headers.get('cache-control')}"`);

// what must not be there. Netlify answers an unknown path 404; a 200 here is a leak.
const PRIVATE = [
  '/assets/models/ferrari.glb', '/assets/models/ferrari_ao.png', '/assets/models/michelle.glb', '/assets/models/soldier.glb',
  '/assets/kent/region.json', '/assets/london/region.json', '/assets/city/region.json',
  '/.git/config', '/.git/HEAD', '/.env', '/package.json', '/package-lock.json', '/vite.config.js', '/netlify.toml',
  '/src/main.js', '/tools/lesson-check.mjs', '/jotings.md', '/README.md', '/lab.html', '/kentlab.html', '/signlab.html',
  ...(js ? [`${js}.map`] : []), ...(css ? [`${css}.map`] : []),
];
for (const p of PRIVATE) {
  const r = await get(`${BASE}${p}`, { method: 'HEAD' });
  ok(r.status === 404, `${p} answered ${r.status}, expected 404`);
}
if (js) {
  const code = await (await get(`${BASE}${js}`)).text();
  ok(!/sourceMappingURL=/.test(code), 'the game script points at a source map');
  ok(!/__game\b/.test(code), 'the game script still carries the window.__game debug handle');
}

console.log(fails ? `\n${fails} problem(s) on ${BASE} (${passes} checks passed)` : `ok   ${BASE}: ${passes} checks passed`);
process.exit(fails ? 1 : 0);
