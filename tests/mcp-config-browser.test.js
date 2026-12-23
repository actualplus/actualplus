'use strict';
require('./_setup');

/**
 * Quadro "Assistentes externos (MCP)" na aba Sistema da Configuração: desligado,
 * sem URL pública, sem autorizados, com um e com vários (nomes longos), registro
 * vazio e cheio, nas larguras reais do produto. As capturas só são gravadas com
 * MCP_CAPTURE_DIR definido — a suíte não deixa PNG no repositório.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { comPagina, abrirAba } = require('./_configuracao-harness.js');

const LARGURAS = [360, 390, 412, 440, 1440];
const iso = horasAtras => new Date(Date.now() - horasAtras * 3_600_000).toISOString();
const ON = { ok: true, enabled: true, resource: 'https://financas.exemplo.com/mcp', reason: null };
const UM = [{ clientId: 'c1', name: 'Claude', authorizedAt: iso(30), lastUsedAt: iso(2) }];
const VARIOS = [
  ...UM,
  { clientId: 'c2', name: 'ChatGPT', authorizedAt: iso(24 * 6), lastUsedAt: iso(24 * 3) },
  { clientId: 'c3', name: 'Assistente de pesquisa financeira pessoal com nome extremamente comprido da Acme Corporation Internacional',
    authorizedAt: iso(24 * 40), lastUsedAt: iso(24 * 20) },
];
const REGISTRO = Array.from({ length: 12 }, (_, i) => ({
  at: iso(i + 1), client: 'c1', clientName: i % 5 === 4 ? '' : 'Claude',
  tool: i % 3 === 0 ? 'comparar_periodos' : 'buscar_transacoes', ok: i % 4 !== 3, ms: i === 2 ? 1840 : 20 + i * 7,
}));

const CENARIOS = {
  'desligado': { status: { ok: true, enabled: false, resource: null, reason: 'off' } },
  'sem-url-publica': { status: { ok: true, enabled: false, resource: null, reason: 'publicUrl' } },
  'vazio': { status: ON },
  'um': { status: ON, clients: UM, entries: REGISTRO.slice(0, 2) },
  'cheio': { status: ON, clients: VARIOS, entries: REGISTRO },
};

async function abrirSistema(page) {
  await abrirAba(page, 'Sistema');
  await page.locator('#cfg-mcp-panel [data-mcp-log]').waitFor({ state: 'attached' });
}

test('desligado mostra o motivo e nenhuma URL; sem URL pública explica o que informar', async () => {
  await comPagina(async page => {
    await abrirSistema(page);
    const texto = await page.locator('#cfg-mcp-panel').textContent();
    assert.match(texto, /Desligado/);
    assert.equal(await page.locator('[data-mcp="copy"]').count(), 0);
    assert.equal(await page.locator('[data-mcp-reason="off"]').count(), 1);
  }, { mcp: CENARIOS.desligado });
  await comPagina(async page => {
    await abrirSistema(page);
    assert.match(await page.locator('[data-mcp-reason="publicUrl"]').textContent(), /https:\/\//);
  }, { mcp: CENARIOS['sem-url-publica'] });
});

test('sem autorizados: mostra a URL, o estado vazio e o registro vazio', async () => {
  await comPagina(async page => {
    await abrirSistema(page);
    const painel = page.locator('#cfg-mcp-panel');
    assert.match(await painel.locator('#cfg-mcp-url').textContent(), /financas\.exemplo\.com\/mcp$/);
    assert.match(await painel.textContent(), /Nenhum assistente autorizado/);
    await painel.locator('[data-mcp-log] summary').click();
    assert.match(await painel.locator('[data-mcp-log]').textContent(), /Nenhum acesso registrado/);
  }, { mcp: CENARIOS.vazio });
});

test('revogar pede confirmação, chama a API e atualiza a lista sem recarregar', async () => {
  await comPagina(async page => {
    await abrirSistema(page);
    await page.evaluate(() => { /** @type {any} */ (window).__confirmAnswer = false; });
    await page.locator('[data-mcp="revoke"][data-client-id="c2"]').click();
    assert.equal(await page.locator('.cfg-mcp-row').count(), 3, 'recusar a confirmação não revoga');
    assert.equal(await page.evaluate(() => /** @type {any} */ (window).__mcpCalls.filter(c => c.url.endsWith('/revoke')).length), 0);

    await page.evaluate(() => { /** @type {any} */ (window).__confirmAnswer = true; });
    await page.locator('[data-mcp="revoke"][data-client-id="c2"]').click();
    await page.locator('.cfg-mcp-row').nth(1).waitFor({ state: 'visible' });
    await page.waitForFunction(() => document.querySelectorAll('.cfg-mcp-row').length === 2);
    assert.match(await page.locator('[data-mcp-feedback]').textContent(), /Acesso de ChatGPT revogado/);
    const chamadas = await page.evaluate(() => /** @type {any} */ (window).__mcpCalls.filter(c => c.url.endsWith('/revoke')));
    assert.deepEqual(chamadas.map(c => c.body), [{ clientId: 'c2' }]);
    assert.doesNotMatch(await page.locator('.cfg-mcp-list').textContent(), /ChatGPT/);
  }, { mcp: CENARIOS.cheio });
});

test('registro cheio mostra data, cliente, ferramenta, ok/erro e duração', async () => {
  await comPagina(async page => {
    await abrirSistema(page);
    await page.locator('[data-mcp-log] summary').click();
    assert.equal(await page.locator('.cfg-mcp-log tbody tr').count(), 12);
    const texto = await page.locator('.cfg-mcp-log').textContent();
    assert.match(texto, /buscar_transacoes/);
    assert.match(texto, /1,8 s/);
    assert.equal(await page.locator('.mcp-log-error').count(), 3);
  }, { mcp: CENARIOS.cheio });
});

const chamadasRegistro = page => page.evaluate(
  () => /** @type {any} */ (window).__mcpCalls.filter(c => c.url.includes('/log')).length);

test('abrir o registro busca uma vez, sem recriar o details; fechar e abrir busca mais uma', async () => {
  await comPagina(async page => {
    await abrirSistema(page);
    await page.waitForFunction(() => /** @type {any} */ (window).__mcpCalls.some(c => c.url.includes('/log')));
    const base = await chamadasRegistro(page);
    await page.evaluate(() => { document.querySelector('[data-mcp-log]').setAttribute('data-marca', 'original'); });
    await page.locator('[data-mcp-log] summary').click();
    await page.waitForTimeout(2000);
    assert.equal(await chamadasRegistro(page) - base, 1, 'abrir busca exatamente uma vez');
    assert.equal(await page.locator('[data-mcp-log]').getAttribute('data-marca'), 'original', 'details não é recriado');
    assert.equal(await page.locator('.cfg-mcp-log tbody tr').count(), 12);
    await page.locator('[data-mcp-log] summary').click();
    await page.locator('[data-mcp-log] summary').click();
    await page.waitForTimeout(1000);
    assert.equal(await chamadasRegistro(page) - base, 2, 'fechar e abrir busca mais uma vez');
  }, { mcp: CENARIOS.cheio });
});

test('revogar com o registro aberto mantém o details e não refaz a busca do registro', async () => {
  await comPagina(async page => {
    await abrirSistema(page);
    await page.locator('[data-mcp-log] summary').click();
    await page.waitForTimeout(500);
    await page.evaluate(() => { document.querySelector('[data-mcp-log]').setAttribute('data-marca', 'original'); /** @type {any} */ (window).__confirmAnswer = true; });
    const antes = await chamadasRegistro(page);
    await page.locator('[data-mcp="revoke"][data-client-id="c2"]').click();
    await page.waitForFunction(() => document.querySelectorAll('.cfg-mcp-row').length === 2);
    await page.waitForTimeout(1500);
    assert.equal(await page.locator('[data-mcp-log]').getAttribute('data-marca'), 'original');
    assert.equal(await page.locator('[data-mcp-log]').evaluate(el => /** @type {HTMLDetailsElement} */ (el).open), true);
    assert.equal(await chamadasRegistro(page) - antes, 1, 'só a releitura da própria ação de revogar');
  }, { mcp: CENARIOS.cheio });
});

test('nenhum cenário rola na horizontal em 360/390/412/440/1440', async () => {
  const destino = process.env.MCP_CAPTURE_DIR;
  if (destino) fs.mkdirSync(destino, { recursive: true });
  for (const [nome, mcp] of Object.entries(CENARIOS)) {
    for (const width of LARGURAS) {
      await comPagina(async page => {
        await abrirSistema(page);
        await page.locator('#cfg-mcp-panel [data-mcp-log] summary').click();
        const estouro = await page.evaluate(() => {
          const limite = document.documentElement.clientWidth + 1;
          return document.documentElement.scrollWidth > limite
            || document.querySelector('[data-q="mcp"]').getBoundingClientRect().right > limite;
        });
        assert.equal(estouro, false, `${nome} ${width}: passou da borda`);
        if (destino) await page.locator('[data-q="mcp"]').screenshot({ path: path.join(destino, `mcp-${nome}-${width}.png`) });
      }, { mcp }, { width, height: 900 });
    }
  }
});
