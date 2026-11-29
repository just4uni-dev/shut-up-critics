'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const observations = require('./fixtures/movie-session-observations.json');
const { defaults, parseUsers, validateSettings, parsePrimeTimeBans, MovieDetector, LiveMonitor, markMessages, SUSPEND_AFTER_MS, CONNECT_TIMEOUT_MS } = require('../no-critics.user.js');

const single = observations.afterCollapse.events[1].data;
const multiple = observations.beforeCollapse.events[1].data;
const offline = observations.afterCollapse.events[0].data;
const live = { streams: { youtube: { live: true }, kick: null } };
const feed = (detector, type, data, now = 0) => detector.receive({ type: `dggApi:${type}`, data }, now);
const detector = () => { const value = new MovieDetector(); value.connect(); return value; };

class FakeSocket {
  constructor() {
    this.listeners = new Map();
    this.closed = false;
    this.sent = [];
  }
  addEventListener(name, callback) {
    const listeners = this.listeners.get(name) ?? [];
    listeners.push(callback);
    this.listeners.set(name, listeners);
  }
  emit(name, data) {
    for (const callback of this.listeners.get(name) ?? []) callback(data ?? {});
  }
  message(type, data) { this.emit('message', { data: JSON.stringify({ type: `dggApi:${type}`, data }) }); }
  send(data) { this.sent.push(data); }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.emit('close');
  }
}

function harness({ createSocket, online = true } = {}) {
  let clock = 0;
  let interval;
  let cancelled = false;
  let network = online;
  const sockets = [];
  const states = [];
  const monitor = new LiveMonitor({
    createSocket: createSocket ?? (() => { const socket = new FakeSocket(); sockets.push(socket); return socket; }),
    now: () => clock,
    isOnline: () => network,
    every: (callback) => { interval = callback; return 42; },
    cancelEvery: (handle) => { assert.equal(handle, 42); cancelled = true; },
    onState: (state) => states.push(state),
  });
  monitor.start();
  return {
    monitor, sockets, states,
    advance: (duration) => { clock += duration; interval(); },
    elapse: (duration) => { clock += duration; },
    setOnline: (value) => { network = value; interval(); },
    latest: () => states.at(-1),
    cancelled: () => cancelled,
  };
}

function readySocket(value, embeds = single) {
  const socket = value.sockets.at(-1);
  socket.emit('open');
  socket.message('streamInfo', offline);
  socket.message('bannedEmbeds', embeds === multiple ? [] : primeBans);
  return socket;
}

test('normalizes usernames and rejects markup, selectors, and invalid DGG names', () => {
  assert.deepEqual(parseUsers('Critic, CRITIC; Viewer\nmovie_fan42'), ['critic', 'viewer', 'movie_fan42']);
  assert.deepEqual(parseUsers(' \n,;'), []);
  for (const name of ['ab', 'a'.repeat(21), '<img>', 'some-name', 'user[foo]', '@critic']) assert.throws(() => parseUsers(name));
});

test('preferences cannot persist movie activation or durations', () => {
  assert.deepEqual(defaults(), { version: 2, enabled: true, users: [] });
  assert.deepEqual(validateSettings({ ...defaults(), active: true, manualUntil: Number.MAX_SAFE_INTEGER, weekly: [1], windows: [1] }), defaults());
  assert.deepEqual(validateSettings({ version: 1, enabled: false, users: ['CrItIc'], manualUntil: 9999999999999 }), { version: 2, enabled: false, users: ['critic'] });
  for (const value of [null, {}, { ...defaults(), version: 3 }, { ...defaults(), enabled: 'true' }, { ...defaults(), users: [null] }]) assert.throws(() => validateSettings(value));
});

const primeBans = [{ platform: 'kick', name: 'gemzar', reason: 'primetime' }];

test('prime-time bans activate immediately and removal or replacement restores', () => {
  const value = detector();
  assert.equal(value.state().active, false);
  assert.equal(feed(value, 'bannedEmbeds', primeBans).active, true);
  for (const bans of [[], [{ ...primeBans[0], reason: 'other' }]]) {
    assert.equal(feed(value, 'bannedEmbeds', bans).active, false);
    assert.equal(feed(value, 'bannedEmbeds', primeBans).active, true);
  }
  value.disconnect(); value.connect();
  assert.equal(value.state().active, false);
});

test('ban validation matches the exact reason and rejects malformed snapshots', () => {
  assert.equal(parsePrimeTimeBans([{ ...primeBans[0], reason: ' PrimeTime ' }]), true);
  for (const reason of ['not primetime', 'primetime ended', 'movie', '']) {
    assert.equal(parsePrimeTimeBans([{ ...primeBans[0], reason }]), false);
  }
  const value = detector();
  for (const invalid of [null, {}, [null], [{ reason: 'primetime' }], [...primeBans, {}]]) {
    feed(value, 'bannedEmbeds', primeBans);
    assert.equal(feed(value, 'bannedEmbeds', invalid).reason, 'invalid');
    assert.equal(feed(value, 'bannedEmbeds', []).reason, 'chat');
  }
});

test('embed counts, stream state and override events do not control prime time', () => {
  const value = detector();
  for (const event of observations.afterCollapse.events) value.receive(event);
  assert.equal(value.state().active, false);
  feed(value, 'bannedEmbeds', primeBans);
  for (const [type, data] of [['streamInfo', live], ['embeds', multiple], ['embeds', []], ['overrideEmbeds', null]]) {
    assert.equal(feed(value, type, data).active, true);
  }
});

test('the monitor uses no outbound application messages and activates automatically', () => {
  const value = harness();
  const socket = readySocket(value);
  value.advance(20000);
  assert.equal(value.latest().source, 'banned-embeds');
  socket.message('bannedEmbeds', []);
  assert.equal(value.latest().active, false);
  assert.deepEqual(socket.sent, []);
});

test('a prime-time ban update is published on receipt, without waiting for the polling timer', () => {
  const value = harness();
  const socket = readySocket(value, multiple);
  assert.equal(value.latest().active, false);
  socket.message('bannedEmbeds', primeBans);
  assert.equal(value.latest().active, true);
  socket.message('bannedEmbeds', []);
  assert.equal(value.latest().active, false);
  assert.deepEqual(socket.sent, []);
});

test('two hours of healthy feed silence do not cause periodic unfiltering or reconnects', () => {
  const value = harness();
  const socket = readySocket(value);
  for (let elapsed = 0; elapsed < 7200000; elapsed += 1000) value.advance(1000);
  assert.equal(value.latest().active, true);
  assert.equal(value.sockets.length, 1);
  assert.equal(socket.closed, false);
  assert.deepEqual(socket.sent, []);
});

test('browser timers retain their required global receiver', () => {
  const originalEvery = globalThis.setInterval;
  const originalCancel = globalThis.clearInterval;
  const calls = [];
  globalThis.setInterval = function (callback, delay) { assert.equal(this, globalThis); assert.equal(typeof callback, 'function'); calls.push(['start', delay]); return 42; };
  globalThis.clearInterval = function (handle) { assert.equal(this, globalThis); calls.push(['stop', handle]); };
  try {
    const monitor = new LiveMonitor({ createSocket: () => new FakeSocket(), onState: () => {} });
    monitor.start();
    monitor.stop();
    assert.deepEqual(calls, [['start', 1000], ['stop', 42]]);
  } finally {
    globalThis.setInterval = originalEvery;
    globalThis.clearInterval = originalCancel;
  }
});

test('close and error restore immediately; reconnects require a fresh ban snapshot', () => {
  for (const event of ['close', 'error']) {
    const value = harness();
    const socket = readySocket(value);
    value.advance(20000);
    socket.emit(event);
    assert.equal(value.latest().active, false);
    value.advance(1000);
    assert.equal(value.sockets.length, 2);
    value.sockets[1].emit('open');
    socket.message('bannedEmbeds', primeBans);
    assert.equal(value.latest().active, false);
    value.sockets[1].message('streamInfo', offline);
    assert.equal(value.latest().active, false);
    value.sockets[1].message('bannedEmbeds', primeBans);
    assert.equal(value.latest().reason, 'primetime');
  }
});

test('suspended timers cannot reactivate an old candidate when the first arriving callback is a message', () => {
  for (const active of [false, true]) {
    for (const type of ['hosting', 'embeds']) {
      const value = harness();
      const socket = readySocket(value);
      if (active) value.advance(20000);
      value.elapse(SUSPEND_AFTER_MS + 1);
      socket.message(type, single);
      assert.equal(socket.closed, true);
      assert.equal(value.latest().active, false);
    }
  }
});

test('a timer callback after device sleep restores rather than trusting old state', () => {
  const value = harness();
  const socket = readySocket(value);
  value.advance(20000);
  value.advance(SUSPEND_AFTER_MS + 1);
  assert.equal(value.latest().active, false);
  assert.equal(socket.closed, true);
});

test('offline events restore immediately and online recovery reconnects automatically', () => {
  const value = harness();
  const socket = readySocket(value);
  value.advance(20000);
  value.setOnline(false);
  assert.equal(value.latest().reason, 'offline');
  assert.equal(socket.closed, true);
  value.advance(20000);
  assert.equal(value.sockets.length, 1);
  value.setOnline(true);
  assert.equal(value.sockets.length, 2);
  assert.equal(value.latest().active, false);
});

test('starting offline does not open a socket', () => {
  const value = harness({ online: false });
  assert.equal(value.sockets.length, 0);
  assert.equal(value.latest().reason, 'offline');
  value.setOnline(true);
  assert.equal(value.sockets.length, 1);
});

test('connection, empty handshake, and partial snapshots all have an initial deadline', () => {
  for (const state of ['no-open', 'open', 'only-stream', 'only-embeds']) {
    const value = harness();
    const socket = value.sockets[0];
    if (state !== 'no-open') socket.emit('open');
    if (state === 'only-stream') socket.message('streamInfo', offline);
    if (state === 'only-embeds') socket.message('embeds', single);
    value.advance(CONNECT_TIMEOUT_MS);
    assert.equal(socket.closed, true);
    assert.equal(value.latest().active, false);
    value.advance(1000);
    assert.equal(value.sockets.length, 2);
  }
});

test('a late initial snapshot cannot beat the connection deadline by arriving before the interval', () => {
  const value = harness();
  const socket = value.sockets[0];
  socket.emit('open');
  value.elapse(CONNECT_TIMEOUT_MS);
  socket.message('streamInfo', offline);
  assert.equal(socket.closed, true);
  assert.equal(value.latest().active, false);
});

test('opening a socket without valid snapshots does not reset exponential backoff', () => {
  const value = harness();
  value.sockets[0].emit('open');
  value.advance(CONNECT_TIMEOUT_MS);
  value.advance(1000);
  value.sockets[1].emit('open');
  value.advance(CONNECT_TIMEOUT_MS);
  value.advance(1999);
  assert.equal(value.sockets.length, 2);
  value.advance(1);
  assert.equal(value.sockets.length, 3);
});

test('factory failures back off without a busy loop', () => {
  let calls = 0;
  const value = harness({ createSocket: () => { calls += 1; throw new Error('Network unavailable'); } });
  value.advance(999);
  assert.equal(calls, 1);
  value.advance(1);
  assert.equal(calls, 2);
  value.advance(1999);
  assert.equal(calls, 2);
  value.advance(1);
  assert.equal(calls, 3);
});

test('clock reversal clears active state and rebases an outstanding reconnect deadline', () => {
  const value = harness();
  const socket = readySocket(value);
  for (let elapsed = 0; elapsed < 100000; elapsed += 1000) value.advance(1000);
  socket.close();
  value.elapse(-100000);
  value.advance(0);
  assert.equal(value.sockets.length, 2);
  assert.equal(value.latest().active, false);
  const active = harness();
  const current = readySocket(active);
  active.advance(20000);
  active.elapse(-1);
  current.message('hosting', null);
  assert.equal(current.closed, true);
  assert.equal(active.latest().active, false);
});

test('malformed or binary frames refresh the connection, never cached movie state', () => {
  for (const frame of ['not json', '{', { bytes: [] }]) {
    const value = harness();
    const socket = readySocket(value);
    value.advance(20000);
    socket.emit('message', { data: frame });
    assert.equal(socket.closed, true);
    assert.equal(value.latest().active, false);
  }
});

test('stop cancels browser work and cannot reconnect until started again', () => {
  const value = harness();
  const socket = readySocket(value);
  value.monitor.stop();
  assert.equal(value.cancelled(), true);
  assert.equal(socket.closed, true);
  value.advance(1000000);
  assert.equal(value.sockets.length, 1);
  value.monitor.start();
  assert.equal(value.sockets.length, 2);
  assert.equal(value.latest().active, false);
});

test('message marking never changes native styles or native ignores', () => {
  const attrs = new Map([['data-username', 'CrItIc']]);
  const message = { style: { display: 'none' }, matches: () => true, getAttribute: (name) => attrs.get(name), toggleAttribute: (name, active) => active ? attrs.set(name, '') : attrs.delete(name), querySelectorAll: () => [] };
  markMessages(message, new Set(['critic']));
  assert.equal(attrs.has('data-nmc-ignore'), true);
  markMessages(message, new Set());
  assert.equal(attrs.has('data-nmc-ignore'), false);
  assert.equal(message.style.display, 'none');
  markMessages({}, new Set());
});
