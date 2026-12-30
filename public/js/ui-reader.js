// MJ PDF-style continuous vertical scroll reader + Book Flip / Vertical Scroll mode toggle.
// Zero-lag lazy canvas rendering via PDF.js + IntersectionObserver, HiDPI sharp text,
// smooth 2-finger pinch & double-tap zoom, live floating page pill, text selection layer,
// and seamless Dusk / Dark Page + reading warmth sync.

import * as pdfjsLib from '../vendor/pdfjs/pdf.min.mjs';
import { clamp } from './anim.js';
import { drawStroke } from './ink.js';
import { firstInside } from './leaves.js';
import { LIGHTS } from './lighting.js';
import { $ } from './ui-common.js';

export const READER_MODE_KEY = 'folio.reader.mode';
export const READER_MODES = ['flip', 'scroll'];

const MIN_ZOOM = 1;
const MAX_ZOOM = 4;
const DOUBLE_TAP_ZOOM = 2.0;
const DOUBLE_TAP_MS = 320;
const DOUBLE_TAP_DIST = 34;

export function loadReaderMode() {
  try {
    const v = localStorage.getItem(READER_MODE_KEY);
    return READER_MODES.includes(v) ? v : 'flip';
  } catch {
    return 'flip';
  }
}

export function saveReaderMode(mode) {
  try {
    localStorage.setItem(READER_MODE_KEY, READER_MODES.includes(mode) ? mode : 'flip');
  } catch {
    /* localStorage unavailable */
  }
}

/** Rough RGB tint for a Kelvin warmth value (matches warmth slider intuition). */
function warmthTint(kelvin) {
  if (!Number.isFinite(kelvin)) return null;
  if (kelvin >= 5200) {
    // cool daylight / rainy / overcast
    const t = clamp((kelvin - 5200) / 2200, 0, 1);
    return { r: Math.round(240 - 18 * t), g: Math.round(246 - 8 * t), b: 255, a: 0.06 + 0.08 * t };
  }
  if (kelvin <= 4000) {
    // warm candle / oil / amber / golden hour / banker's lamp
    const t = clamp((4000 - kelvin) / 2300, 0, 1);
    return { r: 255, g: Math.round(234 - 56 * t), b: Math.round(190 - 98 * t), a: 0.06 + 0.16 * t };
  }
  // moonlight / subtle cool-neutral
  return { r: 222, g: 232, b: 248, a: 0.08 };
}

/** Compute active light warmth in Kelvin for the vertical scroll surface. */
function activeLightWarmth(lighting) {
  if (!lighting || typeof lighting.activeIds !== 'function') return null;
  const ids = lighting.activeIds();
  if (!ids.length) return null;
  const id = ids[ids.length - 1];
  const def = LIGHTS[id];
  const st = lighting.settings ? lighting.settings(id) : null;
  if (!def || !st) return null;
  if (def.warmth && Number.isFinite(st.warmth)) return st.warmth;
  if (def.time && Number.isFinite(st.time)) {
    const h = st.clock ? new Date().getHours() + new Date().getMinutes() / 60 : st.time;
    if (h >= 17.5 || h <= 7.5) return 2900;
    if (h >= 15.5 || h <= 9) return 4000;
    return 5400;
  }
  return null;
}

/** Dedicated MJ PDF-style virtualized vertical PDF scroller owned by Reader. */
export class ScrollReader {
  constructor(reader) {
    this.reader = reader;
    this.app = reader.app;
    this.active = false;
    this.doc = null;
    this.firstPage = 1;
    this.totalPages = 1;
    this.currentPage = 1;
    this.aspect = 0.72; // default W/H until doc/meta known
    this.zoom = 1;
    this.baseWidth = 600;
    this.slots = new Map(); // pageNum -> { el, canvas, textLayer, ratio, renderedKey, textDone, queued, rendering }
    this.queue = [];
    this.rendering = false;
    this.renderGen = 0;
    this.visiblePages = new Set();
    this.intersectRatios = new Map();
    this.ioRender = null;
    this.ioTrack = null;
    this.bound = false;
    this.pinch = null;
    this.lastTap = { t: 0, x: 0, y: 0 };
    this.scrollRaf = 0;
    this.zoomCommitT = 0;
    this.zoomPillT = 0;
    this.pendingScrollPage = null;
    this.suppressTrackUntil = 0;
    this.evictT = 0;
    this.pillFadeT = 0;
    this.resizeObs = null;
    this.el = null;
    this.inner = null;
    this.pagesEl = null;
    this.pill = null;
    this.pillCur = null;
    this.pillTotal = null;
    this.zoomPill = null;
    this.drawState = null; // { pointerId, page, slot, tool, rect, raf }
  }

  ensureElements() {
    if (this.el) return true;
    const el = $('scroll-reader');
    if (!el) return false;
    this.el = el;
    this.inner = $('scroll-inner');
    this.pagesEl = $('scroll-pages');
    this.pill = $('sv-page-pill');
    this.pillCur = $('sv-page-cur');
    this.pillTotal = $('sv-page-total');
    this.zoomPill = $('sv-zoom-pill');
    if (!this.bound) {
      this.bound = true;
      this.bindEvents();
    }
    return true;
  }

  bindEvents() {
    const el = this.el;
    el.addEventListener(
      'scroll',
      () => {
        if (!this.active) return;
        this.wakePill();
        if (!this.scrollRaf) {
          this.scrollRaf = requestAnimationFrame(() => {
            this.scrollRaf = 0;
            this.updateCurrentFromLayout();
            this.scheduleEvict();
          });
        }
      },
      { passive: true },
    );

    // 2-finger pinch zoom & double-tap zoom without breaking native momentum scrolling.
    el.addEventListener(
      'touchstart',
      (e) => {
        if (!this.active) return;
        if (e.touches.length === 2) {
          if (this.drawState) this.cancelDraw();
          const [a, b] = e.touches;
          const dist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1;
          const rect = this.inner.getBoundingClientRect();
          const mx = (a.clientX + b.clientX) / 2;
          const my = (a.clientY + b.clientY) / 2;
          this.pinch = {
            d0: dist,
            z0: this.zoom,
            z1: this.zoom,
            ox: mx - rect.left,
            oy: my - rect.top,
            mx,
            my,
            moved: false,
          };
          clearTimeout(this.zoomCommitT);
          this.inner.style.transformOrigin = `${Math.max(0, this.pinch.ox).toFixed(1)}px ${Math.max(0, this.pinch.oy).toFixed(1)}px`;
        } else if (e.touches.length === 1 && this.pinch) {
          this.finishPinch();
        }
      },
      { passive: true },
    );

    el.addEventListener(
      'touchmove',
      (e) => {
        if (!this.active || !this.pinch || e.touches.length !== 2) return;
        e.preventDefault();
        const [a, b] = e.touches;
        const dist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1;
        const z1 = clamp((this.pinch.z0 * dist) / this.pinch.d0, MIN_ZOOM, MAX_ZOOM);
        this.pinch.z1 = z1;
        this.pinch.moved = true;
        const ratio = z1 / this.pinch.z0;
        this.inner.style.transform = `scale(${ratio.toFixed(4)})`;
        this.showZoomPill(z1);
      },
      { passive: false },
    );

    const endTouch = (e) => {
      if (!this.active) return;
      if (this.pinch && e.touches.length < 2) {
        this.finishPinch();
        return;
      }
      if (e.type === 'touchend' && e.touches.length === 0 && e.changedTouches.length === 1 && !this.pinch) {
        if (this.reader.tool) return;
        const ui = this.app.ui;
        if (e.target && e.target.closest && e.target.closest('#light-pop, .pop, #bar, #tray, #reader-exit, #sv-page-pill')) return;
        if (ui && (ui.popped || (ui.popClosedAt && performance.now() - ui.popClosedAt < 340))) {
          if (ui.popped && ui.popped.id === 'light-pop') ui.shut('light-pop');
          return;
        }
        const t = e.changedTouches[0];
        // Ignore taps inside selected text or interactive buttons
        const sel = window.getSelection && window.getSelection();
        if (sel && sel.toString().length > 0) return;
        const now = performance.now();
        const lt = this.lastTap;
        const isDouble = now - lt.t < DOUBLE_TAP_MS && Math.hypot(t.clientX - lt.x, t.clientY - lt.y) < DOUBLE_TAP_DIST;
        if (isDouble) {
          this.lastTap = { t: 0, x: 0, y: 0 };
          clearTimeout(this._singleTapT);
          const nextZ = this.zoom > 1.15 ? 1 : DOUBLE_TAP_ZOOM;
          this.zoomAt(nextZ, t.clientX, t.clientY);
        } else {
          this.lastTap = { t: now, x: t.clientX, y: t.clientY };
          clearTimeout(this._singleTapT);
          this._singleTapT = setTimeout(() => {
            if (this.active && !this.pinch && !this.reader.tool && !(ui && ui.popped)) {
              const s = window.getSelection && window.getSelection();
              if (!s || !s.toString()) this.app.ui.toggleChrome();
            }
          }, DOUBLE_TAP_MS + 10);
        }
      }
    };
    el.addEventListener('touchend', endTouch, { passive: true });
    el.addEventListener('touchcancel', () => this.finishPinch(), { passive: true });

    // Pen / pencil / highlighter / eraser drawing directly on scrolled PDF pages
    el.addEventListener('pointerdown', (e) => this.onDrawDown(e));
    el.addEventListener('pointermove', (e) => this.onDrawMove(e));
    el.addEventListener('pointerup', (e) => this.onDrawUp(e));
    el.addEventListener('pointercancel', (e) => this.onDrawUp(e, true));

    // Desktop double-click zoom & single-click chrome toggle (outside text selection / drawing)
    el.addEventListener('dblclick', (e) => {
      if (!this.active || this.reader.tool) return;
      const sel = window.getSelection && window.getSelection();
      if (sel && sel.toString().trim().length > 0) return;
      const nextZ = this.zoom > 1.15 ? 1 : DOUBLE_TAP_ZOOM;
      this.zoomAt(nextZ, e.clientX, e.clientY);
    });

    // Desktop Ctrl/Cmd + wheel smooth zoom
    el.addEventListener(
      'wheel',
      (e) => {
        if (!this.active || !(e.ctrlKey || e.metaKey)) return;
        e.preventDefault();
        const factor = Math.exp(-clamp(e.deltaY * (e.deltaMode === 1 ? 0.04 : 0.0028), -0.45, 0.45));
        const nextZ = clamp(this.zoom * factor, MIN_ZOOM, MAX_ZOOM);
        this.zoomAt(nextZ, e.clientX, e.clientY, true);
      },
      { passive: false },
    );

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObs = new ResizeObserver(() => {
        if (!this.active) return;
        this.layout(false);
      });
      this.resizeObs.observe(el);
    }

    if (this.pill) {
      this.pill.addEventListener('click', (e) => {
        e.stopPropagation();
        this.app.ui.pokeChrome();
        this.app.ui.toggleGoto(true);
      });
    }
  }

  finishPinch() {
    if (!this.pinch) return;
    const p = this.pinch;
    this.pinch = null;
    this.inner.style.transform = '';
    this.inner.style.transformOrigin = '';
    if (!p.moved || Math.abs(p.z1 - this.zoom) < 0.01) return;
    const nextZ = p.z1 < 1.06 ? 1 : p.z1;
    this.applyZoom(nextZ, p.mx, p.my, p.z0, true);
  }

  zoomAt(nextZ, cx, cy, debounceRender = false) {
    nextZ = clamp(nextZ, MIN_ZOOM, MAX_ZOOM);
    if (nextZ < 1.04) nextZ = 1;
    if (Math.abs(nextZ - this.zoom) < 0.01) return;
    this.applyZoom(nextZ, cx, cy, this.zoom, debounceRender);
    this.showZoomPill(nextZ);
  }

  applyZoom(nextZ, cx, cy, prevZ, debounceRender = false) {
    const el = this.el;
    const innerRect = this.inner.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();
    const relX = clamp(cx - innerRect.left, 0, Math.max(1, innerRect.width));
    const relY = clamp(cy - innerRect.top, 0, Math.max(1, innerRect.height));
    const fx = relX / Math.max(1, innerRect.width);
    const fy = relY / Math.max(1, innerRect.height);
    const viewX = cx - elRect.left;
    const viewY = cy - elRect.top;

    this.zoom = nextZ;
    this.el.dataset.zoomed = nextZ > 1.02 ? 'true' : 'false';
    this.layout(false);

    // Anchor zoom around pointer/pinch midpoint
    const newW = this.inner.offsetWidth;
    const newH = this.inner.offsetHeight;
    el.scrollLeft = nextZ <= 1.02 ? 0 : Math.max(0, fx * newW - viewX);
    el.scrollTop = Math.max(0, fy * newH - viewY);

    clearTimeout(this.zoomCommitT);
    const commit = () => {
      if (!this.active) return;
      this.renderGen++;
      this.queue.length = 0;
      for (const s of this.slots.values()) {
        s.queued = false;
      }
      this.enqueueVisible();
    };
    if (debounceRender && prevZ !== nextZ) {
      this.zoomCommitT = setTimeout(commit, 140);
    } else {
      commit();
    }
  }

  showZoomPill(z) {
    if (!this.zoomPill) return;
    this.zoomPill.textContent = `${Math.round(z * 100)}%`;
    this.zoomPill.hidden = false;
    this.zoomPill.classList.add('on');
    clearTimeout(this.zoomPillT);
    this.zoomPillT = setTimeout(() => {
      if (this.zoomPill) {
        this.zoomPill.classList.remove('on');
        this.zoomPillT = setTimeout(() => {
          if (this.zoomPill && !this.zoomPill.classList.contains('on')) this.zoomPill.hidden = true;
        }, 240);
      }
    }, 900);
  }

  wakePill() {
    if (!this.pill) return;
    this.pill.classList.add('on');
    clearTimeout(this.pillFadeT);
    this.pillFadeT = setTimeout(() => {
      if (this.pill && this.active && this.app.ui.chromeHidden) this.pill.classList.remove('on');
    }, 1800);
  }

  enter(page) {
    if (!this.ensureElements()) return;
    const r = this.reader;
    if (!r.active || !r.d) return;
    this.active = true;
    this.firstPage = firstInside(r.d.from);
    this.totalPages = r.d.pages;
    this.aspect = clamp((r.d.Wp || 1) / (r.d.Hp || 1.4), 0.35, 2.5);
    this.currentPage = clamp(page || this.firstPage, this.firstPage, this.totalPages);
    this.zoom = 1;
    this.el.dataset.zoomed = 'false';
    this.el.hidden = false;
    this.doc = r.doc || null;
    this.computeBaseWidth();
    this.buildSlots();
    this.syncAppearance();
    this.syncDrawingState();
    this.updatePill();
    this.wakePill();
    this.pendingScrollPage = this.currentPage;
    this.scrollToPage(this.currentPage, true);
    if (this.doc) this.enqueueVisible();
    else this.renderLoadingHint();
  }

  attachDoc(doc) {
    this.doc = doc;
    if (!this.active) return;
    this.totalPages = this.reader.d ? this.reader.d.pages : doc.numPages;
    if (this.slots.size === 0 || this.slots.size !== this.totalPages - this.firstPage + 1) {
      this.computeBaseWidth();
      this.buildSlots();
    }
    const target = this.pendingScrollPage ?? this.currentPage;
    this.scrollToPage(target, true);
    this.enqueueVisible();
  }

  leave() {
    const page = this.currentPage;
    this.active = false;
    this.renderGen++;
    this.queue.length = 0;
    this.visiblePages.clear();
    this.intersectRatios.clear();
    clearTimeout(this.zoomCommitT);
    clearTimeout(this.evictT);
    clearTimeout(this.pillFadeT);
    clearTimeout(this._singleTapT);
    if (this.scrollRaf) {
      cancelAnimationFrame(this.scrollRaf);
      this.scrollRaf = 0;
    }
    if (this.ioRender) {
      this.ioRender.disconnect();
      this.ioRender = null;
    }
    if (this.ioTrack) {
      this.ioTrack.disconnect();
      this.ioTrack = null;
    }
    this.cancelDraw();
    if (this.pinch) this.pinch = null;
    if (this.el) {
      this.el.hidden = true;
      this.el.dataset.zoomed = 'false';
      this.el.dataset.drawing = 'false';
    }
    if (this.inner) {
      this.inner.style.transform = '';
      this.inner.style.transformOrigin = '';
    }
    if (this.zoomPill) {
      this.zoomPill.hidden = true;
      this.zoomPill.classList.remove('on');
    }
    this.releaseAllCanvases();
    this.slots.clear();
    if (this.pagesEl) this.pagesEl.textContent = '';
    this.doc = null;
    return clamp(page, this.firstPage, this.totalPages);
  }

  buildSlots() {
    this.renderGen++;
    this.queue.length = 0;
    this.visiblePages.clear();
    this.intersectRatios.clear();
    if (this.ioRender) this.ioRender.disconnect();
    if (this.ioTrack) this.ioTrack.disconnect();
    this.releaseAllCanvases();
    this.slots.clear();
    this.pagesEl.textContent = '';

    const w = Math.round(this.baseWidth * this.zoom);
    const h = Math.round(w / this.aspect);
    this.inner.style.width = `${w}px`;
    const frag = document.createDocumentFragment();
    for (let n = this.firstPage; n <= this.totalPages; n++) {
      const el = document.createElement('div');
      el.className = 'sr-page';
      el.dataset.page = String(n);
      el.setAttribute('aria-label', `Page ${n}`);
      el.style.width = `${w}px`;
      el.style.height = `${h}px`;
      frag.appendChild(el);
      this.slots.set(n, {
        n,
        el,
        canvas: null,
        inkCanvas: null,
        textLayer: null,
        ratio: this.aspect, // W / H
        renderedKey: '',
        inkKey: '',
        textDone: false,
        queued: false,
        rendering: false,
      });
    }
    this.pagesEl.appendChild(frag);
    this.setupObservers();
  }

  ensureSlotContent(slot) {
    if (slot.canvas) return;
    const cv = document.createElement('canvas');
    cv.className = 'sr-canvas';
    const paper = document.createElement('div');
    paper.className = 'sr-paper-overlay';
    paper.setAttribute('aria-hidden', 'true');
    const warm = document.createElement('div');
    warm.className = 'sr-warm-overlay';
    warm.setAttribute('aria-hidden', 'true');
    const inkCv = document.createElement('canvas');
    inkCv.className = 'sr-ink-canvas';
    inkCv.setAttribute('aria-hidden', 'true');
    const tl = document.createElement('div');
    tl.className = 'sr-text-layer';
    slot.el.append(cv, paper, warm, inkCv, tl);
    slot.canvas = cv;
    slot.inkCanvas = inkCv;
    slot.textLayer = tl;
  }

  renderLoadingHint() {
    const slot = this.slots.get(this.currentPage);
    if (slot) slot.el.classList.add('loading');
  }

  setupObservers() {
    if (typeof IntersectionObserver === 'undefined') return;
    this.ioRender = new IntersectionObserver(
      (entries) => {
        if (!this.active) return;
        for (const e of entries) {
          const n = parseInt(e.target.dataset.page, 10);
          if (!n) continue;
          if (e.isIntersecting) this.visiblePages.add(n);
          else this.visiblePages.delete(n);
        }
        this.enqueueVisible();
        this.scheduleEvict();
      },
      {
        root: this.el,
        rootMargin: '950px 0px 950px 0px',
        threshold: 0,
      },
    );

    this.ioTrack = new IntersectionObserver(
      (entries) => {
        if (!this.active) return;
        for (const e of entries) {
          const n = parseInt(e.target.dataset.page, 10);
          if (!n) continue;
          if (e.intersectionRatio > 0) this.intersectRatios.set(n, e.intersectionRatio);
          else this.intersectRatios.delete(n);
        }
        if (performance.now() < this.suppressTrackUntil) return;
        this.updateCurrentFromRatios();
      },
      {
        root: this.el,
        threshold: [0, 0.25, 0.5, 0.75, 1],
      },
    );

    for (const s of this.slots.values()) {
      this.ioRender.observe(s.el);
      this.ioTrack.observe(s.el);
    }
  }

  computeBaseWidth() {
    const vw = (this.el && this.el.clientWidth) || window.innerWidth;
    const padX = vw < 640 ? 4 : vw < 768 ? 6 : vw < 960 ? 20 : 36;
    this.baseWidth = Math.min(920, Math.max(240, vw - padX * 2));
    return this.baseWidth;
  }

  layout(resetSize = false) {
    if (!this.el || !this.inner) return;
    this.computeBaseWidth();
    const w = Math.round(this.baseWidth * this.zoom);
    this.inner.style.width = `${w}px`;
    this.inner.style.paddingLeft = this.zoom > 1.02 ? '0px' : '';
    this.inner.style.paddingRight = this.zoom > 1.02 ? '0px' : '';

    for (const s of this.slots.values()) {
      const h = Math.round(w / s.ratio);
      s.el.style.width = `${w}px`;
      s.el.style.height = `${h}px`;
      if (resetSize && s.canvas && s.canvas.width > 1) {
        s.renderedKey = '';
      }
    }
  }

  scrollToPage(page, instant = true) {
    if (!this.active) return;
    const n = clamp(Math.round(page), this.firstPage, this.totalPages);
    const slot = this.slots.get(n);
    if (!slot) return;
    this.currentPage = n;
    this.pendingScrollPage = n;
    this.suppressTrackUntil = performance.now() + (instant ? 180 : 450);
    const topPad = this.el.clientWidth < 768 ? (this.app.ui.chromeHidden ? 6 : 48) : 70;
    const top = Math.max(0, slot.el.offsetTop - topPad);
    this.el.scrollTo({ top, behavior: instant ? 'auto' : 'smooth' });
    this.updatePill();
    this.syncReaderProgress(n);
    this.enqueueVisible();
  }

  updateCurrentFromRatios() {
    if (!this.intersectRatios.size) return;
    const viewMid = this.el.scrollTop + this.el.clientHeight * 0.42;
    let best = this.currentPage;
    let bestScore = -1;
    for (const [n, ratio] of this.intersectRatios) {
      const slot = this.slots.get(n);
      if (!slot) continue;
      const top = slot.el.offsetTop;
      const mid = top + slot.el.offsetHeight * 0.5;
      const distFactor = 1 / (1 + Math.abs(mid - viewMid) / Math.max(120, this.el.clientHeight));
      const score = ratio * 0.65 + distFactor * 0.35;
      if (score > bestScore) {
        bestScore = score;
        best = n;
      }
    }
    this.setCurrentPage(best);
  }

  updateCurrentFromLayout() {
    if (performance.now() < this.suppressTrackUntil) return;
    const viewMid = this.el.scrollTop + this.el.clientHeight * 0.42;
    // Fast search around currentPage first, then fallback across slots
    let best = this.currentPage;
    let bestDist = Infinity;
    const start = Math.max(this.firstPage, this.currentPage - 6);
    const end = Math.min(this.totalPages, this.currentPage + 6);
    for (let n = start; n <= end; n++) {
      const s = this.slots.get(n);
      if (!s) continue;
      const mid = s.el.offsetTop + s.el.offsetHeight * 0.5;
      const d = Math.abs(mid - viewMid);
      if (d < bestDist) {
        bestDist = d;
        best = n;
      }
    }
    if (bestDist > this.el.clientHeight * 2) {
      for (const s of this.slots.values()) {
        const mid = s.el.offsetTop + s.el.offsetHeight * 0.5;
        const d = Math.abs(mid - viewMid);
        if (d < bestDist) {
          bestDist = d;
          best = s.n;
        }
      }
    }
    this.setCurrentPage(best);
  }

  setCurrentPage(n) {
    n = clamp(n, this.firstPage, this.totalPages);
    if (n === this.currentPage) return;
    this.currentPage = n;
    this.pendingScrollPage = null;
    this.updatePill();
    this.syncReaderProgress(n);
  }

  syncReaderProgress(page) {
    const r = this.reader;
    if (!r || !r.active) return;
    const s = r.spreadWith(page);
    const side = r.sideWith(page);
    const changed = s !== r.s || side !== r.side;
    r.s = s;
    r.sTarget = s;
    r.side = side;
    if (changed) {
      r.updateBar();
      clearTimeout(r._saveT);
      r._saveT = setTimeout(() => r.saveSpread(), 450);
    }
  }

  updatePill() {
    if (!this.pillCur || !this.pillTotal) return;
    const name = this.reader.pageName ? this.reader.pageName(this.currentPage) : String(this.currentPage);
    const totalName = this.reader.pageName ? this.reader.pageName(this.totalPages) : String(this.totalPages);
    this.pillCur.textContent = name;
    this.pillTotal.textContent = totalName;
    if (this.pill) this.pill.setAttribute('aria-label', `Page ${name} of ${totalName}`);
  }

  syncAppearance() {
    if (!this.el) return;
    const L = this.app.lighting;
    const dark = !!(L && L.dark);
    this.el.dataset.dark = dark ? 'true' : 'false';

    // Match warm book-paper tone to Book Flip's active paper preset (warm cream fallback).
    let paperHex = '#f2ede2';
    try {
      const p = this.reader && this.reader.meta && this.app.paperFor ? this.app.paperFor(this.reader.meta) : null;
      const darkSkin = !!(p && p.skin && p.skin[3]);
      if (p && !darkSkin && p.tint) {
        if (typeof p.tint.getHexString === 'function') {
          const lum = 0.2126 * p.tint.r + 0.7152 * p.tint.g + 0.0722 * p.tint.b;
          if (lum > 0.35) paperHex = '#' + p.tint.getHexString();
        } else if (typeof p.tint === 'string' && /^#[0-9a-f]{6}$/i.test(p.tint)) {
          paperHex = p.tint;
        }
      }
    } catch {
      /* fallback warm cream */
    }
    this.el.style.setProperty('--sr-paper-bg', dark ? '#1b1916' : paperHex);
    this.el.style.setProperty('--sr-paper-tint', dark ? 'transparent' : paperHex);

    // Match reading warmth tone to the active lamp/light source.
    const kelvin = activeLightWarmth(L);
    const tint = warmthTint(kelvin);
    if (tint) {
      const alpha = dark ? tint.a * 0.45 : tint.a;
      this.el.style.setProperty('--sr-warm-color', `rgba(${tint.r}, ${tint.g}, ${tint.b}, ${alpha.toFixed(3)})`);
    } else {
      this.el.style.setProperty('--sr-warm-color', 'transparent');
    }

    // Subtle brightness modulation from daylight/brightness slider
    const day = L && !L.activeIds().length ? clamp(L.daylight ?? 1, 0.45, 1) : 1;
    const bright = dark ? clamp(0.86 + day * 0.1, 0.8, 0.96) : clamp(0.76 + day * 0.24, 0.72, 1);
    this.el.style.setProperty('--sr-bright', bright.toFixed(2));
  }

  /** Build target pixel dimensions for crisp HiDPI text while capping mobile GPU memory. */
  targetRenderSize(ratio) {
    const isTouch = !!this.app.isTouch;
    const cssW = Math.round(this.baseWidth * this.zoom);
    const cssH = Math.round(cssW / ratio);
    const dpr = Math.min(window.devicePixelRatio || 1, isTouch ? 2.25 : 2.5);
    const maxSide = isTouch ? 2048 : 3200;
    const maxPixels = isTouch ? 3.5e6 : 7.5e6;
    let w = Math.max(240, Math.round(cssW * dpr));
    let h = Math.max(240, Math.round(cssH * dpr));
    const sideScale = Math.min(1, maxSide / Math.max(w, h));
    if (sideScale < 1) {
      w = Math.round(w * sideScale);
      h = Math.round(h * sideScale);
    }
    const pxScale = Math.min(1, Math.sqrt(maxPixels / (w * h)));
    if (pxScale < 1) {
      w = Math.round(w * pxScale);
      h = Math.round(h * pxScale);
    }
    return { w, h, cssW, cssH };
  }

  enqueueVisible() {
    if (!this.active || !this.doc) return;
    const want = new Set(this.visiblePages);
    // Guarantee current page + ±1–2 neighbors are always queued even before IO fires.
    const buf = this.app.isTouch ? 1 : 2;
    for (let n = this.currentPage - buf; n <= this.currentPage + buf; n++) {
      if (n >= this.firstPage && n <= this.totalPages) want.add(n);
    }
    const list = [...want].sort((a, b) => Math.abs(a - this.currentPage) - Math.abs(b - this.currentPage));
    for (const n of list) {
      const slot = this.slots.get(n);
      if (!slot) continue;
      const { w } = this.targetRenderSize(slot.ratio);
      const key = `${w}x${this.zoom.toFixed(2)}`;
      if (slot.renderedKey === key || slot.queued || slot.rendering) continue;
      slot.queued = true;
      this.queue.push(n);
    }
    this.queue.sort((a, b) => Math.abs(a - this.currentPage) - Math.abs(b - this.currentPage));
    this.pump();
  }

  async pump() {
    if (this.rendering || !this.active || !this.doc) return;
    this.rendering = true;
    const gen = this.renderGen;
    try {
      while (this.active && this.doc && gen === this.renderGen && this.queue.length) {
        const n = this.queue.shift();
        const slot = this.slots.get(n);
        if (!slot) continue;
        slot.queued = false;
        const maxKeep = this.app.isTouch ? 5 : 8;
        if (!this.visiblePages.has(n) && Math.abs(n - this.currentPage) > maxKeep) continue;
        await this.renderSlot(slot, gen);
      }
    } finally {
      this.rendering = false;
      if (this.active && this.doc && this.queue.length) this.pump();
    }
  }

  async renderSlot(slot, gen) {
    if (!this.active || !this.doc || gen !== this.renderGen) return;
    slot.rendering = true;
    slot.el.classList.add('loading');
    let page = null;
    try {
      page = await this.doc.getPage(slot.n);
      if (!this.active || gen !== this.renderGen) return;

      const vp1 = page.getViewport({ scale: 1 });
      const trueRatio = vp1.width / vp1.height;
      if (Number.isFinite(trueRatio) && trueRatio > 0.2 && Math.abs(trueRatio - slot.ratio) > 0.015) {
        slot.ratio = trueRatio;
        const w = Math.round(this.baseWidth * this.zoom);
        slot.el.style.height = `${Math.round(w / trueRatio)}px`;
      }

      this.ensureSlotContent(slot);
      const { w, h, cssW, cssH } = this.targetRenderSize(slot.ratio);
      const scale = Math.min(w / vp1.width, h / vp1.height);
      const vp = page.getViewport({ scale });
      const cv = slot.canvas;
      const rw = Math.round(vp.width);
      const rh = Math.round(vp.height);

      // Render into an offscreen scratch canvas first so zooming never flashes blank pages.
      const scratch = document.createElement('canvas');
      scratch.width = rw;
      scratch.height = rh;
      const ctx = scratch.getContext('2d', { alpha: false });
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, rw, rh);
      await page.render({
        canvasContext: ctx,
        viewport: vp,
        intent: 'display',
        annotationMode: pdfjsLib.AnnotationMode.ENABLE,
      }).promise;

      if (!this.active || gen !== this.renderGen) {
        scratch.width = scratch.height = 1;
        return;
      }
      cv.width = rw;
      cv.height = rh;
      cv.getContext('2d', { alpha: false }).drawImage(scratch, 0, 0);
      scratch.width = scratch.height = 1;
      slot.renderedKey = `${w}x${this.zoom.toFixed(2)}`;
      slot.el.classList.add('ready');
      this.renderInkSlot(slot);

      // Lightweight selectable text layer for the current/visible page
      if (Math.abs(slot.n - this.currentPage) <= 2) {
        await this.renderTextLayer(slot, page, cssW, cssH, gen);
      }
    } catch (e) {
      if (this.active && gen === this.renderGen) console.warn('scroll page render', slot.n, e);
    } finally {
      if (page && page.cleanup) page.cleanup();
      slot.rendering = false;
      slot.el.classList.remove('loading');
    }
  }

  async renderTextLayer(slot, page, cssW, cssH, gen) {
    if (!slot.textLayer || !this.active || gen !== this.renderGen) return;
    try {
      const vp = page.getViewport({ scale: cssW / page.getViewport({ scale: 1 }).width });
      const tc = await page.getTextContent();
      if (!this.active || gen !== this.renderGen) return;
      const frag = document.createDocumentFragment();
      for (const item of tc.items) {
        if (!item.str) continue;
        const tx = pdfjsLib.Util.transform(vp.transform, item.transform);
        const fontHeight = Math.hypot(tx[2], tx[3]);
        if (fontHeight < 2) continue;
        const span = document.createElement('span');
        span.textContent = item.str;
        const x = tx[4];
        const y = tx[5] - fontHeight * 0.85;
        span.style.left = `${x.toFixed(1)}px`;
        span.style.top = `${y.toFixed(1)}px`;
        span.style.fontSize = `${fontHeight.toFixed(1)}px`;
        if (item.width && item.width > 0) {
          const targetW = item.width * vp.scale;
          if (targetW > 1) span.style.width = `${targetW.toFixed(1)}px`;
        }
        frag.appendChild(span);
      }
      slot.textLayer.textContent = '';
      slot.textLayer.style.width = `${cssW}px`;
      slot.textLayer.style.height = `${cssH}px`;
      slot.textLayer.appendChild(frag);
      slot.textDone = true;
    } catch {
      /* text layer is best-effort for scanned PDFs */
    }
  }

  syncDrawingState() {
    if (!this.el) return;
    const tool = this.reader && this.reader.tool;
    this.el.dataset.drawing = tool ? 'true' : 'false';
    this.el.dataset.drawTool = tool || '';
    if (!tool && this.drawState) this.cancelDraw();
  }

  onDrawDown(e) {
    if (!this.active || !this.reader.tool || !this.reader.ink) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (this.pinch) return;
    const pageEl = e.target && e.target.closest ? e.target.closest('.sr-page') : null;
    if (!pageEl) return;
    const n = parseInt(pageEl.dataset.page, 10);
    const slot = this.slots.get(n);
    if (!slot) return;
    const ui = this.app.ui;
    if (ui && ui.popped) {
      ui.closePopovers();
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    const tool = this.reader.tool;
    this.ensureSlotContent(slot);
    const rect = slot.el.getBoundingClientRect();
    const u = clamp((e.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
    const v = clamp((e.clientY - rect.top) / Math.max(1, rect.height), 0, 1);
    this.setCurrentPage(n);
    try {
      this.el.setPointerCapture?.(e.pointerId);
    } catch {
      /* ignore */
    }
    this.drawState = { pointerId: e.pointerId, page: n, slot, tool, rect, raf: 0 };
    if (tool === 'eraser') {
      if (this.reader.ink.eraseAt(n, u, v)) {
        this.renderInkSlot(slot);
        this.reader.updateBar();
      }
      return;
    }
    const pressure = e.pointerType === 'pen' ? e.pressure : null;
    const tilt = e.pointerType === 'pen' && Number.isFinite(e.altitudeAngle) ? e.altitudeAngle : null;
    this.reader.ink.begin(n, tool, u, v, pressure, tilt);
    this.scheduleInkDraw();
  }

  onDrawMove(e) {
    const ds = this.drawState;
    if (!ds || ds.pointerId !== e.pointerId || !this.active || !this.reader.ink) return;
    e.preventDefault();
    const rect = ds.rect;
    const u = clamp((e.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
    const v = clamp((e.clientY - rect.top) / Math.max(1, rect.height), 0, 1);
    if (ds.tool === 'eraser') {
      if (this.reader.ink.eraseAt(ds.page, u, v)) {
        this.renderInkSlot(ds.slot);
        this.reader.updateBar();
      }
      return;
    }
    const pressure = e.pointerType === 'pen' ? e.pressure : null;
    const tilt = e.pointerType === 'pen' && Number.isFinite(e.altitudeAngle) ? e.altitudeAngle : null;
    this.reader.ink.extend(u, v, pressure, tilt);
    this.scheduleInkDraw();
  }

  onDrawUp(e, cancel = false) {
    const ds = this.drawState;
    if (!ds || ds.pointerId !== e.pointerId) return;
    e.stopPropagation();
    if (ds.raf) {
      cancelAnimationFrame(ds.raf);
      ds.raf = 0;
    }
    try {
      this.el.releasePointerCapture?.(e.pointerId);
    } catch {
      /* ignore */
    }
    this.drawState = null;
    if (!this.reader.ink) return;
    if (ds.tool !== 'eraser') {
      if (cancel) this.reader.ink.cancel();
      else this.reader.ink.end();
      this.renderInkSlot(ds.slot);
      this.reader.updateBar();
    }
  }

  cancelDraw() {
    const ds = this.drawState;
    if (!ds) return;
    if (ds.raf) cancelAnimationFrame(ds.raf);
    this.drawState = null;
    if (this.reader.ink && ds.tool !== 'eraser') {
      this.reader.ink.cancel();
      this.renderInkSlot(ds.slot);
    }
  }

  scheduleInkDraw() {
    const ds = this.drawState;
    if (!ds || ds.raf) return;
    ds.raf = requestAnimationFrame(() => {
      if (this.drawState !== ds) return;
      ds.raf = 0;
      this.renderInkSlot(ds.slot);
    });
  }

  renderInkSlot(slot) {
    const ink = this.reader && this.reader.ink;
    if (!slot || !ink) return;
    const strokes = ink.marks.get(slot.n);
    const live = ink.live && ink.live.page === slot.n ? ink.liveForDrawing() : null;
    const hasInk = (strokes && strokes.length > 0) || !!live;
    if (!hasInk) {
      if (slot.inkCanvas && (slot.inkCanvas.width > 1 || slot.inkCanvas.height > 1)) {
        slot.inkCanvas.width = 1;
        slot.inkCanvas.height = 1;
      }
      slot.inkKey = '';
      return;
    }
    this.ensureSlotContent(slot);
    const cv = slot.inkCanvas;
    const cssW = slot.el.clientWidth || Math.round(this.baseWidth * this.zoom);
    const cssH = slot.el.clientHeight || Math.round(cssW / slot.ratio);
    const dpr = Math.min(window.devicePixelRatio || 1, this.app.isTouch ? 2 : 2.25);
    const W = Math.max(2, Math.round(cssW * dpr));
    const H = Math.max(2, Math.round(cssH * dpr));
    if (cv.width !== W || cv.height !== H) {
      cv.width = W;
      cv.height = H;
    }
    const ctx = cv.getContext('2d');
    ctx.clearRect(0, 0, W, H);
    if (strokes) for (const s of strokes) drawStroke(ctx, s, W, H);
    if (live) drawStroke(ctx, live, W, H);
    slot.inkKey = `${W}x${H}`;
  }

  refreshInk(page) {
    if (!this.active) return;
    const slot = this.slots.get(page);
    if (slot) this.renderInkSlot(slot);
  }

  refreshAllInk() {
    if (!this.active) return;
    for (const s of this.slots.values()) {
      if (this.visiblePages.has(s.n) || Math.abs(s.n - this.currentPage) <= 3 || s.inkCanvas) {
        this.renderInkSlot(s);
      }
    }
  }

  scheduleEvict() {
    clearTimeout(this.evictT);
    this.evictT = setTimeout(() => this.evictFar(), 600);
  }

  evictFar() {
    if (!this.active) return;
    const keep = this.app.isTouch ? 5 : 8;
    for (const s of this.slots.values()) {
      if (this.visiblePages.has(s.n) || Math.abs(s.n - this.currentPage) <= keep || s.rendering) continue;
      if (s.canvas && (s.canvas.width > 1 || s.canvas.height > 1)) {
        s.canvas.width = 1;
        s.canvas.height = 1;
        s.renderedKey = '';
        s.el.classList.remove('ready');
      }
      if (s.inkCanvas && (s.inkCanvas.width > 1 || s.inkCanvas.height > 1)) {
        s.inkCanvas.width = 1;
        s.inkCanvas.height = 1;
        s.inkKey = '';
      }
      if (s.textDone && s.textLayer) {
        s.textLayer.textContent = '';
        s.textDone = false;
      }
    }
  }

  releaseAllCanvases() {
    for (const s of this.slots.values()) {
      if (s.canvas) {
        s.canvas.width = 1;
        s.canvas.height = 1;
      }
      if (s.inkCanvas) {
        s.inkCanvas.width = 1;
        s.inkCanvas.height = 1;
      }
      s.renderedKey = '';
      s.inkKey = '';
      if (s.textLayer) s.textLayer.textContent = '';
      s.textDone = false;
    }
  }
}

/** UI mixin managing the compact Book Flip / Vertical Scroll mode toggle. */
export class ReaderUI {
  initReaderMode() {
    const flipBtn = $('rb-mode-flip');
    const scrollBtn = $('rb-mode-scroll');
    if (flipBtn) flipBtn.addEventListener('click', () => this.setReaderMode('flip'));
    if (scrollBtn) scrollBtn.addEventListener('click', () => this.setReaderMode('scroll'));
    this.syncReaderModeUI(loadReaderMode());
  }

  setReaderMode(mode) {
    if (!READER_MODES.includes(mode)) return;
    saveReaderMode(mode);
    const r = this.app.reader;
    if (r && r.setMode) r.setMode(mode);
    else this.syncReaderModeUI(mode);
    this.pokeChrome();
  }

  syncReaderModeUI(mode = loadReaderMode()) {
    const m = READER_MODES.includes(mode) ? mode : 'flip';
    this.body.dataset.readerMode = m;
    const flipBtn = $('rb-mode-flip');
    const scrollBtn = $('rb-mode-scroll');
    if (flipBtn) flipBtn.setAttribute('aria-pressed', String(m === 'flip'));
    if (scrollBtn) scrollBtn.setAttribute('aria-pressed', String(m === 'scroll'));
    const pill = $('sv-page-pill');
    if (pill && (!this.reading || m !== 'scroll')) pill.classList.remove('on');
  }

  syncScrollAppearance() {
    const r = this.app.reader;
    if (r && r.scrollReader && r.scrollReader.active) r.scrollReader.syncAppearance();
  }
}
