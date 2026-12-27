import { state } from './state.js';
import { DL25_ROWS } from './dl25.js';
import { districtName } from './site-config.js';
import { pwaStatus } from './pwa.js';

const esc = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export class MenuPanels {
  constructor(hooks) { this.hooks = hooks; }

  settings() {
    const trans = state.uk.trans;
    const dark = state.theme === 'dark';
    const cam = this.hooks.getCamera?.() ?? 0;
    const soundOn = !(this.hooks.isMuted?.() ?? false);
    const dockOn = this.hooks.isDockVisible?.() ?? true;
    const locked = this.hooks.inLesson?.() ?? false;
    const pwa = pwaStatus();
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
    const roadKeys = [['Q', 'Check mirrors'], ['Z / X', 'Indicate L / R'], ['V', 'Camera view'], ['F / G', 'Look left / right'], ['E', 'Get in / out'], ['M', 'Sound on · off'], ['Tab', 'Main menu']];
    const sw = (act, on, label) => `<button type="button" class="set-switch${on ? ' on' : ''}" role="switch" aria-checked="${on}" aria-label="${label}" data-act="${act}"><i></i></button>`;
    return `
      <div class="settings-grid"><section><h3>Driving</h3>
      <div class="set-card">
        <div class="set-row">
          <div class="set-head">
            <div class="t">Gearbox</div>
            ${locked ? '<span class="set-tag">For your next drive</span>' : `<span class="set-val">${trans === 'manual' ? 'Manual' : 'Automatic'}</span>`}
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
            <button type="button" role="radio" class="${cam === 3 ? 'on' : ''}" data-act="cam" data-id="3" aria-checked="${cam === 3}">Driver&rsquo;s seat</button>
          </div>
        </div>
      </div>

      </section><section><h3>Audio &amp; Display</h3>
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
            <div class="s">Quizzes and result sheets</div>
          </div>
          <div class="seg seg-sm" role="radiogroup" aria-label="Appearance">
            <button type="button" role="radio" class="${dark ? '' : 'on'}" data-act="theme" data-id="light" aria-checked="${!dark}">Light</button>
            <button type="button" role="radio" class="${dark ? 'on' : ''}" data-act="theme" data-id="dark" aria-checked="${dark}">Dark</button>
          </div>
        </div>
        ${appRow}
      </div>

      </section><section><h3>Driver &amp; Car</h3>
      <div class="set-card">
        <div class="set-row">
          <div class="set-head">
            <div class="t">Your name</div>
            ${state.name ? `<span class="set-val">${esc(state.name)}</span>` : '<span class="set-val muted">Optional</span>'}
          </div>
          <div class="plate-row name-row">
            <input id="name-in" maxlength="24" value="${esc(state.name || '')}" placeholder="What should Sarah call you?" spellcheck="false" autocomplete="given-name" aria-label="Your name" aria-describedby="name-help name-feedback" />
            <button type="button" class="buy" data-act="name">Save</button>
          </div>
          <div class="s" id="name-help">Your instructor greets you by name on lessons and mocks.</div>
          <div class="set-feedback" id="name-feedback" role="status"></div>
        </div>
        <div class="set-row">
          <div class="set-head">
            <div class="t">Number plate</div>
            <span class="set-val muted">Front &amp; back</span>
          </div>
          <div class="plate-row">
            <div class="uk-plate">
              <span class="uk-strip" aria-hidden="true">UK</span>
              <input id="plate-in" maxlength="8" value="${esc(this.hooks.myPlate())}" spellcheck="false" autocomplete="off" aria-label="Your number plate" aria-describedby="plate-help plate-feedback" />
            </div>
            <button type="button" class="buy" data-act="plate">Save</button>
          </div>
          <div class="plate-error hidden" id="plate-error" role="alert"></div>
          <div class="s" id="plate-help">Letters, numbers and a space, up to 8 characters.</div>
          <div class="set-feedback" id="plate-feedback" role="status"></div>
        </div>
      </div>

      </section><section><h3>Controls</h3>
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
      </section></div>
      <p class="set-foot">Saved in this browser only — no account or cloud sync.</p>`;
  }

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

  profile() {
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
