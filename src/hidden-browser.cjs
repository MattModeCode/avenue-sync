'use strict';

// The app's browser windows besides its own UI: the sign-in windows and the page reader's. None is ever shown,
// except a sign-in window the person asks to see. Electron is injected so main.cjs stays thin.

const { SITES, onSite, navigationAllowed } = require('./sites.cjs');

// Where a sign-in window the person can see may go: the site itself, McMaster, and Microsoft's sign-in pages.
// Only top-level navigation is checked, so the pages' scripts and styles from asset hosts still load.
const MICROSOFT_LOGIN_HOSTS = Object.freeze(['login.microsoftonline.com', 'login.microsoft.com', 'login.live.com']);

function shownWindowAllows(site, url) {
  if (!navigationAllowed(url)) return false;
  const { hostname } = new URL(url);
  if (MICROSOFT_LOGIN_HOSTS.includes(hostname) || hostname === 'mcmaster.ca' || hostname.endsWith('.mcmaster.ca')) return true;
  return Boolean(SITES[site]) && onSite(SITES[site], url);
}

// True when the URL is https on exactly `host`.
function isOnHost(url, host) {
  try { const parsed = new URL(url); return parsed.protocol === 'https:' && parsed.hostname === host; } catch { return false; }
}

function createHiddenBrowser({ BrowserWindow, session, log = () => {} }) {
  const hardened = new Set();
  const pageWindows = new Map(); // webContents id -> { allows, open: requests not answered yet }

  // will-navigate does not see a frame's first address, and a course page can hold a frame that launches an outside
  // tool. A page window's frames keep to the same rules as the page, and only ever GET.
  function watchPageWindows(partition) {
    const all = { urls: ['*://*/*'] };
    partition.webRequest.onBeforeRequest(all, (details, answer) => {
      const entry = pageWindows.get(details.webContentsId);
      if (!entry) { answer({}); return; }
      // An <object> or <embed> is a frame by another name, and nothing in one is ever read.
      if (details.resourceType === 'object') { answer({ cancel: true }); return; }
      const isFrame = details.resourceType === 'mainFrame' || details.resourceType === 'subFrame';
      const isOwnSite = onSite(SITES.avenue, details.url);
      if (isFrame && (details.method !== 'GET' || (isOwnSite && !entry.allows(details.url)))) { answer({ cancel: true }); return; }
      if (!['media', 'ping', 'webSocket'].includes(details.resourceType)) entry.open.add(details.id);
      answer({});
    });
    const done = (details) => pageWindows.get(details.webContentsId)?.open.delete(details.id);
    partition.webRequest.onCompleted(all, done);
    partition.webRequest.onErrorOccurred(all, done);
  }

  // None of these sites needs camera, microphone, location, devices or notifications, and no page here
  // downloads through the window: Avenue files come through session.fetch,
  // which does not raise will-download. Set once per partition, before any window uses it.
  function partitionSession(name) {
    const partition = session.fromPartition(name);
    if (!hardened.has(name)) {
      partition.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
      partition.setPermissionCheckHandler(() => false);
      partition.setDevicePermissionHandler(() => false);
      partition.on('will-download', (event, item) => {
        event.preventDefault();
        log(`Blocked a download in a background window (${hostOf(item?.getURL?.())}).`, 'error');
      });
      watchPageWindows(partition);
      hardened.add(name);
    }
    return partition;
  }

  // Sign-in passes through hosts that can't be listed in advance, so a hidden window may load any https page.
  // `allows` narrows that, such as for a window the person can see.
  function guard(contents, allows = navigationAllowed) {
    const block = (event, url) => {
      if (allows(url)) return;
      event.preventDefault();
      if (navigationAllowed(url)) log(`A background window was kept off ${hostOf(url)}.`, 'error');
    };
    contents.on('will-navigate', block);
    contents.on('will-redirect', block);
    // Sign-in popups and "open in new window" links stay inside the same window.
    contents.setWindowOpenHandler(({ url }) => {
      if (allows(url)) void contents.loadURL(url).catch(() => {});
      return { action: 'deny' };
    });
  }

  function hiddenWindow(partitionName, options = {}, allows) {
    const window = new BrowserWindow({
      show: false, width: 1100, height: 820, ...options,
      webPreferences: {
        session: partitionSession(partitionName), sandbox: true, contextIsolation: true, nodeIntegration: false,
        // Chromium throttles timers in hidden windows, and sign-in pages depend on them.
        backgroundThrottling: false,
      },
    });
    guard(window.webContents, allows);
    return window;
  }

  // The window SignIn drives, in the shape session-manager.cjs expects.
  function createSignInWindow({ site, partition, url, title }) {
    let shown = false;
    const allows = (target) => (shown ? shownWindowAllows(site, target) : navigationAllowed(target));
    const window = hiddenWindow(partition, { title: title || `Sign in to ${site}` }, allows);
    const contents = window.webContents;
    const closedListeners = new Set();
    window.on('closed', () => { for (const listener of closedListeners) listener(); });
    return {
      ready: window.loadURL(url).catch(() => {}),
      // With `host`, the script (one that carries a password) runs only if the page is on that host right now.
      // false means the script never ran (gone, still loading, wrong host), so nothing was typed.
      execute(fn, argument, { host } = {}) {
        if (window.isDestroyed() || contents.isLoadingMainFrame()) return Promise.resolve(false);
        if (host && !isOnHost(contents.getURL(), host)) {
          log(`Sign-in for ${site}: the page left ${host}, so nothing was filled.`, 'error');
          return Promise.resolve(false);
        }
        return contents.executeJavaScript(`(${fn.toString()})(${JSON.stringify(argument ?? null)})`, true);
      },
      navigate: (target) => (window.isDestroyed() ? Promise.resolve() : contents.loadURL(target).catch(() => {})),
      show() { if (!window.isDestroyed()) { shown = true; window.show(); window.focus(); } },
      destroy() { if (!window.isDestroyed()) window.destroy(); },
      isDestroyed: () => window.isDestroyed(),
      onClosed(listener) { closedListeners.add(listener); },
    };
  }

  // A window that only reads pages on the signed-in session. It is silent, and it may not leave `allows`.
  function createPageWindow(partition, allows) {
    const window = hiddenWindow(partition, { title: 'Avenue page' }, (url) => navigationAllowed(url) && allows(url));
    window.webContents.setAudioMuted(true);
    // Nobody clicks here, so a new window is only ever the page's own doing, and it would replace what is being read.
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    const { id } = window.webContents;
    const open = new Set();
    pageWindows.set(id, { allows, open });
    window.on('closed', () => pageWindows.delete(id));
    window.isFetching = () => open.size > 0;
    return window;
  }

  return { createSignInWindow, createPageWindow, partitionSession };
}

function hostOf(url) {
  try { return new URL(url).hostname || 'unknown host'; } catch { return 'unknown host'; }
}

module.exports = { createHiddenBrowser, shownWindowAllows };
