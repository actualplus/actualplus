'use strict';
// @ts-check
// JSON/logs legados das tabelas de evento que moraram no banco único nesta
// migração. Cada store importa sozinho na primeira leitura; o snapshot diário
// usa esta lista para importar antes de copiar o banco, mesmo que nenhuma
// leitura ainda tenha tocado o arquivo. O legado NÃO é apagado.

const fs = require('node:fs');
const path = require('node:path');
const { createNotificationHistory } = require('./notification-history.js');
const { createTelemetry } = require('../daemon/telemetry.js');
const { createAccessLog } = require('../daemon/mcp-log.js');
const session = require('../daemon/session.js');
const { importarUsageLegado } = require('../daemon/pergunte-service.js');

/** @typedef {(filePath: string, db: import('better-sqlite3').Database) => boolean} ImportarEvento */

/** @type {{arquivo: string, marcador: string, importar: ImportarEvento}[]} */
const LEGADOS = [
  {
    arquivo: 'notificacoes.json',
    marcador: 'notificacoes',
    importar: (filePath, db) => createNotificationHistory({ db, filePath }).importarLegado(),
  },
  {
    arquivo: 'telemetry.json',
    marcador: 'telemetria',
    importar: (filePath, db) => createTelemetry({ db, filePath }).importarLegado(),
  },
  {
    arquivo: 'mcp-acessos.log',
    marcador: 'mcp_acessos',
    importar: (filePath, db) => createAccessLog({ db, file: filePath }).importarLegado(),
  },
  { arquivo: 'sessions.json', marcador: 'sessoes', importar: session.importarLegado },
  { arquivo: 'pergunte-usage.json', marcador: 'pergunte_uso', importar: importarUsageLegado },
];

const ARQUIVOS_EVENTOS = LEGADOS.map(({ arquivo }) => arquivo);

/** @param {import('better-sqlite3').Database} db @param {string} nome */
function temMarcador(db, nome) {
  return Boolean(db.prepare('SELECT 1 FROM importacoes_legado WHERE nome = ?').get(nome));
}

/**
 * Importa cada legado de evento que ainda não tem marcador. Falha de um arquivo
 * não impede os demais.
 * @typedef {'importado'|'existente'|'invalido'|'falhou'} StatusEvento
 * @param {{cacheDir: string, db: import('better-sqlite3').Database}} options
 * @returns {{arquivo: string, status: StatusEvento}[]} resultado de cada arquivo presente
 */
function importarEventosLegados({ cacheDir, db }) {
  /** @type {{arquivo: string, status: StatusEvento}[]} */
  const resultados = [];
  for (const { arquivo, marcador, importar } of LEGADOS) {
    const filePath = path.join(cacheDir, arquivo);
    if (!fs.existsSync(filePath)) continue;
    try {
      const importado = importar(filePath, db);
      resultados.push({ arquivo, status: importado ? 'importado' : (temMarcador(db, marcador) ? 'existente' : 'invalido') });
    } catch {
      resultados.push({ arquivo, status: 'falhou' });
    }
  }
  return resultados;
}

module.exports = { ARQUIVOS_EVENTOS, importarEventosLegados };
