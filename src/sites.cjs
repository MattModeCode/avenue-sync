'use strict';

// The one site Avenue Sync talks to: McMaster's Avenue to Learn (D2L), signed in through McMaster's Microsoft account.
const PARTITION = 'persist:avenue-sync';

const SITES = Object.freeze({
  avenue: Object.freeze({
    id: 'avenue', title: 'Avenue', partition: PARTITION,
    home: 'https://avenue.cllmcmaster.ca/d2l/home',
    hosts: ['avenue.cllmcmaster.ca', 'avenue.mcmaster.ca'],
  }),
});

// True when the URL is on the site itself rather than a sign-in hop.
function onSite(site, url) {
  try {
    const { protocol, hostname } = new URL(url);
    return protocol === 'https:' && site.hosts.some((host) => hostname === host || hostname.endsWith(`.${host}`));
  } catch { return false; }
}

// Sign-in passes through hosts we can't list in advance, so any https page may load.
function navigationAllowed(url) {
  try { return new URL(url).protocol === 'https:'; } catch { return false; }
}

module.exports = { PARTITION, SITES, onSite, navigationAllowed };
