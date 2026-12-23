'use strict';
// @ts-check
// Store de um documento JSON numa linha de `documentos` (banco de `lib/db.js`).
//
// Importação única: sem linha no banco, o JSON legado (`arquivoLegado`) é lido,
// passa por `migrar` e é gravado na mesma transação. O arquivo fica onde está
// (um rollback de deploy ainda acha dados, mesmo velhos) e, importado, nunca
// mais é lido. Legado ou linha que não se lê vale o `padrao`, com aviso, até a
// próxima gravação.

const fs = require('node:fs');
const path = require('node:path');
const { getDb, getReadOnlyDb, isReadOnlyDomain } = require('./db.js');
// Carregado só no aviso: `utils.js` alcança stores que usam este módulo (ciclo).
/** @param {string} message */
const warn = message => require('./utils.js').warn(message);

/** Devolvido por `fn` em `atualizar`: nada mudou, nada é gravado. */
const MANTER = Symbol('manter');

/** Documento gravado por um código mais novo: não pode ser sobrescrito. */
class NewerDocumentError extends Error {}

/**
 * @typedef {{versao: number, conteudo: string, atualizado_em: string}} Row
 * @typedef {object} DocumentStoreOptions
 * @property {string} nome chave em `documentos`
 * @property {number} versao formato atual do documento
 * @property {() => any} padrao documento de quem nunca gravou
 * @property {(doc: any, versaoAntiga: number) => any} [migrar] sobe e valida o que foi lido;
 *   lança se o documento não serve
 * @property {string} [arquivoLegado] JSON a importar uma vez
 * @property {import('better-sqlite3').Database} [db] padrão: o banco do processo
 * @property {(message: string) => void} [onWarning]
 */

/** @param {DocumentStoreOptions} options */
function createDocumentStore({
  nome, versao, padrao, migrar = doc => doc, arquivoLegado, db, onWarning = warn,
}) {
  const database = () => db ?? getDb();

  /** Banco de leitura, se houver. Banco ausente/ilegível devolve `null`. */
  const readOnlyDatabase = () => getReadOnlyDb();

  /** @param {import('better-sqlite3').Database} handle @returns {Row|undefined} */
  const rowOf = handle => /** @type {Row|undefined} */ (handle
    .prepare('SELECT versao, conteudo, atualizado_em FROM documentos WHERE nome = ?').get(nome));

  /** @returns {Row|undefined} */
  const row = () => rowOf(database());

  /** Aviso na leitura somente leitura: nada é gravado, mas a escrita continua bloqueada. */
  function assertWritable() {
    if (!db && isReadOnlyDomain()) {
      throw new Error(`documento ${nome}: escrita bloqueada em consulta somente leitura`);
    }
  }

  /** @param {Row|undefined} stored */
  function assertNotNewer(stored) {
    if (stored && stored.versao > versao) {
      throw new NewerDocumentError(`documento ${nome} está na versão ${stored.versao}, `
        + `mais nova que a deste código (${versao})`);
    }
  }

  /** A mensagem do erro fica de fora: o `JSON.parse` cita trechos do conteúdo.
   * @param {string} origem */
  function unreadable(origem) {
    onWarning(`⚠️  Documento ${nome} ilegível (${origem}); usando o padrão`);
    return padrao();
  }

  /** @param {unknown} doc */
  function write(doc) {
    assertWritable();
    const conteudo = JSON.stringify(doc);
    if (conteudo === undefined) throw new TypeError(`documento ${nome} não é JSON`);
    const stored = row();
    assertNotNewer(stored);
    // Estritamente crescente: é a marca de `marca()`.
    const previous = stored ? Date.parse(stored.atualizado_em) : 0;
    const atualizadoEm = new Date(Math.max(Date.now(), previous + 1)).toISOString();
    database().prepare(`INSERT INTO documentos(nome, versao, conteudo, atualizado_em)
      VALUES (?, ?, ?, ?) ON CONFLICT(nome) DO UPDATE SET versao = excluded.versao,
      conteudo = excluded.conteudo, atualizado_em = excluded.atualizado_em`)
      .run(nome, versao, conteudo, atualizadoEm);
  }

  const hasLegacy = () => arquivoLegado !== undefined && fs.existsSync(arquivoLegado);

  /** Lê e valida o JSON legado, sem gravar. `invalid` mantém o legado ruim fora do banco. */
  function parseLegacy() {
    if (!hasLegacy()) return { present: false, invalid: false, doc: padrao() };
    const file = /** @type {string} */ (arquivoLegado);
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      return { present: true, invalid: false, doc: migrar(parsed, parsed?.schemaVersion ?? 0) };
    } catch {
      return { present: true, invalid: true, doc: unreadable(path.basename(file)) };
    }
  }

  /** Só dentro da transação de escrita. */
  function importLegacy() {
    const legacy = parseLegacy();
    const imported = legacy.present && !legacy.invalid;
    if (imported) write(legacy.doc);
    return { doc: legacy.doc, imported };
  }

  /** @param {Row} stored */
  function decode(stored) {
    try {
      assertNotNewer(stored);
      return migrar(JSON.parse(stored.conteudo), stored.versao);
    } catch { return unreadable(`versão ${stored.versao}`); }
  }

  function current() {
    const stored = row();
    return stored ? decode(stored) : importLegacy().doc;
  }

  /** Consulta MCP: lê a linha existente ou o legado, sem importar nem abrir transação. */
  function lerSomenteLeitura() {
    const handle = readOnlyDatabase();
    if (handle) {
      try {
        const stored = rowOf(handle);
        if (stored) return decode(stored);
      } catch { /* banco sem a tabela de documentos: cai no legado/padrão */ }
    }
    const legacy = parseLegacy();
    return legacy.doc;
  }

  /** @returns {any} */
  function ler() {
    if (!db && isReadOnlyDomain()) return lerSomenteLeitura();
    const stored = row();
    if (stored) return decode(stored);
    // Sem legado não há o que importar: nada de trava de escrita numa leitura.
    if (!hasLegacy()) return padrao();
    return database().transaction(current).immediate();
  }

  /** Leitura sem migração em disco nem fallback para dados corrompidos. */
  function lerEstrito() {
    const stored = row();
    if (stored) {
      assertNotNewer(stored);
      return migrar(JSON.parse(stored.conteudo), stored.versao);
    }
    if (arquivoLegado === undefined) return padrao();
    let raw;
    try { raw = fs.readFileSync(arquivoLegado, 'utf8'); }
    catch (error) {
      if (error.code === 'ENOENT') return padrao();
      throw error;
    }
    const parsed = JSON.parse(raw);
    return migrar(parsed, parsed?.schemaVersion ?? 0);
  }

  /** Importa o JSON legado na primeira vez, sem devolver o documento: a mesma
   * importação única de `ler()`, para o snapshot diário alcançar um documento
   * que nenhuma leitura ainda tocou. `false` se já havia linha ou legado inválido.
   * @returns {boolean} */
  function importarLegado() {
    if (!db && isReadOnlyDomain()) return false;
    if (!hasLegacy()) return false;
    return database().transaction(() => {
      if (row()) return false;
      return importLegacy().imported;
    }).immediate();
  }

  /** @param {any} doc */
  function gravar(doc) {
    assertWritable();
    database().transaction(() => write(doc)).immediate();
  }

  /** Leitura, `fn` e gravação sob a trava de escrita: nada se perde entre processos.
   * @param {(doc: any) => any} fn síncrona; devolve o documento novo ou `MANTER`
   * @returns {any} o documento que ficou valendo */
  function atualizar(fn) {
    assertWritable();
    return database().transaction(() => {
      assertNotNewer(row());
      const doc = current();
      const next = fn(doc);
      if (next === MANTER) return doc;
      write(next);
      return next;
    }).immediate();
  }

  /** Marca barata, sem ler nem validar o documento: muda a cada gravação.
   * @returns {string} */
  function marca() {
    const handle = db ?? (isReadOnlyDomain() ? readOnlyDatabase() : database());
    if (handle) {
      try {
        const stored = /** @type {{atualizado_em: string}|undefined} */ (handle
          .prepare('SELECT atualizado_em FROM documentos WHERE nome = ?').get(nome));
        if (stored) return stored.atualizado_em;
      } catch { /* tabela ausente: marca só do legado */ }
    }
    try {
      const st = fs.statSync(arquivoLegado ?? '');
      return `legado:${st.mtimeMs}:${st.size}`;
    } catch { return 'none'; }
  }

  return { ler, lerEstrito, gravar, atualizar, marca, importarLegado };
}

module.exports = { createDocumentStore, MANTER };
