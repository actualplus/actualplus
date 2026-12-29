'use strict';
// @ts-check
// Adaptador do Pergunte para o catálogo único de ferramentas somente leitura: as oito
// consultas de plano continuam validadas contra os catálogos do servidor
// (`validatePlan`), e as demais ferramentas do catálogo são publicadas com o bloco
// genérico. Nada vira SQL, expressão ou caminho.
const { validatePlan, monthList, previousRange, excludedMatches, summarizeSpending, compareSpending, listTransactions } = require('../actual/pergunte.js');
const { narrationFacts } = require('./pergunte-facts.js');
const { accountsForIds, catalogMatches, catalogRows } = require('./ferramentas/catalogos.js');
const { contasComSaldo } = require('./ferramentas/contas.js');
const { blocoGenerico, fatosReais } = require('./pergunte-blocos.js');
const { cleanOutput } = require('./ferramentas/comum.js');
const { executarSomenteLeitura, executarDoCatalogo } = require('./ferramentas/execucao.js');
const { allowanceMemory, salaryLiquidityReason } = require('./mcp-livre-memoria.js');

const MAX_LOOKUP = 50;

/** No fio (prompt, navegador, histórico) os filtros de valor ficam em reais; centavos só dentro do plano validado. */
function wirePlan(plan) {
  const reais = value => (typeof value === 'number' ? value / 100 : value);
  return { ...plan, ...('minAmount' in plan ? { minAmount: reais(plan.minAmount) } : {}), ...('maxAmount' in plan ? { maxAmount: reais(plan.maxAmount) } : {}) };
}

/** Insumos ausentes de uma folga parcial, quando a API os informa. */
function partialReasons(budget) {
  const parts = budget.components || {};
  const reasons = [];
  if (parts.undatedCards > 0) reasons.push('undatedCards');
  if (parts.essentials === null) reasons.push('essentials');
  if (parts.marginSource && parts.marginSource !== 'manual' && parts.margin === null) reasons.push('margin');
  return reasons;
}

async function executePlan(plan, deps, today) {
  if (plan.kind === 'clarify') return { question: plan.question, options: plan.options, source: null };
  if (plan.kind === 'unsupported') return { suggestion: plan.suggestion || null, source: null };
  if (plan.kind === 'recurring') {
    const recurring = await deps.recurring();
    return { rows: recurring.active.map(item => ({ label: item.description, amount: item.amount })),
      total: recurring.monthlyTotal, asOf: recurring.asOf, source: { href: '/insights', type: 'recurring' } };
  }
  if (plan.kind === 'allowance') {
    const budget = await deps.allowance();
    // Preserve the dashboard's own semantics; do not substitute a missing salary horizon.
    if (salaryLiquidityReason(budget, today)) return { unavailable: true, source: { href: '/dashboard', type: 'allowance' } };
    return { total: budget.available, perDay: budget.perDay, until: budget.until,
      partial: !!budget.partial, partialReasons: partialReasons(budget), ...allowanceMemory(budget), source: { href: '/dashboard', type: 'allowance' } };
  }
  const from = plan.kind === 'compare' ? previousRange(plan).from : plan.from;
  const transactions = (await Promise.all(monthList(from, plan.to).map(month => deps.transactions(month)))).flat();
  const run = { compare: compareSpending, transactions: listTransactions }[plan.kind] || summarizeSpending;
  const result = run(transactions, plan, { maxGroups: deps.maxGroups, detailed: deps.detailed });
  const warning = result.missingAmount
    ? { warning: `${result.missingAmount} lançamento(s) sem valor ficaram fora das somas; os totais afetados são parciais` } : {};
  return { ...result, ...warning, ...excludedNotice(transactions, plan, result, from), source: { href: `/transacoes?de=${from}&ate=${plan.to}`, type: 'transactions' } };
}

/**
 * Quantos lançamentos entraram no resultado. `agregar` mensal devolve uma linha por mês mesmo
 * zerada; `lista` traz `listed` (todas as moedas) e `count` é só em reais. `comparar_periodos`
 * não tem contagem e o `byCurrency` dele traz `current`/`previous` no lugar de `count`.
 */
function selectedCount(result) {
  if (Number.isSafeInteger(result.listed)) return result.listed;
  const byCurrency = Array.isArray(result.byCurrency) ? result.byCurrency : null;
  if (byCurrency?.length && byCurrency.every(item => Number.isSafeInteger(item.count))) {
    return byCurrency.reduce((sum, item) => sum + item.count, 0);
  }
  if (Number.isSafeInteger(result.count)) return result.count;
  if (byCurrency && byCurrency.some(item => item.current || item.previous)) return 1;
  return (result.rows || []).length;
}

/**
 * Só no MCP (o plano traz `include`): lançamentos que casam com o filtro mas ficaram fora do perímetro.
 * Aparece quando o resultado veio vazio ou quando o filtro nomeia contas, para nunca devolver 0 mudo.
 */
function excludedNotice(transactions, plan, result, from) {
  if (!Array.isArray(plan.include)) return {};
  const empty = selectedCount(result) === 0;
  if (!empty && !plan.accountIds?.length) return {};
  const found = excludedMatches(transactions, { ...plan, from });
  if (!found.count) return {};
  const options = [...new Set(found.groups.map(item => item.reason))].join('|');
  const lead = empty && !result.missingAmount ? `Total zerado: ${found.count}` : String(found.count);
  return { excludedMatches: found, message: `${lead} lançamento(s) do filtro ficaram de fora; use incluir=[${options}]` };
}

/** Fonte conferível do resultado, com os nomes das categorias filtradas. */
function sourceOf(plan, result, catalogs) {
  if (!result.source) return null;
  const category = plan.categoryIds?.length
    ? plan.categoryIds.map(id => catalogs.categories.find(item => item.id === id)?.name).filter(Boolean).join(', ') : null;
  return { ...result.source, category };
}

const str = (max, extra = {}) => ({ type: 'string', maxLength: max, ...extra });
const ids = description => ({ type: 'array', description, items: str(64) });
const FILTERS = {
  categoryIds: ids('IDs exatos de listar_categorias'),
  payeeIds: ids('IDs exatos de listar_favorecidos'),
  accountIds: ids('IDs exatos de listar_contas'),
  minAmount: { type: 'number', minimum: 0, description: 'valor absoluto mínimo em reais' },
  maxAmount: { type: 'number', minimum: 0, description: 'valor absoluto máximo em reais' },
  text: str(100, { description: 'trecho buscado em notas e favorecido' }),
  flow: { type: 'string', enum: ['despesa', 'receita', 'ambos'], description: 'direção do fluxo: despesa, receita ou ambos (padrão: ambos)' },
};
const TAG_FILTERS = {
  tags: { type: 'array', items: str(100), description: 'tags exatas, com ou sem #; a caixa é ignorada e não há busca por trecho' },
  tagMatch: { type: 'string', enum: ['any', 'all', 'none'], description: 'any (padrão), all ou none; exige tags' },
  hasTags: { type: 'boolean', description: 'true só com alguma tag; false só sem tag (com tags exige tagMatch none)' },
};
const RANGE = { from: str(10, { description: 'YYYY-MM-DD' }), to: str(10, { description: 'YYYY-MM-DD, até hoje' }) };
const schema = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const RANGE_NOTE = ' Período de até 12 meses, começando nos últimos 24 e terminando até hoje.';

const DEFINITIONS = [
  { name: 'buscar_transacoes', description: 'Lista lançamentos (data, favorecido, categoria, conta, valor, notas, tags) com filtros, ordenados por valor ou data; no máximo 50 linhas, com total e contagem do que existe além do limite.' + RANGE_NOTE,
    inputSchema: schema({ ...RANGE, ...FILTERS, ...TAG_FILTERS,
      sort: { type: 'string', enum: ['amount', 'date'], description: 'classificar por amount (valor absoluto) ou date (data)' },
      order: { type: 'string', enum: ['asc', 'desc'], description: 'ordem asc ou desc (padrão: desc)' },
      limit: { type: 'integer', minimum: 1, maximum: MAX_LOOKUP, description: 'linhas por página (1–50; padrão: 50)' } }, ['from', 'to']) },
  { name: 'agregar', description: 'Soma líquida (estornos reduzem) por categoria, favorecido, mês, conta ou tag (padrão mês).' + RANGE_NOTE,
    inputSchema: schema({ ...RANGE, ...FILTERS, ...TAG_FILTERS,
      groupBy: { type: 'string', enum: ['category', 'payee', 'month', 'account', 'tag'], description: 'agrupar por category, payee, month, account ou tag (padrão: month)' } }, ['from', 'to']) },
  { name: 'comparar_periodos', description: 'Compara um mês com o anterior (mês parcial usa dias equivalentes), por categoria, favorecido ou conta. from é o dia 01 e to está no mesmo mês.',
    inputSchema: schema({ ...RANGE, ...FILTERS,
      groupBy: { type: 'string', enum: ['category', 'payee', 'account'], description: 'agrupar por category, payee ou account (padrão: category)' } }, ['from', 'to']) },
  { name: 'listar_categorias', description: 'Categorias do orçamento (id e nome); busca opcional por nome.',
    inputSchema: schema({ busca: str(100, { description: 'trecho do nome; omitido, devolve todas' }) }) },
  { name: 'listar_favorecidos', description: 'Favorecidos mais usados nos últimos 12 meses (id e nome), buscados por trecho do nome.',
    inputSchema: schema({ busca: str(100, { description: 'trecho do nome do favorecido' }),
      limite: { type: 'integer', minimum: 1, maximum: 20, description: 'linhas por página (1–20; padrão: 20)' } }, ['busca']) },
  { name: 'listar_contas', description: 'Contas abertas (id e nome); busca opcional por nome. Informa o total que casa.',
    inputSchema: schema({ busca: str(100, { description: 'trecho do nome; omitido, devolve todas' }),
      incluirEncerradas: { type: 'boolean',
        description: 'inclui contas encerradas, marcadas com closed (padrão: false)' } }) },
  { name: 'recorrentes', description: 'Pagamentos mensais recorrentes detectados (detecção, não prova de assinatura).', inputSchema: schema({}) },
  { name: 'livre_ate_salario', description: 'Valor livre até o salário, como no Dashboard (pode ser indisponível ou parcial).', inputSchema: schema({}) },
];

/** Mensagem completa (código e detalhe) para o modelo corrigir a entrada. */
function explain(error) {
  return Object.assign(new Error(`${error.message}${error.detail ? `: ${error.detail}` : ''}`), { code: error.message });
}

/**
 * Catálogo publicado no Pergunte: as mesmas ferramentas do MCP, sem cursor, com o
 * período obrigatório das consultas de plano. Carregado só quando a caixa é usada
 * (o módulo do catálogo importa este adaptador).
 */
function catalogoPergunte() {
  return require('./ferramentas/registro.js').DEFINICOES_PERGUNTE;
}

function toolNames() { return catalogoPergunte().map(tool => tool.name); }

/**
 * Ferramentas de UMA pergunta. `outputs` guarda, na ordem, o resultado de cada chamada que deu certo;
 * `blocks(trace)` as casa com o `toolTrace` do laço (chamadas com erro não têm resultado).
 * `maxGroups` (opcional) troca o corte de grupos do `agregar`; o MCP passa `Infinity` e pagina.
 * `sources` são as fontes de produção das ferramentas do catálogo (o serviço as repassa).
 * @param {{catalogs: any, today: any, transactions: any, recurring: any, allowance: any, maxGroups?: number, sources?: any}} deps
 */
function createToolbox({ catalogs, today, transactions, recurring, allowance, maxGroups, sources }) {
  const months = new Map();
  const cached = month => { if (!months.has(month)) months.set(month, Promise.resolve(transactions(month))); return months.get(month); };
  const deps = { transactions: cached, recurring, allowance, maxGroups };
  /** @type {{display: any, catalog?: any, facts?: any}[]} */
  const outputs = [];
  const execSources = { ...sources, today: sources?.today ?? (() => today), transactions: cached, recurring, allowance,
    categories: async () => catalogs.categories, payees: async () => catalogs.payees, accounts: async () => catalogs.accounts };

  const planTool = kind => async (input, /** @type {{include?: string[]}} */ { include } = {}) => {
    let accounts;
    try { accounts = await accountsForIds(execSources, catalogs.accounts, input?.accountIds); }
    catch { throw new Error('catalog_unavailable'); }
    let plan;
    try { plan = validatePlan({ kind, ...input }, { ...catalogs, accounts }, today); } catch (error) { throw explain(error); }
    if (include) plan.include = include;
    const result = await executePlan(plan, deps, today);
    const block = { tool: null, kind: plan.kind, from: plan.from, to: plan.to, plan: wirePlan(plan), ...result, source: sourceOf(plan, result, catalogs) };
    return { resposta: narrationFacts({ ...result, source: undefined, from: plan.from, to: plan.to }), saida: { display: block } };
  };
  const lookup = (list, defaults = 20) => async (input = {}) => {
    const result = { rows: catalogRows(list(), input.busca, input.limite ?? defaults) };
    return { resposta: result, saida: { display: null, catalog: result } };
  };
  const contas = async (input = {}) => {
    let result;
    try { result = await contasComSaldo(execSources, input); } catch { throw new Error('catalog_unavailable'); }
    // O resultado volta como o do MCP; a conferência da narrativa usa os mesmos valores
    // formatados na moeda de cada linha.
    return { resposta: { currency: 'BRL', ...result }, saida: { display: null, catalog: fatosReais(result, 'listar_contas') } };
  };
  /** Ferramenta nova: executa pelo catálogo, devolve o bloco formatado ao modelo e guarda o bloco em centavos. */
  const ferramentaNova = ({ name, inputSchema }) => async (input = {}) => {
    /** @type {(sources: any, args: any) => Promise<any>} */
    const executar = require('./ferramentas/registro.js').EXECUTORES[name];
    let resultado;
    try { resultado = cleanOutput(await executarDoCatalogo({ schema: inputSchema, run: executar, sources: execSources, args: input })); }
    catch (error) {
      if (/** @type {any} */ (error).toolError) throw error;
      throw Object.assign(new Error('unavailable'), { toolError: true });
    }
    const bloco = blocoGenerico(name, resultado);
    // O modelo recebe o bloco formatado e o resultado completo (dinheiro em R$) numa chave
    // que o painel não renderiza; a conferência de números vale para os dois.
    const fatos = { ...narrationFacts(bloco), dados: fatosReais(resultado, name) };
    return { resposta: fatos, saida: { display: bloco, facts: fatos } };
  };
  const handlers = {
    buscar_transacoes: planTool('transactions'), agregar: planTool('expenses'), comparar_periodos: planTool('compare'),
    recorrentes: planTool('recurring'), livre_ate_salario: planTool('allowance'),
    listar_categorias: lookup(() => catalogs.categories, MAX_LOOKUP),
    listar_favorecidos: lookup(() => catalogs.payees, 10),
    listar_contas: contas,
  };
  for (const tool of catalogoPergunte()) {
    const { name } = tool;
    const rodar = handlers[name] ?? ferramentaNova(tool);
    // A saída só é guardada se a chamada terminar no prazo: um resultado tardio deslocaria
    // o casamento entre `outputs` e o `toolTrace`.
    handlers[name] = async (...args) => {
      const { resposta, saida } = await executarSomenteLeitura(() => rodar(...args));
      outputs.push(saida);
      return resposta;
    };
  }
  const blocks = trace => {
    const done = trace.filter(entry => entry.ok);
    return done.map((entry, index) => (outputs[index]?.display ? { ...outputs[index].display, tool: entry.name } : null)).filter(Boolean);
  };
  /** Fatos para conferir a redação: o bloco formatado de cada consulta e o resultado completo das ferramentas novas. */
  const facts = trace => {
    const done = trace.filter(entry => entry.ok);
    return done.map((_entry, index) => outputs[index]?.facts ?? (outputs[index]?.display
      ? narrationFacts({ ...outputs[index].display, source: undefined, plan: undefined }) : null)).filter(Boolean);
  };
  /** Resultados das consultas de catálogo que deram certo: servem de fato para validar a redação, nunca viram bloco. */
  const catalogFacts = () => outputs.filter(entry => entry.catalog).map(entry => entry.catalog);
  return { tools: catalogoPergunte(), handlers, outputs, blocks, facts, catalogFacts };
}

const api = { catalogMatches, createToolbox, executePlan, wirePlan, sourceOf, DEFINITIONS, catalogoPergunte, toolNames };
Object.defineProperty(api, 'TOOL_NAMES', { enumerable: true, get: toolNames });
module.exports = api;
