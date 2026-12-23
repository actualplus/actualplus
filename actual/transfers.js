'use strict';
// @ts-check
// Detecta e vincula autotransferências: Pix/TED entre contas de `contas[]` do
// próprio usuário. Converte em transferência nativa do Actual via SDK — nunca
// SQL direto.
//
// O GATILHO É A CATEGORIA DA PLUGGY, não uma lista de CPF configurada à mão.
// Na conferência da troca, `category === 'Same person transfer'` e "CPF do
// titular no imported_payee" selecionavam o mesmo conjunto, e o CPF do titular
// não aparecia em outra categoria da Pluggy, ou seja, sem falso positivo. O sinal
// do payload ganha por não precisar de configuração: conta nova passa a ser coberta
// sem ninguém digitar documento nenhum.
//
// O que a troca NÃO resolve, e é bom não confundir: destino. O `imported_payee`
// é o mesmo texto (o CPF) nas quatro contas e nos dois sentidos, então nem ele
// nem o payload dizem sozinhos para onde o dinheiro foi na maioria dos casos —
// quem responde isso continua sendo o pareamento por valor e data, com o ISPB
// como desempate (`_resolveAmbiguity`).
//
// EXCEÇÃO: lançamento que o usuário JÁ categorizou no Actual não é candidato
// (`_isPending`). Categoria preenchida é decisão tomada sobre o que o
// lançamento é — por exemplo, remessa a uma conta fora do orçamento — e voltar
// a listá-lo como "sem par" seria ruído permanente.

const config = require('../config/config.js');
const { warn, errMsg, suppressConsole, restoreConsole } = require('../lib/utils.js');
const dates  = require('../lib/dates.js');
const {
  isSelfTransferPayload, isInvoicePaymentDebitPayload, isInvoicePaymentCreditPayload,
  isBoletoCreditPayload, isBoletoDebitPayload, counterpartyOf, pluggyCategoryOf, descriptionOf,
  normalizeTransactionPayload,
} = require('../pluggy/payload.js');
const { isReadOnlyDomain } = require('../lib/db.js');
const { loadActualAPI, getVerbose, fetchTransactions, batchUpdateTransactions } = require('./sdk.js');

// Janela de busca de candidatos (dias corridos). Folga sobre MATCH_WINDOW_DAYS
// para garantir que os dois lados de um par ainda apareçam na mesma varredura
// mesmo se compensarem em dias diferentes. Constante — não configurável.
const LOOKBACK_DAYS = 10;

// Tolerância de data entre débito e crédito do mesmo Pix/TED (decisão do usuário:
// cobre a maioria dos casos de compensação entre bancos diferentes).
const MATCH_WINDOW_DAYS = 2;
// Acima disso o pareamento exaustivo é caro demais para rodar síncrono no daemon.
const MAX_DUPLICATE_DEBITS = 4;
const MAX_DUPLICATE_CREDITS = 8;

// Substitui o texto bruto importado do banco (formatação inconsistente, redundante
// já que a UI de transferência já mostra as duas contas). O Actual copia esta nota
// para a ponta que ele cria, então as duas pontas saem consistentes de graça.
const TRANSFER_NOTE = 'Transferência entre contas';

// Pré-filtro SQL do payload — ver `hasUnlinkedSelfTransfers`. Frouxo de
// propósito: casa Pix entre contas próprias e as duas pontas de pagamento de
// fatura, inclusive o pagamento por boleto (`BOLETO` na corrente, `Bank Slip` no
// cartão); LIKE do SQLite ignora maiúsculas em ASCII.
const PAYLOAD_PREFILTERS = ['%Same person transfer%', '%pagamento de fatura%', '%PAGAMENTO_FATURA%',
  '%Credit card payment%', '%BOLETO%', '%Bank Slip%'];
const PAYLOAD_PREFILTER_SQL = `(${PAYLOAD_PREFILTERS.map(() => 't.raw_synced_data LIKE ?').join(' OR ')})`;
// O aprendizado do mapa de ISPB só olha Pix entre contas próprias.
const PIX_PREFILTER = '%Same person transfer%';

/**
 * @typedef {object} Candidate
 * @property {string} id
 * @property {string} accountId
 * @property {string} accountName
 * @property {number} amount
 * @property {string} date
 * @property {{ispb:string|null,accountNumber:string|null,branchNumber:string|null,
 *             document:string|null,name:string|null}} counterparty
 * @property {'pix'|'fatura'|'boleto'} [kind]  Pix entre contas próprias, pagamento de fatura ou
 *   débito em boleto (candidato provisório: só vira `fatura` com o crédito no cartão)
 * @property {boolean} [boletoCredit]  crédito no cartão no formato de boleto (`Transfer - Bank Slip`)
 * @property {boolean} [pending]  crédito ainda PENDING no banco (nunca confirmado: o definitivo
 *   chega como outro registro POSTED)
 * @property {boolean} [splitChild]  filho de divisão: o Actual preserva o crédito ao desfazer o
 *   vínculo, então ele nunca é trocado automaticamente
 * @property {string} [replacesPendingId]  perna provisória (PENDING importado ou perna gerada
 *   sem payload) a que o débito está vinculado e que passa ao crédito POSTED do par: a perna
 *   provisória é removida sem tocar o débito
 * @property {boolean} [generated]  perna criada pelo Actual, sem payload
 * @property {boolean} [linked]  já vinculado; só referência, nunca candidato
 * @property {string|null} [transferId]  id da outra perna, nos já vinculados
 * @property {string|null} [papel]  papel da conta em `contas[]` (`corrente`, `cartao`…)
 * @property {string|null} [connectionId]  conexão Pluggy da conta; só preenchida para `fatura`
 * @property {string|null} [pluggyCategory]
 * @property {string|null} [description]
 */

/**
 * Que tipo de candidato é esta transação, se é algum. O pagamento de fatura só
 * vale na conta certa: o débito na corrente, o crédito no cartão. O crédito do
 * cartão chega positivo no razão (a Pluggy o manda negativo e o importador
 * inverte); com outro sinal não há transferência nativa possível.
 * @param {unknown} raw @param {string|null|undefined} papel @param {number} amount
 * O débito em boleto é só `boleto`: sozinho não prova pagamento de fatura.
 * @returns {'pix'|'fatura'|'boleto'|null}
 */
function _candidateKind(raw, papel, amount) {
  if (isSelfTransferPayload(raw)) return 'pix';
  if (papel === 'corrente' && amount < 0 && isInvoicePaymentDebitPayload(raw)) return 'fatura';
  if (papel === 'corrente' && amount < 0 && isBoletoDebitPayload(raw)) return 'boleto';
  if (papel === 'cartao' && amount > 0 && isInvoicePaymentCreditPayload(raw)) return 'fatura';
  return null;
}

/**
 * Só lançamento sem categoria do usuário pode ser pendência ou candidato a
 * vínculo. É a única definição: o SQL de `hasUnlinkedSelfTransfers` traz a
 * coluna e decide aqui, em vez de repetir a regra em `WHERE`.
 * @param {string|null|undefined} category
 */
function _isPending(category) {
  return !category;
}

function _papelOf(accountId) {
  return config.actualBudget.contas.find(c => c.id === accountId)?.papel ?? null;
}

// ISPB que alguns bancos emitem como PREENCHIMENTO NULO, e que por azar é
// também o ISPB real do Banco do Brasil. Visto a partir de outro banco,
// `00000000` pode apontar o BB corretamente; emitido pelo PRÓPRIO BB, aponta
// bancos diferentes — lixo. É por isso que o mapa aprendido abaixo é chaveado por
// (conta que reporta, ISPB) e nunca por ISPB sozinho: a mesma string significa
// coisas diferentes conforme quem a escreveu.
const ISPB_FILLER = '00000000';

/**
 * Existe alguma autotransferência ainda não vinculada na janela? Uma query
 * SQL direta, para o tick decidir barato se vale acordar o caminho do SDK
 * (`_fetchCandidates` faz uma leitura por conta de AB_ACCOUNTS).
 *
 * Existe porque a fase era gateada por "o bank sync trouxe algo novo neste
 * tick", e isso deixava órfã PARA SEMPRE qualquer transação que entrasse no
 * orçamento por outro caminho — o app do Actual sincronizando sozinho, uma
 * importação manual, ou a transação já estar no banco quando `_runBankSync`
 * tirou o snapshot "antes". O cenário sintético cobre uma transferência cujas
 * duas pernas já estavam no banco e que nenhum tick marcou como nova.
 *
 * O pré-filtro em SQL é deliberadamente FROUXO — casa também
 * `'Same person transfer - CASH'`, que o veredito em JS recusa. A decisão de
 * verdade não pode viver em duas linguagens: replicar a regra exata em SQL
 * criaria duas definições de "é autotransferência", livres para divergir na
 * primeira vez que alguém mexer numa delas. O SQL só descarta barato o que nem
 * candidato é; quem julga é `isSelfTransferPayload`.
 * @returns {boolean}
 */
function hasUnlinkedSelfTransfers() {
  const { accounts } = config.actualBudget;
  if (accounts.length === 0) return false;

  const { withDb, SAFE_TXN } = require('./db.js');
  const fromInt = dates.abDateInt(dates.parseIso(dates.addDays(dates.isoDate(), -LOOKBACK_DAYS)));
  const ids = accounts.map(a => a.id);
  const placeholders = ids.map(() => '?').join(',');

  return withDb(db => {
    const rows = db.prepare(`
      SELECT t.acct AS acct, t.amount AS amount, t.date AS date,
             t.raw_synced_data AS raw, t.category AS category
      FROM   transactions t
      WHERE  ${SAFE_TXN} AND t.acct IN (${placeholders})
        AND  t.date >= ? AND t.amount != 0
        AND  t.raw_synced_data IS NOT NULL AND ${PAYLOAD_PREFILTER_SQL}
    `).all(...ids, fromInt, ...PAYLOAD_PREFILTERS);
    const pending = rows.filter(r => _isPending(r.category)).map(r => ({
      papel: _papelOf(r.acct), amount: r.amount, raw: r.raw,
      date: dates.isoDate(dates.parseAbDate(r.date)),
      kind: _candidateKind(r.raw, _papelOf(r.acct), r.amount),
    })).filter(c => c.kind !== null);
    return pending.some(c => c.kind !== 'boleto' || _hasPaymentCreditNear(c, pending));
  });
}

// Existe, entre os lançamentos dados, um crédito de pagamento no cartão com o
// valor e a data deste débito? Sem a conexão (o SQL não a tem), é só o filtro
// barato; quem decide de verdade é `_settleInvoiceCandidates`.
function _hasPaymentCreditNear(debit, rows) {
  return rows.some(c => c.papel === 'cartao' && c.kind === 'fatura'
    && c.amount === -debit.amount && _daysBetween(c.date, debit.date) <= MATCH_WINDOW_DAYS);
}

function _daysBetween(isoA, isoB) {
  const ms = Math.abs(dates.parseIso(isoA).getTime() - dates.parseIso(isoB).getTime());
  return Math.round(ms / 86400000);
}

// Transações em `contas[]`, nos últimos LOOKBACK_DAYS, ainda sem transfer_id
// e sem categoria do usuário,
// que a Pluggy classificou como movimento entre contas do mesmo titular.
// `linked` traz os pagamentos de fatura JÁ vinculados: não são candidatos, mas
// contam para reconhecer a duplicata de um pagamento já pareado.
//
// A contraparte (ISPB/agência/conta) é lida aqui, junto, e não numa segunda
// passada: o payload já está em mãos, e reabrir a transação depois para
// desempatar custaria outra leitura por conta.
async function _fetchCandidates(fromDate, toDate) {
  const { accounts } = config.actualBudget;
  const candidates = [];
  const linked = [];
  const cardLegs = new Map();

  for (const acct of accounts) {
    let txns;
    try {
      txns = await fetchTransactions(acct.id, fromDate, toDate);
    } catch (e) {
      // Consulta MCP: conta não lida deixa a lista indisponível, não menor.
      if (isReadOnlyDomain()) throw e;
      warn(`  ⚠️  autotransferência: leitura de ${acct.name} falhou: ${errMsg(e)}`);
      continue;
    }
    for (const t of txns) {
      if (t.is_parent || !t.amount) continue;
      if (!t.transfer_id && !_isPending(t.category)) continue;
      const papel = _papelOf(acct.id);
      const kind = _candidateKind(t.raw_synced_data, papel, t.amount);
      if (!kind) {
        if (t.transfer_id && papel === 'cartao' && t.amount > 0) cardLegs.set(t.id, { t, acct });
        continue;
      }
      const entry = {
        id: t.id, accountId: acct.id, accountName: acct.name,
        amount: t.amount, date: t.date, kind, papel, connectionId: null,
        boletoCredit: papel === 'cartao' && isBoletoCreditPayload(t.raw_synced_data),
        pending: normalizeTransactionPayload(t.raw_synced_data)?.status?.toUpperCase() === 'PENDING',
        splitChild: Boolean(t.is_child || t.parent_id),
        pluggyCategory: pluggyCategoryOf(t.raw_synced_data),
        description: descriptionOf(t.raw_synced_data) ?? t.notes ?? null,
        counterparty: counterpartyOf(t.raw_synced_data, t.amount),
      };
      if (t.transfer_id) {
        if (kind !== 'pix') linked.push({ ...entry, linked: true, transferId: t.transfer_id });
      } else {
        candidates.push(entry);
      }
    }
  }
  linked.push(..._legsOfLinkedBoletos(linked, cardLegs));
  return { candidates, linked };
}

// Quando o Actual CRIA a perna do cartão em vez de casar com o crédito importado,
// a perna não tem payload e o crédito original é apagado. O débito em boleto já
// vinculado e a perna que ele aponta bastam para reconhecer, nos ticks seguintes,
// o crédito definitivo do mesmo pagamento.
/** @returns {Candidate[]} */
function _legsOfLinkedBoletos(linked, cardLegs) {
  /** @type {Candidate[]} */
  const legs = [];
  for (const debit of linked) {
    const found = debit.papel === 'corrente' && debit.kind === 'boleto' ? cardLegs.get(debit.transferId) : null;
    if (!found) continue;
    const { t, acct } = found;
    legs.push({
      id: t.id, accountId: acct.id, accountName: acct.name, amount: t.amount, date: t.date,
      kind: 'fatura', papel: 'cartao', connectionId: null, boletoCredit: true, linked: true,
      generated: !t.raw_synced_data, splitChild: Boolean(t.is_child || t.parent_id), transferId: t.transfer_id,
      pluggyCategory: null, description: t.notes ?? null,
      counterparty: { ispb: null, accountNumber: null, branchNumber: null, document: null, name: null },
    });
  }
  return legs;
}

/**
 * Mapa (conta que reporta, ISPB) → conta de destino, APRENDIDO dos pares que já
 * estão vinculados no orçamento. Nunca configurado à mão: uma lista digitada
 * envelheceria em silêncio, a mesma lição que fez `actual/accounts.js` casar
 * por ID vivo em vez de por rótulo.
 *
 * Devolve DOIS fatos da mesma varredura, e a diferença entre eles é o que
 * separa roteamento de perímetro:
 *
 * - `routing` só carrega entradas UNÍVOCAS. Um ISPB que, saindo da mesma conta,
 *   já apontou dois destinos diferentes não desempata nada — é o caso do
 *   `00000000` emitido pelo BB. Serve a "para qual conta vai?".
 * - `seen` é todo ISPB já observado como contraparte de um par vinculado,
 *   ambíguo ou não. Serve a "esta instituição é do orçamento?", que não depende
 *   de univocidade nem de quem reportou — o ISPB identifica a instituição
 *   globalmente. Sem essa distinção, um ISPB do orçamento mas ambíguo no
 *   roteamento (podado de `routing`) seria anunciado como fuga de dinheiro.
 *
 * @returns {{routing: Map<string,string>, seen: Set<string>}}
 *   `routing`: chave `${accountId}|${ispb}` → accountId destino. `seen`: ISPBs.
 */
function _learnIspbMap() {
  const { accounts } = config.actualBudget;
  const { withDb } = require('./db.js');
  const ids = accounts.map(a => a.id);
  const empty = { routing: new Map(), seen: new Set() };
  if (ids.length === 0) return empty;
  const placeholders = ids.map(() => '?').join(',');

  /** @type {Map<string, Map<string, number>>} */
  const dists = new Map();
  /** @type {Set<string>} */
  const seen = new Set();
  try {
    withDb(db => {
      const rows = db.prepare(`
        SELECT t.acct AS acct, t.amount AS amount, t.raw_synced_data AS raw,
               o.acct AS destino
        FROM   transactions t
        JOIN   transactions o ON o.id = t.transferred_id AND o.tombstone = 0
        WHERE  t.tombstone = 0 AND t.acct IN (${placeholders})
          AND  t.transferred_id IS NOT NULL AND t.transferred_id != ''
          AND  t.raw_synced_data IS NOT NULL AND t.raw_synced_data LIKE ?
      `).all(...ids, PIX_PREFILTER);

      for (const r of rows) {
        if (!isSelfTransferPayload(r.raw)) continue;
        const { ispb } = counterpartyOf(r.raw, r.amount);
        if (!ispb) continue;
        seen.add(ispb);
        const key = `${r.acct}|${ispb}`;
        if (!dists.has(key)) dists.set(key, new Map());
        const dist = /** @type {Map<string, number>} */ (dists.get(key));
        dist.set(r.destino, (dist.get(r.destino) || 0) + 1);
      }
    });
  } catch (e) {
    // Banco ilegível não pode custar o vínculo: sem mapa, o desempate
    // simplesmente não acontece e o par ambíguo é pulado como antes.
    warn(`  ⚠️  autotransferência: mapa de ISPB indisponível (${errMsg(e)})`);
    return empty;
  }

  /** @type {Map<string,string>} */
  const routing = new Map();
  for (const [key, dist] of dists) {
    if (dist.size === 1) routing.set(key, [...dist.keys()][0]);
  }
  return { routing, seen };
}

/**
 * Desempata candidatos ambíguos pelo ISPB da contraparte do débito. Devolve o
 * único candidato compatível, ou `null` quando o ISPB não resolve — e `null`
 * significa pular, nunca chutar o primeiro.
 *
 * @param {Candidate} debit
 * @param {Candidate[]} matches
 * @param {Map<string,string>} routing  mapa (conta, ISPB) → destino, só unívocos
 * @returns {Candidate|null}
 */
function _resolveAmbiguity(debit, matches, routing) {
  const ispb = debit.counterparty?.ispb;
  if (!ispb || ispb === ISPB_FILLER) return null;
  const destino = routing.get(`${debit.accountId}|${ispb}`);
  if (!destino) return null;
  const compativeis = matches.filter(m => m.accountId === destino);
  return compativeis.length === 1 ? compativeis[0] : null;
}

/**
 * Pareia débito (amount<0) com crédito (amount===-débito) em conta diferente,
 * dentro de MATCH_WINDOW_DAYS. Ordem determinística: débitos processados por
 * data. Sem estado persistido — o próximo tick rescaneia.
 *
 * Dois desfechos que não são par, e que o chamador precisa distinguir:
 *
 * - AMBÍGUO (>1 candidato): tenta o ISPB da contraparte. Se ele não resolver,
 *   pula. Chutar o primeiro poria dinheiro na conta errada em silêncio, que é
 *   pior que não vincular.
 * - FORA DO PERÍMETRO (0 candidatos, e a contraparte tem ISPB que não é conta
 *   deste orçamento): a Pluggy confirma que é transferência entre contas do
 *   titular, e o outro lado não existe aqui — dinheiro que saiu do orçamento
 *   (Wise, conta não cadastrada). É o caso da maioria das órfãs, e antes se
 *   misturava com "ainda não importou" num `skipped` que ninguém lia.
 *
 * O aprendizado do ISPB chega como THUNK, não como valor: custa uma query SQL,
 * e o caso comum — todo débito com exatamente um candidato — não precisa dele.
 * Só o ramo ambíguo e o de zero candidatos forçam a leitura. O thunk devolve
 * `{routing, seen}`: `routing` desempata (unívoco, por conta+ISPB), `seen` diz
 * se o ISPB pertence ao orçamento (qualquer par vinculado, ambíguo ou não).
 *
 * @param {Candidate[]} candidates
 * @param {() => {routing: Map<string,string>, seen: Set<string>}} [getIspbInfo]
 */
function _pairCandidates(candidates, getIspbInfo = () => ({ routing: new Map(), seen: new Set() })) {
  const pix = candidates.filter(c => c.kind !== 'fatura');
  const debits  = pix.filter(c => c.amount < 0).sort((a, b) => a.date < b.date ? -1 : 1);
  const credits = pix.filter(c => c.amount > 0);
  const usedCredits = new Set();
  const pairs = [];
  const skipped = [];
  const outOfPerimeter = [];

  for (const debit of debits) {
    const matches = credits.filter(credit =>
      !usedCredits.has(credit.id) &&
      credit.accountId !== debit.accountId &&
      credit.amount === -debit.amount &&
      _daysBetween(debit.date, credit.date) <= MATCH_WINDOW_DAYS
    );
    if (matches.length === 1) {
      usedCredits.add(matches[0].id);
      pairs.push({ debit, credit: matches[0] });
    } else if (matches.length === 0) {
      const { ispb, name } = debit.counterparty || {};
      const util = ispb && ispb !== ISPB_FILLER;
      // "Fora do perímetro" exige ISPB que NÃO seja de nenhuma conta deste
      // orçamento. Sem ISPB não dá para afirmar nada — pode ser só a
      // contraparte que ainda não importou —, e aí continua sendo `skipped`.
      //
      // A pergunta aqui ("esta instituição é do orçamento?") é DIFERENTE da do
      // roteamento ("para qual conta vai?"): o ISPB identifica a instituição
      // globalmente, então basta que ele já tenha aparecido como contraparte de
      // QUALQUER par vinculado — não importa quem reportou nem se o roteamento
      // dele é ambíguo. Por isso consulta `seen` (todo ISPB observado) e não
      // `routing` (só os unívocos): um Pix da CEF para o Santander cujo ISPB só
      // o BB já tinha reportado, ou um ISPB do orçamento que aponta dois
      // destinos, não pode ser anunciado como dinheiro que saiu daqui.
      const conhecido = util && getIspbInfo().seen.has(ispb);
      if (util && !conhecido) {
        outOfPerimeter.push({
          id: debit.id, account: debit.accountName, date: debit.date,
          amount: -debit.amount, ispb, counterpartyName: name || null,
        });
      } else {
        skipped.push({ id: debit.id, reason: 'sem par encontrado na janela' });
      }
    } else {
      const desempatado = _resolveAmbiguity(debit, matches, getIspbInfo().routing);
      if (desempatado) {
        usedCredits.add(desempatado.id);
        pairs.push({ debit, credit: desempatado });
      } else {
        skipped.push({ id: debit.id, reason: `${matches.length} candidatos ambíguos, nenhum vinculado` });
      }
    }
  }
  return { pairs, skipped, outOfPerimeter };
}

function _invoiceMatches(debit, credits, used) {
  return credits.filter(credit =>
    !used.has(credit.id) &&
    credit.connectionId === debit.connectionId &&
    credit.amount === -debit.amount &&
    _daysBetween(debit.date, credit.date) <= MATCH_WINDOW_DAYS
  );
}

/**
 * Pareia o débito de pagamento de fatura na conta corrente com o crédito
 * "Pagamento recebido" no cartão: mesma conexão Pluggy, mesmo valor em
 * centavos, até MATCH_WINDOW_DAYS de diferença. Nenhum ID liga os dois lados.
 *
 * Mais de um candidato nos dois sentidos (dois créditos para um débito, ou dois
 * débitos de mesmo valor para um crédito) é ambíguo e não vincula: escolher
 * errado põe o pagamento na fatura errada em silêncio. Débito sem crédito fica
 * pendente — o crédito costuma chegar horas depois, e criar a contrapartida
 * agora geraria duplicata.
 *
 * @param {Candidate[]} candidates
 */
function _pairInvoicePayments(candidates) {
  const invoices = candidates.filter(c => c.kind === 'fatura');
  const debits = invoices.filter(c => c.papel === 'corrente').sort((a, b) => a.date < b.date ? -1 : 1);
  const credits = invoices.filter(c => c.papel === 'cartao');
  const used = new Set();
  const pairs = [];
  const skipped = [];

  for (const debit of debits) {
    const verdict = _invoiceVerdict(debit, debits, credits, used);
    if (verdict.credit) {
      used.add(verdict.credit.id);
      pairs.push({ debit, credit: verdict.credit });
      continue;
    }
    if (verdict.code === 'ambiguo') {
      warn(`  ⚠️  pagamento de fatura ${debit.id}: mais de um candidato de mesmo valor na janela, nenhum vinculado`);
    }
    skipped.push({ id: debit.id, code: verdict.code, reason: verdict.reason });
  }
  return { pairs, skipped };
}

// Débito → crédito único, ou o motivo de não haver. Ambiguidade vale nos dois
// sentidos: outro débito igual na janela do mesmo crédito também a causa.
function _invoiceVerdict(debit, debits, credits, used) {
  if (!debit.connectionId) {
    return { code: 'conexao', reason: 'conexão Pluggy da conta não identificada' };
  }
  const matches = _invoiceMatches(debit, credits, used);
  if (matches.length === 0) return { code: 'sem-par', reason: 'sem par encontrado na janela' };
  const ambiguous = { code: 'ambiguo', reason: 'candidatos ambíguos para o pagamento de fatura, nenhum vinculado' };
  if (matches.length > 1) return ambiguous;
  const [credit] = matches;
  const rivals = debits.filter(other => other.id !== debit.id
    && other.connectionId === debit.connectionId && other.amount === debit.amount
    && _daysBetween(other.date, credit.date) <= MATCH_WINDOW_DAYS);
  return rivals.length > 0 ? ambiguous : { credit };
}

/**
 * Preenche `connectionId` dos candidatos de fatura. O resolvedor devolve a
 * conexão (item Pluggy) da conta, ou `null` quando não consegue — e sem
 * conexão o pagamento não é pareado.
 * @param {Candidate[]} candidates
 * @param {(accountId: string) => Promise<string|null>} resolveConnection
 */
async function _attachConnections(candidates, resolveConnection) {
  const byAccount = new Map();
  for (const candidate of candidates) {
    if (candidate.kind !== 'fatura' && candidate.kind !== 'boleto') continue;
    if (!byAccount.has(candidate.accountId)) {
      let connectionId = null;
      try { connectionId = await resolveConnection(candidate.accountId); }
      catch (e) { warn(`  ⚠️  conexão de ${candidate.accountName} indisponível: ${errMsg(e)}`); }
      byAccount.set(candidate.accountId, connectionId);
    }
    candidate.connectionId = byAccount.get(candidate.accountId) ?? null;
  }
}

function _sameConnectionAndAmount(debit, credit) {
  return !!debit.connectionId && credit.connectionId === debit.connectionId
    && credit.amount === -debit.amount;
}

/**
 * Créditos sobressalentes do mesmo pagamento: o banco manda 1 a 3 créditos
 * (PENDING que nunca é confirmado, POSTED definitivo) para um único débito.
 * Débitos da corrente (mesma conexão e valor) e créditos do cartão a até
 * MATCH_WINDOW_DAYS formam grupos ligados pela janela. Em cada grupo, o pareamento
 * máximo escolhe os créditos mantidos (preferindo o já vinculado, depois o POSTED ao
 * PENDING, depois o mais próximo), depois de fixar os pares que já estão vinculados. Só há sobressalente
 * quando TODOS os débitos ainda sem vínculo do grupo ficaram com crédito e o grupo tem crédito no formato de boleto (o formato do Mercado Pago
 * segue com a regra de ambíguo). Crédito fora da janela de qualquer débito nunca
 * é tocado, e nunca devolve lançamento já vinculado.
 * @param {Candidate[]} credits @param {Candidate[]} debits
 * @returns {Candidate[]}
 */
function _surplusCredits(credits, debits) {
  const byAccount = new Map();
  for (const credit of credits) {
    if (!credit.connectionId) continue;
    byAccount.set(credit.accountId, [...(byAccount.get(credit.accountId) ?? []), credit]);
  }
  const surplus = [];
  for (const accountCredits of byAccount.values()) {
    surplus.push(..._surplusOfAccount(accountCredits, debits));
  }
  return surplus;
}

function _surplusOfAccount(credits, debits) {
  const relevant = debits.filter(d => credits.some(c => _sameConnectionAndAmount(d, c)))
    .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  const surplus = [];
  for (const component of _windowComponents(relevant, credits)) {
    if (!component.credits.some(c => c.boletoCredit)) continue;
    const { open, pinned } = _pinLinkedPairs(component);
    if (open.debits.length > MAX_DUPLICATE_DEBITS) continue;
    if (open.credits.length > MAX_DUPLICATE_CREDITS) continue;
    const kept = _maximumMatching(open.debits, open.credits);
    if (kept.size < open.debits.length) continue;
    for (const c of open.credits) {
      if (!kept.has(c.id) && !pinned.has(c.id) && !c.linked) surplus.push(c);
    }
  }
  return surplus;
}

// Pares já vinculados ficam fora do casamento: o débito vinculado não disputa
// outro crédito, e o crédito que ele aponta não é oferecido a outro débito. Só
// fixa o par cujo crédito está no grupo; débito vinculado sem a perna visível
// continua no casamento.
function _pinLinkedPairs(component) {
  const pinned = new Set();
  const pinnedDebits = new Set();
  for (const debit of component.debits) {
    if (!debit.linked || !component.credits.some(c => c.id === debit.transferId)) continue;
    pinned.add(debit.transferId);
    pinnedDebits.add(debit.id);
  }
  return {
    pinned,
    open: {
      debits: component.debits.filter(d => !pinnedDebits.has(d.id)),
      credits: component.credits.filter(c => !pinned.has(c.id)),
    },
  };
}

function _inWindow(debit, credit) {
  return _sameConnectionAndAmount(debit, credit) && _daysBetween(credit.date, debit.date) <= MATCH_WINDOW_DAYS;
}

// Grupos de débitos e créditos ligados entre si pela janela (transitivamente).
function _windowComponents(debits, credits) {
  const pending = [...debits];
  const components = [];
  while (pending.length > 0) {
    const group = { debits: [/** @type {Candidate} */ (pending.shift())], credits: [] };
    for (let i = 0; i < group.debits.length; i++) {
      const debit = group.debits[i];
      for (const credit of credits) {
        if (!_inWindow(debit, credit) || group.credits.includes(credit)) continue;
        group.credits.push(credit);
        for (let j = pending.length - 1; j >= 0; j--) {
          if (!_inWindow(pending[j], credit)) continue;
          group.debits.push(pending[j]);
          pending.splice(j, 1);
        }
      }
    }
    components.push(group);
  }
  return components;
}

/**
 * Ids dos créditos mantidos no melhor pareamento. Maximiza os débitos atendidos;
 * entre os máximos prefere mais créditos já vinculados, depois mais créditos POSTED
 * (o PENDING nunca é confirmado), depois menor distância total, depois os mais antigos. Os grupos são minúsculos (1 a 3 débitos), então
 * a busca exaustiva basta.
 * @param {Candidate[]} debits @param {Candidate[]} credits
 * @returns {Set<string>}
 */
function _maximumMatching(debits, credits) {
  let best = { size: -1, linked: 0, posted: 0, distance: 0, tie: '', ids: new Set() };
  const chosen = [];
  const search = (index, distance) => {
    if (index === debits.length) {
      const candidate = {
        size: chosen.length,
        linked: chosen.filter(c => c.linked).length,
        posted: chosen.filter(c => !c.pending).length,
        distance,
        tie: chosen.map(c => `${c.date}|${c.id}`).sort().join(','),
        ids: new Set(chosen.map(c => c.id)),
      };
      if (_betterMatching(candidate, best)) best = candidate;
      return;
    }
    search(index + 1, distance);
    for (const credit of credits) {
      if (chosen.includes(credit) || !_inWindow(debits[index], credit)) continue;
      chosen.push(credit);
      search(index + 1, distance + _daysBetween(credit.date, debits[index].date));
      chosen.pop();
    }
  };
  search(0, 0);
  return best.ids;
}

function _betterMatching(a, b) {
  const byScore = a.size - b.size || a.linked - b.linked || a.posted - b.posted
    || b.distance - a.distance;
  if (byScore !== 0) return byScore > 0;
  return a.tie < b.tie;
}

/**
 * Decide, já com a conexão de cada conta, o que é candidato a pagamento de
 * fatura: o débito em boleto só entra com um crédito de pagamento no cartão da
 * mesma conexão (mesmo valor, até MATCH_WINDOW_DAYS); e os créditos
 * sobressalentes do mesmo pagamento saem da lista, devolvidos em `duplicates`.
 * A perna provisória de uma troca inequívoca não é duplicada: ela é removida na troca
 * (ver `_applyDirect`), então não é listada.
 * @param {Candidate[]} candidates @param {Candidate[]} linkedAll já vinculados
 * @returns {{candidates: Candidate[], duplicates: Candidate[], linked: Candidate[]}}
 */
function _settleInvoiceCandidates(candidates, linkedAll) {
  const swaps = _planSwaps(candidates, linkedAll);
  const replaced = new Set(swaps.flatMap(({ debit, from }) => [debit.id, from.id]));
  const linked = linkedAll.filter(c => !replaced.has(c.id));
  const credits = [...candidates, ...linked].filter(c => c.papel === 'cartao' && c.kind === 'fatura');
  const kept = [];
  for (const c of candidates) {
    if (c.kind !== 'boleto') { kept.push(c); continue; }
    if (credits.some(credit => _sameConnectionAndAmount(c, credit)
      && _daysBetween(c.date, credit.date) <= MATCH_WINDOW_DAYS)) {
      kept.push(/** @type {Candidate} */ ({ ...c, kind: 'fatura' }));
    }
  }
  for (const { debit, from } of swaps) {
    kept.push(/** @type {Candidate} */ ({
      ...debit, kind: 'fatura', linked: false, transferId: null, replacesPendingId: from.id,
    }));
  }
  const debits = [...kept, ...linked].filter(c => c.papel === 'corrente' && c.kind !== 'pix');
  const duplicateIds = new Set(_surplusCredits(credits, debits).map(c => c.id));
  return {
    candidates: kept.filter(c => !duplicateIds.has(c.id)),
    duplicates: candidates.filter(c => duplicateIds.has(c.id)),
    linked,
  };
}

/**
 * Débitos em boleto vinculados a uma perna provisória (crédito PENDING de boleto ou perna
 * gerada pelo Actual, sem payload) que já têm o crédito POSTED definitivo do mesmo
 * pagamento à espera, sem vínculo. Nessa troca o débito passa a apontar para o POSTED e a
 * perna provisória é removida. A troca só vale quando é inequívoca: um único POSTED, do mesmo
 * cartão da perna, na janela do débito e um único débito (vinculado ou não) na janela desse
 * POSTED. Vínculo a crédito que não é provisório, ou que é filho de divisão, nunca entra.
 * @param {Candidate[]} candidates @param {Candidate[]} linked
 * @returns {Array<{debit: Candidate, from: Candidate, to: Candidate}>}
 */
function _planSwaps(candidates, linked) {
  const debits = [...candidates, ...linked].filter(c => c.papel === 'corrente' && c.kind !== 'pix');
  const posted = candidates.filter(c => c.papel === 'cartao' && c.kind === 'fatura' && !c.pending);
  const swaps = [];
  for (const debit of linked) {
    if (debit.papel !== 'corrente' || debit.kind !== 'boleto') continue;
    const from = linked.find(c => c.id === debit.transferId && c.papel === 'cartao'
      && c.boletoCredit && (c.pending || c.generated) && !c.splitChild);
    if (!from) continue;
    const options = posted.filter(credit => credit.accountId === from.accountId && _inWindow(debit, credit));
    if (options.length !== 1) continue;
    const [to] = options;
    if (debits.filter(other => _inWindow(other, to)).length === 1) swaps.push({ debit, from, to });
  }
  return swaps;
}

/**
 * Candidatos prontos para o pareamento, com conexão e boletos já filtrados.
 * Sem janela, mantém o comportamento do tick (últimos LOOKBACK_DAYS). Com
 * `de`/`ate`, lê o período pedido e amplia a busca em MATCH_WINDOW_DAYS dos dois
 * lados, para que um par na borda ainda possa ser reconhecido.
 * @param {(accountId: string) => Promise<string|null>} resolveConnection
 * @param {{de?: string, ate?: string}} [janela]
 */
async function _loadCandidates(resolveConnection, { de, ate } = {}) {
  const toDate = ate ?? dates.isoDate();
  const fromDate = de ?? dates.addDays(toDate, -LOOKBACK_DAYS);
  const buscarDe = de ? dates.addDays(de, -MATCH_WINDOW_DAYS) : fromDate;
  const buscarAte = ate ? dates.addDays(ate, MATCH_WINDOW_DAYS) : toDate;
  const { candidates, linked } = await _fetchCandidates(buscarDe, buscarAte);
  await _attachConnections([...candidates, ...linked], resolveConnection);
  return _settleInvoiceCandidates(candidates, linked);
}

const connectionCache = new Map();

/**
 * Conexão Pluggy de uma conta do orçamento, pelo UUID Pluggy da conta e o
 * catálogo vivo de itens (ver `resolveCatalogItemForAccount`). Memoizada: a
 * conexão de uma conta não muda entre ticks.
 * @param {string} accountId
 * @returns {Promise<string|null>}
 */
async function _resolveConnectionFromPluggy(accountId) {
  if (connectionCache.has(accountId)) return connectionCache.get(accountId);
  const { listPluggyAccounts } = require('./balance-check.js');
  const pluggyId = listPluggyAccounts().find(link => link.id === accountId)?.pluggyId;
  // Consulta MCP só usa a conexão já conhecida: não chama a API da Pluggy.
  if (!pluggyId || isReadOnlyDomain()) return null;
  const { resolvePluggyItems } = require('../pluggy/items.js');
  const { resolveCatalogItemForAccount } = require('../pluggy/balances.js');
  const { itensDistintos } = require('../pluggy/conexoes.js');
  const { loadState } = require('../lib/utils.js');
  const items = itensDistintos(resolvePluggyItems(), loadState().pluggyConexoes);
  const match = await resolveCatalogItemForAccount(pluggyId, items);
  if (match) connectionCache.set(accountId, match.itemId);
  return match?.itemId ?? null;
}

/** Pareia Pix entre contas próprias e pagamentos de fatura numa só passada. */
function _pairAll(candidates, getIspbInfo) {
  const pix = _pairCandidates(candidates, getIspbInfo);
  const invoices = _pairInvoicePayments(candidates);
  return {
    pairs: [...pix.pairs, ...invoices.pairs],
    skipped: [...pix.skipped, ...invoices.skipped],
    outOfPerimeter: pix.outOfPerimeter,
  };
}

// Depois do updateTransaction, o Actual pode ter CRIADO uma ponta nova na conta
// destino ou CASADO com uma transação já existente lá (setando transferred_id
// nos dois lados) — comportamento interno, não documentado, fora do nosso
// controle. Relê o lançamento (débito ou crédito) para descobrir qual dos dois aconteceu.
async function _fetchTransferredId(ab, leg) {
  const rows = await ab.getTransactions(leg.accountId, leg.date, leg.date);
  return rows.find(t => t.id === leg.id)?.transfer_id ?? null;
}

// O `await updateTransaction` do SDK resolve ANTES de a mutação chegar ao
// orçamento. Medido em reprodução: resolve em ~20ms e o
// `transfer_id` só aparece ~230ms depois. A releitura única lia nesse intervalo,
// via vazio, mantinha a duplicata importada e alertava erro — e o vínculo se
// completava sozinho segundos depois (daí o alerta intermitente).
//
// Esperar a CONDIÇÃO, e não um sleep fixo, confirma no mesmo tick e devolve
// rápido no caso comum (a primeira leitura já basta). Só quando a condição nunca
// chega é que o par fica para o próximo tick, como antes.
const CONFIRM_ATTEMPTS = 10;
const CONFIRM_DELAY_MS = 150;

// Repete a leitura até a condição aparecer (ver o porquê acima) e devolve o valor truthy dela.
async function _confirmed(read) {
  for (let attempt = 1; attempt <= CONFIRM_ATTEMPTS; attempt++) {
    suppressConsole(getVerbose());
    let value;
    try { value = await read(); }
    finally { restoreConsole(); }
    if (value) return value;
    if (attempt < CONFIRM_ATTEMPTS) await new Promise(r => setTimeout(r, CONFIRM_DELAY_MS));
  }
  return null;
}

function _confirmTransferredId(ab, debit) {
  return _confirmed(() => _fetchTransferredId(ab, debit));
}

// Os dois lados apontam um para o outro? Só então o vínculo direto está feito.
function _confirmCrossLink(ab, debit, credit) {
  return _confirmed(async () => (await _fetchTransferredId(ab, debit)) === credit.id
    && (await _fetchTransferredId(ab, credit)) === debit.id);
}

/**
 * Liga dois lançamentos JÁ existentes como transferência, os dois lados no mesmo lote e sem
 * `runTransfers`: o Actual não cria perna nova, e o crédito importado e seu `raw_synced_data`
 * ficam como estão. É o "Make transfer" da interface do Actual.
 * @param {Candidate} debit @param {Candidate} credit
 * @param {{debitPayee: string, creditPayee: string}} payees  favorecidos de transferência do
 *   cartão (para o débito) e da corrente (para o crédito)
 */
async function _linkExisting(debit, credit, { debitPayee, creditPayee }) {
  suppressConsole(getVerbose());
  try {
    await batchUpdateTransactions({ updated: [
      { id: debit.id, payee: debitPayee, transfer_id: credit.id, category: null },
      { id: credit.id, payee: creditPayee, transfer_id: debit.id, category: null },
    ] });
  } finally { restoreConsole(); }
}

/**
 * Remove uma perna provisória sem disparar `removeTransfer` no lançamento do outro lado.
 * @param {string} id
 */
async function _removeProvisional(id) {
  suppressConsole(getVerbose());
  try { await batchUpdateTransactions({ deleted: [{ id }] }); }
  finally { restoreConsole(); }
}

// O débito ainda aponta para a perna provisória planejada? Relê antes de mexer.
async function _debitStillLinkedTo(ab, debit, provisionalId, result) {
  try {
    if ((await _fetchTransferredId(ab, debit)) === provisionalId) return true;
    result.skipped.push({
      id: debit.id,
      reason: `troca de vínculo cancelada: o débito não está mais vinculado ao PENDING ${provisionalId}`,
    });
  } catch (e) {
    result.skipped.push({ id: debit.id, reason: `erro ao reler o vínculo do débito: ${errMsg(e)}` });
  }
  return false;
}

// PENDING de boleto restantes do mesmo pagamento (mesmo cartão, valor e janela, sem vínculo),
// removidos só no caso inequívoco: um único débito na janela do POSTED e um único POSTED na
// janela do débito. Qualquer ambiguidade deixa os PENDING só listados em `duplicates`.
function _leftoverPending({ debit, credit }, { everyone, duplicates }) {
  const debitsNear = everyone.filter(c => c.papel === 'corrente' && c.kind !== 'pix' && _inWindow(c, credit));
  const postedNear = everyone.filter(c => c.papel === 'cartao' && c.kind === 'fatura' && !c.pending
    && c.accountId === credit.accountId && _inWindow(debit, c));
  if (debitsNear.length !== 1 || postedNear.length !== 1) return [];
  return duplicates.filter(d => d.pending && d.boletoCredit && !d.splitChild && !d.linked
    && d.accountId === credit.accountId && _inWindow(debit, d));
}

/** @returns {Promise<string|null>} id do crédito do vínculo, ou `null` se nada foi vinculado */
async function _applyDirect(ab, pair, payeeIds, result) {
  const { debit, credit } = pair;
  const debitPayee = payeeIds.get(credit.accountId);
  const creditPayee = payeeIds.get(debit.accountId);
  if (!debitPayee || !creditPayee) {
    const missing = debitPayee ? debit.accountName : credit.accountName;
    result.skipped.push({ id: debit.id, reason: `payee de transferência ausente para ${missing}` });
    return null;
  }
  const provisionalId = debit.replacesPendingId;
  if (provisionalId && !(await _debitStillLinkedTo(ab, debit, provisionalId, result))) return null;

  try { await _linkExisting(debit, credit, { debitPayee, creditPayee }); }
  catch (e) {
    result.skipped.push({ id: debit.id, reason: `erro ao vincular: ${errMsg(e)}` });
    return null;
  }
  let confirmed;
  try { confirmed = await _confirmCrossLink(ab, debit, credit); }
  catch (e) {
    result.errors.push({ debitId: debit.id, creditId: credit.id,
      msg: `vínculo gravado mas não confirmado (releitura falhou) — nada foi apagado: ${errMsg(e)}` });
    return null;
  }
  if (!confirmed) {
    result.errors.push({ debitId: debit.id, creditId: credit.id,
      msg: `vínculo gravado mas não confirmado (transfer_id cruzado ausente após ${CONFIRM_ATTEMPTS} leituras) `
        + `— nada foi apagado${provisionalId ? ` (perna provisória ${provisionalId} mantida)` : ''}` });
    return null;
  }
  result.linked.push({
    debitId: debit.id, creditId: credit.id,
    account: debit.accountName, transferAccount: credit.accountName,
    amount: -debit.amount, date: debit.date,
  });
  return credit.id;
}

// Remove, sem tocar o outro lado, as pernas provisórias dadas (a da troca e os PENDING restantes).
async function _removeProvisionals(pair, ids, result) {
  const removed = new Set();
  for (const id of ids) {
    try { await _removeProvisional(id); }
    catch (e) {
      result.errors.push({ debitId: pair.debit.id, creditId: pair.credit.id,
        msg: `vínculo feito com o POSTED mas a perna provisória (${id}) não foi removida: ${errMsg(e)}` });
      continue;
    }
    result.replaced.push({ pendingId: id, postedId: pair.credit.id, debitId: pair.debit.id });
    removed.add(id);
  }
  return removed;
}

// Executa a sequência update→delete de um par confirmado. Update primeiro:
// se o delete falhar depois, sobra um crédito duplicado *visível* (corrigível),
// nunca dado perdido — nunca inverter esta ordem.
//
// O delete só é seguro quando o Actual criou uma ponta NOVA (transferred_id
// aponta para algo diferente de credit.id). Quando ele casa com o próprio
// credit.id — a duplicata que a gente ia apagar virou a ponta do par —, apagar
// destruiria o vínculo que acabou de se formar (regressão já observada: o crédito
// ficou apagado e o débito órfão). Se a releitura não confirma vínculo nenhum, também não apaga — próximo tick
// rescaneia, mesma filosofia do "sem par encontrado" já existente.
async function _applyPair(ab, pair, transferPayeeByAccount, result) {
  const { debit, credit } = pair;
  const transferPayeeId = transferPayeeByAccount.get(credit.accountId);
  if (!transferPayeeId) {
    result.skipped.push({ id: debit.id, reason: `payee de transferência ausente para ${credit.accountName}` });
    return;
  }

  try {
    suppressConsole(getVerbose());
    try { await ab.updateTransaction(debit.id, { payee: transferPayeeId, notes: TRANSFER_NOTE }); }
    finally { restoreConsole(); }
  } catch (e) {
    result.skipped.push({ id: debit.id, reason: `erro ao vincular: ${errMsg(e)}` });
    return;
  }

  result.linked.push({
    debitId: debit.id, creditId: credit.id,
    account: debit.accountName, transferAccount: credit.accountName,
    amount: -debit.amount, date: debit.date,
  });

  let transferredId;
  try {
    transferredId = await _confirmTransferredId(ab, debit);
  } catch (e) {
    result.errors.push({
      debitId: debit.id, creditId: credit.id,
      msg: `vínculo criado mas não confirmado (releitura falhou) — duplicata (${credit.id}) mantida por segurança: ${errMsg(e)}`,
    });
    return;
  }

  if (!transferredId) {
    result.errors.push({
      debitId: debit.id, creditId: credit.id,
      msg: `vínculo criado mas não confirmado (transferred_id vazio após ${CONFIRM_ATTEMPTS} leituras) — duplicata (${credit.id}) mantida por segurança`,
    });
    return;
  }

  if (transferredId === credit.id) {
    // O Actual já casou com a própria duplicata — ela é agora a ponta do par.
    // Nada a apagar.
    return transferredId;
  }

  // O Actual casou com outro crédito já existente (um sobressalente listado), não criou
  // ponta nova: apagar o crédito do par perderia o lançamento que deveria ficar.
  if (result.duplicates.some(d => d.id === transferredId)) return transferredId;

  try {
    suppressConsole(getVerbose());
    try { await ab.deleteTransaction(credit.id); }
    finally { restoreConsole(); }
  } catch (e) {
    result.errors.push({
      debitId: debit.id, creditId: credit.id,
      msg: `transferência criada mas duplicata original (${credit.id}) não removida: ${errMsg(e)}`,
    });
  }
  return transferredId;
}

// Pagamento de fatura com crédito POSTED importado liga direto ao POSTED; só PENDING (ou Pix)
// segue o vínculo por favorecido.
function _isDirect({ debit, credit }) {
  return debit.kind === 'fatura' && !credit.pending;
}

// Pernas provisórias que o vínculo direto remove: a da troca e os PENDING restantes inequívocos.
function _provisionalIds(pair, context) {
  if (!_isDirect(pair)) return [];
  const own = pair.debit.replacesPendingId ? [pair.debit.replacesPendingId] : [];
  return [...own, ..._leftoverPending(pair, context).map(c => c.id)];
}

async function _applyAny(ab, pair, payeeIds, context, result) {
  if (!_isDirect(pair)) return _applyPair(ab, pair, payeeIds, result);
  const linkedId = await _applyDirect(ab, pair, payeeIds, result);
  if (!linkedId) return null;
  const removed = await _removeProvisionals(pair, _provisionalIds(pair, context), result);
  result.duplicates = result.duplicates.filter(d => !removed.has(d.id));
  return linkedId;
}

// Detecta e vincula autotransferências novas (Pix/TED entre contas de
// `contas[]`, classificadas pela Pluggy como movimento do mesmo titular) como
// transferência nativa do Actual. dry-run não escreve, só reporta o que seria
// vinculado.
//
// `resolveConnection` existe para teste: devolve a conexão Pluggy de uma conta.
//
// Créditos sobressalentes do mesmo pagamento de fatura vão em `duplicates`, só
// como informação. As únicas exclusões são inequívocas e registradas em `replaced`
// ({pendingId, postedId, debitId}): a perna provisória trocada pelo POSTED (PENDING de boleto
// ou perna gerada) e os PENDING restantes do mesmo pagamento já vinculado ao POSTED.
//
// @param {{dryRun: boolean,
//   resolveConnection?: (accountId: string) => Promise<string|null>}} opts
// @returns {Promise<{linked: Array, skipped: Array, outOfPerimeter: Array, duplicates: Array,
//   replaced: Array, errors: Array, dryRun: boolean}>}
async function linkSelfTransfers({ dryRun, resolveConnection = _resolveConnectionFromPluggy }) {
  const result = {
    linked: [], skipped: [], outOfPerimeter: [], duplicates: [], replaced: [], errors: [], dryRun: !!dryRun,
  };
  const { accounts } = config.actualBudget;
  if (accounts.length === 0) return result;

  const { candidates, duplicates, linked } = await _loadCandidates(resolveConnection);
  const context = { everyone: [...candidates, ...duplicates, ...linked], duplicates };
  result.duplicates = duplicates.map(c => ({
    id: c.id, account: c.accountName, amount: c.amount, date: c.date,
  }));
  if (candidates.length === 0) return result;

  // Memoizado: a query roda no máximo uma vez por chamada, e só se algum débito
  // chegar num ramo que precise dela.
  let ispbInfo = null;
  const getIspbInfo = () => (ispbInfo ??= _learnIspbMap());

  const { pairs, skipped, outOfPerimeter } = _pairAll(candidates, getIspbInfo);
  result.skipped.push(...skipped);
  result.outOfPerimeter.push(...outOfPerimeter);
  if (pairs.length === 0) return result;

  if (dryRun) {
    for (const { debit, credit } of pairs) {
      for (const id of _provisionalIds({ debit, credit }, context)) {
        result.replaced.push({ pendingId: id, postedId: credit.id, debitId: debit.id });
      }
      result.linked.push({
        debitId: debit.id, creditId: credit.id,
        account: debit.accountName, transferAccount: credit.accountName,
        amount: -debit.amount, date: debit.date,
      });
    }
    return result;
  }

  const ab = await loadActualAPI();
  let payees;
  suppressConsole(getVerbose());
  try { payees = await ab.getPayees(); }
  finally { restoreConsole(); }
  const transferPayeeByAccount = new Map(
    payees.filter(p => p.transfer_acct).map(p => [p.transfer_acct, p.id])
  );

  const legIds = new Set();
  for (const pair of pairs) {
    const transferredId = await _applyAny(ab, pair, transferPayeeByAccount, context, result);
    if (transferredId) legIds.add(transferredId);
  }
  result.duplicates = result.duplicates.filter(d => !legIds.has(d.id));

  if (result.linked.length > 0 && typeof ab.sync === 'function') {
    suppressConsole(getVerbose());
    try { await ab.sync(); }
    finally { restoreConsole(); }
  }

  return result;
}

const DUPLICATE_CREDIT_REASON = 'crédito duplicado do pagamento de fatura';

const UNLINKED_REASONS = {
  'sem-par': 'sem par',
  'ambiguo': 'ambíguo',
  'conexao': 'conexão não identificada',
};

// Os `skipped` do Pix trazem só o texto; os de fatura, também um código.
/** @param {{code?: string, reason: string}} skipped */
function _unlinkedReason({ code, reason }) {
  if (code) return UNLINKED_REASONS[code];
  return reason.includes('ambíguos') ? UNLINKED_REASONS.ambiguo : UNLINKED_REASONS['sem-par'];
}

function _pendingReason(id, paired, reasonById) {
  return paired.has(id) ? 'par encontrado, aguardando vínculo' : (reasonById.get(id) ?? 'sem par');
}

/**
 * Transferências entre contas próprias ainda sem vínculo na janela de busca,
 * com o motivo: sem par, ambíguo, conexão não identificada, par já achado e
 * aguardando o vínculo, ou crédito duplicado do pagamento de fatura (para o usuário
 * apagar à mão). Só lê; serve à ferramenta `pendencias` do MCP.
 * @param {{resolveConnection?: (accountId: string) => Promise<string|null>,
 *   de?: string, ate?: string}} [opts] `de`/`ate` limitam a leitura e a lista
 *   ao período pedido; sem eles vale a janela curta do tick.
 * @returns {Promise<Array<{id:string, date:string, account:string, amount:number,
 *   description:string|null, pluggyCategory:string|null, reason:string}>>}
 */
async function listUnlinkedTransfers({ resolveConnection = _resolveConnectionFromPluggy, de, ate } = {}) {
  if (config.actualBudget.accounts.length === 0) return [];
  const { candidates, duplicates } = await _loadCandidates(resolveConnection, { de, ate });
  let ispbInfo = null;
  const { pairs, skipped } = _pairAll(candidates, () => (ispbInfo ??= _learnIspbMap()));
  const paired = new Set(pairs.flatMap(p => [p.debit.id, p.credit.id]));
  const reasonById = new Map(skipped.map(s => [s.id, _unlinkedReason(s)]));
  const dentroDaJanela = item => (!de || item.date >= de) && (!ate || item.date <= ate);
  return [...candidates.map(c => ({ ...c, duplicate: false })), ...duplicates.map(c => ({ ...c, duplicate: true }))]
    .filter(dentroDaJanela)
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.id.localeCompare(b.id)))
    .map(c => ({
      id: c.id, date: c.date, account: c.accountName, amount: c.amount,
      description: c.description ?? null, pluggyCategory: c.pluggyCategory ?? null,
      reason: c.duplicate ? DUPLICATE_CREDIT_REASON : _pendingReason(c.id, paired, reasonById),
    }));
}

module.exports = {
  linkSelfTransfers, hasUnlinkedSelfTransfers, listUnlinkedTransfers,
  // Internos, expostos para teste unitário: o pareamento e o aprendizado do
  // mapa de ISPB são as duas decisões que erram em silêncio, e exercitá-las
  // pelo caminho de fora exigiria um SDK inteiro de mentira.
  _pairCandidates, _pairInvoicePayments, _learnIspbMap, _settleInvoiceCandidates,
};
