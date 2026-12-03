'use strict';

// Raised when a request lands on a sign-in page instead of the content asked for. Code checks `error.expired`. The message must
// not look like "failed with 4xx": Avenue's crawler treats that as a route that is simply not offered.
class SessionExpired extends Error {
  constructor(siteTitle, message = `The ${siteTitle} session ended during the sync.`) {
    super(message);
    this.name = 'SessionExpired';
    this.siteTitle = siteTitle;
    this.expired = true;
  }
}

module.exports = { SessionExpired };
