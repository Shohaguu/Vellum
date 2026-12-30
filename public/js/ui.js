// The interface over the room: the bar, the tray under an open book, what opens from them, and messages. Its parts: light and room (ui-room.js), arranging and adding (ui-shelf.js), the tools (ui-ink.js), the
// panel with every book, one book, a shelf or the settings (ui-panel.js), an open book's search, contents and notes
// (ui-book.js), how a book made from a text is set (ui-type.js). Its pictures: ui-pictures.js.

import { ICON, setIcon, nameIt } from './icons.js';
import { clamp } from './anim.js';
import { pageOf } from './leaves.js';
import { $, books, esc, fill, typing } from './ui-common.js';
import { RoomUI } from './ui-room.js';
import { ShelfUI } from './ui-shelf.js';
import { InkUI } from './ui-ink.js';
import { PanelUI } from './ui-panel.js';
import { BookUI } from './ui-book.js';
import { TypeUI } from './ui-type.js';
import { CatalogueUI } from './ui-catalogue.js';
import { PWAUI } from './pwa.js';
import { ReaderUI } from './ui-reader.js';

// what opens from a button, and that button
const POPS = {
  'add-menu': 'add-btn',
  'arrange-pop': 'sort-btn',
  'light-pop': 'light-btn',
  goto: 'rb-pages',
  'ink-pop': null,
  'shelf-add-pop': null,
  'move-shelf-pop': null,
  'delete-shelf-pop': null,
  'delete-book-pop': null,
  'new-shelf-pop': 'new-shelf-btn',
};

export class UI {
  constructor(app) {
    this.app = app;
    this.body = document.body;
    this.panel = $('panel');
    this.panelBody = $('panel-body');
    this.panelMode = null;
    this.popped = null; // the popover that is open: { id, by }
    for (const el of document.querySelectorAll('[data-i]')) setIcon(el, el.dataset.i, el.dataset.n);
    this.bind();
    this.initShelf();
    this.initRoom();
    this.initInk();
    this.initPanel();
    this.initBook();
    this.initPWA();
    this.initReaderMode();
  }

  bind() {
    const r = () => this.app.reader;
    const on = (id, fn) => $(id).addEventListener('click', fn);
    this.popClosedAt = 0;
    const closeBook = (e) => {
      if (e) {
        e.stopPropagation();
        if (this.closeBookGuard(e)) {
          e.preventDefault();
          return;
        }
      }
      r().close();
    };
    on('rb-close', closeBook);
    if ($('rb-close-x')) on('rb-close-x', closeBook);
    if ($('reader-exit')) on('reader-exit', closeBook);
    on('rb-prev', () => r().prev());
    on('rb-next', () => r().next());
    on('rb-bookmark', () => r().toggleBookmark());
    on('rb-back', () => r().returnToFinger());
    on('rb-undo', () => r().undo());
    on('rb-redo', () => r().undo(true));
    on('rb-mag', () => this.app.toggleMagnifier());
    on('rb-pages', () => this.toggleGoto());
    on('bar-name', () => {
      if (this.app.reader.isOpen) this.openBook();
      else this.openShelfPanel(this.app.shelf.rows[this.app.shelf.r]);
    });
    on('flag-tip', () => this.flagTipGo && this.flagTipGo());
    if ($('overview-btn')) on('overview-btn', () => this.app.toggleOverview && this.app.toggleOverview());
    if ($('move-book-btn')) {
      on('move-book-btn', (e) => {
        e.stopPropagation();
        const m = this.app.currentMeta();
        if (m) this.openMoveShelfPop($('move-book-btn'), m);
      });
    }
    if ($('remove-book-btn')) {
      on('remove-book-btn', (e) => {
        e.stopPropagation();
        const m = this.app.currentMeta();
        if (m) this.openDeleteBookPop($('remove-book-btn'), m);
      });
    }
    const rowActions = $('shelf-row-actions');
    if (rowActions) {
      rowActions.addEventListener('click', (e) => {
        const ctl = e.target.closest('.shelf-row-ctl');
        const btn = e.target.closest('.shelf-act-btn');
        if (!ctl || !btn) return;
        e.stopPropagation();
        const act = btn.dataset.act;
        if (act === 'rename') {
          this.startInlineRename(ctl.dataset.rowKey);
        } else if (act === 'add') {
          this.openShelfAddPop(btn, ctl.dataset.shelfId || null, ctl.dataset.shelfLabel || 'Shelf');
        } else if (act === 'delete') {
          this.openDeleteShelfPop(btn, ctl.dataset.shelfId, ctl.dataset.shelfLabel || 'Shelf', Number(ctl.dataset.bookCount || 0));
        }
      });
    }
    this.editingRowKey = null;
    this.deleteShelfTarget = null;
    if ($('del-shelf-keep')) {
      on('del-shelf-keep', async () => {
        const t = this.deleteShelfTarget;
        this.closePopovers();
        if (!t || !t.id) return;
        await this.app.deleteShelf(t.id, false);
        this.toast(`Removed "${t.label}" (books kept)`, 2000);
        this.syncArrangePop && this.syncArrangePop();
        this.syncShelfViews && this.syncShelfViews();
      });
    }
    if ($('del-shelf-all')) {
      on('del-shelf-all', async () => {
        const t = this.deleteShelfTarget;
        this.closePopovers();
        if (!t || !t.id) return;
        await this.app.deleteShelf(t.id, true);
        this.toast(`Deleted "${t.label}"`, 2200);
        this.syncArrangePop && this.syncArrangePop();
        this.syncShelfViews && this.syncShelfViews();
      });
    }
    if ($('del-shelf-cancel')) on('del-shelf-cancel', () => this.closePopovers());

    this.deleteBookTarget = null;
    if ($('del-book-yes')) {
      on('del-book-yes', async () => {
        const meta = this.deleteBookTarget;
        this.deleteBookTarget = null;
        this.closePopovers();
        if (!meta) return;
        if (this.app.movingBook === meta.id) this.app.setMovingBook(null);
        await this.app.removeBook(meta);
        this.syncMoveButton();
        this.syncShelfViews && this.syncShelfViews();
      });
    }
    if ($('del-book-cancel')) on('del-book-cancel', () => this.closePopovers());

    this.shelfAddTarget = null;
    if ($('shelf-add-files')) {
      on('shelf-add-files', () => {
        const target = this.shelfAddTarget;
        this.closePopovers();
        this.app.pickFiles(target);
      });
    }
    if ($('shelf-add-folder')) {
      on('shelf-add-folder', () => {
        const target = this.shelfAddTarget;
        this.closePopovers();
        this.app.pickFolder(target);
      });
    }

    // to a page: slide, or type its number
    const range = $('goto-range');
    const num = $('goto-num');
    const go = () => {
      this.toggleGoto(false);
      r().goToPage(+range.value);
    };
    range.addEventListener('input', () => {
      num.value = r().pageName(+range.value);
      fill(range);
    });
    num.addEventListener('input', () => {
      const p = num.value.trim() && r().nums.page(num.value, +range.value);
      if (!p) return;
      range.value = p;
      fill(range);
    });
    // a tap on the number empties it for a new one (the old one stays in grey, and comes back if none is typed)
    num.addEventListener('focus', () => {
      num.placeholder = num.value;
      num.value = '';
    });
    num.addEventListener('blur', () => (num.value ||= num.placeholder));
    // what is printed on this page, where Folio couldn't tell: from here on the pages are called by that
    const own = $('goto-own');
    typing(own);
    own.addEventListener('change', () => {
      const v = parseInt(own.value, 10);
      r().numberPage(+range.value, Number.isFinite(v) ? v : null);
      this.syncGoto();
    });
    range.addEventListener('change', go);
    typing(num, go);
    range.addEventListener('keydown', (e) => e.key !== 'Escape' && e.stopPropagation());

    // a finger that came down on a slider but went on to scroll leaves it as it was
    let held = null;
    document.addEventListener('pointerdown', (e) => (held = e.pointerType === 'touch' && e.target.type === 'range' ? { f: e.target, v: e.target.value } : null), true);
    document.addEventListener(
      'pointercancel',
      () => {
        const h = held;
        held = null;
        if (!h) return;
        const back = () => {
          if (h.f.value === h.v || !h.f.isConnected) return;
          h.f.value = h.v;
          for (const t of ['input', 'change']) h.f.dispatchEvent(new Event(t, { bubbles: true }));
        };
        back();
        setTimeout(back, 60); // (a browser may set it once more as the touch ends)
      },
      true,
    );

    // the bars stay while the mouse is on them, or a finger holds a button
    for (const el of [$('bar'), $('tray')]) {
      el.addEventListener('pointerdown', () => this.reading && this.pokeChrome());
      el.addEventListener('pointerover', (e) => {
        if (e.pointerType === 'mouse') this.chromeHover = true;
      });
      el.addEventListener('pointerleave', () => {
        this.chromeHover = false;
        if (this.reading) this.pokeChrome(1800);
      });
    }

    // Dismiss #light-pop cleanly on outside taps (including inside Vertical Scroll mode) without closing the book.
    document.addEventListener(
      'pointerdown',
      (e) => {
        if (!this.popped || this.popped.id !== 'light-pop') return;
        const pop = $('light-pop');
        const btn = $('light-btn');
        if (pop && pop.contains(e.target)) return;
        if (btn && btn.contains(e.target)) return;
        const inScroll = e.target && e.target.closest && e.target.closest('#scroll-reader');
        this.shut('light-pop');
        if (inScroll) {
          e.stopPropagation();
        }
      },
      true,
    );
  }

  /** Returns true when a close-book action should be blocked because #light-pop is open or was just dismissed. */
  closeBookGuard(e) {
    if (e && e.target && e.target.closest && e.target.closest('#light-pop')) return true;
    if (this.popped && this.popped.id === 'light-pop') {
      this.shut('light-pop');
      return true;
    }
    return performance.now() - (this.popClosedAt || 0) < 340;
  }

  get reading() {
    return this.body.dataset.mode === 'reading';
  }

  // ------------------------------------------------------------------ what opens from a button
  anchorOf(by) {
    return typeof by === 'string' ? $(by) : by || null;
  }

  /** Open or close a popover beside the button it belongs to; opening one closes the others. */
  pop(id, force, by = POPS[id]) {
    const el = $(id);
    const show = force ?? el.hidden;
    for (const k in POPS) if (!show ? k === id : k !== id) this.shut(k);
    if (!show) return false;
    el.hidden = false;
    this.popped = { id, by };
    const anchor = this.anchorOf(by);
    if (anchor) anchor.setAttribute('aria-expanded', 'true');
    if (this.app.tabbing) el.focus({ preventScroll: true });
    return true;
  }

  shut(id) {
    const el = $(id);
    if (!el || el.hidden) return;
    el.hidden = true;
    const by = this.popped && this.popped.id === id ? this.popped.by : POPS[id];
    const anchor = this.anchorOf(by);
    if (anchor) anchor.setAttribute('aria-expanded', 'false');
    if (anchor && this.app.tabbing && (el.contains(document.activeElement) || document.activeElement === document.body)) anchor.focus();
    if (this.popped && this.popped.id === id) this.popped = null;
    if (id === 'light-pop') this.popClosedAt = performance.now();
  }

  /** Stand it by its button: under one in the bar, over one in the tray. (Once its content is there.) */
  placePop() {
    if (!this.popped) return;
    const el = $(this.popped.id);
    const anchor = this.anchorOf(this.popped.by);
    if (!el || !anchor) return;
    const b = anchor.getBoundingClientRect();
    const W = window.innerWidth;
    const H = window.innerHeight;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const isTray = this.popped.id === 'goto' || this.popped.id === 'ink-pop';
    const top = isTray ? false : b.bottom + h + 14 < H || b.top < H / 2;
    const x = !top && isTray ? b.left + b.width / 2 - w / 2 : b.left < W / 2 ? b.left - 4 : b.right - w + 4;
    el.style.left = `${Math.round(clamp(x, 10, Math.max(10, W - w - 10)))}px`;
    el.style.top = top ? `${Math.round(clamp(b.bottom + 8, 10, Math.max(10, H - h - 10)))}px` : 'auto';
    el.style.bottom = top
      ? 'auto'
      : isTray
        ? `${Math.round(H - $('tray').getBoundingClientRect().top + (this.popped.id === 'ink-pop' ? 26 : 10))}px`
        : `${Math.round(clamp(H - b.top + 8, 10, Math.max(10, H - h - 10)))}px`;
    el.style.setProperty('--from', top ? '-8px' : '8px');
  }

  /** Contextual quick-add menu anchored to a shelf's `+` button. */
  openShelfAddPop(anchor, shelfId, label = 'Shelf') {
    if (!anchor) return;
    if (this.popped && this.popped.id === 'shelf-add-pop' && this.popped.by === anchor) {
      this.shut('shelf-add-pop');
      return;
    }
    this.shelfAddTarget = shelfId || null;
    const title = $('shelf-add-title');
    if (title) title.textContent = label ? `Add to ${label}` : 'Add to shelf';
    if (this.pop('shelf-add-pop', true, anchor)) this.placePop();
  }

  /** Confirmation menu with two explicit options for deleting a shelf. */
  openDeleteShelfPop(anchor, shelfId, label = 'Shelf', bookCount = 0) {
    if (!anchor || !shelfId) return;
    if (this.popped && this.popped.id === 'delete-shelf-pop' && this.popped.by === anchor) {
      this.shut('delete-shelf-pop');
      return;
    }
    this.deleteShelfTarget = { id: shelfId, label, bookCount };
    const title = $('delete-shelf-title');
    if (title) title.textContent = `Delete "${label}"?`;
    const sub = $('delete-shelf-sub');
    if (sub) sub.textContent = bookCount ? `Contains ${books(bookCount)}. Choose what happens to its books:` : 'This shelf has no books yet.';
    if (this.pop('delete-shelf-pop', true, anchor)) this.placePop();
  }

  /** Confirmation menu for removing a single book from the shelf and IndexedDB. */
  openDeleteBookPop(anchor, meta) {
    if (!anchor || !meta) return;
    if (this.popped && this.popped.id === 'delete-book-pop' && this.popped.by === anchor) {
      this.shut('delete-book-pop');
      return;
    }
    this.deleteBookTarget = meta;
    const title = $('delete-book-title');
    if (title) title.textContent = `Remove "${meta.title}"?`;
    const sub = $('delete-book-sub');
    if (sub) sub.textContent = 'This removes the book and its annotations from your library.';
    if (this.pop('delete-book-pop', true, anchor)) this.placePop();
  }

  /** Open the custom shelf creation popover anchored to the triggering button. */
  openNewShelfPop(anchor) {
    const by = anchor || $('new-shelf-btn');
    if (!by) return;
    if (this.popped && this.popped.id === 'new-shelf-pop' && this.popped.by === by) {
      this.shut('new-shelf-pop');
      return;
    }
    if (this.pop('new-shelf-pop', true, by)) {
      this.placePop();
      const input = $('new-shelf-name');
      if (input) {
        input.value = '';
        requestAnimationFrame(() => input.focus());
      }
    }
  }

  /** Quick "Move to Shelf" menu for Grid/List cards and mobile touch ergonomics. */
  openMoveShelfPop(anchor, meta) {
    if (!anchor || !meta) return;
    if (this.popped && this.popped.id === 'move-shelf-pop' && this.popped.by === anchor) {
      this.shut('move-shelf-pop');
      return;
    }
    const pop = $('move-shelf-pop');
    if (!pop) return;
    const shelves = this.app.shelves || [];
    const current = meta.shelf || '';
    pop.innerHTML =
      `<div class="pop-title">Move to shelf</div>` +
      shelves
        .map(
          (s) =>
            `<button type="button" role="radio" aria-checked="${String(s.id === current)}" data-move-shelf="${esc(s.id)}">${ICON.check}<span>${esc(s.name)}</span></button>`,
        )
        .join('') +
      `<button type="button" role="radio" aria-checked="${String(!current)}" data-move-shelf="">${ICON.check}<span>Not on a shelf</span></button>`;
    pop.onclick = async (e) => {
      const btn = e.target.closest('[data-move-shelf]');
      if (!btn) return;
      const targetId = btn.dataset.moveShelf || null;
      const targetName = targetId ? (shelves.find((s) => s.id === targetId)?.name || 'shelf') : 'Library';
      this.closePopovers();
      if ((meta.shelf || null) === targetId) return;
      await this.app.setBookShelf(meta, targetId);
      this.toast(targetId ? `Moved to ${targetName}` : 'Removed from shelf', 1800);
      this.syncShelfViews && this.syncShelfViews();
    };
    if (this.pop('move-shelf-pop', true, anchor)) this.placePop();
  }

  syncOverviewButton() {
    const btn = $('overview-btn');
    if (!btn) return;
    const app = this.app;
    const is3d = !this.shelfView || this.shelfView === '3d';
    const show = !this.reading && is3d && app.group === 'shelves' && app.shelf && app.shelf.rows.length > 1;
    btn.hidden = !show;
    const active = !!app.overview;
    btn.setAttribute('aria-pressed', String(active));
    btn.innerHTML = active ? ICON.focus : ICON.wall;
    nameIt(btn, active ? 'Close-up shelf (0)' : 'Wall overview (0)');
    this.syncMoveButton();
    this.syncMoveBar();
  }

  syncMoveButton() {
    const btn = $('move-book-btn');
    const app = this.app;
    const is3d = !this.shelfView || this.shelfView === '3d';
    const hasBook = !this.reading && is3d && app.metas.length > 0 && !!app.currentMeta();
    if (btn) btn.hidden = !(hasBook && (app.shelves || []).length > 0);
    const remBtn = $('remove-book-btn');
    if (remBtn) remBtn.hidden = !hasBook;
  }

  syncMoveBar() {
    const bar = $('move-bar');
    if (!bar) return;
    const app = this.app;
    const is3d = !this.shelfView || this.shelfView === '3d';
    const meta = !this.reading && is3d && app.overviewZoom > 0.3 && app.movingBook ? app.metas.find((m) => m.id === app.movingBook) : null;
    if (!meta) {
      bar.hidden = true;
      if (bar.childElementCount) bar.innerHTML = '';
      return;
    }
    const shelves = app.shelves || [];
    const cur = meta.shelf || '';
    const chips = [
      ...shelves.map((s) => `<button type="button" class="mb-chip" data-mb-shelf="${esc(s.id)}"${s.id === cur ? ' aria-current="true"' : ''}>${esc(s.name)}</button>`),
      `<button type="button" class="mb-chip" data-mb-shelf=""${!cur ? ' aria-current="true"' : ''}>Not on a shelf</button>`,
    ].join('');
    bar.innerHTML =
      `<span class="mb-title">Move <strong>${esc(meta.title)}</strong> to:</span>` +
      `<div class="mb-targets">${chips}</div>` +
      `<button type="button" class="mb-chip" data-mb-open="1">Open</button>` +
      `<button type="button" class="mb-chip mb-danger" data-mb-delete="1" aria-haspopup="dialog" aria-expanded="false">Remove</button>` +
      `<button type="button" class="ib" data-mb-cancel="1" aria-label="Cancel">${ICON.close}</button>`;
    bar.hidden = false;
    bar.onclick = async (e) => {
      const targetBtn = e.target.closest('[data-mb-shelf]');
      if (targetBtn) {
        const targetId = targetBtn.dataset.mbShelf || null;
        const targetName = targetId ? (shelves.find((s) => s.id === targetId)?.name || 'shelf') : 'Not on a shelf';
        app.setMovingBook(null);
        if ((meta.shelf || null) !== targetId) {
          await app.setBookShelf(meta, targetId);
          this.toast(`Moved to ${targetName}`, 1800);
        }
        return;
      }
      if (e.target.closest('[data-mb-open]')) {
        app.setMovingBook(null);
        app.setOverviewZoom(0);
        app.openBookById(meta.id);
        return;
      }
      const delBtn = e.target.closest('[data-mb-delete]');
      if (delBtn) {
        this.openDeleteBookPop(delBtn, meta);
        return;
      }
      if (e.target.closest('[data-mb-cancel]')) {
        app.setMovingBook(null);
      }
    };
  }

  ensureInlineRenameForm() {
    const wrap = $('shelf-row-actions');
    if (!wrap) return null;
    let form = $('shelf-inline-edit');
    if (form) return form;
    form = document.createElement('form');
    form.id = 'shelf-inline-edit';
    form.className = 'shelf-inline-edit';
    form.hidden = true;
    const input = document.createElement('input');
    input.type = 'text';
    input.id = 'shelf-inline-input';
    input.maxLength = 40;
    input.autocomplete = 'off';
    input.setAttribute('aria-label', 'Rename shelf');
    input.setAttribute('enterkeyhint', 'done');
    form.appendChild(input);
    wrap.appendChild(form);

    let done = false;
    const finish = async (save) => {
      if (done) return;
      done = true;
      const key = this.editingRowKey;
      const raw = input.value.trim();
      const prev = input.dataset.origLabel || '';
      this.editingRowKey = null;
      form.hidden = true;
      if (save && raw && raw !== prev && key && this.app.shelf) {
        const row = this.app.shelf.rows.find((r) => r.key === key);
        if (row) {
          if (row.shelfId) this.app.renameShelf(row.shelfId, raw);
          else await this.app.nameMainShelf(raw);
          this.syncShelfViews && this.syncShelfViews();
          this.syncArrangePop && this.syncArrangePop();
        }
      }
      this.syncShelfRowActions();
      requestAnimationFrame(() => (done = false));
    };

    form.addEventListener('submit', (e) => {
      e.preventDefault();
      finish(true);
    });
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') {
        e.preventDefault();
        finish(false);
      }
    });
    input.addEventListener('blur', () => finish(true));
    return form;
  }

  startInlineRename(rowKey) {
    if (!rowKey || !this.app.shelf) return;
    const row = this.app.shelf.rows.find((r) => r.key === rowKey);
    if (!row) return;
    this.closePopovers();
    const form = this.ensureInlineRenameForm();
    if (!form) return;
    const input = $('shelf-inline-input');
    this.editingRowKey = rowKey;
    input.value = row.label || 'Main shelf';
    input.dataset.origLabel = row.label || '';
    form.hidden = false;
    this.syncShelfRowActions();
    requestAnimationFrame(() => {
      input.focus();
      input.select();
    });
  }

  syncShelfRowActions() {
    const wrap = $('shelf-row-actions');
    if (!wrap) return;
    const is3d = !this.shelfView || this.shelfView === '3d';
    const anchors = !this.reading && is3d && this.app.shelf ? this.app.shelf.rowPlateAnchors() : [];
    if (!anchors.length) {
      this.editingRowKey = null;
      for (const el of [...wrap.children]) if (el.id !== 'shelf-inline-edit') el.remove();
      const form = $('shelf-inline-edit');
      if (form) form.hidden = true;
      wrap.hidden = true;
      return;
    }
    wrap.hidden = false;
    const existing = new Map();
    for (const el of wrap.children) if (el.classList.contains('shelf-row-ctl')) existing.set(el.dataset.rowKey, el);
    const keep = new Set();
    let activeEditAnchor = null;
    for (const a of anchors) {
      keep.add(a.key);
      if (this.editingRowKey === a.key) activeEditAnchor = a;
      let ctl = existing.get(a.key);
      if (!ctl) {
        ctl = document.createElement('div');
        ctl.className = 'shelf-row-ctl';
        ctl.dataset.rowKey = a.key;

        const ren = document.createElement('button');
        ren.type = 'button';
        ren.className = 'shelf-act-btn shelf-rename-btn';
        ren.dataset.act = 'rename';
        ren.innerHTML = ICON.mark;

        const add = document.createElement('button');
        add.type = 'button';
        add.className = 'shelf-act-btn shelf-add-btn';
        add.dataset.act = 'add';
        add.setAttribute('aria-haspopup', 'menu');
        add.setAttribute('aria-expanded', 'false');
        add.innerHTML = ICON.plus;

        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'shelf-act-btn shelf-del-btn';
        del.dataset.act = 'delete';
        del.setAttribute('aria-haspopup', 'dialog');
        del.setAttribute('aria-expanded', 'false');
        del.innerHTML = ICON.trash;

        ctl.append(ren, add, del);
        wrap.appendChild(ctl);
      }
      ctl.dataset.shelfId = a.shelfId || '';
      ctl.dataset.shelfLabel = a.label;
      ctl.dataset.bookCount = String(a.bookCount);
      const delBtn = ctl.querySelector('.shelf-del-btn');
      if (delBtn) delBtn.hidden = !a.shelfId;
      const renBtn = ctl.querySelector('.shelf-rename-btn');
      const addBtn = ctl.querySelector('.shelf-add-btn');
      if (ctl.dataset.prevLabel !== a.label) {
        ctl.dataset.prevLabel = a.label;
        renBtn && nameIt(renBtn, `Rename ${a.label}`);
        addBtn && nameIt(addBtn, `Add book to ${a.label}`);
        delBtn && nameIt(delBtn, `Delete shelf ${a.label}`);
      }
      const x = Math.round(clamp(a.x, 10, Math.max(10, window.innerWidth - 96)));
      const y = Math.round(a.y);
      ctl.style.transform = `translate(${x}px, ${y}px) translateY(-50%)`;
    }
    for (const [key, el] of existing) if (!keep.has(key)) el.remove();

    const form = $('shelf-inline-edit');
    if (form) {
      if (activeEditAnchor) {
        form.hidden = false;
        const ex = Math.round(clamp(activeEditAnchor.plateLeftX, 10, Math.max(10, window.innerWidth - 210)));
        const ey = Math.round(activeEditAnchor.y);
        form.style.transform = `translate(${ex}px, ${ey}px) translateY(-50%)`;
      } else {
        form.hidden = true;
      }
    }
  }

  /** Close whatever popover is open. True if one was. */
  closePopovers() {
    const was = !!this.popped;
    for (const k in POPS) this.shut(k);
    return was;
  }

  /** Esc: close the last thing opened. True if there was one. */
  escape() {
    if (this.closePopovers()) return true;
    if (!this.panelMode) return false;
    this.closePanel();
    return true;
  }

  // ------------------------------------------------------------------ the bar
  /** In a bookcase, the name of the shelf you are at stands in the bar. */
  setShelfName(name) {
    this.shelfName = name || '';
    this.syncName();
  }

  syncName() {
    const m = this.reading && this.app.reader.meta;
    const name = m ? m.title : this.reading ? '' : this.shelfName;
    $('bar-name').textContent = name || '';
    $('bar-name').hidden = !name;
    this.syncFinder();
    $('type-btn').hidden = !(m && m.text);
    nameIt($('now-btn'), this.reading ? 'Contents and notes' : 'All books');
    nameIt($('find-btn'), this.reading ? 'Search in this book' : 'Search your books');
  }

  setCount(n) {
    $('empty').hidden = n > 0;
    for (const id of ['details-btn', 'now-btn', 'find-btn']) $(id).disabled = n === 0;
    this.syncShelfViews && this.syncShelfViews();
    this.syncOverviewButton();
    this.syncShelfRowActions();
  }

  setTheme(theme) {
    this.body.dataset.theme = theme;
    this.syncRoom();
  }

  // ------------------------------------------------------------------ the bars over an open book
  // They fade after a few seconds of reading, at once when you turn a page or begin to write. Back they come for a tap in
  // the middle of the page, a touch at the top or bottom edge, the mouse near either, or a key. With a tool in hand, its
  // tip stays in view at the foot of the page; a tap on it brings back the tray.
  setReading(on) {
    this.body.dataset.mode = on ? 'reading' : 'shelf';
    if (!on) delete this.body.dataset.tool;
    this.closePopovers();
    $('tray').hidden = !on;
    this.syncName();
    this.syncShelfViews && this.syncShelfViews();
    this.syncOverviewButton();
    this.syncShelfRowActions();
    this.syncReaderModeUI && this.syncReaderModeUI(this.app.reader ? this.app.reader.mode : undefined);
    this.pokeChrome();
  }

  setChrome(shown) {
    if (shown) delete this.body.dataset.chrome;
    else this.body.dataset.chrome = 'hidden';
  }

  get chromeHidden() {
    return this.body.dataset.chrome === 'hidden';
  }

  /** Show the bars, and let them fade after `ms` of quiet. */
  pokeChrome(ms = 3200) {
    this.setChrome(true);
    clearTimeout(this.chromeT);
    if (this.reading) this.chromeT = setTimeout(() => this.restChrome(), ms);
  }

  /** Let the bars fade now, unless something holds them. */
  restChrome() {
    clearTimeout(this.chromeT);
    if (!this.reading) return this.setChrome(true);
    if (this.chromeHeld()) this.chromeT = setTimeout(() => this.restChrome(), 1200);
    else this.setChrome(false);
  }

  toggleChrome() {
    if (this.chromeHidden) this.pokeChrome();
    else if (!this.chromeHeld()) {
      clearTimeout(this.chromeT);
      this.setChrome(false);
    }
  }

  chromeHeld() {
    const r = this.app.reader;
    return !!(this.panelMode || this.chromeHover || this.popped || !r || !r.isOpen || r.phase !== 'reading');
  }

  /** A stroke begins: everything makes room. */
  writing() {
    this.closePopovers();
    clearTimeout(this.chromeT);
    this.setChrome(false);
  }

  updateReaderBar(s) {
    this.barState = s;
    const { left, right } = s;
    const name = (n) => (n ? this.app.reader.pageName(n) : '');
    $('rb-left').textContent = name(left ?? right);
    $('rb-right').textContent = left && right ? name(right) : '';
    $('rb-pages').querySelector('i').hidden = !(left && right);
    $('rb-bookmark').setAttribute('aria-pressed', String(s.bookmarked));
    $('rb-prev').disabled = !s.canPrev;
    $('rb-next').disabled = !s.canNext;
    $('rb-undo').disabled = !s.undo;
    // (they come as a pair: were one alone, undoing would shift the other under your finger)
    $('rb-redo').hidden = !s.undo && !s.redo;
    $('rb-redo').disabled = !s.redo;
    // (as wide as it gets in this book: the tools beside it stay where they are)
    const { meta } = this.app.reader;
    const wide = meta ? `${2 * String(meta.pages).length + 3.4}ch` : '';
    if ($('rb-pages').style.minWidth !== wide) $('rb-pages').style.minWidth = wide;
    this.syncTools(s.tool);
    if (this.popped && this.popped.id === 'goto') this.syncGoto();
  }

  /** After a jump: `page` is where you were reading, to go back to (null: you are there). */
  setFinger(page) {
    const b = $('rb-back');
    b.hidden = page == null;
    if (page == null) return;
    b.innerHTML = `${ICON.open}<span>${page}</span>`;
    nameIt(b, `Back to page ${page}, where you were reading`);
  }

  setMagnifier(on) {
    $('rb-mag').setAttribute('aria-pressed', String(on));
  }

  toggleGoto(force) {
    if (!this.pop('goto', force)) return;
    this.syncGoto();
    this.placePop();
  }

  syncGoto() {
    const s = this.barState;
    if (!s) return;
    const at = s.right || s.left || 1;
    const num = $('goto-num');
    const name = (n) => this.app.reader.pageName(n);
    $('goto-range').min = s.first;
    $('goto-range').max = s.pages;
    $('goto-range').value = at;
    if (document.activeElement === num) num.placeholder = name(at); // (a number is being typed)
    else num.value = name(at);
    fill($('goto-range'));
    $('goto-of').textContent = `/ ${name(this.app.reader.meta.rtl ? s.first : s.pages)}`;
    if (document.activeElement !== $('goto-own')) $('goto-own').value = /^\(/.test(name(at)) ? '' : name(at);
    const flags = (this.app.reader.meta && this.app.reader.meta.bookmarks) || [];
    const { from } = this.app.reader.d;
    $('goto-flags').innerHTML = flags.map((k) => `<i style="left:${((100 * (pageOf(from, s.pages, k) - s.first)) / Math.max(1, s.pages - s.first)).toFixed(2)}%"></i>`).join('');
  }

  // ------------------------------------------------------------------ a raised flag's label
  showFlagTip(flag, go) {
    const t = $('flag-tip');
    t.innerHTML = `${flag.name ? `${esc(flag.name)}<span class="n">${esc(flag.label)}</span>` : esc(flag.label)}${ICON.right}`;
    nameIt(t, `Go to page ${flag.label}`);
    this.flagTipGo = go;
    t.hidden = false;
    t.classList.remove('on');
  }

  hideFlagTip() {
    $('flag-tip').hidden = true;
    this.flagTipGo = null;
  }

  /** Beside the flag: to its right, or its left near the screen's edge. */
  placeFlagTip(box) {
    const t = $('flag-tip');
    if (t.hidden) return;
    const w = t.offsetWidth;
    const x = box.r + 10 + w < window.innerWidth - 8 ? box.r + 10 : box.l - 10 - w;
    t.style.transform = `translate(${Math.round(x)}px, ${Math.round(clamp(box.t - 4, 8, window.innerHeight - 60))}px)`;
    t.classList.add('on');
  }

  // ------------------------------------------------------------------ messages
  /** A few words at the foot of the screen; `done` (0 … 1): how far along something is. */
  toast(msg, ms = 2200, done = null) {
    const t = $('toast');
    this.taken && this.taken(false);
    t.firstElementChild.textContent = msg;
    t.style.setProperty('--p', done == null ? 0 : clamp(done, 0, 1).toFixed(3));
    t.classList.add('on');
    clearTimeout(this.toastT);
    this.toastT = setTimeout(() => t.classList.remove('on'), ms);
  }

  hideToast() {
    clearTimeout(this.toastT);
    this.taken && this.taken(false);
    $('toast').classList.remove('on');
  }

  /** A file that is ready and waits for a tap. → true once it's tapped, false if something else was said since. */
  offer(name) {
    this.toast(name, 300000);
    const t = $('toast');
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn';
    b.textContent = 'Save';
    t.append(b);
    t.classList.add('offer');
    return new Promise((done) => {
      this.taken = (yes) => {
        this.taken = null;
        b.remove();
        t.classList.remove('offer');
        done(yes);
        if (yes) this.hideToast();
      };
      b.addEventListener('click', () => this.taken && this.taken(true));
    });
  }

  /** Books were removed: a moment to take that back. */
  removed(metas, undo) {
    const t = $('toast');
    this.toast('', this.app.binMs || 9000);
    const said = t.firstElementChild;
    said.innerHTML = `<span class="bin" role="img" aria-label="Removed: ${esc(metas.length === 1 ? metas[0].title : books(metas.length))}">${ICON.trash}${metas.length > 1 ? `<b>${metas.length}</b>` : ''}</span>`;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn';
    setIcon(b, 'undo', 'Bring back');
    t.append(b);
    t.classList.add('offer');
    this.taken = (yes) => {
      this.taken = null;
      b.remove();
      t.classList.remove('offer');
      if (!yes) return;
      this.hideToast();
      undo();
    };
    b.addEventListener('click', () => this.taken && this.taken(true));
    clearTimeout(this.toastT);
    this.toastT = setTimeout(() => this.hideToast(), this.app.binMs || 9000);
  }

  nudge(which) {
    const { meta } = this.app.reader;
    this.toast((which === 'end') !== !!(meta && meta.rtl) ? 'The end' : 'Front cover', 1400);
  }
}

for (const part of [ShelfUI, RoomUI, InkUI, PanelUI, BookUI, TypeUI, CatalogueUI, PWAUI, ReaderUI]) {
  const props = Object.getOwnPropertyDescriptors(part.prototype);
  delete props.constructor;
  Object.defineProperties(UI.prototype, props);
}
