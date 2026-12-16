'use strict';

// Reads an Avenue page the way a person sees it. D2L builds much of a page with scripts and web components, so the
// HTML alone often holds no content: the page is opened in a window that is never shown, and its text and links are
// taken once it stops changing. The window only looks. It never clicks, and it may not leave the allowed addresses.
const LOAD_MS = 30 * 1000;
const SETTLE_MS = 20 * 1000;
const POLL_MS = 400;
const STEADY_POLLS = 4;
const PATIENT_POLLS = 20; // a frame still blank, or a request still open, after this long without a change is not waited for
const SCRIPT_MS = 5 * 1000;

// Runs inside the page. Walks what is rendered, through shadow roots, slots and same-site frames.
/* global document, getComputedStyle, location */
function collect() {
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'HEAD', 'LINK', 'META']);
  const links = [];
  const seen = new Set();
  let out = '';
  let busy = 0;
  let blank = 0;
  const add = (text, address) => {
    let href;
    try { href = new URL(address, document.baseURI).href; } catch { return; }
    if (!/^https?:/.test(href) || href.split('#')[0] === location.href.split('#')[0] || seen.has(href)) return;
    seen.add(href);
    links.push({ text: text.replace(/\s+/g, ' ').trim().slice(0, 200), url: href });
  };
  const visit = (node) => {
    if (node.nodeType === 3) { out += node.nodeValue.replace(/\s+/g, ' '); return; }
    if (node.nodeType !== 1 && node.nodeType !== 11 && node.nodeType !== 9) return;
    let block = false;
    if (node.nodeType === 1) {
      const tag = node.tagName.toUpperCase();
      if (SKIP.has(tag) || node.hidden || node.getAttribute('aria-hidden') === 'true') return;
      const style = node.ownerDocument.defaultView.getComputedStyle(node);
      if (style.display === 'none') return;
      if (/SKELETON|LOADING-SPINNER/.test(tag) || node.hasAttribute('skeleton')) busy += 1;
      if (tag === 'BR') { out += '\n'; return; }
      block = !/^(inline|contents)/.test(style.display) && tag !== 'TD' && tag !== 'TH';
      if (block) out += '\n';
      const address = node.getAttribute('href') || (/^(I?FRAME|VIDEO|AUDIO|SOURCE|EMBED)$/.test(tag) ? node.getAttribute('src') : tag === 'OBJECT' ? node.getAttribute('data') : null);
      const label = node.getAttribute('aria-label') || node.getAttribute('title') || '';
      const start = out.length;
      if (tag === 'IMG' && node.alt) out += `[${node.alt}]`;
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(tag) && node.type !== 'hidden' && node.type !== 'password') out += node.type === 'checkbox' || node.type === 'radio' ? (node.checked ? '[x] ' : '[ ] ') : (tag === 'SELECT' ? (node.selectedOptions[0]?.text || '') : '');
      else if (/^I?FRAME$/.test(tag)) {
        try {
          const inner = node.contentDocument;
          if (inner) {
            const before = out.length;
            visit(inner);
            // Avenue's newer pages are an app inside a frame, which is blank until its scripts have run.
            if (node.clientHeight > 50 && out.length === before) blank += 1;
          }
        } catch { /* another site's frame */ }
      }
      else if (tag === 'SLOT' && node.assignedNodes().length) node.assignedNodes().forEach(visit);
      else (node.shadowRoot || node).childNodes.forEach(visit);
      if (address) add(out.slice(start) || label, address);
      if (tag === 'TD' || tag === 'TH') out += ' | ';
      if (block) out += '\n';
      return;
    }
    node.childNodes.forEach(visit);
  };
  if (document.body) visit(document.body);
  return {
    title: document.title, url: location.href, busy, blank, links,
    text: out.replace(/[ \t ]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim(),
  };
}

function within(promise, ms) {
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('The page did not answer.')), ms); });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

// openWindow(allows) gives a hidden window on the signed-in session, with isFetching().
// One page at a time, so an assistant asking for
// twenty pages cannot open twenty windows.
function createPageReader({ openWindow, loadMs = LOAD_MS, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), now = Date.now }) {
  let queue = Promise.resolve();
  // until(page) keeps a page open for something that appears late, such as a player's address.
  async function read(url, allows, until = () => true) {
    const window = openWindow(allows);
    try {
      let timer;
      const late = new Promise((resolve) => { timer = setTimeout(resolve, loadMs); });
      // A frame that never loads must not hide the rest of the page, so a late or aborted load is still read.
      await Promise.race([window.loadURL(url).catch(() => {}), late]).finally(() => clearTimeout(timer));
      const deadline = now() + SETTLE_MS;
      let last = null;
      let steady = 0;
      let page;
      let complete = false;
      // A navigation that was refused or never answered leaves no page, and a script sent to it never comes back.
      if (!window.webContents.getURL()) throw new Error('The page did not open.');
      do {
        page = await within(window.webContents.executeJavaScript(`(${collect.toString()})()`, true), SCRIPT_MS);
        // The browser's own error page appears a moment after the load has failed.
        if (page.url.startsWith('chrome-error:')) throw new Error('The page did not open.');
        steady = page.text === last && !page.busy ? steady + 1 : 0;
        last = page.text;
        // Text that stands still while the page is fetching something is not the whole page yet.
        complete = steady >= STEADY_POLLS && !page.blank && !window.isFetching() && until(page);
        if (complete || (steady >= PATIENT_POLLS && until(page))) break;
        await sleep(POLL_MS);
      } while (now() < deadline);
      const { busy, blank, ...rest } = page;
      return { ...rest, complete };
    } finally { if (!window.isDestroyed()) window.destroy(); }
  }
  return {
    read(url, allows, until) {
      const run = queue.then(() => read(url, allows, until));
      queue = run.catch(() => {});
      return run;
    },
  };
}

module.exports = { createPageReader, collect };
