'use strict';
// @ts-check
// AUD-04: retenção fiscal e expurgo dos diagnósticos da trilha de auditoria.
// Fixtures sintéticas; nenhum acesso a produção, rede ou credencial.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase } = require('../lib/db.js');
const { createEventosRazaoStore } = require('../actual/eventos-razao-store.js');
const {
  prazoFiscal, corteFiscal, corteDiagnostico, expirouFiscal, expirouDiagnostico,
  expurgarAuditoria, DIAS_DIAGNOSTICO,
} = require('../actual/retencao-auditoria.js');
const { runTool } = require('../daemon/mcp-tool-calls.js');
const { TOOLS } = require('../daemon/mcp-tools.js');

const ORCAMENTO = 'orcamento-sintetico';
const MS_DIA = 24 * 60 * 60 * 1000;

/** Banco real com as migrações, num cache temporário. */
function banco() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'retencao-auditoria-'));
  return { dir, db: openDatabase(path.join(dir, 'actualplus.sqlite')) };
}

/** Snapshot sintético do dia, só para autorizar o expurgo. */
function criarBackup(dir, dia) {
  const pasta = path.join(dir, 'backups', dia);
  fs.mkdirSync(pasta, { recursive: true });
  fs.writeFileSync(path.join(pasta, 'actualplus.sqlite'), 'snapshot sintético');
}

/** @param {any} db @param {string} criadoEm @param {string} [chave] */
function evento(db, criadoEm, chave = `k-${criadoEm}`) {
  const store = createEventosRazaoStore({ db });
  store.registrarIntencao({
    orcamento: ORCAMENTO, entidade: 'lancamento', entidadeId: chave,
    operacao: 'update', camposAlterados: ['notes'], antes: { amount: 0 }, depois: { amount: 0 },
    ator: 'user', chaveIdempotencia: chave, criadoEm,
  });
  store.confirmar(chave, criadoEm);
}

/** @param {any} db @param {string} orcamento @param {string} chave
 * @param {string} criadoEm @returns {any} */
function registrarEvento(db, orcamento, chave, criadoEm) {
  const store = createEventosRazaoStore({ db });
  const registro = store.registrarIntencao({
    orcamento, entidade: 'lancamento', entidadeId: chave,
    operacao: 'update', camposAlterados: ['notes'], antes: { amount: 0 }, depois: { amount: 0 },
    ator: 'user', chaveIdempotencia: chave, criadoEm,
  });
  store.confirmar(chave, criadoEm);
  return registro;
}

/** @param {any} db @param {{id:string, iniciadaEm:string, estado?:string,
 *   motivo?:string|null}} execucao */
function execucao(db, { id, iniciadaEm, estado = 'ok', motivo = null }) {
  db.prepare(`INSERT INTO execucoes_coleta(
    id, orcamento, gatilho, iniciada_em, terminada_em, estado, motivo_incompleto)
    VALUES (?, ?, 'tick', ?, ?, ?, ?)`).run(id, ORCAMENTO, iniciadaEm, iniciadaEm, estado, motivo);
}

/** @param {any} db @param {{id:string, execucaoId:string, criadoEm:string,
 *   erroCodigo?:string|null, erroMensagem?:string|null}} item */
function item(db, { id, execucaoId, criadoEm, erroCodigo = null, erroMensagem = null }) {
  db.prepare(`INSERT INTO itens_coleta(
    id, execucao_id, orcamento, desfecho, erro_codigo, erro_mensagem, chave_idempotencia, criado_em)
    VALUES (?, ?, ?, 'failed', ?, ?, ?, ?)`)
    .run(id, execucaoId, ORCAMENTO, erroCodigo, erroMensagem, `chave-${id}`, criadoEm);
}

const contar = (/** @type {any} */ db, /** @type {string} */ tabela) =>
  Number(db.prepare(`SELECT COUNT(*) AS n FROM ${tabela}`).get().n);

test('prazo fiscal: fato de janeiro e de dezembro do ano Y param em 31/12/Y+6', () => {
  assert.equal(prazoFiscal('2026-01-15T10:00:00.000Z'), '2033-01-01T00:00:00.000Z');
  assert.equal(prazoFiscal('2026-12-31T23:59:59.999Z'), '2033-01-01T00:00:00.000Z');
  assert.equal(corteFiscal('2032-12-31T23:59:59.999Z'), '2026-01-01T00:00:00.000Z');
  assert.equal(corteFiscal('2033-01-01T00:00:00.000Z'), '2027-01-01T00:00:00.000Z');
  assert.equal(expirouFiscal('2026-12-31T23:59:59.999Z', '2032-12-31T23:59:59.999Z'), false);
  assert.equal(expirouFiscal('2026-12-31T23:59:59.999Z', '2033-01-01T00:00:00.000Z'), true);
  assert.equal(expirouFiscal('2027-01-01T00:00:00.000Z', '2033-06-01T00:00:00.000Z'), false);
});

test('diagnóstico sensível: 89 dias retido, 91 dias expirado', () => {
  assert.equal(DIAS_DIAGNOSTICO, 90);
  const agora = '2033-06-01T00:00:00.000Z';
  const emDias = (/** @type {number} */ dias) => new Date(Date.parse(agora) - dias * MS_DIA).toISOString();
  assert.equal(corteDiagnostico(agora), emDias(90));
  assert.equal(expirouDiagnostico(emDias(89), agora), false);
  assert.equal(expirouDiagnostico(emDias(91), agora), true);
});

test('sem backup do dia não expurga nada e avisa pelo resultado', () => {
  const { dir, db } = banco();
  evento(db, '2026-01-10T10:00:00.000Z');
  const antes = contar(db, 'eventos_razao');
  const resultado = expurgarAuditoria({ db, cacheDir: dir, agora: '2033-01-01T12:00:00.000Z',
    dia: '2033-01-01' });
  assert.deepEqual(resultado, { executado: false, motivo: 'backup_ausente', dia: '2033-01-01' });
  assert.equal(contar(db, 'eventos_razao'), antes);
  db.close();
});

test('expurgo fiscal remove 2026, mantém 2027 e atualiza retenção por fonte', () => {
  const { dir, db } = banco();
  evento(db, '2026-01-10T10:00:00.000Z', 'jan-2026');
  evento(db, '2026-12-31T23:59:59.999Z', 'dez-2026');
  evento(db, '2027-01-01T00:00:00.000Z', 'jan-2027');
  execucao(db, { id: 'exec-antiga', iniciadaEm: '2026-06-01T10:00:00.000Z' });
  item(db, { id: 'item-antigo', execucaoId: 'exec-antiga', criadoEm: '2026-06-01T10:00:00.000Z' });
  execucao(db, { id: 'exec-nova', iniciadaEm: '2027-02-01T10:00:00.000Z' });
  item(db, { id: 'item-novo', execucaoId: 'exec-nova', criadoEm: '2027-02-01T10:00:00.000Z' });
  criarBackup(dir, '2033-01-01');

  const resultado = expurgarAuditoria({ db, cacheDir: dir, agora: '2033-01-01T12:00:00.000Z',
    dia: '2033-01-01' });
  assert.equal(resultado.executado, true);
  assert.deepEqual(resultado.expurgados, { eventos: 2, execucoes: 1, itens: 1, automacaoExecucoes: 0, automacaoEtapas: 0, fechamentos: 0, revisoesOrcamento: 0 });
  assert.deepEqual(db.prepare('SELECT chave_idempotencia FROM eventos_razao').all(),
    [{ chave_idempotencia: 'jan-2027' }]);
  assert.deepEqual(db.prepare('SELECT id FROM execucoes_coleta').all(), [{ id: 'exec-nova' }]);
  assert.deepEqual(db.prepare('SELECT id FROM itens_coleta').all(), [{ id: 'item-novo' }]);

  const razao = db.prepare("SELECT inicio_captura, retencao_inicio FROM cobertura_captura WHERE fonte = 'razao'").get();
  assert.equal(razao.inicio_captura, '2026-01-10T10:00:00.000Z');
  assert.equal(razao.retencao_inicio, '2027-01-01T00:00:00.000Z');
  const coleta = db.prepare("SELECT inicio_captura, retencao_inicio FROM cobertura_captura WHERE fonte = 'coleta'").get();
  assert.equal(coleta.inicio_captura, '2027-02-01T10:00:00.000Z');
  assert.equal(coleta.retencao_inicio, '2027-02-01T10:00:00.000Z');
  db.close();
});

test('piso combinado entre aliases usa o corte do expurgo, não o início do alias novo', () => {
  const { dir, db } = banco();
  registrarEvento(db, 'alias-antigo', 'antigo-2026', '2026-06-01T10:00:00.000Z');
  registrarEvento(db, 'alias-antigo', 'antigo-2027', '2027-06-01T10:00:00.000Z');
  registrarEvento(db, 'alias-novo', 'novo-2028', '2028-06-01T10:00:00.000Z');
  criarBackup(dir, '2033-01-01');
  expurgarAuditoria({ db, cacheDir: dir, agora: '2033-01-01T12:00:00.000Z', dia: '2033-01-01' });

  const store = createEventosRazaoStore({ db });
  assert.equal(store.cobertura('razao', 'alias-novo').retencaoInicio,
    '2027-01-01T00:00:00.000Z', 'o alias que passou a capturar depois herda o corte do banco');
  const leitura = store.consultarAlteracoes({
    orcamentos: ['alias-antigo', 'alias-novo'],
    desde: '2027-01-01T00:00:00.000Z', ate: '2027-12-31T23:59:59.999Z',
  });
  assert.equal(leitura.estado, 'ok');
  assert.equal(leitura.parcial, false);
  assert.equal(leitura.retencaoInicio, '2027-01-01T00:00:00.000Z');
  assert.deepEqual(leitura.eventos.map(linha => linha.entidadeId), ['antigo-2027'],
    'o histórico ainda retido do alias antigo continua visível');
  db.close();
});

test('expurgo de todo o histórico não reaproveita seq já emitido', () => {
  const { dir, db } = banco();
  const store = createEventosRazaoStore({ db });
  let ultimo;
  for (let i = 1; i <= 3; i++) {
    ultimo = registrarEvento(db, ORCAMENTO, `seq-${i}`, `2026-01-0${i}T10:00:00.000Z`);
  }
  assert.equal(ultimo.seq, 3);
  criarBackup(dir, '2033-01-01');
  expurgarAuditoria({ db, cacheDir: dir, agora: '2033-01-01T12:00:00.000Z', dia: '2033-01-01' });
  assert.equal(contar(db, 'eventos_razao'), 0);

  const novo = registrarEvento(db, ORCAMENTO, 'novo-seq', '2033-02-01T10:00:00.000Z');
  assert.ok(novo.seq > ultimo.seq, `seq ${novo.seq} deveria ser maior que ${ultimo.seq}`);
  assert.equal(novo.seq, ultimo.seq + 1);
  const pagina = store.listar({ orcamento: ORCAMENTO, depoisSeq: ultimo.seq });
  assert.deepEqual(pagina.eventos.map(linha => linha.entidadeId), ['novo-seq'],
    'o leitor que retoma pelo proximoSeq antigo encontra o evento novo');
  db.close();
});

test('execução de 31/12 com item de 01/01 seguinte só sai com o item', () => {
  const { dir, db } = banco();
  execucao(db, { id: 'exec-virada', iniciadaEm: '2026-12-31T23:00:00.000Z' });
  item(db, { id: 'item-virada', execucaoId: 'exec-virada', criadoEm: '2027-01-01T00:00:00.000Z' });

  criarBackup(dir, '2033-01-01');
  const primeiro = expurgarAuditoria({ db, cacheDir: dir, agora: '2033-01-01T12:00:00.000Z',
    dia: '2033-01-01' });
  assert.deepEqual(primeiro.expurgados, { eventos: 0, execucoes: 0, itens: 0, automacaoExecucoes: 0, automacaoEtapas: 0, fechamentos: 0, revisoesOrcamento: 0 },
    'a execução vencida fica enquanto tiver item retido');
  assert.deepEqual(db.prepare('SELECT id FROM execucoes_coleta').all(), [{ id: 'exec-virada' }]);
  assert.deepEqual(db.prepare('SELECT id FROM itens_coleta').all(), [{ id: 'item-virada' }]);

  criarBackup(dir, '2034-01-01');
  const segundo = expurgarAuditoria({ db, cacheDir: dir, agora: '2034-01-01T12:00:00.000Z',
    dia: '2034-01-01' });
  assert.deepEqual(segundo.expurgados, { eventos: 0, execucoes: 1, itens: 1, automacaoExecucoes: 0, automacaoEtapas: 0, fechamentos: 0, revisoesOrcamento: 0 },
    'quando o item vence, execução e item saem juntos');
  assert.equal(contar(db, 'execucoes_coleta'), 0);
  assert.equal(contar(db, 'itens_coleta'), 0);
  db.close();
});

test('diagnósticos vencem em 90 dias mantendo código, contagens e desfecho', () => {
  const { dir, db } = banco();
  const agora = '2033-06-01T00:00:00.000Z';
  const emDias = (/** @type {number} */ dias) => new Date(Date.parse(agora) - dias * MS_DIA).toISOString();
  execucao(db, { id: 'exec-91', iniciadaEm: emDias(91), estado: 'partial', motivo: 'motivo antigo' });
  execucao(db, { id: 'exec-89', iniciadaEm: emDias(89), estado: 'partial', motivo: 'motivo recente' });
  item(db, { id: 'item-91', execucaoId: 'exec-91', criadoEm: emDias(91),
    erroCodigo: 'AUTH', erroMensagem: 'mensagem antiga' });
  item(db, { id: 'item-89', execucaoId: 'exec-89', criadoEm: emDias(89),
    erroCodigo: 'AUTH', erroMensagem: 'mensagem recente' });
  criarBackup(dir, '2033-06-01');

  const resultado = expurgarAuditoria({ db, cacheDir: dir, agora, dia: '2033-06-01' });
  assert.deepEqual(resultado.diagnostico, { itens: 1, execucoes: 1 });
  const linhas = /** @type {any[]} */ (db.prepare(
    'SELECT id, erro_codigo, erro_mensagem, desfecho FROM itens_coleta ORDER BY id').all());
  assert.deepEqual(linhas, [
    { id: 'item-89', erro_codigo: 'AUTH', erro_mensagem: 'mensagem recente', desfecho: 'failed' },
    { id: 'item-91', erro_codigo: 'AUTH', erro_mensagem: null, desfecho: 'failed' },
  ]);
  const execs = /** @type {any[]} */ (db.prepare(
    'SELECT id, estado, motivo_incompleto FROM execucoes_coleta ORDER BY id').all());
  assert.deepEqual(execs, [
    { id: 'exec-89', estado: 'partial', motivo_incompleto: 'motivo recente' },
    { id: 'exec-91', estado: 'partial', motivo_incompleto: null },
  ]);
  db.close();
});

test('expurgo é idempotente: a segunda execução não remove nem anula de novo', () => {
  const { dir, db } = banco();
  const agora = '2033-06-01T00:00:00.000Z';
  const antigo = new Date(Date.parse(agora) - 91 * MS_DIA).toISOString();
  evento(db, '2026-01-10T10:00:00.000Z', 'antigo');
  execucao(db, { id: 'exec-91', iniciadaEm: antigo, estado: 'partial', motivo: 'motivo antigo' });
  item(db, { id: 'item-91', execucaoId: 'exec-91', criadoEm: antigo,
    erroCodigo: 'AUTH', erroMensagem: 'mensagem antiga' });
  criarBackup(dir, '2033-06-01');

  const primeira = expurgarAuditoria({ db, cacheDir: dir, agora, dia: '2033-06-01' });
  const segunda = expurgarAuditoria({ db, cacheDir: dir, agora, dia: '2033-06-01' });
  assert.deepEqual(primeira.expurgados, { eventos: 1, execucoes: 0, itens: 0, automacaoExecucoes: 0, automacaoEtapas: 0, fechamentos: 0, revisoesOrcamento: 0 });
  assert.deepEqual(segunda.expurgados, { eventos: 0, execucoes: 0, itens: 0, automacaoExecucoes: 0, automacaoEtapas: 0, fechamentos: 0, revisoesOrcamento: 0 });
  assert.deepEqual(segunda.diagnostico, { itens: 0, execucoes: 0 });
  assert.equal(contar(db, 'eventos_razao'), 0);
  db.close();
});

test('consulta antes da retenção devolve fora_da_retencao e publica retencaoInicio', async () => {
  const { dir, db } = banco();
  evento(db, '2026-01-10T10:00:00.000Z', 'antigo');
  evento(db, '2027-02-01T10:00:00.000Z', 'retido');
  criarBackup(dir, '2033-01-01');
  expurgarAuditoria({ db, cacheDir: dir, agora: '2033-01-01T12:00:00.000Z', dia: '2033-01-01' });

  const store = createEventosRazaoStore({ db });
  const antes = store.consultarAlteracoes({ orcamento: ORCAMENTO, ate: '2026-12-31T23:59:59.999Z' });
  assert.equal(antes.estado, 'unavailable');
  assert.equal(antes.motivo, 'fora_da_retencao');
  assert.equal(antes.retencaoInicio, '2027-01-01T00:00:00.000Z');
  const parcial = store.consultarAlteracoes({ orcamento: ORCAMENTO,
    desde: '2026-01-01T00:00:00.000Z', ate: '2027-12-31T23:59:59.999Z' });
  assert.equal(parcial.estado, 'ok');
  assert.equal(parcial.parcial, true);
  assert.equal(parcial.motivo, 'fora_da_retencao');
  assert.deepEqual(parcial.eventos.map(linha => linha.entidadeId), ['retido']);

  const sources = {
    budgetId: () => ORCAMENTO,
    alteracoesRazao: query => store.consultarAlteracoes({ ...query, orcamentos: [ORCAMENTO] }),
  };
  const out = await runTool(sources, 'alteracoes_lancamentos', { ate: '2026-12-31' });
  assert.equal(out.cobertura.estado, 'unavailable');
  assert.equal(out.cobertura.motivo, 'fora_da_retencao');
  assert.equal(out.cobertura.retencaoInicio, '2027-01-01T00:00:00.000Z');
  assert.deepEqual(out.rows, []);
  db.close();
});

test('retenção combinada entre aliases usa o maior piso, não o início mais antigo', () => {
  const { db } = banco();
  const inserir = db.prepare(`INSERT INTO cobertura_captura(
    fonte, orcamento, inicio_captura, atualizado_em, retencao_inicio)
    VALUES ('razao', ?, ?, '2033-01-01T00:00:00.000Z', ?)`);
  inserir.run('alias-a', '2026-01-01T00:00:00.000Z', '2030-01-01T00:00:00.000Z');
  inserir.run('alias-b', '2027-01-01T00:00:00.000Z', null);

  const store = createEventosRazaoStore({ db });
  const antes = store.consultarAlteracoes({
    orcamentos: ['alias-a', 'alias-b'], ate: '2029-12-31T23:59:59.999Z',
  });
  assert.equal(antes.estado, 'unavailable');
  assert.equal(antes.motivo, 'fora_da_retencao');
  assert.equal(antes.retencaoInicio, '2030-01-01T00:00:00.000Z');
  db.close();
});

test('nenhuma ferramenta MCP expõe expurgo e a consulta não apaga evidência', async () => {
  assert.equal(TOOLS.some(tool => /expurg|retenc/.test(tool.name)), false);
  const { dir, db } = banco();
  evento(db, '2026-01-10T10:00:00.000Z', 'antigo');
  criarBackup(dir, '2033-01-01');
  expurgarAuditoria({ db, cacheDir: dir, agora: '2033-01-01T12:00:00.000Z', dia: '2033-01-01' });

  const store = createEventosRazaoStore({ db });
  const sources = {
    budgetId: () => ORCAMENTO,
    alteracoesRazao: query => store.consultarAlteracoes({ ...query, orcamentos: [ORCAMENTO] }),
  };
  const antes = contar(db, 'cobertura_captura');
  await runTool(sources, 'alteracoes_lancamentos', {});
  await runTool(sources, 'alteracoes_lancamentos', { ate: '2033-12-31' });
  assert.equal(contar(db, 'cobertura_captura'), antes);
  db.close();
});
