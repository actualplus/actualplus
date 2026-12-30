'use strict';
// @ts-check
// Singleton do SDK Actual Budget: configure/load/shutdown, bank sync e leitura
// de saldos. Mantém flags _verbose/_dryRun propagadas via configure().

const fs       = require('fs');
const path     = require('path');
const config   = require('../config/config.js');
const { log, warn, errMsg, suppressConsole, restoreConsole } = require('../lib/utils.js');
const dates    = require('../lib/dates.js');
const { isReadOnlyDomain, ReadOnlyUnavailableError } = require('../lib/db.js');
const { withDb, SAFE_TXN, _dateStrToInt, scheduleCategory, invalidateBudgetDbPathCache } = require('./db.js');
const { isAssignablePayee } = require('./import-rules/payee-name.js');
const { fold } = require('../lib/text.js');
const { createLocaleContext } = require('../lib/i18n.js');
const { authFields, isApiKeyRejected, redact } = require('../lib/actual-auth.js');
const { instrumentarApi } = require('./eventos-razao.js');
const { identidadeDoOrcamento, orcamentosComNome } = require('./orcamento-auditoria.js');

let api;
let engine;
let _verbose = false;
let _dryRun  = false;
// Quando setada, sinaliza reinit em voo (shutdown + clear cache).
// Próxima loadActualAPI() aguarda a promise antes de prosseguir — fecha a
// race entre o handler de unhandledRejection e o próximo tick.
let _reinitPromise = null;
// Carga e download do orçamento em curso. O singleton do SDK só aguenta uma
// operação por vez: um segundo init/downloadBudget simultâneo fecha o DB que o
// primeiro está usando. Chamadas concorrentes aguardam a mesma promessa.
/** @type {Promise<any> | null} */
let _loadingPromise = null;
/** @type {Promise<void> | null} */
let _downloadPromise = null;
let _resolvedSyncId = '';
let _resolvedLocalBudgetId = '';
// Chamadas de `runBankSync` ainda não liquidadas. O SDK não as cancela, então
// quem for encerrar/reiniciar o orçamento precisa esperar por elas (shutdown).
/** @type {Set<Promise<any>>} */
const _bankSyncInFlight = new Set();

// Retorna o sync/group ID: usa o explícito AB_BUDGET_ID se definido;
// senão, usa o groupId resolvido via getBudgets() a partir de AB_BUDGET_NAME.
function _syncId() {
  return _resolvedSyncId || config.actualBudget.budgetId;
}

async function _resolveSyncId(apiRef) {
  if (config.actualBudget.budgetId) return;
  if (_resolvedSyncId) return;
  const { budgetName } = config.actualBudget;
  if (!budgetName) return;
  log(`  🔍 resolvendo budget "${budgetName}"...`);
  suppressConsole(_verbose);
  try {
    const budgets = await apiRef.getBudgets();
    const [match] = orcamentosComNome(budgets, budgetName);
    if (!match) {
      const names = budgets.map(b => `"${b.name}"`).join(', ') || '(nenhum)';
      throw new Error(`Budget "${budgetName}" não encontrado. Budgets disponíveis: ${names}`);
    }
    _resolvedSyncId = match.groupId;
    log(`  ✅ budget "${budgetName}" → ${_resolvedSyncId}`);
  } finally { restoreConsole(); }
}

async function _resolveLocalBudgetId(apiRef, { refresh = false } = {}) {
  if (_resolvedLocalBudgetId && !refresh) return _resolvedLocalBudgetId;
  const syncId = _syncId();
  if (!syncId) throw new Error('Cannot resolve local Actual budget without a sync ID');
  suppressConsole(_verbose);
  try {
    const budgets = await apiRef.getBudgets();
    const matches = budgets.filter(budget => budget.groupId === syncId && budget.id);
    if (matches.length !== 1) {
      throw new Error(`Expected exactly one local Actual budget for sync ID "${syncId}", found ${matches.length}`);
    }
    _resolvedLocalBudgetId = matches[0].id;
    return _resolvedLocalBudgetId;
  } finally { restoreConsole(); }
}

function _clearLocalBudgetResolution() {
  _resolvedLocalBudgetId = '';
}

// Descarta TAMBÉM o groupId resolvido a partir do nome do orçamento. Diferente
// de `clearBudgetCache()`, que roda no caminho de recuperação out-of-sync e
// PRECISA preservar o sync ID (o catálogo local pode estar indisponível antes do
// re-download — ver tests/sdk-reinit.test.js). Só o caminho de troca de
// orçamento pela Configuração chama isto: lá `actual.budgetName` mudou, `config`
// foi mutado in place, e re-resolver do zero é justamente o objetivo.
function forgetResolvedBudget() {
  _resolvedSyncId = '';
  _resolvedLocalBudgetId = '';
}

function configure({ verbose = false, dryRun = false } = {}) {
  _verbose = verbose;
  _dryRun  = dryRun;
}

function getVerbose() { return _verbose; }
function getDryRun()  { return _dryRun; }

// "Antes" de update/delete para a trilha de auditoria. Lê o SQLite local do
// Actual em modo somente leitura; se o caminho ainda não existe, o produtor
// segue sem o antes em vez de impedir a mutação.
function _lerLancamentoParaAuditoria(id) {
  return withDb(db => db.prepare(`SELECT id, acct, date, amount, category, description AS payee,
    notes, cleared, financial_id AS imported_id, imported_description AS imported_payee,
    transferred_id AS transfer_id, schedule, isParent AS is_parent, isChild AS is_child,
    parent_id, starting_balance_flag, reconciled, tombstone
    FROM transactions WHERE id = ?`).get(id) ?? null);
}

// Mesma chave da fonte MCP: só a configuração, para não mudar quando o sync id
// é resolvido no meio da execução. Eventos antigos gravados com o sync id são
// lidos pelo alias em `actual/orcamento-auditoria.js`.
function _orcamentoDaAuditoria() {
  return identidadeDoOrcamento(config.actualBudget);
}

// Instrumenta o objeto do SDK uma única vez. Falha de auditoria não pode
// impedir abrir o orçamento: devolve o objeto original e avisa.
function _auditarApi(apiRef) {
  try {
    return instrumentarApi(apiRef, {
      // Função, não valor: o orçamento pode ser trocado (forgetResolvedBudget,
      // reinit) depois desta instrumentação e cada evento deve usar o atual.
      orcamento: () => _orcamentoDaAuditoria(),
      dryRun: () => _dryRun,
      lerAntes: _lerLancamentoParaAuditoria,
    });
  } catch (e) {
    warn(`  ⚠️  Auditoria do razão não instrumentada: ${errMsg(e)}`);
    return apiRef;
  }
}

// Remove o diretório de dados do SDK (cache local do orçamento) e o recria vazio.
// Chamado quando o servidor sinaliza out-of-sync — força re-download limpo.
function clearBudgetCache() {
  const dataDir = config.actualBudget.dataDir;
  _clearLocalBudgetResolution();
  // O re-download recria o dataDir com outra pasta; o caminho memorizado pelo
  // leitor direto apontaria para o banco que acabou de ser apagado.
  invalidateBudgetDbPathCache();
  try {
    if (fs.existsSync(dataDir)) fs.rmSync(dataDir, { recursive: true, force: true });
    fs.mkdirSync(dataDir, { recursive: true });
    warn('  🗑️  Cache local do orçamento removido — será re-baixado.');
  } catch (e) {
    warn(`  ⚠️  Falha ao limpar cache do orçamento: ${errMsg(e)}`);
  }
}

// Reconhece erros de cache/sync que se resolvem limpando o cache local e
// re-baixando: out-of-sync (servidor sinaliza CRDT divergente) e "unknown
// problem opening" (cache local corrompido ou incompatível após reset de
// sincronização no servidor — visto após reset manual).
function _isRecoverableInitError(e) {
  const hay = `${errMsg(e) ?? ''} ${e?.reason ?? ''} ${String(e)}`.toLowerCase();
  return hay.includes('out-of-sync')
      || hay.includes('unknown problem opening')
      || e?.constructor?.name === 'SyncError';
}

// Chave de API recusada vira erro claro e sem a chave; nunca há retentativa com a senha.
function _translateInitError(e) {
  const { apiKey } = config.actualBudget;
  if (!apiKey) return e;
  if (isApiKeyRejected(e)) {
    const locale = config.localization?.locale === 'en' ? 'en' : 'pt-BR';
    return Object.assign(new Error(createLocaleContext(locale).t('setup:probe.apiKeyRejected')),
      { code: 'api-key-rejected' });
  }
  e.message = redact(String(e.message ?? e), apiKey);
  return e;
}

// Normaliza só o texto do caminho (sem resolver symlinks): o destino efetivo
// continua o mesmo, mas derivar irmãos `.staging`/`.backup` de uma barra final
// os colocaria dentro da própria pasta ativa.
/** @param {string} dataDir @returns {string} */
function _normalizeDataDir(dataDir) {
  return path.resolve(dataDir);
}

/**
 * @param {string} dataDir
 * @returns {{dataDir: string, stagingDir: string, backupDir: string}}
 */
function _budgetStoragePaths(dataDir) {
  const normalized = _normalizeDataDir(dataDir);
  return {
    dataDir: normalized,
    stagingDir: `${normalized}.staging`,
    backupDir: `${normalized}.backup`,
  };
}

async function _initApi(apiRef, dataDir = config.actualBudget.dataDir) {
  // O teste de conexão da Configuração inicial usa este mesmo módulo do SDK;
  // uma rota de dados que o inicializasse ao mesmo tempo derrubaria o teste.
  if (config.setupNeeded) {
    throw new Error('Configuração inicial pendente: o orçamento só abre depois de salvá-la em /setup.');
  }
  suppressConsole(_verbose);
  try {
    engine = await apiRef.init({
      serverURL: config.actualBudget.serverURL,
      ...authFields(config.actualBudget),
      dataDir: _normalizeDataDir(dataDir),
      verbose:   _verbose,
    });
  } catch (e) {
    throw _translateInitError(e);
  } finally { restoreConsole(); }
}

async function _connectResolveDownload(apiRef, dataDir = config.actualBudget.dataDir) {
  await _initApi(apiRef, dataDir);
  await _resolveSyncId(apiRef);
  log('  📥 baixando orçamento...');
  suppressConsole(_verbose);
  try { await apiRef.downloadBudget(_syncId()); }
  finally { restoreConsole(); }
}

async function _initAndDownload() {
  const apiRef = require('@actual-app/api');
  _recoverInterruptedPromotion(config.actualBudget.dataDir);
  fs.mkdirSync(config.actualBudget.dataDir, { recursive: true });
  try {
    await _connectResolveDownload(apiRef);
  } catch (e) {
    if (!_isRecoverableInitError(e)) throw e;
    warn('  ⚠️  Cache local corrompido ou out-of-sync — limpando cache e retentando...');
    _reinitPromise = (async () => {
      try { await apiRef.shutdown(); } catch {}
      clearBudgetCache();
    })();
    await _reinitPromise;
    _reinitPromise = null;
    await _connectResolveDownload(apiRef);
    warn('  ✅ Budget sincronizado após limpeza de cache.');
  }
  return _auditarApi(apiRef);
}

/** Remove uma pasta de trabalho (staging/backup) sem propagar falha. @param {string} dir */
function _removeDirQuiet(dir) {
  try { if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true }); } catch {}
}

/** Banco SQLite local dentro de `dir` (layout real em subpasta ou direto na raiz). @param {string} dir */
function _findBudgetDbIn(dir) {
  if (!dir || !fs.existsSync(dir)) return null;
  const direct = path.join(dir, 'db.sqlite');
  try { if (fs.statSync(direct).isFile()) return direct; } catch {}
  let entries;
  try { entries = fs.readdirSync(dir); } catch { return null; }
  for (const entry of entries) {
    const candidate = path.join(dir, entry, 'db.sqlite');
    try { if (fs.statSync(candidate).isFile()) return candidate; } catch {}
  }
  return null;
}

/** @param {string} dir @returns {string} */
function _localIdInDir(dir) {
  const db = _findBudgetDbIn(dir);
  if (!db) return '';
  const parent = path.dirname(db);
  return parent === dir ? '' : path.basename(parent);
}

/** @param {string} dir */
function _hasValidBudgetFile(dir) {
  const db = _findBudgetDbIn(dir);
  if (!db) return false;
  try { return fs.statSync(db).size > 0; } catch { return false; }
}

/**
 * Retoma uma promoção interrompida: backup órfão sem dataDir volta a ser a
 * cópia ativa; dataDir já promovido descarta o backup; staging parcial sai.
 * @param {string} rawDataDir
 */
function _recoverInterruptedPromotion(rawDataDir) {
  const { dataDir, stagingDir: staging, backupDir: backup } = _budgetStoragePaths(rawDataDir);
  try {
    if (!fs.existsSync(dataDir) && fs.existsSync(backup)) {
      fs.renameSync(backup, dataDir);
      warn('  ♻️  Cópia local anterior restaurada após promoção interrompida.');
    } else if (fs.existsSync(dataDir) && fs.existsSync(backup)) {
      _removeDirQuiet(backup);
    }
    _removeDirQuiet(staging);
  } catch (e) {
    warn(`  ⚠️  Recuperação do orçamento local falhou: ${errMsg(e)}`);
  }
  invalidateBudgetDbPathCache();
}

/** @param {any} apiRef */
async function _shutdownRef(apiRef) {
  if (!apiRef?.shutdown) return;
  suppressConsole(_verbose);
  try { await apiRef.shutdown(); } finally { restoreConsole(); }
}

/**
 * Abre a cópia local já presente em `dataDir` sem baixar nada.
 * @param {any} apiRef @param {string} dataDir @param {string} localId
 */
async function _openBudgetFromDir(apiRef, dataDir, localId) {
  await _initApi(apiRef, dataDir);
  let id = localId;
  if (!id) {
    await _resolveSyncId(apiRef);
    id = await _resolveLocalBudgetId(apiRef, { refresh: true });
  }
  if (typeof apiRef.loadBudget === 'function') {
    suppressConsole(_verbose);
    try { await apiRef.loadBudget(id); } finally { restoreConsole(); }
  }
  return _auditarApi(apiRef);
}

/** @param {any} apiRef @param {string} dataDir @param {string} localId */
async function _reopenPreviousQuietly(apiRef, dataDir, localId) {
  try {
    api = await _openBudgetFromDir(apiRef, dataDir, localId);
    if (localId) _resolvedLocalBudgetId = localId;
    return true;
  } catch (e) {
    warn(`  ⚠️  Não foi possível reabrir a cópia local anterior: ${errMsg(e)}`);
    try { await _shutdownRef(apiRef); } catch {}
    api = undefined;
    engine = undefined;
    return false;
  }
}

/**
 * Troca a cópia ativa pela baixada/validada; em falha restaura a antiga.
 * @param {{apiRef: any, dataDir: string, stagingDir: string, backupDir: string, newLocalId: string}} opts
 */
async function _promoteStagedBudget({ apiRef, dataDir, stagingDir, backupDir, newLocalId }) {
  let movedOld = false;
  try {
    _removeDirQuiet(backupDir);
    if (fs.existsSync(dataDir)) { fs.renameSync(dataDir, backupDir); movedOld = true; }
    fs.renameSync(stagingDir, dataDir);
    try {
      api = await _openBudgetFromDir(apiRef, dataDir, newLocalId);
      if (newLocalId) _resolvedLocalBudgetId = newLocalId;
    } catch (e) {
      try { await _shutdownRef(apiRef); } catch {}
      api = undefined;
      engine = undefined;
      _removeDirQuiet(dataDir);
      if (movedOld && fs.existsSync(backupDir)) fs.renameSync(backupDir, dataDir);
      throw e;
    }
    _removeDirQuiet(backupDir);
    return api;
  } catch (e) {
    if (movedOld && !fs.existsSync(dataDir) && fs.existsSync(backupDir)) {
      try { fs.renameSync(backupDir, dataDir); } catch {}
    }
    throw e;
  }
}

/**
 * Re-download transacional do orçamento: baixa e valida em diretório
 * temporário antes de substituir a cópia ativa. Se download, validação ou
 * promoção falharem, a cópia anterior e o acesso a ela são preservados.
 * @returns {Promise<any>}
 */
async function redownloadBudget() {
  if (!isReadOnlyDomain() && _reinitPromise) {
    await _reinitPromise.catch(() => {});
    _reinitPromise = null;
  }
  return _exclusive(_redownloadBudgetNow);
}

async function _redownloadBudgetNow() {
  const apiRef = require('@actual-app/api');
  const { dataDir, stagingDir, backupDir } = _budgetStoragePaths(config.actualBudget.dataDir);
  _recoverInterruptedPromotion(dataDir);
  const snapshot = {
    hadApi: Boolean(api),
    oldSyncId: _resolvedSyncId,
    oldLocalId: _resolvedLocalBudgetId || _localIdInDir(dataDir),
    oldHadCopy: Boolean(_findBudgetDbIn(dataDir)),
  };
  if (api) {
    try { await _shutdownNow(); }
    catch (e) { _removeDirQuiet(stagingDir); throw e; }
  }
  forgetResolvedBudget();
  invalidateBudgetDbPathCache();
  let newLocalId = '';
  try {
    _removeDirQuiet(stagingDir);
    fs.mkdirSync(stagingDir, { recursive: true });
    await _connectResolveDownload(apiRef, stagingDir);
    await _shutdownRef(apiRef);
    api = undefined;
    engine = undefined;
    if (!_hasValidBudgetFile(stagingDir)) {
      throw new Error('Orçamento baixado inválido: banco local ausente.');
    }
    newLocalId = _localIdInDir(stagingDir);
    return await _promoteStagedBudget({
      apiRef, dataDir, stagingDir, backupDir, newLocalId,
    });
  } catch (e) {
    api = undefined;
    engine = undefined;
    try { await _shutdownRef(apiRef); } catch {}
    _removeDirQuiet(stagingDir);
    _recoverInterruptedPromotion(dataDir);
    _resolvedSyncId = snapshot.oldSyncId;
    _resolvedLocalBudgetId = snapshot.oldLocalId;
    invalidateBudgetDbPathCache();
    if (snapshot.hadApi && snapshot.oldHadCopy) {
      await _reopenPreviousQuietly(apiRef, dataDir, snapshot.oldLocalId);
    }
    throw e;
  }
}

// Encerramento e reabertura pelo cache não podem se sobrepor a uma carga em
// curso nem entre si: cada um espera a carga pendente liquidar (resultado
// ignorado) e a fila anterior. Quem carrega espera a fila esvaziar.
let _lifecycleTail = Promise.resolve();

function _exclusive(fn) {
  const run = _lifecycleTail
    .then(() => _loadingPromise?.catch(() => {}))
    .then(fn);
  _lifecycleTail = run.then(() => {}, () => {});
  return run;
}

async function _awaitLifecycle() {
  for (;;) {
    const tail = _lifecycleTail;
    await tail;
    if (tail === _lifecycleTail) return;
  }
}

/**
 * Favorecido que as regras `pre` do Actual dariam a uma transação ainda não
 * gravada: roda `rules-run`, o mesmo motor que `addTransactions` usa, e devolve
 * o id do favorecido resultante (ou `null`). `motor` só é passado pelos testes,
 * que usam o motor real sem abrir o orçamento configurado.
 * @param {{date: number, amount: number, imported_payee: string, account: string,
 *   payee?: string}} transacao
 * @param {{send: (nome: string, dados: any) => Promise<any>}} [motor]
 * @returns {Promise<string|null>}
 */
async function favorecidoPelasRegras(transacao, motor) {
  if (!motor) { await loadActualAPI(); motor = engine; }
  if (!motor?.send) return null;
  const resolvida = await motor.send('rules-run', { transaction: transacao });
  return typeof resolvida?.payee === 'string' && resolvida.payee ? resolvida.payee : null;
}

async function loadActualAPI() {
  if (_reinitPromise && !isReadOnlyDomain()) { await _reinitPromise; _reinitPromise = null; }
  await _awaitLifecycle();
  if (api) return api;
  // Abrir o orçamento conecta ao servidor e o baixa: consulta somente leitura só usa o já aberto.
  if (isReadOnlyDomain()) {
    throw Object.assign(new ReadOnlyUnavailableError('orçamento não está aberto; consulta somente leitura não conecta nem sincroniza'),
      { failureCode: 'budget_not_open' });
  }
  if (!_loadingPromise) {
    log('  🔗 conectando ao servidor Actual Budget...');
    // Limpa a promessa ao liquidar: se falhar, a próxima chamada tenta de novo.
    _loadingPromise = _initAndDownload().then(loaded => {
      api = loaded;
      log('  ✅ orçamento carregado');
      return loaded;
    }).finally(() => { _loadingPromise = null; });
  }
  return _loadingPromise;
}

// downloadBudget com o orçamento já aberto, sem sobrepor outro download em
// curso (stabilizeActualAPI e refreshBudget podem coincidir): quem chega
// durante o download aguarda o mesmo.
function _downloadOpenBudget(ab) {
  if (!_downloadPromise) {
    suppressConsole(_verbose);
    _downloadPromise = Promise.resolve().then(() => ab.downloadBudget(_syncId()))
      .finally(() => { _downloadPromise = null; restoreConsole(); });
  }
  return _downloadPromise;
}

// Garante que o cache local representa a versão remota atual mesmo quando o
// singleton já estava aberto. Não executa mutações de domínio.
async function stabilizeActualAPI() {
  if (_reinitPromise) { await _reinitPromise; _reinitPromise = null; }
  if (!api) {
    const loaded = await loadActualAPI();
    await _resolveLocalBudgetId(loaded, { refresh: true });
    return loaded;
  }
  await _downloadOpenBudget(api);
  await _resolveLocalBudgetId(api, { refresh: true });
  return api;
}

// Reabre exclusivamente o arquivo local estabilizado. Esta variante nunca
// chama downloadBudget: o chamador pode provar que o DB aberto é o backup que
// acabou de criar antes de autorizar qualquer mutação.
function loadActualAPIFromCache() {
  return _exclusive(_loadFromCacheNow);
}

async function _loadFromCacheNow() {
  if (_reinitPromise) { await _reinitPromise; _reinitPromise = null; }
  if (api) throw new Error('loadActualAPIFromCache requires a prior shutdown');
  const apiRef = require('@actual-app/api');
  try {
    await _initApi(apiRef);
    await _resolveSyncId(apiRef);
    const localBudgetId = await _resolveLocalBudgetId(apiRef);
    suppressConsole(_verbose);
    try { await apiRef.loadBudget(localBudgetId); }
    finally { restoreConsole(); }
    api = apiRef;
    return _auditarApi(api);
  } catch (error) {
    try { await apiRef.shutdown(); } catch {}
    api = undefined;
    engine = undefined;
    throw error;
  }
}

// Sinaliza reinit pendente: encerra o singleton se vivo e limpa cache.
// Usado pelo handler de unhandledRejection no daemon. Próxima loadActualAPI()
// aguardará _reinitPromise (se setado) antes de prosseguir, evitando a race
// entre shutdown em background e a checagem `if (api) return api`.
async function _requestReinit() {
  if (api) {
    _reinitPromise = (async () => {
      try { await shutdown(); } catch {}
      clearBudgetCache();
    })();
    await _reinitPromise;
    _reinitPromise = null;
  } else {
    clearBudgetCache();
  }
}

function shutdown() {
  return _exclusive(_shutdownNow);
}

async function _shutdownNow() {
  // Uma chamada de bank sync que estourou o timeout continua viva no SDK (ele
  // não cancela): encerrar o orçamento por baixo dela perderia o pedido e
  // poderia gravar no cache já fechado. Espera liquidar, com o mesmo teto do
  // retry; se o teto estourar, encerra mesmo assim para não travar o processo.
  if (_bankSyncInFlight.size > 0) {
    // `.then(noop, noop)` normaliza a rejeição das chamadas que já falharam:
    // aqui só interessa que todas liquidem, não o resultado de cada uma.
    const liquidacoes = [..._bankSyncInFlight].map(p => p.then(() => {}, () => {}));
    await _settlesWithin(Promise.all(liquidacoes), BANK_SYNC_SETTLE_MAX_MS);
  }
  if (api?.shutdown) {
    suppressConsole(_verbose);
    try { await api.shutdown(); } finally { restoreConsole(); }
  }
  api = undefined; // permite re-init via loadActualAPI() depois.
  engine = undefined;
}

// Sincroniza deltas do servidor antes de um bank sync — garante que o cache
// local está atualizado antes do snapshot de transações existentes. Deve ser
// chamado UMA VEZ por sessão de bank sync, antes de qualquer _runBankSync.
// No-op em dry-run (sem transações reais a importar).
async function refreshBudget() {
  if (_dryRun) return;
  const ab = await loadActualAPI();
  await _downloadOpenBudget(ab);
}

// `getAccountBalance()` sem cutoff para em HOJE, enquanto o ramo SQLite soma o
// razão inteiro. A diferença é exatamente a compra parcelada, que o Actual
// lança com a data de cada vencimento — e quem desconta o que vence depois
// de um horizonte só acerta se o saldo tiver esse dinheiro dentro. Com os dois
// ramos discordando de horizonte, o mesmo débito voltava para a folga sem nunca
// ter sido descontado: R$ 610 de parcela viravam R$ 610 a mais para gastar.
// 9999 pega o razão inteiro sem depender do relógio do processo nem mudar na
// virada do dia — mesma âncora de `scripts/envelope-migration.js`.
const LEDGER_END = new Date(9999, 11, 31);

/** @param {Date} [through] Último dia incluído no saldo. */
async function fetchBalances(through) {
  if (config.actualBudget.directDbPath) {
    const cutoff = through ? dates.abDateInt(through) : null;
    const result = {};
    for (const acct of config.actualBudget.accounts) {
      const row = withDb(db => db.prepare(
        'SELECT COALESCE(SUM(amount), 0) AS balance FROM transactions WHERE acct = ? AND isParent = 0 AND tombstone = 0 AND (? IS NULL OR date <= ?)'
      ).get(acct.id, cutoff, cutoff));
      result[acct.id] = { name: acct.name, balance: row ? row.balance : 0 };
    }
    return result;
  }
  const ab = await loadActualAPI();
  const result = {};
  for (const acct of config.actualBudget.accounts) {
    try {
      result[acct.id] = { name: acct.name, balance: await ab.getAccountBalance(acct.id, through || LEDGER_END) };
    } catch (e) {
      warn(`  ⚠️  saldo de ${acct.name} indisponível: ${errMsg(e)}`);
      result[acct.id] = { name: acct.name, balance: null };
    }
  }
  return result;
}

// Executa `fn()` com um teto de tempo em ms: se estourar, rejeita com mensagem
// clara. ISTO NÃO CANCELA A OPERAÇÃO: o `runBankSync` do @actual-app/api aceita
// só `{ accountId }` e manda o pedido ao servidor sem cancelamento — a chamada
// segue ativa depois do timeout. Quem chama precisa esperar a promise original
// liquidar antes de repetir a mesma conta (ver `_syncAccountWithRetry`).
function _withTimeout(fn, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timeout após ${ms}ms`)), ms);
  });
  return Promise.race([fn(), timeout]).finally(() => clearTimeout(timer));
}

// Espera entre as tentativas extras de uma conta que falhou (no máximo 2, mesmo tick).
const BANK_SYNC_RETRY_DELAYS_MS = [2000, 5000];

// Teto para esperar a liquidação (resolve/rejeita) da chamada que estourou o
// timeout, antes de tentar a mesma conta de novo. Sem isso, a nova tentativa
// sobrepõe rede/conciliação da conta; estourando o teto, a conta falha sem repetir.
const BANK_SYNC_SETTLE_MAX_MS = 120_000;

/**
 * Desfecho de uma chamada que estourou o timeout, em até `ms`: `settled` diz se
 * liquidou e `ok` só é true se liquidou resolvendo. `promise` nunca rejeita a
 * espera — a operação segue viva no SDK e pode terminar depois.
 * @param {Promise<any>} promise @param {number} ms
 * @returns {Promise<{ settled: boolean, ok: boolean }>}
 */
function _settleOutcome(promise, ms) {
  /** @type {NodeJS.Timeout | undefined} */
  let timer;
  const wait = new Promise(resolve => { timer = setTimeout(() => resolve({ settled: false, ok: false }), ms); });
  return Promise.race([
    promise.then(() => ({ settled: true, ok: true }), () => ({ settled: true, ok: false })),
    wait,
  ]).finally(() => clearTimeout(timer));
}

/** Resolve `true` se `promise` liquidar (resolve ou rejeita) em até `ms`. */
function _settlesWithin(promise, ms) {
  return _settleOutcome(promise, ms).then(r => r.settled);
}

const SIMPLEFIN_SLOW_MSG = 'SimpleFIN lento, tenta no próximo ciclo';

// Timeout do provedor: o servidor Actual leva minutos para responder
// /simplefin/transactions, mas o POST do SDK aborta o cliente em 60 s (valor
// fixo no SDK, sem opção). Repetir só empilha consultas pesadas no servidor.
function _isTimeoutError(e) {
  const hay = `${errMsg(e) ?? ''} ${e?.reason ?? ''} ${e?.code ?? ''} ${e?.name ?? ''} ${String(e)}`.toLowerCase();
  return /network-failure|timed[-_ ]?out|timeout|aborterror/.test(hay);
}

/**
 * @param {{ simplefin?: boolean }} [opts] `simplefin`: timeout do provedor não é repetido no tick.
 */
async function _syncAccountWithRetry(
  ab, acct, timeoutMs, delays = BANK_SYNC_RETRY_DELAYS_MS, settleMaxMs = BANK_SYNC_SETTLE_MAX_MS, opts = {},
) {
  let error;
  let timedOut = false;
  /** @type {Promise<any> | null} */
  let anterior = null;
  for (let i = 0; i <= delays.length; i++) {
    if (i > 0) {
      // A chamada anterior pode continuar rodando (o SDK não a cancela): só
      // repete a conta depois que ela liquidar, e desiste se estourar o teto.
      // Se ela liquidou com sucesso, o sync valeu — repetir duplicaria trabalho.
      const desfecho = await _settleOutcome(/** @type {Promise<any>} */ (anterior), settleMaxMs);
      if (desfecho.ok) return { name: acct.name, ok: true };
      if (!desfecho.settled) return { name: acct.name, ok: false, error };
      await new Promise(resolve => setTimeout(resolve, delays[i - 1]));
    }
    const chamada = Promise.resolve().then(() => ab.runBankSync({ accountId: acct.id }));
    // A rejeição tardia (depois do timeout) não pode virar unhandledRejection.
    chamada.catch(() => {});
    _bankSyncInFlight.add(chamada);
    chamada.then(() => _bankSyncInFlight.delete(chamada), () => _bankSyncInFlight.delete(chamada));
    anterior = chamada;
    try {
      await _withTimeout(() => chamada, timeoutMs);
      return { name: acct.name, ok: true };
    } catch (e) {
      error = errMsg(e);
      if (opts.simplefin && _isTimeoutError(e)) { timedOut = true; break; }
    }
  }
  // A última tentativa também pode ter estourado o timeout. `_runBankSync` só
  // avança para a conta seguinte (e para o diff/notificações) depois daqui, e
  // `runBankSync` não é cancelável: espera liquidar até o teto para que ela não
  // altere o ledger por baixo da próxima operação. Se liquidou com sucesso, o
  // sync valeu; estourando o teto, a conta falha e o ciclo segue sem repeti-la.
  const ultima = await _settleOutcome(/** @type {Promise<any>} */ (anterior), settleMaxMs);
  if (ultima.ok) return { name: acct.name, ok: true };
  if (timedOut) return { name: acct.name, ok: false, timeout: true, error: SIMPLEFIN_SLOW_MSG };
  return { name: acct.name, ok: false, error };
}

// Conta SimpleFIN que estourou o timeout no último ciclo: o próximo ciclo
// começa pela conta seguinte, para que ela não bloqueie sempre as demais.
let _simplefinUltimoLento = null;

function _simplefinAccountIds(accounts) {
  try {
    const fonte = new Map(withDb(db => db.prepare(
      'SELECT id, account_sync_source AS source FROM accounts WHERE tombstone = 0'
    ).all()).map(r => [r.id, r.source]));
    return new Set(accounts.filter(a => fonte.get(a.id) === 'simplefin').map(a => a.id));
  } catch (e) {
    warn(`  ⚠️  Provedor das contas indisponível, sem tratar timeout por provedor: ${errMsg(e)}`);
    return new Set();
  }
}

// Mantém as posições das contas; só as SimpleFIN giram entre si, começando
// pela seguinte à que estourou o timeout no ciclo anterior.
function _rotateSimplefin(accounts, simplefinIds) {
  const sf = accounts.filter(a => simplefinIds.has(a.id));
  const i = sf.findIndex(a => a.id === _simplefinUltimoLento);
  if (i < 0 || sf.length < 2) return accounts;
  const girado = [...sf.slice(i + 1), ...sf.slice(0, i + 1)];
  let k = 0;
  return accounts.map(a => (simplefinIds.has(a.id) ? girado[k++] : a));
}

// No banco do Actual a FK do favorecido fica em `transactions.description`
// (o `v_transactions` a expõe como `payee`), não numa coluna `payee`.
const TRACE_COLUNA_ORIGEM = { payee: 'description' };

/**
 * Colunas opcionais do trace na projeção do diff. Orçamentos/fixtures antigos
 * podem não tê-las; nesse caso o trace recebe null e a importação segue igual.
 * A origem de `payee` tem prioridade sobre a coluna de mesmo nome só quando
 * `description` existe; sem ela, mantém `payee` para fixtures legadas.
 * @param {import('better-sqlite3').Database} db @param {string[]} nomes
 */
function _traceTransactionColumns(db, nomes) {
  const existentes = new Set(db.prepare('PRAGMA table_info(transactions)').all().map(row => row.name));
  return nomes.map(nome => {
    const preferida = TRACE_COLUNA_ORIGEM[nome];
    const coluna = preferida && existentes.has(preferida) ? preferida : nome;
    return existentes.has(coluna) ? `t.${coluna} AS ${nome}` : `NULL AS ${nome}`;
  }).join(', ');
}

async function _runBankSync(accountFilter = null) {
  const accounts = accountFilter
    ? config.actualBudget.accounts.filter(a => accountFilter.has(a.name))
    : config.actualBudget.accounts;
  const total = accounts.length;
  if (_dryRun) {
    for (const acct of accounts) log(`  ${acct.name} dry-run, pulando`);
    return { failed: [], newTransactions: [], attempted: [] };
  }
  const ab    = await loadActualAPI();

  // refreshBudget() deve ser chamado pelo orquestrador ANTES de _runBankSync
  // para garantir cache local atualizado. Chamada inline removida para evitar
  // 2 downloads por tick (Pluggy + não-Pluggy rodavam cada um seu próprio download).

  // Janela de 7 dias para detectar transações novas (formato inteiro do Actual)
  const sinceInt = _dateStrToInt(dates.addDays(dates.isoDate(), -7));
  const todayInt = _dateStrToInt(dates.isoDate());

  // Snapshot bulk ANTES — 1 query SQL direta, sem overhead de SDK (24 chamadas → 0)
  const beforeIds = new Set(
    withDb(db => db.prepare(
      `SELECT t.id FROM transactions t WHERE ${SAFE_TXN} AND t.date >= ? AND t.date <= ?`
    ).all(sinceInt, todayInt).map(r => r.id))
  );

  log(`  Sincronizando ${total} conta(s)...`);
  const results = [];
  // O provedor vem de `account_sync_source` no próprio orçamento: ausência em
  // `pluggy.accounts` também descreve GoCardless/Akahu e contas sem sync bancário.
  const simplefinIds = _simplefinAccountIds(accounts);
  const ordem = _rotateSimplefin(accounts, simplefinIds);
  let simplefinLento = false;

  for (const acct of ordem) {
    const simplefin = simplefinIds.has(acct.id);
    if (simplefin && simplefinLento) {
      results.push({ name: acct.name, ok: false, error: SIMPLEFIN_SLOW_MSG });
      continue;
    }
    suppressConsole(_verbose);
    try {
      const r = await _syncAccountWithRetry(
        ab, acct, config.actualBudget.bankSyncTimeoutMs, BANK_SYNC_RETRY_DELAYS_MS, BANK_SYNC_SETTLE_MAX_MS, { simplefin });
      if (r.timeout) { simplefinLento = true; _simplefinUltimoLento = acct.id; }
      results.push(r);
    } finally { restoreConsole(); }
  }

  // Diff bulk DEPOIS — 1 query SQL direta, resolve account name via JOIN
  // Nota: no SQLite o campo é `imported_description`; o SDK o expõe como `imported_payee`.
  const newTransactions = withDb(db => db.prepare(`
    SELECT t.id, t.amount, t.date, t.notes, t.imported_description,
           ${_traceTransactionColumns(db, ['category', 'payee', 'cleared'])},
           t.transferred_id, a.name AS account, a.id AS account_id
    FROM   transactions t
    JOIN   accounts a ON t.acct = a.id
    WHERE  ${SAFE_TXN} AND t.date >= ? AND t.date <= ?
  `).all(sinceInt, todayInt)
    .filter(t => !beforeIds.has(t.id))
    .map(t => ({
      // `id` sobrevive ao map porque a notificação de Web Push precisa reconferir,
      // já depois da fase selfTransferLink, quais destas ainda existem no banco
      // (a duplicata de uma autotransferência é apagada lá).
      id:      t.id,
      account: t.account,
      accountId: t.account_id,
      date:    dates.isoDate(dates.parseAbDate(t.date)),
      amount:  t.amount,
      notes:   t.notes || t.imported_description || '',
      categoryId: t.category ?? null,
      payeeId: t.payee ?? null,
      cleared: t.cleared ?? null,
      transferId: t.transferred_id ?? null,
      importedPayee: t.imported_description ?? null,
    }))
  );

  const failed = [];
  for (let i = 0; i < results.length; i++) {
    const r = results[i];
    const prefix = `  [${i + 1}/${total}] ${r.name}`;
    if (r.ok) log(`${prefix} ✅`);
    else { log(`${prefix} ❌ ${r.error}`); failed.push(r); }
  }
  return { failed, newTransactions, attempted: results.map(r => r.name) };
}

async function runBankSync() {
  return _runBankSync(null);
}

async function runPluggyBankSync() {
  const pluggyAccounts = config.pluggy.accounts;
  if (pluggyAccounts.length === 0) {
    log('  ℹ️  Nenhuma conta marcada com contas[].pluggy — sincronizando todas as contas via Pluggy');
    return _runBankSync(null);
  }
  return _runBankSync(new Set(pluggyAccounts));
}

/**
 * Bank sync de UMA conta só, resolvida por ID (a lição de actual/accounts.js:
 * casar por ID na entrada). Usada pelo sync seletivo por conta da página Contas.
 * `_runBankSync` continua filtrando por nome internamente.
 * @param {string} accountId id da conta no orçamento
 * @returns {Promise<{failed: any[], newTransactions: any[]}>}
 */
async function runBankSyncForAccountId(accountId) {
  const acct = config.actualBudget.accounts.find(a => a.id === accountId);
  if (!acct) {
    throw new Error(`Conta ${accountId} não está configurada em /configuracao → Contas — nada a sincronizar`);
  }
  return _runBankSync(new Set([acct.name]));
}

async function runNonPluggyBankSync() {
  const pluggyAccounts = config.pluggy.accounts;
  if (pluggyAccounts.length === 0) return { failed: [], newTransactions: [], attempted: [] };
  const pluggySet = new Set(pluggyAccounts);
  const nonPluggyAccounts = config.actualBudget.accounts.filter(a => !pluggySet.has(a.name));
  if (nonPluggyAccounts.length === 0) return { failed: [], newTransactions: [], attempted: [] };
  return _runBankSync(new Set(nonPluggyAccounts.map(a => a.name)));
}

// Ranking de confiança para o gate de auto-categorização.
const _CONFIDENCE_RANK = { baixa: 1, media: 2, 'média': 2, alta: 3 };

// Aplica categorias sugeridas pelo LLM às transações, gravando via SDK (camada
// CRDT) e sincronizando com o servidor. NUNCA escreve via SQL direto: só o
// `updateTransaction` do SDK gera as mensagens de sync que propagam ao servidor.
//
// Gate: descarta itens abaixo de `minConfidence` e cujo nome de categoria não
// casa EXATAMENTE (case/trim-insensitive) com uma única categoria visível e
// não-income. No-op de escrita em dry-run (apenas resolve o que faria).
//
// @param {Array<{id:string, categoryName:string, confidence:string, description?:string, amount?:number, account?:string}>} items
// @param {{minConfidence?: string}} [opts]
// @returns {Promise<{applied:Array, skipped:Array, dryRun:boolean}>}
async function applyCategorizations(items, { minConfidence = 'alta' } = {}) {
  const result = { applied: [], skipped: [], dryRun: _dryRun };
  if (!Array.isArray(items) || items.length === 0) return result;
  const minRank = _CONFIDENCE_RANK[String(minConfidence).trim().toLowerCase()] || _CONFIDENCE_RANK.alta;

  const ab = await loadActualAPI();

  // Catálogo nome→id, categorias visíveis de despesa e de receita (a sugestão
  // de receita só existe para crédito — `_parseCategorySuggestions`).
  const groups = await ab.getCategoryGroups();
  const byName = new Map(); // nome normalizado → Set<id>
  for (const g of groups) {
    if (g.hidden) continue;
    for (const c of (g.categories || [])) {
      if (c.hidden) continue;
      const key = c.name.trim().toLowerCase();
      if (!byName.has(key)) byName.set(key, new Set());
      byName.get(key).add(c.id);
    }
  }

  for (const item of items) {
    const rank = _CONFIDENCE_RANK[String(item.confidence || 'baixa').trim().toLowerCase()] || 0;
    if (rank < minRank) { result.skipped.push({ ...item, reason: 'confiança abaixo do mínimo' }); continue; }
    const ids = byName.get(String(item.categoryName || '').trim().toLowerCase());
    if (!ids || ids.size !== 1) {
      result.skipped.push({ ...item, reason: ids ? 'categoria ambígua' : 'categoria inexistente' });
      continue;
    }
    const categoryId = [...ids][0];
    if (_dryRun) { result.applied.push({ ...item, categoryId }); continue; }
    try {
      suppressConsole(_verbose);
      try { await ab.updateTransaction(item.id, { category: categoryId }); }
      finally { restoreConsole(); }
      result.applied.push({ ...item, categoryId });
    } catch (e) {
      // `erroGravacao` separa a falha de escrita do pulo por confiança/categoria.
      result.skipped.push({ ...item, reason: `erro ao gravar: ${errMsg(e)}`, erroGravacao: true });
    }
  }

  // Propaga ao servidor (CRDT) só quando houve escrita real.
  if (!_dryRun && result.applied.length > 0 && typeof ab.sync === 'function') {
    suppressConsole(_verbose);
    try { await ab.sync(); }
    finally { restoreConsole(); }
  }
  return result;
}

// Grava categorias já escolhidas pelo usuário (revisão manual no frontend).
// items = [{ id, categoryId }]. Valida que cada categoryId existe e é visível
// (despesa ou receita: crédito sem categoria também passa pela revisão).
// Compras parceladas completas usam um lote atômico por compra. No-op em dry-run.
// Diferente de applyCategorizations: sem gate de confiança nem match por nome —
// o usuário já aprovou explicitamente cada par.
//
// @param {Array<{id:string, categoryId:string}>} items
// @returns {Promise<{applied:Array, skipped:Array, dryRun:boolean, syncPending:boolean, months:string[]}>}
async function setTransactionCategories(items) {
  const result = { applied: [], skipped: [], dryRun: _dryRun, syncPending: false, months: [] };
  if (!Array.isArray(items) || items.length === 0) return result;

  const ab = await loadActualAPI();
  const editPlan = require('./parcelas.js').fetchCategoryEditPlan(items);
  const written = new Set();
  const groups = await ab.getCategoryGroups();
  const validIds = new Set();
  for (const g of groups) {
    if (g.hidden) continue;
    for (const c of (g.categories || [])) {
      if (!c.hidden) validIds.add(c.id);
    }
  }

  for (const item of items) {
    if (!item || !item.id || !item.categoryId || !validIds.has(item.categoryId)) {
      result.skipped.push({ ...item, reason: 'categoria inválida' });
      continue;
    }
    if (written.has(item.id)) continue;
    const planned = editPlan.get(item.id);
    if (planned?.error) { result.skipped.push({ ...item, reason: errMsg(planned.error) }); continue; }
    if (planned?.group) {
      await _writeManualInstallmentCategory(ab, planned.group, item, result, written);
      continue;
    }
    if (_dryRun) { result.applied.push({ ...item }); continue; }
    try {
      suppressConsole(_verbose);
      try { await ab.updateTransaction(item.id, { category: item.categoryId }); }
      finally { restoreConsole(); }
      result.applied.push({ ...item });
    } catch (e) {
      result.skipped.push({ ...item, reason: `erro ao gravar: ${errMsg(e)}` });
    }
  }

  if (!_dryRun && result.applied.length > 0 && typeof ab.sync === 'function') {
    suppressConsole(_verbose);
    try { await ab.sync(); result.syncPending = false; }
    catch { result.syncPending = true; }
    finally { restoreConsole(); }
  }
  return result;
}

async function _writeManualInstallmentCategory(ab, group, item, result, written) {
  suppressConsole(_verbose);
  try {
    const linked = await require('./parcelas-edit.js').writeInstallmentField(ab, engine, group, item.id,
      'category', item.categoryId, { dryRun: _dryRun });
    for (const id of linked.ids) { result.applied.push({ id, categoryId: item.categoryId }); written.add(id); }
    result.months = [...new Set([...result.months, ...linked.months])];
    if (linked.syncPending) result.syncPending = true;
  } catch (e) { result.skipped.push({ ...item, reason: errMsg(e) }); }
  finally { restoreConsole(); }
}

// Grava a descrição (campo `notes` do Actual) que o usuário escreveu na página
// Transações. Quem pode ser alterada decide `fetchEditLock` antes: num filho de
// split o patch parcial reconstruiria a linha. Lança se o SDK falhar. No-op em
// dry-run. O bank sync preserva a nota (`existing.notes || trans.notes`), mas
// recompõe uma nota vazia — por isso a rota recusa texto vazio. Falha do sync
// depois da gravação não lança: devolve `syncPending: true`, como as categorias.
//
// @param {string} id
// @param {string} notes
// @param {{deferSync?:boolean}} [options]
// @returns {Promise<{dryRun:boolean, syncPending?:boolean}>}
async function setTransactionNotes(id, notes, { deferSync = false } = {}) {
  if (_dryRun) return { dryRun: true };
  const ab = await loadActualAPI();
  suppressConsole(_verbose);
  try {
    await ab.updateTransaction(id, { notes });
    let syncPending = false;
    if (!deferSync && typeof ab.sync === 'function') {
      try { await ab.sync(); }
      catch { syncPending = true; }
    }
    return { dryRun: false, syncPending };
  } finally {
    restoreConsole();
  }
}

// Sincroniza os deltas do servidor uma vez, sem rebaixar o orçamento,
// devolvendo `syncPending` em vez de lançar: quem chama decide se a operação
// pode continuar. Usado antes de uma varredura das tags nas notas, para não
// depender do retrato local. No dry-run não há escrita nem sync pendente.
//
// @returns {Promise<{dryRun:boolean, syncPending:boolean}>}
async function syncBudget() {
  if (_dryRun) return { dryRun: true, syncPending: false };
  const ab = await loadActualAPI();
  suppressConsole(_verbose);
  try {
    await ab.sync();
    return { dryRun: false, syncPending: false };
  } catch {
    return { dryRun: false, syncPending: true };
  } finally {
    restoreConsole();
  }
}

// Nota vigente de um lançamento avulso, lida depois de sincronizar: entre a
// listagem do cadastro e esta escrita outra sessão pode ter mudado o texto e as
// hashtags. Aplicar a operação sobre o retrato antigo as apagaria. `apiRef` só
// é passado pelos testes, que usam o banco local sem abrir o orçamento.
//
// @param {string} id
// @param {{sync?: () => Promise<void>}} [apiRef]
// @returns {Promise<string>}
async function readCurrentTransactionNote(id, apiRef) {
  const ab = apiRef || await loadActualAPI();
  suppressConsole(_verbose);
  try {
    // No dry-run não há escrita nem sync pendente para baixar, e o caminho de
    // parcelas também só sincroniza antes de uma gravação real.
    if (!_dryRun && typeof ab.sync === 'function') await ab.sync();
    return require('./insights.js').readTransactionNotes([id]).get(id) || '';
  } finally {
    restoreConsole();
  }
}

/** Nome de favorecido para comparação: caixa e acentos não contam. */
function normalizePayeeName(value) {
  return fold(String(value ?? '').normalize('NFKC'));
}

/** Favorecido de transferência vivo: aponta para uma conta de destino. Atribuí-lo
 * a uma transação faz o Actual criar a contrapartida e mexer no saldo daquela
 * conta. @param {any} payee */
function isTransferPayee(payee) {
  return Boolean(payee?.name) && !payee.tombstone && Boolean(payee.transfer_acct);
}

/** Resolve o favorecido escolhido na edição da linha de Transações. Só aceita
 * favorecido de comerciante: os de transferência (`transfer_acct`) são recusados
 * aqui, pelo ID (`invalidPayee`) e pelo nome (`transferPayee`), porque o Actual
 * criaria a contrapartida e alteraria o saldo da outra conta. A trava
 * (`fetchEditLock`) recusa a transação de origem, não o destino escolhido.
 * Um ID comum é validado; um nome comum é reaproveitado (comparação sem
 * caixa/acentos, sem duplicar); um nome inédito é criado no Actual.
 * @param {{payeeId?:string, payeeName?:string}} target
 * @param {any} [api] @param {any[]} [catalog]
 * @returns {Promise<{payeeId:string, payeeName:string, dryRun:boolean}>} */
async function resolvePayee({ payeeId, payeeName } = {}, api, catalog) {
  const ab = api || await loadActualAPI();
  const payees = catalog || await ab.getPayees();
  const assignable = payees.filter(isAssignablePayee);
  if (payeeId) {
    const found = assignable.find(p => p.id === payeeId);
    if (!found) throw Object.assign(new Error('favorecido inválido'), { code: 'invalidPayee' });
    return { payeeId: found.id, payeeName: found.name, dryRun: _dryRun };
  }
  const name = String(payeeName ?? '').normalize('NFKC').trim().replace(/\s+/gu, ' ');
  const key = normalizePayeeName(name);
  const existing = assignable.find(p => normalizePayeeName(p.name) === key);
  if (existing) return { payeeId: existing.id, payeeName: existing.name, dryRun: _dryRun };
  const transfer = payees.find(p => isTransferPayee(p) && normalizePayeeName(p.name) === key);
  if (transfer) throw Object.assign(new Error('favorecido de transferência'), { code: 'transferPayee' });
  if (_dryRun) return { payeeId: '(novo)', payeeName: name, dryRun: true };
  suppressConsole(_verbose);
  try {
    const created = await ab.createPayee({ name });
    if (catalog) catalog.push({ id: created, name });
    return { payeeId: created, payeeName: name, dryRun: false };
  } finally { restoreConsole(); }
}

// Grava o favorecido de UMA transação. Quem pode ser alterada decide
// `fetchEditLock` antes; o ID já vem resolvido por `resolvePayee`. Numa compra
// parcelada a rota usa `setInstallmentField`, como categoria e descrição.
// Lança se o SDK falhar. No-op em dry-run. Falha do sync depois da gravação não
// lança: devolve `syncPending: true`, como categoria e descrição.
// @param {string} id @param {string} payeeId
// @returns {Promise<{dryRun:boolean, syncPending?:boolean}>}
async function setTransactionPayee(id, payeeId) {
  if (_dryRun) return { dryRun: true };
  const ab = await loadActualAPI();
  suppressConsole(_verbose);
  try {
    await ab.updateTransaction(id, { payee: payeeId });
    let syncPending = false;
    if (typeof ab.sync === 'function') {
      try { await ab.sync(); }
      catch { syncPending = true; }
    }
    return { dryRun: false, syncPending };
  } finally {
    restoreConsole();
  }
}

/** Pula a próxima ocorrência de um agendamento, sem lançar a transação.
 * @param {string} id @param {string} expectedDate @returns {Promise<{dryRun:boolean, previousDate?: string|null, nextDate?: string|null, syncPending?: boolean}>} */
async function skipScheduleNextDate(id, expectedDate) {
  if (_dryRun) return { dryRun: true };
  const ab = await loadActualAPI();
  suppressConsole(_verbose);
  try {
    return { dryRun: false, ...await require('./schedule-skip.js').skipScheduleNextDate(ab, id, expectedDate) };
  } finally {
    restoreConsole();
  }
}

/** Confirmação do "Pagar": o que seria lançado. Recusa o que o pagamento recusaria.
 * @param {string} id @param {string} dueDate */
async function previewSchedulePay(id, dueDate) {
  const ab = await loadActualAPI();
  suppressConsole(_verbose);
  try {
    return await require('./schedule-pay.js')
      .previewSchedulePay(ab, id, dueDate, { sync: !_dryRun });
  } finally {
    restoreConsole();
  }
}

/** Lança a ocorrência com a data de hoje e a marca como paga.
 * @param {string} id @param {string} dueDate */
async function payScheduleOccurrence(id, dueDate) {
  if (_dryRun) return { dryRun: true };
  const ab = await loadActualAPI();
  suppressConsole(_verbose);
  try {
    return { dryRun: false, ...await require('./schedule-pay.js').paySchedule(ab, id, dueDate) };
  } finally {
    restoreConsole();
  }
}

/** Vincula um lançamento existente ao agendamento (FK `schedule`), o mesmo
 * vínculo que a tela do Actual grava ao arrastar um pagamento para a ocorrência.
 * @param {string} transactionId @param {string} scheduleId
 * @returns {Promise<{dryRun:boolean, syncPending?:boolean}>} */
async function linkSchedulePayment(transactionId, scheduleId) {
  if (_dryRun) return { dryRun: true };
  const ab = await loadActualAPI();
  suppressConsole(_verbose);
  try {
    await ab.updateTransaction(transactionId, { schedule: scheduleId });
    let syncPending = false;
    if (typeof ab.sync === 'function') {
      try { await ab.sync(); } catch { syncPending = true; }
    }
    return { dryRun: false, syncPending };
  } finally {
    restoreConsole();
  }
}

/**
 * Grava lançamentos num único lote do motor (`transactions-batch-update`) com
 * `runTransfers: false`: nenhum `addTransfer`/`removeTransfer` roda, então nenhuma perna é criada
 * nem apagada além do que o lote pede.
 * @param {{updated?: Array<{id: string} & Record<string, unknown>>, deleted?: Array<{id: string}>,
 *   added?: Array<{id: string} & Record<string, unknown>>}} lote
 */
async function batchUpdateTransactions({ updated = [], deleted = [], added = [] }) {
  await loadActualAPI();
  if (!engine || typeof engine.send !== 'function') throw new Error('Actual batch mutation is unavailable');
  await engine.send('transactions-batch-update', {
    added, updated, deleted, runTransfers: false, learnCategories: false, detectOrphanPayees: false,
  });
}

/** Edição conjunta de compra parcelada; null mantém o contrato de edição unitária.
 * @param {string} id @param {'notes'|'category'|'payee'} field @param {string} value */
async function setInstallmentField(id, field, value) {
  const group = require('./parcelas.js').fetchInstallmentEdit(id);
  if (!group) return null;
  const ab = await loadActualAPI();
  suppressConsole(_verbose);
  try {
    return await require('./parcelas-edit.js').writeInstallmentField(ab, engine, group, id, field, value, { dryRun: _dryRun });
  } finally { restoreConsole(); }
}

/** Nota de compra parcelada aplicando a operação à nota atual de cada parcela;
 * null mantém o contrato de edição unitária. Usado por tags e descrição, que
 * preservam as tags de cada membro.
 * @param {string} id @param {(notes: string) => string} apply
 * @param {{deferSync?:boolean}} [options] */
async function setInstallmentNotes(id, apply, { deferSync = false } = {}) {
  if (typeof apply !== 'function') return null;
  const group = require('./parcelas.js').fetchInstallmentEdit(id);
  if (!group) return null;
  const ab = await loadActualAPI();
  suppressConsole(_verbose);
  try {
    return await require('./parcelas-edit.js').writeInstallmentNotes(ab, engine, group, id, apply, { dryRun: _dryRun, deferSync });
  } finally { restoreConsole(); }
}

// Reestrutura grupos/categorias: cria grupos novos e move categorias existentes
// entre grupos, via SDK (createCategoryGroup/updateCategory) — nunca SQL direto,
// mesma regra de applyCategorizations (só o SDK gera as
// mensagens de sync que propagam ao servidor). NÃO altera nenhuma transação:
// updateCategory só muda group_id, toda transação já lançada mantém o mesmo
// `category` id de sempre.
//
// newGroups: [{ name, isIncome }] — cria via createCategoryGroup; idempotente,
// se o nome já existir reusa o id em vez de duplicar (reporta em skipped).
// moveCategories: [{ categoryName, toGroupName }] — resolve os dois nomes contra
// getCategoryGroups() (grupo de destino pode ser um recém-criado em newGroups) e
// chama updateCategory(id, { group_id }). Nome ambíguo (2+ categorias com o
// mesmo nome) é pulado, mesma cautela de applyCategorizations.
//
// @param {{newGroups?: Array<{name:string, isIncome?:boolean}>,
//           moveCategories?: Array<{categoryName:string, toGroupName:string}>}} [spec]
// @returns {Promise<{createdGroups:Array, moved:Array, skipped:Array, dryRun:boolean}>}
async function restructureCategories({ newGroups = [], moveCategories = [] } = {}) {
  const result = { createdGroups: [], moved: [], skipped: [], dryRun: _dryRun };
  if (newGroups.length === 0 && moveCategories.length === 0) return result;

  const ab = await loadActualAPI();
  const groups = await ab.getCategoryGroups();

  const groupIdByName = new Map(); // nome normalizado → id (grupos sempre 1:1 aqui)
  for (const g of groups) groupIdByName.set(g.name.trim().toLowerCase(), g.id);

  const catIdByName = new Map(); // nome normalizado → Set<id>
  const catNameById = new Map(); // id → nome real (ver updateCategory abaixo)
  for (const g of groups) {
    for (const c of (g.categories || [])) {
      const key = c.name.trim().toLowerCase();
      if (!catIdByName.has(key)) catIdByName.set(key, new Set());
      catIdByName.get(key).add(c.id);
      catNameById.set(c.id, c.name);
    }
  }

  let changed = false;

  for (const spec of newGroups) {
    const key = spec.name.trim().toLowerCase();
    if (groupIdByName.has(key)) { result.skipped.push({ ...spec, reason: 'grupo já existe' }); continue; }
    if (_dryRun) {
      // Registra o grupo como "vai existir" (id null) para que moveCategories
      // consiga resolver um destino que só nasce nesta mesma chamada dry-run.
      result.createdGroups.push({ ...spec, id: null });
      groupIdByName.set(key, null);
      continue;
    }
    try {
      suppressConsole(_verbose);
      let id;
      try { id = await ab.createCategoryGroup({ name: spec.name, is_income: !!spec.isIncome }); }
      finally { restoreConsole(); }
      groupIdByName.set(key, id);
      result.createdGroups.push({ ...spec, id });
      changed = true;
    } catch (e) {
      result.skipped.push({ ...spec, reason: `erro ao criar grupo: ${errMsg(e)}` });
    }
  }

  for (const move of moveCategories) {
    const ids = catIdByName.get(move.categoryName.trim().toLowerCase());
    const toGroupKey = move.toGroupName.trim().toLowerCase();
    if (!ids || ids.size !== 1) {
      result.skipped.push({ ...move, reason: ids ? 'categoria ambígua' : 'categoria inexistente' });
      continue;
    }
    // .has() (não .get()) — um grupo novo em dry-run tem id null de propósito,
    // que não pode ser confundido com "grupo inexistente".
    if (!groupIdByName.has(toGroupKey)) { result.skipped.push({ ...move, reason: 'grupo de destino inexistente' }); continue; }
    const toGroupId  = groupIdByName.get(toGroupKey);
    const categoryId = [...ids][0];
    if (_dryRun) { result.moved.push({ ...move, categoryId, toGroupId }); continue; }
    try {
      suppressConsole(_verbose);
      // O update-category interno do @actual-app/api chama category.name.trim()
      // incondicionalmente, mesmo em update parcial — Partial<APICategoryEntity>
      // no tipo é enganoso, name é obrigatório na prática ou a chamada quebra com
      // "Cannot read properties of undefined (reading 'trim')". Reenviamos o nome
      // atual (sem alterá-lo) só pra satisfazer essa exigência da lib.
      try { await ab.updateCategory(categoryId, { group_id: toGroupId, name: catNameById.get(categoryId) }); }
      finally { restoreConsole(); }
      result.moved.push({ ...move, categoryId, toGroupId });
      changed = true;
    } catch (e) {
      result.skipped.push({ ...move, reason: `erro ao mover: ${errMsg(e)}` });
    }
  }

  if (!_dryRun && changed && typeof ab.sync === 'function') {
    suppressConsole(_verbose);
    try { await ab.sync(); }
    finally { restoreConsole(); }
  }
  return result;
}

async function getOnBudgetAccountIds() {
  if (config.actualBudget.directDbPath) {
    const rows = withDb(db => db.prepare(
      'SELECT id FROM accounts WHERE tombstone = 0 AND offbudget = 0 AND closed = 0'
    ).all());
    return new Set(rows.map(r => r.id));
  }
  const ab = await loadActualAPI();
  const accounts = await ab.getAccounts();
  return new Set(accounts.filter(a => !a.offbudget && !a.closed).map(a => a.id));
}

async function discoverBudgetData() {
  if (config.actualBudget.directDbPath) {
    const accounts = withDb(db => db.prepare(
      'SELECT id, name, offbudget, closed FROM accounts WHERE tombstone = 0'
    ).all());
    const rows = withDb(db => db.prepare(`
      SELECT g.name as grp, c.name as cat
      FROM categories c
      JOIN category_groups g ON c.cat_group = g.id
      WHERE c.tombstone = 0 AND g.tombstone = 0
      ORDER BY g.sort_order, c.sort_order
    `).all());
    const groupsSet = new Set();
    const categories = [];
    for (const r of rows) {
      groupsSet.add(r.grp);
      categories.push({ group: r.grp, name: r.cat });
    }
    return { accounts, categories, groups: [...groupsSet] };
  }
  const ab = await loadActualAPI();
  const accounts = await ab.getAccounts();
  const catGroups = await ab.getCategoryGroups();
  const categories = [];
  const groups = [];
  for (const g of catGroups) {
    if (g.tombstone || g.hidden) continue;
    groups.push(g.name);
    for (const c of (g.categories || [])) {
      if (!c.tombstone && !c.hidden) categories.push({ group: g.name, name: c.name });
    }
  }
  return { accounts, categories, groups };
}

function filterOnBudgetAccounts(accounts, onBudgetIds) {
  return accounts.filter(a => onBudgetIds.has(a.id));
}

// Combina fetchBalances() + getOnBudgetAccountIds() no split usado tanto pelo
// orçamento diário do dashboard.
// Replica a composição já feita ad-hoc em orchestration/pipeline.js
// (doAccountSnapshot), mas como função reusável fora da orquestração.
async function fetchBalancesSplit() {
  const [balances, onBudgetIds] = await Promise.all([fetchBalances(), getOnBudgetAccountIds()]);
  const onBudget  = {};
  const offBudget = {};
  for (const [id, acct] of Object.entries(balances)) {
    (onBudgetIds.has(id) ? onBudget : offBudget)[id] = acct;
  }
  return { onBudget, offBudget };
}

async function fetchSchedules() {
  if (config.actualBudget.directDbPath) {
    return withDb(db => db.prepare(
      'SELECT id, name, _amount, completed, next_date, _date, _account, _payee, _actions FROM v_schedules WHERE tombstone = 0'
    ).all().map(r => {
      let parsedDate = { endMode: 'never' };
      if (r._date) {
        if (typeof r._date === 'string' && r._date.startsWith('{')) {
          try { parsedDate = JSON.parse(r._date); } catch { parsedDate = { _raw: r._date, endMode: 'never' }; }
        } else {
          parsedDate = { start: r._date, endMode: 'never' };
        }
      }
      return {
        id: r.id,
        name: r.name,
        amount: r._amount,
        completed: r.completed === 1,
        next_date: r.next_date ? dates.isoDate(dates.parseAbDate(r.next_date)) : null,
        date: parsedDate,
        account: r._account || null,
        payee: r._payee || null,
        categoryId: r._actions ? scheduleCategory(r._actions) : null,
      };
    }));
  }
  const ab = await loadActualAPI();
  return ab.getSchedules();
}

// Fachada para os limites de orçamento; a normalização fica em
// budget-semantics.js para que consumidores não conheçam o singleton do SDK.
async function fetchBudgetMonths() {
  const ab = await loadActualAPI();
  return ab.getBudgetMonths();
}

async function fetchTransactions(acctId, fromDate, toDate) {
  if (config.actualBudget.directDbPath) {
    const fromInt = _dateStrToInt(fromDate);
    const toInt   = _dateStrToInt(toDate);
    return withDb(db => db.prepare(`
      SELECT id, amount, date, notes, category, transfer_id, is_parent, is_child, parent_id, imported_payee, schedule,
             payee, raw_synced_data
      FROM v_transactions
      WHERE account = ? AND tombstone = 0 AND is_parent = 0 AND date >= ? AND date <= ?
    `).all(acctId, fromInt, toInt).map(r => ({
      id: r.id,
      amount: r.amount,
      date: dates.isoDate(dates.parseAbDate(r.date)),
      notes: r.notes || r.imported_payee || '',
      category: r.category || null,
      transfer_id: r.transfer_id || null,
      is_parent: false,
      is_child: r.is_child === 1,
      parent_id: r.parent_id || null,
      subtransactions: [],
      imported_payee: r.imported_payee || '',
      // FK do beneficiário (payees.id) — nome `payeeId` para não colidir com o
      // campo `payee` que o SDK ao vivo usa para o MESMO FK (TransactionEntity).
      payeeId: r.payee || null,
      schedule: r.schedule || null,
      // Payload bruto do bank sync. O ramo do SDK ao vivo (`getTransactions` →
      // `.select('*')`) já o devolve; sem esta coluna aqui, o gatilho de
      // autotransferência veria o campo em um modo e não no outro, e o
      // comportamento dependeria de `directDbPath` estar setado.
      raw_synced_data: r.raw_synced_data || null,
    })));
  }
  const ab = await loadActualAPI();
  return ab.getTransactions(acctId, fromDate, toDate);
}

module.exports = {
  configure,
  getVerbose,
  getDryRun,
  clearBudgetCache,
  forgetResolvedBudget,
  loadActualAPI,
  favorecidoPelasRegras,
  stabilizeActualAPI,
  loadActualAPIFromCache,
  shutdown,
  redownloadBudget,
  refreshBudget,
  fetchBalances,
  fetchSchedules,
  fetchTransactions,
  runBankSync,
  runPluggyBankSync,
  runNonPluggyBankSync,
  runBankSyncForAccountId,
  applyCategorizations,
  setTransactionCategories,
  setTransactionNotes,
  syncBudget,
  readCurrentTransactionNote,
  resolvePayee,
  setTransactionPayee,
  skipScheduleNextDate,
  previewSchedulePay,
  payScheduleOccurrence,
  linkSchedulePayment,
  setInstallmentField,
  setInstallmentNotes,
  batchUpdateTransactions,
  restructureCategories,
  getOnBudgetAccountIds,
  filterOnBudgetAccounts,
  fetchBalancesSplit,
  discoverBudgetData,
  fetchBudgetMonths,
  // Internals (exported for unit tests and the daemon unhandledRejection handler)
  _initAndDownload,
  _requestReinit,
  _withTimeout,
  _syncAccountWithRetry,
};
