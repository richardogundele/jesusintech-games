// Driving City: one map made of the real streets round several driving test centres, set side by side
// and joined by link roads. tools/city-merge.mjs reads each area's baked region.json
// (public/assets/<id>/region.json), moves it to its place here and writes public/assets/city/region.json,
// which the game builds like any other region.
//
// City metres: x east, z south, as everywhere else. `at` is where the area's own origin (its test centre;
// Kent's is its own map origin) lands in the city; `crop` (the area's own metres) keeps only part of an
// area, and `drop` leaves out ways. Each link joins one road leaving area `a` on `side` to the nearest
// matching road leaving `b` on `bSide` (default the opposite side), keeping clear of other areas, the
// home estate and the other links. Every other street the crop cuts runs on out to a ring road round its
// area (city-merge.mjs outerRoads): no road in the city ends.
//
// The city is Richard's grid (1 Dec 2026): four columns and three rows of 5 km squares, 200 m apart,
// every town cropped to the same size, laid out in his order (see `areas`). The house is in the 200 m
// between Coventry and Birmingham, beside the Coventry Road that joins them; the jet park is at Maypole,
// south of Herne Bay. A ring road and three cross roads run over the towns on a viaduct (`flyover`), and
// the city is an island in the sea (`sea`).

const SQUARE = (h) => ({ minX: -h, maxX: h, minZ: -h, maxZ: h }); // a fetched square, without the jet-centre land region-data.mjs adds south of it

export const CITY = {
  id: 'city', name: 'Driving City',
  // home: the house, and the jet park (city-merge.mjs levels the ground under each and runs a private road
  // from its gate to the nearest quiet street, or to the road named in `onto`).
  // The house (1 Dec 2026) stands in the 200 m gap between Coventry and Birmingham, in city metres
  // (`houseAt`): between the two towns' ring roads, 80 m apart there, north of the Coventry Road that
  // joins them (the road leaves Coventry eastward along z -1544 before it curves, and a link keeps 30 m
  // from the plot, so the house is 80 m north of that), its drive running 89 m from the gate onto that
  // road. Before that it was on School Close in Bellfields, Guildford, and before Nov 2026 in a field past
  // Guildford's north-east corner. The jet park is at Maypole, south of Herne Bay, in Herne Bay's own metres
  // (`area`, `jets`): the open land the Kent map always kept for it (kent-data.mjs), and `junction` keeps
  // its road inside the town's box, so it joins the ring road south of the town without crossing it.
  home: { area: 'kent', houseAt: [0, -1640], onto: 'Coventry Road', jets: [3870, -2500], junction: [3750, -2300] },
  // The flyover roads (Richard's drawing, 1 Dec 2026; city-merge.mjs flyover): a dual carriageway ring road
  // through the ten outer towns, 2 km in from the city's edge, and three cross roads through the middle of
  // the grid, all up on a viaduct over the streets. Where they cross, a roundabout up on the viaduct; and at
  // each town a junction (`access`, the point on the nearest of these roads) with a road down to the streets
  // near the test centre. The ring road's corners are 700 m round, so a corner town's junction is on the
  // straight just before the corner.
  flyover: {
    name: 'Orbital Road', ref: 'A99', ringR: 35, ramp: 200,
    loop: { x0: -8220, x1: 8220, z0: -5640, z1: 5640, corner: 700 },
    cross: [{ axis: 'x', at: -3060, name: 'West Cross Road', ref: 'A97' }, { axis: 'x', at: 3060, name: 'East Cross Road', ref: 'A98' }, { axis: 'z', at: -480, name: 'Middle Cross Road', ref: 'A96' }],
    access: [
      { town: 'liverpool', at: [-7500, -5640] }, { town: 'warrington', at: [-2580, -5640] }, { town: 'manchester', at: [2580, -5640] }, { town: 'stoke', at: [7500, -5640] },
      { town: 'leeds', at: [-8220, 0] }, { town: 'coventry', at: [-3060, 0] }, { town: 'birmingham', at: [3060, 0] }, { town: 'canterbury', at: [8220, 0] },
      { town: 'london', at: [-7500, 5640] }, { town: 'guildford', at: [-2580, 5640] }, { town: 'miltonkeynes', at: [2580, 5640] }, { town: 'kent', at: [7500, 5640] },
    ],
  },
  // The sea (the same drawing): the city is an island, its shore `margin` m out from the towns, with one flat
  // sea at `level` all round it that runs in to Herne Bay's own sea along a channel south of Canterbury
  // (city-merge.mjs islandSea). `bank`: the channel's north bank, clear of Canterbury's ring road.
  sea: { margin: 600, level: -0.3, bank: 2580 },
  areas: [
    // Richard's grid (1 Dec 2026): four columns and three rows of 5 km squares, 200 m apart, in his order:
    //   Liverpool  Warrington  Manchester     Stoke
    //   Leeds      Coventry    Birmingham     Canterbury
    //   London     Guildford   Milton Keynes  Herne Bay
    // Every town is cropped to the same 2480 m half square round its test centre (Birmingham's and London's
    // sheets are that size; the 8 km sheets lose their outer streets, and a test needs only the streets
    // round its centre). Burgess Hill is not on the grid. `at` puts each crop's centre at its cell's centre.
    { id: 'liverpool', name: 'Liverpool', at: [-7740, -5160], crop: SQUARE(2480), },
    { id: 'warrington', name: 'Warrington', at: [-2580, -5160], crop: SQUARE(2480), },
    { id: 'manchester', name: 'Manchester', at: [2580, -5160], crop: SQUARE(2480), },
    { id: 'stoke', name: 'Stoke', at: [7740, -5160], crop: SQUARE(2480), },
    { id: 'leeds', name: 'Leeds', at: [-7740, 0], crop: SQUARE(2480), },
    { id: 'coventry', name: 'Coventry', at: [-2580, 0], crop: SQUARE(2480), signals: { 'j-1395': [[-4, 175], [-101, 106]] }, },
    { id: 'birmingham', name: 'Birmingham', at: [2580, 0], crop: SQUARE(2480), },
    { id: 'canterbury', name: 'Canterbury', at: [8460, -4120], crop: { minX: -3200, maxX: 1760, minZ: 1640, maxZ: 6600 }, src: 'kent', coast: false, nodeShift: 100_000, },
    { id: 'london', name: 'London', at: [-7740, 5160], crop: SQUARE(2480), },
    { id: 'guildford', name: 'Guildford', at: [-2580, 5160], crop: SQUARE(2480), rejoin: [{ way: 243351216, at: [-541, -153], onto: 905183472 }], signals: { 'j-1257': [[9, -172, 77], [-109]] }, },
    { id: 'miltonkeynes', name: 'Milton Keynes', at: [2580, 5160], crop: SQUARE(2480), },
    { id: 'kent', name: 'Herne Bay', at: [5240, 9939], crop: { minX: 20, maxX: 4980, minZ: -7259, maxZ: -2299 }, },
  ],
  links: [
    // every pair of neighbours on the grid, side to side
    { a: 'liverpool', side: 'E', b: 'warrington' },
    { a: 'liverpool', side: 'S', b: 'leeds' },
    { a: 'warrington', side: 'E', b: 'manchester' },
    { a: 'warrington', side: 'S', b: 'coventry' },
    { a: 'manchester', side: 'E', b: 'stoke' },
    { a: 'manchester', side: 'S', b: 'birmingham' },
    { a: 'stoke', side: 'S', b: 'canterbury' },
    { a: 'leeds', side: 'E', b: 'coventry' },
    { a: 'leeds', side: 'S', b: 'london' },
    { a: 'coventry', side: 'E', b: 'birmingham' },
    { a: 'coventry', side: 'S', b: 'guildford' },
    { a: 'birmingham', side: 'E', b: 'canterbury' },
    { a: 'birmingham', side: 'S', b: 'miltonkeynes' },
    // (not Canterbury to Herne Bay: Herne Bay's north side is its seafront, Central Parade, and the sea
    // beyond it, so no road leaves it that way; Herne Bay is reached from Milton Keynes)
    { a: 'london', side: 'E', b: 'guildford' },
    { a: 'guildford', side: 'E', b: 'miltonkeynes' },
    { a: 'miltonkeynes', side: 'E', b: 'kent' },
  ],
};
