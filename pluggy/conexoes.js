'use strict';
// @ts-check
// pluggy/conexoes.js — o que é UMA conexão. O conector MeuPluggy cria um item por instituição
// que é outra vista de um item já existente (mesmas contas): itens cujo conjunto de contas é
// igual ou contido no de outro são a mesma conexão. Módulo puro: quem chama entrega os itens
// e as contas já lidas (`state.pluggyConexoes`).

const { bancoIdentidadeAtual } = require('./compe.js');

const MEUPLUGGY_CONNECTOR_ID = 200;
const MEUPLUGGY = 'MeuPluggy';
const APELIDO_MAX = 60;

/** @param {unknown} nome */
function _ehMeuPluggy(nome) {
  return String(nome ?? '').toLowerCase().replace(/\s+/g, '') === 'meupluggy';
}

/** Nome que não identifica a instituição. @param {{id:string, institutionName:string|null}} item */
function _semNome(item) {
  return !item.institutionName || _ehMeuPluggy(item.institutionName)
    || item.institutionName === `Item ${item.id.slice(0, 8)}`;
}

/** Apelido válido já gravado na conexão; ausente ou vazio vira ''. @param {PluggyConexao|undefined} entrada */
function apelidoDaConexao(entrada) {
  return typeof entrada?.alias === 'string' ? entrada.alias.trim() : '';
}

/**
 * Apelido efetivo de um grupo de conexão: o do principal, senão o de um membro.
 * @param {{principal:{id:string}, membros:Array<{id:string}>}} grupo
 * @param {Record<string, PluggyConexao>} [conexoes]
 * @returns {string}
 */
function apelidoDoGrupo(grupo, conexoes = {}) {
  const membros = [grupo.principal, ...grupo.membros.filter(m => m.id !== grupo.principal.id)];
  return membros.map(m => apelidoDaConexao(conexoes[m.id])).find(Boolean) || '';
}

/**
 * Valida e normaliza um apelido de conexão. `null`/vazio limpam o apelido.
 * Texto: só string, sem caracteres de controle, texto aparado, até 60 caracteres.
 * @param {unknown} valor
 * @returns {{ok:true, alias:string|null}|{ok:false}}
 */
function validarApelido(valor) {
  if (valor === null || valor === undefined) return { ok: true, alias: null };
  if (typeof valor !== 'string') return { ok: false };
  for (const ch of valor) {
    const codigo = ch.codePointAt(0) || 0;
    if (codigo <= 0x1f || (codigo >= 0x7f && codigo <= 0x9f) || codigo === 0x2028 || codigo === 0x2029) return { ok: false };
  }
  const alias = valor.trim();
  if (!alias) return { ok: true, alias: null };
  if (alias.length > APELIDO_MAX) return { ok: false };
  return { ok: true, alias };
}

/** @param {PluggyConexao|undefined} entrada item do conector MeuPluggy */
function ehEspelho(entrada) {
  if (entrada?.connectorId != null) return entrada.connectorId === MEUPLUGGY_CONNECTOR_ID;
  return _ehMeuPluggy(entrada?.institutionName);
}

/** @param {string[]} valores */
const _unicos = valores => [...new Set(valores.filter(Boolean))];

/**
 * Instituições das contas. No espelho vale o banco (COMPE); nos demais, o que a conta declara.
 * @param {PluggyItemAccount[]} contas @param {boolean} espelho @returns {string[]}
 */
function instituicoesDasContas(contas, espelho) {
  const bancos = _unicos(contas.map(c => c.bank ?? ''));
  if (espelho && bancos.length) return bancos;
  return _unicos(contas.map(c => (_ehMeuPluggy(c.institution) ? c.bank ?? '' : c.institution)));
}

/**
 * Agrupa os itens por conta. O principal do grupo é o que cobre mais contas e, no empate, o
 * que não é espelho. Item contido em dois grupos fica separado; item sem contas lidas também.
 * @template {{id:string, institutionName:string|null}} T
 * @param {T[]} itens @param {Record<string, PluggyConexao>} [conexoes]
 * @returns {Array<{principal:T, membros:T[]}>} na ordem dos principais
 */
function agruparItens(itens, conexoes = {}) {
  const fichas = itens.map((item, ordem) => ({
    item, ordem, espelho: ehEspelho(conexoes[item.id]),
    contas: new Set((conexoes[item.id]?.accounts ?? []).map(c => c.id)),
  }));
  fichas.sort((a, b) => b.contas.size - a.contas.size
    || Number(a.espelho) - Number(b.espelho) || a.ordem - b.ordem);
  /** @type {Array<{principal:typeof fichas[number], membros:T[]}>} */
  const grupos = [];
  for (const ficha of fichas) {
    const donos = ficha.contas.size === 0 ? [] : grupos.filter(
      g => [...ficha.contas].every(id => g.principal.contas.has(id)));
    const [dono] = donos;
    if (donos.length === 1 && dono) dono.membros.push(ficha.item);
    else grupos.push({ principal: ficha, membros: [ficha.item] });
  }
  return grupos.sort((a, b) => a.principal.ordem - b.principal.ordem)
    .map(g => ({ principal: g.principal.item, membros: g.membros }));
}

/** Um item por conexão: o que as leituras complementares consultam.
 * @template {{id:string, institutionName:string|null}} T
 * @param {T[]} itens @param {Record<string, PluggyConexao>} [conexoes] @returns {T[]} */
function itensDistintos(itens, conexoes) {
  return agruparItens(itens, conexoes).map(g => g.principal);
}

/** Itens cuja conexão já é lida por outro.
 * @param {Array<{id:string, institutionName:string|null}>} itens
 * @param {Record<string, PluggyConexao>} [conexoes] @returns {Set<string>} */
function idsDuplicados(itens, conexoes) {
  return new Set(agruparItens(itens, conexoes)
    .flatMap(g => g.membros.filter(m => m !== g.principal).map(m => m.id)));
}

/**
 * Catálogo do vínculo de investimento: o principal de cada conexão, ou os itens dela que já
 * estão vinculados (para o vínculo existente continuar visível e poder ser desfeito).
 * @template {{id:string, institutionName:string|null}} T
 * @param {T[]} itens @param {Record<string, PluggyConexao>|undefined} conexoes
 * @param {string[]} vinculados @returns {T[]}
 */
function itensParaVinculo(itens, conexoes, vinculados) {
  const ligados = new Set(vinculados);
  return agruparItens(itens, conexoes).flatMap(g => {
    const jaLigados = g.membros.filter(m => ligados.has(m.id));
    return jaLigados.length ? jaLigados : [g.principal];
  });
}

/**
 * Nome de exibição de um item na tela: o apelido do grupo inteiro (principal + membros)
 * ou o nome derivado do item. Nunca altera a identidade usada em extração e chaves.
 * @template {{id:string, institutionName:string|null}} T
 * @param {T} item @param {Array<{principal:T, membros:T[]}>} grupos
 * @param {Record<string, PluggyConexao>} [conexoes] @returns {string}
 */
function nomeDeExibicao(item, grupos, conexoes = {}) {
  const grupo = grupos.find(g => g.principal.id === item.id || g.membros.some(m => m.id === item.id));
  const alias = grupo ? apelidoDoGrupo(grupo, conexoes) : apelidoDaConexao(conexoes[item.id]);
  return alias || item.institutionName || '';
}

/**
 * Nome dos itens do MeuPluggy: o do item conhecido com as mesmas contas; senão os bancos
 * (COMPE); senão a instituição da identidade (`bancoIdentidade`); senão o já gravado;
 * em último caso "MeuPluggy".
 * @template {{id:string, institutionName:string|null}} T
 * @param {T[]} itens @param {Record<string, PluggyConexao>} [conexoes] @returns {T[]}
 */
function nomearEspelhos(itens, conexoes = {}) {
  const grupoDe = new Map(agruparItens(itens, conexoes)
    .flatMap(g => g.membros.map(m => [m.id, g.membros])));
  return itens.map(item => {
    const entrada = conexoes[item.id];
    const derivavel = _semNome(item) || item.institutionName === entrada?.institutionName;
    if (!entrada || !ehEspelho(entrada) || !derivavel) return item;
    const conhecido = grupoDe.get(item.id)?.find(
      m => !ehEspelho(conexoes[m.id]) && !_semNome(m));
    const bancos = _unicos((entrada.accounts ?? []).map(c => c.bank ?? '')).join(', ');
    const identidade = bancoIdentidadeAtual(entrada);
    const gravado = _ehMeuPluggy(entrada.institutionName) ? '' : entrada.institutionName;
    return { ...item, institutionName: conhecido?.institutionName || bancos || identidade || gravado || MEUPLUGGY };
  });
}

module.exports = {
  MEUPLUGGY_CONNECTOR_ID, MEUPLUGGY, APELIDO_MAX, apelidoDaConexao, apelidoDoGrupo, validarApelido,
  ehEspelho, instituicoesDasContas, agruparItens, itensDistintos, idsDuplicados,
  itensParaVinculo, nomeDeExibicao, nomearEspelhos,
};
