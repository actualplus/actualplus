'use strict';
// @ts-check

// Read-only evaluation for empty-payee suggestions. It reuses the same
// confidence classification as every other proposal and proves coverage,
// overlap and off-budget exposure from the live snapshot.

const {
  nativeText, isTransferLike, semanticHash, classifyConfidence,
} = require('./domain.js');
const { payeeNameKey, isAssignablePayee, isEmptyPayeeTransaction, matchesPayeeText, payeeConditions } = require('./payee-name.js');
const { transactionHash } = require('./snapshot.js');
const { ruleCovers, conditionHolds, literalAlternatives } = require('./coverage.js');

function id(value) {
  return value === null || value === undefined ? null : String(value);
}

function livePayees(snapshot) {
  return (snapshot?.payees || []).filter(isAssignablePayee);
}

function dateMs(value) {
  const int = Number(value);
  if (Number.isSafeInteger(int) && int >= 10000101 && int <= 99991231) {
    return Date.UTC(Math.floor(int / 10000), Math.floor(int / 100) % 100 - 1, int % 100);
  }
  const parsed = Date.parse(String(value));
  return Number.isFinite(parsed) ? parsed : NaN;
}

function recentCount(rows, snapshot) {
  const dates = rows.map(row => dateMs(row.date)).filter(Number.isFinite);
  if (!dates.length) return 0;
  const readAt = Date.parse(snapshot?.readAt || '');
  const reference = Number.isFinite(readAt) ? readAt : Math.max(...dates);
  const cutoff = new Date(reference);
  cutoff.setUTCFullYear(cutoff.getUTCFullYear() - 1);
  return rows.filter(row => dateMs(row.date) >= cutoff.getTime()).length;
}

// Exact values a condition can match (`is`, `oneOf`); null for the rest.
function exactTexts(op, value) {
  if (op === 'is') return [String(value)];
  return op === 'oneOf' && Array.isArray(value) ? value.map(item => String(item)) : null;
}

// Texts a condition can find inside a value (`contains`, literal `matches`).
function needleTexts(op, value) {
  if (op === 'contains') return [String(value)];
  return op === 'matches' ? literalAlternatives(value) : null;
}

// Text overlap with Actual's native comparison: case-insensitive, whitespace
// and NFKC form preserved. Two different needles only overlap when one contains
// the other; otherwise only history can prove they meet.
function textOverlaps(leftOp, leftValue, rightOp, rightValue) {
  const leftExact = exactTexts(leftOp, leftValue);
  const rightExact = exactTexts(rightOp, rightValue);
  const leftNeedles = needleTexts(leftOp, leftValue);
  const rightNeedles = needleTexts(rightOp, rightValue);
  const has = values => Boolean(values?.length) && values.every(value => nativeText(value));
  if (leftExact && rightExact) {
    return has(leftExact) && has(rightExact)
      && leftExact.some(left => rightExact.some(right => nativeText(left) === nativeText(right)));
  }
  if (leftExact && rightNeedles) {
    return has(leftExact) && has(rightNeedles)
      && leftExact.some(text => rightNeedles.some(needle => nativeText(text).includes(nativeText(needle))));
  }
  if (rightExact && leftNeedles) {
    return has(rightExact) && has(leftNeedles)
      && rightExact.some(text => leftNeedles.some(needle => nativeText(text).includes(nativeText(needle))));
  }
  if (leftNeedles && rightNeedles) {
    return has(leftNeedles) && has(rightNeedles)
      && leftNeedles.some(left => rightNeedles.some(right =>
        nativeText(left).includes(nativeText(right)) || nativeText(right).includes(nativeText(left))));
  }
  return false;
}

// Lenient row matcher for arbitrary live rules: snapshot rules may not be
// manageable (multiple actions, other stages), and validation must not abort
// the read-only evaluation.
function rowMatchesRule(row, rule) {
  const verdicts = (rule?.conditions || []).map(condition => conditionHolds(row, condition, { concrete: true }));
  if (rule?.conditionsOp === 'or') return verdicts.includes(true) ? true : verdicts.includes(null) ? null : false;
  if (verdicts.includes(false)) return false;
  return verdicts.includes(null) ? null : true;
}

// Check the selected backfill rows, including bank text. Future-rule overlap
// depends on the native conditions and the suggestion's guards.
function mayMeet(rule, rows, matched, signature) {
  if (matched.some(row => rowMatchesRule(row, rule) === true)) return true;
  const conditions = rule?.conditions || [];
  const groups = rule?.conditionsOp === 'or' ? conditions.map(condition => [condition]) : [conditions];
  return groups.some(group => {
    if (group.some(condition => blocksEmptyPayee(condition) || blocksOnBudget(condition, rows)
      || (signature.accountId && condition.field === 'account' && condition.op !== 'onBudget'
        && conditionHolds({ account_id: signature.accountId }, condition) === false))) return false;
    const sameField = group.filter(condition => condition?.field === signature.field);
    if (!sameField.length) return false;
    // Every condition on the signature field must accept the same literal; a
    // contradictory pair (`is "x" AND contains "zzz"`) never fires.
    return sameField.every(condition =>
      textOverlaps(condition.op, condition.value, signature.op, signature.value));
  });
}

function assignsPayee(action, targetId, payeeName) {
  if (action?.field === 'payee') return Boolean(targetId) && id(action.value) === id(targetId);
  if (action?.field === 'payee_name') {
    return Boolean(action.value) && payeeNameKey(action.value) === payeeNameKey(payeeName);
  }
  return false;
}

function payeeAssignments(rule) {
  return (rule?.actions || []).filter(action => action && ['payee', 'payee_name'].includes(action.field));
}

// The suggestion only acts on empty, on-budget rows. A live condition that
// requires a payee or a specific off-budget account cannot share those rows.
function blocksEmptyPayee(condition) {
  if (condition?.field !== 'payee') return false;
  if (condition.op === 'is') return condition.value !== null && condition.value !== undefined;
  if (condition.op === 'oneOf') return Array.isArray(condition.value) && !condition.value.includes(null);
  if (condition.op === 'contains') return condition.value !== null && condition.value !== undefined && condition.value !== '';
  return false;
}

function blocksOnBudget(condition, rows) {
  if (condition?.field !== 'account' || condition.op !== 'is') return false;
  const target = id(condition.value);
  const accountRows = (rows || []).filter(row => id(row.account_id) === target);
  return accountRows.length > 0 && accountRows.every(row => Number(row.offbudget) !== 0);
}

// The application proves the anchor is unchanged from the persisted evidence,
// so the sample must never leave it out. Keep the first three matches as they
// come and only replace the last slot when the anchor is one of the matches
// but fell outside the sample; a changed or absent anchor is not invented.
function evidenceRows(matched, predicateRef) {
  const rows = matched.slice(0, 3);
  const anchorId = id(predicateRef?.transactionId);
  if (!anchorId || rows.some(row => id(row.id) === anchorId)) return rows;
  const anchor = matched.find(row => id(row.id) === anchorId);
  if (anchor) rows[rows.length - 1] = anchor;
  return rows;
}

function futureRule(signature, targetId) {
  return {
    stage: 'pre', conditionsOp: 'and',
    conditions: payeeConditions(signature),
    actions: [{ field: 'payee', op: 'set', value: targetId || 'new-payee' }],
  };
}

// A live rule without the empty-payee guard is broader and covers ours. A
// static `payee_name` rule naming the same payee is the other native way to do
// exactly this assignment.
function liveRuleCovers(live, signature, targetId, payeeName) {
  const rule = futureRule(signature, targetId);
  const broad = { ...rule, conditions: rule.conditions.filter(condition => condition.field !== 'payee') };
  if (targetId && (ruleCovers(live, rule) || ruleCovers(live, broad))) return true;
  const action = (live?.actions || []).find(item => item?.field === 'payee_name' && item.value
    && payeeNameKey(item.value) === payeeNameKey(payeeName));
  if (!action) return false;
  const named = { ...rule, actions: [{ field: 'payee_name', op: 'set', value: action.value }] };
  const namedBroad = { ...named, conditions: named.conditions.filter(condition => condition.field !== 'payee') };
  return ruleCovers(live, named) || ruleCovers(live, namedBroad);
}

function coveredByLiveRule(rules, signature, targetId, payeeName) {
  return (rules || []).some(live => liveRuleCovers(live, signature, targetId, payeeName));
}

function evaluateOne(candidate, snapshot) {
  const signature = candidate.signature;
  const template = candidate.ruleTemplate || {};
  const payees = livePayees(snapshot);
  const rows = snapshot?.transactions || [];
  const conflicts = [];
  const matched = rows.filter(row => isEmptyPayeeTransaction(row) && matchesPayeeText(row, signature, true));
  const offBudget = rows.filter(row => Number(row?.offbudget) !== 0 && !row.is_parent && !row.is_child
    && !isTransferLike(row) && matchesPayeeText(row, signature));

  let targetId = id(template.targetPayeeId);
  if (targetId) {
    const target = payees.find(payee => id(payee.id) === targetId);
    if (!target || payeeNameKey(target.name) !== payeeNameKey(signature.name)) {
      conflicts.push({
        code: 'target_missing', entityId: targetId, blocking: true,
        dependencyHash: semanticHash({ targetId, nameKey: payeeNameKey(signature.name) }),
      });
    }
  } else {
    const key = payeeNameKey(signature.name);
    const byName = payees.filter(payee => payeeNameKey(payee.name) === key);
    if (byName.length > 1) {
      conflicts.push({
        code: 'target_missing', entityId: 'ambiguous-target', blocking: true,
        dependencyHash: semanticHash({ nameKey: key, candidates: byName.map(payee => id(payee.id)).sort() }),
      });
    } else {
      targetId = id(byName[0]?.id) || null;
    }
  }

  if (offBudget.length) {
    conflicts.push({
      code: 'off_budget', count: offBudget.length, blocking: true,
      dependencyHash: semanticHash(offBudget.map(transactionHash).sort()),
    });
  }

  const overlappingHashes = [];
  for (const live of snapshot?.rules || []) {
    const assignments = payeeAssignments(live);
    if (!assignments.length) continue;
    if (assignments.every(action => assignsPayee(action, targetId, signature.name))) continue;
    if (!mayMeet(live, rows, matched, signature)) continue;
    const hash = semanticHash(live);
    overlappingHashes.push(hash);
    conflicts.push({
      code: 'overlap', entityId: id(live.id), blocking: true, dependencyHash: hash,
    });
  }

  const coverage = coveredByLiveRule(snapshot?.rules, signature, targetId, signature.name);
  const blocking = conflicts.some(item => item.blocking);
  const evidence = evidenceRows(matched, candidate.predicateRef).map(row => ({
    transactionId: row.id, role: 'positive', transactionHash: transactionHash(row),
  }));
  const metrics = {
    occurrences: matched.length, consistency: 1, recentOccurrences: recentCount(matched, snapshot),
    onBudgetMatches: matched.length, offBudgetExposure: offBudget.length,
    positiveCount: matched.length, contradictoryCount: 0,
    scheduleMatches: 0, hasScheduleImpact: false, hasBlockingConflict: blocking,
    distribution: [{ targetId: targetId || 'new-payee', count: matched.length }],
  };
  return {
    kind: 'payee', origin: 'payee',
    status: blocking ? 'conflict' : coverage ? 'obsolete' : 'new',
    confidence: classifyConfidence({ ...metrics, conflicts: conflicts.filter(item => item.blocking) }),
    ruleTemplate: structuredClone(template),
    predicateRef: structuredClone(candidate.predicateRef),
    semanticKey: candidate.semanticKey,
    metrics, conflicts: conflicts.sort((left, right) =>
      `${left.code}\u0000${left.entityId || ''}`.localeCompare(`${right.code}\u0000${right.entityId || ''}`, 'en')),
    evidence, evidenceSignature: semanticHash(evidence),
    dependencyHash: semanticHash({
      signature: { field: signature.field, op: signature.op, valueHash: semanticHash(signature.value) },
      targetId, matchedTransactionHashes: matched.map(transactionHash).sort(),
      overlappingRuleHashes: overlappingHashes.sort(),
    }),
    ...(coverage ? { coverage: 'covered' } : {}),
    potentialImpactMatches: matched.length,
    unguardedOffBudgetMatches: offBudget.length,
    // Ephemeral presentation data, never persisted.
    payeeName: signature.name,
    targetPayeeId: targetId,
  };
}

/**
 * @param {Array<any>} candidates
 * @param {Record<string, any>} snapshot
 * @returns {Array<any>}
 */
function evaluatePayeeCandidates(candidates, snapshot) {
  const evaluated = (candidates || []).filter(candidate => candidate?.signature)
    .map(candidate => evaluateOne(candidate, snapshot));
  return evaluated.sort((left, right) =>
    String(left.semanticKey || '').localeCompare(String(right.semanticKey || ''), 'en'));
}

module.exports = { evaluatePayeeCandidates };
