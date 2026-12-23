'use strict';
// Ferramenta MCP `auditoria_fechamento`: fotografia do mês fechado × razão atual. Dados
// sintéticos; valores esperados calculados à mão, em centavos no banco e reais na saída.

const F = require('./_fechamento-fixture.js');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { runTool } = require('../daemon/mcp-tool-calls.js');
const { capturarFechamento } = require('../actual/fechamento-mes.js');
const leitura = require('../actual/fechamento-mes-leitura.js');
const { createEventosRazaoStore } = require('../actual/eventos-razao-store.js');
const { createExecutor } = require('../daemon/mcp-auditoria-fechamento.js');
const config = require('../config/config.js');
const { openDatabase, closeDb } = require('../lib/db.js');
const { fontesExtras } = require('../daemon/ferramentas/fontes.js');
const { identidadeDoOrcamento } = require('../actual/orcamento-auditoria.js');

const TOOL = 'auditoria_fechamento';
const CAPTURA = new Date('2026-06-10T15:00:00.000Z');
const DEPOIS = '2026-06-12T10:00:00.000Z';

/** Cenário: mês fotografado; `edicoes` mudam o orçamento depois; eventos na trilha real. */
function cenario(antes, { inicioTrilha = '2026-06-01T00:00:00.000Z' } = {}) {
  const orcamento = F.orcamento();
  const { db, store } = F.bancoActualPlus();
  antes(orcamento);
  capturarFechamento({ agora: CAPTURA, orcamento: F.ORCAMENTO, store,
    ler: mes => leitura.lerFotografia(orcamento, mes) });
  const trilha = createEventosRazaoStore({ db });
  let chave = 0;
  const registrar = (entidadeId, operacao, antesEvento, depois, criadoEm = DEPOIS) => {
    chave += 1;
    trilha.registrarIntencao({ orcamento: F.ORCAMENTO, entidade: 'lancamento', entidadeId,
      operacao, camposAlterados: Object.keys(depois ?? {}), antes: antesEvento, depois,
      ator: 'user', chaveIdempotencia: `k${chave}`, criadoEm });
    trilha.confirmar(`k${chave}`, criadoEm);
  };
  // Um evento anterior à captura abre a cobertura da trilha.
  if (inicioTrilha) registrar('outro', 'update', { notes: 'a' }, { notes: 'b' }, inicioTrilha);
  /** @type {any} */
  const sources = {
    today: () => '2026-06-20',
    budgetId: () => F.ORCAMENTO,
    fechamentoFoto: async mes => ({ estado: 'ok', foto: store.consultar(F.ORCAMENTO, mes) }),
    fechamentoRazao: async (mes, ids) => ({
      ...leitura.lerFotografia(orcamento, mes),
      estados: leitura.lerEstados(orcamento, ids),
      categorias: leitura.lerNomesDeCategorias(orcamento),
      favorecidos: leitura.lerFavorecidos(orcamento) }),
    alteracoesRazao: async query => trilha.consultarAlteracoes(
      { ...query, orcamentos: [F.ORCAMENTO] }),
  };
  const perguntar = (args = {}) => runTool(sources, TOOL, { mes: '2026-05', ...args });
  return { orcamento, sources, registrar, perguntar };
}

const despesaDe100 = db => F.lancar(db, 'a', -10000);
const categoria = (saida, id) => saida.porCategoria.find(item => item.categoriaId === id);

test('despesa de 100 editada para 120 resulta em +20, atribuída pela trilha', async () => {
  const c = cenario(despesaDe100);
  F.editar(c.orcamento, 'a', { amount: -12000 });
  c.registrar('a', 'update', { amount: -10000 }, { amount: -12000 });
  const out = await c.perguntar({ incluirAlteracoes: true });
  assert.equal(out.status, 'changed');
  assert.equal(out.motivo, null);
  assert.deepEqual(out.diferenca, { receita: 0, despesa: 20, saldo: -20 });
  assert.deepEqual(out.atribuida, out.diferenca);
  assert.deepEqual(out.naoAtribuida, { receita: 0, despesa: 0, saldo: 0 });
  assert.equal(out.fotografia.totais.despesa, 100);
  assert.equal(out.atual.totais.despesa, 120);
  assert.notEqual(out.fotografia.impressaoDigital, out.atual.impressaoDigital);
  assert.deepEqual(out.rows[0].tipos, ['valor_alterado']);
  assert.equal(out.rows[0].antes.valor, 100);
  assert.equal(out.rows[0].depois.valor, 120);
  assert.equal(out.rows[0].eventos.length, 1);
});

test('edição sem evento fica como não atribuída', async () => {
  const c = cenario(despesaDe100);
  F.editar(c.orcamento, 'a', { amount: -12000 });
  const out = await c.perguntar();
  assert.equal(out.status, 'partial');
  assert.equal(out.motivo, 'diferenca_sem_evento');
  assert.equal(out.atribuida.despesa, 0);
  assert.equal(out.naoAtribuida.despesa, 20);
  assert.deepEqual(out.coberturaAtribuicao.lancamentos, { alterados: 1, explicados: 0 });
  assert.equal(out.rows, undefined);
});

test('evento que explica só parte nunca é rateado', async () => {
  const c = cenario(despesaDe100);
  F.editar(c.orcamento, 'a', { amount: -12000 });
  c.registrar('a', 'update', { amount: -10000 }, { amount: -11000 });
  const out = await c.perguntar();
  assert.equal(out.atribuida.despesa, 0);
  assert.equal(out.naoAtribuida.despesa, 20);
});

test('cadeia interrompida por edição externa não é atribuída', async () => {
  const c = cenario(despesaDe100);
  F.editar(c.orcamento, 'a', { amount: -12000 });
  c.registrar('a', 'update', { amount: -10000 }, { amount: -11000 });
  c.registrar('a', 'update', { amount: -11500 }, { amount: -12000 });
  assert.equal((await c.perguntar()).atribuida.despesa, 0);
});

test('evento anterior à captura não explica', async () => {
  const c = cenario(despesaDe100);
  c.registrar('a', 'update', { amount: -10000 }, { amount: -12000 },
    '2026-06-05T00:00:00.000Z');
  F.editar(c.orcamento, 'a', { amount: -12000 });
  assert.equal((await c.perguntar()).atribuida.despesa, 0);
});

test('troca de categoria: total zero, as duas categorias aparecem e status changed', async () => {
  const c = cenario(despesaDe100);
  F.editar(c.orcamento, 'a', { category: 'lazer' });
  c.registrar('a', 'update', { category: 'mercado' }, { category: 'lazer' });
  const out = await c.perguntar();
  assert.equal(out.status, 'changed');
  assert.deepEqual(out.diferenca, { receita: 0, despesa: 0, saldo: 0 });
  assert.equal(categoria(out, 'mercado').despesa, -100);
  assert.equal(categoria(out, 'lazer').despesa, 100);
  assert.equal(categoria(out, 'lazer').categoria, 'Lazer');
});

test('mapeamento de categoria alterado sem evento é escopo ou configuração', async () => {
  const c = cenario(despesaDe100);
  c.orcamento.prepare('INSERT INTO category_mapping VALUES (?, ?)').run('mercado', 'lazer');
  const out = await c.perguntar({ incluirAlteracoes: true });
  assert.equal(out.status, 'partial');
  assert.deepEqual(out.rows[0].tipos, ['escopo_configuracao']);
  assert.equal(categoria(out, 'lazer').despesa, 100);
});

test('conta que sai do orçamento é escopo ou configuração', async () => {
  const c = cenario(despesaDe100);
  F.editar(c.orcamento, 'conta', { offbudget: 1 }, 'accounts');
  const out = await c.perguntar({ incluirAlteracoes: true });
  assert.deepEqual(out.rows[0].tipos, ['escopo_configuracao']);
  assert.equal(out.diferenca.despesa, -100);
});

/** Uma mudança por tipo: [nome, mudança externa, evento, tipos, diferença de despesa].
 * @type {any[][]} */
const TIPOS = [
  ['incluído depois', db => F.lancar(db, 'b', -3000),
    ['b', 'create', null,
      { account: 'conta', amount: -3000, category: 'mercado', date: '2026-05-10' }],
    ['incluido'], 30],
  ['excluído', db => F.editar(db, 'a', { tombstone: 1 }),
    ['a', 'delete', { amount: -10000 }, null], ['excluido'], -100],
  ['data para fora do mês', db => F.editar(db, 'a', { date: 20260601 }),
    ['a', 'update', { date: 20260510 }, { date: '2026-06-01' }], ['data_movida'], -100],
  ['virou transferência', db => F.editar(db, 'a', { transferred_id: 'x', category: null }),
    ['a', 'update', { transfer_id: null, payee: 'loja', category: 'mercado' },
      { payee: 'para-reserva', category: null }], ['transferencia'], -100],
];

for (const [nome, mudar, evento, tipos, despesa] of TIPOS) {
  test(`${nome}: classificado e atribuído com evento`, async () => {
    const c = cenario(despesaDe100);
    mudar(c.orcamento);
    c.registrar(.../** @type {[string, string, any, any]} */ (evento));
    const out = await c.perguntar({ incluirAlteracoes: true });
    assert.deepEqual(out.rows[0].tipos, tipos);
    assert.equal(out.diferenca.despesa, despesa);
    assert.equal(out.atribuida.despesa, despesa);
    assert.equal(out.status, 'changed');
  });

  test(`${nome}: sem evento fica não atribuído`, async () => {
    const c = cenario(despesaDe100);
    mudar(c.orcamento);
    const out = await c.perguntar();
    assert.equal(out.naoAtribuida.despesa, despesa);
    assert.equal(out.status, 'partial');
  });
}

test('data movida para dentro do mês e transferência desfeita vêm do evento', async () => {
  const c = cenario(db => {
    F.lancar(db, 'b', -3000, { date: 20260430 });
    F.lancar(db, 't', -4000, { category: null, transferred_id: 'x' });
  });
  F.editar(c.orcamento, 'b', { date: 20260510 });
  F.editar(c.orcamento, 't', { transferred_id: null });
  c.registrar('b', 'update', { date: 20260430 }, { date: '2026-05-10' });
  c.registrar('t', 'update', { transfer_id: 'x', payee: 'para-reserva' }, { payee: 'loja' });
  const out = await c.perguntar({ incluirAlteracoes: true });
  assert.deepEqual(out.rows.map(row => [row.lancamentoId, row.tipos]),
    [['b', ['data_movida']], ['t', ['transferencia']]]);
  assert.equal(out.atribuida.despesa, 70);
});

/** Antes completo, como a trilha grava, de um lançamento criado por `F.lancar`.
 * @param {Record<string, unknown>} [extra] */
const linhaDaTrilha = (extra = {}) => ({ acct: 'conta', amount: -10000, category: 'mercado',
  date: 20260510, payee: 'loja', transfer_id: null, ...extra });
const criacao = { account: 'conta', amount: -3000, category: 'mercado', date: '2026-05-10' };

/** Só parte da mudança tem evento: [nome, lançamentos antes, mudança, eventos, despesa].
 * @type {any[][]} */
const SEM_PROVA = [
  ['criado em junho e movido para maio sem evento', despesaDe100,
    db => F.lancar(db, 'b', -3000),
    [['b', 'create', null, { ...criacao, date: '2026-06-10' }]], 30],
  ['criado em outra conta', despesaDe100, db => F.lancar(db, 'b', -3000),
    [['b', 'create', null, { ...criacao, account: 'poupanca' }]], 30],
  ['criado, excluído e de volta sem evento', despesaDe100, db => F.lancar(db, 'b', -3000),
    [['b', 'create', null, criacao], ['b', 'delete', linhaDaTrilha({ amount: -3000 }), null]],
    30],
  ['troca de favorecido comum antes da conversão externa', despesaDe100,
    db => F.editar(db, 'a', { transferred_id: 'x', category: null }),
    [['a', 'update', linhaDaTrilha(), { payee: 'feira' }]], -100],
  ['transferência desfeita depois sem evento e refeita', despesaDe100,
    db => F.editar(db, 'a', { transferred_id: 'x', category: null }),
    [['a', 'update', linhaDaTrilha(), { payee: 'para-reserva' }],
      ['a', 'update', linhaDaTrilha({ payee: 'para-reserva', transfer_id: 'x' }),
        { payee: 'loja' }]], -100],
  ['conversão com favorecido de destino desconhecido', despesaDe100,
    db => F.editar(db, 'a', { transferred_id: 'x', category: null }),
    [['a', 'update', linhaDaTrilha(), { payee: 'sumido' }]], -100],
  ['deixou de ser transferência sem evento do vínculo',
    db => F.lancar(db, 't', -4000, { category: null, transferred_id: 'x' }),
    db => F.editar(db, 't', { transferred_id: null }),
    [['t', 'update', linhaDaTrilha({ amount: -4000, category: null, payee: 'para-reserva',
      transfer_id: 'x' }), { notes: 'n' }]], 40],
  ['vínculo desfeito fora e data movida com evento',
    db => F.lancar(db, 'b', -3000, { date: 20260430, category: null, transferred_id: 'x' }),
    db => F.editar(db, 'b', { date: 20260510, transferred_id: null }),
    [['b', 'update', linhaDaTrilha({ amount: -3000, category: null, date: 20260430,
      transfer_id: 'x' }), { date: '2026-05-10' }]], 30],
  ['data movida com evento e valor mudado sem', db => F.lancar(db, 'b', -3000, { date: 20260430 }),
    db => F.editar(db, 'b', { date: 20260510, amount: -5000 }),
    [['b', 'update', linhaDaTrilha({ amount: -3000, date: 20260430 }),
      { date: '2026-05-10' }]], 50],
  ['data movida em duas etapas, a primeira sem evento', despesaDe100,
    db => F.editar(db, 'a', { date: 20260610 }),
    [['a', 'update', linhaDaTrilha({ date: 20260520 }), { date: '2026-06-10' }]], -100],
  ['saiu do mês no escuro e voltou por evento', despesaDe100,
    db => F.lancar(db, 'b', -3000, { date: 20260512 }),
    [['b', 'update', linhaDaTrilha({ amount: -3000 }), { date: '2026-06-01' }],
      ['b', 'update', linhaDaTrilha({ amount: -3000, date: 20260601 }),
        { date: '2026-05-12' }]], 30],
  ['data movida com evento e transferência sem', despesaDe100,
    db => F.editar(db, 'a', { date: 20260601, transferred_id: 'x', category: null }),
    [['a', 'update', linhaDaTrilha(), { date: '2026-06-01' }]], -100],
  ['excluído, restaurado e excluído de novo sem evento', despesaDe100,
    db => F.editar(db, 'a', { tombstone: 1 }),
    [['a', 'delete', linhaDaTrilha(), null],
      ['a', 'update', linhaDaTrilha(), { notes: 'n' }]], -100],
  ['valor mudado sem evento antes da exclusão', despesaDe100,
    db => F.editar(db, 'a', { tombstone: 1 }),
    [['a', 'delete', linhaDaTrilha({ amount: -12000 }), null]], -100],
];

for (const [nome, antes, mudar, eventos, despesa] of SEM_PROVA) {
  test(`${nome}: não atribuído`, async () => {
    const c = cenario(antes);
    mudar(c.orcamento);
    for (const evento of eventos) {
      c.registrar(.../** @type {[string, string, any, any]} */ (evento));
    }
    const out = await c.perguntar();
    assert.equal(out.status, 'partial');
    assert.equal(out.atribuida.despesa, 0);
    assert.equal(out.naoAtribuida.despesa, despesa);
  });
}

test('criação seguida de mudanças com evento continua atribuída', async () => {
  const c = cenario(despesaDe100);
  F.lancar(c.orcamento, 'b', -5000);
  c.registrar('b', 'create', null, { ...criacao, date: '2026-06-10' });
  c.registrar('b', 'update', linhaDaTrilha({ amount: -3000, date: 20260610 }),
    { date: '2026-05-10', amount: -5000 });
  const out = await c.perguntar();
  assert.equal(out.status, 'changed');
  assert.equal(out.atribuida.despesa, 50);
});

test('transferência por transfer_id no evento é atribuída nos dois sentidos', async () => {
  const c = cenario(db => {
    despesaDe100(db);
    F.lancar(db, 't', -4000, { category: null, transferred_id: 'x' });
  });
  F.editar(c.orcamento, 'a', { transferred_id: 'y', category: null });
  F.editar(c.orcamento, 't', { transferred_id: null });
  c.registrar('a', 'update', linhaDaTrilha(), { transfer_id: 'y', category: null });
  c.registrar('t', 'update', linhaDaTrilha({ amount: -4000, category: null, transfer_id: 'x' }),
    { transfer_id: null });
  const out = await c.perguntar();
  assert.equal(out.status, 'changed');
  assert.equal(out.atribuida.despesa, -60);
});

test('data e transferência no mesmo evento: dois tipos, atribuídos', async () => {
  const c = cenario(despesaDe100);
  F.editar(c.orcamento, 'a', { date: 20260601, transferred_id: 'x', category: null });
  c.registrar('a', 'update', linhaDaTrilha(),
    { date: '2026-06-01', payee: 'para-reserva', category: null });
  const out = await c.perguntar({ incluirAlteracoes: true });
  assert.deepEqual(out.rows[0].tipos, ['data_movida', 'transferencia']);
  assert.equal(out.atribuida.despesa, -100);
});

test('troca de conta pelo patch do SDK é atribuída', async () => {
  const c = cenario(despesaDe100);
  F.editar(c.orcamento, 'a', { acct: 'poupanca' });
  c.registrar('a', 'update', linhaDaTrilha(), { account: 'poupanca' });
  const out = await c.perguntar();
  assert.equal(out.status, 'changed');
  assert.deepEqual(out.coberturaAtribuicao.lancamentos, { alterados: 1, explicados: 1 });
});

test('lançamento com dois tipos entra uma vez na diferença', async () => {
  const c = cenario(despesaDe100);
  F.editar(c.orcamento, 'a', { category: 'lazer', amount: -12000 });
  c.registrar('a', 'update', { category: 'mercado', amount: -10000 },
    { category: 'lazer', amount: -12000 });
  const out = await c.perguntar({ incluirAlteracoes: true });
  assert.deepEqual(out.rows[0].tipos, ['valor_alterado', 'categoria_alterada']);
  assert.equal(out.diferenca.despesa, 20);
  assert.equal(out.atribuida.despesa, 20);
});

test('sem mudança e trilha cobrindo o intervalo: unchanged', async () => {
  const out = await cenario(despesaDe100).perguntar();
  assert.equal(out.status, 'unchanged');
  assert.equal(out.fotografia.impressaoDigital, out.atual.impressaoDigital);
  assert.equal(out.fotografia.origem, 'regular');
  assert.equal(out.fotografia.capturadaEm, CAPTURA.toISOString());
  assert.equal(out.fotografia.dataCorte, '2026-05-31');
  assert.deepEqual(out.excludes,
    ['transferencias', 'contas-fora-do-orcamento', 'contas-em-usd']);
});

test('trilha que não cobre desde a captura deixa a comparação partial', async () => {
  const out = await cenario(despesaDe100, { inicioTrilha: null }).perguntar();
  assert.equal(out.status, 'partial');
  assert.equal(out.motivo, 'trilha_incompleta');
  assert.equal(out.coberturaAtribuicao.trilha.estado, 'unavailable');
});

test('mês sem fotografia, mês aberto e fonte indisponível nunca viram zero', async () => {
  const c = cenario(despesaDe100);
  const sem = await c.perguntar({ mes: '2026-04' });
  assert.deepEqual(sem, { currency: 'BRL', mes: '2026-04', status: 'unavailable',
    motivo: 'sem_fotografia', excludes: sem.excludes });
  assert.equal((await c.perguntar({ mes: '2026-06' })).motivo, 'mes_nao_fechado');
  assert.equal((await c.perguntar({ mes: '2026-07' })).motivo, 'mes_nao_fechado');
  c.sources.fechamentoRazao = async () => { throw new Error('sem orçamento'); };
  assert.equal((await c.perguntar()).motivo, 'fonte_indisponivel');
  c.sources.fechamentoFoto = async () => ({ estado: 'unavailable', motivo: 'orcamento_ambiguo' });
  assert.equal((await c.perguntar()).motivo, 'orcamento_ambiguo');
});

test('mes é obrigatório e cursor assinado pagina as alterações', async () => {
  const c = cenario(db => { for (const id of ['a', 'b', 'c']) F.lancar(db, id, -100); });
  for (const id of ['a', 'b', 'c']) F.editar(c.orcamento, id, { amount: -200 });
  await assert.rejects(runTool(c.sources, TOOL, {}), /mes é obrigatório/);
  const executar = createExecutor({ size: 2 });
  const primeira = await executar(c.sources, { mes: '2026-05', incluirAlteracoes: true });
  const segunda = await executar(c.sources,
    { mes: '2026-05', incluirAlteracoes: true, cursor: primeira.nextCursor });
  assert.deepEqual([...primeira.rows, ...segunda.rows].map(row => row.lancamentoId),
    ['a', 'b', 'c']);
  await assert.rejects(executar({ ...c.sources, budgetId: () => 'outro-orcamento' },
    { mes: '2026-05', incluirAlteracoes: true, cursor: primeira.nextCursor }), /invalid_cursor/);
});

/** Hash de todos os arquivos de um diretório. */
function hashDoDiretorio(dir) {
  const hash = crypto.createHash('sha256');
  for (const nome of fs.readdirSync(dir, { recursive: true }).sort()) {
    const arquivo = path.join(dir, String(nome));
    if (fs.statSync(arquivo).isFile()) hash.update(String(nome)).update(fs.readFileSync(arquivo));
  }
  return hash.digest('hex');
}

/** Fontes de produção sobre o banco do processo de teste. */
const producao = () => ({ ...fontesExtras(), today: () => '2026-06-20' });

test('consultar não cria o banco nem a fotografia', async () => {
  closeDb();
  const banco = path.join(config.CACHE_DIR, 'actualplus.sqlite');
  for (const sufixo of ['', '-wal', '-shm']) fs.rmSync(banco + sufixo, { force: true });
  const antes = hashDoDiretorio(config.CACHE_DIR);
  const out = await runTool(producao(), TOOL, { mes: '2026-05' });
  assert.equal(out.motivo, 'fonte_indisponivel');
  assert.equal(fs.existsSync(banco), false);
  assert.equal(hashDoDiretorio(config.CACHE_DIR), antes);
});

test('mês sem fotografia responde unavailable sem alterar o banco', async () => {
  const banco = path.join(config.CACHE_DIR, 'actualplus.sqlite');
  openDatabase(banco).close();
  const antes = hashDoDiretorio(config.CACHE_DIR);
  const out = await runTool(producao(), TOOL, { mes: '2026-05' });
  assert.equal(out.motivo, 'sem_fotografia');
  assert.equal(out.diferenca, undefined);
  assert.equal(hashDoDiretorio(config.CACHE_DIR), antes);
  assert.equal(identidadeDoOrcamento(config.actualBudget), 'test-budget-id');
});

/** Um lançamento de 100 e uma categoria a mais no grupo de gastos. */
const comCasa = db => {
  despesaDe100(db);
  db.exec("INSERT INTO categories(id, name, cat_group) VALUES ('casa', 'Casa', 'gastos')");
};
/** Fusão como o Actual grava: mapeia a origem no destino e apaga a origem. */
const fundir = (db, origem, destino) => {
  db.prepare('INSERT INTO category_mapping VALUES (?, ?)').run(origem, destino);
  F.editar(db, origem, { tombstone: 1 }, 'categories');
};
const virarReceita = db => F.editar(db, 'gastos', { is_income: 1 }, 'category_groups');
const trocarCategoria = c => {
  F.editar(c.orcamento, 'a', { category: 'lazer' });
  c.registrar('a', 'update', { category: 'mercado' }, { category: 'lazer' });
};

/** Configuração mudou fora da trilha: [nome, mudança, receita e despesa não atribuídas].
 * @type {[string, (c: ReturnType<typeof cenario>) => void, number, number][]} */
const CONFIGURACAO = [
  ['troca de categoria registrada e fusão do destino', c => {
    trocarCategoria(c);
    fundir(c.orcamento, 'lazer', 'salario');
  }, -100, -100],
  ['troca de conta registrada e grupo que vira de receita', c => {
    F.editar(c.orcamento, 'a', { acct: 'poupanca' });
    c.registrar('a', 'update', linhaDaTrilha(), { account: 'poupanca' });
    virarReceita(c.orcamento);
  }, -100, -100],
  ['categoria fundida sem troca registrada',
    c => fundir(c.orcamento, 'mercado', 'salario'), -100, -100],
  ['grupo que vira de receita', c => virarReceita(c.orcamento), -100, -100],
  ['valor editado com evento e grupo que passa a ser de transferência', c => {
    F.editar(c.orcamento, 'a', { amount: -12000 });
    c.registrar('a', 'update', { amount: -10000 }, { amount: -12000 });
    F.editar(c.orcamento, 'gastos', { name: 'Xfers antigos' }, 'category_groups');
  }, 0, -100],
];

for (const [nome, mudar, receita, despesa] of CONFIGURACAO) {
  test(`${nome}: configuração nunca é atribuída`, async () => {
    const c = cenario(comCasa);
    mudar(c);
    const out = await c.perguntar({ incluirAlteracoes: true });
    assert.equal(out.status, 'partial');
    assert.ok(out.rows[0].tipos.includes('escopo_configuracao'));
    assert.deepEqual([out.atribuida.receita, out.atribuida.despesa], [0, 0]);
    assert.deepEqual([out.naoAtribuida.receita, out.naoAtribuida.despesa], [receita, despesa]);
  });
}

test('fusão no mesmo grupo depois de troca registrada não é atribuída', async () => {
  const c = cenario(comCasa);
  trocarCategoria(c);
  fundir(c.orcamento, 'lazer', 'casa');
  const out = await c.perguntar({ incluirAlteracoes: true });
  assert.equal(out.status, 'partial');
  assert.deepEqual(out.rows[0].tipos, ['categoria_alterada', 'escopo_configuracao']);
  assert.equal(out.coberturaAtribuicao.lancamentos.explicados, 0);
});

test('troca registrada com configuração intacta para ela continua atribuída', async () => {
  const c = cenario(comCasa);
  trocarCategoria(c);
  fundir(c.orcamento, 'casa', 'interno');
  const out = await c.perguntar({ incluirAlteracoes: true });
  assert.equal(out.status, 'changed');
  assert.deepEqual(out.rows[0].tipos, ['categoria_alterada']);
  assert.equal(out.coberturaAtribuicao.lancamentos.explicados, 1);
});

test('valor com evento e data mudada dentro do mês sem evento não é atribuído', async () => {
  const c = cenario(despesaDe100);
  F.editar(c.orcamento, 'a', { amount: -12000, date: 20260520 });
  c.registrar('a', 'update', { amount: -10000 }, { amount: -12000 });
  const out = await c.perguntar();
  assert.equal(out.status, 'partial');
  assert.equal(out.naoAtribuida.despesa, 20);
});

/** Criação no app já vinculada; o vínculo depois é desfeito em `b`.
 * @type {[string, Record<string, unknown>][]} */
const CRIADA_VINCULADA = [
  ['por transfer_id', { transfer_id: 'x' }],
  ['por favorecido de transferência', { payee: 'para-reserva' }],
  ['com favorecido desconhecido', { payee: 'sumido' }],
];

for (const [nome, vinculo] of CRIADA_VINCULADA) {
  test(`criação ${nome} desvinculada sem evento não é atribuída`, async () => {
    const c = cenario(despesaDe100);
    F.lancar(c.orcamento, 'b', -3000);
    c.registrar('b', 'create', null, { ...criacao, ...vinculo });
    const out = await c.perguntar();
    assert.equal(out.status, 'partial');
    assert.equal(out.atribuida.despesa, 0);
    assert.equal(out.naoAtribuida.despesa, 30);
  });
}

test('criação seguida de vínculo registrado e desfeito fora não é atribuída', async () => {
  const c = cenario(despesaDe100);
  F.lancar(c.orcamento, 'b', -3000);
  c.registrar('b', 'create', null, criacao);
  c.registrar('b', 'update', linhaDaTrilha({ amount: -3000 }), { payee: 'para-reserva' });
  const out = await c.perguntar();
  assert.equal(out.status, 'partial');
  assert.equal(out.naoAtribuida.despesa, 30);
});

test('criação com favorecido comum e sem vínculo continua atribuída', async () => {
  const c = cenario(despesaDe100);
  F.lancar(c.orcamento, 'b', -3000);
  c.registrar('b', 'create', null, { ...criacao, payee: 'loja', transfer_id: null });
  const out = await c.perguntar();
  assert.equal(out.status, 'changed');
  assert.equal(out.atribuida.despesa, 30);
});

/** Lançamento de 30 fotografado fora do perímetro pela categoria de transferência. */
const emCategoriaInterna = db => F.lancar(db, 'i', -3000, { category: 'interno' });
const internoNaTrilha = (extra = {}) =>
  linhaDaTrilha({ amount: -3000, category: 'interno', ...extra });
const paraMercado = c => {
  F.editar(c.orcamento, 'i', { category: 'mercado' });
  c.registrar('i', 'update', internoNaTrilha(), { category: 'mercado' });
};

test('saída da categoria de transferência com evento é atribuída', async () => {
  const c = cenario(emCategoriaInterna);
  paraMercado(c);
  const out = await c.perguntar({ incluirAlteracoes: true });
  assert.deepEqual(out.rows[0].tipos, ['transferencia']);
  assert.equal(out.status, 'changed');
  assert.equal(out.atribuida.despesa, 30);
});

test('saída da categoria de transferência sem evento não é atribuída', async () => {
  const c = cenario(emCategoriaInterna);
  F.editar(c.orcamento, 'i', { category: 'mercado' });
  const out = await c.perguntar({ incluirAlteracoes: true });
  assert.deepEqual(out.rows[0].tipos, ['incluido']);
  assert.equal(out.status, 'partial');
  assert.equal(out.naoAtribuida.despesa, 30);
});

test('categoria trocada de novo sem evento depois da saída não é atribuída', async () => {
  const c = cenario(emCategoriaInterna);
  paraMercado(c);
  F.editar(c.orcamento, 'i', { category: 'lazer' });
  const out = await c.perguntar();
  assert.equal(out.status, 'partial');
  assert.equal(out.naoAtribuida.despesa, 30);
});

test('troca entre categorias comuns de quem não foi fotografado segue incluido', async () => {
  const c = cenario(despesaDe100);
  F.lancar(c.orcamento, 'b', -3000, { category: 'lazer' });
  c.registrar('b', 'update', linhaDaTrilha({ amount: -3000 }), { category: 'lazer' });
  const out = await c.perguntar({ incluirAlteracoes: true });
  assert.deepEqual(out.rows[0].tipos, ['incluido']);
  assert.equal(out.naoAtribuida.despesa, 30);
});

test('saída da categoria de transferência com vínculo desfeito fora não é atribuída',
  async () => {
    const c = cenario(db => F.lancar(db, 'i', -3000,
      { category: 'interno', transferred_id: 'x' }));
    F.editar(c.orcamento, 'i', { category: 'mercado', transferred_id: null });
    c.registrar('i', 'update', internoNaTrilha({ transfer_id: 'x' }), { category: 'mercado' });
    const out = await c.perguntar();
    assert.equal(out.status, 'partial');
    assert.equal(out.naoAtribuida.despesa, 30);
  });

test('criado depois da foto em categoria interna continua exigindo a prova da criação',
  async () => {
    const c = cenario(despesaDe100);
    F.lancar(c.orcamento, 'i', -3000);
    c.registrar('i', 'create', null, { ...criacao, amount: -1000, category: 'interno' });
    c.registrar('i', 'update', internoNaTrilha(), { category: 'mercado' });
    const out = await c.perguntar({ incluirAlteracoes: true });
    assert.deepEqual(out.rows[0].tipos, ['incluido']);
    assert.equal(out.status, 'partial');
    assert.equal(out.naoAtribuida.despesa, 30);
  });
