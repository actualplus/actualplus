'use strict';
// @ts-check
//
// Depósitos do holerite nas contas off-budget `fgts` e `previdencia`: planejamento PURO (não toca
// SDK nem banco). Quem grava é `daemon/holerite-depositos.js`, num processo filho com o gate do SDK.
//
// Um lançamento de entrada por competência + tipo de folha: FGTS a recolher (conta `fgts`) e, por
// RUBRICA `previdencia`, o valor da rubrica na conta `previdencia` ligada àquele código. Quando essa
// conta tem `contrapartida > 0`, entra um item a mais na MESMA conta e data: a contribuição da
// patrocinadora (percentual da soma das rubricas da conta no holerite, limitado ao
// `contrapartidaTeto`, que vale por conta e holerite, e repartido entre as rubricas).
// Rubricas de contas diferentes nunca se somam num lançamento só. Cada lançamento leva a marca
// `imported_id` `holerite:<competência>:<tipo>:fgts`, `…:prev:<código>` ou `…:pat:<código>` (a
// contrapartida tem marca própria e nunca é lida como rubrica do participante); o que já está na
// conta com a marca conta como feito. Reimportar com valor diferente propõe um AJUSTE pela
// diferença, com marca própria (`…:aj:<n>:<valor-alvo>`, `n` = sequencial do ajuste), que também
// entra na soma — reaplicar não duplica. O sequencial distingue correções sucessivas: voltar a um
// valor já usado gera uma marca nova, então o worker não confunde com um ajuste já gravado.
//
// Conciliação: para cada competência + tipo, a conta entra no plano quando o holerite tem alvo novo
// ou quando já há lançamento da marca nela. O alvo é o valor do holerite corrigido — zero quando a
// rubrica de previdência sumiu, deixou de ser `previdencia`, mudou de conta ou a contrapartida foi
// desligada; e sem alvo (não estorna) quando o dado está ausente (FGTS nulo) ou a rubrica ainda
// espera a escolha da conta. "Inicial" é decidido
// pela EXISTÊNCIA de lançamentos com a marca, nunca pelo saldo líquido deles: depois de um estorno o
// saldo pode ser zero e a marca continua conhecida pelo worker, então a volta ao valor usa ajuste
// com ID novo, em vez de reaproveitar o lançamento original.
//
// Nada aqui vira saldo: o saldo real vem do extrato (lançamento manual no Actual). A defasagem do
// saldo é o tempo desde o último lançamento que NÃO veio do holerite.

const dates = require('../lib/dates.js');
const { payslipsOfMonth, balanceDate } = require('./holerite.js');
const { fromStatement, statementEmission, statementKeyOf } = require('./fgts-extrato.js');
const { counterpartByCode } = require('./holerite-contrapartida.js');

const MARK = 'holerite:';
const ADJUST = ':aj:';
const STALE_AFTER_DAYS = 90;
// Chave de um depósito lançado pelo extrato: data:tipo:competência:valor:ocorrência.
const STATEMENT_DEPOSIT_RE = /^\d{4}-\d{2}-\d{2}:deposito:(\d{4}-\d{2}):-?\d+:\d+$/;

/** Competência de um depósito já lançado pelo extrato do FGTS, ou null. @param {string|null|undefined} importedId */
function statementDepositCompetence(importedId) {
  if (!fromStatement(importedId)) return null;
  const key = statementKeyOf(importedId);
  return key ? STATEMENT_DEPOSIT_RE.exec(key)?.[1] ?? null : null;
}

/** @typedef {{date: string, amount: number, importedId?: string|null, notes?: string|null}} LedgerRow */

/** @param {string|null|undefined} id */
const fromPayslip = id => typeof id === 'string' && id.startsWith(MARK);

/** Código da rubrica numa marca da competência+tipo (`prev` ou `pat`), ou null.
 * @param {string} importedId @param {string} stem @param {'prev'|'pat'} kind */
const markCode = (importedId, stem, kind) => {
  const prefix = `${stem}:${kind}:`;
  if (!importedId.startsWith(prefix)) return null;
  const rest = importedId.slice(prefix.length);
  const cut = rest.indexOf(ADJUST);
  return (cut === -1 ? rest : rest.slice(0, cut)) || null;
};

/** Resolve a conta de cada rubrica e calcula a contrapartida por conta + holerite: o teto vale para
 * a soma das rubricas da conta e o total é repartido entre elas (mesma função da poupança na
 * folha). Código sem conta resolvida volta em `pending` para a escolha da prévia.
 * @param {Map<string, {descricao: string, valor: number}>} byCode
 * @param {(codigo: string) => any} pensionOf @param {Array<{id: string, rotulo: string}>} pensions */
function counterpartPlan(byCode, pensionOf, pensions) {
  /** @type {Map<string, any>} */ const accountOfCode = new Map();
  /** @type {Map<string, {conta: any, entries: Array<{codigo: string, valor: number}>}>} */ const byAccount = new Map();
  /** @type {Array<{codigo: string, descricao: string, valor: number}>} */ const pending = [];
  for (const [codigo, r] of byCode) {
    if (!pensions.length) continue;
    const conta = pensionOf(codigo);
    if (!conta) {
      pending.push({ codigo, descricao: r.descricao, valor: r.valor });
      continue;
    }
    accountOfCode.set(codigo, conta);
    const group = byAccount.get(conta.id) ?? { conta, entries: [] };
    group.entries.push({ codigo, valor: r.valor });
    byAccount.set(conta.id, group);
  }
  /** @type {Map<string, number>} */ const patByCode = new Map();
  for (const { conta, entries } of byAccount.values()) {
    for (const [codigo, amount] of counterpartByCode(entries, conta)) patByCode.set(`${conta.id}\n${codigo}`, amount);
  }
  return { accountOfCode, patByCode, pending };
}

/** Competências que o extrato do FGTS já lançou nesta conta: o extrato manda no valor e o holerite
 * não pode gravar o depósito de novo. @param {{id: string}|null} fgts
 * @param {(accountId: string) => LedgerRow[]} ledger */
function statementSettled(fgts, ledger) {
  /** @type {Set<string>} */ const comps = new Set();
  if (!fgts) return comps;
  for (const row of ledger(fgts.id)) {
    const comp = statementDepositCompetence(row.importedId);
    if (comp) comps.add(comp);
  }
  return comps;
}

/** Estorna rubricas já lançadas que o holerite corrigido não tem mais (ou que mudaram de conta):
 * alvo zero na conta do lançamento anterior. Sem escolha de conta na prévia, o alvo é desconhecido
 * e nada é estornado.
 * @param {{competencia: string, tipo: string, date: string, stem: string,
 *   byCode: Map<string, {descricao: string, valor: number}>, pensions: Array<{id: string, rotulo: string, papel?: string}>,
 *   pensionOf: (codigo: string) => {id: string, rotulo: string}|null,
 *   ledger: (accountId: string) => LedgerRow[], add: (base: any) => void}} ctx */
function retireRemoved({ competencia, tipo, date, stem, byCode, pensions, pensionOf, ledger, add }) {
  /** @type {Map<string, {conta: {id: string, rotulo: string}, codigo: string, kind: 'previdencia'|'contrapartida'}>} */
  const deposited = new Map();
  /** @type {Array<{kind: 'previdencia'|'contrapartida', mark: 'prev'|'pat'}>} */
  const marks = [{ kind: 'previdencia', mark: 'prev' }, { kind: 'contrapartida', mark: 'pat' }];
  for (const conta of pensions) for (const r of ledger(conta.id)) {
    for (const { kind, mark } of marks) {
      const codigo = markCode(r.importedId ?? '', stem, mark);
      if (codigo) deposited.set(`${conta.id}\n${kind}\n${codigo}`, { conta, codigo, kind });
    }
  }
  for (const { conta, codigo, kind } of deposited.values()) {
    if (byCode.has(codigo)) {
      const destino = pensionOf(codigo);
      if (!destino || destino.id === conta.id) continue;
    }
    add({ kind, competencia, tipo, codigo, descricao: codigo, accountId: conta.id, rotulo: conta.rotulo, date, amount: 0,
      importedId: `${stem}:${kind === 'contrapartida' ? 'pat' : 'prev'}:${codigo}`,
      notes: `Holerite ${competencia} ${tipo}: ${kind === 'contrapartida' ? 'contrapartida da patrocinadora' : 'previdência'} ${codigo} removida` });
  }
}

/**
 * @param {{doc: import('./holerite.js').PayslipDocument, month: string, contas: Array<{id: string, rotulo: string, papel?: string}>,
 *   links?: Record<string, string>, ledgerOf: (accountId: string) => LedgerRow[]}} input
 */
function planDeposits({ doc, month, contas, links = {}, ledgerOf }) {
  const fgts = contas.find(c => c.papel === 'fgts') ?? null;
  const pensions = contas.filter(c => c.papel === 'previdencia');
  const pensionById = new Map(pensions.map(c => [c.id, c]));
  /** Conta ligada ao código: a escolha da prévia, o vínculo salvo e, com uma só conta, ela. @param {string} codigo */
  const pensionOf = codigo => {
    for (const id of [links[codigo], doc.naturezas[codigo]?.conta]) if (id && pensionById.has(id)) return pensionById.get(id) ?? null;
    return pensions.length === 1 ? pensions[0] : null;
  };
  /** @type {Map<string, LedgerRow[]>} */ const ledgers = new Map();
  const ledger = (/** @type {string} */ id) => { if (!ledgers.has(id)) ledgers.set(id, ledgerOf(id)); return ledgers.get(id) ?? []; };

  /** Competências que o extrato do FGTS já lançou nesta conta: o extrato manda no valor e o
   * holerite não pode gravar o depósito de novo. Calculado uma vez, sob demanda.
   * @type {Set<string>|null} */ let statementComps = null;
  const settledByStatement = (/** @type {string} */ competencia) => {
    if (!fgts) return false;
    statementComps ??= statementSettled(fgts, ledger);
    return statementComps.has(competencia);
  };

  /** Sequencial do ajuste: distingue correções sucessivas da mesma marca (o alvo pode repetir) e mantém
   * a mesma marca numa nova tentativa da MESMA aplicação. @param {LedgerRow[]} rows @param {string} importedId */
  const nextAdjustSeq = (rows, importedId) => rows.reduce((max, r) => {
    const id = r.importedId ?? '';
    const m = id.startsWith(importedId + ADJUST) ? /^(\d+):/.exec(id.slice((importedId + ADJUST).length)) : null;
    return m ? Math.max(max, Number(m[1])) : max;
  }, 0) + 1;

  const items = [];
  /** @type {Array<{competencia: string, tipo: string, codigo: string, descricao: string, valor: number, options: Array<{id: string, rotulo: string}>}>} */
  const pending = [];
  /** @param {any} base */
  const add = base => {
    const target = base.amount;
    const rows = ledger(base.accountId);
    const marked = rows.filter(r => r.importedId === base.importedId
      || (r.importedId ?? '').startsWith(base.importedId + ADJUST));
    const current = marked.reduce((s, r) => s + r.amount, 0);
    const delta = target - current;
    if (target === 0 && delta === 0) return;
    // inicial é a AUSÊNCIA de lançamentos com a marca, não o saldo zerado por um estorno
    const action = delta === 0 ? 'skip' : marked.length === 0 ? 'add' : 'adjust';
    items.push({ ...base, current, delta, action,
      txImportedId: action === 'adjust' ? `${base.importedId}${ADJUST}${nextAdjustSeq(rows, base.importedId)}:${target}` : base.importedId });
  };

  for (const p of payslipsOfMonth(doc, month)) {
    const stem = `${MARK}${p.competencia}:${p.tipo}`;
    const date = balanceDate(p);
    const label = `${p.competencia} ${p.tipo}`;
    if (fgts && p.fgtsRecolher != null && !settledByStatement(p.competencia)) {
      add({ kind: 'fgts', competencia: p.competencia, tipo: p.tipo, accountId: fgts.id, rotulo: fgts.rotulo, date,
        amount: p.fgtsRecolher, importedId: `${stem}:fgts`, notes: `Holerite ${label}: FGTS` });
    }
    /** @type {Map<string, {descricao: string, valor: number}>} */ const byCode = new Map();
    for (const r of p.rubricas.filter(x => x.natureza === 'previdencia')) {
      const acc = byCode.get(r.codigo);
      byCode.set(r.codigo, { descricao: r.descricao, valor: (acc?.valor ?? 0) + r.valor });
    }
    const { accountOfCode, patByCode, pending: semConta } = counterpartPlan(byCode, pensionOf, pensions);
    for (const r of semConta) pending.push({ competencia: p.competencia, tipo: p.tipo, ...r,
      options: pensions.map(c => ({ id: c.id, rotulo: c.rotulo })) });
    for (const [codigo, r] of byCode) {
      const conta = accountOfCode.get(codigo);
      if (!conta) continue;
      add({ kind: 'previdencia', competencia: p.competencia, tipo: p.tipo, codigo, descricao: r.descricao, accountId: conta.id,
        rotulo: conta.rotulo, date, amount: r.valor, importedId: `${stem}:prev:${codigo}`, notes: `Holerite ${label}: previdência ${r.descricao}` });
      add({ kind: 'contrapartida', competencia: p.competencia, tipo: p.tipo, codigo, descricao: r.descricao, accountId: conta.id,
        rotulo: conta.rotulo, date, amount: patByCode.get(`${conta.id}\n${codigo}`) ?? 0, importedId: `${stem}:pat:${codigo}`,
        notes: `Holerite ${label}: contrapartida da patrocinadora ${r.descricao}` });
    }
    // Rubricas já lançadas que o holerite corrigido não tem mais (ou que mudaram de conta): alvo
    // zero na conta do lançamento anterior. Sem escolha de conta na prévia, o alvo é desconhecido
    // e nada é estornado; FGTS nulo segue sem dado (tratado acima).
    retireRemoved({ competencia: p.competencia, tipo: p.tipo, date, stem, byCode, pensions, pensionOf, ledger, add });
  }
  return { month, items, pending, hasTargets: Boolean(fgts) || pensions.length > 0, pensions: pensions.map(c => ({ id: c.id, rotulo: c.rotulo })) };
}

/**
 * Defasagem do saldo: `lastStatement` é o último ajuste que não veio do holerite. Num extrato do
 * FGTS vale a DATA DE EMISSÃO gravada na marca (`fgts-extrato:…`), não a data do lançamento; um
 * ajuste manual posterior continua contando pela própria data. Um extrato conciliado sem
 * movimentação não deixa marca: `recordedEmission` é a emissão guardada no registro próprio.
 * Passa de 90 dias, ou nunca houve, ⇒ `stale`.
 * @param {LedgerRow[]} ledger @param {string} today AAAA-MM-DD @param {string|null} [recordedEmission]
 */
function statementFreshness(ledger, today, recordedEmission = null) {
  const latest = (/** @type {LedgerRow[]} */ rows) => rows.map(r => r.date).sort().at(-1) ?? null;
  const lastEntry = latest(ledger);
  const manual = ledger.filter(r => !fromPayslip(r.importedId) && !fromStatement(r.importedId));
  const emissions = ledger.map(r => statementEmission(r.importedId)).filter((/** @type {string|null} */ d) => Boolean(d));
  const recorded = typeof recordedEmission === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(recordedEmission)
    ? recordedEmission : null;
  const lastStatement = [latest(manual), ...emissions, recorded].filter(Boolean).sort().at(-1) ?? null;
  const stale = lastStatement === null || dates.daysBetween(lastStatement, today) > STALE_AFTER_DAYS;
  return { lastEntry, lastStatement, stale };
}

module.exports = { MARK, STALE_AFTER_DAYS, planDeposits, statementFreshness, fromPayslip, statementDepositCompetence };
