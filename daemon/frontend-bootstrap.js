// @ts-check
'use strict';

const crypto = require('node:crypto');
const config = require('../config/config.js');
const { hashPassword } = require('./session.js');
const { readCredentials, writeCredentials } = require('../lib/frontend-credentials.js');
const { startHttpServer } = require('./http.js');
const { log, warn } = require('../lib/utils.js');
const demo = require('../lib/demo.js');

/**
 * Sobe a interface. Sem hash explícito nem credencial gravada, cria a senha
 * inicial aleatória, de uso único, com troca obrigatória no primeiro login. O
 * segredo só aparece no log local do arranque que o gerou.
 * @returns {Promise<(() => Promise<void>) | null>} função de parada, ou null sem interface
 */
async function startFrontend() {
  if (!config.frontend.enable) return null;
  if (config.frontend.credentialsError) {
    warn(`⚠️  ${config.frontend.credentialsError} Interface desligada; as tarefas agendadas seguem.`);
    return null;
  }
  let initialSecret = '';
  if (!config.frontend.passwordHash) {
    // O lock do daemon já foi adquirido: uma única instalação escreve aqui.
    const credential = readCredentials(config.CACHE_DIR);
    if (demo.enabled()) {
      // Demo: senha fixa e sem troca obrigatória. Reposta a cada subida para que
      // um volume perdido não prenda o visitante na tela de primeira senha.
      if (!credential || credential.mustChangePassword) {
        writeCredentials(config.CACHE_DIR, {
          passwordHash: await hashPassword(demo.DEMO_PASSWORD), mustChangePassword: false,
        });
      }
    } else if (!credential) {
      initialSecret = crypto.randomBytes(18).toString('base64url');
      writeCredentials(config.CACHE_DIR, {
        passwordHash: await hashPassword(initialSecret), mustChangePassword: true,
      });
    }
    config.reloadParameters();
  }
  if (demo.enabled()) {
    log(`🧪 Demonstração: entre com a senha ${demo.DEMO_PASSWORD}; dados fictícios redefinidos diariamente.`);
  }
  if (config.frontend.mustChangePassword) {
    const url = `http://localhost:${config.frontend.port}`;
    log(initialSecret
      ? `🔐 Primeiro acesso: abra ${url} e entre com a senha inicial ${initialSecret}`
      : `🔐 Primeiro acesso pendente: abra ${url}; a senha inicial foi mostrada no log do primeiro arranque.`);
    log('   Escolha uma nova senha para liberar a configuração do Actual+.');
  }
  // Na imagem Docker a divergência de versão vai para o log já no arranque.
  require('../actual/version.js').containerSdkMismatch();
  return startHttpServer({ port: config.frontend.port, host: config.frontend.host });
}

module.exports = { startFrontend };
