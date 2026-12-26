'use strict';
require('./_setup');

// /configuracao no navegador: busca ⌘K, faixa de estado e segredos.
const { test } = require('node:test');
const assert   = require('node:assert/strict');
const { CONSENT_ERROR_FIXTURE, comSegredos, abrirAba, abrirConexao, comPagina } = require('./_configuracao-harness.js');

// ─── Busca ⌘K ────────────────────────────────────────────────────────────────

test('⌘K "horário" → Enter abre Automação e foca daemon.syncWindows', async () => {
  await comPagina(async (page) => {
    await page.keyboard.press('Control+k');
    assert.equal(await page.locator('#cfg-pal').isVisible(), true);
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'cfg-pal-q');
    await page.keyboard.type('horário');
    const primeiro = page.locator('#cfg-pal-opt-0');
    assert.match(await primeiro.textContent(), /daemon\.syncWindows/);
    assert.match(await primeiro.locator('mark').textContent(), /horário/i);
    await page.keyboard.press('Enter');
    assert.equal(await page.locator('#cfg-pal').isVisible(), false);
    assert.equal(await page.locator('[data-aba="automacao"]').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-path')), 'daemon.syncWindows');
  });
});

test('busca: setas escolhem, Esc fecha e devolve o foco; segredo mostra só "preenchido"', async () => {
  await comPagina(async (page) => {
    await page.click('#cfg-search-btn');
    await page.keyboard.type('senha');
    const html = await page.locator('#cfg-pal-list').innerHTML();
    assert.equal(html.includes('senha-do-actual'), false, 'valor do segredo na busca');
    assert.match(await page.locator('#cfg-pal-list').textContent(), /preenchido/);
    await page.keyboard.press('ArrowDown');
    assert.equal(await page.locator('#cfg-pal-q').getAttribute('aria-activedescendant'), 'cfg-pal-opt-1');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#cfg-pal').isVisible(), false);
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'cfg-search-btn');
  });
});

test('busca: foco preso na paleta, fundo inerte e Esc fecha de qualquer lugar', async () => {
  await comPagina(async (page) => {
    await page.click('#cfg-search-btn');
    assert.equal(await page.locator('#cfg-form').getAttribute('inert'), '', 'o formulário atrás da paleta fica inerte');
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'cfg-pal-q', 'Tab não escapa da paleta');
    await page.keyboard.press('Shift+Tab');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'cfg-pal-q');
    // Sem foco no campo da busca, Esc continua sendo do diálogo.
    await page.evaluate(() => /** @type {HTMLElement} */ (document.activeElement).blur());
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#cfg-pal').isVisible(), false);
    assert.equal(await page.locator('#cfg-form').getAttribute('inert'), null, 'o fundo volta a aceitar foco');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'cfg-search-btn');
  });
});

test('busca: campo de conexão abre o cartão; coluna de conta abre a tabela de contas', async () => {
  await comPagina(async (page) => {
    await page.keyboard.press('Control+k');
    await page.keyboard.type('servidor smtp');
    await page.keyboard.press('Enter');
    assert.equal(await page.locator('[data-editar="email"]').getAttribute('aria-expanded'), 'true');
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-path')), 'email.smtpHost');

    await page.keyboard.press('Control+k');
    await page.keyboard.type('cheque especial');
    await page.keyboard.press('Enter');
    assert.equal(await page.locator('[data-aba="contas"]').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'cfg-contas');
  });
});

test('busca: resultados em "Ajustes" e "Menu", com o valor na língua da tela', async () => {
  await comPagina(async (page) => {
    await page.keyboard.press('Control+k');
    await page.keyboard.type('horário');
    const secoes = await page.locator('#cfg-pal-list .cfg-pal-sec').allTextContents();
    assert.deepEqual(secoes, ['Ajustes', 'Menu']);
    const rotulos = await page.locator('#cfg-pal-list .cfg-pal-lbl').allTextContents();
    assert.deepEqual(rotulos, ['Horários da sincronização completa', 'Horários da sincronização leve',
      'Reiniciar o Actual+']);
    await page.fill('#cfg-pal-q', 'vincular');
    assert.equal(await page.locator('#cfg-pal-opt-0 .cfg-pal-val').textContent(), 'Desligado');
  });
});

test('select de enum mostra o rótulo, não o valor do arquivo', async () => {
  await comPagina(async (page) => {
    await abrirAba(page, 'Avisos');
    await page.locator('.cfg-row:has([data-path="webpush.enable"]) .cfg-switch-track').click();
    assert.equal(await page.locator('[data-path="webpush.detail"] option:checked').textContent(),
      'Completo: favorecido, valor e conta');
  });
});

test('busca: campo avançado abre sua aba e Mais opções', async () => {
  await comPagina(async (page) => {
    await page.click('#cfg-search-btn');
    await page.keyboard.type('plano.savingsTarget');
    await page.locator('#cfg-pal-opt-0').click();
    assert.equal(await page.locator('[data-options="reserva"][open]').count(), 1);
  });
});

test('busca: campo avançado abre Mais opções mesmo com a leitura salva como recolhida, sem gravar a abertura', async () => {
  await comPagina(async (page) => {
    await page.evaluate(() => /** @type {any} */ (window).Dobras.set('configuracao.avancado.reserva', false));
    await page.click('#cfg-search-btn');
    await page.keyboard.type('plano.savingsTarget');
    await page.locator('#cfg-pal-opt-0').click();
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 50)));
    assert.equal(await page.locator('[data-options="reserva"][open]').count(), 1, 'o destino da busca ficou escondido');
    assert.equal(await page.locator('[data-path="plano.savingsTarget"]').isVisible(), true);
    assert.equal(await page.evaluate(() => /** @type {any} */ (window).Dobras.get('configuracao.avancado.reserva')), false,
      'a abertura forçada não é a escolha do usuário');
  });
});

// ─── Faixa de estado ─────────────────────────────────────────────────────────

test('faixa de estado: um chip por serviço, e a frase nomeia o que pede atenção', async () => {
  await comPagina(async (page) => {
    await abrirAba(page, 'Conexões');
    const chips = await page.locator('#cfg-state .svc-chip').allTextContents();
    assert.deepEqual(chips.map(t => t.trim()), ['Actual', 'Pluggy', 'IA', 'E-mail', 'Pushover', 'iPhone']);
    const msg = await page.locator('#cfg-state .state-strip-msg').textContent();
    assert.match(msg, /precisam? de atenção/);
    assert.match(msg, /Pluggy: 1 conexão precisa de reconexão/);
    // O ponto nunca fala sozinho: o estado vai no nome acessível.
    assert.match(await page.locator('[data-svc="pluggy"]').getAttribute('aria-label'), /reconexão/);
    assert.equal(await page.locator('[data-svc="pluggy"] .sdot--warn').count(), 1);

    // A ação do primeiro problema mora na própria faixa.
    assert.equal(await page.locator('#cfg-state .state-strip-dot.sdot--warn').count(), 1);
    const acao = page.locator('#cfg-state a.state-strip-act');
    assert.equal(await acao.textContent(), 'Reconectar');
    assert.equal(await acao.getAttribute('href'), 'https://passport.pluggy.ai');

    await page.click('[data-svc="pluggy"]');
    assert.equal(await page.locator('[data-aba="conexoes"]').getAttribute('aria-pressed'), 'true');
  }, {
    parametros: (() => {
      const p = comSegredos();
      p.pluggy = { ...p.pluggy, clientId: 'id', clientSecret: 'segredo-app' };
      return p;
    })(),
    consentHealth: [CONSENT_ERROR_FIXTURE],
  });
});

/** Base com e-mail configurado: sem ele, os relatórios por e-mail já pedem atenção. */
function comEmail() {
  const p = comSegredos();
  p.email = { ...p.email, smtpHost: 'smtp.exemplo.com', smtpUser: 'eu', smtpPass: 'senha-smtp', to: 'eu@exemplo.com' };
  return p;
}

test('faixa de estado: serviço sem configuração abre o cartão dele em Avisos', async () => {
  const p = comEmail();
  p.pushover = {};   // "Falhas" sai por Pushover: não configurado vira atenção
  await comPagina(async (page) => {
    const acao = page.locator('#cfg-state button.state-strip-act');
    assert.equal(await acao.textContent(), 'Configurar');
    await acao.click();
    assert.equal(await page.locator('[data-aba="avisos"]').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-editar')), 'pushover');
  }, { parametros: p });
});

test('faixa de estado: tudo em dia não tem ação', async () => {
  await comPagina(async (page) => {
    await abrirAba(page, 'Conexões');
    assert.match(await page.locator('#cfg-state .state-strip-msg').textContent(), /Conexões em dia/);
    assert.equal(await page.locator('#cfg-state .state-strip-act').count(), 0);
    assert.equal(await page.locator('#cfg-state .state-strip-dot.sdot--ok').count(), 1);
  }, { parametros: comEmail() });
});

test('interruptor diz em uma linha o que faz', async () => {
  await comPagina(async (page) => {
    await abrirAba(page, 'Automação');
    const linha = page.locator('.cfg-row', { has: page.locator('[data-path="autotransferencia.modo"]') });
    assert.equal(await linha.locator('.cfg-caption').textContent(), 'Pix e TED entre contas próprias viram transferência');
  });
});

// ─── Segredos ────────────────────────────────────────────────────────────────

test('segredo não chega ao campo — nem no value, nem no HTML da página', async () => {
  await comPagina(async (page) => {
    await abrirConexao(page, 'actual');
    const campo = page.locator('[data-path="actual.password"]');
    assert.equal(await campo.getAttribute('type'), 'password');
    assert.equal(await campo.inputValue(), '', 'o campo veio preenchido');
    assert.match(await campo.getAttribute('placeholder'), /preenchido/);

    const html = await page.content();
    for (const segredo of ['senha-do-actual', 'u-secreto', 't-secreto', 'sk-ant-secreta']) {
      assert.equal(html.includes(segredo), false, `"${segredo}" está no DOM`);
    }
  });
});

test('salvar sem tocar em senha manda a sentinela, não vazio', async () => {
  // É o ciclo mais comum da página. Mandar '' aqui apagaria toda credencial, e
  // o bank sync do tick seguinte quebraria por senha em branco.
  await comPagina(async (page) => {
    await abrirConexao(page, 'actual');
    await page.fill('[data-path="actual.budgetName"]', 'Meu Orçamento');
    await page.click('#cfg-save');
    await page.waitForFunction(() => /** @type {any} */ (window).__puts.length > 0);

    const enviado = await page.evaluate(() => /** @type {any} */ (window).__puts[0]);
    const sentinela = await page.evaluate(() => /** @type {any} */ (window).__cfg.keepSentinel);
    assert.equal(enviado.actual.password, sentinela);
    assert.equal(enviado.pushover.token, sentinela);
    assert.equal(enviado.actual.budgetName, 'Meu Orçamento');
  });
});

test('senha digitada sobe como valor, não como sentinela', async () => {
  await comPagina(async (page) => {
    await abrirConexao(page, 'actual');
    await page.fill('[data-path="actual.password"]', 'senha-nova');
    await page.click('#cfg-save');
    await page.waitForFunction(() => /** @type {any} */ (window).__puts.length > 0);
    const enviado = await page.evaluate(() => /** @type {any} */ (window).__puts[0]);
    assert.equal(enviado.actual.password, 'senha-nova');
  });
});

test('o resumo da confirmação não imprime o valor do segredo', async () => {
  await comPagina(async (page) => {
    await abrirConexao(page, 'actual');
    await page.fill('[data-path="actual.password"]', 'senha-nova-secreta');
    await page.click('#cfg-save');
    await page.waitForFunction(() => /** @type {any} */ (window).__puts.length > 0);
    const corpos = await page.evaluate(() => /** @type {any} */ (window).__confirmBodies.map(body => body.text).join(''));
    assert.equal(corpos.includes('senha-nova-secreta'), false);
    assert.ok(corpos.includes('•••'));
  });
});

test('salvar envia lista DOM legível ao diálogo', async () => {
  await comPagina(async page => {
    await abrirConexao(page, 'actual');
    await page.fill('[data-path="actual.budgetName"]', 'Nome novo');
    await page.click('#cfg-save');
    const body = await page.evaluate(() => /** @type {any} */ (window).__confirmBodies[0]);
    assert.match(body.html, /^<ul class="cfg-diff">/);
    assert.match(body.text, /Nome do orçamento/);
    assert.doesNotMatch(body.text, /<ul|\[object Object\]/);
  });
});

test('busca: campo condicional revelado é editável de fato — conta como alteração e é salvo', async () => {
  await comPagina(async (page) => {
    assert.equal(await page.evaluate(() => /** @type {any} */ (window).__cfg.values.webpush?.enable), false);
    await page.click('#cfg-search-btn');
    await page.keyboard.type('webpush.detail');
    await page.locator('#cfg-pal-opt-0').click();
    const campo = page.locator('[data-path="webpush.detail"]');
    await campo.waitFor();
    await campo.selectOption('discreet');
    assert.equal(await page.locator('#cfg-save').isDisabled(), false);
    await page.locator('#cfg-save').click();
    const saved = await page.evaluate(() => /** @type {any} */ (window).__puts[0]);
    assert.equal(saved.webpush.detail, 'discreet');
  });
});
