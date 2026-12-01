'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  SCREEN_ENTITY, MOTION_ENTITY, SHOW_MS, COOLDOWN_MS, PENDING_MS, HIDDEN_FALLBACK_MS, VISIBLE_RETRY_MS,
  screensaverOn, hasScreensaverEntity, motionOn, hasMotionEntity, isOffToOn,
  shouldQueueWalkUp, shouldRetryOnVisible, weatherAlert, scoreSig, pickWalkUpCard, canShowCard,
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
  assert.equal(SHOW_MS, 25000);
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
