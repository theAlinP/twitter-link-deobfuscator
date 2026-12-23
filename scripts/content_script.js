"use strict";


/**
 * The namespace that will contain all the methods and properties
 * @namespace TLD
 * @property {boolean|undefined} enabled - Undefined until the first setting
 * is applied. Keep incoming URL pairs during startup without editing links.
 * @property {number} cleanedLinks - Number of cleaned links and cards
 */
var TLD = TLD || {};
//console.log(TLD);    // for debugging


/**
 * A function that communicates with the background script {@link boolean}
 * @method notifyBackgroundScript
 * @memberof TLD
 * @param {object} message - The message to be sent to the background script
 */
TLD.notifyBackgroundScript = function(message) {
  let sending = browser.runtime.sendMessage(message);
  sending.then(TLD.handleResponse, TLD.handleError);    // a response is received from the background script only if sendResponse is used
};


/**
 * A function that handles the responses coming from the background script
 * @method handleResponse
 * @memberof TLD
 * @param {object} message - The response received from the background script
 * after sending it a message from TLD.notifyBackgroundScript()
 * @param {string} message.response - The contents of the response
 */
/*TLD.handleResponse = function(message) {
  console.log("Response from the background script:");    // for debugging
  console.log(message);    // for debugging
};*/    // for debugging
TLD.handleResponse = function() {};


/**
 * A function that handles any messaging errors
 * @method handleError
 * @memberof TLD
 * @param {object} error - An object as defined by the browser
 */
TLD.handleError = function(error) {
  //console.error(error);    // for debugging
  console.error(`Error: ${error.message}`);
};


/**
 * A function that sends a message to the background script to increase the
 * badge number shown on top of the icon
 * @method increaseBadgeNumber
 * @memberof TLD
 */
TLD.increaseBadgeNumber = function() {
  TLD.cleanedLinks += 1;
  TLD.notifyBackgroundScript({setBadge: (TLD.cleanedLinks).toString()});    // send a message to the background script to update the badge number
};


/**
 * Validate a complete HTTP(S) destination without guessing missing parts.
 * @method getExpandedURL
 * @memberof TLD
 * @param {string} candidate - The link title or expanded URL entity
 * @param {boolean} fromEntity - Whether the source supplies a complete URL
 * @returns {string|null} - The destination, if available
 */
TLD.getExpandedURL = function(candidate, fromEntity = false) {
  candidate = candidate.trim();
  if (!/^https?:\/\//i.test(candidate) || /\s/.test(candidate) ||
      (!fromEntity && /…$|\.\.\.$/.test(candidate))) {
    return null;
  }
  try {
    let url = new URL(candidate);
    if (url.hostname !== "t.co" && !url.username && !url.password) {
      return url.href;
    }
  } catch (error) {
    return null;
  }
  return null;
};


TLD.cleanedLinks = 0;
TLD.links = new WeakMap();    // remember reused anchors without keeping them alive
TLD.activeLinks = new Map();    // connected anchors grouped by short URL
TLD.destinations = new Map();    // recent URL entities and title disputes for this document
TLD.maxDestinations = 1000;


/**
 * Limit document history after reconciling a whole batch.
 * @method trimDestinations
 * @memberof TLD
 */
TLD.trimDestinations = function() {
  while (TLD.destinations.size > TLD.maxDestinations) {
    TLD.destinations.delete(TLD.destinations.keys().next().value);
  }
};


/**
 * Undo only a rewrite the page has left in place.
 * @method releaseLink
 * @memberof TLD
 * @param {HTMLAnchorElement} link - The anchor to restore
 * @param {object} state - Its record in TLD.links
 */
TLD.releaseLink = function(link, state) {
  if (state.expanded && link.getAttribute("href") === state.expanded) {
    link.href = state.shortened;
  }
  link.removeAttribute("data-shortened-url");
  state.expanded = null;
};


/**
 * Track the short URL separately from the href written by the add-on.
 * Only the first address observed on a new anchor can use its title.
 * On reuse, even a distinct title may belong to the previous or next post.
 * @method trackLink
 * @memberof TLD
 * @param {Element} link - A possible link from the DOM
 * @param {Set<string>} changed - Short URLs to reconcile after tracking
 */
TLD.trackLink = function(link, changed) {
  if (!(link instanceof HTMLAnchorElement)) {
    return;
  }
  let state = TLD.links.get(link);
  let rawHref = link.getAttribute("href");
  if (!state && rawHref === null) {
    return;
  }
  let first = !state;
  if (first) {
    state = {};
    TLD.links.set(link, state);
  }
  if (state.expanded && rawHref !== state.expanded) {
    TLD.releaseLink(link, state);
  }

  let shortened = null;
  if (link.getRootNode() === document) {
    if (state.expanded) {
      shortened = state.shortened;
    } else if ((link.protocol === "https:" || link.protocol === "http:") &&
        link.hostname === "t.co" && link.pathname !== "/") {
      shortened = link.href;
    }
  }
  if (state.shortened && state.shortened !== shortened) {
    let group = TLD.activeLinks.get(state.shortened);
    if (group?.delete(link) && !group.size) {
      TLD.activeLinks.delete(state.shortened);
    }
    if (state.expanded) {
      TLD.releaseLink(link, state);
    }
    state.title = null;
    state.textLink = false;
  }
  state.shortened = shortened;
  if (!shortened) {
    return;
  }

  let title = TLD.getExpandedURL(link.title);
  if (first) {
    state.title = title;
  } else if (title !== state.title) {
    state.title = null;
  }
  // A card can reuse a text link's node and short URL. Check its current
  // label independently of the badge. Empty text wrappers can be
  // temporary, but media can replace the label entirely.
  let label = link.textContent.trim();
  if (title || label || link.querySelector("img, svg, video")) {
    state.textLink = Boolean(title) || /^(?:https?:\/\/|[^\s./]+\.\S+$)/i.test(label);
  }
  if (!TLD.activeLinks.has(shortened)) {
    TLD.activeLinks.set(shortened, new Set());
  }
  TLD.activeLinks.get(shortened).add(link);
  changed.add(shortened);
};


/**
 * Reconcile evidence for the whole group before filtering labels or
 * writing any links. A past confirmation can disprove a new mapping
 * after eviction or a settings change, but cannot authorize a rewrite.
 * @method uncloakLinks
 * @memberof TLD
 * @param {string} shortened - The exact t.co URL shared by these links
 */
TLD.uncloakLinks = function(shortened) {
  let links = TLD.activeLinks.get(shortened);
  if (!links) {
    return;
  }
  let mapping = TLD.destinations.get(shortened);
  let known = mapping;
  let title;
  let conflictingTitles = mapping === null;
  for (let link of links) {
    let state = TLD.links.get(link);
    let current = TLD.getExpandedURL(link.title);
    if (state.disputed === shortened || (current && title && current !== title)) {
      conflictingTitles = true;
    }
    title = current || title;
    let previous = state.confirmed;
    if (previous?.shortened === shortened) {
      if (known && known.expanded !== previous.expanded) {
        known.expanded = null;
        previous.expanded = null;
      }
      known = known || previous;
    }
  }

  // A fresh group can replace every disputed anchor. A null entry
  // blocks titles until a response supplies the first exact mapping.
  if (!mapping && conflictingTitles) {
    TLD.destinations.set(shortened, null);
  }
  for (let link of links) {
    let state = TLD.links.get(link);
    // Keep the dispute on surviving nodes even after cache eviction.
    if (mapping && state.disputed === shortened) {
      state.disputed = null;
    } else if (!mapping && conflictingTitles) {
      state.disputed = shortened;
    }
    if (known) {
      state.confirmed = known;
    }
    if (state.disputed === shortened || (known && state.title !== known.expanded)) {
      state.title = null;
    }
    // An expired response may veto a conflicting title, but only a
    // matching first title or an intact rewrite can survive eviction.
    let expanded = mapping ? mapping.expanded : state.title;
    if (!mapping && state.expanded && state.expanded === known?.expanded) {
      expanded = state.expanded;
    }
    if (!expanded || !state.textLink) {
      if (state.expanded) {
        TLD.releaseLink(link, state);
      }
      continue;
    }
    if (expanded !== state.expanded) {
      state.expanded = expanded;
      link.setAttribute("data-shortened-url", shortened);
      link.href = expanded;
      if (state.counted !== shortened) {
        state.counted = shortened;
        TLD.increaseBadgeNumber();
      }
    }
  }
};


/**
 * Include the root itself when X inserts or removes a single link.
 * @method collectLinks
 * @memberof TLD
 * @param {Element} root - The subtree to scan
 * @param {Set<HTMLAnchorElement>} links - Anchors found in this batch
 */
TLD.collectLinks = function(root, links) {
  if (root instanceof HTMLAnchorElement) {
    links.add(root);
  }
  for (let link of root.querySelectorAll("a")) {
    links.add(link);
  }
};


/**
 * @method updateLinks
 * @memberof TLD
 * @param {Iterable<Element>} links - Candidates from one scan or mutation batch
 */
TLD.updateLinks = function(links) {
  let changed = new Set();
  for (let link of links) {
    TLD.trackLink(link, changed);
  }
  for (let shortened of changed) {
    TLD.uncloakLinks(shortened);
  }
  TLD.trimDestinations();
};


TLD.linkObserverOptions = {
  childList: true,
  subtree: true,
  attributes: true,
  attributeOldValue: true,
  attributeFilter: ["href", "title"]
};


/**
 * While waiting for the setting or paused, only remember replacements.
 * Otherwise the initial scan could mistake a recycled anchor for a new one.
 * @method noteReplacements
 * @memberof TLD
 * @param {MutationRecord[]} mutations - Changes since the last observer callback
 */
TLD.noteReplacements = function(mutations) {
  // The first title may be set while constructing a new anchor. Adding
  // it to an existing href, even from an absent attribute, is ambiguous.
  let initialHrefs = new Set();
  let removed = new Set();
  for (let {target, attributeName, oldValue, removedNodes} of mutations) {
    if (!TLD.enabled) {
      for (let node of removedNodes) {
        if (node.nodeType === Node.ELEMENT_NODE) {
          TLD.collectLinks(node, removed);
        }
      }
    }
    if (attributeName === "href" && oldValue === null) {
      initialHrefs.add(target);
    }
  }
  // Same-batch moves still have attribute records. Only links that
  // remain detached can change addresses outside observation.
  for (let link of removed) {
    if (link.getRootNode() === document) {
      continue;
    }
    let state = TLD.links.get(link) || {};
    state.title = null;
    TLD.links.set(link, state);
  }
  for (let {target, attributeName, oldValue} of mutations) {
    if (!attributeName || !(target instanceof HTMLAnchorElement)) {
      continue;
    }
    if (attributeName === "title") {
      if ((!oldValue && (initialHrefs.has(target) || !target.hasAttribute("href"))) ||
          TLD.getExpandedURL(oldValue || "") === TLD.getExpandedURL(target.title)) {
        continue;
      }
    } else if (oldValue === null) {
      continue;
    }
    let state = TLD.links.get(target);
    if (attributeName === "href" && state?.expanded === oldValue) {
      // Even writing the same direct URL transfers ownership to X.
      state.expanded = null;
      target.removeAttribute("data-shortened-url");
    }
    if (oldValue !== target.getAttribute(attributeName)) {
      if (!state) {
        TLD.links.set(target, {});
      } else if (attributeName === "title" || !TLD.enabled) {
        state.title = null;
      }
    }
  }
};


TLD.observer = new MutationObserver(mutations => {
  TLD.noteReplacements(mutations);
  if (!TLD.enabled) {
    return;
  }
  let links = new Set();
  for (let mutation of mutations) {
    let {target, type, addedNodes, removedNodes} = mutation;
    if (type === "attributes") {
      links.add(target);
      continue;
    }

    let parent = type === "characterData" ? target.parentElement : target;
    let link = parent?.nodeType === Node.ELEMENT_NODE && parent.closest("a[href]");
    if (link) {
      links.add(link);
    }
    for (let node of [...removedNodes, ...addedNodes]) {
      if (node.nodeType === Node.ELEMENT_NODE) {
        TLD.collectLinks(node, links);
      }
    }
  }
  TLD.updateLinks(links);
});
TLD.observer.observe(document, TLD.linkObserverOptions);


/**
 * Read the setting outside the observer so updates can be handled synchronously.
 * @method setEnabled
 * @memberof TLD
 * @param {boolean} enabled - Whether to watch for shortened links
 */
TLD.setEnabled = function(enabled) {
  enabled = enabled === true;
  if (TLD.enabled === enabled) {
    return;
  }
  TLD.noteReplacements(TLD.observer.takeRecords());
  TLD.observer.disconnect();
  TLD.enabled = enabled;
  if (!enabled) {
    for (let links of TLD.activeLinks.values()) {
      for (let link of links) {
        let state = TLD.links.get(link);
        if (state.expanded) {
          TLD.releaseLink(link, state);
        }
      }
    }
    TLD.activeLinks.clear();
    TLD.destinations.clear();
    TLD.observer.observe(document, TLD.linkObserverOptions);
    return;
  }
  TLD.updateLinks(document.querySelectorAll("a[href]"));
  TLD.observer.observe(document, {
    ...TLD.linkObserverOptions,
    characterData: true
  });
};


browser.runtime.onMessage.addListener(message => {
  if (!message.linkMappings) {
    TLD.increaseBadgeNumber();    // a Twitter Card was cleaned by the background script
    return;
  }
  if (TLD.enabled === false) {
    return;
  }

  // Keep only recent mappings for this document, including those received
  // before the initial storage read completes.
  let changed = new Set();
  for (let [shortened, candidate] of message.linkMappings) {
    let expanded = TLD.getExpandedURL(candidate, true);
    if (!expanded) {
      continue;
    }
    let mapping = TLD.destinations.get(shortened);
    if (!mapping) {
      mapping = {shortened, expanded};
      changed.add(shortened);
    } else if (mapping.expanded && mapping.expanded !== expanded) {
      mapping.expanded = null;
      changed.add(shortened);
    }
    // Refresh even unchanged entries that the page is about to render.
    TLD.destinations.delete(shortened);
    TLD.destinations.set(shortened, mapping);
  }
  if (TLD.enabled) {
    for (let shortened of changed) {
      TLD.uncloakLinks(shortened);
    }
  }
  // Check the whole response for conflicts before evicting older entries.
  TLD.trimDestinations();
});

browser.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "local" && changes.enabled) {
    TLD.setEnabled(changes.enabled.newValue);
  }
});

browser.storage.local.get("enabled")
  .catch(() => browser.storage.local.get("enabled"))    // retry a transient startup failure once
  .then(storedSettings => {
    if (TLD.enabled === undefined) {    // a change may have arrived during the read
      TLD.setEnabled(storedSettings.enabled);
    }
  })
  .catch(error => {
    if (TLD.enabled === undefined) {
      TLD.setEnabled(false);
    }
    TLD.handleError(error);
  });
