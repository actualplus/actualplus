'use strict';
require('./_setup');

// /configuracao no navegador: tabela de contas, consentimentos e identidade.
const { test } = require('node:test');
const assert   = require('node:assert/strict');
const { assertNoOverflow } = require('./_web-harness.js');
const { CONSENT_ERROR_FIXTURE, comSegredos, abrirAba, abrirConexao, comPagina } = require('./_configuracao-harness.js');

const IDENTITY_FIXTURE = {
  id: 'candidate-1', documentType: 'CPF', masked: '•••••••••48',
  institutionNames: ['Caixa Econômica Federal'],
};

/**
 * Abre todas as linhas da lista de contas: fechada, a linha mostra só o nome e
 * o papel, e os campos não aceitam digitação.
 * @param {import('playwright').Page} page
 */
async function abrirContas(page) {
  await page.$$eval('[data-conta-row]', els => els.forEach(el => { /** @type {HTMLDetailsElement} */ (el).open = true; }));
}

/** Sem catálogo do orçamento: é só aí que existe o "+ Conta" de digitar o ID. */
const SEM_CATALOGO = { ok: true, available: false, accounts: [], categories: [], groups: [] };

// ─── Contas ──────────────────────────────────────────────────────────────────

test('a tabela de contas reflete o arquivo, com o papel de cada uma', async () => {
  await comPagina(async (page) => {
    await abrirAba(page, 'Contas e categorias');
    const linhas = page.locator('[data-conta-row]');
    assert.equal(await linhas.count(), 4);
    assert.equal(await linhas.nth(0).locator('[data-conta-field="rotulo"]').inputValue(), 'Conta Corrente A');
    assert.equal(await linhas.nth(0).locator('[data-conta-field="papel"]').inputValue(), 'corrente');
    // Centavos no arquivo, reais com milhar no campo.
    const chequeEspecial = linhas.nth(0).locator('[data-conta-field="chequeEspecial"]');
    assert.equal(await chequeEspecial.inputValue(), '10.000,00');
    assert.equal(await linhas.nth(0).locator('[data-conta-field="pluggy"]').isChecked(), true);
    // Ler e salvar o valor formatado preserva os centavos no arquivo.
    await abrirContas(page);
    await chequeEspecial.fill('10.000,00');
    // Outra alteração qualquer habilita o Salvar; o campo já está com o texto formatado.
    await linhas.nth(0).locator('[data-conta-field="chequeEspecialModo"]').selectOption('manual');
    await page.click('#cfg-save');
    await page.waitForFunction(() => /** @type {any} */ (window).__puts.length === 1);
    const saved = await page.evaluate(() => /** @type {any} */ (window).__puts[0]);
    assert.equal(saved.contas[0].chequeEspecial, 1000000);
  });
});

test('conta de previdência: contrapartida em % e teto em reais viram razão e centavos no save', async () => {
  const parametros = comSegredos();
  parametros.contas.push({ id: 'id-prev', rotulo: 'Previdência', papel: 'previdencia' });
  await comPagina(async page => {
    await abrirAba(page, 'Contas e categorias');
    await abrirContas(page);
    const linha = page.locator('[data-conta-row]').last();
    await linha.locator('[data-conta-field="contrapartida"]').fill('100');
    await linha.locator('[data-conta-field="contrapartidaTeto"]').fill('300,00');
    await page.click('#cfg-save');
    await page.waitForFunction(() => /** @type {any} */ (window).__puts.length === 1);
    const saved = await page.evaluate(() => /** @type {any} */ (window).__puts[0]);
    const prev = saved.contas.find(/** @param {any} c */ c => c.id === 'id-prev');
    assert.deepEqual([prev.contrapartida, prev.contrapartidaTeto], [1, 30000]);
  }, { parametros });
});

test('metadado Open Finance não acende alteração fantasma e sobrevive ao save', async () => {
  const parametros = comSegredos();
  parametros.contas[0].dividaId = 'loan-cef';
  parametros.contas[0].futureMetadata = { source: 'open-finance' };

  await comPagina(async page => {
    await abrirAba(page, 'Contas e categorias');
    assert.equal(await page.locator('#cfg-actions').isVisible(), false);
    await abrirConexao(page, 'actual');
    await page.fill('[data-path="actual.budgetName"]', 'Orçamento revisado');
    await page.click('#cfg-save');
    await page.waitForFunction(() => /** @type {any} */ (window).__puts.length === 1);

    const saved = await page.evaluate(() => /** @type {any} */ (window).__puts[0]);
    const cef = saved.contas.find(account => account.id === 'id-cef');
    assert.equal(cef.dividaId, 'loan-cef');
    assert.deepEqual(cef.futureMetadata, { source: 'open-finance' });
  }, { parametros });
});

test('vínculo com a Pluggy aparece somente leitura, com link para Contas', async () => {
  const parametros = comSegredos();
  parametros.contas[0].dividaId = 'loan-cef';
  parametros.contas[2].investimentoItemIds = ['item-a', 'item-b'];
  await comPagina(async page => {
    await abrirAba(page, 'Contas e categorias');
    const linhas = page.locator('[data-conta-row]');
    const divida = linhas.nth(0).locator('[data-conta-vinculo]');
    assert.match(await divida.textContent(), /dívida da Pluggy/);
    assert.equal(await divida.locator('a').getAttribute('href'), '/contas');
    assert.match(await linhas.nth(2).locator('[data-conta-vinculo]').textContent(), /2 itens de investimento/);
    assert.equal(await linhas.nth(1).locator('[data-conta-vinculo]').count(), 0);
    // O ID nunca é campo nem texto na tela.
    assert.equal((await page.content()).includes('loan-cef'), false);
  }, { parametros });
});

test('linha nova não recebe a chave de origem de uma conta existente', async () => {
  await comPagina(async page => {
    await abrirAba(page, 'Contas e categorias');
    await page.click('#cfg-conta-add');
    const row = page.locator('[data-conta-row]').last();
    assert.equal(await row.getAttribute('data-conta-origin-id'), '');
    assert.equal(await row.getAttribute('open'), '', 'conta digitada à mão nasce fechada');
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-conta-field')), 'id');
  }, { sources: SEM_CATALOGO });
});

test('a conta mostra fato bancário, override manual e recência sem duplicar a origem', async () => {
  await comPagina(async (page) => {
    await abrirAba(page, 'Contas e categorias');
    await abrirContas(page);
    const linha = page.locator('[data-conta-row]').first();
    assert.equal(await linha.locator('[data-conta-field="chequeEspecialModo"]').inputValue(), 'auto');
    await linha.getByText(/Banco:.*10\.000,00/).waitFor({ state: 'visible' });
    await linha.locator('[data-conta-field="chequeEspecialModo"]').selectOption('manual');
    await linha.locator('[data-conta-field="chequeEspecial"]').fill('20000,00');
    await linha.getByText(/Override manual:.*20\.000,00.*Banco:.*10\.000,00/).waitFor({ state: 'visible' });
    assert.match(await linha.locator('[data-conta-note]').textContent(), /atual.*Atenção/i);

    await linha.locator('[data-conta-field="id"]').fill('id-alternativo');
    await linha.getByText(/Banco:.*15\.000,00/).waitFor({ state: 'visible' });

    await linha.locator('[data-conta-field="id"]').fill('id-cef');
    await page.click('#cfg-save');
    await page.waitForFunction(() => /** @type {any} */ (window).__puts.length > 0);
    await page.evaluate(() => {
      const w = /** @type {any} */ (window);
      w.__cfg.values.contas[0] = w.__puts[0].contas[0];
      w.Pages.configuracao.teardown();
      return w.Pages.configuracao.init();
    });
    await page.locator('#cfg-content').waitFor({ state: 'visible' });
    await abrirAba(page, 'Contas e categorias');
    await abrirContas(page);
    const reloaded = page.locator('[data-conta-row]').first();
    assert.equal(await reloaded.locator('[data-conta-field="chequeEspecialModo"]').inputValue(), 'manual');
    await reloaded.getByText(/Override manual:.*20\.000,00.*Banco:.*10\.000,00/).waitFor({ state: 'visible' });
  }, {
    // Sem `id-cef` em `sources.accounts`: este teste edita o campo `id` à mão
    // para trocar de perfil bancário, e um id que já corresponde a uma conta
    // viva vira `readonly` (fila de revisão) — o que quebraria o `.fill()`.
    sources: { ok: true, available: true, accounts: [], categories: [], groups: [] },
    financialProfiles: {
      'id-cef': {
        actualAccountId: 'id-cef', sourceState: 'current',
        sourceUpdatedAt: '2026-08-24T10:00:00.000Z',
        overdraft: { contracted: 1000000, bankContracted: 1000000, origin: 'pluggy-current', tier: 'atencao' }, creditCard: null,
      },
      'id-alternativo': {
        actualAccountId: 'id-alternativo', sourceState: 'current',
        sourceUpdatedAt: '2026-08-24T10:00:00.000Z',
        overdraft: { contracted: 1500000, bankContracted: 1500000, origin: 'pluggy-current', tier: 'ok' }, creditCard: null,
      },
    },
  });
});

test('conta sem cheque especial e sem perfil não recebe nota nenhuma', async () => {
  // Imóvel, investimento e reserva não têm cheque especial: a nota afirmava
  // "Sem fallback manual · Banco indisponível · Sem percentual" em cada linha —
  // três frases sobre um produto que a conta não tem.
  await comPagina(async (page) => {
    await abrirAba(page, 'Contas e categorias');
    const linhas = page.locator('[data-conta-row]');
    assert.equal((await linhas.nth(0).locator('[data-conta-note]').textContent()).trim().length > 0, true,
      'a Conta Corrente A tem limite configurado e mantém a nota');
    for (const index of [1, 2, 3]) {
      assert.equal(await linhas.nth(index).locator('[data-conta-note]').textContent(), '',
        `a linha ${index} não tem fonte de limite e não pode carregar nota`);
    }
    // Digitar um limite faz a nota aparecer sem recarregar a página. O campo é
    // de conta corrente: a linha 1 (patrimônio) vira corrente antes.
    await abrirContas(page);
    await linhas.nth(1).locator('[data-conta-field="papel"]').selectOption('corrente');
    await linhas.nth(1).locator('[data-conta-field="chequeEspecial"]').fill('1000,00');
    await linhas.nth(1).getByText(/Fallback manual:.*1\.000,00/).waitFor({ state: 'visible' });
  });
});

test('a nota consome estado e tier públicos atuais, stale e indisponíveis', async () => {
  await comPagina(async (page) => {
    await abrirAba(page, 'Contas e categorias');
    const linha = page.locator('[data-conta-row]').first();
    assert.match(await linha.locator('[data-conta-note]').textContent(), /atual.*Atenção/i);

    await page.evaluate(() => {
      const w = /** @type {any} */ (window);
      w.__cfg.financialProfiles['id-cef'] = {
        actualAccountId: 'id-cef', sourceState: 'stale',
        sourceUpdatedAt: '2026-08-22T10:00:00.000Z',
        overdraft: { contracted: 1000000, bankContracted: 1000000, tier: 'critico', origin: 'pluggy-stale' }, creditCard: null,
      };
      w.Pages.configuracao.teardown();
      return w.Pages.configuracao.init();
    });
    await page.locator('#cfg-content').waitFor({ state: 'visible' });
    await abrirAba(page, 'Contas e categorias');
    assert.match(await page.locator('[data-conta-row]').first().locator('[data-conta-note]').textContent(), /Banco desatualizado.*Crítico.*22\/08, 07:00/i);

    await page.evaluate(() => {
      const w = /** @type {any} */ (window);
      w.__cfg.financialProfiles['id-cef'] = {
        actualAccountId: 'id-cef', sourceState: 'unavailable', sourceUpdatedAt: null,
        overdraft: { contracted: null, bankContracted: null, tier: 'unknown', origin: 'unknown' }, creditCard: null,
      };
      w.Pages.configuracao.teardown();
      return w.Pages.configuracao.init();
    });
    await page.locator('#cfg-content').waitFor({ state: 'visible' });
    await abrirAba(page, 'Contas e categorias');
    assert.match(await page.locator('[data-conta-row]').first().locator('[data-conta-note]').textContent(), /Banco indisponível.*Sem percentual/i);
  }, {
    now: '2026-08-24T12:00:00',
    financialProfiles: {
      'id-cef': {
        actualAccountId: 'id-cef', sourceState: 'current',
        sourceUpdatedAt: '2026-08-24T10:00:00.000Z',
        overdraft: { contracted: 1000000, bankContracted: 1000000, tier: 'atencao', origin: 'pluggy-current' }, creditCard: null,
      },
    },
  });
});

// A opção "Líquida" saiu em v2.197.0 junto com o "Suficiente", seu último
// consumidor — o papel `patrimonio` já diz o que é ilíquido.
test('a linha de conta não oferece a opção Líquida', async () => {
  await comPagina(async (page) => {
    await abrirAba(page, 'Contas e categorias');
    const linha = page.locator('[data-conta-row]').first();
    await linha.waitFor();
    assert.equal(await page.locator('[data-conta-field="liquida"]').count(), 0);
    assert.doesNotMatch(await linha.innerText(), /Líquida/);
  });
});

test('adicionar e remover conta muda o que é enviado', async () => {
  await comPagina(async (page) => {
    await abrirAba(page, 'Contas e categorias');
    await abrirContas(page);
    await page.click('#cfg-conta-add');
    const nova = page.locator('[data-conta-row]').last();
    await nova.locator('[data-conta-field="id"]').fill('id-nova');
    await nova.locator('[data-conta-field="rotulo"]').fill('Conta Nova');

    await page.locator('[data-conta-row]').first().locator('[data-conta-del]').click();
    await page.click('#cfg-save');
    await page.waitForFunction(() => /** @type {any} */ (window).__puts.length > 0);

    const contas = await page.evaluate(() => /** @type {any} */ (window).__puts[0].contas);
    assert.deepEqual(contas.map(c => c.id), ['id-casa', 'id-inv', 'id-eco', 'id-nova']);
  }, { sources: SEM_CATALOGO });
});

test('fila de revisão prefila uma linha nova ao clicar Adicionar', async () => {
  await comPagina(async page => {
    await abrirAba(page, 'Contas e categorias');
    await page.locator('#cfg-pending summary').click();
    await page.getByText('Nubank Visa').waitFor({ state: 'visible' });
    await page.locator('[data-pending-add="nova-visa"]').click();
    const row = page.locator('[data-conta-row]').last();
    assert.equal(await row.getAttribute('open'), '', 'conta adicionada nasce fechada: o papel sugerido não é conferido');
    assert.equal(await row.locator('[data-conta-field="id"]').inputValue(), 'nova-visa');
    assert.equal(await row.locator('[data-conta-field="papel"]').inputValue(), 'cartao');
    assert.equal(await row.locator('[data-conta-field="pluggy"]').isChecked(), true);
    assert.equal(await page.locator('[data-pending-add="nova-visa"]').count(), 0);
  }, {
    pendingAccounts: [{ id: 'nova-visa', name: 'Nubank Visa', pluggySugerido: true, papelSugerido: 'cartao', kind: 'credit-card' }],
  });
});

test('conta adicionada da fila não reaparece como sugestão ao voltar à aba', async () => {
  await comPagina(async page => {
    await abrirAba(page, 'Contas e categorias');
    await page.locator('#cfg-pending summary').click();
    await page.locator('[data-pending-add="nova-visa"]').click();
    assert.equal(await page.locator('[data-pending-add="nova-visa"]').count(), 0);
    await abrirAba(page, 'Plano');
    await abrirAba(page, 'Contas e categorias');
    assert.equal(await page.locator('[data-pending-add="nova-visa"]').count(), 0,
      'a sugestão já adicionada voltou depois de trocar de aba');
    assert.equal(await page.locator('#cfg-pending').count(), 0);
  }, {
    pendingAccounts: [{ id: 'nova-visa', name: 'Nubank Visa', pluggySugerido: true, papelSugerido: 'cartao', kind: 'credit-card' }],
  });
});

test('um evento de edição valida e lê o formulário uma vez só, mesmo com as contas abertas', async () => {
  await comPagina(async page => {
    await abrirAba(page, 'Contas e categorias');
    const medidas = await page.evaluate(() => {
      const alvo = /** @type {HTMLInputElement} */ (document.querySelector('[data-conta-field="chequeEspecial"]'));
      const querySelector = Element.prototype.querySelector;
      const setCustomValidity = HTMLInputElement.prototype.setCustomValidity;
      let leituras = 0;
      let validacoes = 0;
      Element.prototype.querySelector = function (seletor) {
        if (seletor === '#cfg-contas') leituras++;
        return querySelector.call(this, seletor);
      };
      HTMLInputElement.prototype.setCustomValidity = function (mensagem) {
        if (this === alvo) validacoes++;
        return setCustomValidity.call(this, mensagem);
      };
      try {
        alvo.dispatchEvent(new Event('input', { bubbles: true }));
      } finally {
        Element.prototype.querySelector = querySelector;
        HTMLInputElement.prototype.setCustomValidity = setCustomValidity;
      }
      return { leituras, validacoes };
    });
    assert.equal(medidas.leituras, 1, 'o formulário foi lido mais de uma vez no mesmo evento');
    assert.equal(medidas.validacoes, 1, 'os números foram validados mais de uma vez no mesmo evento');
  });
});

test('Extrato só em dia útil grava a marcação na conta, e só nela', async () => {
  await comPagina(async page => {
    await abrirAba(page, 'Contas e categorias');
    const row = page.locator('[data-conta-row]').first();
    await row.locator('summary').click();
    const caixa = row.locator('[data-conta-field="extratoDiaUtil"]');
    assert.equal(await caixa.isChecked(), false);
    await caixa.check();
    await page.click('#cfg-save');
    await page.waitForFunction(() => /** @type {any} */ (window).__puts.length > 0);
    const contas = await page.evaluate(() => /** @type {any} */ (window).__puts[0].contas);
    assert.equal(contas[0].extratoDiaUtil, true);
    assert.equal('extratoDiaUtil' in contas[1], false, 'desmarcada fica omitida, não false');
  }, {
    parametros: {
      ...comSegredos(),
      contas: [
        { id: 'id-cef', rotulo: 'Conta Corrente A', papel: 'corrente' },
        { id: 'id-mp', rotulo: 'Conta Digital', papel: 'corrente' },
      ],
    },
    sources: {
      ok: true, available: true, categories: [], groups: [],
      accounts: [{ id: 'id-cef', name: 'Conta Corrente A' }, { id: 'id-mp', name: 'Conta Digital' }],
    },
  });
});

test('conta já correspondida a uma conta viva vira read-only', async () => {
  await comPagina(async page => {
    await abrirAba(page, 'Contas e categorias');
    const row = page.locator('[data-conta-row]').first();
    await row.locator('summary').click();
    // ID e rótulo seguem no formulário (é o que o save envia), mas não como campo.
    assert.equal(await row.locator('input[data-conta-field="id"]:not([type="hidden"])').count(), 0);
    assert.equal(await row.locator('input[data-conta-field="rotulo"]:not([type="hidden"])').count(), 0);
    assert.equal(await row.locator('.cfg-conta-idtxt').textContent(), 'id-cef');
  }, {
    parametros: { ...comSegredos(), contas: [{ id: 'id-cef', rotulo: 'Conta Corrente A', papel: 'corrente' }] },
    sources: { ok: true, available: true, accounts: [{ id: 'id-cef', name: 'Conta Corrente A' }], categories: [], groups: [] },
  });
});

test('a 1920px cada consentimento é uma linha: nome, estado e ação na mesma altura', async () => {
  await comPagina(async page => {
    await abrirAba(page, 'Contas e categorias');
    await abrirAba(page, 'Conexões');
    const linha = page.locator('.cfg-consent-row', { hasText: 'Toro Investimentos' });
    const [nome, pilula, acao] = await Promise.all([
      linha.locator('.trunc').boundingBox(), linha.locator('.pill').boundingBox(), linha.locator('a.btn').boundingBox(),
    ]);
    assert.ok(nome && pilula && acao);
    const meio = b => b.y + b.height / 2;
    assert.ok(Math.abs(meio(nome) - meio(pilula)) < 4 && Math.abs(meio(pilula) - meio(acao)) < 4,
      `alturas ${meio(nome)} · ${meio(pilula)} · ${meio(acao)}`);
  }, { consentHealth: [CONSENT_ERROR_FIXTURE] }, { width: 1920, height: 1080 });
});

test('seção de consentimentos mostra pill de estado e link de reconexão', async () => {
  await comPagina(async page => {
    await abrirAba(page, 'Contas e categorias');
    await abrirAba(page, 'Conexões');
    await page.getByText('Erro de login').waitFor({ state: 'visible' });
    const link = page.locator('a[href="https://passport.pluggy.ai"]');
    assert.equal(await link.count(), 1);
  }, {
    consentHealth: [
      { itemId: 'item-1', institutionName: 'CEF', state: 'login-error', products: ['ACCOUNTS'],
        expiresAt: null, revokedAt: null, sourceUpdatedAt: '2026-08-25T10:00:00.000Z' },
    ],
  });
});

test('conexão que a aplicação não enxerga: Autorizar vai ao dashboard, e a faixa acusa a Pluggy', async () => {
  const p = comSegredos();
  p.pluggy = { ...p.pluggy, clientId: 'id', clientSecret: 'segredo-app' };
  await comPagina(async page => {
    await abrirAba(page, 'Conexões');
    assert.match(await page.locator('[data-svc="pluggy"]').getAttribute('aria-label'), /sem acesso da aplicação/);
    await abrirAba(page, 'Conexões');
    const linha = page.locator('.cfg-consent-row', { hasText: 'Toro Investimentos' });
    assert.equal((await linha.locator('.pill').textContent()).trim(), 'Sem acesso da aplicação');
    assert.equal(await linha.locator('.pill--warn').count(), 1);
    const autorizar = linha.getByText('Autorizar', { exact: true });
    assert.equal(await autorizar.getAttribute('href'), 'https://dashboard.pluggy.ai');
    assert.match(await linha.locator('.cfg-consent-note').textContent(), /reconectar no Passport \(passport\.pluggy\.ai\) não resolve/);
    assert.equal(await linha.getByText('Reconectar', { exact: true }).count(), 0);
  }, {
    parametros: p,
    consentHealth: [{ ...CONSENT_ERROR_FIXTURE, state: 'error' }],
  });
});

const CONSENT_AUTORIZACAO_E_PRODUTOS = [
  { itemId: 'a', institutionName: 'Banco Autorização', state: 'authorization-expiring', products: [], expiresAt: null, revokedAt: null,
    sourceUpdatedAt: '2027-07-10T10:00:00.000Z', authorizationExpiresAt: '2027-08-04T13:00:00.000Z', staleProducts: [] },
  { itemId: 'b', institutionName: 'Banco Parcial', state: 'connected', products: [], expiresAt: null, revokedAt: null,
    sourceUpdatedAt: '2027-07-10T10:00:00.000Z', authorizationExpiresAt: null,
    staleProducts: [{ product: 'creditCards', lastUpdatedAt: '2027-07-09T15:23:00.000Z' }, { product: 'loans', lastUpdatedAt: null }] },
];
for (const width of [390, 1440]) {
  test(`autorização a vencer e produto sem atualizar: texto, ação e sem overflow em ${width}px`, async () => {
    await comPagina(async page => {
      await abrirAba(page, 'Contas e categorias');
      await abrirAba(page, 'Conexões');
      const autorizacao = page.locator('.cfg-consent-row', { hasText: 'Banco Autorização' });
      assert.equal((await autorizacao.locator('.pill--warn').textContent()).trim(), 'Autorização a vencer');
      assert.equal(await autorizacao.getByText('Autorizar', { exact: true }).getAttribute('href'), 'https://dashboard.pluggy.ai');
      assert.match(await autorizacao.locator('.cfg-consent-note').textContent(), /vale até 04\/08\/2027/);
      const parcial = page.locator('.cfg-consent-row', { hasText: 'Banco Parcial' });
      assert.equal((await parcial.locator('.pill--ok').textContent()).trim(), 'Conectado');
      assert.deepEqual((await parcial.locator('.cfg-consent-note').allTextContents()).map(x => x.split(':')[0]), ['Cartões', 'Dívidas']);
      await assertNoOverflow(page, { label: `Configuração autorização ${width}px` });
      if (process.env.SHOT) await page.locator('[data-q="pluggy"]').screenshot({ path: `${process.env.SHOT}/consent-${width}.png` });
    }, { consentHealth: CONSENT_AUTORIZACAO_E_PRODUTOS }, { width, height: 900 });
  });
}

test('Reconectar mede 44px e não comprime a instituição no mobile', async () => {
  await comPagina(async page => {
    await abrirAba(page, 'Contas e categorias');
    await abrirAba(page, 'Conexões');
    const row = page.locator('.cfg-consent-row');
    const name = await row.locator('.trunc').boundingBox();
    const link = await row.getByText('Reconectar', { exact: true }).boundingBox();
    assert.ok(name && link && link.y > name.y);
    assert.ok(link.height >= 44, JSON.stringify(link));
    await assertNoOverflow(page, { label: 'Configuração consentimento 390px' });
  }, { consentHealth: [CONSENT_ERROR_FIXTURE] }, { width: 390, height: 844 });
});

test('bloco de candidatos de identidade: máscara renderizada, nunca o dígito real', async () => {
  await comPagina(async page => {
    await abrirAba(page, 'Automação');
    await page.getByText('•••••••••48').waitFor({ state: 'visible' });
    const bloco = page.locator('#cfg-identity');
    assert.equal(await bloco.count(), 1);
    assert.equal((await bloco.innerHTML()).includes('22222222222'), false);
    assert.equal(await page.locator('[data-identity-confirm="abc123"]').count(), 1);
    assert.equal(await page.locator('[data-identity-dismiss="abc123"]').count(), 1);
  }, {
    identityCandidates: [{ id: 'abc123', documentType: 'CPF', masked: '•••••••••48', institutionNames: ['Caixa Econômica Federal'] }],
  });
});

test('identidade pertence ao cartão de Automação', async () => {
  await comPagina(async page => {
    await abrirAba(page, 'Automação');
    const identity = page.locator('#cfg-identity');
    const owner = identity.locator('xpath=ancestor::section[contains(@class,"cfg-q")][1]');
    assert.equal(await owner.getAttribute('data-q'), 'automacao');
    assert.equal(await owner.getByRole('heading', { name: 'O que faz sozinho?' }).count(), 1);
    assert.equal(await identity.getByRole('heading', { name: 'Titulares detectados' }).count(), 1);
  }, { identityCandidates: [IDENTITY_FIXTURE] });
});

test('subtítulo de identidade segue a tipografia interna da Configuração', async () => {
  await comPagina(async page => {
    await abrirAba(page, 'Automação');
    const style = await page.locator('.cfg-subtitle').evaluate(el => {
      const computed = getComputedStyle(el);
      return {
        fontSize: computed.fontSize,
        fontWeight: computed.fontWeight,
        color: computed.color,
        marginTop: computed.marginTop,
        marginBottom: computed.marginBottom,
      };
    });
    assert.deepEqual(style, {
      fontSize: '14px',
      fontWeight: '600',
      color: 'rgb(221, 230, 242)',
      marginTop: '0px',
      marginBottom: '0px',
    });
  }, { identityCandidates: [IDENTITY_FIXTURE] });
});

test('ações Open Finance têm 44px e empilham sem apertar no mobile', async () => {
  await comPagina(async page => {
    await abrirAba(page, 'Automação');
    const row = page.locator('.cfg-identity-row');
    const content = await row.locator('.cfg-identity-inst').boundingBox();
    const actions = await row.locator('.cfg-identity-actions').boundingBox();
    assert.ok(content && actions && actions.y > content.y);
    for (const button of await row.locator('.cfg-identity-actions .btn').all()) {
      const box = await button.boundingBox();
      assert.ok(box && box.height >= 44, JSON.stringify(box));
    }
    await assertNoOverflow(page, { label: 'Configuração identidade 390px' });
  }, { identityCandidates: [IDENTITY_FIXTURE] }, { width: 390, height: 844 });
});

test('sem candidato nenhum, o bloco não é renderizado', async () => {
  await comPagina(async page => {
    await abrirAba(page, 'Automação');
    await page.locator('[data-q="automacao"]').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#cfg-identity').count(), 0);
  }, { identityCandidates: [] });
});

test('clicar Confirmar chama POST /api/identity-confirm com o id e some da lista', async () => {
  await comPagina(async page => {
    await abrirAba(page, 'Automação');
    await page.locator('[data-identity-confirm="abc123"]').click();
    await page.locator('[data-identity-confirm="abc123"]').waitFor({ state: 'detached' });
    const chamadas = await page.evaluate(() => /** @type {any} */ (window).__identityCalls);
    assert.equal(chamadas.length, 1);
    assert.equal(chamadas[0].url.endsWith('/api/identity-confirm'), true);
    assert.deepEqual(chamadas[0].body, { id: 'abc123' });
    assert.equal(await page.locator('#cfg-identity').count(), 0);
  }, {
    identityCandidates: [{ id: 'abc123', documentType: 'CPF', masked: '•••••••••48', institutionNames: ['CEF'] }],
  });
});

test('clicar Descartar pede confirmação; cancelar preserva o candidato', async () => {
  await comPagina(async page => {
    await abrirAba(page, 'Automação');
    await page.evaluate(() => { /** @type {any} */ (window).__confirmAnswer = false; });
    await page.locator('[data-identity-dismiss="abc123"]').click();
    assert.equal(await page.locator('[data-identity-dismiss="abc123"]').count(), 1, 'o candidato continua na lista');
    assert.equal(await page.evaluate(() => /** @type {any} */ (window).__identityCalls?.length || 0), 0,
      'cancelar não pode descartar no servidor');
    const corpos = await page.evaluate(() => /** @type {any} */ (window).__confirmBodies.map(b => b.text));
    assert.match(corpos.at(-1), /permanente/i, 'a confirmação avisa que o descarte não tem volta');

    await page.evaluate(() => { /** @type {any} */ (window).__confirmAnswer = true; });
    await page.locator('[data-identity-dismiss="abc123"]').click();
    await page.locator('[data-identity-dismiss="abc123"]').waitFor({ state: 'detached' });
    const chamadas = await page.evaluate(() => /** @type {any} */ (window).__identityCalls);
    assert.equal(chamadas.length, 1);
    assert.equal(chamadas[0].url.endsWith('/api/identity-dismiss'), true);
    assert.deepEqual(chamadas[0].body, { id: 'abc123' });
  }, {
    identityCandidates: [{ id: 'abc123', documentType: 'CPF', masked: '•••••••••48', institutionNames: ['CEF'] }],
  });
});

test('clicar Descartar chama POST /api/identity-dismiss com o id e some da lista', async () => {
  await comPagina(async page => {
    await abrirAba(page, 'Automação');
    await page.locator('[data-identity-dismiss="abc123"]').click();
    await page.locator('[data-identity-dismiss="abc123"]').waitFor({ state: 'detached' });
    const chamadas = await page.evaluate(() => /** @type {any} */ (window).__identityCalls);
    assert.equal(chamadas.length, 1);
    assert.equal(chamadas[0].url.endsWith('/api/identity-dismiss'), true);
    assert.deepEqual(chamadas[0].body, { id: 'abc123' });
  }, {
    identityCandidates: [{ id: 'abc123', documentType: 'CPF', masked: '•••••••••48', institutionNames: ['CEF'] }],
  });
});

const CONSENT_CHEIO = [
  { itemId: 'i1', institutionName: 'Banco Conectado Exemplo', state: 'connected' },
  { itemId: 'i2', institutionName: 'Banco Atualizando com Nome Bem Comprido Exemplo S.A.', state: 'updating' },
  { itemId: 'i3', institutionName: 'Banco Aguardando Exemplo', state: 'waiting-user-input' },
  { itemId: 'i4', institutionName: 'Banco Erro Exemplo', state: 'login-error' },
  { itemId: 'i5', institutionName: 'Banco Autorização Exemplo', state: 'authorization-expiring',
    authorizationExpiresAt: '2026-12-30T00:00:00.000Z' },
].map(item => ({ products: ['ACCOUNTS'], expiresAt: null, revokedAt: null,
  sourceUpdatedAt: '2026-08-25T10:00:00.000Z', ...item }));

/** Config com as credenciais da Pluggy salvas: o botão "Conectar banco" fica ativo. */
function comPluggy() {
  const p = comSegredos();
  p.pluggy = { clientId: 'cid', clientSecret: 'csecret', itemIds: [] };
  return p;
}

for (const width of [390, 1440]) {
  test(`estados novos na lista de conexões (${width}px): rótulos, ação e sem overflow`, async () => {
    await comPagina(async page => {
      await abrirAba(page, 'Conexões');
      const atualizando = page.locator('.cfg-consent-row', { hasText: 'Atualizando com Nome' });
      assert.equal((await atualizando.locator('.pill').textContent()).trim(), 'Atualizando');
      assert.equal(await atualizando.locator('.pill--mute').count(), 1);
      assert.equal(await atualizando.locator('a.btn, [data-pluggy-update]').count(), 0);
      const espera = page.locator('.cfg-consent-row', { hasText: 'Aguardando Exemplo' });
      assert.equal((await espera.locator('.pill').textContent()).trim(), 'Aguardando você');
      assert.equal(await espera.locator('[data-pluggy-update="i3"]').innerText(), 'Renovar');
      assert.equal(await espera.locator('a[href="https://passport.pluggy.ai"]').count(), 1, 'o Passport segue como alternativa');
      assert.match(await espera.locator('.cfg-consent-note').textContent(), /Banco Aguardando Exemplo\. Use Renovar .* conclua no Passport/);
      const autorizacao = page.locator('.cfg-consent-row', { hasText: 'Banco Autorização Exemplo' });
      assert.equal(await autorizacao.locator('[data-pluggy-update="i5"]').count(), 1);
      assert.equal(await autorizacao.locator('a[href="https://dashboard.pluggy.ai"]').count(), 1);
      const erro = page.locator('.cfg-consent-row', { hasText: 'Banco Erro Exemplo' });
      assert.equal(await erro.locator('a.btn[href="https://passport.pluggy.ai"]').count(), 1);
      await assertNoOverflow(page);
      if (process.env.CAPTURA_DIR) {
        await page.locator('[data-q="pluggy"]').screenshot({ path: `${process.env.CAPTURA_DIR}/cheio-${width}.png` });
      }
    }, { parametros: comPluggy(), consentHealth: CONSENT_CHEIO }, { width, height: 900 });
  });

  test(`sem conexões (${width}px): sem lista de consentimentos e com o botão de conectar em destaque`, async () => {
    await comPagina(async page => {
      await abrirAba(page, 'Conexões');
      assert.equal(await page.locator('.cfg-consent-row').count(), 0);
      assert.match(await page.locator('[data-pluggy-connect]').getAttribute('class'), /btn--primary/);
      await assertNoOverflow(page);
      if (process.env.CAPTURA_DIR) await page.locator('[data-q="pluggy"]').screenshot({ path: `${process.env.CAPTURA_DIR}/vazio-${width}.png` });
    }, { parametros: comPluggy(), consentHealth: [] }, { width, height: 900 });
  });
}

test('cartão sem limite da Pluggy: limite manual em USD é editável nas condições e salvo em centavos', async () => {
  const parametros = comSegredos();
  parametros.contas.push({ id: 'id-card-usd', rotulo: 'Cartão USD', papel: 'cartao' });
  await comPagina(async page => {
    await abrirAba(page, 'Contas e categorias');
    await abrirContas(page);
    const linha = page.locator('[data-conta-row]').last();
    const campo = linha.locator('[data-conta-field="limiteCartao"]');
    await campo.waitFor({ state: 'visible' });
    assert.match(await linha.locator('[data-conta-cartao]').textContent(), /US\$/);
    await campo.fill('2500,00');
    await page.click('#cfg-save');
    await page.waitForFunction(() => /** @type {any} */ (window).__puts.length === 1);
    const saved = await page.evaluate(() => /** @type {any} */ (window).__puts[0]);
    const card = saved.contas.find(/** @param {any} c */ c => c.id === 'id-card-usd');
    assert.equal(card.limiteCartao, 250000);
  }, { parametros });
});
