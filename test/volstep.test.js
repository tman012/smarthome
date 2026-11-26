'use strict';
// The volume step maths (v2.9.79): the Denon reads in dB (level*100 - 80, as the Denon shows it) and moves exactly 1 dB per tap, never above 0 dB or below
// -80 dB; an Alexa room reads volume_level*10 as 0 to 10 and moves one per tap; no level reads as a dash and does not move.
const { test } = require('node:test');
const assert = require('node:assert/strict');

const DEN = 'media_player.denon_avr_s760h';
const ECHO = 'media_player.kitchen_kitchen_echo_show_10';
const v = (id, level) => ({ id, attrs: level === undefined ? {} : { volume_level: level } });
const mod = () => import('../public/js/volstep.js');
const near = (a, b) => Math.abs(a - b) < 1e-9;

test('Denon readout: dB like the receiver, half dB kept', async () => {
  const { readout } = await mod();
  assert.equal(readout(v(DEN, 0.4)).text, '-40 dB');
  assert.equal(readout(v(DEN, 0.36)).text, '-44 dB');
  assert.equal(readout(v(DEN, 0.495)).text, '-30.5 dB');
  assert.equal(readout(v(DEN, 0.8)).text, '0 dB');
  assert.equal(readout(v(DEN, 0)).text, '-80 dB');
  assert.equal(readout(v(DEN)).text, '–');
});

test('Denon step: exactly 1 dB, clamped to -80..0', async () => {
  const { nextLevel } = await mod();
  assert.ok(near(nextLevel(v(DEN, 0.4), 1), 0.41));
  assert.ok(near(nextLevel(v(DEN, 0.4), -1), 0.39));
  assert.ok(near(nextLevel(v(DEN, 0.495), 1), 0.505), 'a half dB stays a half dB');
  assert.equal(nextLevel(v(DEN, 0.8), 1), null, 'no step above 0 dB');
  assert.ok(near(nextLevel(v(DEN, 0.795), 1), 0.8));
  assert.equal(nextLevel(v(DEN, 0), -1), null);
  assert.equal(nextLevel(v(DEN), 1), null);
});

test('Alexa readout and step: 0 to 10, one per tap', async () => {
  const { readout, nextLevel } = await mod();
  assert.equal(readout(v(ECHO, 0.53)).text, '5');
  assert.equal(readout(v(ECHO, 0.66)).text, '7');
  assert.equal(readout(v(ECHO, 1)).text, '10');
  assert.equal(readout(v(ECHO, 0)).text, '0');
  assert.ok(near(nextLevel(v(ECHO, 0.53), 1), 0.6));
  assert.ok(near(nextLevel(v(ECHO, 0.53), -1), 0.4));
  assert.equal(nextLevel(v(ECHO, 1), 1), null);
  assert.equal(nextLevel(v(ECHO, 0), -1), null);
  assert.equal(nextLevel(v(ECHO, 0.04), -1), null, 'shown as 0, so no step down');
  assert.equal(nextLevel(v(ECHO, 0.06), -1), 0, '1 steps to 0');
});
