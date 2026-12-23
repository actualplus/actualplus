'use strict';
// @ts-check
// Divisão da suíte em fatias por arquivo (`test-subset.js ... --fatia i/n`), para dois hosts
// rodarem metades diferentes ao mesmo tempo. Regras puras: recebem a lista final de arquivos
// (depois da seleção e da quarentena) e as durações da última rodada, e devolvem quais arquivos
// ficam com cada fatia.
//
// Os dois lados calculam a divisão sozinhos: com a mesma lista, as mesmas durações e os mesmos
// pesos, a divisão é a mesma. A assinatura (hash da divisão inteira) permite conferir isso.
//
// Peso de cada arquivo: a duração dele na última rodada (soma dos testes do nível 0, em ms, já na
// escala do host de referência). Arquivo sem histórico pesa a mediana do mesmo tipo (navegador ou
// rápido); sem histórico nenhum, um valor fixo por tipo. Capacidade de cada fatia: os pesos de
// `--fatia-pesos` (ex.: "1,2.7" = a fatia 2 roda num host 2,7× mais rápido).
// Distribuição: maior arquivo primeiro, sempre para a fatia que terminaria antes.
const crypto = require('node:crypto');

/** Peso sem histórico nenhum (ms): navegador abre página, a parte rápida é lógica pura. */
const PESO_PADRAO = { navegador: 4000, rapido: 300 };
const MAX_FATIAS = 8;

/**
 * "i/n" → { indice, total }; null se o texto não é uma fatia válida.
 * @param {string | undefined} texto
 */
function lerFatia(texto) {
  const m = /^(\d+)\/(\d+)$/.exec(String(texto ?? '').trim());
  if (!m) return null;
  const indice = Number(m[1]);
  const total = Number(m[2]);
  if (total < 1 || total > MAX_FATIAS || indice < 1 || indice > total) return null;
  return { indice, total };
}

/**
 * "1,2.7" → [1, 2.7]; vazio → todos 1; null se a quantidade não bate ou algum peso não é > 0.
 * @param {string | undefined} texto
 * @param {number} total
 */
function lerPesos(texto, total) {
  if (!texto) return Array.from({ length: total }, () => 1);
  const pesos = String(texto).split(',').map(p => Number(p.trim()));
  if (pesos.length !== total || pesos.some(p => !(p > 0) || !Number.isFinite(p))) return null;
  return pesos;
}

/**
 * Durações gravadas ({ "<arquivo>.test.js": ms }); texto inválido vira {} (divide sem histórico).
 * @param {string | null | undefined} texto
 * @returns {Record<string, number>}
 */
function lerDuracoes(texto) {
  if (!texto) return {};
  let dados;
  try {
    dados = JSON.parse(texto);
  } catch {
    return {};
  }
  /** @type {Record<string, number>} */
  const limpas = {};
  if (!dados || typeof dados !== 'object' || Array.isArray(dados)) return limpas;
  for (const [nome, ms] of Object.entries(dados)) {
    if (typeof ms === 'number' && Number.isFinite(ms) && ms >= 0) limpas[nome] = ms;
  }
  return limpas;
}

/** @param {number[]} valores */
function mediana(valores) {
  if (valores.length === 0) return null;
  const v = [...valores].sort((a, b) => a - b);
  const meio = Math.floor(v.length / 2);
  return v.length % 2 ? v[meio] : (v[meio - 1] + v[meio]) / 2;
}

/**
 * Peso de cada arquivo da lista: histórico, mediana do tipo ou o padrão do tipo.
 * @param {string[]} arquivos
 * @param {Record<string, number>} duracoes
 * @param {Set<string>} navegador
 * @returns {Map<string, number>}
 */
function pesosDosArquivos(arquivos, duracoes, navegador) {
  const tipo = (/** @type {string} */ n) => (navegador.has(n) ? 'navegador' : 'rapido');
  /** @type {Record<string, number[]>} */
  const conhecidos = { navegador: [], rapido: [] };
  for (const [nome, ms] of Object.entries(duracoes)) conhecidos[tipo(nome)].push(ms);
  const reserva = {
    navegador: mediana(conhecidos.navegador) ?? PESO_PADRAO.navegador,
    rapido: mediana(conhecidos.rapido) ?? PESO_PADRAO.rapido,
  };
  return new Map(arquivos.map(n => [n, duracoes[n] ?? reserva[tipo(n)]]));
}

/**
 * Divide os arquivos em `total` fatias. Cada fatia mantém a ordem original da lista.
 * @param {{ arquivos: string[], duracoes?: Record<string, number>, navegador?: Iterable<string>,
 *   total: number, pesos?: number[] }} opcoes
 * @returns {{ fatias: string[][], cargas: number[], assinatura: string }}
 */
function dividir({ arquivos, duracoes = {}, navegador = [], total, pesos }) {
  const capacidade = pesos ?? Array.from({ length: total }, () => 1);
  const peso = pesosDosArquivos(arquivos, duracoes, new Set(navegador));
  const ordem = [...arquivos].sort((a, b) => (peso.get(b) ?? 0) - (peso.get(a) ?? 0) || (a < b ? -1 : a > b ? 1 : 0));
  const cargas = Array.from({ length: total }, () => 0);
  /** @type {Map<string, number>} */
  const destino = new Map();
  for (const nome of ordem) {
    const p = peso.get(nome) ?? 0;
    let melhor = 0;
    for (let j = 1; j < total; j++) {
      if ((cargas[j] + p) / capacidade[j] < (cargas[melhor] + p) / capacidade[melhor]) melhor = j;
    }
    cargas[melhor] += p;
    destino.set(nome, melhor);
  }
  const fatias = Array.from({ length: total }, (_, j) => arquivos.filter(n => destino.get(n) === j));
  const assinatura = crypto.createHash('sha1')
    .update(JSON.stringify({ capacidade, fatias })).digest('hex').slice(0, 12);
  return { fatias, cargas, assinatura };
}

module.exports = { lerFatia, lerPesos, lerDuracoes, dividir, PESO_PADRAO };
