// Central public-site copy, links, and fictional Driving City district names.
export const SITE = {
  name: 'Driving City',
  supportLabel: 'Support kids with tuition in underprivileged countries through Diamond Foundation',
  supportUrl: 'https://www.gofundme.com/f/books-computers-hope-educate-every-child',
  story: 'I built Driving City to practice for my own UK driving test. It is free for anyone learning to drive — no sign-up or paywall.',
  debriefPrefix: 'Free practice tool with no sign-up. If this helped you:',
  privacy: 'Your name, gearbox choice, number plate and mock test history stay in this browser. To count visits, the live game sends the page path and referring site to admin.jesusintech.com without cookies. It skips this when Do Not Track or Global Privacy Control is on.',
  disclaimer: 'Unofficial UK driving practice simulator. Not affiliated with or endorsed by the DVSA, and not a substitute for lessons with an Approved Driving Instructor (ADI).',
};

// Original British district names for Driving City's 12 road zones (avoids giving the false
// impression that we mapped a player's exact real-life home city).
export const DISTRICTS = {
  liverpool: 'Northgate',
  warrington: 'Westbridge',
  manchester: 'Millbrook',
  stoke: 'Ironford',
  leeds: 'Highmoor',
  coventry: 'Crossways',
  birmingham: 'Kingsbridge',
  canterbury: 'Oldminster',
  london: 'Southgate',
  guildford: 'Ashvale',
  miltonkeynes: 'Roundway',
  kent: 'Seabourne',
  herne: 'Seabourne',
};

export function districtName(id, fallback = 'Driving City') {
  if (!id) return fallback;
  if (typeof id === 'string' && id.startsWith('whole:')) {
    const [, a, b] = id.split(':');
    if (a && b) return `${DISTRICTS[a] || a} to ${DISTRICTS[b] || b}`;
  }
  return DISTRICTS[id] || fallback;
}

const REAL_TOWNS_RE = /,\s*(Liverpool|Warrington|Manchester|Stoke(?:-on-Trent)?|Leeds|Coventry|Birmingham|Canterbury|London|Guildford|Milton Keynes|Herne Bay)$/i;
/** Replace real UK town suffixes from OSM street labels with the Driving City district name */
export function localizePlace(label, areaId) {
  if (!label) return areaId ? districtName(areaId) : '';
  const d = areaId ? districtName(areaId, null) : null;
  if (d && REAL_TOWNS_RE.test(label)) return label.replace(REAL_TOWNS_RE, `, ${d}`);
  return label;
}

// Honest road-style presets for Mock Tests (pick the driving challenge, not a fake real city)
export const MOCK_STYLES = [
  { id: 'any', label: 'Random route (~15 min)', areas: null },
  { id: 'roundabouts', label: 'Roundabout-heavy (~15 min)', areas: ['miltonkeynes', 'canterbury', 'kent', 'coventry'] },
  { id: 'urban', label: 'Busy junctions & lights (~15 min)', areas: ['london', 'manchester', 'birmingham', 'leeds'] },
  { id: 'suburban', label: 'Suburban & fast roads (~15 min)', areas: ['guildford', 'liverpool', 'warrington', 'stoke'] },
  { id: 'whole', label: 'Long cross-city mock (~30 min)', areas: 'whole' },
];
