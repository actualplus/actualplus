'use strict';
// `simular_cenario`: antes e depois das operações do cenário da Projeção, na base pedida,
// sem escrever nada.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const { runTool } = require('../daemon/mcp-tool-calls.js');
const { TOOLS } = require('../daemon/mcp-tools.js');
const { CAMPOS } = require('../daemon/mcp-cenario-operacoes.js');
const { blocoGenerico, fatosReais } = require('../daemon/pergunte-blocos.js');
const { createToolbox } = require('../daemon/pergunte-tools.js');
const { payload } = require('./_mcp-cenario-fixture.js');

const TOOL = 'simular_cenario';
const fontes = data => ({ today: () => '2026-10-12', forecast: async () => data });
/** @param {any[]} operacoes @param {{data?: any, base?: string}} [opcoes] */
const simular = (operacoes, { data = payload(), base } = {}) =>
  runTool(fontes(data), TOOL, { operacoes, ...(base ? { base } : {}) });
const mes = (result, chave) => result.meses.find(row => row.mes === chave);
const hash = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');

const CORTE = { tipo: 'categoria', categoriaId: 'rest', modo: 'percentual', valor: -50, de: '2026-11', ate: '2026-11' };
const COMPRA = { tipo: 'avulso', direcao: 'compra', nome: 'Geladeira', valor: 3000, parcelas: 3,
  data: '2026-10-20', categoriaId: 'rest', contaId: 'banco' };
const AMORTIZAR = { tipo: 'divida', dividaId: 'emp', efeito: 'reduzir_prazo', valor: 2000, data: '2026-10-15' };

test('sem operação, antes e depois são iguais e a base é a projetada', async () => {
  const result = await simular([]);
  assert.equal(result.base, 'projetado');
  assert.equal(result.baseRotulo, 'Projetado');
  assert.equal(result.meses.length, 4);
  const outubro = mes(result, '2026-10');
  assert.equal(outubro.emAndamento, true);
  assert.deepEqual(outubro.antes, { receita: 8000, despesa: 2940.02, aportes: 500, fechamento: 5059.98 });
  assert.deepEqual(outubro.depois, outubro.antes);
  assert.deepEqual(outubro.diferenca, { receita: 0, despesa: 0, aportes: 0, fechamento: 0 });
  // Sem operação, a janela também é idêntica dos dois lados.
  assert.deepEqual(result.janela60Dias.antes, result.janela60Dias.depois);
  assert.equal(result.janela60Dias.diferencaMenorSaldo, 0);
});

test('janela60Dias publica os campos explícitos do esgotamento, com a mesma fronteira', async () => {
  const antes = (await simular([])).janela60Dias.antes;
  assert.equal(antes.creditoAcabaEm, '2026-10-20');
  assert.equal(antes.primeiraDataEsgotamento, '2026-10-20');
  assert.equal(antes.creditoEsgotaNaJanela, true);
  assert.equal(antes.creditoEsgotadoHoje, false);
  assert.equal(antes.creditoEsgotado, false, 'campo legado continua com o mesmo tipo');
  assert.equal(antes.limiteConsiderado, 500);
  assert.equal(antes.disponivel, 1500);
  assert.equal(antes.cobertura, 'completa');
  assert.equal(antes.motivo, null);
});

test('janela60Dias: saldo exatamente no limite é esgotado hoje ou na janela', async () => {
  const hoje = payload();
  hoje.accountCash.accounts[0].balance = -50000;
  hoje.accountCash.events = [];
  const esgotadoHoje = (await simular([], { data: hoje })).janela60Dias.antes;
  assert.equal(esgotadoHoje.creditoEsgotadoHoje, true);
  assert.equal(esgotadoHoje.creditoEsgotado, true);
  assert.equal(esgotadoHoje.creditoAcabaEm, null);

  const futuro = payload();
  futuro.accountCash.accounts[0].balance = 50000;
  /** @type {any} */ (futuro.accountCash).events = [{ id: 'x', kind: 'schedule', name: 'Saída',
    date: '2026-10-20', amount: -100000, account: 'banco', overdue: false }];
  const esgotadoNaJanela = (await simular([], { data: futuro })).janela60Dias.antes;
  assert.equal(esgotadoNaJanela.creditoEsgotadoHoje, false);
  assert.equal(esgotadoNaJanela.creditoEsgotaNaJanela, true);
  assert.equal(esgotadoNaJanela.creditoAcabaEm, '2026-10-20',
    'a fronteira da janela também é <=: -500 no limite de 500');
});

test('janela60Dias: limite desconhecido sai null com motivo, nunca zero nem falso', async () => {
  const data = payload();
  data.accountCash.accounts[0].limite = null;
  const hoje = (await simular([], { data })).janela60Dias.antes;
  assert.equal(hoje.creditoEsgotadoHoje, null);
  assert.equal(hoje.creditoEsgotaNaJanela, null);
  assert.equal(hoje.primeiraDataEsgotamento, null);
  assert.equal(hoje.limiteConsiderado, null);
  assert.equal(hoje.disponivel, null);
  assert.equal(hoje.creditoEsgotado, false, 'campo legado boolean não muda de tipo');
  assert.equal(hoje.creditoAcabaEm, null);
  assert.equal(hoje.cobertura, 'indisponivel');
  assert.match(hoje.motivo, /limite.*desconhecido|não informado/i);
});

test('compra no banco muda o menor saldo no dia em que ela sai', async () => {
  const data = payload();
  data.accountCash.accounts[0].balance = 100000;
  data.accountCash.events = [];
  data.accountCash.cardBills = [];
  const result = await simular([{ ...COMPRA, contaId: 'banco', data: '2026-11-20', valor: 5000, parcelas: 1 }],
    { data });
  assert.equal(result.janela60Dias.depois.menorSaldoEm, '2026-11-20');
  assert.equal(result.janela60Dias.depois.menorSaldo, -4000);
  assert.equal(result.janela60Dias.diferencaMenorSaldo, -5000);
});

test('mesma operação em Orçado e Projetado: resultados distintos, base declarada (F05.4)', async () => {
  const projetado = await simular([CORTE]);
  const orcado = await simular([CORTE], { base: 'orcado' });
  assert.equal(orcado.base, 'orcado');
  assert.equal(orcado.baseRotulo, 'Orçado');
  assert.equal(mes(projetado, '2026-11').diferenca.despesa, -300);
  assert.equal(mes(orcado, '2026-11').diferenca.despesa, -150);
  assert.equal(mes(projetado, '2026-11').antes.receita, 8000);
  assert.equal(mes(orcado, '2026-11').antes.receita, 7000);
  assert.equal(projetado.operacoes[0].valorAplicado, -300);
  assert.equal(orcado.operacoes[0].valorAplicado, -150);
});

test('Orçado: mês sem plano é null com motivo, nunca a base Projetado', async () => {
  const dezembro = mes(await simular([CORTE], { base: 'orcado' }), '2026-12');
  assert.deepEqual(dezembro.depois, { receita: null, despesa: null, aportes: null, fechamento: null });
  assert.match(dezembro.motivo, /sem plano orçado/);
});

test('Orçado sem cobertura: base indisponível, sem meses e sem trocar de base', async () => {
  const data = { ...payload(), budgetCoverage: [false, false, false, false] };
  const result = await simular([CORTE], { data, base: 'orcado' });
  assert.equal(result.base, 'orcado');
  assert.equal(result.baseDisponivel, false);
  assert.equal(result.meses, null);
  assert.match(result.motivo, /orçamento/);
});

test('o payload fica idêntico e nada é escrito (F05.5)', async t => {
  const data = payload();
  const copia = structuredClone(data);
  const antes = hash(data);
  const api = /** @type {any} */ (require('@actual-app/api'));
  const espioes = [
    ...['writeFileSync', 'appendFileSync', 'renameSync', 'unlinkSync', 'mkdirSync'].map(name => t.mock.method(/** @type {any} */ (fs), name)),
    ...['init', 'sync', 'addTransactions', 'importTransactions', 'updateSchedule', 'setBudgetAmount']
      .filter(name => typeof api[name] === 'function').map(name => t.mock.method(api, name)),
  ];
  const ops = [CORTE, COMPRA, AMORTIZAR,
    { tipo: 'agendamento', agendamentoId: 's-alu', vencimento: '2026-10-20', novoValor: 2500 }];
  for (const base of ['projetado', 'orcado']) {
    let reads = 0;
    const sources = { ...fontes(data), forecast: async () => { reads++; return data; } };
    const result = await runTool(sources, TOOL, { operacoes: ops, base });
    assert.equal(reads, 1);
    assert.deepEqual(result.operacoes.map(op => op.aplicada), [true, true, true, true]);
  }
  assert.deepEqual(data, copia);
  assert.equal(hash(data), antes);
  assert.deepEqual(espioes.map(spy => spy.mock.callCount()), espioes.map(() => 0));
});

test('mudar e pular agendamento move o caixa nos meses e nos 60 dias', async () => {
  const result = await simular([
    { tipo: 'agendamento', agendamentoId: 's-alu', vencimento: '2026-10-20', novoValor: 2500 },
    { tipo: 'agendamento', agendamentoId: 's-sal', vencimento: '2026-10-25', pular: true },
  ]);
  assert.deepEqual(result.operacoes.map(op => op.aplicada), [true, true]);
  const outubro = mes(result, '2026-10');
  assert.equal(outubro.diferenca.despesa, 500);
  assert.equal(outubro.diferenca.receita, -8000);
  assert.equal(outubro.diferenca.fechamento, -8500);
  const janela = result.janela60Dias;
  assert.equal(janela.disponivel, true);
  assert.equal(janela.antes.creditoAcabaEm, '2026-10-20');
  assert.equal(janela.antes.menorSaldo, -1000);
  assert.equal(janela.depois.menorSaldo, -1840.02);
  assert.equal(janela.diferencaMenorSaldo, -840.02);
});

test('compra parcelada entra nos meses das parcelas; no cartão, entra na fatura do ciclo', async () => {
  const result = await simular([{ ...COMPRA, contaId: 'cartao' }]);
  assert.deepEqual(['2026-10', '2026-11', '2026-12', '2027-01'].map(chave => mes(result, chave).diferenca.despesa),
    [1000, 1000, 1000, 0]);
  // No cartão o banco só vê a fatura (depois do salário); no banco, a saída é no dia da compra.
  assert.equal(result.janela60Dias.depois.menorSaldo, -1000);
  assert.equal((await simular([COMPRA])).janela60Dias.depois.menorSaldo, -2000);
});

test('entrada aumenta a receita', async () => {
  const result = await simular([{ tipo: 'avulso', direcao: 'entrada', nome: 'Venda', valor: 500,
    data: '2026-11-05', categoriaId: 'sal' }]);
  assert.equal(mes(result, '2026-11').diferenca.receita, 500);
});

const ITEM = TOOLS.find(tool => tool.name === TOOL).inputSchema.properties.operacoes.items;
const ramoDe = tipo => ITEM.allOf.find(ramo => ramo.if.properties.tipo.const === tipo).then;

/** Condição `if` do schema satisfeita pela operação. */
function cumpre(condicao, op) {
  if (condicao.not) return !cumpre(condicao.not, op);
  const exigidos = (condicao.required || []).every(campo => op[campo] !== undefined);
  const iguais = Object.entries(condicao.properties || {})
    .every(([campo, spec]) => spec.const === undefined || op[campo] === spec.const);
  return exigidos && iguais;
}

/** `required` do ramo do tipo mais o das variantes que valem para a operação. */
function obrigatoriosNoSchema(op) {
  const ramo = ramoDe(op.tipo);
  const campos = [...(ramo.required || [])];
  for (const condicao of ramo.allOf || []) {
    if (cumpre(condicao.if, op)) campos.push(...(condicao.then.required || []));
  }
  return campos;
}

const AVULSO_ENTRADA = { tipo: 'avulso', direcao: 'entrada', nome: 'Venda', valor: 500,
  data: '2026-11-05', categoriaId: 'sal' };
const QUITAR = { tipo: 'divida', dividaId: 'emp', efeito: 'quitar', valor: 9900,
  data: '2026-10-15', validaAte: '2026-10-31' };
/** @type {Array<[string, any]>} */
const VARIANTES_VALIDAS = [
  ['agendamento alteração', { tipo: 'agendamento', agendamentoId: 's-alu', vencimento: '2026-10-20', novoValor: 2500 }],
  ['agendamento pulo', { tipo: 'agendamento', agendamentoId: 's-alu', vencimento: '2026-10-20', pular: true }],
  ['categoria', CORTE],
  ['avulso compra', COMPRA],
  ['avulso entrada', AVULSO_ENTRADA],
  ['divida reduzir prazo', AMORTIZAR],
  ['divida reduzir parcela', { ...AMORTIZAR, efeito: 'reduzir_parcela', novaParcela: 300 }],
  ['divida quitar', QUITAR],
];

test('schema publicado declara os obrigatórios por tipo a partir de CAMPOS', () => {
  assert.deepEqual(ITEM.properties.tipo.enum.slice().sort(), Object.keys(CAMPOS).sort());
  const todos = new Set(Object.values(CAMPOS).flatMap(([obrigatorios, opcionais]) => [...obrigatorios, ...opcionais]));
  assert.deepEqual(Object.keys(ITEM.properties).filter(campo => campo !== 'tipo').sort(), [...todos].sort());
  for (const [tipo, [obrigatorios]] of Object.entries(CAMPOS)) {
    assert.deepEqual(ramoDe(tipo).required, obrigatorios, tipo);
  }
  const quitar = ramoDe('divida').allOf.find(condicao => cumpre(condicao.if, { tipo: 'divida', efeito: 'quitar' }));
  assert.deepEqual(quitar.then.required, ['validaAte']);
});

test('schema publicado traz exemplos válidos de todas as variantes', () => {
  assert.equal(ITEM.examples.length, 8);
  const tipos = new Set(ITEM.examples.map(op => op.tipo));
  assert.deepEqual([...tipos].sort(), Object.keys(CAMPOS).sort());
  assert.ok(ITEM.examples.some(op => op.tipo === 'agendamento' && op.pular === true));
  assert.ok(ITEM.examples.some(op => op.tipo === 'agendamento' && op.novoValor !== undefined));
  assert.ok(ITEM.examples.some(op => op.tipo === 'avulso' && op.direcao === 'compra'));
  assert.ok(ITEM.examples.some(op => op.tipo === 'avulso' && op.direcao === 'entrada'));
  assert.deepEqual(new Set(ITEM.examples.filter(op => op.tipo === 'divida').map(op => op.efeito)),
    new Set(['reduzir_prazo', 'reduzir_parcela', 'quitar']));
});

for (const [nome, op] of VARIANTES_VALIDAS) {
  test(`obrigatórios do schema valem no runtime: ${nome}`, async () => {
    const resultado = await simular([op]);
    assert.equal(resultado.operacoes[0].aplicada, true, nome);
    for (const campo of obrigatoriosNoSchema(op)) {
      const semCampo = Object.fromEntries(Object.entries(op).filter(([chave]) => chave !== campo));
      await assert.rejects(simular([semCampo]), (/** @type {any} */ error) =>
        error.toolError === true && new RegExp(`${campo} é obrigatório`).test(error.message), `${nome}: ${campo}`);
    }
  });
}

test('avulso compra sem categoriaId é recusado; com categoria e conta é aplicado', async () => {
  const semCategoria = Object.fromEntries(Object.entries(COMPRA).filter(([campo]) => campo !== 'categoriaId'));
  await assert.rejects(simular([semCategoria]), /operacoes\[0\]: categoriaId é obrigatório/);
  const result = await simular([COMPRA]);
  assert.equal(result.operacoes[0].aplicada, true);
  assert.equal(mes(result, '2026-10').diferenca.despesa, 1000);
});

test('reduzir parcela com novaParcela é aplicado', async () => {
  const [op] = (await simular([{ ...AMORTIZAR, efeito: 'reduzir_parcela', novaParcela: 300 }])).operacoes;
  assert.equal(op.aplicada, true);
  assert.equal(op.motivo, null);
});

test('lote parcialmente inválido não aplica nada nem escreve', async t => {
  const data = payload();
  const copia = structuredClone(data);
  const api = /** @type {any} */ (require('@actual-app/api'));
  const espioes = [
    ...['writeFileSync', 'appendFileSync', 'renameSync', 'unlinkSync', 'mkdirSync'].map(name => t.mock.method(/** @type {any} */ (fs), name)),
    ...['init', 'sync', 'addTransactions', 'importTransactions', 'updateSchedule', 'setBudgetAmount']
      .filter(name => typeof api[name] === 'function').map(name => t.mock.method(api, name)),
  ];
  await assert.rejects(simular([AMORTIZAR, { ...CORTE, categoriaId: 'x' }], { data }), /listar_categorias/);
  assert.deepEqual(data, copia);
  assert.deepEqual(espioes.map(spy => spy.mock.callCount()), espioes.map(() => 0));
});

test('amortizar: o desembolso não é despesa e o plano das parcelas aparece', async () => {
  const result = await simular([AMORTIZAR]);
  const [op] = result.operacoes;
  assert.equal(op.aplicada, true);
  assert.equal(op.motivo, null);
  assert.ok(op.plano.prazoDepois < op.plano.prazoAntes);
  assert.ok(op.plano.jurosEconomizados > 0);
  assert.equal(mes(result, '2026-10').diferenca.despesa, 0);
  assert.equal(mes(result, '2026-10').diferenca.fechamento, -2000);
});

test('quitar elimina as prestações seguintes', async () => {
  const result = await simular([{ tipo: 'divida', dividaId: 'emp', efeito: 'quitar', valor: 9900,
    data: '2026-10-15', validaAte: '2026-10-31' }]);
  assert.equal(result.operacoes[0].aplicada, true);
  assert.equal(mes(result, '2026-11').diferenca.despesa, -340.02);
});

test('consignado: só o desembolso, com o motivo', async () => {
  const [op] = (await simular([{ ...AMORTIZAR, dividaId: 'consig' }])).operacoes;
  assert.equal(op.aplicada, true);
  assert.match(op.motivo, /consignado.*só o desembolso/);
  assert.equal(op.plano, null);
});

test('base mudou desde a consulta: a operação não é aplicada e pede revisão', async () => {
  const result = await simular([{ tipo: 'agendamento', agendamentoId: 's-alu', vencimento: '2026-10-20',
    novoValor: 2500, valorBase: -1900 }]);
  assert.equal(result.operacoes[0].aplicada, false);
  assert.match(result.operacoes[0].motivo, /rever/);
  assert.equal(mes(result, '2026-10').diferenca.despesa, 0);
});

test('cotação vencida e categoria guiada por agendamento não são aplicadas', async () => {
  const result = await simular([
    { tipo: 'divida', dividaId: 'emp', efeito: 'quitar', valor: 9900, data: '2026-10-20', validaAte: '2026-10-19' },
    { ...CORTE, categoriaId: 'alu' },
  ]);
  assert.deepEqual(result.operacoes.map(op => op.aplicada), [false, false]);
  assert.match(result.operacoes[0].motivo, /cotação/);
  assert.match(result.operacoes[1].motivo, /não se ajusta/);
});

test('sem leitura por conta, os 60 dias saem null com motivo', async () => {
  const data = { ...payload(), accountCash: null };
  const { janela60Dias, meses } = await simular([CORTE], { data });
  assert.equal(janela60Dias.disponivel, false);
  assert.equal(janela60Dias.antes, null);
  assert.equal(janela60Dias.depois, null);
  assert.match(janela60Dias.motivo, /por conta/);
  assert.equal(meses.length, 4);
});

test('sem saldo inicial, o fechamento é null com motivo', async () => {
  const data = { ...payload(), kpis: { saldoBase: null } };
  const outubro = mes(await simular([CORTE], { data }), '2026-10');
  assert.equal(outubro.antes.fechamento, null);
  assert.equal(outubro.depois.fechamento, null);
  assert.match(outubro.motivo, /saldo inicial/);
});

/** @type {Array<[string, any[], RegExp]>} */
const INVALIDAS = [
  ['tipo desconhecido', [{ tipo: 'folha' }], /tipo deve ser/],
  ['campo desconhecido', [{ ...CORTE, outro: 1 }], /campo não permitido/],
  ['campo de outro tipo', [{ ...CORTE, dividaId: 'emp' }], /dividaId não vale/],
  ['sem campo obrigatório', [{ tipo: 'categoria', valor: 1 }], /categoriaId é obrigatório/],
  ['mais de 10', Array.from({ length: 11 }, () => CORTE), /até 10/],
  ['agendamento inexistente', [{ tipo: 'agendamento', agendamentoId: 'x', vencimento: '2026-10-20', pular: true }], /agendamentos/],
  ['categoria inexistente', [{ ...CORTE, categoriaId: 'x' }], /listar_categorias/],
  ['conta inexistente', [{ ...COMPRA, contaId: 'x' }], /listar_contas/],
  ['entrada no cartão', [{ ...COMPRA, direcao: 'entrada', categoriaId: 'sal', contaId: 'cartao' }], /listar_contas/],
  ['dívida inexistente', [{ ...AMORTIZAR, dividaId: 'x' }], /dividas/],
  ['amortização cobre o saldo', [{ ...AMORTIZAR, valor: 10000 }], /quitar/],
  ['quitar sem validade', [{ ...AMORTIZAR, efeito: 'quitar' }], /validaAte é obrigatório/],
  ['data passada', [{ ...COMPRA, data: '2026-10-01' }], /anterior a hoje/],
  ['data impossível', [{ ...COMPRA, data: '2026-11-31' }], /data real/],
  ['mudança vazia', [{ tipo: 'agendamento', agendamentoId: 's-alu', vencimento: '2026-10-20' }], /novaData, novoValor ou pular/],
  ['agendamento repetido', Array.from({ length: 2 }, () => (
    { tipo: 'agendamento', agendamentoId: 's-alu', vencimento: '2026-10-20', pular: true })), /uma operação por/],
  ['dívida repetida', [AMORTIZAR, AMORTIZAR], /uma operação por/],
  ['meses invertidos', [{ ...CORTE, de: '2026-12', ate: '2026-11' }], /ate/],
  ['corte acima de 100%', [{ ...CORTE, valor: -101 }], /100/],
  ['parcela menor que um centavo', [{ ...COMPRA, valor: 0.02, parcelas: 3 }], /parcelas/],
  ['pulo com novaData', [{ tipo: 'agendamento', agendamentoId: 's-alu', vencimento: '2026-10-20',
    pular: true, novaData: '2026-10-21' }], /pular não combina/],
  ['quitar com novaParcela', [{ ...QUITAR, novaParcela: 100 }], /novaParcela/],
  ['reduzir prazo com novaParcela', [{ ...AMORTIZAR, novaParcela: 300 }], /novaParcela/],
  ['reduzir parcela com validaAte', [{ ...AMORTIZAR, efeito: 'reduzir_parcela',
    validaAte: '2026-10-31' }], /validaAte/],
  ['avulso sem categoriaId', [Object.fromEntries(Object.entries(COMPRA)
    .filter(([campo]) => campo !== 'categoriaId'))], /categoriaId é obrigatório/],
];

for (const [nome, operacoes, erro] of INVALIDAS) {
  test(`entrada recusada: ${nome}`, async () => {
    await assert.rejects(simular(operacoes), (/** @type {any} */ error) => error.toolError === true && erro.test(error.message));
  });
}

test('base desconhecida é recusada', async () => {
  await assert.rejects(simular([], { base: 'envelope' }), /base deve ser/);
});

test('dívidas ilegíveis: indisponível, não "alvo inexistente"', async () => {
  await assert.rejects(simular([AMORTIZAR], { data: { ...payload(), debts: null } }), /unavailable/);
});

test('o erro não ecoa o id recebido nem nomes do orçamento', async () => {
  await assert.rejects(simular([{ ...AMORTIZAR, dividaId: 'id-de-outro-lugar' }]),
    (/** @type {any} */ error) => !/id-de-outro-lugar|Sintético/.test(error.message));
});

test('Pergunte valida a entrada do mesmo jeito que o MCP', async () => {
  const box = createToolbox({ catalogs: { categories: [], payees: [], accounts: [] }, today: '2026-10-12',
    transactions: async () => [], recurring: async () => ({}), allowance: async () => ({}), sources: fontes(payload()) });
  await assert.rejects(box.handlers[TOOL]({ operacoes: [{ ...CORTE, outro: 1 }] }), /campo não permitido/);
});

test('fatos do Pergunte formatam dinheiro e o bloco mostra o fechamento antes e depois', async () => {
  const result = await simular([AMORTIZAR]);
  const fatos = fatosReais(result, TOOL);
  assert.match(fatos.meses[0].diferenca.fechamento, /R\$/);
  assert.match(fatos.operacoes[0].plano.jurosEconomizados, /R\$/);
  assert.match(fatos.operacoes[0].desembolso, /R\$/);
  assert.equal(typeof fatos.operacoes[0].plano.prazoAntes, 'number');
  assert.match(fatos.janela60Dias.antes.menorSaldo, /R\$/);
  assert.match(fatos.janela60Dias.diferencaMenorSaldo, /R\$/);
  const bloco = blocoGenerico(TOOL, result);
  assert.deepEqual(bloco.colunas, ['antes', 'depois', 'diferenca']);
  assert.equal(bloco.linhas[0].label, '2026-10');
  assert.deepEqual(bloco.linhas[0].valores, [{ amount: 505998 }, { amount: 305998 }, { amount: -200000 }]);
});

test('a descrição usa o glossário e declara que nada é gravado', () => {
  const { description } = TOOLS.find(tool => tool.name === TOOL);
  assert.match(description, /Projetado/);
  assert.match(description, /mês em andamento/);
  assert.match(description, /[Nn]ada é gravado/);
});
