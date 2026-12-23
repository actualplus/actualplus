'use strict';
// @ts-check

// How a planned rule's payee destination is compared before any write. An
// existing payee is an identity: its ID, never its name. Names only resolve to
// an ID when exactly one live payee carries that name, so two homonyms can
// never collapse into a false match.

const { payeeNameKey } = require('./payee-name.js');

// A payee that this same batch creates has no ID yet. A stable symbolic value
// lets the effective plan compare destinations without creating anything.
const PENDING_PAYEE_PREFIX = '\u0000actualplus:pending-payee\u0000';

function id(value) {
  return value === null || value === undefined ? null : String(value);
}

function payeeNameIndex(fresh) {
  const index = new Map();
  for (const payee of fresh?.payees || []) {
    if (payee?.tombstone || !payee?.name) continue;
    const key = payeeNameKey(payee.name);
    if (!key) continue;
    index.set(key, [...(index.get(key) || []), id(payee.id)]);
  }
  return index;
}

// One live payee: the text is that identity. No live payee: the symbolic name
// is exactly what create/reuse writes. More than one: ambiguous, kept apart
// from every concrete ID instead of guessing the first homonym.
function nameDestination(index, key) {
  if (!key) return null;
  const ids = index.get(key) || [];
  if (ids.length === 1) return `id:${ids[0]}`;
  return ids.length > 1 ? `ambiguous:name:${key}` : `name:${key}`;
}

function createDestinationResolver(fresh) {
  const index = payeeNameIndex(fresh);
  return {
    /** @param {any} action */
    destination(action) {
      if (!action || !['payee', 'payee_name'].includes(action.field)) return null;
      if (action.value === null || action.value === undefined || action.value === '') return null;
      const value = String(action.value);
      if (value.startsWith(PENDING_PAYEE_PREFIX)) {
        return nameDestination(index, value.slice(PENDING_PAYEE_PREFIX.length));
      }
      if (action.field === 'payee_name') return nameDestination(index, payeeNameKey(value));
      return `id:${value}`;
    },
  };
}

/** @param {any} rule @param {ReturnType<typeof createDestinationResolver>} resolver */
function payeeDestinations(rule, resolver) {
  const values = (rule?.actions || []).map(action => resolver.destination(action)).filter(Boolean);
  return [...new Set(values)].sort();
}

function sameDestinations(left, right) {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

module.exports = {
  PENDING_PAYEE_PREFIX,
  createDestinationResolver,
  payeeDestinations,
  sameDestinations,
};
