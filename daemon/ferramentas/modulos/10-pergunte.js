'use strict';
// @ts-check
// As ferramentas de consulta no catálogo único. Saem do mesmo código do Pergunte
// (`createToolbox`, `validatePlan`, `executePlan`); aqui só se pagina, se converte em reais
// e se anota o que a tela já mostra. O adaptador do Pergunte publica estas mesmas
// ferramentas com o período obrigatório e sem cursor.

const { DEFINITIONS, createToolbox, executePlan } = require('../../pergunte-tools.js');
const { validatePlan, validateRange, monthList, eligibleTransactions } = require('../../../actual/pergunte.js');
const { observedTags, tagCatalog } = require('../../../actual/tags.js');
const { accountsForIds, catalogMatches,
  loadCatalogs: carregarCatalogos } = require('../catalogos.js');
const { contasComSaldo } = require('../contas.js');
const C = require('../comum.js');
const D = require('../../mcp-diagnostico.js');
const { withMonthCache, annotateRows } = require('../../mcp-anotacao.js');

const INCLUDE_TOOLS = new Set(['buscar_transacoes', 'agregar', 'comparar_periodos']);
const SEM_FAVORECIDO = { type: 'boolean', description: 'true devolve só lançamentos sem favorecido (payeeId nulo), fora transferências vinculadas' };

/** Esquema do Pergunte com cursor e período opcional (padrão: mês em andamento). */
function pergunteInput(name) {
  const base = DEFINITIONS.find(tool => tool.name === name).inputSchema;
  const required = base.required.filter(key => !['from', 'to'].includes(key));
  const extra = { ...(INCLUDE_TOOLS.has(name) ? { incluir: C.INCLUDE } : {}),
    ...(name === 'buscar_transacoes' ? { semFavorecido: SEM_FAVORECIDO } : {}) };
  return { ...base, properties: { ...base.properties, ...extra, cursor: C.CURSOR }, required };
}

const INCLUDE_OUT = { byCurrency: { type: 'array', items: { type: 'object' } }, excludedMatches: { type: 'object' }, message: { type: 'string' },
  partial: { type: 'boolean' }, missingAmount: { type: 'integer' }, warning: { type: 'string' } };

const CONTAS_OUT = { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' },
  currency: { type: 'string', enum: ['BRL', 'USD'] }, type: { type: 'string', enum: ['checking', 'creditCard', 'loan', 'investment', 'savings', 'asset'] },
  class: { type: 'string', enum: ['asset', 'liability'] }, balance: C.money, clearedBalance: C.money, unclearedBalance: C.money,
  lastTransactionDate: { type: ['string', 'null'] }, offBudget: { type: ['boolean', 'null'] },
  closed: { type: 'boolean' } }, required: ['id', 'name', 'currency'] } };

const PERGUNTE_OUTPUT = {
  buscar_transacoes: C.objectOut({ ...C.RANGE_OUT, ...C.PAGED, ...INCLUDE_OUT, total: C.money, count: { type: 'integer' } }),
  agregar: C.objectOut({ ...C.RANGE_OUT, ...C.PAGED, ...INCLUDE_OUT, total: C.money, count: { type: 'integer' }, groupBy: { type: 'string' },
    overlappingGroups: { type: 'boolean' } }),
  comparar_periodos: C.objectOut({ ...C.RANGE_OUT, ...C.PAGED, ...INCLUDE_OUT, previousFrom: { type: 'string' }, previousTo: { type: 'string' }, groupBy: { type: 'string' } }),
  listar_categorias: C.objectOut(C.PAGED),
  listar_favorecidos: C.objectOut(C.PAGED),
  listar_contas: C.objectOut({ ...C.PAGED, rows: CONTAS_OUT, total: { type: 'integer' }, balanceTotalBrl: C.money, balancesAvailable: { type: 'boolean' },
    totalsBrl: { type: 'object', properties: { assets: C.money, liabilities: C.money, net: C.money } },
    usd: { type: ['object', 'null'], properties: { total: C.money, convertedBrl: C.money } } }),
  recorrentes: C.objectOut({ ...C.PAGED, total: C.money, asOf: { type: ['string', 'null'] } }),
  livre_ate_salario: C.objectOut({ total: C.money, perDay: C.money, until: { type: ['string', 'null'] }, partial: { type: 'boolean' },
    partialReasons: { type: 'array', items: { type: 'string' } }, unavailable: { type: 'boolean' },
    componentes: { type: 'object' }, estados: { type: 'object' } }),
};

const TAGS_ROWS_OUT = { type: 'array', items: { type: 'object', properties: {
  id: { type: ['string', 'null'] }, tag: { type: 'string' }, color: { type: ['string', 'null'] },
  description: { type: ['string', 'null'] }, registered: { type: 'boolean' }, hidden: { type: 'boolean' },
  transactionCount: { type: 'integer' }, firstTransactionDate: { type: ['string', 'null'] }, lastTransactionDate: { type: ['string', 'null'] } },
required: ['id', 'tag', 'color', 'description', 'registered', 'hidden', 'transactionCount', 'firstTransactionDate', 'lastTransactionDate'] } };

const TAGS_INPUT = { type: 'object', additionalProperties: false, required: [], properties: {
  busca: { type: 'string', maxLength: 100, description: 'trecho do nome da tag; sem acento e sem caixa' },
  incluirNaoCadastradas: { type: 'boolean', description: 'inclui tags observadas nas notas sem cadastro (padrão: true)' },
  incluirOcultas: { type: 'boolean', description: 'inclui tags marcadas como ocultas no Actual (padrão: false)' },
  from: C.DATE, to: C.DATE,
  limit: { type: 'integer', minimum: 1, maximum: C.PAGE_MAX, description: 'linhas por página (padrão: 50)' },
  cursor: C.CURSOR } };

const TAGS_DESCRIPTION = 'Catálogo de tags nativas das notas (hashtags como #viagem), unindo as cadastradas no Actual (cor, descrição e oculta) '
  + 'às observadas no período. A correspondência é exata e ignora a caixa, como as regras nativas (hasTags); não é busca por trecho. '
  + 'Tag não cadastrada vem com id null e registered=false. As contagens usam o mesmo perímetro das demais ferramentas: fora transferências, '
  + 'contas fora do orçamento e contas em USD; coverage diz o período varrido. Tags ocultas ficam de fora, salvo incluirOcultas. '
  + 'Em lançamento dividido, a tag vem da linha filha que entra na soma; o Actual não herda a nota do pai. Só leitura: nada cria, altera ou sincroniza tag. Pagina com nextCursor.';

const TAGS_PERGUNTE_INPUT = { ...TAGS_INPUT, properties: { ...TAGS_INPUT.properties } };
delete TAGS_PERGUNTE_INPUT.properties.cursor;

const TAGS_TOOL = { name: 'listar_tags', title: 'Listar tags', description: TAGS_DESCRIPTION,
  inputSchema: TAGS_INPUT, outputSchema: C.objectOut({ ...C.PAGED, rows: TAGS_ROWS_OUT, totalCount: { type: 'integer' },
    coverage: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' } }, required: ['from', 'to'] } }),
  pergunte: { description: TAGS_DESCRIPTION, inputSchema: TAGS_PERGUNTE_INPUT } };

const SEM_VALOR = ' Lançamento sem valor no orçamento não entra nas somas e é declarado: partial=true, missingAmount (quantos) e warning; total só com lançamentos sem valor é null, nunca 0.';

const TAGS_EXTRA = ' Filtro de tag: tags são nomes exatos (com ou sem #), sem busca por trecho, e a caixa é ignorada como nas regras nativas hasTags; tagMatch=any (padrão), all ou none decide entre qualquer, todas ou nenhuma, e hasTags=true/false restringe a linhas com ou sem tag. tagMatch sem tags e hasTags=false com tags (salvo tagMatch=none) é erro. Em lançamento dividido a tag vem da linha filha, que é a que soma; a nota do pai não é herdada.';

const PERGUNTE_EXTRA = {
  buscar_transacoes: ' Cada linha traz id, payeeId, accountId e categoryId; quando payeeId é nulo, payee sai null e payeeMissing sai true (a nota continua em notes), nunca o texto da nota no favorecido; semFavorecido=true devolve só lançamentos sem favorecido (fora transferências vinculadas, que têm favorecido de transferência); origin (importacao = veio do banco; captura = gravada pela captura de carteira; agendamento; manual); cleared (compensado) e reconciled (conciliado); similarPayees (outros favorecidos com o mesmo nome sem caixa/acentos, mesmo-nome, ou cujo nome é prefixo do outro, prefixo, como o truncado pelo banco). Lançamento sem categoria traz suggestion: a categoria sugerida pelo histórico dos últimos 12 meses (a regra da revisão: favorecido exato e, sem ele, um único favorecido parecido, source favorecido-parecido com similarPayee; maioria de 60% e ao menos 2 lançamentos), ou reason/message dizendo por que não há sugestão. excludes lista o que fica de fora (transferências, contas fora do orçamento e em USD); incluir (transferencias, fora-do-orcamento, usd) tira o item de excludes. Com usd, nada é somado entre moedas: total e count são só em reais, byCurrency traz um total por moeda e cada linha traz currency. Se o filtro (ex.: accountIds) só alcança o que ficou de fora, excludedMatches (count e, por motivo e moeda, count e total com o sinal do banco) e message avisam, em vez de um total 0 mudo. Com incluir transferencias, cada linha de transferência vinculada traz transferAccount e transferAccountId (a conta do outro lado do par). rows[].amount tem o sinal do banco (negativo = saída); total é a soma líquida do fluxo pedido (despesa positiva). Cada linha traz tags (lista das hashtags da nota). Pagina com limit e nextCursor.' + TAGS_EXTRA + SEM_VALOR,
  livre_ate_salario: ' Livre até salário (liquidez) = saldo bancário − agendados − faturas − reservas de aporte − essenciais − margem de segurança, '
    + 'de hoje até a véspera do crédito do salário. componentes.itens traz cada parcela com sinal (saída negativa): codigo (saldo-bancario, agendados, faturas, '
    + 'reservas-aportes, essenciais, margem e, quando há, faturas-sem-data), valor, moeda, natureza, fonte, corte, incluido e motivo. '
    + 'resultado = total; soma = soma dos itens incluídos; residual = resultado − soma (0 quando fecha; diferente de 0 é parte sem explicação). '
    + 'Item sem evidência vem com valor null, natureza unavailable e motivo, e a cobertura fica parcial (completa, parcial ou indisponivel); nunca 0. '
    + 'Com a margem na origem média, margem é a despesa média · 3 meses (a do Executivo mensal, líquida de estornos e com o holerite). '
    + 'margem_nao_definida é exclusão declarada (margem manual vazia), não lacuna. componentes.calendario: salarioNominal (data da agenda), creditoEsperado, '
    + 'ajusteCalendario (antecipado-dia-util ou nenhum) e ultimoDiaCoberto. estados.liquidez (negativa, zero ou positiva, com motivo) é independente do orçamento e '
    + 'da estratégia do plano: margem estratégica positiva não é dinheiro disponível. Limitações: sem salário agendado ou no modo Envelope a ferramenta é indisponível; '
    + 'receitas futuras antes do salário não entram.',
  listar_favorecidos: ' Cada linha traz similar: outros favorecidos com o mesmo nome sem caixa/acentos (mesmo-nome) ou cujo nome é prefixo do outro (prefixo, como o truncado pelo banco), para achar duplicados.',
  comparar_periodos: ' excludes lista o que fica de fora (transferências, contas fora do orçamento e em USD); incluir (transferencias, fora-do-orcamento, usd) tira o item de excludes. Com usd, cada linha traz currency e byCurrency separa os totais por moeda. excludedMatches e message avisam quando o filtro só alcança o que ficou de fora.' + SEM_VALOR
    + ' Grupo afetado traz partial e missingAmount; lado sem valor conhecido é null, e amount também.',
  agregar: ' excludes lista o que fica de fora (transferências, contas fora do orçamento e em USD); incluir (transferencias, fora-do-orcamento, usd) tira o item de excludes. Com usd, nada é somado entre moedas: total e count são só em reais, cada linha traz currency e byCurrency traz um total por moeda. excludedMatches e message avisam quando o filtro só alcança o que ficou de fora. Valores positivos = gasto (ou receita, com flow=receita). groupBy=tag põe cada lançamento em cada uma de suas tags (e em "(sem tag)" quando não tem), mas total e count contam cada lançamento uma vez; overlappingGroups=true avisa que a soma dos grupos passa do total. Em dividida, vale a tag da linha filha; a nota do pai não é herdada.' + TAGS_EXTRA + SEM_VALOR
    + ' Grupo afetado traz partial e missingAmount.',
  listar_contas: ' Com incluirEncerradas=true entram também as contas encerradas e cada linha traz closed; o saldo delas vem do livro e os totais continuam só das abertas. O ID de uma encerrada vale em accountIds. Cada linha traz type (checking, creditCard, loan, investment, savings ou asset), class (asset ou liability: cartão e empréstimo '
    + 'são passivo, e conta corrente com saldo negativo também), currency (BRL ou USD), balance na moeda da conta, clearedBalance e unclearedBalance '
    + '(saldo compensado × pendente, no mesmo corte do saldo) e lastTransactionDate (null sem lançamento ou sem leitura do livro). '
    + 'balanceTotalBrl soma só contas em BRL (null se algum saldo não foi lido; balancesAvailable=false). '
    + 'totalsBrl separa assets (saldos positivos), liabilities (saldos negativos, em valor positivo) e net, só das contas em BRL. '
    + 'usd traz o total nativo das contas em USD e convertedBrl pela PTAX da tela Contas, com rate, rateDate e rateSource; sem cotação, '
    + 'convertedBrl, rate, rateDate e rateSource ficam null e o total nativo continua. Nada soma USD em BRL sem conversão declarada.',
};

const TITLES = {
  buscar_transacoes: 'Buscar transações',
  agregar: 'Agregar por categoria, favorecido, mês ou conta',
  comparar_periodos: 'Comparar dois meses',
  listar_categorias: 'Listar categorias',
  listar_favorecidos: 'Listar favorecidos',
  listar_contas: 'Listar contas e saldos',
  recorrentes: 'Listar pagamentos recorrentes',
  livre_ate_salario: 'Valor livre até o salário',
  listar_tags: 'Listar tags',
};

const definicoes = [...DEFINITIONS.map(tool => ({ name: tool.name, title: TITLES[tool.name], description: tool.description + (PERGUNTE_EXTRA[tool.name] || ''),
  inputSchema: pergunteInput(tool.name), outputSchema: PERGUNTE_OUTPUT[tool.name],
  // O Pergunte exige o período e não pagina por cursor nem libera `incluir`.
  pergunte: { description: tool.description, inputSchema: tool.inputSchema } })), TAGS_TOOL];

/** Período padrão: do dia 1º do mês em andamento até hoje. @param {any} args @param {string} today */
function withRange(args, today) {
  const { cursor: _cursor, ...rest } = args;
  return { from: today.slice(0, 7) + '-01', to: today, ...rest };
}

/** Erro de validação do Pergunte com o detalhe para o modelo corrigir a entrada. */
function planError(error) {
  return C.toolError(`${error.message}${error.detail ? `: ${error.detail}` : ''}`);
}

async function loadCatalogs(sources) {
  try { return await carregarCatalogos(sources); } catch (error) {
    C.keepFailureCode(error);
    throw C.toolError('catalog_unavailable: catálogos do orçamento indisponíveis');
  }
}

/** Catálogos da consulta: `accountIds` também alcança conta encerrada. */
async function queryCatalogs(sources, args) {
  const catalogs = await loadCatalogs(sources);
  try {
    return { ...catalogs,
      accounts: await accountsForIds(sources, catalogs.accounts, args.accountIds) };
  } catch (error) {
    C.keepFailureCode(error);
    throw C.toolError('catalog_unavailable: catálogo de contas encerradas indisponível');
  }
}

/** buscar_transacoes: mesma validação e consulta do Pergunte, com deslocamento pelo cursor. */
async function searchTransactions(source, args) {
  const sources = withMonthCache(source);
  const today = sources.today();
  const offset = C.decodeCursor(args.cursor);
  const catalogs = await queryCatalogs(sources, args);
  const { incluir = [], ...query } = args;
  let plan;
  try { plan = validatePlan({ kind: 'transactions', ...withRange(query, today) }, catalogs, today); } catch (error) { throw planError(error); }
  const result = await executePlan({ ...plan, include: incluir, limit: offset + plan.limit }, { ...sources, detailed: true }, today);
  const listed = result.listed ?? result.count;
  const paged = C.page(result.rows, offset, plan.limit);
  const next = offset + paged.rows.length;
  const nextCursor = next < listed ? { nextCursor: C.encodeCursor(next) } : {};
  const rows = await annotateRows(sources, catalogs, paged.rows);
  const { total, count, byCurrency, excludedMatches, message, partial, missingAmount, warning } = result;
  return C.pergunteReais({ from: plan.from, to: plan.to, total, count, rows, ...(byCurrency ? { byCurrency } : {}),
    ...(partial ? { partial, missingAmount, warning } : {}),
    ...(excludedMatches ? { excludedMatches, message } : {}), excludes: C.excludesFor(incluir), ...nextCursor });
}

/** Período do catálogo de tags: o mesmo limite das consultas, com padrão do mês em andamento. */
function tagsPeriod(args, today) {
  const from = args.from ?? today.slice(0, 7) + '-01';
  const to = args.to ?? today;
  try { validateRange({ from, to }, 'transactions', today); }
  catch (error) { throw C.toolError(`${error.message}${error.detail ? `: ${error.detail}` : ''}`); }
  return { from, to };
}

/**
 * Lançamentos que entram nas contagens: mesmo perímetro das demais ferramentas, sem transferências,
 * fora do orçamento e USD. Sem valor também entra: a nota e a data seguem legíveis, como em `agregar`.
 */
async function tagsTransactions(sources, from, to) {
  const rows = (await Promise.all(monthList(from, to).map(month => sources.transactions(month)))).flat();
  const { selected, missing } = eligibleTransactions(rows, { from, to, flow: 'ambos', include: [] });
  return [...new Set([...selected, ...missing])];
}

/** listar_tags: catálogo cadastrado + observado nas notas, somente leitura e com a cobertura declarada. */
async function listTags(sources, args) {
  const today = sources.today();
  const { from, to } = tagsPeriod(args, today);
  const offset = C.decodeCursor(args.cursor);
  const selected = await tagsTransactions(sources, from, to);
  let registered;
  try { registered = typeof sources.tags === 'function' ? await sources.tags() : []; }
  catch (error) { C.keepFailureCode(error); throw C.toolError('catalog_unavailable: catálogo de tags indisponível'); }
  const rows = tagCatalog(registered, observedTags(selected), { incluirNaoCadastradas: args.incluirNaoCadastradas ?? true,
    incluirOcultas: args.incluirOcultas ?? false, busca: args.busca });
  const paged = C.page(rows, offset, args.limit ?? 50);
  return { totalCount: rows.length, coverage: { from, to }, ...paged };
}

/** Catálogo, tamanho de página padrão (o mesmo do Pergunte) e se informa o total. */
const CATALOGS = {
  listar_categorias: { key: 'categories', size: 50 },
  listar_favorecidos: { key: 'payees', size: 10 },
};

/** Pagina o catálogo filtrado inteiro (o Pergunte corta no limite; o MCP precisa alcançar todos os IDs). */
function catalogPage(catalogs, name, input, offset) {
  const { key, size, total } = CATALOGS[name];
  const similar = name === 'listar_favorecidos' ? D.similarPayees(catalogs.payees) : null;
  const matches = catalogMatches(catalogs[key], input.busca).map(item => ({ id: item.id, name: item.name,
    ...(similar ? { similar: similar.get(item.id) || [] } : {}) }));
  return { ...(total ? { total: matches.length } : {}), ...C.page(matches, offset, input.limite ?? size) };
}

/** Demais ferramentas do Pergunte (catálogos à parte): o `createToolbox`, lendo o resultado bruto que ele guarda. */
async function pergunteTool(sources, name, args) {
  const today = sources.today();
  const offset = C.decodeCursor(args.cursor);
  const catalogs = await queryCatalogs(sources, args);
  const { cursor: _cursor, incluir, ...input } = args;
  if (CATALOGS[name]) return catalogPage(catalogs, name, input, offset);
  const toolbox = createToolbox({ catalogs, today, transactions: sources.transactions, recurring: sources.recurring, allowance: sources.allowance,
    maxGroups: Infinity });
  const planned = ['agregar', 'comparar_periodos'].includes(name) ? withRange(input, today) : input;
  try { await toolbox.handlers[name](planned, { include: INCLUDE_TOOLS.has(name) ? incluir ?? [] : undefined }); } catch (error) {
    // Leitura impossível segue inteira para o servidor MCP, que responde com o código dela.
    throw error.code && error.code !== 'READONLY_UNAVAILABLE' ? C.toolError(error.message) : error;
  }
  const output = toolbox.outputs.at(-1);
  const { tool: _tool, kind: _kind, plan: _plan, source: _source, ...result } = output.display;
  const paged = Array.isArray(result.rows) ? C.page(result.rows, offset) : {};
  const scope = INCLUDE_TOOLS.has(name) ? { excludes: C.excludesFor(incluir) } : {};
  return C.pergunteReais({ ...result, ...paged, ...scope });
}

/** listar_contas: as mesmas contas, tipos, classes e saldos dos dois canais, com cursor para a próxima página. */
async function listAccounts(sources, args) {
  const offset = C.decodeCursor(args.cursor);
  const result = await contasComSaldo(sources, args);
  return { total: result.total, balanceTotalBrl: result.balanceTotalBrl, balancesAvailable: result.balancesAvailable,
    totalsBrl: result.totalsBrl, usd: result.usd, ...C.page(result.rows, offset, C.PAGE_MAX) };
}

const viaToolbox = name => (/** @type {any} */ sources, /** @type {any} */ args) => pergunteTool(sources, name, args);

const executores = {
  buscar_transacoes: searchTransactions,
  agregar: viaToolbox('agregar'),
  comparar_periodos: viaToolbox('comparar_periodos'),
  listar_categorias: viaToolbox('listar_categorias'),
  listar_favorecidos: viaToolbox('listar_favorecidos'),
  listar_contas: listAccounts,
  recorrentes: viaToolbox('recorrentes'),
  livre_ate_salario: viaToolbox('livre_ate_salario'),
  listar_tags: listTags,
};

// O banco sintético do conector é de junho de 2026 (mesmo relógio das capturas).
const argsDeTeste = {
  buscar_transacoes: { from: '2026-06-01', to: '2026-06-12', limit: 5 },
  agregar: { from: '2026-06-01', to: '2026-06-12', groupBy: 'category' },
  comparar_periodos: { from: '2026-06-01', to: '2026-06-12' },
  listar_categorias: {},
  listar_favorecidos: { busca: 'pad' },
  listar_contas: {},
  recorrentes: {},
  livre_ate_salario: {},
  listar_tags: { from: '2026-06-01', to: '2026-06-12', limit: 5 },
};

module.exports = { definicoes, executores, argsDeTeste };
