// The shelf: books standing on a plank, spines to camera, the selected one turned face-out and pulled forward.
//
// What stands where comes from arrange.js: one row (optionally in sections, each named by a brass label on
// the plank's edge) or a bookcase of rows, one per shelf, stacked — swipe up and down between them. Books keep
// their 3D models when the arrangement changes and glide to their new places. A book can be lifted (press and
// hold) and carried along its row to a new place.

import * as THREE from 'three';
import { ageBookMaterials, BookModel, bookDims, makeBookMaterials, restyleBookMaterials, SHELF_SCALE } from './book3d.js';
import { makeSkin, setBindingArt } from './binding.js';
import { GATES } from './roomlight.js';
import { PAGE_EDGE } from './bookmats.js';
import { seedOf } from './years.js';
import { coverPicture, printedTexture } from './textures.js';
import { coverArt, spineArt } from './stamping.js';
import { makeLabel, makePlank, labelText, PLANK_T } from './shelfdeco.js';
import { fromOf, leavesOf } from './leaves.js';
import { flagsOf, shelfFlagMesh, flagScreenBox, pickBox } from './markers.js';

import { clamp, smoothDamp, smoothstep } from './anim.js';
import * as store from './store.js';

export const SHELF_Z = -36; // spine plane
export const FACE_PULL = 5; // face-out book comes forward this much
const SPINE_GAP = 0.36;
const FACE_GAP = 0.7;
const SECTION_GAP = 2.6; // between sections of a row
const S = SHELF_SCALE;
export const BASE_Y = -9.35; // the plank's top: books stand on it
export const ROW_SPACING = 24.5; // shelf to shelf in the bookcase
const FRONT_Z = SHELF_Z + FACE_PULL + 0.55; // the plank's front edge, just in front of a face-out cover
const BACK_Z = SHELF_Z - 14.2;
const LABEL_H = 0.92;

// Only the books near where a row stands are built (their model, materials and spine): BUILD_NEAR either side,
// nearest first, a few a frame; built ones further than BUILD_FAR are let go. Every title keeps a cheap entry (its
// size and its place on the shelf), so a library of hundreds costs what fifty do.
const BUILD_NEAR = 14;
const BUILD_FAR = 22;
const BUILD_PER_FRAME = 2;

const BLACK = new THREE.Color(0);

function newRow(src = {}) {
  return { key: 'all', label: '', shelfId: null, isMain: false, entries: [], sections: null, editableSections: false, p: 0, pTarget: 0, pWas: 0, pv: { v: 0 }, selected: -1, gliding: false, wheelTimer: 0, deco: null, ...src };
}

export class Shelf {
  constructor(app) {
    this.app = app;
    this.group = new THREE.Group();
    this.group.name = 'shelf';
    app.scene.add(this.group);
    this.all = new Map(); // book id → entry, kept across arrangements
    this.rows = [newRow()];
    this.mode = 'row';
    this.r = 0; // the current row (bookcase)
    this.rowPos = 0; // where the bookcase stands (rows), eased
    this.rowV = { v: 0 };
    this.pWas = this.rowWas = 0; // where shelf and bookcase stood a frame ago
    this.rowDragging = false;
    this.dragging = false;
    this.gliding = false;
    this.hoverRow = -1;
    this.dragRow = -1;
    this.wheelRow = -1;
    this.wheelTimer = 0;
    this.lastStep = 0;
    this.openGap = 0; // 0..1 how far the neighbours are pushed apart for an open book
    this.openGapWidth = 0; // world units each side
    this.hiddenEntry = null;
    this.onSelect = null;
    this.onRowChange = null;
    this.ghosts = [];
    this.raycaster = new THREE.Raycaster();
    this.plankStyle = 'none';
    this.rowSpacing = ROW_SPACING;
    this.dark = false;
    this.lift = null;
    this.dropRow = -1;
  }

  // the current row's state, under the names the rest of the app has always used
  get row() {
    return this.rows[this.r] || this.rows[0];
  }
  get entries() {
    return this.row.entries;
  }
  get p() {
    return this.row.p;
  }
  set p(v) {
    this.row.p = v;
  }
  get pTarget() {
    return this.row.pTarget;
  }
  set pTarget(v) {
    this.row.pTarget = v;
  }
  get pv() {
    return this.row.pv;
  }
  get selected() {
    return this.row.selected;
  }
  set selected(v) {
    this.row.selected = v;
  }

  // ------------------------------------------------------------------ arranging
  /** Back-compat: one plain row of books. */
  setBooks(metas, selectId) {
    this.setLayout({ mode: 'row', rows: [{ key: 'all', label: '', metas, sections: null }] }, selectId);
  }

  /**
   * Stand the books as `layout` says (see arrange.layout). Books already on the shelf keep their models and,
   * with `animate`, glide from where they stood. `selectId`: the book to bring face-out.
   */
  setLayout(layout, selectId = null, { animate = false } = {}) {
    const before = new Map();
    if (animate) for (const [id, e] of this.all) if (e.slot.visible) before.set(id, e.slot.position.clone());
    const prevRows = new Map(this.rows.map((r) => [r.key, r]));
    const prevKey = this.row.key;
    const prevSel = this.entries[this.selected];
    const keep = new Set();
    const rows = layout.rows.map((lr) => {
      const entries = lr.metas.map((meta) => {
        let e = this.all.get(meta.id);
        // a new page count, shape or paper thickness (or edges going gilt) means a new model
        const pr = this.app.paperFor(meta);
        if (e && (e.d.pages !== meta.pages || e.rtl !== !!meta.rtl || e.d.from !== fromOf(meta) || e.d.aspect !== bookDims(meta.pages, meta.aspect).aspect || Math.abs(e.d.calRel - pr.calRel) > 1e-6 || e.paperEdge !== pr.edge)) {
          this.disposeEntry(e);
          e = null;
        }
        if (!e) {
          e = this.buildEntry(meta);
          this.all.set(meta.id, e);
        }
        e.meta = meta;
        keep.add(meta.id);
        this.syncMarkers(e);
        this.syncPaper(e, pr);
        return e;
      });
      const old = prevRows.get(lr.key);
      const row = newRow({
        key: lr.key,
        label: lr.label || '',
        shelfId: lr.shelfId ?? null,
        isMain: !!lr.isMain,
        entries,
        sections: lr.sections ? lr.sections.map((x) => ({ ...x })) : null,
        editableSections: !!lr.editableSections,
      });
      // each shelf keeps its place; otherwise the selected book (or the start)
      let idx = old ? clamp(Math.round(old.pTarget), 0, Math.max(0, entries.length - 1)) : 0;
      const want = selectId || (prevSel && prevSel.meta.id);
      const wi = want ? entries.findIndex((x) => x.meta.id === want) : -1;
      if (wi >= 0 && (!old || selectId || prevKey === lr.key)) idx = wi;
      row.p = row.pTarget = idx;
      return row;
    });
    for (const [id, e] of this.all)
      if (!keep.has(id) && e !== this.hiddenEntry) {
        this.disposeEntry(e);
        this.all.delete(id);
      }
    for (const r of this.rows) {
      clearTimeout(r.wheelTimer);
      this.disposeDeco(r);
    }
    this.rows = rows.length ? rows : [newRow()];
    this.mode = layout.mode;
    // the current row: the one holding the book asked for, else the same shelf as before, else the first
    let r = selectId ? this.rows.findIndex((x) => x.entries.some((e) => e.meta.id === selectId)) : -1;
    if (r < 0) r = this.rows.findIndex((x) => x.key === prevKey);
    if (r < 0) r = 0;
    this.r = r;
    this.rowPos = r;
    this.rowV.v = 0;
    this.lift = null;
    this.dragRow = -1;
    this.wheelRow = -1;
    this.dragging = false;
    // books not in the current row stand as spines from the start
    this.rows.forEach((row, ri) =>
      row.entries.forEach((e, i) => {
        e.row = ri;
        e.yaw = ri === r && i === Math.round(row.p) ? 0 : Math.PI / 2;
        e.yawV.v = 0;
        if (!animate) e.off = null;
      }),
    );
    this.clearGhosts();
    this.buildGhosts();
    for (const row of this.rows) this.buildDeco(row);
    this.update(0, true);
    if (animate)
      for (const [id, old] of before) {
        const e = this.all.get(id);
        if (!e || !e.slot.visible) continue;
        const off = old.sub(e.slot.position);
        if (off.lengthSq() > 1e-4) e.off = off;
      }
    this.onRowChange && this.onRowChange(this.row);
    const sel = this.entries[this.selected];
    if (sel) this.onSelect && this.onSelect(sel, this.selected);
  }

  /** A title on the shelf: its size and place; the book itself is built when it comes near (buildModel). */
  buildEntry(meta) {
    const pr = this.app.paperFor(meta);
    const d = bookDims(meta.pages, meta.aspect, pr.calRel, fromOf(meta));
    const slot = new THREE.Group();
    slot.scale.setScalar(S);
    this.group.add(slot);
    return { meta, d, rtl: !!meta.rtl, look: meta.look, tex: null, mats: null, model: null, slot, yaw: Math.PI / 2, yawV: { v: 0 }, coverState: 'none', x: 0, z: SHELF_Z, row: 0, off: null, marks: null, paperEdge: pr.edge };
  }

  /** Build a title's book: its spine art, materials and model (the cover shows plain binding until its art exists). */
  buildModel(e) {
    if (e.model) return;
    const app = this.app;
    const pr = app.paperFor(e.meta);
    e.tex = { spine: spineArt(e.meta, e.look, e.d.arc, e.d.Hc, e.d.T + 0.35, app.maxAniso) };
    e.mats = makeBookMaterials(e.look, e.tex, app.shared, e.d, pr);
    e.model = new BookModel(e.d, e.meta.rtl ? { ...e.mats, cover: e.mats.back, back: e.mats.cover } : e.mats);
    e.model.group.position.copy(e.d.center).multiplyScalar(-1);
    e.slot.add(e.model.group);
    for (const m of e.model.pickables()) m.userData.entry = e;
    e.marks = null;
    this.syncPaper(e, pr);
    this.syncMarkers(e);
    app.invalidate();
  }

  /** Let a far book go: back to a cheap entry. */
  dropModel(e) {
    if (!e.model) return;
    this.clearMarkers(e);
    e.slot.remove(e.model.group);
    e.model.dispose();
    for (const k of ['cover', 'back', 'cloth', 'endpaper', 'spine', 'headband', 'edge']) e.mats[k].dispose(); // (the headband's texture is shared, cached by colour)
    e.tex.spine.dispose();
    if (e.coverTex) e.coverTex.dispose();
    e.coverTex = null;
    e.coverState = 'none';
    e.model = e.mats = e.tex = null;
  }

  /** Build the books near where each visible row stands, nearest first; let the far ones go. Returns whether any changed. */
  manageBuilt() {
    const keep = new Set([this.app.reader.entry, this.hiddenEntry, this.lift && this.lift.entry].filter(Boolean));
    const want = [];
    const overview = (this.app.overviewZoom || 0) > 0.2;
    const perFrame = overview ? 6 : BUILD_PER_FRAME;
    for (let ri = 0; ri < this.rows.length; ri++) {
      const row = this.rows[ri];
      const near = overview ? BUILD_NEAR + 4 : Math.abs(ri - this.r) <= 1 ? (ri === this.r ? BUILD_NEAR : BUILD_NEAR / 2) : -1;
      row.entries.forEach((e, i) => {
        const dist = Math.abs(i - row.p) + (ri === this.r ? 0 : overview ? 2 : 4);
        if (keep.has(e) || dist <= near) {
          if (!e.model) want.push({ e, dist: keep.has(e) ? -1 : dist });
        } else if (e.model && (near < 0 || dist > BUILD_FAR)) this.dropModel(e);
      });
    }
    want.sort((a, b) => a.dist - b.dist);
    for (const w of want.slice(0, perFrame)) this.buildModel(w.e);
    return want.length > 0;
  }

  buildGhosts() {
    // Subtle blank hardcover volumes for empty shelves so every visible tier reads as a real bookcase.
    const targets = this.mode === 'case' ? this.rows.map((row, ri) => (row.entries.length === 0 ? ri : -1)).filter((ri) => ri >= 0) : !this.all.size ? [0] : [];
    if (!targets.length) return;
    const tones = [0xdcd9d1, 0xd5d1c8, 0xe0ddd5, 0xd2cec4];
    for (const ri of targets) {
      const rowGhosts = [];
      for (let i = 0; i < 9; i++) {
        const seed = i + ri * 3;
        const d = bookDims(160 + ((seed * 97) % 300), 0.66 + (seed % 3) * 0.03);
        const mat = makeSkin({ color: tones[seed % tones.length], rough: 0.9 });
        const mats = { cover: mat, back: mat, cloth: mat, endpaper: mat, spine: mat, edge: mat };
        const model = new BookModel(d, mats);
        const slot = new THREE.Group();
        slot.scale.setScalar(S);
        model.group.position.copy(d.center).multiplyScalar(-1);
        slot.add(model.group);
        slot.rotation.y = Math.PI / 2;
        this.group.add(slot);
        const g = { slot, model, d, mat, row: ri, x: 0 };
        rowGhosts.push(g);
        this.ghosts.push(g);
      }
      const widths = rowGhosts.map((g) => g.d.T * S + SPINE_GAP);
      const total = widths.reduce((a, b) => a + b, 0);
      let x = -total / 2;
      rowGhosts.forEach((g, i) => {
        g.x = x + widths[i] / 2;
        g.slot.position.set(g.x, (this.rowPos - ri) * this.rowSpacing + BASE_Y + (g.d.Hc * S) / 2, SHELF_Z - (g.d.closedW * S) / 2);
        x += widths[i];
      });
    }
  }

  clearGhosts() {
    for (const g of this.ghosts) {
      this.group.remove(g.slot);
      g.model.dispose();
      g.mat.dispose();
    }
    this.ghosts = [];
  }

  disposeEntry(e) {
    this.dropModel(e);
    this.group.remove(e.slot);
  }

  /** How far down the screen the tallest (or raised) book on the shelf reaches up (px): the room there is above it. */
  headroom(useClose = false) {
    const tall = this.entries.reduce((h, e) => Math.max(h, e.d.Hc), 0) || 23.3;
    const { cameraBase, camera, height, movingBook, overviewZoom, dClose, yClose } = this.app;
    const camY = useClose && yClose != null ? yClose : cameraBase.y;
    const camZ = useClose && dClose != null ? SHELF_Z + dClose : cameraBase.z;
    const lifted = !useClose && (overviewZoom || 0) > 0.3 && movingBook && this.entries.some((e) => e.meta.id === movingBook);
    const topY = BASE_Y + tall * S + (lifted ? 1.05 : 0.35);
    const z = camZ - (SHELF_Z + FACE_PULL + (lifted ? 3.2 : 0));
    return height / 2 - ((topY - camY) / (z * Math.tan((camera.fov * Math.PI) / 360))) * (height / 2);
  }

  /** A book's pages lie on other leaves now (leaves.js); it looks the same shut, but its flags may have moved by one. */
  relaid(meta) {
    const e = this.all.get(meta.id);
    if (!e) return;
    e.d.from = fromOf(meta);
    e.d.leaves = leavesOf(e.d.pages, e.d.from);
    if (e !== this.hiddenEntry) this.syncMarkers(e);
  }

  /** Re-render the generated textures of one book (after title/look edits). */
  refreshEntry(meta) {
    const e = this.all.get(meta.id);
    if (!e) return;
    e.meta = meta;
    e.look = meta.look;
    if (!e.model) return; // (built with the new look when it comes near)
    e.tex.spine.dispose();
    e.tex.spine = spineArt(meta, meta.look, e.d.arc, e.d.Hc, e.d.T + 0.35, this.app.maxAniso);
    setBindingArt(e.mats.spine, e.tex.spine);
    restyleBookMaterials(e.mats, meta.look, true);
    this.releaseCover(e);
    this.ensureCover(e);
    this.syncMarkers(e);
  }

  /** What a book's paper, age and wear show of themselves on the shelf: its page block's colours, its binding's state. */
  syncPaper(e, pr = this.app.paperFor(e.meta)) {
    if (!e.mats) return;
    if (pr.edge !== 'gilt') e.mats.edge.color.copy(PAGE_EDGE).multiply(pr.edgeColor).multiplyScalar(1 / 0.74);
    const seed = seedOf(e.meta);
    if (pr.wear > 0 || pr.settings.age > 0) this.app.shared.paper.years.scuff();
    ageBookMaterials(e.mats, pr, seed, e.d);
    e.model.setHurt({ wear: pr.wear, seed });
    this.app.invalidate();
  }

  // ------------------------------------------------------------------ flags
  /** A book's flags (the spreads you bookmarked, sticking out of the top). Rebuilt only when they change. */
  syncMarkers(e) {
    if (!e.model) return; // (its flags come with it, when it's built)
    const flags = flagsOf(e.meta);
    const sig = `${e.liftedFlag || ''}|${flags.map((f) => f.key + f.u.toFixed(3)).join(',')}`;
    if (e.marks && e.marks.sig === sig) return;
    this.clearMarkers(e);
    const marks = { sig, flags, flagMesh: null, items: [] };
    const fm = shelfFlagMesh(e.d, flags, e.liftedFlag || null);
    if (fm) {
      marks.flagMesh = fm.mesh;
      marks.items = fm.items;
      e.model.group.add(fm.mesh);
    }
    e.marks = marks;
    this.app.invalidate();
  }

  clearMarkers(e) {
    const k = e.marks;
    if (!k) return;
    if (k.flagMesh && e.model) {
      e.model.group.remove(k.flagMesh);
      k.flagMesh.geometry.dispose();
    }
    e.marks = null;
  }

  /** Raise one flag of a book (a first tap on it), or lower it (key null). */
  liftFlag(e, key) {
    if (!e || (e.liftedFlag || null) === key) return;
    e.liftedFlag = key;
    this.syncMarkers(e);
  }

  /** The flags of the face-out book on screen: [{ flag, box }]. */
  flagBoxes(e = this.entries[this.selected]) {
    if (!e || !e.model || !e.marks || !e.marks.items.length || !e.slot.visible || Math.abs(e.yaw) > 0.15) return [];
    const app = this.app;
    e.model.group.updateWorldMatrix(true, false);
    const mw = new THREE.Matrix4();
    // only what shows above the boards: a tap on the cover is a tap on the book
    const above = (e.d.Hc - e.d.Hp) / 2 + 0.05;
    return e.marks.items.map((it) => ({ flag: it.flag, box: flagScreenBox(mw.multiplyMatrices(e.model.group.matrixWorld, it.matrix), app.camera, app.width, app.height, above) }));
  }

  /** A flag of the face-out book under a tap: { entry, flag } or null. */
  pickFlag(x, y) {
    const e = this.entries[this.selected];
    if (!e || this.lift || this.dragging) return null;
    const hit = pickBox(this.flagBoxes(e), x, y, this.app.isTouch ? 10 : 4);
    return hit ? { entry: e, flag: hit.flag } : null;
  }

  // ------------------------------------------------------------------ the furniture
  /** Plank style ('none' | 'painted' | 'oak' | 'glass') and theme (the painted plank follows it). */
  setPlank(style, dark) {
    if (style === this.plankStyle && dark === this.dark) return;
    this.plankStyle = style;
    this.dark = dark;
    for (const r of this.rows) {
      this.disposeDeco(r);
      this.buildDeco(r);
    }
    this.update(0, true);
  }

  buildDeco(row) {
    const deco = { plank: makePlank(this.plankStyle, this.dark, BACK_Z, FRONT_Z, this.app), ends: [], labels: [] };
    if (deco.plank) this.group.add(deco.plank);
    // (no bookends: they cut through the first and last book when it opened)
    // section labels (a row in sections, or the named sections of one of your shelves) and the shelf's name
    // plate (the bookcase). They are fixed to a plank's edge: with no plank there are none (the shelves are still
    // in Arrange's list), and the books on no shelf of yours never get a plate.
    const labelled = this.plankStyle !== 'none';
    if (labelled && row.sections && (row.sections.length > 1 || row.editableSections)) {
      row.sections.forEach((s, i) => {
        if (!s.label) return; // a shelf's books outside any section stand first, unlabelled
        const m = makeLabel(labelText(s.label), LABEL_H);
        m.userData.tab = { section: i };
        this.group.add(m);
        deco.labels.push(m);
      });
    }
    if (this.mode === 'case' && row.label) {
      const m = makeLabel(labelText(row.label) || 'Shelf', LABEL_H * 1.15, { strong: true });
      m.userData.plate = { row };
      this.group.add(m);
      deco.plate = m;
    }
    row.deco = deco;
  }

  disposeDeco(row) {
    const d = row.deco;
    if (!d) return;
    if (d.plank) {
      this.group.remove(d.plank);
      d.plank.traverse((o) => o.geometry && o.geometry.dispose());
      for (const m of d.plank.userData.mats) m.dispose();
    }
    for (const b of d.ends) this.group.remove(b);
    for (const l of d.labels) {
      this.group.remove(l);
      l.userData.dispose();
    }
    if (d.plate) {
      this.group.remove(d.plate);
      d.plate.userData.dispose();
    }
    row.deco = null;
  }

  // ------------------------------------------------------------------ covers (lazy)
  ensureCover(e) {
    if (e.coverState !== 'none') return;
    this.buildModel(e);
    e.coverState = 'loading';
    const finish = (tex) => {
      if (e.coverState !== 'loading' || !e.mats) return tex.dispose();
      e.coverTex = tex;
      setBindingArt(e.mats.cover, e.coverTex);
      e.mats.cover.color.set(0xffffff);
      e.coverState = 'ready';
      this.app.invalidate();
    };
    // a typeset cover is stamped into the binding; a PDF's own cover, or a picture of yours, is printed on it
    const typeset = () => finish(coverArt(e.meta, e.look, e.d.Wc, e.d.Hc, this.app.maxAniso));
    if (e.look.coverMode === 'image' || e.look.coverMode === 'own') {
      const own = e.look.coverMode === 'own';
      (own ? store.getOwnCover(e.meta.id) : store.getCover(e.meta.id))
        .then((blob) => (blob ? createImageBitmap(blob) : null))
        .then((img) => {
          if (img) {
            finish(printedTexture(coverPicture(img, e.d.Wc / e.d.Hc), this.app.maxAniso));
            img.close && img.close();
          } else typeset();
        })
        .catch(typeset);
    } else typeset();
  }

  releaseCover(e) {
    if (e.coverTex) e.coverTex.dispose();
    e.coverTex = null;
    if (e.mats) {
      setBindingArt(e.mats.cover, null);
      e.mats.cover.color.set(e.look.cloth);
    }
    e.coverState = 'none';
  }

  /**
   * The shelf as the reading lights see it (lighting.js), in centimetres from the floor in front of the face-out book:
   * where a lamp stands, which way is up, what a far one is aimed at.
   */
  lampFrame() {
    const { cameraBase, camera, width, height } = this.app;
    const F = (this._lamps ||= { s: S, M: new THREE.Matrix4(), stand: new THREE.Vector3(0, 1, 0), center: new THREE.Vector3(0, 12, 0), at: new THREE.Vector3(), aim: (l, side, v) => v.set(-0.1 * side, -1, -0.34).normalize() });
    const z = SHELF_Z + FACE_PULL;
    F.M.makeScale(S, S, S).setPosition(cameraBase.x, BASE_Y, z);
    F.foot = (l, side) => {
      // well in front of the book, beside its cover, never past the edge of the screen; with planks, on a table before the
      // shelf, its foot just under the bottom of the screen
      const out = this.standing ? 11 : 12;
      const half = (Math.tan((camera.fov * Math.PI) / 360) * (cameraBase.z - z - out * S)) / S;
      const x = Math.min(8.3 + 1.6 * l.foot, (half * width) / height - l.foot - 0.6);
      return F.at.set(side * x, this.standing ? 0 : (cameraBase.y - BASE_Y) / S - half - 0.7, out);
    };
    return F;
  }

  /** The books stand on the open ground (no plank, no bookcase). */
  get standing() {
    return this.plankStyle === 'none' && this.mode === 'row';
  }

  // ------------------------------------------------------------------ navigation
  get count() {
    return this.entries.length;
  }

  setHoverRow(ri) {
    const next = this.mode === 'case' && ri >= 0 && ri < this.rows.length ? ri : -1;
    if (this.hoverRow === next) return;
    this.hoverRow = next;
    this.app.invalidate();
  }

  select(i, { instant = false, row = this.r } = {}) {
    const r = this.rows[row];
    if (!r || !r.entries.length) return;
    i = clamp(Math.round(i), 0, r.entries.length - 1);
    r.pTarget = i;
    r.gliding = true;
    if (row === this.r) this.gliding = true;
    if (instant) {
      r.p = i;
      r.pv.v = 0;
    }
    this.app.invalidate();
  }

  /** Bring a book face-out, moving to its shelf first if it stands on another. */
  selectById(id) {
    const ri = this.rows.findIndex((r) => r.entries.some((e) => e.meta.id === id));
    if (ri < 0) return false;
    if (ri !== this.r) this.goToRow(ri);
    this.select(this.entries.findIndex((e) => e.meta.id === id), { row: ri });
    return true;
  }

  step(dir) {
    const t = performance.now();
    if (t - this.lastStep < 150) return;
    this.lastStep = t;
    this.select(Math.round(this.pTarget) + dir);
  }

  wheel(delta, rowIndex = this.r) {
    const ri = clamp(Math.round(rowIndex), 0, this.rows.length - 1);
    const r = this.rows[ri];
    if (!r || !r.entries.length) return;
    if (ri !== this.r && (this.app.overviewZoom || 0) > 0.3) this.goToRow(ri);
    this.wheelRow = ri;
    r.gliding = false;
    if (ri === this.r) this.gliding = false;
    r.pTarget = clamp(r.pTarget + delta * 0.0042, -0.35, r.entries.length - 1 + 0.35);
    clearTimeout(r.wheelTimer);
    r.wheelTimer = setTimeout(() => {
      if (this.wheelRow === ri) this.wheelRow = -1;
      this.select(Math.round(r.pTarget), { row: ri });
    }, 140);
    this.app.invalidate();
  }

  dragStart(rowIndex = this.r) {
    const ri = clamp(Math.round(rowIndex), 0, this.rows.length - 1);
    const r = this.rows[ri];
    if (ri !== this.r && (this.app.overviewZoom || 0) > 0.3) this.goToRow(ri);
    this.dragging = true;
    this.dragRow = ri;
    this.dragP0 = r ? r.pTarget : 0;
    if (r) r.gliding = false;
    if (ri === this.r) this.gliding = false;
  }

  dragMove(dxPx) {
    if (!this.dragging) return;
    const r = this.rows[this.dragRow];
    if (!r || !r.entries.length) return;
    const worldPerPx = this.app.worldPerPxClose ? this.app.worldPerPxClose(SHELF_Z) : this.app.worldPerPx(SHELF_Z);
    const pitch = 3.06; // world units per spine
    r.pTarget = clamp(this.dragP0 - (dxPx * worldPerPx) / pitch, -0.45, r.entries.length - 1 + 0.45);
    this.app.invalidate();
  }

  dragEnd(vxPx) {
    if (!this.dragging) return;
    const ri = this.dragRow;
    this.dragging = false;
    this.dragRow = -1;
    const r = this.rows[ri];
    if (!r || !r.entries.length) return;
    const worldPerPx = this.app.worldPerPxClose ? this.app.worldPerPxClose(SHELF_Z) : this.app.worldPerPx(SHELF_Z);
    const fling = (-vxPx * worldPerPx) / 3.06; // books per second
    this.select(Math.round(r.pTarget + fling * 0.22), { row: ri });
  }

  // the bookcase: up and down between shelves
  get rowCount() {
    return this.rows.length;
  }
  goToRow(ri) {
    ri = clamp(Math.round(ri), 0, this.rows.length - 1);
    if (ri === this.r) {
      if (Math.abs(this.rowPos - ri) > 0.001) this.app.invalidate();
      return;
    }
    // the shelf we leave turns its face-out book back to its spine
    if (this.row) this.row.gliding = false;
    this.r = ri;
    this.gliding = true;
    this.onRowChange && this.onRowChange(this.row);
    const sel = clamp(Math.round(this.row.p), 0, Math.max(0, this.entries.length - 1));
    this.selected = -1; // re-announced by update
    this.row.pTarget = sel;
    this.app.invalidate();
  }
  stepRow(dir) {
    this.goToRow(this.r + dir);
  }
  rowWheel(deltaY) {
    const now = performance.now();
    if (!deltaY || Math.abs(deltaY) < 1) return;
    const prevT = this.rowWheelLast || 0;
    if (now - prevT > 220 || Math.sign(deltaY) !== Math.sign(this.rowWheelAcc || 0)) {
      this.rowWheelAcc = 0;
    }
    this.rowWheelLast = now;
    if (now - (this.rowWheelT || 0) < 180) return;
    this.rowWheelAcc = (this.rowWheelAcc || 0) + deltaY;
    if (Math.abs(this.rowWheelAcc) < 28) return;
    const dir = this.rowWheelAcc > 0 ? 1 : -1;
    this.rowWheelAcc = 0;
    this.rowWheelT = now;
    this.stepRow(dir);
  }
  rowDragStart() {
    this.rowDragging = true;
    this.rowPos0 = this.rowPos;
  }
  rowDragMove(dyPx) {
    if (!this.rowDragging) return;
    const wpp = this.app.worldPerPx(SHELF_Z);
    // the finger carries the bookcase: up shows the shelf below
    this.rowPos = clamp(this.rowPos0 - (dyPx * wpp) / this.rowSpacing, -0.35, this.rows.length - 1 + 0.35);
    this.app.invalidate();
  }
  rowDragEnd(vyPx) {
    if (!this.rowDragging) return;
    this.rowDragging = false;
    const wpp = this.app.worldPerPx(SHELF_Z);
    const fling = (-vyPx * wpp) / this.rowSpacing;
    // a fifth of a shelf, or a flick, is enough to go to the next one
    const moved = this.rowPos - this.r + clamp(fling * 0.25, -1, 1);
    const target = Math.abs(moved) > 0.2 ? this.r + Math.sign(moved) * Math.max(1, Math.round(Math.abs(moved))) : this.r;
    if (target !== this.r) this.goToRow(target);
    this.app.invalidate();
  }

  // ------------------------------------------------------------------ lifting a book to move it (within or across shelves)
  /** Press and hold: the book comes off the shelf and follows the pointer within its row or across stacked shelves. */
  liftStart(entry, clientX, clientY = null) {
    const startRow = this.rows.findIndex((r) => r.entries.includes(entry));
    if (startRow < 0) return false;
    const i = this.rows[startRow].entries.indexOf(entry);
    const worldY = entry.slot.position.y;
    this.lift = { entry, x: entry.x, worldY, edge: 0, edgeY: 0, start: i, startRow, targetRow: startRow, moved: false };
    if (clientY != null) this.liftMove(clientX, clientY);
    this.gliding = false;
    this.app.invalidate();
    return true;
  }

  /** World Y at SHELF_Z corresponding to screen pixel Y. */
  worldYAt(clientY) {
    const app = this.app;
    return app.camera.position.y + (app.height / 2 - clientY) * app.worldPerPx(SHELF_Z);
  }

  /** Closest visible row index for a screen pixel Y (used by cross-shelf drag, click-to-move, and OS file drop). */
  rowAtClientY(clientY, maxDist = Infinity) {
    if (this.mode !== 'case' || !this.rows.length) return -1;
    const wy = this.worldYAt(clientY);
    let best = -1;
    let bestD = Infinity;
    for (let ri = 0; ri < this.rows.length; ri++) {
      const center = (this.rowPos - ri) * this.rowSpacing + BASE_Y + 9.2;
      const d = Math.abs(wy - center);
      if (d < bestD) {
        bestD = d;
        best = ri;
      }
    }
    return bestD <= maxDist ? best : -1;
  }

  setDropRow(ri) {
    const next = this.mode === 'case' && ri >= 0 && ri < this.rows.length ? ri : -1;
    if (this.dropRow === next) return;
    this.dropRow = next;
    this.app.invalidate();
  }

  liftMove(clientX, clientY = null) {
    const L = this.lift;
    if (!L) return;
    const app = this.app;
    L.x = (clientX - app.width / 2) * app.worldPerPx(SHELF_Z);
    const fx = clientX / app.width;
    L.edge = fx < 0.12 ? -1 : fx > 0.88 ? 1 : 0;
    if (clientY != null) {
      L.clientY = clientY;
      L.worldY = this.worldYAt(clientY);
      if (this.mode === 'case' && this.rows.length > 1) {
        L.targetRow = this.rowAtClientY(clientY);
        const fy = clientY / app.height;
        const canScroll = (app.overviewZoom || 0) < 0.5;
        L.edgeY = canScroll ? (fy < 0.13 ? -1 : fy > 0.87 ? 1 : 0) : 0;
      } else {
        L.targetRow = L.startRow;
        L.edgeY = 0;
      }
    }
    if (L.targetRow === L.startRow) this.reorderLifted();
    app.invalidate();
  }

  /**
   * Swap the lifted book past its neighbours as it is carried over them. It stays in its section, except on
   * your own shelves, where carrying it over a section's first (or last) book moves it into that section.
   */
  reorderLifted() {
    const L = this.lift;
    const row = this.rows[L.startRow] || this.row;
    const list = row.entries;
    const secs = row.sections;
    const secOf = (i) => (secs ? secs.findIndex((s) => i >= s.from && i < s.to) : 0);
    const cross = row.editableSections && secs;
    const me = L.entry;
    for (let guard = 0; guard < 400; guard++) {
      const i = list.indexOf(me);
      const next = list[i + 1];
      const prev = list[i - 1];
      const a = secOf(i);
      if (next && secOf(i + 1) === a && L.x > next.x) [list[i], list[i + 1]] = [next, list[i]];
      else if (prev && secOf(i - 1) === a && L.x < prev.x) [list[i], list[i - 1]] = [prev, list[i]];
      else if (cross && next && secOf(i + 1) !== a && L.x > (me.x + me.footprint / 2 + next.x - next.footprint / 2) / 2) {
        // over the gap: it becomes the first book of the next section (skipping empty ones); one step a frame,
        // so the gap has moved before it can go further
        let b = a + 1;
        while (b < secs.length - 1 && secs[b].to <= secs[b].from) b++;
        secs[a].to--;
        for (let k = a + 1; k <= b; k++) secs[k].from = i;
        for (let k = a + 1; k < b; k++) secs[k].to = i;
        L.moved = true;
        break;
      } else if (cross && prev && secOf(i - 1) !== a && L.x < (me.x - me.footprint / 2 + prev.x + prev.footprint / 2) / 2) {
        let b = a - 1;
        while (b > 0 && secs[b].to <= secs[b].from) b--;
        secs[a].from++;
        for (let k = b; k < a; k++) secs[k].to = i + 1;
        for (let k = b + 1; k < a; k++) secs[k].from = i + 1;
        L.moved = true;
        break;
      } else break;
    }
  }

  /** The section (label) a book of the current row stands in. */
  sectionOf(entry) {
    const secs = this.row.sections;
    const i = this.entries.indexOf(entry);
    if (!secs || i < 0) return '';
    const s = secs.find((x) => i >= x.from && i < x.to);
    return s ? s.label : '';
  }

  /**
   * Put it down. Returns { entry, prev, next, section, fromRow, toRow, targetShelfId, targetLabel } if it moved.
   */
  liftEnd() {
    const L = this.lift;
    if (!L) return null;
    this.lift = null;
    const fromRow = L.startRow;
    const toRow = clamp(L.targetRow ?? fromRow, 0, this.rows.length - 1);
    const src = this.rows[fromRow];
    const dst = this.rows[toRow];
    if (!src || !dst) return null;
    if (toRow !== fromRow && this.mode === 'case') {
      const oldIdx = src.entries.indexOf(L.entry);
      if (oldIdx >= 0) src.entries.splice(oldIdx, 1);
      // Insert in the target row near the dropped X position
      let ins = dst.entries.length;
      for (let j = 0; j < dst.entries.length; j++) {
        if (L.x < dst.entries[j].x) {
          ins = j;
          break;
        }
      }
      dst.entries.splice(ins, 0, L.entry);
      L.entry.row = toRow;
      this.r = toRow;
      dst.p = dst.pTarget = ins;
      this.app.invalidate();
      return {
        entry: L.entry,
        fromRow,
        toRow,
        targetShelfId: dst.shelfId ?? null,
        targetLabel: dst.label || 'Shelf',
        prev: dst.entries[ins - 1] || null,
        next: dst.entries[ins + 1] || null,
        section: null,
      };
    }
    const i = src.entries.indexOf(L.entry);
    if (fromRow === this.r) this.select(i);
    this.app.invalidate();
    if (i === L.start && !L.moved) return null;
    const secs = src.sections;
    const sec = secs ? secs.find((x) => i >= x.from && i < x.to) : null;
    const inSec = (j) => !sec || (j >= sec.from && j < sec.to);
    return {
      entry: L.entry,
      fromRow,
      toRow: fromRow,
      prev: inSec(i - 1) ? src.entries[i - 1] || null : null,
      next: inSec(i + 1) ? src.entries[i + 1] || null : null,
      section: src.editableSections ? (sec ? sec.label : '') : undefined,
    };
  }

  // ------------------------------------------------------------------ frame
  update(dt, force = false) {
    let moving = force;
    const overview = this.app.overviewZoom || 0;
    const wallGoal = overview > 0.05 && this.mode === 'case' ? ((this.rows.length - 1) / 2) * overview + this.r * (1 - overview) : this.r;
    // carrying a book to an edge scrolls the row (or stacked bookcase) under it
    if (this.lift && dt > 0) {
      if (this.lift.edge && this.lift.targetRow === this.lift.startRow) {
        const lr = this.rows[this.lift.startRow];
        if (lr) lr.pTarget = clamp(lr.pTarget + this.lift.edge * dt * 7, 0, Math.max(0, lr.entries.length - 1));
        this.reorderLifted();
        moving = true;
      }
      if (this.lift.edgeY && this.mode === 'case') {
        this.rowPos = clamp(this.rowPos + this.lift.edgeY * dt * 1.45, 0, Math.max(0, this.rows.length - 1));
        this.r = clamp(Math.round(this.rowPos), 0, Math.max(0, this.rows.length - 1));
        this.lift.targetRow = this.lift.clientY != null ? this.rowAtClientY(this.lift.clientY) : this.r;
        moving = true;
      }
    }
    // the bookcase eases to its shelf (or smoothly centers the whole wall in overview mode)
    if (!this.rowDragging && !(this.lift && this.lift.edgeY)) {
      const before = this.rowPos;
      this.rowPos = dt > 0 ? smoothDamp(this.rowPos, wallGoal, this.rowV, 0.26, dt) : wallGoal;
      if (Math.abs(this.rowPos - wallGoal) < 0.0008 && Math.abs(this.rowV.v) < 0.002) this.rowPos = wallGoal;
      if (Math.abs(this.rowPos - before) > 1e-6) moving = true;
    } else moving = true;
    for (let ri = 0; ri < this.rows.length; ri++) if (this.updateRow(this.rows[ri], ri, dt)) moving = true;
    if (this.ghosts.length) {
      const caseMoving = this.rowDragging || Math.abs(this.rowPos - this.r) > 0.02;
      const showAll = overview > 0.05 && !(this.app.reader && this.app.reader.isOpen);
      const below = this.app.reader && this.app.reader.isOpen ? 0.55 : caseMoving || this.app.width > this.app.height ? 2.6 : 1.8;
      for (const g of this.ghosts) {
        const rel = g.row - this.rowPos;
        const rowY = (this.rowPos - g.row) * this.rowSpacing;
        g.slot.position.y = rowY + BASE_Y + (g.d.Hc * S) / 2;
        g.slot.visible = (showAll || (rel > -0.55 && rel < below)) && !(this.app.reader && this.app.reader.isOpen);
      }
    }
    if (this.manageBuilt()) moving = true;
    // arranged books glide in from where they stood
    for (const e of this.all.values())
      if (e.off) {
        e.off.multiplyScalar(dt > 0 ? Math.exp(-dt * 5.5) : 1);
        if (e.off.lengthSq() < 1e-4) e.off = null;
        else {
          e.slot.position.add(e.off);
          moving = true;
        }
      }
    // (how far it has gone since the last frame: books along each row, shelves up or down)
    let pDelta = 0;
    for (const row of this.rows) {
      pDelta += Math.abs(row.p - (row.pWas ?? row.p));
      row.pWas = row.p;
    }
    const gone = pDelta + 4 * Math.abs(this.rowPos - this.rowWas);
    this.pWas = this.p;
    this.rowWas = this.rowPos;
    if (this.app.stage) this.app.stage.rushing = dt > 0 && gone > 4 * dt;
    this.layBoxes(moving);
    return moving || this.dragging;
  }

  /**
   * Every book you can see as an upright box: what each takes of its neighbours' light (its gates), and what they all
   * take from the ground they stand on (stage.js).
   */
  layBoxes(force) {
    const { app } = this;
    if (!app.stage) return;
    const cam = app.cameraBase;
    const reach = (Math.tan((app.camera.fov * Math.PI) / 360) * (cam.z - SHELF_Z) * app.width) / app.height + 7;
    const all = [];
    let sum = 0;
    for (const row of this.rows) {
      const seen = [];
      for (const e of row.entries) {
        const p = e.slot.position;
        if (!e.slot.visible && e !== this.hiddenEntry) continue;
        const c = Math.cos(e.yaw);
        const s = Math.sin(e.yaw);
        const w = (e.d.closedW * S) / 2;
        const t = (e.d.T * S) / 2;
        const b = (e.box ||= { color: new THREE.Color() });
        const h = (e.d.Hc * S) / 2;
        Object.assign(b, { x: p.x, z: p.z, yaw: e.yaw, w, t, y0: p.y - h, y1: p.y + h, front: p.z + Math.abs(s) * w + Math.abs(c) * t });
        b.color.set(e.look.cloth).multiplyScalar(0.85);
        // its corners: (x, z) twice in each vector
        b.c = [p.x - w * c - t * s, p.z + w * s - t * c, p.x + w * c - t * s, p.z - w * s - t * c, p.x + w * c + t * s, p.z - w * s + t * c, p.x - w * c + t * s, p.z + w * s + t * c];
        if (e === this.hiddenEntry) continue; // (it's in your hands)
        seen.push(e);
        sum = (sum * 31 + p.x * 7.13 + p.y * 3.77 + p.z * 5.39 + e.yaw * 11.7 + h) % 1e9;
        // (the book in front stands a little before the others: no light gets through behind it)
        const behind = Math.max(0, Math.min(FACE_PULL, p.z - SHELF_Z - t + 0.6)) * Math.abs(c) * Math.abs(c);
        if (Math.abs(p.x) < reach) all.push(behind > 0.05 ? { ...b, z: p.z - behind / 2, t: t + behind / 2 } : b);
      }
      seen.forEach((e, i) => {
        if (!e.mats) return;
        const { gateC, gateT, foot } = e.mats.gates;
        const near = [seen[i - 1], seen[i + 1]].filter(Boolean);
        // … and one or two standing further forward, a little way off
        for (let k = 2; k < 5 && near.length < GATES; k++) for (const f of [seen[i - k], seen[i + k]]) if (f && near.length < GATES && f.box.front > e.box.front + 0.4) near.push(f);
        for (let k = 0; k < GATES; k++) {
          const f = near[k];
          if (!f) {
            gateT.value[k].set(0, 0);
            continue;
          }
          const { c } = f.box;
          gateC.value[2 * k].set(c[0], c[1], c[2], c[3]);
          gateC.value[2 * k + 1].set(c[4], c[5], c[6], c[7]);
          gateT.value[k].set(f.box.x < e.box.x ? -1 : 1, f.box.y1);
        }
        foot.value = this.lift && this.lift.entry === e ? -1e4 : e.box.y0;
      });
    }
    const h = this.hiddenEntry;
    if (h && h.mats) {
      for (const g of h.mats.gates.gateT.value) g.set(0, 0);
      h.mats.gates.foot.value = -1e4;
    }
    const lamps = app.lamps ? app.lamps.boxes() : [];
    for (const b of lamps) sum = (sum * 31 + Math.round(b.x * 100) * 7.13 + Math.round(b.z * 100) * 3.77 + Math.round(b.y1 * 100) * 5.39) % 1e9; // (a candle burns down a hair every frame)
    if (!force && sum === this.boxSum) return;
    this.boxSum = sum;
    all.sort((a, b) => Math.abs(a.x) - Math.abs(b.x));
    const planks = this.rows.filter((r) => r.deco && r.deco.plank && r.deco.plank.visible).map((r) => r.deco.plank);
    const board = (y1, thick) => all.unshift({ x: 0, z: (BACK_Z + FRONT_Z) / 2, yaw: 0, w: 300, t: (FRONT_Z - BACK_Z) / 2, y0: y1 - thick, y1, color: BLACK });
    for (const p of planks) board(p.position.y, p.userData.thickness);
    const rowSpan = (app.overviewZoom || 0) > 0.05 ? Math.max(10, this.rows.length + 1) : 2.6;
    const rows = this.rows.map((r, i) => (this.rowPos - i) * this.rowSpacing + BASE_Y).filter((y, i) => Math.abs(i - this.rowPos) < rowSpan);
    const sweep = this.standing;
    const ledge = sweep || planks.length ? 0 : PLANK_T; // (a bookcase without planks: its boards come out of the wall)
    if (ledge) for (const y of rows) board(y, ledge);
    app.stage.lay(sweep ? [...lamps, ...all] : all);
    rows.sort((a, b) => Math.abs(a - BASE_Y) - Math.abs(b - BASE_Y));
    app.stage.stand({ rows, sweep, back: sweep ? SHELF_Z : BACK_Z - 0.4, front: FRONT_Z, mirror: sweep ? 0.6 : planks.length ? 1 : 0, ledge });
  }

  updateRow(row, ri, dt) {
    const n = row.entries.length;
    const current = ri === this.r;
    const rowY = (this.rowPos - ri) * this.rowSpacing;
    // Show stacked rows below on the home bookcase view so it reads as a multi-tier wall;
    // keep the reading view uncluttered by showing only the active book's shelf.
    const rel = ri - this.rowPos;
    const app = this.app;
    const overview = app.overviewZoom || 0;
    const caseMoving = this.rowDragging || Math.abs(this.rowPos - this.r) > 0.02;
    const reading = !!(app.reader && app.reader.isOpen);
    const below = reading ? 0.55 : caseMoving || app.width > app.height ? 2.6 : 1.8;
    const visible = !reading && overview > 0.05 ? true : rel > -0.55 && rel < below;
    const highlighted = !reading && ((this.lift && this.lift.targetRow === ri && this.lift.targetRow !== this.lift.startRow) || this.dropRow === ri);
    this.updateDeco(row, rowY, visible, highlighted);
    if (!n) return false;
    let moving = false;
    const activeDrag = this.dragging && this.dragRow === ri;
    const isWheelRow = this.wheelRow === ri;
    const needsEase = current || activeDrag || isWheelRow || row.gliding || Math.abs(row.p - row.pTarget) > 1e-5 || Math.abs(row.pv.v) > 1e-4;
    if (needsEase) {
      const before = row.p;
      const dampTime = activeDrag ? 0.06 : row.gliding ? 0.22 : 0.12;
      if (dt > 0) row.p = smoothDamp(row.p, row.pTarget, row.pv, dampTime, dt);
      if (Math.abs(row.p - before) > 1e-5) moving = true;
      if (Math.abs(row.p - row.pTarget) < 0.0005 && Math.abs(row.pv.v) < 0.001) {
        row.p = row.pTarget;
        row.gliding = false;
        if (current) this.gliding = false;
      }
    }
    const pc = clamp(row.p, 0, n - 1);

    // selection follows the nearest book
    const sel = clamp(Math.round(pc), 0, n - 1);
    if (sel !== row.selected) {
      row.selected = sel;
      if (current) this.onSelect && this.onSelect(row.entries[sel], sel);
    }

    // yaws: face-out amount from distance to the continuous position (scoped strictly to the active/dragged row)
    const smoothT = row.gliding ? 0.36 : activeDrag ? 0.12 : 0.2;
    const faceAllowed = (current || activeDrag || isWheelRow || row.gliding) && !this.lift;
    const movingId = overview > 0.3 ? app.movingBook : null;
    for (let i = 0; i < n; i++) {
      const e = row.entries[i];
      const f = e.meta.id === movingId ? 1 : faceAllowed ? smoothstep(0, 1, clamp(1 - Math.abs(i - pc), 0, 1)) : 0;
      const target = (Math.PI / 2) * (1 - f);
      const prev = e.yaw;
      e.yaw = dt > 0 ? smoothDamp(e.yaw, target, e.yawV, smoothT, dt) : target;
      if (Math.abs(e.yaw - prev) > 1e-5) moving = true;
      // lazily hold covers for books near the centre of the active or interacted shelf
      const dist = Math.abs(i - pc);
      if (((current || activeDrag || isWheelRow || this.hoverRow === ri) && dist < 4.5) || e.meta.id === movingId) this.ensureCover(e);
      else if (e.coverState === 'ready' && (current ? dist > 8 : Math.abs(ri - this.rowPos) > 1.2 && overview <= 0.1)) this.releaseCover(e);
    }

    // footprints, with a gap between sections
    const startsSection = new Set(row.sections ? row.sections.slice(1).map((s) => s.from) : []);
    let x = 0;
    const centers = new Array(n);
    for (let i = 0; i < n; i++) {
      const e = row.entries[i];
      if (startsSection.has(i)) x += SECTION_GAP;
      const c = Math.cos(e.yaw);
      const s = Math.sin(e.yaw);
      const face = c; // 1 when face-out
      const w = (Math.abs(c) * e.d.closedW + Math.abs(s) * e.d.T) * S + SPINE_GAP + (FACE_GAP - SPINE_GAP) * face;
      centers[i] = x + w / 2;
      x += w;
      e.footprint = w;
    }
    const i0 = Math.floor(pc);
    const i1 = Math.min(n - 1, i0 + 1);
    const fr = pc - i0;
    const cx = centers[i0] + (centers[i1] - centers[i0]) * fr;
    const gap = current ? this.openGapWidth * this.openGap : 0;
    for (let i = 0; i < n; i++) {
      const e = row.entries[i];
      e.row = ri;
      let xi = centers[i] - cx;
      if (gap > 0 && i !== sel) xi += i < sel ? -gap : gap;
      const face = Math.cos(e.yaw);
      // the front-most face of every book sits on the shelf line (spines, or the cover when face-out);
      // the slot pivots at the book's centre, so step back by the rotated half-depth
      const halfDepth = (Math.abs(Math.sin(e.yaw)) * e.d.closedW + Math.abs(face) * e.d.T) * 0.5 * S;
      e.x = xi;
      e.z = SHELF_Z + FACE_PULL * Math.max(0, face) - halfDepth;
      let y = rowY + BASE_Y + (e.d.Hc * S) / 2;
      let px = xi;
      let pz = e.z;
      if (this.lift && this.lift.entry === e) {
        // carried: up off the plank, toward us; when crossing rows, follow pointer Y smoothly above the wall
        px = this.lift.x;
        const cross = this.lift.targetRow !== this.lift.startRow;
        y = cross ? this.lift.worldY : y + 1.4;
        pz += cross ? 5.2 : 2.4;
        moving = true;
      } else if (e.meta.id === movingId) {
        y += 1.05;
        pz += 3.2;
      }
      e.slot.position.set(px, y, pz);
      e.slot.rotation.y = e.meta.rtl ? Math.PI - e.yaw : e.yaw; // (read from the right: its front is where others have their back)
      e.slot.visible = visible && e !== this.hiddenEntry;
    }
    // section labels sit on the plank's edge under their sections
    const d = row.deco;
    if (d && d.labels.length) {
      const yL = rowY + BASE_Y - (d.plank ? d.plank.userData.thickness : 1.3) / 2;
      const placed = [];
      d.labels.forEach((m) => {
        const s = row.sections[m.userData.tab.section];
        if (!s || s.to <= s.from) return void (m.visible = false);
        const a = row.entries[s.from];
        const b = row.entries[s.to - 1];
        const x0 = a.x - a.footprint / 2;
        const x1 = b.x + b.footprint / 2;
        let mid = (x0 + x1) / 2;
        // the shelf's name plate (at the screen's left edge) keeps its place: a label reaching under it slides
        // right while it can stay under its own books, and steps aside when it can't
        const pl = d.plate && d.plate.visible ? d.plate : null;
        let hide = false;
        if (pl) {
          const half = m.userData.width / 2;
          const clear = pl.position.x + pl.userData.width / 2 + 0.3 + half;
          if (mid < clear && mid + half > pl.position.x - pl.userData.width / 2 - 0.3) {
            if (clear - half < x1 - 0.4) mid = clear;
            else hide = true;
          }
        }
        m.position.set(mid, yL, FRONT_Z + 0.03);
        // while a book is open the labels step away (they would hang in front of it)
        m.visible = visible && !hide && !reading;
        if (m.visible) placed.push({ m, l: mid - m.userData.width / 2, r: mid + m.userData.width / 2, own: current && row.selected >= s.from && row.selected < s.to });
      });
      // labels wider than their sections (one-book sections, long names) would run into each other: the face-out
      // book's label always shows, then the others from the middle out, each only if it touches none already shown
      placed.sort((p, q) => (q.own ? 1 : 0) - (p.own ? 1 : 0) || Math.abs(p.l + p.r) - Math.abs(q.l + q.r));
      const shown = [];
      for (const p of placed) {
        if (shown.some((q) => p.l < q.r + 0.35 && p.r > q.l - 0.35)) p.m.visible = false;
        else shown.push(p);
      }
    }
    return moving;
  }

  updateDeco(row, rowY, visible, highlighted = false) {
    const d = row.deco;
    if (!d) return;
    if (d.plank) {
      d.plank.position.y = rowY + BASE_Y;
      d.plank.visible = visible;
      const mats = d.plank.userData.mats || [];
      if (mats[0] && mats[0].color) {
        mats[0].color.setHex(highlighted ? 0xffdfa2 : this.plankStyle === 'glass' ? 0xd9ece4 : this.plankStyle === 'painted' ? (this.dark ? 0x26241f : 0xdcd8cc) : 0xffffff);
      }
    }
    if (d.plate) {
      const app = this.app;
      const overview = app.overviewZoom || 0;
      const pScale = 1 + overview * 0.85;
      d.plate.scale.setScalar(pScale);
      const halfW = Math.tan(((app.camera.fov * Math.PI) / 180) / 2) * (app.cameraBase.z - FRONT_Z) * (app.width / app.height);
      const t = d.plank ? d.plank.userData.thickness : 1.3;
      const pw = d.plate.userData.width * pScale;
      d.plate.position.set(app.cameraBase.x - halfW * 0.9 + pw / 2, rowY + BASE_Y - t / 2, FRONT_Z + (highlighted ? 0.25 : 0.04));
      d.plate.visible = visible && !(this.app.reader && this.app.reader.isOpen);
      if (d.plate.material && d.plate.material.color) d.plate.material.color.setHex(highlighted ? 0xffe49e : 0xffffff);
    }
    if (!row.entries.length) for (const b of d.ends) b.visible = false;
  }

  /** Screen-space positions for per-shelf inline controls aligned cleanly beside each shelf label plate. */
  rowPlateAnchors() {
    if (this.mode !== 'case' || (this.app.reader && this.app.reader.isOpen)) return [];
    const app = this.app;
    const out = [];
    const vL = new THREE.Vector3();
    const vR = new THREE.Vector3();
    const tanH = Math.tan(((app.camera.fov * Math.PI) / 180) / 2);
    const halfW = tanH * (app.cameraBase.z - FRONT_Z) * (app.width / app.height);
    for (let ri = 0; ri < this.rows.length; ri++) {
      const row = this.rows[ri];
      const d = row.deco;
      const visible = d && d.plank ? d.plank.visible : d && d.plate ? d.plate.visible : true;
      if (!visible) continue;
      const rowY = (this.rowPos - ri) * this.rowSpacing;
      const t = d && d.plank ? d.plank.userData.thickness : 1.3;
      const py = rowY + BASE_Y - t / 2;
      if (d && d.plate && d.plate.visible) {
        const half = (d.plate.userData.width * d.plate.scale.x) / 2;
        vL.set(d.plate.position.x - half, d.plate.position.y, FRONT_Z + 0.04);
        vR.set(d.plate.position.x + half, d.plate.position.y, FRONT_Z + 0.04);
      } else {
        const baseX = app.cameraBase.x - halfW * 0.9;
        vL.set(baseX, py, FRONT_Z + 0.04);
        vR.set(baseX, py, FRONT_Z + 0.04);
      }
      vL.project(app.camera);
      vR.project(app.camera);
      const plateLeftX = (vL.x * 0.5 + 0.5) * app.width;
      const plateRightX = (vR.x * 0.5 + 0.5) * app.width;
      const x = plateRightX + 10;
      const y = (-vR.y * 0.5 + 0.5) * app.height;
      if (y < 52 || y > app.height - 16) continue;
      out.push({
        ri,
        key: row.key,
        shelfId: row.shelfId || null,
        isMain: !!row.isMain,
        label: row.label || 'Main shelf',
        bookCount: row.entries.length,
        plateLeftX,
        plateRightX,
        x,
        y,
      });
    }
    return out;
  }

  // ------------------------------------------------------------------ picking
  /** What is under the pointer: a book ({ entry }), a section label ({ tab }) or a shelf's plate ({ plate }). */
  pick(ndc) {
    this.raycaster.setFromCamera(ndc, this.app.camera);
    const objs = [];
    for (const row of this.rows) {
      for (const e of row.entries) if (e.slot.visible && e.model) objs.push(...e.model.pickables());
      if (row.deco) {
        for (const l of row.deco.labels) if (l.visible) objs.push(l);
        if (row.deco.plate && row.deco.plate.visible) objs.push(row.deco.plate);
      }
    }
    const hit = this.raycaster.intersectObjects(objs, false)[0];
    if (!hit) return null;
    const u = hit.object.userData;
    if (u.tab) {
      const row = this.rows.find((r) => r.deco && r.deco.labels.includes(hit.object));
      return { tab: { row, section: row.sections[u.tab.section] } };
    }
    if (u.plate) return { plate: u.plate };
    return { entry: u.entry, object: hit.object, point: hit.point };
  }

  /** Screen-space rectangle of the selected book's front cover. */
  coverRect(e) {
    if (!e || !e.model) return null;
    const d = e.d;
    const pts = [];
    const v = new THREE.Vector3();
    for (const sx of [d.jb, d.jb + d.Wc])
      for (const sy of [-d.Hc / 2, d.Hc / 2]) {
        v.set(sx, sy, e.meta.rtl ? -d.bt : d.tp + d.bt);
        e.model.group.localToWorld(v);
        v.project(this.app.camera);
        pts.push(v.clone());
      }
    const W = this.app.width;
    const H = this.app.height;
    const xs = pts.map((p) => (p.x * 0.5 + 0.5) * W);
    const ys = pts.map((p) => (-p.y * 0.5 + 0.5) * H);
    return { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) };
  }

  entryIndex(e) {
    return this.entries.indexOf(e);
  }
}
