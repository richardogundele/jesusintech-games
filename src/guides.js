// Study guides: what an instructor explains before and between lessons, with a picture for each part
// and a few questions at the end. Opened from the phone (Study), and the cockpit drill and the gear
// diagram also come up at the start of the lessons they belong to (main.js).
//
// The cockpit drill (DSSSM), setting the mirrors, the airbag and where to sit, the pedals and the gear
// stick, moving off (POM) with the six-point check, the clutch and gas balance, resting in neutral at a
// long wait, and the routine for junctions (MSPSL) with counting roads and roundabout exits.
// Questions: the first answer is the right one (the quiz shuffles them), as in lessons.js TELL_ME.

const svgWrap = (w, h, body, label) => `<svg viewBox="0 0 ${w} ${h}" width="100%" role="img" aria-label="${label}" xmlns="http://www.w3.org/2000/svg" font-family="system-ui, sans-serif">${body}</svg>`;

/** a right door mirror, set: the horizon across the middle, a sliver of your own car on the inside edge */
const MIRROR_SVG = svgWrap(320, 170, `
  <rect x="20" y="15" width="280" height="140" rx="40" fill="#cfe6f7" stroke="#333" stroke-width="4"/>
  <clipPath id="mclip"><rect x="20" y="15" width="280" height="140" rx="40"/></clipPath>
  <g clip-path="url(#mclip)">
    <rect x="20" y="85" width="280" height="70" fill="#8d8d8d"/>
    <path d="M150 85 L95 155 M150 85 L215 155" stroke="#fff" stroke-width="3" stroke-dasharray="10 8"/>
    <rect x="20" y="15" width="34" height="140" fill="#b3302b"/>
  </g>
  <line x1="12" y1="85" x2="308" y2="85" stroke="#1f6fb2" stroke-width="2" stroke-dasharray="4 4"/>
  <text x="160" y="50" text-anchor="middle" font-size="15" fill="#1d3b55">Sky: top half</text>
  <text x="200" y="130" text-anchor="middle" font-size="15" fill="#fff">Road: bottom half</text>
  <text x="37" y="168" text-anchor="middle" font-size="12" fill="#b3302b">your car</text>`, 'A door mirror: sky in the top half, road in the bottom half, a sliver of your own car on the inside edge');

/** C B A: the three pedals, left to right, and which foot works which */
const PEDALS_SVG = svgWrap(320, 170, `
  <g font-size="14" text-anchor="middle">
    <rect x="40" y="30" width="60" height="90" rx="10" fill="#3a3a3a"/><text x="70" y="82" fill="#fff" font-size="26" font-weight="700">C</text><text x="70" y="140" fill="currentColor">Clutch</text><text x="70" y="158" fill="currentColor" font-size="12">left foot</text>
    <rect x="130" y="30" width="60" height="90" rx="10" fill="#3a3a3a"/><text x="160" y="82" fill="#fff" font-size="26" font-weight="700">B</text><text x="160" y="140" fill="currentColor">Brake</text><text x="205" y="158" fill="currentColor" font-size="12">right foot</text>
    <rect x="225" y="20" width="44" height="100" rx="10" fill="#3a3a3a"/><text x="247" y="82" fill="#fff" font-size="26" font-weight="700">A</text><text x="247" y="140" fill="currentColor">Gas</text>
    <path d="M160 18 Q205 2 245 12" fill="none" stroke="#c8962f" stroke-width="3" marker-end="url(#ah)"/>
  </g>
  <defs><marker id="ah" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0 0 L10 5 L0 10 z" fill="#c8962f"/></marker></defs>`, 'The pedals: clutch on the left for the left foot, brake in the middle and accelerator on the right for the right foot');

/** the H-pattern of a five-speed box, as in the learner car: 1-5 and reverse, neutral across the middle */
const GEARS_SVG = svgWrap(320, 210, `
  <g stroke="#333" stroke-width="7" stroke-linecap="round" fill="none">
    <path d="M60 40 V170 M160 40 V170 M260 40 V170 M60 105 H260"/>
  </g>
  <g font-weight="700" font-size="22" text-anchor="middle">
    <circle cx="60" cy="40" r="19" fill="#c8962f"/><text x="60" y="48" fill="#111">1</text>
    <circle cx="60" cy="170" r="19" fill="#c8962f"/><text x="60" y="178" fill="#111">2</text>
    <circle cx="160" cy="40" r="19" fill="#c8962f"/><text x="160" y="48" fill="#111">3</text>
    <circle cx="160" cy="170" r="19" fill="#c8962f"/><text x="160" y="178" fill="#111">4</text>
    <circle cx="260" cy="40" r="19" fill="#c8962f"/><text x="260" y="48" fill="#111">5</text>
    <circle cx="260" cy="170" r="19" fill="#b3302b"/><text x="260" y="178" fill="#fff">R</text>
  </g>
  <text x="110" y="98" text-anchor="middle" font-size="14" fill="currentColor">N (neutral)</text>
  <g font-size="12" fill="currentColor" text-anchor="start">
    <text x="84" y="36">move off</text><text x="84" y="190">~10 mph</text>
    <text x="184" y="36">~17 mph</text><text x="184" y="190">~27 mph</text>
    <text x="260" y="78" text-anchor="middle">~38 mph</text>
  </g>`, 'The gear stick: first top left, second below it, third top middle, fourth below it, fifth top right, reverse bottom right, neutral across the middle');

/** the six-point check before moving off, round the car from the left */
const SIX_SVG = svgWrap(320, 230, `
  <rect x="125" y="45" width="70" height="140" rx="22" fill="#b3302b"/>
  <rect x="134" y="70" width="52" height="30" rx="6" fill="#cfe6f7"/>
  <rect x="134" y="140" width="52" height="22" rx="6" fill="#cfe6f7"/>
  <rect x="113" y="92" width="12" height="9" rx="3" fill="#333"/><rect x="195" y="92" width="12" height="9" rx="3" fill="#333"/>
  <defs><marker id="sa" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M0 0 L10 5 L0 10 z" fill="#1f6fb2"/></marker></defs>
  <g stroke="#1f6fb2" stroke-width="3" fill="none" marker-end="url(#sa)">
    <path d="M150 105 L80 205"/><path d="M119 97 L45 120"/><path d="M160 85 L160 160"/>
    <path d="M160 85 L160 18"/><path d="M201 97 L275 120"/><path d="M170 105 L240 205"/>
  </g>
  <g font-weight="700" font-size="15" text-anchor="middle" fill="#fff">
    <circle cx="74" cy="214" r="13" fill="#1f6fb2"/><text x="74" y="219">1</text>
    <circle cx="36" cy="124" r="13" fill="#1f6fb2"/><text x="36" y="129">2</text>
    <circle cx="160" cy="174" r="13" fill="#1f6fb2"/><text x="160" y="179">3</text>
    <circle cx="160" cy="14" r="13" fill="#1f6fb2"/><text x="160" y="19">4</text>
    <circle cx="284" cy="124" r="13" fill="#1f6fb2"/><text x="284" y="129">5</text>
    <circle cx="246" cy="214" r="13" fill="#1f6fb2"/><text x="246" y="219">6</text>
  </g>`, 'The six-point check: 1 over the left shoulder, 2 left mirror, 3 interior mirror, 4 ahead, 5 right mirror, 6 over the right shoulder');

/** the clutch and gas see-saw: as the left foot comes up, the right foot goes down */
const SEESAW_SVG = svgWrap(320, 150, `
  <path d="M60 95 L260 55" stroke="#333" stroke-width="8" stroke-linecap="round"/>
  <path d="M160 75 L140 125 H180 Z" fill="#c8962f"/>
  <defs><marker id="sb" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0 0 L10 5 L0 10 z" fill="#2f9e57"/></marker></defs>
  <path d="M60 80 V30" stroke="#2f9e57" stroke-width="4" marker-end="url(#sb)"/>
  <path d="M260 40 V95" stroke="#2f9e57" stroke-width="4" marker-end="url(#sb)"/>
  <g font-size="14" text-anchor="middle" fill="currentColor">
    <text x="60" y="122">Clutch (left foot)</text><text x="60" y="140">slowly UP to the bite</text>
    <text x="260" y="122">Gas (right foot)</text><text x="260" y="140">gently DOWN</text>
  </g>`, 'A see-saw: as the left foot lets the clutch up, the right foot presses the gas down');

export const GUIDES = [
  {
    id: 'cockpit', title: 'Cockpit drill (DSSSM)', blurb: 'Doors, seat, steering, seatbelt, mirrors: before every drive. With setting the mirrors and the airbag.',
    pages: [
      { h: 'Before the engine: DSSSM', html: `<ol class="steps">
          <li><b>D</b>oors: all shut properly.</li>
          <li><b>S</b>eat: press the clutch to the floor with your knee still a little bent.</li>
          <li><b>S</b>teering: wrists rest on the top of the wheel with your back against the seat.</li>
          <li><b>S</b>eatbelt: yours on, and your passengers'.</li>
          <li><b>M</b>irrors: the inside one, then both door mirrors.</li></ol>
          <p>On the test you do this before you move. The car doesn't start until you are sitting right.</p>` },
      { h: 'Setting the mirrors', svg: MIRROR_SVG, html: `<p><b>Inside mirror:</b> the whole of the back window in it, without moving your head.</p>
          <p><b>Door mirrors:</b> the horizon across the middle, <b>half sky, half road</b>, and only a <b>sliver of your own car</b> (about a tenth) on the inside edge. More car than that and you are watching your own doors, not the road.</p>
          <p>In the game, <b>Q</b> is your mirror check.</p>` },
      { h: 'Where to sit, and the airbag', html: `<p>The airbag fills in about 30 milliseconds, faster than a blink, and comes out of the wheel very hard. Sit with your <b>chest at least 25 cm (10 inches) from the middle of the wheel</b> so it has room to open before it meets you.</p>
          <p>SRS on the wheel means <b>Supplemental</b> Restraint System: it works <b>with</b> the seatbelt, never instead of it. Without a belt you are thrown into the bag as it fires.</p>
          <p>Head restraint: the rigid part at least as high as your eyes or the top of your ears, close to the back of your head.</p>` },
    ],
    quiz: [
      { q: 'What does DSSSM stand for?', a: ['Doors, seat, steering, seatbelt, mirrors.', 'Doors, signal, speed, steering, mirrors.', 'Drive, stop, signal, steer, move.', 'Doors, seat, signal, seatbelt, move off.'] },
      { q: 'How should a door mirror be set?', a: ['Horizon across the middle, and a small sliver of your own car on the inside edge.', 'Mostly your own car, so you can judge where your doors are.', 'Pointed down at the kerb, so you can see the white line.', 'Mostly sky, so you can see lorries coming from far behind.'] },
      { q: 'How far should your chest be from the middle of the steering wheel?', a: ['At least 25 cm (10 inches), so the airbag can open before it reaches you.', 'As close as is comfortable, so you can steer with bent arms.', 'About 10 cm, so the airbag catches you sooner.', 'It does not matter as long as you wear your seatbelt.'] },
      { q: 'What does SRS on the steering wheel tell you?', a: ['The airbag is a supplemental restraint: it works with the seatbelt, not instead of it.', 'The car has a speed restriction system fitted.', 'The steering is power-assisted.', 'You can drive without a seatbelt in the front seats.'] },
    ],
  },
  {
    id: 'controls', title: 'Pedals and gears', blurb: 'C-B-A and which foot works which, the gear stick drawn out, what each gear is for, and resting at a long wait.',
    pages: [
      { h: 'The pedals: C, B, A', svg: PEDALS_SVG, html: `<p>Left to right: <b>C</b>lutch, <b>B</b>rake, <b>A</b>ccelerator. Your <b>left foot works only the clutch</b>. Your <b>right foot</b> pivots on its heel between the brake and the gas, and never touches the clutch.</p>
          <p>Clutch fully down = the engine is cut off from the wheels. You press it to change gear and just before the car stops, so it doesn't stall.</p>
          <p>In the game: clutch <b>C</b> (or Shift), brake <b>B</b>/↓, gas <b>A</b>/↑.</p>` },
      { h: 'The gear stick', svg: GEARS_SVG, html: `<p>Neutral is the line across the middle: the stick wobbles side to side and nothing drives the wheels. Learn the pattern well enough to change gear <b>without looking down</b>.</p>
          <p><b>1st</b> to move off · <b>2nd</b> from about 10 mph, slow traffic, most junctions and roundabouts · <b>3rd</b> from about 17 · <b>4th</b> from about 27 · <b>5th</b> from about 38 on faster roads. Reverse is in a different place in different cars; this one is bottom right.</p>
          <p>In the game: keys <b>1</b> to <b>5</b>, <b>N</b> and <b>R</b>, clutch down for every change.</p>` },
      { h: 'Stopped? Back to first', html: `<p>Every time the car comes to a complete stop, <b>select first gear</b> before you move again. Second and third are for keeping a car moving, not for starting one: try to pull away in them and the engine shudders and stalls.</p>
          <p>Slowing down is <b>brake first, clutch late</b>: brake with the car still in gear (the engine helps slow you), and press the clutch down only as you get to walking pace. Clutch down early is coasting: you lose engine braking and some control, and it is marked.</p>` },
      { h: 'A long wait: rest in neutral', html: `<p>Stopped at lights or in a queue for more than a few seconds? <b>Handbrake on, neutral, and take your left foot off the clutch.</b> Holding the clutch down fights a strong spring for nothing: it is what makes your leg ache.</p>
          <p>When the lights are about to change (red and amber together), clutch down, first gear, find the bite, ready to go.</p>
          <p>In the game: <b>Space</b> is the handbrake, <b>N</b> neutral.</p>` },
    ],
    quiz: [
      { q: 'Which pedal does your left foot work?', a: ['Only the clutch.', 'The clutch and the brake.', 'The brake, when you need to stop quickly.', 'Whichever pedal is nearest.'] },
      { q: 'The car has stopped at a junction in second gear. Before you move off again you should…', a: ['Select first gear.', 'Stay in second: it is smoother.', 'Select third, ready to build speed.', 'Select neutral and move off with the gas.'] },
      { q: 'You are slowing down for a junction. What comes first?', a: ['The brake, with the car still in gear; the clutch goes down late, near walking pace.', 'The clutch, fully down, then the brake.', 'Neutral, then the brake.', 'The handbrake, then the clutch.'] },
      { q: 'You will be waiting at red lights for a while. What is best?', a: ['Handbrake on, neutral, and your foot off the clutch.', 'Clutch held down in first, ready to go.', 'Hold the car on the biting point.', 'Engine off, in gear.'] },
      { q: 'Which gear is first in the learner car?', a: ['Top left.', 'Bottom left.', 'Top right.', 'Bottom right.'] },
    ],
  },
  {
    id: 'moveoff', title: 'Moving off: POM and the six-point check', blurb: 'Prepare, observe, move; the six places to look before you pull out; and the clutch and gas see-saw.',
    pages: [
      { h: 'POM: prepare, observe, move', html: `<ol class="steps">
          <li><b>Prepare:</b> clutch down, first gear, a little gas (a steady hum), then lift the clutch slowly to the <b>biting point</b>: the engine note drops and the car pulls against the handbrake. Keep both feet still.</li>
          <li><b>Observe:</b> the six-point check (next page). Signal if anyone would benefit.</li>
          <li><b>Move:</b> handbrake off, keep the clutch still for a moment as you roll, then lift it smoothly the rest of the way and add a little gas.</li></ol>` },
      { h: 'The six-point check', svg: SIX_SVG, html: `<p>Before you pull away, look all the way round from left to right:</p>
          <ol class="steps"><li>Over your <b>left shoulder</b> (the pavement, cyclists).</li><li>The <b>left mirror</b>.</li><li>The <b>inside mirror</b>.</li><li><b>Ahead</b>, through the windscreen.</li><li>The <b>right mirror</b>.</li><li>Over your <b>right shoulder</b>: the blind spot, last, just before you go.</li></ol>
          <p>In the game <b>Q</b> stands for this look. It counts for a few seconds, so look and then go.</p>` },
      { h: 'Clutch and gas: a see-saw', svg: SEESAW_SVG, html: `<p>As your <b>left foot lifts</b> the clutch towards the bite, your <b>right foot presses</b> a little more gas: the engine needs that help to pull the car. Up a little on the left, down a little on the right.</p>
          <p>Below walking pace, the clutch controls the speed (<b>clutch control</b>): lift it a coin's thickness to creep, press it a coin's thickness to slow. Clutch <b>up</b> = more drive; clutch <b>down</b> = less. Lift it too far with too little gas and the car stalls.</p>
          <p>Stalled? Clutch down, neutral, <b>I</b> to restart, then prepare again.</p>` },
      { h: 'Narrow streets with parked cars', html: `<p>Leave <b>a car door's width</b> (about a metre) between you and parked cars; if there isn't room, go slower. Look well ahead: if a car is coming and the gap is on your side, find a space between the parked cars on your left and <b>hold back</b> there, clutch down, until it has passed.</p>` },
    ],
    quiz: [
      { q: 'What does POM stand for?', a: ['Prepare, observe, move.', 'Position, observe, mirrors.', 'Pull out, observe, move.', 'Prepare, overtake, merge.'] },
      { q: 'Which is the last check before you pull away from the left kerb?', a: ['Over your right shoulder, for the blind spot.', 'The inside mirror.', 'Over your left shoulder, for the pavement.', 'The left door mirror.'] },
      { q: 'You lift the clutch towards the biting point. What does the right foot do?', a: ['Presses the gas a little, to help the engine take the load.', 'Comes off the gas completely.', 'Covers the brake.', 'Nothing: the clutch does it all.'] },
      { q: 'Creeping at walking pace, you want to go a little slower. You…', a: ['Press the clutch down a coin\'s thickness.', 'Lift the clutch a little higher.', 'Press more gas.', 'Select second gear.'] },
      { q: 'How much room should you leave when passing parked cars?', a: ['About a car door\'s width; if there isn\'t room, go slower.', 'As little as you can, to stay away from oncoming cars.', 'A hand\'s width.', 'None: they are parked.'] },
    ],
  },
  {
    id: 'junctions', title: 'Junctions, roundabouts and directions', blurb: 'Mirrors, signal, position, speed, look; counting "the second road on the left"; roundabout lanes and exits.',
    pages: [
      { h: 'MSPSL: every junction, every hazard', html: `<ol class="steps">
          <li><b>M</b>irrors: the inside one and the one on the side you are turning.</li>
          <li><b>S</b>ignal: in good time.</li>
          <li><b>P</b>osition: about a metre from the kerb for a left; just left of the centre line for a right.</li>
          <li><b>S</b>peed: brake first, then the gear for the turn (usually second; first if it is closed or blind).</li>
          <li><b>L</b>ook: right, left, right again, and decide.</li></ol>
          <p>Start early. Panic at a junction is nearly always arriving too fast: slow down sooner and you have time to think.</p>` },
      { h: '"Take the second road on the left"', html: `<p>Count the roads <b>on that side</b> that you could turn into, from where you are told: the first one you pass is "one", the one you turn into is "two". Don't count driveways, car park entrances or no-entry roads. An examiner gives the direction after any of those, never asking you to count past one.</p>
          <p>Say it back to yourself: "second on the left". Pass the first, then mirrors and signal for the second, not before: signal early and the car waiting at the first road thinks you are turning into it.</p>` },
      { h: 'Roundabouts', html: `<p><b>Give way to traffic from your right.</b> Look right as you arrive; if the way from the right is clear, go.</p>
          <p>Think of a clock, coming in at 6. <b>Left</b> (first exit): left lane, signal left. <b>Straight on</b> (12 o'clock): usually the left lane (follow the arrows), no signal on the way in. <b>Right</b> (3 o'clock or further): right lane, signal right, stay on the inside.</p>
          <p>Leaving: <b>signal left as you pass the exit before yours</b>, check your left mirror, and leave. Count every exit as you pass it. In the wrong lane? Follow it and take its exit. Cutting across is what fails tests; a wrong exit taken safely doesn't.</p>` },
    ],
    quiz: [
      { q: 'What is the order of the hazard routine?', a: ['Mirrors, signal, position, speed, look.', 'Signal, mirrors, position, speed, look.', 'Look, signal, mirrors, speed, position.', 'Position, mirrors, signal, look, speed.'] },
      { q: '"Take the second road on the left." Between you and the turn there is a side road on the left and a car park entrance on the right. Which do you take?', a: ['The left turning after the first side road on the left.', 'The first road on the left.', 'The car park entrance.', 'The first road on either side after the car park.'] },
      { q: 'When do you signal left to leave a roundabout at the third exit?', a: ['As you pass the second exit, the one before yours.', 'As you enter the roundabout.', 'As you pass the first exit.', 'After you have left the roundabout.'] },
      { q: 'At a roundabout you give way to…', a: ['Traffic coming from your right.', 'Traffic coming from your left.', 'Traffic waiting to join on the far side.', 'Nobody once you are on it.'] },
      { q: 'You are in the wrong lane on a roundabout for your exit. You should…', a: ['Follow your lane safely and take its exit, then find another way.', 'Cut across to the right lane when there is a gap.', 'Stop on the roundabout and wait for a gap.', 'Signal and move over; the others will let you.'] },
    ],
  },
];

/**
 * The modal: one page at a time, Back / Next, then the questions (through the game's quiz, so a wrong
 * answer shows the right one). hooks: { open(), close(), quiz(item) -> Promise<bool|null>, toast(t) }.
 * Resolves when the guide is closed.
 */
export function showGuide(id, hooks, { pages = null, quiz = true, title = null } = {}) {
  const g = GUIDES.find((x) => x.id === id);
  if (!g) return Promise.resolve();
  const list = pages ? pages.map((i) => g.pages[i]).filter(Boolean) : g.pages;
  return new Promise((resolve) => {
    const el = overlay();
    let i = 0;
    hooks.open?.();
    const close = async (toQuiz) => {
      el.classList.add('hidden');
      el.onclick = null;
      document.removeEventListener('keydown', onKey, true);
      if (toQuiz) await quizRun(g.title, g.quiz, hooks);
      hooks.close?.();
      resolve();
    };
    const onKey = (e) => {
      const onButton = e.target.closest?.('button');
      if (e.code === 'Tab') keepGuideFocus(e, el);
      else if (e.code === 'ArrowRight' || (!onButton && (e.code === 'Enter' || e.code === 'Space'))) {
        e.preventDefault();
        e.stopPropagation();
        (el.querySelector('[data-g="next"]') || el.querySelector('[data-g="test"]'))?.click();
      }
      else if (e.code === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); el.querySelector('[data-g="back"]')?.click(); }
      else if (e.code === 'Escape') { e.preventDefault(); e.stopPropagation(); close(false); }
      else e.stopPropagation();
    };
    document.addEventListener('keydown', onKey, true);
    const draw = () => {
      const p = list[i], last = i === list.length - 1;
      el.querySelector('.modal').innerHTML = `<div class="quiz-head"><div class="eyebrow">${title || g.title}${list.length > 1 ? ` · ${i + 1} of ${list.length}` : ''}</div><button class="quiz-x" type="button" data-g="x" aria-label="Close">✕</button></div>
        <h2 id="guide-page-title" tabindex="-1">${p.h}</h2>${p.svg ? `<div class="guide-pic">${p.svg}</div>` : ''}<div class="guide-text">${p.html}</div>
        <div class="guide-nav">${i ? '<button type="button" class="ghost" data-g="back">Back</button>' : '<span></span>'}
          ${last && quiz && g.quiz?.length ? '<button type="button" class="ghost" data-g="done">Done</button><button type="button" data-g="test">Test me</button>' : `<button type="button" data-g="next">${last ? 'Got it' : 'Next'}</button>`}</div>`;
      el.querySelector('.modal').scrollTop = 0;
      el.querySelector('#guide-page-title').focus({ preventScroll: true });
    };
    el.onclick = (e) => {
      const b = e.target.closest('[data-g]'); if (!b) return;
      const k = b.dataset.g;
      if (k === 'x' || k === 'done') close(false);
      else if (k === 'test') close(true);
      else if (k === 'back') { i = Math.max(0, i - 1); draw(); }
      else if (k === 'next') { if (i === list.length - 1) close(false); else { i++; draw(); } }
    };
    el.dataset.theme = hooks.theme?.() || 'light';
    el.classList.remove('hidden');
    draw();
  });
}

async function quizRun(title, qs, hooks, n = qs.length) {
  const pick = [...qs].sort(() => Math.random() - 0.5).slice(0, n);
  let right = 0, seen = 0;
  for (let k = 0; k < pick.length; k++) {
    const ok = await hooks.quiz({ ...pick[k], title: `${title} · ${k + 1} of ${pick.length}`, cancelable: true, reveal: true, autoAdvance: false });
    if (ok == null) break;
    seen++; if (ok) right++;
  }
  if (seen) hooks.toast?.(`${title}: ${right} of ${seen} right`, 3200);
}

/** "Test me on everything": a mix from every guide and the show me / tell me questions */
export function testEverything(hooks, extra = [], n = 12) {
  const all = [...GUIDES.flatMap((g) => g.quiz), ...extra];
  hooks.open?.();
  return quizRun('Test me', all, hooks, n).then(() => hooks.close?.());
}

/**
 * The cockpit drill as a checklist, at the start of a first lesson: tick D, S, S, S, M in order,
 * with the mirror picture on the last one. Resolves when the learner is ready.
 */
export function cockpitCheck(hooks) {
  const items = [['Doors', 'All shut properly.'], ['Seat', 'Clutch to the floor with your knee still a little bent; chest at least 25 cm from the wheel.'], ['Steering', 'Wrists rest on top of the wheel, back against the seat.'], ['Seatbelt', 'On, and lying flat.'], ['Mirrors', 'Inside: the whole back window. Doors: half sky, half road, a sliver of the car.']];
  return new Promise((resolve) => {
    const el = overlay();
    let done = 0;
    hooks.open?.();
    const draw = () => {
      el.querySelector('.modal').innerHTML = `<div class="quiz-head"><div class="eyebrow">Cockpit drill · before you start</div></div>
        <h2 id="guide-page-title" tabindex="-1">Doors, seat, steering, seatbelt, mirrors</h2>
        <div class="cockpit">${items.map(([t, s], k) => `<button type="button" class="${k < done ? 'ticked' : k === done ? 'next' : ''}" data-k="${k}" ${k > done ? 'disabled' : ''}><b>${k < done ? '✓' : t[0]}</b><span><strong>${t}</strong> ${s}</span></button>`).join('')}</div>
        ${done >= 4 ? `<div class="guide-pic small">${MIRROR_SVG}</div>` : ''}
        <div class="guide-nav"><span class="note">${done < items.length ? 'Tick each one in order (or press Enter).' : 'Ready to drive.'}</span><button type="button" data-g="go" ${done < items.length ? 'disabled' : ''}>Start the lesson</button></div>`;
    };
    const finish = () => { el.classList.add('hidden'); el.onclick = null; document.removeEventListener('keydown', onKey, true); hooks.close?.(); resolve(); };
    const tick = () => {
      if (done >= items.length) return;
      done++;
      hooks.sfx?.('cp');
      draw();
      el.querySelector('.cockpit .next, [data-g="go"]:enabled').focus();
    };
    const onKey = (e) => {
      e.stopPropagation();
      if (e.code === 'Tab') keepGuideFocus(e, el);
      if (e.code === 'Enter' || e.code === 'Space') {
        e.preventDefault();
        if (done < items.length) tick(); else finish();
      }
    };
    document.addEventListener('keydown', onKey, true);
    el.onclick = (e) => {
      const b = e.target.closest('button'); if (!b || b.disabled) return;
      if (b.dataset.g === 'go') finish(); else if (+b.dataset.k === done) tick();
    };
    el.dataset.theme = hooks.theme?.() || 'light';
    el.classList.remove('hidden');
    draw();
    el.querySelector('#guide-page-title').focus({ preventScroll: true });
  });
}

function keepGuideFocus(e, guide) {
  e.stopPropagation();
  const buttons = [...guide.querySelectorAll('button:enabled')];
  const boundary = e.shiftKey ? buttons[0] : buttons.at(-1);
  if (document.activeElement === boundary || !guide.contains(document.activeElement)
      || (e.shiftKey && document.activeElement.id === 'guide-page-title')) {
    e.preventDefault();
    (e.shiftKey ? buttons.at(-1) : buttons[0])?.focus();
  }
}

function overlay() {
  let el = document.getElementById('guide');
  if (!el) {
    el = document.createElement('div');
    el.id = 'guide';
    el.className = 'screen hidden';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-labelledby', 'guide-page-title');
    el.innerHTML = '<div class="modal quiz guide"></div>';
    document.body.appendChild(el);
  }
  return el;
}
