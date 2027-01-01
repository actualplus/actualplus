'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { createFakeServer } = require('../tools/screenshots/' + 'generate.js');
const { IPHONE_VIEWPORT } = require('../tools/screenshots/viewports.js');
const {
  addAppCss,
  ROOT, DEMO_NOW, chromiumLaunchOptions, installLocale, installSharedFormatters, installDomStubs, loadWebScripts, assertNoOverflow,
  semNbsp,
} = require('./_web-harness.js');

function transactions() {
  const rows = Array.from({ length: 26 }, (_, index) => ({
    id: `expense-${index}`,
    date: `2026-05-${String(28 - index).padStart(2, '0')}`,
    amount: -1000,
    description: `Despesa ${index + 1}`,
    categoryName: 'Outros',
    transferAccount: null,
  }));
  return [
    {
      id: 'income',
      date: '2026-05-31',
      amount: 10000,
      description: 'Salário',
      categoryName: 'Receitas',
      transferAccount: null,
    },
    {
      id: 'transfer',
      date: '2026-05-30',
      amount: -5000,
      description: 'Transferência',
      categoryName: null,
      accountName: 'Investimentos',
      transferAccount: 'Conta destino',
    },
    ...rows,
  ];
}

function availablePayload() {
  return {
    ok: true,
    month: '2026-05',
    isCurrentMonth: false,
    accounts: {
      onBudget: [
        {
          id: 'investment',
          name: 'Investimentos',
          accountType: 'investment',
          balance: 4720000,
          transactionCount: 28,
          transactions: transactions(),
        },
        {
          id: 'savings',
          name: 'Economias',
          accountType: 'savings',
          balance: 100000,
          transactionCount: 0,
          transactions: [],
        },
      ],
      offBudget: [],
    },
    scope: {
      source: 'AB_ACCOUNTS',
      omittedOpenAccounts: ['Conta fora da configuração'],
    },
    overdraft: [],
    overdraftAsOf: 'unavailable-historical',
    netWorthHistory: { '2026-04': 4500000, '2026-05': 4820000 },
  };
}

/** Payload com Conta Corrente A e cartão marcados — o fixture sintético que motivou a vista. */
function favoritasPayload(favorites = ['cef', 'mpvisa']) {
  const txns = (prefix) => [
    { id: `${prefix}-1`, date: '2026-05-28', amount: -41290, description: 'Mercado', categoryName: 'Mercado', transferAccount: null },
    { id: `${prefix}-2`, date: '2026-05-27', amount: -8640, description: 'Farmácia', categoryName: 'Saúde', transferAccount: null },
  ];
  const account = (id, name, accountType, balance) => ({
    id, name, accountType, balance, transactionCount: 2, transactions: txns(id),
  });
  return {
    ok: true,
    month: '2026-05',
    isCurrentMonth: true,
    accounts: {
      onBudget: [
        account('cef', 'Conta Corrente A', 'checking', -421280),
        account('nubank', 'Conta B', 'checking', 128410),
        account('mpvisa', 'Cartão Visa A', 'creditCard', -184735),
        account('itau', 'Itaú', 'checking', 341000),
      ],
      offBudget: [account('reserva', 'Reserva', 'savings', 4820315)],
    },
    scope: { omittedOpenAccounts: [] },
    overdraft: [],
    overdraftAsOf: 'current',
    netWorthHistory: {},
    favorites,
  };
}

async function renderContas(page, payload, opts = {}) {
  await page.clock.setFixedTime(DEMO_NOW);
  const base = opts.realCss ? '<base href="http://actual.test/">' : '';
  // O mesmo meta das páginas reais: sem ele o WebKit com `isMobile` monta o
  // layout em 980px e o toque não cai no elemento.
  const meta = opts.mobile
    ? '<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">' : '';
  if (opts.realCss) {
    await page.route('**/static/fonts/*.woff2', route => route.fulfill({
      path: path.join(ROOT, 'web', 'fonts', path.basename(new URL(route.request().url()).pathname)),
      contentType: 'font/woff2',
    }));
  }
  await page.setContent(`${meta}${base}
    <style>
      .cat-body, .txn-list { display: none; }
      .cat-group.open > .cat-body, .acct-row.open + .txn-list { display: block; }
    </style>
    <div id="cnt-loading"></div>
    <div id="cnt-error" hidden></div>
    <div id="cnt-content" hidden>
      <div id="cnt-nav-mount"></div>
      <header id="cnt-head" class="phead">
        <div class="phead-top">
          <div id="cnt-nav-mount-inner" class="phead-month"></div>
          <div class="phead-r"></div>
        </div>
        <div class="phead-ctx" hidden></div>
      </header>
      <div id="cnt-attention"></div>
      <div id="cnt-accounts"></div>
      <div id="cnt-fgts"></div>
      <div id="cnt-debts"></div>
      <div id="cnt-investments"></div>
    </div>
  `);
  if (opts.realCss) await addAppCss(page);
  await installSharedFormatters(page);
  await installLocale(page);
  await installDomStubs(page);
  await page.evaluate(data => {
    const w = /** @type {any} */ (window);
    w.__contasPayload = data;
    // O mês "de hoje" é fixado pelo payload para o teste poder exercitar tanto a
    // visão do mês corrente quanto a de um mês fechado.
    w.todayMonth = () => (data.isCurrentMonth ? data.month : '2026-07');
    w.getViewMonth = () => data.month;
    // A revalidação em segundo plano chega pelo `onUpdate` do carregador: o
    // teste guarda as opções para poder entregar o payload fresco quando quiser.
    w.cachedFetch = async (url, opts) => {
      if (opts && opts.onUpdate) w.__cachedFetchOpts = opts;
      return { data: w.__contasPayload };
    };
    // Dublê no LIMITE (o widget de month-nav), para o teste poder disparar a
    // troca de mês pelo mesmo caminho que o usuário dispara.
    w.mountMonthNav = (_el, opts) => {
      w.__onMonth = opts.onMonth;
      return { render() {}, destroy() {} };
    };
    // Registra os POSTs em vez de bater na rede.
    w.__posts = [];
    w.__postResponse = () => ({ ok: true, favorites: ['cef', 'mpvisa', 'nubank'] });
    w.fetch = async (url, opts) => {
      w.__posts.push({ url, body: JSON.parse(opts.body) });
      const payload = w.__postResponse();
      return { status: payload.status || 200, json: async () => payload };
    };
  }, payload);
  await loadWebScripts(page, ['contas-model.js', 'contas.js']);
  // As seções nascem recolhidas. Os testes de layout em tela larga partem delas abertas, como se o usuário
  // já as tivesse aberto; os de telefone (até 480px) seguem abrindo-as no toque, como antes.
  const telefone = await page.evaluate(() => matchMedia('(max-width: 480px)').matches);
  if (opts.secoesRecolhidas !== true && !telefone) {
    await page.evaluate(() => {
      for (const chave of ['contas.fgts', 'contas.dividas', 'contas.investimentos']) /** @type {any} */ (window).Dobras.set(chave, true);
    });
  }
  await page.evaluate(() => /** @type {any} */ (window).Pages.contas.init(document.body));
}

test('CONTAS sincroniza expansão e apresenta transações', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderContas(page, availablePayload());

  const group = page.locator('.cat-hdr').first();
  const groupPanelId = await group.getAttribute('aria-controls');
  assert.ok(groupPanelId);
  await group.click();
  assert.equal(await group.getAttribute('aria-expanded'), 'true');

  const row = page.locator('.acct-row[data-account-id="investment"]');
  const panelId = await row.locator('.acct-toggle').getAttribute('aria-controls');
  assert.ok(panelId);
  const panel = page.locator(`#${panelId}`);

  await row.locator('.acct-toggle').click();
  assert.equal(await row.locator('.acct-toggle').getAttribute('aria-expanded'), 'true');
  assert.equal(await panel.getAttribute('aria-hidden'), 'false');
  assert.equal(await panel.isVisible(), true);

  await row.locator('.acct-toggle').press('Enter');
  assert.equal(await row.locator('.acct-toggle').getAttribute('aria-expanded'), 'false');
  assert.equal(await panel.isVisible(), false);

  await row.locator('.acct-toggle').press(' ');
  assert.equal(await row.locator('.acct-toggle').getAttribute('aria-expanded'), 'true');
  assert.equal(await panel.isVisible(), true);

  await page.locator('.acct-row[data-account-id="savings"]').locator('.acct-toggle').click();
  const text = await page.locator('#cnt-content').innerText();
  assert.match(text, /20 de 28 lançamentos no mês/);
  assert.match(text, /Conta destino/);
  assert.match(text, /2 de 2 contas entram no patrimônio em reais/);
  assert.match(await page.locator('.account-scope-note').getAttribute('data-tooltip') || '',
    /Conta fora da configuração/);
  assert.match(text, /limite atual não foi aplicado/i);

  assert.match(await page.locator('.txn-val.val-pos').first().innerText(), /^\+R\$/);
  assert.equal(await page.locator('.txn-transfer').first().innerText(), 'para Conta destino');

  await page.evaluate(async () => {
    const pages = /** @type {any} */ (window).Pages;
    pages.contas.teardown();
    await pages.contas.init(document.body);
  });
  const groupAfterRevisit = page.locator('.cat-hdr').first();
  assert.equal(
    await groupAfterRevisit.getAttribute('aria-expanded'),
    'true',
    'uma revisita SPA restaura a escolha salva do aparelho',
  );
  await groupAfterRevisit.click();
  assert.equal(await groupAfterRevisit.getAttribute('aria-expanded'), 'false');
  await groupAfterRevisit.click();
  assert.equal(
    await groupAfterRevisit.getAttribute('aria-expanded'),
    'true',
    'uma revisita SPA não pode duplicar os listeners e cancelar o clique',
  );
});

/** Perfil financeiro de cheque especial pronto para fixture de teste. */
function overdraftProfile({
  contracted = 100000, used = 0, unarranged = 0, tier = 'ok',
  origin = 'pluggy-current', sourceState = 'current', sourceUpdatedAt = '2026-05-20T10:00:00.000Z',
} = {}) {
  const available = Math.max(0, contracted - used);
  return {
    kind: 'bank', currency: 'BRL', sourceState, sourceUpdatedAt,
    creditCard: null,
    overdraft: {
      contracted, used, available, unarranged,
      pct: contracted > 0 ? used / contracted : null,
      tier, usageEstimated: false, origin,
    },
  };
}

test('CONTAS: cheque especial vive na linha da conta, não num card no topo', async t => {
  // O glass card "Cheque especial" imprimia o mesmo dado a ~200px da conta a que
  // ele se referia. Agora o badge e o meter ficam na própria linha, que é onde
  // se age sobre o limite.
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();

  const payload = {
    ok: true,
    month: '2026-05',
    isCurrentMonth: true,
    accounts: {
      onBudget: [{
        id: 'critica',
        name: 'Conta crítica',
        accountType: 'checking',
        balance: -80000,
        transactionCount: 0,
        transactions: [],
        financialProfile: overdraftProfile({ contracted: 100000, used: 80000, tier: 'critico' }),
      }],
      offBudget: [],
    },
    scope: { omittedOpenAccounts: [] },
    overdraft: [{ name: 'Conta crítica', limit: 100000, currency: 'BRL' }],
    overdraftAsOf: 'current',
    netWorthHistory: {},
  };
  await renderContas(page, payload);

  assert.equal(await page.locator('.glass-row').count(), 0,
    'o glassrow não pode sobreviver à migração para o cabeçalho');
  assert.equal(await page.locator('.acct-row .acct-flag').count(), 1,
    'o badge de limite tem de estar na linha da conta');
  assert.match(await page.locator('.acct-row .acct-flag').innerText(), /80% do cheque especial/);
  const badgeTip = semNbsp(await page.locator('.acct-row .acct-flag').getAttribute('data-tooltip') || '');
  assert.match(badgeTip, /Usado: R\$ 800,00/);
  assert.match(badgeTip, /Limite do cheque especial: R\$ 1\.000,00/);
  assert.equal(await page.locator('.acct-row .od-meter').count(), 1,
    'o meter acompanha o badge, na mesma faixa de estado');
});

test('CONTAS: barra de uso na faixa inteira e selos na linha de baixo, em qualquer largura', async t => {
  // Antes o arranjo era efeito colateral do flex-wrap: com selo curto a barra
  // encolhia para o piso de 80px e cabia ao lado; com selo longo ("… do cheque
  // especial") quebrava e a barra crescia. O mesmo dado saía em dois desenhos
  // conforme a largura do texto e do telefone. Agora a barra ocupa a área de
  // status e os selos ficam abaixo, à esquerda, para cartão, conta corrente e
  // dívida — em qualquer largura.
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());

  const conta = (id, name, accountType, financialProfile) => ({
    id, name, accountType, balance: -100000, transactionCount: 0, transactions: [], financialProfile,
  });
  const payload = {
    ok: true, month: '2026-08', isCurrentMonth: true,
    accounts: {
      onBudget: [
        conta('cartao', 'Cartão Visa A', 'creditCard', {
          kind: 'credit-card', currency: 'BRL', sourceState: 'current',
          sourceUpdatedAt: '2026-08-24T10:00:00.000Z', overdraft: null,
          creditCard: {
            totalLimit: 1000000, availableLimit: 10000, usedLimit: 990000,
            flexible: false, customizedLimit: null, lines: [],
            pct: 990000 / 1000000, tier: 'critico', origin: 'pluggy-current',
          },
        }),
        conta('corrente', 'Banco Exemplo', 'checking', overdraftProfile({
          contracted: 1000000, used: 989000, tier: 'critico',
        })),
      ],
      offBudget: [
        conta('divida', 'Empréstimo B', 'loan', overdraftProfile({
          contracted: 0, used: 500000, tier: 'unknown', origin: 'legacy-fallback',
        })),
      ],
    },
    scope: { omittedOpenAccounts: [] }, overdraft: [], overdraftAsOf: 'current',
    netWorthHistory: {},
  };

  for (const width of [390, 1440]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    await renderContas(page, payload, { realCss: true });
    while (await page.locator('.cat-hdr[aria-expanded="false"]').count()) {
      await page.locator('.cat-hdr[aria-expanded="false"]').first().click();
    }

    for (const id of ['cartao', 'corrente']) {
      const linha = page.locator(`.acct-row[data-account-id="${id}"]`);
      const status = linha.locator('.acct-status');
      const barra = linha.locator('.od-meter');
      const selo = linha.locator('.acct-flag');
      await selo.waitFor();
      const caixaStatus = await status.boundingBox();
      const caixaBarra = await barra.boundingBox();
      const caixaSelo = await selo.boundingBox();
      assert.ok(caixaStatus && caixaBarra && caixaSelo,
        `${width}/${id}: barra ou selo sem caixa visível`);
      assert.ok(Math.abs(caixaBarra.width - caixaStatus.width) <= 1,
        `${width}/${id}: barra com ${Math.round(caixaBarra.width)}px na área de `
        + `${Math.round(caixaStatus.width)}px`);
      assert.ok(caixaSelo.y >= caixaBarra.y + caixaBarra.height - 0.5,
        `${width}/${id}: selo divide a linha com a barra (${JSON.stringify({ caixaBarra, caixaSelo })})`);
      assert.ok(Math.abs(caixaSelo.x - caixaStatus.x) <= 1,
        `${width}/${id}: selo desalinhado da barra à esquerda`);
    }

    const divida = page.locator('.acct-row[data-account-id="divida"]');
    const seloDivida = divida.locator('.acct-flag');
    await seloDivida.waitFor();
    assert.equal(await divida.locator('.od-meter').count(), 0,
      `${width}: conta sem barra não pode reservar espaço de barra`);
    const caixaSelo = await seloDivida.boundingBox();
    const caixaStatus = await divida.locator('.acct-status').boundingBox();
    assert.ok(caixaSelo && caixaStatus
      && Math.abs(caixaStatus.height - caixaSelo.height) <= 2,
    `${width}: selo sozinho deixou espaço vazio de barra na faixa`);

    if (width === 390) {
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        true, 'a faixa de status vazou horizontalmente a 390px');
    }
    await page.close();
  }
});

test('CONTAS: selo de cheque especial fica visível e inteiro a 390px (F3.3, P5)', async t => {
  // Estrela + nome + selo viviam no mesmo span truncável (.acct-n). No iPhone
  // "Conta Corrente A" virava "Conta Corrente A …" e "299,7% do limite" desaparecia — com 80px livres
  // na própria linha. O nome agora é o único trecho que trunca; o selo é
  // irmão de largura fixa (flex: none) e nunca perde conteúdo para a ellipsis.
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });

  const payload = {
    ok: true,
    month: '2026-05',
    isCurrentMonth: true,
    accounts: {
      onBudget: [{
        id: 'cef',
        name: 'Conta Corrente A',
        accountType: 'checking',
        balance: -299690,
        transactionCount: 0,
        transactions: [],
        financialProfile: overdraftProfile({ contracted: 100000, used: 299690, tier: 'estouro' }),
      }],
      offBudget: [],
    },
    scope: { omittedOpenAccounts: [] },
    overdraft: [{ name: 'Conta Corrente A', limit: 100000, currency: 'BRL' }],
    overdraftAsOf: 'current',
    netWorthHistory: {},
  };
  await renderContas(page, payload, { realCss: true });
  // O grupo nasce fechado (v2.135.2) — a linha só existe visível depois do
  // toque no cabeçalho do grupo, como o usuário real precisa fazer.
  await page.locator('.cat-hdr').click();

  const nome = page.locator('.acct-row .acct-name');
  await nome.waitFor();
  assert.equal(await nome.innerText(), 'Conta Corrente A', 'o nome não precisava truncar e continua completo');

  const badge = page.locator('.acct-row .acct-flag');
  assert.match(await badge.innerText(), /299,7% do cheque especial/,
    'o selo continua com o percentual inteiro, não cortado pela ellipsis do nome');
  const box = await badge.boundingBox();
  assert.ok(box && box.width > 0 && box.height > 0,
    `selo sem largura visível (cortado): ${JSON.stringify(box)}`);

  const acctN = page.locator('.acct-row:not(.acct-total) .acct-n');
  assert.equal(
    await acctN.evaluate(el => el.scrollWidth > el.clientWidth + 1),
    false,
    'a linha nome+selo transborda o card a 390px',
  );
});

test('CONTAS: nome de conta de tamanho real sobrevive ao selo a 390px (piso de 95px)', async t => {
  // O teste F3.3 acima usa "Conta Corrente A" — três caracteres cabem em qualquer largura, e
  // por isso ele passava sobre o bug: com um nome de produção ao lado de um selo
  // longo, o nome absorvia o déficit inteiro e media 0px. Zero não transborda,
  // então nem a asserção de overflow o via. As duas contas abaixo carregam os
  // dois selos que realmente disparam o caso.
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });

  const conta = (id, name, balance, profile) => ({
    id, name, accountType: 'checking', balance, transactionCount: 0, transactions: [],
    financialProfile: profile,
  });
  const payload = {
    ok: true,
    month: '2026-08',
    isCurrentMonth: true,
    accounts: {
      onBudget: [
        // `chequeEspecial: 0` — tem cheque especial, sem limite monitorado: há
        // fonte de limite, mas não há denominador, então o selo é o de ausência
        // de dado. É o único caminho que ainda o produz depois da guarda de
        // fonte em actual/financial-profile.js.
        conta('financiamento', 'Dívida Imóvel', -1250000,
          overdraftProfile({ contracted: 0, used: 1250000, tier: 'unknown', origin: 'legacy-fallback' })),
        conta('emprestimo', 'Empréstimo A', -750000,
          overdraftProfile({ contracted: 500000, used: 750000, unarranged: 250000, tier: 'estouro' })),
      ],
      offBudget: [],
    },
    scope: { omittedOpenAccounts: [] },
    overdraft: [],
    overdraftAsOf: 'current',
    netWorthHistory: {},
  };
  await renderContas(page, payload, { realCss: true });
  await page.locator('.cat-hdr').click();

  const esperado = {
    financiamento: 'sem limite contratado',
    emprestimo: 'excesso não contratado',
  };
  for (const [id, textoSelo] of Object.entries(esperado)) {
    const linha = page.locator(`.acct-row[data-account-id="${id}"]`);
    const nome = linha.locator('.acct-name');
    const selo = linha.locator('.acct-flag');
    await nome.waitFor();
    assert.equal(await selo.innerText(), textoSelo, `selo de ${id}`);

    const caixaNome = await nome.boundingBox();
    const caixaSelo = await selo.boundingBox();
    // O piso de 95px é da COLUNA identificadora, não do texto: numa lista flex
    // o nome encolhe até caber, então medir só a caixa dele diria "86px" tanto
    // com 133px de sobra quanto com zero. O que precisa sobreviver é o espaço
    // que a linha do nome oferece — descontando estrela e selo, quando o selo
    // divide a linha com ele, que é exatamente o estado quebrado.
    const espacoDoNome = await linha.evaluate((row) => {
      const bloco = /** @type {HTMLElement} */ (row.querySelector('.acct-n'));
      const topoDoNome = /** @type {HTMLElement} */ (row.querySelector('.acct-name'))
        .getBoundingClientRect().top;
      let espaco = bloco.clientWidth;
      for (const sel of ['.acct-star', '.acct-sync', '.acct-flag']) {
        const el = /** @type {HTMLElement|null} */ (row.querySelector(sel));
        if (!el) continue;
        const caixa = el.getBoundingClientRect();
        if (Math.abs(caixa.top - topoDoNome) < 6) espaco -= caixa.width;
      }
      return espaco;
    });
    assert.ok(espacoDoNome >= 95,
      `a coluna do nome de ${id} caiu para ${Math.round(espacoDoNome)}px (piso 95px)`);
    assert.ok(caixaNome && caixaNome.width > 0,
      `o nome de ${id} ficou sem largura: ${JSON.stringify(caixaNome)}`);
    assert.ok(caixaSelo && caixaSelo.width > 0,
      `o selo de ${id} ficou sem largura: ${JSON.stringify(caixaSelo)}`);
    // Empilhado, não lado a lado: é o que garante os dois inteiros a 390px.
    assert.ok(caixaSelo.y >= caixaNome.y + caixaNome.height - 1,
      `o selo de ${id} continua dividindo a linha com o nome`);
    assert.equal(await nome.evaluate(el => el.scrollWidth > el.clientWidth + 1), false,
      `o nome de ${id} truncou mesmo com a linha inteira disponível`);
    assert.equal(await linha.locator('.acct-n').evaluate(el => el.scrollWidth > el.clientWidth + 1),
      false, `nome+selo transbordam o card em ${id}`);
  }
});

// Dívida sem Pluggy com razão velho (16/09/2026: prestação de agosto da CREDORA fora
// do razão sem aviso). O selo é âmbar, diz a data no tooltip e não come o nome.
test('CONTAS: dívida desatualizada ganha selo na linha; em dia, nenhum selo (390px)', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });

  const divida = (id, name, balance, debtFreshness) => ({
    id, name, accountType: 'loan', balance, transactionCount: 0, transactions: [], debtFreshness,
  });
  const payload = {
    ok: true,
    month: '2026-09',
    isCurrentMonth: true,
    accounts: {
      onBudget: [],
      offBudget: [
        divida('credora', 'Empréstimo B', -180350000,
          { id: 'credora', rotulo: 'Empréstimo B', lastEntryDate: '2026-07-25', daysSince: 53, stale: true }),
        divida('fin', 'Dívida Imóvel', -210000000,
          { id: 'fin', rotulo: 'Dívida Imóvel', lastEntryDate: '2026-09-01', daysSince: 15, stale: false }),
      ],
    },
    scope: { omittedOpenAccounts: [] },
    overdraft: [],
    overdraftAsOf: 'current',
    netWorthHistory: {},
  };
  await renderContas(page, payload, { realCss: true });
  await page.locator('.cat-hdr').click();

  const credora = page.locator('.acct-row[data-account-id="credora"]');
  const selo = credora.locator('.acct-flag');
  await selo.waitFor();
  assert.equal(await selo.innerText(), 'desatualizada');
  assert.ok(await selo.evaluate(el => el.classList.contains('acct-flag--warn')), 'meio-termo é âmbar');
  assert.equal(await selo.getAttribute('data-tooltip'),
    'Último lançamento: 25/07/2026\nDias sem lançamento: 53\n\n'
    + 'Saldo devedor: −R$\u00a01.803.500,00 · último lançamento em 25/07/2026\n\n'
    + 'Atualize a dívida no Actual com os lançamentos desde 25/07/2026.');
  const caixa = await selo.boundingBox();
  assert.ok(caixa && caixa.width > 0, `selo sem largura: ${JSON.stringify(caixa)}`);
  assert.equal(await credora.locator('.acct-name').evaluate(el => el.scrollWidth > el.clientWidth + 1), false,
    'o nome da dívida truncou com o selo');

  assert.equal(await page.locator('.acct-row[data-account-id="fin"] .acct-flag').count(), 0,
    'dívida em dia não leva selo');
});

/** @param {{favorites?: string[], fillers?: number, artifacts?: boolean}} [opts] */
function payloadComArtefatoDeFatura(opts = {}) {
  const conta = (id, name, balance, importArtifacts) => ({
    id, name, accountType: 'credit', balance, transactionCount: 0, transactions: [], importArtifacts,
  });
  // Contas antes do cartão, para ele nascer fora da tela e "Ver cartão" ter de rolar.
  const fillers = Array.from({ length: opts.fillers ?? 0 },
    (_, i) => conta(`corrente-${i}`, `Conta ${i + 1}`, 1000, []));
  const artefatos = opts.artifacts === false ? [] : [
    { type: 'invoice-carryover', label: 'abertura de fatura que repete a anterior', date: '2026-08-14',
      amount: -8000, description: 'TOTAL DA FATURA ANTERIOR', reimportDeleted: true },
    { type: 'payment-copy', label: 'cópia do pagamento da fatura', date: '2026-08-20',
      amount: 8000, description: 'Pagamento recebido', reimportDeleted: true },
  ];
  return {
    ok: true,
    month: '2026-09',
    isCurrentMonth: true,
    accounts: {
      onBudget: [...fillers, conta('cartao-a', 'Cartão A', -8000, artefatos), conta('cartao-b', 'Cartão B', -5000, [])],
      offBudget: [],
    },
    scope: { omittedOpenAccounts: [] },
    overdraft: [],
    overdraftAsOf: 'current',
    netWorthHistory: {},
    favorites: opts.favorites ?? [],
  };
}

const DETALHE_CARTAO_A = 'Linhas afetadas no cartão: 2\n'
  + 'abertura de fatura que repete a anterior em 14/08 (−R$\u00a080,00) "TOTAL DA FATURA ANTERIOR"\n'
  + 'cópia do pagamento da fatura em 20/08 (R$\u00a080,00) "Pagamento recebido"\n\n'
  + 'Efeito líquido no saldo: R$\u00a00,00\n\n'
  + 'Apague estas linhas no Actual para corrigir o saldo.\n'
  + 'Antes, desligue a reimportação de apagadas.';

/** A linha está inteira dentro da janela. @param {import('playwright').Locator} locator */
function inteiraNaTela(locator) {
  return locator.evaluate(el => {
    const r = el.getBoundingClientRect();
    return r.top >= 0 && r.bottom <= window.innerHeight;
  });
}

test('CONTAS: cartão com artefato de fatura ganha só um ícone, com as linhas no tooltip (1920px)', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  await renderContas(page, payloadComArtefatoDeFatura(), { realCss: true });
  await page.locator('.cat-hdr').first().click();

  const icone = page.locator('.acct-row[data-account-id="cartao-a"] .acct-import-flag');
  await icone.waitFor();
  assert.equal((await icone.innerText()).trim(), '', 'o ícone não carrega texto visível');
  assert.equal(await icone.getAttribute('data-tooltip'), DETALHE_CARTAO_A);
  assert.match(await icone.getAttribute('aria-label'), /^Importação do cartão com problema\. 2 linhas/);
  const caixa = await icone.boundingBox();
  assert.ok(caixa && caixa.width <= 16 && caixa.height <= 16, `ícone deveria ser discreto: ${JSON.stringify(caixa)}`);
  assert.equal(await page.locator('.acct-row[data-account-id="cartao-b"] .acct-import-flag').count(), 0,
    'cartão sem artefato não leva ícone');
});

// O toque no ícone abre o tooltip no iPhone; sem `data-nocollapse` ele abriria o
// extrato da linha junto. Mobile se prova em WebKit.
test('CONTAS: no WebKit, tocar no ícone não abre o extrato e o nome não trunca (393px)', async t => {
  const { webkit } = require('playwright');
  try {
    await (await launchShared(webkit, { headless: true })).close();
  } catch {
    t.skip('WebKit indisponível (npx playwright install webkit && sudo npx playwright install-deps)');
    return;
  }
  const browser = await launchShared(webkit, { headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  await renderContas(page, payloadComArtefatoDeFatura(), { realCss: true, mobile: true });
  await page.locator('.cat-hdr').first().tap();

  const linha = page.locator('.acct-row[data-account-id="cartao-a"]');
  await linha.locator('.acct-import-flag').tap();
  assert.equal(await linha.locator('.acct-toggle').getAttribute('aria-expanded'), 'false', 'o toque no ícone abriu o extrato');
  assert.equal(await linha.locator('.acct-name').evaluate(el => el.scrollWidth > el.clientWidth + 1), false,
    'o nome do cartão truncou com o ícone');
});

// Cartão fora das favoritas não é renderizado na vista padrão; a faixa do topo é
// o que o torna visível, e "Ver cartão" leva à linha dele.
test('CONTAS: faixa do topo mostra o cartão fora das favoritas e leva à linha dele (1920px)', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  await renderContas(page, payloadComArtefatoDeFatura({ favorites: ['cartao-b'], fillers: 30 }), { realCss: true });

  assert.equal(await page.locator('.acct-row[data-account-id="cartao-a"]').count(), 0,
    'pré-condição: o cartão não favorito fica fora da vista Favoritas');
  const faixa = page.locator('#cnt-attention .acct-attn');
  const cabecalho = faixa.locator('.acct-attn-hdr');
  assert.equal((await cabecalho.innerText()).replace(/\s+/g, ' ').trim(), 'Cartão A exige atenção linhas a apagar no Actual');
  assert.equal(await faixa.evaluate(el => el.classList.contains('acct-attn--action')), true,
    'só linhas a apagar é revisão pendente (accent), não crítico');
  assert.equal(await cabecalho.getAttribute('aria-expanded'), 'false', 'a faixa nasce recolhida');
  assert.equal(await faixa.locator('.collapse-banner-body').isVisible(), false);

  await cabecalho.click();
  assert.equal(await cabecalho.getAttribute('aria-expanded'), 'true');
  const item = faixa.locator('.acct-attn-item');
  assert.equal(await item.count(), 1);
  assert.equal(await item.locator('strong').innerText(), 'Cartão A');
  assert.equal(await item.locator('.acct-attn-reason').innerText(), '2 linhas a apagar no Actual',
    'a faixa mostra o resumo curto; o detalhe das linhas fica no tooltip do ícone');

  await item.getByRole('button', { name: 'Ver cartão' }).click();
  assert.equal(await page.locator('.viewtab[data-view="all"]').getAttribute('aria-pressed'), 'true');
  const linha = page.locator('.acct-row[data-account-id="cartao-a"]');
  assert.equal(await linha.evaluate(el => el.closest('.cat-group').classList.contains('open')), true,
    'o grupo do cartão ficou recolhido');
  assert.equal(await linha.evaluate(el => document.activeElement === el.querySelector('.acct-toggle')), true, 'a linha não recebeu o foco');
  assert.equal(await linha.locator('.acct-toggle').getAttribute('aria-expanded'), 'false', 'o extrato não abre sozinho');
  await page.waitForFunction(() => {
    const r = document.querySelector('.acct-row[data-account-id="cartao-a"]').getBoundingClientRect();
    return r.top >= 0 && r.bottom <= window.innerHeight;
  });
  assert.equal(await inteiraNaTela(linha), true);
});

/** Cartão A em rotativo, fora das favoritas: o destino do Dashboard e do push. */
function payloadComRotativo() {
  const payload = payloadComArtefatoDeFatura({ favorites: ['cartao-b'], fillers: 30, artifacts: false });
  const cartao = payload.accounts.onBudget.find(a => a.id === 'cartao-a');
  cartao.accountType = 'creditCard';
  cartao.bills = {
    latest: null, reconciled: null,
    openEstimate: { cycle: 333300, toPay: 0, revolving: 781928, total: 1115228,
      from: '2026-08-29', to: '2026-09-29', due: '2026-10-04' },
  };
  payload.revolving = { 'cartao-a': { amount: 781928, dueDate: '2026-09-04',
    text: 'R$\u00a07.819,28 de fatura atrasada em 04/09 sem pagar (rotativo)' } };
  return payload;
}

test('CONTAS: rotativo acende a faixa em vermelho e "Ver cartão" abre a Fatura em aberto (1920px)', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  await renderContas(page, payloadComRotativo(), { realCss: true });

  const faixa = page.locator('#cnt-attention .acct-attn');
  assert.equal(await faixa.evaluate(el => el.classList.contains('acct-attn--bad')), true, 'rotativo é crítico');
  assert.equal(await faixa.locator('.banner-icon--bad').count(), 1);
  const cabecalho = faixa.locator('.acct-attn-hdr');
  assert.equal((await cabecalho.innerText()).replace(/\s+/g, ' ').trim(), 'Cartão A exige atenção rotativo');
  await cabecalho.click();
  assert.equal(await faixa.locator('.acct-attn-reason').innerText(),
    'R$\u00a07.819,28 de fatura atrasada em 04/09 sem pagar (rotativo)');

  await faixa.getByRole('button', { name: 'Ver cartão' }).click();
  const linha = page.locator('.acct-row[data-account-id="cartao-a"]');
  assert.equal(await linha.locator('.acct-toggle').getAttribute('aria-expanded'), 'true', 'o painel com a Fatura em aberto não abriu');
  const fatura = page.locator('.acct-bill', { hasText: 'Fatura em aberto' });
  assert.match(await fatura.innerText(), /Rotativo R\$\u00A07\.819,28/);
  await page.waitForFunction(() => {
    const r = document.querySelector('.acct-row[data-account-id="cartao-a"]').getBoundingClientRect();
    return r.top >= 0 && r.bottom <= window.innerHeight;
  });
  assert.equal(await linha.evaluate(el => document.activeElement === el.querySelector('.acct-toggle')), true, 'a linha não recebeu o foco');
});

test('CONTAS: no WebKit, "Ver cartão" do rotativo mostra a Fatura em aberto (393px)', async t => {
  const { webkit } = require('playwright');
  try {
    await (await launchShared(webkit, { headless: true })).close();
  } catch {
    t.skip('WebKit indisponível (npx playwright install webkit && sudo npx playwright install-deps)');
    return;
  }
  const browser = await launchShared(webkit, { headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  await renderContas(page, payloadComRotativo(), { realCss: true, mobile: true });

  await page.locator('.acct-attn-hdr').tap();
  await page.getByRole('button', { name: 'Ver cartão' }).tap();
  const titulo = page.locator('.acct-row[data-account-id="cartao-a"] + .txn-list .acct-panel-title', { hasText: 'Fatura em aberto' });
  await titulo.waitFor({ state: 'visible' });
  await page.waitForFunction(() => {
    const el = document.querySelector('.acct-row[data-account-id="cartao-a"]');
    const r = el.getBoundingClientRect();
    return r.top >= 0 && r.bottom <= window.innerHeight;
  });
  assert.equal(await page.locator('.acct-row[data-account-id="cartao-a"] .acct-toggle').getAttribute('aria-expanded'), 'true');
});

test('CONTAS: sem rotativo nem linha a apagar, não há faixa', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderContas(page, payloadComArtefatoDeFatura({ artifacts: false }));
  assert.equal(await page.locator('#cnt-attention').innerHTML(), '');
});

test('CONTAS: no WebKit, "Ver cartão" abre Todas e mostra a linha do cartão (393px)', async t => {
  const { webkit } = require('playwright');
  try {
    await (await launchShared(webkit, { headless: true })).close();
  } catch {
    t.skip('WebKit indisponível (npx playwright install webkit && sudo npx playwright install-deps)');
    return;
  }
  const browser = await launchShared(webkit, { headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  await renderContas(page, payloadComArtefatoDeFatura({ favorites: ['cartao-b'], fillers: 30 }),
    { realCss: true, mobile: true });

  await page.locator('.acct-attn-hdr').tap();
  const botao = page.getByRole('button', { name: 'Ver cartão' });
  const caixa = await botao.boundingBox();
  assert.ok(caixa && caixa.x + caixa.width <= 393, `o botão vazou da tela: ${JSON.stringify(caixa)}`);
  await botao.tap();
  const linha = page.locator('.acct-row[data-account-id="cartao-a"]');
  await page.waitForFunction(() => {
    const el = document.querySelector('.acct-row[data-account-id="cartao-a"]');
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.top >= 0 && r.bottom <= window.innerHeight;
  });
  assert.equal(await linha.isVisible(), true);
  assert.equal(await linha.locator('.acct-toggle').getAttribute('aria-expanded'), 'false', 'o toque abriu o extrato');
});

test('CONTAS: painel expansível mostra limite contratado do cheque especial e o limite disponível do cartão', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();

  const payload = {
    ok: true,
    month: '2026-08',
    isCurrentMonth: true,
    accounts: {
      onBudget: [
        {
          id: 'cef',
          name: 'Conta Corrente A',
          accountType: 'checking',
          balance: -500000,
          transactionCount: 0,
          transactions: [],
          financialProfile: {
            kind: 'bank', currency: 'BRL', sourceState: 'current',
            sourceUpdatedAt: '2026-08-24T10:00:00.000Z', creditCard: null,
            overdraft: {
              contracted: 1000000, used: 500000, available: 500000, unarranged: 0,
              pct: 500000 / 1000000, tier: 'ok', usageEstimated: false, origin: 'pluggy-current',
            },
          },
        },
        {
          id: 'card',
          name: 'Cartão Visa A',
          accountType: 'creditCard',
          balance: -350000,
          transactionCount: 0,
          transactions: [],
          financialProfile: {
            kind: 'credit-card', currency: 'BRL', sourceState: 'current',
            sourceUpdatedAt: '2026-08-24T10:00:00.000Z', overdraft: null,
            creditCard: {
              totalLimit: null, availableLimit: 650000, usedLimit: null,
              flexible: true, customizedLimit: null, lines: [], pct: null, tier: null,
              origin: 'pluggy-current',
            },
          },
        },
      ],
      offBudget: [],
    },
    scope: { omittedOpenAccounts: [] },
    overdraft: [],
    overdraftAsOf: 'current',
    netWorthHistory: {},
  };
  await renderContas(page, payload);
  await page.locator('.cat-hdr').click();

  await page.getByText('50% do cheque especial').waitFor({ state: 'visible' });
  await page.locator('[data-account-id="cef"]').locator('.acct-toggle').click();
  await page.getByText('Limite contratado').waitFor({ state: 'visible' });
  await page.getByText('R$ 10.000,00').waitFor({ state: 'visible' });
  await page.getByText(/Banco · atualizado/).first().waitFor({ state: 'visible' });

  await page.locator('[data-account-id="card"]').locator('.acct-toggle').click();
  const cardPanel = page.locator('[data-account-id="card"] + .txn-list');
  await cardPanel.getByText('Limite disponível').waitFor({ state: 'visible' });
  await cardPanel.getByText('R$ 6.500,00').waitFor({ state: 'visible' });
});

test('CONTAS: perfil stale mostra "Dados desatualizados" e o excesso não contratado', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();

  const payload = {
    ok: true,
    month: '2026-08',
    isCurrentMonth: true,
    accounts: {
      onBudget: [{
        id: 'cef',
        name: 'Conta Corrente A',
        accountType: 'checking',
        balance: -200000,
        transactionCount: 0,
        transactions: [],
        financialProfile: {
          kind: 'bank', currency: 'BRL', sourceState: 'stale',
          sourceUpdatedAt: '2026-08-22T10:00:00.000Z', creditCard: null,
          overdraft: {
            contracted: 1000000, used: 200000, available: 800000, unarranged: 10000,
            pct: 0.2, tier: 'estouro', usageEstimated: false, origin: 'pluggy-stale',
          },
        },
      }],
      offBudget: [],
    },
    scope: { omittedOpenAccounts: [] },
    overdraft: [],
    overdraftAsOf: 'current',
    netWorthHistory: {},
  };
  await renderContas(page, payload);
  await page.locator('.cat-hdr').click();

  await page.locator('[data-account-id="cef"]').locator('.acct-toggle').click();
  await page.getByText('Dados desatualizados').waitFor({ state: 'visible' });
  await page.locator('.acct-limit-grid').getByText('Excesso não contratado', { exact: true })
    .waitFor({ state: 'visible' });
});

test('CONTAS: tier unknown usa selo mudo, nunca verde', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const payload = availablePayload();
  payload.isCurrentMonth = true;
  payload.accounts.onBudget = [{
    id: 'cef', name: 'Conta Corrente A', balance: -50000, transactions: [], transactionCount: 0,
    accountType: 'checking', bills: null,
    financialProfile: {
      kind: 'bank', sourceState: 'current', sourceUpdatedAt: '2026-08-25T10:00:00.000Z', creditCard: null,
      overdraft: { contracted: 0, used: null, available: null, unarranged: null,
        pct: null, tier: 'unknown', usageEstimated: false, origin: 'pluggy-current' },
    },
  }];
  await renderContas(page, payload);
  await page.locator('.cat-hdr').click();
  const flag = page.locator('[data-account-id="cef"] .acct-flag');
  await flag.waitFor({ state: 'visible' });
  assert.equal(await flag.getAttribute('class'), 'acct-flag acct-flag--muted');
});

test('CONTAS: card de fatura aparece com total, vencimento e restante quando há dado', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const payload = availablePayload();
  payload.isCurrentMonth = true;   // bills/financialProfile só existem no mês corrente (ver Task 8, Step 8)
  payload.accounts.onBudget = [{
    id: 'visa', name: 'Visa', balance: -20678, transactions: [], transactionCount: 0,
    accountType: 'creditCard', financialProfile: null,
    bills: { latest: { id: 'b-1', dueDate: '2026-08-25', closingDate: '2026-08-10', totalAmount: 20678,
      minimumPaymentAmount: 4000, totalInstallments: 1, payments: [], paidAmount: 0, remainingAmount: 20678 },
      openEstimate: null, reconciled: null },
  }];
  await renderContas(page, payload);
  await page.locator('.cat-hdr').click();
  await page.locator('[data-account-id="visa"]').locator('.acct-toggle').click();
  await page.getByText('Fatura fechada').waitFor({ state: 'visible' });
  const billCard = page.locator('.acct-bill');
  assert.match(await billCard.innerText(), /Total[\s\S]*R\$\u00A0206,78/);
  await billCard.getByText('25/08').waitFor({ state: 'visible' }); // vencimento
});

test('CONTAS: fatura em aberto mostra total, ciclo atual e rotativo', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const payload = availablePayload();
  payload.isCurrentMonth = true;
  payload.accounts.onBudget = [{
    id: 'visa', name: 'Visa', balance: -1620625, transactions: [], transactionCount: 0,
    accountType: 'creditCard', financialProfile: null,
    bills: {
      latest: { id: 'b-1', dueDate: '2026-09-04', closingDate: '2026-08-29', totalAmount: 999900,
        minimumPaymentAmount: 111100, totalInstallments: 1, payments: [], paidAmount: 222200, remainingAmount: 777700 },
      openEstimate: { cycle: 333300, toPay: 0, revolving: 777700, total: 1111000,
        from: '2026-08-29', to: '2026-09-29', due: '2026-10-04' },
      reconciled: null,
    },
  }];
  await renderContas(page, payload);
  await page.locator('.cat-hdr').click();
  await page.locator('[data-account-id="visa"]').locator('.acct-toggle').click();
  await page.getByText('Fatura em aberto').waitFor({ state: 'visible' });
  const openCard = page.locator('.acct-bill', { hasText: 'Fatura em aberto' });
  const text = await openCard.innerText();
  assert.match(text, /Total[\s\S]*R\$\u00A011\.110,00/);
  assert.match(text, /Ciclo atual R\$\u00A03\.333,00/);
  assert.match(text, /Rotativo R\$\u00A07\.777,00/);
  assert.doesNotMatch(text, /Saldo anterior não pago|a pagar/);
  assert.match(text, /04\/10/); // vencimento
});

// Entre o fechamento e o vencimento, o saldo da fatura fechada é conta a pagar,
// não rotativo — a tela não pode chamar de dívida o que ainda nem venceu.
test('CONTAS: antes do vencimento o saldo fechado aparece como fatura fechada a pagar', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const payload = availablePayload();
  payload.isCurrentMonth = true;
  payload.accounts.onBudget = [{
    id: 'visa', name: 'Visa', balance: -1620625, transactions: [], transactionCount: 0,
    accountType: 'creditCard', financialProfile: null,
    bills: {
      latest: { id: 'b-1', dueDate: '2026-10-04', closingDate: '2026-09-29', totalAmount: 999900,
        minimumPaymentAmount: 111100, totalInstallments: 1, payments: [], paidAmount: 0, remainingAmount: 999900 },
      openEstimate: { cycle: 12000, toPay: 999900, revolving: 0, total: 1011900,
        from: '2026-09-29', to: '2026-10-29', due: '2026-11-04' },
      reconciled: null,
    },
  }];
  await renderContas(page, payload);
  await page.locator('.cat-hdr').click();
  await page.locator('[data-account-id="visa"]').locator('.acct-toggle').click();
  await page.getByText('Fatura em aberto').waitFor({ state: 'visible' });
  const text = await page.locator('.acct-bill', { hasText: 'Fatura em aberto' }).innerText();
  assert.match(text, /Fatura fechada a pagar R\$\u00A09\.999,00/);
  assert.doesNotMatch(text, /Rotativo/);
});

test('CONTAS: sem fatura, o card não aparece — sem estado vazio desenhado', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const payload = availablePayload();
  payload.isCurrentMonth = true;
  payload.accounts.onBudget = [{
    id: 'visa', name: 'Visa', balance: -20678, transactions: [], transactionCount: 0,
    accountType: 'creditCard', financialProfile: null, bills: null,
  }];
  await renderContas(page, payload);
  await page.locator('.cat-hdr').click();
  await page.locator('[data-account-id="visa"]').locator('.acct-toggle').click();
  assert.equal(await page.getByText('Fatura fechada').count(), 0);
});

/** Uma dívida ativa pronta para fixture, no shape de `publicLoan`. */
function loanFixture(overrides = {}) {
  return {
    id: 'IPOC-1', itemId: 'item-1', institutionName: 'CEF', type: 'FINANCING',
    originalAmount: 2500000000, outstandingBalance: 1800000000, cet: 1.752443, interestRate: 1.6235,
    termMonths: 360, installmentsPaid: 24, installmentsRemaining: 336, installmentsOverdue: 0,
    contractDate: '2024-01-15', dueDate: '2026-09-10',
    ...overrides,
  };
}

/** Contratos da Pluggy sem conta vinculada — só a conciliação. */
function unlinkedDebtsPayload() {
  const payload = availablePayload();
  payload.isCurrentMonth = true;
  payload.debts = { cards: [], unlinked: [
    {
      loan: loanFixture({ id: 'loan-suggested', institutionName: 'Banco Alfa' }),
      state: 'suggested', account: { id: 'account-a', rotulo: 'Empréstimo Alfa' },
    },
    {
      loan: loanFixture({ id: 'loan-unmatched', institutionName: 'Banco Beta', cet: 0.0975 }),
      state: 'unmatched', account: null,
      freeAccounts: [{ id: 'account-b', rotulo: 'Financiamento Beta' }],
    },
  ] };
  return payload;
}

/** Cartões por conta com os nomes sintéticos de 16/09/2026 (extrato da CREDORA e da
 * Caixa, Open Finance do MP) para a geometria do aperto real; o número do
 * contrato usa valor FICTÍCIO — identificador pessoal nunca entra em fixture. */
function debtCardFixture(overrides = {}) {
  return {
    accountId: 'credora', name: 'Empréstimo B', balance: -180350000, source: 'extrato', institution: 'Credora Exemplo',
    freshness: { lastEntryDate: '2026-08-25', daysSince: 22, stale: false },
    contract: { numero: '0001234', amortizacao: 'percentual-fixo', indexador: 'INPC',
      juros: { taxa: 0.0091, periodo: 'mensal' }, prestacao: 2600000, prazoRemanescente: null,
      desconto: 'folha', extratoEm: '2026-09-16' },
    reconciliation: { date: '2026-08-25', statement: -180350000, ledger: -180350000, difference: 0 },
    installments: [{ dueDate: '2026-08-25', paidDate: '2026-08-25', amount: 2600000, charges: 2950000, amortization: -350000,
      breakdown: { balanceBefore: 180000000, balanceAfter: 180350000,
        interest: 1600000, correction: 900000, iof: 300000, insurance: null, fees: 150000,
        lateFees: null, charges: 2950000, amortization: -350000,
        interestRate: 1600000 / 180000000, correctionRate: 900000 / 180000000,
        costRate: 2950000 / 180000000 } }],
    effectiveAnnualCost: null, bank: null,
    ...overrides,
  };
}

/** Retrato com uma conta FGTS; o extrato é sempre fictício. */
function fgtsPayload() {
  const payload = availablePayload();
  payload.month = '2026-10';
  payload.isCurrentMonth = true;
  payload.accounts.illiquid = [{
    id: 'fg', name: 'FGTS Caixa', papel: 'fgts', balance: 323477,
    lastEntry: '2026-10-20', lastStatement: '2026-10-20', stale: false,
  }];
  payload.payrollReference = { fgtsAccumulated: { month: '2026-09', valor: 54700000 }, insuredCapital: null };
  return payload;
}

const FGTS_STATEMENT = { extratoEm: '2026-10-20', rescisorio: 5000000, linhas: [
  { data: '2025-12-31', descricao: 'SALDO ANTERIOR', valor: null, total: 1000000 },
  { data: '2026-10-07', descricao: '115-DEPOSITO SETEMBRO 2026', valor: 100000, total: 1100000 },
] };
const FGTS_PLAN = {
  emission: '2026-10-20', statementBalance: 226688, accountBalance: 323477, projectedBalance: 323477,
  pendingBalance: 96789, expectedBalance: 323477, difference: 96789, reconciledDifference: 0,
  appBalance: null, appDifference: null,
  opening: { date: '2026-01-01', target: 1000000, ledger: 0, amount: 1000000,
    importedId: 'fgts-extrato:abertura:2026-01-01:2026-10-20', notes: 'Saldo de abertura' },
  entries: [{ key: '2026-10-07:deposito:2026-09:100000:1', kind: 'deposito', date: '2026-10-07', amount: 100000,
    notes: 'Depósito FGTS 2026-09', importedId: 'fgts-extrato:linha:2026-10-20:2026-10-07:deposito:2026-09:100000:1',
    transfer: null, transferConfirmed: null }],
  adjustments: [],
  pending: [{ competence: '2026-08', tipo: 'mensal', date: '2026-08-30', amount: 96789 }],
  transfers: [{ key: '2026-09-08:saque:-1000000:1', date: '2026-09-08', amount: -1000000,
    accountId: 'fin', accountName: 'Dívida Imóvel', transferConfirmed: true }],
  appAdjustment: null, canApply: true,
};

function debtsLayoutPayload() {
  const payload = unlinkedDebtsPayload();
  payload.debts.cards = [
    debtCardFixture(),
    debtCardFixture({
      accountId: 'fin', name: 'Financiamento', balance: -210000000, institution: 'Banco Exemplo',
      contract: { numero: '000999-9', amortizacao: 'SAC', indexador: 'TR',
        juros: { taxa: 0.047, periodo: 'anual' }, prestacao: 2285500, prazoRemanescente: 240,
        desconto: 'conta', extratoEm: '2026-09-16' },
      reconciliation: { date: '2026-09-01', statement: -210000000, ledger: -210000000, difference: 0 },
      installments: [{ dueDate: '2026-09-01', paidDate: '2026-09-01', amount: 4114516, charges: null, amortization: null,
        breakdown: { balanceBefore: 52058121, balanceAfter: 210000000,
          interest: null, correction: null, iof: null, insurance: 10360, fees: 970,
          lateFees: null, charges: null, amortization: 1100000,
          interestRate: null, correctionRate: null, costRate: null } }],
      effectiveAnnualCost: 0.0712,
      bank: { cet: 0.0843, installmentsPaid: 50, termMonths: 240, installmentsOverdue: 0, outstandingBalance: 52012345 },
    }),
    debtCardFixture({
      accountId: 'mp', name: 'Empréstimo A', balance: -3030041, source: 'pluggy', institution: 'Mercado Pago',
      freshness: { lastEntryDate: '2026-07-28', daysSince: 50, stale: true }, contract: null,
      reconciliation: null, installments: [], effectiveAnnualCost: null,
      bank: { cet: 1.752443, installmentsPaid: 1, termMonths: 12, installmentsOverdue: 1, outstandingBalance: 3160000 },
    }),
  ];
  return payload;
}

function accountHierarchyPayload() {
  const payload = availablePayload();
  payload.isCurrentMonth = true;
  payload.accounts.onBudget = [
    {
      id: 'visa', name: 'Visa', accountType: 'creditCard', balance: -20678,
      transactionCount: 1,
      transactions: [{
        id: 'tx-1', date: '2026-05-20', amount: -20678,
        description: 'Compra', categoryName: 'Outros', transferAccount: null,
      }],
      financialProfile: {
        kind: 'credit-card', currency: 'BRL', sourceState: 'current',
        sourceUpdatedAt: '2026-08-24T10:00:00.000Z', overdraft: null,
        creditCard: {
          totalLimit: 650000, availableLimit: 530000, usedLimit: 120000,
          flexible: false, customizedLimit: null, lines: [],
          pct: 120000 / 650000, tier: 'ok', origin: 'pluggy-current',
        },
      },
      bills: {
        latest: {
          id: 'bill-1', dueDate: '2026-08-25', closingDate: '2026-08-10',
          totalAmount: 20678, minimumPaymentAmount: 4000,
          totalInstallments: 1, payments: [], paidAmount: 0, remainingAmount: 20678,
        },
        openEstimate: null, reconciled: null,
      },
    },
    {
      id: 'cash', name: 'Conta corrente', accountType: 'checking', balance: 100000,
      transactionCount: 0, transactions: [], financialProfile: null, bills: null,
    },
  ];
  return payload;
}

function auditContasPayload() {
  const payload = accountHierarchyPayload();
  payload.favorites = ['visa'];
  payload.accounts.onBudget[0].pluggySync = true;
  payload.accounts.onBudget[0].bills.openEstimate = {
    total: 20678, cycle: 20678, toPay: 0, revolving: 0,
    from: '2026-08-10', to: '2026-09-10', due: '2026-09-25',
  };
  const first = debtCardFixture({ name: 'Empréstimo para reforma da residência' });
  first.installments.push({ ...first.installments[0], dueDate: '2026-07-25', paidDate: '2026-07-25' });
  payload.debts = { cards: [first], unlinked: [] };
  payload.indicadores = { series: { inpc: { value: 0.26, refDate: '2026-08-01', available: true } } };
  return payload;
}

test('CONTAS auditoria: expansão é botão próprio e históricos expõem cabeçalhos associados', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderContas(page, auditContasPayload(), { realCss: true });
  await page.locator('.viewtab[data-view="all"]').click();
  await page.locator('.cat-hdr').click();
  assert.equal(await page.locator('[role="button"] button, button button, button [tabindex="0"]').count(), 0,
    'ações de favorita/sincronização não podem ser descendentes do botão de expansão');
  const toggle = page.getByRole('button', { name: 'Detalhar Visa', exact: true });
  const panelId = await toggle.getAttribute('aria-controls');
  await toggle.press('Enter');
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
  assert.equal(await page.locator(`#${panelId}`).getAttribute('aria-hidden'), 'false');
  await toggle.press(' ');
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(await page.getByRole('button', { name: 'Marcar Visa como favorita', exact: true }).count(), 0);
  assert.equal(await page.getByRole('button', { name: 'Remover Visa dos favoritos', exact: true }).count(), 1);
  assert.equal(await page.getByRole('button', { name: 'Importar extrato de Visa', exact: true }).count(), 1);
  await page.locator('.acct-debt-inst > summary').click();
  const table = page.getByRole('table', { name: 'Prestações de Empréstimo para reforma da residência' });
  assert.equal(await table.count(), 1);
  assert.equal(await table.getByRole('columnheader').count(), 4);
  assert.equal(await table.locator('tbody tr').count(), 2);
  const aligned = await table.evaluate(table => {
    const head = Array.from(table.querySelectorAll('thead th')).map(e=>e.getBoundingClientRect());
    const body = Array.from(table.querySelector('tbody tr').children).map(e=>e.getBoundingClientRect());
    return head.every((cell,i)=>Math.abs(cell.left-body[i].left)<1 && Math.abs(cell.width-body[i].width)<1);
  });
  assert.ok(aligned, 'cada valor fica sob seu cabeçalho mesmo com a máscara de privacidade');
});

test('CONTAS auditoria: datas de faturas seguem DD/MM', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderContas(page, auditContasPayload());
  await page.locator('.acct-row[data-account-id="visa"]').locator('.acct-toggle').click();
  const text = await page.locator('.acct-bill').allTextContents();
  assert.match(text.join(' '), /Fechamento: 10\/09 · Vencimento: 25\/09/);
  assert.match(text.join(' '), /Vencimento: 25\/08/);
  assert.doesNotMatch(text.join(' '), /2026-\d\d-\d\d/);
});

test('CONTAS auditoria: WebKit 320 mantém nomes, valores e metadados com espaçamento ampliado', async t => {
  const { webkit } = require('playwright');
  let browser;
  try { browser = await launchShared(webkit, { headless: true }); }
  catch { t.skip('WebKit indisponível'); return; }
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 852 }, isMobile: true, hasTouch: true });
  await renderContas(page, auditContasPayload(), { realCss: true, mobile: true });
  await page.locator('#cnt-debts .acct-sec-hd').tap();
  await page.locator('.acct-debt-inst > summary').tap();
  await page.locator('.acct-debt > .acct-debt-cost > summary').tap();
  await page.locator('.acct-row[data-account-id="visa"]').locator('.acct-toggle').tap();
  await page.addStyleTag({ content: '* { line-height:1.5!important;letter-spacing:.12em!important;word-spacing:.16em!important } p { margin-bottom:2em!important }' });
  await page.evaluate(() => document.fonts.ready);
  // Os toques acima abrem `details`/`.open`, e o chevron gira com
  // `transition: transform` (180ms). O AABB de um quadrado em rotação é maior
  // que o quadrado: no WebKit o chevron do cabeçalho, colado à borda direita,
  // passa ~1px do viewport durante o giro, e a caixa do SVG registra esse
  // instante. Espera as animações acabarem — com teto, como `axeEmRepouso` em
  // agendamentos-browser, para uma animação infinita não segurar o teste.
  await page.evaluate(() => Promise.race([
    Promise.all(document.getAnimations()
      .filter(a => Number.isFinite(Number(a.effect && a.effect.getComputedTiming().endTime)))
      .map(a => a.finished.catch(() => undefined))),
    new Promise(resolve => setTimeout(resolve, 2000)),
  ]));
  // Só a espera não basta: o WebKit mantém o overflow rolável do documento
  // inflado até o próximo layout, mesmo depois de a caixa do chevron já ter
  // voltado ao lugar. Uma variação sub-pixel de largura invalida o layout e
  // faz o `scrollWidth` ser recalculado; o valor restaurado é o mesmo.
  await page.evaluate(() => {
    document.body.style.width = 'calc(100% - 0.01px)';
    void document.body.offsetWidth;
    document.body.style.width = '';
  });
  const title = page.locator('.acct-debt .acct-card-title');
  assert.equal(await title.evaluate(e => e.scrollWidth > e.clientWidth + 1), false, 'nome da dívida completo');
  assert.equal(await title.evaluate(e => e.clientWidth > 0), true, 'nome mantém área visível');
  const category = page.locator('.txn-cat').first();
  assert.equal(await category.innerText(), 'Outros', 'metadado visível sem exigir tooltip');
  const scroll = page.locator('.acct-history-scroll');
  assert.equal(await scroll.count(), 1, 'histórico tem região local de rolagem');
  const geometry = await scroll.evaluate(e => ({ client:e.clientWidth, full:e.scrollWidth, right:e.getBoundingClientRect().right }));
  assert.ok(geometry.right <= 320, 'região de rolagem cabe no viewport');
  assert.ok(geometry.full > geometry.client, 'valor largo tem rolagem local');
  await scroll.evaluate(e => { e.scrollLeft = e.scrollWidth; });
  const last = await page.locator('.acct-history tbody tr').first().locator('td').last().boundingBox();
  const box = await scroll.boundingBox();
  assert.ok(last && box && last.x + last.width <= box.x + box.width + 1, 'último valor pode ser lido ao rolar');
  const bad = await page.locator('.acct-debt-metrics strong,.acct-cost-lines strong,.acct-name,.txn-val').evaluateAll(elements =>
    elements.filter(e => e.getBoundingClientRect().width && e.scrollWidth > e.clientWidth + 1).map(e => e.textContent));
  assert.deepEqual(bad, [], 'textos/valores não podem pintar sobre a célula vizinha');
  assert.deepEqual(await page.evaluate(() => Array.from(document.querySelectorAll('*')).filter(e => { const r=e.getBoundingClientRect(); return r.width && r.right > innerWidth + 1 && !e.closest('.tscroll'); }).map(e=>({cls:e.className,text:e.textContent?.slice(0,60),right:e.getBoundingClientRect().right}))), []);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
});

test('CONTAS dívidas: cada número do contrato tem tooltip e distingue banco de razão', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await renderContas(page, debtsLayoutPayload(), { realCss: true });
  await page.locator('#cnt-debts .acct-sec-hd').click();

  const card = page.locator('.acct-debt[data-debt-account="fin"]');
  const labels = card.locator('.acct-debt-metrics [data-tooltip]');
  assert.equal(await labels.count(), 9, 'fonte extrato: saldo, juros, prestação, prazo, amortização, pagamento, custo anual, CET e parcelas');
  const text = (await labels.evaluateAll(elements => elements.map(e => e.getAttribute('data-tooltip') || '').join('\n'))).replace(/\u00a0/g, ' ');
  assert.match(text, /Saldo devedor no razão do Actual/);
  assert.match(text, /Custo observado dos últimos 12 meses/);
  assert.match(text, /Parcelas pagas sobre o total de parcelas do contrato/);
  assert.equal(await labels.first().getAttribute('tabindex'), '0', 'os números são alcançáveis pelo teclado');

  const payoff = page.locator('.acct-debt[data-debt-account="mp"] .acct-debt-metrics [data-tooltip]');
  const payoffText = (await payoff.evaluateAll(elements => elements.map(e => e.getAttribute('data-tooltip') || '').join('\n'))).replace(/\u00a0/g, ' ');
  assert.match(payoffText, /Valor que o banco informa para quitar a dívida hoje/);
  assert.match(payoffText, /não o saldo devedor do razão/);
});

test('dívidas fechadas dividem a linha; a gaveta aberta ocupa a linha inteira', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const payload = debtsLayoutPayload();
  await renderContas(page, payload, { realCss: true });
  const cards = page.locator('.acct-debt[data-debt-account]');
  assert.equal(await cards.count(), 3);
  const first = await cards.nth(0).boundingBox();
  const second = await cards.nth(1).boundingBox();
  assert.ok(first && second && Math.abs(first.y - second.y) <= 1,
    `cartões fechados dividem a linha: ${JSON.stringify({ first, second })}`);
  // As condições cabem em 3+ colunas no card largo (não a grade de 2 do telefone).
  const columns = await cards.first().locator('.acct-debt-metrics')
    .evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length);
  assert.ok(columns >= 3, `condições em 3+ colunas no desktop: ${columns}`);

  // Abrir a gaveta de custo faz o card ocupar a linha e os demais descerem.
  await cards.nth(0).locator(':scope > .acct-debt-cost > summary').click();
  const opened = await cards.nth(0).boundingBox();
  const wrapped = await cards.nth(1).boundingBox();
  assert.ok(opened.width > first.width + 1,
    `gaveta aberta ocupa a linha inteira: ${opened.width} vs ${first.width}`);
  assert.ok(wrapped.y >= opened.y + opened.height,
    'os demais cartões descem para a linha seguinte');
  await assertNoOverflow(page, { label: 'Contas dívidas 1440px' });
});

test('dívidas: cartão sozinho na última linha ocupa a largura toda, sem coluna vazia', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const payload = debtsLayoutPayload();
  payload.debts.unlinked = [];
  payload.debts.cards.push({ ...payload.debts.cards[2], accountId: 'mp2', name: 'Empréstimo C' });
  await renderContas(page, payload, { realCss: true });

  const list = page.locator('.acct-debt-list');
  assert.equal(await list.evaluate(el => getComputedStyle(el).display), 'flex');
  const listBox = await list.boundingBox();
  const cards = page.locator('.acct-debt[data-debt-account]');
  assert.equal(await cards.count(), 4);
  const last = await cards.last().boundingBox();
  assert.ok(listBox && last && Math.abs(last.width - listBox.width) <= 1,
    `o cartão sozinho na última linha cresce para a largura toda: ${JSON.stringify({ list: listBox?.width, last: last?.width })}`);
  await assertNoOverflow(page, { label: 'Contas dívidas - cartão sozinho' });
});

test('dívidas: juros, CET e efeito no saldo dizem o que são e de que período', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await renderContas(page, debtsLayoutPayload(), { realCss: true });

  const credora = page.locator('.acct-debt[data-debt-account="credora"]');
  const juros = credora.locator('.acct-debt-metrics > div').filter({ hasText: 'Juros' });
  assert.match(await juros.locator('span').first().getAttribute('data-tooltip') || '',
    /Taxa contratada de 0,91% a\.m\. \+ INPC/);
  const efeito = credora.locator('.acct-bill-hd .acct-flag').filter({ hasText: 'saldo' });
  assert.match(await efeito.innerText(), /em Ago\/26/, 'o efeito no saldo diz de qual prestação');

  const cet = page.locator('.acct-debt[data-debt-account="mp"] .acct-debt-metrics > div').filter({ hasText: 'CET' });
  assert.match(await cet.locator('span').first().getAttribute('data-tooltip') || '',
    /Custo total ao ano/);
});

test('chip do indexador aparece na dívida com contrato e na Reserva', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const payload = debtsLayoutPayload();
  payload.indicadores = {
    updatedAt: '2026-09-19T10:24:00-03:00',
    series: {
      tr: { value: 0.1687, refDate: '2026-09-01', available: true },
      inpc: { value: 0.26, refDate: '2026-08-01', available: true },
      cdi: { value: 13.65, refDate: '2026-09-18', available: true },
    },
  };
  payload.investments = [
    { accountId: 'inv', rotulo: 'Investimentos', papel: 'investimento', linkedItems: [],
      state: 'reconciled', subtotalCents: 4850000, ledgerCents: 4850000, diffCents: 0,
      availableTodayCents: 4850000, lockedCents: 0, lockedUntil: null,
      unknownLiquidityCents: 0, positionCount: 4, updatedAt: '2026-06-10', candidateItems: [] },
    { accountId: 'eco', rotulo: 'Economias', papel: 'reserva', linkedItems: [],
      state: 'reconciled', subtotalCents: 2200000, ledgerCents: 2200000, diffCents: 0,
      availableTodayCents: 2200000, lockedCents: 0, lockedUntil: null,
      unknownLiquidityCents: 0, positionCount: 2, updatedAt: '2026-06-08', candidateItems: [] },
  ];
  await renderContas(page, payload, { realCss: true });

  // O Financiamento (contrato TR) veste o chip; o Empréstimo A (sem contrato) não.
  const fin = page.locator('.acct-debt[data-debt-account="fin"]');
  assert.match(await fin.locator('.mkt-chip').innerText(), /TR 0,17%/);
  assert.equal(await page.locator('.acct-debt[data-debt-account="mp"] .mkt-chip').count(), 0);
  // Só a Reserva veste CDI; Investimentos (ações) não.
  const chips = page.locator('#cnt-investments .mkt-chip');
  assert.equal(await chips.count(), 1);
  assert.match(await chips.first().innerText(), /CDI 13,65%/);
  assert.equal(await chips.first().getAttribute('href'), '/mercado#indicador-cdi');

  // Cada card de investimento/reserva tem a própria região ARIA — sem isto, o
  // card de Economias (papel reserva) herdava "Investimento" do card
  // Investimentos, e um leitor de tela não distinguia os dois.
  const cards = page.locator('#cnt-investments .acct-invest');
  assert.deepEqual(await cards.evaluateAll(els => els.map(el => el.getAttribute('aria-label'))),
    ['Investimento', 'Reserva']);
});

test('Dívidas empilha fichas mas mantém métricas em duas colunas no mobile', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await renderContas(page, debtsLayoutPayload(), { realCss: true });
  // A seção nasce recolhida no telefone: abre antes de medir as fichas.
  await page.locator('#cnt-debts .acct-sec-hd').click();
  const cards = page.locator('.acct-debt');
  const first = await cards.nth(0).boundingBox();
  const second = await cards.nth(1).boundingBox();
  assert.ok(first && second && second.y >= first.y + first.height);
  const columns = await cards.first().locator('.acct-debt-metrics')
    .evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length);
  assert.equal(columns, 2);
  const gap = await cards.first().evaluate(el => {
    const last = /** @type {Element} */ (el.lastElementChild).getBoundingClientRect();
    const box = el.getBoundingClientRect();
    return Math.round(box.bottom - parseFloat(getComputedStyle(el).paddingBottom) - last.bottom);
  });
  assert.ok(gap <= 1, `cartão no telefone não pode ter ${gap}px de vão depois do conteúdo`);
  await assertNoOverflow(page, { label: 'Contas dívidas 390px' });
});

test('CONTAS: seções recolhidas mostram total e quantidade; investimentos explicam estado e ação', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const payload = debtsInvestmentsPayload();
  payload.accounts.illiquid = fgtsPayload().accounts.illiquid;
  const base = investmentFixture();
  payload.investments = [
    { ...base, accountId: 'res', rotulo: 'Reserva', papel: 'reserva', state: 'reconciled',
      subtotalCents: 278, ledgerCents: 276, diffCents: 2, toleranceCents: 500,
      linkedItems: [{ id: 'item-1', institutionName: 'Caixa Economica Federal' }], candidateItems: [] },
    { ...base, accountId: 'inv', rotulo: 'Investimentos', state: 'no-link', subtotalCents: null,
      linkedItems: [], candidateItems: [{ id: 'item-2', institutionName: 'Corretora', suggested: false }] },
  ];
  await renderContas(page, payload, { realCss: true, secoesRecolhidas: true });

  for (const host of ['#cnt-fgts', '#cnt-debts', '#cnt-investments']) {
    const summary = page.locator(`${host} .acct-sec-hd .acct-sec-sum`);
    assert.match(await summary.innerText(), /\d+ contas? · R\$/, host);
    assert.ok(await summary.getAttribute('data-tooltip'), `${host}: o total diz o que soma`);
  }
  assert.match(await page.locator('#cnt-investments .acct-sec-sum').innerText(),
    /2 contas · R\$\u00A02,78 · parcial: 1 sem coleta completa/);

  await page.locator('#cnt-investments .acct-sec-hd').click();
  const [reserve, empty] = await page.locator('#cnt-investments .acct-invest').all();
  const pill = reserve.locator('.pill--ok');
  assert.match(await pill.innerText(), /Conciliado · diferença \+R\$\u00A00,02/i);
  assert.match(await pill.getAttribute('data-tooltip'), /Até R\$\u00A05,00/);
  assert.match(await reserve.innerText(), /Caixa Econômica Federal/);
  assert.match(await empty.innerText(), /Sem posições: vincule abaixo/);
  const color = locator => locator.evaluate(el => getComputedStyle(el).borderTopColor);
  assert.notEqual(await color(reserve.locator('[data-action="unlink"]')),
    await color(empty.locator('[data-action="link"]').first()), 'ação não parece chip de vínculo');
});

/** Dívidas + Investimentos juntas, para provar o estado inicial das duas seções. */
function debtsInvestmentsPayload() {
  const payload = debtsLayoutPayload();
  payload.investments = [investmentFixture()];
  return payload;
}

test('CONTAS: Dívidas e Investimentos nascem recolhidas no telefone e abrem no toque', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await renderContas(page, debtsInvestmentsPayload(), { realCss: true });

  for (const host of ['#cnt-debts', '#cnt-investments']) {
    const sec = page.locator(`${host} .acct-sec`);
    assert.equal(await sec.evaluate(el => el.classList.contains('open')), false,
      `${host}: a seção deveria nascer recolhida no telefone`);
    assert.equal(await page.locator(`${host} .acct-sec-body`).evaluate(el => getComputedStyle(el).display),
      'none', `${host}: o corpo deveria estar escondido`);
    assert.equal(await page.locator(`${host} .acct-sec-hd`).getAttribute('aria-expanded'), 'false');
  }

  await page.locator('#cnt-debts .acct-sec-hd').click();
  assert.equal(await page.locator('#cnt-debts .acct-sec').evaluate(el => el.classList.contains('open')), true);
  assert.equal(await page.locator('#cnt-debts .acct-sec-body').evaluate(el => getComputedStyle(el).display),
    'block', 'o toque no título deveria abrir a lista');
  assert.equal(await page.locator('#cnt-debts .acct-sec-hd').getAttribute('aria-expanded'), 'true');
  // Estado próprio por seção: abrir Dívidas não pode abrir Investimentos.
  assert.equal(await page.locator('#cnt-investments .acct-sec').evaluate(el => el.classList.contains('open')), false);
});

test('CONTAS: FGTS, Dívidas e Investimentos nascem recolhidos e a escolha sobrevive a recarregar o mês', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const payload = debtsInvestmentsPayload();
  payload.accounts.illiquid = fgtsPayload().accounts.illiquid;
  await renderContas(page, payload, { realCss: true, secoesRecolhidas: true });

  const hosts = ['#cnt-fgts', '#cnt-debts', '#cnt-investments'];
  for (const host of hosts) {
    assert.equal(await page.locator(`${host} .acct-sec-hd`).getAttribute('aria-expanded'), 'false', `${host}: recolhido`);
    assert.equal(await page.locator(`${host} .acct-sec-body`).evaluate(el => getComputedStyle(el).display),
      'none', `${host}: o corpo começa escondido`);
  }

  await page.locator('#cnt-debts .acct-sec-hd').click();
  await page.evaluate(() => /** @type {any} */ (window).__onMonth('2026-05'));
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 100)));
  assert.equal(await page.locator('#cnt-debts .acct-sec-hd').getAttribute('aria-expanded'), 'true',
    'a escolha do usuário vale depois do re-render');
  assert.equal(await page.locator('#cnt-debts .acct-sec').evaluate(el => el.classList.contains('open')), true);
  assert.equal(await page.locator('#cnt-fgts .acct-sec-hd').getAttribute('aria-expanded'), 'false');
  assert.equal(await page.locator('#cnt-investments .acct-sec-hd').getAttribute('aria-expanded'), 'false');
});

test('CONTAS: cabeçalho do cartão mostra nome e valor da fatura, sem "vence" nem "estimada"', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 900 } });
  const payload = payloadComArtefatoDeFatura({ artifacts: false });
  payload.accounts.onBudget[0].cardNumbers = {
    currentBill: { amount: 8000, due: '2026-10-05', closing: '2026-09-28', source: 'estimated' },
    used: null, available: null, reconciliation: null,
  };
  await renderContas(page, payload, { realCss: true });
  await page.locator('.cat-hdr').first().click();

  const row = page.locator('.acct-row[data-account-id="cartao-a"]');
  assert.equal(await row.locator('.acct-name').innerText(), 'Cartão A');
  assert.match(await row.locator('.acct-v').innerText(), /80,00/);
  assert.ok(await row.locator('.acct-v').getAttribute('data-tooltip'), 'o valor mantém o tooltip');
  const cabecalho = await row.innerText();
  assert.doesNotMatch(cabecalho, /vence|estimada/i);

  await row.locator('.acct-toggle').click();
  const corpo = await page.locator('.acct-row[data-account-id="cartao-a"] + .txn-list').innerText();
  assert.match(corpo, /vence 05\/10, estimada/, 'o vencimento e a estimativa seguem no corpo expandido');
});

test('CONTAS: CET é impresso como taxa ANUAL, nunca como a razão crua', async t => {
  // `cet: 1.752443` é 175,24% AO ANO (a API devolve a razão, não o
  // percentual). A página imprimia
  // `String(cet) + '%'` → "1.752443%", uma taxa que parece trivial num
  // contrato que custa 64% do principal em 12 meses.
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderContas(page, unlinkedDebtsPayload(), { realCss: true });

  const cells = await page.locator('.acct-debt-metrics div').filter({ hasText: 'CET' })
    .locator('strong').allTextContents();

  assert.equal(cells[0], '175,24% a.a.');
  assert.equal(cells[1], '9,75% a.a.', 'razão pequena também passa pelo mesmo caminho');
  // A razão crua não pode aparecer em lugar nenhum do texto. Checar "sem ponto"
  // não serviria: "a.a." tem dois, e um CET de quatro dígitos levaria separador
  // de milhar em pt-BR.
  for (const [i, texto] of cells.entries()) {
    const cru = String(unlinkedDebtsPayload().debts.unlinked[i].loan.cet);
    assert.ok(!texto.includes(cru), `"${texto}" contém a razão crua ${cru}`);
    assert.match(texto, / a\.a\.$/, 'a periodicidade é o que impede a leitura como taxa mensal');
  }
});

test('CONTAS: hierarquia do detalhe de conta usa headings semânticos', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const payload = accountHierarchyPayload();
  await renderContas(page, payload, { realCss: true });
  await page.locator('.cat-hdr').click();
  await page.locator('[data-account-id="visa"]').locator('.acct-toggle').click();
  const panel = page.locator('[data-account-id="visa"] + .txn-list');
  const headings = await panel.locator('h3.acct-panel-title').allTextContents();
  assert.deepEqual(headings.map(text => text.trim()), [
    'Condições da conta', 'Fatura fechada', 'Movimentações recentes · 1 lançamento no mês',
  ]);

  await page.locator('[data-account-id="cash"]').locator('.acct-toggle').click();
  const plainHeadings = await page.locator('[data-account-id="cash"] + .txn-list h3.acct-panel-title')
    .allTextContents();
  assert.deepEqual(plainHeadings.map(text => text.trim()), ['Movimentações recentes']);
});

test('CONTAS: os blocos do painel expandido recuam como a linha da conta; só a transação sangra', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1024, height: 900 } });
  await renderContas(page, accountHierarchyPayload(), { realCss: true });
  await page.locator('.cat-hdr').click();
  await page.locator('[data-account-id="visa"]').locator('.acct-toggle').click();
  await page.locator('[data-account-id="visa"] + .txn-list .acct-panel-title').first()
    .waitFor({ state: 'visible' });

  const geo = await page.evaluate(() => {
    const row = document.querySelector('[data-account-id="visa"]');
    const panel = row.nextElementSibling;
    const card = panel.querySelector('.acct-card') || panel;
    const cs = getComputedStyle(row);
    const rowBox = row.getBoundingClientRect();
    const contentLeft = rowBox.left + parseFloat(cs.paddingLeft);
    const contentRight = rowBox.right - parseFloat(cs.paddingRight);
    // Medir a borda de CONTEÚDO: alguns títulos herdam o recuo da <section> que
    // os embrulha (padding zero neles), o "Movimentações recentes" o recebe
    // direto (padding próprio). Os dois casos alinham o texto no mesmo x.
    const titles = [...panel.querySelectorAll('h3.acct-panel-title')].map(h => {
      const hs = getComputedStyle(h);
      const b = h.getBoundingClientRect();
      return {
        text: h.textContent.trim(),
        left: b.left + parseFloat(hs.paddingLeft),
        right: b.right - parseFloat(hs.paddingRight),
      };
    });
    const txn = panel.querySelector('.txn-row').getBoundingClientRect();
    return {
      contentLeft, contentRight, titles,
      cardLeft: card.getBoundingClientRect().left,
      txnLeft: txn.left,
    };
  });

  assert.equal(geo.titles.length, 3);
  for (const title of geo.titles) {
    assert.ok(Math.abs(title.left - geo.contentLeft) <= 1,
      `"${title.text}" começa em ${title.left}, esperado alinhar com ${geo.contentLeft}`);
    assert.ok(Math.abs(title.right - geo.contentRight) <= 1,
      `"${title.text}" termina em ${title.right}, esperado alinhar com ${geo.contentRight}`);
  }
  // A linha de transação continua sangrando até a borda do card — é o que faz a
  // separadora dela acompanhar a do .acct-row logo acima.
  assert.ok(Math.abs(geo.txnLeft - geo.cardLeft) <= 1,
    `.txn-row em ${geo.txnLeft}, esperado sangrar até a borda do card em ${geo.cardLeft}`);
});

test('seção Dívidas: um cartão por conta — credora pelo extrato, sem ação de vínculo', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const payload = availablePayload();
  payload.isCurrentMonth = true;
  payload.debts = { cards: [debtCardFixture()], unlinked: [] };
  payload.indicadores = { updatedAt: '2026-09-19T10:24:00-03:00', series: {
    inpc: { value: 0.26, refDate: '2026-08-01', available: true, source: 'IBGE via BCB SGS 188' },
  } };
  await renderContas(page, payload);

  const card = page.locator('#cnt-debts [data-debt-account="credora"]');
  const texto = await card.innerText();
  assert.match(texto, /Empréstimo B/);
  assert.match(texto, /Credora Exemplo · contrato 0001234/);
  assert.match(texto, /Saldo devedor\s*R\$\u00A01\.803\.500,00/);
  assert.match(texto, /Extrato de 16\/09/);
  assert.equal(await card.locator('.acct-debt-recon').count(), 0, 'razão igual ao extrato não desenha nota');
  assert.equal(await page.locator('#cnt-debts [data-debt-confirm], #cnt-debts [data-debt-select]').count(), 0);

  // Compacto: a gaveta de custo nasce fechada e o indicador não tem bloco próprio.
  const cost = card.locator('.acct-debt-cost');
  assert.equal(await cost.getAttribute('open'), null, 'a gaveta de custo nasce fechada');
  assert.equal(await card.locator('.acct-cost-indicator').count(), 0,
    'o indicador deixou de ter bloco próprio');
  assert.doesNotMatch(texto, /INPC oficial mais recente/);
  // O indicador vive só no chip do cabeçalho, com competência e fonte no tooltip.
  const chip = card.locator('.mkt-chip');
  assert.equal(await chip.innerText(), 'INPC 0,26%');
  assert.match(await chip.getAttribute('data-tooltip'), /Competência: Ago\/26/);
  assert.match(await chip.getAttribute('data-tooltip'), /IBGE via BCB SGS 188/);
  // O efeito no saldo sobe para o cabeçalho — o sinal não fica escondido na gaveta.
  assert.match(await card.locator('.acct-bill-hd').innerText(), /saldo ↑ R\$\u00A03\.500,00/);

  // Abrir a gaveta revela taxas, composição e efeito detalhado.
  await cost.locator('> summary').click();
  const detail = await cost.innerText();
  assert.match(detail, /Última parcela paga · Ago\/26/);
  assert.match(detail, /Correção INPC\s*0,5%/);
  assert.match(detail, /Juros cobrados\s*0,89%/);
  assert.match(detail, /Custo observado\s*1,64%/);
  assert.match(detail, /Total de encargos\s*R\$\u00A029\.500,00/);
  assert.match(detail, /Parcela paga\s*R\$\u00A026\.000,00/);
  assert.match(detail, /Saldo aumentou\s*R\$\u00A03\.500,00/);
  // Encargos (composição) → taxas e efeito (resultado) → método/reserva anual (notas).
  const ordemCusto = await cost.evaluate(el => [...el.children].map(child => child.className));
  const idx = prefix => ordemCusto.findIndex(cls => cls.split(' ').includes(prefix));
  assert.ok(idx('acct-cost-lines') < idx('acct-cost-rates'));
  assert.ok(idx('acct-cost-rates') < idx('acct-cost-effect'));
  assert.equal(ordemCusto.at(-1).split(' ')[0], 'acct-cost-effect', 'o efeito no saldo fecha o painel da parcela');
  // Método, ressalva da correção e reserva anual aparecem uma vez por conta, fora das parcelas.
  const method = card.locator('.acct-debt-method');
  assert.equal(await method.count(), 1);
  assert.equal(await card.locator('.acct-cost-method').count(), 1);
  assert.equal(await method.locator('.acct-cost-note').count(), 2);
  assert.equal(await card.locator('.acct-debt-cost .acct-cost-method, .acct-debt-cost .acct-cost-note').count(), 0);
});

test('seção Dívidas: Últimas prestações declara as do contrato anterior', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const payload = availablePayload();
  payload.isCurrentMonth = true;
  const [atual] = debtCardFixture().installments;
  const anterior = { ...atual, dueDate: '2026-07-25', paidDate: '2026-07-25', previousContract: '0000999' };
  payload.debts = { cards: [debtCardFixture({ installments: [atual, anterior] })], unlinked: [] };
  await renderContas(page, payload);

  const list = page.locator('#cnt-debts [data-debt-account="credora"] .acct-debt-inst');
  await list.locator('> summary').click();
  assert.match(await list.innerText(), /Últimas prestações \(2\)/);
  assert.equal(await list.locator('.dtable-note').last().innerText(), 'Inclui 1 prestação do contrato anterior nº 0000999');
});

test('seção Dívidas: extrato divergente do razão mostra a diferença; Open Finance mostra o saldo do banco com nome próprio', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const payload = debtsLayoutPayload();
  payload.debts.cards[0].reconciliation = { date: '2026-08-25', statement: -180350000, ledger: -180000000, difference: 350000 };
  await renderContas(page, payload);

  assert.match(await page.locator('[data-debt-account="credora"] .acct-debt-recon').innerText(),
    /O razão difere do extrato em \+R\$\u00A03\.500,00 em 25\/08/);
  const mp = await page.locator('[data-debt-account="mp"]').innerText();
  assert.match(mp, /Para quitar hoje \(banco\)\s*R\$\u00A031\.600,00/);
  assert.match(mp, /desatualizada/);
  assert.match(mp, /1 parcela atrasada/);
  // Com extrato, o saldo do banco não compete com o razão no mesmo cartão.
  assert.doesNotMatch(await page.locator('[data-debt-account="fin"]').innerText(), /Para quitar hoje/);
});

test('seção Dívidas: dívida sugerida mostra botão Confirmar vínculo', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const payload = availablePayload();
  payload.isCurrentMonth = true;
  payload.debts = { cards: [], unlinked: [{
    loan: loanFixture({
      originalAmount: null, cet: null, interestRate: null, termMonths: null,
      installmentsPaid: null, installmentsRemaining: null, installmentsOverdue: 2,
      contractDate: null, dueDate: null,
    }),
    state: 'suggested', account: { id: 'a1', rotulo: 'Financiamento Exemplo' },
  }] };
  await renderContas(page, payload);

  const btn = page.locator('#cnt-debts [data-debt-confirm]');
  assert.equal(await btn.count(), 1);
  assert.equal(await btn.getAttribute('data-account-id'), 'a1');
  assert.equal(await btn.getAttribute('data-divida-id'), 'IPOC-1');
  assert.ok((await page.locator('#cnt-debts').innerText()).includes('atrasada'));
});

test('seção Dívidas: dívida não conciliada mostra seletor manual', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const payload = availablePayload();
  payload.isCurrentMonth = true;
  payload.debts = { cards: [], unlinked: [{
    loan: loanFixture({
      originalAmount: null, cet: null, interestRate: null, termMonths: null,
      installmentsPaid: null, installmentsRemaining: null, installmentsOverdue: 0,
      contractDate: null, dueDate: null,
    }),
    state: 'unmatched', account: null, freeAccounts: [{ id: 'a2', rotulo: 'Consignado Digital' }],
  }] };
  await renderContas(page, payload);

  assert.equal(await page.locator('#cnt-debts [data-debt-select]').count(), 1);
  assert.equal(await page.locator('#cnt-debts [data-debt-confirm]').count(), 0);
});

test('seção Dívidas: sem nenhuma dívida, a seção fica vazia (sem título "Dívidas")', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const payload = availablePayload();
  payload.isCurrentMonth = true;
  payload.debts = { cards: [], unlinked: [] };
  await renderContas(page, payload);

  assert.equal((await page.locator('#cnt-debts').innerText()).trim(), '');
});

/** Uma conta investimento/reserva no shape de `publicInvestmentAccountView`. */
function investmentFixture(overrides = {}) {
  return {
    accountId: 'a1', rotulo: 'Investimentos', papel: 'investimento',
    linkedItems: [{ id: 'item-1', institutionName: 'Toro Investimentos' }],
    state: 'reconciled', collectionComplete: true, subtotalCents: 500000, positionCount: 1, availableTodayCents: 500000,
    lockedCents: 0, lockedUntil: null, unknownLiquidityCents: 0, updatedAt: '2026-08-20',
    ledgerCents: 500000, diffCents: 0, candidateItems: [],
    ...overrides,
  };
}

test('seção Investimentos: conta reconciliada mostra subtotal e selo verde', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const payload = availablePayload();
  payload.isCurrentMonth = true;
  payload.investments = [investmentFixture()];
  await renderContas(page, payload);

  const texto = await page.locator('#cnt-investments').innerText();
  assert.match(texto, /Investimentos/);
  assert.match(texto, /R\$\s*5\.000,00/);
  assert.equal(await page.locator('#cnt-investments .pill--ok').count(), 1);
});

test('seção Investimentos: células de valores largos não se sobrepõem no cartão estreito do desktop', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const payload = availablePayload();
  payload.isCurrentMonth = true;
  payload.investments = [investmentFixture({
    state: 'divergent', subtotalCents: 12345678901, ledgerCents: 12245678901, diffCents: 100000000,
    availableTodayCents: 11145678901, lockedCents: 1200000000, lockedUntil: '2026-12-31',
  })];
  await renderContas(page, payload, { realCss: true });
  await page.addStyleTag({ content: '#cnt-investments { width: 320px; }' });
  const overlaps = await page.evaluate(() => {
    const grid = document.querySelector('#cnt-investments .acct-limit-grid');
    const box = grid.getBoundingClientRect();
    // O texto (não a célula) é o que vaza: mede o retângulo do conteúdo.
    const values = [...grid.querySelectorAll('strong')].map(el => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return range.getBoundingClientRect();
    });
    const hits = [];
    values.forEach((a, i) => {
      if (a.right > box.right + 0.5) hits.push(`fora:${i}`);
      values.slice(i + 1).forEach((b, j) => {
        if (a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5) hits.push(`${i}x${i + j + 1}`);
      });
    });
    return { hits, scroll: document.documentElement.scrollWidth > document.documentElement.clientWidth };
  });
  assert.deepEqual(overlaps.hits, []);
  assert.equal(overlaps.scroll, false);
});

test('seção Investimentos: conta divergente mostra selo âmbar com a diferença', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const payload = availablePayload();
  payload.isCurrentMonth = true;
  payload.investments = [investmentFixture({
    state: 'divergent', subtotalCents: 550000, availableTodayCents: 550000, diffCents: 50000,
  })];
  await renderContas(page, payload);

  assert.equal(await page.locator('#cnt-investments .pill--warn').count(), 1);
});

test('seção Investimentos: divergência PRESERVA o sinal e nunca esconde o número do razão', async t => {
  // Duas regras num teste só, porque foram o mesmo bug: `Math.abs(diffCents)`
  // no selo e nenhuma célula de razão na grade. Com o subtotal ABAIXO do razão
  // a diferença é negativa, e um "Diverge R$ 500,00" sem sinal afirma o
  // contrário do que aconteceu.
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const payload = availablePayload();
  payload.isCurrentMonth = true;
  payload.investments = [investmentFixture({
    state: 'divergent', subtotalCents: 450000, availableTodayCents: 450000,
    ledgerCents: 500000, diffCents: -50000,
  })];
  await renderContas(page, payload);

  const texto = await page.locator('#cnt-investments').innerText();
  // U+2212 é o menos canônico de fmtSigned — o hífen ASCII não vale.
  assert.match(texto, /Diverge\s+−R\$\s*500,00/);
  assert.doesNotMatch(texto, /Diverge\s+R\$\s*500,00/);
  // O razão aparece como número, ao lado do subtotal da Pluggy.
  assert.match(texto, /Razão/);
  assert.match(texto, /R\$\s*5\.000,00/);
  assert.match(texto, /R\$\s*4\.500,00/);
});

test('seção Investimentos: liquidez desconhecida aparece — as células não podem somar menos que o subtotal', async t => {
  // O domínio separa `unknownLiquidityCents` justamente para não presumir a
  // posição líquida; omitir a célula devolve a presunção pela porta da frente,
  // porque o leitor conclui que o resto está disponível.
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const payload = availablePayload();
  payload.isCurrentMonth = true;
  payload.investments = [investmentFixture({
    subtotalCents: 800000, availableTodayCents: 500000, lockedCents: 0,
    unknownLiquidityCents: 300000, ledgerCents: 800000,
  })];
  await renderContas(page, payload);

  const texto = await page.locator('#cnt-investments').innerText();
  assert.match(texto, /Sem liquidez informada/);
  assert.match(texto, /R\$\s*3\.000,00/);
});

test('seção Investimentos: liquidez desconhecida zerada não desenha a célula', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const payload = availablePayload();
  payload.isCurrentMonth = true;
  payload.investments = [investmentFixture({ unknownLiquidityCents: 0 })];
  await renderContas(page, payload);

  assert.doesNotMatch(await page.locator('#cnt-investments').innerText(), /Sem liquidez informada/);
});

test('seção Investimentos: datas saem formatadas dd/MM, nunca o ISO cru', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const payload = availablePayload();
  payload.isCurrentMonth = true;
  payload.investments = [investmentFixture({
    lockedCents: 200000, lockedUntil: '2026-12-31', updatedAt: '2026-08-20T13:45:00.000Z',
  })];
  await renderContas(page, payload);

  const texto = await page.locator('#cnt-investments').innerText();
  assert.match(texto, /Bloqueado até 31\/12/);
  assert.match(texto, /atualizado 20\/08/);
  assert.doesNotMatch(texto, /2026-12-31/);
  assert.doesNotMatch(texto, /2026-08-20T/);
});

test('seção Investimentos: conta reconciliada ainda oferece vincular MAIS itens e desvincular os atuais', async t => {
  // O array `investimentoItemIds` existe porque uma conta agrega vários itens
  // ao longo do tempo. Se os botões só aparecem antes do primeiro sucesso, o
  // segundo item nunca tem por onde entrar — e nenhum vínculo tem como sair.
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const payload = availablePayload();
  payload.isCurrentMonth = true;
  payload.investments = [investmentFixture({
    candidateItems: [{ id: 'item-2', institutionName: 'CEF', suggested: false }],
  })];
  await renderContas(page, payload);

  assert.equal(await page.locator('#cnt-investments [data-invest-link][data-action="link"]').count(), 1);
  assert.equal(await page.locator('#cnt-investments [data-invest-link][data-action="unlink"]').count(), 1);
  assert.match(await page.locator('#cnt-investments').innerText(), /Toro Investimentos/);
});

test('seção Investimentos: desvincular chama o endpoint com action unlink e o itemId certo', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const payload = availablePayload();
  payload.isCurrentMonth = true;
  payload.investments = [investmentFixture({
    linkedItems: [
      { id: 'item-1', institutionName: 'Toro Investimentos' },
      { id: 'item-2', institutionName: 'CEF' },
    ],
  })];
  await renderContas(page, payload);

  await page.locator('#cnt-investments [data-invest-link][data-item-id="item-2"]').click();
  const posts = await page.evaluate(() => /** @type {any} */ (window).__posts);
  const post = posts.find(p => p.url === '/api/investment-link');
  assert.ok(post, 'nenhum POST para /api/investment-link');
  assert.deepEqual(post.body, { actualAccountId: 'a1', itemId: 'item-2', action: 'unlink' });
});

test('seção Investimentos: vincular continua mandando action link', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const payload = availablePayload();
  payload.isCurrentMonth = true;
  payload.investments = [investmentFixture({
    linkedItems: [], state: 'no-link',
    subtotalCents: null, positionCount: null, availableTodayCents: null, lockedCents: null,
    unknownLiquidityCents: null, updatedAt: null, ledgerCents: null, diffCents: null,
    candidateItems: [{ id: 'item-9', institutionName: 'CEF', suggested: true }],
  })];
  await renderContas(page, payload);

  await page.locator('#cnt-investments [data-invest-link][data-item-id="item-9"]').click();
  const posts = await page.evaluate(() => /** @type {any} */ (window).__posts);
  const post = posts.find(p => p.url === '/api/investment-link');
  assert.deepEqual(post.body, { actualAccountId: 'a1', itemId: 'item-9', action: 'link' });
});

test('seção Investimentos: conta sem vínculo mostra itens candidatos com botão de vínculo', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const payload = availablePayload();
  payload.isCurrentMonth = true;
  payload.investments = [investmentFixture({
    linkedItems: [], state: 'no-link', subtotalCents: null, positionCount: null,
    availableTodayCents: null, lockedCents: null, unknownLiquidityCents: null, updatedAt: null,
    ledgerCents: null, diffCents: null,
    candidateItems: [{ id: 'item-1', institutionName: 'Toro Investimentos', suggested: true }],
  })];
  await renderContas(page, payload);

  assert.equal(await page.locator('#cnt-investments [data-invest-link]').count(), 1);
});

test('seção Investimentos: omitida por completo quando não há conta investimento/reserva', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const payload = availablePayload();
  payload.isCurrentMonth = true;
  payload.investments = [];
  await renderContas(page, payload);

  assert.equal((await page.locator('#cnt-investments').innerText()).trim(), '');
});

test('CONTAS: mês histórico não mostra limites atuais (financialProfile null)', async t => {
  // Task 6: financialProfile só viaja no mês corrente — mês fechado recebe
  // null por conta, e o painel de limite não pode renderizar nem quebrar.
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderContas(page, availablePayload());

  await page.locator('.cat-hdr').first().click();
  assert.equal(await page.locator('.acct-flag').count(), 0);
  assert.equal(await page.locator('.acct-limit').count(), 0);
});

test('CONTAS: painel de limite cabe em uma coluna a 390px, sem badge cortado, e as linhas do cartão têm alvo de toque ≥24px', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });

  const payload = {
    ok: true,
    month: '2026-08',
    isCurrentMonth: true,
    accounts: {
      onBudget: [
        {
          id: 'cef',
          name: 'Conta Corrente A',
          accountType: 'checking',
          balance: -500000,
          transactionCount: 0,
          transactions: [],
          financialProfile: {
            kind: 'bank', currency: 'BRL', sourceState: 'current',
            sourceUpdatedAt: '2026-08-24T10:00:00.000Z', creditCard: null,
            overdraft: {
              contracted: 1000000, used: 500000, available: 500000, unarranged: 0,
              pct: 500000 / 1000000, tier: 'ok', usageEstimated: false, origin: 'pluggy-current',
            },
          },
        },
        {
          // Cartão com totais resolvidos E linhas desagregadas — é o único
          // jeito de exercitar `.acct-limit-lines` de verdade: cheque
          // especial nunca carrega `lines` (accountFinancialSummary sempre
          // devolve []).
          id: 'card',
          name: 'Cartão Visa A',
          accountType: 'creditCard',
          balance: -120000,
          transactionCount: 0,
          transactions: [],
          financialProfile: {
            kind: 'credit-card', currency: 'BRL', sourceState: 'current',
            sourceUpdatedAt: '2026-08-24T10:00:00.000Z', overdraft: null,
            creditCard: {
              totalLimit: 650000, availableLimit: 530000, usedLimit: 120000,
              flexible: false, customizedLimit: null,
              lines: [
                { consolidationType: 'INDIVIDUAL', creditLineLimitType: 'LIMIT',
                  limitAmount: 500000, usedAmount: 120000, currencyCode: 'BRL' },
                { consolidationType: 'CONSOLIDADO', creditLineLimitType: 'LIMITE_CREDITO_TOTAL',
                  limitAmount: 650000, usedAmount: null, currencyCode: 'BRL' },
              ],
              pct: 120000 / 650000, tier: 'ok', origin: 'pluggy-current',
            },
          },
        },
      ],
      offBudget: [],
    },
    scope: { omittedOpenAccounts: [] },
    overdraft: [],
    overdraftAsOf: 'current',
    netWorthHistory: {},
  };
  await renderContas(page, payload, { realCss: true });
  await page.locator('.cat-hdr').click();
  await page.locator('[data-account-id="cef"]').locator('.acct-toggle').click();

  const grid = page.locator('[data-account-id="cef"] + .txn-list .acct-limit-grid');
  await grid.waitFor({ state: 'visible' });
  assert.equal(await grid.evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length), 1,
    'a grade de limite tem de virar uma coluna a 390px');

  // Composição (limite/uso) → resultado (disponível isolado) → origem. O
  // disponível não volta a ser uma parcela da grade.
  const painel = page.locator('[data-account-id="cef"] + .txn-list .acct-limit');
  const ordemPainel = await painel.evaluate(el => [...el.children].map(child => child.className));
  assert.deepEqual(ordemPainel.slice(0, 4),
    ['acct-panel-title', 'acct-limit-grid', 'acct-limit-result', 'acct-limit-source']);
  assert.match(await painel.locator('.acct-limit-result').innerText(), /Limite disponível\s*R\$\s*5\.000,00/);

  const badge = page.locator('.acct-row .acct-flag').first();
  const box = await badge.boundingBox();
  assert.ok(box && box.width > 0 && box.height > 0, `badge sem largura visível: ${JSON.stringify(box)}`);

  await page.locator('[data-account-id="card"]').locator('.acct-toggle').click();
  const cardPanel = page.locator('[data-account-id="card"] + .txn-list');
  const details = cardPanel.locator('details.acct-limit-lines summary');
  await details.waitFor({ state: 'visible' });
  const summaryBox = await details.boundingBox();
  assert.ok(summaryBox && summaryBox.height >= 24,
    `alvo de toque do <details> abaixo de 24px: ${JSON.stringify(summaryBox)}`);

  // Conteúdo das linhas: dinheiro formatado via fmt (nunca em bruto), rótulo
  // escapado, sem nenhum ID cru da Pluggy (o shape sanitizado não carrega um).
  await details.click();
  const linesText = await cardPanel.locator('.acct-limit-lines').innerText();
  assert.match(linesText, /INDIVIDUAL/);
  assert.match(linesText, /R\$\s*5\.000,00/);
  assert.match(linesText, /usado\s*R\$\s*1\.200,00/);
  assert.match(linesText, /CONSOLIDADO/);
  assert.match(linesText, /R\$\s*6\.500,00/);
  assert.doesNotMatch(linesText, /\bid\b/i);
});

test('CONTAS: a variação do patrimônio diz desde quando — mês em andamento e mês fechado', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const ctxDe = async payload => {
    const page = await browser.newPage();
    await renderContas(page, payload);
    const text = semNbsp(await page.locator('.phead-ctx').innerText());
    await page.close();
    return text;
  };
  // Mês fechado: a variação é do próprio mês, nunca "este mês".
  const fechado = await ctxDe(availablePayload());
  assert.match(fechado, /^Variação no mês: [+−]R\$ [\d.,]+$/);
  // Mês em andamento: conta desde o fechamento do mês anterior, nomeado.
  const corrente = await ctxDe({ ...availablePayload(), isCurrentMonth: true });
  assert.match(corrente, /^Variação no mês: [+−]R\$ [\d.,]+ desde o fim de abril de 2026$/);
  for (const text of [fechado, corrente]) assert.doesNotMatch(text, /este mês|→/);
});

test('CONTAS: a manchete é o patrimônio em BRL e diz o que ficou fora do total', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const payload = availablePayload();
  // Conta USD fica fora de liveNetWorth (moeda incompatível), mas o leitor
  // precisa saber que existe e quanto vale — sem conversão cambial.
  payload.accounts.onBudget.push({
    id: 'usd', name: 'Conta USD', accountType: 'checking', balance: 500000, transactionCount: 0, transactions: [],
  });
  await renderContas(page, payload);

  assert.match(await page.locator('#cnt-head .phead-lbl').innerText(), /^Patrimônio em BRL$/);
  const ctx = semNbsp(await page.locator('#cnt-head .phead-ctx').innerText());
  assert.match(ctx, /No exterior: US\$\s*5[.,]000[.,]00 · fora do total/);
  assert.match(ctx, /^Variação no mês: [+−]R\$ [\d.,]+ · /, 'a variação continua na frente do contexto');

  const rodape = semNbsp(await page.locator('.account-scope-note').innerText());
  assert.match(rodape, /^2 de 3 contas entram no patrimônio em reais\./);
  assert.match(semNbsp(await page.locator('.account-scope-note').getAttribute('data-tooltip') || ''),
    /configuradas no Actual Budget: 3/);
  assert.match(semNbsp(await page.locator('.account-scope-note').getAttribute('data-tooltip') || ''),
    /incluídas no total em BRL: 2/,
    'o rodapé separa o que está configurado do que entra na soma em reais');
});

test('CONTAS: com PTAX a manchete soma o USD convertido e mostra o sinal do saldo no exterior', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const payload = availablePayload();
  payload.accounts.onBudget.push({
    id: 'usd', name: 'Conta USD', accountType: 'checking', balance: -312075, transactionCount: 0, transactions: [],
  });
  payload.ptax = { value: 5, refDate: '2026-11-09' };
  await renderContas(page, payload);

  const ctx = semNbsp(await page.locator('#cnt-head .phead-ctx').innerText());
  assert.match(ctx, /No exterior: −US\$\s*3[.,]120[.,]75 \(−R\$\s*15\.603,75 a R\$\s*5,0000\/US\$\)/);
  assert.doesNotMatch(ctx, /fora do total/);
  // R$ 48.200,00 em BRL − R$ 15.603,75 convertidos
  assert.equal(semNbsp(await page.locator('#cnt-head .phead-val').innerText()), 'R$ 32.596,25');
});

test('CONTAS: o cabeçalho não repete número que já é header de grupo (lei 2)', async t => {
  // Esta é a asserção que trava o motivo do redesign: o card
  // "No orçamento" era o MESMO número do header de grupo da lista
  // logo abaixo. Quando este teste falhar, mova o dado para a seção dona — não
  // afrouxe a regra.
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderContas(page, availablePayload());

  const MONEY = /[−+-]?\s*(?:R\$|US\$)\s*[\d.,]+/g;
  const moedas = (txt) => (txt.match(MONEY) || []).map(v => v.replace(/\s+/g, ''));

  const ctx = await page.locator('.phead-ctx').count()
    ? await page.locator('.phead-ctx').innerText()
    : '';
  const corpo = await page.locator('#cnt-content').innerText();

  for (const valor of new Set(moedas(ctx))) {
    const vezes = moedas(corpo).filter(v => v === valor).length;
    assert.equal(vezes, 1,
      `${valor} aparece ${vezes}× — está na .phead-ctx E numa seção da mesma página`);
  }

  // E o contexto não pode nomear os totais de grupo, que a lista já imprime.
  assert.doesNotMatch(ctx, /no orçamento|fora do orçamento|exterior/i,
    'totais por grupo já são headers da lista — não voltam ao topo');
});

// ─── FAVORITAS ───────────────────────────────────────────────────────────────

test('CONTAS: a vista Favoritas nasce com os extratos colapsados e o toque abre', async t => {
  // v2.135.2: o extrato não abre mais sozinho — a página começa colapsada em
  // qualquer número de favoritas; quem quer o extrato toca na linha.
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderContas(page, favoritasPayload());

  assert.equal(await page.locator('.viewtab[aria-pressed="true"]').innerText(), 'Favoritas');
  assert.equal(await page.locator('.acct-row[data-account-id]').count(), 2,
    'a vista mostra só as contas marcadas');
  assert.equal(await page.locator('.cat-hdr').count(), 0,
    'grupo e total de grupo só existem na vista Todas — aqui seriam número sem dono');

  const extratos = page.locator('.txn-list');
  assert.equal(await extratos.count(), 2);
  assert.equal(await extratos.first().isVisible(), false, 'a página nasce colapsada');
  assert.equal(await extratos.last().isVisible(), false);
  assert.equal(await page.locator('.acct-row[data-account-id]').first().locator('.acct-toggle').getAttribute('aria-expanded'), 'false');
  assert.match(await page.locator('#cnt-accounts').innerText(), /Conta Corrente A[\s\S]*Cartão Visa A/,
    'a ordem é a natural das contas, não a da marcação');

  // O colapso inicial não pode matar o extrato: o toque continua abrindo.
  await page.locator('.acct-row[data-account-id]').first().locator('.acct-toggle').click();
  await assert.doesNotReject(page.locator('.acct-row.open').first().waitFor());
  assert.equal(await extratos.first().isVisible(), true);
});

test('CONTAS: categoria do extrato é texto corrido, sem pill de fundo', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderContas(page, favoritasPayload());

  await page.locator('.acct-row[data-account-id]').first().locator('.acct-toggle').click();
  const cat = page.locator('.acct-card .txn-list .txn-cat').first();
  await assert.doesNotReject(cat.waitFor());
  const cs = await cat.evaluate(el => {
    const s = getComputedStyle(el);
    return { bg: s.backgroundColor, paddingLeft: s.paddingLeft };
  });
  assert.equal(cs.bg, 'rgba(0, 0, 0, 0)', 'a categoria no extrato de Contas não veste fundo');
  assert.equal(cs.paddingLeft, '0px', 'sem pill, sem padding lateral');
});

test('CONTAS: extrato mobile mostra a categoria completa e preserva a descrição', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const payload = favoritasPayload([]);
  payload.accounts.onBudget = [{
    id: 'card',
    name: 'Cartão Visa A',
    accountType: 'creditCard',
    balance: -1426291,
    transactionCount: 1,
    transactions: [{
      id: 'airbnb',
      date: '2026-05-28',
      amount: -10833,
      description: 'AIRBNB * HMCFQ4S',
      categoryName: '✈️ Viagem a Trabalho',
      transferAccount: null,
    }],
  }];
  payload.accounts.offBudget = [];
  await renderContas(page, payload, { realCss: true });

  await page.locator('.cat-hdr').click();
  await page.locator('.acct-row[data-account-id="card"]').locator('.acct-toggle').click();
  const geometry = await page.locator('.acct-card .txn-row').evaluate(row => {
    const description = row.querySelector('.txn-desc').getBoundingClientRect();
    const rowBox = row.getBoundingClientRect();
    return {
      descriptionWidth: description.width,
      rowHeight: rowBox.height,
      horizontalOverflow: row.scrollWidth > row.clientWidth + 1,
    };
  });
  const category = page.locator('.acct-card .txn-row .txn-cat');

  assert.equal(await category.innerText(), '✈️ Viagem a Trabalho', 'categoria inteira fica visível no telefone');
  assert.equal(await category.getAttribute('tabindex'), null);
  assert.ok(geometry.descriptionWidth >= 120,
    `descrição recebeu só ${geometry.descriptionWidth}px no extrato de 390px`);
  assert.ok(geometry.rowHeight <= 104,
    `uma transação virou uma faixa de ${geometry.rowHeight}px por quebra letra a letra`);
  assert.equal(geometry.horizontalOverflow, false, 'a linha corrigida não pode criar rolagem horizontal');
});

test('CONTAS direto no mobile: categoria e transferência ficam legíveis sem tooltip', async t => {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections?.(); server.close(); });
  const port = /** @type {any} */ (server.address()).port;
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const payload = favoritasPayload([]);
  payload.accounts.onBudget = [{
    id: 'card', name: 'Cartão Visa A', accountType: 'creditCard', balance: -1426291,
    transactionCount: 2,
    transactions: [
      { id: 'market', date: '2026-09-12', amount: -10833,
        description: 'Compra semanal', categoryName: 'Mercado', transferAccount: null },
      { id: 'transfer', date: '2026-09-11', amount: -5000,
        description: 'Aporte', categoryName: null, transferAccount: 'Reserva' },
    ],
  }];
  payload.accounts.offBudget = [];
  payload.month = '2026-09';
  payload.isCurrentMonth = true;
  await page.route('**/api/contas?*', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify(payload),
  }));

  await page.clock.setFixedTime('2026-09-12T14:00:00');
  await page.goto(`http://127.0.0.1:${port}/contas`, { waitUntil: 'domcontentloaded' });
  await page.locator('.cat-hdr').click();
  await page.locator('.acct-row[data-account-id="card"]').locator('.acct-toggle').click();

  const category = page.locator('.acct-card .txn-row').filter({ hasText: 'Compra semanal' }).locator('.txn-cat');
  assert.equal(await category.innerText(), 'Mercado');
  assert.equal(await category.getAttribute('tabindex'), null);

  const transfer = page.locator('.acct-card .txn-row').filter({ hasText: 'Aporte' }).locator('.txn-transfer');
  assert.equal(await transfer.innerText(), 'para Reserva', 'a contraparte aparece no telefone');
  assert.equal(await transfer.getAttribute('tabindex'), null);
});

test('CONTAS: qualquer número de favoritas nasce colapsado', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderContas(page, favoritasPayload(['cef', 'nubank', 'mpvisa', 'itau']));

  assert.equal(await page.locator('.acct-row[data-account-id]').count(), 4);
  assert.equal(await page.locator('.acct-row.open').count(), 0);
  assert.equal(await page.locator('.acct-row[data-account-id]').first().locator('.acct-toggle').getAttribute('aria-expanded'), 'false');
  assert.equal(await page.locator('.txn-list').first().isVisible(), false);
});

test('CONTAS: a estrela marca a conta sem abrir o extrato da linha', async t => {
  // A armadilha: as duas delegações (colapsável e estrela) vivem no MESMO
  // #cnt-accounts, então um clique na estrela chegaria ao toggle da linha.
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderContas(page, favoritasPayload());

  await page.locator('.viewtab[data-view="all"]').click();
  // A estrela mora dentro do grupo, que abre fechado — o mesmo caminho que o
  // usuário percorre para marcar uma conta.
  await page.locator('.sec-expand-all').click();
  const row = page.locator('.acct-row[data-account-id="nubank"]');
  const star = row.locator('.acct-star');
  assert.equal(await star.getAttribute('aria-pressed'), 'false');

  await star.click();

  assert.equal(await row.locator('.acct-toggle').getAttribute('aria-expanded'), 'false',
    'clicar na estrela não pode abrir o extrato da linha');
  assert.equal(await star.getAttribute('aria-pressed'), 'true');
  assert.deepEqual(await page.evaluate(() => /** @type {any} */ (window).__posts), [{
    url: '/api/account-favorite',
    body: { id: 'nubank', favorite: true },
  }]);
});

test('CONTAS: falha do servidor devolve a estrela ao estado anterior', async t => {
  // Estrela que fica pintada sobre um POST que falhou mente sobre o que está
  // salvo — e o usuário só descobre no próximo aparelho.
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderContas(page, favoritasPayload());

  await page.evaluate(() => {
    /** @type {any} */ (window).__postResponse = () => ({ status: 500, ok: false, error: 'boom' });
  });
  await page.locator('.viewtab[data-view="all"]').click();
  await page.locator('.sec-expand-all').click();
  const star = page.locator('.acct-row[data-account-id="nubank"] .acct-star');
  await star.click();

  await page.waitForFunction(() =>
    document.querySelector('.acct-row[data-account-id="nubank"] .acct-star')
      ?.getAttribute('aria-pressed') === 'false');
});

test('CONTAS: botão de sync por conta só aparece nas contas Pluggy e não abre o extrato', async t => {
  // Mesma armadilha da estrela: as duas delegações vivem no mesmo #cnt-accounts.
  const payload = favoritasPayload(['cef', 'mpvisa']);
  for (const a of payload.accounts.onBudget) a.pluggySync = a.id === 'cef';
  for (const a of payload.accounts.offBudget) a.pluggySync = false;

  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderContas(page, payload);
  await page.evaluate(() => {
    const w = /** @type {any} */ (window);
    w.__acctSync = [];
    w.AppActions = { accountSync: (...args) => w.__acctSync.push(args.slice(0, 2)) };
  });

  // Vista Favoritas: Conta Corrente A é favorita e tem o botão.
  assert.equal(await page.locator('.acct-fav-list .acct-row[data-account-id="cef"] .acct-sync').count(), 1);

  // Vista Todas: só Conta Corrente A tem; Conta B (não-Pluggy) não.
  await page.locator('.viewtab[data-view="all"]').click();
  await page.locator('.sec-expand-all').click();
  const row = page.locator('.acct-row[data-account-id="cef"]');
  assert.equal(await row.locator('.acct-sync').count(), 1);
  assert.equal(await page.locator('.acct-row[data-account-id="nubank"] .acct-sync').count(), 0);

  await row.locator('.acct-sync').click();
  assert.equal(await row.locator('.acct-toggle').getAttribute('aria-expanded'), 'false',
    'clicar no sync não pode abrir o extrato da linha');
  assert.deepEqual(await page.evaluate(() => /** @type {any} */ (window).__acctSync), [['cef', 'Conta Corrente A']]);
});

test('CONTAS: botão de sync + nome real sobrevivem a 390px (piso de 95px)', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const payload = {
    ok: true, month: '2026-08', isCurrentMonth: true,
    accounts: {
      onBudget: [{
        id: 'mpvisa', name: 'CC Mercado Pago Visa Infinite', accountType: 'creditCard',
        balance: -184735, transactionCount: 0, transactions: [], pluggySync: true,
      }],
      offBudget: [],
    },
    scope: { omittedOpenAccounts: [] }, overdraft: [], overdraftAsOf: 'current',
    netWorthHistory: {}, favorites: ['mpvisa'],
  };
  await renderContas(page, payload, { realCss: true });

  const row = page.locator('.acct-fav-list .acct-row[data-account-id="mpvisa"]');
  const nome = row.locator('.acct-name');
  await nome.waitFor();
  assert.equal(await row.locator('.acct-sync').count(), 1);
  const espacoDoNome = await row.evaluate((el) => {
    const bloco = /** @type {HTMLElement} */ (el.querySelector('.acct-n'));
    const topo = /** @type {HTMLElement} */ (el.querySelector('.acct-name')).getBoundingClientRect().top;
    let espaco = bloco.clientWidth;
    for (const sel of ['.acct-star', '.acct-sync', '.acct-flag']) {
      const c = el.querySelector(sel);
      if (c && Math.abs(c.getBoundingClientRect().top - topo) < 6) espaco -= c.getBoundingClientRect().width;
    }
    return espaco;
  });
  assert.ok(espacoDoNome >= 95, `coluna do nome caiu para ${Math.round(espacoDoNome)}px (piso 95px)`);
  assert.equal(await row.locator('.acct-n').evaluate(el => el.scrollWidth > el.clientWidth + 1), false,
    'nome + botões transbordam o card a 390px');
});
test('CONTAS WebKit iPhone: saldo na faixa do nome, ações e selo abaixo dela', async t => {
  // Até 07/10/2026 o telefone empilhava nome · sync + selo · tipo · barra ·
  // saldo, e o cartão favorito chegava a 152px com o saldo sozinho numa faixa.
  // A faixa de status agora é fixa (barra inteira + selos na linha de baixo),
  // o que custa uma linha também no cartão: 123px é o desenho completo, e o
  // teto só barra uma faixa a mais (≥18px) por regressão.
  const { webkit } = require('playwright');
  let browser;
  try { browser = await launchShared(webkit, { headless: true }); }
  catch { t.skip('WebKit indisponível'); return; }
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: IPHONE_VIEWPORT, isMobile: true, hasTouch: true });
  const conta = (id, name, accountType, balance, profile) => ({
    id, name, accountType, balance, transactionCount: 35, transactions: [], pluggySync: true,
    financialProfile: profile,
  });
  const payload = {
    ok: true, month: '2026-08', isCurrentMonth: true,
    accounts: {
      onBudget: [
        conta('cartao', 'Cartão Exemplo Visa', 'creditCard', -1048754,
          overdraftProfile({ contracted: 1800000, used: 1048754, tier: 'ok' })),
        conta('corrente', 'Banco Exemplo', 'checking', -1304209,
          overdraftProfile({ contracted: 1500000, used: 1304209, tier: 'critico' })),
      ],
      offBudget: [],
    },
    scope: { omittedOpenAccounts: [] }, overdraft: [], overdraftAsOf: 'current',
    netWorthHistory: {}, favorites: ['cartao', 'corrente'],
  };
  await renderContas(page, payload, { realCss: true, mobile: true });

  const medir = () => page.$$eval('.acct-row:not(.acct-total)', rows => rows.map(row => {
    const caixa = (/** @type {string} */ sel) => row.querySelector(sel)?.getBoundingClientRect() ?? null;
    const nome = /** @type {DOMRect} */ (caixa('.acct-name'));
    const cortados = [...row.querySelectorAll('.acct-name, .acct-v, .acct-type, .acct-flag')]
      .filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className);
    return {
      id: row.getAttribute('data-account-id'), altura: row.getBoundingClientRect().height,
      nome, saldo: caixa('.acct-v'), acoes: caixa('.acct-actions'), selo: caixa('.acct-flag'),
      direita: row.getBoundingClientRect().right, cortados,
    };
  }));
  for (const vista of ['fav', 'all']) {
    if (vista === 'all') {
      await page.locator('.viewtab[data-view="all"]').click();
      await page.locator('.sec-expand-all').click();
    }
    await page.locator('.acct-row .acct-name').first().waitFor();
    for (const l of await medir()) {
      assert.ok(Math.abs(l.saldo.top - l.nome.top) < 4, `${vista}/${l.id}: o saldo saiu da faixa do nome`);
      assert.ok(l.acoes && l.acoes.top >= l.nome.bottom - 1, `${vista}/${l.id}: ações dividem a faixa do nome`);
      assert.ok(l.selo && l.selo.top >= l.nome.bottom - 1, `${vista}/${l.id}: selo divide a faixa do nome`);
      assert.ok(l.saldo.right <= l.direita && l.acoes.right <= l.direita, `${vista}/${l.id}: vazou do cartão`);
      assert.deepEqual(l.cortados, [], `${vista}/${l.id}: texto ou número cortado`);
      assert.ok(l.altura <= 130, `${vista}/${l.id}: linha com ${Math.round(l.altura)}px (teto 130px)`);
    }
  }
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
});

test('CONTAS: sem favoritas não há abas e a tela é a lista completa de hoje', async t => {
  // Nada de vista vazia para desenhar: a descoberta do recurso é a estrela,
  // que aparece em toda linha da lista completa.
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderContas(page, favoritasPayload([]));

  assert.equal(await page.locator('.viewtab').count(), 0);
  assert.ok(await page.locator('.cat-hdr').count() > 0, 'a lista agrupada continua sendo a tela');
  assert.ok(await page.locator('.acct-star').count() > 0, 'a estrela precisa estar visível para ser descoberta');
});

test('CONTAS: a vista escolhida sobrevive à troca de mês', async t => {
  // loadContas re-renderiza a seção inteira a cada mês; sem estado de módulo, a
  // navegação jogaria o usuário de volta em Favoritas a cada seta.
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderContas(page, favoritasPayload());

  await page.locator('.viewtab[data-view="all"]').click();
  assert.ok(await page.locator('.cat-hdr').count() > 0);

  await page.evaluate(async () => { await /** @type {any} */ (window).__onMonth('2026-04'); });

  assert.equal(await page.locator('.viewtab[aria-pressed="true"]').innerText(), 'Todas');
  assert.ok(await page.locator('.cat-hdr').count() > 0, 'a troca de mês não pode ressetar a vista');
});

test('CONTAS: grupo e conta abertos (chave dinâmica por id) voltam abertos depois de recarregar o mês', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderContas(page, availablePayload());

  await page.locator('.cat-hdr').first().click();
  await page.locator('.acct-row[data-account-id="investment"] .acct-toggle').click();
  const grupoKey = await page.locator('.cat-hdr').first().getAttribute('data-dobra');
  assert.ok(grupoKey && grupoKey.startsWith('contas.grupo.'), 'o grupo usa a chave estável do grupo');
  const gravado = await page.evaluate(keys => keys.map(k => /** @type {any} */ (window).Dobras.get(k)), ['contas.conta.investment', grupoKey]);
  assert.deepEqual(gravado, [true, true], 'a conta usa o id, não a posição');

  await page.evaluate(async () => { await /** @type {any} */ (window).__onMonth('2026-04'); });
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 50)));
  assert.equal(await page.locator('.cat-hdr').first().getAttribute('aria-expanded'), 'true');
  assert.equal(await page.locator('.acct-row[data-account-id="investment"] .acct-toggle').getAttribute('aria-expanded'), 'true');
  assert.equal(await page.locator('.acct-row[data-account-id="savings"] .acct-toggle').getAttribute('aria-expanded'), 'false',
    'só a conta que o usuário abriu');
  assert.equal(await page.locator('.acct-row[data-account-id="investment"]').evaluate(el => el.classList.contains('open')), true);

  await page.locator('.cat-hdr').first().click();
  await page.locator('.sec-expand-all').first().click();
  const grupos = await page.locator('.cat-hdr').evaluateAll(els => els.map(el => el.getAttribute('data-dobra')));
  const abertos = await page.evaluate(keys => keys.map(k => /** @type {any} */ (window).Dobras.get(k)), grupos);
  assert.ok(grupos.length > 0 && abertos.every(aberto => aberto === true), 'Expandir tudo também grava');
});

function payloadComFaturaEstimada() {
  const payload = payloadComRotativo();
  payload.favorites = [];
  payload.revolving = {};
  payload.accounts.onBudget.find(a => a.id === 'cartao-a').bills.openEstimate = {
    cycle: 10000, toPay: 234500, revolving: 0, total: 244500,
    from: '2026-09-28', to: '2026-10-28', due: '2026-11-04',
    toPayEstimated: true, toPayDue: '2026-10-05', toPayClosing: '2026-09-28', toPayDueDate: '2026-10-04',
  };
  return payload;
}

for (const mobile of [false, true]) {
  test(`CONTAS: fatura estimada e prazo no painel (${mobile ? 'WebKit 393px' : '1920px'})`, async t => {
    const { webkit } = require('playwright');
    let browser;
    try { browser = mobile ? await launchShared(webkit, { headless: true }) : await launchShared(chromium, chromiumLaunchOptions()); }
    catch (e) { if (!mobile) throw e; t.skip('WebKit indisponível'); return; }
    t.after(() => browser.close());
    const context = await browser.newContext({ viewport: mobile ? { width: 393, height: 852 } : { width: 1920, height: 1080 },
      hasTouch: mobile, isMobile: mobile });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await renderContas(page, payloadComFaturaEstimada(), { realCss: true, mobile });
    const row = page.locator('.acct-row[data-account-id="cartao-a"]');
    if (!(await row.isVisible())) await page.locator('.cat-hdr').first().click();
    await row.locator('.acct-toggle').click();
    const bill = page.locator('.acct-bill', { hasText: 'Fatura em aberto' });
    await bill.waitFor({ state: 'visible' });
    const billText = (await bill.innerText()).replace(/\s+/g, ' ');
    assert.match(billText, /Fatura fechada a pagar ~R\$ 2\.345,00 \(estimada, até 05\/10\)/);
    assert.match(billText, /Fechamento: 28\/09 · Vencimento: 04\/10/,
      'a linha descreve a fatura fechada a pagar, não o ciclo aberto');
    await assertNoOverflow(page);
    assert.deepEqual(errors, []);
  });
}

/** Payload com o mês inteiro (25 transações) numa conta: o servidor manda tudo
 * e o painel revela 20 por vez. */
function payloadMesInteiro(total = 25, month = '2026-05') {
  const txn = index => ({
    id: `pg-${index}`, date: `${month}-20`, amount: -1000,
    description: `Movimentação ${index}`, categoryName: 'Outros', transferAccount: null,
  });
  return {
    ok: true, month, isCurrentMonth: false,
    accounts: {
      onBudget: [{
        id: 'investment', name: 'Investimentos', accountType: 'investment', balance: 4720000,
        transactionCount: total,
        transactions: Array.from({ length: total }, (_, index) => txn(index + 1)),
      }],
      offBudget: [],
    },
    scope: { omittedOpenAccounts: [] }, overdraft: [], overdraftAsOf: 'unavailable-historical',
    netWorthHistory: {},
  };
}

/** Abre o grupo e o painel da conta e devolve o painel do extrato. */
async function abrirExtrato(page, tap = false) {
  const act = async loc => {
    if (await loc.getAttribute('aria-expanded') !== 'true') await (tap ? loc.tap() : loc.click());
  };
  await act(page.locator('.cat-hdr').first());
  const row = page.locator('.acct-row[data-account-id="investment"]');
  await act(row.locator('.acct-toggle'));
  return { row, panel: page.locator(`#${await row.locator('.acct-toggle').getAttribute('aria-controls')}`) };
}

test('CONTAS: "Carregar mais" revela o mês já carregado, 20 por clique, sem rede (390px)', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await renderContas(page, payloadMesInteiro(45), { realCss: true });
  await page.evaluate(() => {
    const w = /** @type {any} */ (window);
    w.__requests = [];
    const base = w.fetch;
    w.fetch = (url, init) => { w.__requests.push(String(url)); return base(url, init); };
  });

  const { row, panel } = await abrirExtrato(page);
  assert.equal(await panel.locator('.txn-row').count(), 20, 'nasce com 20 linhas');
  assert.match(await panel.innerText(), /20 de 45 lançamentos no mês/);
  const btn = panel.locator('.txn-more-btn');
  assert.equal(await btn.innerText(), 'Carregar mais');

  await btn.click();
  assert.equal(await panel.locator('.txn-row').count(), 40, 'a segunda página é ACRESCENTADA');
  assert.match(await panel.innerText(), /40 de 45 lançamentos no mês/);
  assert.equal(await panel.locator('.txn-more-btn').count(), 1);

  await btn.click();
  assert.equal(await panel.locator('.txn-row').count(), 45);
  assert.doesNotMatch(await panel.innerText(), /de 45 transações/);
  assert.equal(await panel.locator('.txn-more-btn').count(), 0, 'o botão some quando tudo está visível');
  const note = panel.locator('.txn-more-note');
  assert.match(await note.innerText(), /Todas as transações do mês estão na tela/);
  assert.equal(await note.evaluate(e => e === document.activeElement), true, 'foco vai para o aviso de fim');
  assert.equal(await note.getAttribute('aria-live'), 'polite');

  assert.equal(await row.locator('.acct-toggle').getAttribute('aria-expanded'), 'true', 'painel continua aberto');
  assert.deepEqual(await page.evaluate(() => /** @type {any} */ (window).__requests), [], 'nenhum pedido de rede');
  await assertNoOverflow(page);
  assert.deepEqual(errors, []);
});

/** Servidor de extrato fictício (cursor + revisão), igual no Node e na página: linhas `{id, date}`
 * na ordem do extrato (data e id decrescentes); a revisão é a lista ordenada de id|data. */
const SERVIDOR_EXTRATO = `
  const ordenar = rows => rows.slice().sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.id < b.id ? 1 : -1));
  const revisao = rows => ordenar(rows).map(r => r.id + '|' + r.date).join(',');
  const cursorDe = r => r.date + '|' + r.id;
  const linha = (r, month) => ({ id: r.id, date: r.date, amount: -1000, description: 'Movimentação ' + r.id,
    categoryName: 'Outros', transferAccount: null });
  const pagina = (rows, cursor, limit) => {
    const all = ordenar(rows);
    const depois = cursor ? all.filter(r => (r.date + '|' + r.id) < cursor) : all;
    const page = depois.slice(0, limit);
    return { page, nextCursor: depois.length > limit ? cursorDe(page[page.length - 1]) : undefined };
  };`;
const { revisao, linha, pagina } = new Function(`${SERVIDOR_EXTRATO}; return { revisao, linha, pagina };`)();

/** Linhas `pg-NN` do mês, uma data por linha (a ordem do extrato é pg-NN decrescente). */
function linhasMes(total, month = '2026-05') {
  return Array.from({ length: total }, (_, i) => ({ id: `pg-${String(i + 1).padStart(3, '0')}`, date: `${month}-${String(1 + (i % 28)).padStart(2, '0')}` }));
}

/** Payload como o servidor manda: só a primeira página, com contagem, `revision` e `nextCursor`. */
function payloadPrimeiraPagina(total = 45, month = '2026-05', rows = linhasMes(total, month)) {
  const payload = payloadMesInteiro(0, month);
  const { page, nextCursor } = pagina(rows, undefined, 20);
  Object.assign(payload.accounts.onBudget[0], {
    transactionCount: rows.length, transactions: page.map(r => linha(r)), revision: revisao(rows),
    ...(nextCursor ? { nextCursor } : {}),
  });
  return payload;
}

/** Dublê do servidor na página: `window.__rows` é o extrato vivo; `window.__pedidos` guarda as URLs e
 * `window.__segura` prende as respostas até `window.__liberar()`. */
const DUBLE_EXTRATO = `${SERVIDOR_EXTRATO}
  window.__pedidos = []; window.__segura = false;
  window.__trava = new Promise(r => { window.__liberar = r; });
  window.fetch = async url => {
    window.__pedidos.push(String(url));
    if (window.__segura) await window.__trava;
    const u = new URL(String(url), 'http://actual.test');
    const { page, nextCursor } = pagina(window.__rows, u.searchParams.get('cursor') || '', Number(u.searchParams.get('limit')));
    return { status: 200, json: async () => ({ ok: true, revision: revisao(window.__rows),
      ...(nextCursor ? { nextCursor } : {}), transactions: page.map(r => linha(r)) }) };
  };`;

/** Recarregar o extrato inicial pelo fluxo normal serve o payload do estado vivo da página. */
const SERVE_PAYLOAD_VIVO = `window.__cargas = 0;
  window.cachedFetch = async (u, o) => { window.__cargas++; if (o && o.onUpdate) window.__cachedFetchOpts = o;
    return { data: window.__payloadVivo() }; };`;

async function abrirComServidor(page, rows) {
  await renderContas(page, payloadPrimeiraPagina(rows.length, '2026-05', rows), { realCss: false });
  await page.evaluate(`window.__rows = ${JSON.stringify(rows)}; ${DUBLE_EXTRATO}`);
  return abrirExtrato(page);
}
/** Instala `__payloadVivo` (payload do estado atual de `__rows`) e o `cachedFetch` que o serve. */
async function servirPayloadVivo(page) {
  await page.evaluate(`${SERVIDOR_EXTRATO}
    window.__payloadVivo = () => { const base = JSON.parse(JSON.stringify(window.__contasPayload));
      const a = base.accounts.onBudget[0]; const { page, nextCursor } = pagina(window.__rows, undefined, 20);
      a.transactions = page.map(r => linha(r)); a.transactionCount = window.__rows.length; a.revision = revisao(window.__rows);
      if (nextCursor) a.nextCursor = nextCursor; else delete a.nextCursor; return base; };
    ${SERVE_PAYLOAD_VIVO}`);
}
/** Clica em "Carregar mais" até o botão sumir; devolve os textos das linhas. */
async function ateofim(page, panel) {
  for (let i = 0; i < 10 && await panel.locator('.txn-more-btn').count(); i++) {
    const antes = await panel.locator('.txn-row').count();
    await panel.locator('.txn-more-btn').click();
    await page.waitForFunction(([sel, n]) => document.querySelectorAll(sel).length > n, ['.txn-list .txn-row', antes]).catch(() => {});
  }
  return panel.locator('.txn-row').evaluateAll(els => els.map(e => e.textContent));
}

test('CONTAS: "Carregar mais" pede a próxima página pelo cursor e a acrescenta na ordem (390px)', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const { panel } = await abrirComServidor(page, linhasMes(45));
  assert.equal(await panel.locator('.txn-row').count(), 20);
  assert.match(await panel.innerText(), /20 de 45 lançamentos no mês/);
  await panel.locator('.txn-more-btn').click();
  await panel.locator('.txn-row').nth(39).waitFor();
  assert.match(await panel.innerText(), /40 de 45 lançamentos no mês/);
  await panel.locator('.txn-more-btn').click();
  await panel.locator('.txn-row').nth(44).waitFor();
  assert.equal(await panel.locator('.txn-more-btn').count(), 0);
  const pedidos = await page.evaluate(() => /** @type {any} */ (window).__pedidos);
  assert.equal(pedidos.length, 2);
  assert.match(pedidos[0], /account=investment/);
  assert.match(pedidos[0], /cursor=/);
  assert.doesNotMatch(pedidos[0], /offset=/);
  assert.notEqual(new URL(pedidos[0], 'http://x').searchParams.get('cursor'), new URL(pedidos[1], 'http://x').searchParams.get('cursor'));
  assert.deepEqual(errors, []);
});

for (const total of [45, 60]) {
  test(`CONTAS: extrato de ${total} lançamentos chega ao fim sem linha repetida e sem pedido extra`, async t => {
    const browser = await launchShared(chromium, chromiumLaunchOptions());
    t.after(() => browser.close());
    const page = await browser.newPage();
    const { panel } = await abrirComServidor(page, linhasMes(total));
    const textos = await ateofim(page, panel);
    assert.equal(textos.length, total);
    assert.equal(new Set(textos).size, total, 'sem linha repetida');
    assert.equal((await page.evaluate(() => /** @type {any} */ (window).__pedidos)).length, Math.ceil(total / 20) - 1, 'nenhum pedido a mais');
    assert.equal(await panel.locator('.txn-more-btn').count(), 0);
  });
}

test('CONTAS: data corrigida dentro do mês entre as páginas descarta as extras e recarrega, sem repetir nem omitir', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const rows = linhasMes(45);
  const { panel } = await abrirComServidor(page, rows);
  await servirPayloadVivo(page);
  // O 45º lançamento (o mais antigo) ganha a data mais nova do mês: mesma contagem, ordem diferente.
  await page.evaluate(() => { const r = /** @type {any} */ (window).__rows; r.find(x => x.id === 'pg-045').date = '2026-05-31'; });
  await panel.locator('.txn-more-btn').click();
  await page.waitForFunction(() => /** @type {any} */ (window).__cargas === 1);
  await page.waitForFunction(() => /pg-045/.test(document.querySelector('.txn-list .txn-row')?.textContent || ''));
  assert.equal(await panel.locator('.txn-row').count(), 20, 'a página incompatível não foi mesclada');
  const textos = await ateofim(page, panel);
  assert.equal(textos.length, 45);
  assert.equal(new Set(textos).size, 45, 'sem repetir nem omitir');
});

for (const [nome, mexe] of [
  ['inclusão', "r.push({ id: 'pg-099', date: '2026-05-30' })"],
  ['exclusão', "r.splice(r.findIndex(x => x.id === 'pg-001'), 1)"],
]) {
  test(`CONTAS: ${nome} de lançamento entre as páginas recarrega o extrato inicial`, async t => {
    const browser = await launchShared(chromium, chromiumLaunchOptions());
    t.after(() => browser.close());
    const page = await browser.newPage();
    const { panel } = await abrirComServidor(page, linhasMes(45));
    await servirPayloadVivo(page);
    await page.evaluate(`{ const r = window.__rows; ${mexe}; }`);
    await panel.locator('.txn-more-btn').click();
    await page.waitForFunction(() => /** @type {any} */ (window).__cargas === 1);
    const esperado = nome === 'inclusão' ? 46 : 44;
    await page.waitForFunction(n => new RegExp(`20 de ${n} lançamentos`).test(document.body.innerText), esperado);
    assert.equal(await panel.locator('.txn-row').count(), 20);
    const textos = await ateofim(page, panel);
    assert.equal(textos.length, esperado);
    assert.equal(new Set(textos).size, esperado);
  });
}

test('CONTAS: dois pedidos simultâneos da mesma página viram um só', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const { panel } = await abrirComServidor(page, linhasMes(60));
  await servirPayloadVivo(page);
  await panel.locator('.txn-more-btn').click();
  await panel.locator('.txn-row').nth(39).waitFor();
  // A revalidação limpa as páginas extras; a rebusca fica presa e o botão novo continua habilitado.
  await page.evaluate(async () => {
    const w = /** @type {any} */ (window);
    w.__pedidos = []; w.__segura = true;
    await w.__cachedFetchOpts.onUpdate(w.__payloadVivo());
  });
  await panel.locator('.txn-more-btn').click();
  await page.evaluate(() => /** @type {any} */ (window).__liberar());
  await page.waitForFunction(() => document.querySelectorAll('.txn-list .txn-row').length >= 40);
  await page.waitForTimeout(100);
  const pedidos = await page.evaluate(() => /** @type {any} */ (window).__pedidos);
  const cursores = pedidos.map(u => new URL(u, 'http://x').searchParams.get('cursor'));
  assert.equal(new Set(cursores).size, cursores.length, 'cada cursor é pedido uma só vez');
  assert.equal(pedidos.length, 1, 'rebusca e clique dividem o mesmo pedido');
  const textos = await ateofim(page, panel);
  assert.equal(new Set(textos).size, 60, 'sem linha repetida');
});

test('CONTAS: transferência sem contraparte não ganha cor de saída (flowKind)', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const payload = payloadPrimeiraPagina(3);
  const [primeira, segunda] = payload.accounts.onBudget[0].transactions;
  primeira.flowKind = 'transferencia';
  segunda.flowKind = 'despesa';
  await renderContas(page, payload);
  const { panel } = await abrirExtrato(page);
  assert.equal(await panel.locator('.txn-row').nth(0).locator('.txn-val').evaluate(e => e.classList.contains('val-out')), false);
  assert.equal(await panel.locator('.txn-row').nth(1).locator('.txn-val').evaluate(e => e.classList.contains('val-out')), true);
});

test('CONTAS: mês com até 20 linhas não desenha "Carregar mais"', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderContas(page, payloadMesInteiro(20));
  const { panel } = await abrirExtrato(page);
  assert.equal(await panel.locator('.txn-row').count(), 20);
  assert.equal(await panel.locator('.txn-more-btn').count(), 0);
});

test('CONTAS: revalidação substitui o conjunto, mantém o revelado e limita ao novo total', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderContas(page, payloadMesInteiro(45));
  const { panel } = await abrirExtrato(page);
  await panel.locator('.txn-more-btn').click();
  assert.equal(await panel.locator('.txn-row').count(), 40);

  // Mesmo mês, conjunto novo com 3 linhas a mais (e a primeira trocada).
  const fresh = payloadMesInteiro(48);
  fresh.accounts.onBudget[0].transactions[0].description = 'Linha nova no topo';
  await page.evaluate(async json => {
    const w = /** @type {any} */ (window);
    await w.__cachedFetchOpts.onUpdate(json);
  }, fresh);
  // O re-render preserva o grupo e o painel abertos.
  const aberto = panel;
  assert.equal(await aberto.locator('.txn-row').count(), 40, 'mantém as 40 reveladas');
  assert.match(await aberto.innerText(), /Linha nova no topo/);
  assert.match(await aberto.innerText(), /40 de 48 lançamentos no mês/);

  // Encolhe para 30: o revelado nunca passa do novo total e o botão some.
  await page.evaluate(async json => {
    await /** @type {any} */ (window).__cachedFetchOpts.onUpdate(json);
  }, payloadMesInteiro(30));
  const depois = panel;
  assert.equal(await depois.locator('.txn-row').count(), 30);
  assert.equal(await depois.locator('.txn-more-btn').count(), 0);
});

test('CONTAS: troca de mês com pedido pendente não contamina o mês novo', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const { panel } = await abrirComServidor(page, linhasMes(45));
  await page.evaluate(() => { /** @type {any} */ (window).__segura = true; });
  await panel.locator('.txn-more-btn').click(); // maio: a página 2 fica presa
  const abrilRows = linhasMes(45, '2026-04');
  await page.evaluate(async ([abril, rows]) => {
    const w = /** @type {any} */ (window);
    w.__contasPayload = abril; w.__rows = rows;
    await w.__onMonth('2026-04');
    w.__liberar(); // a resposta de maio chega depois da troca
  }, [payloadPrimeiraPagina(45, '2026-04', abrilRows), abrilRows]);
  await page.evaluate(() => { /** @type {any} */ (window).__segura = false; });
  const { panel: abril } = await abrirExtrato(page);
  await page.waitForTimeout(50);
  assert.equal(await abril.locator('.txn-row').count(), 20, 'abril recomeça em uma página');
  const textos = await ateofim(page, abril);
  assert.equal(textos.length, 45);
  assert.equal(new Set(textos).size, 45);
});

test('CONTAS: trocar de mês recomeça em 20 linhas', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderContas(page, payloadMesInteiro(45));
  const { panel } = await abrirExtrato(page);
  await panel.locator('.txn-more-btn').click();
  assert.equal(await panel.locator('.txn-row').count(), 40);

  await page.evaluate(async abril => {
    const w = /** @type {any} */ (window);
    w.__contasPayload = abril;
    await w.__onMonth('2026-04');
  }, payloadMesInteiro(30, '2026-04'));
  const { panel: abril } = await abrirExtrato(page);
  assert.equal(await abril.locator('.txn-row').count(), 20);
  assert.match(await abril.innerText(), /20 de 30 lançamentos no mês/);
});

test('CONTAS: "Carregar mais" e o aviso cabem a 320px', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true });
  await renderContas(page, payloadMesInteiro(25), { realCss: true, mobile: true });
  const { panel } = await abrirExtrato(page, true);
  const btn = panel.locator('.txn-more-btn');
  const box = await btn.boundingBox();
  assert.ok(box && box.x + box.width <= 320, 'o botão não passa da borda');
  assert.ok(box && box.height >= 24, 'alvo de toque mínimo');
  await btn.tap();
  const notaBox = await panel.locator('.txn-more-note').boundingBox();
  assert.ok(notaBox && notaBox.x + notaBox.width <= 320, 'o aviso de fim quebra em vez de vazar');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
});

// ─── Atualizar a dívida pelo extrato em PDF ──────────────────────────────────

const PREVIEW_PLAN = {
  contract: { institution: 'Credora Exemplo', number: 'CONTRATO-TESTE-CREDORA', statementDate: '2026-09-16' },
  installments: { total: 2, paid: 1 },
  action: 'post', date: '2026-08-25', target: -180350000, ledger: -180000000, amount: -350000,
  notes: 'Saldo do extrato de 16/09/2026 (prestação de 08/2026)',
};
const READ_STATEMENT = { contrato: { numero: 'CONTRATO-TESTE-CREDORA' }, prestacoes: [] };

/** Troca o fetch da página por um que registra as chamadas e responde por rota.
 * @param {import('playwright').Page} page @param {Record<string, {status: number, body: any}>} responses */
async function stubStatementApi(page, responses) {
  await page.evaluate(map => {
    const w = /** @type {any} */ (window);
    w.__calls = [];
    w.fetch = async (url, init) => {
      const key = String(url).split('?')[0];
      w.__calls.push({ url: String(url), type: init.headers['Content-Type'], size: init.body && (init.body.size ?? init.body.length) });
      if (key.endsWith('/aplicar') || key.endsWith('/recalcular')) w.__calls.at(-1).json = JSON.parse(init.body);
      const found = map[key];
      return { status: found.status, json: async () => found.body };
    };
  }, responses);
}

const PDF_FILE = { name: 'extrato.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\nsintético\n%%EOF') };

test('CONTAS extrato: a ação aparece só no cartão de conta emprestimo', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const payload = unlinkedDebtsPayload();
  payload.debts.cards = [debtCardFixture({ statementUpload: true }), debtCardFixture({ accountId: 'outra', name: 'Sem ação', statementUpload: false })];
  await renderContas(page, payload, { realCss: true });
  const buttons = page.getByRole('button', { name: 'Atualizar pelo extrato' });
  assert.equal(await buttons.count(), 1);
  assert.equal(await page.locator('[data-debt-account="credora"] [data-statement-upload]').count(), 1);
  assert.equal(await page.locator('[data-debt-account="outra"] [data-statement-upload]').count(), 0);
  assert.equal(await page.locator('.acct-debt:not([data-debt-account]) [data-statement-upload]').count(), 0, 'contrato da Pluggy sem conta não tem a ação');
});

test('CONTAS extrato: escolher PDF → pré-visualização → confirmar grava o JSON pré-visualizado', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const payload = unlinkedDebtsPayload();
  payload.debts.cards = [debtCardFixture({ statementUpload: true })];
  await renderContas(page, payload, { realCss: true });
  await stubStatementApi(page, {
    '/api/divida-extrato/previsualizar': { status: 200, body: { ok: true, statement: READ_STATEMENT, plan: PREVIEW_PLAN, canApply: true } },
    '/api/divida-extrato/aplicar': { status: 200, body: { ok: true, plan: PREVIEW_PLAN, ledgerAfter: -180350000 } },
  });
  await page.getByRole('button', { name: 'Atualizar pelo extrato' }).click();
  const dialog = page.getByRole('dialog', { name: 'Atualizar pelo extrato' });
  assert.equal(await dialog.isVisible(), true);
  assert.equal(await dialog.getByRole('button', { name: 'Confirmar e gravar' }).count(), 0, 'sem pré-visualização não há o que confirmar');

  await dialog.getByLabel('Extrato em PDF').setInputFiles(PDF_FILE);
  await dialog.getByRole('button', { name: 'Ler extrato' }).click();
  await dialog.getByText('Credora Exemplo · CONTRATO-TESTE-CREDORA').waitFor();
  const text = await dialog.innerText();
  assert.match(text, /1 pagas de 2 prestações no registro/);
  assert.match(text, /Saldo do extrato em 25\/08/);
  assert.match(text, /1\.803\.500,00/);
  assert.match(text, /Lançamento/);

  // Acessibilidade do diálogo aberto com a pré-visualização.
  const { AxeBuilder } = require('@axe-core/playwright');
  const { violations } = await new AxeBuilder({ page }).include('dialog').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  assert.deepEqual(violations.map(v => v.id), []);

  await dialog.getByRole('button', { name: 'Confirmar e gravar' }).click();
  await dialog.waitFor({ state: 'detached' });
  const calls = await page.evaluate(() => /** @type {any} */ (window).__calls);
  assert.equal(calls[0].url, '/api/divida-extrato/previsualizar?conta=credora');
  assert.equal(calls[0].type, 'application/pdf');
  assert.deepEqual(calls[1].json, { conta: 'credora', statement: READ_STATEMENT }, 'aplicar leva o JSON pré-visualizado, não o PDF');
});

test('CONTAS extrato: validação recusada mostra o erro e o JSON lido, sem botão de confirmar', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const payload = unlinkedDebtsPayload();
  payload.debts.cards = [debtCardFixture({ statementUpload: true })];
  await renderContas(page, payload, { realCss: true });
  await stubStatementApi(page, {
    '/api/divida-extrato/previsualizar': { status: 422, body: {
      ok: false, code: 'invalid', error: 'o extrato lido não passou na validação; nada foi gravado',
      errors: ['prestação 2026-09-25: saldo após não fecha (esperado 1, extrato 2)'], statement: READ_STATEMENT } },
  });
  await page.getByRole('button', { name: 'Atualizar pelo extrato' }).click();
  const dialog = page.getByRole('dialog', { name: 'Atualizar pelo extrato' });
  await dialog.getByLabel('Extrato em PDF').setInputFiles(PDF_FILE);
  await dialog.getByRole('button', { name: 'Ler extrato' }).click();
  await dialog.getByRole('heading', { name: 'Nada foi gravado' }).waitFor();
  const text = await dialog.innerText();
  assert.match(text, /o extrato lido não passou na validação/);
  assert.match(text, /saldo após não fecha/);
  assert.match(await dialog.locator('.stmt-json').textContent() || '', /CONTRATO-TESTE-CREDORA/, 'o JSON lido fica à mão para conferência');
  assert.equal(await dialog.getByRole('button', { name: 'Confirmar e gravar' }).count(), 0);
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
});

test('CONTAS extrato: no modo privacidade o erro oculta o JSON lido e mascara os valores das linhas', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const payload = unlinkedDebtsPayload();
  payload.debts.cards = [debtCardFixture({ statementUpload: true })];
  await renderContas(page, payload, { realCss: true });
  await page.addScriptTag({ path: path.join(ROOT, 'web', 'privacy.js') });
  await page.evaluate(() => /** @type {any} */ (window).Privacy.setEnabled(true));
  await stubStatementApi(page, {
    '/api/divida-extrato/previsualizar': { status: 422, body: {
      ok: false, code: 'invalid', error: 'o extrato lido não passou na validação; nada foi gravado',
      errors: ['prestação 2026-09-25: saldo após não fecha (esperado 18035000, extrato 18035100)'],
      statement: { ...READ_STATEMENT, saldo: 18035100 } } },
  });
  await page.getByRole('button', { name: 'Atualizar pelo extrato' }).click();
  const dialog = page.getByRole('dialog', { name: 'Atualizar pelo extrato' });
  await dialog.getByLabel('Extrato em PDF').setInputFiles(PDF_FILE);
  await dialog.getByRole('button', { name: 'Ler extrato' }).click();
  await dialog.getByRole('heading', { name: 'Nada foi gravado' }).waitFor();
  const text = await dialog.innerText();
  assert.doesNotMatch(text, /18035000|18035100|18035/, 'centavos das linhas ficam mascarados');
  assert.match(text, /saldo após não fecha/);
  assert.equal(await dialog.locator('.stmt-json').isVisible(), false, 'JSON bruto oculto em privacidade');
  await page.evaluate(() => /** @type {any} */ (window).Privacy.setEnabled(false));
  assert.equal(await dialog.locator('.stmt-json').count(), 1);
});

test('CONTAS extrato: trocar o PDF invalida a prévia e descarta leitura atrasada', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const payload = unlinkedDebtsPayload();
  payload.debts.cards = [debtCardFixture({ statementUpload: true })];
  await renderContas(page, payload, { realCss: true });
  await stubStatementApi(page, {
    '/api/divida-extrato/previsualizar': { status: 200, body: { ok: true, statement: READ_STATEMENT, plan: PREVIEW_PLAN, canApply: true } },
    '/api/divida-extrato/aplicar': { status: 200, body: { ok: true, plan: PREVIEW_PLAN, ledgerAfter: -180350000 } },
  });
  await page.getByRole('button', { name: 'Atualizar pelo extrato' }).click();
  const dialog = page.getByRole('dialog', { name: 'Atualizar pelo extrato' });
  const confirm = dialog.getByRole('button', { name: 'Confirmar e gravar' });
  await dialog.getByLabel('Extrato em PDF').setInputFiles(PDF_FILE);
  await dialog.getByRole('button', { name: 'Ler extrato' }).click();
  await confirm.waitFor();

  // Trocar o arquivo: a prévia de A não vale para B.
  await dialog.getByLabel('Extrato em PDF').setInputFiles({ ...PDF_FILE, name: 'outro.pdf' });
  assert.equal(await confirm.isVisible(), false, 'confirmar some');
  assert.equal(await dialog.locator('.stmt-out').innerText(), '', 'prévia limpa');

  // Resposta de leitura em voo quando o arquivo muda é descartada.
  await page.evaluate(() => {
    const w = /** @type {any} */ (window);
    const previous = w.fetch;
    w.__release = null;
    w.fetch = (url, init) => String(url).includes('previsualizar')
      ? new Promise(resolve => { w.__release = () => resolve(previous(url, init)); })
      : previous(url, init);
  });
  await dialog.getByRole('button', { name: 'Ler extrato' }).click();
  await page.waitForFunction(() => /** @type {any} */ (window).__release);
  await dialog.getByLabel('Extrato em PDF').setInputFiles(PDF_FILE);
  await page.evaluate(() => /** @type {any} */ (window).__release());
  await page.waitForTimeout(100);
  assert.equal(await confirm.isVisible(), false, 'leitura atrasada não revive o confirmar');
  assert.equal(await dialog.locator('.stmt-out').innerText(), '');
  assert.equal(await dialog.getByRole('button', { name: 'Ler extrato' }).isEnabled(), true);
});

// ─── Atualizar o FGTS pelo extrato em PDF ───────────────────────────────────

test('CONTAS FGTS: o cartão mostra saldo e data do extrato, e a ação só existe no mês corrente', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderContas(page, fgtsPayload(), { realCss: true });
  const card = page.locator('[data-fgts-account="fg"]');
  assert.equal(await card.count(), 1);
  assert.match(await card.innerText(), /FGTS Caixa/);
  assert.match(await card.innerText(), /R\$\s*3\.234,77/);
  assert.match(await card.innerText(), /Último ajuste/);
  assert.match(await card.innerText(), /20\/10/);
  assert.doesNotMatch(await card.innerText(), /Atualizado pelo extrato/);
  assert.match(await card.locator('[data-tooltip]').first().getAttribute('data-tooltip') || '',
    /Data do último ajuste de saldo feito pelo extrato do FGTS/);
  assert.equal(await card.locator('[data-fgts-upload]').count(), 1);

  const historical = fgtsPayload();
  historical.isCurrentMonth = false;
  await renderContas(page, historical, { realCss: true });
  assert.equal(await page.locator('[data-fgts-account="fg"] [data-fgts-upload]').count(), 0);
});

test('CONTAS FGTS: confirmar envia o identificador da prévia de PDF com pendência e transferência', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderContas(page, fgtsPayload(), { realCss: true });
  await stubStatementApi(page, {
    '/api/fgts-extrato/previsualizar': { status: 200, body: { ok: true, statement: FGTS_STATEMENT, plan: FGTS_PLAN, canApply: true, previewId: 'previa-a' } },
    '/api/fgts-extrato/aplicar': { status: 200, body: { ok: true, plan: FGTS_PLAN, ledgerAfter: 323477 } },
  });
  await page.locator('[data-fgts-upload]').click();
  const dialog = page.getByRole('dialog', { name: 'Atualizar o FGTS pelo extrato' });
  assert.equal(await dialog.isVisible(), true);
  assert.equal(await dialog.getByRole('button', { name: 'Confirmar e gravar' }).count(), 0);

  await dialog.getByLabel('Extrato do FGTS em PDF').setInputFiles(PDF_FILE);
  await dialog.getByRole('button', { name: 'Ler extrato' }).click();
  await dialog.getByText('FGTS Caixa').waitFor();
  const text = await dialog.innerText();
  assert.match(text, /Saldo do extrato/);
  assert.match(text, /2\.266,88/);
  assert.match(text, /Créditos pendentes na Caixa/);
  assert.match(text, /Ago\/26/);
  assert.match(text, /Transferir o saque de 08\/09 para Dívida Imóvel/);
  assert.equal(await dialog.locator('[data-fgts-transfer]').isChecked(), true, 'transferência nasce marcada');

  await dialog.getByRole('button', { name: 'Confirmar e gravar' }).click();
  await dialog.waitFor({ state: 'detached' });
  const calls = await page.evaluate(() => /** @type {any} */ (window).__calls);
  assert.equal(calls[0].url, '/api/fgts-extrato/previsualizar?conta=fg');
  assert.equal(calls[0].type, 'application/pdf');
  assert.deepEqual(calls[1].json, { conta: 'fg', previewId: 'previa-a' });
});

test('CONTAS FGTS: desmarcar a transferência e editar o saldo exigem recálculo; valor inválido avisa', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderContas(page, fgtsPayload(), { realCss: true });
  await stubStatementApi(page, {
    '/api/fgts-extrato/previsualizar': { status: 200, body: { ok: true, statement: FGTS_STATEMENT, plan: FGTS_PLAN, canApply: true, previewId: 'previa-a' } },
    '/api/fgts-extrato/recalcular': { status: 200, body: { ok: true, statement: FGTS_STATEMENT,
      plan: { ...FGTS_PLAN, appBalance: 0, appDifference: -323477, projectedBalance: 0 }, canApply: true, previewId: 'recalculada' } },
    '/api/fgts-extrato/aplicar': { status: 200, body: { ok: true, plan: FGTS_PLAN, ledgerAfter: 0 } },
  });
  await page.locator('[data-fgts-upload]').click();
  const dialog = page.getByRole('dialog', { name: 'Atualizar o FGTS pelo extrato' });
  await dialog.getByLabel('Extrato do FGTS em PDF').setInputFiles(PDF_FILE);
  await dialog.getByRole('button', { name: 'Ler extrato' }).click();
  await dialog.getByText('Saldo do extrato').waitFor();
  await dialog.locator('[data-fgts-transfer]').uncheck();
  await dialog.getByLabel('Saldo atual do app FGTS (opcional)').fill('abc');
  await dialog.getByRole('button', { name: 'Recalcular prévia' }).click();
  assert.match(await dialog.innerText(), /Valor inválido/);
  await dialog.getByLabel('Saldo atual do app FGTS (opcional)').fill('0,00');
  assert.equal(await dialog.getByRole('button', { name: 'Confirmar e gravar' }).count(), 0);
  await dialog.getByRole('button', { name: 'Recalcular prévia' }).click();
  await dialog.getByRole('button', { name: 'Confirmar e gravar' }).click();
  await dialog.waitFor({ state: 'detached' });
  const calls = await page.evaluate(() => /** @type {any} */ (window).__calls);
  const applied = calls.find(c => c.url === '/api/fgts-extrato/aplicar');
  assert.deepEqual(applied.json, { conta: 'fg', previewId: 'recalculada' });
  const recalculated = calls.find(c => c.url === '/api/fgts-extrato/recalcular');
  assert.deepEqual(recalculated.json, {
    conta: 'fg', statement: FGTS_STATEMENT, abertura: '2026-01-01', saldoApp: 0,
    transfers: { '2026-09-08:saque:-1000000:1': false },
  });
});

test('CONTAS FGTS: erro do validador mostra o JSON lido e nenhum confirmar', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderContas(page, fgtsPayload(), { realCss: true });
  await stubStatementApi(page, {
    '/api/fgts-extrato/previsualizar': { status: 422, body: { ok: false, code: 'invalid',
      error: 'o extrato do FGTS não passou na validação aritmética; nada foi gravado',
      errors: ['linha 2: TOTAL anterior + VALOR não fecha (1 + 2 ≠ 4)'], statement: FGTS_STATEMENT } },
  });
  await page.locator('[data-fgts-upload]').click();
  const dialog = page.getByRole('dialog', { name: 'Atualizar o FGTS pelo extrato' });
  await dialog.getByLabel('Extrato do FGTS em PDF').setInputFiles(PDF_FILE);
  await dialog.getByRole('button', { name: 'Ler extrato' }).click();
  await dialog.getByRole('heading', { name: 'Nada foi gravado' }).waitFor();
  assert.match(await dialog.innerText(), /não passou na validação/);
  assert.match(await dialog.locator('.stmt-json').textContent() || '', /extratoEm/);
  assert.equal(await dialog.getByRole('button', { name: 'Confirmar e gravar' }).count(), 0);
});

test('CONTAS FGTS: trocar o PDF descarta recálculo atrasado e o confirmar envia o extrato novo', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderContas(page, fgtsPayload(), { realCss: true });
  const STATEMENT_B = { ...FGTS_STATEMENT, extratoEm: '2026-10-31' };
  const PLAN_B = { ...FGTS_PLAN, emission: '2026-10-31', statementBalance: 999999 };
  await stubStatementApi(page, {
    '/api/fgts-extrato/previsualizar': { status: 200, body: { ok: true, statement: FGTS_STATEMENT, plan: FGTS_PLAN, canApply: true, previewId: 'previa-a' } },
    '/api/fgts-extrato/recalcular': { status: 200, body: { ok: true, statement: FGTS_STATEMENT, plan: FGTS_PLAN, canApply: true, previewId: 'previa-a' } },
    '/api/fgts-extrato/aplicar': { status: 200, body: { ok: true, plan: FGTS_PLAN, ledgerAfter: 0 } },
  });
  await page.locator('[data-fgts-upload]').click();
  const dialog = page.getByRole('dialog', { name: 'Atualizar o FGTS pelo extrato' });
  const confirm = dialog.getByRole('button', { name: 'Confirmar e gravar' });
  const readBtn = dialog.getByRole('button', { name: 'Ler extrato' });
  const out = dialog.locator('.stmt-out');
  const fileInput = dialog.getByLabel('Extrato do FGTS em PDF');
  await fileInput.setInputFiles(PDF_FILE);
  await readBtn.click();
  await confirm.waitFor();
  assert.match(await out.innerText(), /2\.266,88/);

  // O recálculo da prévia A fica em voo; o PDF B é lido antes da resposta.
  await page.evaluate(([statementB, planB]) => {
    const w = /** @type {any} */ (window);
    const previous = w.fetch;
    w.__release = {};
    w.fetch = (url, init) => {
      const key = String(url).split('?')[0];
      if (key.endsWith('/recalcular')) {
        return new Promise(resolve => { w.__release.recalc = () => resolve(previous(url, init)); });
      }
      if (key.endsWith('/previsualizar')) {
        const body = { ok: true, statement: statementB, plan: planB, canApply: true, previewId: 'previa-b' };
        return new Promise(resolve => { w.__release.read = () => resolve({ status: 200, json: async () => body }); });
      }
      return previous(url, init);
    };
  }, [STATEMENT_B, PLAN_B]);

  await dialog.getByRole('button', { name: 'Recalcular prévia' }).click();
  await page.waitForFunction(() => /** @type {any} */ (window).__release.recalc);
  await fileInput.setInputFiles({ ...PDF_FILE, name: 'outro.pdf' });
  assert.equal(await confirm.isVisible(), false, 'trocar o PDF esconde o confirmar');
  await readBtn.click();
  await page.waitForFunction(() => /** @type {any} */ (window).__release.read);
  assert.equal(await readBtn.isEnabled(), false, 'leitura em voo mantém o diálogo ocupado');

  // A resposta do recálculo A chega depois: não pinta a prévia nem libera o diálogo.
  await page.evaluate(() => /** @type {any} */ (window).__release.recalc());
  await page.waitForTimeout(100);
  assert.doesNotMatch(await out.innerText(), /2\.266,88/, 'recálculo atrasado não pinta a prévia');
  assert.equal(await readBtn.isEnabled(), false, 'finally do recálculo atrasado não libera o diálogo');
  assert.equal(await confirm.isVisible(), false);

  await page.evaluate(() => /** @type {any} */ (window).__release.read());
  await confirm.waitFor();
  assert.match(await out.innerText(), /9\.999,99/, 'prévia B substitui a A');
  await confirm.click();
  await dialog.waitFor({ state: 'detached' });
  const applied = await page.evaluate(() => /** @type {any} */ (window).__calls.find(
    (/** @type {any} */ c) => c.url === '/api/fgts-extrato/aplicar'));
  assert.deepEqual(applied.json, { conta: 'fg', previewId: 'previa-b' });
});

test('CONTAS: revalidação do mesmo mês preserva conta expandida e foco', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderContas(page, payloadMesInteiro(25));
  const { row, panel } = await abrirExtrato(page);
  const toggle = row.locator('.acct-toggle');
  await toggle.focus();
  assert.equal(await panel.isVisible(), true);

  const fresh = payloadMesInteiro(26);
  fresh.accounts.onBudget[0].transactions[0].description = 'Linha nova no topo';
  await page.evaluate(async json => {
    await /** @type {any} */ (window).__cachedFetchOpts.onUpdate(json);
  }, fresh);

  const rowAfter = page.locator('.acct-row[data-account-id="investment"]');
  assert.equal(await rowAfter.locator('.acct-toggle').getAttribute('aria-expanded'), 'true', 'extrato continua aberto');
  assert.equal(await page.locator('.cat-hdr').first().getAttribute('aria-expanded'), 'true', 'grupo continua aberto');
  assert.match(await page.locator('.acct-row[data-account-id="investment"] + .txn-list').innerText(), /Linha nova no topo/);
  assert.equal(await page.evaluate(() => document.activeElement?.closest('.acct-row')?.getAttribute('data-account-id')), 'investment');
  assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('acct-toggle')), true, 'foco no mesmo controle');
});

// ─── Holerite saiu de CONTAS ────────────────────────────────────────────────
test('CONTAS não renderiza mais a seção Holerite: o assunto vive em /holerite', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const payload = unlinkedDebtsPayload();
  // Payload antigo (ainda com `payslip`) não pode ressuscitar o cartão/seção.
  payload.payslip = { last: { month: '2026-09', savings: { previdencia: 50000, fgts: 72000, total: 122000 } } };
  await renderContas(page, payload, { realCss: true });
  assert.equal(await page.locator('[data-payslip-card]').count(), 0);
  assert.equal(await page.locator('#acct-payslip-body').count(), 0);
  assert.equal(await page.locator('#cnt-debts').innerText().then(text => /Holerite/.test(text)), false);
  const importButtons = page.getByRole('button', { name: 'Importar holerite' });
  assert.equal(await importButtons.count(), 0);
});

test('CONTAS: o aviso de saldo do holerite continua na dívida e leva para /holerite', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const payload = unlinkedDebtsPayload();
  payload.debts.cards = [debtCardFixture({ payslipBalance: { month: '2026-09', informed: 3000000, actual: 2900000, difference: 100000, date: '2026-09-30' } })];
  await renderContas(page, payload, { realCss: true });
  const card = page.locator('[data-debt-account="credora"]');
  const text = (await card.innerText()).replace(/\u00a0/g, ' ');
  assert.match(text, /Saldo no holerite de setembro.*R\$ 30\.000,00.*R\$ 29\.000,00.*30\/09.*\+R\$ 1\.000,00/s);
  const link = card.getByRole('link', { name: 'Ver holerite' });
  assert.equal(await link.count(), 1);
  assert.equal(await link.getAttribute('href'), '/holerite');
});

test('CONTAS: histórico da dívida usa o cabeçalho canônico e mantém o mês visível ao rolar', async t => {
  for (const viewport of [{ width: 320, height: 852 }, { width: 360, height: 800 }, { width: 390, height: 844 }]) {
    const browser = await launchShared(chromium, chromiumLaunchOptions());
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport, isMobile: true, hasTouch: true });
    const payload = debtsLayoutPayload();
    const card = payload.debts.cards[0];
    card.installments.unshift({ ...card.installments[0], dueDate: '2026-07-25', paidDate: '2026-07-25' });
    await renderContas(page, payload, { realCss: true, mobile: true });
    await page.locator('#cnt-debts .acct-sec-hd').tap();
    const details = page.locator('.acct-debt[data-debt-account="credora"] .acct-debt-inst > summary');
    await details.tap();
    const scroll = page.locator('.acct-debt[data-debt-account="credora"] .acct-history-scroll');
    await scroll.waitFor({ state: 'visible' });

    const estilo = await page.locator('.acct-debt[data-debt-account="credora"] .acct-history thead th').first().evaluate(el => {
      const s = getComputedStyle(el);
      return { textTransform: s.textTransform, letterSpacing: s.letterSpacing, fontWeight: s.fontWeight, color: s.color, borderBottomWidth: s.borderBottomWidth };
    });
    assert.equal(estilo.textTransform, 'uppercase', `${viewport.width}px: cabeçalho sem caixa alta canônica`);
    assert.equal(estilo.letterSpacing, '0.48px', `${viewport.width}px: tracking do cabeçalho fora do token`);
    assert.equal(estilo.borderBottomWidth, '1px', `${viewport.width}px: cabeçalho sem divisor`);
    assert.equal(estilo.color, await page.evaluate(() => {
      const probe = document.createElement('span');
      probe.style.color = 'var(--muted)';
      document.body.append(probe);
      const color = getComputedStyle(probe).color;
      probe.remove();
      return color;
    }), `${viewport.width}px: cabeçalho fora de --muted`);

    const antes = await scroll.evaluate(el => ({ client: el.clientWidth, full: el.scrollWidth }));
    assert.ok(antes.full > antes.client, `${viewport.width}px: fixture sem largura para provar o scroll`);
    await scroll.evaluate(el => { el.scrollLeft = el.scrollWidth; });
    const col = await page.evaluate(() => {
      const scroller = document.querySelector('.acct-debt[data-debt-account="credora"] .acct-history-scroll');
      const cell = scroller.querySelector('.acct-history tbody tr th');
      const month = scroller.querySelector('.acct-history thead th');
      return {
        scroller: scroller.getBoundingClientRect(),
        cell: cell.getBoundingClientRect(),
        month: month.getBoundingClientRect(),
        scrollLeft: scroller.scrollLeft,
        text: (cell.textContent || '').trim(),
      };
    });
    assert.ok(col.cell.width > 0, `${viewport.width}px: primeira coluna sumiu`);
    assert.ok(col.cell.right > col.scroller.left + 1,
      `${viewport.width}px: mês saiu da tela ao rolar (${col.text})`);
    assert.ok(col.month.right > col.scroller.left + 1,
      `${viewport.width}px: cabeçalho do mês saiu da tela ao rolar`);
  }
});


test('parcelas: abrir histórico preserva composição de cada mês e explica a base ausente', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const payload = availablePayload();
  const raw = debtCardFixture().installments[0];
  const latest = { ...raw, dueDate: '2026-09-25',
    breakdown: { ...raw.breakdown, balanceBefore: null, correction: null,
      correctionRate: null, interestRate: null, costRate: null } };
  payload.debts = { cards: [debtCardFixture({ installments: [latest, raw],
    effectiveAnnualCost: 0.12682503013196977,
    annualCostDetails: { count: 3, firstDate: '2026-06-25', lastDate: '2026-08-25',
      monthlyRate: 0.01, annualRate: 0.12682503013196977 } })], unlinked: [] };
  await renderContas(page, payload, { realCss: true });
  const card = page.locator('[data-debt-account="credora"]');
  await card.locator(':scope > .acct-debt-cost > summary').click();
  const recent = card.locator(':scope > .acct-debt-cost');
  const tips = locator => locator.locator('.acct-cost-rate strong')
    .evaluateAll(els => els.map(el => el.getAttribute('data-tooltip')).join('\n'));
  assert.match(await tips(recent), /saldo anterior/);
  assert.match(await recent.locator('.acct-cost-lines').innerText(), /16\.000,00/);
  const method = card.locator('.acct-debt-method');
  await method.locator('> summary').click();
  assert.match(await method.innerText(), /3 parcelas/);
  assert.match(await method.innerText(), /12,68%/);
  await card.locator('.acct-debt-inst > summary').click();
  const old = card.locator('.acct-debt-inst .acct-debt-cost').last();
  await old.locator('> summary').click();
  assert.match(await tips(old), /29\.500,00.*÷.*1\.800\.000,00/);
  assert.doesNotMatch(await old.innerText(), /÷/, 'a memória de cálculo sai da linha');
  assert.doesNotMatch(await old.locator('> summary').innerText(), /Última/);
  if (process.env.PARCELA_QA) await page.screenshot({ path: '/tmp/parcela-qa-anual.png', fullPage: true });
});


for (const width of [390, 1440]) {
  for (const count of [0, 1, 6, 12]) {
    test(`parcelas: composição com ${count} parcelas a ${width}px sem overflow`, async t => {
      const browser = await launchShared(chromium, chromiumLaunchOptions());
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width, height: 960 } });
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      const payload = availablePayload();
      const raw = debtCardFixture().installments[0];
      const installments = Array.from({ length: count }, (_, i) => ({ ...raw,
        dueDate: `2026-${String(12 - i).padStart(2, '0')}-01`,
        breakdown: count === 1 ? { ...raw.breakdown, balanceBefore: null,
          correction: null, interestRate: null, correctionRate: null, costRate: null } : raw.breakdown }));
      const annual = count >= 3 ? { count, firstDate: installments.at(-1).dueDate,
        lastDate: installments[0].dueDate, monthlyRate: 2950000 / 180000000,
        annualRate: (1 + 2950000 / 180000000) ** 12 - 1 } : null;
      payload.debts = { cards: count ? [debtCardFixture({ installments, annualCostDetails: annual,
        effectiveAnnualCost: annual?.annualRate ?? null })] : [], unlinked: [] };
      await renderContas(page, payload, { realCss: true, mobile: width < 600 });
      if (count) {
        if (width < 600) await page.locator('#cnt-debts .acct-sec-hd').click();
        const card = page.locator('[data-debt-account="credora"]');
        await card.locator(':scope > .acct-debt-cost > summary').click();
        if (count > 1) {
          await card.locator('.acct-debt-inst > summary').click();
          const previous = card.locator('.acct-debt-inst .acct-debt-cost').last();
          await previous.locator('> summary').click();
          assert.doesNotMatch(await previous.innerText(), /÷/);
        }
        if (process.env.PARCELA_QA) await page.screenshot({ path: `/tmp/parcela-qa-${width}-${count}.png`, fullPage: true });
        const formulas = await card.locator('.acct-cost-rate strong[data-tooltip*="÷"]').count();
        if (count > 1) assert.ok(formulas > 0, 'o percentual explica o cálculo no tooltip');
        assert.equal(await card.locator('.acct-cost-method').count(), 1, 'método uma vez por conta');
      } else {
        assert.equal(await page.locator('.acct-debt-cost').count(), 0);
      }
      await assertNoOverflow(page, { label: `${count} parcelas / ${width}px` });
      assert.deepEqual(errors, []);
    });
  }
}

/** Pares de células de métrica do mesmo card cujas caixas de texto se cruzam. */
async function overlappingDebtMetrics(page) {
  return page.locator('.acct-debt-metrics').evaluateAll(grids => grids.flatMap(grid => {
    const boxes = Array.from(grid.children).map(cell => {
      const range = document.createRange();
      range.selectNodeContents(cell);
      return { text: cell.textContent, rect: range.getBoundingClientRect() };
    });
    const hits = [];
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i].rect;
        const b = boxes[j].rect;
        const crossX = a.left < b.right - 0.5 && b.left < a.right - 0.5;
        const crossY = a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
        if (crossX && crossY) hits.push([boxes[i].text, boxes[j].text]);
      }
    }
    return hits;
  }));
}

for (const width of [390, 1440]) {
  test(`saldo devedor de 7 dígitos não invade a coluna vizinha do card de dívida em ${width}px`, async t => {
    const browser = await launchShared(chromium, chromiumLaunchOptions());
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    await renderContas(page, debtsLayoutPayload(), { realCss: true });
    if (width < 480) await page.locator('#cnt-debts .acct-sec-hd').click();
    const card = page.locator('.acct-debt[data-debt-account="credora"]');
    assert.match(await card.innerText(), /Saldo devedor\s*R\$ 1\.803\.500,00/);
    assert.deepEqual(await overlappingDebtMetrics(page), []);
    const clipped = await page.locator('.acct-debt-metrics > div').evaluateAll(cells => cells
      .filter(cell => cell.getBoundingClientRect().width && cell.scrollWidth > cell.clientWidth + 1)
      .map(cell => cell.textContent));
    assert.deepEqual(clipped, [], 'o valor cabe na própria célula');
  });
}

test('CONTAS: descrição longa do extrato não é cortada em duas linhas abaixo de 1024px', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const longName = 'Compra parcelada de equipamento para o escritório com garantia estendida e frete';
  for (const width of [390, 1440]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    const payload = auditContasPayload();
    payload.accounts.onBudget[0].transactions[0].description = longName;
    await renderContas(page, payload, { realCss: true });
    await page.locator('.viewtab[data-view="all"]').click();
    await page.locator('.cat-hdr').click();
    await page.getByRole('button', { name: 'Detalhar Visa', exact: true }).click();
    const text = page.locator('.txn-desc-text', { hasText: longName });
    await text.waitFor();
    const info = await text.evaluate(el => ({
      clamp: getComputedStyle(el).webkitLineClamp,
      truncated: el.scrollHeight > el.clientHeight + 1,
    }));
    assert.equal(info.clamp, 'none', `${width}px: extrato de Contas ganhou corte de linhas`);
    assert.equal(info.truncated, false, `${width}px: descrição do extrato ficou cortada`);
    if (process.env.CAPTURAS_DIR) {
      await page.screenshot({ path: path.join(process.env.CAPTURAS_DIR, `contas-extrato-${width}.png`) });
    }
    await page.close();
  }
});

/** Cenário: conta em reais + cartão em reais com fatura e linhas de limite em BRL e USD. */
function cartaoComLimiteUsd() {
  const payload = availablePayload();
  payload.isCurrentMonth = true;
  payload.accounts.onBudget = [
    { id: 'conta', name: 'Conta', accountType: 'checking', balance: 100000, transactions: [], transactionCount: 0, financialProfile: null },
    {
      id: 'cartao', name: 'Cartão Visa', accountType: 'creditCard', balance: -60000, transactions: [], transactionCount: 0,
      cardNumbers: {
        currentBill: { amount: 20000, due: '2026-08-25', closing: '2026-08-10', source: 'published' },
        used: null, available: null, reconciliation: null,
      },
      financialProfile: {
        kind: 'credit-card', currency: 'BRL', sourceState: 'current',
        sourceUpdatedAt: '2026-08-24T10:00:00.000Z', overdraft: null,
        creditCard: {
          totalLimit: 500000, availableLimit: 300000, usedLimit: 200000, flexible: false, customizedLimit: null, pct: 0.4, tier: 'ok',
          origin: 'pluggy-current',
          lines: [
            { consolidationType: 'Nacional', limitAmount: 400000, usedAmount: 100000, currencyCode: 'BRL' },
            { consolidationType: 'Internacional', limitAmount: 100000, usedAmount: 0, currencyCode: 'USD' },
          ],
        },
      },
    },
  ];
  return payload;
}

test('CONTAS: linha de limite em USD usa US$ num cartão em reais e o subtotal do grupo explica a fatura', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderContas(page, cartaoComLimiteUsd());
  await page.locator('.cat-hdr').click();
  await page.locator('[data-account-id="cartao"]').locator('.acct-toggle').click();
  const linhas = page.locator('[data-account-id="cartao"] + .txn-list .acct-limit-lines');
  await linhas.locator('summary').click();
  const texto = semNbsp(await linhas.innerText());
  assert.match(texto, /Nacional[\s\S]*R\$ 4\.000,00/);
  assert.match(texto, /Internacional\s*US\$ 1,000\.00/);
  assert.doesNotMatch(texto, /Internacional\s*R\$/);
  // Subtotal: soma a fatura (1000 − 200 = R$ 800), e o tooltip diz isso.
  const tip = await page.locator('.cat-gtotal').getAttribute('data-tooltip');
  assert.match(tip ?? '', /fatura atual dos cartões/);
  assert.equal(await page.locator('.acct-total .acct-v').getAttribute('data-tooltip'), tip);
});

test('CONTAS: grupo sem cartão com fatura não ganha tooltip de subtotal', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const payload = availablePayload();
  await renderContas(page, payload);
  assert.equal(await page.locator('.cat-gtotal').first().getAttribute('data-tooltip'), null);
});

// ─── Condições do contrato: cartão e formulário (390 e 1440) ─────────────────
const os = require('node:os');
const fs = require('node:fs');

function conditionsPayload() {
  const payload = unlinkedDebtsPayload();
  payload.debts.unlinked = [];
  payload.indicadores = { series: { inpc: { value: 0.41, refDate: '2026-11-01', available: true } } };
  const razao = overrides => debtCardFixture({
    source: 'razao', institution: null, contract: null, reconciliation: null, installments: [],
    effectiveAnnualCost: null, bank: null, conditionsEditable: true, conditions: null, ...overrides,
  });
  payload.debts.cards = [
    razao({
      accountId: 'livre', name: 'Empréstimo Livre', balance: -1250000,
      conditions: {
        terms: { tipo: 'indice-taxa', taxa: { valor: 0.02, periodo: 'mensal' }, indice: { chave: 'inpc', percentualCdi: null },
          diaBase: 7, deflacao: false },
        activatedOn: '2026-11-07', monthlyRate: 0.02, annualCost: 0.2927,
        next: { date: '2026-12-07', from: '2026-11-07', estimate: 30500 },
      },
    }),
    razao({ accountId: 'nova', name: 'Empréstimo Novo', balance: -800000 }),
    debtCardFixture(),
  ];
  return payload;
}

/** @type {Array<[string, {width: number, height: number}]>} */
const CONDITIONS_VIEWPORTS = [['390', { ...IPHONE_VIEWPORT }], ['1440', { width: 1440, height: 900 }]];
for (const [label, viewport] of CONDITIONS_VIEWPORTS) {
  test(`dívidas: condições do contrato no cartão e no formulário (${label}px)`, async t => {
    const browser = await launchShared(chromium, chromiumLaunchOptions());
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport });
    await renderContas(page, conditionsPayload(), { realCss: true });
    if (viewport.width <= 480) await page.locator('#cnt-debts .acct-sec-hd').click();
    const shots = process.env.SCREENSHOT_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'condicoes-'));

    const full = page.locator('.acct-debt[data-debt-account="livre"]');
    const metrics = await full.locator('.acct-debt-metrics > div').allTextContents();
    assert.ok(metrics.some(m => /Condições\s*INPC \+ 2% a\.m\./.test(semNbsp(m))), metrics.join(' | '));
    assert.ok(metrics.some(m => /Custo anual aproximado\s*29,27% a\.a\./.test(semNbsp(m))));
    assert.ok(metrics.some(m => /Próxima correção\s*07\/12: ~R\$ 305,00/.test(semNbsp(m))));
    assert.equal(await full.locator('.acct-debt-metrics .prv').count(), 1, 'só o valor estimado é mascarado');
    const tip = await full.locator('.acct-debt-metrics [data-tooltip]', { hasText: 'Próxima correção' }).getAttribute('data-tooltip');
    assert.match(tip, /Estimativa com o último índice conhecido/);

    assert.equal(await page.locator('[data-conditions-edit]').count(), 2, 'só empréstimo sem extrato e sem Pluggy');
    const fresh = page.locator('.acct-debt[data-debt-account="nova"]');
    assert.match(await fresh.textContent(), /Sem condições cadastradas/);
    assert.equal(await page.locator('.acct-debt[data-debt-account="credora"] [data-conditions-edit]').count(), 0);
    await assertNoOverflow(page, { label: `cartões ${label}px` });
    await page.screenshot({ path: path.join(shots, `condicoes-cartoes-${label}.png`), fullPage: true });

    await full.locator('[data-conditions-edit]').click();
    const dlg = page.locator('dialog.stmt-dlg');
    assert.equal(await dlg.locator('#cond-type').inputValue(), 'indice-taxa');
    assert.equal(await dlg.locator('#cond-rate').inputValue(), '2');
    assert.equal(await dlg.locator('#cond-index').inputValue(), 'inpc');
    assert.equal(await dlg.locator('[data-cond-cdi]').isVisible(), false);
    await dlg.locator('#cond-index').selectOption('cdi');
    assert.equal(await dlg.locator('[data-cond-cdi]').isVisible(), true);
    const split = dlg.locator('#cond-split');
    assert.equal(await split.isChecked(), false, 'índice + taxa começa desligado');
    await dlg.locator('#cond-type').selectOption('prefixado');
    assert.equal(await split.isChecked(), true, 'prefixado começa ligado');
    await dlg.locator('#cond-type').selectOption('sem-correcao');
    assert.equal(await split.isVisible(), false);
    assert.equal(await dlg.locator('[data-cond-rate]').isVisible(), false);
    assert.equal(await dlg.locator('[data-cond-index]').isVisible(), false);
    await dlg.locator('#cond-type').selectOption('indice-taxa');
    await split.check();
    await split.scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(shots, `condicoes-separar-${label}.png`) });
    await dlg.locator('.cond-price summary').click();
    await page.screenshot({ path: path.join(shots, `condicoes-formulario-${label}.png`) });
    await assertNoOverflow(page, { label: `formulário ${label}px` });

    await page.evaluate(() => { /** @type {any} */ (window).__postResponse = () => ({ ok: true, taxaMensal: 0.016676 }); });
    await dlg.locator('#cond-financed').fill('20000');
    await dlg.locator('#cond-installment').fill('530');
    await dlg.locator('#cond-count').fill('60');
    await dlg.locator('[data-cond-price]').click();
    await page.waitForFunction(() => /** @type {HTMLInputElement} */ (document.querySelector('#cond-rate')).value === '1.6676');
    assert.match(semNbsp(await dlg.locator('[data-cond-price-out]').textContent()), /1,6676%/);
    assert.equal(await dlg.locator('#cond-period').inputValue(), 'mensal');

    await page.evaluate(() => { /** @type {any} */ (window).__postResponse = () => ({ ok: true }); });
    await dlg.locator('[data-stmt="save"]').click();
    await page.waitForFunction(() => /** @type {any} */ (window).__posts.some(p => p.url === '/api/condicoes-divida'));
    const sent = await page.evaluate(() => /** @type {any} */ (window).__posts.find(p => p.url === '/api/condicoes-divida'));
    assert.equal(sent.body.conta, 'livre');
    assert.equal(sent.body.condicoes.tipo, 'indice-taxa');
    assert.equal(sent.body.condicoes.taxa.valor, 0.016676);
    assert.deepEqual(sent.body.condicoes.indice, { chave: 'cdi', percentualCdi: 100 });
    assert.equal(sent.body.condicoes.diaBase, 7);
    assert.equal(sent.body.separarJuros, true);
  });
}

// ─── Juros e principal pelo extrato: opção e divisão retroativa (390 e 1440) ─
for (const [label, viewport] of CONDITIONS_VIEWPORTS) {
  test(`dívidas: opção de juros e principal e divisão de pagamentos já feitos (${label}px)`, async t => {
    const browser = await launchShared(chromium, chromiumLaunchOptions());
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport });
    const payload = conditionsPayload();
    Object.assign(payload.debts.cards[2], { statementSplit: { enabled: true, past: true } });
    await renderContas(page, payload, { realCss: true });
    if (viewport.width <= 480) await page.locator('#cnt-debts .acct-sec-hd').click();
    const shots = process.env.SCREENSHOT_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'divisao-'));

    const card = page.locator('.acct-debt[data-debt-account="credora"]');
    const option = card.locator('[data-statement-split]');
    assert.equal(await option.isChecked(), true);
    assert.match(await card.textContent(), /Juros e mora vêm da prestação do extrato/);
    assert.equal(await page.locator('[data-statement-split]').count(), 1, 'só conta com extrato com juros');
    await assertNoOverflow(page, { label: `cartão ${label}px` });
    await card.screenshot({ path: path.join(shots, `divisao-cartao-${label}.png`) });

    await page.evaluate(() => { /** @type {any} */ (window).__postResponse = () => ({ ok: true }); });
    await option.uncheck();
    await page.waitForFunction(() => /** @type {any} */ (window).__posts.some(p => p.url === '/api/divisao-extrato'));
    const saved = await page.evaluate(() => /** @type {any} */ (window).__posts.find(p => p.url === '/api/divisao-extrato'));
    assert.deepEqual(saved.body, { conta: 'credora', separarJuros: false });

    await page.evaluate(() => {
      /** @type {any} */ (window).__posts.length = 0;
      /** @type {any} */ (window).__postResponse = () => ({ ok: true, warnings: [], splits: [
        { transactionId: 't1', date: '2026-02-10', paid: 132695, interest: 75784, principal: 56911 },
        { transactionId: 't2', date: '2026-03-10', paid: 132695, interest: 71231, principal: 61464 },
      ] });
    });
    await page.locator('.acct-debt[data-debt-account="credora"] [data-split-past]').click();
    const dlg = page.locator('dialog.stmt-dlg');
    await dlg.locator('.stmt-preview > div').first().waitFor();
    assert.match(semNbsp(await dlg.textContent()), /10\/02[\s\S]*Juros R\$ 757,84 · principal R\$ 569,11/);
    const asked = await page.evaluate(() => /** @type {any} */ (window).__posts.map(p => p.body));
    assert.deepEqual(asked, [{ conta: 'credora' }], 'abrir só pré-visualiza');
    await page.screenshot({ path: path.join(shots, `divisao-previa-${label}.png`) });
    await assertNoOverflow(page, { label: `prévia ${label}px` });

    await dlg.locator('[data-stmt="confirm"]').click();
    await page.waitForFunction(() => /** @type {any} */ (window).__posts.length === 2);
    const applied = await page.evaluate(() => /** @type {any} */ (window).__posts[1].body);
    assert.deepEqual(applied, { conta: 'credora', confirmar: [
      { transactionId: 't1', interest: 75784 }, { transactionId: 't2', interest: 71231 },
    ] });
  });
}


test('seção Investimentos: apelido do item prevalece na escolha de vínculo e MeuPluggy sem contas aparece localizado', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const payload = availablePayload();
  payload.isCurrentMonth = true;
  payload.investments = [investmentFixture({
    linkedItems: [{ id: 'item-1', institutionName: 'Corretora do apelido' }],
    candidateItems: [
      { id: 'item-2', institutionName: 'MeuPluggy', suggested: true },
      { id: 'item-3', institutionName: 'MeuPluggy', suggested: false },
    ],
  })];
  await renderContas(page, payload);
  const texto = await page.locator('#cnt-investments').innerText();
  assert.match(texto, /Corretora do apelido/);
  assert.match(texto, /MeuPluggy · só investimentos/);
  assert.doesNotMatch(texto, /Toro Investimentos/);
});

test('CONTAS: revalidar a mesma revisão mantém a página revelada e o foco no extrato', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const { panel } = await abrirComServidor(page, linhasMes(45));
  const more = panel.getByRole('button', { name: 'Carregar mais' });
  await more.focus();
  await more.press('Enter');
  await page.waitForFunction(() => document.querySelectorAll('.txn-list .txn-row').length === 40);
  await page.evaluate(async () => {
    const w = /** @type {any} */ (window);
    await w.__cachedFetchOpts.onUpdate(w.__contasPayload);
  });
  assert.equal(await panel.locator('.txn-row').count(), 40);
  assert.equal(await more.evaluate(el => document.activeElement === el), true);
  assert.equal(await page.evaluate(() => /** @type {any} */ (window).__pedidos.length), 1);
});

test('CONTAS: falha em Dívidas oferece nova leitura da seção', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const payload = { ...conditionsPayload(), debts: null, unavailableBlocks: ['debts'] };
  await renderContas(page, payload);
  await page.evaluate(() => { /** @type {any} */ (window).__contasPayload = { .../** @type {any} */ (window).__contasPayload,
    debts: { cards: [], unlinked: [] }, unavailableBlocks: [] }; });
  await page.getByRole('button', { name: 'Tentar novamente' }).press('Enter');
  await page.locator('#cnt-debts button').first().waitFor({ state: 'detached' });
});

test('CONTAS: Favoritas e Todas mantêm o foco quando ativadas pelo teclado', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderContas(page, favoritasPayload());
  for (const view of ['all', 'fav']) {
    const tab = page.locator(`.viewtab[data-view="${view}"]`);
    await tab.press('Enter');
    assert.equal(await tab.getAttribute('aria-pressed'), 'true');
    assert.equal(await tab.evaluate(el => document.activeElement === el), true);
  }
});

test('CONTAS FGTS: saldo privado exige ação pelo teclado e a edição sobrevive à revalidação', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderContas(page, fgtsPayload(), { realCss: true });
  await page.evaluate(() => {
    document.body.insertAdjacentHTML('afterbegin', '<button type="button" id="btn-privacy">Privacidade</button>');
  });
  // Como no shell, o botão já existe quando privacy.js se inicializa.
  await page.addScriptTag({ path: path.join(ROOT, 'web', 'privacy.js') });
  const privacy = page.locator('#btn-privacy');
  await privacy.press('Enter');
  assert.equal(await privacy.getAttribute('aria-pressed'), 'true');
  await stubStatementApi(page, {
    '/api/fgts-extrato/previsualizar': { status: 200, body: { ok: true, statement: FGTS_STATEMENT,
      plan: { ...FGTS_PLAN, appBalance: 123456 }, canApply: true, previewId: 'revisada' } },
  });
  await page.locator('[data-fgts-upload]').press('Enter');
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Extrato do FGTS em PDF').setInputFiles(PDF_FILE);
  await dialog.getByRole('button', { name: 'Ler extrato' }).press('Enter');
  const reveal = dialog.getByRole('button', { name: /Editar saldo do app FGTS/ });
  const balance = dialog.locator('#fgts-app');
  const confirm = dialog.getByRole('button', { name: 'Confirmar e gravar' });
  await reveal.waitFor();
  await confirm.waitFor();
  assert.equal(await balance.isVisible(), false);
  assert.equal(await reveal.locator('.prv').innerText(), '••••,••');
  await reveal.press('Enter');
  assert.equal(await balance.evaluate(el => el === document.activeElement), true);
  assert.equal(await balance.inputValue(), '1234,56');
  await balance.fill('55,20');
  assert.equal(await confirm.count(), 0);
  const fgtsSection = page.locator('#cnt-fgts .acct-fgts');
  const oldCard = await fgtsSection.elementHandle();
  await page.evaluate(fresh => /** @type {any} */ (window).__cachedFetchOpts.onUpdate(fresh), fgtsPayload());
  assert.equal(await oldCard.evaluate(el => el.isConnected), false);
  assert.equal(await fgtsSection.count(), 1);
  assert.equal(await balance.inputValue(), '55,20');
  assert.equal(await balance.evaluate(el => el === document.activeElement), true);
  assert.equal(await confirm.count(), 0);
});

test('CONTAS Price ignora pedidos superados e anuncia a falha de rede vigente', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderContas(page, conditionsPayload());
  await page.locator('[data-debt-account="livre"] [data-conditions-edit]').click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('.cond-price summary').press('Enter');
  await page.evaluate(() => {
    const w = /** @type {any} */ (window);
    w.priceRequests = [];
    w.fetch = () => new Promise((resolve, reject) => w.priceRequests.push({
      reply: taxaMensal => resolve({ status: 200, json: async () => ({ ok: true, taxaMensal }) }),
      fail: () => reject(new Error('offline')),
    }));
  });
  const calculate = dialog.locator('[data-cond-price]');
  const rate = dialog.locator('#cond-rate');
  const status = dialog.locator('[data-cond-price-out]');
  const financed = dialog.locator('#cond-financed');
  await financed.fill('1000');
  await dialog.locator('#cond-installment').fill('530');
  await dialog.locator('#cond-count').fill('2');
  await calculate.click();
  await calculate.click();
  await page.evaluate(() => /** @type {any} */ (window).priceRequests[1].reply(0.03));
  const result = 'Taxa mensal pela tabela Price: 3%. Aplicada ao campo de taxa.';
  await status.filter({ hasText: result }).waitFor();
  await page.evaluate(() => /** @type {any} */ (window).priceRequests[0].reply(0.08));
  assert.equal(await rate.inputValue(), '3');
  assert.equal(await status.innerText(), result);
  await calculate.click();
  await financed.fill('2000');
  await page.evaluate(() => /** @type {any} */ (window).priceRequests[2].reply(0.09));
  assert.equal(await rate.inputValue(), '3');
  assert.equal(await status.innerText(), '');
  await calculate.click();
  await page.evaluate(() => /** @type {any} */ (window).priceRequests[3].fail());
  await status.filter({ hasText: 'Não foi possível calcular a taxa Price.' }).waitFor();
});

for (const [width, viewport] of CONDITIONS_VIEWPORTS) {
  test(`CONTAS QA: escala monetária, tooltip e tela vazia em ${width}px`, async t => {
    const browser = await launchShared(chromium, chromiumLaunchOptions());
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport });
    await renderContas(page, cartaoComLimiteUsd(), { realCss: true });
    const appJs = fs.readFileSync(path.join(ROOT, 'web', 'app.js'), 'utf8');
    const tooltipStart = appJs.indexOf('// ─── FLOATING TOOLTIP');
    const tooltipEnd = appJs.indexOf('// ─── COLAPSÁVEIS');
    assert.ok(tooltipStart >= 0 && tooltipEnd > tooltipStart);
    await page.addScriptTag({ content: '(() => { const toast = null;\n'
      + appJs.slice(tooltipStart, tooltipEnd) + '\ninitTooltip(); })();' });
    const subtotal = page.locator('.cat-gtotal').first();
    assert.match(semNbsp(await subtotal.innerText()), /R\$\s*800,00/);
    assert.match(await subtotal.getAttribute('data-tooltip') || '', /fatura atual dos cartões/);
    await subtotal.hover();
    const tooltip = page.getByRole('tooltip');
    await tooltip.waitFor();
    assert.match(await tooltip.innerText(), /fatura atual dos cartões/);
    await assertNoOverflow(page);
    const dir = process.env.CONTAS_QA_DIR;
    if (dir) await page.screenshot({ path: path.join(dir, `contas-cheio-${width}.png`), fullPage: true, animations: 'disabled' });
    const empty = await page.context().newPage();
    await renderContas(empty, { ...availablePayload(), accounts: { onBudget: [], offBudget: [] }, netWorthHistory: {} }, { realCss: true });
    assert.equal(await empty.locator('.acct-row').count(), 0);
    await assertNoOverflow(empty);
    if (dir) await empty.screenshot({ path: path.join(dir, `contas-vazio-${width}.png`), fullPage: true });
  });
}
