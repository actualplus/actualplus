#!/usr/bin/env node
'use strict';
// @ts-check
// Recusa o que não pode sair da máquina rumo a um remote público.
//
//   node scripts/check-publicavel.js                 # arquivos em stage (pre-commit)
//   node scripts/check-publicavel.js --range A..B    # commits do intervalo (pre-push)
//   node scripts/check-publicavel.js --arvore DIR    # todos os arquivos da pasta
//
// No pre-push o `prek` exporta PRE_COMMIT_FROM_REF/TO_REF; sem `from`, vale tudo que
// ainda não está em nenhum remote. Confere caminho, modo (symlink), tamanho, CPF/CNPJ
// com dígito verificador válido e, se existir, a denylist privada — um regex ERE por
// linha, fora do repositório (`ACTUALPLUS_DENYLIST`, padrão
// `~/.config/actualplus/denylist.txt`). Sem a lista o script segue com o resto.
// No intervalo, as MENSAGENS de commit passam pelas mesmas regras do conteúdo e o e-mail
// de autor tem que ser o noreply do GitHub (o nome de usuário é público de qualquer jeito).
// Em `--arvore` não há histórico: as regras de arquivo valem para tudo que está na pasta,
// menos `.git`; symlink é recusado sem ser seguido.

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const MAX_BYTES = 5 * 1024 * 1024;
const SYMLINK_MODE = '120000';

const PATH_RULES = [
  { re: /(^|\/)\.env(\.(?!example(\.[A-Za-z]{2})?$).*)?$/, why: 'arquivo .env' },
  { re: /\.(sqlite|sqlite3|db)(-\w+)?$/i, why: 'banco de dados' },
  { re: /\.bundle$/i, why: 'git bundle' },
  { re: /^openfinance\/.+\.json$/i, why: 'extrato bruto da Pluggy' },
];

/** @param {string} digits @param {number} len @returns {number} */
function _digito(digits, len) {
  let soma = 0;
  for (let i = 0; i < len; i++) soma += Number(digits[i]) * (len + 1 - i);
  const resto = (soma * 10) % 11;
  return resto === 10 ? 0 : resto;
}

/** @param {string} cpf 11 dígitos @returns {boolean} */
function cpfValido(cpf) {
  if (!/^\d{11}$/.test(cpf) || /^(\d)\1{10}$/.test(cpf)) return false;
  const d1 = _digito(cpf, 9);
  const d2 = _digito(cpf.slice(0, 9) + d1, 10);
  return cpf.endsWith(`${d1}${d2}`);
}

/** @param {string} cnpj 14 dígitos @returns {boolean} */
function cnpjValido(cnpj) {
  if (!/^\d{14}$/.test(cnpj) || /^(\d)\1{13}$/.test(cnpj)) return false;
  const calc = (base) => {
    const pesos = base.length === 12
      ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]
      : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
    let soma = 0;
    for (let i = 0; i < base.length; i++) soma += Number(base[i]) * pesos[i];
    const resto = soma % 11;
    return resto < 2 ? 0 : 11 - resto;
  };
  const d1 = calc(cnpj.slice(0, 12));
  const d2 = calc(cnpj.slice(0, 12) + d1);
  return cnpj.endsWith(`${d1}${d2}`);
}

/**
 * CPF/CNPJ na forma formatada (com pontuação) e dígito verificador válido.
 * Só a forma formatada: 11 ou 14 dígitos soltos casariam com centavos e IDs.
 * @param {string} texto @returns {string[]}
 */
function acharDocumentos(texto) {
  const achados = [];
  for (const [m] of texto.matchAll(/(?<!\d)\d{3}\.\d{3}\.\d{3}-\d{2}(?!\d)/g)) {
    if (cpfValido(m.replace(/\D/g, ''))) achados.push(`CPF ${m}`);
  }
  for (const [m] of texto.matchAll(/(?<!\d)\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}(?!\d)/g)) {
    if (cnpjValido(m.replace(/\D/g, ''))) achados.push(`CNPJ ${m}`);
  }
  return achados;
}

// Valor medido em produção costuma ter centavos "quebrados"; exemplo de comentário é
// redondo ou um destes. Só comentário de código fora de tests/: fixture e asserção
// têm o próprio guardião (tests/screenshots-public-fixtures.test.js).
const EXEMPLOS_MONETARIOS = new Set(['1.234,56', '12.345,67', '12.350,67', '1.333,33', '5.002,84']);
const VALOR_EM_REAIS = /R\$\s?[−-]?(\d{1,3}(?:\.\d{3})+,(\d{2}))/g;

/**
 * Valor em reais com centavos, a partir de R$ 1.000, em linha de comentário de *.js.
 * @param {string} caminho @param {string} texto @returns {string[]}
 */
function acharValoresMedidos(caminho, texto) {
  if (!caminho.endsWith('.js') || /^(tests|tools\/screenshots)\//.test(caminho)) return [];
  const achados = [];
  texto.split('\n').forEach((linha, i) => {
    if (!/^\s*(\/\/|\*|\/\*)/.test(linha)) return;
    for (const [, valor, centavos] of linha.matchAll(VALOR_EM_REAIS)) {
      if (centavos !== '00' && !EXEMPLOS_MONETARIOS.has(valor)) {
        achados.push(`valor que parece medido (R$ ${valor}) em comentário, linha ${i + 1}`);
      }
    }
  });
  return achados;
}

/**
 * @param {string} arquivo caminho da denylist
 * @returns {RegExp[]} vazio se o arquivo não existir
 */
function carregarDenylist(arquivo) {
  if (!fs.existsSync(arquivo)) return [];
  const regexes = [];
  for (const linha of fs.readFileSync(arquivo, 'utf8').split('\n')) {
    const termo = linha.trim();
    if (!termo || termo.startsWith('#')) continue;
    try {
      regexes.push(new RegExp(termo, 'i'));
    } catch (err) {
      throw new Error(`denylist ${arquivo}: regex inválido "${termo}" (${err.message})`);
    }
  }
  return regexes;
}

/** @param {string} texto @param {RegExp[]} denylist @returns {string[]} */
function acharTermosProibidos(texto, denylist) {
  const achados = [];
  for (const re of denylist) {
    if (re.test(texto)) achados.push(`termo da denylist /${re.source}/`);
  }
  return achados;
}

/**
 * @param {{path: string, mode: string, size: number, content: Buffer|null}} arq
 * @param {RegExp[]} denylist
 * @returns {string[]} motivos da recusa
 */
function checarArquivo(arq, denylist) {
  const motivos = [];
  if (arq.mode === SYMLINK_MODE) motivos.push('symlink');
  for (const { re, why } of PATH_RULES) if (re.test(arq.path)) motivos.push(why);
  if (arq.size > MAX_BYTES) motivos.push(`maior que ${MAX_BYTES / 1024 / 1024} MB`);
  motivos.push(...acharTermosProibidos(arq.path, denylist));
  if (arq.content && !arq.content.includes(0)) {
    const texto = arq.content.toString('utf8');
    motivos.push(...acharDocumentos(texto), ...acharTermosProibidos(texto, denylist),
      ...acharValoresMedidos(arq.path, texto));
  }
  return motivos;
}

/** @param {string[]} args @returns {string} */
function _git(args) {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 30 });
}

/** @param {string[]} args @returns {Buffer} */
function _gitBuf(args) {
  return execFileSync('git', args, { maxBuffer: 1 << 30 });
}

/** @param {string} raw saída de `git diff --raw -z` @returns {{mode: string, path: string}[]} */
function _parseRaw(raw) {
  const partes = raw.split('\0').filter(Boolean);
  const itens = [];
  for (let i = 0; i + 1 < partes.length; i += 2) {
    const meta = partes[i].split(' ');
    itens.push({ mode: meta[1], path: partes[i + 1] });
  }
  return itens;
}

/** @param {string} ref revisão ou '' para o índice @param {string[]} diffArgs */
function _arquivosDe(ref, diffArgs) {
  const raw = _git(['diff', '--raw', '-z', '--no-renames', '--diff-filter=ACMR', ...diffArgs]);
  return _parseRaw(raw).map(({ mode, path: p }) => {
    const content = _gitBuf(['show', `${ref}:${p}`]);
    return { path: p, mode, size: content.length, content };
  });
}

/** @returns {string} intervalo de revisões para o pre-push */
function _intervaloDoPush() {
  const from = process.env.PRE_COMMIT_FROM_REF;
  const to = process.env.PRE_COMMIT_TO_REF || 'HEAD';
  return from ? `${from}..${to}` : `${to} --not --remotes`;
}

/** @param {string} intervalo @returns {{path: string, mode: string, size: number, content: Buffer}[]} */
function _arquivosDoIntervalo(intervalo) {
  const revs = intervalo.split(' ');
  const commits = _git(['rev-list', ...revs]).split('\n').filter(Boolean);
  const vistos = new Map();
  for (const sha of commits) {
    const raw = _git(['diff-tree', '-r', '--raw', '-z', '--no-renames', '--root',
      '--no-commit-id', '--diff-filter=ACMR', sha]);
    for (const { mode, path: p } of _parseRaw(raw)) {
      const content = _gitBuf(['show', `${sha}:${p}`]);
      vistos.set(`${sha}:${p}`, { path: p, mode, size: content.length, content });
    }
  }
  return [...vistos.values()];
}

/**
 * Arquivos regulares e symlinks sob `raiz`, no formato que `checarArquivo` recebe.
 * @param {string} raiz @param {string} [rel] subpasta relativa, com `/`
 * @returns {Generator<{path: string, mode: string, size: number, content: Buffer}>}
 */
function* _arquivosDaArvore(raiz, rel = '') {
  for (const item of fs.readdirSync(path.join(raiz, rel), { withFileTypes: true })) {
    if (item.name === '.git') continue;
    const relativo = rel ? `${rel}/${item.name}` : item.name;
    const cheio = path.join(raiz, relativo);
    if (item.isDirectory()) {
      yield* _arquivosDaArvore(raiz, relativo);
    } else if (item.isSymbolicLink()) {
      const content = fs.readlinkSync(cheio, { encoding: 'buffer' });
      yield { path: relativo, mode: SYMLINK_MODE, size: content.length, content };
    } else if (item.isFile()) {
      const content = fs.readFileSync(cheio);
      yield { path: relativo, mode: '100644', size: content.length, content };
    }
  }
}

/**
 * @param {Iterable<{path: string, mode: string, size: number, content: Buffer|null}>} arquivos
 * @param {RegExp[]} denylist @returns {string[]} uma linha `caminho: motivo` por recusa
 */
function _recusasDosArquivos(arquivos, denylist) {
  const recusas = [];
  for (const arq of arquivos) {
    for (const motivo of checarArquivo(arq, denylist)) recusas.push(`${arq.path}: ${motivo}`);
  }
  return recusas;
}

/** @param {string} intervalo @param {RegExp[]} denylist @returns {string[]} */
function _recusasDosCommits(intervalo, denylist) {
  const recusas = [];
  const commits = _git(['log', '--format=%ae%n%B%x00', ...intervalo.split(' ')]);
  for (const commit of commits.split('\0').filter((c) => c.trim())) {
    const [email, ...linhas] = commit.trim().split('\n');
    const msg = linhas.join('\n');
    const titulo = linhas[0] ?? '';
    const motivos = [...acharDocumentos(msg), ...acharTermosProibidos(msg, denylist)];
    if (!email.endsWith('@users.noreply.github.com')) motivos.push(`e-mail de autor ${email}`);
    for (const motivo of motivos) recusas.push(`commit "${titulo}": ${motivo}`);
  }
  return recusas;
}

/** @param {string[]} argv @param {RegExp[]} denylist @returns {string[]} */
function _recusasDoGit(argv, denylist) {
  const iRange = argv.indexOf('--range');
  const push = iRange >= 0 || process.env.PRE_COMMIT_FROM_REF !== undefined;
  if (!push) return _recusasDosArquivos(_arquivosDe('', ['--cached']), denylist);
  const intervalo = iRange >= 0 ? argv[iRange + 1] : _intervaloDoPush();
  return [..._recusasDosArquivos(_arquivosDoIntervalo(intervalo), denylist),
    ..._recusasDosCommits(intervalo, denylist)];
}

/** @param {string[]} argv @param {RegExp[]} denylist @returns {string[]} */
function _recusas(argv, denylist) {
  const iArvore = argv.indexOf('--arvore');
  if (iArvore < 0) return _recusasDoGit(argv, denylist);
  const raiz = argv[iArvore + 1];
  if (!raiz) throw new Error('--arvore exige um diretório: --arvore <diretório>');
  return _recusasDosArquivos(_arquivosDaArvore(raiz), denylist);
}

/** @param {string[]} argv @returns {number} código de saída */
function main(argv) {
  const denylistPath = process.env.ACTUALPLUS_DENYLIST
    || path.join(os.homedir(), '.config', 'actualplus', 'denylist.txt');
  const denylist = carregarDenylist(denylistPath);
  const recusas = _recusas(argv, denylist);
  if (!denylist.length) {
    process.stderr.write(`aviso: sem denylist em ${denylistPath} — termos pessoais não conferidos\n`);
  }
  if (recusas.length) {
    process.stderr.write(`Recusado — conteúdo que não pode ir a um remote público:\n  ${recusas.join('\n  ')}\n`);
    return 1;
  }
  return 0;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { checarArquivo, acharDocumentos, acharTermosProibidos, acharValoresMedidos,
  carregarDenylist, cpfValido, cnpjValido };
