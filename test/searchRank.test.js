'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { matchTier, rankTitles } = require('../lib/searchRank');

test('title match tiers', () => {
  assert.equal(matchTier('the box', 'The Box'), 0);
  assert.equal(matchTier('box', 'The Box'), 0, 'a leading article does not matter');
  assert.equal(matchTier('spider man', 'Spider-Man'), 0);
  assert.equal(matchTier('the box', 'The Box of Delights'), 1);
  assert.equal(matchTier('the box', 'Mystery in the Box'), 2);
  assert.equal(matchTier('knight dark', 'The Dark Knight'), 3, 'every word');
  assert.equal(matchTier('star wa', 'Star Wars: A New Hope'), 3, 'partial last word');
  assert.equal(matchTier('the box', 'The Boy'), 4);
  assert.equal(matchTier('the box', 'A Bronx Tale'), 4);
});

test('ranking: fit first, then popularity, library or not; loose matches dropped when real ones exist', () => {
  const r = rankTitles('dark knight', [
    { title: 'Dark Night', owned: true }, { title: 'The Dark Knight Rises', votes: 23000 }, { title: 'The Dark Knight', votes: 34000, owned: true },
    { title: 'Batman: The Dark Knight Returns, Part 1', votes: 1800 },
  ]);
  assert.deepEqual(r.map((x) => x.title), ['The Dark Knight', 'The Dark Knight Rises', 'Batman: The Dark Knight Returns, Part 1']);
  const typo = rankTitles('godfahter', [{ title: 'The Godfather', owned: true, rank: 2 }, { title: 'The Godfather Part II', rank: 1 }]);
  assert.equal(typo.length, 2, 'nothing fits: every result is kept');
});

test('a library title also matches by its TMDb title (Dune: Part One is TMDb\'s Dune)', () => {
  const r = rankTitles('dune', [{ title: 'Dune 2', votes: 5 }, { title: 'Dune: Part One', alt: 'Dune', owned: true, votes: 13000 }, { title: 'The Dune', votes: 3 }]);
  assert.deepEqual(r.map((x) => x.title), ['Dune: Part One', 'The Dune', 'Dune 2']);
});

