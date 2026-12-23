'use strict';
require('./_setup');

/**
 * Seção "Captura pelo iPhone" da Configuração: estado vazio, com um token e um
 * cartão, e cheio (vários tokens, cartões e fila), nas larguras reais do
 * produto. As capturas só são gravadas com CAPTURA_CAPTURE_DIR definido — a
 * suíte não deixa PNG no repositório.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { comPagina, abrirAba } = require('./_configuracao-harness.js');

const CONTAS = [{ id: 'id-cef', rotulo: 'Conta Corrente A' }, { id: 'id-casa', rotulo: 'Imóvel' }, { id: 'id-inv', rotulo: 'Investimentos' }];
const LARGURAS = [360, 390, 412, 440, 1440];

const VAZIO = { tokens: [], cartoes: [], pendentes: [], contas: CONTAS };
const MEIO = {
  tokens: [{ id: 't1', label: 'iPhone do dia a dia', createdAt: '2026-09-01T12:00:00.000Z', lastUsedAt: '2026-09-20T12:00:00.000Z', revokedAt: null }],
  cartoes: [{ cartao: 'Cartão Roxo', contaId: 'id-cef', contaNome: 'Conta Corrente A', createdAt: '2026-09-02T12:00:00.000Z' }],
  pendentes: [],
  contas: CONTAS,
};
const CHEIO = {
  tokens: [
    { id: 't1', label: 'iPhone do dia a dia', createdAt: '2026-09-01T12:00:00.000Z', lastUsedAt: '2026-09-20T12:00:00.000Z', revokedAt: null },
    { id: 't2', label: 'iPhone antigo', createdAt: '2026-08-01T12:00:00.000Z', lastUsedAt: null, revokedAt: null },
    { id: 't3', label: 'iPhone do trabalho', createdAt: '2026-07-01T12:00:00.000Z', lastUsedAt: '2026-09-10T09:30:00.000Z', revokedAt: null },
  ],
  cartoes: [
    { cartao: 'Cartão Roxo', contaId: 'id-cef', contaNome: 'Conta Corrente A', createdAt: '2026-09-02T12:00:00.000Z' },
    { cartao: 'Cartão Inter', contaId: 'id-casa', contaNome: 'Casa', createdAt: '2026-09-03T12:00:00.000Z' },
    { cartao: 'Apple Card', contaId: 'id-inv', contaNome: 'Investimentos', createdAt: '2026-09-04T12:00:00.000Z' },
  ],
  pendentes: [
    { id: 'p1', valor: -1234, estabelecimento: 'Padaria do Bairro', cartao: 'Cartão Roxo', nome: 'Ana',
      dia: '2026-09-19', recebidoEm: '2026-09-20T15:00:00.000Z', motivo: 'cartao-sem-mapeamento' },
    { id: 'p2', valor: -189900, estabelecimento: 'Loja de eletrônicos com nome comprido', cartao: 'Cartão Inter', nome: 'Ana',
      dia: '2026-09-18', recebidoEm: '2026-09-19T15:00:00.000Z', motivo: 'data-futura' },
    { id: 'p3', valor: -123456789, estabelecimento: 'Concessionária', cartao: 'Apple Card', nome: '',
      dia: null, recebidoEm: '2026-09-20T15:00:00.000Z', motivo: 'data-ausente' },
    { id: 'p4', valor: -4590, estabelecimento: 'Farmácia', cartao: 'Cartão Roxo', nome: 'Ana',
      dia: '2026-08-01', recebidoEm: '2026-09-20T15:00:00.000Z', motivo: 'data-antiga' },
  ],
  contas: CONTAS,
};

async function abrirCaptura(page) {
  await abrirAba(page, 'Automação');
  await page.locator('#cfg-captura-panel').waitFor({ state: 'visible' });
  await page.locator('[data-q="captura"] h3').first().waitFor({ state: 'visible' });
}

test('a seção aparece na aba Automação com os três campos do schema', async () => {
  await comPagina(async page => {
    await abrirAba(page, 'Automação');
    const cartao = page.locator('[data-q="captura"]');
    assert.equal(await cartao.count(), 1);
    assert.match(await cartao.textContent(), /Receber compras do Apple Pay\?/);
    assert.equal(await page.locator('[data-path="captura.valorMax"]').count(), 1);
    assert.equal(await page.locator('[data-path="captura.diasSemPar"]').count(), 1);
    assert.equal(await page.locator('[data-path="captura.atalhoUrl"]').count(), 1);
    assert.match(await page.locator('#cfg-captura-panel').textContent(), /Aparelhos/);
  }, { captura: VAZIO });
});

test('estado vazio orienta sem inventar dado', async () => {
  await comPagina(async page => {
    await abrirCaptura(page);
    const texto = await page.locator('#cfg-captura-panel').textContent();
    assert.match(texto, /Nenhum token/);
    assert.match(texto, /Nenhum cartão mapeado/);
    assert.match(texto, /Nada a classificar/);
    assert.match(texto, /Como montar o Atalho/);
    assert.match(texto, /Limitações/);
    assert.equal(await page.locator('#cfg-captura-token').count(), 0);
  }, { captura: VAZIO });
});

test('painel oferece o download do Atalho pronto acima do guia', async () => {
  await comPagina(async page => {
    await abrirCaptura(page);
    const link = page.locator('#cfg-captura-panel a[href="/atalhos/actualplus-captura.shortcut"]');
    assert.equal(await link.count(), 1);
    assert.match(await link.textContent(), /Baixar Atalho pronto/);
    const texto = await page.locator('#cfg-captura-panel').textContent();
    assert.match(texto, /Adicionar Atalho/);
    assert.match(texto, /Qualquer Cartão/);
    const baixar = await link.boundingBox();
    const guia = await page.locator('#cfg-captura-panel details.cfg-captura-steps').boundingBox();
    assert.ok(baixar && guia && baixar.y < guia.y, 'o botão de download fica acima do guia');
  }, { captura: VAZIO });
});

test('instruções do Atalho nascem recolhidas e a escolha do usuário volta no re-render', async () => {
  await comPagina(async page => {
    await abrirCaptura(page);
    const guia = page.locator('#cfg-captura-panel details.cfg-captura-steps');
    assert.equal(await guia.evaluate(el => /** @type {HTMLDetailsElement} */ (el).open), false);
    await guia.locator('> summary').click();
    await page.waitForFunction(() => /** @type {any} */ (window).Dobras.get('configuracao.atalho-passos') === true);
    await page.evaluate(() => {
      const el = document.querySelector('#cfg-captura-panel details.cfg-captura-steps');
      el.outerHTML = el.outerHTML.replace(' open=""', '');
    });
    await page.waitForFunction(() => /** @type {HTMLDetailsElement} */ (document.querySelector('#cfg-captura-panel details.cfg-captura-steps')).open);
  }, { captura: VAZIO });
});

test('guia mostra a variável de cada campo e a URL com botão de copiar', async () => {
  await comPagina(async page => {
    await abrirCaptura(page);
    const texto = await page.locator('#cfg-captura-panel').textContent();
    assert.match(texto, /Entrada do Atalho → propriedade de valor \(provável Valor\/Amount\)/);
    assert.match(texto, /Entrada do Atalho → propriedade do favorecido \(provável Estabelecimento\/Merchant\)/);
    assert.match(texto, /Entrada do Atalho → propriedade do cartão \(provável Cartão\/Card\)/);
    assert.match(texto, /Data Atual → Formatar Data → ISO 8601/);
    assert.match(texto, /Novo Atalho/);
    assert.match(texto, /Carteira/);
    assert.match(texto, /resultados/);
    assert.match(texto, /Authorization: Bearer SEU_TOKEN/);
    assert.equal(await page.locator('[data-captura="copy-value"]').count(), 2);
    assert.match(await page.locator('#cfg-captura-url').textContent(), /\/api\/captura$/);
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async text => { /** @type {any} */ (window).__copied = text; } },
      });
    });
    await page.locator('details.cfg-captura-steps > summary').click();
    await page.click('[data-copy-target="#cfg-captura-url"]');
    await page.waitForFunction(() => /Copiado/.test(
      document.querySelector('[data-captura-feedback]')?.textContent || ''));
    assert.match(await page.evaluate(() => /** @type {any} */ (window).__copied), /\/api\/captura$/);
  }, { captura: VAZIO });
});

test('atalho pronto aparece só quando o link do iCloud está no estado', async () => {
  await comPagina(async page => {
    await abrirCaptura(page);
    assert.equal(await page.locator('#cfg-captura-panel').getByText('Instalar Atalho pronto').count(), 0);
  }, { captura: VAZIO });

  const link = 'https://www.icloud.com/shortcuts/AbC_-123';
  await comPagina(async page => {
    await abrirCaptura(page);
    const botao = page.locator(`#cfg-captura-panel a[href="${link}"]`);
    assert.equal(await botao.count(), 1);
    assert.match(await botao.textContent(), /Instalar Atalho pronto/);
    assert.match(await page.locator('#cfg-captura-panel').textContent(), /Perguntas de Importação/);
  }, { captura: { ...VAZIO, atalhoUrl: link } });
});

test('link do menu abre a aba Automação já no painel da captura', async () => {
  await comPagina(async page => {
    await page.locator('#cfg-captura-panel').waitFor({ state: 'visible' });
    assert.match(await page.locator('[data-aba="automacao"]').getAttribute('class'), /viewtab--on/);
    assert.match(await page.locator('#cfg-captura-panel').textContent(), /Aparelhos/);
  }, { captura: VAZIO, url: 'http://actual.test/configuracao?aba=automacao#cfg-captura-panel' });
});

test('Configuração não tem mais o atalho para a captura e o painel segue na aba Automação', async () => {
  await comPagina(async page => {
    await page.locator('#cfg-tabs').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#cfg-captura-shortcut, [data-cfg-captura-link]').count(), 0);
    assert.equal(await page.locator('#cfg-captura-panel').count(), 0);
    await abrirAba(page, 'Automação');
    await page.locator('#cfg-captura-panel').waitFor({ state: 'visible' });
  }, { captura: VAZIO, url: 'http://actual.test/configuracao' });
});

test('criar token mostra o texto em claro uma vez e a lista passa a ter o rótulo', async () => {
  await comPagina(async page => {
    await abrirCaptura(page);
    await page.fill('[data-token-label]', 'iPhone da cozinha');
    await page.click('[data-captura="create-token"]');
    await page.locator('#cfg-captura-token').waitFor({ state: 'visible' });
    assert.match(await page.inputValue('#cfg-captura-token'), /^cp_teste_/);
    assert.match(await page.locator('#cfg-captura-panel').textContent(), /iPhone da cozinha/);
    const criado = await page.evaluate(() => /** @type {any} */ (window).__capturaCalls
      .find(c => c.url.endsWith('/tokens')));
    assert.deepEqual(criado.body, { label: 'iPhone da cozinha' });
    await page.click('[data-captura="dismiss-token"]');
    assert.equal(await page.locator('#cfg-captura-token').count(), 0);
  }, { captura: VAZIO });
});

test('revogar pede confirmação, chama a API e remove da lista', async () => {
  await comPagina(async page => {
    await abrirCaptura(page);
    await page.click('[data-captura="revoke"]');
    await page.waitForFunction(() => /** @type {any} */ (window).__confirmBodies.length > 0);
    const pergunta = await page.evaluate(() => /** @type {any} */ (window).__confirmBodies[0].text);
    assert.match(pergunta, /iPhone do dia a dia/);
    assert.doesNotMatch(await page.locator('#cfg-captura-panel').textContent(), /iPhone do dia a dia/);
    assert.equal(await page.evaluate(() => /** @type {any} */ (window).__capturaCalls.some(c => c.url.endsWith('/tokens/revoke'))), true);
  }, { captura: MEIO });
});

test('mapear cartão grava a conta escolhida e remover apaga o vínculo', async () => {
  await comPagina(async page => {
    await abrirCaptura(page);
    await page.fill('[data-captura-card]', 'Cartão Inter');
    await page.selectOption('[data-captura-account]', 'id-casa');
    await page.click('[data-captura="map"]');
    await page.waitForFunction(() => /** @type {any} */ (window).__capturaCalls.some(c => c.url.endsWith('/cartoes')));
    assert.match(await page.locator('#cfg-captura-panel').textContent(), /Cartão Inter/);
    await page.locator('[data-captura="remove-card"]').first().click();
    await page.waitForFunction(() => /** @type {any} */ (window).__capturaCalls.filter(c => c.url.endsWith('/cartoes')).length >= 2);
    const chamadas = await page.evaluate(() => /** @type {any} */ (window).__capturaCalls.filter(c => c.url.endsWith('/cartoes')));
    assert.deepEqual(chamadas[1].body, { cartao: 'Cartão Roxo', contaId: '' });
  }, { captura: MEIO });
});

test('item "a classificar" é lançado com a conta escolhida e sai da fila', async () => {
  await comPagina(async page => {
    await abrirCaptura(page);
    await page.selectOption('[data-pending-id="p1"] [data-pending-account]', 'id-cef');
    await page.click('[data-pending-id="p1"] [data-captura="launch"]');
    await page.waitForFunction(() => /** @type {any} */ (window).__capturaCalls.some(c => c.url.endsWith('/pendentes/lancar')));
    assert.equal(await page.locator('[data-pending-id="p1"]').count(), 0);
    assert.match(await page.locator('#cfg-captura-panel').textContent(), /Lançada/);
    const chamada = await page.evaluate(() => /** @type {any} */ (window).__capturaCalls.find(c => c.url.endsWith('/pendentes/lancar')));
    assert.deepEqual(chamada.body, { id: 'p1', contaId: 'id-cef', mapear: true });
  }, { captura: CHEIO });
});

test('valor alto mostra o exato no tooltip e o compacto na linha', async () => {
  await comPagina(async page => {
    await abrirCaptura(page);
    const valor = page.locator('[data-pending-id="p3"] [data-tooltip]');
    assert.match(await valor.getAttribute('data-tooltip'), /1\.234\.567,89/);
    assert.match(await valor.textContent(), /1,2\s?mi/);
  }, { captura: CHEIO });
});

test('vazio, meio e cheio não rolam na horizontal em 360/390/412/440/1440', async () => {
  const destino = process.env.CAPTURA_CAPTURE_DIR;
  if (destino) fs.mkdirSync(destino, { recursive: true });
  const estados = [['vazio', VAZIO], ['meio', MEIO], ['cheio', CHEIO]];
  for (const [nome, estado] of estados) {
    for (const width of LARGURAS) {
      await comPagina(async page => {
        await abrirCaptura(page);
        const caixa = await page.locator('[data-q="captura"]').boundingBox();
        assert.ok(caixa && caixa.width <= width, `${nome} ${width}: cartão mais largo que a tela`);
        const estouro = await page.evaluate(() => {
          const painel = document.querySelector('#cfg-captura-panel');
          if (!painel) return null;
          const caixa = painel.getBoundingClientRect();
          return caixa.right > document.documentElement.clientWidth + 1;
        });
        assert.equal(estouro, false, `${nome} ${width}: painel passou da borda`);
        if (destino) {
          await page.locator('[data-q="captura"]').screenshot({
            path: path.join(destino, `captura-${nome}-${width}.png`),
          });
        }
      }, { captura: estado }, { width, height: 900 });
    }
  }
});
