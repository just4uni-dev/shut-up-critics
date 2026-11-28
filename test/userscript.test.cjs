'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const observations = require('./fixtures/movie-session-observations.json');
const { defaults, parseUsers, validateSettings, parseEmbeds, parseStreamInfo, MovieDetector, LiveMonitor, markMessages, SINGLE_EMBED_GRACE_MS, SUSPEND_AFTER_MS, CONNECT_TIMEOUT_MS } = require('../no-critics.user.js');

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
  socket.message('embeds', embeds);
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

test('validates the observed embed envelope, not hypothetical override shapes', () => {
  assert.deepEqual(parseEmbeds(single), ['angelthump/ozma_chan']);
  assert.deepEqual(parseEmbeds([{ platform: 'Kick', id: 'Room' }, { platform: 'kick', id: 'room' }]), ['kick/room']);
  assert.deepEqual(parseEmbeds([{ platform: 'youtube', id: 'ABC' }, { platform: 'youtube', id: 'abc' }]), ['youtube/ABC', 'youtube/abc']);
  assert.deepEqual(parseEmbeds([{ platform: 'kick', id: 'room', mediaItem: { identifier: { platform: 'kick', mediaId: 'room' } } }]), ['kick/room']);
  for (const value of [null, {}, [null], ['movie'], [{ platform: 'kick' }], [{ platform: 'kick', name: 'room' }], [{ mediaItem: { identifier: { platform: 'kick', mediaId: 'room' } } }], [{ platform: '<script>', id: 'room' }], [{ platform: 'kick', id: 'a\nb' }], [{ platform: 'kick', id: 'room', mediaItem: { identifier: { platform: 'kick', mediaId: 'different' } } }]]) assert.throws(() => parseEmbeds(value));
});

test('stream status requires valid boolean live fields', () => {
  assert.equal(parseStreamInfo(offline), false);
  assert.equal(parseStreamInfo(live), true);
  assert.equal(parseStreamInfo({ streams: { twitch: null } }), false);
  for (const value of [null, {}, { streams: {} }, { streams: [] }, { streams: { youtube: { live: 'false' } } }]) assert.throws(() => parseStreamInfo(value));
});

test('the recorded collapse activates immediately on the surviving embed event', () => {
  const value = detector();
  for (const event of observations.beforeCollapse.events) value.receive(event, 0);
  assert.equal(value.state(10000).active, false);
  for (const event of observations.afterCollapse.events) value.receive(event, 10000);
  assert.deepEqual(value.state(10000), { active: true, source: 'inferred', reason: 'single-embed' });
});

test('cold starts keep a two-second confirmation rather than the old twenty-second delay', () => {
  const value = detector();
  feed(value, 'streamInfo', offline);
  assert.equal(feed(value, 'embeds', single).reason, 'checking');
  assert.equal(SINGLE_EMBED_GRACE_MS, 2000);
  assert.equal(value.state(1999).active, false);
  assert.equal(value.state(2000).active, true);
});

test('a replacement singleton must settle if it did not survive the previous list', () => {
  const value = detector();
  feed(value, 'streamInfo', offline);
  feed(value, 'embeds', multiple);
  const replacement = [{ platform: 'kick', id: 'new-channel' }];
  assert.equal(feed(value, 'embeds', replacement, 1000).reason, 'checking');
  assert.equal(value.state(2999).active, false);
  assert.equal(value.state(3000).active, true);
});

test('missing, live, or invalid baseline data cannot take the instant path', () => {
  for (const baseline of ['missing', 'live', 'invalid']) {
    const value = detector();
    if (baseline !== 'missing') feed(value, 'streamInfo', baseline === 'live' ? live : offline);
    feed(value, 'embeds', multiple);
    if (baseline === 'invalid') feed(value, 'embeds', {});
    const state = feed(value, 'embeds', single, 1000);
    assert.equal(state.active, false);
    if (baseline !== 'invalid') feed(value, 'streamInfo', offline, 1000);
    assert.equal(value.state(1000).reason, 'checking');
    assert.equal(value.state(2999).active, false);
    assert.equal(value.state(3000).active, true);
  }
});

test('opening partway through the recorded movie period needs no local history', () => {
  for (const reversed of [false, true]) {
    const value = detector();
    const events = [...observations.afterCollapse.events];
    if (reversed) events.reverse();
    for (const event of events) value.receive(event, 50000);
    assert.equal(value.state(50000).reason, 'checking');
    assert.equal(value.state(50000 + SINGLE_EMBED_GRACE_MS).active, true);
  }
});

test('a bare connection, offline state alone, and missing snapshots cannot activate filtering', () => {
  const value = new MovieDetector();
  assert.equal(value.state(100000).active, false);
  value.connect();
  assert.equal(value.state(100000).active, false);
  feed(value, 'embeds', single);
  assert.equal(value.state(100000).active, false);
  const other = detector();
  feed(other, 'streamInfo', offline);
  assert.equal(other.state(100000).active, false);
});

test('zero and multiple embeds do not qualify, even with a dominant movie channel', () => {
  const value = detector();
  feed(value, 'streamInfo', offline);
  for (const entries of [[], multiple]) {
    feed(value, 'embeds', entries);
    assert.equal(value.state(100000).active, false);
  }
});

test('restoration is immediate, with instant subsequent collapses but a short check after empty lists', () => {
  for (const ending of [multiple, []]) {
    const value = detector();
    feed(value, 'streamInfo', offline);
    feed(value, 'embeds', single);
    assert.equal(value.state(20000).active, true);
    assert.equal(feed(value, 'embeds', ending, 21000).active, false);
    feed(value, 'embeds', single, 22000);
    if (ending.length > 1) assert.equal(value.state(22000).active, true);
    else {
      assert.equal(value.state(23999).active, false);
      assert.equal(value.state(24000).active, true);
    }
  }
});

test('changing embed identity restarts the delay; metadata and watcher counts do not', () => {
  const value = detector();
  feed(value, 'streamInfo', offline);
  feed(value, 'embeds', single);
  feed(value, 'embeds', [{ ...single[0], count: 999, metadata: { title: 'Anything' } }], 10000);
  assert.equal(value.state(20000).active, true);
  assert.equal(feed(value, 'embeds', [{ platform: 'kick', id: 'different' }], 21000).active, false);
  assert.equal(value.state(22999).active, false);
  assert.equal(value.state(23000).active, true);
});

test('instant qualification cannot survive a reconnect or backward clock change', () => {
  const value = detector();
  feed(value, 'streamInfo', offline, 10000);
  feed(value, 'embeds', multiple, 10000);
  assert.equal(feed(value, 'embeds', single, 11000).active, true);
  assert.equal(value.state(10999).active, false);
  assert.equal(value.state(12998).active, false);
  assert.equal(value.state(12999).active, true);
  value.disconnect();
  value.connect();
  feed(value, 'streamInfo', offline, 20000);
  assert.equal(feed(value, 'embeds', single, 20000).reason, 'checking');
  assert.equal(value.state(21999).active, false);
  assert.equal(value.state(22000).active, true);
});

test('a live main stream prevents and immediately stops filtering', () => {
  const value = detector();
  feed(value, 'streamInfo', offline);
  feed(value, 'embeds', single);
  assert.equal(value.state(20000).active, true);
  assert.equal(feed(value, 'streamInfo', live, 21000).active, false);
  assert.equal(value.state(86400000).active, false);
  feed(value, 'streamInfo', offline, 86400000);
  assert.equal(value.state(86400000).active, false);
});

test('a quiet ordinary singleton remains an explicitly acknowledged false-positive case', () => {
  const value = detector();
  feed(value, 'streamInfo', offline);
  feed(value, 'embeds', [{ platform: 'kick', id: 'not-a-movie' }]);
  assert.equal(value.state(20000).source, 'inferred');
});

test('speculative override messages and unrelated website events neither activate nor latch the detector off', () => {
  const value = detector();
  feed(value, 'streamInfo', offline);
  feed(value, 'embeds', multiple);
  for (const type of ['overrideEmbeds', 'hosting', 'bannedEmbeds', 'PIN', 'movieMode', 'settings']) {
    for (const data of [single, null, true, { active: true }]) {
      feed(value, type, data);
      assert.equal(value.state(1000).active, false);
    }
  }
  feed(value, 'embeds', single, 2000);
  assert.equal(value.state(22000).active, true);
  feed(value, 'overrideEmbeds', [], 23000);
  assert.equal(value.state(23000).active, true);
});

test('malformed watched data restores visibility until that event type is corrected', () => {
  const value = detector();
  feed(value, 'streamInfo', offline);
  feed(value, 'embeds', single);
  assert.equal(value.state(20000).active, true);
  assert.equal(feed(value, 'embeds', {}, 21000).reason, 'invalid');
  feed(value, 'streamInfo', offline, 22000);
  assert.equal(value.state(100000).active, false);
  feed(value, 'embeds', single, 100000);
  assert.equal(value.state(100000).reason, 'checking');
});

test('disconnect, reconnect, and clock reversal erase old movie qualification', () => {
  const value = detector();
  feed(value, 'streamInfo', offline, 100000);
  feed(value, 'embeds', single, 100000);
  assert.equal(value.state(120000).active, true);
  assert.equal(value.state(90000).active, false);
  value.disconnect();
  assert.equal(value.state(1000000).active, false);
  value.connect();
  assert.equal(value.state(1000000).active, false);
});

test('the monitor uses no outbound application messages and activates automatically', () => {
  const value = harness();
  const socket = readySocket(value);
  value.advance(20000);
  assert.equal(value.latest().source, 'inferred');
  socket.message('embeds', multiple);
  assert.equal(value.latest().active, false);
  assert.deepEqual(socket.sent, []);
});

test('a live collapse is published on receipt, without waiting for the polling timer', () => {
  const value = harness();
  const socket = readySocket(value, multiple);
  assert.equal(value.latest().active, false);
  socket.message('embeds', single);
  assert.equal(value.latest().active, true);
  socket.message('embeds', multiple);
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

test('close and error restore immediately; reconnects require both fresh snapshots', () => {
  for (const event of ['close', 'error']) {
    const value = harness();
    const socket = readySocket(value);
    value.advance(20000);
    socket.emit(event);
    assert.equal(value.latest().active, false);
    value.advance(1000);
    assert.equal(value.sockets.length, 2);
    value.sockets[1].emit('open');
    socket.message('embeds', single);
    assert.equal(value.latest().active, false);
    value.sockets[1].message('streamInfo', offline);
    assert.equal(value.latest().active, false);
    value.sockets[1].message('embeds', single);
    assert.equal(value.latest().reason, 'checking');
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
