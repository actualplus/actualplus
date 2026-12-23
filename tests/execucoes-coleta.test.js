'use strict';
// @ts-check
// AUD-03: execuções e itens da coleta Open Finance. Fixtures sintéticas; nada
// aqui toca a rede, credenciais reais ou o cache de produção.
require('./_setup');

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { openDatabase } = require('../lib/db.js');
const { createExecucoesColetaStore, sanitizarErro } = require('../actual/execucoes-coleta-store.js');
const { criarColetaAuditoria, criarAuditoriaDaColeta } = require('../actual/execucoes-coleta.js');
const { identidadeDoOrcamento } = require('../actual/orcamento-auditoria.js');
const config = require('../config/config.js');
const { reconcilePluggyImports } = require('../actual/import-reconciliation.js');

const AGORA = '2026-09-02T10:00:00.000Z';

/**
 * Valores sintéticos montados em tempo de execução: nenhum literal do arquivo
 * tem forma de credencial real, e a redação continua sendo exercitada nos
 * mesmos formatos que chegam da fonte (UUID, JWT e sequências longas).
 */
function valoresSinteticos() {
  const segredo = `sintetico-${'z'.repeat(40)}`;
  const uuid = [8, 4, 4, 4, 12].map(tamanho => 'a'.repeat(tamanho)).join('-');
  const jwt = [
    Buffer.from('{"alg":"HS256"}').toString('base64url'),
    Buffer.from('{"sub":"sintetico"}').toString('base64url'),
    'assinaturaSintetica',
  ].join('.');
  return { segredo, uuid, jwt };
}

/** Ids determinísticos, um por chamada, como o gerador aleatório de produção. */
function geradorDeIds(...valores) {
  let indice = 0;
  return () => valores[indice++] ?? `extra-${indice}`;
}

/** Banco de auditoria com as migrações reais (inclui a 010). */
function bancoDeAuditoria() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coleta-auditoria-'));
  return { dir, db: openDatabase(path.join(dir, 'auditoria.sqlite')) };
}

/** Banco mínimo do orçamento, no formato que a reconciliação consulta. */
function bancoDoOrcamento(accounts = [{ id: 'a1', name: 'Conta' }]) {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE accounts (id TEXT PRIMARY KEY, name TEXT, tombstone INTEGER DEFAULT 0,
      closed INTEGER DEFAULT 0, account_sync_source TEXT);
    CREATE TABLE transactions (id TEXT PRIMARY KEY, acct TEXT, amount INTEGER, date INTEGER,
      financial_id TEXT, raw_synced_data TEXT, tombstone INTEGER DEFAULT 0,
      isParent INTEGER DEFAULT 0, parent_id TEXT, transferred_id TEXT, imported_description TEXT, notes TEXT);
    CREATE TABLE preferences (id TEXT PRIMARY KEY, value TEXT);`);
  const inserir = db.prepare('INSERT INTO accounts (id,name,tombstone,closed,account_sync_source) VALUES (?,?,?,?,?)');
  for (const conta of accounts) inserir.run(conta.id, conta.name, 0, 0, 'pluggyai');
  return db;
}

/** Execução criada pela reconciliação, lida direto da tabela. */
function execucaoDaColeta({ db }, orcamento) {
  const linhas = /** @type {any[]} */ (db.prepare(
    'SELECT * FROM execucoes_coleta WHERE orcamento = ?').all(orcamento));
  assert.equal(linhas.length, 1, 'a coleta abre exatamente uma execução');
  return linhas[0];
}

/** Itens da execução lidos direto da tabela — a consulta do produto fica para a próxima unidade. */
function itensDaExecucao(db, execucaoId) {
  return /** @type {any[]} */ (db.prepare(
    'SELECT * FROM itens_coleta WHERE execucao_id = ? ORDER BY criado_em, id').all(execucaoId));
}

function fechar({ db, dir }, orcamentoDb) {
  orcamentoDb?.close();
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

/**
 * Abre, registra um item e encerra uma execução pela fábrica que lê a config.
 * @param {{dir: string, db: any}} base
 * @param {string|number} sufixo
 */
function coletarPelaConfiguracao(base, sufixo) {
  const store = createExecucoesColetaStore({
    db: base.db, agora: () => AGORA,
    id: geradorDeIds(`exec-config-${sufixo}`, `item-config-${sufixo}`),
  });
  const auditoria = criarAuditoriaDaColeta({ auditoria: { store, agora: () => AGORA } });
  assert.ok(auditoria, 'config com orçamento identificável liga a auditoria');
  assert.equal(auditoria.abrir(), `exec-config-${sufixo}`);
  auditoria.registrar({
    itemId: 'item-unico', contaId: 'conta-unica', desfecho: 'ok',
    janelaDe: '2026-09-01', janelaAte: '2026-09-02', paginas: 1,
    completo: true, recebidos: 1, importados: 1,
  });
  auditoria.encerrar();
  return /** @type {any} */ (base.db.prepare(
    'SELECT * FROM execucoes_coleta WHERE id = ?').get(`exec-config-${sufixo}`));
}

test('A03.1: dez itens com desfechos distintos viram totais exclusivos e estado agregado', () => {
  const base = bancoDeAuditoria();
  const store = createExecucoesColetaStore({ db: base.db, agora: () => AGORA, id: geradorDeIds('exec-1', ...Array.from({ length: 10 }, (_, i) => `item-1-${i}`)) });
  const aberta = store.abrirExecucao({ orcamento: 'orcamento-teste', gatilho: 'tick' });
  assert.equal(aberta.estado, 'running');
  assert.equal(aberta.totais.totalItens, 0);

  const desfechos = ['ok', 'empty', 'partial', 'failed', 'skipped', 'ok', 'empty', 'partial', 'failed', 'skipped'];
  desfechos.forEach((desfecho, i) => {
    const completo = desfecho === 'ok' || desfecho === 'empty' ? true
      : desfecho === 'partial' ? false : null;
    store.registrarItem({
      execucaoId: aberta.id, itemId: `item-${i}`, contaId: `conta-${i}`,
      janelaDe: '2026-09-01', janelaAte: '2026-09-02', paginas: desfecho === 'skipped' ? null : 3,
      completo, recebidos: desfecho === 'ok' ? 4 : desfecho === 'empty' ? 0 : 1,
      importados: desfecho === 'ok' ? 2 : null, fundidos: desfecho === 'ok' ? 1 : null,
      ignorados: desfecho === 'ok' ? 1 : null, desfecho,
      erroCodigo: desfecho === 'failed' ? 'PLUGGY_INDISPONIVEL' : null,
      erroMensagem: desfecho === 'failed' ? 'falha sintética' : null,
    });
  });

  const fechada = store.encerrarExecucao(aberta.id, { terminadaEm: AGORA });
  assert.equal(fechada.estado, 'partial', 'falha/parcial/skip convivem com sucesso parcial');
  assert.equal(fechada.terminadaEm, AGORA);
  assert.deepEqual(fechada.totais, {
    totalItens: 10, totalOk: 2, totalEmpty: 2, totalPartial: 2,
    totalFailed: 2, totalSkipped: 2, recebidos: 14, importados: 4, fundidos: 2, ignorados: 2,
  });
  assert.equal(itensDaExecucao(base.db, aberta.id).length, 10);
  fechar(base);
});

test('A03.1b: falha ao registrar um item vira partial com evidência do que faltou', () => {
  const base = bancoDeAuditoria();
  const real = createExecucoesColetaStore({
    db: base.db, agora: () => AGORA, id: geradorDeIds('exec-1b', 'item-1b-a', 'item-1b-b'),
  });
  let chamadas = 0;
  const store = {
    ...real,
    registrarItem(item) {
      chamadas += 1;
      if (chamadas === 1) throw new Error('database is locked');
      return real.registrarItem(item);
    },
  };
  const auditoria = criarColetaAuditoria({
    store, orcamento: 'orcamento-teste', gatilho: 'tick', agora: () => AGORA,
    avisar: () => {},
  });
  assert.equal(auditoria.abrir(), 'exec-1b');
  assert.equal(auditoria.registrar({ itemId: 'a', contaId: 'a', desfecho: 'ok', recebidos: 1 }), null);
  assert.ok(auditoria.registrar({ itemId: 'b', contaId: 'b', desfecho: 'ok', recebidos: 2 }));

  const fechada = /** @type {any} */ (auditoria.encerrar());
  assert.equal(fechada.estado, 'partial', 'item não registrado nunca fecha como ok');
  assert.equal(fechada.totais.totalItens, 1, 'só o item sobrevivente entra nos totais');
  assert.equal(fechada.itensNaoRegistrados, 1);
  assert.match(String(fechada.motivoIncompleto), /database is locked/);

  const linha = /** @type {any} */ (base.db.prepare(
    'SELECT * FROM execucoes_coleta WHERE id = ?').get('exec-1b'));
  assert.equal(linha.estado, 'partial');
  assert.equal(linha.itens_nao_registrados, 1);
  assert.match(String(linha.motivo_incompleto), /database is locked/);
  fechar(base);
});

test('A03.1c: execução sem nenhum item registrado por falha não fecha como ok', () => {
  const base = bancoDeAuditoria();
  const real = createExecucoesColetaStore({ db: base.db, agora: () => AGORA, id: geradorDeIds('exec-1c', 'item-1c') });
  const auditoria = criarColetaAuditoria({
    store: { ...real, registrarItem() { throw new Error('disco indisponível'); } },
    orcamento: 'orcamento-teste', gatilho: 'tick', agora: () => AGORA,
    avisar: () => {},
  });
  auditoria.abrir();
  assert.equal(auditoria.registrar({ itemId: 'a', contaId: 'a', desfecho: 'ok', recebidos: 0 }), null);

  const fechada = /** @type {any} */ (auditoria.encerrar());
  assert.equal(fechada.estado, 'partial');
  assert.equal(fechada.totais.totalItens, 0);
  assert.equal(fechada.itensNaoRegistrados, 1);
  fechar(base);
});

test('A03.2: página interrompida registra item partial e não avança o watermark', async () => {
  const base = bancoDeAuditoria();
  const orcamento = bancoDoOrcamento();
  const store = createExecucoesColetaStore({ db: base.db, agora: () => AGORA, id: geradorDeIds('exec-2', 'item-2') });
  const statePath = path.join(base.dir, 'import-reconciliation.json');
  const fetchTransactions = async () => ({
    complete: false, pages: 4, cursor: 'cursor-interrompido',
    transactions: [{ id: 't1', type: 'DEBIT', amount: -10, date: '2026-09-01' }],
  });

  const resultado = await reconcilePluggyImports({
    db: orcamento, statePath, accounts: [{ id: 'a1', pluggyId: 'p1' }],
    accountSnapshots: { a1: { status: 'ok', type: 'BANK' } }, fetchTransactions,
    auditoria: { store, orcamento: 'orcamento-teste', gatilho: 'tick' },
    now: new Date(AGORA),
  });

  assert.equal(resultado.complete, false, 'paginação incompleta nunca vira rodada completa');
  assert.equal(resultado.state.lastCompleteAt, null, 'watermark não pode avançar');
  const execucao = execucaoDaColeta(base, 'orcamento-teste');
  assert.equal(execucao.estado, 'partial');
  const [item] = itensDaExecucao(base.db, execucao.id);
  assert.equal(item.desfecho, 'partial');
  assert.equal(item.completo, 0);
  assert.equal(item.paginas, 4);
  assert.equal(item.recebidos, 1);
  assert.equal(item.erro_codigo, 'PAGINACAO_INCOMPLETA');
  fechar(base, orcamento);
});

test('A03.3: retry da mesma execução/item não duplica nem sobrescreve a trilha', () => {
  const base = bancoDeAuditoria();
  const store = createExecucoesColetaStore({ db: base.db, agora: () => AGORA, id: geradorDeIds('exec-3', 'item-3') });
  const execucao = store.abrirExecucao({ orcamento: 'orcamento-teste', gatilho: 'manual' });
  const item = {
    execucaoId: execucao.id, itemId: 'item-unico', contaId: 'conta-unica',
    janelaDe: '2026-09-01', janelaAte: '2026-09-02', paginas: 2, completo: true,
    recebidos: 3, importados: 2, fundidos: 1, ignorados: 0, desfecho: 'ok',
  };

  const primeiro = store.registrarItem(item);
  const retry = store.registrarItem({ ...item, desfecho: 'failed', erroMensagem: 'falha do retry' });

  assert.equal(primeiro.nova, true);
  assert.equal(retry.nova, false);
  assert.equal(retry.chaveIdempotencia, primeiro.chaveIdempotencia);
  assert.equal(retry.desfecho, 'ok', 'a primeira escrita vence: auditoria não é mutável');
  assert.equal(retry.erroMensagem, null);
  assert.equal(itensDaExecucao(base.db, execucao.id).length, 1);
  const fechada = store.encerrarExecucao(execucao.id);
  assert.deepEqual(fechada.totais, {
    totalItens: 1, totalOk: 1, totalEmpty: 0, totalPartial: 0,
    totalFailed: 0, totalSkipped: 0, recebidos: 3, importados: 2, fundidos: 1, ignorados: 0,
  });
  fechar(base);
});

test('A03.4: segredo sintético não aparece no banco nem no aviso da auditoria', () => {
  const base = bancoDeAuditoria();
  const { segredo, uuid, jwt } = valoresSinteticos();
  const mensagens = [
    `falha Authorization: Bearer ${segredo} client_secret=${segredo} `
      + `url=https://api.exemplo.test/v2?token=${segredo}&item=abc`,
    `{"clientSecret":"${uuid}"}`,
    `{'apiKey':'${segredo}'}`,
    `{"data":{"accessToken":"${segredo}"}}`,
    `{"password":"${segredo}"}`,
    `{"consentId":"${uuid}"}`,
    `{"Authorization":"Bearer ${segredo}"}`,
    `Bearer ${jwt}`,
    `https://api.exemplo.test/v2?token=${segredo}&item=abc`,
    `token=${jwt}`,
  ];
  const store = createExecucoesColetaStore({
    db: base.db, agora: () => AGORA,
    id: geradorDeIds('exec-4', ...Array.from({ length: mensagens.length }, (_, i) => `item-4-${i}`)),
  });
  const execucao = store.abrirExecucao({ orcamento: 'orcamento-teste', gatilho: 'conta' });
  mensagens.forEach((erroMensagem, i) => store.registrarItem({
    execucaoId: execucao.id, itemId: `item-segredo-${i}`, contaId: `conta-segredo-${i}`,
    desfecho: 'failed', erroCodigo: 'AUTH', erroMensagem,
  }));

  const itens = itensDaExecucao(base.db, execucao.id);
  assert.equal(itens.length, mensagens.length);
  for (const item of itens) {
    assert.equal(item.desfecho, 'failed');
    assert.equal(item.erro_codigo, 'AUTH');
    for (const valor of [segredo, uuid, jwt]) {
      assert.equal(item.erro_mensagem.includes(valor), false, `vazou ${valor} no item`);
    }
    assert.match(item.erro_mensagem, /\[segredo\]/);
  }

  const dump = JSON.stringify({
    execucoes: base.db.prepare('SELECT * FROM execucoes_coleta').all(),
    itens: base.db.prepare('SELECT * FROM itens_coleta').all(),
  });
  for (const valor of [segredo, uuid, jwt]) {
    assert.equal(dump.includes(valor), false, `o banco inteiro fica sem ${valor}`);
  }

  for (const mensagem of mensagens) {
    const limpa = sanitizarErro(mensagem);
    assert.ok(limpa);
    for (const valor of [segredo, uuid, jwt]) assert.equal(limpa.includes(valor), false);
  }
  assert.equal(sanitizarErro('falha sintética da fonte'), 'falha sintética da fonte',
    'erro sem segredo continua legível');
  assert.match(String(sanitizarErro('Pluggy /items/abc → 400: serviço indisponível')),
    /serviço indisponível/);

  const avisos = /** @type {string[]} */ ([]);
  const auditoria = criarColetaAuditoria({
    orcamento: 'orcamento-teste', gatilho: 'conta', avisar: mensagem => avisos.push(mensagem),
    store: /** @type {any} */ ({
      abrirExecucao() { throw new Error(`{"clientSecret":"${uuid}"} token=${segredo}`); },
    }),
  });
  auditoria.abrir();
  assert.ok(avisos.length > 0);
  for (const valor of [segredo, uuid, jwt]) {
    assert.equal(avisos.join(' ').includes(valor), false, 'o aviso não vaza o segredo');
  }
  fechar(base);
});

test('A03.5: coleta vazia com páginas completas é empty, nunca failed', async () => {
  const base = bancoDeAuditoria();
  const orcamento = bancoDoOrcamento([{ id: 'a1', name: 'Vazia' }, { id: 'a2', name: 'Falha' }]);
  const store = createExecucoesColetaStore({ db: base.db, agora: () => AGORA, id: geradorDeIds('exec-5', 'item-5-a', 'item-5-b') });
  const statePath = path.join(base.dir, 'import-reconciliation.json');
  const fetchTransactions = async id => {
    if (id === 'p2') throw new Error('falha sintética da fonte');
    return { complete: true, pages: 1, transactions: [] };
  };

  const resultado = await reconcilePluggyImports({
    db: orcamento, statePath,
    accounts: [{ id: 'a1', pluggyId: 'p1' }, { id: 'a2', pluggyId: 'p2' }],
    accountSnapshots: { a1: { status: 'ok', type: 'BANK' }, a2: { status: 'ok', type: 'BANK' } },
    fetchTransactions,
    auditoria: { store, orcamento: 'orcamento-teste', gatilho: 'tick' },
    now: new Date(AGORA),
  });

  assert.equal(resultado.complete, false, 'uma conta que falhou torna a rodada incompleta');
  const execucao = execucaoDaColeta(base, 'orcamento-teste');
  assert.equal(execucao.estado, 'partial');
  const itens = itensDaExecucao(base.db, execucao.id);
  const porConta = new Map(itens.map(item => [item.conta_id, item]));
  assert.equal(porConta.get('a1')?.desfecho, 'empty');
  assert.equal(porConta.get('a1')?.completo, 1);
  assert.equal(porConta.get('a1')?.recebidos, 0);
  assert.equal(porConta.get('a2')?.desfecho, 'failed');
  assert.equal(porConta.get('a2')?.erro_codigo, 'ERROR');
  assert.equal(execucao.total_empty, 1);
  assert.equal(execucao.total_failed, 1);
  fechar(base, orcamento);
});

test('A03.6: a coleta grava só nas tabelas novas', async () => {
  const base = bancoDeAuditoria();
  const orcamento = bancoDoOrcamento();
  const store = createExecucoesColetaStore({ db: base.db, agora: () => AGORA, id: geradorDeIds('exec-6', 'item-6') });
  const tabelas = /** @type {{name: string}[]} */ (base.db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' "
    + "AND name NOT IN ('execucoes_coleta', 'itens_coleta')").all()).map(row => row.name);
  const antes = Object.fromEntries(tabelas.map(tabela => [
    tabela, /** @type {{n: number}} */ (base.db.prepare(`SELECT COUNT(*) AS n FROM "${tabela}"`).get()).n,
  ]));

  await reconcilePluggyImports({
    db: orcamento, statePath: path.join(base.dir, 'import-reconciliation.json'),
    accounts: [{ id: 'a1', pluggyId: 'p1' }],
    accountSnapshots: { a1: { status: 'ok', type: 'BANK' } },
    fetchTransactions: async () => ({
      complete: true, pages: 1, transactions: [{ id: 't1', type: 'DEBIT', amount: -10, date: '2026-09-01' }],
    }),
    auditoria: { store, orcamento: 'orcamento-teste', gatilho: 'tick' },
    now: new Date(AGORA),
  });

  const depois = Object.fromEntries(tabelas.map(tabela => [
    tabela, /** @type {{n: number}} */ (base.db.prepare(`SELECT COUNT(*) AS n FROM "${tabela}"`).get()).n,
  ]));
  assert.deepEqual(depois, antes, 'nenhuma tabela existente muda com a auditoria');
  assert.equal(/** @type {{n: number}} */ (base.db.prepare('SELECT COUNT(*) AS n FROM execucoes_coleta').get()).n, 1);
  assert.equal(/** @type {{n: number}} */ (base.db.prepare('SELECT COUNT(*) AS n FROM itens_coleta').get()).n, 1);
  fechar(base, orcamento);
});

test('A03.6b: a migração 010/011 aplica sobre um banco na versão 009 sem perder dados', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coleta-migracao-'));
  const migracoes = path.join(dir, 'migracoes');
  fs.mkdirSync(migracoes);
  for (const arquivo of fs.readdirSync(path.join(__dirname, '..', 'db', 'migrations'))) {
    if (Number(arquivo.slice(0, 3)) <= 9) {
      fs.copyFileSync(path.join(__dirname, '..', 'db', 'migrations', arquivo), path.join(migracoes, arquivo));
    }
  }
  const dbPath = path.join(dir, 'banco.sqlite');
  const v9 = openDatabase(dbPath, { migrationsDir: migracoes });
  v9.prepare("INSERT INTO documentos VALUES ('legado', 1, '{}', 'agora')").run();
  v9.close();

  const v10 = openDatabase(dbPath);
  const versoes = /** @type {{versao: number}[]} */ (v10.prepare('SELECT versao FROM schema_migrations ORDER BY versao').all())
    .map(row => row.versao);
  assert.ok([9, 10, 11, 12, 13].every(versao => versoes.includes(versao)),
    `esperava as migrações 009–013 aplicadas; vieram ${versoes.join(', ')}`);
  assert.ok(versoes.some(versao => versao >= 13));
  assert.equal(/** @type {{conteudo: string}} */ (v10.prepare("SELECT conteudo FROM documentos WHERE nome = 'legado'").get()).conteudo, '{}');
  assert.ok(v10.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'execucoes_coleta'").get());
  assert.ok(v10.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'itens_coleta'").get());
  const colunas = /** @type {{name: string}[]} */ (v10.prepare('PRAGMA table_info(execucoes_coleta)').all())
    .map(row => row.name);
  assert.ok(colunas.includes('itens_nao_registrados'));
  assert.ok(colunas.includes('motivo_incompleto'));
  v10.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('A03.7: só budgetId, só budgetName e os dois gravam na identidade do produtor do razão', t => {
  const anterior = { ...config.actualBudget };
  t.after(() => Object.assign(config.actualBudget, anterior));

  const casos = [
    { budgetId: 'grupo-so-id', budgetName: '', esperado: 'grupo-so-id' },
    { budgetId: '', budgetName: 'Casa', esperado: 'Casa' },
    { budgetId: 'grupo-com-ambos', budgetName: 'Casa', esperado: 'grupo-com-ambos' },
  ];
  for (const [indice, caso] of casos.entries()) {
    Object.assign(config.actualBudget, {
      ...anterior, budgetId: caso.budgetId, budgetName: caso.budgetName,
      dataDir: path.join(os.tmpdir(), `sem-metadata-${indice}`),
    });
    assert.equal(identidadeDoOrcamento(config.actualBudget), caso.esperado,
      'o produtor do razão usa a mesma configuração');
    const base = bancoDeAuditoria();
    const execucao = coletarPelaConfiguracao(base, indice);
    assert.equal(execucao.orcamento, caso.esperado,
      'a coleta grava sob a identidade do produtor do razão, nunca local fixo');
    const [item] = itensDaExecucao(base.db, execucao.id);
    assert.equal(item.orcamento, caso.esperado, 'o item acompanha a execução');
    fechar(base);
  }
});

test('A03.8: dois orçamentos não compartilham histórico de coleta', t => {
  const anterior = { ...config.actualBudget };
  t.after(() => Object.assign(config.actualBudget, anterior));
  const base = bancoDeAuditoria();

  Object.assign(config.actualBudget, { ...anterior, budgetId: 'grupo-a', budgetName: '', dataDir: '' });
  const primeira = coletarPelaConfiguracao(base, 'a');
  Object.assign(config.actualBudget, { ...anterior, budgetId: 'grupo-b', budgetName: '', dataDir: '' });
  const segunda = coletarPelaConfiguracao(base, 'b');

  assert.equal(primeira.orcamento, 'grupo-a');
  assert.equal(segunda.orcamento, 'grupo-b');
  assert.equal(/** @type {{n: number}} */ (base.db.prepare(
    'SELECT COUNT(*) AS n FROM execucoes_coleta WHERE orcamento = ?').get('grupo-a')).n, 1);
  assert.equal(/** @type {{n: number}} */ (base.db.prepare(
    'SELECT COUNT(*) AS n FROM execucoes_coleta WHERE orcamento = ?').get('grupo-b')).n, 1);
  assert.deepEqual(itensDaExecucao(base.db, primeira.id).map(item => item.orcamento), ['grupo-a']);
  assert.deepEqual(itensDaExecucao(base.db, segunda.id).map(item => item.orcamento), ['grupo-b']);
  fechar(base);
});

test('A03.9: nome ambíguo registra a execução fora dos orçamentos, com motivo explícito', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coleta-orcamento-ambiguo-'));
  const anterior = { ...config.actualBudget };
  t.after(() => {
    Object.assign(config.actualBudget, anterior);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  for (const [pasta, grupo] of [['local-casa-a', 'grupo-a'], ['local-casa-b', 'grupo-b']]) {
    fs.mkdirSync(path.join(dir, pasta));
    fs.writeFileSync(path.join(dir, pasta, 'metadata.json'),
      JSON.stringify({ budgetName: 'Casa', groupId: grupo }));
  }
  Object.assign(config.actualBudget, { ...anterior, budgetId: '', budgetName: 'Casa', dataDir: dir });

  const base = bancoDeAuditoria();
  const execucao = coletarPelaConfiguracao(base, 'ambiguo');
  assert.equal(execucao.orcamento, 'ambiguo:Casa');
  assert.notEqual(execucao.orcamento, 'local');
  assert.notEqual(execucao.orcamento, 'Casa');
  assert.notEqual(execucao.orcamento, 'grupo-a');
  assert.notEqual(execucao.orcamento, 'grupo-b');
  assert.deepEqual(itensDaExecucao(base.db, execucao.id).map(item => item.orcamento), ['ambiguo:Casa']);
  fechar(base);
});
