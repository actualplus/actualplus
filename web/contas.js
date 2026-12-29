/* contas.js — página de contas. Depende de app.js (esc em escopo global). */
(function () {
'use strict';
// @ts-check

/** @type {HTMLElement|null} */ let cntLoading  = null;
/** @type {HTMLElement|null} */ let cntError    = null;
/** @type {HTMLElement|null} */ let cntContent  = null;
/** @type {HTMLElement|null} */ let cntHead     = null;
/** @type {HTMLElement|null} */ let cntAttention = null;
/** @type {HTMLElement|null} */ let cntAccounts = null;
/** @type {HTMLElement|null} */ let cntFgts     = null;
/** @type {HTMLElement|null} */ let cntDebts    = null;
/** @type {HTMLElement|null} */ let cntInvestments = null;

const context = /** @type {any} */ (globalThis).Locale;
const CM = globalThis.ContasModel.createForLocale(context);
const tr = (key, params = {}) => context.t('contas:' + key, params);
const tx = (key, params = {}) => esc(tr(key, params));

// Contas USD ficam fora dos totais BRL e ganham seção própria. A regra é a
// mesma do backend porque é literalmente a mesma função (lib/format-shared.js,
// exposta como global por web/app.js).
const isUSD = isUSDAccount;

let viewMonth = todayMonth();
/** @type {{ render: (month: string) => void, destroy: () => void } | null} */ let _cntNav = null;

// Vista da lista. Variável de MÓDULO porque loadContas reconstrói a seção
// inteira a cada mês: em estado local, cada seta do month-nav jogaria o usuário
// de volta em Favoritas. Sai da sessão junto com a página — o que persiste no
// servidor é a marcação, não o modo de UI.
/** @type {'fav'|'all'} */ let _view = 'fav';
/** @typedef {import('./data-contract').DataSuccess<'/api/contas'>} ContasData */
/** @type {ContasData|null} */ let _data = null;
/** @type {string[]} */ let _favorites = [];
/** Linhas do extrato reveladas por conta (o payload traz a primeira página; o painel
 * mostra `TXN_PAGE_SIZE` e revela mais a cada "Carregar mais"). Vale só para o
 * mês `_shownMonth`: trocar de mês recomeça em uma página.
 * @type {Map<string, number>} */
let _shownTxns = new Map();
/** @type {string} */ let _shownMonth = '';
/** Linhas do extrato que o servidor entregou ALÉM da primeira página do payload, por conta:
 * `cursor` é o da página seguinte (ausente no fim). Valem só para a `revision` do payload
 * atual: página de outra revisão nunca é mesclada (ver `_requestStatementPage`).
 * @type {Map<string, {cursor?: string, rows: any[]}>} */
let _fetchedTxns = new Map();
/** Geração da página: sobe a cada loadContas, payload novo e teardown. Uma página do
 * extrato pedida numa geração anterior é descartada ao chegar.
 * @type {number} */
let _gen = 0;
const _loader = createPageLoader({
  loading: () => cntLoading, error: () => cntError, content: () => cntContent,
  errorMessage: json => CM.responseError(json),
});

const ACCT_TYPE_LABEL = {
  creditCard: tr('types.creditCard'),
  loan:       tr('types.loan'),
  investment: tr('types.investment'),
  savings:    tr('types.savings'),
  asset:      tr('types.asset'),
  checking:   tr('types.checking'),
};

// ─── CABEÇALHO DE PÁGINA ─────────────────────────────────────────────────────

/** Tier do backend (ok/atencao/critico/estouro/unknown) → sufixo de cor
 * canônico (.acct-flag--*, .od-meter__fill--*). Meio-termo é sempre âmbar,
 * nunca cinza — cinza lê como de-emphasis, não como atenção. `unknown` é o
 * único caso mudo: sem tier resolvido, verde mentiria "está tudo bem". */
function _tierCss(tier) {
  if (tier === 'critico' || tier === 'estouro') return 'bad';
  if (tier === 'atencao') return 'warn';
  if (tier === 'unknown' || tier === 'simbolico' || tier === null) return 'muted';
  return 'ok';
}

/**
 * Bloco expansível "Condições da conta" — cheque especial ou limite de
 * cartão, dentro do mesmo painel do extrato. Recebe só o resumo puro que
 * `CM.accountFinancialSummary` já calculou; nenhum número é formatado aqui
 * além de `fmt`/`esc`.
 * Com `hasCardNumbers`, usado e disponível do cartão moram no bloco "Fatura e
 * limite" (`cardNumbersHtml`) e aqui fica só o limite total.
 * @param {any} financial @param {'BRL'|'USD'} currency @param {string} headingId @param {string} accountNameId
 * @param {boolean} [hasCardNumbers] @param {string} [accountKey] id estável da conta para a dobra das linhas
 */
/** Texto de tooltip de uma célula de crédito: fórmula, base e resultado (ou motivo). */
function _creditTip(cell, resultText) {
  if (!cell) return '';
  const lines = [];
  if (cell.formula) lines.push(tr('credit.formula', { value: cell.formula }));
  if (cell.escopo) lines.push(tr('credit.base', { value: cell.escopo }));
  lines.push(resultText);
  if (cell.motivo) lines.push(cell.motivo);
  return lines.join('\n');
}

/** Valor monetário de uma célula (a célula já vem em reais; o formatador usa centavos). */
function _creditMoney(cell, fmt) {
  return cell && cell.valor != null ? fmt(Math.round(cell.valor * 100)) : tr('notProvided');
}

/** Valor percentual de uma célula de razão. */
function _creditPercent(cell) {
  return cell && cell.valor != null ? fmtPercent(cell.valor) : tr('notProvided');
}

function financialSummaryHtml(financial, currency, headingId, accountNameId, hasCardNumbers = false, accountKey = '') {
  if (!financial || financial.kind === 'none') return '';
  const fmt = fmtForCurrency(currency);
  const { limit, used, available } = financial.details;
  const { originLabel, sourceUpdatedAt, relativeUpdatedAt, stale, unarranged, lines } = financial;
  const limitLabel = financial.kind === 'overdraft' ? tr('limits.contracted') : tr('limits.total');

  // Composição = limite e uso; o disponível é o RESULTADO da subtração e fica
  // isolado, nunca misturado às parcelas que o formam.
  const items = [
    { label: limitLabel, value: limit },
    !hasCardNumbers && { label: tr('limits.used'), value: used },
    financial.kind === 'overdraft' && unarranged > 0
      && { label: tr('limits.unarrangedTitle'), value: unarranged },
  ].filter(Boolean);

  const gridHtml = items.length
    ? `<div class="acct-limit-grid" style="--cells:${items.length}">${items.map(item =>
      `<div><span>${esc(item.label)}</span><strong${item.value != null ? ' class="prv"' : ''}>${item.value != null ? fmt(item.value) : tr('notProvided')}</strong></div>`,
    ).join('')}</div>`
    : '';
  const availableHtml = hasCardNumbers ? '' : `<div class="acct-limit-result"><span>${tr('limits.available')}</span>`
    + `<strong${available != null ? ' class="prv"' : ''}>${available != null ? fmt(available) : tr('notProvided')}</strong></div>`;

  // Linhas desagregadas do limite de cartão (Pluggy) — só exibição, nunca
  // somadas no frontend: a soma confiável já é `financial.details`. O shape
  // sanitizado (`publicFinancialProfile`, actual/financial-profile.js) só
  // carrega consolidationType/creditLineLimitType/limitAmount/usedAmount/
  // currencyCode — não há ID de linha da Pluggy para vazar aqui.
  const linesHtml = lines.length
    ? `<details class="acct-limit-lines"${accountKey ? ` data-dobra="contas.limite.${esc(accountKey)}"` : ''}><summary>${tx('limits.lines')}</summary>${
      lines.map(line => {
        const label = line.consolidationType || line.creditLineLimitType || tr('limits.line');
        // Cada linha tem a própria moeda (limite em US$ num cartão em R$ é comum).
        const lineFmt = line.currencyCode ? fmtForCurrency(line.currencyCode) : fmt;
        const limitTxt = line.limitAmount != null ? lineFmt(line.limitAmount) : '—';
        const usedTxt = line.usedAmount != null ? lineFmt(line.usedAmount) : null;
        return `<div><span>${esc(label)}</span><span class="acct-limit-lines-val">`
          + `<strong class="prv">${limitTxt}</strong>`
          + (usedTxt ? `<em class="prv">${tx('limits.usedValue', { value: usedTxt })}</em>` : '')
          + '</span></div>';
      }).join('')
    }</details>`
    : '';

  // Estado stale é texto + ícone, nunca só cor.
  const staleHtml = stale
    ? '<p class="acct-limit-stale"><svg width="12" height="12" fill="none" aria-hidden="true">'
      + `<use href="#icon-warn"/></svg> ${tx('limits.stale')}</p>`
    : '';

  const sourceHtml = sourceUpdatedAt
    ? `<p class="acct-limit-source"><span>${esc(originLabel)}</span> ·`
      + ` <time datetime="${esc(sourceUpdatedAt)}" data-tooltip="${esc(fmtDayMonth(sourceUpdatedAt.slice(0, 10)))}">${esc(relativeUpdatedAt)}</time></p>`
    : '';

  const creditRows = [];
  if (financial.kind === 'overdraft' && financial.credit?.encargos) {
    const cell = financial.credit.encargos;
    const value = _creditMoney(cell, fmt);
    const tip = _creditTip(cell, tr('credit.chargesResult', { value }));
    const taxa = financial.credit.taxaImplicita;
    const taxaNote = taxa && taxa.valor != null
      ? tr('credit.taxaImplicita', { value: fmtPercent(taxa.valor) }) : '';
    creditRows.push(`<div class="acct-credit-row"><span data-tooltip="${esc(tip + (taxaNote ? '\n' + taxaNote : ''))}" tabindex="0">${tx('credit.chargesMonth')}</span>`
      + `<strong class="prv">${value}</strong></div>`);
  }
  if (financial.kind === 'credit-card') {
    const billCell = financial.credit?.faturaSobreReceita;
    if (billCell) {
      const value = _creditPercent(billCell);
      const tip = _creditTip(billCell, tr('credit.billIncomeResult', { value }));
      creditRows.push(`<div class="acct-credit-row"><span data-tooltip="${esc(tip)}" tabindex="0">${tx('credit.billIncome')}</span>`
        + `<strong${billCell.valor != null ? ' class="prv"' : ''}>${value}</strong></div>`);
    }
    const parcelas = financial.credit?.parcelasFuturas;
    if (parcelas) {
      const cell = parcelas.razao;
      const value = _creditMoney(parcelas.valorParcelas, fmt);
      const tip = _creditTip({
        formula: tr('credit.futureInstallmentsFormula'),
        escopo: tr('credit.futureInstallmentsBase'),
        motivo: cell.motivo === 'ciclo do cartão desconhecido' ? tr('credit.unknownCardCycle')
          : cell.motivo ? tr(parcelas.valorParcelas.valor == null
            ? 'credit.futureInstallmentsUnavailable' : 'credit.futureInstallmentsIncomeUnavailable') : null,
      }, tr('credit.futureInstallmentsResult', { value: _creditPercent(cell) }));
      creditRows.push(`<div class="acct-credit-row"><span data-tooltip="${esc(tip)}" tabindex="0">${tx('credit.futureInstallments')}</span>`
        + `<strong${parcelas.valorParcelas.valor != null ? ' class="prv"' : ''}>${esc(value)}</strong></div>`);
    }
  }
  const creditHtml = creditRows.length ? `<div class="acct-credit-lines">${creditRows.join('')}</div>` : '';

  return `<section class="acct-limit" aria-labelledby="${headingId} ${accountNameId}">
  <h3 class="acct-panel-title" id="${headingId}">${tx('limits.conditions')}</h3>
  ${gridHtml}${availableHtml}${creditHtml}${sourceHtml}${staleHtml}${linesHtml}
</section>`;
}

/** Atributo `data-tooltip` do subtotal do grupo: ele soma a fatura dos cartões, e o patrimônio
 * usa o saldo contábil — só há o que explicar quando algum cartão do grupo entra pela fatura.
 * @param {any[]} list */
function _groupTotalTipAttr(list) {
  return list.some(a => CM.cardNumbersView(a)?.rowValue?.amount != null)
    ? ` data-tooltip="${tx('groupTotalTip')}"` : '';
}

/** Atributo `data-tooltip` do valor da linha: a fatura atual do cartão ou o corte do saldo.
 * @param {any} account @param {{tooltip: string}|null} billRow */
function _rowTooltipAttr(account, billRow) {
  const text = billRow ? billRow.tooltip
    : account.balanceAsOf ? tr('balanceAsOf', { date: context.fmt.fmtDateFull(account.balanceAsOf) }) : '';
  return text ? ` data-tooltip="${esc(text)}"` : '';
}

/**
 * Bloco "Fatura e limite" do cartão: fatura atual (nível 2), limite usado e
 * disponível (nível 3) e o aviso de conciliação. Cada número leva o tooltip
 * fixo de `CM.cardNumbersView`; sem nenhum dado, a frase de vazio.
 * @param {any} view `CM.cardNumbersView` @param {'BRL'|'USD'} currency
 * @param {string} headingId @param {string} accountNameId
 */
function cardNumbersHtml(view, currency, headingId, accountNameId) {
  if (!view) return '';
  const fmt = fmtForCurrency(currency);
  const labelled = (item, extra = '') => `<span data-tooltip="${esc(item.tooltip)}" tabindex="0">${esc(item.label)}${extra}</span>`;
  const billHtml = view.bill
    ? `<div class="acct-trio-bill">${labelled(view.bill)}<strong class="prv">${fmt(view.bill.amount)}</strong></div>` : '';
  const cell = (item, extra) => `<div>${labelled(item, extra)}<strong class="prv">${fmt(item.amount)}</strong></div>`;
  const cells = [
    view.used && cell(view.used, ''),
    view.available && cell(view.available, view.available.note ? ` <em>(${esc(view.available.note)})</em>` : ''),
  ].filter(Boolean);
  const gridHtml = cells.length ? `<div class="acct-limit-grid acct-trio-limits" style="--cells:${cells.length}">${cells.join('')}</div>` : '';
  const emptyHtml = view.empty ? `<p class="acct-limit-source">${tx('card.empty')}</p>` : '';
  const warningHtml = view.warning
    ? '<p class="acct-limit-stale acct-trio-warning"><svg width="12" height="12" fill="none" aria-hidden="true">'
      + `<use href="#icon-warn"/></svg> ${esc(view.warning)}</p>` : '';
  return `<section class="acct-bill acct-trio" aria-labelledby="${headingId} ${accountNameId}">
    <h3 class="acct-panel-title" id="${headingId}">${tx('card.title')}</h3>
    ${billHtml}${gridHtml}${emptyHtml}${warningHtml}
  </section>`;
}

/**
 * Card "Fatura fechada" — total, pago e restante da fatura de cartão mais
 * recente. `null` sem dado: a página não desenha um estado vazio para conta
 * que não tem nenhuma fatura coletada.
 * @param {any} bill @param {'BRL'|'USD'} currency @param {string} headingId @param {string} accountNameId
 */
function billSummaryHtml(bill, currency, headingId, accountNameId) {
  if (!bill) return '';
  const fmt = fmtForCurrency(currency);
  return `<section class="acct-bill" aria-labelledby="${headingId} ${accountNameId}">
    <h3 class="acct-panel-title" id="${headingId}">${tx('bill.closed')}</h3>
    <div class="acct-limit-grid" style="--cells:3">
      <div><span>${tx('total')}</span><strong class="prv">${fmt(bill.total)}</strong></div>
      <div><span>${tx('bill.paid')}</span><strong class="prv">${fmt(bill.paid)}</strong></div>
      <div><span>${tx('bill.remaining')}</span><strong class="prv">${fmt(bill.remaining)}</strong></div>
    </div>
    <p class="acct-limit-source">${tx('bill.due', { date: bill.dueDate ? fmtDayMonth(bill.dueDate) : '—' })}${bill.reconciled === true ? tr('bill.paidActual') : bill.reconciled === false ? tr('bill.notFoundActual') : ''}</p>
  </section>`;
}

/**
 * Card "Fatura em aberto" — compras do ciclo corrente + saldo da fatura fechada
 * mais recente, com nome próprio: "Fatura fechada a pagar" antes do vencimento,
 * "Rotativo" depois dele. O detalhamento só aparece quando há saldo fechado;
 * sem ele o total é o próprio ciclo. A última linha dá o fechamento e o
 * vencimento da PRÓXIMA fatura a pagar: a fechada, se houver saldo nela;
 * senão, a do ciclo aberto. `null` sem estimativa. Com `hasCardNumbers`, o total
 * é a fatura atual do bloco "Fatura e limite" e aqui ficam só as parcelas.
 * @param {any} open @param {'BRL'|'USD'} currency @param {string} headingId @param {string} accountNameId
 */
function openBillSummaryHtml(open, currency, headingId, accountNameId, hasCardNumbers = false) {
  if (!open) return '';
  const fmt = fmtForCurrency(currency);
  const parts = [tr('bill.cycle', { value: fmt(open.cycle) })];
  if (open.toPay > 0) {
    const deadline = open.toPayDue ? tr('bill.until', { date: fmtDayMonth(open.toPayDue) }) : '';
    const note = [open.toPayEstimated ? tr('bill.estimated') : '', deadline].filter(Boolean).join(', ');
    parts.push(tr('bill.toPay', { value: (open.toPayEstimated ? '~' : '') + fmt(open.toPay), note: note ? ` (${note})` : '' }));
  }
  if (open.revolving > 0) parts.push(tr('bill.revolving', { value: fmt(open.revolving) }));
  const detail = parts.length > 1
    ? `<p class="acct-limit-source">${esc(parts.join(' · '))}</p>`
    : '';
  const nextBill = open.toPay > 0 && open.toPayClosing && open.toPayDueDate
    ? { closing: open.toPayClosing, due: open.toPayDueDate }
    : { closing: open.to, due: open.due };
  return `<section class="acct-bill" aria-labelledby="${headingId} ${accountNameId}">
    <h3 class="acct-panel-title" id="${headingId}">${tx('bill.open')}</h3>
    ${hasCardNumbers ? '' : `<div class="acct-limit-grid" style="--cells:1">
      <div><span>${tx('total')}</span><strong class="prv">${fmt(open.total)}</strong></div>
    </div>`}
    ${detail}
    <p class="acct-limit-source">${tx('bill.window', { from: fmtDayMonth(nextBill.closing), due: fmtDayMonth(nextBill.due) })}</p>
  </section>`;
}

/**
 * Contrato da Pluggy SEM conta vinculada: `suggested` tem o botão de confirmação
 * de um clique; `unmatched`, o seletor entre as contas de dívida ainda livres.
 * Depois de vinculado, o contrato alimenta o cartão da conta (`_debtCardHtml`).
 * @param {any} entry
 */
function _unlinkedDebtHtml(entry) {
  const l = entry.loan;
  const overdue = typeof l.installmentsOverdue === 'number' && l.installmentsOverdue > 0;
  const pillHtml = overdue
    ? `<span class="pill pill--warn">${tx('debt.overdueLegacy', { count: l.installmentsOverdue })}</span>` : '';
  const grid = `<div class="acct-limit-grid acct-debt-metrics">
      <div><span data-tooltip="${tx('debt.payoffTip')}">${tx('debt.payoff')}</span><strong class="prv">${l.outstandingBalance != null ? fmtBRL(l.outstandingBalance) : '—'}</strong></div>
      <div><span data-tooltip="${tx('debt.cetTip')}">${tx('debt.cet')}</span><strong>${l.cet != null ? fmtPercent(l.cet, 2) + ' ' + tr('period.annual') : '—'}</strong></div>
      <div><span data-tooltip="${tx('debt.installmentsTip')}">${tx('debt.installments')}</span><strong>${l.installmentsPaid ?? '—'}/${l.termMonths ?? '—'}</strong></div>
    </div>`;
  let actionHtml;
  if (entry.state === 'suggested') {
    actionHtml = `<p class="acct-debt-suggest">${tr('links.suggested', { name: '<b>' + esc(entry.account.rotulo) + '</b>' })} ·`
      + ` <button type="button" class="btn btn--ghost" data-debt-confirm`
      + ` data-account-id="${esc(entry.account.id)}" data-divida-id="${esc(l.id)}">${tx('links.confirm')}</button></p>`;
  } else {
    const opts = (entry.freeAccounts || []).map(a => `<option value="${esc(a.id)}">${esc(a.rotulo)}</option>`).join('');
    actionHtml = (entry.freeAccounts || []).length
      ? `<p class="acct-debt-suggest">${tx('links.unreconciled')}`
        + ` <select class="sel" data-debt-select aria-label="${tx('links.to')}" data-divida-id="${esc(l.id)}"><option value="">${tx('links.to')}</option>${opts}</select></p>`
      : `<p class="acct-debt-suggest">${tx('links.noLoanAccount')}</p>`;
  }
  return `<section class="card acct-debt" aria-label="${tx('debt.debt')}">
    <p class="acct-bill-hd"><span class="acct-card-title trunc">${esc(l.institutionName ? CM.institutionName(l.institutionName) : tr('debt.debt'))}</span>${pillHtml}</p>
    ${grid}${actionHtml}
  </section>`;
}

/** @param {any} view `ContasModel.debtCardView` @param {string} [key] id estável da conta */
function _debtInstallmentsHtml(view, key = '') {
  if (!view.installments.length || (view.latestInstallment && view.installments.length === 1)) return '';
  const rows = view.installments.map(p => '<tr>'
    + `<th scope="row">${esc(p.monthLabel)}</th><td class="num"><span class="prv">${esc(p.charges)}</span></td>`
    + `<td class="num"><span class="prv">${esc(p.amount)}</span></td><td class="num"><span class="prv">${esc(p.amortization)}</span></td></tr>`).join('');
  return `<details class="acct-debt-inst"${key ? ` data-dobra="contas.divida.${esc(key)}.prestacoes"` : ''}><summary>${tx('debt.recent', { count: view.installments.length })}</summary>`
    + `<p class="acct-history-hint">${tx('debt.scrollHint')}</p>`
    + `<div class="tscroll acct-history-scroll" tabindex="0" role="region" aria-label="${tx('debt.history', { name: view.title })}">`
    + `<table class="acct-history"><caption class="sr-only">${tx('debt.paymentsFor', { name: view.title })}</caption>`
    + `<thead><tr><th scope="col">${tx('debt.month')}</th>`
    + `<th scope="col" class="num">${tx('debt.charges')}</th><th scope="col" class="num">${tx('debt.paymentTitle')}</th>`
    + `<th scope="col" class="num">${tx('debt.amortizationTitle')}</th></tr></thead>`
    + `<tbody>${rows}</tbody></table></div>`
    + view.installmentDetails.map(p => _debtCostHtml(view, p, false, key)).join('')
    + noteFactsHtml([tr('debt.chargesFact'), tr('debt.amortizationFact')])
    + (view.installmentsNote ? `<p class="dtable-note text-note">${esc(view.installmentsNote)}</p>` : '')
    + '</details>';
}

/** Explica a última prestação sem confundir taxa contratada, valor observado
 * no extrato e indicador macro oficial. @param {any} view @param {any} [p] @param {boolean} [latest]
 * @param {string} [key] id estável da conta */
function _debtCostHtml(view, p = view.latestInstallment, latest = true, key = '') {
  if (!p) return '';
  // A memória de cálculo sai da linha: fica no tooltip do percentual (docs/DESIGN.md).
  const rate = (label, value, available, formula) => `<div class="acct-cost-rate">`
    + `<span>${esc(label)}</span><strong data-tooltip="${esc(formula)}" tabindex="0">`
    + `${available ? esc(value) : tx('debt.unavailable')}</strong></div>`;
  const correctionLabel = view.indicator ? tr('debt.correctionIndex', { name: view.indicator.name }) : tr('debt.correctionApplied');
  const rates = rate(correctionLabel, p.rates.correction, p.rateAvailable.correction, p.rateNotes.correction)
    + rate(tr('debt.chargedInterest'), p.rates.interest, p.rateAvailable.interest, p.rateNotes.interest)
    + rate(tr('debt.observedCost'), p.rates.cost, p.rateAvailable.cost, p.rateNotes.cost);
  const rows = p.rows.map(row => {
    const label = row.label === tr('debt.correction') && view.indicator ? tr('debt.correctionIndex', { name: view.indicator.name }) : row.label;
    return `<div><span>${esc(label)}</span><strong class="prv">${esc(row.value)}</strong></div>`;
  }).join('');
  const effect = p.effect
    ? `<div class="acct-cost-effect acct-cost-effect--${esc(p.effect.direction)}">`
      + `<span>${esc(p.effect.label)}</span><strong class="prv">${esc(p.effect.value)}</strong>`
      + `<small>${tx(p.effect.direction === 'up' ? 'debt.effectUp' : 'debt.effectDown')}</small></div>`
    : '';
  // Composição = encargos da parcela; resultado = taxas/custo resultantes e o
  // efeito no saldo. O método vale para a conta toda e aparece uma vez (_debtMethodHtml).
  return `<details class="acct-debt-cost"${key && p.dueDate ? ` data-dobra="contas.divida.${esc(key)}.parcela.${esc(p.dueDate)}"` : ''}><summary>${esc(latest ? p.title : p.parcelTitle)}</summary>`
    + `<div class="acct-cost-lines"><div><span>${tx('debt.previousBalance')}</span><strong class="prv">${esc(p.balanceBefore)}</strong></div>`
    + `${rows}<div class="acct-cost-total"><span>${tx('debt.totalCharges')}</span><strong class="prv">${esc(p.charges)}</strong></div>`
    + `<div><span>${tx('debt.paidPayment')}</span><strong class="prv">${esc(p.amount)}</strong></div></div>`
    + `<div class="acct-cost-rates">${rates}</div>${effect}</details>`;
}

/** Método observado e anualização separados dos juros contratuais. @param {any} view */
function _debtCostMethodHtml(view) {
  const annual = view.annualCalculation;
  return '<div class="acct-cost-method">'
    + `<p>${esc(view.costMethodNote)}</p>`
    + (view.contractRateNote ? `<p>${esc(view.contractRateNote)}</p>` : '')
    + (annual ? `<p>${esc(annual.sample)}</p><p>${esc(annual.average)}</p><p>${esc(annual.formula)}</p>` : '')
    + '</div>';
}

/** Explicação do custo, uma vez por conta: método, anualização e ressalvas. O indicador
 * oficial vive só no chip do cabeçalho; aqui fica a ressalva de que a correção pode divergir.
 * @param {any} view @param {string} key id estável da conta */
function _debtMethodHtml(view, key) {
  if (!view.latestInstallment && !view.installmentDetails.some(Boolean)) return '';
  return `<details class="acct-debt-method" data-dobra="contas.divida.${esc(key)}.metodo">`
    + `<summary>${tx('debt.methodTitle')}</summary>${_debtCostMethodHtml(view)}`
    + (view.indicator ? `<p class="acct-cost-note">${tx('debt.correctionNote')}</p>` : '')
    + (view.annualCostNote ? `<p class="acct-cost-note">${esc(view.annualCostNote)}</p>` : '')
    + '</details>';
}

/**
 * Cartão de uma CONTA de dívida — fonte extrato, Open Finance ou só o razão
 * (`actual/dividas-cartoes.js`). Texto pronto em `ContasModel.debtCardView`.
 * @param {any} card
 */
function _debtCardHtml(card, ind) {
  const view = CM.debtCardView(card, ind);
  const flags = view.flags.map(f => `<span class="acct-flag acct-flag--${esc(f.kind)}"`
    + (f.tooltip ? ` data-tooltip="${esc(f.tooltip)}"` : '') + `>${esc(f.text)}</span>`).join('');
  const chip = CM.debtIndicatorChip(card, ind);
  // O efeito no saldo é o sinal mais importante da última parcela — sobe para o
  // cabeçalho, porque a gaveta que o detalha nasce fechada.
  const badge = view.effectBadge
    ? `<span class="acct-flag acct-flag--${esc(view.effectBadge.kind)}">${esc(view.effectBadge.text)}</span>` : '';
  const metrics = view.metrics.map(m => `<div><span${m.tooltip ? ` data-tooltip="${esc(m.tooltip)}"` : ''}>${esc(m.label)}</span>`
    + `<strong>${esc(m.value)}${m.money ? `<span class="prv">${esc(m.money)}</span>` : ''}</strong></div>`).join('');
  const recon = view.reconciliationNote
    ? `<p class="acct-limit-stale acct-debt-recon"><svg width="12" height="12" fill="none" aria-hidden="true">`
      + `<use href="#icon-warn"/></svg> ${esc(view.reconciliationNote)}</p>` : '';
  return `<section class="card acct-debt" aria-label="${esc(view.title)}" data-debt-account="${esc(card.accountId)}">
    <div class="acct-bill-hd"><h3 class="acct-card-title">${esc(view.title)}</h3>${chip}${flags}${badge}</div>
    ${view.subtitle ? `<p class="acct-debt-sub">${esc(view.subtitle)}</p>` : ''}
    <div class="acct-limit-grid acct-debt-metrics">${metrics}</div>
    ${recon}${_payslipBalanceHtml(card)}${_debtCostHtml(view, view.latestInstallment, true, card.accountId)}${_debtInstallmentsHtml(view, card.accountId)}${_debtMethodHtml(view, card.accountId)}
    <p class="acct-limit-source">${esc(view.sourceLabel)}</p>
    ${view.conditionsHint ? `<p class="acct-limit-source">${esc(view.conditionsHint)}</p>` : ''}
    ${card.statementSplit ? _statementSplitHtml(card) : ''}
    ${card.statementUpload ? _statementActionHtml(card) : ''}
    ${view.conditionsEditable ? _conditionsActionHtml(card) : ''}
  </section>`;
}

/** Saldo do empréstimo no holerite ≠ saldo da conta no Actual. O aviso continua
 * em Contas, mas o holerite é assunto próprio: o link leva à página /holerite.
 * @param {any} card */
function _payslipBalanceHtml(card) {
  const note = CM.payslipBalanceNote(card.payslipBalance);
  return note ? `<p class="acct-limit-stale acct-debt-recon"><svg width="12" height="12" fill="none" aria-hidden="true">`
    + `<use href="#icon-warn"/></svg> ${esc(note)} <a href="/holerite">${tx('debt.viewPayslip')}</a></p>` : '';
}

/** "Atualizar pelo extrato": só nos cartões de conta `papel: emprestimo` (o servidor marca
 * `statementUpload`; a rota revalida). @param {any} card */
function _statementActionHtml(card) {
  return `<p class="acct-debt-suggest"><button type="button" class="btn btn--ghost btn--action" data-statement-upload`
    + ` data-account-id="${esc(card.accountId)}" data-account-name="${esc(card.name)}">${tx('debt.upload.action')}</button></p>`;
}

// ─── ATUALIZAR PELO EXTRATO (PDF) ────────────────────────────────────────────
// Diálogo nativo (`<dialog>` modal: foco preso, Esc fecha): escolher PDF → pré-visualização
// (o resumo do dry-run) → confirmar. O PDF vai cru para `previsualizar`; `aplicar` leva o
// JSON JÁ pré-visualizado, nunca o PDF. Erro de validação mostra o JSON lido e nada grava.

/** @param {Response} r */
async function _statementReply(r) {
  if (!r) { return null; }
  try { return await r.json(); } catch { return { ok: false, error: String(r.status) }; }
}

/** @param {any} data */
function _statementErrorHtml(data) {
  return statementErrorHtml(CM.statementErrorView(data), tr('debt.upload.readJson'));
}

/** @param {any} plan */
function _statementPreviewHtml(plan) {
  const v = CM.statementPreviewView(plan);
  const rows = v.rows.map(/** @param {{label: string, value: string}} r */ r =>
    `<div><dt>${esc(r.label)}</dt><dd class="prv">${esc(r.value)}</dd></div>`).join('');
  return `<h3>${tx('debt.upload.previewTitle')}</h3>`
    + (v.warning ? `<p class="stmt-note">${esc(v.warning)}</p>` : '')
    + `<dl class="stmt-preview"><div><dt>${tx('debt.upload.contract')}</dt><dd>${esc(v.contract)}</dd></div>`
    + `<div><dt>${esc(v.installments)}</dt><dd></dd></div>${rows}</dl>`
    + (v.notes ? `<p class="stmt-note">${esc(v.notes)}</p>` : '')
    + (v.message ? `<p class="stmt-note">${esc(v.message)}</p>` : '');
}

/** @param {string} accountId @param {string} name @param {Element|null} opener */
function _openStatementDialog(accountId, name, opener) {
  openStatementDialog({
    title: tr('debt.upload.title'),
    titleId: 'stmt-title',
    subtitle: name,
    opener,
    bodyHtml: `<p>${tx('debt.upload.intro')}</p>`
      + `<label for="stmt-file">${tx('debt.upload.file')}</label>`
      + `<input type="file" id="stmt-file" accept="application/pdf">`
      + `<div class="stmt-out" role="status" aria-live="polite"></div>`,
    actions: [
      { key: 'read', label: tr('debt.upload.read'), primary: true },
      { key: 'confirm', label: tr('debt.upload.confirm'), primary: true, hidden: true },
      { key: 'cancel', label: tr('debt.upload.cancel') },
    ],
    wire: dlg => _wireStatementDialog(dlg, accountId),
  });
}

/** @param {HTMLDialogElement} dlg @param {string} accountId */
function _wireStatementDialog(dlg, accountId) {
  const out = /** @type {HTMLElement} */ (dlg.querySelector('.stmt-out'));
  const readBtn = /** @type {HTMLButtonElement} */ (dlg.querySelector('[data-stmt="read"]'));
  const confirmBtn = /** @type {HTMLButtonElement} */ (dlg.querySelector('[data-stmt="confirm"]'));
  const input = /** @type {HTMLInputElement} */ (dlg.querySelector('#stmt-file'));
  /** @type {any} */ let statement = null;
  // Cada leitura leva um número; resposta de uma leitura já superada é descartada.
  let readSeq = 0;
  const busy = (/** @type {boolean} */ on, /** @type {string} */ text) => {
    readBtn.disabled = confirmBtn.disabled = on;
    if (on) out.textContent = text;
  };
  // Outro arquivo: a prévia (e o JSON a confirmar) era do anterior.
  input.addEventListener('change', () => {
    readSeq++;
    statement = null;
    confirmBtn.hidden = true;
    out.textContent = '';
    readBtn.disabled = confirmBtn.disabled = false;
  });
  readBtn.addEventListener('click', async () => {
    const file = input.files && input.files[0];
    if (!file) { out.textContent = tr('debt.upload.noFile'); return; }
    const seq = ++readSeq;
    statement = null;
    confirmBtn.hidden = true;
    busy(true, tr('debt.upload.reading'));
    try {
      const data = await _statementReply(await apiFetch('/api/divida-extrato/previsualizar?conta=' + encodeURIComponent(accountId),
        { method: 'POST', headers: { 'Content-Type': 'application/pdf' }, body: file }));
      if (!data || seq !== readSeq) return;
      out.innerHTML = data.ok ? _statementPreviewHtml(data.plan) : _statementErrorHtml(data);
      if (data.ok && data.canApply) { statement = data.statement; confirmBtn.hidden = false; }
    } catch (e) {
      if (seq === readSeq) out.innerHTML = _statementErrorHtml({ error: /** @type {Error} */ (e).message });
    } finally { if (seq === readSeq) busy(false, ''); }
  });
  confirmBtn.addEventListener('click', async () => {
    if (!statement) return;
    busy(true, tr('debt.upload.applying'));
    try {
      const data = await _statementReply(await apiFetch('/api/divida-extrato/aplicar', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conta: accountId, statement }),
      }));
      if (!data) return;
      if (!data.ok) { out.innerHTML = _statementErrorHtml(data); confirmBtn.hidden = true; return; }
      dlg.close();
      if (data.reloadPending) showToast(tr('debt.upload.appliedReloadPending'), 'warning', 6000);
      else showToast(tr('debt.upload.applied'), 'success');
      loadContas(viewMonth);
    } catch (e) {
      out.innerHTML = _statementErrorHtml({ error: /** @type {Error} */ (e).message });
    } finally { busy(false, ''); }
  });
}

// ─── JUROS E PRINCIPAL PELO EXTRATO ──────────────────────────────────────────
// A opção vale para pagamentos novos (`PUT /api/divisao-extrato`). A divisão do que já foi pago
// é à parte: o diálogo lista e só grava o que está na tela, com a confirmação.

/** @param {any} card */
function _statementSplitHtml(card) {
  const id = ` data-account-id="${esc(card.accountId)}"`;
  return `<div class="acct-debt-split"><label><input type="checkbox" data-statement-split${id}`
    + `${card.statementSplit.enabled ? ' checked' : ''}> ${tx('debt.split.option')}</label>`
    + `<p class="acct-limit-source">${tx('debt.split.hint')}</p>`
    + (card.statementSplit.past ? `<button type="button" class="btn btn--ghost btn--action" data-split-past${id}`
      + ` data-account-name="${esc(card.name)}">${tx('debt.split.past')}</button>` : '')
    + `</div>`;
}

/** @param {HTMLInputElement} input */
async function _saveStatementSplit(input) {
  const wanted = input.checked;
  input.disabled = true;
  try {
    const data = await _statementReply(await apiFetch('/api/divisao-extrato', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conta: input.getAttribute('data-account-id'), separarJuros: wanted }),
    }));
    if (!data?.ok) throw new Error(data?.error || '');
    showToast(tr('debt.split.saved'), 'success');
  } catch (e) {
    input.checked = !wanted;
    showToast(tr('debt.conditions.failed', { detail: /** @type {Error} */ (e).message }), 'error', 6000);
  } finally { input.disabled = false; }
}

/** @param {{splits: any[], warnings: string[]}} data */
function _splitPreviewHtml({ splits, warnings }) {
  if (!splits.length) return `<p class="stmt-note">${warnings.length ? esc(warnings.join(' ')) : tx('debt.split.none')}</p>`;
  const rows = splits.map(s => `<div><dt>${esc(fmtDayMonth(s.date))} · <span class="prv">${esc(fmtBRL(s.paid))}</span></dt>`
    + `<dd class="prv">${tx('debt.split.parts', { interest: fmtBRL(s.interest), principal: fmtBRL(s.principal) })}</dd></div>`);
  return `<dl class="stmt-preview">${rows.join('')}</dl>`;
}

/** @param {object} body */
async function _splitPastRequest(body) {
  const data = await _statementReply(await apiFetch('/api/divida-extrato/dividir-pagos', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }));
  if (data && !data.ok) throw new Error(data.error || '');
  return data;
}

/** @param {HTMLDialogElement} dlg @param {string} accountId */
async function _wireSplitPastDialog(dlg, accountId) {
  const out = /** @type {HTMLElement} */ (dlg.querySelector('.stmt-out'));
  const confirmBtn = /** @type {HTMLButtonElement} */ (dlg.querySelector('[data-stmt="confirm"]'));
  const fail = (/** @type {unknown} */ e) => {
    out.textContent = tr('debt.split.failed', { detail: /** @type {Error} */ (e).message });
  };
  /** @type {any[]} */ let splits = [];
  confirmBtn.addEventListener('click', async () => {
    confirmBtn.disabled = true;
    out.textContent = tr('debt.split.applying');
    try {
      const confirmar = splits.map(s => ({ transactionId: s.transactionId, interest: s.interest }));
      const data = await _splitPastRequest({ conta: accountId, confirmar });
      if (!data) return;
      dlg.close();
      if (data.reloadPending) showToast(tr('debt.split.reloadPending'), 'warning', 6000);
      else showToast(tr('debt.split.done', { count: data.splits.length }), 'success');
      loadContas(viewMonth);
    } catch (e) { fail(e); confirmBtn.hidden = true; }
  });
  try {
    const data = await _splitPastRequest({ conta: accountId });
    if (!data) return;
    splits = data.splits;
    out.innerHTML = _splitPreviewHtml(data);
    confirmBtn.hidden = !splits.length;
  } catch (e) { fail(e); }
}

/** @param {string} accountId @param {string} name @param {Element|null} opener */
function _openSplitPastDialog(accountId, name, opener) {
  openStatementDialog({
    title: tr('debt.split.past'), titleId: 'split-title', subtitle: name, opener,
    bodyHtml: `<p>${tx('debt.split.intro')}</p>`
      + `<div class="stmt-out" role="status" aria-live="polite">${tx('debt.split.loading')}</div>`,
    actions: [
      { key: 'confirm', label: tr('debt.split.confirm'), primary: true, hidden: true },
      { key: 'cancel', label: tr('debt.split.cancel') },
    ],
    wire: dlg => { _wireSplitPastDialog(dlg, accountId); },
  });
}

// ─── CONDIÇÕES DO CONTRATO (empréstimo sem extrato nem Pluggy) ───────────────
// Diálogo com tipo, taxa, índice, dia da data-base e deflação, e a ajuda "taxa pela parcela"
// (tabela Price, calculada no servidor). `PUT /api/condicoes-divida` grava SEM retroatividade
// e o servidor revalida tudo: a tela só esconde o que o tipo não usa.

/** @param {any} card */
function _conditionsActionHtml(card) {
  const terms = card.conditions
    ? JSON.stringify({ ...card.conditions.terms, separarJuros: card.conditions.splitPayments }) : '';
  return `<p class="acct-debt-suggest"><button type="button" class="btn btn--ghost btn--action" data-conditions-edit`
    + ` data-account-id="${esc(card.accountId)}" data-account-name="${esc(card.name)}"`
    + ` data-conditions="${esc(terms)}">${tx('debt.conditions.action')}</button></p>`;
}

const _CONDITION_INDEXES = ['ipca', 'inpc', 'cdi', 'tr', 'poupanca', 'selic'];

/** @param {string} id @param {string} labelKey @param {string} inner */
const _condField = (id, labelKey, inner) => `<label for="${id}">${tx(labelKey)}</label>${inner}`;

/** Razão → texto do campo em %: 0,02 → "2"; 0,016676 → "1.6676". @param {number} ratio */
const _ratioToPercentText = ratio => String(Number((ratio * 100).toFixed(6)));

/** Campo em % (aceita vírgula) → razão; `NaN` se vazio ou inválido. @param {string} text */
const _percentTextToRatio = text => (text.trim() === '' ? NaN : Number(text.replace(',', '.')) / 100);

/** Opção de separar juros e principal; `data-chosen` marca escolha do usuário (senão segue o tipo).
 * @param {boolean|null|undefined} choice */
function _conditionsSplitHtml(choice) {
  const state = typeof choice === 'boolean' ? ` data-chosen="1"${choice ? ' checked' : ''}` : '';
  return `<div data-cond-split><label for="cond-split"><input type="checkbox" id="cond-split"${state}> ${tx('debt.conditions.split')}</label>`
    + `<p class="cond-hint">${tx('debt.conditions.splitHint')}</p></div>`;
}

/** @param {any} terms */
function _conditionsFormHtml(terms) {
  const t = terms || { tipo: 'prefixado', taxa: { valor: 0, periodo: 'mensal' }, indice: null, diaBase: new Date().getDate(), deflacao: false };
  const selected = (/** @type {boolean} */ on) => (on ? ' selected' : '');
  const types = [['sem-correcao', 'typeNone'], ['prefixado', 'typeFixed'], ['indice', 'typeIndex'], ['indice-taxa', 'typeIndexRate']]
    .map(([value, key]) => `<option value="${value}"${selected(t.tipo === value)}>${tx('debt.conditions.' + key)}</option>`).join('');
  const periods = [['mensal', 'perMonth'], ['anual', 'perYear']]
    .map(([value, key]) => `<option value="${value}"${selected(t.taxa?.periodo === value)}>${tx('debt.conditions.' + key)}</option>`).join('');
  const indexes = _CONDITION_INDEXES.map(key => `<option value="${key}"${selected(t.indice?.chave === key)}>`
    + `${tx('debt.conditions.indexNames.' + key)}</option>`).join('');
  const rate = t.taxa ? _ratioToPercentText(t.taxa.valor) : '';
  return `<p>${tx('debt.conditions.intro')}</p>`
    + _condField('cond-type', 'debt.conditions.type', `<select class="sel" id="cond-type">${types}</select>`)
    + `<div class="cond-row" data-cond-rate>`
    + `<div>${_condField('cond-rate', 'debt.conditions.rate', `<input type="number" id="cond-rate" min="0" step="any" inputmode="decimal" value="${esc(rate)}">`)}</div>`
    + `<div>${_condField('cond-period', 'debt.conditions.period', `<select class="sel" id="cond-period">${periods}</select>`)}</div></div>`
    + `<div class="cond-row" data-cond-index>`
    + `<div>${_condField('cond-index', 'debt.conditions.index', `<select class="sel" id="cond-index">${indexes}</select>`)}</div>`
    + `<div class="cond-field" data-cond-cdi>${_condField('cond-cdi', 'debt.conditions.cdiPercent', `<input type="number" id="cond-cdi" min="1" step="any" inputmode="decimal" value="${esc(t.indice?.percentualCdi ?? 100)}">`)}</div></div>`
    + _condField('cond-day', 'debt.conditions.baseDay', `<input type="number" id="cond-day" min="1" max="31" step="1" inputmode="numeric" value="${esc(t.diaBase)}">`)
    + `<p class="cond-hint">${tx('debt.conditions.baseDayHint')}</p>`
    + `<label for="cond-deflation"><input type="checkbox" id="cond-deflation"${t.deflacao ? ' checked' : ''}> ${tx('debt.conditions.deflation')}</label>`
    + `<p class="cond-hint">${tx('debt.conditions.deflationHint')}</p>`
    + _conditionsSplitHtml(t.separarJuros)
    + `<details class="cond-price"><summary>${tx('debt.conditions.priceTitle')}</summary><div class="cond-row">`
    + `<div>${_condField('cond-financed', 'debt.conditions.financed', '<input type="number" id="cond-financed" min="0" step="0.01" inputmode="decimal">')}</div>`
    + `<div>${_condField('cond-installment', 'debt.conditions.installment', '<input type="number" id="cond-installment" min="0" step="0.01" inputmode="decimal">')}</div>`
    + `<div>${_condField('cond-count', 'debt.conditions.count', '<input type="number" id="cond-count" min="1" step="1" inputmode="numeric">')}</div></div>`
    + `<button type="button" class="btn btn--ghost" data-cond-price>${tx('debt.conditions.calculate')}</button>`
    + `<p class="cond-hint" data-cond-price-out role="status" aria-live="polite"></p></details>`
    + `<div class="stmt-out" role="status" aria-live="polite"></div>`;
}

/** Mostra só os campos que o tipo usa. @param {HTMLDialogElement} dlg */
function _syncConditionsFields(dlg) {
  const type = /** @type {HTMLSelectElement} */ (dlg.querySelector('#cond-type')).value;
  const index = /** @type {HTMLSelectElement} */ (dlg.querySelector('#cond-index')).value;
  /** @type {HTMLElement} */ (dlg.querySelector('[data-cond-rate]')).hidden = !(type === 'prefixado' || type === 'indice-taxa');
  /** @type {HTMLElement} */ (dlg.querySelector('[data-cond-index]')).hidden = !(type === 'indice' || type === 'indice-taxa');
  /** @type {HTMLElement} */ (dlg.querySelector('[data-cond-cdi]')).hidden = index !== 'cdi';
  /** @type {HTMLElement} */ (dlg.querySelector('[data-cond-split]')).hidden = type === 'sem-correcao';
  const split = /** @type {HTMLInputElement} */ (dlg.querySelector('#cond-split'));
  if (!split.dataset.chosen) split.checked = type === 'prefixado';
}

/** Corpo do PUT a partir do formulário. @param {HTMLDialogElement} dlg */
function _conditionsBody(dlg, accountId) {
  const val = (/** @type {string} */ id) => /** @type {HTMLInputElement} */ (dlg.querySelector('#' + id)).value;
  const tipo = val('cond-type');
  const cdi = Number(val('cond-cdi'));
  const split = /** @type {HTMLInputElement} */ (dlg.querySelector('#cond-split'));
  return {
    conta: accountId,
    ...(split.dataset.chosen ? { separarJuros: split.checked } : {}),
    condicoes: {
      tipo,
      taxa: { valor: _percentTextToRatio(val('cond-rate')), periodo: val('cond-period') },
      indice: { chave: val('cond-index'), percentualCdi: cdi },
      diaBase: Number(val('cond-day')),
      deflacao: /** @type {HTMLInputElement} */ (dlg.querySelector('#cond-deflation')).checked,
    },
  };
}

/** @param {HTMLDialogElement} dlg */
function _wireConditionsPrice(dlg) {
  const out = /** @type {HTMLElement} */ (dlg.querySelector('[data-cond-price-out]'));
  const num = (/** @type {string} */ id) => Number(/** @type {HTMLInputElement} */ (dlg.querySelector('#' + id)).value);
  let sequence = 0;
  const edited = () => { sequence++; out.textContent = ''; };
  dlg.addEventListener('input', edited);
  dlg.addEventListener('change', edited);
  dlg.querySelector('[data-cond-price]')?.addEventListener('click', async () => {
    const request = ++sequence;
    out.textContent = '';
    try {
      const data = await _statementReply(await apiFetch('/api/condicoes-divida/taxa-price', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ financiado: num('cond-financed'), parcela: num('cond-installment'), parcelas: num('cond-count') }),
      }));
      if (request !== sequence || !dlg.open) return;
      if (!data?.ok) { out.textContent = data?.error || tr('debt.conditions.priceFailed'); return; }
      /** @type {HTMLInputElement} */ (dlg.querySelector('#cond-rate')).value = _ratioToPercentText(data.taxaMensal);
      /** @type {HTMLSelectElement} */ (dlg.querySelector('#cond-period')).value = 'mensal';
      out.textContent = tr('debt.conditions.priceResult', { rate: CM.conditionRate(data.taxaMensal) });
    } catch {
      if (request === sequence && dlg.open) out.textContent = tr('debt.conditions.priceFailed');
    }
  });
}

/** @param {HTMLDialogElement} dlg @param {string} accountId */
function _wireConditionsDialog(dlg, accountId) {
  const out = /** @type {HTMLElement} */ (dlg.querySelector('.stmt-out'));
  const saveBtn = /** @type {HTMLButtonElement} */ (dlg.querySelector('[data-stmt="save"]'));
  for (const id of ['cond-type', 'cond-index']) dlg.querySelector('#' + id)?.addEventListener('change', () => _syncConditionsFields(dlg));
  dlg.querySelector('#cond-split')?.addEventListener('change', e => {
    /** @type {HTMLInputElement} */ (e.target).dataset.chosen = '1';
  });
  _syncConditionsFields(dlg);
  _wireConditionsPrice(dlg);
  saveBtn.addEventListener('click', async () => {
    saveBtn.disabled = true;
    out.textContent = tr('debt.conditions.saving');
    try {
      const data = await _statementReply(await apiFetch('/api/condicoes-divida', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(_conditionsBody(dlg, accountId)),
      }));
      if (!data) return;
      if (!data.ok) { out.textContent = tr('debt.conditions.failed', { detail: data.error || '' }); return; }
      dlg.close();
      showToast(tr('debt.conditions.saved'), 'success');
      loadContas(viewMonth);
    } catch (e) {
      out.textContent = tr('debt.conditions.failed', { detail: /** @type {Error} */ (e).message });
    } finally { saveBtn.disabled = false; }
  });
}

/** @param {string} accountId @param {string} name @param {string} termsJson @param {Element|null} opener */
function _openConditionsDialog(accountId, name, termsJson, opener) {
  openStatementDialog({
    title: tr('debt.conditions.title'), titleId: 'cond-title', subtitle: name, opener,
    bodyHtml: _conditionsFormHtml(termsJson ? JSON.parse(termsJson) : null),
    actions: [
      { key: 'save', label: tr('debt.conditions.save'), primary: true },
      { key: 'cancel', label: tr('debt.conditions.cancel') },
    ],
    wire: dlg => _wireConditionsDialog(dlg, accountId),
  });
}

// ─── ATUALIZAR O FGTS PELO EXTRATO (PDF) ─────────────────────────────────────
// Mesmo diálogo do extrato da dívida, com duas escolhas a mais: a data do saldo de abertura
// (primeira importação) e o saldo do app FGTS (opcional). "Recalcular" refaz a prévia sem
// chamar o LLM; "aplicar" envia o identificador da prévia que o servidor revalida.

/** @param {any} data */
function _fgtsErrorHtml(data) {
  return statementErrorHtml(CM.fgtsErrorView(data), tr('fgts.upload.readJson'));
}

/** @param {any} plan */
function _fgtsPreviewHtml(plan) {
  const v = CM.fgtsPreviewView(plan);
  const rows = v.balances.map(/** @param {{label: string, value: string}} r */ r =>
    `<div><dt>${esc(r.label)}</dt><dd class="prv">${esc(r.value)}</dd></div>`).join('');
  const opening = v.opening ? `<div class="stmt-opening"><p><strong>${esc(tx('fgts.upload.opening', { date: fmtDayMonth(v.opening.date) }))}</strong></p>`
    + `<dl class="stmt-preview">${v.opening.rows.map(/** @param {{label: string, value: string}} r */ r =>
      `<div><dt>${esc(r.label)}</dt><dd class="prv">${esc(r.value)}</dd></div>`).join('')}</dl>`
    + `<label for="fgts-opening">${tx('fgts.upload.openingDate')}</label>`
    + `<input type="date" id="fgts-opening" data-fgts-opening value="${esc(v.opening.date)}"></div>` : '';
  const pending = v.pending.length
    ? `<ul class="stmt-pending">${v.pending.map(/** @param {string} p */ p => `<li class="prv">${esc(p)}</li>`).join('')}</ul>`
    : `<p class="stmt-note">${tx('fgts.upload.pendingNone')}</p>`;
  const transfers = v.transfers.length
    ? `<fieldset class="stmt-transfers"><legend>${tx('fgts.upload.entriesTitle')}</legend>`
      + v.transfers.map(/** @param {{key: string, checked: boolean, label: string}} x */ x =>
        `<label><input type="checkbox" data-fgts-transfer="${esc(x.key)}"${x.checked ? ' checked' : ''}> ${esc(x.label)}</label>`).join('')
      + `<p class="stmt-note">${tx('fgts.upload.transferHint')}</p></fieldset>` : '';
  const entries = v.entries.length
    ? `<ul class="stmt-entries">${v.entries.map(/** @param {string} e */ e => `<li class="prv">${esc(e)}</li>`).join('')}</ul>`
    : `<p class="stmt-note">${tx('fgts.upload.entryNone')}</p>`;
  return `<h3>${tx('fgts.upload.previewTitle')}</h3><p class="stmt-note">${esc(v.emission)}</p>`
    + `<dl class="stmt-preview">${rows}</dl>${opening}`
    + `<label for="fgts-app">${tx('fgts.upload.appBalance')}</label>`
    + `<button type="button" class="btn btn--ghost fgts-app-edit" data-fgts="edit-balance" aria-controls="fgts-app">`
    + `${tx('fgts.upload.editBalance')} <span class="prv">${esc(v.appBalanceText)}</span></button>`
    + `<input type="text" id="fgts-app" data-fgts-app inputmode="decimal" autocomplete="off" value="${esc(v.appBalanceText)}">`
    + `<p class="stmt-note">${tx('fgts.upload.appBalanceHint')}</p>`
    + `<p><button type="button" class="btn btn--ghost" data-fgts="recalc">${tx('fgts.upload.recalc')}</button></p>`
    + `<h4>${tx('fgts.upload.pendingTitle')}</h4>${pending}${transfers}`
    + `<h4>${tx('fgts.upload.entriesTitle')}</h4>${entries}`
    + (v.appAdjustment ? `<p class="stmt-note">${esc(v.appAdjustment)}</p>` : '')
    + (v.unreconciled ? `<p class="stmt-note stmt-warning">${esc(v.unreconciled)}</p>` : '');
}

/** Escolhas do usuário no diálogo. Vazio no saldo do app = não informar; texto inválido = erro.
 * @param {HTMLDialogElement} dlg */
function _fgtsOptions(dlg) {
  /** @type {Record<string, any>} */ const options = {};
  const abertura = /** @type {HTMLInputElement|null} */ (dlg.querySelector('[data-fgts-opening]'));
  if (abertura?.value) options.abertura = abertura.value;
  const app = /** @type {HTMLInputElement|null} */ (dlg.querySelector('[data-fgts-app]'));
  const parsed = CM.parseMoneyInput(app?.value ?? '');
  if (!parsed.ok) return { error: tr('fgts.upload.invalidAmount') };
  if (parsed.cents != null) options.saldoApp = parsed.cents;
  /** @type {Record<string, boolean>} */ const transfers = {};
  dlg.querySelectorAll('[data-fgts-transfer]').forEach(/** @param {Element} el */ el => {
    transfers[el.getAttribute('data-fgts-transfer') || ''] = /** @type {HTMLInputElement} */ (el).checked;
  });
  options.transfers = transfers;
  return { options };
}

/** @param {string} accountId @param {string} name @param {Element|null} opener */
function _openFgtsDialog(accountId, name, opener) {
  openStatementDialog({
    title: tr('fgts.upload.title'),
    titleId: 'fgts-title',
    subtitle: name,
    opener,
    actionAttr: 'data-fgts',
    bodyHtml: `<p>${tx('fgts.upload.intro')}</p>`
      + `<label for="fgts-file">${tx('fgts.upload.file')}</label>`
      + `<input type="file" id="fgts-file" accept="application/pdf">`
      + `<div data-fgts-status role="status" aria-live="polite"></div><div class="stmt-out"></div>`,
    actions: [
      { key: 'read', label: tr('fgts.upload.read'), primary: true },
      { key: 'confirm', label: tr('fgts.upload.confirm'), primary: true, hidden: true },
      { key: 'cancel', label: tr('fgts.upload.cancel') },
    ],
    wire: dlg => _wireFgtsDialog(dlg, accountId),
  });
}

/** @param {HTMLDialogElement} dlg @param {string} accountId */
function _wireFgtsDialog(dlg, accountId) {
  const out = /** @type {HTMLElement} */ (dlg.querySelector('.stmt-out'));
  const readBtn = /** @type {HTMLButtonElement} */ (dlg.querySelector('[data-fgts="read"]'));
  const confirmBtn = /** @type {HTMLButtonElement} */ (dlg.querySelector('[data-fgts="confirm"]'));
  const input = /** @type {HTMLInputElement} */ (dlg.querySelector('#fgts-file'));
  const status = /** @type {HTMLElement} */ (dlg.querySelector('[data-fgts-status]'));
  /** @type {any} */ let statement = null;
  let previewId = '';
  let readSeq = 0;
  let applying = false;
  const invalidate = () => { previewId = ''; confirmBtn.hidden = true; };
  const preview = async (/** @type {string} */ url, /** @type {RequestInit} */ request) => {
    const seq = ++readSeq;
    invalidate();
    readBtn.disabled = true;
    status.textContent = tr('fgts.upload.reading');
    try {
      const data = await _statementReply(await apiFetch(url, request));
      if (!data || seq !== readSeq || !dlg.open) return;
      if (!data.ok) { status.innerHTML = _fgtsErrorHtml(data); return; }
      statement = data.statement;
      out.innerHTML = _fgtsPreviewHtml(data.plan);
      previewId = data.canApply ? data.previewId : '';
      confirmBtn.hidden = !previewId;
      status.textContent = '';
    } catch (e) {
      if (seq === readSeq) status.innerHTML = _fgtsErrorHtml({ error: /** @type {Error} */ (e).message });
    } finally { if (seq === readSeq) readBtn.disabled = false; }
  };
  const edited = () => { readSeq++; invalidate(); readBtn.disabled = false; status.textContent = ''; };
  out.addEventListener('input', edited);
  out.addEventListener('change', edited);
  out.addEventListener('click', (/** @type {Event} */ e) => {
    const target = /** @type {Element} */ (e.target);
    if (target.closest('[data-fgts="edit-balance"]')) {
      const editor = /** @type {HTMLInputElement} */ (out.querySelector('#fgts-app'));
      editor.dataset.revealed = '';
      editor.focus();
    }
    if (!statement || !target.closest('[data-fgts="recalc"]')) return;
    const choice = _fgtsOptions(dlg);
    if (choice.error) { status.textContent = choice.error; return; }
    void preview('/api/fgts-extrato/recalcular', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conta: accountId, statement, ...choice.options }),
    });
  });
  input.addEventListener('change', () => { edited(); statement = null; out.textContent = ''; });
  readBtn.addEventListener('click', () => {
    const file = input.files?.[0];
    if (!file) { status.textContent = tr('fgts.upload.noFile'); return; }
    statement = null;
    out.textContent = '';
    void preview('/api/fgts-extrato/previsualizar?conta=' + encodeURIComponent(accountId),
      { method: 'POST', headers: { 'Content-Type': 'application/pdf' }, body: file });
  });
  confirmBtn.addEventListener('click', async () => {
    if (!previewId || applying) return;
    applying = true;
    const body = JSON.stringify({ conta: accountId, previewId });
    invalidate();
    input.disabled = readBtn.disabled = out.inert = true;
    status.textContent = tr('fgts.upload.applying');
    try {
      const data = await _statementReply(await apiFetch('/api/fgts-extrato/aplicar', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body,
      }));
      if (!data) return;
      if (!data.ok) { status.innerHTML = _fgtsErrorHtml(data); return; }
      dlg.close();
      if (data.reloadPending) showToast(tr('fgts.upload.appliedReloadPending'), 'warning', 6000);
      else showToast(tr('fgts.upload.applied'), 'success');
      loadContas(viewMonth);
    } catch (e) {
      status.innerHTML = _fgtsErrorHtml({ error: /** @type {Error} */ (e).message });
    } finally { applying = input.disabled = readBtn.disabled = out.inert = false; }
  });
}

/** Quantidade, total e o que falta, visíveis com a seção recolhida.
 * @param {{count: string, total: string|null, partial: string|null}} s @param {string} tip */
function _sectionSummaryHtml(s, tip) {
  const total = s.total === null ? '' : ` · <b class="prv">${esc(s.total)}</b>`;
  const partial = s.partial ? ` · ${esc(s.partial)}` : '';
  return `<span class="acct-sec-sum" data-tooltip="${esc(tip)}">${esc(s.count)}${total}${partial}</span>`;
}

/** Bloco colapsável de uma seção expositiva (FGTS/Dívidas/Investimentos). O título é
 * o header lido pela delegação de `initCollapsibles`. A seção nasce recolhida; a escolha
 * do usuário fica por aparelho em `data-dobra` (web/dobras.js). `listHtml` é o miolo pronto.
 * `tagHtml` (opcional) entra no título, depois do nome — o selo fica visível com
 * a seção recolhida. `summary` é a quantidade e o total da seção.
 * @param {string} title @param {string} bodyId @param {string} listCls @param {string} listHtml
 * @param {{dobra: string, tagHtml?: string, summaryTip: string,
 *   summary: {count: string, total: string|null, partial: string|null}}} opts */
function _collapsibleSectionHtml(title, bodyId, listCls, listHtml, { dobra, tagHtml = '', summary, summaryTip }) {
  return `<div class="acct-sec" data-dobra-container>`
    + `<h2 class="acct-section-heading"><button type="button" class="sec-title acct-sec-hd" aria-expanded="false"`
    + ` data-dobra="${esc(dobra)}" data-dobra-padrao="fechado"`
    + ` aria-controls="${esc(bodyId)}">${esc(title)}${tagHtml}${_sectionSummaryHtml(summary, summaryTip)}`
    + `<svg class="chev" aria-hidden="true"><use href="#chev-icon"/></svg></button></h2>`
    + `<div class="acct-sec-body" id="${esc(bodyId)}" aria-hidden="true">`
    + `<div class="${esc(listCls)}">${listHtml}</div></div></div>`;
}

/** Cartão de uma conta `papel: fgts` com o saldo, a data do último extrato e a ação de upload.
 * @param {any} a conta ilíquida do payload */
function _fgtsCardHtml(a) {
  const v = CM.fgtsCardView(a);
  const stale = v.stale
    ? `<p class="acct-limit-stale"><svg width="12" height="12" fill="none" aria-hidden="true">`
      + `<use href="#icon-warn"/></svg> ${esc(v.stale)}</p>` : '';
  const action = _data?.isCurrentMonth
    ? `<p class="acct-debt-suggest"><button type="button" class="btn btn--ghost btn--action" data-fgts-upload`
      + ` data-account-id="${esc(a.id)}" data-account-name="${esc(a.name)}">${esc(v.action)}</button></p>` : '';
  return `<section class="card acct-fgts" aria-label="${esc(v.title)}" data-fgts-account="${esc(a.id)}">
    <div class="acct-bill-hd"><h3 class="acct-card-title">${esc(v.title)}</h3></div>
    <div class="acct-limit-grid" style="--cells:2">
      <div><span>${tx('fgts.balance')}</span><strong class="prv">${esc(v.balance)}</strong></div>
      <div><span data-tooltip="${tx('fgts.statementTip')}">${tx('fgts.statementLabel')}</span><strong>${esc(v.statement)}</strong></div>
    </div>
    <p class="acct-limit-source">${esc(v.lastEntry)}</p>${stale}${action}
  </section>`;
}

/** Seção FGTS da página Contas: só as contas `papel: fgts` do retrato do mês. */
function renderFgts() {
  if (!cntFgts) return;
  const contas = (_data?.accounts?.illiquid || []).filter((/** @type {any} */ a) => a.papel === 'fgts');
  if (!contas.length) { cntFgts.innerHTML = ''; return; }
  cntFgts.innerHTML = _collapsibleSectionHtml(tr('fgts.title'), 'acct-fgts-body', 'acct-fgts-list',
    contas.map(_fgtsCardHtml).join(''),
    { dobra: 'contas.fgts', summary: CM.fgtsSectionSummary(contas), summaryTip: tr('sections.fgtsTip') });
  initScrollShadow(cntFgts);
}

/** @param {{cards?: any[], unlinked?: any[]}|null} debts @param {any} ind @param {boolean} unavailable */
function renderDebts(debts, ind, unavailable) {
  if (!cntDebts) return;
  const cards = debts?.cards || [];
  const unlinked = debts?.unlinked || [];
  const debtHtml = unavailable
    ? `<section><h2>${tx('debt.title')}</h2><p role="status">${tx('debt.loadFailed')}</p>`
      + `<button id="acct-debt-retry" type="button" class="btn btn--ghost">${esc(context.t('common:actions.retry'))}</button></section>`
    : cards.length || unlinked.length
    ? _collapsibleSectionHtml(tr('debt.title'), 'acct-debt-body', 'acct-debt-list',
      cards.map(c => _debtCardHtml(c, ind)).join('') + unlinked.map(_unlinkedDebtHtml).join(''),
      { dobra: 'contas.dividas', summary: CM.debtSectionSummary(cards, unlinked), summaryTip: tr('sections.debtTip') })
    : '';
  cntDebts.innerHTML = debtHtml;
  if (debtHtml) initScrollShadow(cntDebts);
}

/** @param {string} actualAccountId @param {string} dividaId */
async function _confirmDebtLink(actualAccountId, dividaId) {
  try {
    const r = await apiFetch('/api/debt-link', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ actualAccountId, dividaId }),
    });
    if (!r) { return; }
    const data = await r.json();
    if (!data.ok) throw new Error(CM.responseError(data, r.status));
    showToast(tr('links.saved'), 'success');
    loadContas(viewMonth);
  } catch (e) {
    showToast(tr('links.saveFailed', { detail: e.message }), 'error');
  }
}

/** Botão de vínculo. `data-action` é o que a delegação lê para decidir entre
 * `link` e `unlink` — o mesmo `data-invest-link` marca os dois, para o
 * `closest()` continuar sendo um só.
 * @param {string} accountId @param {string} itemId
 * @param {'link'|'unlink'} action @param {string} labelHtml */
function _investLinkBtn(accountId, itemId, action, labelHtml) {
  const cls = action === 'unlink' ? 'btn btn--ghost btn--action' : 'btn btn--ghost';
  return `<button type="button" class="${cls}" data-invest-link data-action="${action}"`
    + ` data-account-id="${esc(accountId)}" data-item-id="${esc(itemId)}">${labelHtml}</button>`;
}

/** Nome do item na página Contas; o apelido vem no institutionName e o MeuPluggy sem contas ganha o rótulo localizado. */
function _investmentItemLabel(item) {
  const nome = item.institutionName || item.id;
  return nome === 'MeuPluggy' ? tr('links.investmentsOnlyName') : CM.institutionName(nome);
}

/**
 * Vínculos da conta: os itens já ligados (com ação de desfazer) e os do
 * catálogo ainda livres (com ação de ligar). Aparece em TODO estado — uma
 * conta agrega vários itens Pluggy ao longo do tempo, e limitar os botões ao
 * estado inicial deixaria o segundo item sem porta de entrada e nenhum
 * vínculo com porta de saída.
 * @param {any} v
 */
function _investmentLinksHtml(v) {
  const linked = (v.linkedItems || []).map(item =>
    `<span class="acct-invest-link">${esc(_investmentItemLabel(item))} `
    + _investLinkBtn(v.accountId, item.id, 'unlink', tr('links.unlink')) + '</span>').join(' ');
  // O item sugerido fica à vista; os demais candidatos vão para um expansor.
  // Com todos os candidatos sempre abertos, cada cartão gastava ~200px no
  // telefone para uma escolha que se faz uma vez.
  const candidates = v.candidateItems || [];
  const btn = item => _investLinkBtn(v.accountId, item.id, 'link',
    `${item.suggested ? '<b>' : ''}${esc(_investmentItemLabel(item))}${item.suggested ? '</b>' : ''}`);
  const outrosItens = candidates.filter(item => !item.suggested);
  const sugeridos = candidates.filter(item => item.suggested).map(btn).join(' ');
  const outros = outrosItens.map(btn).join(' ');

  const linhas = [];
  if (linked) linhas.push(`<p class="acct-debt-suggest">${tx('links.linkedItems')} ${linked}</p>`);
  if (sugeridos) linhas.push(`<p class="acct-debt-suggest">${tx('links.linkItemLabel')} ${sugeridos}</p>`);
  if (outros) {
    const rotulo = sugeridos || linked ? tr('links.otherItem') : tr('links.item');
    linhas.push(`<details class="acct-invest-more" data-dobra="contas.investimentos.${esc(v.accountId)}.outros"><summary>${rotulo} (${outrosItens.length})</summary>`
      + `<p class="acct-debt-suggest">${outros}</p></details>`);
  }
  return linhas.join('');
}

/** Selo de conciliado: diferença diferente de zero aparece, e o tooltip diz a tolerância.
 * @param {any} v */
function _reconciledPillHtml(v) {
  const text = v.diffCents
    ? tr('investments.reconciledDiff', { value: fmtSigned(v.diffCents, { plus: true }) })
    : tr('investments.reconciled');
  const tip = tr('investments.toleranceTip', { value: fmtBRL(v.toleranceCents) });
  return `<span class="pill pill--ok" data-tooltip="${esc(tip)}" tabindex="0">${esc(text)}</span>`;
}

/**
 * Um card de conta investimento/reserva com estado de reconciliação.
 * `no-link`/`awaiting-sync` não têm selo (nada para reconciliar ainda);
 * `partial-sync` avisa que falta coletar algum item (não reconcilia);
 * `ledger-unavailable` mostra "sem dado do razão" sem culpar a Pluggy.
 * @param {any} v
 */
function _investmentCardHtml(v, ind) {
  const seloPorEstado = {
    // fmtSigned, nunca Math.abs: subtotal ABAIXO do razão é uma diferença
    // negativa, e o valor absoluto afirmaria o oposto do que aconteceu.
    divergent: `<span class="pill pill--warn">${tx('investments.divergent', { value: fmtSigned(v.diffCents) })}</span>`,
    'ledger-unavailable': `<span class="pill pill--mute">${tx('investments.noLedger')}</span>`,
    'partial-sync': `<span class="pill pill--warn">${tx('investments.partialSync')}</span>`,
  };
  const selo = v.state === 'reconciled' ? _reconciledPillHtml(v) : seloPorEstado[v.state] || '';
  // Só a Reserva veste o chip de CDI: é a conta cuja liquidez o CDI referencia
  // (decisão de 19/09/2026). Investimentos = ações, sem taxa.
  const chip = v.papel === 'reserva' ? CM.cdiIndicatorChip(ind) : '';

  let corpo;
  if (v.state === 'no-link') {
    const falta = v.candidateItems?.length ? 'investments.noLink' : 'investments.noItem';
    corpo = `<p class="acct-limit-source">${tx(falta)}</p>`;
  } else if (v.state === 'awaiting-sync') {
    corpo = `<p class="acct-limit-source">${tx('investments.awaiting')}</p>`;
  } else {
    const cel = (rotulo, cents) =>
      `<div><span>${rotulo}</span><strong class="prv">${cents != null ? fmtBRL(cents) : '—'}</strong></div>`;
    // O razão vai na grade ao lado do subtotal: a diferença sozinha esconde os
    // dois números de que ela saiu, e é com eles que o usuário decide de que
    // lado está o erro. Mesma clareza do alerta que a pipeline manda.
    // "Sem liquidez informada" só some quando é ZERO — omitir um valor não-nulo
    // faria as células somarem menos que o subtotal, e o leitor concluiria que
    // o resto está disponível, que é exatamente a presunção que o domínio evita.
    const celulas = [
      cel(tr('investments.subtotal'), v.subtotalCents),
      cel(tr('investments.ledger'), v.ledgerCents),
      cel(tr('investments.available'), v.availableTodayCents),
      cel(tr('investments.locked'), v.lockedCents),
    ];
    if (v.unknownLiquidityCents) celulas.push(cel(tr('investments.unknownLiquidity'), v.unknownLiquidityCents));
    const bloqueio = v.lockedUntil
      ? `<p class="acct-limit-source">${tx('investments.lockedUntil', { date: fmtDayMonth(v.lockedUntil) })}</p>` : '';
    // A contagem vai para o CSS: com `repeat(3, …)` fixo, as quatro células de
    // investimento deixavam a quarta sozinha numa faixa própria, e metade da
    // linha vazia dentro do card (F16 da revisão de design de 09/2026).
    const vazio = v.positionCount === 0
      ? `<p class="acct-limit-source">${tx('investments.noActive')}</p>` : '';
    corpo = `<div class="acct-limit-grid" style="--cells:${celulas.length}">${celulas.join('')}</div>${bloqueio}${vazio}`
      + `<p class="acct-limit-source">${tx('investments.source', { count: v.positionCount ?? 0, updated: v.updatedAt ? tr('investments.updated', { date: fmtDayMonth(v.updatedAt) }) : '' })}</p>`;
  }

  // O papel decide o rótulo ARIA, não só o chip de CDI acima: sem isto, o
  // card de Reserva herdava "Investimento" do card de Investimento vizinho, e
  // um leitor de tela anunciava duas regiões com o mesmo nome, sem
  // distinguir qual é qual (achado no teste de integração Docker, 2026-09-23).
  const rotuloAria = v.papel === 'reserva' ? tr('investments.reserve') : tr('investments.investment');
  return `<section class="card acct-invest" aria-label="${rotuloAria}">
    <p class="acct-bill-hd"><span class="acct-card-title trunc">${esc(v.rotulo)}</span>${chip}${selo}</p>
    ${corpo}${_investmentLinksHtml(v)}
  </section>`;
}

function renderInvestments(investments, ind) {
  if (!cntInvestments) return;
  if (!investments || !investments.length) { cntInvestments.innerHTML = ''; return; }
  // Beta: a posição de Investimentos e Reserva vem da Pluggy, cuja leitura de
  // investimentos ainda está em teste. O selo fica no título (visível com a seção
  // recolhida) e a ressalva, escrita, abre a lista — tooltip não chega ao toque.
  const tag = '<span class="beta-tag">Beta</span>';
  const note = `<p class="acct-beta-note text-note">${tx('investments.beta')}</p>`;
  cntInvestments.innerHTML = _collapsibleSectionHtml(tr('types.investment'), 'acct-invest-body', 'acct-invest-list',
    note + investments.map(v => _investmentCardHtml(v, ind)).join(''), { dobra: 'contas.investimentos', tagHtml: tag,
      summary: CM.investmentSectionSummary(investments), summaryTip: tr('sections.investmentTip') });
}

/** @param {string} actualAccountId @param {string} itemId @param {'link'|'unlink'} action */
async function _confirmInvestmentLink(actualAccountId, itemId, action) {
  try {
    const r = await apiFetch('/api/investment-link', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ actualAccountId, itemId, action }),
    });
    if (!r) { return; }
    const data = await r.json();
    if (!data.ok) throw new Error(CM.responseError(data, r.status));
    showToast(action === 'unlink' ? tr('links.removed') : tr('links.saved'), 'success');
    loadContas(viewMonth);
  } catch (e) {
    showToast(tr(action === 'unlink' ? 'links.removeFailed' : 'links.saveFailed', { detail: e.message }), 'error');
  }
}

/** @param {ContasData['accounts']} accounts
 * @param {ContasData['netWorthHistory']} netWorthHistory @param {ContasData['ptax']} ptax */
function renderHead(accounts, netWorthHistory, ptax) {
  if (!cntHead) return;
  const rate = ptax && validPtax(ptax.value) ? ptax.value : null;
  const patrimonio = liveNetWorth(accounts, rate);

  // Contexto traz só o que NÃO tem seção dona. Os totais por grupo ("no
  // orçamento", "fora", "no exterior") já são headers da lista logo abaixo —
  // repeti-los aqui era o mesmo número duas vezes na mesma tela.
  const anterior = (netWorthHistory || {})[prevMonth(viewMonth)] ?? null;
  // Mês em andamento conta desde o fechamento anterior; mês fechado é o mês.
  const variacao = anterior == null ? null
    : `<b>${esc(fmtSigned(patrimonio - anterior, { plus: true }))}</b>`;
  const ctx = [];
  if (variacao != null) {
    ctx.push(viewMonth === todayMonth()
      ? tr('head.since', { value: variacao, month: esc(monthLabel(prevMonth(viewMonth), 'long')) })
      : tr('head.month', { value: variacao }));
  }
  // As contas no exterior entram na soma convertidas pela PTAX (mesma conta de
  // `liveNetWorth`); sem cotação ficam de fora e o aviso "fora do total" fica.
  const exterior = netWorthParts(accounts, rate);
  if (exterior.usdCount) {
    const value = esc(fmtSignedUSD(exterior.usd));
    ctx.push(exterior.usdBRL == null
      ? tr('head.exterior', { value })
      : tr('head.exteriorConverted', { value, brl: esc(fmtSigned(exterior.usdBRL)), rate: esc(fmtPtax(rate)) }));
  }
  const ctxHtml = ctx.join(' · ');

  // Sem juízo: patrimônio positivo não é notícia nem decisão, e uma borda
  // colorida permanente vira decoração.
  mountPageHead(cntHead, {
    label: tr('head.label'),
    value: fmtSigned(patrimonio),
    // Mês fechado lê o retrato do fechamento (o mesmo de Relatórios e do e-mail
    // Executivo): o que se sabia no último sync do mês, com a dívida parcelada
    // da época; o que foi importado depois fica no mês em que chegou.
    tooltip: CM.netWorthTip({
      period: monthLabel(viewMonth, 'long'), current: viewMonth === todayMonth(),
      accounts, netWorth: patrimonio, payrollReference: _data?.payrollReference, ptax: rate ? ptax : null,
    }),
    ctxHtml,
    judgment: null,
  });
}

// ─── Event delegation (set up in initContas, survives re-renders) ────────────

/** Cliques da seção Dívidas: extrato, condições do contrato e vínculo sugerido. @param {Event} e */
function _onDebtsClick(e) {
  const target = /** @type {Element} */ (e.target);
  if (target.closest('#acct-debt-retry')) { loadContas(viewMonth); return; }
  const upload = target.closest('[data-statement-upload]');
  if (upload) {
    _openStatementDialog(upload.getAttribute('data-account-id') || '', upload.getAttribute('data-account-name') || '', upload);
    return;
  }
  const past = target.closest('[data-split-past]');
  if (past) {
    _openSplitPastDialog(past.getAttribute('data-account-id') || '', past.getAttribute('data-account-name') || '', past);
    return;
  }
  const conditions = target.closest('[data-conditions-edit]');
  if (conditions) {
    _openConditionsDialog(conditions.getAttribute('data-account-id') || '', conditions.getAttribute('data-account-name') || '',
      conditions.getAttribute('data-conditions') || '', conditions);
    return;
  }
  const btn = target.closest('[data-debt-confirm]');
  if (!btn) return;
  _confirmDebtLink(
    /** @type {string} */ (btn.getAttribute('data-account-id')),
    /** @type {string} */ (btn.getAttribute('data-divida-id')),
  );
}

function setupContasDelegation() {
  initCollapsibles(cntAccounts, {
    once: 'contasDelegated',
    toggles: [
      { header: '.acct-toggle', container: '.acct-row' },
      { header: '.cat-hdr', container: '.cat-group' },
    ],
    expandAll: { button: '.sec-expand-all', container: '.cat-group' },
  });
  // Dívidas e Investimentos: seções expositivas recolhíveis, cada uma dona do
  // próprio header. Raiz própria porque o conteúdo é remontado a cada mês.
  for (const sec of [cntFgts, cntDebts, cntInvestments]) {
    initCollapsibles(sec, {
      once: 'secDelegated',
      toggles: [{ header: '.acct-sec-hd', container: '.acct-sec' }],
    });
  }
  if (cntAttention.dataset.attnDelegated !== 'true') {
    cntAttention.dataset.attnDelegated = 'true';
    cntAttention.addEventListener('click', function (e) {
      const target = /** @type {Element} */ (e.target);
      const goto = target.closest('[data-goto-account]');
      if (goto) {
        _gotoAccount(goto.getAttribute('data-goto-account') || '', goto.hasAttribute('data-goto-panel'));
        return;
      }
      const header = target.closest('.acct-attn-hdr');
      const banner = header ? header.closest('.acct-attn') : null;
      if (header && banner) {
        setCollapsibleOpen(header, banner, header.getAttribute('aria-expanded') !== 'true', { panelHidden: true });
      }
    });
  }
  if (cntAccounts.dataset.favDelegated === 'true') return;
  cntAccounts.dataset.favDelegated = 'true';
  cntAccounts.addEventListener('click', function (e) {
    const tab = /** @type {Element} */ (e.target).closest('.viewtab');
    if (tab) {
      const next = /** @type {'fav'|'all'} */ (tab.getAttribute('data-view'));
      if (next && next !== _view) { _view = next; _renderAccountsWithFocus(); }
      return;
    }
    const star = /** @type {Element} */ (e.target).closest('.acct-star');
    if (star) { _toggleFavorite(star); return; }
    const more = /** @type {Element} */ (e.target).closest('[data-more-account]');
    if (more) { _revealMoreTransactions(/** @type {HTMLButtonElement} */ (more)); return; }
    const sync = /** @type {Element} */ (e.target).closest('.acct-sync');
    if (sync) {
      const id = sync.getAttribute('data-sync-id') || '';
      const acc = _accountById(id);
      window.AppActions.accountSync(id, acc?.name || tr('accountFallback'), /** @type {HTMLElement} */ (sync));
    }
  });
  if (cntDebts && cntDebts.dataset.debtDelegated !== 'true') {
    cntDebts.dataset.debtDelegated = 'true';
    cntDebts.addEventListener('click', _onDebtsClick);
    cntDebts.addEventListener('change', function (e) {
      const split = /** @type {HTMLInputElement|null} */ (/** @type {Element} */ (e.target).closest('[data-statement-split]'));
      if (split) { _saveStatementSplit(split); return; }
      const sel = /** @type {HTMLSelectElement|null} */ (/** @type {Element} */ (e.target).closest('[data-debt-select]'));
      if (sel && sel.value) _confirmDebtLink(sel.value, /** @type {string} */ (sel.getAttribute('data-divida-id')));
    });
  }
  if (cntFgts && cntFgts.dataset.fgtsDelegated !== 'true') {
    cntFgts.dataset.fgtsDelegated = 'true';
    cntFgts.addEventListener('click', function (e) {
      const btn = /** @type {Element} */ (e.target).closest('[data-fgts-upload]');
      if (!btn) return;
      _openFgtsDialog(
        /** @type {string} */ (btn.getAttribute('data-account-id')),
        /** @type {string} */ (btn.getAttribute('data-account-name')),
        btn,
      );
    });
  }
  if (cntInvestments && cntInvestments.dataset.investDelegated !== 'true') {
    cntInvestments.dataset.investDelegated = 'true';
    cntInvestments.addEventListener('click', function (e) {
      const btn = /** @type {Element} */ (e.target).closest('[data-invest-link]');
      if (!btn) return;
      _confirmInvestmentLink(
        /** @type {string} */ (btn.getAttribute('data-account-id')),
        /** @type {string} */ (btn.getAttribute('data-item-id')),
        btn.getAttribute('data-action') === 'unlink' ? 'unlink' : 'link',
      );
    });
  }
}

// ─── FAVORITAS ───────────────────────────────────────────────────────────────

/** @param {Element} btn @param {boolean} on */
function _paintStar(btn, on) {
  btn.classList.toggle('acct-star--on', on);
  btn.setAttribute('aria-pressed', String(on));
  const name = btn.getAttribute('data-account-name') || '';
  btn.setAttribute('aria-label', on ? tr('favorites.remove', { name }) : tr('favorites.add', { name }));
}

/** @param {Element} btn */
async function _toggleFavorite(btn) {
  const id = btn.getAttribute('data-fav-id');
  const wasOn = btn.getAttribute('aria-pressed') === 'true';
  if (!id) return;
  // Otimista: a estrela responde ao toque na hora e volta atrás se o servidor
  // recusar — estrela pintada sobre POST que falhou mente sobre o que está
  // salvo, e o usuário só descobriria no outro aparelho.
  _paintStar(btn, !wasOn);
  const hadFavorites = CM.splitFavorites(_data?.accounts, _favorites).hasFavorites;
  try {
    const r = await apiFetch('/api/account-favorite', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, favorite: !wasOn }),
    });
    if (!r) { return; }
    const data = await r.json();
    if (!data.ok) throw new Error(CM.responseError(data, r.status));
    _favorites = data.favorites;
    // Re-render só quando as abas entram ou saem de cena: marcar a segunda
    // favorita não pode fechar os extratos que o usuário abriu na lista.
    if (hadFavorites !== CM.splitFavorites(_data?.accounts, _favorites).hasFavorites) renderAccounts();
  } catch (e) {
    _paintStar(btn, wasOn);
    showToast(tr('favorites.failed', { detail: e.message }), 'error');
  }
}

/** @param {'fav'|'all'} view */
function _tabsHtml(view) {
  return ['fav', 'all'].map(key => `<button type="button" class="viewtab" data-view="${key}"`
    + ` aria-pressed="${String(key === view)}">${key === 'fav' ? tr('favorites.tab') : tr('all')}</button>`).join('');
}

/**
 * Faixa de estado da linha da conta: barra de uso do limite e selos (limite,
 * dívida desatualizada). Barra e selo são a mesma leitura e ficam lado a lado.
 * @param {any} account @param {any} financial resultado de `accountFinancialSummary`
 * @returns {string} '' quando não há barra nem selo
 */
function _acctStatusHtml(account, financial) {
  const tierCss = _tierCss(financial.tier);
  const debtFresh = CM.debtFreshnessBadge(account);
  const badgeHtml = (financial.kind !== 'none'
    ? `<span class="acct-flag acct-flag--${tierCss}"${financial.badgeTooltip
      ? ` data-tooltip="${esc(financial.badgeTooltip)}"` : ''}>${esc(financial.badge)}</span>`
    : '')
    + (debtFresh
      ? `<span class="acct-flag acct-flag--warn" data-tooltip="${esc(debtFresh.detail)}"`
        + ` aria-label="${esc(`${debtFresh.badge}: ${debtFresh.detail}`)}">${esc(debtFresh.badge)}</span>`
      : '');
  const meterHtml = financial.meterPct != null
    ? `<div class="meter od-meter"><div class="meter-fill od-meter__fill od-meter__fill--${tierCss}"`
      + ` style="--meter-pct:${financial.meterPct}%"></div></div>`
    : '';
  return meterHtml || badgeHtml ? `<div class="acct-status">${meterHtml}${badgeHtml}</div>` : '';
}

/** Botão de sync seletivo — só para contas Pluggy configuradas e ligadas
 * (`a.pluggySync`). `data-nocollapse` pela mesma razão da estrela: as duas
 * delegações vivem no mesmo #cnt-accounts.
 * @param {string} id @param {string} name */
function _syncBtnHtml(id, name) {
  return `<button type="button" class="acct-sync" data-nocollapse`
    + ` data-sync-id="${esc(id)}" aria-label="${tx('sync', { name })}">`
    + '<svg width="14" height="14" aria-hidden="true"><use href="#icon-sync"/></svg></button>';
}

/** @param {string} id @param {string} name @param {boolean} on */
function _starHtml(id, name, on) {
  // data-nocollapse: a delegação do colapsável vive no MESMO #cnt-accounts e,
  // sem a marca, o clique na estrela abriria o extrato da linha junto.
  return `<button type="button" class="acct-star${on ? ' acct-star--on' : ''}" data-nocollapse`
    + ` data-fav-id="${esc(id)}" data-account-name="${esc(name)}" aria-pressed="${String(on)}"`
    + ` aria-label="${esc(on ? tr('favorites.remove', { name }) : tr('favorites.add', { name }))}">`
    + '<svg width="15" height="15" aria-hidden="true"><use href="#star-icon"/></svg></button>';
}

/** Ícone de importação do cartão com problema — só o ícone: o conserto (apagar a
 * linha) é no Actual, e o tooltip diz quais linhas. `data-nocollapse` para o toque
 * que abre o tooltip no iPhone não abrir o extrato junto.
 * @param {any} account */
function _importFlagHtml(account) {
  const flag = CM.importArtifactFlag(account);
  if (!flag) return '';
  return `<span class="acct-import-flag" role="img" data-nocollapse data-tooltip="${esc(flag.detail)}"`
    + ` aria-label="${esc(flag.label)}">`
    + '<svg width="12" height="12" fill="none" aria-hidden="true"><use href="#icon-warn"/></svg></span>';
}

/** Faixa do topo: cartão em rotativo ou com linhas a apagar no Actual, visível
 * em qualquer vista (a linha do cartão pode estar fora de Favoritas ou num grupo
 * recolhido, e é para cá que o Dashboard e o push levam). Nasce recolhida; o
 * resumo diz o motivo sem abrir. "Ver cartão" leva à linha — e, no rotativo, abre
 * o painel dela, onde está a "Fatura em aberto". */
function renderAttention() {
  const banner = CM.cardAttentionBanner(_data?.accounts, _data?.revolving);
  if (!banner) { cntAttention.innerHTML = ''; return; }
  const bodyId = 'cnt-attention-body';
  const icon = banner.tone === 'bad'
    ? '<svg class="banner-icon banner-icon--bad" width="14" height="14" fill="none" aria-hidden="true"><use href="#icon-warn"/></svg>'
    : '<svg class="banner-icon banner-icon--action" width="14" height="14" fill="none" aria-hidden="true"><use href="#icon-alert"/></svg>';
  const items = banner.cards.map(c => `
    <li class="acct-attn-item">
      <div class="acct-attn-text text-note"><strong>${esc(c.name)}</strong>
        ${c.reasons.map(r => `<span class="acct-attn-reason acct-attn-reason--${esc(r.kind)}">${esc(r.text)}</span>`).join('')}</div>
      <button type="button" class="btn btn--ghost" data-goto-account="${esc(c.id)}"${c.revolving ? ' data-goto-panel' : ''}>${tx('attention.view')}</button>
    </li>`).join('');
  cntAttention.innerHTML = `
    <section class="card collapse-banner acct-attn acct-attn--${banner.tone}" aria-label="${esc(banner.title)}" data-dobra-container>
      <button type="button" class="collapse-banner-hdr acct-attn-hdr"
              aria-expanded="false" aria-controls="${bodyId}" data-dobra="contas.atencao" data-dobra-hidden>
        ${icon}
        <span class="collapse-banner-title">${esc(banner.title)} <span class="collapse-banner-sub">${esc(banner.summary)}</span></span>
        <svg class="chev" aria-hidden="true"><use href="#chev-icon"/></svg>
      </button>
      <div class="collapse-banner-body" id="${bodyId}" hidden><ul class="acct-attn-list">${items}</ul></div>
    </section>`;
}

/** Leva à linha do cartão: vista Todas, grupo aberto, linha à vista e com foco.
 * `openPanel` abre também o painel da linha (rotativo: a "Fatura em aberto" mora
 * nele); sem ele o extrato continua fechado.
 * @param {string} id @param {boolean} openPanel */
function _gotoAccount(id, openPanel) {
  if (_view !== 'all') { _view = 'all'; renderAccounts(); }
  const row = cntAccounts.querySelector(`.acct-row[data-account-id="${CSS.escape(id)}"]`);
  if (!row) return;
  const toggle = row.querySelector('.acct-toggle');
  const group = row.closest('.cat-group');
  const header = group ? group.querySelector('.cat-hdr') : null;
  if (group && header && !group.classList.contains('open')) setCollapsibleOpen(header, group, true);
  if (openPanel && toggle && !row.classList.contains('open')) setCollapsibleOpen(toggle, row, true);
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  row.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: openPanel ? 'start' : 'center' });
  /** @type {HTMLElement|null} */ (toggle)?.focus({ preventScroll: true });
}

/** @param {string} id @returns {any|null} */
function _accountById(id) {
  const all = [...(_data?.accounts?.onBudget || []), ...(_data?.accounts?.offBudget || [])];
  return all.find(a => a.id === id) || null;
}

/** Linhas reveladas por clique em "Carregar mais" (e na abertura do painel). */
const TXN_PAGE_SIZE = 20;

/** Total de lançamentos do mês da conta: o que o servidor contou (o payload
 * carrega só a primeira página); sem a contagem, o que veio na lista.
 * @param {any} account @returns {number} */
function _txnTotal(account) {
  const list = (account?.transactions || []).length;
  const count = Number(account?.transactionCount);
  return Number.isFinite(count) ? Math.max(count, list) : list;
}

/** Linhas do extrato já em mãos: as do payload mais as páginas pedidas pelo cursor depois.
 * @param {any} account @returns {any[]} */
function _loadedTxns(account) {
  const base = account?.transactions || [];
  const extra = _fetchedTxns.get(account?.id);
  return extra ? base.concat(extra.rows) : base;
}

/** Cursor da próxima página do extrato da conta; `undefined` quando já veio tudo.
 * @param {any} account @returns {string|undefined} */
function _statementCursor(account) {
  const extra = _fetchedTxns.get(account?.id);
  return extra ? extra.cursor : account?.nextCursor;
}

/** Quantas linhas do extrato de `account` estão na tela: o que o usuário já
 * revelou, nunca além do que há em mãos nem do total que o payload traz agora.
 * @param {any} account */
function _shownCount(account) {
  return Math.min(_txnTotal(account), _loadedTxns(account).length, _shownTxns.get(account?.id) || TXN_PAGE_SIZE);
}

/** Pedidos de página em voo, por geração/mês/conta: o cursor da conta é único a cada
 * instante, então botão e rebusca da revalidação dividem o mesmo pedido em vez de buscar
 * (e somar) duas vezes.
 * @type {Map<string, Promise<void>>} */
const _pendingPages = new Map();

/** Recargas seguidas por revisão diferente na rebusca automática: o limite evita laço se o
 * extrato mudar a cada tentativa. Zera a cada página aceita e a cada clique do usuário. */
let _staleReloads = 0;
const MAX_STALE_RELOADS = 2;

/** Pede ao servidor a página seguinte do extrato (pelo cursor) e a guarda.
 * @param {any} account @param {boolean} [auto] pedido da rebusca, não do clique
 * @returns {Promise<void>} */
function _fetchStatementPage(account, auto = false) {
  const key = `${_gen}|${viewMonth}|${account.id}`;
  const pending = _pendingPages.get(key);
  if (pending) return pending;
  const p = _requestStatementPage(account, auto).finally(() => _pendingPages.delete(key));
  _pendingPages.set(key, p);
  return p;
}

/** @param {any} account @param {boolean} auto */
async function _requestStatementPage(account, auto) {
  const cursor = _statementCursor(account);
  if (!cursor) return;
  const month = viewMonth;
  const gen = _gen;
  const url = `/api/contas/extrato?month=${encodeURIComponent(month)}&account=${encodeURIComponent(account.id)}`
    + `&cursor=${encodeURIComponent(cursor)}&limit=${TXN_PAGE_SIZE}`;
  const r = await apiFetch(url);
  if (!r) { return; }
  const data = await r.json();
  if (!data.ok) throw new Error(CM.responseError(data, r.status));
  if (gen !== _gen || month !== viewMonth) return; // mês ou conteúdo mudou durante o pedido
  if (data.revision !== account.revision) {
    // O extrato mudou depois do payload (inclusão, exclusão, data, valor...): o cursor já não
    // aponta para o mesmo extrato. Descarta as páginas extras e recarrega o extrato inicial.
    _fetchedTxns.delete(account.id);
    if (auto && _staleReloads >= MAX_STALE_RELOADS) return;
    _staleReloads++;
    loadContas(month);
    return;
  }
  _staleReloads = 0;
  const kept = _fetchedTxns.get(account.id);
  _fetchedTxns.set(account.id, { rows: (kept ? kept.rows : []).concat(data.transactions || []), cursor: data.nextCursor });
}

/**
 * Rodapé do extrato: "Carregar mais" enquanto o mês tiver linha escondida, e o
 * anúncio do estado (`aria-live`). Mora DENTRO do painel, depois das linhas;
 * nasce só quando há o que revelar, então conta com o mês inteiro na tela não
 * ganha controle morto.
 * @param {string} accountId @param {number} shown @param {number} total
 */
function _txnMoreHtml(accountId, shown, total) {
  const pager = CM.transactionPager(total, shown);
  if (!pager.hasMore) return '';
  // `role="status"` já implica aria-live="polite"; o atributo fica explícito
  // porque este texto muda sem troca de foco e é a única voz do anúncio.
  return '<div class="txn-more" data-txn-more>'
    + `<button type="button" class="btn btn--ghost txn-more-btn" data-more-account="${esc(accountId)}">${esc(pager.label)}</button>`
    + '<p class="txn-more-note text-note" data-more-note role="status" aria-live="polite"></p>'
    + '</div>';
}

/**
 * Revela a próxima página do extrato de `btn` e a ACRESCENTA ao painel, sem
 * redesenhar a lista: um render trocaria o painel aberto por um fechado e
 * perderia o lugar onde o usuário estava lendo.
 * @param {HTMLButtonElement} btn
 */
async function _revealMoreTransactions(btn) {
  const accountId = btn.getAttribute('data-more-account') || '';
  const account = _accountById(accountId);
  /** @type {HTMLElement|null} */
  const panel = btn.closest('.txn-list');
  /** @type {HTMLElement|null} */
  const footer = btn.closest('[data-txn-more]');
  /** @type {HTMLElement|null} */
  const note = footer ? footer.querySelector('[data-more-note]') : null;
  if (!account || !panel || !footer || btn.getAttribute('aria-disabled') === 'true') return;
  const total = _txnTotal(account);
  const before = _shownCount(account);
  const wanted = Math.min(total, before + TXN_PAGE_SIZE);
  if (_loadedTxns(account).length < wanted) {
    _staleReloads = 0;
    btn.setAttribute('aria-disabled', 'true');
    try {
      while (_loadedTxns(account).length < wanted && _statementCursor(account)) {
        const have = _loadedTxns(account).length;
        await _fetchStatementPage(account);
        if (!btn.isConnected || _loadedTxns(account).length <= have) break; // tela refeita ou extrato recarregando
      }
    }
    catch (e) { showToast(tr('transactions.loadFailed', { detail: e.message }), 'error'); return; }
    finally { btn.removeAttribute('aria-disabled'); }
    if (!btn.isConnected) return; // a tela foi refeita enquanto a página vinha
  }
  const all = _loadedTxns(account);
  const shown = Math.min(all.length, wanted);
  if (shown <= before) return;
  _shownTxns.set(accountId, shown);
  const fmt = fmtForCurrency(isUSD(account.name || '') ? 'USD' : 'BRL');
  const html = all.slice(before, shown).map(t => txnRowHtml(t, { fmt })).join('');
  if (html) footer.insertAdjacentHTML('beforebegin', html);
  const countEl = panel.querySelector('[data-txn-count]');
  if (countEl) countEl.textContent = ' · ' + CM.transactionCountText(total, shown);
  const pager = CM.transactionPager(total, shown);
  if (pager.hasMore) {
    // O título já mudou à vista; o anúncio repete o número só para o leitor de
    // tela, sem imprimir embaixo da lista o que está escrito em cima.
    if (note) { note.classList.add('sr-only'); note.textContent = CM.transactionCountText(total, shown); }
    return;
  }
  // Some quando o mês acabou, mas o foco não fica órfão no body: vai para o
  // aviso de fim de lista, que é o próximo texto.
  btn.remove();
  if (note) {
    note.classList.remove('sr-only');
    note.textContent = pager.doneLabel;
    note.tabIndex = -1;
    note.focus();
  }
}

/**
 * Nota do escopo do patrimônio: frase simples à vista, detalhe do que ficou
 * fora no tooltip. O rodapé não repete o jargão de "configuradas × incluídas".
 * @param {{configured: number, included: number, omitted: string[], overdraftNote: string}} o
 */
function _scopeNoteHtml(o) {
  const details = o.omitted.length
    ? tr('scope.omitted', { count: o.omitted.length, names: o.omitted.join(', ') })
    : tr('scope.none');
  const tipText = `${tr('scope.tip', o)} ${details}`;
  return `<p class="account-scope-note text-note" data-tooltip="${esc(tipText)}">${tx('scope.label', o)}${o.overdraftNote}</p>`;
}

function renderAccounts() {
  const accounts      = _data?.accounts;
  const scope         = _data?.scope;
  const overdraftAsOf = _data?.overdraftAsOf;
  const onBudgetRaw  = accounts?.onBudget  || [];
  const offBudgetRaw = accounts?.offBudget || [];
  const onBudget  = onBudgetRaw.filter(a => !isUSD(a.name));
  const offBudget = offBudgetRaw.filter(a => !isUSD(a.name));
  const exterior  = [...onBudgetRaw, ...offBudgetRaw].filter(a => isUSD(a.name));
  if (!onBudget.length && !offBudget.length && !exterior.length) {
    cntAccounts.innerHTML = emptyState(tr('emptyAccounts'));
    return;
  }

  const { favorites, hasFavorites } = CM.splitFavorites(accounts, _favorites);
  // Sem nenhuma favorita as abas não existem: uma vista vazia seria controle
  // morto, e a descoberta do recurso é a estrela em cada linha da lista.
  const view = hasFavorites ? _view : 'all';
  const tabs = hasFavorites ? _tabsHtml(view) : '';

  function txnRows(txns, currency) {
    if (!txns || !txns.length) return '';
    const fmt = fmtForCurrency(currency);
    // O nome acompanha o ícone; no telefone a categoria ocupa a segunda linha.
    return txns.map(t => txnRowHtml(t, { fmt })).join('');
  }

  function domIdPart(value) {
    return String(value || 'item').replace(/[^a-zA-Z0-9_-]+/g, '-');
  }

  /**
   * A moeda sai de CADA conta (`isUSD`), não do grupo: na vista Favoritas uma
   * conta em dólar convive com as em real no mesmo bloco, e herdar a moeda do
   * contêiner imprimiria R$ sobre saldo em USD. Nos grupos o resultado é o
   * mesmo, porque eles já são particionados por essa função.
   * As linhas nascem SEMPRE colapsadas: quem abre o extrato é o toque
   * (initCollapsibles aplica `.open` em runtime), nunca o render inicial.
   * @param {any[]} list @param {string} groupKey
   * @param {{star?: boolean}} [opts]
   */
  function acctRows(list, groupKey, opts = {}) {
    return list.map((a, index) => {
      const currency = isUSD(a.name) ? 'USD' : 'BRL';
      const fmt    = fmtForCurrency(currency);
      const av     = bankAvatar(a.name, a.accountType);
      const type   = ACCT_TYPE_LABEL[a.accountType] ?? tr('types.checking');
      const total = _txnTotal(a);
      const all  = _loadedTxns(a).slice(0, _shownCount(a));
      const totalTransactions = total;
      // A contagem descreve a lista do painel, então mora no título dela; na
      // linha ela quebrava o tipo em duas faixas a 390px.
      const txnCount = totalTransactions > 0
        ? `<span class="acct-panel-count" data-txn-count> · ${CM.transactionCountText(totalTransactions, all.length)}</span>`
        : '';
      // Cheque especial/cartão vivem na linha da conta, não num card no topo:
      // é onde se age sobre eles, e o painel expansível é o mesmo já usado
      // para as movimentações.
      const rowKey = `${groupKey}-${domIdPart(a.id || a.name)}-${index}`;
      const panelId = `acct-panel-${rowKey}`;
      const financial = CM.accountFinancialSummary(a);
      const bill = CM.billSummary(a);
      const open = CM.openBillSummary(a);
      const cardView = CM.cardNumbersView(a);
      const financialExtra = cardNumbersHtml(cardView, currency, `${panelId}-trio`, `${panelId}-name`)
        + financialSummaryHtml(financial, currency, `${panelId}-conditions`, `${panelId}-name`, !!cardView, a.id || a.name)
        + openBillSummaryHtml(open, currency, `${panelId}-open`, `${panelId}-name`, !!cardView?.bill)
        + billSummaryHtml(bill, currency, `${panelId}-bill`, `${panelId}-name`);
      const movements = `<h3 class="acct-panel-title">${tx('transactions.recent')}${txnCount}</h3>`
        + (txnRows(all, currency) || emptyState(tr('emptyTransactions')))
        + _txnMoreHtml(a.id, all.length, total);
      const panelContent = financialExtra + movements;
      const billRow = cardView?.rowValue ?? null;
      const rowAmount = billRow ? billRow.amount : a.balance;
      const neg = rowAmount < 0;
      const valueCls = neg ? ' val-neg' : '';
      const star = opts.star ? _starHtml(a.id, a.name, _favorites.includes(a.id)) : '';
      // Independente de opts.star: vale nas duas vistas (Favoritas e Todas).
      const sync = a.pluggySync ? _syncBtnHtml(a.id, a.name) : '';
      // Ações sob o saldo: na frente do nome elas tomavam a largura dele.
      const actionsHtml = star || sync ? `<span class="acct-actions">${sync}${star}</span>` : '';
      return `
        <div class="acct-row" data-account-id="${esc(a.id)}" data-dobra-container>
          <button type="button" class="acct-toggle" aria-label="${tx('details', { name: a.name })}"
                  aria-expanded="false" aria-controls="${esc(panelId)}" data-dobra="contas.conta.${esc(a.id || a.name)}" data-dobra-padrao="fechado"></button>
          ${bankLogoHtml(av)}
          <div class="acct-info">
            <span class="acct-n"><span class="acct-name" id="${panelId}-name">${esc(a.name)}</span>${_importFlagHtml(a)}</span>
            <span class="acct-type">${esc(type)}</span>
            ${_acctStatusHtml(a, financial)}
          </div>
          <span class="acct-v prv${valueCls}"${_rowTooltipAttr(a, billRow)}>${fmtSigned(rowAmount, { fmt })}</span>
          ${actionsHtml}
          <svg class="chev" aria-hidden="true"><use href="#chev-icon"/></svg>
        </div>
        <div class="txn-list" id="${esc(panelId)}" aria-hidden="true" role="region" aria-label="${tx('detailsRegion', { name: a.name })}">${panelContent}</div>`;
    }).join('');
  }

  function acctGroup(label, list, currency) {
    if (!list.length) return '';
    const fmt      = fmtForCurrency(currency);
    const total     = list.reduce((s, a) => s + (CM.cardNumbersView(a)?.rowValue?.amount ?? a.balance), 0);
    const groupKey = `${domIdPart(label)}-${currency}`.toLowerCase();
    const panelId = `acct-group-panel-${groupKey}`;
    const headerId = `acct-group-header-${groupKey}`;
    const totalCls = total < 0 ? ' val-neg' : '';
    return `
      <div class="card card--flush cat-group" data-dobra-container>
        <div class="cat-hdr" id="${esc(headerId)}" tabindex="0" role="button"
             aria-expanded="false" aria-controls="${esc(panelId)}" data-dobra="contas.grupo.${esc(groupKey)}" data-dobra-padrao="fechado">
          <span class="cat-gname">${esc(label)}</span>
          <div class="cat-gright">
            <span class="cat-gtotal prv${totalCls}"${_groupTotalTipAttr(list)}>${fmtSigned(total, { fmt })}</span>
            <svg class="chev" aria-hidden="true"><use href="#chev-icon"/></svg>
          </div>
        </div>
        <div class="cat-body" id="${esc(panelId)}" aria-labelledby="${esc(headerId)}" aria-hidden="true">
          <div class="acct-card">
            ${acctRows(list, groupKey, { star: true })}
            <div class="acct-row acct-total">
              <span class="acct-n">${tx('total')}</span>
              <span class="acct-v prv${totalCls}"${_groupTotalTipAttr(list)}>${fmtSigned(total, { fmt })}</span>
            </div>
          </div>
        </div>
      </div>`;
  }

  // Em mês fechado o limite atual de cheque especial NÃO é projetado para trás,
  // então nenhuma linha mostra percentual de limite. A ressalva vivia no glass
  // card "Cheque especial"; com ele fora, ela desce para a nota da lista — que
  // é o único lugar onde o usuário percebe a ausência.
  // Sem gate por overdraft configurado: o estado é do MÊS, não da conta, e o
  // card antigo também o mostrava sempre nesse estado.
  const overdraftNote = overdraftAsOf === 'unavailable-historical'
    ? tr('historicalLimits')
    : '';

  const omitted = scope?.omittedOpenAccounts || [];

  // Uma vista por vez: grupo e total de grupo só existem em "Todas", então
  // nenhum número da página aparece duas vezes.
  const body = view === 'fav'
    ? favoritasHtml()
    : `${acctGroup(tr('groups.on'), onBudget, 'BRL')}
       ${acctGroup(tr('groups.off'), offBudget, 'BRL')}
       ${acctGroup(tr('groups.usd'), exterior, 'USD')}`;

  function favoritasHtml() {
    const cards = favorites
      .map((a, index) => `<div class="card card--flush acct-card">${acctRows([a], `fav-${index}`)}</div>`)
      .join('');
    return `<div class="acct-fav-list">${cards}</div>`;
  }

  // "Expandir tudo" fica junto do rótulo, como nas outras páginas; o seletor de
  // vista vai para a ponta direita, como o da base em Projeção.
  const expandAll = view === 'all'
    ? `<button type="button" class="btn btn--ghost sec-expand-all">${tx('expandAll')}</button>`
    : '';
  const scopeNote = _scopeNoteHtml({
    configured: onBudgetRaw.length + offBudgetRaw.length,
    included: onBudget.length + offBudget.length,
    omitted,
    overdraftNote,
  });
  cntAccounts.innerHTML = `
    <div class="sec-title acct-list-heading"><h2 class="acct-section-heading">${tx('accounts')}</h2>${expandAll}<span class="sec-actions">${tabs}</span></div>
    ${body}
    ${scopeNote}`;

  _finishAccountsRender();
}

/** Devolve a escolha do aparelho e acerta o rótulo do "Expandir tudo" para os grupos restaurados. */
function _finishAccountsRender() {
  Dobras.restore(cntAccounts); prepareTooltipTargets(cntAccounts);
  const expandAllButton = cntAccounts.querySelector('.sec-expand-all');
  if (expandAllButton) syncExpandAllLabel(expandAllButton, [...cntAccounts.querySelectorAll('.cat-group')]);
}

function loadContas(month) {
  viewMonth = month;
  _gen++;
  // Linhas reveladas num mês não valem para outro; recarregar o MESMO mês
  // (retry, atualizar) mantém o que o usuário já abriu.
  if (_shownMonth !== month) { _shownTxns = new Map(); _fetchedTxns = new Map(); _shownMonth = month; }
  let previousFocus = _data?.month === month ? _captureFocus() : null;
  return _loader.load(`/api/contas?month=${month}`, {
    onData: json => {
      _renderContas(json, previousFocus);
      previousFocus = null;
    },
    retry: function () { loadContas(month); },
  });
}

/** Foco que a reconstrução das seções apagaria. Aberto e fechado de grupos, contas e seções
 * não entra aqui: `data-dobra` (web/dobras.js) devolve a escolha do aparelho a cada render.
 * @returns {string|null} */
function _captureFocus() {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || !cntContent?.contains(active)) return null;
  if (active.dataset.view) return `tab:${active.dataset.view}`;
  const panel = active.closest('.txn-list');
  const owner = panel?.previousElementSibling?.getAttribute('data-account-id');
  if (owner && active.matches('[data-more-account], [data-more-note]')) return `more:${owner}`;
  const row = active.closest('.acct-row[data-account-id]');
  if (active.id) return `#${active.id}`;
  const details = active.matches('summary') && active.parentElement?.getAttribute('data-dobra');
  if (details) return `summary:${details}`;
  if (row && active.classList.contains('acct-toggle')) return `toggle:${row.getAttribute('data-account-id')}`;
  if (row && active.closest('.acct-actions')) {
    return `${active.classList.contains('acct-star') ? 'star' : 'sync'}:${row.getAttribute('data-account-id')}`;
  }
  return null;
}

/** @param {string|null} focus */
function _restoreFocus(focus) {
  if (!focus) return;
  const [kind, id] = focus.startsWith('#') ? ['id', focus.slice(1)] : focus.split(/:(.*)/s);
  const row = `.acct-row[data-account-id="${CSS.escape(id)}"]`;
  const selectors = {
    toggle: `${row} .acct-toggle`, star: `${row} .acct-star`, sync: `${row} .acct-sync`,
    tab: `.viewtab[data-view="${CSS.escape(id)}"]`,
    summary: `details[data-dobra="${CSS.escape(id)}"] > summary`,
    more: `${row} + .txn-list [data-more-account], ${row} + .txn-list [data-more-note][tabindex]`,
  };
  const target = kind === 'id' ? document.getElementById(id)
    : cntContent.querySelector(selectors[kind] || selectors.toggle)
      || (kind === 'more' ? cntAccounts.querySelector(selectors.toggle) : null);
  if (target instanceof HTMLElement) target.focus({ preventScroll: true });
}

function _renderAccountsWithFocus() {
  const focus = _captureFocus();
  renderAccounts();
  _restoreFocus(focus);
}

/** @param {any} previous @param {any} next */
function _keepStatementPages(previous, next) {
  const oldAccounts = [...(previous?.onBudget || []), ...(previous?.offBudget || [])];
  const versions = new Map(oldAccounts.map(a => [a.id, a.revision]));
  const kept = new Map();
  for (const account of [...(next?.onBudget || []), ...(next?.offBudget || [])]) {
    const extra = _fetchedTxns.get(account.id);
    if (extra && account.revision && versions.get(account.id) === account.revision) kept.set(account.id, extra);
  }
  return kept;
}

/** @param {ContasData} json @param {string|null} previousFocus */
function _renderContas(json, previousFocus) {
  _cntNav.render(viewMonth);
  // Revalidação do MESMO mês repinta por cima do que o usuário abriu; mês novo começa limpo.
  const sameMonth = _data?.month === json.month;
  const focus = sameMonth ? _captureFocus() || previousFocus : null;
  _fetchedTxns = sameMonth ? _keepStatementPages(_data.accounts, json.accounts) : new Map();
  _data = json;
  _favorites = json.favorites || [];
  _gen++;
  renderHead(json.accounts, json.netWorthHistory, json.ptax);
  renderAttention();
  renderAccounts();
  renderFgts();
  renderDebts(json.debts, json.indicadores, json.unavailableBlocks?.includes('debts') === true);
  renderInvestments(json.investments, json.indicadores);
  revealContent({ loading: cntLoading, content: cntContent, head: cntHead });
  _restoreFocus(focus);
  _refetchRevealed(json);
}

/** Depois de um payload novo, busca de novo as linhas além da 1ª página que o usuário
 * já tinha revelado e repinta; o revelado (`_shownTxns`) fica como estava.
 * @param {ContasData} json */
async function _refetchRevealed(json) {
  const gen = _gen;
  const all = [...(json.accounts?.onBudget || []), ...(json.accounts?.offBudget || [])];
  let fetched = false;
  for (const account of all) {
    const wanted = Math.min(_txnTotal(account), _shownTxns.get(account.id) || 0);
    try {
      while (gen === _gen && _loadedTxns(account).length < wanted && _statementCursor(account)) {
        const before = _loadedTxns(account).length;
        await _fetchStatementPage(account, true);
        if (_loadedTxns(account).length <= before) break;
        fetched = true;
      }
    } catch { /* fica na 1ª página; "Carregar mais" tenta de novo */ }
    if (gen !== _gen) return;
  }
  if (fetched) _renderAccountsWithFocus();
}

// ─── INIT / TEARDOWN (Pages registry) ────────────────────────────────────────

/**
 * @param {HTMLElement} _root
 */
function initContas(_root) {
  cntLoading  = document.getElementById('cnt-loading');
  cntError    = document.getElementById('cnt-error');
  cntContent  = document.getElementById('cnt-content');
  cntHead     = document.getElementById('cnt-head');
  cntAttention = document.getElementById('cnt-attention');
  cntAccounts = document.getElementById('cnt-accounts');
  cntFgts     = document.getElementById('cnt-fgts');
  cntDebts    = document.getElementById('cnt-debts');
  cntInvestments = document.getElementById('cnt-investments');

  viewMonth = getViewMonth();

  // Tooltips de condições financeiras usam a instância compartilhada.
  initTooltip();
  setupContasDelegation();

  _cntNav = mountMonthChrome({
    mountEl: document.getElementById('cnt-nav-mount'),
    scrollEl: document.getElementById('db-scroll'),
    month: viewMonth,
    urlsFor: _monthUrls,
    onMonth: loadContas,
    onRefresh: function () { return loadContas(viewMonth); },
  });

  return loadContas(viewMonth);
}

function teardownContas() {
  _loader.invalidate();
  if (_cntNav) _cntNav.destroy();
  _cntNav = null;
  _view = 'fav';
  _data = null;
  _favorites = [];
  _shownTxns = new Map();
  _fetchedTxns = new Map();
  _gen++;
  _shownMonth = '';
  cntLoading = cntError = cntContent = cntHead = cntAttention = cntAccounts = cntFgts = cntDebts = cntInvestments = null;
}

/** URLs que a página busca para um mês — o que o aquecimento deixa no aparelho.
 * @param {string} month @returns {import('./data-contract').CacheUrl[]} */
function _monthUrls(month) {
  return [`/api/contas?month=${month}`];
}

// ─── PAGES REGISTRY ──────────────────────────────────────────────────────────

window.Pages = window.Pages || {};
window.Pages['contas'] = {
  init: initContas,
  teardown: teardownContas,
  prefetch: function () { return prefetchMonths(_monthUrls); },
};

})();
