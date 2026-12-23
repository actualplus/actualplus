// @ts-check
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { encryptionKey: sharedKey } = require('./encryption-key');
const { createTokenStore, temSegredo, stampSegredo, limparConexao } = require('./mercado-livre-store');
const { createMercadoLivre, validateMercadoLivreOptions } = require('./mercado-livre');

/** @param {string} dir @param {boolean} create */
const encryptionKey = (dir, create) => sharedKey(dir, create,
  { name: 'mercado-livre', tabela: 'meli_secrets', error: 'MELI_STORAGE_ERROR' });

/** Credenciais da instalação, separadas do orçamento e da configuração exportável.
 * @param {string} dir */
function createSettingsManager(dir) {
  const ctx = { dir, cached: null, signature: '', loaded: null, queue: Promise.resolve() };
  return { reset: () => {
    const pending = ctx.queue.then(() => resetSettings(ctx));
    ctx.queue = pending.then(() => {}, () => {});
    return pending;
  }, readPublic: () => publicSettings(ctx), service: () => configuredService(ctx),
    save: body => {
      const pending = ctx.queue.then(() => saveSettings(ctx, body));
      ctx.queue = pending.then(() => {}, () => {});
      return pending;
    } };
}

/** Identifica o que dá sentido à configuração: o payload cifrado gravado no
 * banco (o arquivo principal pode não mudar enquanto a escrita está no WAL) e a
 * chave. Mudou algum, a próxima leitura decifra de novo.
 * @param {any} ctx */
function fingerprint(ctx) {
  const parts = [stampSegredo(ctx.dir, 'mercado-livre', 'settings')];
  const file = path.join(ctx.dir, 'mercado-livre.key');
  try {
    const stat = fs.lstatSync(file);
    parts.push(`${stat.ino}:${stat.size}:${stat.mtimeMs}`);
  } catch { parts.push('-'); }
  return parts.join('|');
}

/** Abre, valida permissões e decifra só quando o payload gravado ou a chave
 * mudaram desde a última leitura.
 * @param {any} ctx */
function loadSettings(ctx) {
  const stamp = fingerprint(ctx);
  if (ctx.loaded?.stamp === stamp) return ctx.loaded.entry;
  let entry = null;
  if (temSegredo(ctx.dir, 'mercado-livre', 'settings')) {
    const key = encryptionKey(ctx.dir, false);
    try {
      const value = createTokenStore(ctx.dir, key, 'settings').read();
      validateMercadoLivreOptions(value);
      const signature = crypto.createHash('sha256').update(JSON.stringify(value) + key).digest('hex');
      entry = { value, key, signature };
    } catch { throw new Error('MELI_STORAGE_ERROR'); }
  }
  ctx.loaded = { stamp, entry };
  return entry;
}

/** @param {any} ctx */
function readSettings(ctx) { return loadSettings(ctx)?.value ?? null; }

/** @param {any} ctx */
function publicSettings(ctx) {
  const value = readSettings(ctx);
  return { configured: Boolean(value), editable: true,
    clientId: value?.clientId || '', redirectUri: value?.redirectUri || '', secretConfigured: Boolean(value?.clientSecret) };
}

/** @param {any} ctx */
function configuredService(ctx) {
  const entry = loadSettings(ctx);
  if (!entry) return null;
  if (!ctx.cached || entry.signature !== ctx.signature) {
    const store = createTokenStore(ctx.dir, entry.key);
    ctx.cached = createMercadoLivre({ ...entry.value, store });
    ctx.signature = entry.signature;
  }
  return ctx.cached;
}

/** Descarta o serviço e as leituras em memória; a próxima chamada recria tudo do disco.
 * @param {any} ctx */
function discardCache(ctx) {
  ctx.cached = null;
  ctx.signature = '';
  ctx.loaded = null;
}

/** @param {any} ctx @param {any} body */
async function saveSettings(ctx, body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)
      || Object.keys(body).some(key => !['clientId', 'clientSecret', 'redirectUri'].includes(key))
      || typeof body.clientId !== 'string' || typeof body.clientSecret !== 'string'
      || typeof body.redirectUri !== 'string' || body.clientSecret.length > 8192) throw new Error('MELI_CONFIG_INVALID');
  const old = readSettings(ctx);
  const value = { clientId: body.clientId.trim(), clientSecret: body.clientSecret,
    redirectUri: body.redirectUri.trim() };
  if (!value.clientSecret && old?.clientId === value.clientId) value.clientSecret = old.clientSecret;
  validateMercadoLivreOptions(value);
  if (JSON.stringify(old) === JSON.stringify(value)) return publicSettings(ctx);
  const key = encryptionKey(ctx.dir, true);
  try {
    if (ctx.cached) await ctx.cached.retire();
    createTokenStore(ctx.dir, key).clear();
    createTokenStore(ctx.dir, key, 'settings').write(value);
  } finally { discardCache(ctx); }
  return publicSettings(ctx);
}

/** Recuperação explícita: descarta a conexão do banco único e a chave, após
 * drenar operações antigas. Os arquivos legados ficam onde estão (não são
 * apagados por código).
 * @param {any} ctx */
async function resetSettings(ctx) {
  try {
    if (ctx.cached) await ctx.cached.retire();
    try { fs.unlinkSync(path.join(ctx.dir, 'mercado-livre.key')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    limparConexao(ctx.dir, 'mercado-livre');
  } catch { throw new Error('MELI_STORAGE_ERROR'); }
  finally { discardCache(ctx); }
  return publicSettings(ctx);
}

module.exports = { createSettingsManager };
