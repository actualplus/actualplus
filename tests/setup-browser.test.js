// tests/setup-browser.test.js
'use strict';
require('./_setup');

/**
 * O wizard de setup com o CSS, o modelo e a página reais. O que este arquivo
 * prova que o teste de modelo não alcança: que o documento montado pelos passos
 * preserva o que já existe no arquivo, que a senha intocada sobe como sentinela,
 * e que o fluxo feliz termina com o PUT e a tela de sucesso.
 */
const { test } = require('node:test');
const assert   = require('node:assert/strict');
const path     = require('node:path');
const fs       = require('node:fs');
const { chromium, webkit } = require('playwright');
const { createLocaleContext } = require('../lib/i18n.js');
const { localizeTemplate } = require('../lib/localized-template.js');
const { launchShared } = require('./_browser-pool.js');
const {
  addAppCss,
  chromiumLaunchOptions, installSharedFormatters, installDomStubs, loadWebScripts,
} = require('./_web-harness.js');
const { IPHONE_VIEWPORT, DESKTOP_VIEWPORT } = require('../tools/screenshots/viewports.js');

const ROOT = path.join(__dirname, '..');

/**
 * Monta a página com o CSS real, o modelo real e fetch stubado: /api/config
 * devolve um payload de first-run (valores vazios), o probe devolve catálogo
 * fixo e o PUT captura o corpo. `setupNeeded: false` monta o caso inverso,
 * em que a config já é válida e o wizard abre direto na tela de sucesso.
 * @param {import('playwright').Page} page
 * @param {{setupNeeded?: boolean, savedPassword?: boolean, savedApiKey?: boolean, savedBudget?: boolean, locale?: string,
 *   errors?: {path: string, message: string, code?: string}[], contas?: any[]}} [opts]
 */
async function renderSetup(page, opts = {}) {
  await page.route('**/static/fonts/*.woff2', route => route.fulfill({
    path: path.join(ROOT, 'web', 'fonts', path.basename(new URL(route.request().url()).pathname)),
    contentType: 'font/woff2',
  }));

  await page.route('**/static/icons/logo.svg', route => route.fulfill({ path: path.join(ROOT, 'web/icons/logo.svg'), contentType: 'image/svg+xml' }));
  const context = createLocaleContext(opts.locale || 'pt-BR');
  const partial = localizeTemplate(
    fs.readFileSync(path.join(ROOT, 'web', 'partials', 'setup.html'), 'utf8'),
    context);
  await page.setContent(`<meta name="viewport" content="width=device-width, initial-scale=1.0"><base href="http://actual.test/"><body class="bare-body">${partial}</body>`);
  await addAppCss(page);

  await installSharedFormatters(page);
  await installDomStubs(page);
  await loadWebScripts(page, ['configuracao-model.js', 'setup-model.js', 'setup.js']);

  const payload = {
    ok: true, setupNeeded: opts.setupNeeded !== false, errors: opts.errors || [],
    values: { actual: { serverUrl: '', password: '', budgetId: '', budgetName: '' },
              categorias: { investimento: '', reserva: '' }, contas: [] },
    schema: JSON.parse(JSON.stringify(require('../config/config-schema').SCHEMA)),
    secrets: { 'actual.password': Boolean(opts.savedPassword), 'actual.apiKey': Boolean(opts.savedApiKey) },
    keepSentinel: '__actualplus_keep__', version: 'v1',
  };
  if (opts.savedPassword || opts.savedApiKey) payload.values.actual.serverUrl = 'https://t.local';
  if (opts.savedBudget) {
    payload.values.actual.budgetId = 'b1';
    payload.values.actual.budgetName = 'Casa';
    payload.values.contas = /** @type {any} */ ([{ id: 'a1', rotulo: 'Nome histórico', papel: 'corrente', chequeEspecial: 1000 }]);
  }
  if (opts.contas) payload.values.contas = opts.contas;
  const catalog = {
    accounts: [{ id: 'a1', name: 'Conta Corrente A' }, { id: 'a2', name: 'Economias' }, { id: 'a3', name: 'Investimentos' }],
    categories: [{ id: 'c1', name: '🏠 Moradia', group: 'Fixos' },
      { id: 'c2', name: 'Economias', group: 'Xfers' }, { id: 'c3', name: 'Investimentos', group: 'Xfers' }],
    groups: [{ id: 'g1', name: 'Fixos', isIncome: false }],
  };
  await page.evaluate(({ payload, catalog }) => {
    const w = /** @type {any} */ (window);
    w.__puts = [];
    w.__saves = [];
    w.__reads = [];
    w.__forces = [];
    w.__probes = [];
    w.fetch = async (url, init) => {
      const u = String(url);
      if (u.includes('/api/setup/test-connection')) {
        const body = JSON.parse(init.body);
        w.__probes.push(body);
        return { ok: true, status: 200, json: async () => body.budgetId
          ? ({ ok: true, catalog })
          : ({ ok: true, budgets: [{ id: 'b1', name: 'Casa' }, { id: 'b2', name: 'Trabalho' }] }) };

      }
      if (u.includes('/api/force-sync')) {
        w.__forces.push(1);
        return { ok: true, status: 200, json: async () => ({ ok: true, queued: true }) };
      }
      if (init && init.method === 'PUT') {
        const body = JSON.parse(init.body);
        w.__saves.push({ url: u, version: body.version });
        w.__puts.push(body.values);
        return { ok: true, status: 200, json: async () => ({ ok: true, restartNeeded: [] }) };
      }
      w.__reads.push(u);
      return { ok: true, status: 200, json: async () => payload };
    };
    w.confirmDialog = async () => true;
  }, { payload, catalog });

  await page.evaluate(() => /** @type {any} */ (window).Pages.setup.init());
  await page.locator('#setup-content').waitFor({ state: 'visible', timeout: 15000 });
}

/** @param {(page: import('playwright').Page) => Promise<void>} fn */
async function comPagina(fn, opts = {}) {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await renderSetup(page, opts);
    await fn(page);
  } finally { await browser.close(); }
}


async function connect(page, password = 'senha-nova') {
  await page.fill('[data-setup-f="serverUrl"]', 'https://t.local');
  if (password) await page.fill('[data-setup-f="password"]', password);
  await page.click('#setup-test-btn');
  await page.locator('#setup-f-budgetId').waitFor();
  await page.selectOption('#setup-f-budgetId', 'b1');
  await page.waitForFunction(() => !/** @type {HTMLButtonElement} */ (document.getElementById('setup-next')).disabled);
}
async function classify(page) {
  await page.locator('[data-account-id="a2"] select').selectOption('reserva');
  await page.locator('[data-account-id="a3"] select').selectOption('investimento');
  await page.fill('[data-setup-f="investimento"]', 'Investimentos');
  await page.fill('[data-setup-f="reserva"]', 'Economias');
}

test('arquivo de configuração ausente não vira aviso: a Configuração inicial é quem o cria', async () => {
  await comPagina(async page => {
    assert.equal(await page.locator('#setup-note').isHidden(), true);
  }, { errors: [{ path: '', code: 'missing', message: 'Configuração ainda não criada.' }] });
  await comPagina(async page => {
    assert.equal(await page.locator('#setup-note').innerText(), 'Não consegui ler o arquivo.');
    await connect(page);
    await page.click('#setup-next');
    await classify(page);
    await page.click('#setup-next');
    await page.click('#setup-next');
    await page.locator('#setup-open-dashboard').waitFor();
    assert.equal(await page.locator('#setup-note').isHidden(), true, 'aviso some depois de salvar');
  }, { errors: [{ path: '', code: 'unreadable', message: 'Não consegui ler o arquivo.' }] });
});

test('erro em campo fora do assistente aparece no início com link para a seção', async () => {
  await comPagina(async page => {
    const box = page.locator('#setup-external');
    assert.equal(await box.isHidden(), false);
    assert.match(await box.innerText(), /Porta SMTP inválida/);
    assert.equal(await box.locator('a').getAttribute('href'), '/configuracao?aba=avisos');
    assert.match(await box.locator('a').innerText(), /Configuração/);
  }, { errors: [{ path: 'email.smtpPort', message: 'Porta SMTP inválida', code: 'config.validation.maximum' }] });
});

test('conta nula no arquivo não derruba o assistente e aponta a posição a corrigir', async () => {
  await comPagina(async page => {
    assert.equal(await page.locator('#setup-error').isHidden(), true);
    const note = page.locator('#setup-note');
    assert.equal(await note.isHidden(), false);
    assert.match(await note.innerText(), /posição: 1/);
  }, { contas: [null, { id: 'a1', rotulo: 'Conta Corrente A', papel: 'corrente' }] });
});

test('avançar marca o passo atual e leva o foco ao título do novo passo', async () => {
  await comPagina(async page => {
    await connect(page);
    await page.click('#setup-next');
    assert.equal(await page.getAttribute('li[data-step="2"]', 'aria-current'), 'step');
    assert.equal(await page.evaluate(() => /** @type {HTMLElement} */ (document.activeElement).id), 'setup-step-title');
    assert.equal(await page.locator('#setup-step-title').innerText(), 'Contas');
    await page.click('#setup-back');
    assert.equal(await page.getAttribute('li[data-step="1"]', 'aria-current'), 'step');
    assert.equal(await page.evaluate(() => /** @type {HTMLElement} */ (document.activeElement).id), 'setup-step-title');
    assert.equal(await page.locator('#setup-step-title').innerText(), 'Conexão');
  });
});

test('envio de host e senha descobre orçamentos; escolha carrega contas por ID para classificação', async () => {
  await comPagina(async page => {
    assert.equal(await page.locator('#setup-next').isDisabled(), true);
    assert.equal(await page.locator('[data-setup-f="budgetName"]').count(), 0);
    await connect(page);
    const probes = await page.evaluate(() => /** @type {any} */ (window).__probes);
    assert.equal(probes[0].budgetId, '');
    assert.equal(probes[1].budgetId, 'b1');
    assert.equal(await page.locator('#setup-f-budgetId option').count(), 3);
    await page.click('#setup-next');
    assert.equal(await page.locator('[data-setup-conta]').count(), 3);
    assert.equal(await page.locator('[data-f="id"], [data-f="rotulo"]').count(), 0);
    assert.match(await page.locator('#setup-card').innerText(), /Conta Corrente A/);
    assert.doesNotMatch(await page.locator('#setup-card').innerText(), /^a1$|^corrente$|^cartao$/m);
    assert.equal(await page.locator('#setup-next').isEnabled(), true);
    assert.equal(await page.locator('#setup-f-reserva').isHidden(), true);
    await classify(page);
    assert.equal(await page.locator('#setup-accounts-note').isHidden(), true);
    await page.click('#setup-next');
    assert.match(await page.locator('#setup-card').innerText(), /Casa/);
    await page.click('#setup-next');
    await page.waitForFunction(() => /** @type {any} */ (window).__puts.length > 0);
    const sent = await page.evaluate(() => /** @type {any} */ (window).__puts[0]);
    assert.equal(sent.actual.budgetId, 'b1');
    assert.equal(sent.actual.budgetName, 'Casa');
    assert.equal(sent.actual.password, 'senha-nova');
    assert.deepEqual(sent.contas, [
      { id: 'a1', rotulo: 'Conta Corrente A', papel: 'corrente' },
      { id: 'a2', rotulo: 'Economias', papel: 'reserva' },
      { id: 'a3', rotulo: 'Investimentos', papel: 'investimento' },
    ]);
    await page.click('#setup-sync-now');
    await page.waitForFunction(() => /** @type {any} */ (window).__forces.length > 0);
  });
});

test('duas contas no mesmo papel de pilar explicam a duplicidade e travam o avanço', async () => {
  await comPagina(async page => {
    await connect(page);
    await page.click('#setup-next');
    await page.locator('[data-account-id="a1"] select').selectOption('reserva');
    await page.locator('[data-account-id="a2"] select').selectOption('reserva');
    await page.locator('[data-account-id="a3"] select').selectOption('investimento');
    await page.fill('[data-setup-f="investimento"]', 'Investimentos');
    await page.fill('[data-setup-f="reserva"]', 'Economias');
    const note = page.locator('#setup-accounts-note');
    assert.equal(await note.isHidden(), false);
    assert.match(await note.innerText(), /2 contas de reserva/);
    assert.equal(await page.locator('#setup-next').isDisabled(), true);
    await page.locator('[data-account-id="a1"] select').selectOption('corrente');
    assert.equal(await note.isHidden(), true);
    assert.equal(await page.locator('#setup-next').isDisabled(), false);
  });
});

test('digitar categoria não relê a classificação de todas as contas', async () => {
  await comPagina(async page => {
    await connect(page);
    await page.click('#setup-next');
    await page.evaluate(() => {
      const w = /** @type {any} */ (window);
      w.__papelReads = 0;
      const docQuery = Document.prototype.querySelector;
      const elQuery = Element.prototype.querySelector;
      Document.prototype.querySelector = function (selector) {
        if (selector === '[data-f="papel"]') w.__papelReads += 1;
        return docQuery.call(this, selector);
      };
      Element.prototype.querySelector = function (selector) {
        if (selector === '[data-f="papel"]') w.__papelReads += 1;
        return elQuery.call(this, selector);
      };
    });
    await classify(page);
    await page.evaluate(() => { /** @type {any} */ (window).__papelReads = 0; });
    await page.fill('[data-setup-f="investimento"]', 'Investimentos');
    await page.fill('[data-setup-f="reserva"]', 'Economias');
    assert.equal(await page.evaluate(() => /** @type {any} */ (window).__papelReads), 0,
      'cada tecla não pode reler o papel das contas');
    await page.locator('[data-account-id="a2"] select').selectOption('reserva');
    assert.equal(await page.evaluate(() => /** @type {any} */ (window).__papelReads), 1,
      'só o seletor alterado é relido');
  });
});

test('renderizar contas usa índices por ID em vez de varrer as listas', async () => {
  await comPagina(async page => {
    await connect(page);
    const contas = Array.from({ length: 20 }, (_, i) => ({ id: `x${i}`, name: `Conta ${i}` }));
    const catalog = { accounts: contas, categories: [], groups: [] };
    const base = await page.evaluate(catalog => {
      const w = /** @type {any} */ (window);
      w.__listReads = 0;
      w.__baseProbes = w.__probes.length;
      const find = Array.prototype.find, some = Array.prototype.some;
      Array.prototype.find = function (...args) {
        w.__listReads += 1;
        return find.apply(this, args);
      };
      Array.prototype.some = function (...args) {
        w.__listReads += 1;
        return some.apply(this, args);
      };
      const original = w.fetch;
      w.fetch = async (url, init) => {
        const body = JSON.parse(init.body);
        if (!body.budgetId) return original(url, init);
        w.__probes.push(body);
        return { ok: true, status: 200, json: async () => ({ ok: true, catalog }) };
      };
      return w.__baseProbes;
    }, catalog);
    await page.click('#setup-test-btn');
    await page.waitForFunction(base => /** @type {any} */ (window).__probes.length > base, base);
    await page.waitForFunction(() => !/** @type {HTMLButtonElement} */ (document.getElementById('setup-next')).disabled);
    await page.evaluate(() => { /** @type {any} */ (window).__listReads = 0; });
    await page.click('#setup-next');
    const reads = await page.evaluate(() => /** @type {any} */ (window).__listReads);
    assert.ok(reads < 10, `renderização varreu listas ${reads} vez(es) para 20 contas`);
  });
});

test('senha salva é reutilizada no probe e preservada no documento', async () => {
  await comPagina(async page => {
    await connect(page, '');
    await page.click('#setup-next');
    await classify(page);
    await page.click('#setup-next');
    await page.click('#setup-next');
    await page.waitForFunction(() => /** @type {any} */ (window).__puts.length > 0);
    assert.equal(await page.evaluate(() => /** @type {any} */ (window).__puts[0].actual.password), '__actualplus_keep__');
  }, { savedPassword: true });
});

test('chave de API sem senha descobre orçamentos, vai ao probe e sobe no documento', async () => {
  await comPagina(async page => {
    const campo = page.locator('[data-setup-f="apiKey"]');
    assert.equal(await campo.getAttribute('type'), 'password', 'a chave é mascarada');
    assert.match(await page.locator('#setup-apikey-help').innerText(), /Configurações → Segurança/);
    await page.fill('[data-setup-f="serverUrl"]', 'https://t.local');
    await page.fill('[data-setup-f="apiKey"]', 'actual_chave-digitada');
    await page.click('#setup-test-btn');
    await page.locator('#setup-f-budgetId').waitFor();
    await page.selectOption('#setup-f-budgetId', 'b1');
    await page.waitForFunction(() => !/** @type {HTMLButtonElement} */ (document.getElementById('setup-next')).disabled);
    const probes = await page.evaluate(() => /** @type {any} */ (window).__probes);
    assert.equal(probes[0].apiKey, 'actual_chave-digitada');
    assert.equal(probes[0].password, '');
    await page.click('#setup-next');
    await classify(page);
    await page.click('#setup-next');
    await page.click('#setup-next');
    await page.waitForFunction(() => /** @type {any} */ (window).__puts.length > 0);
    const actual = await page.evaluate(() => /** @type {any} */ (window).__puts[0].actual);
    assert.equal(actual.apiKey, 'actual_chave-digitada');
    assert.equal(actual.password, '__actualplus_keep__');
  });
});

test('chave de API salva é reutilizada no probe e preservada no documento', async () => {
  await comPagina(async page => {
    const placeholder = await page.locator('[data-setup-f="apiKey"]').getAttribute('placeholder');
    assert.match(placeholder || '', /manter a chave salva/);
    await connect(page, '');
    await page.click('#setup-next');
    await classify(page);
    await page.click('#setup-next');
    await page.click('#setup-next');
    await page.waitForFunction(() => /** @type {any} */ (window).__puts.length > 0);
    assert.equal(await page.evaluate(() => /** @type {any} */ (window).__puts[0].actual.apiKey), '__actualplus_keep__');
  }, { savedApiKey: true });
});

test('senha incorreta impede avançar e mostra a resposta do servidor', async () => {
  await comPagina(async page => {
    await page.evaluate(() => {
      const w = /** @type {any} */ (window);
      w.fetch = async () => ({ ok: true, json: async () => ({ ok: false, error: 'senha incorreta' }) });
    });
    await page.fill('[data-setup-f="serverUrl"]', 'https://t.local');
    await page.fill('[data-setup-f="password"]', 'errada');
    await page.click('#setup-test-btn');
    await page.locator('#setup-test-result').filter({ hasText: 'senha incorreta' }).waitFor();
    assert.equal(await page.locator('#setup-next').isDisabled(), true);
    assert.equal(await page.locator('#setup-f-budgetId').count(), 0);
  });
});

test('Não incluir remove uma conta do documento; classificar novamente restaura o ID', async () => {
  await comPagina(async page => {
    await connect(page);
    await page.click('#setup-next');
    const account = page.locator('[data-account-id="a1"] select');
    await account.selectOption('');
    await account.selectOption('corrente');
    await account.selectOption('');
    await classify(page);
    await page.click('#setup-next');
    await page.click('#setup-next');
    await page.waitForFunction(() => /** @type {any} */ (window).__puts.length > 0);
    assert.deepEqual(await page.evaluate(() => /** @type {any} */ (window).__puts[0].contas.map(c => c.id)), ['a2', 'a3']);
  });
});

test('Não incluir sobrevive a voltar e recarregar o mesmo orçamento', async () => {
  await comPagina(async page => {
    await connect(page);
    await page.click('#setup-next');
    await page.locator('[data-account-id="a1"] select').selectOption('');
    await page.click('#setup-back');
    await page.click('#setup-test-btn');
    await page.waitForFunction(() => !/** @type {HTMLButtonElement} */ (document.getElementById('setup-next')).disabled);
    await page.click('#setup-next');
    assert.equal(await page.locator('[data-account-id="a1"] select').inputValue(), '');
    await classify(page);
    await page.click('#setup-next');
    await page.click('#setup-next');
    await page.waitForFunction(() => /** @type {any} */ (window).__puts.length > 0);
    assert.deepEqual(await page.evaluate(() => /** @type {any} */ (window).__puts[0].contas.map(c => c.id)), ['a2', 'a3']);
  });
});

test('alterar servidor invalida orçamentos e contas já carregados', async () => {
  await comPagina(async page => {
    await connect(page);
    await page.fill('[data-setup-f="serverUrl"]', 'https://outro.local');
    assert.equal(await page.locator('#setup-next').isDisabled(), true);
    assert.equal(await page.locator('#setup-budget-selection').isHidden(), true);
    await page.click('#setup-test-btn');
    await page.locator('#setup-f-budgetId').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#setup-f-budgetId').inputValue(), '');
    assert.equal(await page.locator('#setup-next').isDisabled(), true);
  });
});

test('resposta antiga não valida credenciais modificadas durante o probe', async () => {
  await comPagina(async page => {
    await page.evaluate(() => {
      const w = /** @type {any} */ (window);
      const original = w.fetch;
      w.__releaseProbe = null;
      w.fetch = async (url, init) => {
        const body = JSON.parse(init.body);
        if (body.password === 'antiga') await new Promise(resolve => { w.__releaseProbe = resolve; });
        return original(url, init);
      };
    });
    await page.fill('[data-setup-f="serverUrl"]', 'https://t.local');
    await page.fill('[data-setup-f="password"]', 'antiga');
    await page.click('#setup-test-btn');
    await page.waitForFunction(() => /** @type {any} */ (window).__releaseProbe !== null);
    await page.fill('[data-setup-f="password"]', 'nova');
    await page.evaluate(() => /** @type {any} */ (window).__releaseProbe());
    await page.waitForFunction(() => !/** @type {HTMLButtonElement} */ (document.getElementById('setup-test-btn')).disabled);
    assert.equal(await page.locator('#setup-f-budgetId').count(), 0);
    await page.click('#setup-test-btn');
    await page.locator('#setup-f-budgetId').waitFor();
    const probes = await page.evaluate(() => /** @type {any} */ (window).__probes);
    assert.equal(probes.at(-1).password, 'nova');
    assert.equal(await page.locator('#setup-next').isDisabled(), true);
  });
});

test('servidor sem orçamentos orienta criação e mantém avanço bloqueado', async () => {
  await comPagina(async page => {
    await page.evaluate(() => {
      /** @type {any} */ (window).fetch = async () => ({ ok: true, json: async () => ({ ok: true, budgets: [] }) });
    });
    await page.fill('[data-setup-f="serverUrl"]', 'https://t.local');
    await page.fill('[data-setup-f="password"]', 'senha');
    await page.click('#setup-test-btn');
    await page.locator('#setup-test-result').filter({ hasText: 'Crie ou importe' }).waitFor();
    assert.equal(await page.locator('#setup-next').isDisabled(), true);
  });
});

test('orçamento sem contas orienta criação no Actual Budget', async () => {
  await comPagina(async page => {
    await page.evaluate(() => {
      const w = /** @type {any} */ (window), original = w.fetch;
      w.fetch = async (url, init) => JSON.parse(init.body).budgetId
        ? ({ ok: true, json: async () => ({ ok: true, catalog: { accounts: [] } }) }) : original(url, init);
    });
    await page.fill('[data-setup-f="serverUrl"]', 'https://t.local');
    await page.fill('[data-setup-f="password"]', 'senha');
    await page.click('#setup-test-btn');
    await page.locator('#setup-f-budgetId').waitFor();
    await page.selectOption('#setup-f-budgetId', 'b1');
    await page.locator('#setup-test-result').filter({ hasText: 'Crie as contas' }).waitFor();
    assert.equal(await page.locator('#setup-next').isDisabled(), true);
  });
});

test('config válida exibe conclusão; erros de validação do PUT aparecem no toast', async () => {
  await comPagina(async page => assert.match(await page.locator('#setup-card').innerText(), /Configuração pronta/), { setupNeeded: false });
  await comPagina(async page => {
    await connect(page);
    await page.click('#setup-next');
    await classify(page);
    await page.evaluate(() => {
      const w = /** @type {any} */ (window), original = w.fetch;
      w.__toasts = [];
      w.showToast = msg => w.__toasts.push(msg);
      w.fetch = async (url, init) => init?.method === 'PUT'
        ? ({ ok: false, json: async () => ({ ok: false, errors: [{ message: 'Erro de validação' }] }) }) : original(url, init);
    });
    await page.click('#setup-next');
    await page.click('#setup-next');
    await page.waitForFunction(() => /** @type {any} */ (window).__toasts.length > 0);
    assert.match(await page.evaluate(() => /** @type {any} */ (window).__toasts[0]), /Erro de validação/);
  });
});

test('classificação de contas cabe em desktop e WebKit mobile', async t => {
  for (const [name, engine, viewport] of [
    ['desktop', chromium, DESKTOP_VIEWPORT],
    ['mobile', webkit, IPHONE_VIEWPORT],
  ]) {
    await t.test(String(name), async subtest => {
      let browser;
      try { browser = await launchShared(/** @type {import('playwright').BrowserType} */ (engine)); }
      catch (error) { if (name !== 'mobile') throw error; subtest.skip('WebKit indisponível (npx playwright install webkit && sudo npx playwright install-deps)'); return; }
      try {
        const page = await browser.newPage({ viewport: /** @type {any} */ (viewport), isMobile: name === 'mobile', hasTouch: name === 'mobile' });
        await renderSetup(page);
        assert.equal(await page.evaluate(() => innerWidth), /** @type {{width:number}} */ (viewport).width);
        await connect(page);
        await page.click('#setup-next');
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        await classify(page);
        await page.click('#setup-next');
        await page.click('#setup-next');
        await page.waitForFunction(() => /** @type {any} */ (window).__puts.length > 0);
      } finally { await browser.close(); }
    });
  }
});


test('envio explícito recarrega orçamento salvo e preserva rótulo histórico por ID', async () => {
  await comPagina(async page => {
    assert.equal(await page.evaluate(() => /** @type {any} */ (window).__probes.length), 0);
    await page.click('#setup-test-btn');
    await page.waitForFunction(() => !/** @type {HTMLButtonElement} */ (document.getElementById('setup-next')).disabled);
    await page.click('#setup-next');
    assert.match(await page.locator('#setup-card').innerText(), /Conta Corrente A/);
    await classify(page);
    await page.click('#setup-next');
    await page.click('#setup-next');
    await page.waitForFunction(() => /** @type {any} */ (window).__puts.length > 0);
    const account = await page.evaluate(() => /** @type {any} */ (window).__puts[0].contas[0]);
    assert.equal(account.rotulo, 'Nome histórico');
    assert.equal(account.chequeEspecial, 1000);
    assert.equal(account.id, 'a1');
  }, { savedPassword: true, savedBudget: true });
});


test('digitar credenciais e abrir configuração salva não conecta; Enter envia uma vez', async () => {
  await comPagina(async page => {
    await page.fill('[data-setup-f="serverUrl"]', 'https://t.local');
    await page.locator('[data-setup-f="password"]').pressSequentially('senha-completa', { delay: 80 });
    await page.waitForTimeout(900);
    assert.equal(await page.evaluate(() => /** @type {any} */ (window).__probes.length), 0);
    assert.equal(await page.locator('#setup-next').isDisabled(), true);
    await page.locator('[data-setup-f="password"]').press('Enter');
    await page.locator('#setup-f-budgetId').waitFor();
    assert.equal(await page.evaluate(() => /** @type {any} */ (window).__probes.length), 1);
  });
  await comPagina(async page => {
    await page.waitForTimeout(900);
    assert.equal(await page.evaluate(() => /** @type {any} */ (window).__probes.length), 0);
  }, { savedPassword: true, savedBudget: true });
});

test('o assistente lê e grava só pela rota enxuta, devolvendo a versão lida', async () => {
  await comPagina(async page => {
    await connect(page);
    await page.click('#setup-next');
    await classify(page);
    await page.click('#setup-next');
    await page.click('#setup-next');
    await page.locator('#setup-open-dashboard').waitFor();
    assert.deepEqual(await page.evaluate(() => /** @type {any} */ (window).__reads), ['/api/setup/config']);
    assert.deepEqual(await page.evaluate(() => /** @type {any} */ (window).__saves),
      [{ url: '/api/setup/config', version: 'v1' }]);
  });
});

test('categoria inexistente avisa no campo e trava o avanço até a correção', async () => {
  await comPagina(async page => {
    await connect(page);
    await page.click('#setup-next');
    await classify(page);
    const field = page.locator('[data-setup-f="investimento"]');
    const warning = page.locator('#setup-f-investimento-warning');
    assert.equal(await warning.isHidden(), true);
    await field.fill('Investimentoz');
    assert.match(await warning.innerText(), /“Investimentoz” não existe neste orçamento/);
    assert.equal(await field.getAttribute('aria-invalid'), 'true');
    assert.equal(await field.getAttribute('aria-describedby'), 'setup-f-investimento-warning');
    assert.equal(await page.locator('#setup-next').isDisabled(), true);
    assert.match(await page.locator('#setup-next-hint').innerText(), /categorias que existam/);
    await field.fill('Investimentos');
    assert.equal(await warning.isHidden(), true);
    assert.equal(await field.getAttribute('aria-invalid'), null);
    assert.equal(await page.locator('#setup-next').isDisabled(), false);
  });
});

test('categoria salva que sumiu do orçamento é sinalizada ao abrir o passo', async () => {
  await comPagina(async page => {
    // O stub devolve sempre o mesmo objeto: muda o salvo e reabre o assistente.
    await page.evaluate(async () => {
      const w = /** @type {any} */ (window);
      const saved = await (await w.fetch('/api/setup/config')).json();
      saved.values.categorias = { investimento: 'Investimentos', reserva: 'Aposentada' };
      saved.values.contas = [{ id: 'a2', rotulo: 'Economias', papel: 'reserva' }];
      w.Pages.setup.teardown();
      await w.Pages.setup.init();
    });
    await page.click('#setup-test-btn');
    await page.waitForFunction(() => !/** @type {HTMLButtonElement} */ (document.getElementById('setup-next')).disabled);
    await page.click('#setup-next');
    assert.match(await page.locator('#setup-f-reserva-warning').innerText(),
      /salva “Aposentada” não existe mais/);
    assert.equal(await page.locator('#setup-next').isDisabled(), true);
  }, { savedPassword: true, savedBudget: true });
});

test('conflito ao salvar mantém o assistente aberto e oferece recarregar', async () => {
  await comPagina(async page => {
    await connect(page);
    await page.click('#setup-next');
    await classify(page);
    await page.click('#setup-next');
    await page.evaluate(() => {
      const w = /** @type {any} */ (window), original = w.fetch;
      w.fetch = async (url, init) => init?.method === 'PUT'
        ? ({ ok: false, status: 409, json: async () => ({ ok: false, code: 'conflict', error: 'Mudou em outra aba.' }) })
        : original(url, init);
    });
    await page.click('#setup-next');
    const box = page.locator('#setup-conflict');
    await box.waitFor({ state: 'visible' });
    assert.match(await box.innerText(), /Mudou em outra aba\./);
    assert.equal(await box.getByRole('button', { name: 'Recarregar dados' }).count(), 1);
    assert.equal(await box.evaluate(el => el === document.activeElement), true);
    assert.equal(await page.locator('#setup-open-dashboard').count(), 0);
  });
});
