// @ts-check
'use strict';
// Tooltips de Contas: composição, resultado e notas em blocos separados.
// Os produtores puros moram em web/contas-model.js; a página só passa os fatos
// já calculados, e nenhum valor ausente vira zero.
require('./_setup');
const { mock, test } = require('node:test');
const assert = require('node:assert/strict');
const { createLocaleContext } = require('../lib/i18n');
const model = require('../web/contas-model');

// Data de referência fixa: o texto mostra o ano quando ele difere do corrente.
mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 30, 12) });

const pt = model.createForLocale(createLocaleContext('pt-BR'));
const en = model.createForLocale(createLocaleContext('en'));

/** Blocos visíveis, sem NBSP, para comparar texto. */
const blocks = text => text.replace(/\u00a0/g, ' ').split('\n\n');
const flat = text => text.replace(/\u00a0/g, ' ');
const attr = (html, name) => {
  const match = html.match(new RegExp(name + '="([^"]*)"'));
  return match ? match[1]
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&') : null;
};

// ─── PATRIMÔNIO ──────────────────────────────────────────────────────────────

const ACCOUNTS = {
  onBudget: [
    { name: 'Conta B', balance: 423050 },
    { name: 'Conta Corrente A', balance: -85000 },
    { name: 'Cartão Dólar USD', balance: 125000 },
  ],
  offBudget: [
    { name: 'Imóvel', balance: 65000000 },
    { name: 'Dívida Imóvel', balance: -48635000 },
  ],
};
const NET = 16703050;

test('patrimônio: explica o que entra e o que fica de fora, sem repetir valores nem contas', () => {
  const text = pt.netWorthTip({
    period: 'junho de 2026', current: true, accounts: ACCOUNTS, netWorth: NET,
  });
  const [composition, notes] = blocks(text);
  assert.match(composition, /^Tudo o que você tem menos tudo o que deve: contas, investimentos, previdência, FGTS e imóvel, menos cartões e financiamentos\. Contas em dólar só entram quando há cotação oficial \(PTAX\)\.\nImóvel, previdência e FGTS não servem para o dia a dia\./);
  assert.doesNotMatch(flat(text), /Ativos:|Dívidas:|Ilíquido:|Patrimônio:|R\$ 654\.230,50|R\$ 167\.030,50|dia útil anterior|soma das contas dentro e fora/);
  assert.equal(notes.includes('Fotografia dos saldos na última sincronização.'), true);
  assert.match(notes, /A partir de novembro de 2026 o patrimônio inclui as contas no exterior, convertidas pela PTAX/);
});

test('patrimônio fechado: fechamento em vez de fotografia e data da sincronização quando houver', () => {
  const text = pt.netWorthTip({
    period: 'maio de 2026', current: false, accounts: ACCOUNTS, netWorth: NET, asOf: '2026-06-30',
  });
  const [, notes] = blocks(text);
  assert.match(notes, /Saldos registrados no fechamento do mês\./);
  assert.match(notes, /Última sincronização em 30\/06\/2026\./);
  assert.doesNotMatch(flat(text), /Fotografia dos saldos|Patrimônio:/);
});

test('patrimônio: conta sem saldo sincronizado não vira zero; sobra a nota', () => {
  const text = pt.netWorthTip({
    period: 'junho de 2026', current: true,
    accounts: { onBudget: [{ name: 'Conta B', balance: null }, { name: 'Conta Corrente A', balance: -1000 }], offBudget: [] },
    netWorth: -1000,
  });
  const [composition, notes] = blocks(text);
  assert.match(composition, /^Tudo o que você tem menos tudo o que deve/);
  assert.match(notes, /Contas sem saldo sincronizado ficam fora da soma do patrimônio\./);
  assert.doesNotMatch(flat(text), /R\$ 0,00|Ativos e dívidas indisponíveis|Patrimônio: −R\$ 10,00/);
});

test('patrimônio em inglês usa o formato e o vocabulário do shell', () => {
  const [composition, notes] = blocks(en.netWorthTip({
    period: 'June 2026', current: true, accounts: ACCOUNTS, netWorth: NET,
  }));
  assert.match(composition, /^Everything you own minus everything you owe: accounts, investments, pension, FGTS and property, minus cards and loans\. Dollar accounts only enter when there is an official rate \(PTAX\)\.\nProperty, pension and FGTS are not for everyday use\./);
  assert.match(notes, /Snapshot of balances at the latest sync\./);
  assert.match(notes, /From November 2026 net worth includes accounts abroad, converted at the PTAX rate/);
  assert.doesNotMatch(flat(composition), /Assets:|Debts:|Net worth:|R\$/);
});

// ─── INDICADORES (CDI, TR/INPC) ──────────────────────────────────────────────

const NOW = new Date('2026-06-15T12:00:00Z');

test('chip CDI: indicador e referência na composição, valor com a fonte no resultado, defasagem nas notas', () => {
  const html = pt.cdiIndicatorChip({ series: { cdi: {
    value: 13.65, refDate: '2026-06-11', available: true, source: 'BCB SGS 4389',
  } } }, NOW);
  assert.match(html, />CDI 13,65%<\/a>/);
  const [composition, result, notes] = blocks(attr(html, 'data-tooltip') || '');
  assert.equal(composition, 'Indicador: CDI\nReferência: 11/06/2026');
  assert.equal(result, 'Valor: 13,65% a.a. · BCB SGS 4389');
  assert.match(notes, /Defasagem: 4 dias\./);
  assert.match(notes, /Referência de mercado da Reserva; não é rendimento contratado\./);
});

test('chip CDI desatualizado preserva a leitura e avisa na nota; sem valor não há chip', () => {
  const stale = pt.cdiIndicatorChip({ series: { cdi: {
    value: 13.65, refDate: '2026-06-11', available: false, source: 'BCB SGS 4389',
  } } }, NOW);
  assert.match(blocks(attr(stale, 'data-tooltip') || '')[2], /Indicador desatualizado/);
  assert.equal(pt.cdiIndicatorChip({ series: { cdi: { value: null, refDate: null, available: false } } }, NOW), '');
  assert.equal(pt.cdiIndicatorChip(null, NOW), '');
});

test('indexador TR/INPC: valor e competência separados; defasagem e taxa contratual nas notas', () => {
  const card = { contract: { indexador: 'INPC', juros: { taxa: 0.0091, periodo: 'mensal' } } };
  const indicators = { series: { inpc: {
    value: 0.26, refDate: '2026-08-01', available: true, source: 'IBGE via BCB SGS 188',
  } } };
  const html = pt.debtIndicatorChip(card, indicators, new Date('2026-08-15T12:00:00Z'));
  assert.match(html, />INPC 0,26%<\/a>/);
  const [composition, result, notes] = blocks(attr(html, 'data-tooltip') || '');
  assert.equal(composition, 'Indicador: INPC\nCompetência: Ago/26');
  assert.equal(result, 'Valor: 0,26% no mês · IBGE via BCB SGS 188');
  assert.match(notes, /Defasagem: 14 dias\./);
  assert.match(notes, /O contrato cobra 0,91% a\.m\. além do INPC; o índice oficial não é a taxa efetiva\./);
});

test('indexador em inglês mantém a unidade traduzida e o formato do shell', () => {
  const card = { contract: { indexador: 'TR', juros: { taxa: 0.047, periodo: 'anual' } } };
  const indicators = { series: { tr: {
    value: 0.1687, refDate: '2026-06-01', available: true, source: 'BCB SGS 226',
  } } };
  const [composition, result, notes] = blocks(attr(
    en.debtIndicatorChip(card, indicators, NOW), 'data-tooltip') || '');
  assert.equal(composition, 'Indicator: TR\nReference period: Jun/26');
  assert.equal(result, 'Value: 0.17% per month · BCB SGS 226');
  assert.match(notes, /Lag: 14 days\./);
  assert.match(notes, /The contract charges 4\.7% per year on top of TR; the official index is not the effective contract rate\./);
});

// ─── DÍVIDA DESATUALIZADA ────────────────────────────────────────────────────

test('dívida desatualizada: data e dias na composição, saldo e consequência no resultado, atualização nas notas', () => {
  const badge = pt.debtFreshnessBadge({
    balance: -180350000,
    debtFreshness: { lastEntryDate: '2026-07-25', daysSince: 53, stale: true },
  });
  assert.equal(badge?.badge, 'desatualizada');
  const [composition, result, notes] = blocks(badge?.detail || '');
  assert.equal(composition, 'Último lançamento: 25/07/2026\nDias sem lançamento: 53');
  assert.equal(result, 'Saldo devedor: −R$ 1.803.500,00 · último lançamento em 25/07/2026');
  assert.equal(notes, 'Atualize a dívida no Actual com os lançamentos desde 25/07/2026.');
});

test('dívida sem lançamento ou sem saldo não inventa data nem zero', () => {
  const semLancamento = pt.debtFreshnessBadge({
    balance: -250000, debtFreshness: { lastEntryDate: null, daysSince: null, stale: true },
  });
  const [composition, result, notes] = blocks(semLancamento?.detail || '');
  assert.equal(composition, 'Último lançamento: nenhum registro');
  assert.equal(result, 'Saldo devedor: −R$ 2.500,00 · sem lançamento registrado');
  assert.equal(notes, 'Atualize a dívida no Actual para incluir os lançamentos recentes.');

  const semSaldo = pt.debtFreshnessBadge({
    debtFreshness: { lastEntryDate: '2026-07-25', daysSince: 53, stale: true },
  });
  assert.equal(blocks(semSaldo?.detail || '')[1], 'Saldo devedor indisponível');
  assert.doesNotMatch(flat(semSaldo?.detail || ''), /R\$ 0,00/);
});

test('dívida desatualizada em inglês', () => {
  const badge = en.debtFreshnessBadge({
    balance: -180350000,
    debtFreshness: { lastEntryDate: '2026-07-25', daysSince: 53, stale: true },
  });
  const [composition, result, notes] = blocks(badge?.detail || '');
  assert.equal(composition, 'Last entry: Jul 25, 2026\nDays without an entry: 53');
  assert.equal(result, 'Debt balance: −R$ 1,803,500.00 · last entry on Jul 25, 2026');
  assert.equal(notes, 'Update the debt in Actual with entries since Jul 25, 2026.');
});

// ─── ARTEFATOS DE IMPORTAÇÃO DO CARTÃO ──────────────────────────────────────

const ARTEFATOS = [
  { type: 'invoice-carryover', label: 'abertura de fatura que repete a anterior', date: '2026-08-14',
    amount: -8000, description: 'TOTAL DA FATURA ANTERIOR', reimportDeleted: true },
  { type: 'payment-copy', label: 'cópia do pagamento da fatura', date: '2026-08-20',
    amount: 8000, description: 'Pagamento recebido', reimportDeleted: true },
];

test('artefato de importação: linhas na composição, efeito líquido no resultado, correção nas notas', () => {
  const flag = pt.importArtifactFlag({ name: 'Cartão A', balance: -8000, importArtifacts: ARTEFATOS });
  assert.equal(flag?.summary, '2 linhas a apagar no Actual');
  assert.equal(flag?.label, 'Importação do cartão com problema. 2 linhas a apagar no Actual');
  const [composition, result, notes] = blocks(flag?.detail || '');
  assert.match(composition, /^Linhas afetadas no cartão: 2\n/);
  assert.match(composition, /abertura de fatura que repete a anterior em 14\/08 \(−R\$ 80,00\) "TOTAL DA FATURA ANTERIOR"/);
  assert.match(composition, /cópia do pagamento da fatura em 20\/08 \(R\$ 80,00\) "Pagamento recebido"/);
  assert.equal(result, 'Efeito líquido no saldo: R$ 0,00');
  assert.equal(notes, 'Apague estas linhas no Actual para corrigir o saldo.\nAntes, desligue a reimportação de apagadas.');
});

test('artefato sem valor não vira zero no efeito; reimportação desligada não repete a orientação', () => {
  const flag = pt.importArtifactFlag({ name: 'Cartão A', balance: -5692, importArtifacts: [
    { type: 'payment-copy', label: 'cópia do pagamento da fatura', date: '2026-09-25',
      amount: null, description: null, reimportDeleted: false },
  ] });
  const [composition, result, notes] = blocks(flag?.detail || '');
  assert.match(composition, /cópia do pagamento da fatura em 25\/09 \(sem valor\)/);
  assert.equal(result, 'Efeito líquido no saldo indisponível: há linha sem valor');
  assert.equal(notes, 'Apague estas linhas no Actual para corrigir o saldo.');
  assert.doesNotMatch(flat(flag?.detail || ''), /R\$ 0,00/);
});

test('artefato de importação em inglês', () => {
  const flag = en.importArtifactFlag({ name: 'Card A', balance: -8000, importArtifacts: ARTEFATOS });
  assert.equal(flag?.summary, '2 entries to delete in Actual');
  const [composition, result, notes] = blocks(flag?.detail || '');
  assert.match(composition, /^Affected entries on the card: 2\n/);
  assert.match(composition, /statement opening that repeats the previous statement on Aug 14 \(−R\$ 80\.00\) "TOTAL DA FATURA ANTERIOR"/);
  assert.equal(result, 'Net effect on balance: R$ 0.00');
  assert.equal(notes, 'Delete these entries in Actual to correct the balance.\nFirst, disable reimporting deleted entries.');
});

test('faixa de atenção usa o resumo curto, não o tooltip em blocos', () => {
  const card = { id: 'a', name: 'Cartão A', importArtifacts: ARTEFATOS };
  const banner = pt.cardAttentionBanner({ onBudget: [card], offBudget: [] }, {});
  assert.equal(banner?.cards[0].reasons[0].text, '2 linhas a apagar no Actual');
  assert.doesNotMatch(banner?.cards[0].reasons[0].text || '', /\n/);
});

// ─── PATRIMÔNIO: contas ilíquidas (FGTS, previdência) ────────────────────────

const ILLIQUID = [
  { name: 'FGTS Caixa', papel: 'fgts', balance: 4000000, lastEntry: '2026-09-30', lastStatement: '2026-05-10', stale: true },
  { name: 'Previdência minha', papel: 'previdencia', balance: 2000000, lastEntry: '2026-09-30', lastStatement: '2026-09-01', stale: false },
  { name: 'Plano filhos', papel: 'previdencia', balance: 500000, lastEntry: null, lastStatement: null, stale: true },
  { name: 'Imóvel', papel: 'patrimonio', balance: 65000000, lastEntry: null, lastStatement: null, stale: false },
];
const WITH_ILLIQUID = {
  onBudget: [{ name: 'Conta B', balance: 423050 }],
  offBudget: ILLIQUID.map(({ name, balance }) => ({ name, balance })),
};
const REFERENCE = { fgtsAccumulated: { month: '2026-09', valor: 9000000 }, insuredCapital: { month: '2026-09', valor: 30000000 } };

test('patrimônio: contas ilíquidas mostram só a data do último lançamento, sem valores', () => {
  const [composition] = blocks(pt.netWorthTip({
    period: 'outubro de 2026', current: true, accounts: { ...WITH_ILLIQUID, illiquid: ILLIQUID }, netWorth: 71923050,
  }));
  assert.match(composition, /FGTS Caixa: último lançamento em 30\/09\/2026\./);
  assert.match(composition, /Previdência minha: último lançamento em 30\/09\/2026\./);
  assert.match(composition, /Plano filhos: sem lançamento\./);
  assert.match(composition, /Imóvel: sem lançamento\./);
  assert.doesNotMatch(flat(composition), /R\$|Ilíquido|Patrimônio ·|Previdência ·/);
});

test('patrimônio: saldo atualizado pelo extrato, aviso após 90 dias e referências do holerite só como nota', () => {
  const text = pt.netWorthTip({
    period: 'outubro de 2026', current: true, accounts: { ...WITH_ILLIQUID, illiquid: ILLIQUID }, netWorth: 71923050,
    payrollReference: REFERENCE,
  });
  const [composition, notes] = blocks(text);
  assert.match(composition, /Tudo o que você tem menos tudo o que deve/);
  assert.doesNotMatch(flat(text), /Patrimônio: R\$|R\$ 719\.230,50|Ilíquido:/, 'o valor do cabeçalho não se repete');
  assert.match(notes, /FGTS Caixa: saldo atualizado pelo extrato em 10\/05\/2026/);
  assert.match(notes, /FGTS Caixa: mais de 90 dias sem ajuste de saldo/);
  assert.match(notes, /Previdência minha: saldo atualizado pelo extrato em 01\/09\/2026/);
  assert.doesNotMatch(notes, /Previdência minha: mais de 90 dias/);
  assert.match(notes, /Plano filhos: nenhum ajuste de saldo pelo extrato \(só lançamentos do holerite\)/);
  assert.match(notes, /Plano filhos: mais de 90 dias sem ajuste de saldo/);
  assert.doesNotMatch(notes, /Imóvel: /);
  assert.match(notes, /Contribuições de FGTS acumuladas, segundo o holerite de Set\/26: R\$ 90\.000,00\. Não é o saldo da conta, que já desconta saques\./);
  assert.match(notes, /Capital segurado no holerite de Set\/26: R\$ 300\.000,00 · só informação, não entra no patrimônio/);
});

test('patrimônio sem contas ilíquidas não cita extrato; em inglês também traduz', () => {
  const text = pt.netWorthTip({ period: 'junho de 2026', current: true, accounts: ACCOUNTS, netWorth: NET });
  assert.doesNotMatch(flat(text), /Ilíquido|extrato/);
  const [composition, notes] = blocks(en.netWorthTip({
    period: 'October 2026', current: true, accounts: { ...WITH_ILLIQUID, illiquid: ILLIQUID }, netWorth: 71923050, payrollReference: REFERENCE,
  }));
  assert.match(composition, /FGTS Caixa: last entry on Sep 30, 2026\./);
  assert.doesNotMatch(flat(composition), /Illiquid|R\$/);
  assert.match(notes, /FGTS Caixa: balance last updated from the statement on May 10, 2026/);
  assert.match(notes, /Accumulated FGTS contributions, according to the Sep\/26 payslip/);
});

// ─── CARTÃO: OS TRÊS NÚMEROS ─────────────────────────────────────────────────

const CARD = {
  name: 'Cartão Visa B', balance: -720035,
  cardNumbers: {
    currentBill: { amount: 904595, due: '2026-11-05', closing: '2026-10-29', source: 'estimated' },
    used: { amount: 1033356 },
    available: { amount: 226644, stale: false, collectedAt: '2026-11-04T02:29:00.000Z' },
    reconciliation: null,
  },
};

test('cartão: o valor da linha é a fatura atual negativa, com rótulo e vencimento', () => {
  const view = pt.cardNumbersView(CARD);
  assert.equal(view.rowValue.amount, -904595);
  assert.match(flat(view.rowValue.label), /Fatura atual \(vence 05\/11/);
});

test('cartão: fatura estimada leva o rótulo "estimada"; publicada não', () => {
  const estimated = pt.cardNumbersView(CARD);
  assert.match(flat(estimated.bill.label), /estimada/);
  const published = pt.cardNumbersView({ ...CARD, cardNumbers: {
    ...CARD.cardNumbers, currentBill: { ...CARD.cardNumbers.currentBill, source: 'published' } } });
  assert.doesNotMatch(flat(published.bill.label), /estimada/);
});

test('cartão: tooltips dizem o que cada número inclui (fatura × parcelas futuras)', () => {
  const view = pt.cardNumbersView(CARD);
  assert.match(flat(view.bill.tooltip), /Total até hoje/);
  assert.match(flat(view.bill.tooltip), /não inclui as parcelas futuras/i);
  assert.match(flat(view.used.tooltip), /parcelas futuras/i);
  assert.match(flat(view.available.tooltip), /limite total/i);
});

test('cartão: disponível com coleta velha mostra hora e dia da coleta', () => {
  const view = pt.cardNumbersView({ ...CARD, cardNumbers: { ...CARD.cardNumbers,
    available: { amount: 226644, stale: true, collectedAt: '2026-11-01T13:07:00.000Z' } } });
  assert.match(flat(view.available.note), /coleta \d{2}:\d{2}\/\d{2}/);
});

test('cartão: divergência vira aviso com razão, banco e coleta', () => {
  const view = pt.cardNumbersView({ ...CARD, cardNumbers: { ...CARD.cardNumbers,
    reconciliation: { ledger: 1051123, bank: 1033356, collectedAt: '2026-11-04T05:29:00.000Z' } } });
  assert.match(flat(view.warning), /razão R\$ 10\.511,23 · banco R\$ 10\.333,56 · coleta \d{2}:\d{2}/);
});

test('cartão em BRL: os três tooltips e o aviso usam R$, como os valores visíveis', () => {
  const view = pt.cardNumbersView({ ...CARD, cardNumbers: { ...CARD.cardNumbers,
    reconciliation: { ledger: 1051123, bank: 1033356, collectedAt: '2026-11-04T05:29:00.000Z' } } });
  const tooltips = [view.bill.tooltip, view.used.tooltip, view.available.tooltip, view.rowValue.tooltip];
  for (const text of tooltips) {
    assert.match(flat(text), /R\$ /, 'o tooltip do cartão em reais não pode trocar a moeda');
    assert.doesNotMatch(flat(text), /US\$/, 'o tooltip do cartão em reais não pode mostrar dólar');
  }
  assert.match(flat(view.bill.tooltip), /R\$ 9\.045,95/);
  assert.match(flat(view.used.tooltip), /R\$ 10\.333,56/);
  assert.match(flat(view.available.tooltip), /R\$ 2\.266,44/);
  assert.match(flat(view.warning), /razão R\$ 10\.511,23 · banco R\$ 10\.333,56/);
});

test('cartão em USD: tooltips, aviso e linha da conta usam US$, sem conversão', () => {
  const view = pt.cardNumbersView({
    ...CARD,
    name: 'Cartão Dólar USD',
    cardNumbers: { ...CARD.cardNumbers,
      reconciliation: { ledger: 1051123, bank: 1033356, collectedAt: '2026-11-04T05:29:00.000Z' } },
  });
  // Os centavos continuam os mesmos: só o rótulo/formato da moeda muda.
  assert.equal(view.bill.amount, 904595);
  assert.equal(view.used.amount, 1033356);
  assert.equal(view.available.amount, 226644);
  assert.equal(view.rowValue.amount, -904595);
  const tooltips = [view.bill.tooltip, view.used.tooltip, view.available.tooltip, view.rowValue.tooltip];
  for (const text of tooltips) {
    assert.match(flat(text), /US\$ /, 'o cartão em dólar imprime US$ também no tooltip');
    assert.doesNotMatch(flat(text), /R\$/, 'o cartão em dólar não pode voltar a imprimir R$');
  }
  assert.match(flat(view.bill.tooltip), /US\$ 9\.045,95/);
  assert.match(flat(view.used.tooltip), /US\$ 10\.333,56/);
  assert.match(flat(view.available.tooltip), /US\$ 2\.266,44/);
  assert.match(flat(view.warning), /razão US\$ 10\.511,23 · banco US\$ 10\.333,56/);
  assert.doesNotMatch(flat(view.warning), /R\$/);
  assert.equal(view.rowValue.tooltip, view.bill.tooltip,
    'a linha da conta reaproveita exatamente o tooltip da fatura');
});

test('cartão: em inglês usa os mesmos números com rótulos em inglês', () => {
  const view = en.cardNumbersView(CARD);
  assert.match(flat(view.bill.label), /Current bill/);
  assert.match(flat(view.used.label), /Limit used/);
});

test('cartão sem fatura nem perfil: sem valor de linha novo, sem números inventados', () => {
  const view = pt.cardNumbersView({ name: 'CC vazio', balance: -1000,
    cardNumbers: { currentBill: null, used: null, available: null, reconciliation: null } });
  assert.equal(view.rowValue, null);
  assert.equal(view.bill, null);
  assert.equal(view.used, null);
  assert.equal(view.available, null);
  assert.equal(view.warning, null);
  assert.equal(view.empty, true);
  assert.equal(pt.cardNumbersView({ name: 'Conta', balance: 1 }), null);
});

test('patrimônio: conta em USD segue a cotação oficial sem memória de cálculo; sem cotação, o aviso', () => {
  const accounts = { onBudget: [{ name: 'Conta B', balance: 100000 }, { name: 'Wise USD', balance: -20000 }], offBudget: [] };
  const com = pt.netWorthTip({ period: 'novembro de 2026', current: true, accounts, netWorth: 0, ptax: { value: 5, refDate: '2026-11-09' } });
  assert.match(flat(com), /Contas em dólar só entram quando há cotação oficial \(PTAX\)\./);
  assert.doesNotMatch(flat(com), /No exterior:|×|R\$|dia útil anterior/);
  const sem = pt.netWorthTip({ period: 'novembro de 2026', current: true, accounts, netWorth: 100000 });
  assert.match(flat(sem), /Sem cotação do dólar disponível: as contas no exterior ficam fora do total/);
  assert.doesNotMatch(flat(sem), /No exterior:.*×|×|R\$|dia útil anterior/);
});

test('netWorthTip: mês fechado mantém a mesma explicação de câmbio e o aviso sem cotação', () => {
  const ptax = { value: 5, refDate: '2026-10-30' };
  const base = { period: 'outubro de 2026', current: false, netWorth: 0 };
  const com = flat(pt.netWorthTip({ ...base, ptax, accounts: {
    onBudget: [{ name: 'CC', balance: 100000 }], offBudget: [{ name: 'Wise USD', balance: 1000 }] } }));
  assert.match(com, /Contas em dólar só entram quando há cotação oficial \(PTAX\)\./);
  assert.doesNotMatch(com, /No exterior:.*×|×|incluído no patrimônio|dia útil anterior/);
  const sem = flat(pt.netWorthTip({ ...base, accounts: {
    onBudget: [{ name: 'CC', balance: 100000 }], offBudget: [{ name: 'Wise USD', balance: 1000 }] } }));
  assert.match(sem, /Sem cotação do dólar disponível: as contas no exterior ficam fora do total\./);
});
