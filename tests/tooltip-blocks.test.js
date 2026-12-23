'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { tooltipText } = require('../lib/tooltip-blocks.js');

test('tooltip-blocks: uma linha por parcela e blocos separados por linha em branco', () => {
  const text = tooltipText({
    composition: ['Período: até 30/10', 'Saldo R$ 100,00'],
    result: ['Disponível R$ 40,00'],
    notes: ['Receita futura fica fora', 'Cheque especial fica fora'],
  });
  assert.equal(text, 'Período: até 30/10\nSaldo R$ 100,00\n\nDisponível R$ 40,00\n\n'
    + 'Receita futura fica fora\nCheque especial fica fora');
});

test('tooltip-blocks: só linha ausente sai; zero continua e vira "R$ 0,00"', () => {
  const text = tooltipText({
    composition: ['Saldo R$ 0,00', null, undefined, '', 'Margem R$ 0,00'],
    result: [],
    notes: [null, 'Sem dados'],
  });
  assert.equal(text, 'Saldo R$ 0,00\nMargem R$ 0,00\n\nSem dados');
  assert.doesNotMatch(text, /\n\n\n/, 'nenhum bloco vazio deixa separador sobrando');
});

test('tooltip-blocks: bloco sem linhas não aparece e o vazio total é string vazia', () => {
  assert.equal(tooltipText({ composition: ['a'], result: [null, ''], notes: [] }), 'a');
  assert.equal(tooltipText({ result: ['—'], notes: undefined }), '—');
  assert.equal(tooltipText({}), '');
  assert.equal(tooltipText({ composition: null, result: null, notes: null }), '');
});

test('tooltip-blocks: números também são linhas (zero não some)', () => {
  assert.equal(tooltipText({ composition: [0, 1], result: [null], notes: [] }), '0\n1');
});

// ─── Guardião da regra de tooltip do CONTEXT.md ─────────────────────────────
// Número que pode ser lido de mais de um jeito precisa dizer o que soma e o
// que fica de fora. A lista abaixo é declarada: cada superfície ambígua tem um
// produtor de texto e o teste FALHA quando ele volta vazio, deixa de existir ou
// perde a paridade entre pt-BR e en. A presença no DOM é provada pelos testes
// de navegador de cada página.
const fs = require('node:fs');
const path = require('node:path');
const { createLocaleContext } = require('../lib/i18n');
const holerite = require('../web/holerite-model');
const contas = require('../web/contas-model');
const transacoes = require('../web/transacoes-model');

const ROOT = path.join(__dirname, '..');
const pt = createLocaleContext('pt-BR');
const en = createLocaleContext('en');
const holPt = holerite.createForLocale(pt);

/** @param {string} locale @param {string} ns @param {string} key */
function emailKey(locale, ns, key) {
  const data = JSON.parse(fs.readFileSync(path.join(ROOT, 'locales', locale, ns + '.json'), 'utf8'));
  return key.split('.').reduce((node, part) => node?.[part], data);
}

const PAYSLIP = {
  history: [{ month: '2026-05', type: 'mensal', net: 500000, savings: { total: 80000 } }],
  conference: null,
  accounts: [],
};
const DEBT = {
  name: 'Dívida Imóvel', balance: -1000000, freshness: null, installments: [],
  contract: {
    prestacao: 50000, prazoRemanescente: 10, amortizacao: 'SAC', desconto: 'folha',
    juros: { taxa: 0.01, periodo: 'mensal' },
  },
  effectiveAnnualCost: 0.24,
  bank: { cet: 0.3, installmentsPaid: 2, termMonths: 12, outstandingBalance: 1200000 },
};
const LIST_TOTALS = {
  future: false, income: 100000, expense: -40000, net: 60000, asOf: '2026-05-31',
};
const debtMetric = (model, label) => model.debtCardView(DEBT, null).metrics.find(m => m.label === label)?.tooltip;

const SURFACES = [
  { id: 'holerite.manchete', tip: loc => holerite.createForLocale(loc).headView(PAYSLIP, '2026-05', 'mensal')?.tooltip },
  { id: 'holerite.coluna-liquido', tip: loc => loc.t('holerite:page.netTip') },
  { id: 'holerite.coluna-poupanca', tip: loc => loc.t('holerite:page.savingsColumnTip') },
  { id: 'insights.manchete', tip: loc => loc.t('insights:head.tooltip') },
  { id: 'contas.divida-saldo', tip: loc => debtMetric(contas.createForLocale(loc), loc.t('contas:debt.balance')) },
  { id: 'contas.divida-prestacao', tip: loc => debtMetric(contas.createForLocale(loc), loc.t('contas:debt.installment')) },
  { id: 'contas.divida-prazo', tip: loc => debtMetric(contas.createForLocale(loc), loc.t('contas:debt.remainingTerm')) },
  { id: 'contas.divida-amortizacao', tip: loc => debtMetric(contas.createForLocale(loc), loc.t('contas:debt.amortization')) },
  { id: 'contas.divida-pagamento', tip: loc => debtMetric(contas.createForLocale(loc), loc.t('contas:debt.payment')) },
  { id: 'contas.divida-parcelas', tip: loc => debtMetric(contas.createForLocale(loc), loc.t('contas:debt.installments')) },
  { id: 'contas.divida-quitar', tip: loc => debtMetric(contas.createForLocale(loc), loc.t('contas:debt.payoff')) },
  { id: 'contas.divida-custo-anual', tip: loc => debtMetric(contas.createForLocale(loc), loc.t('contas:debt.annualCost')) },
  // O resumo da lista acumula recorte, perímetro, sinal e corte de hoje; ainda
  // assim fica em poucas frases. O teto maior é só dele.
  { id: 'transacoes.resumo-lista', max: 560, tip: loc => transacoes.createForLocale(loc).listTotalsTip(LIST_TOTALS) },
  { id: 'email.diario-agenda', tip: loc => emailKey(loc.locale, 'morning', 'hero.note') },
  { id: 'email.diario-gastos', tip: loc => emailKey(loc.locale, 'period', 'daily.note') },
  { id: 'email.semanal-gastos', tip: loc => emailKey(loc.locale, 'period', 'weekly.note') },
];

test('lista declarada de números ambíguos: todo tooltip existe e é curto, em pt-BR e en', () => {
  for (const surface of SURFACES) {
    for (const [name, loc] of [['pt-BR', pt], ['en', en]]) {
      const text = surface.tip(loc);
      assert.equal(typeof text, 'string', surface.id + ' (' + name + ') sem texto de tooltip');
      assert.ok(text.trim().length >= 20, surface.id + ' (' + name + ') com tooltip vazio ou curto demais');
      const max = surface.max || 420;
      assert.ok(text.length <= max, surface.id + ' (' + name + ') passou de duas frases: ' + text.length + ' caracteres');
    }
  }
});

test('números ambíguos: pt-BR e en não repetem o texto um do outro', () => {
  for (const surface of SURFACES) {
    const portuguese = String(surface.tip(pt)).replace(/\u00a0/g, ' ');
    const english = String(surface.tip(en)).replace(/\u00a0/g, ' ');
    assert.notEqual(portuguese, english, surface.id + ' sem paridade: os dois idiomas repetem o mesmo texto');
  }
});

test('transações: o resumo da lista nomeia o recorte, o sinal e as exclusões do perímetro', () => {
  const text = transacoes.createForLocale(pt).listTotalsTip(LIST_TOTALS).replace(/\u00a0/g, ' ');
  assert.match(text, /Recorte: os lançamentos da lista/);
  assert.match(text, /Entradas no recorte: \+R\$ 1\.000,00/);
  assert.match(text, /Saídas no recorte: −R\$ 400,00/);
  assert.match(text, /somam pelo sinal do valor: estorno de despesa entra nas entradas e reversão de receita, nas saídas/);
  assert.doesNotMatch(text, /Receita no recorte|Despesa no recorte/);
  assert.match(text, /Transferências, contas fora do orçamento e lançamentos em outra moeda ficam fora do total\./);
  assert.match(text, /este número muda com os filtros e a busca/);
  const english = transacoes.createForLocale(en).listTotalsTip(LIST_TOTALS).replace(/\u00a0/g, ' ');
  assert.match(english, /Inflows in the scope: \+R\$ 1,000\.00/);
  assert.match(english, /Outflows in the scope: −R\$ 400\.00/);
  assert.match(english, /add up by the sign of the amount/);
  assert.doesNotMatch(english, /Income in the scope|Expense in the scope/);
  assert.match(english, /changes with filters and search/);
});

test('holerite: a manchete separa líquido de FGTS e patrocinadora', () => {
  const text = holPt.headView(PAYSLIP, '2026-05', 'mensal').tooltip.replace(/\u00a0/g, ' ');
  assert.match(text, /^Competência: Maio 2026 · Mensal$/m);
  assert.match(text, /Líquido: R\$ 5\.000,00/);
  assert.match(text, /FGTS e patrocinadora ficam fora/);
});
