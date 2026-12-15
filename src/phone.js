// The phone (Tab): Drive (lessons, parking practice, the mock and the test, your results), Settings
// (the gearbox you learn in and your plate) and your profile. (The dealer, hangar and wardrobe tabs
// were taken out, at Richard's word.)
import { state, save } from './state.js';
import { DL25_ROWS } from './dl25.js';
import { LESSONS } from './lessons.js';
import { GUIDES } from './guides.js';
import { PARK_PRACTICE_ON } from './kent/parked.js';
import { districtName } from './site-config.js';
import { onPwaChange } from './pwa.js';

const $ = (id) => document.getElementById(id);
const esc = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Drive first: what a learner opens the phone for is to start something, so starting things is the
// first tab and the first thing on it. The settings it used to share a page with get their own tab.
const TABS = [['drive', 'Drive'], ['settings', 'Settings'], ['me', 'Profile']];

export class Phone {
  /** hooks: { homeId(), crowdSize(), onCarBought(id, home), onJetBought(id), sfx(kind) } */
  constructor(hooks) {
    this.hooks = hooks;
    this.el = $('phone');
    this.body = $('phone-body');
    this.tab = 'drive';
    $('phone-tabs').innerHTML = TABS.map(([id, label]) => `<button type="button" role="tab" data-tab="${id}">${label}</button>`).join('');
    this.el.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.tab) { this.tab = b.dataset.tab; this.render(); }
      if (b.dataset.close !== undefined) this.hooks.close();
      const act = b.dataset.act, id = b.dataset.id;
      // these leave the phone: close it first so the game mode is restored before travelling
      // the driving test: the gearbox you learn in, a mock or the real thing, retrying a route
      if (act === 'trans') { this.hooks.setTrans(id); this.render(); return; }
      if (act === 'cam') { this.hooks.setCamera?.(+id); this.render(); return; }
      if (act === 'sound') { this.hooks.toggleSound?.(); this.render(); return; }
      if (act === 'dock') { this.hooks.setDockVisible?.(!this.hooks.isDockVisible?.()); this.render(); return; }
      if (act === 'controls') { this.hooks.openControls?.(); return; }
      if (act === 'install') { this.hooks.installPwa?.(); return; }
      if (act === 'name') { this.hooks.setName?.($('name-in')?.value); this.render(); return; }
      if (act === 'theme') { state.theme = id === 'dark' ? 'dark' : 'light'; save(); this.render(); return; }
      if (act === 'lesson') { this.hooks.close(); this.hooks.startLesson(id); return; }
      if (act === 'plate') { this.hooks.setPlate($('plate-in')?.value); this.render(); return; }
      if (act === 'mock') { this.hooks.close(); this.hooks.startTest(id, null, 'mock'); return; }
      if (act === 'real') { this.hooks.close(); this.hooks.startTest(id, null, 'real'); return; }
      if (act === 'signs') { this.hooks.signDrill(); return; }
      if (act === 'guide') { this.hooks.guide(id); return; }
      if (act === 'testall') { this.hooks.testAll(); return; }
      if (act === 'jump') { $(id)?.scrollIntoView({ block: 'start', behavior: 'smooth' }); return; } // a quick-start button: down to its section
      if (act === 'retest') { const i = id.lastIndexOf(':'); this.hooks.close(); this.hooks.startTest(id.slice(0, i), +id.slice(i + 1), 'mock'); return; } // (the whole-city centre is whole:<from>:<to>, colons of its own)
      if (act === 'gohome') { this.hooks.close(); this.hooks.goHome(); return; }
      if (act) this.render();
    });
    // Enter in the plate box saves it, like the button
    this.el.addEventListener('keydown', (e) => {
      if (e.target?.id === 'plate-in' && e.key === 'Enter') { this.hooks.setPlate(e.target.value); this.render(); }
      if (e.target?.id === 'name-in' && e.key === 'Enter') { this.hooks.setName?.(e.target.value); this.render(); }
    });
    onPwaChange(() => { if (this.open && this.tab === 'settings') this.render(); });
  }
  get open() { return !this.el.classList.contains('hidden'); }
  show(v) {
    this.el.classList.toggle('hidden', !v);
    if (v) this.render();
  }

  render() {
    if (!TABS.some(([id]) => id === this.tab)) this.tab = 'drive'; // a tab that has been taken out opens Drive
    this.el.dataset.theme = state.theme === 'dark' ? 'dark' : 'light';
    for (const b of $('phone-tabs').children) {
      const on = b.dataset.tab === this.tab;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', on);
    }
    const uk = state.uk;
    const lic = uk.licence === 'full' ? 'Full UK licence' : uk.licence === 'auto' ? 'Automatic licence' : 'Provisional licence';
    const sub = $('phone-sub');
    if (sub) sub.textContent = lic;
    const sameTab = this._lastTab === this.tab;
    const prevScroll = sameTab ? this.body.scrollTop : 0;
    this._lastTab = this.tab;
    this.body.innerHTML = this[this.tab]();
    this.body.scrollTop = prevScroll;
  }

  drive() {
    const uk = state.uk, trans = uk.trans;
    // As in real life: you drive, you take mocks, then you take the test. No lesson ladder.
    const h = uk.history || [];
    const mocks = h.filter((t) => t.kind !== 'real'), mocksPassed = mocks.filter((t) => t.passed).length;
    const reals = h.filter((t) => t.kind === 'real');
    // One city, so nothing to pick: a mock or a test starts from one of Driving City's test centres,
    // whichever the day gives you ('any', main.js startTest), as a candidate gets whichever route the
    // examiner has. (This was a row of thirteen town buttons, which Richard had never asked for: the
    // towns are the city's streets, not places to choose between.) The long mock is the drive across
    // the city, a mock only: the real test is the DVSA format, a quarter of an hour.
    const start = (act, id, title, text, ghost = false) => `<div class="row"><div class="grow"><div class="t">${title}</div><div class="s">${text}</div></div><button class="buy${ghost ? ' ghost' : ''}" data-act="${act}" data-id="${id}">Start</button></div>`;
    const lic = uk.licence === 'full' ? 'Full licence' : uk.licence === 'auto' ? 'Automatic licence' : 'Provisional licence';
    const passed = h.filter((t) => t.passed).length;
    return `<div class="hero"><div class="k">UK driving licence</div><div class="big">${lic}</div>
        <div class="s">${uk.licence === 'auto' ? 'Automatic cars only: pass a test in a manual for a full licence.' : uk.licence === 'full' ? 'Manual and automatic.' : 'Real UK rules on real roads: drive on the left, mph limits, give way to the right at roundabouts.'}</div>
        <div class="chips"><span class="chip">Learning in ${trans === 'auto' ? 'an automatic' : 'a manual'}</span><span class="chip">${mocks.length} mock${mocks.length === 1 ? '' : 's'} · ${mocksPassed} passed</span>${reals.length ? `<span class="chip">${reals.length} test${reals.length === 1 ? '' : 's'} · ${passed - mocksPassed} passed</span>` : ''}</div></div>
      <div class="tiles">
        <button class="tile" data-act="jump" data-id="ph-lessons">Lessons<small>One skill at a time</small></button>
        <button class="tile" data-act="jump" data-id="ph-mock">Mock test<small>Nothing riding on it</small></button>
        <button class="tile" data-act="jump" data-id="ph-test">Driving test<small>The one that counts</small></button>
      </div>
      <p class="note">Or just drive: close the phone (<b>Tab</b>), get in the car (<b>E</b>) and go. Manual or automatic is under <b>Settings</b>.</p>
      <div id="ph-lessons"></div>
      ${this.practice(trans)}
      <div id="ph-mock"></div>
      <h3>Mock test</h3>
      <p class="note">The real format, marked the way the examiner marks it, with a hint before each junction and every fault pointed out as it happens. The real test has none of that. A new route every time, from one of the city's test centres.</p>
      ${start('mock', 'any', 'Mock test', 'About a quarter of an hour: roundabouts, lights, crossings, a faster road, independent driving, a manoeuvre and sometimes an emergency stop.')}
      ${start('mock', 'whole', 'Long mock', 'About half an hour, from one test centre across the city to another. Marked the same way, with no bay park at the end.', true)}
      <div id="ph-test"></div>
      <h3>The driving test</h3>
      ${start('real', 'any', 'Driving test', `15 driving faults or fewer and no serious faults to pass. The examiner says nothing until the debrief. A pass gets you your licence.${!reals.length && !mocksPassed ? ' Take a mock first to see how you are marked.' : ''}`)}
      ${this.testHistory()}
      <h3>Study</h3><p class="note">What your instructor explains between drives, with pictures, and a few questions at the end of each. Not marked.</p>
      ${GUIDES.map((g) => start('guide', g.id, g.title, g.blurb, true)).join('')}
      ${start('signs', '', 'Road signs', 'Name ten Highway Code signs. Not marked: just practice.', true)}
      ${start('testall', '', 'Test me on everything', 'Twelve questions from all of the above and the show me / tell me questions. The right answer is shown when you miss one.', true)}`;
  }

  /** reconstructed settings: grouped into Driving, Audio & Display, Driver & Car, and Controls */
  settings() {
    const trans = state.uk.trans;
    const dark = state.theme === 'dark';
    const cam = this.hooks.getCamera?.() ?? 0;
    const soundOn = !(this.hooks.isMuted?.() ?? false);
    const dockOn = this.hooks.isDockVisible?.() ?? true;
    const locked = this.hooks.inLesson?.() ?? false;
    const pwa = this.hooks.pwaStatus?.() || 'manual';
    const appRow = pwa === 'installed'
      ? `<div class="set-row set-inline"><div class="grow"><div class="t">Web app</div><div class="s">Running in its own app window</div></div><span class="set-val">Installed</span></div>`
      : pwa === 'prompt'
      ? `<div class="set-row set-inline"><div class="grow"><div class="t">Install as app</div><div class="s">Launch Driving City in its own window with an icon</div></div><button type="button" class="buy" data-act="install">Install</button></div>`
      : pwa === 'safari'
      ? `<div class="set-row set-inline"><div class="grow"><div class="t">Install as app</div><div class="s">In Safari: File &rarr; Add to Dock (or Share &rarr; Add to Home Screen)</div></div></div>`
      : `<div class="set-row set-inline"><div class="grow"><div class="t">Install as app</div><div class="s">Use your browser&rsquo;s address bar install icon to add Driving City to your desktop</div></div></div>`;
    const keyGrid = (rows) => `<div class="set-kgrid">${rows.map(([k, v]) => `<div class="set-kitem"><kbd>${k}</kbd><span>${v}</span></div>`).join('')}</div>`;
    const driveKeys = trans === 'manual'
      ? [['↑ / A', 'Accelerate'], ['↓ / B', 'Brake'], ['← →', 'Steer'], ['C / Shift', 'Clutch (hold)'], ['1 – 5', 'Gears'], ['N / R', 'Neutral / Reverse'], ['I', 'Engine on · off'], ['Space', 'Handbrake']]
      : [['↑ / A', 'Accelerate'], ['↓ / B', 'Brake'], ['← →', 'Steer'], ['D / R', 'Drive / Reverse'], ['N / P', 'Neutral / Park'], ['I', 'Engine on · off'], ['Space', 'Handbrake']];
    const roadKeys = [['Q', 'Check mirrors'], ['Z / X', 'Indicate L / R'], ['V', 'Camera view'], ['E', 'Get in / out'], ['M', 'Sound on · off'], ['Tab', 'This phone']];
    const sw = (act, on, label) => `<button type="button" class="set-switch${on ? ' on' : ''}" role="switch" aria-checked="${on}" aria-label="${label}" data-act="${act}"><i></i></button>`;
    return `
      <h3>Driving</h3>
      <div class="set-card">
        <div class="set-row">
          <div class="set-head">
            <div class="t">Gearbox</div>
            ${locked ? '<span class="set-tag">Locked mid-drive</span>' : `<span class="set-val">${trans === 'manual' ? 'Manual' : 'Automatic'}</span>`}
          </div>
          <div class="seg" role="radiogroup" aria-label="Gearbox">
            <button type="button" role="radio" class="${trans === 'auto' ? 'on' : ''}" data-act="trans" data-id="auto" aria-checked="${trans === 'auto'}">Automatic</button>
            <button type="button" role="radio" class="${trans === 'manual' ? 'on' : ''}" data-act="trans" data-id="manual" aria-checked="${trans === 'manual'}">Manual</button>
          </div>
          <div class="s">${trans === 'manual' ? 'Full clutch & 5-speed box. Passing in a manual unlocks both.' : 'Creeps in D — keep your foot over the brake. Pass gives an automatic licence.'}</div>
        </div>
        <div class="set-row">
          <div class="set-head">
            <div class="t">Camera view</div>
            <kbd>V</kbd>
          </div>
          <div class="seg" role="radiogroup" aria-label="Camera view">
            <button type="button" role="radio" class="${cam === 0 ? 'on' : ''}" data-act="cam" data-id="0" aria-checked="${cam === 0}">Chase</button>
            <button type="button" role="radio" class="${cam === 1 ? 'on' : ''}" data-act="cam" data-id="1" aria-checked="${cam === 1}">Wide</button>
            <button type="button" role="radio" class="${cam === 2 ? 'on' : ''}" data-act="cam" data-id="2" aria-checked="${cam === 2}">Bonnet</button>
          </div>
        </div>
      </div>

      <h3>Audio &amp; Display</h3>
      <div class="set-card">
        <div class="set-row set-inline">
          <div class="grow">
            <div class="t">Sound <kbd class="set-kbd-inline">M</kbd></div>
            <div class="s">Engine, indicators and instructor voice</div>
          </div>
          ${sw('sound', soundOn, 'Sound')}
        </div>
        <div class="set-row set-inline">
          <div class="grow">
            <div class="t">Controls bar</div>
            <div class="s">Show key hints docked along the bottom</div>
          </div>
          ${sw('dock', dockOn, 'Controls bar')}
        </div>
        <div class="set-row set-inline">
          <div class="grow">
            <div class="t">Appearance</div>
            <div class="s">Phone, quizzes and debrief sheets</div>
          </div>
          <div class="seg seg-sm" role="radiogroup" aria-label="Appearance">
            <button type="button" role="radio" class="${dark ? '' : 'on'}" data-act="theme" data-id="light" aria-checked="${!dark}">Light</button>
            <button type="button" role="radio" class="${dark ? 'on' : ''}" data-act="theme" data-id="dark" aria-checked="${dark}">Dark</button>
          </div>
        </div>
        ${appRow}
      </div>

      <h3>Driver &amp; Car</h3>
      <div class="set-card">
        <div class="set-row">
          <div class="set-head">
            <div class="t">Your name</div>
            ${state.name ? `<span class="set-val">${esc(state.name)}</span>` : '<span class="set-val muted">Optional</span>'}
          </div>
          <div class="plate-row name-row">
            <input id="name-in" maxlength="24" value="${esc(state.name || '')}" placeholder="What should Sarah call you?" spellcheck="false" autocomplete="given-name" aria-label="Your name" />
            <button type="button" class="buy" data-act="name">Save</button>
          </div>
          <div class="s">Your instructor greets you by name on lessons and mocks.</div>
        </div>
        <div class="set-row">
          <div class="set-head">
            <div class="t">Number plate</div>
            <span class="set-val muted">Front &amp; back</span>
          </div>
          <div class="plate-row">
            <div class="uk-plate">
              <span class="uk-strip" aria-hidden="true">UK</span>
              <input id="plate-in" maxlength="8" value="${esc(this.hooks.myPlate())}" spellcheck="false" autocomplete="off" aria-label="Your number plate" />
            </div>
            <button type="button" class="buy" data-act="plate">Save</button>
          </div>
          <div class="s">Letters, numbers and a space, up to 8 characters.</div>
        </div>
      </div>

      <h3>Controls</h3>
      <div class="set-card">
        <div class="set-row set-inline">
          <div class="grow">
            <div class="t">Full controls card <kbd class="set-kbd-inline">H</kbd></div>
            <div class="s">View every driving and camera shortcut at once</div>
          </div>
          <button type="button" class="buy ghost" data-act="controls">Open</button>
        </div>
        <details class="set-keys">
          <summary><span>Keyboard quick reference · ${trans === 'manual' ? 'Manual' : 'Automatic'}</span><span class="set-chev" aria-hidden="true">▾</span></summary>
          <div class="set-keys-body">
            <div class="set-ksub">Driving</div>
            ${keyGrid(driveKeys)}
            <div class="set-ksub">Signals, mirrors &amp; view</div>
            ${keyGrid(roadKeys)}
          </div>
        </details>
      </div>
      <p class="set-foot">Saved in this browser only — no account or cloud sync.</p>`;
  }

  /** one thing at a time before a mock: moving off, junctions, roundabouts... in the gearbox you picked above */
  practice(trans) {
    const lessons = LESSONS.filter((l) => l.world === 'kent' && !l.mock && (!l.trans || l.trans === trans) && (!l.park || PARK_PRACTICE_ON)); // (parking practice needs the parked cars)
    const rows = lessons.map((l, i) => `<div class="row"><div class="num">${i + 1}</div><div class="grow"><div class="t">${l.title}</div><div class="s">${l.blurb}</div></div>
      <button class="buy ghost" data-act="lesson" data-id="${l.id}">Start</button></div>`).join('');
    return `<h3>Lessons</h3><p class="note">One skill at a time, with an instructor beside you. Shown for the gearbox you're learning in.</p>${rows}`;
  }

  /** your tests: the last five, the trend in driving faults, the fault that keeps coming up, retry a route */
  testHistory() {
    const h = state.uk.history || [];
    if (!h.length) return '<p class="note">No tests yet. Your results, and how you are improving, will show here.</p>';
    const last = h.slice(-5).reverse();
    const label = Object.fromEntries(DL25_ROWS.map(([k, l]) => [k, l]));
    const count = {};
    for (const t of h.slice(-10)) for (const [k, v] of Object.entries(t.rows || {})) count[k] = (count[k] || 0) + v[0] + 3 * (v[1] + v[2]);
    const top = Object.entries(count).sort((a, b) => b[1] - a[1])[0];
    const recent = h.slice(-10), max = Math.max(6, ...recent.map((t) => t.minor));
    const bars = recent.map((t) => {
      const m = Math.max(0, Number(t.minor) || 0);
      return `<i class="${t.passed ? '' : 'fail'}" style="height:${Math.max(4, Math.min(100, (m / max) * 100))}%" title="${m} driving fault${m === 1 ? '' : 's'}"></i>`;
    }).join('');
    const a = recent.slice(0, Math.ceil(recent.length / 2)), b = recent.slice(Math.ceil(recent.length / 2));
    const avg = (x) => x.reduce((s, t) => s + (Number(t.minor) || 0), 0) / Math.max(1, x.length);
    const trend = recent.length >= 4 ? (avg(b) < avg(a) - 0.5 ? 'Fewer driving faults lately: keep it up.' : avg(b) > avg(a) + 0.5 ? 'More driving faults lately: run a mock on the roads that catch you out.' : 'Steady.') : '';
    const rows = last.map((t) => {
      const d = new Date(t.at), when = Number.isNaN(d.getTime()) ? '' : `${d.getDate()}/${d.getMonth() + 1} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
      const centreLabel = esc(districtName(t.centre, t.centreName || 'Driving City'));
      const m = Math.max(0, Number(t.minor) || 0), sr = Math.max(0, Number(t.serious) || 0), dg = Math.max(0, Number(t.dangerous) || 0);
      return `<div class="row"><div class="tick${t.passed ? '' : ' fail'}">${t.passed ? '✓' : '✕'}</div>
        <div class="grow"><div class="t">${centreLabel} · ${t.kind === 'real' ? 'driving test' : 'mock'} · ${t.trans === 'auto' ? 'automatic' : 'manual'}</div>
        <div class="s">${when}${when ? ' · ' : ''}${m} driving · ${sr} serious · ${dg} dangerous${t.main ? ` · ${esc(t.main)}` : ''}</div></div>
        ${t.seed != null ? `<button class="buy ghost" data-act="retest" data-id="${esc(t.centre)}:${esc(t.seed)}">Retry route</button>` : ''}</div>`;
    }).join('');
    return `<h3>Your tests</h3><div class="trend">${bars}</div><p class="note">${trend}${top ? ` Most common: <b>${esc(label[top[0]] || top[0])}</b>.` : ''}</p>${rows}`;
  }

  me() {
    const s = state.stats, h = state.uk.history || [];
    const stat = (k, v) => `<div class="stat"><div class="k">${k}</div><div class="v">${v}</div></div>`;
    return `<h3>Your driving</h3><div class="stats">` +
      stat('Licence', state.uk.licence === 'full' ? 'Full' : state.uk.licence === 'auto' ? 'Automatic' : 'Provisional') +
      stat('Learning in', state.uk.trans === 'auto' ? 'Automatic' : 'Manual') +
      stat('Tests passed', `${h.filter((t) => t.passed).length} of ${h.length}`) +
      stat('Number plate', esc(this.hooks.myPlate())) +
      stat('Distance driven', `${s.km.toFixed(1)} km`) +
      stat('Top speed', `${Math.round(s.topKmh * 0.621371)} mph`) +
      '</div>';
  }
}
