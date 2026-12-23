'use strict';
// @ts-check
// Qual registro emitido do mês é do orçamento configurado. Leitura pura, usada pela captura e pela
// comparação. Configurado por nome, só o grupo identifica o orçamento (o nome se repete num orçamento
// recriado). Os registros antigos com `budgetId` vazio só valem se as categorias provarem.

const { emittedForecastStore } = require('./projecao-emitida-store.js');
const { resolverOrcamento } = require('./orcamento-auditoria.js');

/** Categorias que a Projeção cria para o caixa sem categoria visível; não existem no orçamento. */
const SINTETICAS = /^__forecast_/;

/** IDs do `default-db.sqlite` do Actual: todo orçamento novo nasce com eles. */
const CATEGORIAS_PADRAO = new Set([
  '29ec2c58-8cd3-42fe-9187-7b5dfe0f70a6', '3c1699a5-522a-435e-86dc-93d900a14f0e',
  '506e8d9d-7ed0-4397-84e4-07a9185dc6b2', '541836f1-e756-4473-a5d0-6c1d3f06c7fa',
  '6bbd8472-25d4-4cee-8a11-5bd9f7e83d61', 'af375fd4-d759-46b3-bffe-74a856151d57',
  'd4b0f075-3343-4408-91ed-fae94f74e5bf',
]);

/** Todas as categorias próprias do registro precisam existir no orçamento atual, contando as
 * excluídas, e ao menos uma tem de estar fora das padrão, que não distinguem um orçamento de outro.
 * @param {import('./projecao-emitida-store.js').EmittedForecast
 *   |import('./projecao-emitida-store.js').AbsentForecast} registro */
function comprovado(registro) {
  if ('absent' in registro) return false;
  const proprias = registro.categories.map(c => c.id).filter(id => !SINTETICAS.test(id));
  if (!proprias.some(id => !CATEGORIAS_PADRAO.has(id))) return false;
  const existentes = require('./db.js').withDb(db => new Set(
    db.prepare('SELECT id FROM categories').all().map((/** @type {any} */ row) => row.id)));
  return proprias.every(id => existentes.has(id));
}

/**
 * As chaves do registro no store. Com `budgetId`, a canônica e, na leitura, também o texto cru. Por
 * nome, o grupo do orçamento; sem grupo resolvido não há onde gravar.
 * @param {{budgetId?: string, budgetName?: string, dataDir?: string}} actualBudget
 * @returns {{ambiguo: boolean, gravacao: string|null, leitura: string[]}}
 */
function chavesDoRegistro(actualBudget) {
  const { chaves, ambiguo } = resolverOrcamento(actualBudget);
  const cru = actualBudget.budgetId ?? '';
  const porId = cru.trim() !== '';
  const gravacao = (porId ? chaves[0] : chaves[1]) ?? null;
  const leitura = gravacao === null ? [] : [...new Set(porId ? [gravacao, cru] : [gravacao])];
  return { ambiguo, gravacao, leitura };
}

/**
 * O primeiro registro do mês do orçamento configurado. Entre as projeções válidas, a de emissão
 * mais antiga; sem nenhuma, a ausência gravada, se houver.
 * @param {{budgetId?: string, budgetName?: string, dataDir?: string}} actualBudget
 * @param {string} month `AAAA-MM`
 * @param {ReturnType<import('./projecao-emitida-store.js')['createEmittedForecastStore']>} [store]
 */
function primeiroRegistroDoOrcamento(actualBudget, month, store = emittedForecastStore) {
  const { ambiguo, leitura } = chavesDoRegistro(actualBudget);
  if (ambiguo) {
    return { estado: /** @type {const} */ ('unavailable'), motivo: 'orcamento_ambiguo' };
  }
  const registros = leitura.map(chave => store.get(chave, month)).filter(registro => registro !== null);
  const semId = actualBudget.budgetId?.trim() ? null : store.get('', month);
  const provado = semId !== null && comprovado(semId);
  if (semId && provado) registros.push(semId);
  const [primeiro] = registros.filter(registro => !('absent' in registro))
    .sort((a, b) => Date.parse(a.emittedAt) - Date.parse(b.emittedAt));
  if (primeiro) return { estado: /** @type {const} */ ('ok'), registro: primeiro };
  const semProva = semId !== null && !provado && (!('absent' in semId) || !registros.length);
  if (semProva) return { estado: /** @type {const} */ ('unavailable'), motivo: 'registro_sem_prova' };
  return { estado: /** @type {const} */ ('ok'), registro: registros[0] ?? null };
}

module.exports = { CATEGORIAS_PADRAO, chavesDoRegistro, primeiroRegistroDoOrcamento };
