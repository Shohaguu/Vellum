// Lightweight in-app update notifier for packaged Vellum builds (Windows .exe & Android .apk).
// Never prompts web browser users. Requires no code signing or external backend.

const RELEASE_API_URL = 'https://api.github.com/repos/Shohaguu/Vellum/releases/tags/latest';
const ALLOWED_DOWNLOAD_PREFIX = 'https://github.com/Shohaguu/Vellum/releases/';
const LAST_KNOWN_KEY = 'vellum.lastKnownReleaseAt';
const DISMISSED_KEY = 'vellum.dismissedReleaseAt';
const CHECK_DELAY_MS = 3000;
const FETCH_TIMEOUT_MS = 8000;
const BANNER_ID = 'vellum-update';

function detectNativePlatform() {
  try {
    if (window.Capacitor?.isNativePlatform?.() === true) {
      return 'android';
    }
    const ua = navigator.userAgent || '';
    if (
      window.vellumDesktop?.isElectron === true ||
      ua.includes('Electron') ||
      Boolean(window.process?.versions?.electron)
    ) {
      return 'windows';
    }
  } catch {
    // Ignore restricted globals
  }
  return null;
}

function readStorage(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Ignore storage quota/privacy mode failures
  }
}

function isSafeDownloadUrl(url) {
  if (typeof url !== 'string' || !url.startsWith(ALLOWED_DOWNLOAD_PREFIX)) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && parsed.hostname === 'github.com';
  } catch {
    return false;
  }
}

function selectReleaseAsset(assets, platform) {
  if (!Array.isArray(assets) || assets.length === 0) return null;
  const preferred = platform === 'android' ? 'Vellum.apk' : 'Vellum-Setup.exe';
  const suffix = platform === 'android' ? '.apk' : '.exe';

  const exact = assets.find(
    (a) => typeof a?.name === 'string' && a.name.toLowerCase() === preferred.toLowerCase()
  );
  if (exact && isSafeDownloadUrl(exact.browser_download_url)) return exact;

  const fallback = assets.find(
    (a) => typeof a?.name === 'string' && a.name.toLowerCase().endsWith(suffix)
  );
  if (fallback && isSafeDownloadUrl(fallback.browser_download_url)) return fallback;

  return null;
}

function showStatusToast(message) {
  try {
    const fn = window.folio?.ui?.toast;
    if (typeof fn === 'function') {
      fn(message);
    }
  } catch {
    // Silent fallback
  }
}

function dismissBanner() {
  const existing = document.getElementById(BANNER_ID);
  if (existing) existing.remove();
}

function stopEvent(e) {
  e.stopPropagation();
}

function showUpdateBanner({ timestamp, url }) {
  dismissBanner();

  const banner = document.createElement('div');
  banner.id = BANNER_ID;
  banner.setAttribute('role', 'status');
  banner.setAttribute('aria-live', 'polite');

  // Isolate pointer/touch/click events so interacting with the banner while reading
  // never triggers page turns, chrome toggles, or closing the book.
  for (const evt of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'touchstart', 'touchend', 'click']) {
    banner.addEventListener(evt, stopEvent);
  }

  const text = document.createElement('span');
  text.className = 'upd-text';
  text.textContent = 'A new update for Vellum is available.';

  const actions = document.createElement('div');
  actions.className = 'upd-actions';

  const updateLink = document.createElement('a');
  updateLink.className = 'upd-btn upd-primary';
  updateLink.href = url;
  updateLink.target = '_blank';
  updateLink.rel = 'noopener noreferrer';
  updateLink.textContent = 'Update Now';
  updateLink.addEventListener('click', () => {
    writeStorage(LAST_KNOWN_KEY, timestamp);
    // Remove banner after navigation handoff so the anchor default action proceeds cleanly.
    setTimeout(dismissBanner, 120);
  });

  const laterBtn = document.createElement('button');
  laterBtn.type = 'button';
  laterBtn.className = 'upd-btn upd-later';
  laterBtn.textContent = 'Later';
  laterBtn.addEventListener('click', () => {
    writeStorage(DISMISSED_KEY, timestamp);
    dismissBanner();
  });

  actions.appendChild(updateLink);
  actions.appendChild(laterBtn);
  banner.appendChild(text);
  banner.appendChild(actions);
  document.body.appendChild(banner);
}

let inFlight = false;

async function checkUpdates({ manual = false } = {}) {
  const platform = detectNativePlatform();
  if (!platform) {
    if (manual) showStatusToast('Updates are managed automatically in the web app.');
    return { status: 'web' };
  }

  if (inFlight) return { status: 'busy' };
  inFlight = true;

  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS) : null;

  try {
    const res = await fetch(RELEASE_API_URL, {
      method: 'GET',
      headers: { Accept: 'application/vnd.github+json' },
      cache: 'no-store',
      signal: controller?.signal,
    });
    if (!res.ok) {
      if (manual) showStatusToast('Could not check for updates right now.');
      return { status: 'error' };
    }

    const release = await res.json();
    const asset = selectReleaseAsset(release?.assets, platform);
    if (!asset) {
      if (manual) showStatusToast('No compatible update found yet.');
      return { status: 'no-asset' };
    }

    const remoteTimestamp = asset.updated_at || release?.published_at || '';
    const remoteMs = Date.parse(remoteTimestamp);
    if (!Number.isFinite(remoteMs)) {
      if (manual) showStatusToast('Could not verify update details.');
      return { status: 'invalid-timestamp' };
    }

    const storedTimestamp = readStorage(LAST_KNOWN_KEY);
    if (!storedTimestamp) {
      // Fresh install: record baseline silently so we don't prompt immediately.
      writeStorage(LAST_KNOWN_KEY, remoteTimestamp);
      if (manual) showStatusToast('You are on the latest version.');
      return { status: 'initialized', timestamp: remoteTimestamp };
    }

    const storedMs = Date.parse(storedTimestamp);
    const isNewer = !Number.isFinite(storedMs) || remoteMs > storedMs;
    if (!isNewer) {
      if (manual) showStatusToast('You are on the latest version.');
      return { status: 'up-to-date', timestamp: remoteTimestamp };
    }

    const dismissedTimestamp = readStorage(DISMISSED_KEY);
    if (!manual && dismissedTimestamp === remoteTimestamp) {
      return { status: 'dismissed', timestamp: remoteTimestamp };
    }

    showUpdateBanner({
      timestamp: remoteTimestamp,
      url: asset.browser_download_url,
    });
    return {
      status: 'update-available',
      timestamp: remoteTimestamp,
      url: asset.browser_download_url,
    };
  } catch {
    if (manual) showStatusToast('Offline — unable to check for updates.');
    return { status: 'offline' };
  } finally {
    if (timer) clearTimeout(timer);
    inFlight = false;
  }
}

window.checkVellumUpdates = (manual = true) => checkUpdates({ manual });

if (detectNativePlatform()) {
  setTimeout(() => {
    void checkUpdates({ manual: false });
  }, CHECK_DELAY_MS);
}
