'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM, VirtualConsole } = require('jsdom');

const source = fs.readFileSync(path.join(__dirname, '../no-critics.user.js'), 'utf8');
const fixtureHtml = fs.readFileSync(path.join(__dirname, 'fixture.html'), 'utf8');
const bootstrap = fixtureHtml.match(/<script id="fixture-bootstrap">([\s\S]*?)<\/script>/)[1];
const key = 'no-movie-critics.settings.v2';
const legacyKey = 'no-movie-critics.settings.v1';
const flush = () => new Promise(setImmediate);

async function setup(context, { settings, legacy, withoutChat = false, withoutToolbar = false, initialSingle = false } = {}) {
  const diagnostics = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', (error) => diagnostics.push(error.message));
  const dom = new JSDOM(fixtureHtml, { url: 'https://www.destiny.gg/embed/chat', runScripts: 'outside-only', virtualConsole });
  const { window } = dom;
  context.after(async () => {
    window.dispatchEvent(new window.Event('pagehide'));
    await flush();
    window.close();
    await flush();
    assert.deepEqual(diagnostics, []);
    assert.deepEqual(Array.from(window.fixture.errors), []);
  });
  if (settings) window.localStorage.setItem(key, JSON.stringify(settings));
  if (legacy) window.localStorage.setItem(legacyKey, JSON.stringify(legacy));
  window.eval(bootstrap);
  if (initialSingle) window.fixture.initialEmbeds = window.fixture.single;
  const chat = window.document.querySelector('#chat');
  const toolbar = window.document.querySelector('#chat-tools-wrap');
  if (withoutChat) chat.remove();
  if (withoutToolbar) toolbar.remove();
  window.eval(source);
  await flush();
  const document = window.document;
  const shadow = () => document.querySelector('#no-movie-critics')?.shadowRoot;
  return {
    window, document, chat, toolbar, shadow, fixture: window.fixture,
    stored: () => JSON.parse(window.localStorage.getItem(key)),
    input: () => shadow().getElementById('users'),
    message: (name) => [...document.querySelectorAll('.msg-chat[data-username]')].find((element) => element.dataset.username === name),
    hidden: (name) => window.getComputedStyle([...document.querySelectorAll('.msg-chat[data-username]')].find((element) => element.dataset.username === name)).display === 'none',
  };
}

const withCritic = { version: 2, enabled: true, users: ['critic'] };

test('userscript matching is limited to chat frames and popouts', () => {
  const matches = [...source.matchAll(/^\/\/ @match\s+(.+)$/gm)].map((entry) => entry[1].trim());
  assert.deepEqual(matches, ['https://destiny.gg/embed/chat*', 'https://*.destiny.gg/embed/chat*']);
});

test('No Critics branding preserves the existing userscript storage namespace', async (context) => {
  assert.match(source, /^\/\/ @name\s+No Critics$/m);
  assert.match(source, /^\/\/ @description\s+Ignore your least favorite chatters during dedicated movie time\.$/m);
  assert.match(source, /^\/\/ @namespace\s+no-movie-critics$/m);
  assert.match(source, /^\/\/ @downloadURL\s+https:\/\/raw\.githubusercontent\.com\/just4uni-dev\/shut-up-critics\/main\/no-critics\.user\.js$/m);
  assert.match(source, /^\/\/ @updateURL\s+https:\/\/raw\.githubusercontent\.com\/just4uni-dev\/shut-up-critics\/main\/no-critics\.user\.js$/m);
  const value = await setup(context, { settings: withCritic });
  assert.equal(value.input().value, 'critic');
  assert.equal(value.shadow().getElementById('panel').getAttribute('aria-label'), 'No Critics');
  assert.match(value.document.querySelector('#nmc-toolbar-btn').title, /^No Critics ·/);
  assert.ok(value.document.querySelector('#nmc-toolbar-btn svg.btn-icon'));
});

function inferMoviePeriod(value) {
  value.fixture.emit('embeds', value.fixture.single);
}

test('uses the native toolbar, starts collapsed, and exposes no scheduling or manual activation controls', async (context) => {
  const value = await setup(context);
  const button = value.document.querySelector('#nmc-toolbar-btn');
  assert.equal(button.nextElementSibling.id, 'chat-settings-btn');
  assert.equal(value.shadow().getElementById('panel').hidden, true);
  assert.equal(value.shadow().querySelectorAll('input[type="time"], input[type="number"], input[type="datetime-local"], #start, #stop, #weekly').length, 0);
  assert.equal(value.fixture.sockets.length, 1);
  assert.equal(value.fixture.sockets[0].url, 'wss://live.destiny.gg');
  assert.equal(value.fixture.sent.length, 0);
  button.click();
  assert.equal(value.shadow().getElementById('panel').hidden, false);
  assert.equal(button.getAttribute('aria-expanded'), 'true');
  value.shadow().getElementById('close').click();
  assert.equal(value.shadow().getElementById('panel').hidden, true);
});

test('the panel keeps its copy short and preserves the native-ignore reassurance verbatim', async (context) => {
  const value = await setup(context);
  const panel = value.shadow().getElementById('panel');
  assert.equal(panel.querySelector('h2').textContent, 'No Critics');
  assert.equal(panel.querySelector('footer > span').textContent, 'Native ignores stay untouched.');
  assert.equal(panel.querySelectorAll('p, .hint').length, 0);
  assert.equal(value.input().getAttribute('aria-label'), 'Movie-only ignore list');
  assert.ok(panel.textContent.trim().split(/\s+/).length <= 15);
  assert.equal(value.shadow().getElementById('status').textContent, 'Standby');
  assert.equal(value.shadow().getElementById('notice').hidden, true);
});

test('outside clicks dismiss and save without stealing focus; inside clicks keep the panel open', async (context) => {
  const value = await setup(context);
  value.document.querySelector('#nmc-toolbar-btn').click();
  const panel = value.shadow().getElementById('panel');
  value.input().dispatchEvent(new value.window.MouseEvent('pointerdown', { bubbles: true, composed: true }));
  assert.equal(panel.hidden, false);
  value.input().value = 'Critic';
  value.input().dispatchEvent(new value.window.Event('input'));
  const chatInput = value.document.createElement('input');
  value.chat.append(chatInput);
  chatInput.dispatchEvent(new value.window.MouseEvent('pointerdown', { bubbles: true, composed: true }));
  chatInput.focus();
  assert.equal(panel.hidden, true);
  assert.equal(value.document.activeElement, chatInput);
  assert.deepEqual(value.stored().users, ['critic']);
  assert.equal(value.document.querySelector('#nmc-toolbar-btn').getAttribute('aria-expanded'), 'false');
});

test('compact status distinguishes inferred filtering from ordinary chat and lost connections', async (context) => {
  const value = await setup(context, { settings: withCritic });
  const status = value.shadow().getElementById('status');
  assert.equal(status.textContent, 'Standby');
  value.fixture.emit('embeds', value.fixture.single);
  assert.equal(status.textContent, 'Filtering · inferred');
  assert.match(status.title, /estimated/);
  value.fixture.emit('embeds', value.fixture.multiple);
  assert.equal(status.textContent, 'Standby');
  value.fixture.emit('overrideEmbeds', value.fixture.single);
  assert.equal(status.textContent, 'Standby');
  inferMoviePeriod(value);
  assert.equal(status.textContent, 'Filtering · inferred');
  value.fixture.sockets[0].close();
  assert.equal(status.textContent, 'Reconnecting');
});

test('saved feedback clears itself while validation errors remain actionable', async (context) => {
  const value = await setup(context);
  const notice = value.shadow().getElementById('notice');
  value.input().value = 'Critic';
  value.input().dispatchEvent(new value.window.Event('input'));
  value.input().dispatchEvent(new value.window.Event('blur'));
  assert.equal(notice.textContent, 'Saved');
  assert.equal(notice.hidden, false);
  await new Promise((resolve) => setTimeout(resolve, 1750));
  assert.equal(notice.hidden, true);
  value.input().value = '<invalid>';
  value.input().dispatchEvent(new value.window.Event('input'));
  value.input().dispatchEvent(new value.window.Event('blur'));
  assert.equal(notice.hidden, false);
  assert.equal(notice.getAttribute('role'), 'alert');
  assert.deepEqual(value.stored().users, ['critic']);
});

test('user-card movie action adds and removes a chatter without touching native ignore or activating mode', async (context) => {
  const value = await setup(context);
  value.message('Critic').querySelector('.user').click();
  await flush();
  const action = value.document.querySelector('#nmc-user-action');
  assert.match(action.title, /Add Critic/);
  action.click();
  assert.deepEqual(value.stored().users, ['critic']);
  assert.equal(action.getAttribute('aria-pressed'), 'true');
  assert.equal(value.hidden('Critic'), false);
  assert.equal(value.fixture.nativeIgnoreClicks, 0);
  action.click();
  assert.deepEqual(value.stored().users, []);
  assert.equal(action.getAttribute('aria-pressed'), 'false');
});

test('opening chat mid-movie takes two seconds and restores only script-hidden messages', async (context) => {
  const value = await setup(context, { settings: withCritic, initialSingle: true });
  assert.equal(value.shadow().getElementById('status').textContent, 'Checking');
  value.fixture.advance(1999);
  assert.equal(value.hidden('Critic'), false);
  value.fixture.advance(1);
  assert.equal(value.hidden('Critic'), true);
  assert.equal(value.hidden('Viewer'), false);
  assert.equal(value.hidden('Permanent'), true);
  assert.match(value.shadow().getElementById('status').textContent, /inferred/);
  value.fixture.emit('embeds', value.fixture.multiple);
  assert.equal(value.hidden('Critic'), false);
  assert.equal(value.hidden('Permanent'), true);
  assert.equal(value.fixture.nativeIgnoreClicks, 0);
});

test('the observed collapse hides existing messages immediately, without advancing time', async (context) => {
  const value = await setup(context, { settings: withCritic });
  assert.equal(value.hidden('Critic'), false);
  value.fixture.emit('embeds', value.fixture.single);
  assert.equal(value.hidden('Critic'), true);
  assert.equal(value.hidden('Viewer'), false);
  assert.equal(value.hidden('Permanent'), true);
  value.fixture.emit('embeds', value.fixture.multiple);
  assert.equal(value.hidden('Critic'), false);
  assert.equal(value.hidden('Permanent'), true);
});

test('new messages and reused message elements are retagged while inferred mode is active', async (context) => {
  const value = await setup(context, { settings: withCritic });
  value.fixture.emit('embeds', value.fixture.single);
  const message = value.document.createElement('div');
  message.className = 'msg-chat msg-user';
  message.dataset.username = 'CRITIC';
  message.textContent = 'A new message';
  value.document.querySelector('#chat-output-frame').append(message);
  await flush();
  assert.equal(value.window.getComputedStyle(message).display, 'none');
  message.dataset.username = 'Viewer';
  await flush();
  assert.notEqual(value.window.getComputedStyle(message).display, 'none');
  message.dataset.username = 'Critic';
  message.className = 'not-a-chat-message';
  await flush();
  assert.equal(message.hasAttribute('data-nmc-ignore'), false);
});

test('removing a user during detection reveals their messages without ending the detected period', async (context) => {
  const value = await setup(context, { settings: withCritic });
  inferMoviePeriod(value);
  assert.equal(value.hidden('Critic'), true);
  value.document.querySelector('#nmc-user-action').click();
  assert.equal(value.hidden('Critic'), false);
  assert.equal(value.document.documentElement.hasAttribute('data-nmc-active'), true);
  assert.equal(value.fixture.nativeIgnoreClicks, 0);
});

test('list autosaves without a Save button; invalid drafts cannot prevent opt-out', async (context) => {
  const value = await setup(context);
  const input = value.input();
  input.value = 'Critic, CRITIC';
  input.dispatchEvent(new value.window.Event('input'));
  await new Promise((resolve) => setTimeout(resolve, 600));
  assert.deepEqual(value.stored().users, ['critic']);
  assert.equal(value.shadow().getElementById('notice').textContent, 'Saved');
  inferMoviePeriod(value);
  assert.equal(value.hidden('Critic'), true);
  input.value = '<invalid>';
  input.dispatchEvent(new value.window.Event('input'));
  input.dispatchEvent(new value.window.Event('blur'));
  assert.deepEqual(value.stored().users, ['critic']);
  assert.equal(value.shadow().getElementById('notice').getAttribute('role'), 'alert');
  const enabled = value.shadow().getElementById('enabled');
  enabled.checked = false;
  enabled.dispatchEvent(new value.window.Event('change'));
  assert.equal(value.stored().enabled, false);
  assert.equal(value.hidden('Critic'), false);
  assert.equal(value.hidden('Permanent'), true);
});

test('cross-tab list synchronization cannot manufacture active movie state', async (context) => {
  const value = await setup(context);
  value.fixture.remoteSettings({ ...withCritic, active: true, manualUntil: Number.MAX_SAFE_INTEGER });
  assert.equal(value.input().value, 'critic');
  assert.equal(value.hidden('Critic'), false);
  inferMoviePeriod(value);
  assert.equal(value.hidden('Critic'), true);
  value.fixture.remoteSettings({ ...withCritic, users: [] });
  assert.equal(value.hidden('Critic'), false);
  value.fixture.remoteSettings({ version: 999 });
  assert.equal(value.document.documentElement.hasAttribute('data-nmc-active'), false);
  assert.equal(value.shadow().getElementById('enabled').checked, false);
});

test('legacy migration retains the list but strips every activation parameter', async (context) => {
  const value = await setup(context, { legacy: { version: 1, enabled: true, users: ['CrItIc'], weekly: [{ day: 5 }], windows: [1], manualUntil: Number.MAX_SAFE_INTEGER } });
  assert.deepEqual(value.stored(), withCritic);
  assert.equal(value.hidden('Critic'), false);
});

test('disconnect restores messages immediately and a reconnect must establish state again', async (context) => {
  const value = await setup(context, { settings: withCritic });
  inferMoviePeriod(value);
  assert.equal(value.hidden('Critic'), true);
  value.fixture.sockets[0].close();
  assert.equal(value.hidden('Critic'), false);
  value.fixture.advance(1000);
  await flush();
  assert.equal(value.fixture.sockets.length, 2);
  assert.equal(value.hidden('Critic'), false);
  assert.equal(value.hidden('Permanent'), true);
});

test('page lifecycle closes the old connection and resumes with fresh state', async (context) => {
  const value = await setup(context, { settings: withCritic });
  inferMoviePeriod(value);
  value.window.dispatchEvent(new value.window.Event('pagehide'));
  assert.equal(value.hidden('Critic'), false);
  assert.equal(value.fixture.sockets[0].closed, true);
  value.window.dispatchEvent(new value.window.Event('pageshow'));
  await flush();
  assert.equal(value.fixture.sockets.length, 2);
  assert.equal(value.hidden('Critic'), false);
});

test('no chat means no socket; late chat insertion starts exactly one monitor', async (context) => {
  const value = await setup(context, { withoutChat: true });
  assert.equal(value.fixture.sockets.length, 0);
  value.document.body.append(value.chat);
  await flush();
  assert.equal(value.fixture.sockets.length, 1);
  assert.equal(value.document.querySelectorAll('#nmc-toolbar-btn').length, 1);
  value.chat.remove();
  await flush();
  assert.equal(value.fixture.sockets[0].closed, true);
  value.document.body.append(value.chat);
  await flush();
  assert.equal(value.fixture.sockets.length, 2);
  assert.equal(value.document.querySelectorAll('#nmc-toolbar-btn').length, 1);
});

test('a late native toolbar absorbs the fallback icon instead of leaving a floating control', async (context) => {
  const value = await setup(context, { withoutToolbar: true });
  assert.equal(value.document.querySelector('#nmc-toolbar-btn').dataset.floating, 'true');
  value.chat.append(value.toolbar);
  await flush();
  const button = value.document.querySelector('#nmc-toolbar-btn');
  assert.equal(button.nextElementSibling.id, 'chat-settings-btn');
  assert.equal(button.dataset.floating, undefined);
  assert.equal(value.fixture.sockets.length, 1);
});

test('storage failures do not claim a successful save or lose the prior list', async (context) => {
  const value = await setup(context, { settings: withCritic });
  value.window.GM_setValue = () => { throw new Error('Storage unavailable'); };
  value.input().value = 'Viewer';
  value.input().dispatchEvent(new value.window.Event('input'));
  value.input().dispatchEvent(new value.window.Event('blur'));
  assert.deepEqual(value.stored().users, ['critic']);
  assert.match(value.shadow().getElementById('notice').textContent, /Storage unavailable/);
});

test('native ignore still works independently and is never reversed by movie-mode transitions', async (context) => {
  const value = await setup(context, { settings: withCritic });
  value.message('Viewer').querySelector('.user').click();
  await flush();
  assert.match(value.document.querySelector('#nmc-user-action').title, /Add Viewer/);
  value.document.querySelector('#ignore-user-btn').click();
  assert.equal(value.fixture.nativeIgnoreClicks, 1);
  inferMoviePeriod(value);
  value.fixture.emit('embeds', value.fixture.multiple);
  assert.equal(value.hidden('Critic'), false);
  assert.equal(value.hidden('Viewer'), true);
  assert.equal(value.hidden('Permanent'), true);
  assert.deepEqual(Array.from(value.fixture.errors), []);
  assert.equal(value.fixture.sent.length, 0);
});

test('quiet movie viewing keeps messages hidden without forced reconnects', async (context) => {
  const value = await setup(context, { settings: withCritic });
  inferMoviePeriod(value);
  for (let seconds = 0; seconds < 180; seconds += 1) value.fixture.advance(1000);
  assert.equal(value.hidden('Critic'), true);
  assert.equal(value.fixture.sockets.length, 1);
  assert.equal(value.fixture.sockets[0].closed, false);
  value.fixture.emit('embeds', value.fixture.multiple);
  assert.equal(value.hidden('Critic'), false);
  assert.equal(value.hidden('Permanent'), true);
});

test('network events unfilter immediately and recover without user interaction', async (context) => {
  const value = await setup(context, { settings: withCritic });
  let online = true;
  Object.defineProperty(value.window.navigator, 'onLine', { configurable: true, get: () => online });
  inferMoviePeriod(value);
  online = false;
  value.window.dispatchEvent(new value.window.Event('offline'));
  assert.equal(value.hidden('Critic'), false);
  assert.equal(value.shadow().getElementById('status').textContent, 'Offline');
  assert.equal(value.fixture.sockets[0].closed, true);
  value.fixture.advance(1000);
  online = true;
  value.window.dispatchEvent(new value.window.Event('online'));
  await flush();
  assert.equal(value.fixture.sockets.length, 2);
  assert.equal(value.hidden('Critic'), false);
  assert.equal(value.hidden('Permanent'), true);
});

test('returning after a suspended page cannot retain an old inferred session', async (context) => {
  const value = await setup(context, { settings: withCritic });
  inferMoviePeriod(value);
  value.fixture.advance(45001);
  assert.equal(value.hidden('Critic'), false);
  assert.equal(value.fixture.sockets[0].closed, true);
  value.fixture.advance(1000);
  await flush();
  assert.equal(value.hidden('Critic'), false);
  assert.equal(value.hidden('Permanent'), true);
});
