'use strict';
require('./_setup');

// /configuracao no navegador: Próximos passos e a barra de salvar.
const { test } = require('node:test');
const assert   = require('node:assert/strict');
const { launchShared } = require('./_browser-pool.js');
const { IPHONE_VIEWPORT } = require('../tools/screenshots/viewports.js');
const { comSegredos, renderConfig, abrirAba, abrirConexao, abrirMaisOpcoes, comPagina } = require('./_configuracao-harness.js');

// ─── Próximos passos ─────────────────────────────────────────────────────────

const NEXT_STEPS_FIXTURE = {
  items: [
    { id: 'receita-recorrente', facts: {} },
    { id: 'fixos', facts: {} },
    { id: 'gasto-livre', facts: {} },
    { id: 'aporte-reserva', facts: { categoryResolved: false, schedulePresent: false } },
    { id: 'aporte-investimentos', facts: { categoryResolved: true, schedulePresent: false } },
    { id: 'folga-envelope', facts: {} },
  ],
  dismissed: [],
  actualUrl: 'https://actual.test',
};

test('Próximos passos: seis itens acesos renderizam seis linhas pendentes', async () => {
  await comPagina(async page => {
    assert.equal(await page.locator('#cfg-steps').isVisible(), true);
    assert.equal(await page.locator('#cfg-steps .cfg-step:not(.cfg-step--dismissed)').count(), 6);
  }, { nextSteps: NEXT_STEPS_FIXTURE });
});

test('Próximos passos: sem item nenhum a seção fica oculta', async () => {
  await comPagina(async page => {
    assert.equal(await page.locator('#cfg-steps').isVisible(), false);
  }, { nextSteps: { items: [], dismissed: [], actualUrl: 'https://actual.test' } });
});

test('Próximos passos: sem orçamento legível (nextSteps null) a seção fica oculta', async () => {
  await comPagina(async page => {
    assert.equal(await page.locator('#cfg-steps').isVisible(), false);
  }, { nextSteps: null });
});

test('Próximos passos: com setupNeeded a seção fica oculta mesmo com itens', async () => {
  const quebrada = comSegredos();
  quebrada.actual.serverUrl = '';
  await comPagina(async page => {
    assert.equal(await page.locator('#cfg-setup').isVisible(), true);
    assert.equal(await page.locator('#cfg-steps').isVisible(), false);
  }, { parametros: quebrada, nextSteps: NEXT_STEPS_FIXTURE });
});

test('Ir para o campo troca de aba, foca o campo e preserva o que foi digitado na aba atual', async () => {
  await comPagina(async page => {
    // Aba corrente diferente do destino, com edição não salva.
    await abrirConexao(page, 'llm');
    await page.waitForFunction(() => document.querySelectorAll('[data-path="llm.anthropic.model"] option').length > 2);
    await page.locator('[data-path="llm.anthropic.model"]').selectOption('claude-sonnet-5');

    await page.locator('[data-step-id="fixos"] [data-step-goto]').click();

    assert.equal(await page.locator('[data-aba="contas"]').getAttribute('aria-pressed'), 'true');
    // O quadro de pilares responde pelos dois caminhos.
    const focado = await page.evaluate(() => document.activeElement?.getAttribute('data-focus-for'));
    assert.match(focado || '', /categorias\.fixos/);

    await abrirConexao(page, 'llm');
    assert.equal(await page.inputValue('[data-path="llm.anthropic.model"]'), 'claude-sonnet-5');
  }, { nextSteps: NEXT_STEPS_FIXTURE });
});

test('Ir para o campo, no item de aporte com categoria resolvida, abre o Actual Budget', async () => {
  await comPagina(async page => {
    const item = page.locator('[data-step-id="aporte-investimentos"]');
    assert.equal(await item.locator('[data-step-goto]').count(), 0);
    const link = item.locator('a.btn');
    assert.equal(await link.getAttribute('href'), 'https://actual.test');
    assert.equal(await link.getAttribute('target'), '_blank');
  }, { nextSteps: NEXT_STEPS_FIXTURE });
});

test('Dispensar chama o POST com dismissed:true e move o item para "N dispensados", sem acender a barra', async () => {
  await comPagina(async page => {
    await page.locator('[data-step-id="fixos"] [data-step-dismiss]').click();
    await page.locator('[data-step-id="fixos"][data-step-dismiss]').waitFor({ state: 'detached' }).catch(() => {});
    await page.getByText('1 dispensado').waitFor({ state: 'visible' });

    const chamadas = await page.evaluate(() => /** @type {any} */ (window).__nextStepDismissCalls);
    assert.deepEqual(chamadas, [{ id: 'fixos', dismissed: true }]);
    assert.equal(await page.locator('#cfg-steps .cfg-step:not(.cfg-step--dismissed)').count(), 5);
    assert.equal(await page.locator('#cfg-steps .cfg-step--dismissed').count(), 1);
    assert.equal(await page.locator('#cfg-actions').isVisible(), false);
  }, { nextSteps: NEXT_STEPS_FIXTURE });
});

test('Reativar chama o POST com dismissed:false e devolve o item para pendente', async () => {
  await comPagina(async page => {
    await page.locator('.cfg-steps-dismissed summary').click();
    await page.locator('[data-step-id="gasto-livre"] [data-step-reactivate]').click();
    await page.getByText('1 dispensado').waitFor({ state: 'detached' }).catch(() => {});

    const chamadas = await page.evaluate(() => /** @type {any} */ (window).__nextStepDismissCalls);
    assert.deepEqual(chamadas, [{ id: 'gasto-livre', dismissed: false }]);
    assert.equal(await page.locator('#cfg-steps .cfg-step:not(.cfg-step--dismissed)').count(), 6);
    assert.equal(await page.locator('#cfg-steps .cfg-steps-dismissed').count(), 0);
  }, { nextSteps: { ...NEXT_STEPS_FIXTURE, dismissed: ['gasto-livre'] } });
});

test('Ir para o campo de um ajuste avançado abre Mais opções e foca o campo', async () => {
  await comPagina(async (page) => {
    await page.locator('[data-step-id="folga-envelope"] [data-step-goto]').click();
    assert.equal(await page.locator('[data-options="envelope"][open]').count(), 1);
    const focado = await page.evaluate(() => document.activeElement?.getAttribute('data-path'));
    assert.equal(focado, 'categorias.envelopeDiario');
  }, { nextSteps: NEXT_STEPS_FIXTURE });
});

// WebKit (o motor do iPhone), no molde de plano-browser.test.js: sem o
// binário, o teste se declara pulado em vez de falhar.
test('Próximos passos: nenhuma linha vaza no iPhone (390×844, WebKit)', async t => {
  const { webkit } = require('playwright');
  try {
    await (await launchShared(webkit, { headless: true })).close();
  } catch {
    t.skip('WebKit indisponível (npx playwright install webkit && sudo npx playwright install-deps)');
    return;
  }
  const browser = await launchShared(webkit, { headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: IPHONE_VIEWPORT, hasTouch: true });
  await renderConfig(page, { nextSteps: NEXT_STEPS_FIXTURE });
  const vazando = await page.evaluate(() =>
    document.documentElement.scrollWidth > document.documentElement.clientWidth);
  assert.equal(vazando, false, 'a seção Próximos passos rola na horizontal a 390px');
});

// A barra de ação é sticky no fim da página, e a navegação do telefone flutua
// por cima do mesmo canto: sem reservar a altura dela, Salvar fica embaixo.
for (const viewport of [IPHONE_VIEWPORT, { width: 320, height: 568 }]) {
  test(`Salvar fica acima da navegação do telefone (${viewport.width}×${viewport.height}, WebKit)`, async t => {
    const { webkit } = require('playwright');
    try {
      await (await launchShared(webkit, { headless: true })).close();
    } catch {
      t.skip('WebKit indisponível (npx playwright install webkit && sudo npx playwright install-deps)');
      return;
    }
    const browser = await launchShared(webkit, { headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport, hasTouch: true, isMobile: true });
    await renderConfig(page);
    const { renderChrome } = require('../daemon/chrome');
    const shell = renderChrome({ pageKey: 'configuracao', title: 'Configuração', scripts: [], content: '' });
    const pick = re => /** @type {RegExpMatchArray} */ (shell.match(re))[0];
    // O harness não tem o <head> do shell; sem a meta viewport o WebKit móvel
    // diagrama a 980px e a navegação do telefone nem aparece.
    await page.evaluate(([metaHtml, navHtml]) => {
      document.head.insertAdjacentHTML('beforeend', metaHtml);
      document.body.classList.add('db-body');
      document.body.insertAdjacentHTML('beforeend', navHtml);
    }, [pick(/<meta name="viewport"[^>]*>/), pick(/<nav class="mobile-tabbar[\s\S]*?<\/nav>/)]);
    assert.equal(await page.evaluate(() => innerWidth), viewport.width);
    await abrirConexao(page, 'actual');
    await page.fill('[data-path="actual.budgetName"]', 'Orçamento móvel');
    await page.locator('[data-path="actual.budgetName"]').blur();

    const save = await page.locator('#cfg-save').boundingBox();
    const navBox = await page.locator('.mobile-tabbar').boundingBox();
    assert.ok(save && navBox);
    assert.ok(save.y + save.height <= navBox.y, 'Salvar fica encoberto pela navegação do telefone');
    assert.ok(save.x >= 0 && save.x + save.width <= viewport.width, 'Salvar sai da tela na horizontal');
    assert.ok(save.height >= 44, 'alvo de toque de Salvar abaixo de 44px');

    await page.locator('#cfg-save').tap({ timeout: 3000 });
    await page.waitForFunction(() => /** @type {any} */ (window).__puts.length === 1);
    assert.equal(await page.evaluate(() => /** @type {any} */ (window).__puts[0].actual.budgetName),
      'Orçamento móvel');
  });
}

// ─── Estado ──────────────────────────────────────────────────────────────────

test('a barra de ação só aparece quando há o que salvar', async () => {
  await comPagina(async (page) => {
    await abrirConexao(page, 'actual');
    assert.equal(await page.locator('#cfg-actions').isVisible(), false);
    await page.fill('[data-path="actual.budgetName"]', 'Meu Orçamento');
    assert.equal(await page.locator('#cfg-actions').isVisible(), true);
    assert.match(await page.locator('#cfg-actions-info').textContent(), /1 alteração/);

    await page.click('#cfg-reset');
    assert.equal(await page.locator('#cfg-actions').isVisible(), false);
  });
});

test('config incompleta abre com o banner de ticks pausados e o erro no campo', async () => {
  const quebrada = comSegredos();
  quebrada.actual.serverUrl = '';
  await comPagina(async (page) => {
    assert.equal(await page.locator('#cfg-setup').isVisible(), true);
    assert.match(await page.locator('#cfg-setup').textContent(), /ticks estão pausados/i);

    // A aba com erro ganha marca: o campo pode estar fora da vista.
    assert.equal(await page.locator('#cfg-tabs .viewtab:has-text("Conexões") .cfg-tab-bad').count(), 1);
    await abrirConexao(page, 'actual');
    // A `.cfg-row` inteira, não o wrapper do input: a mensagem de erro é irmã
    // do wrapper, não filha dele.
    const campo = page.locator('.cfg-row:has([data-path="actual.serverUrl"])');
    assert.match(await campo.textContent(), /obrigatório/i);
    assert.equal(await campo.evaluate(el => el.classList.contains('cfg-row--bad')), true);
  }, { parametros: quebrada });
});

test('sem orçamento legível a página abre, avisa e vira campo livre', async () => {
  await comPagina(async (page) => {
    await abrirAba(page, 'Contas e categorias');
    assert.equal(await page.locator('#cfg-sources-warn').isVisible(), true);
    assert.equal(await page.locator('datalist').count(), 0);
    // Sem catálogo não há o que escolher: aporte e salário voltam a ser texto.
    assert.equal(await page.locator('input[data-path="categorias.reserva"]').count(), 1);
    assert.equal(await page.locator('textarea[data-path="categorias.receitaRecorrente"]').count(), 1);
    // O formulário continua utilizável — é ele que conserta a conexão.
    await abrirConexao(page, 'actual');
    assert.equal(await page.locator('[data-path="actual.serverUrl"]').count(), 1);
  }, { sources: { ok: true, available: false, accounts: [], categories: [], groups: [] } });
});

test('com orçamento legível os campos ganham escolha em vez de digitação', async () => {
  await comPagina(async (page) => {
    await abrirAba(page, 'Contas e categorias');
    assert.equal(await page.locator('#cfg-sources-warn').isVisible(), false);
    assert.equal(await page.locator('select[data-path="categorias.reserva"]').count(), 1, 'aporte sem seletor');
    assert.equal(await page.locator('[data-chiplist="categorias.receitaRecorrente"]').count(), 1, 'salário sem chips');
    await abrirMaisOpcoes(page, 'categorias.transferencia');
    assert.ok(await page.locator('datalist').count() > 0, 'nenhum datalist montado no Avançado');
  });
});
