'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  SCREEN_ENTITY, MOTION_ENTITY, SHOW_MS, COOLDOWN_MS, PENDING_MS, LOCAL_WAKE_MS, HIDDEN_FALLBACK_MS, VISIBLE_RETRY_MS,
  screensaverOn, hasScreensaverEntity, screensaverBlocking, motionOn, hasMotionEntity, isOffToOn,
  shouldQueueWalkUp, shouldRetryOnVisible, shouldRunIdleCadence, nextIdleDelay,
  weatherAlert, scoreSig, pickWalkUpCard, canShowCard, canStartBurst, walkUpEligible,
} = require('../lib/idle-cards');

const ready = (id) => id === 'game1';

test('screensaver gating: on means dimmed, missing entity is a desktop session', () => {
  assert.equal(screensaverOn({ [SCREEN_ENTITY]: { state: 'on' } }), true);
  assert.equal(screensaverOn({ [SCREEN_ENTITY]: { state: 'off' } }), false);
  assert.equal(screensaverOn({}), false);
  assert.equal(hasScreensaverEntity({ [SCREEN_ENTITY]: { state: 'off' } }), true);
  assert.equal(hasScreensaverEntity({}), false);
});

test('walk-up prefers a ready sports card over weather', () => {
  const cards = { game1: true, game2: true, hourly: true, daily: true };
  assert.equal(pickWalkUpCard({ gameReady: ready, cards }), 'game1');
  assert.equal(pickWalkUpCard({ gameReady: () => false, cards }), 'hourly');
  assert.equal(pickWalkUpCard({ gameReady: () => false, cards: { hourly: false, daily: true } }), 'daily');
  assert.equal(pickWalkUpCard({ gameReady: () => false, cards: { hourly: false, daily: false } }), '');
  assert.equal(pickWalkUpCard({ gameReady: () => false, cards, panels: ['daily'] }), 'daily', 'empty hourly falls through to the five-day forecast');
});

test('a card stays on cooldown unless a live score or weather alert changes', () => {
  const now = 1_000_000;
  assert.equal(canShowCard({ card: 'hourly', now }), true);
  assert.equal(canShowCard({ card: 'hourly', lastCard: 'hourly', lastAt: now - 1000, now, cooldownMs: COOLDOWN_MS }), false);
  assert.equal(canShowCard({ card: 'hourly', lastCard: 'hourly', lastAt: now - COOLDOWN_MS - 1, now }), true);
  assert.equal(canShowCard({ card: 'game1', lastCard: 'game1', lastAt: now - 1000, now, scoreChanged: true }), true);
  assert.equal(canShowCard({ card: 'hourly', lastCard: 'hourly', lastAt: now - 1000, now, alertChanged: true }), true);
  assert.equal(canShowCard({ card: 'hourly', lastCard: 'hourly', lastAt: now - 1000, now, force: true }), true);
  assert.equal(canShowCard({ card: '', now }), false);
});

test('weatherAlert and live score signatures', () => {
  assert.equal(weatherAlert({ condition: 'lightning' }), true);
  assert.equal(weatherAlert({ alerts: [{ event: 'Tornado' }] }), true);
  assert.equal(weatherAlert({ condition: 'partlycloudy' }), false);
  const a = scoreSig({ game1: { state: 'in', us: { score: 7 }, opp: { score: 3 } } });
  const b = scoreSig({ game1: { state: 'in', us: { score: 14 }, opp: { score: 3 } } });
  assert.ok(a && a !== b);
});

test('HA motion entity helpers: off → on, missing entity is ignored', () => {
  assert.equal(MOTION_ENTITY, 'binary_sensor.fire_tablet_motion');
  assert.equal(hasMotionEntity({}), false);
  assert.equal(hasMotionEntity({ [MOTION_ENTITY]: { state: 'off' } }), true);
  assert.equal(motionOn({ [MOTION_ENTITY]: { state: 'off' } }), false);
  assert.equal(motionOn({ [MOTION_ENTITY]: { state: 'on' } }), true);
  assert.equal(motionOn({ [MOTION_ENTITY]: { state: 'detected' } }), true);
  assert.equal(isOffToOn('off', 'on'), true);
  assert.equal(isOffToOn('unavailable', 'on'), true);
  assert.equal(isOffToOn('on', 'on'), false);
  assert.equal(isOffToOn('on', 'off'), false);
});

test('a hidden or lagging-screensaver trigger is queued, then retried on visible', () => {
  assert.equal(PENDING_MS, 15 * 1000);
  assert.equal(HIDDEN_FALLBACK_MS, 30 * 1000);
  assert.equal(VISIBLE_RETRY_MS, 150);
  assert.equal(shouldQueueWalkUp({ hidden: true }), true);
  assert.equal(shouldQueueWalkUp({ hidden: false, screensaverOn: true, fromTrigger: true }), true);
  assert.equal(shouldQueueWalkUp({ hidden: false, screensaverOn: true, fromTrigger: false }), false);
  assert.equal(shouldQueueWalkUp({ hidden: false, screensaverOn: false, fromTrigger: true }), false);
  const now = 1_000_000;
  assert.equal(shouldRetryOnVisible({ pendingUntil: now + 1000, now }), true);
  assert.equal(shouldRetryOnVisible({ pendingUntil: now - 1, now, hiddenFor: 1000 }), false);
  assert.equal(shouldRetryOnVisible({ now, hiddenFor: HIDDEN_FALLBACK_MS }), true);
  assert.equal(shouldRetryOnVisible({ now, hiddenFor: HIDDEN_FALLBACK_MS - 1 }), false);
});

test('the unified stack shows for 25s and the shared cooldown is 10 minutes', () => {
  assert.equal(SHOW_MS, 25_000);
  assert.equal(COOLDOWN_MS, 10 * 60_000);
  assert.equal(COOLDOWN_MS, 600_000);
  assert.equal(LOCAL_WAKE_MS, 20_000);
});

test('walk-up cards rotate through eligible cards instead of repeating one', () => {
  const cards = { game1: true, game2: true, hourly: true, daily: true };
  const ready = (id) => id === 'game1' || id === 'game2';
  assert.equal(pickWalkUpCard({ gameReady: ready, cards }), 'game1');
  assert.equal(pickWalkUpCard({ gameReady: ready, cards, lastCard: 'game1', rotate: true }), 'game2');
  assert.equal(pickWalkUpCard({ gameReady: ready, cards, lastCard: 'game2', rotate: true }), 'hourly');
  assert.equal(pickWalkUpCard({ gameReady: ready, cards, lastCard: 'hourly', rotate: true }), 'daily');
  assert.equal(pickWalkUpCard({ gameReady: ready, cards, lastCard: 'daily', rotate: true }), 'game1');
  assert.equal(pickWalkUpCard({ gameReady: () => false, cards, lastCard: 'hourly', rotate: true }), 'daily');
  assert.equal(pickWalkUpCard({ gameReady: () => false, cards, lastCard: 'daily', rotate: true }), 'hourly');
});

test('the 10-minute idle cadence runs with a screensaver entity off, not when it is on or hidden', () => {
  const base = { view: 'home', hidden: false, screensaverOn: false, pinOpen: false, npoOpen: false, gloOpen: false };
  assert.equal(shouldRunIdleCadence({ ...base, screensaverOn: false }), true, 'tablet idle Home with screensaver off');
  assert.equal(shouldRunIdleCadence({ ...base, screensaverOn: true }), false);
  assert.equal(shouldRunIdleCadence({ ...base, hidden: true }), false);
  assert.equal(shouldRunIdleCadence({ ...base, view: 'room' }), false);
  assert.equal(shouldRunIdleCadence({ ...base, pinOpen: true }), false);
  const now = 1_000_000;
  assert.equal(nextIdleDelay({ lastAt: 0, now, cooldownMs: COOLDOWN_MS }), COOLDOWN_MS);
  assert.equal(nextIdleDelay({ lastAt: now - 60_000, now, cooldownMs: COOLDOWN_MS }), 540_000);
  assert.equal(nextIdleDelay({ lastAt: now - COOLDOWN_MS, now, cooldownMs: COOLDOWN_MS }), 50);
});

test('a local wake window ignores a stale HA screensaver-on, but a hidden WebView still blocks', () => {
  const now = 1_000_000;
  assert.equal(screensaverBlocking({ hidden: true, haOn: false, now }), true);
  assert.equal(screensaverBlocking({ hidden: false, haOn: true, now }), true);
  assert.equal(screensaverBlocking({ hidden: false, haOn: true, localWakeUntil: now + 20_000, now }), false);
  assert.equal(screensaverBlocking({ hidden: true, haOn: true, localWakeUntil: now + 20_000, now }), true);
  assert.equal(screensaverBlocking({ hidden: false, haOn: true, localWakeUntil: now - 1, now }), true);
  assert.equal(screensaverBlocking({ hidden: false, haOn: false, now }), false);
});

test('a group burst lists every eligible row and the 10-minute cooldown starts when it ends', () => {
  const cards = { game1: true, game2: true, hourly: true, daily: true };
  const ready = (id) => id === 'game1';
  assert.deepEqual(walkUpEligible({ gameReady: ready, cards }), ['game1', 'hourly', 'daily']);
  const now = 2_000_000;
  assert.equal(canStartBurst({ list: ['hourly', 'daily'], now }), true);
  assert.equal(canStartBurst({ list: ['hourly'], lastAt: now - 1000, now, cooldownMs: COOLDOWN_MS }), false);
  assert.equal(canStartBurst({ list: ['hourly'], lastAt: now - COOLDOWN_MS - 1, now }), true);
  assert.equal(canStartBurst({ list: ['hourly'], lastAt: now - 1000, now, burstActive: true }), false);
  assert.equal(canStartBurst({ list: [], now, force: true }), false);
  assert.equal(canStartBurst({ list: ['hourly'], lastAt: now - 1000, now, force: true }), true);
});
