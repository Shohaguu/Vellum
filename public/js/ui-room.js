// The room: what light you read by, the wall, the board the books stand on.
import { ICON, nameIt } from './icons.js';
import { DIM, LIGHTS } from './lighting.js';
import { PLANK_STYLES } from './shelfdeco.js';
import { WALLS } from './palette.js';
import { themePalette } from './textures.js';
import { $, choose, fill, slider } from './ui-common.js';
import { BOARD_TILES, EXTRA_LIGHTS, EXTRA_LIGHT_ART, LIGHT_TILES, tile } from './ui-pictures.js';

const CANDLE_KEY = 'folio.candle.min';
const MINUTES = [10, 15, 25, 45];
// what the brightness and the liveliness of a light are called: its wick, its flames …
const BRIGHT = { candle: 'Brightness', oil: 'Wick', desk: 'Dimmer', fire: 'Fire', sun: 'Sun', rain: 'Daylight', moon: 'Moonlight', amber: 'Dimmer', sunset: 'Glow', overcast: 'Daylight' };
const LIVELY = { candle: 'Flicker', oil: 'Flicker', fire: 'Flames', sun: 'Breeze', rain: 'Rain', moon: 'Clouds', sunset: 'Atmosphere', overcast: 'Drift' };
const DAYLONG = 'linear-gradient(90deg,#f3a77c,#ffe9c4 22%,#fffdf4 46%,#ffe6ae 70%,#ff9c55 88%,#b8567a)';
const VIG_COLOR = {
  moon: '14, 21, 34',
  amber: '26, 14, 5',
  sunset: '40, 18, 18',
  overcast: '26, 30, 36',
  candle: '22, 14, 7',
  oil: '22, 15, 8',
  desk: '14, 18, 14',
  fire: '28, 13, 6',
  sun: '26, 22, 16',
  rain: '16, 20, 26',
};
const withMicro = (html, label) => html.replace('<div class="sl">', `<div class="sl sl-micro" data-label="${label}">`);

/** A black body's colour at T kelvin, roughly (for the warmth slider's track). */
function glow(T) {
  const t = T / 100;
  const g = t <= 66 ? 99.47 * Math.log(t) - 161.12 : 288.12 * Math.pow(t - 60, -0.0755);
  const b = t >= 66 ? 255 : t <= 19 ? 0 : 138.52 * Math.log(t - 10) - 305.04;
  const r = t <= 66 ? 255 : 329.7 * Math.pow(t - 60, -0.1332);
  return `rgb(${[r, g, b].map((v) => Math.round(Math.min(255, Math.max(0, v)))).join(',')})`;
}

export class RoomUI {
  initRoom() {
    const L = () => this.app.lighting;
    $('light-btn').addEventListener('click', () => this.toggleLightPop());
    const original = LIGHT_TILES.map((id, k) => `<button type="button" class="pic" data-light="${id}" aria-pressed="false" aria-label="${LIGHTS[id].label}" title="${LIGHTS[id].label}" style="${tile('lights', k, LIGHT_TILES.length)}"></button>`);
    const extra = EXTRA_LIGHTS.map((id) => `<button type="button" class="pic light-extra" data-light="${id}" aria-pressed="false" aria-label="${LIGHTS[id].label}" title="${LIGHTS[id].label}" style="background:${EXTRA_LIGHT_ART[id].bg}">${EXTRA_LIGHT_ART[id].svg}<span>${LIGHTS[id].label}</span></button>`);
    $('lp-lights').innerHTML = [...original, ...extra].join('');
    // a tap lights up to 2 lights together (replacing the oldest on a 3rd); tapping an active light puts it out
    $('lp-lights').addEventListener('click', (e) => {
      const b = e.target.closest('[data-light]');
      if (!b) return;
      const id = b.dataset.light;
      const wasOn = L().isOn(id);
      if (wasOn) {
        if (LIGHTS[id].timer) L().snuffCandle();
        else L().toggle(id, false);
        const rem = L().activeIds();
        if (rem.length) L().setChoice(rem[rem.length - 1]);
      } else {
        L().setChoice(id);
        if (LIGHTS[id].timer) L().lightCandle(this.minutes);
        else L().toggle(id, true);
      }
      this.syncLight(L());
    });
    const more = $('lp-more');
    more.addEventListener('input', (e) => {
      const { k } = e.target.dataset;
      if (!k) return;
      L().set(L().choice, k, parseFloat(e.target.value));
      fill(e.target);
      this.syncTime();
    });
    more.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      const id = L().choice;
      if (b.dataset.side) L().set(id, 'side', parseInt(b.dataset.side, 10));
      if (b.dataset.min) {
        this.minutes = parseInt(b.dataset.min, 10);
        L().lightCandle(this.minutes);
      }
      if (b.dataset.more) L().addCandleTime(5);
      if (b.dataset.clock) L().set(id, 'clock', !L().settings(id).clock);
      this.lightRows(true);
    });

    const vigBox = $('lp-vig-wrap');
    if (vigBox) {
      vigBox.innerHTML = withMicro(slider({ k: 'vignette', min: 0, max: 1, step: 0.02, value: (L()?.vignette ?? 0.38), name: 'Room vignette & focus pool', from: 'focus', to: 'bright' }), 'Focus pool');
      vigBox.addEventListener('input', (e) => {
        if (e.target.dataset.k !== 'vignette') return;
        L().vignette = parseFloat(e.target.value);
        fill(e.target);
        this.syncVignette(L());
      });
    }
    $('lp-day').addEventListener('input', (e) => {
      L().daylight = parseFloat(e.target.value);
      fill(e.target);
    });
    $('lp-dark').addEventListener('click', () => {
      L().dark = !L().dark;
      this.syncLight(L());
      this.syncVignette(L());
    });

    $('lp-wall').innerHTML = WALLS.map((w) => `<button type="button" class="dot" role="radio" data-wall="${w.key}" aria-label="${w.label}" title="${w.label}"></button>`).join('');
    $('lp-wall').addEventListener('click', (e) => {
      const b = e.target.closest('[data-wall]');
      if (b) this.app.setWall(b.dataset.wall);
    });
    $('lp-board').innerHTML = BOARD_TILES.map((k, i) => {
      const { label } = PLANK_STYLES.find((p) => p.key === k);
      return `<button type="button" class="pic" role="radio" data-board="${k}" aria-label="${label}" title="${label}" style="${tile('boards', i, BOARD_TILES.length)}"></button>`;
    }).join('');
    $('lp-board').addEventListener('click', (e) => {
      const b = e.target.closest('[data-board]');
      if (!b) return;
      this.app.setArrangement({ plank: b.dataset.board });
      this.syncRoom();
    });
    const lightPop = $('light-pop');
    const lpClose = $('lp-close');
    if (lpClose) {
      lpClose.addEventListener('pointerdown', (e) => e.stopPropagation());
      lpClose.addEventListener('touchstart', (e) => e.stopPropagation(), { passive: true });
      lpClose.addEventListener('touchend', (e) => e.stopPropagation(), { passive: true });
      lpClose.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.shut('light-pop');
      });
    }
    lightPop.addEventListener('pointerdown', (e) => e.stopPropagation());
    lightPop.addEventListener('touchstart', (e) => e.stopPropagation(), { passive: true });
    lightPop.addEventListener('touchend', (e) => e.stopPropagation(), { passive: true });
    lightPop.addEventListener('click', (e) => e.stopPropagation());
    lightPop.addEventListener('keydown', (e) => e.key !== 'Escape' && e.stopPropagation());
  }

  get minutes() {
    let m = 25;
    try {
      m = parseInt(localStorage.getItem(CANDLE_KEY), 10);
    } catch {
      /* not remembered */
    }
    return MINUTES.includes(m) ? m : 25;
  }
  set minutes(m) {
    try {
      localStorage.setItem(CANDLE_KEY, String(m));
    } catch {
      /* not remembered */
    }
  }

  toggleLightPop(force) {
    if (!this.pop('light-pop', force)) return;
    const L = this.app.lighting;
    const ids = L.activeIds();
    if (!L.isOn(L.choice) && ids.length) L.setChoice(ids[ids.length - 1]);
    this.syncRoom();
    this.lightRows(true);
    this.syncLight(L);
  }

  /** The settings of the light that burns: what that real source can do, and no more. */
  lightRows(anew = false) {
    const L = this.app.lighting;
    const id = L.isOn(L.choice) ? L.choice : null;
    const activeIds = L.activeIds();
    const sig = `${id || ''}:${activeIds.join(',')}`;
    if (!anew && this.rowsFor === sig) return;
    this.rowsFor = sig;
    const box = $('lp-more');
    // (no light on: the day's own; one that is has its brightness among its settings)
    $('lp-day').innerHTML = id ? '' : slider({ k: 'day', min: DIM[0], max: DIM[1], step: 0.02, value: L.daylight, name: 'Daylight', from: 'dim', to: 'bright' });
    if (!id) {
      box.textContent = '';
      this.placePop();
      return;
    }
    const D = LIGHTS[id];
    const s = L.settings(id);
    const range = (k, [min, max], step, more) => slider({ k, min, max, step, value: s[k], ...more });
    const side = L.sideOf(id);
    const seg = (b) => `<button type="button" role="radio" ${b}</button>`;
    const switchHint = activeIds.length > 1 ? `<div class="lp-active-head"><strong>${D.label}</strong><span>${activeIds.map((x) => LIGHTS[x].label).join(' + ')} (max 2)</span></div>` : '';
    box.innerHTML = [
      switchHint,
      withMicro(range('brightness', D.brightness, 0.05, { name: BRIGHT[id], from: 'dim', to: 'bright' }), BRIGHT[id]),
      D.warmth ? withMicro(range('warmth', D.warmth, 25, { name: 'Warmth', from: '<svg></svg>', to: '<svg></svg>', style: `--tr:linear-gradient(90deg,${glow(D.warmth[0])},color-mix(in srgb,${glow(D.warmth[1])},#fff 45%))` }), 'Warmth') : '',
      D.time
        ? `<div class="sl sl-micro" data-label="Time of day"><button type="button" class="ib" data-clock="1" aria-pressed="${!!s.clock}" aria-label="Follow the clock" title="Follow the clock">${ICON.clock}</button>${slider({ k: 'time', min: D.time[0], max: D.time[1], step: 0.25, value: s.time, name: 'Time of day', style: `--tr:${DAYLONG}` })
            .replace(/^<div class="sl">/, '')
            .replace(/<\/div>$/, '')}<span id="lp-time"></span></div>`
        : '',
      D.liveliness ? withMicro(range('liveliness', D.liveliness, 0.05, { name: LIVELY[id], from: 'calm', to: 'lively' }), LIVELY[id]) : '',
      D.timer
        ? `<div class="line"><div class="seg" role="radiogroup" aria-label="Minutes" style="flex:1">${MINUTES.map((m) => seg(`data-min="${m}" aria-checked="${m === this.minutes}" aria-label="${m} minutes">${m}`)).join('')}</div><span id="lp-left" class="quiet" style="font-size:16px;font-variant-numeric:tabular-nums"></span><button type="button" class="btn" data-more="5" aria-label="Five more minutes" style="padding:0 14px">+5</button></div>`
        : '',
      `<div class="line" style="margin-top:4px"><div class="seg" role="radiogroup" aria-label="Side" style="width:112px">${seg(`data-side="-1" aria-checked="${side < 0}" aria-label="On the left" title="On the left">${ICON.lampLeft}`)}${seg(`data-side="1" aria-checked="${side > 0}" aria-label="On the right" title="On the right">${ICON.lampRight}`)}</div></div>`,
    ].join('');
    this.syncTime();
    this.placePop();
  }

  syncTime() {
    const L = this.app.lighting;
    const out = $('lp-time');
    if (out) {
      const s = L.settings(L.choice);
      const now = new Date();
      const h = s.clock ? now.getHours() + now.getMinutes() / 60 : s.time;
      out.textContent = `${Math.floor(h)}:${String(Math.floor((h % 1) * 60)).padStart(2, '0')}`;
      $('lp-more').querySelector('[data-k="time"]').disabled = !!s.clock;
    }
    const left = $('lp-left');
    if (left && L.candleLit) {
      const t = L.candleLit.remaining;
      left.textContent = `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
    }
  }

  /** The bar's lamp and what is open under it (twice a second while the candle burns). */
  syncLight(L) {
    if (!L) return;
    const c = L.candleLit;
    const activeIds = L.activeIds();
    const b = $('light-btn');
    b.dataset.on = String(activeIds.length > 0);
    const m = c ? Math.ceil(c.remaining / 60) : 0;
    $('light-time').textContent = c ? `${m}′` : '';
    const labels = activeIds.map((id) => (id === 'candle' && c ? `candle, ${m} minutes left` : LIGHTS[id].label));
    nameIt(b, labels.length ? `Light and room: ${labels.join(' + ')}` : 'Light and room');
    this.syncVignette(L);
    this.syncScrollAppearance && this.syncScrollAppearance();
    if ($('light-pop').hidden) return;
    for (const t of $('lp-lights').children) t.setAttribute('aria-pressed', String(L.isOn(t.dataset.light)));
    $('lp-dark').setAttribute('aria-pressed', String(L.dark));
    const vig = $('lp-vig-wrap')?.querySelector('[data-k="vignette"]');
    if (vig) {
      vig.value = String(L.vignette);
      fill(vig);
    }
    this.lightRows();
    this.syncTime();
  }

  /** Smooth atmospheric focus-pool vignette synced to active light(s), vignette slider, and Dusk mode. */
  syncVignette(L = this.app.lighting) {
    const el = $('room-vignette');
    if (!el || !L) return;
    const ids = L.activeIds();
    const id = ids[ids.length - 1] || null;
    const v = L.vignette ?? 0.38;
    let rgb = L.dark ? '12, 13, 18' : '24, 21, 16';
    if (ids.length === 1) {
      rgb = VIG_COLOR[id] || rgb;
    } else if (ids.length >= 2) {
      const a = (VIG_COLOR[ids[0]] || '24, 21, 16').split(',').map(Number);
      const c2 = (VIG_COLOR[ids[1]] || '24, 21, 16').split(',').map(Number);
      rgb = a.map((x, idx) => Math.round((x + c2[idx]) * 0.5)).join(', ');
    }
    const boost = id === 'amber' ? 1.18 : id === 'moon' ? 1.12 : id === 'overcast' ? 0.55 : id ? 0.95 : 0.65;
    const darkBoost = this.reading && L.dark ? 1.12 : 1;
    const alpha = Math.min(0.76, v * boost * darkBoost * 0.62);
    const inner = id === 'amber' ? '34%' : id === 'moon' ? '38%' : '46%';
    el.style.background = `radial-gradient(ellipse 76% 72% at 50% 48%, rgba(${rgb}, 0) ${inner}, rgba(${rgb}, ${(alpha * 0.45).toFixed(3)}) 76%, rgba(${rgb}, ${alpha.toFixed(3)}) 100%)`;
    el.style.opacity = v > 0.01 ? '1' : '0';
  }

  syncRoom() {
    const app = this.app;
    choose($('lp-wall'), 'wall', app.theme);
    choose($('lp-board'), 'board', app.plank);
    const m = app.shelf && app.reader ? app.currentMeta() : null;
    for (const w of WALLS) $('lp-wall').querySelector(`[data-wall="${w.key}"]`).style.background = w.bg || (m ? themePalette(m.look).bg : '#3a4a3f');
  }
}
