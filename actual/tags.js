'use strict';
// @ts-check
// Tags nativas do Actual Budget: hashtags dentro das notas (`#viagem`). O parser é
// porte fiel de `loot-core/src/shared/tags.ts`, embutido no bundle de
// `@actual-app/api` 26.12.0 (o módulo não tem export público). Nada aqui escreve no
// orçamento: só lê notas e o catálogo de tags.
const { fold } = require('../lib/text.js');

/** Tags da nota, na ordem em que aparecem, sem repetir. `##x` é escape e não vira tag. @param {unknown} value */
function extractTagsFromText(value) {
  if (!value) return [];
  const found = [];
  const seen = new Set();
  for (const match of String(value).matchAll(/(?<!#)#([^#\s]+)/g)) {
    const tag = match[1];
    if (!seen.has(tag)) {
      seen.add(tag);
      found.push(tag);
    }
  }
  return found;
}

/** Chave de comparação da tag: sem os `#` iniciais e em minúsculas, como as regras nativas. @param {unknown} value */
function tagKey(value) {
  return String(value ?? '').replace(/^#+/, '').toLowerCase();
}

/** Tags de uma nota sem repetir pela chave (a caixa da primeira ocorrência é a exibida). @param {unknown} notes */
function uniqueTags(notes) {
  const seen = new Set();
  const found = [];
  for (const tag of extractTagsFromText(notes)) {
    const key = tagKey(tag);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    found.push(tag);
  }
  return found;
}

/**
 * Tags observadas nas notas das linhas, com contagem por lançamento (não por
 * ocorrência) e a primeira/última data do período.
 * @param {{notes?: unknown, date?: unknown}[]} rows
 * @returns {Map<string, {tag: string, transactionCount: number, firstTransactionDate: string|null, lastTransactionDate: string|null}>}
 */
function observedTags(rows) {
  const found = new Map();
  for (const row of rows || []) {
    const date = typeof row?.date === 'string' && row.date ? row.date : null;
    for (const tag of uniqueTags(row?.notes)) {
      const key = tagKey(tag);
      const entry = found.get(key) || { tag, transactionCount: 0, firstTransactionDate: null, lastTransactionDate: null };
      entry.transactionCount += 1;
      if (date) {
        if (!entry.firstTransactionDate || date < entry.firstTransactionDate) entry.firstTransactionDate = date;
        if (!entry.lastTransactionDate || date > entry.lastTransactionDate) entry.lastTransactionDate = date;
      }
      found.set(key, entry);
    }
  }
  return found;
}

/** Teto do nome de tag digitado na interface: o mesmo campo livre do Actual,
 * sem virar depósito de texto. @param {unknown} value */
const TAG_NAME_MAX = 64;

/** Forma canônica de um nome de tag, sem teto de tamanho: `#` opcional,
 * espaços nas pontas e recusa vazio, espaço interno e `#` interno.
 * @param {unknown} value @returns {string|null} */
function _tagNameShape(value) {
  if (typeof value !== 'string') return null;
  const name = value.trim().replace(/^#+/, '');
  if (!name || /[#\s]/u.test(name)) return null;
  return name;
}

/**
 * Nome canônico de uma tag digitada: aceita `#` opcional, espaços nas pontas e
 * recusa vazio, espaço interno, `#` interno e nome longo. Diferente de `tagKey`,
 * preserva a caixa para cadastro e exibição.
 * @param {unknown} value @returns {string|null}
 */
function normalizeTagName(value) {
  const name = _tagNameShape(value);
  return name && name.length <= TAG_NAME_MAX ? name : null;
}

/**
 * Nome canônico de uma tag já gravada na nota: a forma de `normalizeTagName`,
 * sem o teto de tamanho. O limite é da tag nova digitada; remover precisa
 * alcançar as tags gravadas antes dele, senão ficariam presas no texto.
 * @param {unknown} value @returns {string|null}
 */
function normalizeStoredTagName(value) {
  return _tagNameShape(value);
}

/**
 * Tira uma ocorrência de hashtag e normaliza SÓ o espaço ao redor dela: o
 * espaço que sobra entre os dois lados vira um só, e as pontas perdem o espaço
 * que existia para separar a tag. O resto do texto fica intocado. `##x` é
 * escape e nunca casa. @param {string} text @param {number} start @param {number} end
 */
function _cutTag(text, start, end) {
  let left = start;
  let right = end;
  while (left > 0 && /\s/u.test(text[left - 1])) left--;
  while (right < text.length && /\s/u.test(text[right])) right++;
  const separator = left > 0 && right < text.length ? ' ' : '';
  return text.slice(0, left) + separator + text.slice(right);
}

/**
 * Nota sem as hashtags, para exibição e para o campo de edição. `##x` continua
 * no texto: é escape, não tag. @param {unknown} value @returns {string}
 */
function stripTags(value) {
  if (!value) return '';
  let text = String(value);
  const matches = [...text.matchAll(/(?<!#)#([^#\s]+)/g)];
  for (let index = matches.length - 1; index >= 0; index--) {
    const match = matches[index];
    const start = match.index ?? 0;
    text = _cutTag(text, start, start + match[0].length);
  }
  return text;
}

/**
 * Liga/desliga uma tag na nota. Adicionar é idempotente pela chave (caixa e
 * `#` não contam) e só mexe no fim do texto; remover exige a tag exata
 * (`#ferias` não toca `#ferias-2026`). Lança `invalidTag` para nome inválido.
 * @param {unknown} notes @param {unknown} tag @param {'add'|'remove'} action
 * @returns {string}
 */
function _toggleTag(notes, tag, action) {
  // Adicionar exige o teto de `TAG_NAME_MAX`; remover vale para qualquer nome
  // que já esteja na nota, inclusive os gravados antes do limite existir.
  const name = action === 'add' ? normalizeTagName(tag) : normalizeStoredTagName(tag);
  if (!name) throw Object.assign(new TypeError('tag inválida'), { code: 'invalidTag' });
  const text = notes == null ? '' : String(notes);
  const key = tagKey(name);
  const present = uniqueTags(text).some(existing => tagKey(existing) === key);
  if (action === 'add') {
    if (present) return text;
    const base = text.trimEnd();
    return `${base}${base ? ' ' : ''}#${name}`;
  }
  if (!present) return text;
  let current = text;
  const matches = [...current.matchAll(/(?<!#)#([^#\s]+)/g)].reverse();
  for (const match of matches) {
    if (tagKey(match[1]) !== key) continue;
    const start = match.index ?? 0;
    current = _cutTag(current, start, start + match[0].length);
  }
  return current;
}

/** @param {unknown} notes @param {unknown} tag @returns {string} */
function addTag(notes, tag) {
  return _toggleTag(notes, tag, 'add');
}

/** @param {unknown} notes @param {unknown} tag @returns {string} */
function removeTag(notes, tag) {
  return _toggleTag(notes, tag, 'remove');
}

/**
 * Descrição digitada (sem hashtags) + as tags que devem continuar. Nenhuma tag
 * do texto digitado é preservada por acidente: quem manda é a lista. Tags
 * inválidas são ignoradas aqui — a rota valida o nome antes. Uma tag que já
 * estava na nota vale mesmo acima de `TAG_NAME_MAX`: o limite é da tag nova
 * digitada, e editar a descrição não pode apagá-la em silêncio.
 * @param {unknown} text @param {unknown[]} tags @returns {string}
 */
function withTags(text, tags) {
  let result = stripTags(text);
  const seen = new Set();
  for (const value of tags || []) {
    // A lista vem das tags vigentes na nota; só a forma é conferida, sem teto.
    const name = _tagNameShape(value);
    if (!name) continue;
    const key = tagKey(name);
    if (seen.has(key)) continue;
    seen.add(key);
    const base = result.trimEnd();
    result = `${base}${base ? ' ' : ''}#${name}`;
  }
  return result;
}

const COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** Linha pública do catálogo, com a contagem observada (ou zero). */
function catalogRow(entry, observed, registered) {
  const count = observed || { transactionCount: 0, firstTransactionDate: null, lastTransactionDate: null };
  return { id: registered ? entry.id ?? null : null, tag: entry.tag, color: entry.color ?? null, description: entry.description ?? null,
    registered, hidden: registered ? !!entry.hidden : false, transactionCount: count.transactionCount,
    firstTransactionDate: count.firstTransactionDate, lastTransactionDate: count.lastTransactionDate };
}

/**
 * Une as tags cadastradas (`getTags`) às observadas no período. Tag não cadastrada
 * sai com `id: null` e `registered: false`; nenhuma tag é criada.
 * @param {{id?: string, tag?: string, color?: string|null, description?: string|null, hidden?: boolean}[]} registered
 * @param {Map<string, any>} observed
 * @param {{incluirNaoCadastradas?: boolean, incluirOcultas?: boolean, busca?: string}} [options]
 */
function tagCatalog(registered, observed, { incluirNaoCadastradas = true, incluirOcultas = false, busca = '' } = {}) {
  const known = new Set();
  const rows = [];
  for (const entry of registered || []) {
    const key = tagKey(entry?.tag);
    if (!key || known.has(key)) continue;
    known.add(key);
    if (!incluirOcultas && entry.hidden) continue;
    rows.push(catalogRow(entry, observed.get(key), true));
  }
  if (incluirNaoCadastradas) {
    for (const [key, entry] of observed) if (!known.has(key)) rows.push(catalogRow(entry, entry, false));
  }
  const term = fold(busca);
  return rows.filter(row => !term || fold(row.tag).includes(term)).sort((a, b) => COLLATOR.compare(a.tag, b.tag));
}

module.exports = {
  TAG_NAME_MAX,
  extractTagsFromText, tagKey, uniqueTags, observedTags, tagCatalog,
  normalizeTagName, normalizeStoredTagName, stripTags, addTag, removeTag, withTags,
};
