'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const M = require('../web/mcp-config-model.js');
const { createLocaleContext } = require('../lib/i18n.js');

const NOW = Date.parse('2026-11-16T12:00:00.000Z');
const ON = { enabled: true, resource: 'https://financas.exemplo.com/mcp', reason: null };
const CLIENTS = [
  { clientId: 'c1', name: 'Claude', authorizedAt: '2026-11-16T08:00:00.000Z', lastUsedAt: '2026-11-16T10:00:00.000Z' },
  { clientId: 'c2', name: 'ChatGPT', authorizedAt: '2026-11-10T08:00:00.000Z', lastUsedAt: '2026-11-13T12:00:00.000Z' },
];

test('ligado: mostra a URL do conector, o botão copiar e o link do passo a passo', () => {
  const html = M.statusHtml(ON);
  assert.match(html, /Ligado/);
  assert.match(html, /https:\/\/financas\.exemplo\.com\/mcp/);
  assert.match(html, /data-mcp="copy"/);
  assert.match(html, /MCP\.md/);
});

test('ligado: a URL do quadro é a que a API devolve (pode ser a própria do conector)', () => {
  const html = M.statusHtml({ enabled: true, resource: 'https://mcp.exemplo.com/mcp', reason: null });
  assert.match(html, /https:\/\/mcp\.exemplo\.com\/mcp/);
  assert.doesNotMatch(html, /financas\.exemplo\.com/);
});

test('desligado: diz o motivo e não mostra URL nem botão copiar', () => {
  /** @type {[string, RegExp][]} */
  const casos = [['off', /desligado/i], ['publicUrl', /https:\/\//], ['demo', /demonstração/]];
  for (const [reason, texto] of casos) {
    const html = M.statusHtml({ enabled: false, resource: null, reason });
    assert.match(html, /Desligado/);
    assert.match(html, texto, reason);
    assert.doesNotMatch(html, /data-mcp="copy"/, reason);
  }
});

test('autorizados: nome, data, último uso relativo e botão revogar com o id do cliente', () => {
  const html = M.clientsHtml(CLIENTS, NOW);
  assert.match(html, /Claude/);
  assert.match(html, /16\/11\/2026/);
  assert.match(html, /último uso há 2 horas/);
  assert.match(html, /último uso há 3 dias/);
  assert.match(html, /data-mcp="revoke" data-client-id="c1"/);
});

test('autorizados: nome longo e markup no nome saem escapados', () => {
  const html = M.clientsHtml([{ ...CLIENTS[0], name: '<img src=x onerror=1>' + 'N'.repeat(80) }], NOW);
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /&lt;img/);
});

test('autorizados: lista vazia explica como conectar', () => {
  const html = M.clientsHtml([], NOW);
  assert.match(html, /Nenhum assistente autorizado/);
  assert.doesNotMatch(html, /data-mcp="revoke"/);
});

test('registro: linhas com data, cliente, ferramenta, ok/erro e duração; vazio tem texto próprio', () => {
  const html = M.logHtml([
    { at: '2026-11-16T11:00:00.000Z', client: 'c1', clientName: 'Claude', tool: 'agregar', ok: true, ms: 12 },
    { at: '2026-11-16T10:00:00.000Z', client: 'c9', clientName: '', tool: 'insights', ok: false, ms: 1500 },
  ]);
  assert.match(html, /agregar/);
  assert.match(html, /12 ms/);
  assert.match(html, /1,5 s/);
  assert.match(html, /mcp-log-ok/);
  assert.match(html, /mcp-log-error/);
  assert.match(M.logHtml([]), /Nenhum acesso registrado/);
});

test('em inglês: rótulos, data e tempo relativo seguem o idioma', () => {
  const en = M.createForLocale(createLocaleContext('en'));
  assert.match(en.statusHtml(ON), /On/);
  assert.match(en.clientsHtml(CLIENTS, NOW), /last used 2 hours ago/);
  assert.match(en.clientsHtml([], NOW), /No assistants authorized/);
});
