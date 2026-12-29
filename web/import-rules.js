(function () {
'use strict';
// @ts-check

window.Pages = window.Pages || {};
var M = /** @type {any} */ (window).ImportRulesModel.createForLocale(window.Locale);
var t = function (key, params) { return window.Locale.t('automacao:' + key, params || {}); };
/** Mesmo teto do lote aceito pelo daemon: selecionar além disso só produziria
 * uma falha genérica no envio. */
var MAX_BATCH = 100;
/** @type {any|null} */ var currentMount = null;
// Acompanhamento da análise assíncrona: consulta o status a cada 4 s por no
// máximo 5 min; passado o teto, a página volta a depender de recarga manual.
var JOB_POLL_MS = 4000;
var JOB_POLL_MAX_MS = 5 * 60 * 1000;
// A busca espera o usuário parar de digitar antes de refiltrar a fila.
var QUERY_DEBOUNCE_MS = 200;

/** @param {any} m */
function active(m) { return currentMount === m && !m.controller.signal.aborted && m.root.isConnected; }
/** @param {any} m @param {string} id @returns {HTMLElement} */
function el(m, id) { return /** @type {HTMLElement} */ (m.root.querySelector('#' + id)); }
/** @param {unknown} value */
function safe(value) { return esc(String(value === null || value === undefined ? '' : value)); }

/** @param {any} m @param {string} url @param {RequestInit} [options] */
async function requestJson(m, url, options) {
  var init = Object.assign({ method: 'GET', cache: 'no-store', signal: m.controller.signal }, options || {});
  var response = await apiFetch(url, init);
  if (!response || !active(m)) return null;
  var data = await response.json().catch(function () { return null; });
  if (!active(m)) return null;
  if (!response.ok || !data || data.ok === false) {
    var error = /** @type {any} */ (new Error(data && data.error || 'request_failed'));
    error.code = data && (data.code || data.details && data.details.code) || null;
    error.applicationId = data && (data.applicationId || data.details && data.details.applicationId) || null;
    throw error;
  }
  return data;
}
/** @param {any} m @param {string} url @param {any} body */
function postJson(m, url, body) {
  return requestJson(m, url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}
/** @param {any} m @param {string} base @param {string} key @param {number} generation */
async function allPages(m, base, key, generation) {
  var rows = [];
  for (var offset = 0; offset <= 10000; offset += 100) {
    var data = await requestJson(m, base + (base.includes('?') ? '&' : '?') + 'limit=100&offset=' + offset);
    if (!valid(m, generation) || !data) return null;
    if (data.ok !== true || !Array.isArray(data[key])) throw new Error('invalid_page');
    var page = data[key];
    rows = rows.concat(page);
    if (page.length < 100) break;
  }
  return rows;
}
/** @param {any} m @param {any[]} rows @param {number} generation */
async function hydrateConflicts(m, rows, generation) {
  var result = [];
  var skippedIds = [];
  // Um pedido por lote de até 100: o servidor resolve todos os detalhes do
  // mesmo snapshot, sob um único gate do SDK. Proposta que não materializa
  // mais volta marcada no próprio item e não derruba a aba.
  for (var start = 0; start < rows.length; start += 100) {
    var chunk = rows.slice(start, start + 100);
    var ids = chunk.map(function (row) { return row.id; });
    var data = await requestJson(m, '/api/import-rules/proposals/details?ids=' + encodeURIComponent(ids.join(',')));
    if (!valid(m, generation) || !data) return null;
    if (data.ok !== true || !Array.isArray(data.details)) throw new Error('invalid_details');
    var byId = new Map(data.details.map(function (detail) { return [detail.id, detail]; }));
    for (var row of chunk) {
      var detail = byId.get(row.id);
      if (!detail) throw new Error('missing_conflict_detail');
      if (!detail.ok) { skippedIds.push(row.id); continue; }
      var evidence = detail.evidence || { positive: [], contradictory: [] };
      result.push(Object.assign({}, row, detail.proposal || {}, {
        rule: detail.rule || null, presentation: detail.presentation || null, evidence: evidence,
        conflictLabels: detail.conflictLabels || {},
      }));
    }
  }
  return { rows: result, skippedIds: skippedIds };
}
/** @param {any} m @param {number} generation */
function valid(m, generation) { return active(m) && m.generation === generation; }

/** @param {any} m */
function tabState(m) { return m.tabs[m.activeTab]; }
/** @param {any} m */
function canWrite(m) { return active(m) && !m.busy && tabState(m).phase === 'ready'; }
/** @param {unknown} value */
function record(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
/** @param {unknown} value */
function nonempty(value) { return typeof value === 'string' && value.length > 0; }
/** @param {unknown} value */
function count(value) { return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0; }
/** @param {any[]} rows */
function objectList(rows) { return Array.isArray(rows) && rows.every(record); }

/** @param {any} rule */
function projectedRule(rule) {
  return record(rule) && objectList(rule.conditions) && objectList(rule.actions);
}

/** @param {any} presentation */
function validPresentation(presentation) {
  if (!projectedRule(presentation)) return false;
  var consolidation = presentation.consolidation;
  var drift = presentation.drift;
  var joins = presentation.extends;
  return (!consolidation || (projectedRule(consolidation.before)
      && (!consolidation.after || projectedRule(consolidation.after))
      && Array.isArray(consolidation.removed) && consolidation.removed.every(projectedRule)))
    && (!drift || ((!drift.before || projectedRule(drift.before)) && (!drift.current || projectedRule(drift.current))))
    && (!joins || (projectedRule(joins.before) && projectedRule(joins.after)));
}

/** @param {any} row */
function validQueueRow(row) {
  return record(row) && nonempty(row.id) && nonempty(row.semanticKey) && nonempty(row.kind)
    && count(row.version) && row.version > 0 && row.status === 'new' && typeof row.hasSamples === 'boolean'
    && record(row.metrics) && objectList(row.conflicts) && record(row.conflictLabels)
    && validPresentation(row.presentation) && record(row.presentation.facets)
    && ['accounts', 'categories', 'payees'].every(function (key) {
      var values = row.presentation.facets[key];
      return Array.isArray(values) && values.every(nonempty);
    });
}

/** @param {any} data */
function readQueue(data) {
  if (data.ok !== true || !nonempty(data.snapshotRevision) || !record(data.status)
      || !record(data.status.proposalCounts) || !record(data.status.proposalCountsByConfidence)
      || !Array.isArray(data.proposals) || !Array.isArray(data.skippedIds) || !data.skippedIds.every(nonempty)) {
    throw new Error('invalid_queue');
  }
  var total = data.status.proposalCounts.new ?? 0;
  var totals = data.status.proposalCountsByConfidence.new ?? {};
  var seen = { high: 0, medium: 0, low: 0 };
  var inventory = new Map();
  for (var row of data.proposals) {
    if (!validQueueRow(row) || !Object.hasOwn(seen, row.confidence) || inventory.has(row.id)) throw new Error('invalid_queue_row');
    inventory.set(row.id, row);
    seen[row.confidence]++;
  }
  for (var id of data.skippedIds) {
    if (inventory.has(id)) throw new Error('duplicate_proposal');
    inventory.set(id, null);
  }
  var confidences = Object.keys(seen);
  if (!record(totals) || !count(total) || total !== inventory.size
      || !confidences.every(function (key) { return count(totals[key] ?? 0) && (totals[key] ?? 0) >= seen[key]; })
      || confidences.reduce(function (sum, key) { return sum + (totals[key] ?? 0); }, 0) !== total) {
    throw new Error('incomplete_queue');
  }
  return {
    status: data.status, revision: data.snapshotRevision, rows: data.proposals, skippedIds: data.skippedIds,
    inventory: inventory, facets: M.collectFacets(data.proposals),
    breakdown: M.queueBreakdown(data.status, (totals.high ?? 0) + (totals.medium ?? 0)),
  };
}

/** @param {any} m @param {Map<string, any>} inventory */
function prunePayeeNames(m, inventory) {
  for (var [id, edit] of m.payeeNames) {
    var row = inventory.get(id);
    if (!inventory.has(id) || (row && row.semanticKey !== edit.semanticKey)) m.payeeNames.delete(id);
  }
}

/** @param {any} m @param {string} tab @param {number} generation */
async function loadTab(m, tab, generation) {
  if (tab === 'proposals') {
    var data = await requestJson(m, '/api/import-rules/proposals/queue');
    return data && valid(m, generation) ? readQueue(data) : null;
  }
  if (tab === 'integrity') {
    var integrity = await requestJson(m, '/api/import-integrity/status');
    if (integrity && (integrity.ok !== true || !nonempty(integrity.status)
        || (integrity.anomalies !== undefined && !objectList(integrity.anomalies)))) throw new Error('invalid_integrity');
    return integrity;
  }
  if (tab === 'history') {
    var applications = await allPages(m, '/api/import-rules/applications', 'applications', generation);
    return applications ? { applications: applications } : null;
  }
  var rows = await allPages(m, '/api/import-rules/proposals?status=conflict', 'proposals', generation);
  return rows && valid(m, generation) ? hydrateConflicts(m, rows, generation) : null;
}

/** @param {string|null} iso */
function dateTime(iso) {
  if (!iso) return t('page.application.pending');
  return window.Locale.fmt.fmtDateTime(iso) || String(iso);
}
/** @param {any} m */
function renderSummary(m) {
  if (!active(m)) return;
  var summary = M.formatStatus(m.statusPayload);
  var queue = m.tabs.proposals.data?.breakdown || M.queueBreakdown(m.statusPayload, 0);
  var analytics = queue.analyticsCount ? t('page.lowConfidence', { count: queue.analyticsCount }) : '';
  var conflicts = summary.conflictCount ? t('page.conflicts', { count: summary.conflictCount }) : t('page.conflictsZero');
  el(m, 'ir-summary').innerHTML = '<div class="ir-summary-main"><span class="ir-summary-kicker">' + safe(t('page.summaryTitle')) + '</span>'
    + '<strong>' + safe(dateTime(summary.completedAt)) + '</strong><span>' + safe(summary.jobLabel) + '</span></div>'
    + '<dl class="ir-summary-metrics"><div><dt>' + safe(t('page.eligible')) + '</dt><dd>' + safe(t('page.eligibleValue', { count: summary.transactions })) + '</dd></div>'
    + '<div><dt>' + safe(t('page.duration')) + '</dt><dd>' + safe(summary.duration) + '</dd></div>'
    + '<div><dt>' + safe(t('page.queue')) + '</dt><dd>' + safe(t('page.queueValue', { count: queue.reviewCount })) + safe(analytics) + safe(conflicts) + '</dd></div></dl>';
  /** @type {HTMLButtonElement} */ (el(m, 'ir-analyze')).textContent = summary.jobActive ? t('page.analyzeQueued') : t('page.analyze');
}
/** @param {any} proposal */
function conflictHtml(proposal) {
  // "Entra numa regra que já existe" é o que a proposta faz, e as linhas do cartão já dizem.
  return (proposal.conflicts || []).filter(function (conflict) { return conflict.code !== 'extends'; }).map(function (conflict) {
    return '<li><strong>' + safe(conflict.blocking ? t('page.proposal.blocking') : t('page.proposal.review')) + ':</strong> '
      + safe(M.conflictText(conflict, proposal.conflictLabels)) + '</li>';
  }).join('');
}
/** @param {any} proposal @param {any} sample @param {'positive'|'contradictory'} role */
function evidenceLine(proposal, sample, role) {
  var date = sample.date;
  if (typeof date === 'number') { var raw = String(date); date = raw.slice(0, 4) + '-' + raw.slice(4, 6) + '-' + raw.slice(6, 8); }
  var description = sample.importedPayee || sample.notes;
  return '<li><div class="ir-sample-head"><span>' + safe(Fmt.fmtDayMonth(date)) + ' · ' + safe(sample.account || sample.account_name || t('page.filters.account'))
    + '</span><strong>' + safe(fmtSigned(Number(sample.amount) || 0)) + '</strong></div>'
    + (description ? '<p class="ir-sample-description text-note">' + safe(description) + '</p>' : '')
    + '<p class="ir-sample-reason text-note">' + safe(M.evidenceExplanation(proposal, sample, role)) + '</p></li>';
}
/** @param {any} proposal @param {any} evidence */
function evidenceHtml(proposal, evidence) {
  return '<p class="ir-evidence-help">' + safe(t('page.proposal.samplesHelp'))
    + safe(proposal.kind === 'regular' ? t('page.proposal.samplesRegular') : proposal.kind === 'payee' ? t('page.proposal.samplesPayee') : t('page.proposal.samplesPre')) + '</p>'
    + '<div class="ir-evidence-grid"><div><h3>' + safe(t('page.proposal.positive')) + '</h3><ul>'
    + evidence.positive.map(function (sample) { return evidenceLine(proposal, sample, 'positive'); }).join('') + '</ul></div>'
    + '<div><h3>' + safe(t('page.proposal.contradictory')) + '</h3><ul>'
    + evidence.contradictory.map(function (sample) { return evidenceLine(proposal, sample, 'contradictory'); }).join('') + '</ul></div></div>';
}

/** @param {any} proposal */
function sampleDobraKey(proposal) { return 'import-regras.proposta.' + proposal.id + '.amostras'; }
/** @param {any} proposal */
function sampleIdentity(proposal) { return JSON.stringify([proposal.id, proposal.semanticKey]); }
/** @param {any} m @param {any} proposal */
function sampleOpen(m, proposal) {
  var identity = sampleIdentity(proposal);
  if (!m.expandedSamples.has(identity)) {
    m.expandedSamples.set(identity, Boolean(window.Dobras?.get(sampleDobraKey(proposal))));
  }
  return m.expandedSamples.get(identity);
}

/** @param {any} m @param {any} proposal */
function sampleEntry(m, proposal) {
  return m.sampleEntries.get(proposal.id) || m.sampleCache.get(proposal.id);
}

/** @param {any} proposal @param {any} entry */
function sampleHtml(proposal, entry) {
  if (!entry) return '';
  if (entry.phase === 'loading') return '<p class="ir-evidence-help">' + safe(t('page.samples.loading')) + '</p>';
  if (entry.phase === 'error') {
    return '<p class="ir-evidence-help">' + safe(t(entry.stale ? 'page.samples.stale' : 'page.samples.error')) + '</p>'
      + '<button type="button" class="btn btn--ghost" data-ir-sample-retry>'
      + safe(t(entry.stale ? 'page.samples.refresh' : 'page.error.retry')) + '</button>';
  }
  if (!entry.evidence.positive.length && !entry.evidence.contradictory.length) {
    return '<p class="ir-evidence-help">' + safe(t('page.samples.empty')) + '</p>';
  }
  return evidenceHtml(proposal, entry.evidence);
}

/** @param {any} m @param {any} proposal */
function evidencePanel(m, proposal) {
  var heading = '<summary>' + safe(t('page.proposal.samples')) + '</summary>';
  if (m.activeTab === 'proposals') {
    if (!proposal.hasSamples) return '';
    return '<details class="ir-evidence" data-ir-samples="' + safe(proposal.id) + '"' + (sampleOpen(m, proposal) ? ' open' : '') + '>'
      + heading + '<div data-ir-sample-body aria-live="polite">' + sampleHtml(proposal, sampleEntry(m, proposal)) + '</div></details>';
  }
  var evidence = proposal.evidence;
  return evidence && (evidence.positive.length || evidence.contradictory.length)
    ? '<details class="ir-evidence" data-dobra="' + safe(sampleDobraKey(proposal)) + '">' + heading + evidenceHtml(proposal, evidence) + '</details>'
    : '';
}

/** @param {any} m @param {any} proposal @param {any} entry */
function paintSamples(m, proposal, entry) {
  var panel = m.root.querySelector('[data-ir-samples="' + CSS.escape(proposal.id) + '"]');
  var body = panel?.querySelector('[data-ir-sample-body]');
  if (body) body.innerHTML = sampleHtml(proposal, entry);
}

/** @param {any} data @param {any} proposal */
function validSamples(data, proposal) {
  return data && data.ok === true && data.id === proposal.id && data.version === proposal.version
    && nonempty(data.snapshotRevision) && record(data.evidence)
    && objectList(data.evidence.positive) && objectList(data.evidence.contradictory);
}

/** @param {any} m @param {any} proposal @param {boolean} [retry] */
async function loadSamples(m, proposal, retry) {
  var existing = sampleEntry(m, proposal);
  if (existing && !(retry && existing.phase === 'error')) return;
  var generation = m.generation;
  var queue = m.tabs.proposals.data;
  var entry = {
    phase: 'loading', version: proposal.version, semanticKey: proposal.semanticKey,
    revision: queue.revision, controller: new AbortController(), evidence: null, stale: false,
  };
  m.sampleCache.delete(proposal.id);
  m.sampleEntries.set(proposal.id, entry);
  paintSamples(m, proposal, entry);
  var data;
  var failure;
  try {
    data = await requestJson(m, '/api/import-rules/proposals/' + encodeURIComponent(proposal.id) + '/samples?version=' + proposal.version,
      { signal: entry.controller.signal });
    if (!validSamples(data, proposal)) throw new Error('invalid_samples');
  } catch (error) { failure = error; }
  if (!valid(m, generation) || m.activeTab !== 'proposals' || tabState(m).phase !== 'ready'
      || m.tabs.proposals.data.inventory.get(proposal.id) !== proposal || m.sampleEntries.get(proposal.id) !== entry) return;
  entry.controller = null;
  if (failure) {
    entry.phase = 'error';
    entry.stale = ['not_found', 'proposal_stale'].includes(failure.message);
  } else {
    entry.phase = 'loaded';
    entry.revision = data.snapshotRevision;
    entry.evidence = data.evidence;
  }
  m.sampleCache.set(proposal.id, entry);
  paintSamples(m, proposal, entry);
}

/** @param {any} m */
function reconcileSamples(m) {
  if (m.activeTab !== 'proposals' || tabState(m).phase !== 'ready') return;
  var inventory = m.tabs.proposals.data.inventory;
  el(m, 'ir-list').querySelectorAll('[data-ir-samples][open]').forEach(function (panel) {
    var proposal = inventory.get(panel.getAttribute('data-ir-samples'));
    if (proposal && sampleOpen(m, proposal)) void loadSamples(m, proposal);
  });
}

/** @param {any} m @param {HTMLElement} target @param {MouseEvent} event */
function handleSampleClick(m, target, event) {
  var summary = /** @type {HTMLElement|null} */ (target.closest('summary'));
  var retry = target.closest('[data-ir-sample-retry]');
  var panel = /** @type {HTMLDetailsElement|null} */ ((summary || retry)?.closest('[data-ir-samples]'));
  if (!panel || m.activeTab !== 'proposals' || tabState(m).phase !== 'ready') return false;
  var proposal = m.tabs.proposals.data.inventory.get(panel.getAttribute('data-ir-samples'));
  if (!proposal) return false;
  if (retry) {
    if (sampleEntry(m, proposal)?.stale) { if (!m.busy) void load(m, { retry: true }); }
    else {
      /** @type {HTMLElement} */ (panel.querySelector('summary')).focus();
      void loadSamples(m, proposal, true);
    }
  } else {
    event.preventDefault();
    panel.open = !panel.open;
    m.expandedSamples.set(sampleIdentity(proposal), panel.open);
    window.Dobras?.set(sampleDobraKey(proposal), panel.open);
    if (panel.open) void loadSamples(m, proposal);
  }
  return true;
}

// Propostas novas se aprovam ou rejeitam; um conflito só se dispensa.
/** @param {any} m @param {any} proposal */
function selectable(m, proposal) {
  return (m.activeTab === 'proposals' && proposal.status === 'new')
    || (m.activeTab === 'conflicts' && proposal.status === 'conflict');
}
// O que explica o cartão além da regra: aviso de regra vigiada, juntar regras
// ou a regra existente que a proposta completa.
/** @param {{label: string, text: string}[]} lines */
function detailsHtml(lines) {
  return '<dl class="ir-drift text-note">' + lines.map(function (line) {
    return '<div><dt>' + safe(line.label) + '</dt><dd>' + safe(line.text) + '</dd></div>';
  }).join('') + '</dl>';
}
/** @param {any} m @param {any} proposal */
function proposalCard(m, proposal) {
  var metrics = proposal.metrics || {};
  // Manutenção de regra (aviso, juntar) não tem evidência: métricas e lista de
  // conflitos repetiriam o título com zeros.
  var lines = M.detailLines(proposal);
  var maintenance = M.isRuleMaintenance(proposal);
  var conflicts = maintenance ? '' : conflictHtml(proposal);
  var disabled = m.busy || !selectable(m, proposal) ? ' disabled' : '';
  var confidence = { high: t('page.filters.confidenceHigh'), medium: t('page.filters.confidenceMedium'), low: t('page.filters.confidenceLow') }[proposal.confidence] || proposal.confidence;
  var kind = M.kindLabel(proposal.kind);
  var suggestion = proposal.presentation && proposal.presentation.suggestion;
  var edit = m.activeTab === 'proposals' && m.payeeNames.get(proposal.id);
  var payeeName = edit && edit.semanticKey === proposal.semanticKey ? edit.value : suggestion && suggestion.payeeName;
  var payeeNameField = suggestion && !suggestion.existing
    ? '<label class="ir-payee-name"><span>' + safe(t('suggestion.editName')) + '</span>'
      + '<input type="text" maxlength="60" data-payee-name="' + safe(proposal.id)
      // Nome do campo entre dois desenhos: proposta que mudou de sentido não herda o texto.
      + '" data-keep="' + safe('payee-name:' + proposal.id + ':' + proposal.semanticKey) + '" value="' + safe(payeeName) + '"'
      + (disabled ? ' disabled' : '') + ' aria-label="' + safe(t('suggestion.editName')) + '"></label>'
      + '<p class="ir-payee-hint text-note">' + safe(t('suggestion.editHint')) + '</p>'
    : '';
  var aiNote = M.aiPositivesNote(metrics);
  var positiveCount = metrics.positiveCount || 0;
  var contradictoryCount = metrics.contradictoryCount || 0;
  var positiveLabel = positiveCount ? t('page.proposal.positive', { count: positiveCount }) : t('page.proposal.positiveZero');
  var contradictoryLabel = contradictoryCount ? t('page.proposal.contradictory', { count: contradictoryCount }) : t('page.proposal.contradictoryZero');
  return '<article class="card ir-proposal"><div class="ir-proposal-head"><label class="ir-select">'
    + '<input type="checkbox" data-proposal-id="' + safe(proposal.id) + '" aria-label="' + safe(t('page.proposal.select', { kind: kind.toLowerCase() })) + '"'
    + (m.selected.has(proposal.id) ? ' checked' : '') + disabled + '><span class="ir-kind ir-kind--' + safe(proposal.kind) + '">' + safe(kind) + '</span></label>'
    + '<span class="ir-confidence ir-confidence--' + safe(proposal.confidence) + '">' + safe(t('page.proposal.confidence', { level: confidence })) + '</span></div>'
    + '<p class="ir-rule">' + safe(M.describeRule(proposal)) + '</p>' + (lines.length ? detailsHtml(lines) : '') + payeeNameField
    + (maintenance ? '' : '<div class="ir-evidence-metrics">'
    + '<span><strong>' + safe(positiveCount) + '</strong> ' + safe(positiveLabel) + (aiNote ? ' · ' + safe(aiNote) : '') + '</span><span><strong>' + safe(contradictoryCount) + '</strong> ' + safe(contradictoryLabel) + '</span>'
    + '<span><strong>' + safe(metrics.onBudgetMatches || metrics.occurrences || 0) + '</strong> ' + safe(t('page.proposal.onBudget', { count: metrics.onBudgetMatches || metrics.occurrences || 0 })) + '</span><span><strong>' + safe(metrics.offBudgetExposure || 0) + '</strong> ' + safe(t('page.proposal.offBudget', { count: metrics.offBudgetExposure || 0 })) + '</span></div>')
    + (conflicts ? '<ul class="ir-conflicts">' + conflicts + '</ul>' : '')
    + evidencePanel(m, proposal) + '</article>';
}
/** @param {any} m @param {any} application */
function applicationCard(m, application) {
  var labels = { pending: t('page.application.pending'), running: t('page.application.running'), completed: t('page.application.completed'), failed: t('page.application.failed'), rolling_back: t('page.application.rollingBack'), rolled_back: t('page.application.rolledBack'), rollback_failed: t('page.application.rollbackFailed') };
  var rollback = application.rollbackable ? '<button type="button" class="btn btn--ghost ir-rollback" data-ir-write data-ir-rollback="'
    + safe(application.id) + '"' + (m.busy ? ' disabled' : '') + '>' + safe(t('page.application.revert')) + '</button>' : '';
  // Data, estado e alterações primeiro; hash de 64 caracteres e manifesto são
  // auditoria, não o que se lê ao percorrer o histórico no telefone.
  return '<article class="card ir-application"><div class="ir-application-head"><div><span class="ir-summary-kicker">' + safe(t('page.application.kicker')) + '</span><h3>'
    + safe(labels[application.status] || application.status) + '</h3></div>' + rollback + '</div><dl class="ir-application-meta">'
    + '<div><dt>' + safe(t('page.application.started')) + '</dt><dd>' + safe(dateTime(application.startedAt)) + '</dd></div></dl>'
    + (application.rollbackExpired ? '<p class="ir-application-changes">' + safe(t('page.application.expired')) + '</p>' : '')
    + '<h4>' + safe(t('page.application.changes')) + '</h4><p class="ir-application-changes">' + safe(M.applicationChanges(application)) + '</p>'
    + (application.error && application.error.message ? '<p class="alert alert--bad">' + safe(application.error.message) + '</p>' : '')
    + '<details class="ir-application-details" data-dobra="import-regras.aplicacao.' + safe(application.id) + '.detalhes"><summary>' + safe(t('page.application.details')) + '</summary><dl class="ir-application-meta">'
    + '<div><dt>' + safe(t('page.application.backup')) + '</dt><dd><code>'
    + safe(application.backupSha256 || t('page.application.unavailable')) + '</code></dd></div><div><dt>' + safe(t('page.application.manifest')) + '</dt><dd>' + safe(application.manifestAvailable ? t('page.application.available') : t('page.application.unavailableLabel')) + '</dd></div></dl></details></article>';
}
/** @param {HTMLSelectElement} select @param {string[]} values @param {string} label */
function options(select, values, label) {
  var current = select.value;
  select.innerHTML = '<option value="all">' + safe(label) + '</option>' + values.map(function (value) { return '<option value="' + safe(value) + '">' + safe(value) + '</option>'; }).join('');
  select.value = values.includes(current) ? current : 'all';
}
/** Recalcula as facetas e recria os selects só quando o conjunto de propostas
 * carregado mudou; a busca por texto refiltra sem tocar nos selects.
 * @param {any} m */
function renderFacets(m) {
  if (m.facetsFor === m.proposalRows) return;
  var facets = tabState(m).data.facets || M.collectFacets(m.proposalRows);
  options(/** @type {HTMLSelectElement} */ (el(m, 'ir-account')), facets.accounts, t('page.filters.allAccounts'));
  options(/** @type {HTMLSelectElement} */ (el(m, 'ir-category')), facets.categories, t('page.filters.allCategories'));
  options(/** @type {HTMLSelectElement} */ (el(m, 'ir-payee')), facets.payees, t('page.filters.allPayees'));
  m.facetsFor = m.proposalRows;
}
/** @param {any} m */
function updateBatch(m) {
  if (!active(m)) return;
  var selected = m.proposalRows.filter(function (item) { return m.selected.has(item.id); });
  var count = selected.length;
  var conflicts = m.activeTab === 'conflicts';
  // Baixa confiança aparece para revisão, mas não entra em Aprovar e aplicar.
  var low = conflicts ? 0 : selected.filter(function (item) { return item.confidence === 'low'; }).length;
  var applicable = count - low;
  el(m, 'ir-selected-count').textContent = count
    ? t('page.batch.selected', { count: count }) + (low ? ' · ' + t('page.batch.lowExcluded', { count: low }) : '')
      + (count >= MAX_BATCH ? ' · ' + t('page.batch.limit', { limit: MAX_BATCH }) : '')
    : t('page.batch.none');
  // Sem seleção, o telefone mostra só a contagem (CSS): três botões
  // desabilitados de largura cheia ocupavam ~180px antes da primeira proposta.
  el(m, 'ir-batch').classList.toggle('ir-batch--empty', !count);
  el(m, 'ir-apply').hidden = conflicts;
  el(m, 'ir-reject').textContent = conflicts ? t('page.batch.dismiss') : t('page.batch.reject');
  /** @type {HTMLButtonElement} */ (el(m, 'ir-apply')).disabled = m.busy || !applicable
    || (m.activeTab !== 'proposals' && !conflicts);
  /** @type {HTMLButtonElement} */ (el(m, 'ir-reject')).disabled = m.busy || !count
    || (m.activeTab !== 'proposals' && !conflicts);
}
/** @param {any} m */
function hasDefaultProposalFilters(m) {
  return m.activeTab === 'proposals'
    && /** @type {HTMLSelectElement} */ (el(m, 'ir-kind')).value === 'all'
    && /** @type {HTMLSelectElement} */ (el(m, 'ir-confidence')).value === 'all'
    && /** @type {HTMLSelectElement} */ (el(m, 'ir-account')).value === 'all'
    && /** @type {HTMLSelectElement} */ (el(m, 'ir-category')).value === 'all'
    && /** @type {HTMLSelectElement} */ (el(m, 'ir-payee')).value === 'all'
    && !/** @type {HTMLInputElement} */ (el(m, 'ir-query')).value.trim();
}
/** Selo do botão "Filtros" (só aparece no telefone): quantos filtros do painel
 * recolhido estão fora do repouso — o recolhido não pode esconder que a lista
 * está filtrada. @param {any} m @param {{kind:string, confidence:string, account:string, category:string, payee:string}} filters */
function renderFilterBadge(m, filters) {
  var badge = el(m, 'ir-fbadge');
  var toggle = el(m, 'ir-ftoggle');
  if (!badge || !toggle) return;
  var count = M.activeFilterCount(filters);
  badge.hidden = count === 0;
  badge.textContent = count ? String(count) : '';
  toggle.setAttribute('aria-label', count ? t('page.filters.active', { count: count }) : t('page.filters.none'));
}
/** @param {any} m @param {boolean} open */
function setFiltersOpen(m, open) {
  el(m, 'ir-filters').classList.toggle('open', open);
  var toggle = el(m, 'ir-ftoggle');
  if (toggle) toggle.setAttribute('aria-expanded', String(open));
}
/** @param {number} count */
function emptyCount(label, count) {
  return count ? '<li>' + safe(label) + '</li>' : '';
}
function queueEmptyState(m, message) {
  var b = M.proposalBreakdown(m.tabs.proposals.data.status);
  var counts = emptyCount(t('page.empty.applied', { count: b.applied }), b.applied)
    + emptyCount(t('page.empty.obsolete', { count: b.obsolete }), b.obsolete)
    + emptyCount(t('page.empty.rejected', { count: b.rejected }), b.rejected)
    + emptyCount(t('page.empty.conflict', { count: b.conflict }), b.conflict)
    + emptyCount(t('page.empty.newHigh', { count: b.newHigh }), b.newHigh)
    + emptyCount(t('page.empty.newMedium', { count: b.newMedium }), b.newMedium)
    + emptyCount(t('page.empty.newLow', { count: b.newLow }), b.newLow);
  return '<div class="card empty"><p>' + safe(message) + '</p>'
    + '<p>' + safe(t('page.empty.why')) + '</p>'
    + (counts ? '<h3 class="ir-empty-kicker">' + safe(t('page.empty.breakdownTitle')) + '</h3><ul class="ir-empty-counts">' + counts + '</ul>' : '')
    + '<p class="text-note">' + safe(t('page.empty.obsoleteNote')) + '</p>'
    + '<div class="ir-empty-actions">'
    + (b.newLow ? '<button type="button" id="ir-show-analytics" class="btn btn--ghost">' + safe(t('page.empty.showLow')) + '</button>' : '')
    + '<button type="button" id="ir-show-payees" class="btn btn--ghost">' + safe(t('page.empty.seePayees')) + '</button>'
    + '</div><p class="ir-payee-hint text-note">' + safe(t('page.empty.payeeHint')) + '</p></div>';
}
function tabContentIds() { return ['ir-list', 'ir-empty', 'ir-integrity-panel', 'ir-skipped', 'ir-filters', 'ir-batch']; }
/** @param {any} m @param {'loading'|'ready'|'error'} phase */
function setTabPhase(m, phase) {
  tabState(m).phase = phase;
  el(m, 'ir-list').setAttribute('aria-busy', String(phase === 'loading'));
  el(m, 'ir-tab-loading-text').textContent = phase === 'loading' ? t('page.tabLoading') : '';
  el(m, 'ir-tab-loading-text').hidden = phase !== 'loading';
  el(m, 'ir-tab-error').hidden = phase !== 'error';
  if (phase !== 'ready') tabContentIds().forEach(function (id) { el(m, id).hidden = true; });
  /** @type {HTMLButtonElement} */ (el(m, 'ir-analyze')).disabled = !canWrite(m);
}

/** @param {any} m */
function renderList(m) {
  if (!active(m)) return;
  if (tabState(m).phase !== 'ready') return;
  var integrityPanel = el(m, 'ir-integrity-panel');
  if (m.activeTab === 'integrity') {
    el(m, 'ir-filters').hidden = true; el(m, 'ir-batch').hidden = true; el(m, 'ir-list').hidden = true; el(m, 'ir-empty').hidden = true; el(m, 'ir-skipped').hidden = true;
    integrityPanel.hidden = false;
    var divergent = m.integrity && m.integrity.status === 'divergent';
    var unavailable = !m.integrity || m.integrity.status === 'unavailable';
    var anomalies = m.integrity && m.integrity.anomalies || [];
    var rows = anomalies.map(function (a) {
      var cardLine = M.cardArtifactLine(a);
      if (cardLine) return '<li><strong>' + safe(a.accountName || a.accountId) + '</strong> · ' + safe(cardLine) + '</li>';
      // O reparo automático só existe para a fusão em filho de split — ele
      // reconstrói o pai com a lista completa de subtransações. Fusão em linha
      // comum é detectada e listada, mas o conserto lá é outro.
      var repair = a.type === 'misdated-import' && a.isChild && a.accountId && a.transactionId
        ? ' <button type="button" class="btn btn--ghost ir-repair" data-ir-repair="' + safe(a.accountId + ':' + a.transactionId) + '">' + safe(t('page.integrity.reviewFix')) + '</button>' : '';
      var integrityDate = function (value) {
        var digits = String(value || '');
        var iso = /^\d{8}$/.test(digits) ? digits.slice(0, 4) + '-' + digits.slice(4, 6) + '-' + digits.slice(6, 8) : digits;
        return iso ? Fmt.fmtDayMonth(iso) : '—';
      };
      return '<li><strong>' + safe(a.accountName || a.accountId) + '</strong> · ' + safe(a.type) + ' · ' + safe(t('page.integrity.localDate', { date: integrityDate(a.localDate) })) + ' / ' + safe(t('page.integrity.externalDate', { date: integrityDate(a.externalDate) })) + ' · <code>' + safe(a.externalId || a.transactionId || '—') + '</code>' + repair + '</li>';
    }).join('');
    integrityPanel.innerHTML = '<div class="ir-integrity-head"><div><span class="ir-summary-kicker">' + safe(t('page.integrity.kicker')) + '</span><h2>'
      + safe(unavailable ? t('page.integrity.unavailable') : divergent ? t('page.integrity.incident') : t('page.integrity.reconciled')) + '</h2></div>'
      + '<span class="ir-integrity-status ' + (unavailable ? 'is-unavailable' : divergent ? 'is-divergent' : 'is-ok') + '">' + safe(unavailable ? t('page.integrity.noVerdict') : divergent ? t('page.integrity.review') : t('page.integrity.allGood')) + '</span></div>'
      + '<p>' + safe(unavailable ? t('page.integrity.unavailableText') : divergent ? t('page.integrity.incidentText') : t('page.integrity.reconciledText')) + '</p>'
      + (rows ? '<ul class="ir-integrity-list">' + rows + '</ul>' : '')
      + M.cardArtifactNotes(anomalies).map(function (note) { return '<p>' + safe(note) + '</p>'; }).join('')
      + '<small>' + safe(t('page.integrity.inspected', { count: m.integrity && m.integrity.inspected || 0, coverage: m.integrity && m.integrity.coverage || t('page.integrity.local') })) + '</small>';
    updateBatch(m); return;
  }
  integrityPanel.hidden = true;
  el(m, 'ir-list').hidden = false;
  var history = m.activeTab === 'history';
  el(m, 'ir-filters').hidden = history;
  el(m, 'ir-batch').hidden = m.activeTab !== 'proposals' && m.activeTab !== 'conflicts';
  var skipped = m.skippedIds || [];
  var skippedNote = el(m, 'ir-skipped');
  if (skippedNote) {
    if (!history && skipped.length) {
      skippedNote.innerHTML = safe(t('page.empty.skipped', { count: skipped.length }));
      skippedNote.hidden = false;
    } else {
      skippedNote.hidden = true;
    }
  }
  var visible;
  if (history) {
    visible = m.applications;
    el(m, 'ir-list').innerHTML = visible.map(function (item) { return applicationCard(m, item); }).join('');
  } else {
    renderFacets(m);
    var confidence = /** @type {HTMLSelectElement} */ (el(m, 'ir-confidence')).value;
    var filters = {
      kind: /** @type {HTMLSelectElement} */ (el(m, 'ir-kind')).value, confidence: confidence,
      account: /** @type {HTMLSelectElement} */ (el(m, 'ir-account')).value,
      category: /** @type {HTMLSelectElement} */ (el(m, 'ir-category')).value, payee: /** @type {HTMLSelectElement} */ (el(m, 'ir-payee')).value,
    };
    renderFilterBadge(m, filters);
    visible = M.filterProposals(m.proposalRows, Object.assign({}, filters, {
      query: /** @type {HTMLInputElement} */ (el(m, 'ir-query')).value,
      // Confiança baixa sai da fila só na aba de propostas; um conflito
      // de drift é sempre baixa e sumiria da única aba que o mostra. O atalho
      // de favorecidos vazios também carrega a baixa e precisa exibi-la.
      includeLow: m.activeTab === 'conflicts' || filters.kind === 'payee',
    }));
    var lowNote = m.activeTab === 'proposals' && filters.kind === 'payee'
      && visible.some(function (item) { return item.confidence === 'low'; })
      ? '<p class="ir-low-note text-note" role="note">' + safe(t('page.filters.lowPayeeNote')) + '</p>' : '';
    el(m, 'ir-list').innerHTML = lowNote + visible.map(function (item) { return proposalCard(m, item); }).join('');
  }
  var empty = el(m, 'ir-empty');
  if (!visible.length) {
    // Fila vazia não é filtro sem resultado: só quem ligou um filtro pode ler
    // "corresponde aos filtros", senão o texto manda procurar um filtro que
    // ninguém aplicou.
    var emptyMessage = history ? t('page.empty.history')
      : m.activeTab === 'conflicts' ? t('page.empty.conflicts')
      : hasDefaultProposalFilters(m) ? t('page.empty.proposalsQueue')
      : t('page.empty.proposals');
    var filteredProposals = m.activeTab === 'proposals' && !hasDefaultProposalFilters(m);
    empty.innerHTML = m.activeTab === 'proposals' && hasDefaultProposalFilters(m)
      ? queueEmptyState(m, emptyMessage)
      : filteredProposals
        ? '<div class="card empty"><p>' + safe(emptyMessage) + '</p><div class="ir-empty-actions">'
          + '<button type="button" id="ir-show-payees" class="btn btn--ghost">' + safe(t('page.empty.seePayees')) + '</button>'
          + '</div></div>'
        : emptyState(emptyMessage);
    empty.hidden = false;
  }
  else { empty.innerHTML = ''; empty.hidden = true; }
  el(m, 'ir-batch').hidden = (m.activeTab !== 'proposals' && m.activeTab !== 'conflicts') || (!visible.length && !m.selected.size);
  updateBatch(m);
}

/** @param {any} m @param {string} incidentId */
async function repair(m, incidentId) {
  if (!canWrite(m) || !m.integrity || !m.integrity.fingerprint) return;
  setBusy(m, true, false);
  try {
    var preview = await requestJson(m, '/api/import-integrity/incidents/' + encodeURIComponent(incidentId) + '?expectedFingerprint=' + encodeURIComponent(m.integrity.fingerprint));
    var checks = (preview && preview.checks || []);
    if (!checks.length || checks.some(function (check) { return check.ok !== true; })) {
      showToast(t('page.dialog.repairPreconditions'), 'error'); setBusy(m, false, false); return;
    }
    var accepted = await confirmDialog({ title: t('page.dialog.repairTitle'), body: t('page.dialog.repairBody'), confirmLabel: t('page.dialog.repairConfirm'), danger: true });
    if (!active(m) || !accepted) { setBusy(m, false, false); return; }
    var repaired = await postJson(m, '/api/import-integrity/incidents/' + encodeURIComponent(incidentId) + '/repair', { expectedFingerprint: preview.fingerprint, confirm: true });
    if (!repaired || repaired.status !== 'completed') {
      showToast(t('page.dialog.repairFailed'), 'error'); setBusy(m, false, false); return;
    }
    showToast(t('page.dialog.repairDone'), 'ok'); await load(m);
  } catch (error) {
    if (active(m) && !(error && error.name === 'AbortError')) showToast(t('page.dialog.repairFailed'), 'error');
  } finally { if (active(m)) setBusy(m, false, false); }
}
/** @param {any} m @param {boolean} value @param {boolean} [shouldRender] */
function setBusy(m, value, shouldRender) {
  if (!active(m)) return;
  m.busy = value; m.root.setAttribute('aria-busy', value ? 'true' : 'false');
  m.root.querySelectorAll('[data-ir-write]').forEach(function (node) { /** @type {HTMLButtonElement} */ (node).disabled = value; });
  /** @type {HTMLButtonElement} */ (el(m, 'ir-analyze')).disabled = !canWrite(m);
  m.root.querySelectorAll('#ir-filters input, #ir-filters select').forEach(function (node) { /** @type {HTMLInputElement|HTMLSelectElement} */ (node).disabled = value; });
  if (shouldRender !== false) renderList(m);
}
/** Enquanto houver análise pendente ou rodando, consulta o status até ela
 * terminar e então recarrega a página; o teto evita um laço sem fim.
 * @param {any} m */
function watchJob(m) {
  clearTimeout(m.pollTimer);
  m.pollTimer = null;
  if (!M.formatStatus(m.statusPayload).jobActive) { m.pollStartedAt = null; return; }
  if (m.pollStartedAt === null) m.pollStartedAt = Date.now();
  if (Date.now() - m.pollStartedAt >= JOB_POLL_MAX_MS) return;
  m.pollTimer = setTimeout(function () { void pollJob(m); }, JOB_POLL_MS);
}
/** @param {any} m */
async function pollJob(m) {
  m.pollTimer = null;
  var generation = m.generation;
  try {
    var status = await requestJson(m, '/api/import-rules/status');
    if (!valid(m, generation) || !status) return;
    if (!M.formatStatus(status).jobActive && !m.busy && tabState(m).phase !== 'loading') {
      m.pollStartedAt = null;
      await load(m);
      return;
    }
  } catch (error) { if (!valid(m, generation) || error && error.name === 'AbortError') return; }
  watchJob(m);
}

/** @param {any} m */
function invalidateLoad(m) {
  m.generation++;
  clearTimeout(m.queryTimer); m.queryTimer = null;
  clearTimeout(m.pollTimer); m.pollTimer = null;
  for (var entry of m.sampleEntries.values()) if (entry.controller) entry.controller.abort();
  m.sampleEntries.clear();
  return m.generation;
}

/** @param {any} m @param {number} generation */
async function refreshStatus(m, generation) {
  try {
    var status = await requestJson(m, '/api/import-rules/status');
    if (status && valid(m, generation)) {
      m.statusPayload = status;
      renderSummary(m);
      watchJob(m);
    }
  } catch { /* O status auxiliar não altera o resultado da carga da aba. */ }
}

/** @param {any} m @param {any} data */
function publishTab(m, data) {
  tabState(m).data = data;
  m.proposalRows = data.rows || [];
  m.applications = data.applications || [];
  m.integrity = m.activeTab === 'integrity' ? data : null;
  m.skippedIds = data.skippedIds || [];
  if (m.activeTab !== 'proposals') return;
  m.statusPayload = data.status;
  prunePayeeNames(m, data.inventory);
  for (var [id, entry] of m.sampleCache) {
    var row = data.inventory.get(id);
    if (!row || row.version !== entry.version || row.semanticKey !== entry.semanticKey
        || !row.hasSamples || data.revision !== entry.revision) m.sampleCache.delete(id);
  }
}

/** @param {any} m @param {{retry?: boolean, background?: boolean}} [options] `background`
 * relê sem esconder a aba já desenhada: a busca e o nome em edição seguem à mão */
async function load(m, { retry = false, background = false } = {}) {
  var generation = invalidateLoad(m);
  if (m.activeTab === 'duplicates') {
    el(m, 'ir-content').hidden = false;
    m.duplicates ??= window.PayeeDuplicates.mount(el(m, 'ir-duplicates'));
    return m.duplicates.refresh();
  }
  var tab = m.activeTab;
  if (retry) el(m, 'ir-panel').focus();
  if (!background || tabState(m).phase !== 'ready') setTabPhase(m, 'loading');
  el(m, 'ir-content').hidden = false;
  watchJob(m);
  var status = tab === 'proposals' ? null : refreshStatus(m, generation);
  try {
    var data = await loadTab(m, tab, generation);
    if (!valid(m, generation) || !data) return;
    publishTab(m, data);
    setTabPhase(m, 'ready');
    renderSummary(m);
    keepViewState(el(m, 'ir-list'), function () { refilter(m); });
    watchJob(m);
  } catch {
    if (!valid(m, generation)) return;
    setTabPhase(m, 'error');
    if (retry && document.activeElement === el(m, 'ir-panel')) el(m, 'ir-tab-retry').focus();
    if (tab === 'proposals') status = refreshStatus(m, generation);
  }
  await status;
}

/** @param {any} m @param {'apply'|'reject'} action */
async function decide(m, action) {
  if (!canWrite(m) || !m.selected.size) return;
  var generation = m.generation;
  var chosen = m.proposalRows.filter(function (item) { return m.selected.has(item.id); });
  // Baixa confiança nunca é aprovada em lote: fica na fila para revisão e
  // rejeição individual, e a aplicação leva só média/alta.
  var excludedLow = action === 'apply' ? chosen.filter(function (item) { return item.confidence === 'low'; }) : [];
  if (action === 'apply') chosen = chosen.filter(function (item) { return item.confidence !== 'low'; });
  if (!chosen.length) {
    if (excludedLow.length) showToast(t('page.toast.lowOnly'), 'ok');
    return;
  }
  var ids = chosen.map(function (item) { return item.id; });
  var summary = M.selectionSummary(chosen);
  var payeeNames = Object.create(null);
  if (action === 'apply') {
    chosen.forEach(function (item) {
      var suggestion = item.presentation && item.presentation.suggestion;
      if (!suggestion || suggestion.existing) return;
      var edit = m.payeeNames.get(item.id);
      if (edit && edit.semanticKey === item.semanticKey) payeeNames[item.id] = edit.value;
    });
  }
  var hasPayee = chosen.some(function (item) { return item.kind === 'payee'; });
  if (action === 'apply') {
    var body = t('page.dialog.applyBody', { summary: summary.text }) + (hasPayee ? ' ' + t('page.dialog.payeeBody') : '');
    if (ids.length >= MAX_BATCH) body += ' ' + t('page.dialog.batchLimit', { limit: MAX_BATCH });
    if (excludedLow.length) body += ' ' + t('page.dialog.lowExcluded', { count: excludedLow.length });
    var accepted = await confirmDialog({ title: t('page.dialog.applyTitle'), body: body, confirmLabel: t('page.batch.apply') });
    if (!valid(m, generation) || !canWrite(m) || !accepted) return;
  } else if (m.activeTab === 'conflicts') {
    var dismissed = await confirmDialog({ title: t('page.dialog.dismissTitle'), body: t('page.dialog.dismissBody', { count: ids.length }), confirmLabel: t('page.batch.dismiss'), danger: true });
    if (!valid(m, generation) || !canWrite(m) || !dismissed) return;
  } else {
    var confirmed = await confirmDialog({ title: t('page.dialog.rejectTitle'), body: t('page.dialog.rejectBody', { count: ids.length }), confirmLabel: t('page.batch.reject'), danger: true });
    if (!valid(m, generation) || !canWrite(m) || !confirmed) return;
  }
  setBusy(m, true);
  try {
    var payload = { proposalIds: ids };
    if (action === 'apply' && hasPayee && Object.keys(payeeNames).length) payload.payeeNames = payeeNames;
    var result = await postJson(m, '/api/import-rules/' + action, payload);
    if (!active(m) || !result) return;
    showToast(action === 'apply' ? t('page.toast.applied') : t('page.toast.decided'), 'ok');
    ids.forEach(function (id) { m.payeeNames.delete(id); });
    m.selected.clear();
    await load(m);
    if (!active(m)) return;
    setBusy(m, false);
  } catch (error) {
    if (!active(m) || error && error.name === 'AbortError') return;
    setBusy(m, false);
    if (error && error.code === 'APPLICATION_CONFLICT') showToast(t('page.toast.applicationPending'), 'error');
    else showToast(t('page.toast.operationFailed'), 'error');
  }
}
/** @param {any} m @param {string} id */
async function rollback(m, id) {
  if (!canWrite(m)) return;
  var generation = m.generation;
  var application = m.applications.find(function (item) { return item.id === id; });
  if (!application || !application.rollbackable) return;
  var confirmed = await confirmDialog({ title: t('page.dialog.rollbackTitle'), body: t('page.dialog.rollbackBody'), confirmLabel: t('page.application.revert'), danger: true });
  if (!valid(m, generation) || !canWrite(m) || !confirmed) return;
  setBusy(m, true);
  try {
    var result = await postJson(m, '/api/import-rules/applications/' + encodeURIComponent(id) + '/rollback', { confirm: true });
    if (!active(m) || !result) return;
    showToast(t('page.toast.rollbackDone'), 'ok');
    await load(m);
    if (!active(m)) return;
    setBusy(m, false);
  } catch (error) {
    if (!active(m) || error && error.name === 'AbortError') return;
    setBusy(m, false); showToast(t('page.toast.rollbackFailed'), 'error');
  }
}

/** @param {any} m @param {string} next @param {boolean} focus */
function paintTabs(m, next, focus) {
  m.root.querySelectorAll('[data-ir-tab]').forEach(function (node) {
    var selected = node.getAttribute('data-ir-tab') === next;
    node.setAttribute('aria-selected', selected ? 'true' : 'false'); node.setAttribute('tabindex', selected ? '0' : '-1');
    if (selected && focus) /** @type {HTMLElement} */ (node).focus();
  });
  var duplicates = next === 'duplicates';
  el(m, 'ir-duplicates').hidden = !duplicates;
  el(m, 'ir-panel').hidden = duplicates;
  el(m, 'ir-summary').hidden = duplicates;
  el(m, 'ir-analyze').hidden = duplicates;
  if (duplicates) el(m, 'ir-filters').hidden = true;
  else el(m, 'ir-panel').setAttribute('aria-labelledby', 'ir-tab-' + next);
}

/** Aba inicial pelo deep link do sino (`#ir-tab-conflicts` / `#ir-tab-integrity`). */
function tabFromHash() {
  var match = /^(?:ir-tab-)?(proposals|conflicts|history|integrity|duplicates)$/.exec(String(window.location.hash || '').replace(/^#/, ''));
  return match ? match[1] : 'proposals';
}

/** @param {any} m @param {string} next @param {boolean} focus */
async function activateTab(m, next, focus) {
  if (!active(m) || m.busy || !Object.hasOwn(m.tabs, next)) return;
  var sameTab = next === m.activeTab;
  if (sameTab && tabState(m).phase !== 'error') return;
  if (!sameTab) {
    if (tabState(m).phase === 'loading') tabState(m).phase = tabState(m).data ? 'ready' : 'idle';
    m.selected.clear();
    m.duplicates?.teardown();
    m.duplicates = null;
  }
  m.activeTab = next;
  paintTabs(m, next, focus);
  try { window.history.replaceState(null, '', '#ir-tab-' + next); } catch { /* about:blank nos testes */ }
  await load(m);
}

/** @param {any} m */
function showPayees(m) {
  if (!canWrite(m) || m.activeTab !== 'proposals') return;
  var kind = /** @type {HTMLSelectElement} */ (el(m, 'ir-kind'));
  kind.value = 'payee';
  // O atalho promete as sugestões de favorecidos vazios, inclusive as de baixa
  // confiança: filtros anteriores não podem esvaziar justamente o que ele abre.
  var confidence = /** @type {HTMLSelectElement} */ (el(m, 'ir-confidence'));
  confidence.value = 'all';
  /** @type {HTMLInputElement} */ (el(m, 'ir-query')).value = '';
  ['ir-account', 'ir-category', 'ir-payee'].forEach(function (id) {
    /** @type {HTMLSelectElement} */ (el(m, id)).value = 'all';
  });
  setFiltersOpen(m, true);
  refilter(m);
  var first = m.root.querySelector('.ir-proposal input[data-proposal-id]');
  if (first) /** @type {HTMLElement} */ (first).focus();
}

/** @param {any} m */
function activateAnalytics(m) {
  if (!canWrite(m) || m.activeTab !== 'proposals') return;
  var confidence = /** @type {HTMLSelectElement} */ (el(m, 'ir-confidence'));
  confidence.value = 'analytics';
  setFiltersOpen(m, true);
  refilter(m);
  confidence.focus();
}

/** @param {any} m */
function refilter(m) {
  renderList(m);
  reconcileSamples(m);
}

/** @param {any} m */
function bind(m) {
  var options = { signal: m.controller.signal };
  // Guarda cada tecla digitada no nome do favorecido, inclusive quando o campo
  // fica vazio de propósito para o servidor recusar a validação.
  m.root.addEventListener('input', function (event) {
    if (!active(m)) return;
    var target = /** @type {HTMLInputElement} */ (event.target);
    if (!target || typeof target.matches !== 'function' || !target.matches('[data-payee-name]')) return;
    var id = target.getAttribute('data-payee-name');
    var item = m.tabs.proposals.data?.inventory.get(id);
    if (canWrite(m) && m.activeTab === 'proposals' && item) {
      m.payeeNames.set(id, { semanticKey: item.semanticKey, value: target.value });
    }
  }, options);
  m.root.addEventListener('change', function (event) {
    if (!canWrite(m)) return;
    var target = /** @type {HTMLInputElement|HTMLSelectElement} */ (event.target);
    if (target.matches('[data-proposal-id]')) {
      var box = /** @type {HTMLInputElement} */ (target);
      var id = box.getAttribute('data-proposal-id');
      if (!box.checked) { m.selected.delete(id); updateBatch(m); return; }
      // O lote inteiro é recusado pelo servidor acima de 100: barra aqui, com o
      // motivo à vista, em vez de deixar a confirmação falhar sem explicação.
      if (m.selected.size >= MAX_BATCH && id && !m.selected.has(id)) {
        box.checked = false;
        showToast(t('page.toast.selectionLimit', { limit: MAX_BATCH }), 'error');
        return;
      }
      if (id) m.selected.add(id); updateBatch(m); return;
    }
    if (target.matches('#ir-kind, #ir-confidence, #ir-account, #ir-category, #ir-payee')) refilter(m);
  }, options);
  el(m, 'ir-query').addEventListener('input', function () {
    clearTimeout(m.queryTimer);
    var generation = m.generation;
    var tab = m.activeTab;
    m.queryTimer = setTimeout(function () {
      if (!valid(m, generation) || m.activeTab !== tab || tabState(m).phase !== 'ready') return;
      m.queryTimer = null;
      refilter(m);
    }, QUERY_DEBOUNCE_MS);
  }, options);
  el(m, 'ir-ftoggle').addEventListener('click', function () {
    setFiltersOpen(m, !el(m, 'ir-filters').classList.contains('open'));
  }, options);
  el(m, 'ir-tabs').addEventListener('keydown', function (event) {
    if (!active(m)) return;
    var tabs = Array.from(m.root.querySelectorAll('#ir-tabs [data-ir-tab]'));
    var index = tabs.indexOf(/** @type {Element} */ (event.target)); if (index < 0) return;
    var next = index;
    if (event.key === 'ArrowRight') next = (index + 1) % tabs.length;
    else if (event.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = tabs.length - 1;
    else if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); void activateTab(m, /** @type {HTMLElement} */ (tabs[index]).getAttribute('data-ir-tab'), true); return; }
    else return;
    event.preventDefault(); tabs.forEach(function (tab, i) { tab.setAttribute('tabindex', i === next ? '0' : '-1'); }); /** @type {HTMLElement} */ (tabs[next]).focus();
  }, options);
  m.root.addEventListener('click', async function (event) {
    if (!active(m)) return;
    var target = /** @type {HTMLElement} */ (event.target);
    if (handleSampleClick(m, target, event)) return;
    if (target.closest('#ir-show-analytics')) { activateAnalytics(m); return; }
    if (target.closest('#ir-show-payees')) { showPayees(m); return; }
    if (target.closest('#ir-tab-retry')) { if (!m.busy && tabState(m).phase === 'error') await load(m, { retry: true }); return; }
    var repairButton = target.closest('[data-ir-repair]');
    if (repairButton) { await repair(m, repairButton.getAttribute('data-ir-repair')); return; }
    var tab = target.closest('[data-ir-tab]');
    if (tab) { await activateTab(m, tab.getAttribute('data-ir-tab'), false); if (!active(m)) return; return; }
    var roll = target.closest('[data-ir-rollback]');
    if (roll) { await rollback(m, roll.getAttribute('data-ir-rollback')); if (!active(m)) return; return; }
    if (target.closest('#ir-apply')) { await decide(m, 'apply'); if (!active(m)) return; }
    else if (target.closest('#ir-reject')) { await decide(m, 'reject'); if (!active(m)) return; }
    else if (target.closest('#ir-analyze') && canWrite(m)) {
      setBusy(m, true);
      try {
        var result = await postJson(m, '/api/import-rules/analyze', {});
        if (!active(m) || !result) return;
        showToast(t('page.toast.analyzeQueued'), 'ok');
        await load(m); if (!active(m)) return; setBusy(m, false);
      } catch (error) { if (!active(m) || error && error.name === 'AbortError') return; setBusy(m, false); showToast(t('page.toast.analyzeFailed'), 'error'); }
    }
  }, options);
}

/** @param {HTMLElement} container */
function init(container) {
  teardown();
  var initialTab = tabFromHash();
  var m = {
    root: container, duplicates: null, controller: new AbortController(), generation: 0, statusPayload: null,
    proposalRows: [], applications: [], integrity: null, skippedIds: [], facetsFor: null,
    selected: new Set(), payeeNames: new Map(), activeTab: initialTab, busy: false,
    tabs: { proposals: { phase: 'idle', data: null }, conflicts: { phase: 'idle', data: null },
      history: { phase: 'idle', data: null }, integrity: { phase: 'idle', data: null },
      duplicates: { phase: 'idle', data: null } },
    sampleEntries: new Map(), sampleCache: new Map(), expandedSamples: new Map(),
    pollTimer: null, pollStartedAt: null, queryTimer: null,
  };
  m.root.setAttribute('aria-busy', 'false');
  currentMount = m; bind(m);
  paintTabs(m, initialTab, false);
  initPullToRefresh(container.querySelector('#db-scroll'), function () { if (!m.busy) return load(m, { background: true }); });
  return load(m);
}
function teardown() {
  var m = currentMount; if (!m) return;
  m.duplicates?.teardown();
  invalidateLoad(m); m.controller.abort(); currentMount = null;
}
window.Pages.automacao = { init: init, teardown: teardown };
})();
