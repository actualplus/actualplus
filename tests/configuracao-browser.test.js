'use strict';
require('./_setup');

/**
 * A página /configuracao, com o CSS e os módulos de produção.
 *
 * O que estes arquivos provam que o teste de modelo não alcança: que o formulário
 * é de fato construído a partir do schema que o servidor manda, que o segredo
 * não chega ao campo, e que o documento enviado no PUT preserva o que o usuário
 * não tocou. O ciclo abrir→salvar sem digitar senha nenhuma é o caminho mais
 * percorrido da página, e é ele que apagaria toda credencial se a sentinela
 * falhasse.
 *
 * Este arquivo: estrutura, abas, Avançado e menu ⋯. Os demais temas ficam em
 * configuracao-{controles,busca,contas,proximos-passos,layout}-browser.test.js.
 */
const { test } = require('node:test');
const assert   = require('node:assert/strict');
const { comSegredos, abrirAba, abrirConexao, abrirMaisOpcoes, comPagina, CATALOGO_PILARES } = require('./_configuracao-harness.js');

// ─── Estrutura ───────────────────────────────────────────────────────────────

test('o formulário é construído do schema, com uma aba por intenção', async () => {
  await comPagina(async (page) => {
    const abas = await page.locator('#cfg-tabs .viewtab').allTextContents();
    assert.deepEqual(abas.map(t => t.trim()), ['Plano', 'Contas e categorias', 'Automação', 'Avisos', 'Conexões', 'Sistema']);
    // A primeira abre por padrão, e traz o que descreve o dinheiro — não a URL
    // do servidor.
    assert.equal(await page.locator('[data-path="plano.fixedRatioMax"]').inputValue(), '70');
    assert.equal(await page.locator('[data-path="actual.serverUrl"]').count(), 0);
    await abrirConexao(page, 'actual');
    assert.equal(await page.locator('[data-path="actual.serverUrl"]').inputValue(), 'https://test.invalid');
  });
});

test('trocar de aba troca os campos e preserva o que foi digitado', async () => {
  await comPagina(async (page) => {
    await abrirConexao(page, 'actual');
    await page.fill('[data-path="actual.serverUrl"]', 'https://novo.local');
    await abrirAba(page, 'Avisos');
    assert.equal(await page.locator('[data-path="actual.serverUrl"]').count(), 0, 'aba antiga saiu do DOM');
    assert.equal(await page.locator('[data-channel-path="notify.errors"]').count(), 2);

    // A aba que sai é desmontada: sem reler o formulário antes da troca, o que
    // o usuário digitou nela iria embora sem aviso.
    await abrirConexao(page, 'actual');
    assert.equal(await page.locator('[data-path="actual.serverUrl"]').inputValue(), 'https://novo.local');
  });
});

test('puxar para atualizar relê a configuração, mas não apaga alteração não salva', async () => {
  await comPagina(async (page) => {
    const gets = () => page.evaluate(() => /** @type {any} */ (window).__cfgGets);
    const pull = () => page.evaluate(() => /** @type {any} */ (window).__pullRefresh());

    const antes = await gets();
    await pull();
    assert.equal(await gets(), antes + 1, 'sem alteração, puxar relê o arquivo');

    await abrirConexao(page, 'actual');
    await page.fill('[data-path="actual.serverUrl"]', 'https://novo.local');
    await pull();
    assert.equal(await gets(), antes + 1, 'com alteração não salva, puxar não relê');
    assert.equal(await page.locator('[data-path="actual.serverUrl"]').inputValue(), 'https://novo.local');
    assert.equal(await page.locator('#cfg-actions').isVisible(), true);
  });
});

test('folga diária Envelope seleciona categorias por ID e preserva o rótulo vivo', async () => {
  const p = comSegredos();
  p.categorias.envelopeDiario = [{ id: 'c-food', rotulo: 'Nome antigo' }];
  await comPagina(async (page) => {
    await abrirMaisOpcoes(page, 'categorias.envelopeDiario');
    const campo = page.locator('[data-path="categorias.envelopeDiario"]');
    assert.equal(await campo.locator('option:checked').count(), 1);
    assert.equal(await campo.locator('option:checked').getAttribute('value'), 'c-food');
    assert.match(await campo.locator('option:checked').textContent(), /🏠 Moradia/);
    await campo.selectOption([]);
    await campo.selectOption('c-food');
    await page.click('#cfg-save');
    await page.waitForFunction(() => /** @type {any} */ (window).__puts.length > 0);
    const enviado = await page.evaluate(() => /** @type {any} */ (window).__puts[0]);
    assert.deepEqual(enviado.categorias.envelopeDiario, [{ id: 'c-food', rotulo: '🏠 Moradia' }]);
  }, { parametros: p, sources: {
    ok: true, available: true,
    accounts: [{ id: 'id-cef', name: 'Conta Corrente A' }],
    categories: [{ id: 'c-food', name: '🏠 Moradia', group: 'Fixos' }],
    groups: [],
  }});
});

// ─── Vistas: abas, Avançado e menu ⋯ ─────────────────────────────────────────

test('Mais opções abre e fecha no cartão, sem vista Avançado', async () => {
  await comPagina(async page => {
    assert.equal(await page.locator('.adv-head, [data-menu="avancado"]').count(), 0);
    const group = page.locator('[data-options="reserva"]');
    assert.equal(await group.getAttribute('open'), null);
    await group.locator('summary').click();
    assert.equal(await page.locator('[data-path="plano.savingsTarget"]').isVisible(), true);
    await group.locator('summary').click();
    assert.equal(await page.locator('[data-path="plano.savingsTarget"]').isVisible(), false);
  });
});

test('cartão da folga diária tem os campos à vista; R$ com milhar e pares com espaço', async () => {
  const p = comSegredos();
  p.plano = { ...p.plano, safetyMargin: 5000000, savingsTarget: 100000000 };
  p.forecast = { ...p.forecast, cadenceFollows: [{ category: 'Viagens de lazer', schedule: 'Férias' }] };
  await comPagina(async page => {
    await abrirAba(page, 'Plano');
    assert.equal(await page.locator('[data-options="folga"]').count(), 0, 'folga não fica só no Avançado');
    assert.equal(await page.locator('[data-q="folga"] [data-path="plano.safetyMarginModo"]').isVisible(), true);
    assert.equal(await page.locator('[data-path="plano.safetyMargin"]').inputValue(), '50.000,00');
    await abrirMaisOpcoes(page, 'plano.savingsTarget');
    assert.equal(await page.locator('[data-path="plano.savingsTarget"]').inputValue(), '1.000.000,00');
    await abrirMaisOpcoes(page, 'forecast.cadenceFollows');
    assert.equal(await page.locator('[data-path="forecast.cadenceFollows"]').inputValue(), 'Viagens de lazer: Férias');
  }, { parametros: p });
});

// A porta decide o TLS do envio (465 direto, qualquer outra STARTTLS obrigatório):
// mora no cartão do e-mail, ao lado do servidor, e não no Avançado.
test('Porta SMTP fica no Editar do cartão de e-mail, logo depois do servidor', async () => {
  await comPagina(async (page) => {
    await abrirConexao(page, 'email');
    const porta = page.locator('[data-path="email.smtpPort"]');
    assert.equal(await porta.isVisible(), true, 'a porta não aparece no Editar do e-mail');
    const ordem = await page.$$eval('[data-path^="email."]', els => els.map(el => el.getAttribute('data-path')));
    assert.equal(ordem[ordem.indexOf('email.smtpHost') + 1], 'email.smtpPort', `ordem: ${ordem.join(', ')}`);
    await abrirMaisOpcoes(page, 'email.from');
    assert.equal(await page.locator('[data-options="email"] [data-path="email.smtpPort"]').count(), 0, 'a porta não está no Avançado');
  });
});

test('Trocar de aba preserva o campo de Mais opções', async () => {
  await comPagina(async (page) => {
    await abrirMaisOpcoes(page, 'forecast.cadenceFollows');
    await page.fill('[data-path="forecast.cadenceFollows"]', 'Aluguel:Mensal');
    await abrirAba(page, 'Conexões');
    assert.equal(await page.locator('[data-aba="conexoes"]').getAttribute('aria-pressed'), 'true');
    await abrirMaisOpcoes(page, 'forecast.cadenceFollows');
    assert.equal(await page.inputValue('[data-path="forecast.cadenceFollows"]'), 'Aluguel: Mensal');
  });
});

test('menu ⋯ fecha com Esc e com clique fora', async () => {
  await comPagina(async (page) => {
    await page.click('#cfg-more');
    assert.equal(await page.locator('#cfg-menu').isVisible(), true);
    assert.equal(await page.locator('#cfg-more').getAttribute('aria-expanded'), 'true');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#cfg-menu').isVisible(), false);
    await page.click('#cfg-more');
    await page.click('#cfg-head .phead-month');
    assert.equal(await page.locator('#cfg-menu').isVisible(), false);
  });
});

test('Reiniciar o serviço pede confirmação e chama POST /api/restart', async () => {
  await comPagina(async (page) => {
    await page.click('#cfg-more');
    await page.click('[data-menu="restart"]');
    await page.waitForFunction(() => /** @type {any} */ (window).__restarts === 1);
    const corpo = await page.evaluate(() => /** @type {any} */ (window).__confirmBodies[0].text);
    assert.match(corpo, /um minuto/);
  });
});

test('campo avançado com erro aparece no cartão da aba, não só no Avançado', async () => {
  const p = comSegredos();
  p.actual.budgetName = '';
  p.actual.budgetId = '';
  await comPagina(async (page) => {
    await abrirConexao(page, 'actual');
    const linha = page.locator('[data-q="actual"] .cfg-row:has([data-path="actual.budgetId"])');
    assert.equal(await linha.count(), 1);
    assert.match(await linha.textContent(), /código de sincronização ou o nome/);
  }, { parametros: p });
});

test('a 1920px a grade tem duas colunas por linha e cartões largos ocupam a linha', async () => {
  await comPagina(async page => {
    await abrirAba(page, 'Contas e categorias');
    const columns = await page.locator('.cfg-cards').evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length);
    assert.equal(columns, 2);
    const grid = await page.locator('.cfg-cards').boundingBox();
    const accounts = await page.locator('[data-q="contas"]').boundingBox();
    const pillars = await page.locator('[data-q="pilares"]').boundingBox();
    assert.ok(grid && accounts && pillars);
    assert.ok(Math.abs(accounts.width - grid.width) < 1);
    assert.ok(pillars.y >= accounts.y + accounts.height);
    const revenue = await page.locator('[data-q="receita"]').boundingBox();
    const contribution = await page.locator('[data-q="aporte"]').boundingBox();
    assert.ok(revenue && contribution && Math.abs(revenue.y - contribution.y) < 1);
  }, { sources: CATALOGO_PILARES }, { width: 1920, height: 1080 });
});

test('conta fechada mostra só o nome e o papel; aberta, os campos', async () => {
  await comPagina(async (page) => {
    await abrirAba(page, 'Contas e categorias');
    const linha = page.locator('[data-conta-row]').first();
    assert.equal(await linha.getAttribute('open'), null, 'a linha nasce aberta');
    assert.equal(await linha.locator('.cfg-conta-nome').textContent(), 'Conta Corrente A');
    assert.equal(await linha.locator('[data-conta-chip]').textContent(), 'Conta corrente');
    assert.equal(await linha.locator('[data-conta-field="papel"]').isVisible(), false);
    await linha.locator('summary').click();
    assert.equal(await linha.locator('[data-conta-field="papel"]').isVisible(), true);
    // Trocar o papel troca o chip e esconde o cheque especial de quem não é corrente
    // (a Conta Corrente A tem limite gravado, então o bloco continua à vista).
    await linha.locator('[data-conta-field="papel"]').selectOption('cartao');
    assert.equal(await linha.locator('[data-conta-chip]').textContent(), 'Cartão');
    assert.equal(await linha.locator('[data-conta-cheque]').isVisible(), true);
    const casa = page.locator('[data-conta-row]').nth(1);
    await casa.locator('summary').click();
    assert.equal(await casa.locator('[data-conta-cheque]').isVisible(), false, 'patrimônio sem limite mostra cheque especial');
    await casa.locator('[data-conta-field="papel"]').selectOption('corrente');
    assert.equal(await casa.locator('[data-conta-cheque]').isVisible(), true);
  }, {}, { width: 1920, height: 1080 });
});

test('abrir e fechar as contas não gera alteração', async () => {
  await comPagina(async (page) => {
    await abrirAba(page, 'Contas e categorias');
    for (const sum of await page.locator('.cfg-conta-sum').all()) { await sum.click(); await sum.click(); }
    assert.equal(await page.locator('#cfg-actions').isVisible(), false);
  });
});

test('erro de uma conta abre a linha dela e fica nela', async () => {
  const p = comSegredos();
  p.contas[1].dividaId = 'loan-x';   // patrimônio com dívida vinculada: inválido
  await comPagina(async (page) => {
    await abrirAba(page, 'Contas e categorias');
    const linhas = page.locator('[data-conta-row]');
    assert.equal(await linhas.nth(0).getAttribute('open'), null);
    assert.equal(await linhas.nth(1).getAttribute('open'), '');
    assert.match(await linhas.nth(1).locator('.cfg-err').textContent(), /dividaId/);
    assert.equal(await linhas.nth(1).locator('.sdot--warn').count(), 1);
  }, { parametros: p });
});

test('margem de segurança: valor manual inválido não trava a origem automática', async () => {
  const p = comSegredos();
  p.plano = { ...p.plano, safetyMargin: 15000, safetyMarginModo: 'manual' };
  await comPagina(async (page) => {
    await abrirAba(page, 'Plano');
    const modo = page.locator('[data-path="plano.safetyMarginModo"]');
    const valor = page.locator('[data-path="plano.safetyMargin"]');
    const salvar = page.locator('#cfg-save');

    await valor.fill('não é número');
    assert.equal(await valor.getAttribute('aria-invalid'), 'true');
    assert.equal(await salvar.isDisabled(), true, 'valor manual inválido trava o Salvar');

    // O valor digitado deixa de valer quando a origem é automática: o erro
    // também sai, e o Salvar volta a liberar.
    await modo.selectOption('agendado');
    assert.equal(await valor.isDisabled(), true);
    assert.equal(await valor.getAttribute('aria-invalid'), 'false', 'o erro do campo desabilitado foi limpo');
    assert.equal(await page.locator('[id$="-number-error"]:visible').count(), 0, 'a nota do erro sumiu');
    assert.equal(await salvar.isDisabled(), false, 'a origem automática pode ser salva');

    // De volta à manual, o campo reabilita e volta a ser validado.
    await modo.selectOption('manual');
    assert.equal(await valor.isEnabled(), true);
    assert.equal(await valor.getAttribute('aria-invalid'), 'true', 'ao voltar para manual, o erro volta');
    assert.equal(await salvar.isDisabled(), true);

    await modo.selectOption('agendado');
    await page.click('#cfg-save');
    await page.waitForFunction(() => /** @type {any} */ (window).__puts.length > 0);
    const enviado = await page.evaluate(() => /** @type {any} */ (window).__puts[0]);
    assert.equal(enviado.plano.safetyMarginModo, 'agendado');
    assert.equal(enviado.plano.safetyMargin, 15000, 'o valor manual salvo antes não foi convertido nem apagado');
  }, { parametros: p });
});

test('a preferência de sarcasmo mora em Sistema, como cartão da grade', async () => {
  await comPagina(async (page) => {
    assert.equal(await page.locator('[data-q="sarcasmo"]').count(), 0,
      'Plano não carrega a preferência de apresentação');
    await abrirAba(page, 'Sistema');
    const cartao = page.locator('.cfg-cards[data-view="sistema"] > [data-q="sarcasmo"]');
    assert.equal(await cartao.count(), 1);
    assert.equal((await cartao.locator('.cfg-q-title').textContent()).trim(), 'Usar humor seco nos textos?');
    assert.equal(await cartao.locator('.cfg-row--switch').count(), 1);
    assert.equal(await cartao.locator('.cfg-note').count(), 0, 'a dica não se repete como nota');
  });
});

test('Sarcasmo começa desativado e envia a escolha sem perder alteração não salva', async () => {
  await comPagina(async (page) => {
    await abrirAba(page, 'Sistema');
    const chave = page.locator('[data-sarcasm]');
    assert.equal(await chave.count(), 1);
    assert.equal(await chave.getAttribute('type'), 'checkbox');
    assert.equal(await chave.isChecked(), false);
    assert.equal((await page.locator('label[for="cfg-sarcasm"]').textContent()).trim(), 'TARS');

    // Uma alteração pendente impede o reload: os dados digitados continuam lá.
    await abrirAba(page, 'Plano');
    await page.locator('input[data-path="plano.fixedRatioMax"]').evaluate(el => {
      /** @type {HTMLInputElement} */ (el).value = '65';
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await abrirAba(page, 'Sistema');
    await page.locator('[data-sarcasm] + .cfg-switch-track').click();
    await page.waitForFunction(() => /** @type {any} */ (window).__sarcasmCalls?.length === 1);
    assert.deepEqual(await page.evaluate(() => /** @type {any} */ (window).__sarcasmCalls[0]), { value: 'tars' });
    await abrirAba(page, 'Plano');
    assert.equal(await page.locator('input[data-path="plano.fixedRatioMax"]').inputValue(), '65',
      'a escolha de sarcasmo não pode descartar o formulário');
  });
});

test('sarcasmo adiado é aplicado ao salvar as edições pendentes', async () => {
  await comPagina(async (page) => {
    await page.locator('input[data-path="plano.fixedRatioMax"]').evaluate(el => {
      /** @type {HTMLInputElement} */ (el).value = '65';
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await abrirAba(page, 'Sistema');
    await page.locator('[data-sarcasm] + .cfg-switch-track').click();
    await page.waitForFunction(() => /** @type {any} */ (window).__sarcasmCalls?.length === 1);

    await page.click('#cfg-save');
    // Sem o reload, o save chamaria `_load()` e a SPA continuaria no modo antigo.
    await page.waitForURL(/__actualplus_fresh_shell=1/, { timeout: 15000 });
    assert.equal(new URL(page.url()).searchParams.get('__actualplus_fresh_shell'), '1');
  });
});

test('sarcasmo adiado é aplicado ao descartar as edições pendentes', async () => {
  await comPagina(async (page) => {
    await page.locator('input[data-path="plano.fixedRatioMax"]').evaluate(el => {
      /** @type {HTMLInputElement} */ (el).value = '65';
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await abrirAba(page, 'Sistema');
    await page.locator('[data-sarcasm] + .cfg-switch-track').click();
    await page.waitForFunction(() => /** @type {any} */ (window).__sarcasmCalls?.length === 1);

    await page.click('#cfg-reset');
    await page.waitForURL(/__actualplus_fresh_shell=1/, { timeout: 15000 });
    assert.equal(new URL(page.url()).searchParams.get('__actualplus_fresh_shell'), '1');
  });
});

test('com TARS gravado o interruptor abre ligado', async () => {
  await comPagina(async (page) => {
    await abrirAba(page, 'Sistema');
    assert.equal(await page.locator('[data-sarcasm]').isChecked(), true);
  }, { sarcasmo: 'tars' });
});

test('o aviso de versão nova vem ligado e desligar grava na hora', async () => {
  await comPagina(async (page) => {
    await abrirAba(page, 'Sistema');
    const interruptor = page.locator('[data-update-notice]');
    assert.equal(await interruptor.isChecked(), true);
    await page.locator('[data-update-notice] + .cfg-switch-track').click();
    await page.waitForFunction(() => /** @type {any} */ (window).__updateNoticeCalls?.length === 1);
    assert.deepEqual(await page.evaluate(() => /** @type {any} */ (window).__updateNoticeCalls),
      [{ value: false }]);
    await abrirAba(page, 'Automação');
    await abrirAba(page, 'Sistema');
    assert.equal(await interruptor.isChecked(), false);
  });
});

test('com o aviso desligado o interruptor abre desligado', async () => {
  await comPagina(async (page) => {
    await abrirAba(page, 'Sistema');
    assert.equal(await page.locator('[data-update-notice]').isChecked(), false);
  }, { avisarVersaoNova: false });
});

test('as contas novas do orçamento ficam no rodapé, com a contagem', async () => {
  await comPagina(async (page) => {
    await abrirAba(page, 'Contas e categorias');
    const rodape = page.locator('#cfg-pending');
    assert.equal(await rodape.locator('.cfg-pending-n').textContent(), '2 contas novas no orçamento');
    assert.equal(await page.getByText('Nubank Visa').isVisible(), false);
    await rodape.locator('summary').click();
    await page.locator('[data-pending-add="nova-visa"]').click();
    assert.equal(await rodape.locator('.cfg-pending-n').textContent(), '1 conta nova no orçamento');
    await page.locator('[data-pending-add="nova-conta"]').click();
    assert.equal(await page.locator('#cfg-pending').count(), 0, 'rodapé vazio continua na tela');
    assert.equal(await page.locator('#cfg-conta-add').count(), 0, 'com catálogo não há "+ Conta"');
  }, {
    pendingAccounts: [
      { id: 'nova-visa', name: 'Nubank Visa', pluggySugerido: true, papelSugerido: 'cartao', kind: 'credit-card' },
      { id: 'nova-conta', name: 'Conta E', pluggySugerido: false, papelSugerido: 'corrente', kind: 'bank' },
    ],
  });
});

test('sincronização e acesso ficam visíveis nas abas de propósito', async () => {
  await comPagina(async page => {
    await abrirAba(page, 'Contas e categorias');
    await abrirAba(page, 'Automação');
    assert.equal(await page.locator('[data-path="daemon.syncWindows"]').isVisible(), true);
    assert.equal(await page.locator('[data-path="daemon.lightSyncWindows"]').isVisible(), true);
    await abrirAba(page, 'Sistema');
    for (const path of ['localization.locale', 'frontend.publicUrl', 'frontend.sessionDays']) {
      assert.equal(await page.locator(`[data-path="${path}"]`).isVisible(), true);
    }
  });
});

test('editar um campo de cada aba mantém os caminhos no documento salvo', async () => {
  await comPagina(async page => {
    await page.locator('[data-path="plano.reserveTargetMonths"]').focus();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await abrirAba(page, 'Contas e categorias');
    await page.locator('[data-conta-row]').first().locator('summary').click();
    await page.locator('[data-conta-field="chequeEspecial"]').first().fill('1234,00');
    await abrirAba(page, 'Automação');
    await page.fill('[data-path="daemon.syncWindows"]', '7,22');
    await abrirAba(page, 'Avisos');
    await page.locator('[data-channel-path="notify.errors"][data-channel="email"]').check();
    await abrirConexao(page, 'actual');
    await page.fill('[data-path="actual.budgetName"]', 'Novo orçamento');
    await abrirAba(page, 'Sistema');
    await page.fill('[data-path="frontend.sessionDays"]', '14');
    await page.click('#cfg-save');
    await page.waitForFunction(() => /** @type {any} */ (window).__puts.length > 0);
    const saved = await page.evaluate(() => /** @type {any} */ (window).__puts[0]);
    assert.equal(saved.plano.reserveTargetMonths, 8);
    assert.equal(saved.contas[0].chequeEspecial, 123400);
    assert.deepEqual(saved.daemon.syncWindows, [7, 22]);
    assert.equal(saved.notify.errors, 'both');
    assert.equal(saved.actual.budgetName, 'Novo orçamento');
    assert.equal(saved.frontend.sessionDays, 14);
  });
});

for (const [old, current] of [['dinheiro', 'plano'], ['notificacoes', 'avisos'], ['preferencias', 'sistema']]) {
  test(`hash antigo ${old} abre ${current}`, async () => {
    await comPagina(async page => {
      await page.evaluate(hash => { location.hash = hash; }, old);
      await page.waitForFunction(tab => document.querySelector(`[data-aba="${tab}"]`)?.getAttribute('aria-pressed') === 'true', current);
      assert.ok(await page.locator('.cfg-cards > section').count() > 0);
    });
  });
}

for (const [hash, tab] of [['dinheiro', 'plano'], ['notificacoes', 'avisos'], ['preferencias', 'sistema']]) {
  test(`abrir a página com hash antigo ${hash} seleciona ${tab}`, async () => {
    await comPagina(async page => {
      assert.equal(await page.locator(`[data-aba="${tab}"]`).getAttribute('aria-pressed'), 'true');
    }, { hash });
  });
}

for (const service of ['email', 'pushover']) {
  test(`chip de ${service} abre o cartão em Avisos`, async () => {
    await comPagina(async page => {
      await abrirAba(page, 'Conexões');
      await page.click(`#cfg-state .svc-chip[data-svc="${service}"]`);
      assert.equal(await page.locator('[data-aba="avisos"]').getAttribute('aria-pressed'), 'true');
      assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-editar')), service);
      await page.locator(`[data-editar="${service}"]`).click();
      assert.equal(await page.locator(`[data-path="${service === 'email' ? 'email.smtpHost' : 'pushover.user'}"]`).isVisible(), true);
    });
  });
}

test('campos condicionais acompanham alterações não salvas e preservam valores ocultos', async () => {
  const p = comSegredos();
  p.autotransferencia = { modo: 'off', documentos: ['123'] };
  p.llm.autoCategorize = 'off';
  p.webpush = { enable: false, detail: 'full' };
  await comPagina(async page => {
    await abrirAba(page, 'Automação');
    for (const [controller, dependent] of [
      ['autotransferencia.modo', 'autotransferencia.documentos'],
      ['llm.autoCategorize', 'llm.autoCategorizeMinConfidence'],
    ]) {
      assert.equal(await page.locator(`[data-path="${dependent}"]`).count(), 0);
      await page.locator(`.cfg-row:has([data-path="${controller}"]) .cfg-switch-track`).click();
      await abrirMaisOpcoes(page, dependent);
      assert.equal(await page.locator(`[data-path="${dependent}"]`).isVisible(), true);
      await page.locator(`.cfg-row:has([data-path="${controller}"]) .cfg-switch-track`).click();
      assert.equal(await page.locator(`[data-path="${dependent}"]`).count(), 0);
    }
    await abrirAba(page, 'Avisos');
    assert.equal(await page.locator('[data-path="webpush.detail"]').count(), 0);
    await page.locator('.cfg-row:has([data-path="webpush.enable"]) .cfg-switch-track').click();
    await page.locator('[data-path="webpush.detail"]').selectOption('discreet');
    await page.locator('.cfg-row:has([data-path="webpush.enable"]) .cfg-switch-track').click();
    await page.locator('.cfg-row:has([data-path="webpush.enable"]) .cfg-switch-track').click();
    assert.equal(await page.inputValue('[data-path="webpush.detail"]'), 'discreet');
    await page.locator('.cfg-row:has([data-path="webpush.enable"]) .cfg-switch-track').click();
    await abrirAba(page, 'Sistema');
    await page.fill('[data-path="frontend.publicUrl"]', 'https://example.com');
    await page.click('#cfg-save');
    const sent = await page.evaluate(() => /** @type {any} */ (window).__puts[0]);
    assert.equal(sent.webpush.detail, 'full');
  }, { parametros: p });
});

test('dependência da IA navega para Conexões e Manutenção usa a confirmação do menu', async () => {
  await comPagina(async page => {
    await abrirAba(page, 'Automação');
    const dependency = page.locator('[data-q="automacao"] [data-svc="llm"]');
    assert.match(await dependency.textContent(), /Usa a IA configurada em Conexões/);
    await dependency.click();
    assert.equal(await page.locator('[data-aba="conexoes"]').getAttribute('aria-pressed'), 'true');
    await abrirAba(page, 'Sistema');
    await page.locator('[data-restart]').click();
    await page.locator('#cfg-more').click();
    await page.locator('[data-menu="restart"]').click();
    const state = await page.evaluate(() => {
      const w = /** @type {any} */ (window);
      return { count: w.__restarts, confirmations: w.__confirmBodies };
    });
    assert.equal(state.count, 2);
    assert.deepEqual(state.confirmations[0], state.confirmations[1]);
  });
});

test('ativar uma aba pelo teclado mantém o foco no botão da aba', async () => {
  await comPagina(async page => {
    await page.locator('[data-aba="avisos"]').focus();
    await page.keyboard.press('Enter');
    assert.equal(await page.locator('[data-aba="avisos"]').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-aba')), 'avisos');
  });
});

test('aba com número inválido não troca e mantém o foco no campo a corrigir', async () => {
  await comPagina(async (page) => {
    await abrirAba(page, 'Plano');
    const campo = page.locator('[data-path="plano.safetyMargin"]');
    await campo.focus();
    await campo.fill('não é número');
    assert.equal(await campo.getAttribute('aria-invalid'), 'true');
    await page.locator('[data-aba="avisos"]').focus();
    await page.keyboard.press('Enter');
    // A troca é barrada na validação: o foco que ela põe no campo inválido não
    // pode ser roubado de volta para o botão da aba que continuou ativa.
    assert.equal(await page.locator('[data-aba="plano"]').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-path')), 'plano.safetyMargin');
  });
});

test('hash legado abre Plano e abas móveis rolam em uma grade de uma coluna', async () => {
  await comPagina(async page => {
    assert.equal(await page.locator('[data-aba="plano"]').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('#cfg-tabs .viewtab').count(), 6);
    assert.equal(await page.locator('.cfg-cards').evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length), 1);
    await abrirAba(page, 'Sistema');
    assert.ok(await page.locator('#cfg-tabs').evaluate(el => el.scrollWidth > el.clientWidth && el.scrollLeft > 0));
  }, { hash: '#avancado' }, { width: 390, height: 844 });
});

test('hash que não é aba (âncora, botão voltar) não muda a aba aberta', async () => {
  await comPagina(async (page) => {
    await abrirAba(page, 'Conexões');
    await page.evaluate(() => { location.hash = '#algum-id'; });
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 100)));
    assert.equal((await page.locator('#cfg-tabs .viewtab--on').textContent()).trim(), 'Conexões');
    await page.evaluate(() => { location.hash = ''; });
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 100)));
    assert.equal((await page.locator('#cfg-tabs .viewtab--on').textContent()).trim(), 'Conexões');
    // Hash de aba continua navegando.
    await abrirAba(page, 'Plano');
    await page.evaluate(() => { location.hash = '#conexoes'; });
    await page.locator('#cfg-tabs .viewtab--on:has-text("Conexões")').waitFor();
  });
});

test('fontes que chegam depois dos modelos de IA tiram o aviso de orçamento ilegível', async () => {
  await comPagina(async (page) => {
    const faixa = page.locator('#cfg-state');
    await page.waitForFunction(() => /** @type {any} */ (window).__llmModelCalls.length > 0);
    assert.match(await faixa.textContent() || '', /Não consegui ler o orçamento/);
    await page.evaluate(() => /** @type {any} */ (window).__releaseSources());
    await page.waitForFunction(() =>
      !document.querySelector('#cfg-state')?.textContent?.includes('orçamento'), null, { timeout: 3000 });
  }, { sourcesDeferred: true });
});

test('horários nunca gravados mostram o padrão e só mudam quando editados', async () => {
  const parametros = comSegredos();
  delete parametros.daemon?.syncWindows;
  delete parametros.daemon?.lightSyncWindows;
  await comPagina(async page => {
    const salvar = async () => {
      const antes = await page.evaluate(() => /** @type {any} */ (window).__puts.length);
      await page.click('#cfg-save');
      await page.waitForFunction(n => /** @type {any} */ (window).__puts.length > n, antes);
      return page.evaluate(() => /** @type {any} */ (window).__puts.at(-1));
    };
    await abrirAba(page, 'Automação');
    const completa = page.locator('[data-path="daemon.syncWindows"]');
    const leve = page.locator('[data-path="daemon.lightSyncWindows"]');
    assert.equal(await completa.inputValue(), '7,13,19,22');
    assert.equal(await leve.inputValue(), '8-18');

    await abrirAba(page, 'Sistema');
    await page.fill('[data-path="frontend.sessionDays"]', '14');
    const outro = await salvar();
    assert.equal(outro.daemon?.syncWindows, undefined);
    assert.equal(outro.daemon?.lightSyncWindows, undefined);

    await abrirAba(page, 'Automação');
    assert.equal(await leve.inputValue(), '8-18');
    await leve.fill('');
    assert.deepEqual((await salvar()).daemon.lightSyncWindows, []);
    await completa.fill('');
    assert.deepEqual((await salvar()).daemon.syncWindows, []);
  }, { parametros });
});
