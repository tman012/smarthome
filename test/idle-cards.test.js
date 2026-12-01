'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  SCREEN_ENTITY, SHOW_MS, COOLDOWN_MS,
  screensaverOn, hasScreensaverEntity, weatherAlert, scoreSig, pickWalkUpCard, canShowCard,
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
