'use strict';
// @ts-check
// Ferramenta MCP `auditoria_conciliacao` (AUD-02): conciliação somente leitura
// entre fontes independentes. Saldos vêm da última fotografia comparável da
// guarda (`balance-check-store`); transações e transferências confrontam o
// payload externo do Open Finance (`raw_synced_data`) com o razão e usam a
// cobertura de `itens_coleta`/`execucoes_coleta` para decidir o que pode ser
// confirmado. Empréstimos confrontam o extrato contratual já gravado com o
// razão na data efetiva do saldo, sem tocar o saldo Pluggy de liquidação.
// Nada aqui sincroniza, grava, migra ou toca a rede.

const crypto = require('node:crypto');
const { createPager, SIGNED_CURSOR } = require('../cursor.js');
const C = require('../comum.js');
const dates = require('../../../lib/dates.js');
const { foldKeepSpaces } = require('../../../lib/text.js');
const { conciliarHolerites } = require('../../../actual/conciliacao-holerite.js');
const { reconstruirFatura, faturasDoPeriodo } = require('../../../actual/conciliacao-cartoes.js');
const { avaliarEmprestimo } = require('../../../actual/conciliacao-emprestimos.js');

const NAME = 'auditoria_conciliacao';
const CHECKS = ['balances', 'transactions', 'transfers', 'cards', 'loans', 'payroll'];
const ISSUE_TYPES = ['balance_divergent', 'missing_in_ledger', 'missing_in_source',
  'transaction_amount_mismatch', 'date_mismatch', 'ambiguous_match',
  'transfer_unpaired', 'transfer_amount_mismatch', 'transfer_currency_review',
  'card_bill_mismatch', 'loan_balance_mismatch', 'payroll_credit_mismatch',
  'payroll_credit_missing', 'matched'];
const MONEY_KEYS = new Set(['amount', 'ledger', 'bank', 'diff', 'difference', 'sourceAmount',
  'ledgerAmount', 'amounts', 'liquido', 'closedTotal', 'projection', 'remaining', 'paidAmount',
  'previousBalance', 'totalAmount', 'statementBalance', 'ledgerBalance', 'expectedLedger',
  'pluggyOutstanding']);
/** `date` é a chave primária (texto vazio quando ausente); `issueId` desempata. */
/** @type {import('../cursor.js').Order} */
const ORDER = [['date', 'asc'], ['issueId', 'asc']];

/** Dinheiro em centavos → reais em qualquer profundidade, só nas chaves de dinheiro. */
function emReais(value, key = '') {
  if (Array.isArray(value)) return value.map(item => emReais(item, key));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([campo, item]) => [campo, emReais(item, campo)]));
  }
  return MONEY_KEYS.has(key) && typeof value === 'number' ? C.reais(value) : value;
}

/** Dia YYYY-MM-DD de um carimbo ISO, no fuso de Brasília. @param {unknown} value */
function diaDeCarimbo(value) {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) return null;
  return dates.isoDateBRT(new Date(value));
}

/** Dias absolutos entre duas datas YYYY-MM-DD. @param {string} a @param {string} b */
function diasEntre(a, b) {
  if (!a || !b) return null;
  const dias = (value) => {
    const [y, m, d] = value.split('-').map(Number);
    return Date.UTC(y, m - 1, d) / 86400000;
  };
  return Math.abs(dias(a) - dias(b));
}

/** Descrição normalizada para a heurística; vazia continua vazia. @param {unknown} value */
function descricaoNormalizada(value) {
  return foldKeepSpaces(value || '');
}

/** Hash estável da ocorrência, ancorado no fato e não no número da página. */
function issueIdDe(partes) {
  return crypto.createHash('sha256').update(JSON.stringify(partes)).digest('hex').slice(0, 24);
}

/** Fonte em memória: `today` é síncrono em todas as fontes do catálogo. */
function hojeDe(sources) {
  try {
    const valor = sources.today?.();
    if (typeof valor === 'string' && C.isRealDate(valor)) return valor;
  } catch { /* usa o relógio */ }
  return dates.isoDate();
}

/** Período resolvido: janela de 90 dias por padrão, como o resto do catálogo. */
function resolverPeriodo(args, hoje) {
  const { de: pedidoDe, ate: pedidoAte } = C.validarPeriodo(args);
  const de = pedidoDe ?? dates.addDays(hoje, -90);
  const ate = pedidoAte ?? hoje;
  if (de > ate) throw C.toolError('invalid_arguments: ate não pode ser anterior a de');
  return { de, ate };
}

/** @param {any} args @param {string} hoje */
function resolverAsOf(args, hoje) {
  if (args.asOf === undefined) return hoje;
  if (!C.isRealDate(args.asOf)) throw C.toolError('invalid_arguments: asOf deve ser data real YYYY-MM-DD');
  return args.asOf;
}

/** @param {any} args */
function resolverChecks(args) {
  if (args.checks === undefined) return [...CHECKS];
  if (!Array.isArray(args.checks) || args.checks.length === 0) {
    throw C.toolError('invalid_arguments: checks deve ter ao menos um item');
  }
  return [...new Set(args.checks)];
}

/** @param {any} args */
function resolverIssueTypes(args) {
  return args.issueTypes === undefined ? [] : [...new Set(args.issueTypes)];
}

/** Linhas da fotografia da guarda, aceitando o formato antigo (só divergências). */
function linhasDaGuarda(snapshot) {
  if (!snapshot) return [];
  if (Array.isArray(snapshot.rows)) return snapshot.rows.map(normalizarLinhaDaGuarda);
  if (Array.isArray(snapshot.drifts)) {
    return snapshot.drifts.map(drift => normalizarLinhaDaGuarda({ ...drift, deferred: false }));
  }
  return [];
}

/** @param {any} row */
function normalizarLinhaDaGuarda(row) {
  return {
    accountId: row.accountId ?? row.id,
    kind: row.kind ?? null,
    currency: row.currency ?? null,
    ledger: Number.isFinite(row.ledger) ? row.ledger : null,
    bank: Number.isFinite(row.bank) ? row.bank : null,
    diff: Number.isFinite(row.diff) ? row.diff : null,
    deferred: row.deferred === true,
    externalAsOf: row.externalAsOf ?? null,
  };
}

/** Fim efetivo da cobertura de um item, em YYYY-MM-DD. Item sem `janelaAte`
 * (coleta sem `dateTo`) termina no momento da coleta — quando ela terminou, ou
 * quando começou —, nunca num limite superior infinito. @param {any} item */
function fimDaCobertura(item) {
  if (item.janelaAte != null) return item.janelaAte;
  return diaDeCarimbo(item.terminadaEm) ?? diaDeCarimbo(item.iniciadaEm);
}

/** Cobertura da coleta para a janela pedida. */
function coberturaDaConta(conta, collection, de, ate) {
  if (!conta.integrated) return { status: 'not_applicable', motivo: 'sem_integracao' };
  const accountId = conta.accountId ?? conta.id;
  const itens = collection.filter(item => item.contaId === accountId);
  if (itens.length === 0) return { status: 'unavailable', motivo: 'sem_coleta' };
  const fim = item => fimDaCobertura(item);
  const cobre = item => (item.janelaDe == null || item.janelaDe <= de)
    && (fim(item) != null && fim(item) >= ate);
  const sobrepoe = item => {
    const ateItem = fim(item);
    return !((ateItem != null && ateItem < de)
      || (item.janelaDe != null && item.janelaDe > ate));
  };
  const completo = itens.find(item => item.completo === true && cobre(item));
  if (completo) return { status: 'complete', item: completo, janelaAte: fim(completo) };
  return itens.some(sobrepoe)
    ? { status: 'partial', motivo: 'cobertura_parcial' }
    : { status: 'unavailable', motivo: 'sem_coleta_na_janela' };
}

/** Contas internas com a cobertura e os contadores zerados. */
function montarContas(leitura, ctx) {
  return (leitura.accounts ?? []).map(conta => {
    const cobertura = coberturaDaConta(conta, leitura.collection ?? [], ctx.de, ctx.ate);
    return {
      accountId: conta.id,
      name: conta.name,
      currency: conta.currency || 'BRL',
      integrated: conta.integrated === true,
      balanceIntegrated: conta.balanceIntegrated === true,
      accountType: conta.accountType ?? 'checking',
      offbudget: conta.offbudget === true,
      closed: conta.closed === true,
      transactionCoverage: cobertura.status,
      coverageReason: cobertura.motivo ?? null,
      coverageItem: cobertura.item
        ? { ...cobertura.item, janelaAte: cobertura.janelaAte ?? cobertura.item.janelaAte }
        : null,
      ledgerBalance: null,
      externalBalance: null,
      difference: null,
      ledgerAsOf: null,
      externalAsOf: null,
      balanceType: null,
      source: null,
      status: 'not_applicable',
      statusReason: 'nao_solicitado',
      matchedCount: 0,
      unmatchedSourceCount: 0,
      unmatchedLedgerCount: 0,
      ambiguousCount: 0,
    };
  });
}

/** Filtra itens por conta e separa os que podem casar dos manuais/transferências. */
function itensDaConta(leitura, conta) {
  const razao = (leitura.ledgerItems ?? []).filter(item => item.accountId === conta.accountId);
  const idsDeTransferencia = new Set(razao.filter(item => item.transferredId).map(item => item.id));
  const fontes = (leitura.sourceItems ?? [])
    .filter(item => item.accountId === conta.accountId && !idsDeTransferencia.has(item.rowId));
  return {
    fontes,
    razao: razao.filter(item => !item.transferredId),
    transferencias: razao.filter(item => item.transferredId),
  };
}

/** Agrupa por chave não nula; devolve só os grupos repetidos. */
function gruposRepetidos(itens, chave) {
  const grupos = new Map();
  for (const item of itens) {
    const valor = item[chave];
    if (typeof valor !== 'string' || valor === '') continue;
    const lista = grupos.get(valor) ?? [];
    lista.push(item);
    grupos.set(valor, lista);
  }
  return [...grupos.entries()].filter(([, lista]) => lista.length > 1);
}

/** Candidato heurístico: mesmo valor exato, mesma moeda, até 3 dias e descrição. */
function candidatosHeuristicos(fonte, razao) {
  const descricao = descricaoNormalizada(fonte.description);
  if (!descricao || !Number.isFinite(fonte.amount)) return [];
  return razao.filter(item => {
    if (!Number.isFinite(item.amount) || item.amount !== fonte.amount) return false;
    const dias = diasEntre(fonte.date, item.date);
    if (dias === null || dias > 3) return false;
    const outra = descricaoNormalizada(item.description);
    if (!outra) return false;
    return outra === descricao || outra.includes(descricao) || descricao.includes(outra);
  });
}

/** Ref externa publicada (dinheiro convertido depois por `emReais`). */
function refDaFonte(item) {
  return { source: 'open_finance', externalId: item.externalId, accountId: item.accountId,
    date: item.date, amount: item.amount, status: item.status };
}

/** Identificador estável de uma referência, para ordenar e compor o issueId. */
function chaveDaRef(ref) {
  return ref.externalId ?? ref.checkedAt ?? ref.key ?? ref.accountId ?? '';
}

/** Ocorrência interna, ainda em centavos. */
function criarOcorrencia({ kind, severity, confidence, conta, relatedAccountIds = [],
  ledgerTransactionIds = [], sourceRefs = [], amount = null, date = '', reasonCodes = [],
  evidence = {}, recommendedInvestigation, fato = null }) {
  const ids = [...new Set(ledgerTransactionIds)].sort();
  const refs = [...sourceRefs].sort((a, b) => String(chaveDaRef(a)).localeCompare(String(chaveDaRef(b))));
  const issueId = issueIdDe([kind, conta.accountId, relatedAccountIds, ids,
    refs.map(chaveDaRef), date, amount]);
  return { issueId, kind, severity, confidence, accountId: conta.accountId, relatedAccountIds,
    ledgerTransactionIds: ids, sourceRefs: refs, amountCents: amount, date: date ?? '',
    reasonCodes: [...new Set(reasonCodes)], evidence, recommendedInvestigation, currency: conta.currency,
    fato };
}

/** Confiança de uma ausência: cobertura completa + identidade suficiente. */
function confiancaDeAusencia(cobertura, temIdentidade) {
  if (cobertura.status !== 'complete') return 'candidate';
  return temIdentidade ? 'confirmed' : 'candidate';
}

/** Código de cobertura usado no motivo da ocorrência. */
function codigoCobertura(cobertura) {
  if (cobertura.status === 'complete') return 'cobertura_completa';
  if (cobertura.status === 'partial') return 'cobertura_parcial';
  return 'sem_cobertura';
}

/** Evidência de cobertura repetida nas ausências. */
function evidenciaCobertura(cobertura, de, ate) {
  return { coverage: cobertura.status, coverageReason: cobertura.motivo ?? null,
    coverageFrom: cobertura.item?.janelaDe ?? de,
    coverageTo: cobertura.janelaAte ?? cobertura.item?.janelaAte ?? ate };
}

/** Compara um par já casado; publica divergência de valor/data ou `matched`. */
function avaliarPar(fonte, razao, conta, ctx, confianca, heuristica) {
  const issues = [];
  const fato = `par:${conta.accountId}:${fonte.externalId ?? fonte.rowId ?? '?'}:${razao.id}`;
  const evidence = { externalId: fonte.externalId, sourceDate: fonte.date, sourceAmount: fonte.amount,
    sourceStatus: fonte.status, ledgerDate: razao.date, ledgerAmount: razao.amount,
    description: razao.description ?? fonte.description };
  if (Number.isFinite(fonte.amount) && Number.isFinite(razao.amount) && fonte.amount !== razao.amount) {
    issues.push(criarOcorrencia({ kind: 'transaction_amount_mismatch', severity: 'high',
      confidence: 'confirmed', conta, ledgerTransactionIds: [razao.id], sourceRefs: [refDaFonte(fonte)],
      amount: razao.amount - fonte.amount, date: razao.date ?? fonte.date,
      reasonCodes: [heuristica ? 'casamento_heuristico' : 'referencia_externa'], evidence,
      recommendedInvestigation: 'Conferir o valor do lançamento externo e do razão.', fato }));
  } else if (!Number.isFinite(fonte.amount) || !Number.isFinite(razao.amount)) {
    issues.push(criarOcorrencia({ kind: 'transaction_amount_mismatch', severity: 'medium',
      confidence: 'candidate', conta, ledgerTransactionIds: [razao.id], sourceRefs: [refDaFonte(fonte)],
      amount: null, date: razao.date ?? fonte.date, reasonCodes: ['valor_ausente'], evidence,
      recommendedInvestigation: 'Conferir o valor do lançamento: um dos lados não informou o valor.', fato }));
  }
  // Compra parcelada no cartão: o payload data a COMPRA e o razão data cada
  // parcela no vencimento, então a divergência é estrutural e permanente. O
  // inspetor de importação já ignora `payload.installments` na checagem de
  // data; aqui o tratamento é o mesmo, senão toda parcela posterior alerta.
  const dias = fonte.installments ? null : diasEntre(fonte.date, razao.date);
  if (dias !== null && dias > 0) {
    const pendente = fonte.status === 'PENDING' || dias <= 3;
    issues.push(criarOcorrencia({ kind: 'date_mismatch', severity: dias <= 3 ? 'info' : 'medium',
      confidence: confianca, conta, ledgerTransactionIds: [razao.id], sourceRefs: [refDaFonte(fonte)],
      amount: razao.amount ?? fonte.amount, date: razao.date ?? fonte.date,
      reasonCodes: [pendente ? 'pendente_ou_postado' : 'data_divergente'],
      evidence: { ...evidence, days: dias },
      recommendedInvestigation: 'Conferir a data: pendente pode virar posted.',
      fato }));
  }
  if (issues.length === 0 && ctx.includeMatched) {
    issues.push(criarOcorrencia({ kind: 'matched', severity: 'info', confidence: confianca, conta,
      ledgerTransactionIds: [razao.id], sourceRefs: [refDaFonte(fonte)], amount: razao.amount ?? fonte.amount,
      date: razao.date ?? fonte.date, reasonCodes: [heuristica ? 'casamento_heuristico' : 'casamento_exato'],
      evidence, recommendedInvestigation: 'Nenhuma ação: os dois lados batem.', fato }));
  }
  return issues;
}

/** Ausência de uma fonte no razão (ou de um lançamento do razão na fonte). */
function ocorrenciaAusente(fonte, razao, conta, cobertura, ctx, lado) {
  const doRazao = lado === 'razao';
  const confianca = confiancaDeAusencia(cobertura,
    Boolean(doRazao ? razao?.financialId : fonte?.externalId));
  return criarOcorrencia({
    kind: doRazao ? 'missing_in_source' : 'missing_in_ledger',
    severity: 'medium', confidence: confianca, conta,
    ledgerTransactionIds: doRazao ? [razao.id] : [],
    sourceRefs: doRazao ? [] : [refDaFonte(fonte)],
    amount: doRazao ? razao.amount : fonte.amount,
    date: doRazao ? razao.date : fonte.date,
    reasonCodes: [codigoCobertura(cobertura),
      ...(doRazao ? (razao.financialId ? [] : ['sem_referencia_externa_no_razao'])
        : (fonte.externalId ? [] : ['sem_referencia_externa']))],
    evidence: { ...evidenciaCobertura(cobertura, ctx.de, ctx.ate),
      externalId: doRazao ? razao.financialId : fonte.externalId,
      description: doRazao ? razao.description : fonte.description,
      sourceStatus: doRazao ? null : fonte.status },
    recommendedInvestigation: doRazao
      ? 'Conferir se o lançamento do razão veio da coleta ou é manual.'
      : 'Conferir se o lançamento externo foi importado para a conta.',
    fato: doRazao ? `ausente-razao:${razao.id}` : `ausente-fonte:${fonte.externalId ?? fonte.rowId}`,
  });
}

/** Referência externa repetida vira `ambiguous_match`; nenhuma linha é escolhida. */
function marcarReferenciasRepetidas(fontes, razao, conta, usadosFonte, usadosRazao) {
  const issues = [];
  let ambiguous = 0;
  for (const [externalId, lista] of gruposRepetidos(fontes, 'externalId')) {
    const ids = lista.map(item => item.rowId);
    issues.push(criarOcorrencia({ kind: 'ambiguous_match', severity: 'medium',
      confidence: 'ambiguous', conta, ledgerTransactionIds: ids, sourceRefs: lista.map(refDaFonte),
      amount: lista[0].amount, date: lista[0].date, reasonCodes: ['referencia_externa_repetida'],
      evidence: { externalId, sourceRows: ids },
      recommendedInvestigation: 'Conferir as linhas com a mesma referência externa; nenhuma foi escolhida automaticamente.',
      fato: `dup-fonte:${externalId}` }));
    for (const item of lista) usadosFonte.add(item);
    ambiguous++;
  }
  for (const [externalId, lista] of gruposRepetidos(razao, 'financialId')) {
    const ids = lista.map(item => item.id);
    issues.push(criarOcorrencia({ kind: 'ambiguous_match', severity: 'medium',
      confidence: 'ambiguous', conta, ledgerTransactionIds: ids,
      sourceRefs: [{ source: 'open_finance', externalId, accountId: conta.accountId }],
      amount: lista[0].amount, date: lista[0].date,
      reasonCodes: ['referencia_externa_repetida_no_razao'], evidence: { externalId, ledgerIds: ids },
      recommendedInvestigation: 'Conferir as linhas do razão com a mesma referência externa; nenhuma foi escolhida automaticamente.',
      fato: `dup-razao:${externalId}` }));
    for (const item of lista) usadosRazao.add(item);
    ambiguous++;
  }
  return { issues, ambiguous };
}

/** Casa fonte e razão pela referência externa estável, em ordem de fonte. */
function casarPorReferencia(fontes, razao, conta, ctx, usadosFonte, usadosRazao) {
  const issues = [];
  let matched = 0;
  const razaoPorRef = new Map();
  for (const item of razao) {
    if (!usadosRazao.has(item) && item.financialId) razaoPorRef.set(item.financialId, item);
  }
  for (const fonte of fontes) {
    if (usadosFonte.has(fonte) || !fonte.externalId) continue;
    const par = razaoPorRef.get(fonte.externalId);
    if (!par || usadosRazao.has(par)) continue;
    usadosFonte.add(fonte);
    usadosRazao.add(par);
    matched++;
    issues.push(...avaliarPar(fonte, par, conta, ctx, 'confirmed', false));
  }
  return { issues, matched };
}

/** Heurística só casa o que não é ambíguo e só como candidato. */
function casarPorHeuristica(fontes, razao, conta, ctx, usadosFonte, usadosRazao) {
  const issues = [];
  let matched = 0;
  let ambiguous = 0;
  const razaoLivre = razao.filter(item => !usadosRazao.has(item));
  const fontesRestantes = fontes.filter(item => !usadosFonte.has(item));
  const candidatos = new Map();
  const candidatosPorRazao = new Map();
  for (const fonte of fontesRestantes) {
    const lista = candidatosHeuristicos(fonte, razaoLivre);
    if (lista.length === 0) continue;
    candidatos.set(fonte, lista);
    for (const item of lista) {
      const fontesDoItem = candidatosPorRazao.get(item) ?? [];
      fontesDoItem.push(fonte);
      candidatosPorRazao.set(item, fontesDoItem);
    }
  }
  const ambiguos = new Set();
  for (const [fonte, lista] of candidatos) {
    if (lista.length > 1 || lista.some(item => (candidatosPorRazao.get(item)?.length ?? 0) > 1)) {
      ambiguos.add(fonte);
    }
  }
  for (const fonte of ambiguos) {
    const lista = candidatos.get(fonte) ?? [];
    const ids = lista.map(item => item.id);
    issues.push(criarOcorrencia({ kind: 'ambiguous_match', severity: 'medium',
      confidence: 'ambiguous', conta, ledgerTransactionIds: ids, sourceRefs: [refDaFonte(fonte)],
      amount: fonte.amount, date: fonte.date, reasonCodes: ['candidatos_empatados'],
      evidence: { externalId: fonte.externalId, ledgerIds: ids, sourceDate: fonte.date },
      recommendedInvestigation: 'Conferir as linhas candidatas; nenhuma foi escolhida automaticamente.',
      fato: `ambiguo:${conta.accountId}:${fonte.externalId ?? fonte.rowId}` }));
    usadosFonte.add(fonte);
    for (const item of lista) usadosRazao.add(item);
    ambiguous++;
  }
  for (const [fonte, lista] of candidatos) {
    if (ambiguos.has(fonte)) continue;
    const alvo = lista[0];
    if (usadosRazao.has(alvo)) continue;
    usadosFonte.add(fonte);
    usadosRazao.add(alvo);
    matched++;
    issues.push(...avaliarPar(fonte, alvo, conta, ctx, 'candidate', true));
  }
  return { issues, matched, ambiguous };
}

/** O que sobrou sem par vira ausência na fonte ou no razão. */
function registrarAusencias(fontes, razao, conta, cobertura, ctx, usadosFonte, usadosRazao) {
  const issues = [];
  let unmatchedSource = 0;
  let unmatchedLedger = 0;
  for (const fonte of fontes) {
    if (usadosFonte.has(fonte)) continue;
    unmatchedSource++;
    issues.push(ocorrenciaAusente(fonte, null, conta, cobertura, ctx, 'fonte'));
  }
  for (const item of razao) {
    if (usadosRazao.has(item)) continue;
    unmatchedLedger++;
    issues.push(ocorrenciaAusente(null, item, conta, cobertura, ctx, 'razao'));
  }
  return { issues, unmatchedSource, unmatchedLedger };
}

/** Casamento de uma conta: referência exata, heurística só como candidato, ausências. */
function conciliarContaTransacoes(conta, dados, ctx, cobertura) {
  const fontes = dados.fontes;
  const razao = dados.razao.filter(item => !item.manual);
  const usadosFonte = new Set();
  const usadosRazao = new Set();
  const repetidas = marcarReferenciasRepetidas(fontes, razao, conta, usadosFonte, usadosRazao);
  const exatas = casarPorReferencia(fontes, razao, conta, ctx, usadosFonte, usadosRazao);
  const heuristicas = casarPorHeuristica(fontes, razao, conta, ctx, usadosFonte, usadosRazao);
  const ausencias = registrarAusencias(fontes, razao, conta, cobertura, ctx, usadosFonte, usadosRazao);
  return {
    issues: [...repetidas.issues, ...exatas.issues, ...heuristicas.issues, ...ausencias.issues],
    matched: exatas.matched + heuristicas.matched,
    ambiguous: repetidas.ambiguous + heuristicas.ambiguous,
    unmatchedSource: ausencias.unmatchedSource,
    unmatchedLedger: ausencias.unmatchedLedger,
  };
}

/** Conciliação de transações por conta integrada; contas sem integração não entram. */
function conciliarTransacoes(leitura, contas, ctx) {
  const issues = [];
  if (!ctx.checks.includes('transactions')) return issues;
  for (const conta of contas) {
    if (!conta.integrated) continue;
    const cobertura = coberturaDaConta(conta, leitura.collection ?? [], ctx.de, ctx.ate);
    const resultado = conciliarContaTransacoes(conta, itensDaConta(leitura, conta), ctx, cobertura);
    conta.matchedCount = resultado.matched;
    conta.ambiguousCount += resultado.ambiguous;
    conta.unmatchedSourceCount = resultado.unmatchedSource;
    conta.unmatchedLedgerCount = resultado.unmatchedLedger;
    issues.push(...resultado.issues);
  }
  return issues;
}

/** @param {string} date @param {string} de @param {string} ate */
function dentroDaJanela(date, de, ate) {
  return typeof date === 'string' && date >= de && date <= ate;
}

/** Transferências: pernas recíprocas, moeda e valor. `contasConhecidas` inclui a
 * conta da perna oposta mesmo quando o resultado publicado é filtrado por conta. */
function conciliarTransferencias(leitura, contas, ctx, contasConhecidas = contas) {
  const issues = [];
  if (!ctx.checks.includes('transfers')) return issues;
  const porId = new Map((leitura.ledgerItems ?? []).map(item => [item.id, item]));
  const contasPorId = new Map(contasConhecidas.map(conta => [conta.accountId, conta]));
  const alvo = new Set(contas.map(conta => conta.accountId));
  const processados = new Set();
  for (const leg of leitura.ledgerItems ?? []) {
    if (!leg.transferredId || processados.has(leg.id) || !alvo.has(leg.accountId)) continue;
    const conta = contasPorId.get(leg.accountId);
    if (!conta || !dentroDaJanela(leg.date, ctx.de, ctx.ate)) continue;
    const par = porId.get(leg.transferredId);
    processados.add(leg.id);
    if (!par || par.transferredId !== leg.id) {
      const cobertura = coberturaDaConta(conta, leitura.collection ?? [], ctx.de, ctx.ate);
      const confianca = cobertura.status === 'complete' ? 'confirmed' : 'candidate';
      issues.push(criarOcorrencia({ kind: 'transfer_unpaired', severity: 'medium', confidence: confianca,
        conta, relatedAccountIds: par ? [conta.accountId, par.accountId] : [conta.accountId],
        ledgerTransactionIds: [leg.id],
        amount: leg.amount, date: leg.date, reasonCodes: [codigoCobertura(cobertura),
          par ? 'vinculo_nao_reciproco' : 'perna_oposta_ausente'],
        evidence: { legIds: [leg.id, par?.id].filter(Boolean), transferredIds: [leg.transferredId],
          offBudget: conta.offbudget, closed: conta.closed, ...evidenciaCobertura(cobertura, ctx.de, ctx.ate) },
        recommendedInvestigation: 'Conferir a perna oposta e o vínculo recíproco da transferência.',
        fato: `transferencia:${leg.id}` }));
      continue;
    }
    processados.add(par.id);
    const contaPar = contasPorId.get(par.accountId);
    const cobertura = coberturaDaConta(conta, leitura.collection ?? [], ctx.de, ctx.ate);
    const coberturaPar = contaPar
      ? coberturaDaConta(contaPar, leitura.collection ?? [], ctx.de, ctx.ate)
      : { status: 'unavailable', motivo: 'conta_fora_do_escopo' };
    const confianca = cobertura.status === 'complete' && coberturaPar.status === 'complete'
      ? 'confirmed' : 'candidate';
    const currencies = [conta.currency, contaPar?.currency ?? null];
    const base = { legIds: [leg.id, par.id], transferredIds: [leg.transferredId, par.transferredId],
      currencies, offBudget: conta.offbudget || contaPar?.offbudget === true,
      closed: conta.closed || contaPar?.closed === true };
    if (contaPar && conta.currency !== contaPar.currency) {
      issues.push(criarOcorrencia({ kind: 'transfer_currency_review', severity: 'medium',
        confidence: 'candidate', conta, relatedAccountIds: [conta.accountId, contaPar.accountId],
        ledgerTransactionIds: [leg.id, par.id], amount: null, date: leg.date,
        reasonCodes: ['moedas_divergentes'], evidence: base,
        recommendedInvestigation: 'Conferir a moeda das duas pernas; não comparar valor nominal entre moedas.',
        fato: `transferencia:${[leg.id, par.id].sort().join(':')}` }));
    } else if (leg.amount !== -par.amount) {
      issues.push(criarOcorrencia({ kind: 'transfer_amount_mismatch', severity: 'high',
        confidence: 'confirmed', conta, relatedAccountIds: [conta.accountId, contaPar?.accountId].filter(Boolean),
        ledgerTransactionIds: [leg.id, par.id], amount: leg.amount + par.amount, date: leg.date,
        reasonCodes: ['valor_das_pernas_divergente'], evidence: base,
        recommendedInvestigation: 'Conferir o valor das duas pernas da transferência.',
        fato: `transferencia:${[leg.id, par.id].sort().join(':')}` }));
    } else if (ctx.includeMatched) {
      issues.push(criarOcorrencia({ kind: 'matched', severity: 'info', confidence: confianca,
        conta, relatedAccountIds: [conta.accountId, contaPar?.accountId].filter(Boolean),
        ledgerTransactionIds: [leg.id, par.id],
        amount: null, date: leg.date, reasonCodes: ['transferencia_reciproca'], evidence: base,
        recommendedInvestigation: 'Nenhuma ação: as duas pernas batem.',
        fato: `transferencia:${[leg.id, par.id].sort().join(':')}` }));
    }
  }
  return issues;
}

/** Uma conta de saldo: status, corte e a ocorrência quando há divergência. */
function conciliarSaldoConta(conta, snapshot, snapshotDia, linha, ctx) {
  const issues = [];
  if (!conta.balanceIntegrated) {
    conta.status = 'not_applicable';
    conta.statusReason = 'sem_integracao';
    return issues;
  }
  if (!snapshot) {
    conta.status = 'unavailable';
    conta.statusReason = 'sem_snapshot_saldo';
    return issues;
  }
  if (!snapshotDia) {
    conta.status = 'unavailable';
    conta.statusReason = 'snapshot_invalido';
    return issues;
  }
  if (!linha) {
    conta.status = 'unavailable';
    conta.statusReason = 'sem_snapshot_da_conta';
    return issues;
  }
  const esperado = conta.accountType === 'creditCard' ? 'CREDIT'
    : (['checking', 'savings'].includes(conta.accountType) ? 'BANK' : null);
  if (esperado && linha.kind && linha.kind !== esperado) {
    conta.status = 'unavailable';
    conta.statusReason = 'natureza_divergente';
    return issues;
  }
  if (linha.currency && linha.currency !== conta.currency) {
    conta.status = 'unavailable';
    conta.statusReason = 'moeda_divergente';
    return issues;
  }
  conta.balanceType = linha.kind;
  if (snapshotDia !== ctx.asOf) {
    conta.status = 'unavailable';
    conta.statusReason = snapshotDia < ctx.asOf
      ? 'snapshot_anterior_ao_corte' : 'snapshot_posterior_ao_corte';
    if (linha.diff !== 0 && snapshotDia < ctx.asOf) {
      issues.push(ocorrenciaSaldo(conta, linha, snapshot, snapshotDia, 'candidate',
        ['source_stale', 'snapshot_anterior_ao_corte']));
    }
    return issues;
  }
  conta.ledgerBalance = linha.ledger;
  conta.externalBalance = linha.bank;
  conta.difference = linha.diff;
  conta.ledgerAsOf = snapshotDia;
  conta.externalAsOf = linha.externalAsOf ? diaDeCarimbo(linha.externalAsOf) ?? snapshotDia : snapshotDia;
  conta.source = 'pluggy';
  if (linha.deferred) {
    conta.status = 'partial';
    conta.statusReason = 'conta_adiada_extrato_dia_util';
    if (linha.diff !== 0) {
      issues.push(ocorrenciaSaldo(conta, linha, snapshot, snapshotDia, 'candidate',
        ['conta_adiada_extrato_dia_util']));
    }
    return issues;
  }
  if (linha.diff === 0) {
    conta.status = 'matched';
    conta.statusReason = null;
    return issues;
  }
  if (conta.externalAsOf !== null && conta.externalAsOf < snapshotDia) {
    // A fotografia é do corte, mas o saldo externo veio de data anterior: não há
    // como confirmar a divergência contra o razão do corte.
    conta.status = 'partial';
    conta.statusReason = 'saldo_externo_anterior_ao_corte';
    issues.push(ocorrenciaSaldo(conta, linha, snapshot, snapshotDia, 'candidate',
      ['source_stale', 'saldo_externo_anterior_ao_corte']));
    return issues;
  }
  conta.status = 'divergent';
  conta.statusReason = 'divergencia_de_saldo';
  issues.push(ocorrenciaSaldo(conta, linha, snapshot, snapshotDia, 'confirmed', ['divergencia_de_saldo']));
  return issues;
}

/** Ocorrência de saldo, sempre com a fonte externa nomeada. */
function ocorrenciaSaldo(conta, linha, snapshot, snapshotDia, confidence, reasonCodes) {
  return criarOcorrencia({ kind: 'balance_divergent', severity: 'high', confidence, conta,
    amount: linha.diff, date: snapshotDia, reasonCodes,
    sourceRefs: [{ source: 'guarda_saldo', accountId: conta.accountId, checkedAt: snapshot.checkedAt }],
    evidence: { checkedAt: snapshot.checkedAt, ledger: linha.ledger, bank: linha.bank, diff: linha.diff,
      deferred: linha.deferred, fingerprint: snapshot.fingerprint ?? null },
    recommendedInvestigation: 'Conferir o extrato da conta e a soma do razão no corte.',
    fato: `saldo:${conta.accountId}:${snapshotDia}:${linha.diff}` });
}

/** Conciliação de saldos com a última fotografia comparável da guarda. */
function conciliarSaldos(leitura, contas, ctx) {
  const issues = [];
  if (!ctx.checks.includes('balances')) return issues;
  const snapshot = leitura.snapshot ?? null;
  const snapshotDia = snapshot ? diaDeCarimbo(snapshot.checkedAt) : null;
  const porConta = new Map(linhasDaGuarda(snapshot).map(linha => [linha.accountId, linha]));
  for (const conta of contas) {
    issues.push(...conciliarSaldoConta(conta, snapshot, snapshotDia, porConta.get(conta.accountId), ctx));
  }
  return issues;
}

/** Referência publicada de uma folha, sem dados pessoais. */
function refDaFolha(item) {
  return { source: 'holerite', key: item.key, competencia: item.competencia, tipo: item.tipo,
    parcela: item.parcela, disponibilidade: item.disponibilidade, accountId: item.accountId };
}

/** Conta da ocorrência: a do crédito quando existe; sem vínculo fica null. */
function contaDaFolhaOcorrencia(accountId, currency, contas) {
  const conta = (contas ?? []).find(item => item.accountId === accountId);
  return { accountId: accountId ?? null, currency: conta?.currency ?? currency ?? 'BRL' };
}

/** Evidência de uma folha; valores em centavos, convertidos na publicação. */
function evidenciaDaFolha(item, cobertura, ctx) {
  return { competencia: item.competencia, tipo: item.tipo, parcela: item.parcela,
    disponibilidade: item.disponibilidade, liquido: item.liquido, difference: item.difference,
    credit: item.credit ? { id: item.credit.id, date: item.credit.date,
      amount: item.credit.amount, accountId: item.credit.accountId } : null,
    candidates: item.candidates.map(candidate => ({ id: candidate.id, date: candidate.date,
      amount: candidate.amount, accountId: candidate.accountId })),
    windowFrom: item.windowFrom, windowTo: item.windowTo, asOf: ctx.asOf,
    accountIdentified: item.identity.accountKnown,
    currencyComparable: item.identity.currencyComparable,
    salaryCategoryIdentified: item.identity.salaryCategoryKnown,
    ...(cobertura ? { coverage: cobertura.status, coverageReason: cobertura.motivo ?? null } : {}) };
}

/** Ocorrência de uma folha, com o vínculo individual do crédito. */
function ocorrenciaDeFolha(item, { kind, severity, confidence, amount, date = null, reasons,
  ledgerIds = [], evidence, fato, contas }) {
  return criarOcorrencia({ kind, severity, confidence,
    conta: contaDaFolhaOcorrencia(item.accountId, item.currency, contas),
    ledgerTransactionIds: ledgerIds, sourceRefs: [refDaFolha(item)],
    amount, date: date ?? item.disponibilidade ?? '', reasonCodes: reasons, evidence,
    recommendedInvestigation: kind === 'payroll_credit_mismatch'
      ? 'Conferir o valor creditado e o líquido impresso no holerite.'
      : (kind === 'payroll_credit_missing'
        ? 'Conferir se o crédito do líquido entrou no extrato da conta.'
        : 'Conferir o crédito do líquido; nenhum vínculo foi escolhido automaticamente.'),
    fato });
}

/** Cobertura da coleta na janela de crédito da folha. */
function coberturaDaFolha(item, leitura, contas) {
  const conta = (contas ?? []).find(candidata => candidata.accountId === item.accountId);
  if (!conta || item.windowFrom == null || item.windowTo == null) {
    return { status: 'unavailable', motivo: 'conta_sem_vinculo' };
  }
  return coberturaDaConta(conta, leitura.collection ?? [], item.windowFrom, item.windowTo);
}

/** Ocorrência de uma folha resolvida, ambígua, pendente ou ausente. */
function ocorrenciaDoItem(item, leitura, contas, ctx) {
  const evidence = evidenciaDaFolha(item, null, ctx);
  const base = { contas, evidence };
  if (item.status === 'ok' && ctx.includeMatched) {
    return [ocorrenciaDeFolha(item, { ...base, kind: 'matched', severity: 'info',
      confidence: item.identity.suficiente ? 'confirmed' : 'candidate', amount: item.liquido,
      date: item.credit?.date, reasons: item.reasons,
      ledgerIds: item.credit ? [item.credit.id] : [], fato: `holerite:${item.key}` })];
  }
  if (item.status === 'divergent') {
    return [ocorrenciaDeFolha(item, { ...base, kind: 'payroll_credit_mismatch', severity: 'high',
      confidence: item.identity.suficiente ? 'confirmed' : 'candidate', amount: item.difference,
      date: item.credit?.date, reasons: item.reasons,
      ledgerIds: item.credit ? [item.credit.id] : [], fato: `holerite:${item.key}` })];
  }
  if (item.status === 'ambiguous' && !item.disputed) {
    return [ocorrenciaDeFolha(item, { ...base, kind: 'ambiguous_match', severity: 'medium',
      confidence: 'ambiguous', amount: item.liquido, reasons: item.reasons,
      ledgerIds: item.candidates.map(candidate => candidate.id), fato: `holerite:${item.key}` })];
  }
  if (item.status === 'noDate') {
    return [ocorrenciaDeFolha(item, { ...base, kind: 'ambiguous_match', severity: 'medium',
      confidence: 'ambiguous', amount: item.liquido, reasons: item.reasons,
      fato: `holerite:${item.key}` })];
  }
  if (item.status === 'missing' || item.status === 'pending') {
    const cobertura = item.status === 'missing' ? coberturaDaFolha(item, leitura, contas) : null;
    const confirmed = cobertura?.status === 'complete' && item.identity.suficiente;
    return [ocorrenciaDeFolha(item,
      { ...base, evidence: evidenciaDaFolha(item, cobertura, ctx),
        kind: 'payroll_credit_missing', severity: 'medium',
        confidence: confirmed ? 'confirmed' : 'candidate', amount: item.liquido,
        reasons: [...item.reasons, ...(cobertura ? [codigoCobertura(cobertura)] : [])],
        fato: `holerite:${item.key}` })];
  }
  return [];
}

/** Um crédito cobiçado por duas folhas vira um único ambíguo, sem dupla contagem. */
function ocorrenciaDaDisputa(disputa, itensPorChave, ctx, contas) {
  const refs = disputa.folhas.map(chave => itensPorChave.get(chave)).filter(Boolean).map(refDaFolha);
  return criarOcorrencia({ kind: 'ambiguous_match', severity: 'medium', confidence: 'ambiguous',
    conta: contaDaFolhaOcorrencia(disputa.accountId, disputa.currency, contas),
    ledgerTransactionIds: [disputa.creditId], sourceRefs: refs, amount: disputa.credit.amount,
    date: disputa.credit.date, reasonCodes: ['credito_disputado_por_folhas'],
    evidence: { credit: disputa.credit, folhas: disputa.folhas, asOf: ctx.asOf },
    recommendedInvestigation: 'Conferir qual holerite recebeu o crédito; nenhum foi escolhido automaticamente.',
    fato: `holerite-disputa:${disputa.creditId}` });
}

/** Todas as ocorrências de folha, inclusive as disputas entre folhas. */
function ocorrenciasDePayroll(resultado, leitura, contas, ctx) {
  const itensPorChave = new Map(resultado.itens.map(item => [item.key, item]));
  const issues = [];
  for (const item of resultado.itens) issues.push(...ocorrenciaDoItem(item, leitura, contas, ctx));
  for (const disputa of resultado.disputas) {
    issues.push(ocorrenciaDaDisputa(disputa, itensPorChave, ctx, contas));
  }
  return issues;
}

/** Lê o bloco de folha da fonte de conciliação; sem fonte, nada é afirmado. */
function conciliarHoleritesDoLeitura(leitura, contas, ctx) {
  if (!ctx.checks.includes('payroll')) return { resultado: null, issues: [] };
  const fonte = leitura.payroll;
  if (!fonte || fonte.estado !== 'ok') {
    return { resultado: { estado: 'unavailable', motivo: fonte?.motivo ?? 'fonte_indisponivel' },
      issues: [] };
  }
  const resultado = conciliarHolerites({ ...fonte, de: ctx.de, ate: ctx.ate, asOf: ctx.asOf,
    contaId: ctx.contaId ?? leitura.contaId ?? null });
  return { resultado: { ...resultado, estado: 'ok' },
    issues: ocorrenciasDePayroll(resultado, leitura, contas, ctx) };
}

/** Motivo de cobertura parcial da folha, do mais estrutural ao mais conjuntural. */
function motivoPayroll(resultado, leitura, contas) {
  if (resultado.contagens.ambiguas > 0 || resultado.contagens.semData > 0) return 'vinculo_incompleto';
  if (resultado.contagens.semVinculo > 0) return 'conta_sem_vinculo';
  if (resultado.contagens.incomparaveis > 0) return 'moeda_incomparavel';
  if (resultado.contagens.pendentes > 0 || resultado.contagens.futuras > 0) return 'janela_aberta';
  if (resultado.itens.some(item => !item.identity.suficiente)) return 'identidade_incompleta';
  if (resultado.itens.some(item => item.status === 'missing'
    && coberturaDaFolha(item, leitura, contas).status !== 'complete')) return 'cobertura_parcial';
  return null;
}

/** Status da folha na meta, com contagens que não transformam pendência em ausência. */
function statusPayroll(resultado, leitura, contas) {
  if (!resultado) return null;
  if (resultado.estado === 'unavailable') {
    return { status: 'unavailable', motivo: resultado.motivo };
  }
  if (resultado.contagens.folhas === 0) {
    return { status: 'not_applicable', motivo: 'sem_holerite', ...resultado.contagens };
  }
  const motivo = motivoPayroll(resultado, leitura, contas);
  return { status: motivo ? 'partial' : 'ok', ...(motivo ? { motivo } : {}),
    ...resultado.contagens };
}

/** Contagens da conciliação de cartão, sempre sem transformar pendência em
 * confirmação. */
function contagensVaziasCartoes() {
  return { faturas: 0, conferidas: 0, semDivergencia: 0, divergentes: 0, semCobertura: 0,
    incomparaveis: 0, cortePendente: 0, coletaFalhou: 0, cacheAntigo: 0, incompletas: 0 };
}

/** Motivo da cobertura incompleta do cartão, do mais estrutural ao mais conjuntural. */
function motivoCartoes(resultado) {
  if (resultado.coletaFalhou > 0) return 'coleta_falhou';
  if (resultado.cacheAntigo > 0) return 'cache_anterior_ao_fechamento';
  if (resultado.cortePendente > 0) return 'corte_precede_fechamento';
  if (resultado.incomparaveis > 0) return 'moeda_incomparavel';
  if (resultado.motivoCobertura) return resultado.motivoCobertura;
  if (resultado.incompletas > 0) return 'reconstrucao_incompleta';
  return null;
}

/** Status do cartão na meta. Divergência comprovada não é falha do check. */
function statusCartoes(resultado) {
  if (!resultado) return null;
  if (resultado.estado === 'unavailable') {
    return { status: 'unavailable', motivo: resultado.motivo };
  }
  const contagens = contagensVaziasCartoes();
  for (const chave of Object.keys(contagens)) {
    if (Number.isFinite(resultado[chave])) contagens[chave] = resultado[chave];
  }
  if (resultado.motivo === 'sem_cartao') {
    return { status: 'not_applicable', motivo: 'sem_cartao', ...contagens };
  }
  if (contagens.faturas === 0) {
    return { status: 'not_applicable', motivo: 'sem_fatura', ...contagens };
  }
  const motivo = motivoCartoes(resultado);
  return { status: motivo ? 'partial' : 'ok', ...(motivo ? { motivo } : {}), ...contagens };
}

/** Referência publicada de uma fatura, sem dados pessoais. */
function refDaFatura(item, conta) {
  return { source: 'fatura_publicada', externalId: item.billId, billId: item.billId,
    closingDate: item.closingDate, dueDate: item.dueDate, accountId: conta.accountId };
}

/** Evidência de uma fatura; valores em centavos, convertidos na publicação. */
function evidenciaDaFatura(item, conta, cobertura, ctx) {
  return {
    billId: item.billId, closingDate: item.closingDate, dueDate: item.dueDate,
    currency: conta.currency, cycleFrom: item.cycle.from, cycleTo: item.cycle.to,
    closedTotal: item.closedTotal, paidAmount: item.paidAmount, remaining: item.remaining,
    projection: item.projection, difference: item.difference,
    previousBalance: item.previousBalance, previousSource: item.previousSource,
    purchases: item.components.purchases, credits: item.components.credits,
    payments: item.components.payments, opening: item.components.opening,
    asOf: ctx.asOf, coverage: cobertura?.status ?? null,
    coverageReason: cobertura?.motivo ?? null,
  };
}

/** Ocorrência de fatura divergente ou conciliada, com o vínculo da conta. */
function ocorrenciaDaFatura(item, conta, cobertura, ctx, { kind, severity, confidence, amount }) {
  return criarOcorrencia({
    kind, severity, confidence, conta, ledgerTransactionIds: item.ledgerIds,
    sourceRefs: [refDaFatura(item, conta)], amount, date: item.closingDate,
    reasonCodes: [...new Set([...item.reasons, 'cobertura_completa'])],
    evidence: evidenciaDaFatura(item, conta, cobertura, ctx),
    recommendedInvestigation: kind === 'card_bill_mismatch'
      ? 'Conferir os lançamentos do ciclo e o total publicado da fatura.'
      : 'Nenhuma ação: o ciclo do razão bate com a fatura publicada.',
    fato: `fatura:${conta.accountId}:${item.billId}`,
  });
}

/** Conciliação das faturas fechadas publicadas; só confirma com identidade,
 * moeda, corte, cache atual e cobertura completa do ciclo. */
function conciliarCartoesDoLeitura(leitura, contas, ctx) {
  if (!ctx.checks.includes('cards')) return { resultado: null, issues: [] };
  const cartoes = (contas ?? []).filter(conta => conta.accountType === 'creditCard');
  if (cartoes.length === 0) {
    return { resultado: { estado: 'ok', motivo: 'sem_cartao', ...contagensVaziasCartoes() },
      issues: [] };
  }
  const fonte = leitura.cards;
  if (!fonte || fonte.estado !== 'ok') {
    return { resultado: { estado: 'unavailable',
      motivo: fonte?.motivo ?? 'fonte_faturas_indisponivel' }, issues: [] };
  }
  const contagens = { ...contagensVaziasCartoes(), motivoCobertura: null };
  const issues = [];
  for (const conta of cartoes) {
    const dados = (fonte.accounts ?? []).find(item => item.accountId === conta.accountId);
    const bills = dados?.bills ?? [];
    const rows = dados?.rows ?? [];
    for (const bill of faturasDoPeriodo(bills, ctx.de, ctx.ate)) {
      contagens.faturas++;
      const rec = reconstruirFatura({ bill, bills, rows, asOf: ctx.asOf });
      if (rec.status === 'incomplete') {
        contagens.incompletas++;
        continue;
      }
      if (conta.currency !== 'BRL') {
        contagens.incomparaveis++;
        continue;
      }
      if (bill.closingDate > ctx.asOf) {
        contagens.cortePendente++;
        continue;
      }
      if (dados?.lastAttemptState !== 'success') {
        contagens.coletaFalhou++;
        continue;
      }
      const coletaEm = diaDeCarimbo(dados.lastAttemptAt);
      if (coletaEm === null || coletaEm < bill.closingDate) {
        contagens.cacheAntigo++;
        continue;
      }
      const cobertura = coberturaDaConta(conta, leitura.collection ?? [],
        rec.cycle.from, rec.cycle.to);
      if (cobertura.status !== 'complete') {
        contagens.semCobertura++;
        if (!contagens.motivoCobertura) {
          contagens.motivoCobertura = cobertura.status === 'partial'
            ? 'cobertura_parcial' : 'sem_cobertura';
        }
        continue;
      }
      contagens.conferidas++;
      if (rec.status === 'divergent') {
        contagens.divergentes++;
        issues.push(ocorrenciaDaFatura(rec, conta, cobertura, ctx, { kind: 'card_bill_mismatch',
          severity: 'high', confidence: 'confirmed', amount: rec.difference }));
      } else {
        contagens.semDivergencia++;
        if (ctx.includeMatched) {
          issues.push(ocorrenciaDaFatura(rec, conta, cobertura, ctx, { kind: 'matched',
            severity: 'info', confidence: 'confirmed', amount: rec.closedTotal }));
        }
      }
    }
  }
  return { resultado: { estado: 'ok', ...contagens }, issues };
}

/** Contagens da conciliação de empréstimo, sem transformar pendência em
 * divergência. */
function contagensVaziasEmprestimos() {
  return { contas: 0, conferidas: 0, semDivergencia: 0, divergentes: 0,
    semContrato: 0, semSaldo: 0, semVinculo: 0, naturezaIncompativel: 0,
    moedaIncomparavel: 0, evidenciaPosterior: 0, extratoAnterior: 0,
    semCoberturaRazao: 0, sinalIncompativel: 0 };
}

/** Contador de cada motivo de não comparabilidade. */
const CONTAGEM_POR_MOTIVO = {
  sem_extrato_do_contrato: 'semContrato',
  sem_saldo_no_extrato: 'semSaldo',
  saldo_ausente: 'semSaldo',
  data_do_extrato_ausente: 'semSaldo',
  vinculo_incompleto: 'semVinculo',
  natureza_divergente: 'naturezaIncompativel',
  moeda_incomparavel: 'moedaIncomparavel',
  evidencia_posterior_ao_corte: 'evidenciaPosterior',
  extrato_anterior_ao_saldo: 'extratoAnterior',
  sem_cobertura_do_razao: 'semCoberturaRazao',
  sinal_incompativel: 'sinalIncompativel',
};

/** Motivo da cobertura incompleta do empréstimo, do mais estrutural ao mais
 * conjuntural. */
function motivoEmprestimos(resultado) {
  if (resultado.semVinculo > 0) return 'vinculo_incompleto';
  if (resultado.semContrato > 0) return 'sem_extrato_do_contrato';
  if (resultado.semSaldo > 0) return 'sem_saldo_no_extrato';
  if (resultado.naturezaIncompativel > 0) return 'natureza_divergente';
  if (resultado.moedaIncomparavel > 0) return 'moeda_incomparavel';
  if (resultado.evidenciaPosterior > 0) return 'evidencia_posterior_ao_corte';
  if (resultado.extratoAnterior > 0) return 'extrato_anterior_ao_saldo';
  if (resultado.semCoberturaRazao > 0) return 'sem_cobertura_do_razao';
  if (resultado.sinalIncompativel > 0) return 'sinal_incompativel';
  return null;
}

/** Status do empréstimo na meta. Divergência comprovada não é falha do check. */
function statusEmprestimos(resultado) {
  if (!resultado) return null;
  if (resultado.estado === 'unavailable') {
    return { status: 'unavailable', motivo: resultado.motivo };
  }
  const contagens = contagensVaziasEmprestimos();
  for (const chave of Object.keys(contagens)) {
    if (Number.isFinite(resultado[chave])) contagens[chave] = resultado[chave];
  }
  if (contagens.contas === 0) {
    return { status: 'not_applicable', motivo: 'sem_contrato', ...contagens };
  }
  const motivo = motivoEmprestimos(contagens);
  return { status: motivo ? 'partial' : 'ok', ...(motivo ? { motivo } : {}), ...contagens };
}

/** Referência publicada de um extrato contratual, sem número de contrato nem
 * dado pessoal. */
function refDoEmprestimo(resultado, conta) {
  return { source: 'extrato_contratual', accountId: conta.accountId,
    extractDate: resultado.extractDate, balanceDate: resultado.balanceDate,
    dueDate: resultado.dueDate };
}

/** Evidência de um empréstimo; valores em centavos, convertidos na publicação.
 * O saldo Pluggy de liquidação é só informativo. */
function evidenciaDoEmprestimo(resultado, ctx) {
  return { statementBalance: resultado.statementBalance,
    ledgerBalance: resultado.ledgerBalance, expectedLedger: resultado.expectedLedger,
    difference: resultado.difference, pluggyOutstanding: resultado.pluggyOutstanding,
    extractDate: resultado.extractDate, dueDate: resultado.dueDate,
    paidDate: resultado.paidDate, balanceDate: resultado.balanceDate, asOf: ctx.asOf };
}

/** Ocorrência de empréstimo divergente ou conciliado, no mesmo corte do razão. */
function ocorrenciaDoEmprestimo(resultado, conta, ctx, { kind, confidence, amount }) {
  const conciliado = kind === 'matched';
  return criarOcorrencia({
    kind, severity: conciliado ? 'info' : 'high', confidence, conta,
    sourceRefs: [refDoEmprestimo(resultado, conta)], amount,
    date: resultado.balanceDate ?? '',
    reasonCodes: conciliado
      ? ['saldo_do_extrato_confere', 'data_do_pagamento']
      : ['saldo_do_extrato_divergente', 'data_do_pagamento'],
    evidence: evidenciaDoEmprestimo(resultado, ctx),
    recommendedInvestigation: conciliado
      ? 'Nenhuma ação: o razão na data do pagamento bate com o saldo do extrato.'
      : 'Conferir o saldo do contrato, o pagamento e os lançamentos do razão até a data do saldo.',
    fato: `emprestimo:${conta.accountId}:${resultado.balanceDate}`,
  });
}

/** Conciliação dos empréstimos com extrato contratual; só confirma com vínculo,
 * natureza, moeda, corte, evidência e razão comparáveis. */
function conciliarEmprestimosDoLeitura(leitura, contas, ctx) {
  if (!ctx.checks.includes('loans')) return { resultado: null, issues: [] };
  const fonte = leitura.loans;
  if (!fonte || fonte.estado !== 'ok') {
    return { resultado: { estado: 'unavailable',
      motivo: fonte?.motivo ?? 'fonte_emprestimos_indisponivel' }, issues: [] };
  }
  const contagens = contagensVaziasEmprestimos();
  const issues = [];
  for (const item of fonte.accounts ?? []) {
    const conta = contas.find(candidata => candidata.accountId === item.accountId) ?? null;
    const resultado = avaliarEmprestimo(item, ctx.asOf);
    contagens.contas++;
    const chave = CONTAGEM_POR_MOTIVO[resultado.reason];
    if (chave) contagens[chave]++;
    if (!conta) continue;
    conta.loan = resultado;
    if (resultado.status !== 'ok') continue;
    contagens.conferidas++;
    if (resultado.difference === 0) {
      contagens.semDivergencia++;
      if (ctx.includeMatched) {
        issues.push(ocorrenciaDoEmprestimo(resultado, conta, ctx,
          { kind: 'matched', confidence: 'confirmed', amount: resultado.statementBalance }));
      }
    } else {
      contagens.divergentes++;
      issues.push(ocorrenciaDoEmprestimo(resultado, conta, ctx,
        { kind: 'loan_balance_mismatch', confidence: 'confirmed', amount: resultado.difference }));
    }
  }
  return { resultado: { estado: 'ok', ...contagens }, issues };
}

/** Conta publicada, com dinheiro em reais. */
function publicarConta(conta) {
  return { accountId: conta.accountId, currency: conta.currency,
    ledgerBalance: C.reais(conta.ledgerBalance), externalBalance: C.reais(conta.externalBalance),
    difference: C.reais(conta.difference), ledgerAsOf: conta.ledgerAsOf,
    externalAsOf: conta.externalAsOf, balanceType: conta.balanceType, source: conta.source,
    status: conta.status, statusReason: conta.statusReason,
    transactionCoverage: conta.transactionCoverage, matchedCount: conta.matchedCount,
    unmatchedSourceCount: conta.unmatchedSourceCount, unmatchedLedgerCount: conta.unmatchedLedgerCount,
    ambiguousCount: conta.ambiguousCount,
    ...(conta.loan ? { loan: { status: conta.loan.status, statusReason: conta.loan.reason,
      balanceDate: conta.loan.balanceDate, extractDate: conta.loan.extractDate,
      statementBalance: C.reais(conta.loan.statementBalance),
      ledgerBalance: C.reais(conta.loan.ledgerBalance),
      difference: C.reais(conta.loan.difference),
      pluggyOutstanding: C.reais(conta.loan.pluggyOutstanding) } } : {}) };
}

/** Ocorrência publicada, com dinheiro em reais. */
function publicarOcorrencia(issue) {
  return { issueId: issue.issueId, kind: issue.kind, severity: issue.severity,
    confidence: issue.confidence, accountId: issue.accountId,
    ...(issue.relatedAccountIds?.length ? { relatedAccountIds: issue.relatedAccountIds } : {}),
    ledgerTransactionIds: issue.ledgerTransactionIds,
    sourceRefs: emReais(issue.sourceRefs), amount: C.reais(issue.amountCents), date: issue.date,
    reasonCodes: issue.reasonCodes, evidence: emReais(issue.evidence),
    recommendedInvestigation: issue.recommendedInvestigation };
}

/** `includeMatched` e `issueTypes` recortam a página; o resumo usa o mesmo conjunto. */
function filtrarOcorrencias(issues, ctx) {
  let filtradas = issues;
  if (ctx.issueTypes.length) filtradas = filtradas.filter(item => ctx.issueTypes.includes(item.kind));
  if (!ctx.includeMatched) filtradas = filtradas.filter(item => item.kind !== 'matched');
  return filtradas;
}

/** Um empréstimo só explica a divergência de saldo quando mede o MESMO corte,
 * o mesmo razão e o mesmo saldo externo, com a mesma diferença assinada. A
 * diferença do empréstimo é `razão − (−saldo do contrato)`; a do saldo é
 * `razão − banco`. Datas distintas (pagamento × fotografia), sinais opostos ou
 * contrapartes que não batem são fatos independentes. Os demais tipos mantêm a
 * aproximação por conta e valor absoluto. */
function emprestimoComprovaSaldo(saldo, candidato) {
  if (candidato.kind !== 'loan_balance_mismatch') return true;
  const doEmprestimo = candidato.evidence ?? {};
  const doSaldo = saldo.evidence ?? {};
  return candidato.accountId === saldo.accountId
    && candidato.currency === saldo.currency
    && candidato.date === saldo.date
    && candidato.amountCents === saldo.amountCents
    && doEmprestimo.ledgerBalance === doSaldo.ledger
    && doEmprestimo.expectedLedger === doSaldo.bank;
}

/** Agrupa ocorrências que descrevem o mesmo fato, inclusive saldo × lançamento. */
function fatosCompartilhados(issues) {
  const grupos = new Map();
  for (const issue of issues) {
    if (!issue.fato) continue;
    const lista = grupos.get(issue.fato) ?? [];
    lista.push(issue);
    grupos.set(issue.fato, lista);
  }
  const fatos = [];
  for (const [fatoId, lista] of grupos) {
    if (lista.length < 2) continue;
    fatos.push({ fatoId, accountId: lista[0].accountId, motivo: 'mesmo_fato_gera_varios_alertas',
      issueIds: lista.map(item => item.issueId).sort() });
  }
  for (const saldo of issues.filter(item => item.kind === 'balance_divergent' && item.amountCents != null)) {
    const relacionados = issues.filter(item => item.kind !== 'balance_divergent'
      && item.kind !== 'matched' && item.accountId === saldo.accountId && item.amountCents != null
      && Math.abs(item.amountCents) === Math.abs(saldo.amountCents)
      && emprestimoComprovaSaldo(saldo, item));
    if (relacionados.length === 0) continue;
    fatos.push({ fatoId: `saldo-explicado:${saldo.accountId}:${Math.abs(saldo.amountCents)}`,
      accountId: saldo.accountId, motivo: 'mesma_divergencia_de_saldo',
      issueIds: [saldo.issueId, ...relacionados.map(item => item.issueId)].sort() });
  }
  const unicos = new Map();
  for (const fato of fatos) unicos.set(fato.issueIds.join('|'), fato);
  return [...unicos.values()];
}

/** Contagem e magnitude por tipo, severidade, confiança e moeda. */
function montarResumo(issues, contas) {
  const contasPorId = new Map(contas.map(conta => [conta.accountId, conta]));
  const porTipo = {};
  const porSeveridade = {};
  const porConfianca = {};
  const fatos = fatosCompartilhados(issues);
  const ligados = new Set(fatos.flatMap(fato => fato.issueIds));
  // Um par pode gerar duas ocorrências do MESMO fato (valor e data). A magnitude
  // entra uma vez por fato e usa a diferença de valor quando ela existe; senão,
  // o valor da ocorrência serve de base. As duas ocorrências seguem publicadas.
  const magnitudesDoFato = new Map();
  for (const issue of issues) {
    if (!issue.fato || issue.kind === 'matched' || issue.amountCents == null) continue;
    const eValor = issue.kind === 'transaction_amount_mismatch'
      || issue.kind === 'transfer_amount_mismatch';
    const atual = magnitudesDoFato.get(issue.fato);
    if (!atual || (eValor && !atual.eValor)) {
      magnitudesDoFato.set(issue.fato, { magnitude: Math.abs(issue.amountCents), eValor });
    }
  }
  const fatosComMagnitude = new Set();
  const moedas = new Map();
  for (const issue of issues) {
    porTipo[issue.kind] = (porTipo[issue.kind] ?? 0) + 1;
    porSeveridade[issue.severity] = (porSeveridade[issue.severity] ?? 0) + 1;
    porConfianca[issue.confidence] = (porConfianca[issue.confidence] ?? 0) + 1;
    const currency = issue.currency ?? contasPorId.get(issue.accountId)?.currency ?? 'BRL';
    const entry = moedas.get(currency) ?? { currency, total: 0, magnitudeLancamentos: 0,
      magnitudeSaldo: 0, porTipo: {} };
    if (issue.kind !== 'matched') entry.total++;
    entry.porTipo[issue.kind] = (entry.porTipo[issue.kind] ?? 0) + 1;
    if (issue.kind !== 'matched' && issue.amountCents != null) {
      const doFato = issue.fato ? magnitudesDoFato.get(issue.fato) : null;
      const magnitude = doFato ? doFato.magnitude : Math.abs(issue.amountCents);
      if (issue.kind === 'balance_divergent') {
        if (!ligados.has(issue.issueId)) entry.magnitudeSaldo += magnitude;
      } else if (doFato) {
        if (!fatosComMagnitude.has(issue.fato)) {
          fatosComMagnitude.add(issue.fato);
          entry.magnitudeLancamentos += magnitude;
        }
      } else {
        entry.magnitudeLancamentos += magnitude;
      }
    }
    moedas.set(currency, entry);
  }
  const porMoeda = [...moedas.values()].map(entry => ({
    currency: entry.currency,
    total: entry.total,
    magnitude: C.reais(entry.magnitudeLancamentos + entry.magnitudeSaldo),
    magnitudeLancamentos: C.reais(entry.magnitudeLancamentos),
    magnitudeSaldo: C.reais(entry.magnitudeSaldo),
    porTipo: entry.porTipo,
  }));
  const total = issues.filter(item => item.kind !== 'matched').length;
  return { total, concluidos: issues.length - total, porTipo, porSeveridade, porConfianca,
    porMoeda, fatosCompartilhados: fatos };
}

/** Status de cada checagem pedida. */
function montarMeta(leitura, ctx, contas, payroll = null, cards = null, loans = null) {
  const checks = {};
  for (const nome of ctx.checks) {
    if (leitura.estado !== 'ok') {
      checks[nome] = { status: 'unavailable', motivo: leitura.motivo ?? 'fonte_indisponivel' };
      continue;
    }
    if (nome === 'balances') checks[nome] = statusSaldos(contas);
    if (nome === 'transactions') checks[nome] = statusTransacoes(contas);
    if (nome === 'transfers') checks[nome] = statusTransferencias(contas);
    if (nome === 'cards') checks[nome] = statusCartoes(cards);
    if (nome === 'loans') checks[nome] = statusEmprestimos(loans);
    if (nome === 'payroll') checks[nome] = statusPayroll(payroll, leitura, contas);
  }
  return { asOf: ctx.asOf, de: ctx.de, ate: ctx.ate, checks, includeMatched: ctx.includeMatched,
    issueTypes: ctx.issueTypes, inicioCaptura: leitura.inicioCaptura ?? null,
    snapshotEm: leitura.snapshot?.checkedAt ?? null,
    fonteSaldo: leitura.snapshot ? 'guarda_saldo' : null };
}

function statusSaldos(contas) {
  const integradas = contas.filter(conta => conta.balanceIntegrated);
  if (integradas.length === 0) return { status: 'not_applicable', motivo: 'sem_integracao' };
  const comDado = integradas.filter(conta => ['matched', 'divergent', 'partial'].includes(conta.status));
  if (comDado.length === 0) {
    return { status: 'unavailable', motivo: integradas[0]?.statusReason ?? 'sem_snapshot_saldo' };
  }
  return { status: comDado.length === integradas.length ? 'ok' : 'partial' };
}

function statusTransacoes(contas) {
  const integradas = contas.filter(conta => conta.integrated);
  if (integradas.length === 0) return { status: 'not_applicable', motivo: 'sem_integracao' };
  const completas = integradas.filter(conta => conta.transactionCoverage === 'complete');
  if (completas.length === integradas.length) return { status: 'ok' };
  if (completas.length > 0 || integradas.some(conta => conta.transactionCoverage === 'partial')) {
    return { status: 'partial', motivo: 'cobertura_parcial' };
  }
  return { status: 'unavailable', motivo: 'sem_coleta' };
}

function statusTransferencias(contas) {
  return contas.some(conta => conta.integrated)
    ? { status: 'ok' } : { status: 'not_applicable', motivo: 'sem_integracao' };
}

/** Monta o resultado interno (ainda em centavos) a partir da leitura da fonte. */
function montarResultado(leitura, ctx) {
  const todasAsContas = montarContas(leitura, ctx);
  const contas = leitura.contaId
    ? todasAsContas.filter(conta => conta.accountId === leitura.contaId)
    : todasAsContas;
  const payroll = conciliarHoleritesDoLeitura(leitura, contas, ctx);
  const cartoes = conciliarCartoesDoLeitura(leitura, contas, ctx);
  const emprestimos = conciliarEmprestimosDoLeitura(leitura, contas, ctx);
  const issues = leitura.estado === 'ok'
    ? [...conciliarTransacoes(leitura, contas, ctx),
      ...conciliarTransferencias(leitura, contas, ctx, todasAsContas),
      ...conciliarSaldos(leitura, contas, ctx), ...cartoes.issues, ...emprestimos.issues,
      ...payroll.issues]
    : [];
  const filtradas = filtrarOcorrencias(issues, ctx);
  return { meta: montarMeta(leitura, ctx, contas, payroll.resultado, cartoes.resultado,
    emprestimos.resultado),
    contas: contas.map(publicarConta),
    ocorrencias: filtradas.map(publicarOcorrencia), resumo: montarResumo(filtradas, contas) };
}

/** Executor da ferramenta; `size`/`paginate` são injetáveis para os testes de cursor. */
/** @param {{paginate?: ReturnType<typeof createPager>, size?: number}} [options] */
function createExecutor({ paginate = createPager(), size } = {}) {
  return async function auditoriaConciliacao(sources, args = {}) {
    const hoje = hojeDe(sources);
    const { de, ate } = resolverPeriodo(args, hoje);
    const asOf = resolverAsOf(args, hoje);
    const checks = resolverChecks(args);
    const includeMatched = args.includeMatched === true;
    const issueTypes = resolverIssueTypes(args);
    const ctx = { de, ate, asOf, checks, includeMatched, issueTypes, contaId: args.contaId ?? null };
    const leitura = await sources.conciliacao({ de, ate, asOf, contaId: args.contaId,
      incluirPayroll: checks.includes('payroll'), incluirCartoes: checks.includes('cards'),
      incluirEmprestimos: checks.includes('loans') });
    const resultado = montarResultado(leitura, ctx);
    const page = paginate({ rows: resultado.ocorrencias, order: ORDER, size, cursor: args.cursor,
      scope: { contract: NAME, budgetId: sources.budgetId(),
        filters: { de, ate, asOf, contaId: args.contaId ?? null, checks, includeMatched, issueTypes } } });
    return { meta: resultado.meta, contas: resultado.contas, ocorrencias: page.rows,
      resumo: resultado.resumo, ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
      ...(page.aviso ? { aviso: page.aviso } : {}) };
  };
}

const definicoes = [
  { name: NAME, title: 'Conciliação entre fontes',
    description: 'Concilia saldos, transações, transferências, faturas de cartão, empréstimos e holerites'
      + ' entre fontes independentes, sem sincronizar nada. A entrada aceita de/ate (YYYY-MM-DD; padrão: últimos 90 dias),'
      + ' contaId, asOf (corte do saldo, dos créditos e das faturas; padrão hoje), checks (balances,'
      + ' transactions, transfers, cards, loans, payroll; padrão todos), includeMatched (padrão false) e'
      + ' issueTypes. contas traz accountId, currency, ledgerBalance, externalBalance, difference, ledgerAsOf,'
      + ' externalAsOf, balanceType, source, status (matched, divergent, partial, unavailable ou'
      + ' not_applicable), transactionCoverage e as contagens de correspondência. ocorrencias traz issueId,'
      + ' kind, severity, confidence (confirmed, candidate ou ambiguous), accountId, relatedAccountIds,'
      + ' ledgerTransactionIds, sourceRefs, amount, date, reasonCodes, evidence e recommendedInvestigation.'
      + ' resumo conta e mede a magnitude por tipo e moeda sem somar a divergência de saldo com os lançamentos'
      + ' que a explicam, e aponta quando o mesmo fato gera vários alertas. Saldo sem fotografia no corte sai'
      + ' null/unavailable; conta sem integração sai not_applicable; fonte defasada não confirma divergência'
      + ' (source_stale); o razão nunca é rotulado como fonte bancária.'
      + ' No cartão, só o total fechado PUBLICADO é confrontado com o saldo reconstruído NO fechamento do ciclo,'
      + ' por conta e id único de fatura (revisado da parcela ou explícito no payload, achatado ou aninhado), que'
      + ' prevalece sobre o mês indicado para a fatura e a data; sem abertura nem fatura publicada anterior a'
      + ' reconstrução fica incompleta. Pagamento posterior ao fechamento, mesmo com id da fatura, não altera o'
      + ' total histórico: o resultado é estável ao avançar asOf. Pagamentos só são deduplicados por referência'
      + ' estável comum ou vínculo explícito; iguais com identidades distintas contam os dois; identidade'
      + ' incerta que permita totais distintos mantém a fatura incompleta, com projeção e diferença'
      + ' indisponíveis, qualquer que seja o veredito dos extremos.'
      + ' Projeção, total fechado e componentes saem separados; paidAmount e remaining saem null nesta entrega.'
      + ' Só card_bill_mismatch é confirmed com conta, moeda BRL, corte no fechamento, cache bem-sucedido'
      + ' datado no fechamento ou depois e cobertura completa do ciclo; cobertura parcial, cache antigo ou'
      + ' falho, corte antes do fechamento e moeda incomparável saem partial sem comparar valor.'
      + ' No holerite, o líquido de cada folha confronta um crédito individual do razão na conta e moeda do'
      + ' banco impresso, usando a disponibilidade como janela e só créditos até asOf; empate, crédito'
      + ' disputado por duas folhas, conta/data sem vínculo e moeda incomparável não viram divergência'
      + ' confirmada. Só payroll_credit_mismatch é confirmed com identidade e comparabilidade suficientes;'
      + ' janela aberta, fonte indisponível e extrato sem cobertura não afirmam ausência (payroll_credit_missing'
      + ' fica candidate). No empréstimo, o saldo devedor após a última prestação PAGA do contrato atual é'
      + ' confrontado com o razão na data do PAGAMENTO (antecipação e atraso deslocam o corte), nunca no'
      + ' vencimento nem no saldo Pluggy de liquidação, que é só informativo. Só conta de empréstimo em BRL,'
      + ' com extrato emitido até asOf e razão com lançamento até a data do saldo, é comparada; vínculo,'
      + ' natureza, moeda, corte, saldo ou cobertura do razão ausentes saem partial/unavailable, com diferença'
      + ' null. Zero é comparável. loan_balance_mismatch é confirmed na convenção do razão (passivo negativo,'
      + ' diferença razão − saldo externo) e só entra no fato compartilhado com balances quando conta,'
      + ' moeda, corte, sinal, razão e saldo externo comprovam a mesma divergência; sem essa prova cada'
      + ' magnitude fica de pé.'
      + ' Pagina com nextCursor.',
    inputSchema: { type: 'object', properties: {
      de: { ...C.DATE, description: 'YYYY-MM-DD inicial da janela de transações (inclusive); padrão: hoje − 90 dias' },
      ate: { ...C.DATE, description: 'YYYY-MM-DD final da janela de transações (inclusive); padrão: hoje' },
      asOf: { ...C.DATE, description: 'YYYY-MM-DD do corte de saldo; padrão: hoje' },
      contaId: { type: 'string', maxLength: 64, description: 'id da conta; padrão: todas' },
      checks: { type: 'array', items: { type: 'string', enum: [...CHECKS] }, maxItems: CHECKS.length,
        description: 'balances, transactions, transfers, cards, loans ou payroll; padrão: todos' },
      includeMatched: { type: 'boolean',
        description: 'true inclui os pares conciliados na página; padrão false' },
      issueTypes: { type: 'array', items: { type: 'string', enum: [...ISSUE_TYPES] },
        maxItems: ISSUE_TYPES.length, description: 'tipos de ocorrência a devolver; padrão: todos' },
      cursor: SIGNED_CURSOR,
    }, required: [], additionalProperties: false },
    outputSchema: C.objectOut({
      meta: { type: 'object' },
      contas: { type: 'array', items: { type: 'object' } },
      ocorrencias: { type: 'array', items: { type: 'object' } },
      resumo: { type: 'object' },
      nextCursor: { type: 'string' },
      aviso: { type: 'object' },
    }, ['currency', 'meta', 'contas', 'ocorrencias', 'resumo']) },
];

module.exports = {
  definicoes,
  executores: { [NAME]: createExecutor() },
  argsDeTeste: { [NAME]: {} },
  createExecutor,
  // Núcleo puro exportado para os testes de aceite.
  emReais, diaDeCarimbo, diasEntre, descricaoNormalizada, linhasDaGuarda, montarContas,
  coberturaDaConta, gruposRepetidos, candidatosHeuristicos, refDaFonte, criarOcorrencia,
  confiancaDeAusencia, codigoCobertura, evidenciaCobertura, fimDaCobertura, itensDaConta, montarResumo,
  resolverPeriodo, resolverAsOf, resolverChecks, resolverIssueTypes, hojeDe, dentroDaJanela,
  conciliarContaTransacoes, conciliarTransacoes, conciliarTransferencias, conciliarSaldos,
  conciliarCartoesDoLeitura, statusCartoes, contagensVaziasCartoes,
  conciliarEmprestimosDoLeitura, statusEmprestimos, contagensVaziasEmprestimos,
  montarResultado, publicarConta, publicarOcorrencia, filtrarOcorrencias, fatosCompartilhados,
};
