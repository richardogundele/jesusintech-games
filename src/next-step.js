// What to do after a lesson, a mock or the real test: one recommendation on the result card, with the
// button that starts it. An instructor does not end a lesson with a score and silence; they say what
// comes next and why. The rules:
//
//   lesson passed        the next lesson in the menu's order you have not passed yet; all passed, a mock
//   lesson not passed    the same lesson again, with the thing to work on
//   mock not passed      the lesson for the main fault on the sheet (dl25.js ADVICE), else another mock
//   mock passed          another mock until READY_STREAK passes in a row, then the real test
//   real not passed      the lesson for the main fault, then mocks again before the next real test
//   real passed          nothing to book: a short word on what passing means
//   stopped early        the same drive again (a generated test: the card's own "Retry this route")
//
// The streak counts the tests in state.uk.history, newest first: mocks that passed, back to the first
// that did not. A real test taken in between does not break it (it is not practice), nor does it count.

import { LESSONS } from './lessons.js';
import { PARK_PRACTICE_ON } from './kent/parked.js';

export const READY_STREAK = 3;

/** the lessons the menus offer for this gearbox, in their order (launcher.js and phone.js filter the same way) */
export function menuLessons(trans) {
  return LESSONS.filter((l) => l.world === 'kent' && !l.mock && (!l.trans || l.trans === trans) && (!l.park || PARK_PRACTICE_ON));
}

/** mock passes in a row, newest first, from the test history (the test just driven is already in it) */
export function mockStreak(history = []) {
  let n = 0;
  for (let i = history.length - 1; i >= 0; i--) {
    const h = history[i];
    if (h.kind === 'real') continue;
    if (!h.passed) break;
    n++;
  }
  return n;
}

/**
 * r: the result handed to the result screen (lessons.js report). uk: state.uk (lessons, history, licence).
 * Returns { why, label, action } or null. action: { kind: 'lesson', id } | { kind: 'mock' | 'real', centre, seed }.
 */
export function nextStep(r, uk) {
  if (!r || r.practice) return null; // Whitmore's fixtures: not reachable from the menus
  const trans = r.trans === 'auto' ? 'auto' : 'manual';
  const menu = menuLessons(trans);
  const title = (id) => menu.find((l) => l.id === id)?.title || null;
  // where a test was taken, to take the next one there too ('whole:a:b' is a cross-city mock; a real test is in one town)
  const centre = r.generated?.centre || (r.id === 'mock-canterbury' ? 'canterbury' : 'kent');
  const town = r.generated?.centreName || null;
  // the first thing on the sheet with a lesson to book, if that lesson is on the menu for this gearbox
  const fix = (r.brief?.improve || []).find((i) => i.lesson && title(i.lesson));
  const fixWhy = (f) => `${f.row}${f.where?.[0] ? ` (${f.where[0].split(':')[0]})` : ''}${f.x ? ' was marked dangerous' : f.s ? ' was marked serious' : ` cost you ${f.d} driving fault${f.d === 1 ? '' : 's'}`}.`;

  if (r.terminated === 'player') {
    if (!r.mock) return { why: 'You stopped before the end. Finish the lesson to get it marked.', label: `Again: ${r.title}`, action: { kind: 'lesson', id: r.id } };
    // a generated test already has "Retry this route" on the card: say so rather than add a second button for it
    if (r.generated) return { why: 'You stopped before the end, so there is no result. Retry this route to drive it again from the start.', label: null, action: null };
    return { why: 'You stopped before the end, so there is no result. Take it again from the start.', label: `Again: ${r.title}`, action: { kind: 'lesson', id: r.id } };
  }

  if (!r.mock) {
    if (!r.passed) {
      const tip = fix?.tip ? ` ${fix.tip}` : '';
      return { why: `Not passed yet. ${fix ? fixWhy(fix) : ''}${tip}`.trim(), label: `Try again: ${r.title}`, action: { kind: 'lesson', id: r.id } };
    }
    const i = menu.findIndex((l) => l.id === r.id);
    const order = [...menu.slice(i + 1), ...menu.slice(0, Math.max(0, i))]; // on from here, then any skipped earlier
    const next = order.find((l) => !uk?.lessons?.[l.id]?.passed);
    if (next) return { why: `Passed. Next on the list: ${next.title}. ${next.blurb || ''}`.trim(), label: `Next lesson: ${next.title}`, action: { kind: 'lesson', id: next.id } };
    return { why: 'Every lesson passed. Time to put it all together on a full mock test: about 15 minutes on a route you have not seen, marked exactly like the real one.', label: 'Take a mock test', action: { kind: 'mock', centre: 'kent', seed: null } };
  }

  if (r.real) {
    if (r.passed) {
      const why = uk?.licence === 'auto'
        ? 'You have passed in an automatic, so your licence is for automatics only. Pass a test in a manual to drive both.'
        : 'You have passed. Keep the habits that got you here: mirrors, signals and planning ahead, on every drive.';
      return { why, label: null, action: null };
    }
    if (fix) return { why: `Not this time. ${fixWhy(fix)} Work on it in the ${title(fix.lesson)} lesson, then pass ${READY_STREAK} mocks in a row before you book again.`, label: `Lesson: ${title(fix.lesson)}`, action: { kind: 'lesson', id: fix.lesson } };
    return { why: `Not this time. Pass ${READY_STREAK} mocks in a row before you book again.`, label: 'Take a mock test', action: { kind: 'mock', centre, seed: null } };
  }

  // a mock
  if (!r.passed) {
    if (fix) return { why: `${fixWhy(fix)} Practise it in the ${title(fix.lesson)} lesson, then come back for another mock.`, label: `Lesson: ${title(fix.lesson)}`, action: { kind: 'lesson', id: fix.lesson } };
    return { why: 'Have another go on a new route.', label: 'Another mock test', action: { kind: 'mock', centre, seed: null } };
  }
  const streak = mockStreak(uk?.history);
  const realAt = centre.startsWith('whole') ? 'any' : centre; // the real test is always in one town
  if (streak >= READY_STREAK) {
    return { why: `${streak} mock passes in a row. You are driving at test standard: book the real test${realAt !== 'any' && town ? ` in ${town}` : ''}.`, label: 'Take the real test', action: { kind: 'real', centre: realAt, seed: null } };
  }
  const left = READY_STREAK - streak;
  return { why: `Passed: ${streak} of ${READY_STREAK} mock passes in a row. ${left === 1 ? 'One more' : `${left} more`} on a new route and you are ready for the real test.`, label: 'Another mock test', action: { kind: 'mock', centre, seed: null } };
}
