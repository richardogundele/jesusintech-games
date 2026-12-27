// Game entrance Mode Hub: opens when clicking Start on the title screen (or Main menu from Pause).
// One honest Driving City: pick Mock Test by road style/challenge, 1-click Real Test (examiner picks
// the route), Guided Skill Lessons, Free Drive from the house (9 cars), Quizzes, Guides & About.
import { MenuPanels } from './menu-panels.js';
import { state, save } from './state.js';
import { LESSONS } from './lessons.js';
import { GUIDES } from './guides.js';
import { DL25_ROWS } from './dl25.js';
import { PARK_PRACTICE_ON } from './kent/parked.js';
import { CARS, LEARNER, HOME_FLEET } from './catalog.js';
import { SITE, MOCK_STYLES } from './site-config.js';
import { pwaStatus, promptInstall, onPwaChange } from './pwa.js';

const $ = (id) => document.getElementById(id);
const esc = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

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

function resolveMockStyle(styleId) {
  const s = MOCK_STYLES.find((m) => m.id === styleId);
  if (!s || !s.areas) return 'any';
  if (s.areas === 'whole') return 'whole';
  return s.areas[Math.floor(Math.random() * s.areas.length)];
}

const ICONS = {
  mock: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2"/><rect x="9" y="3" width="6" height="4" rx="1"/><path d="m9 14 2 2 4-4"/></svg>`,
  real: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/></svg>`,
  practice: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2"/></svg>`,
  freedrive: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2.2"/><path d="M3.6 10h16.8M12 14.2V21"/></svg>`,
  signs: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 2.5 19.5a1 1 0 0 0 .87 1.5h17.26a1 1 0 0 0 .87-1.5L12 3z"/><path d="M12 9v4M12 17h.01"/></svg>`,
  quiz: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 0 1 4.7 1.2c0 1.6-2.2 2-2.2 3.3"/><path d="M12 17.5h.01"/></svg>`,
  guides: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>`,
  keys: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="5" width="20" height="14" rx="2"/><path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M7 15h10"/></svg>`,
  heart: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8l1 1.1L12 21.2l7.8-7.7 1-1.1a5.5 5.5 0 0 0 0-7.8z"/></svg>`,
  install: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/></svg>`,
};

const tabs = [
  ['home', 'Drive'], ['practice', 'Lessons'], ['guides', 'Study'],
  ['profile', 'Profile & results'], ['settings', 'Settings'], ['about', 'About'],
];

export class Launcher {
  constructor(hooks) {
    this.hooks = hooks;
    this.el = $('launcher');
    this.body = $('launcher-body');
    this.view = 'home';
    this.panels = new MenuPanels(hooks);
    this.tabs = $('launch-tabs');
    this.tabs.innerHTML = tabs.map(([id, label]) =>
      `<button type="button" id="tab-${id}" role="tab" aria-controls="launcher-body" data-act="view" data-id="${id}">${label}</button>`).join('');
    this.tabs.addEventListener('keydown', e => {
      const index = tabs.findIndex(([id]) => id === this.view);
      const next = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: tabs.length - 1 }[e.key];
      if (next === undefined) return;
      e.preventDefault();
      this.tabs.children[(next + tabs.length) % tabs.length].click();
    });
    this.body.addEventListener('keydown', e => {
      if (e.key === 'Enter' && e.target.matches('#name-in, #plate-in')) {
        e.preventDefault();
        e.target.closest('.plate-row').querySelector('button').click();
      }
    });
    this.body.addEventListener('input', e => {
      if (e.target.id === 'plate-in') {
        e.target.removeAttribute('aria-invalid');
        e.target.removeAttribute('aria-errormessage');
        $('plate-error').classList.add('hidden');
      }
      if (e.target.matches('#name-in, #plate-in')) $(e.target.id.replace('-in', '-feedback')).textContent = '';
    });
    this.inGame = false;
    this.mockStyle = 'any';
    this.freeCar = 'learner';
    this.resetArmed = false;
    this.noticeText = '';

    this.el.addEventListener('change', (e) => {
      const sel = e.target.closest('select[data-pick]');
      if (!sel) return;
      if (sel.dataset.pick === 'mock') this.mockStyle = sel.value;
      if (sel.dataset.pick === 'car') this.freeCar = sel.value;
    });
    onPwaChange(() => { if (this.open) this.render(); });

    this.el.addEventListener('click', (e) => {
      if (e.target.closest('select') || e.target.closest('a')) return;
      const btn = e.target.closest('[data-act]');
      if (!btn) return;
      const act = btn.dataset.act;
      const id = btn.dataset.id;

      if (act === 'retest') {
        const i = id.lastIndexOf(':'); // whole-city route IDs contain colons
        this.hooks.startTest(id.slice(0, i), 'mock', Number(id.slice(i + 1)));
        return;
      }
      const settings = {
        trans: () => this.hooks.setTrans(id),
        cam: () => this.hooks.setCamera(Number(id)),
        sound: () => this.hooks.toggleSound(),
        dock: () => this.hooks.setDockVisible(!this.hooks.isDockVisible()),
        theme: () => { state.theme = id === 'dark' ? 'dark' : 'light'; save(); },
        name: () => this.hooks.setName($('name-in').value),
        plate: () => this.hooks.setPlate($('plate-in').value),
      };
      if (Object.hasOwn(settings, act)) {
        const scroll = this.body.scrollTop;
        const drafts = [...this.body.querySelectorAll('input')].filter(input => input.id !== act + '-in');
        const message = settings[act]();
        if (act === 'plate' && message) {
          const error = this.body.querySelector('.plate-error');
          error.textContent = message;
          error.classList.remove('hidden');
          $('plate-in').setAttribute('aria-invalid', 'true');
          $('plate-in').setAttribute('aria-errormessage', error.id);
          $('plate-feedback').textContent = '';
          $('plate-in').focus();
          return;
        }
        this.render();
        for (const input of drafts) $(input.id).value = input.value;
        this.body.scrollTop = scroll;
        this.body.querySelector(`[data-act="${act}"]${id ? `[data-id="${id}"]` : ''}`)?.focus({ preventScroll: true });
        if (act === 'name' || act === 'plate') $(act + '-feedback').textContent = act === 'name' ? 'Name saved.' : 'Number plate saved.';
        return;
      }
      if (act === 'view') {
        this.noticeText = '';
        this.view = id;
        this.resetArmed = false;
        this.render();
        this.focusTab();
        return;
      }
      if (act === 'resume') {
        this.hooks.resume();
        return;
      }
      if (act === 'mock') {
        this.hooks.startTest(resolveMockStyle(id || this.mockStyle), 'mock');
        return;
      }
      if (act === 'real') {
        this.hooks.startTest('any', 'real');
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
      if (act === 'install') {
        promptInstall();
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
    if (v) {
      this.render();
      this.focusTab();
    }
  }

  focusTab() {
    this.tabs.querySelector('[aria-selected="true"]').focus();
  }

  back() {
    if (this.view !== 'home') {
      this.view = 'home';
      this.resetArmed = false;
      this.render();
      this.focusTab();
      return true;
    }
    if (this.inGame) {
      this.hooks.resume();
      return true;
    }
    return false;
  }

  lessonsFor(trans) {
    return LESSONS.filter((l) => l.world === 'kent' && !l.mock && (!l.trans || l.trans === trans) && (!l.park || PARK_PRACTICE_ON));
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

  mockStyleOptions(selected) {
    return MOCK_STYLES.map((s) => `<option value="${esc(s.id)}"${selected === s.id ? ' selected' : ''}>${esc(s.label)}</option>`).join('');
  }

  carOptions(selected) {
    const labelFor = (id) => {
      const s = id === 'learner' ? LEARNER : CARS[id];
      if (!s) return id;
      return `${s.maker} ${s.model}${s.category ? ` · ${s.category}` : ''}`;
    };
    const opts = [
      ...HOME_FLEET.map((id) => `<option value="${esc(id)}"${selected === id ? ' selected' : ''}>${esc(labelFor(id))}</option>`),
      `<option value="foot"${selected === 'foot' ? ' selected' : ''}>At the house (walk &amp; pick any car)</option>`,
    ];
    return opts.join('');
  }

  gearboxToggle(trans) {
    return `<div class="launch-seg" role="radiogroup" aria-label="Gearbox">
      <button type="button" role="radio" class="${trans === 'auto' ? 'on' : ''}" data-act="trans" data-id="auto" aria-checked="${trans === 'auto'}">Automatic</button>
      <button type="button" role="radio" class="${trans === 'manual' ? 'on' : ''}" data-act="trans" data-id="manual" aria-checked="${trans === 'manual'}">Manual</button>
    </div>`;
  }

  smartBanner(trans) {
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
          <strong>Focus area:</strong> Most common fault lately is <b>${esc(weak.label)}</b> · ${passed} of ${h.length} test${h.length === 1 ? '' : 's'} passed.
        </div>
        <div class="lb-actions">
          <button type="button" class="lb-btn gold" data-act="${fix.act}" data-id="${esc(fix.id)}">${esc(fix.label)}</button>
        </div>
      </div>`;
    }

    return `<div class="launch-banner">
      <div class="lb-copy">
        <strong>Your progress:</strong> ${h.length ? `${passed} of ${h.length} test${h.length === 1 ? '' : 's'} passed` : `${doneLessons} lesson${doneLessons === 1 ? '' : 's'} practised`} · ready for a full test?
      </div>
      <div class="lb-actions">
        <button type="button" class="lb-btn gold" data-act="real">Take the real test</button>
      </div>
    </div>`;
  }

  render() {
    for (const tab of this.tabs.children) {
      const selected = tab.dataset.id === this.view;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
      if (selected) this.body.setAttribute('aria-labelledby', tab.id);
    }
    this.el.querySelector('.launch-resume').classList.toggle('hidden', !this.inGame);
    const trans = state.uk.trans;
    const noticeHtml = this.noticeText
      ? `<div class="launch-notice">${esc(this.noticeText)}</div>`
      : '';
    if (this.view === 'settings' || this.view === 'profile') {
      const settings = this.view === 'settings';
      this.body.innerHTML = `<div class="launch-head"><h2 id="launcher-title">${settings ? 'Settings' : 'Profile &amp; results'}</h2></div>
        <div id="menu-panel">${settings ? this.panels.settings() : this.panels.profile() + this.panels.testHistory()}</div>`;
    } else if (this.view === 'practice') {
      this.body.innerHTML = noticeHtml + this.renderPractice(trans);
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
    const lic = uk.licence === 'full' ? 'Full UK licence' : uk.licence === 'auto' ? 'Automatic licence' : 'Provisional licence';
    const statusLine = h.length ? `${lic} · ${h.length} test${h.length === 1 ? '' : 's'} (${passed} passed)` : `${lic} · Driving City`;
    const lessons = this.lessonsFor(trans);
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
        </div>
      </div>

      ${this.smartBanner(trans)}

      <div class="launch-grid">
        <div class="launch-card featured">
          <div class="lc-top">
            <span class="lc-icon">${ICONS.mock}</span>
            <span class="lc-badge gold">With coaching</span>
          </div>
          <h3>Take a mock test</h3>
          <p>Practise on a route of your choice with junction hints and a breakdown of your faults.</p>
          <div class="lc-foot">
            <label class="lc-field"><span>Route</span><select class="lc-select" data-pick="mock" aria-label="Mock test route">${this.mockStyleOptions(this.mockStyle)}</select></label>
            <button type="button" class="lc-cta primary" data-act="mock">Start mock</button>
          </div>
        </div>

        <button type="button" class="launch-card clickable" data-act="real">
          <div class="lc-top">
            <span class="lc-icon">${ICONS.real}</span>
            <span class="lc-badge">Exam · ~15 min</span>
          </div>
          <h3>Take an exam simulation</h3>
          <p>Practise the full test with an eyesight check, vehicle safety questions and a silent examiner.</p>
          <div class="lc-foot">
            <span class="lc-note">Examiner picks a fresh route each time</span>
            <span class="lc-link">Start test &rarr;</span>
          </div>
        </button>

        <button type="button" class="launch-card clickable" data-act="view" data-id="practice">
          <div class="lc-top">
            <span class="lc-icon">${ICONS.practice}</span>
            <span class="lc-badge">${lessons.length} lessons · Guided</span>
          </div>
          <h3>Practice a skill</h3>
          <p>${esc(skillBlurb)}</p>
          <div class="lc-foot"><span class="lc-link">Choose a lesson &rarr;</span></div>
        </button>

        <div class="launch-card">
          <div class="lc-top">
            <span class="lc-icon">${ICONS.freedrive}</span>
            <span class="lc-badge">${HOME_FLEET.length} cars</span>
          </div>
          <h3>Free drive around the city</h3>
          <p>Explore Driving City at your own pace. Start in a car or walk out from the house.</p>
          <div class="lc-foot">
            <label class="lc-field"><span>Starting point</span><select class="lc-select" data-pick="car" aria-label="Choose a car for free drive">${this.carOptions(this.freeCar)}</select></label>
            <button type="button" class="lc-cta" data-act="freedrive">Drive now</button>
          </div>
        </div>
      </div>

      <div class="launch-extras">
        <span class="le-label">Study &amp; tools</span>
        <div class="le-pills">
          <button type="button" class="le-pill" data-act="signs">${ICONS.signs}<span>Road signs</span></button>
          <button type="button" class="le-pill" data-act="testall">${ICONS.quiz}<span>Theory quiz</span></button>
          <button type="button" class="le-pill" data-act="view" data-id="guides">${ICONS.guides}<span>Study guides</span></button>
          <button type="button" class="le-pill" data-act="controls">${ICONS.keys}<span>Controls</span></button>
        </div>
      </div>

      <div class="launch-foot">
        <span>No account needed · Progress stays on this device</span>
        <div class="lf-links">
          ${pwaStatus() === 'prompt' ? `<button type="button" class="lf-btn" data-act="install">${ICONS.install}<span>Install app</span></button>` : ''}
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
        </div>
      </div>
      <p class="launch-sub">One skill at a time with your instructor beside you. Showing lessons for ${trans === 'manual' ? 'a manual' : 'an automatic'} car.</p>
      <div class="launch-lessons">${cards}</div>`;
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
            <li><b>UK-style road layouts:</b> Derived from OpenStreetMap data &copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap contributors</a> (ODbL 1.0), adapted into the fictional island of Driving City.</li>
            <li><b>UK traffic signs &amp; markings:</b> Crown copyright, reproduced under the <a href="https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/" target="_blank" rel="noopener noreferrer">Open Government Licence v3.0</a>.</li>
            <li><b>Skies, textures &amp; scenery:</b> <a href="https://polyhaven.com" target="_blank" rel="noopener noreferrer">Poly Haven</a> (CC0).</li>
            <li><b>Car models:</b> adapted from Sketchfab models by <a href="https://sketchfab.com/3d-models/free-lamborghini-revuelto-cf52245eb68f48daa909c7ad2a8deaa3" target="_blank" rel="noopener noreferrer">ALIEEEN</a> (<a href="https://sketchfab.com/3d-models/free-bugatti-chiron-374890e62c5a44e9a739ca638b6e0a18" target="_blank" rel="noopener noreferrer">two models</a>), <a href="https://sketchfab.com/3d-models/rolls-royce-cullinan-61f16a1d5be2403abcdd8fa552f730f7" target="_blank" rel="noopener noreferrer">newvistudios</a> and <a href="https://sketchfab.com/3d-models/mercedes-benz-g-class-g63-amg-fa70ea228e5749c2b4951a895385b055" target="_blank" rel="noopener noreferrer">pranav27</a>, used under <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener noreferrer">CC BY 4.0</a>; compressed, refitted and recoloured for the game.</li>
            <li><b>Characters &amp; pedestrians:</b> Microsoft Rocketbox Avatar Library (MIT) &amp; Cesium Man (CC BY 4.0, Khronos / Cesium).</li>
          </ul>
        </div>
      </div>`;
  }
}
