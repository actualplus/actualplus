'use strict';
require('./_setup');

// /configuracao no navegador: controles de mexer direto, cartões de conexão e o
// seletor de modelo de LLM.
const { test } = require('node:test');
const assert   = require('node:assert/strict');
const { launchShared } = require('./_browser-pool.js');
const { IPHONE_VIEWPORT } = require('../tools/screenshots/viewports.js');
const { comSegredos, renderConfig, LLM_ANTHROPIC, abrirAba, abrirConexao, abrirMaisOpcoes, comPagina, CATALOGO_PILARES } = require('./_configuracao-harness.js');

test('quadro de pilares: receita e transferência ficam fora, e o chip diz o pilar em texto', async () => {
  const p = comSegredos();
  p.categorias.fixos = ['🏠 Casa'];
  p.categorias.gastoLivre = [];
  await comPagina(async (page) => {
    await abrirAba(page, 'Contas e categorias');
    const grupos = await page.locator('.cfg-pgroup-name').allTextContents();
    assert.deepEqual(grupos.map(t => t.trim()), ['🏠 Casa', '🎉 Lazer']);
    const aluguel = page.locator('[data-pcat="c-aluguel"]');
    assert.match(await aluguel.getAttribute('aria-label'), /Aluguel: Fixos/);
    assert.match(await aluguel.getAttribute('data-tooltip'), /Fixos/);
    assert.match(await page.locator('[data-pcat="c-rest"]').getAttribute('aria-label'), /Outros/);
    // Abrir não é alterar.
    assert.equal(await page.locator('#cfg-actions').isVisible(), false);
  }, { parametros: p, sources: CATALOGO_PILARES });
});

test('quadro de pilares: um bloco por pilar, e o chip muda de bloco ao trocar de pilar', async () => {
  const p = comSegredos();
  p.categorias.fixos = ['🏠 Casa'];
  p.categorias.gastoLivre = [];
  await comPagina(async (page) => {
    await abrirAba(page, 'Contas e categorias');
    const blocos = await page.locator('.cfg-psec-hd').allTextContents();
    assert.deepEqual(blocos.map(t => t.replace(/\s+/g, ' ').trim()), ['Fixos2', 'Gasto livre0', 'Outros1']);
    assert.equal(await page.locator('.cfg-psec--fixos [data-pcat="c-luz"]').count(), 1);
    await page.click('[data-pcat="c-luz"]');
    assert.equal(await page.locator('.cfg-psec--gastoLivre [data-pcat="c-luz"]').count(), 1);
    // Casa ficou dividida: o nome do grupo aparece nos dois blocos, marcado como parte.
    assert.deepEqual((await page.locator('[data-pgroup="g-casa"]').allTextContents()).map(t => t.trim()),
      ['🏠 Casa · parte', '🏠 Casa · parte']);
  }, { parametros: p, sources: CATALOGO_PILARES });
});

test('quadro de pilares: mexer numa categoria de grupo marcado grava as categorias, sem sobreposição', async () => {
  const p = comSegredos();
  p.categorias.fixos = ['🏠 Casa'];
  p.categorias.gastoLivre = [];
  await comPagina(async (page) => {
    await abrirAba(page, 'Contas e categorias');
    await page.click('[data-pcat="c-luz"]');           // Fixos → Gasto livre
    assert.match(await page.locator('[data-pcat="c-luz"]').getAttribute('aria-label'), /Gasto livre/);
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-pcat')), 'c-luz');
    await page.click('[data-pgroup="g-lazer"]');       // grupo em Outros → Fixos
    await page.click('#cfg-save');
    await page.waitForFunction(() => /** @type {any} */ (window).__puts.length > 0);
    const enviado = await page.evaluate(() => /** @type {any} */ (window).__puts[0].categorias);
    assert.deepEqual(enviado.fixos, [
      { id: 'c-aluguel', rotulo: 'Aluguel', tipo: 'categoria' },
      { id: 'g-lazer', rotulo: '🎉 Lazer', tipo: 'grupo' },
    ]);
    assert.deepEqual(enviado.gastoLivre, [{ id: 'c-luz', rotulo: 'Luz', tipo: 'categoria' }]);
  }, { parametros: p, sources: CATALOGO_PILARES });
});

const CATALOGO_APORTE = {
  ...CATALOGO_PILARES,
  categories: [
    ...CATALOGO_PILARES.categories,
    { id: 'c-eco', name: '🛟 Economias', group: '🔄 Xfers' },
    { id: 'c-bonus', name: 'Bônus', group: '💰 Receitas' },
  ],
};

test('aporte: a categoria é um chip; abrir não altera, escolher grava a referência', async () => {
  const p = comSegredos();
  p.categorias.reserva = { id: 'c-eco', rotulo: 'Economias antigo', tipo: 'categoria' };  // renomeada no Actual
  p.categorias.investimento = '';
  await comPagina(async (page) => {
    await abrirAba(page, 'Contas e categorias');
    const reserva = page.locator('select[data-path="categorias.reserva"]');
    const inv = page.locator('select[data-path="categorias.investimento"]');
    assert.equal(await reserva.locator('option:checked').textContent(), '🛟 Economias', 'o chip mostra o nome vivo');
    assert.equal(await inv.locator('option:checked').textContent(), 'Escolher categoria');
    assert.match(await inv.getAttribute('class'), /cfg-chipsel--empty/);
    assert.equal(await page.locator('#cfg-actions').isVisible(), false, 'abrir alterou');
    await inv.selectOption({ label: '📈 Aportes' });
    assert.doesNotMatch(await inv.getAttribute('class'), /cfg-chipsel--empty/);
    await page.click('#cfg-save');
    await page.waitForFunction(() => /** @type {any} */ (window).__puts.length > 0);
    const enviado = await page.evaluate(() => /** @type {any} */ (window).__puts[0].categorias);
    assert.deepEqual(enviado.investimento, { id: 'c-inv', rotulo: '📈 Aportes', tipo: 'categoria' });
    assert.deepEqual(enviado.reserva, { id: 'c-eco', rotulo: 'Economias antigo', tipo: 'categoria' }, 'a gravada mudou sem ninguém tocar');
  }, { parametros: p, sources: CATALOGO_APORTE });
});

test('salário: chips com × e "+ categoria"; o default aparece tracejado e tirar o último grava nenhuma', async () => {
  const p = comSegredos();
  delete p.categorias.receitaRecorrente;
  await comPagina(async (page) => {
    await abrirAba(page, 'Contas e categorias');
    const lista = page.locator('[data-chiplist="categorias.receitaRecorrente"]');
    assert.equal(await lista.locator('.chip--dash').count(), 1, 'o default não aparece como padrão');
    assert.equal(await page.locator('#cfg-actions').isVisible(), false, 'abrir alterou');
    // Só categorias de receita no "+ categoria".
    const opcoes = await lista.locator('[data-chip-add] option').allTextContents();
    assert.deepEqual(opcoes, ['+ categoria', 'Salário', 'Bônus']);
    await lista.locator('[data-chip-add]').selectOption('Bônus');
    assert.deepEqual((await lista.locator('.chip').allTextContents()).map(t => t.replace('×', '').trim()),
      ['💼 Salário Líquido', 'Bônus'], 'acrescentar a partir do default perdeu o default');
    await lista.locator('[data-chip-del="💼 Salário Líquido"]').click();
    await lista.locator('[data-chip-del="Bônus"]').click();
    assert.match(await lista.textContent(), /Nenhuma/);
    await page.click('#cfg-save');
    await page.waitForFunction(() => /** @type {any} */ (window).__puts.length > 0);
    const enviado = await page.evaluate(() => /** @type {any} */ (window).__puts[0].categorias);
    assert.deepEqual(enviado.receitaRecorrente, [], 'lista esvaziada tem que gravar nenhuma, não voltar ao default');
  }, { parametros: p, sources: CATALOGO_APORTE });
});

test('quadro de pilares: sem o orçamento, volta a ser campo de lista', async () => {
  await comPagina(async (page) => {
    await abrirAba(page, 'Contas e categorias');
    assert.equal(await page.locator('.cfg-board').count(), 0);
    assert.equal(await page.locator('textarea[data-path="categorias.fixos"]').count(), 1);
  }, { sources: { ok: true, available: false, accounts: [], categories: [], groups: [] } });
});

test('slider: valor fora do passo não vira alteração, e mexer grava o valor do cursor', async () => {
  const p = comSegredos();
  p.plano.fixedRatioMax = 0.655;
  await comPagina(async (page) => {
    const saida = page.locator('[data-q="plano"] .cfg-slider-val').first();
    assert.equal(await saida.textContent(), '65,5%');
    assert.equal(await page.locator('#cfg-actions').isVisible(), false, 'slider parado acendeu a barra');

    const range = page.locator('[data-path="plano.guiltFreeRatioMax"]');
    await range.focus();
    await page.keyboard.press('ArrowRight');
    assert.equal(await page.locator('[data-q="plano"] .cfg-slider-val').nth(1).textContent(), '21%');
    await page.click('#cfg-save');
    await page.waitForFunction(() => /** @type {any} */ (window).__puts.length > 0);
    const plano = await page.evaluate(() => /** @type {any} */ (window).__puts[0].plano);
    assert.equal(plano.fixedRatioMax, 0.655, 'o valor fora do passo foi reescrito');
    assert.equal(plano.guiltFreeRatioMax, 0.21);
  }, { parametros: p });
});

test('pilares: o total acompanha o slider e acusa quando passa de 100%', async () => {
  const p = comSegredos();
  Object.assign(p.plano, { fixedRatioMax: 0.7, guiltFreeRatioMax: 0.2, investmentRatioMin: 0.05, savingsRatioMin: 0.05 });
  await comPagina(async (page) => {
    // Os quatro sliders de percentual e o total; a reserva em meses mora no cartão dela.
    assert.equal(await page.locator('[data-q="plano"] .cfg-range').count(), 4);
    assert.equal(await page.locator('[data-q="reserva"] [data-path="plano.reserveTargetMonths"]').count(), 1);
    const total = page.locator('[data-q="plano"] [data-pillar-sum]');
    assert.equal(await total.textContent(), 'Total: 100% da receita-base');
    assert.equal(await page.locator('[data-q="plano"] .cfg-pillar-sum--over').count(), 0);

    await page.locator('[data-path="plano.investmentRatioMin"]').focus();
    await page.keyboard.press('ArrowRight');
    assert.equal(await total.textContent(), 'Total: 101% da receita-base — passa de 100%');
    assert.equal(await page.locator('[data-q="plano"] .cfg-pillar-sum--over').count(), 1);

    await page.keyboard.press('ArrowLeft');
    assert.equal(await total.textContent(), 'Total: 100% da receita-base');

    // Rótulo e ícone ⓘ cabem numa linha: "Investimentos" + ícone quebrava o
    // ícone para baixo e o rótulo subia 6px em relação ao trilho.
    const desvios = await page.locator('[data-q="plano"] .cfg-row--slider').evaluateAll(linhas =>
      linhas.map(linha => {
        const rotulo = /** @type {Element} */ (linha.querySelector('.cfg-label')).getBoundingClientRect();
        const trilho = /** @type {Element} */ (linha.querySelector('.cfg-range')).getBoundingClientRect();
        return Math.abs((rotulo.top + rotulo.height / 2) - (trilho.top + trilho.height / 2));
      }));
    assert.ok(desvios.every(d => d < 2), `rótulo fora do eixo do trilho: ${desvios.map(Math.round)}`);
  }, { parametros: p }, { width: 1920, height: 1080 });
});

test('matriz de canais: as duas caixas valem both, nenhuma vale off', async () => {
  await comPagina(async (page) => {
    await abrirAba(page, 'Avisos');
    const caixa = (/** @type {string} */ path, /** @type {string} */ canal) =>
      page.locator(`[data-channel-path="${path}"][data-channel="${canal}"]`);
    assert.equal(await caixa('notify.errors', 'email').isChecked(), false);
    assert.equal(await caixa('notify.errors', 'pushover').isChecked(), true);
    assert.equal(await page.locator('#cfg-actions').isVisible(), false);

    await caixa('notify.errors', 'email').check();
    await caixa('notify.weekly', 'email').uncheck();
    await page.click('#cfg-save');
    await page.waitForFunction(() => /** @type {any} */ (window).__puts.length > 0);
    const notify = await page.evaluate(() => /** @type {any} */ (window).__puts[0].notify);
    assert.equal(notify.errors, 'both');
    assert.equal(notify.weekly, 'off');
    assert.equal(notify.morning, 'email', 'linha não tocada mudou');
  });
});

test('matriz de canais: relatório não oferece Pushover, só Falhas', async () => {
  await comPagina(async (page) => {
    await abrirAba(page, 'Avisos');
    const linhas = page.locator('.cfg-mx .dtable-row');
    assert.equal(await linhas.count(), 8);
    assert.equal(await page.locator('.cfg-mx [data-channel="pushover"]').count(), 1);
    assert.equal(await page.locator('[data-channel-path="notify.errors"][data-channel="pushover"]').count(), 1);
    assert.equal(await page.locator('.cfg-mx .cfg-mx-na').count(), 7);
  });
});

test('matriz de canais: relatório gravado com Pushover mostra o que o daemon entrega e não é reescrito', async () => {
  const p = comSegredos();
  p.notify.daily = 'both';
  p.notify.weekly = 'pushover';
  await comPagina(async (page) => {
    await abrirAba(page, 'Avisos');
    const email = (/** @type {string} */ path) =>
      page.locator(`[data-channel-path="${path}"][data-channel="email"]`);
    assert.equal(await email('notify.daily').isChecked(), true);
    assert.equal(await email('notify.weekly').isChecked(), false);
    await page.locator('[data-channel-path="notify.errors"][data-channel="email"]').check();
    await page.click('#cfg-save');
    await page.waitForFunction(() => /** @type {any} */ (window).__puts.length > 0);
    const notify = await page.evaluate(() => /** @type {any} */ (window).__puts[0].notify);
    assert.equal(notify.daily, 'both');
    assert.equal(notify.weekly, 'pushover');
  }, { parametros: p });
});

test('matriz de canais: canal inválido no arquivo não é reescrito só por abrir a aba', async () => {
  const p = comSegredos();
  p.notify.monthly = 'sms';
  await comPagina(async (page) => {
    await abrirAba(page, 'Avisos');
    await page.locator('[data-channel-path="notify.errors"][data-channel="email"]').check();
    await page.click('#cfg-save');
    await page.waitForFunction(() => /** @type {any} */ (window).__puts.length > 0);
    assert.equal(await page.evaluate(() => /** @type {any} */ (window).__puts[0].notify.monthly), 'sms');
  }, { parametros: p });
});

test('interruptor liga o modo apply de autotransferência', async () => {
  await comPagina(async (page) => {
    await abrirAba(page, 'Automação');
    const campo = page.locator('[data-path="autotransferencia.modo"]');
    assert.equal(await campo.getAttribute('type'), 'checkbox');
    assert.equal(await campo.isChecked(), false);
    await page.locator('.cfg-row:has([data-path="autotransferencia.modo"]) .cfg-switch-track').click();
    await page.click('#cfg-save');
    await page.waitForFunction(() => /** @type {any} */ (window).__puts.length > 0);
    assert.equal(await page.evaluate(() => /** @type {any} */ (window).__puts[0].autotransferencia.modo), 'apply');
  });
});

// ─── Cartões de conexão ──────────────────────────────────────────────────────

test('cartão de conexão: status e resumo à vista, credenciais só no Editar', async () => {
  await comPagina(async (page) => {
    await abrirAba(page, 'Conexões');
    const actual = page.locator('[data-q="actual"]');
    assert.match(await actual.locator('[data-conn-status]').textContent(), /test\.invalid/);
    assert.equal(await actual.locator('.sdot--ok').count(), 1);
    assert.equal(await page.locator('[data-path="actual.serverUrl"]').count(), 0, 'credencial à vista sem Editar');
    // Serviço sem nada configurado oferece "Configurar", não "Editar".
    await abrirAba(page, 'Avisos');
    assert.equal((await page.locator('[data-editar="email"]').textContent()).trim(), 'Configurar');
    await abrirAba(page, 'Conexões');

    const editar = page.locator('[data-editar="actual"]');
    assert.equal(await editar.getAttribute('aria-expanded'), 'false');
    await editar.click();
    assert.equal(await editar.getAttribute('aria-expanded'), 'true');
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-path')), 'actual.serverUrl');
    await page.fill('[data-path="actual.serverUrl"]', 'https://outro.local');

    // Fechar tira os campos do DOM, e o digitado sobrevive.
    await page.click('[data-editar="actual"]');
    assert.equal(await page.locator('[data-path="actual.serverUrl"]').count(), 0);
    await page.click('#cfg-save');
    await page.waitForFunction(() => /** @type {any} */ (window).__puts.length > 0);
    const enviado = await page.evaluate(() => /** @type {any} */ (window).__puts[0]);
    assert.equal(enviado.actual.serverUrl, 'https://outro.local');
    assert.equal(enviado.actual.password, await page.evaluate(() => /** @type {any} */ (window).__cfg.keepSentinel));
  });
});

// A CoinGecko funciona sem chave: o cartão diz se há chave gravada, e ela não
// entra na faixa de estado (sem chave não é conexão pedindo atenção).
test('cartão das criptomoedas: diz se há chave, e fica fora da faixa de estado', async () => {
  await comPagina(async (page) => {
    await abrirAba(page, 'Conexões');
    const cartao = page.locator('[data-q="coingecko"]');
    // Como nos outros cartões: a pergunta é o assunto, e a linha de baixo, o serviço.
    assert.equal((await cartao.locator('.cfg-q-title').textContent()).trim(), 'Quem cota as criptomoedas?');
    assert.equal((await cartao.locator('.cfg-conn-name').textContent()).trim(), 'CoinGecko');
    assert.equal((await cartao.locator('[data-conn-status]').textContent()).trim(), 'Sem chave');
    assert.equal(await cartao.locator('.sdot--off').count(), 1);
    assert.equal((await page.locator('[data-editar="coingecko"]').textContent()).trim(), 'Configurar');
    assert.equal(await page.locator('#cfg-state .svc-chip[data-svc="coingecko"]').count(), 0);
  });
  const comChave = { ...comSegredos(), coingecko: { apiKey: 'CG-chave-de-teste' } };
  await comPagina(async (page) => {
    await abrirAba(page, 'Conexões');
    const cartao = page.locator('[data-q="coingecko"]');
    assert.equal((await cartao.locator('[data-conn-status]').textContent()).trim(), 'Chave gravada');
    assert.equal(await cartao.locator('.sdot--ok').count(), 1);
    assert.equal((await page.locator('[data-editar="coingecko"]').textContent()).trim(), 'Editar');
    assert.ok(!(await page.content()).includes('CG-chave-de-teste'), 'a chave desceu para a página');
  }, { parametros: comChave });
});

test('cartão da IA sai de "verificando" quando a lista de modelos chega', async () => {
  await comPagina(async (page) => {
    await abrirAba(page, 'Conexões');
    const status = page.locator('[data-conn-status="llm"]');
    assert.match(await status.textContent(), /verificando/);
    await page.evaluate(() => /** @type {any} */ (window).__releaseLlm());
    await page.waitForFunction(() => !/verificando/.test(document.querySelector('[data-conn-status="llm"]')?.textContent || ''));
    assert.equal(await status.locator('.sdot--ok').count(), 1);
  }, { llmDeferred: true });
});

// ─── Modelo de LLM: lista viva, sem digitação ────────────────────────────────

test('modelo de LLM é um seletor com a lista da conta; escolher grava o id', async () => {
  await comPagina(async page => {
    await abrirConexao(page, 'llm');
    const campo = page.locator('[data-path="llm.anthropic.model"]');
    await page.waitForFunction(() => document.querySelectorAll('[data-path="llm.anthropic.model"] option').length > 2);
    assert.equal(await campo.evaluate(el => el.tagName), 'SELECT', 'sem campo de digitação');
    assert.deepEqual(await campo.locator('option').allTextContents(), [
      'Padrão — claude-opus-5-5', 'Claude Opus 5.5 · claude-opus-5-5',
      'Claude Sonnet 5 · claude-sonnet-5', 'Claude Haiku 4.5 · claude-haiku-4-5-20251001',
    ]);
    assert.equal(await campo.inputValue(), 'claude-haiku-4-5-20251001', 'o salvo vem marcado');
    assert.equal(await page.locator('[data-llm-field="llm.anthropic.model"] .cfg-note').count(), 0);

    await campo.selectOption('claude-opus-5-5');
    // O fallback é avançado: mora no Avançado, e a escolha acima sobrevive à troca.
    await abrirMaisOpcoes(page, 'llm.anthropic.fallbackModel');
    const fallback = page.locator('[data-path="llm.anthropic.fallbackModel"]');
    assert.equal(await fallback.inputValue(), '');
    assert.equal(await fallback.locator('option:checked').textContent(), '(nenhum)');

    await page.click('#cfg-save');
    await page.waitForFunction(() => /** @type {any} */ (window).__puts.length > 0);
    const enviado = await page.evaluate(() => /** @type {any} */ (window).__puts[0]);
    assert.equal(enviado.llm.anthropic.model, 'claude-opus-5-5');
  });
});

test('DeepSeek sem nada salvo: digitar a chave preenche a lista sem salvar e sem a chave voltar', async () => {
  const p = comSegredos();
  p.llm.deepseek = { apiKey: '', model: '', fallbackModel: '' };
  await comPagina(async page => {
    await abrirConexao(page, 'llm');
    await page.locator('[data-path="llm.provider"]').selectOption('deepseek');
    await page.locator('[data-llm-group="deepseek"]').waitFor();
    const caixa = page.locator('[data-llm-field="llm.deepseek.model"]');
    assert.match(await caixa.locator('.cfg-note').textContent(), /Salve a chave de API/);

    await page.fill('[data-path="llm.deepseek.apiKey"]', 'sk-digitada-na-tela');
    await page.waitForFunction(() =>
      document.querySelectorAll('[data-path="llm.deepseek.model"] option').length > 1);
    assert.equal(await page.locator('[data-path="llm.deepseek.model"]').inputValue(), '');
    assert.equal(await caixa.locator('.cfg-note').count(), 0, 'a lista chegou com a chave do formulário');

    const chamadas = await page.evaluate(() => /** @type {any} */ (window).__llmModelCalls);
    assert.ok(chamadas.some(c => c.provider === 'deepseek'
      && c.body?.llm?.deepseek?.apiKey === 'sk-digitada-na-tela'), JSON.stringify(chamadas));
    assert.equal(await page.evaluate(() => /** @type {any} */ (window).__puts.length), 0, 'não salvou');
    const texto = await page.evaluate(() => document.body.innerText);
    assert.equal(texto.includes('sk-digitada-na-tela'), false, 'a chave voltou para a página');
  }, { parametros: p,
    llmModels: {
      anthropic: { ok: true, available: true, models: LLM_ANTHROPIC },
      openai: { ok: true, available: false, models: [], error: 'Salve a chave de API para listar os modelos.' },
      deepseek: { ok: true, available: false, models: [], error: 'Salve a chave de API para listar os modelos.' },
      custom: { ok: true, available: true, models: [{ id: 'llama3', label: 'llama3' }] } },
    llmModelsDraft: {
      deepseek: { ok: true, available: true, models: [{ id: 'ds-chat', label: 'DeepSeek Chat' }] },
    } });
});

test('modelo salvo fora da lista aparece marcado, com aviso; lista indisponível mostra o motivo', async () => {
  const p = comSegredos();
  p.llm.anthropic.model = 'claude-opus-latest';
  p.llm.openai.model = 'gpt-4o-mini';
  p.llm.openai.apiKey = 'sk-oa';
  p.llm.backupProvider = 'openai';
  await comPagina(async page => {
    await abrirConexao(page, 'llm');
    const caixa = page.locator('[data-llm-field="llm.anthropic.model"]');
    await caixa.locator('.cfg-note--warn').waitFor();
    assert.equal(await page.locator('[data-path="llm.anthropic.model"]').inputValue(), 'claude-opus-latest');
    assert.match(await caixa.locator('option:checked').textContent(), /não disponível na conta/);

    const openai = page.locator('[data-llm-field="llm.openai.model"]');
    assert.equal(await page.locator('[data-path="llm.openai.model"]').inputValue(), 'gpt-4o-mini');
    assert.equal(await openai.locator('.cfg-note').textContent(), 'Salve a chave de API para listar os modelos.');
    assert.equal(await openai.locator('.cfg-note--warn').count(), 0, 'sem lista não se acusa o modelo');
  }, { parametros: p });
});

test('a lista chega depois e não apaga o que foi escolhido antes dela', async () => {
  await comPagina(async page => {
    await abrirConexao(page, 'llm');
    const campo = page.locator('[data-path="llm.anthropic.model"]');
    assert.match(await page.locator('[data-llm-field="llm.anthropic.model"] .cfg-note').textContent(), /Carregando/);
    await campo.selectOption('');
    await page.evaluate(() => /** @type {any} */ (window).__releaseLlm());
    await page.waitForFunction(() => document.querySelectorAll('[data-path="llm.anthropic.model"] option').length > 2);
    assert.equal(await campo.inputValue(), '', 'a escolha feita antes da lista sobreviveu');
  }, { llmDeferred: true });
});

test('seletor de modelo não vaza no iPhone (390×844, WebKit)', async t => {
  const { webkit } = require('playwright');
  try {
    await (await launchShared(webkit, { headless: true })).close();
  } catch {
    t.skip('WebKit indisponível (npx playwright install webkit && sudo npx playwright install-deps)');
    return;
  }
  const browser = await launchShared(webkit, { headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: IPHONE_VIEWPORT, hasTouch: true, isMobile: true });
  await renderConfig(page, { llmModels: {
    anthropic: { ok: true, available: true, models: [
      ...LLM_ANTHROPIC, { id: 'claude-modelo-com-nome-muito-comprido-2026', label: 'Claude Modelo Com Nome Muito Comprido' },
    ] },
    openai: { ok: true, available: false, models: [], error: 'OpenAI respondeu HTTP 401: Incorrect API key provided: sk-proj-xxxxxxxxxxxxxxxxxxxxxxxx' },
  } });
  await abrirConexao(page, 'llm');
  await page.waitForFunction(() => document.querySelectorAll('[data-path="llm.anthropic.model"] option').length > 2);
  const vazando = await page.evaluate(() =>
    document.documentElement.scrollWidth > document.documentElement.clientWidth);
  assert.equal(vazando, false, 'a aba Conexões rola na horizontal a 390px');
});


test('margem de segurança: valor manual desabilitado nas origens automáticas', async () => {
  const p = comSegredos();
  p.plano = { ...p.plano, safetyMargin: 15000, safetyMarginModo: 'manual' };
  await comPagina(async page => {
    await abrirAba(page, 'Plano');
    const mode = page.locator('[data-path="plano.safetyMarginModo"]');
    const value = page.locator('[data-path="plano.safetyMargin"]');
    assert.equal(await value.isEnabled(), true);
    const original = await value.inputValue();
    for (const automatic of ['agendado', 'media']) {
      await mode.selectOption(automatic);
      assert.equal(await value.isDisabled(), true);
      assert.equal(await value.inputValue(), original);
    }
    await mode.selectOption('manual');
    assert.equal(await value.isEnabled(), true);
    assert.equal(await value.inputValue(), original);
  }, { parametros: p });
});

// ─── Provedores de LLM: só os campos do escolhido, com o estado acompanhando ─

test('escolher o provedor mostra só os campos dele e o status acompanha sem recarregar', async () => {
  await comPagina(async page => {
    await abrirConexao(page, 'llm');
    assert.equal(await page.locator('[data-llm-group="anthropic"]').count(), 1);
    assert.equal(await page.locator('[data-llm-group="openai"]').count(), 0);
    const cargasAntes = await page.evaluate(() => /** @type {any} */ (window).__cfgGets || 0);

    await page.locator('[data-path="llm.provider"]').selectOption('deepseek');
    await page.locator('[data-llm-group="deepseek"]').waitFor();

    for (const outro of ['anthropic', 'openai', 'custom']) {
      assert.equal(await page.locator(`[data-llm-group="${outro}"]`).count(), 0, outro);
    }
    assert.equal(await page.locator('[data-path="llm.deepseek.apiKey"]').count(), 1);
    assert.equal(await page.locator('[data-path="llm.deepseek.model"]').count(), 1);
    assert.equal(await page.locator('[data-path="llm.anthropic.apiKey"]').count(), 0);

    // A escolha não recarrega a página: o mesmo documento continua, sem novo GET /api/config.
    assert.equal(await page.evaluate(() => /** @type {any} */ (window).__cfgGets || 0), cargasAntes);

    await page.waitForFunction(() => /DeepSeek/.test(
      document.querySelector('[data-conn-status="llm"]')?.textContent || ''));
    await page.waitForFunction(() => [...document.querySelectorAll('[data-path="llm.deepseek.model"] option')]
      .some(o => o.getAttribute('value') === 'ds-chat'), null, { timeout: 5000 });
  });
});

test('reserva escolhida mostra os campos dos dois provedores e o status de cada um', async () => {
  const p = comSegredos();
  p.llm.backupProvider = 'deepseek';
  p.llm.deepseek.apiKey = 'sk-ds';
  p.llm.deepseek.model = 'ds-chat';
  await comPagina(async page => {
    await abrirConexao(page, 'llm');
    for (const id of ['anthropic', 'deepseek']) {
      assert.equal(await page.locator(`[data-llm-group="${id}"]`).count(), 1, id);
    }
    assert.equal(await page.locator('[data-llm-group="openai"]').count(), 0);
    const status = page.locator('[data-conn-status="llm"]');
    await page.waitForFunction(() => /reserva DeepSeek/.test(
      document.querySelector('[data-conn-status="llm"]')?.textContent || ''), null, { timeout: 5000 });
    assert.match(await status.textContent(), /Anthropic/);
    assert.match(await status.textContent(), /reserva DeepSeek/);
  }, { parametros: p });
});

test('Customizado: campos próprios, modelo é texto com sugestão e o teste usa o que está na tela', async () => {
  await comPagina(async page => {
    await abrirConexao(page, 'llm');
    await page.locator('[data-path="llm.provider"]').selectOption('custom');
    await page.locator('[data-llm-group="custom"]').waitFor();

    assert.equal(await page.locator('[data-path="llm.custom.displayName"]').count(), 1);
    assert.equal(await page.locator('[data-path="llm.custom.baseUrl"]').count(), 1);
    assert.equal(await page.locator('[data-path="llm.custom.timeoutSec"]').count(), 1);
    const modelo = page.locator('[data-path="llm.custom.model"]');
    assert.equal(await modelo.evaluate(el => el.tagName), 'INPUT');
    assert.equal(await modelo.getAttribute('list'), 'cfg-f-llm-custom-model-opts');

    await page.fill('[data-path="llm.custom.baseUrl"]', 'http://localhost:11434/v1');
    await modelo.fill('llama3');
    await page.click('[data-llm-test]');
    await page.waitForFunction(() => /** @type {any} */ (window).__llmTests?.length > 0);
    const enviado = await page.evaluate(() => /** @type {any} */ (window).__llmTests[0]);
    assert.equal(enviado.provider, 'custom');
    assert.equal(enviado.llm.custom.baseUrl, 'http://localhost:11434/v1');
    assert.equal(enviado.llm.custom.model, 'llama3');
    await page.waitForFunction(() => /Conexão OK/.test(
      document.querySelector('[data-llm-test-result]')?.textContent || ''));
  });
});

test('teste de conexão com reserva: mostra o resultado de cada um e atualiza o status da IA', async () => {
  const p = comSegredos();
  p.llm.provider = 'anthropic';
  p.llm.backupProvider = 'deepseek';
  p.llm.anthropic.apiKey = 'sk-ant';
  p.llm.deepseek.apiKey = 'sk-ds';
  await comPagina(async page => {
    await abrirConexao(page, 'llm');
    await page.click('[data-llm-test]');
    await page.waitForFunction(() => document.querySelectorAll('[data-llm-test-item]').length === 2);
    const linhas = await page.locator('[data-llm-test-item]').allTextContents();
    assert.match(linhas[0], /Principal: .*Conexão OK com Anthropic/);
    assert.match(linhas[1], /Reserva: .*Chave inválida para DeepSeek/);
    const status = await page.locator('[data-conn-status="llm"]').textContent();
    assert.match(status, /Anthropic · Claude Opus 5\.5/);
    assert.match(status, /reserva DeepSeek: Chave inválida/);
    assert.match(await page.locator('[data-llm-test-result]').getAttribute('class'), /cfg-note--warn/);
  }, {
    parametros: p,
    llmTest: { ok: false, results: [
      { role: 'primary', provider: 'anthropic', providerName: 'Anthropic', model: 'claude-opus-5-5',
        ok: true, latencyMs: 12, message: 'Conexão OK com Anthropic · claude-opus-5-5 · 12 ms' },
      { role: 'backup', provider: 'deepseek', providerName: 'DeepSeek', model: 'ds-chat',
        ok: false, code: 'invalidKey', latencyMs: 8, message: 'Chave inválida para DeepSeek (HTTP 401).' },
    ] },
  });
});

// ─── A prova de conexão pertence à configuração que foi testada ──────────────

const PROVA_OPUS = { ok: true, results: [
  { role: 'primary', provider: 'anthropic', providerName: 'Anthropic', model: 'claude-opus-5-5',
    ok: true, latencyMs: 12, message: 'Conexão OK com Anthropic · claude-opus-5-5 · 12 ms' },
] };
const PROVA_CHAVE_INVALIDA = { ok: false, results: [
  { role: 'primary', provider: 'anthropic', providerName: 'Anthropic', model: 'claude-haiku-4-5-20251001',
    ok: false, code: 'invalidKey', latencyMs: 8, message: 'Chave inválida para Anthropic (HTTP 401).' },
] };

/** @param {import('playwright').Page} page */
async function esperarStatusIa(page, texto) {
  await page.waitForFunction(t => new RegExp(t).test(
    document.querySelector('[data-conn-status="llm"]')?.textContent || ''), texto);
}

/** @param {import('playwright').Page} page */
async function liberarTestePendente(page) {
  await page.evaluate(() => /** @type {any} */ (window).__releaseLlmTest());
  await page.waitForFunction(() => /** @type {any} */ (window).__llmTestResolved === 1);
  // Deixa o `then` do fetch terminar de aplicar (ou descartar) a resposta.
  await page.waitForTimeout(25);
}

test('testar o rascunho e descartar devolve o status ao modelo gravado', async () => {
  await comPagina(async page => {
    await abrirConexao(page, 'llm');
    await page.waitForFunction(() =>
      document.querySelectorAll('[data-path="llm.anthropic.model"] option').length > 2);
    await esperarStatusIa(page, 'Claude Haiku 4\\.5');

    await page.locator('[data-path="llm.anthropic.model"]').selectOption('claude-opus-5-5');
    await page.click('[data-llm-test]');
    await esperarStatusIa(page, 'Claude Opus 5\\.5');

    await page.click('#cfg-reset');
    await esperarStatusIa(page, 'Claude Haiku 4\\.5');
    assert.doesNotMatch(await page.locator('[data-conn-status="llm"]').textContent(), /Claude Opus 5\.5/);
  }, { llmTest: PROVA_OPUS });
});

test('testar um rascunho que falhou e descartar não deixa o erro no status', async () => {
  await comPagina(async page => {
    await abrirConexao(page, 'llm');
    await page.waitForFunction(() =>
      document.querySelectorAll('[data-path="llm.anthropic.model"] option').length > 2);
    await esperarStatusIa(page, 'Claude Haiku 4\\.5');

    await page.fill('[data-path="llm.anthropic.apiKey"]', 'sk-chave-invalida');
    await page.click('[data-llm-test]');
    await esperarStatusIa(page, 'Chave inválida para Anthropic');

    await page.click('#cfg-reset');
    await esperarStatusIa(page, 'Claude Haiku 4\\.5');
    assert.doesNotMatch(await page.locator('[data-conn-status="llm"]').textContent(), /Chave inválida/);
  }, { llmTest: PROVA_CHAVE_INVALIDA });
});

test('editar a credencial durante o teste pendente descarta a resposta antiga', async () => {
  await comPagina(async page => {
    await abrirConexao(page, 'llm');
    await page.waitForFunction(() =>
      document.querySelectorAll('[data-path="llm.anthropic.model"] option').length > 2);
    await esperarStatusIa(page, 'Claude Haiku 4\\.5');

    await page.fill('[data-path="llm.anthropic.apiKey"]', 'sk-rascunho-1');
    await page.click('[data-llm-test]');
    await page.waitForFunction(() => /** @type {any} */ (window).__llmTests?.length === 1);
    await page.fill('[data-path="llm.anthropic.apiKey"]', 'sk-rascunho-2');
    await liberarTestePendente(page);

    await esperarStatusIa(page, 'Claude Haiku 4\\.5');
    assert.doesNotMatch(await page.locator('[data-conn-status="llm"]').textContent(), /Claude Opus 5\.5/);
    assert.doesNotMatch(await page.locator('[data-llm-test-result]').textContent(), /Conexão OK/);
  }, { llmTestDeferred: true, llmTest: PROVA_OPUS });
});

test('descartar durante o teste pendente ignora a resposta', async () => {
  await comPagina(async page => {
    await abrirConexao(page, 'llm');
    await page.waitForFunction(() =>
      document.querySelectorAll('[data-path="llm.anthropic.model"] option').length > 2);
    await esperarStatusIa(page, 'Claude Haiku 4\\.5');

    await page.locator('[data-path="llm.anthropic.model"]').selectOption('claude-opus-5-5');
    await page.click('[data-llm-test]');
    await page.waitForFunction(() => /** @type {any} */ (window).__llmTests?.length === 1);
    await page.click('#cfg-reset');
    await liberarTestePendente(page);

    await esperarStatusIa(page, 'Claude Haiku 4\\.5');
    assert.doesNotMatch(await page.locator('[data-conn-status="llm"]').textContent(), /Claude Opus 5\.5/);
  }, { llmTestDeferred: true, llmTest: PROVA_OPUS });
});

test('recarregar durante o teste pendente não repovoa a prova', async () => {
  await comPagina(async page => {
    await abrirConexao(page, 'llm');
    await page.waitForFunction(() =>
      document.querySelectorAll('[data-path="llm.anthropic.model"] option').length > 2);
    await esperarStatusIa(page, 'Claude Haiku 4\\.5');
    const cargasAntes = await page.evaluate(() => /** @type {any} */ (window).__cfgGets || 0);

    await page.click('[data-llm-test]');
    await page.waitForFunction(() => /** @type {any} */ (window).__llmTests?.length === 1);
    await page.evaluate(() => /** @type {any} */ (window).__pullRefresh());
    await page.waitForFunction(n => /** @type {any} */ (window).__cfgGets > n, cargasAntes);
    await liberarTestePendente(page);

    await esperarStatusIa(page, 'Claude Haiku 4\\.5');
    assert.doesNotMatch(await page.locator('[data-conn-status="llm"]').textContent(), /Claude Opus 5\.5/);
  }, { llmTestDeferred: true, llmTest: PROVA_OPUS });
});

test('editar a reserva não apaga a prova já aceita do principal', async () => {
  const p = comSegredos();
  p.llm.provider = 'anthropic';
  p.llm.backupProvider = 'deepseek';
  p.llm.deepseek.apiKey = 'sk-ds';
  p.llm.deepseek.model = 'ds-chat';
  await comPagina(async page => {
    await abrirConexao(page, 'llm');
    await page.click('[data-llm-test]');
    await esperarStatusIa(page, 'Claude Opus 5\\.5');
    await esperarStatusIa(page, 'Chave inválida para DeepSeek');

    await page.fill('[data-path="llm.deepseek.apiKey"]', 'sk-ds-nova');
    await page.waitForFunction(() => !/Chave inválida para DeepSeek/.test(
      document.querySelector('[data-conn-status="llm"]')?.textContent || ''));

    const status = await page.locator('[data-conn-status="llm"]').textContent();
    assert.match(status, /Anthropic · Claude Opus 5\.5/, 'a prova do principal continua valendo');
    assert.match(status, /reserva DeepSeek: DeepSeek Chat/, 'a reserva voltou à lista de modelos');
  }, {
    parametros: p,
    llmTest: { ok: false, results: [
      { role: 'primary', provider: 'anthropic', providerName: 'Anthropic', model: 'claude-opus-5-5',
        ok: true, latencyMs: 12, message: 'Conexão OK com Anthropic · claude-opus-5-5 · 12 ms' },
      { role: 'backup', provider: 'deepseek', providerName: 'DeepSeek', model: 'ds-chat',
        ok: false, code: 'invalidKey', latencyMs: 8, message: 'Chave inválida para DeepSeek (HTTP 401).' },
    ] },
  });
});

test('Customizado inválido não salva: URL ftp mostra o erro no campo', async () => {
  await comPagina(async page => {
    await abrirConexao(page, 'llm');
    await page.locator('[data-path="llm.provider"]').selectOption('custom');
    await page.locator('[data-llm-group="custom"]').waitFor();
    await page.fill('[data-path="llm.custom.baseUrl"]', 'ftp://localhost/v1');
    await page.fill('[data-path="llm.custom.model"]', 'llama3');
    await page.click('#cfg-save');
    await page.waitForFunction(() => /http:\/\/ ou https:\/\//.test(
      document.querySelector('[data-path="llm.custom.baseUrl"]')
        ?.closest('.cfg-row')?.querySelector('.cfg-err')?.textContent || ''));
    assert.equal(await page.evaluate(() => /** @type {any} */ (window).__puts.length), 0, 'não salvou');
  });
});

// ─── URL inválida recusada pelo daemon (400) aparece para quem testou ────────

const URL_INVALIDA = {
  ok: false, code: 'invalidUrl', path: 'llm.openai.baseUrl',
  error: 'URL inválida: "http://api.openai.com/v1". Use http:// ou https://.',
};

/** Rascunho OpenAI com URL pública em http, que a validação do daemon recusa. */
function comOpenAiHttp() {
  const p = comSegredos();
  p.llm.provider = 'openai';
  p.llm.openai = { ...p.llm.openai, apiKey: 'sk-oa', baseUrl: 'http://api.openai.com/v1', model: 'gpt-4o-mini' };
  return p;
}

test('teste de conexão com URL inválida mostra o erro da validação, não a dica genérica', async () => {
  await comPagina(async page => {
    await abrirConexao(page, 'llm');
    await page.fill('[data-path="llm.openai.baseUrl"]', 'http://api.openai.com/v1');
    await page.click('[data-llm-test]');
    const resultado = page.locator('[data-llm-test-result]');
    await page.waitForFunction(() => /URL inválida/.test(
      document.querySelector('[data-llm-test-result]')?.textContent || ''));
    assert.match(await resultado.textContent(), /Use http:\/\/ ou https:\/\//);
    assert.doesNotMatch(await resultado.textContent(), /Testa o que está na tela/);
    assert.match(await resultado.getAttribute('class'), /cfg-note--warn/);
    assert.doesNotMatch(await resultado.getAttribute('class'), /cfg-note--ok/);
  }, { parametros: comOpenAiHttp(), llmTestError: { status: 400, body: URL_INVALIDA } });
});

test('lista de modelos com URL inválida mostra o motivo da validação no campo', async () => {
  await comPagina(async page => {
    await abrirConexao(page, 'llm');
    const caixa = page.locator('[data-llm-field="llm.openai.model"]');
    await page.waitForFunction(() => /URL inválida/.test(
      document.querySelector('[data-llm-field="llm.openai.model"] .cfg-note')?.textContent || ''));
    assert.match(await caixa.locator('.cfg-note').textContent(), /Use http:\/\/ ou https:\/\//);
    assert.doesNotMatch(await caixa.locator('.cfg-note').textContent(), /Não foi possível listar os modelos/);
  }, {
    parametros: comOpenAiHttp(),
    llmModelsError: { provider: 'openai', status: 400, body: URL_INVALIDA },
  });
});
