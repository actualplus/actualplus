'use strict';
// @ts-check
// Ferramenta MCP `historico_saldo`: saldo de cada conta ao fim de uma data ou série por
// período, na moeda nativa da conta. O saldo de hoje vem da tela Contas; os anteriores são
// reconstruídos pelos lançamentos posteriores, sem converter USD em BRL.

const C = require('../comum.js');
const S = require('../../mcp-saldo.js');

const definicoes = [
  { name: 'historico_saldo', title: 'Saldo das contas por data', description: 'Saldo de cada conta ao fim de uma data (data) ou série por período (from/to + granularidade dia|semana|mes), com o que entrou e o que saiu de cada período. Cada linha fica na moeda nativa da conta (currency, BRL ou USD; nunca converta); totals soma só as contas em BRL e fica null se algum saldo em BRL não foi lido. Sem accountIds, usa as contas abertas; accountIds também aceita conta encerrada (listar_contas com incluirEncerradas). data vai até 24 meses atrás; a série dura no máximo 12 meses e termina até hoje. Lançamento no próprio dia entra no saldo daquele dia. Sem os saldos vivos, a conta aberta fica com saldo null e balancesAvailable=false; a encerrada carregada mantém o saldo do livro; nunca zero. Pagina com nextCursor.',
    inputSchema: { type: 'object', properties: {
      accountIds: { type: 'array', items: { type: 'string', maxLength: 64 }, description: 'IDs exatos de listar_contas, inclusive de encerradas; padrão: contas abertas' },
      data: C.DATE, from: C.DATE, to: C.DATE,
      granularidade: { type: 'string', enum: ['dia', 'semana', 'mes'], description: 'padrão: dia' },
      cursor: C.CURSOR,
    }, required: [], additionalProperties: false },
    outputSchema: C.objectOut({ mode: { type: 'string' }, from: { type: 'string' }, to: { type: 'string' },
      granularidade: { type: 'string' }, accounts: { type: 'array', items: { type: 'object' } },
      rows: C.rowsOut, totals: { type: 'array', items: { type: 'object' } },
      balancesAvailable: { type: 'boolean' }, ...C.PAGED }) },
];

/** Lançamentos da conta num período, separando entradas e saídas (magnitudes positivas). */
function periodFlow(transactions, start, end, laterEnd) {
  let entradas = 0;
  let saidas = 0;
  let later = 0;
  for (const row of transactions) {
    if (row.date >= start && row.date <= end) {
      if (row.amount > 0) entradas += row.amount;
      else if (row.amount < 0) saidas -= row.amount;
    }
    if (row.date > end && row.date <= laterEnd) later += row.amount;
  }
  return { entradas, saidas, later };
}

/** Saldo por período de uma conta: saldo vivo menos o que ainda aconteceu depois do período. */
function accountSeries(account, live, transactions, windows, today) {
  const current = Number.isFinite(live?.balance) ? live.balance : null;
  const laterEnd = live?.offBudget === true ? S.monthEnd(today) : today;
  return windows.map(window => {
    const { entradas, saidas, later } = periodFlow(transactions, window.start, window.end, laterEnd);
    return { period: window.period, periodEnd: window.end, accountId: account.id, account: account.name,
      currency: S.accountCurrency(account.name), entradas: C.reais(entradas), saidas: C.reais(saidas),
      saldo: current === null ? null : C.reais(current - later) };
  });
}

/** Soma de valores já em reais, sem perder centavos no caminho. */
const sumReais = values => C.reais(values.reduce((sum, value) => sum + Math.round(value * 100), 0));

/** Totais por período somando só as contas em BRL; saldo null quando falta alguma leitura. */
function totalsFor(rows, windows) {
  const brl = rows.filter(row => row.currency === 'BRL');
  if (!brl.length) return [];
  return windows.map(window => {
    const selected = brl.filter(row => row.period === window.period);
    const complete = selected.every(row => row.saldo !== null);
    return { period: window.period, periodEnd: window.end, currency: C.CURRENCY,
      entradas: sumReais(selected.map(row => row.entradas)),
      saidas: sumReais(selected.map(row => row.saidas)),
      saldo: complete ? sumReais(selected.map(row => row.saldo)) : null };
  });
}

/** historico_saldo: saldo das contas abertas numa data ou série por período. */
async function balanceHistory(sources, args) {
  const today = sources.today();
  const range = S.historyRange(args, today);
  const offset = C.decodeCursor(args.cursor);
  const accounts = await S.selectedAccounts(sources, args);
  const live = await S.liveBalances(sources);
  // A tela não traz conta encerrada: o saldo dela é o do livro, que veio no catálogo.
  // Mesmo sem os saldos vivos, as encerradas carregadas respondem pelo livro.
  const balances = live ?? new Map();
  for (const account of accounts) if (account.closed && Number.isFinite(account.balance)) {
    balances.set(account.id, account);
  }
  const transactions = await S.monthTransactions(sources, range.from, today);
  const selected = new Set(accounts.map(account => account.id));
  const byAccount = new Map(accounts.map(account => [account.id, []]));
  for (const row of transactions) if (selected.has(row.accountId)) byAccount.get(row.accountId).push(row);
  const windows = S.periods(range.from, range.to, range.granularidade);
  const ordered = [...accounts].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const rows = ordered.flatMap(account => accountSeries(
    account, balances?.get(account.id), byAccount.get(account.id) || [], windows, today));
  const balancesAvailable = accounts.every(account => Number.isFinite(balances.get(account.id)?.balance));
  return { mode: range.mode, from: range.from, to: range.to, granularidade: range.granularidade,
    accounts: ordered.map(account => ({ id: account.id, name: account.name, currency: S.accountCurrency(account.name),
      offBudget: balances?.get(account.id)?.offBudget ?? null })),
    totals: totalsFor(rows, windows), balancesAvailable, ...C.page(rows, offset) };
}

module.exports = { definicoes, executores: { historico_saldo: balanceHistory }, argsDeTeste: { historico_saldo: { data: '2026-06-10' } } };
