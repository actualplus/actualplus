'use strict';
// @ts-check
// pluggy-extract.js — Extração de dados raw do Open Finance via API oficial da
// Pluggy (api.pluggy.ai, header X-API-KEY — autenticação própria via
// pluggy/api.js, independente de automação de portal). Arquiva JSONs em
// openfinance/<instituição>/<itemId8>/<YYYY-MM>/. Investimentos e identidade são consumidos
// por este sistema (o Actual Budget não os expõe); transações aqui são só
// registro — a leitura operacional vem sempre do Actual.
//
// runOpenFinanceExtract cobre os meses FECHADOS (ver lib/state.js
// openFinanceMonthsToExtract): arquival, idempotente (pula mês já extraído),
// com transactions/identity/investments/accounts completos.

const fs     = require('fs');
const path   = require('path');
const crypto = require('crypto');
const { log, warn } = require('../lib/utils.js');
const config = require('../config/config.js');
const { _ensureApiKey, _apiGet } = require('./api.js');

const OPENFINANCE_DIR = path.join(__dirname, '..', 'openfinance');
const OPEN_FINANCE_LABEL = 'Open Finance';

// ─── HELPERS INTERNOS ─────────────────────────────────────────────────────────

function _sanitizeName(name) {
  return (name || 'unknown')
    .replace(/[^a-zA-Z0-9À-ÿ ]/g, '')
    .replace(/\s+/g, '_')
    .slice(0, 60) || 'unknown';
}

// Sufixo legível por subtype — diferencia contas com o mesmo nome (ex: CEF tem
// CAIXA/CHECKING_ACCOUNT e CAIXA/SAVINGS_ACCOUNT com o mesmo `name`).
// Contas de crédito (CREDIT_CARD) já têm nomes únicos e descritivos, sem sufixo.
const _SUBTYPE_SUFFIX = {
  CHECKING_ACCOUNT: 'CC',
  SAVINGS_ACCOUNT:  'Poupanca',
};

function _acctLabel(acct) {
  const base   = acct.name || acct.type || acct.id;
  const suffix = _SUBTYPE_SUFFIX[acct.subtype] || '';
  // Espaço em vez de underscore: _sanitizeName converte espaços para _,
  // mas remove underscores — "CAIXA CC" → "CAIXA_CC", não "CAIXACC".
  return suffix ? `${base} ${suffix}` : base;
}

/**
 * Extrai o cursor `after` do campo `next` da v2.
 *
 * **`next` NÃO é uma URL** — é query string relativa, medida em produção:
 * `?accountId=…&after=MjAyNS0xMi0xMFQ…%3D%3D`. `new URL(next)` estoura com
 * `Invalid URL`. (O `_extract_after` do Securo usa `urlparse().query`, que em
 * Python aceita query solta; o equivalente óbvio em JS não aceita — é a forma
 * que se copia dali, nunca a linha.)
 *
 * Devolve `null` quando não há cursor extraível (ausente, vazio, malformado ou
 * não string). Quem pagina distingue: `next` vazio é o fim normal; `next` não
 * vazio com `null` aqui é busca incompleta e falha o mês.
 *
 * @param {unknown} next
 * @returns {string|null}
 */
function _extractAfter(next) {
  if (typeof next !== 'string' || next === '') return null;
  const q = next.slice(next.indexOf('?') + 1);
  return new URLSearchParams(q).get('after') || null;
}

const MAX_EMPTY_PAGES = 3;

/**
 * Busca todas as transações da conta no intervalo; lança se a busca terminou
 * incompleta (ver o laço).
 * @param {string} token @param {string} accountId @param {string} from @param {string} to
 */
async function _fetchAllTransactions(token, accountId, from, to) {
  // v2 com paginação por CURSOR. A v1 (`/transactions`, `page`/`pageSize`)
  // está deprecada e devolve 410 ENDPOINT_DEPRECATED — a virada é por CHAVE e
  // gradual, então ela ainda responde 200 aqui e morreria num dia arbitrário.
  //
  // Três diferenças medidas contra a API, e cada uma quebra a migração sozinha:
  //   • `pageSize` → 400 `property pageSize should not exist` (o tamanho é dela);
  //   • `from`/`to` → 400 `property from should not exist` (agora `dateFrom`/`dateTo`);
  //   • a resposta é `{results, next}` — **não existe `total`**, que era a
  //     condição de parada da v1. Mantê-la faria a busca sair depois da primeira
  //     página e truncar o arquivo sem erro nenhum.
  //
  // O filtro client-side abaixo continua como rede de segurança.
  let after = null;
  const all = [];
  const seenCursors = new Set();
  let emptyPages = 0;
  while (true) {
    const qs = new URLSearchParams({ accountId, dateFrom: from, dateTo: to });
    if (after) qs.set('after', after);
    const resp = await _apiGet(token, `/v2/transactions?${qs.toString()}`);
    const where = `conta ${accountId} ${from}..${to}`;
    // Busca incompleta nunca vira sucesso: lançar faz o mês falhar, ficar sem
    // `.complete` e ser refeito na próxima janela. Conta removida não gira para
    // sempre: as contas vêm do `/accounts` atual do item, e a janela é finita.
    if (!resp) throw new Error(`resposta nula de /v2/transactions (${where})`);
    if (!Array.isArray(resp.results)) {
      throw new Error(`resposta sem lista \`results\` em /v2/transactions (${where})`);
    }
    all.push(...resp.results);

    // Fim normal: `next` nulo, ausente ou vazio (inclui `{results: [], next: null}`,
    // o mês sem movimento, que responde 200).
    if (resp.next == null || resp.next === '') break;

    const next = _extractAfter(resp.next);
    if (!next) {
      throw new Error(`\`next\` sem cursor \`after\` em /v2/transactions (${where})`);
    }
    // Cursor repetido (mesmo em ciclo A→B→A) repetiria páginas indefinidamente.
    if (next === after || seenCursors.has(next)) {
      throw new Error(`cursor repetido em /v2/transactions (${where})`);
    }
    // Página vazia com cursor novo: tolera poucas, depois desiste.
    emptyPages = resp.results.length === 0 ? emptyPages + 1 : 0;
    if (emptyPages > MAX_EMPTY_PAGES) {
      throw new Error(`${emptyPages} páginas vazias seguidas em /v2/transactions (${where})`);
    }
    seenCursors.add(next);
    after = next;
  }
  // Filtro por data client-side: comparação lexicográfica em YYYY-MM-DD (ISO slice)
  return all.filter(t => {
    const d = (t.date || '').slice(0, 10);
    return d >= from && d <= to;
  });
}

/** @param {unknown[]} itemInputs @returns {PluggyItemDescriptor[]} */
function _normalizeItemInputs(itemInputs) {
  return (itemInputs || []).flatMap(item => {
    if (typeof item === 'string') {
      const id = item.trim();
      return id ? [{ id, institutionName: null }] : [];
    }
    if (!item || typeof item !== 'object') return [];
    const record =
      /** @type {{id?:unknown, institutionName?:unknown}} */ (item);
    const id = typeof record.id === 'string' ? record.id.trim() : '';
    if (!id) return [];
    const institutionName = typeof record.institutionName === 'string'
      ? record.institutionName.trim() || null
      : null;
    return [{ id, institutionName }];
  });
}

/**
 * Erro de API que indica queda, não pedido recusado: sem status (rede, timeout)
 * ou 5xx.
 * @param {any} e @returns {boolean}
 */
function _isTransientApiError(e) {
  return typeof e?.status !== 'number' || e.status >= 500;
}

/**
 * `GET /items/{id}` de cada item descoberto. Devolve os que a aplicação
 * enxerga, os que ela não enxerga (`invisible`: resposta definitiva, nada a
 * extrair) e as consultas que falharam, e se foi queda da API ou não.
 * 404 com o conector MeuPluggy é conexão sem a autorização da aplicação — a
 * saúde de consentimento mostra o mesmo na Configuração ("Sem acesso da
 * aplicação"), e o log diz o que fazer em vez de só "não encontrado".
 * @param {string} token @param {PluggyItemDescriptor[]} descriptors
 * @returns {Promise<{items:any[], invisible:string[],
 *   lookupFailures:Array<{id:string, institutionName:string|null, transient:boolean}>}>}
 */
async function _fetchVisibleItems(token, descriptors) {
  const items = [];
  const invisible = [];
  const lookupFailures = [];
  for (const descriptor of descriptors) {
    try {
      const apiItem = await _apiGet(token, `/items/${descriptor.id}`);
      if (apiItem) {
        items.push({ ...apiItem, id: descriptor.id, institutionName: descriptor.institutionName });
      } else {
        invisible.push(descriptor.id);
        log(`  ℹ️  ${descriptor.institutionName || descriptor.id}: a aplicação da Pluggy não enxerga este item `
          + `(${descriptor.id}) — autorize pelo conector MeuPluggy no app Demo de dashboard.pluggy.ai.`);
      }
    } catch (e) {
      warn(`  ✗ Pluggy /items/${descriptor.id} falhou: ${e.message}`);
      lookupFailures.push({
        id: descriptor.id,
        institutionName: descriptor.institutionName,
        transient: _isTransientApiError(e),
      });
    }
  }
  return { items, invisible, lookupFailures };
}

/** @param {unknown} name @returns {string|null} */
function _usableInstitutionName(name) {
  const value = typeof name === 'string' ? name.trim() : '';
  if (!value || value.toLowerCase().replace(/\s+/g, '') === 'meupluggy') return null;
  return value;
}

/** Escolhe somente uma conta não crédito como fallback de bootstrap. */
function _pickBankLabelAccount(accts) {
  return accts.find(acct =>
    acct.type !== 'CREDIT' &&
    acct.subtype !== 'CREDIT_CARD' &&
    _usableInstitutionName(acct.name));
}

/** Nome do banco para o aviso: instituição do catálogo, senão o conector. @param {any} item */
function bankLabel(item) {
  return _usableInstitutionName(item.institutionName)
    || _usableInstitutionName(item.connector?.name)
    || item.id.slice(0, 8);
}

/** @param {any} item @returns {boolean} */
function _isMeuPluggyItem(item) {
  if (item.connector?.id === 200) return true;
  const connector = typeof item.connector?.name === 'string' ? item.connector.name.trim() : '';
  return connector.toLowerCase().replace(/\s+/g, '') === 'meupluggy';
}

/** Resolve instituição, conexão e contas de um item. */
async function _resolveBankInfo(token, item, baseDir) {
  const accountsResp = await _apiGet(token, `/accounts?itemId=${item.id}`);
  const accts = Array.isArray(accountsResp) ? accountsResp : (accountsResp?.results ?? []);
  const investmentsOnly = accountsResp != null && accts.length === 0;
  const existingDir = baseDir ? _findExistingConnectionDir(baseDir, item) : null;
  if (existingDir) {
    const slash = existingDir.lastIndexOf('/');
    const institutionDir = existingDir.slice(0, slash);
    return {
      institutionName: institutionDir,
      institutionDir,
      connectionKey: existingDir.slice(slash + 1),
      accts,
      accountsResp,
      investmentsOnly,
    };
  }
  const institutionName = (investmentsOnly && _isMeuPluggyItem(item) ? 'MeuPluggy' : null)
    || _usableInstitutionName(item.institutionName)
    || _usableInstitutionName(_pickBankLabelAccount(accts)?.name)
    || (investmentsOnly ? _investmentsOnlyInstitutionName(item) : null);
  if (!institutionName) {
    throw new Error(`instituição indisponível para item ${item.id}`);
  }
  const institutionDir = _sanitizeName(institutionName);
  const connectionKey = item.id.slice(0, 8);
  return {
    institutionName,
    institutionDir,
    connectionKey,
    accts,
    accountsResp,
    investmentsOnly,
  };
}

/**
 * Nome de pasta estável para item sem contas: conector (não apelido) ou rótulo
 * fixo. Nunca derivar de issuer/posição — o diretório não pode mudar de uma
 * rodada para outra.
 * @param {any} item @returns {string}
 */
function _investmentsOnlyInstitutionName(item) {
  const connector = typeof item.connector?.name === 'string' ? item.connector.name.trim() : '';
  return connector || 'Investimentos';
}

/** Linha única por item: informativa quando só há investimentos, senão a seta de sempre. */
function _logItemExtraction(item, bankPath, investmentsOnly) {
  const label = item.connector?.name || item.id;
  log(investmentsOnly
    ? `  ℹ️  ${label} — item só de investimentos (${bankPath})`
    : `  → ${label} (${bankPath})`);
}

const _warnedAmbiguousConnectionDirs = new Set();

/**
 * Pasta `<qualquer>/<itemId8>` já existente em `baseDir`, quando há exatamente
 * uma. Com mais de uma, mantém a derivação pelo nome e avisa uma única vez.
 * @param {string} baseDir @param {any} item @returns {string|null}
 */
function _findExistingConnectionDir(baseDir, item) {
  const connectionKey = item.id.slice(0, 8);
  let institutions = null;
  try { institutions = fs.readdirSync(baseDir, { withFileTypes: true }); }
  catch { /* base ainda não existe: sem pasta existente */ }
  if (!institutions) return null;
  const matches = institutions
    .filter(entry => entry.isDirectory()
      && fs.existsSync(path.join(baseDir, entry.name, connectionKey)))
    .map(entry => `${entry.name}/${connectionKey}`);
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) {
    const warnKey = `${baseDir}\0${connectionKey}`;
    if (!_warnedAmbiguousConnectionDirs.has(warnKey)) {
      _warnedAmbiguousConnectionDirs.add(warnKey);
      warn(`  ⚠️  item ${connectionKey}: ${matches.length} pastas existentes (${matches.join(', ')}) — mantendo a pasta derivada pelo nome.`);
    }
  }
  return null;
}

/**
 * Diretório `<instituição>/<itemId8>` de um item cujo `/accounts` falhou:
 * primeiro a pasta `<qualquer>/<itemId8>` já existente em disco (a mesma do
 * caminho de sucesso, inclusive `MeuPluggy/<itemId8>`); só sem pasta existente,
 * pelo nome que o item já traz (catálogo ou conector). Sem como identificar,
 * `null`.
 * @param {string} baseDir @param {any} item @returns {string|null}
 */
function _locateConnectionDir(baseDir, item) {
  const existingDir = _findExistingConnectionDir(baseDir, item);
  if (existingDir) return existingDir;
  const connectionKey = item.id.slice(0, 8);
  const name = _usableInstitutionName(item.institutionName)
    || _usableInstitutionName(item.connector?.name);
  return name ? `${_sanitizeName(name)}/${connectionKey}` : null;
}

/**
 * Meses que `/accounts` fora do ar deixa de fato pendentes: os sem `.complete`.
 * Sem como achar a pasta da conexão, todos seguem como falha.
 * @param {string} baseDir @param {any} item @param {string[]} months
 * @param {boolean} force @returns {{pending:string[], completeDir:string|null}}
 */
function _monthsPendingWithoutAccounts(baseDir, item, months, force) {
  const connectionDir = _locateConnectionDir(baseDir, item);
  if (!connectionDir || force) return { pending: months, completeDir: connectionDir };
  const pending = months.filter(month =>
    !fs.existsSync(path.join(baseDir, connectionDir, month, '.complete')));
  return { pending, completeDir: connectionDir };
}

/**
 * Consulta `/items/{id}` fora do ar (5xx, timeout, rede): sem o item não há
 * `/accounts`, então só o mês sem `.complete` é falha — com o banco do item
 * persistido, ou "Open Finance" sem nome. Mês completo não abre queda nova,
 * mas a conexão segue sem conferência (fora de `checked`). Recusa que não é
 * queda (4xx) também não conferiu, mas não vira falha de mês.
 * @param {{baseDir:string, lookupFailures:Array<{id:string, institutionName:string|null,
 *   transient:boolean}>, targetMonths:string[], force:boolean, skipped:string[],
 *   failed:string[], failures:Array<{key:string, bank:string, month:string}>}} args
 */
function _recordLookupFailures({
  baseDir, lookupFailures, targetMonths, force, skipped, failed, failures,
}) {
  for (const lookup of lookupFailures) {
    if (!lookup.transient) continue;
    const stub = { id: lookup.id, institutionName: lookup.institutionName };
    const { pending, completeDir } = _monthsPendingWithoutAccounts(baseDir, stub, targetMonths, force);
    const bank = _usableInstitutionName(lookup.institutionName) || OPEN_FINANCE_LABEL;
    for (const month of targetMonths) {
      if (pending.includes(month)) {
        failed.push(`${completeDir ?? lookup.id}/${month}`);
        failures.push({ key: lookup.id, bank, month });
      } else {
        skipped.push(`${completeDir}/${month}`);
      }
    }
  }
}

/**
 * `/accounts` fora do ar: só o mês sem `.complete` é falha; o completo é pulado.
 * @param {{baseDir:string, item:any, targetMonths:string[], force:boolean, skipped:string[],
 *   failed:string[], failures:Array<{key:string, bank:string, month:string}>}} args
 */
function _recordAccountsFailure({ baseDir, item, targetMonths, force, skipped, failed, failures }) {
  const { pending, completeDir } = _monthsPendingWithoutAccounts(baseDir, item, targetMonths, force);
  for (const month of targetMonths) {
    if (pending.includes(month)) {
      failed.push(`${completeDir ?? item.id}/${month}`);
      failures.push({ key: item.id, bank: bankLabel(item), month });
    } else {
      skipped.push(`${completeDir}/${month}`);
    }
  }
}

function _writeAtomic(filePath, content) {
  const tmp = filePath + '.tmp';
  fs.writeFileSync(tmp, content, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, filePath);
  try { fs.chmodSync(filePath, 0o600); }
  catch (e) { warn(`  ⚠️  Falha ao chmod ${filePath}: ${e.message}`); }
}

function _saveJson(filePath, data) {
  const content = JSON.stringify(data, null, 2);
  _writeAtomic(filePath, content);
  const hash = crypto.createHash('sha256').update(content).digest('hex');
  _writeAtomic(filePath + '.sha256', `${hash}  ${path.basename(filePath)}\n`);
}

/**
 * Grava só se o arquivo ainda não existe, devolvendo se gravou.
 *
 * `/accounts` e `/investments` da Pluggy respondem sempre o estado ATUAL — não
 * existe consulta histórica. A resposta de hoje, portanto, NÃO é o snapshot de
 * um mês passado: gravá-la na pasta daquele mês apaga para sempre a fotografia
 * capturada enquanto ele era o mês corrente. Por isso essas fotografias são
 * write-once por pasta, inclusive sob `--force` — cujo propósito é re-buscar o
 * que falhou (transações), não reescrever história.
 *
 * @param {string} filePath @param {any} data @returns {boolean}
 */
function _saveSnapshotOnce(filePath, data) {
  if (fs.existsSync(filePath)) return false;
  _saveJson(filePath, data);
  return true;
}

// ─── API PÚBLICA ──────────────────────────────────────────────────────────────

/**
 * Extrai dados do Open Finance via Pluggy API e salva em
 * openfinance/<instituição>/<itemId8>/<YYYY-MM>/.
 * Autentica sozinho via config.pluggy.clientId/clientSecret, sem depender de
 * coleta forçada ou automação de portal.
 *
 * `transactionsOnly` é o modo do backfill histórico, e existe por uma razão de
 * integridade: `/accounts` e `/investments` respondem SEMPRE o estado atual, e
 * `identity` idem. Numa pasta de 2025 recém-criada não há snapshot anterior para
 * `_saveSnapshotOnce` proteger, então ele gravaria a foto de HOJE carimbada como
 * a daquele mês — falsificação, não arquivo. Mês histórico recebe transação e
 * nada mais.
 *
 * @param {Array<string|PluggyItemDescriptor>} itemInputs Itens ativos ou IDs de bootstrap.
 * @param {string[]} targetMonths  Array de YYYY-MM a extrair (meses completos)
 * @param {{ force?: boolean, dryRun?: boolean, baseDir?:string, transactionsOnly?: boolean }} opts
 * @returns {Promise<{ok: boolean, extracted: string[], skipped: string[], failed: string[],
 *   failures?: Array<{key:string, bank:string, month:string}>, checked?: string[],
 *   known?: string[], error?: string, apiOutage?: boolean}>}
 */
async function runOpenFinanceExtract(itemInputs, targetMonths, opts = {}) {
  const {
    force = false, dryRun = false, baseDir = OPENFINANCE_DIR, transactionsOnly = false,
  } = opts;

  if (!config.pluggy.clientId || !config.pluggy.clientSecret) {
    warn('⚠️  Open Finance Extract: PLUGGY_CLIENT_ID/PLUGGY_CLIENT_SECRET ausentes — pulando.');
    return { ok: false, extracted: [], skipped: [], failed: [], error: 'credenciais ausentes' };
  }

  if (!targetMonths || targetMonths.length === 0) {
    log('  ℹ️  Open Finance: nenhum mês a extrair.');
    return { ok: true, extracted: [], skipped: [], failed: [] };
  }

  log(`\n📂 Open Finance Extract: ${targetMonths.join(', ')}`);

  if (!dryRun) {
    fs.mkdirSync(baseDir, { recursive: true });
    const gitattrs = path.join(baseDir, '.gitattributes');
    if (!fs.existsSync(gitattrs)) {
      fs.writeFileSync(gitattrs, '*.json binary\n');
    }
  }

  const descriptors = _normalizeItemInputs(itemInputs);
  // A API oficial não tem "listar todos os itens" (GET /items → 401) — busca
  // cada item resolvido individualmente.
  if (descriptors.length === 0) {
    log('  ℹ️  Nenhum item Pluggy descoberto ainda — nada para extrair.');
    return { ok: true, extracted: [], skipped: [], failed: [] };
  }

  let token;
  try {
    token = await _ensureApiKey();
  } catch (e) {
    warn(`  ✗ Pluggy /auth falhou: ${e.message}`);
    return {
      ok: false, extracted: [], skipped: [], failed: [], error: e.message,
      apiOutage: e.apiOutage === true,
    };
  }

  const { items, invisible, lookupFailures } = await _fetchVisibleItems(token, descriptors);
  const known = descriptors.map(descriptor => descriptor.id);
  /** Conexões consultadas com sucesso e sem falha de mês: as únicas que recuperam. */
  const checked = [...invisible];

  if (items.length === 0 && lookupFailures.length === 0) {
    log('  ℹ️  Open Finance: nenhum item Pluggy encontrado.');
    return { ok: true, extracted: [], skipped: [], failed: [], failures: [], checked, known };
  }

  log(`  → ${items.length} item(s) encontrado(s).`);

  const extracted = [];
  const skipped   = [];
  const failed    = [];
  /** @type {Array<{key:string, bank:string, month:string}>} */
  const failures  = [];

  _recordLookupFailures({ baseDir, lookupFailures, targetMonths, force: force || dryRun,
    skipped, failed, failures });

  for (const item of items) {
    const failuresBefore = failures.length;
    let institutionDir, connectionKey, accts, accountsResp, investmentsOnly;
    try {
      ({ institutionDir, connectionKey, accts, accountsResp, investmentsOnly } =
        await _resolveBankInfo(token, item, baseDir));
    } catch (e) {
      warn(`  ✗ ${item.connector?.name || item.id} — accounts: ${e.message}`);
      _recordAccountsFailure({ baseDir, item, targetMonths, force: force || dryRun,
        skipped, failed, failures });
      continue;
    }
    const bankPath = `${institutionDir}/${connectionKey}`;
    _logItemExtraction(item, bankPath, investmentsOnly);

    for (const month of targetMonths) {
      const monthDir = path.join(baseDir, institutionDir, connectionKey, month);

      // Idempotência: pular só se o mês terminou COMPLETO (marker `.complete`,
      // exceto --force). Pasta sem marker é mês parcialmente falhado — re-tenta
      // dentro da janela de 90d (snapshots write-once preservados, transações
      // re-buscadas). Pastas antigas (sem marker) re-extraiem uma vez.
      if (!force && !dryRun && fs.existsSync(path.join(monthDir, '.complete'))) {
        log(`    ℹ️  ${bankPath}/${month} — já existe, pulando.`);
        skipped.push(`${bankPath}/${month}`);
        continue;
      }

      if (dryRun) {
        log(`    [dry-run] extrairia ${bankPath}/${month}`);
        extracted.push(`${bankPath}/${month}`);
        continue;
      }

      const [y, m] = month.split('-').map(Number);
      const from   = `${month}-01`;
      const lastDay = new Date(y, m, 0).getDate();
      const to     = `${month}-${String(lastDay).padStart(2, '0')}`;

      let monthFailed = false;

      // As transações são buscadas ANTES de a pasta existir. No backfill isso é
      // o que decide se o mês vira pasta: varrendo 24 meses para trás, todo mês
      // anterior à conexão devolve zero em TODAS as contas, e criar a pasta
      // assim mesmo encheria o arquivo de dezenas de diretórios com `[]` dentro.
      // Buscando primeiro, "pasta ausente" continua querendo dizer uma coisa só.
      //
      // Duas contas do mesmo item podem ter nome E subtype iguais — sem o
      // sufixo, a segunda sobrescreveria o arquivo da primeira em silêncio.
      const usedLabels = new Set();
      const arquivos = [];
      for (const acct of accts) {
        let acctName = _sanitizeName(_acctLabel(acct));
        if (usedLabels.has(acctName)) {
          warn(`    ⚠️  colisão de rótulo "${acctName}" — sufixando com o ID da conta`);
          acctName += '_' + String(acct.id).slice(-8);
        }
        usedLabels.add(acctName);
        const fname = `transactions_${acctName}.json`;
        try {
          arquivos.push({ fname, txns: await _fetchAllTransactions(token, acct.id, from, to) });
        } catch (e) {
          warn(`    ✗ ${fname}: ${e.message}`);
          monthFailed = true;
        }
      }

      // Só no backfill: mês sem movimento nenhum não vira pasta. No tick normal
      // a pasta é criada de qualquer jeito — lá o mês é recente e um `[]` é o
      // registro de que se olhou e não havia nada.
      const totalTxns = arquivos.reduce((soma, a) => soma + a.txns.length, 0);
      if (transactionsOnly && !monthFailed && totalTxns === 0) {
        log(`    ℹ️  ${bankPath}/${month} — sem movimento, pasta não criada.`);
        skipped.push(`${bankPath}/${month}`);
        continue;
      }

      fs.mkdirSync(monthDir, { recursive: true, mode: 0o700 });

      if (!transactionsOnly) {
        log(_saveSnapshotOnce(path.join(monthDir, 'accounts.json'), accountsResp ?? null)
          ? `    ✓ accounts.json`
          : `    ↩ accounts.json preservado (snapshot do mês já capturado)`);
      }

      for (const { fname, txns } of arquivos) {
        _saveJson(path.join(monthDir, fname), txns);
        log(`    ✓ ${fname} (${txns.length} transações)`);
      }

      // identity.json — 404 é aceitável (nem todo item tem identity; _apiGet
      // retorna null e o catch só vê erro não-404, que falha o mês)
      if (!transactionsOnly) {
        try {
          const identity = await _apiGet(token, `/identity?itemId=${item.id}`);
          _saveJson(path.join(monthDir, 'identity.json'), identity ?? null);
          log(`    ✓ identity.json`);
        } catch (e) {
          warn(`    ✗ identity: ${e.message}`);
          monthFailed = true;
        }

        // investments.json — 404 é aceitável (write-once: o snapshot do mês não
        // pode ser reescrito com o estado atual da API)
        try {
          const investments = await _apiGet(token, `/investments?itemId=${item.id}`);
          log(_saveSnapshotOnce(path.join(monthDir, 'investments.json'), investments ?? null)
            ? `    ✓ investments.json`
            : `    ↩ investments.json preservado (snapshot do mês já capturado)`);
        } catch (e) {
          warn(`    ✗ investments: ${e.message}`);
          monthFailed = true;
        }
      }
      if (monthFailed) {
        failed.push(`${bankPath}/${month}`);
        failures.push({ key: item.id, bank: bankLabel(item), month });
      } else {
        // Marker de mês completo — a base para a re-tentativa de meses
        // parcialmente falhados (sem marker) na janela seguinte. O modo vai
        // escrito dentro: uma pasta de backfill tem `.complete` sem accounts /
        // identity / investments, e sem esta linha o marcador afirmaria que ela
        // é um mês inteiro capturado.
        fs.writeFileSync(path.join(monthDir, '.complete'),
          new Date().toISOString() + (transactionsOnly ? '\nmode=transactions-only\n' : '\n'),
          { mode: 0o600 });
        extracted.push(`${bankPath}/${month}`);
      }
    }
    if (failures.length === failuresBefore) checked.push(item.id);
  }

  if (extracted.length > 0) log(`  ✓ ${extracted.length} extraído(s): ${extracted.join(', ')}`);
  if (skipped.length  > 0) log(`  ℹ️  ${skipped.length} pulado(s) (já existiam)`);
  if (failed.length   > 0) warn(`  ✗ ${failed.length} com falha parcial: ${failed.join(', ')}`);

  return { ok: failed.length === 0, extracted, skipped, failed, failures, checked, known };
}

module.exports = {
  runOpenFinanceExtract,
  _extractAfter,
  _fetchAllTransactions,
};
