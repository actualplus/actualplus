'use strict';
// @ts-check
const { inspectLocalImports } = require('../actual/import-reconciliation.js');
const { buildRepairIncident } = require('../actual/import-reconciliation.js');
const { listAccountTransactions } = require('../pluggy/transactions.js');
const { fetchPluggyAccounts } = require('../pluggy/balances.js');
const { findBudgetDbPath, withDb } = require('../actual/db.js');
const { backupBudgetDb, verifyBudgetBackup } = require('../scripts/one-off-safety.js');
const recovery = require('../actual/import-recovery.js');
const { invalidateSnapshotCache } = require('./import-rules-snapshot-cache.js');
function failure(message, code) { const error = /** @type {Error & {code?:string}} */ (new Error(message)); error.code = code; return error; }

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
function id(value) { if (typeof value !== 'string' || !ID_RE.test(value)) throw failure('id inválido', 'INVALID_INPUT'); return value; }
function errorJson(helpers, res, status, error) { helpers.json(res, status, { ok: false, error }); }
async function body(helpers, req) { const value = await helpers.readJson(req); if (!value || Array.isArray(value) || typeof value !== 'object') throw failure('JSON inválido', 'INVALID_INPUT'); return value; }

function defaultHelpers() {
  const dateNumber = value => Number(String(value || '').replace(/-/g, '').slice(0, 8));
  function failVerify(message) { return new Error(message); }
  // Confere o que o reparo prometeu: a identidade saiu do filho do split e
  // passou para UMA transação avulsa, com a data e o valor do extrato. Vale
  // antes do sync (mutação local) e depois dele (mesma conferência).
  function verifyIncident(incident, phase) {
    const result = inspectLocalImports();
    if (!result || !['ok', 'divergent'].includes(result.status)) {
      throw failVerify(`inspeção local indisponível ${phase}`);
    }
    if (result.anomalies.some(item => item.transactionId === incident.child.id)) {
      throw failVerify(`anomalia permaneceu ${phase}`);
    }
    const standalone = incident.standalone || {};
    const accountId = incident.child.accountId;
    if (!accountId || !standalone.imported_id) throw failVerify(`transação avulsa sem expectativa ${phase}`);
    const rows = withDb(db => db.prepare('SELECT id, date, amount, parent_id FROM transactions WHERE acct=? AND financial_id=? AND tombstone=0')
      .all(accountId, standalone.imported_id));
    if (rows.length !== 1) throw failVerify(`transação avulsa ausente ou duplicada ${phase}`);
    const row = rows[0];
    if (String(row.id) === String(incident.child.id) || row.parent_id) {
      throw failVerify(`identidade ainda pertence ao filho do split ${phase}`);
    }
    if (Number(row.date) !== dateNumber(standalone.date)) throw failVerify(`data da transação avulsa divergente ${phase}`);
    if (Number(row.amount) !== Number(standalone.amount)) throw failVerify(`valor da transação avulsa divergente ${phase}`);
  }
  async function loadIncident(incidentId) {
    const local = inspectLocalImports();
    const anomaly = local.anomalies.find(item => `${item.accountId}:${item.transactionId}` === incidentId);
    if (!anomaly) return null;
    const record = withDb(db => db.prepare('SELECT account_id AS pluggyId FROM accounts WHERE id=? AND tombstone=0').get(anomaly.accountId));
    if (!record?.pluggyId) return null;
    // O tipo da CONTA vem da Pluggy, não do padrão `BANK`: cartão tem sinal
    // invertido e `amountMatches` recusaria um reparo com o valor correto.
    const { accounts } = await fetchPluggyAccounts([record.pluggyId]);
    const accountType = accounts.get(record.pluggyId)?.type || null;
    const { transactions } = await listAccountTransactions(record.pluggyId, { ids: [anomaly.externalId] });
    const external = transactions.find(item => String(item.id) === String(anomaly.externalId));
    const incident = withDb(db => buildRepairIncident({ db, anomaly, external, accountType }));
    if (incident) incident.fingerprint = local.fingerprint;
    return incident;
  }
  async function applyRepair(options) {
    const sdk = require('../actual/sdk.js');
    const dbPath = findBudgetDbPath();
    const api = await sdk.loadActualAPI();
    return recovery.applyRepair({
      ...options,
      // A recuperação revalida o incidente pelo fingerprint antes de escrever;
      // sem este carregador toda confirmação morria em TypeError.
      loadIncident,
      createBackup: async incident => backupBudgetDb(dbPath, `import-integrity-${incident.id.replace(/[^A-Za-z0-9._-]/g, '_')}`),
      verifyBackup: async backupPath => verifyBudgetBackup(dbPath, backupPath),
      // O SDK valida `date` como string AAAA-MM-DD; inteiro falha na criação.
      addStandalone: async standalone => api.addTransactions(options.incidentId.split(':')[0], [{ ...standalone, date: standalone.date == null ? standalone.date : String(standalone.date).slice(0, 10), cleared: true }]),
      clearChildIdentity: async (child, parent) => {
        const allChildren = (await Promise.resolve(withDb(db => db.prepare('SELECT * FROM transactions WHERE parent_id=? AND tombstone=0 ORDER BY id').all(parent.id))))
          // No schema do Actual o favorecido do filho mora em `description` (FK
          // para payees) e a ordem dos irmãos em `sort_order`. Sem os dois, o
          // update apagava favorecidos e reordenava o split.
          .map(item => ({
            id: item.id, amount: item.amount, category: item.category, notes: item.notes,
            payee: item.description ?? null, sort_order: item.sort_order,
            imported_id: item.id === child.id ? null : item.imported_id,
            raw_synced_data: item.id === child.id ? null : item.raw_synced_data,
          }));
        await api.updateTransaction(parent.id, { subtransactions: allChildren });
      },
      verifyLocal: async incident => verifyIncident(incident, 'após a mutação'),
      sync: async () => api.sync(),
      verifyFinal: async incident => verifyIncident(incident, 'após a sincronização'),
      restoreBackup: async backupPath => { await sdk.shutdown(); require('node:fs').copyFileSync(backupPath, dbPath); await sdk.loadActualAPIFromCache(); },
      getExistingResult: async () => null,
    });
  }
  return {
    inspect: () => inspectLocalImports(),
    loadIncident,
    applyRepair,
  };
}

/** @param {any} req @param {any} res @param {URL} url @param {any} injected */
async function handleImportIntegrityRequest(req, res, url, injected = null) {
  if (!(url.pathname === '/api/import-integrity' || url.pathname.startsWith('/api/import-integrity/'))) return false;
  const helpers = { ...defaultHelpers(), ...injected };
  if (!helpers.authed(req, res)) { errorJson(helpers, res, 401, 'unauthorized'); return true; }
  try {
    if (req.method === 'GET' && url.pathname === '/api/import-integrity/status') {
      const result = await helpers.inspect();
      helpers.json(res, 200, { ok: true, ...result }); return true;
    }
    const match = /^\/api\/import-integrity\/incidents\/([^/]+)$/.exec(url.pathname);
    if (req.method === 'GET' && match) {
      const incidentId = id(decodeURIComponent(match[1]));
      const incident = await helpers.loadIncident(incidentId);
      if (!incident) { errorJson(helpers, res, 404, 'not_found'); return true; }
      const fingerprint = url.searchParams.get('expectedFingerprint') || incident.fingerprint;
      // A leitura já foi feita acima; revalidar aqui repetiria a inspeção local
      // e a consulta à Pluggy. O POST continua revalidando de forma independente.
      helpers.json(res, 200, await recovery.previewRepair({ incidentId, expectedFingerprint: fingerprint, loadIncident: async () => incident })); return true;
    }
    const repair = /^\/api\/import-integrity\/incidents\/([^/]+)\/repair$/.exec(url.pathname);
    if (req.method === 'POST' && repair) {
      const input = await body(helpers, req);
      if (Object.keys(input).some(key => !['expectedFingerprint', 'confirm'].includes(key))) throw failure('body inválido', 'INVALID_INPUT');
      const incidentId = id(decodeURIComponent(repair[1]));
      if (typeof helpers.withWriteGate !== 'function') { errorJson(helpers, res, 503, 'repair_unavailable'); return true; }
      await helpers.withWriteGate(res, async () => {
        if (typeof helpers.applyRepair !== 'function') { errorJson(helpers, res, 503, 'repair_unavailable'); return; }
        let result;
        try {
          result = await helpers.applyRepair({ ...input, incidentId });
        } finally {
          invalidateSnapshotCache();
        }
        // O caminho do backup e a mensagem da exceção ficam no servidor; a
        // tela só precisa do desfecho para escolher entre sucesso e falha.
        const completed = result?.status === 'completed';
        helpers.json(res, 200, completed
          ? { ok: true, status: 'completed' }
          : { ok: false, status: 'failed', code: 'repair_failed' });
      });
      return true;
    }
    errorJson(helpers, res, 404, 'not_found'); return true;
  } catch (error) {
    const status = error?.code === 'INVALID_INPUT' ? 400 : error?.code === 'STALE_INCIDENT' ? 409 : 500;
    errorJson(helpers, res, status, error?.code || 'internal_error'); return true;
  }
}
module.exports = { handleImportIntegrityRequest };
