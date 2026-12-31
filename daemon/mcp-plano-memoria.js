'use strict';
// @ts-check
// Memória de cálculo do `plano` (somente leitura): por pilar, o orçado, o realizado, o saldo
// orçamentário (orçado − realizado), o teto estratégico, a margem estratégica (teto − realizado), o
// percentual preciso, os limiares, os estados independentes e a reconciliação com as categorias.
// Nenhuma regra é refeita: o estado vem de `evaluatePillar`, que decide pela razão não arredondada.

const T = require('./ferramentas/comum.js');
const { baseCents, incomeBridge, isUnconfiguredAporte } = require('./mcp-plano-ponte.js');
const { allowanceMemory, salaryLiquidityReason } = require('./mcp-livre-memoria.js');
const { comNatureza } = require('./ferramentas/natureza.js');
const { categoriasPorPilar, totalCategorias } = require('../actual/categoria-pilar.js');
const { fixedBridge } = require('./mcp-plano-fixos.js');
const { WARN_APPROACH_RATIO } = require('../actual/plano.js');

const PILLARS = Object.freeze([['fixed', 'fixos', 'teto'], ['guiltFree', 'gastoLivre', 'teto'],
  ['investment', 'investimentos', 'alvo'], ['savings', 'reserva', 'alvo']]);
const REASONS = Object.freeze({ no_income: 'sem_receita_base', not_configured: 'pilar_nao_configurado',
  categories_not_configured: 'categorias_nao_configuradas', categories_not_found: 'categorias_nao_encontradas' });
const CONFIG_REASONS = new Set(['not_configured', 'categories_not_configured', 'categories_not_found']);
const STATE_REASONS = Object.freeze({ ok: 'abaixo_da_atencao', zero: 'sem_gasto', warn: 'proximo_do_teto', fail: 'acima_do_teto' });
const FLOOR_STATE_REASONS = Object.freeze({ ok: 'minimo_atingido', warn: 'proximo_do_minimo', fail: 'abaixo_do_minimo' });
const BUCKET_OF = Object.freeze({ fixos: 'fixos', gastoLivre: 'guiltFree' });

const round = (/** @type {number} */ value, /** @type {number} */ places) => Math.round(value * 10 ** places) / 10 ** places;
const finite = (/** @type {any} */ value) => (Number.isFinite(value) ? value : null);

/** Valor em reais; sem valor, `valor: null` com o motivo (nunca 0). @param {number|null} cents @param {string} motivo */
function money(cents, motivo) {
  return cents === null ? { valor: null, motivo } : { valor: T.reais(cents) };
}

/** Último dia coberto pelo cálculo: hoje no mês corrente, o fim do mês no fechado, nenhum no futuro. */
function cutDate(/** @type {string} */ month, /** @type {string} */ regime, /** @type {string} */ today) {
  if (regime === 'current') return today;
  if (regime !== 'closed') return null;
  const lastDay = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
  return `${month}-${String(lastDay).padStart(2, '0')}`;
}

/** @param {any} item @param {number|null} base @param {number|null} ratioMax */
function ceiling(item, base, ratioMax) {
  if (!item.state) return { teto: money(null, 'pilar_nao_configurado'), tetoPct: null };
  if (item.state === 'unavailable' && CONFIG_REASONS.has(item.reason)) return { teto: money(null, REASONS[item.reason]), tetoPct: null };
  if (base === null) return { teto: money(null, 'sem_receita_base'), tetoPct: null };
  if (finite(item.targetAmount) === null) return { teto: money(null, 'teto_ausente'), tetoPct: null };
  const tetoPct = finite(ratioMax) === null ? round(item.targetAmount / base * 100, 2) : round(ratioMax * 100, 4);
  return { teto: money(item.targetAmount, 'teto_ausente'), tetoPct };
}

/** Limiares da decisão: a atenção começa em 80% do teto e o estouro, no teto. */
function thresholds(/** @type {any} */ item, /** @type {number|null} */ tetoPct) {
  if (tetoPct === null) return null;
  return { atencaoPct: round(tetoPct * WARN_APPROACH_RATIO, 4), tetoPct,
    atencaoValor: T.reais(Math.round(item.targetAmount * WARN_APPROACH_RATIO)), tetoValor: T.reais(item.targetAmount) };
}

/** @param {any} budget `{cents, motivo}` do orçamento explícito @param {number|null} realized */
function budgetState(budget, realized) {
  if (finite(budget?.cents) === null) return { estado: 'unavailable', motivo: budget?.motivo ?? 'sem_dado' };
  if (realized === null) return { estado: 'unavailable', motivo: 'realizado_indisponivel' };
  return realized > budget.cents ? { estado: 'excedido', motivo: 'realizado_acima_do_orcado' }
    : { estado: 'dentro', motivo: 'realizado_dentro_do_orcado' };
}

/** @param {any} item @param {boolean} cap `true` para pilar de teto, `false` para piso (o `ok` do piso é mínimo atingido) */
function strategyState(item, cap) {
  if (!item.state) return { estado: 'unavailable', motivo: 'pilar_nao_configurado' };
  if (item.state === 'unavailable') return { estado: 'unavailable', motivo: REASONS[item.reason] ?? item.reason ?? 'sem_dado' };
  const reasons = cap ? STATE_REASONS : FLOOR_STATE_REASONS;
  return { estado: item.state, motivo: reasons[item.state] ?? item.state };
}

/** Uma categoria: o saldo é orçado − realizado; orçado zero com gasto não prova orçamento gravado. @param {any} category */
function categoryOut(category) {
  const { realizado, orcado } = category;
  const saldo = realizado === null ? null : orcado - realizado;
  const semOrcamento = orcado === 0 && realizado !== null && realizado > 0;
  const estado = realizado === null ? 'unavailable' : semOrcamento ? 'sem_orcamento' : saldo !== null && saldo < 0 ? 'excedido' : 'dentro';
  return { id: category.id, nome: category.nome, grupo: category.grupo, orcado: T.reais(orcado), realizado: T.reais(realizado),
    saldoOrcamentario: T.reais(saldo), estado, ...(semOrcamento ? { motivo: 'orcado_zero_ou_nao_gravado' } : {}) };
}

/**
 * Soma das categorias contra o total do pilar; o residual é o que as categorias não explicam. O realizado do pilar
 * é o valor exposto como `realizado` (`item.amount`); em mês futuro ele é o orçado projetado, não atividade.
 * @param {any[]} categories @param {any} bucket @param {number|null} pillarRealized @param {boolean} future
 */
function reconciliation(categories, bucket, pillarRealized, future) {
  const side = (/** @type {'realizado'|'orcado'} */ field, /** @type {number|null} */ total) => {
    const sum = totalCategorias(categories, field);
    return { categorias: T.reais(sum), pilar: T.reais(total), residual: sum === null || total === null ? null : T.reais(total - sum) };
  };
  const realizado = side('realizado', pillarRealized);
  return { realizado: future ? { ...realizado, base: 'orcado_projetado', motivo: 'mes_futuro_realizado_do_pilar_e_o_orcado' } : realizado,
    orcado: side('orcado', finite(bucket?.budgeted)) };
}

/** @param {any} data @param {string} key chave do pilar no relatório */
function ratioMaxOf(data, key) {
  return key === 'fixed' ? data.fixedRatioMax : key === 'guiltFree' ? data.guiltFreeRatioMax : null;
}

/** Memória de um pilar. @param {{data: any, key: string, kind: string, base: number|null}} input */
function pillarAmounts({ data, key, kind, base }) {
  const item = data.pillars?.[key] ?? {};
  if (kind === 'alvo' && isUnconfiguredAporte(item)) {
    return { realizado: null, alvo: null, estados: { estrategia: strategyState(item, false) } };
  }
  const budget = data.explicitBudget?.[key];
  const realized = finite(item.amount);
  const cap = kind === 'teto';
  const { teto, tetoPct } = cap ? ceiling(item, base, ratioMaxOf(data, key)) : { teto: null, tetoPct: null };
  const orcado = comNatureza(T.reais(budget?.cents), 'budgeted', budget?.motivo);
  const saldoCents = finite(budget?.cents) !== null && realized !== null ? budget.cents - realized : null;
  const margemCents = cap && teto?.valor !== null && teto !== null && realized !== null ? item.targetAmount - realized : null;
  return { tipoAlvo: kind, orcado, realizado: T.reais(realized), receitaBase: T.reais(base),
    saldoOrcamentario: money(saldoCents, orcado.motivo ?? 'realizado_indisponivel'),
    ...(cap ? { tetoEstrategico: teto, margemEstrategica: money(margemCents, teto?.motivo ?? 'realizado_indisponivel') }
      : { alvo: money(finite(item.targetAmount), 'sem_alvo'), margemEstrategica: { valor: null, motivo: 'nao_se_aplica_a_piso' } }),
    pctPreciso: base !== null && realized !== null ? round(realized / base * 100, 2) : null,
    limiares: cap ? thresholds(item, tetoPct) : null,
    estados: { orcamento: cap ? budgetState(budget, realized) : { estado: 'nao_se_aplica', motivo: 'pilar_de_piso' }, estrategia: strategyState(item, cap) } };
}

/** @param {any} data @param {string} key @param {string} name @param {string} kind
 * @param {number|null} base @param {ReturnType<typeof categoriasPorPilar>} categories */
function pillarMemory(data, key, name, kind, base, categories) {
  const amounts = pillarAmounts({ data, key, kind, base });
  const bucket = BUCKET_OF[/** @type {'fixos'|'gastoLivre'} */ (name)];
  const own = bucket ? categories[name].map(categoryOut) : null;
  return { ...amounts,
    ...(key === 'fixed' ? { ponteRealizado: fixedBridge(data, categories.fixos) } : {}),
    categorias: own, reconciliacao: own ? reconciliation(categories[name], data[bucket], finite(data.pillars?.[key]?.amount), data.regime === 'future') : null };
}

/**
 * Memória de cálculo de todos os pilares, na unidade do `plano` (reais).
 * @param {any} data montagem da tela Plano @param {{month: string, today: string, base: number|null}} context
 */
function planMemory(data, { month, today, base }) {
  const categories = categoriasPorPilar(data);
  return { dataCorte: cutDate(month, data.regime, today), receitaBase: T.reais(base),
    referenciaDoRealizado: data.regime === 'future' ? 'orcado' : 'realizado',
    pilares: Object.fromEntries(PILLARS.map(([key, name, kind]) => [name, pillarMemory(data, key, name, kind, base, categories)])),
    categoriasSemPilar: categories.semPilar.map(category => ({ id: category.id, nome: category.nome, grupo: category.grupo, pilar: null,
      orcado: T.reais(category.orcado), realizado: T.reais(category.realizado), motivo: 'categoria_fora_dos_pilares' })) };
}

/** Liquidez e ponte da receita-base de Gasto livre, para o MCP.
 * @param {any} data @param {any} budget @param {string} today */
function guiltFreeDetails(data, budget, today) {
  const mode = data.budgetSemantics?.mode ?? data.allocation?.budgetMode ?? null;
  const reason = data.regime !== 'current' ? 'liquidez_mes_corrente'
    : mode === 'envelope' ? 'modo_envelope' : salaryLiquidityReason(budget, today);
  return {
    pilar: pillarAmounts({ data, key: 'guiltFree', kind: 'teto', base: baseCents(data.income ?? {}) }),
    base: incomeBridge(data, mode),
    liquidez: reason ? { componentes: null, estados: { liquidez: { estado: 'unavailable', motivo: reason } } }
      : allowanceMemory(budget),
  };
}

module.exports = { planMemory, cutDate, guiltFreeDetails };
