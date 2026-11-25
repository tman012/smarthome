'use strict';
// Optimistic overlays stay up until the entity actually reaches the requested state.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('url');
const path = require('path');

let call, get, store, start;
let fetchImpl;
const origFetch = global.fetch;
const origES = global.EventSource;

class FakeES {
  constructor() { FakeES.inst = this; this.fn = {}; }
  addEventListener(t, fn) { this.fn[t] = fn; }
  close() {}
  emit(type, data) { if (this.fn[type]) this.fn[type]({ data: JSON.stringify(data) }); }
}

before(async () => {
  global.EventSource = FakeES;
  global.fetch = (...a) => fetchImpl(...a);
  global.document = { addEventListener() {}, visibilityState: 'visible' };
  global.location = { replace() {}, pathname: '/', hash: '', search: '' };
  const m = await import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'store.js')).href);
  ({ call, get, store, start } = m);
  start();
});
after(() => { global.fetch = origFetch; global.EventSource = origES; });

beforeEach(() => {
  store.entities['light.kitchen_table_light'] = { id: 'light.kitchen_table_light', domain: 'light', state: 'on', attrs: { brightness: 200 } };
});

test('a tap shows the new state before the service call returns, and a stale on echo does not snap it back', async () => {
  let resolve;
  fetchImpl = () => new Promise((r) => { resolve = r; });
  call('light.kitchen_table_light', 'light', 'turn_off', {}, { state: 'off' });
  assert.equal(get('light.kitchen_table_light').state, 'off');
  FakeES.inst.emit('state', { id: 'light.kitchen_table_light', domain: 'light', state: 'on', attrs: { brightness: 200 } });
  assert.equal(get('light.kitchen_table_light').state, 'off');
  resolve({ ok: true, status: 200, json: async () => ({ ok: true }) });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(get('light.kitchen_table_light').state, 'off');
  FakeES.inst.emit('state', { id: 'light.kitchen_table_light', domain: 'light', state: 'off', attrs: {} });
  assert.equal(get('light.kitchen_table_light').state, 'off');
  assert.equal(get('light.kitchen_table_light').pending, undefined);
});

test('a failed service call drops the overlay', async () => {
  fetchImpl = async () => ({ ok: false, status: 502, json: async () => ({ ok: false }) });
  call('light.kitchen_table_light', 'light', 'turn_off', {}, { state: 'off' });
  assert.equal(get('light.kitchen_table_light').state, 'off');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(get('light.kitchen_table_light').state, 'on');
});
