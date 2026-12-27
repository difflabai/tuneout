// TuneOut Content Script
// Detects feed pages and replaces them with briefings

(function() {
  'use strict';

  // Determine which site we're on and if it's a feed page
  function detectSite() {
    const host = location.hostname.replace(/^www\./, '');
    const path = location.pathname.replace(/\/$/, '') || '/';

    if (host === 'twitter.com' || host === 'x.com') {
      // Home feed, For You, Following
      if (path === '/' || path === '/home' || path === '/i/trending') return 'twitter';
    }
    if (host === 'reddit.com') {
      // Front page, popular, all
      if (path === '/' || path === '/r/popular' || path === '/r/all') return 'reddit';
    }
    if (host === 'youtube.com') {
      // Home, trending and subscriptions
      if (path === '/' || path === '/feed/trending' || path === '/feed/subscriptions') return 'youtube';
    }
    return null;
  }

  let lastPath;
  let routeVersion = 0;
  let overlay = null;
  let timerInterval = null;

  function closeOverlay() {
    if (!overlay) return;
    clearInterval(timerInterval);
    overlay.remove();
    overlay = null;
    document.documentElement.classList.remove('tuneout-open');
  }

  function syncRoute() {
    if (location.pathname === lastPath) return;
    lastPath = location.pathname;
    const version = ++routeVersion;
    closeOverlay();
    const site = detectSite();
    if (!site) return;

    chrome.runtime.sendMessage({ type: 'CHECK_ENABLED', site }, (resp) => {
      if (chrome.runtime.lastError || !resp?.enabled) return;
      // A later navigation (even back to this path) owns the next briefing.
      if (version !== routeVersion || location.pathname !== lastPath) return;
      replaceFeed(site);
    });
  }

  function start() {
    // Watch every matched document, including posts and videos. History API
    // changes need not mutate the DOM, so a MutationObserver can miss them.
    if (window.navigation) {
      window.navigation.addEventListener('currententrychange', syncRoute);
    } else {
      window.addEventListener('popstate', syncRoute);
      setInterval(syncRoute, 500);
    }
    chrome.storage.onChanged.addListener((changes, area) => {
      const change = changes.disabledSites;
      const site = detectSite();
      if (area !== 'local' || !change || !site) return;
      if (!!change.oldValue?.includes(site) === !!change.newValue?.includes(site)) return;
      lastPath = undefined;
      syncRoute();
    });
    syncRoute();
  }

  function replaceFeed(site) {
    const view = document.createElement('div');
    view.id = 'tuneout-overlay';
    view.innerHTML = buildUI(site);
    overlay = view;
    document.documentElement.appendChild(view);
    document.documentElement.classList.add('tuneout-open');

    const timer = view.querySelector('#tuneout-timer');
    let seconds = 0;
    timerInterval = setInterval(() => {
      timer.textContent = ++seconds;
    }, 1000);

    view.querySelector('#tuneout-proceed').addEventListener('click', () => {
      const message = seconds < 10
        ? "You've been here less than 10 seconds. Open the feed anyway?"
        : 'Open the algorithmic feed?';
      if (confirm(message)) closeOverlay();
    });

    const input = view.querySelector('#tuneout-intent');
    input.addEventListener('keydown', event => {
      if (event.key !== 'Enter' || !input.value.trim()) return;
      event.preventDefault();
      showIntentConfirm(view, input.value.trim(), site);
    });

    chrome.runtime.sendMessage({ type: 'GET_BRIEFING', site }, resp => {
      const error = chrome.runtime.lastError || resp?.error;
      if (overlay !== view) return;
      if (error || !resp) {
        const summary = view.querySelector('#tuneout-summary');
        summary.classList.add('tuneout-error');
        summary.textContent = 'Could not load your briefing. Please try again later.';
        return;
      }
      renderBriefing(view, resp.items, resp.summary);
    });
  }

  function getGreeting() {
    const hour = new Date().getHours();
    if (hour < 12) return 'Good morning';
    if (hour < 17) return 'Good afternoon';
    return 'Good evening';
  }

  function getSiteName(site) {
    return { twitter: 'Twitter/X', reddit: 'Reddit', youtube: 'YouTube' }[site] || site;
  }

  function formatDate() {
    return new Date().toLocaleDateString('en-US', {
      weekday: 'long', year: 'numeric', month: 'long', day: 'numeric'
    });
  }

  function buildUI(site) {
    const siteName = getSiteName(site);
    return `
      <div class="tuneout-container">
        <header class="tuneout-header">
          <div class="tuneout-logo">
            <svg width="32" height="32" viewBox="0 0 32 32" fill="none">
              <rect width="32" height="32" rx="8" fill="#1a1a2e"/>
              <path d="M8 12h16M8 16h12M8 20h14" stroke="#00d4aa" stroke-width="2" stroke-linecap="round"/>
              <circle cx="24" cy="10" r="4" fill="#00d4aa" opacity="0.3"/>
            </svg>
            <span class="tuneout-wordmark">TuneOut</span>
          </div>
          <div class="tuneout-date">${formatDate()}</div>
        </header>

        <main class="tuneout-main">
          <section class="tuneout-greeting">
            <h1>${getGreeting()}.</h1>
            <p class="tuneout-intercept-msg">
              You opened <strong>${siteName}</strong>. Before the algorithm decides what you see, take a moment.
            </p>
          </section>

          <section class="tuneout-intent">
            <label for="tuneout-intent">What did you come here to do?</label>
            <input type="text" id="tuneout-intent"
                   placeholder="e.g. Check messages from a friend, look up a specific topic..."
                   autocomplete="off" />
            <p class="tuneout-intent-hint">
              If you have a specific purpose, type it and press Enter. If you were just going to scroll... read your briefing instead.
            </p>
          </section>

          <section class="tuneout-briefing">
            <h2>Your Briefing</h2>
            <div id="tuneout-summary" class="tuneout-summary">
              <div class="tuneout-loading">
                <div class="tuneout-spinner"></div>
                <span>Fetching your briefing...</span>
              </div>
            </div>
            <div id="tuneout-items" class="tuneout-items"></div>
          </section>

          <section class="tuneout-why">
            <details>
              <summary>Why am I seeing this?</summary>
              <div class="tuneout-why-content">
                <p><strong>Algorithmic feeds are prompt injection attacks on your brain.</strong>
                They exploit empathy, curiosity, and outrage to keep you scrolling.
                The more empathetic you are, the more vulnerable you are.</p>
                <p>TuneOut replaces the feed with a briefing from RSS sources.
                Same trigger (opening ${siteName}), different reward (information you chose vs. information chosen to manipulate you).</p>
                <p>You're not missing anything important. If something matters, it'll reach you through people, not algorithms.</p>
              </div>
            </details>
          </section>
        </main>

        <footer class="tuneout-footer">
          <button id="tuneout-proceed" class="tuneout-proceed-btn">
            Show the feed anyway
          </button>
          <p class="tuneout-proceed-note">
            You've been here <span id="tuneout-timer">0</span> seconds. The average scroll session is 30 minutes.
          </p>
        </footer>
      </div>
    `;
  }

  function renderBriefing(view, items, summary) {
    const summaryEl = view.querySelector('#tuneout-summary');
    const itemsEl = view.querySelector('#tuneout-items');
    summaryEl.replaceChildren();

    function addText(parent, tag, text, className = '') {
      const element = document.createElement(tag);
      element.className = className;
      element.textContent = text;
      parent.appendChild(element);
    }

    if (summary) {
      for (const paragraph of summary.split('\n\n')) {
        if (paragraph.trim()) addText(summaryEl, 'p', paragraph.trim());
      }
    } else {
      addText(summaryEl, 'p', 'Headlines from your RSS sources.', 'tuneout-no-summary');
    }

    for (const item of items || []) {
      let url;
      try {
        url = new URL(item.link);
      } catch {
        continue;
      }
      if (!['https:', 'http:'].includes(url.protocol)) continue;
      const link = document.createElement('a');
      link.href = url.href;
      link.className = 'tuneout-item';
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      addText(link, 'span', item.source, 'tuneout-item-source');
      addText(link, 'span', item.title, 'tuneout-item-title');
      if (item.description) addText(link, 'span', item.description, 'tuneout-item-desc');
      itemsEl.appendChild(link);
    }
    if (!itemsEl.childElementCount) {
      addText(itemsEl, 'p', 'No headlines available. Please try again later.', 'tuneout-no-items');
    }
  }

  function showIntentConfirm(view, intent, site) {
    const section = view.querySelector('.tuneout-intent');
    section.innerHTML = `
      <div class="tuneout-intent-confirm">
        <p>Your intention: <strong></strong></p>
        <p>Go do that specific thing. Skip the feed. Come back here when you're done.</p>
        <button class="tuneout-intent-go">Go to ${getSiteName(site)} with intention</button>
      </div>
    `;
    section.querySelector('strong').textContent = intent;
    const go = section.querySelector('button');
    go.addEventListener('click', closeOverlay);
    go.focus();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  } else {
    start();
  }
})();
