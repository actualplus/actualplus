'use strict';
// `analise_desvios_orcamentarios` com `incluirRevisao`: orçado atual contra o primeiro registro do
// mês. Dados sintéticos; registro e Plano em centavos, saída em reais.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runTool } = require('../daemon/mcp-tool-calls.js');
const { fakeSources } = require('./_mcp-fixture.js');
const { compararComRegistro } = require('../daemon/mcp-desvios-revisao.js');

const MES = '2026-06';

/** @param {Record<string, number|null>} budgets orçado do mês por categoria, em centavos */
function registro(budgets, extra = {}) {
  return {
    budgetId: 'orcamento-sintetico', month: MES, emittedAt: '2026-06-01T12:00:00.000Z', asOf: '2026-06-01',
    origin: 'opening', appVersion: '1.0.0', formatVersion: 1, budgetMode: 'tracking', months: [202606, 202607],
    categories: Object.entries(budgets).map(([id, budget]) => ({ id, kind: 'expense', values: [0, 0],
      budget: [budget, 999], source: ['', ''] })),
    events: [], ...extra,
  };
}

const cat = (id, budgeted, realized) => ({ id, name: id, budgeted, spent: realized, realized });
function plano(categories, mode = 'tracking') {
  return { regime: 'current', expenses: { total: 1 }, budgetSemantics: { mode },
    other: { budgeted: 0, spent: 0, groups: [{ id: 'g1', group: 'Grupo', categories }] } };
}
/** aumentado, reduzido e igual */
const BASE = [cat('mais', 120000, 130000), cat('menos', 50000, 70000), cat('igual', 30000, 10000)];
const REGISTRADO = { mais: 100000, menos: 80000, igual: 30000 };

const fontes = (rec, data = plano(BASE), extra = {}) => ({ ...fakeSources(), plano: async () => data,
  primeiroRegistroDoMes: () => ({ estado: 'ok', registro: rec }), ...extra });
const rodar = (rec, args = {}, data) => runTool(fontes(rec, data), 'analise_desvios_orcamentarios',
  { mes: MES, incluirRevisao: true, ...args });
const linha = (result, key) => result.rows.find(row => row.chave === key);
const campos = row => [row.orcadoRegistrado, row.orcadoAtual, row.revisao, row.desvioContraRegistrado];

test('orçamento aumentado, reduzido e igual por categoria', async () => {
  const result = await rodar(registro(REGISTRADO));
  assert.deepEqual(campos(linha(result, 'mais')), [1000, 1200, 200, 300]);
  assert.deepEqual(campos(linha(result, 'menos')), [800, 500, -300, -100]);
  assert.deepEqual(campos(linha(result, 'igual')), [300, 300, 0, -200]);
  assert.equal(linha(result, 'mais').motivoRevisao, null);
});

test('identidade em centavos exatos, por categoria e no total', () => {
  const rows = [{ chave: 'a', id: 'a', orcado: 1010, realizado: 3033, desvio: 2023 },
    { chave: 'b', id: 'b', orcado: 2020, realizado: 1, desvio: -2019 }];
  const out = compararComRegistro({ registro: registro({ a: 7, b: 3000 }), mes: MES, modo: 'tracking', rows });
  for (const row of rows) {
    const c = out.linhas.get(row.id);
    assert.equal(c.desvioContraRegistrado, row.desvio + c.revisao);
  }
  const t = out.totais.comparavel;
  assert.equal(t.desvioContraRegistrado, t.desvioAtual + t.revisao);
  assert.deepEqual(t, { orcadoRegistrado: 3007, orcadoAtual: 3030, realizado: 3034, revisao: 23,
    desvioAtual: 4, desvioContraRegistrado: 27, revisaoRegistradoZero: 0 });
});

test('resumo declara fonte, totais, contagens e cobertura completa', async () => {
  const { revisaoOrcamento: r } = await rodar(registro(REGISTRADO));
  assert.equal(r.disponivel, true);
  assert.equal(r.base, 'primeiro registro do mês');
  assert.deepEqual(r.fonte, { emitidoEm: '2026-06-01T12:00:00.000Z', asOf: '2026-06-01', origem: 'opening', versao: 1 });
  assert.equal(r.aviso, null);
  assert.equal(r.totais.orcadoRegistrado, 2100);
  assert.deepEqual(r.totais.comparavel, { orcadoRegistrado: 2100, orcadoAtual: 2000, realizado: 2100,
    revisao: -100, desvioAtual: 100, desvioContraRegistrado: 0, revisaoRegistradoZero: 0 });
  assert.deepEqual(r.contagens, { categorias: 3, comparaveis: 3, semComparacao: 0, registradoZeroOuNaoGravado: 0,
    ausentesSemMovimento: 0, somenteNoRegistro: 0 });
  assert.deepEqual(r.cobertura, { parcial: false, motivo: null });
});

test('registro mid-month avisa que revisões anteriores não aparecem', async () => {
  const { revisaoOrcamento: r } = await rodar(registro(REGISTRADO, { origin: 'mid-month' }));
  assert.equal(r.fonte.origem, 'mid-month');
  assert.match(r.aviso, /anteriores ao registro não aparecem/);
});

/** Indisponível: nada vira zero, o orçado atual segue e o motivo aparece. */
async function indisponivel(rec, motivo, data) {
  const result = await rodar(rec, {}, data);
  const r = result.revisaoOrcamento;
  assert.deepEqual([r.disponivel, r.motivo, r.totais, r.contagens, r.somenteNoRegistro],
    [false, motivo, null, null, null]);
  assert.equal(r.cobertura.parcial, true);
  for (const row of result.rows) {
    assert.deepEqual([row.orcadoRegistrado, row.revisao, row.desvioContraRegistrado], [null, null, null]);
    assert.equal(row.motivoRevisao, motivo);
  }
  return result;
}

test('sem registro, registro absent, versão nova, mês fora e mês sem orçamento: null com motivo', async () => {
  await indisponivel(null, 'sem_registro');
  const { emittedAt, asOf, origin, budgetId, month, appVersion, formatVersion } = registro({});
  const absent = await indisponivel({ emittedAt, asOf, origin, budgetId, month, appVersion, formatVersion,
    absent: 'falha sintética' }, 'registro_de_ausencia');
  assert.equal(JSON.stringify(absent).includes('falha sintética'), false);
  await indisponivel(registro(REGISTRADO, { formatVersion: 2 }), 'versao_nao_suportada');
  await indisponivel(registro(REGISTRADO, { months: [202607, 202608] }), 'mes_fora_do_registro');
  await indisponivel(registro({ mais: null, menos: null, igual: null }), 'mes_sem_orcamento_no_registro');
});

test('tracking e envelope: envelope não guarda orçado e modo diferente não se compara', async () => {
  const envelope = registro({ mais: null, menos: null, igual: null }, { budgetMode: 'envelope' });
  await indisponivel(envelope, 'envelope_sem_orcado_no_registro', plano(BASE, 'envelope'));
  await indisponivel(envelope, 'modo_diferente');
  await indisponivel(registro(REGISTRADO), 'modo_diferente', plano(BASE, 'envelope'));
});

test('categoria criada depois: null com motivo e cobertura parcial', async () => {
  const result = await rodar(registro({ mais: 100000, menos: 80000 }));
  const nova = linha(result, 'igual');
  assert.deepEqual(campos(nova), [null, 300, null, null]);
  assert.equal(nova.motivoRevisao, 'categoria_ausente_no_registro');
  assert.deepEqual(result.revisaoOrcamento.cobertura, { parcial: true, motivo: 'categorias_sem_comparacao' });
  assert.equal(result.revisaoOrcamento.totais.comparavel.orcadoRegistrado, 1800);
});

test('categoria que saiu depois conta e soma no total registrado', async () => {
  const { revisaoOrcamento: r } = await rodar(registro({ ...REGISTRADO, saiu: 40000, semValor: 0 }));
  assert.deepEqual(r.somenteNoRegistro, [{ id: 'saiu', orcadoRegistrado: 400, motivo: 'categoria_fora_das_linhas_atuais' }]);
  assert.equal(r.contagens.somenteNoRegistro, 1);
  assert.equal(r.totais.orcadoRegistrado, 2500);
  assert.equal(r.totais.comparavel.orcadoRegistrado, 2100);
  assert.equal(r.cobertura.parcial, true);
});

test('receita, aporte e ajuste sintético do registro não entram como categoria que saiu', async () => {
  const rec = registro({ ...REGISTRADO, __forecast_unallocated__: 100, sal: 100, inv: 100 });
  rec.categories.find(c => c.id === 'sal').kind = 'income';
  rec.categories.find(c => c.id === 'inv').kind = 'contribution';
  assert.deepEqual((await rodar(rec)).revisaoOrcamento.somenteNoRegistro, []);
});

test('zero gravado é valor e ausente é null', async () => {
  const data = plano([cat('zero', 5000, 1000), { id: 'sem', name: 'sem', spent: 1000, realized: 1000 }]);
  const result = await rodar(registro({ zero: 0, sem: 2000 }), {}, data);
  assert.deepEqual(campos(linha(result, 'zero')), [0, 50, 50, 10]);
  assert.deepEqual(campos(linha(result, 'sem')), [20, null, null, -10]);
  assert.equal(linha(result, 'sem').motivoRevisao, 'orcado_atual_ausente');
  assert.equal(result.revisaoOrcamento.cobertura.parcial, true);
});

test('registrado zero com atual diferente de zero é marcado e somado à parte', async () => {
  const data = plano([...BASE, cat('novo', 80000, 70000)]);
  const result = await rodar(registro({ ...REGISTRADO, novo: 0 }), {}, data);
  const novo = linha(result, 'novo');
  assert.deepEqual(campos(novo), [0, 800, 800, 700]);
  assert.equal(novo.motivoRevisao, 'registrado_zero_ou_nao_gravado');
  const { totais, contagens, cobertura } = result.revisaoOrcamento;
  assert.equal(contagens.registradoZeroOuNaoGravado, 1);
  assert.equal(contagens.comparaveis, 4);
  assert.equal(totais.comparavel.revisao, 700);
  assert.equal(totais.comparavel.revisaoRegistradoZero, 800);
  assert.equal(totais.comparavel.desvioContraRegistrado, totais.comparavel.desvioAtual + totais.comparavel.revisao);
  assert.deepEqual(cobertura, { parcial: true, motivo: 'registrado_zero_ou_nao_gravado' });
});

test('registrado zero sem realizado é marcado, fora da parcela do total comparável', () => {
  const rows = [{ chave: 'a', id: 'a', orcado: 500, realizado: null, desvio: null }];
  const out = compararComRegistro({ registro: registro({ a: 0, b: 100 }), mes: MES, modo: 'tracking', rows });
  assert.equal(out.linhas.get('a').motivoRevisao, 'registrado_zero_ou_nao_gravado');
  assert.equal(out.contagens.registradoZeroOuNaoGravado, 1);
  assert.equal(out.totais.comparavel.revisaoRegistradoZero, null);
  assert.equal(out.cobertura.motivo, 'categorias_sem_comparacao');
});

test('registrado zero e atual zero não tem revisão a explicar', async () => {
  const result = await rodar(registro({ ...REGISTRADO, zero: 0 }), {}, plano([...BASE, cat('zero', 0, 1000)]));
  assert.equal(linha(result, 'zero').motivoRevisao, null);
  assert.equal(result.revisaoOrcamento.contagens.registradoZeroOuNaoGravado, 0);
  assert.equal(result.revisaoOrcamento.cobertura.parcial, false);
});

test('categoria dormente fica null, em contagem própria e sem cobertura parcial', async () => {
  const result = await rodar(registro(REGISTRADO), {}, plano([...BASE, cat('dorme', 0, 0)]));
  const dorme = linha(result, 'dorme');
  assert.deepEqual(campos(dorme), [null, 0, null, null]);
  assert.equal(dorme.motivoRevisao, 'categoria_ausente_no_registro');
  const { contagens, cobertura } = result.revisaoOrcamento;
  assert.deepEqual([contagens.categorias, contagens.comparaveis, contagens.semComparacao,
    contagens.ausentesSemMovimento], [4, 3, 0, 1]);
  assert.deepEqual(cobertura, { parcial: false, motivo: null });
});

test('ausente no registro com orçado ou realizado torna a cobertura parcial', async () => {
  for (const nova of [cat('nova', 100, 0), cat('nova', 0, 100)]) {
    const { revisaoOrcamento: r } = await rodar(registro(REGISTRADO), {}, plano([...BASE, nova]));
    assert.deepEqual([r.contagens.semComparacao, r.contagens.ausentesSemMovimento], [1, 0]);
    assert.equal(r.cobertura.parcial, true);
  }
});

test('fonte que falha ou orçamento sem id não viram zero', async () => {
  const falha = await runTool(fontes(null, undefined, { primeiroRegistroDoMes: () => { throw new Error('x'); } }),
    'analise_desvios_orcamentarios', { mes: MES, incluirRevisao: true });
  assert.equal(falha.revisaoOrcamento.motivo, 'fonte_indisponivel');
  const semFonte = await runTool(fontes(null, undefined,
    { primeiroRegistroDoMes: () => ({ estado: 'unavailable', motivo: 'orcamento_ambiguo' }) }),
  'analise_desvios_orcamentarios', { mes: MES, incluirRevisao: true });
  assert.equal(semFonte.revisaoOrcamento.motivo, 'orcamento_ambiguo');
});

test('mês futuro com a opção declara o motivo', async () => {
  const result = await rodar(registro(REGISTRADO), {}, { ...plano(BASE), regime: 'future' });
  assert.deepEqual([result.revisaoOrcamento.disponivel, result.revisaoOrcamento.motivo],
    [false, 'mes_futuro_sem_realizado']);
});

test('sem a opção a resposta é idêntica e o registro nem é lido', async () => {
  let leituras = 0;
  const sources = fontes(null, undefined, { primeiroRegistroDoMes: () => { leituras++; return { estado: 'ok', registro: null }; } });
  const semOpcao = await runTool(sources, 'analise_desvios_orcamentarios', { mes: MES });
  const falso = await runTool(sources, 'analise_desvios_orcamentarios', { mes: MES, incluirRevisao: false });
  const porGrupo = await runTool(sources, 'analise_desvios_orcamentarios', { mes: MES, agrupar: 'grupo', incluirRevisao: true });
  assert.deepEqual(falso, semOpcao);
  assert.equal('revisaoOrcamento' in porGrupo, false);
  assert.equal(leituras, 0);
  const com = await runTool(sources, 'analise_desvios_orcamentarios', { mes: MES, incluirRevisao: true });
  const { revisaoOrcamento: _bloco, rows, ...resto } = com;
  const { rows: originais, ...original } = semOpcao;
  assert.deepEqual(resto, original);
  assert.deepEqual(rows.map(row => row.chave), originais.map(row => row.chave));
});

test('cursor com e sem a opção não se misturam', async () => {
  const com = await rodar(registro(REGISTRADO), { limit: 1 });
  const sem = await runTool(fontes(null), 'analise_desvios_orcamentarios', { mes: MES, limit: 1 });
  await assert.rejects(runTool(fontes(null), 'analise_desvios_orcamentarios',
    { mes: MES, limit: 1, cursor: com.nextCursor }), /invalid_cursor/);
  await assert.rejects(rodar(registro(REGISTRADO), { limit: 1, cursor: sem.nextCursor }), /invalid_cursor/);
  const segunda = await rodar(registro(REGISTRADO), { limit: 1, cursor: com.nextCursor });
  assert.notEqual(segunda.rows[0].chave, com.rows[0].chave);
});
