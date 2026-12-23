'use strict';
// Compensação do adiantamento do 13º entre holerites do mesmo ano, por disponibilidade.
// Fixtures sintéticas; nenhum dado pessoal.
require('./_setup');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const H = require('../actual/holerite.js');
const { effectsOfMonth } = require('../actual/holerite-efeitos.js');
const { buildPayrollMonth } = require('../actual/plano.js');
const { salaryXray } = require('../actual/holerite-raio-x.js');
const { emBanco } = require('./_documentos.js');

const LOANS = [];
const store = () => H.createPayslipStore(emBanco(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'holerite-comp-')), 'holerites.json')));
const rub = (codigo, descricao, tipo, valor, natureza = 'provento') =>
  ({ codigo, descricao, referencia: null, tipo, valor, natureza, saldoDevedor: null });
const confirmAll = doc => Object.fromEntries(doc.rubricas.map(r => [r.codigo, { natureza: r.natureza }]));

/** 1ª parcela do 13º: provento de 1.000, sem descontos. */
const primeira13 = () => ({
  competencia: '2026-11', tipo: 'decimoTerceiro', parcela: 1, disponibilidade: '2026-11-30',
  rubricas: [rub('0950', '1ª parcela 13º salário 50%', 'vencimento', 100000)],
  totalVencimentos: 100000, totalDescontos: 0, liquido: 100000,
});

/** 2ª parcela: bruto 2.400, impostos 400, previdência 200 e o desconto de 1.000 da 1ª parcela. */
const segunda13 = (naturezaDesconto = 'outro') => ({
  competencia: '2026-12', tipo: 'decimoTerceiro', parcela: 2, disponibilidade: '2026-12-18',
  rubricas: [
    rub('0951', '13º salário integral', 'vencimento', 240000),
    rub('1951', 'INSS s/ 13º', 'desconto', 40000, 'imposto'),
    rub('2951', 'Contrib. PREV s/ 13º', 'desconto', 20000, 'previdencia'),
    rub('1953', 'Desconto 1º parc. 13º pg', 'desconto', 100000, naturezaDesconto),
  ],
  totalVencimentos: 240000, totalDescontos: 160000, liquido: 80000,
});

const preview = (doc, stored, choices = {}) =>
  H.previewPayslip({ doc, store: stored, loans: LOANS, balanceOf: () => null, choices });
const save = (stored, doc, choices = confirmAll(doc)) => H.applyPayslip({ doc, choices, store: stored, loans: LOANS });

const EVIDENCE = { contas: [], contractsDoc: null, months: {}, fgtsStatement: {} };
const efeitos = (slips, month) => effectsOfMonth({ payslips: slips, month, naturezas: {}, evidence: EVIDENCE });

test('FR01-A: desconto do adiantamento do 13º vira compensação, não consumo nem aporte', () => {
  const saved = store();
  save(saved, primeira13());
  const view = preview(segunda13(), saved);
  const desconto = view.rubricas.find(r => r.codigo === '1953');
  assert.equal(desconto.natureza, 'compensacao');
  assert.equal(view.cobertura.status, 'complete');
  assert.equal(view.pares.length, 1);
  assert.equal(view.pares[0].origem, 'outroHolerite');

  save(saved, segunda13(), { ...confirmAll(segunda13()), 1953: { natureza: 'compensacao' } });
  const record = saved.read().holerites['2026-12:decimoTerceiro'];
  const efeito = efeitos([record], '2026-12').get(record);
  const linha = efeito.rubricas.find(r => r.rubrica === '1953');
  assert.deepEqual([linha.economic, linha.cash, linha.wealth], ['neutro', 'retido', 0]);
  const plano = buildPayrollMonth({ payslips: [record], month: '2026-12' });
  assert.equal(plano.fixed.total, 0, 'compensação não vira despesa de Fixos');
});

test('FR01-B: cada parcela entra na disponibilidade; agregado = 2.000 e 2ª soma só o incremento de 1.000', () => {
  const saved = store();
  save(saved, primeira13());
  save(saved, segunda13(), { ...confirmAll(segunda13()), 1953: { natureza: 'compensacao' } });
  const primeira = saved.read().holerites['2026-11:decimoTerceiro'];
  const segunda = saved.read().holerites['2026-12:decimoTerceiro'];

  const novembro = efeitos([primeira], '2026-11').get(primeira).ponte;
  const dezembro = efeitos([segunda], '2026-12').get(segunda).ponte;
  assert.equal(novembro.rendaEconomica, 100000);
  assert.equal(dezembro.rendaEconomica, 200000, 'bruto − impostos permanece publicado');
  assert.equal(dezembro.rendaEconomicaReconhecida, 100000, 'só o incremento da 2ª parcela');
  assert.equal(dezembro.retencoes, 20000);
  assert.equal(dezembro.compensacao, 100000);
  assert.equal(dezembro.residual, 0);
  assert.equal(novembro.rendaEconomicaReconhecida + dezembro.rendaEconomicaReconhecida, 200000);
});

test('FR01-C: sem a 1ª parcela no mesmo ano, mantém a classificação e sinaliza cobertura parcial', () => {
  const vazio = store();
  const outro = preview(segunda13(), vazio);
  assert.equal(outro.rubricas.find(r => r.codigo === '1953').natureza, 'outro');
  assert.equal(outro.cobertura.status, 'partial');
  assert.match(outro.cobertura.motivo, /1953/);

  const sugerida = preview(segunda13('compensacao'), vazio);
  assert.equal(sugerida.rubricas.find(r => r.codigo === '1953').natureza, 'outro',
    'sugestão solta de compensação sem par continua rebaixada');
  assert.equal(sugerida.cobertura.status, 'partial');
});

test('FR01-D: rubrica desconhecida e folha sem compensação ficam inalteradas', () => {
  const saved = store();
  save(saved, primeira13());
  const doc = segunda13();
  doc.rubricas[1] = rub('1951', 'INSS s/ 13º', 'desconto', 40000, 'outro');
  const view = preview(doc, saved);
  assert.equal(view.rubricas.find(r => r.codigo === '1951').natureza, 'outro');
  assert.equal(view.rubricas.find(r => r.codigo === '1953').natureza, 'compensacao');

  const mensal = { ...primeira13(), tipo: 'mensal', parcela: null, competencia: '2026-10',
    disponibilidade: '2026-10-30', rubricas: [rub('0001', 'SALARIO BASE', 'vencimento', 100000)],
    totalVencimentos: 100000, totalDescontos: 0, liquido: 100000 };
  const semCompensacao = preview(mensal, saved);
  assert.equal(semCompensacao.cobertura, null);
  assert.equal(semCompensacao.rubricas[0].natureza, 'provento');
});

test('FR01-E: raio-x e consumidores mostram a compensação no bloco próprio', () => {
  const doc = segunda13('compensacao');
  const record = /** @type {any} */ ({ ...doc, rubricas: doc.rubricas.map(r => (r.codigo === '1953' ? { ...r } : r)) });
  const xray = salaryXray({ schemaVersion: 2, naturezas: {}, holerites: { '2026-12:decimoTerceiro': record }, bancos: {} }, '2026-12');
  const secao = xray.sections[0];
  assert.equal(secao.rubricas.find(r => r.codigo === '1953').block, 'compensacao');
  assert.equal(secao.gross, 240000);
  const efeito = efeitos([record], '2026-12').get(record);
  assert.equal(efeito.ponte.compensacao, 100000);
  assert.equal(efeito.ponte.retencoes, 20000);
});

test('FR01-F: prévia e efeitos não mutam os holerites recebidos', () => {
  const saved = store();
  save(saved, primeira13());
  const doc = segunda13();
  const antes = structuredClone(doc);
  preview(doc, saved);
  efeitos([doc], '2026-12');
  assert.deepEqual(doc, antes);
});

test('FR01-G: vencimento de compensação (estorno) não volta como receita reconhecida', () => {
  const doc = /** @type {any} */ ({
    competencia: '2026-12', tipo: 'mensal', parcela: null, disponibilidade: '2026-12-30',
    rubricas: [rub('0001', 'SALARIO BASE', 'vencimento', 500000), rub('0100', 'Reav. mês anterior', 'vencimento', 10000, 'compensacao')],
    totalVencimentos: 510000, totalDescontos: 0, liquido: 510000,
  });
  const ponte = efeitos([doc], '2026-12').get(doc).ponte;
  assert.equal(ponte.compensacao, -10000);
  assert.equal(ponte.rendaEconomica, 500000);
  assert.equal(ponte.rendaEconomicaReconhecida, 500000, 'o estorno já está fora do bruto');
});

test('FR01-H: estorno no mesmo holerite não reduz o abatimento do adiantamento do 13º', () => {
  const saved = store();
  save(saved, primeira13());
  save(saved, segunda13(), { ...confirmAll(segunda13()), 1953: { natureza: 'compensacao' } });
  const segunda = saved.read().holerites['2026-12:decimoTerceiro'];

  const sem = efeitos([segunda], '2026-12').get(segunda).ponte;
  assert.equal(sem.rendaEconomicaReconhecida, 100000);
  assert.equal(sem.liquido, 80000);
  assert.equal(sem.residual, 0);

  const comEstorno = /** @type {any} */ ({ ...segunda,
    rubricas: [...segunda.rubricas, rub('0100', 'Estorno de desconto anterior', 'vencimento', 10000, 'compensacao')],
    totalVencimentos: segunda.totalVencimentos + 10000, liquido: segunda.liquido + 10000 });
  const com = efeitos([comEstorno], '2026-12').get(comEstorno).ponte;
  assert.equal(com.rendaEconomicaReconhecida, 100000, 'o estorno não volta como renda reconhecida');
  assert.equal(com.rendaEconomica, sem.rendaEconomica, 'o estorno já está fora do bruto');
  assert.equal(com.compensacao, 90000, 'a compensação líquida continua publicada');
  assert.equal(com.liquido, 90000);
  assert.equal(com.residual, 0, 'a ponte fecha');
});

test('FR01-I: pares provento × desconto se anulam; sem adiantamento e só com estorno seguem iguais', () => {
  const par = /** @type {any} */ ({
    competencia: '2026-12', tipo: 'mensal', parcela: null, disponibilidade: '2026-12-30',
    rubricas: [rub('0001', 'SALARIO BASE', 'vencimento', 500000),
      rub('0100', 'Gratif. Férias reav.', 'vencimento', 300000, 'compensacao'),
      rub('1100', 'Desc. Gratif. Férias', 'desconto', 300000, 'compensacao')],
    totalVencimentos: 800000, totalDescontos: 300000, liquido: 500000,
  });
  const parPonte = efeitos([par], '2026-12').get(par).ponte;
  assert.equal(parPonte.compensacao, 0);
  assert.equal(parPonte.rendaEconomicaReconhecida, 500000, 'o par de compensação não abate a renda');

  const semAdiantamento = /** @type {any} */ ({ ...par,
    rubricas: [rub('0001', 'SALARIO BASE', 'vencimento', 500000)], totalVencimentos: 500000, totalDescontos: 0 });
  assert.equal(efeitos([semAdiantamento], '2026-12').get(semAdiantamento).ponte.rendaEconomicaReconhecida, 500000);

  const soEstorno = /** @type {any} */ ({ ...par,
    rubricas: [rub('0001', 'SALARIO BASE', 'vencimento', 500000),
      rub('0100', 'Estorno de desconto anterior', 'vencimento', 10000, 'compensacao')],
    totalVencimentos: 510000, totalDescontos: 0, liquido: 510000 });
  const estornoPonte = efeitos([soEstorno], '2026-12').get(soEstorno).ponte;
  assert.equal(estornoPonte.rendaEconomicaReconhecida, 500000);
  assert.equal(estornoPonte.compensacao, -10000);
});

test('FR01-J: par neutro de compensação sem descrição em comum não abate a renda', () => {
  // "Reav. adiantamento" e "Adiantamento de férias" se anulam pelo valor, mas as descrições não
  // se relacionam: a classificação confirmada por código não pode depender da heurística de texto.
  const doc = /** @type {any} */ ({
    competencia: '2026-12', tipo: 'mensal', parcela: null, disponibilidade: '2026-12-30',
    rubricas: [rub('0001', 'SALARIO BASE', 'vencimento', 500000),
      rub('MC20', 'Reav. adiantamento', 'vencimento', 150000, 'compensacao'),
      rub('MC22', 'Adiantamento de ferias', 'desconto', 150000, 'compensacao')],
    totalVencimentos: 650000, totalDescontos: 150000, liquido: 500000,
  });
  const ponte = efeitos([doc], '2026-12').get(doc).ponte;
  assert.equal(ponte.compensacao, 0, 'o par neutro se anula');
  assert.equal(ponte.rendaEconomica, 500000);
  assert.equal(ponte.rendaEconomicaReconhecida, 500000, 'o par neutro não é adiantamento de mês anterior');
  assert.equal(ponte.residual, 0, 'a ponte fecha');
});
