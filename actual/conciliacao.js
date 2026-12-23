'use strict';
// @ts-check
// Fonte da conciliação entre fontes independentes (AUD-02). Lê, sem escrever e
// sem rede:
//   * contas e lançamentos do orçamento (`accounts`/`transactions`), incluindo o
//     payload externo que o bank sync da Pluggy deixou em `raw_synced_data`;
//   * a cobertura da coleta Open Finance (`itens_coleta`/`execucoes_coleta`);
//   * a última fotografia comparável da guarda de saldo (`balance-check-store`).
//
// O casamento, a confiança e o resumo ficam no módulo MCP: aqui só se separa o
// que é externo do que é razão, para a ferramenta nunca tratar um como o outro.

const { withDb, isCardPaymentNotes } = require('./db.js');
const { getDb } = require('../lib/db.js');
const { accountCurrency } = require('../lib/format-shared.js');
const { accountType } = require('./account-type.js');
const { normalizeTransactionPayload, descriptionOf, parsePayload, isInvoiceOpeningPayload,
  isInvoicePaymentCreditPayload, billForecastMonthOf, billIdOfPayload } = require('../pluggy/payload.js');
const { balanceCheckStore } = require('./balance-check-store.js');
const { consultarCompletude } = require('./execucoes-coleta-store.js');
const config = require('../config/config.js');
const dates = require('../lib/dates.js');
const { folhasDoPeriodo, folhasAlcancaveis, contaDaFolha } = require('./conciliacao-holerite.js');
const { intervaloDeLeitura, mesDaFatura } = require('./conciliacao-cartoes.js');
const { MOTIVO_FONTE: MOTIVO_EMPRESTIMOS, saldoPagoAte } = require('./conciliacao-emprestimos.js');

const MOTIVO_FONTE = 'fonte_indisponivel';

/** YYYYMMDD inteiro → YYYY-MM-DD. @param {unknown} value */
function diaDeInteiro(value) {
  const digits = String(value ?? '').padStart(8, '0');
  return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`;
}

/** YYYY-MM-DD → YYYYMMDD inteiro. @param {string} value */
function inteiroDeDia(value) {
  return Number(String(value).replace(/-/g, ''));
}

/** Chaves do orçamento: só lista não vazia de textos. @param {any} query */
function chavesDaConsulta(query) {
  const lista = query.orcamentos ?? (query.orcamento === undefined ? [] : [query.orcamento]);
  if (!Array.isArray(lista) || lista.length === 0
      || lista.some(item => typeof item !== 'string' || item.trim() === '')) {
    throw new TypeError('orçamento inválido');
  }
  return [...new Set(lista.map(item => item.trim()))];
}

/** @param {string|undefined} de @param {string|undefined} ate */
function janelaSql(de, ate) {
  const partes = [];
  const valores = [];
  if (de !== undefined) { partes.push('t.date >= ?'); valores.push(inteiroDeDia(de)); }
  if (ate !== undefined) { partes.push('t.date <= ?'); valores.push(inteiroDeDia(ate)); }
  const data = partes.length ? `(${partes.join(' AND ')})` : '1=1';
  // A perna da transferência pode estar fora da janela; ela entra para o par
  // recíproco ser encontrado, e o módulo só publica ocorrências da janela.
  return { sql: `(${data} OR (t.transferred_id IS NOT NULL AND t.transferred_id <> '')
      OR t.id IN (SELECT transferred_id FROM transactions
        WHERE transferred_id IS NOT NULL AND transferred_id <> ''))`, valores };
}

/** Metadados de todas as contas; o filtro de `contaId` vale só nos resultados publicados,
 * porque a validação das transferências precisa da conta da perna oposta. */
function contasDoBanco(database) {
  return /** @type {any[]} */ (database.prepare(`SELECT id, name, offbudget, closed,
      account_sync_source, account_id FROM accounts WHERE tombstone = 0 ORDER BY name`).all());
}

/** @param {import('better-sqlite3').Database} database @param {string|undefined} contaId
 * @param {string|undefined} de @param {string|undefined} ate */
function linhasDoRazao(database, contaId, de, ate) {
  const where = ['t.tombstone = 0', '(t.isParent IS NULL OR t.isParent = 0)', 'a.tombstone = 0'];
  const valores = [];
  if (contaId !== undefined) {
    // A perna oposta pode estar em outra conta; ela entra para validar o par
    // recíproco, e o módulo só publica o que é da conta pedida.
    where.push(`(t.acct = ?
      OR t.id IN (SELECT transferred_id FROM transactions
        WHERE acct = ? AND transferred_id IS NOT NULL AND transferred_id <> '')
      OR t.transferred_id IN (SELECT id FROM transactions
        WHERE acct = ? AND transferred_id IS NOT NULL AND transferred_id <> ''))`);
    valores.push(contaId, contaId, contaId);
  }
  const janela = janelaSql(de, ate);
  where.push(janela.sql);
  valores.push(...janela.valores);
  return /** @type {any[]} */ (database.prepare(`SELECT t.id, t.acct, t.amount, t.date,
      t.transferred_id, t.financial_id, t.raw_synced_data, t.notes,
      t.imported_description, t.isChild, t.isParent
    FROM transactions t JOIN accounts a ON a.id = t.acct
    WHERE ${where.join(' AND ')} ORDER BY t.date ASC, t.id ASC`).all(...valores));
}

/** Conta publicada pela fonte, com o tipo que o payload precisa. @param {any} row */
function contaPublica(row) {
  const tipo = accountType(row.name, row.id);
  return {
    id: row.id,
    name: row.name,
    currency: accountCurrency(row.name),
    offbudget: row.offbudget === 1,
    closed: row.closed === 1,
    integrated: typeof row.account_sync_source === 'string' && row.account_sync_source !== '',
    // A guarda de saldo só compara contraparte Pluggy; é a mesma regra do produtor.
    balanceIntegrated: row.account_sync_source === 'pluggyai'
      && typeof row.account_id === 'string' && row.account_id !== '',
    accountType: tipo,
  };
}

/** Item externo do payload; `null` quando a linha não trouxe payload. @param {any} row
 * @param {{accountType: string}} conta */
function itemDaFonte(row, conta) {
  if (!row.raw_synced_data) return null;
  const tipo = conta.accountType === 'creditCard' ? 'CREDIT' : 'BANK';
  const payload = normalizeTransactionPayload(row.raw_synced_data, { type: tipo });
  const amount = payload && typeof payload.amount === 'number' && Number.isFinite(payload.amount)
    ? Math.round(payload.amount * 100) : null;
  return {
    accountId: row.acct,
    rowId: row.id,
    externalId: payload?.externalId ?? null,
    date: payload?.effectiveDate ?? null,
    amount,
    description: descriptionOf(row.raw_synced_data) ?? row.imported_description ?? row.notes ?? null,
    status: payload?.status ?? null,
    installments: payload?.installments ?? null,
  };
}

/** Item do razão, com a origem separada (manual × importado). @param {any} row */
function itemDoRazao(row) {
  return {
    id: row.id,
    accountId: row.acct,
    date: diaDeInteiro(row.date),
    amount: row.amount,
    description: row.notes ?? row.imported_description ?? null,
    financialId: row.financial_id ?? null,
    transferredId: row.transferred_id || null,
    manual: !row.financial_id && !row.raw_synced_data,
    hasSource: Boolean(row.raw_synced_data),
    isChild: row.is_child === 1,
  };
}

/** Cobertura da coleta no banco de auditoria; falha vira vazio, nunca derruba a fonte. */
function lerColeta(chaves, options) {
  try {
    const database = options.auditDb ?? getDb();
    const leitura = consultarCompletude(database, { orcamentos: chaves });
    const collection = (leitura.execucoes ?? []).flatMap(execucao =>
      (execucao.itens ?? []).map(item => ({ ...item, execucaoEstado: execucao.estado,
        iniciadaEm: execucao.iniciadaEm, terminadaEm: execucao.terminadaEm })));
    return { inicioCaptura: leitura.inicioCaptura ?? null, collection };
  } catch {
    return { inicioCaptura: null, collection: [] };
  }
}

/** Categoria/grupo do cartão pertence ao grupo de transferência configurado —
 * mesma regra do produtor, usada para separar pagamento de fatura de estorno. */
function categoriaDeTransferencia(categoryName, groupName) {
  const patterns = config.actualBudget.transferGroupPatterns || [];
  if (patterns.length === 0) return false;
  const nomes = [categoryName, groupName].filter(Boolean).join(' ').toLowerCase();
  return Boolean(nomes) && patterns.some(pattern => nomes.includes(pattern));
}

/** Fatura publicada reduzida ao que a conciliação precisa (sem texto pessoal). */
function faturaPublica(bill) {
  return {
    id: bill.id,
    dueDate: bill.dueDate ?? null,
    closingDate: bill.closingDate ?? null,
    totalAmount: bill.totalAmount ?? null,
    minimumPaymentAmount: bill.minimumPaymentAmount ?? null,
    totalInstallments: bill.totalInstallments ?? null,
    payments: (bill.payments ?? []).map(payment => ({ amount: payment.amount, date: payment.date })),
    paidAmount: bill.paidAmount ?? null,
    remainingAmount: bill.remainingAmount ?? null,
  };
}

/** Linhas do razão do cartão no ciclo: janela de datas + atribuição revisada
 * (`installments.json`) + previsão congelada no payload. Pais de split ficam de
 * fora; as partes entram e somam o mesmo valor. */
function linhasDoCartao(database, accountId, janela, detalhes, faturasPorId) {
  const tabelas = new Set(database.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()
    .map(row => row.name));
  const hasCategories = tabelas.has('categories');
  const hasMapping = tabelas.has('category_mapping');
  const hasGroups = hasCategories && tabelas.has('category_groups');
  const mappingJoin = hasMapping ? 'LEFT JOIN category_mapping cm ON cm.id = t.category' : '';
  const categoryId = hasMapping ? 'COALESCE(cm.transferId, t.category)' : 't.category';
  const categoryJoin = hasCategories ? `LEFT JOIN categories c ON c.id = ${categoryId}` : '';
  const groupJoin = hasGroups ? 'LEFT JOIN category_groups g ON g.id = c.cat_group' : '';
  const fromInt = inteiroDeDia(janela.from);
  const toInt = inteiroDeDia(janela.to);
  const condicoes = [];
  const valores = [accountId, fromInt, toInt];
  condicoes.push('(t.date >= ? AND t.date <= ?)');
  for (const mes of janela.months) {
    condicoes.push('t.raw_synced_data LIKE ?');
    valores.push(`%billForecastDate%${mes}%`);
  }
  // Contexto revisado pode apontar para o ciclo mesmo com data fora da janela.
  const ids = Object.entries(detalhes).filter(([, detail]) => {
    const mes = detail.billId && faturasPorId.get(detail.billId)?.dueDate
      ? mesDaFatura(faturasPorId.get(detail.billId).dueDate)
      : detail.billForecastDate;
    return janela.months.includes(mes)
      || (detail.billId && faturasPorId.has(detail.billId));
  }).map(([id]) => id);
  if (ids.length) {
    condicoes.push(`(json_valid(t.raw_synced_data) AND json_extract(t.raw_synced_data, '$.id') IN (${ids.map(() => '?').join(', ')}))`);
    valores.push(...ids);
  }
  // ID explícito da fatura no payload (achatado ou aninhado) seleciona o
  // lançamento mesmo fora da janela e contra o mês previsto. JSON ausente ou
  // inválido não casa: `json_valid` protege o `json_extract`.
  const billIds = janela.billIds ?? [];
  if (billIds.length) {
    const lista = billIds.map(() => '?').join(', ');
    condicoes.push(`(json_valid(t.raw_synced_data) AND (
      json_extract(t.raw_synced_data, '$."creditCardMetadata.billId"') IN (${lista})
      OR json_extract(t.raw_synced_data, '$.creditCardMetadata.billId') IN (${lista})))`);
    valores.push(...billIds, ...billIds);
  }
  const rows = database.prepare(`SELECT t.id, t.acct, t.amount, t.date, t.transferred_id,
      t.financial_id, t.raw_synced_data, t.notes, t.imported_description,
      ${hasCategories ? 'c.name' : 'NULL'} AS categoryName,
      ${hasGroups ? 'g.name' : 'NULL'} AS groupName
    FROM transactions t
    ${mappingJoin}
    ${categoryJoin}
    ${groupJoin}
    WHERE t.acct = ? AND t.tombstone = 0 AND (t.isParent IS NULL OR t.isParent = 0)
      AND (${condicoes.join(' OR ')})
    ORDER BY t.date ASC, t.id ASC`).all(...valores);
  return rows.map(row => {
    const raw = row.raw_synced_data;
    const parsed = parsePayload(raw);
    const pluggyId = parsed?.id ?? parsed?.transactionId;
    const detail = typeof pluggyId === 'string' && pluggyId ? detalhes[pluggyId] : null;
    // O bilhete revisado manda; sem ele, o ID explícito da fatura no payload é
    // a atribuição do emissor e prevalece sobre o mês previsto e a data.
    const billId = detail?.billId ?? billIdOfPayload(raw) ?? null;
    const dueMonth = billId && faturasPorId.get(billId)?.dueDate
      ? mesDaFatura(faturasPorId.get(billId).dueDate) : null;
    const billMonth = dueMonth ?? detail?.billForecastDate ?? billForecastMonthOf(raw);
    const description = row.notes || row.imported_description || descriptionOf(raw) || null;
    const payment = Boolean(row.transferred_id)
      || isCardPaymentNotes(description)
      || categoriaDeTransferencia(row.categoryName, row.groupName)
      || (row.amount > 0 && isInvoicePaymentCreditPayload(raw));
    return {
      id: row.id,
      accountId: row.acct,
      date: diaDeInteiro(row.date),
      amount: row.amount,
      transferredId: row.transferred_id || null,
      financialId: row.financial_id ?? null,
      externalId: pluggyId ?? null,
      isOpening: row.amount < 0 && isInvoiceOpeningPayload(raw),
      isPayment: payment,
      billId,
      billMonth,
    };
  });
}

/** Faturas publicadas e o razão dos cartões selecionados; falha na fonte vira
 * `unavailable`, nunca uma fatura inventada. `options.billsDoc`/`installmentDoc`
 * são injetáveis para os testes da fonte. */
function lerCartoes(database, contas, query, options) {
  try {
    const billsDoc = options.billsDoc ?? require('./bills-store.js').billsStore.read();
    let installmentDoc;
    try {
      installmentDoc = options.installmentDoc ?? require('./installments-store.js').installmentsStore.read();
    } catch {
      installmentDoc = { accounts: {} };
    }
    const de = query.de ?? '0000-01-01';
    const ate = query.ate ?? '9999-12-31';
    const cartoes = contas.filter(conta => conta.accountType === 'creditCard'
      && (!query.contaId || conta.id === query.contaId));
    const accounts = cartoes.map(conta => {
      const entry = billsDoc.accounts?.[conta.id] ?? null;
      const bills = (entry?.bills ?? []).map(faturaPublica);
      const detalhes = installmentDoc.accounts?.[conta.id]?.transactions ?? {};
      const faturasPorId = new Map(bills.filter(bill => bill.id).map(bill => [bill.id, bill]));
      const janela = intervaloDeLeitura(bills, de, ate);
      const rows = janela ? linhasDoCartao(database, conta.id, janela, detalhes, faturasPorId) : [];
      return {
        accountId: conta.id,
        lastAttemptAt: entry?.lastAttemptAt ?? null,
        lastAttemptState: entry?.lastAttemptState ?? null,
        bills,
        rows,
      };
    });
    return { estado: 'ok', motivo: null, accounts };
  } catch {
    return { estado: 'unavailable', motivo: 'fonte_faturas_indisponivel', accounts: [] };
  }
}

/** Saldo Pluggy de liquidação por conta, apenas informativo: não é alvo de
 * comparação nem entra na diferença. Falha no cache não derruba a checagem.
 * @param {any} loansDoc */
function pluggyPorConta(loansDoc) {
  const mapa = new Map();
  try {
    const doc = loansDoc ?? require('./loans-store.js').loansStore.read();
    const loans = Object.values(doc.items ?? {})
      .flatMap(entry => /** @type {any} */ (entry)?.loans ?? []);
    for (const conta of config.actualBudget.contas ?? []) {
      if (!conta.dividaId) continue;
      const loan = loans.find(item => item.id === conta.dividaId);
      if (loan && typeof loan.outstandingBalance === 'number') {
        mapa.set(conta.id, loan.outstandingBalance);
      }
    }
  } catch { /* informativo */ }
  return mapa;
}

/** Leitura do razão até uma data, com a contagem de lançamentos que a sustenta.
 * @param {import('better-sqlite3').Database} database */
function leitorDoRazao(database) {
  const stmt = database.prepare(`SELECT COALESCE(SUM(amount), 0) AS balance, COUNT(*) AS entries
    FROM transactions
    WHERE acct = ? AND tombstone = 0 AND COALESCE(isParent, 0) = 0 AND date <= ?`);
  return (/** @type {string} */ id, /** @type {string} */ date) => {
    const row = /** @type {any} */ (stmt.get(id, inteiroDeDia(date)));
    return { balance: row.balance, entries: row.entries };
  };
}

/** Bloco de empréstimos: extrato contratual já gravado + razão na data efetiva
 * do saldo. `options.contractsDoc`/`options.loansDoc` são injetáveis para os
 * testes da fonte; nada é gravado, sincronizado ou buscado na rede. */
function lerEmprestimos(database, contas, query, options) {
  try {
    const doc = options.contractsDoc ?? require('./contratos-divida.js').debtContractsStore.read();
    const asOf = query.asOf ?? dates.isoDate();
    const registros = doc.contas ?? {};
    const porId = new Map(contas.map(conta => [conta.id, conta]));
    const ids = new Set(Object.keys(registros));
    for (const conta of contas) if (conta.accountType === 'loan') ids.add(conta.id);
    const alvos = [...ids]
      .filter(id => !query.contaId || id === query.contaId)
      .sort();
    const pluggy = pluggyPorConta(options.loansDoc);
    const lerRazao = leitorDoRazao(database);
    const accounts = alvos.map(id => {
      const conta = porId.get(id) ?? null;
      const registro = registros[id] ?? null;
      const saldo = registro ? saldoPagoAte(registro, asOf) : null;
      const razao = conta && saldo?.status === 'ok'
        ? lerRazao(id, saldo.balanceDate) : null;
      return {
        accountId: id,
        name: conta?.name ?? null,
        accountType: conta?.accountType ?? null,
        currency: conta?.currency ?? null,
        contractFound: registro !== null,
        balance: saldo,
        ledgerCoverage: razao ? 'ok' : (conta ? 'sem_cobertura' : 'sem_conta'),
        ledgerBalance: razao?.balance ?? null,
        ledgerEntries: razao?.entries ?? null,
        pluggyOutstanding: pluggy.get(id) ?? null,
      };
    });
    return { estado: 'ok', motivo: null, accounts };
  } catch {
    return { estado: 'unavailable', motivo: MOTIVO_EMPRESTIMOS, accounts: [] };
  }
}

/** Bloco de folha da leitura: documento local + créditos do razão, sem gravar nada.
 * `options.payrollDoc` é injetável para os testes da fonte. */
function lerPayroll(database, contas, query, options) {
  try {
    const conferencia = require('./holerite-conferencia.js');
    const doc = options.payrollDoc ?? require('./holerite.js').payslipStore.read();
    const asOf = query.asOf ?? dates.isoDate();
    const de = query.de ?? '0000-01-01';
    const ate = query.ate ?? '9999-12-31';
    const payslips = Object.values(doc.holerites ?? {});
    const bancos = doc.bancos ?? {};
    const pedidas = folhasDoPeriodo(payslips, de, ate)
      .filter(slip => !query.contaId || contaDaFolha(slip, bancos) === query.contaId);
    const { faixas } = folhasAlcancaveis(payslips, pedidas,
      conferencia.DEFAULT_WINDOW_DAYS, asOf);
    const accountCurrencies = Object.fromEntries(contas.map(conta => [conta.id, conta.currency]));
    const credits = faixas.flatMap(faixa =>
      conferencia.fetchCredits(database, faixa.de, faixa.ate)).map(credit =>
      ({ ...credit, currency: accountCurrencies[credit.accountId] ?? 'BRL' }));
    const salaryCategoryIds = [...require('./budget.js').resolveSalaryCategoryIds(database)];
    return { estado: 'ok', motivo: null, payslips, credits, banks: doc.bancos ?? {},
      accountCurrencies, salaryCategoryIds, toleranceCents: conferencia.DEFAULT_TOLERANCE_CENTS,
      windowDays: conferencia.DEFAULT_WINDOW_DAYS };
  } catch {
    return { estado: 'unavailable', motivo: 'fonte_folha_indisponivel' };
  }
}

/** Guarda de saldo; `options.balanceSnapshot` é injetável para teste. */
function lerSnapshot(options) {
  if (Object.hasOwn(options, 'balanceSnapshot')) return options.balanceSnapshot;
  try { return balanceCheckStore.read(); } catch { return null; }
}

/** Consulta sobre um handle já aberto. @param {import('better-sqlite3').Database} database
 * @param {any} query @param {any} options */
function consultarNoBanco(database, query, options) {
  const chaves = chavesDaConsulta(query);
  const contas = contasDoBanco(database).map(contaPublica);
  const porId = new Map(contas.map(conta => [conta.id, conta]));
  const linhas = linhasDoRazao(database, query.contaId, query.de, query.ate);
  const sourceItems = [];
  const ledgerItems = [];
  for (const row of linhas) {
    const conta = porId.get(row.acct);
    if (!conta) continue;
    const fonte = itemDaFonte(row, conta);
    if (fonte) sourceItems.push(fonte);
    ledgerItems.push(itemDoRazao(row));
  }
  const coleta = lerColeta(chaves, options);
  return {
    estado: 'ok',
    motivo: null,
    inicioCaptura: coleta.inicioCaptura,
    contaId: query.contaId ?? null,
    snapshot: lerSnapshot(options),
    accounts: contas,
    sourceItems,
    ledgerItems,
    collection: coleta.collection,
    ...(query.incluirPayroll === true
      ? { payroll: lerPayroll(database, contas, query, options) } : {}),
    ...(query.incluirCartoes === true
      ? { cards: lerCartoes(database, contas, query, options) } : {}),
    ...(query.incluirEmprestimos === true
      ? { loans: lerEmprestimos(database, contas, query, options) } : {}),
  };
}

/**
 * Leitura somente leitura da conciliação. `db`/`auditDb` são injetáveis para os
 * testes; em produção o banco do orçamento abre em modo leitura e a auditoria
 * vem da conexão somente leitura do processo.
 * @param {{orcamentos?: string[], orcamento?: string, contaId?: string,
 *   de?: string, ate?: string, asOf?: string, incluirPayroll?: boolean,
 *   incluirCartoes?: boolean, incluirEmprestimos?: boolean}} [query]
 * @param {{db?: import('better-sqlite3').Database,
 *   auditDb?: import('better-sqlite3').Database, balanceSnapshot?: any,
 *   payrollDoc?: any, billsDoc?: any, installmentDoc?: any, contractsDoc?: any,
 *   loansDoc?: any}} [options]
 */
function consultarConciliacao(query = {}, options = {}) {
  try {
    return options.db
      ? consultarNoBanco(options.db, query, options)
      : withDb(database => consultarNoBanco(database, query, options));
  } catch {
    return { estado: 'unavailable', motivo: MOTIVO_FONTE, inicioCaptura: null,
      snapshot: null, accounts: [], sourceItems: [], ledgerItems: [], collection: [] };
  }
}

module.exports = { consultarConciliacao, diaDeInteiro, inteiroDeDia };
