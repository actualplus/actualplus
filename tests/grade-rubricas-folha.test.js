'use strict';
// As linhas do holerite na grade abrem em rubricas que somam a linha ao centavo,
// no mês e na média. Banco e holerites sintéticos.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildHistoricalGrade } = require('../actual/grade-historica.js');
const { rub, slip, doc, mensal, plr, comCompensacao, report, gradeOf } =
  require('./_grade-holerite-fixture.js');
const { loadRelatorios } = require('./_relatorios-harness.js');
const { semNbsp } = require('./_web-harness.js');

/** @returns {any} */
const linha = (grade, labelKey) => grade.incomeSources.find(s => s.labelKey === labelKey);
const nomes = row => (row.cats || []).map(c => c.labelKey ?? c.cat);
const valores = row => Object.fromEntries((row.cats || []).map(c => [c.labelKey ?? c.cat, c.values]));
const media = values => {
  const lidos = values.filter(v => v != null);
  return Math.round(lidos.reduce((s, v) => s + v, 0) / lidos.length);
};

/** Cada mês e a média das rubricas somam a linha, ao centavo. */
function assertSoma(row) {
  row.values.forEach((total, i) => {
    const partes = row.cats.map(c => c.values[i]);
    if (total == null) return assert.ok(partes.every(v => v == null), `${row.cat}: mês sem dado`);
    assert.equal(partes.reduce((s, v) => s + v, 0), total, `${row.cat}: mês ${i}`);
  });
  assert.equal(row.cats.reduce((s, c) => s + c.avg, 0), media(row.values), `${row.cat}: média`);
}

const com = (r, codigo, descricao) => ({ ...r, rubricas: r.rubricas
  .map(item => item.codigo === codigo ? { ...item, descricao } : item) });

const salario = (folhas, credits = [600_000]) =>
  linha(gradeOf(report({ credits, rent: 100_000, payslips: doc(...folhas) })), 'net');
const destino = (grade, key) => grade.buckets.find(b => b.key === 'fixos').groups
  .find(g => g.origin === 'payroll').cats.find(c => c.labelKey === key);

test('salário líquido abre em vencimentos e tributos, maior primeiro', () => {
  const row = salario([mensal()]);
  assert.deepEqual(row.cats.map(c => [c.cat, c.values[0], c.origin]),
    [['1', 1_200_000, 'payroll'], ['(−) 2', -200_000, 'payroll']]);
  assertSoma(row);
});

const extraMensal = () => slip('adiantamento', '2026-08-15', [
  rub('1', 'vencimento', 100_000, 'provento'), rub('4', 'desconto', 5_000, 'saude')]);

test('a mesma rubrica em duas folhas do mês soma, na receita e no destino', () => {
  const grade = gradeOf(report({ credits: [600_000, 95_000], rent: 100_000,
    payslips: doc(mensal(), extraMensal()) }));
  assert.deepEqual(valores(linha(grade, 'net'))['1'], [1_300_000]);
  assert.deepEqual(valores(destino(grade, 'saude')), { 4: [55_000] });
});

test('folha sem crédito casado fica fora da receita, mas entra no destino de Fixos', () => {
  const semCredito = slip('adiantamento', '2026-08-15', [
    rub('8', 'vencimento', 100_000, 'provento'), rub('9', 'desconto', 5_000, 'saude')]);
  const grade = gradeOf(report({ credits: [600_000], rent: 100_000,
    payslips: doc(mensal(), semCredito) }));
  assert.equal(linha(grade, 'net'), undefined, 'casada só em parte');
  assert.deepEqual(valores(destino(grade, 'saude')), { 4: [50_000], 9: [5_000] });
});

test('extraordinária creditada: linha própria, só o líquido', () => {
  const grade = gradeOf(report({ credits: [600_000, 300_000], rent: 100_000,
    payslips: doc(mensal(), plr()) }));
  const row = linha(grade, 'netProfitSharing');
  assert.deepEqual(valores(row), { 1: [400_000], '(−) 2': [-70_000], '(−) 5': [-30_000] });
  assert.deepEqual(row.values, [300_000]);
  assert.deepEqual(valores(linha(grade, 'net'))['1'], [1_200_000]);
  assertSoma(row);
});

// PLR com duas previdências (30.000 e 20.000), líquido 2.800.
const plrDupla = () => slip('plr', '2026-08-15', [...plr().rubricas,
  rub('9', 'desconto', 20_000, 'previdencia')]);
const extraCom = contribution => linha(gradeOf(report({ credits: [600_000, plrDupla().liquido],
  rent: 100_000, contribution, payslips: doc(mensal(), plrDupla()),
  contas: [{ id: 'inv', rotulo: 'Previdência', papel: 'previdencia' }] })), 'netProfitSharing');

test('previdência extraordinária, aportada ou não: a linha é o líquido e mostra o desconto', () => {
  for (const contribution of [0, 30_000, 50_000]) {
    const row = extraCom(contribution);
    assert.deepEqual(row.values, [280_000]);
    assert.equal(row.cats.reduce((sum, c) => sum + c.values[0], 0), 280_000);
    assertSoma(row);
  }
});

test('compensação negativa, sem linha de salário, abre com o sinal da linha', () => {
  const soAdiantamento = slip('mensal', '2026-08-30', [rub('8', 'vencimento', 200_000, 'compensacao')]);
  // Desconto em folha sem crédito casado: o mês fica casado só em parte.
  const semCredito = slip('adiantamento', '2026-08-15', [
    rub('8', 'vencimento', 100_000, 'provento'), rub('9', 'desconto', 5_000, 'saude')]);
  const row = linha(gradeOf(report({ credits: [200_000], rent: 100_000,
    payslips: doc(soAdiantamento, semCredito) })), 'advanceOffset');
  assert.deepEqual(valores(row), { 8: [-200_000] });
  assertSoma(row);
});

test('compensação positiva: entra na linha do salário e sai das rubricas dela', () => {
  const grade = gradeOf(report({ credits: [400_000], rent: 100_000,
    payslips: doc(comCompensacao()) }));
  assert.equal(linha(grade, 'advanceOffset'), undefined);
  assert.deepEqual(linha(grade, 'net').values, [1_000_000]);
  assert.deepEqual(valores(linha(grade, 'net')), { 1: [1_200_000], '(−) 2': [-200_000] });
  assertSoma(linha(grade, 'net'));
});

/** Relatório mensal mínimo com o retido em `partes` ([código, descrição, valor]). */
function mes(month, retido, partes) {
  return { month, label: month, report: {
    income: { resultReceived: retido, receivedRaw: 0, categories: [],
      payroll: { state: 'regular', matchedRegularCompensation: 0, holdbacksComplete: true } },
    payrollRubrics: { compensation: [], extraordinary: [], salary: { parts: [], items: partes
      .map(([codigo, descricao, valor]) => ({ codigo, descricao, valor, data: `${month}-28` })) } },
    expenses: { total: 1 }, fixos: { spent: 1 },
  } };
}
const semDado = month => ({ month, label: month, report: null });
const gradeDe = (...meses) => buildHistoricalGrade(meses);

test('mês sem folha é zero e mês sem dado é null', () => {
  const row = linha(gradeDe(semDado('2026-05'), mes('2026-06', 0, []),
    mes('2026-07', 1_000, [['a', 'Saúde', 1_000]])), 'net');
  assert.deepEqual(valores(row), { Saúde: [null, 0, 1_000] });
  assertSoma(row);
});

test('rubrica que muda de descrição vale a da folha mais recente', () => {
  const row = linha(gradeDe(mes('2026-06', 100, [['a', 'Plano antigo', 100]]),
    mes('2026-07', 200, [['a', 'Plano novo', 200]])), 'net');
  assert.deepEqual(valores(row), { 'Plano novo': [100, 200] });
});

test('duas folhas no mês: a descrição é a da creditada por último', () => {
  const meses = mes('2026-07', 30, [['a', 'Depois', 10], ['a', 'Antes', 20]]);
  meses.report.payrollRubrics.salary.items[1].data = '2026-07-05';
  assert.deepEqual(valores(linha(gradeDe(meses), 'net')), { Depois: [30] });
});

test('média: as rubricas somam a média da linha mesmo com arredondamento', () => {
  const partes = [['a', 'A', 1], ['b', 'B', 1], ['c', 'C', 1]];
  const row = linha(gradeDe(mes('2026-06', 3, partes), mes('2026-07', 2, partes.slice(0, 2))),
    'net');
  assertSoma(row);
});

test('tela: a folha extraordinária tem dica própria, com os abatimentos', () => {
  const html = render(gradeOf(report({ credits: [600_000, 330_000 - 30_000], rent: 100_000,
    payslips: doc(mensal(), plr()) })));
  assert.match(html, /demais descontos do 13º, férias ou PLR, previdência inclusive/);
});

test('ordem: maior média absoluta primeiro, depois nome', () => {
  const row = linha(gradeDe(mes('2026-07', 40,
    [['z', 'Zeta', 10], ['b', 'Beta', -20], ['a', 'Alfa', 10], ['c', 'Gama', 40]])), 'net');
  assert.deepEqual(nomes(row), ['Gama', 'Beta', 'Alfa', 'Zeta']);
});

test('o que falta aparece em Diferença sem rubrica, por último e sem selo', () => {
  const row = linha(gradeDe(mes('2026-06', 1_000, [['a', 'Saúde', 1_000]]),
    mes('2026-07', 9_000, [['a', 'Saúde', 1_000]])), 'net');
  assert.deepEqual(valores(row), { Saúde: [1_000, 1_000], noDetail: [0, 8_000] });
  assert.deepEqual(row.cats.map(c => c.origin), ['payroll', 'transaction']);
  assertSoma(row);
});

test('sem rubrica nenhuma, a linha continua simples', () => {
  const row = linha(gradeDe(mes('2026-07', 500, [])), 'net');
  assert.equal(row.cats, undefined);
});

test('os totais da grade não mudam com a montagem pelas rubricas', () => {
  const spec = { credits: [400_000, 300_000], rent: 100_000, payslips: doc(comCompensacao(), plr()) };
  const r = report(spec);
  const comRubricas = gradeOf(r);
  const semRubricas = gradeOf({ ...r, payrollRubrics: undefined });
  assert.deepEqual(comRubricas.months, semRubricas.months);
  const soma = grade => grade.incomeSources.reduce((s, row) => s + row.values[0], 0);
  assert.equal(soma(comRubricas), soma(semRubricas));
});

test('descrição da rubrica vem da folha', () => {
  const folha = com(mensal(), '4', 'Plano de saúde');
  const grade = gradeOf(report({ credits: [600_000], rent: 100_000, payslips: doc(folha) }));
  assert.ok(nomes(destino(grade, 'saude')).includes('Plano de saúde'));
});

const render = grade => {
  const { api, host } = loadRelatorios();
  api.renderGrade(grade, [], [], []);
  return semNbsp(host.innerHTML);
};
const CHAVE = 'relatorios\\.grade\\.receita::payroll::net';

test('tela: a linha vira grupo recolhido, com selo no grupo e nas rubricas', () => {
  const html = render(gradeDe(mes('2026-07', 1_500, [['a', 'Saúde', 1_000]])));
  assert.match(html, new RegExp(`data-dobra="${CHAVE}" data-dobra-padrao="fechado"`));
  const grupo = html.slice(html.indexOf('data-grp="receita::payroll::net"'),
    html.indexOf('>Diferença sem rubrica<'));
  assert.match(grupo, /<span class="trunc">Salário líquido de tributos <span[^>]*payslip-badge/);
  assert.match(grupo, /grade-c-lbl" role="rowheader">Saúde <span[^>]*payslip-badge/);
  assert.doesNotMatch(html, />Diferença sem rubrica <span/);
});

test('tela: sem rubrica a linha continua simples, sem seta', () => {
  const html = render(gradeDe(mes('2026-07', 500, [])));
  assert.doesNotMatch(html, /data-grp="receita::payroll::/);
  assert.match(html, /role="rowheader"[^>]*>Salário líquido de tributos <span/);
});

test('tela: a descrição da rubrica é escapada', () => {
  const html = render(gradeDe(mes('2026-07', 100, [['a', '<img src=x onerror=alert(1)>', 100]])));
  assert.doesNotMatch(html, /<img src=x/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
});

test('tela: a coluna de média usa a média que fecha com a linha', () => {
  const partes = [['a', 'A', 100], ['b', 'B', 100], ['c', 'C', 100]];
  const grade = gradeDe(mes('2026-06', 300, partes), mes('2026-07', 200, partes.slice(0, 2)));
  const row = linha(grade, 'net');
  const html = render(grade);
  assert.deepEqual(row.cats.map(c => c.avg), [100, 100, 50]);
  for (const c of row.cats) {
    assert.ok(html.includes(`média de 2 meses: R$ ${(c.avg / 100).toFixed(2).replace('.', ',')}`), c.cat);
  }
});

test('tela: o tooltip da linha diz o que é e onde está o destino dos descontos', () => {
  const html = render(gradeDe(mes('2026-07', 100, [['a', 'Base', 100]])));
  assert.match(html, /Vencimentos menos tributos \(INSS e IRRF\)/);
  assert.match(html, /destino dos descontos aparece em Fixos/);
});

test('tela: a categoria de um destino abre em rubricas, num grupo dentro do grupo', () => {
  const html = render(gradeOf(report({ credits: [600_000], rent: 100_000, payslips: doc(mensal()) })));
  assert.match(html, /data-grp="grupo::fixos::payroll:deductions::saude"/);
  assert.match(html, /data-dobra="relatorios\.grade\.grupo::fixos::payroll:deductions::saude" data-dobra-padrao="fechado"/);
  assert.match(html, /data-dobra-legado="relatorios\.grade\.fixos::payroll::Despesas descontadas no holerite::saude"/);
});
