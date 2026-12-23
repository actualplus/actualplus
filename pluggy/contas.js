'use strict';
// @ts-check
// pluggy/contas.js — a cópia local das contas de cada item (`state.pluggyConexoes`), de onde
// saem o agrupamento por conexão e o nome da instituição sem chamar a Pluggy na leitura.

const api = require('./api.js');
const identity = require('./identity.js');
const { bancoPorCompe, compeGravado, bancoIdentidadeAtual } = require('./compe.js');
const { warn, loadState, saveState } = require('../lib/utils.js');
const { resolvePluggyItems } = require('./items.js');
const {
  MEUPLUGGY, MEUPLUGGY_CONNECTOR_ID, agruparItens, apelidoDaConexao, apelidoDoGrupo,
  ehEspelho, instituicoesDasContas,
} = require('./conexoes.js');

/** Nome para a lista: a instituição única das contas, o conector do item ou um rótulo neutro.
 * No MeuPluggy o nome é derivado depois, com os demais itens à vista.
 * @param {string} itemId @param {string} conector @param {PluggyItemAccount[]} contas
 * @param {number|null} connectorId */
function nomeDaConexao(itemId, conector, contas, connectorId) {
  if (connectorId === MEUPLUGGY_CONNECTOR_ID) return MEUPLUGGY;
  const instituicoes = instituicoesDasContas(contas, false);
  if (instituicoes.length === 1 && instituicoes[0]) return instituicoes[0];
  return conector || `Item ${itemId.slice(0, 8)}`;
}

/**
 * Grava as leituras dos itens que continuam na lista e aplica o nome derivado aos espelhos.
 * @param {Record<string, Omit<PluggyConexao, 'updatedAt'>>} lidos
 */
function gravarConexoes(lidos) {
  const updatedAt = new Date().toISOString();
  const conexoes = { ...loadState().pluggyConexoes };
  for (const [itemId, lido] of Object.entries(lidos)) {
    const antes = conexoes[itemId];
    const alias = apelidoDaConexao(antes);
    const { bancoIdentidade: bancoLido, bancoIdentidadeCompe: compeLido, ...resto } = lido;
    const compeIdentidade = compeGravado(/** @type {any} */ ({ bancoIdentidadeCompe: compeLido }))
      || compeGravado(antes);
    const bancoDoCompe = compeIdentidade ? bancoPorCompe(compeIdentidade) : null;
    const bancoIdentidade = bancoDoCompe
      || ((typeof bancoLido === 'string' && bancoLido.trim()) ? bancoLido.trim() : '')
      || (typeof antes?.bancoIdentidade === 'string' ? antes.bancoIdentidade.trim() : '');
    conexoes[itemId] = { ...resto, ...(alias ? { alias } : {}),
      ...(bancoIdentidade ? { bancoIdentidade } : {}),
      ...(compeIdentidade ? { bancoIdentidadeCompe: compeIdentidade } : {}), updatedAt };
  }
  saveState({ pluggyConexoes: conexoes });
  const itens = resolvePluggyItems();
  const comApelido = new Set();
  for (const grupo of agruparItens(itens, conexoes)) {
    if (apelidoDoGrupo(grupo, conexoes)) {
      for (const membro of grupo.membros) comApelido.add(membro.id);
    }
  }
  for (const item of itens) {
    const entrada = conexoes[item.id];
    // Com apelido no grupo, o nome-base gravado do espelho é preservado (o apelido é só exibição).
    if (entrada && ehEspelho(entrada) && item.institutionName && !comApelido.has(item.id)) {
      conexoes[item.id] = { ...entrada, institutionName: item.institutionName };
    }
  }
  saveState({ pluggyConexoes: conexoes });
}

/** @param {{id:string, institutionName:string|null}} item @param {PluggyConexao|undefined} antes */
async function _lerItem(item, antes) {
  const semConector = antes?.connectorId == null;
  const remoto = semConector ? await api.getItemStatus(item.id) : null;
  const connectorId = antes?.connectorId
    ?? remoto?.connector?.id ?? (ehEspelho(antes) ? MEUPLUGGY_CONNECTOR_ID : null);
  const conector = connectorId === MEUPLUGGY_CONNECTOR_ID
    ? MEUPLUGGY : String(remoto?.connector?.name ?? item.institutionName ?? '');
  const lidas = await api.listarContasDoItem(item.id, conector);
  // Lista vazia onde havia contas não prova que sumiram: fica a última leitura.
  const accounts = lidas.length || !antes?.accounts?.length ? lidas : antes.accounts;
  const institutionName = antes?.institutionName
    ?? nomeDaConexao(item.id, conector, accounts, connectorId);
  let bancoIdentidade = bancoIdentidadeAtual(antes) || null;
  let bancoIdentidadeCompe = compeGravado(antes);
  const legadoSemCodigo = Boolean(bancoIdentidade) && !bancoIdentidadeCompe;
  const espelhoSemContas = connectorId === MEUPLUGGY_CONNECTOR_ID && accounts.length === 0;
  if (espelhoSemContas && (!bancoIdentidade || legadoSemCodigo)) {
    const compe = await identity.compeDaIdentidadeDoItem(item.id);
    if (compe) {
      bancoIdentidadeCompe = compe;
      bancoIdentidade = bancoPorCompe(compe) || bancoIdentidade;
    } else if (legadoSemCodigo) {
      bancoIdentidade = typeof antes?.bancoIdentidade === 'string' ? antes.bancoIdentidade : null;
    }
  }
  return { institutionName, accounts, connectorId,
    ...(bancoIdentidade ? { bancoIdentidade } : {}),
    ...(bancoIdentidadeCompe ? { bancoIdentidadeCompe } : {}) };
}

/** Relê as contas de todos os itens; o que falhar mantém a última leitura. */
async function atualizarContas() {
  /** @type {Record<string, Omit<PluggyConexao, 'updatedAt'>>} */
  const lidos = {};
  for (const item of resolvePluggyItems()) {
    try { lidos[item.id] = await _lerItem(item, loadState().pluggyConexoes?.[item.id]); }
    catch (e) {
      warn(`⚠️  Contas do item "${item.institutionName || item.id}" não lidas `
        + `(${/** @type {Error} */ (e).message})`);
    }
  }
  const vivos = new Set(resolvePluggyItems().map(i => i.id));
  gravarConexoes(Object.fromEntries(Object.entries(lidos).filter(([id]) => vivos.has(id))));
}

module.exports = { atualizarContas, gravarConexoes, nomeDaConexao };
