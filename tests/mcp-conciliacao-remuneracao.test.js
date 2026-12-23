'use strict';
// Ferramenta MCP `conciliacao_remuneracao`: cada folha ligada ao crédito bancário do líquido
// pela conferência existente, com paginação por cursor assinado. Dados sintéticos.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runTool } = require('../daemon/mcp-tool-calls.js');
const { checkNetCredits } = require('../actual/holerite-conferencia.js');
const { PAYSLIP_TYPES } = require('../actual/holerite.js');
const { fakeSources, TODAY } = require('./_mcp-fixture.js');
const { createToolbox } = require('../daemon/pergunte-tools.js');

const TOOL = 'conciliacao_remuneracao';

const folha = (competencia, tipo, disponibilidade, extra = {}) => ({ competencia, tipo, parcela: null,
  disponibilidade, bancoCredito: null, totalVencimentos: 500000, totalDescontos: 100000,
  liquido: 400000, rubricas: [], ...extra });

const credito = (id, date, amount = 400000) => ({ id, date, amount, accountId: 'a1',
  categoryId: 'c3' });

/** Fontes com a conferência real sobre os créditos dados; `credits` null = extrato ilegível. */
function sourcesFor(list, credits = [], extra = {}) {
  const holerites = Object.fromEntries(list.map(p => [`${p.competencia}:${p.tipo}`, p]));
  const conference = credits === null ? null : { items: checkNetCredits({ payslips: list, credits,
    salaryCategoryIds: new Set(['c3']), banks: {}, today: TODAY }) };
  return { ...fakeSources(),
    payslips: async () => ({ schemaVersion: 2, naturezas: {}, bancos: {}, holerites }),
    holerite: async () => ({ history: [], conference }), ...extra };
}

const ask = (sources, args) => runTool(sources, TOOL, args);
const ANO = { from: '2025-01', to: '2026-12' };

test('F02.1: residual é vencimentos − descontos − líquido e é 0 em folha válida', async () => {
  const sources = sourcesFor([folha('2026-04', 'mensal', '2026-04-30')],
    [credito('tx-1', '2026-04-30')]);
  const out = await ask(sources, ANO);
  assert.equal(out.currency, 'BRL');
  assert.deepEqual(out.rows, [{ id: '2026-04:mensal', competencia: '2026-04',
    disponibilidade: '2026-04-30', tipo: 'mensal', parcela: null, vencimentos: 5000,
    descontos: 1000, liquido: 4000, residual: 0, status: 'ok', credit: 4000, difference: 0,
    transactionRef: 'tx-1', comprovado: true }]);
  assert.deepEqual(out.totals, { BRL: { folhas: 1, vencimentos: 5000, descontos: 1000,
    liquido: 4000, residual: 0, comprovadas: 1, creditoComprovado: 4000 } });
  assert.equal(out.statementAvailable, true);
});

test('F02.1: folha que não fecha mostra o residual em vez de escondê-lo', async () => {
  const out = await ask(sourcesFor([folha('2026-04', 'mensal', null, { liquido: 399900 })]), ANO);
  assert.equal(out.rows[0].residual, 1);
});

test('F02.6: folha de novembro paga em dezembro segue o recognition', async () => {
  const sources = sourcesFor([folha('2025-11', 'mensal', '2025-12-05')],
    [credito('tx-nov', '2025-12-05')]);
  const mes = async (month, recognition) => (await ask(sources,
    { from: month, to: month, ...(recognition ? { recognition } : {}) })).rows.map(r => r.id);
  assert.deepEqual(await mes('2025-11'), ['2025-11:mensal']);
  assert.deepEqual(await mes('2025-12'), []);
  assert.deepEqual(await mes('2025-11', 'competence'), ['2025-11:mensal']);
  assert.deepEqual(await mes('2025-12', 'availability'), ['2025-11:mensal']);
  assert.deepEqual(await mes('2025-11', 'availability'), []);
});

test('F02.7: sem crédito conciliado, comprovado é false e não há depósito afirmado', async () => {
  const list = [folha('2026-03', 'mensal', '2026-03-30'), folha('2026-06', 'mensal', '2026-06-30'),
    folha('2026-06', 'plr', '2026-06-11'), folha('2026-05', 'ferias', null)];
  const out = await ask(sourcesFor(list), ANO);
  assert.deepEqual(out.rows.map(r => r.status).sort(), ['missing', 'noDate', 'pending', 'upcoming']);
  for (const row of out.rows) {
    assert.deepEqual([row.comprovado, row.credit, row.difference, row.transactionRef],
      [false, null, null, null], row.id);
  }
  assert.deepEqual([out.totals.BRL.comprovadas, out.totals.BRL.creditoComprovado], [0, 0]);
});

test('D9: comprovado segue a tolerância da conferência; divergente não comprova', async () => {
  const sources = sourcesFor([folha('2026-03', 'mensal', '2026-03-30'),
    folha('2026-04', 'mensal', '2026-04-30')],
  [credito('perto', '2026-03-30', 400001), credito('longe', '2026-04-30', 350000)]);
  const [abril, marco] = (await ask(sources, ANO)).rows;
  assert.deepEqual([marco.status, marco.comprovado, marco.difference], ['ok', true, 0.01]);
  assert.deepEqual([abril.status, abril.comprovado, abril.credit, abril.difference,
    abril.transactionRef], ['divergent', false, 3500, -500, 'longe']);
});

test('extrato ilegível: status e comprovação desconhecidos, nunca zero', async () => {
  const out = await ask(sourcesFor([folha('2026-04', 'mensal', '2026-04-30')], null), ANO);
  assert.equal(out.statementAvailable, false);
  assert.deepEqual([out.rows[0].status, out.rows[0].comprovado, out.rows[0].credit],
    [null, false, null]);
  assert.deepEqual([out.totals.BRL.comprovadas, out.totals.BRL.creditoComprovado], [null, null]);
});

test('tipo: mensal, 13º, férias e PLR; os demais saem como outro', async () => {
  const out = await ask(sourcesFor(PAYSLIP_TYPES.map(t => folha('2026-04', t, null))), ANO);
  assert.deepEqual(Object.fromEntries(out.rows.map(r => [r.id.split(':')[1], r.tipo])), {
    mensal: 'mensal', ferias: 'ferias', decimoTerceiro: 'decimoTerceiro', plr: 'plr',
    adiantamento: 'outro', rescisao: 'outro', outro: 'outro' });
});

/** 30 competências × 7 tipos = 210 folhas: a página de 200 corta uma competência ao meio. */
const muitas = () => Array.from({ length: 30 }, (_, i) =>
  `${2024 + Math.floor(i / 12)}-${String(i % 12 + 1).padStart(2, '0')}`)
  .flatMap(month => PAYSLIP_TYPES.map(tipo => folha(month, tipo, null)));
const TRINTA = { from: '2024-01', to: '2026-06' };

test('paginação por competência + id não repete nem perde folha da mesma competência', async () => {
  const sources = sourcesFor(muitas());
  const first = await ask(sources, TRINTA);
  const second = await ask(sources, { ...TRINTA, cursor: first.nextCursor });
  assert.equal(first.rows.length, 200);
  assert.equal(second.rows.length, 10);
  assert.equal(second.nextCursor, undefined);
  assert.equal(first.rows.at(-1).competencia, second.rows[0].competencia);
  assert.equal(new Set([...first.rows, ...second.rows].map(r => r.id)).size, 210);
  assert.equal(second.totals.BRL.folhas, 210, 'totais são do período, não da página');
});

test('cursor de outro filtro ou outro orçamento é recusado', async () => {
  const sources = sourcesFor(muitas());
  const { nextCursor } = await ask(sources, TRINTA);
  for (const args of [{ ...TRINTA, to: '2026-05' }, { ...TRINTA, recognition: 'availability' }]) {
    await assert.rejects(ask(sources, { ...args, cursor: nextCursor }), /invalid_cursor.*filtros/);
  }
  const other = { ...sources, budgetId: () => 'outro-orcamento' };
  await assert.rejects(ask(other, { ...TRINTA, cursor: nextCursor }), /invalid_cursor.*orçamento/);
  await ask(sources, { ...TRINTA, recognition: 'competence', cursor: nextCursor });
});

test('entrada: from e to obrigatórios, em ordem e no formato', async () => {
  const sources = sourcesFor([]);
  for (const args of [{}, { from: '2026-01' }, { from: '2026-05', to: '2026-04' },
    { from: '2026-1', to: '2026-04' }, { from: '2026-01', to: '2026-04', recognition: 'caixa' }]) {
    await assert.rejects(ask(sources, args), /invalid_arguments/, JSON.stringify(args));
  }
  assert.deepEqual((await ask(sources, ANO)).totals, {});
});

test('dados alterados entre páginas: aviso inteiro, sem o corte dos textos de terceiros', async () => {
  const list = muitas();
  const { nextCursor } = await ask(sourcesFor(list), TRINTA);
  const out = await ask(sourcesFor(list.slice(1)), { ...TRINTA, cursor: nextCursor });
  assert.equal(out.aviso.code, 'dados_alterados');
  assert.match(out.aviso.message, /refaça a consulta sem cursor\.$/);
});

test('Pergunte: bloco com crédito só quando houver e dinheiro formatado para o modelo', async () => {
  const sources = sourcesFor([folha('2026-04', 'mensal', '2026-04-30'),
    folha('2026-03', 'mensal', '2026-03-30')], [credito('tx-1', '2026-04-30')]);
  const { handlers, blocks } = createToolbox({ catalogs: { categories: [], payees: [], accounts: [] },
    today: TODAY, transactions: sources.transactions, recurring: sources.recurring,
    allowance: sources.allowance, sources });
  const facts = await handlers[TOOL]({ from: '2026-01', to: '2026-06' });
  const [block] = blocks([{ ok: true, name: TOOL }]);
  assert.deepEqual(block.colunas, ['liquido', 'credito', 'diferenca']);
  assert.deepEqual(block.linhas.map(l => [l.detailKey, l.valores.map(v => v.amount)]),
    [['ok', [400000, 400000, 0]], ['missing', [400000, null, null]]]);
  assert.equal(block.source.href, '/holerite');
  const dados = JSON.stringify(facts.dados);
  assert.match(dados, /"creditoComprovado":"R\$ 4\.000,00"/);
  assert.match(dados, /"vencimentos":"R\$ 5\.000,00"/);
  assert.match(dados, /"residual":"R\$ 0,00"/);
  assert.match(dados, /"folhas":2/);
  for (const locale of ['pt-BR', 'en']) {
    const texts = require(`../locales/${locale}/pergunte.json`);
    assert.ok(texts.block.title[TOOL], `${locale}: falta o título do bloco`);
  }
});

const RUBRICAS_EFEITOS = [
  { codigo: '10', descricao: 'Salário', tipo: 'vencimento', natureza: 'provento', valor: 500000 },
  { codigo: '30', descricao: 'Previdência', tipo: 'desconto', natureza: 'previdencia', valor: 100000 },
];

/** Uma folha com rubricas e as leituras que o efeito de cada uma consulta. */
function comRubricas(list = [folha('2026-04', 'mensal', '2026-04-30', { rubricas: RUBRICAS_EFEITOS })]) {
  const asked = [];
  const sources = sourcesFor(list, [], { payrollEvidence: async months => {
    asked.push(...months);
    return { contas: [], contractsDoc: null, fgtsStatement: {}, months: Object.fromEntries(months
      .map(month => [month, { budgetedLoanAccounts: [], aportes: [100000], investmentAccountId: null }])) };
  } });
  return { sources, asked };
}

test('efeitos: só quando pedidos, em reais e sem alterar os campos da folha', async () => {
  const { sources, asked } = comRubricas();
  const [sem] = (await ask(sources, ANO)).rows;
  assert.equal(sem.efeitos, undefined);
  assert.deepEqual(asked, [], 'sem pedido, nenhuma leitura a mais');
  const [{ efeitos, ...row }] = (await ask(sources, { ...ANO, efeitos: true })).rows;
  assert.deepEqual(row, sem);
  assert.deepEqual(asked, ['2026-04']);
  assert.deepEqual(efeitos.ponte, { bruto: 5000, liquido: 4000, impostos: 0, retencoes: 1000,
    compensacao: 0, rendaEconomica: 5000, rendaEconomicaReconhecida: 5000, residual: 0 });
  assert.deepEqual([efeitos.rubricas[1].valor, efeitos.rubricas[1].wealth, efeitos.wealthBridge.total],
    [1000, 1000, 1000]);
});

test('efeitos: página menor, e o cursor continua de onde parou', async () => {
  const { sources } = comRubricas(muitas());
  const first = await ask(sources, { ...TRINTA, efeitos: true });
  const second = await ask(sources, { ...TRINTA, efeitos: true, cursor: first.nextCursor });
  assert.deepEqual([first.rows.length, second.rows.length], [24, 24]);
  assert.equal(new Set([...first.rows, ...second.rows].map(r => r.id)).size, 48);
});

/** Quatro competências × sete tipos = 28 folhas, todas com previdência. */
const EFEITOS_MESES = ['2026-01', '2026-02', '2026-03', '2026-04'];
const EFEITOS_PERIODO = { from: '2026-01', to: '2026-04' };
const folhasComPrevidencia = () => EFEITOS_MESES.flatMap(month =>
  PAYSLIP_TYPES.map(tipo => folha(month, tipo, null, { rubricas: RUBRICAS_EFEITOS,
    fgtsRecolher: 100000 })));

test('efeitos: mudar só a evidência entre páginas gera aviso', async () => {
  const fgts = { statement: {} };
  const sources = sourcesFor(folhasComPrevidencia(), [], { payrollEvidence: async months => ({
    contas: [], contractsDoc: null, fgtsStatement: fgts.statement,
    months: Object.fromEntries(months.map(month => [month, { budgetedLoanAccounts: [],
      aportes: [], investmentAccountId: null }])) }) });
  const args = { ...EFEITOS_PERIODO, efeitos: true };
  const first = await ask(sources, args);
  assert.equal(first.rows.length, 24);
  const same = await ask(sources, { ...args, cursor: first.nextCursor });
  assert.equal(same.aviso, undefined, 'sem mudança não há aviso');
  // Extrato do FGTS passa a comprovar o recolhido: só a evidência muda, nenhuma folha.
  fgts.statement = Object.fromEntries(EFEITOS_MESES.map(month => [month, 700000]));
  const changed = await ask(sources, { ...args, cursor: first.nextCursor });
  assert.equal(changed.aviso.code, 'dados_alterados',
    'mudar só o extrato do FGTS tem de invalidar a página');
});

test('Pergunte: o dinheiro dos efeitos vai formatado para o modelo', async () => {
  const { sources } = comRubricas();
  const { handlers } = createToolbox({ catalogs: { categories: [], payees: [], accounts: [] },
    today: TODAY, transactions: sources.transactions, recurring: sources.recurring,
    allowance: sources.allowance, sources });
  const dados = JSON.stringify((await handlers[TOOL]({ ...ANO, efeitos: true })).dados);
  for (const key of ['wealth', 'retencoes', 'rendaEconomica', 'aReconhecer', 'jaReconhecido']) {
    assert.match(dados, new RegExp(`"${key}":"R\\$ `), key);
  }
});
