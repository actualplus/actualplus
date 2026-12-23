// @ts-check
(function (factory) {
  const node = typeof module === 'object' && module.exports;
  const context = node ? require('../lib/i18n.js').createLocaleContext('pt-BR') : globalThis.Locale;
  const TransacoesModel = node ? require('./transacoes-model.js') : /** @type {any} */ (globalThis).TransacoesModel;
  const api = factory(context, TransacoesModel);
  if (node) module.exports = api;
  else /** @type {any} */ (globalThis).PergunteModel = api;
}(function forContext(context, TransacoesModel) {
  'use strict';
  const t = (key, values = {}) => context.t('pergunte:' + key, values);
  const tSafe = (key, values = {}) => context.tSafe('pergunte:' + key, values);
  /** Chave sem tradução vira o próprio nome legível, em vez de derrubar o painel. */
  const textOrKey = (fullKey, fallback) => {
    const text = tSafe(fullKey);
    return text === 'pergunte:' + fullKey ? fallback : text;
  };
  const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  const money = value => context.fmt.fmtSigned(value);
  const date = value => /^\d{4}-\d{2}-\d{2}$/.test(value || '') ? context.fmt.fmtDayMonth(value) : '—';
  const monthName = value => context.fmt.monthLabel(value, 'short');
  /** Rótulos de mês (YYYY-MM) viram "Nov/26"; outros rótulos ficam como vieram. */
  const rowLabel = label => (/^\d{4}-\d{2}$/.test(label || '') ? monthName(label) : label || t('uncategorized'));
  const p = text => `<p>${escape(text)}</p>`;

  function rowsHtml(rows) {
    return `<table class="pergunte-table"><tbody>${(rows || []).map(row =>
      `<tr><th scope="row">${escape(rowLabel(row.label))}</th><td>${escape(money(row.amount))}</td></tr>`,
    ).join('')}</tbody></table>`;
  }

  /** Variação com rótulo ("acima"/"abaixo"), para não depender só do sinal. */
  function changeText(amount) {
    if (!amount) return t('same');
    return t(amount > 0 ? 'above' : 'below', { amount: money(Math.abs(amount)) });
  }

  function compareHtml(data) {
    const head = p(t('comparison', { from: date(data.from), to: date(data.to), previousFrom: date(data.previousFrom), previousTo: date(data.previousTo) }));
    if (!data.rows?.length) return head + p(t('noComparison'));
    const cells = row => `<td>${escape(money(row.current ?? 0))}</td><td>${escape(money(row.previous ?? 0))}</td><td>${escape(changeText(row.amount))}</td>`;
    return head + `<table class="pergunte-table pergunte-compare"><thead><tr><th scope="col"></th><th scope="col">${escape(t('compareCurrent'))}</th>`
      + `<th scope="col">${escape(t('comparePrevious'))}</th><th scope="col">${escape(t('compareChange'))}</th></tr></thead><tbody>`
      + data.rows.map(row => `<tr><th scope="row">${escape(rowLabel(row.label))}</th>${cells(row)}</tr>`).join('') + '</tbody></table>';
  }

  function sourceHtml(source) {
    if (!source) return '';
    const href = String(source.href || '');
    const pages = ['/plano', '/forecast', '/holerite', '/agendamentos', '/contas', '/automacao', '/insights', '/dashboard', '/transacoes'];
    const safe = /^\/transacoes\?de=\d{4}-\d{2}-\d{2}&ate=\d{4}-\d{2}-\d{2}$/.test(href) || pages.includes(href);
    const key = source.labelKey || (source.type === 'recurring' ? 'insightsSource' : source.type === 'allowance' ? 'dashboardSource' : 'source');
    return `<div class="pergunte-source">${source.type === 'transactions' ? p(source.category ? t('category', { name: source.category }) : t('allCategories')) : ''}
      ${safe ? `<a data-source href="${escape(href)}">${escape(t(key))}</a>` : ''}</div>`;
  }

  const optionButton = (label, question) => `<button type="button" data-option data-question="${escape(question)}">${escape(label)}</button>`;

  function transactionsHtml(data) {
    if (!data.rows?.length) return p(t('noTransactions'));
    const items = data.rows.map(row => `<li><div class="pergunte-txn-main"><span>${escape(row.payee || t('noDescription'))}</span>`
      + `<span class="pergunte-txn-amt">${escape(money(row.amount))}</span></div>`
      + `<div class="pergunte-txn-sub">${escape([date(row.date), row.category, row.account].filter(Boolean).join(' · '))}</div>`
      + (row.notes ? `<div class="pergunte-txn-notes">${escape(row.notes)}</div>` : '') + '</li>').join('');
    return p(t('transactions', { count: data.count, shown: data.shown, amount: money(data.total) }))
      + p(t('range', { from: date(data.from), to: date(data.to) })) + `<ul class="pergunte-txns">${items}</ul>`
      + (data.count > data.shown ? p(t('truncated', { count: data.count })) : '');
  }

  function expensesHtml(data) {
    const flow = data.plan?.flow;
    const group = data.groupBy && data.groupBy !== 'month' ? p(t('group.' + data.groupBy)) : '';
    return p(t(flow === 'receita' ? 'income' : flow === 'ambos' ? 'both' : 'expenses', { amount: money(data.total), count: data.count }))
      + p(t('range', { from: date(data.from), to: date(data.to) })) + group + rowsHtml(data.rows)
      + `<p class="pergunte-total">${escape(t('total'))}<strong>${escape(money(data.total))}</strong></p>`;
  }

  const PARTIAL_REASONS = ['undatedCards', 'essentials', 'margin'];

  function partialText(reasons) {
    const items = (reasons || []).filter(reason => PARTIAL_REASONS.includes(reason)).map(reason => t('partialItems.' + reason));
    return items.length ? t('partialWith', { items: items.join(', ') }) : t('partial');
  }

  /** Célula do bloco genérico: valor com a cor de lançamento (ou contagem neutra), na moeda da célula/linha. */
  function genericCell(cell, currency = 'BRL') {
    if (!cell) return '<td>—</td>';
    if (Number.isFinite(cell.percent)) return `<td>${escape(context.fmt.fmtPercent(cell.percent))}</td>`;
    if (Number.isFinite(cell.count)) return `<td>${escape(String(cell.count))}</td>`;
    if (!Number.isFinite(cell.amount)) return '<td>—</td>';
    const cls = TransacoesModel.flowValueClass(cell.amount, { transfer: cell.transfer === true });
    const text = (cell.currency || currency) === 'USD' ? context.fmt.fmtSignedUSD(cell.amount) : money(cell.amount);
    return `<td${cls ? ` class="${cls}"` : ''}>${escape(text)}</td>`;
  }

  /** Linha do bloco genérico: rótulo do dado (ou chave traduzida), detalhe e valores. */
  const DETAIL_KEYS = new Set(['semCategoria', 'transferencia', 'liquido', 'vencimento', 'desconto', 'ok', 'divergent', 'missing',
    'pending', 'upcoming', 'noDate', 'unconfigured', 'unavailable', 'partial']);

  function genericRow(row, columnCount = 0, currency = 'BRL') {
    const label = row.labelKey ? textOrKey('block.rows.' + row.labelKey, row.labelKey) : row.label;
    const detailText = row.detailKey ? (DETAIL_KEYS.has(row.detailKey) ? t('block.details.' + row.detailKey) : row.detailKey) : row.detail;
    const detail = detailText ? `<span class="pergunte-generic-detail">${escape(detailText)}</span>` : '';
    const values = [...(row.valores || [])];
    while (values.length < columnCount) values.push(null);
    return `<tr><th scope="row">${escape(label)}${detail}</th>${values.map(cell => genericCell(cell, row.currency || currency)).join('')}</tr>`;
  }

  /** Bloco genérico das ferramentas sem bloco próprio: tabela com a cor e a escala das listas. */
  function genericHtml(data) {
    const columns = data.colunas || [];
    const head = columns.length ? `<thead><tr><th scope="col"></th>${columns.map(key =>
      `<th scope="col">${escape(textOrKey('block.columns.' + key, key))}</th>`).join('')}</tr></thead>` : '';
    const rows = (data.linhas || []).map(row => genericRow(row, columns.length, data.currency)).join('');
    const foot = data.rodape ? `<tfoot>${genericRow(data.rodape, columns.length, data.currency)}</tfoot>` : '';
    const title = `<p class="pergunte-generic-title">${escape(textOrKey('block.title.' + data.titleKey, data.titleKey))}</p>`;
    const truncated = data.truncado ? `<p class="pergunte-state">${escape(t('genericTruncated', { count: data.truncado }))}</p>` : '';
    return title + (rows ? `<table class="pergunte-table pergunte-generic">${head}<tbody>${rows}</tbody>${foot}</table>` : p(t('noData')))
      + truncated;
  }

  function allowanceHtml(data) {
    if (data.unavailable) return p(t('unavailableAllowance'));
    return p(t('allowance', { amount: money(data.total), until: date(data.until) }))
      + (Number.isFinite(data.perDay) ? p(t('perDay', { amount: money(data.perDay) })) : '')
      + (data.partial ? p(partialText(data.partialReasons)) : '');
  }

  function bodyHtml(data) {
    if (data.kind === 'clarify') {
      return p(data.question) + p(t('clarifyHint'))
        + `<div class="pergunte-options">${(data.options || []).map(option => optionButton(option.label, option.question)).join('')}</div>`;
    }
    if (data.kind === 'unsupported') {
      return p(t('unsupported')) + (data.suggestion
        ? p(t('suggestionIntro')) + `<div class="pergunte-options">${optionButton(data.suggestion, data.suggestion)}</div>` : '');
    }
    if (data.kind === 'expenses') return expensesHtml(data);
    if (data.kind === 'transactions') return transactionsHtml(data);
    if (data.kind === 'compare') return compareHtml(data);
    if (data.kind === 'recurring') return p(t(data.rows?.length ? 'recurring' : 'noRecurring', { amount: money(data.total) })) + rowsHtml(data.rows);
    if (data.kind === 'allowance') return allowanceHtml(data);
    if (data.kind === 'generic') return genericHtml(data);
    return p(t('error.unavailable'));
  }

  /** Resposta do laço de ferramentas: texto do modelo e, por consulta, o bloco de dados do servidor com a sua fonte. */
  function toolsHtml(data) {
    const blocks = (data.blocks || []).map(block => `<section class="pergunte-block" data-block>${bodyHtml(block)}${sourceHtml(block.source)}</section>`).join('');
    const note = (data.conversationExpired ? p(t('conversationExpired')) : '')
      + (data.stopReason && data.stopReason !== 'end_turn' ? p(t('interrupted')) : '');
    const narrative = data.narrative ? `<p class="pergunte-narrative">${escape(data.narrative)}</p>` : '';
    return note + narrative + blocks + (!blocks && !narrative ? `<p class="pergunte-empty-answer">${escape(t('noAnswer'))}</p>` : '');
  }

  function answerHtml(data) {
    if (data.mode === 'tools') return toolsHtml(data);
    const narrative = data.narrative ? `<p class="pergunte-narrative">${escape(data.narrative)}</p>` : '';
    return narrative + bodyHtml(data) + sourceHtml(data.source);
  }

  /**
   * Tela de toque: a mesma regra do app (`any-pointer: coarse`; o iPadOS 13+ se
   * anuncia como MacIntel e `maxTouchPoints` o separa de um Mac).
   * @param {{coarse?: boolean, platform?: string, maxTouchPoints?: number}} [env]
   */
  function isTouchPointer(env = {}) {
    return Boolean(env.coarse) || (env.platform === 'MacIntel' && (env.maxTouchPoints ?? 0) > 1);
  }

  /**
   * Em tela de toque o teclado do iOS só deve abrir quando o dedo toca o campo:
   * o foco automático (ao abrir o painel ou aceitar o consentimento) é do
   * mouse, porque no iPhone ele desloca o documento e leva a topbar junto.
   * @param {{coarse?: boolean, platform?: string, maxTouchPoints?: number}} [env]
   */
  function shouldAutoFocusField(env = {}) {
    return !isTouchPointer(env);
  }

  return { answerHtml, escape, t, monthName, forContext: ctx => forContext(ctx, TransacoesModel), isTouchPointer, shouldAutoFocusField };
}));
