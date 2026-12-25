'use strict';
// @ts-check
// O que os diretórios de backup guardam sobre a configuração: a marca de que um deles saiu sem o
// parameters.json, a poda que preserva a última cópia dele e a leitura disso para a tela.

const fs   = require('fs');
const path = require('path');

/** Gravado no diretório do dia no lugar do parameters.json. Leva só o código do motivo. */
const MARCA_SEM_CONFIG = 'parameters-fora-do-backup.json';
const MOTIVOS = /** @type {const} */ (['leitura', 'json', 'estrutura', 'gravacao']);

/** @param {string} root @returns {string[]} diretórios de dia, do mais antigo ao mais novo */
function listarDias(root) {
  return fs.readdirSync(root).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
}

/** @param {string} dir @param {string} motivo */
function marcarSemConfiguracao(dir, motivo) {
  fs.writeFileSync(path.join(dir, MARCA_SEM_CONFIG), JSON.stringify({ motivo }), { mode: 0o600 });
}

/**
 * Mantém os `keep` dias mais novos. Se nenhum deles tem parameters.json, mantém também o mais
 * recente que tem.
 * @param {string} root @param {number} keep
 */
function podar(root, keep) {
  const dias = listarDias(root);
  const corte = Math.max(0, dias.length - keep);
  const antigos = dias.slice(0, corte);
  const temConfig = (/** @type {string} */ d) => fs.existsSync(path.join(root, d, 'parameters.json'));
  const preservado = dias.slice(corte).some(temConfig) ? undefined
    : antigos.filter(temConfig).at(-1);
  for (const velho of antigos) {
    if (velho !== preservado) fs.rmSync(path.join(root, velho), { recursive: true, force: true });
  }
}

/**
 * Por que o backup mais recente está sem a configuração. `verificacao` quando não deu para ler os
 * backups: sem prova, não se afirma que estão completos.
 * @param {string} cacheDir
 * @returns {{motivo: typeof MOTIVOS[number]|'verificacao'}|null}
 */
function ultimoBackupSemConfiguracao(cacheDir) {
  const root = path.join(cacheDir, 'backups');
  try {
    const ultimo = listarDias(root).at(-1);
    if (!ultimo || fs.existsSync(path.join(root, ultimo, 'parameters.json'))) return null;
    const marca = JSON.parse(fs.readFileSync(path.join(root, ultimo, MARCA_SEM_CONFIG), 'utf8'));
    return { motivo: MOTIVOS.find(m => m === marca?.motivo) ?? 'verificacao' };
  } catch (e) {
    // Sem diretório de backups ou sem marca: não houve falha registrada.
    return /** @type {NodeJS.ErrnoException} */ (e).code === 'ENOENT'
      ? null : { motivo: 'verificacao' };
  }
}

module.exports = {
  MARCA_SEM_CONFIG, listarDias, marcarSemConfiguracao, podar, ultimoBackupSemConfiguracao,
};
