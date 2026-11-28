// ==UserScript==
// @name         No Critics
// @namespace    no-movie-critics
// @version      1.1.0
// @description  Ignore your least favorite chatters during dedicated movie time.
// @author       just4uni-dev
// @license      MIT
// @homepageURL  https://github.com/just4uni-dev/shut-up-critics
// @supportURL   https://github.com/just4uni-dev/shut-up-critics/issues
// @downloadURL  https://raw.githubusercontent.com/just4uni-dev/shut-up-critics/main/no-critics.user.js
// @updateURL    https://raw.githubusercontent.com/just4uni-dev/shut-up-critics/main/no-critics.user.js
// @match        https://destiny.gg/embed/chat*
// @match        https://*.destiny.gg/embed/chat*
// @run-at       document-end
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_addValueChangeListener
// @grant        GM_registerMenuCommand
// ==/UserScript==

(function () {
  'use strict';

  const STORAGE_KEY = 'no-movie-critics.settings.v2';
  const LEGACY_KEY = 'no-movie-critics.settings.v1';
  const LIVE_URL = 'wss://live.destiny.gg';
  const MESSAGE_SELECTOR = '.msg-chat[data-username]';
  const SINGLE_EMBED_GRACE_MS = 2000;
  const SUSPEND_AFTER_MS = 45000;
  const CONNECT_TIMEOUT_MS = 15000;
  const WATCHED_EVENTS = new Set(['dggApi:embeds', 'dggApi:streamInfo']);

  function defaults() {
    return { version: 2, enabled: true, users: [] };
  }

  function parseUsers(text) {
    const users = text.split(/[\s,;]+/).filter(Boolean);
    const invalid = users.find((username) => !/^\w{3,20}$/.test(username));
    if (invalid) throw new Error(`Invalid username: ${invalid}. Use 3-20 letters, digits, or underscores.`);
    return [...new Set(users.map((username) => username.toLowerCase()))];
  }

  function validateSettings(value) {
    if (!value || ![1, 2].includes(value.version) || typeof value.enabled !== 'boolean' ||
        !Array.isArray(value.users) || !value.users.every((user) => typeof user === 'string')) {
      throw new Error('Invalid saved movie list. Edit the list to save a clean copy.');
    }
    return { version: 2, enabled: value.enabled, users: parseUsers(value.users.join('\n')) };
  }

  function parseEmbeds(value) {
    if (!Array.isArray(value) || value.length > 100) throw new Error('Invalid embed list');
    const identities = value.map((entry) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('Invalid embed');
      const platform = entry.platform;
      const mediaId = entry.id;
      if (typeof platform !== 'string' || !/^[a-z0-9_-]{1,32}$/i.test(platform) ||
          typeof mediaId !== 'string' || !mediaId.trim() || mediaId.length > 256 || /[\x00-\x1f\x7f]/.test(mediaId)) {
        throw new Error('Invalid embed identity');
      }
      const normalized = platform.toLowerCase();
      const identifier = entry.mediaItem?.identifier;
      if (identifier && (identifier.platform !== platform || identifier.mediaId !== mediaId)) throw new Error('Conflicting embed identity');
      return `${normalized}/${normalized === 'youtube' ? mediaId : mediaId.toLowerCase()}`;
    });
    return [...new Set(identities)];
  }

  function parseStreamInfo(value) {
    const streams = value?.streams;
    if (!streams || typeof streams !== 'object' || Array.isArray(streams) || !Object.keys(streams).length) {
      throw new Error('Invalid stream state');
    }
    const entries = Object.values(streams);
    if (!entries.every((entry) => entry === null ||
        (typeof entry === 'object' && !Array.isArray(entry) && typeof entry.live === 'boolean'))) {
      throw new Error('Invalid stream status');
    }
    return entries.some((entry) => entry?.live === true);
  }

  class MovieDetector {
    constructor() {
      this.disconnect();
    }

    disconnect() {
      this.connected = false;
      this.live = null;
      this.embeds = null;
      this.errors = new Set();
      this.candidate = null;
      this.candidateSince = null;
      this.candidateDelayMs = SINGLE_EMBED_GRACE_MS;
    }

    connect() {
      this.disconnect();
      this.connected = true;
    }

    get ready() {
      return this.live !== null && this.embeds !== null && this.errors.size === 0;
    }

    receive(message, now = Date.now()) {
      if (!this.connected || !message || !WATCHED_EVENTS.has(message.type)) return this.state(now);
      let collapsed = false;
      try {
        if (message.type === 'dggApi:streamInfo') this.live = parseStreamInfo(message.data);
        else {
          const nextEmbeds = parseEmbeds(message.data);
          collapsed = this.ready && this.live === false && this.embeds.length > 1 &&
            nextEmbeds.length === 1 && this.embeds.includes(nextEmbeds[0]);
          this.embeds = nextEmbeds;
        }
        this.errors.delete(message.type);
      } catch {
        this.errors.add(message.type);
      }
      const current = this.state(now);
      if (collapsed && current.reason === 'checking') {
        this.candidateDelayMs = 0;
        return this.state(now);
      }
      return current;
    }

    state(now) {
      const inactive = (reason) => {
        this.candidate = null;
        this.candidateSince = null;
        this.candidateDelayMs = SINGLE_EMBED_GRACE_MS;
        return { active: false, source: 'none', reason };
      };
      if (!this.connected) return inactive('disconnected');
      if (this.errors.size) return inactive('invalid');
      if (this.live === null) return inactive('waiting');
      if (this.live) return inactive('stream-live');
      if (this.embeds === null) return inactive('waiting');
      if (this.embeds.length !== 1) return inactive('chat');
      if (this.candidate !== this.embeds[0] || now < this.candidateSince) {
        this.candidate = this.embeds[0];
        this.candidateSince = now;
        this.candidateDelayMs = SINGLE_EMBED_GRACE_MS;
      }
      if (now - this.candidateSince < this.candidateDelayMs) return { active: false, source: 'none', reason: 'checking' };
      return { active: true, source: 'inferred', reason: 'single-embed' };
    }
  }

  class LiveMonitor {
    constructor({
      createSocket,
      onState,
      now = Date.now,
      isOnline = () => globalThis.navigator?.onLine !== false,
      every = (callback, delay) => globalThis.setInterval(callback, delay),
      cancelEvery = (handle) => globalThis.clearInterval(handle),
    }) {
      this.createSocket = createSocket;
      this.onState = onState;
      this.now = now;
      this.isOnline = isOnline;
      this.every = every;
      this.cancelEvery = cancelEvery;
      this.detector = new MovieDetector();
      this.socket = null;
      this.timer = null;
      this.stopped = true;
      this.retryAt = 0;
      this.attempts = 0;
      this.lastTickAt = null;
      this.connectedAt = null;
      this.lastPublished = '';
    }

    publish() {
      const state = this.isOnline()
        ? this.detector.state(this.now())
        : { active: false, source: 'none', reason: 'offline' };
      const serialized = JSON.stringify(state);
      if (serialized !== this.lastPublished) {
        this.lastPublished = serialized;
        this.onState(state);
      }
    }

    start() {
      if (!this.stopped) return;
      this.stopped = false;
      this.lastTickAt = this.now();
      this.connect();
      this.publish();
      this.timer = this.every(() => this.tick(), 1000);
    }

    connect() {
      if (this.stopped || this.socket || !this.isOnline()) return;
      let socket;
      try {
        socket = this.createSocket();
      } catch {
        this.retryAt = this.now() + Math.min(30000, 1000 * 2 ** this.attempts++);
        this.publish();
        return;
      }
      this.socket = socket;
      this.connectedAt = this.now();
      this.publish();
      socket.addEventListener('open', () => {
        if (this.socket !== socket) return;
        if (this.expired(this.now()) || !this.isOnline()) { this.fail(socket); return; }
        this.detector.connect();
        this.publish();
      });
      socket.addEventListener('message', (event) => {
        if (this.socket !== socket || !this.detector.connected) return;
        const now = this.now();
        if (this.expired(now) || !this.isOnline()) {
          this.fail(socket);
          return;
        }
        try {
          if (typeof event.data !== 'string') throw new Error('Unexpected frame');
          this.detector.receive(JSON.parse(event.data), now);
        } catch {
          this.fail(socket);
          return;
        }
        if (this.detector.ready) this.attempts = 0;
        this.publish();
      });
      socket.addEventListener('close', () => this.fail(socket));
      socket.addEventListener('error', () => this.fail(socket));
    }

    fail(socket) {
      if (this.socket !== socket) return;
      this.socket = null;
      this.connectedAt = null;
      this.detector.disconnect();
      this.retryAt = this.now() + Math.min(30000, 1000 * 2 ** this.attempts++);
      try { socket.close(); } catch {}
      this.publish();
    }

    expired(now) {
      return (this.lastTickAt !== null && (now < this.lastTickAt || now - this.lastTickAt > SUSPEND_AFTER_MS)) ||
        (!this.detector.ready && this.connectedAt !== null && now - this.connectedAt >= CONNECT_TIMEOUT_MS);
    }

    tick() {
      if (this.stopped) return;
      const now = this.now();
      if (this.socket && (this.expired(now) || !this.isOnline())) this.fail(this.socket);
      else if (this.lastTickAt !== null && now < this.lastTickAt) this.retryAt = now;
      this.lastTickAt = now;
      if (!this.socket && this.isOnline() && now >= this.retryAt) this.connect();
      this.publish();
    }

    stop() {
      this.stopped = true;
      if (this.timer !== null) this.cancelEvery(this.timer);
      this.timer = null;
      const socket = this.socket;
      this.socket = null;
      this.detector.disconnect();
      try { socket?.close(); } catch {}
      this.publish();
    }
  }

  function markMessages(root, users) {
    const mark = (element) => element.toggleAttribute('data-nmc-ignore', users.has(element.getAttribute('data-username').toLowerCase()));
    if (root.matches?.(MESSAGE_SELECTOR)) mark(root);
    root.querySelectorAll?.(MESSAGE_SELECTOR).forEach(mark);
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { defaults, parseUsers, validateSettings, parseEmbeds, parseStreamInfo, MovieDetector, LiveMonitor, markMessages, SINGLE_EMBED_GRACE_MS, SUSPEND_AFTER_MS, CONNECT_TIMEOUT_MS };
    return;
  }

  function startBrowser() {
    let settings;
    let savedError = '';
    try {
      const current = GM_getValue(STORAGE_KEY, null);
      const legacy = current === null ? GM_getValue(LEGACY_KEY, null) : null;
      settings = validateSettings(current ?? legacy ?? defaults());
      if (current === null && legacy !== null) GM_setValue(STORAGE_KEY, settings);
    } catch (error) {
      settings = { ...defaults(), enabled: false };
      savedError = error.message;
    }
    let users = new Set(settings.users);
    let mode = { active: false, source: 'none', reason: 'disconnected' };
    let monitor = null;
    let host;
    let ui;
    let toolbarButton;
    let dirty = false;
    let draftTimer;
    let noticeTimer;

    const ICON_SVG = '<svg class="btn-icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M3.5 9.5h17M8.5 4.5l-2 5M13.5 4.5l-2 5M18 4.5l-2 5"/></svg>';
    const style = document.createElement('style');
    style.textContent = `
      html[data-nmc-active] .msg-chat[data-nmc-ignore] { display: none !important; }
      #nmc-toolbar-btn, #nmc-user-action { background: transparent; border: .35em solid transparent; padding: 0; color: #dedede; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; text-decoration: none; box-sizing: border-box; }
      #nmc-toolbar-btn .btn-icon, #nmc-user-action .btn-icon { width: 100%; height: 100%; opacity: .3; transition: opacity 150ms, color 150ms; }
      #nmc-toolbar-btn:hover .btn-icon, #nmc-toolbar-btn[aria-expanded="true"] .btn-icon, #nmc-user-action:hover .btn-icon { opacity: 1; }
      #nmc-user-action[aria-pressed="true"] { color: #59aeea; }
      #nmc-toolbar-btn[data-active="true"] { color: #6bc261; }
      #nmc-toolbar-btn[data-active="true"] .btn-icon, #nmc-user-action[aria-pressed="true"] .btn-icon { opacity: 1; }
      #nmc-toolbar-btn[data-floating="true"] { position: fixed; right: 10px; bottom: 54px; z-index: 2147483645; width: 32px; height: 32px; padding: 5px; border: 1px solid #333; background: #222; border-radius: 6px; box-shadow: 0 0 6px #000; }
      #nmc-toolbar-btn:focus-visible, #nmc-user-action:focus-visible { outline: 1px solid #59aeea; outline-offset: 1px; }
    `;
    document.documentElement.append(style);

    function statusText() {
      if (mode.active) return 'Filtering · inferred';
      const reasons = {
        disconnected: 'Reconnecting',
        invalid: 'Unavailable',
        waiting: 'Connecting',
        'stream-live': 'Standby',
        chat: 'Standby',
        checking: 'Checking',
        offline: 'Offline',
      };
      return reasons[mode.reason];
    }

    function notice(message, isError = false) {
      clearTimeout(noticeTimer);
      if (!ui) return;
      ui.notice.textContent = message;
      ui.notice.hidden = !message;
      ui.notice.dataset.error = String(isError);
      ui.notice.setAttribute('role', isError ? 'alert' : 'status');
      if (message && !isError) noticeTimer = setTimeout(() => notice(''), 1600);
    }

    function render() {
      const active = settings.enabled && mode.active;
      document.documentElement.toggleAttribute('data-nmc-active', active);
      const description = settings.enabled ? statusText() : 'Paused';
      if (toolbarButton) {
        toolbarButton.dataset.active = String(active);
        toolbarButton.title = `No Critics · ${description} · ${users.size} names`;
        toolbarButton.setAttribute('aria-label', `No Critics, ${users.size} names, ${description}`);
      }
      if (ui) {
        ui.status.textContent = description;
        ui.status.dataset.active = String(active);
        ui.status.title = mode.active && settings.enabled
          ? 'Movie time is estimated from embed activity.'
          : 'Messages are not movie-filtered.';
        ui.enabled.checked = settings.enabled;
      }
      updateUserAction();
    }

    function persist(next) {
      const validated = validateSettings(next);
      GM_setValue(STORAGE_KEY, validated);
      settings = validated;
      users = new Set(settings.users);
      savedError = '';
      markMessages(document, users);
      render();
    }

    function saveList() {
      clearTimeout(draftTimer);
      if (!ui || !dirty) return;
      try {
        persist({ ...settings, users: parseUsers(ui.users.value) });
        dirty = false;
        notice('Saved');
      } catch (error) {
        notice(error.message, true);
      }
    }

    function openPanel(open, restoreFocus = true) {
      if (!ui) return;
      if (!open) saveList();
      ui.panel.hidden = !open;
      toolbarButton?.setAttribute('aria-expanded', String(open));
      if (open) ui.users.focus();
      else if (restoreFocus) toolbarButton?.focus();
    }

    function createPanel() {
      host = document.createElement('div');
      host.id = 'no-movie-critics';
      const shadow = host.attachShadow({ mode: 'open' });
      shadow.innerHTML = `
        <style>
          :host { all: initial; position: fixed; right: 8px; bottom: 52px; z-index: 220; color-scheme: dark; color: #999; font: 13px/1.42857143 "Roboto", Helvetica, "Trebuchet MS", Verdana, sans-serif; }
          * { box-sizing: border-box; }
          [hidden] { display: none !important; }
          section { width: 300px; max-width: calc(100vw - 20px); max-height: calc(100vh - 80px); overflow: auto; border: 1px solid #333; border-radius: 6px; background: #222; box-shadow: 0 0 6px #000; }
          header, .state-row, footer { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
          header { padding: .6em .85em; border-bottom: 1px solid #333; }
          h2 { margin: 0; font-size: 1.05em; font-weight: 500; color: #dedede; line-height: 1.25em; }
          .body { padding: .75em .85em; }
          button, textarea { font: inherit; color: #dedede; border: 1px solid #222; border-radius: .25em; background: #111; }
          button { cursor: pointer; display: inline-flex; align-items: center; justify-content: center; width: 22px; height: 22px; padding: 0; border: 0; background: transparent; color: #dedede; opacity: .5; transition: opacity 150ms; }
          button:hover { opacity: 1; }
          textarea { display: block; width: 100%; min-height: 92px; max-height: 260px; resize: vertical; padding: .6em; margin-top: .6em; color: #b9b9b9; border: 1px solid #333; line-height: 1.45; }
          textarea::placeholder { color: #555; }
          textarea:focus { outline: none; border-color: #59aeea; }
          :focus-visible { outline: 1px solid #59aeea; outline-offset: 1px; }
          .state-row { font-size: 12px; color: #999; }
          .auto { display: inline-flex; align-items: center; gap: .35em; color: #dedede; cursor: pointer; user-select: none; }
          .auto input { margin: 0; accent-color: #59aeea; }
          #status { display: inline-flex; align-items: center; gap: 6px; }
          #status::before { content: ''; width: 6px; height: 6px; border-radius: 50%; background: #555; }
          #status[data-active="true"] { color: #6bc261; }
          #status[data-active="true"]::before { background: currentColor; }
          footer { flex-wrap: wrap; padding: .55em .85em; border-top: 1px solid #333; background: #1a1a1a; font-size: 11px; color: #777; }
          #notice { color: #59aeea; overflow-wrap: anywhere; }
          #notice[data-error="true"] { color: #ff8b8b; flex-basis: 100%; }
        </style>
        <section id="panel" aria-label="No Critics" hidden>
          <header><h2>No Critics</h2><button id="close" type="button" aria-label="Close movie list"><svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M3.5 3.5l9 9M12.5 3.5l-9 9"/></svg></button></header>
          <div class="body">
            <div class="state-row">
              <span id="status" role="status"></span>
              <label class="auto" title="Automatic filtering"><input id="enabled" type="checkbox" aria-label="Automatic movie ignores">Auto</label>
            </div>
            <textarea id="users" rows="4" aria-label="Movie-only ignore list" placeholder="Usernames, one per line" spellcheck="false" autocomplete="off"></textarea>
          </div>
          <footer><span>Native ignores stay untouched.</span><span id="notice" role="status" hidden></span></footer>
        </section>`;
      const find = (id) => shadow.getElementById(id);
      ui = { panel: find('panel'), users: find('users'), status: find('status'), enabled: find('enabled'), notice: find('notice') };
      ui.users.value = settings.users.join('\n');
      ui.users.addEventListener('input', () => {
        dirty = true;
        clearTimeout(draftTimer);
        notice('Saving…');
        draftTimer = setTimeout(saveList, 500);
      });
      ui.users.addEventListener('blur', saveList);
      ui.enabled.addEventListener('change', () => {
        try {
          persist({ ...settings, enabled: ui.enabled.checked });
          notice(settings.enabled ? 'Auto enabled' : 'Paused');
        } catch (error) {
          render();
          notice(error.message, true);
        }
      });
      find('close').addEventListener('click', () => openPanel(false));
      shadow.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          openPanel(false);
        }
      });
      document.body.append(host);
      notice(savedError, Boolean(savedError));
    }

    function updateUserAction() {
      const card = document.querySelector('#chat-user-info');
      const actions = card?.querySelector('.action-buttons');
      if (!actions) return;
      let button = actions.querySelector('#nmc-user-action');
      if (!button) {
        button = document.createElement('button');
        button.id = 'nmc-user-action';
        button.className = 'chat-tool-btn';
        button.type = 'button';
        button.innerHTML = ICON_SVG;
        button.addEventListener('click', (event) => {
          event.preventDefault();
          event.stopPropagation();
          saveList();
          if (dirty) { openPanel(true); return; }
          try {
            const username = card.querySelector('.user-identity .username')?.textContent.trim();
            const parsed = parseUsers(username ?? '');
            if (parsed.length !== 1) return;
            const name = parsed[0];
            const next = users.has(name) ? settings.users.filter((entry) => entry !== name) : [...settings.users, name];
            persist({ ...settings, users: next });
            ui.users.value = settings.users.join('\n');
            notice(`${username} ${users.has(name) ? 'added' : 'removed'}`);
          } catch (error) {
            notice(error.message, true);
            openPanel(true);
          }
        });
        actions.append(button);
      }
      const username = card.querySelector('.user-identity .username')?.textContent.trim() ?? '';
      const valid = /^\w{3,20}$/.test(username);
      button.disabled = !valid;
      button.setAttribute('aria-pressed', String(users.has(username.toLowerCase())));
      const label = `${users.has(username.toLowerCase()) ? 'Remove' : 'Add'} ${username || 'chatter'} ${users.has(username.toLowerCase()) ? 'from' : 'to'} movie-only list`;
      button.title = label;
      button.setAttribute('aria-label', label);
    }

    function mount() {
      if (!document.querySelector('#chat-output-frame')) {
        if (monitor) { monitor.stop(); monitor = null; }
        toolbarButton?.remove();
        if (ui) ui.panel.hidden = true;
        return;
      }
      if (!document.body) return;
      if (!host?.isConnected) createPanel();
      const settingsButton = document.querySelector('#chat-settings-btn');
      if (!toolbarButton?.isConnected) {
        toolbarButton = document.createElement('button');
        toolbarButton.id = 'nmc-toolbar-btn';
        toolbarButton.type = 'button';
        toolbarButton.className = 'chat-tool-btn';
        toolbarButton.innerHTML = ICON_SVG;
        toolbarButton.setAttribute('aria-expanded', String(!ui.panel.hidden));
        toolbarButton.addEventListener('click', () => openPanel(ui.panel.hidden));
        if (settingsButton) settingsButton.before(toolbarButton);
        else {
          toolbarButton.dataset.floating = 'true';
          document.body.append(toolbarButton);
        }
      } else if (settingsButton && toolbarButton.dataset.floating === 'true') {
        delete toolbarButton.dataset.floating;
        settingsButton.before(toolbarButton);
      }
      updateUserAction();
      if (!monitor) {
        monitor = new LiveMonitor({
          createSocket: () => new WebSocket(LIVE_URL),
          onState: (state) => { mode = state; render(); },
        });
        monitor.start();
      }
      render();
    }

    const observer = new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === 'attributes') {
          if (record.target.matches(MESSAGE_SELECTOR)) {
            record.target.toggleAttribute('data-nmc-ignore', users.has(record.target.getAttribute('data-username').toLowerCase()));
          } else record.target.removeAttribute('data-nmc-ignore');
        } else record.addedNodes.forEach((node) => markMessages(node, users));
      }
      mount();
    });
    const observerOptions = { childList: true, subtree: true, attributes: true, attributeFilter: ['data-username', 'class'] };
    observer.observe(document.documentElement, observerOptions);
    markMessages(document, users);
    mount();
    GM_addValueChangeListener(STORAGE_KEY, (_key, _old, value, remote) => {
      if (!remote) return;
      try {
        settings = validateSettings(value);
        savedError = '';
      } catch (error) {
        settings = { ...defaults(), enabled: false };
        savedError = error.message;
      }
      users = new Set(settings.users);
      markMessages(document, users);
      if (ui) {
        if (!dirty) ui.users.value = settings.users.join('\n');
        else clearTimeout(draftTimer);
      }
      notice(savedError || (dirty ? 'List changed in another tab. Keep editing to save your draft.' : 'List updated from another tab.'), Boolean(savedError));
      render();
    });
    GM_registerMenuCommand('No Critics · Edit movie list', () => {
      mount();
      if (ui) openPanel(true);
      else window.alert('Open DGG chat to edit your movie-only list.');
    });
    document.addEventListener('pointerdown', (event) => {
      if (!ui || ui.panel.hidden) return;
      const eventPath = event.composedPath();
      if (eventPath.includes(host) || eventPath.includes(toolbarButton) || event.target.closest?.('#nmc-user-action')) return;
      openPanel(false, false);
    }, true);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) monitor?.tick(); });
    window.addEventListener('focus', () => monitor?.tick());
    window.addEventListener('offline', () => monitor?.tick());
    window.addEventListener('online', () => monitor?.tick());
    window.addEventListener('pagehide', () => { observer.disconnect(); saveList(); clearTimeout(noticeTimer); monitor?.stop(); });
    window.addEventListener('pageshow', () => {
      observer.observe(document.documentElement, observerOptions);
      markMessages(document, users);
      mount();
      monitor?.start();
    });
  }

  startBrowser();
})();
