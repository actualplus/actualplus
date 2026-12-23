'use strict';
// @ts-check
// Ferramenta MCP `fluxo_caixa_diario`: saldo projetado dia a dia das contas on-budget em
// BRL, do saldo ao vivo até o dia do próximo salário (padrão), com as ocorrências da
// mesma fonte de `agendamentos` — as atrasadas entram no dia de hoje.

const C = require('../comum.js');
const S = require('../../mcp-saldo.js');

const definicoes = [
  { name: 'fluxo_caixa_diario', title: 'Fluxo de caixa diário', description: 'Saldo projetado dia a dia das contas no orçamento em BRL, de hoje até to (padrão: dia do próximo salário; máximo 90 dias, 30 dias sem salário conhecido). Parte do saldo ao vivo e aplica as ocorrências da mesma fonte de agendamentos, com as atrasadas no dia de hoje; cada dia traz data, o que entrou e o que saiu, saldo e as ocorrências resumidas. Devolve menorSaldo (valor e data), primeiroDiaNegativo (ou null) e diasNegativos. saldoNoSalario é o saldo no dia do salário quando ele está no período. O saldo final difere de previsao_saldo (que parte do fechamento do mês anterior e inclui lançamentos futuros) e de livre_ate_salario (que desconta cartões, metas e essenciais); a fonte das ocorrências e o valor do holerite são os mesmos. A data do salário é a da agenda; livre_ate_salario pode usar o prazo útil (próximo dia útil). Contas em USD e fora do orçamento ficam de fora, sem conversão. Sem saldo ao vivo disponível, saldoAoVivoDisponivel=false e todos os saldos vêm null, nunca 0.',
    inputSchema: { type: 'object', properties: { to: C.DATE }, required: [], additionalProperties: false },
    outputSchema: C.objectOut({ from: { type: 'string' }, to: { type: 'string' },
      salarioData: { type: ['string', 'null'] }, saldoAoVivo: C.money, saldoAoVivoDisponivel: { type: 'boolean' },
      saldoNoSalario: C.money, rows: C.rowsOut,
      menorSaldo: { type: ['object', 'null'] }, primeiroDiaNegativo: { type: ['string', 'null'] },
      diasNegativos: { type: ['integer', 'null'] } }) },
];

/**
 * Saldo vivo das contas on-budget em BRL. Conta sem nome/bandeira conhecida ou saldo
 * ilegível deixa o total indisponível: nunca um total parcial apresentado como certo.
 * @param {any} sources
 */
async function liveTotal(sources) {
  const balances = await S.liveBalances(sources);
  if (!balances) return { available: false, total: null };
  let catalog;
  try { catalog = await sources.accounts(); } catch { return { available: false, total: null }; }
  const names = new Map(catalog.map(account => [account.id, account.name]));
  let available = true;
  let total = 0;
  for (const row of balances.values()) {
    if (row.offBudget === true) continue;
    const name = names.get(row.id);
    if (row.offBudget !== false || !name || !Number.isFinite(row.balance)) { available = false; continue; }
    if (S.accountCurrency(name) === 'BRL') total += row.balance;
  }
  return available ? { available: true, total } : { available: false, total: null };
}

/** Resumo das ocorrências do dia, limitado ao tamanho de lista do conector. */
function summarize(events) {
  return [...events].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id)).slice(0, C.LIST_MAX)
    .map(event => ({ id: event.id, payee: event.name || null, category: event.category ?? null,
      amount: C.reais(event.amount), overdue: event.overdue === true,
      ...(event.source ? { source: event.source, sourceMonth: event.sourceMonth } : {}) }));
}

/** fluxo_caixa_diario: série diária do saldo projetado até o próximo salário. */
async function dailyCashFlow(sources, args) {
  const today = sources.today();
  const salary = await S.nextSalary(sources);
  const range = S.flowRange(args, today, salary);
  const live = await liveTotal(sources);
  const events = (await S.scheduleOccurrences(sources, range.to))
    .filter(event => event.date >= today && event.date <= range.to);
  const byDate = new Map();
  for (const event of events) byDate.set(event.date, [...(byDate.get(event.date) || []), event]);

  let balance = live.available ? live.total : null;
  const rows = [];
  for (let date = range.from; date <= range.to; date = S.addDays(date, 1)) {
    const day = byDate.get(date) || [];
    const entradas = day.filter(event => event.amount > 0).reduce((sum, event) => sum + event.amount, 0);
    const saidas = -day.filter(event => event.amount < 0).reduce((sum, event) => sum + event.amount, 0);
    if (balance !== null) balance += entradas - saidas;
    rows.push({ data: date, entradas: C.reais(entradas), saidas: C.reais(saidas),
      saldo: balance === null ? null : C.reais(balance),
      ocorrencias: summarize(day), ocorrenciasCount: day.length });
  }

  const withBalance = rows.filter(row => row.saldo !== null);
  const negative = withBalance.filter(row => row.saldo < 0);
  const lowest = withBalance.reduce((min, row) => (min === null || row.saldo < min.saldo ? row : min), /** @type {any} */ (null));
  const salaryRow = range.salaryDate ? rows.find(row => row.data === range.salaryDate) : null;
  return { from: range.from, to: range.to, salarioData: range.salaryDate,
    saldoAoVivo: live.available ? C.reais(live.total) : null, saldoAoVivoDisponivel: live.available,
    saldoNoSalario: salaryRow?.saldo ?? null, rows,
    menorSaldo: lowest ? { valor: lowest.saldo, data: lowest.data } : null,
    primeiroDiaNegativo: negative[0]?.data ?? null,
    diasNegativos: live.available ? negative.length : null };
}

module.exports = { definicoes, executores: { fluxo_caixa_diario: dailyCashFlow }, argsDeTeste: { fluxo_caixa_diario: { to: '2026-06-30' } } };
