# Driving City

A UK driving-test simulator in the browser. One city built from real map data, with twelve
areas — Liverpool, Warrington, Manchester, Stoke, Leeds, Coventry, Birmingham, Canterbury,
London, Guildford, Milton Keynes and Herne Bay — each with its own test centre. Lessons teach the
controls, the junctions and the manoeuvres; a mock test marks you as an examiner does, against
the DL25 fault sheet, and the real test puts it on your record.

Three.js and Vite, plain ES modules, no backend. Live at <https://driveuk.jesusintech.com>.

## Run

```
npm install
npm run dev      # dev server
npm run check    # the headless checks (DOM ids, map data, routes, marking, parking)
npm run build    # dist/, as Netlify builds it
```

## Playing

- The pedals sit as they do in the footwell: C clutch, B brake, A accelerator. The up and down
  arrows are the accelerator and brake too, and the left and right arrows steer
- I starts the engine, Space is the parking brake, E gets out, V changes the camera
- Manual gearbox: 1-5 and R, P for neutral. An automatic (D and R, no clutch) is a Settings option
- Z/X indicators, Q mirrors, H the on-screen control list
- Esc or Tab opens the menu: lessons, the theory and sign guides, results, and settings
- Drive on the left and watch the limits — they are in mph, as the signs are

A lesson or test starts in the test centre car park and ends back in it, with a bay park, a
parallel park or a pull up on the right along the way. The examiner speaks the directions,
marks each fault as it happens, and reads the result out at the end.

## Where things live

- `src/main.js` — boot, the frame loop, the modes and the input
- `src/lessons.js` — the lessons as data, the run that drives one, and all DL25 marking
- `src/dl25.js`, `src/guides.js`, `src/coach.js` — the fault sheet, the study guides and the examiner's words
- `src/kent/` — the city: `net.js` the road network, `traffic.js` and `signals.js` the other cars and the lights, `lesson-routes.js` and `test-routes.js` the routes, `roads.js` `scenery.js` `signs-place.js` `markings.js` what you see
- `src/worlds/city.js` — the city world; `src/worlds/uk.js` is the older Whitmore town
- `src/launcher.js`, `src/menu-panels.js`, `src/hud.js` — the menu, the panels and the HUD
- `src/state.js` — the save (one localStorage key; older saves are upgraded in place)
- `src/vehicle.js`, `src/pedals.js` — the driving and the autopilot the checks drive with
- `src/models.js`, `src/materials.js` — the cars, the people and the shaders
- `public/assets/city/` — the merged map. `tools/city-merge.mjs` builds it from the per-area files
- `tools/lesson-check.mjs` — drives a lesson, a test or a generated route headlessly and marks it

The map data is built offline: `tools/osm-fetch.mjs` and `tools/region-data.mjs` fetch and shape
an area, `tools/elevation-fetch.mjs` adds the terrain, `tools/city-merge.mjs` lays the areas out
as one city. None of that runs in the game.

## Checks

`npm run check` runs the fast ones. The route and marking checks take longer and are run by
hand: `node tools/lesson-check.mjs mock --city` drives a mock test; `--gen auto --region city
--centre <area> --gseeds 1-6` drives generated tests from one centre (the gate: twelve areas,
six seeds each, plus three across the whole city). `--bad <variant>` drives badly on purpose and
fails if the examiner misses the fault. `npm run check:browser` drives the real page in
Playwright.

## Credits

- Skies, textures and scenery models: [Poly Haven](https://polyhaven.com) (CC0)
- Roads, buildings, coastline and places in every area of the city: map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), ODbL 1.0. The derived files — each area's region.json under public/assets/, the merged public/assets/city/region.json and the packed assets/city/region.bin the build serves (tools/kent-data.mjs, tools/region-data.mjs, tools/city-merge.mjs) — are themselves offered under the ODbL (notice in public/assets/kent/ATTRIBUTION.txt)
- UK traffic signs and road markings: drawn in code (src/signs.js) to the Traffic Signs Regulations and General Directions 2016 and the Traffic Signs Manual; sign designs are Crown copyright, reproduced under the Open Government Licence v3.0
- Ferrari 458 Italia model by vicent091036, via the three.js examples (original Sketchfab listing no longer online; keep this build private)
- Lamborghini Revuelto: "Free Lamborghini Revuelto" by [ALIEEEN](https://sketchfab.com/ALIEEEN) on [Sketchfab](https://sketchfab.com/3d-models/free-lamborghini-revuelto-cf52245eb68f48daa909c7ad2a8deaa3), [CC BY 4.0](http://creativecommons.org/licenses/by/4.0/); Draco/WebP-compressed, fitted and recoloured in the game (public/assets/models/cars, credits also in CREDITS.json there)
- Bugatti Chiron: "Free Bugatti Chiron" by [ALIEEEN](https://sketchfab.com/ALIEEEN) on [Sketchfab](https://sketchfab.com/3d-models/free-bugatti-chiron-374890e62c5a44e9a739ca638b6e0a18), [CC BY 4.0](http://creativecommons.org/licenses/by/4.0/); Draco/WebP-compressed, fitted and recoloured in the game (public/assets/models/cars, credits also in CREDITS.json there)
- Rolls-Royce Cullinan: "Rolls Royce Cullinan" by [newvistudios](https://sketchfab.com/newvistudios) on [Sketchfab](https://sketchfab.com/3d-models/rolls-royce-cullinan-61f16a1d5be2403abcdd8fa552f730f7), [CC BY 4.0](http://creativecommons.org/licenses/by/4.0/); Draco/WebP-compressed, fitted and recoloured in the game (public/assets/models/cars, credits also in CREDITS.json there)
- Mercedes-AMG G 63: "Mercedes-Benz G-Class G63 AMG" by [pranav27](https://sketchfab.com/pranav27) on [Sketchfab](https://sketchfab.com/3d-models/mercedes-benz-g-class-g63-amg-fa70ea228e5749c2b4951a895385b055), [CC BY 4.0](http://creativecommons.org/licenses/by/4.0/); Draco/WebP-compressed, fitted and recoloured in the game (public/assets/models/cars, credits also in CREDITS.json there)
- Volkswagen Polo (learner car): "Volkswagen- Polo-GTI- Mk5- Typ-6R-2012" by [giuffrida.rosario](https://sketchfab.com/giuffrida.rosario) on [Sketchfab](https://sketchfab.com/3d-models/volkswagen-polo-gti-mk5-typ-6r-2012-021de920b682415c9de3737154cddedb), [CC BY 4.0](http://creativecommons.org/licenses/by/4.0/); Draco/WebP-compressed, fitted and recoloured in the game (public/assets/models/cars, credits also in CREDITS.json there)
- Player character and animations: Military_Male_06 from the [Microsoft Rocketbox Avatar Library](https://github.com/microsoft/Microsoft-Rocketbox), Copyright (c) 2020 Microsoft, MIT License (full notice in public/assets/character/ROCKETBOX-LICENSE.md). See CHARACTER.md
- Wardrobe outfits (beret uniform, jeans and sweatshirt): a body built in code (src/character.js) on the skeleton and clips of the Mixamo "Vanguard" soldier, via the three.js examples (Soldier.glb)
- In the repo but no longer loaded by the game: soldier.glb (the wardrobe outfits above, now out of the menus), michelle.glb (Mixamo "Michelle" via the three.js examples) and cesiumman.glb ("Cesium Man" from the Khronos glTF Sample Assets, CC-BY 4.0, Cesium). The player character comes from the Rocketbox files above, and the people on the pavements are built in code (src/models.js)

## Local file tools

Development file writes are disabled by default. To save screenshots, start Vite with a fresh
`DEV_WRITE_TOKEN` (at least 32 random characters) and set the same value in the local tab's
session storage under `devWriteToken`. Automation uses `Authorization: Bearer <token>` on
loopback. The asset inbox also requires `ASSET_INBOX=1`. Keep the token out of source control.

Production uses generated bodies for the learner and Strada V12. The build excludes the
Ferrari model and texture and packs the city map as gzip data in `assets/city/region.bin`.

## Deploys

Netlify builds and deploys on every push to `main` (`npm run build` → `dist/`).
