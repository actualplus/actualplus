'use strict';
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');

const { getRandomQuote, QUOTES, AUTHOR_REF } = require('../email/quotes.js');

test('getRandomQuote: returns {text, author, ref} drawn from the catalog', () => {
  const quote = getRandomQuote();
  assert.equal(typeof quote.text, 'string');
  assert.ok(quote.text.length > 10);
  assert.equal(typeof quote.author, 'string');
  assert.ok(quote.author.length > 0);
  assert.ok(QUOTES.some(q => q.text === quote.text && q.author === quote.author));
  // ref is the per-author reference link, or null.
  assert.ok(quote.ref === null || quote.ref === AUTHOR_REF[quote.author]);
});

test('getRandomQuote: returns different quotes across calls', () => {
  const seen = new Set();
  for (let i = 0; i < 30; i++) seen.add(getRandomQuote().text);
  assert.ok(seen.size > 1, 'expected multiple distinct quotes');
});

test('QUOTES: every entry has text and a known author', () => {
  const authors = new Set(Object.keys(AUTHOR_REF));
  for (const q of QUOTES) {
    assert.ok(typeof q.text === 'string' && q.text.length > 10, `bad text: ${JSON.stringify(q)}`);
    assert.ok(authors.has(q.author), `unknown author: ${q.author}`);
  }
});

test('QUOTES: Morgan Housel is the base — most of the catalog is his', () => {
  const housel = QUOTES.filter(q => q.author === 'Morgan Housel').length;
  assert.ok(housel > QUOTES.length / 2, `expected Housel to dominate, got ${housel}/${QUOTES.length}`);
});

test('getDailyQuoteFacts: estável no dia e troca no dia seguinte, inclusive na virada do ano', () => {
  const { getDailyQuoteFacts } = require('../email/quotes.js');
  assert.deepEqual(getDailyQuoteFacts('2026-12-31'), getDailyQuoteFacts('2026-12-31'));
  assert.notEqual(getDailyQuoteFacts('2026-12-31').key, getDailyQuoteFacts('2027-01-01').key);
});
