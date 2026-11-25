'use strict';
// The Security endpoint: POST /api/security locks and unlocks lock.* entities and arms and disarms alarm_control_panel.* entities.
// A code goes to Home Assistant in that one call and is never stored, logged or echoed. Also the model and the client summaries
// for locks and alarms, with and without them.
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');
const { buildModel } = require('../lib/model');
const { parseSecurity } = require('../lib/security');
const { makeStateFixtures, withLiveShape, withSecurity } = require('../lib/state-fixture');
const { startStack, waitFor } = require('./helpers');

const pub = (f) => pathToFileURL(path.join(__dirname, '..', 'public', 'js', f)).href;
const lan = { Host: '192.168.1.62:5091' };
const FRONT = 'lock.front_door';
const BACK = 'lock.back_door';
const ALARM = 'alarm_control_panel.home_alarm';
const CODE = '4829';

let S;
before(async () => { S = await import(pub('summary.js')); });

async function stack(kind, codes) {
  const fx = withSecurity(withLiveShape(makeStateFixtures()), kind);
  const s = await startStack({ mockOptions: { fixtures: fx, ...(codes ? { codes } : {}) } });
  await waitFor(() => !kind || s.app.model.has(kind === 'locks' ? FRONT : ALARM));
  return { s, post: (body, headers = lan) => s.req({ method: 'POST', path: '/api/security', headers, body }), calls: () => s.mock.calls.map((c) => `${c.domain}.${c.service}:${c.data.entity_id}`) };
}

test('parseSecurity takes an action, a lock or alarm entity of the matching domain, and an optional short code; nothing else', () => {
  assert.deepEqual(parseSecurity({ action: 'lock', entity: FRONT }), { action: 'lock', entity: FRONT });
  assert.deepEqual(parseSecurity({ action: 'unlock', entity: BACK }), { action: 'unlock', entity: BACK });
  assert.deepEqual(parseSecurity({ action: 'arm_home', entity: ALARM }), { action: 'arm_home', entity: ALARM });
  assert.deepEqual(parseSecurity({ action: 'arm_away', entity: ALARM }), { action: 'arm_away', entity: ALARM });
  assert.deepEqual(parseSecurity({ action: 'arm_night', entity: ALARM }), { action: 'arm_night', entity: ALARM });
  assert.deepEqual(parseSecurity({ action: 'disarm', entity: ALARM, code: CODE }), { action: 'disarm', entity: ALARM, code: CODE });
  for (const bad of [
    null, [], 'lock', {}, { action: 'lock' }, { entity: FRONT }, { action: 'open', entity: FRONT }, { action: 'lock', entity: ALARM }, { action: 'disarm', entity: FRONT },
    { action: 'lock', entity: 'light.kitchen_lights' }, { action: 'lock', entity: 'lock.' }, { action: 'lock', entity: 'lock.Front Door' }, { action: 'lock', entity: FRONT, extra: 1 },
    { action: 'disarm', entity: ALARM, code: 1234 }, { action: 'disarm', entity: ALARM, code: '' }, { action: 'disarm', entity: ALARM, code: 'x'.repeat(17) },
    { action: 'disarm', entity: ALARM, code: '12 34' }, { action: 'disarm', entity: ALARM, code: null }, { action: '__proto__', entity: FRONT },
  ]) assert.equal(parseSecurity(bad), null, JSON.stringify(bad));
});

test('locks: lock and unlock go to Home Assistant as lock.lock and lock.unlock on that entity only', async () => {
  const { s, post, calls } = await stack('locks');
  try {
    s.mock.calls.length = 0;
    assert.equal((await post({ action: 'unlock', entity: FRONT })).status, 200);
    assert.deepEqual(calls(), [`lock.unlock:${FRONT}`]);
    await waitFor(() => s.mock.states.get(FRONT).state === 'unlocked');
    s.mock.calls.length = 0;
    const r = await post({ action: 'lock', entity: BACK });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { ok: true });
    assert.deepEqual(calls(), [`lock.lock:${BACK}`]);
    assert.equal(s.mock.states.get(BACK).state, 'locked');
  } finally { await s.close(); }
});

test('the snapshot carries locks and alarms as views, the pill and popup read them, and a home without them says Cameras only', async () => {
  const { s } = await stack('both', { [ALARM]: CODE });
  try {
    const snap = (await s.req({ path: '/api/state', headers: lan })).json;
    assert.equal(snap.entities[FRONT].domain, 'lock');
    assert.equal(snap.entities[ALARM].domain, 'alarm_control_panel');
    assert.deepEqual(snap.entities[ALARM].attrs.caps, { home: true, away: true, night: true });
    assert.equal(snap.entities[ALARM].attrs.code_format, 'number');
    assert.deepEqual(S.locksOf(snap.entities).map((v) => v.id), [BACK, FRONT]);
    assert.deepEqual(S.alarmsOf(snap.entities).map((v) => v.id), [ALARM]);
    const cams = ['camera.a', 'camera.b'];
    assert.equal(S.pillStates(snap.entities, cams).security.value, 'Disarmed', 'the alarm leads');
    assert.equal(JSON.stringify(snap).includes(CODE), false, 'a code is never part of the state');
  } finally { await s.close(); }
  const plain = await stack(null);
  try {
    const snap = (await plain.s.req({ path: '/api/state', headers: lan })).json;
    assert.deepEqual(S.locksOf(snap.entities), []);
    assert.deepEqual(S.alarmsOf(snap.entities), []);
    assert.equal(S.pillStates(snap.entities, ['camera.a', 'camera.b']).security.value, '2 Cameras');
    assert.equal(S.pillStates(snap.entities, []).security.hidden, true);
  } finally { await plain.s.close(); }
  const locks = await stack('locks');
  try {
    const snap = (await locks.s.req({ path: '/api/state', headers: lan })).json;
    assert.equal(S.pillStates(snap.entities, ['camera.a']).security.value, '1 Unlocked');
    snap.entities[BACK].state = 'locked';
    assert.equal(S.pillStates(snap.entities, ['camera.a']).security.value, 'Locked');
  } finally { await locks.s.close(); }
});

test('an alarm that needs a code: the right code arms and disarms; a wrong or missing one is refused with a generic error', async () => {
  const { s, post, calls } = await stack('alarm_code', { [ALARM]: CODE });
  try {
    s.mock.calls.length = 0;
    const no = await post({ action: 'arm_away', entity: ALARM });
    assert.equal(no.status, 502);
    assert.deepEqual(no.json, { ok: false, error: 'Home Assistant request failed' });
    const wrong = await post({ action: 'arm_away', entity: ALARM, code: '0000' });
    assert.equal(wrong.status, 502);
    assert.equal(s.mock.states.get(ALARM).state, 'disarmed');
    const ok = await post({ action: 'arm_away', entity: ALARM, code: CODE });
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.json, { ok: true });
    await waitFor(() => s.mock.states.get(ALARM).state === 'armed_away');
    const off = await post({ action: 'disarm', entity: ALARM, code: CODE });
    assert.equal(off.status, 200);
    await waitFor(() => s.mock.states.get(ALARM).state === 'disarmed');
    assert.ok(calls().every((c) => c.endsWith(`:${ALARM}`)));
  } finally { await s.close(); }
});

test('an alarm with no code: arm and disarm work without one; arming home, away and night follow the panel\'s modes', async () => {
  const { s, post } = await stack('alarm');
  try {
    for (const [action, state] of [['arm_home', 'armed_home'], ['arm_night', 'armed_night'], ['arm_away', 'armed_away']]) {
      assert.equal((await post({ action, entity: ALARM })).status, 200);
      await waitFor(() => s.mock.states.get(ALARM).state === state);
    }
    assert.equal((await post({ action: 'disarm', entity: ALARM })).status, 200);
    await waitFor(() => s.mock.states.get(ALARM).state === 'disarmed');
  } finally { await s.close(); }
});

test('the code is never logged or echoed: not in the server log lines, not in any response, not in the state afterwards', async () => {
  const { s, post } = await stack('alarm_code', { [ALARM]: CODE });
  try {
    const seen = [];
    seen.push(await post({ action: 'arm_home', entity: ALARM, code: CODE }));
    seen.push(await post({ action: 'arm_home', entity: ALARM, code: '7777' }));
    seen.push(await post({ action: 'disarm', entity: ALARM, code: '7777' }));
    seen.push(await post({ action: 'disarm', entity: ALARM, code: 'x y' }));
    seen.push(await post({ action: 'disarm', entity: ALARM, code: 1234 }));
    seen.push(await post({ action: 'disarm', entity: 'alarm_control_panel.nope', code: '7777' }));
    await waitFor(() => s.mock.states.get(ALARM).state === 'armed_home');
    const state = await s.req({ path: '/api/state', headers: lan });
    for (const r of [...seen, state]) for (const secret of [CODE, '7777', '1234']) assert.equal(r.text.includes(secret), false, `a response contains ${secret}`);
    const log = s.logs.join('\n');
    for (const secret of [CODE, '7777', 'x y']) assert.equal(log.includes(secret), false, `the log contains ${secret}`);
    assert.ok(/\[security\] disarm on alarm_control_panel\.home_alarm was not accepted/.test(log), 'a refusal is logged without the code');
    assert.equal(s.logs.some((l) => /code/i.test(l) && /security/i.test(l)), false, 'no log line mentions a code');
  } finally { await s.close(); }
});

test('/api/security: same origin only, POST only, bad bodies are 400 before Home Assistant, unknown and unavailable entities are refused', async () => {
  const { s, post } = await stack('both', { [ALARM]: CODE });
  try {
    s.mock.calls.length = 0;
    for (const bad of [{}, { action: 'lock', entity: ALARM }, { action: 'lock', entity: 'light.kitchen_lights' }, { action: 'disarm', entity: ALARM, code: 99 }, 'x']) assert.equal((await post(bad)).status, 400, JSON.stringify(bad));
    assert.equal((await post({ action: 'lock', entity: FRONT }, { Host: '192.168.1.62:5091', Origin: 'https://evil.example' })).status, 403);
    assert.equal((await s.req({ path: '/api/security', headers: lan })).status, 404);
    assert.equal((await post({ action: 'lock', entity: 'lock.nope' })).status, 404);
    s.mock.setState(FRONT, { state: 'unavailable' });
    await waitFor(() => s.app.ha.states.get(FRONT).state === 'unavailable');
    assert.equal((await post({ action: 'unlock', entity: FRONT })).status, 409);
    assert.deepEqual(s.mock.calls, []);
    const big = await s.req({ method: 'POST', path: '/api/security', headers: lan, body: JSON.stringify({ action: 'lock', entity: FRONT, code: 'x'.repeat(4000) }) });
    assert.ok([400, 413].includes(big.status));
    assert.deepEqual(s.mock.calls, []);
    assert.equal((await post({ action: 'lock', entity: BACK })).status, 200);
    assert.equal((await s.req({ method: 'POST', path: '/api/security', headers: { ...lan, 'Content-Type': 'application/json' }, body: 'not json' })).status, 400);
  } finally { await s.close(); }
});
