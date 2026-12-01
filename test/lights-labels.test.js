'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const src = fs.readFileSync(path.join(__dirname, '../public/js/lightshub.js'), 'utf8');
const start = src.indexOf('const ENTITY_ID_RE');
const end = src.indexOf('function lightEntries');
assert.ok(start >= 0 && end > start, 'could not find label helpers in lightshub.js');
const chunk = src.slice(start, end).replace(/export /g, '');
const sandbox = { module: { exports: {} }, exports: {}, console, stripRoom: (name) => String(name || '') };
vm.createContext(sandbox);
vm.runInContext(`${chunk}\nmodule.exports = { looksLikeEntityId, humanizeEntityId, prettyLightLabel };`, sandbox);
const { looksLikeEntityId, humanizeEntityId, prettyLightLabel } = sandbox.module.exports;

test('raw entity ids and slugs are detected', () => {
  assert.equal(looksLikeEntityId('light.mikey_s_room'), true);
  assert.equal(looksLikeEntityId('switch.family_room_tree'), true);
  assert.equal(looksLikeEntityId('family_room_tree'), true);
  assert.equal(looksLikeEntityId("Mikey's Room"), false);
  assert.equal(looksLikeEntityId('Family Room Tree'), false);
});

test('humanizeEntityId title-cases, fixes typo, and turns _s_ into a possessive', () => {
  assert.equal(humanizeEntityId('light.mikey_s_room'), "Mikey's Room");
  assert.equal(humanizeEntityId('switch.family_room_tree'), 'Family Room Tree');
  assert.equal(humanizeEntityId('switch.tv_stand'), 'TV Stand');
  assert.equal(humanizeEntityId('switch.holliday_projector'), 'Holiday Projector');
});

test('prettyLightLabel prefers a real friendly name and humanizes a raw one', () => {
  const ents = {
    'light.office': { full: 'Office Sconces', fname: 'Office Sconces', name: 'Office Sconces' },
    'light.mikey_s_room': { full: 'light.mikey_s_room', fname: 'light.mikey_s_room', name: 'light.mikey_s_room' },
  };
  const room = { name: 'Christmas Lights', area: 'christmas' };
  assert.equal(prettyLightLabel('light.office', ents, room), 'Office Sconces');
  assert.equal(prettyLightLabel('light.mikey_s_room', ents, room), "Mikey's Room");
  assert.equal(prettyLightLabel('switch.tv_stand', {}, room), 'TV Stand');
});
