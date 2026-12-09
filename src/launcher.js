// Game entrance Mode Hub: opens when clicking Start on the title screen (or Main menu from Pause).
// Gives one-click access to Mock Tests, the Real Driving Test, Guided Skill Lessons, Free Drive,
// the 12-Town Pass Tracker, Road Signs & Theory Quizzes, Study Guides, Controls, and About & Support.
import { state } from './state.js';
import { LESSONS } from './lessons.js';
import { GUIDES } from './guides.js';
import { DL25_ROWS } from './dl25.js';
import { PARKED_ON } from './kent/parked.js';
import { CITY } from '../tools/driving-city.mjs';
import { CARS, LEARNER, HOME_FLEET } from './catalog.js';
import { SITE } from './site-config.js';

const $ = (id) => document.getElementById(id);
const esc = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const TOWNS_ALPHA = [...CITY.areas].sort((a, b) => a.name.localeCompare(b.name));
const DL25_LABEL = Object.fromEntries(DL25_ROWS.map(([k, l]) => [k, l]));

// Map each DL25 row key to the most helpful practice drill/lesson
function weakSpotAction(rowKey, trans) {
  switch (rowKey) {
    case 'control':
      return trans === 'manual'
        ? { act: 'lesson', id: 'clutch', label: 'Practice clutch & gears' }
        : { act: 'lesson', id: 'autocontrols', label: 'Practice car controls' };
    case 'moveoff':
      return { act: 'lesson', id: 'moveoff', label: 'Practice moving off' };
    case 'junctions':
    case 'mirrors':
    case 'signals':
    case 'judgement':
      return { act: 'lesson', id: 'junctions', label: 'Practice junctions' };
    case 'positioning':
    case 'progress':
    case 'awareness':
    case 'clearance':
      return { act: 'lesson', id: 'roundabouts', label: 'Practice roundabouts' };
    case 'pedestrian':
    case 'response':
      return { act: 'lesson', id: 'crossings', label: 'Practice crossings & lights' };
    case 'speed':
    case 'following':
      return { act: 'lesson', id: 'dual', label: 'Practice dual carriageways' };
    case 'estop':
    case 'revright':
    case 'fwdpark':
    case 'revpark':
    case 'stops':
      return { act: 'lesson', id: 'manoeuvres', label: 'Practice manoeuvres' };
    case 'showme':
      return { act: 'testall', id: '', label: 'Practice Show Me / Tell Me' };
    default:
      return { act: 'view', id: 'practice', label: 'Practice a skill' };
  }
}

const ICONS = {
  mock: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2"/><rect x="9" y="3" width="6" height="4" rx="1"/><path d="m9 14 2 2 4-4"/></svg>`,
  real: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/></svg>`,
  practice: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2"/></svg>`,
  freedrive: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2.2"/><path d="M3.6 10h16.8M12 14.2V21"/></svg>`,
  towns: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 21s-6-5.3-6-10a6 6 0 1 1 12 0c0 4.7-6 10-6 10z"/><circle cx="12" cy="11" r="2.2"/></svg>`,
  signs: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 2.5 19.5a1 1 0 0 0 .87 1.5h17.26a1 1 0 0 0 .87-1.5L12 3z"/><path d="M12 9v4M12 17h.01"/></svg>`,
  quiz: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 0 1 4.7 1.2c0 1.6-2.2 2-2.2 3.3"/><path d="M12 17.5h.01"/></svg>`,
  guides: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>`,
  keys: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="5" width="20" height="14" rx="2"/><path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M7 15h10"/></svg>`,
  heart: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8l1 1.1L12 21.2l7.8-7.7 1-1.1a5.5 5.5 0 0 0 0-7.8z"/></svg>`,
};

export class Launcher {
  constructor(hooks) {
    this.hooks = hooks;
    this.el = $('launcher');
    this.body = $('launcher-body');
    this.view = 'home'; // home | practice | towns | guides | about
    this.inGame = false;
    this.mockCentre = 'any';
    this.realCentre = 'any';
    this.freeCar = 'foot';
    this.resetArmed = false;
    this.noticeText = '';

    this.el.addEventListener('change', (e) => {
      const sel = e.target.closest('select[data-pick]');
      if (!sel) return;
      if (sel.dataset.pick === 'mock') this.mockCentre = sel.value;
      if (sel.dataset.pick === 'real') this.realCentre = sel.value;
      if (sel.dataset.pick === 'car') this.freeCar = sel.value;
    });

    this.el.addEventListener('click', (e) => {
      if (e.target.closest('select') || e.target.closest('a')) return;
      const btn = e.target.closest('[data-act]');
      if (!btn) return;
      const act = btn.dataset.act;
      const id = btn.dataset.id;

      if (act === 'trans') {
        this.hooks.setTrans(id);
        this.render();
        return;
      }
      if (act === 'view') {
        this.view = id;
        this.resetArmed = false;
        this.render();
        return;
      }
      if (act === 'resume') {
        this.hooks.resume();
        return;
      }
      if (act === 'mock') {
        this.hooks.startTest(id || this.mockCentre, 'mock');
        return;
      }
      if (act === 'real') {
        this.hooks.startTest(id || this.realCentre, 'real');
        return;
      }
      if (act === 'freedrive') {
        this.hooks.startFreeDrive(this.freeCar);
        return;
      }
      if (act === 'lesson') {
        this.hooks.startLesson(id);
        return;
      }
      if (act === 'signs') {
        this.hooks.signDrill();
        return;
      }
      if (act === 'testall') {
        this.hooks.testAll();
        return;
      }
      if (act === 'guide') {
        this.hooks.guide(id);
        return;
      }
      if (act === 'controls') {
        this.hooks.controls();
        return;
      }
      if (act === 'reset') {
        if (!this.resetArmed) {
          this.resetArmed = true;
          this.render();
          return;
        }
        this.resetArmed = false;
        this.hooks.resetProgress?.();
        this.render();
      }
    });
  }

  get open() {
    return !this.el.classList.contains('hidden');
  }

  show(v, opts = {}) {
    if (opts.inGame !== undefined) this.inGame = !!opts.inGame;
    if (opts.view) this.view = opts.view;
    if (opts.notice !== undefined) this.noticeText = opts.notice || '';
    if (!v) this.resetArmed = false;
    this.el.classList.toggle('hidden', !v);
    if (v) this.render();
  }

  back() {
    if (this.view !== 'home') {
      this.view = 'home';
      this.resetArmed = false;
      this.render();
      return true;
    }
    if (this.inGame) {
      this.hooks.resume();
      return true;
    }
    return false;
  }

  lessonsFor(trans) {
    return LESSONS.filter((l) => l.world === 'kent' && !l.mock && (!l.trans || l.trans === trans) && (!l.park || PARKED_ON));
  }

  /** Per-town pass progress computed purely from local test history */
  townStats() {
    const map = {};
    for (const a of CITY.areas) map[a.id] = { id: a.id, name: a.name, tries: 0, passes: 0, realPass: false, manualPass: false, bestMinor: null };
    for (const t of state.uk.history || []) {
      const id = t.centre === 'herne' ? 'kent' : t.centre;
      const rec = map[id];
      if (!rec) continue;
      rec.tries += 1;
      if (t.passed) {
        rec.passes += 1;
        if (t.kind === 'real') rec.realPass = true;
        if (t.trans === 'manual') rec.manualPass = true;
        const m = Math.max(0, Number(t.minor) || 0);
        rec.bestMinor = rec.bestMinor == null ? m : Math.min(rec.bestMinor, m);
      }
    }
    const passedCount = Object.values(map).filter((r) => r.passes > 0).length;
    return { map, passedCount, total: CITY.areas.length };
  }

  /** Most common DL25 fault row across recent tests */
  weakSpot() {
    const h = (state.uk.history || []).slice(-10);
    if (!h.length) return null;
    const score = {};
    for (const t of h) {
      for (const [k, v] of Object.entries(t.rows || {})) {
        const arr = Array.isArray(v) ? v : [0, 0, 0];
        score[k] = (score[k] || 0) + (arr[0] || 0) + 3 * ((arr[1] || 0) + (arr[2] || 0));
      }
    }
    const top = Object.entries(score).sort((a, b) => b[1] - a[1])[0];
    if (!top || top[1] <= 0) return null;
    return { key: top[0], label: DL25_LABEL[top[0]] || top[0] };
  }

  townOptions(selected, includeLong = false, tStats = null) {
    const stats = tStats || this.townStats();
    const opts = [
      `<option value="any"${selected === 'any' ? ' selected' : ''}>Any UK town (random)</option>`,
      ...(includeLong ? [`<option value="whole"${selected === 'whole' ? ' selected' : ''}>Long cross-city mock (~30 min)</option>`] : []),
      ...TOWNS_ALPHA.map((t) => {
        const r = stats.map[t.id];
        const mark = r?.passes ? `✓ ${t.name} (best: ${r.bestMinor})` : t.name;
        return `<option value="${esc(t.id)}"${selected === t.id ? ' selected' : ''}>${esc(mark)}</option>`;
      }),
    ];
    return opts.join('');
  }

  carOptions(selected) {
    const labelFor = (id) => {
      const s = id === 'learner' ? LEARNER : CARS[id];
      if (!s) return id;
      return `${s.maker} ${s.model}${s.category ? ` · ${s.category}` : ''}`;
    };
    const opts = [
      `<option value="foot"${selected === 'foot' ? ' selected' : ''}>At the house (walk &amp; pick any car)</option>`,
      ...HOME_FLEET.map((id) => `<option value="${esc(id)}"${selected === id ? ' selected' : ''}>${esc(labelFor(id))}</option>`),
    ];
    return opts.join('');
  }

  gearboxToggle(trans) {
    return `<div class="launch-seg" role="radiogroup" aria-label="Gearbox">
      <button type="button" role="radio" class="${trans === 'auto' ? 'on' : ''}" data-act="trans" data-id="auto" aria-checked="${trans === 'auto'}">Automatic</button>
      <button type="button" role="radio" class="${trans === 'manual' ? 'on' : ''}" data-act="trans" data-id="manual" aria-checked="${trans === 'manual'}">Manual</button>
    </div>`;
  }

  smartBanner(trans, tStats) {
    const h = state.uk.history || [];
    const doneLessons = Object.values(state.uk.lessons || {}).filter((x) => x?.tries > 0).length;
    const isNew = h.length === 0 && doneLessons === 0;

    if (isNew) {
      const firstId = trans === 'manual' ? 'clutch' : 'moveoff';
      const firstName = trans === 'manual' ? 'Clutch control' : 'Moving off';
      return `<div class="launch-banner fresh">
        <div class="lb-copy">
          <strong>New here?</strong> Start with <b>${firstName}</b> (5 min) or check the keyboard controls before your first mock test.
        </div>
        <div class="lb-actions">
          <button type="button" class="lb-btn gold" data-act="lesson" data-id="${firstId}">Try ${firstName}</button>
          <button type="button" class="lb-btn" data-act="controls">Controls</button>
        </div>
      </div>`;
    }

    const weak = this.weakSpot();
    const passed = h.filter((t) => t.passed).length;
    if (weak) {
      const fix = weakSpotAction(weak.key, trans);
      return `<div class="launch-banner">
        <div class="lb-copy">
          <strong>Focus area:</strong> Most common fault lately is <b>${esc(weak.label)}</b> · ${tStats.passedCount} of ${tStats.total} UK towns passed.
        </div>
        <div class="lb-actions">
          <button type="button" class="lb-btn gold" data-act="${fix.act}" data-id="${esc(fix.id)}">${esc(fix.label)}</button>
          <button type="button" class="lb-btn" data-act="view" data-id="towns">Towns (${tStats.passedCount}/${tStats.total})</button>
        </div>
      </div>`;
    }

    return `<div class="launch-banner">
      <div class="lb-copy">
        <strong>Your progress:</strong> ${h.length ? `${passed} of ${h.length} test${h.length === 1 ? '' : 's'} passed` : `${doneLessons} lesson${doneLessons === 1 ? '' : 's'} practised`} · <b>${tStats.passedCount} of ${tStats.total} UK towns</b> passed.
      </div>
      <div class="lb-actions">
        <button type="button" class="lb-btn" data-act="view" data-id="towns">12-town tracker &rarr;</button>
      </div>
    </div>`;
  }

  render() {
    const trans = state.uk.trans;
    const noticeHtml = this.noticeText
      ? `<div class="launch-notice">${esc(this.noticeText)}</div>`
      : '';
    if (this.view === 'practice') {
      this.body.innerHTML = noticeHtml + this.renderPractice(trans);
    } else if (this.view === 'towns') {
      this.body.innerHTML = noticeHtml + this.renderTowns(trans);
    } else if (this.view === 'guides') {
      this.body.innerHTML = noticeHtml + this.renderGuides();
    } else if (this.view === 'about') {
      this.body.innerHTML = noticeHtml + this.renderAbout();
    } else {
      this.body.innerHTML = noticeHtml + this.renderHome(trans);
    }
    this.body.scrollTop = 0;
  }

  renderHome(trans) {
    const uk = state.uk;
    const h = uk.history || [];
    const passed = h.filter((t) => t.passed).length;
    const tStats = this.townStats();
    const lic = uk.licence === 'full' ? 'Full UK licence' : uk.licence === 'auto' ? 'Automatic licence' : 'Provisional licence';
    const statusLine = h.length ? `${lic} · ${h.length} test${h.length === 1 ? '' : 's'} (${passed} passed)` : `${lic} · 12 real UK towns`;
    const lessons = this.lessonsFor(trans);
    const preview = lessons.slice(0, 3).map((l) => l.title.replace(/^Parking practice:\s*/i, ''));
    const more = Math.max(0, lessons.length - preview.length);
    const skillBlurb = trans === 'manual'
      ? 'Clutch control, gears, moving off, junctions, roundabouts, crossings, dual carriageways & manoeuvres.'
      : 'Automatic controls, moving off, junctions, roundabouts, crossings, dual carriageways & manoeuvres.';

    return `
      <div class="launch-head">
        <div class="launch-head-l">
          <div class="eyebrow">${esc(statusLine)}</div>
          <h2 id="launcher-title">Choose how to drive</h2>
        </div>
        <div class="launch-head-r">
          ${this.gearboxToggle(trans)}
          ${this.inGame ? '<button type="button" class="launch-resume" data-act="resume">Resume</button>' : ''}
        </div>
      </div>

      ${this.smartBanner(trans, tStats)}

      <div class="launch-grid">
        <div class="launch-card featured">
          <div class="lc-top">
            <span class="lc-icon">${ICONS.mock}</span>
            <span class="lc-badge gold">Recommended · ~15 min</span>
          </div>
          <h3>Take a mock test</h3>
          <p>Real DVSA format with live coaching, junction hints, and a full DL25 fault debrief.</p>
          <div class="lc-foot">
            <select class="lc-select" data-pick="mock" aria-label="Choose town for mock test">${this.townOptions(this.mockCentre, true, tStats)}</select>
            <button type="button" class="lc-cta primary" data-act="mock">Start mock</button>
          </div>
        </div>

        <div class="launch-card">
          <div class="lc-top">
            <span class="lc-icon">${ICONS.real}</span>
            <span class="lc-badge">Exam · Strict</span>
          </div>
          <h3>Take the real test</h3>
          <p>Eyesight check, Tell Me / Show Me, silent examiner, no hints. 15 faults or fewer &amp; 0 serious to pass.</p>
          <div class="lc-foot">
            <select class="lc-select" data-pick="real" aria-label="Choose town for real test">${this.townOptions(this.realCentre, false, tStats)}</select>
            <button type="button" class="lc-cta" data-act="real">Start test</button>
          </div>
        </div>

        <button type="button" class="launch-card clickable" data-act="view" data-id="practice">
          <div class="lc-top">
            <span class="lc-icon">${ICONS.practice}</span>
            <span class="lc-badge">${lessons.length} lessons · Guided</span>
          </div>
          <h3>Practice a skill</h3>
          <p>${esc(skillBlurb)}</p>
          <div class="lc-foot lc-foot-wrap">
            <div class="lc-chips">
              ${preview.map((t) => `<span class="lc-chip">${esc(t)}</span>`).join('')}
              ${more ? `<span class="lc-chip">+${more} more</span>` : ''}
            </div>
            <span class="lc-link">Choose skill &rarr;</span>
          </div>
        </button>

        <div class="launch-card">
          <div class="lc-top">
            <span class="lc-icon">${ICONS.freedrive}</span>
            <span class="lc-badge">From the house · ${HOME_FLEET.length} cars</span>
          </div>
          <h3>Free drive around the city</h3>
          <p>Start at your house with ${HOME_FLEET.length} cars parked outside. Pick a car and explore all 12 UK towns and the 70 mph Orbital Road.</p>
          <div class="lc-foot">
            <select class="lc-select" data-pick="car" aria-label="Choose a car for free drive">${this.carOptions(this.freeCar)}</select>
            <button type="button" class="lc-cta" data-act="freedrive">Drive now</button>
          </div>
        </div>
      </div>

      <div class="launch-extras">
        <span class="le-label">Study &amp; tools</span>
        <div class="le-pills">
          <button type="button" class="le-pill" data-act="view" data-id="towns">${ICONS.towns}<span>Towns · ${tStats.passedCount}/${tStats.total}</span></button>
          <button type="button" class="le-pill" data-act="signs">${ICONS.signs}<span>Road signs</span></button>
          <button type="button" class="le-pill" data-act="testall">${ICONS.quiz}<span>Theory quiz</span></button>
          <button type="button" class="le-pill" data-act="view" data-id="guides">${ICONS.guides}<span>Study guides</span></button>
          <button type="button" class="le-pill" data-act="controls">${ICONS.keys}<span>Controls</span></button>
        </div>
      </div>

      <div class="launch-foot">
        <span>No account needed · Progress stays on this device</span>
        <div class="lf-links">
          <button type="button" class="lf-btn" data-act="view" data-id="about">${ICONS.heart}<span>About &amp; Support</span></button>
          <span>Unofficial practice simulator · Not affiliated with DVSA</span>
        </div>
      </div>`;
  }

  renderPractice(trans) {
    const lessons = this.lessonsFor(trans);
    const done = state.uk.lessons || {};
    const cards = lessons.map((l, i) => {
      const rec = done[l.id];
      const badge = rec?.passed
        ? `<span class="ll-status pass">✓ Passed${rec.best != null ? ` · ${rec.best} fault${rec.best === 1 ? '' : 's'}` : ''}</span>`
        : '<span class="ll-status">Start &rarr;</span>';
      return `<button type="button" class="launch-lesson" data-act="lesson" data-id="${esc(l.id)}">
        <div class="ll-head">
          <span class="ll-num">${String(i + 1).padStart(2, '0')}</span>
          ${badge}
        </div>
        <div class="ll-title">${esc(l.title)}</div>
        <div class="ll-blurb">${esc(l.blurb)}</div>
      </button>`;
    }).join('');

    return `
      <div class="launch-head">
        <div class="launch-head-l">
          <button type="button" class="launch-back" data-act="view" data-id="home">&larr; All modes</button>
          <h2 id="launcher-title">Practice a skill</h2>
        </div>
        <div class="launch-head-r">
          ${this.gearboxToggle(trans)}
          ${this.inGame ? '<button type="button" class="launch-resume" data-act="resume">Resume</button>' : ''}
        </div>
      </div>
      <p class="launch-sub">One skill at a time with your instructor beside you. Showing lessons for ${trans === 'manual' ? 'a manual' : 'an automatic'} car.</p>
      <div class="launch-lessons">${cards}</div>`;
  }

  renderTowns(trans) {
    const stats = this.townStats();
    const cards = CITY.areas.map((a) => {
      const r = stats.map[a.id];
      let medal = 'Not passed yet';
      let tier = '';
      if (r.passes > 0) {
        if (r.bestMinor === 0) { medal = '★ Clean sheet · 0 faults'; tier = 'gold'; }
        else if (r.bestMinor <= 5) { medal = `✓ Silver · ${r.bestMinor} fault${r.bestMinor === 1 ? '' : 's'}`; tier = 'silver'; }
        else { medal = `✓ Passed · ${r.bestMinor} faults`; tier = 'bronze'; }
      } else if (r.tries > 0) {
        medal = `${r.tries} attempt${r.tries === 1 ? '' : 's'}`;
        tier = 'tried';
      }
      return `<div class="town-card ${tier}">
        <div class="tc-head">
          <div class="tc-name">${esc(a.name)}</div>
          ${r.manualPass ? '<span class="tc-tag">Manual</span>' : ''}
        </div>
        <div class="tc-status ${tier}">${esc(medal)}</div>
        <div class="tc-actions">
          <button type="button" class="tc-btn primary" data-act="mock" data-id="${esc(a.id)}">Mock</button>
          <button type="button" class="tc-btn" data-act="real" data-id="${esc(a.id)}">Real test</button>
        </div>
      </div>`;
    }).join('');

    return `
      <div class="launch-head">
        <div class="launch-head-l">
          <button type="button" class="launch-back" data-act="view" data-id="home">&larr; All modes</button>
          <h2 id="launcher-title">UK Towns · ${stats.passedCount} of ${stats.total} passed</h2>
        </div>
        <div class="launch-head-r">
          ${this.gearboxToggle(trans)}
          ${this.inGame ? '<button type="button" class="launch-resume" data-act="resume">Resume</button>' : ''}
        </div>
      </div>
      <p class="launch-sub">Pass a mock or real test in each town to fill your tracker. 0 faults earns a Clean Sheet star. Saved on this device only.</p>
      <div class="town-grid">${cards}</div>`;
  }

  renderGuides() {
    const cards = GUIDES.map((g, i) => `<button type="button" class="launch-lesson" data-act="guide" data-id="${esc(g.id)}">
      <div class="ll-head">
        <span class="ll-num">${String(i + 1).padStart(2, '0')}</span>
        <span class="ll-status">Read &rarr;</span>
      </div>
      <div class="ll-title">${esc(g.title)}</div>
      <div class="ll-blurb">${esc(g.blurb)}</div>
    </button>`).join('');

    return `
      <div class="launch-head">
        <div class="launch-head-l">
          <button type="button" class="launch-back" data-act="view" data-id="home">&larr; All modes</button>
          <h2 id="launcher-title">Study guides &amp; quizzes</h2>
        </div>
        <div class="launch-head-r">
          ${this.inGame ? '<button type="button" class="launch-resume" data-act="resume">Resume</button>' : ''}
        </div>
      </div>
      <p class="launch-sub">Illustrated driving notes and quick drills between drives. Not marked.</p>
      <div class="launch-lessons">
        ${cards}
        <button type="button" class="launch-lesson accent" data-act="signs">
          <div class="ll-head"><span class="ll-num">Q1</span><span class="ll-status">Start &rarr;</span></div>
          <div class="ll-title">Road signs quiz</div>
          <div class="ll-blurb">Name ten Highway Code signs. Instant feedback after every answer.</div>
        </button>
        <button type="button" class="launch-lesson accent" data-act="testall">
          <div class="ll-head"><span class="ll-num">Q2</span><span class="ll-status">Start &rarr;</span></div>
          <div class="ll-title">Test me on everything</div>
          <div class="ll-blurb">Twelve mixed questions from all study guides plus DVSA Show Me / Tell Me.</div>
        </button>
      </div>`;
  }

  renderAbout() {
    return `
      <div class="launch-head">
        <div class="launch-head-l">
          <button type="button" class="launch-back" data-act="view" data-id="home">&larr; All modes</button>
          <h2 id="launcher-title">About &amp; Support</h2>
        </div>
        <div class="launch-head-r">
          ${this.inGame ? '<button type="button" class="launch-resume" data-act="resume">Resume</button>' : ''}
        </div>
      </div>

      <div class="about-stack">
        <div class="about-card featured">
          <h3>Why I built ${esc(SITE.name)}</h3>
          <p>${esc(SITE.story)}</p>
          <div class="about-cta-row">
            <a class="lc-cta primary about-link" href="${esc(SITE.supportUrl)}" target="_blank" rel="noopener noreferrer">${ICONS.heart}<span>${esc(SITE.supportLabel)} &rarr;</span></a>
          </div>
        </div>

        <div class="about-cols">
          <div class="about-card">
            <h4>Privacy &amp; your data</h4>
            <p>${esc(SITE.privacy)}</p>
            <div class="about-reset">
              <button type="button" class="lc-cta ${this.resetArmed ? 'danger' : ''}" data-act="reset">
                ${this.resetArmed ? 'Click again to clear local progress' : 'Reset progress on this device'}
              </button>
            </div>
          </div>
          <div class="about-card">
            <h4>Disclaimer</h4>
            <p>${esc(SITE.disclaimer)}</p>
          </div>
        </div>

        <div class="about-card">
          <h4>Open data &amp; credits</h4>
          <ul class="about-credits">
            <li><b>UK street layouts &amp; buildings:</b> Map data &copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap contributors</a> (ODbL 1.0).</li>
            <li><b>UK traffic signs &amp; markings:</b> Crown copyright, reproduced under the <a href="https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/" target="_blank" rel="noopener noreferrer">Open Government Licence v3.0</a>.</li>
            <li><b>Skies, textures &amp; scenery:</b> <a href="https://polyhaven.com" target="_blank" rel="noopener noreferrer">Poly Haven</a> (CC0).</li>
            <li><b>Characters &amp; pedestrians:</b> Microsoft Rocketbox Avatar Library (MIT) &amp; Cesium Man (CC BY 4.0, Khronos / Cesium).</li>
          </ul>
        </div>
      </div>`;
  }
}
