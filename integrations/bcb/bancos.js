'use strict';
// @ts-check

// Participantes do STR com código de compensação (COMPE), lista oficial e
// pública do Banco Central. O CSV vem em UTF-8 com BOM, separado por vírgula,
// com aspas, vírgulas e aspas duplas escapadas dentro de campos; linhas sem
// código vêm com `n/a`. A lista baixada só substitui a última válida quando tem
// ao menos 300 códigos e os bancos 001 e 104.
const { request, errMsg, warn: warnPadrao } = require('../../lib/utils.js');
const { bancosBcbStore, SCHEMA_VERSION } = require('../../lib/bancos-bcb.js');

const FONTE_URL = 'https://www.bcb.gov.br/content/estabilidadefinanceira/str1/ParticipantesSTR.csv';
const TIMEOUT_MS = 20000;
const REFRESH_DAYS = 30;
const MIN_BANCOS = 300;
const OBRIGATORIOS = ['001', '104'];

/** @param {string} text @returns {string[][]} */
function _parseCsvRows(text) {
  /** @type {string[][]} */
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else quoted = false;
      } else field += ch;
    } else if (ch === '"' && field === '') {
      quoted = true;
    } else if (ch === ',') {
      row.push(field); field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += ch;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.filter(cols => cols.some(col => col.trim() !== ''));
}

/** @param {string[]} header @param {string} nome @returns {number} */
function _coluna(header, nome) {
  const indice = header.indexOf(nome);
  if (indice < 0) throw new Error(`CSV de participantes do BCB sem a coluna ${nome}`);
  return indice;
}

/**
 * Converte o CSV oficial em mapa por código COMPE de 3 dígitos. Linhas sem
 * código (`n/a` ou vazias) são ignoradas; código numérico curto ganha zero à
 * esquerda.
 * @param {unknown} csv
 * @returns {Record<string, {ispb:string, nomeReduzido:string, nomeExtenso:string}>}
 */
function parseParticipantesCsv(csv) {
  if (typeof csv !== 'string') throw new TypeError('CSV de participantes do BCB: resposta inesperada');
  const text = csv.replace(/^\uFEFF/, '');
  const rows = _parseCsvRows(text);
  if (rows.length === 0) throw new Error('CSV de participantes do BCB vazio');
  const header = rows[0].map(cell => cell.trim());
  const iIspb = _coluna(header, 'ISPB');
  const iReduzido = _coluna(header, 'Nome_Reduzido');
  const iCodigo = _coluna(header, 'Número_Código');
  const iExtenso = _coluna(header, 'Nome_Extenso');
  /** @type {Record<string, {ispb:string, nomeReduzido:string, nomeExtenso:string}>} */
  const bancos = {};
  for (const row of rows.slice(1)) {
    const bruto = (row[iCodigo] ?? '').trim();
    if (!bruto || bruto.toLowerCase() === 'n/a') continue;
    if (!/^\d{1,3}$/.test(bruto)) {
      throw new Error(`CSV de participantes do BCB: código inválido "${bruto}"`);
    }
    const codigo = bruto.padStart(3, '0');
    const nomeReduzido = (row[iReduzido] ?? '').trim();
    if (!nomeReduzido) throw new Error(`CSV de participantes do BCB: banco ${codigo} sem nome`);
    bancos[codigo] = {
      ispb: (row[iIspb] ?? '').trim(),
      nomeReduzido,
      nomeExtenso: (row[iExtenso] ?? '').trim(),
    };
  }
  return bancos;
}

/**
 * Valida uma lista de bancos do BCB. Lista curta, entrada sem nome ou ausência
 * de 001/104 é erro: nunca vira cache nem substitui a lista vigente.
 * @param {unknown} bancos
 * @returns {Record<string, {ispb:string, nomeReduzido:string, nomeExtenso:string}>}
 */
function validarBancos(bancos) {
  if (!bancos || typeof bancos !== 'object' || Array.isArray(bancos)) {
    throw new TypeError('Lista de bancos do BCB inválida: formato inesperado');
  }
  const codigos = Object.keys(bancos);
  if (codigos.length < MIN_BANCOS) {
    throw new Error(`Lista de bancos do BCB inválida: ${codigos.length} códigos (mínimo ${MIN_BANCOS})`);
  }
  for (const codigo of codigos) {
    if (!/^\d{3}$/.test(codigo)) {
      throw new Error(`Lista de bancos do BCB inválida: código "${codigo}" fora do padrão`);
    }
    const banco = /** @type {any} */ (bancos)[codigo];
    if (!banco || typeof banco.nomeReduzido !== 'string' || !banco.nomeReduzido.trim()) {
      throw new Error(`Lista de bancos do BCB inválida: banco ${codigo} sem nomeReduzido`);
    }
  }
  for (const codigo of OBRIGATORIOS) {
    if (!Object.prototype.hasOwnProperty.call(bancos, codigo)) {
      throw new Error(`Lista de bancos do BCB inválida: banco ${codigo} ausente`);
    }
  }
  return /** @type {Record<string, {ispb:string, nomeReduzido:string, nomeExtenso:string}>} */ (bancos);
}

/**
 * Baixa o CSV oficial e devolve o documento da lista. Sem retentativa: uma
 * falha vira erro e o próximo ciclo espera a janela de 30 dias.
 * @param {{requestImpl?: Function, now?: Date}} [opts]
 */
async function fetchParticipantesBancos({ requestImpl = request, now = new Date() } = {}) {
  const resp = await requestImpl(FONTE_URL, { timeoutMs: TIMEOUT_MS, noRetry: true });
  if (resp.status !== 200) throw new Error(`BCB respondeu ${resp.status}`);
  const bancos = validarBancos(parseParticipantesCsv(resp.body));
  return {
    fonte: FONTE_URL,
    atualizadoEm: now.toISOString().slice(0, 10),
    bancos,
  };
}

/**
 * Atualiza o cache local no máximo uma vez a cada 30 dias. Lista baixada válida
 * prevalece sobre a versionada; falha ou lista inválida preserva a última
 * válida, deixa um único aviso no log e carimba a tentativa para não retentar
 * em laço.
 * @param {{
 *   store?: ReturnType<typeof import('../../lib/bancos-bcb.js').createBancosBcbStore>,
 *   fetchBancos?: (opts?: any) => Promise<any>,
 *   now?: Date,
 *   warn?: (message: string) => void,
 * }} [opts]
 * @returns {Promise<{status:'updated'|'failed'|'skipped', error?:string}>}
 */
async function refreshBancosBcb({
  store = bancosBcbStore, fetchBancos = fetchParticipantesBancos,
  now = new Date(), warn = warnPadrao,
} = {}) {
  const atual = store.read();
  const tentadoEm = atual.tentadoEm ? Date.parse(atual.tentadoEm) : NaN;
  const idadeDias = (now.getTime() - tentadoEm) / 86400e3;
  if (Number.isFinite(idadeDias) && idadeDias <= REFRESH_DAYS) return { status: 'skipped' };
  try {
    const baixado = await fetchBancos();
    validarBancos(baixado?.bancos);
    store.write({
      schemaVersion: SCHEMA_VERSION,
      tentadoEm: now.toISOString(),
      atualizadoEm: typeof baixado.atualizadoEm === 'string' ? baixado.atualizadoEm : now.toISOString().slice(0, 10),
      fonte: typeof baixado.fonte === 'string' ? baixado.fonte : FONTE_URL,
      bancos: baixado.bancos,
    });
    return { status: 'updated' };
  } catch (error) {
    const mensagem = errMsg(error);
    try {
      store.write({
        schemaVersion: SCHEMA_VERSION,
        tentadoEm: now.toISOString(),
        atualizadoEm: atual.atualizadoEm ?? null,
        fonte: atual.fonte ?? null,
        bancos: atual.bancos ?? {},
      });
    } catch { /* cache indisponível: a lista versionada segue valendo */ }
    warn(`⚠️  Lista de bancos do BCB indisponível (${mensagem}) — usando a última lista válida`);
    return { status: 'failed', error: mensagem };
  }
}

module.exports = {
  FONTE_URL, REFRESH_DAYS, MIN_BANCOS, parseParticipantesCsv, validarBancos,
  fetchParticipantesBancos, refreshBancosBcb,
};
