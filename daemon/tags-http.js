'use strict';
// @ts-check
// Rotas da página de Tags. Leitura (catálogo e resumo) e gerenciamento do
// cadastro; nada aqui é ferramenta do MCP. Erros saem fechados, sem detalhe do
// banco nem da API do Actual.
const { warn, errMsg } = require('../lib/utils.js');

const STATUS = {
  invalid_request: 400,
  invalid_tag: 400,
  invalid_color: 400,
  invalid_description: 400,
  invalid_range: 422,
  duplicate_tag: 409,
  partial_write: 409,
  tag_changed: 409,
  not_found: 404,
  sdk_busy: 409,
  tick_in_progress: 409,
};

/** @param {URL} url @returns {{from?: string, to?: string} | {}} */
function periodOf(url) {
  const from = url.searchParams.get('from') || '';
  const to = url.searchParams.get('to') || '';
  return from && to ? { from, to } : {};
}

/** @param {unknown} body */
function plainBody(body) {
  return body !== null && typeof body === 'object' && !Array.isArray(body) ? body : null;
}

/** @param {unknown} body @param {string[]} allowed */
function extraKeys(body, allowed) {
  return Object.keys(/** @type {any} */ (body)).filter(key => !allowed.includes(key));
}

/**
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {URL} url
 * @param {{authed: (req: any, res: any) => boolean, json: Function, readJson: Function,
 *   service?: () => any, withWriteGate?: (res: any, operation: () => Promise<any>) => Promise<any>}} helpers
 */
async function handleTagsRequest(req, res, url, helpers) {
  const pathname = url.pathname;
  if (pathname !== '/api/tags' && !pathname.startsWith('/api/tags/')) return false;
  res.setHeader?.('Cache-Control', 'no-store');
  if (!helpers.authed(req, res)) { helpers.json(res, 401, { ok: false, error: 'unauthorized' }); return true; }

  const method = req.method;
  const readOnly = pathname === '/api/tags' || pathname === '/api/tags/resumo' || pathname === '/api/tags/contagem'
    || pathname === '/api/tags/cadastro';
  if (method === 'GET' && !readOnly) { helpers.json(res, 405, { ok: false, error: 'method_not_allowed' }); return true; }
  if (method === 'POST' && readOnly && pathname !== '/api/tags') {
    helpers.json(res, 405, { ok: false, error: 'method_not_allowed' }); return true;
  }
  if (!['GET', 'POST'].includes(method || '')) {
    helpers.json(res, 405, { ok: false, error: 'method_not_allowed' }); return true;
  }

  try {
    // Carregado na hora: o serviço usa o SDK do Actual e o motor do Pergunte.
    const service = (helpers.service || (() => require('./tags-service.js').tagsService()))();
    if (method === 'GET' && pathname === '/api/tags/cadastro') {
      helpers.json(res, 200, { ok: true, ...await service.cadastro() });
      return true;
    }
    if (method === 'GET' && pathname === '/api/tags') {
      const busca = (url.searchParams.get('busca') || '').slice(0, 100);
      const ocultas = url.searchParams.get('ocultas');
      const result = await service.catalogo({ ...periodOf(url), busca,
        incluirOcultas: ocultas === '1' || ocultas === 'true' });
      helpers.json(res, 200, { ok: true, ...result });
      return true;
    }
    if (method === 'GET' && pathname === '/api/tags/resumo') {
      const tag = url.searchParams.get('tag') || '';
      if (!tag.trim() || tag.length > 100) { helpers.json(res, 400, { ok: false, error: 'invalid_request' }); return true; }
      const result = await service.resumo({ ...periodOf(url), tag });
      helpers.json(res, 200, { ok: true, ...result });
      return true;
    }
    if (method === 'GET' && pathname === '/api/tags/contagem') {
      const tag = url.searchParams.get('tag') || '';
      if (!tag.trim() || tag.length > 100) { helpers.json(res, 400, { ok: false, error: 'invalid_request' }); return true; }
      const result = await service.contagem({ tag });
      helpers.json(res, 200, { ok: true, ...result });
      return true;
    }

    let body;
    try { body = await helpers.readJson(req); }
    catch { helpers.json(res, 400, { ok: false, error: 'invalid_request' }); return true; }
    const clean = plainBody(body);
    if (!clean) { helpers.json(res, 400, { ok: false, error: 'invalid_request' }); return true; }

    /** @type {{action: string, allowed: string[], run: (input: any) => Promise<any>}} */
    let action;
    if (pathname === '/api/tags') action = { action: 'criar', allowed: ['tag', 'color', 'description'], run: input => service.criar(input) };
    else if (pathname === '/api/tags/renomear') action = { action: 'renomear', allowed: ['id', 'nome'], run: input => service.renomear(input) };
    else if (pathname === '/api/tags/editar') action = { action: 'editar', allowed: ['id', 'color', 'description', 'hidden'], run: input => service.editar(input) };
    else if (pathname === '/api/tags/excluir') action = { action: 'excluir', allowed: ['id', 'tambemDasTransacoes'], run: input => service.excluir(input) };
    else { helpers.json(res, 404, { ok: false, error: 'not_found' }); return true; }

    if (extraKeys(clean, action.allowed).length) {
      helpers.json(res, 400, { ok: false, error: 'invalid_request' }); return true;
    }
    const operation = () => action.run(clean);
    const outcome = helpers.withWriteGate
      ? await helpers.withWriteGate(res, operation)
      : { ok: true, value: await operation() };
    if (!outcome || outcome.ok !== true) {
      helpers.json(res, outcome?.status || 409, { ok: false, error: outcome?.error || 'sdk_busy' });
      return true;
    }
    helpers.json(res, 200, { ok: true, ...outcome.value });
    return true;
  } catch (error) {
    const code = error?.code || error?.message;
    if (code && STATUS[code]) {
      /** @type {any} */
      const data = { ok: false, error: code };
      // Escrita parcial: a rota informa quantos lançamentos mudaram, sem expor
      // detalhe do banco. O cadastro da tag foi mantido.
      if (Number.isInteger(error?.alterados)) data.alterados = error.alterados;
      if (Number.isInteger(error?.falhas)) data.falhas = error.falhas;
      if (Number.isInteger(error?.restantes)) data.restantes = error.restantes;
      if (error?.syncPending === true) data.syncPending = true;
      helpers.json(res, STATUS[code], data);
    } else {
      warn(`⚠️  tags: ${errMsg(error)}`);
      helpers.json(res, 500, { ok: false, error: 'unavailable' });
    }
    return true;
  }
}

module.exports = { handleTagsRequest, STATUS };
