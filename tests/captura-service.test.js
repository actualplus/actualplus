'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createCapturaStore } = require('../actual/captura-store.js');
const { validarCompra } = require('../actual/captura.js');
const { createCaptura, AMBIGUA } = require('../daemon/captura.js');
const { dbFor } = require('./_documentos');

const T0 = new Date('2026-09-20T15:00:00.000Z'); // 12:00 em Brasília

function setup(overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captura-service-'));
  const store = createCapturaStore({ filePath: path.join(dir, 'captura.json'), db: dbFor(path.join(dir, 'captura.json')), onWarning: () => {} });
  const writes = [];
  let agora = T0;
  const service = createCaptura({
    store,
    settings: () => ({ valorMax: 500000, diasSemPar: 5 }),
    contas: () => [
      { id: 'acc-1', rotulo: 'Conta B', papel: 'cartao' },
      { id: 'acc-2', rotulo: 'Conta Corrente A', papel: 'corrente' },
    ],
    agora: () => agora,
    nota: () => 'Wallet',
    sincronizar: async () => {},
    jaImportada: async () => null,
    importadas: () => new Set(),
    repararTxIds: async () => ({ corrigidos: 0, ambiguos: 0, ausentes: 0 }),
    gravar: async (contaId, compra) => {
      writes.push({ contaId, compra: { ...compra } });
      return 'tx-' + writes.length;
    },
    ...overrides,
  });
  const token = store.createToken('iPhone de teste').registro;
  return { dir, store, service, writes, token, mover: (d) => { agora = d; }, agora: () => agora };
}

function compra(extra = {}) {
  return { origem: 'wallet', valor: 'R$ 12,34', estabelecimento: 'Padaria do Bairro', cartao: 'Cartão Roxo',
    nome: 'Ana', data: '2026-09-19T12:00:00-03:00', id: 'iphone-1-1234-padaria', ...extra };
}

function validada(extra = {}) {
  const r = validarCompra(compra(extra), { valorMaxCents: 500000, agora: T0 });
  assert.equal(r.status, 'ok');
  return r.compra;
}

function limpar(ctx) { fs.rmSync(ctx.dir, { recursive: true, force: true }); }

test('compra com cartão mapeado é gravada sem conciliação e sem imported_id', async () => {
  const ctx = setup();
  try {
    ctx.store.setCartao('Cartão Roxo', 'acc-1', 'Conta B');
    const r = await ctx.service.receber(compra(), ctx.token);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.resultado, { status: 'gravada', transacaoId: 'tx-1', contaId: 'acc-1' });
    assert.equal(ctx.writes.length, 1);
    assert.equal(ctx.writes[0].contaId, 'acc-1');
    assert.equal(ctx.writes[0].compra.valor, -1234);
    assert.equal(ctx.writes[0].compra.dia, '2026-09-19');
    assert.equal('imported_id' in ctx.writes[0].compra, false);
    assert.equal(ctx.store.listGravadas().length, 1);
  } finally { limpar(ctx); }
});

test('cartão sem mapeamento não grava e entra em "a classificar"', async () => {
  const ctx = setup();
  try {
    const r = await ctx.service.receber(compra(), ctx.token);
    assert.equal(r.status, 200);
    assert.equal(r.body.resultado.status, 'a-classificar');
    assert.equal(r.body.resultado.motivo, 'cartao-sem-mapeamento');
    assert.equal(ctx.writes.length, 0);
    const pendentes = ctx.store.listPendentes();
    assert.equal(pendentes.length, 1);
    assert.equal(pendentes[0].estabelecimento, 'Padaria do Bairro');
    assert.equal(pendentes[0].motivo, 'cartao-sem-mapeamento');
  } finally { limpar(ctx); }
});

test('classificar da Configuração mapeia o cartão, grava e limpa a fila', async () => {
  const ctx = setup();
  try {
    const entrada = await ctx.service.receber(compra(), ctx.token);
    const id = entrada.body.resultado.pendenteId;
    const r = await ctx.service.lancarPendente({ id, contaId: 'acc-2', mapear: true });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.resultado, { status: 'gravada', transacaoId: 'tx-1' });
    assert.equal(ctx.writes[0].contaId, 'acc-2');
    assert.equal(ctx.store.cartaoPara('cartão roxo').contaId, 'acc-2');
    assert.equal(ctx.store.listPendentes().length, 0);

    const reenvio = await ctx.service.receber(compra(), ctx.token);
    assert.equal(reenvio.body.resultado.status, 'duplicada', 'reenviar a mesma compra depois de classificar não grava de novo');
    assert.equal(ctx.writes.length, 1);
  } finally { limpar(ctx); }
});

test('mesmo id do aparelho não duplica nem horas depois', async () => {
  const ctx = setup();
  try {
    ctx.store.setCartao('Cartão Roxo', 'acc-1', 'Conta B');
    await ctx.service.receber(compra(), ctx.token);
    ctx.mover(new Date('2026-09-20T19:00:00.000Z'));
    const r = await ctx.service.receber(compra(), ctx.token);
    assert.equal(r.body.resultado.status, 'duplicada');
    assert.equal(ctx.writes.length, 1);
  } finally { limpar(ctx); }
});

test('a janela curta vale mesmo com ids diferentes no mesmo intervalo', async () => {
  const ctx = setup();
  try {
    ctx.store.setCartao('Cartão Roxo', 'acc-1', 'Conta B');
    await ctx.service.receber(compra({ id: 'iphone-1' }), ctx.token);
    const repetida = await ctx.service.receber(compra({ id: 'iphone-2' }), ctx.token);
    assert.equal(repetida.body.resultado.status, 'duplicada');
    assert.equal(ctx.writes.length, 1);
  } finally { limpar(ctx); }
});

test('sem id, a chave de conteúdo com o instante vale além da janela curta', async () => {
  const ctx = setup();
  try {
    ctx.store.setCartao('Cartão Roxo', 'acc-1', 'Conta B');
    const semId = compra({ id: undefined });
    await ctx.service.receber(semId, ctx.token);
    assert.equal((await ctx.service.receber(semId, ctx.token)).body.resultado.status, 'duplicada');
    assert.equal(ctx.writes.length, 1);
    ctx.mover(new Date('2026-09-20T15:03:00.000Z'));
    const depois = await ctx.service.receber(semId, ctx.token);
    assert.equal(depois.body.resultado.status, 'duplicada', 'a data da compra é a chave estável');
    assert.equal(depois.body.resultado.transacaoId, 'tx-1');
    assert.equal(ctx.writes.length, 1, 'passada a janela, a mesma compra não vira uma compra nova');
  } finally { limpar(ctx); }
});

test('chegada depois da importação bancária não grava e registra "já importada"', async () => {
  const ctx = setup({ jaImportada: async () => 'tx-do-banco' });
  try {
    ctx.store.setCartao('Cartão Roxo', 'acc-1', 'Conta B');
    const r = await ctx.service.receber(compra(), ctx.token);
    assert.equal(r.body.resultado.status, 'ja-importada');
    assert.equal(r.body.resultado.transacaoId, 'tx-do-banco');
    assert.equal(ctx.writes.length, 0);
    assert.equal(ctx.store.listGravadas().length, 0);
  } finally { limpar(ctx); }
});

/** Banco com UMA transação importada: cada transação só pode ser reivindicada uma vez. */
function bancoComUmaTransacao() {
  return async (_conta, _valor, _dia, excluir) => (excluir.has('tx-do-banco') ? null : 'tx-do-banco');
}

test('uma transação importada nunca suprime duas compras com ids distintos', async () => {
  const ctx = setup({ jaImportada: bancoComUmaTransacao() });
  try {
    ctx.store.setCartao('Cartão Roxo', 'acc-1', 'Conta B');
    const primeira = await ctx.service.receber(compra({ id: 'iphone-19' }), ctx.token);
    assert.equal(primeira.body.resultado.status, 'ja-importada');
    assert.equal(primeira.body.resultado.transacaoId, 'tx-do-banco');
    const segunda = await ctx.service.receber(
      compra({ id: 'iphone-20', data: '2026-09-20T12:00:00-03:00' }), ctx.token);
    assert.equal(segunda.body.resultado.status, 'gravada', 'a mesma transação não paga duas compras');
    assert.equal(ctx.writes.length, 1);
  } finally { limpar(ctx); }
});

test('a transação reivindicada continua reservada mesmo depois de expirar a idempotência', async () => {
  const ctx = setup({ jaImportada: bancoComUmaTransacao() });
  try {
    ctx.store.setCartao('Cartão Roxo', 'acc-1', 'Conta B');
    await ctx.service.receber(compra({ id: 'iphone-19' }), ctx.token);
    ctx.mover(new Date('2026-10-10T15:00:00.000Z'));
    const tardia = await ctx.service.receber(compra({ id: 'iphone-novo' }), ctx.token);
    assert.equal(tardia.body.resultado.status, 'gravada');
  } finally { limpar(ctx); }
});

test('transação importada que casa com a compra já gravada não suprime outra compra', async () => {
  const ctx = setup({ jaImportada: async (_c, _v, _d, excluir) => (excluir.has('tx-1') ? null : 'tx-1') });
  try {
    ctx.store.setCartao('Cartão Roxo', 'acc-1', 'Conta B');
    ctx.store.registrarGravada({ txId: 'tx-1', contaId: 'acc-1', valor: -1234, dia: '2026-09-19',
      estabelecimento: 'Padaria do Bairro', cartao: 'Cartão Roxo' }, T0);
    const r = await ctx.service.receber(compra({ id: 'iphone-outra' }), ctx.token);
    assert.equal(r.body.resultado.status, 'gravada');
  } finally { limpar(ctx); }
});

test('casamento ambíguo fica pendente em vez de descartar a compra', async () => {
  const ctx = setup({ jaImportada: async () => AMBIGUA });
  try {
    ctx.store.setCartao('Cartão Roxo', 'acc-1', 'Conta B');
    const r = await ctx.service.receber(compra(), ctx.token);
    assert.equal(r.body.resultado.status, 'a-classificar');
    assert.equal(r.body.resultado.motivo, 'correspondencia-ambigua');
    assert.equal(ctx.writes.length, 0);
    assert.equal(ctx.store.listPendentes().length, 1);
  } finally { limpar(ctx); }
});

test('lote responde o resultado por item, inclusive recusa e classificação', async () => {
  const ctx = setup();
  try {
    ctx.store.setCartao('Cartão Roxo', 'acc-1', 'Conta B');
    const r = await ctx.service.receber({
      origem: 'wallet',
      compras: [
        compra({ id: 'a' }),
        compra({ id: 'b', cartao: 'Outro cartão' }),
        compra({ id: 'c', valor: 'abc' }),
      ],
    }, ctx.token);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.resultados.map(x => x.status), ['gravada', 'a-classificar', 'recusada']);
    assert.equal(r.body.resultados[2].motivo, 'valor-invalido');
    assert.equal(ctx.writes.length, 1);
  } finally { limpar(ctx); }
});

test('data futura vai para "a classificar" em vez de virar lançamento', async () => {
  const ctx = setup();
  try {
    ctx.store.setCartao('Cartão Roxo', 'acc-1', 'Conta B');
    const r = await ctx.service.receber(compra({ data: '2026-09-22T12:00:00-03:00' }), ctx.token);
    assert.equal(r.body.resultado.status, 'a-classificar');
    assert.equal(r.body.resultado.motivo, 'data-futura');
    assert.equal(ctx.writes.length, 0);
    assert.equal(ctx.store.listPendentes()[0].motivo, 'data-futura');
  } finally { limpar(ctx); }
});

test('compra antiga guarda a data do aparelho e é lançada nela, não na data de recebimento', async () => {
  const chamadas = [];
  const ctx = setup({
    jaImportada: async (contaId, valor, dia) => { chamadas.push({ contaId, valor, dia }); return null; },
  });
  try {
    ctx.store.setCartao('Cartão Roxo', 'acc-1', 'Conta B');
    const r = await ctx.service.receber(compra({ data: '2026-08-20T12:00:00-03:00' }), ctx.token);
    assert.equal(r.body.resultado.status, 'a-classificar');
    assert.equal(r.body.resultado.motivo, 'data-antiga');
    assert.equal(ctx.writes.length, 0, 'compra antiga espera a classificação em vez de gravar direto');

    const [item] = ctx.store.listPendentes();
    assert.equal(item.dia, '2026-08-20', 'o dia original não vira o dia do recebimento');
    assert.equal(item.data, '2026-08-20T12:00:00-03:00');

    ctx.mover(new Date('2026-09-21T15:00:00.000Z')); // recebida em setembro
    const lancado = await ctx.service.lancarPendente({ id: item.id, contaId: 'acc-1' });
    assert.equal(lancado.body.resultado.status, 'gravada');
    assert.equal(ctx.writes[0].compra.dia, '2026-08-20', 'lança na data da compra');
    assert.deepEqual(chamadas.at(-1), { contaId: 'acc-1', valor: -1234, dia: '2026-08-20' },
      'a checagem de já importada usa a mesma data da compra');
  } finally { limpar(ctx); }
});

test('pendente antigo sem dia usa a data da compra, não a do recebimento', async () => {
  const chamadas = [];
  const ctx = setup({ jaImportada: async (_conta, _valor, dia) => { chamadas.push(dia); return null; } });
  try {
    const { item } = ctx.store.addPendente({
      chave: 'antiga-sem-dia', chaveJanela: null, origem: 'wallet', valor: -1234, valorTexto: 'R$ 12,34',
      estabelecimento: 'Padaria', cartao: 'Cartão Roxo', nome: '',
      data: '2026-08-20T12:00:00-03:00', dia: null, motivo: 'data-antiga',
    }, new Date('2026-09-20T15:00:00.000Z'));
    const r = await ctx.service.lancarPendente({ id: item.id, contaId: 'acc-1' });
    assert.equal(r.body.resultado.status, 'gravada');
    assert.equal(ctx.writes[0].compra.dia, '2026-08-20', 'o timestamp original prevalece sobre o recebimento');
    assert.deepEqual(chamadas, ['2026-08-20'], 'a checagem de já importada usa a data da compra');
  } finally { limpar(ctx); }
});

test('atualiza o orçamento e mantém busca e gravação dentro do gate', async () => {
  const eventos = [];
  let noGate = false;
  const ctx = setup({
    gate: async fn => {
      eventos.push('gate-entrada');
      noGate = true;
      try { return await fn(); } finally { noGate = false; eventos.push('gate-saida'); }
    },
    sincronizar: async () => { assert.equal(noGate, true, 'sincroniza dentro do gate'); eventos.push('sincronizar'); },
    jaImportada: async () => { assert.equal(noGate, true, 'busca dentro do gate'); eventos.push('buscar'); return null; },
    gravar: async () => { assert.equal(noGate, true, 'grava dentro do gate'); eventos.push('gravar'); return 'tx-1'; },
  });
  try {
    ctx.store.setCartao('Cartão Roxo', 'acc-1', 'Conta B');
    const r = await ctx.service.receber(compra(), ctx.token);
    assert.equal(r.body.resultado.status, 'gravada');
    assert.deepEqual(eventos, ['gate-entrada', 'sincronizar', 'buscar', 'gravar', 'gate-saida']);
  } finally { limpar(ctx); }
});

test('lançar pendente também atualiza o orçamento antes de procurar importação', async () => {
  const eventos = [];
  const ctx = setup({
    sincronizar: async () => { eventos.push('sincronizar'); },
    jaImportada: async () => { eventos.push('buscar'); return null; },
  });
  try {
    const entrada = await ctx.service.receber(compra(), ctx.token);
    assert.equal(entrada.body.resultado.status, 'a-classificar');
    eventos.length = 0;
    const r = await ctx.service.lancarPendente({ id: entrada.body.resultado.pendenteId, contaId: 'acc-1' });
    assert.equal(r.body.resultado.status, 'gravada');
    assert.deepEqual(eventos, ['sincronizar', 'buscar']);
  } finally { limpar(ctx); }
});

test('duas chamadas concorrentes da mesma compra gravam uma vez só', async () => {
  const ctx = setup();
  try {
    ctx.store.setCartao('Cartão Roxo', 'acc-1', 'Conta B');
    const compra1 = validada();
    const [primeira, segunda] = await Promise.all([
      ctx.service.processarUma(compra1, ctx.token, T0),
      ctx.service.processarUma({ ...compra1 }, ctx.token, T0),
    ]);
    assert.equal(primeira.status, 'gravada');
    assert.equal(segunda.status, 'duplicada', 'a segunda devolve o desfecho da primeira');
    assert.equal(segunda.transacaoId, primeira.transacaoId);
    assert.equal(ctx.writes.length, 1, 'a compra concorrente não gera outra transação');
  } finally { limpar(ctx); }
});

test('duas submissões concorrentes do mesmo pendente lançam uma vez só', async () => {
  const ctx = setup();
  try {
    const entrada = await ctx.service.receber(compra(), ctx.token);
    const id = entrada.body.resultado.pendenteId;
    const [primeira, segunda] = await Promise.all([
      ctx.service.lancarPendente({ id, contaId: 'acc-1' }),
      ctx.service.lancarPendente({ id, contaId: 'acc-2' }),
    ]);
    assert.equal(primeira.body.resultado.status, 'gravada');
    assert.equal(segunda.status, 200);
    assert.equal(segunda.body.resultado.status, 'gravada', 'a segunda devolve o desfecho da primeira');
    assert.equal(segunda.body.resultado.transacaoId, primeira.body.resultado.transacaoId);
    assert.equal(ctx.writes.length, 1, 'o mesmo pendente não vira duas transações');
    assert.equal(ctx.store.listPendentes().length, 0);
    assert.equal(ctx.store.listCartoes()[0].contaId, 'acc-1');
  } finally { limpar(ctx); }
});

test('falha ao gravar mantém o pendente e o vínculo anterior do cartão', async () => {
  const ctx = setup({ gravar: async () => { throw new Error('falha no Actual'); } });
  try {
    const entrada = await ctx.service.receber(compra(), ctx.token);
    const id = entrada.body.resultado.pendenteId;
    ctx.store.setCartao('Cartão Roxo', 'acc-1', 'Conta B');
    await assert.rejects(ctx.service.lancarPendente({ id, contaId: 'acc-2' }), /falha no Actual/);
    assert.ok(ctx.store.pendente(id));
    assert.equal(ctx.store.listCartoes()[0].contaId, 'acc-1');
  } finally { limpar(ctx); }
});

test('aviso de "sem par" só lista o que passou de N dias e não ganhou imported_id', async () => {
  const ctx = setup();
  try {
    ctx.store.setCartao('Cartão Roxo', 'acc-1', 'Conta B');
    ctx.store.registrarGravada({ txId: 'velha', contaId: 'acc-1', valor: -5000, dia: '2026-09-10',
      estabelecimento: 'Farmácia', cartao: 'Cartão Roxo' });
    ctx.store.registrarGravada({ txId: 'recente', contaId: 'acc-1', valor: -6000, dia: '2026-09-18',
      estabelecimento: 'Mercado', cartao: 'Cartão Roxo' });
    ctx.store.registrarGravada({ txId: 'casada', contaId: 'acc-1', valor: -7000, dia: '2026-09-09',
      estabelecimento: 'Livraria', cartao: 'Cartão Roxo' });
    const service = createCaptura({
      store: ctx.store,
      settings: () => ({ valorMax: 500000, diasSemPar: 5 }),
      contas: () => [{ id: 'acc-1', rotulo: 'Conta B', papel: 'cartao' }],
      agora: ctx.agora,
      nota: () => 'Wallet',
      jaImportada: async () => null,
      importadas: ids => new Set(ids.filter(id => id === 'casada')),
      repararTxIds: async () => ({ corrigidos: 0, ambiguos: 0, ausentes: 0 }),
      gravar: async () => 'x',
    });
    const itens = await service.semPar();
    assert.deepEqual(itens.map(i => i.txId), ['velha']);
    assert.equal(itens[0].dias, 10);
  } finally { limpar(ctx); }
});
