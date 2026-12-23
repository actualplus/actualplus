'use strict';
// @ts-check
// Abertura de um SQLite existente sem criar arquivo algum. `readonly` não basta num banco em
// WAL: sem `-wal`/`-shm` ao lado, o SQLite os cria na primeira leitura e os deixa no disco.

const fs = require('node:fs');
const Database = require('better-sqlite3');

/** Bytes 18 e 19 do cabeçalho: versão de escrita e de leitura do formato (2 = WAL, 1 = rollback). */
const WRITE_VERSION = 18;
const READ_VERSION = 19;
const WAL_FORMAT = 2;
/** Bytes 24 a 27: contador de mudança do arquivo. */
const CHANGE_COUNTER = 24;
const HEADER_BYTES = 28;
const COPY_ATTEMPTS = 3;

/** Só para arquivo que o processo não tem aberto (ver `isOpenInProcess`). @param {string} file */
function readHeader(file) {
  const header = Buffer.alloc(HEADER_BYTES);
  const fd = fs.openSync(file, 'r');
  try { fs.readSync(fd, header, 0, header.length, 0); }
  finally { fs.closeSync(fd); }
  return header;
}

/** @param {string} file */
const hasSidecars = file => fs.existsSync(`${file}-wal`) && fs.existsSync(`${file}-shm`);

/**
 * Travas POSIX são do processo: fechar qualquer descritor de um arquivo solta todas as dele,
 * inclusive as do SQLite. `fstat` nos descritores já abertos responde sem abrir o arquivo.
 * Sem a lista de descritores não há como saber, e a leitura fica indisponível.
 * @param {string} file arquivo ausente lança ENOENT
 */
function isOpenInProcess(file) {
  const { dev, ino } = fs.statSync(file, { bigint: true });
  let descriptors;
  try { descriptors = fs.readdirSync('/dev/fd'); }
  catch (error) { throw unavailable('não há como listar os descritores do processo', error); }
  return descriptors.some(name => {
    try {
      const open = fs.fstatSync(Number(name), { bigint: true });
      return open.dev === dev && open.ino === ino;
    } catch (error) {
      // O descritor da própria listagem já foi fechado.
      if (/** @type {NodeJS.ErrnoException} */ (error).code === 'EBADF') return false;
      throw unavailable('não há como inspecionar um descritor do processo', error);
    }
  });
}

/** @param {string} message @param {unknown} [cause] */
const unavailable = (message, cause) =>
  Object.assign(new Error(message, { cause }), { code: 'READONLY_UNAVAILABLE' });

/** @param {string} file */
function assertNoPendingWal(file) {
  if (fs.existsSync(`${file}-wal`) && fs.statSync(`${file}-wal`).size > 0) {
    throw unavailable('banco com WAL pendente: lê-lo exigiria criar o -shm');
  }
}

/** Muda se alguém grava ou troca o arquivo, ou cria ou remove um sidecar. @param {string} file */
function fileState(file) {
  const { dev, ino, size, mtimeNs, ctimeNs } = fs.statSync(file, { bigint: true });
  return [dev, ino, size, mtimeNs, ctimeNs,
    fs.existsSync(`${file}-wal`), fs.existsSync(`${file}-shm`)].join();
}

/**
 * Um escritor que abre, grava e fecha o banco durante a cópia mistura páginas de transações
 * diferentes sem deixar sidecars. O contador cobre o relógio grosso do sistema de arquivos.
 * @param {string} file
 * @returns {Buffer | null} `null` quando o arquivo mudou durante a cópia
 */
function copyUnchanged(file) {
  const before = fileState(file);
  assertNoPendingWal(file);
  const image = fs.readFileSync(file);
  const counter = readHeader(file).subarray(CHANGE_COUNTER, HEADER_BYTES);
  const unchanged = counter.equals(image.subarray(CHANGE_COUNTER, HEADER_BYTES))
    && fileState(file) === before;
  return unchanged ? image : null;
}

/** @param {string} file */
const openFile = file => new Database(file, { readonly: true, fileMustExist: true });

/**
 * Conexão somente leitura que não cria sidecars. Com sidecars, ou com o arquivo já aberto neste
 * processo, quem abre é o SQLite. Banco em WAL que o processo não tem aberto é lido de uma cópia
 * em memória, aceita só se o arquivo não mudou enquanto era copiado; com `-wal` pendente e sem
 * `-shm`, ler exigiria criar o índice. Nesse caso, e quando toda tentativa de cópia encontra o
 * arquivo mudado, a leitura fica indisponível.
 * @param {string} file banco existente; arquivo ausente ou ilegível lança
 * @returns {import('better-sqlite3').Database} `memory === true` quando é a cópia
 */
function openReadOnlySqlite(file) {
  if (hasSidecars(file)) return openFile(file);
  const held = isOpenInProcess(file);
  if (!held && readHeader(file)[READ_VERSION] !== WAL_FORMAT) return openFile(file);
  assertNoPendingWal(file);
  if (held) return openFile(file);
  for (let attempt = 0; attempt < COPY_ATTEMPTS; attempt += 1) {
    const image = copyUnchanged(file);
    // Um escritor pode ter aberto o banco durante a cópia: com os sidecars de volta, lê por eles.
    if (hasSidecars(file)) return openFile(file);
    if (!image) continue;
    // A cópia em memória não tem WAL: o cabeçalho passa a declarar o formato de rollback.
    image[WRITE_VERSION] = 1;
    image[READ_VERSION] = 1;
    return new Database(image, { readonly: true });
  }
  throw unavailable('banco alterado durante a cópia');
}

module.exports = { openReadOnlySqlite };
