# Vellum — 3D Offline Bookshelf & PDF Reader

Vellum is a cross-platform, offline-first 3D bookshelf and document reader built with WebGL/Three.js, PDF.js, Electron, and Capacitor. It transforms digital PDFs, EPUBs, and text documents into a tactile personal library with realistic room lighting, smooth reading modes, and native desktop and mobile apps.

---

## Downloads

Get the latest compiled native applications directly from the Releases page ([https://github.com/Shohaguu/Vellum/releases/tag/latest](https://github.com/Shohaguu/Vellum/releases/tag/latest)) — no ZIP extraction required:

- Windows (.exe): Vellum-Setup.exe — Standalone desktop installer (zero browser UI).
- Android (.apk): Vellum.apk — Standalone mobile app.
- Web / PWA: Open directly in any modern browser.

---

## What's New & Modified in Vellum

While preserving the core 3D rendering engine of the original project, Vellum introduces the following major upgrades and enhancements:

- Multi-Shelf Library & Wall Overview: Stacked genre shelves, smooth zoom-out library wall overview (Ctrl/Cmd + Scroll, pinch, or 0 / - / + shortcuts), per-shelf quick-add (+) for files and folders, and cross-shelf drag-and-drop.
- MJ PDF-Style Vertical Scroll + Book Flip Modes: Toggle seamlessly between classic Book Flip (single-page flip on portrait mobile, 2-page spread on desktop) and a high-performance Vertical Scroll reader with lazy HiDPI rendering, pinch/double-tap zoom, live page sync, and Dusk mode support.
- Expanded Atmospheric Lighting Engine: 10 procedural lighting presets including Moonlight, Amber Library Lamp, Golden Hour, and Overcast, plus a saved Focus Pool vignette slider and smooth crossfades.
- Automated Cross-Platform Builds (CI/CD): Native Windows (.exe via Electron) and Android (.apk via Capacitor) binaries are compiled and published automatically via GitHub Actions on every update.
- Offline-First & Local Privacy: All books, reading progress, shelves, and annotations remain 100% client-side in your device's IndexedDB / localStorage.

---

## Development & Building

Run the following commands in your terminal:

- Install dependencies: npm install
- Run local web server: npm start
- Run Electron desktop app locally: npm run electron:dev
- Build Windows installer (.exe): npm run electron:build:win
- Sync Android Capacitor project: npm run cap:sync

---

## Attribution & License

- Base Project: Based on proclus381/folio ([https://github.com/proclus381/folio](https://github.com/proclus381/folio)) — all original source files, core 3D architecture, LICENSE, and COPYRIGHT notices remain intact under their original authors.
- Vellum Modifications & Additions: © 2026 Md Shohag (Shohaguu — [https://github.com/Shohaguu](https://github.com/Shohaguu)). All Rights Reserved for original enhancements, UI/UX upgrades, multi-shelf & overview systems, mobile vertical scroll reader, lighting presets, and Electron/Capacitor CI/CD packaging added in this repository.
- License: Distributed under the GNU General Public License v3.0 (GPL-3.0). See LICENSE and COPYRIGHT for full details.
