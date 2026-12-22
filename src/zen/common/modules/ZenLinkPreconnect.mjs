// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

/**
 * Opens a connection to a link's site while the pointer rests on the link.
 *
 * Gecko only connects on mousedown, so the first click to a new site still
 * waits for most of DNS, TCP and TLS. People rest on a link well before they
 * press, which is enough time to finish them. Nothing is requested: only the
 * connection is opened, and Necko drops it if it isn't used.
 *
 * network.http.speculative-parallel-limit = 0 (the "disable pre-fetching"
 * setting of extensions such as uBlock Origin) turns this off too.
 */

const REST_MS_PREF = "zen.links.preconnect-hover-ms";
// Necko closes an unused speculative connection after a few seconds.
const REPEAT_MS = 5000;
const MAX_REMEMBERED_SITES = 32;

export class ZenLinkPreconnect {
  #window;
  #connect;
  #timer = 0;
  #recent = new Map();

  /**
   * @param {Window} window The browser window.
   * @param {(uri: nsIURI, window: Window) => void} connect Opens the connection.
   */
  constructor(window, connect) {
    this.#window = window;
    this.#connect = connect;
    window.addEventListener("OverLink", this);
    window.addEventListener(
      "unload",
      () => {
        this.#cancel();
        window.removeEventListener("OverLink", this);
      },
      { once: true },
    );
  }

  #cancel() {
    this.#window.clearTimeout(this.#timer);
    this.#timer = 0;
  }

  handleEvent(event) {
    this.#cancel();
    const url = event.detail?.url;
    if (!url || !/^https?:/i.test(url)) {
      return;
    }
    const restMs = Services.prefs.getIntPref(REST_MS_PREF, 0);
    if (restMs <= 0) {
      return;
    }
    this.#timer = this.#window.setTimeout(() => {
      this.#timer = 0;
      this.#preconnect(url);
    }, restMs);
  }

  #preconnect(url) {
    let uri;
    try {
      uri = Services.io.newURI(url);
    } catch {
      return;
    }
    // Containers and private windows have their own connections, and the
    // selected tab decides which ones are used.
    const site = `${this.#window.gBrowser.contentPrincipal.originSuffix}|${uri.prePath}`;
    const now = Date.now();
    if (now - (this.#recent.get(site) ?? -Infinity) < REPEAT_MS) {
      return;
    }
    this.#recent.delete(site);
    this.#recent.set(site, now);
    if (this.#recent.size > MAX_REMEMBERED_SITES) {
      this.#recent.delete(this.#recent.keys().next().value);
    }
    this.#connect(uri, this.#window);
  }
}
