'use strict';
// @ts-check
// Escrita das tags das notas em todo o histórico, para renomear uma tag ou
// tirá-la dos lançamentos ao excluir o cadastro. A tokenização é a de
// `tags.js` (mesmo parser da associação em lote); aqui só se decide o que
// gravar. Compra parcelada usa `setInstallmentNotes`, que aplica a operação à
// nota atual de cada parcela sem perder as tags de cada uma. Split fica de
// fora: o patch parcial do Actual reconstrói o filho.
//
// A leitura da lista é um retrato: outra sessão pode ter aplicado a tag depois
// dele. Por isso a operação sincroniza ANTES de selecionar, relê nota e
// elegibilidade antes de cada escrita e confere as ocorrências no fim, com um
// número limitado de rodadas. Enquanto sobrar ocorrência, falha ou sync
// pendente, o resultado impede que o cadastro mude.
const { tagKey, uniqueTags, addTag, removeTag } = require('./tags.js');

// Rodadas de escrita entre a sincronização inicial e a verificação final. A
// repetição é idempotente (a operação some com a tag antiga), então alcança o
// que outro aparelho trouxe no meio sem reescrever o que já mudou.
const MAX_RODADAS = 2;

/** Nome novo na nota: tira o token exato `#antigo` (sem diferenciar caixa) e
 * acrescenta `#novo` uma vez. `#antigoX` e o texto fora de tag não mudam.
 * @param {string} notes @param {string} from @param {string} to */
function renomearNaNota(notes, from, to) {
  if (!uniqueTags(notes).some(tag => tagKey(tag) === tagKey(from))) return notes;
  return addTag(removeTag(notes, from), to);
}

/** @param {string} notes @param {string} tag */
function removerDaNota(notes, tag) {
  return removeTag(notes, tag);
}

/** @param {unknown} notes @param {string} key */
function temTag(notes, key) {
  return uniqueTags(notes).some(tag => tagKey(tag) === key);
}

/** Notas vivas de todo o histórico, com o motivo de bloqueio da edição. */
function noteRows() {
  return require('./insights.js').fetchNoteRows();
}

/** Nota vigente do lançamento, relida logo antes da escrita: a leitura do
 * cadastro é um retrato e outra sessão pode ter mudado texto e tags desde
 * então. @param {string} id */
function notaVigente(id) {
  return require('./sdk.js').readCurrentTransactionNote(id);
}

/** Linha vigente do lançamento, com nota e elegibilidade (split/fechada). A
 * listagem pode ter envelhecido entre a seleção e a escrita. @param {string} id */
function linhaVigente(id) {
  return require('./insights.js').fetchNoteRow(id);
}

/** Sincroniza o orçamento local com o servidor antes de confiar na listagem.
 * Devolve `true` quando o sync ficou pendente; a operação então não escreve e
 * mantém o cadastro. */
async function sincronizarOrcamento() {
  try {
    return Boolean((await require('./sdk.js').syncBudget()).syncPending);
  } catch {
    return true;
  }
}

/**
 * Lançamento dividido (pai ou filho). Uma coluna própria decide, não o
 * `editLock`: ele testa a conta primeiro e devolveria `closed`/`offbudget` para
 * um split histórico, que passaria pela guarda e seria corrompido pelo patch
 * parcial do Actual. @param {any} row */
function ehSplit(row) {
  if (!row) return false;
  return Boolean(row.split ?? row.isSplit) ||
    Boolean(row.is_parent) || Boolean(row.isParent) ||
    Boolean(row.is_child) || Boolean(row.isChild) ||
    Boolean(row.parent_id) || Boolean(row.parentId);
}

/** Aplica a operação à transação (ou à série de parcelas). Devolve os ids
 * tocados, quantos membros realmente mudaram e se o sync posterior ficou
 * pendente. */
async function escreverNota(id, before, apply) {
  const after = apply(before);
  if (after === before) return { ids: [], applied: 0, syncPending: false };
  const sdk = require('./sdk.js');
  const linked = await sdk.setInstallmentNotes(id, apply);
  if (linked) {
    return { ids: linked.ids || [], applied: linked.applied || 0, notes: linked.notes,
      syncPending: Boolean(linked.syncPending) };
  }
  const result = await sdk.setTransactionNotes(id, after);
  return { ids: [id], applied: 1, syncPending: Boolean(result?.syncPending) };
}

/**
 * Serviço de notas por trás do cadastro de tags. Testes injetam `lerLinhas`,
 * `lerLinha`, `lerNota`, `sincronizar` e `escrever`; produção usa a mesma
 * camada da associação em lote. Cada escrita parte da nota vigente (`lerNota`),
 * não do retrato da listagem.
 * @param {{lerLinhas?: () => {id: string, notes: string, editLock: string|null,
 *     is_parent?: number, is_child?: number, parent_id?: string|null}[],
 *   lerLinha?: (id: string) => {id: string, notes: string, editLock: string|null,
 *     is_parent?: number, is_child?: number, parent_id?: string|null}|null,
 *   lerNota?: (id: string) => Promise<string>,
 *   sincronizar?: () => Promise<boolean>,
 *   escrever?: (id: string, before: string, apply: (notes: string) => string) => Promise<{ids?: string[], applied?: number, syncPending?: boolean}>}} [deps]
 */
function createTagNotes(deps = {}) {
  const lerLinhas = deps.lerLinhas || noteRows;
  const lerNota = deps.lerNota || notaVigente;
  const escrever = deps.escrever || escreverNota;
  const sincronizar = deps.sincronizar || sincronizarOrcamento;
  // Sem leitura por id injetada, o teste usa a mesma listagem; produção lê a
  // linha vigente no banco depois do sync da nota.
  const lerLinha = deps.lerLinha || (deps.lerLinhas
    ? id => lerLinhas().find(row => row?.id === id) || null
    : linhaVigente);

  /** @param {{tag: string, novo?: string, remover?: boolean, sincronizado?: boolean}} input */
  async function reescrever({ tag, novo, remover, sincronizado }) {
    const key = tagKey(tag);
    const selecionar = () => lerLinhas().filter(row => temTag(row?.notes, key));
    const apply = remover ? notes => removerDaNota(notes, tag) : notes => renomearNaNota(notes, tag, String(novo));
    const escritos = new Set();
    const tentados = new Set();
    const ignoradosIds = new Set();
    let alterados = 0;
    let falhas = 0;
    let syncPending = false;

    // Sincroniza antes de confiar na listagem: uma tag aplicada por outro
    // aparelho pode não estar no retrato local, inclusive com contagem zero.
    // O cadastro já sincronizou antes de ler a tag, então a primeira rodada
    // pode pular este sync.
    if (!sincronizado && await sincronizar()) {
      return { alterados, falhas, ignorados: 0, restantes: selecionar().length, syncPending: true };
    }

    for (let rodada = 0; rodada < MAX_RODADAS && !syncPending; rodada++) {
      // A rodada seguinte parte de uma listagem nova: o write anterior
      // sincronizou e pode ter aproximado ocorrências de outro aparelho.
      if (rodada > 0 && await sincronizar()) { syncPending = true; break; }
      const rows = selecionar();
      if (!rows.length) break;
      for (const row of rows) {
        if (escritos.has(row.id) || tentados.has(row.id)) continue;
        tentados.add(row.id);
        try {
          // Relê a nota vigente: a escrita anterior sincronizou e pode ter
          // trazido texto e hashtags novos de outro aparelho. Aplicar sobre o
          // retrato de `rows` os apagaria. Sem a tag na nota atual, não escreve.
          const atual = await lerNota(row.id);
          if (apply(atual) === atual) continue;
          // A elegibilidade também é relida: a linha pode ter virado split ou
          // sumido entre a seleção e esta escrita.
          const vigente = await lerLinha(row.id);
          if (!vigente || ehSplit(vigente) || vigente.editLock === 'split' || vigente.editLock === 'missing') {
            ignoradosIds.add(row.id);
            continue;
          }
          const result = await escrever(row.id, atual, apply);
          for (const id of result.ids || []) escritos.add(id);
          alterados += result.applied || 0;
          if (result.syncPending) { syncPending = true; break; }
        } catch {
          falhas++;
        }
      }
    }

    // Verificação final limitada: o cadastro só muda se a tag antiga não
    // sobrar em nota alguma. Falha de sync torna a contagem local incompleta,
    // então também impede a mudança.
    if (!syncPending && await sincronizar()) syncPending = true;
    const restantes = selecionar().length;
    return { alterados, falhas, ignorados: ignoradosIds.size, restantes, syncPending };
  }

  /** @param {string} tag */
  function contar(tag) {
    const key = tagKey(tag);
    return lerLinhas().filter(row => temTag(row?.notes, key)).length;
  }

  return {
    renomear: (/** @type {string} */ de, /** @type {string} */ para, /** @type {{sincronizado?: boolean}} */ options = {}) =>
      reescrever({ tag: de, novo: para, sincronizado: options.sincronizado }),
    remover: (/** @type {string} */ tag, /** @type {{sincronizado?: boolean}} */ options = {}) =>
      reescrever({ tag, remover: true, sincronizado: options.sincronizado }),
    contar,
    /** Sincroniza o orçamento; `true` quando o sync ficou pendente. */
    sincronizar,
  };
}

const PRODUCTION = createTagNotes();

module.exports = { renomearNaNota, removerDaNota, createTagNotes, tagNotes: () => PRODUCTION };
