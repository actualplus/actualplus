'use strict';
// @ts-check

// Feriados nacionais da ANBIMA: o calendário de dias úteis do mercado financeiro
// (Resolução CMN 4.880 — sábados, domingos, feriados nacionais, Carnaval e
// Corpus Christi), publicado até 2099, uma página por ano. O BCB não publica
// feriados brasileiros por API. Cada linha da tabela traz a data (`d/m/aa`), o
// dia da semana e o nome, este em entidades HTML (`Confraterniza&ccedil;&atilde;o`)
// — o Calendário do Dashboard mostra o nome.
const { request, errMsg } = require('../../lib/utils.js');
const { feriadosStore } = require('../../lib/feriados.js');

const BASE_URL = 'https://www.anbima.com.br/feriados/fer_nacionais';
const TIMEOUT_MS = 20000;
const REFRESH_DAYS = 30;

// Entidades que a página usa (acentos do português e o espaço). Desconhecida
// fica como está: o nome é só exibição, e a data é o que decide dia útil.
/** @type {Record<string, string>} */
const ENTITIES = {
  aacute: 'á', eacute: 'é', iacute: 'í', oacute: 'ó', uacute: 'ú',
  Aacute: 'Á', Eacute: 'É', Iacute: 'Í', Oacute: 'Ó', Uacute: 'Ú',
  acirc: 'â', ecirc: 'ê', ocirc: 'ô', Acirc: 'Â', Ecirc: 'Ê', Ocirc: 'Ô',
  atilde: 'ã', otilde: 'õ', Atilde: 'Ã', Otilde: 'Õ', agrave: 'à', Agrave: 'À',
  ccedil: 'ç', Ccedil: 'Ç', uuml: 'ü', ordf: 'ª', ordm: 'º', amp: '&', nbsp: ' ',
};

/** Texto de uma célula: `<sup>a</sup>` vira "ª" (Nossa Sr.ª Aparecida), outras
 * tags saem, entidades viram caractere. @param {string} cell @returns {string} */
function _cellText(cell) {
  return cell
    .replace(/<sup>\s*a\s*<\/sup>/gi, 'ª').replace(/<sup>\s*o\s*<\/sup>/gi, 'º')
    .replace(/<[^>]*>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, code) => {
      if (code[0] !== '#') return ENTITIES[code] ?? entity;
      return String.fromCodePoint(code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : Number(code.slice(1)));
    })
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Feriados do ano na página da ANBIMA, uma linha da tabela por feriado. Exige o
 * 01/01 e o 25/12 do próprio ano e um nome em cada linha: página em manutenção,
 * de outro ano ou com layout novo é erro, nunca uma lista vazia ou parcial
 * gravada como oficial.
 * @param {string} html @param {number} year
 * @returns {Array<{date:string, name:string}>} ordenados pela data
 */
function _parseAnbimaYear(html, year) {
  const yy = String(year % 100).padStart(2, '0');
  /** @type {Map<string, string>} */
  const byDate = new Map();
  for (const [, row] of String(html).matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map(match => match[1]);
    const when = cells[0]?.match(/^\s*(\d{1,2})\/(\d{1,2})\/(\d{2})\s*$/);
    if (!when) continue;
    const [, d, m, y] = when;
    if (y !== yy) throw new Error(`ANBIMA ${year}: data ${d}/${m}/${y} é de outro ano`);
    const name = _cellText(cells[2] ?? '');
    if (!name) throw new Error(`ANBIMA ${year}: feriado de ${d}/${m} sem nome — layout mudou`);
    byDate.set(`${year}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`, name);
  }
  if (!byDate.has(`${year}-01-01`) || !byDate.has(`${year}-12-25`)) {
    throw new Error(`ANBIMA ${year}: página sem 01/01 e 25/12 — layout mudou ou ano indisponível`);
  }
  return [...byDate].sort(([a], [b]) => a.localeCompare(b)).map(([date, name]) => ({ date, name }));
}

/** @param {number} year @returns {Promise<Array<{date:string, name:string}>>} */
async function fetchHolidays(year) {
  const resp = await request(`${BASE_URL}/${year}.asp`, { timeoutMs: TIMEOUT_MS });
  if (resp.status !== 200) throw new Error(`ANBIMA respondeu ${resp.status} para ${year}`);
  return _parseAnbimaYear(resp.body, year);
}

/**
 * Atualiza o ano anterior (o Calendário navega para trás), o corrente e o
 * seguinte: busca o ano ausente ou buscado há mais de `REFRESH_DAYS` (uma lei
 * nova pode criar feriado, como o 20/11 em 2024). Falha mantém o que já está no
 * cache; `missing` diz quais anos ficaram sem lista oficial e caem nos feriados
 * fixos de `lib/dates.js`.
 * @param {{store?: ReturnType<typeof import('../../lib/feriados.js').createFeriadosStore>,
 *   fetchYear?: (year:number) => Promise<Array<{date:string, name:string}>>, now?: Date}} [opts]
 * @returns {Promise<{fetched:number[], failed:Array<{year:number, error:string}>, missing:number[]}>}
 */
async function refreshHolidays({ store = feriadosStore, fetchYear = fetchHolidays, now = new Date() } = {}) {
  const current = store.read();
  const years = { ...current.years };
  const fetched = [];
  const failed = [];
  const span = [now.getFullYear() - 1, now.getFullYear(), now.getFullYear() + 1];
  for (const year of span) {
    const entry = years[String(year)];
    const age = entry ? (now.getTime() - Date.parse(entry.fetchedAt)) / 86400e3 : Infinity;
    if (age <= REFRESH_DAYS) continue;
    try {
      years[String(year)] = { fetchedAt: now.toISOString(), dates: await fetchYear(year) };
      fetched.push(year);
    } catch (error) {
      failed.push({ year, error: errMsg(error) });
    }
  }
  if (fetched.length) store.write({ ...current, years });
  const missing = span.filter(year => !years[String(year)]);
  return { fetched, failed, missing };
}

module.exports = { fetchHolidays, refreshHolidays, _parseAnbimaYear, REFRESH_DAYS };
