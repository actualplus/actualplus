'use strict';
// @ts-check
// Captura pelo iPhone: recebe a compra que o Atalhos manda (Apple Pay), valida,
// deduplica e grava no Actual. Toda a decisão de domínio fica em
// `actual/captura.js`; aqui mora o efeito — store, leitura do banco e SDK.
//
// A compra é gravada SEM `imported_id`: é lançamento manual, e é justamente o
// que faz o fuzzy match do Actual fundi-la com o sync do banco (±7 dias, mesmo
// valor). Quando o banco chega primeiro, o fuzzy match não roda de novo; por
// isso há a checagem de "já importada" antes de escrever.
//
// `addTransactions` roda as regras nativas (`pre`) como a importação bancária:
// o SDK preenche `imported_payee` com o `payee_name`, então a regra do usuário
// que renomeia o favorecido/define a categoria casa também na captura.

const config = require('../config/config.js');
const crypto = require('node:crypto');
const core = require('../actual/captura.js');
const { capturaStore } = require('../actual/captura-store.js');
const { withSdkGate } = require('./sdk-gate.js');
const { withDb } = require('../actual/db.js');
const dates = require('../lib/dates.js');
const { warn, errMsg } = require('../lib/utils.js');

/** Data do pedido no fuso do orçamento, como inteiro YYYYMMDD do Actual. */
function diaInt(dia) {
  return dates.abDateInt(dates.parseIso(dia));
}

/** Janela do histórico do favorecido: último ano até a referência (inclusive), sem futuro. @param {string} referencia YYYY-MM-DD */
function janelaDoHistorico(referencia) {
  return { de: dates.addDays(referencia, -365), ate: referencia };
}

/** Casamento sem vencedor: mais de uma transação importada igualmente próxima. */
const AMBIGUA = Symbol('captura-ambigua');

/**
 * Transação JÁ importada (com vínculo em `financial_id`, a coluna física da
 * tabela) de mesmo valor na conta, a até sete dias da data do pedido, que
 * ainda não pertence a outra compra. O fuzzy match do Actual só funde na
 * importação; uma captura que chega depois precisa desistir por conta própria.
 * Vence a mais próxima da data; empate é `AMBIGUA`.
 * @param {string} contaId @param {number} valorCentavos @param {string} dia
 * @param {Set<string>} [excluir] transações já reservadas por outra compra
 * @returns {string|typeof AMBIGUA|null}
 */
function jaImportadaNoBanco(contaId, valorCentavos, dia, excluir = new Set()) {
  const inicio = diaInt(dates.addDays(dia, -7));
  const fim = diaInt(dates.addDays(dia, 7));
  const alvo = dates.parseIso(dia).getTime();
  // `isChild = 0` inclui o pai de uma transação dividida, onde mora o total e o
  // vínculo da importação; os filhos só têm valores parciais e não podem casar.
  const candidatas = withDb(db => db.prepare(`SELECT t.id, t.date FROM transactions t
      WHERE t.acct = ? AND t.tombstone = 0 AND COALESCE(t.isChild, 0) = 0
        AND t.financial_id IS NOT NULL AND t.amount = ? AND t.date BETWEEN ? AND ?`)
    .all(contaId, valorCentavos, inicio, fim));
  const livres = candidatas.filter((/** @type {any} */ c) => !excluir.has(c.id))
    .map((/** @type {any} */ c) => ({ id: c.id, distancia: Math.abs(dates.parseAbDate(c.date).getTime() - alvo) }))
    .sort((a, b) => a.distancia - b.distancia || a.id.localeCompare(b.id));
  if (!livres.length) return null;
  if (livres.length > 1 && livres[1].distancia === livres[0].distancia) return AMBIGUA;
  return livres[0].id;
}

/** Quais dos lançamentos já estão resolvidos: ganharam vínculo de importação
 * (`financial_id`, a coluna física; `imported_id` é alias da view/SDK) ou
 * sumiram do razão. Apagar a transação no Actual conta como resolução — sem
 * isso, o aviso de "sem par" insistiria numa compra que não existe mais. */
function importadasNoBanco(txIds) {
  if (!txIds.length) return new Set();
  return withDb(db => {
    const marks = txIds.map(() => '?').join(',');
    const rows = db.prepare(`SELECT id FROM transactions
      WHERE tombstone = 0 AND (financial_id IS NULL OR financial_id = '') AND id IN (${marks})`).all(...txIds);
    const semPar = new Set(rows.map((/** @type {any} */ r) => r.id));
    return new Set(txIds.filter(id => !semPar.has(id)));
  });
}

/**
 * Transação que a captura criou: mesma conta, data, valor e nota, não removida
 * nem filha de divisão. Havendo mais de uma — com ou sem vínculo de importação —
 * não há como provar qual é desta compra: `AMBIGUA`, sem desempate. Reservada
 * por outra compra não entra.
 * @param {string} contaId @param {number} valor @param {string} dia
 * @param {string} nota @param {Set<string>} [excluir]
 * @returns {string|typeof AMBIGUA|null}
 */
function transacaoDaCaptura(contaId, valor, dia, nota, excluir = new Set()) {
  const livres = withDb(db => db.prepare(`SELECT t.id FROM transactions t
      WHERE t.acct = ? AND t.tombstone = 0 AND COALESCE(t.isChild, 0) = 0
        AND t.amount = ? AND t.date = ? AND t.notes = ?`)
    .all(contaId, valor, diaInt(dia), nota))
    .filter((/** @type {any} */ c) => !excluir.has(c.id));
  if (!livres.length) return null;
  return livres.length > 1 ? AMBIGUA : livres[0].id;
}

/** Chave de UMA compra no reparo: conta e instante da gravação. Duas compras
 * no mesmo milissegundo ficam com a chave repetida e não serão separadas.
 * @param {string} contaId @param {string} em */
function chaveDaCompra(contaId, em) {
  return `${contaId}|${em}`;
}

/**
 * Repara os registros gravados com txId que não é UUID (o antigo `"o"` saía da
 * desestruturação do `"ok"` do SDK). Cada `gravadas` é re-resolvida no banco
 * pela conta, data, valor e nota da captura; só o casamento único troca o ID.
 * `processadas` só acompanham quando pertencem à MESMA compra da gravação
 * corrigida (conta e instante da gravação) — várias compras podem ter dividido
 * o mesmo id inválido e não podem herdar o UUID de outra. Nada é apagado;
 * ambíguo ou ausente fica como está e rende aviso. Idempotente.
 * @param {Record<string, any>} deps
 * @returns {Promise<{corrigidos: number, ambiguos: number, ausentes: number}>}
 */
async function repararTxIdsInvalidos(deps) {
  const resultado = { corrigidos: 0, ambiguos: 0, ausentes: 0 };
  const invalidas = deps.store.listGravadas().filter((/** @type {any} */ g) => !core.ehUuidTransacao(g.txId));
  if (!invalidas.length) {
    const orfas = deps.store.listProcessadas().filter((/** @type {any} */ p) => p.txId && !core.ehUuidTransacao(p.txId));
    if (orfas.length) warn(`⚠️  Captura: ${orfas.length} desfecho(s) com ID inválido sem dados para re-resolver; mantidos`);
    return resultado;
  }
  const reservados = deps.store.txIdsReservados();
  const nota = deps.nota();
  // Compra → gravações inválidas. Chave repetida significa que duas compras
  // não podem ser distinguidas pelo que sobrou no store: ficam intocadas.
  /** @type {Map<string, number>} */
  const gravadasPorCompra = new Map();
  for (const gravada of invalidas) {
    const chave = chaveDaCompra(gravada.contaId, gravada.gravadaEm);
    gravadasPorCompra.set(chave, (gravadasPorCompra.get(chave) ?? 0) + 1);
  }
  /** @type {Map<string, string>} */
  const novosPorCompra = new Map();
  for (const gravada of invalidas) {
    let novo;
    try { novo = transacaoDaCaptura(gravada.contaId, gravada.valor, gravada.dia, nota, reservados); }
    catch (error) {
      resultado.ausentes++;
      warn(`⚠️  Captura: falha ao procurar o ID da transação (${errMsg(error)}); mantido`);
      continue;
    }
    if (novo === AMBIGUA) {
      resultado.ambiguos++;
      warn('⚠️  Captura: ID de transação inválido com mais de uma transação compatível; mantido');
      continue;
    }
    if (!novo) {
      resultado.ausentes++;
      warn('⚠️  Captura: ID de transação inválido sem transação compatível; mantido');
      continue;
    }
    if (!deps.store.corrigirGravada(gravada, novo)) continue;
    resultado.corrigidos++;
    reservados.add(novo);
    novosPorCompra.set(chaveDaCompra(gravada.contaId, gravada.gravadaEm), novo);
  }
  let semCasamento = 0;
  for (const processada of deps.store.listProcessadas()) {
    if (!processada.txId || core.ehUuidTransacao(processada.txId)) continue;
    const chave = chaveDaCompra(processada.contaId, processada.em);
    const novo = novosPorCompra.get(chave);
    // Só a compra identificada sem dúvida (uma gravação inválida na chave) e
    // com o mesmo id antigo pode receber o id resolvido.
    const dona = invalidas.find((/** @type {any} */ g) => chaveDaCompra(g.contaId, g.gravadaEm) === chave);
    if (!novo || gravadasPorCompra.get(chave) !== 1 || !dona || dona.txId !== processada.txId) {
      semCasamento++;
      continue;
    }
    deps.store.corrigirProcessada(processada, novo);
  }
  if (semCasamento) warn(`⚠️  Captura: ${semCasamento} desfecho(s) com ID inválido sem casamento único; mantidos`);
  return resultado;
}

/**
 * Favorecido da captura como as regras `pre` do Actual o deixariam. O
 * `addTransactions` só roda essas regras depois de gravar; sem resolvê-las
 * antes, o histórico seria buscado pelo nome bruto do Wallet e não acharia o
 * favorecido renomeado. Sem regra, sem payee existente ou com falha do motor,
 * fica o nome bruto.
 *
 * O `id` é a identidade do favorecido resolvido e é ele que seleciona o
 * histórico: nomes que só casam pela chave tolerante (ordem das palavras ou
 * espaço) não podem emprestar compras uns aos outros. A regra vence; sem ela,
 * vale a igualdade exata ou o tolerante sem empate (ordem das palavras, espaço
 * ou nome truncado pelo banco) — o mesmo payee oferecido ao motor. Casamento
 * ambíguo (mais de um tolerante) fica sem id, e só o nome
 * exato acha histórico.
 * @param {import('../actual/captura.js').CompraCapturada} compra
 * @param {string} contaId
 * @returns {Promise<{nome: string, id: string|null}>}
 */
async function favorecidoDaCaptura(compra, contaId) {
  const bruto = compra.estabelecimento;
  try {
    const sdk = require('../actual/sdk.js');
    const api = await sdk.loadActualAPI();
    const payees = typeof api.getPayees === 'function' ? await api.getPayees() : [];
    const alvo = core.normalizarNome(bruto);
    const exato = payees.find((/** @type {any} */ p) => core.normalizarNome(p.name) === alvo);
    // A chave tolerante (ordem das palavras e espaço) só decide sem empate:
    // mais de um payee candidato mantém o nome bruto, como antes.
    const tolerantes = exato ? [] : payees.filter((/** @type {any} */ p) => core.mesmoNome(p.name, bruto));
    const existente = exato || (tolerantes.length === 1 ? tolerantes[0] : null);
    const idDaRegra = await sdk.favorecidoPelasRegras({
      date: diaInt(compra.dia || dates.isoDateBRT(new Date())),
      amount: compra.valor,
      imported_payee: bruto,
      account: contaId,
      ...(existente ? { payee: existente.id } : {}),
    });
    const id = idDaRegra || existente?.id || null;
    const resolvido = id ? payees.find((/** @type {any} */ p) => p.id === id) : null;
    return { nome: resolvido?.name || bruto, id };
  } catch { return { nome: bruto, id: null }; }
}

/**
 * Histórico recente (12 meses antes da compra ATÉ a data da compra) que
 * alimenta a sugestão de nota e categoria: transações não removidas do
 * favorecido, depois das regras do Actual (`t.description` é o payee
 * resolvido), sem divisões nem transferências. O limite superior exclui
 * lançamentos posteriores à compra (parcelas futuras, capturas atrasadas). A
 * comparação do nome (sem acento/caixa, ordem das palavras e espaço) fica em
 * `actual/captura.js` — aqui só se filtra a janela para não varrer o razão
 * inteiro.
 *
 * Favorecido e categoria juntados no Actual deixam o ID antigo nas transações
 * antigas; `payee_mapping` e `category_mapping` apontam para o registro atual.
 * Sem resolver os mapeamentos, o JOIN direto descarta essas compras (favorecido
 * antigo removido) ou perde a categoria (ID remapeado), enviesando a maioria.
 * O mapeamento só é aplicado quando a tabela existe (orçamentos antigos).
 * O `payeeId` resolvido é a identidade que manda: o histórico é só dele, sem
 * comparar nomes — favorecidos que apenas casam pela chave tolerante não se
 * misturam. Sem id (nenhum casamento ou casamento ambíguo), vale só a igualdade
 * exata do nome normalizado.
 * @param {string} favorecido
 * @param {string} referencia dia da compra (YYYY-MM-DD)
 * @param {string|null} [payeeId] id do favorecido resolvido
 * @returns {import('../actual/captura.js').HistoricoCaptura[]}
 */
function historicoDoFavorecido(favorecido, referencia, payeeId = null) {
  const alvo = core.normalizarNome(favorecido);
  if (!alvo) return [];
  const janela = janelaDoHistorico(referencia);
  const corte = diaInt(janela.de);
  const limite = diaInt(janela.ate);
  return withDb(db => {
    const tabelas = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()
      .map((/** @type {any} */ row) => row.name));
    const payeeMapping = tabelas.has('payee_mapping');
    const categoryMapping = tabelas.has('category_mapping');
    return db.prepare(`SELECT p.name AS favorecido, t.notes AS nota,
      c.id AS categoria, c.name AS categoriaNome, g.name AS grupo
    FROM transactions t
    ${payeeMapping ? 'LEFT JOIN payee_mapping pm ON pm.id = t.description' : ''}
    JOIN payees p ON p.id = ${payeeMapping ? 'COALESCE(pm.targetId, t.description)' : 't.description'} AND p.tombstone = 0
    ${categoryMapping ? 'LEFT JOIN category_mapping cm ON cm.id = t.category' : ''}
    LEFT JOIN categories c ON c.id = ${categoryMapping ? 'COALESCE(cm.transferId, t.category)' : 't.category'} AND c.tombstone = 0
    LEFT JOIN category_groups g ON g.id = c.cat_group AND g.tombstone = 0
    WHERE t.tombstone = 0 AND COALESCE(t.isParent, 0) = 0
      AND COALESCE(t.isChild, 0) = 0
      AND (t.transferred_id IS NULL OR t.transferred_id = '')
      AND t.amount < 0 AND t.date >= ? AND t.date <= ?
      ${payeeId ? 'AND p.id = ?' : ''}`).all(corte, limite, ...(payeeId ? [payeeId] : []));
  }).filter((/** @type {any} */ row) => payeeId || core.normalizarNome(row.favorecido) === alvo);
}

/** A conta de destino tem mais de um cartão mapeado no store da captura? O
 * cartão da nota só é informativo quando ele não está implícito na conta. */
function contaComVariosCartoes(contaId) {
  if (!contaId) return false;
  return capturaStore().listCartoes().filter(cartao => cartao.contaId === contaId).length > 1;
}

/**
 * Nota padrão da captura: origem e horário local da compra, no idioma da
 * instalação. Usada quando não há refeição a sugerir e quando a sugestão falha.
 * O cartão como veio do aparelho só entra quando a conta de destino tem mais de
 * um cartão mapeado — com um só, ele repete o que a conta já diz. Sem horário
 * (data ilegível), sai só a origem e, quando for o caso, o cartão.
 * @param {import('../actual/captura.js').CompraCapturada} compra
 * @param {{t: (chave: string, valores?: Record<string, string>) => string}} [contexto]
 * @param {string|null} [contaId]
 * @returns {string}
 */
function notaPadraoCompra(compra, contexto = require('../lib/i18n.js').createLocaleContext(config.localization.locale), contaId = null) {
  const comCartao = contaComVariosCartoes(contaId);
  const texto = contexto.t(comCartao ? 'captura:notes.padraoCartao' : 'captura:notes.padrao', {
    cartao: compra.cartao,
    hora: dates.horaMinutoBRT(compra.data) ?? '',
  });
  return String(texto).trim().replace(/\s*·\s*$/, '');
}

/**
 * Nota e categoria para a compra, no idioma da instalação. O favorecido é
 * resolvido pelas regras do Actual antes de consultar o histórico. Erro de
 * leitura do histórico não derruba a captura: cai na nota padrão (origem e
 * horário; o cartão só entra com mais de um cartão na conta).
 * @param {import('../actual/captura.js').CompraCapturada} compra
 * @param {string} [contaId]
 * @returns {Promise<{nota: string, categoria: string|null, favorecidoId: string|null}>}
 */
async function sugerirLancamento(compra, contaId) {
  const contexto = require('../lib/i18n.js').createLocaleContext(config.localization.locale);
  const referencia = compra.dia || dates.isoDateBRT(new Date());
  const favorecido = contaId
    ? await favorecidoDaCaptura(compra, contaId)
    : { nome: compra.estabelecimento, id: null };
  const sugestao = core.sugerirNotaECategoria({
    favorecido: favorecido.nome,
    horario: dates.horaBRT(compra.data),
    historico: historicoDoFavorecido(favorecido.nome, referencia, favorecido.id),
    textos: {
      cafe: contexto.t('captura:notes.cafe'),
      almoco: contexto.t('captura:notes.almoco'),
      lanche: contexto.t('captura:notes.lanche'),
      jantar: contexto.t('captura:notes.jantar'),
    },
    ignorarNotas: [contexto.t('captura:notes.wallet')],
    notaPadrao: notaPadraoCompra(compra, contexto, contaId),
  });
  return { ...sugestao, favorecidoId: favorecido.id };
}

/**
 * Grava a compra no Actual e propaga ao servidor. A nota e a categoria vêm da
 * sugestão pelo histórico e pelo horário; falha da sugestão não impede o
 * lançamento (nota padrão com origem e horário, sem categoria). Quando o
 * favorecido já existe (mesmo nome, parecido ou pela regra), a transação usa o
 * id dele em vez de criar outro pelo nome do Wallet. As regras `pre`
 * do Actual rodam dentro de `addTransactions` depois disso: se elas definirem
 * categoria, a da regra prevalece. `sync()` falho não desfaz o lançamento
 * local: o próximo tick sincroniza. Quem chama já é dono do gate.
 * O `addTransactions` do SDK devolve `"ok"`, não o id: o UUID é gerado aqui e
 * vai no próprio objeto (o SDK aceita `id`).
 * @param {string} contaId
 * @param {import('../actual/captura.js').CompraCapturada} compra
 * @param {(compra: import('../actual/captura.js').CompraCapturada, contaId: string) => Promise<{nota: string, categoria: string|null, favorecidoId?: string|null}>} [sugerir]
 * @returns {Promise<ReturnType<typeof crypto.randomUUID>>} id da transação
 */
async function gravarNoActual(contaId, compra, sugerir = sugerirLancamento) {
  let sugestao;
  try { sugestao = await sugerir(compra, contaId); }
  catch (error) {
    warn(`⚠️  Captura: sugestão de nota e categoria indisponível (${errMsg(error)})`);
    sugestao = null;
  }
  const nota = String(sugestao?.nota ?? '').trim() || notaPadraoCompra(compra, undefined, contaId);
  const categoria = sugestao?.categoria || null;
  const favorecidoId = sugestao?.favorecidoId || null;
  /** @type {Pick<typeof import('@actual-app/api'), 'addTransactions' | 'sync'>} */
  const api = await require('../actual/sdk.js').loadActualAPI();
  const txId = crypto.randomUUID();
  if (!core.ehUuidTransacao(txId)) throw new Error(`Captura: id de transação inválido (${txId})`);
  await api.addTransactions(contaId, [{
    id: txId, date: compra.dia, amount: compra.valor, cleared: false,
    ...(favorecidoId ? { payee: favorecidoId } : { payee_name: compra.estabelecimento }),
    imported_payee: compra.estabelecimento, notes: nota,
    ...(categoria ? { category: categoria } : {}),
  }]);
  try { await api.sync(); } catch (error) { warn(`⚠️  Captura gravada; sync pendente (${errMsg(error)})`); }
  return txId;
}

/**
 * Baixa a versão remota do orçamento antes da checagem de importação: o cache
 * local pode estar atrás do que outro cliente gravou. Falha de rede não impede
 * a captura de ser gravada agora — o próximo sync traz o banco.
 */
async function sincronizarOrcamento() {
  try {
    await require('../actual/sdk.js').stabilizeActualAPI();
  } catch (error) {
    warn(`⚠️  Captura: orçamento local não atualizado (${errMsg(error)})`);
  }
}

/** Nota que marca a origem do lançamento, no idioma da instalação. */
function notaWallet() {
  return require('../lib/i18n.js').createLocaleContext(config.localization.locale).t('captura:notes.wallet');
}

/**
 * @param {Record<string, any>} [overrides]
 */
function createCaptura(overrides = {}) {
  const deps = {
    store: capturaStore(),
    settings: () => config.captura,
    contas: () => config.actualBudget.contas || [],
    agora: () => new Date(),
    nota: notaWallet,
    gate: withSdkGate,
    sincronizar: sincronizarOrcamento,
    jaImportada: jaImportadaNoBanco,
    importadas: importadasNoBanco,
    gravar: gravarNoActual,
    repararTxIds: repararTxIdsInvalidos,
    ...overrides,
  };
  /** @type {Promise<any>|null} */
  let reparo = null;
  let avisoReparo = false;
  // Chamada explícita sempre relê o store (útil para teste e operação); o
  // caminho automático guarda o resultado por serviço.
  function reparar() {
    return Promise.resolve().then(() => deps.repararTxIds(deps));
  }
  async function garantirReparo() {
    if (!reparo) {
      reparo = reparar().catch(error => {
        reparo = null;
        if (!avisoReparo) { avisoReparo = true; warn(`⚠️  Captura: reparo de ID pendente (${errMsg(error)})`); }
      });
    }
    await reparo;
  }
  return {
    store: deps.store,
    reparar,
    receber: async (body, token) => { await garantirReparo(); return receber(deps, body, token); },
    lancarPendente: async pedido => { await garantirReparo(); return lancarPendente(deps, pedido); },
    configuracao: () => configuracao(deps),
    semPar: async opts => { await garantirReparo(); return semPar(deps, opts); },
    processarUma: (compra, token, agora, motivoData = null) => processarUma(deps, compra, token, agora, motivoData),
  };
}

/** Transação importada livre que corresponde à compra, `AMBIGUA` ou `null`.
 * @param {Record<string, any>} deps @param {string} contaId @param {number} valor @param {string} dia */
async function possuiImportacao(deps, contaId, valor, dia) {
  return deps.jaImportada(contaId, valor, dia, deps.store.txIdsReservados());
}

/**
 * Registra o resultado sob a chave do aparelho E a do conteúdo: a janela
 * curta (token + cartão + valor + estabelecimento + horário) vale mesmo quando
 * o aparelho mandou um `id`, então as duas precisam conhecer o desfecho.
 * @param {Record<string, any>} deps @param {string} chave @param {string|null} chaveJanela
 * @param {any} resultado @param {Date} agora
 */
function registrar(deps, chave, chaveJanela, resultado, agora) {
  deps.store.registrarProcessada({ chave, ...resultado }, agora);
  if (chaveJanela && chaveJanela !== chave) deps.store.registrarProcessada({ chave: chaveJanela, ...resultado }, agora);
}

/** @param {Record<string, any>} deps @param {import('../actual/captura.js').CompraCapturada} compra
 * @param {string} chave @param {string} motivo @param {Date} agora @param {string} chaveJanela */
async function pendenteDeClassificacao(deps, compra, chave, motivo, agora, chaveJanela) {
  const { item } = deps.store.addPendente({
    chave, chaveJanela, origem: compra.origem, valor: compra.valor, valorTexto: compra.valorTexto,
    estabelecimento: compra.estabelecimento, cartao: compra.cartao, nome: compra.nome,
    data: compra.data, dia: compra.dia, motivo,
  }, agora);
  registrar(deps, chave, chaveJanela, { status: 'a-classificar', motivo, pendenteId: item.id, txId: null, contaId: null }, agora);
  return { status: 'a-classificar', pendenteId: item.id, motivo };
}

/** Copia só o desfecho de um registro já processado, sem `chave` nem `em`. */
function desfecho(feito) {
  const { status, motivo, pendenteId, txId, contaId } = feito;
  return { status, motivo, pendenteId, txId, contaId };
}

/** Desfecho de conteúdo ainda dentro da janela curta (ou `null`). */
function desfechoRecente(deps, chaveJanela, agora) {
  const feito = deps.store.processada(chaveJanela, agora);
  if (!feito) return null;
  return agora.getTime() - Date.parse(feito.em) <= core.JANELA_IDEMPOTENCIA_MS ? feito : null;
}

/**
 * Repete a checagem de idempotência já sob o gate: a chamada concorrente da
 * mesma compra pode ter terminado enquanto esta esperava o SDK. Sem isso, as
 * duas gravariam uma transação cada.
 * @param {Record<string, any>} deps @param {string|null} chaveEstavel
 * @param {string} chaveJanela @param {Date} agora
 */
function repeticaoNoGate(deps, chaveEstavel, chaveJanela, agora) {
  const estavel = chaveEstavel ? deps.store.processada(chaveEstavel, agora) : null;
  const feito = estavel ?? desfechoRecente(deps, chaveJanela, agora);
  if (!feito) return null;
  if (chaveEstavel && !estavel) registrar(deps, chaveEstavel, null, desfecho(feito), agora);
  return repeticao(feito);
}

/**
 * Resposta de um item que já foi processado. Compra pendente continua
 * "a classificar" (é o mesmo resultado); o resto é duplicata.
 * @param {any} feito
 */
function repeticao(feito) {
  if (feito.status === 'a-classificar') {
    return { status: 'a-classificar', ...(feito.pendenteId ? { pendenteId: feito.pendenteId } : {}), motivo: feito.motivo ?? null };
  }
  return { status: 'duplicada', ...(feito.txId ? { transacaoId: feito.txId } : {}), ...(feito.contaId ? { contaId: feito.contaId } : {}) };
}

/** @param {Record<string, any>} deps @param {any} compra @param {any} token @param {Date} agora
 * @param {string|null} [motivoData] @returns {Promise<any>} */
async function processarUma(deps, compra, token, agora, motivoData = null) {
  const chaveJanela = core.chaveDeConteudo(token.id, compra);
  // Sem `id`, a chave de conteúdo com o instante da compra vale como chave
  // estável: o reenvio offline depois da janela ainda é a mesma compra.
  const chaveEstavel = core.chaveEstavel(token.id, compra);
  if (chaveEstavel) {
    const feito = deps.store.processada(chaveEstavel, agora);
    if (feito) return repeticao(feito);
  }
  const recente = desfechoRecente(deps, chaveJanela, agora);
  if (recente) {
    // A chave estável reconheceu o pedido como duplicata pela janela: guarda o
    // desfecho sob ela para o reenvio tardio não gravar outra transação depois
    // que a janela expirar.
    if (chaveEstavel && chaveEstavel !== chaveJanela) registrar(deps, chaveEstavel, null, desfecho(recente), agora);
    return repeticao(recente);
  }
  const chave = chaveEstavel ?? chaveJanela;
  if (motivoData || !compra.dia) return pendenteDeClassificacao(deps, compra, chave, motivoData || 'data-ausente', agora, chaveJanela);

  const cartao = deps.store.cartaoPara(compra.cartao);
  if (!cartao) return pendenteDeClassificacao(deps, compra, chave, 'cartao-sem-mapeamento', agora, chaveJanela);
  // Atualizar, procurar, gravar e registrar sob o MESMO gate: o cache local
  // precisa refletir o servidor antes da busca, ninguém pode importar entre a
  // busca e a escrita, e o desfecho fica persistido antes de soltar o gate para
  // a concorrente que espera a vez.
  const resultado = await deps.gate(async () => {
    const repetido = repeticaoNoGate(deps, chaveEstavel, chaveJanela, agora);
    if (repetido) return { repetido };
    await deps.sincronizar();
    const jaImportada = await possuiImportacao(deps, cartao.contaId, compra.valor, compra.dia);
    if (jaImportada === AMBIGUA) return { jaImportada };
    if (jaImportada) {
      deps.store.registrarVinculo(jaImportada, agora);
      registrar(deps, chave, chaveJanela, { status: 'ja-importada', txId: jaImportada, contaId: cartao.contaId }, agora);
      return { jaImportada };
    }
    const txId = await deps.gravar(cartao.contaId, compra);
    deps.store.registrarGravada({ txId, contaId: cartao.contaId, valor: compra.valor, dia: compra.dia,
      estabelecimento: compra.estabelecimento, cartao: compra.cartao }, agora);
    registrar(deps, chave, chaveJanela, { status: 'gravada', txId, contaId: cartao.contaId }, agora);
    return { txId };
  });
  if (resultado.repetido) return resultado.repetido;
  if (resultado.jaImportada === AMBIGUA) {
    return pendenteDeClassificacao(deps, compra, chave, 'correspondencia-ambigua', agora, chaveJanela);
  }
  if (resultado.jaImportada) return { status: 'ja-importada', transacaoId: resultado.jaImportada, contaId: cartao.contaId };
  return { status: 'gravada', transacaoId: resultado.txId, contaId: cartao.contaId };
}

/** @param {Record<string, any>} deps @param {any} item @param {any} token */
async function preparar(deps, item, token) {
  const settings = deps.settings();
  const agora = deps.agora();
  const validado = core.validarCompra(item, { valorMaxCents: settings.valorMax, agora });
  if (validado.status === 'recusada') return { recusada: validado.motivo };
  const motivoData = validado.status === 'classificar' ? validado.motivo ?? null : null;
  const compra = /** @type {import('../actual/captura.js').CompraCapturada} */ (validado.compra);
  return { resultado: await processarUma(deps, compra, token, agora, motivoData) };
}

/** @param {Record<string, any>} deps @param {any} body @param {any} token
 * @returns {Promise<{status: number, body: any}>} */
async function receber(deps, body, token) {
  const lote = Array.isArray(body?.compras);
  const origem = body?.origem;
  if (lote) {
    if (body.compras.length === 0) return { status: 400, body: { ok: false, code: 'lote-vazio' } };
    if (body.compras.length > core.LIMITES.lote) return { status: 400, body: { ok: false, code: 'lote-grande' } };
    const resultados = [];
    for (const item of body.compras) {
      const preparado = await preparar(deps, { origem, ...(item && typeof item === 'object' ? item : {}) }, token);
      resultados.push(preparado.recusada
        ? { ok: false, status: 'recusada', motivo: preparado.recusada }
        : { ok: true, ...preparado.resultado });
    }
    return { status: 200, body: { ok: true, resultados } };
  }
  const preparado = await preparar(deps, body, token);
  if (preparado.recusada) return { status: 400, body: { ok: false, code: 'compra-recusada', motivo: preparado.recusada } };
  return { status: 200, body: { ok: true, resultado: preparado.resultado } };
}

/** @param {Record<string, any>} deps @param {{id: string, contaId: string, mapear?: boolean}} pedido
 * @returns {Promise<{status: number, body: any}>} */
async function lancarPendente(deps, { id, contaId, mapear = true }) {
  const item = deps.store.pendente(id);
  if (!item) return { status: 404, body: { ok: false, code: 'pendente-nao-encontrado' } };
  const conta = deps.contas().find((/** @type {any} */ c) => c.id === contaId);
  if (!conta) return { status: 400, body: { ok: false, code: 'conta-invalida' } };
  const agora = deps.agora();
  // A data da compra (mesmo antiga) manda; o recebimento é só o último recurso.
  const dia = item.dia || (item.data ? core.diaNoOrcamento(item.data) : null) || core.diaNoOrcamento(item.recebidoEm);
  if (!dia) return { status: 422, body: { ok: false, code: 'data-invalida' } };
  // A fila é a chave de idempotência do lançamento: quem já a esvaziou (outra
  // submissão concorrente) devolve o desfecho registrado, sem gravar de novo.
  const resultado = await deps.gate(async () => {
    if (!deps.store.pendente(id)) return { repetido: deps.store.processada(item.chave, agora) };
    await deps.sincronizar();
    const jaImportada = await possuiImportacao(deps, conta.id, item.valor, dia);
    if (jaImportada && jaImportada !== AMBIGUA) {
      deps.store.registrarVinculo(jaImportada, agora);
      deps.store.removePendente(id);
      registrar(deps, item.chave, item.chaveJanela || item.chave, { status: 'ja-importada', txId: jaImportada, contaId: conta.id }, agora);
      if (mapear) deps.store.setCartao(item.cartao, conta.id, conta.rotulo, agora);
      return { jaImportada };
    }
    const compra = { origem: item.origem ?? 'wallet', id: null, valor: item.valor, valorTexto: item.valorTexto ?? '',
      estabelecimento: item.estabelecimento, cartao: item.cartao, nome: item.nome ?? '', data: item.data, dia };
    const txId = await deps.gravar(conta.id, compra);
    deps.store.registrarGravada({ txId, contaId: conta.id, valor: item.valor, dia,
      estabelecimento: item.estabelecimento, cartao: item.cartao }, agora);
    deps.store.removePendente(id);
    registrar(deps, item.chave, item.chaveJanela || item.chave, { status: 'gravada', txId, contaId: conta.id }, agora);
    if (mapear) deps.store.setCartao(item.cartao, conta.id, conta.rotulo, agora);
    return { txId };
  });
  if (resultado.repetido === null) return { status: 404, body: { ok: false, code: 'pendente-nao-encontrado' } };
  if (resultado.repetido) {
    const { status, txId } = resultado.repetido;
    return { status: 200, body: { ok: true, resultado: { status, ...(txId ? { transacaoId: txId } : {}) } } };
  }
  if (resultado.jaImportada) {
    return { status: 200, body: { ok: true, resultado: { status: 'ja-importada', transacaoId: resultado.jaImportada } } };
  }
  return { status: 200, body: { ok: true, resultado: { status: 'gravada', transacaoId: resultado.txId } } };
}

/** Estado que a Configuração mostra — nunca inclui token em claro nem hash.
 * @param {Record<string, any>} deps */
function configuracao(deps) {
  const settings = deps.settings();
  return {
    ok: true,
    tokens: deps.store.listTokens(),
    cartoes: deps.store.listCartoes(),
    pendentes: deps.store.listPendentes(),
    contas: deps.contas().map((/** @type {any} */ c) => ({ id: c.id, rotulo: c.rotulo, papel: c.papel })),
    valorMax: settings.valorMax,
    diasSemPar: settings.diasSemPar,
    atalhoUrl: settings.atalhoUrl || '',
    limites: core.LIMITES,
  };
}

/**
 * Lançamentos da captura que ainda não ganharam par na importação bancária,
 * mais velhos que `dias`.
 * @param {Record<string, any>} deps @param {{dias?: number, agora?: Date}} [opts]
 * @returns {Promise<Array<{txId: string, contaId: string, valor: number, dia: string,
 *   estabelecimento: string, cartao: string, dias: number}>>}
 */
async function semPar(deps, { dias, agora = deps.agora() } = {}) {
  const limite = Number.isFinite(dias) ? /** @type {number} */ (dias) : deps.settings().diasSemPar;
  const hoje = dates.isoDateBRT(agora);
  const candidatas = deps.store.listGravadas().filter((/** @type {any} */ g) => dates.addDays(g.dia, limite) <= hoje);
  if (!candidatas.length) return [];
  const importadas = deps.importadas(candidatas.map((/** @type {any} */ g) => g.txId));
  return candidatas.filter((/** @type {any} */ g) => !importadas.has(g.txId))
    .map((/** @type {any} */ g) => ({ ...g, dias: Math.round((dates.parseIso(hoje).getTime() - dates.parseIso(g.dia).getTime()) / 86400000) }))
    .sort((/** @type {any} */ a, /** @type {any} */ b) => a.dia.localeCompare(b.dia));
}

module.exports = { createCaptura, AMBIGUA, jaImportadaNoBanco, importadasNoBanco, gravarNoActual, notaWallet,
  historicoDoFavorecido, janelaDoHistorico, sugerirLancamento, diaInt, repararTxIdsInvalidos, transacaoDaCaptura };
