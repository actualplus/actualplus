(function (root, factory) {
  'use strict';
  var isNode = typeof module === 'object' && module.exports;
  var context = isNode ? require('../lib/i18n.js').createLocaleContext('pt-BR') : /** @type {any} */ (root).Locale;
  var baseFmt = isNode ? require('../lib/format-shared.js') : /** @type {any} */ (root).Fmt;
  var api = factory(baseFmt, context);
  if (isNode) module.exports = api;
  if (root) /** @type {any} */ (root).ImportRulesModel = api;
})(typeof window !== 'undefined' ? window : null, function factory(baseFmt, context) {
  'use strict';
  var TextFold = typeof module === 'object' && module.exports ? require('../lib/text.js') : /** @type {any} */ (globalThis).TextFold;
  var Fmt = context.fmt || baseFmt;
  var t = function (key, params) { return context.t('automacao:' + key, params || {}); };

  /** @param {unknown} value */
  function text(value) {
    return value === null || value === undefined ? '' : String(value);
  }

  /** @param {unknown} value */
  function quote(value) {
    return '“' + text(value) + '”';
  }

  /** @param {any} condition */
  function describeCondition(condition) {
    var field = text(condition && condition.field);
    var op = text(condition && condition.op);
    var value = condition && condition.label;
    if (field === 'account' && op === 'onBudget') return t('condition.accountOnBudget');
    if (field === 'category' && op === 'is' && value === 'Sem categoria') return t('condition.categoryEmpty');
    if (field === 'payee' && op === 'is' && condition && condition.value === null) return t('condition.payeeEmpty');
    var labels = { notes: t('fields.notes'), imported_payee: t('fields.imported_payee'),
      payee: t('fields.payee'), category: t('fields.category'), account: t('fields.account') };
    var label = labels[field] || field || t('fields.fallback');
    // Regra guardada na adoção não carrega o texto do banco, só o campo.
    if (value === undefined && !(condition && condition.labels)) return t('condition.bankText', { field: label });
    // Alternativas de uma regra só: "corresponde a" com textos literais.
    if (op === 'matches' && Array.isArray(condition && condition.labels)) {
      return t('condition.matchesAny', { field: label,
        values: condition.labels.map(quote).join(t('condition.or')) });
    }
    if (op === 'matches') return t('condition.matches', { field: label, value: quote(value) });
    if (op === 'contains') return t('condition.contains', { field: label, value: quote(value) });
    if (op === 'oneOf' && Array.isArray(condition && condition.labels)) {
      return t('condition.oneOf', { field: label, values: condition.labels.map(quote).join(', ') });
    }
    if (op === 'is') return t('condition.is', { field: label, value: quote(value) });
    return label + ' ' + (op || t('condition.defaultOp')) + (value === undefined ? '' : ' ' + quote(value));
  }

  /** @param {any} action */
  function describeAction(action) {
    var field = text(action && action.field);
    var value = action && action.label;
    if (field === 'payee') return t('action.setPayee', { value: quote(value) });
    if (field === 'category') return t('action.setCategory', { value: quote(value) });
    return t('action.setField', { field: field || t('fields.fallback'), value: quote(value) });
  }

  /** @param {any} proposal */
  function presentationOf(proposal) {
    return proposal && proposal.presentation || null;
  }

  /** @param {any[]} conditions @param {any[]} actions */
  function ruleSentence(conditions, actions) {
    // Começa pelo sinal bancário que o humano reconhece; o guard "no orçamento"
    // continua explícito, mas não esconde o predicado principal no início.
    var described = (conditions || []).slice().sort(function (a, b) {
      return Number(a && a.field === 'account') - Number(b && b.field === 'account');
    }).map(describeCondition);
    var done = (actions || []).map(describeAction);
    if (!described.length && !done.length) return t('rule.empty');
    var prefix = described.length ? t('rule.when', { conditions: described.join(t('join')) }) : t('rule.always');
    return prefix + (done.length ? ', ' + done.join(t('join')) : '') + '.';
  }

  /** @param {any} proposal */
  function driftOf(proposal) {
    var presentation = presentationOf(proposal);
    return presentation && presentation.drift || null;
  }

  /** @param {any} proposal */
  function consolidationOf(proposal) {
    var presentation = presentationOf(proposal);
    return presentation && presentation.consolidation || null;
  }

  /** @param {any} rule */
  function destinationOf(rule) {
    var action = rule && (rule.actions || [])[0];
    return action && action.label ? quote(action.label) : t('destination.same');
  }

  /** @param {any} proposal */
  function describeRule(proposal) {
    var consolidation = consolidationOf(proposal);
    if (consolidation) return t('rule.oneFor', { destination: destinationOf(consolidation.after || consolidation.before) });
    var drift = driftOf(proposal);
    if (drift) {
      var kind = drift.managedKind === 'pre' ? t('kinds.driftPre') : t('kinds.driftRegular');
      if (drift.structuralState === 'missing') return t('rule.driftMissing', { kind: kind });
      if (drift.structuralState === 'invalid') return t('rule.driftInvalid', { kind: kind });
      return t('rule.driftEdited', { kind: kind });
    }
    var presentation = presentationOf(proposal);
    if (!presentation) return proposal && proposal.kind === 'pre'
      ? t('rule.changePayee')
      : t('rule.fillCategory');
    return ruleSentence(presentation.conditions, presentation.actions);
  }

  /** @param {any} rule */
  function sentenceOf(rule) {
    return ruleSentence(rule.conditions, rule.actions);
  }

  /** Juntar regras: a que fica, as que saem e o que a aplicação faz no Actual.
   * @param {any} consolidation @returns {{label: string, text: string}[]} */
  function consolidationLines(consolidation) {
    var lines = [{ label: t('labels.keep'), text: sentenceOf(consolidation.after || consolidation.before) }];
    (consolidation.removed || []).forEach(function (rule) {
      lines.push({ label: t('labels.remove'), text: sentenceOf(rule) + (rule.reason === 'covered' ? ' ' + t('rule.covered') : '') });
    });
    lines.push({ label: t('labels.whenApplied'), text: (consolidation.after
      ? t('rule.applyMerge')
      : t('rule.applyDelete')) + ' ' + t('rule.revertHistory') });
    return lines;
  }

  /** As linhas que explicam o cartão além da regra: aviso de regra vigiada,
   * juntar regras, ou a regra existente que a proposta completa.
   * @param {any} proposal @returns {{label: string, text: string}[]} */
  function detailLines(proposal) {
    var consolidation = consolidationOf(proposal);
    if (consolidation) return consolidationLines(consolidation);
    var presentation = presentationOf(proposal);
    var suggestion = presentation && presentation.suggestion;
    if (suggestion) {
      var lines = [
        { label: t('suggestion.name'), text: quote(suggestion.payeeName) },
        { label: t('suggestion.destinationLabel'), text: t(suggestion.existing ? 'suggestion.existing' : 'suggestion.new') },
        { label: t('suggestion.impactLabel'), text: t('suggestion.impact', { count: normalizedCount(suggestion.count) }) },
        { label: t('suggestion.scopeLabel'), text: t('suggestion.scope') },
      ];
      if (suggestion.description) lines.splice(1, 0, { label: t('suggestion.reasonLabel'), text: quote(suggestion.description) });
      return lines;
    }
    var joins = presentation && presentation.extends;
    if (joins) {
      return [
        { label: t('labels.joins'), text: sentenceOf(joins.before) },
        { label: t('labels.remains'), text: sentenceOf(joins.after) },
      ];
    }
    return driftLines(proposal);
  }

  /** Aviso ou manutenção de regra: métricas de evidência não se aplicam.
   * @param {any} proposal */
  function isRuleMaintenance(proposal) {
    return Boolean(driftOf(proposal) || consolidationOf(proposal));
  }

  /** O que a regra vigiada era, o que é agora e o que fazer com o aviso.
   * @param {any} proposal @returns {{label: string, text: string}[]} */
  function driftLines(proposal) {
    var drift = driftOf(proposal);
    if (!drift) return [];
    var lines = [];
    lines.push({ label: t('labels.was'), text: drift.before
      ? ruleSentence(drift.before.conditions, drift.before.actions)
      : t('rule.driftUnknown') });
    if (drift.current) {
      lines.push({ label: t('labels.now'), text: ruleSentence(drift.current.conditions, drift.current.actions) });
    }
    lines.push({ label: t('labels.whatToDo'), text: drift.structuralState === 'missing'
      ? t('rule.driftMissingAction')
      : t('rule.driftEditAction') });
    return lines;
  }

  /** @param {any} proposal */
  function searchableText(proposal) {
    var conflicts = proposal && proposal.conflicts || [];
    var facets = proposalFacets(proposal);
    var joined = [proposal && proposal.id, proposal && proposal.kind, proposal && proposal.confidence,
      proposal && proposal.searchText, describeRule(proposal),
      conflicts.map(function (item) { return [item.code, item.entityId].join(' '); }).join(' '),
      detailLines(proposal).map(function (line) { return line.text; }).join(' '),
      facets.accounts.join(' '), facets.categories.join(' '), facets.payees.join(' '),
    ].filter(Boolean).join(' ');
    return TextFold.foldKeepSpaces(joined);
  }

  /** @param {any} proposal */
  function proposalFacets(proposal) {
    var facets = proposal && proposal.presentation && proposal.presentation.facets || {};
    function values(key) { return Array.isArray(facets[key]) ? facets[key].map(text).filter(Boolean) : []; }
    return {
      accounts: values('accounts'), categories: values('categories'), payees: values('payees'),
    };
  }

  /** @param {any[]} proposals */
  function collectFacets(proposals) {
    var all = { accounts: new Set(), categories: new Set(), payees: new Set() };
    for (var proposal of proposals || []) {
      var facets = proposalFacets(proposal);
      for (var key of Object.keys(all)) for (var value of facets[key]) all[key].add(value);
    }
    function sorted(set) { return Array.from(set).sort(function (a, b) { return a.localeCompare(b, 'pt-BR'); }); }
    return { accounts: sorted(all.accounts), categories: sorted(all.categories), payees: sorted(all.payees) };
  }

  /**
   * Quantos filtros do painel recolhível saíram do repouso (`all`). A busca não
   * conta: ela fica sempre à vista, fora do painel. Alimenta o selo do botão
   * "Filtros" no telefone (D6 da revisão visual de 26/09/2026).
   * @param {{kind?:string, confidence?:string, account?:string, category?:string, payee?:string, query?:string}} filters
   */
  function activeFilterCount(filters) {
    var count = 0;
    for (var key of ['kind', 'confidence', 'account', 'category', 'payee']) {
      var value = filters && filters[key];
      if (value && value !== 'all') count += 1;
    }
    return count;
  }

  /** @param {any[]} proposals @param {{kind?:string, confidence?:string, query?:string, includeLow?:boolean,account?:string,category?:string,payee?:string}} filters */
  function filterProposals(proposals, filters) {
    filters = filters || {};
    var query = TextFold.foldKeepSpaces(text(filters.query).trim());
    return (proposals || []).filter(function (proposal) {
      if (filters.kind && filters.kind !== 'all' && proposal.kind !== filters.kind) return false;
      if (filters.confidence === 'analytics') {
        if (proposal.confidence !== 'low') return false;
      } else if (filters.confidence && filters.confidence !== 'all') {
        if (proposal.confidence !== filters.confidence) return false;
      } else if (proposal.confidence === 'low' && !filters.includeLow) {
        return false;
      }
      var facets = proposalFacets(proposal);
      if (filters.account && filters.account !== 'all' && !facets.accounts.includes(filters.account)) return false;
      if (filters.category && filters.category !== 'all' && !facets.categories.includes(filters.category)) return false;
      if (filters.payee && filters.payee !== 'all' && !facets.payees.includes(filters.payee)) return false;
      return !query || searchableText(proposal).includes(query);
    });
  }

  var KIND_LABELS = { pre: t('kinds.pre'), regular: t('kinds.regular'), payee: t('kinds.payee') };

  /** @param {unknown} kind */
  function kindLabel(kind) {
    return KIND_LABELS[text(kind)] || t('kinds.fallback');
  }

  var CONFLICT_TEXT = {
    overlap: t('conflict.overlap'),
    schedule: t('conflict.schedule'),
    off_budget: t('conflict.off_budget'),
    managed_rule: t('conflict.managed_rule'),
    target_missing: t('conflict.target_missing'),
    extends: t('conflict.extends'),
    invalid_rule: t('conflict.invalid_rule'),
    drift: t('conflict.drift'),
  };

  /** Frase de um conflito, com o nome do agendamento quando o servidor o resolveu.
   * @param {any} conflict @param {Record<string, string>} [labels] */
  function conflictText(conflict, labels) {
    var base = CONFLICT_TEXT[text(conflict && conflict.code)] || t('conflict.fallback');
    var name = conflict && conflict.entityId && labels && labels[conflict.entityId];
    var result = name ? base + ' (' + quote(name) + ')' : base;
    var category = conflict && conflict.code === 'schedule' && labels && labels[conflict.relatedEntityId];
    return category ? result + t('conflict.scheduleCategory', { category: quote(category) }) : result;
  }

  /** Motivo da amostra, a partir dos rótulos do snapshot, sem inferir pelo valor.
   * @param {any} proposal @param {any} sample @param {'positive'|'contradictory'} role */
  function evidenceExplanation(proposal, sample, role) {
    if (proposal.kind === 'payee') return t('evidence.payeeSuggestion');
    var field = proposal.kind === 'pre' ? 'payee' : 'category';
    var label = field === 'payee' ? t('evidence.labelPayee') : t('evidence.labelCategory');
    var current = text(sample[field]).trim();
    if (!current) return t('evidence.unavailable', { label: label });
    var action = (proposal.presentation && proposal.presentation.actions || []).find(function (item) { return item.field === field; });
    var target = text(action && action.label).trim();
    return t('evidence.current', { label: label, current: quote(current) }) + ' '
      + t(role === 'positive' ? 'evidence.positive' : 'evidence.negative')
      + (target ? t('evidence.target', { target: quote(target) }) : '') + '.';
  }

  /** @param {number} pre @param {number} regular @param {string} empty @param {number} [payee] */
  function rulesPhrase(pre, regular, empty, payee) {
    var parts = [];
    if (regular) parts.push(t('rules.regular', { count: regular }));
    if (pre) parts.push(t('rules.pre', { count: pre }));
    if (payee) parts.push(t('rules.payee', { count: payee }));
    return parts.length ? parts.join(t('rules.join')) : empty;
  }

  /** O que uma aplicação criou, editou e apagou, pelas contagens do servidor.
   * @param {any} application */
  function applicationChanges(application) {
    var counts = application && application.ruleCounts || {};
    var pre = normalizedCount(counts.pre);
    var regular = normalizedCount(counts.regular);
    var updated = normalizedCount(counts.updated);
    var removed = normalizedCount(counts.removed);
    var payees = normalizedCount(counts.payeesCreated);
    var filled = normalizedCount(counts.transactionsFilled);
    var parts = [];
    if (pre + regular) parts.push(rulesPhrase(pre, regular, '') + ' ' + t('changes.created', { count: pre + regular }));
    if (updated) parts.push(t('changes.updated', { count: updated }));
    if (removed) parts.push(t('changes.removed', { count: removed }));
    if (payees) parts.push(t('changes.payees', { count: payees }));
    if (filled) parts.push(t('changes.transactions', { count: filled }));
    return parts.length ? parts.join(' · ') : t('changes.none');
  }

  /** @param {any[]} proposals */
  function selectionSummary(proposals) {
    var pre = 0;
    var regular = 0;
    var payee = 0;
    for (var proposal of proposals || []) {
      if (proposal.kind === 'pre') pre++;
      if (proposal.kind === 'regular') regular++;
      if (proposal.kind === 'payee') payee++;
    }
    return { total: pre + regular + payee, pre: pre, regular: regular, payee: payee,
      text: rulesPhrase(pre, regular, t('rules.none'), payee) };
  }

  /** @param {any} status */
  function formatStatus(status) {
    status = status || {};
    var run = status.lastSuccessfulRun || status.lastRun || null;
    var duration = '—';
    if (run && run.startedAt && run.completedAt) {
      var elapsed = Math.max(0, new Date(run.completedAt).getTime() - new Date(run.startedAt).getTime());
      duration = (elapsed / 1000).toLocaleString(context.formatLocale, { minimumFractionDigits: elapsed % 1000 ? 1 : 0, maximumFractionDigits: 1 }) + ' s';
    }
    var job = status.job || null;
    var jobLabels = { pending: t('status.pending'), running: t('status.running'), completed: t('status.completed'), failed: t('status.failed') };
    return {
      transactions: run && Number.isFinite(Number(run.transactionCount)) ? Number(run.transactionCount) : 0,
      duration: duration,
      completedAt: run && run.completedAt || null,
      jobLabel: job && job.error && job.error.message || job && jobLabels[job.status] || t('status.none'),
      jobActive: !!(job && (job.status === 'pending' || job.status === 'running')),
      newCount: Number(status.proposalCounts && status.proposalCounts.new || 0),
      conflictCount: Number(status.proposalCounts && status.proposalCounts.conflict || 0),
    };
  }

  /** @param {any} status @param {number} reviewCount */
  function queueBreakdown(status, reviewCount) {
    var confidenceCounts = status && status.proposalCountsByConfidence && status.proposalCountsByConfidence.new;
    if (confidenceCounts && typeof confidenceCounts === 'object') {
      var highCount = normalizedCount(confidenceCounts.high);
      var mediumCount = normalizedCount(confidenceCounts.medium);
      var lowCount = normalizedCount(confidenceCounts.low);
      return {
        newCount: highCount + mediumCount + lowCount,
        reviewCount: highCount + mediumCount,
        analyticsCount: lowCount,
      };
    }
    var rawNewCount = Number(status && status.proposalCounts && status.proposalCounts.new || 0);
    var newCount = normalizedCount(rawNewCount);
    var rawReviewCount = Number(reviewCount || 0);
    var normalizedReviewCount = normalizedCount(rawReviewCount);
    var safeReviewCount = Math.min(newCount, normalizedReviewCount);
    return {
      newCount: newCount,
      reviewCount: safeReviewCount,
      analyticsCount: newCount - safeReviewCount,
    };
  }

  /**
   * Real status counts for the empty queue: what was applied, what went
   * obsolete, what was rejected, what conflicts remain and what is new by
   * confidence. No number here is a promise that obsolete means covered.
   * @param {any} status
   */
  function proposalBreakdown(status) {
    var counts = status && status.proposalCounts || {};
    var byConfidence = status && status.proposalCountsByConfidence
      && status.proposalCountsByConfidence.new || {};
    var applied = normalizedCount(counts.applied);
    var obsolete = normalizedCount(counts.obsolete);
    var rejected = normalizedCount(counts.rejected);
    var conflict = normalizedCount(counts.conflict);
    var high = normalizedCount(byConfidence.high);
    var medium = normalizedCount(byConfidence.medium);
    var low = normalizedCount(byConfidence.low);
    return {
      applied: applied, obsolete: obsolete, rejected: rejected, conflict: conflict,
      newHigh: high, newMedium: medium, newLow: low,
      total: applied + obsolete + rejected + conflict + high + medium + low,
    };
  }

  // Categoria que a IA gravou sozinha também vota; o cartão diz quantas
  // positivas são dela, e só quando há alguma.
  /** @param {any} metrics */
  function aiPositivesNote(metrics) {
    var count = normalizedCount(metrics && metrics.aiPositiveCount);
    return count > 0 ? t('summary.aiCount', { count: count }) : '';
  }

  /** @param {unknown} value */
  function normalizedCount(value) {
    var number = Number(value || 0);
    return Number.isFinite(number) ? Math.max(0, Math.floor(number)) : 0;
  }

  /**
   * Achado de cartão no painel Integridade (abertura de fatura, cópia de
   * pagamento): dia, valor, o nome que o servidor dá (`label`) e a descrição — o
   * que basta para achar a linha no Actual. `null` para os outros tipos.
   * @param {any} anomaly
   */
  function cardArtifactLine(anomaly) {
    if (!anomaly || !anomaly.label) return null;
    var d = text(anomaly.localDate);
    var day = Fmt.fmtDayMonth(d.slice(0, 4) + '-' + d.slice(4, 6) + '-' + d.slice(6, 8));
    var described = anomaly.description ? ' (' + quote(anomaly.description) + ')' : '';
    return day + ' · ' + Fmt.fmtSigned(anomaly.localAmount) + ' — ' + text(anomaly.label) + described;
  }

  /**
   * O que fazer com os achados de cartão: apagar no Actual e, se a conta ainda
   * reimporta apagadas, desligar isso antes. Vazio sem achado de cartão.
   * @param {any[]} anomalies
   * @returns {string[]}
   */
  function cardArtifactNotes(anomalies) {
    var card = (anomalies || []).filter(function (a) { return a && a.label; });
    if (!card.length) return [];
    var notes = [t('integrity.deleteLines')];
    var reimporting = [];
    card.forEach(function (a) {
      var name = text(a.accountName || a.accountId);
      if (a.reimportDeleted && reimporting.indexOf(name) < 0) reimporting.push(name);
    });
    if (reimporting.length) {
      notes.push(t('integrity.disableReimport', { accounts: reimporting.join(', ') }));
    }
    return notes;
  }

  return {
    cardArtifactLine: cardArtifactLine,
    cardArtifactNotes: cardArtifactNotes,
    describeRule: describeRule,
    detailLines: detailLines,
    isRuleMaintenance: isRuleMaintenance,
    filterProposals: filterProposals,
    activeFilterCount: activeFilterCount,
    collectFacets: collectFacets,
    selectionSummary: selectionSummary,
    kindLabel: kindLabel,
    conflictText: conflictText,
    evidenceExplanation: evidenceExplanation,
    applicationChanges: applicationChanges,
    formatStatus: formatStatus,
    queueBreakdown: queueBreakdown,
    proposalBreakdown: proposalBreakdown,
    aiPositivesNote: aiPositivesNote,
    createForLocale: function (localeContext) {
      return factory(localeContext.fmt || baseFmt.createForLocale(localeContext), localeContext);
    },
  };
});
