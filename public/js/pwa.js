// Progressive Web App install prompt & Grid/List shelf view modes.
import { ICON, nameIt } from './icons.js';
import { readTo } from './leaves.js';
import { filesFromDrop } from './library.js';
import * as store from './store.js';
import { $, choose, esc } from './ui-common.js';

const VIEW_KEY = 'folio.view';
const VIEWS = ['3d', 'grid', 'list'];

const isStandalone = () => matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
const isIOS = () => {
  const ua = navigator.userAgent || '';
  return (/iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) && !window.MSStream;
};
const progressOf = (m) => (m.pages ? Math.min(100, Math.round((100 * readTo(m)) / m.pages)) : 0);

export class PWAUI {
  initPWA() {
    this.deferredPrompt = null;
    this.coverUrls = new Map();
    this.renderToken = 0;
    const saved = this.loadView();
    this.shelfView = VIEWS.includes(saved) ? saved : '3d';
    document.body.dataset.view = this.shelfView;

    const btn = $('install-btn');
    const iosPop = $('ios-install-pop');
    const iosClose = $('ios-install-close');
    if (iosClose) iosClose.addEventListener('click', () => (iosPop.hidden = true));

    const refreshInstall = () => {
      const show = !isStandalone() && (!!this.deferredPrompt || isIOS());
      if (btn) btn.hidden = !show;
      const row = $('st-install-row');
      if (row) row.hidden = !show;
    };
    this.refreshInstall = refreshInstall;

    this.triggerInstall = async () => {
      if (isStandalone()) return;
      if (this.deferredPrompt) {
        const prompt = this.deferredPrompt;
        this.deferredPrompt = null;
        refreshInstall();
        try {
          await prompt.prompt();
          await prompt.userChoice;
        } catch {
          /* dismissed */
        }
        return;
      }
      if (isIOS() && iosPop) {
        iosPop.hidden = !iosPop.hidden;
      }
    };

    if (btn) {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.closePopovers();
        this.triggerInstall();
      });
    }

    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      this.deferredPrompt = e;
      refreshInstall();
    });
    window.addEventListener('appinstalled', () => {
      this.deferredPrompt = null;
      if (iosPop) iosPop.hidden = true;
      refreshInstall();
      this.toast('Vellum installed', 2600);
    });
    matchMedia('(display-mode: standalone)').addEventListener?.('change', refreshInstall);
    refreshInstall();

    // Shelf View segmented control (3D / Grid / List) in arrange popover
    const viewBar = $('ap-view');
    if (viewBar) {
      viewBar.addEventListener('click', (e) => {
        const b = e.target.closest('[data-view]');
        if (!b) return;
        this.setShelfView(b.dataset.view);
      });
      choose(viewBar, 'view', this.shelfView, 'aria-pressed');
    }

    // Delegated clicks & cross-shelf drag-and-drop inside Grid / List shelf overlay
    const layer = $('shelf-view-layer');
    if (layer) {
      let draggingId = null;
      const clearTargets = () => {
        for (const el of layer.querySelectorAll('.is-drop-target')) el.classList.remove('is-drop-target');
      };
      layer.addEventListener('click', (e) => {
        const moveBtn = e.target.closest('[data-move-book]');
        if (moveBtn) {
          e.stopPropagation();
          e.preventDefault();
          const entry = this.app.shelf && this.app.shelf.all.get(moveBtn.dataset.moveBook);
          if (entry && entry.meta) this.openMoveShelfPop(moveBtn, entry.meta);
          return;
        }
        const remBtn = e.target.closest('[data-remove-book]');
        if (remBtn) {
          e.stopPropagation();
          e.preventDefault();
          const entry = this.app.shelf && this.app.shelf.all.get(remBtn.dataset.removeBook);
          if (entry && entry.meta) this.openDeleteBookPop(remBtn, entry.meta);
          return;
        }
        const delBtn = e.target.closest('[data-del-shelf]');
        if (delBtn) {
          e.stopPropagation();
          this.openDeleteShelfPop(delBtn, delBtn.dataset.delShelf, delBtn.dataset.shelfLabel || 'Shelf', Number(delBtn.dataset.bookCount || 0));
          return;
        }
        const renBtn = e.target.closest('.sv-name-btn');
        if (renBtn) {
          e.stopPropagation();
          this.startGridListRename(renBtn);
          return;
        }
        const mkShelf = e.target.closest('.sv-new-shelf');
        if (mkShelf) {
          e.stopPropagation();
          this.openNewShelfPop(mkShelf);
          return;
        }
        const addBtn = e.target.closest('[data-add-shelf]');
        if (addBtn) {
          e.stopPropagation();
          this.openShelfAddPop(addBtn, addBtn.dataset.addShelf || null, addBtn.dataset.shelfLabel || 'Shelf');
          return;
        }
        const card = e.target.closest('[data-open-book]');
        if (!card) return;
        this.closePopovers();
        this.app.openBookById(card.dataset.openBook);
      });
      layer.addEventListener('dragstart', (e) => {
        const item = e.target.closest('[data-book-id]');
        if (!item) return;
        draggingId = item.dataset.bookId;
        item.classList.add('is-dragging');
        if (e.dataTransfer) {
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/vellum-book', draggingId);
        }
      });
      layer.addEventListener('dragend', () => {
        draggingId = null;
        for (const el of layer.querySelectorAll('.is-dragging')) el.classList.remove('is-dragging');
        clearTargets();
      });
      layer.addEventListener('dragover', (e) => {
        const section = e.target.closest('.sv-shelf[data-shelf-id]');
        if (!section) return;
        const types = [...(e.dataTransfer?.types || [])];
        const isBook = !!draggingId || types.includes('text/vellum-book');
        const isFiles = types.includes('Files');
        if (!isBook && !isFiles) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = isBook ? 'move' : 'copy';
        clearTargets();
        section.classList.add('is-drop-target');
      });
      layer.addEventListener('dragleave', (e) => {
        const section = e.target.closest('.sv-shelf[data-shelf-id]');
        if (section && !section.contains(e.relatedTarget)) section.classList.remove('is-drop-target');
      });
      layer.addEventListener('drop', async (e) => {
        const section = e.target.closest('.sv-shelf[data-shelf-id]');
        clearTargets();
        if (!section) return;
        const targetShelfId = section.dataset.shelfId || null;
        const targetLabel = section.dataset.shelfLabel || 'Shelf';
        const bookId = (e.dataTransfer && e.dataTransfer.getData('text/vellum-book')) || draggingId;
        if (bookId) {
          e.preventDefault();
          e.stopPropagation();
          draggingId = null;
          const entry = this.app.shelf && this.app.shelf.all.get(bookId);
          if (entry && entry.meta && (entry.meta.shelf || null) !== targetShelfId) {
            await this.app.setBookShelf(entry.meta, targetShelfId);
            this.toast(targetShelfId ? `Moved to ${targetLabel}` : 'Removed from shelf', 1800);
            this.syncShelfViews();
          }
          return;
        }
        const types = [...(e.dataTransfer?.types || [])];
        if (!types.includes('Files')) return;
        e.preventDefault();
        e.stopPropagation();
        const files = [...(e.dataTransfer?.files || [])];
        const items = e.dataTransfer?.items;
        const walk = items && items.length && items[0].webkitGetAsEntry ? filesFromDrop(items) : null;
        if (walk)
          walk
            .then(({ pairs, hasFolder }) => {
              if (!hasFolder) return files.length && this.app.addFiles(files, targetShelfId);
              const paths = new Map(pairs);
              return this.app.addFolder(
                pairs.map((p) => p[0]),
                (f) => paths.get(f),
                targetShelfId,
              );
            })
            .catch(() => files.length && this.app.addFiles(files, targetShelfId));
        else if (files.length) this.app.addFiles(files, targetShelfId);
      });
    }
    this.syncShelfViews();
  }

  loadView() {
    try {
      return localStorage.getItem(VIEW_KEY) || '3d';
    } catch {
      return '3d';
    }
  }

  setShelfView(mode) {
    if (!VIEWS.includes(mode)) return;
    this.shelfView = mode;
    document.body.dataset.view = mode;
    try {
      localStorage.setItem(VIEW_KEY, mode);
    } catch {
      /* ignore */
    }
    const viewBar = $('ap-view');
    if (viewBar) choose(viewBar, 'view', mode, 'aria-pressed');
    this.syncShelfViews();
    this.syncOverviewButton && this.syncOverviewButton();
    this.syncShelfRowActions && this.syncShelfRowActions();
    this.app.invalidate();
  }

  syncShelfViews() {
    const layer = $('shelf-view-layer');
    if (!layer) return;
    const mode = this.shelfView || '3d';
    const show = !this.reading && mode !== '3d';
    layer.hidden = !show;
    document.body.dataset.view = mode;
    const viewBar = $('ap-view');
    if (viewBar) choose(viewBar, 'view', mode, 'aria-pressed');
    if (!show) return;

    const rows = (this.app.shelf && this.app.shelf.rows) || [];
    const token = ++this.renderToken;
    const isGrid = mode === 'grid';

    const sections = rows.map((row) => {
      const label = row.label || 'Main shelf';
      const shelfAttr = row.shelfId ? esc(row.shelfId) : '';
      const count = row.entries.length;
      const head = `<div class="sv-head">
        <button type="button" class="sv-name-btn" data-rename-shelf="${shelfAttr}" data-row-key="${esc(row.key)}" data-shelf-label="${esc(label)}" title="Rename shelf" aria-label="Rename ${esc(label)}"><h2>${esc(label)}</h2><span class="sv-edit-ic" aria-hidden="true">${ICON.mark}</span></button>
        <span class="n">${count}</span>
        <div class="sv-head-acts">
          <button type="button" class="ib sv-add" data-add-shelf="${shelfAttr}" data-shelf-label="${esc(label)}" aria-haspopup="menu" aria-expanded="false" aria-label="Add book to ${esc(label)}" title="Add book to ${esc(label)}">${ICON.plus}</button>
          ${row.shelfId ? `<button type="button" class="ib sv-del" data-del-shelf="${shelfAttr}" data-shelf-label="${esc(label)}" data-book-count="${count}" aria-haspopup="dialog" aria-expanded="false" aria-label="Delete shelf ${esc(label)}" title="Delete shelf ${esc(label)}">${ICON.trash}</button>` : ''}
        </div>
      </div>`;
      const sAttrs = `class="sv-shelf" data-shelf-id="${shelfAttr}" data-shelf-label="${esc(label)}"`;
      if (!count) {
        return `<section ${sAttrs}>${head}<p class="sv-empty">No books on this shelf yet. Drop files here or tap +.</p></section>`;
      }
      const canMove = (this.app.shelves || []).length > 0;
      if (isGrid) {
        const cards = row.entries
          .map(({ meta }) => {
            const p = progressOf(meta);
            const bg = (meta.look && meta.look.cloth) || '#5a4d3f';
            const fg = (meta.look && meta.look.ink) || '#f4efe6';
            return `<div class="sv-card-wrap" draggable="true" data-book-id="${esc(meta.id)}">
              <button type="button" class="sv-card" data-open-book="${esc(meta.id)}">
                <div class="sv-cover" data-cover-id="${esc(meta.id)}" style="--cloth:${esc(bg)};--ink:${esc(fg)}">
                  <div class="sv-fallback"><b>${esc(meta.title)}</b>${meta.author ? `<small>${esc(meta.author)}</small>` : ''}</div>
                </div>
                <div class="sv-meta"><b>${esc(meta.title)}</b>${meta.author ? `<small>${esc(meta.author)}</small>` : ''}</div>
                ${p ? `<div class="sv-bar"><i style="width:${p}%"></i></div>` : ''}
              </button>
              <div class="sv-card-acts">
                ${canMove ? `<button type="button" class="ib sv-move" data-move-book="${esc(meta.id)}" aria-haspopup="menu" aria-expanded="false" aria-label="Move ${esc(meta.title)} to shelf" title="Move to shelf">${ICON.moveShelf}</button>` : ''}
                <button type="button" class="ib sv-del-book" data-remove-book="${esc(meta.id)}" aria-haspopup="dialog" aria-expanded="false" aria-label="Remove ${esc(meta.title)}" title="Remove book">${ICON.trash}</button>
              </div>
            </div>`;
          })
          .join('');
        return `<section ${sAttrs}>${head}<div class="sv-grid">${cards}</div></section>`;
      }
      const items = row.entries
        .map(({ meta }) => {
          const p = progressOf(meta);
          const bg = (meta.look && meta.look.cloth) || '#5a4d3f';
          const fg = (meta.look && meta.look.ink) || '#f4efe6';
          return `<div class="sv-row-wrap" draggable="true" data-book-id="${esc(meta.id)}">
            <button type="button" class="sv-row" data-open-book="${esc(meta.id)}">
              <div class="sv-thumb" data-cover-id="${esc(meta.id)}" style="--cloth:${esc(bg)};--ink:${esc(fg)}"><span></span></div>
              <div class="sv-meta"><b>${esc(meta.title)}</b>${meta.author ? `<small>${esc(meta.author)}</small>` : ''}</div>
              ${p ? `<span class="sv-pct">${p}%</span>` : ''}
              <span class="sv-chev" aria-hidden="true">${ICON.right}</span>
            </button>
            ${canMove ? `<button type="button" class="ib sv-move sv-move-row" data-move-book="${esc(meta.id)}" aria-haspopup="menu" aria-expanded="false" aria-label="Move ${esc(meta.title)} to shelf" title="Move to shelf">${ICON.moveShelf}</button>` : ''}
            <button type="button" class="ib sv-del-book sv-del-book-row" data-remove-book="${esc(meta.id)}" aria-haspopup="dialog" aria-expanded="false" aria-label="Remove ${esc(meta.title)}" title="Remove book">${ICON.trash}</button>
          </div>`;
        })
        .join('');
      return `<section ${sAttrs}>${head}<div class="sv-list">${items}</div></section>`;
    });

    const toolbar = `<div class="sv-toolbar"><button type="button" class="btn sv-new-shelf" aria-haspopup="dialog" aria-expanded="false">+ New Shelf</button></div>`;
    layer.innerHTML = `<div class="sv-inner">${toolbar}${sections.join('')}</div>`;
    layer.setAttribute('aria-label', isGrid ? 'Bookshelf grid view' : 'Bookshelf list view');

    // Hydrate cover thumbnails asynchronously from IndexedDB cache
    const slots = [...layer.querySelectorAll('[data-cover-id]')];
    for (const slot of slots) {
      const id = slot.dataset.coverId;
      const entry = this.app.shelf && this.app.shelf.all.get(id);
      const mode = entry && entry.meta && entry.meta.look && entry.meta.look.coverMode;
      if (mode !== 'image' && mode !== 'own') continue;
      this.loadCoverThumb(id, mode).then((url) => {
        if (!url || token !== this.renderToken || !slot.isConnected) return;
        const img = document.createElement('img');
        img.src = url;
        img.alt = '';
        img.loading = 'lazy';
        slot.appendChild(img);
        slot.classList.add('has-img');
      });
    }
  }

  startGridListRename(btn) {
    if (!btn || !btn.isConnected) return;
    const shelfId = btn.dataset.renameShelf || null;
    const orig = btn.dataset.shelfLabel || '';
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'sv-rename-input';
    input.maxLength = 40;
    input.value = orig;
    input.autocomplete = 'off';
    input.setAttribute('aria-label', 'Rename shelf');
    input.setAttribute('enterkeyhint', 'done');
    btn.replaceWith(input);
    input.focus();
    input.select();

    let done = false;
    const commit = async (save) => {
      if (done) return;
      done = true;
      const val = input.value.trim();
      if (save && val && val !== orig) {
        if (shelfId) this.app.renameShelf(shelfId, val);
        else await this.app.nameMainShelf(val);
        this.syncArrangePop && this.syncArrangePop();
      }
      this.syncShelfViews();
    };
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') {
        e.preventDefault();
        commit(true);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        commit(false);
      }
    });
    input.addEventListener('blur', () => commit(true));
  }

  async loadCoverThumb(id, mode) {
    const key = `${id}:${mode}`;
    if (this.coverUrls.has(key)) return this.coverUrls.get(key);
    try {
      const blob = await (mode === 'own' ? store.getOwnCover(id) : store.getCover(id));
      if (!blob) return null;
      const url = URL.createObjectURL(blob);
      this.coverUrls.set(key, url);
      return url;
    } catch {
      return null;
    }
  }
}

export function syncInstallButton(ui) {
  if (ui && ui.refreshInstall) ui.refreshInstall();
}
