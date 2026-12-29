'use strict';
// @ts-check
const crypto = require('crypto');
const { withDb } = require('./db.js');
const config = require('../config/config.js');
const { fmtSigned, fmtDayMonth } = require('../lib/format-shared.js');
const { redigirSegredos } = require('../lib/segredos.js');
const { parsePayload, normalizeTransactionPayload, isInvoiceOpeningPayload } = require('../pluggy/payload.js');
const { listAccountTransactions } = require('../pluggy/transactions.js');
const { criarAuditoriaDaColeta, desfechoDaColeta } = require('./execucoes-coleta.js');
const reconciliationStore = require('./import-reconciliation-store.js');
const dates = require('../lib/dates.js');

const DATE = value => value == null ? null : String(value).replace(/-/g, '').slice(0, 8);
function fingerprint(anomalies) {
  if (!anomalies.length) return null;
  // `externalId` é obrigatório aqui: a anomalia `missing` não tem linha local,
  // então `transactionId`, `localDate` e `localAmount` são todos null e ela
  // ficaria identificada só pela conta e pela data externa. Duas ausências
  // diferentes no mesmo dia colidiriam, e a regra "mesma divergência em dois
  // dias" passaria a comparar transações distintas — escalando o que não
  // persistiu, ou calando o incidente novo que reusa o fingerprint escalado.
  const stable = anomalies.map(a => ({ accountId: a.accountId, transactionId: a.transactionId, externalId: a.externalId, type: a.type, localDate: a.localDate, externalDate: a.externalDate, localAmount: a.localAmount }))
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  return crypto.createHash('sha256').update(JSON.stringify(stable)).digest('hex');
}
/** Dias de histórico inspecionados. A fusão nasce dentro da janela de ±7 dias do
 * fuzzy match, então 120 cobre com folga sem varrer o razão inteiro. */
const WINDOW_DAYS = 120;

/** Tolerância de data, em dias. Cobre a transição pending→posted, que move a data
 * legitimamente por um ou dois dias sem que nada tenha se fundido. */
const DATE_TOLERANCE_DAYS = 3;

/**
 * Perímetro da inspeção — o MESMO recorte do `balanceCheck`, e pelos mesmos
 * motivos: só conta viva, aberta e sincronizada pela Pluggy. SimpleFIN não passa
 * por essa API e o payload dela tem outro formato; conta fechada não recebe
 * importação nova. Sem esse recorte a v2.166.1 varria 2.276 linhas de todo o
 * histórico, incluindo Inter, Nubank e Bradesco (fechadas) e as contas USD.
 */
function localRows(db, sinceInt) {
  return db.prepare(`SELECT t.id, t.acct AS accountId, t.amount, t.date, t.financial_id, t.raw_synced_data,
      t.notes, t.imported_description, t.isParent, t.parent_id AS parentId, a.name AS accountName
    FROM transactions t JOIN accounts a ON a.id = t.acct
    WHERE t.tombstone = 0 AND (t.financial_id IS NOT NULL OR t.raw_synced_data IS NOT NULL)
      AND a.tombstone = 0 AND a.closed = 0
      AND a.account_sync_source = 'pluggyai'
      AND t.date >= ?
    ORDER BY t.acct, t.id`).all(sinceInt);
}

/** Contas de cartão, por ID — `contas[].papel`, nunca pelo nome. */
function configuredCardIds() {
  return (config.actualBudget.contas || []).filter(c => c.papel === 'cartao').map(c => c.id);
}

/**
 * Linhas de cartão para os artefatos de fatura: mesmo perímetro de `localRows`,
 * mas com as linhas manuais (sem `financial_id`), que são as que anulam um
 * artefato à mão, e com `transferred_id`, que marca o pagamento real.
 */
function cardRows(db, sinceInt, cardIds) {
  const marks = cardIds.map(() => '?').join(',');
  return db.prepare(`SELECT t.id, t.acct AS accountId, t.amount, t.date, t.financial_id,
      t.transferred_id, t.imported_description, t.raw_synced_data, a.name AS accountName
    FROM transactions t JOIN accounts a ON a.id = t.acct
    WHERE t.tombstone = 0 AND (t.isParent IS NULL OR t.isParent = 0)
      AND a.tombstone = 0 AND a.closed = 0
      AND a.account_sync_source = 'pluggyai'
      AND t.date >= ? AND t.acct IN (${marks})
    ORDER BY t.acct, t.date, t.id`).all(sinceInt, ...cardIds);
}

/**
 * Contas que ainda REIMPORTAM transação apagada — preferência sincronizada
 * `sync-reimport-deleted-<conta>` do Actual, `true` quando ausente (o mesmo
 * padrão do SDK). Com ela ligada, apagar o artefato não adianta: o bank sync
 * volta 89 dias, não acha o `imported_id` entre as vivas e recria a linha.
 * @returns {Set<string>}
 */
function reimportsDeleted(db, cardIds) {
  const read = db.prepare('SELECT value FROM preferences WHERE id = ?');
  return new Set(cardIds.filter(id => String(read.get(`sync-reimport-deleted-${id}`)?.value ?? 'true') === 'true'));
}

/** Nome de cada artefato em toda superfície — alerta, Contas e Automação leem o
 * `label` que o achado carrega, nunca uma tabela própria. */
const CARD_ARTIFACT_TEXT = {
  'invoice-carryover': 'abertura de fatura que repete a anterior',
  'payment-copy': 'cópia do pagamento da fatura',
};

/**
 * Artefatos de fatura no razão do cartão:
 *
 * - `invoice-carryover` — a linha com que a Pluggy abre a fatura repetindo o
 *   total da anterior (`isInvoiceOpeningPayload`).
 * - `payment-copy` — o pagamento da fatura chega em 2–3 créditos com
 *   `financial_id` distintos e descrições diferentes; só um é vinculado à conta
 *   que pagou. Os outros, de mesmo valor e dia, são cópia.
 *
 * Cada achado diz se a conta ainda reimporta apagadas (`reimportDeleted`): quem
 * avisa precisa mandar desligar isso ANTES de apagar.
 *
 * Linha já anulada à mão fica de fora. Sem o vínculo não há como saber qual é o
 * pagamento real, e nada é acusado — falso negativo, nunca falso positivo.
 */
function cardArtifacts(rows, reimports) {
  // Já anulada à mão: lançamento manual (sem `financial_id`) de valor oposto no
  // mesmo dia — é como o artefato foi consertado antes de haver detector.
  const neutralized = row => rows.some(m => !m.financial_id && m.accountId === row.accountId
    && m.date === row.date && m.amount === -row.amount);
  // O pagamento real é o que a autotransferência vinculou à conta que pagou.
  const hasLinkedTwin = row => rows.some(x => x.transferred_id && x.accountId === row.accountId
    && x.date === row.date && x.amount === row.amount);
  const anomalies = [];
  for (const row of rows) {
    if (neutralized(row)) continue;
    const base = { accountId: row.accountId, accountName: row.accountName, transactionId: row.id,
      externalId: row.financial_id, localDate: DATE(row.date), externalDate: null,
      localAmount: row.amount,
      description: row.imported_description || parsePayload(row.raw_synced_data)?.description || null,
      reimportDeleted: reimports.has(row.accountId) };
    if (row.amount < 0 && isInvoiceOpeningPayload(row.raw_synced_data))
      anomalies.push({ ...base, type: 'invoice-carryover', label: CARD_ARTIFACT_TEXT['invoice-carryover'] });
    if (row.amount > 0 && row.financial_id && !row.transferred_id && hasLinkedTwin(row))
      anomalies.push({ ...base, type: 'payment-copy', label: CARD_ARTIFACT_TEXT['payment-copy'] });
  }
  return anomalies;
}

/** Diferença absoluta em dias entre dois YYYYMMDD. */
function dayGap(aInt, bInt) {
  const toDate = v => {
    const s = String(v);
    return Date.UTC(Number(s.slice(0, 4)), Number(s.slice(4, 6)) - 1, Number(s.slice(6, 8)));
  };
  return Math.abs(toDate(aInt) - toDate(bInt)) / 86400000;
}
/** Primeiro dia (YYYYMMDD) da janela de inspeção. @param {{todayInt?:number, windowDays?:number}} options */
function windowStart(options) {
  const todayInt = options.todayInt || Number(new Date().toISOString().slice(0, 10).replace(/-/g, ''));
  const since = new Date(Date.UTC(
    Math.floor(todayInt / 10000), Math.floor(todayInt / 100) % 100 - 1, todayInt % 100));
  since.setUTCDate(since.getUTCDate() - (options.windowDays ?? WINDOW_DAYS));
  return Number(since.toISOString().slice(0, 10).replace(/-/g, ''));
}

function cardArtifactsIn(db, sinceInt, cardIds) {
  if (!cardIds.length) return [];
  return cardArtifacts(cardRows(db, sinceInt, cardIds), reimportsDeleted(db, cardIds));
}

/**
 * Só os artefatos de fatura, sem as checagens de identidade e data — é o que a
 * página Contas precisa para marcar a conta. Lança se o banco estiver ilegível;
 * quem chama decide o que a página perde.
 * @param {{db?:any, todayInt?:number, windowDays?:number, cardAccountIds?:string[]}} [options]
 */
function inspectCardArtifacts(options = {}) {
  const cardIds = options.cardAccountIds ?? configuredCardIds();
  if (!cardIds.length) return [];
  const run = db => cardArtifactsIn(db, windowStart(options), cardIds);
  return options.db ? run(options.db) : withDb(run);
}

/**
 * Inspeciona o razão local atrás de vestígios objetivos de importação ancorada
 * na linha errada. **Não faz chamada externa e não depende do tipo da conta** —
 * nenhuma das três checagens envolve o SINAL do valor, e é essa independência
 * que fecha a classe de bug da v2.166.1.
 *
 * `misdated-import` é a única que detecta a fusão do `matchTransactions`, e o
 * motivo é estrutural: o passo 3 casa por `date ±7d AND amount AND account` com
 * valor **exato**, então na linha fundida o valor SEMPRE bate — o único vestígio
 * é a data do payload apontar para outro dia. Comparar valor (o antigo
 * `amount-discordant`) não podia detectar nada por construção, e foi 100% do
 * ruído: 473 de 473.
 *
 * As duas checagens de identidade também não pegam a fusão (o reconcile do SDK
 * escreve `imported_id` e `raw_synced_data` da mesma transação, e a fusão cria
 * uma linha a MENOS, não uma a mais). Ficam porque custam nada e cobrem o bug
 * adjacente — importação duplicada —, mas não alertam por Pushover.
 *
 * Os artefatos de fatura (`cardArtifacts`) são a exceção ao "não depende do tipo":
 * valem só em conta `papel: cartao` da configuração, por ID — em conta corrente,
 * dois créditos iguais no mesmo dia são legítimos.
 *
 * O atraso de fim de semana (`isWeekendLag`) já sai aqui: débito de conta
 * bancária que o banco contabilizou no próximo dia útil não é âncora errada.
 * Excluir só no push deixava log, e-mail, sino e Automação contando o que o
 * alerta já ignorava. Filho de divisão permanece na lista — pode ser fusão real
 * —, e o push continua com o recorte próprio em `alertableAnomalies`.
 *
 * @param {{db?:any, todayInt?:number, windowDays?:number, toleranceDays?:number,
 *   cardAccountIds?:string[]}} [options]
 */
function inspectLocalImports(options = {}) {
  const tolerance = options.toleranceDays ?? DATE_TOLERANCE_DAYS;
  const sinceInt = windowStart(options);

  const run = db => {
    const rows = localRows(db, sinceInt); const /** @type {any[]} */ anomalies = []; const groups = new Map();
    const cardIds = options.cardAccountIds ?? configuredCardIds();
    let inspected = 0; let uninspectable = 0;
    for (const row of rows) {
      if (row.financial_id) {
        const key = `${row.accountId}:${row.financial_id}`;
        if (!groups.has(key)) groups.set(key, []); groups.get(key).push(row);
      }
      const payload = normalizeTransactionPayload(row.raw_synced_data);
      if (!payload) { uninspectable++; continue; }
      inspected++;
      const externalId = payload.externalId;
      const base = { accountId: row.accountId, accountName: row.accountName, transactionId: row.id,
        localDate: DATE(row.date), externalDate: payload.effectiveDate, localAmount: row.amount,
        description: row.notes || row.imported_description || null };
      if (row.financial_id && externalId && String(row.financial_id) !== externalId)
        anomalies.push({ ...base, type: 'identity-discordant', externalId });

      // Vestígio da fusão: a linha carrega identidade Pluggy de uma transação de
      // OUTRO dia. Sem exigir `parentId` — o fuzzy match do upstream não filtra
      // `is_child`, então linha comum também é alvo (issue upstream #2668) —, e
      // com tolerância, senão pending→posted vira alerta diário.
      //
      // Compra PARCELADA fica fora, e não é exceção de conveniência: o payload
      // data a COMPRA e o razão data cada parcela no vencimento, então a
      // divergência é estrutural e permanente. Parcelas distantes da compra
      // exercitam esse caso; alertar nelas todo dia é o caminho conhecido para
      // o alerta que ninguém lê.
      if (row.financial_id && payload.effectiveDate && !payload.installments) {
        const externalInt = Number(String(payload.effectiveDate).replace(/-/g, ''));
        if (Number.isFinite(externalInt) && dayGap(row.date, externalInt) > tolerance)
          anomalies.push({ ...base, type: 'misdated-import', externalId: row.financial_id,
            isChild: Boolean(row.parentId), parentId: row.parentId || null,
            driftDays: dayGap(row.date, externalInt) });
      }
    }
    for (const [_key, matches] of groups) if (matches.length > 1) for (const row of matches)
      anomalies.push({ type: 'identity-duplicate', accountId: row.accountId, accountName: row.accountName, transactionId: row.id, externalId: row.financial_id, localDate: DATE(row.date), externalDate: null, localAmount: row.amount });
    anomalies.push(...cardArtifactsIn(db, sinceInt, cardIds));
    // Só os atrasos de fim de semana saem; `inspected` e `uninspectable` já
    // contaram o que foi lido. Filho de divisão fica: pode ser fusão real.
    const cardIdSet = new Set(cardIds);
    const found = anomalies.filter(a => a.isChild || !isWeekendLag(a, cardIdSet));
    return { status: found.length ? 'divergent' : 'ok', anomalies: found, fingerprint: fingerprint(found), inspected, uninspectable, available: true };
  };
  try { return options.db ? run(options.db) : withDb(run); }
  catch (error) { return { status: 'unavailable', anomalies: [], fingerprint: null, inspected: 0, uninspectable: 0, available: false, error: redigirSegredos(error.message) }; }
}

/**
 * Tipos que alertam. `misdated-import` é o único que detecta a fusão; os dois de
 * cartão são dinheiro contado a mais ou a menos no razão, com a linha exata a
 * apagar. As checagens de identidade ficam só no relatório.
 */
const ALERTABLE_TYPES = new Set(['misdated-import', 'invoice-carryover', 'payment-copy']);

/** Dias úteis que o banco levou além do razão, tolerados em lançamento de fim de semana. */
const WEEKEND_LAG_BUSINESS_DAYS = 3;

/** YYYYMMDD ou YYYY-MM-DD → YYYY-MM-DD. @param {string|number} value */
function _isoOf(value) {
  const digits = String(value).replace(/-/g, '').slice(0, 8);
  return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`;
}

/**
 * Débito de conta bancária (não cartão) que o banco contabilizou DEPOIS do
 * lançamento, com fim de semana ou feriado no meio e até três dias úteis de
 * atraso: o banco não processa nesses dias, então não é âncora errada. Sexta →
 * terça dá quatro dias corridos e dois úteis. Crédito e cartão não entram.
 * @param {any} anomaly @param {Set<string>} cardIds
 */
function isWeekendLag(anomaly, cardIds) {
  if (anomaly.type !== 'misdated-import' || !(anomaly.localAmount < 0)) return false;
  if (cardIds.has(anomaly.accountId) || !anomaly.localDate || !anomaly.externalDate) return false;
  const local = _isoOf(anomaly.localDate);
  const external = _isoOf(anomaly.externalDate);
  if (external <= local) return false;
  let nonBusiness = 0;
  let business = 0;
  for (let day = dates.addDays(local, 1); day <= external; day = dates.addDays(day, 1)) {
    if (dates.isBusinessDay(dates.parseIso(day))) business += 1;
    else nonBusiness += 1;
  }
  return nonBusiness > 0 && business <= WEEKEND_LAG_BUSINESS_DAYS;
}

/**
 * @param {any[]} anomalies
 * @param {{cardAccountIds?:string[]}} [options]
 */
function alertableAnomalies(anomalies, { cardAccountIds = configuredCardIds() } = {}) {
  const cardIds = new Set(cardAccountIds);
  return (anomalies || []).filter(a => ALERTABLE_TYPES.has(a.type) && !isWeekendLag(a, cardIds));
}

/** Chave estável de um achado: o que o faz "o mesmo" entre dois ciclos. @param {any} anomaly */
function anomalyKey(anomaly) {
  return [anomaly.type, anomaly.accountId, anomaly.transactionId ?? '', anomaly.externalId ?? ''].join('|');
}

/** YYYYMMDD → DD/MM. */
function dayMonth(dateInt) {
  return fmtDayMonth(_isoOf(dateInt));
}

/**
 * Corpo do alerta de integridade, uma linha por achado. Artefato de fatura diz
 * conta, dia, valor e descrição — é o que basta para achar a linha no Actual — e,
 * se a conta ainda reimporta apagadas, manda desligar isso ANTES de apagar.
 * @param {any[]} anomalies  saída de `alertableAnomalies`
 * @returns {string}
 */
function describeAlertableAnomalies(anomalies) {
  const lines = anomalies.map(a => {
    const quoted = a.description ? ` ("${a.description}")` : '';
    const head = `• ${a.accountName || a.accountId} · ${dayMonth(a.localDate)} · ${fmtSigned(a.localAmount)}`;
    if (!a.label) {
      const bankDay = a.externalDate ? dayMonth(a.externalDate) : '—';
      return `${head} — data do banco ${bankDay}, ${a.driftDays} dia(s) de diferença`
        + `${a.isChild ? ' (filho de split)' : ''}${quoted}`;
    }
    return `${head} — ${a.label}${quoted}`;
  });
  const card = anomalies.filter(a => a.label);
  if (card.length) lines.push('', 'Apague no Actual as linhas de fatura acima.');
  const reimporting = [...new Set(card.filter(a => a.reimportDeleted).map(a => a.accountName || a.accountId))];
  if (reimporting.length) {
    lines.push(`Antes, desligue a reimportação de transações apagadas em: ${reimporting.join(', ')}`
      + ' (configurações de bank sync da conta) — senão o próximo sync recria as linhas.');
  }
  return lines.join('\n');
}

/**
 * Data da PRIMEIRA transação importada de cada conta, em `YYYY-MM-DD`.
 *
 * É o piso do que o razão afirma cobrir, e existe porque ausência antes dele
 * **não é achado**: a Pluggy guarda o histórico inteiro, e este orçamento foi
 * truncado de propósito (`scripts/reset-pre-2026.js`). Sem o piso, o histórico
 * anterior ao corte vira anomalia `missing` em massa: transações que o razão
 * nunca teve nem pretendeu ter.
 *
 * O piso é derivado do DADO, nunca cravado: cada conta começou a importar num
 * dia diferente. Conta sem nenhuma
 * importação não tem piso e devolve `null` — aí nada é classificado como
 * ausente, porque não há como distinguir "não importou" de "nunca foi ligada".
 *
 * @param {import('better-sqlite3').Database} db
 * @returns {Record<string, string|null>}
 */
function _ledgerFloors(db) {
  const linhas = db.prepare(`
    SELECT acct AS accountId, MIN(date) AS mn
    FROM transactions
    WHERE tombstone = 0 AND financial_id IS NOT NULL
    GROUP BY acct
  `).all();
  /** @type {Record<string, string|null>} */
  const out = {};
  for (const l of linhas) {
    const s = String(l.mn);
    out[l.accountId] = s.length === 8 ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` : null;
  }
  return out;
}

/** @param {import('better-sqlite3').Database} [db] */
function ledgerFloors(db) {
  try { return db ? _ledgerFloors(db) : withDb(_ledgerFloors); }
  catch { return {}; }
}

/** Monta a evidência mínima para o reparo conhecido, sem escrever. */
function buildRepairIncident({ db, anomaly, external, accountType = 'BANK' }) {
  // O reparo só existe para a fusão em FILHO DE SPLIT: ele reconstrói o pai com
  // a lista completa de subtransações. Fusão em linha comum é detectada (e
  // alertada) mas não tem reparo automático — o conserto lá é outro.
  if (!db || !anomaly || anomaly.type !== 'misdated-import' || !anomaly.parentId || !external) return null;
  const child = db.prepare(`SELECT t.*, a.name AS accountName FROM transactions t JOIN accounts a ON a.id=t.acct WHERE t.id=? AND t.tombstone=0`).get(anomaly.transactionId);
  if (!child?.parent_id) return null;
  const parent = db.prepare('SELECT * FROM transactions WHERE id=? AND tombstone=0').get(child.parent_id);
  if (!parent) return null;
  const children = db.prepare('SELECT * FROM transactions WHERE parent_id=? AND tombstone=0 ORDER BY id').all(parent.id);
  const payload = normalizeTransactionPayload(external, { type: accountType });
  if (!payload?.externalId || payload.externalId !== child.financial_id) return null;
  const identityCount = db.prepare('SELECT COUNT(*) AS n FROM transactions WHERE acct=? AND financial_id=? AND tombstone=0').get(child.acct, child.financial_id)?.n || 0;
  const otherIdentityCount = db.prepare('SELECT COUNT(*) AS n FROM transactions WHERE acct=? AND financial_id=? AND id<>? AND tombstone=0').get(child.acct, child.financial_id, child.id)?.n || 0;
  const expectedAmount = payload.amount == null ? null : Math.round(payload.amount * 100);
  const sourceDate = payload.effectiveDate ? DATE(payload.effectiveDate) : null;
  const checks = {
    uniqueExternalId: identityCount === 1, childOfLiveParent: true, externalReadable: true,
    amountMatches: expectedAmount != null && expectedAmount === child.amount,
    dateDiffers: Boolean(sourceDate && DATE(child.date) !== sourceDate),
    completeSplit: children.length > 0,
    sumMatches: children.reduce((sum, item) => sum + Number(item.amount || 0), 0) === Number(parent.amount),
    noExistingStandalone: otherIdentityCount === 0, backupAvailable: true,
  };
  return {
    id: `${child.acct}:${child.id}`, fingerprint: anomaly.fingerprint || null, checks,
    child: { id: child.id, accountId: child.acct, amount: child.amount, date: child.date, financial_id: child.financial_id, raw_synced_data: child.raw_synced_data },
    parent: { id: parent.id, amount: parent.amount },
    children: children.map(item => ({ id: item.id, amount: item.amount, date: item.date, category: item.category, notes: item.notes, payee: item.payee, imported_id: item.imported_id, raw_synced_data: item.raw_synced_data })),
    standalone: { date: payload.effectiveDate, amount: expectedAmount, imported_id: payload.externalId, raw_synced_data: JSON.stringify(external), notes: external.description || external.descriptionRaw || '' },
    preview: { child: child.id, parent: parent.id, externalId: payload.externalId, localDate: DATE(child.date), externalDate: sourceDate, amount: expectedAmount },
  };
}

/**
 * Compara transações externas já normalizadas com o razão. `sourceByAccount`
 * é um Map ou objeto de accountId Pluggy para listas de transações.
 */
/** @param {{sourceByAccount:any, accountSnapshots?:any, db?:any, today?:string, pendingIgnored?:boolean}} options */
function reconcileExternalImports({ sourceByAccount, accountSnapshots = {}, db, pendingIgnored = false }) {
  try {
    const run = database => {
      const rows = database.prepare(`SELECT t.id, t.acct AS accountId, t.amount, t.date, t.financial_id, t.isParent, t.parent_id AS parentId, a.name AS accountName
        FROM transactions t JOIN accounts a ON a.id=t.acct WHERE t.tombstone=0`).all();
      const byAccount = new Map(); for (const row of rows) { if (!byAccount.has(row.accountId)) byAccount.set(row.accountId, []); byAccount.get(row.accountId).push(row); }
      const anomalies = [], results = [], skippedNoType = []; let coverage = 0; let unmatched = 0;
      const entries = sourceByAccount instanceof Map ? sourceByAccount.entries() : Object.entries(sourceByAccount || {});
      for (const [accountId, items] of entries) {
        const snapshot = accountSnapshots[accountId] || /** @type {any} */ (accountSnapshots).get?.(accountId);
        if (!snapshot || snapshot.status !== 'ok') continue;
        // Sem o tipo da CONTA não se compara valor: a Pluggy reporta cartão com
        // sinal oposto ao do razão, e adivinhar produz `misplaced` em toda
        // transação de cartão. Falha fechada — pular é o único veredito honesto.
        if (!snapshot.type) { skippedNoType.push(accountId); continue; }
        for (const item of items || []) {
          const p = item.externalId ? item : normalizeTransactionPayload(item, { type: snapshot.type });
          if (!p?.externalId || (pendingIgnored && String(p.status).toLowerCase() === 'pending')) continue;
          const matches = (byAccount.get(accountId) || []).filter(r => r.financial_id === p.externalId);
          const expected = p.amount == null ? null : Math.round(p.amount * 100); const date = p.effectiveDate && DATE(p.effectiveDate);
          const match = matches[0];

          // Transação da Pluggy sem linha correspondente no razão é CONTADA, não
          // julgada. Ela já foi a classificação `missing`, e a classificação não
          // podia funcionar: o critério era "este id está no razão?", quando a
          // pergunta honesta é "este dinheiro está lançado?". As duas divergem em
          // todo lançamento feito à mão — linha digitada, compra dividida em duas
          // linhas, import apagado e recriado —, porque nenhuma delas carrega
          // `financial_id`. Uma compra dividida manualmente em duas categorias,
          // no dia e na conta certos, seria acusada de ausente para sempre.
          //
          // E era REDUNDANTE: dinheiro que some de verdade aparece no
          // `balanceCheck`, que é o invariante — se o valor faltasse, o saldo da
          // conta estaria fora do extrato. Ver o cabeçalho de
          // `balance-check.js`: "o saldo é o invariante".
          if (!match) { unmatched++; continue; }

          let kind = 'matched';
          if (matches.length > 1) kind = 'duplicate';
          else if ((expected != null && match.amount !== expected) || (date && DATE(match.date) !== date)) kind = 'misplaced';

          coverage++;
          const result = { kind, accountId, accountName: match?.accountName || null, externalId: p.externalId, localId: match?.id || null, localDate: match ? DATE(match.date) : null, externalDate: date, localAmount: match?.amount ?? null, externalAmount: expected };
          results.push(result); if (kind !== 'matched') anomalies.push({ ...result, type: kind, transactionId: match?.id || null });
        }
      }
      return { status: anomalies.length ? 'divergent' : 'ok', anomalies, results, fingerprint: fingerprint(anomalies), coverage, skippedNoType, unmatched };
    };
    return db ? run(db) : withDb(run);
  } catch (error) { return { status: 'unavailable', anomalies: [], results: [], fingerprint: null, coverage: 0, error: redigirSegredos(error.message) }; }
}

/** Observação do dia sobre o estado gravado; escala a divergência repetida em dias seguidos. */
function observeDaily(old, result, now) {
  const today = now.toISOString().slice(0, 10);
  const previous = old.lastDailyObservation;
  const previousDate = previous?.date ? new Date(`${previous.date}T00:00:00Z`) : null;
  const yesterday = new Date(`${today}T00:00:00Z`); yesterday.setUTCDate(yesterday.getUTCDate() - 1);
  const escalated = result.status === 'divergent' && previous?.status === 'divergent'
    && previous.fingerprint === result.fingerprint && previousDate?.getTime() === yesterday.getTime()
    && old.lastEscalatedFingerprint !== result.fingerprint;
  const state = { ...old, lastDailyObservation: { date: today, status: result.status, fingerprint: result.fingerprint }, ...(result.status === 'ok' ? { lastEscalatedFingerprint: null } : escalated ? { lastEscalatedFingerprint: result.fingerprint } : {}) };
  return { state, escalated };
}

/**
 * Registra um item da coleta com o desfecho exclusivo e as contagens. Nunca
 * lança: o produtor da auditoria engole a falha e avisa.
 * @param {any} auditoria
 * @param {{id?:string, pluggyId?:string}} account
 * @param {any} resultado resultado de `pluggy/transactions.js`
 * @param {{desfecho:string, erro?:any, query?:any}} detalhe
 */
function _registrarItemColeta(auditoria, account, resultado, { desfecho, erro, query }) {
  if (!auditoria) return;
  auditoria.registrar({
    itemId: account.pluggyId ?? account.id ?? null,
    contaId: account.id ?? null,
    janelaDe: query?.dateFrom ?? query?.createdAtFrom ?? null,
    janelaAte: query?.dateTo ?? null,
    paginas: resultado?.pages ?? null,
    completo: desfecho === 'ok' || desfecho === 'empty' ? true
      : desfecho === 'partial' ? false : null,
    recebidos: resultado?.transactions?.length ?? 0,
    desfecho,
    erroCodigo: erro ? erro.code ?? erro.name ?? 'ERRO'
      : desfecho === 'partial' ? 'PAGINACAO_INCOMPLETA' : null,
    erroMensagem: erro ? erro.message ?? String(erro)
      : desfecho === 'partial' ? 'coleta interrompida antes do fim da paginação' : null,
  });
}

/**
 * Executa coleta incremental. O watermark só avança quando todas as contas e
 * páginas terminaram — uma resposta parcial nunca vira watermark.
 *
 * `auditoria` (AUD-03) é opcional e observacional: quando ligada, abre uma
 * execução no início, registra cada item e encerra com o estado agregado. Falha
 * de auditoria não altera a coleta nem o watermark.
 * @param {{accounts:Array<{id:string,pluggyId:string}>,accountSnapshots:any,db?:any,now?:Date,statePath?:string,fetchTransactions?:Function,pendingIgnored?:boolean,auditoria?:any}} options
 */
async function reconcilePluggyImports(options) {
  const now = options.now || new Date();
  const stored = reconciliationStore.read(options.statePath);
  if (!stored.available) return { status: 'unavailable', anomalies: [], results: [], fingerprint: null, coverage: 0, complete: false, state: stored.state, error: stored.reason };
  const auditoria = criarAuditoriaDaColeta(options);
  auditoria?.abrir();
  try {
    const old = stored.state; const bootstrap = !old.lastCompleteAt;
    const fetcher = options.fetchTransactions || ((accountId, query) => listAccountTransactions(accountId, query));
    // O bootstrap buscava `{}` — o histórico INTEIRO da Pluggy. Contra um razão
    // truncado em 2026-01 isso trouxe 2084 transações de 2025 que o razão nunca
    // teve nem pretendeu ter. A varredura inicial começa no piso do próprio razão:
    // transação anterior à primeira importação da conta não tem contraparte
    // possível, então buscá-la é custo puro.
    const floors = ledgerFloors(options.db);
    const sources = new Map(); let complete = true; let pages = 0;
    for (const account of options.accounts || []) {
      const snapshot = options.accountSnapshots?.[account.id] || /** @type {any} */ (options.accountSnapshots).get?.(account.id);
      // Conta sem TIPO conta como conta não sincronizada, e a distinção importa: a
      // decisão precisa acontecer AQUI, onde `complete` mora. Pular só lá embaixo
      // em `reconcileExternalImports` deixava `complete` verdadeiro, o watermark
      // avançava como se a conta tivesse sido conciliada, o modo saía de bootstrap
      // para a janela incremental de 48h e as pendências dela eram limpas — o
      // histórico daquela conta nunca mais seria olhado.
      if (!snapshot || snapshot.status !== 'ok' || !snapshot.type) {
        complete = false;
        _registrarItemColeta(auditoria, account, null, { desfecho: 'skipped' });
        continue;
      }
      const query = bootstrap
        ? (floors[account.id] ? { dateFrom: floors[account.id] } : {})
        : { createdAtFrom: new Date(new Date(old.lastCompleteAt).getTime() - 48 * 60 * 60 * 1000).toISOString() };
      try {
        const result = await fetcher(account.pluggyId, query);
        const desfecho = desfechoDaColeta({ resultado: result });
        _registrarItemColeta(auditoria, account, result, { desfecho, query });
        if (!result?.complete) { complete = false; continue; }
        pages += result.pages || 0; sources.set(account.id, result.transactions || []);
      } catch (erro) {
        complete = false;
        _registrarItemColeta(auditoria, account, null, {
          desfecho: desfechoDaColeta({ erro }), erro, query,
        });
      }
    }
    const result = complete
      ? reconcileExternalImports({ sourceByAccount: sources, accountSnapshots: options.accountSnapshots, db: options.db, pendingIgnored: options.pendingIgnored })
      : { status: 'unavailable', anomalies: [], results: [], fingerprint: null, coverage: 0, error: 'fonte ou paginação incompleta' };
    let escalated = false;
    let nextState = old;
    if (result.status !== 'unavailable') {
      nextState = reconciliationStore.update(current => {
        const observed = observeDaily(current, result, now);
        escalated = observed.escalated;
        if (complete) observed.state.lastCompleteAt = now.toISOString();
        return observed.state;
      }, options.statePath);
    }
    return { ...result, complete, pages, escalated, state: nextState };
  } finally {
    auditoria?.encerrar();
  }
}
module.exports = { inspectLocalImports, inspectCardArtifacts, alertableAnomalies, anomalyKey, describeAlertableAnomalies, reconcileExternalImports, reconcilePluggyImports, buildRepairIncident, fingerprint, WINDOW_DAYS, DATE_TOLERANCE_DAYS };
