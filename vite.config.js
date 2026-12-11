import { defineConfig } from 'vite';
import fs from 'node:fs';
import path from 'node:path';
import { CITY } from './tools/driving-city.mjs';
import { REGIONS } from './tools/regions.mjs';

// dev only: POST a JPEG data URL to /__shot?name=foo and it is saved to shots/foo.jpg
// (lets automated checks capture frames even when no window is visible; local origins only)
const LOCAL_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;
const shotSaver = {
  name: 'shot-saver',
  apply: 'serve',
  configureServer(server) {
    server.middlewares.use('/__shot', (req, res) => {
      const origin = req.headers.origin || '';
      if (origin && !LOCAL_ORIGIN.test(origin)) { res.statusCode = 403; return res.end('forbidden'); }
      if (req.method !== 'POST') { res.statusCode = 405; return res.end(); }
      const name = path.basename((new URL(req.url, 'http://localhost').searchParams.get('name') || 'live').replace(/[^a-z0-9_-]/gi, ''));
      if (!name) { res.statusCode = 400; return res.end('bad name'); }
      let body = '';
      req.on('data', (c) => { body += c; if (body.length > 20e6) req.destroy(); });
      req.on('end', () => {
        if (!/^data:image\/(jpeg|png|webp);base64,/.test(body)) { res.statusCode = 400; return res.end('bad image'); }
        const b64 = body.replace(/^data:image\/\w+;base64,/, '');
        const dir = path.join(server.config.root, 'shots');
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, `${name}.jpg`), Buffer.from(b64, 'base64'));
        res.end('ok');
      });
    });
  },
};

// dev only, OPT-IN (run with ASSET_INBOX=1): POST raw bytes to /__save?name=foo.glb to write into
// assets-src/inbox/foo.glb. Off by default so running `npm run dev` never exposes a cross-origin upload sink.
const fileInbox = {
  name: 'file-inbox',
  apply: 'serve',
  configureServer(server) {
    if (process.env.ASSET_INBOX !== '1') return;
    server.middlewares.use('/__save', (req, res) => {
      const origin = req.headers.origin || '';
      if (origin && !LOCAL_ORIGIN.test(origin)) { res.statusCode = 403; return res.end('forbidden'); }
      const cors = origin ? { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'content-type' } : {};
      if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
      if (req.method !== 'POST') { res.writeHead(405, cors); return res.end(); }
      const u = new URL(req.url, 'http://localhost');
      const name = path.basename((u.searchParams.get('name') || 'file.bin').replace(/[^a-z0-9._-]/gi, ''));
      const overwrite = u.searchParams.get('overwrite') === '1';
      const dir = path.join(server.config.root, 'assets-src', 'inbox');
      const target = path.join(dir, name);
      if (!overwrite && fs.existsSync(target)) { res.writeHead(409, cors); return res.end('exists'); }
      const chunks = []; let n = 0;
      req.on('data', (c) => { chunks.push(c); n += c.length; if (n > 200e6) req.destroy(); });
      req.on('end', () => {
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(target, Buffer.concat(chunks));
        res.writeHead(200, cors); res.end(String(n));
      });
    });
  },
};

const OUT = 'dist'; // published at the root of games.jesusintech.com

// build only: keep the Ferrari model (licence unconfirmed) off the public site
const stripPrivate = {
  name: 'strip-private',
  apply: 'build',
  closeBundle() {
    for (const f of ['assets/models/ferrari.glb', 'assets/models/ferrari_ao.png']) fs.rmSync(path.join(OUT, f), { force: true });
  },
};

// build only: a town's own region.json is what city-merge.mjs reads to bake Driving City. It has to sit
// in public/ for the lab pages and the tools, but nothing the game ships ever fetches one: the game
// downloads the merged assets/city/region.json instead. Vite copies public/ wholesale, so without this
// the deploy carried every source map as well as the city made out of them -- 124 MB nobody asks for.
// A town is kept only if some builder can still load it on its own (REGION_WORLDS in main.js).
// ATTRIBUTION.txt stays either way: that is the OpenStreetMap credit, not data.
const RUNTIME_REGIONS = new Set(['city', ...Object.keys(REGIONS).filter((id) => REGIONS[id].ready)]);
const stripSourceMaps = {
  name: 'strip-source-region-maps',
  apply: 'build',
  closeBundle() {
    const dir = path.join(OUT, 'assets');
    let n = 0, bytes = 0;
    for (const id of new Set(['kent', ...Object.keys(REGIONS), ...CITY.areas.map((a) => a.src || a.id)])) {
      if (RUNTIME_REGIONS.has(id)) continue;
      const f = path.join(dir, id, 'region.json');
      if (!fs.existsSync(f)) continue;
      bytes += fs.statSync(f).size; n++;
      fs.rmSync(f, { force: true });
    }
    if (n) console.log(`  strip-source-region-maps: ${n} town maps left out of the deploy (${(bytes / 1048576).toFixed(0)} MB); the city they bake into still ships`);
  },
};

// build only: drop unused dev-lab assets and legacy JPG duplicates from dist so deploys stay lean
const LAB_MODELS = [
  'island_tree_02', 'island_tree_03', 'shrub_02', 'shrub_04',
  'coastal_cliff_01', 'coastal_cliff_02', 'mountainside',
  'coast_rocks_01', 'coast_rocks_02', 'boulder_01',
  'modern_arm_chair_01', 'sofa_03', 'modern_coffee_table_01', 'outdoor_table_chair_set_01',
  'michelle', 'soldier',
];
const stripUnusedAssets = {
  name: 'strip-unused-assets',
  apply: 'build',
  closeBundle() {
    const remove = [
      'assets/ph/hdri/kloofendal_48d_partly_cloudy_puresky_4k.hdr',
      'assets/ph/hdri/kloofendal_43d_clear_puresky_4k.hdr',
      'assets/ph/tex/granite_tile',
      'assets/models/cars/polo.glb',
      ...LAB_MODELS.map((m) => `assets/models/${m}.glb`),
    ];
    let bytes = 0;
    const rm = (p) => {
      if (!fs.existsSync(p)) return;
      const st = fs.statSync(p);
      if (st.isDirectory()) {
        for (const e of fs.readdirSync(p)) rm(path.join(p, e));
        fs.rmSync(p, { recursive: true, force: true });
      } else {
        bytes += st.size;
        fs.rmSync(p, { force: true });
      }
    };
    for (const rel of remove) rm(path.join(OUT, rel));
    // Production loads .webp PBR textures; strip the legacy .jpg copies from dist
    const texDir = path.join(OUT, 'assets/ph/tex');
    if (fs.existsSync(texDir)) {
      for (const name of fs.readdirSync(texDir)) {
        const sub = path.join(texDir, name);
        if (!fs.statSync(sub).isDirectory()) continue;
        for (const f of fs.readdirSync(sub)) if (f.endsWith('.jpg')) rm(path.join(sub, f));
      }
    }
    if (bytes) console.log(`  strip-unused-assets: trimmed ${(bytes / 1048576).toFixed(1)} MB of unused lab/legacy assets from dist`);
  },
};

export default defineConfig(({ command, isPreview }) => ({
  // production is served from the root of games.jesusintech.com
  base: '/',
  plugins: [shotSaver, fileInbox, stripSourceMaps, stripUnusedAssets],
  build: {
    outDir: OUT,
    emptyOutDir: true,
    target: 'es2022', // top-level await while assets load
    chunkSizeWarningLimit: 1200,
    rollupOptions: { input: { main: 'index.html' } },
  },
}));
