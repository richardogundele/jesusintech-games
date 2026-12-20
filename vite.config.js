import { defineConfig } from 'vite';
import fs from 'node:fs';
import { gzipSync } from 'node:zlib';
import path from 'node:path';
import { CITY } from './tools/driving-city.mjs';
import { REGIONS } from './tools/regions.mjs';

// Local automation opts in with a fresh secret, kept out of the client bundle.
const devWrites = {
  name: 'local-file-writes',
  apply: 'serve',
  configureServer(server) {
    const token = process.env.DEV_WRITE_TOKEN;
    if (!token || token.length < 32) return;
    const loopback = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
    function register(route, folder, limit, screenshot) {
      server.middlewares.use(route, async (req, res) => {
        const reject = (status) => { res.writeHead(status); res.end(); };
        if (req.method !== 'POST') return reject(405);
        const origin = req.headers.origin;
        if (!loopback.has(req.socket.remoteAddress) ||
            (origin && origin !== 'http://' + req.headers.host) ||
            req.headers.authorization !== 'Bearer ' + token) return reject(403);

        const params = new URL(req.url, 'http://localhost').searchParams;
        const name = params.get('name') || (screenshot ? 'live' : 'file.bin');
        if (!/^[a-z0-9_-][a-z0-9._-]{0,180}$/i.test(name)) return reject(400);
        const dir = path.join(server.config.root, folder);
        const target = path.join(dir, screenshot ? name + '.jpg' : name);
        const chunks = [];
        let size = 0;
        let temp;
        try {
          for await (const chunk of req) {
            size += chunk.length;
            if (size > limit) return reject(413);
            chunks.push(chunk);
          }
          let bytes = Buffer.concat(chunks);
          if (screenshot) {
            const match = /^data:image\/(?:jpeg|png|webp);base64,([a-z0-9+/]+={0,2})$/i.exec(bytes.toString());
            if (!match) return reject(400);
            bytes = Buffer.from(match[1], 'base64');
          }
          await fs.promises.mkdir(dir, { recursive: true });
          temp = path.join(dir, '.' + crypto.randomUUID());
          await fs.promises.writeFile(temp, bytes, { flag: 'wx' });
          if (screenshot || params.get('overwrite') === '1') {
            await fs.promises.rename(temp, target);
            temp = null;
          } else {
            await fs.promises.link(temp, target);
          }
          res.end(screenshot ? 'ok' : String(size));
        } catch (error) {
          reject(error.code === 'EEXIST' ? 409 : 500);
        } finally {
          if (temp) await fs.promises.unlink(temp).catch(() => {});
        }
      });
    }
    register('/__shot', 'shots', 20e6, true);
    if (process.env.ASSET_INBOX === '1') register('/__save', 'assets-src/inbox', 200e6, false);
  },
};

const OUT = 'dist'; // published at the root of games.jesusintech.com

const packCity = {
  name: 'pack-city',
  apply: 'build',
  closeBundle() {
    const dir = path.join(OUT, 'assets/city');
    const source = path.join(dir, 'region.json');
    fs.writeFileSync(path.join(dir, 'region.bin'), gzipSync(fs.readFileSync(source)));
    fs.unlinkSync(source);
  },
};

// The model has no confirmed redistribution licence.
const stripPrivate = {
  name: 'strip-private',
  apply: 'build',
  closeBundle() {
    for (const f of ['assets/models/ferrari.glb', 'assets/models/ferrari_ao.png']) fs.rmSync(path.join(OUT, f), { force: true });
  },
};

// build only: a town's own region.json is what city-merge.mjs reads to bake Driving City. It has to sit
// in public/ for the lab pages and the tools, but nothing the game ships ever fetches one: the game
// downloads the packed city map instead. Vite copies public/ wholesale, so without this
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
  'lamp_lo', 'island_tree_01', 'cesiumman',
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
  plugins: [devWrites, stripPrivate, packCity, stripSourceMaps, stripUnusedAssets],
  build: {
    outDir: OUT,
    emptyOutDir: true,
    target: 'es2022', // top-level await while assets load
    chunkSizeWarningLimit: 1200,
    rollupOptions: { input: { main: 'index.html' } },
  },
}));
