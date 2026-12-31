'use strict';
// @ts-check
// Executores das ferramentas MCP `plano`, `lancamento_origem` e `regras` (somente leitura). Leem o
// mesmo montador da tela Plano, o lançamento como o banco o gravou e as regras do Actual; nada
// aqui escreve, e nenhum cálculo do plano, da captura ou das regras é refeito.

const T = require('./ferramentas/comum.js');
const { comNatureza } = require('./ferramentas/natureza.js');
const { baseCents, incomeBridge, pillarsBridge, isUnconfiguredAporte } = require('./mcp-plano-ponte.js');
const { planMemory } = require('./mcp-plano-memoria.js');
const D = require('./mcp-diagnostico.js');
const { accountCurrency } = require('../lib/format-shared.js');
const { descricaoDoLancamento } = require('../actual/captura.js');
const { ruleMatchesRow } = require('../actual/import-rules/coverage.js');
const { parsePayload } = require('../pluggy/payload.js');

const MONTHS_BACK = 24;
const MONTHS_AHEAD = 12;
const RULES_PAGE = 25;
const STAGE_ORDER = { pre: 0, post: 2 };
const INCOME_SOURCES = Object.freeze({ 'tracking-budget': 'orcado-receita', 'received-plus-schedules': 'recebido-mais-agendado',
  'received-only': 'so-recebido' });
const BASE_KINDS = Object.freeze({ median: 'mediana', projected: 'projetada', received: 'recebida' });
const PILLARS = Object.freeze([['fixed', 'fixos', 'teto'], ['guiltFree', 'gastoLivre', 'teto'],
  ['investment', 'investimentos', 'alvo'], ['savings', 'reserva', 'alvo']]);

const monthIndex = (/** @type {string} */ month) => Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7));

// ─── plano ────────────────────────────────────────────────────────────────────

/** @param {string} month @param {string} today */
function checkPlanMonth(month, today) {
  const distance = monthIndex(today) - monthIndex(month);
  if (distance > MONTHS_BACK || distance < -MONTHS_AHEAD) {
    throw T.toolError(`invalid_range: mes deve estar entre os últimos ${MONTHS_BACK} meses e os próximos ${MONTHS_AHEAD}`);
  }
}

/** As parcelas da receita-base, cada uma com a sua natureza. @param {any} income @param {any} budget */
function incomeParts(income, budget) {
  return { recebida: comNatureza(T.reais(income.receivedRaw ?? income.received), 'observed'),
    agendada: comNatureza(T.reais(income.scheduled), 'scheduled'),
    orcada: comNatureza(T.reais(budget?.cents), 'budgeted', budget?.motivo),
    mediana: comNatureza(T.reais(income.referenceBase), 'estimated') };
}

/** Receita-base como o cabeçalho da tela: valor, como foi escolhida e de onde vem. @param {any} income @param {string} regime @param {any} budget */
function incomeBase(income, regime, budget) {
  const base = income.pillarBase ?? income.effective;
  const receivedOnly = income.pillarBaseKind === 'projected' && income.source === 'received-only';
  const kind = regime === 'future' ? 'esperada' : receivedOnly ? 'recebida' : BASE_KINDS[income.pillarBaseKind] ?? null;
  return { valor: Number.isFinite(base) && base > 0 ? T.reais(base) : null, tipo: kind,
    origem: INCOME_SOURCES[income.source] ?? income.source ?? null, mesesDeReferencia: income.referenceMonths ?? null,
    recebida: T.reais(income.receivedRaw ?? income.received), agendada: T.reais(income.scheduled),
    orcada: T.reais(income.budgeted), mediana: T.reais(income.referenceBase), parcelas: incomeParts(income, budget) };
}

/** Alvo de aporte que o motor derivou: o piso percentual ou o agendado do mês. @param {any} item */
function derivedTarget(item) {
  const target = comNatureza(item.targetAmount > 0 ? T.reais(item.targetAmount) : null, 'target_derived',
    item.targetKind === undefined ? 'sem_dado' : 'sem_piso_nem_agendamento');
  if (target.valor === null) return { ...target, tipo: null };
  return item.targetKind === 'ratio' ? { ...target, tipo: 'piso', percentual: item.target } : { ...target, tipo: 'agendado' };
}

/** @param {any} pillars @param {any} budgets @param {any} [data] */
function pillarsOut(pillars, budgets, data = null) {
  return Object.fromEntries(PILLARS.map(([key, name, kind]) => {
    const item = pillars[key] ?? {};
    if (kind === 'alvo' && isUnconfiguredAporte(item)) {
      return [name, { valor: null, pct: null, alvo: null, estado: 'unavailable', motivo: item.reason,
        configurarEm: '/configuracao?aba=contas' }];
    }
    const budget = budgets?.[key];
    return [name, { tipoAlvo: kind, valor: T.reais(item.amount), pct: item.pct ?? null, alvoPct: item.target ?? null,
      alvoValor: T.reais(item.targetAmount), estado: item.state ?? 'unavailable', motivo: item.reason ?? null,
      orcamentoExplicito: comNatureza(T.reais(budget?.cents), 'budgeted', budget?.motivo),
      ...(key === 'investment'
        ? { previdenciaExtraordinaria: T.reais(data?.investimento?.payrollExtraordinary ?? 0) } : {}),
      alvo: kind === 'alvo' ? derivedTarget(item) : null }];
  }));
}

/** @param {any} data */
function blocksOut(data) {
  const block = (/** @type {any} */ item, /** @type {boolean} */ flow) => ({ orcado: T.reais(item?.budgeted),
    realizado: T.reais(flow ? item?.netFlow ?? item?.spent : item?.spent) });
  return { fixos: block(data.fixos, false), gastoLivre: block(data.guiltFree, false), outros: block(data.other, false),
    investimentos: block(data.investimento, true), reserva: block(data.reserva, true) };
}

/** A barra de composição do Plano. @param {any} allocation @param {any} pillars */
function compositionOut(allocation, pillars) {
  if (!allocation) return null;
  const { parcels = {}, withdrawals = {} } = allocation;
  return { receitaBase: T.reais(allocation.incomeBasis),
    receitaExtraordinaria: { valor: T.reais(allocation.extraordinaryIncome ?? 0), natureza: 'observed' },
    ...(allocation.payrollPensionExtraordinary > 0
      ? { previdenciaExtraordinaria: comNatureza(T.reais(allocation.payrollPensionExtraordinary), 'observed') } : {}),
    usos: { fixos: T.reais(parcels.fixed), gastoLivre: T.reais(parcels.guiltFree), outros: T.reais(parcels.other),
    investimentos: isUnconfiguredAporte(pillars?.investment) ? null : T.reais(parcels.investment),
    ...(parcels.payrollPension > 0 ? { previdenciaEmFolha: T.reais(parcels.payrollPension) } : {}),
    reserva: isUnconfiguredAporte(pillars?.savings) ? null : T.reais(parcels.savings) },
  usoLiquido: T.reais(allocation.signedUses), resgates: T.reais(withdrawals.total), naoAlocado: T.reais(allocation.unallocated),
  deficit: T.reais(allocation.deficit), amortizacaoConsignado: T.reais(allocation.consignadoPrincipal),
  consignadoSemComposicao: comNatureza(T.reais(allocation.consignadoSemComposicao), 'observed'),
  aOrcar: allocation.budgetMode === 'envelope' ? T.reais(allocation.toBudget) : null };
}

/** plano: o Plano Consciente do mês, pelo mesmo montador da tela. */
async function plan(/** @type {any} */ sources, /** @type {any} */ args) {
  const today = sources.today();
  const month = args.mes ?? today.slice(0, 7);
  checkPlanMonth(month, today);
  const data = await sources.plano(month, { liquidez: true });
  const liquidity = data.guiltFreeDetails ? { liquidezAteSalario: data.guiltFreeDetails.liquidez } : {};
  if (!data.expenses) {
    return { month, regime: data.regime ?? null, disponivel: false, motivo: 'mês sem plano calculado: sem receita-base nem categorias configuradas',
      budgetMode: null, receitaBase: null, pilares: { ...pillarsOut({}, null, data), ponte: pillarsBridge(data, null) },
      blocos: blocksOut({}), composicao: null, memoria: null, ...liquidity };
  }
  const budgetMode = data.budgetSemantics?.mode ?? data.allocation?.budgetMode ?? null;
  const base = incomeBase(data.income ?? {}, data.regime, data.explicitBudget?.income);
  return { month, regime: data.regime ?? null, disponivel: true, budgetMode,
    receitaBase: { ...base, ponte: data.guiltFreeDetails?.base ?? incomeBridge(data, budgetMode) },
    pilares: { ...pillarsOut(data.pillars ?? {}, data.explicitBudget, data), ponte: pillarsBridge(data, budgetMode) }, blocos: blocksOut(data),
    composicao: compositionOut(data.allocation, data.pillars), memoria: planMemory(data, { month, today, base: baseCents(data.income) }), ...liquidity };
}

// ─── lancamento_origem ────────────────────────────────────────────────────────

const PLUGGY_FIELDS = Object.freeze([['description', 'descricao'], ['descriptionRaw', 'descricaoOriginal'], ['category', 'categoria'],
  ['type', 'tipo'], ['status', 'status'], ['operationType', 'operacao'], ['merchant.name', 'nomeLoja']]);

/** Só os campos de leitura do payload da Pluggy; ids, contas, documentos e tokens ficam de fora. @param {string|null} raw */
function pluggyFields(raw) {
  const payload = parsePayload(raw);
  if (!payload) return null;
  const read = (/** @type {string} */ key) => {
    const value = payload[key] ?? key.split('.').reduce((node, part) => node?.[part], /** @type {any} */ (payload));
    return typeof value === 'string' && value ? value : null;
  };
  return Object.fromEntries(PLUGGY_FIELDS.map(([key, name]) => [name, read(key)]));
}

async function findTransaction(/** @type {any} */ sources, /** @type {string} */ id) {
  const row = await sources.rawTransaction(id);
  if (!row) throw T.toolError('not_found: lançamento não encontrado; use um id de buscar_transacoes');
  return row;
}

/** Registro da captura que gravou o lançamento, sem o cartão. `null` sem a fonte, com falha ou sem registro. */
async function captureRecord(/** @type {any} */ sources, /** @type {string} */ id) {
  try {
    const record = (await sources.captureRecords?.() ?? []).find((/** @type {any} */ item) => item.txId === id);
    return record ? { estabelecimento: record.estabelecimento, valor: T.reais(record.valor), dia: record.dia, gravadaEm: record.gravadaEm } : null;
  } catch { return null; }
}

/** lancamento_origem: o dado cru de um lançamento, a captura e o texto da categorização por IA. */
async function transactionOrigin(/** @type {any} */ sources, /** @type {any} */ args) {
  const row = await findTransaction(sources, args.id);
  const capture = await captureRecord(sources, row.id);
  const stored = row.imported ? 'importacao' : row.scheduleId ? 'agendamento' : 'manual';
  const text = descricaoDoLancamento({ favorecido: row.payeeName, nota: row.notes, favorecidoImportado: row.importedPayee,
    ignorarNotas: sources.ignoredNotes?.() ?? [] });
  return { id: row.id, origem: D.refineOrigin(stored, row.id, capture ? new Set([row.id]) : null),
    banco: { data: row.date, valor: T.reais(row.amount), currency: accountCurrency(row.accountName), conta: row.accountName, descricaoBruta: row.importedPayee, nota: row.notes,
      favorecido: row.payeeName, categoria: row.categoryName },
    pluggy: pluggyFields(row.rawSynced), captura: capture,
    textoParaIA: { gravado: false, texto: text || null } };
}

// ─── regras ───────────────────────────────────────────────────────────────────

const NAMED_FIELDS = Object.freeze({ payee: 'payees', category: 'categories', account: 'accounts' });

/** Nomes por id de cada catálogo; catálogo que falha fica vazio (o valor sai sem nome). @param {any} sources */
async function readNames(sources) {
  const names = {};
  for (const [field, source] of Object.entries(NAMED_FIELDS)) {
    try { names[field] = new Map((await sources[source]()).map((/** @type {any} */ item) => [item.id, item.name])); } catch { names[field] = new Map(); }
  }
  return /** @type {Record<string, Map<string, string>>} */ (names);
}

/** @param {any} item @param {Record<string, Map<string, string>>} names */
function withName(item, names) {
  const lookup = names[item.field];
  const unit = item.field === 'amount' ? centsToReais(item.value) : item.value;
  const named = lookup && item.value !== null && item.value !== undefined
    ? { valorNome: Array.isArray(item.value) ? item.value.map((/** @type {string} */ id) => lookup.get(id) ?? null) : lookup.get(item.value) ?? null } : {};
  return { campo: item.field, operador: item.op, valor: unit, ...named };
}

/** Valores de `amount` no banco estão em centavos; aqui, reais. @param {any} value */
function centsToReais(value) {
  if (typeof value === 'number') return T.reais(value);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, typeof item === 'number' ? T.reais(item) : item]));
  return value;
}

/** @param {any} rule @param {Record<string, Map<string, string>>} names @param {Map<string, string>} created */
function presentRule(rule, names, created) {
  const actions = rule.actions.map((/** @type {any} */ action) => withName(action, names));
  const target = (/** @type {string} */ field) => actions.find((/** @type {any} */ action) => action.campo === field && action.operador === 'set');
  const category = target('category');
  const payee = target('payee');
  return { id: rule.id, stage: rule.stage, condicoesOperador: rule.conditionsOp,
    condicoes: rule.conditions.map((/** @type {any} */ item) => withName(item, names)), acoes: actions,
    categoria: category ? category.valorNome ?? null : null, favorecido: payee ? payee.valorNome ?? null : null,
    criadaEm: created.get(rule.id) ?? null, semCategoria: !category };
}

const stageRank = (/** @type {string|null} */ stage) => STAGE_ORDER[/** @type {'pre'|'post'} */ (stage)] ?? 1;

/** @param {any} item @param {string} needle */
function matchesSearch(item, needle) {
  const texts = [item.categoria, item.favorecido, ...item.condicoes.flatMap((/** @type {any} */ condition) =>
    [condition.valor, ...(Array.isArray(condition.valorNome) ? condition.valorNome : [condition.valorNome])])];
  return texts.some(text => typeof text === 'string' && text.toLowerCase().includes(needle));
}

/** Verdicts de cada regra contra o lançamento; `null` quando a regra não pode ser julgada. @param {any} row */
function verdictFor(row) {
  const view = { payee_id: row.payeeId, payee_name: row.payeeName, imported_payee: row.importedPayee, notes: row.notes, amount: row.amount,
    account_id: row.accountId, offbudget: row.offBudget ? 1 : 0, category_id: row.categoryId };
  return (/** @type {any} */ rule) => ruleMatchesRow(view, rule, { concrete: true });
}

async function managedCreation(/** @type {any} */ sources) {
  try { return new Map((await sources.managedRules?.() ?? []).map((/** @type {any} */ item) => [item.actualRuleId, item.adoptedAt])); } catch { return new Map(); }
}

/** regras: as regras de categorização, com busca, paginação e teste contra um lançamento. */
async function rules(/** @type {any} */ sources, /** @type {any} */ args) {
  const offset = T.decodeCursor(args.cursor);
  const [all, names, created] = await Promise.all([sources.rules(), readNames(sources), managedCreation(sources)]);
  const target = args.testar ? await findTransaction(sources, args.testar) : null;
  const judge = target ? verdictFor(target) : null;
  const ordered = [...all].sort((a, b) => stageRank(a.stage) - stageRank(b.stage));
  let inconclusive = 0;
  const kept = ordered.filter(rule => {
    if (!judge) return true;
    const verdict = judge(rule);
    if (verdict === null) inconclusive += 1;
    return verdict === true;
  });
  const needle = args.busca ? String(args.busca).toLowerCase() : null;
  const presented = kept.map(rule => presentRule(rule, names, created)).filter(item => !needle || matchesSearch(item, needle));
  return { total: presented.length, ...T.page(presented, offset, args.limite ?? RULES_PAGE), ...(target ? { inconclusivas: inconclusive } : {}) };
}

/** Fontes de produção das três ferramentas. */
function planoSources() {
  return {
    plano: (/** @type {string} */ month, /** @type {{categoriaEvidencias?: string, incluirZerosOmitidos?: boolean, liquidez?: boolean}} */ options = {}) =>
      require('./pagedata.js')._buildPlanoData(month, options),
    rawTransaction: (/** @type {string} */ id) => require('../actual/lancamento-bruto.js').fetchRawTransaction(id),
    rules: () => require('../actual/lancamento-bruto.js').fetchRules(),
    captureRecords: () => require('../actual/captura-store.js').capturaStore().listGravadas(),
    managedRules: () => require('../actual/lancamento-bruto.js').fetchManagedRuleDates(),
    ignoredNotes: () => [require('../lib/i18n.js').createLocaleContext(require('../config/config.js').localization.locale).t('captura:notes.wallet')],
  };
}

module.exports = { plan, transactionOrigin, rules, planoSources, checkPlanMonth };
