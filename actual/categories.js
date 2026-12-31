'use strict';
// @ts-check
/**
 * categories.js — resolve a configuração de CATEGORIAS contra o orçamento VIVO.
 *
 * O irmão de `actual/accounts.js`, e existe pelo mesmo motivo, um ano depois.
 *
 * Conta já teve dois espaços de nome: uma renomeação no app do Actual fazia o
 * cabeçalho de Relatórios anunciar um valor errado. O conserto foi casar por ID e
 * resolver o nome vivo. **Categoria nunca recebeu esse conserto**: `categorias.fixos`,
 * `.gastoLivre`, `.investimento`, `.reserva` e `.receitaRecorrente` guardavam
 * NOMES, e `resolveClassification` compara nome exato contra `g.name`/`c.name`.
 *
 * Renomear "🏠 Moradia" no Actual tirava o grupo inteiro do balde Fixos, jogava
 * a despesa em "outros" e mudava o percentual do pilar — sem erro, sem log.
 *
 * Aqui a configuração passa a poder ser chaveada por ID (`{id, rotulo, tipo}`),
 * como `categorias.envelopeDiario` já era. **String continua sendo aceita para
 * sempre**, e não por preguiça de migrar: é o formato que o usuário digita
 * quando edita o arquivo à mão, e um dia em que o orçamento esteja ilegível a
 * referência por ID não resolve nada enquanto o nome literal ainda funciona.
 *
 * Referência por ID que não acha o alvo NÃO cai no rótulo guardado. Ela entra em
 * `missing`, e o consumidor decide — `actual/accounts.js` aprendeu isso do jeito
 * difícil: rótulo morto casa zero linhas de qualquer forma, e devolvê-lo só
 * troca um silêncio por outro. O rótulo sobrevive apenas para a MENSAGEM, que é
 * onde ele ajuda.
 */

/**
 * @typedef {string | {id?: string, rotulo?: string, tipo?: string, name?: string}} CategoryRef
 *   `name` existe só nas referências JÁ resolvidas que voltam ao resolvedor
 *   (histórico/Big4); o formato gravado usa `rotulo`.
 *
 * @typedef {{id: string, tipo: string, name: string}} ResolvedCategoryRef
 *   `id`/`tipo` vazios quando a configuração é texto: não há como comparar por
 *   ID o que não tem ID, e o nome literal continua sendo o contrato.
 *
 * @typedef {object} ResolvedCategories
 * @property {string[]} fixedNames
 * @property {string[]} guiltFreeNames
 * @property {string[]} recurringIncomeNames
 * @property {string[]} debtNames
 * @property {ResolvedCategoryRef[]} fixedRefs
 * @property {ResolvedCategoryRef[]} guiltFreeRefs
 * @property {ResolvedCategoryRef[]} recurringIncomeRefs
 * @property {ResolvedCategoryRef[]} debtRefs
 * @property {string} investmentName   '' quando a referência não resolve
 * @property {string} savingsName
 * @property {{path: string, rotulo: string, id: string}[]} missing
 */

/** ID vivo ou destino vivo da fusão, sem recorrer ao rótulo.
 * @param {import('better-sqlite3').Database} db
 * @param {string} id
 * @param {{id: string}[]} [liveCategories]
 * @returns {string|null}
 */
function resolveCategoryId(db, id, liveCategories) {
  const isLive = (/** @type {string} */ target) => liveCategories
    ? liveCategories.some(category => category.id === target)
    : Boolean(db.prepare('SELECT id FROM categories WHERE id = ? AND tombstone = 0').get(target));
  if (isLive(id)) return id;
  const merged = /** @type {{transferId: string}|undefined} */ (
    db.prepare('SELECT transferId FROM category_mapping WHERE id = ?').get(id));
  return merged && isLive(merged.transferId) ? merged.transferId : null;
}

/** @param {import('better-sqlite3').Database} db */
function _catalogo(db) {
  const categorias = db.prepare(
    'SELECT id, name FROM categories WHERE tombstone = 0'
  ).all();
  const grupos = db.prepare(
    'SELECT id, name FROM category_groups WHERE tombstone = 0'
  ).all();
  return {
    categoria: new Map(categorias.map(linha => [linha.id, linha.name])),
    grupo:     new Map(grupos.map(linha => [linha.id, linha.name])),
  };
}

/**
 * Uma referência → o nome que ela tem no orçamento AGORA.
 *
 * `tipo` ausente procura nos dois mapas, categoria primeiro: é o que permite
 * uma referência gravada sem tipo (edição à mão) continuar resolvendo.
 * @param {CategoryRef} ref
 * @param {{categoria: Map<string,string>, grupo: Map<string,string>}} catalogo
 * @returns {{name: string, missing: boolean, rotulo: string, id: string, tipo: string}}
 */
function _resolveRef(ref, catalogo) {
  if (typeof ref === 'string') {
    const nome = ref.trim();
    return { name: nome, missing: false, rotulo: nome, id: '', tipo: '' };
  }
  if (!ref || typeof ref !== 'object') return { name: '', missing: false, rotulo: '', id: '', tipo: '' };
  const id = typeof ref.id === 'string' ? ref.id.trim() : '';
  // `name` existe nas referências JÁ resolvidas que voltam para cá (histórico,
  // relatórios recursivos); `rotulo` é o formato gravado. Ambos rotulam.
  const rotulo = typeof ref.rotulo === 'string' ? ref.rotulo.trim()
    : (typeof ref.name === 'string' ? ref.name.trim() : '');
  if (!id) {
    // Sem ID não há o que resolver; o rótulo É a configuração, como na string.
    return { name: rotulo, missing: false, rotulo, id: '', tipo: '' };
  }
  if (ref.tipo === 'grupo') {
    const nome = catalogo.grupo.get(id);
    return nome
      ? { name: nome, missing: false, rotulo, id, tipo: 'grupo' }
      : { name: '', missing: true, rotulo, id, tipo: 'grupo' };
  }
  if (ref.tipo === 'categoria') {
    const nome = catalogo.categoria.get(id);
    return nome
      ? { name: nome, missing: false, rotulo, id, tipo: 'categoria' }
      : { name: '', missing: true, rotulo, id, tipo: 'categoria' };
  }
  // Tipo ausente (referência editada à mão) procura nos dois catálogos e o tipo
  // inferido acompanha o mapa em que o ID resolveu — sem ele o consumidor não
  // saberia se compara `row.id` ou `row.grpId`.
  const nomeCategoria = catalogo.categoria.get(id);
  if (nomeCategoria) return { name: nomeCategoria, missing: false, rotulo, id, tipo: 'categoria' };
  const nomeGrupo = catalogo.grupo.get(id);
  return nomeGrupo
    ? { name: nomeGrupo, missing: false, rotulo, id, tipo: 'grupo' }
    : { name: '', missing: true, rotulo, id, tipo: '' };
}

/**
 * @param {import('better-sqlite3').Database} db
 * @param {{fixedCategories?: CategoryRef[], guiltFreeCategories?: CategoryRef[],
 *          recurringIncomeCategories?: CategoryRef[], debtCategories?: CategoryRef[],
 *          investmentCategoryName?: CategoryRef, savingsCategoryName?: CategoryRef}} ab
 * @returns {ResolvedCategories}
 */
function resolveCategories(db, ab = {}) {
  const catalogo = _catalogo(db);
  /** @type {{path: string, rotulo: string, id: string}[]} */
  const missing = [];

  /** @param {string} path @param {CategoryRef[]|undefined} refs */
  const lista = (path, refs) => {
    /** @type {string[]} */
    const nomes = [];
    /** @type {ResolvedCategoryRef[]} */
    const resolvidas = [];
    for (const ref of (Array.isArray(refs) ? refs : [])) {
      const resolvido = _resolveRef(ref, catalogo);
      if (resolvido.missing) { missing.push({ path, rotulo: resolvido.rotulo, id: resolvido.id }); continue; }
      if (resolvido.name) {
        nomes.push(resolvido.name);
        // O NOME serve à exibição; o ID (quando existe) é o que distingue
        // homônimos na classificação. Strings seguem como referência textual.
        resolvidas.push({ id: resolvido.id, tipo: resolvido.tipo, name: resolvido.name });
      }
    }
    return { nomes, resolvidas };
  };

  /** @param {string} path @param {CategoryRef|undefined} ref */
  const unico = (path, ref) => {
    if (ref == null || ref === '') return '';
    const resolvido = _resolveRef(ref, catalogo);
    if (resolvido.missing) { missing.push({ path, rotulo: resolvido.rotulo, id: resolvido.id }); return ''; }
    return resolvido.name;
  };

  const fixos    = lista('categorias.fixos', ab.fixedCategories);
  const gastoLivre = lista('categorias.gastoLivre', ab.guiltFreeCategories);
  const receita  = lista('categorias.receitaRecorrente', ab.recurringIncomeCategories);
  const dividas  = lista('categorias.dividas', ab.debtCategories);

  const resolvido = {
    fixedNames:           fixos.nomes,
    guiltFreeNames:       gastoLivre.nomes,
    recurringIncomeNames: receita.nomes,
    debtNames:            dividas.nomes,
    fixedRefs:            fixos.resolvidas,
    guiltFreeRefs:        gastoLivre.resolvidas,
    recurringIncomeRefs:  receita.resolvidas,
    debtRefs:             dividas.resolvidas,
    investmentName:       unico('categorias.investimento', ab.investmentCategoryName),
    savingsName:          unico('categorias.reserva', ab.savingsCategoryName),
    missing,
  };
  if (missing.length > 0) {
    // Referência por ID que não acha alvo é ruído no relatório INTEIRO — a
    // categoria some do balde e o percentual do pilar muda. Barato demais para
    // ficar mudo; a página de Configuração mostra o mesmo em `categoryIssues`.
    const { warn } = require('../lib/utils.js');
    for (const item of missing) {
      warn(`⚠️  ${item.path}: "${item.rotulo || item.id}" não existe mais no orçamento`);
    }
  }
  return resolvido;
}

/**
 * O mesmo, abrindo o banco por conta própria — para quem recebe o nome pronto e
 * não tem `db` em mãos (`config/big4.js`). Espelha `aporteAccountNames()`.
 *
 * **Sem cache, de propósito**: cache de nome de categoria é exatamente o que
 * voltaria a errar depois de uma renomeação, que é o bug que este módulo existe
 * para fechar.
 *
 * Banco ILEGÍVEL devolve os rótulos configurados, não vazio: não sabemos nada, e
 * manter o comportamento anterior é o menos pior — é a mesma escolha de
 * `actual/accounts.js`.
 * @param {any} ab
 * @returns {ResolvedCategories}
 */
function resolveCategoryNames(ab = require('../config/config.js').actualBudget) {
  const rotulos = /** @param {any} refs */ (refs) => (Array.isArray(refs) ? refs : [])
    .map(ref => (typeof ref === 'string' ? ref.trim() : (ref && ref.rotulo) || ''))
    .filter(Boolean);
  const rotulo = /** @param {any} ref */ (ref) =>
    (typeof ref === 'string' ? ref.trim() : (ref && ref.rotulo) || '');
  /** Referência textual: sem banco legível não há ID em que confiar. */
  const refsDeTexto = /** @param {any} refs */ (refs) => rotulos(refs)
    .map(name => ({ id: '', tipo: '', name }));
  // Configuração inteiramente literal não precisa do catálogo. Além de evitar
  // I/O inútil, preserva o contrato histórico de strings mesmo em consumidores
  // unitários (ou durante a inicialização, antes de o orçamento existir).
  const refs = [
    ...(Array.isArray(ab.fixedCategories) ? ab.fixedCategories : []),
    ...(Array.isArray(ab.guiltFreeCategories) ? ab.guiltFreeCategories : []),
    ...(Array.isArray(ab.recurringIncomeCategories) ? ab.recurringIncomeCategories : []),
    ...(Array.isArray(ab.debtCategories) ? ab.debtCategories : []),
    ab.investmentCategoryName,
    ab.savingsCategoryName,
  ].filter(ref => ref != null && ref !== '');
  if (refs.every(ref => typeof ref === 'string')) {
    return {
      fixedNames:           rotulos(ab.fixedCategories),
      guiltFreeNames:       rotulos(ab.guiltFreeCategories),
      recurringIncomeNames: rotulos(ab.recurringIncomeCategories),
      debtNames:            rotulos(ab.debtCategories),
      fixedRefs:            refsDeTexto(ab.fixedCategories),
      guiltFreeRefs:        refsDeTexto(ab.guiltFreeCategories),
      recurringIncomeRefs:  refsDeTexto(ab.recurringIncomeCategories),
      debtRefs:             refsDeTexto(ab.debtCategories),
      investmentName:       rotulo(ab.investmentCategoryName),
      savingsName:          rotulo(ab.savingsCategoryName),
      missing: [],
    };
  }
  try {
    const { withDb } = require('./db.js');
    return withDb(db => resolveCategories(db, ab));
  } catch {
    return {
      fixedNames:           rotulos(ab.fixedCategories),
      guiltFreeNames:       rotulos(ab.guiltFreeCategories),
      recurringIncomeNames: rotulos(ab.recurringIncomeCategories),
      debtNames:            rotulos(ab.debtCategories),
      fixedRefs:            refsDeTexto(ab.fixedCategories),
      guiltFreeRefs:        refsDeTexto(ab.guiltFreeCategories),
      recurringIncomeRefs:  refsDeTexto(ab.recurringIncomeCategories),
      debtRefs:             refsDeTexto(ab.debtCategories),
      investmentName:       rotulo(ab.investmentCategoryName),
      savingsName:          rotulo(ab.savingsCategoryName),
      missing: [],
    };
  }
}

module.exports = { resolveCategoryId, resolveCategories, resolveCategoryNames };
