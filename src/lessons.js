// UK driving lessons: one engine, lessons as data. A lesson is a route on the real Kent roads round
// the Herne Bay and Canterbury test centres (kent/lesson-routes.js), or through Whitmore, the
// practice town; the instructor gives directions from the route's events, and one fault monitor
// marks every run the way a DVSA examiner would: driving faults (minors), serious and dangerous
// faults. Pass = 15 or fewer driving faults and no serious or dangerous faults.
//
// The two worlds answer the same questions differently: Whitmore has one set of lights, one zebra and
// named rings; Kent has SignalSystem groups (asked with the car's heading), KentTraffic's crossings
// (by key) and ring records by id, plus multi-lane roads, slip roads and the test's other parts.
// Whitmore's marking is left exactly as it was; everything Kent adds sits behind `this.kent`
// (kentEvent, kentPosition and the Kent careful driver, carefulKent).
import * as THREE from 'three';
import { buildRoute, MPH, LANE, LW, LOT, BAYS, inLot } from './worlds/uk.js';
import { buildKentRoute, KENT_ROUTES, idxAtS, shiftSpec, CENTRES, PARK_R, PARK_END, parkEndX, parkRadius, spaceKey, parkPracticeSpec } from './kent/lesson-routes.js';
import { pedalsManual, pedalsAuto, gearFor } from './pedals.js';
import { seeded, estimateMinutes, longerWay, sameLine, signsOnRoute } from './kent/test-routes.js';
import { scoreSheet, debrief } from './dl25.js';
import { buildGuideRibbon, updateGuideRibbon } from './road-guide.js';
import { Coach } from './coach.js';

const BAY_X = BAYS[8].x;
// the last few metres of the test: left into the test centre, along the aisle, forward into a bay
const INTO_BAY = [
  { x: LOT.entryX, z: 0, off: 0, text: 'Turn left into the test centre car park, please.' },
  { x: LOT.entryX, z: 14, off: 0, ev: 'bend', text: '', r: 4 },
  { x: BAY_X, z: 14, off: 0, ev: 'bend', text: '', r: 4 },
  { x: BAY_X, z: 21.6 },
];

// The official car "show me, tell me" questions (gov.uk, "Car show me tell me vehicle safety questions",
// https://www.gov.uk/government/publications/car-show-me-tell-me-vehicle-safety-questions). The tell me
// question is asked before you drive, the show me question while you drive. The first answer is the
// right one (DVSA's, shortened); the others are wrong. One driving fault if either or both are wrong.
// All fourteen tell me questions are here: the last three are the "open the bonnet" ones (oil, coolant, brake fluid).
export const TELL_ME = [
  { q: "Tell me how you'd check that the brakes are working before starting a journey.", a: ["Brakes shouldn't feel spongy or slack. Test them as you set off: the car shouldn't pull to one side.", 'Press the pedal several times with the engine off. If it stays firm, the brakes are working properly.', 'Check the brake warning light goes out when you start the engine; if it does, the brakes are working.', 'Look at the brake fluid reservoir: if the level is between the marks, the brakes are working properly.'] },
  { q: "Tell me where you'd find the information for the recommended tyre pressures for this car and how tyre pressures should be checked.", a: ["The manufacturer's guide. Use a reliable gauge, check and adjust them when the tyres are cold, don't forget the spare, and refit the valve caps.", "The tyre's sidewall. Use a reliable gauge, and check and adjust them after a long drive, when the tyres are warm, as the reading is more accurate then.", "The manufacturer's guide. Check them by eye once a week: a tyre that doesn't look flat is at the right pressure.", "The manufacturer's guide. Inflate them to the maximum pressure printed on the sidewall, so they wear less and last longer."] },
  { q: 'Tell me how you make sure your head restraint is correctly adjusted so it provides the best protection in the event of a crash.', a: ['The rigid part of the head restraint should be at least as high as the eye or top of the ears, and as close to the back of the head as is comfortable.', 'The top of the head restraint should be level with the base of your neck, with a gap of a few inches behind your head.', 'The rigid part of the head restraint should be level with the top of your shoulders, so it supports your upper back and holds you firmly upright in a crash.', 'As low as it will go, so it does not block your view through the rear window, and tilted forward to touch your head.'] },
  { q: "Tell me how you'd check the tyres to ensure that they have sufficient tread depth and that their general condition is safe to use on the road.", a: ['No cuts or bulges, and at least 1.6 mm of tread across the central three-quarters of the tyre, all the way round.', 'No cuts or bulges, and at least 1 mm of tread across the whole width of the tyre, measured at one point.', 'At least 1.6 mm of tread on the outer edges of the tyre; small cuts and bulges in the sidewall are not a problem.', 'No cuts or bulges, and at least 1.6 mm of tread in the centre of the tyre, checked at the valve only.'] },
  { q: "Tell me how you'd check that the headlights and tail lights are working.", a: ["Turn on the switch (turn on the ignition if needed), then walk round the car (as this is a 'tell me' question, you don't need to physically check the lights).", 'Turn on the switch and look at the dashboard: if the warning light is lit, the headlights and tail lights are all working.', 'Turn on the switch (turn on the ignition if needed), then flash the main beam at a wall in front of you: the reflection checks the front and the rear lights together.', 'Turn on the switch with the engine off, then press the brake pedal and look for a red reflection behind the car.'] },
  { q: "Tell me how you'd know if there was a problem with your anti-lock braking system.", a: ['A warning light will show if there is a problem with the anti-lock braking system.', 'The brake pedal will pulse and vibrate under your foot when there is a problem with the system.', 'The car will pull to one side under braking, which shows the anti-lock system has failed.', 'The handbrake warning light will flash when you start the engine if the system has a fault.'] },
  { q: "Tell me how you'd check the direction indicators are working.", a: ["Turn on the hazard warning light switch and walk round the car (as this is a 'tell me' question, you don't need to physically check the lights).", 'Turn on each indicator in turn and listen for the ticking (there is no need to get out of the car): if you can hear it at the normal rate, all the lights on that side are working.', 'Turn on the indicator and watch the arrow on the dashboard: if it flashes, the indicators at the front and back are working.', 'Turn on the sidelights and walk round the car: the indicators share the same bulbs, so they are checked at the same time.'] },
  { q: "Tell me how you'd check the brake lights are working on this car.", a: ['Use the reflections in windows or garage doors, or ask someone to help.', 'Press the brake pedal and look for the brake light symbol on the dashboard.', 'Turn on the headlights and walk round: the brake lights share the tail light bulbs.', 'Pull on the handbrake and look in the mirror for a red glow at the back.'] },
  { q: "Tell me how you'd check the power-assisted steering is working before starting a journey.", a: ['If the steering becomes heavy, it may not be working. Gentle pressure on the wheel as you start the engine, or turning it just after moving off, should let you feel the assistance.', 'Turn the wheel from lock to lock with the engine off: if it turns freely and lightly, the power steering is working properly.', 'Check the power steering warning light goes out as you start the engine. The steering should feel light while you are parked and then heavier once you move off, which shows the assistance is working.', 'Listen as you start the engine: a high whine from the front of the car means the power steering pump is working properly.'] },
  { q: "Tell me how you'd switch on the rear fog light(s) and explain when you'd use it/them.", a: ['Operate the switch (turn on dipped headlights and the ignition if needed), check the warning light, and use them when visibility drops below 100 metres.', 'Operate the switch (turn on the sidelights if needed), and use them whenever it is raining or dark so that you can be seen from behind.', 'Operate the switch (turn on dipped headlights and the ignition if needed), check the warning light, and use them whenever visibility drops below 300 metres.', 'Operate the switch (turn on main beam if needed), check the warning light, and leave them on in fog until you reach your destination.'] },
  { q: "Open the bonnet and tell me how you'd check that the engine has sufficient oil.", a: ['Identify the dipstick or oil level indicator, and check the oil level against its minimum and maximum markers.', 'Identify the dipstick, and check it with the engine running and hot: the oil should then reach right up to the maximum marker.', 'Check the oil warning light on the dashboard: if it goes out when the engine starts, there is enough oil.', 'Identify the oil filler cap and take it off: if you can see oil on the underside of the cap, the level is fine.'] },
  { q: "Open the bonnet and tell me how you'd check that the engine has sufficient engine coolant.", a: ['Identify the high and low level markings on the header tank (or the radiator filler cap), and describe how to top up to the correct level.', 'Identify the header tank and take its cap off while the engine is hot: the coolant should be right up to the brim, and you top it up until it is.', 'Identify the washer bottle and check its level against the markings: the screenwash and the engine coolant share one tank.', 'Check the temperature gauge on the dashboard: if the needle stays near the middle on a journey, the coolant level is correct.'] },
  { q: "Open the bonnet and tell me how you'd check that you have a safe level of hydraulic brake fluid.", a: ['Identify the reservoir, and check the fluid level against the high and low markings.', 'Identify the reservoir, and check the fluid comes right up to the cap: anything below the brim means there is a leak.', 'Press the brake pedal hard with the engine off: if it does not sink to the floor, the fluid level is safe.', 'Check the handbrake warning light: it only goes out when the brake fluid is at a safe level.'] },
  { q: 'Tell me how you switch your headlight from dipped to main beam and explain how you\'d know the main beam is on.', a: ['Operate the switch (with the ignition or engine on if needed) and check the main beam warning light.', 'Operate the switch (with the ignition on if needed) and check for the green warning light on the dashboard.', 'Pull the stalk towards you and hold it: the main beam only stays on for as long as you hold it there.', 'Operate the switch (with the engine on if needed) and look at the road ahead: if it gets brighter, it is on.'] },
];
export const SHOW_ME = [
  { q: "When it's safe to do so, can you show me how you wash and clean the rear windscreen?", a: ['Operate the rear wiper and washer control.', 'Operate the rear demister and heated mirrors.', 'Pull the front washer stalk: it cleans both screens.', 'Operate the front wipers on their fastest speed.'] },
  { q: "When it's safe to do so, can you show me how you wash and clean the front windscreen?", a: ['Operate the front washer and wiper control.', 'Operate the rear wiper and washer control.', 'Switch on the front demister and the fan.', 'Set the wipers to intermittent, without the washer.'] },
  { q: "When it's safe to do so, can you show me how you'd switch on your dipped headlights?", a: ['Operate the light switch to dipped beam (and turn it back off).', 'Operate the light switch to sidelights (and turn it back off).', 'Push the light stalk forward to main beam (and pull it back again).', 'Switch on the front fog lights (and turn them back off).'] },
  { q: "When it's safe to do so, can you show me how you'd set the rear demister?", a: ['Operate the rear demister switch (and turn it back off).', 'Operate the rear wiper and washer (and turn it back off).', 'Set the fan to the rear footwells (and turn it back off).', 'Switch on the rear fog light (and turn it back off).'] },
  { q: "When it's safe to do so, can you show me how you'd operate the horn?", a: ['Press the horn (only where it is safe and appropriate).', 'Flash the headlights (the horn is not used on a test).', 'Press the horn twice, long and loud, so it is heard.', 'Press the hazard switch, which sounds the horn as well.'] },
  { q: "When it's safe to do so, can you show me how you'd demist the front windscreen?", a: ['Set the fan and the heater to the front windscreen, with air conditioning on if the car has it.', 'Set the fan and the heater to the footwell on full, and open the side windows a little way to let the damp air out.', 'Switch on the rear demister and the fan: together they clear the front and rear screens.', 'Run the front wipers and the washer on their fastest speed until the windscreen clears.'] },
  { q: "When it's safe to do so, can you show me how you'd open and close the side window?", a: ['Operate the window switch (or winder) to open it, then close it.', 'Operate the window lock switch (or winder) to open it, then close it.', 'Open the door slightly, then close it again firmly.', 'Operate the sunroof switch to open it, then close it.'] },
];
const LETTERS = 'ABCDEFGHJKLMNPRSTUVWXYZ';
export function randomPlate() {
  const L = () => LETTERS[Math.floor(Math.random() * LETTERS.length)];
  const yy = String(Math.floor(Math.random() * 20) + 51).padStart(2, '0'); // UK age identifier style
  return `${L()}${L()}${yy} ${L()}${L()}${L()}`;
}
/** four plates that look alike; the first is the real one */
export function plateOptions(real) {
  const out = [real];
  const swap = { O: 'D', D: 'O', E: 'F', F: 'E', B: '8', 8: 'B', S: '5', 5: 'S', M: 'N', N: 'M', V: 'Y', Y: 'V', 1: '7', 7: '1', 3: '8', H: 'M' };
  while (out.length < 4) {
    const chars = real.split('');
    for (let k = 0; k < 2; k++) {
      const i = Math.floor(Math.random() * chars.length);
      if (chars[i] === ' ') continue;
      chars[i] = swap[chars[i]] || LETTERS[Math.floor(Math.random() * LETTERS.length)];
    }
    const c = chars.join('');
    if (!out.includes(c)) out.push(c);
  }
  return out;
}

// DT1 section 14: the examiner's words at the start of the drive
const DT1_START = 'Throughout the drive continue ahead, unless traffic signs direct you otherwise. When I want you to turn left or right, I will tell you in plenty of time. Move off when you are ready, please.';
// Kent: the lessons keep the save ids they had in Whitmore. A lesson starts kerbside outside its
// test centre; `route` names its entry in KENT_ROUTES.
const KENT = [
  {
    id: 'moveoff', world: 'kent', route: 'moveoff', cockpit: true, guide: { id: 'moveoff', pages: [1] }, title: 'Moving off and stopping', blurb: 'A quiet stretch of Reculver Road: mirrors, signal, move off, three kerbside pull-ups and an angled start, then a turn and two roundabouts back to the test centre car park.',
    intro: "Hi {name}, I'm Sarah. Moving off and stopping on Reculver Road. Check mirrors (Q), signal right (X), release the handbrake (Space), and move off smoothly.",
  },
  // the gearbox lessons: only the ones for the car you're learning in are offered (def.trans)
  {
    id: 'clutch', world: 'kent', route: 'clutch', trans: 'manual', engineOff: true, cockpit: true, guide: { id: 'moveoff', pages: [0, 2] }, title: 'Clutch control', blurb: 'A quiet stretch of Reculver Road: start the engine, find the biting point, move off and stop, a deliberate stall and recovery, then a turn and two roundabouts back to the test centre car park.',
    intro: "Hi {name}, I'm Sarah. Today it's all about the clutch, starting on this quiet stretch of Reculver Road. The engine's off and the handbrake's on. Once you have the feel of it we'll drive back to the test centre and park in a bay.",
    drills: { start: ['start', 'bite', 'biteDown'], stop2: ['stall', 'recover'] },
    tasks: ['start', 'bite', 'biteDown', 'stall', 'recover'],
  },
  {
    id: 'gears', world: 'kent', route: 'gears', trans: 'manual', guide: { id: 'controls', pages: [1, 2] }, title: 'Gears', blurb: 'Up through the gears on Reculver Road and the A299 link at the right speeds, down for the Eddington roundabouts, fifth on the Thanet Way.',
    intro: "Gears today. Change up as the engine note rises: second about 10 mph, third about 17, fourth about 27, fifth about 38. Change down for junctions and roundabouts: you can skip gears, fourth straight to second. Clutch down for every change.",
    tasks: ['up4', 'down', 'block'],
  },
  {
    id: 'autocontrols', world: 'kent', route: 'autocontrols', trans: 'auto', engineOff: true, cockpit: true, title: 'Automatic controls', blurb: 'A quiet stretch of Reculver Road: P, R, N and D, creeping at walking pace with just the brake, reversing a car length, handbrake at every stop, then a turn and two roundabouts back to the test centre car park.',
    intro: "Hi {name}, I'm Sarah. We'll start on this quiet stretch of Reculver Road, then drive back to the test centre: a turn, a couple of roundabouts and into a bay. An automatic has no clutch: P to park, R reverse, N neutral, D drive. In D it creeps on its own, so cover the brake.",
    drills: { start: ['astart', 'select', 'creep'], stop1: ['handbrake', 'reverse', 'select2'], stop2: ['secureP', 'select2'] },
    tasks: ['astart', 'select', 'creep', 'handbrake', 'reverse', 'select2', 'secureP'],
  },
  {
    id: 'junctions', world: 'kent', route: 'junctions', guide: { id: 'junctions', pages: [1] }, title: 'Junctions', blurb: "Starts right in Herne Bay's town streets: ~20 back-to-back left/right turns, T-junctions, crossroads and a mini roundabout.",
    intro: "We're straight into Herne Bay's town streets for junctions: about twenty of them, starting just ahead. Mirrors, signal, slow down, and at every give-way line, look both ways before emerging.",
  },
  {
    id: 'roundabouts', world: 'kent', route: 'roundabouts', title: 'Roundabouts', blurb: 'Starts right at the first roundabout: Margate Road, Altira, the multi-lane Eddington rings, and all the way round the big Greenhill roundabout.',
    intro: 'A run of roundabouts ahead, starting in 50 metres. Give way to traffic from your right. Signal left for the first exit, none for straight on, right lane and right signal for exits to the right, and always signal left to leave.',
  },
  {
    id: 'crossings', world: 'kent', route: 'crossings', title: 'Crossings and lights', blurb: 'Starts right on King\'s Road: 5 zebra crossings and 5 sets of crossing lights, along Station Road, the High Street and back down Central Parade.',
    intro: "Pedestrian crossings and traffic lights right ahead in 20 mph town streets. Stop for anyone on or waiting at a zebra, and stop behind the white line at red lights.",
  },
  {
    id: 'dual', world: 'kent', route: 'dual', title: 'Dual carriageways', blurb: 'Starts approaching Eddington Junction: multi-lane roundabouts straight onto the A299 at 70 mph, slip-road merge, lane discipline, and exit at Margate Road.',
    intro: "Dual carriageways today: Eddington Junction is right ahead, then straight onto the A299 at 70 mph. Match traffic speed on the slip road, keep left unless overtaking, and use mirrors and signals before every lane change.",
  },
  {
    id: 'manoeuvres', world: 'kent', route: 'manoeuvres', title: 'Emergency stop and pull up on the right', blurb: 'A short loop: pull up on the right and reverse two car lengths, then an emergency stop on the straight, finishing in the test centre car park.', estop: 1,
    intro: "Two test skills on one short loop: first, pull up on the right when it's safe and reverse about two car lengths; then, on the straight, a quick emergency stop when I say 'Stop!'. We finish in a bay at the test centre car park.",
  },
  {
    id: 'baypark', world: 'kent', route: 'baypark', title: 'Bay park: forward in', blurb: 'Into the Herne Bay test centre car park and nose first into a bay: slow, steer late, finish straight between the lines.',
    intro: "Bay parking, forward in. Into the test centre car park at walking pace, pick a bay, and turn in when your mirror lines up with the line before it. Finish straight and inside the lines, handbrake on. On the real test you would then reverse out of the bay, or be asked to reverse in or to parallel park instead: the reverse bay park lesson and the parking practice cover those.",
  },
  {
    id: 'revbay', world: 'kent', route: 'revbay', title: 'Bay park: reverse in', blurb: 'The car park again: drive past a bay, stop, look all round, then reverse into it and finish straight between the lines, facing out.',
    intro: "Bay parking, reverse in, the way most examiners ask for it. Drive along the car park past your bay and stop about two bays beyond it. Mirrors and a look all round, reverse gear, then slowly back in, steering hard as the bay's line reaches your back window. Straighten up and finish inside the lines, facing out.",
  },
  {
    id: 'parking', world: 'kent', route: 'parking', title: 'Parking and emergency stop practice', blurb: 'Everything in one drive: pull up on the right and reverse, an emergency stop, then in the test centre car park a forward bay park, a reverse bay park and a parallel park behind a parked car.', estop: 1,
    intro: "The full set of manoeuvres in one drive. On the way: pull up on the right and reverse two car lengths, and an emergency stop when I say 'Stop!'. Then in the test centre car park: forward into a bay, reverse out, reverse into another bay, and finally parallel park behind the parked car. Slowly, and look all round before every reverse.",
  },
  {
    id: 'park', world: 'kent', park: true, parkTight: false, centre: 'herne', title: 'Parallel park', blurb: 'The sat nav takes you to the nearest marked space between two parked cars. Pull up alongside the front car, reverse in, finish straight and close to the kerb.',
    intro: "Parking today. I'll take you to a marked space between two parked cars. Pull up alongside the car in front of it, about a metre out, then reverse into the space. Take it slowly, keep looking all round, and finish parallel to the kerb.",
  },
  {
    id: 'park-tight', world: 'kent', park: true, parkTight: true, centre: 'herne', title: 'Parallel park: tight space', blurb: 'A tighter kerbside space (6.6 m) between two parked cars on a residential street: slower creep, crisp steering, and tight clearance front and back.',
    intro: "Tight parallel parking today. I'll guide you to a narrower space between two parked cars. Pull up alongside the front car about a metre out, creep back slowly, watch both cars, and finish straight and close to the kerb.",
  },
  {
    id: 'park-drill', world: 'kent', park: true, parkTight: false, parkReps: 3, centre: 'herne', title: 'Parallel park drill (3 spaces)', blurb: 'Three real kerbside spaces back-to-back on different streets — two standard bays followed by a tight space — without leaving the road.',
    intro: "Parallel parking drill: three kerbside spaces in a row on different streets — two standard spaces and a tight one to finish. Take each one slowly, look all round before reversing, and secure the car with the handbrake in every space.",
  },
  {
    id: 'mock', world: 'kent', route: 'mock', title: 'Driving test: Herne Bay', blurb: 'The real format from the Herne Bay centre: eyesight check, show me/tell me, the A299, Eddington, Greenhill, the town, about 20 minutes on the sat nav, a manoeuvre, sometimes an emergency stop. 15 driving faults or fewer and no serious faults to pass.', mock: true,
    checks: true, estop: 1 / 7, independent: [0.22, 0.72], showMe: 0.78,
    intro: DT1_START,
  },
  {
    id: 'mock-canterbury', world: 'kent', route: 'mock-canterbury', title: 'Driving test: Canterbury', blurb: 'From 25 New Dover Road: the ring road, its three-lane roundabouts, St George\'s, the A28 Sturry Road, the sat nav, a manoeuvre, sometimes an emergency stop.', mock: true,
    checks: true, estop: 1 / 7, independent: [0.22, 0.72], showMe: 0.78,
    intro: DT1_START,
  },
];
const WHITMORE = [
  {
    id: 'wm-moveoff', world: 'uk', practice: true, title: 'Moving off and stopping', blurb: 'Mirrors, signal, move off, keep left, finish in a test centre bay.',
    stops: ['TC', 'J1', 'CLT', 'J3', 'RB', ...INTO_BAY], end: 'baypark',
    intro: "Hi {name}, I'm Sarah, your instructor. Today: moving off and stopping. Check your mirrors with Q, signal right with X, then move off and keep to the left. We finish in the test centre car park.",
  },
  {
    id: 'wm-junctions', world: 'uk', practice: true, title: 'Junctions', blurb: 'Turning into side roads, emerging at give-way lines, finishing in a test centre bay.',
    stops: ['TC', 'J1', 'CLT', 'J3', 'RB', ...INTO_BAY], end: 'baypark',
    intro: 'Junctions today. Mirrors, signal, then slow down before the turn. At the give-way lines, look both ways and only go when it is clear.',
  },
  {
    id: 'wm-roundabouts', world: 'uk', practice: true, title: 'Roundabouts', blurb: 'Give way to traffic from the right; signal for your exit; finish in a test centre bay.',
    stops: [{ x: 0, z: 150 }, 'RB', 'J5', 'RVE', 'J4', 'RB', ...INTO_BAY], end: 'baypark',
    intro: 'Roundabouts. Give way to traffic coming from your right. Signal left for the first exit, nothing for straight on, right for the third.',
  },
  {
    id: 'wm-crossings', world: 'uk', practice: true, title: 'Crossings and lights', blurb: 'Zebra crossings, puffin lights, speed limits, finishing in a test centre bay.',
    stops: ['TC', 'J1', 'RB', ...INTO_BAY], end: 'baypark',
    intro: 'Pedestrian crossings and traffic lights. If someone is waiting at the zebra, stop and let them cross. Stop at a red light behind the white line.',
  },
  {
    id: 'wm-dual', world: 'uk', practice: true, title: 'Dual carriageways and country roads', blurb: 'The A30 bypass at 70, Moor Lane at 60, two big roundabouts, lane discipline, finishing in a test centre bay.',
    stops: ['TC', 'J1', 'RB', 'J4', 'RVW', 'RB2', 'RB3', 'MLN', 'EEND', 'RB', ...INTO_BAY], end: 'baypark',
    intro: "Today we're leaving town. The white sign with a black bar means the national speed limit: 70 on a dual carriageway, 60 on a single road. Keep to the left lane unless you're overtaking, and check your mirrors and signal before you change lanes.",
  },
  {
    id: 'wm-manoeuvres', world: 'uk', practice: true, title: 'Emergency stop and bay parking', blurb: 'Stop quickly and under control when told; finish inside a bay.',
    stops: ['TC', 'J1', 'CLT', 'J3', 'RB', ...INTO_BAY], end: 'baypark', estop: 1,
    intro: "Two test skills today. At some point I'll say 'Stop!': brake firmly and quickly, like a child just ran out. Then at the end we'll park in a bay at the test centre. Use your mirrors before you reverse.",
  },
  {
    id: 'wm-mock', world: 'uk', practice: true, title: 'Mock driving test', blurb: 'The real format: eyesight check, show me/tell me, independent driving on the sat nav, a manoeuvre, sometimes an emergency stop. 15 driving faults or fewer and no serious faults to pass.', mock: true,
    stops: ['TC', 'J1', 'CLT', 'J3', 'RB', 'J4', 'RVW', 'RB2', 'RB3', 'MLN', 'EEND', 'RB', ...INTO_BAY], end: 'baypark',
    checks: true, estop: 1 / 3, independent: [0.36, 0.66], showMe: 0.7,
    intro: "Good morning. I'd like you to follow the road ahead unless traffic signs direct you otherwise. When I want you to turn, I'll ask you in good time. Move off when you're ready.",
  },
];

export const LESSONS = [...KENT, ...WHITMORE];
/**
 * The def for a generated test (kent/test-routes.js generateTest). Both kinds are driven and marked
 * the same way, as a real mock is: `real` is the one that counts - it awards the licence, and the
 * examiner says nothing about a fault until the debrief. A mock flashes each fault as it happens.
 */
export function testDef(gen, kind = 'mock') {
  const m = gen.meta, real = kind === 'real';
  return {
    id: `test-${m.centre}`, world: m.world || 'kent', title: `${real ? 'Driving test' : 'Mock test'}: ${m.centreName}`, mock: true, real, checks: true, centre: m.centre,
    // its own length, because a whole-city mock is about half an hour and a town's test a quarter
    blurb: `about ${Math.round(m.minutes)} minutes on a route made for this test.`, generated: m, spec: gen.spec, seed: m.seed, indepSpec: m.indep, estop: 1 / 7, showMe: 0.55,
    intro: DT1_START, signs: gen.signs || null,
  };
}
/** lessons that make sense in this gearbox (the clutch and gears lessons are for a manual) */
export const lessonsFor = (trans) => LESSONS.filter((l) => !l.trans || l.trans === trans);

// Drills: lesson steps the instructor waits for while the car is stopped (or creeping). `pilot` tells
// the careful driver's feet what to do (pedals.js); `done` says when to move on.
const DRILLS = {
  start: { label: 'Start the engine (C, N, I)', pilot: 'start', text: "First, start the engine. Clutch down (hold C), check it's in neutral (N), then press I.", done: (r, c) => c.engineOn },
  bite: { label: 'Find the biting point in 1st', pilot: 'bite', text: "Now the biting point. Handbrake stays on. Clutch down, select first (1), a little gas (tap A), then let the clutch up slowly (let go of C). When the engine note drops and the car wants to pull, that's the bite.", done: (r, c) => c.engineOn && c.gear === 1 && c.parkingBrake && c.drive.engaged > 0.25 },
  biteDown: { label: 'Clutch back down before stalling', pilot: 'hold', text: "That's the bite: feel it pulling against the handbrake? Clutch back down now (C) before it stalls.", done: (r, c) => c.engineOn && c.clutch >= 0.8 },
  stall: { label: 'Deliberate stall drill', pilot: 'stall', text: "Before we go on, stall it on purpose so you know what to do. Handbrake on, first gear, then let the clutch up with no gas.", done: (r, c) => c.stalled },
  recover: { label: 'Recover from stall (C, N, I)', pilot: 'recover', text: "That's a stall. No panic: handbrake on, clutch down, select neutral (N), then press I to restart.", done: (r, c) => c.engineOn },
  astart: { label: 'Start engine in P (B, I)', pilot: 'start', text: "Foot on the brake (B), check the lever is in P, then press I to start the engine.", done: (r, c) => c.engineOn },
  select: { label: 'Select Drive (D)', pilot: 'select', text: 'Keep your foot on the brake and select D (press D). The handbrake stays on for now.', done: (r, c) => c.gear === 'D' },
  creep: { label: 'Creep at walking pace under brake', pilot: 'creep', text: 'Mirrors (Q), signal right (X), handbrake off (Space), then ease off the brake. No gas: let it creep at walking pace.', done: (r) => r.creepT > 3 },
  handbrake: { label: 'Apply handbrake at the stop (Space)', pilot: 'hold', text: 'Good stop. Apply the handbrake (Space) first whenever you pull up.', done: (r, c) => c.parkingBrake },
  reverse: { label: 'Reverse a car length in R', pilot: 'reverse', text: 'Now reverse a car length. Foot on the brake, select R, handbrake off (Space), look behind (Q), and let it creep back under the brake.', done: (r) => r.s < r.drillS - 4 },
  select2: { label: 'Stop and select Drive (D)', pilot: 'select', text: "Stop with the brake and select D again (press D). Then move off when you're ready.", done: (r, c) => c.gear === 'D' && Math.abs(c.vF) < 0.2 },
  secureP: { label: 'Secure car: handbrake (Space) and P', pilot: 'secureP', text: 'This is how you park: foot on the brake, handbrake on (Space), then P (press P).', done: (r, c) => c.parkingBrake && c.gear === 'P' },
};
const ORD_GEAR = ['', 'first', 'second', 'third', 'fourth', 'fifth'];

const SEV = { minor: 'Driving fault', serious: 'Serious fault', dangerous: 'Dangerous fault' };

export class LessonRun {
  /** hooks: { say(text), hud({ text, faults, mock }), result(sheet), cancelled(why) } */
  constructor(world, def, hooks) {
    this.world = world;
    this.def = def;
    this.hooks = hooks;
    this.checks = []; // the examiner's instructions as a checklist: { text, s, endS, st: 'now'|'ok'|'bad', why }
    this.kent = !!world.net; // the real Kent roads; else Whitmore
    if (this.kent) {
      // a generated test (def.spec) rebuilds exactly from its seed; the lessons use their fixed routes.
      // In Driving City a hand-made route moves to where its own area sits: Herne Bay's lessons by the
      // Kent area's offset, the Canterbury mock by Canterbury's. In the Kent world there are no areas
      // and the route is already in its own metres.
      const home = world.areas?.find((a) => a.id === CENTRES[KENT_ROUTES[def.route]?.centre]?.area);
      const spec = def.spec || (home ? shiftSpec(KENT_ROUTES[def.route], [home.x, home.z]) : KENT_ROUTES[def.route]);
      this.route = buildKentRoute(world.net, { ...spec, id: def.id }, def.seed != null ? { rnd: seeded(def.seed) } : undefined);
      this.spec = this.route.spec; // with the manoeuvre picked for this run
      this.viaS = viaPositions(this.route);
    } else this.route = buildRoute(def.stops, { end: def.end || 'pullup' });
    this.lane = 1;
    this.dirChanges = 0;
    this.lastDir = 0;
    // emergency stop: on a clear straight stretch in town, some of the time
    // a generated test's choices (emergency stop, show me question) come from its seed too, so a retry is the same test
    const R = (this.rnd = def.seed != null ? seeded(def.seed + 99) : Math.random);
    const firstStop = this.kent ? this.route.events.find((e) => e.kind === 'stop') : null;
    if (def.estop && R() < def.estop) {
      const busy = (s) => this.route.events.some((e) => Math.abs((e.entryS ?? e.s) - s) < 50);
      if (this.kent) {
        // a quiet town road (20-40 mph, not a dual carriageway, ring, manoeuvre or the car park), anywhere along the route
        const town = (q) => q.road && !q.rb && !q.man && !q.park && !q.road.dual && !q.road.nsl && q.road.limit >= 20 && q.road.limit <= 40;
        const nearStop = (s) => this.route.events.some((e) => (e.kind === 'stop' || e.kind === 'pullright') && Math.abs(e.s - s) < 120);
        // (on a generated test, after a pull-up, where the examiner briefs it as DT1 says)
        const after = def.spec && firstStop ? firstStop.s + 150 : 260;
        const ok = this.route.pts.filter((q, i) => i % 10 === 0 && q.s > after && q.s < this.route.length - 200 && town(q) && !busy(q.s) && !busy(q.s + 40) && !nearStop(q.s));
        const p = ok[Math.floor(R() * ok.length)];
        if (p) this.estop = { s: p.s, state: 'armed' };
      } else {
        const p = this.route.pts.find((q) => q.s > 260 && q.road && !q.road.rural && q.road.limit >= 30 && !busy(q.s) && !busy(q.s + 40));
        if (p) this.estop = { s: p.s, state: 'armed' };
      }
    }
    if (def.independent) this.indep = def.independent.map((f) => f * this.route.length);
    // a generated test: independent driving from the first pull-up, by sat nav or following the signs for a place
    if (def.indepSpec) { this.indep = [def.indepSpec.s0, def.indepSpec.s1]; this.indepMode = def.indepSpec.mode; this.signsTarget = def.indepSpec.target || null; }
    if (def.showMe) this.showMeS = def.showMe * this.route.length;
    this.events = this.route.events.map((e) => ({ ...e }));
    this.endEv = this.events.find((e) => e.kind === 'pullup' || e.kind === 'baypark' || e.kind === 'parallel');
    this.parkReps = def.parkReps || 1;
    this.parkRep = 1;
    this.parkLog = [];
    this.parkVisited = new Set();
    if (this.endEv?.kind === 'parallel' && this.endEv.space) this.parkVisited.add(spaceKey(this.endEv.space));
    if (this.kent) for (const e of this.events) e.text = dt1Text(e, !!def.mock);
    this.faults = [];
    this.t = 0;
    this.s = 0;
    this.idx = 0;
    this.lat = 0;
    this.dist = 0;
    this.sig = [];        // { dir, s, t, fresh } samples while an indicator is on
    this.lastInd = null;
    this.prevLimit = null;
    this.limitDropT = -99;
    this.prevVF = null;
    this.mirror = [];     // { s, t } mirror checks
    this.cool = {};
    this.timers = {};
    this.moved = false;
    this.stopT = 0;
    this.done = false;
    this.text = def.intro;
    // the instructor who teaches (coach.js): a lesson is taught, a mock gets hints, the real test gets nothing
    this.coach = this.kent && !def.real && !def.practice ? new Coach(this, { hints: !!def.mock }) : null;
    // the gearbox lessons' drills, the coach's line under the instructor's text, the gears lesson's tasks
    this.drillQ = (def.drills?.start || []).map((k) => ({ k, ...DRILLS[k] }));
    this.stopN = 0; this.creepT = 0; this.coachText = ''; this.ctl = null;
    this.tasks = def.tasks ? Object.fromEntries(def.tasks.map((k) => [k, false])) : null;
    // the game has many players: the instructor greets each by the name they gave in Settings, or with none
    const nm = (hooks.playerName?.() || '').trim();
    const intro = (def.intro || '').replace(/Hi \{name\},/g, nm ? `Hi ${nm},` : 'Hi,'); // (def is shared: never rewrite it)
    this.text = intro;
    this.say(this.drillQ.length ? `${intro} ${this.drillQ[0].text}` : intro);
    if (this.drillQ.length) {
      this.drillQ[0].shown = true;
      if (this.drillQ[0].label) this.drillQ[0].chk = this.check(this.drillQ[0].label, Infinity);
    } else if (!def.mock && (def.id === 'moveoff' || def.id === 'wm-moveoff')) {
      this.check('Move off safely: mirrors (Q), signal right (X)', 45);
    }
    // Animated ground-projected lane ribbon with scrolling chevrons (practice lessons only; never mock or real tests)
    if (!def.mock && !def.real) this.guide = guideLine(this.route.pts, world.heightAt, this.events);
    if (this.guide) world.scene.add(this.guide);
    if (this.kent) {
      // each event remembers where the manoeuvre before it ended, so a signal still on from that one
      // (a left signal leaving one roundabout, a turn just before) isn't read as a signal for this one
      let prevEnd = 25, prevRef = 5; // the right signal for moving off
      for (const e of this.events) {
        e.prevEnd = prevEnd;
        e.prevRef = prevRef;
        if (MANOEUVRES.includes(e.kind)) { prevEnd = endOf(e); prevRef = e.exitS ?? e.s; }
      }
      // the parked car an angled start pulls up behind
      for (const e of this.events) if (e.parked && !e.parked.existing) e.parkedH = hooks.parkedCar?.(e.parked);
      this.satnav = { next: null, called: {} };
    }
  }

  say(text) {
    this.text = text;
    if (this.coach) this.coach.lastSaid = this.t;
    this.hooks.say(text);
  }

  get independent() { return this.indep && this.s > this.indep[0] && this.s < this.indep[1]; }
  /** the drill the instructor is waiting for, for the autopilot's feet (pedals.js), or null */
  get drill() { return this.drillQ?.[0]?.pilot ?? null; }

  fault(sev, cat, coolKey = cat, cooldown = 0) {
    if (cooldown && this.cool[coolKey] > this.t) return;
    if (cooldown) this.cool[coolKey] = this.t + cooldown;
    this.faults.push({ sev, cat, s: this.s, at: this.carPos && { x: +this.carPos.x.toFixed(1), z: +this.carPos.z.toFixed(1) }, extra: this.lastExtra });
    this.lastExtra = null;
    const open = this.checks.find((c) => c.st !== 'ok' && c.st !== 'cut' && this.s <= c.endS + 10); // the earliest still under way: a turn being finished, not the next one just announced
    if (open) { open.st = 'bad'; open.why ||= cat; if (sev !== 'minor') open.sev = sev; }
    if (!this.def.real) this.hooks.flash?.(`${SEV[sev]}: ${cat}`, sev, cat); // the real test keeps it for the debrief
    this.coach?.onFault(this.faults[this.faults.length - 1]); // a lesson: say what went wrong and why
    // Any dangerous fault immediately shuts down the run (practice, lesson, mock, or real exam) for safety.
    if (sev === 'dangerous' && !this.endNow) this.endNow = 'danger';
  }

  /** time-based "condition held for n seconds" helper */
  held(key, cond, dt, secs) {
    this.timers[key] = cond ? (this.timers[key] || 0) + dt : 0;
    return this.timers[key] > secs;
  }

  track(car) {
    const pts = this.route.pts;
    let best = this.idx, bd = Infinity;
    // follow the route as it is driven, 40 m ahead at most: where it comes back past itself (Stoke's two-arm
    // ring, Herne Bay's first roundabout on the way out and back) a later stretch can be nearer; never jump
    // across the whole route onto a return leg (that skipped 6 km and dumped 40+ phantom faults at once —
    // genuinely driving off-route triggers reroute(car) cleanly instead).
    // Legs, forward and reverse, in a car park (lesson-routes.js: the reverse bay park, the parking
    // practice's course): a reversing leg starts back over ground the car has just driven, so the car
    // is tracked on its own leg only. It moves on to the next leg when it sets off the new way near
    // the end of this one (and, where a manoeuvre is judged there, once it has been); until then the
    // later legs, lying over the same ground, are out of reach.
    const leg = this.events.find((e) => e.kind === 'leg' && !e.passed);
    // (a manoeuvre judged as the car drove away from it, lessons.js step, has by then left the last 9 m)
    if (leg && (this.s > leg.s - 9 || (leg.task && leg.done)) && (leg.nextRev ? car.vF < -0.2 : car.vF > 0.2) && (!leg.task || leg.done)) {
      leg.passed = true; this.legLock = Math.min(pts.length - 1, idxAtS(pts, leg.s) + 1); // the first point of the new leg
      if (this.idx < this.legLock) this.idx = this.legLock;
    }
    const next = this.events.find((e) => e.kind === 'leg' && !e.passed), cap = next ? idxAtS(pts, next.s) : pts.length - 1;
    const lo = Math.max(this.legLock ?? 0, this.idx - 25), hi = Math.min(cap, pts.length - 1, this.idx + 120), sMax = pts[this.idx].s + 40;
    const scan = (a, b, lim) => { for (let i = a; i <= b && (i <= this.idx + 2 || pts[i].s <= lim); i++) { const d = (pts[i].x - car.pos.x) ** 2 + (pts[i].z - car.pos.z) ** 2; if (d < bd) { bd = d; best = i; } } };
    scan(lo, hi, sMax);
    if (bd > 400) scan(Math.max(this.legLock ?? 0, this.idx - 60), Math.min(cap, pts.length - 1, this.idx + 260), pts[this.idx].s + 110);
    this.idx = best;
    const p = pts[best], q = best >= cap ? p : pts[Math.min(pts.length - 1, best + 1)], o = pts[Math.max(0, best - 1)]; // (at a leg's end, its own direction: the next leg turns back)
    let dx = q.x - o.x, dz = q.z - o.z;
    const l = Math.hypot(dx, dz) || 1;
    dx /= l; dz /= l;
    const rx = car.pos.x - p.x, rz = car.pos.z - p.z;
    const along = rx * dx + rz * dz;
    this.s = THREE.MathUtils.clamp(p.s + along, 0, this.route.length);
    this.lat = rx * dz - rz * dx; // + = left of the lane centre (driver's left is (dz, -dx))
    this.dist = Math.sqrt(bd);
  }

  // A roundabout counts from 28 m before its give-way line until 110 m past it, and never ends
  // sooner than 40 m past the exit: on a big ring the way round alone can use up the 110 m, and the
  // kerb check came back on in the exit's bell mouth, as little as 14 m past the exit and 8 m off the
  // ring, while the car was still straightening up (onto Pickards Way and the Bedworth Bypass in
  // Coventry, V7 Saxon Street in Milton Keynes).
  nearJunction(margin = 28) {
    return this.events.some((e) => (this.kent ? NEAR_KENT : NEAR_WM).includes(e.kind) && this.s > e.s - margin
      && this.s < (e.kind === 'rb' ? Math.max(e.s + 110, (e.exitS ?? e.s) + 40) : e.s + margin))
      || this.world.rbs.some((rb) => Math.hypot(this.carPos.x - rb.x, this.carPos.z - rb.z) < rb.outer + 8);
  }

  /** ctl: { indicator: 'left'|'right'|null, mirrorPressed: bool, hit: bool } */
  update(dt, car, ctl) {
    if (this.done || this.waiting) return;
    if (this.endNow) { this.endOnFault(car, this.endNow); return; } // a dangerous or serious fault last frame: stop the test now
    this.t += dt;
    this.carPos = car.pos;
    this.ctlIn = ctl; // (not this.ctl: that is the gearbox fault tracker in controlFaults)
    const prevS = this.s;
    this.track(car);
    const s = this.s, mph = Math.abs(car.vF) * MPH;
    const lastSig = this.sig[this.sig.length - 1];
    const freshInd = !!ctl.indicator && ctl.indicator !== this.lastInd;
    this.lastInd = ctl.indicator || null;
    if (ctl.indicator && (freshInd || !lastSig || this.t - lastSig.t > 0.25)) this.sig.push({ dir: ctl.indicator, s, t: this.t, fresh: freshInd });
    if (ctl.mirrorPressed) this.mirror.push({ s, t: this.t });
    const signalled = (dir, s0, s1) => this.sig.some((x) => x.dir === dir && x.s >= s0 && x.s <= s1);
    const freshSignal = (dir, s0, s1) => this.sig.some((x) => x.dir === dir && x.fresh && x.s >= s0 && x.s <= s1);
    const anySignal = (s0, s1) => this.sig.find((x) => x.s >= s0 && x.s <= s1)?.dir;
    const mirrors = (s0, s1) => this.mirror.some((m) => m.s >= s0 && m.s <= s1);
    const crossed = (line) => prevS < line && s >= line && (s - prevS) < 80;

    // ---- moving off ----
    this.stopHint = '';
    if (car.drive) this.drills(dt, car, mph);
    if (!this.moved && mph > 2 && car.vF > 0) { // forwards: creeping back in a drill isn't moving off
      this.coach?.movingOff();
      this.moved = true; this.movedT = this.t; this.movedS = s;
      if (!this.mirror.some((m) => this.t - m.t < 10)) this.fault('minor', 'Move off: safety (mirrors)');
      // out into the path of a car coming up behind, less than two seconds away: it has to brake for us
      if (this.kent && this.comingUpBehind(car)) this.fault('serious', 'Move off: safety (pulled out in front of traffic)');
      // after an emergency stop you're already in the lane: mirrors yes, signal only if needed
      if (!this.afterStop && !this.sig.some((x) => x.dir === 'right' && this.t - x.t < 10)) this.fault('minor', 'Signals: necessary (moving off)');
    }

    // ---- events ----
    for (const e of this.events) {
      const lead = leadOf(e);
      // One direction at a time: a junction direction waits until the car is past the one before it.
      // Each say replaces the last, on screen and in the voice, so two that came due together left only
      // the second: onto Barlow Moor Road from Ashwood Avenue, Millbrook, "At the end of the road turn
      // left" was replaced at once by "Move into the right-hand lane. Hint: Mirrors, shoulder, signal
      // right", and 8 m before the line by "Go straight on across the main road", the junction after it.
      // (Held no later than 15 m before its own line, so it is never said too late to act on.)
      const due = (q) => q.text && !q.said && s > (q.sayS ?? q.s - leadOf(q)) && this.moved;
      const held = DIRECTIONS.includes(e.kind) && s < doneAt(e) - 15 && this.events.some((q) => q !== e && DIRECTIONS.includes(q.kind)
        && doneAt(q) < doneAt(e) && s < doneAt(q) + 3 && (q.said || due(q)));
      if (e.text && !e.said && !held && s > (e.sayS ?? e.s - lead) && this.moved) { // (a counted turn is given before the roads it counts: net.js #countRoads)
        e.said = true;
        this.check(e.text, endOf(e));
        // a lane change just past the junction goes on the end of its direction, and is not said again
        const then = LANE_THEN.includes(e.kind) && this.events.find((q) => q.kind === 'laneChange' && !q.said && q.s >= doneAt(e) - 2 && q.s < doneAt(e) + 30);
        if (then) { then.said = true; this.check(then.text, endOf(then)); }
        const text = then ? `${e.text.replace(/\.$/, ',')} then move into the ${then.dir}-hand lane.` : e.text;
        e.saidText = text;
        // independent driving: the sat nav gives the directions, not the examiner (in Kent the sat nav card speaks for itself)
        if (this.kent && this.independent) { if (TALK_ANYWAY.includes(e.kind)) this.say(text); }
        else if (this.coach && !this.independent) {
          // a lesson: the direction, then how to do it (coach.js), with the checklist under it
          const how = this.coach.brief(e, e.kind === 'rb' ? rbApproach(e) : e.kind === 'baypark' ? (e.dir || 'left') : e.kind === 'merge' || e.kind === 'pullright' ? 'right' : e.kind === 'diverge' || e.kind === 'stop' || e.kind === 'pullup' ? 'left' : e.dir);
          this.say(how ? `${text.replace(/ Use the [a-z-]+ lane\./, '')} ${how}` : text);
        } else this.say(this.independent && e.kind !== 'baypark' && e.kind !== 'pullup' ? `Sat nav: ${text.replace('At the', 'In 200 metres, at the').replace('Take the next', 'In 150 metres, take the next')}` : text);
      }
      // a lesson: zebras and lights come with no direction, so the instructor briefs them on her own
      // (not while a direction before them is still to be driven: lights just past a turn talked over the turn)
      if (this.coach && !e.text && !e.coachSaid && (e.kind === 'zebra' || e.kind === 'lights') && this.moved && s > (e.lineS ?? e.s) - 70 && s < (e.lineS ?? e.s) - 12
        && !(s < (e.lineS ?? e.s) - 25 && this.events.some((q) => q.said && DIRECTIONS.includes(q.kind) && doneAt(q) < (e.lineS ?? e.s) && s < doneAt(q) + 3))) {
        e.coachSaid = true;
        this.check(e.kind === 'zebra' ? 'Zebra crossing: watch for pedestrians' : 'Traffic lights: read colour & stop line', (e.lineS ?? e.s) + 8);
        const how = this.coach.brief(e, null);
        if (how) this.coach.speak(how);
      }
      if ((this.kent ? MARK_KENT : MARK_WM).includes(e.kind) && !e.marked && s > e.s + (e.kind === 'rb' ? 20 : 10)) {
        e.marked = true;
        const ref = e.s;
        const want = e.kind === 'rb' ? rbApproach(e) : e.dir;
        // Kent: only look back as far as the end of the manoeuvre before (adjacent rings, turn after turn)
        const back = (d) => (this.kent ? Math.max(ref - d, Math.min(e.prevEnd, ref - 10)) : ref - d);
        const sigEnd = ref + 9;
        const hasSig = signalled(want, back(85), sigEnd) || (this.kent && freshSignal(want, Math.max(ref - 95, e.prevRef ?? 5), sigEnd));
        if (want !== 'none' && !hasSig) this.fault('minor', 'Signals: necessary');
        const heldSig = (dir, s0, s1) => {
          const xs = this.sig.filter((x) => x.dir === dir && x.s >= s0 && x.s <= s1);
          return xs.length > 0 && xs[xs.length - 1].t - xs[0].t >= 0.6;
        };
        const other = want === 'left' ? 'right' : want === 'right' ? 'left' : null;
        const wBack = back(45);
        let wrong = null;
        if (want === 'none') {
          wrong = heldSig('left', wBack, ref - 2) ? 'left' : heldSig('right', wBack, ref - 2) ? 'right' : null;
        } else if (other) {
          const oSigs = this.sig.filter((x) => x.dir === other && x.s >= wBack && x.s <= ref + 1);
          if (oSigs.length) {
            const lastO = oSigs[oSigs.length - 1];
            const heldLong = lastO.t - oSigs[0].t >= 0.6;
            const corrected = this.sig.some((x) => x.dir === want && x.s >= wBack && x.s <= ref + 1 && x.t > lastO.t);
            const stillOn = lastO.s > ref - 5;
            if ((heldLong && !corrected) || stillOn) wrong = other;
          }
        }
        if (wrong) {
          // still flashing from the turn before (never cancelled) rather than a wrong signal given here: say so
          const leftOn = this.sig.some((x) => x.dir === wrong && x.s < wBack && x.s > wBack - 10);
          this.fault('minor', leftOn ? `Signals: correctly (${wrong} indicator left on)` : 'Signals: correctly');
        }
        if (!mirrors(ref - 120, ref + 9)) this.fault('minor', 'Mirrors: change direction');
      }
      // emerging: you must slow right down (or stop) in the last 15 m to look properly
      // (not at a junction the lights control: there the light says go, the other road is held at its own
      // red, and the lights event marks a red-light run. The traffic already drives it that way -- "the
      // lights decide", traffic.js -- but the learner was still marked by the give-way rules, so driving
      // through a green at more than 7 mph was "emerged without slowing to look", a serious fault)
      const giveWay = (e.kind === 'emerge' || (this.kent && e.kind === 'cross')) && !(this.kent && (e.lit ??= this.litNode(e)));
      if (giveWay && !e.lineDone && s > e.lineS - 15 && s <= e.lineS) e.minMph = Math.min(e.minMph ?? Infinity, mph);
      if (this.kent && giveWay && e.seenMajor == null && s > e.lineS - 4) e.seenMajor = this.majorBusy(e, car, 2.5, 35);
      if (this.kent && giveWay && e.stopSign == null) e.stopSign = !!this.world.net.nodes.get(e.node)?.stop;
      // automatic: told to stop (traffic on the main road as you reach the line), creeping over it is a control fault
      if (giveWay && car.drive?.kind === 'auto' && e.mustStop == null && s > e.lineS - 8 && this.kent) e.mustStop = this.majorBusy(e, car, 2.5, 35);
      if (giveWay && !e.lineDone && s > e.lineS - 8 && s <= e.lineS && mph < 0.5) e.stoppedAt = true;
      // Pulled out in front of traffic: judged by what was coming as the nose crossed the line, where the
      // learner commits. A car that only set off towards the junction after that -- from a red light 7.5 m
      // away (London seed 8) -- is not one they pulled out in front of. Stopping with the nose over the line
      // and going again is a new decision, judged afresh. (Judged at the nose alone, a nose a hand's width
      // over the line while a car went by was "pulled out", though the learner waited for it.)
      if (this.kent && giveWay && !e.lineDone) {
        if (e.noseBusy === undefined && crossed(e.lineS - FRONT)) this.majorBusy(e, car, 2.5, 35, (e.noseBusy = new Set()));
        else if (e.noseBusy && mph < 0.5) e.noseBusy = null;
      }
      if (giveWay && !e.lineDone && crossed(e.lineS)) {
        e.lineDone = true;
        e.lineMph = mph;
        if (e.mustStop && !e.stoppedAt && mph > 2) this.fault('minor', 'Control: creep not controlled (crossed the give-way line)');
        if (e.stopSign && (e.minMph ?? mph) > 0.6) this.fault('serious', 'Response to signs and signals: traffic signs (did not stop at the STOP line)');
        if ((e.minMph ?? mph) > 7) this.fault('serious', 'Junctions: observation (emerged without slowing to look)');
        if (this.kent && e.seenMajor) {
          const now = new Set();
          this.majorBusy(e, car, 2.5, 35, now);
          if ([...now].some((c) => !e.noseBusy || e.noseBusy.has(c))) this.fault('serious', 'Junctions: observation (pulled out in front of traffic)');
        }
      }
      // Kent: what was on the ring as the front reached the line (a car that pulls on in front of you after that isn't your fault)
      if (this.kent && e.kind === 'rb' && e.seenRing == null && s > e.entryS - 3) e.seenRing = this.rbConflict({ pos: posAtS(this, e.entryS + 1.7) }, 18, e.rb);
      if (e.kind === 'rb' && !e.entryDone && crossed(e.entryS + 1.7)) {
        e.entryDone = true;
        if (mph > 21) this.fault('minor', 'Junctions: approach speed');
        if (this.rbConflict(car, 18, this.kent ? e.rb : e.node) && (!this.kent || e.seenRing)) this.fault('serious', 'Junctions: observation (did not give way to the right)');
      }
      if (this.kent) { this.kentEvent(e, car, s, mph, dt, crossed, signalled, mirrors); continue; }
      if (e.kind === 'lights' && !e.done && crossed(e.s)) {
        e.done = true;
        if (this.world.lights.state === 'red' || this.world.lights.state === 'redamber') this.fault('serious', 'Response to signals: traffic lights');
      }
      if (e.kind === 'zebra' && !e.done && crossed(e.s)) {
        e.done = true;
        if (this.world.zebra.busy) this.fault('serious', 'Pedestrian crossings');
      }
    }

    // ---- continuous marking ----
    // Kent: the limit of the road the route is on (nearest() can't tell a bridge from the road under it).
    // markLimit: the road's own limit on the way in to a car park, where the path already says the car park's 10
    const rp = this.route.pts[this.idx];
    const limit = this.kent && this.dist < 6 ? rp.markLimit ?? rp.road?.limit ?? this.world.speedLimitAt(car.pos.x, car.pos.z) : this.world.speedLimitAt(car.pos.x, car.pos.z);
    if (this.prevLimit != null && limit < this.prevLimit) this.limitDropT = this.t;
    this.prevLimit = limit;
    const slowingAfterDrop = this.t - this.limitDropT < 3.5 && (car.accelSmoothed < -0.5 || car.vF < (this.prevVF ?? car.vF) - 0.01);
    this.prevVF = car.vF;
    if (this.held('fast', !slowingAfterDrop && mph > limit + 3, dt, 1.8)) this.fault('minor', 'Speed', 'speed', 12);
    if (this.held('vfast', !slowingAfterDrop && mph > limit + 10, dt, 1.2)) this.fault('serious', 'Speed (well over the limit)', 'vspeed', 15);
    const nearJ = this.nearJunction();
    const pullingUp = s > this.route.length - 60;
    const here = this.route.pts[this.idx];
    const dual = here.road?.lanes === 2;
    // (a parallel park: the last stretch and the park itself are the manoeuvre, not normal driving)
    const parkPhase = this.kent ? !!(here.park || this.route.layout?.inLot(car.pos.x, car.pos.z) || (this.endEv?.kind === 'parallel' && s > this.endEv.s - 30)) : inLot(car.pos.x, car.pos.z);
    // Deliberately parked / secured (handbrake on, Park, or engine off at rest): don't mark driving/hesitation faults while stationary
    const parked = !!(car.drive && mph < 0.5 && (car.drive.parkingBrake || !car.drive.engineOn || car.drive.gear === 'P'));
    if (this.kent) { if (!parked) this.kentPosition(dt, car, here, nearJ, parkPhase); }
    else if (!parked && dual && !nearJ && this.dist < 12) {
      // dual carriageway: lane 1 is the route; lane 2 is about one lane width to the right
      const lane = this.lat < -LW / 2 ? 2 : 1;
      if (lane !== this.lane) {
        const want = lane === 2 ? 'right' : 'left';
        if (!this.sig.some((x) => x.dir === want && this.t - x.t < 5)) this.fault('minor', 'Signals: necessary (changing lanes)', 'lanesig', 4);
        if (!this.mirror.some((m) => this.t - m.t < 8)) this.fault('minor', 'Mirrors: changing lanes', 'lanemir', 4);
        this.lane = lane;
      }
      if (this.held('lane2', lane === 2 && !this.slowAhead(car), dt, 15)) this.fault('minor', 'Positioning: lane discipline (keep left unless overtaking)', 'lanedisc', 20);
      if (this.held('kerb', this.lat > 1.05, dt, 0.2)) this.fault('minor', 'Control: steering (ran onto the edge line)', 'kerb', 8);
      if (this.held('pave', this.lat > 1.9, dt, 0.3)) this.fault('serious', 'Control: steering (left the carriageway)', 'pave', 10);
    } else if (!parked && !nearJ && !parkPhase && this.dist < 8) {
      this.lane = 1;
      if (this.held('wide', this.lat < -1.5, dt, 2)) this.fault('minor', 'Positioning: normal driving', 'pos', 10);
      if (this.held('wrong', this.lat < -2.6, dt, 1.5)) this.fault('serious', 'Positioning: driving on the wrong side', 'pos2', 12);
      if (this.held('kerb', this.lat > 1.05, dt, 0.15)) this.fault('minor', 'Control: steering (hit the kerb)', 'kerb', 8);
      if (this.held('pave', this.lat > 1.9, dt, 0.3)) this.fault('serious', 'Control: steering (mounted the pavement)', 'pave', 10);
    }
    // clearance past the cars parked along the street: a door's width is the standard, and a hand's
    // width is a scrape waiting to happen (the route itself passes them with 0.6 m to spare)
    const nearAngledStop = this.events.some((e) => e.kind === 'stop' && e.angled && Math.abs(s - e.s) < 25);
    if (this.kent && this.world.net?.parked && !parkPhase && !nearAngledStop && mph > 5 && this.t - (this.clearT || -9) > 0.25) { // (not during a manoeuvre: parking is done inches from them)
      this.clearT = this.t;
      const fx = Math.sin(car.heading), fz = Math.cos(car.heading), hw = car.model.width / 2, hl = car.model.length / 2;
      for (const c of this.world.net.parked.near(car.pos.x, car.pos.z, 8)) {
        const cY = this.world.heightAt ? this.world.heightAt(c.x, c.z, null) : 0;
        if (Math.abs((car.pos.y || 0) - cY) > 2.5) continue;
        const dx = c.x - car.pos.x, dz = c.z - car.pos.z, al = dx * fx + dz * fz, la = Math.abs(dx * fz - dz * fx);
        if (Math.abs(al) > hl + c.len / 2) continue;
        const gap = la - hw - 0.95;
        if (gap < 0.10) this.fault('serious', 'Clearance: too close to a parked car', 'clear', 10);
        else if (gap < 0.30 && mph > 10) this.fault('minor', 'Clearance: passing parked cars', 'clear', 10);
      }
    }
    if (this.kent && !parkPhase) { this.meeting(dt, car, mph); this.cyclists(car, mph); }
    // manoeuvre: count changes of direction and look before reversing
    if (parkPhase) {
      const d = car.vF > 0.3 ? 1 : car.vF < -0.3 ? -1 : 0;
      if (d && d !== this.lastDir) {
        if (this.lastDir) this.dirChanges++;
        if (d < 0 && !this.mirror.some((m) => this.t - m.t < 6)) this.fault('minor', 'Manoeuvres: observation (look before you reverse)', 'revobs', 6);
        this.lastDir = d;
      }
    }

    // ---- emergency stop ----
    const es = this.estop;
    if (es && es.state === 'armed' && s >= es.s + 180) es.state = 'done';
    if (es && es.state === 'armed' && s >= es.s && s < es.s + 180 && mph > 15 && !nearJ && !here.rb && !here.road?.dual && !parkPhase) {
      Object.assign(es, { state: 'braking', t0: this.t, v0: mph });
      this.say('Stop!');
      this.hooks.estop?.(true);
      this.check('Emergency stop', this.s + 60);
    }
    if (es && es.state === 'braking') {
      if (!es.checked && this.t - es.t0 > 1.6) {
        es.checked = true;
        if (mph > es.v0 * 0.75) this.fault('serious', 'Control: emergency stop (too slow to react)');
      }
      if (mph < 0.5) {
        es.state = 'done';
        this.hooks.estop?.(false);
        this.say(this.def.mock ? 'Thank you. I will not ask you to do that exercise again. Drive on when you are ready.' : "Thank you. I won't ask you to do that again. Move off when you're ready.");
        this.moved = false;
        this.afterStop = true;
      } else if (this.t - es.t0 > 7) { es.state = 'done'; this.hooks.estop?.(false); this.fault('serious', 'Control: emergency stop (did not stop)'); }
    }

    // ---- name a sign at a red light (lessons only, not marked; main.js shows it) ----
    if (this.kent && !this.def.mock && this.hooks.signQuiz && this.moved && mph < 0.3 && this.t - (this.lastSignQ ?? -45) > 75
      && this.events.some((e) => e.kind === 'lights' && e.lineS - s > 0 && e.lineS - s < 25 && this.world.signals.stateFor(e.group, car.heading) === 'red')) {
      this.lastSignQ = this.t; this.waiting = true;
      this.hooks.signQuiz().then(() => { this.waiting = false; });
    }
    // ---- show me, while driving ----
    if (this.showMeS && !this.showMeDone && s > this.showMeS && mph > 8 && !nearJ) {
      this.showMeDone = true;
      this.waiting = true;
      const item = SHOW_ME[Math.floor(this.rnd() * SHOW_ME.length)];
      this.hooks.quiz({ title: 'Show me', ...item, reveal: !this.def.real }).then((ok) => {
        this.waiting = false;
        // one driving fault for the pair, however many of the two are wrong (DVSA: "one driving fault if you get one or both
        // questions wrong"): a wrong tell me answer is already on the sheet from before the drive
        if (!ok && !this.faults.some((f) => f.cat.startsWith('Show me/tell me'))) this.fault('minor', 'Show me/tell me: show me question');
      });
    }
    if (car.drive) this.controlFaults(dt, car, mph, nearJ);
    if (ctl.hit) this.fault('dangerous', this.world.traffic?.lastHit?.bike ? 'Control: collision with a cyclist' : 'Control: collision', 'hit', 5);
    for (const p of this.people()) {
      if (p.y != null && Math.abs((car.pos.y || 0) - p.y) > 2.5) continue;
      const dp = Math.hypot(p.x - car.pos.x, p.z - car.pos.z);
      // Kent: someone crossing close in front, or anyone the car runs into at more than a crawl (KentTraffic's
      // pavement walkers cut across the mouths of side roads and can step against a car edging up to a line)
      if (this.kent ? (p.inRoad && dp < 1.6 && mph > 3) || (touching(car, p) && mph > 8) : dp < 1.6 && mph > 3) { this.lastExtra = { ped: [+p.x.toFixed(1), +p.z.toFixed(1)], kind: p.kind }; this.fault('dangerous', 'Pedestrian put at risk', 'ped', 6); }
    }
    if (this.endNow) { this.endOnFault(car, this.endNow); return; }
    const waitingAhead = this.events.some((e) => (this.kent ? WAIT_KENT : WAIT_WM).includes(e.kind) && s > (e.lineS ?? e.entryS ?? e.s) - 45 && s < (e.lineS ?? e.entryS ?? e.s) + 4)
      || (this.kent && (here.man || parkPhase || this.meetWait || this.queued(car) || this.estop?.state === 'braking'))
      || this.drillQ.length > 0 || this.events.some((e) => e.kind === 'pullright' && e.said && e.phase !== 'done');
    if (this.held('slow', this.moved && !waitingAhead && !pullingUp && !nearJ && !parked && mph < Math.min(8, limit * 0.3), dt, 12)) this.fault('minor', 'Progress: undue hesitation', 'slow', 25);

    // ---- no entry: the wrong way along a one-way street (only off the route: the route itself is legal) ----
    if (this.kent && this.dist > 4 && mph > 2) {
      const h = this.world.net.nearest(car.pos.x, car.pos.z, 8);
      if (h && h.way.oneway && !h.way.rb && h.dist < h.way.halfW && h.dir[0] * Math.sin(car.heading) + h.dir[1] * Math.cos(car.heading) < -0.5) {
        const hY = (this.world.heightAt ? this.world.heightAt(car.pos.x, car.pos.z, null) : 0) + (h.way.hasDeck ? this.world.net.deckAt(h.way, h.s) : 0);
        if (Math.abs((car.pos.y || 0) - hY) <= 2.5) this.fault('serious', 'Response to signs and signals: traffic signs (no entry: wrong way down a one-way street)', 'noentry', 30);
      }
    }
    // ---- off route ----
    if (this.kent && this.dist < 6) this.goodS = s;
    if (this.held('off', this.dist > 14, dt, 4) && !this.offSaid) {
      this.offSaid = true;
      if (this.kent) this.reroute(car); // Kent: a new route from wherever we are
      else this.say(this.def.mock ? "We've gone off the route. Turn round when it's safe and I'll take you back." : "We've gone off the route. Turn round when it's safe and follow the blue line.");
    }
    if (this.dist < 6) this.offSaid = false;

    // ---- the car park course: each bay park judged where it is done, and the parked cars ----
    if (here.park && this.taskDir0 == null) this.taskDir0 = this.dirChanges; // shunts are counted from the way into the car park
    // Judged where the car is left: stopped and secured (the handbrake), or stood six seconds, as the
    // end of a lesson is. Any 1.2 s standstill used to do, so a pause half way in to find first gear or
    // to look at the lines was "not inside the bay", a serious fault, with the park not yet finished. A
    // learner who never secures it and drives off is judged on where the car last stood: at 6 m away
    // if that was a good park, and only at 9 m, plainly gone, if it was not (pulling right out of a
    // bay to straighten up and go back in is less than that, and is not the end of the manoeuvre).
    const task = this.events.find((e) => e.kind === 'leg' && e.task && !e.done);
    if (task) {
      const b = task.task.bay, dBay = b ? Math.hypot(car.pos.x - b.x, car.pos.z - b.z) : Infinity;
      const atIt = s > task.s - 3 || dBay < 3.5, still = atIt && Math.abs(car.vF) < 0.15;
      task.stillT = still ? (task.stillT || 0) + dt : 0;
      if (still) task.stood = { pos: { x: car.pos.x, z: car.pos.z }, heading: car.heading };
      const secured = !car.drive || car.parkingBrake || task.stillT > 6;
      if (task.stillT > 1.4 && secured) this.judgeTask(task, car);
      else if (task.stood && dBay > (this.taskFault(task.task, task.stood) ? 9 : 6)) this.judgeTask(task, task.stood);
    }
    for (const pc of this.route.parkedCars || []) {
      const fx = Math.sin(car.heading), fz = Math.cos(car.heading), gx = Math.sin(pc.heading), gz = Math.cos(pc.heading);
      if (boxesMeet(car.pos.x, car.pos.z, fx, fz, car.model?.length || 4.1, 1.8, pc.x, pc.z, gx, gz, 4.6, 1.85)) this.fault('serious', 'Manoeuvres: control (touched a parked car)', 'parkedtouch', 4);
    }

    // ---- pulling up at the end ----
    const end = this.endEv;
    // A parallel park ends only with the car in the space (or right at it) and secured. Not when it
    // stops alongside the front car, nor part way back with the handbrake on to let someone pass:
    // either ended the lesson with a serious "not inside the space". Giving up is the "Stop and get
    // my report" button.
    let inSpaceArea = false;
    if (end.kind === 'parallel') {
      const sp = end.space, fx = Math.sin(sp.yaw), fz = Math.cos(sp.yaw), dx = car.pos.x - sp.x, dz = car.pos.z - sp.z;
      inSpaceArea = Math.abs(dx * fx + dz * fz) < sp.len / 2 + 0.6 && Math.abs(dx * fz - dz * fx) < 1.3;
    }
    const kentBays = this.kent && end.kind === 'baypark' ? (this.route.layout?.bays?.length ? this.route.layout.bays : (end.bay ? [end.bay] : [])) : null;
    const inLotArea = this.kent ? (parkPhase || !!this.route.layout?.inLot?.(car.pos.x, car.pos.z)) : parkPhase;
    const nearAnyBay = kentBays ? kentBays.some((b) => Math.hypot(car.pos.x - b.x, car.pos.z - b.z) < 2.2) : false;
    const atStopHazard = this.events.some((q) => (q.kind === 'lights' || q.kind === 'zebra' || q.kind === 'emerge' || q.kind === 'cross' || q.kind === 'rb') && (q.lineS ?? q.entryS ?? q.s) - s > -2 && (q.lineS ?? q.entryS ?? q.s) - s < 25);
    const nearEnd = end.kind === 'baypark' ? (this.kent ? (inLotArea && nearAnyBay) : (parkPhase && s > end.s - 25))
      : end.kind === 'parallel' ? inSpaceArea
      : ((end.said && s > end.s - 105 && !atStopHazard && (this.lat > -0.4 || s > end.s - 55)) || (s > end.s - 55 && !atStopHazard)) && this.dist < 10;
    if (nearEnd && (!this.estop || this.estop.state !== 'braking')) {
      this.stopT = mph < 0.8 ? this.stopT + dt : 0;
      // the learner gearbox: secure the car (handbrake on) before the lesson ends; 6 s and it ends anyway, with a fault
      const secured = !car.drive || car.parkingBrake || this.stopT > 6;
      if (car.drive && this.stopT > 0.35 && !car.parkingBrake && !this.def.mock) this.coachText = 'Good stop — apply handbrake (Space) to finish.';
      const needEndT = end.kind === 'baypark' || end.kind === 'parallel' ? 1.4 : (car.drive && car.parkingBrake ? 0.35 : 0.75);
      if (this.stopT > needEndT && secured) {
        if (car.drive && !car.parkingBrake) this.fault('minor', 'Control: parking brake (not applied at the end)');
        this.finish(end, car);
      }
    }
    if (this.kent) this.satnavUpdate(car);
    if (this.kent && this.def.generated && !parked) this.watchClock(car);
    this.coach?.tick(car, mph);
    if (this.stopHint && !this.coachText) this.coachText = this.stopHint;
    if (!this.def.mock && (this.def.id === 'moveoff' || this.def.id === 'wm-moveoff') && this.moved && this.movedS != null && s - this.movedS > 22 && !this.coachText) {
      const nextPull = this.events.find((e) => (e.kind === 'stop' || e.kind === 'pullup') && !e.done && !e.said && e.s > s + 20);
      if (nextPull) {
        if (/Move off|Handbrake on/i.test(this.text)) this.text = 'Keep to the left and hold a steady speed — listen for the next pull-up.';
        const distM = Math.max(10, Math.round((nextPull.s - s) / 10) * 10);
        this.coachText = `Keep left · next ${nextPull.angled ? 'angled start' : 'pull-up'} in ~${distM} m`;
      }
    }
    if (!this.def.mock && end?.kind === 'parallel' && !this.coachText && s > end.s - 35) {
      const sp = end.space, fx = Math.sin(sp.yaw), fz = Math.cos(sp.yaw), dx = car.pos.x - sp.x, dz = car.pos.z - sp.z;
      const along = dx * fx + dz * fz, lat = dx * fz - dz * fx;
      if (inSpaceArea) this.coachText = `Inside the space (${Math.round(Math.abs(lat) * 100)} cm off centre) — straighten up and apply handbrake (Space).`;
      else if (car.vF < -0.15 || car.gear === 'R') this.coachText = 'Reversing in slowly — watch both parked cars and the kerb.';
      else if (along > 1.0 && Math.abs(car.vF) < 0.4) this.coachText = 'Alongside front car — check all round (Q), select R, and reverse slowly into the bay.';
      else if (along > -1.0) this.coachText = 'Pull up alongside the front car, about a metre out, then stop.';
    }
    if (this.guide) {
      updateGuideRibbon(this.guide, { s: this.s, t: this.t, visible: !this.independent, alert: this.estop?.state === 'braking', dt });
    }
    for (const c of this.checks) if (c.st === 'now' && this.s > c.endS + 10) c.st = 'ok'; // carried out with nothing marked
    const hudTitle = this.independent ? 'Independent driving · follow the sat nav' : this.parkReps > 1 ? `${this.def.title} · spot ${this.parkRep}/${this.parkReps}` : this.def.title;
    // Live visual cues for lessons & coached mocks (silent in the real exam): semantic accent tone,
    // step progress, and live indicator prompt that turns green once you signal.
    let action = null, tone = 'info';
    if (!this.def.real) {
      if (!this.independent) {
        let wantSig = null;
        for (const e of this.events) {
          if (e.done) continue;
          const sig = signalFor(e, s);
          if (sig) { wantSig = sig; break; }
        }
        if (wantSig) action = { dir: wantSig, done: ctl.indicator === wantSig };
      }
      if (this.estop?.state === 'braking') tone = 'danger';
      else if (action?.done || (this.coachText && /good|clean|well done|inside the space|textbook|ready to drive/i.test(this.coachText))) tone = 'good';
      else if (action || this.meetWait || this.cyclistBy(car, 35, 0) || atStopHazard) tone = 'caution';
    }
    const progress = !this.def.real && this.checks.length
      ? { done: this.checks.filter((c) => c.st === 'ok').length, total: this.checks.length }
      : null;
    this.hooks.hud({ text: this.text, coach: this.coachText, faults: this.counts(), mock: !!this.def.mock, real: !!this.def.real, checks: this.checks.slice(-5), title: hudTitle, tone, progress, action });
  }
  /**
   * The examiner keeps an eye on the clock. A route is planned to about a quarter of an hour, but what
   * it takes on the day moves a minute or more either way with the lights and the queues, and nothing
   * else can pull a slow drive back or fill out a quick one. So, once, with the car on the route and
   * no pull-up or manoeuvre under way or about to be asked for:
   * - running late (what is left would end the test after LATE minutes), it is brought back by a
   *   shorter way: the stretches still to come are dropped and the route goes straight to where it
   *   ends, when that saves half a minute or more and still ends the test after EARLY, on a stretch
   *   with nothing just said and nothing about to be. An ordinary pull-up not yet done is asked for
   *   on the short way, which has to have a place for it (the angled start and the pull up on the
   *   right have to be done first);
   * - running early (it would end before SOON), it is taken a longer way round: one more estate
   *   junction to go round before the route carries on (test-routes.js longerWay), and only with every
   *   pull-up and the manoeuvre done, to end as near MID
   *   as the streets allow, no sooner than EARLY and a bit and no later than ROOM. Only in the last
   *   LAST minutes, and the more of them are left the earlier it has to be running: the stretch added comes
   *   on top of whatever the test would have taken, so the clock has to be right about that first.
   *   Over the gate's 78 tests it is out by up to 2.4 min with eight or more to go, by 1.1 at most
   *   (19 times in 20) with four or five, and by 0.35 with two or three. So under SOON counts as
   *   early inside the last two minutes, and 0.3 min less for each minute more than that; and MID is
   *   under the middle of 13-17, so that a test the clock had a minute short still ends in time.
   */
  watchClock(car) {
    const g = this.def.generated;
    // (once corrected it is left alone; a clock hook, which lesson-check --clock has, goes on being told)
    if ((this.cut && !this.hooks.clock) || !this.moved || this.t < (this.clockT ?? 240)) return;
    this.clockT = this.t + 3;
    const whole = !!g.wholeCity;
    const s = this.s, K = g.timeK || 1, LATE = whole ? 41.8 : 16.4, EARLY = whole ? 27 : 14, SOON = 14, MID = 14.7, ROOM = 15.5, LAST = 5;
    if (this.dist > 6 || this.estop?.state === 'braking') return;
    // The pull-ups and the manoeuvre still to come. One under way, or about to be asked for: not now.
    // An ordinary pull-up further on does not stop a late test being brought back -- it is asked for
    // on the short way instead (below) -- where waiting for the last of them left nothing to drop: a
    // second pull-up nine tenths of the way round, reached two minutes behind, and the test ran to
    // 17.3 (Stoke seed 2).
    const todo = this.events.filter((e) => (e.kind === 'stop' || e.kind === 'pullright') && endOf(e) > s);
    if (todo.some((e) => e.s < s + 150)) return;
    const left = estimateMinutes(this.route, s) * K, end = this.t / 60 + left;
    this.hooks.clock?.({ t: this.t, s, end });
    if (this.cut) return;
    if (!whole && end < SOON) { if (!todo.length && left <= LAST && end < SOON - 0.3 * Math.max(0, left - 2)) this.goLonger(car, s, K, end, [EARLY + 0.2 - end, MID - end, ROOM - end]); return; }
    // Whole-city mocks only trim optional loops in the destination town (last ~15 min), never the link crossing.
    if (whole && left > 15) return;
    // (with more than five minutes to go the clock is less sure of the end, so it has to say later still)
    if (end <= LATE + (todo.length ? 0.15 * Math.max(0, left - 5) : 0) || !(this.spec.vias || []).some((v, i) => this.viaS[i] > s + 10)) return;
    // Only an ordinary pull-up is moved. The angled start's parked car is already standing where it
    // was planned; and the pull up on the right was planned on a quiet street, which the way back
    // seldom has: moved to a busier road on a Guildford test it took six minutes over 600 m, and the
    // test brought back to end at 16.3 took 22.
    if (todo.some((e) => e.angled || e.kind === 'pullright')) return;
    if (todo.some((e) => e === this.events.find((q) => q.kind === 'stop'))) return; // (nor before the first pull-up, where the independent driving is briefed)
    const keep = { stops: todo.length, pullRight: false };
    if (this.events.some((e) => (e.exitS ?? e.s) > s - 20 && (e.entryS ?? e.s) < s + 90)) return;
    this.clockT = this.t + 12; // it is late; trying the short way costs a route search, so not every look
    let r = null;
    // (from where the car is, facing the way it faces: the short way may not begin by turning round)
    try { r = buildKentRoute(this.world.net, { ...this.spec, start: { x: car.pos.x, z: car.pos.z, fx: Math.sin(car.heading), fz: Math.cos(car.heading) }, vias: [], stops: keep.stops, angled: false, pullRight: keep.pullRight }, { rnd: seeded((this.def.seed ?? 1) + 7) }); } catch { r = null; }
    if (!r || r.pts.length < 4) return;
    // every one of them has to have a place on the short way: a test keeps its manoeuvre and its pull-ups
    if (r.events.filter((e) => e.kind === 'stop').length !== keep.stops || r.events.some((e) => e.kind === 'pullright') !== keep.pullRight) return;
    // (the car is already moving where the short way starts, as it is in `left`: counted as a route
    // from rest it came out 0.19 min long, and a test brought back to "14" ended at 13.7 and 13.8)
    const short = estimateMinutes(r, 0, true) * K;
    if (left - short < 0.5 || this.t / 60 + short < EARLY) return;
    // and it has to begin along the line the car is on: the same lane for its first 30 m. A route from
    // "the road nearest here" can be the other carriageway, or the road across the junction the car is
    // standing in, and the car then swings for a line two metres to one side of it (Coventry seed 4
    // went over the kerb doing it). Not now, then: the next look may be from a better place.
    if (!sameLine(this.route.pts, s, r)) return;
    this.cut = { t: this.t, s, saved: +(left - short).toFixed(1), end: +(this.t / 60 + short).toFixed(1) };
    this.reroute(car, true, keep);
  }
  /**
   * Running early (watchClock): look for the longer way and take it. It begins at a point 80 m or
   * more ahead of the car, one with nothing going on at it, so the road up to there is left exactly as
   * it is and the first new direction comes with the usual notice.
   */
  goLonger(car, s, K, end, add) {
    const route = this.route, pts = route.pts, g = this.def.generated;
    const box = (this.world.areas || this.world.net.data?.areas || []).find((a) => a.id === this.def.centre)?.box || null;
    for (let at = s + 80, looks = 0; at < s + 320 && at < route.length - 150 && looks < 3; at += 15) {
      const p = pts[idxAtS(pts, at)];
      if (p.rb || p.man || p.park || this.events.some((e) => Math.max(endOf(e), e.exitS ?? 0, e.endS ?? 0) > at - 8 && Math.min(e.s, e.lineS ?? e.s, e.entryS ?? e.s) < at + 30)) continue;
      looks++;
      this.clockT = this.t + 12; // a search is a dozen route builds, so not every look
      const vias = (this.spec.vias || []).filter((v, i) => this.viaS[i] > at + 10);
      const w = longerWay(this.world.net, route, this.spec, { at, vias, add, timeK: K, box, seed: this.def.seed ?? 1, keepLast: Math.min(g.lastVias || 0, vias.length) });
      if (w.why === 'line') { at += 30; continue; } // no route from there keeps to this line: a little further on may
      if (!w.r) return;
      this.cut = { t: this.t, s, added: +w.added.toFixed(1), end: +(end + w.added).toFixed(1), longer: true };
      this.spliceRoute(car, w);
      return;
    }
  }
  /**
   * The route as far as `at`, a point ahead of the car, and from there the route r (the longer way).
   * What is before `at` stays as it is -- the path, and its events with all that has been said and
   * marked at them -- so nothing the car is in the middle of is disturbed.
   */
  spliceRoute(car, { at, r, vias }) {
    const old = this.route, iAt = idxAtS(old.pts, at), grew = r.length - (old.length - at);
    // the new path eases out of the old one over its first 30 m (it is within a metre of it there)
    for (const p of r.pts) {
      if (p.s > 30) break;
      const i = Math.min(old.pts.length - 2, idxAtS(old.pts, at + p.s)), a = old.pts[i], b = old.pts[i + 1];
      const f = Math.max(0, Math.min(1, (at + p.s - a.s) / (b.s - a.s || 1))), u = p.s / 30, k = u * u * (3 - 2 * u);
      const qx = a.x + (b.x - a.x) * f, qz = a.z + (b.z - a.z) * f;
      p.x = qx + (p.x - qx) * k; p.z = qz + (p.z - qz) * k;
    }
    for (const p of r.pts) p.s += at;
    for (const e of r.events) for (const k of S_KEYS) if (e[k] != null) e[k] += at;
    r.length += at;
    this.viaS = viaPositions(r); // on the new part only: a via beside a road already driven is still to come
    this.spec = { ...this.spec, vias };
    // Following the signs for somewhere when the longer way turns off: that is not the way the signs
    // lead, so the independent driving ends here. By sat nav it simply carries on round the longer way,
    // and ends as far from the end of the test as it was going to.
    const signsEnd = this.independent && this.indepMode === 'signs' && this.indep[1] > at;
    const bySatNav = this.independent && this.indepMode !== 'signs' && this.indep[1] > at; // still by sat nav where the new way begins
    if (signsEnd) { this.indep = [this.s, this.s]; this.indepEnded = true; }
    else if (this.indep) this.indep = this.indep.map((v) => (v > at ? v + grew : v));
    // an emergency stop still to come stays where it was if the new way passes the place, with nothing
    // new going on there; otherwise it is dropped, as it is when the car leaves the route
    const es = this.estop;
    if (es?.state === 'armed' && es.s > at) {
      const j = idxAtS(old.pts, es.s), q = old.pts[j], q2 = old.pts[Math.min(old.pts.length - 1, j + 2)];
      const hit = r.pts.find((p, i) => i + 2 < r.pts.length && (p.x - q.x) ** 2 + (p.z - q.z) ** 2 < 2.25 && (r.pts[i + 2].x - p.x) * (q2.x - q.x) + (r.pts[i + 2].z - p.z) * (q2.z - q.z) > 0);
      const busy = (x) => r.events.some((e) => Math.abs((e.entryS ?? e.s) - x) < 50);
      if (hit && !busy(hit.s) && !busy(hit.s + 40)) es.s = hit.s; else this.estop = null;
    }
    const keep = this.events.filter((e) => e.s < at), fresh = r.events.map((e) => ({ ...e, text: dt1Text(e, !!this.def.mock) }));
    let prevEnd = keep.reduce((m, e) => (MANOEUVRES.includes(e.kind) ? Math.max(m, endOf(e)) : m), 0);
    let prevRef = keep.reduce((m, e) => (MANOEUVRES.includes(e.kind) ? Math.max(m, e.exitS ?? e.s) : m), 5);
    for (const e of fresh) { e.prevEnd = prevEnd; e.prevRef = prevRef; if (MANOEUVRES.includes(e.kind)) { prevEnd = endOf(e); prevRef = e.exitS ?? e.s; } }
    this.route = { ...r, pts: [...old.pts.slice(0, iAt + 1), ...r.pts.slice(1)], events: [...old.events.filter((e) => e.s < at), ...r.events], layout: old.layout };
    this.events = [...keep, ...fresh];
    this.endEv = fresh.find((e) => e.kind === 'pullup' || e.kind === 'baypark' || e.kind === 'parallel') || this.endEv;
    this.track(car);
    if (this.guide) { this.world.scene.remove(this.guide); this.guide.geometry.dispose(); this.guide.material?.dispose?.(); this.guide = guideLine(this.route.pts, this.world.heightAt, this.events); this.world.scene.add(this.guide); }
    this.satnav = { next: null, called: {} };
    // Said now when nothing on the screen is a direction to lose (the sat nav card gives those during
    // independent driving). When the examiner is directing, it goes with the next direction instead:
    // said on its own it would take the place of one already given for a junction just ahead.
    const why = "We're a little ahead of time, so ";
    if (signsEnd) this.say(`Thank you, that's the end of the independent driving. ${why}I'll direct you a slightly longer way round. Follow the road ahead unless I ask you to turn.`);
    else if (bySatNav) this.say(`${why}the sat nav will take us a slightly longer way round.`);
    else { const e = fresh.find((q) => q.text && q.kind !== 'pullup' && q.kind !== 'baypark' && q.kind !== 'parallel'); if (e) e.text = `${why}I'll take you a slightly longer way round. ${e.text}`; }
  }

  // ---------- the learner gearbox: drills, control faults, coaching ----------
  /** move the drill queue on; a drill the driver skips by driving off is dropped */
  drills(dt, car, mph) {
    const step = this.drillQ[0];
    if (!step) return;
    if (!step.shown) {
      if (step.k === 'reverse') {
        const behind = this.carBehind(car, 9);
        if (behind) {
          this.stopHint = behind === 'parked'
            ? 'Parked car behind you — ease forward a little for clear space, then reverse.'
            : 'Car behind you — hold the brake and wait for it to clear behind.';
          if (!step.waitSaid) {
            this.say(behind === 'parked'
              ? "There's a parked car right behind us. Ease forward a few metres into clear space first."
              : "Hold on — there's a car right behind us. Wait on the brake until it clears, then we'll reverse.");
            step.waitSaid = true;
          }
          return;
        }
      }
      step.shown = true;
      this.drillS = this.s;
      this.creepT = 0;
      this.say(step.text);
      if (step.label) step.chk = this.check(step.label, Infinity);
    }
    if (step.k === 'reverse' && this.carBehind(car, 7)) {
      this.stopHint = 'Car behind — hold the brake until it is clear behind.';
    }
    if (step.k === 'creep' && mph > 1.5 && mph < 5.5 && car.drive.throttle < 0.05) this.creepT += dt;
    // (a drill's item has no place along the road to end at, so it is closed here, when the drill is
    // over, whatever became of it: one crossed for a fault used to stay open for the rest of the lesson
    // and take every later fault, while the instructions those belonged to were ticked)
    if (!['creep', 'reverse', 'select2'].includes(step.k) && mph > 4) {
      if (step.chk && step.chk.st === 'now') step.chk.st = 'cut';
      if (step.chk) step.chk.endS = this.s - 11;
      this.drillQ.length = 0;
      this.say("OK, we'll leave that one for now.");
      return;
    }
    if (step.done(this, car)) {
      if (step.chk && step.chk.st === 'now') step.chk.st = 'ok';
      if (step.chk) step.chk.endS = this.s - 11;
      this.drillQ.shift();
      if (this.tasks) this.tasks[step.k] = true;
      if (!this.drillQ.length) this.say(this.moved ? 'Good. Carry on along the road.' : "Good. Move off when you're ready: mirrors, signal, and away.");
    }
  }
  /** someone close by on the road: a stall here holds them up or puts them at risk */
  trafficNear(car, r) { return (this.world.traffic?.cars || []).some((c) => Math.hypot(c.x - car.pos.x, c.z - car.pos.z) < r); }
  /** any live traffic car (or parked car) directly behind us within `range` m in our lane */
  carBehind(car, range = 9) {
    const fx = Math.sin(car.heading), fz = Math.cos(car.heading);
    const hl = (car.model?.length || 4.1) / 2;
    const myDeck = this.world.net?.deckNear && this.world.heightAt ? (car.pos.y - this.world.heightAt(car.pos.x, car.pos.z, null)) : 0;
    const hit = (x, z, len = 4.6, deck = 0) => {
      if (Math.abs(deck - myDeck) > 2.5) return false;
      const dx = x - car.pos.x, dz = z - car.pos.z;
      const al = dx * fx + dz * fz, lat = Math.abs(dx * fz - dz * fx);
      return lat < 2.4 && al < -(hl + len / 2 - 0.5) && al > -(hl + len / 2 + range);
    };
    if ((this.world.traffic?.cars || []).some((c) => hit(c.x, c.z, c.L || 4.6, c.deck || 0))) return 'traffic';
    if (this.world.net?.parked) {
      for (const c of this.world.net.parked.near(car.pos.x, car.pos.z, hl + range + 5)) {
        if (hit(c.x, c.z, c.len || 4.6, 0)) return 'parked';
      }
    }
    return null;
  }
  /**
   * DVSA control faults for the gearbox (DT1 annex 6: coasting is "running on in neutral or with the
   * clutch depressed"; wrong gear; the parking brake), and the coach's tips in lessons (not tests).
   */
  controlFaults(dt, car, mph, nearJ) {
    const d = car.drive, f = d.flags, manual = d.kind === 'manual', mock = !!this.def.mock;
    this.trans = d.kind;
    const C = this.ctl || (this.ctl = { stalls: d.stalls, grinds: d.grinds, n: 0, keyOff: d.keyOff, gear: d.gear, said: {} });
    const coachSay = (key, text, every = 14) => { if (mock) return; if ((C.said[key] ?? -99) + every < this.t) { C.said[key] = this.t; this.hooks.say(text); } };
    let tip = '';
    // stalling: a driving fault; serious if it leaves you stuck in a junction with traffic about, or keeps happening
    if (d.stalls !== C.stalls) {
      C.stalls = d.stalls;
      if (this.drillQ.length) { if (this.drillQ[0].k !== 'stall' && this.drillQ[0].k !== 'recover') this.drillQ.unshift({ k: 'recover', ...DRILLS.recover }); }
      else {
        C.n++;
        const moveOff = !this.moved || this.t - (this.movedT ?? -99) < 5, blocking = nearJ && this.trafficNear(car, 40);
        const cat = moveOff ? 'Move off: control (stalled)' : blocking ? 'Control: clutch (stalled in a junction)' : 'Control: clutch (stalled)';
        this.fault(blocking || C.n >= 3 ? 'serious' : 'minor', cat);
        coachSay('stall', "You've stalled. Clutch down, neutral, then I to restart. A bit more gas and a slower clutch next time.", 4);
      }
    }
    if (d.grinds !== C.grinds) { C.grinds = d.grinds; this.fault('minor', 'Control: gears (changed gear without the clutch)', 'grind', 10); }
    if (manual) {
      // riding the clutch: held part way down while driving along
      if (this.held('ride', d.pedal > 0.12 && d.pedal < 0.88 && mph > 3, dt, 3)) this.fault('minor', 'Control: clutch (riding the clutch)', 'ride', 20);
      if (this.held('coastC', d.pedal > 0.6 && d.gear !== 'N' && mph > 10, dt, 3)) { this.fault('minor', 'Control: clutch (coasting with the clutch down)', 'coastC', 15); coachSay('coast', "Don't coast with the clutch down: find a gear and let the clutch up."); }
      if (this.held('lab', f.labouring, dt, 2)) this.fault('minor', 'Control: gears (wrong gear, engine labouring)', 'lab', 15);
      if (this.held('rev', f.overRev && d.engaged > 0.9 && d.gear !== 'N' && mph > 3, dt, 1.5)) this.fault('minor', 'Control: gears (wrong gear, over-revving)', 'rev', 15);
      const g = typeof d.gear === 'number' ? d.gear : null, best = gearFor(car.vF, g ?? 1);
      if (f.labouring && this.timers.lab > 0.7) { tip = `Engine labouring: change down to ${ORD_GEAR[best]}.`; coachSay('lab', `Change down to ${ORD_GEAR[best]}.`, 8); }
      else if (this.timers.rev > 0.5) { tip = `Too many revs: change up to ${ORD_GEAR[best]}.`; coachSay('rev', `Change up to ${ORD_GEAR[best]}.`, 8); }
      else if (this.def.tasks && g && best > g && d.rpm > 3300 && d.throttle > 0.3) tip = `Change up to ${ORD_GEAR[best]}.`;
      // the gears lesson's tasks
      if (this.tasks) {
        if (g >= 4) this.tasks.up4 = true;
        if (typeof C.gear === 'number' && g && g < C.gear) {
          if (C.gear - g >= 2) this.tasks.block = true;
          if (this.events.some((e) => ['rb', 'emerge', 'turn', 'mini', 'cross'].includes(e.kind) && (e.lineS ?? e.entryS ?? e.s) - this.s < 90 && (e.lineS ?? e.entryS ?? e.s) - this.s > -5)) this.tasks.down = true;
        }
      }
    }
    if (d.gear !== C.gear) C.gear = d.gear;
    if (this.held('coastN', d.gear === 'N' && mph > 10, dt, 3)) this.fault('minor', 'Control: gears (coasting in neutral)', 'coastN', 15);
    // the parking brake: moving with it on; secured at pull-ups and before switching off
    if (d.parkingBrake && mph > 1) { this.fault('minor', 'Control: parking brake (moving with it on)', 'pbmove', 30); tip = 'Handbrake still on! Press Space.'; }
    if (this.pulledUp) {
      if (mph < 0.8 && d.parkingBrake) {
        const wasSecured = this.pulledUp.secured;
        this.pulledUp.secured = true;
        if (!wasSecured && !mock && this.pulledUp.promptMove && !this.drillQ.length) {
          this.pulledUp.promptMove = false;
          this.say(this.pulledUp.angled
            ? "Handbrake on — good. Move off when you're ready: check mirrors and over your right shoulder for the parked car, signal right, release the handbrake, and steer out smoothly."
            : "Handbrake on — good. Move off when you're ready: mirrors (Q), signal right (X), release the handbrake (Space), and pull away smoothly.");
        }
      }
      if (mph > 2) { if (!this.pulledUp.secured) this.fault('minor', 'Control: parking brake (not applied when you pulled up)'); this.pulledUp = null; }
    }
    if (d.keyOff && !C.keyOff && !d.parkingBrake) this.fault('minor', 'Control: parking brake (not applied before switching off)');
    C.keyOff = d.keyOff;
    if (d.kind === 'auto' && d.gear === 'D' && car.vF < -0.9) this.fault('minor', 'Control: rolled back', 'rollback', 10);
    // the coach's line (lessons only): what to do next with the controls
    if (!mock) {
      if (!d.engineOn) tip = d.stalled ? 'Stalled: clutch down (C/Shift), neutral (N), handbrake on (Space), then I to restart.' : manual ? 'Engine off: clutch down (C/Shift), neutral (N), then I.' : 'Engine off: foot on the brake (↓/B), P or N, then I.';
      else if (this.pulledUp && !this.pulledUp.secured && mph < 0.8 && !this.drillQ.length) tip = '○ Apply handbrake (Space) to secure the car';
      else if (!this.moved && mph < 1.5 && !this.drillQ.length) {
        const gearOk = manual ? d.gear === 1 : d.gear === 'D';
        const mirOk = this.mirror.some((m) => this.t - m.t < 10);
        const sigOk = this.afterStop || this.ctlIn?.indicator === 'right' || this.sig.some((x) => x.dir === 'right' && this.t - x.t < 10);
        const pbOk = !d.parkingBrake;
        const parts = [
          `${gearOk ? '✓' : '○'} ${manual ? '1st gear (C+1)' : 'Drive (D)'}`,
          `${mirOk ? '✓' : '○'} Mirrors (Q)`,
          ...(!this.afterStop ? [`${sigOk ? '✓' : '○'} Signal right (X)`] : []),
          `${pbOk ? '✓' : '○'} Handbrake off (Space)`,
        ];
        if (gearOk && mirOk && sigOk && pbOk) parts.push(manual ? '→ Gas (↑/A) & lift clutch' : '→ Ease off brake / Gas (↑/A)');
        tip = parts.join('   ');
      }
      else if (f.coasting && mph > 8) tip = manual ? 'Coasting: get it in gear and the clutch up.' : 'Coasting in N: select D.';
    }
    this.coachText = tip;
  }

  people() {
    if (this.kent) return (this.world.traffic?.peds || []).map((p) => ({ x: p.x, z: p.z, y: p.mesh ? p.mesh.position.y : (this.world.heightAt ? this.world.heightAt(p.x, p.z, null) : 0), kind: p.inRoad ? 'in the road' : 'pavement', inRoad: p.inRoad }));
    const list = [];
    for (const c of this.world.crossers || []) list.push({ x: c.mesh.position.x, z: c.mesh.position.z, kind: c.state });
    for (const p of this.world.traffic?.peds || []) list.push({ x: p.x, z: p.z, kind: 'pavement' });
    return list;
  }

  /**
   * A car coming up behind in our lane that will be on us in under two seconds (within 25 m, at
   * 7 mph or more): moving off now is pulling out in front of it. The autopilot waits for anything
   * moving within 45 m or six seconds behind, so it is never marked.
   */
  comingUpBehind(car) {
    const fx = Math.sin(car.heading), fz = Math.cos(car.heading);
    return (this.world.traffic?.cars || []).some((c) => {
      const dx = c.x - car.pos.x, dz = c.z - car.pos.z, al = dx * fx + dz * fz, lat = dx * fz - dz * fx;
      return c.v > 3 && !c.blockedByMe && c.fx * fx + c.fz * fz > 0.7 && al < -3 && al > -25 && Math.abs(lat) < 3 && (-al - 4) / c.v < 2; // (not one already slowing to stop behind us)
    });
  }

  /** a slower vehicle ahead in lane 1 (a reason to be in lane 2) */
  slowAhead(car) {
    const fx = Math.sin(car.heading), fz = Math.cos(car.heading);
    return (this.world.traffic?.cars || []).some((c) => {
      const dx = c.x - car.pos.x, dz = c.z - car.pos.z, along = dx * fx + dz * fz, lat = dx * fz - dz * fx;
      return along > 0 && along < 160 && Math.abs(lat - LW) < 2.2;
    });
  }

  /**
   * Cars parked on our side within `range` m ahead, where the route moves out round them: null, or
   * { startS, dStart, dEnd, coming }. `coming` is anyone coming the other way who is in the run or
   * will reach it before we are through (our time to clear it against its time to reach the far
   * end). Moving cars only: one standing in its own lane beside the run is no reason to wait.
   */
  parkedAhead(car, range = PARK_LOOK) {
    const pts = this.route.pts, s = this.s;
    if (!pts[this.idx] || pts[this.idx].parked) return null;
    let j = this.idx + 1;
    while (j < pts.length && pts[j].s - s < range && !pts[j].parked) j++;
    if (!(j < pts.length && pts[j].parked && pts[j].s - s < range)) return null;
    let k = j;
    while (k < pts.length && pts[k].parked) k++;
    const dStart = pts[j].s - s, dEnd = pts[Math.min(k, pts.length - 1)].s - s;
    const fx = Math.sin(car.heading), fz = Math.cos(car.heading);
    const mine = (dEnd + 8) / Math.max(car.vF, 4) + 1.5;
    const coming = (this.world.traffic?.cars || []).some((c) => {
      if (c.fx * fx + c.fz * fz > -0.5) return false;
      const dx = c.x - car.pos.x, dz = c.z - car.pos.z, al = dx * fx + dz * fz, lat = Math.abs(dx * fz - dz * fx);
      return c.v > 0.5 && lat < 4.5 && al > dStart - 6 && (al < dEnd + 8 ? c.v >= 2 : (al - dEnd) / c.v < mine); // (slower than 2 m/s beside the run is a queue shuffling forward: passed like one standing, as the traffic does)
    });
    return { startS: pts[j].s, dStart, dEnd, coming };
  }

  /**
   * Meeting traffic at cars parked on our side: the side with the obstruction gives way (Highway
   * Code 155). The instructor says so as a run comes up; driving into one with a car coming the
   * other way is a fault, if there was room to stop when it came into the reckoning (the room the
   * autopilot brakes in, and two metres: it looks as far ahead as this does, so it is never marked).
   * Waiting for the car is not hesitation.
   */
  meeting(dt, car, mph) {
    const here = this.route.pts[this.idx];
    if (!here || this.dist > 6) { this.meetT = 0; this.meetWait = false; return; }
    if (here.parked) {
      if (!this.inRun && this.meetT > 1 && this.meetRoom && mph > 3) this.fault('minor', 'Judgement: meeting (oncoming traffic at parked cars)', 'meet', 20);
      this.inRun = true; this.meetT = 0; this.meetWait = false;
      return;
    }
    this.inRun = false;
    const near = this.parkedAhead(car);
    if (near?.coming && !this.meetT) this.meetRoom = near.dStart - car.model.length / 2 - 1.5 >= car.vF * car.vF / (2 * BRAKE) + 2;
    this.meetT = near?.coming ? (this.meetT || 0) + dt : 0;
    this.meetWait = !!near?.coming;
    if (!this.coach || !this.moved) return;
    const far = this.parkedAhead(car, 45);
    if (!far || this.meetSaidS === far.startS) return;
    const first = this.meetSaidS == null;
    if (!first && (!far.coming || this.t - this.meetSaidT < 30)) return; // after the first: only with someone coming, and not at every run
    this.meetSaidS = far.startS; this.meetSaidT = this.t;
    this.coach.speak(this.coach.hints ? (far.coming ? 'Hint: parked cars on our side and a car coming: hold back and let it through.' : 'Hint: parked cars on our side: mirrors, then move out round them, a door\'s width clear.')
      : far.coming ? 'Parked cars on our side, and a car coming: hold back and let it through, then mirrors and move out round them.'
        : first ? 'Parked cars ahead on our side. Mirrors, then move out early and leave a door\'s width. If anyone is coming the other way, hold back and let them through first: the obstruction is on our side.' : '');
  }

  /** a cyclist going our way that we are close behind, beside, or not yet back in from passing: the nearest, or null */
  cyclistBy(car, ahead = 28, behind = 16) {
    const fx = Math.sin(car.heading), fz = Math.cos(car.heading), deck = this.world.traffic?.me?.deck || 0;
    let best = null, bd = Infinity;
    for (const c of this.world.traffic?.cars || []) {
      if (!c.bike || c.fx * fx + c.fz * fz < 0.7 || Math.abs((c.deck || 0) - deck) > 2.5) continue;
      const dx = c.x - car.pos.x, dz = c.z - car.pos.z, al = dx * fx + dz * fz;
      if (al < ahead && al > -behind && Math.abs(dx * fz - dz * fx) < 5 && Math.abs(al) < bd) { bd = Math.abs(al); best = c; }
    }
    return best;
  }
  /**
   * Passing cyclists (Highway Code 163): at least a metre and a half at up to 30 mph. Measured body to
   * body all the way past, and marked once, on the closest it got: under 1.1 m is a driving fault (the
   * autopilot leaves 1.5), under 0.6 serious. In a lesson or a practice mock the instructor says how as
   * the first one comes up, but never over a direction still to be driven.
   */
  cyclists(car, mph) {
    const c = this.cyclistBy(car, 45), fx = Math.sin(car.heading), fz = Math.cos(car.heading);
    // the pass is over once they are behind, or once the next of a close pair is the nearer: marked either way
    const mark = () => {
      const p = this.passing;
      this.passing = null;
      (this.cyclistsPassed ||= []).push({ s: Math.round(this.s), gap: +p.gap.toFixed(2), mph: Math.round(p.mph) });
      if (p.gap < 0.6) this.fault('serious', 'Clearance: passing a cyclist much too close', 'cyclist', 6);
      else if (p.gap < 1.1) this.fault('minor', 'Clearance: passing a cyclist too close', 'cyclist', 6);
    };
    if (this.passing && this.passing.id !== c?.id) {
      const old = this.world.traffic.cars.find((q) => q.id === this.passing.id);
      if (old && (old.x - car.pos.x) * fx + (old.z - car.pos.z) * fz < 0) mark(); else this.passing = null;
    }
    if (!c) return;
    const dx = c.x - car.pos.x, dz = c.z - car.pos.z;
    const al = dx * fx + dz * fz, lat = dx * fz - dz * fx, reach = (car.model.length + c.L) / 2;
    if (Math.abs(al) < reach && mph > 3 && car.vF > c.v) {
      const p = this.passing || (this.passing = { id: c.id, gap: Infinity, mph: 0 });
      p.gap = Math.min(p.gap, Math.abs(lat) - (car.model.width + c.W) / 2); p.mph = Math.max(p.mph, mph);
    } else if (this.passing && al < -reach) mark();
    if (!this.coach || !this.moved || al < 12 || Math.abs(lat) > 3.5 || car.vF < c.v || this.t - (this.cyclistSaidT ?? -Infinity) < 150) return;
    if (this.events.some((q) => q.said && DIRECTIONS.includes(q.kind) && this.s < doneAt(q) + 3)) return;
    this.cyclistSaidT = this.t;
    this.coach.speak(this.coach.hints ? 'Hint: cyclist ahead: hold back, then pass with at least a metre and a half when it is clear.'
      : 'There is a cyclist ahead. Hold back behind them. When nothing is coming and there is no junction close, check your mirrors and move well out: at least a metre and a half, as much room as you would give a car.');
  }

  rbConflict(car, range = 18, name = null) {
    // Whitmore names its rings; Kent passes the ring id and each record carries its own sense
    const rb = this.world.rbs.find((r) => r.name === name) || this.world.rb;
    if (!rb) return false;
    const sense = rb.sense ?? this.world.rbSenseSign;
    const th = Math.atan2(car.pos.z - rb.z, car.pos.x - rb.x);
    for (const c of this.world.traffic?.cars || []) {
      if (c.v < 1.5 || c.lane?.rb !== rb.name) continue;
      const ph = Math.atan2(c.z - rb.z, c.x - rb.x);
      let d = (th - ph) * sense;
      d = ((d % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
      if (d * rb.lane < range) return true;
    }
    return false;
  }

  // ---------- Kent ----------
  /** the lane the car is in on a multi-lane carriageway: the path's lane plus whole lanes sideways */
  carLane(here) {
    const n = Math.max(1, here.road?.lanes || 1);
    return Math.max(1, Math.min(n, (here.lane || 1) - Math.round(this.lat / this.laneW(here))));
  }
  /** how far the car's centre is inside the nearside edge of way w, measured from the car itself */
  edgeGap(car, here, w) {
    const net = this.world.net, sw = net.sAlong(w, car.pos.x, car.pos.z), c = net.pointAt(w, sw), d = net.dirAt(w, sw);
    return w.halfW - ((car.pos.x - c[0]) * d[1] - (car.pos.z - c[1]) * d[0]) * ((here.dir ?? 1) < 0 ? -1 : 1);
  }
  /** true when the car's nearside edge lies across an intersecting road's mouth (open tarmac, no kerb) */
  inSideRoadMouth(car, w) {
    const net = this.world.net;
    if (!net?.grid) return false;
    const fx = Math.sin(car.heading), fz = Math.cos(car.heading), hw = (car.model?.width || 1.9) / 2;
    const lx = car.pos.x + fz * hw, lz = car.pos.z - fx * hw;
    const myDeck = this.world.heightAt ? (car.pos.y - this.world.heightAt(car.pos.x, car.pos.z, null)) : 0;
    for (const { way: o, i } of net.grid.near(lx, lz, 14)) {
      if (o === w || o.id === w.id || o.cls === 'service') continue;
      const a = o.pts[i], b = o.pts[i + 1], dx = b[0] - a[0], dz = b[1] - a[1], L2 = dx * dx + dz * dz || 1;
      const t = Math.max(0, Math.min(1, ((lx - a[0]) * dx + (lz - a[1]) * dz) / L2));
      const d = Math.hypot(lx - a[0] - dx * t, lz - a[1] - dz * t);
      if (d >= o.halfW + 1.0) continue;
      const oDeck = o.hasDeck ? net.deckAt(o, o.cum[i] + Math.sqrt(L2) * t) : 0;
      if (Math.abs(oDeck - myDeck) > 2.5) continue;
      return true;
    }
    return false;
  }
  laneW(here) {
    const w = this.world.net.ways.get(here.way);
    return !w ? LW : w.oneway ? w.width / Math.max(1, w.lanesF) : w.halfW / Math.max(1, (here.dir ?? 1) < 0 ? w.lanesB : w.lanesF);
  }
  /** Kent events: lights by signal group, zebras by who is there, roundabout lanes, slip roads, stops */
  kentEvent(e, car, s, mph, dt, crossed, signalled, mirrors) {
    const net = this.world.net, here = this.route.pts[this.idx];
    if (e.kind === 'lights' && !e.done && crossed(e.lineS - FRONT + 0.7)) { // front clearly past the painted stop line (avoids false faults when stopping right on the paint)
      e.done = true;
      // Judge against the approach road's heading (the signal head you face), not car.heading, so turning left/right on green never reads the cross street's red phase
      const yaw = this.route?.pts?.length > 2 ? headingAtS(this, Math.max(0, (e.lineS ?? e.s) - 4)) : car.heading;
      const st = this.world.signals.stateFor(e.group, yaw);
      const almostGreen = st === 'redamber' && this.world.signals.nearGreen?.(e.group, yaw, 0.5);
      if (st === 'red' || (st === 'redamber' && !almostGreen)) this.fault('serious', 'Response to signals: traffic lights');
    }
    if (e.kind === 'zebra' && !e.done) {
      // someone on it, or waiting, while there was still room to stop: give way (people who step out
      // at the last moment are not the driver's fault)
      // (room to stop allows a second to see them and get on the brake, as a driver needs: reckoned from
      // the braking distance alone, someone who stepped up to the kerb 4 m ahead of a car doing a careful
      // 10 mph "could have been stopped for", and stopping as fast as the car can still crossed the line)
      const busy = this.world.trafficSystem.crossingBusy(e.key), room = e.lineS - FRONT - s - (mph / MPH) * 1 - (mph / MPH) ** 2 / 8;
      e.couldStop = busy && (e.couldStop || room > 1);
      if (crossed(e.lineS - FRONT)) { e.done = true; if (busy && e.couldStop) this.fault('serious', 'Pedestrian crossings'); }
    }
    if (e.kind === 'rb') {
      const rb = net.roundabouts.get(e.rb);
      // approach lane, over the last 25 m before the give-way line (where there is more than one)
      if (!e.apDone && s > e.entryS - 15 && s < e.entryS - 4 && here.road?.lanes >= 2 && !here.rb && this.dist < 6
        && this.held(`ap${e.entryS}`, this.carLane(here) !== e.approachLane, dt, 1)) { e.apDone = true; this.fault('minor', 'Junctions: positioning (wrong lane for the roundabout)'); }
      // on the ring: the lane the exit wants (Highway Code 186), judged where the guide line itself is in
      // that lane -- it takes ~12 m to sweep across into an inner lane, and judged from 4 m in, a learner
      // on the line was "lane discipline" on every pass (Canterbury rb-222616094, London rb228683187)
      if (rb && rb.lanes >= 2 && !e.ringDone && s > e.entryS + 4 && s < e.exitS - 3) {
        const laneAt = (x, z) => Math.max(1, Math.min(rb.lanes, Math.round((rb.r - Math.hypot(x - rb.x, z - rb.z)) / rb.laneW + 0.5)));
        const p = this.route.pts[this.idx], k = laneAt(car.pos.x, car.pos.z);
        if (this.held(`ring${e.entryS}`, k !== e.ringLane && laneAt(p.x, p.z) === e.ringLane, dt, 1.2)) { e.ringDone = true; this.fault('minor', 'Positioning: lane discipline (on the roundabout)'); }
      }
      // leaving: the exit lane (only while the guide line still holds it -- a lane change for the next
      // junction or double roundabout can move out of exitLane right after the exit)
      const exitWant = Math.min(e.exitLane, here.road?.lanes || 1);
      if (!e.exDone && s > e.exitS + 14 && s < e.exitS + 38 && here.road?.lanes >= 2 && !here.rb && this.dist < 6
        && (!here.lane || here.lane === exitWant)
        && !this.events.some((q) => q.kind === 'laneChange' && q.s >= e.exitS - 2 && q.s <= s + 5)
        && this.held(`ex${e.entryS}`, this.carLane(here) !== exitWant, dt, 1.5)) { e.exDone = true; this.fault('minor', 'Positioning: lane discipline (leaving the roundabout)'); }
      // past the exit before yours: mirrors and a left signal for your exit
      if (!e.exitSigDone && s > e.exitS + 10) {
        e.exitSigDone = true;
        const exitSigStart = Math.max(e.entryS - 2, e.signalLeftS - 12);
        if (e.exit >= 2 && !signalled('left', exitSigStart, e.exitS + 9)) this.fault('minor', 'Signals: necessary (signal left for your exit)');
        if (e.exit >= 2 && !mirrors(Math.max(e.entryS - 10, e.signalLeftS - 20), e.exitS + 9)) this.fault('minor', 'Mirrors: change direction (leaving the roundabout)');
      }
    }
    if (e.kind === 'merge') {
      // joining from a slip road: signal, mirrors, match the traffic's speed, don't stop unless you must
      const slipBlocked = this.queued(car) || this.events.some((q) => {
        const d = (q.lineS ?? q.entryS ?? q.s) - s;
        if (d < -1 || d > 20) return false;
        if (q.kind === 'lights') return this.world.signals?.stateFor(q.group, car.heading) !== 'green';
        if (q.kind === 'zebra') return this.world.trafficSystem?.crossingBusy(q.key);
        return q.kind === 'emerge' || q.kind === 'cross' || q.kind === 'rb';
      });
      if (s > e.s - 150 && s < e.s && this.moved && !e.slipDone && this.held(`slip${e.s}`, mph < 1 && !this.mergeTraffic(e, car) && !slipBlocked, dt, 2.5)) { e.slipDone = true; this.fault('minor', 'Progress: stopped on the slip road'); }
      if (!e.marked && crossed(e.s)) {
        e.marked = true;
        if (!signalled('right', e.s - 130, e.s + 5)) this.fault('minor', 'Signals: necessary (joining the carriageway)');
        if (!mirrors(e.s - 160, e.s + 5)) this.fault('minor', 'Mirrors: change direction (joining the carriageway)');
      }
      // up to speed once in the lane, 40 m on (OSM slips meet the main road at a slant, so the join itself is a bend)
      if (!e.speedDone && crossed(e.s + 40)) {
        e.speedDone = true;
        const lim = here.road?.limit || 70;
        if (lim >= 50 && mph < Math.min(35, lim - 25) && !this.mergeTraffic(e, car)) this.fault('minor', 'Progress: joining too slowly (match the speed of the traffic)');
      }
    }
    if (e.kind === 'diverge') {
      // leaving: in lane 1 in good time (e.s is 100 m before the slip road), signal left, mirrors
      const node = e.s + 100;
      if (!e.posDone && crossed(e.s + 30)) { e.posDone = true; if (here.road?.lanes >= 2 && this.dist < 6 && this.carLane(here) !== 1) this.fault('minor', 'Positioning: lane discipline (late for the slip road)'); }
      if (!e.marked && s > node + 10) {
        e.marked = true;
        if (!signalled('left', e.s - 60, node + 9)) this.fault('minor', 'Signals: necessary (leaving the carriageway)');
        if (!mirrors(e.s - 100, node + 9)) this.fault('minor', 'Mirrors: change direction (leaving the carriageway)');
      }
    }
    if (e.kind === 'stop' && !e.done) {
      // pull up on the left when asked, then move off again (an angled start from behind a parked car)
      const atHazard = this.events.some((q) => (q.kind === 'lights' || q.kind === 'zebra' || q.kind === 'emerge' || q.kind === 'cross' || q.kind === 'rb') && (q.lineS ?? q.entryS ?? q.s) - s > -2 && (q.lineS ?? q.entryS ?? q.s) - s < 25);
      const inStopZone = !atHazard && (e.angled ? (s > e.s - 35 && s < e.s + 22) : (e.said && s < e.s + 30 && (this.lat > -0.4 || s > e.s - 45)));
      if (e.angled && e.said && s <= e.s - 35 && mph < 0.8 && this.moved && !this.def.mock) {
        this.stopHint = 'Pull forward a little closer behind the parked car ahead.';
      }
      if (inStopZone && mph < 0.8 && this.moved) e.stopT = (e.stopT || 0) + dt; else e.stopT = 0;
      // What counts as the pull-up: the car secured, or in at the kerb, or standing long enough that it
      // is plainly not a pause in the road. Any half second at a standstill used to do, so a tap of the
      // brake while easing in, or stopping behind a car held up ahead, was taken as the pull-up and
      // marked where it stood -- "too far from the kerb", then the drive on marked as a fresh move-off.
      const kerbIn = (() => { const wS = this.world.net?.ways.get(here.way); return wS ? this.edgeGap(car, here, wS) - (car.model?.width || 1.9) / 2 < 1.5 : this.lat > -1.5; })();
      const needStopT = car.drive && car.parkingBrake ? 0.2 : kerbIn ? 0.55 : 2.5;
      if (e.stopT > needStopT) {
        e.done = true;
        if (!signalled('left', e.s - 120, s + 1)) this.fault('minor', 'Signals: necessary (pulling up)');
        if (!mirrors(e.s - 130, s + 1)) this.fault('minor', 'Mirrors: signalling (pulling up)');
        const wStop = this.world.net?.ways.get(here.way);
        const stopKerbGap = wStop ? this.edgeGap(car, here, wStop) - (car.model?.width || 1.9) / 2 : -this.lat;
        if (stopKerbGap > 0.85) this.fault('minor', 'Positioning: too far from the kerb');
        this.moved = false; this.afterStop = false;
        this.stopN++;
        const q = this.def.drills?.[`stop${this.stopN}`];
        const hasDrill = !!(q && car.drive);
        if (hasDrill) this.drillQ.push(...q.map((k) => ({ k, ...DRILLS[k] })));
        const alreadySecured = !car.drive || car.parkingBrake;
        this.pulledUp = { secured: alreadySecured, angled: !!e.angled, promptMove: !alreadySecured && !this.def.mock && !hasDrill };
        if (this.def.mock) {
          this.say(this.testStopText(e));
        } else if (hasDrill) {
          this.say('Good stop.');
        } else if (!alreadySecured) {
          this.say('Good stop — apply the handbrake (Space) to secure the car.');
        } else {
          this.say(e.angled
            ? "Good stop, handbrake on. Move off when you're ready: check mirrors and over your right shoulder for the parked car, signal right, release the handbrake, and steer out smoothly."
            : "Good stop, handbrake on. Move off when you're ready: mirrors (Q), signal right (X), release the handbrake (Space), and pull away smoothly.");
        }
      } else if (s > e.s + 30) { e.done = true; this.fault('minor', 'Control: pulling up (did not stop when asked)'); }
    }
    // the angled start's parked car goes once we're well clear of it: a route that comes back along the same
    // street later has no way round it, and drove into it (Milton Keynes seed 5, 2 km on)
    if (e.parkedH && e.done && Math.hypot(car.pos.x - e.parked.x, car.pos.z - e.parked.z) > 150) { this.hooks.removeParked?.(e.parkedH); e.parkedH = null; }
    if (e.kind === 'pullright') {
      // pull up on the right, reverse about two car lengths, drive on (DVSA manoeuvre)
      // Accept stopping on the right ANYWHERE after the examiner asks (e.said) up to e.stopS + 25,
      // not only inside a narrow invisible window around e.stopS.
      const near = this.world.net?.nearest(car.pos.x, car.pos.z, 14);
      const rightOff = near ? (car.pos.x - near.px) * (-Math.cos(car.heading)) + (car.pos.z - near.pz) * Math.sin(car.heading) : null;
      const onRight = rightOff != null ? rightOff > 0.25 : true;
      if (!e.phase) {
        // on the right in either case: waiting in your own lane for an oncoming car to pass, which is what
        // "when it is safe to do so" asks for, was taken as the pull-up and the examiner asked for the
        // reverse with the car still on the left
        const inZone = onRight && s < e.stopS + 25 && (e.said || s > e.stopS - 15);
        if (inZone && mph < 0.5 && this.moved) e.t = (e.t || 0) + dt; else e.t = 0;
        if (e.t > 1.2) {
          e.phase = 'stopped'; e.at = s;
          if (!signalled('right', Math.min(e.s - 100, s - 60), s + 1)) this.fault('minor', 'Signals: necessary (pulling up on the right)');
          if (!mirrors(Math.min(e.s - 110, s - 70), s + 1)) this.fault('minor', 'Mirrors: change direction');
          this.say(this.def.mock ? 'I would now like you to reverse for about two car lengths, keeping reasonably close to the kerb.' : 'Now reverse back about two car lengths, keeping reasonably close to the kerb.');
        } else if (s > e.stopS + 30) { e.phase = 'done'; this.fault('serious', 'Manoeuvres: control (did not pull up on the right)'); }
      } else if (e.phase === 'stopped') {
        if (car.vF < -0.3) {
          e.phase = 'reversing'; e.minS = s; e.t = 0;
          if (!this.mirror.some((m) => this.t - m.t < 6)) this.fault('minor', 'Manoeuvres: observation (look before you reverse)');
        } else if (s > e.stopS + 30) {
          e.phase = 'done';
          this.fault('serious', 'Manoeuvres: control (did not reverse on the right)');
        }
      } else if (e.phase === 'reversing') {
        e.minS = Math.min(e.minS, s);
        if (mph < 0.5) e.t += dt; else e.t = 0;
        const backSoFar = e.at - e.minS;
        if (e.t > (backSoFar >= 6 ? 1.2 : 3.0) || car.vF > 0.5) {
          e.phase = 'done';
          const back = e.at - e.minS;
          if (back < 5 || back > 14) this.fault('minor', 'Manoeuvres: control (reverse about two car lengths)');
          const kerbGap = near && rightOff != null ? Math.abs(near.way.halfW - rightOff - (car.model?.width || 1.9) / 2) : Math.abs(this.lat);
          if (kerbGap > 1.0) this.fault('minor', 'Manoeuvres: accuracy (keep close to the kerb)');
          this.say(this.def.mock ? 'Thank you. Drive on when you are ready, please.' : "Thank you. Drive on when you're ready.");
          this.moved = false; this.afterStop = true; // mirrors before moving off; a signal only if it helps someone
        }
      }
    }
  }
  /** lane discipline and keeping to the left on the Kent roads */
  kentPosition(dt, car, here, nearJ, parkPhase) {
    const r = here.road, w = this.world.net.ways.get(here.way);
    if (!r || !w || here.rb || here.park || parkPhase || this.dist > 8) { this.lane = null; return; }
    if (r.lanes >= 2 && w.oneway) {
      if (nearJ) return;
      // a multi-lane carriageway: which lane, and a change needs mirrors and a signal
      // the path renumbers its lanes where lanes are added or dropped; only a move across the lane
      // lines (or following the path's own lane change) is a lane change the driver makes
      const latLane = -Math.round(this.lat / this.laneW(here)), pathLane = here.lane || 1, lane = this.carLane(here);
      if (this.lane == null) { this.lane = lane; this.latLane = latLane; this.pathLane = pathLane; }
      const following = pathLane !== this.pathLane && this.events.some((e) => e.kind === 'laneChange' && e.toLane === pathLane && this.s > e.s - 5 && this.s < e.s + 45);
      const moved = lane !== this.lane && (latLane !== this.latLane || following);
      this.latLane = latLane; this.pathLane = pathLane;
      if (!moved) this.lane = lane;
      if (lane !== this.lane) {
        const want = lane > this.lane ? 'right' : 'left';
        if (!this.sig.some((x) => x.dir === want && this.t - x.t < 5)) this.fault('minor', 'Signals: necessary (changing lanes)', 'lanesig', 4);
        if (!this.mirror.some((m) => this.t - m.t < 8)) this.fault('minor', 'Mirrors: changing lanes', 'lanemir', 4);
        if (lane < this.lane && this.events.some((e) => e.kind === 'diverge' && this.s > e.s + 40 && this.s < e.s + 100)) this.fault('minor', 'Junctions: late lane change', 'latelane', 10);
        this.lane = lane;
      }
      if (this.held('lane2', lane > 1 && (here.lane || 1) === 1 && !this.slowAhead(car), dt, 15)) this.fault('minor', 'Positioning: lane discipline (keep left unless overtaking)', 'lanedisc', 20);
      const kerb = w.halfW - this.world.net.laneOffset(w, here.lane || 1) - (here.off || 0); // lane centre to the nearside edge
      // and the edge as measured from the car: a lane change's diagonal is labelled with one lane but lies
      // between two, so a car holding the left lane through one was "off the carriageway" (Birmingham seed 4)
      const gap = lane === 1 && this.lat > kerb - 0.8 ? this.edgeGap(car, here, w) : Infinity;
      const inMouth = gap < 0.8 && this.inSideRoadMouth(car, w);
      if (lane === 1 && this.held('kerb', this.lat > kerb - 0.8 && gap < 0.8 && !inMouth, dt, 0.2)) this.fault('minor', 'Control: steering (ran onto the edge line)', 'kerb', 8);
      if (lane === 1 && this.held('pave', this.lat > kerb + 0.05 && gap < -0.05 && !inMouth, dt, 0.3)) this.fault('serious', 'Control: steering (left the carriageway)', 'pave', 10);
      return;
    }
    this.lane = null;
    const inPullRight = this.events.some((e) => e.kind === 'pullright' && e.said && (e.phase !== 'done' || this.s < e.stopS + 30));
    if (nearJ || here.man || inPullRight) return;
    // one lane each way (or a one-lane one-way street): keep left of the centre line, off the kerb
    const k = here.lane || 1, off = w.halfW - (k - 0.5) * this.laneW(here); // lane centre from the centreline, + = left of travel
    if (!w.oneway && !here.parked && !this.parkedAhead(car, 22) && !this.cyclistBy(car)) { // (moving out round a cyclist, and back in after, is where the car should be)
      if (this.held('wide', this.lat < -(off - 0.35), dt, 2)) this.fault('minor', 'Positioning: normal driving', 'pos', 10);
      if (this.held('wrong', this.lat < -(off + 0.75), dt, 1.5)) this.fault('serious', 'Positioning: driving on the wrong side', 'pos2', 12);
    }
    // (not on the way in to the test centre car park, here.tail: its line is laid in the car park's own
    // frame, not along the road, and where the road curves away from it the kerb measured from the road
    // had every test at Milton Keynes and at Stoke end in "mounted the pavement" for following the line in)
    if (here.tail) return;
    // Judged from the car's own body against the road's edge (edgeGap), but only once the car has moved
    // towards the kerb from the line it should be on: a driver who cuts a corner is marked, a driver on
    // the line is not. Without that second test the body swinging wide round a tight bend was a kerb
    // strike on the line itself (Buttermere Crescent in Warrington, seed 3: lat -0.36, away from the
    // kerb, and still "mounted the pavement"). The dual-carriageway branch above tests both this way.
    const kerb = w.halfW - off - (here.off || 0); // lane centre to the nearside edge
    const gap = this.lat > kerb - 0.8 ? this.edgeGap(car, here, w) : Infinity;
    const inMouth = gap < 0.75 && this.inSideRoadMouth(car, w);
    if (this.held('kerb', this.lat > kerb - 0.8 && gap < 0.75 && !inMouth, dt, 0.15)) this.fault('minor', 'Control: steering (hit the kerb)', 'kerb', 8);
    if (this.held('pave', this.lat > kerb + 0.05 && gap < -0.05 && !inMouth, dt, 0.3)) this.fault('serious', 'Control: steering (mounted the pavement)', 'pave', 10);
  }
  /**
   * Is this give-way event at a junction the lights control, as the player sees it from the driving
   * seat? True when the node itself is a signal node, when the route has a lights event there, or when
   * a signal is mapped on the stop line of the very arm we are coming up - which is how OSM maps most
   * of them (1,207 of Driving City's 1,314 signal nodes are stop-line nodes, not junction nodes).
   * roads.js paints that line and signs-place.js stands a head facing us, so there is a signal to obey.
   * Judged on our own arm, not on distance to the junction: a side road that joins a main road a little
   * way before some lights has a give-way line of its own, and emerging from it is still an emerge.
   */
  litNode(e) {
    const net = this.world.net;
    if (!net) return false;
    for (const id of [e.node, e.node2]) if (id && net.nodes.get(id)?.signals) return true;
    if (this.events.some((q) => q.kind === 'lights' && !q.crossing && (q.node === e.node || (e.node2 && q.node === e.node2)))) return true;
    if (!net.sigByWay) {
      const m = net.sigByWay = new Map();
      for (const sg of net.data.signals || []) {
        if (net.nodes.get(sg.node)?.kind === 'junction') continue; // (already answered above)
        for (const wid of sg.ways || []) { if (!m.has(wid)) m.set(wid, []); m.get(wid).push(sg); }
      }
    }
    const pts = this.route.pts, i = idxAtS(pts, e.lineS ?? e.s), p = pts[i];
    if (!p) return false;
    const q = pts[Math.max(0, i - 4)], tx = p.x - q.x, tz = p.z - q.z, L = Math.hypot(tx, tz) || 1;
    for (const sg of net.sigByWay.get(p.way) || []) {
      const dx = sg.x - p.x, dz = sg.z - p.z;
      // on our arm, at the line or up to 40 m behind it: the signal we have just passed or are at
      if (Math.hypot(dx, dz) < 40 && (dx * tx + dz * tz) / L < 6) return true;
    }
    return false;
  }
  /**
   * Traffic on the main road coming to this junction: moving, within r m (or `secs` s) of the node,
   * heading for it and not coming from behind me down my own road.
   */
  majorBusy(e, car, secs = 5.5, r = 45, out = null) {
    // e.node2: a second junction this one give-way line answers for, where there is no room to wait
    // between the two (net.js lanePath) - both main roads have to be clear
    // out: a Set to collect every car that makes it busy (which ones, not just whether)
    // Turning left out of a side road is into the near lane, and the traffic in the far lane, going
    // the other way, is not coming at all: it passes, or turns right into the road being left.
    // Counted, a busy road never gave a gap in both lanes at once, and the learner stood at the end
    // of Church Green Road in Bletchley, wanting only the near lane, for the whole two-minute
    // watchdog; the examiner, counting the same cars, called a clean left turn "pulled out in front
    // of traffic". joinYaw: the way the route runs once round the corner, when it is a plain left
    // turn at one junction; null when every car approaching counts.
    if (e.joinYaw === undefined) e.joinYaw = this.#joinYaw(e);
    const yaw = e.joinYaw;
    if (out) { this.#majorBusyAt(e.node, car, secs, r, out, yaw); if (e.node2) this.#majorBusyAt(e.node2, car, secs, r, out, yaw); return out.size > 0; }
    return this.#majorBusyAt(e.node, car, secs, r, null, yaw) || (!!e.node2 && this.#majorBusyAt(e.node2, car, secs, r, null, yaw));
  }
  #joinYaw(e) {
    if (e.kind !== 'emerge' || e.dir !== 'left' || e.node2 || !this.route?.pts?.length) return null;
    const hin = headingAtS(this, (e.lineS ?? e.s) - 6), hout = headingAtS(this, e.s + 14);
    const dh = Math.atan2(Math.sin(hout - hin), Math.cos(hout - hin)); // + is to the left
    return dh > 0.9 && dh < 2.3 ? hout : null; // 50 to 130 degrees round to the left, and still that way 14 m on
  }
  #majorBusyAt(id, car, secs, r, out = null, yaw = null) {
    const node = this.world.net.nodes.get(id); if (!node) return false;
    const fx = Math.sin(car.heading), fz = Math.cos(car.heading), jx = yaw == null ? 0 : Math.sin(yaw), jz = yaw == null ? 0 : Math.cos(yaw);
    for (const c of this.world.traffic?.cars || []) {
      const dx = node.x - c.x, dz = node.z - c.z, d = Math.hypot(dx, dz);
      let v = c.v;
      if (v < 1) {
        // Standing at a signal that is not red -- a pedestrian crossing beside the junction, just
        // turned green for it -- it will be here in a moment. Counted as not coming, the learner
        // emerged into it as it moved off (Leeds seed 2). Still red: it stays, and does not count.
        const e = c.ev?.[c.evI];
        const atGreen = c.held && e && e.kind === 'lights' && e.s - c.s < 15 && d < 25 && this.world.signals?.stateFor(e.group, c.heading) !== 'red';
        // Nor is the next car in a queue that has just started to move: the one in front of it has
        // gone, and it follows. Standing across the mouth at a red, a queue set off on green as the
        // learner pulled out behind its first car and in front of its second (Coventry seed 6).
        const lead = !atGreen && d < 25 && c.blockId > 0 ? (this.world.traffic?.cars || []).find((q) => q.id === c.blockId) : null;
        if (!atGreen && !(lead && lead.v > 1)) continue;
        v = 3;
      }
      if (d > Math.max(r, v * secs) || d < 1) continue;
      if ((dx * c.fx + dz * c.fz) / d < 0.3) continue; // not heading for the junction
      if (yaw != null && c.fx * jx + c.fz * jz < -0.3) continue; // going the other way to the lane I am turning left into: the far lane
      if (c.fx * fx + c.fz * fz > 0.8 && (c.x - car.pos.x) * fx + (c.z - car.pos.z) * fz < 0) continue; // behind me, same way
      if (d / v < secs) { if (!out) return true; out.add(c); }
    }
    return false;
  }
  /** traffic on the main carriageway near where the slip road joins it (a reason to wait or slow) */
  mergeTraffic(e, car) {
    const node = this.world.net.nodes.get(e.node), fx = Math.sin(car.heading), fz = Math.cos(car.heading);
    if (!node) return false;
    return (this.world.traffic?.cars || []).some((c) => {
      const d = Math.hypot(c.x - node.x, c.z - node.z);
      return d < 90 && c.fx * fx + c.fz * fz > 0.7 && Math.hypot(c.x - car.pos.x, c.z - car.pos.z) > 3;
    });
  }
  /** a vehicle close ahead on my path going slowly or stopped (a queue), or one stopped across my nose: held up, not hesitating */
  queued(car) {
    const fx = Math.sin(car.heading), fz = Math.cos(car.heading);
    return (this.world.traffic?.cars || []).some((c) => {
      const dx = c.x - car.pos.x, dz = c.z - car.pos.z, along = dx * fx + dz * fz, lat = Math.abs(dx * fz - dz * fx);
      return (along > 0 && along < 25 && lat < 2.5 && c.v < 4) || (along > -1 && Math.hypot(dx, dz) < 8 && c.v < 1);
    }) || (this.world.traffic?.peds || []).some((p) => { // or waiting for someone crossing in front of the car
      const dx = p.x - car.pos.x, dz = p.z - car.pos.z, along = dx * fx + dz * fz;
      if (!(along > 0 && along < 9 && Math.abs(dx * fz - dz * fx) < 3.5)) return false;
      if (p.inRoad) return true;
      const h = this.world.net.nearest(p.x, p.z, 12); // on the carriageway (cutting across a junction mouth), not the pavement
      return !!h && h.dist < h.way.halfW;
    });
  }
  inKentBay(car, bay) {
    if (!bay) return false;
    const L = this.route.layout, l = L.local(car.pos.x, car.pos.z), b = L.local(bay.x, bay.z);
    return Math.abs(l.u - b.u) < 0.55 && Math.abs(l.n - b.n) < 0.9 && Math.abs(Math.cos(car.heading - bay.heading)) > 0.96;
  }
  /**
   * Off the route for 4 s: a new route from here through the via points not reached yet, to the same
   * end. Its arc lengths carry on from where we are, so the signal and mirror history still lines up;
   * events already passed are gone with the old path and never marked again.
   */
  reroute(car, home = false, keep = null) { // home: straight to the end, the stretches still to come dropped (watchClock); keep: the pull-ups and the manoeuvre not yet done, asked for on the way
    if (!home) for (const c of this.checks) if (c.st === 'now') { c.st = 'bad'; c.why ||= 'went a different way'; }
    const sNow = this.goodS ?? this.s, net = this.world.net, oldLen = this.route.length;
    const vias = home ? [] : (this.spec.vias || []).filter((v, i) => this.viaS[i] > sNow + 10);
    let r = null;
    // (the seed: a bay park picks its bay with it, and the same test has to come out the same every time)
    try { r = buildKentRoute(net, { ...this.spec, start: { x: car.pos.x, z: car.pos.z, ...(home ? { fx: Math.sin(car.heading), fz: Math.cos(car.heading) } : {}) }, vias, stops: keep?.stops ?? 0, angled: false, pullRight: !!keep?.pullRight }, this.def.seed != null ? { rnd: seeded(this.def.seed + 7) } : undefined); } catch { r = null; }
    if (!r || r.pts.length < 4) { this.say(this.def.mock ? "We've gone off the route. Turn round when it's safe and I'll take you back." : "We've gone off the route. Turn round when it's safe."); return; }
    for (const p of r.pts) p.s += sNow;
    for (const e of r.events) for (const k of S_KEYS) if (e[k] != null) e[k] += sNow;
    r.length += sNow;
    // Following the signs for somewhere, and brought back a shorter way: the short way is not the way
    // the signs lead, so that is where the independent driving ends, and the examiner directs from here
    const signsEnd = home && this.independent && this.indepMode === 'signs';
    if (this.indep) { // keep the independent stretch ending as far from the end as it did
      const tail = oldLen - this.indep[1];
      this.indep = [this.independent ? sNow : Math.max(sNow, r.length - (oldLen - this.indep[0])), r.length - tail];
      if (signsEnd) { this.indep = [sNow, sNow]; this.indepEnded = true; }
    }
    if (this.estop?.state === 'armed') this.estop = null; // the road it was planned on may not be on the new route
    for (const e of this.events) if (e.parkedH && !e.done) { this.hooks.removeParked?.(e.parkedH); e.parkedH = null; } // a pull-up we'll never reach
    this.route = { ...r, layout: this.route.layout };
    this.events = r.events.map((e) => ({ ...e, text: dt1Text(e, !!this.def.mock), ...(e.kind === 'stop' ? { later: true } : {}) })); // later: not the test's first pull-up (testStopText)
    // the end is the new route's end: left pointing at the old one's pull-up, which lay further on than
    // the new route goes, the test never saw the car arrive and never finished
    this.endEv = this.events.find((e) => e.kind === 'pullup' || e.kind === 'baypark' || e.kind === 'parallel') || this.endEv;
    let prevEnd = sNow, prevRef = sNow;
    for (const e of this.events) { e.prevEnd = prevEnd; e.prevRef = prevRef; if (MANOEUVRES.includes(e.kind)) { prevEnd = endOf(e); prevRef = e.exitS ?? e.s; } }
    this.viaS = viaPositions(this.route);
    this.spec = { ...this.spec, vias };
    this.idx = 0;
    this.legLock = null;
    if (this.coach) this.coach.open.length = 0;
    this.track(car);
    if (this.guide) { this.world.scene.remove(this.guide); this.guide.geometry.dispose(); this.guide.material?.dispose?.(); this.guide = guideLine(this.route.pts, this.world.heightAt, this.events); this.world.scene.add(this.guide); }
    this.satnav = { next: null, called: {} };
    if (home) this.say(signsEnd ? "Thank you, that's the end of the independent driving. We're a little behind time, so I'll direct you back a shorter way. Follow the road ahead unless I ask you to turn." : this.independent ? "We're a little behind time, so the sat nav will take us back a shorter way." : "We're a little behind time, so I'll take you back a shorter way. Follow the road ahead unless I ask you to turn.");
    else this.say(this.independent ? (this.indepMode === 'signs' ? `That's fine. Follow the signs for ${this.signsTarget} again when you can.` : 'Sat nav: route recalculated.') : "That's fine, I'll take you back on to the route. Follow the road and I'll direct you.");
  }
  /**
   * The sat nav card during independent driving: the next manoeuvre, its arrow (a roundabout exit
   * number with the lane to use), the distance counting down and the road it leads to, with "In 300
   * yards" and "In 100 yards" spoken as it comes up.
   */
  satnavUpdate(car) {
    if (this.indep && !this.indepEnded && this.s > this.indep[1] && this.def.indepSpec) { this.indepEnded = true; this.say("Thank you, that's the end of the independent driving. I will direct you from now on."); }
    if (!this.independent || this.done) { if (this.satnav.shown) { this.satnav.shown = false; this.hooks.satnav?.(null); } return; }
    if (this.indepMode === 'signs') { this.satnav.shown = true; this.hooks.satnav?.({ arrow: 'signs', yards: null, text: `Follow the signs for ${this.signsTarget}`, road: '', lanes: null }); return; }
    const s = this.s, YD = 0.9144;
    const e = this.events.find((q) => SATNAV.includes(q.kind) && (q.lineS ?? q.entryS ?? q.s) > s - 2);
    if (!e) { this.hooks.satnav?.(null); return; }
    const at = e.kind === 'diverge' ? e.s + 100 : e.lineS ?? e.entryS ?? e.s, yards = Math.max(0, (at - s) / YD);
    const after = this.route.pts[idxAtS(this.route.pts, (e.exitS ?? at) + 30)];
    const way = after && this.world.net.ways.get(after.way), road = way ? [way.ref, way.name].filter(Boolean).join(' ') : '';
    const lanes = e.kind === 'rb' ? (e.approachLane > 1 ? 'Use the right-hand lane' : null) : null;
    const arrow = e.kind === 'rb' ? 'rb' : e.kind === 'merge' ? 'merge' : e.kind === 'diverge' ? 'left' : e.dir === 'left' ? 'left' : e.dir === 'right' ? 'right' : 'ahead';
    const what = e.kind === 'rb' ? `at the roundabout, take the ${ORDW[e.exit - 1] || e.exit + 'th'} exit` : e.kind === 'mini' ? `at the mini roundabout, ${e.dir === 'none' ? 'go straight on' : 'turn ' + e.dir}`
      : e.kind === 'merge' ? 'join the carriageway' : e.kind === 'diverge' ? 'take the slip road on the left' : e.kind === 'cross' ? 'go straight on at the junction' : e.dir === 'none' ? 'continue straight on' : `turn ${e.dir}`;
    const key = `${e.kind}${Math.round(at)}`;
    const called = this.satnav.called[key] || (this.satnav.called[key] = {});
    for (const [d, words] of [[300, 'In 300 yards'], [100, 'In 100 yards']]) {
      if (!called[d] && yards <= d && yards > d - 60 && this.moved) { called[d] = true; called[300] = true; this.say(`Sat nav: ${words}, ${what}${road ? `, onto ${road}` : ''}.${lanes && d === 300 ? ` ${lanes}.` : ''}`); }
    }
    this.satnav.shown = true;
    this.hooks.satnav?.({ arrow, exit: e.kind === 'rb' ? e.exit : null, yards: Math.round(yards / 10) * 10, road, lanes, text: what });
  }

  counts() {
    const c = { minor: 0, serious: 0, dangerous: 0 };
    for (const f of this.faults) c[f.sev]++;
    return c;
  }

  finish(end, car) {
    if (!end.marked) {
      end.marked = true;
      if (end.kind === 'baypark') {
        const bays = this.kent ? (this.route.layout?.bays?.length ? this.route.layout.bays : (end.bay ? [end.bay] : [])) : null;
        const matchedBay = this.kent ? bays.find((b) => this.inKentBay(car, b)) : null;
        const inBay = this.kent ? !!matchedBay
          : BAYS.some((b) => Math.abs(car.pos.x - b.x) < 0.55 && Math.abs(car.pos.z - b.z) < 0.9) && Math.abs(Math.cos(car.heading)) > 0.96;
        if (!inBay) this.fault('serious', 'Manoeuvres: bay park accuracy (not inside the bay)');
        // reversed in: it has to be facing out (the bay's heading is nose in)
        else if (end.reverse && Math.cos(car.heading - matchedBay.heading) > -0.9) this.fault('serious', 'Manoeuvres: reverse park (not reversed in: facing into the bay)');
        if (this.dirChanges > 2) this.fault('minor', 'Manoeuvres: control (too many shunts)');
      } else if (end.kind === 'parallel') {
        // inside the lines: along the space with room at each end, within half a metre of its
        // centre line (which is a kerb's distance in), and straight
        const sp = end.space, fx = Math.sin(sp.yaw), fz = Math.cos(sp.yaw), dx = car.pos.x - sp.x, dz = car.pos.z - sp.z;
        const along = dx * fx + dz * fz, lat = dx * fz - dz * fx;
        let dh = car.heading - sp.yaw; dh = Math.atan2(Math.sin(dh), Math.cos(dh));
        const inSpace = Math.abs(along) < (sp.len - car.model.length) / 2 + 0.3 && Math.abs(lat) < 0.55 && Math.abs(dh) < 0.17;
        this.parkLog.push({
          rep: this.parkRep,
          street: this.world.net?.ways.get(sp.way)?.name || 'Residential street',
          len: sp.len,
          tight: !!sp.tight,
          kerbCm: Math.round(Math.max(0, 20 - lat * 100)),
          offCm: Math.round(Math.abs(lat) * 100),
          deg: Math.round((Math.abs(dh) * 180) / Math.PI),
          ok: inSpace,
        });
        if (!inSpace) this.fault('serious', 'Manoeuvres: parallel park accuracy (not inside the space)');
        else if (Math.abs(lat) > 0.3 || Math.abs(dh) > 0.1) this.fault('minor', 'Manoeuvres: parallel park (not straight and close to the kerb)');
        if (this.dirChanges - (end.course ? this.taskDir0 ?? 0 : 0) > 4) this.fault('minor', 'Manoeuvres: control (too many shunts)');
        if (this.parkRep < this.parkReps && !this.endNow && this.nextParkLeg(car)) return;
      } else {
        if (!signalled(this.sig, 'left', end.s - 110)) this.fault('minor', 'Signals: necessary (pulling up)');
        if (!this.mirror.some((m) => m.s >= end.s - 120)) this.fault('minor', 'Mirrors: signalling (pulling up)');
        if (this.kent) {
          const here = this.route.pts[this.idx], wEnd = this.world.net?.ways.get(here?.way);
          const kerbGap = wEnd ? this.edgeGap(car, here, wEnd) - (car.model?.width || 1.9) / 2 : -this.lat;
          if (kerbGap > 0.85) this.fault('minor', 'Positioning: too far from the kerb');
        } else if (this.lat < -0.4) this.fault('minor', 'Positioning: too far from the kerb');
      }
    }
    this.report(car, false);
  }

  /** A test ends the moment you commit a dangerous fault — the examiner stops you for safety and
   * hands over the full report there and then (real tests run on, but Richard asked for this). */
  isTest() { return !!(this.def.mock || this.def.generated); }
  /** what is wrong with a bay park where the car stands (or stood), or null: inside the lines, the right way round */
  taskFault(t, car) {
    const c = Math.cos(car.heading - t.bay.heading);
    if (!this.inKentBay(car, t.bay)) return 'Manoeuvres: bay park accuracy (not inside the bay)';
    if (t.type === 'bay' && c < 0.9) return 'Manoeuvres: bay park (asked to drive in forwards)';
    if (t.type === 'revbay' && c > -0.9) return 'Manoeuvres: reverse park (not reversed in: facing into the bay)';
    return null;
  }
  /** a bay park part-way through the car park course: inside the lines, the right way round, without a string of shunts */
  judgeTask(e, car) { // car: the car, or the pose it last stood in ({ pos, heading })
    const t = e.task, wrong = this.taskFault(t, car);
    if (wrong) this.fault('serious', wrong);
    const shunts = this.dirChanges - (this.taskDir0 ?? 0); // a forward park needs none, a reverse one three (out of the last bay, forward, back in)
    if (shunts > (t.type === 'revbay' ? 5 : 2)) this.fault('minor', 'Manoeuvres: control (too many shunts)');
    this.taskDir0 = this.dirChanges;
    e.done = true;
  }
  /** an instruction on the checklist: ticked once it has been carried out with no fault, crossed with the first fault marked while doing it */
  check(text, endS) {
    if (!text) return null;
    const item = { text: text.replace(/,? please\.?$/i, '.').replace(/ Use the [a-z-]+ lane\./, ''), s: this.s, endS, st: 'now', why: null };
    this.checks.push(item);
    return item;
  }
  endOnFault(car, kind) {
    // a serious fault ends it too: a real examiner drives on to the end, but Richard wants the
    // ride cancelled the moment the test is failed, so the report comes there and then
    const what = this.def.mock ? 'the test' : 'this practice';
    this.say(kind === 'danger'
      ? `That is a dangerous fault, so I am going to stop ${what} here for safety. Here is your report.`
      : `That is a serious fault, which means ${what} is failed, so I am going to stop here. Here is your report.`);
    this.report(car, kind);
  }

  /** The player asked to stop now, from the "Stop and get my report" button: faults so far only,
   * no pass (you can't pass a test or lesson you chose to end early). */
  quit(car) {
    this.say("No problem - let's stop there. Here's my report on what you've done so far.");
    this.report(car, 'player');
  }

  /** Build the DL25 sheet + debrief and hand it to the result screen. `terminated` is false for a
   * natural finish, 'danger' when a dangerous fault stopped the test, 'player' when they asked to
   * stop early themselves - either way you only get credited faults for what you actually drove. */
  report(car, terminated) {
    this.done = true;
    this.coach?.tick(car, 0);
    this.dispose();
    for (const c of this.checks) if (c.st === 'now') c.st = terminated ? 'cut' : 'ok'; // the one under way when the test was stopped wasn't finished
    // the DL25: one marking for the pass/fail, the sheet and the debrief (dl25.js); repetition only counts on tests
    const man = this.spec?.manoeuvre || (this.spec?.pullRight ? 'pullright' : this.spec?.end === 'baypark' ? 'baypark' : null);
    const sheet = scoreSheet(this.faults, { test: !!this.def.mock, man });
    const c = { minor: sheet.total, serious: sheet.serious, dangerous: sheet.dangerous };
    const passed = terminated === 'player' ? false : sheet.passed;
    const brief = debrief(sheet, { where: (f) => this.where(f), mock: !!this.def.mock, trans: this.trans || car.trans, lessonTitle: (id) => LESSONS.find((l) => l.id === id)?.title || id, stopped: terminated === 'player' });
    const groups = {};
    for (const f of this.faults) {
      const k = `${f.sev}|${f.cat}`;
      groups[k] = (groups[k] || 0) + 1;
    }
    const lines = Object.entries(groups).map(([k, n]) => { const [sev, cat] = k.split('|'); return { sev, cat, n }; })
      .sort((a, b) => ['dangerous', 'serious', 'minor'].indexOf(a.sev) - ['dangerous', 'serious', 'minor'].indexOf(b.sev));
    if (!terminated) this.say(this.def.mock ? `Please switch off the engine and give me a moment to complete my test report. ${brief.spoken}` : brief.verdict);
    const map = this.kent || this.route.pts.length ? { pts: this.route.pts.filter((q, i) => i % 6 === 0).map((q) => [+q.x.toFixed(1), +q.z.toFixed(1)]), faults: this.faults.filter((f) => f.at).map((f) => ({ x: f.at.x, z: f.at.z, sev: f.sev })) } : null;
    const signs = terminated && this.kent && this.world.net ? signsOnRoute(this.world.net, this.route, this.s) : (this.def.signs || null);
    this.hooks.result({ id: this.def.id, title: this.def.title, mock: !!this.def.mock, real: !!this.def.real, practice: !!this.def.practice, passed, counts: c, lines, time: this.t, tasks: this.tasks, trans: this.trans || car.trans,
      sheet, brief, map, generated: this.def.generated || null, skill: this.coach?.summary() || null, signs, terminated: terminated || false,
      park: !!this.def.park, parkLog: this.parkLog.slice(),
      checks: this.checks.map((c) => ({ text: c.text, st: c.st, why: c.why, sev: c.sev || null })) });
  }

  /** Chain straight to the next kerbside parallel-parking spot for multi-spot drills. */
  nextParkLeg(car) {
    const net = this.world.net;
    if (!net?.parked) return false;
    const wantTight = this.parkRep + 1 === this.parkReps;
    const nextSpec = parkPracticeSpec(net, { x: car.pos.x, z: car.pos.z, fx: Math.sin(car.heading), fz: Math.cos(car.heading) }, 3000, { exclude: this.parkVisited, tight: wantTight, minDist: 45 })
      || parkPracticeSpec(net, { x: car.pos.x, z: car.pos.z }, 3000, { exclude: this.parkVisited, minDist: 25 });
    if (!nextSpec) return false;
    const prevCars = this.route.parkedCars || [];
    this.route = buildKentRoute(net, { ...nextSpec, id: this.def.id });
    this.route.parkedCars = [...prevCars, ...(this.route.parkedCars || [])];
    this.spec = this.route.spec;
    this.viaS = viaPositions(this.route);
    if (this.guide) { this.world.scene.remove(this.guide); this.guide.geometry?.dispose?.(); this.guide.material?.dispose?.(); }
    this.guide = !this.def.mock && !this.def.real ? guideLine(this.route.pts, this.world.heightAt, this.events) : null;
    if (this.guide) this.world.scene.add(this.guide);
    this.events = this.route.events.map((e) => ({ ...e }));
    this.endEv = this.events.find((e) => e.kind === 'pullup' || e.kind === 'baypark' || e.kind === 'parallel');
    for (const e of this.events) e.text = dt1Text(e, !!this.def.mock);
    let prevEnd = 25, prevRef = 5;
    for (const e of this.events) {
      e.prevEnd = prevEnd;
      e.prevRef = prevRef;
      if (MANOEUVRES.includes(e.kind)) { prevEnd = endOf(e); prevRef = e.exitS ?? e.s; }
    }
    this.s = 0;
    this.idx = 0;
    this.legLock = null;
    this.goodS = 0;
    this.stopT = 0;
    this.dirChanges = 0;
    this.taskDir0 = 0;
    this.moved = false;
    this.movedS = null;
    this.offSaid = false;
    this.sig = [];
    this.mirror = [];
    this.timers = {};
    this.parkRep += 1;
    this.parkVisited.add(spaceKey(nextSpec.space));
    const last = this.parkLog[this.parkLog.length - 1];
    const nextStreet = net.ways.get(nextSpec.space.way)?.name || 'the next street';
    this.say(`Spot ${this.parkRep - 1} of ${this.parkReps} parked (${last.offCm} cm off line, ${last.deg}°). Pull out safely when you're ready — next ${nextSpec.space.tight ? 'tight ' : ''}space is on ${nextStreet}.`);
    return true;
  }

  /** where a fault happened, for the debrief: the roundabout or junction near it, else the road */
  where(f) {
    if (/show me\/tell me: tell me/i.test(f.cat || '')) {
      return this.def.generated?.centreName ? `${this.def.generated.centreName} test centre` : 'the test centre';
    }
    const s = f.s ?? 0, net = this.world.net;
    const e = this.events.find((q) => (q.kind === 'rb' && s > q.entryS - 60 && s < q.exitS + 30) || (['emerge', 'turn', 'cross', 'mini', 'lights', 'zebra'].includes(q.kind) && Math.abs((q.lineS ?? q.s) - s) < 35));
    if (e && net) {
      if (e.kind === 'rb') { const rb = net.roundabouts.get(e.rb); const nm = rb?.name && !rb.name.includes('?') && !/^Roundabout \d+$/.test(rb.name) ? rb.name.replace(/ Roundabout$/i, '') : null; return nm ? `${nm} roundabout` : 'the roundabout'; }
      const node = e.node ? net.nodes.get(e.node) : null;
      if (node) { const names = [...new Set(node.ways.map((r) => r.way.name || r.way.ref).filter(Boolean))]; if (names.length >= 2) return `the ${e.kind === 'lights' ? 'lights' : e.kind === 'zebra' ? 'zebra crossing' : 'junction'} of ${names.slice(0, 2).join(' and ')}`; }
    }
    const p = this.route.pts[Math.max(0, idxAtS(this.route.pts, s))], w = p && net?.ways.get(p.way);
    return w ? [w.ref, w.name].filter(Boolean).join(' ') || 'a side road' : '';
  }
  /** DT1 wording after a pull-up on a test: the independent driving briefing, the emergency stop briefing */
  testStopText(e) {
    const firstStop = this.events.find((q) => q.kind === 'stop' && !q.later);
    // the emergency stop comes before the next pull-up, or there is no next one: this is where it is briefed
    const nextStop = this.events.find((q) => q.kind === 'stop' && q.s > e.s);
    const estopNext = !!this.def.spec && this.estop?.state === 'armed' && this.estop.s > e.s && (!nextStop || nextStop.s > this.estop.s);
    if (estopNext) this.estop.briefed = true;
    const estop = "ask you to carry out an emergency stop. When I give the signal, 'Stop!', I'd like you to stop as quickly and as safely as possible. Before giving the signal I shall look round to make sure it is safe, but please wait for my signal.";
    // (the first pull-up briefs the independent driving. It used to say nothing else, so on a test with
    // one pull-up, as half of them have, 'Stop!' came with no warning at all, and a learner who had
    // never met the exercise braked gently for it: "too slow to react", a serious fault)
    if (this.def.indepSpec && e === firstStop) {
      const indep = this.indepMode === 'signs'
        ? `Now I would like you to drive independently following the traffic signs for ${this.signsTarget}. Continue to follow the signs until I tell you otherwise.`
        : "Now I would like you to drive independently, following the directions from the sat nav until I tell you otherwise. Please don't rely on the speeds shown on the sat nav, as they may not be accurate.";
      return `${indep}${estopNext ? ` Shortly I shall also ${estop}` : ''} Drive on when you are ready.`;
    }
    if (estopNext) return `Shortly I shall ${estop} Drive on when you are ready.`;
    return 'Thank you. Drive on when you are ready, please.';
  }

  cancel(why) {
    if (this.done) return;
    this.done = true;
    this.dispose();
    this.hooks.cancelled(why);
  }

  dispose() {
    if (this.guide) { this.world.scene.remove(this.guide); this.guide.geometry.dispose(); this.guide.material?.dispose?.(); }
    for (const e of this.events || []) if (e.parkedH) { this.hooks.removeParked?.(e.parkedH); e.parkedH = null; }
    if (this.kent) this.hooks.satnav?.(null);
  }

  /**
   * The route as a few points for the minimap: the next `ahead` metres of it, as a sat nav shows it.
   * All of what was left, a test route that wound back through the same streets later lay across the
   * map four and five times over, and which blue road was the one to take next could not be told.
   */
  path(step = 6, ahead = 600) {
    const out = [], pts = this.route.pts, end = this.s + ahead;
    for (let i = this.idx; i < pts.length && pts[i].s <= end; i += step) out.push(pts[i]);
    return out;
  }
}

function signalled(sig, dir, s0) { return sig.some((x) => x.dir === dir && x.s >= s0); }

// event kinds by what the monitor does with them (Whitmore's lists are as they always were)
const NEAR_WM = ['turn', 'emerge', 'bend', 'rb'];
const NEAR_KENT = ['turn', 'emerge', 'bend', 'rb', 'cross', 'mini', 'merge'];
const MARK_WM = ['turn', 'emerge', 'rb'];
const MARK_KENT = ['turn', 'emerge', 'rb', 'mini'];
const WAIT_WM = ['lights', 'zebra', 'emerge', 'rb'];
const WAIT_KENT = ['lights', 'zebra', 'emerge', 'rb', 'cross', 'mini', 'merge', 'stop', 'pullright', 'turn'];
const MANOEUVRES = ['turn', 'emerge', 'cross', 'mini', 'rb', 'merge', 'diverge', 'laneChange', 'stop', 'pullright'];
// the directions said one at a time (not the stops and pull-ups: their zones key off e.said); a junction
// direction (LANE_THEN) with a lane change in the 30 m beyond it says the change on its end
const DIRECTIONS = ['turn', 'emerge', 'cross', 'mini', 'rb', 'merge', 'diverge', 'laneChange'];
const LANE_THEN = ['turn', 'emerge', 'cross', 'mini'];
const doneAt = (e) => (e.kind === 'rb' ? e.exitS : e.lineS ?? e.s); // where the car is past it
const leadOf = (e) => (e.kind === 'pullup' || e.kind === 'stop' ? 95 : e.kind === 'rb' ? 75 : 65); // how far ahead it is given (m)
const TALK_ANYWAY = ['stop', 'pullright', 'baypark', 'pullup', 'parallel']; // the examiner still asks for these during independent driving
const SATNAV = ['turn', 'emerge', 'cross', 'mini', 'rb', 'merge', 'diverge'];
/** a person touching the car's body (its box, with a hand's width to spare) */
function touching(car, p) {
  const fx = Math.sin(car.heading), fz = Math.cos(car.heading), dx = p.x - car.pos.x, dz = p.z - car.pos.z;
  return Math.abs(dx * fx + dz * fz) < car.model.length / 2 && Math.abs(dx * fz - dz * fx) < car.model.width / 2;
}
// every arc length an event carries, for a route that takes over part way along another (reroute,
// spliceRoute). laneChangeS was not among them: a roundabout met after a reroute kept its "change lane
// from here" at the new route's own zero, so the learner looked for its gap from wherever it was.
const S_KEYS = ['s', 'lineS', 'entryS', 'exitS', 'signalLeftS', 'stopS', 'endS', 'laneChangeS', 'sayS', 'revS'];
/** where a manoeuvre's own signalling is over (moving off after a stop signals for another 15-20 m) */
const endOf = (e) => (e.kind === 'rb' ? e.exitS + 8 : e.kind === 'diverge' ? e.s + 110 : e.kind === 'laneChange' ? e.s + 24 : e.kind === 'stop' ? e.s + 30 : e.kind === 'pullright' ? e.stopS + 40 : (e.lineS ?? e.s) + 12);
const FRONT = 2; // m from the middle of the car to its front bumper (a Polo is 4.07 m long)
/**
 * Directions in DVSA's words (DT1 section 14 test wordings): "At the end of the road turn left,
 * please", "Take the next road on the right, please", "At the roundabout turn left please (it is the
 * first exit)", "... follow the road ahead (it is the second exit)", "Pull up on the left at a safe
 * place, please", the angled start and the reverse right. Lane advice stays on the end.
 */
function dt1Text(e, test) {
  const lane = (e.text || '').match(/ Use the [a-z-]+ lane\./)?.[0] || '';
  switch (e.kind) {
    case 'turn': return e.dir === 'none' ? e.text : `Take the ${['next', 'second', 'third'][(e.nth || 1) - 1]} road on the ${e.dir}, please.`;
    case 'emerge': return e.dir === 'none' ? 'At the end of the road, go straight ahead, please.' : `At the end of the road turn ${e.dir}, please.`;
    case 'rb': { const ord = ORDW[e.exit - 1] || `${e.exit}th`; return `At the roundabout ${e.dir === 'left' ? 'turn left please' : e.dir === 'right' ? 'turn right please' : 'follow the road ahead'} (it is the ${ord} exit).${lane}`; }
    case 'stop': return test ? (e.angled ? 'Pull up on the left just before you get to the next parked car, please.' : 'Pull up on the left at a safe place, please.') : e.text;
    case 'pullright': return test ? 'Pull up on the right when it is safe to do so, please.' : e.text;
    case 'baypark': return test ? `At the end of the road turn ${e.dir === 'right' ? 'right' : 'left'} into the test centre car park, please. I would like you to drive forward into a convenient parking bay, either to the left or the right. Finish within one of the bays.` : e.text;
    case 'parallel': return e.text;
    case 'pullup': return test ? 'Pull up on the left at a safe place, please.' : e.text;
  }
  return e.text;
}
const ORDW = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh'];

/** where each via point falls along a Kent route (arc length), for rerouting from the ones not reached */
function viaPositions(route) {
  return (route.viaXZ || []).map((P) => {
    let best = 0, bd = Infinity;
    for (const q of route.pts) { const d = (q.x - P.x) ** 2 + (q.z - P.z) ** 2; if (d < bd) { bd = d; best = q.s; } }
    return best;
  });
}

/** A soft blue line on the road along the lesson route. */
function guideLine(pts, heightAt = null, events = null) {
  return buildGuideRibbon(pts, heightAt, events);
}

// ---------- dev: a careful driver, to prove a clean drive scores zero faults ----------
/**
 * Returns { input, indicator, mirror } for one frame. state is a scratch object kept by the caller.
 * Drives the lane, signals and checks mirrors before every event, stops for red, the zebra,
 * give-way lines and roundabout traffic, and pulls up at the end.
 */
export function carefulDriver(run, car, st, bad = null) {
  const o = run.kent ? carefulKent(run, car, st, bad || {}) : careful(run, car, st, bad || {});
  if (bad?.noSignals) o.indicator = null;
  if (bad?.noMirrors) o.mirror = false;
  // the learner car has a real gearbox: turn "go this fast" into clutch, gears, pedals and the handbrake (pedals.js)
  if (car.drive) o.input = (car.drive.kind === 'manual' ? pedalsManual : pedalsAuto)(run, car, st, o, bad || {});
  return o;
}
function careful(run, car, st, bad) {
  const pts = run.route.pts, s = run.s, v = car.vF, mph = Math.abs(v) * MPH;
  st.t = (st.t || 0) + 1 / 60;
  const out = { input: { up: false, down: false, brake: false, steer: 0, run: false, fastSteer: true }, indicator: null, mirror: false, want: 0 };
  if (!st.ready) {
    // mirrors, signal right, wait a moment, go
    st.ready = st.t > 1.5;
    if (st.t > 0.2 && !st.mirrored) { st.mirrored = true; out.mirror = true; }
    out.indicator = 'right';
    return out;
  }
  const limit = run.world.speedLimitAt(car.pos.x, car.pos.z);
  let want = ((limit - 3) * (bad.speed || 1)) / MPH;
  if (s < 25) out.indicator = 'right';
  for (const e of run.events) {
    const ref = e.kind === 'rb' ? e.entryS : e.s;
    const ahead = ref - s;
    if (['turn', 'emerge', 'rb', 'pullup'].includes(e.kind)) {
      if (ahead < 95 && ahead > 0 && !e.botMirror) { e.botMirror = true; out.mirror = true; }
      const dir = e.kind === 'pullup' ? 'left' : e.dir;
      if (dir && dir !== 'none' && ahead < 70 && ahead > (e.kind === 'pullup' ? -60 : -6)) out.indicator = dir;
    }
    if (['turn', 'emerge', 'bend'].includes(e.kind) && ahead < 30 && ahead > -10) want = Math.min(want, 11 / MPH);
    if (e.kind === 'rb' && ahead < 35 && s < e.entryS + 40) want = Math.min(want, 13 / MPH);
    if (e.kind === 'emerge' && !bad.noStops) {
      const toLine = e.lineS - s;
      if (toLine < 25 && toLine > 0 && !e.botStopped) want = Math.min(want, Math.max(0, toLine - 1.5) * 0.6);
      if (toLine < 3 && mph < 0.5) e.botStopped = true;
      if (e.botStopped && s < e.s + 6) want = Math.min(want, 7 / MPH);
    }
    if (e.kind === 'rb') {
      const toLine = e.entryS + 1.7 - s;
      if (toLine > -0.5 && toLine < 12 && run.rbConflict({ pos: posAtS(run, e.entryS + 1.7) }, 32, e.node)) want = Math.min(want, Math.max(0, toLine - 1.5) * 0.6);
    }
    if (!bad.runReds && ((e.kind === 'lights' && run.world.lights.state !== 'green') || (e.kind === 'zebra' && run.world.zebra.busy))) {
      const toLine = e.s - s;
      if (toLine > -0.5 && toLine < 35) want = Math.min(want, Math.max(0, toLine - 1.5) * 0.6);
    }
    if (e.kind === 'pullup') {
      const toEnd = e.s - 12 - s;
      if (toEnd < 40) want = Math.min(want, Math.max(0, toEnd) * 0.35);
    }
    if (e.kind === 'baypark') {
      const toEnd = e.s - 0.9 - s;
      if (toEnd < 30) want = Math.min(want, toEnd > 0.35 ? Math.max(1.2, toEnd * 0.55) : 0);
    }
  }
  // keep a safe gap to traffic ahead in my lane
  const fx = Math.sin(car.heading), fz = Math.cos(car.heading);
  for (const c of run.world.traffic?.cars || []) {
    const dx = c.x - car.pos.x, dz = c.z - car.pos.z, along = dx * fx + dz * fz, lat = Math.abs(dx * fz - dz * fx);
    if (along > 0 && along < 60 && lat < 2.2) want = Math.min(want, Math.max(0, Math.min(c.v, (along - 10) * 0.5)));
  }
  // emergency stop: brake hard, then mirrors and away
  if (run.estop?.state === 'braking') { out.input.down = car.vF > 0.5; out.input.brake = car.vF <= 0.5; return out; }
  if (run.estop?.state === 'done' && !st.afterStop) { st.afterStop = st.t; }
  if (st.afterStop && st.t - st.afterStop < 1.5) { if (!st.estopMirror) { st.estopMirror = true; out.mirror = true; } out.input.brake = true; return out; }
  // steering: pure pursuit on the lane centre (slightly toward the kerb when pulling up)
  const look = Math.min(pts.length - 1, run.idx + 4 + Math.round(Math.abs(v) / 2.5));
  const p = pts[look];
  const want_h = Math.atan2(p.x - car.pos.x, p.z - car.pos.z);
  let d = want_h - car.heading;
  d = Math.atan2(Math.sin(d), Math.cos(d));
  out.input.steer = THREE.MathUtils.clamp(-d * 2.2, -1, 1);
  if (v < want - 0.4) out.input.up = true;
  else if (v > want + 0.6) out.input.down = true;
  if (want < 0.05 && v < 0.6) { out.input.up = false; out.input.down = false; out.input.brake = true; }
  out.want = want;
  return out;
}
// ---------- the careful driver on the Kent roads ----------
const A_LAT = 2.2;   // m/s2 sideways in bends: an unhurried driver
const BRAKE = 2.2;   // m/s2 to stop at a line
const PARK_LOOK = 30; // how far ahead a run of parked cars on our side is looked for, to give way at (m): room to stop from 20 mph
const PLAN = 1.6;    // m/s2 to slow for a bend or a lower limit ahead
/** the speed the careful driver plans for each point: the limit less 3 mph, slower for bends, rings, manoeuvres and the car park */
function speedPlan(run, bad) {
  const pts = run.route.pts, n = pts.length, v = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    // (20 past parked cars: a hazard, and the bot weaved at 25 mph through the move out round them)
    const p = pts[i], lim = p.park ? 6 : p.parked ? Math.min(20, p.road?.limit ?? 30) : p.road?.limit ?? 30;
    let w = ((lim - 3) * (bad.speed || 1)) / MPH;
    if (p.rb) w = Math.min(w, 20 / MPH);
    if (p.man) w = Math.min(w, 14 / MPH);
    const a = pts[Math.max(0, i - 2)], b = pts[Math.min(n - 1, i + 2)];
    if (i > 1 && i < n - 2) {
      const h1 = Math.atan2(p.x - a.x, p.z - a.z), h2 = Math.atan2(b.x - p.x, b.z - p.z);
      let dh = Math.abs(h2 - h1); if (dh > Math.PI) dh = 2 * Math.PI - dh;
      const k = dh / Math.max(0.5, b.s - a.s);
      if (k > 1e-4) w = Math.min(w, Math.max(2.2, Math.sqrt(A_LAT / k)));
    }
    v[i] = w;
  }
  for (let i = n - 2; i >= 0; i--) v[i] = Math.min(v[i], Math.sqrt(v[i + 1] ** 2 + 2 * PLAN * Math.max(0, pts[i + 1].s - pts[i].s)));
  return v;
}
const stopIn = (d) => Math.sqrt(2 * BRAKE * Math.max(0, d)); // the speed that stops in d metres
/** the speed that keeps a safe gap g (m) behind something going lv m/s */
const followAt = (g, lv) => Math.max(0, Math.min(stopIn(g - 1), lv + Math.max(0, g - 4) * 0.35));

function carefulKent(run, car, st, bad) {
  const pts = run.route.pts, s = run.s, v = car.vF, mph = Math.abs(v) * MPH, dt = 1 / 60, w = run.world;
  const half = car.model.length / 2;
  st.t = (st.t || 0) + dt;
  const out = { input: { up: false, down: false, brake: false, steer: 0, run: false, fastSteer: true }, indicator: null, mirror: false, want: 0 };
  if (st.route !== run.route) { st.route = run.route; st.plan = speedPlan(run, bad); }
  const fx = Math.sin(car.heading), fz = Math.cos(car.heading);
  const traffic = w.traffic?.cars || [];

  // emergency stop: brake hard, then mirrors and away (as in Whitmore)
  if (run.estop?.state === 'braking') { out.input.down = car.vF > 0.5; out.input.brake = car.vF <= 0.5; return out; }
  // lost (off the route): stop and wait for the new route rather than cut across country to the old one
  if (run.dist > 14) { out.input.down = car.vF > 0.5; out.input.brake = car.vF <= 0.5; return out; }

  // moving off (the start, after a pull-up, an emergency stop or the manoeuvre): mirrors, signal, go
  if (!run.moved) {
    if (run.drill && run.drill !== 'creep') st.off = null; // a drill first: the mirrors and signal come after it
    if (!st.off) st.off = { t: st.t, mirrored: false, s: null };
    const since = st.t - st.off.t;
    if (since > 0.2 && !st.off.mirrored) { st.off.mirrored = true; out.mirror = true; }
    out.indicator = run.afterStop ? null : 'right';
    // (after pulling up on the right, the lane to go back into is the one on my left, a lane's width away:
    // a car coming up it 4 m to the side was not looked for, and the learner moved off and steered back
    // across into one doing 26 mph (Burgess Hill seed 2))
    const fromRight = run.events.some((e) => e.kind === 'pullright' && e.phase === 'done' && Math.abs(e.stopS - s) < 30);
    const behind = traffic.some((c) => { const dx = c.x - car.pos.x, dz = c.z - car.pos.z, al = dx * fx + dz * fz, lat = dx * fz - dz * fx; return al < 0 && al > -Math.max(45, c.v * 6) && lat > -3.5 && lat < (fromRight ? 8 : 3.5) && c.v > 2; })
      // pulling out round a parked car (or back across from the right) puts us in the other lane for a moment
      || (run.events.some((e) => (e.kind === 'stop' && e.angled && e.done && Math.abs(e.s - s) < 25) || (e.kind === 'pullright' && e.phase === 'done' && Math.abs(e.stopS - s) < 30))
        // (an oncoming car that has stopped to let us out is not moving: go. After 8 s only one that
        // will be here within six seconds holds us, and after 40 nothing does: a road that busy never
        // clears. It was nothing at all after 8 s, and on the Moving off lesson the learner swung out
        // round the parked car into the path of one doing 27 mph, which stopped touching it.)
        && since < 40
        // only oncoming traffic on THIS road (within ±8 m laterally and on the same deck), not
        // cars on parallel streets or viaducts hundreds of metres sideways
        && traffic.some((c) => { const dx = c.x - car.pos.x, dz = c.z - car.pos.z, al = dx * fx + dz * fz, lat = dx * fz - dz * fx; return al > -5 && al < 70 && lat > (fromRight ? -4 : -8) && lat < (fromRight ? 8 : 3.5) && Math.abs((c.deck || 0) - (run.world.traffic?.me?.deck || 0)) <= 2.5 && c.fx * fx + c.fz * fz < -0.5 && c.v > 3 && (since < 8 || al / c.v < 6); }));
    // Still looking once the handbrake is off: a manual takes a few seconds to find the bite, and a
    // car that was nowhere when the look was taken is two seconds off by the time the wheels turn.
    // So is one coming the other way out on the centre line, round cars parked on its side: the
    // learner moved off from the kerb into it (Stoke seed 6).
    const closing = traffic.some((c) => {
      const dx = c.x - car.pos.x, dz = c.z - car.pos.z, al = dx * fx + dz * fz, lat = dx * fz - dz * fx, dot = c.fx * fx + c.fz * fz;
      if (dot > 0.7) return c.v > 3 && al < -3 && al > -35 && Math.abs(lat) < 3.5 && (-al - 4) / c.v < 3.5;
      return dot < -0.5 && c.v > 1 && al > 0 && al < 35 && lat > -3 && lat < 2;
    });
    if (since < 1.5 || (behind && st.off.s == null) || (closing && since < 60)) { out.input.brake = true; steerKent(run, car, out, bad, 0); if (st.debug) st.dbg = { plan: 0, events: since, traffic: behind ? 1 : 0 }; return out; }
    if (st.off.s == null) { st.off.s = s; out.mirror = true; } // one last look as we go
  } else if (st.off) { if (st.off.s == null || s > st.off.s + 15) st.off = null; else out.indicator = run.afterStop ? null : 'right'; }

  const plan = st.plan;
  let want = plan[Math.min(pts.length - 1, run.idx + 1)];
  if (bad.speed) want = Math.max(want, plan[run.idx]); // the over-speeder doesn't plan ahead either
  let reverse = false, revInto = false, legSeen = false, parIn = null;
  // on the last leg of a car park course (every leg boundary passed, and that leg is a reversing one)
  const lastLeg = run.route.pts[run.idx]?.rev && !run.events.some((q) => q.kind === 'leg' && !q.passed);
  // let go of a lane hold (laneGap): one more look in the mirror as the car moves across
  if (run.botHoldS != null && run.s - run.botHoldS >= 1) { run.botHoldS = null; out.mirror = true; }

  for (const e of run.events) {
    const ref = e.kind === 'rb' ? e.entryS : e.lineS ?? e.s;
    const ahead = ref - s;
    if (ahead > 260) break;
    // mirrors before every manoeuvre, once
    if (MIRROR_BEFORE.includes(e.kind) && ahead < (e.kind === 'laneChange' ? 15 : e.kind === 'diverge' ? 60 : 95) && ahead > -5 && !e.botMirror) { e.botMirror = true; out.mirror = true; }
    if (e.kind === 'laneChange' && ahead < 1 && ahead > -6 && !e.botMirror2) { e.botMirror2 = true; out.mirror = true; } // and again as the car starts across
    // signals: the window each manoeuvre wants
    const sig = signalFor(e, s);
    if (sig && !out.indicator) out.indicator = sig;
    // pulling up alongside the car in front of a parking space, and waiting there to back in: signal left
    // (until it does move back: the leg counts as passed at the first creep in reverse, and with a car
    // close behind the autopilot waits there for it to go round, which it does for a learner signalling)
    if (e.kind === 'parallel' && e.legs && !e.pp?.moved && ahead < 80 && !out.indicator) out.indicator = 'left';
    switch (e.kind) {
      case 'emerge': case 'cross': {
        // creep to the line slow enough to look properly, then wait for a gap
        const toLine = e.lineS - s - half;
        if (e.botStop == null) e.botStop = !!w.net.nodes.get(e.node)?.stop; // a STOP line: always stop
        if (e.botStop && !e.botStopped && toLine < 30 && toLine > -2) { want = Math.min(want, stopIn(toLine - 0.4)); if (toLine < 1.8 && Math.abs(v) < 0.2) e.botStopped = true; if (!e.botStopped) { e.botGo = false; break; } }
        if (toLine < 30 && toLine > -2 && !e.botGo) {
          want = Math.min(want, Math.max(4 / MPH, stopIn(toLine - 0.5) * 0.9), toLine < 12 ? 5 / MPH : Infinity);
          // wait for a gap, and for room on the far side: never stop with the nose out in the main road
          const room = boxClear(run, car, e.lineS, e.lineS + 22);
          // The gap it waits for: six seconds, then four once it has stood at the line half a minute and
          // three after a minute. A learner who never takes a safe gap is marked for undue hesitation, and
          // three seconds is still more than the 2.5 the examiner calls pulling out in front of someone.
          if (toLine < 3 && Math.abs(v) < 0.2 && e.botLineT == null) e.botLineT = st.t;
          const stood = e.botLineT == null ? 0 : st.t - e.botLineT, gap = stood > 60 ? 3.2 : stood > 30 ? 4.2 : 6;
          if (!bad.noStops && toLine < 14 && (run.majorBusy(e, car, gap, 50) || !room)) want = Math.min(want, stopIn(toLine - 1.2)); // the front a car's nose short of the line
          if (toLine < 1.6 && room && !run.majorBusy(e, car, gap, 50)) e.botGo = true;
          if (bad.noStops) e.botGo = toLine < 0.8;
        }
        // gone, but then held up at the mouth (a car crossing in front) before the car is clear of
        // the line: the gap it went for is old by now, so look again before carrying on into the main
        // road. Only once it has actually been standing a while: moving off is slow too, and a look
        // on every slow frame held the learner at a busy crossroads for the whole watchdog, waiting
        // for a gap no busy road ever offers (Driveuk seed 1).
        if (e.botGo && !bad.noStops && toLine > -4 && toLine < 1.6) {
          if (Math.abs(v) > 0.3) e.botStillT = null; else if (e.botStillT == null) e.botStillT = st.t;
          // (three quarters of a minute of looking again and it settles for a little less: 2.7 s
          // at the nose is still outside the 2.5 the examiner calls pulling out in front of someone)
          const again = e.botAgainT == null ? 0 : st.t - e.botAgainT, ak = again > 45 ? 0.9 : 1, was = want;
          if (e.botStillT != null && st.t - e.botStillT > 1.5 && run.majorBusy(e, car, 3.5 * ak, 35)) want = 0;
          // and keep looking until the nose is at the line, where the examiner looks: a car coming off
          // the mini roundabout next door (not yet heading for this junction when the gap was judged)
          // met the nose 0.3 s away (Milton Keynes seed 4; Manchester seed 6 in Driving City). Wait for
          // that car only, then carry on: going back to waiting for a whole new gap lost every one at
          // Driveuk's busy crossroads.
          if (toLine > 0.05) {
            const tNose = (Math.sqrt(v * v + 3 * toLine) - Math.max(0, v)) / 1.5; // moving off at ~1.5 m/s/s
            // if still well short of the line, ease up to 0.7 m behind it (still clear of turning
            // traffic sweeping across narrow mouths) rather than holding 1.5 m back where tNose
            // adds over a second to every gap needed (Whitmoor Lane -> Blanchards Hill)
            if (run.majorBusy(e, car, 3 * ak + tNose, 45)) want = toLine > 0.8 ? Math.min(want, stopIn(toLine - 0.7)) : 0;
          }
          if (want === 0 && was > 0 && e.botAgainT == null) e.botAgainT = st.t;
        }
        if (bad.noStops && toLine < 30 && toLine > -2) want = Math.max(want, 16 / MPH);
        break;
      }
      case 'mini': {
        if (ahead < 25 && ahead > -3) want = Math.min(want, 9 / MPH);
        // The gap it waits for: four seconds, a little over three once it has stood there twelve, and
        // under three after thirty (as at a give-way line above, and sooner: here the arms take turns).
        // Held to four, the learner stood at the double mini roundabout on Warstock Lane for two minutes
        // while the cross traffic came through three seconds apart, and a 14.5 minute test took 17.4
        // (Birmingham seed 4).
        if (ahead < 12 && ahead > 0 && Math.abs(v) < 0.2 && e.botLineT == null) e.botLineT = st.t;
        const stood = e.botLineT == null ? 0 : st.t - e.botLineT, gap = stood > 30 ? 2.8 : stood > 12 ? 3.3 : 4;
        if (ahead < 12 && ahead > 0 && run.majorBusy(e, car, gap, 30)) want = Math.min(want, stopIn(ahead - half - 1));
        break;
      }
      case 'turn': {
        // turning right across the oncoming lane: wait for a gap before the turn
        if (e.dir === 'right' && ahead < 40 && ahead > -2 && !e.botGo) {
          // (patience, as the traffic has it: a driver who has waited 20 s takes a 4 s gap, after 40 s a 2.5 s one.
          // Held to 6 s, the learner sat at Coventry's test-centre lights for the two-minute watchdog while a
          // stream of cars came the other way 3 s apart)
          const waited = e.botWaitT != null && Math.abs(v) < 0.5 ? st.t - e.botWaitT : 0;
          const busy = oncoming(run, car, e, waited > 40 ? 2.5 : waited > 20 ? 4 : 6);
          // (at lights, the wait is in the junction, past the stop line: the cars coming the other way have the same
          // green, and the gap comes when their light changes. Waiting at the line, the learner sat through cycle
          // after cycle at Coventry's test-centre lights while a stream came through on every green)
          const atLights = run.events.some((q) => q.kind === 'lights' && (q.lineS ?? q.s) > e.s - 25 && (q.lineS ?? q.s) < e.s);
          if (busy) { want = Math.min(want, stopIn(ahead - (atLights ? 1.5 : 6) - half)); if (e.botWaitT == null && Math.abs(v) < 0.5) e.botWaitT = st.t; }
          else if (ahead < 8) e.botGo = true;
        }
        // Gone, and then stopped again before it is across: the gap it went for was a standing queue,
        // which counts for nothing once the queue moves. So it looks again, and stays where it is
        // while anything is still coming. Having decided once, it used to set off into whatever was
        // there: stopped with its nose in the oncoming lane, it let two cars round it and drove into
        // the third (Mill Hill seed 2). The oncoming cars are judged against the way the road ran
        // up to the turn, not the way the car points now, which is part of the way round.
        else if (e.dir === 'right' && e.botGo && ahead > -8 && Math.abs(v) < 0.5 && oncoming(run, car, e, 4, 60, headingAtS(run, e.s - 15))) {
          // (at lights, still short of the line when the gap closed: on into the junction to wait there, where the
          // next change of the lights gives the gap. Held at the line, the learner waited through every green at
          // Coventry's test-centre lights, and every red held it at the line again)
          const lightsAhead = run.events.some((q) => q.kind === 'lights' && (q.lineS ?? q.s) > s - 1 && (q.lineS ?? q.s) < e.s && w.signals?.stateFor(q.group, car.heading) === 'green');
          want = lightsAhead && ahead > 2 + half ? Math.min(want, stopIn(ahead - 1.5 - half)) : 0;
        }
        break;
      }
      case 'rb': {
        const toLine = e.entryS - s - half;
        // (lesson-check's hurried driver: onto the ring and round it at 18 mph without waiting for a gap)
        if (bad.rbRush) { if (toLine < 40 && s < e.exitS) want = Math.min(want, 18 / MPH); break; }
        // moving over to the right-hand lane for the ring (the approach flares to two): not into a car
        // alongside in it -- on the Kent mock test the learner moved across into one (seed 1)
        if (e.approachLane > 1 && s > e.laneChangeS - 5 && s < e.entryS && run.carLane(run.route.pts[run.idx]) < e.approachLane) want = Math.min(want, laneGap(run, car, { dir: 'right' }, want));
        if (toLine < 40 && s < e.entryS + 5) want = Math.min(want, 13 / MPH);
        if (!e.botGo && toLine < 25) {
          // keep looking right until the front is over the line
          const p = posAtS(run, e.entryS + 1.7);
          if (run.rbConflict({ pos: p }, 32, e.rb) || ringEntering(run, e, car, toLine - 0.3 > (v * v) / 8)) want = Math.min(want, stopIn(toLine - 2.5)); // the front well short of the ring lane (the approach comes in at a slant)
          else if (toLine < -1) e.botGo = true;
        }
        // Gone, then stopped again with only the nose on the ring (for a car crossing in front): the gap
        // it went for has closed by now, so it looks right again before moving. Without this it let one
        // car by and drove on into the next, doing 30 mph four lengths behind it (Coventry seed 6, the
        // Exhall interchange).
        else if (e.botGo && toLine > -5 && Math.abs(v) < 1 && run.rbConflict({ pos: posAtS(run, e.entryS + 1.7) }, 32, e.rb)) want = 0;
        if (e.exit >= 2 && s > e.signalLeftS - 10 && s < e.exitS && !e.botExitMirror) { e.botExitMirror = true; out.mirror = true; }
        break;
      }
      case 'lights': {
        if (bad.runReds || e.botGo) break;
        const toLine = e.lineS - s - half;
        if (toLine > -0.5 && toLine < 60) {
          // standing at the line already (held there by the queue beyond it, nose a hand's width over)
          // is not "too close to stop": the amber then let it go, and it followed the queue across on
          // the red that came next (Warrington seed 2)
          const standing = v < 1.5 && w.signals.stateFor(e.group, car.heading) !== 'green';
          if (standing || w.signals.isStop(e.group, car.heading, toLine, Math.max(0, v))) want = Math.min(want, stopIn(toLine - 0.5));
          else if (w.signals.stateFor(e.group, car.heading) !== 'green') e.botGo = true; // amber and too close to stop: keep going
          // and only into the junction if there's room to come out the other side (don't block the box)
          if (!e.crossing && toLine < 25 && !boxClear(run, car, e.lineS, e.lineS + 30)) want = Math.min(want, stopIn(toLine - 0.5));
        }
        break;
      }
      case 'zebra': {
        if (bad.runReds) break;
        const toLine = e.lineS - s - half;
        // Someone on it or waiting: stop at the line -- while there is still room to, by the same
        // measure the examiner uses (LessonRun: braking at 4 m/s/s). For someone who reaches the
        // kerb as the nose reaches the line there is not, and braking then only stops the car on the
        // stripes, in their way, which is worse than having gone: so it goes, as a driver would, and
        // they cross behind it.
        if (toLine > -0.5 && toLine < 40 && w.trafficSystem.crossingBusy(e.key) && (e.botZebra || toLine - (v * v) / 8 > -0.5)) { e.botZebra = true; want = Math.min(want, stopIn(toLine - 0.5)); }
        break;
      }
      case 'merge': {
        // find a gap: if a car on the main road would be alongside where we join, ease off and slot in behind it
        if (ahead < 120 && ahead > -10) want = Math.min(want, mergeGap(run, car, e, want));
        break;
      }
      case 'laneChange': {
        // ...and for as long as the car is still not in that lane: the check used to end 15 m past the
        // point, and a bot still held out by a car alongside then steered across into it (Stoke seed 4:
        // moving left for a slip road, it side-swiped the car it had been waiting for)
        if (ahead < 40 && (ahead > -15 || (ahead > -90 && run.carLane(run.route.pts[run.idx]) !== e.toLane))) want = Math.min(want, laneGap(run, car, e, want));
        break;
      }
      case 'stop': {
        if (!e.done && ahead < 90 && ahead > -20) want = Math.min(want, stopIn(e.s - s));
        break;
      }
      case 'pullright': {
        if (!e.phase && ahead < 90) {
          // and nobody coming up on the right either: the move across is into their lane. On the
          // Canterbury mock test (seeds 5 and 6) the learner moved over into a car passing at 25 mph.
          // Nor into a queue standing in that lane, facing it: "when it is safe to do so" is not while
          // the kerb it is making for has a line of cars waiting to come past. oncoming() only sees
          // moving cars, so the learner crossed in front of a standing queue, stopped nose to nose with
          // it and did its reverse there -- a minute and a half of everyone waiting on everyone, and a
          // 15.7 minute route driven in 19 (London seed 1). It waits for the lane to empty, but not for
          // ever: a queue that has not moved in 45 s is not going to, and the test has to go on.
          const queue = ahead > 0 && ahead < 30 && facingQueue(run, car, e);
          if (queue && e.botQueueT == null) e.botQueueT = st.t;
          if (ahead > 0 && ahead < 30 && (oncoming(run, car, e, 11, 90) || behindRight(run, car, 6) || (queue && st.t - e.botQueueT < 45))) want = Math.min(want, stopIn(ahead - 2));
          want = Math.min(want, stopIn(e.stopS - s));
        }
        if (e.phase === 'stopped' || e.phase === 'reversing') {
          // look round, then reverse about two car lengths and stop
          if (!e.botRevMirror) { e.botRevMirror = true; out.mirror = true; e.botRevT = st.t; }
          if (!e.botRevDone && s <= e.at - e.reverse + 0.6) e.botRevDone = true;
          if (!e.botRevDone && st.t - e.botRevT > 0.8) reverse = true;
          else want = 0;
        }
        break;
      }
      case 'parallel':
        if (e.legs) { if (lastLeg) { if (e.pp?.phase !== 'done') parIn = e; else want = 0; } break; } // the parking practice on the road: back into the space (parallelKent)
        if (e.course) { if (lastLeg) { if (s < e.s - 0.4) revInto = true; else want = 0; } break; } // the last leg of the car park course: back into the space
      // falls through: a parallel end with no reversing leg is pulled up at like a pull-up
      case 'pullup': if (ahead < 45) want = Math.min(want, Math.max(0, ahead - 12) * 0.35); break;
      case 'baypark':
        if (!e.reverse) { if (e.s - s < 30) want = Math.min(want, stopIn(e.s - 0.25 - s)); break; }
        if (lastLeg) { if (s < e.s - 0.4) revInto = true; else want = 0; } // the last leg: back into the bay, and stop there
        break;
      case 'leg': {
        // only the leg being driven: up to its end, stop, look round (and wait while a manoeuvre is judged), then the other way
        if (e.passed || legSeen) break;
        legSeen = true;
        const backing = !!e.rev; // the leg that ends here is a reversing one
        if (!e.botT) {
          if (!backing && e.s - s < 30) want = Math.min(want, stopIn(e.s - 0.2 - s));
          if (backing && s < e.s - 0.4) revInto = true;
          if (s > e.s - 0.6 && Math.abs(car.vF) < 0.2) { e.botT = st.t; if (e.nextRev) out.mirror = true; }
          else if (backing && s >= e.s - 0.4) want = 0;
        } else if (st.t - e.botT > (e.task ? 1.8 : 0.9) && (!e.task || e.done)) { if (e.nextRev) revInto = true; else want = Math.min(want, 1.6); }
        else want = 0;
        break;
      }
    }
  }
  // backing into the space: not with a car close behind (traffic follows the learner into the street
  // and stops behind it; reversing then backed into one, Manchester seed 15). Wait for it to go round.
  // Before setting off back, nobody within 20 m behind (one standing there goes round a learner
  // signalling left; one coming up stops well short of one reversing, traffic.js MANOEUVRE_GAP); once
  // going, only someone in the way stops it. And a look round just before it moves.
  if (parIn) {
    const pp = parIn.pp || (parIn.pp = { phase: 'back' });
    if (pp.phase !== 'done' && !clearBehind(run, car, pp.moved ? 3 : 15)) { want = 0; pp.lookT = null; }
    else if (!pp.moved && pp.lookT == null) { pp.lookT = st.t; out.mirror = true; want = 0; }
    else if (!pp.moved && st.t - pp.lookT < 0.8) want = 0;
    else { parallelKent(car, out, parIn); if (pp.phase !== 'done') return out; want = 0; }
  }
  if (reverse) return reverseKent(run, car, out);
  if (revInto) return reverseKent(run, car, out, 2.6); // backing along the path ahead of us in s: the reversing leg into the bay
  // nose to nose with someone who can't back off (another car behind them): reverse a few metres
  if (st.backOff) {
    // clearBehind was true when the reverse was decided, which is not the same as it being true now:
    // traffic closes in behind a stopped car, and reversing on without looking again put the learner
    // into one at Mill Hill (735.4,277.1). Look every frame, and brake instead when the room is gone.
    if (run.s > st.backOff.to && st.t - st.backOff.t < 4 && clearBehind(run, car, 1.5)) return reverseKent(run, car, out);
    if (st.t - st.backOff.t < 10) { out.input.brake = true; steerKent(run, car, out, bad, 0); return out; }
    st.backOff = null;
  }
  // Meeting traffic at parked cars: the route ahead moves out round them, and the side with the
  // obstruction gives way (Highway Code 155): wait short of the run while a car is coming the
  // other way through it or towards it, then go; once in the run, carry on through.
  if (run.kent) {
    const pk = run.parkedAhead(car);
    if (pk?.coming) want = Math.min(want, stopIn(pk.dStart - half - 1.5));
  }
  // Meeting: a car coming the other way, or standing, out on the centre line -- out round the
  // parked cars on its side -- leaves no room at my lane's centre. Ease left as far as my lane
  // allows, as the traffic does, rather than stop and wait on a queue that is waiting on something
  // else (Driveuk, every route, once the streets had parked cars). Not while I am out round parked
  // cars myself: left is where they are. The path test below is told about it, or it would stop
  // me for a car I am about to clear, and an ease only happens to a car that is moving.
  // Not near a junction or a manoeuvre either: easing left while turning left at the test centre
  // put the car on the pavement (Coventry).
  let meetOff = 0;
  const nearEv = run.kent && run.events.some((e) => e.kind !== 'bend' && Math.abs((e.lineS ?? e.entryS ?? e.stopS ?? e.s) - s) < (e.kind === 'baypark' || e.kind === 'pullup' ? 90 : 35));
  // (nor where the road ahead bends: the turn into a car park is no event, and the ease put the car
  // on the pavement there)
  const bendAhead = run.kent && (() => { const hd = (i) => { const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)]; return Math.atan2(b.x - a.x, b.z - a.z); }; let d = hd(idxAtS(pts, s + 22)) - hd(run.idx); d = Math.atan2(Math.sin(d), Math.cos(d)); return Math.abs(d) > 0.3; })();
  if (run.kent && !nearEv && !bendAhead && pts[run.idx] && !pts[run.idx].parked && !pts[run.idx].rb) {
    const w = run.world.net.ways.get(pts[run.idx].way);
    const room = w && !w.oneway ? Math.max(0, w.halfW - Math.abs(run.world.net.laneOffset(w, 1)) - car.model.width / 2 - 0.25) : 0;
    if (room > 0.1) {
      let need = 0;
      for (const c of traffic) {
        const dx = c.x - car.pos.x, dz = c.z - car.pos.z, al = dx * fx + dz * fz, latC = dx * fz - dz * fx; // latC + = left of me
        if (al < -1 || al > 25 || latC > 0 || latC < -3.2) continue;
        // oncoming or stopped across the road, never a same-way car queued ahead in our own lane
        // (easing left behind our own queue pushed lat > 0.5 m so traffic behind tried to overtake)
        const cosC = c.fx * fx + c.fz * fz;
        if (!(cosC < -0.5 || (c.v < 0.5 && cosC < 0.5))) continue;
        const cw = Math.min(1.4, ((c.W || 1.9) / 2) * Math.abs(cosC) + ((c.L || 4.6) / 2) * Math.abs(c.fx * fz - c.fz * fx));
        need = Math.max(need, cw + car.model.width / 2 + 0.35 + latC);
      }
      if (need > 0) meetOff = Math.max(0, Math.min(room, run.lat + need)); // (never to the right: a car already right of its line was steered further over)
    }
  }
  // A cyclist: wait behind, then out round them with a metre and a half to spare. The path test is told
  // about the move only once the car has made it, so until then it holds me behind them.
  const passOff = run.kent ? passCyclist(run, car, st, out, bad) : 0;
  if (passOff) meetOff = passOff;
  const ease = passOff && Math.abs(run.lat - passOff) > 0.3 ? 0 : meetOff;
  // traffic and people on my path ahead
  const free = want;
  // The path moving a lane's width sideways with nothing to announce it: where a carriageway gains a
  // lane, lane 1 of two becomes lane 2 of three and the line simply steps across. A lane change the
  // route asks for (the 'laneChange' and ring cases above) looks at the lane beside it first; this did
  // not, and the learner stepped right into a car overtaking it there (Coventry seed 1, Pickards Way).
  { const side = laneStep(run, car); if (side) want = Math.min(want, laneGap(run, car, { dir: side }, want)); }
  want = Math.min(want, pathClear(run, car, want, ease, bad.closePass ? 0 : 0.85));
  const pathWant = want; // pathClear alone, for st.dbg below: the creep stop is not its doing
  // creeping or moving off: never with a car right across or on my nose (one turning in past the front of me)
  // (the gearbox car only, like the walker look-ahead: the arcade car's runs stay exactly as they were)
  // Ahead of st.blockedT now, so that being held here counts as being blocked and the back-off above
  // can reverse out of it, rather than the car sitting nose to nose for the rest of the run.
  if (car.drive && Math.abs(v) < 1.5 && traffic.some((c) => { const dx = c.x - car.pos.x, dz = c.z - car.pos.z, al = dx * fx + dz * fz, par = Math.abs(c.fx * fx + c.fz * fz) > 0.85; return al > 0 && al < 5.5 && Math.abs(dx * fz - dz * fx) < (par ? (c.W || 1.9) / 2 + car.model.width / 2 + 0.15 : 2.6); })) want = Math.min(want, 0);
  // ...nor with one coming across my nose that will be there within 3 s. Pulling out behind a car that had
  // just gone by, the learner took the gap the next one was driving into, 8 m off at 5 m/s, and the two met
  // in the junction (Stoke seed 6, Zion Street).
  // (at the front only: in a queue the car ahead is between me and anything crossing)
  const queued = traffic.some((c) => { const dx = c.x - car.pos.x, dz = c.z - car.pos.z, al = dx * fx + dz * fz; return al > 0 && al < 8 && Math.abs(dx * fz - dz * fx) < 1.6 && c.fx * fx + c.fz * fz > 0.7; });
  if (car.drive && Math.abs(v) < 1.5 && !queued && traffic.some((c) => {
    if (!(c.v > 1) || Math.abs(c.fx * fx + c.fz * fz) > 0.7) return false; // moving, and across me
    const rx = car.pos.x + fx * 3 - c.x, rz = car.pos.z + fz * 3 - c.z, along = rx * c.fx + rz * c.fz; // to the point 3 m ahead of my nose
    return along > 0 && along / c.v < 3 && Math.abs(rx * c.fz - rz * c.fx) < 3.5;
  })) want = Math.min(want, 0);
  st.blockedT = want < 0.3 && Math.abs(v) < 0.3 && free > 2 ? (st.blockedT || 0) + dt : 0;
  if (st.blockedT > 6 && headOn(run, car) && clearBehind(run, car, 8)) { st.blockedT = 0; st.backOff = { to: run.s - 4, t: st.t }; out.mirror = true; }
  // touching a car that can't move (every bump stops it again): back off a car's nose-length if there's room
  else if (car.drive && st.blockedT > 6 && touchingCar(run, car) && clearBehind(run, car, 2.5)) { st.blockedT = 0; st.backOff = { to: run.s - 1.8, t: st.t }; out.mirror = true; }
  if (st.debug) st.dbg = { plan: plan[run.idx], events: free, traffic: pathWant };
  if (bad.speed && !run.estop) want = Math.max(want, 0);
  steerKent(run, car, out, bad, want, meetOff);
  if (v < want - 0.4) out.input.up = true;
  else if (v > want + 0.6) out.input.down = true;
  if (want < 0.05 && v < 0.6) { out.input.up = false; out.input.down = false; out.input.brake = true; }
  out.want = want;
  return out;
}
const MIRROR_BEFORE = ['turn', 'emerge', 'cross', 'mini', 'rb', 'merge', 'diverge', 'laneChange', 'stop', 'pullright', 'pullup', 'baypark'];
/**
 * The signal a roundabout's approach wants (Highway Code 186), by the exit, not by the way the exit
 * points: left for the first exit, right for an exit to the right, none going ahead (then left after
 * the exit before yours). Judged by the exit's direction, a first exit running straight on wanted
 * no signal -- the learner's left was "Signals: correctly" -- and a second exit bearing left wanted
 * a left on the approach, so signalling by the book was "Signals: necessary". An exit to the right
 * wants a right even when it is the first (Stoke's two-arm ring: "turn right please (it is the first
 * exit). Use the right-hand lane.") -- "first exit, signal left" assumes the first exit is on the left.
 */
const rbApproach = (e) => (e.exit == null || e.dir === 'right' ? e.dir : e.exit <= 1 ? 'left' : 'none'); // (no exit count: Whitmore's rings, by direction as before)
/** which indicator a manoeuvre wants at arc length s, if any */
function signalFor(e, s) {
  // never before the manoeuvre ahead of this one is done: ring 2's left, given on the way into ring 1, says "first exit" there
  const at = (a, b) => s > Math.max(a, e.prevEnd ?? -Infinity) && s < b;
  switch (e.kind) {
    case 'turn': case 'emerge': case 'mini': return e.dir !== 'none' && at(e.s - 70, e.s + 4) ? e.dir : null;
    case 'rb': { // Highway Code 186: left for the first exit; right for one to the right; then left after the exit before yours
      const a = rbApproach(e);
      if (a === 'left') return at(e.entryS - 70, e.exitS + 3) ? 'left' : null;
      if (a === 'right' && at(e.entryS - 70, e.signalLeftS)) return 'right';
      return e.exit >= 2 && at(e.signalLeftS + 1, e.exitS + 3) ? 'left' : null;
    }
    case 'merge': return at(e.s - 110, e.s + 15) ? 'right' : null;
    case 'diverge': return at(e.s - 30, e.s + 106) ? 'left' : null;
    case 'laneChange': return at(e.s - 45, e.s + 22) ? e.dir : null;
    case 'stop': return !e.done && at(e.s - 70, e.s + 20) ? 'left' : null;
    case 'pullright': return !e.phase && at(e.s - 60, e.stopS + 20) ? 'right' : null;
    case 'pullup': return at(e.s - 70, e.s + 1) ? 'left' : null;
    case 'baypark': return at(e.entryS - 60, e.entryS + 10) ? (e.dir === 'right' ? 'right' : 'left') : null;
  }
  return null;
}
/**
 * The line the bot steers by: the lane path with every left corner tighter than the car can turn opened
 * out to a radius it can, cut on the inside and begun early as a driver does. Turning into a side road
 * the lane path bends ~80 degrees in 3 m; the car needs ~4 m of radius, so on the raw path it ran out
 * of lock and went 1-1.4 m wide, into the car waiting at the give-way line. Right corners stay as they
 * are (cutting one crosses the side road's other lane), and so do rings and manoeuvres.
 */
function botLine(run, car) {
  const src = run.route.pts;
  if (run.botLine?.src === src) return run.botLine.pts;
  const R = (1.15 * car.wheelbase) / Math.tan(car.spec.steer);
  const pts = src.map((p) => ({ ...p }));
  for (let pass = 0; pass < 60; pass++) {
    let moved = false;
    for (let i = 1; i < pts.length - 1; i++) {
      const o = pts[i - 1], p = pts[i], q = pts[i + 1];
      if (p.rb || p.man) continue;
      const ax = p.x - o.x, az = p.z - o.z, bx = q.x - p.x, bz = q.z - p.z;
      const turn = Math.atan2(bx * az - bz * ax, ax * bx + az * bz); // + = left (left turns raise the heading)
      if (turn <= 0 || (Math.hypot(ax, az) + Math.hypot(bx, bz)) / 2 > R * turn) continue;
      p.x += ((o.x + q.x) / 2 - p.x) * 0.5; p.z += ((o.z + q.z) / 2 - p.z) * 0.5;
      moved = true;
    }
    if (!moved) break;
  }
  run.botLine = { src, pts };
  return pts;
}
/** pure pursuit on the lane path (opened out where it turns left tighter than the car can); the wrong-lane driver stays in lane 1 when the path wants another */
function steerKent(run, car, out, bad, want, off = 0) {
  const pts = botLine(run, car), v = Math.abs(car.vF);
  const Ld = 2.6 + 0.32 * Math.max(v, want * 0.5);
  const i = idxAtS(pts, run.s + Ld), p = pts[Math.min(pts.length - 1, Math.max(run.idx + 1, i))];
  let tx = p.x, tz = p.z;
  { const t = legAim(run, run.s + Ld); if (t) { tx = t.x; tz = t.z; } } // not round onto the next leg of a car park course
  if (off) { // aim off the line, + = left (meeting a car out on the centre line)
    const q = pts[Math.min(pts.length - 1, Math.max(run.idx + 1, i) + 1)], o = pts[Math.max(0, Math.max(run.idx + 1, i) - 1)];
    const h = Math.atan2(q.x - o.x, q.z - o.z);
    tx += Math.cos(h) * off; tz -= Math.sin(h) * off;
  }
  // waiting for room to change lanes (laneGap): straight on along the lane the car is in, not drifting
  // across to the one the path is moving to (Birmingham seed 4: the nose slid into a queue at the lights)
  const here = run.route.pts[run.idx], hw = run.botHoldS != null && run.s - run.botHoldS < 1 && !p.rb && !bad.wrongLane && run.world.net.ways.get(here.way);
  if (hw && !hw.rb) { // parallel to the road from where the car is (a flare's lane centres are not where the path tapers)
    const d = run.world.net.dirAt(hw, run.world.net.sAlong(hw, car.pos.x, car.pos.z)), sg = (here.dir ?? 1) < 0 ? -1 : 1;
    tx = car.pos.x + d[0] * sg * Ld; tz = car.pos.z + d[1] * sg * Ld;
  }
  if (bad.wrongLane && (p.lane || 1) > 1) {
    const q = pts[Math.min(pts.length - 1, Math.max(run.idx + 1, i) + 1)], o = pts[Math.max(0, Math.max(run.idx + 1, i) - 1)];
    if (p.rb) { const rb = run.world.net.roundabouts.get(p.rb), R = Math.hypot(p.x - rb.x, p.z - rb.z), k = (R + (p.lane - 1) * rb.laneW) / R; tx = rb.x + (p.x - rb.x) * k; tz = rb.z + (p.z - rb.z) * k; }
    else { const h = Math.atan2(q.x - o.x, q.z - o.z), lw = run.laneW(p); tx += Math.cos(h) * lw * (p.lane - 1); tz -= Math.sin(h) * lw * (p.lane - 1); }
  }
  const wantH = Math.atan2(tx - car.pos.x, tz - car.pos.z);
  let d = wantH - car.heading; d = Math.atan2(Math.sin(d), Math.cos(d));
  const dist = Math.max(1, Math.hypot(tx - car.pos.x, tz - car.pos.z));
  // curvature to reach the point, as a steering angle, as a fraction of the lock the car has at this speed
  const delta = Math.atan((2 * car.wheelbase * Math.sin(d)) / dist);
  const lock = car.spec.steer * (1 - 0.6 * Math.min(1, v / 70));
  out.input.steer = THREE.MathUtils.clamp(-delta / lock, -1, 1);
}
/** reversing along the path (the pull up on the right): slowly, aiming the back of the car at a point behind */
/**
 * A point sT along a car park course's current leg (forward or reverse), carried on straight past the
 * leg's end rather than round onto the next leg, which turns back over the same ground. null off a course.
 */
function legAim(run, sT) {
  const pts = run.route.pts, leg = run.events.find((e) => e.kind === 'leg' && !e.passed);
  // past the last leg's end too (the final reverse into a space or bay): carry on its line, so the car
  // straightens as it arrives instead of steering at the end point itself
  const endS = leg ? leg.s : pts[pts.length - 1].rev ? pts[pts.length - 1].s : null;
  if (endS == null || sT <= endS) return null;
  const iE = idxAtS(pts, endS), b = pts[iE], a = pts[Math.max(0, iE - 2)];
  const L = Math.hypot(b.x - a.x, b.z - a.z) || 1, k = (sT - endS) / L;
  return { x: b.x + (b.x - a.x) * k, z: b.z + (b.z - a.z) * k };
}
function reverseKent(run, car, out, ds = -4.5) {
  const pts = run.route.pts, i = idxAtS(pts, run.s + ds), p = (ds > 0 && legAim(run, run.s + ds)) || pts[Math.max(0, i)];
  if (ds > 0) {
    // Backing round a car park course's arc: pure pursuit about the rear axle, which is what a
    // reversing car turns about. Aiming the back of the car at a point (below) let the body swing a
    // metre or two wide of the arc, into the parked car behind the space.
    const wb = car.wheelbase || 2.55, fx = Math.sin(car.heading), fz = Math.cos(car.heading);
    const rx = car.pos.x - fx * wb / 2, rz = car.pos.z - fz * wb / 2;
    const q = legAim(run, run.s + wb / 2 + 2.2) || pts[Math.max(0, idxAtS(pts, run.s + wb / 2 + 2.2))];
    const wantH = Math.atan2(rx - q.x, rz - q.z); // heading whose back points from the rear axle at q
    let a = wantH - car.heading; a = Math.atan2(Math.sin(a), Math.cos(a));
    const ld = Math.max(1, Math.hypot(q.x - rx, q.z - rz)), delta = Math.atan((2 * wb * Math.sin(a)) / ld);
    out.input.steer = THREE.MathUtils.clamp(delta / car.spec.steer, -1, 1);
  } else {
    const wantH = Math.atan2(car.pos.x - p.x, car.pos.z - p.z); // heading whose back points at p
    let d = wantH - car.heading; d = Math.atan2(Math.sin(d), Math.cos(d));
    out.input.steer = THREE.MathUtils.clamp(d * 2.0, -1, 1);
  }
  if (car.vF > -1.1) out.input.down = true;
  out.reverse = true; out.want = 1.1; // for the learner gearbox: back at about 2.5 mph in R
  return out;
}
/**
 * Backing into a parallel parking space on the road (the parking practice), steered by where the car
 * is in the space's frame rather than by following the drawn leg: the car turns about its centre
 * (vehicle.js), so these are the centre's numbers, the same arcs of PARK_R that addRoadParallel draws.
 * Straight back until two arcs from here would finish at PARK_END; in towards the kerb until an arc
 * the other way would bring it out straight on the space's line; then that arc, its radius worked out
 * afresh each step so the car comes straight where it should, whatever the lag of the wheel did to the
 * first one; then straight back to PARK_END and stop. e.pp keeps the phase.
 */
function parallelKent(car, out, e) {
  const sp = e.space, fx = Math.sin(sp.yaw), fz = Math.cos(sp.yaw), dx = car.pos.x - sp.x, dz = car.pos.z - sp.z;
  const X = dx * fx + dz * fz, Y = dx * fz - dz * fx;
  let a = car.heading - sp.yaw; a = Math.atan2(Math.sin(a), Math.cos(a)); // the car's nose from the space's line, + = towards the kerb
  const wb = car.wheelbase || 2.72, lock = car.spec.steer, pp = e.pp || (e.pp = { phase: 'back' });
  // (reversing, + steer turns the nose to the left: a grows)
  const steerFor = (R) => Math.atan(wb / R) / lock, hold = () => THREE.MathUtils.clamp(-3 * a, -0.4, 0.4);
  const Ye = PARK_END.Y, Xe = parkEndX(sp), R = parkRadius(sp);
  if (pp.phase === 'back') {
    const A = Math.max(0, Ye - Y), phi = Math.acos(Math.max(-1, 1 - A / (2 * R)));
    if (A < 0.15 || X <= Xe + 2 * R * Math.sin(phi) + 0.2) pp.phase = A < 0.15 ? 'straight' : 'in';
  }
  if (pp.phase === 'in' && Y + R * (1 - Math.cos(a)) >= Ye - 0.1) pp.phase = 'out';
  if (pp.phase === 'out' && a >= -0.02) pp.phase = 'straight';
  if (pp.phase === 'straight' && X <= Xe + 0.15) pp.phase = 'done';
  if (car.vF < -0.3) pp.moved = true;
  if (pp.phase === 'done') { out.input.steer = 0; return out; }
  let steer;
  if (pp.phase === 'in') steer = -steerFor(R);
  else if (pp.phase === 'out') {
    const room = Ye - Y, c = 1 - Math.cos(a);
    steer = room > 0.02 && c > 1e-3 ? steerFor(Math.max(wb / Math.tan(lock), room / c)) : 1;
  } else steer = hold();
  out.input.steer = THREE.MathUtils.clamp(steer, -1, 1);
  if (car.vF > -1.1) out.input.down = true;
  out.reverse = true; out.want = 1.1;
  return out;
}
/** oncoming traffic (heading towards me) within `secs` s or `r` m of the junction or point */
function oncoming(run, car, e, secs, r = 60, yaw = car.heading) {
  const node = e.node ? run.world.net.nodes.get(e.node) : null, P = node || posAtS(run, e.s);
  const fx = Math.sin(yaw), fz = Math.cos(yaw);
  return (run.world.traffic?.cars || []).some((c) => {
    if (c.fx * fx + c.fz * fz > -0.5 || c.v < 0.5) return false;
    // (a car crawling in a queue, behind another or held, is not coming: it stops and goes with the queue, and the
    // traffic lets a learner waiting to turn across it in. Counted as coming, an oncoming queue creeping through
    // Coventry's test-centre lights at 3-10 m/s kept the learner at the line for the two-minute watchdog)
    if (c.v < 3 && (c.blockId > 0 || c.held)) return false;
    const d = Math.hypot(c.x - P.x, c.z - P.z), toward = (P.x - c.x) * c.fx + (P.z - c.z) * c.fz;
    return toward > -3 && (d < 25 || (d < r + 40 && d / Math.max(c.v, 1) < secs));
  });
}
/**
 * Is the path about to step sideways into the next lane (not turn)? 'left' | 'right' | null: over the
 * next 20 m it ends up more than 1.4 m to one side of straight on from the car, on a carriageway of
 * two lanes or more, still pointing within 12 degrees of the way the car points.
 */
function laneStep(run, car) {
  const pts = run.route.pts, here = pts[run.idx];
  if (!here || here.rb || here.man || here.park || !((here.road?.lanes || 1) >= 2 || (pts[Math.min(pts.length - 1, idxAtS(pts, run.s + 20))].road?.lanes || 1) >= 2)) return null;
  const i = Math.min(pts.length - 2, idxAtS(pts, run.s + 20)), p = pts[i], q = pts[i + 1];
  if (p.rb || p.man || p.s - run.s < 12) return null;
  const fx = Math.sin(car.heading), fz = Math.cos(car.heading), tl = Math.hypot(q.x - p.x, q.z - p.z) || 1;
  if (((q.x - p.x) * fx + (q.z - p.z) * fz) / tl < 0.978) return null; // a bend or a turn, not a step
  const lat = (p.x - car.pos.x) * fz - (p.z - car.pos.z) * fx + run.lat; // + = left of straight on (run.lat: the car is not exactly on the line, and that is not a step)
  return Math.abs(lat) > 1.4 ? (lat > 0 ? 'left' : 'right') : null;
}
/** a car standing in the lane a pull-up on the right crosses into, facing me, anywhere from where I cross to a queue's length past where I would stop */
function facingQueue(run, car, e) {
  const pts = run.route.pts, i0 = idxAtS(pts, e.s), i1 = Math.min(pts.length - 1, idxAtS(pts, e.stopS + 25));
  const fx = Math.sin(car.heading), fz = Math.cos(car.heading);
  return (run.world.traffic?.cars || []).some((c) => {
    if (c.v >= 0.5 || c.fx * fx + c.fz * fz > -0.5) return false;
    for (let i = i0; i <= i1; i += 2) if (Math.hypot(pts[i].x - c.x, pts[i].z - c.z) < 2.6) return true;
    return false;
  });
}
/** a car about to come onto the ring from the arm before mine (it shouldn't, but it might) */
function ringEntering(run, e, car, canStop = true) {
  const rb = run.world.net.roundabouts.get(e.rb), p = posAtS(run, e.entryS);
  // heading in towards the ring: a car LEAVING it down the exit beside our entry passes just as close
  // to the line, and counting those held the learner at a busy ring for the whole two-minute watchdog
  // On a small ring the arm before ours is only a quarter-turn round: a car about to join there is
  // coming at us as surely as one already circulating (Guildford's Slyfield ring, seed 5: the bot went
  // as one joined 20 m round and it had to stop for us), so it counts while it is within a third of a
  // turn upstream of our entry -- while we can still stop short of the line: past it, braking for one
  // left the nose in the ring for it to brush (the Kent mock in Driving City, seed 2).
  const thE = Math.atan2(p.z - rb.z, p.x - rb.x), sense = rb.sense || 1;
  return (run.world.traffic?.cars || []).some((c) => {
    if (c.v <= 1 || c.lane?.rb || Math.hypot(c.x - car.pos.x, c.z - car.pos.z) <= 4) return false;
    const dc = Math.hypot(c.x - rb.x, c.z - rb.z), inward = (rb.x - c.x) * c.fx + (rb.z - c.z) * c.fz > 0;
    if (!inward || dc >= rb.r + 10) return false;
    if (Math.hypot(c.x - p.x, c.z - p.z) < 14) return true;
    if (!canStop || rb.r >= 20 || c.v < 2) return false;
    let d = (thE - Math.atan2(c.z - rb.z, c.x - rb.x)) * sense; d = ((d % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    return d > 0.2 && d < (2 * Math.PI) / 3;
  });
}
/** joining from a slip road: the speed that has us arrive in a gap, not alongside someone */
function mergeGap(run, car, e, want) {
  const node = run.world.net.nodes.get(e.node); if (!node) return want;
  const fx = Math.sin(car.heading), fz = Math.cos(car.heading), myT = Math.max(0, e.s - run.s) / Math.max(want, 3);
  let w = want;
  for (const c of run.world.traffic?.cars || []) {
    if (c.fx * fx + c.fz * fz < 0.6 || Math.hypot(c.x - car.pos.x, c.z - car.pos.z) < 2) continue;
    const toNode = (node.x - c.x) * c.fx + (node.z - c.z) * c.fz; if (toNode < -40 || toNode > 180) continue;
    if (Math.hypot(c.x - node.x, c.z - node.z) > 200) continue;
    const t = toNode / Math.max(c.v, 1);
    // let it go by and slot in behind it: the speed that gets me to the join 2.2 s after it does. (Held to 85% of its
    // speed instead, a car 11 m back and closing at 4 m/s was still alongside at the join, and the learner merged
    // into its side at Eddington Junction, Herne Bay)
    if (Math.abs(t - myT) < 2.2) w = Math.min(w, Math.max(5, (e.s - run.s) / (t + 2.2)));
  }
  return w;
}
/** a lane change: hold back if someone is alongside in the lane we're moving into */
function laneGap(run, car, e, want) {
  const fx = Math.sin(car.heading), fz = Math.cos(car.heading), side = e.dir === 'right' ? -1 : 1, v = Math.max(0, car.vF);
  for (const c of run.world.traffic?.cars || []) {
    const dx = c.x - car.pos.x, dz = c.z - car.pos.z, al = dx * fx + dz * fz, lat = dx * fz - dz * fx;
    if (c.fx * fx + c.fz * fz < 0.7) continue;
    // a car further back than a length and a half is only in the way if it's catching up (one crawling
    // along 10 m back in a queue kept the bot out of its lane all the way to the ring -- Birmingham seed 4)
    if (al < -7 && (c.v - v < 0.5 || (-al - 7) / (c.v - v) > 3)) continue;
    // (and hold the lane we are in until it has gone: steering on across, the bot slid its nose into the
    // car's lane, stopped at the lights there, and each waited for the other -- Birmingham seed 4)
    if (lat * side > 1.5 && lat * side < 5.5 && al > -20 && al < 8) { run.botHoldS = run.s; return Math.min(want, Math.max(3, c.v - 2)); }
  }
  return want;
}
/**
 * Going round a cyclist: how far off the line to drive (negative: to the right), or 0. The same
 * judgement as the traffic's (KentTraffic #passBike): the whole move has to fit, with nothing coming,
 * before the next junction, crossing, bend or parked cars. Dropped if something comes while still behind.
 */
function passCyclist(run, car, st, out, bad) {
  const cars = run.world.traffic?.cars || [], pts = run.route.pts, s = run.s, fx = Math.sin(car.heading), fz = Math.cos(car.heading), v = Math.max(0, car.vF);
  const deck = run.world.traffic?.me?.deck || 0, plan = st.plan[run.idx], half = car.model.length / 2;
  const clear = (T, out) => !cars.some((c) => {
    if (Math.abs((c.deck || 0) - deck) > 2.5) return false;
    const far = (c.v + Math.max(v, plan)) * (T + 1) + 5, dx = c.x - car.pos.x, dz = c.z - car.pos.z;
    if (Math.hypot(dx, dz) > far) return false;
    let al = dx * fx + dz * fz, lat = dx * fz - dz * fx + run.lat, dot = c.fx * fx + c.fz * fz; // lat: from the route's line, + = left
    if (al > 10) {
      let best = 64, hit = null;
      for (let i = run.idx; i < pts.length - 1 && pts[i].s - s < far; i++) { const d2 = (pts[i].x - c.x) ** 2 + (pts[i].z - c.z) ** 2; if (d2 < best) { best = d2; hit = i; } }
      if (hit == null) return false;
      const p = pts[hit], q = pts[hit + 1], tl = Math.hypot(q.x - p.x, q.z - p.z) || 1, tx = (q.x - p.x) / tl, tz = (q.z - p.z) / tl;
      al = p.s - s; lat = (c.x - p.x) * tz - (c.z - p.z) * tx; dot = c.fx * tx + c.fz * tz;
    }
    if (lat > -1.2 || lat < (c.bike ? -out - (car.model.width + 0.6) / 2 - 0.7 : -6)) return false;
    if (dot > 0.3) return al > -9 ? al < 12 : -al / Math.max(0.1, c.v - v) < 4;
    return dot < -0.3 && al > -4;
  });
  // room to come back in, in front of B: nobody going our way between us, or so close beyond it that they
  // would still be there when I am past. Measured along the road, not straight ahead: on a bend the car in
  // front of the cyclist is off to one side, and the bot went round them both and came back in on top of it.
  const along = (c) => {
    let best = 36, at = null;
    for (let i = run.idx; i < pts.length - 1 && pts[i].s - s < 90; i++) {
      const d2 = (pts[i].x - c.x) ** 2 + (pts[i].z - c.z) ** 2;
      if (d2 < best && c.fx * (pts[i + 1].x - pts[i].x) + c.fz * (pts[i + 1].z - pts[i].z) > 0) { best = d2; at = pts[i].s - s; }
    }
    return at;
  };
  const roomPast = (B, T, last = null) => { // last: how far on the furthest of a close group is
    const b = along(B), beyond = last ?? b; if (b == null) return false;
    return !cars.some((c) => {
      if (c.bike || Math.abs((c.deck || 0) - deck) > 2.5 || Math.hypot(c.x - car.pos.x, c.z - car.pos.z) > 90) return false;
      const a = along(c); if (a == null || a <= half) return false;
      return a < b || a - beyond + (c.v - B.v) * T - c.L / 2 < 2 * half + 5;
    });
  };
  const P = st.pass;
  if (P) {
    const B = cars.find((c) => c.id === P.id), al = B ? (B.x - car.pos.x) * fx + (B.z - car.pos.z) * fz : 0, reach = half + (B?.L || 1.8) / 2;
    if (!B || B.fx * fx + B.fz * fz < 0.5) { st.pass = null; return 0; }
    if (al < -reach - 3) {
      const next = cars.find((c) => { // another close in front: stay out for that one too
        if (!c.bike || c === B || c.fx * fx + c.fz * fz < 0.9) return false;
        const cx = c.x - car.pos.x, cz = c.z - car.pos.z, a = cx * fx + cz * fz, l = cx * fz - cz * fx;
        return a > -reach && a < reach + 9 && l > 0 && l < 5;
      });
      out.mirror = true;
      if (next) { P.id = next.id; return P.off; }
      st.pass = null; return 0;
    }
    const T = (al + reach + 3) / Math.max(2, plan - B.v) + 1;
    // (dropped only while there is the room to slow to its speed behind it: nearer than that, finish)
    const over = Math.max(0, v - B.v);
    if (al > reach + 1.5 + over * over / 6 && (!run.world.traffic.ridesOn(B, B.s + B.v * T) || !clear(T, -P.off) || !roomPast(B, T))) { st.pass = null; st.passLook = st.t + 2; return 0; }
    return P.off;
  }
  const here = pts[run.idx];
  if (st.t < (st.passLook || 0) || !here || here.rb || here.man || here.park || here.parked || here.tail || (here.lane || 1) > 1 || !run.moved) return 0;
  const B = run.cyclistBy(car, 40, 0);
  if (!B || B.v < 1 || plan < B.v + 2) return 0;
  st.passLook = st.t + 0.3;
  const w = run.world.net.ways.get(here.way); if (!w || w.rb) return 0;
  const dx = B.x - car.pos.x, dz = B.z - car.pos.z, al = dx * fx + dz * fz, lat = dx * fz - dz * fx + run.lat;
  const need = (car.model.width + B.W) / 2 + 1.6 - lat;
  if (al < half || lat < -0.3 || need < 0.05 || need > 3) return 0;
  // pathClear's followAt holds behind a moving cyclist at stopIn(g - 1) = B.v (13-16 m at 12-15 mph);
  // include that steady-state following gap so the learner can overtake after matching the cyclist's speed.
  const followAl = half + 9 + (B.v * B.v) / (2 * BRAKE);
  if (al > followAl + 2.5 * Math.max(0, v - B.v)) return 0; // not yet: out from well back is a long way on the wrong side
  let last = al; // the furthest of a close group: they are passed in one go, so that is what has to fit
  for (let more = true; more;) {
    more = false;
    for (const c of cars) {
      if (!c.bike || c === B || c.fx * fx + c.fz * fz < 0.7) continue;
      const a = along(c); if (a != null && a > last + 0.1 && a < last + 2 * half + 14) { last = a; more = true; }
    }
  }
  const T = (last + half + 4) / Math.max(2, plan - B.v) + 2.5, end = s + last + B.v * T + 20, bEnd = B.s + B.v * T + 8;
  if (run.events.some((e) => e.kind !== 'bend' && !e.done && Math.max(e.s, e.exitS ?? e.s) > s - 5 && Math.min(e.s, e.lineS ?? e.s, e.entryS ?? e.s) < end)) return 0;
  if (B.evI < B.ev.length && B.ev[B.evI].s < bEnd + 15) return 0;
  if (!run.world.traffic.ridesOn(B, bEnd)) return 0; // it is about to move out or turn itself
  const h0 = headingAtS(run, s);
  for (let j = run.idx; j < pts.length && pts[j].s < end; j += 2) if (pts[j].parked || pts[j].rb || pts[j].park || st.plan[j] < B.v + 2 || Math.cos(headingAtS(run, pts[j].s) - h0) < 0.94) return 0;
  if (Math.abs(run.world.net.laneOffset(w, 1)) - need - car.model.width / 2 < 0.3 - w.halfW) return 0;
  // nor with cars parked along the far kerb that I would come within half a metre of
  const parked = run.world.net.parked, far = need + car.model.width / 2 + 0.95 + 0.5;
  for (let j = run.idx, at = -Infinity; parked && j < pts.length - 1 && pts[j].s < end; j++) {
    if (pts[j].s < at + 4) continue;
    const p = pts[j], q = pts[j + 1], tl = Math.hypot(q.x - p.x, q.z - p.z) || 1; at = p.s;
    for (const c of parked.near(p.x, p.z, far + 3)) { const l = ((c.x - p.x) * (q.z - p.z) - (c.z - p.z) * (q.x - p.x)) / tl; if (l < 0 && l > -far) return 0; }
  }
  if (!roomPast(B, T, last) || !clear(T, need)) return 0;
  st.pass = { id: B.id, off: bad.closePass ? Math.min(-0.1, 1.15 - need) : -need };
  out.mirror = true;
  return st.pass.off;
}
/** a stopped car facing me close ahead, in my way */
function headOn(run, car) {
  const fx = Math.sin(car.heading), fz = Math.cos(car.heading);
  return (run.world.traffic?.cars || []).some((c) => {
    const dx = c.x - car.pos.x, dz = c.z - car.pos.z, al = dx * fx + dz * fz, cos = c.fx * fx + c.fz * fz;
    return al > 0 && al < 10 && Math.abs(dx * fz - dz * fx) < (cos < -0.85 ? (c.W || 1.9) / 2 + car.model.width / 2 + 0.35 : 3) && c.v < 0.3 && cos < -0.3;
  });
}
/** a traffic car right on my nose (our bodies touching or nearly) */
function touchingCar(run, car) {
  const fx = Math.sin(car.heading), fz = Math.cos(car.heading);
  return (run.world.traffic?.cars || []).some((c) => { const dx = c.x - car.pos.x, dz = c.z - car.pos.z; return dx * fx + dz * fz > 0 && Math.hypot(dx, dz) < (c.L || 4.6) / 2 + car.model.length / 2 + 0.4; });
}
function clearBehind(run, car, d) {
  const fx = Math.sin(car.heading), fz = Math.cos(car.heading);
  return !(run.world.traffic?.cars || []).some((c) => { const dx = c.x - car.pos.x, dz = c.z - car.pos.z, al = dx * fx + dz * fz; return al < 0 && al > -d - 4.5 && Math.abs(dx * fz - dz * fx) < 2.5; });
}
/** no car standing on my path between s0 and s1 going my way (a queue on the far side of a junction I'd be stuck behind) */
function boxClear(run, car, s0, s1) {
  const pts = run.route.pts, i0 = idxAtS(pts, s0), i1 = Math.min(pts.length - 2, idxAtS(pts, s1));
  for (const c of run.world.traffic?.cars || []) {
    if (c.v > 2 || c.held || Math.abs(c.x - car.pos.x) > 70 || Math.abs(c.z - car.pos.z) > 70) continue; // someone waiting at their own line isn't a queue on my exit
    for (let i = i0; i <= i1; i += 2) {
      const p = pts[i], q = pts[i + 1], tl = Math.hypot(q.x - p.x, q.z - p.z) || 1;
      if (Math.hypot(p.x - c.x, p.z - c.z) < 2.2 && ((q.x - p.x) * c.fx + (q.z - p.z) * c.fz) / tl > 0.5) return false;
    }
  }
  return true;
}
/**
 * Anything on my path ahead: a car in my lane (follow it), a car or a person across it (stop short).
 * A car counts when its body (its box) comes within half my width and a little of a point on my path,
 * so one waiting at its own give-way line with its nose short of my lane doesn't stop me.
 */
const PASS_GAP = 0.8, PASS_V = 2.2; // passing a standing car this close (m): at a walking pace (m/s)
function pathClear(run, car, want, ease = 0, bikePad = 0.85) { // bikePad: the extra room wanted beside a cyclist going my way (m)
  const pts = run.route.pts, s = run.s, n = pts.length, half = car.model.length / 2, myW = car.model.width / 2 + 0.35;
  const fx = Math.sin(car.heading), fz = Math.cos(car.heading);
  const look = Math.min(90, 12 + (car.vF * car.vF) / (2 * BRAKE) + 10);
  const i0 = run.idx, i1 = idxAtS(pts, s + look);
  let w = want;
  // Where I actually am across the road, not where the route line is. The car is never exactly on
  // that line, and a car stopped a metre or two off it - in a junction mouth - used to clear every
  // path point while sitting exactly where this car was going. Four of the eight city collisions
  // traced at ce5a7e5 were that: hit car stationary, this term never clamping at all. So carry my
  // lateral offset along the route and test against the corridor I am in, which still follows the
  // curve - a straight ray from the nose cannot, and claims space a turn curves away from.
  // Clamped because a big route error should not swing the corridor off the road altogether.
  const p0 = pts[i0], p1 = pts[Math.min(i0 + 1, n - 1)];
  const n0x = p1.x - p0.x, n0z = p1.z - p0.z, n0l = Math.hypot(n0x, n0z) || 1;
  const latOff = THREE.MathUtils.clamp(((car.pos.x - p0.x) * n0z - (car.pos.z - p0.z) * n0x) / n0l, Math.min(-1.5, ease - 0.3), 1.5);
  const test = (x, z, hx, hz, L, W, lv, kind, held) => {
    let slowed = false;
    for (let i = i0 + 1; i <= i1 && i < n - 1; i++) {
      const p = pts[i];
      const tx = pts[i + 1].x - p.x, tz = pts[i + 1].z - p.z, tl = Math.hypot(tx, tz) || 1;
      // the offset fades out over the first few metres: the car is steering back onto the line, so
      // carrying today's error the whole way ahead claims a corridor it never drives - which swung
      // the corridor across a mini roundabout and stalled Mill Hill 15.
      const f = Math.min(1, (p.s - s) / (ease ? 6 : 8)), k = latOff * (1 - f) + ease * f; // (convex blend from current offset to meeting ease: never overshoot ease)
      const dx = p.x + (tz / tl) * k - x, dz = p.z - (tx / tl) * k - z;
      if (dx * dx + dz * dz > (L / 2 + W / 2 + myW + half + 0.5) ** 2) continue;
      const dot = (tx * hx + tz * hz) / tl;
      const same = kind === 'car' && dot > 0.6;
      const px = p.x + (tz / tl) * k, pz = p.z - (tx / tl) * k;
      // A standing car that my body passes within PASS_GAP of at this point of the path: down to a
      // walking pace by there. The tests below are of the body on the path, facing along it, and round
      // a sharp turn the car is neither: turning left off Elder Road at 10 mph it ran a foot wide of
      // the line, eight degrees behind it, and its wing took the corner of a car queuing to come out
      // of that road, which the path cleared by two feet (Stoke seed 5). At 5 mph it holds the line.
      // Only where the path turns: along a straight road the car is on its line, and slowing for every
      // car of a queue standing in the other lane of a narrow road took minutes out of a test.
      // (the gearbox car only, like the creep stop: the arcade car's runs are kept exactly as they were)
      const close = () => {
        if (slowed || !car.drive || kind !== 'car' || same || lv >= 0.5) return;
        const a = pts[Math.max(0, i - 3)], b = pts[Math.min(n - 1, i + 3)];
        let turn = Math.atan2(b.x - p.x, b.z - p.z) - Math.atan2(p.x - a.x, p.z - a.z); turn = Math.abs(Math.atan2(Math.sin(turn), Math.cos(turn)));
        if (turn < 0.25) return;
        if (!boxesMeet(px, pz, tx / tl, tz / tl, car.model.length, car.model.width + 2 * PASS_GAP, x, z, hx, hz, L, W)) return;
        slowed = true;
        w = Math.min(w, Math.sqrt(PASS_V * PASS_V + 2 * 1.5 * Math.max(0, p.s - s - half - 1)));
      };
      // One standing at its own line is judged by the point test below, with one thing added: where my
      // body at this point of the path, at its true width, would be in its body, I do not go.
      const through = kind === 'car' && !same && held && lv < 0.5
        && boxesMeet(px, pz, tx / tl, tz / tl, car.model.length, car.model.width - 0.1, x, z, hx, hz, L, W);
      if (through) { /* stop short of it */ } else if (kind === 'car' && !same && !(held && lv < 0.5)) {
        // (not one standing at its own line: it waits where cars wait, and the right turn past the nose
        // of a van at the opposite stop line is tuned to clear it by inches -- the box said no, and
        // the learner sat inside the junction through the whole Kent mock test's watchdog)
        // A car across my path, or stopped at an angle to it: my whole body at this point of the
        // path, facing along it, against its box. The point test below is a disc of half my width
        // about the centre line, which is my body on a straight and nothing like it on a turn:
        // turning right past a car stopped at the mouth, the tail swung through it (Driveuk seed 5).
        // A standing car is passed close (0.1 m: it is not going anywhere, and waiting 0.35 m off a car
        // at the opposite stop line, inside the junction mid-turn, held the lights' queue and me for ever)
        const crawlOpp = dot < -0.95 && lv < 1.5 && Math.abs(car.vF) < 1.5;
        let bend = 1;
        if (crawlOpp && i >= 3 && i + 3 < n) {
          bend = Math.atan2(pts[i + 3].x - p.x, pts[i + 3].z - p.z) - Math.atan2(p.x - pts[i - 3].x, p.z - pts[i - 3].z);
          bend = Math.abs(Math.atan2(Math.sin(bend), Math.cos(bend)));
        }
        const pad = lv < 0.5 && dot >= -0.5 ? -0.25 : crawlOpp && bend < 0.12 ? -0.25 : dot < -0.5 ? -0.15 : 0;
        if (!boxesMeet(px, pz, tx / tl, tz / tl, car.model.length, 2 * (myW + pad), x, z, hx, hz, L, W)) { close(); continue; }
      } else {
        // distance from the path point to the box (people are a 0.6 m box with no heading)
        const al = Math.max(0, Math.abs(dx * hx + dz * hz) - L / 2), la = Math.max(0, Math.abs(dx * hz - dz * hx) - W / 2);
        if (Math.hypot(al, la) > myW + (kind === 'ped' ? 0.6 : 0)) { close(); continue; }
      }
      const g = p.s - s - half - 0.5;
      w = Math.min(w, same ? followAt(g, lv) : stopIn(g - 1.5));
      return;
    }
  };
  for (const c of run.world.traffic?.cars || []) {
    if (Math.abs(c.x - car.pos.x) > look + 5 || Math.abs(c.z - car.pos.z) > look + 5) continue;
    // a car whose whole body is behind my nose is alongside me, not in front of me: it's the one that
    // has to give way. Counting it stopped the car dead against a car wedged by its own queue, and
    // neither could move. A nose poking across my path from a side road still counts.
    const L = c.L || 4.6, W = (c.W || 1.9) + (c.bike && c.fx * fx + c.fz * fz > 0.8 ? 2 * bikePad : 0);
    const al = (c.x - car.pos.x) * fx + (c.z - car.pos.z) * fz;
    if (al + (L / 2) * Math.abs(c.fx * fx + c.fz * fz) + (W / 2) * Math.abs(c.fz * fx - c.fx * fz) <= half) continue;
    test(c.x, c.z, c.fx, c.fz, L, W, c.v, 'car', c.held);
  }
  for (const p of run.world.traffic?.peds || []) {
    // anyone crossing, and people walking across the mouth of a side road (they have priority there);
    // not someone standing at the kerb waiting for the lights or a gap
    if (Math.abs(p.x - car.pos.x) > 40 || Math.abs(p.z - car.pos.z) > 40) continue;
    if (p.state === 'wait' && !p.inRoad) continue;
    test(p.x, p.z, 1, 0, 0.6, 0.6, 0, 'ped');
    // and where someone walking will be in a moment (a pavement walker turning across the mouth of a side road)
    // (the learner gearbox only: the arcade car's runs are kept exactly as they were)
    // As far ahead as it takes to stop: at 22 mph that is over two seconds, and looking 1.4 s ahead the
    // learner saw someone about to cross a side road's mouth with ten metres to go and reached them
    // still doing 8 mph (the Guildford to Herne Bay drive, seed 3).
    if (car.drive && p.speed > 0.3 && p.heading != null) for (let t = 0.7, T = Math.min(3.5, Math.max(1.4, car.vF / BRAKE + 1)); t <= T + 1e-6; t += 0.7) test(p.x + Math.sin(p.heading) * p.speed * t, p.z + Math.cos(p.heading) * p.speed * t, 1, 0, 0.6, 0.6, 0, 'ped');
  }
  return w;
}
/** do two boxes (centre, facing, length, width) overlap? Separating axes, the four of them. */
function boxesMeet(ax, az, afx, afz, aL, aW, bx, bz, bfx, bfz, bL, bW) {
  const dx = bx - ax, dz = bz - az;
  for (let a = 0; a < 4; a++) {
    const ux = a === 0 ? afx : a === 1 ? afz : a === 2 ? bfx : bfz, uz = a === 0 ? afz : a === 1 ? -afx : a === 2 ? bfz : -bfx;
    const ra = (aL / 2) * Math.abs(afx * ux + afz * uz) + (aW / 2) * Math.abs(afz * ux - afx * uz);
    const rb = (bL / 2) * Math.abs(bfx * ux + bfz * uz) + (bW / 2) * Math.abs(bfz * ux - bfx * uz);
    if (ra + rb <= Math.abs(dx * ux + dz * uz)) return false;
  }
  return true;
}
/** a car coming up behind on my right, going my way: not the moment to move over to the right (pulling up there) */
function behindRight(run, car, secs) {
  const fx = Math.sin(car.heading), fz = Math.cos(car.heading), v = Math.max(0, car.vF);
  return (run.world.traffic?.cars || []).some((c) => {
    if (c.fx * fx + c.fz * fz < 0.6 || c.v < 1.5) return false;
    const dx = c.x - car.pos.x, dz = c.z - car.pos.z, al = dx * fx + dz * fz, lat = dx * fz - dz * fx; // lat < 0: on my right
    return al < 1 && al > -80 && lat < 2.5 && lat > -6.5 && -al / Math.max(0.5, c.v - v * 0.5) < secs;
  });
}
/** the way the route runs at s, as a heading */
function headingAtS(run, s) {
  const pts = run.route.pts, i = Math.max(1, Math.min(pts.length - 2, idxAtS(pts, Math.max(0, s))));
  return Math.atan2(pts[i + 1].x - pts[i - 1].x, pts[i + 1].z - pts[i - 1].z);
}
function posAtS(run, s) {
  const p = run.route.pts.find((q) => q.s >= s) || run.route.pts[run.route.pts.length - 1];
  return { x: p.x, z: p.z };
}
export { LANE };
