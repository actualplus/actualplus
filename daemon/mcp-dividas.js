'use strict';
// @ts-check
// Ferramenta `dividas` do conector MCP: a mesma visão de Contas > Dívidas. Os números vêm dos
// montadores da tela (`actual/dividas-cartoes.js`, perfil financeiro, faturas e frescor do razão),
// lidos por `sources.debts()`; aqui só se escolhe, em reais, o que sai. Nada é recalculado.
const { accountCurrency } = require('../lib/format-shared.js');
const { cardTier, overdraftTierFromHistory } = require('../lib/credit-tiers.js');

const CURSOR = { type: 'string', maxLength: 200, description: 'nextCursor da chamada anterior, para a próxima página' };
const CURRENCY_CODES = ['BRL', 'USD'];

/** Moeda da conta: a do perfil financeiro quando há; senão a convenção do nome (`... USD`). */
function currencyOf(account) {
  const code = account?.financialProfile?.currency;
  return CURRENCY_CODES.includes(code) ? code : accountCurrency(account?.name);
}

const DEFINITION = {
  name: 'dividas',
  title: 'Dívidas e contratos',
  description: 'Dívidas como em Contas > Dívidas, uma linha por conta ou contrato (kind: emprestimo, cartao ou cheque-especial). '
    + 'Empréstimo: balance é o saldo devedor do razão (negativo = dívida) e owed o mesmo valor positivo (saldo desconhecido: os dois são null, nunca 0); contractBalance traz o saldo do contrato '
    + 'quando há: statement (extrato do contrato, com a diferença para o razão em reconciliation) e payslip (saldo informado no holerite: informed, '
    + 'actual e difference na data do holerite); bankPayoff é o saldo para liquidação informado pelo banco. Também parcela (installment), taxa (rate: taxa e período, '
    + 'indexador e custo anual annualCost como razão; em empréstimo sem extrato nem Pluggy vêm das condições cadastradas no app, com o tipo em rate.type, e nextCorrection traz a data e a ESTIMATIVA em reais da próxima correção automática de juros e índice, calculada com o último índice conhecido), CET do banco, prazo restante em meses (remainingMonths), parcelas atrasadas e fonte (extrato, pluggy ou razao). '
    + 'Cartão: limit (total, used, available), openBill (fatura aberta: total, to, due, toPay, revolving) e closedBill (fatura fechada: total, paid, remaining, dueDate, '
    + 'minimumPayment). Cheque especial: limit com contratado, usado e disponível. Cartão e cheque especial trazem usoUltimos30d (diasNoNegativo, pico) e faixa calculada pela fonte única de faixas '
    + '(cartão: ok <30%, atenção 30–70%, crítico ≥70% ou disponível zero, limite ≤ R$200 simbólico; cheque especial: atenção com mais de 3 dias no negativo, crítico com ≥70% em algum dia ou mais de 10 dias no negativo, estouro ≥100% ou excesso não contratado). '
    + 'stale=true marca dado desatualizado e lastUpdate traz a data da última atualização '
    + '(lançamento no razão da dívida ou coleta do banco). Cada linha traz currency (BRL ou USD): cartão em USD mantém saldo, limite e faturas na moeda nativa, '
    + 'e currency no topo é só a moeda de referência. Contratos da Pluggy sem conta vinculada vêm em unlinked. Pagina com nextCursor.',
  inputSchema: { type: 'object', properties: { cursor: CURSOR }, required: [], additionalProperties: false },
  outputSchema: { type: 'object', properties: { currency: { const: 'BRL' },
    rows: { type: 'array', items: { type: 'object', properties: { currency: { type: 'string', enum: CURRENCY_CODES } },
      required: ['currency'] } }, nextCursor: { type: 'string' },
    unlinked: { type: 'array', items: { type: 'object' } } }, required: ['currency'] },
};

const finite = value => (Number.isFinite(value) ? value : null);

/** @param {(cents: any) => number|null} reais */
function loanRow(card, reais) {
  const contract = card.contract;
  const bank = card.bank;
  const rec = card.reconciliation;
  const slip = card.payslipBalance;
  const conditions = card.conditions;
  const months = contract?.prazoRemanescente ?? (bank?.termMonths != null && bank?.installmentsPaid != null ? bank.termMonths - bank.installmentsPaid : null);
  return { kind: 'emprestimo', accountId: card.accountId, name: card.name, currency: currencyOf(card), institution: card.institution ?? null, source: card.source,
    balance: reais(card.balance), owed: Number.isFinite(card.balance) ? reais(Math.max(-card.balance, 0)) : null,
    contractBalance: { statement: rec ? { date: rec.date, balance: reais(rec.statement), ledger: reais(rec.ledger), difference: reais(rec.difference) } : null,
      payslip: slip ? { month: slip.month, date: slip.date, informed: reais(slip.informed), actual: reais(slip.actual), difference: reais(slip.difference) } : null },
    bankPayoff: bank ? reais(bank.outstandingBalance) : null,
    installment: contract ? reais(contract.prestacao) : null,
    rate: contract?.juros ? { rate: contract.juros.taxa, period: contract.juros.periodo, index: contract.indexador ?? null }
      : conditions ? { rate: conditions.terms.taxa?.valor ?? null, period: conditions.terms.taxa?.periodo ?? null,
        index: conditions.terms.indice?.chave ?? null, type: conditions.terms.tipo } : null,
    annualCost: finite(card.effectiveAnnualCost) ?? finite(conditions?.annualCost),
    nextCorrection: conditions ? { date: conditions.next.date, estimate: reais(conditions.next.estimate), estimated: true } : null,
    cet: finite(bank?.cet),
    remainingMonths: finite(months), installmentsOverdue: bank?.installmentsOverdue ?? 0,
    stale: !!card.freshness?.stale, lastUpdate: card.freshness?.lastEntryDate ?? null, daysSinceUpdate: card.freshness?.daysSince ?? null };
}

function limitOf(summary, reais) {
  return summary ? { total: reais(summary.total), used: reais(summary.used), available: reais(summary.available) } : null;
}

function cardRow(account, revolving, reais) {
  const profile = account.financialProfile;
  const cc = profile?.creditCard;
  const open = account.bills?.openEstimate;
  const closed = account.bills?.latest;
  const usage = cc?.usageLast30d || null;
  const derived = cardTier({
    used: Number.isSafeInteger(cc?.usedLimit) ? cc.usedLimit : null,
    total: Number.isSafeInteger(cc?.totalLimit) ? cc.totalLimit : null,
    available: Number.isSafeInteger(cc?.availableLimit) ? cc.availableLimit : null,
    flexible: cc?.flexible === true,
    peakPct: usage?.maxPct ?? null,
  });
  return { kind: 'cartao', accountId: account.id, name: account.name, currency: currencyOf(account), balance: reais(account.balance),
    limit: cc ? limitOf({ total: cc.totalLimit, used: cc.usedLimit, available: cc.availableLimit }, reais) : null,
    openBill: open && Number.isFinite(open.total) ? { total: reais(open.total), from: open.from, to: open.to, due: open.due,
      toPay: reais(open.toPay), revolving: reais(open.revolving) } : null,
    closedBill: closed ? { total: reais(closed.totalAmount), paid: reais(closed.paidAmount), remaining: reais(closed.remainingAmount),
      dueDate: closed.dueDate, closingDate: closed.closingDate, minimumPayment: reais(closed.minimumPaymentAmount) } : null,
    revolving: revolving ? { amount: reais(revolving.amount), dueDate: revolving.dueDate } : null,
    usoUltimos30d: {
      diasNoNegativo: usage && typeof usage.daysNegative === 'number' ? usage.daysNegative : null,
      pico: usage && typeof usage.maxPct === 'number' ? usage.maxPct : (cc?.pct ?? null),
    },
    faixa: cc?.tier ?? derived.tier,
    stale: profile?.sourceState === 'stale', lastUpdate: profile?.sourceUpdatedAt ?? null };
}

function overdraftRow(account, reais) {
  const profile = account.financialProfile;
  const od = profile.overdraft;
  const usage = od.usageLast30d || null;
  const derived = overdraftTierFromHistory({
    contracted: od.contracted, used: od.used, unarranged: od.unarranged,
    daysNegative: usage?.daysNegative ?? null,
    maxPct: usage?.maxPct ?? null,
  });
  return { kind: 'cheque-especial', accountId: account.id, name: account.name, currency: currencyOf(account), balance: reais(account.balance),
    limit: { total: reais(od.contracted), used: reais(od.used), available: reais(od.available) },
    usoUltimos30d: {
      diasNoNegativo: usage && typeof usage.daysNegative === 'number' ? usage.daysNegative : null,
      pico: usage && typeof usage.maxPct === 'number' ? usage.maxPct : (od.pct ?? null),
    },
    faixa: od.tier ?? derived.tier,
    usageEstimated: !!od.usageEstimated, stale: profile.sourceState === 'stale', lastUpdate: profile.sourceUpdatedAt ?? null };
}

/** Linhas de dívida, cartão e cheque especial dos dados da tela Contas (mês corrente). */
function debtRows(data, reais) {
  const accounts = [...(data.accounts?.onBudget || []), ...(data.accounts?.offBudget || [])];
  const loans = (data.debts?.cards || []).map(card => loanRow(card, reais));
  const cards = accounts.filter(item => item.isCreditCard && item.financialProfile?.kind !== 'bank')
    .map(item => cardRow(item, data.revolving?.[item.id], reais));
  const overdrafts = accounts.filter(item => item.financialProfile?.overdraft).map(item => overdraftRow(item, reais));
  return [...loans, ...cards, ...overdrafts];
}

/** @param {any} sources @param {any} args */
async function run(sources, args) {
  const T = require('./ferramentas/comum.js');
  const offset = T.decodeCursor(args.cursor);
  const data = await sources.debts();
  const unlinked = (data.debts?.unlinked || []).map(entry => ({ state: entry.state, institution: entry.loan?.institutionName ?? null,
    balance: T.reais(entry.loan?.outstandingBalance), account: entry.account?.rotulo ?? entry.account?.name ?? null }));
  return { ...T.page(debtRows(data, T.reais), offset), unlinked };
}

module.exports = { DEFINITION, run, debtRows };
