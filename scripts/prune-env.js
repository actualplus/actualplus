#!/usr/bin/env node
'use strict';
// @ts-check
// =============================================================
//  PODA DO .env — deixa só as 9 de bootstrap
// =============================================================
//
// Depois da migração para o `parameters.json`, um `.env` antigo pode continuar
// em disco com a configuração legada inteira. As chaves fora do bootstrap não
// fazem nada e podem induzir o operador ao erro —
// `INVESTMENT_RATIO_MIN=0.05` está lá anunciando uma regra que o CLAUDE.md
// declara inexistente desde a v2.126.0, e `RESERVE_TARGET_MONTHS` contradiz o
// valor que o sistema realmente usa.
//
// Pior: os SEGREDOS estão duplicados (AB_PASSWORD, PUSHOVER_TOKEN,
// ANTHROPIC_API_KEY, PLUGGY_CLIENT_SECRET, EMAIL_SMTP_PASS,
// WEBPUSH_VAPID_PRIVATE_KEY). Rotacionar uma credencial pela página deixa a
// antiga em texto puro aqui.
//
// A poda é CEGA por natureza — apaga o que não reconhece —, então ela se recusa
// a rodar enquanto a configuração viva não estiver completa. Ver `_conferir`.
//
//   node scripts/prune-env.js --dry-run    # mostra o que sairia
//   node scripts/prune-env.js              # grava (com backup ao lado)

const fs   = require('fs');
const path = require('path');

const {
  BOOTSTRAP_VARS, ENV_PATH, parseEnvFile, parametersFile, loadParameters,
} = require('../lib/parameters.js');
const { validateParameters, getPath } = require('../config/config-schema.js');

const DRY = process.argv.includes('--dry-run');

/** @param {string} texto */
function _nomeDaLinha(texto) {
  const linha = texto.trim();
  if (!linha || linha.startsWith('#')) return null;
  const semExport = linha.startsWith('export ') ? linha.slice(7).trim() : linha;
  const igual = semExport.indexOf('=');
  return igual > 0 ? semExport.slice(0, igual).trim() : null;
}

/**
 * Chave do `.env` legado → caminho do segredo no `parameters.json`.
 *
 * Só SEGREDO entra aqui, e a lista existe por um motivo estreito: é a única
 * classe de valor que não dá para redigitar de memória. Se o `.env` carrega uma
 * credencial e o `parameters.json` não, apagá-la é perda de verdade.
 *
 * `autotransferencia.documentos` é segredo (CPF) mas fica FORA: ele deixou de
 * ser o gatilho de autotransferência (hoje quem decide é a classificação da
 * Pluggy), então um array vazio não bloqueia nada — e bloquear a poda por ele
 * exigiria do usuário reconfigurar algo que não usa mais.
 */
const SEGREDO_LEGADO = Object.freeze({
  AB_PASSWORD:               'actual.password',
  AB_BUDGET_ID:              'actual.budgetId',
  PUSHOVER_USER:             'pushover.user',
  PUSHOVER_TOKEN:            'pushover.token',
  ANTHROPIC_API_KEY:         'llm.anthropic.apiKey',
  OPENAI_API_KEY:            'llm.openai.apiKey',
  PLUGGY_CLIENT_SECRET:      'pluggy.clientSecret',
  EMAIL_SMTP_PASS:           'email.smtpPass',
  WEBPUSH_VAPID_PRIVATE_KEY: 'webpush.privateKey',
});

/** @param {any} valor */
function _preenchido(valor) {
  return !(valor === undefined || valor === null || valor === ''
    || (Array.isArray(valor) && valor.length === 0));
}

/**
 * As duas condições para a poda ser segura, e o motivo de cada uma.
 *
 * 1. **A configuração viva precisa estar VÁLIDA.** Se o `parameters.json` tem
 *    erro, o caminho de recuperação é justamente reconfigurar — e podar o `.env`
 *    no meio disso remove a última cópia do que faltava.
 * 2. **Nenhum segredo pode existir SÓ no `.env`.** Repare no recorte: a
 *    pergunta não é "todo segredo do schema está preenchido?", que reprovaria
 *    `llm.openai.apiKey` num sistema que roda no Anthropic — legitimamente
 *    vazio, e nada a perder ao podar. A pergunta é se ESTE arquivo carrega uma
 *    credencial que a configuração viva não tem. Uma versão anterior errava
 *    ao recusar segredos opcionais vazios dos dois lados.
 *
 * @param {Record<string,string>} env  o `.env` que seria podado
 * @returns {{ok: boolean, motivos: string[]}}
 */
function _conferir(env = {}) {
  const motivos = [];
  const carregado = loadParameters();
  if (!carregado.data) {
    return { ok: false, motivos: [`não consegui ler ${parametersFile()}: ${carregado.error}`] };
  }

  const erros = validateParameters(carregado.data);
  for (const erro of erros) {
    motivos.push(`configuração inválida em ${erro.path || '(raiz)'}: ${erro.message}`);
  }

  for (const [chave, caminho] of Object.entries(SEGREDO_LEGADO)) {
    if (!_preenchido(env[chave])) continue;            // não existe aqui: nada a perder
    if (_preenchido(getPath(carregado.data, caminho))) continue;  // já migrado
    motivos.push(`${chave} tem valor no .env e ${caminho} está vazio no parameters.json`);
  }

  return { ok: motivos.length === 0, motivos };
}

function main() {
  if (!fs.existsSync(ENV_PATH)) {
    console.log(`Nada a fazer: ${ENV_PATH} não existe.`);
    return;
  }

  const original = fs.readFileSync(ENV_PATH, 'utf8');
  const linhas = original.split('\n');
  const manter = new Set(BOOTSTRAP_VARS);

  const removidas = [];
  const preservadas = [];
  const saida = [];
  for (const linha of linhas) {
    const nome = _nomeDaLinha(linha);
    if (nome === null) { saida.push(linha); continue; }   // comentário/vazio
    if (manter.has(nome)) { preservadas.push(nome); saida.push(linha); continue; }
    removidas.push(nome);
  }

  const declaradas = Object.keys(parseEnvFile(ENV_PATH));
  console.log(`${ENV_PATH}: ${declaradas.length} chaves declaradas.`);
  console.log(`  preservar (bootstrap): ${preservadas.length ? preservadas.join(', ') : '(nenhuma)'}`);
  const ausentes = BOOTSTRAP_VARS.filter(nome => !preservadas.includes(nome));
  if (ausentes.length) console.log(`  bootstrap ausente (usa default): ${ausentes.join(', ')}`);
  console.log(`  remover (${removidas.length}): ${removidas.join(', ') || '(nenhuma)'}`);

  if (removidas.length === 0) {
    console.log('\n✅ O .env já está no mínimo.');
    return;
  }

  const conferencia = _conferir(parseEnvFile(ENV_PATH));
  if (!conferencia.ok) {
    console.error('\n❌ Poda RECUSADA — a configuração viva não cobre o que sairia:');
    for (const motivo of conferencia.motivos) console.error(`  • ${motivo}`);
    console.error('\nCorrija em /configuracao antes de podar. Nada foi alterado.');
    process.exitCode = 1;
    return;
  }

  console.log('\nConferência: parameters.json válido, e nenhum segredo existe só no .env.');

  if (DRY) {
    console.log('\n(--dry-run) Nada foi gravado.');
    return;
  }

  // Backup ao lado, e não sobrescrita direta: o arquivo pode conter a única
  // cópia de algo que a conferência não sabe checar.
  const backup = `${ENV_PATH}.bak-${new Date().toISOString().slice(0, 10)}`;
  fs.copyFileSync(ENV_PATH, backup);
  fs.writeFileSync(ENV_PATH, saida.join('\n'), { mode: 0o600 });
  console.log(`\n✅ Podado. Backup em ${path.basename(backup)} (apague depois de conferir).`);
}

if (require.main === module) main();

module.exports = { _nomeDaLinha, _conferir, SEGREDO_LEGADO };
