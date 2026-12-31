'use strict';
// @ts-check
// Budget forecast data layer — historical analysis + hybrid monthly forecast.
// Called by email/budget-forecast.js (daemon pipeline) and tools/budget_analysis.js (CLI).

const {
  withDb,
  _budgetTxnSql,
  _transferExclusionSql,
  _brlAccountSql,
  _parseScheduleAmount,
  scheduleCategory,
} = require('./db.js');
const {
  _fetchKnownCashTimeline,
  _expandEventParts,
  expandSchedule,
  _toMoInt,
  UNALLOCATED_CASH_CATEGORY_ID,
  UNALLOCATED_CASH_CATEGORY,
} = require('./cash-events.js');

const UNALLOCATED_INCOME_CATEGORY_ID = '__forecast_unallocated_income__';
const { scheduledAportesForMonth, aporteTargets } = require('./aportes.js');
const { classifyEntry, aberturaSql, resolveAporteCategoryIds } = require('./classificacao.js');
const { resolveCategories } = require('./categories.js');
const { resolveAccounts } = require('./accounts.js');
const {
  fetchAporteFlow, fetchFlowRows, fetchTransferItems, summarizeFlows,
} = require('./fluxo.js');
const dates  = require('../lib/dates.js');
const { pillarLabel } = require('../lib/format-shared.js');
const { sortByLabel } = require('../web/transacoes-model.js');
const { defaultFor } = require('../config/config-schema.js');
const {
  readBudgetMode,
  readRawAllocations,
  readAllocationStats,
  isLegacyTrackingDatabase,
} = require('./budget-semantics.js');
const config = require('../config/config.js');

/**
 * Acrescenta o grupo da categoria sintética só se o nome ainda não existe em
 * `expGrps`: as agregações por `grp` somariam duas entradas iguais em dobro.
 * @param {{ grp: string, gsort: number }[]} expGrps
 * @param {{ grp: string, gsort: number }} category
 */
function _addExpenseGroupOnce(expGrps, category) {
  if (expGrps.some(({ grp }) => grp === category.grp)) return;
  expGrps.push({ grp: category.grp, gsort: category.gsort });
}

/**
 * Categoria sintética "Sem categoria" — despesa e receita em linhas próprias.
 * @param {string} id @param {0|1} isIncome @returns {object}
 */
function _unallocatedCategory(id, isIncome) {
  return {
    id, cat: UNALLOCATED_CASH_CATEGORY, grp: UNALLOCATED_CASH_CATEGORY,
    is_income: isIncome, gsort: Number.MAX_SAFE_INTEGER, csort: 0,
  };
}

/**
 * Categorias sintéticas "Sem categoria" (despesa e receita). Elas carregam o
 * ajuste realizado do mês em curso e eventos conhecidos sem categoria visível,
 * mas não têm série histórica de recorrência: o ajuste é conciliação pontual e
 * não pode virar base do estimador dos meses seguintes.
 * @param {{id: string}} c
 */
function _isSyntheticUnallocated(c) {
  return c.id === UNALLOCATED_CASH_CATEGORY_ID || c.id === UNALLOCATED_INCOME_CATEGORY_ID;
}

const MONTH_ABR = ['', 'Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
// Investimentos/Reserva vivem no grupo técnico Xfers (fora de expCats/expGrps
// de propósito, ver _compute) e chegam aqui via data.investSavCats. Na grade
// mês a mês eles contam como saída de caixa e caem nos buckets Ramit inv/res,
// igual ao Big 4 projetado.
const FC_BUCKET_ORDER = ['fixos', 'guilt', 'res', 'inv', 'outros'];

// Limiares que separam categoria "regular" (mediana) de "esporádica" (run rate)
// em _buildCatData. A janela mínima existe porque densidade sozinha não distingue
// uma categoria nova e genuinamente mensal de uma ocorrência única: ambas dão
// 100% de meses ativos, e só o tamanho da janela diz se há evidência de
// recorrência. Custo fixo recorrente de verdade costuma ter agendamento no
// Actual e nem chega aqui (`isDriven` tem precedência).
const MIN_JANELA_REGULAR = 4;
const MIN_DENSIDADE_REGULAR = 0.5;
// Receita fora de `categorias.receitaRecorrente` exige muito mais: projetar uma
// entrada que não volta superestima o caixa, e 3 de 5 meses não é salário.
const MIN_JANELA_RECEITA_AVULSA = 9;
const MIN_DENSIDADE_RECEITA_AVULSA = 0.8;

/**
 * IDs das categorias de `categorias.receitaRecorrente`: por ID (categoria ou
 * grupo) quando a configuração tem um, por nome quando é só texto.
 * @param {any} db @returns {Set<string>}
 */
function _recurringIncomeIds(db) {
  const porRef = db.prepare(`SELECT id FROM categories WHERE tombstone = 0
    AND (id = @id OR cat_group = @grupo OR name = @nome)`);
  const { recurringIncomeRefs } = resolveCategories(db, config.actualBudget);
  return new Set(recurringIncomeRefs.flatMap(ref => porRef.all({
    id: ref.id && ref.tipo !== 'grupo' ? ref.id : null,
    grupo: ref.id && ref.tipo === 'grupo' ? ref.id : null,
    nome: ref.id ? null : ref.name,
  }).map((/** @type {{id: string}} */ row) => row.id)));
}

/**
 * Se a categoria tem histórico suficiente para a mediana valer como valor mensal.
 * @param {{janela: number[], avulsa: boolean, minJanela: number, minDensidade: number}} args
 * @returns {boolean}
 */
function _isRegular({ janela, avulsa, minJanela, minDensidade }) {
  const meses = avulsa ? MIN_JANELA_RECEITA_AVULSA : minJanela;
  const densidade = avulsa ? MIN_DENSIDADE_RECEITA_AVULSA : minDensidade;
  return janela.length >= meses
    && janela.filter(v => v !== 0).length / janela.length >= densidade;
}

/**
 * Median of an array of numbers.
 * @param {number[]} arr
 * @returns {number}
 */
function median(arr) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 !== 0 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
}

/**
 * @param {number} estimate
 * @param {number} known
 * @returns {number}
 */
function _coverEstimate(estimate, known) {
  const covered = Math.max(0, known);
  const remainder = Math.max(0, estimate - covered);
  return known + remainder;
}

/** 1.4826 × desvio absoluto mediano: a dispersão que um mês atípico não domina.
 * @param {number[]} values */
function _robustSigma(values) {
  if (!values.length) return 0;
  const center = median(values);
  return Math.round(1.4826 * median(values.map(v => Math.abs(v - center))));
}

/**
 * Quanto de cada mês projetado já é FATO: o realizado do mês em andamento e o
 * lançamento futuro que já está no razão. É o piso de quem simula um corte na
 * categoria — acima dele é estimativa, abaixo não se desfaz num cenário.
 * @param {Record<number, number>} fc @param {Record<number, number>} realized
 * @param {Record<number, number>} known
 * @returns {Record<number, number>}
 */
function _factFloor(fc, realized, known) {
  const floor = /** @type {Record<number, number>} */ ({});
  for (const [key, value] of Object.entries(fc)) {
    const mo = Number(key);
    const fact = (realized[mo] || 0) + (known[mo] || 0);
    floor[mo] = value <= 0 ? value : Math.min(value, Math.max(0, fact));
  }
  return floor;
}

/** O que o cenário da Projeção lê de uma categoria da grade: a guiada por agenda
 * não se ajusta por valor (muda-se o agendamento), e `floor` é o fato de cada mês.
 * @param {{isDriven?: boolean, fcFloor?: Record<number, number>}|undefined} cd @param {number[]} fcMonths */
function _scenarioFields(cd, fcMonths) {
  return { driven: Boolean(cd?.isDriven), floor: fcMonths.map((ym) => cd?.fcFloor?.[ym] ?? 0) };
}

/**
 * Estimativa de um mês tirada só do histórico da categoria (fora de agendamento
 * e de cadência ligada): o mesmo mês do ano anterior quando a sazonalidade existe,
 * senão a mediana (regular) ou o run rate (esporádica).
 *
 * Receita esporádica (ver `_isRegular`) não tem estimativa histórica. Para despesa,
 * distribuir o total realizado pelo ano é conservador (o gasto pode voltar); para
 * receita é otimista — projeta todo mês, como certa, uma entrada que depende de um
 * evento (diária de viagem, depósito avulso). Ela só entra agendada ou orçada.
 * @param {{isInc: boolean, regular: boolean, med: number, sazonalValue: number|undefined}} args
 * @returns {{v: number, fonte: string}}
 */
function _historicalEstimate({ isInc, regular, med, sazonalValue }) {
  if (isInc && !regular) return { v: 0, fonte: 'zero' };
  if (sazonalValue !== undefined) return { v: sazonalValue, fonte: 'sazonal' };
  return { v: med, fonte: regular ? 'mediana' : 'runrate' };
}

/**
 * A categoria de cada pilar que recebe o razão da CONTA (nome vivo; '' quando a
 * conta sumiu). Uma só: o fluxo da conta é o do pilar inteiro, e repeti-lo por
 * categoria contaria o aporte duas vezes. Serve só ao razão: classificação,
 * realizado e exclusões usam todos os IDs resolvidos.
 * @param {any} db
 * @param {Record<string, unknown>} catById
 * @param {{investment: string[], savings: string[]}} aportes
 * @returns {Array<[string, string]>} [id da categoria, nome da conta]
 */
function _aporteCategoryAccounts(db, catById, aportes) {
  const contas = resolveAccounts(db, config.actualBudget);
  return [
    { ids: aportes.investment, conta: contas.investmentName },
    { ids: aportes.savings, conta: contas.savingsName },
  ].flatMap(({ ids, conta }) => {
    const id = ids.find(candidate => catById[candidate]);
    return id ? [/** @type {[string, string]} */ ([id, conta || ''])] : [];
  });
}

/**
 * Aporte líquido de Investimentos e Reserva por mês, da CONTA de cada pilar
 * (`fetchAporteFlow`, a fonte do Plano e de Relatórios), no formato do razão
 * (aporte = débito). O histórico por categoria usa `_budgetTxnSql`, que descarta
 * transferência vinculada — e o aporte é justamente o lado do orçamento de uma
 * transferência vinculada: sem isto, o aporte já feito no mês sumia da Projeção.
 * Pilar sem conta fica de fora (a série por categoria continua valendo), nunca
 * vira zero.
 * @param {any} db
 * @param {Array<[string, string]>} aporteCats  de `_aporteCategoryAccounts`
 * @param {Date} histStart  1º dia do histórico
 * @param {Date} histEnd    corte exclusivo
 * @returns {Map<string, Record<number, number>>} id da categoria → YYYYMM → centavos
 */
function _aporteLedgerByCategory(db, aporteCats, histStart, histEnd) {
  const idByName = new Map([...resolveAccounts(db, config.actualBudget).nameById]
    .map(([id, name]) => [name, id]));
  const out = new Map();
  for (const [catId, acctName] of aporteCats) {
    if (!acctName) continue;
    const id = idByName.get(acctName);
    if (!id) continue;
    const account = { id, name: acctName };
    const byMonth = /** @type {Record<number, number>} */ ({});
    let available = true;
    for (let d = new Date(histStart.getFullYear(), histStart.getMonth(), 1); d < histEnd;
      d = new Date(d.getFullYear(), d.getMonth() + 1, 1)) {
      const next = new Date(d.getFullYear(), d.getMonth() + 1, 1);
      const flow = fetchAporteFlow(db, account, {
        from: dates.abDateInt(d),
        to: dates.abDateInt(next < histEnd ? next : histEnd),
      });
      if (!flow.available) { available = false; break; }
      if (flow.netContribution !== 0) byMonth[_toMoInt(d)] = -flow.netContribution;
    }
    if (available) out.set(catId, byMonth);
  }
  return out;
}

/**
 * Histórico por categoria e mês (razão, com sinal) e o 1º mês com dado. As
 * categorias de aporte somam o fluxo da CONTA (`_aporteLedgerByCategory`) ao
 * histórico da categoria (`_budgetTxnSql`): o aporte vinculado não está no segundo,
 * e o lançamento sem vínculo (ou a série inteira, quando a conta não está
 * disponível) não está no primeiro. Sobrescrever em vez de somar descartava as
 * despesas ordinárias e o lançamento sem vínculo da categoria.
 * @param {Array<{cat_id: string, month: number, total: number}>} histRows
 * @param {Record<string, object>} catById
 * @param {Map<string, Record<number, number>>} aporteLedger
 */
function _histActualByCategory(histRows, catById, aporteLedger) {
  // 1º mês em que a base tem qualquer lançamento. Mês anterior a isso não é
  // "gastou zero", é "não havia orçamento ainda" — distinção que a sazonalidade
  // precisa fazer para não projetar zero por ausência de registro.
  let primeiroMesComDados = Infinity;
  const histActual = /** @type {Record<string, Record<number, number>>} */ ({});
  for (const r of histRows) {
    if (!catById[r.cat_id]) continue;
    if (r.month < primeiroMesComDados) primeiroMesComDados = r.month;
    if (!histActual[r.cat_id]) histActual[r.cat_id] = {};
    histActual[r.cat_id][r.month] = r.total;
  }
  for (const [catId, byMonth] of aporteLedger) {
    if (!histActual[catId]) histActual[catId] = {};
    for (const [month, total] of Object.entries(byMonth)) {
      const mo = Number(month);
      histActual[catId][mo] = (histActual[catId][mo] || 0) + total;
      if (mo < primeiroMesComDados) primeiroMesComDados = mo;
    }
  }
  return { histActual, primeiroMesComDados };
}

/**
 * Aporte/resgate realizado no mês em curso para o pilar.
 *
 * O ledger da conta só vê transferência vinculada. O débito sem vínculo numa
 * categoria de aporte, em qualquer grupo, é aporte e não entra no fluxo
 * operacional: sem o histórico, o resíduo de caixa o contava de novo como
 * Transferências e o aporte baixava o caixa duas vezes.
 * @param {Array<{cat_id: string, month: number, total: number}>} histRows
 * @param {Map<string, Record<number, number>>} aporteLedger
 * @param {Set<string>} pillarCatIds  categorias de aporte que a grade mostra; a
 *   oculta não está no pilar e segue em Transferências
 * @param {number} currentMo
 * @returns {number} centavos, sinal do razão (aporte negativo)
 */
function _aporteRealized(histRows, aporteLedger, pillarCatIds, currentMo) {
  let realizado = 0;
  for (const byMonth of aporteLedger.values()) realizado += byMonth[currentMo] || 0;
  for (const row of histRows) {
    if (row.month === currentMo && pillarCatIds.has(row.cat_id)) realizado += row.total;
  }
  return realizado;
}

/**
 * Classe única de um evento conhecido. Veio pronta da timeline (`classifyEntry`,
 * pelo ID real da categoria); evento sem ela é classificado aqui com os mesmos
 * campos. `catId` pode ser o balde sintético de categoria oculta, por isso
 * `sourceCatId` tem prioridade.
 * @param {{classe?: string, transfer?: boolean, catId?: string|null, sourceCatId?: string|null,
 *   isIncome?: number|null}} event
 * @param {Set<string>} aporteCatIds
 * @returns {'abertura'|'aporte'|'transferencia'|'receita'|'despesa'}
 */
function _eventClass(event, aporteCatIds) {
  return /** @type {'abertura'|'aporte'|'transferencia'|'receita'|'despesa'} */ (
    event.classe ?? classifyEntry({
      categoryId: event.sourceCatId ?? event.catId, isIncome: event.isIncome,
      transfer: event.transfer === true, aporteCatIds,
    }));
}

/**
 * Evento conhecido que é TRANSFERÊNCIA (empréstimo, amortização, capital de
 * parcela): move o caixa sem ser receita, despesa nem aporte.
 * @param {{classe?: string, transfer?: boolean, catId?: string|null, sourceCatId?: string|null,
 *   isIncome?: number|null}} event
 * @param {Set<string>} aporteCatIds
 */
function _isTransferEvent(event, aporteCatIds) {
  return _eventClass(event, aporteCatIds) === 'transferencia';
}

/**
 * IDs das categorias de aporte do payload (Investimentos e Reserva).
 * @param {{investSavCats?: Array<{id: string}>}} data
 * @returns {string[]}
 */
function _aporteIds(data) {
  return (data.investSavCats || []).map((c) => c.id);
}

/** Categoria e valor de um agendamento: um fato por parte quando a regra divide o pagamento.
 * `categoryId` é o real; `catId` é o da grade (oculta cai no balde sintético).
 * @param {any} row @returns {Array<{catId: string|null, categoryId: string|null, amount: number}>} */
function _scheduleRowFacts(row) {
  const amount = _parseScheduleAmount(row._amount);
  if (row.partsFor) {
    return row.partsFor(amount).map(part => ({ catId: part.catId, categoryId: part.sourceCatId, amount: part.amount }));
  }
  const categoryId = scheduleCategory(row._actions);
  return [{ catId: row.catId || categoryId, categoryId, amount }];
}

/**
 * @typedef {{date: string, label: string|null, amount: number, scheduled: boolean}} TransferItem
 */

/**
 * Distribui os fatos conhecidos (agendamento e lançamento futuro) entre as
 * categorias da grade e a linha Transferências.
 * @param {{knownEvents: any[], schedRows: any[], catById: Record<string, any>,
 *   aporteCatIds: Set<string>, fcEnd: Date, fcSet: Set<number>, isLiveWindow: boolean,
 *   estimatorSet?: Set<number>, labelOf?: (event: any) => string|null}} args
 *   estimatorSet: meses cujas agendas decidem se a categoria é guiada por agenda.
 */
function _routeKnownEvents({ knownEvents, schedRows, catById, aporteCatIds, fcEnd, fcSet,
  isLiveWindow, estimatorSet = fcSet, labelOf = () => null }) {
  // Os eventos conhecidos já aplicam o perímetro de caixa e a atribuição de
  // pagamentos a ocorrências.
  const schedAmt      = /** @type {Record<string, Record<number, number>>} */ ({});
  const knownAmt      = /** @type {Record<string, Record<number, number>>} */ ({});
  const transferencias = /** @type {Record<number, number>} */ ({});
  const transferenciasItens = /** @type {Record<number, TransferItem[]>} */ ({});
  const todayIso = dates.isoDate(new Date());
  const scheduleDriven = new Set();
  for (const r of schedRows) {
    const occ = expandSchedule(r._date, r.next_date, fcEnd, estimatorSet);
    if (!occ.length) continue;
    for (const { catId } of _scheduleRowFacts(r)) {
      if (catId && catById[catId]) scheduleDriven.add(catId);
    }
  }
  if (!isLiveWindow) {
    // Explicit historical cutoffs power the backtest. Future transactions would
    // leak the answer; retain the existing schedule estimator over eligible rows.
    for (const row of schedRows) {
      const months = expandSchedule(row._date, row.next_date, fcEnd, fcSet);
      for (const { catId, amount } of _scheduleRowFacts(row)) {
        if (!catId || !catById[catId]) continue;
        const normalized = catById[catId].is_income ? amount : -amount;
        for (const mo of months) {
          if (!schedAmt[catId]) schedAmt[catId] = {};
          schedAmt[catId][mo] = (schedAmt[catId][mo] || 0) + normalized;
        }
      }
    }
    return { schedAmt, knownAmt, scheduleDriven, transferencias, transferenciasItens };
  }
  for (const event of knownEvents) {
    const mo = _toMoInt(dates.parseIso(event.date));
    if (!fcSet.has(mo)) continue;
    const classe = _eventClass(event, aporteCatIds);
    // Categoria oculta/sem categoria mantém a natureza: receita oculta não pode
    // cair no balde sintético de despesa e virar despesa negativa.
    const targetCatId = event.catId === UNALLOCATED_CASH_CATEGORY_ID && classe === 'receita'
      && catById[UNALLOCATED_INCOME_CATEGORY_ID]
      ? UNALLOCATED_INCOME_CATEGORY_ID : event.catId;
    // Caixa conhecido fora das categorias da grade (transferência, ou categoria
    // que a grade não lista) vai para a linha própria: fora dela, o Caixa no
    // fechamento deixaria de ver o dinheiro.
    if (classe === 'transferencia' || !targetCatId || !catById[targetCatId]) {
      transferencias[mo] = (transferencias[mo] || 0) + event.amount;
      (transferenciasItens[mo] ||= []).push({
        date: event.date, label: labelOf(event), amount: event.amount,
        scheduled: event.kind === 'schedule' || event.date > todayIso,
      });
      continue;
    }
    const normalized = catById[targetCatId].is_income ? event.amount : -event.amount;
    // Não alocado é sempre ajuste exato, inclusive quando nasceu de schedule:
    // sem uma categoria histórica não existe estimador que ele possa dirigir.
    const target = targetCatId === UNALLOCATED_CASH_CATEGORY_ID
      || targetCatId === UNALLOCATED_INCOME_CATEGORY_ID
      ? knownAmt
      : (event.kind === 'schedule' || event.scheduleId ? schedAmt : knownAmt);
    if (!target[targetCatId]) target[targetCatId] = {};
    target[targetCatId][mo] = (target[targetCatId][mo] || 0) + normalized;
  }
  return { schedAmt, knownAmt, scheduleDriven, transferencias, transferenciasItens };
}

/**
 * Diferença entre o realizado operacional canônico (`fetchFlowRows`, já
 * classificado) e o que o catálogo visível contabiliza, no mês em andamento até
 * ontem. É a despesa (ou receita) de categoria oculta e de lançamento sem
 * categoria: caixa real que não pode virar Transferências nem desaparecer do
 * resultado. Abertura e aporte não entram dos dois lados: a primeira é
 * patrimonial, o segundo tem pilar próprio.
 * @param {any} db
 * @param {{histRows: Array<{cat_id: string, month: number, total: number}>,
 *   catById: Record<string, any>, aporteCatIds: Set<string>, currentMo: number,
 *   histEndInt: number, openAccountSql?: string}} args
 * @returns {{income: number, expense: number}} centavos, sinal do razão (receita
 *   positiva, despesa negativa), cada um já líquido do que o catálogo visível
 *   contabiliza
 */
function _realizedUnallocatedAdjustment(db, { histRows, catById, aporteCatIds, currentMo,
  histEndInt, openAccountSql = '' }) {
  const from = currentMo * 100 + 1;
  // Mesmo perímetro de contas da leitura de caixa da Projeção: conta fechada
  // não entra. Sem isto, a despesa de uma conta fechada virava despesa
  // realizada e o resíduo de `_realizedTransfers` criava a transferência par.
  const rows = fetchFlowRows(db, {
    from, to: histEndInt, openAccountsOnly: openAccountSql !== '', aporteCatIds,
  }).filter(row => row.classe === 'receita' || row.classe === 'despesa');
  const totals = summarizeFlows(rows);
  // Receita e despesa são reconciliadas em separado: somadas, a receita oculta
  // abateria a despesa oculta e a primeira viraria despesa negativa.
  const visible = { income: 0, expense: 0 };
  for (const row of histRows) {
    const category = catById[row.cat_id];
    if (row.month !== currentMo || !category) continue;
    const classe = classifyEntry({
      categoryId: row.cat_id, isIncome: category.is_income, aporteCatIds,
    });
    if (classe !== 'receita' && classe !== 'despesa') continue;
    visible[classe === 'receita' ? 'income' : 'expense'] += row.total;
  }
  return {
    income: totals.receita - visible.income,
    expense: -totals.despesa - visible.expense,
  };
}

/**
 * Categorias sintéticas que recebem o ajuste realizado — despesa e receita em
 * linhas separadas, nunca uma abatendo a outra. O total segue o sinal do razão
 * (despesa negativa), que `_buildCatData` converte para o sinal da grade.
 * @param {{income: number, expense: number}} adjustment
 * @returns {Array<{category: object, total: number}>}
 */
function _adjustmentCategories({ income, expense }) {
  const out = [];
  if (expense !== 0) {
    out.push({ category: _unallocatedCategory(UNALLOCATED_CASH_CATEGORY_ID, 0), total: expense });
  }
  if (income !== 0) {
    out.push({ category: _unallocatedCategory(UNALLOCATED_INCOME_CATEGORY_ID, 1), total: income });
  }
  return out;
}

/**
 * Saldo inicial das contas abertas no mês em andamento, até hoje, no perímetro do
 * caixa: soma à base da Projeção para o caixa projetado fechar.
 * @param {any} db
 * @param {{currentMo: number|null, histEndInt: number, openAccountSql: string}} args
 * @returns {number} centavos, com sinal
 */
function _openingOfMonth(db, { currentMo, histEndInt, openAccountSql }) {
  if (currentMo === null) return 0;
  return db.prepare(`
    SELECT COALESCE(SUM(t.amount), 0) AS total
    FROM transactions t
    JOIN accounts a ON a.id = t.acct
    WHERE t.tombstone = 0 AND (t.isParent IS NULL OR t.isParent = 0)
      AND a.tombstone = 0 ${openAccountSql} AND a.offbudget = 0
      AND ${_brlAccountSql('a')} AND ${aberturaSql(db)}
      AND t.date >= ? AND t.date <= ?
  `).get(currentMo * 100 + 1, histEndInt).total;
}

/**
 * Transferência REALIZADA no mês em andamento, até hoje: a variação medida do
 * caixa (perímetro de `fetchCashOpeningBalance`) menos o realizado operacional
 * classificado — inclusive despesa de categoria oculta e lançamento sem
 * categoria, que o catálogo visível não tem — menos os lançamentos de hoje que
 * a timeline entrega como evento e menos o aporte/resgate já no pilar. É o
 * empréstimo recebido, a amortização e a abertura patrimonial: o que mudou o
 * saldo sem virar receita, despesa ou aporte. Hoje entra porque a timeline
 * descarta Xfers sem vínculo, e o empréstimo lançado assim hoje não caberia em
 * lugar nenhum.
 * @param {any} db
 * @param {{knownEvents: any[], currentMo: number, histEndInt: number,
 *   openAccountSql: string, aporteRealized?: number}} args
 * @returns {number} centavos, com sinal
 */
function _realizedTransfers(db, { knownEvents, currentMo, histEndInt, openAccountSql,
  aporteRealized = 0 }) {
  const row = db.prepare(`
    SELECT COALESCE(SUM(t.amount), 0) AS cash
    FROM transactions t
    JOIN accounts a ON a.id = t.acct
    WHERE t.tombstone = 0 AND (t.isParent IS NULL OR t.isParent = 0)
      AND a.tombstone = 0 ${openAccountSql} AND a.offbudget = 0
      AND ${_brlAccountSql('a')}
      AND t.date >= ? AND t.date <= ?
  `).get(currentMo * 100 + 1, histEndInt);
  const totals = summarizeFlows(fetchFlowRows(db, {
    from: currentMo * 100 + 1, to: histEndInt, openAccountsOnly: openAccountSql !== '',
  }));
  // A abertura não é transferência: entra na base de caixa (`data.aberturaNoMes`).
  const opening = _openingOfMonth(db, { currentMo, histEndInt, openAccountSql });
  const categorized = totals.receita - totals.despesa;
  const todayIso = dates.isoDate(dates.parseAbDate(histEndInt));
  const todayEvents = knownEvents
    .filter(event => event.kind === 'future-transaction' && event.date === todayIso)
    .reduce((sum, event) => sum + event.amount, 0);
  // Aporte vinculado não está em `fetchFlowRows` (`_budgetTxnSql` descarta a
  // transferência) e já é contado no pilar: deixá-lo no resíduo o descontaria
  // duas vezes da variação de caixa.
  return (row ? row.cash : 0) - opening - categorized - todayEvents - aporteRealized;
}

/**
 * Soma a transferência realizada do mês em andamento ao total e à composição dele.
 * O lançamento de hoje que a timeline entrega como evento já está na composição.
 * @param {any} db
 * @param {{transferencias: Record<number, number>,
 *   transferenciasItens: Record<number, TransferItem[]>, knownEvents: any[],
 *   currentMo: number, histEndInt: number, openAccountSql: string,
 *   aporteCats: Array<[string, string]>, pillarCatIds: Set<string>,
 *   aporteRealized: number}} args
 */
function _addRealizedTransfers(db, { transferencias, transferenciasItens, knownEvents,
  currentMo, histEndInt, openAccountSql, aporteCats, pillarCatIds, aporteRealized }) {
  transferencias[currentMo] = (transferencias[currentMo] || 0) + _realizedTransfers(db, {
    knownEvents, currentMo, histEndInt, openAccountSql, aporteRealized,
  });
  const eventIds = new Set(knownEvents
    .filter(event => event.kind === 'future-transaction').map(event => event.id));
  // Base sem `accounts.closed` (export antigo) fica sem composição, não sem total.
  const rows = openAccountSql === '' ? [] : fetchTransferItems(db, {
    from: currentMo * 100 + 1, to: histEndInt,
    aporteAccounts: new Set(aporteCats.map(([, account]) => account).filter(Boolean)),
    pillarCatIds,
  });
  const realized = rows.filter(row => !eventIds.has(row.id)).map(row => ({
    date: dates.isoDate(dates.parseAbDate(row.date)), label: row.label, amount: row.amount,
    scheduled: false,
  }));
  transferenciasItens[currentMo] = [...realized, ...(transferenciasItens[currentMo] || [])]
    .sort((x, y) => x.date.localeCompare(y.date));
}

/**
 * Aporte AGENDADO de cada mês da janela projetada, indexado por YYYYMM. O piso
 * percentual entra depois, em `_computeBig4Forecast`, contra a receita do mês.
 * @param {any} db
 * @param {number[]} fcMonths
 * @returns {Record<number, {investment: number, savings: number}>}
 */
function _aporteScheduledByMonth(db, fcMonths) {
  /** @type {Record<number, {investment: number, savings: number}>} */
  const out = {};
  for (const ym of fcMonths) {
    const monthStr = Math.floor(ym / 100) + '-' + String(ym % 100).padStart(2, '0');
    const { investment, savings } = scheduledAportesForMonth(db, monthStr);
    out[ym] = { investment, savings };
  }
  return out;
}

/**
 * Parse YYYY-MM into a Date at the first day of the NEXT month (exclusive upper bound).
 * @param {string} monthStr  e.g. '2026-06'
 * @returns {Date}
 */
function _parseMonthBound(monthStr) {
  const [y, m] = monthStr.split('-').map(Number);
  return new Date(y, m, 1);
}

/**
 * Month label with two-digit year suffix, e.g. 202701 → 'Jan/27'.
 * @param {number} ym  YYYYMM integer
 * @returns {string}
 */
function _moLabelYear(ym) {
  return `${MONTH_ABR[ym % 100] || String(ym)}/${String(Math.floor(ym / 100) % 100).padStart(2, '0')}`;
}

/**
 * Divergências forecast × orçado restritas a meses COM orçamento.
 * Uma janela rolante que alcança um ano ainda não orçado inflaria todo delta
 * com o forecast integral desses meses. Filtro único, compartilhado pela web
 * (shapeForecastForWeb) e pelo email (§ Divergências) — mesmos números por
 * construção. catSummary segue cobrindo a janela cheia (usado pelo CLI).
 *
 * @param {{ fcMonths: number[],
 *           budgeted: Record<string, Record<number, number>>,
 *           budgetedMoSet?: Set<number>,
 *           expCats: Array<{id: string, cat: string, grp: string}>,
 *           catData: Record<string, {fc?: Record<number, number>, isDriven?: boolean}>,
 *           incFcHybrid: Record<number, number>,
 *           incFcBgt: Record<number, number> }} parts
 * @returns {{ divMonths: number[], divergences: object[], divergLabel: string,
 *             divTotals: {fcExp: number, bgtExp: number, fcInc: number, bgtInc: number},
 *             fcCrossesYear: boolean }}
 */
function computeForecastDivergences({ fcMonths, budgeted, budgetedMoSet, expCats, catData, incFcHybrid, incFcBgt }) {
  const coveredMonths = budgetedMoSet instanceof Set ? budgetedMoSet : new Set();
  if (!(budgetedMoSet instanceof Set)) {
    for (const perMonth of Object.values(budgeted || {})) {
      for (const mo of Object.keys(perMonth)) coveredMonths.add(Number(mo));
    }
  }
  const cmpMonths = fcMonths.filter(ym => coveredMonths.has(ym));
  const divMonths = cmpMonths.length > 0 ? cmpMonths : fcMonths;
  const fcCrossesYear = fcMonths.length > 0
    && Math.floor(fcMonths[0] / 100) !== Math.floor(fcMonths[fcMonths.length - 1] / 100);
  const divMoLabel = (/** @type {number} */ ym) =>
    fcCrossesYear ? _moLabelYear(ym) : (MONTH_ABR[ym % 100] || String(ym));
  const divergences = expCats.map(c => {
    const fcMap  = (catData[c.id] || {}).fc || {};
    const catBgt = (budgeted || {})[c.id] || {};
    const fcTotal  = divMonths.reduce((s, mo) => s + (fcMap[mo] || 0), 0);
    const bgtTotal = divMonths.reduce((s, mo) => s + (catBgt[mo] || 0), 0);
    return { id: c.id, cat: c.cat, grp: c.grp, fcTotal, bgtTotal,
             delta: fcTotal - bgtTotal, isDriven: (catData[c.id] || {}).isDriven || false };
  })
    .filter(d => d.fcTotal > 0 || d.bgtTotal > 0)
    .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
  const divergLabel = divMonths.length > 0
    ? (divMonths[0] === divMonths[divMonths.length - 1]
      ? divMoLabel(divMonths[0])
      : `${divMoLabel(divMonths[0])}–${divMoLabel(divMonths[divMonths.length - 1])}`)
    : '';
  const divTotals = {
    fcExp:  divergences.reduce((s, d) => s + d.fcTotal, 0),
    bgtExp: divergences.reduce((s, d) => s + d.bgtTotal, 0),
    fcInc:  divMonths.reduce((s, mo) => s + ((incFcHybrid || {})[mo] || 0), 0),
    bgtInc: divMonths.reduce((s, mo) => s + ((incFcBgt || {})[mo] || 0), 0),
  };
  return { divMonths, divergences, divergLabel, divTotals, fcCrossesYear };
}

/** @param {number} ym */
function _monthKey(ym) {
  return `${Math.floor(ym / 100)}-${String(ym % 100).padStart(2, '0')}`;
}

/**
 * Snapshot lookup accepts the Map produced by loadBudgetContext and plain
 * objects used by lightweight callers/tests. `null` is intentional: a missing
 * snapshot means unavailable funding, never zero funding.
 * @param {Map<string, object>|Record<string, object>|null|undefined} context
 * @param {number} ym
 * @returns {any|null}
 */
function _budgetSnapshotAt(context, ym) {
  if (!context) return null;
  const key = _monthKey(ym);
  return context.get?.(key) || context[key] || null;
}

/**
 * An available Envelope snapshot is not necessarily evidence that budgeting
 * had started: Actual can expose an empty structural month. Funding, however,
 * is real historical coverage even when there were no transactions yet.
 * Test every signal independently so opposite values cannot cancel out.
 * @param {any} snapshot
 */
function _hasEnvelopeFunding(snapshot) {
  if (snapshot?.mode !== 'envelope' || snapshot.available !== true) return false;
  const totals = snapshot.totals || {};
  if (['allocated', 'balance', 'toBudget', 'fromLastMonth', 'lastMonthOverspent', 'heldForNextMonth']
    .some(field => (totals[field] || 0) !== 0)) return true;
  return (snapshot.groups || []).some(group => (group.categories || []).some(category =>
    ['allocated', 'carriedIn', 'capacity', 'balance']
      .some(field => (category[field] || 0) !== 0)));
}

/**
 * Compare the reference month's projected expense by category with Envelope
 * capacity. Capacity is a stock, not a monthly flow: future SDK snapshots can
 * repeat the same carry-over, so only the live reference month may publish a
 * numeric funding diagnostic. Future months keep their behavioral forecast but
 * expose funding as unknown with an explicit reason.
 * @param {{fcMonths:number[], expCats:any[], investSavCats?:any[], catData:object,
 *   fundingReferenceMonth?:number|null,
 *   budgetContextByMonth?:Map<string, object>|Record<string, object>|null}} parts
 * @returns {{fundingByCategory:object, fundedExpenses:object, projectedExpenses:object,
 *   fundingGap:object, fundingCoveragePct:object, toBudget:object,
 *   fundingAvailable:object, fundingReason:object,
 *   fundingCarriedInByCategory:object, fundingAllocatedByCategory:object,
 *   fundingReferenceMonth:number|null, divergences:object[], divMonths:number[],
 *   divergLabel:string, divTotals:object}}
 */
function computeFundingDivergences({
  fcMonths,
  expCats,
  investSavCats = [],
  catData,
  budgetContextByMonth,
  fundingReferenceMonth = (fcMonths || [])[0] ?? null,
}) {
  const pool = [...(expCats || []), ...(investSavCats || [])];
  const fundingByCategory = /** @type {Record<string, Record<number, number|null>>} */ ({});
  const fundingCarriedInByCategory = /** @type {Record<string, Record<number, number|null>>} */ ({});
  const fundingAllocatedByCategory = /** @type {Record<string, Record<number, number|null>>} */ ({});
  const fundedExpenses = /** @type {Record<number, number|null>} */ ({});
  const projectedExpenses = /** @type {Record<number, number>} */ ({});
  const fundingGap = /** @type {Record<number, number|null>} */ ({});
  const fundingCoveragePct = /** @type {Record<number, number|null>} */ ({});
  const toBudget = /** @type {Record<number, number|null>} */ ({});
  const fundingAvailable = /** @type {Record<number, boolean>} */ ({});
  const fundingReason = /** @type {Record<number, string|null>} */ ({});

  for (const c of pool) {
    fundingByCategory[c.id] = {};
    fundingCarriedInByCategory[c.id] = {};
    fundingAllocatedByCategory[c.id] = {};
  }
  for (const ym of fcMonths || []) {
    const snapshot = _budgetSnapshotAt(budgetContextByMonth, ym);
    const isReference = fundingReferenceMonth != null && ym === fundingReferenceMonth;
    const snapshotAvailable = snapshot?.mode === 'envelope' && snapshot.available === true;
    const rawToBudget = snapshotAvailable && Number.isInteger(snapshot.totals?.toBudget)
      ? snapshot.totals.toBudget : null;
    toBudget[ym] = isReference ? rawToBudget : null;
    let reason = null;
    if (fundingReferenceMonth == null) reason = 'not_live_forecast';
    else if (!isReference) reason = ym > fundingReferenceMonth
      ? 'future_funding_not_defined' : 'outside_funding_reference_month';
    else if (!snapshotAvailable) reason = snapshot?.unavailableReason || 'snapshot_missing';
    else if (rawToBudget == null) reason = 'snapshot_invalid';
    else if (rawToBudget < 0) reason = 'envelope_overallocated';
    const available = reason == null;
    fundingAvailable[ym] = available;
    fundingReason[ym] = reason;
    const projected = pool.reduce((sum, c) => sum + (catData?.[c.id]?.fc?.[ym] || 0), 0);
    projectedExpenses[ym] = projected;
    if (!available) {
      fundedExpenses[ym] = null;
      fundingGap[ym] = null;
      fundingCoveragePct[ym] = null;
      for (const c of pool) {
        fundingByCategory[c.id][ym] = null;
        fundingCarriedInByCategory[c.id][ym] = null;
        fundingAllocatedByCategory[c.id][ym] = null;
      }
      continue;
    }
    const categories = new Map();
    for (const group of snapshot.groups || []) {
      if (group.isIncome || group.hidden) continue;
      for (const category of group.categories || []) categories.set(category.id, category);
    }
    const funded = pool.reduce((sum, c) => {
      const category = categories.get(c.id);
      const capacity = Number.isInteger(category?.capacity) ? category.capacity : null;
      fundingByCategory[c.id][ym] = capacity;
      fundingCarriedInByCategory[c.id][ym] = Number.isInteger(category?.carriedIn)
        ? category.carriedIn : null;
      fundingAllocatedByCategory[c.id][ym] = Number.isInteger(category?.allocated)
        ? category.allocated : null;
      return sum + (capacity ?? 0);
    }, 0);
    fundedExpenses[ym] = funded;
    fundingGap[ym] = projected - funded;
    fundingCoveragePct[ym] = projected > 0 ? Math.round(funded / projected * 10000) / 100 : null;
  }

  const divMonths = (fcMonths || []).filter(ym => fundingAvailable[ym]);
  const divergences = pool.map(c => {
    const forecastTotal = divMonths.reduce((sum, ym) => sum + (catData?.[c.id]?.fc?.[ym] || 0), 0);
    const fundingTotal = divMonths.reduce((sum, ym) => sum + (fundingByCategory[c.id]?.[ym] ?? 0), 0);
    return {
      id: c.id,
      cat: c.cat,
      grp: c.grp,
      forecastTotal,
      fundingTotal,
      gap: forecastTotal - fundingTotal,
      coveragePct: forecastTotal > 0 ? Math.round(fundingTotal / forecastTotal * 10000) / 100 : null,
      isDriven: Boolean(catData?.[c.id]?.isDriven),
    };
  }).filter(row => row.forecastTotal > 0 || row.fundingTotal !== 0)
    .sort((a, b) => Math.abs(b.gap) - Math.abs(a.gap));
  const divTotals = {
    forecast: divMonths.reduce((sum, ym) => sum + projectedExpenses[ym], 0),
    funded: divMonths.reduce((sum, ym) => sum + (fundedExpenses[ym] ?? 0), 0),
    gap: divMonths.reduce((sum, ym) => sum + (fundingGap[ym] ?? 0), 0),
  };
  const crossesYear = divMonths.length > 1 && Math.floor(divMonths[0] / 100) !== Math.floor(divMonths[divMonths.length - 1] / 100);
  const label = ym => crossesYear ? _moLabelYear(ym) : (MONTH_ABR[ym % 100] || String(ym));
  const divergLabel = divMonths.length
    ? (divMonths.length === 1 ? label(divMonths[0]) : `${label(divMonths[0])}–${label(divMonths[divMonths.length - 1])}`)
    : '';
  return {
    fundingByCategory, fundedExpenses, projectedExpenses, fundingGap,
    fundingCoveragePct, toBudget, fundingAvailable, fundingReason,
    fundingCarriedInByCategory, fundingAllocatedByCategory,
    fundingReferenceMonth, divergences, divMonths, divergLabel, divTotals,
  };
}

/**
 * Metadata-only signal for Tracking rows that overlap the Envelope projection
 * horizon. The rows remain untouched and are never loaded into planByCategory;
 * this only makes the transition visible to the user.
 * @param {any} db
 * @param {'tracking'|'envelope'} budgetMode
 * @param {number[]} fcMonths
 */
function _inactiveTrackingPlan(db, budgetMode, fcMonths) {
  if (budgetMode !== 'envelope' || !fcMonths.length) return null;
  const row = readAllocationStats(
    db, 'tracking', fcMonths[0], fcMonths[fcMonths.length - 1]);
  if (!row.exists || !row.rows || row.firstMonth == null || row.lastMonth == null) return null;
  return Object.freeze({
    preserved: true,
    firstMonth: _monthKey(row.firstMonth),
    lastMonth: _monthKey(row.lastMonth),
    months: row.months,
    rows: row.rows,
    reason: 'tracking_plan_inactive_in_envelope',
  });
}

/** Janela da Projeção emitida (página, e-mail, cenário, MCP e registro): o mês em
 * curso e os 12 meses completos seguintes, com 12 meses de histórico. */
const PAGE_WINDOW = Object.freeze({ horizonMonths: 13, nMonths: 12 });

/** Quantos meses do começo da janela ficam fora de totais, médias e comparações:
 * o mês em curso, só na janela viva da Projeção. Quem pede outra janela soma tudo.
 * @param {{horizonMonths?: number}} opts @param {boolean} isLiveWindow */
function _totalsStart(opts, isLiveWindow) {
  return isLiveWindow && opts.horizonMonths === PAGE_WINDOW.horizonMonths ? 1 : 0;
}

/** Os meses projetados e os que decidem o estimador de cada categoria. Na janela da
 * Projeção o 13º mês fica fora destes, para não trocar o estimador dos 12 anteriores;
 * nele, a ocorrência agendada substitui o histórico do próprio mês.
 * @param {{horizonMonths?: number, fcEnd?: string}} opts
 * @param {number[]} fcMonths @param {boolean} isLiveWindow */
function _monthSets(opts, fcMonths, isLiveWindow) {
  const fcSet = new Set(fcMonths);
  const extended = _totalsStart(opts, isLiveWindow) > 0 && !opts.fcEnd;
  const estimatorSet = extended
    ? new Set(fcMonths.slice(0, PAGE_WINDOW.horizonMonths - 1)) : fcSet;
  return { fcSet, estimatorSet };
}

/**
 * Janela de meses que o `_compute` usa: o teto histórico pedido (sem o corte
 * por falta de dados) e os meses de projeção. Pura de propósito — a página
 * Projeção precisa pedir os snapshots do orçamento antes de rodar o cálculo
 * completo, sem uma primeira passagem só para descobrir os meses.
 * @param {{ endMonth?: string, nMonths?: number, fcEnd?: string, horizonMonths?: number }} opts
 * @param {Date} [now] instante da janela viva (testes fixam; produção omite)
 * @returns {{histEnd: Date, histStart: Date, nMonths: number, histMonths: number[],
 *   requestedHistMonths: number[], fcMonths: number[], fcEnd: Date, isLiveWindow: boolean}}
 */
function forecastWindowMonths(opts = {}, now = new Date()) {
  const nMonthsOpt = typeof opts.nMonths === 'number' && opts.nMonths > 0 ? opts.nMonths : 6;
  // histEnd is the exclusive upper-bound date for historical transaction queries.
  // Default: today. On the 1st business day of July, new Date() = July 1, so
  // t.date < 20260701 correctly includes all of June. Explicit endMonth uses
  // first-of-next-month as the bound (e.g. '2026-06' → July 1).
  const histEnd = opts.endMonth ? _parseMonthBound(opts.endMonth) : new Date(now);

  // Default to year-to-date when no explicit endMonth is given (daemon pipeline),
  // so the email covers only the current calendar year. CLI callers with an
  // explicit endMonth — and the rolling-horizon web path — use nMonths months
  // back from that bound (YTD degenerates to a single partial month in January).
  const histStart = (opts.endMonth || opts.horizonMonths)
    ? new Date(histEnd.getFullYear(), histEnd.getMonth() - nMonthsOpt, 1)
    : new Date(histEnd.getFullYear(), 0, 1);

  // Effective month count derived from the actual window (may differ from nMonthsOpt
  // in year-to-date mode — e.g. a June run gives Jan–May = 5 months).
  const nMonths = Math.max(1,
    (histEnd.getFullYear() - histStart.getFullYear()) * 12
    + histEnd.getMonth() - histStart.getMonth(),
  );

  const fcEnd = opts.fcEnd
    ? _parseMonthBound(opts.fcEnd)
    : opts.horizonMonths
      ? new Date(histEnd.getFullYear(), histEnd.getMonth() + opts.horizonMonths, 0) // last day of the Nth month, may cross the year boundary
      : new Date(histEnd.getFullYear(), 11, 31); // Dec 31 of histEnd's year

  const histMonths = [];
  for (let i = 0; i < nMonths; i++) {
    histMonths.push(_toMoInt(new Date(histStart.getFullYear(), histStart.getMonth() + i, 1)));
  }

  const fcMonths = [];
  {
    let c = new Date(histEnd.getFullYear(), histEnd.getMonth(), 1);
    while (c <= fcEnd) {
      fcMonths.push(_toMoInt(c));
      c = new Date(c.getFullYear(), c.getMonth() + 1, 1);
    }
  }

  return {
    histEnd, histStart, nMonths, histMonths,
    // Keep the requested ceiling intact for loading Envelope snapshots. The
    // effective analytical window is trimmed only after every evidence source is
    // known; otherwise a transaction-led first pass could hide an earlier funded
    // month from the second pass through the SDK.
    requestedHistMonths: histMonths.slice(),
    fcMonths, fcEnd,
    // fcMonths[0] só é o mês em curso quando não há endMonth explícito — nesse
    // caso histEnd é "agora", não um corte histórico.
    isLiveWindow: !opts.endMonth,
  };
}

/** @param {any} db @param {number} histThroughInt @param {Date} timelineEnd */
function _forecastTimeline(db, histThroughInt, timelineEnd) {
  try {
    const timeline = _fetchKnownCashTimeline(db, {
      // A timeline começa depois do último dia realizado pela Projeção.
      todayInt: histThroughInt, endInclusiveInt: dates.abDateInt(timelineEnd),
    });
    return { knownEvents: _expandEventParts(timeline.events), schedRows: timeline.scheduleRows,
      eventNames: timeline.eventNames || new Map(), eventCounterparts: timeline.eventCounterparts || new Map(),
      timelineAvailable: true };
  } catch (err) {
    // Exportações antigas podem não ter o esquema necessário para aplicar o perímetro.
    const msg = String((typeof err === 'object' && err && 'message' in err && err.message) || err);
    const missingTimelineShape = /no such column: (?:s\.(?:id|_account)|a\.closed|t\.notes)/i.test(msg)
      || /no such table: payees/i.test(msg);
    if (!missingTimelineShape) throw err;
    return { knownEvents: [], schedRows: [], eventNames: new Map(), eventCounterparts: new Map(), timelineAvailable: false };
  }
}

/**
 * Core compute function. Must be called with an open better-sqlite3 Database handle.
 * @param {{ incluirDesvios?: boolean, endMonth?: string, nMonths?: number, fcEnd?: string, horizonMonths?: number, minJanelaRegular?: number, minDensidadeRegular?: number, semSazonalidade?: boolean, budgetMode?: 'tracking'|'envelope', budgetContextByMonth?: Map<string, object>|Record<string, object>|null }} opts
 * @param {object} db
 */
function _compute(opts, db) {
  const requestedBudgetMode = opts.budgetMode || readBudgetMode(db);
  // Exports before budgetType existed are structurally Tracking when they have
  // reflect_budgets only. Keep that compatibility at this boundary; a real
  // Envelope request never reads zero_budgets as a forecast plan.
  const budgetMode = !opts.budgetMode && requestedBudgetMode === 'envelope' && isLegacyTrackingDatabase(db)
    ? 'tracking' : requestedBudgetMode;
  const budgetContextByMonth = opts.budgetContextByMonth || null;
  const window = forecastWindowMonths(opts);
  const { histStart, histEnd, fcEnd, requestedHistMonths, fcMonths, isLiveWindow } = window;
  let { nMonths, histMonths } = window;
  // Limiares do regime regular, sobrescrevíveis. Existem como parâmetro para o
  // backtest poder pontuar configurações alternativas — sem isso, decidir podar
  // ou mexer no corte é troca de opinião, não de evidência.
  const minJanela = typeof opts.minJanelaRegular === 'number'
    ? opts.minJanelaRegular : MIN_JANELA_REGULAR;
  const minDensidade = typeof opts.minDensidadeRegular === 'number'
    ? opts.minDensidadeRegular : MIN_DENSIDADE_REGULAR;
  // Desliga a sazonalidade (volta ao run rate) — a outra alavanca que o backtest
  // precisa para comparar.
  const semSazonalidade = opts.semSazonalidade === true;

  const histStartInt = dates.abDateInt(histStart);
  const histEndInt   = dates.abDateInt(histEnd);
  const histThroughInt = dates.abDateInt(
    dates.parseIso(dates.addDays(dates.isoDate(histEnd), -1)));

  const { fcSet, estimatorSet } = _monthSets(opts, fcMonths, isLiveWindow);

  const currentMo     = isLiveWindow ? _toMoInt(histEnd) : null;
  // Só o mês em curso (`currentMo`) usa os dois.
  const daysInMonth   = new Date(histEnd.getFullYear(), histEnd.getMonth() + 1, 0).getDate();
  const daysRemaining = daysInMonth - histEnd.getDate() + 1;

  const moLabel  = (/** @type {number} */ ym) => MONTH_ABR[ym % 100] || String(ym);
  // Single-year windows keep the legacy "Jan–Dez 2026" format (email unchanged);
  // windows crossing a year boundary disambiguate each end as "Jul/26–Jun/27".
  const rangeLabel = (/** @type {number[]} */ arr) => {
    if (!arr.length) return '';
    const first = arr[0], last = arr[arr.length - 1];
    if (Math.floor(first / 100) !== Math.floor(last / 100)) {
      return `${_moLabelYear(first)}–${_moLabelYear(last)}`;
    }
    return `${moLabel(first)}–${moLabel(last)} ${Math.floor(first / 100)}`;
  };
  const fcLabel = fcMonths.length > 0 ? rangeLabel(fcMonths) : '(sem meses de forecast)';

  const xferExcl = _transferExclusionSql('g');
  // Some analytical fixtures and old exported databases predate accounts.closed.
  // Production Actual schemas have it; gate only the compatibility shape so the
  // canonical open-account predicate remains enforced whenever available.
  const accountColumns = new Set(db.prepare('PRAGMA table_info(accounts)').all().map(row => row.name));
  const openAccountSql = accountColumns.has('closed') ? 'AND a.closed = 0' : '';

  // ── 1. Category universe ──────────────────────────────────────────────────────
  const allCats = db.prepare(`
    SELECT c.id, c.name AS cat, g.name AS grp, g.is_income, g.sort_order AS gsort, c.sort_order AS csort
    FROM categories c
    JOIN category_groups g ON c.cat_group = g.id
    WHERE c.tombstone = 0 AND g.tombstone = 0
      AND c.hidden = 0 AND g.hidden = 0
      AND ${xferExcl}
    ORDER BY g.sort_order, c.sort_order
  `).all();
  const catById = Object.fromEntries(allCats.map(c => [c.id, c]));

  // ── Investimentos/Reserva: buscadas por ID em QUALQUER grupo ──────────────────
  // Xfers é excluído do universo acima de propósito (tabelas de despesa
  // operacional não devem contar transferência) — mas neste app as categorias de
  // investimento/reserva costumam viver dentro desse grupo (tracking budget: o
  // lado on-budget da transferência carrega a categoria), e podem estar num
  // grupo COMUM de despesas. Em ambos os casos o pilar é transferência: a
  // categoria sai de expCats/expGrps e entra em `investSavCats`. Sem isso, a
  // mesma contribuição aparecia na grade de aportes e no Resultado (despesa
  // operacional), ou o pilar nem era enxergado.
  const aportes = resolveAporteCategoryIds(db);
  const extraCatIds = new Set([...aportes.investment, ...aportes.savings]);
  const extraCats = [...extraCatIds].flatMap(id => db.prepare(`
      SELECT c.id, c.name AS cat, g.name AS grp, g.is_income, g.sort_order AS gsort, c.sort_order AS csort
      FROM categories c
      JOIN category_groups g ON c.cat_group = g.id
      WHERE c.tombstone = 0 AND g.tombstone = 0 AND c.hidden = 0 AND g.hidden = 0
        AND c.id = ?
    `).all(id));
  for (const row of extraCats) catById[row.id] = catById[row.id] || row;
  const expCats = allCats.filter(c => !c.is_income && !extraCatIds.has(c.id));
  const incCats = allCats.filter(c =>  c.is_income && !extraCatIds.has(c.id));
  const expGrps = [...new Map(expCats.map(c => [c.grp, { grp: c.grp, gsort: c.gsort }])).values()]
    .sort((a, b) => a.gsort - b.gsort);

  // ── 2. Historical actual per category per month ───────────────────────────────
  // starting_balance_flag fora: lançamento de abertura de conta não é fluxo, é a
  // posição inicial dela. Escapava por acidente enquanto a mediana de uma série
  // quase toda zerada dava 0; com o run rate acima ele passaria a projetar saldo
  // de abertura como receita recorrente.
  const histRows = db.prepare(`
    SELECT COALESCE(cm.transferId, t.category) AS cat_id,
           (t.date / 100) AS month,
           SUM(t.amount) AS total
    FROM transactions t
    JOIN accounts a ON a.id = t.acct
    LEFT JOIN category_mapping cm ON cm.id = t.category
    WHERE ${_budgetTxnSql(db)}
      AND a.tombstone = 0 ${openAccountSql} AND a.offbudget = 0
      AND ${_brlAccountSql('a')}
      AND (t.starting_balance_flag IS NULL OR t.starting_balance_flag = 0)
      AND t.date >= ? AND t.date < ?
    GROUP BY cat_id, month
  `).all(histStartInt, histEndInt);
  const aporteCats = _aporteCategoryAccounts(db, catById, aportes);
  const pillarCatIds = new Set([...extraCatIds].filter(id => catById[id]));
  // Ledger de aporte/resgate por categoria: alimenta `histActual` (e portanto
  // `aportesFc`) e o realizado que sai do resíduo de caixa.
  const aporteLedger = _aporteLedgerByCategory(db, aporteCats, histStart, histEnd);
  // Despesa/receita de categoria oculta ou sem categoria no mês em andamento:
  // entra como "Sem categoria" (mesmo balde sintético dos eventos conhecidos)
  // para que o resultado e a grade a vejam. Sem isso ela sumia da despesa e o
  // resíduo de caixa a apresentava como Transferências.
  if (currentMo !== null) {
    const adjustment = _realizedUnallocatedAdjustment(db, {
      histRows, catById, aporteCatIds: extraCatIds, currentMo, histEndInt, openAccountSql,
    });
    for (const { category, total } of _adjustmentCategories(adjustment)) {
      catById[category.id] = category;
      allCats.push(category);
      (category.is_income ? incCats : expCats).push(category);
      if (!category.is_income) _addExpenseGroupOnce(expGrps, category);
      histRows.push({ cat_id: category.id, month: currentMo, total });
    }
  }
  // 1º mês em que a base tem qualquer lançamento. Mês anterior a isso não é
  // "gastou zero", é "não havia orçamento ainda" — distinção que a sazonalidade
  // precisa fazer para não projetar zero por ausência de registro.
  const { histActual, primeiroMesComDados } = _histActualByCategory(histRows, catById,
    aporteLedger);

  // ── 3. Tracking plan, kept separate from Envelope funding ─────────────────────
  const allMonthsRange = [...requestedHistMonths, ...fcMonths];
  const planByCategory = /** @type {Record<string, Record<number, number>>} */ ({});
  // Cobertura pertence ao plano mensal no banco, não ao universo filtrado
  // que esta tela exibe. Categoria removida/oculta ainda prova que o usuário
  // definiu aquele mês no Actual.
  const budgetedMoSet = new Set();
  // Início do histórico é mais estrito que cobertura futura: linhas zeradas ou
  // órfãs são resíduos estruturais do Actual e não provam dado financeiro.
  const trackingHistoryMoSet = new Set();
  const legacyPlan = budgetMode === 'tracking';
  if (legacyPlan && allMonthsRange.length > 0) {
    const rbRows = readRawAllocations(
      db, budgetMode, allMonthsRange[0], allMonthsRange[allMonthsRange.length - 1])
      .map(row => ({ cat_id: row.category, month: row.month, bgt: row.amount }));
    for (const r of rbRows) {
      budgetedMoSet.add(r.month);
      if (!catById[r.cat_id]) continue;
      if (r.bgt !== 0) trackingHistoryMoSet.add(r.month);
      if (!planByCategory[r.cat_id]) planByCategory[r.cat_id] = {};
      planByCategory[r.cat_id][r.month] = r.bgt;
    }
  }
  // Snapshot availability is the only coverage signal in Envelope. A missing
  // month remains unavailable; it must not become a synthetic zero allocation.
  if (budgetMode === 'envelope') {
    for (const ym of fcMonths) {
      const snapshot = _budgetSnapshotAt(budgetContextByMonth, ym);
      if (snapshot?.available === true && snapshot.mode === 'envelope') budgetedMoSet.add(ym);
    }
  }

  // A requested history is a ceiling, not a promise of coverage. Remove only
  // the unavailable prefix; once data starts, internal/final zero months remain
  // in the dense sequence and continue to count in every estimator.
  const availableHistoryMonths = new Set(Object.values(histActual)
    .flatMap(months => Object.keys(months).map(Number)));
  if (budgetMode === 'tracking') {
    for (const ym of trackingHistoryMoSet) {
      if (requestedHistMonths.includes(ym)) availableHistoryMonths.add(ym);
    }
  } else {
    for (const ym of requestedHistMonths) {
      if (_hasEnvelopeFunding(_budgetSnapshotAt(budgetContextByMonth, ym))) {
        availableHistoryMonths.add(ym);
      }
    }
  }
  const firstAvailableIndex = requestedHistMonths.findIndex(ym => availableHistoryMonths.has(ym));
  if (firstAvailableIndex >= 0) histMonths = requestedHistMonths.slice(firstAvailableIndex);
  nMonths = histMonths.length;
  const histLabel = rangeLabel(histMonths);

  // ── 4. Schedules → expand into forecast months ────────────────────────────────
  // A timeline canônica preserva o ramo de cadência ligado, que sempre conta
  // ocorrências em 12 meses mesmo quando o forecast pedido é mais curto.
  const cadenceEnd = fcMonths.length > 0
    ? new Date(Math.floor(fcMonths[0] / 100), (fcMonths[0] % 100) + 11, 0)
    : fcEnd;
  const timelineEnd = cadenceEnd > fcEnd ? cadenceEnd : fcEnd;
  const { knownEvents, schedRows, eventNames, eventCounterparts, timelineAvailable }
    = _forecastTimeline(db, histThroughInt, timelineEnd);
  // A timeline canônica já excluiu USD/off-budget/encerradas e fluxos técnicos.
  // O que ainda chega sem categoria visível é caixa real conhecido: representá-lo
  // como ajuste de despesa com sinal preserva exatamente o efeito no saldo
  // (saída positiva; entrada/reembolso negativo) sem inventar uma categoria do
  // Actual nem expor uma categoria oculta. Transferência não entra aqui: tem
  // linha própria (`_routeKnownEvents`).
  const aporteCatIds = extraCatIds;
  if (isLiveWindow) {
    // Evento de hoje em categoria oculta/sem categoria: o balde sintético
    // segue a natureza do lançamento, não a velha suposição de que todo caixa
    // sem categoria visível é despesa.
    const classes = new Set(knownEvents
      .filter(event => event.catId === UNALLOCATED_CASH_CATEGORY_ID
        && !_isTransferEvent(event, aporteCatIds))
      .map(event => _eventClass(event, aporteCatIds)));
    const synthetics = [];
    if (classes.has('receita')) synthetics.push(_unallocatedCategory(UNALLOCATED_INCOME_CATEGORY_ID, 1));
    if ([...classes].some(classe => classe !== 'receita')) {
      synthetics.push(_unallocatedCategory(UNALLOCATED_CASH_CATEGORY_ID, 0));
    }
    for (const category of synthetics) {
      if (catById[category.id]) continue;
      catById[category.id] = category;
      allCats.push(category);
      (category.is_income ? incCats : expCats).push(category);
      if (!category.is_income) _addExpenseGroupOnce(expGrps, category);
    }
  }
  const { schedAmt, knownAmt, scheduleDriven, transferencias, transferenciasItens }
    = _routeKnownEvents({
      knownEvents, schedRows, catById, aporteCatIds, fcEnd, fcSet, isLiveWindow, estimatorSet,
      labelOf: event => eventCounterparts.get(event.id) || eventNames.get(event.id)
        || event.category || null,
    });
  if (currentMo !== null) {
    _addRealizedTransfers(db, {
      transferencias, transferenciasItens, knownEvents, currentMo, histEndInt,
      openAccountSql, aporteCats, pillarCatIds,
      aporteRealized: _aporteRealized(histRows, aporteLedger, pillarCatIds, currentMo),
    });
  }

  // ── 4b. Cadência ligada a agendamento (FORECAST_CADENCE_FOLLOWS) ─────────────
  // Categoria cujo gasto acontece *por causa* de um evento agendado (viagem nas
  // férias). A janela de contagem é sempre de 12 meses a partir do 1º mês de
  // forecast, não o horizonte pedido: a fatia de cada ocorrência é 1/N do ano, e
  // uma janela curta (e-mail com endMonth) não pode inflar a fatia por enxergar
  // menos ocorrências.
  const cadenceMeses = /** @type {Record<string, number[]>} */ ({});
  const cadenceTotalOcorrencias = /** @type {Record<string, number>} */ ({});
  const paresCadencia = config.actualBudget.cadenceFollows || [];
  if (paresCadencia.length > 0 && fcMonths.length > 0) {
    const ini = fcMonths[0];
    const ano12 = [];
    for (let i = 0, y = Math.floor(ini / 100), m = ini % 100; i < 12; i++) {
      ano12.push(y * 100 + m);
      if (++m > 12) { m = 1; y++; }
    }
    const set12 = new Set(ano12);
    const fim12 = new Date(Math.floor(ano12[11] / 100), (ano12[11] % 100), 0);
    // O 13º mês da janela recebe a própria ocorrência, sem mudar o divisor do ano.
    const fimLigado = fcEnd > fim12 ? fcEnd : fim12;
    const setLigado = new Set([...ano12, ...fcMonths]);
    for (const par of paresCadencia) {
      const cat = Object.values(catById).find(
        x => String(x.cat).trim().toLowerCase() === par.category.trim().toLowerCase());
      if (!cat) continue;
      const alvo = par.schedule.toLowerCase();
      const meses = new Set();
      for (const r of schedRows) {
        if (!String(r.name || '').toLowerCase().includes(alvo)) continue;
        for (const mo of expandSchedule(r._date, r.next_date, fimLigado, setLigado)) meses.add(mo);
      }
      const noAno = [...meses].filter(mo => set12.has(mo)).length;
      if (noAno === 0) continue;
      cadenceTotalOcorrencias[cat.id] = noAno;
      cadenceMeses[cat.id] = [...meses].filter(mo => fcSet.has(mo));
    }
  }

  // ── 5. Per-category derived values ───────────────────────────────────────────
  const salarioIds = _recurringIncomeIds(db);
  function _buildCatData(c) {
    const isInc = !!c.is_income;
    // O "Sem categoria" sintético não é recorrente: preserva o realizado do mês
    // e os eventos conhecidos, mas não alimenta mediana/run rate/sazonalidade.
    const sintetica = _isSyntheticUnallocated(c);
    const histVals = histMonths.map(mo => {
      const raw = histActual[c.id]?.[mo] || 0;
      // `|| 0` colapsa o -0 que o flip de sinal produz em mês sem lançamento.
      // JSON serializa -0 como 0, então nunca apareceu na UI — mas ele vaza para
      // a sazonalidade (que copia histVals mês a mês) e para qualquer comparação
      // estrita, onde -0 !== 0.
      return (isInc ? raw : -raw) || 0; // expenses inverted to positive
    });
    // Mediana só desde a 1ª transação real da categoria — sem isso, uma
    // categoria criada há poucos meses herda zeros artificiais dos meses em
    // que nem existia e a mediana afunda (na pior hipótese, some do forecast).
    // histVals continua com os 12 meses inteiros: outros consumidores (agregação
    // por grupo, actual/backtest.js) dependem do índice alinhado 1:1 com
    // histMonths.
    const activeIdx = histMonths.findIndex(mo => histActual[c.id]?.[mo] !== undefined);
    const janela = activeIdx >= 0 ? histVals.slice(activeIdx) : histVals;
    // Mediana só vale para categoria que gasta com regularidade. Numa série cheia
    // de zeros ela erra para os dois lados, e o recorte por activeIdx acima piora
    // o primeiro caso:
    //   • janela curta → "1 ocorrência em 12 meses" vira o valor de TODO mês
    //     (mediana de um único valor é o próprio valor — R$ 2.000 de uma viagem
    //     de trabalho projetavam R$ 24.000 no ano);
    //   • esporádica de longa data → mediana 0 e a categoria some do forecast
    //     (R$ 25.000/ano de viagem projetando zero).
    // Fora do regime regular o estimador honesto é o run rate: o total realizado
    // distribuído pelos meses de histórico, que reconcilia com o ano por
    // construção. `avg` abaixo é exatamente isso, mas fica separado porque outros
    // consumidores já o leem com outra semântica.
    const regular = !sintetica && _isRegular(
      { janela, avulsa: isInc && !salarioIds.has(c.id), minJanela, minDensidade });
    const med = sintetica
      ? 0
      : regular
        ? median(janela)
        : Math.round(histVals.reduce((s, v) => s + v, 0) / histMonths.length);
    // Cadência: o run rate acerta o total do ano e mente sobre QUANDO o dinheiro
    // sai — 4 viagens viravam 12 parcelas iguais, achatando o fundo do caixa num
    // aperto que na realidade é concentrado. Com 12 meses de histórico dá para
    // repetir o mês correspondente do ano anterior: mesma soma anual, cadência
    // real. Chave é o mês do ano (1–12), não o índice, porque janelas de tamanho
    // diferente (e-mail com endMonth) não são alinhadas 1:1 com fcMonths.
    // Só meses que a base de fato cobria entram no mapa. Mês descoberto fica de
    // fora e cai no estimador de taxa — projetar zero ali seria confundir
    // "não gastou" com "não havia registro".
    const sazonal = /** @type {Record<number, number>} */ ({});
    if (!sintetica && !regular && !semSazonalidade && histMonths.length >= 12) {
      histMonths.forEach((mo, i) => {
        if (mo >= primeiroMesComDados) sazonal[mo % 100] = histVals[i];
      });
    }
    // Cadência ligada a agendamento tem precedência sobre a sazonalidade: o
    // usuário está dizendo que o gasto segue o evento, não o calendário do ano
    // passado. Cada ocorrência leva 1/N do total anual realizado; meses sem
    // ocorrência ficam zerados.
    const mesesLigados = cadenceMeses[c.id];
    const fatiaLigada = mesesLigados
      ? Math.round(histVals.reduce((s, v) => s + v, 0) / cadenceTotalOcorrencias[c.id])
      : 0;
    // Estimativa mensal da categoria fora de agendamento. Sem sazonalidade
    // utilizável (categoria regular, ou menos de 12 meses de histórico), cai no
    // estimador único de `med`.
    // Devolve valor + qual ramo o produziu. A etiqueta existe para o backtest
    // poder medir erro POR RAMO — sem isso não há como saber qual dos
    // estimadores paga o próprio custo, e a poda vira chute.
    const estimarCom = (/** @type {number} */ mo) => {
      // Cadência ligada é declaração explícita de quando o gasto acontece — o
      // orçado não preenche os meses vazios dela.
      if (mesesLigados) {
        return { v: mesesLigados.includes(mo) ? fatiaLigada : 0, fonte: 'cadencia' };
      }
      const { v: base, fonte: fonteBase } = _historicalEstimate(
        { isInc, regular, med, sazonalValue: sazonal[mo % 100] });
      if (base !== 0) return { v: base, fonte: fonteBase };
      // O orçado preenche o vazio, nunca substitui a história. Onde o histórico
      // não tem nada a dizer naquele mês, o plano do usuário é a única
      // informação disponível — é o caso de um gasto pontual já programado
      // (R$ 1.500 de viagem a trabalho em setembro) que a mediana jamais veria.
      // Deixar o orçado vencer também onde há histórico faria o Projetado
      // esconder estouro: 🍴 Restaurante gasta R$ 20.000/ano e é orçado em
      // R$ 7.000 — e é justamente essa diferença que a página existe pra mostrar.
      // Orçado 0 não é "planejei zero", é "não orcei": não sobrescreve nada.
      if (budgetMode !== 'tracking') return { v: base, fonte: base === 0 ? 'zero' : fonteBase };
      const bgt = planByCategory[c.id]?.[mo] || 0;
      return bgt > 0 ? { v: bgt, fonte: 'orcado' } : { v: base, fonte: fonteBase };
    };
    const avg      = histVals.length
      ? Math.round(histVals.reduce((s, v) => s + v, 0) / histVals.length)
      : 0;
    // Dispersão robusta (1.4826 × desvio absoluto mediano). Mediana em vez de
    // média porque um mês atípico não pode virar "a incerteza normal" da
    // categoria — o mesmo motivo de a projeção usar mediana.
    const sigma = _robustSigma(histVals);
    const isDriven = scheduleDriven.has(c.id);
    const histBgt  = histMonths.map(mo => planByCategory[c.id]?.[mo] || 0);
    const avgBgt   = histBgt.length
      ? Math.round(histBgt.reduce((s, v) => s + v, 0) / histBgt.length)
      : 0;
    // Mês em curso (currentMo): parte do que já foi realizado (histActual já
    // cobre até "agora", só não populava histMonths/med) + só o que falta —
    // schedule ainda não disparado (schedAmt já é "daqui pra frente": um
    // schedule cuja ocorrência do mês já disparou tem next_date avançado e não
    // aparece mais em schedAmt[mo]) ou a estimativa do mês prorateada pelos dias
    // restantes para categorias sem agenda. curMoRealized/curMoPending ficam
    // expostos à parte porque `fc[mo]` é a soma dos dois e não deixa auditar de
    // onde veio: quem precisa distinguir o que JÁ saiu do que ainda vai sair —
    // os testes do estimador — lê a decomposição.
    let curMoRealized = null, curMoPending = null;
    const fc = /** @type {Record<number, number>} */ ({});
    // Ramo do estimador que produziu cada mês — lido só pelo backtest.
    const fcFonte = /** @type {Record<number, string>} */ ({});
    for (const mo of fcMonths) {
      if (mo === currentMo) {
        const realizedRaw = histActual[c.id]?.[mo] || 0;
        // `|| 0` pelo mesmo motivo de histVals: o flip de sinal produz -0 quando
        // não houve lançamento, e -0 !== 0 em comparação estrita.
        curMoRealized = (isInc ? realizedRaw : -realizedRaw) || 0;
        let estimatePending;
        if (isDriven) {
          estimatePending = schedAmt[c.id]?.[mo] || 0;
          fcFonte[mo] = 'agenda';
        } else {
          const e = estimarCom(mo);
          estimatePending = Math.round(e.v * daysRemaining / daysInMonth);
          fcFonte[mo] = e.fonte;
        }
        // Sem fato independente, preserve inclusive estimativas negativas
        // (reembolso agendado); cobertura só existe quando há o que reconciliar.
        const known = knownAmt[c.id]?.[mo] || 0;
        curMoPending = known === 0 ? estimatePending : _coverEstimate(estimatePending, known);
        fc[mo] = curMoRealized + curMoPending;
        continue;
      }
      let estimate;
      if (isDriven || (!estimatorSet.has(mo) && schedAmt[c.id]?.[mo])) {
        const scheduled = schedAmt[c.id]?.[mo] || 0;
        estimate = scheduled !== 0 || budgetMode !== 'tracking'
          ? scheduled : (planByCategory[c.id]?.[mo] || 0);
        fcFonte[mo] = scheduled !== 0 ? 'agenda' : (budgetMode === 'tracking' ? 'orcado' : 'zero');
      } else {
        const e = estimarCom(mo);
        estimate = e.v;
        fcFonte[mo] = e.fonte;
      }
      const known = knownAmt[c.id]?.[mo] || 0;
      fc[mo] = known === 0 ? estimate : _coverEstimate(estimate, known);
    }
    const realized = currentMo === null ? {} : { [currentMo]: curMoRealized || 0 };
    const fcFloor = _factFloor(fc, realized, knownAmt[c.id] || {});
    return { ...c, histVals, med, avg, avgBgt, sigma, isDriven, fc, fcFonte, fcFloor, curMoRealized, curMoPending };
  }
  const catData = /** @type {Record<string, object>} */ ({});
  for (const c of allCats)  catData[c.id] = _buildCatData(c);
  for (const c of extraCats) catData[c.id] = _buildCatData(c);

  // ── Aggregation helper ────────────────────────────────────────────────────────
  /**
   * @param {object[]} cats
   * @param {number[]} months
   * @param {(c: object, mo: number) => number} getValue
   */
  function aggCats(cats, months, getValue) {
    const out = /** @type {Record<number, number>} */ ({});
    for (const mo of months) out[mo] = cats.reduce((s, c) => s + getValue(c, mo), 0);
    return out;
  }

  // ── Group aggregations — historical ──────────────────────────────────────────
  const grpHistActual = Object.fromEntries(expGrps.map(({ grp }) => [grp, {}]));
  const grpHistBgt    = Object.fromEntries(expGrps.map(({ grp }) => [grp, {}]));
  for (const { grp } of expGrps) {
    const cats = expCats.filter(c => c.grp === grp);
    for (const mo of histMonths) {
      grpHistActual[grp][mo] = cats.reduce(
        (s, c) => s + (catData[c.id].histVals[histMonths.indexOf(mo)] || 0), 0);
      grpHistBgt[grp][mo] = cats.reduce((s, c) => s + (planByCategory[c.id]?.[mo] || 0), 0);
    }
  }

  // ── Group aggregations — forecast ─────────────────────────────────────────────
  const grpFcHybrid = Object.fromEntries(expGrps.map(({ grp }) => [grp, {}]));
  const grpFcBgt    = Object.fromEntries(expGrps.map(({ grp }) => [grp, {}]));
  const grpFcSched  = Object.fromEntries(expGrps.map(({ grp }) => [grp, {}]));
  for (const { grp } of expGrps) {
    const cats = expCats.filter(c => c.grp === grp);
    for (const mo of fcMonths) {
      grpFcHybrid[grp][mo] = cats.reduce((s, c) => s + (catData[c.id].fc[mo] || 0), 0);
      grpFcBgt[grp][mo]    = cats.reduce((s, c) => s + (planByCategory[c.id]?.[mo] || 0), 0);
      grpFcSched[grp][mo]  = cats.reduce((s, c) => {
        const normalized = schedAmt[c.id]?.[mo] || 0;
        return s + Math.max(0, normalized);
      }, 0);
    }
  }

  // ── Income aggregations ───────────────────────────────────────────────────────
  const incHistActual = aggCats(incCats, histMonths,
    (c, mo) => catData[c.id]?.histVals[histMonths.indexOf(mo)] || 0);
  const incHistBgt = aggCats(incCats, histMonths,
    (c, mo) => planByCategory[c.id]?.[mo] || 0);
  const incFcHybrid = aggCats(incCats, fcMonths,
    (c, mo) => catData[c.id]?.fc[mo] || 0);
  const incFcBgt = aggCats(incCats, fcMonths,
    (c, mo) => planByCategory[c.id]?.[mo] || 0);
  const incFcSched = aggCats(incCats, fcMonths,
    (c, mo) => Math.max(0, schedAmt[c.id]?.[mo] || 0));

  // ── Total expense aggregations ────────────────────────────────────────────────
  const totExpFcHybrid = /** @type {Record<number, number>} */ ({});
  const totExpFcBgt    = /** @type {Record<number, number>} */ ({});
  const totExpFcSched  = /** @type {Record<number, number>} */ ({});
  for (const mo of fcMonths) {
    totExpFcHybrid[mo] = expGrps.reduce((s, { grp }) => s + (grpFcHybrid[grp][mo] || 0), 0);
    totExpFcBgt[mo]    = expGrps.reduce((s, { grp }) => s + (grpFcBgt[grp][mo]    || 0), 0);
    totExpFcSched[mo]  = expGrps.reduce((s, { grp }) => s + (grpFcSched[grp][mo]  || 0), 0);
  }

  // ── Income summary statistics ─────────────────────────────────────────────────
  const avgInc    = Math.round(
    Object.values(incHistActual).reduce((s, v) => s + v, 0) / nMonths);
  const avgIncBgt = Math.round(
    Object.values(incHistBgt).reduce((s, v) => s + v, 0) / nMonths);
  const medInc    = median(histMonths.map(mo => incHistActual[mo] || 0));

  // ── Expense summary statistics ────────────────────────────────────────────────
  let totalAvgExp = 0, totalMedExp = 0, totalAvgBgtExp = 0;
  for (const { grp } of expGrps) {
    const moVals = histMonths.map(mo => grpHistActual[grp][mo] || 0);
    const moVBgt = histMonths.map(mo => grpHistBgt[grp][mo]    || 0);
    totalAvgExp    += Math.round(moVals.reduce((s, v) => s + v, 0) / nMonths);
    totalMedExp    += median(moVals);
    totalAvgBgtExp += Math.round(moVBgt.reduce((s, v) => s + v, 0) / nMonths);
  }

  const inicioTotais = _totalsStart(opts, isLiveWindow);
  const totalMonths = fcMonths.slice(inicioTotais);

  // ── Category summary for §4 (sorted by |delta|) ───────────────────────────────
  const catSummary = expCats.map(c => {
    const fcTotal  = totalMonths.reduce((s, mo) => s + (catData[c.id].fc[mo] || 0), 0);
    const runRate  = catData[c.id].med * totalMonths.length;
    const bgtTotal = totalMonths.reduce((s, mo) => s + (planByCategory[c.id]?.[mo] || 0), 0);
    const delta    = fcTotal - bgtTotal;
    return { ...c, fcTotal, runRate, bgtTotal, delta };
  })
    .filter(c => c.fcTotal > 0 || c.bgtTotal > 0)
    .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));

  const totFcH2  = catSummary.reduce((s, c) => s + c.fcTotal, 0);
  const totBgtH2 = catSummary.reduce((s, c) => s + c.bgtTotal, 0);
  const incFcH2  = totalMonths.reduce((s, mo) => s + (incFcHybrid[mo] || 0), 0);
  const incBgtH2 = totalMonths.reduce((s, mo) => s + (incFcBgt[mo] || 0), 0);

  const trackingDivergences = budgetMode === 'tracking'
    ? computeForecastDivergences({
      fcMonths: totalMonths, budgeted: planByCategory, budgetedMoSet, expCats, catData,
      incFcHybrid, incFcBgt,
    })
    : { divMonths: [], divergences: [], divergLabel: '', divTotals: { fcExp: 0, bgtExp: 0, fcInc: 0, bgtInc: 0 }, fcCrossesYear: false };
  const fundingDivergences = budgetMode === 'envelope'
    ? computeFundingDivergences({
      fcMonths, expCats, investSavCats: extraCats, catData, budgetContextByMonth,
      fundingReferenceMonth: currentMo,
    })
    : {
      fundingByCategory: {}, fundedExpenses: {}, projectedExpenses: {}, fundingGap: {},
      fundingCoveragePct: {}, toBudget: {}, fundingAvailable: {}, fundingReason: {},
      fundingCarriedInByCategory: {}, fundingAllocatedByCategory: {},
      fundingReferenceMonth: null, divergences: [],
      divMonths: [], divergLabel: '', divTotals: { forecast: 0, funded: 0, gap: 0 },
    };
  const inactiveTrackingPlan = _inactiveTrackingPlan(db, budgetMode, fcMonths);
  const { divMonths, divergences, divergLabel, divTotals } = trackingDivergences;
  const fcCrossesYear = fcMonths.length > 0
    && Math.floor(fcMonths[0] / 100) !== Math.floor(fcMonths[fcMonths.length - 1] / 100);

  // ── Pre-compute one-offs for the email renderer ───────────────────────────────
  // Ocorrência inferida (o Actual saltou o `next_date`) também entra no detalhe,
  // com a marca de divergência: o valor já está no fluxo/saldo conhecido.
  // Só o teto da janela vale para a inferida: a atrasada de um mês anterior segue pendente.
  const lastOneoffMonth = Math.max(...fcMonths);
  const dueMonth = event => _toMoInt(
    dates.parseIso(event.adjustedDueDate || event.originalDueDate || event.date));
  const inferredOneoffs = knownEvents.filter(
    event => event.divergence === true && dueMonth(event) <= lastOneoffMonth,
  ).map(event => ({
    name: eventNames.get(event.id) || event.name || '',
    occ: [dueMonth(event)],
    amt: event.amount,
    catId: event.categoryId ?? null,
    divergence: true,
    next_date: 0,
  }));
  const occurrencesOf = row =>
    expandSchedule(row._date, row.next_date, fcEnd, fcSet);
  const oneoffs = /** @type {any[]} */ (inferredOneoffs).concat(schedRows
    .filter(row => {
      if (typeof row._date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(row._date)) {
        return occurrencesOf(row).length > 0;
      }
      let rule; try { rule = JSON.parse(row._date); } catch { return false; }
      // "Avulso" é o que não acontece todo mês — anual ainda cabe (visto do
      // grid mensal, parece um evento isolado). Semanal/diário não: são
      // claramente regulares, e cada ocorrência viraria uma linha própria.
      if (['monthly', 'weekly', 'daily'].includes(rule.frequency)) return false;
      return occurrencesOf(row).length > 0;
    })
    .flatMap(row => _scheduleRowFacts(row).map(fact => ({
      name:  row.name,
      occ:   occurrencesOf(row),
      amt:   fact.amount,
      catId: fact.categoryId,
      // Keep raw fields for CLI console renderer
      _date: row._date, _amount: row.partsFor ? fact.amount : row._amount, next_date: row.next_date, _actions: row._actions,
    })))
    .sort((a, b) => {
      const aFirst = a.occ.length > 0 ? a.occ[0] : a.next_date;
      const bFirst = b.occ.length > 0 ? b.occ[0] : b.next_date;
      if (aFirst !== bFirst) return aFirst - bFirst;
      if (a.next_date !== b.next_date) return a.next_date - b.next_date;
      // Receita antes de despesa no empate — mesma regra de todo "quadro de
      // agendamento". Nome só decide se data E sinal empatarem.
      const aIncome = a.amt < 0 ? 1 : 0;
      const bIncome = b.amt < 0 ? 1 : 0;
      if (aIncome !== bIncome) return aIncome - bIncome;
      return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
    }));

  return {
    // Period metadata
    nMonths, histMonths, fcMonths, histLabel, fcLabel, MONTH_ABR, currentMo,
    inicioTotais, totalLabel: totalMonths.length > 0 ? rangeLabel(totalMonths) : fcLabel,
    // Snapshot-loading contract: unlike histMonths, this retains the requested
    // ceiling so a second Envelope pass can discover funding before activity.
    budgetContextMonths: [...requestedHistMonths, ...fcMonths],
    // Income
    avgInc, medInc, avgIncBgt,
    incHistActual, incHistBgt,
    incFcHybrid, incFcBgt, incFcSched,
    incFcH2, incBgtH2,
    // Expense totals
    totalAvgExp, totalMedExp, totalAvgBgtExp,
    totExpFcHybrid, totExpFcBgt, totExpFcSched,
    totFcH2, totBgtH2,
    // Per-group breakdowns
    expGrps, expCats, incCats,
    grpHistActual, grpHistBgt,
    grpFcHybrid, grpFcBgt, grpFcSched,
    // Per-category data
    catData, catById,
    ...(opts.incluirDesvios ? { decomposicaoDesvios: currentMo && timelineAvailable
      ? require('./forecast-desvios.js').decomporDesvios({ referencia: dates.isoDate(histEnd), month: currentMo,
        expCats, catData, events: knownEvents, schedAmt, knownAmt, isSynthetic: _isSyntheticUnallocated })
      : null } : {}),
    // `budgeted` is a compatibility alias for existing web/CLI consumers;
    // forecast decisions above use the explicitly Tracking-only plan map.
    budgeted: planByCategory, planByCategory, budgetedMoSet, schedAmt, knownAmt,
    budgetMode, budgetContextByMonth,
    // Investimentos/Reserva resolvidas por ID em qualquer grupo (ver
    // comentário acima) — não entram em expCats/expGrps de propósito.
    investSavCats: extraCats,
    // `null` = pilar sem categoria configurada (o balde cai no nome da conta).
    aporteCategoryIds: {
      investment: config.actualBudget.investmentCategoryName ? aportes.investment : null,
      savings: config.actualBudget.savingsCategoryName ? aportes.savings : null,
    },
    // Transferências por mês (centavos, com sinal de caixa): o que move o Caixa no
    // fechamento sem ser receita, despesa nem aporte.
    transferencias, transferenciasItens,
    aberturaNoMes: _openingOfMonth(db, { currentMo, histEndInt, openAccountSql }),
    // Compromisso de aporte por mês projetado (centavos). Mesma fonte que o
    // Plano usa para o alvo dos pilares — sem isso, a mesma pergunta ("aportei o
    // que me comprometi?") teria uma meta na Projeção e outra no Plano.
    aporteScheduled: _aporteScheduledByMonth(db, fcMonths),
    catSummary,
    // Divergências forecast × orçado (meses orçados apenas) — web + email
    divMonths, divergences, divergLabel, divTotals, fcCrossesYear,
    fundingByCategory: fundingDivergences.fundingByCategory,
    fundedExpenses: fundingDivergences.fundedExpenses,
    projectedExpenses: fundingDivergences.projectedExpenses,
    fundingGap: fundingDivergences.fundingGap,
    fundingCoveragePct: fundingDivergences.fundingCoveragePct,
    toBudget: fundingDivergences.toBudget,
    fundingAvailable: fundingDivergences.fundingAvailable,
    fundingReason: fundingDivergences.fundingReason,
    fundingCarriedInByCategory: fundingDivergences.fundingCarriedInByCategory,
    fundingAllocatedByCategory: fundingDivergences.fundingAllocatedByCategory,
    fundingReferenceMonth: fundingDivergences.fundingReferenceMonth,
    fundingDivergences: fundingDivergences.divergences,
    fundingDivMonths: fundingDivergences.divMonths,
    fundingDivergLabel: fundingDivergences.divergLabel,
    fundingDivTotals: fundingDivergences.divTotals,
    inactiveTrackingPlan,
    // Schedules (raw for CLI; pre-computed one-offs for email)
    schedRows, oneoffs,
  };
}

/** Fração do mês `mo` (YYYYMM) que cai em [asOf, until], sobre os dias que a
 * estimativa daquele mês cobre: do `asOf` ao fim no mês em andamento (a parte
 * pendente já é prorateada pelos dias restantes), o mês inteiro nos seguintes.
 * @param {number} mo @param {string} asOf @param {string} until @param {boolean} isCurrent */
function _monthShare(mo, asOf, until, isCurrent) {
  const year = Math.floor(mo / 100), month = mo % 100;
  const lastDay = new Date(year, month, 0).getDate();
  const pad = n => String(n).padStart(2, '0');
  const monthStart = `${year}-${pad(month)}-01`;
  const monthEnd = `${year}-${pad(month)}-${pad(lastDay)}`;
  const from = isCurrent ? asOf : monthStart;
  const to = until < monthEnd ? until : monthEnd;
  if (to < from) return 0;
  return (dates.daysBetween(from, to) + 1) / (dates.daysBetween(from, monthEnd) + 1);
}

/**
 * Resíduo projetado dos Fixos sem agendamento até `until`, para a folga até o
 * salário: de cada categoria de Fixos que a projeção estima pelo HISTÓRICO, o
 * que o período ainda espera além do que já é fato (agendamento e lançamento
 * futuro, `known`). Nunca a estimativa cheia somada ao agendado — é a mesma
 * cobertura de `_coverEstimate`. Categoria regida pela agenda não tem resíduo:
 * o que ela espera já é compromisso datado. Sem data conhecida, o resíduo vale
 * desde o início do intervalo.
 * @param {any} data saída de `fetchBudgetForecastData`, com janela viva: lê
 *   `currentMo` (o mês em andamento, YYYYMM) e `knownAmt` (o que já é fato por
 *   categoria e mês)
 * @param {object} big4Cfg `big4Cfg()` de config/big4.js
 * @param {{asOf: string, until: string}} horizon dias inclusivos
 * @returns {{amount: number, categories: number}} centavos e quantas categorias contribuem
 */
function essentialResidual(data, big4Cfg, { asOf, until }) {
  const sets = _bucketSetsForecast(
    data.expCats, data.investSavCats, big4Cfg, data.aporteCategoryIds);
  let amount = 0, categories = 0;
  for (const id of sets.fixed) {
    const cat = data.catData[id];
    if (!cat || cat.isDriven || sets.inv.has(id) || sets.res.has(id)) continue;
    const known = data.knownAmt[id] || {};
    let total = 0;
    for (const mo of data.fcMonths) {
      const isCurrent = mo === data.currentMo;
      const share = _monthShare(mo, asOf, until, isCurrent);
      if (share <= 0) continue;
      const expected = (isCurrent ? cat.curMoPending : cat.fc[mo]) || 0;
      total += Math.max(0, expected - Math.max(0, known[mo] || 0)) * share;
    }
    total = Math.round(total);
    if (total > 0) { amount += total; categories++; }
  }
  return { amount, categories };
}

/**
 * Lê a projeção mensal e devolve o resíduo dos essenciais até `until`. Três
 * meses de horizonte cobrem a janela de 60 dias em qualquer dia do mês; o
 * histórico é o mesmo da página Projeção.
 * @param {{asOf: string, until: string}} horizon
 */
function fetchEssentialResidual(horizon) {
  const { big4Cfg } = require('../config/big4.js');
  return essentialResidual(fetchBudgetForecastData({ horizonMonths: 3, nMonths: 12 }), big4Cfg(), horizon);
}

/**
 * Fetches budget forecast data for the given period.
 *
 * @param {{ incluirDesvios?: boolean, endMonth?: string, nMonths?: number, fcEnd?: string, horizonMonths?: number, minJanelaRegular?: number, minDensidadeRegular?: number, semSazonalidade?: boolean, budgetMode?: 'tracking'|'envelope', budgetContextByMonth?: Map<string, object>|Record<string, object>|null }} [opts]
 *   endMonth       YYYY-MM of the last historical month, inclusive (default: year-to-date)
 *   nMonths        months of history when endMonth or horizonMonths is set (default: 6)
 *   fcEnd          YYYY-MM of the last forecast month (default: December of endMonth's year)
 *   horizonMonths  rolling forecast window of N months from the current month,
 *                  crossing the year boundary; also switches history to nMonths
 *                  back. Ignored when fcEnd is set.
 * @param {object} [db]  pre-opened DB handle (optional)
 * @returns {object}  pure data object consumed by buildBudgetForecastHtml and the CLI renderer
 */
function fetchBudgetForecastData(opts = {}, db) {
  if (db) return _compute(opts, db);
  return withDb((_db) => _compute(opts, _db));
}

// ── Big-4 projetado (próximos N meses) ────────────────────────────────────────
// Same 4 pilares as the histórico Big-4, but computed from the forecast hybrid
// per category (catData.fc) instead of actual transactions. Invest./Reserva
// match by category name equal to the configured account name (default
// 'Investimentos'/'Economias') — in tracking-budget the off-budget transfer is
// categorized on the on-budget side, so this captures the planned aporte. If the
// category is absent the pillar is 0 and "Livre" absorbs it (graceful).

var B4_FORECAST_PILLARS = [
  { key: 'fixed',      label: pillarLabel('fixed'),      colorKey: '--seg-fixos', mode: 'cap' },
  { key: 'guiltFree',  label: pillarLabel('guiltFree'),  colorKey: '--seg-guilt', mode: 'cap' },
  { key: 'investment', label: pillarLabel('investment'), colorKey: '--seg-inv',  mode: 'floor' },
  { key: 'savings',    label: pillarLabel('savings'),    colorKey: '--seg-res',  mode: 'floor' },
];

/**
 * Build the set of non-income category ids that match a list of group OR
 * category names (case-insensitive, trimmed). Used for FIXED / GUILT_FREE lists.
 *
 * @param {Array<{id:string, cat:string, grp:string}>} expCats
 * @param {string[]} names
 * @returns {Set<string>}
 */
function _matchedCatIds(expCats, names) {
  const set = new Set();
  if (!names || !names.length) return set;
  const lower = names.map(function (n) { return String(n).trim().toLowerCase(); });
  for (const c of expCats) {
    const g = String(c.grp || '').toLowerCase();
    const k = String(c.cat || '').toLowerCase();
    if (lower.indexOf(g) >= 0 || lower.indexOf(k) >= 0) set.add(c.id);
  }
  return set;
}

/**
 * Ids de categoria (não-income) cujo `cat` OU `grp` casa (case-insensitive)
 * com o nome da conta — mesma regra usada pelo Big-4 projetado para achar
 * Investimentos/Economias no tracking-budget.
 * @param {Array<{id:string, cat:string, grp:string}>} expCats
 * @param {string} accountNameLower  nome da conta já em lowercase/trim
 * @returns {Set<string>}
 */
function _accountCatIds(expCats, accountNameLower) {
  const set = new Set();
  for (const c of expCats) {
    const g = String(c.grp || '').toLowerCase();
    const k = String(c.cat || '').toLowerCase();
    if (k === accountNameLower || g === accountNameLower) set.add(c.id);
  }
  return set;
}

/**
 * Sets de ids por bucket Ramit da grade mês a mês — mesma regra do Big-4
 * projetado: fixos/guilt por FIXED/GUILT (grp ou cat), inv/res por nome de
 * conta sobre o pool que inclui os investSavCats do grupo Xfers.
 *
 * @param {Array<{id:string,cat:string,grp:string}>} expCats
 * @param {Array<{id:string,cat:string,grp:string}>} investSavCats
 * @param {object} [big4Cfg]
 * @param {{investment?: string[]|null, savings?: string[]|null}} [aportes] IDs de aporte da
 *   projeção: pilar configurado casa só por eles, nunca por nome
 * @returns {{fixed:Set<string>,guilt:Set<string>,inv:Set<string>,res:Set<string>}}
 */
function _bucketSetsForecast(expCats, investSavCats, big4Cfg, aportes = {}) {
  const cfg = big4Cfg || {};
  const invName = String(cfg.investmentCategoryName || cfg.investmentAccountName || 'Investimentos').trim().toLowerCase();
  const savName = String(cfg.savingsCategoryName || cfg.savingsAccountName || 'Economias').trim().toLowerCase();
  const pool = expCats.concat(investSavCats || []);
  return {
    fixed: _matchedCatIds(expCats, cfg.fixedCategories || []),
    guilt: _matchedCatIds(expCats, cfg.guiltFreeCategories || []),
    inv:   aportes.investment ? new Set(aportes.investment) : _accountCatIds(pool, invName),
    res:   aportes.savings ? new Set(aportes.savings) : _accountCatIds(pool, savName),
  };
}

/**
 * Bucket Ramit de uma categoria. inv/res têm prioridade (contas específicas);
 * resto de despesa operacional cai em fixos/guilt ou, sem match, em outros.
 * @param {string} id
 * @param {{inv:Set<string>,res:Set<string>,fixed:Set<string>,guilt:Set<string>}} sets
 * @returns {string}
 */
function _bucketOf(id, sets) {
  if (sets.inv.has(id))   return 'inv';
  if (sets.res.has(id))   return 'res';
  if (sets.fixed.has(id)) return 'fixos';
  if (sets.guilt.has(id)) return 'guilt';
  return 'outros';
}

/**
 * Compute the projected Big-4 for each forecast month from catData.fc.
 *
 * @param {object} data        Output of _compute (carries fcMonths, catData, expCats)
 * @param {object} big4Cfg     `_big4Cfg()` from daemon/pagedata.js
 * @param {(ym:number)=>string} [moLabel]  Label fn (single-year vs cross-year)
 * @returns {object|null}      { months: [...], pillars: [...] } or null if no data
 */
function _computeBig4Forecast(data, big4Cfg, moLabel) {
  const fcMonths = data.fcMonths || [];
  if (!fcMonths.length || !big4Cfg) return null;
  const expCats = data.expCats || [];
  const investSavCats = data.investSavCats || [];
  const catData = data.catData || {};
  const incFcHybrid = data.incFcHybrid || {};

  // Mesma classificação (e a mesma prioridade inv/res > fixos/guilt > outros)
  // usada pela grade mês a mês (shapeForecastForWeb) — sem isso, despesa que a
  // grade já mostra no bucket "outros" virava "Livre" aqui: o gráfico e a
  // tabela logo abaixo discordavam sobre quanto sobra de verdade.
  const bucketSets = _bucketSetsForecast(
    expCats, investSavCats, big4Cfg, data.aporteCategoryIds);
  const pool = expCats.concat(investSavCats);

  // Era `?? 0.5` — o único default de teto de Fixos do projeto que discordava
  // dos outros sete. Não disparava em produção (a projeção sempre entrega um
  // número), e por isso sobreviveu.
  const fixedRatioMax    = big4Cfg.fixedRatioMax    ?? defaultFor('plano.fixedRatioMax');
  const guiltFreeRatioMax= big4Cfg.guiltFreeRatioMax?? defaultFor('plano.guiltFreeRatioMax');
  // Investimentos/Reserva: o alvo de cada mês é o maior entre o piso (% da
  // receita projetada do mês) e o aporte agendado daquele mês, em reais — a
  // regra do Plano (`aporteTargets`). O `%` de cada mês é derivado dele contra a
  // receita projetada, e o da coluna de referência é a média da janela — um mês
  // qualquer não representa a série quando o compromisso muda no meio dela.
  const scheduledByMonth = data.aporteScheduled || {};
  const pisos = { investment: big4Cfg.investmentRatioMin, savings: big4Cfg.savingsRatioMin };
  const aporteOf = (ym) => {
    const alvos = aporteTargets(
      scheduledByMonth[ym] || { investment: 0, savings: 0 }, incFcHybrid[ym] || 0, pisos);
    return { investment: alvos.investment.amount, savings: alvos.savings.amount };
  };
  const avgPct = (pick) => {
    const pcts = fcMonths.slice(data.inicioTotais || 0)
      .map(ym => ({ inc: incFcHybrid[ym] || 0, amt: pick(aporteOf(ym)) }))
      .filter(row => row.inc > 0)
      .map(row => Math.round(row.amt / row.inc * 100));
    return pcts.length ? Math.round(pcts.reduce((a, b) => a + b, 0) / pcts.length) : 0;
  };

  const configured = {
    investment: big4Cfg.investmentAccountName !== '',
    savings: big4Cfg.savingsAccountName !== '',
  };
  const targets = {
    fixed: Math.round(fixedRatioMax * 100),
    guiltFree: Math.round(guiltFreeRatioMax * 100),
    investment: configured.investment ? avgPct(a => a.investment) : null,
    savings: configured.savings ? avgPct(a => a.savings) : null,
  };

  function bucketAmounts(ym) {
    const amts = { fixos: 0, guilt: 0, inv: 0, res: 0, outros: 0 };
    for (const c of pool) {
      const v = catData[c.id] && catData[c.id].fc ? catData[c.id].fc[ym] || 0 : 0;
      amts[_bucketOf(c.id, bucketSets)] += v;
    }
    return amts;
  }

  const months = fcMonths.map(function (ym) {
    const inc = incFcHybrid[ym] || 0;
    const amts = bucketAmounts(ym);
    // Sem receita não há "%" calculável — 0% em todo pilar, inclusive Livre:
    // mostrar 100% livre aqui inverteria o sinal (o pior mês vira o mais folgado).
    const pct = function (amt) { return inc > 0 ? Math.round(amt / inc * 100) : 0; };
    const fixedPct  = pct(amts.fixos);
    const guiltPct  = pct(amts.guilt);
    const invPct    = pct(amts.inv);
    const savPct    = pct(amts.res);
    const outrosPct = pct(amts.outros);
    const livre = inc > 0 ? Math.max(0, 100 - (fixedPct + guiltPct + invPct + savPct + outrosPct)) : 0;
    const aporte = aporteOf(ym);
    const aportePct = amt => (inc > 0 ? Math.round(amt / inc * 100) : 0);
    return {
      ym: ym,
      label: moLabel ? moLabel(ym) : String(ym),
      inc: inc,
      fixed: { pct: fixedPct, amt: amts.fixos, ok: inc > 0 && amts.fixos / inc <= fixedRatioMax, target: targets.fixed },
      guiltFree: { pct: guiltPct, amt: amts.guilt, ok: inc > 0 && amts.guilt / inc <= guiltFreeRatioMax, target: targets.guiltFree },
      investment: configured.investment ? { pct: invPct, amt: amts.inv, ok: amts.inv >= aporte.investment,
        target: aportePct(aporte.investment), targetAmount: aporte.investment } : null,
      savings: configured.savings ? { pct: savPct, amt: amts.res, ok: amts.res >= aporte.savings,
        target: aportePct(aporte.savings), targetAmount: aporte.savings } : null,
      outros: { pct: outrosPct, amt: amts.outros },
      livre: livre,
    };
  });

  const pillars = B4_FORECAST_PILLARS.map(function (p) {
    return { key: p.key, label: p.label, colorKey: p.colorKey, target: targets[p.key], mode: p.mode };
  }).concat([
    { key: 'outros', label: 'Outros', colorKey: '--seg-other', target: null, mode: 'free' },
    { key: 'livre', label: 'Livre', colorKey: '--seg-free', target: null, mode: 'free' },
  ]);

  const notConfigured = Object.keys(configured).filter(key => !configured[key]);
  return { months, pillars, ...(notConfigured.length ? { notConfigured } : {}) };
}

/**
 * Projeta o PATRIMÔNIO LÍQUIDO ao longo de fcMonths. Valores em centavos.
 *
 * Patrimônio = caixa on-budget + contas off-budget. A primeira metade já está
 * projetada em `shaped.cumulative`; esta função acrescenta a segunda:
 *
 *   patrimonio[i] = cumulative[i] + ancoraOffBudget + (i+1)·drift + Σ aportes[0..i]
 *
 * **O termo do aporte é obrigatório, e é o que quase todo mundo esquece.**
 * `shapeForecastForWeb` lança os aportes (`investSavCats`) como saída de caixa no
 * grupo sintético `💸 Aportes`, então `cumulative` já os subtraiu. Mas aporte é
 * MOVIMENTO, não perda: sem devolvê-lo pelo lado do ativo, o patrimônio cairia
 * R$ 1.000/mês **por poupar**. A devolução vale com a conta destino dentro ou
 * fora do orçamento — off-budget, `cumulative` cai com razão e a soma
 * reclassifica o dinheiro; on-budget, o total real não cai e `cumulative`
 * subestima. O invariante é que transferência não altera patrimônio.
 *
 * **Os valores de aporte NÃO são copiados para `parts`.** Eles já viajam por
 * categoria dentro de `shaped.buckets`, que é o que a grade e o cenário what-if
 * leem. Publicar uma segunda cópia é a forma de as duas divergirem — e é de
 * `buckets` que o servidor lê aqui também, justamente para as duas pontas
 * rodarem a MESMA aritmética.
 *
 * **A âncora sai de `shaped.kpis.saldoBase`**, nunca de um parâmetro à parte: é
 * o mesmo número que ancorou `cumulative`, e recebê-lo de fora abriria espaço
 * para as duas metades ancorarem em datas diferentes. `saldoBase` nulo (leitura
 * de saldo falhou, ver daemon/pagedata.js) devolve `null` — sem âncora de caixa
 * não há patrimônio, e número inventado é pior que card ausente.
 *
 * @param {object} shaped     Saída de `shapeForecastForWeb`.
 * @param {object} data       Saída de `fetchBudgetForecastData` (investSavCats).
 * @param {{anchor: number, drift: number}} [offBudget]  `fetchOffBudgetProjectionInputs`.
 * @returns {null | {months: number[], labels: string[], serie: number[], parts: {
 *   anchorCash: number, anchorOffBudget: number, drift: number,
 *   aporteCatIds: string[], budgetCoverage: boolean[]}}}
 */
function computeNetWorthProjection(shaped, data, offBudget) {
  const months = (shaped && shaped.months) || [];
  const saldoBase = shaped && shaped.kpis ? shaped.kpis.saldoBase : null;
  if (!months.length || saldoBase == null) return null;

  const off = offBudget || { anchor: 0, drift: 0 };
  const anchorOffBudget = off.anchor || 0;
  const drift = off.drift || 0;

  const aporteCatIds = ((data && data.investSavCats) || []).map((c) => c.id);
  const aporteIds = new Set(aporteCatIds);
  const buckets = shaped.buckets || [];
  const aporteAt = (/** @type {number} */ i) => buckets.reduce((total, b) =>
    total + (b.groups || []).reduce((/** @type {number} */ g, grp) =>
      g + (grp.cats || []).reduce((/** @type {number} */ c, cat) =>
        c + (aporteIds.has(cat.id) ? (cat.values[i] || 0) : 0), 0), 0), 0);

  // `serie` e não `values`: `.values` é o nome da série de uma CATEGORIA em
  // `buckets`, e um guardião do cliente conta essas leituras para garantir que
  // todas passem por `_catValues`. Dois conceitos com o mesmo nome no mesmo
  // arquivo cegariam esse guardião.
  let aporteAcumulado = 0;
  const serie = [saldoBase + anchorOffBudget];
  (shaped.cumulative || []).forEach((/** @type {number} */ caixa, /** @type {number} */ i) => {
    aporteAcumulado += aporteAt(i);
    serie.push(caixa + anchorOffBudget + drift * (i + 1) + aporteAcumulado);
  });

  // Ano no rótulo só quando a série cruza o ano — a MESMA regra de
  // `shapeForecastForWeb`, para este card e o de saldo acumulado, lado a lado na
  // grade, não falarem dois vocabulários de mês. A janela avaliada inclui a
  // âncora: uma projeção de jan a dez parece não cruzar, mas a âncora é dezembro
  // do ano anterior.
  const firstYm = months[0].ym;
  const anchorYm = firstYm % 100 === 1
    ? (Math.floor(firstYm / 100) - 1) * 100 + 12
    : firstYm - 1;
  const span = [anchorYm, ...months.map((/** @type {{ym:number}} */ m) => m.ym)];
  const crossesYear =
    Math.floor(span[0] / 100) !== Math.floor(span[span.length - 1] / 100);
  const label = (/** @type {number} */ ym) =>
    crossesYear ? _moLabelYear(ym) : (MONTH_ABR[ym % 100] || String(ym));

  return {
    months: span,
    labels: span.map(label),
    serie,
    parts: {
      anchorCash: saldoBase,
      anchorOffBudget,
      drift,
      aporteCatIds,
      budgetCoverage: (shaped.budgetCoverage || []).slice(),
    },
  };
}

/**
 * Os buckets da grade, na ordem canônica. Grupos e categorias em ordem
 * alfabética (lista de consulta, como em Relatórios), não na ordem do Actual; o
 * "Sem categoria" sintético (caixa sem categoria visível) fica por último.
 * @param {Map<string, Map<string, {grp: string, cats: any[]}>>} byBucket
 * @param {(arrs: number[][]) => number[]} sumVals
 * @param {(arrs: Array<Array<number|null>>) => Array<number|null>} sumNullableVals
 */
function _gradeBuckets(byBucket, sumVals, sumNullableVals) {
  const buckets = [];
  for (const key of FC_BUCKET_ORDER) {
    const gm = byBucket.get(key);
    if (!gm) continue;
    const bgroups = [];
    const sintetico = (g) => g.cats.some((c) => c.id === UNALLOCATED_CASH_CATEGORY_ID);
    const grupos = [...gm.values()];
    const emOrdem = sortByLabel(grupos.filter((g) => !sintetico(g)), (g) => g.grp)
      .concat(grupos.filter(sintetico));
    for (const g of emOrdem) {
      const cats = sortByLabel(g.cats, (c) => c.cat);
      bgroups.push({
        grp: g.grp,
        values: sumVals(cats.map((c) => c.values)),
        valuesBgt: sumNullableVals(cats.map((c) => c.valuesBgt)),
        cats,
      });
    }
    const values = sumVals(bgroups.map((g) => g.values));
    const valuesBgt = sumNullableVals(bgroups.map((g) => g.valuesBgt));
    buckets.push({ key, values, valuesBgt, groups: bgroups });
  }
  return buckets;
}

/**
 * Aportes (Investimentos/Reserva) por mês — pré-computados uma vez, usados
 * tanto no total de despesa/saldo quanto no grupo sintético da grade.
 * @param {number[]} fcMonths
 * @param {Array<{id: string}>} investSavCats
 * @param {Record<string, any>} catData
 * @param {Record<string, Record<number, number>>} budgeted
 */
function _aportesByMonth(fcMonths, investSavCats, catData, budgeted) {
  const aportesFc = /** @type {Record<number, number>} */ ({});
  const aportesBgt = /** @type {Record<number, number>} */ ({});
  for (const ym of fcMonths) {
    aportesFc[ym]  = investSavCats.reduce((s, c) => s + ((catData[c.id] || {}).fc?.[ym] || 0), 0);
    aportesBgt[ym] = investSavCats.reduce((s, c) => s + (budgeted[c.id]?.[ym] || 0), 0);
  }
  return { aportesFc, aportesBgt };
}

/**
 * Shapes the return value of fetchBudgetForecastData() into a lean JSON payload
 * suitable for the web forecast page. All monetary values remain in cents.
 *
 * @param {object} data  Return value of fetchBudgetForecastData()
 * @param {object} [big4Cfg]  `_big4Cfg()` from daemon/pagedata.js — enables the
 *                            Big-4 projetado chart (null omits it from the payload).
 * @param {number} [saldoBase]  Saldo (centavos) no **fechamento do mês anterior** —
 *   `fetchCashOpeningBalance(db, <1º dia do mês corrente>)` (actual/historico.js).
 *   Sem isso `acumulado`/`kpis.saldoFimAno` são só o resultado líquido do período,
 *   não um saldo projetado (hero e "Fundo do caixa" dependem deste número).
 *   **Tem que ser o fechamento do mês anterior, não o saldo vivo**: `months[0]` é o
 *   mês corrente inteiro (realizado + pendente, ver `_buildCatData`), então ancorar
 *   no saldo de hoje somaria de novo o que já foi realizado no mês — erro que cresce
 *   de ~0 no dia 1 até um mês inteiro de resultado no dia 31. O mesmo corte tira da
 *   âncora as transações de data futura já lançadas, que o forecast projeta pela
 *   mediana da categoria.
 * @param {number} [saldoHoje]  Saldo vivo (centavos) — só para exibição/tooltip, nunca
 *   para ancorar a série. Default: `saldoBase`.
 * @returns {object}
 */
/** Meses da janela de divergências; payload antigo (cache) não traz o campo e
 * a regra é a mesma de `_compute`: meses com orçamento, senão todos.
 * @param {number[]|undefined} divMonths @param {number[]} fcMonths @param {boolean[]} budgetCoverage */
function _forecastDivergenceMonths(divMonths, fcMonths, budgetCoverage) {
  if (divMonths && divMonths.length) return divMonths;
  return budgetCoverage.some(Boolean) ? fcMonths.filter((_, i) => budgetCoverage[i]) : fcMonths;
}

/**
 * Decomposição canônica de um mês da Projeção — a mesma para a web e o e-mail.
 * Resultado = receita − despesa operacional; aporte e transferência só entram
 * na variação de caixa (aporte com sinal de saída, transferência no sinal que
 * já vem do caixa).
 * @param {{income: number, expense: number, contributions?: number, transfers?: number}} o
 * @returns {{income: number, expense: number, contributions: number, transfers: number,
 *   saldo: number, cashVariation: number}}
 */
function forecastMonthBreakdown({ income, expense, contributions = 0, transfers = 0 }) {
  const saldo = income - expense;
  return {
    income,
    expense,
    contributions,
    transfers,
    saldo,
    cashVariation: saldo - contributions + transfers,
  };
}

/**
 * Meses do payload da Projeção com a decomposição Caixa × Resultado:
 * `despesa` é operacional, `aportes` e `transferencias` são transferências
 * (só o caixa as desconta/soma) e `saldo` é o resultado. Mantém
 * `saldoOrcado` como par do "Não alocado" e o resultado orçado à parte.
 * @param {any} args
 * @returns {{months: any[], resultado: number}}
 */
function _shapeForecastMonths({
  data, fcMonths, saldoBase, moLabel, planCoverage,
  incFcHybrid, totExpFcHybrid, aportesFc, aportesBgt,
  expGrps, grpFcBgt, incFcBgt, fundedExpenses, projectedExpenses,
  fundingGap, fundingCoveragePct, fundingAvailable, fundingReason,
}) {
  let running = saldoBase;
  let resultado = 0;
  const months = fcMonths.map((ym, i) => {
    const receita = incFcHybrid[ym] || 0;
    // Resultado = receita − despesa operacional. Aporte é transferência: não é
    // despesa e não entra no resultado; só a reconciliação do caixa o desconta.
    const despesa = totExpFcHybrid[ym] || 0;
    // `transferencias` é o caixa com sinal (empréstimo recebido positivo,
    // amortização negativa) e também não entra no resultado.
    const breakdown = forecastMonthBreakdown({
      income: receita,
      expense: despesa,
      contributions: aportesFc[ym],
      transfers: (data.transferencias || {})[ym] || 0,
    });
    const { saldo, cashVariation } = breakdown;
    running += cashVariation;
    if (i >= (data.inicioTotais || 0)) resultado += saldo;

    const bgtOperational = expGrps
      .reduce((s, { grp }) => s + ((grpFcBgt[grp] || {})[ym] || 0), 0);
    // Saldo orçado é o par do "Não alocado": receita orçada menos despesa
    // operacional e aportes orçados. O resultado orçado (sem aportes) vai à parte.
    const saldoOrcado = (incFcBgt[ym] || 0) - bgtOperational - aportesBgt[ym];

    return {
      ym,
      label: moLabel(ym),
      receita,
      despesa,
      aportes: breakdown.contributions,
      saldo,
      transferencias: breakdown.transfers,
      transferenciasItens: data.transferenciasItens?.[ym] || [],
      acumulado: running,
      fundedExpenses: fundedExpenses[ym] ?? null,
      projectedExpenses: projectedExpenses[ym] ?? despesa + breakdown.contributions,
      fundingGap: fundingGap[ym] ?? null,
      fundingCoveragePct: fundingCoveragePct[ym] ?? null,
      fundingAvailable: fundingAvailable[ym] === true,
      fundingReason: fundingReason[ym] || null,
      toBudget: data.toBudget?.[ym] ?? null,
      // Receita orçada exposta à parte para o cliente montar a série do modo
      // "Orçado" inteira; null em mês sem nenhuma linha de orçamento, que não
      // pode ser lido como "orçou zero".
      receitaOrcada: planCoverage[i] ? (incFcBgt[ym] || 0) : null,
      saldoOrcado: planCoverage[i] ? saldoOrcado : null,
    };
  });
  const split = _currentMonthSplit(data);
  if (split) {
    const atual = months.find((m) => m.ym === data.currentMo);
    if (atual) Object.assign(atual, split);
  }
  return { months, resultado };
}

/** Realizado × pendente do mês em andamento, somado por categoria. O `fc` do
 * mês já é a soma dos dois: separar não duplica. Fora dele não há coluna.
 * @param {any} data saída de `_compute`
 * @returns {{realizado: {receita: number, despesa: number, aportes: number},
 *   pendente: {receita: number, despesa: number, aportes: number}}|null}
 */
function _currentMonthSplit(data) {
  if (data.currentMo == null) return null;
  const soma = (/** @type {any[]|undefined} */ cats) => (cats || []).reduce((acc, c) => {
    const cd = (data.catData || {})[c.id] || {};
    acc.realizado += Number(cd.curMoRealized) || 0;
    acc.pendente += Number(cd.curMoPending) || 0;
    return acc;
  }, { realizado: 0, pendente: 0 });
  const receita = soma(data.incCats);
  const despesa = soma(data.expCats);
  const aportes = soma(data.investSavCats);
  return {
    realizado: { receita: receita.realizado, despesa: despesa.realizado, aportes: aportes.realizado },
    pendente: { receita: receita.pendente, despesa: despesa.pendente, aportes: aportes.pendente },
  };
}

function shapeForecastForWeb(data, big4Cfg, saldoBase = 0, saldoHoje = saldoBase) {
  const {
    fcMonths, incFcH2,
    incFcHybrid, totExpFcHybrid,
    grpFcBgt,
    incFcBgt,
    expGrps, catData, catById,
    oneoffs, fcLabel, histLabel, divMonths,
  } = data;
  const fundedExpenses = data.fundedExpenses || {};
  const projectedExpenses = data.projectedExpenses || {};
  const fundingGap = data.fundingGap || {};
  const fundingCoveragePct = data.fundingCoveragePct || {};
  const fundingAvailable = data.fundingAvailable || {};
  const fundingReason = data.fundingReason || {};
  const fundingByCategory = data.fundingByCategory || {};
  const fundingCarriedInByCategory = data.fundingCarriedInByCategory || {};
  const fundingAllocatedByCategory = data.fundingAllocatedByCategory || {};
  const budgeted = data.budgeted || {};
  const expCats = data.expCats || [];
  const incCats = data.incCats || [];
  const investSavCats = data.investSavCats || [];
  const envelope = data.budgetMode === 'envelope';
  const { aportesFc, aportesBgt } = _aportesByMonth(fcMonths, investSavCats, catData, budgeted);
  const crossesYear = fcMonths.length > 0
    && Math.floor(fcMonths[0] / 100) !== Math.floor(fcMonths[fcMonths.length - 1] / 100);
  const moLabel = (/** @type {number} */ ym) =>
    crossesYear ? _moLabelYear(ym) : MONTH_ABR[ym % 100];
  // Months that have at least one reflect_budgets row — future months the user
  // hasn't budgeted yet (typically next year's) must not read as "budget = 0".
  const budgetedMoSet = data.budgetedMoSet instanceof Set
    ? data.budgetedMoSet
    : new Set(Object.values(budgeted).flatMap((perMonth) =>
      Object.keys(perMonth).map(Number)));
  const budgetCoverage = fcMonths.map((ym) => budgetedMoSet.has(ym));
  // `divMonths` do servidor; payload antigo (cache) não traz o campo e a
  // janela é a mesma regra de `_compute`: meses com orçamento, senão todos.

  // `budgetCoverage` responde "este mês tem snapshot de orçamento?" — em
  // Envelope isso é verdade para todo mês do arquivo, inclusive os anteriores à
  // migração, cujo snapshot é válido e VAZIO. As séries de PLANO respondem
  // outra pergunta: "este mês tem plano Tracking?". `planByCategory` só é
  // preenchido em Tracking, então sem esta segunda cobertura elas sairiam `0`
  // onde deveriam sair `null` — e zero, aqui, significa "orçou zero". Nenhum
  // renderer Envelope desenha essas linhas hoje; o payload é que não pode
  // afirmar o que não sabe.
  const isEnvelopeForecast = data.budgetMode === 'envelope';
  const planCoverage = isEnvelopeForecast ? fcMonths.map(() => false) : budgetCoverage;

  // Build months[] with running cumulative sum — signed, no Math.abs(). Starts
  // from saldoBase (fechamento do mês anterior): sem isso "acumulado" é só o
  // resultado líquido do período, não um saldo (ver doc do parâmetro).
  const { months, resultado } = _shapeForecastMonths({
    data, fcMonths, saldoBase, moLabel, planCoverage,
    incFcHybrid, totExpFcHybrid, aportesFc, aportesBgt,
    expGrps, grpFcBgt, incFcBgt, fundedExpenses, projectedExpenses,
    fundingGap, fundingCoveragePct, fundingAvailable, fundingReason,
  });

  // Incerteza mensal do total: dispersões por categoria somadas em quadratura.
  // Assume categorias independentes, o que **subestima** — gasto é correlacionado
  // (mês de viagem sobe restaurante). É um piso da incerteza, não a incerteza.
  // Só entra categoria fora de agendamento: agendamento é valor conhecido, não
  // estimativa, e inflar a banda com ele fingiria dúvida onde não há.
  // Dispersão por categoria exposta à parte: com uma categoria fora do cenário
  // what-if, a banda tem que encolher junto. Só as que entram na soma acima —
  // recompor no cliente a partir de outra lista daria uma banda diferente da
  // que o servidor desenhou quando nada está desligado.
  const sigmaByCat = /** @type {Record<string, number>} */ ({});
  for (const c of expCats.concat(investSavCats)) {
    const cd = catData[c.id] || {};
    if (cd.isDriven || !cd.sigma) continue;
    sigmaByCat[c.id] = cd.sigma;
  }
  const sigmaMes = Math.round(Math.sqrt(
    Object.values(sigmaByCat).reduce((s, v) => s + Math.pow(v, 2), 0)));

  const cumulative = months.map((m) => m.acumulado);
  // saldoFimAno é dezembro do ano do primeiro mês somado: em dezembro, o do ano
  // seguinte. Sem dezembro na janela (shapes legadas), vale o último mês.
  const inicioTotais = Number(data.inicioTotais || 0);
  const decIdx = fcMonths.length > inicioTotais
    ? fcMonths.indexOf(Math.floor(fcMonths[inicioTotais] / 100) * 100 + 12)
    : -1;
  const saldo12m = cumulative.length > 0 ? cumulative[cumulative.length - 1] : 0;
  const saldoFimAno = decIdx >= 0 ? cumulative[decIdx] : saldo12m;

  // Grade mês a mês agrupada por bucket Ramit: cada categoria (despesa
  // operacional + Aportes) é classificada por categoria e re-agregada em
  // bucket → grupo do Actual → categoria. Valores só de catData.fc, então
  // Σ buckets = totExpFcHybrid + aportes = despesa (reconcilia). Cada cat
  // carrega `id` estável para o toggle what-if no cliente.
  const bucketSets = _bucketSetsForecast(
    expCats, investSavCats, big4Cfg, data.aporteCategoryIds);
  const catVals = (/** @type {{id:string}} */ c) =>
    fcMonths.map((ym) => (((catData[c.id] || {}).fc || {})[ym] || 0));
  // Série paralela do orçado, para o cliente poder trocar de base sem outro
  // request. Mesma forma de `values`, para a grade e o cenário what-if rodarem
  // a mesma aritmética nas duas.
  const catValsBgt = (/** @type {{id:string}} */ c) =>
    fcMonths.map((ym, i) =>
      planCoverage[i] ? (budgeted[c.id]?.[ym] || 0) : null);
  const fundingVals = (/** @type {{id:string}} */ c) =>
    fcMonths.map((ym) => fundingByCategory[c.id]?.[ym] ?? null);
  const fundingCarriedInVals = (/** @type {{id:string}} */ c) =>
    fcMonths.map((ym) => fundingCarriedInByCategory[c.id]?.[ym] ?? null);
  const fundingAllocatedVals = (/** @type {{id:string}} */ c) =>
    fcMonths.map((ym) => fundingAllocatedByCategory[c.id]?.[ym] ?? null);
  const fundingTotal = (/** @type {Array<number|null>} */ values) =>
    values.every((value) => value == null) ? null
      : values.reduce((/** @type {number} */ sum, value) => sum + (value ?? 0), 0);
  const sumVals = (/** @type {number[][]} */ arrs) =>
    fcMonths.map((_, i) => arrs.reduce((s, a) => s + a[i], 0));
  const sumNullableVals = (/** @type {Array<Array<number|null>>} */ arrs) =>
    fcMonths.map((_, i) => planCoverage[i]
      ? arrs.reduce((s, a) => s + (a[i] ?? 0), 0)
      : null);

  // A grade é lista de consulta: fontes, grupos e categorias em ordem
  // alfabética (como em Relatórios), não na ordem do Actual. "Sem categoria"
  // sintético (caixa sem categoria visível) fica por último, como sempre ficou.
  const incomeSources = sortByLabel(incCats, (c) => c.cat).map((c) => ({
    id: c.id,
    cat: c.cat,
    grp: c.grp,
    values: catVals(c),
    valuesBgt: catValsBgt(c),
    ...(envelope ? {
      fundingValues: fundingVals(c),
      fundingTotal: fundingTotal(fundingVals(c)),
      fundingCarriedInValues: fundingCarriedInVals(c),
      fundingAllocatedValues: fundingAllocatedVals(c),
    } : {}),
  }));

  const byBucket = new Map();
  for (const c of expCats.concat(investSavCats)) {
    const values = catVals(c);
    const valuesBgt = catValsBgt(c);
    const key = _bucketOf(c.id, bucketSets);
    if (!byBucket.has(key)) byBucket.set(key, new Map());
    const gm = byBucket.get(key);
    if (!gm.has(c.grp)) gm.set(c.grp, { grp: c.grp, cats: [] });
    gm.get(c.grp).cats.push({
      id: c.id, cat: c.cat, values, valuesBgt, ..._scenarioFields(catData[c.id], fcMonths),
      ...(envelope ? {
        fundingValues: fundingVals(c),
        fundingTotal: fundingTotal(fundingVals(c)),
        fundingCarriedInValues: fundingCarriedInVals(c),
        fundingAllocatedValues: fundingAllocatedVals(c),
      } : {}),
    });
  }

  const buckets = _gradeBuckets(byBucket, sumVals, sumNullableVals);

  const shapedOneoffs = (oneoffs || []).map((o) => ({
    name: o.name,
    occ: (o.occ || []).slice(), months: (o.occ || []).map(moLabel),
    amt: o.amt,
    // catId cru além do nome: é por ele que o cliente sabe se a categoria está
    // fora do cenário what-if. Nome não serve — duas categorias podem repetir
    // rótulo em grupos diferentes.
    catId: o.catId ?? null,
    category: (catById[o.catId] || {}).cat ?? null, ...(o.divergence ? { divergence: true } : {}),
  }));

  // Divergências forecast × orçado: computadas em _compute (filtro de meses
  // orçados compartilhado com o renderer de email). A lista vai INTEIRA e COM
  // id — o corte do top 20 é do cliente, porque o cenário what-if muda quem
  // são as 20 maiores. E `divTotals` soma todas as categorias, não só as
  // exibidas: sem os totais das que ficam fora do top 20, desligar uma delas
  // deixaria a linha de total errada, sem nada na tela denunciando.
  const divergences = data.divergences || [];
  const divergLabel = data.divergLabel || '';
  const divTotals = data.divTotals || null;

  const big4Forecast = _computeBig4Forecast(data, big4Cfg, moLabel);

  // Contagem legada + cópia alinhada: o cliente novo decide a base e preserva
  // lacunas pela segunda; consumidores antigos continuam lendo a primeira.
  const mesesOrcados = planCoverage.filter(Boolean).length;

  return {
    fcLabel,
    histLabel,
    // Mês em andamento (YYYYMM) exposto no payload: a separação realizado ×
    // pendente só é colada nele, mas quem lê a série precisa saber QUAL mês é
    // sem depender do relógio do cliente (a ferramenta MCP usa isto).
    currentMo: data.currentMo ?? null,
    budgetMode: data.budgetMode || 'tracking', aporteCatIds: _aporteIds(data),
    mesesOrcados,
    inicioTotais,
    budgetCoverage: budgetCoverage.slice(),
    incomeSources,
    kpis: {
      saldoBase,
      saldoHoje,
      saldoFimAno,
      saldo12m,
      // Resultado da janela (receita − despesa operacional): não inclui aporte,
      // transferência nem saldo de abertura. O caixa (`saldo12m`) é o número
      // que reconcilia os três.
      result12m: resultado,
      sigmaMes,
      sigmaByCat,
      receitaTotal: incFcH2,
      // Σ months[].despesa, não totFcH2: `catSummary` filtra categorias com forecast
      // líquido ≤ 0 e sem orçado (reembolso), que a grade continua somando — o card
      // "Despesa" e a linha "Despesa total" mostravam números diferentes. Aporte
      // fica fora desta soma: é transferência, não despesa.
      despesaTotal: months.slice(inicioTotais).reduce((s, m) => s + m.despesa, 0),
    },
    months,
    cumulative,
    buckets,
    oneoffs: shapedOneoffs,
    divergences,
    divMonths: _forecastDivergenceMonths(divMonths, fcMonths, budgetCoverage).slice(),
    divergLabel,
    divTotals,
    fundingByCategory: data.fundingByCategory || {},
    fundedExpenses,
    projectedExpenses,
    fundingGap,
    fundingCoveragePct,
    toBudget: data.toBudget || {},
    fundingAvailable,
    fundingReason,
    fundingReferenceMonth: data.fundingReferenceMonth ?? null,
    fundingDivergences: data.fundingDivergences || [],
    fundingDivMonths: data.fundingDivMonths || [],
    fundingDivergLabel: data.fundingDivergLabel || '',
    fundingDivTotals: data.fundingDivTotals || null,
    inactiveTrackingPlan: data.inactiveTrackingPlan || null,
    big4Forecast,
  };
}

module.exports = {
  fetchBudgetForecastData,
  _routeKnownEvents,
  forecastWindowMonths,
  PAGE_WINDOW,
  median,
  scheduleCategory,
  expandSchedule,
  _coverEstimate,
  MONTH_ABR,
  shapeForecastForWeb,
  forecastMonthBreakdown,
  _realizedTransfers,
  _realizedUnallocatedAdjustment,
  computeForecastDivergences,
  computeFundingDivergences,
  computeNetWorthProjection,
  essentialResidual,
  fetchEssentialResidual,
  _bucketSetsForecast,
};
